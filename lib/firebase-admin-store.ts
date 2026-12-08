import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applicationDefault, getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import {
  getFirestore,
  Timestamp,
  type DocumentData,
  type Firestore,
} from 'firebase-admin/firestore';

const ADMIN_STORE_MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

export type FinalScorePolicy = 'highest' | 'latest' | 'first';

export interface StoredQuestionKeyEntry {
  questionId: string;
  examId?: string;
  subject: string;
  grade: string;
  number: number;
  type: 'pilihan_ganda' | 'pgk_mcma' | 'pgk_kategori' | 'isian' | 'uraian';
  options: Array<{ key: string; text: string }>;
  categoryLabels: string[];
  statements: Array<{ id: string; text: string; correctCategory: string }>;
  correctAnswer: string;
  explanation?: string;
  cognitiveLevel?: string;
  points: number;
  ownerId?: string;
  primaryAdminEmail?: string;
  sharedEmails?: string[];
  keyVersion?: number;
  updatedAt: string;
}

export interface GradedResultPayload {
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
  attemptNumber: number;
  attemptId: string;
  idempotencyKey?: string;
  finalScorePolicy: FinalScorePolicy;
  isEffectiveResult?: boolean;
  submittedAt: string;
  submittedTimestamp?: number;
  absen?: string;
  email?: string;
  formId?: string;
  formTitle?: string;
}

export interface PersistedAttemptLedgerEntry {
  ledgerId: string;
  ledgerKey: string;
  examId: string;
  studentIdentityKey: string;
  attemptCount: number;
  lastSubmittedAtMs: number;
  lastIdempotencyKey?: string;
  firstResult?: GradedResultPayload;
  highestResult?: GradedResultPayload;
  lastResult?: GradedResultPayload;
  attempts: GradedResultPayload[];
  attemptsTruncated?: boolean;
  effectiveResult?: GradedResultPayload;
  idempotencyCollection?: string;
  byIdempotencyKey: Record<string, GradedResultPayload>;
  updatedAt: string;
}

export interface UnifiedExamResultDoc {
  id: string;
  resultId: string;
  examId: string;
  token: string;
  ownerId: string;
  uid: string;
  primaryAdminEmail: string;
  sharedEmails?: string[];
  studentName: string;
  nisn: string;
  studentCode: string;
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
  attemptNumber: number;
  attemptId: string;
  idempotencyKey?: string;
  finalScorePolicy: FinalScorePolicy;
  isEffectiveResult: boolean;
  submittedAt: string;
  submittedTimestamp: number;
  completedAt: string;
  createdAt: string;
  updatedAt: string;
  absen?: string;
  email?: string;
  formId?: string;
  formTitle?: string;
  sourceCollection?: 'examResults';
}

export const PRIMARY_RESULT_COLLECTION = 'examResults' as const;
export const LEGACY_RESULT_COLLECTIONS = ['exam_results', 'scores'] as const;
export const RESULT_LEDGER_COLLECTION = 'examResultLedgers' as const;
export const RESULT_IDEMPOTENCY_COLLECTION = 'examResultIdempotency' as const;
export const QUESTIONS_COLLECTION = 'questions' as const;
export const QUESTION_KEYS_COLLECTION = 'questionKeys' as const;
export const QUESTION_KEY_META_COLLECTION = 'questionKeyMeta' as const;
export const MAX_LEDGER_ATTEMPTS_WINDOW = 20 as const;
export const FIRESTORE_BATCH_LIMIT = 450 as const;

export const LEGACY_TO_PRIMARY_COLLECTION_MAPPING = [
  {
    legacySource: 'firestore:exam_results/{resultId}',
    primaryTarget: 'firestore:examResults/{resultId}',
    ledgerTarget: 'firestore:examResultLedgers/{ledgerId}',
    role: 'Hasil ujian CBT live terdahulu (server-graded)',
    migrationStatus: 'READ_COMPATIBLE_UNIFIED_WRITE',
  },
  {
    legacySource: 'firestore:scores/{scoreId}',
    primaryTarget: 'firestore:examResults/{scoreId}',
    ledgerTarget: 'firestore:examResultLedgers/{ledgerId}',
    role: 'Skor ujian ringkas terdahulu',
    migrationStatus: 'READ_COMPATIBLE_UNIFIED_WRITE',
  },
  {
    legacySource: 'file:.soalpintar-exam-results.json',
    primaryTarget: 'firestore:examResults/{resultId}',
    ledgerTarget: 'firestore:examResultLedgers/{ledgerId}',
    role: 'Buffer hasil ujian & attemptLedger lokal (kini cadangan/ekspor non-primer)',
    migrationStatus: 'DEPRECATED_LOCAL_PRIMARY_REPLACED_BY_FIRESTORE',
  },
  {
    legacySource: 'file:.soalpintar-question-keys.json',
    primaryTarget: 'firestore:questionKeys/{questionId}',
    ledgerTarget: 'firestore:questionKeyMeta/{examId}',
    role: 'Kunci jawaban privat lokal (kini cache/cadangan non-primer)',
    migrationStatus: 'DEPRECATED_LOCAL_PRIMARY_REPLACED_BY_FIRESTORE',
  },
] as const;

export type FirestoreStoreErrorCode =
  | 'firestore_permission_denied'
  | 'firestore_unavailable'
  | 'firestore_tx_conflict'
  | 'invalid_question_key_payload'
  | 'incomplete_question_keys';

export class FirestoreStoreError extends Error {
  code: FirestoreStoreErrorCode;
  httpStatus: number;
  details?: Record<string, unknown>;

  constructor(
    code: FirestoreStoreErrorCode,
    message: string,
    httpStatus = 503,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'FirestoreStoreError';
    this.code = code;
    this.httpStatus = httpStatus;
    if (details) this.details = details;
  }
}

export function normalizeFinalScorePolicy(raw: unknown): FinalScorePolicy {
  return raw === 'latest' || raw === 'first' ? raw : 'highest';
}

export function selectEffectiveAttempt(
  attempts: GradedResultPayload[],
  policy: FinalScorePolicy
): GradedResultPayload | undefined {
  if (!Array.isArray(attempts) || attempts.length === 0) return undefined;
  const sortedByAttempt = [...attempts].sort((a, b) => {
    const attDiff = (Number(a.attemptNumber) || 0) - (Number(b.attemptNumber) || 0);
    if (attDiff !== 0) return attDiff;
    return (Date.parse(a.submittedAt) || 0) - (Date.parse(b.submittedAt) || 0);
  });
  if (policy === 'first') return sortedByAttempt[0];
  if (policy === 'latest') return sortedByAttempt[sortedByAttempt.length - 1];
  return sortedByAttempt.reduce((best, curr) => {
    const pctDiff = (Number(curr.percentage) || 0) - (Number(best.percentage) || 0);
    if (pctDiff > 0) return curr;
    if (pctDiff < 0) return best;
    const scoreDiff = (Number(curr.score) || 0) - (Number(best.score) || 0);
    if (scoreDiff > 0) return curr;
    if (scoreDiff < 0) return best;
    return (Number(curr.attemptNumber) || 0) >= (Number(best.attemptNumber) || 0) ? curr : best;
  }, sortedByAttempt[0]);
}

export function sanitizeFirestoreDocId(raw: string, fallbackPrefix = 'doc'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  return cleaned || `${fallbackPrefix}_${Date.now()}`;
}

function stableShortHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36).padStart(6, '0');
}

export function computeLedgerDocId(studentIdentityKey: string, examId: string): string {
  const cleanIdent = String(studentIdentityKey || 'anon')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_')
    .slice(0, 80);
  const cleanExam = String(examId || 'CBT')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 32);
  return sanitizeFirestoreDocId(`${cleanIdent}__${cleanExam}`, 'ledger');
}

export function computeIdempotencyDocId(ledgerId: string, idempotencyKey: string): string {
  const raw = `${ledgerId}__${idempotencyKey}`;
  const cleanLedger = sanitizeFirestoreDocId(ledgerId, 'ledger').slice(0, 48);
  const cleanIdem = sanitizeFirestoreDocId(idempotencyKey, 'idem').slice(0, 64);
  const suffix = stableShortHash(raw);
  return sanitizeFirestoreDocId(`${cleanLedger}__${cleanIdem}_${suffix}`, 'idem');
}

export type FirestoreOperationLabel =
  | 'READ_QUESTION_KEY_META'
  | 'READ_GLOBAL_META'
  | 'READ_EXISTING_QUESTION_KEY'
  | 'WRITE_SYNCING_META'
  | 'BATCH_WRITE_QUESTION_KEYS'
  | 'VERIFY_QUESTION_KEY'
  | 'LIST_QUESTION_KEYS'
  | 'PUBLISH_COMPLETED_META'
  | 'PUBLISH_GLOBAL_META'
  | 'ROLLBACK_QUESTION_KEYS'
  | 'WRITE_FAILED_META'
  | 'READ_AUTHORITATIVE_META'
  | 'LIST_PUBLIC_QUESTIONS'
  | 'READ_EXAM_DOC'
  | 'LIST_QUESTION_KEYS_BY_EXAM'
  | 'VERIFY_QUESTION_KEY_BY_ID'
  | 'CHECK_ROOM_KEYS_EXIST'
  | 'TX_GRADE_AND_SAVE'
  | 'TX_RECORD_STUDENT_UNLOCK'
  | 'WRITE_EXAM_POLICY'
  | 'LIST_RESULT_LEDGERS_FOR_POLICY'
  | 'LIST_RESULTS_FOR_POLICY'
  | 'TX_UPDATE_RESULT_POLICY'
  | 'LIST_UNIFIED_RESULTS'
  | 'LIST_RESULT_LEDGERS'
  | 'READ_STUDENT_EFFECTIVE_LEDGER'
  | 'READ_EXISTING_STAFF_RESULT'
  | 'WRITE_STAFF_RESULT'
  | 'DELETE_EXAM_RESULT'
  | 'LIST_LEGACY_RESULTS_MIGRATION'
  | 'WRITE_MIGRATED_RESULT'
  | 'UNKNOWN_FIRESTORE_OP';

export interface FirestoreOpContext {
  operationLabel: FirestoreOperationLabel;
  collectionName: string;
  docId?: string;
}

export interface ResolvedFirebaseConfig {
  projectId: string;
  firestoreDatabaseId: string;
  configSource: 'env_and_file' | 'env_only' | 'file_only' | 'missing';
  configFileFound: boolean;
  envProjectIdPresent: boolean;
  envDatabaseIdPresent: boolean;
  projectIdMismatch: boolean;
  databaseIdMismatch: boolean;
  usingDefaultDatabaseFallback: boolean;
  mismatchWarnings: string[];
}

export interface AdminRuntimeDiagnostics {
  projectId: string;
  databaseId: string;
  usingDefaultDatabase: boolean;
  configSource: ResolvedFirebaseConfig['configSource'];
  configFileFound: boolean;
  adcUsed: boolean;
  credentialMode:
    | 'firestore_emulator'
    | 'explicit_credentials_env'
    | 'application_default_credentials';
  runtimeServiceAccount: string;
  cloudRunService: string | null;
  cloudRunRevision: string | null;
  envFlags: {
    hasFirebaseProjectIdEnv: boolean;
    hasFirebaseDatabaseIdEnv: boolean;
    hasGoogleApplicationCredentialsEnv: boolean;
    hasFirestoreEmulatorHost: boolean;
  };
  mismatchWarnings: string[];
}

const GRPC_CODE_NAMES: Record<number, string> = {
  0: 'OK',
  1: 'CANCELLED',
  2: 'UNKNOWN',
  3: 'INVALID_ARGUMENT',
  4: 'DEADLINE_EXCEEDED',
  5: 'NOT_FOUND',
  6: 'ALREADY_EXISTS',
  7: 'PERMISSION_DENIED',
  8: 'RESOURCE_EXHAUSTED',
  9: 'FAILED_PRECONDITION',
  10: 'ABORTED',
  11: 'OUT_OF_RANGE',
  12: 'UNIMPLEMENTED',
  13: 'INTERNAL',
  14: 'UNAVAILABLE',
  15: 'DATA_LOSS',
  16: 'UNAUTHENTICATED',
};

function findFirebaseAppletConfigPath(): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(ADMIN_STORE_MODULE_DIR, '..', 'firebase-applet-config.json'),
    path.resolve(ADMIN_STORE_MODULE_DIR, 'firebase-applet-config.json'),
    path.resolve(ADMIN_STORE_MODULE_DIR, '..', '..', 'firebase-applet-config.json'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // Ignore inaccessible candidate
    }
  }
  return null;
}

export function getResolvedFirebaseConfig(): ResolvedFirebaseConfig {
  const envProjectId = String(process.env.FIREBASE_PROJECT_ID || '').trim();
  const envDbId = String(process.env.FIREBASE_DATABASE_ID || '').trim();
  let fileProjectId = '';
  let fileDbId = '';
  let configFileFound = false;

  try {
    const cfgPath = findFirebaseAppletConfigPath();
    if (cfgPath) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      configFileFound = true;
      fileProjectId = String(parsed?.projectId || '').trim();
      fileDbId = String(parsed?.firestoreDatabaseId || '').trim();
    }
  } catch {
    configFileFound = false;
  }

  const projectId = envProjectId || fileProjectId;
  const resolvedDbId = envDbId || fileDbId;
  const firestoreDatabaseId = resolvedDbId || '(default)';
  const projectIdMismatch = Boolean(envProjectId && fileProjectId && envProjectId !== fileProjectId);
  const databaseIdMismatch = Boolean(envDbId && fileDbId && envDbId !== fileDbId);
  const usingDefaultDatabaseFallback = !resolvedDbId || resolvedDbId === '(default)';

  const mismatchWarnings: string[] = [];
  if (projectIdMismatch) {
    mismatchWarnings.push(
      `FIREBASE_PROJECT_ID env ("${envProjectId}") berbeda dengan firebase-applet-config.json ("${fileProjectId}").`
    );
  }
  if (databaseIdMismatch) {
    mismatchWarnings.push(
      `FIREBASE_DATABASE_ID env ("${envDbId}") berbeda dengan firebase-applet-config.json ("${fileDbId}").`
    );
  }
  if (!configFileFound && envProjectId && !envDbId) {
    mismatchWarnings.push(
      'firebase-applet-config.json tidak ditemukan dan FIREBASE_DATABASE_ID kosong; koneksi fallback ke database (default).'
    );
  } else if (configFileFound && !fileDbId && !envDbId) {
    mismatchWarnings.push(
      'firestoreDatabaseId pada firebase-applet-config.json kosong; koneksi menggunakan database (default).'
    );
  }

  const hasEnv = Boolean(envProjectId || envDbId);
  const configSource: ResolvedFirebaseConfig['configSource'] =
    hasEnv && configFileFound
      ? 'env_and_file'
      : hasEnv
        ? 'env_only'
        : configFileFound
          ? 'file_only'
          : 'missing';

  return {
    projectId,
    firestoreDatabaseId,
    configSource,
    configFileFound,
    envProjectIdPresent: Boolean(envProjectId),
    envDatabaseIdPresent: Boolean(envDbId),
    projectIdMismatch,
    databaseIdMismatch,
    usingDefaultDatabaseFallback,
    mismatchWarnings,
  };
}

