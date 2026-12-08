import {
  collection,
  doc,
  getDoc,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import {
  BLUEPRINT_LIMITS,
  OperationType,
  db,
  handleFirestoreError,
  sanitizeBlueprintId,
  sanitizeBlueprintToken,
  truncateString,
} from '../lib/firebase';
import { waitForAuthReady } from '../lib/auth';
import { subscribeRealtimeQuery } from '../lib/firestore';
import type { ManagedTokenEntry } from '../types';

export interface LiveExamRecord extends ManagedTokenEntry {
  examId: string;
  title: string;
  duration: number;
  status: 'scheduled' | 'active' | 'finished';
}

export interface LiveAnswerRecord {
  answerId: string;
  uid: string;
  examId: string;
  studentCode: string;
  questionId: string;
  selectedAnswer: string;
  submittedAtMs: number;
}

function toTimestampMs(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (val && typeof val === 'object' && 'toMillis' in val && typeof (val as { toMillis?: unknown }).toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  return 0;
}

function mapExamDoc(docSnap: QueryDocumentSnapshot): LiveExamRecord {
  const data = docSnap.data();
  const token = String(data.token || docSnap.id).toUpperCase();
  const dur = Number.isFinite(Number(data.durationMinutes)) ? Number(data.durationMinutes) : 90;
  return {
    examId: token,
    token,
    label: String(data.label || 'ASAS'),
    title: String(data.quizTitle || 'Ujian CBT'),
    quizTitle: String(data.quizTitle || 'Ujian CBT'),
    subject: String(data.subject || 'Umum'),
    grade: String(data.grade || 'SMP'),
    totalQuestions: Number(data.totalQuestions) || 0,
    duration: dur,
    durationMinutes: dur,
    googleFormUrl: String(data.googleFormUrl || ''),
    googleFormEditUrl: String(data.googleFormEditUrl || ''),
    driveFolderUrl: String(data.driveFolderUrl || 'https://drive.google.com'),
    maxViolations: Math.max(1, Number(data.maxViolations) || 3),
    expiryDateTime: String(data.expiryDateTime || ''),
    waitingRoomEnabled: Boolean(data.waitingRoomEnabled),
    isExamStarted: data.isExamStarted !== false,
    isActive: data.isActive !== false,
    finalScorePolicy:
      data.finalScorePolicy === 'latest' || data.finalScorePolicy === 'first'
        ? data.finalScorePolicy
        : 'highest',
    status:
      data.status === 'finished' || data.status === 'scheduled' ? data.status : 'active',
    createdAt: toTimestampMs(data.createdAt) || Date.now(),
  };
}

function mapAnswerDoc(docSnap: QueryDocumentSnapshot): LiveAnswerRecord {
  const d = docSnap.data();
  return {
    answerId: String(d.answerId || docSnap.id),
    uid: String(d.uid || ''),
    examId: String(d.examId || 'UMUM'),
    studentCode: String(d.studentCode || '-'),
    questionId: String(d.questionId || ''),
    selectedAnswer: String(d.selectedAnswer || ''),
    submittedAtMs: toTimestampMs(d.updatedAt) || toTimestampMs(d.submittedAt),
  };
}

/**
 * Berlangganan daftar ujian aktif secara real-time via onSnapshot().
 * Otomatis menunggu autentikasi selesai (bekerja baik untuk pengguna anonim maupun admin).
 */
export function subscribeExam(
  onUpdate: (exams: LiveExamRecord[]) => void,
  onError?: (err: Error) => void,
  includeInactiveForVerifiedAdmin = false
): () => void {
  const subKey = `exams:${includeInactiveForVerifiedAdmin ? 'all' : 'active'}`;
  return subscribeRealtimeQuery(
    subKey,
    () =>
      includeInactiveForVerifiedAdmin
        ? query(collection(db, 'exams'))
        : query(
            collection(db, 'exams'),
            where('isActive', '==', true),
            where('status', 'in', ['active', 'scheduled'])
          ),
    (snapshot) => {
      const list = snapshot.docs
        .map(mapExamDoc)
        .sort((a, b) => b.createdAt - a.createdAt);
      onUpdate(list);
    },
    (err) => {
      onError?.(err instanceof Error ? err : new Error(String(err)));
    }
  );
}

export interface SubmitAnswerInput {
  examId?: string;
  studentCode?: string;
  questionId: string;
  selectedAnswer: string;
}

/**
 * Mengirim atau memperbarui jawaban siswa secara real-time ke koleksi `answers`.
 * - Menunggu autentikasi selesai.
 * - Menggunakan ID deterministik `${uid}_${examId}_${questionId}` untuk mencegah duplikasi data.
 * - Setiap pengguna hanya dapat menulis/mengubah jawaban miliknya sendiri (`uid == request.auth.uid`).
 */
export async function submitAnswer(
  input: SubmitAnswerInput
): Promise<{ success: boolean; answerId?: string; message: string }> {
  const activeUser = await waitForAuthReady();
  if (!activeUser) {
    return {
      success: false,
      message: 'Autentikasi Firebase belum siap. Tidak dapat menyimpan jawaban.',
    };
  }

  const safeUid = sanitizeBlueprintId(activeUser.uid, 'anon').slice(0, 48);
  const safeExamId = sanitizeBlueprintToken(input.examId || 'CBT_LIVE').slice(0, 24);
  const maxQuestionIdLen = Math.max(
    16,
    BLUEPRINT_LIMITS.MAX_ID_LENGTH - safeUid.length - safeExamId.length - 2
  );
  const rawQuestionId = sanitizeBlueprintId(input.questionId, 'q');
  const safeQuestionId =
    rawQuestionId.length <= maxQuestionIdLen
      ? rawQuestionId
      : sanitizeBlueprintId(rawQuestionId.slice(0, maxQuestionIdLen), 'q');
  const deterministicAnswerId = sanitizeBlueprintId(
    `${safeUid}_${safeExamId}_${safeQuestionId}`,
    'ans'
  );
  const path = `answers/${deterministicAnswerId}`;
  const docRef = doc(db, 'answers', deterministicAnswerId);

  const cleanSelected = truncateString(
    input.selectedAnswer,
    BLUEPRINT_LIMITS.MAX_ANSWER_TEXT_LENGTH,
    ''
  );
  const cleanStudentCode = truncateString(
    input.studentCode,
    BLUEPRINT_LIMITS.MAX_NISN_LENGTH,
    safeUid.slice(0, 12)
  );

  try {
    const existingSnap = await getDoc(docRef);
    if (existingSnap.exists()) {
      await updateDoc(docRef, {
        studentCode: cleanStudentCode,
        selectedAnswer: cleanSelected,
        submittedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(docRef, {
        answerId: deterministicAnswerId,
        uid: safeUid,
        examId: safeExamId,
        studentCode: cleanStudentCode,
        questionId: safeQuestionId,
        selectedAnswer: cleanSelected,
        submittedAt: serverTimestamp(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return {
      success: true,
      answerId: deterministicAnswerId,
      message: 'Jawaban tersimpan di Cloud Firestore.',
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

/**
 * Berlangganan jawaban milik pengguna aktif (`where('uid', '==', uid)`) secara real-time via onSnapshot().
 */
export function subscribeMyAnswers(
  onUpdate: (answers: LiveAnswerRecord[]) => void,
  examIdFilter?: string,
  onError?: (err: Error) => void
): () => void {
  const subKey = `answers:mine:${examIdFilter || 'all'}`;
  return subscribeRealtimeQuery(
    subKey,
    (uid) => query(collection(db, 'answers'), where('uid', '==', sanitizeBlueprintId(uid, 'anon'))),
    (snapshot) => {
      const cleanExam = examIdFilter ? sanitizeBlueprintToken(examIdFilter) : '';
      const mapped = snapshot.docs
        .map(mapAnswerDoc)
        .filter((a) => (!cleanExam ? true : a.examId.toUpperCase() === cleanExam))
        .sort((a, b) => b.submittedAtMs - a.submittedAtMs);
      onUpdate(mapped);
    },
    (err) => {
      onError?.(err instanceof Error ? err : new Error(String(err)));
    }
  );
}
