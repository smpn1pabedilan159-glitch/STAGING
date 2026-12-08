import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import {
  BLUEPRINT_LIMITS,
  BOOTSTRAPPED_ADMIN_EMAIL,
  OperationType,
  db,
  handleFirestoreError,
  sanitizeBlueprintId,
  truncateString,
} from '../lib/firebase';
import { getFirebaseBearerToken, waitForAuthReady } from '../lib/auth';
import { subscribeRealtimeQuery } from '../lib/firestore';
import { parseResponseJsonSafe } from '../utils/safeFetchJson';
import type { QuestionItem, QuestionOption, QuestionPackage, QuestionStatement, QuestionType } from '../types';

export interface LiveQuestionRecord {
  questionId: string;
  ownerId: string;
  examId?: string;
  subject: string;
  grade: string;
  number: number;
  type: QuestionType;
  stimulus?: string;
  question: string;
  options: QuestionOption[];
  categoryLabels?: string[];
  statements?: QuestionStatement[];
  correctAnswer: string;
  explanation: string;
  cognitiveLevel: string;
  points: number;
  createdAtMs: number;
}

export interface PrivateQuestionKeyRecord {
  questionId: string;
  ownerId: string;
  examId?: string;
  subject: string;
  grade: string;
  number: number;
  type: QuestionType;
  options: QuestionOption[];
  categoryLabels?: string[];
  statements?: QuestionStatement[];
  correctAnswer: string;
  explanation: string;
  cognitiveLevel: string;
  points: number;
  keyVersion?: number;
  updatedAtMs: number;
}

function toTimestampMs(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (val && typeof val === 'object' && 'toMillis' in val && typeof (val as { toMillis?: unknown }).toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function mapQuestionDoc(docSnap: QueryDocumentSnapshot): LiveQuestionRecord {
  const d = docSnap.data();
  const qType: QuestionType =
    d.type === 'pgk_mcma' || d.type === 'pgk_kategori' || d.type === 'isian' || d.type === 'uraian'
      ? d.type
      : 'pilihan_ganda';

  return {
    questionId: String(d.questionId || docSnap.id),
    ownerId: String(d.ownerId || ''),
    ...(d.examId ? { examId: String(d.examId) } : {}),
    subject: String(d.subject || 'Umum'),
    grade: String(d.grade || 'SMP'),
    number: Number(d.number) || 1,
    type: qType,
    stimulus: d.stimulus ? String(d.stimulus) : '',
    question: String(d.question || ''),
    options: Array.isArray(d.options)
      ? d.options
          .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === 'object'))
          .map((o, idx) => ({
            key: String(o.key || String.fromCharCode(65 + idx)),
            text: String(o.text || ''),
          }))
      : [],
    ...(Array.isArray(d.categoryLabels)
      ? { categoryLabels: d.categoryLabels.map((c: unknown) => String(c || '')).filter(Boolean) }
      : {}),
    ...(Array.isArray(d.statements)
      ? {
          statements: d.statements
            .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
            .map((s, sIdx) => ({
              id: String(s.id || `st-${sIdx + 1}`),
              text: String(s.text || ''),
              correctCategory: '',
            })),
        }
      : {}),
    // Public /questions collection intentionally never stores or exposes answer keys/explanations
    correctAnswer: '',
    explanation: '',
    cognitiveLevel: String(d.cognitiveLevel || 'C2'),
    points: Number.isFinite(Number(d.points)) ? Number(d.points) : 10,
    createdAtMs: toTimestampMs(d.createdAt),
  };
}