export function getAdminRuntimeDiagnostics(): AdminRuntimeDiagnostics {
  const cfg = getResolvedFirebaseConfig();
  const hasEmulator = Boolean(String(process.env.FIRESTORE_EMULATOR_HOST || '').trim());
  const hasExplicitCreds = Boolean(String(process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim());
  const credentialMode: AdminRuntimeDiagnostics['credentialMode'] = hasEmulator
    ? 'firestore_emulator'
    : hasExplicitCreds
      ? 'explicit_credentials_env'
      : 'application_default_credentials';

  const adcUsed = credentialMode === 'application_default_credentials';
  const runtimeServiceAccount =
    credentialMode === 'firestore_emulator'
      ? 'FIRESTORE_EMULATOR_MODE'
      : credentialMode === 'explicit_credentials_env'
        ? 'EXPLICIT_GOOGLE_APPLICATION_CREDENTIALS_ENV'
        : 'ADC_RUNTIME_MANAGED (tidak membaca instance metadata demi keamanan)';

  return {
    projectId: cfg.projectId,
    databaseId: cfg.firestoreDatabaseId || '(default)',
    usingDefaultDatabase: cfg.usingDefaultDatabaseFallback,
    configSource: cfg.configSource,
    configFileFound: cfg.configFileFound,
    adcUsed,
    credentialMode,
    runtimeServiceAccount,
    cloudRunService: String(process.env.K_SERVICE || '').trim() || null,
    cloudRunRevision: String(process.env.K_REVISION || '').trim() || null,
    envFlags: {
      hasFirebaseProjectIdEnv: cfg.envProjectIdPresent,
      hasFirebaseDatabaseIdEnv: cfg.envDatabaseIdPresent,
      hasGoogleApplicationCredentialsEnv: hasExplicitCreds,
      hasFirestoreEmulatorHost: hasEmulator,
    },
    mismatchWarnings: cfg.mismatchWarnings,
  };
}

let cachedAdminApp: App | null = null;
let cachedAdminDb: Firestore | null = null;
let cachedAdminAppKey = '';
let cachedAdminDbKey = '';
let lastLoggedConfigWarningKey = '';

export function resetAdminFirestoreCacheForTest(): void {
  if (!isTestModeAllowed()) {
    throw new Error('resetAdminFirestoreCacheForTest only allowed in test environment.');
  }
  cachedAdminApp = null;
  cachedAdminDb = null;
  cachedAdminAppKey = '';
  cachedAdminDbKey = '';
  lastLoggedConfigWarningKey = '';
}

export function getAdminFirestoreInstance(): {
  db: Firestore;
  projectId: string;
  databaseId: string;
} {
  const cfg = getResolvedFirebaseConfig();
  if (!cfg.projectId) {
    throw new FirestoreStoreError(
      'firestore_unavailable',
      'Firebase projectId tidak ditemukan untuk menginisialisasi Admin SDK.',
      503,
      { configSource: cfg.configSource, configFileFound: cfg.configFileFound }
    );
  }

  const effectiveDbId = cfg.firestoreDatabaseId || '(default)';
  const warningKey = `${cfg.projectId}::${effectiveDbId}::${cfg.mismatchWarnings.join('|')}`;
  if (cfg.mismatchWarnings.length > 0 && lastLoggedConfigWarningKey !== warningKey) {
    lastLoggedConfigWarningKey = warningKey;
    console.warn(
      '[FirestoreAdminConfigWarning]',
      JSON.stringify({
        projectId: cfg.projectId,
        databaseId: effectiveDbId,
        configSource: cfg.configSource,
        warnings: cfg.mismatchWarnings,
      })
    );
  }

  const nextAppKey = cfg.projectId;
  const nextDbKey = `${cfg.projectId}::${effectiveDbId}`;

  if (!cachedAdminApp || cachedAdminAppKey !== nextAppKey) {
    const existingApps = getApps();
    const defaultApp = existingApps.find((a) => a.name === '[DEFAULT]');
    const namedAppName = `soalpintar_admin_${sanitizeFirestoreDocId(cfg.projectId, 'proj').slice(0, 40)}`;
    const existingNamed = existingApps.find((a) => a.name === namedAppName);

    if (
      defaultApp &&
      String(defaultApp.options?.projectId || '').trim() === cfg.projectId
    ) {
      cachedAdminApp = defaultApp;
    } else if (existingNamed) {
      cachedAdminApp = existingNamed;
    } else {
      cachedAdminApp = initializeApp(
        {
          credential: applicationDefault(),
          projectId: cfg.projectId,
        },
        defaultApp ? namedAppName : undefined
      );
    }
    cachedAdminAppKey = nextAppKey;
    cachedAdminDb = null;
    cachedAdminDbKey = '';
  }

  if (!cachedAdminDb || cachedAdminDbKey !== nextDbKey) {
    cachedAdminDb =
      effectiveDbId && effectiveDbId !== '(default)'
        ? getFirestore(cachedAdminApp, effectiveDbId)
        : getFirestore(cachedAdminApp);
    cachedAdminDbKey = nextDbKey;
  }

  return {
    db: cachedAdminDb,
    projectId: cfg.projectId,
    databaseId: effectiveDbId,
  };
}

function toIsoString(val: unknown, fallback = new Date().toISOString()): string {
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (val && typeof val === 'object' && 'toDate' in val && typeof (val as { toDate?: unknown }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string' && val.trim()) return val.trim();
  if (typeof val === 'number' && Number.isFinite(val)) return new Date(val).toISOString();
  return fallback;
}

function toMillis(val: unknown, fallback = 0): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (val && typeof val === 'object' && 'toMillis' in val && typeof (val as { toMillis?: unknown }).toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim()) {
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export function maskDiagnosticDocId(rawDocId?: string): string {
  const clean = String(rawDocId || '').trim();
  if (!clean) return '(none)';
  if (clean.startsWith('batch(')) return clean;
  const hash = stableShortHash(clean);
  if (clean.length <= 6) {
    return `***#${hash}`;
  }
  return `${clean.slice(0, 3)}***${clean.slice(-2)}#${hash}`;
}

export function sanitizeDiagnosticErrorMessage(rawMessage: unknown): string {
  let msg = String(rawMessage || '').trim();
  if (!msg) return '(empty error message)';
  msg = msg
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi, '[REDACTED_PRIVATE_KEY]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_API_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9._-]{8,}(?:\.[A-Za-z0-9._-]+)?/g, '[REDACTED_JWT]')
    .replace(
      /\b(authorization|cookie|set-cookie|password|secret|token|apiKey|api_key|private_key|refresh_token|access_token|correctAnswer)\b\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;}\]]+)/gi,
      '$1=[REDACTED]'
    )
    .replace(/\s+/g, ' ')
    .trim();
  return msg.slice(0, 400);
}

function extractOriginalErrorInfo(err: unknown): {
  rawCode: string | number | null;
  grpcStatusName: string | null;
  originalCodeLabel: string;
  reason: string | null;
  sanitizedMessage: string;
} {
  const errObj = err && typeof err === 'object' ? (err as Record<string, unknown>) : {};
  const rawCodeVal = errObj.code ?? errObj.status ?? null;
  const rawCode =
    typeof rawCodeVal === 'number' || typeof rawCodeVal === 'string' ? rawCodeVal : null;
  const numericCode =
    typeof rawCode === 'number'
      ? rawCode
      : typeof rawCode === 'string' && /^\d+$/.test(rawCode.trim())
        ? Number(rawCode.trim())
        : null;
  const grpcFromNum = numericCode !== null ? GRPC_CODE_NAMES[numericCode] || null : null;

  const rawMsg =
    errObj.message !== undefined
      ? String(errObj.message)
      : err instanceof Error
        ? err.message
        : String(err || '');
  const detailsStr = typeof errObj.details === 'string' ? errObj.details : '';
  const combinedRaw = detailsStr && !rawMsg.includes(detailsStr) ? `${rawMsg} | ${detailsStr}` : rawMsg;
  const sanitizedMessage = sanitizeDiagnosticErrorMessage(combinedRaw);

  const upperCombined = combinedRaw.toUpperCase();
  let grpcStatusName = grpcFromNum;
  if (!grpcStatusName && typeof rawCode === 'string' && /^[A-Z_]+$/.test(rawCode.trim())) {
    grpcStatusName = rawCode.trim();
  }
  if (!grpcStatusName) {
    for (const candidate of Object.values(GRPC_CODE_NAMES)) {
      if (upperCombined.includes(candidate)) {
        grpcStatusName = candidate;
        break;
      }
    }
  }

  const errorInfo =
    errObj.errorInfo && typeof errObj.errorInfo === 'object'
      ? (errObj.errorInfo as Record<string, unknown>)
      : null;
  const rawReason = errObj.reason ?? errorInfo?.reason;
  const reason = rawReason ? sanitizeDiagnosticErrorMessage(rawReason).slice(0, 120) : null;

  const originalCodeLabel =
    rawCode !== null && grpcStatusName && String(rawCode) !== grpcStatusName
      ? `${rawCode} (${grpcStatusName})`
      : rawCode !== null
        ? String(rawCode)
        : grpcStatusName || 'UNKNOWN';

  return {
    rawCode,
    grpcStatusName,
    originalCodeLabel,
    reason,
    sanitizedMessage,
  };
}

const LOGGED_DIAGNOSTIC_ERRORS = new WeakSet<object>();

export function logFirestoreDiagnosticError(
  err: unknown,
  opContext: FirestoreOpContext
): ReturnType<typeof extractOriginalErrorInfo> & {
  diagnosticRecord: Record<string, unknown>;
} {
  const errInfo = extractOriginalErrorInfo(err);
  const runtimeDiag = getAdminRuntimeDiagnostics();
  const diagnosticRecord: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    operationLabel: opContext.operationLabel,
    originalCode: errInfo.originalCodeLabel,
    rawCode: errInfo.rawCode,
    ...(errInfo.reason ? { reason: errInfo.reason } : {}),
    sanitizedMessage: errInfo.sanitizedMessage,
    collectionName: opContext.collectionName,
    maskedDocId: maskDiagnosticDocId(opContext.docId),
    projectId: runtimeDiag.projectId || '(unset)',
    databaseId: runtimeDiag.databaseId || '(default)',
    usingDefaultDatabase: runtimeDiag.usingDefaultDatabase,
    configSource: runtimeDiag.configSource,
    adcUsed: runtimeDiag.adcUsed,
    credentialMode: runtimeDiag.credentialMode,
    runtimeServiceAccount: runtimeDiag.runtimeServiceAccount,
    ...(runtimeDiag.cloudRunService ? { cloudRunService: runtimeDiag.cloudRunService } : {}),
    ...(runtimeDiag.cloudRunRevision ? { cloudRunRevision: runtimeDiag.cloudRunRevision } : {}),
  };

  if (!err || typeof err !== 'object' || !LOGGED_DIAGNOSTIC_ERRORS.has(err)) {
    if (err && typeof err === 'object') {
      LOGGED_DIAGNOSTIC_ERRORS.add(err);
    }
    console.error('[FirestoreAdminDiagnostic]', JSON.stringify(diagnosticRecord));
  }

  return {
    ...errInfo,
    diagnosticRecord,
  };
}

const FIRESTORE_OP_CONTEXT_SYMBOL = Symbol('firestoreOpContext');

function attachFirestoreOpContext(err: unknown, opContext: FirestoreOpContext): void {
  if (err && typeof err === 'object') {
    try {
      Object.defineProperty(err, FIRESTORE_OP_CONTEXT_SYMBOL, {
        value: opContext,
        enumerable: false,
        configurable: true,
      });
    } catch {
      // Ignore frozen error objects
    }
  }
}

function getAttachedFirestoreOpContext(err: unknown): FirestoreOpContext | undefined {
  if (err && typeof err === 'object' && FIRESTORE_OP_CONTEXT_SYMBOL in err) {
    return (err as Record<symbol, FirestoreOpContext>)[FIRESTORE_OP_CONTEXT_SYMBOL];
  }
  return undefined;
}

async function runLabeledFirestoreOp<T>(
  opContext: FirestoreOpContext,
  fn: () => Promise<T>,
  onTrackOp?: (ctx: FirestoreOpContext) => void
): Promise<T> {
  if (onTrackOp) onTrackOp(opContext);
  try {
    return await fn();
  } catch (err) {
    if (!(err instanceof FirestoreStoreError)) {
      attachFirestoreOpContext(err, opContext);
      logFirestoreDiagnosticError(err, opContext);
    }
    throw err;
  }
}

function mapAdminError(
  err: unknown,
  contextLabel: string,
  opContext?: FirestoreOpContext
): FirestoreStoreError {
  if (err instanceof FirestoreStoreError) return err;
  const resolvedOp: FirestoreOpContext =
    getAttachedFirestoreOpContext(err) ||
    opContext || {
      operationLabel: 'UNKNOWN_FIRESTORE_OP',
      collectionName: 'unknown',
    };
  const { rawCode, grpcStatusName, originalCodeLabel, reason, sanitizedMessage } =
    logFirestoreDiagnosticError(err, resolvedOp);
  const runtimeDiag = getAdminRuntimeDiagnostics();
  const upperMsg = sanitizedMessage.toUpperCase();

  const details: Record<string, unknown> = {
    operationLabel: resolvedOp.operationLabel,
    collectionName: resolvedOp.collectionName,
    maskedDocId: maskDiagnosticDocId(resolvedOp.docId),
    originalCode: originalCodeLabel,
    rawCode,
    ...(reason ? { reason } : {}),
    sanitizedMessage,
    projectId: runtimeDiag.projectId || '(unset)',
    databaseId: runtimeDiag.databaseId || '(default)',
    adcUsed: runtimeDiag.adcUsed,
    credentialMode: runtimeDiag.credentialMode,
    configSource: runtimeDiag.configSource,
    ...(runtimeDiag.cloudRunRevision ? { cloudRunRevision: runtimeDiag.cloudRunRevision } : {}),
    nextCheck:
      'Periksa log server [FirestoreAdminDiagnostic] untuk operationLabel, collectionName, originalCode, projectId, databaseId, status API Firestore, dan service account revisi Cloud Run aktif.',
  };

  if (
    rawCode === 7 ||
    grpcStatusName === 'PERMISSION_DENIED' ||
    upperMsg.includes('PERMISSION_DENIED')
  ) {
    return new FirestoreStoreError(
      'firestore_permission_denied',
      `Operasi Firestore Admin SDK gagal dengan PERMISSION_DENIED pada tahap ${resolvedOp.operationLabel} (koleksi: ${resolvedOp.collectionName}, kode asli: ${originalCodeLabel}) saat ${contextLabel}. Target projectId="${runtimeDiag.projectId || '(unset)'}", databaseId="${runtimeDiag.databaseId}". Periksa log server [FirestoreAdminDiagnostic] untuk memastikan operasi gagal, status Cloud Firestore API, kesesuaian databaseId, serta identitas ADC/IAM service account runtime aktif.`,
      503,
      details
    );
  }
  if (rawCode === 10 || grpcStatusName === 'ABORTED' || upperMsg.includes('ABORTED')) {
    return new FirestoreStoreError(
      'firestore_tx_conflict',
      `Konflik transaksi serentak Firestore pada tahap ${resolvedOp.operationLabel} (koleksi: ${resolvedOp.collectionName}, kode asli: ${originalCodeLabel}) saat ${contextLabel}.`,
      409,
      details
    );
  }
  return new FirestoreStoreError(
    'firestore_unavailable',
    `Operasi Firestore gagal pada tahap ${resolvedOp.operationLabel} (koleksi: ${resolvedOp.collectionName}, kode asli: ${originalCodeLabel}) saat ${contextLabel}. Target projectId="${runtimeDiag.projectId || '(unset)'}", databaseId="${runtimeDiag.databaseId}".`,
    503,
    details
  );
}

// ============================================================================
// Abstract Transactional Store Driver (Live Firebase Admin SDK OR Test Driver)
// ============================================================================

export interface StoreDocSnapshot {
  exists: boolean;
  id: string;
  data: DocumentData | undefined;
}

