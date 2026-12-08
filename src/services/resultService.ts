import {
  collection,
  getDocs,
  onSnapshot,
  query,
  Timestamp,
  where,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import {
  BLUEPRINT_LIMITS,
  OperationType,
  auth,
  db,
  handleFirestoreError,
  sanitizeBlueprintId,
  sanitizeBlueprintToken,
  truncateString,
} from '../lib/firebase';
import { getFirebaseBearerToken, waitForAuthReady } from '../lib/auth';
import { registerManagedListener } from '../lib/firestore';
import { getStudentExamSessionToken } from '../utils/apiClient';
import { parseResponseJsonSafe } from '../utils/safeFetchJson';

export const PRIMARY_RESULT_COLLECTION = 'examResults' as const;
export const LEGACY_RESULT_COLLECTIONS = ['exam_results', 'scores'] as const;

export interface LiveExamResultRecord {
  resultId: string;
  uid: string;
  examId: string;
  studentCode: string;
  studentName: string;
  kelas: string;
  totalQuestions: number;
  correctCount: number;
  score: number;
  maxScore: number;
  percentage: number;
  statusKetuntasan: 'Tuntas' | 'Belum Tuntas';
  violations: number;
  gradedOnServer: boolean;
  gradingSignature: string;
  attemptNumber?: number;
  attemptId?: string;
  idempotencyKey?: string;
  finalScorePolicy?: 'highest' | 'latest' | 'first';
  isEffectiveResult?: boolean;
  sourceCollection?: string;
  submittedAt: string;
  completedAtMs: number;
}

export interface SaveExamResultInput {
  examId: string;
  studentCode?: string;
  studentName?: string;
  kelas?: string;
  primaryAdminEmail?: string;
  answers: Record<string, string>;
  questionIds?: string[];
  violations?: number;
  isGoogleFormSubmission?: boolean;
  googleFormUrl?: string;
  idempotencyKey?: string;
}

function toTimestampMs(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (val && typeof val === 'object' && 'toMillis' in val && typeof (val as { toMillis?: unknown }).toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim()) {
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function mapResultDoc(
  docSnap: QueryDocumentSnapshot,
  sourceCollection: string = PRIMARY_RESULT_COLLECTION
): LiveExamResultRecord {
  const d = docSnap.data();
  const score = Number.isFinite(Number(d.score)) ? Number(d.score) : 0;
  const maxScore = Number.isFinite(Number(d.maxScore)) && Number(d.maxScore) > 0 ? Number(d.maxScore) : 100;
  const pct = Number.isFinite(Number(d.percentage))
    ? Number(d.percentage)
    : Math.round((score / maxScore) * 100);
  const attemptNumber = Number.isFinite(Number(d.attemptNumber)) && Number(d.attemptNumber) >= 1
    ? Math.round(Number(d.attemptNumber))
    : undefined;
  return {
    resultId: String(d.resultId || d.id || docSnap.id),
    uid: String(d.uid || ''),
    examId: String(d.examId || d.token || 'CBT_LIVE'),
    studentCode: String(d.studentCode || d.nisn || '-'),
    studentName: String(d.studentName || 'Peserta CBT'),
    kelas: String(d.kelas || '-'),
    totalQuestions: Number(d.totalQuestions) || 0,
    correctCount: Number(d.correctCount) || 0,
    score,
    maxScore,
    percentage: pct,
    statusKetuntasan: d.statusKetuntasan === 'Tuntas' ? 'Tuntas' : 'Belum Tuntas',
    violations: Number(d.violations) || 0,
    gradedOnServer: Boolean(d.gradedOnServer),
    gradingSignature: String(d.gradingSignature || ''),
    ...(attemptNumber ? { attemptNumber } : {}),
    ...(d.attemptId ? { attemptId: String(d.attemptId) } : {}),
    ...(d.idempotencyKey ? { idempotencyKey: String(d.idempotencyKey) } : {}),
    ...(d.finalScorePolicy === 'highest' || d.finalScorePolicy === 'latest' || d.finalScorePolicy === 'first'
      ? { finalScorePolicy: d.finalScorePolicy }
      : {}),
    ...(typeof d.isEffectiveResult === 'boolean' ? { isEffectiveResult: d.isEffectiveResult } : {}),
    sourceCollection: String(d.sourceCollection || sourceCollection),
    submittedAt: String(d.submittedAt || ''),
    completedAtMs:
      toTimestampMs(d.completedAt) ||
      toTimestampMs(d.submittedTimestamp) ||
      toTimestampMs(d.createdAt) ||
      toTimestampMs(d.submittedAt),
  };
}

/**
 * Menghitung skor ujian secara tepercaya di backend (`/api/results/grade-and-save`)
 * dan menyimpannya langsung via Firebase Admin SDK ke koleksi utama `examResults`.
 * Klien tidak pernah menulis langsung hasil penilaian server (ditolak oleh Firestore Rules).
 */
export async function saveExamResult(
  input: SaveExamResultInput
): Promise<{ success: boolean; result?: LiveExamResultRecord; message: string; idempotentReplay?: boolean }> {
  const activeUser = await waitForAuthReady();
  const bearerToken = await getFirebaseBearerToken();
  const studentSessionToken = getStudentExamSessionToken();
  if (!activeUser || (!bearerToken && !studentSessionToken)) {
    return {
      success: false,
      message: 'Autentikasi Firebase atau sesi peserta belum aktif untuk menyimpan hasil ujian.',
    };
  }

  const safeUid = sanitizeBlueprintId(activeUser.uid, 'anon');
  const safeExamId = sanitizeBlueprintToken(input.examId || 'CBT_LIVE');
  const deterministicResultId = sanitizeBlueprintId(`${safeUid}_${safeExamId}`, 'res');
  const cleanIdempotencyKey = input.idempotencyKey
    ? sanitizeBlueprintId(input.idempotencyKey, 'idem')
    : undefined;

  let graded: LiveExamResultRecord;
  let idempotentReplay = false;
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'SoalPintar',
    };
    if (bearerToken) {
      headers.Authorization = `Bearer ${bearerToken}`;
    }
    if (studentSessionToken) {
      headers['X-Student-Session'] = studentSessionToken;
    }

    const res = await fetch('/api/results/grade-and-save', {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({
        resultId: deterministicResultId,
        examId: safeExamId,
        studentCode: truncateString(input.studentCode, BLUEPRINT_LIMITS.MAX_NISN_LENGTH, safeUid.slice(0, 12)),
        studentName: truncateString(input.studentName, BLUEPRINT_LIMITS.MAX_STUDENT_NAME_LENGTH, 'Peserta CBT'),
        kelas: truncateString(input.kelas, BLUEPRINT_LIMITS.MAX_KELAS_LENGTH, '-'),
        answers: input.answers || {},
        questionIds: Array.isArray(input.questionIds) ? input.questionIds : [],
        violations: Math.max(0, Math.round(Number(input.violations) || 0)),
        isGoogleFormSubmission: Boolean(input.isGoogleFormSubmission),
        googleFormUrl: truncateString(input.googleFormUrl, BLUEPRINT_LIMITS.MAX_URL_LENGTH, ''),
        ...(cleanIdempotencyKey ? { idempotencyKey: cleanIdempotencyKey } : {}),
      }),
    });

    const data = await parseResponseJsonSafe(res);
    if (!res.ok || !data?.success || !data?.result) {
      return {
        success: false,
        message: data?.message || 'Gagal memproses penilaian tepercaya di server.',
      };
    }

    idempotentReplay = Boolean(data.idempotentReplay);
    const r = data.result;
    const attemptNumber = Number.isFinite(Number(r.attemptNumber)) && Number(r.attemptNumber) >= 1
      ? Math.round(Number(r.attemptNumber))
      : 1;
    graded = {
      resultId: sanitizeBlueprintId(String(r.resultId || deterministicResultId), 'res'),
      uid: safeUid,
      examId: safeExamId,
      studentCode: truncateString(r.studentCode, BLUEPRINT_LIMITS.MAX_NISN_LENGTH, '-'),
      studentName: truncateString(r.studentName, BLUEPRINT_LIMITS.MAX_STUDENT_NAME_LENGTH, 'Peserta CBT'),
      kelas: truncateString(r.kelas, BLUEPRINT_LIMITS.MAX_KELAS_LENGTH, '-'),
      totalQuestions: Math.max(0, Math.round(Number(r.totalQuestions) || 0)),
      correctCount: Math.max(0, Math.round(Number(r.correctCount) || 0)),
      score: Math.max(0, Number(r.score) || 0),
      maxScore: Math.max(1, Number(r.maxScore) || 100),
      percentage: Math.min(100, Math.max(0, Math.round(Number(r.percentage) || 0))),
      statusKetuntasan: r.statusKetuntasan === 'Tuntas' ? 'Tuntas' : 'Belum Tuntas',
      violations: Math.max(0, Math.round(Number(r.violations) || 0)),
      gradedOnServer: Boolean(r.gradedOnServer),
      gradingSignature: truncateString(r.gradingSignature, 256, ''),
      attemptNumber,
      ...(r.attemptId ? { attemptId: String(r.attemptId) } : {}),
      ...(r.idempotencyKey ? { idempotencyKey: String(r.idempotencyKey) } : {}),
      ...(r.finalScorePolicy ? { finalScorePolicy: r.finalScorePolicy } : {}),
      ...(typeof r.isEffectiveResult === 'boolean' ? { isEffectiveResult: r.isEffectiveResult } : {}),
      sourceCollection: String(data.storageCollection || PRIMARY_RESULT_COLLECTION),
      submittedAt: truncateString(r.submittedAt || new Date().toISOString(), 64, ''),
      completedAtMs: Date.now(),
    };
  } catch (err) {
    return {
      success: false,
      message:
        err instanceof Error
          ? err.message
          : 'Koneksi ke server penilaian terputus saat menyimpan hasil ujian.',
    };
  }

  return {
    success: true,
    result: graded,
    idempotentReplay,
    message: 'Hasil ujian dinilai, ditandatangani, dan disimpan permanen di Firestore oleh server.',
  };
}

/**
 * Mengambil riwayat hasil ujian milik pengguna aktif (`where('uid', '==', uid)`)
 * dari koleksi utama `examResults` serta fallback kompatibilitas `exam_results` & `scores`.
 */
export async function getStudentResult(examId?: string): Promise<LiveExamResultRecord[]> {
  const activeUser = await waitForAuthReady();
  if (!activeUser) return [];

  const safeUid = sanitizeBlueprintId(activeUser.uid, 'anon');
  const cleanExam = examId ? sanitizeBlueprintToken(examId) : '';
  const targetCollections = [PRIMARY_RESULT_COLLECTION, ...LEGACY_RESULT_COLLECTIONS] as const;

  const settled = await Promise.allSettled(
    targetCollections.map(async (colName) => {
      const snap = await getDocs(query(collection(db, colName), where('uid', '==', safeUid)));
      return snap.docs.map((d) => mapResultDoc(d, colName));
    })
  );

  const primarySettled = settled[0];
  if (settled.every((s) => s.status === 'rejected') && primarySettled.status === 'rejected') {
    handleFirestoreError(primarySettled.reason, OperationType.LIST, PRIMARY_RESULT_COLLECTION);
  }

  const merged = new Map<string, LiveExamResultRecord>();
  // Apply legacy first, then primary collection overwrites on matching resultId
  for (let i = targetCollections.length - 1; i >= 0; i--) {
    const entry = settled[i];
    if (entry.status !== 'fulfilled') continue;
    for (const rec of entry.value) {
      if (cleanExam && rec.examId.toUpperCase() !== cleanExam) continue;
      merged.set(rec.resultId, rec);
    }
  }

  return Array.from(merged.values()).sort((a, b) => b.completedAtMs - a.completedAtMs);
}

/**
 * Berlangganan hasil ujian milik pengguna aktif secara real-time via onSnapshot()
 * pada koleksi utama `examResults` + fallback kompatibilitas `exam_results` & `scores`.
 */
export function subscribeMyResults(
  onUpdate: (results: LiveExamResultRecord[]) => void,
  onError?: (err: Error) => void
): () => void {
  let cancelled = false;
  const innerUnsubs: Array<() => void> = [];

  void waitForAuthReady()
    .then((user) => {
      if (cancelled) return;
      if (!user) {
        onError?.(new Error('Autentikasi Firebase belum aktif untuk membaca hasil ujian.'));
        return;
      }

      const safeUid = user.uid;
      const targetCollections = [PRIMARY_RESULT_COLLECTION, ...LEGACY_RESULT_COLLECTIONS] as const;
      const buckets: Record<string, Map<string, LiveExamResultRecord>> = {};

      const emitMerged = () => {
        if (cancelled) return;
        const merged = new Map<string, LiveExamResultRecord>();
        for (let i = targetCollections.length - 1; i >= 0; i--) {
          const b = buckets[targetCollections[i]];
          if (!b) continue;
          for (const [id, rec] of b) {
            merged.set(id, rec);
          }
        }
        onUpdate(Array.from(merged.values()).sort((a, b) => b.completedAtMs - a.completedAtMs));
      };

      for (const colName of targetCollections) {
        const rawUnsub = onSnapshot(
          query(collection(db, colName), where('uid', '==', safeUid)),
          (snap) => {
            if (cancelled) return;
            const m = new Map<string, LiveExamResultRecord>();
            snap.docs.forEach((d) => {
              const mapped = mapResultDoc(d, colName);
              m.set(mapped.resultId, mapped);
            });
            buckets[colName] = m;
            emitMerged();
          },
          (err) => {
            if (cancelled || !auth.currentUser || auth.currentUser.uid !== safeUid) return;
            if (!buckets[colName]) buckets[colName] = new Map();
            emitMerged();
            if (colName === PRIMARY_RESULT_COLLECTION) {
              onError?.(err instanceof Error ? err : new Error(String(err)));
            }
          }
        );
        innerUnsubs.push(registerManagedListener(`results:mine:${colName}`, rawUnsub));
      }
    })
    .catch((err) => {
      if (!cancelled) {
        onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    });

  return () => {
    cancelled = true;
    while (innerUnsubs.length > 0) {
      const fn = innerUnsubs.pop();
      try {
        fn?.();
      } catch {
        // Ignore cleanup failure
      }
    }
  };
}

/**
 * Berlangganan hasil ujian live terpadu untuk staf terverifikasi (Admin Utama, Admin Sekolah, Guru Mapel, Pengawas).
 * Membaca koleksi utama `examResults` serta menyertakan kompatibilitas koleksi lama `exam_results` & `scores`
 * selama masa transisi migrasi (`examResults` selalu menjadi prioritas utama).
 */
export function subscribeAllLiveResults(
  primaryAdminEmail: string,
  isBootstrappedPrimary: boolean,
  onUpdate: (results: LiveExamResultRecord[]) => void,
  onError?: (err: Error) => void,
  staffEmail?: string,
  isPrimaryAdmin = false
): () => void {
  const cleanPrimary = primaryAdminEmail.trim().toLowerCase();
  const cleanStaff = (staffEmail || cleanPrimary).trim().toLowerCase();

  const examResultsCanonicalCol = collection(db, PRIMARY_RESULT_COLLECTION);
  const legacyExamResultsCol = collection(db, 'exam_results');
  const legacyScoresCol = collection(db, 'scores');
  const buckets: Record<string, Map<string, LiveExamResultRecord>> = {};

  const queries: Array<{ key: string; colName: string; isPrimaryCollection: boolean; q: Query<DocumentData> }> = [
    {
      key: 'examResults:shared',
      colName: PRIMARY_RESULT_COLLECTION,
      isPrimaryCollection: true,
      q: query(examResultsCanonicalCol, where('sharedEmails', 'array-contains', cleanStaff)),
    },
    {
      key: 'exam_results:shared',
      colName: 'exam_results',
      isPrimaryCollection: false,
      q: query(legacyExamResultsCol, where('sharedEmails', 'array-contains', cleanStaff)),
    },
    {
      key: 'scores:shared',
      colName: 'scores',
      isPrimaryCollection: false,
      q: query(legacyScoresCol, where('sharedEmails', 'array-contains', cleanStaff)),
    },
  ];

  if (isPrimaryAdmin && cleanPrimary) {
    queries.push(
      {
        key: 'examResults:admin',
        colName: PRIMARY_RESULT_COLLECTION,
        isPrimaryCollection: true,
        q: query(examResultsCanonicalCol, where('primaryAdminEmail', '==', cleanPrimary)),
      },
      {
        key: 'exam_results:admin',
        colName: 'exam_results',
        isPrimaryCollection: false,
        q: query(legacyExamResultsCol, where('primaryAdminEmail', '==', cleanPrimary)),
      },
      {
        key: 'scores:admin',
        colName: 'scores',
        isPrimaryCollection: false,
        q: query(legacyScoresCol, where('primaryAdminEmail', '==', cleanPrimary)),
      }
    );
  }

  const emitMerged = () => {
    const merged = new Map<string, LiveExamResultRecord>();
    // First apply legacy collections, then apply canonical `examResults` so it always takes precedence
    for (const entry of queries) {
      if (entry.isPrimaryCollection) continue;
      const b = buckets[entry.key];
      if (!b) continue;
      for (const [id, rec] of b) {
        if (!merged.has(id) || entry.colName === 'exam_results') {
          merged.set(id, rec);
        }
      }
    }
    for (const entry of queries) {
      if (!entry.isPrimaryCollection) continue;
      const b = buckets[entry.key];
      if (!b) continue;
      for (const [id, rec] of b) {
        merged.set(id, rec);
      }
    }
    onUpdate(Array.from(merged.values()).sort((a, b) => b.completedAtMs - a.completedAtMs));
  };

  const unsubs = queries.map((entry) =>
    registerManagedListener(
      `results:live:${entry.key}`,
      onSnapshot(
        entry.q,
        (snap) => {
          const m = new Map<string, LiveExamResultRecord>();
          snap.docs.forEach((d) => {
            const mapped = mapResultDoc(d, entry.colName);
            m.set(mapped.resultId, mapped);
          });
          buckets[entry.key] = m;
          emitMerged();
        },
        (err) => {
          if (!buckets[entry.key]) buckets[entry.key] = new Map();
          emitMerged();
          if (entry.isPrimaryCollection) {
            onError?.(err instanceof Error ? err : new Error(String(err)));
          }
        }
      )
    )
  );

  return () => {
    for (const unsub of unsubs) unsub();
  };
}