function mapQuestionKeyDoc(docSnap: QueryDocumentSnapshot): PrivateQuestionKeyRecord {
  const d = docSnap.data();
  const qType: QuestionType =
    d.type === 'pgk_mcma' || d.type === 'pgk_kategori' || d.type === 'isian' || d.type === 'uraian'
      ? d.type
      : 'pilihan_ganda';

  return {
    questionId: String(d.questionId || docSnap.id),
    ownerId: String(d.ownerId || ''),
    ...(d.examId ? { examId: String(d.examId) } : {}),
    subject: String(d.subject || 'Umum'),
    grade: String(d.grade || 'SMP'),
    number: Number(d.number) || 1,
    type: qType,
    options: Array.isArray(d.options)
      ? d.options
          .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === 'object'))
          .map((o, idx) => ({
            key: String(o.key || String.fromCharCode(65 + idx)),
            text: String(o.text || ''),
          }))
      : [],
    ...(Array.isArray(d.categoryLabels)
      ? { categoryLabels: d.categoryLabels.map((c: unknown) => String(c || '')).filter(Boolean) }
      : {}),
    ...(Array.isArray(d.statements)
      ? {
          statements: d.statements
            .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
            .map((s, sIdx) => ({
              id: String(s.id || `st-${sIdx + 1}`),
              text: String(s.text || ''),
              correctCategory: String(s.correctCategory || ''),
            })),
        }
      : {}),
    correctAnswer: String(d.correctAnswer || ''),
    explanation: String(d.explanation || ''),
    cognitiveLevel: String(d.cognitiveLevel || 'C2'),
    points: Number.isFinite(Number(d.points)) ? Number(d.points) : 10,
    ...(Number.isFinite(Number(d.keyVersion)) ? { keyVersion: Number(d.keyVersion) } : {}),
    updatedAtMs: toTimestampMs(d.updatedAt) || toTimestampMs(d.createdAt),
  };
}

/**
 * Sinkronisasi real-time koleksi bersama `questions` (butir publik tanpa kunci jawaban) menggunakan onSnapshot().
 * Otomatis menunggu autentikasi selesai (Anonim / Staff) sebelum membaca.
 */
export function subscribeQuestions(
  onUpdate: (questions: LiveQuestionRecord[]) => void,
  onError?: (err: Error) => void,
  examIdFilter?: string
): () => void {
  const subKey = `questions:${examIdFilter || 'all'}`;
  return subscribeRealtimeQuery(
    subKey,
    () => query(collection(db, 'questions'), where('isPublic', '==', true)),
    (snapshot) => {
      const cleanExam = examIdFilter ? examIdFilter.trim().toUpperCase() : '';
      const mapped = snapshot.docs
        .map(mapQuestionDoc)
        .filter((q) => (!cleanExam ? true : !q.examId || q.examId.toUpperCase() === cleanExam))
        .sort((a, b) => {
          if (a.number !== b.number) return a.number - b.number;
          return b.createdAtMs - a.createdAtMs;
        });
      onUpdate(mapped);
    },
    (err) => {
      onError?.(err instanceof Error ? err : new Error(String(err)));
    }
  );
}

/**
 * Sinkronisasi real-time kunci jawaban privat `questionKeys` (KHUSUS Guru Mapel / Admin Sekolah / Admin Utama terverifikasi).
 * Tidak pernah dipanggil untuk pengguna anonim atau Pengawas.
 */