export interface StoreTransactionContext {
  get(collectionName: string, docId: string): Promise<StoreDocSnapshot>;
  set(collectionName: string, docId: string, data: DocumentData, opts?: { merge?: boolean }): void;
  delete(collectionName: string, docId: string): void;
}

export interface BatchWriteOp {
  op: 'set' | 'delete';
  collectionName: string;
  docId: string;
  data?: DocumentData;
  merge?: boolean;
}

export interface FirestoreAdminDriver {
  kind: 'firebase_admin_live' | 'test_transactional_memory';
  getDoc(collectionName: string, docId: string): Promise<StoreDocSnapshot>;
  setDoc(collectionName: string, docId: string, data: DocumentData, opts?: { merge?: boolean }): Promise<void>;
  deleteDoc(collectionName: string, docId: string): Promise<void>;
  listDocs(
    collectionName: string,
    filter?: { field: string; value: string | number | boolean }
  ): Promise<Array<{ id: string; data: DocumentData }>>;
  runTransaction<T>(fn: (tx: StoreTransactionContext) => Promise<T>): Promise<T>;
  commitBatch?(
    ops: BatchWriteOp[],
    options?: { chunkSize?: number }
  ): Promise<{ batchCount: number; opCount: number }>;
}

async function commitDriverBatch(
  driver: FirestoreAdminDriver,
  ops: BatchWriteOp[],
  chunkSize: number = FIRESTORE_BATCH_LIMIT
): Promise<{ batchCount: number; opCount: number }> {
  if (ops.length === 0) return { batchCount: 0, opCount: 0 };
  const safeChunkSize = Math.min(FIRESTORE_BATCH_LIMIT, Math.max(1, Math.round(chunkSize)));
  if (typeof driver.commitBatch === 'function') {
    return driver.commitBatch(ops, { chunkSize: safeChunkSize });
  }
  let batchCount = 0;
  for (let i = 0; i < ops.length; i += safeChunkSize) {
    batchCount += 1;
    const chunk = ops.slice(i, i + safeChunkSize);
    for (const item of chunk) {
      if (item.op === 'delete') {
        await driver.deleteDoc(item.collectionName, item.docId);
      } else {
        await driver.setDoc(item.collectionName, item.docId, item.data || {}, {
          merge: Boolean(item.merge),
        });
      }
    }
  }
  return { batchCount, opCount: ops.length };
}

function createLiveFirestoreAdminDriver(): FirestoreAdminDriver {
  return {
    kind: 'firebase_admin_live',
    async getDoc(collectionName, docId) {
      const { db } = getAdminFirestoreInstance();
      const snap = await db.collection(collectionName).doc(docId).get();
      return { exists: snap.exists, id: snap.id, data: snap.data() };
    },
    async setDoc(collectionName, docId, data, opts) {
      const { db } = getAdminFirestoreInstance();
      await db.collection(collectionName).doc(docId).set(data, opts?.merge ? { merge: true } : {});
    },
    async deleteDoc(collectionName, docId) {
      const { db } = getAdminFirestoreInstance();
      await db.collection(collectionName).doc(docId).delete();
    },
    async listDocs(collectionName, filter) {
      const { db } = getAdminFirestoreInstance();
      const colRef = db.collection(collectionName);
      const snap = filter ? await colRef.where(filter.field, '==', filter.value).get() : await colRef.get();
      return snap.docs.map((d) => ({ id: d.id, data: d.data() }));
    },
    async commitBatch(ops, options) {
      if (ops.length === 0) return { batchCount: 0, opCount: 0 };
      const { db } = getAdminFirestoreInstance();
      const safeChunk = Math.min(
        FIRESTORE_BATCH_LIMIT,
        Math.max(1, Math.round(options?.chunkSize || FIRESTORE_BATCH_LIMIT))
      );
      let batchCount = 0;
      for (let i = 0; i < ops.length; i += safeChunk) {
        const chunk = ops.slice(i, i + safeChunk);
        const batch = db.batch();
        for (const item of chunk) {
          const ref = db.collection(item.collectionName).doc(item.docId);
          if (item.op === 'delete') {
            batch.delete(ref);
          } else if (item.merge) {
            batch.set(ref, item.data || {}, { merge: true });
          } else {
            batch.set(ref, item.data || {});
          }
        }
        await batch.commit();
        batchCount += 1;
      }
      return { batchCount, opCount: ops.length };
    },
    async runTransaction<T>(fn: (tx: StoreTransactionContext) => Promise<T>): Promise<T> {
      const { db } = getAdminFirestoreInstance();
      return db.runTransaction(async (adminTx) => {
        const ctx: StoreTransactionContext = {
          async get(collectionName, docId) {
            const snap = await adminTx.get(db.collection(collectionName).doc(docId));
            return { exists: snap.exists, id: snap.id, data: snap.data() };
          },
          set(collectionName, docId, data, opts) {
            const ref = db.collection(collectionName).doc(docId);
            if (opts?.merge) {
              adminTx.set(ref, data, { merge: true });
            } else {
              adminTx.set(ref, data);
            }
          },
          delete(collectionName, docId) {
            adminTx.delete(db.collection(collectionName).doc(docId));
          },
        };
        return fn(ctx);
      });
    },
  };
}

/**
 * Optimistic-concurrency transactional Firestore simulator strictly for `NODE_ENV === 'test'`.
 * Simulates real Firestore snapshot reads + version-check commits across multiple server instances
 * sharing the same backing store (and retries on read-set version conflict just like Firestore SDK).
 */
export class InMemoryTransactionalFirestoreDriver implements FirestoreAdminDriver {
  readonly kind = 'test_transactional_memory' as const;
  private collections = new Map<string, Map<string, { version: number; data: DocumentData }>>();
  private commitCounter = 0;
  private batchFaultHook: ((batchIndex: number, ops: BatchWriteOp[]) => void) | null = null;

  clearAll(): void {
    this.collections.clear();
    this.commitCounter = 0;
    this.batchFaultHook = null;
  }

  setBatchFaultHook(hook: ((batchIndex: number, ops: BatchWriteOp[]) => void) | null): void {
    this.batchFaultHook = hook;
  }

  seedDoc(collectionName: string, docId: string, data: DocumentData): void {
    let col = this.collections.get(collectionName);
    if (!col) {
      col = new Map();
      this.collections.set(collectionName, col);
    }
    this.commitCounter += 1;
    col.set(docId, { version: this.commitCounter, data: structuredClone(data) });
  }

  getSnapshotCounts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [k, v] of this.collections.entries()) {
      out[k] = v.size;
    }
    return out;
  }

  async getDoc(collectionName: string, docId: string): Promise<StoreDocSnapshot> {
    const entry = this.collections.get(collectionName)?.get(docId);
    if (!entry) return { exists: false, id: docId, data: undefined };
    return { exists: true, id: docId, data: structuredClone(entry.data) };
  }

  async setDoc(
    collectionName: string,
    docId: string,
    data: DocumentData,
    opts?: { merge?: boolean }
  ): Promise<void> {
    let col = this.collections.get(collectionName);
    if (!col) {
      col = new Map();
      this.collections.set(collectionName, col);
    }
    const prev = col.get(docId);
    this.commitCounter += 1;
    const nextData =
      opts?.merge && prev ? { ...structuredClone(prev.data), ...structuredClone(data) } : structuredClone(data);
    col.set(docId, { version: this.commitCounter, data: nextData });
  }

  async deleteDoc(collectionName: string, docId: string): Promise<void> {
    this.collections.get(collectionName)?.delete(docId);
  }

  async commitBatch(
    ops: BatchWriteOp[],
    options?: { chunkSize?: number }
  ): Promise<{ batchCount: number; opCount: number }> {
    if (ops.length === 0) return { batchCount: 0, opCount: 0 };
    const safeChunk = Math.min(
      FIRESTORE_BATCH_LIMIT,
      Math.max(1, Math.round(options?.chunkSize || FIRESTORE_BATCH_LIMIT))
    );
    let batchIndex = 0;
    for (let i = 0; i < ops.length; i += safeChunk) {
      const chunk = ops.slice(i, i + safeChunk);
      if (this.batchFaultHook) {
        this.batchFaultHook(batchIndex, chunk);
      }
      for (const item of chunk) {
        if (item.op === 'delete') {
          await this.deleteDoc(item.collectionName, item.docId);
        } else {
          await this.setDoc(item.collectionName, item.docId, item.data || {}, {
            merge: Boolean(item.merge),
          });
        }
      }
      batchIndex += 1;
    }
    return { batchCount: batchIndex, opCount: ops.length };
  }

  async listDocs(
    collectionName: string,
    filter?: { field: string; value: string | number | boolean }
  ): Promise<Array<{ id: string; data: DocumentData }>> {
    const col = this.collections.get(collectionName);
    if (!col) return [];
    const out: Array<{ id: string; data: DocumentData }> = [];
    for (const [id, entry] of col.entries()) {
      if (filter && entry.data?.[filter.field] !== filter.value) continue;
      out.push({ id, data: structuredClone(entry.data) });
    }
    return out;
  }

  async runTransaction<T>(fn: (tx: StoreTransactionContext) => Promise<T>): Promise<T> {
    const maxAttempts = 12;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const readVersions = new Map<string, number>();
      const stagedWrites: Array<{
        op: 'set' | 'delete';
        collectionName: string;
        docId: string;
        data?: DocumentData;
        merge?: boolean;
      }> = [];

      const ctx: StoreTransactionContext = {
        get: async (collectionName, docId) => {
          // Yield to microtask/macrotask loop so parallel calls interleave realistically
          await Promise.resolve();
          const key = `${collectionName}/${docId}`;
          const entry = this.collections.get(collectionName)?.get(docId);
          if (!readVersions.has(key)) {
            readVersions.set(key, entry ? entry.version : 0);
          }
          if (!entry) return { exists: false, id: docId, data: undefined };
          return { exists: true, id: docId, data: structuredClone(entry.data) };
        },
        set: (collectionName, docId, data, opts) => {
          stagedWrites.push({
            op: 'set',
            collectionName,
            docId,
            data: structuredClone(data),
            merge: Boolean(opts?.merge),
          });
        },
        delete: (collectionName, docId) => {
          stagedWrites.push({ op: 'delete', collectionName, docId });
        },
      };

      const result = await fn(ctx);

      // Atomic validation & commit synchronously
      let conflict = false;
      for (const [key, seenVersion] of readVersions.entries()) {
        const slashIdx = key.indexOf('/');
        const colName = key.slice(0, slashIdx);
        const docId = key.slice(slashIdx + 1);
        const currentVersion = this.collections.get(colName)?.get(docId)?.version ?? 0;
        if (currentVersion !== seenVersion) {
          conflict = true;
          break;
        }
      }

      if (conflict) {
        if (attempt === maxAttempts - 1) {
          throw new FirestoreStoreError(
            'firestore_tx_conflict',
            'Transaksi Firestore gagal setelah batas percobaan ulang karena konflik paralel.',
            409
          );
        }
        await new Promise((r) => setTimeout(r, 2 + attempt));
        continue;
      }

      for (const w of stagedWrites) {
        let col = this.collections.get(w.collectionName);
        if (!col) {
          col = new Map();
          this.collections.set(w.collectionName, col);
        }
        if (w.op === 'delete') {
          col.delete(w.docId);
        } else {
          this.commitCounter += 1;
          const prev = col.get(w.docId);
          const merged =
            w.merge && prev ? { ...structuredClone(prev.data), ...(w.data || {}) } : w.data || {};
          col.set(w.docId, { version: this.commitCounter, data: merged });
        }
      }
      return result;
    }
    throw new FirestoreStoreError('firestore_tx_conflict', 'Transaksi gagal diselesaikan.', 409);
  }
}

function isTestModeAllowed(): boolean {
  return process.env.NODE_ENV === 'test' || process.env.SOALPINTAR_ALLOW_TEST_HOOKS === '1';
}

const defaultLiveDriver = createLiveFirestoreAdminDriver();
const defaultTestDriver = new InMemoryTransactionalFirestoreDriver();
let activeDriverOverride: FirestoreAdminDriver | null = null;

export function setFirebaseAdminDriverForTest(driver: FirestoreAdminDriver | null): void {
  if (!isTestModeAllowed()) {
    throw new Error('Firebase Admin test driver override only allowed in test environment.');
  }
  activeDriverOverride = driver;
}

export function getDefaultTestFirestoreDriver(): InMemoryTransactionalFirestoreDriver {
  if (!isTestModeAllowed()) {
    throw new Error('Default test Firestore driver only allowed in test environment.');
  }
  return defaultTestDriver;
}

export function getActiveFirestoreDriver(): FirestoreAdminDriver {
  if (isTestModeAllowed()) {
    return activeDriverOverride ?? defaultTestDriver;
  }
  return defaultLiveDriver;
}

// ============================================================================
// Versioned Server Cache for Authoritative Question Keys (Non-Primary Cache)
// ============================================================================

const QUESTION_KEY_CACHE_TTL_MS = 10_000;

interface ExamKeyCacheBucket {
  keyVersion: number;
  loadedAtMs: number;
  entriesById: Map<string, StoredQuestionKeyEntry>;
}

const serverQuestionKeyCacheByExam = new Map<string, ExamKeyCacheBucket>();

export function clearServerQuestionKeyCache(): void {
  serverQuestionKeyCacheByExam.clear();
}

function normalizeQuestionKeyDoc(id: string, data: DocumentData): StoredQuestionKeyEntry {
  const qType =
    data.type === 'pgk_mcma' ||
    data.type === 'pgk_kategori' ||
    data.type === 'isian' ||
    data.type === 'uraian'
      ? data.type
      : 'pilihan_ganda';
  const cleanExamId = data.examId
    ? String(data.examId).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32)
    : undefined;
  return {
    questionId: sanitizeFirestoreDocId(String(data.questionId || id), 'q'),
    ...(cleanExamId ? { examId: cleanExamId } : {}),
    subject: String(data.subject || 'Umum').trim().slice(0, 100) || 'Umum',
    grade: String(data.grade || 'SMP').trim().slice(0, 60) || 'SMP',
    number: Math.min(500, Math.max(1, Math.round(Number(data.number) || 1))),
    type: qType,
    options: Array.isArray(data.options)
      ? data.options.slice(0, 6).map((o: any, idx: number) => ({
          key: String(o?.key || String.fromCharCode(65 + idx)).trim().slice(0, 8),
          text: String(o?.text || '').trim().slice(0, 2000),
        }))
      : [],
    categoryLabels: Array.isArray(data.categoryLabels)
      ? data.categoryLabels.slice(0, 6).map((c: unknown) => String(c || '').trim().slice(0, 100)).filter(Boolean)
      : [],
    statements: Array.isArray(data.statements)
      ? data.statements.slice(0, 20).map((s: any, idx: number) => ({
          id: sanitizeFirestoreDocId(String(s?.id || `st_${idx + 1}`), 'st'),
          text: String(s?.text || '').trim().slice(0, 1000),
          correctCategory: String(s?.correctCategory || '').trim().slice(0, 100),
        }))
      : [],
    correctAnswer: String(data.correctAnswer ?? '').trim().slice(0, 1000),
    ...(data.explanation ? { explanation: String(data.explanation).trim().slice(0, 4000) } : {}),
    ...(data.cognitiveLevel ? { cognitiveLevel: String(data.cognitiveLevel).trim().slice(0, 32) } : {}),
    points: Math.min(1000, Math.max(0, Number.isFinite(Number(data.points)) ? Number(data.points) : 10)),
    ...(data.ownerId ? { ownerId: String(data.ownerId) } : {}),
    ...(data.primaryAdminEmail ? { primaryAdminEmail: String(data.primaryAdminEmail).toLowerCase() } : {}),
    ...(Array.isArray(data.sharedEmails) ? { sharedEmails: data.sharedEmails.map(String) } : {}),
    ...(Number.isFinite(Number(data.keyVersion)) ? { keyVersion: Number(data.keyVersion) } : {}),
    updatedAt: toIsoString(data.updatedAt),
  };
}

