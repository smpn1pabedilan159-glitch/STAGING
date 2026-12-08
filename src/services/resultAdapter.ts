import type { LiveExamResultRecord } from './resultService';
import type { StudentScoreRecord } from '../types';

export type FinalScorePolicy = 'highest' | 'latest' | 'first';

export interface UnifiedExamResultRecord extends StudentScoreRecord {
  source?: 'cloud_examResults' | 'live_examResults' | 'live_exam_results' | 'live_scores' | 'server_api' | 'local';
  finalScorePolicy?: FinalScorePolicy;
}

export interface StudentAttemptSummary {
  studentKey: string;
  token: string;
  studentName: string;
  nisn: string;
  kelas: string;
  attemptsCount: number;
  attempts: UnifiedExamResultRecord[];
  selectedResult: UnifiedExamResultRecord;
  policy: FinalScorePolicy;
}

function toMs(val: unknown, fallback = 0): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim()) {
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

/**
 * Normalizes a result item from Firestore (`examResults`, `exam_results`, `scores`),
 * Express API (`/api/exam-results`), or local state into a consistent StudentScoreRecord shape.
 */
export function normalizeResultRecord(
  raw: unknown,
  source: UnifiedExamResultRecord['source'] = 'local'
): UnifiedExamResultRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, any>;

  const id = String(r.id || r.resultId || r.attemptId || '').trim();
  if (!id) return null;

  const studentName = String(r.studentName || 'Siswa').trim() || 'Siswa';
  const nisn = String(r.nisn || r.studentCode || '-').trim() || '-';
  const kelas = String(r.kelas || '-').trim() || '-';
  const token = String(r.token || r.examId || 'CBT').trim().toUpperCase() || 'CBT';
  const maxScore = Math.max(1, Number(r.maxScore) || 100);
  const score = Math.max(0, Number(r.score) || 0);
  const percentage = Number.isFinite(Number(r.percentage))
    ? Math.min(100, Math.max(0, Math.round(Number(r.percentage))))
    : Math.min(100, Math.max(0, Math.round((score / maxScore) * 100)));
  const statusKetuntasan: 'Tuntas' | 'Belum Tuntas' =
    r.statusKetuntasan === 'Tuntas' || percentage >= 75 ? 'Tuntas' : 'Belum Tuntas';
  const attemptNumber =
    Number.isFinite(Number(r.attemptNumber)) && Number(r.attemptNumber) >= 1
      ? Math.round(Number(r.attemptNumber))
      : undefined;
  const submittedTimestamp =
    toMs(r.submittedTimestamp) || toMs(r.completedAtMs) || toMs(r.submittedAt);

  return {
    id,
    ...(r.uid ? { uid: String(r.uid) } : {}),
    studentName,
    nisn,
    kelas,
    token,
    score,
    maxScore,
    percentage,
    statusKetuntasan,
    submittedAt: String(r.submittedAt || '-'),
    violations: Math.max(0, Math.round(Number(r.violations) || 0)),
    ...(r.absen ? { absen: String(r.absen) } : {}),
    ...(r.email ? { email: String(r.email) } : {}),
    ...(r.formId ? { formId: String(r.formId) } : {}),
    ...(r.formTitle ? { formTitle: String(r.formTitle) } : {}),
    ...(submittedTimestamp > 0 ? { submittedTimestamp } : {}),
    ...(r.answers && typeof r.answers === 'object' ? { answers: r.answers } : {}),
    ...(attemptNumber ? { attemptNumber } : {}),
    ...(r.attemptId ? { attemptId: String(r.attemptId) } : {}),
    ...(r.idempotencyKey ? { idempotencyKey: String(r.idempotencyKey) } : {}),
    ...(typeof r.isEffectiveResult === 'boolean' ? { isEffectiveResult: r.isEffectiveResult } : {}),
    ...(r.sourceCollection ? { sourceCollection: String(r.sourceCollection) } : {}),
    ...(typeof r.gradedOnServer === 'boolean' ? { gradedOnServer: r.gradedOnServer } : {}),
    ...(r.gradingSignature ? { gradingSignature: String(r.gradingSignature) } : {}),
    ...(r.finalScorePolicy === 'highest' ||
    r.finalScorePolicy === 'latest' ||
    r.finalScorePolicy === 'first'
      ? { finalScorePolicy: r.finalScorePolicy }
      : {}),
    source,
  };
}

function isCanonicalSource(rec: UnifiedExamResultRecord): boolean {
  return (
    rec.sourceCollection === 'examResults' ||
    rec.source === 'cloud_examResults' ||
    rec.source === 'live_examResults' ||
    rec.source === 'server_api'
  );
}