export function subscribeQuestionKeys(
  params: {
    uid: string;
    email: string;
    isPrimaryAdmin: boolean;
    isBootstrappedPrimary: boolean;
  },
  onUpdate: (keys: PrivateQuestionKeyRecord[]) => void,
  onError?: (err: Error) => void
): () => void {
  const cleanEmail = params.email.trim().toLowerCase();
  const col = collection(db, 'questionKeys');

  const buckets: Record<string, Map<string, QueryDocumentSnapshot<DocumentData>>> = {};
  const queries: Array<{ key: string; q: Query<DocumentData> }> = [
    { key: 'owned', q: query(col, where('ownerId', '==', params.uid)) },
    { key: 'shared', q: query(col, where('sharedEmails', 'array-contains', cleanEmail)) },
  ];
  if (params.isPrimaryAdmin) {
    queries.push({ key: 'admin', q: query(col, where('primaryAdminEmail', '==', cleanEmail)) });
  }

  const emitMerged = () => {
    const merged = new Map<string, QueryDocumentSnapshot>();
    for (const entry of queries) {
      const b = buckets[entry.key];
      if (!b) continue;
      for (const [id, docSnap] of b) {
        merged.set(id, docSnap);
      }
    }
    onUpdate(Array.from(merged.values()).map(mapQuestionKeyDoc));
  };

  const unsubs = queries.map((entry) =>
    onSnapshot(
      entry.q,
      (snap) => {
        const m = new Map<string, QueryDocumentSnapshot>();
        snap.docs.forEach((d) => m.set(d.id, d));
        buckets[entry.key] = m;
        emitMerged();
      },
      (err) => {
        if (!buckets[entry.key]) buckets[entry.key] = new Map();
        emitMerged();
        onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    )
  );

  return () => {
    for (const unsub of unsubs) unsub();
  };
}

export interface ServerKeySyncResult {
  success: boolean;
  count?: number;
  keyVersion?: number;
  syncStatus?: string;
  code?: string;
  message?: string;
}

/**
 * Sinkronkan kunci soal otoritatif ke server Express agar penilaian ujian (grading) dilakukan tepercaya di backend.
 */
export async function syncQuestionsKeysToServer(
  items: Array<
    Pick<
      LiveQuestionRecord,
      'questionId' | 'examId' | 'subject' | 'grade' | 'number' | 'type' | 'question' | 'options' | 'categoryLabels' | 'statements' | 'correctAnswer' | 'points'
    >
  >
): Promise<ServerKeySyncResult> {
  if (!Array.isArray(items) || items.length === 0) {
    return { success: true, count: 0 };
  }
  try {
    const idToken = await getFirebaseBearerToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'SoalPintar',
    };
    if (idToken) {
      headers.Authorization = `Bearer ${idToken}`;
    }
    const postPayload = JSON.stringify({ questions: items });
    let res = await fetch('/api/questions/sync', {
      method: 'POST',
      credentials: 'include',
      headers,
      body: postPayload,
    });
    let body = await parseResponseJsonSafe(res);

    // Retry once if proxy/dev server returned an HTML warmup page (HTTP 200/502/503/504 without JSON)
    if (!body && (res.status === 200 || res.status === 502 || res.status === 503 || res.status === 504)) {
      await new Promise((r) => setTimeout(r, 1200));
      res = await fetch('/api/questions/sync', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: postPayload,
      });
      body = await parseResponseJsonSafe(res);
    }

    if (!res.ok || !body?.success) {
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      const isHtmlResponse = !body && (ct.includes('text/html') || res.redirected);
      const fallbackMessage = isHtmlResponse
        ? 'Sinkronisasi kunci jawaban ke server gagal: server API mengembalikan halaman HTML (kemungkinan Admin SDK Firestore ditolak/503 atau backend sedang memulai ulang).'
        : `Gagal menyinkronkan kunci jawaban ke server (HTTP ${res.status}).`;
      return {
        success: false,
        code: typeof body?.code === 'string' ? body.code : undefined,
        message:
          typeof body?.message === 'string' && body.message
            ? body.message
            : fallbackMessage,
      };
    }
    return {
      success: true,
      count: typeof body.count === 'number' ? body.count : items.length,
      keyVersion: typeof body.keyVersion === 'number' ? body.keyVersion : undefined,
      syncStatus: typeof body.syncStatus === 'string' ? body.syncStatus : 'completed',
    };
  } catch (err) {
    return {
      success: false,
      message:
        err instanceof Error
          ? err.message
          : 'Koneksi ke server sinkronisasi kunci jawaban terputus.',
    };
  }
}

export function normalizeQuestionDocId(rawId: string): string {
  const sanitized = sanitizeBlueprintId(rawId, 'q');
  if (sanitized.length <= 64) return sanitized;
  let hash = 0;
  for (let i = 0; i < sanitized.length; i++) {
    hash = (hash * 31 + sanitized.charCodeAt(i)) >>> 0;
  }
  const suffix = hash.toString(36).slice(0, 8);
  return sanitizeBlueprintId(`${sanitized.slice(0, 55)}_${suffix}`, 'q');
}

export interface SaveLiveQuestionInput {
  questionId?: string;
  examId?: string;
  primaryAdminEmail?: string;
  sharedEmails?: string[];
  keySharedEmails?: string[];
  subject: string;
  grade: string;
  number?: number;
  type?: QuestionType;
  stimulus?: string;
  question: string;
  options?: QuestionOption[];
  categoryLabels?: string[];
  statements?: QuestionStatement[];
  correctAnswer: string;
  explanation?: string;
  cognitiveLevel?: string;
  points?: number;
}

/**
 * Simpan/perbarui satu butir soal publik ke koleksi `questions` (tanpa kunci jawaban/penjelasan)
 * sekaligus simpan kunci jawaban privat ke koleksi `questionKeys` (khusus Guru Mapel / Admin).
 */