export type QuestionKeySyncStatus = 'syncing' | 'completed' | 'failed' | 'none';

export function validateQuestionKeyEntry(entry: StoredQuestionKeyEntry): string | null {
  const safeId = sanitizeFirestoreDocId(String(entry.questionId || ''), '');
  if (!entry.questionId || !safeId || safeId.startsWith('doc_')) {
    return 'questionId tidak valid atau kosong';
  }
  if (!Number.isFinite(Number(entry.number)) || Number(entry.number) < 1) {
    return `nomor soal tidak valid pada ${entry.questionId}`;
  }
  if (!Number.isFinite(Number(entry.points)) || Number(entry.points) <= 0) {
    return `bobot poin soal ${entry.questionId} harus lebih besar dari 0`;
  }
  if (entry.type === 'pgk_kategori') {
    const stmts = Array.isArray(entry.statements) ? entry.statements : [];
    if (stmts.length === 0) {
      return `soal pgk_kategori ${entry.questionId} wajib memiliki daftar pernyataan`;
    }
    const allowedLabels = (entry.categoryLabels || [])
      .map((l) => String(l || '').trim().toLowerCase())
      .filter(Boolean);
    for (let i = 0; i < stmts.length; i++) {
      const cat = String(stmts[i]?.correctCategory || '').trim();
      if (!cat) {
        return `pernyataan ke-${i + 1} pada ${entry.questionId} tidak memiliki correctCategory`;
      }
      if (allowedLabels.length > 0 && !allowedLabels.includes(cat.toLowerCase())) {
        return `kategori "${cat}" pada ${entry.questionId} tidak cocok dengan categoryLabels`;
      }
    }
    return null;
  }

  const ans = String(entry.correctAnswer || '').trim();
  if (!ans) {
    return `kunci jawaban (correctAnswer) kosong pada ${entry.questionId}`;
  }
  if (entry.type === 'pilihan_ganda' && Array.isArray(entry.options) && entry.options.length > 0) {
    const ansUpper = ans.toUpperCase();
    const matchesOption = entry.options.some((o) => {
      const k = String(o?.key || '').trim().toUpperCase();
      const t = String(o?.text || '').trim().toUpperCase();
      return (k && (ansUpper === k || ansUpper.startsWith(`${k}.`))) || (t && ansUpper === t);
    });
    if (!matchesOption) {
      return `kunci "${ans}" pada ${entry.questionId} tidak cocok dengan pilihan jawaban yang tersedia`;
    }
  }
  if (entry.type === 'pgk_mcma' && Array.isArray(entry.options) && entry.options.length > 0) {
    const parts = ans.split(/[,;|]+/).map((p) => p.trim().toUpperCase()).filter(Boolean);
    if (parts.length === 0) {
      return `kunci MCMA kosong pada ${entry.questionId}`;
    }
  }
  return null;
}

export async function syncQuestionKeysToFirestore(params: {
  entries: StoredQuestionKeyEntry[];
  ownerId: string;
  primaryAdminEmail: string;
  sharedEmails?: string[];
  batchChunkSizeForTest?: number;
}): Promise<{ syncedCount: number; keyVersion: number; syncStatus: 'completed'; batchCount: number }> {
  if (params.entries.length === 0) {
    return { syncedCount: 0, keyVersion: Date.now(), syncStatus: 'completed', batchCount: 0 };
  }

  // 1. Validate EVERY entry strictly BEFORE touching Firestore or cache
  const validationErrors: Array<{ questionId: string; reason: string }> = [];
  const dedupedById = new Map<string, StoredQuestionKeyEntry>();
  for (const entry of params.entries) {
    const errReason = validateQuestionKeyEntry(entry);
    if (errReason) {
      validationErrors.push({ questionId: String(entry.questionId || '(kosong)'), reason: errReason });
      continue;
    }
    const safeQId = sanitizeFirestoreDocId(entry.questionId, 'q');
    dedupedById.set(safeQId, entry);
  }

  if (validationErrors.length > 0) {
    const preview = validationErrors
      .slice(0, 5)
      .map((v) => `${v.questionId}: ${v.reason}`)
      .join('; ');
    throw new FirestoreStoreError(
      'invalid_question_key_payload',
      `Sinkronisasi kunci jawaban ditolak karena data tidak lengkap/valid (${validationErrors.length} soal): ${preview}`,
      422,
      { validationErrors }
    );
  }

  const normalizedEntries = Array.from(dedupedById.entries());
  const driver = getActiveFirestoreDriver();
  const nowIso = new Date().toISOString();
  const prevTimestampVersion = Date.now();

  const touchedExamIds = new Set<string>();
  const entriesByExam = new Map<string, Array<{ safeQId: string; entry: StoredQuestionKeyEntry }>>();
  for (const [safeQId, entry] of normalizedEntries) {
    const cleanExamId = entry.examId
      ? entry.examId.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32)
      : '';
    const bucketKey = cleanExamId || '__UNSCOPED__';
    if (cleanExamId) touchedExamIds.add(cleanExamId);
    const list = entriesByExam.get(bucketKey) || [];
    list.push({ safeQId, entry });
    entriesByExam.set(bucketKey, list);
  }

  // Track previous meta & doc states so any mid-sync failure preserves 100% of prior keys & activeVersion
  const prevMetaByExam = new Map<string, DocumentData | null>();
  const rollbackSnapshots = new Map<string, DocumentData | null>();
  let keyVersion = prevTimestampVersion;
  let activeOp: FirestoreOpContext = {
    operationLabel: 'READ_QUESTION_KEY_META',
    collectionName: QUESTION_KEY_META_COLLECTION,
  };
  const trackOp = (ctx: FirestoreOpContext) => {
    activeOp = ctx;
  };

  try {
    // 2. Read existing metadata & pre-sync key snapshots
    for (const examId of touchedExamIds) {
      const metaSnap = await runLabeledFirestoreOp(
        {
          operationLabel: 'READ_QUESTION_KEY_META',
          collectionName: QUESTION_KEY_META_COLLECTION,
          docId: examId,
        },
        () => driver.getDoc(QUESTION_KEY_META_COLLECTION, examId),
        trackOp
      );
      prevMetaByExam.set(examId, metaSnap.exists && metaSnap.data ? metaSnap.data : null);
      const prevActive = Number(metaSnap.data?.activeVersion ?? metaSnap.data?.version ?? 0);
      const prevPending = Number(metaSnap.data?.pendingVersion || 0);
      if (keyVersion <= Math.max(prevActive, prevPending)) {
        keyVersion = Math.max(prevActive, prevPending) + 1;
      }
    }
    const globalMetaSnap = await runLabeledFirestoreOp(
      {
        operationLabel: 'READ_GLOBAL_META',
        collectionName: QUESTION_KEY_META_COLLECTION,
        docId: '__GLOBAL__',
      },
      () => driver.getDoc(QUESTION_KEY_META_COLLECTION, '__GLOBAL__'),
      trackOp
    );
    const prevGlobalMeta = globalMetaSnap.exists && globalMetaSnap.data ? globalMetaSnap.data : null;
    const prevGlobalVer = Number(prevGlobalMeta?.activeVersion ?? prevGlobalMeta?.version ?? 0);
    if (keyVersion <= prevGlobalVer) {
      keyVersion = prevGlobalVer + 1;
    }

    const writeOps: BatchWriteOp[] = [];
    const stagedPayloads = new Map<string, { bucketKey: string; payload: DocumentData }>();

    for (const [safeQId, entry] of normalizedEntries) {
      const existing = await runLabeledFirestoreOp(
        {
          operationLabel: 'READ_EXISTING_QUESTION_KEY',
          collectionName: QUESTION_KEYS_COLLECTION,
          docId: safeQId,
        },
        () => driver.getDoc(QUESTION_KEYS_COLLECTION, safeQId),
        trackOp
      );
      rollbackSnapshots.set(safeQId, existing.exists && existing.data ? structuredClone(existing.data) : null);

      const createdAt = existing.exists && existing.data?.createdAt ? existing.data.createdAt : nowIso;
      const resolvedOwnerId =
        existing.exists && typeof existing.data?.ownerId === 'string' && existing.data.ownerId
          ? String(existing.data.ownerId)
          : sanitizeFirestoreDocId(params.ownerId, 'staff');
      const cleanExamId = entry.examId
        ? entry.examId.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32)
        : '';

      const docPayload: DocumentData = {
        questionId: safeQId,
        ownerId: resolvedOwnerId,
        primaryAdminEmail: (existing.data?.primaryAdminEmail || params.primaryAdminEmail || '').toLowerCase(),
        ...(params.sharedEmails && params.sharedEmails.length > 0
          ? { sharedEmails: params.sharedEmails }
          : existing.data?.sharedEmails
            ? { sharedEmails: existing.data.sharedEmails }
            : {}),
        examId: cleanExamId,
        subject: entry.subject || 'Umum',
        grade: entry.grade || 'SMP',
        number: Math.max(1, Math.round(Number(entry.number) || 1)),
        type: entry.type,
        options: entry.options,
        categoryLabels: entry.categoryLabels,
        statements: entry.statements,
        correctAnswer: String(entry.correctAnswer ?? ''),
        explanation: String(entry.explanation || existing.data?.explanation || ''),
        cognitiveLevel: String(entry.cognitiveLevel || existing.data?.cognitiveLevel || 'C2'),
        points: Math.max(0, Number.isFinite(Number(entry.points)) ? Number(entry.points) : 10),
        keyVersion,
        createdAt,
        updatedAt: nowIso,
      };
      writeOps.push({
        op: 'set',
        collectionName: QUESTION_KEYS_COLLECTION,
        docId: safeQId,
        data: docPayload,
      });
      stagedPayloads.set(safeQId, { bucketKey: cleanExamId || '__UNSCOPED__', payload: docPayload });
    }

    // 3. Mark meta as 'syncing' WITHOUT advancing activeVersion/version
    for (const examId of touchedExamIds) {
      const prevMeta = prevMetaByExam.get(examId);
      const prevActive = Number(prevMeta?.activeVersion ?? prevMeta?.version ?? 0);
      const examList = entriesByExam.get(examId) || [];
      await runLabeledFirestoreOp(
        {
          operationLabel: 'WRITE_SYNCING_META',
          collectionName: QUESTION_KEY_META_COLLECTION,
          docId: examId,
        },
        () =>
          driver.setDoc(QUESTION_KEY_META_COLLECTION, examId, {
            examId,
            version: prevActive,
            activeVersion: prevActive,
            pendingVersion: keyVersion,
            syncStatus: 'syncing' satisfies QuestionKeySyncStatus,
            expectedQuestionCount: examList.length,
            syncedQuestionCount: 0,
            questionCount: Number(prevMeta?.questionCount || 0),
            ...(Array.isArray(prevMeta?.syncedQuestionIds) ? { syncedQuestionIds: prevMeta.syncedQuestionIds } : {}),
            lastError: '',
            updatedAt: nowIso,
          }),
        trackOp
      );
    }

    // 4. Commit all key writes in Firestore-safe batches (<= 450 ops per batch)
    const firstBatchDocMasked = maskDiagnosticDocId(writeOps[0]?.docId);
    const batchResult = await runLabeledFirestoreOp(
      {
        operationLabel: 'BATCH_WRITE_QUESTION_KEYS',
        collectionName: QUESTION_KEYS_COLLECTION,
        docId: `batch(${writeOps.length}_ops:${firstBatchDocMasked})`,
      },
      () => commitDriverBatch(driver, writeOps, params.batchChunkSizeForTest),
      trackOp
    );

    // 5. Post-batch verification: ensure every written key doc has expected keyVersion before publishing activeVersion
    for (const [safeQId] of normalizedEntries) {
      const verifiedSnap = await runLabeledFirestoreOp(
        {
          operationLabel: 'VERIFY_QUESTION_KEY',
          collectionName: QUESTION_KEYS_COLLECTION,
          docId: safeQId,
        },
        () => driver.getDoc(QUESTION_KEYS_COLLECTION, safeQId),
        trackOp
      );
      if (!verifiedSnap.exists || Number(verifiedSnap.data?.keyVersion || 0) !== keyVersion) {
        throw new Error(`Verifikasi pasca-batch gagal pada butir kunci soal "${safeQId}".`);
      }
    }

    // 6. Publish verified activeVersion & syncStatus='completed' in questionKeyMeta
    for (const examId of touchedExamIds) {
      const examDocs = await runLabeledFirestoreOp(
        {
          operationLabel: 'LIST_QUESTION_KEYS',
          collectionName: QUESTION_KEYS_COLLECTION,
          docId: examId,
        },
        () =>
          driver.listDocs(QUESTION_KEYS_COLLECTION, {
            field: 'examId',
            value: examId,
          }),
        trackOp
      );
      const verifiedExamIds = examDocs
        .map((d) => sanitizeFirestoreDocId(String(d.data?.questionId || d.id), 'q'))
        .sort();
      const examList = entriesByExam.get(examId) || [];
      await runLabeledFirestoreOp(
        {
          operationLabel: 'PUBLISH_COMPLETED_META',
          collectionName: QUESTION_KEY_META_COLLECTION,
          docId: examId,
        },
        () =>
          driver.setDoc(QUESTION_KEY_META_COLLECTION, examId, {
            examId,
            version: keyVersion,
            activeVersion: keyVersion,
            pendingVersion: null,
            syncStatus: 'completed' satisfies QuestionKeySyncStatus,
            expectedQuestionCount: examList.length,
            syncedQuestionCount: examList.length,
            questionCount: examDocs.length,
            syncedQuestionIds: verifiedExamIds.slice(0, 500),
            lastSyncedAt: nowIso,
            lastError: '',
            updatedAt: nowIso,
          }),
        trackOp
      );

      // Atomically swap server cache for this exam ONLY AFTER meta publish succeeds
      const entriesMap = new Map<string, StoredQuestionKeyEntry>();
      for (const d of examDocs) {
        const mapped = normalizeQuestionKeyDoc(d.id, d.data);
        entriesMap.set(mapped.questionId, mapped);
      }
      serverQuestionKeyCacheByExam.set(examId, {
        keyVersion,
        loadedAtMs: Date.now(),
        entriesById: entriesMap,
      });
    }

    // Also update cache bucket for unscoped keys if any
    const unscopedEntries = entriesByExam.get('__UNSCOPED__');
    if (unscopedEntries && unscopedEntries.length > 0) {
      const existingBucket = serverQuestionKeyCacheByExam.get('__UNSCOPED__') || {
        keyVersion,
        loadedAtMs: Date.now(),
        entriesById: new Map(),
      };
      existingBucket.keyVersion = keyVersion;
      existingBucket.loadedAtMs = Date.now();
      for (const { safeQId } of unscopedEntries) {
        const staged = stagedPayloads.get(safeQId);
        if (staged) {
          existingBucket.entriesById.set(safeQId, normalizeQuestionKeyDoc(safeQId, staged.payload));
        }
      }
      serverQuestionKeyCacheByExam.set('__UNSCOPED__', existingBucket);
    }

    await runLabeledFirestoreOp(
      {
        operationLabel: 'PUBLISH_GLOBAL_META',
        collectionName: QUESTION_KEY_META_COLLECTION,
        docId: '__GLOBAL__',
      },
      () =>
        driver.setDoc(QUESTION_KEY_META_COLLECTION, '__GLOBAL__', {
          examId: '__GLOBAL__',
          version: keyVersion,
          activeVersion: keyVersion,
          syncStatus: 'completed' satisfies QuestionKeySyncStatus,
          syncedQuestionCount: normalizedEntries.length,
          updatedAt: nowIso,
        }),
      trackOp
    );

    return {
      syncedCount: normalizedEntries.length,
      keyVersion,
      syncStatus: 'completed',
      batchCount: batchResult.batchCount,
    };
  } catch (err) {
    const failedOp = getAttachedFirestoreOpContext(err) || activeOp;
    const sanitizedErrMsg = sanitizeDiagnosticErrorMessage(
      err instanceof Error ? err.message : String(err || 'Batch sync gagal')
    );

    // Roll back ALL partial writes in questionKeys so previous version stays 100% intact
    if (rollbackSnapshots.size > 0) {
      const rollbackOps: BatchWriteOp[] = [];
      for (const [safeQId, prevData] of rollbackSnapshots.entries()) {
        if (prevData === null) {
          rollbackOps.push({ op: 'delete', collectionName: QUESTION_KEYS_COLLECTION, docId: safeQId });
        } else {
          rollbackOps.push({
            op: 'set',
            collectionName: QUESTION_KEYS_COLLECTION,
            docId: safeQId,
            data: prevData,
          });
        }
      }
      const rollbackCtx: FirestoreOpContext = {
        operationLabel: 'ROLLBACK_QUESTION_KEYS',
        collectionName: QUESTION_KEYS_COLLECTION,
        docId: `batch(${rollbackOps.length}_ops:${maskDiagnosticDocId(rollbackOps[0]?.docId)})`,
      };
      try {
        await runLabeledFirestoreOp(rollbackCtx, () =>
          commitDriverBatch(driver, rollbackOps, FIRESTORE_BATCH_LIMIT)
        );
      } catch (rollbackErr) {
        // Best-effort rollback when underlying Firestore driver is unreachable/denied
        logFirestoreDiagnosticError(rollbackErr, rollbackCtx);
      }
    }

    // Never allow server cache to retain partial or stale failed state
    for (const examId of touchedExamIds) {
      serverQuestionKeyCacheByExam.delete(examId);
    }
    serverQuestionKeyCacheByExam.delete('__UNSCOPED__');

    // Record failed sync status while preserving previous activeVersion
    for (const examId of touchedExamIds) {
      const prevMeta = prevMetaByExam.get(examId);
      const prevActive = Number(prevMeta?.activeVersion ?? prevMeta?.version ?? 0);
      const examList = entriesByExam.get(examId) || [];
      const failedMetaCtx: FirestoreOpContext = {
        operationLabel: 'WRITE_FAILED_META',
        collectionName: QUESTION_KEY_META_COLLECTION,
        docId: examId,
      };
      try {
        await runLabeledFirestoreOp(failedMetaCtx, () =>
          driver.setDoc(QUESTION_KEY_META_COLLECTION, examId, {
            examId,
            version: prevActive,
            activeVersion: prevActive,
            pendingVersion: keyVersion,
            syncStatus: 'failed' satisfies QuestionKeySyncStatus,
            expectedQuestionCount: examList.length,
            syncedQuestionCount: 0,
            questionCount: Number(prevMeta?.questionCount || 0),
            ...(Array.isArray(prevMeta?.syncedQuestionIds) ? { syncedQuestionIds: prevMeta.syncedQuestionIds } : {}),
            lastError: `[${failedOp.operationLabel}/${failedOp.collectionName}] ${sanitizedErrMsg}`.slice(0, 500),
            updatedAt: new Date().toISOString(),
          })
        );
      } catch (metaErr) {
        // Ignore secondary meta write failure when DB itself is denied/down
        logFirestoreDiagnosticError(metaErr, failedMetaCtx);
      }
    }

    throw mapAdminError(
      err,
      `sinkronisasi kunci jawaban ke Firestore (${failedOp.collectionName})`,
      failedOp
    );
  }
}

