import http from 'http';
import express, { type Request, type Response, type NextFunction } from 'express';
import { Type } from '@google/genai';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { createRemoteJWKSet, decodeProtectedHeader, SignJWT, jwtVerify, type JWTPayload } from 'jose';
import {
  hashPassword,
  verifyPassword,
  PasswordValidationError,
  MIN_TEACHER_PASSWORD_LENGTH,
} from './lib/password.ts';
import {
  generateGeminiContent,
  getAvailableModels,
  getServerGeminiApiKey,
  selectWorkingModel,
  testGeminiConnection,
  GeminiApiError,
  redactGeminiSecrets,
} from './lib/gemini.ts';

import {
  initializeStartupSecrets,
  detectRuntimeMode,
  isHttpsRequest,
  getTrustProxyConfig,
  isAllowedCrossOriginRequest,
  isCsrfSafeMutationRequest,
  InsecureCookieTransportError,
  JWT_ISSUER,
  JWT_AUDIENCE,
  STUDENT_SESSION_ISSUER,
  STUDENT_SESSION_AUDIENCE,
  getTeacherJwtSecret,
  getTeacherJwtVerificationSecrets,
  getStudentSessionSecret,
  getTeacherCookieOptions,
  getTeacherClearCookieOptions,
  TEACHER_SESSION_COOKIE_NAME,
  STUDENT_SESSION_COOKIE_NAME,
  getStudentCookieOptions,
  getStudentClearCookieOptions,
} from './lib/auth-config.ts';
import {
  BOOTSTRAPPED_PRIMARY_ADMIN_EMAIL,
  validateBootstrapAdminSecretConfig,
  verifyBootstrapActivationSecret,
  isDesignatedBootstrapAdminEmail,
  redactBootstrapSecrets,
  loadPersistedBootstrapState,
  writeBootstrapStateAtomically,
  withBootstrapMutex,
  executeFirestoreBootstrapTransaction,
  executeFirestorePrimaryAdminMigration,
  type PersistedBootstrapState,
  type FirestoreBootstrapTransactionParams,
  type FirestoreBootstrapTransactionResult,
  type FirestorePrimaryAdminMigrationParams,
  type FirestorePrimaryAdminMigrationResult,
} from './lib/bootstrap-admin.ts';
import {
  consumeRateLimit,
  clearRateLimitBucket,
  clearAllRateLimitBucketsSync,
  testRedisConnection,
  type RateLimitCheckResult,
} from './lib/rate-limit.ts';
import {
  auditStorageFiles,
  createPreMigrationBackup,
  listPreMigrationBackups,
  readVerifiedBackupBundle,
  verifyBackupBundleIntegrity,
  verifyFirestoreMigrationFromServer,
  buildFailedMigrationReport,
  fetchFirestoreHydrationDataFromServer,
  resolveBackupDir,
  isPathStrictlyInsideDir,
  validateProductionStorageStartup,
} from './lib/storage-migration.ts';
import {
  PRIMARY_RESULT_COLLECTION,
  LEGACY_TO_PRIMARY_COLLECTION_MAPPING,
  FirestoreStoreError,
  validateQuestionKeyEntry,
  syncQuestionKeysToFirestore,
  loadAuthoritativeKeysForExam,
  roomHasKeysInFirestore,
  executeAtomicGradeAndSaveTransaction,
  recordStudentUnlockInFirestore,
  updateExamPolicyInFirestore,
  listUnifiedResultsFromFirestore,
  getEffectiveAttemptForStudentFromFirestore,
  upsertStaffExamResultInFirestore,
  deleteExamResultFromFirestore,
  clearServerQuestionKeyCache,
  getDefaultTestFirestoreDriver,
  setFirebaseAdminDriverForTest,
  migrateLegacyResultCollectionsToPrimary,
  getResolvedFirebaseConfig,
  getAdminRuntimeDiagnostics,
  type StoredQuestionKeyEntry,
  type GradedResultPayload,
  type PersistedAttemptLedgerEntry,
  type FinalScorePolicy as AdminFinalScorePolicy,
} from './lib/firebase-admin-store.ts';

dotenv.config();
initializeStartupSecrets();

export function getActiveDataDir(): string {
  const baseDir = String(process.env.SOALPINTAR_DATA_DIR || '').trim() || process.cwd();
  return path.resolve(baseDir);
}

function resolveStateFilePath(fileName: string): string {
  return path.resolve(getActiveDataDir(), fileName);
}

export interface SecurityAuditEntry {
  id: string;
  timestamp: string;
  event: string;
  outcome: 'success' | 'failure' | 'blocked';
  actorEmail?: string;
  actorRole?: string;
  actorId?: string;
  target?: string;
  ip?: string;
  statusCode?: number;
  reason?: string;
  details?: Record<string, unknown>;
}

const SECURITY_AUDIT_SECRET_KEY_RE =
  /password|secret|token|apikey|api_key|authorization|cookie|credential|private|accesscode|access_code/i;
const MAX_SECURITY_AUDIT_ENTRIES = 1500;

function redactAuditValue(val: unknown, depth = 0): unknown {
  if (depth > 4) return '[TRUNCATED]';
  if (val === null || val === undefined) return val;
  if (typeof val === 'string') {
    const cleaned = redactBootstrapSecrets(redactGeminiSecrets(val, getServerGeminiApiKey()));
    return cleaned.slice(0, 240);
  }
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  if (Array.isArray(val)) {
    return val.slice(0, 20).map((item) => redactAuditValue(item, depth + 1));
  }
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (SECURITY_AUDIT_SECRET_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactAuditValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(val).slice(0, 120);
}

function resolveSecurityAuditFilePath(): string {
  return resolveStateFilePath('.soalpintar-security-audit.json');
}

function loadPersistedSecurityAuditLogs(): SecurityAuditEntry[] {
  const filePath = resolveSecurityAuditFilePath();
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.logs)) {
        return parsed.logs.slice(0, MAX_SECURITY_AUDIT_ENTRIES) as SecurityAuditEntry[];
      }
    }
  } catch (err) {
    console.warn('Could not read persisted security audit logs:', err instanceof Error ? err.message : 'unknown error');
  }
  return [];
}

let persistedSecurityAuditLogs: SecurityAuditEntry[] = loadPersistedSecurityAuditLogs();

function persistSecurityAuditLogsNow(): void {
  try {
    writeFileAtomically(
      resolveSecurityAuditFilePath(),
      JSON.stringify(
        {
          immutable: true,
          updatedAt: new Date().toISOString(),
          logs: persistedSecurityAuditLogs,
        },
        null,
        2
      )
    );
  } catch (err) {
    console.warn('Could not write persisted security audit logs:', err instanceof Error ? err.message : 'unknown error');
  }
}

function appendSecurityAuditLog(entry: {
  event: string;
  outcome: 'success' | 'failure' | 'blocked';
  actorEmail?: string;
  actorRole?: string;
  actorId?: string;
  target?: string;
  ip?: string;
  statusCode?: number;
  reason?: string;
  details?: Record<string, unknown>;
}): void {
  try {
    const safeRecord: SecurityAuditEntry = {
      id: `audit-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
      timestamp: new Date().toISOString(),
      event: String(entry.event || 'unknown').slice(0, 80),
      outcome: entry.outcome,
      ...(entry.actorEmail ? { actorEmail: String(entry.actorEmail).trim().toLowerCase().slice(0, 160) } : {}),
      ...(entry.actorRole ? { actorRole: String(entry.actorRole).trim().slice(0, 60) } : {}),
      ...(entry.actorId ? { actorId: String(entry.actorId).trim().slice(0, 128) } : {}),
      ...(entry.target ? { target: String(entry.target).trim().slice(0, 160) } : {}),
      ...(entry.ip ? { ip: String(entry.ip).trim().slice(0, 80) } : {}),
      ...(typeof entry.statusCode === 'number' ? { statusCode: entry.statusCode } : {}),
      ...(entry.reason
        ? {
            reason: redactBootstrapSecrets(
              redactGeminiSecrets(String(entry.reason), getServerGeminiApiKey())
            ).slice(0, 240),
          }
        : {}),
      ...(entry.details
        ? { details: redactAuditValue(entry.details) as Record<string, unknown> }
        : {}),
    };
    persistedSecurityAuditLogs.unshift(safeRecord);
    if (persistedSecurityAuditLogs.length > MAX_SECURITY_AUDIT_ENTRIES) {
      persistedSecurityAuditLogs.length = MAX_SECURITY_AUDIT_ENTRIES;
    }
    persistSecurityAuditLogsNow();
  } catch {
    // Jangan pernah gagalkan request utama akibat kesalahan audit I/O
  }
}

function validateSafeHttpUrlOrEmpty(
  raw: unknown,
  fieldLabel: string
): { ok: true; value: string } | { ok: false; message: string } {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return { ok: true, value: '' };
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        ok: false,
        message: `${fieldLabel} wajib menggunakan skema http:// atau https:// yang aman.`,
      };
    }
    return { ok: true, value: parsed.toString() };
  } catch {
    return {
      ok: false,
      message: `Format URL ${fieldLabel} tidak valid.`,
    };
  }
}

function validateGasWebAppUrl(
  rawUrl: unknown
): { ok: true; cleanUrl: string; originAndPath: string } | { ok: false; message: string } {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) {
    return {
      ok: false,
      message: 'URL Web App Google Apps Script belum valid. Format harus: https://script.google.com/macros/s/.../exec',
    };
  }
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== 'https:' ||
      parsed.hostname.toLowerCase() !== 'script.google.com' ||
      parsed.username ||
      parsed.password ||
      parsed.port !== '' ||
      !parsed.pathname.startsWith('/macros/s/') ||
      parsed.pathname.includes('..')
    ) {
      return {
        ok: false,
        message: 'URL Web App tidak valid. Format harus: https://script.google.com/macros/s/.../exec',
      };
    }
    return {
      ok: true,
      cleanUrl: parsed.toString(),
      originAndPath: `${parsed.origin}${parsed.pathname}`,
    };
  } catch {
    return {
      ok: false,
      message: 'URL Web App tidak valid. Format harus: https://script.google.com/macros/s/.../exec',
    };
  }
}

function getConfiguredGasOriginAndPath(): string {
  const configured = validateGasWebAppUrl(persistedGasSettings.webAppUrl);
  return configured.ok ? configured.originAndPath : '';
}

function canForwardPersistedGasSecret(targetOriginAndPath: string): boolean {
  const configuredOriginAndPath = getConfiguredGasOriginAndPath();
  return Boolean(configuredOriginAndPath && targetOriginAndPath && configuredOriginAndPath === targetOriginAndPath);
}

function isParticipantBlockedInRoom(
  room: LiveExamRoom | undefined,
  nisn?: string,
  deviceId?: string
): boolean {
  if (!room || !room.participants) return false;
  const cleanNisn = String(nisn || '').trim().toLowerCase();
  const cleanDev = String(deviceId || '').trim().toLowerCase();
  for (const p of Object.values(room.participants)) {
    if (!p || p.status !== 'diblokir') continue;
    const pNisn = String(p.nisn || '').trim().toLowerCase();
    const pDev = String(p.deviceId || '').trim().toLowerCase();
    if (cleanNisn && cleanNisn !== '-' && pNisn === cleanNisn) return true;
    if (cleanDev && pDev === cleanDev) return true;
  }
  return false;
}

const app = express();
app.set('trust proxy', getTrustProxyConfig());
const rawEnvPort = process.env.PORT ? parseInt(process.env.PORT, 10) : NaN;
const defaultAppPort = process.env.DEFAULT_APP_PORT ? parseInt(process.env.DEFAULT_APP_PORT, 10) : 3000;
const nginxEnvPort = process.env.NGINX_PORT ? parseInt(process.env.NGINX_PORT, 10) : NaN;
const PORT =
  Number.isFinite(rawEnvPort) && rawEnvPort !== nginxEnvPort
    ? rawEnvPort
    : Number.isFinite(defaultAppPort)
      ? defaultAppPort
      : 3000;

app.use(express.json({ limit: '10mb' }));

// Guard HTTP terhadap direktori backup produksi, file dotstate .soalpintar-*, .env, dan .git
app.use((req: Request, res: Response, next: NextFunction) => {
  const rawPath = String(req.path || req.originalUrl || '');
  if (rawPath.startsWith('/api/')) {
    return next();
  }
  let decodedPath = rawPath;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).type('text/plain').send('Not Found');
  }
  const normalized = path.posix.normalize(decodedPath.replace(/\\/g, '/'));
  const segments = normalized.split('/').filter(Boolean);
  const isSensitiveDotOrBackupPath = segments.some((seg) => {
    const lower = seg.toLowerCase();
    return (
      lower === '.git' ||
      lower === '.env' ||
      lower.startsWith('.env.') ||
      lower === '.soalpintar-backups' ||
      lower.startsWith('.soalpintar-')
    );
  });
  if (
    isSensitiveDotOrBackupPath ||
    normalized.toLowerCase().includes('.soalpintar-backups') ||
    normalized.toLowerCase().includes('.soalpintar-')
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).type('text/plain').send('Not Found');
  }
  return next();
});

// Validasi Origin lintas-domain secara eksplisit terhadap ALLOWED_ORIGINS (Set.has) + CSRF guard
app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  const { allowed, corsOrigin } = isAllowedCrossOriginRequest(req);

  if (corsOrigin) {
    res.setHeader('Access-Control-Allow-Origin', corsOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type,Authorization,X-Requested-With,X-Student-Session'
    );
  }

  if (req.method === 'OPTIONS') {
    if (!allowed) {
      return res.status(403).json({ success: false, message: 'Origin tidak diizinkan.' });
    }
    return res.sendStatus(204);
  }

  const isMutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase());
  if (isMutating && (!allowed || !isCsrfSafeMutationRequest(req))) {
    return res.status(403).json({
      success: false,
      message:
        'Permintaan mutasi ditolak oleh kebijakan keamanan Origin / anti-CSRF.',
    });
  }

  // AI Studio's nginx proxy uses `proxy_intercept_errors on; error_page 502 503 504 = /warmup.html;`
  // which strips JSON bodies and turns backend HTTP 503 API errors into HTTP 200 HTML.
  const isNginxProxied =
    Boolean(req.headers['x-forwarded-host']) &&
    (process.env.NODE_ENV !== 'test' || req.headers['x-aistudio-proxy-shield'] === '1');
  if (isNginxProxied) {
    const origStatus = res.status.bind(res);
    res.status = ((code: number) => {
      if (code === 502 || code === 503 || code === 504) {
        if (!res.headersSent) {
          res.setHeader('X-Original-Status', String(code));
        }
        return origStatus(424);
      }
      return origStatus(code);
    }) as typeof res.status;
  }

  return next();
});

export type TeacherRole = 'Guru Mapel' | 'Admin Sekolah' | 'Pengawas';
export type CanonicalRole = 'Primary Admin' | TeacherRole;

export interface TeacherJwtPayload extends JWTPayload {
  sub: string;
  email: string;
  name?: string;
  role: TeacherRole;
  tokenVersion?: number;
  jti?: string;
}

export interface UnifiedAuthContext {
  subjectId: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  authMethod: 'firebase_bearer' | 'teacher_session';
  canonicalRole: CanonicalRole;
  isPrimaryAdmin: boolean;
  isAllowlisted: boolean;
  isActive: boolean;
  tokenVersion: number;
  jti?: string;
}

export interface AuthenticatedRequest extends Request {
  teacherUser?: TeacherJwtPayload;
  authContext?: UnifiedAuthContext;
}

const LEGACY_REMOVED_PRIMARY_ADMIN_EMAIL = 'feri.yana111783@gmail.com';
const FIREBASE_CONFIG = (() => {
  const resolved = getResolvedFirebaseConfig();
  return {
    projectId: resolved.projectId,
    databaseId: resolved.firestoreDatabaseId || '(default)',
  };
})();
const FIREBASE_PROJECT_ID = FIREBASE_CONFIG.projectId;
const FIREBASE_DATABASE_ID = FIREBASE_CONFIG.databaseId;

const FIREBASE_JWKS = createRemoteJWKSet(
  new URL(
    'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
  )
);

export interface ServerAllowlistAccountEntry {
  id: string;
  email: string;
  displayName: string;
  role: TeacherRole;
  isActive: boolean;
  tokenVersion: number;
  updatedAt: string;
  localOnlyPendingCloudSync?: boolean;
}

interface PersistedAllowlistState {
  primaryAdminEmail: string;
  allowlistEnabled: boolean;
  accounts: ServerAllowlistAccountEntry[];
  updatedAt: string | null;
  primaryMigratedAt?: string;
}

function resolveAllowlistFilePath(): string {
  return resolveStateFilePath('.soalpintar-allowlist.json');
}
function resolveBootstrapFilePath(): string {
  return resolveStateFilePath('.soalpintar-bootstrap.json');
}

function loadPersistedAllowlistState(): PersistedAllowlistState {
  const allowlistFile = resolveAllowlistFilePath();
  const envInitialAdmin = String(process.env.INITIAL_ADMIN_EMAIL || '').trim().toLowerCase();
  const defaultPrimary =
    envInitialAdmin && envInitialAdmin !== LEGACY_REMOVED_PRIMARY_ADMIN_EMAIL
      ? envInitialAdmin
      : BOOTSTRAPPED_PRIMARY_ADMIN_EMAIL;
  try {
    if (fs.existsSync(allowlistFile)) {
      const raw = fs.readFileSync(allowlistFile, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const cleanPrimary = String(parsed.primaryAdminEmail || '')
          .trim()
          .toLowerCase();
        const primaryMigratedAt =
          typeof parsed.primaryMigratedAt === 'string' && parsed.primaryMigratedAt.trim()
            ? parsed.primaryMigratedAt.trim()
            : undefined;
        const resolvedPrimary =
          !cleanPrimary ||
          (cleanPrimary === LEGACY_REMOVED_PRIMARY_ADMIN_EMAIL && !primaryMigratedAt)
            ? defaultPrimary
            : cleanPrimary;
        const accounts = Array.isArray(parsed.accounts)
          ? parsed.accounts
              .filter((a: any) => a && typeof a === 'object' && a.email)
              .map((a: any) => ({
                id: String(a.id || String(a.email).toLowerCase().replace(/[^a-z0-9_-]/g, '_')),
                email: String(a.email).trim().toLowerCase(),
                displayName: String(a.displayName || a.email).trim(),
                role: normalizeLegacyOrValidRole(a.role, String(a.email), resolvedPrimary),
                isActive: a.isActive !== false,
                tokenVersion:
                  typeof a.tokenVersion === 'number' && a.tokenVersion >= 1
                    ? Math.floor(a.tokenVersion)
                    : 1,
                updatedAt: String(a.updatedAt || new Date().toISOString()),
                ...(a.localOnlyPendingCloudSync ? { localOnlyPendingCloudSync: true } : {}),
              }))
          : [];
        return {
          primaryAdminEmail: resolvedPrimary,
          allowlistEnabled: Boolean(parsed.allowlistEnabled),
          accounts,
          updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
          ...(primaryMigratedAt ? { primaryMigratedAt } : {}),
        };
      }
    }
  } catch (err) {
    console.warn('Could not read persisted allowlist state:', err);
  }
  return {
    primaryAdminEmail: defaultPrimary,
    allowlistEnabled: false,
    accounts: [],
    updatedAt: null,
  };
}

let persistedAllowlistState: PersistedAllowlistState = {
  primaryAdminEmail: BOOTSTRAPPED_PRIMARY_ADMIN_EMAIL,
  allowlistEnabled: false,
  accounts: [],
  updatedAt: null,
};
persistedAllowlistState = loadPersistedAllowlistState();

function persistAllowlistNow(): void {
  try {
    writeFileAtomically(
      resolveAllowlistFilePath(),
      JSON.stringify(persistedAllowlistState, null, 2)
    );
  } catch (err) {
    console.warn('Could not write persisted allowlist state:', err);
  }
}

export function getEffectivePrimaryAdminEmail(): string {
  const configured = String(persistedAllowlistState?.primaryAdminEmail || '')
    .trim()
    .toLowerCase();
  if (configured) return configured;
  const envInitial = String(process.env.INITIAL_ADMIN_EMAIL || '').trim().toLowerCase();
  if (envInitial && envInitial !== LEGACY_REMOVED_PRIMARY_ADMIN_EMAIL) {
    return envInitial;
  }
  return BOOTSTRAPPED_PRIMARY_ADMIN_EMAIL;
}

function isPrimaryAdminEmail(
  email: string | undefined,
  overridePrimaryAdminEmail?: string
): boolean {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean) return false;
  const effectivePrimary =
    String(overridePrimaryAdminEmail || '').trim().toLowerCase() ||
    getEffectivePrimaryAdminEmail();
  return clean === effectivePrimary;
}

function findAllowlistEntryByEmail(email: string): ServerAllowlistAccountEntry | undefined {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean) return undefined;
  return persistedAllowlistState.accounts.find((a) => a.email.toLowerCase() === clean);
}

function normalizeLegacyOrValidRole(
  rawRole: unknown,
  email?: string,
  overridePrimaryAdminEmail?: string
): TeacherRole {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (isPrimaryAdminEmail(cleanEmail, overridePrimaryAdminEmail)) {
    return 'Admin Sekolah';
  }
  const roleStr = typeof rawRole === 'string' ? rawRole.trim() : '';
  const roleLower = roleStr.toLowerCase();
  if (roleLower === 'admin' || roleStr === 'Admin Sekolah' || roleStr === 'Admin Utama') {
    return 'Admin Sekolah';
  }
  if (roleLower === 'teacher' || roleStr === 'Guru Mapel') {
    return 'Guru Mapel';
  }
  if (roleStr === 'Pengawas') {
    return 'Pengawas';
  }
  return 'Guru Mapel';
}

function mapToCanonicalRole(rawRole: unknown, email?: string): CanonicalRole {
  if (isPrimaryAdminEmail(email)) {
    return 'Primary Admin';
  }
  return normalizeLegacyOrValidRole(rawRole, email);
}

const revokedTokenIds = new Map<string, number>();

function revokeTokenId(jti: string | undefined, expSeconds?: number): void {
  if (!jti) return;
  const expiresAtMs =
    typeof expSeconds === 'number' && Number.isFinite(expSeconds)
      ? expSeconds * 1000
      : Date.now() + 8 * 3600 * 1000;
  revokedTokenIds.set(jti, expiresAtMs);
  if (revokedTokenIds.size > 5000) {
    const now = Date.now();
    for (const [k, expMs] of revokedTokenIds.entries()) {
      if (expMs <= now) revokedTokenIds.delete(k);
    }
  }
}

export function isStrictRedisFailClosedRequired(): boolean {
  const forceFlag = String(process.env.SOALPINTAR_FORCE_REDIS_FAIL_CLOSED || '')
    .trim()
    .toLowerCase();
  if (forceFlag === '1' || forceFlag === 'true') return true;
  if (forceFlag === '0' || forceFlag === 'false') return false;

  const nodeEnv = String(process.env.NODE_ENV || '').trim().toLowerCase();
  const appEnv = String(process.env.APP_ENV || '').trim().toLowerCase();
  const previewFlag = String(process.env.PREVIEW_MODE || process.env.IS_PREVIEW || '')
    .trim()
    .toLowerCase();
  if (nodeEnv === 'test' && appEnv !== 'production') {
    return false;
  }
  return (
    detectRuntimeMode() === 'production' ||
    appEnv === 'production' ||
    (nodeEnv === 'production' && previewFlag !== 'true')
  );
}

function sendRateLimitRejection(
  res: Response,
  rate: Pick<RateLimitCheckResult, 'unavailable' | 'retryAfterSec'>,
  rateLimitedMessage: string,
  extraFields?: Record<string, unknown>
) {
  const retrySec = Math.max(1, Number(rate.retryAfterSec) || 60);
  res.setHeader('Retry-After', String(retrySec));
  if (rate.unavailable) {
    return res.status(503).json({
      success: false,
      ...(extraFields || {}),
      code: 'rate_limiter_unavailable',
      message:
        'Layanan keamanan pembatas laju (Redis REST) belum dikonfigurasi atau tidak dapat dijangkau pada lingkungan produksi. Permintaan ditolak sementara (HTTP 503 Fail-Closed).',
    });
  }
  return res.status(429).json({
    success: false,
    ...(extraFields || {}),
    code: 'rate_limited',
    message: rateLimitedMessage,
  });
}

// Shared / persistent sliding-window rate limiter for auth & access-code endpoints
async function checkAndConsumeRateLimit(
  bucketKey: string,
  maxAttempts: number,
  windowMs: number
): Promise<RateLimitCheckResult> {
  return consumeRateLimit(bucketKey, maxAttempts, windowMs, {
    failClosed: isStrictRedisFailClosedRequired(),
    dataDir: getActiveDataDir(),
  });
}

async function clearRateLimit(bucketKey: string): Promise<void> {
  await clearRateLimitBucket(bucketKey, { dataDir: getActiveDataDir() });
}

async function checkStudentAuthRateLimits(params: {
  ipKey: string;
  ipMax: number;
  nisn?: string;
  token?: string;
  deviceId?: string;
  windowMs: number;
}): Promise<RateLimitCheckResult> {
  const buckets: Array<{ key: string; max: number }> = [
    { key: params.ipKey, max: params.ipMax },
  ];
  const cleanNisn = String(params.nisn || '').trim().toLowerCase();
  const cleanTok = String(params.token || '').trim().toUpperCase();
  if (cleanNisn && cleanNisn !== '-' && cleanTok) {
    buckets.push({
      key: `student-auth:nisn:${cleanNisn}:tok:${cleanTok}`,
      max: 10,
    });
  }
  const cleanDev = String(params.deviceId || '').trim().toLowerCase();
  if (cleanDev) {
    buckets.push({
      key: `student-auth:dev:${cleanDev}`,
      max: 15,
    });
  }

  let lastBackend: RateLimitCheckResult['backend'] = 'memory';
  for (const b of buckets) {
    const res = await checkAndConsumeRateLimit(b.key, b.max, params.windowMs);
    lastBackend = res.backend;
    if (!res.allowed) {
      return res;
    }
  }
  return { allowed: true, retryAfterSec: 0, backend: lastBackend };
}

async function clearStudentAuthRateLimits(params: {
  ipKey: string;
  nisn?: string;
  token?: string;
  deviceId?: string;
}): Promise<void> {
  const cleanNisn = String(params.nisn || '').trim().toLowerCase();
  const cleanTok = String(params.token || '').trim().toUpperCase();
  const cleanDev = String(params.deviceId || '').trim().toLowerCase();
  const tasks: Array<Promise<void>> = [clearRateLimit(params.ipKey)];
  if (cleanNisn && cleanNisn !== '-' && cleanTok) {
    tasks.push(clearRateLimit(`student-auth:nisn:${cleanNisn}:tok:${cleanTok}`));
  }
  if (cleanDev) {
    tasks.push(clearRateLimit(`student-auth:dev:${cleanDev}`));
  }
  await Promise.all(tasks);
}

function getCookieValue(req: Request, cookieName: string): string {
  const rawCookie = req.headers.cookie;
  if (!rawCookie || typeof rawCookie !== 'string') return '';
  const pairs = rawCookie.split(';');
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) continue;
    const key = pair.slice(0, eqIdx).trim();
    if (key === cookieName) {
      const rawVal = pair.slice(eqIdx + 1).trim();
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return rawVal;
      }
    }
  }
  return '';
}

async function resolveFirebaseBearerContext(
  idToken: string
): Promise<{ ok: true; context: UnifiedAuthContext } | { ok: false; status: number; message: string }> {
  if (!FIREBASE_PROJECT_ID) {
    return { ok: false, status: 401, message: 'Firebase project belum terkonfigurasi.' };
  }

  let payload: JWTPayload;
  if (
    (process.env.NODE_ENV === 'test' || process.env.SOALPINTAR_ALLOW_TEST_HOOKS === '1') &&
    storageVerifyFirebaseTokenForTest
  ) {
    const testRes = await storageVerifyFirebaseTokenForTest(idToken);
    if (!testRes.ok) {
      return { ok: false, status: testRes.status, message: testRes.message };
    }
    payload = {
      sub: testRes.uid,
      user_id: testRes.uid,
      email: testRes.email,
      email_verified: testRes.emailVerified,
      name: testRes.name,
      auth_time: testRes.authTime,
      iat: testRes.issuedAt,
      ...(testRes.signInProvider ? { firebase: { sign_in_provider: testRes.signInProvider } } : {}),
    };
  } else {
    try {
      const verified = await jwtVerify(idToken, FIREBASE_JWKS, {
        issuer: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
        audience: FIREBASE_PROJECT_ID,
      });
      payload = verified.payload;
    } catch {
      return { ok: false, status: 401, message: 'Token Firebase tidak valid atau kedaluwarsa.' };
    }
  }

  const uid =
    typeof payload.user_id === 'string'
      ? payload.user_id.trim()
      : typeof payload.sub === 'string'
        ? payload.sub.trim()
        : '';
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  const emailVerified = payload.email_verified === true;
  const firebaseClaim =
    payload.firebase && typeof payload.firebase === 'object'
      ? (payload.firebase as { sign_in_provider?: unknown })
      : undefined;
  const signInProvider =
    typeof firebaseClaim?.sign_in_provider === 'string'
      ? firebaseClaim.sign_in_provider.toLowerCase()
      : '';

  const preRegisteredStaff = Boolean(
    email &&
      (isPrimaryAdminEmail(email) ||
        findAllowlistEntryByEmail(email) ||
        registeredTeachers.find((t) => t.email.toLowerCase() === email))
  );

  if (!uid || !email || (!emailVerified && !(signInProvider === 'password' && preRegisteredStaff))) {
    return {
      ok: false,
      status: 403,
      message: 'Akun staf harus memiliki email terverifikasi (email_verified).',
    };
  }

  const revokedBeforeMs = getRevokedSessionBeforeMs(email);
  const tokenIatMs =
    typeof payload.iat === 'number' && Number.isFinite(payload.iat) ? payload.iat * 1000 : null;
  const tokenAuthTimeMs =
    typeof payload.auth_time === 'number' && Number.isFinite(payload.auth_time)
      ? payload.auth_time * 1000
      : null;
  if (
    revokedBeforeMs > 0 &&
    ((tokenIatMs !== null && tokenIatMs <= revokedBeforeMs) ||
      (tokenAuthTimeMs !== null && tokenAuthTimeMs <= revokedBeforeMs))
  ) {
    return {
      ok: false,
      status: 401,
      message: 'Sesi sebelumnya telah dicabut setelah pergantian Admin Utama. Silakan login ulang.',
    };
  }

  const primaryAdmin = isPrimaryAdminEmail(email);
  const allowEntry = findAllowlistEntryByEmail(email);
  const teacherEntry = registeredTeachers.find((t) => t.email.toLowerCase() === email);

  if (!primaryAdmin) {
    if (allowEntry && !allowEntry.isActive) {
      return { ok: false, status: 403, message: 'Akun dinonaktifkan pada allowlist.' };
    }
    if (teacherEntry && (teacherEntry.status === 'Nonaktif' || !teacherEntry.isActive)) {
      return { ok: false, status: 403, message: 'Akun guru dinonaktifkan.' };
    }
    if (persistedAllowlistState.allowlistEnabled && !allowEntry) {
      return {
        ok: false,
        status: 403,
        message: 'Email Anda belum terdaftar pada allowlist aktif sekolah.',
      };
    }
    if (!allowEntry && !teacherEntry) {
      return {
        ok: false,
        status: 403,
        message: 'Email Anda belum terdaftar pada allowlist maupun direktori guru.',
      };
    }
  }

  const resolvedRole: CanonicalRole = primaryAdmin
    ? 'Primary Admin'
    : mapToCanonicalRole(allowEntry?.role ?? teacherEntry?.role, email);

  return {
    ok: true,
    context: {
      subjectId: uid,
      email,
      emailVerified: true,
      displayName:
        (typeof payload.name === 'string' && payload.name.trim()) ||
        allowEntry?.displayName ||
        teacherEntry?.name ||
        email,
      authMethod: 'firebase_bearer',
      canonicalRole: resolvedRole,
      isPrimaryAdmin: primaryAdmin,
      isAllowlisted: true,
      isActive: true,
      tokenVersion: teacherEntry?.tokenVersion ?? allowEntry?.tokenVersion ?? 1,
    },
  };
}

async function verifyFirebaseUidBearerToken(
  idToken: string
): Promise<
  | { ok: true; uid: string; email: string; emailVerified: boolean; isAnonymous: boolean }
  | { ok: false; status: number; message: string }
> {
  if (!FIREBASE_PROJECT_ID) {
    return { ok: false, status: 401, message: 'Firebase project belum terkonfigurasi.' };
  }
  const cleanToken = String(idToken || '').trim();
  if (!cleanToken) {
    return { ok: false, status: 401, message: 'Token Firebase kosong.' };
  }

  let payload: JWTPayload;
  if (
    (process.env.NODE_ENV === 'test' || process.env.SOALPINTAR_ALLOW_TEST_HOOKS === '1') &&
    storageVerifyFirebaseTokenForTest
  ) {
    const testRes = await storageVerifyFirebaseTokenForTest(cleanToken);
    if (!testRes.ok) {
      return { ok: false, status: testRes.status, message: testRes.message };
    }
    payload = {
      sub: testRes.uid,
      user_id: testRes.uid,
      email: testRes.email,
      email_verified: testRes.emailVerified,
    };
  } else {
    try {
      const verified = await jwtVerify(cleanToken, FIREBASE_JWKS, {
        issuer: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
        audience: FIREBASE_PROJECT_ID,
      });
      payload = verified.payload;
    } catch {
      return { ok: false, status: 401, message: 'Token Firebase tidak valid atau kedaluwarsa.' };
    }
  }

  const uid =
    typeof payload.user_id === 'string'
      ? payload.user_id.trim()
      : typeof payload.sub === 'string'
        ? payload.sub.trim()
        : '';
  if (!uid) {
    return { ok: false, status: 401, message: 'UID token Firebase tidak ditemukan.' };
  }
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  const emailVerified = payload.email_verified === true;
  return {
    ok: true,
    uid,
    email,
    emailVerified,
    isAnonymous: !email || !emailVerified,
  };
}

async function resolveTeacherCookieContext(
  token: string
): Promise<{ ok: true; context: UnifiedAuthContext } | { ok: false; status: number; message: string }> {
  let verifiedPayload: JWTPayload | null = null;
  for (const key of getTeacherJwtVerificationSecrets()) {
    try {
      const { payload } = await jwtVerify(token, key, {
        algorithms: ['HS256'],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      });
      verifiedPayload = payload;
      break;
    } catch {
      // Coba secret rotasi sebelumnya atau fallback legacy token tanpa iss/aud selama masa transisi
      try {
        const { payload } = await jwtVerify(token, key, {
          algorithms: ['HS256'],
        });
        if (!payload.iss && !payload.aud) {
          verifiedPayload = payload;
          break;
        }
      } catch {
        // lanjut ke key berikutnya
      }
    }
  }

  if (!verifiedPayload) {
    return { ok: false, status: 401, message: 'Unauthorized' };
  }

  const sub = typeof verifiedPayload.sub === 'string' ? verifiedPayload.sub.trim() : '';
  const email =
    typeof verifiedPayload.email === 'string' ? verifiedPayload.email.trim().toLowerCase() : '';
  const jti = typeof verifiedPayload.jti === 'string' ? verifiedPayload.jti : '';

  if (!sub || !email) {
    return { ok: false, status: 401, message: 'Unauthorized' };
  }

  if (jti) {
    const revokedExp = revokedTokenIds.get(jti);
    if (revokedExp && revokedExp > Date.now()) {
      return { ok: false, status: 401, message: 'Sesi telah dicabut. Silakan login ulang.' };
    }
  }

  const revokedBeforeMs = getRevokedSessionBeforeMs(email);
  const jwtIatMs =
    typeof verifiedPayload.iat === 'number' && Number.isFinite(verifiedPayload.iat)
      ? verifiedPayload.iat * 1000
      : 0;
  if (revokedBeforeMs > 0 && jwtIatMs <= revokedBeforeMs) {
    return {
      ok: false,
      status: 401,
      message: 'Sesi lama telah dicabut setelah pergantian Admin Utama. Silakan login kembali.',
    };
  }

  // RE-VALIDASI WAJIB dari registry server & allowlist (bukan klaim statis JWT)
  const authKind = verifiedPayload.authKind === 'google' ? 'google' : 'password';
  let teacher = registeredTeachers.find(
    (t) => t.id === sub && t.email.toLowerCase() === email
  );
  if (!teacher && authKind === 'google') {
    teacher = registeredTeachers.find((t) => t.email.toLowerCase() === email);
  }

  const primaryAdmin = isPrimaryAdminEmail(email);
  const allowEntry = findAllowlistEntryByEmail(email);
  const claimVersion =
    typeof verifiedPayload.tokenVersion === 'number' ? verifiedPayload.tokenVersion : 1;

  if (!teacher) {
    if (authKind !== 'google') {
      return { ok: false, status: 401, message: 'Akun sesi tidak lagi terdaftar di server.' };
    }
    if (!primaryAdmin) {
      if (allowEntry && !allowEntry.isActive) {
        return { ok: false, status: 403, message: 'Akun dinonaktifkan pada allowlist.' };
      }
      if (persistedAllowlistState.allowlistEnabled && !allowEntry) {
        return {
          ok: false,
          status: 403,
          message: 'Email tidak lagi berada dalam allowlist aktif sekolah.',
        };
      }
      if (!allowEntry) {
        return {
          ok: false,
          status: 403,
          message: 'Email Anda belum terdaftar pada allowlist maupun direktori guru.',
        };
      }
    }

    const expectedAllowVersion = allowEntry?.tokenVersion ?? 1;
    if (claimVersion !== expectedAllowVersion) {
      return {
        ok: false,
        status: 401,
        message: 'Sesi telah diperbarui atau dicabut. Silakan login kembali.',
      };
    }

    const canonicalRole: CanonicalRole = primaryAdmin
      ? 'Primary Admin'
      : mapToCanonicalRole(allowEntry?.role, email);
    const displayName =
      (typeof verifiedPayload.name === 'string' && verifiedPayload.name.trim()) ||
      allowEntry?.displayName ||
      email;

    return {
      ok: true,
      context: {
        subjectId: sub,
        email,
        emailVerified: true,
        displayName,
        authMethod: 'teacher_session',
        canonicalRole,
        isPrimaryAdmin: primaryAdmin,
        isAllowlisted: true,
        isActive: true,
        tokenVersion: expectedAllowVersion,
        jti: jti || undefined,
      },
    };
  }

  if (teacher.status === 'Nonaktif' || !teacher.isActive) {
    return { ok: false, status: 403, message: 'Akun dinonaktifkan oleh Administrator.' };
  }

  const expectedVersion = teacher.tokenVersion ?? 1;
  if (claimVersion !== expectedVersion) {
    return {
      ok: false,
      status: 401,
      message: 'Sesi telah diperbarui atau dicabut. Silakan login kembali.',
    };
  }

  if (!primaryAdmin) {
    if (allowEntry && !allowEntry.isActive) {
      return { ok: false, status: 403, message: 'Akun dinonaktifkan pada allowlist.' };
    }
    if (persistedAllowlistState.allowlistEnabled && !allowEntry) {
      return {
        ok: false,
        status: 403,
        message: 'Email tidak lagi berada dalam allowlist aktif sekolah.',
      };
    }
  }

  const canonicalRole: CanonicalRole = primaryAdmin
    ? 'Primary Admin'
    : mapToCanonicalRole(allowEntry?.role ?? teacher.role, email);

  return {
    ok: true,
    context: {
      subjectId: teacher.id,
      email,
      emailVerified: true,
      displayName: teacher.name,
      authMethod: 'teacher_session',
      canonicalRole,
      isPrimaryAdmin: primaryAdmin,
      isAllowlisted: true,
      isActive: true,
      tokenVersion: expectedVersion,
      jti: jti || undefined,
    },
  };
}

function isHs256Jwt(token: string): boolean {
  try {
    const header = decodeProtectedHeader(token);
    return header?.alg === 'HS256';
  } catch {
    return false;
  }
}

async function resolveOptionalTeacherOrFirebaseContext(
  req: Request
): Promise<UnifiedAuthContext | null> {
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const bearerToken = authHeader.slice(7).trim();
    if (isHs256Jwt(bearerToken)) {
      const res = await resolveTeacherCookieContext(bearerToken);
      if (res.ok) return res.context;
    } else {
      const res = await resolveFirebaseBearerContext(bearerToken);
      if (res.ok) return res.context;
    }
  }
  const cookieToken = getCookieValue(req, TEACHER_SESSION_COOKIE_NAME);
  if (cookieToken) {
    const res = await resolveTeacherCookieContext(cookieToken);
    if (res.ok) return res.context;
  }
  return null;
}

async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const bearerToken = authHeader.slice(7).trim();
    const resolved = isHs256Jwt(bearerToken)
      ? await resolveTeacherCookieContext(bearerToken)
      : await resolveFirebaseBearerContext(bearerToken);
    if (!resolved.ok) {
      // Jika Bearer gagal namun ada cookie teacher_session valid (misal kasus edge), jangan bypass penolakan 403 allowlist
      if (resolved.status === 403) {
        return res.status(403).json({ error: 'Forbidden', message: resolved.message });
      }
      const cookieToken = getCookieValue(req, TEACHER_SESSION_COOKIE_NAME);
      if (!cookieToken) {
        return res.status(resolved.status).json({ error: 'Unauthorized', message: resolved.message });
      }
    } else {
      const ctx = resolved.context;
      req.authContext = ctx;
      req.teacherUser = {
        sub: ctx.subjectId,
        email: ctx.email,
        name: ctx.displayName,
        role: ctx.canonicalRole === 'Primary Admin' ? 'Admin Sekolah' : ctx.canonicalRole,
        tokenVersion: ctx.tokenVersion,
        jti: ctx.jti,
      };
      return next();
    }
  }

  const token = getCookieValue(req, TEACHER_SESSION_COOKIE_NAME);
  if (!token) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const resolvedCookie = await resolveTeacherCookieContext(token);
  if (!resolvedCookie.ok) {
    return res
      .status(resolvedCookie.status)
      .json({
        error: resolvedCookie.status === 403 ? 'Forbidden' : 'Unauthorized',
        message: resolvedCookie.message,
      });
  }

  const ctx = resolvedCookie.context;
  req.authContext = ctx;
  req.teacherUser = {
    sub: ctx.subjectId,
    email: ctx.email,
    name: ctx.displayName,
    role: ctx.canonicalRole === 'Primary Admin' ? 'Admin Sekolah' : ctx.canonicalRole,
    tokenVersion: ctx.tokenVersion,
    jti: ctx.jti,
  };
  return next();
}

function requirePrimaryAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.authContext) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  if (!req.authContext.isPrimaryAdmin) {
    return res.status(403).json({
      error: 'Forbidden',
      message: 'Akses ditolak: tindakan ini hanya diizinkan untuk Administrator Utama (Primary Admin).',
    });
  }
  return next();
}

function requireCanonicalRole(...allowedRoles: CanonicalRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.authContext) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    if (
      req.authContext.isPrimaryAdmin ||
      allowedRoles.includes(req.authContext.canonicalRole)
    ) {
      return next();
    }
    return res.status(403).json({
      error: 'Forbidden',
      message: 'Peran Anda tidak memiliki hak akses untuk tindakan ini.',
    });
  };
}

function requireRole(...allowedRoles: TeacherRole[]) {
  const expanded: CanonicalRole[] = ['Primary Admin', ...allowedRoles];
  return requireCanonicalRole(...expanded);
}

// Real-time In-memory Store for CBT Live Sessions
export interface StudentParticipant {
  id: string;
  name: string;
  nisn: string;
  kelas: string;
  token: string;
  status: 'mengerjakan' | 'terputus' | 'diblokir' | 'selesai' | 'ruang_tunggu';
  startedAt: number;
  lastPing: number;
  violationsCount: number;
  violationsLog: Array<{
    id: string;
    timestamp: number;
    type: 'Pindah Tab' | 'Keluar Fullscreen' | 'Split Screen / Resize' | 'Aplikasi Mengambang' | 'Kombinasi Tombol Dilarang';
    penaltySeconds: number;
  }>;
  score?: number;
  totalScore?: number;
  warningMessage?: string | null;
  currentQuestionIndex?: number;
  deviceId?: string;
  deviceType?: string;
  deviceCode?: string;
  osName?: string;
  browserName?: string;
  screenResolution?: string;
  ipAddress?: string;
  roomNumber?: string;
  ruang?: string;
  sesi?: string;
}

function enrichParticipantRoomInfo(p: StudentParticipant): StudentParticipant {
  if (!p) return p;
  const cleanNisn = String(p.nisn || '').trim().toLowerCase();
  const cleanName = String(p.name || '').trim().toLowerCase();
  const matched = examParticipants.find((ep) => {
    if (cleanNisn && cleanNisn !== '-' && String(ep.nisn || '').trim().toLowerCase() === cleanNisn) {
      return true;
    }
    return Boolean(cleanName) && String(ep.name || '').trim().toLowerCase() === cleanName;
  });
  if (matched) {
    const resolvedRoomNumber = String(matched.roomNumber || matched.ruang || p.roomNumber || p.ruang || '').trim();
    const resolvedRuang = String(matched.ruang || matched.roomNumber || p.ruang || p.roomNumber || '').trim();
    const resolvedSesi = String(matched.sesi || p.sesi || '').trim();
    if (resolvedRoomNumber) p.roomNumber = resolvedRoomNumber;
    if (resolvedRuang) p.ruang = resolvedRuang;
    if (resolvedSesi) p.sesi = resolvedSesi;
  }
  return p;
}

function enrichRoomParticipants<T extends { participants?: Record<string, StudentParticipant> }>(roomObj: T): T {
  if (roomObj && roomObj.participants && typeof roomObj.participants === 'object') {
    for (const sid of Object.keys(roomObj.participants)) {
      enrichParticipantRoomInfo(roomObj.participants[sid]);
    }
  }
  return roomObj;
}

export interface ServerStudentDeviceLoginRecord {
  id: string;
  studentId?: string;
  studentName: string;
  nisn: string;
  kelas: string;
  ruang?: string;
  sesi?: string;
  token: string;
  roomTitle?: string;
  deviceId: string;
  deviceCode: string;
  deviceType: string;
  osName: string;
  browserName: string;
  screenResolution?: string;
  ipAddress?: string;
  userAgent?: string;
  status: 'login' | 'ruang_tunggu' | 'mengerjakan' | 'terputus' | 'diblokir' | 'selesai';
  loginAt: number;
  lastActivityAt: number;
  loginCount: number;
  violationsCount: number;
  isDeviceLocked: boolean;
  lockedAt?: number;
}

export interface ExamDeviceLockRecord {
  token: string;
  googleFormUrl?: string;
  deviceId: string;
  nisn: string;
  studentName: string;
  completedAt: number;
}

export type FinalScorePolicy = 'highest' | 'latest' | 'first';

export function normalizeFinalScorePolicy(rawPolicy: unknown): FinalScorePolicy {
  if (rawPolicy === 'latest' || rawPolicy === 'first' || rawPolicy === 'highest') {
    return rawPolicy;
  }
  return 'highest';
}

export interface LiveExamRoom {
  token: string;
  quizId: string;
  ownerId?: string;
  ownerEmail?: string;
  sharedEmails?: string[];
  status?: 'scheduled' | 'active' | 'finished';
  title: string;
  subject: string;
  grade: string;
  totalQuestions: number;
  durationMinutes: number;
  remainingSeconds: number;
  maxViolations: number;
  finalScorePolicy?: FinalScorePolicy;
  waitingRoomEnabled: boolean;
  isExamStarted: boolean;
  isActive?: boolean;
  expiryDateTime?: string;
  googleFormUrl: string;
  googleFormEditUrl?: string;
  driveFolderUrl?: string;
  createdAt: number;
  participants: Record<string, StudentParticipant>;
  completedLocks?: ExamDeviceLockRecord[];
  unlockedLocks?: Array<{ deviceId?: string; nisn?: string; unlockedAt: number }>;
  lastBroadcastAlert?: string | null;
}

function canAccessRoom(ctx: UnifiedAuthContext | undefined, room: LiveExamRoom | undefined): boolean {
  if (!ctx || !room) return false;
  if (ctx.isPrimaryAdmin || ctx.canonicalRole === 'Admin Sekolah') {
    return true;
  }
  const email = ctx.email.toLowerCase();
  if (room.ownerEmail && room.ownerEmail.toLowerCase() === email) return true;
  if (room.ownerId && room.ownerId === ctx.subjectId) return true;
  if (
    Array.isArray(room.sharedEmails) &&
    room.sharedEmails.some((e) => String(e || '').trim().toLowerCase() === email)
  ) {
    return true;
  }
  // Room legacy tanpa ownerEmail tetap dapat diakses Pengawas/Guru allowlisted sampai diklaim/disinkronkan
  if (!room.ownerEmail && !room.ownerId) {
    return true;
  }
  return false;
}

function canMutateRoom(ctx: UnifiedAuthContext | undefined, room: LiveExamRoom | undefined): boolean {
  if (!ctx || !room) return false;
  if (ctx.isPrimaryAdmin) return true;
  if (room.status === 'finished') return false;
  if (ctx.canonicalRole === 'Admin Sekolah') return true;
  if (ctx.canonicalRole === 'Pengawas') return false;
  const email = ctx.email.toLowerCase();
  if (room.ownerEmail && room.ownerEmail.toLowerCase() === email) return true;
  if (room.ownerId && room.ownerId === ctx.subjectId) return true;
  if (
    Array.isArray(room.sharedEmails) &&
    room.sharedEmails.some((e) => String(e || '').trim().toLowerCase() === email)
  ) {
    return true;
  }
  return false;
}

export interface PersistedOpenExamPolicy {
  openExamModeEnabled: boolean;
  requireOpenExamAccessCode: boolean;
  openExamAccessCodeHash: string;
  allowedRoomTokens: string[];
  policyVersion: number;
  updatedAt: string | null;
  updatedByEmail: string | null;
}

export interface PublicOpenExamPolicy {
  openExamModeEnabled: boolean;
  requireOpenExamAccessCode: boolean;
  hasOpenExamAccessCode: boolean;
  allowedRoomTokens: string[];
  policyVersion: number;
  updatedAt: string | null;
  updatedByEmail: string | null;
}

function resolveOpenExamPolicyFilePath(): string {
  return resolveStateFilePath('.soalpintar-open-exam-policy.json');
}

function getDefaultOpenExamPolicy(): PersistedOpenExamPolicy {
  return {
    openExamModeEnabled: false,
    requireOpenExamAccessCode: true,
    openExamAccessCodeHash: '',
    allowedRoomTokens: [],
    policyVersion: 1,
    updatedAt: null,
    updatedByEmail: null,
  };
}

function loadPersistedOpenExamPolicy(): PersistedOpenExamPolicy {
  const defaults = getDefaultOpenExamPolicy();
  const policyFile = resolveOpenExamPolicyFilePath();
  try {
    if (fs.existsSync(policyFile)) {
      const raw = fs.readFileSync(policyFile, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const parsedTokens: string[] = Array.isArray(parsed.allowedRoomTokens)
          ? Array.from(
              new Set<string>(
                parsed.allowedRoomTokens
                  .map((t: unknown) => String(t || '').trim().toUpperCase())
                  .filter(Boolean)
              )
            )
          : [];
        const parsedHash =
          typeof parsed.openExamAccessCodeHash === 'string'
            ? parsed.openExamAccessCodeHash
            : '';
        // Pertahanan berlapis: jangan pernah aktifkan Mode Terbuka dari file jika hash kode atau token kosong
        const canStayEnabled =
          parsed.openExamModeEnabled === true &&
          Boolean(parsedHash) &&
          parsedTokens.length > 0;
        return {
          openExamModeEnabled: canStayEnabled,
          requireOpenExamAccessCode: true,
          openExamAccessCodeHash: parsedHash,
          allowedRoomTokens: parsedTokens,
          policyVersion:
            typeof parsed.policyVersion === 'number' && parsed.policyVersion >= 1
              ? Math.floor(parsed.policyVersion)
              : 1,
          updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
          updatedByEmail:
            typeof parsed.updatedByEmail === 'string' ? parsed.updatedByEmail : null,
        };
      }
    }
  } catch (err) {
    console.warn('Could not read persisted open exam policy:', err);
  }
  return defaults;
}

let persistedOpenExamPolicy: PersistedOpenExamPolicy = loadPersistedOpenExamPolicy();
let openExamPolicyPersistenceHookForTest: ((next: PersistedOpenExamPolicy) => void) | null = null;

export function setOpenExamPolicyPersistenceHookForTest(
  hook: ((next: PersistedOpenExamPolicy) => void) | null
): void {
  if (process.env.NODE_ENV !== 'test' && process.env.SOALPINTAR_ALLOW_TEST_HOOKS !== '1') {
    throw new Error('Test persistence hook only allowed in test environment.');
  }
  openExamPolicyPersistenceHookForTest = hook;
}

export function reloadOpenExamPolicyFromDiskForTest(): PersistedOpenExamPolicy {
  if (process.env.NODE_ENV !== 'test' && process.env.SOALPINTAR_ALLOW_TEST_HOOKS !== '1') {
    throw new Error('Reload hook only allowed in test environment.');
  }
  persistedOpenExamPolicy = loadPersistedOpenExamPolicy();
  return persistedOpenExamPolicy;
}

/**
 * Menyimpan kebijakan Mode Ujian Terbuka secara atomik ke disk terlebih dahulu.
 * Jika penulisan gagal, state di memori TIDAK berubah diam-diam dan exception dilempar ke pemanggil.
 * Produksi multi-instance wajib memasang volume persisten di SOALPINTAR_DATA_DIR.
 */
function savePersistedOpenExamPolicy(next: PersistedOpenExamPolicy): PersistedOpenExamPolicy {
  if (openExamPolicyPersistenceHookForTest) {
    openExamPolicyPersistenceHookForTest(next);
  }
  const policyFile = resolveOpenExamPolicyFilePath();
  writeFileAtomically(policyFile, JSON.stringify(next, null, 2));
  persistedOpenExamPolicy = next;
  return persistedOpenExamPolicy;
}

function publicOpenExamPolicyView(p: PersistedOpenExamPolicy): PublicOpenExamPolicy {
  return {
    openExamModeEnabled: Boolean(p.openExamModeEnabled),
    requireOpenExamAccessCode: true,
    hasOpenExamAccessCode: Boolean(p.openExamAccessCodeHash),
    allowedRoomTokens: [...(p.allowedRoomTokens || [])],
    policyVersion: p.policyVersion || 1,
    updatedAt: p.updatedAt,
    updatedByEmail: p.updatedByEmail,
  };
}

function doesRoomRequireAccessCode(): boolean {
  return true;
}

function sanitizePublicRoomView(room: LiveExamRoom) {
  return {
    token: room.token,
    quizId: room.quizId,
    title: room.title,
    subject: room.subject,
    grade: room.grade,
    totalQuestions: room.totalQuestions,
    durationMinutes: room.durationMinutes,
    remainingSeconds: room.remainingSeconds,
    maxViolations: room.maxViolations,
    finalScorePolicy: normalizeFinalScorePolicy(room.finalScorePolicy),
    waitingRoomEnabled: room.waitingRoomEnabled,
    isExamStarted: room.isExamStarted,
    isActive: room.isActive !== false,
    status: room.status || 'active',
    expiryDateTime: room.expiryDateTime || '',
    createdAt: room.createdAt,
    hasRegistry: examParticipants.length > 0,
    participantRegistryRequired: !persistedOpenExamPolicy.openExamModeEnabled,
    openExamModeEnabled: persistedOpenExamPolicy.openExamModeEnabled,
    requiresAccessCode: doesRoomRequireAccessCode(),
  };
}

function sanitizeVerifiedStudentRoomView(room: LiveExamRoom) {
  return {
    ...sanitizePublicRoomView(room),
    googleFormUrl: room.googleFormUrl || '',
    driveFolderUrl: room.driveFolderUrl || '',
  };
}

interface StudentExamSessionPayload extends JWTPayload {
  purpose: 'student_exam_session';
  token: string;
  nisn: string;
  studentName: string;
  kelas?: string;
  deviceId: string;
  openExamMode?: boolean;
  openPolicyVersion?: number;
  jti?: string;
}

async function signStudentExamSessionToken(input: {
  token: string;
  nisn: string;
  studentName: string;
  kelas?: string;
  deviceId: string;
  openExamMode?: boolean;
  openPolicyVersion?: number;
}): Promise<string> {
  const cleanKelas = String(input.kelas || '').trim().slice(0, 40);
  return new SignJWT({
    purpose: 'student_exam_session',
    token: String(input.token || '').trim().toUpperCase(),
    nisn: String(input.nisn || '-').trim().toLowerCase(),
    studentName: String(input.studentName || '').trim().slice(0, 120),
    ...(cleanKelas && cleanKelas !== '-' ? { kelas: cleanKelas } : {}),
    deviceId: String(input.deviceId || '').trim().toLowerCase(),
    openExamMode: Boolean(input.openExamMode),
    ...(typeof input.openPolicyVersion === 'number'
      ? { openPolicyVersion: input.openPolicyVersion }
      : {}),
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(STUDENT_SESSION_ISSUER)
    .setAudience(STUDENT_SESSION_AUDIENCE)
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime('12h')
    .sign(getStudentSessionSecret());
}

function extractStudentSessionToken(req: Request): string {
  const headerToken = String(req.headers['x-student-session'] || '').trim();
  if (headerToken) return headerToken;
  return getCookieValue(req, STUDENT_SESSION_COOKIE_NAME);
}

async function verifyStudentExamSessionToken(
  rawToken: string
): Promise<StudentExamSessionPayload | null> {
  const clean = String(rawToken || '').trim();
  if (!clean) return null;
  try {
    const { payload } = await jwtVerify(clean, getStudentSessionSecret(), {
      algorithms: ['HS256'],
      issuer: STUDENT_SESSION_ISSUER,
      audience: STUDENT_SESSION_AUDIENCE,
    });
    if (payload.purpose !== 'student_exam_session') return null;
    if (typeof payload.jti === 'string' && payload.jti) {
      const revokedExp = revokedTokenIds.get(payload.jti);
      if (revokedExp && revokedExp > Date.now()) {
        return null;
      }
    }
    return payload as StudentExamSessionPayload;
  } catch {
    return null;
  }
}

const completedFormLocks: ExamDeviceLockRecord[] = [];

function normalizeFormLinkKey(rawUrl?: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const u = new URL(rawUrl.trim());
    return `${u.hostname}${u.pathname.replace(/\/+$/, '')}`.toLowerCase();
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

function findMatchingDeviceLock(
  token: string,
  room: LiveExamRoom | undefined,
  deviceId?: string,
  nisn?: string,
  googleFormUrl?: string
): ExamDeviceLockRecord | null {
  const cleanDevice = String(deviceId || '').trim().toLowerCase();
  const cleanNisn = String(nisn || '').trim().toLowerCase();
  const cleanForm = normalizeFormLinkKey(googleFormUrl || room?.googleFormUrl);

  if (!cleanDevice && !cleanNisn) return null;

  // 1. Check room completedLocks
  if (room?.completedLocks) {
    for (const lock of room.completedLocks) {
      const sameDevice = Boolean(cleanDevice && lock.deviceId.toLowerCase() === cleanDevice);
      const sameNisn = Boolean(cleanNisn && cleanNisn !== '-' && lock.nisn.trim().toLowerCase() === cleanNisn);
      if (sameDevice || sameNisn) return lock;
    }
  }

  // 2. Check participants marked selesai in the room
  if (room?.participants) {
    for (const p of Object.values(room.participants)) {
      if (p.status !== 'selesai') continue;
      const sameDevice = Boolean(cleanDevice && p.deviceId && p.deviceId.toLowerCase() === cleanDevice);
      const sameNisn = Boolean(cleanNisn && cleanNisn !== '-' && p.nisn.trim().toLowerCase() === cleanNisn);
      if (sameDevice || sameNisn) {
        return {
          token,
          googleFormUrl: room.googleFormUrl,
          deviceId: p.deviceId || cleanDevice,
          nisn: p.nisn,
          studentName: p.name,
          completedAt: p.lastPing,
        };
      }
    }
  }

  // 3. Check global Google Form link locks (same link repeated even with another token)
  if (cleanForm) {
    for (const lock of completedFormLocks) {
      const lockForm = normalizeFormLinkKey(lock.googleFormUrl);
      if (!lockForm || lockForm !== cleanForm) continue;
      const sameDevice = Boolean(cleanDevice && lock.deviceId.toLowerCase() === cleanDevice);
      const sameNisn = Boolean(cleanNisn && cleanNisn !== '-' && lock.nisn.trim().toLowerCase() === cleanNisn);
      if (sameDevice || sameNisn) return lock;
    }
  }

  return null;
}

function resolveRoomsFilePath(): string {
  return resolveStateFilePath('.soalpintar-rooms.json');
}

function createInitialSeededRooms(): Record<string, LiveExamRoom> {
  return {};
}

function loadPersistedRoomsState(): {
  rooms: Record<string, LiveExamRoom>;
  completedFormLocks: ExamDeviceLockRecord[];
} {
  const roomsFile = resolveRoomsFilePath();
  try {
    if (fs.existsSync(roomsFile)) {
      const raw = fs.readFileSync(roomsFile, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const loadedRooms: Record<string, LiveExamRoom> = {};
        if (parsed.rooms && typeof parsed.rooms === 'object') {
          for (const [k, v] of Object.entries(parsed.rooms)) {
            if (!v || typeof v !== 'object') continue;
            const rec = v as any;
            const tok = String(rec.token || k || '').trim().toUpperCase();
            if (!tok) continue;
            loadedRooms[tok] = {
              ...rec,
              token: tok,
              participants: rec.participants && typeof rec.participants === 'object' ? rec.participants : {},
              completedLocks: Array.isArray(rec.completedLocks) ? rec.completedLocks : [],
              unlockedLocks: Array.isArray(rec.unlockedLocks) ? rec.unlockedLocks : [],
            };
          }
        }
        const loadedLocks = Array.isArray(parsed.completedFormLocks)
          ? parsed.completedFormLocks
          : [];
        return { rooms: loadedRooms, completedFormLocks: loadedLocks };
      }
    }
  } catch (err) {
    console.warn('Could not read persisted live rooms state:', err);
  }
  return { rooms: createInitialSeededRooms(), completedFormLocks: [] };
}

const persistedRoomsState = loadPersistedRoomsState();
const rooms: Record<string, LiveExamRoom> = persistedRoomsState.rooms;
completedFormLocks.push(...persistedRoomsState.completedFormLocks);

let persistRoomsTimer: ReturnType<typeof setTimeout> | null = null;

function persistRoomsNow() {
  if (persistRoomsTimer) {
    clearTimeout(persistRoomsTimer);
    persistRoomsTimer = null;
  }
  try {
    writeFileAtomically(
      resolveRoomsFilePath(),
      JSON.stringify({ rooms, completedFormLocks, updatedAt: new Date().toISOString() }, null, 2)
    );
  } catch (err) {
    console.warn('Could not write persisted live rooms state:', err);
  }
}

function schedulePersistRooms(delayMs = 1500) {
  if (persistRoomsTimer) return;
  persistRoomsTimer = setTimeout(() => {
    persistRoomsTimer = null;
    persistRoomsNow();
  }, delayMs);
}

// Background timer tick down
setInterval(() => {
  let changed = false;
  for (const token in rooms) {
    const room = rooms[token];
    if (room.isExamStarted && room.isActive !== false && room.remainingSeconds > 0) {
      room.remainingSeconds -= 1;
      changed = true;
    }
    // Check disconnects if lastPing > 35 seconds
    const now = Date.now();
    for (const sid in room.participants) {
      const p = room.participants[sid];
      if (p.status === 'mengerjakan' && now - p.lastPing > 35000) {
        p.status = 'terputus';
        changed = true;
      }
    }
  }
  if (changed) {
    schedulePersistRooms(5000);
  }
}, 1000).unref();

// ==========================================================
// Student Login & Computer/Laptop Device ID Monitor Store
// ==========================================================
function resolveDeviceLoginsFilePath(): string {
  return resolveStateFilePath('.soalpintar-device-logins.json');
}

function loadPersistedDeviceLogins(): ServerStudentDeviceLoginRecord[] {
  const deviceLoginsFile = resolveDeviceLoginsFilePath();
  try {
    if (fs.existsSync(deviceLoginsFile)) {
      const raw = fs.readFileSync(deviceLoginsFile, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (item): item is ServerStudentDeviceLoginRecord =>
            Boolean(item && typeof item === 'object' && item.id && item.deviceId)
        );
      }
    }
  } catch (err) {
    console.warn('Could not read persisted device logins:', err);
  }
  return [];
}

let studentDeviceLogins: ServerStudentDeviceLoginRecord[] = loadPersistedDeviceLogins();
let persistDeviceLoginsTimer: ReturnType<typeof setTimeout> | null = null;

function persistDeviceLoginsNow() {
  if (persistDeviceLoginsTimer) {
    clearTimeout(persistDeviceLoginsTimer);
    persistDeviceLoginsTimer = null;
  }
  try {
    writeFileAtomically(
      resolveDeviceLoginsFilePath(),
      JSON.stringify(studentDeviceLogins, null, 2)
    );
  } catch (err) {
    console.warn('Could not write persisted device logins:', err);
  }
}

function schedulePersistDeviceLogins(delayMs = 1000) {
  if (persistDeviceLoginsTimer) return;
  persistDeviceLoginsTimer = setTimeout(() => {
    persistDeviceLoginsTimer = null;
    persistDeviceLoginsNow();
  }, delayMs);
}

function extractClientIp(req: Request): string {
  const xff = req.headers['x-forwarded-for'];
  const raw =
    typeof xff === 'string' && xff.trim()
      ? xff.split(',')[0].trim()
      : Array.isArray(xff) && xff.length > 0
        ? String(xff[0]).split(',')[0].trim()
        : req.ip || req.socket?.remoteAddress || '';
  return raw.replace(/^::ffff:/i, '').trim() || '-';
}

function detectServerOsName(uaRaw: string): string {
  const ua = uaRaw.toLowerCase();
  if (!ua) return 'Tidak Diketahui';
  if (ua.includes('windows nt 10.0') || ua.includes('windows nt 11')) return 'Windows 10/11';
  if (ua.includes('windows')) return 'Windows';
  if (ua.includes('cros')) return 'ChromeOS';
  if (ua.includes('android')) return 'Android';
  if (ua.includes('iphone') || ua.includes('ipad') || ua.includes('ipod')) return 'iOS / iPadOS';
  if (ua.includes('mac os x') || ua.includes('macintosh')) return 'macOS';
  if (ua.includes('linux')) return 'Linux';
  return 'Lainnya';
}

function detectServerBrowserName(uaRaw: string): string {
  if (!uaRaw) return 'Browser';
  if (/Edg\//i.test(uaRaw)) return 'Microsoft Edge';
  if (/OPR\//i.test(uaRaw) || /Opera/i.test(uaRaw)) return 'Opera';
  if (/Firefox\//i.test(uaRaw)) return 'Mozilla Firefox';
  if (/Chrome\//i.test(uaRaw) && !/Chromium/i.test(uaRaw)) return 'Google Chrome';
  if (/Safari\//i.test(uaRaw) && !/Chrome/i.test(uaRaw)) return 'Safari';
  if (/Chromium/i.test(uaRaw)) return 'Chromium';
  return 'Browser';
}

function detectServerDeviceType(uaRaw: string, provided?: string): string {
  if (provided === 'Komputer / Laptop' || provided === 'HP / Tablet') return provided;
  const ua = uaRaw.toLowerCase();
  if (/android|iphone|ipad|ipod|mobile|tablet/.test(ua)) return 'HP / Tablet';
  return 'Komputer / Laptop';
}

function formatServerDeviceCode(deviceId: string, deviceType?: string): string {
  const clean = String(deviceId || '').trim().toUpperCase();
  if (!clean) return 'DEV-UNKNOWN';
  const prefix = String(deviceType || '').toLowerCase().includes('hp') ? 'HP' : 'PC';
  return `${prefix}-${clean.slice(0, 8)}`;
}

function upsertStudentDeviceLogin(input: {
  studentId?: string;
  studentName: string;
  nisn: string;
  kelas: string;
  token: string;
  deviceId: string;
  deviceType?: string;
  osName?: string;
  browserName?: string;
  screenResolution?: string;
  ipAddress?: string;
  userAgent?: string;
  status?: ServerStudentDeviceLoginRecord['status'];
  violationsCount?: number;
  isDeviceLocked?: boolean;
  lockedAt?: number;
  incrementLoginCount?: boolean;
}): ServerStudentDeviceLoginRecord | null {
  const cleanDeviceId = String(input.deviceId || '').trim().toLowerCase();
  const cleanToken = String(input.token || '').trim().toUpperCase();
  const cleanNisn = String(input.nisn || '-').trim() || '-';
  const cleanName = String(input.studentName || 'Siswa CBT').trim() || 'Siswa CBT';
  const cleanKelas = String(input.kelas || '-').trim() || '-';
  if (!cleanDeviceId) return null;

  const ua = String(input.userAgent || '').trim();
  const resolvedDeviceType = detectServerDeviceType(ua, input.deviceType);
  const resolvedDeviceCode = formatServerDeviceCode(cleanDeviceId, resolvedDeviceType);
  const resolvedOs =
    input.osName && input.osName.trim() ? input.osName.trim() : detectServerOsName(ua);
  const resolvedBrowser =
    input.browserName && input.browserName.trim()
      ? input.browserName.trim()
      : detectServerBrowserName(ua);

  const matchedParticipant = examParticipants.find((ep) => {
    if (cleanNisn !== '-' && ep.nisn.trim().toLowerCase() === cleanNisn.toLowerCase()) return true;
    return ep.name.trim().toLowerCase() === cleanName.toLowerCase();
  });

  const room = cleanToken ? rooms[cleanToken] : undefined;
  const now = Date.now();

  const existing = studentDeviceLogins.find((rec) => {
    const sameDevice = rec.deviceId.toLowerCase() === cleanDeviceId;
    const sameToken = rec.token.toUpperCase() === cleanToken;
    const sameIdentity =
      cleanNisn !== '-'
        ? rec.nisn.trim().toLowerCase() === cleanNisn.toLowerCase()
        : rec.studentName.trim().toLowerCase() === cleanName.toLowerCase();
    return sameDevice && sameToken && sameIdentity;
  });

  if (existing) {
    if (input.studentId) existing.studentId = input.studentId;
    existing.studentName = cleanName;
    if (cleanNisn !== '-') existing.nisn = cleanNisn;
    if (cleanKelas !== '-') existing.kelas = cleanKelas;
    if (matchedParticipant) {
      existing.ruang = matchedParticipant.roomNumber || matchedParticipant.ruang || existing.ruang;
      existing.sesi = matchedParticipant.sesi || existing.sesi;
    }
    if (room?.title) existing.roomTitle = room.title;
    existing.deviceType = resolvedDeviceType;
    existing.deviceCode = resolvedDeviceCode;
    if (resolvedOs && resolvedOs !== 'Tidak Diketahui') existing.osName = resolvedOs;
    if (resolvedBrowser && resolvedBrowser !== 'Browser') existing.browserName = resolvedBrowser;
    if (input.screenResolution) existing.screenResolution = input.screenResolution;
    if (input.ipAddress && input.ipAddress !== '-') existing.ipAddress = input.ipAddress;
    if (ua) existing.userAgent = ua;
    if (input.status) {
      // Never silently downgrade locked/blocked status on passive ping unless explicitly reset
      if (existing.status === 'diblokir' && input.status === 'login') {
        // keep diblokir until reset
      } else {
        existing.status = input.status;
      }
    }
    if (typeof input.violationsCount === 'number') {
      existing.violationsCount = Math.max(existing.violationsCount, input.violationsCount);
    }
    if (input.isDeviceLocked !== undefined) {
      existing.isDeviceLocked = input.isDeviceLocked;
      if (input.isDeviceLocked) {
        existing.lockedAt = input.lockedAt || existing.lockedAt || now;
      } else {
        existing.lockedAt = undefined;
      }
    }
    existing.lastActivityAt = now;
    if (input.incrementLoginCount) {
      existing.loginCount = (existing.loginCount || 1) + 1;
    }
    schedulePersistDeviceLogins(input.incrementLoginCount || input.status === 'selesai' ? 100 : 2000);
    return existing;
  }

  const created: ServerStudentDeviceLoginRecord = {
    id: `dl-${now}-${crypto.randomBytes(3).toString('hex')}`,
    studentId: input.studentId,
    studentName: cleanName,
    nisn: cleanNisn,
    kelas: cleanKelas,
    ruang: matchedParticipant?.roomNumber || matchedParticipant?.ruang || '',
    sesi: matchedParticipant?.sesi || '',
    token: cleanToken || '-',
    roomTitle: room?.title || '',
    deviceId: cleanDeviceId,
    deviceCode: resolvedDeviceCode,
    deviceType: resolvedDeviceType,
    osName: resolvedOs,
    browserName: resolvedBrowser,
    screenResolution: input.screenResolution || '',
    ipAddress: input.ipAddress || '-',
    userAgent: ua || '',
    status: input.status || 'login',
    loginAt: now,
    lastActivityAt: now,
    loginCount: 1,
    violationsCount: input.violationsCount ?? 0,
    isDeviceLocked: Boolean(input.isDeviceLocked),
    lockedAt: input.isDeviceLocked ? input.lockedAt || now : undefined,
  };
  studentDeviceLogins.unshift(created);
  // Keep up to 2000 latest login records cleanly
  if (studentDeviceLogins.length > 2000) {
    studentDeviceLogins = studentDeviceLogins.slice(0, 2000);
  }
  schedulePersistDeviceLogins(100);
  return created;
}

// Auth Context & Cloud Allowlist Synchronization API
app.get('/api/auth/session', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  return res.json({
    success: true,
    session: req.authContext,
    allowlist: {
      primaryAdminEmail: getEffectivePrimaryAdminEmail(),
      allowlistEnabled: persistedAllowlistState.allowlistEnabled,
      count: persistedAllowlistState.accounts.length,
      updatedAt: persistedAllowlistState.updatedAt,
    },
  });
});

app.post(
  '/api/auth/allowlist-sync',
  requireAuth,
  requirePrimaryAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const rateKey = `allowlist-sync:${extractClientIp(req)}`;
    const rate = await checkAndConsumeRateLimit(rateKey, 60, 15 * 60 * 1000);
    if (!rate.allowed) {
      return sendRateLimitRejection(
        res,
        rate,
        `Terlalu banyak permintaan sinkronisasi allowlist. Coba lagi dalam ${rate.retryAfterSec} detik.`
      );
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const incomingPrimary = String(body.primaryAdminEmail || '').trim().toLowerCase();
    const currentEffectivePrimary = getEffectivePrimaryAdminEmail();
    if (incomingPrimary && incomingPrimary !== currentEffectivePrimary) {
      return res.status(403).json({
        success: false,
        message:
          'Perubahan Email Admin Utama ditolak di allowlist-sync. Gunakan alur migrasi terverifikasi (/api/auth/migrate-primary-admin).',
      });
    }

    const allowlistEnabled =
      typeof body.allowlistEnabled === 'boolean'
        ? body.allowlistEnabled
        : persistedAllowlistState.allowlistEnabled;
    const rawAccounts = Array.isArray(body.accounts) ? body.accounts : [];

    const normalizedAccounts: ServerAllowlistAccountEntry[] = [];
    const seenEmails = new Set<string>();
    const prevByEmail = new Map(
      persistedAllowlistState.accounts.map((a) => [a.email.toLowerCase(), a])
    );

    for (const raw of rawAccounts) {
      if (!raw || typeof raw !== 'object') continue;
      const email = String(raw.email || '').trim().toLowerCase();
      if (!email || !email.includes('@') || seenEmails.has(email)) continue;
      seenEmails.add(email);
      const prev = prevByEmail.get(email);
      const nextRole = normalizeLegacyOrValidRole(raw.role, email, currentEffectivePrimary);
      const nextActive = raw.isActive !== false;
      const bumpedVersion =
        prev && (prev.isActive !== nextActive || prev.role !== nextRole)
          ? prev.tokenVersion + 1
          : prev?.tokenVersion ?? 1;

      normalizedAccounts.push({
        id: String(raw.id || prev?.id || email.replace(/[^a-z0-9_-]/g, '_')),
        email,
        displayName: String(raw.displayName || prev?.displayName || email.split('@')[0] || 'Guru').trim(),
        role: nextRole,
        isActive: nextActive,
        tokenVersion: bumpedVersion,
        updatedAt: new Date().toISOString(),
        localOnlyPendingCloudSync: false,
      });
    }

    // Pertahankan akun guru/pengawas aktif yang dibuat lokal oleh Admin di server namun belum sempat disinkronkan ke Firestore allowedAccounts
    for (const prev of persistedAllowlistState.accounts) {
      const prevEmail = prev.email.toLowerCase();
      if (seenEmails.has(prevEmail) || isPrimaryAdminEmail(prevEmail)) continue;
      if (!prev.localOnlyPendingCloudSync || !prev.isActive) continue;
      const localTeacher = registeredTeachers.find(
        (t) => t.email.toLowerCase() === prevEmail
      );
      if (localTeacher && localTeacher.isActive && localTeacher.status !== 'Nonaktif') {
        seenEmails.add(prevEmail);
        normalizedAccounts.push({
          ...prev,
          displayName: localTeacher.name || prev.displayName,
          role: localTeacher.role,
          isActive: true,
        });
      }
    }

    persistedAllowlistState = {
      primaryAdminEmail: currentEffectivePrimary,
      allowlistEnabled,
      accounts: normalizedAccounts,
      updatedAt: new Date().toISOString(),
      ...(persistedAllowlistState.primaryMigratedAt
        ? { primaryMigratedAt: persistedAllowlistState.primaryMigratedAt }
        : {}),
    };
    persistAllowlistNow();

    // Sinkronkan status/peran & naikkan tokenVersion akun lokal saat status/peran allowlist berubah
    let teachersChanged = false;
    const allowByEmail = new Map(normalizedAccounts.map((a) => [a.email, a]));
    for (const teacher of registeredTeachers) {
      const lowerEmail = teacher.email.toLowerCase();
      if (isPrimaryAdminEmail(lowerEmail)) continue;
      const allowEntry = allowByEmail.get(lowerEmail);
      const prevAllow = prevByEmail.get(lowerEmail);
      if (allowEntry) {
        if (!allowEntry.isActive && (teacher.isActive || teacher.status === 'Aktif')) {
          teacher.isActive = false;
          teacher.status = 'Nonaktif';
          teacher.disabledAt = new Date().toISOString();
          teacher.tokenVersion = (teacher.tokenVersion ?? 1) + 1;
          teachersChanged = true;
        } else if (
          allowEntry.isActive &&
          prevAllow &&
          !prevAllow.isActive &&
          (!teacher.isActive || teacher.status === 'Nonaktif')
        ) {
          teacher.isActive = true;
          teacher.status = 'Aktif';
          teacher.disabledAt = undefined;
          teacher.tokenVersion = (teacher.tokenVersion ?? 1) + 1;
          teachersChanged = true;
        }
        if (allowEntry.role !== teacher.role) {
          teacher.role = allowEntry.role;
          teacher.tokenVersion = (teacher.tokenVersion ?? 1) + 1;
          teachersChanged = true;
        }
      }
    }
    if (teachersChanged) {
      persistTeachersNow();
    }

    appendSecurityAuditLog({
      event: 'allowlist_sync',
      outcome: 'success',
      actorEmail: req.authContext?.email,
      actorRole: req.authContext?.canonicalRole,
      actorId: req.authContext?.subjectId,
      ip: extractClientIp(req),
      statusCode: 200,
      details: {
        allowlistEnabled: persistedAllowlistState.allowlistEnabled,
        accountCount: persistedAllowlistState.accounts.length,
      },
    });

    return res.json({
      success: true,
      primaryAdminEmail: persistedAllowlistState.primaryAdminEmail,
      allowlistEnabled: persistedAllowlistState.allowlistEnabled,
      count: persistedAllowlistState.accounts.length,
    });
  }
);

// API 0a: Cek daftar model Gemini v1beta yang tersedia & model terpilih
app.get(
  '/api/gemini/models',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  async (_req: Request, res: Response) => {
    try {
      const models = await getAvailableModels();
      const selection = await selectWorkingModel();
      return res.json({
        success: true,
        apiVersion: 'v1beta',
        selectedModel: selection.selectedModel,
        preferredPrimaryAvailable: selection.preferredPrimaryAvailable,
        models: selection.availableModels.map((m) => ({
          name: m.baseName,
          displayName: m.displayName,
          supportsGenerateContent: m.supportsGenerateContent,
        })),
        totalListed: models.length,
      });
    } catch (err: any) {
      const status = err instanceof GeminiApiError ? err.status : 500;
      const msg =
        err instanceof GeminiApiError
          ? err.friendlyMessage
          : 'Gagal mengambil daftar model Gemini API.';
      return res.status(status === 403 ? 500 : status).json({
        success: false,
        status,
        message: redactGeminiSecrets(msg, getServerGeminiApiKey()),
      });
    }
  }
);

// API 0b: Uji Koneksi Gemini API (ListModels v1beta + verifikasi generateContent)
app.post(
  '/api/gemini/test-connection',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  async (_req: Request, res: Response) => {
    const result = await testGeminiConnection();
    return res.json({
      success: result.connected,
      ...result,
    });
  }
);

// API 1: Generate Soal Cerdas via Gemini API v1beta dengan Deteksi Model Otomatis & Fallback
app.post(
  '/api/generate-questions',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  async (req: Request, res: Response) => {
  const apiKey = getServerGeminiApiKey();

  if (!apiKey) {
    return res.status(500).json({
      success: false,
      message:
        'Kunci Gemini API (GEMINI_API_KEY) belum dikonfigurasi pada server. Silakan periksa panel Settings > Secrets.',
    });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const topic = String(body.topic ?? 'Sistem Tata Surya & Gerak Bumi').trim().slice(0, 500) || 'Sistem Tata Surya & Gerak Bumi';
  const subjectRaw = String(body.subject ?? '').trim().slice(0, 120);
  const grade = String(body.grade ?? 'SMP Kelas 7').trim().slice(0, 120) || 'SMP Kelas 7';
  const questionType = String(body.questionType ?? 'pilihan_ganda').trim().slice(0, 40) || 'pilihan_ganda';
  const totalQuestions = body.totalQuestions ?? 5;
  const cognitiveKey = String(body.cognitiveLevel ?? '').trim().toLowerCase();
  const difficulty = String(
    body.difficulty ??
      (cognitiveKey === 'lots'
        ? 'LOTS (C1-C2: Mengingat & Memahami)'
        : cognitiveKey === 'mots'
          ? 'MOTS (C3: Mengaplikasikan)'
          : cognitiveKey === 'campuran'
            ? 'Campuran (C1-C6: Seimbang dari LOTS hingga HOTS)'
            : 'HOTS (C4-C6: Menganalisis, Mengevaluasi, & Mencipta)')
  )
    .trim()
    .slice(0, 160);
  const learningIndicator = String(body.learningIndicator ?? body.notes ?? '').trim().slice(0, 1000);
  const rawReferenceMaterial = String(body.referenceMaterial ?? '').trim().slice(0, 120000);

  // Ekstraksi bagian paling relevan (~6.000 token ≈ 24.000 karakter) di server sebelum dikirim ke AI
  const extractRelevantReferenceExcerpt = (
    rawText: string,
    topicHint: string,
    indicatorHint: string
  ): string => {
    const clean = rawText.replace(/\r\n/g, '\n').trim();
    const MAX_CHARS = 24000;
    if (!clean || clean.length <= MAX_CHARS) return clean;

    const keywords = Array.from(
      new Set(
        `${topicHint} ${indicatorHint}`
          .toLowerCase()
          .split(/[^a-z0-9\u00C0-\u024F]+/i)
          .filter((w) => w.length >= 3)
      )
    );
    const chunks = clean
      .split(/\n{2,}/)
      .map((c) => c.trim())
      .filter(Boolean);
    if (chunks.length <= 1) return clean.slice(0, MAX_CHARS);

    const scored = chunks.map((chunk, idx) => {
      const lower = chunk.toLowerCase();
      let score = idx === 0 ? 1 : 0; // sedikit prioritas untuk pembuka
      for (const kw of keywords) {
        if (lower.includes(kw)) score += 3;
      }
      return { idx, chunk, score };
    });
    scored.sort((a, b) => b.score - a.score || a.idx - b.idx);

    const picked: Array<{ idx: number; chunk: string }> = [];
    let usedChars = 0;
    for (const item of scored) {
      if (usedChars + item.chunk.length + 2 > MAX_CHARS) {
        if (picked.length === 0) {
          picked.push({ idx: item.idx, chunk: item.chunk.slice(0, MAX_CHARS) });
        }
        continue;
      }
      picked.push({ idx: item.idx, chunk: item.chunk });
      usedChars += item.chunk.length + 2;
      if (usedChars >= MAX_CHARS - 200) break;
    }
    picked.sort((a, b) => a.idx - b.idx);
    return picked.map((p) => p.chunk).join('\n\n');
  };

  const referenceMaterial = extractRelevantReferenceExcerpt(
    rawReferenceMaterial,
    topic,
    learningIndicator
  );

  type CompositionKind = 'pg' | 'pg_kombinasi' | 'pg_centang' | 'benar_salah' | 'uraian';
  interface CompositionEntry {
    kind: CompositionKind;
    count: number;
    weight: number;
  }

  const rawComposition = Array.isArray(body.composition) ? body.composition : [];
  const parsedComposition: CompositionEntry[] = [];
  for (const item of rawComposition) {
    if (!item || typeof item !== 'object') continue;
    const rawKind = String((item as any).kind || (item as any).id || '').trim().toLowerCase();
    const count = Math.min(Math.max(parseInt(String((item as any).count ?? 0), 10) || 0, 0), 50);
    const weight = Math.min(Math.max(Number((item as any).weight ?? 1) || 1, 1), 20);
    if (count <= 0) continue;
    if (
      rawKind === 'pg' ||
      rawKind === 'pg_kombinasi' ||
      rawKind === 'pg_centang' ||
      rawKind === 'benar_salah' ||
      rawKind === 'uraian'
    ) {
      parsedComposition.push({ kind: rawKind, count, weight });
    }
  }

  const totalFromComp = parsedComposition.reduce((sum, c) => sum + c.count, 0);
  const requestedCount =
    parsedComposition.length > 0
      ? Math.min(Math.max(totalFromComp, 1), 50)
      : Math.min(Math.max(parseInt(String(totalQuestions || 5), 10) || 5, 1), 50);

  // Susun slot urutan jenis & bobot tiap nomor soal untuk normalisasi poin total = 100
  const plannedSlots: Array<{ kind: CompositionKind; targetType: string; weight: number }> = [];
  if (parsedComposition.length > 0) {
    let remainingBudget = 50;
    for (const c of parsedComposition) {
      const take = Math.min(c.count, remainingBudget);
      remainingBudget -= take;
      const targetType =
        c.kind === 'pg_centang'
          ? 'pgk_mcma'
          : c.kind === 'benar_salah'
            ? 'pgk_kategori'
            : c.kind === 'uraian'
              ? 'uraian'
              : 'pilihan_ganda';
      for (let k = 0; k < take; k++) {
        plannedSlots.push({ kind: c.kind, targetType, weight: c.weight });
      }
    }
  }

  let formatInstruction = '';
  let formatLabel = String(questionType || 'pilihan_ganda');

  if (parsedComposition.length > 0) {
    const labelMap: Record<CompositionKind, string> = {
      pg: 'Pilihan ganda (A-E, 1 jawaban benar)',
      pg_kombinasi: 'PG kompleks kombinasi (4 pernyataan bernomor (1)-(4), opsi A-E memilih kombinasi yang benar)',
      pg_centang: 'PG kompleks centang / Kotak Centang (jawaban benar lebih dari satu, 4-5 opsi A-E)',
      benar_salah: 'Benar / Salah (pernyataan dinilai Benar atau Salah)',
      uraian: 'Uraian / esai (jawaban tertulis beserta pedoman penskoran)',
    };
    formatLabel = parsedComposition.map((c) => `${c.count} ${labelMap[c.kind]}`).join(' + ');

    let cursor = 1;
    const sectionRules: string[] = [];
    for (const c of parsedComposition) {
      const startNo = cursor;
      const endNo = Math.min(requestedCount, cursor + c.count - 1);
      if (startNo > requestedCount) break;
      cursor = endNo + 1;
      const rangeLabel = startNo === endNo ? `Soal nomor ${startNo}` : `Soal nomor ${startNo} s.d. ${endNo}`;

      if (c.kind === 'pg') {
        sectionRules.push(
          `- ${rangeLabel} (${c.count} soal) WAJIB bertipe "pilihan_ganda": sediakan 4-5 opsi (A-D/E) dengan tepat 1 kunci jawaban benar (contoh: "B").`
        );
      } else if (c.kind === 'pg_kombinasi') {
        sectionRules.push(
          `- ${rangeLabel} (${c.count} soal) WAJIB berformat PG Kompleks (Kombinasi) dengan field "type": "pilihan_ganda": pada field "question", tuliskan pengantar lalu 4 pernyataan bernomor (1), (2), (3), dan (4) secara jelas diikuti pertanyaan kombinasi; pada field "options" sediakan 4-5 opsi kombinasi (misal A: "(1), (2), dan (3)", B: "(1) dan (3)", C: "(2) dan (4)", D: "(4) saja", E: "(1), (2), (3), dan (4) benar"), dengan tepat 1 kunci jawaban benar pada "correctAnswer" (misal "B").`
        );
      } else if (c.kind === 'pg_centang') {
        sectionRules.push(
          `- ${rangeLabel} (${c.count} soal) WAJIB bertipe "pgk_mcma" (PG Kompleks Centang / banyak jawaban benar): sediakan 4-5 opsi (A-D/E) dengan 2-3 jawaban benar; field "correctAnswer" dipisah koma, contoh: "A, C, D".`
        );
      } else if (c.kind === 'benar_salah') {
        sectionRules.push(
          `- ${rangeLabel} (${c.count} soal) WAJIB bertipe "pgk_kategori" (Benar / Salah): field "categoryLabels" WAJIB tepat ["Benar", "Salah"], field "statements" WAJIB berisi 3-4 pernyataan [{ "text": "...", "correctCategory": "Benar" | "Salah" }] yang bervariasi, kosongkan "options": [], dan isi "correctAnswer" dengan ringkasan seperti "1: Benar, 2: Salah, 3: Benar".`
        );
      } else if (c.kind === 'uraian') {
        sectionRules.push(
          `- ${rangeLabel} (${c.count} soal) WAJIB bertipe "uraian": pertanyaan penalaran tertulis esai, kosongkan "options": [], dan isi "correctAnswer" dengan jawaban kunci ringkas + "explanation" berisi pedoman/rubrik penilaian.`
        );
      }
    }
    formatInstruction = `Buatlah TEPAT ${requestedCount} butir soal mengikuti urutan komposisi berikut tanpa menyimpang:\n${sectionRules.join('\n')}`;
  } else if (questionType === 'pgk_mcma') {
    formatLabel = 'PGK MCMA (Pilihan Ganda Kompleks - Banyak Jawaban Benar)';
    formatInstruction = `Setiap butir soal WAJIB bertipe "pgk_mcma" (Pilihan Ganda Kompleks / Multiple Choice Multiple Answers):
   - Sediakan 4 atau 5 opsi (A, B, C, D, atau E) dengan LEBIH DARI 1 jawaban yang benar (wajib minimal 2 hingga 3 jawaban benar).
   - Field "type" wajib bernilai "pgk_mcma".
   - Field "correctAnswer" wajib berisi huruf kunci jawaban benar dipisahkan koma dan spasi, contoh: "A, C" atau "A, C, D".`;
  } else if (questionType === 'pgk_kategori') {
    formatLabel = 'PGK Kategori (Pilihan Ganda Kompleks Kategori / Tabel Pernyataan)';
    formatInstruction = `Setiap butir soal WAJIB bertipe "pgk_kategori" (Pilihan Ganda Kompleks Kategori standar AKM):
   - Field "type" wajib bernilai "pgk_kategori".
   - Field "categoryLabels" wajib berisi tepat 2 label kolom kategori yang konsisten, misalnya ["Benar", "Salah"] atau ["Sesuai", "Tidak Sesuai"].
   - Field "statements" wajib berisi 3 sampai 4 pernyataan terstruktur [{ "text": "...", "correctCategory": "..." }], di mana nilai "correctCategory" HARUS persis sama dengan salah satu label di "categoryLabels" (dan kombinasinya bervariasi, jangan semuanya sama).
   - Field "options" boleh dikosongkan ([]).
   - Field "correctAnswer" wajib berisi ringkasan kunci, contoh: "1: Benar, 2: Salah, 3: Benar".`;
  } else if (questionType === 'pg_pgk_mcma_kategori') {
    const pgCount = requestedCount <= 2 ? 1 : Math.max(1, Math.round(requestedCount * 0.4));
    const mcmaCount = requestedCount <= 2 ? Math.max(0, requestedCount - pgCount) : Math.max(1, Math.round(requestedCount * 0.3));
    const katCount = Math.max(0, requestedCount - pgCount - mcmaCount);
    formatLabel = 'Campuran AKM: PG + PGK MCMA + PGK Kategori';
    formatInstruction = `Buatlah KOMBINASI PROPORSIONAL dari 3 bentuk soal asesmen standar AKM / Kurikulum Merdeka (total tepat ${requestedCount} soal):
   - Sekitar ${pgCount} soal bertipe "pilihan_ganda" (PG biasa: 4-5 opsi A-D/E dengan tepat 1 kunci jawaban benar, misal correctAnswer: "B").
   - Sekitar ${mcmaCount} soal bertipe "pgk_mcma" (PGK MCMA / Banyak Jawaban Benar: 4-5 opsi A-D/E dengan 2-3 jawaban benar; field correctAnswer dipisah koma misal "A, C, D").
   - Sekitar ${katCount} soal bertipe "pgk_kategori" (PGK Kategori: sediakan "categoryLabels" berisi tepat 2 label seperti ["Benar", "Salah"] atau ["Sesuai", "Tidak Sesuai"], serta "statements" berisi 3-4 objek { "text", "correctCategory" } yang sesuai label, dan "correctAnswer" ringkasan misal "1: Benar, 2: Salah, 3: Benar"; kosongkan "options": []).
   - Pastikan KETIGA tipe ("pilihan_ganda", "pgk_mcma", "pgk_kategori") hadir lengkap jika jumlah soal >= 3.`;
  } else if (questionType === 'campuran') {
    formatLabel = 'Campuran (PG + Isian + Uraian)';
    formatInstruction = `Buatlah kombinasi soal bertipe "pilihan_ganda", "isian", dan "uraian" secara berimbang.`;
  } else if (questionType === 'isian') {
    formatLabel = 'Isian Singkat';
    formatInstruction = `Setiap soal WAJIB bertipe "isian" dengan jawaban singkat yang pasti dan terukur (kosongkan "options": []).`;
  } else if (questionType === 'uraian') {
    formatLabel = 'Uraian / Essay';
    formatInstruction = `Setiap soal WAJIB bertipe "uraian" yang menuntut penalaran tertulis lengkap beserta pedoman kunci jawabannya (kosongkan "options": []).`;
  } else {
    formatLabel = 'Pilihan Ganda (PG)';
    formatInstruction = `Setiap soal WAJIB bertipe "pilihan_ganda" dengan 4 atau 5 opsi (A, B, C, D atau E) dan tepat 1 kunci jawaban benar (contoh: "A").`;
  }

  const prompt = `Anda adalah pakar penyusun soal evaluasi pendidikan Indonesia (asesmen kurikulum nasional / Kurikulum Merdeka & AKM).
Tugas Anda: Buatlah TEPAT ${requestedCount} butir soal dengan komposisi ${formatLabel} untuk:
- Topik / Materi: ${topic}
- Jenjang & Kelas: ${grade}
${subjectRaw ? `- Mata Pelajaran: ${subjectRaw}\n` : ''}- Tingkat Kognitif (Taksonomi Bloom): ${difficulty}
${learningIndicator ? `- Indikator Pembelajaran Spesifik: ${learningIndicator}` : '- Catatan: Sesuai Capaian Pembelajaran Kurikulum Merdeka yang relevan dengan jenjang.'}
${referenceMaterial ? `- Materi Referensi Bahan Ajar Guru (bagian relevan):\n"""\n${referenceMaterial}\n"""\n(WAJIB menyusun soal yang mengacu langsung pada materi referensi di atas)` : ''}

Ketentuan Format Butir Soal:
${formatInstruction}

Ketentuan Umum:
1. Array "questions" WAJIB berisi tepat ${requestedCount} item soal lengkap (TIDAK BOLEH kosong).
2. Field "subject" pada root JSON isi dengan nama mata pelajaran yang paling tepat untuk topik "${topic}".
3. Setiap butir soal WAJIB memiliki:
   - Stimulus bacaan/kasus yang jelas dan kontekstual (jika relevan)
   - Pertanyaan utama yang lugas dan bebas ambigu
   - Opsi jawaban (untuk pilihan_ganda / pgk_mcma) atau categoryLabels + statements (untuk pgk_kategori)
   - Kunci Jawaban yang akurat
   - Pembahasan mendalam (konseptual, sistematis, dan mudah dipahami siswa)
   - Indikator Kompetensi / Level Kognitif (misal: C2, C3, C4, C5, atau C6 sesuai tingkat kognitif diminta)
   - Bobot Poin nilai integer

Berikan format JSON terstruktur sesuai schema.`;

  const baseSchemaConfig = {
    systemInstruction:
      'Anda adalah asisten AI resmi Soalpintar.ai yang ahli dalam kurikulum pendidikan Indonesia dan asesmen AKM (PG, PGK MCMA, PGK Kategori, Isian, Uraian). Hasilkan output murni JSON tanpa markdown tambahan dan pastikan array questions selalu terisi lengkap sesuai jumlah dan bentuk soal yang diminta.',
    responseMimeType: 'application/json',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: 'Judul Paket Soal Ujian' },
        subject: { type: Type.STRING },
        grade: { type: Type.STRING },
        topic: { type: Type.STRING },
        questions: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              number: { type: Type.INTEGER },
              type: {
                type: Type.STRING,
                description: 'pilihan_ganda | pgk_mcma | pgk_kategori | isian | uraian',
              },
              stimulus: { type: Type.STRING, description: 'Teks stimulus, bacaan, atau pengantar soal' },
              question: { type: Type.STRING, description: 'Pertanyaan utama' },
              options: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    key: { type: Type.STRING, description: 'A, B, C, D, atau E' },
                    text: { type: Type.STRING },
                  },
                  required: ['key', 'text'],
                },
              },
              categoryLabels: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'Khusus pgk_kategori: tepat 2 label kolom kategori, misal ["Benar", "Salah"] atau ["Sesuai", "Tidak Sesuai"]',
              },
              statements: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    text: { type: Type.STRING, description: 'Teks pernyataan yang dinilai' },
                    correctCategory: { type: Type.STRING, description: 'Harus persis salah satu dari categoryLabels' },
                  },
                  required: ['text', 'correctCategory'],
                },
                description: 'Khusus pgk_kategori: daftar 3-4 pernyataan beserta kategori benarnya',
              },
              correctAnswer: {
                type: Type.STRING,
                description: 'Kunci jawaban (PG: "B"; PGK MCMA: "A, C, D"; PGK Kategori: "1: Benar, 2: Salah, 3: Benar")',
              },
              explanation: { type: Type.STRING, description: 'Penjelasan dan pembahasan mendalam' },
              cognitiveLevel: { type: Type.STRING, description: 'C1/C2/C3/C4/C5/C6 atau HOTS' },
              points: { type: Type.INTEGER },
            },
            required: ['number', 'type', 'question', 'correctAnswer', 'explanation', 'cognitiveLevel', 'points'],
          },
        },
      },
      required: ['title', 'subject', 'grade', 'topic', 'questions'],
    },
  };

  const isLargeBatch = requestedCount > 6;
  const attemptTimeoutMs = requestedCount > 20 ? 55000 : isLargeBatch ? 40000 : 28000;

  const parseAiQuestionsJson = (raw: string): any => {
    let cleaned = raw.trim();
    if (cleaned.startsWith('```')) {
      cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    }
    try {
      return JSON.parse(cleaned);
    } catch {
      const firstBrace = cleaned.indexOf('{');
      const lastBrace = cleaned.lastIndexOf('}');
      if (firstBrace !== -1 && lastBrace > firstBrace) {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
      }
      throw new Error('Format JSON dari model AI tidak valid.');
    }
  };

  const normalizeGeneratedQuestions = (parsed: any) => {
    const mapped = parsed.questions.map((rawQ: any, idx: number) => {
      const slot = plannedSlots[idx];
      const rawType = String(rawQ?.type || '').trim().toLowerCase();
      let normType: string = 'pilihan_ganda';
      if (rawType.includes('mcma')) normType = 'pgk_mcma';
      else if (rawType.includes('kategori')) normType = 'pgk_kategori';
      else if (rawType === 'isian') normType = 'isian';
      else if (rawType === 'uraian') normType = 'uraian';
      else if (rawType === 'pilihan_ganda') normType = 'pilihan_ganda';
      else if (slot?.targetType) {
        normType = slot.targetType;
      } else if (
        questionType === 'pgk_mcma' ||
        questionType === 'pgk_kategori' ||
        questionType === 'isian' ||
        questionType === 'uraian'
      ) {
        normType = questionType;
      }

      const options = Array.isArray(rawQ?.options)
        ? rawQ.options.map((o: any, oIdx: number) => ({
            key: String(o?.key || String.fromCharCode(65 + oIdx)).trim().toUpperCase(),
            text: String(o?.text || '').trim(),
          }))
        : [];

      let categoryLabels = Array.isArray(rawQ?.categoryLabels)
        ? rawQ.categoryLabels.map((l: any) => String(l || '').trim()).filter(Boolean).slice(0, 2)
        : [];
      let statements = Array.isArray(rawQ?.statements)
        ? rawQ.statements
            .map((s: any) => ({
              text: String(s?.text || '').trim(),
              correctCategory: String(s?.correctCategory || '').trim(),
            }))
            .filter((s: any) => s.text)
        : [];

      let correctAnswer = String(rawQ?.correctAnswer || '').trim();

      if (normType === 'pgk_kategori') {
        if (categoryLabels.length < 2) {
          const inferred = Array.from(
            new Set(statements.map((s: any) => s.correctCategory).filter(Boolean))
          );
          categoryLabels = inferred.length >= 2 ? inferred.slice(0, 2) : ['Benar', 'Salah'];
        }
        statements = statements.map((s: any, sIdx: number) => {
          const matched = categoryLabels.find(
            (lbl: string) => lbl.toLowerCase() === s.correctCategory.toLowerCase()
          );
          return {
            text: s.text,
            correctCategory: matched || categoryLabels[sIdx % 2],
          };
        });
        if (!correctAnswer && statements.length > 0) {
          correctAnswer = statements
            .map((s: any, sIdx: number) => `${sIdx + 1}: ${s.correctCategory}`)
            .join(', ');
        }
      } else if (normType === 'pgk_mcma') {
        const keys = correctAnswer
          .split(/[,;/&\s]+/)
          .map((k: string) => k.trim().toUpperCase().replace(/[^A-E]/g, ''))
          .filter((k: string) => /^[A-E]$/.test(k));
        const uniqueKeys = Array.from(new Set(keys)).sort();
        if (uniqueKeys.length > 0) {
          correctAnswer = uniqueKeys.join(', ');
        }
      }

      return {
        number: idx + 1,
        type: normType,
        stimulus: String(rawQ?.stimulus || ''),
        question: String(rawQ?.question || ''),
        options:
          normType === 'pgk_kategori' || normType === 'isian' || normType === 'uraian'
            ? []
            : options,
        ...(normType === 'pgk_kategori' ? { categoryLabels, statements } : {}),
        correctAnswer,
        explanation: String(rawQ?.explanation || ''),
        cognitiveLevel: String(rawQ?.cognitiveLevel || 'C3'),
        points: Number(rawQ?.points) > 0 ? Number(rawQ.points) : 10,
      };
    });

    if (plannedSlots.length > 0 && mapped.length > 0) {
      const weights = mapped.map((q: any, idx: number) => {
        if (plannedSlots[idx]) return plannedSlots[idx].weight;
        return q.type === 'pgk_mcma' || q.type === 'uraian' ? 2 : 1;
      });
      const totalWeight = weights.reduce((s: number, w: number) => s + w, 0) || mapped.length;
      const rawPoints = weights.map((w: number) => (w / totalWeight) * 100);
      const floored = rawPoints.map((p: number) => Math.max(1, Math.floor(p)));
      let diff = 100 - floored.reduce((s: number, p: number) => s + p, 0);
      const remainders = rawPoints
        .map((p: number, idx: number) => ({ idx, frac: p - floored[idx] }))
        .sort((a: { idx: number; frac: number }, b: { idx: number; frac: number }) => b.frac - a.frac);
      for (let r = 0; r < remainders.length && diff > 0; r++) {
        floored[remainders[r].idx] += 1;
        diff -= 1;
      }
      for (let r = 0; r < mapped.length && diff < 0; r++) {
        if (floored[r] > 1) {
          floored[r] -= 1;
          diff += 1;
        }
      }
      mapped.forEach((q: any, idx: number) => {
        q.points = floored[idx];
      });
    }

    parsed.questions = mapped;
    return parsed;
  };

  const jsonPromptInstruction = `${prompt}\n\nWAJIB keluarkan JSON murni yang valid (tanpa markdown) dengan struktur root:\n{\n  "title": string,\n  "subject": string,\n  "grade": string,\n  "topic": string,\n  "questions": [\n    {\n      "number": number,\n      "type": "pilihan_ganda" | "pgk_mcma" | "pgk_kategori" | "isian" | "uraian",\n      "stimulus": string,\n      "question": string,\n      "options": [{ "key": "A", "text": "..." }],\n      "categoryLabels": ["Benar", "Salah"],\n      "statements": [{ "text": "...", "correctCategory": "Benar" }],\n      "correctAnswer": string,\n      "explanation": string,\n      "cognitiveLevel": string,\n      "points": number\n    }\n  ]\n}`;

  const abortController = new AbortController();
  const onResClose = () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  };
  res.on('close', onResClose);

  try {
    const result = await generateGeminiContent<any>({
      prompt,
      jsonPromptInstruction,
      systemInstruction: baseSchemaConfig.systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: baseSchemaConfig.responseSchema,
      timeoutMs: attemptTimeoutMs,
      maxRetriesPerModel: 2,
      abortSignal: abortController.signal,
      parseResult: (rawText) => {
        const parsed = parseAiQuestionsJson(rawText);
        if (!parsed || !Array.isArray(parsed.questions) || parsed.questions.length === 0) {
          throw new Error('Model tidak menghasilkan daftar butir soal (questions kosong).');
        }
        return normalizeGeneratedQuestions(parsed);
      },
    });

    console.log(
      `[Gemini v1beta Success] Generated ${result.parsed.questions.length} questions via '${result.modelUsed}' (attempt ${result.attempt}) in ${result.elapsedMs}ms.`
    );
    return res.json({
      success: true,
      data: result.parsed,
      usedModel: result.modelUsed,
      attempt: result.attempt,
      elapsedMs: result.elapsedMs,
      apiVersion: 'v1beta',
    });
  } catch (err: any) {
    if (abortController.signal.aborted || res.writableEnded) {
      return;
    }

    const code = err instanceof GeminiApiError ? err.status : 503;
    const friendlyMessage =
      err instanceof GeminiApiError
        ? err.friendlyMessage
        : 'Layanan AI Gemini sedang sibuk atau mengalami gangguan sementara. Silakan coba kembali.';
    const safeDetail = redactGeminiSecrets(String(err?.message || ''), apiKey).slice(0, 220);

    // Hindari status 403/502/503/504 agar reverse-proxy tidak menimpa payload JSON error dengan HTML
    const safeHttpStatus =
      code === 400 || code === 401 || code === 404 || code === 429 ? code : 500;

    return res.status(safeHttpStatus).json({
      success: false,
      message: friendlyMessage,
      code,
      detail: safeDetail,
    });
  } finally {
    res.off('close', onResClose);
  }
});

// API 2: Export Google Apps Script (GAS) Generator
app.post(
  '/api/generate-gas-script',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  (req: Request, res: Response) => {
  try {
    const { title, questions } = req.body;
    const formTitle = title || 'Kuis Soalpintar.ai';

    const gasCode = `/**
 * Google Apps Script - Otomatisasi Pembuatan Google Form Kuis
 * Dihasilkan oleh Soalpintar.ai (v2-soalpintar.ai)
 *
 * CARA MENGGUNAKAN:
 * 1. Buka script.google.com di browser Anda.
 * 2. Buat "Project Baru" (New Project).
 * 3. Hapus kode bawaan, lalu Tempel (Paste) seluruh kode di bawah ini.
 * 4. Klik tombol "Simpan" (Ctrl+S) lalu klik tombol "Jalankan" (Run).
 * 5. Berikan izin otorisasi Google Drive / Forms saat diminta pertama kali.
 * 6. Formulir kuis otomatis tersimpan di Google Drive Anda beserta kunci jawabannya!
 */

function buatKuisOtomatisSoalpintar() {
  // 1. Buat Google Form baru
  var form = FormApp.create(${JSON.stringify(formTitle + ' [Soalpintar.ai]')});
  form.setDescription("Asesmen ini disinkronkan dengan Portal Ujian Aman Anti-Curang Soalpintar.ai.\\nHarap kerjakan dengan teliti dan jujur.");
  form.setIsQuiz(true);
  form.setCollectEmail(true);
  form.setRequireLogin(false); // Bisa diubah true jika wajib akun belajar.id

  // 2. Tambahkan Data Identitas Siswa
  form.addTextItem().setTitle("Nama Lengkap Siswa").setRequired(true);
  form.addTextItem().setTitle("Nomor Induk Siswa / NISN").setRequired(true);
  form.addTextItem().setTitle("Kelas / Rombel").setRequired(true);
  form.addTextItem().setTitle("Token Akses Ujian (Misal: ZJT0P4M)").setRequired(true);

  // 3. Tambahkan Section Lembar Soal
  form.addPageBreakItem().setTitle("Lembar Pengerjaan Soal Asesmen");

  var qList = ${JSON.stringify(questions || [])};

  for (var i = 0; i < qList.length; i++) {
    var q = qList[i];
    var fullPrompt = "";
    if (q.stimulus && q.stimulus.trim() !== "") {
      fullPrompt += q.stimulus + "\\n\\n";
    }
    fullPrompt += q.question;

    if (q.type === 'pilihan_ganda' && q.options && q.options.length > 0) {
      var mcItem = form.addMultipleChoiceItem();
      mcItem.setTitle(fullPrompt).setPoints(q.points || 10).setRequired(true);

      var choices = [];
      var feedback = FormApp.createFeedback()
        .setText("Pembahasan: " + (q.explanation || "Kunci jawaban: " + q.correctAnswer))
        .build();

      var ansNorm = String(q.correctAnswer || "").trim().toUpperCase();
      for (var j = 0; j < q.options.length; j++) {
        var opt = q.options[j];
        var keyNorm = String(opt.key || "").trim().toUpperCase();
        var textNorm = String(opt.text || "").trim().toUpperCase();
        var isCorrect = (ansNorm !== "" && (keyNorm === ansNorm || textNorm === ansNorm || ansNorm.indexOf(keyNorm + ".") === 0));
        choices.push(mcItem.createChoice(opt.key + ". " + opt.text, isCorrect));
      }
      mcItem.setChoices(choices);
      mcItem.setFeedbackForCorrect(feedback);
      mcItem.setFeedbackForIncorrect(feedback);
    } else if (q.type === 'pgk_mcma' && q.options && q.options.length > 0) {
      var cbItem = form.addCheckboxItem();
      cbItem.setTitle("[PGK MCMA - Pilih lebih dari satu] " + fullPrompt).setPoints(q.points || 10).setRequired(true);

      var cbChoices = [];
      var cbFeedback = FormApp.createFeedback()
        .setText("Kunci Jawaban: " + q.correctAnswer + "\\nPembahasan: " + (q.explanation || "-"))
        .build();

      var rawKeys = String(q.correctAnswer || "").toUpperCase().split(/[^A-E]+/).filter(Boolean);
      for (var k = 0; k < q.options.length; k++) {
        var cOpt = q.options[k];
        var cKeyNorm = String(cOpt.key || "").trim().toUpperCase();
        var cIsCorrect = rawKeys.indexOf(cKeyNorm) !== -1;
        cbChoices.push(cbItem.createChoice(cOpt.key + ". " + cOpt.text, cIsCorrect));
      }
      cbItem.setChoices(cbChoices);
      cbItem.setFeedbackForCorrect(cbFeedback);
      cbItem.setFeedbackForIncorrect(cbFeedback);
    } else if (q.type === 'pgk_kategori' && q.statements && q.statements.length > 0) {
      var gridItem = form.addGridItem();
      gridItem.setTitle("[PGK Kategori] " + fullPrompt).setRequired(true);
      var rows = [];
      for (var r = 0; r < q.statements.length; r++) {
        rows.push((r + 1) + ". " + q.statements[r].text);
      }
      var cols = (q.categoryLabels && q.categoryLabels.length >= 2) ? q.categoryLabels.slice(0, 2) : ["Benar", "Salah"];
      gridItem.setRows(rows).setColumns(cols);
      gridItem.setHelpText("Kunci: " + (q.correctAnswer || "-") + " | Pembahasan: " + (q.explanation || "-"));
    } else {
      // Isian Singkat atau Uraian
      var textItem = form.addParagraphTextItem();
      textItem.setTitle(fullPrompt).setPoints(q.points || 20).setRequired(true);
      var textFeedback = FormApp.createFeedback()
        .setText("Pedoman Jawaban & Pembahasan: " + (q.explanation || q.correctAnswer))
        .build();
      textItem.setGeneralFeedback(textFeedback);
    }
  }

  Logger.log("✅ Berhasil membuat Google Form Kuis!");
  Logger.log("🔗 Tautan Pengerjaan Siswa: " + form.getPublishedUrl());
  Logger.log("✏️ Tautan Editor Guru: " + form.getEditUrl());
}
`;

    return res.json({ success: true, script: gasCode, formTitle });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

function parseGasJsonSafe(text: string): { ok: boolean; data: any; errorMessage?: string } {
  const trimmed = String(text || '').trim();
  if (!trimmed) {
    return {
      ok: false,
      data: null,
      errorMessage: 'Web App Google Apps Script mengembalikan respons kosong.',
    };
  }
  try {
    const parsed = JSON.parse(trimmed);
    return { ok: true, data: parsed };
  } catch {
    const looksLikeHtml = trimmed.startsWith('<') || /<html/i.test(trimmed);
    return {
      ok: false,
      data: { raw: trimmed.slice(0, 500) },
      errorMessage: looksLikeHtml
        ? 'Web App Google Apps Script mengembalikan halaman HTML/login, bukan JSON. Pastikan URL berakhir "/exec", deployment diatur "Execute as: Me" & "Who has access: Anyone", lalu Deploy > Manage deployments > New version.'
        : 'Respons dari Web App bukan JSON yang valid.',
    };
  }
}

export const MIN_GAS_SCRIPT_VERSION = '3.6';

export type GasVersionStatus = 'supported' | 'outdated' | 'unverified';

export interface GasVersionEvaluation {
  rawVersion: string;
  version: string;
  versionStatus: GasVersionStatus;
  versionVerified: boolean;
  versionUnverified: boolean;
  isSupported: boolean;
  needsScriptUpdate: boolean;
  minSupportedVersion: string;
  message: string;
}

export function parseVersionParts(v: unknown): number[] {
  const str = String(v ?? '').trim().replace(/^v/i, '');
  if (!str || !/^\d+(\.\d+)*$/.test(str)) return [];
  return str.split('.').map(Number);
}

export function isGasVersionAtLeast(v: unknown, minV: string = MIN_GAS_SCRIPT_VERSION): boolean {
  const vParts = parseVersionParts(v);
  const minParts = parseVersionParts(minV);
  if (vParts.length === 0 || minParts.length === 0) return false;
  for (let i = 0; i < Math.max(vParts.length, minParts.length); i++) {
    const p1 = vParts[i] || 0;
    const p2 = minParts[i] || 0;
    if (p1 > p2) return true;
    if (p1 < p2) return false;
  }
  return true;
}

export function evaluateGasVersion(
  v: unknown,
  minV: string = MIN_GAS_SCRIPT_VERSION
): GasVersionEvaluation {
  const raw = String(v ?? '').trim();
  const normalized = raw.replace(/^v/i, '');
  const parts = parseVersionParts(raw);
  if (parts.length === 0) {
    return {
      rawVersion: raw,
      version: raw || 'unknown',
      versionStatus: 'unverified',
      versionVerified: false,
      versionUnverified: true,
      isSupported: false,
      needsScriptUpdate: false,
      minSupportedVersion: minV,
      message: raw
        ? `Koneksi ke Web App Google Apps Script berhasil terhubung, namun versi script "${raw}" belum terverifikasi (format versi tidak valid).`
        : 'Koneksi ke Web App Google Apps Script berhasil terhubung, namun versi script belum terverifikasi (versi tidak tersedia).',
    };
  }

  const supported = isGasVersionAtLeast(normalized, minV);
  if (supported) {
    return {
      rawVersion: raw,
      version: normalized,
      versionStatus: 'supported',
      versionVerified: true,
      versionUnverified: false,
      isSupported: true,
      needsScriptUpdate: false,
      minSupportedVersion: minV,
      message: `Koneksi ke Web App Google Apps Script v${normalized} berhasil terhubung!`,
    };
  }

  return {
    rawVersion: raw,
    version: normalized,
    versionStatus: 'outdated',
    versionVerified: true,
    versionUnverified: false,
    isSupported: false,
    needsScriptUpdate: true,
    minSupportedVersion: minV,
    message: `Web App v${normalized} terhubung (di bawah versi minimum v${minV}). Disarankan memperbarui Code.gs ke v${minV} atau terbaru untuk keamanan & fitur terbaru.`,
  };
}

// Persistent Store for Google Apps Script Web App & Code.gs Settings
export interface PersistedGasSettings {
  webAppUrl: string;
  guruName: string;
  apiSecret: string;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  customCodeGs: string;
  settingsPasswordHash: string;
  updatedAt: string | null;
}

function hashGasSettingsPassword(rawPassword: string): string {
  const clean = String(rawPassword ?? '');
  if (!clean) return '';
  return crypto
    .createHash('sha256')
    .update(`soalpintar-gas-lock:${clean}`, 'utf8')
    .digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

export interface PublicGasSettings {
  webAppUrl: string;
  guruName: string;
  hasApiSecret: boolean;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  customCodeGs: string;
  hasSettingsPassword: boolean;
  updatedAt: string | null;
}

function publicGasSettingsView(s: PersistedGasSettings): PublicGasSettings {
  const { apiSecret, settingsPasswordHash, ...rest } = s;
  return {
    ...rest,
    hasApiSecret: Boolean(apiSecret),
    hasSettingsPassword: Boolean(settingsPasswordHash),
  };
}

function resolveGasSettingsFilePath(): string {
  return resolveStateFilePath('.soalpintar-gas-settings.json');
}
function resolveGasSettingsBackupFilePath(): string {
  return resolveStateFilePath('.soalpintar-gas-settings.bak.json');
}

function getDefaultGasSettings(): PersistedGasSettings {
  return {
    webAppUrl: '',
    guruName: 'Apendi Mukdor, S.Pd.',
    apiSecret: '',
    shuffleQuestions: true,
    shuffleOptions: false,
    customCodeGs: '',
    settingsPasswordHash: '',
    updatedAt: null,
  };
}

function normalizeParsedGasSettings(
  parsed: unknown,
  defaults: PersistedGasSettings
): PersistedGasSettings | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  return {
    webAppUrl: typeof obj.webAppUrl === 'string' ? obj.webAppUrl : defaults.webAppUrl,
    guruName:
      typeof obj.guruName === 'string' && obj.guruName.trim()
        ? obj.guruName
        : defaults.guruName,
    apiSecret: typeof obj.apiSecret === 'string' ? obj.apiSecret : '',
    shuffleQuestions:
      typeof obj.shuffleQuestions === 'boolean'
        ? obj.shuffleQuestions
        : defaults.shuffleQuestions,
    shuffleOptions:
      typeof obj.shuffleOptions === 'boolean'
        ? obj.shuffleOptions
        : defaults.shuffleOptions,
    customCodeGs: typeof obj.customCodeGs === 'string' ? obj.customCodeGs : '',
    settingsPasswordHash:
      typeof obj.settingsPasswordHash === 'string' ? obj.settingsPasswordHash : '',
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : null,
  };
}

function writeFileAtomically(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tempPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tempPath, content, 'utf-8');
    fs.renameSync(tempPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath);
      }
    } catch {
      // ignore temp cleanup failure
    }
    throw err;
  }
}

function loadPersistedGasSettings(): PersistedGasSettings {
  const defaults = getDefaultGasSettings();
  const gasFile = resolveGasSettingsFilePath();
  const gasBackupFile = resolveGasSettingsBackupFilePath();
  try {
    if (fs.existsSync(gasFile)) {
      const raw = fs.readFileSync(gasFile, 'utf-8');
      const parsed = normalizeParsedGasSettings(JSON.parse(raw), defaults);
      if (parsed) {
        if (!fs.existsSync(gasBackupFile)) {
          try {
            writeFileAtomically(gasBackupFile, JSON.stringify(parsed, null, 2));
          } catch {
            // Ignore non-fatal backup sync warning
          }
        }
        return parsed;
      }
    }
  } catch (err) {
    console.warn('Could not read primary persisted GAS settings, trying backup:', err);
  }

  try {
    if (fs.existsSync(gasBackupFile)) {
      const rawBak = fs.readFileSync(gasBackupFile, 'utf-8');
      const parsedBak = normalizeParsedGasSettings(JSON.parse(rawBak), defaults);
      if (parsedBak) {
        try {
          writeFileAtomically(gasFile, JSON.stringify(parsedBak, null, 2));
        } catch {
          // Ignore non-fatal restore warning
        }
        return parsedBak;
      }
    }
  } catch (err) {
    console.warn('Could not read backup persisted GAS settings:', err);
  }

  return defaults;
}

let persistedGasSettings: PersistedGasSettings = loadPersistedGasSettings();

function savePersistedGasSettings(next: PersistedGasSettings): PersistedGasSettings {
  persistedGasSettings = next;
  const serialized = JSON.stringify(next, null, 2);
  try {
    writeFileAtomically(resolveGasSettingsFilePath(), serialized);
  } catch (err) {
    console.warn('Could not write persisted GAS settings:', err);
  }
  try {
    writeFileAtomically(resolveGasSettingsBackupFilePath(), serialized);
  } catch (err) {
    console.warn('Could not write backup persisted GAS settings:', err);
  }
  return persistedGasSettings;
}

// Enforce authentication on ALL /api/gas/* routes and HTTP methods
app.use('/api/gas', requireAuth);

// API 2a: Get / Save Google Apps Script Web App & Code.gs Settings (Survives logout & reload)
app.get(
  '/api/gas/settings',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  (_req: Request, res: Response) => {
    return res.json({ success: true, settings: publicGasSettingsView(persistedGasSettings) });
  }
);

const handleUpsertGasSettings = (req: Request, res: Response) => {
  const rawBody = req.body && typeof req.body === 'object' ? req.body : {};
  const {
    settingsPasswordHash: _ignoredSettingsPasswordHash,
    passwordHash: _ignoredPasswordHash,
    explicitAdminSave,
    ...allowedUpdates
  } = rawBody as Record<string, unknown>;

  if (explicitAdminSave !== true) {
    return res.status(423).json({
      success: false,
      locked: true,
      message:
        'Setting Web App (Code.gs) terkunci dan hanya dapat diubah secara eksplisit oleh Administrator Utama melalui menu Setting Web App.',
    });
  }

  let nextSettingsPasswordHash = persistedGasSettings.settingsPasswordHash;
  if (typeof allowedUpdates.settingsPassword === 'string') {
    const plainSettingsPassword = allowedUpdates.settingsPassword.trim();
    if (plainSettingsPassword) {
      if (plainSettingsPassword.length < MIN_TEACHER_PASSWORD_LENGTH) {
        return res.status(400).json({
          success: false,
          message: `Kata sandi Setting Web App minimal harus ${MIN_TEACHER_PASSWORD_LENGTH} karakter agar lebih aman.`,
        });
      }
      nextSettingsPasswordHash = hashPassword(plainSettingsPassword);
    }
  }

  const incomingSecret =
    typeof allowedUpdates.apiSecret === 'string' ? allowedUpdates.apiSecret.trim() : '';
  const next: PersistedGasSettings = {
    webAppUrl:
      allowedUpdates.webAppUrl !== undefined
        ? String(allowedUpdates.webAppUrl || '').trim()
        : persistedGasSettings.webAppUrl,
    guruName:
      allowedUpdates.guruName !== undefined
        ? String(allowedUpdates.guruName || '').trim() || persistedGasSettings.guruName || 'Guru'
        : persistedGasSettings.guruName,
    apiSecret: incomingSecret ? incomingSecret : persistedGasSettings.apiSecret,
    shuffleQuestions:
      allowedUpdates.shuffleQuestions !== undefined
        ? Boolean(allowedUpdates.shuffleQuestions)
        : persistedGasSettings.shuffleQuestions,
    shuffleOptions:
      allowedUpdates.shuffleOptions !== undefined
        ? Boolean(allowedUpdates.shuffleOptions)
        : persistedGasSettings.shuffleOptions,
    customCodeGs:
      typeof allowedUpdates.customCodeGs === 'string'
        ? allowedUpdates.customCodeGs
        : persistedGasSettings.customCodeGs,
    settingsPasswordHash: nextSettingsPasswordHash,
    updatedAt: new Date().toISOString(),
  };

  savePersistedGasSettings(next);
  return res.json({ success: true, settings: publicGasSettingsView(persistedGasSettings) });
};

app.put('/api/gas/settings', requireAuth, requirePrimaryAdmin, handleUpsertGasSettings);
app.post('/api/gas/settings', requireAuth, requirePrimaryAdmin, handleUpsertGasSettings);
app.patch('/api/gas/settings', requireAuth, requirePrimaryAdmin, handleUpsertGasSettings);
app.all('/api/gas/settings', requireAuth, requirePrimaryAdmin, (_req: Request, res: Response) => {
  return res.status(405).json({ success: false, message: 'Method Not Allowed' });
});

app.post('/api/gas/settings/sync', requireAuth, requirePrimaryAdmin, (req: Request, res: Response) => {
  const rawBody = req.body && typeof req.body === 'object' ? req.body : {};
  const {
    settingsPasswordHash: _ignoredSettingsPasswordHash,
    passwordHash: _ignoredPasswordHash,
    ...allowedUpdates
  } = rawBody as Record<string, unknown>;

  const hasServerSaved = Boolean(
    persistedGasSettings.updatedAt ||
      persistedGasSettings.webAppUrl ||
      persistedGasSettings.customCodeGs ||
      persistedGasSettings.apiSecret ||
      persistedGasSettings.settingsPasswordHash
  );
  if (!hasServerSaved) {
    const clientUrl =
      typeof allowedUpdates.webAppUrl === 'string' ? allowedUpdates.webAppUrl.trim() : '';
    const clientCustomCode =
      typeof allowedUpdates.customCodeGs === 'string' ? allowedUpdates.customCodeGs : '';
    const clientSecret =
      typeof allowedUpdates.apiSecret === 'string' ? allowedUpdates.apiSecret.trim() : '';
    const clientGuruName =
      typeof allowedUpdates.guruName === 'string' ? allowedUpdates.guruName.trim() : '';
    const plainSettingsPassword =
      typeof allowedUpdates.settingsPassword === 'string'
        ? allowedUpdates.settingsPassword.trim()
        : '';

    let nextSettingsPasswordHash = persistedGasSettings.settingsPasswordHash;
    if (plainSettingsPassword) {
      if (plainSettingsPassword.length < MIN_TEACHER_PASSWORD_LENGTH) {
        return res.status(400).json({
          success: false,
          message: `Kata sandi Setting Web App minimal harus ${MIN_TEACHER_PASSWORD_LENGTH} karakter agar lebih aman.`,
        });
      }
      nextSettingsPasswordHash = hashPassword(plainSettingsPassword);
    }

    if (clientUrl || clientCustomCode || clientSecret || nextSettingsPasswordHash) {
      savePersistedGasSettings({
        webAppUrl: clientUrl,
        guruName: clientGuruName || persistedGasSettings.guruName,
        apiSecret: clientSecret,
        shuffleQuestions:
          allowedUpdates.shuffleQuestions !== undefined
            ? Boolean(allowedUpdates.shuffleQuestions)
            : persistedGasSettings.shuffleQuestions,
        shuffleOptions:
          allowedUpdates.shuffleOptions !== undefined
            ? Boolean(allowedUpdates.shuffleOptions)
            : persistedGasSettings.shuffleOptions,
        customCodeGs: clientCustomCode,
        settingsPasswordHash: nextSettingsPasswordHash,
        updatedAt: new Date().toISOString(),
      });
    }
  }
  return res.json({ success: true, settings: publicGasSettingsView(persistedGasSettings) });
});
app.all('/api/gas/settings/sync', requireAuth, requirePrimaryAdmin, (_req: Request, res: Response) => {
  return res.status(405).json({ success: false, message: 'Method Not Allowed' });
});

function verifyStoredGasPassword(rawPassword: string, storedHash: string): boolean {
  if (!storedHash || !rawPassword) return false;
  if (storedHash.includes(':')) {
    return verifyPassword(rawPassword, storedHash);
  }
  const candidateSha256 = hashGasSettingsPassword(rawPassword);
  const matchedLegacy = safeEqualHex(candidateSha256, storedHash);
  if (matchedLegacy) {
    // Auto-upgrade legacy SHA-256 hash ke scrypt tersalt
    try {
      const minLen = Math.min(MIN_TEACHER_PASSWORD_LENGTH, Math.max(1, rawPassword.length));
      savePersistedGasSettings({
        ...persistedGasSettings,
        settingsPasswordHash: hashPassword(rawPassword, minLen),
        updatedAt: new Date().toISOString(),
      });
    } catch {
      // Tetap izinkan login walau upgrade disk gagal
    }
  }
  return matchedLegacy;
}

app.post(
  '/api/gas/settings/verify-password',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah'),
  async (req: AuthenticatedRequest, res: Response) => {
    const clientIp = extractClientIp(req);
    const rateKey = `gas-verify-pwd:${clientIp}:${req.authContext?.email || 'unknown'}`;
    const rate = await checkAndConsumeRateLimit(rateKey, 10, 15 * 60 * 1000);
    if (!rate.allowed) {
      return sendRateLimitRejection(
        res,
        rate,
        `Terlalu banyak percobaan verifikasi kata sandi Setting Web App. Coba lagi dalam ${rate.retryAfterSec} detik.`,
        { verified: false }
      );
    }

    const password = String(req.body?.password ?? '');
    if (!persistedGasSettings.settingsPasswordHash) {
      return res.json({ success: true, verified: true, hasSettingsPassword: false });
    }
    if (!password) {
      return res.status(400).json({
        success: false,
        verified: false,
        message: 'Harap masukkan kata sandi Setting Web App.',
      });
    }
    if (!verifyStoredGasPassword(password, persistedGasSettings.settingsPasswordHash)) {
      return res.status(401).json({
        success: false,
        verified: false,
        message: 'Kata sandi Setting Web App tidak sesuai.',
      });
    }
    await clearRateLimit(rateKey);
    return res.json({ success: true, verified: true, hasSettingsPassword: true });
  }
);

app.post('/api/gas/settings/password', requireAuth, requirePrimaryAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const clientIp = extractClientIp(req);
  const rateKey = `gas-change-pwd:${clientIp}:${req.authContext?.email || 'unknown'}`;
  const rate = await checkAndConsumeRateLimit(rateKey, 8, 15 * 60 * 1000);
  if (!rate.allowed) {
    return sendRateLimitRejection(
      res,
      rate,
      `Terlalu banyak percobaan perubahan kata sandi Setting Web App. Coba lagi dalam ${rate.retryAfterSec} detik.`
    );
  }

  const body = req.body || {};
  const action = body.action === 'remove' ? 'remove' : 'set';
  const currentPassword = String(body.currentPassword ?? '');
  const newPassword = String(body.newPassword ?? '').trim();
  const adminEmail = String(body.adminEmail ?? '').trim().toLowerCase();
  const adminPassword = String(body.adminPassword ?? '');

  if (persistedGasSettings.settingsPasswordHash) {
    let authorized = false;
    if (currentPassword) {
      authorized = verifyStoredGasPassword(currentPassword, persistedGasSettings.settingsPasswordHash);
    }
    if (!authorized && adminEmail && adminPassword) {
      const candidateAdmin = registeredTeachers.find(
        (t) =>
          t.email.toLowerCase() === adminEmail &&
          (isPrimaryAdminEmail(t.email) || t.role === 'Admin Sekolah') &&
          t.status !== 'Nonaktif' &&
          t.isActive
      );
      if (candidateAdmin && verifyPassword(adminPassword, candidateAdmin.passwordHash)) {
        authorized = true;
      }
    }
    if (!authorized) {
      return res.status(401).json({
        success: false,
        message: 'Kata sandi Setting Web App saat ini atau kata sandi Admin tidak sesuai.',
      });
    }
  }

  if (action === 'remove') {
    savePersistedGasSettings({
      ...persistedGasSettings,
      settingsPasswordHash: '',
      updatedAt: new Date().toISOString(),
    });
    return res.json({
      success: true,
      hasSettingsPassword: false,
      message: 'Proteksi kata sandi Setting Web App telah dinonaktifkan.',
    });
  }

  if (newPassword.length < MIN_TEACHER_PASSWORD_LENGTH) {
    return res.status(400).json({
      success: false,
      message: `Kata sandi baru minimal harus ${MIN_TEACHER_PASSWORD_LENGTH} karakter agar lebih aman.`,
    });
  }

  const nextHash = hashPassword(newPassword);
  savePersistedGasSettings({
    ...persistedGasSettings,
    settingsPasswordHash: nextHash,
    updatedAt: new Date().toISOString(),
  });

  return res.json({
    success: true,
    hasSettingsPassword: true,
    message: 'Kata sandi Setting Web App berhasil disimpan dan diaktifkan.',
  });
});

// API 2b: Test Connection to Google Apps Script Web App (Code.gs v3.6)
app.post(
  '/api/gas/test-connection',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah'),
  async (req: Request, res: Response) => {
  try {
    const { webAppUrl } = req.body || {};
    const urlCheck = validateGasWebAppUrl(webAppUrl || persistedGasSettings.webAppUrl || '');
    if (!urlCheck.ok) {
      return res.status(400).json({
        success: false,
        message: urlCheck.message,
      });
    }
    const cleanUrl = urlCheck.cleanUrl;
    const resolvedToken = canForwardPersistedGasSecret(urlCheck.originAndPath)
      ? String(persistedGasSettings.apiSecret || '').trim()
      : '';

    // Uji via POST { action: 'ping', token } agar token tidak berada di URL dan API_SECRET ikut tervalidasi (v3.6)
    const pingPayload: Record<string, any> = { action: 'ping' };
    if (resolvedToken) {
      pingPayload.token = resolvedToken;
    }

    const postRes = await fetch(cleanUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(pingPayload),
      redirect: 'follow',
    });

    const postText = await postRes.text();
    const postParsed = parseGasJsonSafe(postText);

    if (postRes.ok && postParsed.ok && postParsed.data) {
      const data = postParsed.data;
      if (data.status === 'ok' || data.status === 'success') {
        const versionInfo = evaluateGasVersion(
          data.version ?? data.script_version,
          MIN_GAS_SCRIPT_VERSION
        );
        return res.json({
          success: true,
          message: versionInfo.message,
          data,
          version: versionInfo.version,
          versionStatus: versionInfo.versionStatus,
          versionVerified: versionInfo.versionVerified,
          versionUnverified: versionInfo.versionUnverified,
          minSupportedVersion: versionInfo.minSupportedVersion,
          needsScriptUpdate: versionInfo.needsScriptUpdate,
        });
      }
      if (data.code === 'unauthorized') {
        const versionInfo = evaluateGasVersion(
          data.version ?? data.script_version,
          MIN_GAS_SCRIPT_VERSION
        );
        return res.status(401).json({
          success: false,
          code: 'unauthorized',
          message: formatGasErrorMessage(
            data,
            Boolean(resolvedToken),
            'Otorisasi gagal. Pastikan API Secret di Pengaturan Web App sama persis dengan Script Property API_SECRET di Apps Script.'
          ),
          data,
          version: versionInfo.version,
          versionStatus: versionInfo.versionStatus,
          versionVerified: versionInfo.versionVerified,
          versionUnverified: versionInfo.versionUnverified,
          minSupportedVersion: versionInfo.minSupportedVersion,
        });
      }
    }

    // Fallback ke GET ?action=version untuk Web App versi < 3.6 yang belum mendukung POST action
    const tokenParam = resolvedToken ? `&token=${encodeURIComponent(resolvedToken)}` : '';
    const testUrl = cleanUrl.includes('?')
      ? `${cleanUrl}&action=version${tokenParam}`
      : `${cleanUrl}?action=version${tokenParam}`;
    const response = await fetch(testUrl, {
      method: 'GET',
      redirect: 'follow',
    });

    const text = await response.text();
    const parsed = parseGasJsonSafe(text);
    if (!response.ok || !parsed.ok) {
      return res.status(400).json({
        success: false,
        message: parsed.errorMessage || `Web App mengembalikan status HTTP ${response.status}.`,
        data: parsed.data,
      });
    }

    const data = parsed.data || {};
    if (data.status === 'error') {
      const versionInfo = evaluateGasVersion(
        data.version ?? data.script_version,
        MIN_GAS_SCRIPT_VERSION
      );
      return res.status(data.code === 'unauthorized' ? 401 : 400).json({
        success: false,
        code: data.code,
        message: formatGasErrorMessage(data, Boolean(resolvedToken), 'Web App mengembalikan error.'),
        data,
        version: versionInfo.version,
        versionStatus: versionInfo.versionStatus,
        versionVerified: versionInfo.versionVerified,
        versionUnverified: versionInfo.versionUnverified,
        minSupportedVersion: versionInfo.minSupportedVersion,
      });
    }

    const versionInfo = evaluateGasVersion(
      data.version ?? data.script_version,
      MIN_GAS_SCRIPT_VERSION
    );
    return res.json({
      success: true,
      message: versionInfo.message,
      data,
      version: versionInfo.version,
      versionStatus: versionInfo.versionStatus,
      versionVerified: versionInfo.versionVerified,
      versionUnverified: versionInfo.versionUnverified,
      minSupportedVersion: versionInfo.minSupportedVersion,
      needsScriptUpdate: versionInfo.needsScriptUpdate,
    });
  } catch (err: any) {
    const safeMsg = redactBootstrapSecrets(redactGeminiSecrets(String(err?.message || 'Network error'), getServerGeminiApiKey()));
    console.error('GAS connection test error:', safeMsg);
    return res.status(500).json({
      success: false,
      message: 'Gagal menghubungi Web App Google Apps Script: ' + safeMsg,
    });
  }
});

function formatGasErrorMessage(data: Record<string, any> | undefined, hasServerSecret: boolean, fallback: string): string {
  const rawMsg = String(data?.message || '').trim();
  if (data?.code === 'unauthorized' || /token api tidak valid|api_secret/i.test(rawMsg)) {
    if (!hasServerSecret) {
      return 'Token API (API Secret) belum tersimpan di server Pengaturan Web App. Silakan buka menu Pengaturan Web App (Code.gs), masukkan API Secret yang sama persis dengan Script Property API_SECRET di Google Apps Script Anda, lalu klik Simpan.';
    }
    return 'Token API tidak valid: API Secret di Pengaturan Web App tidak cocok dengan Script Property API_SECRET pada Google Apps Script Anda. Silakan buka menu Pengaturan Web App dan samakan nilainya.';
  }
  return rawMsg || fallback;
}

// API 2c: Create Google Form directly via Google Apps Script Web App
app.post(
  '/api/gas/create-form',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  async (req: AuthenticatedRequest, res: Response) => {
  try {
    const {
      webAppUrl,
      title,
      quiz_id,
      guru_name = 'Guru',
      folder_name,
      questions = [],
      shuffle_questions = false,
      shuffle_options = false,
    } = req.body || {};

    const urlCheck = validateGasWebAppUrl(webAppUrl || persistedGasSettings.webAppUrl || '');
    if (!urlCheck.ok) {
      return res.status(400).json({
        success: false,
        message: 'URL Web App belum dikonfigurasi atau tidak valid. Silakan atur di menu Pengaturan Web App.',
      });
    }
    const cleanUrl = urlCheck.cleanUrl;
    const configuredOriginAndPath = getConfiguredGasOriginAndPath();
    if (
      configuredOriginAndPath &&
      urlCheck.originAndPath !== configuredOriginAndPath &&
      !req.authContext?.isPrimaryAdmin
    ) {
      return res.status(403).json({
        success: false,
        message: 'Hanya Administrator Utama yang dapat mengarahkan pembuatan form ke URL Web App berbeda dari konfigurasi server.',
      });
    }

    const resolvedToken = canForwardPersistedGasSecret(urlCheck.originAndPath)
      ? String(persistedGasSettings.apiSecret || '').trim()
      : '';

    // Normalisasi payload agar lolos validasi ketat v3.6 (1-200 soal, 2-10 opsi, answer integer 0-based)
    const sanitizedQuestions = (Array.isArray(questions) ? questions : [])
      .slice(0, 200)
      .map((q: any, idx: number) => {
        const cleanedText = String(q?.question || '')
          .replace(/^[\s\u00A0]*(?:undefined\s*\.?\s*|\.+\s+|(?:no\.?\s*)?\d{1,3}[\.\)\-:]\s+)+/i, '')
          .trim()
          .slice(0, 1000);
        const rawOptions = Array.isArray(q?.options) ? q.options.slice(0, 10) : [];
        const isEssay =
          q?.type === 'essay' ||
          q?.type === 'uraian' ||
          q?.type === 'isian' ||
          rawOptions.length < 2;

        if (isEssay) {
          return {
            number: q?.number !== undefined && q?.number !== null ? q.number : '',
            type: 'essay',
            question: cleanedText || `Pertanyaan ${idx + 1}`,
            options: [],
            answer: 0,
          };
        }

        const safeAnswerNum = Number(q?.answer);
        const boundedAnswer =
          Number.isInteger(safeAnswerNum) && safeAnswerNum >= 0 && safeAnswerNum < rawOptions.length
            ? safeAnswerNum
            : 0;

        return {
          number: q?.number !== undefined && q?.number !== null ? q.number : '',
          type: 'choice',
          question: cleanedText || `Pertanyaan ${idx + 1}`,
          options: rawOptions,
          answer: boundedAnswer,
        };
      });

    const payload: Record<string, any> = {
      title: String(title || 'Quiz soalpintar.ai'),
      quiz_id,
      guru_name,
      folder_name: folder_name || guru_name,
      questions: sanitizedQuestions,
      shuffle_questions: Boolean(shuffle_questions),
      shuffle_options: Boolean(shuffle_options),
    };
    if (resolvedToken) {
      payload.token = resolvedToken;
    }

    const response = await fetch(cleanUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'follow',
    });

    const text = await response.text();
    const parsed = parseGasJsonSafe(text);
    if (!response.ok || !parsed.ok) {
      return res.status(400).json({
        success: false,
        message: parsed.errorMessage || `Web App mengembalikan status HTTP ${response.status}.`,
        data: parsed.data,
      });
    }

    const data = parsed.data || {};
    if (data.status === 'error') {
      return res.status(data.code === 'unauthorized' ? 401 : 400).json({
        success: false,
        code: data.code,
        message: formatGasErrorMessage(data, Boolean(resolvedToken), 'Gagal membuat Google Form.'),
      });
    }
    if (!data.form_url) {
      return res.status(400).json({
        success: false,
        message:
          data.message ||
          'Web App tidak mengembalikan form_url. Pastikan kode Code.gs v3.6 sudah di-Deploy sebagai New version.',
        data,
      });
    }

    const versionInfo = evaluateGasVersion(
      data.script_version ?? data.version,
      MIN_GAS_SCRIPT_VERSION
    );
    return res.json({
      success: true,
      data,
      form_url: data.form_url,
      edit_url: data.edit_url,
      form_id: data.form_id,
      folder: data.folder,
      updated: Boolean(data.updated),
      stale: Boolean(data.stale),
      note: data.note || '',
      version: versionInfo.version,
      versionStatus: versionInfo.versionStatus,
      versionVerified: versionInfo.versionVerified,
      versionUnverified: versionInfo.versionUnverified,
      minSupportedVersion: versionInfo.minSupportedVersion,
      needsScriptUpdate: versionInfo.needsScriptUpdate,
    });
  } catch (err: any) {
    const safeMsg = redactBootstrapSecrets(redactGeminiSecrets(String(err?.message || 'Error'), getServerGeminiApiKey()));
    console.error('GAS create form error:', safeMsg);
    return res.status(500).json({
      success: false,
      message: 'Gagal membuat Google Form via Web App: ' + safeMsg,
    });
  }
});

// API 2d: Get Google Form responses & live student scores via Web App (v3.6 POST action + legacy GET fallback)
app.post(
  '/api/gas/get-responses',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  async (req: AuthenticatedRequest, res: Response) => {
  try {
    const {
      webAppUrl,
      form_id,
      since,
      offset = 0,
      limit = 1000,
      summary_only,
      nocache,
    } = req.body || {};
    const cleanFormId = String(form_id || '').trim();
    const urlCheck = validateGasWebAppUrl(webAppUrl || persistedGasSettings.webAppUrl || '');
    if (!urlCheck.ok) {
      return res.status(400).json({
        success: false,
        message: 'URL Web App Google Apps Script belum valid.',
      });
    }
    const cleanUrl = urlCheck.cleanUrl;
    const configuredOriginAndPath = getConfiguredGasOriginAndPath();
    if (
      configuredOriginAndPath &&
      urlCheck.originAndPath !== configuredOriginAndPath &&
      !req.authContext?.isPrimaryAdmin
    ) {
      return res.status(403).json({
        success: false,
        message: 'Hanya Administrator Utama yang dapat mengakses URL Web App berbeda dari konfigurasi server.',
      });
    }
    const resolvedToken = canForwardPersistedGasSecret(urlCheck.originAndPath)
      ? String(persistedGasSettings.apiSecret || '').trim()
      : '';

    if (!cleanFormId) {
      return res.status(400).json({ success: false, message: 'webAppUrl dan form_id wajib diisi' });
    }

    if (cleanFormId === 'e' || /^1FAIpQL/i.test(cleanFormId)) {
      return res.status(400).json({
        success: false,
        message:
          'ID yang dimasukkan berasal dari tautan siswa (/forms/d/e/1FAIpQL.../viewform). Google Apps Script membutuhkan ID Editor (/forms/d/<ID_FORM>/edit) atau Form ID dari Bank Soal.',
      });
    }

    // Prioritaskan POST action (v3.6) agar token tidak muncul di URL query string
    const postBody: Record<string, any> = {
      action: 'responses',
      form_id: cleanFormId,
      offset: Number(offset) || 0,
      limit: Number(limit) || 1000,
    };
    if (since !== undefined && since !== null && since !== '') postBody.since = since;
    if (summary_only) postBody.summary_only = true;
    if (nocache) postBody.nocache = true;
    if (resolvedToken) postBody.token = resolvedToken;

    let response = await fetch(cleanUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(postBody),
      redirect: 'follow',
    });

    let text = await response.text();
    let parsed = parseGasJsonSafe(text);

    // Fallback ke GET hanya jika Web App versi lama menolak POST action
    const maybeOldScript =
      !parsed.ok ||
      (parsed.data?.status === 'error' &&
        parsed.data?.code !== 'unauthorized' &&
        parsed.data?.code !== 'forbidden' &&
        parsed.data?.code !== 'no_access' &&
        !isGasVersionAtLeast(parsed.data?.version ?? parsed.data?.script_version, MIN_GAS_SCRIPT_VERSION));

    if (maybeOldScript) {
      const params = new URLSearchParams({
        action: 'responses',
        form_id: cleanFormId,
        offset: String(Number(offset) || 0),
        limit: String(Number(limit) || 1000),
      });
      if (since) params.set('since', String(since));
      if (summary_only) params.set('summary_only', '1');
      if (nocache) params.set('nocache', '1');
      if (resolvedToken) params.set('token', resolvedToken);

      const separator = cleanUrl.includes('?') ? '&' : '?';
      const fetchUrl = `${cleanUrl}${separator}${params.toString()}`;
      response = await fetch(fetchUrl, {
        method: 'GET',
        redirect: 'follow',
      });
      text = await response.text();
      parsed = parseGasJsonSafe(text);
    }

    if (!response.ok || !parsed.ok) {
      return res.status(400).json({
        success: false,
        message: parsed.errorMessage || `Web App mengembalikan status HTTP ${response.status}.`,
        data: parsed.data,
      });
    }

    const data = parsed.data || {};
    if (data.status === 'error') {
      const rawMsg = String(data.message || '');
      const friendlyMessage =
        data.code === 'forbidden' || /di luar folder/i.test(rawMsg)
          ? 'Form berada di luar folder v2-soalpintar.ai di Google Drive Anda. Solusi: (1) Pindahkan file Google Form tersebut ke dalam folder "v2-soalpintar.ai" di Google Drive, ATAU (2) Buka script.google.com > Project Settings > Script Properties lalu tambahkan ALLOW_ANY_FORM dengan nilai 1.'
          : formatGasErrorMessage(
              data,
              Boolean(resolvedToken),
              'Google Form tidak ditemukan atau tidak dapat diakses.'
            );
      return res.status(data.code === 'unauthorized' ? 401 : 400).json({
        success: false,
        message: friendlyMessage,
        data,
      });
    }

    return res.json({ success: true, data });
  } catch (err: any) {
    const safeMsg = redactBootstrapSecrets(redactGeminiSecrets(String(err?.message || 'Error'), getServerGeminiApiKey()));
    console.error('GAS get responses error:', safeMsg);
    return res.status(500).json({
      success: false,
      message: 'Gagal mengambil respons dari Google Form: ' + safeMsg,
    });
  }
});

// API 2e: Configure shuffle questions & shuffle options on a linked Google Form via Apps Script (set_shuffle)
app.post(
  '/api/gas/set-shuffle',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  async (req: AuthenticatedRequest, res: Response) => {
  try {
    const {
      webAppUrl,
      form_id,
      questions = false,
      options = false,
    } = req.body || {};

    const cleanFormId = String(form_id || '').trim();
    const urlCheck = validateGasWebAppUrl(webAppUrl || persistedGasSettings.webAppUrl || '');
    if (!urlCheck.ok) {
      return res.status(400).json({
        success: false,
        message: 'URL Web App Google Apps Script belum valid. Silakan atur di Setting Web App (Code.gs).',
      });
    }
    const cleanUrl = urlCheck.cleanUrl;
    const configuredOriginAndPath = getConfiguredGasOriginAndPath();
    if (
      configuredOriginAndPath &&
      urlCheck.originAndPath !== configuredOriginAndPath &&
      !req.authContext?.isPrimaryAdmin
    ) {
      return res.status(403).json({
        success: false,
        message: 'Hanya Administrator Utama yang dapat mengubah URL Web App berbeda dari konfigurasi server.',
      });
    }
    const resolvedToken = canForwardPersistedGasSecret(urlCheck.originAndPath)
      ? String(persistedGasSettings.apiSecret || '').trim()
      : '';

    if (!cleanFormId) {
      return res.status(400).json({
        success: false,
        message: 'ID Google Form wajib diisi sebelum menyimpan pengaturan acak.',
      });
    }

    if (cleanFormId === 'e' || /^1FAIpQL/i.test(cleanFormId)) {
      return res.status(400).json({
        success: false,
        message: 'Link yang dimasukkan adalah tautan siswa (/forms/d/e/...). Gunakan link editor (/forms/d/<ID>/edit).',
      });
    }

    const postBody: Record<string, any> = {
      action: 'set_shuffle',
      form_id: cleanFormId,
      questions: Boolean(questions),
      options: Boolean(options),
    };
    if (resolvedToken) postBody.token = resolvedToken;

    let response = await fetch(cleanUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(postBody),
      redirect: 'follow',
    });

    let text = await response.text();
    let parsed = parseGasJsonSafe(text);

    const maybeOldScript =
      !parsed.ok ||
      (parsed.data?.status === 'error' &&
        parsed.data?.code !== 'unauthorized' &&
        parsed.data?.code !== 'forbidden' &&
        !isGasVersionAtLeast(parsed.data?.version ?? parsed.data?.script_version, MIN_GAS_SCRIPT_VERSION));

    if (maybeOldScript) {
      const params = new URLSearchParams({
        action: 'set_shuffle',
        form_id: cleanFormId,
        questions: questions ? '1' : '0',
        options: options ? '1' : '0',
      });
      if (resolvedToken) params.set('token', resolvedToken);
      const separator = cleanUrl.includes('?') ? '&' : '?';
      response = await fetch(`${cleanUrl}${separator}${params.toString()}`, {
        method: 'GET',
        redirect: 'follow',
      });
      text = await response.text();
      parsed = parseGasJsonSafe(text);
    }

    if (!response.ok || !parsed.ok) {
      return res.status(400).json({
        success: false,
        message: parsed.errorMessage || `Web App mengembalikan status HTTP ${response.status}.`,
        data: parsed.data,
      });
    }

    const data = parsed.data || {};
    if (data.status === 'error') {
      return res.status(data.code === 'unauthorized' ? 401 : 400).json({
        success: false,
        message: formatGasErrorMessage(
          data,
          Boolean(resolvedToken),
          'Gagal menerapkan pengaturan acak di Google Form.'
        ),
        data,
      });
    }

    return res.json({
      success: true,
      data,
      shuffle_questions: Boolean(data.shuffle_questions),
      shuffle_options: Boolean(data.shuffle_options),
      options_message: data.options_message || '',
    });
  } catch (err: any) {
    const safeMsg = redactBootstrapSecrets(redactGeminiSecrets(String(err?.message || 'Error'), getServerGeminiApiKey()));
    console.error('GAS set shuffle error:', safeMsg);
    return res.status(500).json({
      success: false,
      message: 'Gagal menyimpan pengaturan acak ke Google Form: ' + safeMsg,
    });
  }
});

function isRoomExpired(room: LiveExamRoom): boolean {
  if (!room.expiryDateTime) return false;
  const ts = new Date(room.expiryDateTime).getTime();
  return Number.isFinite(ts) && ts > 0 && Date.now() > ts;
}

async function getVerifiedStudentRoomSessionForToken(
  req: Request,
  cleanToken: string
): Promise<StudentExamSessionPayload | null> {
  const rawStudentToken = extractStudentSessionToken(req);
  if (!rawStudentToken) return null;
  const studentSession = await verifyStudentExamSessionToken(rawStudentToken);
  if (!studentSession) return null;
  if (studentSession.token !== cleanToken && studentSession.token !== '*') {
    return null;
  }

  const sessionNisn = String(studentSession.nisn || '').trim().toLowerCase();
  const sessionName = String(studentSession.studentName || '').trim().toLowerCase();
  const regParticipant = examParticipants.find(
    (ep) =>
      (sessionNisn && sessionNisn !== '-' && ep.nisn.trim().toLowerCase() === sessionNisn) ||
      (sessionName && ep.name.trim().toLowerCase() === sessionName)
  );
  if (regParticipant) {
    return regParticipant.status !== 'Nonaktif' ? studentSession : null;
  }

  const isOpenAllowed = Boolean(
    persistedOpenExamPolicy.openExamModeEnabled &&
      persistedOpenExamPolicy.openExamAccessCodeHash &&
      persistedOpenExamPolicy.allowedRoomTokens.length > 0 &&
      persistedOpenExamPolicy.allowedRoomTokens.includes(cleanToken) &&
      studentSession.openExamMode === true &&
      studentSession.openPolicyVersion === persistedOpenExamPolicy.policyVersion
  );
  return isOpenAllowed ? studentSession : null;
}

async function verifyStudentRoomAccessForToken(
  req: Request,
  cleanToken: string
): Promise<boolean> {
  const verifiedSession = await getVerifiedStudentRoomSessionForToken(req, cleanToken);
  return Boolean(verifiedSession);
}

// API 3: Get Room / Token Info (googleFormUrl & driveFolderUrl NEVER sent to unverified/public visitors)
app.get('/api/rooms/:token', async (req: Request, res: Response) => {
  const token = req.params.token.toUpperCase();
  const viewer = String(req.query.viewer || '').toLowerCase();
  const room = rooms[token];
  if (!room) {
    return res.status(404).json({ success: false, notFound: true, message: 'Token ujian tidak ditemukan atau telah kedaluwarsa.' });
  }
  if (viewer === 'teacher') {
    return void requireAuth(req as AuthenticatedRequest, res, () => {
      requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel', 'Pengawas')(
        req as AuthenticatedRequest,
        res,
        () => {
          const authReq = req as AuthenticatedRequest;
          if (!canAccessRoom(authReq.authContext, room)) {
            return res.status(403).json({
              success: false,
              message: 'Anda tidak memiliki izin akses untuk ruang ujian ini.',
            });
          }
          return res.json({ success: true, room: enrichRoomParticipants(room) });
        }
      );
    });
  }

  const teacherCtx = await resolveOptionalTeacherOrFirebaseContext(req);
  const isAuthorizedTeacher = Boolean(teacherCtx && canAccessRoom(teacherCtx, room));
  const isVerifiedStudent = !isAuthorizedTeacher
    ? await verifyStudentRoomAccessForToken(req, token)
    : false;

  const publicRoom = sanitizePublicRoomView(room);
  if (room.status === 'finished') {
    return res.status(410).json({ success: false, finished: true, expired: true, message: 'Sesi ujian telah diakhiri secara permanen oleh penyelenggara.', room: publicRoom });
  }
  if (room.isActive === false) {
    return res.status(423).json({ success: false, paused: true, message: 'Token ujian sedang dijeda sementara oleh pengawas.', room: publicRoom });
  }
  if (isRoomExpired(room)) {
    return res.status(410).json({ success: false, expired: true, message: 'Masa berlaku token ujian telah berakhir.', room: publicRoom });
  }
  const roomPayload =
    isAuthorizedTeacher || isVerifiedStudent
      ? sanitizeVerifiedStudentRoomView(room)
      : publicRoom;
  return res.json({ success: true, room: roomPayload });
});

// API 3b: Check if Device ID / Identity is already locked for this exam token or Google Form link
app.get('/api/rooms/:token/check-device', async (req: Request, res: Response) => {
  const token = req.params.token.toUpperCase();
  const room = rooms[token];
  const deviceId = String(req.query.deviceId || '').trim().toLowerCase();
  const nisn = String(req.query.nisn || '').trim().toLowerCase();
  const googleFormUrl = String(req.query.googleFormUrl || '').trim();
  const localCompletedAt = Number(req.query.localCompletedAt || 0);

  if (room?.status === 'finished') {
    return res.json({
      success: true,
      locked: false,
      finished: true,
      expired: true,
      message: 'Sesi ujian telah diakhiri secara permanen oleh penyelenggara.',
    });
  }
  if (room?.isActive === false) {
    return res.json({
      success: true,
      locked: false,
      paused: true,
      message: 'Token ujian sedang dijeda sementara oleh pengawas.',
    });
  }
  if (room && isRoomExpired(room)) {
    return res.json({
      success: true,
      locked: false,
      expired: true,
      message: 'Masa berlaku token ujian telah berakhir.',
    });
  }

  const lock = findMatchingDeviceLock(token, room, deviceId, nisn, googleFormUrl);
  const teacherCtx = await resolveOptionalTeacherOrFirebaseContext(req);
  const verifiedStudentSession = !teacherCtx
    ? await getVerifiedStudentRoomSessionForToken(req, token)
    : null;
  const studentOwnsLock = Boolean(
    lock &&
      verifiedStudentSession &&
      ((verifiedStudentSession.deviceId &&
        lock.deviceId &&
        verifiedStudentSession.deviceId.trim().toLowerCase() === lock.deviceId.trim().toLowerCase()) ||
        (verifiedStudentSession.nisn &&
          verifiedStudentSession.nisn !== '-' &&
          lock.nisn &&
          lock.nisn !== '-' &&
          verifiedStudentSession.nisn.trim().toLowerCase() === lock.nisn.trim().toLowerCase()))
  );

  let unlockedByTeacher = false;
  if (!lock && room?.unlockedLocks && localCompletedAt > 0) {
    unlockedByTeacher = room.unlockedLocks.some((u) => {
      const matchDev = Boolean(deviceId && u.deviceId && u.deviceId.toLowerCase() === deviceId);
      const matchNisn = Boolean(nisn && nisn !== '-' && u.nisn && u.nisn.toLowerCase() === nisn);
      return (matchDev || matchNisn) && u.unlockedAt > localCompletedAt;
    });
  }

  const sanitizedLockInfo = lock
    ? teacherCtx && canAccessRoom(teacherCtx, room)
      ? lock
      : {
          deviceId: lock.deviceId,
          studentName: studentOwnsLock ? lock.studentName : undefined,
          completedAt: lock.completedAt,
        }
    : null;

  return res.json({
    success: true,
    locked: Boolean(lock),
    unlockedByTeacher,
    lockInfo: sanitizedLockInfo,
  });
});

// API 4: Create or Update Exam Room
app.post(
  '/api/rooms',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  (req: AuthenticatedRequest, res: Response) => {
    try {
      const {
        token,
        title,
        subject,
        grade,
        totalQuestions = 0,
        durationMinutes = 90,
        maxViolations = 3,
        finalScorePolicy,
        waitingRoomEnabled = false,
        isExamStarted,
        isActive,
        expiryDateTime,
        googleFormUrl,
        googleFormEditUrl,
        driveFolderUrl,
        sharedEmails,
        status,
      } = req.body;

      const normalizedToken = String(token || Math.random().toString(36).substring(2, 9)).trim().toUpperCase();
      if (!normalizedToken) {
        return res.status(400).json({ success: false, message: 'Kode token tidak boleh kosong.' });
      }
      const existing = rooms[normalizedToken];
      const ctx = req.authContext!;
      if (existing && !canMutateRoom(ctx, existing)) {
        return res.status(403).json({
          success: false,
          message: 'Anda tidak memiliki hak akses untuk mengubah ruang ujian milik guru lain atau sesi yang telah selesai.',
        });
      }

      const safeFormUrl = validateSafeHttpUrlOrEmpty(
        googleFormUrl !== undefined ? googleFormUrl : existing?.googleFormUrl || '',
        'Google Form'
      );
      if (!safeFormUrl.ok) {
        return res.status(400).json({ success: false, message: safeFormUrl.message });
      }
      const safeEditUrl = validateSafeHttpUrlOrEmpty(
        googleFormEditUrl !== undefined ? googleFormEditUrl : existing?.googleFormEditUrl || '',
        'Editor Google Form'
      );
      if (!safeEditUrl.ok) {
        return res.status(400).json({ success: false, message: safeEditUrl.message });
      }
      const rawDriveCandidate = String(
        driveFolderUrl || existing?.driveFolderUrl || 'https://drive.google.com/drive/folders/v2-soalpintar-ai'
      );
      const safeDriveUrl = validateSafeHttpUrlOrEmpty(rawDriveCandidate, 'Folder Google Drive');
      if (!safeDriveUrl.ok) {
        return res.status(400).json({ success: false, message: safeDriveUrl.message });
      }

      const safeTotalQ = Math.max(
        0,
        Number.isFinite(Number(totalQuestions)) ? Number(totalQuestions) : 0
      );
      const safeDuration = Math.max(0, Number.isFinite(Number(durationMinutes)) ? Number(durationMinutes) : 90);
      const safeMaxViolations = Math.max(1, Number(maxViolations) || 3);

      const remainingSeconds = existing
        ? existing.durationMinutes === safeDuration
          ? existing.remainingSeconds
          : safeDuration * 60
        : safeDuration * 60;

      const mergedShared = Array.from(
        new Set([
          ...(Array.isArray(existing?.sharedEmails) ? existing.sharedEmails : []),
          ...(Array.isArray(sharedEmails) ? sharedEmails : []),
        ]
          .map((e) => String(e || '').trim().toLowerCase())
          .filter((e) => e.includes('@')))
      );

      const nextStatus: 'scheduled' | 'active' | 'finished' =
        status === 'scheduled' || status === 'active' || status === 'finished'
          ? status
          : existing?.status || 'active';

      const nextFinalScorePolicy = normalizeFinalScorePolicy(
        finalScorePolicy !== undefined ? finalScorePolicy : existing?.finalScorePolicy
      );

      rooms[normalizedToken] = {
        token: normalizedToken,
        quizId: existing?.quizId || 'quiz-' + Date.now(),
        ownerId: existing?.ownerId || ctx.subjectId,
        ownerEmail: existing?.ownerEmail || ctx.email,
        sharedEmails: mergedShared,
        status: nextStatus,
        title: String(title || existing?.title || 'Asesmen Ujian Berbasis Komputer'),
        subject: String(subject || existing?.subject || 'Umum'),
        grade: String(grade || existing?.grade || 'Kelas VII'),
        totalQuestions: safeTotalQ,
        durationMinutes: safeDuration,
        remainingSeconds,
        maxViolations: safeMaxViolations,
        finalScorePolicy: nextFinalScorePolicy,
        waitingRoomEnabled: Boolean(waitingRoomEnabled),
        isExamStarted:
          isExamStarted !== undefined ? Boolean(isExamStarted) : !Boolean(waitingRoomEnabled),
        isActive: isActive !== undefined ? Boolean(isActive) : (existing?.isActive ?? true),
        expiryDateTime:
          expiryDateTime !== undefined ? String(expiryDateTime || '') : (existing?.expiryDateTime || ''),
        googleFormUrl: safeFormUrl.value,
        googleFormEditUrl: safeEditUrl.value,
        driveFolderUrl: safeDriveUrl.value,
        createdAt: existing?.createdAt || Date.now(),
        participants: existing?.participants || {},
        completedLocks: existing?.completedLocks || [],
        unlockedLocks: existing?.unlockedLocks || [],
        lastBroadcastAlert: existing?.lastBroadcastAlert ?? null,
      };

      persistRoomsNow();
      appendSecurityAuditLog({
        event: existing ? 'room_update' : 'room_create',
        outcome: 'success',
        actorEmail: ctx.email,
        actorRole: ctx.canonicalRole,
        actorId: ctx.subjectId,
        target: normalizedToken,
        ip: extractClientIp(req),
        statusCode: 200,
        details: { status: nextStatus, title: rooms[normalizedToken].title },
      });
      return res.json({ success: true, room: rooms[normalizedToken] });
    } catch (err: any) {
      const safeMsg = redactBootstrapSecrets(redactGeminiSecrets(String(err?.message || 'Internal error'), getServerGeminiApiKey()));
      console.error('Failed to upsert room:', safeMsg);
      return res.status(500).json({ success: false, message: 'Gagal menyimpan konfigurasi ruang ujian.' });
    }
  }
);

// API 5: Student Join / Ping / Violation Sync
app.post('/api/rooms/:token/student-sync', async (req: Request, res: Response) => {
  const token = req.params.token.toUpperCase();
  const room = rooms[token];
  if (!room) {
    return res.status(404).json({ success: false, message: 'Token tidak valid' });
  }
  if (room.status === 'finished') {
    return res.status(410).json({ success: false, finished: true, expired: true, message: 'Ujian telah diakhiri secara permanen oleh penyelenggara.' });
  }
  if (room.isActive === false) {
    return res.status(423).json({ success: false, paused: true, message: 'Token ujian sedang dijeda sementara oleh guru.' });
  }
  if (isRoomExpired(room)) {
    return res.status(410).json({ success: false, expired: true, message: 'Masa berlaku token ujian telah berakhir.' });
  }

  const {
    studentId,
    name,
    nisn,
    kelas,
    status,
    newViolation,
    score,
    totalScore,
    currentQuestionIndex,
    deviceId,
    deviceType,
    googleFormUrl,
    bypassDeviceLock,
  } = req.body || {};

  const teacherCtx = await resolveOptionalTeacherOrFirebaseContext(req);
  const rawStudentToken = extractStudentSessionToken(req);
  const studentSession = !teacherCtx ? await verifyStudentExamSessionToken(rawStudentToken) : null;

  let authoritativeSyncName = String(name || 'Siswa CBT').trim() || 'Siswa CBT';
  let authoritativeSyncNisn = String(nisn || '-').trim() || '-';
  let authoritativeSyncKelas = String(kelas || '-').trim() || '-';

  if (!teacherCtx) {
    if (!studentSession || (studentSession.token !== token && studentSession.token !== '*')) {
      return res.status(401).json({
        success: false,
        message: 'Sesi ujian siswa tidak valid atau telah berakhir. Silakan login ulang di portal ujian.',
      });
    }
    const cleanBodyNisn = String(nisn || '-').trim().toLowerCase();
    if (
      studentSession.nisn &&
      studentSession.nisn !== '-' &&
      cleanBodyNisn &&
      cleanBodyNisn !== '-' &&
      studentSession.nisn !== cleanBodyNisn
    ) {
      return res.status(403).json({
        success: false,
        message: 'Identitas NISN tidak sesuai dengan sesi ujian siswa yang terverifikasi.',
      });
    }
    const cleanBodyName = String(name || '').trim().toLowerCase();
    if (
      studentSession.studentName &&
      cleanBodyName &&
      cleanBodyName !== studentSession.studentName.trim().toLowerCase()
    ) {
      return res.status(403).json({
        success: false,
        message: 'Nama peserta tidak sesuai dengan sesi ujian siswa yang terverifikasi.',
      });
    }
    const cleanBodyDev = String(deviceId || '').trim().toLowerCase();
    if (studentSession.deviceId && cleanBodyDev && studentSession.deviceId !== cleanBodyDev) {
      return res.status(403).json({
        success: false,
        message: 'ID perangkat tidak sesuai dengan sesi ujian siswa yang terverifikasi.',
      });
    }

    const sessionNisnKey = String(studentSession.nisn || '').trim().toLowerCase();
    const sessionNameKey = String(studentSession.studentName || '').trim().toLowerCase();
    const regParticipant = examParticipants.find(
      (ep) =>
        (sessionNisnKey && sessionNisnKey !== '-' && ep.nisn.trim().toLowerCase() === sessionNisnKey) ||
        (sessionNameKey && ep.name.trim().toLowerCase() === sessionNameKey)
    );
    if (regParticipant && regParticipant.status === 'Nonaktif') {
      return res.status(423).json({
        success: false,
        disabled: true,
        message: `Akun peserta "${regParticipant.name}" sedang dinonaktifkan oleh pengawas.`,
      });
    }
    if (!regParticipant) {
      if (!persistedOpenExamPolicy.openExamModeEnabled) {
        return res.status(403).json({
          success: false,
          message:
            examParticipants.length === 0
              ? 'Daftar peserta ujian belum tersedia. Hubungi Admin atau Pengawas sekolah.'
              : 'Data peserta tidak ditemukan di Daftar Peserta Ujian.',
        });
      }
      if (
        !persistedOpenExamPolicy.openExamAccessCodeHash ||
        persistedOpenExamPolicy.allowedRoomTokens.length === 0 ||
        !persistedOpenExamPolicy.allowedRoomTokens.includes(token)
      ) {
        return res.status(403).json({
          success: false,
          message: `Token ujian "${token}" tidak diizinkan pada Mode Ujian Terbuka.`,
        });
      }
      if (
        !studentSession.openExamMode ||
        studentSession.openPolicyVersion !== persistedOpenExamPolicy.policyVersion
      ) {
        return res.status(403).json({
          success: false,
          message: 'Kebijakan Mode Ujian Terbuka telah diperbarui. Silakan verifikasi ulang untuk melanjutkan.',
        });
      }
    }

    if (regParticipant?.name) {
      authoritativeSyncName = regParticipant.name;
    } else if (studentSession.studentName) {
      authoritativeSyncName = studentSession.studentName;
    }
    if (regParticipant?.nisn && regParticipant.nisn !== '-') {
      authoritativeSyncNisn = regParticipant.nisn;
    } else if (studentSession.nisn && studentSession.nisn !== '-') {
      authoritativeSyncNisn = studentSession.nisn;
    }
    if (regParticipant?.kelas && regParticipant.kelas !== '-') {
      authoritativeSyncKelas = regParticipant.kelas;
    } else if (studentSession.kelas && studentSession.kelas !== '-') {
      authoritativeSyncKelas = studentSession.kelas;
    }
  }

  // Hanya guru/admin terautentikasi yang diizinkan mengabaikan device lock (mode pratinjau)
  const effectiveBypassDeviceLock = Boolean(bypassDeviceLock && teacherCtx !== null);

  if (!effectiveBypassDeviceLock && status !== 'selesai') {
    const existingLock = findMatchingDeviceLock(
      token,
      room,
      deviceId,
      authoritativeSyncNisn,
      googleFormUrl
    );
    if (existingLock) {
      return res.json({
        success: true,
        alreadyCompleted: true,
        lockInfo: existingLock,
        roomRemainingSeconds: room.remainingSeconds,
        isExamStarted: room.isExamStarted,
        room: sanitizeVerifiedStudentRoomView(room),
      });
    }
  }

  let participant = room.participants[studentId];

  if (participant && !teacherCtx && studentSession) {
    const existingNisn = String(participant.nisn || '').trim().toLowerCase();
    const sessionNisn = String(studentSession.nisn || '').trim().toLowerCase();
    const existingDev = String(participant.deviceId || '').trim().toLowerCase();
    const sessionDev = String(studentSession.deviceId || '').trim().toLowerCase();
    const nisnMismatch =
      Boolean(existingNisn && existingNisn !== '-' && sessionNisn && sessionNisn !== '-') &&
      existingNisn !== sessionNisn;
    const devMismatch =
      Boolean(existingDev && sessionDev) && existingDev !== sessionDev;
    if (nisnMismatch || devMismatch) {
      return res.status(403).json({
        success: false,
        message: 'Anda tidak memiliki hak akses untuk mengubah data sesi peserta lain.',
      });
    }
  }

  if (!participant) {
    participant = {
      id: studentId,
      name: authoritativeSyncName,
      nisn: authoritativeSyncNisn,
      kelas: authoritativeSyncKelas,
      token: token,
      status: room.waitingRoomEnabled && !room.isExamStarted ? 'ruang_tunggu' : 'mengerjakan',
      startedAt: Date.now(),
      lastPing: Date.now(),
      violationsCount: 0,
      violationsLog: [],
      currentQuestionIndex: 1,
      deviceId: deviceId ? String(deviceId) : undefined,
      deviceType: deviceType ? String(deviceType) : undefined,
    };
    room.participants[studentId] = participant;
  } else if (!teacherCtx) {
    participant.name = authoritativeSyncName;
    if (authoritativeSyncNisn && authoritativeSyncNisn !== '-') {
      participant.nisn = authoritativeSyncNisn;
    }
    if (authoritativeSyncKelas && authoritativeSyncKelas !== '-') {
      participant.kelas = authoritativeSyncKelas;
    }
  }

  const clientIp = extractClientIp(req);
  const clientUa = String(req.headers['user-agent'] || '');

  // Update ping and data
  participant.lastPing = Date.now();
  if (deviceId) participant.deviceId = String(deviceId);
  if (deviceType) participant.deviceType = String(deviceType);
  if (participant.deviceId) {
    participant.deviceCode = formatServerDeviceCode(participant.deviceId, participant.deviceType);
  }
  if (req.body.osName) participant.osName = String(req.body.osName);
  else if (!participant.osName && clientUa) participant.osName = detectServerOsName(clientUa);
  if (req.body.browserName) participant.browserName = String(req.body.browserName);
  else if (!participant.browserName && clientUa) participant.browserName = detectServerBrowserName(clientUa);
  if (req.body.screenResolution) participant.screenResolution = String(req.body.screenResolution);
  if (clientIp && clientIp !== '-') participant.ipAddress = clientIp;
  if (currentQuestionIndex !== undefined) participant.currentQuestionIndex = currentQuestionIndex;
  if (teacherCtx) {
    if (teacherCtx.canonicalRole !== 'Pengawas') {
      if (score !== undefined) participant.score = score;
      if (totalScore !== undefined) participant.totalScore = totalScore;
    }
  } else {
    const idCandidates = [
      String(authoritativeSyncNisn || '').trim().toLowerCase(),
      String(studentSession?.sub || '').trim().toLowerCase(),
    ].filter((v) => v && v !== '-');
    const roomPolicy = normalizeFinalScorePolicy(room.finalScorePolicy);
    let authoritativeScoreRecord: GradedResultPayload | undefined;
    try {
      authoritativeScoreRecord = await getEffectiveAttemptForStudentFromFirestore({
        examId: token,
        identityCandidates: idCandidates,
        finalScorePolicy: roomPolicy,
      });
    } catch {
      authoritativeScoreRecord = undefined;
    }
    if (!authoritativeScoreRecord) {
      let serverAttemptEntry: LocalAttemptLedgerEntry | undefined;
      for (const cand of idCandidates) {
        const hit = gradedAttemptLedger[`${cand}::${token}`];
        if (hit) {
          serverAttemptEntry = hit;
          break;
        }
      }
      authoritativeScoreRecord =
        serverAttemptEntry?.effectiveResult ||
        (serverAttemptEntry?.attempts && serverAttemptEntry.attempts.length > 0
          ? selectEffectiveAttempt(serverAttemptEntry.attempts, roomPolicy)
          : undefined) ||
        serverAttemptEntry?.lastResult;
    }
    if (authoritativeScoreRecord) {
      participant.score = authoritativeScoreRecord.score;
      participant.totalScore = authoritativeScoreRecord.maxScore;
    }
  }
  enrichParticipantRoomInfo(participant);

  if (newViolation && typeof newViolation === 'object') {
    type AllowedViolationType =
      | 'Pindah Tab'
      | 'Keluar Fullscreen'
      | 'Split Screen / Resize'
      | 'Aplikasi Mengambang'
      | 'Kombinasi Tombol Dilarang';
    const rawVType = String(newViolation.type || '').trim();
    const safeVType: AllowedViolationType =
      rawVType === 'Keluar Fullscreen'
        ? 'Keluar Fullscreen'
        : rawVType === 'Split Screen / Resize' || rawVType === 'Split Screen'
          ? 'Split Screen / Resize'
          : rawVType === 'Aplikasi Mengambang'
            ? 'Aplikasi Mengambang'
            : rawVType === 'Kombinasi Tombol Dilarang' || rawVType === 'Shortcut Terlarang'
              ? 'Kombinasi Tombol Dilarang'
              : 'Pindah Tab';
    const rawPenalty = Number(newViolation.penaltySeconds);
    const safePenalty = Number.isFinite(rawPenalty) ? Math.max(0, Math.min(300, Math.round(rawPenalty))) : 10;

    participant.violationsCount += 1;
    if (!Array.isArray(participant.violationsLog)) participant.violationsLog = [];
    participant.violationsLog.push({
      id: 'v-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      timestamp: Date.now(),
      type: safeVType,
      penaltySeconds: safePenalty,
    });
    if (participant.violationsLog.length > 200) {
      participant.violationsLog = participant.violationsLog.slice(-200);
    }

    if (participant.violationsCount >= room.maxViolations) {
      participant.status = 'diblokir';
    }
  }

  const validStudentStatuses = new Set(['ruang_tunggu', 'mengerjakan', 'terputus', 'selesai']);
  if (status && validStudentStatuses.has(String(status))) {
    if (teacherCtx) {
      participant.status = status;
    } else if (participant.status !== 'diblokir' && participant.status !== 'selesai') {
      participant.status =
        room.waitingRoomEnabled && !room.isExamStarted && status !== 'selesai'
          ? 'ruang_tunggu'
          : status;
    }
  }

  // Lock device + identity when exam is submitted
  if (status === 'selesai' && !effectiveBypassDeviceLock) {
    const cleanDevice = String(deviceId || participant.deviceId || '').trim().toLowerCase();
    const lockRecord: ExamDeviceLockRecord = {
      token,
      googleFormUrl: googleFormUrl || room.googleFormUrl || '',
      deviceId: cleanDevice,
      nisn: String(participant.nisn || authoritativeSyncNisn || '-').trim(),
      studentName: String(participant.name || authoritativeSyncName || 'Siswa CBT').trim(),
      completedAt: Date.now(),
    };
    if (!room.completedLocks) room.completedLocks = [];
    const alreadyInRoom = room.completedLocks.some(
      (l) =>
        (cleanDevice && l.deviceId.toLowerCase() === cleanDevice) ||
        (lockRecord.nisn !== '-' && l.nisn.toLowerCase() === lockRecord.nisn.toLowerCase())
    );
    if (!alreadyInRoom && cleanDevice) {
      room.completedLocks.push(lockRecord);
    }
    const formKey = normalizeFormLinkKey(lockRecord.googleFormUrl);
    if (formKey && cleanDevice) {
      const alreadyInForm = completedFormLocks.some(
        (l) =>
          normalizeFormLinkKey(l.googleFormUrl) === formKey &&
          l.deviceId.toLowerCase() === cleanDevice
      );
      if (!alreadyInForm) {
        completedFormLocks.push(lockRecord);
      }
    }
  }

  if (participant.deviceId) {
    upsertStudentDeviceLogin({
      studentId: participant.id,
      studentName: participant.name,
      nisn: participant.nisn,
      kelas: participant.kelas,
      token,
      deviceId: participant.deviceId,
      deviceType: participant.deviceType,
      osName: participant.osName,
      browserName: participant.browserName,
      screenResolution: participant.screenResolution,
      ipAddress: clientIp,
      userAgent: clientUa,
      status: participant.status,
      violationsCount: participant.violationsCount,
      isDeviceLocked: status === 'selesai' && !effectiveBypassDeviceLock ? true : undefined,
      lockedAt: status === 'selesai' && !effectiveBypassDeviceLock ? Date.now() : undefined,
    });
  }

  const responseWarning = participant.warningMessage || room.lastBroadcastAlert || null;
  // Clear warning after delivered
  if (participant.warningMessage) participant.warningMessage = null;

  schedulePersistRooms(status === 'selesai' || newViolation ? 100 : 2000);

  return res.json({
    success: true,
    participant,
    roomRemainingSeconds: room.remainingSeconds,
    isExamStarted: room.isExamStarted,
    warningMessage: responseWarning,
    isBlocked: participant.status === 'diblokir',
    room: sanitizeVerifiedStudentRoomView(room),
  });
});

// API 6: Teacher Actions (Peringatan, Izinkan Ulang, Perpanjang Waktu)
app.post(
  '/api/rooms/:token/actions',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel', 'Pengawas'),
  async (req: AuthenticatedRequest, res: Response) => {
    const token = req.params.token.toUpperCase();
    const room = rooms[token];
    if (!room) {
      return res.status(404).json({ success: false, message: 'Room tidak ditemukan' });
    }
    if (!canAccessRoom(req.authContext, room)) {
      return res.status(403).json({
        success: false,
        message: 'Anda tidak memiliki hak akses untuk mengontrol ruang ujian ini.',
      });
    }
    if (room.status === 'finished' && !req.authContext?.isPrimaryAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Sesi ujian telah selesai (finished) dan dikunci; hanya Administrator Utama yang dapat mengubahnya.',
      });
    }

    const { action, studentId, studentIds, message, addMinutes } = req.body;

    if (action === 'send_warning') {
      const safeRawMsg =
        typeof message === 'string' && message.trim()
          ? message.trim().slice(0, 300)
          : '';
      const msg = safeRawMsg || 'Peringatan Pengawas: Fokus pada lembar ujian Anda!';
      if (Array.isArray(studentIds) && studentIds.length > 0) {
        for (const sid of studentIds) {
          if (sid && room.participants[sid]) {
            room.participants[sid].warningMessage = msg;
          }
        }
      } else if (studentId && room.participants[studentId]) {
        room.participants[studentId].warningMessage = msg;
      } else {
        room.lastBroadcastAlert = safeRawMsg || 'Peringatan Umum Pengawas: Tetap tertib dalam mengerjakan ujian!';
      }
      persistRoomsNow();
      return res.json({ success: true, message: 'Peringatan berhasil dikirim.' });
    }

    if (action === 'reset_unblock' || action === 'reset_device_lock') {
      const targetDeviceId = String(req.body.deviceId || '').trim().toLowerCase();
      const targetNisn = String(req.body.nisn || '').trim().toLowerCase();

      if (studentId && room.participants[studentId]) {
        const p = room.participants[studentId];
        const pDevice = (p.deviceId || targetDeviceId || '').toLowerCase();
        const pNisn = (p.nisn || targetNisn || '').toLowerCase();

        if (room.completedLocks) {
          room.completedLocks = room.completedLocks.filter(
            (l) =>
              !(
                (pDevice && l.deviceId.toLowerCase() === pDevice) ||
                (pNisn && pNisn !== '-' && l.nisn.toLowerCase() === pNisn)
              )
          );
        }

        for (let i = completedFormLocks.length - 1; i >= 0; i--) {
          const l = completedFormLocks[i];
          if (
            (pDevice && l.deviceId.toLowerCase() === pDevice) ||
            (pNisn && pNisn !== '-' && l.nisn.toLowerCase() === pNisn)
          ) {
            completedFormLocks.splice(i, 1);
          }
        }

        p.status = 'mengerjakan';
        p.violationsCount = 0;
        p.lastPing = Date.now();
        if (!room.unlockedLocks) room.unlockedLocks = [];
        const ledgerForStudent =
          (pNisn && pNisn !== '-' ? gradedAttemptLedger[`${pNisn}::${token}`] : undefined) ||
          (pDevice ? gradedAttemptLedger[`${pDevice}::${token}`] : undefined);
        const unlockTs = Math.max(Date.now(), (ledgerForStudent?.lastSubmittedAtMs || 0) + 1);
        room.unlockedLocks.push({ deviceId: pDevice, nisn: pNisn, unlockedAt: unlockTs });
        for (const rec of studentDeviceLogins) {
          if (
            rec.token.toUpperCase() === token &&
            ((pDevice && rec.deviceId.toLowerCase() === pDevice) ||
              (pNisn && pNisn !== '-' && rec.nisn.toLowerCase() === pNisn))
          ) {
            rec.isDeviceLocked = false;
            rec.lockedAt = undefined;
            rec.violationsCount = 0;
            if (rec.status === 'diblokir' || rec.status === 'selesai') {
              rec.status = 'mengerjakan';
            }
          }
        }
        try {
          await recordStudentUnlockInFirestore({
            examId: token,
            deviceId: pDevice,
            nisn: pNisn,
            unlockedAt: unlockTs,
          });
        } catch (storeErr) {
          if (storeErr instanceof FirestoreStoreError) {
            return res.status(storeErr.httpStatus).json({
              success: false,
              code: storeErr.code,
              message: storeErr.message,
            });
          }
          throw storeErr;
        }
        persistDeviceLoginsNow();
        persistRoomsNow();
        appendSecurityAuditLog({
          event: 'room_reset_unblock',
          outcome: 'success',
          actorEmail: req.authContext?.email,
          actorRole: req.authContext?.canonicalRole,
          actorId: req.authContext?.subjectId,
          target: token,
          ip: extractClientIp(req),
          statusCode: 200,
          details: { studentId, studentName: p.name },
        });
        return res.json({
          success: true,
          message: `Akses & kunci perangkat untuk ${p.name} berhasil dibuka ulang.`,
        });
      }

      if (targetDeviceId || targetNisn) {
        if (room.completedLocks) {
          room.completedLocks = room.completedLocks.filter(
            (l) =>
              !(
                (targetDeviceId && l.deviceId.toLowerCase() === targetDeviceId) ||
                (targetNisn && targetNisn !== '-' && l.nisn.toLowerCase() === targetNisn)
              )
          );
        }
        for (let i = completedFormLocks.length - 1; i >= 0; i--) {
          const l = completedFormLocks[i];
          if (
            (targetDeviceId && l.deviceId.toLowerCase() === targetDeviceId) ||
            (targetNisn && targetNisn !== '-' && l.nisn.toLowerCase() === targetNisn)
          ) {
            completedFormLocks.splice(i, 1);
          }
        }
        if (!room.unlockedLocks) room.unlockedLocks = [];
        const ledgerForTarget =
          (targetNisn && targetNisn !== '-' ? gradedAttemptLedger[`${targetNisn}::${token}`] : undefined) ||
          (targetDeviceId ? gradedAttemptLedger[`${targetDeviceId}::${token}`] : undefined);
        const targetUnlockTs = Math.max(Date.now(), (ledgerForTarget?.lastSubmittedAtMs || 0) + 1);
        room.unlockedLocks.push({
          deviceId: targetDeviceId,
          nisn: targetNisn,
          unlockedAt: targetUnlockTs,
        });
        try {
          await recordStudentUnlockInFirestore({
            examId: token,
            deviceId: targetDeviceId,
            nisn: targetNisn,
            unlockedAt: targetUnlockTs,
          });
        } catch (storeErr) {
          if (storeErr instanceof FirestoreStoreError) {
            return res.status(storeErr.httpStatus).json({
              success: false,
              code: storeErr.code,
              message: storeErr.message,
            });
          }
          throw storeErr;
        }
        persistRoomsNow();
        appendSecurityAuditLog({
          event: 'room_reset_device_lock',
          outcome: 'success',
          actorEmail: req.authContext?.email,
          actorRole: req.authContext?.canonicalRole,
          actorId: req.authContext?.subjectId,
          target: token,
          ip: extractClientIp(req),
          statusCode: 200,
          details: { targetDeviceId, targetNisn },
        });
        return res.json({ success: true, message: 'Kunci perangkat berhasil di-reset.' });
      }

      return res.status(400).json({ success: false, message: 'Siswa atau perangkat tidak ditemukan' });
    }

    if (action === 'extend_time') {
      const rawMins = addMinutes === undefined ? 15 : Number(addMinutes);
      if (!Number.isFinite(rawMins) || rawMins < 1 || rawMins > 180) {
        return res.status(400).json({
          success: false,
          message: 'Tambahan waktu harus berupa angka antara 1 hingga 180 menit.',
        });
      }
      const mins = Math.round(rawMins);
      room.durationMinutes = Math.max(1, room.durationMinutes + mins);
      room.remainingSeconds = Math.max(0, room.remainingSeconds + mins * 60);
      persistRoomsNow();
      appendSecurityAuditLog({
        event: 'room_extend_time',
        outcome: 'success',
        actorEmail: req.authContext?.email,
        actorRole: req.authContext?.canonicalRole,
        actorId: req.authContext?.subjectId,
        target: token,
        ip: extractClientIp(req),
        statusCode: 200,
        details: { addedMinutes: mins, durationMinutes: room.durationMinutes },
      });
      return res.json({ success: true, remainingSeconds: room.remainingSeconds, durationMinutes: room.durationMinutes });
    }

    if (action === 'set_duration') {
      const rawMins = Number(req.body.durationMinutes);
      const newMins = Number.isFinite(rawMins) ? Math.max(1, Math.min(600, Math.round(rawMins))) : room.durationMinutes;
      room.durationMinutes = newMins;
      room.remainingSeconds = newMins * 60;
      persistRoomsNow();
      return res.json({
        success: true,
        durationMinutes: room.durationMinutes,
        remainingSeconds: room.remainingSeconds,
      });
    }

    if (action === 'start_exam') {
      if (req.body.durationMinutes !== undefined) {
        const rawMins = Number(req.body.durationMinutes);
        if (Number.isFinite(rawMins) && rawMins >= 1) {
          const newMins = Math.min(600, Math.round(rawMins));
          room.durationMinutes = newMins;
          room.remainingSeconds = newMins * 60;
        }
      }
      room.isExamStarted = true;
      room.status = 'active';
      for (const sid in room.participants) {
        if (room.participants[sid].status === 'ruang_tunggu') {
          room.participants[sid].status = 'mengerjakan';
        }
      }
      persistRoomsNow();
      return res.json({
        success: true,
        isExamStarted: true,
        durationMinutes: room.durationMinutes,
        remainingSeconds: room.remainingSeconds,
      });
    }

    if (action === 'pause_exam') {
      room.isExamStarted = false;
      persistRoomsNow();
      return res.json({ success: true, isExamStarted: false });
    }

    if (action === 'set_exam_started') {
      room.isExamStarted = Boolean(req.body.isExamStarted);
      if (room.isExamStarted) {
        room.status = 'active';
        for (const sid in room.participants) {
          if (room.participants[sid].status === 'ruang_tunggu') {
            room.participants[sid].status = 'mengerjakan';
          }
        }
      }
      persistRoomsNow();
      return res.json({ success: true, isExamStarted: room.isExamStarted });
    }

    if (action === 'set_active') {
      room.isActive = Boolean(req.body.isActive);
      persistRoomsNow();
      return res.json({ success: true, isActive: room.isActive });
    }

    if (action === 'set_final_score_policy') {
      if (req.authContext?.canonicalRole === 'Pengawas') {
        return res.status(403).json({
          success: false,
          message: 'Pengawas tidak memiliki hak akses untuk mengubah kebijakan penilaian ujian.',
        });
      }
      const rawPolicy = req.body?.finalScorePolicy ?? req.body?.policy;
      if (rawPolicy !== 'highest' && rawPolicy !== 'latest' && rawPolicy !== 'first') {
        return res.status(400).json({
          success: false,
          message: 'Kebijakan nilai final tidak valid. Gunakan: highest, latest, atau first.',
        });
      }
      const nextPolicy = normalizeFinalScorePolicy(rawPolicy);
      room.finalScorePolicy = nextPolicy;

      try {
        const fsPolicyResult = await updateExamPolicyInFirestore({
          examId: token,
          finalScorePolicy: nextPolicy,
        });
        for (const selected of fsPolicyResult.updatedEffectiveResults) {
          const studentCodeLower = String(selected.studentCode || '').trim().toLowerCase();
          for (const p of Object.values(room.participants)) {
            const pNisn = String(p.nisn || '').trim().toLowerCase();
            if (pNisn && pNisn !== '-' && pNisn === studentCodeLower) {
              p.score = selected.score;
              p.totalScore = selected.maxScore;
            }
          }
        }
      } catch (storeErr) {
        if (storeErr instanceof FirestoreStoreError) {
          return res.status(storeErr.httpStatus).json({
            success: false,
            code: storeErr.code,
            message: storeErr.message,
          });
        }
        throw storeErr;
      }

      let ledgerUpdated = false;
      for (const [lKey, entry] of Object.entries(gradedAttemptLedger)) {
        if (!lKey.endsWith(`::${token}`)) continue;
        const attempts =
          Array.isArray(entry.attempts) && entry.attempts.length > 0
            ? entry.attempts
            : entry.lastResult
              ? [entry.lastResult]
              : [];
        if (attempts.length === 0) continue;
        const selected = selectEffectiveAttempt(attempts, nextPolicy);
        if (selected) {
          entry.effectiveResult = { ...selected, finalScorePolicy: nextPolicy };
          ledgerUpdated = true;
          const studentCodeLower = String(selected.studentCode || '').trim().toLowerCase();
          for (const p of Object.values(room.participants)) {
            const pNisn = String(p.nisn || '').trim().toLowerCase();
            if (pNisn && pNisn !== '-' && pNisn === studentCodeLower) {
              p.score = selected.score;
              p.totalScore = selected.maxScore;
            }
          }
        }
      }

      persistRoomsNow();
      if (ledgerUpdated) {
        persistPendingExamResultsNow();
      }
      return res.json({
        success: true,
        finalScorePolicy: nextPolicy,
        room: enrichRoomParticipants(room),
      });
    }

    if (action === 'finish_exam') {
      if (req.authContext?.canonicalRole === 'Pengawas') {
        return res.status(403).json({
          success: false,
          message: 'Pengawas tidak memiliki hak akses untuk mengakhiri permanen status ujian.',
        });
      }
      room.status = 'finished';
      room.isExamStarted = false;
      persistRoomsNow();
      appendSecurityAuditLog({
        event: 'room_finish_exam',
        outcome: 'success',
        actorEmail: req.authContext?.email,
        actorRole: req.authContext?.canonicalRole,
        actorId: req.authContext?.subjectId,
        target: token,
        ip: extractClientIp(req),
        statusCode: 200,
      });
      return res.json({ success: true, status: room.status });
    }

    return res.status(400).json({ success: false, message: 'Aksi tidak dikenal' });
  }
);

// API 7: Get All Rooms for Teacher Dashboard (scoped by ownership/sharedEmails/role)
app.get(
  '/api/rooms',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel', 'Pengawas'),
  (req: AuthenticatedRequest, res: Response) => {
    const enrichedRooms = Object.values(rooms)
      .filter((r) => canAccessRoom(req.authContext, r))
      .map((r) => enrichRoomParticipants(r));
    return res.json({ success: true, rooms: enrichedRooms });
  }
);

// Public Student Portal summary of active, non-expired rooms (omits participants & private edit URLs)
app.get('/api/portal/rooms', (_req: Request, res: Response) => {
  const now = Date.now();
  const requiresAccessCode = doesRoomRequireAccessCode();
  const activeRooms = Object.values(rooms)
    .filter((r) => {
      if (!r || !r.token || r.isActive === false || r.status === 'finished') return false;
      if (r.expiryDateTime) {
        const exp = new Date(r.expiryDateTime).getTime();
        if (Number.isFinite(exp) && exp > 0 && now > exp) return false;
      }
      return true;
    })
    .map((r) => ({
      token: r.token,
      title: r.title,
      subject: r.subject,
      grade: r.grade,
      isActive: r.isActive !== false,
      expiryDateTime: r.expiryDateTime || '',
      hasRegistry: examParticipants.length > 0,
      participantRegistryRequired: !persistedOpenExamPolicy.openExamModeEnabled,
      openExamModeEnabled: persistedOpenExamPolicy.openExamModeEnabled,
      requiresAccessCode,
    }));
  return res.json({
    success: true,
    hasRegistry: examParticipants.length > 0,
    participantRegistryRequired: !persistedOpenExamPolicy.openExamModeEnabled,
    openExamModeEnabled: persistedOpenExamPolicy.openExamModeEnabled,
    requiresAccessCode,
    rooms: activeRooms,
  });
});

// API 7a: Synchronize persisted client tokens with server rooms (scoped & non-destructive for Pengawas)
app.post(
  '/api/rooms/sync',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel', 'Pengawas'),
  (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const replaceAll = Boolean(req.body?.replaceAll);
    const incoming = Array.isArray(req.body?.tokens) ? req.body.tokens : [];

    if (ctx.canonicalRole === 'Pengawas') {
      if (replaceAll) {
        return res.status(403).json({
          success: false,
          message: 'Pengawas tidak memiliki hak akses untuk menghapus atau mengganti seluruh ruang ujian.',
        });
      }
      return res.json({
        success: true,
        rooms: Object.values(rooms).filter((r) => canAccessRoom(ctx, r)),
      });
    }

    let mutated = false;
    const keepSet = new Set<string>();
    for (const item of incoming) {
      if (!item || typeof item !== 'object' || !item.token) continue;
      const tok = String(item.token).trim().toUpperCase();
      if (!tok) continue;
      keepSet.add(tok);

      const existing = rooms[tok];
      if (existing) {
        if (!canMutateRoom(ctx, existing)) continue;
        existing.title = String(item.quizTitle || item.title || existing.title || 'Ujian CBT');
        existing.subject = String(item.subject || existing.subject || 'Umum');
        existing.grade = String(item.grade || existing.grade || 'SMP');
        existing.totalQuestions = Math.max(
          0,
          Number.isFinite(Number(item.totalQuestions))
            ? Number(item.totalQuestions)
            : existing.totalQuestions
        );
        existing.maxViolations = Math.max(1, Number(item.maxViolations ?? existing.maxViolations) || 3);
        existing.waitingRoomEnabled =
          item.waitingRoomEnabled !== undefined ? Boolean(item.waitingRoomEnabled) : existing.waitingRoomEnabled;
        existing.isExamStarted =
          item.isExamStarted !== undefined ? Boolean(item.isExamStarted) : existing.isExamStarted;
        if (item.isActive !== undefined) existing.isActive = Boolean(item.isActive);
        if (item.expiryDateTime !== undefined) existing.expiryDateTime = String(item.expiryDateTime || '');
        if (item.durationMinutes !== undefined && Number.isFinite(Number(item.durationMinutes))) {
          const nextDur = Math.max(0, Number(item.durationMinutes));
          if (existing.durationMinutes !== nextDur) {
            existing.durationMinutes = nextDur;
            existing.remainingSeconds = nextDur * 60;
          }
        }
        if (item.googleFormUrl !== undefined) {
          const checkForm = validateSafeHttpUrlOrEmpty(item.googleFormUrl, 'Google Form');
          if (checkForm.ok) existing.googleFormUrl = checkForm.value;
        }
        if (item.googleFormEditUrl !== undefined) {
          const checkEdit = validateSafeHttpUrlOrEmpty(item.googleFormEditUrl, 'Editor Google Form');
          if (checkEdit.ok) existing.googleFormEditUrl = checkEdit.value;
        }
        if (item.driveFolderUrl !== undefined) {
          const checkDrive = validateSafeHttpUrlOrEmpty(item.driveFolderUrl, 'Folder Google Drive');
          if (checkDrive.ok) existing.driveFolderUrl = checkDrive.value || existing.driveFolderUrl;
        }
        if (item.finalScorePolicy !== undefined) {
          existing.finalScorePolicy = normalizeFinalScorePolicy(item.finalScorePolicy);
        } else if (!existing.finalScorePolicy) {
          existing.finalScorePolicy = 'highest';
        }
        if (!existing.ownerEmail) existing.ownerEmail = ctx.email;
        if (!existing.ownerId) existing.ownerId = ctx.subjectId;
        mutated = true;
      } else {
        const dur =
          item.durationMinutes !== undefined && Number.isFinite(Number(item.durationMinutes))
            ? Math.max(0, Number(item.durationMinutes))
            : 90;
        const totalQ =
          item.totalQuestions !== undefined && Number.isFinite(Number(item.totalQuestions))
            ? Math.max(0, Number(item.totalQuestions))
            : 0;
        const safeNewForm = validateSafeHttpUrlOrEmpty(item.googleFormUrl, 'Google Form');
        const safeNewEdit = validateSafeHttpUrlOrEmpty(item.googleFormEditUrl, 'Editor Google Form');
        const safeNewDrive = validateSafeHttpUrlOrEmpty(item.driveFolderUrl || 'https://drive.google.com', 'Folder Google Drive');
        rooms[tok] = {
          token: tok,
          quizId: String(item.quizId || 'quiz-' + tok),
          ownerId: ctx.subjectId,
          ownerEmail: ctx.email,
          sharedEmails: [],
          status: 'active',
          title: String(item.quizTitle || item.title || 'Ujian CBT'),
          subject: String(item.subject || 'Umum'),
          grade: String(item.grade || 'SMP'),
          totalQuestions: totalQ,
          durationMinutes: dur,
          remainingSeconds: dur * 60,
          maxViolations: Math.max(1, Number(item.maxViolations) || 3),
          finalScorePolicy: normalizeFinalScorePolicy(item.finalScorePolicy),
          waitingRoomEnabled: Boolean(item.waitingRoomEnabled),
          isExamStarted: item.isExamStarted !== undefined ? Boolean(item.isExamStarted) : !Boolean(item.waitingRoomEnabled),
          isActive: item.isActive !== undefined ? Boolean(item.isActive) : true,
          expiryDateTime: item.expiryDateTime ? String(item.expiryDateTime) : '',
          googleFormUrl: safeNewForm.ok ? safeNewForm.value : '',
          googleFormEditUrl: safeNewEdit.ok ? safeNewEdit.value : '',
          driveFolderUrl: safeNewDrive.ok ? safeNewDrive.value : 'https://drive.google.com',
          createdAt: Number(item.createdAt) || Date.now(),
          participants: {},
          completedLocks: [],
          unlockedLocks: [],
          lastBroadcastAlert: null,
        };
        mutated = true;
      }
    }

    // Only prune rooms that caller has permission to mutate when explicitly instructed
    if (replaceAll && keepSet.size > 0) {
      for (const existingKey of Object.keys(rooms)) {
        if (!keepSet.has(existingKey) && canMutateRoom(ctx, rooms[existingKey])) {
          delete rooms[existingKey];
          mutated = true;
        }
      }
    }

    if (mutated) {
      persistRoomsNow();
    }

    return res.json({
      success: true,
      rooms: Object.values(rooms).filter((r) => canAccessRoom(ctx, r)),
    });
  }
);

// API 7b: Delete a single Live Exam Room / Token
app.delete(
  '/api/rooms/:token',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  (req: AuthenticatedRequest, res: Response) => {
    const token = req.params.token.toUpperCase();
    const existing = rooms[token];
    if (existing && !canMutateRoom(req.authContext, existing)) {
      return res.status(403).json({
        success: false,
        message: 'Anda tidak memiliki izin untuk menghapus ruang ujian ini.',
      });
    }
    if (existing) {
      delete rooms[token];
    }
    for (let i = completedFormLocks.length - 1; i >= 0; i--) {
      if (completedFormLocks[i].token.toUpperCase() === token) {
        completedFormLocks.splice(i, 1);
      }
    }
    persistRoomsNow();
    appendSecurityAuditLog({
      event: 'room_delete',
      outcome: 'success',
      actorEmail: req.authContext?.email,
      actorRole: req.authContext?.canonicalRole,
      actorId: req.authContext?.subjectId,
      target: token,
      ip: extractClientIp(req),
      statusCode: 200,
    });
    return res.json({ success: true, deletedToken: token });
  }
);

// API 8: Clear Data & Reset Logs / Live Sessions / Rooms (Primary Admin Exclusive)
app.post('/api/admin/clear-data', requireAuth, requirePrimaryAdmin, async (req: Request, res: Response) => {
  const rateKey = `admin-clear-data:${extractClientIp(req)}`;
  const rate = await checkAndConsumeRateLimit(rateKey, 20, 15 * 60 * 1000);
  if (!rate.allowed) {
    return sendRateLimitRejection(
      res,
      rate,
      `Terlalu banyak permintaan pembersihan data admin. Coba lagi dalam ${rate.retryAfterSec} detik.`
    );
  }
  const scope = String(req.body?.scope || 'live_sessions');
  const clearRooms = Boolean(req.body?.clearRooms);
  const activeTokens = Array.isArray(req.body?.activeTokens)
    ? new Set(req.body.activeTokens.map((t: unknown) => String(t).toUpperCase()))
    : null;

  if (scope === 'violations') {
    for (const tokenKey of Object.keys(rooms)) {
      const room = rooms[tokenKey];
      for (const sid of Object.keys(room.participants || {})) {
        const p = room.participants[sid];
        p.violationsCount = 0;
        p.violationsLog = [];
        if (p.status === 'diblokir') {
          p.status = 'mengerjakan';
        }
      }
    }
  }

  if (scope === 'live_sessions') {
    for (const tokenKey of Object.keys(rooms)) {
      if (clearRooms || (activeTokens && !activeTokens.has(tokenKey))) {
        delete rooms[tokenKey];
      } else {
        rooms[tokenKey].participants = {};
        rooms[tokenKey].completedLocks = [];
        rooms[tokenKey].unlockedLocks = [];
        rooms[tokenKey].lastBroadcastAlert = null;
      }
    }
    completedFormLocks.splice(0, completedFormLocks.length);
    studentDeviceLogins = [];
    persistDeviceLoginsNow();
  }

  if (scope === 'tokens' || scope === 'all') {
    for (const tokenKey of Object.keys(rooms)) {
      delete rooms[tokenKey];
    }
    completedFormLocks.splice(0, completedFormLocks.length);
    studentDeviceLogins = [];
    persistDeviceLoginsNow();
    if (scope === 'all') {
      pendingExamResults = [];
      persistPendingExamResultsNow();
    }
  }

  if (scope === 'restore') {
    for (const tokenKey of Object.keys(rooms)) {
      delete rooms[tokenKey];
    }
    completedFormLocks.splice(0, completedFormLocks.length);
    studentDeviceLogins = [];
    persistDeviceLoginsNow();
    const seeded = createInitialSeededRooms();
    for (const [k, v] of Object.entries(seeded)) {
      rooms[k] = v;
    }
  }

  persistRoomsNow();
  appendSecurityAuditLog({
    event: 'admin_clear_data',
    outcome: 'success',
    actorEmail: (req as AuthenticatedRequest).authContext?.email,
    actorRole: (req as AuthenticatedRequest).authContext?.canonicalRole,
    actorId: (req as AuthenticatedRequest).authContext?.subjectId,
    ip: extractClientIp(req),
    statusCode: 200,
    details: { scope, clearRooms },
  });
  return res.json({ success: true, scope, roomsCount: Object.keys(rooms).length });
});

// ==========================================================
// Student Login & Computer / Laptop Device ID Monitor API
// ==========================================================
function isTimingSafeEqualText(a: string, b: string): boolean {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

app.post('/api/student-login', async (req: Request, res: Response) => {
  const clientIp = extractClientIp(req);
  const rateKey = `student-login:${clientIp}`;
  const body = req.body || {};
  const cleanName = String(body.name || body.studentName || '').trim();
  const cleanNisn = String(body.nisn || '').trim();
  const cleanKelas = String(body.kelas || '-').trim() || '-';
  const cleanToken = String(body.token || '').trim().toUpperCase();
  const cleanDeviceId = String(body.deviceId || '').trim().toLowerCase();
  const enteredCode = normalizeParticipantAccessCode(body.accessCode);

  const rate = await checkStudentAuthRateLimits({
    ipKey: rateKey,
    ipMax: 20,
    nisn: cleanNisn,
    token: cleanToken,
    deviceId: cleanDeviceId,
    windowMs: 5 * 60 * 1000,
  });
  if (!rate.allowed) {
    return sendRateLimitRejection(
      res,
      rate,
      `Terlalu banyak percobaan login peserta. Silakan coba lagi dalam ${rate.retryAfterSec} detik.`
    );
  }

  if (!cleanName || !cleanNisn || cleanNisn === '-' || !cleanToken || !cleanDeviceId) {
    return res.status(400).json({
      success: false,
      message: 'Nama lengkap, NISN, token ujian, dan ID perangkat wajib diisi.',
    });
  }

  const room = rooms[cleanToken];
  if (!room) {
    return res.status(404).json({
      success: false,
      message: `Kode token ujian "${cleanToken}" tidak ditemukan atau belum aktif.`,
    });
  }
  if (room.status === 'finished') {
    return res.status(410).json({
      success: false,
      finished: true,
      message: 'Sesi ujian ini telah berakhir dan ditutup secara permanen oleh penyelenggara.',
    });
  }
  if (room.isActive === false) {
    return res.status(403).json({
      success: false,
      message: 'Token ujian sedang dijeda sementara oleh pengawas.',
    });
  }
  if (isRoomExpired(room)) {
    return res.status(403).json({
      success: false,
      message: 'Masa berlaku token ujian telah berakhir.',
    });
  }

  const rawStudentHeader = extractStudentSessionToken(req);
  const preverifiedSession = rawStudentHeader
    ? await verifyStudentExamSessionToken(rawStudentHeader)
    : null;

  let authoritativeName = cleanName;
  let authoritativeNisn = cleanNisn;
  let authoritativeKelas = cleanKelas;
  let loggedInUnderOpenMode = false;

  const regParticipant =
    examParticipants.length > 0
      ? examParticipants.find((ep) => ep.nisn.trim().toLowerCase() === cleanNisn.toLowerCase())
      : undefined;

  if (regParticipant) {
    if (regParticipant.name.trim().toLowerCase() !== cleanName.toLowerCase()) {
      return res.status(403).json({
        success: false,
        message: 'Nama peserta tidak sesuai dengan NISN yang terdaftar.',
      });
    }
    if (regParticipant.status === 'Nonaktif') {
      return res.status(403).json({
        success: false,
        message: `Akun peserta "${regParticipant.name}" sedang dinonaktifkan oleh pengawas.`,
      });
    }

    const sessionCoversParticipant = Boolean(
      preverifiedSession &&
        !preverifiedSession.openExamMode &&
        (preverifiedSession.token === cleanToken || preverifiedSession.token === '*') &&
        preverifiedSession.nisn === regParticipant.nisn.trim().toLowerCase() &&
        (!preverifiedSession.deviceId || preverifiedSession.deviceId === cleanDeviceId)
    );

    if (!sessionCoversParticipant) {
      const expectedCode =
        normalizeParticipantAccessCode(regParticipant.accessCode) || regParticipant.accessCode;
      if (!enteredCode) {
        return res.status(400).json({
          success: false,
          message: 'Kode akses peserta 7 digit wajib diisi untuk verifikasi ujian.',
        });
      }
      if (!isTimingSafeEqualText(enteredCode, expectedCode)) {
        return res.status(403).json({
          success: false,
          message: 'Kode akses peserta 7 digit tidak valid atau tidak sesuai.',
        });
      }
    }

    authoritativeName = regParticipant.name;
    authoritativeNisn = regParticipant.nisn;
    if (regParticipant.kelas && regParticipant.kelas !== '-') {
      authoritativeKelas = regParticipant.kelas;
    }
  } else {
    if (!persistedOpenExamPolicy.openExamModeEnabled) {
      if (examParticipants.length === 0) {
        return res.status(403).json({
          success: false,
          code: 'participant_registry_empty',
          message:
            'Daftar peserta ujian belum tersedia. Hubungi Admin atau Pengawas sekolah untuk mengunggah daftar peserta.',
        });
      }
      return res.status(403).json({
        success: false,
        message: 'Data peserta dengan NISN tersebut tidak ditemukan di Daftar Peserta Ujian.',
      });
    }

    if (
      persistedOpenExamPolicy.allowedRoomTokens.length === 0 ||
      !persistedOpenExamPolicy.allowedRoomTokens.includes(cleanToken)
    ) {
      return res.status(403).json({
        success: false,
        message: `Token ujian "${cleanToken}" tidak termasuk dalam daftar token Mode Ujian Terbuka yang diizinkan Admin Utama.`,
      });
    }

    if (cleanNisn.length < 3 || cleanName.length < 2) {
      return res.status(400).json({
        success: false,
        message: 'Nama lengkap dan NISN yang valid wajib diisi untuk Mode Ujian Terbuka.',
      });
    }

    const sessionCoversOpenMode = Boolean(
      preverifiedSession &&
        preverifiedSession.openExamMode === true &&
        preverifiedSession.openPolicyVersion === persistedOpenExamPolicy.policyVersion &&
        (preverifiedSession.token === cleanToken || preverifiedSession.token === '*') &&
        preverifiedSession.nisn === cleanNisn.toLowerCase() &&
        (!preverifiedSession.deviceId || preverifiedSession.deviceId === cleanDeviceId)
    );

    if (!sessionCoversOpenMode) {
      if (!persistedOpenExamPolicy.openExamAccessCodeHash) {
        return res.status(403).json({
          success: false,
          message:
            'Kode akses Mode Ujian Terbuka belum dikonfigurasi oleh Admin Utama.',
        });
      }
      if (!enteredCode) {
        return res.status(400).json({
          success: false,
          message: 'Kode akses Mode Ujian Terbuka 7 digit wajib diisi untuk verifikasi ujian.',
        });
      }
      if (!verifyPassword(enteredCode, persistedOpenExamPolicy.openExamAccessCodeHash)) {
        return res.status(403).json({
          success: false,
          message: 'Kode akses Mode Ujian Terbuka tidak valid atau tidak sesuai.',
        });
      }
    }

    loggedInUnderOpenMode = true;
  }

  let studentCookieOptions: ReturnType<typeof getStudentCookieOptions>;
  try {
    studentCookieOptions = getStudentCookieOptions(req);
  } catch (err: any) {
    if (err instanceof InsecureCookieTransportError) {
      return res.status(err.statusCode).json({
        success: false,
        message: err.message,
      });
    }
    throw err;
  }

  if (isParticipantBlockedInRoom(room, authoritativeNisn, cleanDeviceId)) {
    appendSecurityAuditLog({
      event: 'student_login',
      outcome: 'blocked',
      actorId: authoritativeNisn,
      target: cleanToken,
      ip: clientIp,
      statusCode: 403,
      reason: 'Participant blocked by proctor in room',
    });
    return res.status(403).json({
      success: false,
      blocked: true,
      message: 'Akses Anda pada ruang ujian ini sedang diblokir oleh pengawas akibat pelanggaran. Hubungi pengawas jika perlu dibuka ulang.',
    });
  }

  const existingLock = findMatchingDeviceLock(
    cleanToken,
    room,
    cleanDeviceId,
    authoritativeNisn,
    room?.googleFormUrl || String(body.googleFormUrl || '')
  );

  const record = upsertStudentDeviceLogin({
    studentName: authoritativeName,
    nisn: authoritativeNisn,
    kelas: authoritativeKelas,
    token: cleanToken,
    deviceId: cleanDeviceId,
    deviceType: typeof body.deviceType === 'string' ? body.deviceType : undefined,
    osName: typeof body.osName === 'string' ? body.osName : undefined,
    browserName: typeof body.browserName === 'string' ? body.browserName : undefined,
    screenResolution:
      typeof body.screenResolution === 'string' ? body.screenResolution : undefined,
    ipAddress: clientIp,
    userAgent: String(req.headers['user-agent'] || ''),
    status: existingLock ? 'selesai' : 'login',
    isDeviceLocked: Boolean(existingLock),
    lockedAt: existingLock?.completedAt,
    incrementLoginCount: true,
  });

  await clearStudentAuthRateLimits({
    ipKey: rateKey,
    nisn: authoritativeNisn,
    token: cleanToken,
    deviceId: cleanDeviceId,
  });
  const studentSessionToken = await signStudentExamSessionToken({
    token: cleanToken,
    nisn: authoritativeNisn,
    studentName: authoritativeName,
    kelas: authoritativeKelas,
    deviceId: cleanDeviceId,
    openExamMode: loggedInUnderOpenMode,
    ...(loggedInUnderOpenMode
      ? { openPolicyVersion: persistedOpenExamPolicy.policyVersion }
      : {}),
  });

  const verifiedStudentProfile = {
    ...(regParticipant?.id ? { id: regParticipant.id } : {}),
    name: authoritativeName,
    nisn: authoritativeNisn,
    kelas: authoritativeKelas,
    token: cleanToken,
    deviceId: cleanDeviceId,
    openExamMode: loggedInUnderOpenMode,
    status: regParticipant?.status || 'Aktif',
    verified: true as const,
  };

  res.setHeader('Cache-Control', 'no-store');
  res.cookie(STUDENT_SESSION_COOKIE_NAME, studentSessionToken, studentCookieOptions);
  appendSecurityAuditLog({
    event: 'student_login',
    outcome: 'success',
    actorId: authoritativeNisn,
    target: cleanToken,
    ip: clientIp,
    statusCode: 200,
    details: { studentName: authoritativeName, openExamMode: loggedInUnderOpenMode },
  });

  return res.json({
    success: true,
    verified: true,
    record,
    openExamMode: loggedInUnderOpenMode,
    student: verifiedStudentProfile,
    participant: verifiedStudentProfile,
    room: sanitizeVerifiedStudentRoomView(room),
    studentSessionToken,
    locked: Boolean(existingLock),
    lockInfo: existingLock,
  });
});

app.get('/api/student-session/me', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const rawToken = extractStudentSessionToken(req);
  if (!rawToken) {
    return res.status(401).json({
      success: false,
      verified: false,
      message: 'Sesi ujian peserta tidak ditemukan. Silakan masuk kembali.',
    });
  }

  const session = await verifyStudentExamSessionToken(rawToken);
  if (!session) {
    return res.status(401).json({
      success: false,
      verified: false,
      message: 'Sesi ujian peserta tidak valid, telah kedaluwarsa, atau telah dicabut.',
    });
  }

  const cleanToken = String(session.token || '').trim().toUpperCase();
  const room = rooms[cleanToken];
  if (!room) {
    return res.status(404).json({
      success: false,
      verified: false,
      message: 'Ruang ujian tidak lagi ditemukan.',
    });
  }
  if (room.status === 'finished') {
    return res.status(410).json({
      success: false,
      verified: false,
      finished: true,
      expired: true,
      message: 'Sesi ujian telah diakhiri secara permanen.',
    });
  }
  if (room.isActive === false) {
    return res.status(423).json({
      success: false,
      verified: false,
      paused: true,
      message: 'Token ujian sedang dijeda sementara oleh pengawas.',
    });
  }
  if (isRoomExpired(room)) {
    return res.status(410).json({
      success: false,
      verified: false,
      expired: true,
      message: 'Masa berlaku token ujian telah berakhir.',
    });
  }

  const sessionNisn = String(session.nisn || '').trim().toLowerCase();
  const regParticipant = examParticipants.find(
    (ep) => sessionNisn && sessionNisn !== '-' && ep.nisn.trim().toLowerCase() === sessionNisn
  );
  if (regParticipant) {
    if (regParticipant.status === 'Nonaktif') {
      return res.status(403).json({
        success: false,
        verified: false,
        message: `Akun peserta "${regParticipant.name}" sedang dinonaktifkan oleh pengawas.`,
      });
    }
  } else {
    if (
      !persistedOpenExamPolicy.openExamModeEnabled ||
      !persistedOpenExamPolicy.openExamAccessCodeHash ||
      !persistedOpenExamPolicy.allowedRoomTokens.includes(cleanToken) ||
      !session.openExamMode ||
      session.openPolicyVersion !== persistedOpenExamPolicy.policyVersion
    ) {
      return res.status(403).json({
        success: false,
        verified: false,
        message: 'Akses Mode Ujian Terbuka tidak berlaku atau telah dicabut Admin Utama.',
      });
    }
  }

  const matchingDeviceRecord = studentDeviceLogins.find(
    (rec) =>
      rec.token.toUpperCase() === cleanToken &&
      ((sessionNisn && sessionNisn !== '-' && rec.nisn.trim().toLowerCase() === sessionNisn) ||
        (session.deviceId && rec.deviceId.trim().toLowerCase() === session.deviceId.trim().toLowerCase()))
  );
  const resolvedName =
    regParticipant?.name || session.studentName || matchingDeviceRecord?.studentName || 'Siswa CBT';
  const resolvedNisn =
    regParticipant?.nisn || session.nisn || matchingDeviceRecord?.nisn || '-';
  const resolvedKelas =
    (regParticipant?.kelas && regParticipant.kelas !== '-' ? regParticipant.kelas : '') ||
    (session.kelas && session.kelas !== '-' ? session.kelas : '') ||
    (matchingDeviceRecord?.kelas && matchingDeviceRecord.kelas !== '-'
      ? matchingDeviceRecord.kelas
      : '') ||
    '-';

  const verifiedStudentProfile = {
    ...(regParticipant?.id ? { id: regParticipant.id } : {}),
    name: resolvedName,
    nisn: resolvedNisn,
    kelas: resolvedKelas,
    token: cleanToken,
    deviceId: session.deviceId,
    openExamMode: Boolean(session.openExamMode),
    status: regParticipant?.status || 'Aktif',
    verified: true as const,
  };

  return res.json({
    success: true,
    verified: true,
    openExamMode: Boolean(session.openExamMode),
    student: verifiedStudentProfile,
    participant: verifiedStudentProfile,
    room: sanitizeVerifiedStudentRoomView(room),
  });
});

app.post('/api/student-logout', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const rawToken = extractStudentSessionToken(req);
    if (rawToken) {
      try {
        const { payload } = await jwtVerify(rawToken, getStudentSessionSecret(), {
          algorithms: ['HS256'],
          issuer: STUDENT_SESSION_ISSUER,
          audience: STUDENT_SESSION_AUDIENCE,
        });
        if (typeof payload.jti === 'string' && payload.jti) {
          revokeTokenId(payload.jti, typeof payload.exp === 'number' ? payload.exp : undefined);
        }
      } catch {
        // Tetap hapus cookie meskipun token sudah kedaluwarsa/invalid
      }
    }
    res.clearCookie(STUDENT_SESSION_COOKIE_NAME, getStudentClearCookieOptions(req));
    appendSecurityAuditLog({
      event: 'student_logout',
      outcome: 'success',
      ip: extractClientIp(req),
      statusCode: 200,
    });
    return res.json({ success: true });
  } catch (err: any) {
    if (err instanceof InsecureCookieTransportError) {
      return res.status(err.statusCode).json({
        success: false,
        message: err.message,
      });
    }
    return res.status(500).json({ success: false, message: 'Gagal mengakhiri sesi peserta.' });
  }
});

function buildStudentDeviceMonitorSnapshot(authContext?: UnifiedAuthContext): {
  records: ServerStudentDeviceLoginRecord[];
  summary: {
    totalRecords: number;
    onlineCount: number;
    desktopCount: number;
    mobileCount: number;
    uniqueDevicesCount: number;
    lockedCount: number;
    blockedCount: number;
    sharedDevices: Array<{
      deviceId: string;
      deviceCode: string;
      deviceType: string;
      students: Array<{ nisn: string; studentName: string; kelas: string; token: string }>;
    }>;
    multiDeviceStudents: Array<{
      nisn: string;
      studentName: string;
      kelas: string;
      devices: Array<{ deviceId: string; deviceCode: string; deviceType: string; token: string }>;
    }>;
    tokens: string[];
    classes: string[];
  };
} {
  // Merge persisted login records + any active room participants/locks that have deviceId
  const byCompositeKey = new Map<string, ServerStudentDeviceLoginRecord>();
  const makeKey = (deviceId: string, token: string, nisn: string, name: string) =>
    `${deviceId.toLowerCase()}::${token.toUpperCase()}::${
      nisn !== '-' ? nisn.toLowerCase() : name.toLowerCase()
    }`;

  const isTokenAccessible = (rawTok: string): boolean => {
    if (!authContext) return true;
    if (authContext.isPrimaryAdmin || authContext.canonicalRole === 'Admin Sekolah') return true;
    const tok = String(rawTok || '').trim().toUpperCase();
    const matchedRoom = tok ? rooms[tok] : undefined;
    if (!matchedRoom) return true;
    return canAccessRoom(authContext, matchedRoom);
  };

  for (const rec of studentDeviceLogins) {
    if (!isTokenAccessible(rec.token)) continue;
    const k = makeKey(rec.deviceId, rec.token, rec.nisn, rec.studentName);
    byCompositeKey.set(k, { ...rec });
  }

  for (const room of Object.values(rooms)) {
    if (authContext && !canAccessRoom(authContext, room)) continue;
    const cleanToken = String(room.token || '').toUpperCase();
    for (const p of Object.values(room.participants || {})) {
      if (!p.deviceId) continue;
      const cleanDev = String(p.deviceId).trim().toLowerCase();
      const k = makeKey(cleanDev, cleanToken, p.nisn || '-', p.name || 'Siswa CBT');
      const locked = Boolean(findMatchingDeviceLock(cleanToken, room, cleanDev, p.nisn, room.googleFormUrl));
      const matchedEp = examParticipants.find(
        (ep) =>
          (p.nisn && p.nisn !== '-' && ep.nisn.trim().toLowerCase() === p.nisn.trim().toLowerCase()) ||
          ep.name.trim().toLowerCase() === p.name.trim().toLowerCase()
      );
      const existing = byCompositeKey.get(k);
      if (existing) {
        existing.studentId = p.id;
        existing.status = p.status;
        existing.violationsCount = Math.max(existing.violationsCount || 0, p.violationsCount || 0);
        existing.lastActivityAt = Math.max(existing.lastActivityAt || 0, p.lastPing || 0);
        existing.isDeviceLocked = locked;
        if (room.title) existing.roomTitle = room.title;
        if (matchedEp) {
          existing.ruang = matchedEp.roomNumber || matchedEp.ruang || existing.ruang;
          existing.sesi = matchedEp.sesi || existing.sesi;
        }
      } else {
        const devType = p.deviceType || 'Komputer / Laptop';
        byCompositeKey.set(k, {
          id: `room-${cleanToken}-${p.id}`,
          studentId: p.id,
          studentName: p.name || 'Siswa CBT',
          nisn: p.nisn || '-',
          kelas: p.kelas || '-',
          ruang: matchedEp?.roomNumber || matchedEp?.ruang || '',
          sesi: matchedEp?.sesi || '',
          token: cleanToken,
          roomTitle: room.title || '',
          deviceId: cleanDev,
          deviceCode: p.deviceCode || formatServerDeviceCode(cleanDev, devType),
          deviceType: devType,
          osName: p.osName || 'Tidak Diketahui',
          browserName: p.browserName || 'Browser',
          screenResolution: p.screenResolution || '',
          ipAddress: p.ipAddress || '-',
          status: p.status,
          loginAt: p.startedAt || Date.now(),
          lastActivityAt: p.lastPing || p.startedAt || Date.now(),
          loginCount: 1,
          violationsCount: p.violationsCount || 0,
          isDeviceLocked: locked,
        });
      }
    }
  }

  // Refresh dynamic lock status against current completedLocks / completedFormLocks
  const records = Array.from(byCompositeKey.values())
    .map((rec) => {
      const room = rooms[rec.token.toUpperCase()];
      const isLocked = Boolean(
        findMatchingDeviceLock(rec.token, room, rec.deviceId, rec.nisn, room?.googleFormUrl)
      );
      return {
        ...rec,
        isDeviceLocked: isLocked,
        lockedAt: isLocked ? rec.lockedAt || rec.lastActivityAt : undefined,
      };
    })
    .sort((a, b) => (b.lastActivityAt || b.loginAt) - (a.lastActivityAt || a.loginAt));

  // Analytics: shared devices (1 deviceId used by >1 student) & multi-device students (1 NISN using >1 deviceId)
  const byDeviceMap = new Map<
    string,
    {
      deviceId: string;
      deviceCode: string;
      deviceType: string;
      studentsMap: Map<string, { nisn: string; studentName: string; kelas: string; token: string }>;
    }
  >();

  const byStudentMap = new Map<
    string,
    {
      nisn: string;
      studentName: string;
      kelas: string;
      devicesMap: Map<string, { deviceId: string; deviceCode: string; deviceType: string; token: string }>;
    }
  >();

  const uniqueDevices = new Set<string>();
  const tokenSet = new Set<string>();
  const classSet = new Set<string>();

  let onlineCount = 0;
  let desktopCount = 0;
  let mobileCount = 0;
  let lockedCount = 0;
  let blockedCount = 0;

  for (const r of records) {
    uniqueDevices.add(r.deviceId);
    if (r.token && r.token !== '-') tokenSet.add(r.token);
    if (r.kelas && r.kelas !== '-') classSet.add(r.kelas);

    if (r.status === 'login' || r.status === 'ruang_tunggu' || r.status === 'mengerjakan') {
      onlineCount += 1;
    }
    if (String(r.deviceType).toLowerCase().includes('hp')) {
      mobileCount += 1;
    } else {
      desktopCount += 1;
    }
    if (r.isDeviceLocked) lockedCount += 1;
    if (r.status === 'diblokir') blockedCount += 1;

    const studentIdentityKey =
      r.nisn && r.nisn !== '-'
        ? `nisn:${r.nisn.trim().toLowerCase()}`
        : `name:${r.studentName.trim().toLowerCase()}`;

    if (!byDeviceMap.has(r.deviceId)) {
      byDeviceMap.set(r.deviceId, {
        deviceId: r.deviceId,
        deviceCode: r.deviceCode,
        deviceType: r.deviceType,
        studentsMap: new Map(),
      });
    }
    byDeviceMap.get(r.deviceId)!.studentsMap.set(studentIdentityKey, {
      nisn: r.nisn,
      studentName: r.studentName,
      kelas: r.kelas,
      token: r.token,
    });

    if (r.nisn && r.nisn !== '-') {
      if (!byStudentMap.has(studentIdentityKey)) {
        byStudentMap.set(studentIdentityKey, {
          nisn: r.nisn,
          studentName: r.studentName,
          kelas: r.kelas,
          devicesMap: new Map(),
        });
      }
      byStudentMap.get(studentIdentityKey)!.devicesMap.set(r.deviceId, {
        deviceId: r.deviceId,
        deviceCode: r.deviceCode,
        deviceType: r.deviceType,
        token: r.token,
      });
    }
  }

  const sharedDevices = Array.from(byDeviceMap.values())
    .filter((d) => d.studentsMap.size > 1)
    .map((d) => ({
      deviceId: d.deviceId,
      deviceCode: d.deviceCode,
      deviceType: d.deviceType,
      students: Array.from(d.studentsMap.values()),
    }));

  const multiDeviceStudents = Array.from(byStudentMap.values())
    .filter((s) => s.devicesMap.size > 1)
    .map((s) => ({
      nisn: s.nisn,
      studentName: s.studentName,
      kelas: s.kelas,
      devices: Array.from(s.devicesMap.values()),
    }));

  return {
    records,
    summary: {
      totalRecords: records.length,
      onlineCount,
      desktopCount,
      mobileCount,
      uniqueDevicesCount: uniqueDevices.size,
      lockedCount,
      blockedCount,
      sharedDevices,
      multiDeviceStudents,
      tokens: Array.from(tokenSet).sort(),
      classes: Array.from(classSet).sort((a, b) => a.localeCompare(b, 'id')),
    },
  };
}

app.get(
  '/api/monitor/student-logins',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel', 'Pengawas'),
  (req: AuthenticatedRequest, res: Response) => {
    const snapshot = buildStudentDeviceMonitorSnapshot(req.authContext);
    return res.json({
      success: true,
      ...snapshot,
    });
  }
);

app.post(
  '/api/monitor/student-logins/unlock',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel', 'Pengawas'),
  (req: AuthenticatedRequest, res: Response) => {
    const cleanToken = String(req.body?.token || '').trim().toUpperCase();
    const targetDeviceId = String(req.body?.deviceId || '').trim().toLowerCase();
    const targetNisn = String(req.body?.nisn || '').trim().toLowerCase();

    if (!targetDeviceId && (!targetNisn || targetNisn === '-')) {
      return res.status(400).json({
        success: false,
        message: 'Device ID atau NISN siswa wajib disertakan untuk membuka kunci perangkat.',
      });
    }

    if (!cleanToken && !req.authContext?.isPrimaryAdmin && req.authContext?.canonicalRole !== 'Admin Sekolah') {
      return res.status(403).json({
        success: false,
        message: 'Pembukaan kunci perangkat lintas ruang ujian tanpa token spesifik hanya diizinkan untuk Admin Utama atau Admin Sekolah.',
      });
    }

    const room = cleanToken ? rooms[cleanToken] : undefined;
    if (room) {
      if (!canAccessRoom(req.authContext, room)) {
        return res.status(403).json({
          success: false,
          message: 'Anda tidak memiliki hak akses untuk membuka kunci perangkat pada ruang ujian ini.',
        });
      }
      if (room.completedLocks) {
        room.completedLocks = room.completedLocks.filter(
          (l) =>
            !(
              (targetDeviceId && l.deviceId.toLowerCase() === targetDeviceId) ||
              (targetNisn && targetNisn !== '-' && l.nisn.trim().toLowerCase() === targetNisn)
            )
        );
      }
      for (const p of Object.values(room.participants || {})) {
        const matchDev = Boolean(targetDeviceId && p.deviceId?.toLowerCase() === targetDeviceId);
        const matchNisn = Boolean(targetNisn && targetNisn !== '-' && p.nisn.trim().toLowerCase() === targetNisn);
        if (matchDev || matchNisn) {
          if (p.status === 'diblokir' || p.status === 'selesai') {
            p.status = 'mengerjakan';
          }
          p.violationsCount = 0;
          p.lastPing = Date.now();
        }
      }
      if (!room.unlockedLocks) room.unlockedLocks = [];
      room.unlockedLocks.push({
        deviceId: targetDeviceId,
        nisn: targetNisn,
        unlockedAt: Date.now(),
      });
    }

    for (let i = completedFormLocks.length - 1; i >= 0; i--) {
      const l = completedFormLocks[i];
      if (
        (targetDeviceId && l.deviceId.toLowerCase() === targetDeviceId) ||
        (targetNisn && targetNisn !== '-' && l.nisn.trim().toLowerCase() === targetNisn)
      ) {
        completedFormLocks.splice(i, 1);
      }
    }

    for (const rec of studentDeviceLogins) {
      const sameToken = !cleanToken || rec.token.toUpperCase() === cleanToken;
      const sameDev = Boolean(targetDeviceId && rec.deviceId.toLowerCase() === targetDeviceId);
      const sameNisn = Boolean(targetNisn && targetNisn !== '-' && rec.nisn.trim().toLowerCase() === targetNisn);
      if (sameToken && (sameDev || sameNisn)) {
        rec.isDeviceLocked = false;
        rec.lockedAt = undefined;
        rec.violationsCount = 0;
        if (rec.status === 'diblokir' || rec.status === 'selesai') {
          rec.status = 'login';
        }
      }
    }

    persistRoomsNow();
    persistDeviceLoginsNow();
    return res.json({
      success: true,
      message: 'Kunci ID perangkat & status blokir peserta berhasil dibuka.',
      ...buildStudentDeviceMonitorSnapshot(req.authContext),
    });
  }
);

app.delete(
  '/api/monitor/student-logins/:id',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Pengawas'),
  (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.params.id || '').trim();
    const targetRec = studentDeviceLogins.find((rec) => rec.id === id);
    if (targetRec) {
      const targetRoom = rooms[targetRec.token.toUpperCase()];
      if (targetRoom && !canAccessRoom(req.authContext, targetRoom)) {
        return res.status(403).json({
          success: false,
          message: 'Anda tidak memiliki hak akses untuk menghapus catatan perangkat pada ruang ujian ini.',
        });
      }
    }
    const before = studentDeviceLogins.length;
    studentDeviceLogins = studentDeviceLogins.filter((rec) => rec.id !== id);
    if (studentDeviceLogins.length !== before) {
      persistDeviceLoginsNow();
    }
    return res.json({
      success: true,
      ...buildStudentDeviceMonitorSnapshot(req.authContext),
    });
  }
);

app.delete(
  '/api/monitor/student-logins',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah'),
  (req: AuthenticatedRequest, res: Response) => {
    studentDeviceLogins = [];
    persistDeviceLoginsNow();
    return res.json({
      success: true,
      ...buildStudentDeviceMonitorSnapshot(req.authContext),
    });
  }
);

function buildAggregatedViolationsList(authContext?: UnifiedAuthContext) {
  const collected: Array<{
    id: string;
    studentId: string;
    studentName: string;
    nisn: string;
    kelas: string;
    token: string;
    roomTitle: string;
    isBlocked: boolean;
    timestamp: number;
    type: string;
    penaltySeconds: number;
  }> = [];

  for (const room of Object.values(rooms)) {
    if (authContext && !canAccessRoom(authContext, room)) continue;
    const roomToken = String(room.token || '').trim().toUpperCase();
    const roomTitle = String(room.title || 'Ujian CBT');
    for (const p of Object.values(room.participants || {})) {
      const logs = Array.isArray(p.violationsLog) ? p.violationsLog : [];
      for (const v of logs) {
        collected.push({
          id: String(v.id || `v-${p.id}-${v.timestamp}`),
          studentId: p.id,
          studentName: p.name || 'Siswa CBT',
          nisn: p.nisn || '-',
          kelas: p.kelas || '-',
          token: roomToken || '-',
          roomTitle,
          isBlocked: p.status === 'diblokir',
          timestamp: Number(v.timestamp) || Date.now(),
          type: String(v.type || 'Pindah Tab'),
          penaltySeconds: Number(v.penaltySeconds) || 10,
        });
      }
    }
  }

  collected.sort((a, b) => b.timestamp - a.timestamp);
  return collected;
}

app.get(
  '/api/violations',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Pengawas', 'Guru Mapel'),
  (req: AuthenticatedRequest, res: Response) => {
    const violationsList = buildAggregatedViolationsList(req.authContext);
    return res.json({
      success: true,
      violations: violationsList,
    });
  }
);

app.delete(
  '/api/violations/:id',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Pengawas'),
  (req: AuthenticatedRequest, res: Response) => {
    const targetId = String(req.params.id || '').trim();
    let changed = false;

    for (const room of Object.values(rooms)) {
      if (!canAccessRoom(req.authContext, room)) continue;
      for (const p of Object.values(room.participants || {})) {
        if (!Array.isArray(p.violationsLog) || p.violationsLog.length === 0) continue;
        const before = p.violationsLog.length;
        p.violationsLog = p.violationsLog.filter((v) => String(v.id) !== targetId);
        if (p.violationsLog.length !== before) {
          p.violationsCount = Math.max(0, p.violationsLog.length);
          if (p.status === 'diblokir' && p.violationsCount < (room.maxViolations || 3)) {
            p.status = 'mengerjakan';
          }
          changed = true;
        }
      }
    }

    if (changed) {
      persistRoomsNow();
    }
    return res.json({
      success: true,
      violations: buildAggregatedViolationsList(req.authContext),
    });
  }
);

app.post(
  '/api/violations/clear',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Pengawas'),
  (req: AuthenticatedRequest, res: Response) => {
    const allowedTokens = new Set<string>();
    for (const room of Object.values(rooms)) {
      if (!canAccessRoom(req.authContext, room)) continue;
      allowedTokens.add(String(room.token || '').toUpperCase());
      for (const p of Object.values(room.participants || {})) {
        p.violationsCount = 0;
        p.violationsLog = [];
        if (p.status === 'diblokir') {
          p.status = 'mengerjakan';
        }
      }
    }
    for (const rec of studentDeviceLogins) {
      if (
        !req.authContext?.isPrimaryAdmin &&
        req.authContext?.canonicalRole !== 'Admin Sekolah' &&
        !allowedTokens.has(rec.token.toUpperCase())
      ) {
        continue;
      }
      rec.violationsCount = 0;
      if (rec.status === 'diblokir') {
        rec.status = 'mengerjakan';
      }
    }
    persistRoomsNow();
    persistDeviceLoginsNow();
    return res.json({
      success: true,
      violations: buildAggregatedViolationsList(req.authContext),
    });
  }
);

// ==========================================================
// Teacher Accounts Store & API (/api/teachers)
// ==========================================================
export interface TeacherAccountRecord {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  password?: string;
  subject?: string;
  school?: string;
  role: 'Guru Mapel' | 'Admin Sekolah' | 'Pengawas';
  status: 'Aktif' | 'Nonaktif';
  isActive: boolean;
  tokenVersion?: number;
  disabledAt?: string;
  lastPasswordChangedAt?: string;
  createdAt: string;
  source?: 'portal_daftar' | 'pengaturan';
  /**
   * false = akun dipulihkan dari Cloud/metadata tanpa sandi lokal (hash acak placeholder),
   * sehingga belum bisa login sampai Admin mengatur ulang kata sandi.
   * undefined = data lama (dianggap sudah punya sandi).
   */
  passwordSet?: boolean;
}

const ALLOWED_TEACHER_ROLES: readonly TeacherRole[] = [
  'Admin Sekolah',
  'Guru Mapel',
  'Pengawas',
];

function isValidTeacherRole(role: unknown): role is TeacherRole {
  return (
    typeof role === 'string' &&
    (ALLOWED_TEACHER_ROLES as readonly string[]).includes(role)
  );
}

function resolveTeachersFilePath(): string {
  return resolveStateFilePath('.soalpintar-teachers.json');
}

function loadPersistedTeachers(): TeacherAccountRecord[] {
  const teachersFile = resolveTeachersFilePath();
  try {
    if (fs.existsSync(teachersFile)) {
      const raw = fs.readFileSync(teachersFile, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.teachers)) {
        return parsed.teachers
          .filter(
            (t: any) =>
              t &&
              typeof t === 'object' &&
              t.name &&
              t.email &&
              typeof t.passwordHash === 'string' &&
              t.passwordHash.includes(':')
          )
          .map((t: any, idx: number): TeacherAccountRecord => {
            const cleanEmail = String(t.email).trim().toLowerCase();
            const resolvedRole: TeacherRole = normalizeLegacyOrValidRole(t.role, cleanEmail);
            const resolvedIsActive =
              t.status === 'Nonaktif' || t.isActive === false ? false : true;
            const resolvedStatus: 'Aktif' | 'Nonaktif' = resolvedIsActive
              ? 'Aktif'
              : 'Nonaktif';
            return {
              id: String(t.id || `teacher-${idx}-${Date.now()}`),
              name: String(t.name).trim(),
              email: cleanEmail,
              passwordHash: String(t.passwordHash),
              subject: t.subject ? String(t.subject).trim() : '',
              school: t.school ? String(t.school).trim() : '',
              role: resolvedRole,
              status: resolvedStatus,
              isActive: resolvedIsActive,
              tokenVersion:
                typeof t.tokenVersion === 'number' && t.tokenVersion >= 1
                  ? Math.floor(t.tokenVersion)
                  : 1,
              ...(typeof t.disabledAt === 'string' && t.disabledAt ? { disabledAt: t.disabledAt } : {}),
              ...(typeof t.lastPasswordChangedAt === 'string' && t.lastPasswordChangedAt
                ? { lastPasswordChangedAt: t.lastPasswordChangedAt }
                : {}),
              createdAt: String(t.createdAt || new Date().toISOString()),
              source: t.source === 'portal_daftar' ? 'portal_daftar' : 'pengaturan',
              ...(t.passwordSet === false ? { passwordSet: false } : {}),
            };
          });
      }
    }
  } catch (err) {
    console.warn('Could not read persisted teachers state:', err);
  }
  return [];
}

const registeredTeachers: TeacherAccountRecord[] = loadPersistedTeachers();
let persistedBootstrapState: PersistedBootstrapState = loadPersistedBootstrapState(
  resolveBootstrapFilePath()
);
const DUMMY_LOGIN_PASSWORD_HASH = hashPassword('soalpintar-timing-equalization-placeholder', MIN_TEACHER_PASSWORD_LENGTH);

/**
 * Pastikan akun guru/pengawas yang didaftarkan Admin lewat menu "Pengguna Guru" ikut tercatat
 * di allowlist. Tanpa ini, setelah bootstrap (allowlistEnabled = true) seluruh login guru terdaftar
 * ditolak 403 "belum terdaftar pada daftar izin aktif (allowlist)".
 * Entri yang sudah ada TIDAK diubah (status/peran tetap dikelola syncTeacherStatusRoleToAllowlist).
 * Mengembalikan true jika entri baru ditambahkan (pemanggil yang bertanggung jawab persist).
 */
function ensureTeacherInAllowlist(teacher: TeacherAccountRecord): boolean {
  const emailLower = String(teacher.email || '').trim().toLowerCase();
  if (!emailLower || !emailLower.includes('@') || isPrimaryAdminEmail(emailLower)) return false;
  if (!teacher.isActive || teacher.status === 'Nonaktif') return false;
  if (findAllowlistEntryByEmail(emailLower)) return false;
  const now = new Date().toISOString();
  persistedAllowlistState.accounts.push({
    id: emailLower.replace(/[^a-z0-9_-]/g, '_'),
    email: emailLower,
    displayName: teacher.name || emailLower.split('@')[0] || 'Guru',
    role: teacher.role,
    isActive: true,
    tokenVersion: 1,
    updatedAt: now,
    localOnlyPendingCloudSync: true,
  });
  persistedAllowlistState.updatedAt = now;
  return true;
}

// Migrasi satu kali saat start: guru yang sudah terdaftar sebelum perbaikan ini belum punya entri allowlist.
(function backfillRegisteredTeachersIntoAllowlist() {
  try {
    let added = 0;
    for (const t of registeredTeachers) {
      if (ensureTeacherInAllowlist(t)) added += 1;
    }
    if (added > 0) {
      persistAllowlistNow();
      console.log(`[Allowlist] ${added} akun guru terdaftar ditambahkan otomatis ke allowlist.`);
    }
  } catch (err) {
    console.warn('Could not backfill teacher allowlist entries:', String((err as any)?.message || err));
  }
})();

function persistTeachersNow() {
  try {
    const safeToPersist = registeredTeachers.map(({ password: _pwd, ...rest }) => rest);
    const teachersFile = resolveTeachersFilePath();
    const dir = path.dirname(teachersFile);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    writeFileAtomically(
      teachersFile,
      JSON.stringify({ teachers: safeToPersist, updatedAt: new Date().toISOString() }, null, 2)
    );
  } catch (err) {
    console.warn('Could not write persisted teachers state:', err);
  }
}

function getRevokedSessionBeforeMs(email: string | undefined): number {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return 0;
  if (typeof persistedBootstrapState === 'undefined' || !persistedBootstrapState.revokedSessionsBeforeMs) {
    return 0;
  }
  const ts = persistedBootstrapState.revokedSessionsBeforeMs[cleanEmail];
  return typeof ts === 'number' && Number.isFinite(ts) && ts > 0 ? ts : 0;
}

function revokeSessionsForEmail(email: string, beforeMs: number): void {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) return;
  const nextMap = { ...(persistedBootstrapState.revokedSessionsBeforeMs || {}) };
  nextMap[cleanEmail] = Math.max(nextMap[cleanEmail] || 0, Math.floor(beforeMs));
  persistedBootstrapState.revokedSessionsBeforeMs = nextMap;
}

function persistBootstrapStateNow() {
  try {
    writeBootstrapStateAtomically(resolveBootstrapFilePath(), persistedBootstrapState);
  } catch (err) {
    console.warn('Could not write persisted bootstrap state:', redactBootstrapSecrets(err));
  }
}

function recordBootstrapAttempt(entry: {
  event?: 'bootstrap' | 'primary_migration';
  ip: string;
  outcome: 'completed' | 'rejected' | 'error';
  statusCode: number;
  reason: string;
  email?: string;
  suppliedSecret?: unknown;
  firebaseToken?: unknown;
  extraSecrets?: Array<unknown>;
}): void {
  const safeReason = redactBootstrapSecrets(entry.reason, [
    entry.suppliedSecret,
    entry.firebaseToken,
    ...(entry.extraSecrets || []),
  ]);
  const timestamp = new Date().toISOString();
  const auditEvent: 'bootstrap' | 'primary_migration' =
    entry.event === 'primary_migration' ? 'primary_migration' : 'bootstrap';
  persistedBootstrapState.auditLogs = [
    {
      event: auditEvent,
      timestamp,
      ip: String(entry.ip || 'unknown'),
      outcome: entry.outcome,
      statusCode: entry.statusCode,
      reason: safeReason.slice(0, 240),
      ...(entry.email ? { email: String(entry.email).trim().toLowerCase() } : {}),
    },
    ...(persistedBootstrapState.auditLogs || []),
  ].slice(0, 100);
  persistBootstrapStateNow();

  const logPayload = {
    event: auditEvent === 'primary_migration' ? 'PRIMARY_ADMIN_MIGRATION_ATTEMPT' : 'BOOTSTRAP_ADMIN_ATTEMPT',
    timestamp,
    ip: String(entry.ip || 'unknown'),
    outcome: entry.outcome,
    statusCode: entry.statusCode,
    reason: safeReason.slice(0, 200),
  };
  if (entry.outcome === 'completed') {
    console.info('[Auth Audit]', JSON.stringify(logPayload));
  } else {
    console.warn('[Auth Audit]', JSON.stringify(logPayload));
  }
}

export type FirebaseBootstrapTokenVerificationResult =
  | {
      ok: true;
      uid: string;
      email: string;
      emailVerified: boolean;
      name: string;
      authTime?: number;
      issuedAt?: number;
      signInProvider?: string;
    }
  | {
      ok: false;
      status: 401 | 403;
      message: string;
    };

export type FirebaseBootstrapIdentityVerifier = (
  idToken: string
) => Promise<FirebaseBootstrapTokenVerificationResult>;

export type BootstrapFirestoreTransactionRunner = (
  params: FirestoreBootstrapTransactionParams
) => Promise<FirestoreBootstrapTransactionResult>;

export type PrimaryAdminMigrationTransactionRunner = (
  params: FirestorePrimaryAdminMigrationParams
) => Promise<FirestorePrimaryAdminMigrationResult>;

async function defaultVerifyFirebaseBootstrapToken(
  idToken: string
): Promise<FirebaseBootstrapTokenVerificationResult> {
  if (!FIREBASE_PROJECT_ID) {
    return {
      ok: false,
      status: 401,
      message: 'Konfigurasi Firebase project tidak tersedia untuk memverifikasi token.',
    };
  }
  const cleanToken = String(idToken || '').trim();
  if (!cleanToken || isHs256Jwt(cleanToken)) {
    return {
      ok: false,
      status: 401,
      message: 'Diperlukan Firebase Authentication ID Token yang valid.',
    };
  }

  let payload: JWTPayload;
  try {
    const verified = await jwtVerify(cleanToken, FIREBASE_JWKS, {
      issuer: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
      audience: FIREBASE_PROJECT_ID,
    });
    payload = verified.payload;
  } catch {
    return {
      ok: false,
      status: 401,
      message: 'Token Firebase tidak valid atau telah kedaluwarsa.',
    };
  }

  const uid =
    typeof payload.user_id === 'string'
      ? payload.user_id.trim()
      : typeof payload.sub === 'string'
        ? payload.sub.trim()
        : '';
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  const emailVerified = payload.email_verified === true;

  if (!uid || !email || !email.includes('@')) {
    return {
      ok: false,
      status: 401,
      message: 'Token Firebase tidak memuat identitas UID dan email yang valid.',
    };
  }

  if (!emailVerified) {
    return {
      ok: false,
      status: 403,
      message: 'Email akun Google belum terverifikasi (email_verified wajib true).',
    };
  }

  const authTime =
    typeof payload.auth_time === 'number' && Number.isFinite(payload.auth_time)
      ? payload.auth_time
      : undefined;
  const issuedAt =
    typeof payload.iat === 'number' && Number.isFinite(payload.iat) ? payload.iat : undefined;

  return {
    ok: true,
    uid,
    email,
    emailVerified: true,
    name:
      (typeof payload.name === 'string' && payload.name.trim()) ||
      email.split('@')[0] ||
      'Admin Utama',
    ...(authTime !== undefined ? { authTime } : {}),
    ...(issuedAt !== undefined ? { issuedAt } : {}),
  };
}

let activeVerifyFirebaseBootstrapToken: FirebaseBootstrapIdentityVerifier =
  defaultVerifyFirebaseBootstrapToken;
let activeBootstrapFirestoreTransaction: BootstrapFirestoreTransactionRunner =
  executeFirestoreBootstrapTransaction;
let activePrimaryAdminMigrationTransaction: PrimaryAdminMigrationTransactionRunner =
  executeFirestorePrimaryAdminMigration;

let storageFirestoreBaseUrlOverrideForTest: string | undefined;
let storageVerifyFirebaseTokenForTest: FirebaseBootstrapIdentityVerifier | undefined;

export function setBootstrapTestOverrides(overrides?: {
  verifyFirebaseToken?: FirebaseBootstrapIdentityVerifier;
  runFirestoreTransaction?: BootstrapFirestoreTransactionRunner;
  runPrimaryMigrationTransaction?: PrimaryAdminMigrationTransactionRunner;
}): void {
  if (process.env.NODE_ENV !== 'test' && process.env.SOALPINTAR_ALLOW_TEST_HOOKS !== '1') {
    throw new Error('Bootstrap test overrides only allowed in test environment.');
  }
  activeVerifyFirebaseBootstrapToken =
    overrides?.verifyFirebaseToken ?? defaultVerifyFirebaseBootstrapToken;
  activeBootstrapFirestoreTransaction =
    overrides?.runFirestoreTransaction ?? executeFirestoreBootstrapTransaction;
  activePrimaryAdminMigrationTransaction =
    overrides?.runPrimaryMigrationTransaction ?? executeFirestorePrimaryAdminMigration;
}

export function setStorageVerificationTestHooks(overrides?: {
  firestoreBaseUrlOverride?: string;
  verifyFirebaseToken?: FirebaseBootstrapIdentityVerifier;
}): void {
  if (process.env.NODE_ENV !== 'test' && process.env.SOALPINTAR_ALLOW_TEST_HOOKS !== '1') {
    throw new Error('Storage verification test hooks only allowed in test environment.');
  }
  storageFirestoreBaseUrlOverrideForTest = overrides?.firestoreBaseUrlOverride;
  storageVerifyFirebaseTokenForTest = overrides?.verifyFirebaseToken;
}

export function resetBootstrapStateForTest(): void {
  if (process.env.NODE_ENV !== 'test' && process.env.SOALPINTAR_ALLOW_TEST_HOOKS !== '1') {
    throw new Error('Bootstrap state reset only allowed in test environment.');
  }
  registeredTeachers.length = 0;
  persistedBootstrapState = {
    completed: false,
    status: 'pending',
    auditLogs: [],
  };
  const envInitial = String(process.env.INITIAL_ADMIN_EMAIL || '').trim().toLowerCase();
  persistedAllowlistState = {
    primaryAdminEmail:
      envInitial && envInitial !== LEGACY_REMOVED_PRIMARY_ADMIN_EMAIL
        ? envInitial
        : BOOTSTRAPPED_PRIMARY_ADMIN_EMAIL,
    allowlistEnabled: false,
    accounts: [],
    updatedAt: null,
  };
  clearAllRateLimitBucketsSync();
  revokedTokenIds.clear();
}

export function resetPortalStateForTest(): void {
  if (process.env.NODE_ENV !== 'test' && process.env.SOALPINTAR_ALLOW_TEST_HOOKS !== '1') {
    throw new Error('Portal state reset only allowed in test environment.');
  }
  openExamPolicyPersistenceHookForTest = null;
  storageFirestoreBaseUrlOverrideForTest = undefined;
  storageVerifyFirebaseTokenForTest = undefined;
  examParticipants.length = 0;
  for (const key of Object.keys(rooms)) {
    delete rooms[key];
  }
  studentDeviceLogins.length = 0;
  completedFormLocks.length = 0;
  pendingExamResults.length = 0;
  for (const lk of Object.keys(gradedAttemptLedger)) {
    delete gradedAttemptLedger[lk];
  }
  for (const qk of Object.keys(persistedQuestionKeys)) {
    delete persistedQuestionKeys[qk];
  }
  persistedSecurityAuditLogs = [];
  clearServerQuestionKeyCache();
  getDefaultTestFirestoreDriver().clearAll();
  setFirebaseAdminDriverForTest(null);
  clearAllRateLimitBucketsSync();
  try {
    savePersistedOpenExamPolicy(getDefaultOpenExamPolicy());
  } catch {
    persistedOpenExamPolicy = getDefaultOpenExamPolicy();
  }
}

export {
  clearServerQuestionKeyCache,
  getDefaultTestFirestoreDriver,
  setFirebaseAdminDriverForTest,
  migrateLegacyResultCollectionsToPrimary,
};

export function configurePrimaryAdminForTest(params: {
  primaryAdminEmail: string;
  adminUid?: string;
  teacherId?: string;
  name?: string;
  password?: string;
  allowlistEnabled?: boolean;
}): { teacherId: string; email: string } {
  if (process.env.NODE_ENV !== 'test' && process.env.SOALPINTAR_ALLOW_TEST_HOOKS !== '1') {
    throw new Error('Primary Admin test configuration only allowed in test environment.');
  }
  const cleanEmail = params.primaryAdminEmail.trim().toLowerCase();
  const teacherId = params.teacherId || 'teacher-' + crypto.randomUUID();
  const now = new Date().toISOString();
  persistedAllowlistState = {
    primaryAdminEmail: cleanEmail,
    allowlistEnabled: params.allowlistEnabled ?? true,
    accounts: persistedAllowlistState.accounts,
    updatedAt: now,
  };
  persistedBootstrapState.completed = true;
  persistedBootstrapState.status = 'completed';
  persistedBootstrapState.primaryAdminEmail = cleanEmail;
  if (params.adminUid) persistedBootstrapState.adminUid = params.adminUid;
  persistedBootstrapState.completedAt = now;

  const existing = registeredTeachers.find((t) => t.email.toLowerCase() === cleanEmail);
  if (!existing) {
    registeredTeachers.unshift({
      id: teacherId,
      name: params.name || 'Primary Admin Test',
      email: cleanEmail,
      passwordHash: hashPassword(
        params.password || crypto.randomBytes(16).toString('hex'),
        MIN_TEACHER_PASSWORD_LENGTH
      ),
      subject: '',
      school: 'SMPN 1 Pabedilan',
      role: 'Admin Sekolah',
      status: 'Aktif',
      isActive: true,
      tokenVersion: 1,
      lastPasswordChangedAt: now,
      createdAt: now,
      source: 'pengaturan',
    });
  } else {
    existing.role = 'Admin Sekolah';
    existing.status = 'Aktif';
    existing.isActive = true;
  }

  return { teacherId: existing?.id || teacherId, email: cleanEmail };
}

export function sanitizeTeacher<T extends Record<string, any>>(
  teacher: T
): Omit<T, 'password' | 'passwordHash' | 'passwordSet'> & {
  isActive: boolean;
  needsPasswordReset: boolean;
} {
  const {
    password: _password,
    passwordHash: _passwordHash,
    passwordSet: rawPasswordSet,
    ...safeTeacher
  } = teacher;
  const isActive = safeTeacher.status !== 'Nonaktif' && safeTeacher.isActive !== false;
  return {
    ...safeTeacher,
    isActive,
    // Hanya penanda boolean untuk panel Admin: akun hasil pemulihan Cloud belum punya sandi lokal
    needsPasswordReset: rawPasswordSet === false,
  };
}

export async function seedInitialAdmin(): Promise<boolean> {
  const adminName = String(process.env.INITIAL_ADMIN_NAME || '').trim();
  const adminEmail = String(process.env.INITIAL_ADMIN_EMAIL || '').trim().toLowerCase();
  const adminPassword = String(process.env.INITIAL_ADMIN_PASSWORD || '');

  // Normalize any existing accounts with legacy roles or INITIAL_ADMIN_EMAIL
  let normalizedExisting = false;
  for (const teacher of registeredTeachers) {
    const expectedRole = normalizeLegacyOrValidRole(teacher.role, teacher.email);
    if (teacher.role !== expectedRole) {
      teacher.role = expectedRole;
      normalizedExisting = true;
    }
    if (
      adminEmail &&
      adminEmail !== LEGACY_REMOVED_PRIMARY_ADMIN_EMAIL &&
      teacher.email.toLowerCase() === adminEmail &&
      teacher.role !== 'Admin Sekolah'
    ) {
      teacher.role = 'Admin Sekolah';
      normalizedExisting = true;
    }
  }
  if (normalizedExisting) {
    persistTeachersNow();
  }

  if (persistedBootstrapState.completed || registeredTeachers.length !== 0) {
    return false;
  }

  if (
    !adminName ||
    !adminEmail ||
    !adminEmail.includes('@') ||
    adminEmail === LEGACY_REMOVED_PRIMARY_ADMIN_EMAIL ||
    !adminPassword.trim()
  ) {
    return false;
  }

  if (adminPassword.length < MIN_TEACHER_PASSWORD_LENGTH) {
    console.warn(
      `[Startup Security] Peringatan: INITIAL_ADMIN_PASSWORD kurang dari ${MIN_TEACHER_PASSWORD_LENGTH} karakter. Segera perbarui setelah login.`
    );
  }

  const passwordHash = hashPassword(
    adminPassword,
    Math.min(MIN_TEACHER_PASSWORD_LENGTH, Math.max(1, adminPassword.trim().length))
  );
  registeredTeachers.push({
    id: 'teacher-' + crypto.randomUUID(),
    name: adminName,
    email: adminEmail,
    passwordHash,
    subject: '',
    school: '',
    role: 'Admin Sekolah',
    status: 'Aktif',
    isActive: true,
    tokenVersion: 1,
    lastPasswordChangedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    source: 'pengaturan',
  });
  persistTeachersNow();
  return true;
}

function hasActiveAdminAccount(): boolean {
  return registeredTeachers.some(
    (t) =>
      t.isActive &&
      t.status !== 'Nonaktif' &&
      normalizeLegacyOrValidRole(t.role, t.email) === 'Admin Sekolah'
  );
}

app.get('/api/auth/bootstrap-status', (_req: Request, res: Response) => {
  const hasAdmin = persistedBootstrapState.completed || hasActiveAdminAccount();
  const secretStatus = validateBootstrapAdminSecretConfig();
  return res.json({
    success: true,
    hasAdmin,
    completed: hasAdmin,
    bootstrapConfigured: secretStatus.configured,
    hasRegisteredTeachers: registeredTeachers.some(
      (t) => t.isActive && t.status !== 'Nonaktif'
    ),
  });
});

app.post('/api/auth/bootstrap-admin', async (req: Request, res: Response) => {
  const clientIp = extractClientIp(req);
  const isStrictProductionHttpReject =
    process.env.NODE_ENV !== 'test' &&
    (detectRuntimeMode() === 'production' ||
      String(process.env.APP_ENV || '').trim().toLowerCase() === 'production');

  if (isStrictProductionHttpReject && !isHttpsRequest(req)) {
    recordBootstrapAttempt({
      ip: clientIp,
      outcome: 'rejected',
      statusCode: 403,
      reason: 'Rejected non-HTTPS request in production mode.',
    });
    return res.status(403).json({
      success: false,
      message: 'Pendaftaran Admin Utama wajib dilakukan melalui koneksi HTTPS yang terenkripsi.',
    });
  }

  const rateKey = `bootstrap-admin:${clientIp}`;
  const rate = await checkAndConsumeRateLimit(rateKey, 8, 15 * 60 * 1000);
  if (!rate.allowed) {
    const rejectStatus = rate.unavailable ? 503 : 429;
    recordBootstrapAttempt({
      ip: clientIp,
      outcome: rate.unavailable ? 'error' : 'rejected',
      statusCode: rejectStatus,
      reason: rate.unavailable
        ? 'Redis REST rate limiter unavailable (fail-closed 503).'
        : 'Rate limit exceeded for bootstrap-admin.',
    });
    return sendRateLimitRejection(
      res,
      rate,
      `Terlalu banyak percobaan aktivasi Admin Utama. Coba lagi dalam ${rate.retryAfterSec} detik.`
    );
  }

  // 1. Validasi keberadaan & entropi BOOTSTRAP_ADMIN_SECRET di environment server (tanpa default/fallback)
  const secretConfig = validateBootstrapAdminSecretConfig();
  const rawBody = req.body && typeof req.body === 'object' ? req.body : {};
  const suppliedSecret =
    rawBody.activationSecret ??
    rawBody.bootstrapSecret ??
    req.headers['x-bootstrap-secret'];

  const authHeader = String(req.headers.authorization || '').trim();
  const headerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const bodyToken =
    typeof rawBody.firebaseIdToken === 'string' ? rawBody.firebaseIdToken.trim() : '';
  const firebaseIdToken = headerToken || bodyToken;

  if (!secretConfig.configured) {
    recordBootstrapAttempt({
      ip: clientIp,
      outcome: 'rejected',
      statusCode: 503,
      reason: 'BOOTSTRAP_ADMIN_SECRET is missing or does not meet entropy requirements.',
      suppliedSecret,
      firebaseToken: firebaseIdToken,
    });
    return res.status(503).json({
      success: false,
      message:
        'Aktivasi Admin Utama belum diaktifkan oleh pemilik aplikasi (kunci aktivasi server belum dikonfigurasi dengan aman).',
    });
  }

  // 2. Validasi format & panjang input lalu bandingkan dengan constant-time comparison
  if (!verifyBootstrapActivationSecret(suppliedSecret, secretConfig.secret)) {
    recordBootstrapAttempt({
      ip: clientIp,
      outcome: 'rejected',
      statusCode: 403,
      reason: 'Invalid or missing activation secret.',
      suppliedSecret,
      firebaseToken: firebaseIdToken,
    });
    return res.status(403).json({
      success: false,
      message: 'Kunci aktivasi Admin Utama tidak valid.',
    });
  }

  // 3. Verifikasi identitas lewat Firebase Authentication ID Token (tidak percaya email/UID/role payload browser)
  if (!firebaseIdToken) {
    recordBootstrapAttempt({
      ip: clientIp,
      outcome: 'rejected',
      statusCode: 401,
      reason: 'Missing Firebase Authentication ID Token.',
      suppliedSecret,
    });
    return res.status(401).json({
      success: false,
      message: 'Autentikasi Google (Firebase ID Token) wajib disertakan untuk aktivasi Admin Utama.',
    });
  }

  const tokenCheck = await activeVerifyFirebaseBootstrapToken(firebaseIdToken);
  if (!tokenCheck.ok) {
    recordBootstrapAttempt({
      ip: clientIp,
      outcome: 'rejected',
      statusCode: tokenCheck.status,
      reason: tokenCheck.message,
      suppliedSecret,
      firebaseToken: firebaseIdToken,
    });
    return res.status(tokenCheck.status).json({
      success: false,
      message: tokenCheck.message,
    });
  }

  const verifiedEmail = tokenCheck.email;
  const verifiedUid = tokenCheck.uid;

  if (persistedBootstrapState.completed || hasActiveAdminAccount()) {
    recordBootstrapAttempt({
      ip: clientIp,
      outcome: 'rejected',
      statusCode: 409,
      reason: 'Bootstrap already completed or active admin already exists.',
      email: verifiedEmail,
      suppliedSecret,
      firebaseToken: firebaseIdToken,
    });
    return res.status(409).json({
      success: false,
      message:
        'Pendaftaran Admin Utama sudah selesai (completed) atau akun Admin sudah ada. Bootstrap tidak dapat diulang.',
    });
  }

  // 4. Pastikan hanya email Admin Utama yang ditentukan pemilik aplikasi yang dapat melakukan bootstrap
  if (!isDesignatedBootstrapAdminEmail(verifiedEmail)) {
    recordBootstrapAttempt({
      ip: clientIp,
      outcome: 'rejected',
      statusCode: 403,
      reason: 'Verified Google email does not match designated Primary Admin email.',
      email: verifiedEmail,
      suppliedSecret,
      firebaseToken: firebaseIdToken,
    });
    return res.status(403).json({
      success: false,
      message: 'Akun Google ini tidak ditetapkan sebagai Admin Utama oleh pemilik aplikasi.',
    });
  }

  // Tolak manipulasi email/role eksplisit dari body agar tidak ada spoofing
  if (
    typeof rawBody.email === 'string' &&
    rawBody.email.trim() &&
    rawBody.email.trim().toLowerCase() !== verifiedEmail
  ) {
    recordBootstrapAttempt({
      ip: clientIp,
      outcome: 'rejected',
      statusCode: 403,
      reason: 'Body email mismatched verified Firebase token email.',
      email: verifiedEmail,
      suppliedSecret,
      firebaseToken: firebaseIdToken,
    });
    return res.status(403).json({
      success: false,
      message: 'Email pada payload tidak boleh berbeda dari akun Google terverifikasi.',
    });
  }

  const cleanName = String(rawBody.name || tokenCheck.name || '').trim().slice(0, 120);
  if (!cleanName) {
    return res.status(400).json({
      success: false,
      message: 'Nama lengkap Admin Utama wajib diisi.',
    });
  }

  const rawPassword = rawBody.password;
  let passwordHash: string;
  if (rawPassword !== undefined && rawPassword !== null && String(rawPassword) !== '') {
    if (
      typeof rawPassword !== 'string' ||
      !rawPassword.trim() ||
      rawPassword.length < MIN_TEACHER_PASSWORD_LENGTH
    ) {
      return res.status(400).json({
        success: false,
        message: `Kata sandi minimal ${MIN_TEACHER_PASSWORD_LENGTH} karakter.`,
      });
    }
    try {
      passwordHash = hashPassword(rawPassword, MIN_TEACHER_PASSWORD_LENGTH);
    } catch (err: any) {
      const statusCode =
        err instanceof PasswordValidationError || err?.status === 400 ? 400 : 500;
      return res.status(statusCode).json({
        success: false,
        message: err?.message || 'Kata sandi tidak valid.',
      });
    }
  } else {
    // Jika aktivasi memakai Google Auth saja tanpa sandi lokal, buat hash acak kriptografis 32-byte
    passwordHash = hashPassword(crypto.randomBytes(32).toString('hex'), MIN_TEACHER_PASSWORD_LENGTH);
  }

  // 5. Kunci satu-kali atomik (Mutex proses + pemeriksaan state lokal + Transaksi permanen Firestore)
  return withBootstrapMutex(async () => {
    if (persistedBootstrapState.completed || hasActiveAdminAccount()) {
      recordBootstrapAttempt({
        ip: clientIp,
        outcome: 'rejected',
        statusCode: 409,
        reason: 'Bootstrap already completed or active admin already exists.',
        email: verifiedEmail,
        suppliedSecret,
        firebaseToken: firebaseIdToken,
      });
      return res.status(409).json({
        success: false,
        message:
          'Pendaftaran Admin Utama sudah selesai (completed) atau akun Admin sudah ada. Bootstrap tidak dapat diulang.',
      });
    }

    if (registeredTeachers.some((t) => t.email.toLowerCase() === verifiedEmail)) {
      recordBootstrapAttempt({
        ip: clientIp,
        outcome: 'rejected',
        statusCode: 409,
        reason: 'Designated email already registered in teachers store.',
        email: verifiedEmail,
        suppliedSecret,
        firebaseToken: firebaseIdToken,
      });
      return res.status(409).json({
        success: false,
        message: 'Akun Admin Utama sudah terdaftar di sistem.',
      });
    }

    const cleanSchool = String(rawBody.school || '').trim().slice(0, 160) || 'SMPN 1 Pabedilan';
    const txResult = await activeBootstrapFirestoreTransaction({
      projectId: FIREBASE_PROJECT_ID,
      databaseId: FIREBASE_DATABASE_ID,
      firebaseIdToken,
      verifiedEmail,
      verifiedUid,
      schoolName: cleanSchool,
    });

    if (!txResult.ok) {
      if (txResult.status === 409) {
        persistedBootstrapState.completed = true;
        persistedBootstrapState.status = 'completed';
        persistedBootstrapState.primaryAdminEmail =
          persistedBootstrapState.primaryAdminEmail || verifiedEmail;
        persistedBootstrapState.completedAt =
          persistedBootstrapState.completedAt || new Date().toISOString();
      }
      recordBootstrapAttempt({
        ip: clientIp,
        outcome: txResult.status === 503 ? 'error' : 'rejected',
        statusCode: txResult.status,
        reason: txResult.message,
        email: verifiedEmail,
        suppliedSecret,
        firebaseToken: firebaseIdToken,
      });
      return res.status(txResult.status).json({
        success: false,
        message: txResult.message,
      });
    }

    const completedAt = txResult.completedAt;
    // Role dipaksa Admin Sekolah di server (abaikan rawBody.role)
    const newAdmin: TeacherAccountRecord = {
      id: 'teacher-' + crypto.randomUUID(),
      name: cleanName,
      email: verifiedEmail,
      passwordHash,
      subject: String(rawBody.subject || '').trim().slice(0, 120),
      school: cleanSchool,
      role: 'Admin Sekolah',
      status: 'Aktif',
      isActive: true,
      tokenVersion: 1,
      lastPasswordChangedAt: completedAt,
      createdAt: completedAt,
      source: 'portal_daftar',
    };

    registeredTeachers.unshift(newAdmin);
    persistTeachersNow();

    persistedAllowlistState = {
      primaryAdminEmail: verifiedEmail,
      allowlistEnabled: true,
      accounts: persistedAllowlistState.accounts,
      updatedAt: completedAt,
    };
    persistAllowlistNow();

    persistedBootstrapState.completed = true;
    persistedBootstrapState.status = 'completed';
    persistedBootstrapState.primaryAdminEmail = verifiedEmail;
    persistedBootstrapState.adminUid = verifiedUid;
    persistedBootstrapState.completedAt = completedAt;
    recordBootstrapAttempt({
      ip: clientIp,
      outcome: 'completed',
      statusCode: 201,
      reason: 'Primary Admin bootstrap completed and locked permanently.',
      email: verifiedEmail,
      suppliedSecret,
      firebaseToken: firebaseIdToken,
    });

    try {
      const cookieOptions = getTeacherCookieOptions(req);
      const jti = crypto.randomUUID();
      const token = await new SignJWT({
        sub: newAdmin.id,
        email: newAdmin.email,
        name: newAdmin.name,
        role: newAdmin.role,
        tokenVersion: newAdmin.tokenVersion ?? 1,
      })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuer(JWT_ISSUER)
        .setAudience(JWT_AUDIENCE)
        .setJti(jti)
        .setIssuedAt()
        .setExpirationTime('8h')
        .sign(getTeacherJwtSecret());

      clearRateLimit(rateKey);
      res.cookie(TEACHER_SESSION_COOKIE_NAME, token, cookieOptions);

      return res.status(201).json({
        success: true,
        bootstrapStatus: 'completed',
        sessionToken: token,
        teacher: {
          ...sanitizeTeacher(newAdmin),
          isPrimaryAdmin: true,
        },
        teachers: registeredTeachers.map(sanitizeTeacher),
      });
    } catch (err: any) {
      if (err instanceof InsecureCookieTransportError) {
        return res.status(err.statusCode).json({
          success: false,
          message: err.message,
        });
      }
      console.error(
        'Failed to issue bootstrap admin session JWT:',
        redactBootstrapSecrets(err, [suppliedSecret, firebaseIdToken])
      );
      return res.status(500).json({
        success: false,
        message: 'Admin Utama berhasil dikunci, namun gagal menerbitkan sesi autentikasi.',
      });
    }
  });
});

const PRIMARY_MIGRATION_REAUTH_MAX_AGE_SEC = 15 * 60;

app.post(
  '/api/auth/migrate-primary-admin',
  requireAuth,
  requirePrimaryAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const clientIp = extractClientIp(req);
    const actor = req.authContext!;
    const rateKey = `migrate-primary-admin:${clientIp}`;
    const rate = await checkAndConsumeRateLimit(rateKey, 6, 15 * 60 * 1000);
    if (!rate.allowed) {
      const rejectStatus = rate.unavailable ? 503 : 429;
      recordBootstrapAttempt({
        event: 'primary_migration',
        ip: clientIp,
        outcome: rate.unavailable ? 'error' : 'rejected',
        statusCode: rejectStatus,
        reason: rate.unavailable
          ? 'Redis REST rate limiter unavailable (fail-closed 503).'
          : 'Rate limit exceeded for migrate-primary-admin.',
        email: actor.email,
      });
      return sendRateLimitRejection(
        res,
        rate,
        `Terlalu banyak percobaan migrasi Admin Utama. Coba lagi dalam ${rate.retryAfterSec} detik.`
      );
    }

    const isStrictProductionHttpReject =
      process.env.NODE_ENV !== 'test' &&
      (detectRuntimeMode() === 'production' ||
        String(process.env.APP_ENV || '').trim().toLowerCase() === 'production');

    if (isStrictProductionHttpReject && !isHttpsRequest(req)) {
      recordBootstrapAttempt({
        event: 'primary_migration',
        ip: clientIp,
        outcome: 'rejected',
        statusCode: 403,
        reason: 'Rejected non-HTTPS primary admin migration request in production.',
        email: actor.email,
      });
      return res.status(403).json({
        success: false,
        message: 'Pergantian Admin Utama wajib dilakukan melalui koneksi HTTPS yang terenkripsi.',
      });
    }

    const rawBody = req.body && typeof req.body === 'object' ? req.body : {};
    const authHeader = String(req.headers.authorization || '').trim();
    const headerBearer = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : '';
    const currentAdminIdToken =
      typeof rawBody.currentAdminIdToken === 'string' && rawBody.currentAdminIdToken.trim()
        ? rawBody.currentAdminIdToken.trim()
        : actor.authMethod === 'firebase_bearer'
          ? headerBearer
          : '';
    const newAdminIdToken =
      typeof rawBody.newAdminIdToken === 'string' ? rawBody.newAdminIdToken.trim() : '';

    if (rawBody.confirmTransfer !== true) {
      return res.status(400).json({
        success: false,
        message: 'Konfirmasi eksplisit (confirmTransfer: true) wajib disertakan sebelum memindahkan hak Admin Utama.',
      });
    }

    if (!currentAdminIdToken) {
      recordBootstrapAttempt({
        event: 'primary_migration',
        ip: clientIp,
        outcome: 'rejected',
        statusCode: 403,
        reason: 'Missing currentAdminIdToken for re-verification.',
        email: actor.email,
        extraSecrets: [newAdminIdToken],
      });
      return res.status(403).json({
        success: false,
        message: 'Diperlukan token autentikasi Google terbaru (verifikasi ulang) milik Admin Utama saat ini.',
      });
    }

    if (!newAdminIdToken) {
      recordBootstrapAttempt({
        event: 'primary_migration',
        ip: clientIp,
        outcome: 'rejected',
        statusCode: 400,
        reason: 'Missing newAdminIdToken for target email ownership verification.',
        email: actor.email,
        firebaseToken: currentAdminIdToken,
      });
      return res.status(400).json({
        success: false,
        message: 'Token Google terverifikasi milik email Admin Utama baru wajib disertakan.',
      });
    }

    const currentCheck = await activeVerifyFirebaseBootstrapToken(currentAdminIdToken);
    if (!currentCheck.ok) {
      recordBootstrapAttempt({
        event: 'primary_migration',
        ip: clientIp,
        outcome: 'rejected',
        statusCode: currentCheck.status,
        reason: `Current admin re-verification failed: ${currentCheck.message}`,
        email: actor.email,
        firebaseToken: currentAdminIdToken,
        extraSecrets: [newAdminIdToken],
      });
      return res.status(currentCheck.status).json({
        success: false,
        message: `Verifikasi ulang Admin Utama saat ini gagal: ${currentCheck.message}`,
      });
    }

    if (currentCheck.email !== actor.email.toLowerCase()) {
      recordBootstrapAttempt({
        event: 'primary_migration',
        ip: clientIp,
        outcome: 'rejected',
        statusCode: 403,
        reason: 'Re-verification token email does not match authenticated Primary Admin.',
        email: actor.email,
        firebaseToken: currentAdminIdToken,
        extraSecrets: [newAdminIdToken],
      });
      return res.status(403).json({
        success: false,
        message: 'Identitas verifikasi ulang tidak cocok dengan Admin Utama yang sedang aktif.',
      });
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const reauthSec = currentCheck.authTime ?? currentCheck.issuedAt;
    if (
      reauthSec === undefined ||
      nowSec - reauthSec > PRIMARY_MIGRATION_REAUTH_MAX_AGE_SEC
    ) {
      recordBootstrapAttempt({
        event: 'primary_migration',
        ip: clientIp,
        outcome: 'rejected',
        statusCode: 403,
        reason: 'Current Primary Admin re-authentication timestamp expired or missing.',
        email: actor.email,
        firebaseToken: currentAdminIdToken,
        extraSecrets: [newAdminIdToken],
      });
      return res.status(403).json({
        success: false,
        message: 'Sesi verifikasi ulang sudah kedaluwarsa. Harap login/verifikasi ulang Google Admin Utama saat ini.',
      });
    }

    const newCheck = await activeVerifyFirebaseBootstrapToken(newAdminIdToken);
    if (!newCheck.ok) {
      recordBootstrapAttempt({
        event: 'primary_migration',
        ip: clientIp,
        outcome: 'rejected',
        statusCode: newCheck.status,
        reason: `New admin email ownership verification failed: ${newCheck.message}`,
        email: actor.email,
        firebaseToken: currentAdminIdToken,
        extraSecrets: [newAdminIdToken],
      });
      return res.status(newCheck.status).json({
        success: false,
        message: `Verifikasi akun Admin Utama baru gagal: ${newCheck.message}`,
      });
    }

    const requestedTargetEmail =
      typeof rawBody.newPrimaryAdminEmail === 'string'
        ? rawBody.newPrimaryAdminEmail.trim().toLowerCase()
        : '';
    if (requestedTargetEmail && requestedTargetEmail !== newCheck.email) {
      recordBootstrapAttempt({
        event: 'primary_migration',
        ip: clientIp,
        outcome: 'rejected',
        statusCode: 403,
        reason: 'Target email payload mismatched verified Firebase token email.',
        email: actor.email,
        firebaseToken: currentAdminIdToken,
        extraSecrets: [newAdminIdToken],
      });
      return res.status(403).json({
        success: false,
        message: 'Email target pada permintaan tidak cocok dengan token Google terverifikasi milik Admin Utama baru.',
      });
    }

    if (newCheck.email === currentCheck.email) {
      return res.status(400).json({
        success: false,
        message: 'Email Admin Utama baru tidak boleh sama dengan Admin Utama saat ini.',
      });
    }

    const cleanSchool = String(rawBody.schoolName || '').trim().slice(0, 160) || 'SMPN 1 Pabedilan';

    return withBootstrapMutex(async () => {
      const currentEffective = getEffectivePrimaryAdminEmail();
      if (currentCheck.email !== currentEffective || !isPrimaryAdminEmail(currentCheck.email)) {
        recordBootstrapAttempt({
          event: 'primary_migration',
          ip: clientIp,
          outcome: 'rejected',
          statusCode: 409,
          reason: 'Primary Admin changed concurrently before lock acquisition.',
          email: currentCheck.email,
          firebaseToken: currentAdminIdToken,
          extraSecrets: [newAdminIdToken],
        });
        return res.status(409).json({
          success: false,
          message: 'Admin Utama telah berubah secara bersamaan oleh permintaan lain.',
        });
      }

      const txResult = await activePrimaryAdminMigrationTransaction({
        projectId: FIREBASE_PROJECT_ID,
        databaseId: FIREBASE_DATABASE_ID,
        currentAdminIdToken,
        currentAdminEmail: currentCheck.email,
        currentAdminUid: currentCheck.uid,
        newAdminIdToken,
        newAdminEmail: newCheck.email,
        newAdminUid: newCheck.uid,
        schoolName: cleanSchool,
      });

      if (!txResult.ok) {
        recordBootstrapAttempt({
          event: 'primary_migration',
          ip: clientIp,
          outcome: txResult.status === 503 ? 'error' : 'rejected',
          statusCode: txResult.status,
          reason: txResult.message,
          email: currentCheck.email,
          firebaseToken: currentAdminIdToken,
          extraSecrets: [newAdminIdToken],
        });
        return res.status(txResult.status).json({
          success: false,
          message: txResult.message,
        });
      }

      const migratedAt = txResult.migratedAt;
      const migrationTimeMs = Date.now();

      // 1. Cabut seluruh hak Admin Utama & sesi lama email sebelumnya tanpa menghapus data apapun
      revokeSessionsForEmail(currentCheck.email, migrationTimeMs);
      if (actor.jti) {
        revokeTokenId(actor.jti);
      }

      for (const teacher of registeredTeachers) {
        if (teacher.email.toLowerCase() === currentCheck.email) {
          if (teacher.role === 'Admin Sekolah') {
            teacher.role = 'Guru Mapel';
          }
          teacher.tokenVersion = (teacher.tokenVersion ?? 1) + 1;
        }
      }

      const updatedAccounts = persistedAllowlistState.accounts.map((acc) => {
        if (acc.email.toLowerCase() === currentCheck.email) {
          return {
            ...acc,
            role: acc.role === 'Admin Sekolah' ? ('Guru Mapel' as TeacherRole) : acc.role,
            isActive: false,
            tokenVersion: (acc.tokenVersion ?? 1) + 1,
            updatedAt: migratedAt,
          };
        }
        if (acc.email.toLowerCase() === newCheck.email) {
          return {
            ...acc,
            role: 'Admin Sekolah' as TeacherRole,
            isActive: true,
            updatedAt: migratedAt,
          };
        }
        return acc;
      });

      // 2. Pastikan Admin Utama baru tercatat aktif tanpa menghapus guru/peserta/soal/nilai lama
      const existingNewAdmin = registeredTeachers.find(
        (t) => t.email.toLowerCase() === newCheck.email
      );
      if (existingNewAdmin) {
        existingNewAdmin.role = 'Admin Sekolah';
        existingNewAdmin.status = 'Aktif';
        existingNewAdmin.isActive = true;
        if (!existingNewAdmin.name && newCheck.name) {
          existingNewAdmin.name = newCheck.name;
        }
      } else {
        registeredTeachers.unshift({
          id: 'teacher-' + crypto.randomUUID(),
          name: newCheck.name || 'Admin Utama',
          email: newCheck.email,
          passwordHash: hashPassword(crypto.randomBytes(32).toString('hex'), MIN_TEACHER_PASSWORD_LENGTH),
          subject: '',
          school: cleanSchool,
          role: 'Admin Sekolah',
          status: 'Aktif',
          isActive: true,
          tokenVersion: 1,
          lastPasswordChangedAt: migratedAt,
          createdAt: migratedAt,
          source: 'pengaturan',
        });
      }
      persistTeachersNow();

      persistedAllowlistState = {
        primaryAdminEmail: newCheck.email,
        allowlistEnabled: true,
        accounts: updatedAccounts,
        updatedAt: migratedAt,
        primaryMigratedAt: migratedAt,
      };
      persistAllowlistNow();

      // Bootstrap tetap terkunci permanen — tidak pernah dibuka kembali
      persistedBootstrapState.completed = true;
      persistedBootstrapState.status = 'completed';
      persistedBootstrapState.primaryAdminEmail = newCheck.email;
      persistedBootstrapState.adminUid = newCheck.uid;
      persistedBootstrapState.completedAt = persistedBootstrapState.completedAt || migratedAt;

      recordBootstrapAttempt({
        event: 'primary_migration',
        ip: clientIp,
        outcome: 'completed',
        statusCode: 200,
        reason: `Primary Admin migrated atomically to ${newCheck.email}.`,
        email: newCheck.email,
        firebaseToken: currentAdminIdToken,
        extraSecrets: [newAdminIdToken],
      });

      if (actor.authMethod === 'teacher_session') {
        try {
          res.clearCookie(TEACHER_SESSION_COOKIE_NAME, getTeacherClearCookieOptions(req));
        } catch {
          // ignore cookie clear warnings in non-HTTPS test transport
        }
      }
      clearRateLimit(rateKey);

      return res.status(200).json({
        success: true,
        bootstrapStatus: 'completed',
        previousPrimaryAdminEmail: currentCheck.email,
        primaryAdminEmail: newCheck.email,
        adminUid: newCheck.uid,
        migratedAt,
        oldSessionsRevoked: true,
        message: `Admin Utama berhasil dipindahkan secara atomik ke ${newCheck.email}. Sesi lama telah dicabut.`,
      });
    });
  }
);

app.get('/api/portal/teachers', async (req: Request, res: Response) => {
  const ctx = await resolveOptionalTeacherOrFirebaseContext(req);
  const activeCount = registeredTeachers.filter(
    (t) =>
      t.isActive &&
      t.status !== 'Nonaktif' &&
      (t.role === 'Guru Mapel' || t.role === 'Pengawas')
  ).length;
  if (!ctx) {
    return res.json({
      success: true,
      hasRegisteredTeachers: activeCount > 0,
      teachers: [],
    });
  }
  const directoryTeachers = registeredTeachers
    .filter(
      (t) =>
        t.isActive &&
        t.status !== 'Nonaktif' &&
        (t.role === 'Guru Mapel' || t.role === 'Pengawas')
    )
    .map((t) => sanitizeTeacher(t));
  return res.json({
    success: true,
    hasRegisteredTeachers: activeCount > 0,
    teachers: directoryTeachers,
  });
});

app.get('/api/teachers/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const ctx = req.authContext!;
  const found = registeredTeachers.find(
    (t) => t.id === ctx.subjectId || t.email.toLowerCase() === ctx.email.toLowerCase()
  );
  if (!found) {
    if (
      ctx.authMethod === 'firebase_bearer' ||
      (ctx.authMethod === 'teacher_session' && ctx.isAllowlisted && ctx.isActive)
    ) {
      return res.json({
        success: true,
        teacher: {
          id: ctx.subjectId,
          name: ctx.displayName,
          email: ctx.email,
          role: ctx.canonicalRole === 'Primary Admin' ? 'Admin Sekolah' : ctx.canonicalRole,
          canonicalRole: ctx.canonicalRole,
          status: 'Aktif',
          isActive: true,
          isPrimaryAdmin: ctx.isPrimaryAdmin,
          createdAt: new Date().toISOString(),
        },
      });
    }
    return res.status(401).json({ error: 'Unauthorized' });
  }
  if (found.status === 'Nonaktif' || !found.isActive) {
    return res.status(403).json({ error: 'Forbidden', message: 'Akun dinonaktifkan.' });
  }
  const normalizedRole = normalizeLegacyOrValidRole(found.role, found.email);
  if (found.role !== normalizedRole) {
    found.role = normalizedRole;
    persistTeachersNow();
  }
  return res.json({
    success: true,
    teacher: {
      ...sanitizeTeacher(found),
      canonicalRole: ctx.canonicalRole,
      isPrimaryAdmin: ctx.isPrimaryAdmin,
    },
  });
});

app.get(
  '/api/teachers',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah'),
  (_req: Request, res: Response) => {
    return res.json({ success: true, teachers: registeredTeachers.map(sanitizeTeacher) });
  }
);

app.post(
  '/api/teachers',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah'),
  async (req: AuthenticatedRequest, res: Response) => {
    const rateKey = `teachers-create:${extractClientIp(req)}`;
    const rate = await checkAndConsumeRateLimit(rateKey, 60, 15 * 60 * 1000);
    if (!rate.allowed) {
      return sendRateLimitRejection(
        res,
        rate,
        `Terlalu banyak permintaan penambahan akun guru. Coba lagi dalam ${rate.retryAfterSec} detik.`
      );
    }
    const { name, email, password, subject, school, role, status, isActive, source } = req.body || {};
    const cleanName = String(name || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();

    if (!cleanName || !cleanEmail || !cleanEmail.includes('@')) {
      return res.status(400).json({ success: false, message: 'Nama dan email guru yang valid wajib diisi.' });
    }
    if (typeof password !== 'string' || !password.trim()) {
      return res.status(400).json({ success: false, message: 'Kata sandi wajib diisi dan tidak boleh kosong.' });
    }
    if (password.length < MIN_TEACHER_PASSWORD_LENGTH) {
      return res.status(400).json({
        success: false,
        message: `Kata sandi minimal ${MIN_TEACHER_PASSWORD_LENGTH} karakter.`,
      });
    }

    let resolvedRole: TeacherRole = 'Guru Mapel';
    if (role !== undefined && role !== null && String(role).trim() !== '') {
      if (!isValidTeacherRole(role)) {
        return res.status(400).json({
          success: false,
          message: "Role tidak valid. Pilih 'Admin Sekolah', 'Guru Mapel', atau 'Pengawas'.",
        });
      }
      resolvedRole = role;
    }

    if (
      (resolvedRole === 'Admin Sekolah' ||
        isPrimaryAdminEmail(cleanEmail) ||
        isDesignatedBootstrapAdminEmail(cleanEmail)) &&
      !req.authContext?.isPrimaryAdmin
    ) {
      return res.status(403).json({
        success: false,
        message: 'Hanya Administrator Utama yang dapat membuat akun Admin Utama atau Admin Sekolah.',
      });
    }

    const duplicate = registeredTeachers.find((t) => t.email.toLowerCase() === cleanEmail);
    if (duplicate) {
      return res.status(409).json({
        success: false,
        message: `Email "${cleanEmail}" sudah terdaftar di sistem.`,
      });
    }

    let passwordHash: string;
    try {
      passwordHash = hashPassword(password, MIN_TEACHER_PASSWORD_LENGTH);
    } catch (err: any) {
      const statusCode = err instanceof PasswordValidationError || err?.status === 400 ? 400 : 500;
      return res.status(statusCode).json({
        success: false,
        message: err?.message || 'Kata sandi tidak valid.',
      });
    }

    const resolvedIsActive =
      status === 'Nonaktif' || isActive === false ? false : true;
    const resolvedStatus: 'Aktif' | 'Nonaktif' = resolvedIsActive ? 'Aktif' : 'Nonaktif';

    const newTeacher: TeacherAccountRecord = {
      id: 'teacher-' + crypto.randomUUID(),
      name: cleanName,
      email: cleanEmail,
      passwordHash,
      subject: String(subject || '').trim(),
      school: String(school || '').trim(),
      role: resolvedRole,
      status: resolvedStatus,
      isActive: resolvedIsActive,
      tokenVersion: 1,
      lastPasswordChangedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      source: source === 'portal_daftar' ? 'portal_daftar' : 'pengaturan',
      passwordSet: true,
    };

    registeredTeachers.unshift(newTeacher);
    persistTeachersNow();
    if (ensureTeacherInAllowlist(newTeacher)) persistAllowlistNow();
    appendSecurityAuditLog({
      event: 'teacher_create',
      outcome: 'success',
      actorEmail: req.authContext?.email,
      actorRole: req.authContext?.canonicalRole,
      actorId: req.authContext?.subjectId,
      target: cleanEmail,
      ip: extractClientIp(req),
      statusCode: 201,
      details: { role: resolvedRole, status: resolvedStatus },
    });
    return res.status(201).json({
      success: true,
      teacher: sanitizeTeacher(newTeacher),
      teachers: registeredTeachers.map(sanitizeTeacher),
    });
  }
);

app.post('/api/teachers/register-pengawas', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const clientIp = extractClientIp(req);
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const cleanName = String(body.name || '').trim().slice(0, 120);
  const cleanEmail = String(body.email || '').trim().toLowerCase().slice(0, 160);
  const cleanSubject = String(body.subject || '').trim().slice(0, 120);
  const cleanSchool = String(body.school || '').trim().slice(0, 160);
  const rawPassword = typeof body.password === 'string' ? body.password : '';

  const rateKey = `register-pengawas:${clientIp}:${cleanEmail || 'unknown'}`;
  const rate = await checkAndConsumeRateLimit(rateKey, 8, 15 * 60 * 1000);
  if (!rate.allowed) {
    return sendRateLimitRejection(
      res,
      rate,
      `Terlalu banyak percobaan pendaftaran Pengawas. Silakan coba lagi dalam ${rate.retryAfterSec} detik.`
    );
  }

  if (!cleanName) {
    return res.status(400).json({
      success: false,
      message: 'Nama lengkap Pengawas wajib diisi.',
    });
  }
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return res.status(400).json({
      success: false,
      message: 'Format alamat email Pengawas tidak valid.',
    });
  }
  if (!rawPassword.trim() || rawPassword.length < MIN_TEACHER_PASSWORD_LENGTH) {
    return res.status(400).json({
      success: false,
      message: `Kata sandi minimal ${MIN_TEACHER_PASSWORD_LENGTH} karakter dan tidak boleh hanya spasi.`,
    });
  }

  if (
    isPrimaryAdminEmail(cleanEmail) ||
    isDesignatedBootstrapAdminEmail(cleanEmail) ||
    cleanEmail === LEGACY_REMOVED_PRIMARY_ADMIN_EMAIL
  ) {
    return res.status(403).json({
      success: false,
      message:
        'Email Administrator sistem tidak dapat didaftarkan ulang sebagai Pengawas.',
    });
  }

  let passwordHash: string;
  try {
    passwordHash = hashPassword(rawPassword, MIN_TEACHER_PASSWORD_LENGTH);
  } catch (err: any) {
    const statusCode = err instanceof PasswordValidationError || err?.status === 400 ? 400 : 500;
    return res.status(statusCode).json({
      success: false,
      message: err?.message || 'Kata sandi tidak memenuhi syarat keamanan.',
    });
  }

  // Periksa apakah penyedia Google ID Token terverifikasi disertakan untuk aktivasi mandiri akun Pengawas yang sudah diizinkan di Allowlist
  const authHeader = String(req.headers.authorization || '').trim();
  const headerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const bodyToken = typeof body.idToken === 'string' ? body.idToken.trim() : '';
  const firebaseIdToken = headerToken || bodyToken;

  let verifiedGoogleForSameEmail = false;
  if (firebaseIdToken) {
    const fbCheck = await verifyFirebaseUidBearerToken(firebaseIdToken);
    if (!fbCheck.ok) {
      return res.status(fbCheck.status).json({
        success: false,
        message: fbCheck.message,
      });
    }
    if (!fbCheck.emailVerified || !fbCheck.email) {
      return res.status(403).json({
        success: false,
        message: 'Akun Google harus memiliki email yang sudah terverifikasi.',
      });
    }
    if (fbCheck.email.toLowerCase() !== cleanEmail) {
      return res.status(403).json({
        success: false,
        message: `Email akun Google (${fbCheck.email}) harus sama persis dengan email Pengawas yang didaftarkan (${cleanEmail}).`,
      });
    }
    verifiedGoogleForSameEmail = true;
  }

  const existing = registeredTeachers.find(
    (t) => t.email.toLowerCase() === cleanEmail
  );
  const allowEntry = findAllowlistEntryByEmail(cleanEmail);

  if (existing && existing.role !== 'Pengawas') {
    const expectedTabLabel =
      existing.role === 'Admin Sekolah' ? 'Admin Sekolah / Admin Utama' : 'Guru Mapel';
    return res.status(403).json({
      success: false,
      code: 'portal_role_mismatch',
      message: `Email ini sudah terdaftar sebagai ${existing.role}. Silakan masuk melalui portal ${expectedTabLabel}.`,
    });
  }
  if (allowEntry && allowEntry.role !== 'Pengawas') {
    const expectedTabLabel =
      allowEntry.role === 'Admin Sekolah' ? 'Admin Sekolah / Admin Utama' : 'Guru Mapel';
    return res.status(403).json({
      success: false,
      code: 'portal_role_mismatch',
      message: `Email ini sudah terdaftar pada daftar izin sebagai ${allowEntry.role}. Silakan masuk melalui portal ${expectedTabLabel}.`,
    });
  }
  if (allowEntry && !allowEntry.isActive) {
    return res.status(403).json({
      success: false,
      message: 'Akses email ini sedang dinonaktifkan pada daftar izin (allowlist) Administrator.',
    });
  }

  // Jika Admin sudah mengizinkan email Pengawas di Allowlist/Direktori (tanpa sandi lokal) dan user membuktikan kepemilikan email lewat Google Auth:
  if (verifiedGoogleForSameEmail) {
    if (existing && (existing.status === 'Nonaktif' || !existing.isActive)) {
      return res.status(409).json({
        success: false,
        code: 'pending_approval',
        message:
          'Pendaftaran Pengawas untuk email ini masih berstatus Nonaktif dan menunggu persetujuan Admin Sekolah / Admin Utama.',
      });
    }

    if (existing && existing.passwordSet !== false) {
      return res.status(409).json({
        success: false,
        code: 'already_registered',
        message:
          'Akun Pengawas ini sudah aktif dengan kata sandi. Silakan langsung masuk melalui tab Masuk Pengawas Ujian.',
      });
    }

    const canSelfActivateWithGoogle =
      (allowEntry && allowEntry.isActive && allowEntry.role === 'Pengawas') ||
      (existing && existing.isActive && existing.status === 'Aktif' && existing.passwordSet === false);

    if (canSelfActivateWithGoogle) {
      let targetAccount: TeacherAccountRecord;
      if (existing) {
        existing.name = cleanName || existing.name;
        if (cleanSubject) existing.subject = cleanSubject;
        if (cleanSchool) existing.school = cleanSchool;
        existing.role = 'Pengawas';
        existing.passwordHash = passwordHash;
        existing.passwordSet = true;
        existing.lastPasswordChangedAt = new Date().toISOString();
        existing.tokenVersion = (existing.tokenVersion ?? 1) + 1;
        targetAccount = existing;
      } else {
        targetAccount = {
          id: 'teacher-' + crypto.randomUUID(),
          name: cleanName,
          email: cleanEmail,
          passwordHash,
          subject: cleanSubject,
          school: cleanSchool,
          role: 'Pengawas',
          status: 'Aktif',
          isActive: true,
          tokenVersion: 1,
          lastPasswordChangedAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
          source: 'portal_daftar',
          passwordSet: true,
        };
        registeredTeachers.unshift(targetAccount);
      }

      persistTeachersNow();
      if (ensureTeacherInAllowlist(targetAccount)) persistAllowlistNow();

      try {
        const cookieOptions = getTeacherCookieOptions(req);
        const jti = crypto.randomUUID();
        const tokenVersion = targetAccount.tokenVersion ?? 1;
        const token = await new SignJWT({
          sub: targetAccount.id,
          email: targetAccount.email,
          name: targetAccount.name,
          role: targetAccount.role,
          tokenVersion,
          authKind: 'google',
        })
          .setProtectedHeader({ alg: 'HS256' })
          .setIssuer(JWT_ISSUER)
          .setAudience(JWT_AUDIENCE)
          .setJti(jti)
          .setIssuedAt()
          .setExpirationTime('8h')
          .sign(getTeacherJwtSecret());

        clearRateLimit(rateKey);
        res.cookie(TEACHER_SESSION_COOKIE_NAME, token, cookieOptions);
        return res.status(201).json({
          success: true,
          activated: true,
          sessionToken: token,
          teacher: {
            ...sanitizeTeacher(targetAccount),
            isPrimaryAdmin: false,
          },
          message: 'Akun dan kata sandi Pengawas berhasil diaktivasi. Mengalihkan ke ruang Pengawas...',
        });
      } catch (err: any) {
        if (err instanceof InsecureCookieTransportError) {
          return res.status(err.statusCode).json({
            success: false,
            message: err.message,
          });
        }
        return res.status(201).json({
          success: true,
          activated: true,
          teacher: sanitizeTeacher(targetAccount),
          message: 'Kata sandi Pengawas berhasil diaktivasi. Silakan masuk menggunakan email dan kata sandi Anda.',
        });
      }
    }
  }

  // Tanpa aktivasi Google terverifikasi pada Allowlist:
  if (existing) {
    if (existing.isActive && existing.status === 'Aktif' && existing.passwordSet === false) {
      return res.status(409).json({
        success: false,
        code: 'activation_requires_google',
        message:
          'Email Pengawas ini sudah aktif di direktori tanpa kata sandi lokal. Klik "Verifikasi Google & Aktifkan Sandi" atau hubungi Admin.',
      });
    }
    if (existing.status === 'Nonaktif' || !existing.isActive) {
      return res.status(409).json({
        success: false,
        code: 'pending_approval',
        message:
          'Pendaftaran Pengawas untuk email ini sudah tercatat dan menunggu persetujuan Admin Sekolah / Admin Utama di menu Pengguna Guru & Pengawas.',
      });
    }
    return res.status(409).json({
      success: false,
      code: 'already_registered',
      message:
        'Email ini sudah terdaftar sebagai akun Pengawas aktif. Silakan langsung masuk melalui tab Masuk Pengawas Ujian.',
    });
  }

  if (allowEntry && allowEntry.isActive && allowEntry.role === 'Pengawas') {
    return res.status(409).json({
      success: false,
      code: 'activation_requires_google',
      message:
        'Email Pengawas ini sudah diizinkan pada Allowlist sekolah. Klik "Verifikasi Google & Aktifkan Sandi" untuk mengaktifkan kata sandi atau masuk langsung via Google.',
    });
  }

  const pendingPortalCount = registeredTeachers.filter(
    (t) => t.source === 'portal_daftar' && (t.status === 'Nonaktif' || !t.isActive)
  ).length;
  if (pendingPortalCount >= 50) {
    return res.status(429).json({
      success: false,
      message:
        'Antrean pendaftaran menunggu aktivasi penuh. Hubungi Admin Sekolah untuk memproses pendaftaran yang sudah masuk.',
    });
  }

  const newPendingPengawas: TeacherAccountRecord = {
    id: 'teacher-' + crypto.randomUUID(),
    name: cleanName,
    email: cleanEmail,
    passwordHash,
    subject: cleanSubject,
    school: cleanSchool,
    role: 'Pengawas',
    status: 'Nonaktif',
    isActive: false,
    tokenVersion: 1,
    lastPasswordChangedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    source: 'portal_daftar',
    passwordSet: true,
  };

  registeredTeachers.unshift(newPendingPengawas);
  persistTeachersNow();
  clearRateLimit(rateKey);

  return res.status(202).json({
    success: true,
    pendingApproval: true,
    teacher: sanitizeTeacher(newPendingPengawas),
    message:
      'Pendaftaran Pengawas berhasil dikirim! Akun Anda berstatus menunggu persetujuan — silakan hubungi Admin Sekolah / Admin Utama untuk mengaktifkan akun di menu Pengguna Guru & Pengawas.',
  });
});

app.post('/api/teachers/login', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const { email, password, portal } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPassword = String(password || '');
  const cleanPortal =
    portal === 'guru' || portal === 'pengawas' || portal === 'admin' ? portal : '';

  const authHeader = String(req.headers.authorization || '').trim();
  const headerIdToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const bodyIdToken = typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';
  const firebaseIdToken = headerIdToken || bodyIdToken;

  const rateKey = `teacher-login:${extractClientIp(req)}:${cleanEmail || 'unknown'}`;
  const rate = await checkAndConsumeRateLimit(rateKey, 8, 15 * 60 * 1000);
  if (!rate.allowed) {
    return sendRateLimitRejection(
      res,
      rate,
      `Terlalu banyak percobaan login. Silakan coba lagi dalam ${rate.retryAfterSec} detik.`
    );
  }

  // Unified Firebase Email/Password / Firebase ID Token verification path when Firebase ID token is presented
  if (firebaseIdToken && !isHs256Jwt(firebaseIdToken)) {
    const resolved = await resolveFirebaseBearerContext(firebaseIdToken);
    if (resolved.ok) {
      const ctx = resolved.context;
      if (cleanEmail && ctx.email.toLowerCase() !== cleanEmail) {
        return res.status(401).json({
          success: false,
          message: 'Email akun Firebase tidak sesuai dengan email yang dimasukkan.',
        });
      }
      const accountRole: TeacherRole =
        ctx.canonicalRole === 'Primary Admin' ? 'Admin Sekolah' : ctx.canonicalRole;
      if (cleanPortal) {
        const portalExpectedRole: TeacherRole =
          cleanPortal === 'admin'
            ? 'Admin Sekolah'
            : cleanPortal === 'pengawas'
              ? 'Pengawas'
              : 'Guru Mapel';
        if (accountRole !== portalExpectedRole) {
          const expectedTabLabel =
            accountRole === 'Admin Sekolah'
              ? 'Admin Sekolah / Admin Utama'
              : accountRole === 'Pengawas'
                ? 'Pengawas Ujian'
                : 'Guru Mapel';
          return res.status(403).json({
            success: false,
            code: 'portal_role_mismatch',
            message: `Akun ini terdaftar sebagai ${accountRole}. Silakan masuk melalui portal ${expectedTabLabel}.`,
          });
        }
      }

      const matchedTeacher = registeredTeachers.find(
        (t) => t.email.toLowerCase() === ctx.email.toLowerCase()
      );
      if (matchedTeacher && matchedTeacher.role !== accountRole) {
        matchedTeacher.role = accountRole;
        persistTeachersNow();
      }

      try {
        const cookieOptions = getTeacherCookieOptions(req);
        const jti = crypto.randomUUID();
        const subjectId = matchedTeacher?.id || ctx.subjectId;
        const tokenVersion = matchedTeacher?.tokenVersion ?? ctx.tokenVersion ?? 1;
        const displayName = matchedTeacher?.name || ctx.displayName || ctx.email;

        const token = await new SignJWT({
          sub: subjectId,
          email: ctx.email,
          name: displayName,
          role: accountRole,
          tokenVersion,
          authKind: 'firebase_password',
        })
          .setProtectedHeader({ alg: 'HS256' })
          .setIssuer(JWT_ISSUER)
          .setAudience(JWT_AUDIENCE)
          .setJti(jti)
          .setIssuedAt()
          .setExpirationTime('8h')
          .sign(getTeacherJwtSecret());

        clearRateLimit(rateKey);
        res.cookie(TEACHER_SESSION_COOKIE_NAME, token, cookieOptions);

        return res.json({
          success: true,
          authKind: 'firebase_password',
          sessionToken: token,
          teacher: matchedTeacher
            ? {
                ...sanitizeTeacher(matchedTeacher),
                canonicalRole: ctx.canonicalRole,
                isPrimaryAdmin: ctx.isPrimaryAdmin,
              }
            : {
                id: subjectId,
                name: displayName,
                email: ctx.email,
                role: accountRole,
                canonicalRole: ctx.canonicalRole,
                status: 'Aktif',
                isActive: true,
                isPrimaryAdmin: ctx.isPrimaryAdmin,
                createdAt: new Date().toISOString(),
              },
        });
      } catch (err: any) {
        if (err instanceof InsecureCookieTransportError) {
          return res.status(err.statusCode).json({
            success: false,
            message: err.message,
          });
        }
        return res.status(500).json({
          success: false,
          message: 'Gagal menerbitkan sesi autentikasi staf Firebase.',
        });
      }
    } else if (!cleanPassword) {
      return res.status(resolved.status).json({
        success: false,
        message: resolved.message,
      });
    }
  }

  const found = registeredTeachers.find((t) => t.email.toLowerCase() === cleanEmail);
  // Anti-enumerasi email: verifikasi hash selalu dijalankan dan respons gagal login selalu seragam
  const passwordOk = verifyPassword(
    cleanPassword,
    found ? found.passwordHash : DUMMY_LOGIN_PASSWORD_HASH
  );

  if (!found || !passwordOk) {
    appendSecurityAuditLog({
      event: 'teacher_login',
      outcome: 'failure',
      actorEmail: cleanEmail || 'unknown',
      ip: extractClientIp(req),
      statusCode: 401,
      reason: 'Invalid email or password',
    });
    return res.status(401).json({
      success: false,
      message: 'Email atau kata sandi tidak sesuai.',
    });
  }

  if (found.status === 'Nonaktif' || !found.isActive) {
    appendSecurityAuditLog({
      event: 'teacher_login',
      outcome: 'blocked',
      actorEmail: found.email,
      actorRole: found.role,
      ip: extractClientIp(req),
      statusCode: 403,
      reason: 'Account inactive',
    });
    return res.status(403).json({
      success: false,
      code:
        found.role === 'Pengawas' && found.source === 'portal_daftar'
          ? 'pending_approval'
          : 'account_inactive',
      message:
        found.role === 'Pengawas' && found.source === 'portal_daftar'
          ? 'Pendaftaran Pengawas Anda masih menunggu aktivasi oleh Admin Sekolah / Admin Utama di menu Pengguna Guru & Pengawas.'
          : 'Akun ini sedang dinonaktifkan oleh Administrator.',
    });
  }

  const primaryAdmin = isPrimaryAdminEmail(found.email);
  const allowEntry = findAllowlistEntryByEmail(found.email);
  if (!primaryAdmin) {
    if (allowEntry && !allowEntry.isActive) {
      return res.status(403).json({
        success: false,
        message: 'Akses akun dinonaktifkan pada daftar izin (allowlist).',
      });
    }
    if (persistedAllowlistState.allowlistEnabled && !allowEntry) {
      return res.status(403).json({
        success: false,
        message: 'Email Anda belum terdaftar pada daftar izin aktif (allowlist) Administrator Utama.',
      });
    }
  }

  try {
    const normalizedRole = normalizeLegacyOrValidRole(allowEntry?.role ?? found.role, found.email);
    if (found.role !== normalizedRole) {
      found.role = normalizedRole;
      persistTeachersNow();
    }

    if (cleanPortal) {
      const portalExpectedRole: TeacherRole =
        cleanPortal === 'admin'
          ? 'Admin Sekolah'
          : cleanPortal === 'pengawas'
            ? 'Pengawas'
            : 'Guru Mapel';
      if (found.role !== portalExpectedRole) {
        const expectedTabLabel =
          found.role === 'Admin Sekolah'
            ? 'Admin Sekolah / Admin Utama'
            : found.role === 'Pengawas'
              ? 'Pengawas Ujian'
              : 'Guru Mapel';
        return res.status(403).json({
          success: false,
          code: 'portal_role_mismatch',
          message: `Akun ini terdaftar sebagai ${found.role}. Silakan masuk melalui portal ${expectedTabLabel}.`,
        });
      }
    }

    const cookieOptions = getTeacherCookieOptions(req);
    const jti = crypto.randomUUID();
    const tokenVersion = found.tokenVersion ?? 1;

    const token = await new SignJWT({
      sub: found.id,
      email: found.email,
      name: found.name,
      role: found.role,
      tokenVersion,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setJti(jti)
      .setIssuedAt()
      .setExpirationTime('8h')
      .sign(getTeacherJwtSecret());

    clearRateLimit(rateKey);
    res.cookie(TEACHER_SESSION_COOKIE_NAME, token, cookieOptions);
    appendSecurityAuditLog({
      event: 'teacher_login',
      outcome: 'success',
      actorEmail: found.email,
      actorRole: primaryAdmin ? 'Primary Admin' : found.role,
      actorId: found.id,
      ip: extractClientIp(req),
      statusCode: 200,
    });

    return res.json({
      success: true,
      sessionToken: token,
      teacher: {
        ...sanitizeTeacher(found),
        isPrimaryAdmin: primaryAdmin,
      },
    });
  } catch (err: any) {
    if (err instanceof InsecureCookieTransportError) {
      return res.status(err.statusCode).json({
        success: false,
        message: err.message,
      });
    }
    const safeJwtErr = redactBootstrapSecrets(
      redactGeminiSecrets(String(err?.message || 'JWT signing error'), getServerGeminiApiKey())
    );
    console.error('Failed to sign teacher session JWT:', safeJwtErr);
    return res.status(500).json({
      success: false,
      message: 'Gagal menerbitkan sesi autentikasi guru. Periksa konfigurasi JWT_SECRET pada server.',
    });
  }
});

app.post('/api/teachers/google-login', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const rateKey = `teacher-google-login:${extractClientIp(req)}`;
  const rate = await checkAndConsumeRateLimit(rateKey, 20, 15 * 60 * 1000);
  if (!rate.allowed) {
    return sendRateLimitRejection(
      res,
      rate,
      `Terlalu banyak percobaan login Google. Silakan coba lagi dalam ${rate.retryAfterSec} detik.`
    );
  }

  const authHeader = String(req.headers.authorization || '').trim();
  const headerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const bodyToken =
    typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';
  const idToken = headerToken || bodyToken;

  if (!idToken) {
    return res.status(401).json({
      success: false,
      message: 'Token autentikasi Google tidak ditemukan. Silakan masuk ulang dengan Google.',
    });
  }

  const resolved = await resolveFirebaseBearerContext(idToken);
  if (!resolved.ok) {
    return res.status(resolved.status).json({
      success: false,
      message: resolved.message,
    });
  }

  const ctx = resolved.context;
  const accountRole: TeacherRole =
    ctx.canonicalRole === 'Primary Admin' ? 'Admin Sekolah' : ctx.canonicalRole;

  const portal = req.body?.portal;
  const cleanPortal =
    portal === 'guru' || portal === 'pengawas' || portal === 'admin' ? portal : '';
  if (cleanPortal) {
    const portalExpectedRole: TeacherRole =
      cleanPortal === 'admin'
        ? 'Admin Sekolah'
        : cleanPortal === 'pengawas'
          ? 'Pengawas'
          : 'Guru Mapel';
    if (accountRole !== portalExpectedRole) {
      const expectedTabLabel =
        accountRole === 'Admin Sekolah'
          ? 'Admin Sekolah / Admin Utama'
          : accountRole === 'Pengawas'
            ? 'Pengawas Ujian'
            : 'Guru Mapel';
      return res.status(403).json({
        success: false,
        code: 'portal_role_mismatch',
        message: `Akun ini terdaftar sebagai ${accountRole}. Silakan masuk melalui portal ${expectedTabLabel}.`,
      });
    }
  }

  const found = registeredTeachers.find(
    (t) => t.email.toLowerCase() === ctx.email.toLowerCase()
  );
  if (found && found.role !== accountRole) {
    found.role = accountRole;
    persistTeachersNow();
  }

  try {
    const cookieOptions = getTeacherCookieOptions(req);
    const jti = crypto.randomUUID();
    const subjectId = found?.id || ctx.subjectId;
    const tokenVersion = found?.tokenVersion ?? ctx.tokenVersion ?? 1;
    const displayName = found?.name || ctx.displayName || ctx.email;

    const token = await new SignJWT({
      sub: subjectId,
      email: ctx.email,
      name: displayName,
      role: accountRole,
      tokenVersion,
      authKind: 'google',
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setJti(jti)
      .setIssuedAt()
      .setExpirationTime('8h')
      .sign(getTeacherJwtSecret());

    clearRateLimit(rateKey);
    res.cookie(TEACHER_SESSION_COOKIE_NAME, token, cookieOptions);
    appendSecurityAuditLog({
      event: 'teacher_google_login',
      outcome: 'success',
      actorEmail: ctx.email,
      actorRole: ctx.canonicalRole,
      actorId: subjectId,
      ip: extractClientIp(req),
      statusCode: 200,
    });

    return res.json({
      success: true,
      sessionToken: token,
      teacher: found
        ? {
            ...sanitizeTeacher(found),
            canonicalRole: ctx.canonicalRole,
            isPrimaryAdmin: ctx.isPrimaryAdmin,
          }
        : {
            id: subjectId,
            name: displayName,
            email: ctx.email,
            role: accountRole,
            canonicalRole: ctx.canonicalRole,
            status: 'Aktif',
            isActive: true,
            isPrimaryAdmin: ctx.isPrimaryAdmin,
            createdAt: new Date().toISOString(),
          },
    });
  } catch (err: any) {
    if (err instanceof InsecureCookieTransportError) {
      return res.status(err.statusCode).json({
        success: false,
        message: err.message,
      });
    }
    const safeJwtErr = redactBootstrapSecrets(
      redactGeminiSecrets(String(err?.message || 'JWT signing error'), getServerGeminiApiKey())
    );
    console.error('Failed to sign Google teacher session JWT:', safeJwtErr);
    return res.status(500).json({
      success: false,
      message: 'Gagal menerbitkan sesi autentikasi Google pada server.',
    });
  }
});

app.post('/api/teachers/logout', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const authHeader = String(req.headers.authorization || '').trim();
    const bearerToken =
      authHeader.toLowerCase().startsWith('bearer ') && isHs256Jwt(authHeader.slice(7).trim())
        ? authHeader.slice(7).trim()
        : '';
    const rawToken = getCookieValue(req, TEACHER_SESSION_COOKIE_NAME) || bearerToken;
    if (rawToken) {
      for (const key of getTeacherJwtVerificationSecrets()) {
        try {
          const { payload } = await jwtVerify(rawToken, key, { algorithms: ['HS256'] });
          if (typeof payload.jti === 'string' && payload.jti) {
            revokeTokenId(payload.jti, typeof payload.exp === 'number' ? payload.exp : undefined);
          }
          break;
        } catch {
          // coba key rotasi berikutnya
        }
      }
    }
    res.clearCookie(TEACHER_SESSION_COOKIE_NAME, getTeacherClearCookieOptions(req));
    appendSecurityAuditLog({
      event: 'teacher_logout',
      outcome: 'success',
      ip: extractClientIp(req),
      statusCode: 200,
    });
    return res.json({ success: true });
  } catch (err: any) {
    if (err instanceof InsecureCookieTransportError) {
      return res.status(err.statusCode).json({
        success: false,
        message: err.message,
      });
    }
    return res.status(500).json({ success: false, message: 'Gagal membersihkan sesi.' });
  }
});

app.post('/api/teachers/change-password', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const clientIp = extractClientIp(req);
  const rateKey = `teacher-change-pwd:${clientIp}:${req.authContext?.email || 'unknown'}`;
  const rate = await checkAndConsumeRateLimit(rateKey, 10, 15 * 60 * 1000);
  if (!rate.allowed) {
    return sendRateLimitRejection(
      res,
      rate,
      `Terlalu banyak percobaan ganti kata sandi. Silakan coba lagi dalam ${rate.retryAfterSec} detik.`
    );
  }

  const { currentPassword, newPassword } = req.body || {};
  const currentPwd = String(currentPassword ?? '');
  const nextPwd = typeof newPassword === 'string' ? newPassword : '';

  const target = registeredTeachers.find(
    (t) =>
      t.id === req.authContext?.subjectId ||
      t.email.toLowerCase() === req.authContext?.email.toLowerCase()
  );
  if (!target) {
    return res.status(404).json({ success: false, message: 'Akun guru tidak ditemukan.' });
  }
  if (!currentPwd || !verifyPassword(currentPwd, target.passwordHash)) {
    return res.status(401).json({ success: false, message: 'Kata sandi lama tidak sesuai.' });
  }
  if (!nextPwd.trim() || nextPwd.length < MIN_TEACHER_PASSWORD_LENGTH) {
    return res.status(400).json({
      success: false,
      message: `Kata sandi baru minimal ${MIN_TEACHER_PASSWORD_LENGTH} karakter.`,
    });
  }

  try {
    target.passwordHash = hashPassword(nextPwd, MIN_TEACHER_PASSWORD_LENGTH);
    target.passwordSet = true;
  } catch (err: any) {
    const statusCode = err instanceof PasswordValidationError || err?.status === 400 ? 400 : 500;
    return res.status(statusCode).json({
      success: false,
      message: err?.message || 'Kata sandi baru tidak valid.',
    });
  }

  target.tokenVersion = (target.tokenVersion ?? 1) + 1;
  target.lastPasswordChangedAt = new Date().toISOString();
  if (req.authContext?.jti) {
    revokeTokenId(req.authContext.jti);
  }
  persistTeachersNow();

  // Terbitkan ulang cookie dengan tokenVersion terbaru agar perangkat aktif tetap login sementara sesi lama dicabut
  let refreshedSessionToken: string | undefined;
  if (req.authContext?.authMethod === 'teacher_session') {
    try {
      const cookieOptions = getTeacherCookieOptions(req);
      const nextToken = await new SignJWT({
        sub: target.id,
        email: target.email,
        name: target.name,
        role: target.role,
        tokenVersion: target.tokenVersion,
      })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuer(JWT_ISSUER)
        .setAudience(JWT_AUDIENCE)
        .setJti(crypto.randomUUID())
        .setIssuedAt()
        .setExpirationTime('8h')
        .sign(getTeacherJwtSecret());
      res.cookie(TEACHER_SESSION_COOKIE_NAME, nextToken, cookieOptions);
      refreshedSessionToken = nextToken;
    } catch {
      // Tetap kembalikan sukses perubahan sandi
    }
  }

  appendSecurityAuditLog({
    event: 'teacher_change_password',
    outcome: 'success',
    actorEmail: target.email,
    actorRole: target.role,
    actorId: target.id,
    ip: clientIp,
    statusCode: 200,
  });

  return res.json({
    success: true,
    message: 'Kata sandi berhasil diperbarui.',
    ...(refreshedSessionToken ? { sessionToken: refreshedSessionToken } : {}),
    teacher: sanitizeTeacher(target),
  });
});

function syncTeacherStatusRoleToAllowlist(
  teacher: TeacherAccountRecord,
  isPrimaryActor: boolean
): void {
  const emailLower = teacher.email.trim().toLowerCase();
  if (!emailLower || isPrimaryAdminEmail(emailLower)) return;
  const idx = persistedAllowlistState.accounts.findIndex(
    (a) => a.email.toLowerCase() === emailLower
  );
  if (idx === -1) return;
  const entry = persistedAllowlistState.accounts[idx];
  // Admin Sekolah sekunder tidak boleh mengubah status/peran akun Admin Sekolah di allowlist
  if (!isPrimaryActor && entry.role === 'Admin Sekolah') return;
  let changed = false;
  if (entry.isActive !== teacher.isActive) {
    entry.isActive = teacher.isActive;
    entry.tokenVersion = (entry.tokenVersion ?? 1) + 1;
    changed = true;
  }
  if (entry.role !== teacher.role && (isPrimaryActor || teacher.role !== 'Admin Sekolah')) {
    entry.role = teacher.role;
    entry.tokenVersion = (entry.tokenVersion ?? 1) + 1;
    changed = true;
  }
  if (entry.displayName !== teacher.name && teacher.name) {
    entry.displayName = teacher.name;
    changed = true;
  }
  if (changed) {
    entry.updatedAt = new Date().toISOString();
    persistedAllowlistState.updatedAt = entry.updatedAt;
    persistAllowlistNow();
  }
}

app.post(
  '/api/teachers/sync',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah'),
  (req: AuthenticatedRequest, res: Response) => {
    const list = Array.isArray(req.body?.teachers) ? req.body.teachers : [];
    const allowMetadataOnly = Boolean(req.body?.allowMetadataOnly || req.body?.hydrateFromCloud);
    let changed = false;
    let allowlistChanged = false;
    for (const item of list) {
      if (!item || !item.email || !item.name) continue;
      const rawPassword = typeof item.password === 'string' ? item.password : '';
      const hasValidPassword =
        Boolean(rawPassword.trim()) && rawPassword.length >= MIN_TEACHER_PASSWORD_LENGTH;
      if (!hasValidPassword && !allowMetadataOnly) continue;

      const emailLower = String(item.email).trim().toLowerCase();
      if (!emailLower.includes('@')) continue;
      if (
        (isPrimaryAdminEmail(emailLower) || isDesignatedBootstrapAdminEmail(emailLower)) &&
        !req.authContext?.isPrimaryAdmin
      ) {
        continue;
      }
      const exists = registeredTeachers.some((t) => t.email.toLowerCase() === emailLower);
      if (!exists) {
        const requestedRole: TeacherRole = isValidTeacherRole(item.role) ? item.role : 'Guru Mapel';
        if (requestedRole === 'Admin Sekolah' && !req.authContext?.isPrimaryAdmin) {
          continue;
        }
        const resolvedRole: TeacherRole = requestedRole;
        const passwordHash = hasValidPassword
          ? hashPassword(rawPassword, MIN_TEACHER_PASSWORD_LENGTH)
          : hashPassword(crypto.randomBytes(32).toString('hex'), MIN_TEACHER_PASSWORD_LENGTH);
        const resolvedIsActive = item.status === 'Nonaktif' || item.isActive === false ? false : true;
        registeredTeachers.push({
          id: String(item.id || 'teacher-' + crypto.randomUUID()),
          name: String(item.name).trim(),
          email: emailLower,
          passwordHash,
          subject: item.subject ? String(item.subject).trim() : '',
          school: item.school ? String(item.school).trim() : '',
          role: resolvedRole,
          status: resolvedIsActive ? 'Aktif' : 'Nonaktif',
          isActive: resolvedIsActive,
          tokenVersion: 1,
          lastPasswordChangedAt: new Date().toISOString(),
          createdAt: item.createdAt || new Date().toISOString(),
          source: item.source === 'portal_daftar' ? 'portal_daftar' : 'pengaturan',
          passwordSet: hasValidPassword,
        });
        if (ensureTeacherInAllowlist(registeredTeachers[registeredTeachers.length - 1])) {
          allowlistChanged = true;
        }
        changed = true;
      }
    }
    if (changed) persistTeachersNow();
    if (allowlistChanged) persistAllowlistNow();
    return res.json({ success: true, teachers: registeredTeachers.map(sanitizeTeacher) });
  }
);

const handleUpdateTeacherById = (req: AuthenticatedRequest, res: Response) => {
  const actor = req.authContext!;
  const bodyObj = req.body && typeof req.body === 'object' ? req.body : {};
  const cloudFallback =
    bodyObj.cloudFallback && typeof bodyObj.cloudFallback === 'object'
      ? (bodyObj.cloudFallback as Record<string, unknown>)
      : null;
  const lookupEmail = String(
    bodyObj.email ?? cloudFallback?.email ?? req.query?.email ?? ''
  )
    .trim()
    .toLowerCase();

  let target = registeredTeachers.find((t) => t.id === req.params.id);
  if (!target && lookupEmail && lookupEmail.includes('@')) {
    target = registeredTeachers.find((t) => t.email.toLowerCase() === lookupEmail);
  }

  let wasUpsertedFromCloud = false;
  if (!target) {
    const fallbackEmail = String(cloudFallback?.email ?? bodyObj.email ?? '')
      .trim()
      .toLowerCase();
    const fallbackName = String(cloudFallback?.name ?? bodyObj.name ?? '').trim();
    if (
      fallbackEmail &&
      fallbackEmail.includes('@') &&
      fallbackName
    ) {
      const requestedFallbackRole = cloudFallback?.role ?? bodyObj.role;
      const resolvedFallbackRole: TeacherRole = isValidTeacherRole(requestedFallbackRole)
        ? requestedFallbackRole
        : normalizeLegacyOrValidRole(requestedFallbackRole, fallbackEmail);
      if (
        !actor.isPrimaryAdmin &&
        (isPrimaryAdminEmail(fallbackEmail) ||
          isDesignatedBootstrapAdminEmail(fallbackEmail) ||
          resolvedFallbackRole === 'Admin Sekolah')
      ) {
        return res.status(403).json({
          success: false,
          message: 'Hanya Administrator Utama yang dapat mengubah akun Administrator.',
        });
      }
      const initialActive =
        cloudFallback?.status === 'Nonaktif' || cloudFallback?.isActive === false ? false : true;
      const newRecord: TeacherAccountRecord = {
        id: String(req.params.id || 'teacher-' + crypto.randomUUID()),
        name: fallbackName,
        email: fallbackEmail,
        passwordHash: hashPassword(crypto.randomBytes(32).toString('hex'), MIN_TEACHER_PASSWORD_LENGTH),
        subject: cloudFallback?.subject ? String(cloudFallback.subject).trim() : '',
        school: cloudFallback?.school ? String(cloudFallback.school).trim() : '',
        role: resolvedFallbackRole,
        status: initialActive ? 'Aktif' : 'Nonaktif',
        isActive: initialActive,
        tokenVersion: 1,
        lastPasswordChangedAt: new Date().toISOString(),
        createdAt:
          typeof cloudFallback?.createdAt === 'string' && cloudFallback.createdAt
            ? cloudFallback.createdAt
            : new Date().toISOString(),
        source: cloudFallback?.source === 'portal_daftar' ? 'portal_daftar' : 'pengaturan',
        passwordSet: false,
      };
      registeredTeachers.unshift(newRecord);
      target = newRecord;
      wasUpsertedFromCloud = true;
    }
  }

  if (!target) {
    return res.status(404).json({ success: false, message: 'Pengguna guru tidak ditemukan.' });
  }

  if (
    !actor.isPrimaryAdmin &&
    (isPrimaryAdminEmail(target.email) || target.role === 'Admin Sekolah')
  ) {
    return res.status(403).json({
      success: false,
      message: 'Hanya Administrator Utama yang dapat mengubah akun Administrator.',
    });
  }

  const { name, email, password, subject, school, role, status, isActive } = bodyObj;

  if (role !== undefined) {
    if (!isValidTeacherRole(role)) {
      return res.status(400).json({
        success: false,
        message: "Role tidak valid. Pilih 'Admin Sekolah', 'Guru Mapel', atau 'Pengawas'.",
      });
    }
    if (role === 'Admin Sekolah' && !actor.isPrimaryAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Hanya Administrator Utama yang dapat menetapkan peran Admin Sekolah.',
      });
    }
    if (isPrimaryAdminEmail(target.email) && role !== 'Admin Sekolah') {
      return res.status(403).json({
        success: false,
        message: 'Peran Administrator Utama tidak dapat diturunkan.',
      });
    }
  }

  if (email !== undefined) {
    const cleanEmail = String(email).trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      return res.status(400).json({ success: false, message: 'Format email guru tidak valid.' });
    }
    if (isPrimaryAdminEmail(target.email) && cleanEmail !== target.email.toLowerCase()) {
      return res.status(403).json({
        success: false,
        message: 'Email Administrator Utama hanya dapat diubah melalui Pengaturan Utama Firebase.',
      });
    }
    const duplicate = registeredTeachers.find((t) => t.id !== target.id && t.email.toLowerCase() === cleanEmail);
    if (duplicate) {
      return res.status(409).json({ success: false, message: `Email "${cleanEmail}" sudah dipakai akun lain.` });
    }
    target.email = cleanEmail;
  }

  if (name !== undefined) {
    const cleanName = String(name).trim();
    if (!cleanName) {
      return res.status(400).json({ success: false, message: 'Nama lengkap guru tidak boleh kosong.' });
    }
    target.name = cleanName;
  }

  let shouldBumpTokenVersion = false;

  if (password !== undefined && password !== null && password !== '') {
    if (typeof password !== 'string' || !password.trim()) {
      return res.status(400).json({ success: false, message: 'Kata sandi baru tidak boleh kosong atau hanya spasi.' });
    }
    if (password.length < MIN_TEACHER_PASSWORD_LENGTH) {
      return res.status(400).json({
        success: false,
        message: `Kata sandi baru minimal ${MIN_TEACHER_PASSWORD_LENGTH} karakter.`,
      });
    }
    try {
      target.passwordHash = hashPassword(password, MIN_TEACHER_PASSWORD_LENGTH);
      target.passwordSet = true;
      target.lastPasswordChangedAt = new Date().toISOString();
      shouldBumpTokenVersion = true;
    } catch (err: any) {
      const statusCode = err instanceof PasswordValidationError || err?.status === 400 ? 400 : 500;
      return res.status(statusCode).json({
        success: false,
        message: err?.message || 'Kata sandi baru tidak valid.',
      });
    }
  }

  if (subject !== undefined) target.subject = String(subject).trim();
  if (school !== undefined) target.school = String(school).trim();
  if (isValidTeacherRole(role) && role !== target.role) {
    target.role = role;
    shouldBumpTokenVersion = true;
  }

  const nextRequestedActive =
    status === 'Aktif'
      ? true
      : status === 'Nonaktif'
        ? false
        : typeof isActive === 'boolean'
          ? isActive
          : undefined;

  if (nextRequestedActive !== undefined) {
    if (isPrimaryAdminEmail(target.email) && !nextRequestedActive) {
      return res.status(403).json({
        success: false,
        message: 'Akun Administrator Utama tidak dapat dinonaktifkan.',
      });
    }
    if (target.isActive !== nextRequestedActive) {
      target.isActive = nextRequestedActive;
      target.status = nextRequestedActive ? 'Aktif' : 'Nonaktif';
      target.disabledAt = nextRequestedActive ? undefined : new Date().toISOString();
      shouldBumpTokenVersion = true;
    }
  }

  if (shouldBumpTokenVersion && !wasUpsertedFromCloud) {
    target.tokenVersion = (target.tokenVersion ?? 1) + 1;
  }

  if (ensureTeacherInAllowlist(target)) persistAllowlistNow();
  syncTeacherStatusRoleToAllowlist(target, Boolean(actor.isPrimaryAdmin));
  persistTeachersNow();
  appendSecurityAuditLog({
    event: 'teacher_update',
    outcome: 'success',
    actorEmail: actor.email,
    actorRole: actor.canonicalRole,
    actorId: actor.subjectId,
    target: target.email,
    ip: extractClientIp(req),
    statusCode: 200,
    details: { role: target.role, isActive: target.isActive, tokenVersionBumped: shouldBumpTokenVersion },
  });
  return res.json({
    success: true,
    teacher: sanitizeTeacher(target),
    teachers: registeredTeachers.map(sanitizeTeacher),
  });
};

app.patch('/api/teachers/:id', requireAuth, requireCanonicalRole('Primary Admin', 'Admin Sekolah'), handleUpdateTeacherById);
app.put('/api/teachers/:id', requireAuth, requireCanonicalRole('Primary Admin', 'Admin Sekolah'), handleUpdateTeacherById);

app.delete(
  '/api/teachers/:id',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah'),
  (req: AuthenticatedRequest, res: Response) => {
    const queryEmail = String(req.query?.email || '').trim().toLowerCase();
    let idx = registeredTeachers.findIndex((t) => t.id === req.params.id);
    if (idx === -1 && queryEmail && queryEmail.includes('@')) {
      idx = registeredTeachers.findIndex((t) => t.email.toLowerCase() === queryEmail);
    }
    if (idx === -1) {
      return res.status(404).json({ success: false, message: 'Pengguna guru tidak ditemukan.' });
    }
    const target = registeredTeachers[idx];
    if (isPrimaryAdminEmail(target.email)) {
      return res.status(403).json({
        success: false,
        message: 'Akun Administrator Utama tidak dapat dihapus.',
      });
    }
    if (!req.authContext?.isPrimaryAdmin && target.role === 'Admin Sekolah') {
      return res.status(403).json({
        success: false,
        message: 'Hanya Administrator Utama yang dapat menghapus akun Admin Sekolah.',
      });
    }
    if (req.authContext?.subjectId && target.id === req.authContext.subjectId) {
      return res.status(400).json({ success: false, message: 'Akun Admin yang sedang login tidak dapat dihapus.' });
    }
    registeredTeachers.splice(idx, 1);
    persistTeachersNow();
    appendSecurityAuditLog({
      event: 'teacher_delete',
      outcome: 'success',
      actorEmail: req.authContext?.email,
      actorRole: req.authContext?.canonicalRole,
      actorId: req.authContext?.subjectId,
      target: target.email,
      ip: extractClientIp(req),
      statusCode: 200,
    });
    return res.json({ success: true, teachers: registeredTeachers.map(sanitizeTeacher) });
  }
);

// ==========================================================
// Exam Participants Store & API (/api/participants)
// ==========================================================
export interface ExamParticipantItem {
  id: string;
  name: string;
  nisn: string;
  absen?: string;
  kelas: string;
  ruang?: string;
  sesi?: string;
  roomNumber?: string;
  email?: string;
  gender?: 'L' | 'P' | '';
  status: 'Aktif' | 'Nonaktif';
  createdAt: string;
  source?: 'manual' | 'excel';
  accessCode: string;
}

function generateParticipantAccessCode(): string {
  return String(crypto.randomInt(1000000, 10000000));
}

function normalizeParticipantAccessCode(raw: unknown): string {
  const digits = String(raw || '').replace(/\D/g, '');
  return /^\d{7}$/.test(digits) ? digits : '';
}

function resolveParticipantsFilePath(): string {
  return resolveStateFilePath('.soalpintar-participants.json');
}

function loadPersistedParticipants(): ExamParticipantItem[] {
  const participantsFile = resolveParticipantsFilePath();
  try {
    if (fs.existsSync(participantsFile)) {
      const raw = fs.readFileSync(participantsFile, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.participants)) {
        return parsed.participants
          .filter((p: any) => p && typeof p === 'object' && p.name)
          .map((p: any, idx: number) => ({
            id: String(p.id || `std-${Date.now()}-${idx}`),
            name: String(p.name).trim(),
            nisn: String(p.nisn || '-').trim() || '-',
            absen: p.absen ? String(p.absen).trim() : '',
            kelas: String(p.kelas || '-').trim() || '-',
            ruang: p.ruang ? String(p.ruang).trim() : p.roomNumber ? String(p.roomNumber).trim() : '',
            sesi: p.sesi ? String(p.sesi).trim() : '',
            roomNumber: p.roomNumber ? String(p.roomNumber).trim() : p.ruang ? String(p.ruang).trim() : '',
            email: p.email ? String(p.email).trim() : '',
            gender: p.gender === 'L' || p.gender === 'P' ? p.gender : '',
            status: p.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
            createdAt: String(p.createdAt || new Date().toISOString()),
            source: p.source === 'excel' ? 'excel' : 'manual',
            accessCode: normalizeParticipantAccessCode(p.accessCode) || generateParticipantAccessCode(),
          }));
      }
    }
  } catch (err) {
    console.warn('Could not read persisted participants state:', err);
  }
  return [];
}

let examParticipants: ExamParticipantItem[] = loadPersistedParticipants();

function persistParticipantsNow() {
  try {
    const participantsFile = resolveParticipantsFilePath();
    const dir = path.dirname(participantsFile);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    writeFileAtomically(
      participantsFile,
      JSON.stringify({ participants: examParticipants, updatedAt: new Date().toISOString() }, null, 2)
    );
  } catch (err) {
    console.warn('Could not write persisted participants state:', err);
  }
}

// Admin Utama Open Exam Policy endpoints
app.get(
  '/api/admin/open-exam-policy',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel', 'Pengawas'),
  (req: AuthenticatedRequest, res: Response) => {
    return res.json({
      success: true,
      policy: publicOpenExamPolicyView(persistedOpenExamPolicy),
      isPrimaryAdmin: Boolean(req.authContext?.isPrimaryAdmin),
    });
  }
);

const handleUpsertOpenExamPolicy = async (req: AuthenticatedRequest, res: Response) => {
  const clientIp = extractClientIp(req);
  const rateKey = `open-exam-policy:${clientIp}:${req.authContext?.email || 'unknown'}`;
  const rate = await checkAndConsumeRateLimit(rateKey, 15, 15 * 60 * 1000);
  if (!rate.allowed) {
    return sendRateLimitRejection(
      res,
      rate,
      `Terlalu banyak perubahan kebijakan Mode Ujian Terbuka. Coba lagi dalam ${rate.retryAfterSec} detik.`
    );
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const nextEnabled =
    typeof body.openExamModeEnabled === 'boolean'
      ? body.openExamModeEnabled
      : persistedOpenExamPolicy.openExamModeEnabled;

  if (nextEnabled && body.requireOpenExamAccessCode === false) {
    return res.status(400).json({
      success: false,
      message: 'Mode Ujian Terbuka wajib menggunakan Kode Akses khusus 7 digit dan tidak dapat dinonaktifkan.',
    });
  }

  let nextCodeHash = persistedOpenExamPolicy.openExamAccessCodeHash;
  const suppliedNewCode =
    body.openExamAccessCode !== undefined && String(body.openExamAccessCode).trim() !== '';
  if (body.clearOpenExamAccessCode === true && !suppliedNewCode) {
    if (nextEnabled) {
      return res.status(400).json({
        success: false,
        message: 'Kode Akses Mode Ujian Terbuka tidak boleh dihapus selama Mode Ujian Terbuka aktif.',
      });
    }
    nextCodeHash = '';
  }
  if (suppliedNewCode) {
    const normalizedCode = normalizeParticipantAccessCode(body.openExamAccessCode);
    if (!normalizedCode) {
      return res.status(400).json({
        success: false,
        message: 'Kode Akses Mode Ujian Terbuka harus terdiri dari tepat 7 digit angka.',
      });
    }
    nextCodeHash = hashPassword(normalizedCode, 7);
  }

  if (nextEnabled && !nextCodeHash) {
    return res.status(400).json({
      success: false,
      message:
        'Untuk mengaktifkan Mode Ujian Terbuka, Admin Utama wajib menetapkan Kode Akses khusus 7 digit.',
    });
  }

  const nextAllowedTokens: string[] =
    body.allowedRoomTokens !== undefined
      ? Array.isArray(body.allowedRoomTokens)
        ? Array.from(
            new Set<string>(
              body.allowedRoomTokens
                .map((t: unknown) => String(t || '').trim().toUpperCase())
                .filter(Boolean)
            )
          )
        : String(body.allowedRoomTokens || '')
            .split(',')
            .map((t) => t.trim().toUpperCase())
            .filter(Boolean)
      : persistedOpenExamPolicy.allowedRoomTokens;

  if (nextEnabled && nextAllowedTokens.length === 0) {
    return res.status(400).json({
      success: false,
      message:
        'Daftar token ujian yang diizinkan wajib diisi untuk mengaktifkan Mode Ujian Terbuka.',
    });
  }

  const nextPolicy: PersistedOpenExamPolicy = {
    openExamModeEnabled: nextEnabled,
    requireOpenExamAccessCode: true,
    openExamAccessCodeHash: nextCodeHash,
    allowedRoomTokens: nextAllowedTokens,
    policyVersion: (persistedOpenExamPolicy.policyVersion || 1) + 1,
    updatedAt: new Date().toISOString(),
    updatedByEmail: req.authContext?.email || null,
  };

  try {
    const updated = savePersistedOpenExamPolicy(nextPolicy);
    appendSecurityAuditLog({
      event: 'open_exam_policy_update',
      outcome: 'success',
      actorEmail: req.authContext?.email,
      actorRole: req.authContext?.canonicalRole,
      actorId: req.authContext?.subjectId,
      ip: clientIp,
      statusCode: 200,
      details: { openExamModeEnabled: updated.openExamModeEnabled, policyVersion: updated.policyVersion },
    });
    return res.json({
      success: true,
      policy: publicOpenExamPolicyView(updated),
    });
  } catch (err) {
    const safePolicyErr = redactBootstrapSecrets(
      redactGeminiSecrets(
        String((err as { message?: unknown })?.message || 'Persist error'),
        getServerGeminiApiKey()
      )
    );
    console.error('Failed to persist open exam policy:', safePolicyErr);
    return res.status(500).json({
      success: false,
      message:
        'Gagal menyimpan kebijakan Mode Ujian Terbuka ke penyimpanan permanen server. Perubahan dibatalkan.',
    });
  }
};

app.put('/api/admin/open-exam-policy', requireAuth, requirePrimaryAdmin, handleUpsertOpenExamPolicy);
app.post('/api/admin/open-exam-policy', requireAuth, requirePrimaryAdmin, handleUpsertOpenExamPolicy);

// Public Student Portal metadata endpoint: returns ONLY non-PII class list & registry flags (never dumps NISN, names, or rooms)
app.get('/api/portal/participants', (_req: Request, res: Response) => {
  const active = examParticipants.filter((p) => p.status !== 'Nonaktif');
  const classSet = new Set<string>();
  for (const p of active) {
    const k = String(p.kelas || '').trim();
    if (k && k !== '-') classSet.add(k);
  }
  const classes = Array.from(classSet).sort((a, b) => a.localeCompare(b, 'id'));
  return res.json({
    success: true,
    hasRegistry: examParticipants.length > 0,
    participantRegistryRequired: !persistedOpenExamPolicy.openExamModeEnabled,
    openExamModeEnabled: persistedOpenExamPolicy.openExamModeEnabled,
    requiresAccessCode: doesRoomRequireAccessCode(),
    totalActive: active.length,
    classes,
    participants: [],
  });
});

app.post('/api/portal/participants/verify-access', async (req: Request, res: Response) => {
  const body = req.body || {};
  const cleanNisn = String(body.nisn || '').trim().toLowerCase();
  const cleanName = String(body.name || body.studentName || '').trim().toLowerCase();
  const cleanToken = String(body.token || '').trim().toUpperCase();
  const cleanDeviceId = String(body.deviceId || '').trim().toLowerCase();
  const enteredCode = normalizeParticipantAccessCode(body.accessCode);

  const rateKey = `verify-access:${extractClientIp(req)}`;
  const rate = await checkStudentAuthRateLimits({
    ipKey: rateKey,
    ipMax: 12,
    nisn: cleanNisn,
    token: cleanToken,
    deviceId: cleanDeviceId,
    windowMs: 5 * 60 * 1000,
  });
  if (!rate.allowed) {
    return sendRateLimitRejection(
      res,
      rate,
      `Terlalu banyak percobaan kode akses. Coba lagi dalam ${rate.retryAfterSec} detik.`,
      { verified: false }
    );
  }

  if (!cleanToken) {
    return res.status(400).json({
      success: false,
      verified: false,
      message: 'Kode token ujian wajib diisi sebelum verifikasi peserta.',
    });
  }

  const room = rooms[cleanToken];
  if (!room) {
    return res.status(404).json({
      success: false,
      verified: false,
      message: `Kode token ujian "${cleanToken}" tidak ditemukan atau belum aktif.`,
    });
  }
  if (room.status === 'finished') {
    return res.status(410).json({
      success: false,
      verified: false,
      finished: true,
      message: 'Sesi ujian ini telah berakhir dan ditutup secara permanen oleh penyelenggara.',
    });
  }
  if (room.isActive === false) {
    return res.status(403).json({
      success: false,
      verified: false,
      paused: true,
      message: 'Token ujian sedang dijeda sementara oleh pengawas.',
    });
  }
  if (isRoomExpired(room)) {
    return res.status(403).json({
      success: false,
      verified: false,
      expired: true,
      message: 'Masa berlaku token ujian telah berakhir.',
    });
  }

  if (!cleanName || !cleanNisn || cleanNisn === '-' || cleanNisn.length < 3) {
    return res.status(400).json({
      success: false,
      verified: false,
      message: 'Nama lengkap dan NISN peserta yang valid wajib diisi.',
    });
  }

  const matchedByNisn =
    examParticipants.length > 0
      ? examParticipants.find((p) => p.nisn.trim().toLowerCase() === cleanNisn)
      : undefined;

  if (matchedByNisn) {
    if (matchedByNisn.name.trim().toLowerCase() !== cleanName) {
      return res.status(403).json({
        success: false,
        verified: false,
        message: 'Nama peserta tidak sesuai dengan NISN yang terdaftar.',
      });
    }

    if (matchedByNisn.status === 'Nonaktif') {
      return res.status(403).json({
        success: false,
        verified: false,
        message: `Akun peserta "${matchedByNisn.name}" sedang dinonaktifkan oleh pengawas.`,
      });
    }

    if (!enteredCode) {
      return res.status(400).json({
        success: false,
        verified: false,
        message: 'Harap masukkan 7 angka kode akses ujian dengan lengkap.',
      });
    }

    const expectedCode =
      normalizeParticipantAccessCode(matchedByNisn.accessCode) || matchedByNisn.accessCode;
    if (!isTimingSafeEqualText(enteredCode, expectedCode)) {
      return res.status(403).json({
        success: false,
        verified: false,
        message: 'Kode akses 7 angka salah atau tidak sesuai dengan data Peserta Ujian.',
      });
    }

    await clearStudentAuthRateLimits({
      ipKey: rateKey,
      nisn: matchedByNisn.nisn,
      token: cleanToken,
      deviceId: cleanDeviceId,
    });
    const studentSessionToken = await signStudentExamSessionToken({
      token: cleanToken,
      nisn: matchedByNisn.nisn,
      studentName: matchedByNisn.name,
      kelas: matchedByNisn.kelas,
      deviceId: cleanDeviceId,
      openExamMode: false,
    });
    try {
      res.cookie(STUDENT_SESSION_COOKIE_NAME, studentSessionToken, getStudentCookieOptions(req));
    } catch (err: any) {
      if (err instanceof InsecureCookieTransportError) {
        return res.status(err.statusCode).json({
          success: false,
          verified: false,
          message: err.message,
        });
      }
      throw err;
    }

    return res.json({
      success: true,
      verified: true,
      openExamMode: false,
      participantId: matchedByNisn.id,
      participantName: matchedByNisn.name,
      participantKelas: matchedByNisn.kelas,
      studentSessionToken,
    });
  }

  if (!persistedOpenExamPolicy.openExamModeEnabled) {
    if (examParticipants.length === 0) {
      return res.status(403).json({
        success: false,
        verified: false,
        code: 'participant_registry_empty',
        message:
          'Daftar peserta ujian belum tersedia. Hubungi Admin atau Pengawas sekolah untuk mengunggah daftar peserta.',
      });
    }
    return res.status(403).json({
      success: false,
      verified: false,
      message: 'Data peserta dengan NISN tersebut tidak ditemukan di daftar Peserta Ujian.',
    });
  }

  if (
    persistedOpenExamPolicy.allowedRoomTokens.length === 0 ||
    !persistedOpenExamPolicy.allowedRoomTokens.includes(cleanToken)
  ) {
    return res.status(403).json({
      success: false,
      verified: false,
      message: `Token ujian "${cleanToken}" tidak termasuk dalam daftar token Mode Ujian Terbuka yang diizinkan Admin Utama.`,
    });
  }

  if (!persistedOpenExamPolicy.openExamAccessCodeHash) {
    return res.status(403).json({
      success: false,
      verified: false,
      message: 'Kode akses Mode Ujian Terbuka belum dikonfigurasi oleh Admin Utama.',
    });
  }
  if (!enteredCode) {
    return res.status(400).json({
      success: false,
      verified: false,
      message: 'Harap masukkan 7 angka kode akses Mode Ujian Terbuka.',
    });
  }
  if (!verifyPassword(enteredCode, persistedOpenExamPolicy.openExamAccessCodeHash)) {
    return res.status(403).json({
      success: false,
      verified: false,
      message: 'Kode akses Mode Ujian Terbuka salah atau tidak sesuai.',
    });
  }

  await clearStudentAuthRateLimits({
    ipKey: rateKey,
    nisn: cleanNisn,
    token: cleanToken,
    deviceId: cleanDeviceId,
  });
  const resolvedOpenName = String(body.name || body.studentName || 'Peserta Ujian Terbuka').trim();
  const resolvedOpenKelas = String(body.kelas || '-').trim() || '-';
  const studentSessionToken = await signStudentExamSessionToken({
    token: cleanToken,
    nisn: cleanNisn,
    studentName: resolvedOpenName,
    kelas: resolvedOpenKelas,
    deviceId: cleanDeviceId,
    openExamMode: true,
    openPolicyVersion: persistedOpenExamPolicy.policyVersion,
  });
  try {
    res.cookie(STUDENT_SESSION_COOKIE_NAME, studentSessionToken, getStudentCookieOptions(req));
  } catch (err: any) {
    if (err instanceof InsecureCookieTransportError) {
      return res.status(err.statusCode).json({
        success: false,
        verified: false,
        message: err.message,
      });
    }
    throw err;
  }

  return res.json({
    success: true,
    verified: true,
    openExamMode: true,
    participantName: resolvedOpenName,
    studentSessionToken,
  });
});

app.get('/api/portal/participants/lookup', async (req: Request, res: Response) => {
  const rateKey = `portal-lookup:${extractClientIp(req)}`;
  const rate = await checkAndConsumeRateLimit(rateKey, 15, 5 * 60 * 1000);
  if (!rate.allowed) {
    return sendRateLimitRejection(
      res,
      rate,
      `Terlalu banyak percobaan pencarian. Coba lagi dalam ${rate.retryAfterSec} detik.`,
      { found: false, participant: null }
    );
  }

  const nisn = String(req.query.nisn || '').trim().toLowerCase();
  const nameQuery = String(req.query.name || '').trim().toLowerCase();
  if (!nisn || nisn === '-' || nisn.length < 3 || !nameQuery || nameQuery.length < 2) {
    return res.json({ success: true, found: false, participant: null });
  }

  const found = examParticipants.find(
    (p) =>
      p.nisn.trim().toLowerCase() === nisn &&
      p.name.trim().toLowerCase() === nameQuery
  );

  return res.json({
    success: true,
    found: Boolean(found),
    participant: found
      ? {
          status: found.status,
          kelas: found.kelas,
        }
      : null,
  });
});

app.get('/api/participants', requireAuth, requireRole('Admin Sekolah', 'Guru Mapel', 'Pengawas'), (_req: Request, res: Response) => {
  return res.json({ success: true, participants: examParticipants });
});

app.get('/api/participants/lookup', requireAuth, requireRole('Admin Sekolah', 'Guru Mapel', 'Pengawas'), (req: Request, res: Response) => {
  const nisn = String(req.query.nisn || '').trim().toLowerCase();
  const nameQuery = String(req.query.name || '').trim().toLowerCase();
  if (!nisn && !nameQuery) {
    return res.json({ success: true, found: false, participant: null });
  }
  const found =
    (nisn && nisn !== '-'
      ? examParticipants.find((p) => p.nisn.trim().toLowerCase() === nisn)
      : undefined) ||
    (nameQuery
      ? examParticipants.find((p) => p.name.trim().toLowerCase() === nameQuery)
      : undefined);
  return res.json({ success: true, found: Boolean(found), participant: found || null });
});

app.post('/api/participants', requireAuth, requireRole('Admin Sekolah', 'Guru Mapel'), (req: Request, res: Response) => {
  const { name, nisn, absen, kelas, ruang, sesi, roomNumber, email, gender, status, source, accessCode } = req.body || {};
  const cleanName = String(name || '').trim();
  const cleanNisn = String(nisn || '').trim();
  const cleanKelas = String(kelas || '').trim() || '-';

  if (!cleanName || !cleanNisn) {
    return res.status(400).json({ success: false, message: 'Nama lengkap dan NISN / Nomor Peserta wajib diisi.' });
  }

  const rawAccessStr = accessCode !== undefined && accessCode !== null ? String(accessCode).trim() : '';
  let resolvedAccessCode = '';
  if (rawAccessStr) {
    const normalized = normalizeParticipantAccessCode(rawAccessStr);
    if (!normalized) {
      return res.status(400).json({
        success: false,
        message: 'Kode akses peserta harus terdiri dari tepat 7 digit angka.',
      });
    }
    resolvedAccessCode = normalized;
  } else {
    resolvedAccessCode = generateParticipantAccessCode();
  }

  if (cleanNisn !== '-') {
    const duplicate = examParticipants.find((p) => p.nisn.trim().toLowerCase() === cleanNisn.toLowerCase());
    if (duplicate) {
      return res.status(409).json({
        success: false,
        message: `NISN / Nomor Peserta "${cleanNisn}" sudah terdaftar atas nama ${duplicate.name}.`,
      });
    }
  }

  const cleanRuang = String(ruang || '').trim();
  const cleanSesi = String(sesi || '').trim();
  const explicitRoom = String(roomNumber || '').trim();
  const resolvedRoom = explicitRoom || [cleanRuang, cleanSesi].filter(Boolean).join(' / ');
  const resolvedRuang = cleanRuang || explicitRoom;

  const created: ExamParticipantItem = {
    id: `std-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    nisn: cleanNisn,
    absen: String(absen || '').trim(),
    kelas: cleanKelas,
    ruang: resolvedRuang,
    sesi: cleanSesi,
    roomNumber: resolvedRoom,
    email: String(email || '').trim(),
    gender: gender === 'L' || gender === 'P' ? gender : '',
    status: status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
    createdAt: new Date().toISOString(),
    source: source === 'excel' ? 'excel' : 'manual',
    accessCode: resolvedAccessCode,
  };

  examParticipants.unshift(created);
  persistParticipantsNow();
  return res.json({ success: true, participant: created, participants: examParticipants });
});

function handleBulkParticipantsImport(req: Request, res: Response) {
  const incoming = Array.isArray(req.body?.participants) ? req.body.participants : [];
  const replaceAll = Boolean(req.body?.replaceAll ?? req.body?.replaceExisting);

  if (incoming.length === 0) {
    return res.status(400).json({ success: false, message: 'Tidak ada data peserta yang dikirim untuk diimpor.' });
  }

  const prevCodeById = new Map<string, string>();
  const prevCodeByNisn = new Map<string, string>();
  for (const prev of examParticipants) {
    const norm = normalizeParticipantAccessCode(prev.accessCode);
    if (!norm) continue;
    if (prev.id) prevCodeById.set(String(prev.id), norm);
    const nisnKey = String(prev.nisn || '').trim().toLowerCase();
    if (nisnKey && nisnKey !== '-') prevCodeByNisn.set(nisnKey, norm);
  }

  if (replaceAll) {
    examParticipants = [];
  }

  let added = 0;
  let updated = 0;
  let skipped = 0;
  const nowIso = new Date().toISOString();

  for (let i = 0; i < incoming.length; i++) {
    const raw = incoming[i];
    if (!raw || typeof raw !== 'object') {
      skipped += 1;
      continue;
    }
    const cleanName = String(raw.name || '').trim();
    const cleanNisn = String(raw.nisn || '-').trim() || '-';
    if (!cleanName) {
      skipped += 1;
      continue;
    }

    const cleanKelas = String(raw.kelas || '').trim() || '-';
    const cleanAbsen = String(raw.absen || '').trim();
    const cleanRoomNumber = String(raw.roomNumber || raw.ruang || '').trim();
    const cleanRuang = String(raw.ruang || cleanRoomNumber).trim();
    const cleanSesi = String(raw.sesi || '').trim();
    const cleanEmail = String(raw.email || '').trim();
    const cleanGender: 'L' | 'P' | '' = raw.gender === 'L' || raw.gender === 'P' ? raw.gender : '';
    const cleanStatus: 'Aktif' | 'Nonaktif' = raw.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif';
    const incomingId = String(raw.id || '').trim();
    const nisnKey = cleanNisn.toLowerCase();
    const preservedCode =
      normalizeParticipantAccessCode(raw.accessCode) ||
      (incomingId ? prevCodeById.get(incomingId) : undefined) ||
      (nisnKey !== '-' ? prevCodeByNisn.get(nisnKey) : undefined);

    const existing =
      cleanNisn !== '-'
        ? examParticipants.find((p) => p.nisn.trim().toLowerCase() === cleanNisn.toLowerCase())
        : undefined;
    if (existing) {
      existing.name = cleanName;
      existing.kelas = cleanKelas;
      if (cleanAbsen) existing.absen = cleanAbsen;
      if (cleanRuang) existing.ruang = cleanRuang;
      if (cleanRoomNumber) existing.roomNumber = cleanRoomNumber;
      if (cleanSesi) existing.sesi = cleanSesi;
      if (cleanEmail) existing.email = cleanEmail;
      if (cleanGender) existing.gender = cleanGender;
      existing.status = cleanStatus;
      existing.source = raw.source === 'manual' ? 'manual' : 'excel';
      existing.accessCode =
        preservedCode ||
        normalizeParticipantAccessCode(existing.accessCode) ||
        generateParticipantAccessCode();
      updated += 1;
    } else {
      examParticipants.push({
        id: String(raw.id || `std-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 5)}`),
        name: cleanName,
        nisn: cleanNisn,
        absen: cleanAbsen,
        kelas: cleanKelas,
        ruang: cleanRuang,
        sesi: cleanSesi,
        roomNumber: cleanRoomNumber,
        email: cleanEmail,
        gender: cleanGender,
        status: cleanStatus,
        createdAt: String(raw.createdAt || nowIso),
        source: raw.source === 'manual' ? 'manual' : 'excel',
        accessCode: preservedCode || generateParticipantAccessCode(),
      });
      added += 1;
    }
  }

  persistParticipantsNow();
  return res.json({
    success: true,
    importedCount: added + updated,
    added,
    updated,
    skipped,
    participants: examParticipants,
  });
}

app.post('/api/participants/bulk', requireAuth, requireRole('Admin Sekolah', 'Guru Mapel'), handleBulkParticipantsImport);
app.post('/api/participants/import', requireAuth, requireRole('Admin Sekolah', 'Guru Mapel'), handleBulkParticipantsImport);

app.post('/api/participants/sync', requireAuth, requireRole('Admin Sekolah', 'Guru Mapel'), (req: Request, res: Response) => {
  const incoming = Array.isArray(req.body?.participants) ? req.body.participants : [];
  const replaceExisting = req.body?.replaceExisting === true;

  if (replaceExisting) {
    const previousById = new Map(examParticipants.map((p) => [p.id, p]));
    const previousByNisn = new Map(
      examParticipants
        .filter((p) => p.nisn && p.nisn !== '-')
        .map((p) => [p.nisn.trim().toLowerCase(), p])
    );
    const nextList: ExamParticipantItem[] = [];
    const seenIds = new Set<string>();
    const seenNisn = new Set<string>();

    for (const raw of incoming) {
      if (!raw || typeof raw !== 'object') continue;
      const cleanName = String(raw.name || '').trim();
      const cleanNisn = String(raw.nisn || '-').trim() || '-';
      if (!cleanName) continue;
      const id = String(raw.id || `std-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
      if (seenIds.has(id)) continue;
      const lowerNisn = cleanNisn !== '-' ? cleanNisn.toLowerCase() : '';
      if (lowerNisn && seenNisn.has(lowerNisn)) continue;
      seenIds.add(id);
      if (lowerNisn) seenNisn.add(lowerNisn);

      const prev = previousById.get(id) || (lowerNisn ? previousByNisn.get(lowerNisn) : undefined);
      const resolvedRoom = String(raw.roomNumber || raw.ruang || '').trim();
      nextList.push({
        id,
        name: cleanName,
        nisn: cleanNisn,
        absen: String(raw.absen || '').trim(),
        kelas: String(raw.kelas || '-').trim() || '-',
        ruang: String(raw.ruang || resolvedRoom).trim(),
        sesi: String(raw.sesi || '').trim(),
        roomNumber: resolvedRoom,
        email: String(raw.email || '').trim(),
        gender: raw.gender === 'L' || raw.gender === 'P' ? raw.gender : '',
        status: raw.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
        createdAt: String(raw.createdAt || prev?.createdAt || new Date().toISOString()),
        source: raw.source === 'excel' ? 'excel' : 'manual',
        accessCode:
          normalizeParticipantAccessCode(raw.accessCode) ||
          prev?.accessCode ||
          generateParticipantAccessCode(),
      });
    }

    examParticipants.length = 0;
    examParticipants.push(...nextList);
    persistParticipantsNow();
    return res.json({ success: true, participants: examParticipants });
  }

  let changed = false;

  for (const raw of incoming) {
    if (!raw || typeof raw !== 'object') continue;
    const cleanName = String(raw.name || '').trim();
    const cleanNisn = String(raw.nisn || '-').trim() || '-';
    if (!cleanName) continue;
    const exists = examParticipants.some(
      (p) =>
        p.id === raw.id ||
        (cleanNisn !== '-' && p.nisn.trim().toLowerCase() === cleanNisn.toLowerCase())
    );
    if (!exists) {
      const resolvedRoom = String(raw.roomNumber || raw.ruang || '').trim();
      examParticipants.push({
        id: String(raw.id || `std-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`),
        name: cleanName,
        nisn: cleanNisn,
        absen: String(raw.absen || '').trim(),
        kelas: String(raw.kelas || '-').trim() || '-',
        ruang: String(raw.ruang || resolvedRoom).trim(),
        sesi: String(raw.sesi || '').trim(),
        roomNumber: resolvedRoom,
        email: String(raw.email || '').trim(),
        gender: raw.gender === 'L' || raw.gender === 'P' ? raw.gender : '',
        status: raw.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
        createdAt: String(raw.createdAt || new Date().toISOString()),
        source: raw.source === 'excel' ? 'excel' : 'manual',
        accessCode: normalizeParticipantAccessCode(raw.accessCode) || generateParticipantAccessCode(),
      });
      changed = true;
    }
  }

  if (changed) persistParticipantsNow();
  return res.json({ success: true, participants: examParticipants });
});

app.patch('/api/participants/:id', requireAuth, requireRole('Admin Sekolah', 'Guru Mapel'), (req: Request, res: Response) => {
  const originalNisn = String(req.body?.originalNisn || '').trim().toLowerCase();
  const target =
    examParticipants.find((p) => p.id === req.params.id) ||
    (originalNisn && originalNisn !== '-'
      ? examParticipants.find((p) => p.nisn.trim().toLowerCase() === originalNisn)
      : undefined);
  if (!target) {
    return res.status(404).json({ success: false, message: 'Data peserta ujian tidak ditemukan.' });
  }

  const { name, nisn, absen, kelas, ruang, sesi, roomNumber, email, gender, status, accessCode, regenerateAccessCode } = req.body || {};
  if (name !== undefined && !String(name).trim()) {
    return res.status(400).json({ success: false, message: 'Nama lengkap peserta tidak boleh kosong.' });
  }
  if (kelas !== undefined && !String(kelas).trim()) {
    return res.status(400).json({ success: false, message: 'Kelas / Rombel peserta tidak boleh kosong.' });
  }

  if (nisn !== undefined) {
    const cleanNisn = String(nisn).trim();
    if (!cleanNisn) {
      return res.status(400).json({ success: false, message: 'NISN / Nomor Peserta tidak boleh kosong.' });
    }
    if (cleanNisn !== '-') {
      const duplicate = examParticipants.find(
        (p) => p.id !== target.id && p.nisn.trim().toLowerCase() === cleanNisn.toLowerCase()
      );
      if (duplicate) {
        return res.status(409).json({
          success: false,
          message: `NISN "${cleanNisn}" sudah dipakai peserta ${duplicate.name}.`,
        });
      }
    }
    target.nisn = cleanNisn;
  }

  if (regenerateAccessCode) {
    target.accessCode = generateParticipantAccessCode();
  } else if (accessCode !== undefined) {
    const rawCode = String(accessCode).trim();
    if (rawCode) {
      const validCode = normalizeParticipantAccessCode(rawCode);
      if (!validCode) {
        return res.status(400).json({
          success: false,
          message: 'Kode akses peserta harus terdiri dari tepat 7 digit angka.',
        });
      }
      target.accessCode = validCode;
    }
  } else if (!normalizeParticipantAccessCode(target.accessCode)) {
    target.accessCode = generateParticipantAccessCode();
  }

  if (name !== undefined) target.name = String(name).trim();
  if (absen !== undefined) target.absen = String(absen).trim();
  if (kelas !== undefined) target.kelas = String(kelas).trim();
  if (ruang !== undefined) target.ruang = String(ruang).trim();
  if (sesi !== undefined) target.sesi = String(sesi).trim();
  if (roomNumber !== undefined) {
    target.roomNumber = String(roomNumber).trim();
    if (ruang === undefined) target.ruang = target.roomNumber;
  } else if (ruang !== undefined || sesi !== undefined) {
    target.roomNumber = [target.ruang || '', target.sesi || ''].filter(Boolean).join(' / ');
  }
  if (email !== undefined) target.email = String(email).trim();
  if (gender === 'L' || gender === 'P' || gender === '') target.gender = gender;
  if (status === 'Aktif' || status === 'Nonaktif') target.status = status;

  persistParticipantsNow();
  return res.json({ success: true, participant: target, participants: examParticipants });
});

app.delete('/api/participants/:id', requireAuth, requireRole('Admin Sekolah', 'Guru Mapel'), (req: Request, res: Response) => {
  const cleanNisn = String(req.query.nisn || '').trim().toLowerCase();
  let idx = examParticipants.findIndex((p) => p.id === req.params.id);
  if (idx === -1 && cleanNisn && cleanNisn !== '-') {
    idx = examParticipants.findIndex((p) => p.nisn.trim().toLowerCase() === cleanNisn);
  }
  if (idx === -1) {
    return res.status(404).json({ success: false, message: 'Data peserta ujian tidak ditemukan.' });
  }
  examParticipants.splice(idx, 1);
  persistParticipantsNow();
  return res.json({ success: true, participants: examParticipants });
});

app.delete(
  '/api/participants',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  (req: AuthenticatedRequest, res: Response) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String).filter(Boolean) : [];
    const confirmClearAll = req.body?.confirmClearAll === true;

    if (ids.length > 0) {
      const idSet = new Set(ids);
      examParticipants = examParticipants.filter((p) => !idSet.has(p.id));
    } else if (confirmClearAll && req.authContext?.isPrimaryAdmin) {
      examParticipants = [];
    } else {
      return res.status(403).json({
        success: false,
        message:
          'Penghapusan massal seluruh peserta memerlukan daftar ID atau otorisasi Administrator Utama (confirmClearAll).',
      });
    }
    persistParticipantsNow();
    return res.json({ success: true, participants: examParticipants });
  }
);

interface BufferedExamResultItem {
  id: string;
  studentName: string;
  nisn: string;
  absen?: string;
  email?: string;
  kelas: string;
  token: string;
  formId?: string;
  formTitle?: string;
  score: number;
  maxScore: number;
  percentage: number;
  statusKetuntasan: 'Tuntas' | 'Belum Tuntas';
  submittedAt: string;
  submittedTimestamp?: number;
  violations: number;
  attemptNumber?: number;
  attemptId?: string;
  idempotencyKey?: string;
  finalScorePolicy?: FinalScorePolicy;
  isEffectiveResult?: boolean;
  gradedOnServer?: boolean;
  gradingSignature?: string;
  sourceCollection?: 'examResults';
}

interface LocalAttemptLedgerEntry {
  attemptCount: number;
  lastSubmittedAtMs: number;
  lastIdempotencyKey?: string;
  lastResult?: GradedResultPayload;
  attempts?: GradedResultPayload[];
  effectiveResult?: GradedResultPayload;
  byIdempotencyKey: Record<string, GradedResultPayload>;
}

function selectEffectiveAttempt(
  attempts: GradedResultPayload[],
  policy: FinalScorePolicy
): GradedResultPayload | undefined {
  if (!Array.isArray(attempts) || attempts.length === 0) return undefined;
  const sortedByAttempt = [...attempts].sort((a, b) => {
    const attDiff = (Number(a.attemptNumber) || 0) - (Number(b.attemptNumber) || 0);
    if (attDiff !== 0) return attDiff;
    return (Date.parse(a.submittedAt) || 0) - (Date.parse(b.submittedAt) || 0);
  });
  if (policy === 'first') {
    return sortedByAttempt[0];
  }
  if (policy === 'latest') {
    return sortedByAttempt[sortedByAttempt.length - 1];
  }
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

function resolveExamResultsBufferFilePath(): string {
  return resolveStateFilePath('.soalpintar-exam-results.json');
}

function loadPendingExamResultsState(): {
  results: BufferedExamResultItem[];
  attemptLedger: Record<string, LocalAttemptLedgerEntry>;
} {
  const resultsFile = resolveExamResultsBufferFilePath();
  try {
    if (fs.existsSync(resultsFile)) {
      const raw = fs.readFileSync(resultsFile, 'utf-8');
      const parsed = JSON.parse(raw);
      const results = Array.isArray(parsed?.results)
        ? parsed.results.filter((r: any) => r && typeof r === 'object' && r.id && r.studentName)
        : [];
      const attemptLedger =
        parsed?.attemptLedger && typeof parsed.attemptLedger === 'object' && !Array.isArray(parsed.attemptLedger)
          ? (parsed.attemptLedger as Record<string, LocalAttemptLedgerEntry>)
          : {};
      return { results, attemptLedger };
    }
  } catch (err) {
    console.warn('Could not read buffered exam results:', err);
  }
  return { results: [], attemptLedger: {} };
}

const initialExamResultsState = loadPendingExamResultsState();
let pendingExamResults: BufferedExamResultItem[] = initialExamResultsState.results;
const gradedAttemptLedger: Record<string, LocalAttemptLedgerEntry> =
  initialExamResultsState.attemptLedger;

function persistPendingExamResultsNow() {
  try {
    writeFileAtomically(
      resolveExamResultsBufferFilePath(),
      JSON.stringify(
        {
          results: pendingExamResults,
          attemptLedger: gradedAttemptLedger,
          updatedAt: new Date().toISOString(),
        },
        null,
        2
      )
    );
  } catch (err) {
    console.warn('Could not write buffered exam results:', err);
  }
}

function computeAuthoritativeGradingSignature(params: {
  resultId: string;
  uid: string;
  examId: string;
  score: number;
  maxScore: number;
  correctCount: number;
  totalQuestions: number;
  attemptNumber?: number;
}): string {
  const parts = [
    params.resultId,
    params.uid,
    params.examId,
    params.score,
    params.maxScore,
    params.correctCount,
    params.totalQuestions,
    ...(params.attemptNumber && params.attemptNumber > 1 ? [`att:${params.attemptNumber}`] : []),
  ];
  return crypto
    .createHmac('sha256', getStudentSessionSecret())
    .update(parts.join('|'))
    .digest('hex');
}

// Authenticated/signed endpoint used ONLY by external Google Form rooms (without local CBT question keys) or authorized non-Pengawas teachers/admins
app.post('/api/exam-results', async (req: Request, res: Response) => {
  const b = req.body || {};
  const id = String(b.id || `res-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`).trim();
  const studentName = String(b.studentName || '').trim();
  const token = String(b.token || '').trim().toUpperCase();
  if (!studentName || !token) {
    return res.status(400).json({ success: false, message: 'Nama siswa dan token ujian wajib disertakan.' });
  }

  const teacherCtx = await resolveOptionalTeacherOrFirebaseContext(req);
  if (teacherCtx) {
    if (teacherCtx.canonicalRole === 'Pengawas') {
      return res.status(403).json({
        success: false,
        message: 'Pengawas tidak memiliki hak akses untuk menulis atau mengubah nilai hasil ujian.',
      });
    }
    const existingRoom = rooms[token];
    if (existingRoom && !canMutateRoom(teacherCtx, existingRoom)) {
      return res.status(403).json({
        success: false,
        message: 'Anda tidak memiliki hak akses untuk mengubah hasil ujian pada ruang ini.',
      });
    }
  }

  let authoritativeResultName = studentName;
  let authoritativeResultNisn = String(b.nisn || '-').trim() || '-';
  let authoritativeResultKelas = String(b.kelas || '-').trim().slice(0, 40) || '-';
  let studentSession: StudentExamSessionPayload | null = null;

  if (!teacherCtx) {
    const rawStudentToken = extractStudentSessionToken(req);
    studentSession = await verifyStudentExamSessionToken(rawStudentToken);
    if (!studentSession || (studentSession.token !== token && studentSession.token !== '*')) {
      return res.status(401).json({
        success: false,
        message: 'Sesi ujian siswa tidak valid atau tidak terotorisasi untuk mengirim nilai.',
      });
    }
    const cleanNisn = String(b.nisn || '-').trim().toLowerCase();
    if (
      studentSession.nisn &&
      studentSession.nisn !== '-' &&
      cleanNisn &&
      cleanNisn !== '-' &&
      studentSession.nisn !== cleanNisn
    ) {
      return res.status(403).json({
        success: false,
        message: 'NISN hasil ujian tidak cocok dengan sesi ujian siswa.',
      });
    }
    if (
      studentSession.studentName &&
      studentName.toLowerCase() !== studentSession.studentName.trim().toLowerCase()
    ) {
      return res.status(403).json({
        success: false,
        message: 'Nama peserta hasil ujian tidak cocok dengan sesi ujian siswa.',
      });
    }

    const sessionNisnKey = String(studentSession.nisn || '').trim().toLowerCase();
    const sessionNameKey = String(studentSession.studentName || '').trim().toLowerCase();
    const regParticipant = examParticipants.find(
      (ep) =>
        (sessionNisnKey && sessionNisnKey !== '-' && ep.nisn.trim().toLowerCase() === sessionNisnKey) ||
        (sessionNameKey && ep.name.trim().toLowerCase() === sessionNameKey)
    );
    if (regParticipant && regParticipant.status === 'Nonaktif') {
      return res.status(403).json({
        success: false,
        message: `Akun peserta "${regParticipant.name}" sedang dinonaktifkan oleh pengawas.`,
      });
    }
    if (!regParticipant) {
      if (
        !persistedOpenExamPolicy.openExamModeEnabled ||
        !persistedOpenExamPolicy.openExamAccessCodeHash ||
        !persistedOpenExamPolicy.allowedRoomTokens.includes(token) ||
        !studentSession.openExamMode ||
        studentSession.openPolicyVersion !== persistedOpenExamPolicy.policyVersion
      ) {
        return res.status(403).json({
          success: false,
          message: 'Kebijakan sesi ujian peserta tidak lagi berlaku atau akses peserta tidak terdaftar.',
        });
      }
    }

    const targetRoom = rooms[token];
    if (!targetRoom || targetRoom.isActive === false || targetRoom.status === 'finished' || isRoomExpired(targetRoom)) {
      return res.status(403).json({
        success: false,
        message: 'Ruang ujian tidak ditemukan, sudah ditutup, atau masa berlakunya berakhir.',
      });
    }
    if (targetRoom.waitingRoomEnabled && !targetRoom.isExamStarted) {
      return res.status(403).json({
        success: false,
        message: 'Ujian belum dimulai oleh pengawas (masih berada di Ruang Tunggu).',
      });
    }
    if (isParticipantBlockedInRoom(targetRoom, studentSession.nisn, studentSession.deviceId)) {
      return res.status(403).json({
        success: false,
        message: 'Akses ujian Anda sedang diblokir oleh pengawas.',
      });
    }

    let roomHasKeys = Object.values(persistedQuestionKeys).some(
      (entry) => entry.examId && entry.examId.toUpperCase() === token
    );
    if (!roomHasKeys) {
      try {
        roomHasKeys = await roomHasKeysInFirestore(token);
      } catch (storeErr) {
        if (storeErr instanceof FirestoreStoreError) {
          return res.status(storeErr.httpStatus).json({
            success: false,
            code: storeErr.code,
            message: storeErr.message,
          });
        }
        throw storeErr;
      }
    }
    const hasGoogleFormRoom = Boolean(String(targetRoom.googleFormUrl || '').trim());
    if (roomHasKeys || !hasGoogleFormRoom || b.isGoogleFormSubmission !== true) {
      return res.status(403).json({
        success: false,
        message: 'Penilaian ujian CBT wajib diproses oleh backend melalui /api/results/grade-and-save.',
      });
    }

    if (regParticipant?.name) {
      authoritativeResultName = regParticipant.name;
    } else if (studentSession.studentName) {
      authoritativeResultName = studentSession.studentName;
    }
    if (regParticipant?.nisn && regParticipant.nisn !== '-') {
      authoritativeResultNisn = regParticipant.nisn;
    } else if (studentSession.nisn && studentSession.nisn !== '-') {
      authoritativeResultNisn = studentSession.nisn;
    }
    if (regParticipant?.kelas && regParticipant.kelas !== '-') {
      authoritativeResultKelas = regParticipant.kelas.trim().slice(0, 40);
    } else if (studentSession.kelas && studentSession.kelas !== '-') {
      authoritativeResultKelas = studentSession.kelas.trim().slice(0, 40);
    }
  }

  // Untuk pengirim siswa Google Form (tanpa auth staf), kunci skor ke placeholder netral 0 agar tidak ada manipulasi skor dari browser
  const maxScore = !teacherCtx ? 100 : Math.max(1, Number(b.maxScore) || 100);
  const score = !teacherCtx ? 0 : Math.min(maxScore, Math.max(0, Number(b.score) || 0));
  const percentage = !teacherCtx
    ? 0
    : Number.isFinite(Number(b.percentage))
      ? Math.min(100, Math.max(0, Number(b.percentage)))
      : Math.round((score / maxScore) * 100);
  const statusKetuntasan: 'Tuntas' | 'Belum Tuntas' = percentage >= 75 ? 'Tuntas' : 'Belum Tuntas';

  if (!teacherCtx && studentSession) {
    const rawIdempotencyKey =
      typeof b.idempotencyKey === 'string'
        ? b.idempotencyKey.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128)
        : '';
    const identityKey = (
      authoritativeResultNisn && authoritativeResultNisn !== '-'
        ? authoritativeResultNisn
        : String(studentSession.sub || studentSession.deviceId || authoritativeResultName)
    )
      .trim()
      .toLowerCase();
    const targetRoom = rooms[token];
    const roomPolicy = normalizeFinalScorePolicy(targetRoom?.finalScorePolicy) as AdminFinalScorePolicy;
    const devLower = String(studentSession.deviceId || '').trim().toLowerCase();
    const nisnLower = String(authoritativeResultNisn || '').trim().toLowerCase();
    const inMemoryUnlockMaxMs = (targetRoom?.unlockedLocks || []).reduce((maxMs, u) => {
      const devMatch = devLower && u.deviceId && u.deviceId.toLowerCase() === devLower;
      const nisnMatch = nisnLower && nisnLower !== '-' && u.nisn && u.nisn.toLowerCase() === nisnLower;
      return devMatch || nisnMatch ? Math.max(maxMs, Number(u.unlockedAt) || 0) : maxMs;
    }, 0);

    try {
      const txOutcome = await executeAtomicGradeAndSaveTransaction({
        examId: token,
        studentIdentityKey: identityKey,
        uid: String(studentSession.sub || identityKey).slice(0, 128),
        studentCode: authoritativeResultNisn.slice(0, 40) || '-',
        studentName: authoritativeResultName.slice(0, 120),
        kelas: authoritativeResultKelas || '-',
        primaryAdminEmail: getEffectivePrimaryAdminEmail(),
        sharedEmails: targetRoom?.sharedEmails,
        ownerId: String(targetRoom?.ownerId || studentSession.sub || identityKey),
        isTeacherSubmission: false,
        isGoogleFormSubmission: true,
        totalQuestions: 0,
        correctCount: 0,
        score,
        maxScore,
        percentage,
        statusKetuntasan,
        violations: Math.max(0, Math.round(Number(b.violations) || 0)),
        gradedOnServer: false,
        ...(rawIdempotencyKey ? { idempotencyKey: rawIdempotencyKey } : {}),
        fallbackFinalScorePolicy: roomPolicy,
        studentDeviceId: studentSession.deviceId,
        inMemoryUnlockMaxMs,
        optionalMeta: {
          ...(b.absen ? { absen: String(b.absen).trim().slice(0, 30) } : {}),
          ...(b.email ? { email: String(b.email).trim().slice(0, 160) } : {}),
          ...(b.formId ? { formId: String(b.formId).trim().slice(0, 160) } : {}),
          ...(b.formTitle ? { formTitle: String(b.formTitle).trim().slice(0, 180) } : {}),
        },
        customResultId: id,
        computeSignature: computeAuthoritativeGradingSignature,
      });

      if (txOutcome.statusCode === 409) {
        return res.status(409).json({
          success: false,
          duplicate: true,
          message: txOutcome.message,
        });
      }

      if (txOutcome.idempotentReplay) {
        return res.status(200).json({
          success: true,
          idempotentReplay: true,
          storageCollection: PRIMARY_RESULT_COLLECTION,
          result: {
            ...txOutcome.result,
            id: txOutcome.result.resultId,
            nisn: txOutcome.result.studentCode,
            token: txOutcome.result.examId,
          },
          effectiveResult: txOutcome.effectiveResult,
          finalScorePolicy: txOutcome.finalScorePolicy,
        });
      }

      if (targetRoom) {
        const eff = txOutcome.effectiveResult;
        for (const p of Object.values(targetRoom.participants)) {
          const pDev = String(p.deviceId || '').trim().toLowerCase();
          const pNisn = String(p.nisn || '').trim().toLowerCase();
          if (
            (nisnLower && nisnLower !== '-' && pNisn === nisnLower) ||
            (devLower && pDev === devLower)
          ) {
            p.score = eff.score;
            p.totalScore = eff.maxScore;
          }
        }
        schedulePersistRooms(100);
      }

      const item: BufferedExamResultItem = {
        id: txOutcome.result.resultId,
        studentName: txOutcome.result.studentName,
        nisn: txOutcome.result.studentCode,
        kelas: txOutcome.result.kelas,
        token: txOutcome.result.examId,
        score: txOutcome.result.score,
        maxScore: txOutcome.result.maxScore,
        percentage: txOutcome.result.percentage,
        statusKetuntasan: txOutcome.result.statusKetuntasan,
        submittedAt: txOutcome.result.submittedAt,
        submittedTimestamp: txOutcome.result.submittedTimestamp || Date.now(),
        violations: txOutcome.result.violations,
        attemptNumber: txOutcome.result.attemptNumber,
        attemptId: txOutcome.result.attemptId,
        finalScorePolicy: txOutcome.finalScorePolicy,
        isEffectiveResult: txOutcome.result.isEffectiveResult,
        ...(rawIdempotencyKey ? { idempotencyKey: rawIdempotencyKey } : {}),
        ...(txOutcome.result.absen ? { absen: txOutcome.result.absen } : {}),
        ...(txOutcome.result.email ? { email: txOutcome.result.email } : {}),
        ...(txOutcome.result.formId ? { formId: txOutcome.result.formId } : {}),
        ...(txOutcome.result.formTitle ? { formTitle: txOutcome.result.formTitle } : {}),
        sourceCollection: PRIMARY_RESULT_COLLECTION,
      };
      return res.json({
        success: true,
        storageCollection: PRIMARY_RESULT_COLLECTION,
        result: item,
        effectiveResult: txOutcome.effectiveResult,
        finalScorePolicy: txOutcome.finalScorePolicy,
      });
    } catch (storeErr) {
      if (storeErr instanceof FirestoreStoreError) {
        return res.status(storeErr.httpStatus).json({
          success: false,
          code: storeErr.code,
          message: storeErr.message,
        });
      }
      throw storeErr;
    }
  }

  // Teacher / Admin managed result upsert -> write directly to unified Firestore `examResults`
  const submittedAt = String(b.submittedAt || new Date().toISOString()).slice(0, 80);
  const submittedTs = Number.isFinite(Number(b.submittedTimestamp))
    ? Math.round(Number(b.submittedTimestamp))
    : Date.now();
  try {
    const savedDoc = await upsertStaffExamResultInFirestore({
      doc: {
        id,
        resultId: id,
        examId: token.slice(0, 32),
        token: token.slice(0, 32),
        ownerId: String(teacherCtx?.subjectId || 'staff'),
        uid: String(b.uid || teacherCtx?.subjectId || ''),
        primaryAdminEmail: getEffectivePrimaryAdminEmail(),
        ...(rooms[token]?.sharedEmails ? { sharedEmails: rooms[token].sharedEmails } : {}),
        studentName: authoritativeResultName.slice(0, 120),
        nisn: authoritativeResultNisn.slice(0, 40) || '-',
        studentCode: authoritativeResultNisn.slice(0, 40) || '-',
        kelas: authoritativeResultKelas || '-',
        totalQuestions: Math.max(0, Number(b.totalQuestions) || 0),
        correctCount: Math.max(0, Number(b.correctCount) || 0),
        score,
        maxScore,
        percentage,
        statusKetuntasan,
        violations: Math.max(0, Math.round(Number(b.violations) || 0)),
        gradedOnServer: false,
        gradingSignature: String(b.gradingSignature || ''),
        attemptNumber: Math.max(1, Math.round(Number(b.attemptNumber) || 1)),
        attemptId: String(b.attemptId || id),
        finalScorePolicy: normalizeFinalScorePolicy(b.finalScorePolicy || rooms[token]?.finalScorePolicy),
        isEffectiveResult: b.isEffectiveResult !== false,
        submittedAt,
        submittedTimestamp: submittedTs,
        ...(b.absen ? { absen: String(b.absen).trim().slice(0, 30) } : {}),
        ...(b.email ? { email: String(b.email).trim().slice(0, 160) } : {}),
        ...(b.formId ? { formId: String(b.formId).trim().slice(0, 160) } : {}),
        ...(b.formTitle ? { formTitle: String(b.formTitle).trim().slice(0, 180) } : {}),
      },
    });
    return res.json({ success: true, storageCollection: PRIMARY_RESULT_COLLECTION, result: savedDoc });
  } catch (storeErr) {
    if (storeErr instanceof FirestoreStoreError) {
      return res.status(storeErr.httpStatus).json({
        success: false,
        code: storeErr.code,
        message: storeErr.message,
      });
    }
    throw storeErr;
  }
});

app.get(
  '/api/exam-results',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel', 'Pengawas'),
  async (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const canSeeRoom = (tokenCode: string) => {
      if (ctx.isPrimaryAdmin || ctx.canonicalRole === 'Admin Sekolah' || ctx.canonicalRole === 'Pengawas') {
        return true;
      }
      const room = rooms[String(tokenCode || '').trim().toUpperCase()];
      return !room || canAccessRoom(ctx, room);
    };
    const toBufferedItem = (
      att: GradedResultPayload,
      policy: FinalScorePolicy
    ): BufferedExamResultItem => {
      const ts = Date.parse(att.submittedAt);
      return {
        id: att.resultId,
        studentName: att.studentName,
        nisn: att.studentCode,
        kelas: att.kelas,
        token: att.examId,
        score: att.score,
        maxScore: att.maxScore,
        percentage: att.percentage,
        statusKetuntasan: att.statusKetuntasan,
        submittedAt: att.submittedAt,
        submittedTimestamp: Number.isFinite(ts) ? ts : Date.now(),
        violations: att.violations,
        attemptNumber: att.attemptNumber,
        attemptId: att.attemptId,
        finalScorePolicy: policy,
        ...(typeof att.isEffectiveResult === 'boolean' ? { isEffectiveResult: att.isEffectiveResult } : {}),
        ...(att.idempotencyKey ? { idempotencyKey: att.idempotencyKey } : {}),
        gradedOnServer: att.gradedOnServer,
        gradingSignature: att.gradingSignature,
        sourceCollection: PRIMARY_RESULT_COLLECTION,
      };
    };

    try {
      const fsData = await listUnifiedResultsFromFirestore({
        roomPolicyLookup: (examId) => normalizeFinalScorePolicy(rooms[examId]?.finalScorePolicy),
      });

      const ledgerMap = new Map<string, BufferedExamResultItem>();
      for (const r of fsData.results) {
        if (!canSeeRoom(r.token)) continue;
        ledgerMap.set(r.id, {
          id: r.id,
          studentName: r.studentName,
          nisn: r.nisn,
          kelas: r.kelas,
          token: r.token,
          score: r.score,
          maxScore: r.maxScore,
          percentage: r.percentage,
          statusKetuntasan: r.statusKetuntasan,
          submittedAt: r.submittedAt,
          submittedTimestamp: r.submittedTimestamp,
          violations: r.violations,
          attemptNumber: r.attemptNumber,
          attemptId: r.attemptId,
          finalScorePolicy: normalizeFinalScorePolicy(rooms[r.token]?.finalScorePolicy || r.finalScorePolicy),
          isEffectiveResult: r.isEffectiveResult,
          ...(r.idempotencyKey ? { idempotencyKey: r.idempotencyKey } : {}),
          gradedOnServer: r.gradedOnServer,
          gradingSignature: r.gradingSignature,
          ...(r.absen ? { absen: r.absen } : {}),
          ...(r.email ? { email: r.email } : {}),
          ...(r.formId ? { formId: r.formId } : {}),
          ...(r.formTitle ? { formTitle: r.formTitle } : {}),
          sourceCollection: PRIMARY_RESULT_COLLECTION,
        });
      }

      // Include any unacknowledged legacy pending items for backward compatibility
      const filteredPending = pendingExamResults.filter((r) => canSeeRoom(r.token));
      for (const r of filteredPending) {
        if (!ledgerMap.has(r.id)) {
          ledgerMap.set(r.id, r);
        }
      }

      const effectiveResults: BufferedExamResultItem[] = fsData.effectiveResults
        .filter((r) => canSeeRoom(r.token))
        .map((r) => ({
          id: r.id,
          studentName: r.studentName,
          nisn: r.nisn,
          kelas: r.kelas,
          token: r.token,
          score: r.score,
          maxScore: r.maxScore,
          percentage: r.percentage,
          statusKetuntasan: r.statusKetuntasan,
          submittedAt: r.submittedAt,
          submittedTimestamp: r.submittedTimestamp,
          violations: r.violations,
          attemptNumber: r.attemptNumber,
          attemptId: r.attemptId,
          finalScorePolicy: normalizeFinalScorePolicy(rooms[r.token]?.finalScorePolicy || r.finalScorePolicy),
          isEffectiveResult: true,
          ...(r.idempotencyKey ? { idempotencyKey: r.idempotencyKey } : {}),
          gradedOnServer: r.gradedOnServer,
          gradingSignature: r.gradingSignature,
          ...(r.absen ? { absen: r.absen } : {}),
          ...(r.email ? { email: r.email } : {}),
          ...(r.formId ? { formId: r.formId } : {}),
          ...(r.formTitle ? { formTitle: r.formTitle } : {}),
          sourceCollection: PRIMARY_RESULT_COLLECTION,
        }));

      // Include any legacy attemptLedger items restored from backup files not yet in Firestore
      for (const entry of Object.values(gradedAttemptLedger)) {
        const attemptList = Array.isArray(entry.attempts) && entry.attempts.length > 0
          ? entry.attempts
          : entry.lastResult
            ? [entry.lastResult]
            : [];
        if (attemptList.length === 0) continue;
        const roomCode = String(attemptList[0]?.examId || '').trim().toUpperCase();
        if (!canSeeRoom(roomCode)) continue;
        const roomPolicy = normalizeFinalScorePolicy(rooms[roomCode]?.finalScorePolicy);
        for (const att of attemptList) {
          if (!ledgerMap.has(att.resultId)) {
            ledgerMap.set(att.resultId, toBufferedItem(att, roomPolicy));
          }
        }
      }

      return res.json({
        success: true,
        primaryCollection: PRIMARY_RESULT_COLLECTION,
        collectionMapping: LEGACY_TO_PRIMARY_COLLECTION_MAPPING,
        results: filteredPending,
        ledgerResults: Array.from(ledgerMap.values()),
        effectiveResults,
      });
    } catch (storeErr) {
      if (storeErr instanceof FirestoreStoreError) {
        return res.status(storeErr.httpStatus).json({
          success: false,
          code: storeErr.code,
          message: storeErr.message,
        });
      }
      throw storeErr;
    }
  }
);

app.post(
  '/api/exam-results/ack',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    if (ids.length === 0) {
      return res.json({ success: true, remaining: pendingExamResults.length });
    }
    const idSet = new Set(ids);
    const before = pendingExamResults.length;
    pendingExamResults = pendingExamResults.filter((r) => {
      if (!idSet.has(r.id)) return true;
      if (ctx.isPrimaryAdmin || ctx.canonicalRole === 'Admin Sekolah') return false;
      const room = rooms[String(r.token || '').trim().toUpperCase()];
      if (room && !canAccessRoom(ctx, room)) return true;
      return false;
    });
    if (pendingExamResults.length !== before) {
      persistPendingExamResultsNow();
    }
    return res.json({ success: true, remaining: pendingExamResults.length });
  }
);

app.delete(
  '/api/exam-results/:id',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah'),
  async (req: AuthenticatedRequest, res: Response) => {
    const resultId = String(req.params.id || '').trim();
    if (!resultId) {
      return res.status(400).json({ success: false, message: 'ID hasil ujian wajib disertakan.' });
    }
    try {
      await deleteExamResultFromFirestore(resultId);
      pendingExamResults = pendingExamResults.filter((r) => r.id !== resultId);
      appendSecurityAuditLog({
        event: 'exam_result_delete',
        outcome: 'success',
        actorEmail: req.authContext?.email,
        actorRole: req.authContext?.canonicalRole,
        actorId: req.authContext?.subjectId,
        target: resultId,
        ip: extractClientIp(req),
        statusCode: 200,
      });
      return res.json({ success: true, deletedId: resultId });
    } catch (storeErr) {
      if (storeErr instanceof FirestoreStoreError) {
        return res.status(storeErr.httpStatus).json({
          success: false,
          code: storeErr.code,
          message: storeErr.message,
        });
      }
      throw storeErr;
    }
  }
);

// ==========================================================
// Authoritative Question Key Sync & Server-Side Exam Grading
// ==========================================================
function resolveQuestionKeysFilePath(): string {
  return resolveStateFilePath('.soalpintar-question-keys.json');
}

function loadPersistedQuestionKeys(): Record<string, StoredQuestionKeyEntry> {
  const filePath = resolveQuestionKeysFilePath();
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.keys && typeof parsed.keys === 'object') {
        return parsed.keys as Record<string, StoredQuestionKeyEntry>;
      }
    }
  } catch (err) {
    console.warn('Could not read persisted question keys:', err instanceof Error ? err.message : 'unknown error');
  }
  return {};
}

const persistedQuestionKeys: Record<string, StoredQuestionKeyEntry> = loadPersistedQuestionKeys();

function persistQuestionKeysNow(): void {
  try {
    writeFileAtomically(
      resolveQuestionKeysFilePath(),
      JSON.stringify({ keys: persistedQuestionKeys, updatedAt: new Date().toISOString() }, null, 2)
    );
  } catch (err) {
    console.warn('Could not write persisted question keys:', err instanceof Error ? err.message : 'unknown error');
  }
}

function parseServerMcmaKeys(
  raw: string,
  options?: Array<{ key: string; text: string }>
): string[] {
  const text = String(raw || '').trim();
  if (!text) return [];
  if (text.startsWith('[')) {
    try {
      const arr = JSON.parse(text);
      if (Array.isArray(arr)) {
        return Array.from(new Set(arr.map((v) => String(v || '').trim().toUpperCase()).filter(Boolean)));
      }
    } catch {
      // fall through
    }
  }
  const parts = text
    .split(/[,;|]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const validKeySet = new Set((options || []).map((o) => String(o.key || '').trim().toUpperCase()));
  const keys = new Set<string>();
  for (const part of parts) {
    const upper = part.toUpperCase();
    const keyLeadMatch = upper.match(/^([A-Z])(?:[\.\)\:]\s*.*)?$/);
    if (keyLeadMatch && (validKeySet.size === 0 || validKeySet.has(keyLeadMatch[1]))) {
      keys.add(keyLeadMatch[1]);
      continue;
    }
    const textMatch = (options || []).find((o) => String(o.text || '').trim().toUpperCase() === upper);
    if (textMatch) {
      keys.add(String(textMatch.key).trim().toUpperCase());
    } else if (/^[A-Z0-9_-]{1,8}$/.test(upper)) {
      keys.add(upper);
    }
  }
  return Array.from(keys);
}

function parseServerCategoryAnswerMap(raw: string): Record<number, string> {
  const text = String(raw || '').trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<number, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        const idx = Number(k);
        if (Number.isFinite(idx) && idx >= 0 && typeof v === 'string' && v.trim()) {
          out[idx] = v.trim();
        }
      }
      return out;
    }
  } catch {
    // ignore JSON error
  }
  const fallback: Record<number, string> = {};
  for (const seg of text.split(/[;|]/)) {
    const m = seg.trim().match(/^(\d+)\s*[:=]\s*(.+)$/);
    if (m) {
      const idx = Number(m[1]) - 1;
      if (idx >= 0) fallback[idx] = m[2].trim();
    }
  }
  return fallback;
}

function gradeQuestionEntryOnServer(
  entry: StoredQuestionKeyEntry,
  rawStudentAnswer?: string
): { earned: number; max: number; correct: boolean } {
  const qPts = Number.isFinite(Number(entry.points)) && Number(entry.points) >= 0 ? Number(entry.points) : 10;
  const studentRaw = String(rawStudentAnswer || '').trim();
  if (!studentRaw) return { earned: 0, max: qPts, correct: false };

  if (entry.type === 'pgk_mcma') {
    const expectedKeys = parseServerMcmaKeys(entry.correctAnswer, entry.options);
    const studentKeys = parseServerMcmaKeys(studentRaw, entry.options);
    if (expectedKeys.length === 0 || studentKeys.length === 0) {
      return { earned: 0, max: qPts, correct: false };
    }
    const expectedSet = new Set(expectedKeys);
    let correctPicked = 0;
    let wrongPicked = 0;
    for (const k of studentKeys) {
      if (expectedSet.has(k)) correctPicked += 1;
      else wrongPicked += 1;
    }
    if (correctPicked === expectedSet.size && wrongPicked === 0) {
      return { earned: qPts, max: qPts, correct: true };
    }
    if (wrongPicked === 0 && correctPicked > 0) {
      return { earned: Math.round((correctPicked / expectedSet.size) * qPts), max: qPts, correct: false };
    }
    return { earned: 0, max: qPts, correct: false };
  }

  if (entry.type === 'pgk_kategori') {
    const stmts = Array.isArray(entry.statements) ? entry.statements : [];
    if (stmts.length === 0) return { earned: 0, max: qPts, correct: false };
    const studentMap = parseServerCategoryAnswerMap(studentRaw);
    let matched = 0;
    stmts.forEach((st, idx) => {
      const expectedCat = String(st.correctCategory || '').trim().toLowerCase();
      const pickedCat = String(studentMap[idx] || '').trim().toLowerCase();
      if (expectedCat && pickedCat && expectedCat === pickedCat) {
        matched += 1;
      }
    });
    if (matched === stmts.length) return { earned: qPts, max: qPts, correct: true };
    if (matched > 0) return { earned: Math.round((matched / stmts.length) * qPts), max: qPts, correct: false };
    return { earned: 0, max: qPts, correct: false };
  }

  const studentAns = studentRaw.toUpperCase();
  const expectedAns = String(entry.correctAnswer || '').trim().toUpperCase();
  if (!expectedAns) return { earned: 0, max: qPts, correct: false };

  if (entry.type === 'pilihan_ganda' && Array.isArray(entry.options) && entry.options.length > 0) {
    const matchedOpt = entry.options.find((o) => String(o?.key || '').trim().toUpperCase() === studentAns);
    const optText = matchedOpt ? String(matchedOpt.text || '').trim().toUpperCase() : '';
    const isMatch =
      studentAns === expectedAns ||
      (optText && optText === expectedAns) ||
      expectedAns.startsWith(`${studentAns}.`);
    return { earned: isMatch ? qPts : 0, max: qPts, correct: Boolean(isMatch) };
  }

  const isExact = studentAns === expectedAns;
  return { earned: isExact ? qPts : 0, max: qPts, correct: isExact };
}

// Teacher/Admin authoritative answer key synchronization endpoint (never accessible to Students or Pengawas)
app.post(
  '/api/questions/sync',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  async (req: AuthenticatedRequest, res: Response) => {
    const rawList = Array.isArray(req.body?.questions) ? req.body.questions : null;
    if (!rawList) {
      return res.status(400).json({ success: false, message: 'Daftar kunci soal wajib berupa array.' });
    }

    const ctx = req.authContext!;
    const nowIso = new Date().toISOString();
    const entriesToSync: StoredQuestionKeyEntry[] = [];
    const invalidInputErrors: Array<{ index: number; questionId: string; reason: string }> = [];

    for (let idx = 0; idx < Math.min(rawList.length, 500); idx++) {
      const item = rawList[idx];
      if (!item || typeof item !== 'object') {
        invalidInputErrors.push({
          index: idx,
          questionId: '(tidak valid)',
          reason: 'Format objek soal tidak valid.',
        });
        continue;
      }
      const cleanId = String(item.questionId || item.id || '')
        .trim()
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 128);
      if (!cleanId) {
        invalidInputErrors.push({
          index: idx,
          questionId: '(kosong)',
          reason: 'questionId wajib diisi.',
        });
        continue;
      }

      const qType =
        item.type === 'pgk_mcma' ||
        item.type === 'pgk_kategori' ||
        item.type === 'isian' ||
        item.type === 'uraian'
          ? item.type
          : 'pilihan_ganda';
      const cleanExamId = item.examId
        ? String(item.examId).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32)
        : undefined;
      const options = Array.isArray(item.options)
        ? item.options.slice(0, 6).map((o: any, oIdx: number) => ({
            key: String(o?.key || String.fromCharCode(65 + oIdx)).trim().slice(0, 8),
            text: String(o?.text || '').trim().slice(0, 2000),
          }))
        : [];
      const categoryLabels = Array.isArray(item.categoryLabels)
        ? item.categoryLabels.slice(0, 6).map((c: unknown) => String(c || '').trim().slice(0, 100)).filter(Boolean)
        : [];
      const statements = Array.isArray(item.statements)
        ? item.statements.slice(0, 20).map((s: any, sIdx: number) => ({
            id: String(s?.id || `st_${sIdx + 1}`).trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128),
            text: String(s?.text || '').trim().slice(0, 1000),
            correctCategory: String(s?.correctCategory || '').trim().slice(0, 100),
          }))
        : [];

      const entry: StoredQuestionKeyEntry = {
        questionId: cleanId,
        ...(cleanExamId ? { examId: cleanExamId } : {}),
        subject: String(item.subject || 'Umum').trim().slice(0, 100) || 'Umum',
        grade: String(item.grade || 'SMP').trim().slice(0, 60) || 'SMP',
        number: Math.min(500, Math.max(1, Math.round(Number(item.number) || 1))),
        type: qType,
        options,
        categoryLabels,
        statements,
        correctAnswer: String(item.correctAnswer ?? '').trim().slice(0, 1000),
        ...(item.explanation ? { explanation: String(item.explanation).trim().slice(0, 4000) } : {}),
        ...(item.cognitiveLevel ? { cognitiveLevel: String(item.cognitiveLevel).trim().slice(0, 32) } : {}),
        points: Number.isFinite(Number(item.points)) ? Math.min(1000, Number(item.points)) : 10,
        updatedAt: nowIso,
      };
      const entryError = validateQuestionKeyEntry(entry);
      if (entryError) {
        invalidInputErrors.push({ index: idx, questionId: cleanId, reason: entryError });
        continue;
      }
      entriesToSync.push(entry);
    }

    if (invalidInputErrors.length > 0) {
      const preview = invalidInputErrors
        .slice(0, 5)
        .map((e) => `${e.questionId}: ${e.reason}`)
        .join('; ');
      return res.status(422).json({
        success: false,
        code: 'invalid_question_key_payload',
        message: `Sinkronisasi kunci jawaban ditolak sebelum disimpan karena ada kunci yang belum lengkap atau tidak valid (${invalidInputErrors.length} soal): ${preview}`,
        details: { validationErrors: invalidInputErrors },
      });
    }

    try {
      const syncOutcome = await syncQuestionKeysToFirestore({
        entries: entriesToSync,
        ownerId: ctx.subjectId || 'staff',
        primaryAdminEmail: getEffectivePrimaryAdminEmail(),
        ...(ctx.email ? { sharedEmails: [ctx.email.toLowerCase()] } : {}),
      });

      for (const entry of entriesToSync) {
        persistedQuestionKeys[entry.questionId] = entry;
      }
      const allKeys = Object.keys(persistedQuestionKeys);
      if (allKeys.length > 5000) {
        const sortedOldest = allKeys.sort((a, b) =>
          String(persistedQuestionKeys[a].updatedAt || '').localeCompare(
            String(persistedQuestionKeys[b].updatedAt || '')
          )
        );
        for (const staleKey of sortedOldest.slice(0, allKeys.length - 5000)) {
          delete persistedQuestionKeys[staleKey];
        }
      }
      if (entriesToSync.length > 0) {
        persistQuestionKeysNow();
      }
      appendSecurityAuditLog({
        event: 'question_keys_sync',
        outcome: 'success',
        actorEmail: ctx.email,
        actorRole: ctx.canonicalRole,
        actorId: ctx.subjectId,
        ip: extractClientIp(req),
        statusCode: 200,
        details: { syncedCount: syncOutcome.syncedCount, keyVersion: syncOutcome.keyVersion },
      });

      return res.json({
        success: true,
        count: syncOutcome.syncedCount,
        keyVersion: syncOutcome.keyVersion,
        syncStatus: syncOutcome.syncStatus,
        batchCount: syncOutcome.batchCount,
        storageCollection: 'questionKeys',
      });
    } catch (storeErr) {
      if (storeErr instanceof FirestoreStoreError) {
        return res.status(storeErr.httpStatus).json({
          success: false,
          code: storeErr.code,
          message: storeErr.message,
          ...(storeErr.details ? { details: storeErr.details } : {}),
        });
      }
      throw storeErr;
    }
  }
);

// Authoritative Server-Side Grading & HMAC Result Signing Endpoint (requires Verified Student Session or Teacher/Admin Session)
app.post('/api/results/grade-and-save', async (req: Request, res: Response) => {
  const b = req.body || {};
  const authHeader = String(req.headers.authorization || '').trim();
  const hasBearer = authHeader.toLowerCase().startsWith('bearer ');
  const bearerToken = hasBearer ? authHeader.slice(7).trim() : '';

  const teacherCtx = await resolveOptionalTeacherOrFirebaseContext(req);
  const rawStudentToken = extractStudentSessionToken(req);
  const studentSession = rawStudentToken ? await verifyStudentExamSessionToken(rawStudentToken) : null;

  let firebaseUid = '';
  if (bearerToken) {
    const fbCheck = await verifyFirebaseUidBearerToken(bearerToken);
    if (fbCheck.ok) {
      firebaseUid = fbCheck.uid;
    } else if (!teacherCtx && !studentSession) {
      return res.status(fbCheck.status).json({
        success: false,
        message: fbCheck.message,
      });
    }
  }

  // Strictly require verified Student Session OR verified Teacher/Admin context (never bare anonymous UID alone)
  if (!teacherCtx && !studentSession) {
    return res.status(401).json({
      success: false,
      message: firebaseUid
        ? 'Sesi peserta ujian belum terverifikasi. Silakan masuk melalui portal peserta dengan kode akses dan token ujian.'
        : 'Autentikasi sesi peserta atau staf tidak valid untuk memproses nilai ujian.',
    });
  }

  if (teacherCtx && teacherCtx.canonicalRole === 'Pengawas') {
    return res.status(403).json({
      success: false,
      message: 'Pengawas tidak memiliki hak akses untuk mengirimkan atau memodifikasi nilai ujian.',
    });
  }

  const rawUid = String(
    firebaseUid || teacherCtx?.subjectId || studentSession?.sub || studentSession?.nisn || 'portal'
  );
  const safeUid =
    rawUid.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128) || 'anon';
  const rawExamId = String(b.examId || b.token || 'CBT_LIVE')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 32);
  const safeExamId = rawExamId.length >= 3 ? rawExamId : 'CBT_LIVE';

  let authoritativeName = String(b.studentName || 'Peserta CBT').trim().slice(0, 120) || 'Peserta CBT';
  let authoritativeCode = String(b.studentCode || b.nisn || safeUid.slice(0, 12)).trim().slice(0, 40) || '-';
  let authoritativeKelas = String(b.kelas || '-').trim().slice(0, 50) || '-';
  const targetRoom = rooms[safeExamId];

  if (teacherCtx && targetRoom && !canAccessRoom(teacherCtx, targetRoom)) {
    return res.status(403).json({
      success: false,
      message: 'Anda tidak memiliki hak akses untuk ruang ujian ini.',
    });
  }

  if (!teacherCtx && studentSession) {
    if (studentSession.token !== '*' && studentSession.token !== safeExamId) {
      return res.status(403).json({
        success: false,
        message: 'Token ujian tidak sesuai dengan sesi peserta terverifikasi.',
      });
    }
    if (safeExamId !== 'CBT_LIVE' && (!targetRoom || targetRoom.isActive === false || targetRoom.status === 'finished' || isRoomExpired(targetRoom))) {
      return res.status(403).json({
        success: false,
        message: 'Ruang ujian tidak ditemukan, sudah ditutup, sedang dijeda, atau masa berlakunya sudah berakhir.',
      });
    }
    if (targetRoom && targetRoom.waitingRoomEnabled && !targetRoom.isExamStarted) {
      return res.status(403).json({
        success: false,
        message: 'Ujian belum dimulai oleh pengawas (masih berada di Ruang Tunggu).',
      });
    }
    if (isParticipantBlockedInRoom(targetRoom, studentSession.nisn, studentSession.deviceId)) {
      return res.status(403).json({
        success: false,
        message: 'Akses ujian Anda sedang diblokir oleh pengawas akibat pelanggaran.',
      });
    }
    const sessionNisnKey = String(studentSession.nisn || '').trim().toLowerCase();
    const sessionNameKey = String(studentSession.studentName || '').trim().toLowerCase();
    const regParticipant = examParticipants.find(
      (ep) =>
        (sessionNisnKey && sessionNisnKey !== '-' && ep.nisn.trim().toLowerCase() === sessionNisnKey) ||
        (sessionNameKey && ep.name.trim().toLowerCase() === sessionNameKey)
    );
    if (regParticipant && regParticipant.status === 'Nonaktif') {
      return res.status(403).json({
        success: false,
        message: `Akun peserta "${regParticipant.name}" sedang dinonaktifkan oleh pengawas.`,
      });
    }
    if (!regParticipant) {
      if (
        !persistedOpenExamPolicy.openExamModeEnabled ||
        !persistedOpenExamPolicy.openExamAccessCodeHash ||
        !persistedOpenExamPolicy.allowedRoomTokens.includes(safeExamId) ||
        !studentSession.openExamMode ||
        studentSession.openPolicyVersion !== persistedOpenExamPolicy.policyVersion
      ) {
        return res.status(403).json({
          success: false,
          message: 'Akses peserta tidak terdaftar atau kebijakan Mode Ujian Terbuka tidak lagi berlaku.',
        });
      }
    }
    if (regParticipant?.name) authoritativeName = regParticipant.name.slice(0, 120);
    else if (studentSession.studentName) authoritativeName = studentSession.studentName.slice(0, 120);
    if (regParticipant?.nisn && regParticipant.nisn !== '-') authoritativeCode = regParticipant.nisn.slice(0, 40);
    else if (studentSession.nisn && studentSession.nisn !== '-') authoritativeCode = studentSession.nisn.slice(0, 40);
    if (regParticipant?.kelas && regParticipant.kelas !== '-') authoritativeKelas = regParticipant.kelas.slice(0, 50);
    else if (studentSession.kelas && studentSession.kelas !== '-') authoritativeKelas = studentSession.kelas.slice(0, 50);
  }

  const isGoogleFormSubmission = Boolean(b.isGoogleFormSubmission);
  if (!teacherCtx && isGoogleFormSubmission && !String(targetRoom?.googleFormUrl || '').trim()) {
    return res.status(403).json({
      success: false,
      message: 'Submission Google Form tidak valid untuk ruang CBT tanpa tautan Google Form.',
    });
  }

  const requestedIds: string[] = Array.isArray(b.questionIds)
    ? b.questionIds.map((v: unknown) => String(v || '').trim()).filter(Boolean)
    : [];

  let keyLookup;
  try {
    keyLookup = !isGoogleFormSubmission
      ? await loadAuthoritativeKeysForExam({
          examId: safeExamId,
          requestedQuestionIds: requestedIds,
        })
      : {
          examScopedEntries: [] as StoredQuestionKeyEntry[],
          unscopedRequestedEntries: [] as StoredQuestionKeyEntry[],
          foreignQuestionIds: [] as string[],
          missingKeyQuestionIds: [] as string[],
          invalidKeyQuestionIds: [] as string[],
          publicQuestionCount: 0,
          examDocTotalQuestions: 0,
          examDocExpectedMaxScore: 0,
          metaSyncStatus: 'none' as const,
          metaQuestionCount: 0,
          keyVersion: 0,
          cacheHit: false,
        };
  } catch (storeErr) {
    if (storeErr instanceof FirestoreStoreError) {
      return res.status(storeErr.httpStatus).json({
        success: false,
        code: storeErr.code,
        message: storeErr.message,
        ...(storeErr.details ? { details: storeErr.details } : {}),
      });
    }
    throw storeErr;
  }

  if (!isGoogleFormSubmission && keyLookup.foreignQuestionIds.length > 0) {
    return res.status(403).json({
      success: false,
      code: 'foreign_question_keys',
      message: `Terdapat ID soal (${keyLookup.foreignQuestionIds.slice(0, 5).join(', ')}) yang bukan milik ruang ujian ini.`,
      details: { foreignQuestionIds: keyLookup.foreignQuestionIds },
    });
  }

  if (
    !isGoogleFormSubmission &&
    (keyLookup.metaSyncStatus === 'syncing' || keyLookup.metaSyncStatus === 'failed') &&
    keyLookup.keyVersion === 0
  ) {
    return res.status(422).json({
      success: false,
      code: 'incomplete_question_keys',
      message:
        'Sinkronisasi kunci jawaban ruang ujian ini belum lengkap atau gagal di server. Penilaian ditunda hingga staf menyelesaikan sinkronisasi kunci jawaban resmi.',
      details: { metaSyncStatus: keyLookup.metaSyncStatus },
    });
  }

  if (!isGoogleFormSubmission && keyLookup.missingKeyQuestionIds.length > 0) {
    return res.status(422).json({
      success: false,
      code: 'incomplete_question_keys',
      message: `Penilaian ditolak: ${keyLookup.missingKeyQuestionIds.length} soal (${keyLookup.missingKeyQuestionIds.slice(0, 5).join(', ')}) belum memiliki kunci jawaban resmi di Firestore.`,
      details: { missingQuestionIds: keyLookup.missingKeyQuestionIds },
    });
  }

  if (!isGoogleFormSubmission && keyLookup.invalidKeyQuestionIds.length > 0) {
    return res.status(422).json({
      success: false,
      code: 'invalid_question_key_payload',
      message: `Penilaian ditolak: terdapat kunci jawaban yang belum lengkap atau tidak valid pada soal (${keyLookup.invalidKeyQuestionIds.slice(0, 5).join(', ')}).`,
      details: { invalidKeyQuestionIds: keyLookup.invalidKeyQuestionIds },
    });
  }

  const submittedAnswers: Record<string, string> =
    b.answers && typeof b.answers === 'object' && !Array.isArray(b.answers)
      ? (b.answers as Record<string, string>)
      : {};

  const matchedEntries: StoredQuestionKeyEntry[] = [];
  const seenLogicalKeys = new Set<string>();

  if (!isGoogleFormSubmission) {
    const sourceEntries =
      keyLookup.examScopedEntries.length > 0
        ? keyLookup.examScopedEntries
        : keyLookup.unscopedRequestedEntries;

    for (const entry of sourceEntries) {
      const logicalKey = `${entry.subject}|${entry.number}|${entry.correctAnswer}`;
      if (seenLogicalKeys.has(logicalKey)) continue;
      seenLogicalKeys.add(logicalKey);
      matchedEntries.push(entry);
    }

    if (!teacherCtx && matchedEntries.length === 0) {
      return res.status(422).json({
        success: false,
        code: 'incomplete_question_keys',
        message:
          'Kunci jawaban otoritatif belum tersedia di server untuk menilai ujian ini. Hubungi guru atau pengawas.',
      });
    }

    const configuredTotalQuestions = Math.max(
      Number(targetRoom?.totalQuestions) || 0,
      keyLookup.examDocTotalQuestions || 0
    );
    if (
      configuredTotalQuestions > 0 &&
      (!teacherCtx || requestedIds.length > 0) &&
      matchedEntries.length !== configuredTotalQuestions
    ) {
      return res.status(422).json({
        success: false,
        code: 'incomplete_question_keys',
        message: `Penilaian dibatalkan: jumlah kunci jawaban resmi (${matchedEntries.length}) tidak cocok dengan konfigurasi jumlah soal ujian (${configuredTotalQuestions}). Hubungi guru mapel atau admin sekolah.`,
        details: {
          availableKeyCount: matchedEntries.length,
          configuredTotalQuestions,
        },
      });
    }

    if (
      keyLookup.publicQuestionCount > 0 &&
      matchedEntries.length < keyLookup.publicQuestionCount
    ) {
      return res.status(422).json({
        success: false,
        code: 'incomplete_question_keys',
        message: `Penilaian dibatalkan: jumlah kunci jawaban (${matchedEntries.length}) kurang dari jumlah soal resmi yang dipublikasikan (${keyLookup.publicQuestionCount}).`,
        details: {
          availableKeyCount: matchedEntries.length,
          publicQuestionCount: keyLookup.publicQuestionCount,
        },
      });
    }
  }

  let totalQuestions = 0;
  let correctCount = 0;
  let earnedScore = 0;
  let maxScore = 0;

  for (const entry of matchedEntries) {
    totalQuestions += 1;
    const rawAns =
      submittedAnswers[entry.questionId] ??
      submittedAnswers[String(entry.number)] ??
      Object.entries(submittedAnswers).find(([k]) => k.endsWith(`_${entry.questionId}`))?.[1] ??
      '';
    const graded = gradeQuestionEntryOnServer(
      entry,
      typeof rawAns === 'string' ? rawAns : String(rawAns || '')
    );
    earnedScore += graded.earned;
    maxScore += graded.max;
    if (graded.correct) correctCount += 1;
  }

  if (!isGoogleFormSubmission && matchedEntries.length > 0) {
    if (totalQuestions !== matchedEntries.length || maxScore <= 0) {
      return res.status(422).json({
        success: false,
        code: 'incomplete_question_keys',
        message:
          'Penilaian dibatalkan: konfigurasi bobot nilai maksimum atau jumlah butir soal tidak valid.',
      });
    }
    const configuredMaxScore = Math.max(
      Number((targetRoom as any)?.expectedMaxScore || 0),
      keyLookup.examDocExpectedMaxScore || 0
    );
    if (configuredMaxScore > 0 && maxScore !== configuredMaxScore) {
      return res.status(422).json({
        success: false,
        code: 'incomplete_question_keys',
        message: `Penilaian dibatalkan: total nilai maksimum kunci (${maxScore}) tidak sesuai dengan konfigurasi ujian (${configuredMaxScore}).`,
        details: { computedMaxScore: maxScore, configuredMaxScore },
      });
    }
  }

  const normalizedMaxScore = maxScore > 0 ? maxScore : 100;
  const percentage =
    totalQuestions > 0 && maxScore > 0
      ? Math.min(100, Math.max(0, Math.round((earnedScore / normalizedMaxScore) * 100)))
      : 0;
  const statusKetuntasan: 'Tuntas' | 'Belum Tuntas' = percentage >= 75 ? 'Tuntas' : 'Belum Tuntas';
  const violations = Math.max(0, Math.round(Number(b.violations) || 0));

  const rawIdempotencyKey =
    typeof b.idempotencyKey === 'string'
      ? b.idempotencyKey.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128)
      : '';
  const studentIdentityKey = (
    authoritativeCode && authoritativeCode !== '-' ? authoritativeCode : safeUid
  )
    .trim()
    .toLowerCase();
  const roomPolicy = normalizeFinalScorePolicy(targetRoom?.finalScorePolicy) as AdminFinalScorePolicy;
  const devLower = String(studentSession?.deviceId || '').trim().toLowerCase();
  const nisnLower = String(authoritativeCode || '').trim().toLowerCase();
  const inMemoryUnlockMaxMs = (targetRoom?.unlockedLocks || []).reduce((maxMs, u) => {
    const devMatch = devLower && u.deviceId && u.deviceId.toLowerCase() === devLower;
    const nisnMatch = nisnLower && nisnLower !== '-' && u.nisn && u.nisn.toLowerCase() === nisnLower;
    return devMatch || nisnMatch ? Math.max(maxMs, Number(u.unlockedAt) || 0) : maxMs;
  }, 0);

  try {
    const txOutcome = await executeAtomicGradeAndSaveTransaction({
      examId: safeExamId,
      studentIdentityKey,
      uid: safeUid,
      studentCode: authoritativeCode,
      studentName: authoritativeName,
      kelas: authoritativeKelas,
      primaryAdminEmail: getEffectivePrimaryAdminEmail(),
      sharedEmails: targetRoom?.sharedEmails,
      ownerId: String(targetRoom?.ownerId || teacherCtx?.subjectId || safeUid),
      isTeacherSubmission: Boolean(teacherCtx),
      isGoogleFormSubmission,
      totalQuestions,
      correctCount,
      score: earnedScore,
      maxScore: normalizedMaxScore,
      percentage,
      statusKetuntasan,
      violations,
      gradedOnServer: true,
      ...(rawIdempotencyKey ? { idempotencyKey: rawIdempotencyKey } : {}),
      fallbackFinalScorePolicy: roomPolicy,
      studentDeviceId: studentSession?.deviceId,
      inMemoryUnlockMaxMs,
      computeSignature: computeAuthoritativeGradingSignature,
    });

    if (txOutcome.statusCode === 409) {
      return res.status(409).json({
        success: false,
        duplicate: true,
        message: txOutcome.message,
      });
    }

    if (!txOutcome.idempotentReplay && !teacherCtx && targetRoom) {
      for (const p of Object.values(targetRoom.participants)) {
        const pDev = String(p.deviceId || '').trim().toLowerCase();
        const pNisn = String(p.nisn || '').trim().toLowerCase();
        if (
          (nisnLower && nisnLower !== '-' && pNisn === nisnLower) ||
          (devLower && pDev === devLower)
        ) {
          p.score = txOutcome.effectiveResult.score;
          p.totalScore = txOutcome.effectiveResult.maxScore;
        }
      }
      schedulePersistRooms(100);
    }

    if (!txOutcome.idempotentReplay) {
      appendSecurityAuditLog({
        event: 'exam_grade_and_save',
        outcome: 'success',
        actorEmail: teacherCtx?.email,
        actorRole: teacherCtx?.canonicalRole || 'Siswa',
        actorId: authoritativeCode,
        target: safeExamId,
        ip: extractClientIp(req),
        statusCode: 200,
        details: { resultId: txOutcome.result.resultId, score: txOutcome.result.score, maxScore: txOutcome.result.maxScore },
      });
    }

    return res.status(200).json({
      success: true,
      ...(txOutcome.idempotentReplay ? { idempotentReplay: true } : {}),
      storageCollection: PRIMARY_RESULT_COLLECTION,
      keyVersion: keyLookup.keyVersion,
      result: txOutcome.result,
      effectiveResult: txOutcome.effectiveResult,
      finalScorePolicy: txOutcome.finalScorePolicy,
    });
  } catch (storeErr) {
    if (storeErr instanceof FirestoreStoreError) {
      return res.status(storeErr.httpStatus).json({
        success: false,
        code: storeErr.code,
        message: storeErr.message,
      });
    }
    throw storeErr;
  }
});

// ==========================================================
// Storage Audit, Pre-Migration Backup, Validation, Recovery & Redis Status API
// ==========================================================
app.get(
  '/api/admin/storage-redis-status',
  requireAuth,
  requirePrimaryAdmin,
  async (_req: AuthenticatedRequest, res: Response) => {
    const activeDataDir = getActiveDataDir();
    const audit = auditStorageFiles(activeDataDir);
    const redisStatus = await testRedisConnection();
    const backups = listPreMigrationBackups(activeDataDir);

    let lastMigrationVerification: unknown = null;
    try {
      const verifyFile = path.resolve(resolveBackupDir(activeDataDir), 'migration-verified.json');
      if (fs.existsSync(verifyFile)) {
        lastMigrationVerification = JSON.parse(fs.readFileSync(verifyFile, 'utf-8'));
      }
    } catch {
      lastMigrationVerification = null;
    }

    return res.json({
      success: true,
      storage: {
        ...audit,
        primaryResultCollection: PRIMARY_RESULT_COLLECTION,
        collectionMapping: LEGACY_TO_PRIMARY_COLLECTION_MAPPING,
        runtimeCounts: {
          participants: examParticipants.length,
          rooms: Object.keys(rooms).length,
          teachers: registeredTeachers.length,
          allowlistAccounts: persistedAllowlistState.accounts.length,
          primaryAdminEmail: getEffectivePrimaryAdminEmail(),
          examResults: pendingExamResults.length,
          hasGasSettings: Boolean(
            persistedGasSettings.webAppUrl ||
              persistedGasSettings.customCodeGs ||
              persistedGasSettings.updatedAt
          ),
          customCodeGsLength: persistedGasSettings.customCodeGs.length,
          openExamModeEnabled: persistedOpenExamPolicy.openExamModeEnabled,
          deviceLogins: studentDeviceLogins.length,
        },
        backups,
        lastMigrationVerification,
        firestoreAdminDiagnostics: getAdminRuntimeDiagnostics(),
      },
      redis: {
        ...redisStatus,
        failClosedInProduction: true,
        failClosedCurrentlyActive: isStrictRedisFailClosedRequired(),
      },
    });
  }
);

app.post(
  '/api/admin/storage/backup-and-validate',
  requireAuth,
  requirePrimaryAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const rateKey = `admin-storage-backup:${extractClientIp(req)}`;
    const rate = await checkAndConsumeRateLimit(rateKey, 30, 15 * 60 * 1000);
    if (!rate.allowed) {
      return sendRateLimitRejection(
        res,
        rate,
        `Terlalu banyak permintaan backup & validasi storage. Coba lagi dalam ${rate.retryAfterSec} detik.`
      );
    }

    const activeDataDir = getActiveDataDir();
    const expectedPrimaryEmail = getEffectivePrimaryAdminEmail().trim().toLowerCase();
    if (
      !expectedPrimaryEmail ||
      !expectedPrimaryEmail.includes('@') ||
      expectedPrimaryEmail === LEGACY_REMOVED_PRIMARY_ADMIN_EMAIL
    ) {
      return res.status(422).json({
        success: false,
        validationPassed: false,
        message: 'Email Admin Utama belum valid atau masih merujuk akun lama yang dicabut.',
      });
    }

    try {
      const manifest = createPreMigrationBackup(activeDataDir, {
        projectId: FIREBASE_PROJECT_ID,
        databaseId: FIREBASE_DATABASE_ID,
        exportedByEmail: req.authContext?.email || req.teacherUser?.email || expectedPrimaryEmail,
      });
      const effectiveParticipants =
        examParticipants.length > 0 ? examParticipants : loadPersistedParticipants();
      const effectiveRooms =
        Object.keys(rooms).length > 0 ? Object.values(rooms) : Object.values(loadPersistedRoomsState().rooms);
      const effectiveResults =
        pendingExamResults.length > 0 ? pendingExamResults : loadPendingExamResultsState().results;
      const effectiveTeachers =
        registeredTeachers.length > 0 ? registeredTeachers : loadPersistedTeachers();

      const sanitizedMigrationData = {
        participants: effectiveParticipants.map((p) => ({
          id: p.id,
          name: p.name,
          nisn: p.nisn,
          absen: p.absen || '',
          kelas: p.kelas || '-',
          ruang: p.ruang || '',
          sesi: p.sesi || '',
          roomNumber: p.roomNumber || p.ruang || '',
          email: p.email || '',
          gender: p.gender || '',
          status: p.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
          accessCode: p.accessCode || '',
          createdAt: p.createdAt,
          source: p.source === 'excel' ? 'excel' : 'manual',
        })),
        rooms: effectiveRooms.map((r) => ({
          token: r.token,
          quizId: r.quizId,
          quizTitle: r.title,
          subject: r.subject,
          grade: r.grade,
          totalQuestions: r.totalQuestions,
          durationMinutes: r.durationMinutes,
          maxViolations: r.maxViolations,
          waitingRoomEnabled: Boolean(r.waitingRoomEnabled),
          isExamStarted: Boolean(r.isExamStarted),
          isActive: r.isActive !== false,
          expiryDateTime: r.expiryDateTime || '',
          googleFormUrl: r.googleFormUrl || '',
          googleFormEditUrl: r.googleFormEditUrl || '',
          driveFolderUrl: r.driveFolderUrl || '',
          createdAt: r.createdAt || Date.now(),
        })),
        gasSettings: {
          webAppUrl: persistedGasSettings.webAppUrl || '',
          guruName: persistedGasSettings.guruName || 'Guru',
          shuffleQuestions: Boolean(persistedGasSettings.shuffleQuestions),
          shuffleOptions: Boolean(persistedGasSettings.shuffleOptions),
          customCodeGs: persistedGasSettings.customCodeGs || '',
          hasApiSecret: Boolean(persistedGasSettings.apiSecret),
          hasSettingsPassword: Boolean(persistedGasSettings.settingsPasswordHash),
        },
        allowlist: {
          primaryAdminEmail: expectedPrimaryEmail,
          allowlistEnabled: Boolean(persistedAllowlistState.allowlistEnabled),
          accounts: persistedAllowlistState.accounts.map((a) => ({
            id: a.id,
            email: a.email,
            displayName: a.displayName,
            role: a.role,
            isActive: a.isActive !== false,
          })),
        },
        teachers: effectiveTeachers.map((t) => sanitizeTeacher(t)),
        examResults: effectiveResults,
      };

      return res.json({
        success: true,
        validationPassed: true,
        backup: {
          schemaVersion: manifest.schemaVersion,
          backupId: manifest.backupId,
          backupFileName: manifest.backupFileName,
          createdAt: manifest.createdAt,
          secretsSanitized: manifest.secretsSanitized,
          sha256: manifest.sha256,
          sourceIdentity: manifest.sourceIdentity,
          manifest: manifest.manifest,
          filesIncluded: manifest.filesIncluded,
          expectedCounts: manifest.expectedCounts,
        },
        migrationData: sanitizedMigrationData,
      });
    } catch (err: any) {
      return res.status(400).json({
        success: false,
        validationPassed: false,
        message: err?.message || 'Gagal membuat backup pra-migrasi dan memvalidasi data JSON.',
      });
    }
  }
);

app.post(
  '/api/admin/storage/verify-migration',
  requireAuth,
  requirePrimaryAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const rateKey = `admin-storage-verify:${extractClientIp(req)}`;
    const rate = await checkAndConsumeRateLimit(rateKey, 30, 15 * 60 * 1000);
    if (!rate.allowed) {
      return sendRateLimitRejection(
        res,
        rate,
        `Terlalu banyak permintaan verifikasi migrasi. Coba lagi dalam ${rate.retryAfterSec} detik.`
      );
    }

    const activeDataDir = getActiveDataDir();
    const body = req.body && typeof req.body === 'object' ? req.body : {};

    const expectedPrimaryEmail = getEffectivePrimaryAdminEmail().trim().toLowerCase();
    const effectiveParticipants =
      examParticipants.length > 0 ? examParticipants : loadPersistedParticipants();
    const effectiveRooms =
      Object.keys(rooms).length > 0
        ? Object.values(rooms)
        : Object.values(loadPersistedRoomsState().rooms);
    const effectiveTeachers =
      registeredTeachers.length > 0 ? registeredTeachers : loadPersistedTeachers();
    const legacyBufferedResults =
      pendingExamResults.length > 0 ? pendingExamResults : loadPendingExamResultsState().results;
    const mergedExpectedResultsMap = new Map<
      string,
      { id: string; token: string; studentName: string; nisn: string; score?: number; maxScore?: number }
    >();
    try {
      const fsUnified = await listUnifiedResultsFromFirestore({
        roomPolicyLookup: (examId) => normalizeFinalScorePolicy(rooms[examId]?.finalScorePolicy),
      });
      for (const er of fsUnified.results) {
        mergedExpectedResultsMap.set(er.id, {
          id: er.id,
          token: er.token,
          studentName: er.studentName,
          nisn: er.nisn,
          score: typeof er.score === 'number' ? er.score : undefined,
          maxScore: typeof er.maxScore === 'number' ? er.maxScore : undefined,
        });
      }
    } catch {
      // Fallback safely to local buffered results if Admin SDK IAM isn't active in current environment
    }
    for (const er of legacyBufferedResults) {
      if (!mergedExpectedResultsMap.has(er.id)) {
        mergedExpectedResultsMap.set(er.id, {
          id: er.id,
          token: er.token,
          studentName: er.studentName,
          nisn: er.nisn,
          score: typeof er.score === 'number' ? er.score : undefined,
          maxScore: typeof er.maxScore === 'number' ? er.maxScore : undefined,
        });
      }
    }
    const effectiveResults = Array.from(mergedExpectedResultsMap.values());
    const hasLocalGas = Boolean(
      persistedGasSettings.webAppUrl || persistedGasSettings.customCodeGs
    );

    const expectedSummaryCounts = {
      participants: effectiveParticipants.length,
      rooms: effectiveRooms.length,
      hasGasSettings: hasLocalGas,
      allowlistAccounts: persistedAllowlistState.accounts.filter(
        (a) => String(a.email || '').trim().toLowerCase() !== LEGACY_REMOVED_PRIMARY_ADMIN_EMAIL
      ).length,
      teachers: effectiveTeachers.length,
      examResults: effectiveResults.length,
      primaryAdminEmail: expectedPrimaryEmail,
    };

    const verifyFile = path.resolve(resolveBackupDir(activeDataDir), 'migration-verified.json');
    const invalidateStaleReceipt = () => {
      try {
        if (fs.existsSync(verifyFile)) {
          fs.unlinkSync(verifyFile);
        }
      } catch {
        // Ignore cleanup failure
      }
    };

    const buildFailurePayload = (reason: string, code?: string, extra?: Record<string, unknown>) => ({
      success: false,
      status: 'NOT VERIFIED' as const,
      verified: false,
      verificationSource: 'firestore_server_rest' as const,
      ...(code ? { code } : {}),
      verificationReport: buildFailedMigrationReport({
        reason,
        expected: expectedSummaryCounts,
        projectId: FIREBASE_PROJECT_ID,
        databaseId: FIREBASE_DATABASE_ID,
        verifiedByEmail: req.authContext?.email || undefined,
        activeDataDir,
      }),
      message: reason,
      ...extra,
    });

    // Zero-trust: NEVER accept browser-supplied firestoreCounts. Always verify directly against Cloud Firestore REST API using verified Primary Admin Firebase ID token.
    let firebaseToken = '';
    const authHeader = String(req.headers.authorization || '').trim();
    if (authHeader.toLowerCase().startsWith('bearer ')) {
      const bearer = authHeader.slice(7).trim();
      if (bearer && !isHs256Jwt(bearer)) {
        firebaseToken = bearer;
      }
    }
    if (!firebaseToken && typeof body.firebaseIdToken === 'string' && body.firebaseIdToken.trim()) {
      const candidate = body.firebaseIdToken.trim();
      if (!isHs256Jwt(candidate)) {
        firebaseToken = candidate;
      }
    }

    if (!firebaseToken) {
      invalidateStaleReceipt();
      return res.status(401).json(
        buildFailurePayload(
          'Diperlukan Firebase Authentication ID Token Admin Utama yang valid agar server dapat memverifikasi Cloud Firestore secara langsung.',
          'firebase_auth_required'
        )
      );
    }

    const verifyTokenFn = storageVerifyFirebaseTokenForTest ?? activeVerifyFirebaseBootstrapToken;
    const fbIdentity = await verifyTokenFn(firebaseToken);
    if (!fbIdentity.ok) {
      invalidateStaleReceipt();
      return res.status(fbIdentity.status).json(
        buildFailurePayload(fbIdentity.message, 'firebase_auth_invalid')
      );
    }

    if (fbIdentity.emailVerified !== true) {
      invalidateStaleReceipt();
      return res.status(403).json(
        buildFailurePayload(
          'Akun Google Firebase Admin Utama harus memiliki status email_verified yang terkonfirmasi.',
          'firebase_email_unverified'
        )
      );
    }

    if (
      !expectedPrimaryEmail ||
      !expectedPrimaryEmail.includes('@') ||
      expectedPrimaryEmail === LEGACY_REMOVED_PRIMARY_ADMIN_EMAIL
    ) {
      invalidateStaleReceipt();
      return res.status(422).json(
        buildFailurePayload(
          'Email Admin Utama server kosong atau tidak valid.',
          'invalid_primary_admin_email'
        )
      );
    }

    if (
      fbIdentity.email.toLowerCase() !== String(req.authContext?.email || '').toLowerCase() ||
      !isPrimaryAdminEmail(fbIdentity.email)
    ) {
      invalidateStaleReceipt();
      return res.status(403).json(
        buildFailurePayload(
          'Identitas token Firebase tidak cocok dengan Email Administrator Utama yang aktif.',
          'primary_admin_identity_mismatch'
        )
      );
    }

    const directResult = await verifyFirestoreMigrationFromServer({
      projectId: FIREBASE_PROJECT_ID,
      databaseId: FIREBASE_DATABASE_ID,
      firebaseIdToken: firebaseToken,
      verifiedByEmail: fbIdentity.email,
      activeDataDir,
      firestoreBaseUrlOverride: storageFirestoreBaseUrlOverrideForTest,
      expected: {
        primaryAdminEmail: expectedPrimaryEmail,
        participants: effectiveParticipants.map((p) => ({
          id: p.id,
          name: p.name,
          nisn: p.nisn,
          kelas: p.kelas,
          status: p.status,
        })),
        rooms: effectiveRooms.map((r) => ({
          token: r.token,
          title: r.title,
        })),
        teachers: effectiveTeachers.map((t) => ({
          id: t.id,
          email: t.email,
          role: t.role,
        })),
        allowlistAccounts: persistedAllowlistState.accounts.map((a) => ({
          id: a.id,
          email: a.email,
          role: a.role,
          isActive: a.isActive !== false,
        })),
        examResults: effectiveResults.map((er) => ({
          id: er.id,
          token: er.token,
          studentName: er.studentName,
          nisn: er.nisn,
          score: typeof er.score === 'number' ? er.score : undefined,
          maxScore: typeof er.maxScore === 'number' ? er.maxScore : undefined,
        })),
        gasSettings: {
          hasSettings: hasLocalGas,
          webAppUrl: persistedGasSettings.webAppUrl || '',
          guruName: persistedGasSettings.guruName || 'Guru',
          customCodeGs: persistedGasSettings.customCodeGs || '',
        },
      },
    });

    if (!directResult.ok) {
      invalidateStaleReceipt();
      return res.status(directResult.httpStatus).json({
        success: false,
        status: 'NOT VERIFIED',
        verified: false,
        verificationSource: 'firestore_server_rest',
        code: directResult.reason,
        verificationReport: directResult.verificationReport,
        message: directResult.message,
      });
    }

    if (!directResult.verification.verified) {
      invalidateStaleReceipt();
      return res.status(422).json({
        success: false,
        ...directResult.verification,
        firestoreReadback: directResult.firestoreReadback,
        verifiedByEmail: fbIdentity.email,
        message: `Verifikasi pasca-migrasi langsung dari Cloud Firestore belum lolos: ${directResult.verification.mismatches.join(' ')}`,
      });
    }

    try {
      const backupDir = resolveBackupDir(activeDataDir);
      if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
      writeFileAtomically(
        verifyFile,
        JSON.stringify(
          {
            ...directResult.verification,
            firestoreReadback: directResult.firestoreReadback,
            verifiedByEmail: fbIdentity.email,
            verifiedByUid: fbIdentity.uid,
            backupId: typeof body.backupId === 'string' ? body.backupId : undefined,
          },
          null,
          2
        )
      );
    } catch (err) {
      console.warn('Could not write migration verification receipt:', err);
    }

    return res.json({
      success: true,
      ...directResult.verification,
      firestoreReadback: directResult.firestoreReadback,
      verifiedByEmail: fbIdentity.email,
      message:
        'Seluruh dokumen, identitas peserta/ruang/guru/allowlist/nilai, konfigurasi GAS, dan Email Admin Utama di Cloud Firestore terverifikasi cocok langsung dari server.',
    });
  }
);

app.post(
  '/api/admin/storage/hydrate-from-cloud',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah'),
  async (req: AuthenticatedRequest, res: Response) => {
    const rateKey = `admin-storage-hydrate:${extractClientIp(req)}`;
    const rate = await checkAndConsumeRateLimit(rateKey, 60, 15 * 60 * 1000);
    if (!rate.allowed) {
      return sendRateLimitRejection(
        res,
        rate,
        `Terlalu banyak permintaan pemulihan cache server. Coba lagi dalam ${rate.retryAfterSec} detik.`
      );
    }

    const ctx = req.authContext!;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    let sourceParticipants = Array.isArray(body.participants) ? body.participants : undefined;
    let sourceRooms = Array.isArray(body.rooms) ? body.rooms : undefined;
    let sourceResults = Array.isArray(body.examResults) ? body.examResults : undefined;
    let sourceTeachers = Array.isArray(body.teachers) ? body.teachers : undefined;
    let sourceGas = body.gasSettings && typeof body.gasSettings === 'object' ? body.gasSettings : undefined;
    let sourceAllowlist = body.allowlist && typeof body.allowlist === 'object' ? body.allowlist : undefined;
    let sourceQuestionKeys =
      body.questionKeys && typeof body.questionKeys === 'object' && !Array.isArray(body.questionKeys)
        ? (body.questionKeys as Record<string, any>)
        : undefined;
    const sourceOpenExamPolicy =
      body.openExamPolicy && typeof body.openExamPolicy === 'object' && !Array.isArray(body.openExamPolicy)
        ? (body.openExamPolicy as Record<string, any>)
        : undefined;

    if (body.fetchFromFirestore === true) {
      let firebaseToken = '';
      const authHeader = String(req.headers.authorization || '').trim();
      if (authHeader.toLowerCase().startsWith('bearer ')) {
        const bearer = authHeader.slice(7).trim();
        if (bearer && !isHs256Jwt(bearer)) firebaseToken = bearer;
      }
      if (!firebaseToken && typeof body.firebaseIdToken === 'string' && !isHs256Jwt(body.firebaseIdToken.trim())) {
        firebaseToken = body.firebaseIdToken.trim();
      }
      if (!firebaseToken) {
        return res.status(401).json({
          success: false,
          code: 'firebase_auth_required',
          message: 'Diperlukan token Firebase Authentication untuk menarik data langsung dari Cloud Firestore.',
        });
      }
      const verifyTokenFn = storageVerifyFirebaseTokenForTest ?? activeVerifyFirebaseBootstrapToken;
      const fbIdentity = await verifyTokenFn(firebaseToken);
      if (!fbIdentity.ok) {
        return res.status(fbIdentity.status).json({ success: false, message: fbIdentity.message });
      }
      const fetched = await fetchFirestoreHydrationDataFromServer({
        projectId: FIREBASE_PROJECT_ID,
        databaseId: FIREBASE_DATABASE_ID,
        firebaseIdToken: firebaseToken,
        primaryAdminEmail: getEffectivePrimaryAdminEmail(),
        firestoreBaseUrlOverride: storageFirestoreBaseUrlOverrideForTest,
      });
      if (!fetched.ok) {
        return res.status(fetched.status).json({ success: false, message: fetched.message });
      }
      sourceParticipants = fetched.participants;
      sourceRooms = fetched.rooms;
      sourceResults = fetched.examResults;
      sourceTeachers = fetched.teachers;
      sourceGas = fetched.gasSettings ?? sourceGas;
      sourceAllowlist = fetched.allowlist ?? sourceAllowlist;
      if (fetched.questionKeys && Object.keys(fetched.questionKeys).length > 0) {
        sourceQuestionKeys = fetched.questionKeys;
      }
    }

    const stats = {
      participantsAdded: 0,
      roomsAdded: 0,
      examResultsAdded: 0,
      teachersAdded: 0,
      gasSettingsHydrated: false,
      allowlistAccountsAdded: 0,
      questionKeysAdded: 0,
      openExamPolicyUpdated: false,
    };

    // 1. Non-destructive merge of participants
    if (Array.isArray(sourceParticipants)) {
      const existingIds = new Set(examParticipants.map((p) => p.id));
      const existingNisns = new Set(
        examParticipants
          .filter((p) => p.nisn && p.nisn !== '-')
          .map((p) => p.nisn.trim().toLowerCase())
      );
      let changed = false;
      for (const raw of sourceParticipants) {
        if (!raw || typeof raw !== 'object') continue;
        const cleanName = String(raw.name || '').trim();
        const cleanNisn = String(raw.nisn || '-').trim() || '-';
        if (!cleanName) continue;
        const id = String(raw.id || `std-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
        const lowerNisn = cleanNisn !== '-' ? cleanNisn.toLowerCase() : '';
        if (existingIds.has(id) || (lowerNisn && existingNisns.has(lowerNisn))) {
          continue;
        }
        existingIds.add(id);
        if (lowerNisn) existingNisns.add(lowerNisn);
        const resolvedRoom = String(raw.roomNumber || raw.ruang || '').trim();
        examParticipants.push({
          id,
          name: cleanName,
          nisn: cleanNisn,
          absen: String(raw.absen || '').trim(),
          kelas: String(raw.kelas || '-').trim() || '-',
          ruang: String(raw.ruang || resolvedRoom).trim(),
          sesi: String(raw.sesi || '').trim(),
          roomNumber: resolvedRoom,
          email: String(raw.email || '').trim(),
          gender: raw.gender === 'L' || raw.gender === 'P' ? raw.gender : '',
          status: raw.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
          createdAt: String(raw.createdAt || new Date().toISOString()),
          source: raw.source === 'excel' ? 'excel' : 'manual',
          accessCode: normalizeParticipantAccessCode(raw.accessCode) || generateParticipantAccessCode(),
        });
        stats.participantsAdded += 1;
        changed = true;
      }
      if (changed) persistParticipantsNow();
    }

    // 2. Non-destructive merge of rooms
    if (Array.isArray(sourceRooms)) {
      let changed = false;
      for (const item of sourceRooms) {
        if (!item || typeof item !== 'object' || !item.token) continue;
        const tok = String(item.token).trim().toUpperCase();
        if (!tok || rooms[tok]) continue;
        const dur =
          item.durationMinutes !== undefined && Number.isFinite(Number(item.durationMinutes))
            ? Math.max(0, Number(item.durationMinutes))
            : 90;
        rooms[tok] = {
          token: tok,
          quizId: String(item.quizId || 'quiz-' + tok),
          ownerId: ctx.subjectId,
          ownerEmail: ctx.email,
          sharedEmails: [],
          status: 'active',
          title: String(item.quizTitle || item.title || 'Ujian CBT'),
          subject: String(item.subject || 'Umum'),
          grade: String(item.grade || 'SMP'),
          totalQuestions: Math.max(0, Number(item.totalQuestions) || 0),
          durationMinutes: dur,
          remainingSeconds: dur * 60,
          maxViolations: Math.max(1, Number(item.maxViolations) || 3),
          waitingRoomEnabled: Boolean(item.waitingRoomEnabled),
          isExamStarted:
            item.isExamStarted !== undefined
              ? Boolean(item.isExamStarted)
              : !Boolean(item.waitingRoomEnabled),
          isActive: item.isActive !== undefined ? Boolean(item.isActive) : true,
          expiryDateTime: item.expiryDateTime ? String(item.expiryDateTime) : '',
          googleFormUrl: String(item.googleFormUrl || ''),
          googleFormEditUrl: String(item.googleFormEditUrl || ''),
          driveFolderUrl: String(item.driveFolderUrl || 'https://drive.google.com'),
          createdAt: Number(item.createdAt) || Date.now(),
          participants: {},
          completedLocks: [],
          unlockedLocks: [],
          lastBroadcastAlert: null,
        };
        stats.roomsAdded += 1;
        changed = true;
      }
      if (changed) persistRoomsNow();
    }

    // 3. Non-destructive merge of examResults
    if (Array.isArray(sourceResults)) {
      const existingResultIds = new Set(pendingExamResults.map((r) => r.id));
      let changed = false;
      for (const r of sourceResults) {
        if (!r || typeof r !== 'object' || !r.id || !r.studentName || !r.token) continue;
        const cleanId = String(r.id).trim();
        if (existingResultIds.has(cleanId)) continue;
        existingResultIds.add(cleanId);
        const maxScore = Math.max(1, Number(r.maxScore) || 100);
        const score = Math.max(0, Number(r.score) || 0);
        const percentage = Number.isFinite(Number(r.percentage))
          ? Math.min(100, Math.max(0, Number(r.percentage)))
          : Math.round((score / maxScore) * 100);
        pendingExamResults.push({
          id: cleanId,
          studentName: String(r.studentName).trim().slice(0, 120),
          nisn: String(r.nisn || '-').trim().slice(0, 40) || '-',
          kelas: String(r.kelas || '-').trim().slice(0, 40) || '-',
          token: String(r.token).trim().toUpperCase().slice(0, 40),
          score,
          maxScore,
          percentage,
          statusKetuntasan: r.statusKetuntasan === 'Tuntas' ? 'Tuntas' : 'Belum Tuntas',
          submittedAt: String(r.submittedAt || new Date().toISOString()).slice(0, 80),
          violations: Math.max(0, Math.round(Number(r.violations) || 0)),
          ...(r.absen ? { absen: String(r.absen).trim().slice(0, 30) } : {}),
          ...(r.email ? { email: String(r.email).trim().slice(0, 160) } : {}),
          ...(r.formId ? { formId: String(r.formId).trim().slice(0, 160) } : {}),
          ...(r.formTitle ? { formTitle: String(r.formTitle).trim().slice(0, 180) } : {}),
          ...(Number.isFinite(Number(r.submittedTimestamp))
            ? { submittedTimestamp: Math.round(Number(r.submittedTimestamp)) }
            : {}),
        });
        stats.examResultsAdded += 1;
        changed = true;
      }
      if (changed) persistPendingExamResultsNow();
    }

    // 4. Primary-Admin-only non-destructive GAS & allowlist hydration when server state is empty after restart
    if (ctx.isPrimaryAdmin) {
      if (
        sourceGas &&
        typeof sourceGas === 'object' &&
        !persistedGasSettings.webAppUrl &&
        !persistedGasSettings.customCodeGs
      ) {
        const gs = sourceGas as Record<string, unknown>;
        const nextUrl = typeof gs.webAppUrl === 'string' ? gs.webAppUrl.trim() : '';
        const nextCode = typeof gs.customCodeGs === 'string' ? gs.customCodeGs : '';
        if (nextUrl || nextCode) {
          savePersistedGasSettings({
            ...persistedGasSettings,
            webAppUrl: nextUrl || persistedGasSettings.webAppUrl,
            guruName:
              typeof gs.guruName === 'string' && gs.guruName.trim()
                ? gs.guruName.trim()
                : persistedGasSettings.guruName,
            shuffleQuestions:
              typeof gs.shuffleQuestions === 'boolean'
                ? gs.shuffleQuestions
                : persistedGasSettings.shuffleQuestions,
            shuffleOptions:
              typeof gs.shuffleOptions === 'boolean'
                ? gs.shuffleOptions
                : persistedGasSettings.shuffleOptions,
            customCodeGs: nextCode || persistedGasSettings.customCodeGs,
            updatedAt: persistedGasSettings.updatedAt || new Date().toISOString(),
          });
          stats.gasSettingsHydrated = true;
        }
      }

      if (sourceAllowlist && typeof sourceAllowlist === 'object' && Array.isArray(sourceAllowlist.accounts)) {
        const existingEmails = new Set(
          persistedAllowlistState.accounts.map((a) => a.email.toLowerCase())
        );
        const addedAccounts: ServerAllowlistAccountEntry[] = [];
        for (const acc of sourceAllowlist.accounts) {
          if (!acc || typeof acc !== 'object' || !acc.email) continue;
          const cleanEmail = String(acc.email).trim().toLowerCase();
          if (
            !cleanEmail ||
            !cleanEmail.includes('@') ||
            cleanEmail === LEGACY_REMOVED_PRIMARY_ADMIN_EMAIL ||
            existingEmails.has(cleanEmail)
          ) {
            continue;
          }
          existingEmails.add(cleanEmail);
          addedAccounts.push({
            id: String(acc.id || cleanEmail.replace(/[^a-z0-9_-]/g, '_')),
            email: cleanEmail,
            displayName: String(acc.displayName || cleanEmail).trim(),
            role: normalizeLegacyOrValidRole(acc.role, cleanEmail),
            isActive: acc.isActive !== false,
            tokenVersion: 1,
            updatedAt: new Date().toISOString(),
          });
        }
        if (addedAccounts.length > 0) {
          persistedAllowlistState = {
            ...persistedAllowlistState,
            allowlistEnabled:
              typeof sourceAllowlist.allowlistEnabled === 'boolean'
                ? sourceAllowlist.allowlistEnabled
                : persistedAllowlistState.allowlistEnabled,
            accounts: [...persistedAllowlistState.accounts, ...addedAccounts],
            updatedAt: new Date().toISOString(),
          };
          persistAllowlistNow();
          stats.allowlistAccountsAdded = addedAccounts.length;
        }
      }

      if (Array.isArray(sourceTeachers)) {
        const existingTeacherEmails = new Set(
          registeredTeachers.map((t) => t.email.trim().toLowerCase())
        );
        let teachersChanged = false;
        for (const item of sourceTeachers) {
          if (!item || typeof item !== 'object' || !item.email || !item.name) continue;
          const cleanEmail = String(item.email).trim().toLowerCase();
          if (
            !cleanEmail ||
            !cleanEmail.includes('@') ||
            cleanEmail === LEGACY_REMOVED_PRIMARY_ADMIN_EMAIL ||
            existingTeacherEmails.has(cleanEmail)
          ) {
            continue;
          }
          const resolvedRole: TeacherRole = normalizeLegacyOrValidRole(item.role, cleanEmail);
          if (!ctx.isPrimaryAdmin && (resolvedRole === 'Admin Sekolah' || isPrimaryAdminEmail(cleanEmail))) {
            continue;
          }
          existingTeacherEmails.add(cleanEmail);
          const resolvedIsActive = item.status === 'Nonaktif' || item.isActive === false ? false : true;
          registeredTeachers.push({
            id: String(item.id || 'teacher-' + crypto.randomUUID()),
            name: String(item.name).trim(),
            email: cleanEmail,
            passwordHash: hashPassword(crypto.randomBytes(32).toString('hex'), MIN_TEACHER_PASSWORD_LENGTH),
            subject: item.subject ? String(item.subject).trim() : '',
            school: item.school ? String(item.school).trim() : '',
            role: resolvedRole,
            status: resolvedIsActive ? 'Aktif' : 'Nonaktif',
            isActive: resolvedIsActive,
            tokenVersion: 1,
            lastPasswordChangedAt: new Date().toISOString(),
            createdAt: String(item.createdAt || new Date().toISOString()),
            source: item.source === 'portal_daftar' ? 'portal_daftar' : 'pengaturan',
            passwordSet: false,
          });
          stats.teachersAdded += 1;
          teachersChanged = true;
        }
        if (teachersChanged) persistTeachersNow();
        let hydratedAllowlistChanged = false;
        for (const t of registeredTeachers) {
          if (ensureTeacherInAllowlist(t)) hydratedAllowlistChanged = true;
        }
        if (hydratedAllowlistChanged) persistAllowlistNow();
      }
      if (sourceQuestionKeys && typeof sourceQuestionKeys === 'object') {
        let keysChanged = false;
        for (const [rawQId, rawEntry] of Object.entries(sourceQuestionKeys)) {
          if (!rawEntry || typeof rawEntry !== 'object') continue;
          const cleanId = String((rawEntry as any).questionId || rawQId || '').trim();
          if (!cleanId || persistedQuestionKeys[cleanId]) continue;
          const entryType = String((rawEntry as any).type || 'pilihan_ganda');
          const safeType: StoredQuestionKeyEntry['type'] =
            entryType === 'pgk_mcma' ||
            entryType === 'pgk_kategori' ||
            entryType === 'isian' ||
            entryType === 'uraian'
              ? entryType
              : 'pilihan_ganda';
          persistedQuestionKeys[cleanId] = {
            questionId: cleanId,
            ...((rawEntry as any).examId ? { examId: String((rawEntry as any).examId).trim().toUpperCase() } : {}),
            subject: String((rawEntry as any).subject || 'Umum').trim(),
            grade: String((rawEntry as any).grade || 'SMP').trim(),
            number: Math.max(1, Number((rawEntry as any).number) || 1),
            type: safeType,
            options: Array.isArray((rawEntry as any).options) ? (rawEntry as any).options : [],
            categoryLabels: Array.isArray((rawEntry as any).categoryLabels)
              ? (rawEntry as any).categoryLabels.map((c: unknown) => String(c || ''))
              : [],
            statements: Array.isArray((rawEntry as any).statements) ? (rawEntry as any).statements : [],
            correctAnswer: String((rawEntry as any).correctAnswer || ''),
            points: Number.isFinite(Number((rawEntry as any).points)) ? Math.max(0, Number((rawEntry as any).points)) : 10,
            updatedAt: String((rawEntry as any).updatedAt || new Date().toISOString()),
          };
          stats.questionKeysAdded += 1;
          keysChanged = true;
        }
        if (keysChanged) persistQuestionKeysNow();
      }

      if (sourceOpenExamPolicy && persistedOpenExamPolicy.allowedRoomTokens.length === 0) {
        const incomingTokens: string[] = Array.isArray(sourceOpenExamPolicy.allowedRoomTokens)
          ? Array.from(
              new Set<string>(
                sourceOpenExamPolicy.allowedRoomTokens
                  .map((t: unknown) => String(t || '').trim().toUpperCase())
                  .filter(Boolean)
              )
            )
          : [];
        if (incomingTokens.length > 0) {
          savePersistedOpenExamPolicy({
            ...persistedOpenExamPolicy,
            allowedRoomTokens: incomingTokens,
            policyVersion:
              typeof sourceOpenExamPolicy.policyVersion === 'number' && sourceOpenExamPolicy.policyVersion >= 1
                ? Math.floor(sourceOpenExamPolicy.policyVersion)
                : persistedOpenExamPolicy.policyVersion,
            updatedAt: new Date().toISOString(),
            updatedByEmail: ctx.email,
          });
          stats.openExamPolicyUpdated = true;
        }
      }
    }

    return res.json({
      success: true,
      stats,
      counts: {
        participants: examParticipants.length,
        rooms: Object.keys(rooms).length,
        examResults: pendingExamResults.length,
        teachers: registeredTeachers.length,
        allowlistAccounts: persistedAllowlistState.accounts.length,
        questionKeys: Object.keys(persistedQuestionKeys).length,
      },
    });
  }
);

app.get(
  '/api/admin/storage/backups/:fileName',
  requireAuth,
  requirePrimaryAdmin,
  (req: AuthenticatedRequest, res: Response) => {
    const activeDataDir = getActiveDataDir();
    const rawFileName = String(req.params.fileName || '').trim();
    try {
      const verified = readVerifiedBackupBundle(activeDataDir, rawFileName);
      res.setHeader('Cache-Control', 'no-store, private');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${path.basename(verified.backupFilePath)}"`);
      return res.send(verified.rawText);
    } catch (err: any) {
      const msg = String(err?.message || '');
      const status = msg.includes('tidak ditemukan') ? 404 : 400;
      return res.status(status).json({
        success: false,
        message: msg || 'Gagal mengunduh file backup server.',
      });
    }
  }
);

app.post(
  '/api/admin/storage/restore',
  requireAuth,
  requirePrimaryAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const rateKey = `admin-storage-restore:${extractClientIp(req)}`;
    const rate = await checkAndConsumeRateLimit(rateKey, 20, 15 * 60 * 1000);
    if (!rate.allowed) {
      return sendRateLimitRejection(
        res,
        rate,
        `Terlalu banyak permintaan pemulihan backup. Coba lagi dalam ${rate.retryAfterSec} detik.`
      );
    }

    const activeDataDir = getActiveDataDir();
    const rawFileName = String(req.body?.backupFileName || '').trim();
    const uploadedBundle =
      req.body?.backupBundle && typeof req.body.backupBundle === 'object'
        ? req.body.backupBundle
        : null;

    let parsed: Record<string, any> | null = null;
    let restoredFromLabel = rawFileName;

    try {
      if (rawFileName) {
        const verified = readVerifiedBackupBundle(activeDataDir, rawFileName);
        parsed = verified.parsed;
      } else if (uploadedBundle) {
        verifyBackupBundleIntegrity(uploadedBundle as Record<string, any>);
        parsed = uploadedBundle as Record<string, any>;
        restoredFromLabel = String(uploadedBundle.backupId || 'uploaded-bundle');
      } else {
        return res.status(400).json({
          success: false,
          message: 'Sertakan nama file backup server atau bundel backup SHA-256 yang valid.',
        });
      }

      // Create safety snapshot before restoring
      const safetyBackup = createPreMigrationBackup(activeDataDir, {
        projectId: FIREBASE_PROJECT_ID,
        databaseId: FIREBASE_DATABASE_ID,
        exportedByEmail:
          req.authContext?.email || req.teacherUser?.email || getEffectivePrimaryAdminEmail(),
      });

      const filesMap = parsed.files as Record<string, any>;
      if (filesMap['.soalpintar-participants.json']?.participants) {
        const incoming = filesMap['.soalpintar-participants.json'].participants;
        if (Array.isArray(incoming)) {
          const prevCodeById = new Map<string, string>();
          const prevCodeByNisn = new Map<string, string>();
          for (const prev of examParticipants) {
            const norm = normalizeParticipantAccessCode(prev.accessCode);
            if (!norm) continue;
            if (prev.id) prevCodeById.set(String(prev.id), norm);
            const nisnKey = String(prev.nisn || '').trim().toLowerCase();
            if (nisnKey && nisnKey !== '-') prevCodeByNisn.set(nisnKey, norm);
          }
          examParticipants.length = 0;
          for (let i = 0; i < incoming.length; i += 1) {
            const p = incoming[i];
            if (!p || !p.name) continue;
            const { hasAccessCode: _dropAccessFlag, ...cleanParticipant } = p;
            const pid = String(p.id || `std-${Date.now()}-${i}`);
            const nisnKey = String(p.nisn || '-').trim().toLowerCase();
            const resolvedCode =
              normalizeParticipantAccessCode(p.accessCode) ||
              prevCodeById.get(pid) ||
              (nisnKey !== '-' ? prevCodeByNisn.get(nisnKey) : undefined) ||
              generateParticipantAccessCode();
            examParticipants.push({
              ...cleanParticipant,
              id: pid,
              name: String(p.name).trim(),
              nisn: String(p.nisn || '-').trim() || '-',
              kelas: String(p.kelas || '-').trim() || '-',
              status: p.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
              accessCode: resolvedCode,
            });
          }
          persistParticipantsNow();
        }
      }

      if (filesMap['.soalpintar-rooms.json']?.rooms) {
        const rObj = filesMap['.soalpintar-rooms.json'].rooms;
        if (rObj && typeof rObj === 'object') {
          for (const key of Object.keys(rooms)) delete rooms[key];
          for (const [k, v] of Object.entries(rObj)) {
            if (v && typeof v === 'object') {
              const rec = v as LiveExamRoom;
              const tok = String(rec.token || k).trim().toUpperCase();
              if (tok) {
                rooms[tok] = {
                  ...rec,
                  token: tok,
                  finalScorePolicy: normalizeFinalScorePolicy(rec.finalScorePolicy),
                };
              }
            }
          }
          if (Array.isArray(filesMap['.soalpintar-rooms.json'].completedFormLocks)) {
            completedFormLocks.length = 0;
            for (const l of filesMap['.soalpintar-rooms.json'].completedFormLocks) {
              if (l && typeof l === 'object' && l.token && l.deviceId) {
                completedFormLocks.push({
                  token: String(l.token).trim().toUpperCase(),
                  googleFormUrl: l.googleFormUrl ? String(l.googleFormUrl) : undefined,
                  deviceId: String(l.deviceId).trim(),
                  nisn: String(l.nisn || '-').trim(),
                  studentName: String(l.studentName || 'Siswa CBT').trim(),
                  completedAt: Number(l.completedAt) || Date.now(),
                });
              }
            }
          }
          persistRoomsNow();
        }
      }

      if (filesMap['.soalpintar-gas-settings.json']) {
        const restoredGas = normalizeParsedGasSettings(
          filesMap['.soalpintar-gas-settings.json'],
          getDefaultGasSettings()
        );
        if (restoredGas) {
          // Preserve local secret hashes when restoring from a sanitized backup bundle
          if (!restoredGas.apiSecret && persistedGasSettings.apiSecret) {
            restoredGas.apiSecret = persistedGasSettings.apiSecret;
          }
          if (!restoredGas.settingsPasswordHash && persistedGasSettings.settingsPasswordHash) {
            restoredGas.settingsPasswordHash = persistedGasSettings.settingsPasswordHash;
          }
          savePersistedGasSettings(restoredGas);
        }
      }

      if (filesMap['.soalpintar-exam-results.json']) {
        const resPayload = filesMap['.soalpintar-exam-results.json'];
        let resultsModified = false;
        if (Array.isArray(resPayload.results)) {
          pendingExamResults = resPayload.results.filter(
            (r: any) => r && typeof r === 'object' && r.id && r.studentName
          );
          resultsModified = true;
        }
        if (
          resPayload.attemptLedger &&
          typeof resPayload.attemptLedger === 'object' &&
          !Array.isArray(resPayload.attemptLedger)
        ) {
          for (const key of Object.keys(gradedAttemptLedger)) delete gradedAttemptLedger[key];
          for (const [k, rawEntry] of Object.entries(resPayload.attemptLedger)) {
            if (!rawEntry || typeof rawEntry !== 'object') continue;
            const entry = rawEntry as PersistedAttemptLedgerEntry;
            const entryAttempts = Array.isArray(entry.attempts)
              ? entry.attempts
              : entry.lastResult
                ? [entry.lastResult]
                : [];
            gradedAttemptLedger[k] = {
              attemptCount: Math.max(0, Number(entry.attemptCount) || entryAttempts.length),
              lastSubmittedAtMs: Math.max(0, Number(entry.lastSubmittedAtMs) || 0),
              ...(entry.lastIdempotencyKey
                ? { lastIdempotencyKey: String(entry.lastIdempotencyKey) }
                : {}),
              ...(entry.lastResult ? { lastResult: entry.lastResult } : {}),
              attempts: entryAttempts,
              ...(entry.effectiveResult ? { effectiveResult: entry.effectiveResult } : {}),
              byIdempotencyKey:
                entry.byIdempotencyKey &&
                typeof entry.byIdempotencyKey === 'object' &&
                !Array.isArray(entry.byIdempotencyKey)
                  ? entry.byIdempotencyKey
                  : {},
            };
          }
          resultsModified = true;
        }
        if (resultsModified) {
          persistPendingExamResultsNow();
        }
      }

      if (Array.isArray(filesMap['.soalpintar-device-logins.json'])) {
        studentDeviceLogins = filesMap['.soalpintar-device-logins.json'].filter(
          (d: any) => d && typeof d === 'object' && d.deviceId
        );
        persistDeviceLoginsNow();
      }

      if (filesMap['.soalpintar-teachers.json']?.teachers) {
        const tArr = filesMap['.soalpintar-teachers.json'].teachers;
        if (Array.isArray(tArr)) {
          const prevTeacherByEmail = new Map<string, TeacherAccountRecord>();
          const prevTeacherById = new Map<string, TeacherAccountRecord>();
          for (const prevT of registeredTeachers) {
            if (prevT.email) prevTeacherByEmail.set(prevT.email.trim().toLowerCase(), prevT);
            if (prevT.id) prevTeacherById.set(String(prevT.id), prevT);
          }
          registeredTeachers.length = 0;
          for (const t of tArr) {
            if (!t || typeof t !== 'object') continue;
            const cleanEmail = String(t.email || '').trim().toLowerCase();
            if (!cleanEmail || !cleanEmail.includes('@')) continue;
            // Demoted legacy email must never hold Admin Sekolah without migration, but retain Guru Mapel / Pengawas accounts
            const restoredRole: TeacherRole =
              cleanEmail === LEGACY_REMOVED_PRIMARY_ADMIN_EMAIL
                ? t.role === 'Pengawas'
                  ? 'Pengawas'
                  : 'Guru Mapel'
                : t.role === 'Admin Sekolah' || t.role === 'Pengawas'
                  ? t.role
                  : 'Guru Mapel';
            const existingPrev =
              prevTeacherById.get(String(t.id || '')) || prevTeacherByEmail.get(cleanEmail);
            const incomingHash =
              typeof t.passwordHash === 'string' && t.passwordHash.includes(':')
                ? t.passwordHash
                : '';
            const reusedPrevHash =
              !incomingHash && existingPrev?.passwordHash && existingPrev.passwordHash.includes(':')
                ? existingPrev.passwordHash
                : '';
            const resolvedHash =
              incomingHash ||
              reusedPrevHash ||
              hashPassword(crypto.randomBytes(32).toString('hex'), MIN_TEACHER_PASSWORD_LENGTH);
            const resolvedPasswordSet = incomingHash
              ? t.passwordSet !== false
              : reusedPrevHash
                ? existingPrev?.passwordSet !== false
                : false;
            const { hasPasswordHash: _dropPwdFlag, needsPasswordReset: _dropResetFlag, passwordSet: _dropSetFlag, ...restTeacher } = t;
            registeredTeachers.push({
              ...restTeacher,
              id: String(t.id || existingPrev?.id || `teacher-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`),
              name: String(t.name || existingPrev?.name || cleanEmail.split('@')[0]),
              email: cleanEmail,
              role: restoredRole,
              status: t.status === 'Nonaktif' || t.isActive === false ? 'Nonaktif' : 'Aktif',
              isActive: t.status !== 'Nonaktif' && t.isActive !== false,
              passwordHash: resolvedHash,
              passwordSet: resolvedPasswordSet,
              tokenVersion:
                typeof t.tokenVersion === 'number'
                  ? t.tokenVersion
                  : existingPrev?.tokenVersion ?? 1,
              createdAt: String(t.createdAt || existingPrev?.createdAt || new Date().toISOString()),
            });
          }
          persistTeachersNow();
        }
      }

      if (filesMap['.soalpintar-allowlist.json']) {
        const al = filesMap['.soalpintar-allowlist.json'];
        const rawPrimary = String(al.primaryAdminEmail || '').trim().toLowerCase();
        const nextPrimary =
          rawPrimary && rawPrimary !== LEGACY_REMOVED_PRIMARY_ADMIN_EMAIL
            ? rawPrimary
            : getEffectivePrimaryAdminEmail();
        if (Array.isArray(al.accounts)) {
          persistedAllowlistState = {
            primaryAdminEmail: nextPrimary,
            allowlistEnabled: Boolean(al.allowlistEnabled),
            accounts: al.accounts
              .filter((acc: any) => acc && typeof acc === 'object' && acc.email)
              .map((acc: any) => {
                const accEmail = String(acc.email || '').trim().toLowerCase();
                const safeRole =
                  accEmail === LEGACY_REMOVED_PRIMARY_ADMIN_EMAIL
                    ? acc.role === 'Pengawas'
                      ? 'Pengawas'
                      : 'Guru Mapel'
                    : acc.role === 'Admin Sekolah' || acc.role === 'Pengawas'
                      ? acc.role
                      : 'Guru Mapel';
                return {
                  ...acc,
                  email: accEmail,
                  role: safeRole,
                };
              }),
            updatedAt: new Date().toISOString(),
            ...(al.primaryMigratedAt ? { primaryMigratedAt: al.primaryMigratedAt } : {}),
          };
          persistAllowlistNow();
        }
      }

      // Pastikan setiap guru hasil restore punya entri allowlist (backup lama bisa tidak memuatnya)
      {
        let restoredAllowlistChanged = false;
        for (const t of registeredTeachers) {
          if (ensureTeacherInAllowlist(t)) restoredAllowlistChanged = true;
        }
        if (restoredAllowlistChanged) persistAllowlistNow();
      }

      if (filesMap['.soalpintar-open-exam-policy.json']) {
        const op = filesMap['.soalpintar-open-exam-policy.json'];
        if (op && typeof op === 'object' && !Array.isArray(op)) {
          const tokensArr: string[] = Array.isArray(op.allowedRoomTokens)
            ? Array.from(
                new Set<string>(
                  op.allowedRoomTokens
                    .map((t: unknown) => String(t || '').trim().toUpperCase())
                    .filter(Boolean)
                )
              )
            : [];
          const codeHash =
            typeof op.openExamAccessCodeHash === 'string' && op.openExamAccessCodeHash.trim()
              ? op.openExamAccessCodeHash
              : persistedOpenExamPolicy.openExamAccessCodeHash || '';
          const canEnable = Boolean(op.openExamModeEnabled && codeHash && tokensArr.length > 0);
          savePersistedOpenExamPolicy({
            openExamModeEnabled: canEnable,
            requireOpenExamAccessCode: true,
            openExamAccessCodeHash: codeHash,
            allowedRoomTokens: tokensArr,
            policyVersion:
              typeof op.policyVersion === 'number' && op.policyVersion >= 1
                ? Math.floor(op.policyVersion)
                : 1,
            updatedAt: new Date().toISOString(),
            updatedByEmail:
              typeof op.updatedByEmail === 'string' ? op.updatedByEmail : getEffectivePrimaryAdminEmail(),
          });
        }
      }

      if (filesMap['.soalpintar-question-keys.json']?.keys) {
        const qkObj = filesMap['.soalpintar-question-keys.json'].keys;
        if (qkObj && typeof qkObj === 'object' && !Array.isArray(qkObj)) {
          for (const key of Object.keys(persistedQuestionKeys)) delete persistedQuestionKeys[key];
          for (const [k, v] of Object.entries(qkObj)) {
            if (!v || typeof v !== 'object') continue;
            const rec = v as StoredQuestionKeyEntry;
            const qId = String(rec.questionId || k).trim();
            if (!qId) continue;
            persistedQuestionKeys[qId] = {
              questionId: qId,
              ...(rec.examId ? { examId: String(rec.examId).trim().toUpperCase() } : {}),
              subject: String(rec.subject || 'Umum').trim(),
              grade: String(rec.grade || 'SMP').trim(),
              number: Math.max(1, Number(rec.number) || 1),
              type:
                rec.type === 'pgk_mcma' ||
                rec.type === 'pgk_kategori' ||
                rec.type === 'isian' ||
                rec.type === 'uraian'
                  ? rec.type
                  : 'pilihan_ganda',
              options: Array.isArray(rec.options) ? rec.options : [],
              categoryLabels: Array.isArray(rec.categoryLabels) ? rec.categoryLabels : [],
              statements: Array.isArray(rec.statements) ? rec.statements : [],
              correctAnswer: String(rec.correctAnswer || ''),
              points: Number.isFinite(Number(rec.points)) ? Math.max(0, Number(rec.points)) : 10,
              updatedAt: String(rec.updatedAt || new Date().toISOString()),
            };
          }
          persistQuestionKeysNow();
        }
      }

      return res.json({
        success: true,
        safetyBackupId: safetyBackup.backupId,
        restoredFrom: restoredFromLabel,
        counts: {
          participants: examParticipants.length,
          rooms: Object.keys(rooms).length,
          teachers: registeredTeachers.length,
          allowlistAccounts: persistedAllowlistState.accounts.length,
          examResults: pendingExamResults.length,
          attemptLedger: Object.keys(gradedAttemptLedger).length,
          deviceLogins: studentDeviceLogins.length,
          questionKeys: Object.keys(persistedQuestionKeys).length,
        },
        message: 'Data server berhasil dipulihkan dari backup terverifikasi (backup pengaman otomatis dibuat sebelumnya).',
      });
    } catch (err: any) {
      const msg = String(err?.message || '');
      const status =
        msg.includes('checksum') || msg.includes('Format') || msg.includes('tidak valid')
          ? 400
          : msg.includes('tidak ditemukan')
            ? 404
            : 500;
      return res.status(status).json({
        success: false,
        message: msg || 'Gagal memulihkan data dari backup server.',
      });
    }
  }
);

app.get(
  '/api/admin/security-logs',
  requireAuth,
  requirePrimaryAdmin,
  (req: AuthenticatedRequest, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const rawLimit = Number(req.query?.limit);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(500, Math.round(rawLimit))) : 100;
    const eventFilter = String(req.query?.event || '').trim();
    const filtered = eventFilter
      ? persistedSecurityAuditLogs.filter((item) => item.event === eventFilter)
      : persistedSecurityAuditLogs;
    return res.json({
      success: true,
      immutable: true,
      total: filtered.length,
      logs: filtered.slice(0, limit),
    });
  }
);

app.all('/api/admin/security-logs*', requireAuth, (req: Request, res: Response) => {
  if (req.method === 'GET' || req.method === 'HEAD') {
    return res.status(404).json({ success: false, message: 'Endpoint tidak ditemukan.' });
  }
  return res.status(403).json({
    success: false,
    message: 'Log audit keamanan bersifat immutable (append-only) dan tidak dapat diubah atau dihapus.',
  });
});

export function reloadStorageStateFromDiskForTest(): void {
  if (process.env.NODE_ENV !== 'test' && process.env.SOALPINTAR_ALLOW_TEST_HOOKS !== '1') {
    throw new Error('Reload hook only allowed in test environment.');
  }
  persistedAllowlistState = loadPersistedAllowlistState();
  persistedBootstrapState = loadPersistedBootstrapState(resolveBootstrapFilePath());
  persistedGasSettings = loadPersistedGasSettings();
  persistedOpenExamPolicy = loadPersistedOpenExamPolicy();
  persistedSecurityAuditLogs = loadPersistedSecurityAuditLogs();

  registeredTeachers.length = 0;
  registeredTeachers.push(...loadPersistedTeachers());

  examParticipants.length = 0;
  examParticipants.push(...loadPersistedParticipants());

  const reloadedRooms = loadPersistedRoomsState();
  for (const k of Object.keys(rooms)) delete rooms[k];
  Object.assign(rooms, reloadedRooms.rooms);
  completedFormLocks.length = 0;
  completedFormLocks.push(...reloadedRooms.completedFormLocks);

  studentDeviceLogins = loadPersistedDeviceLogins();
  const reloadedResultsState = loadPendingExamResultsState();
  pendingExamResults = reloadedResultsState.results;
  for (const k of Object.keys(gradedAttemptLedger)) delete gradedAttemptLedger[k];
  Object.assign(gradedAttemptLedger, reloadedResultsState.attemptLedger);
  for (const k of Object.keys(persistedQuestionKeys)) delete persistedQuestionKeys[k];
  Object.assign(persistedQuestionKeys, loadPersistedQuestionKeys());
}

export function getStorageCountsSnapshotForTest() {
  if (process.env.NODE_ENV !== 'test' && process.env.SOALPINTAR_ALLOW_TEST_HOOKS !== '1') {
    throw new Error('Storage snapshot hook only allowed in test environment.');
  }
  return {
    activeDataDir: getActiveDataDir(),
    participants: examParticipants.length,
    rooms: Object.keys(rooms).length,
    teachers: registeredTeachers.length,
    allowlistAccounts: persistedAllowlistState.accounts.length,
    primaryAdminEmail: getEffectivePrimaryAdminEmail(),
    examResults: pendingExamResults.length,
    gasWebAppUrl: persistedGasSettings.webAppUrl,
    customCodeGsLength: persistedGasSettings.customCodeGs.length,
  };
}

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true, status: 'healthy', timestamp: Date.now() });
});

process.on('uncaughtException', (err) => {
  const safeMsg = redactBootstrapSecrets(
    redactGeminiSecrets(
      String((err as { message?: unknown })?.message || err || 'Unknown uncaught exception'),
      getServerGeminiApiKey()
    )
  );
  console.error('Uncaught Exception (kept server alive):', safeMsg);
});

process.on('unhandledRejection', (reason) => {
  const safeReason = redactBootstrapSecrets(
    redactGeminiSecrets(
      String((reason as { message?: unknown })?.message || reason || 'Unknown unhandled rejection'),
      getServerGeminiApiKey()
    )
  );
  console.error('Unhandled Rejection (kept server alive):', safeReason);
});

// Ensure unmatched /api/* routes ALWAYS return JSON instead of SPA <!doctype html>
app.use('/api', (_req: Request, res: Response) => {
  return res.status(404).json({
    success: false,
    message: 'Endpoint API tidak ditemukan.',
  });
});

// Setup Vite dev server or static serve
async function startServer() {
  initializeStartupSecrets();
  const storageCheck = validateProductionStorageStartup({
    activeDataDir: getActiveDataDir(),
  });
  if (storageCheck.warning) {
    console.warn('[storage-startup]', storageCheck.warning);
  }
  const adminDiag = getAdminRuntimeDiagnostics();
  console.info('[FirestoreAdminStartup]', JSON.stringify(adminDiag));
  const httpServer = http.createServer(app);
  let viteReady = process.env.NODE_ENV === 'production';
  let viteMiddleware: express.RequestHandler | null = null;

  if (process.env.NODE_ENV !== 'production') {
    app.use((req, res, next) => {
      if (req.path.startsWith('/api/')) {
        return next();
      }
      if (viteReady && viteMiddleware) {
        return viteMiddleware(req, res, next);
      }
      res
        .status(200)
        .setHeader('Content-Type', 'text/html; charset=utf-8')
        .send(
          '<!doctype html><html lang="id" class="dark"><head><meta charset="UTF-8"><meta http-equiv="refresh" content="2"><title>Memuat Soalpintar.ai...</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#020617;color:#e2e8f0;font-family:sans-serif"><div>Memuat server aplikasi...</div></body></html>'
        );
    });
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath, { dotfiles: 'deny' }));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  // Global Express error middleware so unexpected route errors never crash or return HTML for APIs
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const safeErrMsg = redactBootstrapSecrets(
      redactGeminiSecrets(
        String((err as { message?: unknown })?.message || err || 'Unknown error'),
        getServerGeminiApiKey()
      )
    );
    console.error('Unhandled Express route error:', safeErrMsg);
    if (!res.headersSent) {
      const status =
        typeof (err as { status?: unknown })?.status === 'number'
          ? (err as { status: number }).status
          : 500;
      res.status(status).json({
        success: false,
        message: 'Terjadi kesalahan internal pada server.',
      });
    }
  });

  await seedInitialAdmin();

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(PORT, '0.0.0.0', () => {
      httpServer.off('error', reject);
      console.log(`🚀 Soalpintar.ai Server running at http://localhost:${PORT}`);
      resolve();
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: hmrDisabled ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    viteMiddleware = vite.middlewares;
    viteReady = true;
  }
}

export { app, startServer };

const isTestMode =
  process.env.NODE_ENV === 'test' || process.env.SOALPINTAR_NO_LISTEN === '1';

if (!isTestMode) {
  startServer().catch((err) => {
    const safeStartErr = redactBootstrapSecrets(
      redactGeminiSecrets(
        String((err as { message?: unknown })?.message || err || 'Startup failure'),
        getServerGeminiApiKey()
      )
    );
    console.error('Failed to start server:', safeStartErr);
    process.exit(1);
  });
}