export async function saveQuestionToCloud(
  input: SaveLiveQuestionInput
): Promise<{ success: boolean; questionId?: string; message: string }> {
  const activeUser = await waitForAuthReady();
  if (!activeUser || activeUser.isAnonymous || !activeUser.emailVerified) {
    return {
      success: false,
      message: 'Hanya Guru Mapel atau Admin terverifikasi yang dapat menambah atau mengubah soal bersama di Firestore.',
    };
  }

  const safeUid = sanitizeBlueprintId(activeUser.uid, 'admin');
  const safeQuestionId = normalizeQuestionDocId(input.questionId || `q_${Date.now()}`);
  const publicPath = `questions/${safeQuestionId}`;
  const keyPath = `questionKeys/${safeQuestionId}`;
  const publicRef = doc(db, 'questions', safeQuestionId);
  const keyRef = doc(db, 'questionKeys', safeQuestionId);

  const safeOptions = (Array.isArray(input.options) ? input.options : [])
    .slice(0, 6)
    .map((o, idx) => ({
      key: truncateString(o.key || String.fromCharCode(65 + idx), 8, String.fromCharCode(65 + idx)),
      text: truncateString(o.text, 2000, ''),
    }));

  const qType: QuestionType =
    input.type === 'pgk_mcma' ||
    input.type === 'pgk_kategori' ||
    input.type === 'isian' ||
    input.type === 'uraian'
      ? input.type
      : 'pilihan_ganda';

  const privateStatements = (Array.isArray(input.statements) ? input.statements : [])
    .slice(0, 20)
    .map((s, sIdx) => ({
      id: sanitizeBlueprintId(s.id || `st_${sIdx + 1}`, 'st'),
      text: truncateString(s.text, 1000, ''),
      correctCategory: truncateString(s.correctCategory, 100, ''),
    }));

  const publicStatements = privateStatements.map((s) => ({
    id: s.id,
    text: s.text,
  }));

  let safeCategoryLabels = (Array.isArray(input.categoryLabels) ? input.categoryLabels : [])
    .slice(0, 6)
    .map((c) => truncateString(c, 100, ''))
    .filter(Boolean);

  if (qType === 'pgk_kategori' && safeCategoryLabels.length < 2) {
    const inferred = Array.from(
      new Set(privateStatements.map((s) => s.correctCategory.trim()).filter(Boolean))
    );
    if (inferred.length >= 2) {
      safeCategoryLabels = inferred.slice(0, 2);
    } else if (inferred.length === 1) {
      const first = inferred[0].toLowerCase();
      if (first === 'sesuai' || first === 'tidak sesuai') safeCategoryLabels = ['Sesuai', 'Tidak Sesuai'];
      else if (first === 'setuju' || first === 'tidak setuju') safeCategoryLabels = ['Setuju', 'Tidak Setuju'];
      else safeCategoryLabels = ['Benar', 'Salah'];
    } else {
      safeCategoryLabels = ['Benar', 'Salah'];
    }
  }

  try {
    const [existingPublicSnap, existingKeySnap] = await Promise.all([
      getDoc(publicRef),
      getDoc(keyRef).catch(() => null),
    ]);
    const existingPublic = existingPublicSnap.exists() ? existingPublicSnap.data() : null;
    const existingKey = existingKeySnap?.exists() ? existingKeySnap.data() : null;

    const resolvedOwnerId = existingPublic?.ownerId
      ? sanitizeBlueprintId(String(existingPublic.ownerId), safeUid)
      : safeUid;
    const rawPrimaryEmail =
      existingPublic?.primaryAdminEmail ||
      input.primaryAdminEmail ||
      BOOTSTRAPPED_ADMIN_EMAIL;
    const resolvedPrimaryEmail = truncateString(
      String(rawPrimaryEmail).toLowerCase(),
      BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH,
      BOOTSTRAPPED_ADMIN_EMAIL
    ).toLowerCase();
    const sanitizeEmails = (list?: string[]) =>
      Array.isArray(list) && list.length > 0
        ? Array.from(
            new Set(
              list
                .map((e) => String(e || '').trim().toLowerCase())
                .filter((e) => e.includes('@'))
            )
          ).slice(0, 50)
        : undefined;
    const resolvedSharedEmails = sanitizeEmails(input.sharedEmails);
    const resolvedKeySharedEmails =
      sanitizeEmails(input.keySharedEmails) || resolvedSharedEmails;

    const cleanExamId = input.examId
      ? truncateString(input.examId.toUpperCase(), BLUEPRINT_LIMITS.MAX_TOKEN_LENGTH, '')
      : '';
    const cleanSubject = truncateString(input.subject, BLUEPRINT_LIMITS.MAX_SUBJECT_LENGTH, 'Umum');
    const cleanGrade = truncateString(input.grade, BLUEPRINT_LIMITS.MAX_GRADE_LENGTH, 'SMP');
    const cleanNumber = Math.min(500, Math.max(1, Math.round(Number(input.number) || 1)));
    const cleanCognitiveLevel = truncateString(input.cognitiveLevel, 32, 'C2');
    const cleanPoints = Math.min(1000, Math.max(0, Number(input.points) || 10));
    const cleanCorrectAnswer = truncateString(
      input.correctAnswer,
      BLUEPRINT_LIMITS.MAX_ANSWER_TEXT_LENGTH,
      ''
    );
    const cleanExplanation = truncateString(input.explanation, 4000, '');

    const publicPayload = {
      questionId: safeQuestionId,
      ownerId: resolvedOwnerId,
      primaryAdminEmail: resolvedPrimaryEmail,
      ...(resolvedSharedEmails && resolvedSharedEmails.length > 0
        ? { sharedEmails: resolvedSharedEmails }
        : {}),
      examId: cleanExamId,
      subject: cleanSubject,
      grade: cleanGrade,
      number: cleanNumber,
      type: qType,
      stimulus: truncateString(input.stimulus, 4000, ''),
      question: truncateString(input.question, 4000, 'Pertanyaan'),
      options: safeOptions,
      categoryLabels: safeCategoryLabels,
      statements: publicStatements,
      cognitiveLevel: cleanCognitiveLevel,
      points: cleanPoints,
      isPublic: true,
      createdAt: existingPublic?.createdAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    const keyOwnerId = existingKey?.ownerId
      ? sanitizeBlueprintId(String(existingKey.ownerId), safeUid)
      : resolvedOwnerId;
    const privateKeyPayload = {
      questionId: safeQuestionId,
      ownerId: keyOwnerId,
      primaryAdminEmail: resolvedPrimaryEmail,
      ...(resolvedKeySharedEmails && resolvedKeySharedEmails.length > 0
        ? { sharedEmails: resolvedKeySharedEmails }
        : {}),
      examId: cleanExamId,
      subject: cleanSubject,
      grade: cleanGrade,
      number: cleanNumber,
      type: qType,
      options: safeOptions,
      categoryLabels: safeCategoryLabels,
      statements: privateStatements,
      correctAnswer: cleanCorrectAnswer,
      explanation: cleanExplanation,
      cognitiveLevel: cleanCognitiveLevel,
      points: cleanPoints,
      keyVersion: Date.now(),
      createdAt: existingKey?.createdAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    await setDoc(publicRef, publicPayload);
    try {
      await setDoc(keyRef, privateKeyPayload);
    } catch (keyErr) {
      handleFirestoreError(keyErr, OperationType.WRITE, keyPath);
    }

    const serverSyncRes = await syncQuestionsKeysToServer([
      {
        questionId: safeQuestionId,
        examId: cleanExamId || undefined,
        subject: cleanSubject,
        grade: cleanGrade,
        number: cleanNumber,
        type: qType,
        question: publicPayload.question,
        options: safeOptions,
        categoryLabels: safeCategoryLabels,
        statements: privateStatements,
        correctAnswer: cleanCorrectAnswer,
        points: cleanPoints,
      },
    ]);

    if (!serverSyncRes.success) {
      return {
        success: false,
        questionId: safeQuestionId,
        message:
          serverSyncRes.message ||
          'Soal tersimpan di klien, namun sinkronisasi kunci jawaban ke server gagal.',
      };
    }

    return {
      success: true,
      questionId: safeQuestionId,
      message: 'Soal publik dan kunci jawaban privat berhasil disimpan ke Cloud Firestore.',
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, publicPath);
  }
}

export async function syncQuestionPackageToLiveQuestions(
  pkg: QuestionPackage,
  examToken?: string,
  scope?: {
    primaryAdminEmail?: string;
    sharedEmails?: string[];
    keySharedEmails?: string[];
  }
): Promise<{ success: boolean; count: number; keyVersion?: number; message?: string }> {
  const activeUser = await waitForAuthReady();
  const cleanQuestions: QuestionItem[] = Array.isArray(pkg.questions) ? pkg.questions : [];
  if (cleanQuestions.length === 0) return { success: true, count: 0 };

  const cleanExamId = examToken ? examToken.trim().toUpperCase() : '';
  const serverItems = cleanQuestions.map((q, idx) => {
    const rawQId = String(q.id || `q_${idx + 1}`);
    const canonicalId = rawQId.startsWith(`${pkg.id}_`)
      ? normalizeQuestionDocId(rawQId)
      : normalizeQuestionDocId(`${pkg.id}_${rawQId}`);
    return {
      questionId: canonicalId,
      examId: cleanExamId || undefined,
      subject: pkg.subject || 'Umum',
      grade: pkg.grade || 'SMP',
      number: Number(q.number) || idx + 1,
      type: q.type,
      question: q.question,
      options: q.options || [],
      categoryLabels: q.categoryLabels || [],
      statements: q.statements || [],
      correctAnswer: q.correctAnswer,
      points: Number(q.points) || 10,
    };
  });

  const serverSyncRes = await syncQuestionsKeysToServer(serverItems);
  if (!serverSyncRes.success) {
    return {
      success: false,
      count: 0,
      message:
        serverSyncRes.message ||
        'Sinkronisasi kunci jawaban ke server gagal. Periksa kelengkapan kunci jawaban seluruh butir soal.',
    };
  }

  if (!activeUser || activeUser.isAnonymous || !activeUser.emailVerified) {
    return {
      success: serverSyncRes.success,
      count: 0,
      ...(serverSyncRes.keyVersion ? { keyVersion: serverSyncRes.keyVersion } : {}),
      message:
        'Kunci jawaban disinkronkan ke server; penulisan koleksi Firestore bersama memerlukan akun Guru/Admin terverifikasi.',
    };
  }

  let saved = 0;
  let firstError: string | undefined;
  for (let idx = 0; idx < cleanQuestions.length; idx++) {
    const q = cleanQuestions[idx];
    const rawQId = String(q.id || `q_${idx + 1}`);
    const qId = rawQId.startsWith(`${pkg.id}_`)
      ? normalizeQuestionDocId(rawQId)
      : normalizeQuestionDocId(`${pkg.id}_${rawQId}`);
    try {
      const res = await saveQuestionToCloud({
        questionId: qId,
        examId: cleanExamId || undefined,
        primaryAdminEmail: scope?.primaryAdminEmail,
        sharedEmails: scope?.sharedEmails,
        keySharedEmails: scope?.keySharedEmails,
        subject: pkg.subject || 'Umum',
        grade: pkg.grade || 'SMP',
        number: Number(q.number) || idx + 1,
        type: q.type,
        stimulus: q.stimulus || '',
        question: q.question,
        options: q.options || [],
        categoryLabels: q.categoryLabels || [],
        statements: q.statements || [],
        correctAnswer: q.correctAnswer,
        explanation: q.explanation || '',
        cognitiveLevel: q.cognitiveLevel || 'C2',
        points: Number(q.points) || 10,
      });
      if (res.success) {
        saved++;
      } else if (!firstError && res.message) {
        firstError = res.message;
      }
    } catch (err) {
      if (!firstError) {
        firstError = err instanceof Error ? err.message : 'Gagal menyimpan butir soal ke Firestore.';
      }
    }
  }
  return {
    success: saved === cleanQuestions.length && !firstError,
    count: saved,
    ...(serverSyncRes.keyVersion ? { keyVersion: serverSyncRes.keyVersion } : {}),
    ...(firstError ? { message: firstError } : {}),
  };
}

export async function deleteQuestionFromCloud(questionId: string): Promise<void> {
  const activeUser = await waitForAuthReady();
  if (!activeUser || activeUser.isAnonymous || !activeUser.emailVerified) {
    throw new Error('Hanya Guru Mapel atau Admin terverifikasi yang dapat menghapus soal bersama.');
  }
  const safeId = normalizeQuestionDocId(questionId);
  const path = `questions/${safeId}`;
  try {
    await deleteDoc(doc(db, 'questions', safeId));
    await deleteDoc(doc(db, 'questionKeys', safeId)).catch(() => {});
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