export interface AuthoritativeKeyLookupResult {
  examScopedEntries: StoredQuestionKeyEntry[];
  unscopedRequestedEntries: StoredQuestionKeyEntry[];
  foreignQuestionIds: string[];
  missingKeyQuestionIds: string[];
  invalidKeyQuestionIds: string[];
  publicQuestionCount: number;
  examDocTotalQuestions: number;
  examDocExpectedMaxScore: number;
  metaSyncStatus: QuestionKeySyncStatus;
  metaQuestionCount: number;
  keyVersion: number;
  cacheHit: boolean;
}

export async function loadAuthoritativeKeysForExam(params: {
  examId: string;
  requestedQuestionIds?: string[];
}): Promise<AuthoritativeKeyLookupResult> {
  const cleanExamId = String(params.examId || 'CBT_LIVE')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 32);
  const requested = Array.isArray(params.requestedQuestionIds) ? params.requestedQuestionIds : [];
  const driver = getActiveFirestoreDriver();

  const fallbackOp: FirestoreOpContext = {
    operationLabel: 'READ_AUTHORITATIVE_META',
    collectionName: QUESTION_KEY_META_COLLECTION,
    docId: cleanExamId,
  };

  try {
    // 1. Validate cache strictly against Firestore questionKeyMeta/{examId} activeVersion & syncStatus
    const [metaSnap, publicQuestionDocs, examSnap] = await Promise.all([
      runLabeledFirestoreOp(
        {
          operationLabel: 'READ_AUTHORITATIVE_META',
          collectionName: QUESTION_KEY_META_COLLECTION,
          docId: cleanExamId,
        },
        () => driver.getDoc(QUESTION_KEY_META_COLLECTION, cleanExamId)
      ),
      runLabeledFirestoreOp(
        {
          operationLabel: 'LIST_PUBLIC_QUESTIONS',
          collectionName: QUESTIONS_COLLECTION,
          docId: cleanExamId,
        },
        () => driver.listDocs(QUESTIONS_COLLECTION, { field: 'examId', value: cleanExamId })
      ),
      cleanExamId !== 'CBT_LIVE'
        ? runLabeledFirestoreOp(
            {
              operationLabel: 'READ_EXAM_DOC',
              collectionName: 'exams',
              docId: cleanExamId,
            },
            () => driver.getDoc('exams', cleanExamId)
          )
        : Promise.resolve({ exists: false, id: cleanExamId, data: undefined }),
    ]);

    const rawSyncStatus = String(metaSnap.data?.syncStatus || '');
    const metaSyncStatus: QuestionKeySyncStatus =
      rawSyncStatus === 'syncing' || rawSyncStatus === 'failed' || rawSyncStatus === 'completed'
        ? rawSyncStatus
        : metaSnap.exists
          ? 'completed'
          : 'none';
    const remoteActiveVersion = Number(metaSnap.data?.activeVersion ?? metaSnap.data?.version ?? 0);
    const metaQuestionCount = Math.max(0, Number(metaSnap.data?.questionCount || 0));
    const cached = serverQuestionKeyCacheByExam.get(cleanExamId);
    const now = Date.now();

    let examBucket: ExamKeyCacheBucket;
    let cacheHit = false;

    // Cache hit is strictly allowed ONLY when syncStatus === 'completed', activeVersion > 0, and exact version matches!
    if (
      cached &&
      cached.entriesById.size > 0 &&
      now - cached.loadedAtMs < QUESTION_KEY_CACHE_TTL_MS &&
      metaSyncStatus === 'completed' &&
      remoteActiveVersion > 0 &&
      cached.keyVersion === remoteActiveVersion
    ) {
      examBucket = cached;
      cacheHit = true;
    } else {
      const docs = await runLabeledFirestoreOp(
        {
          operationLabel: 'LIST_QUESTION_KEYS_BY_EXAM',
          collectionName: QUESTION_KEYS_COLLECTION,
          docId: cleanExamId,
        },
        () =>
          driver.listDocs(QUESTION_KEYS_COLLECTION, {
            field: 'examId',
            value: cleanExamId,
          })
      );
      const entriesById = new Map<string, StoredQuestionKeyEntry>();
      let maxDocVersion = remoteActiveVersion;
      for (const d of docs) {
        const mapped = normalizeQuestionKeyDoc(d.id, d.data);
        // Never serve uncommitted pendingVersion keys if a sync did not complete/publish activeVersion
        if (
          metaSyncStatus !== 'completed' &&
          remoteActiveVersion > 0 &&
          (mapped.keyVersion || 0) > remoteActiveVersion
        ) {
          continue;
        }
        if (metaSyncStatus !== 'completed' && remoteActiveVersion === 0 && metaSnap.exists) {
          continue;
        }
        entriesById.set(mapped.questionId, mapped);
        if ((mapped.keyVersion || 0) > maxDocVersion) {
          maxDocVersion = mapped.keyVersion || 0;
        }
      }
      const effectiveVersion = remoteActiveVersion > 0 ? remoteActiveVersion : maxDocVersion;
      examBucket = {
        keyVersion: effectiveVersion,
        loadedAtMs: now,
        entriesById,
      };
      if (metaSyncStatus === 'completed' || (!metaSnap.exists && entriesById.size > 0)) {
        serverQuestionKeyCacheByExam.set(cleanExamId, examBucket);
      } else {
        serverQuestionKeyCacheByExam.delete(cleanExamId);
      }
    }

    // 2. Match requestedQuestionIds against exam keys, detect foreign keys & missing keys
    const foreignQuestionIds: string[] = [];
    const unscopedRequestedEntries: StoredQuestionKeyEntry[] = [];
    const missingKeyQuestionIds: string[] = [];
    const invalidKeyQuestionIds: string[] = [];
    const resolvedRequestedSet = new Set<string>();
    const requestedCleanList = requested.map((raw) => ({
      raw,
      clean: sanitizeFirestoreDocId(raw, 'q'),
    }));

    for (const { raw, clean } of requestedCleanList) {
      const inExam = examBucket.entriesById.get(raw) || examBucket.entriesById.get(clean);
      if (inExam) {
        resolvedRequestedSet.add(inExam.questionId);
        continue;
      }

      // Check if raw is a canonical short ID alias for a `<pkgId>_<raw>` entry ALSO present in examBucket & requested
      const hasPrefixedSiblingInExam = Array.from(examBucket.entriesById.values()).some(
        (entry) =>
          (entry.questionId.endsWith(`_${clean}`) || entry.questionId.endsWith(`_${raw}`)) &&
          requestedCleanList.some(
            (sib) => sib.clean === entry.questionId || sib.raw === entry.questionId
          )
      );
      if (hasPrefixedSiblingInExam) {
        continue;
      }

      const docSnap = await runLabeledFirestoreOp(
        {
          operationLabel: 'VERIFY_QUESTION_KEY_BY_ID',
          collectionName: QUESTION_KEYS_COLLECTION,
          docId: clean,
        },
        () => driver.getDoc(QUESTION_KEYS_COLLECTION, clean)
      );
      if (!docSnap.exists || !docSnap.data) {
        missingKeyQuestionIds.push(raw);
        continue;
      }
      const mapped = normalizeQuestionKeyDoc(docSnap.id, docSnap.data);
      if (mapped.examId && mapped.examId.toUpperCase() !== cleanExamId) {
        foreignQuestionIds.push(raw);
      } else if (!mapped.examId && examBucket.entriesById.size === 0) {
        unscopedRequestedEntries.push(mapped);
        resolvedRequestedSet.add(mapped.questionId);
      } else {
        missingKeyQuestionIds.push(raw);
      }
    }

    // 3. Verify every public question in `questions` collection for this exam has an official valid key
    for (const pubDoc of publicQuestionDocs) {
      const pubId = sanitizeFirestoreDocId(String(pubDoc.data?.questionId || pubDoc.id), 'q');
      const matchedKey = examBucket.entriesById.get(pubId);
      if (!matchedKey) {
        if (!missingKeyQuestionIds.includes(pubId)) {
          missingKeyQuestionIds.push(pubId);
        }
      }
    }

    // 4. Validate completeness of all matched answer keys
    const examScopedEntries = Array.from(examBucket.entriesById.values()).sort(
      (a, b) => a.number - b.number
    );
    const activeEntries = examScopedEntries.length > 0 ? examScopedEntries : unscopedRequestedEntries;
    for (const entry of activeEntries) {
      if (validateQuestionKeyEntry(entry) !== null) {
        if (!invalidKeyQuestionIds.includes(entry.questionId)) {
          invalidKeyQuestionIds.push(entry.questionId);
        }
      }
    }

    return {
      examScopedEntries,
      unscopedRequestedEntries,
      foreignQuestionIds,
      missingKeyQuestionIds,
      invalidKeyQuestionIds,
      publicQuestionCount: publicQuestionDocs.length,
      examDocTotalQuestions: Math.max(0, Number(examSnap.data?.totalQuestions || 0)),
      examDocExpectedMaxScore: Math.max(
        0,
        Number(examSnap.data?.expectedMaxScore ?? examSnap.data?.maxScore ?? 0)
      ),
      metaSyncStatus,
      metaQuestionCount,
      keyVersion: examBucket.keyVersion,
      cacheHit,
    };
  } catch (err) {
    throw mapAdminError(err, 'membaca kunci jawaban privat dari Firestore questionKeys', fallbackOp);
  }
}

export async function roomHasKeysInFirestore(examId: string): Promise<boolean> {
  const cleanExamId = String(examId || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 32);
  if (!cleanExamId) return false;
  const cached = serverQuestionKeyCacheByExam.get(cleanExamId);
  if (cached && cached.entriesById.size > 0 && Date.now() - cached.loadedAtMs < QUESTION_KEY_CACHE_TTL_MS) {
    return true;
  }
  const driver = getActiveFirestoreDriver();
  const opCtx: FirestoreOpContext = {
    operationLabel: 'CHECK_ROOM_KEYS_EXIST',
    collectionName: QUESTION_KEYS_COLLECTION,
    docId: cleanExamId,
  };
  try {
    const docs = await runLabeledFirestoreOp(opCtx, () =>
      driver.listDocs(QUESTION_KEYS_COLLECTION, {
        field: 'examId',
        value: cleanExamId,
      })
    );
    return docs.length > 0;
  } catch (err) {
    throw mapAdminError(err, 'memeriksa keberadaan kunci soal di Firestore', opCtx);
  }
}

// ============================================================================
// Atomic Cross-Instance Grading & Retake Transaction
// ============================================================================

export interface AtomicGradeCommitInput {
  examId: string;
  studentIdentityKey: string;
  uid: string;
  studentCode: string;
  studentName: string;
  kelas: string;
  primaryAdminEmail: string;
  sharedEmails?: string[];
  ownerId: string;
  isTeacherSubmission: boolean;
  isGoogleFormSubmission: boolean;
  totalQuestions: number;
  correctCount: number;
  score: number;
  maxScore: number;
  percentage: number;
  statusKetuntasan: 'Tuntas' | 'Belum Tuntas';
  violations: number;
  gradedOnServer: boolean;
  idempotencyKey?: string;
  fallbackFinalScorePolicy: FinalScorePolicy;
  studentDeviceId?: string;
  inMemoryUnlockMaxMs: number;
  optionalMeta?: {
    absen?: string;
    email?: string;
    formId?: string;
    formTitle?: string;
  };
  customResultId?: string;
  computeSignature: (params: {
    resultId: string;
    uid: string;
    examId: string;
    score: number;
    maxScore: number;
    correctCount: number;
    totalQuestions: number;
    attemptNumber: number;
  }) => string;
}