function mergeSingleRecord(
  prev: UnifiedExamResultRecord | undefined,
  next: UnifiedExamResultRecord
): UnifiedExamResultRecord {
  if (!prev) return next;
  // Always prefer authoritative server-graded record over non-server record if conflicting
  const nextAuth = Boolean(next.gradedOnServer);
  const prevAuth = Boolean(prev.gradedOnServer);
  if (prevAuth && !nextAuth) {
    return {
      ...next,
      ...prev,
      absen: prev.absen || next.absen,
      email: prev.email || next.email,
      formId: prev.formId || next.formId,
      formTitle: prev.formTitle || next.formTitle,
      ...(typeof next.isEffectiveResult === 'boolean'
        ? { isEffectiveResult: next.isEffectiveResult }
        : typeof prev.isEffectiveResult === 'boolean'
          ? { isEffectiveResult: prev.isEffectiveResult }
          : {}),
    };
  }
  if (isCanonicalSource(prev) && !isCanonicalSource(next) && prevAuth === nextAuth) {
    return {
      ...next,
      ...prev,
      absen: prev.absen || next.absen,
      email: prev.email || next.email,
      formId: prev.formId || next.formId,
      formTitle: prev.formTitle || next.formTitle,
      attemptNumber: prev.attemptNumber || next.attemptNumber,
      attemptId: prev.attemptId || next.attemptId,
      gradingSignature: prev.gradingSignature || next.gradingSignature,
      submittedTimestamp: Math.max(prev.submittedTimestamp || 0, next.submittedTimestamp || 0) || undefined,
    };
  }
  return {
    ...prev,
    ...next,
    attemptNumber: next.attemptNumber || prev.attemptNumber,
    attemptId: next.attemptId || prev.attemptId,
    gradingSignature: next.gradingSignature || prev.gradingSignature,
    ...(typeof next.isEffectiveResult === 'boolean'
      ? { isEffectiveResult: next.isEffectiveResult }
      : typeof prev.isEffectiveResult === 'boolean'
        ? { isEffectiveResult: prev.isEffectiveResult }
        : {}),
    submittedTimestamp: Math.max(prev.submittedTimestamp || 0, next.submittedTimestamp || 0) || undefined,
  };
}

/**
 * Merges result records across Firestore (`examResults` primary, plus legacy `exam_results` & `scores`),
 * Express server API (`/api/exam-results`), and local state without overwriting earlier retake attempts.
 */
export function mergeUnifiedExamResults(params: {
  cloudExamResults?: StudentScoreRecord[];
  liveResults?: LiveExamResultRecord[];
  serverResults?: StudentScoreRecord[];
  localScores?: StudentScoreRecord[];
  deletedIds?: Iterable<string>;
}): StudentScoreRecord[] {
  const deletedSet = new Set(Array.from(params.deletedIds || []).map((id) => String(id || '').trim()));
  const byId = new Map<string, UnifiedExamResultRecord>();

  const pushAll = (
    list: unknown[] | undefined,
    resolveSource: (raw: unknown) => UnifiedExamResultRecord['source']
  ) => {
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      const normalized = normalizeResultRecord(raw, resolveSource(raw));
      if (!normalized || deletedSet.has(normalized.id)) continue;
      byId.set(normalized.id, mergeSingleRecord(byId.get(normalized.id), normalized));
    }
  };

  pushAll(params.localScores, () => 'local');
  pushAll(params.liveResults, (raw) => {
    const srcCol = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).sourceCollection : undefined;
    if (srcCol === 'scores') return 'live_scores';
    if (srcCol === 'exam_results') return 'live_exam_results';
    return 'live_examResults';
  });
  pushAll(params.cloudExamResults, () => 'cloud_examResults');
  pushAll(params.serverResults, () => 'server_api');

  return Array.from(byId.values()).sort((a, b) => {
    const tsDiff = (Number(b.submittedTimestamp) || 0) - (Number(a.submittedTimestamp) || 0);
    if (tsDiff !== 0) return tsDiff;
    return (Number(b.attemptNumber) || 1) - (Number(a.attemptNumber) || 1);
  });
}

/**
 * Groups multiple retake attempts by `(token, identity)` while preserving every attempt
 * and selecting the canonical score per `policy` ('highest' | 'latest' | 'first').
 */
export function summarizeExamAttempts(
  records: StudentScoreRecord[],
  policy: FinalScorePolicy = 'highest'
): StudentAttemptSummary[] {
  const groups = new Map<string, UnifiedExamResultRecord[]>();

  for (const raw of records) {
    const rec = normalizeResultRecord(raw, 'local');
    if (!rec) continue;
    const identity =
      rec.nisn && rec.nisn !== '-'
        ? rec.nisn.toLowerCase()
        : rec.uid
          ? rec.uid.toLowerCase()
          : rec.studentName.toLowerCase();
    const key = `${rec.token.toUpperCase()}::${identity}`;
    const bucket = groups.get(key) || [];
    bucket.push(rec);
    groups.set(key, bucket);
  }

  const summaries: StudentAttemptSummary[] = [];
  for (const [key, list] of groups.entries()) {
    const ordered = [...list].sort((a, b) => {
      const attDiff = (a.attemptNumber || 1) - (b.attemptNumber || 1);
      if (attDiff !== 0) return attDiff;
      return (Number(a.submittedTimestamp) || 0) - (Number(b.submittedTimestamp) || 0);
    });

    let selected = ordered[0];
    if (policy === 'latest') {
      selected = ordered[ordered.length - 1];
    } else if (policy === 'highest') {
      selected = ordered.reduce((best, curr) => {
        if (curr.percentage !== best.percentage) {
          return curr.percentage > best.percentage ? curr : best;
        }
        if (curr.score !== best.score) {
          return curr.score > best.score ? curr : best;
        }
        return (curr.attemptNumber || 1) >= (best.attemptNumber || 1) ? curr : best;
      }, ordered[0]);
    }

    summaries.push({
      studentKey: key,
      token: selected.token,
      studentName: selected.studentName,
      nisn: selected.nisn,
      kelas: selected.kelas,
      attemptsCount: ordered.length,
      attempts: ordered,
      selectedResult: selected,
      policy,
    });
  }

  return summaries;
}