export type AtomicGradeCommitOutcome =
  | {
      statusCode: 200;
      idempotentReplay: boolean;
      result: GradedResultPayload;
      effectiveResult: GradedResultPayload;
      finalScorePolicy: FinalScorePolicy;
      ledger: PersistedAttemptLedgerEntry;
    }
  | {
      statusCode: 409;
      duplicate: true;
      message: string;
    };

export async function executeAtomicGradeAndSaveTransaction(
  input: AtomicGradeCommitInput
): Promise<AtomicGradeCommitOutcome> {
  const driver = getActiveFirestoreDriver();
  const safeExamId = String(input.examId || 'CBT_LIVE')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 32) || 'CBT_LIVE';
  const ledgerKey = `${input.studentIdentityKey}::${safeExamId}`;
  const ledgerId = computeLedgerDocId(input.studentIdentityKey, safeExamId);
  const idemDocId = input.idempotencyKey
    ? computeIdempotencyDocId(ledgerId, input.idempotencyKey)
    : '';

  const txOp: FirestoreOpContext = {
    operationLabel: 'TX_GRADE_AND_SAVE',
    collectionName: `${PRIMARY_RESULT_COLLECTION}/${RESULT_LEDGER_COLLECTION}`,
    docId: ledgerId,
  };
  try {
    return await runLabeledFirestoreOp(txOp, () =>
      driver.runTransaction<AtomicGradeCommitOutcome>(async (tx) => {
        // Read ALL transactional documents up front (required by Firestore transactions)
        const [ledgerSnap, idemSnap, examSnap] = await Promise.all([
          tx.get(RESULT_LEDGER_COLLECTION, ledgerId),
          idemDocId ? tx.get(RESULT_IDEMPOTENCY_COLLECTION, idemDocId) : Promise.resolve(null),
          safeExamId !== 'CBT_LIVE' ? tx.get('exams', safeExamId) : Promise.resolve(null),
        ]);

      const existingLedger: PersistedAttemptLedgerEntry | null =
        ledgerSnap.exists && ledgerSnap.data
          ? {
              ledgerId,
              ledgerKey: String(ledgerSnap.data.ledgerKey || ledgerKey),
              examId: String(ledgerSnap.data.examId || safeExamId),
              studentIdentityKey: String(ledgerSnap.data.studentIdentityKey || input.studentIdentityKey),
              attemptCount: Math.max(0, Number(ledgerSnap.data.attemptCount) || 0),
              lastSubmittedAtMs: Math.max(0, Number(ledgerSnap.data.lastSubmittedAtMs) || 0),
              ...(ledgerSnap.data.lastIdempotencyKey
                ? { lastIdempotencyKey: String(ledgerSnap.data.lastIdempotencyKey) }
                : {}),
              ...(ledgerSnap.data.firstResult ? { firstResult: ledgerSnap.data.firstResult } : {}),
              ...(ledgerSnap.data.highestResult ? { highestResult: ledgerSnap.data.highestResult } : {}),
              ...(ledgerSnap.data.lastResult ? { lastResult: ledgerSnap.data.lastResult } : {}),
              attempts: Array.isArray(ledgerSnap.data.attempts) ? ledgerSnap.data.attempts : [],
              ...(typeof ledgerSnap.data.attemptsTruncated === 'boolean'
                ? { attemptsTruncated: ledgerSnap.data.attemptsTruncated }
                : {}),
              ...(ledgerSnap.data.effectiveResult
                ? { effectiveResult: ledgerSnap.data.effectiveResult }
                : {}),
              idempotencyCollection: RESULT_IDEMPOTENCY_COLLECTION,
              byIdempotencyKey:
                ledgerSnap.data.byIdempotencyKey &&
                typeof ledgerSnap.data.byIdempotencyKey === 'object'
                  ? ledgerSnap.data.byIdempotencyKey
                  : {},
              updatedAt: toIsoString(ledgerSnap.data.updatedAt),
            }
          : null;

      const effectivePolicy = normalizeFinalScorePolicy(
        examSnap?.data?.finalScorePolicy ?? input.fallbackFinalScorePolicy
      );

      // 1. Atomic Idempotency Check against dedicated `examResultIdempotency` collection (+ legacy fallback)
      const dedicatedReplay = idemSnap?.exists && idemSnap.data?.result
        ? (idemSnap.data.result as GradedResultPayload)
        : undefined;
      const legacyReplay =
        !dedicatedReplay &&
        input.idempotencyKey &&
        existingLedger?.byIdempotencyKey &&
        existingLedger.byIdempotencyKey[input.idempotencyKey]
          ? existingLedger.byIdempotencyKey[input.idempotencyKey]
          : undefined;
      const replayed = dedicatedReplay || legacyReplay;
      if (replayed) {
        const eff = existingLedger?.effectiveResult || replayed;
        return {
          statusCode: 200,
          idempotentReplay: true,
          result: replayed,
          effectiveResult: eff,
          finalScorePolicy: effectivePolicy,
          ledger: existingLedger || {
            ledgerId,
            ledgerKey,
            examId: safeExamId,
            studentIdentityKey: input.studentIdentityKey,
            attemptCount: replayed.attemptNumber || 1,
            lastSubmittedAtMs: replayed.submittedTimestamp || Date.now(),
            lastIdempotencyKey: input.idempotencyKey,
            firstResult: replayed,
            highestResult: replayed,
            lastResult: replayed,
            attempts: [replayed],
            effectiveResult: eff,
            idempotencyCollection: RESULT_IDEMPOTENCY_COLLECTION,
            byIdempotencyKey: {},
            updatedAt: replayed.submittedAt,
          },
        };
      }

      // 2. Atomic Retake/Duplicate Lock Check across instances
      if (!input.isTeacherSubmission && existingLedger && existingLedger.lastSubmittedAtMs > 0) {
        const devLower = String(input.studentDeviceId || '').trim().toLowerCase();
        const nisnLower = String(input.studentCode || '').trim().toLowerCase();
        const firestoreLocks = Array.isArray(examSnap?.data?.serverUnlockedLocks)
          ? examSnap!.data!.serverUnlockedLocks
          : [];
        const firestoreUnlockMaxMs = firestoreLocks.reduce((maxMs: number, u: any) => {
          const uDev = String(u?.deviceId || '').trim().toLowerCase();
          const uNisn = String(u?.nisn || '').trim().toLowerCase();
          const devMatch = Boolean(devLower && uDev && uDev === devLower);
          const nisnMatch = Boolean(nisnLower && nisnLower !== '-' && uNisn && uNisn === nisnLower);
          return devMatch || nisnMatch ? Math.max(maxMs, Number(u?.unlockedAt) || 0) : maxMs;
        }, 0);
        const latestUnlockMs = Math.max(input.inMemoryUnlockMaxMs, firestoreUnlockMaxMs);
        if (latestUnlockMs <= existingLedger.lastSubmittedAtMs) {
          return {
            statusCode: 409,
            duplicate: true,
            message: input.isGoogleFormSubmission
              ? 'Pengiriman nilai ganda ditolak: hasil Google Form Anda untuk sesi ini sudah tercatat di server.'
              : 'Pengiriman jawaban ganda ditolak: hasil ujian Anda untuk sesi ini sudah tercatat di server. Hubungi pengawas jika memerlukan izin ulang.',
          };
        }
      }

      // 3. Allocate sequential attemptNumber atomically inside Firestore transaction
      const attemptNumber = !input.isTeacherSubmission ? (existingLedger?.attemptCount || 0) + 1 : 1;
      const baseResultId = sanitizeFirestoreDocId(
        input.customResultId || `${input.uid}_${safeExamId}`,
        'res'
      );
      const attemptId = sanitizeFirestoreDocId(
        `${baseResultId.slice(0, 108)}_att_${attemptNumber}`,
        'att'
      );
      const deterministicResultId = sanitizeFirestoreDocId(
        attemptNumber > 1 ? attemptId : baseResultId,
        'res'
      );
      const nowMs = Date.now();
      const submittedAt = new Date(nowMs).toISOString();

      const gradingSignature = input.computeSignature({
        resultId: deterministicResultId,
        uid: input.uid,
        examId: safeExamId,
        score: input.score,
        maxScore: input.maxScore,
        correctCount: input.correctCount,
        totalQuestions: input.totalQuestions,
        attemptNumber,
      });

      const resultPayload: GradedResultPayload = {
        resultId: deterministicResultId,
        uid: input.uid,
        examId: safeExamId,
        studentCode: input.studentCode,
        studentName: input.studentName,
        kelas: input.kelas,
        totalQuestions: input.totalQuestions,
        correctCount: input.correctCount,
        score: input.score,
        maxScore: input.maxScore,
        percentage: input.percentage,
        statusKetuntasan: input.statusKetuntasan,
        violations: input.violations,
        gradedOnServer: input.gradedOnServer,
        gradingSignature,
        attemptNumber,
        attemptId,
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
        finalScorePolicy: effectivePolicy,
        submittedAt,
        submittedTimestamp: nowMs,
        ...(input.optionalMeta?.absen ? { absen: input.optionalMeta.absen } : {}),
        ...(input.optionalMeta?.email ? { email: input.optionalMeta.email } : {}),
        ...(input.optionalMeta?.formId ? { formId: input.optionalMeta.formId } : {}),
        ...(input.optionalMeta?.formTitle ? { formTitle: input.optionalMeta.formTitle } : {}),
      };

      let effectiveResult: GradedResultPayload = resultPayload;
      let nextLedger: PersistedAttemptLedgerEntry;

      if (!input.isTeacherSubmission) {
        const prevAttempts = Array.isArray(existingLedger?.attempts) ? existingLedger!.attempts : [];
        const prevFirst =
          existingLedger?.firstResult ||
          selectEffectiveAttempt(prevAttempts, 'first');
        const prevHighest =
          existingLedger?.highestResult ||
          selectEffectiveAttempt(prevAttempts, 'highest');

        // Bound ledger `attempts` array to MAX_LEDGER_ATTEMPTS_WINDOW while preserving anchors (firstResult, highestResult, lastResult)
        // AND keeping ALL attempts permanently in `examResults`!
        const allCandidateAttemptsMap = new Map<string, GradedResultPayload>();
        for (const cand of [
          ...(prevFirst ? [prevFirst] : []),
          ...(prevHighest ? [prevHighest] : []),
          ...(existingLedger?.lastResult ? [existingLedger.lastResult] : []),
          ...(existingLedger?.effectiveResult ? [existingLedger.effectiveResult] : []),
          ...prevAttempts,
        ]) {
          if (cand?.resultId) allCandidateAttemptsMap.set(cand.resultId, cand);
        }
        allCandidateAttemptsMap.set(resultPayload.resultId, resultPayload);
        const evaluationCandidates = Array.from(allCandidateAttemptsMap.values());

        effectiveResult = selectEffectiveAttempt(evaluationCandidates, effectivePolicy) || resultPayload;
        const nextFirst =
          selectEffectiveAttempt(evaluationCandidates, 'first') || resultPayload;
        const nextHighest =
          selectEffectiveAttempt(evaluationCandidates, 'highest') || resultPayload;

        const boundedAttempts = [
          ...prevAttempts.filter((a) => a.attemptId !== resultPayload.attemptId),
          resultPayload,
        ]
          .slice(-MAX_LEDGER_ATTEMPTS_WINDOW)
          .map((a) => ({
            ...a,
            finalScorePolicy: effectivePolicy,
            isEffectiveResult: a.resultId === effectiveResult.resultId,
          }));

        const markEffectiveFlag = (r: GradedResultPayload): GradedResultPayload => ({
          ...r,
          finalScorePolicy: effectivePolicy,
          isEffectiveResult: r.resultId === effectiveResult.resultId,
        });

        effectiveResult = markEffectiveFlag(effectiveResult);
        const currentPayloadWithEffective = markEffectiveFlag(resultPayload);

        // Keep byIdempotencyKey strictly empty in `examResultLedgers` (idempotency stored in `examResultIdempotency`)
        nextLedger = {
          ledgerId,
          ledgerKey,
          examId: safeExamId,
          studentIdentityKey: input.studentIdentityKey,
          attemptCount: attemptNumber,
          lastSubmittedAtMs: nowMs,
          ...(input.idempotencyKey ? { lastIdempotencyKey: input.idempotencyKey } : {}),
          firstResult: markEffectiveFlag(nextFirst),
          highestResult: markEffectiveFlag(nextHighest),
          lastResult: currentPayloadWithEffective,
          attempts: boundedAttempts,
          attemptsTruncated: attemptNumber > MAX_LEDGER_ATTEMPTS_WINDOW,
          effectiveResult,
          idempotencyCollection: RESULT_IDEMPOTENCY_COLLECTION,
          byIdempotencyKey: {},
          updatedAt: submittedAt,
        };

        // Mark previous attempt docs' isEffectiveResult flag accurately (including rolled-off effective/first/highest docs)
        const resultIdsToSyncFlag = new Set<string>();
        for (const cand of evaluationCandidates) {
          if (cand.resultId && cand.resultId !== deterministicResultId) {
            resultIdsToSyncFlag.add(cand.resultId);
          }
        }
        for (const prevResId of resultIdsToSyncFlag) {
          tx.set(
            PRIMARY_RESULT_COLLECTION,
            prevResId,
            {
              isEffectiveResult: prevResId === effectiveResult.resultId,
              finalScorePolicy: effectivePolicy,
              updatedAt: submittedAt,
            },
            { merge: true }
          );
        }

        // Write atomic bounded ledger document in `examResultLedgers`
        tx.set(RESULT_LEDGER_COLLECTION, ledgerId, nextLedger);
      } else {
        nextLedger = existingLedger || {
          ledgerId,
          ledgerKey,
          examId: safeExamId,
          studentIdentityKey: input.studentIdentityKey,
          attemptCount: 1,
          lastSubmittedAtMs: nowMs,
          firstResult: resultPayload,
          highestResult: resultPayload,
          lastResult: resultPayload,
          attempts: [resultPayload],
          attemptsTruncated: false,
          effectiveResult: resultPayload,
          idempotencyCollection: RESULT_IDEMPOTENCY_COLLECTION,
          byIdempotencyKey: {},
          updatedAt: submittedAt,
        };
      }

      // 4. Write dedicated idempotency guard record atomically in `examResultIdempotency`
      if (input.idempotencyKey && idemDocId) {
        const storedPayload: GradedResultPayload = {
          ...resultPayload,
          isEffectiveResult: effectiveResult.resultId === deterministicResultId,
        };
        tx.set(RESULT_IDEMPOTENCY_COLLECTION, idemDocId, {
          idempotencyDocId: idemDocId,
          idempotencyKey: input.idempotencyKey,
          ledgerId,
          examId: safeExamId,
          studentIdentityKey: input.studentIdentityKey,
          uid: input.uid,
          resultId: deterministicResultId,
          attemptNumber,
          attemptId,
          result: storedPayload,
          createdAt: submittedAt,
          updatedAt: submittedAt,
        });
      }

      // 5. Write authoritative unified result document into `examResults`
      const unifiedDoc: UnifiedExamResultDoc = {
        id: deterministicResultId,
        resultId: deterministicResultId,
        examId: safeExamId,
        token: safeExamId,
        ownerId: sanitizeFirestoreDocId(input.ownerId || input.uid, 'owner'),
        uid: input.uid,
        primaryAdminEmail: String(input.primaryAdminEmail || '').trim().toLowerCase(),
        ...(input.sharedEmails && input.sharedEmails.length > 0
          ? { sharedEmails: input.sharedEmails }
          : {}),
        studentName: input.studentName,
        nisn: input.studentCode,
        studentCode: input.studentCode,
        kelas: input.kelas,
        totalQuestions: input.totalQuestions,
        correctCount: input.correctCount,
        score: input.score,
        maxScore: input.maxScore,
        percentage: input.percentage,
        statusKetuntasan: input.statusKetuntasan,
        violations: input.violations,
        gradedOnServer: input.gradedOnServer,
        gradingSignature,
        attemptNumber,
        attemptId,
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
        finalScorePolicy: effectivePolicy,
        isEffectiveResult: effectiveResult.resultId === deterministicResultId,
        submittedAt,
        submittedTimestamp: nowMs,
        completedAt: submittedAt,
        createdAt: submittedAt,
        updatedAt: submittedAt,
        ...(input.optionalMeta?.absen ? { absen: input.optionalMeta.absen } : {}),
        ...(input.optionalMeta?.email ? { email: input.optionalMeta.email } : {}),
        ...(input.optionalMeta?.formId ? { formId: input.optionalMeta.formId } : {}),
        ...(input.optionalMeta?.formTitle ? { formTitle: input.optionalMeta.formTitle } : {}),
        sourceCollection: PRIMARY_RESULT_COLLECTION,
      };
      tx.set(PRIMARY_RESULT_COLLECTION, deterministicResultId, unifiedDoc);

      return {
        statusCode: 200,
        idempotentReplay: false,
        result: {
          ...resultPayload,
          isEffectiveResult: unifiedDoc.isEffectiveResult,
        },
        effectiveResult,
        finalScorePolicy: effectivePolicy,
        ledger: nextLedger,
      };
      })
    );
  } catch (err) {
    throw mapAdminError(err, 'menyimpan hasil ujian secara atomik ke Firestore', txOp);
  }
}

export async function recordStudentUnlockInFirestore(params: {
  examId: string;
  deviceId: string;
  nisn: string;
  unlockedAt: number;
}): Promise<void> {
  const driver = getActiveFirestoreDriver();
  const safeExamId = String(params.examId || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 32);
  if (!safeExamId) return;

  const opCtx: FirestoreOpContext = {
    operationLabel: 'TX_RECORD_STUDENT_UNLOCK',
    collectionName: 'exams',
    docId: safeExamId,
  };
  try {
    await runLabeledFirestoreOp(opCtx, () =>
      driver.runTransaction(async (tx) => {
        const examSnap = await tx.get('exams', safeExamId);
        const prevLocks = Array.isArray(examSnap.data?.serverUnlockedLocks)
          ? examSnap.data!.serverUnlockedLocks
          : [];
        const nextLocks = [
          ...prevLocks.slice(-199),
          {
            deviceId: String(params.deviceId || '').trim().toLowerCase(),
            nisn: String(params.nisn || '').trim().toLowerCase(),
            unlockedAt: params.unlockedAt,
          },
        ];
        tx.set(
          'exams',
          safeExamId,
          {
            serverUnlockedLocks: nextLocks,
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );
      })
    );
  } catch (err) {
    // Non-fatal in test/disconnected exam setup only if exam doc absent; log/propagate on permission denied
    const mapped = mapAdminError(err, 'mencatat izin ulang ujian ke Firestore', opCtx);
    if (mapped.code === 'firestore_permission_denied') {
      throw mapped;
    }
  }
}

function unifiedDocToGradedPayload(d: DocumentData, id: string): GradedResultPayload {
  const maxScore = Math.max(1, Number(d.maxScore) || 100);
  const score = Math.max(0, Number(d.score) || 0);
  const pct = Number.isFinite(Number(d.percentage))
    ? Math.min(100, Math.max(0, Math.round(Number(d.percentage))))
    : Math.min(100, Math.max(0, Math.round((score / maxScore) * 100)));
  return {
    resultId: String(d.resultId || d.id || id),
    uid: String(d.uid || ''),
    examId: String(d.examId || d.token || 'CBT').trim().toUpperCase(),
    studentCode: String(d.studentCode || d.nisn || '-'),
    studentName: String(d.studentName || 'Siswa'),
    kelas: String(d.kelas || '-'),
    totalQuestions: Math.max(0, Number(d.totalQuestions) || 0),
    correctCount: Math.max(0, Number(d.correctCount) || 0),
    score,
    maxScore,
    percentage: pct,
    statusKetuntasan: d.statusKetuntasan === 'Tuntas' ? 'Tuntas' : 'Belum Tuntas',
    violations: Math.max(0, Math.round(Number(d.violations) || 0)),
    gradedOnServer: Boolean(d.gradedOnServer),
    gradingSignature: String(d.gradingSignature || ''),
    attemptNumber: Math.max(1, Math.round(Number(d.attemptNumber) || 1)),
    attemptId: String(d.attemptId || d.resultId || id),
    ...(d.idempotencyKey ? { idempotencyKey: String(d.idempotencyKey) } : {}),
    finalScorePolicy: normalizeFinalScorePolicy(d.finalScorePolicy),
    ...(typeof d.isEffectiveResult === 'boolean' ? { isEffectiveResult: d.isEffectiveResult } : {}),
    submittedAt: String(d.submittedAt || toIsoString(d.createdAt)),
    submittedTimestamp: toMillis(d.submittedTimestamp) || toMillis(d.createdAt) || Date.now(),
    ...(d.absen ? { absen: String(d.absen) } : {}),
    ...(d.email ? { email: String(d.email) } : {}),
    ...(d.formId ? { formId: String(d.formId) } : {}),
    ...(d.formTitle ? { formTitle: String(d.formTitle) } : {}),
  };
}

function collectLedgerFullAttempts(
  ledgerData: DocumentData,
  examResultsDocs: Array<{ id: string; data: DocumentData }>
): GradedResultPayload[] {
  const byId = new Map<string, GradedResultPayload>();
  const seedFrom = (item: unknown) => {
    if (!item || typeof item !== 'object') return;
    const obj = item as GradedResultPayload;
    if (obj.resultId) byId.set(obj.resultId, obj);
  };
  seedFrom(ledgerData.firstResult);
  seedFrom(ledgerData.highestResult);
  seedFrom(ledgerData.lastResult);
  seedFrom(ledgerData.effectiveResult);
  if (Array.isArray(ledgerData.attempts)) {
    for (const a of ledgerData.attempts) seedFrom(a);
  }

  const studentKey = String(ledgerData.studentIdentityKey || '').trim().toLowerCase();
  for (const r of examResultsDocs) {
    const mapped = unifiedDocToGradedPayload(r.data, r.id);
    const codeKey = String(mapped.studentCode || '').trim().toLowerCase();
    const uidKey = String(mapped.uid || '').trim().toLowerCase();
    if (
      byId.has(mapped.resultId) ||
      (studentKey && (codeKey === studentKey || uidKey === studentKey))
    ) {
      byId.set(mapped.resultId, mapped);
    }
  }
  return Array.from(byId.values()).sort((a, b) => (a.attemptNumber || 0) - (b.attemptNumber || 0));
}

export async function updateExamPolicyInFirestore(params: {
  examId: string;
  finalScorePolicy: FinalScorePolicy;
}): Promise<{ ledgersUpdated: number; updatedEffectiveResults: GradedResultPayload[] }> {
  const driver = getActiveFirestoreDriver();
  const safeExamId = String(params.examId || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 32);
  const policy = normalizeFinalScorePolicy(params.finalScorePolicy);
  const nowIso = new Date().toISOString();
  const updatedEffectiveResults: GradedResultPayload[] = [];
  let ledgersUpdated = 0;

  const fallbackOp: FirestoreOpContext = {
    operationLabel: 'WRITE_EXAM_POLICY',
    collectionName: 'exams',
    docId: safeExamId,
  };
  try {
    await runLabeledFirestoreOp(
      {
        operationLabel: 'WRITE_EXAM_POLICY',
        collectionName: 'exams',
        docId: safeExamId,
      },
      () =>
        driver.setDoc(
          'exams',
          safeExamId,
          { finalScorePolicy: policy, updatedAt: nowIso },
          { merge: true }
        )
    );

    const [ledgerDocs, examResultDocs] = await Promise.all([
      runLabeledFirestoreOp(
        {
          operationLabel: 'LIST_RESULT_LEDGERS_FOR_POLICY',
          collectionName: RESULT_LEDGER_COLLECTION,
          docId: safeExamId,
        },
        () => driver.listDocs(RESULT_LEDGER_COLLECTION, { field: 'examId', value: safeExamId })
      ),
      runLabeledFirestoreOp(
        {
          operationLabel: 'LIST_RESULTS_FOR_POLICY',
          collectionName: PRIMARY_RESULT_COLLECTION,
          docId: safeExamId,
        },
        () => driver.listDocs(PRIMARY_RESULT_COLLECTION, { field: 'examId', value: safeExamId })
      ),
    ]);

    for (const docItem of ledgerDocs) {
      await runLabeledFirestoreOp(
        {
          operationLabel: 'TX_UPDATE_RESULT_POLICY',
          collectionName: RESULT_LEDGER_COLLECTION,
          docId: docItem.id,
        },
        () =>
          driver.runTransaction(async (tx) => {
            const snap = await tx.get(RESULT_LEDGER_COLLECTION, docItem.id);
            if (!snap.exists || !snap.data) return;
            const allAttempts = collectLedgerFullAttempts(snap.data, examResultDocs);
            if (allAttempts.length === 0) return;

            const chosen = selectEffectiveAttempt(allAttempts, policy);
            if (!chosen) return;

            const markFlag = (a: GradedResultPayload): GradedResultPayload => ({
              ...a,
              finalScorePolicy: policy,
              isEffectiveResult: a.resultId === chosen.resultId,
            });

            const nextEffective = markFlag(chosen);
            const nextFirst = markFlag(selectEffectiveAttempt(allAttempts, 'first') || allAttempts[0]);
            const nextHighest = markFlag(selectEffectiveAttempt(allAttempts, 'highest') || chosen);
            const nextLast = markFlag(selectEffectiveAttempt(allAttempts, 'latest') || allAttempts[allAttempts.length - 1]);
            const boundedAttempts = allAttempts.slice(-MAX_LEDGER_ATTEMPTS_WINDOW).map(markFlag);

            for (const att of allAttempts) {
              if (att.resultId) {
                tx.set(
                  PRIMARY_RESULT_COLLECTION,
                  att.resultId,
                  {
                    finalScorePolicy: policy,
                    isEffectiveResult: att.resultId === nextEffective.resultId,
                    updatedAt: nowIso,
                  },
                  { merge: true }
                );
              }
            }

            tx.set(
              RESULT_LEDGER_COLLECTION,
              docItem.id,
              {
                firstResult: nextFirst,
                highestResult: nextHighest,
                lastResult: nextLast,
                attempts: boundedAttempts,
                attemptsTruncated: allAttempts.length > MAX_LEDGER_ATTEMPTS_WINDOW,
                effectiveResult: nextEffective,
                idempotencyCollection: RESULT_IDEMPOTENCY_COLLECTION,
                byIdempotencyKey: {},
                updatedAt: nowIso,
              },
              { merge: true }
            );
            ledgersUpdated += 1;
            updatedEffectiveResults.push(nextEffective);
          })
      );
    }

    return { ledgersUpdated, updatedEffectiveResults };
  } catch (err) {
    throw mapAdminError(err, 'memperbarui kebijakan nilai final di Firestore', fallbackOp);
  }
}

export async function listUnifiedResultsFromFirestore(params?: {
  roomPolicyLookup?: (examId: string) => FinalScorePolicy;
}): Promise<{
  results: UnifiedExamResultDoc[];
  ledgers: PersistedAttemptLedgerEntry[];
  effectiveResults: UnifiedExamResultDoc[];
}> {
  const driver = getActiveFirestoreDriver();
  const fallbackOp: FirestoreOpContext = {
    operationLabel: 'LIST_UNIFIED_RESULTS',
    collectionName: PRIMARY_RESULT_COLLECTION,
  };
  try {
    const [rawResultDocs, rawLedgerDocs] = await Promise.all([
      runLabeledFirestoreOp(
        {
          operationLabel: 'LIST_UNIFIED_RESULTS',
          collectionName: PRIMARY_RESULT_COLLECTION,
        },
        () => driver.listDocs(PRIMARY_RESULT_COLLECTION)
      ),
      runLabeledFirestoreOp(
        {
          operationLabel: 'LIST_RESULT_LEDGERS',
          collectionName: RESULT_LEDGER_COLLECTION,
        },
        () => driver.listDocs(RESULT_LEDGER_COLLECTION)
      ),
    ]);

    const results: UnifiedExamResultDoc[] = rawResultDocs
      .map(({ id, data }) => {
        const examId = String(data.examId || data.token || 'CBT').trim().toUpperCase();
        const maxScore = Math.max(1, Number(data.maxScore) || 100);
        const score = Math.max(0, Number(data.score) || 0);
        const pct = Number.isFinite(Number(data.percentage))
          ? Math.min(100, Math.max(0, Math.round(Number(data.percentage))))
          : Math.min(100, Math.max(0, Math.round((score / maxScore) * 100)));
        const subTs = toMillis(data.submittedTimestamp) || toMillis(data.completedAt) || toMillis(data.createdAt);
        return {
          id: String(data.id || data.resultId || id),
          resultId: String(data.resultId || data.id || id),
          examId,
          token: String(data.token || examId),
          ownerId: String(data.ownerId || data.uid || 'owner'),
          uid: String(data.uid || data.ownerId || ''),
          primaryAdminEmail: String(data.primaryAdminEmail || '').toLowerCase(),
          ...(Array.isArray(data.sharedEmails) ? { sharedEmails: data.sharedEmails.map(String) } : {}),
          studentName: String(data.studentName || 'Siswa'),
          nisn: String(data.nisn || data.studentCode || '-'),
          studentCode: String(data.studentCode || data.nisn || '-'),
          kelas: String(data.kelas || '-'),
          totalQuestions: Math.max(0, Number(data.totalQuestions) || 0),
          correctCount: Math.max(0, Number(data.correctCount) || 0),
          score,
          maxScore,
          percentage: pct,
          statusKetuntasan: (data.statusKetuntasan === 'Tuntas' ? 'Tuntas' : 'Belum Tuntas') as
            | 'Tuntas'
            | 'Belum Tuntas',
          violations: Math.max(0, Math.round(Number(data.violations) || 0)),
          gradedOnServer: Boolean(data.gradedOnServer),
          gradingSignature: String(data.gradingSignature || ''),
          attemptNumber: Math.max(1, Math.round(Number(data.attemptNumber) || 1)),
          attemptId: String(data.attemptId || data.resultId || id),
          ...(data.idempotencyKey ? { idempotencyKey: String(data.idempotencyKey) } : {}),
          finalScorePolicy: normalizeFinalScorePolicy(data.finalScorePolicy),
          isEffectiveResult: data.isEffectiveResult !== false,
          submittedAt: String(data.submittedAt || toIsoString(data.createdAt)),
          submittedTimestamp: subTs || Date.now(),
          completedAt: toIsoString(data.completedAt, toIsoString(data.createdAt)),
          createdAt: toIsoString(data.createdAt),
          updatedAt: toIsoString(data.updatedAt, toIsoString(data.createdAt)),
          ...(data.absen ? { absen: String(data.absen) } : {}),
          ...(data.email ? { email: String(data.email) } : {}),
          ...(data.formId ? { formId: String(data.formId) } : {}),
          ...(data.formTitle ? { formTitle: String(data.formTitle) } : {}),
          sourceCollection: PRIMARY_RESULT_COLLECTION,
        };
      })
      .sort((a, b) => b.submittedTimestamp - a.submittedTimestamp);

    const resultsByExam = new Map<string, Array<{ id: string; data: DocumentData }>>();
    for (const r of rawResultDocs) {
      const ex = String(r.data.examId || r.data.token || 'CBT').trim().toUpperCase();
      const arr = resultsByExam.get(ex) || [];
      arr.push(r);
      resultsByExam.set(ex, arr);
    }

    const ledgers: PersistedAttemptLedgerEntry[] = rawLedgerDocs.map(({ id, data }) => ({
      ledgerId: id,
      ledgerKey: String(data.ledgerKey || id),
      examId: String(data.examId || 'CBT').toUpperCase(),
      studentIdentityKey: String(data.studentIdentityKey || ''),
      attemptCount: Math.max(0, Number(data.attemptCount) || 0),
      lastSubmittedAtMs: Math.max(0, Number(data.lastSubmittedAtMs) || 0),
      ...(data.lastIdempotencyKey ? { lastIdempotencyKey: String(data.lastIdempotencyKey) } : {}),
      ...(data.firstResult ? { firstResult: data.firstResult } : {}),
      ...(data.highestResult ? { highestResult: data.highestResult } : {}),
      ...(data.lastResult ? { lastResult: data.lastResult } : {}),
      attempts: Array.isArray(data.attempts) ? data.attempts : [],
      ...(typeof data.attemptsTruncated === 'boolean' ? { attemptsTruncated: data.attemptsTruncated } : {}),
      ...(data.effectiveResult ? { effectiveResult: data.effectiveResult } : {}),
      idempotencyCollection: String(data.idempotencyCollection || RESULT_IDEMPOTENCY_COLLECTION),
      byIdempotencyKey:
        data.byIdempotencyKey && typeof data.byIdempotencyKey === 'object' ? data.byIdempotencyKey : {},
      updatedAt: toIsoString(data.updatedAt),
    }));

    const effectiveByResultId = new Map<string, UnifiedExamResultDoc>();
    const resultsById = new Map(results.map((r) => [r.resultId, r]));
    const ledgerCoveredResultIds = new Set<string>();

    for (const l of ledgers) {
      const policy = params?.roomPolicyLookup
        ? params.roomPolicyLookup(l.examId)
        : normalizeFinalScorePolicy(l.effectiveResult?.finalScorePolicy);
      const fullAttempts = collectLedgerFullAttempts(l, resultsByExam.get(l.examId) || []);
      for (const a of fullAttempts) {
        if (a.resultId) ledgerCoveredResultIds.add(a.resultId);
      }
      const selected = fullAttempts.length > 0 ? selectEffectiveAttempt(fullAttempts, policy) : l.effectiveResult;
      if (!selected) continue;
      const matched = resultsById.get(selected.resultId);
      if (matched) {
        effectiveByResultId.set(matched.resultId, { ...matched, finalScorePolicy: policy, isEffectiveResult: true });
      } else {
        effectiveByResultId.set(selected.resultId, {
          id: selected.resultId,
          resultId: selected.resultId,
          examId: selected.examId,
          token: selected.examId,
          ownerId: selected.uid,
          uid: selected.uid,
          primaryAdminEmail: '',
          studentName: selected.studentName,
          nisn: selected.studentCode,
          studentCode: selected.studentCode,
          kelas: selected.kelas,
          totalQuestions: selected.totalQuestions,
          correctCount: selected.correctCount,
          score: selected.score,
          maxScore: selected.maxScore,
          percentage: selected.percentage,
          statusKetuntasan: selected.statusKetuntasan,
          violations: selected.violations,
          gradedOnServer: selected.gradedOnServer,
          gradingSignature: selected.gradingSignature,
          attemptNumber: selected.attemptNumber,
          attemptId: selected.attemptId,
          ...(selected.idempotencyKey ? { idempotencyKey: selected.idempotencyKey } : {}),
          finalScorePolicy: policy,
          isEffectiveResult: true,
          submittedAt: selected.submittedAt,
          submittedTimestamp: selected.submittedTimestamp || toMillis(selected.submittedAt, Date.now()),
          completedAt: selected.submittedAt,
          createdAt: selected.submittedAt,
          updatedAt: selected.submittedAt,
          sourceCollection: PRIMARY_RESULT_COLLECTION,
        });
      }
    }

    for (const r of results) {
      if (!ledgerCoveredResultIds.has(r.resultId) && !effectiveByResultId.has(r.resultId)) {
        effectiveByResultId.set(r.resultId, r);
      }
    }

    return {
      results,
      ledgers,
      effectiveResults: Array.from(effectiveByResultId.values()).sort(
        (a, b) => b.submittedTimestamp - a.submittedTimestamp
      ),
    };
  } catch (err) {
    throw mapAdminError(err, 'membaca hasil ujian dari Firestore examResults', fallbackOp);
  }
}

export async function getEffectiveAttemptForStudentFromFirestore(params: {
  examId: string;
  identityCandidates: string[];
  finalScorePolicy?: FinalScorePolicy;
}): Promise<GradedResultPayload | undefined> {
  const driver = getActiveFirestoreDriver();
  const cleanExamId = String(params.examId || '').trim().toUpperCase();
  if (!cleanExamId || !Array.isArray(params.identityCandidates) || params.identityCandidates.length === 0) {
    return undefined;
  }
  const policy = normalizeFinalScorePolicy(params.finalScorePolicy);
  const fallbackOp: FirestoreOpContext = {
    operationLabel: 'READ_STUDENT_EFFECTIVE_LEDGER',
    collectionName: RESULT_LEDGER_COLLECTION,
    docId: cleanExamId,
  };
  try {
    for (const rawCand of params.identityCandidates) {
      const cand = String(rawCand || '').trim().toLowerCase();
      if (!cand || cand === '-') continue;
      const ledgerId = computeLedgerDocId(cand, cleanExamId);
      const snap = await runLabeledFirestoreOp(
        {
          operationLabel: 'READ_STUDENT_EFFECTIVE_LEDGER',
          collectionName: RESULT_LEDGER_COLLECTION,
          docId: ledgerId,
        },
        () => driver.getDoc(RESULT_LEDGER_COLLECTION, ledgerId)
      );
      if (!snap.exists || !snap.data) continue;

      const candidateList: GradedResultPayload[] = [];
      for (const anchor of [snap.data.firstResult, snap.data.highestResult, snap.data.lastResult, snap.data.effectiveResult]) {
        if (anchor && typeof anchor === 'object' && (anchor as GradedResultPayload).resultId) {
          candidateList.push(anchor as GradedResultPayload);
        }
      }
      if (Array.isArray(snap.data.attempts)) {
        for (const a of snap.data.attempts as GradedResultPayload[]) {
          if (a?.resultId) candidateList.push(a);
        }
      }
      const deduped = Array.from(new Map(candidateList.map((c) => [c.resultId, c])).values());
      const selected =
        (deduped.length > 0 ? selectEffectiveAttempt(deduped, policy) : undefined) ||
        (snap.data.effectiveResult as GradedResultPayload | undefined) ||
        (snap.data.lastResult as GradedResultPayload | undefined);
      if (selected) return selected;
    }
    return undefined;
  } catch (err) {
    throw mapAdminError(err, 'membaca skor efektif peserta dari Firestore examResultLedgers', fallbackOp);
  }
}

export async function upsertStaffExamResultInFirestore(params: {
  doc: Omit<UnifiedExamResultDoc, 'createdAt' | 'updatedAt' | 'completedAt' | 'sourceCollection'>;
}): Promise<UnifiedExamResultDoc> {
  const driver = getActiveFirestoreDriver();
  const safeId = sanitizeFirestoreDocId(params.doc.id || params.doc.resultId, 'res');
  const nowIso = new Date().toISOString();
  const fallbackOp: FirestoreOpContext = {
    operationLabel: 'WRITE_STAFF_RESULT',
    collectionName: PRIMARY_RESULT_COLLECTION,
    docId: safeId,
  };
  try {
    const existing = await runLabeledFirestoreOp(
      {
        operationLabel: 'READ_EXISTING_STAFF_RESULT',
        collectionName: PRIMARY_RESULT_COLLECTION,
        docId: safeId,
      },
      () => driver.getDoc(PRIMARY_RESULT_COLLECTION, safeId)
    );
    const createdAt = existing.exists && existing.data?.createdAt ? toIsoString(existing.data.createdAt, nowIso) : nowIso;
    const payload: UnifiedExamResultDoc = {
      ...params.doc,
      id: safeId,
      resultId: safeId,
      createdAt,
      completedAt: params.doc.submittedAt || nowIso,
      updatedAt: nowIso,
      sourceCollection: PRIMARY_RESULT_COLLECTION,
    };
    await runLabeledFirestoreOp(
      {
        operationLabel: 'WRITE_STAFF_RESULT',
        collectionName: PRIMARY_RESULT_COLLECTION,
        docId: safeId,
      },
      () => driver.setDoc(PRIMARY_RESULT_COLLECTION, safeId, payload)
    );
    return payload;
  } catch (err) {
    throw mapAdminError(err, 'menyimpan hasil ujian staf ke Firestore examResults', fallbackOp);
  }
}

export async function deleteExamResultFromFirestore(resultId: string): Promise<void> {
  const driver = getActiveFirestoreDriver();
  const safeId = sanitizeFirestoreDocId(resultId, 'res');
  const opCtx: FirestoreOpContext = {
    operationLabel: 'DELETE_EXAM_RESULT',
    collectionName: PRIMARY_RESULT_COLLECTION,
    docId: safeId,
  };
  try {
    await runLabeledFirestoreOp(opCtx, () => driver.deleteDoc(PRIMARY_RESULT_COLLECTION, safeId));
  } catch (err) {
    throw mapAdminError(err, 'menghapus hasil ujian dari Firestore examResults', opCtx);
  }
}

/**
 * Non-destructive migration helper: copies legacy `exam_results` and `scores` documents
 * into canonical `examResults` (without overwriting existing authoritative `examResults` docs
 * and WITHOUT deleting any source documents).
 */
export async function migrateLegacyResultCollectionsToPrimary(options?: {
  dryRun?: boolean;
}): Promise<{
  dryRun: boolean;
  sourceCounts: { exam_results: number; scores: number; examResultsBefore: number };
  destinationCountAfter: number;
  migratedIds: string[];
  skippedAlreadyPresentIds: string[];
}> {
  const driver = getActiveFirestoreDriver();
  const dryRun = options?.dryRun !== false;
  const fallbackOp: FirestoreOpContext = {
    operationLabel: 'LIST_LEGACY_RESULTS_MIGRATION',
    collectionName: PRIMARY_RESULT_COLLECTION,
  };
  try {
    const [legacyExamResults, legacyScores, primaryDocs] = await Promise.all([
      runLabeledFirestoreOp(
        {
          operationLabel: 'LIST_LEGACY_RESULTS_MIGRATION',
          collectionName: 'exam_results',
        },
        () => driver.listDocs('exam_results')
      ),
      runLabeledFirestoreOp(
        {
          operationLabel: 'LIST_LEGACY_RESULTS_MIGRATION',
          collectionName: 'scores',
        },
        () => driver.listDocs('scores')
      ),
      runLabeledFirestoreOp(
        {
          operationLabel: 'LIST_LEGACY_RESULTS_MIGRATION',
          collectionName: PRIMARY_RESULT_COLLECTION,
        },
        () => driver.listDocs(PRIMARY_RESULT_COLLECTION)
      ),
    ]);
    const existingIds = new Set(primaryDocs.map((d) => d.id));
    const migratedIds: string[] = [];
    const skippedAlreadyPresentIds: string[] = [];
    const candidates = [
      ...legacyExamResults.map((d) => ({ ...d, legacyCol: 'exam_results' })),
      ...legacyScores.map((d) => ({ ...d, legacyCol: 'scores' })),
    ];

    for (const item of candidates) {
      const safeId = sanitizeFirestoreDocId(String(item.data.resultId || item.data.id || item.id), 'res');
      if (existingIds.has(safeId)) {
        skippedAlreadyPresentIds.push(safeId);
        continue;
      }
      existingIds.add(safeId);
      migratedIds.push(safeId);
      if (!dryRun) {
        const d = item.data;
        const examId = String(d.examId || d.token || 'CBT').trim().toUpperCase();
        const maxScore = Math.max(1, Number(d.maxScore) || 100);
        const score = Math.max(0, Number(d.score) || 0);
        const pct = Number.isFinite(Number(d.percentage))
          ? Math.min(100, Math.max(0, Math.round(Number(d.percentage))))
          : Math.round((score / maxScore) * 100);
        const nowIso = new Date().toISOString();
        const createdAt = toIsoString(d.createdAt, nowIso);
        const subTs = toMillis(d.submittedTimestamp) || toMillis(d.completedAt) || toMillis(createdAt, Date.now());
        await runLabeledFirestoreOp(
          {
            operationLabel: 'WRITE_MIGRATED_RESULT',
            collectionName: PRIMARY_RESULT_COLLECTION,
            docId: safeId,
          },
          () =>
            driver.setDoc(PRIMARY_RESULT_COLLECTION, safeId, {
              id: safeId,
              resultId: safeId,
              examId,
              token: examId,
              ownerId: sanitizeFirestoreDocId(String(d.ownerId || d.uid || 'migrated'), 'owner'),
              uid: String(d.uid || ''),
              primaryAdminEmail: String(d.primaryAdminEmail || '').toLowerCase(),
              ...(Array.isArray(d.sharedEmails) ? { sharedEmails: d.sharedEmails } : {}),
              studentName: String(d.studentName || 'Siswa'),
              nisn: String(d.studentCode || d.nisn || '-'),
              studentCode: String(d.studentCode || d.nisn || '-'),
              kelas: String(d.kelas || '-'),
              totalQuestions: Math.max(0, Number(d.totalQuestions) || 0),
              correctCount: Math.max(0, Number(d.correctCount) || 0),
              score,
              maxScore,
              percentage: pct,
              statusKetuntasan: d.statusKetuntasan === 'Tuntas' ? 'Tuntas' : 'Belum Tuntas',
              violations: Math.max(0, Math.round(Number(d.violations) || 0)),
              gradedOnServer: Boolean(d.gradedOnServer),
              gradingSignature: String(d.gradingSignature || ''),
              attemptNumber: Math.max(1, Math.round(Number(d.attemptNumber) || 1)),
              attemptId: String(d.attemptId || safeId),
              ...(d.idempotencyKey ? { idempotencyKey: String(d.idempotencyKey) } : {}),
              finalScorePolicy: normalizeFinalScorePolicy(d.finalScorePolicy),
              isEffectiveResult: d.isEffectiveResult !== false,
              submittedAt: String(d.submittedAt || createdAt),
              submittedTimestamp: subTs,
              completedAt: toIsoString(d.completedAt, createdAt),
              createdAt,
              updatedAt: nowIso,
              migratedFromCollection: item.legacyCol,
              sourceCollection: PRIMARY_RESULT_COLLECTION,
            })
        );
      }
    }

    const afterDocs = dryRun
      ? primaryDocs
      : await runLabeledFirestoreOp(
          {
            operationLabel: 'LIST_LEGACY_RESULTS_MIGRATION',
            collectionName: PRIMARY_RESULT_COLLECTION,
          },
          () => driver.listDocs(PRIMARY_RESULT_COLLECTION)
        );
    return {
      dryRun,
      sourceCounts: {
        exam_results: legacyExamResults.length,
        scores: legacyScores.length,
        examResultsBefore: primaryDocs.length,
      },
      destinationCountAfter: dryRun ? primaryDocs.length + migratedIds.length : afterDocs.length,
      migratedIds,
      skippedAlreadyPresentIds,
    };
  } catch (err) {
    throw mapAdminError(err, 'memigrasikan koleksi hasil lama ke Firestore examResults', fallbackOp);
  }
}
