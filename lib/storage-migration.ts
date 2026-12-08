import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { BOOTSTRAPPED_PRIMARY_ADMIN_EMAIL } from './bootstrap-admin.ts';
import { detectRuntimeMode, type RuntimeSecretMode } from './auth-config.ts';

export type PermanentStorageTarget =
  | 'firestore:students'
  | 'firestore:exams'
  | 'firestore:webAppSettings/primary'
  | 'firestore:allowedAccounts+systemSettings/primary'
  | 'firestore:teacherAccounts+serverVolume'
  | 'firestore:examResults'
  | 'firestore:systemBootstrap/primary'
  | 'firestore:questionKeys'
  | 'serverVolume:openExamPolicy'
  | 'runtimeTelemetry'
  | 'redis_rest';

export interface AuditedStateFileEntry {
  fileName: string;
  filePath: string;
  exists: boolean;
  sizeBytes: number;
  sha256: string | null;
  validJson: boolean;
  recordCount: number;
  updatedAt: string | null;
  permanentTarget: PermanentStorageTarget;
  containsSecrets: boolean;
  validationErrors: string[];
  validationWarnings: string[];
}

export interface StorageAuditReport {
  checkedAt: string;
  dataDirConfigured: boolean;
  activeDataDir: string;
  isCloudRun: boolean;
  isProcessCwdEphemeral: boolean;
  dataDirMountFsType: string | null;
  isPersistentVolumeVerified: boolean;
  persistentCloudPrimary: 'firestore';
  ephemeralFilesystemWarning: boolean;
  totalExistingFiles: number;
  totalBytes: number;
  allValidJson: boolean;
  validationPassed: boolean;
  files: AuditedStateFileEntry[];
  summaryCounts: {
    participants: number;
    rooms: number;
    hasGasSettings: boolean;
    customCodeGsLength: number;
    allowlistAccounts: number;
    primaryAdminEmail: string;
    teachers: number;
    examResults: number;
    attemptLedgerEntries: number;
    bootstrapCompleted: boolean;
    openExamModeEnabled: boolean;
    deviceLogins: number;
    questionKeys: number;
  };
  errors: string[];
  warnings: string[];
}

export const REDACTED_BACKUP_SECRET_FIELDS = [
  'passwordHash',
  'settingsPasswordHash',
  'apiSecret',
  'accessCode',
  'openExamAccessCodeHash',
  'password',
  'jwtSecret',
  'jwtSecretPrevious',
  'bootstrapAdminSecret',
  'rateLimitRedisRestToken',
  'geminiApiKey',
  'apiKey',
  'privateKey',
  'bearerToken',
  'firebaseIdToken',
  'sessionToken',
  'studentExamSessionToken',
  'credential',
  'clientSecret',
] as const;

const REDACTED_SECRET_KEYS_LOWER = new Set<string>([
  'passwordhash',
  'settingspasswordhash',
  'apisecret',
  'accesscode',
  'openexamaccesscodehash',
  'password',
  'jwtsecret',
  'jwt_secret',
  'jwtsecretprevious',
  'bootstrapadminsecret',
  'ratelimitredisresttoken',
  'rate_limit_redis_rest_token',
  'geminiapikey',
  'gemini_api_key',
  'apikey',
  'api_key',
  'privatekey',
  'private_key',
  'bearertoken',
  'bearer_token',
  'firebaseidtoken',
  'firebase_id_token',
  'sessiontoken',
  'session_token',
  'studentexamsessiontoken',
  'credential',
  'clientsecret',
  'client_secret',
  'refreshtoken',
  'refresh_token',
  'idtoken',
  'id_token',
  'accesstoken',
  'access_token',
]);

export function redactBackupSecrets<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => redactBackupSecrets(item)) as unknown as T;
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const input = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, rawVal] of Object.entries(input)) {
    const lower = key.toLowerCase();
    if (REDACTED_SECRET_KEYS_LOWER.has(lower)) {
      const hasNonEmptyString = typeof rawVal === 'string' && rawVal.trim().length > 0;
      if (lower === 'accesscode' && hasNonEmptyString) {
        out.hasAccessCode = true;
      } else if (lower === 'passwordhash' && hasNonEmptyString) {
        out.hasPasswordHash = true;
      } else if (lower === 'settingspasswordhash' && hasNonEmptyString) {
        out.hasSettingsPasswordHash = true;
      } else if (lower === 'apisecret' && hasNonEmptyString) {
        out.hasApiSecret = true;
      } else if (lower === 'openexamaccesscodehash' && hasNonEmptyString) {
        out.hasOpenExamAccessCode = true;
      }
      continue;
    }
    out[key] = redactBackupSecrets(rawVal);
  }
  return out as T;
}

export function sanitizeBackupFilePayload(_fileName: string, rawPayload: unknown): unknown {
  return redactBackupSecrets(rawPayload);
}

export interface BackupFileChecksumMeta {
  fileName: string;
  sizeBytes: number;
  sha256: string;
  recordCount: number;
}

export interface BackupIntegrityManifest {
  algorithm: 'SHA-256';
  totalFiles: number;
  totalSanitizedBytes: number;
  fileChecksums: Record<string, BackupFileChecksumMeta>;
  manifestSha256: string;
}

export interface BackupSourceIdentity {
  app: string;
  environment: 'cloud_run' | 'node_server';
  projectId: string;
  databaseId: string;
  primaryAdminEmail: string;
  exportedByEmail: string;
  activeDataDir: string;
}

export interface CreateBackupOptions {
  projectId?: string;
  databaseId?: string;
  exportedByEmail?: string;
  appName?: string;
}

export interface PreMigrationBackupManifest {
  schemaVersion: 'soalpintar-backup-v2';
  backupId: string;
  backupFileName: string;
  backupFilePath: string;
  createdAt: string;
  activeDataDir: string;
  secretsSanitized: true;
  sha256: string;
  sourceIdentity: BackupSourceIdentity;
  manifest: BackupIntegrityManifest;
  filesIncluded: Array<{
    fileName: string;
    sizeBytes: number;
    sha256: string;
    recordCount: number;
  }>;
  expectedCounts: {
    participants: number;
    rooms: number;
    hasGasSettings: boolean;
    allowlistAccounts: number;
    teachers: number;
    examResults: number;
    primaryAdminEmail: string;
  };
}

export interface ExpectedMigrationIdentities {
  participants: Array<{ id: string; name: string; nisn: string; kelas?: string; status?: string }>;
  rooms: Array<{ token: string; title: string }>;
  teachers: Array<{ id: string; email: string; role?: string }>;
  allowlistAccounts: Array<{ id: string; email: string; role: string; isActive?: boolean }>;
  examResults: Array<{
    id: string;
    token: string;
    studentName: string;
    nisn: string;
    score?: number;
    maxScore?: number;
  }>;
  gasSettings?: {
    hasSettings: boolean;
    webAppUrl: string;
    guruName: string;
    customCodeGsSha256: string;
    customCodeGsLength: number;
  };
}

export interface FirestoreDocumentIdentityMap {
  students: Map<string, { id: string; name: string; nisn: string; kelas?: string; status?: string }>;
  exams: Map<string, { token: string; quizTitle: string }>;
  teacherAccounts: Map<string, { id: string; email: string; role?: string }>;
  allowedAccounts: Map<string, { id: string; email: string; role: string; isActive: boolean }>;
  examResults: Map<
    string,
    { id: string; token: string; studentName: string; nisn: string; score?: number; maxScore?: number }
  >;
  webAppSettings?: {
    exists: boolean;
    webAppUrl: string;
    guruName: string;
    customCodeGsSha256: string;
    customCodeGsLength: number;
  };
}

export interface MigrationVerificationInput {
  expected: {
    participants: number;
    rooms: number;
    hasGasSettings: boolean;
    allowlistAccounts: number;
    teachers: number;
    examResults: number;
    primaryAdminEmail: string;
  };
  firestoreCounts: {
    students: number;
    exams: number;
    hasWebAppSettings: boolean;
    allowedAccounts: number;
    teacherAccounts: number;
    examResults: number;
    primaryAdminEmail?: string;
    migrationApproved?: boolean;
  };
  expectedIdentities?: ExpectedMigrationIdentities;
  firestoreDocs?: FirestoreDocumentIdentityMap;
  verificationSource?: 'firestore_server_rest' | 'manual_unit';
  projectId?: string;
  databaseId?: string;
  verifiedByEmail?: string;
  activeDataDir?: string;
}

export interface EntityVerificationDetail {
  local: number;
  firestore: number;
  matchedIds?: number;
  missingIds?: string[];
  fieldMismatches?: string[];
  ok: boolean;
}

export type MigrationVerificationStatus = 'MIGRATION VERIFIED' | 'NOT VERIFIED';

export interface MigrationVerificationReport {
  status: MigrationVerificationStatus;
  verified: boolean;
  checkedAt: string;
  source: {
    sourceType: 'server_json_and_runtime';
    label: string;
    activeDataDir?: string;
    counts: {
      participants: number;
      rooms: number;
      hasGasSettings: boolean;
      allowlistAccounts: number;
      teachers: number;
      examResults: number;
      primaryAdminEmail: string;
    };
  };
  destination: {
    targetType: 'cloud_firestore_rest';
    label: string;
    projectId?: string;
    databaseId?: string;
    verificationMethod: 'firestore_server_rest' | 'manual_unit';
    starterTierClientAuthOnly: boolean;
    counts: {
      students: number | null;
      exams: number | null;
      hasWebAppSettings: boolean | null;
      allowedAccounts: number | null;
      teacherAccounts: number | null;
      examResults: number | null;
      primaryAdminEmail: string;
    };
  };
  matched: {
    collections: string[];
    counts: {
      participants: number;
      rooms: number;
      teachers: number;
      allowlistAccounts: number;
      examResults: number;
      gasSettings: boolean;
      primaryAdminEmail: boolean;
    };
  };
  unmatched: {
    collections: string[];
    reasons: string[];
    byCollection: {
      participants: { missingIds: string[]; fieldMismatches: string[] };
      rooms: { missingIds: string[]; fieldMismatches: string[] };
      teachers: { missingIds: string[]; fieldMismatches: string[] };
      allowlistAccounts: { missingIds: string[]; fieldMismatches: string[] };
      examResults: { missingIds: string[]; fieldMismatches: string[] };
      gasSettings: { missing: boolean; configMismatch: boolean };
      primaryAdmin: { reason: string | null };
    };
  };
  primaryAdminStatus: {
    expectedEmail: string;
    firestoreEmail: string;
    verifiedByEmail?: string;
    nonEmpty: boolean;
    notLegacyRemoved: boolean;
    matched: boolean;
    ok: boolean;
  };
}

export interface MigrationVerificationResult {
  status: MigrationVerificationStatus;
  verified: boolean;
  checkedAt: string;
  verificationSource: 'firestore_server_rest' | 'manual_unit';
  mismatches: string[];
  verificationReport: MigrationVerificationReport;
  comparison: {
    participants: EntityVerificationDetail;
    rooms: EntityVerificationDetail;
    gasSettings: {
      local: boolean;
      firestore: boolean;
      matchedConfig?: boolean;
      ok: boolean;
    };
    allowlistAccounts: EntityVerificationDetail;
    teachers: EntityVerificationDetail;
    examResults: EntityVerificationDetail;
    primaryAdminEmail: { expected: string; firestore: string; ok: boolean };
  };
}

const BACKUP_DIR_NAME = '.soalpintar-backups';
export const LEGACY_REMOVED_PRIMARY_EMAIL = 'feri.yana111783@gmail.com';
const EPHEMERAL_FS_TYPES = new Set(['overlay', 'tmpfs', 'ramfs', 'squashfs']);

const MANAGED_STATE_FILES: Array<{
  fileName: string;
  permanentTarget: PermanentStorageTarget;
  containsSecrets: boolean;
}> = [
  {
    fileName: '.soalpintar-participants.json',
    permanentTarget: 'firestore:students',
    containsSecrets: true, // contains 7-digit student accessCode
  },
  {
    fileName: '.soalpintar-rooms.json',
    permanentTarget: 'firestore:exams',
    containsSecrets: false,
  },
  {
    fileName: '.soalpintar-gas-settings.json',
    permanentTarget: 'firestore:webAppSettings/primary',
    containsSecrets: true, // contains apiSecret & settingsPasswordHash
  },
  {
    fileName: '.soalpintar-gas-settings.bak.json',
    permanentTarget: 'firestore:webAppSettings/primary',
    containsSecrets: true,
  },
  {
    fileName: '.soalpintar-allowlist.json',
    permanentTarget: 'firestore:allowedAccounts+systemSettings/primary',
    containsSecrets: false,
  },
  {
    fileName: '.soalpintar-teachers.json',
    permanentTarget: 'firestore:teacherAccounts+serverVolume',
    containsSecrets: true, // contains scrypt passwordHash
  },
  {
    fileName: '.soalpintar-exam-results.json',
    permanentTarget: 'firestore:examResults',
    containsSecrets: false,
  },
  {
    fileName: '.soalpintar-bootstrap.json',
    permanentTarget: 'firestore:systemBootstrap/primary',
    containsSecrets: false,
  },
  {
    fileName: '.soalpintar-open-exam-policy.json',
    permanentTarget: 'serverVolume:openExamPolicy',
    containsSecrets: true, // contains openExamAccessCodeHash
  },
  {
    fileName: '.soalpintar-device-logins.json',
    permanentTarget: 'runtimeTelemetry',
    containsSecrets: false,
  },
  {
    fileName: '.soalpintar-rate-limits.json',
    permanentTarget: 'redis_rest',
    containsSecrets: false,
  },
  {
    fileName: '.soalpintar-question-keys.json',
    permanentTarget: 'firestore:questionKeys',
    containsSecrets: true, // contains authoritative answer keys
  },
];

export function writeJsonAtomically(filePath: string, content: string): void {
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
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch {
      // ignore temp cleanup failure
    }
    throw err;
  }
}

export function isPathStrictlyInsideDir(baseDir: string, candidatePath: string): boolean {
  const resolvedBase = path.resolve(baseDir);
  const resolvedCandidate = path.resolve(candidatePath);
  return resolvedCandidate.startsWith(resolvedBase + path.sep);
}

export function resolveBackupDir(dataDir: string): string {
  return path.resolve(dataDir, BACKUP_DIR_NAME);
}

export function detectFilesystemPersistence(
  targetDir: string,
  procMountsOverride?: string
): {
  mountPoint: string | null;
  fsType: string | null;
  isEphemeralFs: boolean;
} {
  try {
    const resolvedTarget = path.resolve(targetDir || process.cwd());
    let probePath = resolvedTarget;
    const missingSegments: string[] = [];
    while (!fs.existsSync(probePath)) {
      const parent = path.dirname(probePath);
      if (parent === probePath) break;
      missingSegments.unshift(path.basename(probePath));
      probePath = parent;
    }
    const baseReal = fs.existsSync(probePath) ? fs.realpathSync(probePath) : probePath;
    const realTarget =
      missingSegments.length > 0 ? path.join(baseReal, ...missingSegments) : baseReal;

    const mountsRaw =
      typeof procMountsOverride === 'string'
        ? procMountsOverride
        : fs.existsSync('/proc/mounts')
          ? fs.readFileSync('/proc/mounts', 'utf-8')
          : '';
    if (!mountsRaw) {
      return {
        mountPoint: null,
        fsType: null,
        isEphemeralFs: Boolean(process.env.K_SERVICE),
      };
    }

    let bestMountPoint: string | null = null;
    let bestFsType: string | null = null;
    for (const line of mountsRaw.split('\n')) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 3) continue;
      const mountPoint = parts[1].replace(/\\040/g, ' ');
      const fsType = parts[2].toLowerCase();
      const matches =
        mountPoint === '/' ||
        realTarget === mountPoint ||
        realTarget.startsWith(mountPoint + path.sep);
      if (matches && (!bestMountPoint || mountPoint.length > bestMountPoint.length)) {
        bestMountPoint = mountPoint;
        bestFsType = fsType;
      }
    }

    return {
      mountPoint: bestMountPoint,
      fsType: bestFsType,
      isEphemeralFs: bestFsType ? EPHEMERAL_FS_TYPES.has(bestFsType) : Boolean(process.env.K_SERVICE),
    };
  } catch {
    return {
      mountPoint: null,
      fsType: null,
      isEphemeralFs: Boolean(process.env.K_SERVICE),
    };
  }
}

export interface ProductionStorageStartupResult {
  ok: boolean;
  runtimeMode: RuntimeSecretMode;
  dataDirConfigured: boolean;
  activeDataDir: string;
  mountPoint: string | null;
  fsType: string | null;
  isEphemeralFs: boolean;
  warning: string | null;
}

export function validateProductionStorageStartup(options?: {
  runtimeMode?: RuntimeSecretMode;
  dataDirEnv?: string;
  activeDataDir?: string;
  procMountsOverride?: string;
  allowEphemeralOverride?: boolean;
}): ProductionStorageStartupResult {
  const runtimeMode = options?.runtimeMode ?? detectRuntimeMode();
  const rawEnv =
    options?.dataDirEnv !== undefined
      ? options.dataDirEnv
      : process.env.SOALPINTAR_DATA_DIR;
  const dataDirConfigured = Boolean(String(rawEnv || '').trim());
  const resolvedDir = path.resolve(
    options?.activeDataDir || (dataDirConfigured ? String(rawEnv).trim() : process.cwd())
  );
  const fsInfo = detectFilesystemPersistence(resolvedDir, options?.procMountsOverride);
  const allowEphemeral =
    options?.allowEphemeralOverride ??
    String(process.env.ALLOW_EPHEMERAL_DATA_DIR_IN_PRODUCTION || '').trim() === '1';

  let warning: string | null = null;
  if (!dataDirConfigured) {
    warning =
      'SOALPINTAR_DATA_DIR belum diset; penyimpanan JSON lokal berjalan di direktori kerja sementara.';
  } else if (fsInfo.isEphemeralFs) {
    warning = `SOALPINTAR_DATA_DIR (${resolvedDir}) terdeteksi pada filesystem sementara (${fsInfo.fsType || 'unknown'}).`;
  }

  if (runtimeMode === 'production' && !allowEphemeral) {
    if (!dataDirConfigured) {
      throw new Error(
        'Startup dibatalkan pada mode production: environment variable SOALPINTAR_DATA_DIR wajib disetel ke direktori persistent volume (bukan filesystem kontainer sementara).'
      );
    }
    if (fsInfo.isEphemeralFs) {
      throw new Error(
        `Startup dibatalkan pada mode production: SOALPINTAR_DATA_DIR (${resolvedDir}) berada di filesystem sementara (${fsInfo.fsType || 'ephemeral'}). Pasang persistent volume/disk terlebih dahulu.`
      );
    }
  }

  return {
    ok: true,
    runtimeMode,
    dataDirConfigured,
    activeDataDir: resolvedDir,
    mountPoint: fsInfo.mountPoint,
    fsType: fsInfo.fsType,
    isEphemeralFs: fsInfo.isEphemeralFs,
    warning,
  };
}

export function sanitizeFirestoreDocId(raw: string, fallbackPrefix = 'doc'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  if (cleaned.length >= 1 && /^[a-zA-Z0-9_-]+$/.test(cleaned)) {
    return cleaned;
  }
  return `${fallbackPrefix}_${Date.now()}`;
}

export function sanitizeFirestoreExamToken(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 32);
  if (cleaned.length >= 3 && /^[A-Z0-9_-]+$/.test(cleaned)) {
    return cleaned;
  }
  return 'CBT';
}

export function emailToFirestoreAllowlistId(email: string): string {
  const normalized = String(email || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_')
    .slice(0, 128);
  return normalized || 'unknown_email';
}

export function auditStorageFiles(dataDir: string): StorageAuditReport {
  const resolvedDir = path.resolve(dataDir || process.cwd());
  const dataDirConfigured = Boolean(String(process.env.SOALPINTAR_DATA_DIR || '').trim());
  const isCloudRun = Boolean(process.env.K_SERVICE);
  const cwdFs = detectFilesystemPersistence(process.cwd());
  const dataDirFs = detectFilesystemPersistence(resolvedDir);
  const isProcessCwdEphemeral = cwdFs.isEphemeralFs || isCloudRun;
  const isPersistentVolumeVerified = dataDirConfigured && !dataDirFs.isEphemeralFs;

  const files: AuditedStateFileEntry[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];

  let participantsCount = 0;
  let roomsCount = 0;
  let hasGasSettings = false;
  let customCodeGsLength = 0;
  let allowlistAccounts = 0;
  let primaryAdminEmail = '';
  let hasAllowlistPrimaryError = false;
  let teachersCount = 0;
  let examResultsCount = 0;
  let attemptLedgerCount = 0;
  let bootstrapCompleted = false;
  let openExamModeEnabled = false;
  let deviceLoginsCount = 0;
  let questionKeysCount = 0;

  let totalExistingFiles = 0;
  let totalBytes = 0;
  let allValidJson = true;

  for (const spec of MANAGED_STATE_FILES) {
    const filePath = path.resolve(resolvedDir, spec.fileName);
    const entry: AuditedStateFileEntry = {
      fileName: spec.fileName,
      filePath,
      exists: false,
      sizeBytes: 0,
      sha256: null,
      validJson: true,
      recordCount: 0,
      updatedAt: null,
      permanentTarget: spec.permanentTarget,
      containsSecrets: spec.containsSecrets,
      validationErrors: [],
      validationWarnings: [],
    };

    if (!fs.existsSync(filePath)) {
      files.push(entry);
      continue;
    }

    entry.exists = true;
    totalExistingFiles += 1;

    try {
      const rawBuf = fs.readFileSync(filePath);
      entry.sizeBytes = rawBuf.byteLength;
      totalBytes += rawBuf.byteLength;
      entry.sha256 = crypto.createHash('sha256').update(rawBuf).digest('hex');

      const parsed = JSON.parse(rawBuf.toString('utf-8')) as any;
      if (!parsed || typeof parsed !== 'object') {
        entry.validJson = false;
        allValidJson = false;
        entry.validationErrors.push(`Struktur JSON root ${spec.fileName} bukan objek/array.`);
      } else {
        entry.updatedAt = typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null;

        switch (spec.fileName) {
          case '.soalpintar-participants.json': {
            const list = Array.isArray(parsed.participants) ? parsed.participants : null;
            if (!list) {
              entry.validationErrors.push('Field "participants" bukan array.');
            } else {
              entry.recordCount = list.length;
              participantsCount = list.length;
              const invalidAccess = list.filter(
                (p: any) => !/^\d{7}$/.test(String(p?.accessCode || '').replace(/\D/g, ''))
              ).length;
              const missingNames = list.filter((p: any) => !String(p?.name || '').trim()).length;
              if (missingNames > 0) {
                entry.validationErrors.push(`${missingNames} peserta tidak memiliki nama.`);
              }
              if (invalidAccess > 0) {
                entry.validationWarnings.push(
                  `${invalidAccess} peserta belum memiliki kode akses 7 digit valid.`
                );
              }
            }
            break;
          }

          case '.soalpintar-rooms.json': {
            const roomsObj =
              parsed.rooms && typeof parsed.rooms === 'object' && !Array.isArray(parsed.rooms)
                ? parsed.rooms
                : null;
            if (!roomsObj) {
              entry.validationErrors.push('Field "rooms" bukan objek.');
            } else {
              const keys = Object.keys(roomsObj);
              entry.recordCount = keys.length;
              roomsCount = keys.length;
              const missingTitle = keys.filter((k) => !String(roomsObj[k]?.title || '').trim()).length;
              if (missingTitle > 0) {
                entry.validationWarnings.push(`${missingTitle} ruang ujian tidak memiliki judul.`);
              }
            }
            break;
          }

          case '.soalpintar-gas-settings.json': {
            hasGasSettings = Boolean(parsed.webAppUrl || parsed.customCodeGs || parsed.updatedAt);
            customCodeGsLength =
              typeof parsed.customCodeGs === 'string' ? parsed.customCodeGs.length : 0;
            entry.recordCount = hasGasSettings ? 1 : 0;
            break;
          }

          case '.soalpintar-gas-settings.bak.json': {
            entry.recordCount = Boolean(parsed.webAppUrl || parsed.customCodeGs) ? 1 : 0;
            break;
          }

          case '.soalpintar-allowlist.json': {
            const accounts = Array.isArray(parsed.accounts) ? parsed.accounts : null;
            if (!accounts) {
              entry.validationErrors.push('Field "accounts" bukan array.');
            } else {
              entry.recordCount = accounts.length;
              allowlistAccounts = accounts.length;
            }
            const rawPrimary = String(parsed.primaryAdminEmail || '').trim().toLowerCase();
            if (!rawPrimary || !rawPrimary.includes('@')) {
              hasAllowlistPrimaryError = true;
              entry.validationErrors.push(
                'Field "primaryAdminEmail" pada .soalpintar-allowlist.json kosong atau tidak valid.'
              );
            } else {
              primaryAdminEmail = rawPrimary;
            }
            if (rawPrimary === LEGACY_REMOVED_PRIMARY_EMAIL && !parsed.primaryMigratedAt) {
              entry.validationErrors.push(
                `primaryAdminEmail masih merujuk email lama ${LEGACY_REMOVED_PRIMARY_EMAIL}.`
              );
            }
            if (
              accounts &&
              accounts.some(
                (a: any) =>
                  String(a?.email || '').trim().toLowerCase() === LEGACY_REMOVED_PRIMARY_EMAIL &&
                  a?.role === 'Admin Sekolah' &&
                  a?.isActive !== false
              )
            ) {
              entry.validationWarnings.push(
                `Email lama ${LEGACY_REMOVED_PRIMARY_EMAIL} masih memiliki entri aktif pada allowlist.`
              );
            }
            break;
          }

          case '.soalpintar-teachers.json': {
            const teachers = Array.isArray(parsed.teachers) ? parsed.teachers : null;
            if (!teachers) {
              entry.validationErrors.push('Field "teachers" bukan array.');
            } else {
              entry.recordCount = teachers.length;
              teachersCount = teachers.length;
              const missingHash = teachers.filter(
                (t: any) => !String(t?.passwordHash || '').trim()
              ).length;
              if (missingHash > 0) {
                entry.validationErrors.push(
                  `${missingHash} akun guru tidak memiliki passwordHash.`
                );
              }
            }
            break;
          }

          case '.soalpintar-exam-results.json': {
            const results = Array.isArray(parsed.results) ? parsed.results : null;
            const ledger =
              parsed.attemptLedger &&
              typeof parsed.attemptLedger === 'object' &&
              !Array.isArray(parsed.attemptLedger)
                ? parsed.attemptLedger
                : null;
            if (!results) {
              entry.validationErrors.push('Field "results" bukan array.');
            } else {
              entry.recordCount = results.length;
              examResultsCount = results.length;
            }
            if (ledger) {
              attemptLedgerCount = Object.keys(ledger).length;
            }
            break;
          }

          case '.soalpintar-bootstrap.json': {
            bootstrapCompleted = Boolean(parsed.completed);
            entry.recordCount = bootstrapCompleted ? 1 : 0;
            break;
          }

          case '.soalpintar-open-exam-policy.json': {
            openExamModeEnabled = Boolean(parsed.openExamModeEnabled);
            entry.recordCount = 1;
            if (
              openExamModeEnabled &&
              (!parsed.openExamAccessCodeHash ||
                !Array.isArray(parsed.allowedRoomTokens) ||
                parsed.allowedRoomTokens.length === 0)
            ) {
              entry.validationErrors.push(
                'Mode Ujian Terbuka aktif di JSON tanpa hash kode akses atau daftar token.'
              );
            }
            break;
          }

          case '.soalpintar-device-logins.json': {
            if (Array.isArray(parsed)) {
              entry.recordCount = parsed.length;
              deviceLoginsCount = parsed.length;
            } else {
              entry.validationErrors.push('Format device logins bukan array.');
            }
            break;
          }

          case '.soalpintar-rate-limits.json': {
            entry.recordCount =
              parsed && typeof parsed === 'object' && !Array.isArray(parsed)
                ? Object.keys(parsed).length
                : 0;
            break;
          }

          case '.soalpintar-question-keys.json': {
            const keysObj =
              parsed.keys && typeof parsed.keys === 'object' && !Array.isArray(parsed.keys)
                ? parsed.keys
                : null;
            if (!keysObj) {
              entry.validationErrors.push('Field "keys" pada .soalpintar-question-keys.json bukan objek.');
            } else {
              const qIds = Object.keys(keysObj);
              entry.recordCount = qIds.length;
              questionKeysCount = qIds.length;
            }
            break;
          }
        }
      }
    } catch (err: any) {
      entry.validJson = false;
      allValidJson = false;
      entry.validationErrors.push(
        `Gagal membaca/parse JSON ${spec.fileName}: ${err?.message || 'Error'}`
      );
    }

    errors.push(...entry.validationErrors);
    warnings.push(...entry.validationWarnings);
    files.push(entry);
  }

  if (!primaryAdminEmail && !hasAllowlistPrimaryError) {
    primaryAdminEmail = BOOTSTRAPPED_PRIMARY_ADMIN_EMAIL;
  }

  if (!dataDirConfigured) {
    warnings.push(
      'SOALPINTAR_DATA_DIR belum diset. process.cwd() berada pada filesystem kontainer sementara (ephemeral); gunakan Cloud Firestore sebagai penyimpanan permanen utama atau pasang volume persisten.'
    );
  } else if (dataDirFs.isEphemeralFs) {
    warnings.push(
      `SOALPINTAR_DATA_DIR (${resolvedDir}) berada di filesystem sementara (${dataDirFs.fsType || 'overlay/tmpfs'}) — men-set SOALPINTAR_DATA_DIR tidak otomatis membuat volume persisten. Cloud Firestore tetap menjadi sumber permanen utama.`
    );
  }

  return {
    checkedAt: new Date().toISOString(),
    dataDirConfigured,
    activeDataDir: resolvedDir,
    isCloudRun,
    isProcessCwdEphemeral,
    dataDirMountFsType: dataDirFs.fsType,
    isPersistentVolumeVerified,
    persistentCloudPrimary: 'firestore',
    ephemeralFilesystemWarning: isProcessCwdEphemeral || dataDirFs.isEphemeralFs,
    totalExistingFiles,
    totalBytes,
    allValidJson,
    validationPassed: allValidJson && errors.length === 0,
    files,
    summaryCounts: {
      participants: participantsCount,
      rooms: roomsCount,
      hasGasSettings,
      customCodeGsLength,
      allowlistAccounts,
      primaryAdminEmail,
      teachers: teachersCount,
      examResults: examResultsCount,
      attemptLedgerEntries: attemptLedgerCount,
      bootstrapCompleted,
      openExamModeEnabled,
      deviceLogins: deviceLoginsCount,
      questionKeys: questionKeysCount,
    },
    errors,
    warnings,
  };
}

export function createPreMigrationBackup(
  dataDir: string,
  options?: CreateBackupOptions
): PreMigrationBackupManifest {
  const resolvedDir = path.resolve(dataDir || process.cwd());
  const audit = auditStorageFiles(resolvedDir);
  if (!audit.validationPassed) {
    throw new Error(
      `Validasi pra-migrasi gagal: ${audit.errors.join('; ') || 'File JSON korup terdeteksi.'}`
    );
  }

  const backupDir = resolveBackupDir(resolvedDir);
  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
  }

  const timestampSlug = new Date().toISOString().replace(/[:.]/g, '-');
  const backupId = `bkp-${timestampSlug}-${crypto.randomBytes(3).toString('hex')}`;
  const backupFileName = `pre-migration-${backupId}.json`;
  const backupFilePath = path.resolve(backupDir, backupFileName);
  if (!isPathStrictlyInsideDir(backupDir, backupFilePath)) {
    throw new Error('Invalid backup file path confinement.');
  }

  const filePayloads: Record<string, unknown> = {};
  const filesIncluded: PreMigrationBackupManifest['filesIncluded'] = [];
  const fileChecksums: Record<string, BackupFileChecksumMeta> = {};
  let totalSanitizedBytes = 0;

  for (const fileEntry of audit.files) {
    if (!fileEntry.exists) continue;
    // Skip transient rate-limit bucket file in data backups
    if (fileEntry.fileName === '.soalpintar-rate-limits.json') continue;
    const rawText = fs.readFileSync(fileEntry.filePath, 'utf-8');
    const parsedRaw = JSON.parse(rawText);
    const sanitizedPayload = sanitizeBackupFilePayload(fileEntry.fileName, parsedRaw);
    const serializedPayload = JSON.stringify(sanitizedPayload, null, 2);
    const sanitizedBytes = Buffer.byteLength(serializedPayload, 'utf8');
    const payloadSha256 = sha256Text(serializedPayload);

    filePayloads[fileEntry.fileName] = sanitizedPayload;
    totalSanitizedBytes += sanitizedBytes;
    const metaEntry: BackupFileChecksumMeta = {
      fileName: fileEntry.fileName,
      sizeBytes: sanitizedBytes,
      sha256: payloadSha256,
      recordCount: fileEntry.recordCount,
    };
    filesIncluded.push(metaEntry);
    fileChecksums[fileEntry.fileName] = metaEntry;
  }

  const createdAt = new Date().toISOString();
  const expectedCounts = {
    participants: audit.summaryCounts.participants,
    rooms: audit.summaryCounts.rooms,
    hasGasSettings: audit.summaryCounts.hasGasSettings,
    allowlistAccounts: audit.summaryCounts.allowlistAccounts,
    teachers: audit.summaryCounts.teachers,
    examResults: audit.summaryCounts.examResults,
    primaryAdminEmail: audit.summaryCounts.primaryAdminEmail,
  };

  const sourceIdentity: BackupSourceIdentity = {
    app: options?.appName || 'SoalPintar.ai',
    environment: process.env.K_SERVICE ? 'cloud_run' : 'node_server',
    projectId: String(
      options?.projectId || process.env.VITE_FIREBASE_PROJECT_ID || 'gentle-magpie-mmn89'
    ).trim(),
    databaseId: String(options?.databaseId || process.env.VITE_FIREBASE_DATABASE_ID || '').trim(),
    primaryAdminEmail: audit.summaryCounts.primaryAdminEmail,
    exportedByEmail: String(
      options?.exportedByEmail || audit.summaryCounts.primaryAdminEmail || ''
    )
      .trim()
      .toLowerCase(),
    activeDataDir: resolvedDir,
  };

  const manifestCore = {
    algorithm: 'SHA-256' as const,
    totalFiles: filesIncluded.length,
    totalSanitizedBytes,
    fileChecksums,
  };
  const manifest: BackupIntegrityManifest = {
    ...manifestCore,
    manifestSha256: sha256Text(JSON.stringify(manifestCore, null, 2)),
  };

  const bundle = {
    app: sourceIdentity.app,
    schemaVersion: 'soalpintar-backup-v2' as const,
    backupId,
    createdAt,
    activeDataDir: resolvedDir,
    secretsSanitized: true as const,
    redactedSecretFields: [...REDACTED_BACKUP_SECRET_FIELDS],
    sourceIdentity,
    expectedCounts,
    filesIncluded,
    manifest,
    files: filePayloads,
  };

  const serialized = JSON.stringify(bundle, null, 2);
  const sha256 = crypto.createHash('sha256').update(serialized, 'utf8').digest('hex');

  writeJsonAtomically(
    backupFilePath,
    JSON.stringify({ ...bundle, sha256 }, null, 2)
  );

  return {
    schemaVersion: 'soalpintar-backup-v2',
    backupId,
    backupFileName,
    backupFilePath,
    createdAt,
    activeDataDir: resolvedDir,
    secretsSanitized: true,
    sha256,
    sourceIdentity,
    manifest,
    filesIncluded,
    expectedCounts,
  };
}

export function listPreMigrationBackups(dataDir: string): Array<{
  backupFileName: string;
  backupId: string;
  schemaVersion?: string;
  secretsSanitized?: boolean;
  createdAt: string;
  sha256: string;
  manifestSha256?: string;
  sizeBytes: number;
  expectedCounts?: PreMigrationBackupManifest['expectedCounts'];
}> {
  const backupDir = resolveBackupDir(path.resolve(dataDir || process.cwd()));
  if (!fs.existsSync(backupDir)) return [];

  const entries = fs.readdirSync(backupDir).filter((f) => /^pre-migration-.*\.json$/.test(f));
  const out: Array<{
    backupFileName: string;
    backupId: string;
    schemaVersion?: string;
    secretsSanitized?: boolean;
    createdAt: string;
    sha256: string;
    manifestSha256?: string;
    sizeBytes: number;
    expectedCounts?: PreMigrationBackupManifest['expectedCounts'];
  }> = [];

  for (const name of entries) {
    const fullPath = path.resolve(backupDir, name);
    if (!isPathStrictlyInsideDir(backupDir, fullPath)) continue;
    try {
      const stat = fs.statSync(fullPath);
      const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf-8'));
      out.push({
        backupFileName: name,
        backupId: String(parsed?.backupId || name),
        schemaVersion: typeof parsed?.schemaVersion === 'string' ? parsed.schemaVersion : undefined,
        secretsSanitized: parsed?.secretsSanitized === true,
        createdAt: String(parsed?.createdAt || stat.mtime.toISOString()),
        sha256: String(parsed?.sha256 || ''),
        manifestSha256:
          typeof parsed?.manifest?.manifestSha256 === 'string'
            ? parsed.manifest.manifestSha256
            : undefined,
        sizeBytes: stat.size,
        expectedCounts: parsed?.expectedCounts,
      });
    } catch {
      // Ignore corrupt backup listing entry
    }
  }

  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function verifyBackupBundleIntegrity(parsed: Record<string, any>): {
  valid: true;
  sha256: string;
  manifestVerified: boolean;
} {
  if (!parsed || typeof parsed !== 'object' || !parsed.files || typeof parsed.files !== 'object') {
    throw new Error('Format file backup korup atau tidak lengkap.');
  }
  const { sha256: recordedSha, ...withoutSha } = parsed;
  if (!recordedSha || typeof recordedSha !== 'string') {
    throw new Error('File backup tidak memiliki checksum SHA-256 yang valid.');
  }
  const computedSha = crypto
    .createHash('sha256')
    .update(JSON.stringify(withoutSha, null, 2), 'utf8')
    .digest('hex');
  if (computedSha !== recordedSha) {
    throw new Error('Verifikasi checksum SHA-256 backup gagal: file telah dimodifikasi atau rusak.');
  }

  let manifestVerified = false;
  if (parsed.schemaVersion === 'soalpintar-backup-v2' || parsed.manifest) {
    const manifest = parsed.manifest;
    if (
      !manifest ||
      typeof manifest !== 'object' ||
      !manifest.fileChecksums ||
      typeof manifest.fileChecksums !== 'object' ||
      typeof manifest.manifestSha256 !== 'string'
    ) {
      throw new Error('Manifest integritas backup tidak valid atau korup.');
    }
    const { manifestSha256: recordedManifestSha, ...manifestCore } = manifest;
    const computedManifestSha = sha256Text(JSON.stringify(manifestCore, null, 2));
    if (computedManifestSha !== recordedManifestSha) {
      throw new Error('Verifikasi checksum manifest backup gagal: manifest telah dimodifikasi.');
    }
    const filesObj = parsed.files as Record<string, unknown>;
    const fileKeys = Object.keys(filesObj).sort();
    const manifestKeys = Object.keys(manifest.fileChecksums).sort();
    if (
      fileKeys.length !== manifestKeys.length ||
      fileKeys.some((k, idx) => k !== manifestKeys[idx])
    ) {
      throw new Error('Daftar file dalam backup tidak sesuai dengan manifest integritas.');
    }
    for (const fileKey of manifestKeys) {
      const meta = manifest.fileChecksums[fileKey] as BackupFileChecksumMeta | undefined;
      if (!meta || typeof meta.sha256 !== 'string') {
        throw new Error(`Checksum manifest untuk ${fileKey} tidak valid.`);
      }
      const computedFileSha = sha256Text(JSON.stringify(filesObj[fileKey], null, 2));
      if (computedFileSha !== meta.sha256) {
        throw new Error(
          `Verifikasi checksum file ${fileKey} gagal: isi data tidak cocok dengan manifest SHA-256.`
        );
      }
    }
    manifestVerified = true;
  }

  return {
    valid: true,
    sha256: recordedSha,
    manifestVerified,
  };
}

export function readVerifiedBackupBundle(
  dataDir: string,
  backupFileName: string
): {
  backupFilePath: string;
  rawText: string;
  parsed: Record<string, any>;
  sha256: string;
  manifestVerified: boolean;
} {
  const cleanName = String(backupFileName || '').trim();
  if (!cleanName || path.basename(cleanName) !== cleanName || !/^pre-migration-.*\.json$/.test(cleanName)) {
    throw new Error('Nama file backup server tidak valid.');
  }
  const backupDir = resolveBackupDir(path.resolve(dataDir || process.cwd()));
  const targetBackupPath = path.resolve(backupDir, cleanName);
  if (!isPathStrictlyInsideDir(backupDir, targetBackupPath) || !fs.existsSync(targetBackupPath)) {
    throw new Error('File backup server tidak ditemukan.');
  }
  const rawText = fs.readFileSync(targetBackupPath, 'utf-8');
  const parsed = JSON.parse(rawText);
  const integrity = verifyBackupBundleIntegrity(parsed);
  return {
    backupFilePath: targetBackupPath,
    rawText,
    parsed,
    sha256: integrity.sha256,
    manifestVerified: integrity.manifestVerified,
  };
}

export function sha256Text(value: string): string {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex');
}

export function buildFailedMigrationReport(params: {
  reason: string;
  expected?: {
    participants: number;
    rooms: number;
    hasGasSettings: boolean;
    allowlistAccounts: number;
    teachers: number;
    examResults: number;
    primaryAdminEmail: string;
  };
  projectId?: string;
  databaseId?: string;
  verifiedByEmail?: string;
  activeDataDir?: string;
}): MigrationVerificationReport {
  const checkedAt = new Date().toISOString();
  const expectedPrimary = String(params.expected?.primaryAdminEmail || '').trim().toLowerCase();
  const nonEmptyPrimary = Boolean(expectedPrimary && expectedPrimary.includes('@'));
  const notLegacyPrimary = Boolean(expectedPrimary && expectedPrimary !== LEGACY_REMOVED_PRIMARY_EMAIL);
  return {
    status: 'NOT VERIFIED',
    verified: false,
    checkedAt,
    source: {
      sourceType: 'server_json_and_runtime',
      label: 'Data Server JSON & Memori Runtime',
      ...(params.activeDataDir ? { activeDataDir: params.activeDataDir } : {}),
      counts: {
        participants: params.expected?.participants ?? 0,
        rooms: params.expected?.rooms ?? 0,
        hasGasSettings: Boolean(params.expected?.hasGasSettings),
        allowlistAccounts: params.expected?.allowlistAccounts ?? 0,
        teachers: params.expected?.teachers ?? 0,
        examResults: params.expected?.examResults ?? 0,
        primaryAdminEmail: expectedPrimary,
      },
    },
    destination: {
      targetType: 'cloud_firestore_rest',
      label: 'Cloud Firestore (Autentikasi Admin Utama Google Firebase)',
      ...(params.projectId ? { projectId: params.projectId } : {}),
      ...(params.databaseId ? { databaseId: params.databaseId } : {}),
      verificationMethod: 'firestore_server_rest',
      starterTierClientAuthOnly: true,
      counts: {
        students: null,
        exams: null,
        hasWebAppSettings: null,
        allowedAccounts: null,
        teacherAccounts: null,
        examResults: null,
        primaryAdminEmail: '',
      },
    },
    matched: {
      collections: [],
      counts: {
        participants: 0,
        rooms: 0,
        teachers: 0,
        allowlistAccounts: 0,
        examResults: 0,
        gasSettings: false,
        primaryAdminEmail: false,
      },
    },
    unmatched: {
      collections: [
        'systemSettings/primary',
        'students',
        'exams',
        'teacherAccounts',
        'allowedAccounts',
        'examResults',
        'webAppSettings/primary',
      ],
      reasons: [params.reason],
      byCollection: {
        participants: { missingIds: [], fieldMismatches: [] },
        rooms: { missingIds: [], fieldMismatches: [] },
        teachers: { missingIds: [], fieldMismatches: [] },
        allowlistAccounts: { missingIds: [], fieldMismatches: [] },
        examResults: { missingIds: [], fieldMismatches: [] },
        gasSettings: { missing: false, configMismatch: false },
        primaryAdmin: { reason: params.reason },
      },
    },
    primaryAdminStatus: {
      expectedEmail: expectedPrimary,
      firestoreEmail: '',
      ...(params.verifiedByEmail ? { verifiedByEmail: params.verifiedByEmail } : {}),
      nonEmpty: nonEmptyPrimary,
      notLegacyRemoved: notLegacyPrimary,
      matched: false,
      ok: false,
    },
  };
}

export function validateMigrationCounts(
  input: MigrationVerificationInput
): MigrationVerificationResult {
  const checkedAt = new Date().toISOString();
  const mismatches: string[] = [];
  const source = input.verificationSource || 'manual_unit';

  const expectedPrimary = String(input.expected.primaryAdminEmail || '').trim().toLowerCase();
  const cloudPrimary = String(input.firestoreCounts.primaryAdminEmail || '').trim().toLowerCase();
  const nonEmptyPrimary =
    Boolean(expectedPrimary) &&
    expectedPrimary.includes('@') &&
    Boolean(cloudPrimary) &&
    cloudPrimary.includes('@');
  const notLegacyPrimary =
    expectedPrimary !== LEGACY_REMOVED_PRIMARY_EMAIL &&
    cloudPrimary !== LEGACY_REMOVED_PRIMARY_EMAIL;

  const primaryOk = nonEmptyPrimary && notLegacyPrimary && cloudPrimary === expectedPrimary;
  let primaryReason: string | null = null;

  if (!expectedPrimary || !expectedPrimary.includes('@')) {
    primaryReason = 'Email Admin Utama yang diharapkan tidak boleh kosong atau tidak valid.';
    mismatches.push(primaryReason);
  } else if (!cloudPrimary || !cloudPrimary.includes('@')) {
    primaryReason =
      'Email Admin Utama di Firestore (systemSettings/primary) kosong atau tidak ditemukan.';
    mismatches.push(primaryReason);
  } else if (cloudPrimary === LEGACY_REMOVED_PRIMARY_EMAIL) {
    primaryReason = `Email Admin Utama di Firestore masih merujuk akun lama (${LEGACY_REMOVED_PRIMARY_EMAIL}).`;
    mismatches.push(primaryReason);
  } else if (cloudPrimary !== expectedPrimary) {
    primaryReason = `primaryAdminEmail Firestore (${cloudPrimary}) tidak cocok dengan ${expectedPrimary}.`;
    mismatches.push(primaryReason);
  }

  const hasIdentityMaps = Boolean(input.expectedIdentities && input.firestoreDocs);
  const totalExpectedRecords =
    input.expected.participants +
    input.expected.rooms +
    input.expected.teachers +
    input.expected.allowlistAccounts +
    input.expected.examResults +
    (input.expected.hasGasSettings ? 1 : 0);

  if (totalExpectedRecords > 0 && !hasIdentityMaps) {
    mismatches.push(
      'Verifikasi identitas dokumen Firestore wajib tersedia (tidak boleh hanya memeriksa jumlah dokumen).'
    );
  }

  // 1. Participants
  const participantMissingIds: string[] = [];
  const participantFieldMismatches: string[] = [];
  let participantMatchedIds = 0;

  if (input.expectedIdentities && input.firestoreDocs) {
    for (const p of input.expectedIdentities.participants) {
      const docId = sanitizeFirestoreDocId(p.id, 'stu');
      const fsDoc = input.firestoreDocs.students.get(docId);
      if (!fsDoc) {
        participantMissingIds.push(docId);
        continue;
      }
      const expectedName = String(p.name || '').trim().slice(0, 120).toLowerCase();
      const expectedNisn = String(p.nisn || '-').trim().slice(0, 40).toLowerCase();
      const fsName = fsDoc.name.trim().toLowerCase();
      const fsNisn = fsDoc.nisn.trim().toLowerCase();
      const expectedKelas = p.kelas ? String(p.kelas).trim().slice(0, 50).toLowerCase() : '';
      const fsKelas = fsDoc.kelas ? fsDoc.kelas.trim().toLowerCase() : '';
      const kelasMismatch = Boolean(expectedKelas && fsKelas && fsKelas !== expectedKelas);
      const expectedStatus = p.status ? String(p.status).trim() : '';
      const fsStatus = fsDoc.status ? fsDoc.status.trim() : '';
      const statusMismatch = Boolean(expectedStatus && fsStatus && fsStatus !== expectedStatus);
      if (fsName !== expectedName || fsNisn !== expectedNisn || kelasMismatch || statusMismatch) {
        participantFieldMismatches.push(
          `Peserta ${docId}: lokal(${p.name}/${p.nisn}) != Firestore(${fsDoc.name}/${fsDoc.nisn})`
        );
      } else {
        participantMatchedIds += 1;
      }
    }
  }

  const participantsCountOk = input.firestoreCounts.students >= input.expected.participants;
  const participantsIdentityReady = input.expected.participants === 0 || hasIdentityMaps;
  const participantsOk =
    participantsCountOk &&
    participantsIdentityReady &&
    participantMissingIds.length === 0 &&
    participantFieldMismatches.length === 0;
  if (!participantsCountOk) {
    mismatches.push(
      `Jumlah peserta di Firestore (${input.firestoreCounts.students}) lebih kecil dari data server (${input.expected.participants}).`
    );
  }
  if (participantMissingIds.length > 0) {
    mismatches.push(
      `${participantMissingIds.length} dokumen peserta belum ditemukan di Firestore (contoh ID: ${participantMissingIds.slice(0, 5).join(', ')}).`
    );
  }
  if (participantFieldMismatches.length > 0) {
    mismatches.push(
      `${participantFieldMismatches.length} data identitas peserta (nama/NISN) tidak cocok dengan Firestore (${participantFieldMismatches.slice(0, 3).join('; ')}).`
    );
  }

  // 2. Rooms
  const roomMissingIds: string[] = [];
  const roomFieldMismatches: string[] = [];
  let roomMatchedIds = 0;

  if (input.expectedIdentities && input.firestoreDocs) {
    for (const r of input.expectedIdentities.rooms) {
      const safeTok = sanitizeFirestoreExamToken(r.token);
      const fsDoc = input.firestoreDocs.exams.get(safeTok);
      if (!fsDoc) {
        roomMissingIds.push(safeTok);
        continue;
      }
      const expectedTitle = String(r.title || `Ujian ${safeTok}`).trim().slice(0, 180).toLowerCase();
      const fsTitle = fsDoc.quizTitle.trim().toLowerCase();
      if (fsDoc.token.toUpperCase() !== safeTok || (expectedTitle && fsTitle !== expectedTitle)) {
        roomFieldMismatches.push(
          `Ruang ${safeTok}: lokal(${r.title}) != Firestore(${fsDoc.quizTitle})`
        );
      } else {
        roomMatchedIds += 1;
      }
    }
  }

  const roomsCountOk = input.firestoreCounts.exams >= input.expected.rooms;
  const roomsIdentityReady = input.expected.rooms === 0 || hasIdentityMaps;
  const roomsOk =
    roomsCountOk &&
    roomsIdentityReady &&
    roomMissingIds.length === 0 &&
    roomFieldMismatches.length === 0;
  if (!roomsCountOk) {
    mismatches.push(
      `Jumlah ruang ujian di Firestore (${input.firestoreCounts.exams}) lebih kecil dari data server (${input.expected.rooms}).`
    );
  }
  if (roomMissingIds.length > 0) {
    mismatches.push(
      `${roomMissingIds.length} token ruang ujian belum ada di Firestore (${roomMissingIds.slice(0, 5).join(', ')}).`
    );
  }
  if (roomFieldMismatches.length > 0) {
    mismatches.push(
      `${roomFieldMismatches.length} detail ruang ujian tidak cocok dengan Firestore (${roomFieldMismatches.slice(0, 3).join('; ')}).`
    );
  }

  // 3. GAS Settings (webAppSettings/primary)
  let gasMatchedConfig = true;
  let gasMissing = false;
  if (input.expected.hasGasSettings) {
    if (!input.firestoreCounts.hasWebAppSettings) {
      gasMissing = true;
      gasMatchedConfig = false;
      mismatches.push('Konfigurasi Web App (GAS Settings) belum ditemukan di Firestore (webAppSettings/primary).');
    } else if (!hasIdentityMaps || !input.expectedIdentities?.gasSettings || !input.firestoreDocs?.webAppSettings) {
      gasMatchedConfig = false;
      mismatches.push('Detail konfigurasi GAS Settings Firestore tidak tersedia untuk pencocokan.');
    } else {
      const expGas = input.expectedIdentities.gasSettings;
      const fsGas = input.firestoreDocs.webAppSettings;
      const expUrl = String(expGas.webAppUrl || '').trim().slice(0, 500);
      const fsUrl = String(fsGas.webAppUrl || '').trim();
      if (fsUrl !== expUrl) {
        gasMatchedConfig = false;
        mismatches.push('webAppUrl pada webAppSettings/primary Firestore tidak cocok dengan konfigurasi GAS server.');
      }
      if (
        (expGas.customCodeGsLength > 0 || fsGas.customCodeGsLength > 0) &&
        fsGas.customCodeGsSha256 !== expGas.customCodeGsSha256
      ) {
        gasMatchedConfig = false;
        mismatches.push('Kode Code.gs pada webAppSettings/primary Firestore tidak cocok dengan Code.gs server.');
      }
    }
  }
  const gasOk = (!input.expected.hasGasSettings || Boolean(input.firestoreCounts.hasWebAppSettings)) && gasMatchedConfig;

  // 4. Allowlist accounts (note: legacy removed email must NEVER hold Admin Sekolah in Firestore)
  const allowMissingIds: string[] = [];
  const allowFieldMismatches: string[] = [];
  let allowMatchedIds = 0;

  if (input.expectedIdentities && input.firestoreDocs) {
    const legacyFs = input.firestoreDocs.allowedAccounts.get(
      emailToFirestoreAllowlistId(LEGACY_REMOVED_PRIMARY_EMAIL)
    );
    if (legacyFs && legacyFs.isActive && legacyFs.role === 'Admin Sekolah') {
      allowFieldMismatches.push(
        `Email lama ${LEGACY_REMOVED_PRIMARY_EMAIL} masih aktif sebagai Admin Sekolah di allowedAccounts Firestore.`
      );
    }

    for (const acc of input.expectedIdentities.allowlistAccounts) {
      const cleanEmail = String(acc.email || '').trim().toLowerCase();
      if (!cleanEmail || cleanEmail === LEGACY_REMOVED_PRIMARY_EMAIL) continue;
      const docId = emailToFirestoreAllowlistId(cleanEmail);
      const fsDoc = input.firestoreDocs.allowedAccounts.get(docId);
      if (!fsDoc) {
        allowMissingIds.push(cleanEmail);
        continue;
      }
      const activeMismatch =
        acc.isActive !== undefined && fsDoc.isActive !== Boolean(acc.isActive);
      if (fsDoc.email.toLowerCase() !== cleanEmail || fsDoc.role !== acc.role || activeMismatch) {
        allowFieldMismatches.push(
          `Allowlist ${cleanEmail}: lokal(${acc.role}/${acc.isActive !== false ? 'Aktif' : 'Nonaktif'}) != Firestore(${fsDoc.role}/${fsDoc.isActive ? 'Aktif' : 'Nonaktif'})`
        );
      } else {
        allowMatchedIds += 1;
      }
    }
  }

  const expectedNonLegacyCount = input.expectedIdentities
    ? input.expectedIdentities.allowlistAccounts.filter(
        (a) => a.email.trim().toLowerCase() !== LEGACY_REMOVED_PRIMARY_EMAIL
      ).length
    : input.expected.allowlistAccounts;
  const allowlistCountOk = input.firestoreCounts.allowedAccounts >= expectedNonLegacyCount;
  const allowIdentityReady = expectedNonLegacyCount === 0 || hasIdentityMaps;
  const allowlistOk =
    allowlistCountOk &&
    allowIdentityReady &&
    allowMissingIds.length === 0 &&
    allowFieldMismatches.length === 0;
  if (!allowlistCountOk) {
    mismatches.push(
      `Jumlah allowlist di Firestore (${input.firestoreCounts.allowedAccounts}) lebih kecil dari data server (${expectedNonLegacyCount}).`
    );
  }
  if (allowMissingIds.length > 0) {
    mismatches.push(
      `${allowMissingIds.length} akun allowlist belum ditemukan di Firestore (${allowMissingIds.slice(0, 5).join(', ')}).`
    );
  }
  if (allowFieldMismatches.length > 0) {
    mismatches.push(
      `Ketidaksesuaian allowlist Firestore: ${allowFieldMismatches.slice(0, 3).join('; ')}.`
    );
  }

  // 5. Teachers
  const teacherMissingIds: string[] = [];
  const teacherFieldMismatches: string[] = [];
  let teacherMatchedIds = 0;

  if (input.expectedIdentities && input.firestoreDocs) {
    for (const t of input.expectedIdentities.teachers) {
      const cleanEmail = String(t.email || '').trim().toLowerCase();
      const docId = sanitizeFirestoreDocId(
        t.id || emailToFirestoreAllowlistId(cleanEmail),
        'teacher'
      );
      const fsDoc = input.firestoreDocs.teacherAccounts.get(docId);
      if (!fsDoc) {
        teacherMissingIds.push(cleanEmail || docId);
        continue;
      }
      const normalizedExpRole =
        t.role === 'Admin Sekolah' || t.role === 'Pengawas' ? t.role : t.role ? 'Guru Mapel' : '';
      const fsRole = String(fsDoc.role || '').trim();
      const roleMismatch = Boolean(normalizedExpRole && fsRole !== normalizedExpRole);
      if (fsDoc.email.toLowerCase() !== cleanEmail || roleMismatch) {
        teacherFieldMismatches.push(
          `Guru ${docId}: lokal(${cleanEmail}${normalizedExpRole ? `/${normalizedExpRole}` : ''}) != Firestore(${fsDoc.email}${fsRole ? `/${fsRole}` : ''})`
        );
      } else {
        teacherMatchedIds += 1;
      }
    }
  }

  const teachersCountOk = input.firestoreCounts.teacherAccounts >= input.expected.teachers;
  const teachersIdentityReady = input.expected.teachers === 0 || hasIdentityMaps;
  const teachersOk =
    teachersCountOk &&
    teachersIdentityReady &&
    teacherMissingIds.length === 0 &&
    teacherFieldMismatches.length === 0;
  if (!teachersCountOk) {
    mismatches.push(
      `Jumlah akun guru di Firestore (${input.firestoreCounts.teacherAccounts}) lebih kecil dari data server (${input.expected.teachers}).`
    );
  }
  if (teacherMissingIds.length > 0) {
    mismatches.push(
      `${teacherMissingIds.length} akun guru belum ditemukan di Firestore (${teacherMissingIds.slice(0, 5).join(', ')}).`
    );
  }
  if (teacherFieldMismatches.length > 0) {
    mismatches.push(
      `Ketidaksesuaian data guru di Firestore: ${teacherFieldMismatches.slice(0, 3).join('; ')}.`
    );
  }

  // 6. Exam Results
  const resultMissingIds: string[] = [];
  const resultFieldMismatches: string[] = [];
  let resultMatchedIds = 0;

  if (input.expectedIdentities && input.firestoreDocs) {
    for (const er of input.expectedIdentities.examResults) {
      const docId = sanitizeFirestoreDocId(er.id, 'res');
      const fsDoc = input.firestoreDocs.examResults.get(docId);
      if (!fsDoc) {
        resultMissingIds.push(docId);
        continue;
      }
      const expTok = sanitizeFirestoreExamToken(er.token || 'CBT');
      const expName = String(er.studentName || '').trim().slice(0, 120).toLowerCase();
      const expNisn = String(er.nisn || '-').trim().slice(0, 40).toLowerCase() || '-';
      const fsNisn = String(fsDoc.nisn || '-').trim().slice(0, 40).toLowerCase() || '-';
      const scoreMismatch =
        typeof er.score === 'number' &&
        typeof fsDoc.score === 'number' &&
        Math.round(er.score) !== Math.round(fsDoc.score);
      if (
        fsDoc.token.toUpperCase() !== expTok ||
        fsDoc.studentName.trim().toLowerCase() !== expName ||
        fsNisn !== expNisn ||
        scoreMismatch
      ) {
        resultFieldMismatches.push(
          `Hasil ${docId}: lokal(${er.studentName}/${expNisn}/${expTok}) != Firestore(${fsDoc.studentName}/${fsNisn}/${fsDoc.token})`
        );
      } else {
        resultMatchedIds += 1;
      }
    }
  }

  const resultsCountOk = input.firestoreCounts.examResults >= input.expected.examResults;
  const resultsIdentityReady = input.expected.examResults === 0 || hasIdentityMaps;
  const resultsOk =
    resultsCountOk &&
    resultsIdentityReady &&
    resultMissingIds.length === 0 &&
    resultFieldMismatches.length === 0;
  if (!resultsCountOk) {
    mismatches.push(
      `Jumlah hasil ujian di Firestore (${input.firestoreCounts.examResults}) lebih kecil dari data server (${input.expected.examResults}).`
    );
  }
  if (resultMissingIds.length > 0) {
    mismatches.push(
      `${resultMissingIds.length} dokumen hasil ujian belum ditemukan di Firestore (${resultMissingIds.slice(0, 5).join(', ')}).`
    );
  }
  if (resultFieldMismatches.length > 0) {
    mismatches.push(
      `Ketidaksesuaian hasil ujian di Firestore: ${resultFieldMismatches.slice(0, 3).join('; ')}.`
    );
  }

  const allChecksPassed =
    mismatches.length === 0 &&
    primaryOk &&
    participantsOk &&
    roomsOk &&
    gasOk &&
    allowlistOk &&
    teachersOk &&
    resultsOk;
  const status: MigrationVerificationStatus = allChecksPassed ? 'MIGRATION VERIFIED' : 'NOT VERIFIED';

  const matchedCollections: string[] = [];
  const unmatchedCollections: string[] = [];
  const trackCollection = (name: string, ok: boolean) => {
    if (ok) matchedCollections.push(name);
    else unmatchedCollections.push(name);
  };
  trackCollection('systemSettings/primary', primaryOk);
  trackCollection('students', participantsOk);
  trackCollection('exams', roomsOk);
  trackCollection('teacherAccounts', teachersOk);
  trackCollection('allowedAccounts', allowlistOk);
  trackCollection('examResults', resultsOk);
  trackCollection('webAppSettings/primary', gasOk);

  const verificationReport: MigrationVerificationReport = {
    status,
    verified: allChecksPassed,
    checkedAt,
    source: {
      sourceType: 'server_json_and_runtime',
      label: 'Data Server JSON & Memori Runtime',
      ...(input.activeDataDir ? { activeDataDir: input.activeDataDir } : {}),
      counts: {
        participants: input.expected.participants,
        rooms: input.expected.rooms,
        hasGasSettings: input.expected.hasGasSettings,
        allowlistAccounts: expectedNonLegacyCount,
        teachers: input.expected.teachers,
        examResults: input.expected.examResults,
        primaryAdminEmail: expectedPrimary,
      },
    },
    destination: {
      targetType: 'cloud_firestore_rest',
      label: 'Cloud Firestore (Autentikasi Admin Utama Google Firebase)',
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.databaseId ? { databaseId: input.databaseId } : {}),
      verificationMethod: source,
      starterTierClientAuthOnly: true,
      counts: {
        students: input.firestoreCounts.students,
        exams: input.firestoreCounts.exams,
        hasWebAppSettings: Boolean(input.firestoreCounts.hasWebAppSettings),
        allowedAccounts: input.firestoreCounts.allowedAccounts,
        teacherAccounts: input.firestoreCounts.teacherAccounts,
        examResults: input.firestoreCounts.examResults,
        primaryAdminEmail: cloudPrimary,
      },
    },
    matched: {
      collections: matchedCollections,
      counts: {
        participants: hasIdentityMaps ? participantMatchedIds : 0,
        rooms: hasIdentityMaps ? roomMatchedIds : 0,
        teachers: hasIdentityMaps ? teacherMatchedIds : 0,
        allowlistAccounts: hasIdentityMaps ? allowMatchedIds : 0,
        examResults: hasIdentityMaps ? resultMatchedIds : 0,
        gasSettings: gasOk,
        primaryAdminEmail: primaryOk,
      },
    },
    unmatched: {
      collections: unmatchedCollections,
      reasons: mismatches,
      byCollection: {
        participants: {
          missingIds: participantMissingIds.slice(0, 20),
          fieldMismatches: participantFieldMismatches.slice(0, 10),
        },
        rooms: {
          missingIds: roomMissingIds.slice(0, 20),
          fieldMismatches: roomFieldMismatches.slice(0, 10),
        },
        teachers: {
          missingIds: teacherMissingIds.slice(0, 20),
          fieldMismatches: teacherFieldMismatches.slice(0, 10),
        },
        allowlistAccounts: {
          missingIds: allowMissingIds.slice(0, 20),
          fieldMismatches: allowFieldMismatches.slice(0, 10),
        },
        examResults: {
          missingIds: resultMissingIds.slice(0, 20),
          fieldMismatches: resultFieldMismatches.slice(0, 10),
        },
        gasSettings: {
          missing: gasMissing,
          configMismatch: input.expected.hasGasSettings && !gasMissing && !gasMatchedConfig,
        },
        primaryAdmin: {
          reason: primaryReason,
        },
      },
    },
    primaryAdminStatus: {
      expectedEmail: expectedPrimary,
      firestoreEmail: cloudPrimary,
      ...(input.verifiedByEmail ? { verifiedByEmail: input.verifiedByEmail } : {}),
      nonEmpty: nonEmptyPrimary,
      notLegacyRemoved: notLegacyPrimary,
      matched: Boolean(expectedPrimary && cloudPrimary && expectedPrimary === cloudPrimary),
      ok: primaryOk,
    },
  };

  return {
    status,
    verified: allChecksPassed,
    checkedAt,
    verificationSource: source,
    mismatches,
    verificationReport,
    comparison: {
      participants: {
        local: input.expected.participants,
        firestore: input.firestoreCounts.students,
        ...(input.expectedIdentities
          ? {
              matchedIds: participantMatchedIds,
              missingIds: participantMissingIds.slice(0, 20),
              fieldMismatches: participantFieldMismatches.slice(0, 10),
            }
          : {}),
        ok: participantsOk,
      },
      rooms: {
        local: input.expected.rooms,
        firestore: input.firestoreCounts.exams,
        ...(input.expectedIdentities
          ? {
              matchedIds: roomMatchedIds,
              missingIds: roomMissingIds.slice(0, 20),
              fieldMismatches: roomFieldMismatches.slice(0, 10),
            }
          : {}),
        ok: roomsOk,
      },
      gasSettings: {
        local: input.expected.hasGasSettings,
        firestore: Boolean(input.firestoreCounts.hasWebAppSettings),
        matchedConfig: gasMatchedConfig,
        ok: gasOk,
      },
      allowlistAccounts: {
        local: expectedNonLegacyCount,
        firestore: input.firestoreCounts.allowedAccounts,
        ...(input.expectedIdentities
          ? {
              matchedIds: allowMatchedIds,
              missingIds: allowMissingIds.slice(0, 20),
              fieldMismatches: allowFieldMismatches.slice(0, 10),
            }
          : {}),
        ok: allowlistOk,
      },
      teachers: {
        local: input.expected.teachers,
        firestore: input.firestoreCounts.teacherAccounts,
        ...(input.expectedIdentities
          ? {
              matchedIds: teacherMatchedIds,
              missingIds: teacherMissingIds.slice(0, 20),
              fieldMismatches: teacherFieldMismatches.slice(0, 10),
            }
          : {}),
        ok: teachersOk,
      },
      examResults: {
        local: input.expected.examResults,
        firestore: input.firestoreCounts.examResults,
        ...(input.expectedIdentities
          ? {
              matchedIds: resultMatchedIds,
              missingIds: resultMissingIds.slice(0, 20),
              fieldMismatches: resultFieldMismatches.slice(0, 10),
            }
          : {}),
        ok: resultsOk,
      },
      primaryAdminEmail: {
        expected: expectedPrimary,
        firestore: cloudPrimary,
        ok: primaryOk,
      },
    },
  };
}

function getFsString(doc: any, field: string): string {
  const val = doc?.fields?.[field]?.stringValue;
  return typeof val === 'string' ? val : '';
}

function getFsBool(doc: any, field: string): boolean {
  return doc?.fields?.[field]?.booleanValue === true;
}

function getFsNumber(doc: any, field: string): number {
  const v = doc?.fields?.[field];
  if (!v || typeof v !== 'object') return 0;
  if (v.integerValue !== undefined) return Number(v.integerValue) || 0;
  if (v.doubleValue !== undefined) return Number(v.doubleValue) || 0;
  return 0;
}

function docIdFromFsName(name: unknown): string {
  const s = String(name || '').trim();
  const idx = s.lastIndexOf('/');
  return idx >= 0 ? s.slice(idx + 1) : s;
}

async function fetchFirestoreDocsViaBatchAndList(params: {
  baseUrl: string;
  baseDocsPath: string;
  collectionName: string;
  expectedDocIds: string[];
  primaryAdminEmail?: string;
  authHeaders: Record<string, string>;
  fetchImpl: typeof fetch;
}): Promise<{
  ok: true;
  docsMap: Map<string, any>;
  totalCount: number;
} | {
  ok: false;
  status: 403 | 503;
  message: string;
}> {
  const docsMap = new Map<string, any>();
  const uniqueExpected = Array.from(new Set(params.expectedDocIds.filter(Boolean)));

  // 1. batchGet every expected document ID in chunks of 100 (invokes Firestore `allow get` which directly authorizes isPrimaryAdmin())
  for (let i = 0; i < uniqueExpected.length; i += 100) {
    const chunk = uniqueExpected.slice(i, i + 100);
    const docNames = chunk.map(
      (id) => `${params.baseDocsPath}/${params.collectionName}/${encodeURIComponent(id)}`
    );
    const batchRes = await params.fetchImpl(`${params.baseUrl}:batchGet`, {
      method: 'POST',
      headers: params.authHeaders,
      body: JSON.stringify({ documents: docNames }),
      signal: AbortSignal.timeout(15000),
    });
    if (!batchRes.ok) {
      if (batchRes.status === 401 || batchRes.status === 403) {
        return {
          ok: false,
          status: 403,
          message: `Otorisasi Firestore ditolak saat memverifikasi koleksi ${params.collectionName}.`,
        };
      }
      return {
        ok: false,
        status: 503,
        message: `Gagal menghubungi Firestore saat membaca koleksi ${params.collectionName} (HTTP ${batchRes.status}).`,
      };
    }
    const batchJson = await batchRes.json();
    if (Array.isArray(batchJson)) {
      for (const item of batchJson) {
        if (item?.found?.name) {
          docsMap.set(docIdFromFsName(item.found.name), item.found);
        }
      }
    }
  }

  // 2. List collection pages OR run scoped structuredQuery filtered by primaryAdminEmail (matches firestore.rules isSharedWithUser)
  let listedCount = 0;
  let pageToken = '';
  let listSupported = true;
  let listDeniedByRules = false;
  try {
    do {
      const qs = pageToken
        ? `?pageSize=1000&pageToken=${encodeURIComponent(pageToken)}`
        : '?pageSize=1000';
      const listRes = await params.fetchImpl(
        `${params.baseUrl}/${encodeURIComponent(params.collectionName)}${qs}`,
        {
          method: 'GET',
          headers: params.authHeaders,
          signal: AbortSignal.timeout(15000),
        }
      );
      if (listRes.status === 401 || listRes.status === 403) {
        listSupported = false;
        listDeniedByRules = true;
        break;
      }
      if (!listRes.ok) {
        listSupported = false;
        break;
      }
      const listJson = (await listRes.json()) as { documents?: any[]; nextPageToken?: string };
      const docs = Array.isArray(listJson?.documents) ? listJson.documents : [];
      listedCount += docs.length;
      for (const d of docs) {
        if (d?.name) {
          docsMap.set(docIdFromFsName(d.name), d);
        }
      }
      pageToken = String(listJson?.nextPageToken || '').trim();
    } while (pageToken);
  } catch {
    listSupported = false;
  }

  const cleanPrimary = String(params.primaryAdminEmail || '').trim().toLowerCase();
  if (listDeniedByRules) {
    if (!cleanPrimary) {
      return {
        ok: false,
        status: 403,
        message: `Otorisasi Firestore ditolak saat membaca koleksi ${params.collectionName} (primaryAdminEmail kosong).`,
      };
    }
    try {
      const queryRes = await params.fetchImpl(`${params.baseUrl}:runQuery`, {
        method: 'POST',
        headers: params.authHeaders,
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: params.collectionName }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'primaryAdminEmail' },
                op: 'EQUAL',
                value: { stringValue: cleanPrimary },
              },
            },
          },
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (queryRes.status === 401 || queryRes.status === 403) {
        return {
          ok: false,
          status: 403,
          message: `Otorisasi Firestore ditolak saat menjalankan query terfilter pada koleksi ${params.collectionName}.`,
        };
      }
      if (queryRes.status >= 500 && uniqueExpected.length === 0) {
        return {
          ok: false,
          status: 503,
          message: `Cloud Firestore tidak tersedia saat membaca koleksi ${params.collectionName} (HTTP ${queryRes.status}).`,
        };
      }
      if (queryRes.ok) {
        const rows = (await queryRes.json()) as Array<{ document?: any }>;
        if (Array.isArray(rows)) {
          let qCount = 0;
          for (const row of rows) {
            if (row?.document?.name) {
              docsMap.set(docIdFromFsName(row.document.name), row.document);
              qCount += 1;
            }
          }
          listedCount = Math.max(listedCount, qCount);
          listSupported = true;
        }
      }
    } catch {
      if (uniqueExpected.length === 0) {
        return {
          ok: false,
          status: 503,
          message: `Gagal menghubungi Cloud Firestore saat membaca koleksi ${params.collectionName}.`,
        };
      }
    }
  }

  return {
    ok: true,
    docsMap,
    totalCount: listSupported ? Math.max(listedCount, docsMap.size) : docsMap.size,
  };
}

export async function verifyFirestoreMigrationFromServer(params: {
  projectId: string;
  databaseId?: string;
  firebaseIdToken: string;
  verifiedByEmail?: string;
  activeDataDir?: string;
  expected: {
    primaryAdminEmail: string;
    participants: Array<{ id: string; name: string; nisn: string; kelas?: string; status?: string }>;
    rooms: Array<{ token: string; title: string }>;
    teachers: Array<{ id: string; email: string; role?: string }>;
    allowlistAccounts: Array<{ id?: string; email: string; role: string; isActive?: boolean }>;
    examResults: Array<{
      id: string;
      token: string;
      studentName: string;
      nisn: string;
      score?: number;
      maxScore?: number;
    }>;
    gasSettings: {
      hasSettings: boolean;
      webAppUrl: string;
      guruName: string;
      customCodeGs: string;
    };
  };
  firestoreBaseUrlOverride?: string;
  fetchImpl?: typeof fetch;
}): Promise<
  | {
      ok: true;
      httpStatus: 200 | 422;
      verification: MigrationVerificationResult;
      firestoreReadback: {
        checkedAt: string;
        firestoreCounts: MigrationVerificationInput['firestoreCounts'];
      };
    }
  | {
      ok: false;
      httpStatus: 403 | 503;
      reason: 'firestore_forbidden' | 'firestore_unavailable';
      message: string;
      verificationReport: MigrationVerificationReport;
    }
> {
  const fetchFn = params.fetchImpl ?? fetch;
  const cleanProjectId = String(params.projectId || '').trim();
  const cleanDbId = String(params.databaseId || '(default)').trim() || '(default)';
  const expectedSummaryCounts = {
    participants: params.expected.participants.length,
    rooms: params.expected.rooms.length,
    hasGasSettings: params.expected.gasSettings.hasSettings,
    allowlistAccounts: params.expected.allowlistAccounts.filter(
      (a) => String(a.email || '').trim().toLowerCase() !== LEGACY_REMOVED_PRIMARY_EMAIL
    ).length,
    teachers: params.expected.teachers.length,
    examResults: params.expected.examResults.length,
    primaryAdminEmail: String(params.expected.primaryAdminEmail || '').trim().toLowerCase(),
  };

  if (!cleanProjectId) {
    const msg = 'Konfigurasi Firebase projectId belum tersedia di server.';
    return {
      ok: false,
      httpStatus: 503,
      reason: 'firestore_unavailable',
      message: msg,
      verificationReport: buildFailedMigrationReport({
        reason: msg,
        expected: expectedSummaryCounts,
        projectId: cleanProjectId,
        databaseId: cleanDbId,
        verifiedByEmail: params.verifiedByEmail,
        activeDataDir: params.activeDataDir,
      }),
    };
  }

  const baseDocsPath = `projects/${encodeURIComponent(cleanProjectId)}/databases/${encodeURIComponent(
    cleanDbId
  )}/documents`;
  const baseUrl = params.firestoreBaseUrlOverride
    ? `${params.firestoreBaseUrlOverride.replace(/\/+$/, '')}/${baseDocsPath}`
    : `https://firestore.googleapis.com/v1/${baseDocsPath}`;

  const authHeaders = {
    Authorization: `Bearer ${params.firebaseIdToken}`,
    'Content-Type': 'application/json',
  };

  try {
    // 1. Read systemSettings/primary and webAppSettings/primary directly from Firestore
    const [sysRes, gasRes] = await Promise.all([
      fetchFn(`${baseUrl}/systemSettings/primary`, {
        method: 'GET',
        headers: authHeaders,
        signal: AbortSignal.timeout(15000),
      }),
      fetchFn(`${baseUrl}/webAppSettings/primary`, {
        method: 'GET',
        headers: authHeaders,
        signal: AbortSignal.timeout(15000),
      }),
    ]);

    if (sysRes.status === 401 || sysRes.status === 403 || gasRes.status === 401 || gasRes.status === 403) {
      const targetDocLabel =
        sysRes.status === 401 || sysRes.status === 403
          ? 'systemSettings/primary'
          : 'webAppSettings/primary';
      const msg =
        `Akses membaca ${targetDocLabel} ditolak oleh Firestore Security Rules (Starter Tier memerlukan token Google Admin Utama yang terautentikasi).`;
      return {
        ok: false,
        httpStatus: 403,
        reason: 'firestore_forbidden',
        message: msg,
        verificationReport: buildFailedMigrationReport({
          reason: msg,
          expected: expectedSummaryCounts,
          projectId: cleanProjectId,
          databaseId: cleanDbId,
          verifiedByEmail: params.verifiedByEmail,
          activeDataDir: params.activeDataDir,
        }),
      };
    }
    if (sysRes.status >= 500 || (gasRes.status >= 500 && gasRes.status !== 404)) {
      const msg = 'Cloud Firestore tidak dapat dijangkau saat verifikasi migrasi.';
      return {
        ok: false,
        httpStatus: 503,
        reason: 'firestore_unavailable',
        message: msg,
        verificationReport: buildFailedMigrationReport({
          reason: msg,
          expected: expectedSummaryCounts,
          projectId: cleanProjectId,
          databaseId: cleanDbId,
          verifiedByEmail: params.verifiedByEmail,
          activeDataDir: params.activeDataDir,
        }),
      };
    }

    const sysDoc = sysRes.ok ? await sysRes.json() : null;
    const gasDoc = gasRes.ok ? await gasRes.json() : null;

    const cloudPrimaryEmail = sysDoc
      ? getFsString(sysDoc, 'primaryAdminEmail').trim().toLowerCase()
      : '';
    const cloudMigrationApproved = sysDoc ? getFsBool(sysDoc, 'migrationApproved') : false;

    const fsWebUrl = gasDoc ? getFsString(gasDoc, 'webAppUrl').trim() : '';
    const fsGuruName = gasDoc ? getFsString(gasDoc, 'guruName').trim() : '';
    const fsCodeGs = gasDoc ? getFsString(gasDoc, 'customCodeGs') : '';
    const hasWebAppSettings = Boolean(gasDoc && (fsWebUrl || fsCodeGs));

    // 2. Verify all 5 collections via batchGet + paginated list directly against Firestore
    const expectedParticipants = params.expected.participants.map((p) => ({
      id: sanitizeFirestoreDocId(p.id, 'stu'),
      name: p.name,
      nisn: p.nisn,
      ...(p.kelas ? { kelas: p.kelas } : {}),
      ...(p.status ? { status: p.status } : {}),
    }));
    const expectedRooms = params.expected.rooms.map((r) => ({
      token: sanitizeFirestoreExamToken(r.token),
      title: r.title,
    }));
    const expectedTeachers = params.expected.teachers.map((t) => ({
      id: sanitizeFirestoreDocId(
        t.id || emailToFirestoreAllowlistId(String(t.email || '').toLowerCase()),
        'teacher'
      ),
      email: String(t.email || '').trim().toLowerCase(),
      role: t.role,
    }));
    const expectedAllowlist = params.expected.allowlistAccounts.map((a) => ({
      id: emailToFirestoreAllowlistId(a.email),
      email: String(a.email || '').trim().toLowerCase(),
      role: a.role,
      ...(a.isActive !== undefined ? { isActive: a.isActive } : {}),
    }));
    const expectedResults = params.expected.examResults.map((r) => ({
      id: sanitizeFirestoreDocId(r.id, 'res'),
      token: sanitizeFirestoreExamToken(r.token || 'CBT'),
      studentName: r.studentName,
      nisn: r.nisn,
      ...(typeof r.score === 'number' ? { score: r.score } : {}),
      ...(typeof r.maxScore === 'number' ? { maxScore: r.maxScore } : {}),
    }));

    const scopeEmail = cloudPrimaryEmail || String(params.expected.primaryAdminEmail || '').trim().toLowerCase();
    const [studentsRes, examsRes, teachersRes, allowlistRes, resultsRes] = await Promise.all([
      fetchFirestoreDocsViaBatchAndList({
        baseUrl,
        baseDocsPath,
        collectionName: 'students',
        expectedDocIds: expectedParticipants.map((p) => p.id),
        primaryAdminEmail: scopeEmail,
        authHeaders,
        fetchImpl: fetchFn,
      }),
      fetchFirestoreDocsViaBatchAndList({
        baseUrl,
        baseDocsPath,
        collectionName: 'exams',
        expectedDocIds: expectedRooms.map((r) => r.token),
        primaryAdminEmail: scopeEmail,
        authHeaders,
        fetchImpl: fetchFn,
      }),
      fetchFirestoreDocsViaBatchAndList({
        baseUrl,
        baseDocsPath,
        collectionName: 'teacherAccounts',
        expectedDocIds: expectedTeachers.map((t) => t.id),
        primaryAdminEmail: scopeEmail,
        authHeaders,
        fetchImpl: fetchFn,
      }),
      fetchFirestoreDocsViaBatchAndList({
        baseUrl,
        baseDocsPath,
        collectionName: 'allowedAccounts',
        expectedDocIds: Array.from(
          new Set([
            ...expectedAllowlist.map((a) => a.id),
            emailToFirestoreAllowlistId(LEGACY_REMOVED_PRIMARY_EMAIL),
          ])
        ),
        primaryAdminEmail: scopeEmail,
        authHeaders,
        fetchImpl: fetchFn,
      }),
      fetchFirestoreDocsViaBatchAndList({
        baseUrl,
        baseDocsPath,
        collectionName: 'examResults',
        expectedDocIds: expectedResults.map((r) => r.id),
        primaryAdminEmail: scopeEmail,
        authHeaders,
        fetchImpl: fetchFn,
      }),
    ]);

    for (const colRes of [studentsRes, examsRes, teachersRes, allowlistRes, resultsRes]) {
      if (!colRes.ok) {
        return {
          ok: false,
          httpStatus: colRes.status,
          reason: colRes.status === 403 ? 'firestore_forbidden' : 'firestore_unavailable',
          message: colRes.message,
          verificationReport: buildFailedMigrationReport({
            reason: colRes.message,
            expected: expectedSummaryCounts,
            projectId: cleanProjectId,
            databaseId: cleanDbId,
            verifiedByEmail: params.verifiedByEmail,
            activeDataDir: params.activeDataDir,
          }),
        };
      }
    }

    const studentsOkRes = studentsRes as Extract<typeof studentsRes, { ok: true }>;
    const examsOkRes = examsRes as Extract<typeof examsRes, { ok: true }>;
    const teachersOkRes = teachersRes as Extract<typeof teachersRes, { ok: true }>;
    const allowOkRes = allowlistRes as Extract<typeof allowlistRes, { ok: true }>;
    const resultsOkRes = resultsRes as Extract<typeof resultsRes, { ok: true }>;

    const firestoreDocs: FirestoreDocumentIdentityMap = {
      students: new Map(
        Array.from(studentsOkRes.docsMap.entries()).map(([id, d]) => [
          id,
          {
            id: getFsString(d, 'id') || id,
            name: getFsString(d, 'name'),
            nisn: getFsString(d, 'nisn'),
            kelas: getFsString(d, 'kelas'),
            status: getFsString(d, 'status'),
          },
        ])
      ),
      exams: new Map(
        Array.from(examsOkRes.docsMap.entries()).map(([id, d]) => [
          id,
          {
            token: getFsString(d, 'token') || id,
            quizTitle: getFsString(d, 'quizTitle'),
          },
        ])
      ),
      teacherAccounts: new Map(
        Array.from(teachersOkRes.docsMap.entries()).map(([id, d]) => [
          id,
          {
            id: getFsString(d, 'id') || id,
            email: getFsString(d, 'email').toLowerCase(),
            role: getFsString(d, 'role'),
          },
        ])
      ),
      allowedAccounts: new Map(
        Array.from(allowOkRes.docsMap.entries()).map(([id, d]) => [
          id,
          {
            id: getFsString(d, 'id') || id,
            email: getFsString(d, 'email').toLowerCase(),
            role: getFsString(d, 'role'),
            isActive: getFsBool(d, 'isActive'),
          },
        ])
      ),
      examResults: new Map(
        Array.from(resultsOkRes.docsMap.entries()).map(([id, d]) => [
          id,
          {
            id: getFsString(d, 'id') || id,
            token: getFsString(d, 'token'),
            studentName: getFsString(d, 'studentName'),
            nisn: getFsString(d, 'nisn'),
            score: d?.fields?.score !== undefined ? getFsNumber(d, 'score') : undefined,
            maxScore: d?.fields?.maxScore !== undefined ? getFsNumber(d, 'maxScore') : undefined,
          },
        ])
      ),
      webAppSettings: {
        exists: hasWebAppSettings,
        webAppUrl: fsWebUrl,
        guruName: fsGuruName,
        customCodeGsSha256: sha256Text(fsCodeGs),
        customCodeGsLength: fsCodeGs.length,
      },
    };

    const firestoreCounts: MigrationVerificationInput['firestoreCounts'] = {
      students: studentsOkRes.totalCount,
      exams: examsOkRes.totalCount,
      hasWebAppSettings,
      allowedAccounts: allowOkRes.totalCount,
      teacherAccounts: teachersOkRes.totalCount,
      examResults: resultsOkRes.totalCount,
      primaryAdminEmail: cloudPrimaryEmail,
      migrationApproved: cloudMigrationApproved,
    };

    const expectedGasTruncatedCode = String(params.expected.gasSettings.customCodeGs || '').slice(
      0,
      120000
    );

    const verification = validateMigrationCounts({
      verificationSource: 'firestore_server_rest',
      projectId: cleanProjectId,
      databaseId: cleanDbId,
      verifiedByEmail: params.verifiedByEmail,
      activeDataDir: params.activeDataDir,
      expected: {
        participants: expectedParticipants.length,
        rooms: expectedRooms.length,
        hasGasSettings: params.expected.gasSettings.hasSettings,
        allowlistAccounts: expectedAllowlist.length,
        teachers: expectedTeachers.length,
        examResults: expectedResults.length,
        primaryAdminEmail: params.expected.primaryAdminEmail,
      },
      firestoreCounts,
      expectedIdentities: {
        participants: expectedParticipants,
        rooms: expectedRooms,
        teachers: expectedTeachers,
        allowlistAccounts: expectedAllowlist,
        examResults: expectedResults,
        gasSettings: {
          hasSettings: params.expected.gasSettings.hasSettings,
          webAppUrl: String(params.expected.gasSettings.webAppUrl || '').trim().slice(0, 500),
          guruName: String(params.expected.gasSettings.guruName || 'Guru').trim().slice(0, 120),
          customCodeGsSha256: sha256Text(expectedGasTruncatedCode),
          customCodeGsLength: expectedGasTruncatedCode.length,
        },
      },
      firestoreDocs,
    });

    return {
      ok: true,
      httpStatus: verification.verified ? 200 : 422,
      verification,
      firestoreReadback: {
        checkedAt: verification.checkedAt,
        firestoreCounts,
      },
    };
  } catch (err: any) {
    const msg = err?.message || 'Gagal menghubungi server Cloud Firestore untuk verifikasi.';
    return {
      ok: false,
      httpStatus: 503,
      reason: 'firestore_unavailable',
      message: msg,
      verificationReport: buildFailedMigrationReport({
        reason: msg,
        expected: expectedSummaryCounts,
        projectId: cleanProjectId,
        databaseId: cleanDbId,
        verifiedByEmail: params.verifiedByEmail,
        activeDataDir: params.activeDataDir,
      }),
    };
  }
}

export async function fetchFirestoreHydrationDataFromServer(params: {
  projectId: string;
  databaseId?: string;
  firebaseIdToken: string;
  primaryAdminEmail?: string;
  firestoreBaseUrlOverride?: string;
  fetchImpl?: typeof fetch;
}): Promise<
  | {
      ok: true;
      participants: any[];
      rooms: any[];
      examResults: any[];
      teachers: any[];
      gasSettings: Record<string, any> | null;
      allowlist: { allowlistEnabled: boolean; accounts: any[] } | null;
      questionKeys?: Record<string, any>;
    }
  | {
      ok: false;
      status: 403 | 503;
      message: string;
    }
> {
  const fetchFn = params.fetchImpl ?? fetch;
  const cleanProjectId = String(params.projectId || '').trim();
  const cleanDbId = String(params.databaseId || '(default)').trim() || '(default)';
  if (!cleanProjectId) {
    return { ok: false, status: 503, message: 'Firebase projectId belum terkonfigurasi.' };
  }
  const baseDocsPath = `projects/${encodeURIComponent(cleanProjectId)}/databases/${encodeURIComponent(
    cleanDbId
  )}/documents`;
  const baseUrl = params.firestoreBaseUrlOverride
    ? `${params.firestoreBaseUrlOverride.replace(/\/+$/, '')}/${baseDocsPath}`
    : `https://firestore.googleapis.com/v1/${baseDocsPath}`;
  const authHeaders = {
    Authorization: `Bearer ${params.firebaseIdToken}`,
    'Content-Type': 'application/json',
  };

  try {
    const [sysRes, gasRes] = await Promise.all([
      fetchFn(`${baseUrl}/systemSettings/primary`, { method: 'GET', headers: authHeaders }),
      fetchFn(`${baseUrl}/webAppSettings/primary`, { method: 'GET', headers: authHeaders }),
    ]);
    const sysDoc = sysRes.ok ? await sysRes.json() : null;
    const gasDoc = gasRes.ok ? await gasRes.json() : null;
    const scopeEmail =
      (sysDoc ? getFsString(sysDoc, 'primaryAdminEmail').trim().toLowerCase() : '') ||
      String(params.primaryAdminEmail || '').trim().toLowerCase();

    const [studentsCol, examsCol, resultsCol, allowCol, teachersCol, questionKeysCol] = await Promise.all([
      fetchFirestoreDocsViaBatchAndList({
        baseUrl,
        baseDocsPath,
        collectionName: 'students',
        expectedDocIds: [],
        primaryAdminEmail: scopeEmail,
        authHeaders,
        fetchImpl: fetchFn,
      }),
      fetchFirestoreDocsViaBatchAndList({
        baseUrl,
        baseDocsPath,
        collectionName: 'exams',
        expectedDocIds: [],
        primaryAdminEmail: scopeEmail,
        authHeaders,
        fetchImpl: fetchFn,
      }),
      fetchFirestoreDocsViaBatchAndList({
        baseUrl,
        baseDocsPath,
        collectionName: 'examResults',
        expectedDocIds: [],
        primaryAdminEmail: scopeEmail,
        authHeaders,
        fetchImpl: fetchFn,
      }),
      fetchFirestoreDocsViaBatchAndList({
        baseUrl,
        baseDocsPath,
        collectionName: 'allowedAccounts',
        expectedDocIds: [],
        primaryAdminEmail: scopeEmail,
        authHeaders,
        fetchImpl: fetchFn,
      }),
      fetchFirestoreDocsViaBatchAndList({
        baseUrl,
        baseDocsPath,
        collectionName: 'teacherAccounts',
        expectedDocIds: [],
        primaryAdminEmail: scopeEmail,
        authHeaders,
        fetchImpl: fetchFn,
      }),
      fetchFirestoreDocsViaBatchAndList({
        baseUrl,
        baseDocsPath,
        collectionName: 'questionKeys',
        expectedDocIds: [],
        primaryAdminEmail: scopeEmail,
        authHeaders,
        fetchImpl: fetchFn,
      }),
    ]);

    if (!studentsCol.ok || !examsCol.ok || !resultsCol.ok || !allowCol.ok) {
      return {
        ok: false,
        status: 403,
        message: 'Gagal membaca koleksi Firestore langsung dari server.',
      };
    }

    const participants = Array.from(studentsCol.docsMap.entries()).map(([id, d]) => ({
      id: getFsString(d, 'id') || id,
      name: getFsString(d, 'name'),
      nisn: getFsString(d, 'nisn') || '-',
      absen: getFsString(d, 'absen'),
      kelas: getFsString(d, 'kelas') || '-',
      ruang: getFsString(d, 'ruang'),
      sesi: getFsString(d, 'sesi'),
      roomNumber: getFsString(d, 'ruang'),
      email: getFsString(d, 'email'),
      gender: getFsString(d, 'gender'),
      status: getFsString(d, 'status') === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
      accessCode: getFsString(d, 'accessCode'),
      source: getFsString(d, 'source') === 'excel' ? 'excel' : 'manual',
    }));

    const rooms = Array.from(examsCol.docsMap.entries()).map(([id, d]) => ({
      token: getFsString(d, 'token') || id,
      quizTitle: getFsString(d, 'quizTitle'),
      subject: getFsString(d, 'subject'),
      grade: getFsString(d, 'grade'),
      totalQuestions: getFsNumber(d, 'totalQuestions'),
      durationMinutes: getFsNumber(d, 'durationMinutes'),
      maxViolations: Math.max(1, getFsNumber(d, 'maxViolations') || 3),
      waitingRoomEnabled: getFsBool(d, 'waitingRoomEnabled'),
      isExamStarted: getFsBool(d, 'isExamStarted'),
      isActive: getFsBool(d, 'isActive'),
      expiryDateTime: getFsString(d, 'expiryDateTime'),
      googleFormUrl: getFsString(d, 'googleFormUrl'),
      googleFormEditUrl: getFsString(d, 'googleFormEditUrl'),
      driveFolderUrl: getFsString(d, 'driveFolderUrl'),
    }));

    const examResults = Array.from(resultsCol.docsMap.entries()).map(([id, d]) => ({
      id: getFsString(d, 'id') || id,
      studentName: getFsString(d, 'studentName'),
      nisn: getFsString(d, 'nisn') || '-',
      kelas: getFsString(d, 'kelas') || '-',
      token: getFsString(d, 'token'),
      score: getFsNumber(d, 'score'),
      maxScore: Math.max(1, getFsNumber(d, 'maxScore') || 100),
      percentage: getFsNumber(d, 'percentage'),
      statusKetuntasan:
        getFsString(d, 'statusKetuntasan') === 'Tuntas' ? 'Tuntas' : 'Belum Tuntas',
      violations: getFsNumber(d, 'violations'),
      submittedAt: getFsString(d, 'submittedAt'),
      absen: getFsString(d, 'absen'),
      email: getFsString(d, 'email'),
      formId: getFsString(d, 'formId'),
      formTitle: getFsString(d, 'formTitle'),
      submittedTimestamp: getFsNumber(d, 'submittedTimestamp') || undefined,
    }));

    const teachers = teachersCol.ok
      ? Array.from(teachersCol.docsMap.entries())
          .map(([id, d]) => {
            const rawStatus = getFsString(d, 'status');
            const hasIsActiveField = Boolean(d?.fields && typeof d.fields === 'object' && 'isActive' in d.fields);
            const rawIsActive = hasIsActiveField ? getFsBool(d, 'isActive') : true;
            const active = rawStatus !== 'Nonaktif' && rawIsActive;
            return {
              id: getFsString(d, 'id') || id,
              name: getFsString(d, 'name'),
              email: getFsString(d, 'email').toLowerCase(),
              subject: getFsString(d, 'subject'),
              school: getFsString(d, 'school'),
              role: getFsString(d, 'role') || 'Guru Mapel',
              status: active ? 'Aktif' : 'Nonaktif',
              isActive: active,
              source: getFsString(d, 'source') === 'portal_daftar' ? 'portal_daftar' : 'pengaturan',
            };
          })
          .filter((t) => Boolean(t.email && t.name))
      : [];

    const gasSettings = gasDoc
      ? {
          webAppUrl: getFsString(gasDoc, 'webAppUrl'),
          guruName: getFsString(gasDoc, 'guruName') || 'Guru',
          shuffleQuestions: getFsBool(gasDoc, 'shuffleQuestions'),
          shuffleOptions: getFsBool(gasDoc, 'shuffleOptions'),
          customCodeGs: getFsString(gasDoc, 'customCodeGs'),
        }
      : null;

    const allowAccounts = Array.from(allowCol.docsMap.entries()).map(([id, d]) => ({
      id: getFsString(d, 'id') || id,
      email: getFsString(d, 'email').toLowerCase(),
      displayName: getFsString(d, 'displayName'),
      role: getFsString(d, 'role') || 'Guru Mapel',
      isActive: getFsBool(d, 'isActive'),
    }));

    const questionKeys: Record<string, any> = {};
    if (questionKeysCol.ok) {
      for (const [id, d] of questionKeysCol.docsMap.entries()) {
        const qId = getFsString(d, 'questionId') || id;
        const optValues = Array.isArray(d?.fields?.options?.arrayValue?.values)
          ? d.fields.options.arrayValue.values
              .map((item: any) => ({
                key: String(item?.mapValue?.fields?.key?.stringValue || '').trim(),
                text: String(item?.mapValue?.fields?.text?.stringValue || '').trim(),
              }))
              .filter((o: any) => o.key)
          : [];
        const catLabels = Array.isArray(d?.fields?.categoryLabels?.arrayValue?.values)
          ? d.fields.categoryLabels.arrayValue.values
              .map((v: any) => String(v?.stringValue || '').trim())
              .filter(Boolean)
          : [];
        const stmtValues = Array.isArray(d?.fields?.statements?.arrayValue?.values)
          ? d.fields.statements.arrayValue.values
              .map((item: any) => ({
                id: String(item?.mapValue?.fields?.id?.stringValue || '').trim(),
                text: String(item?.mapValue?.fields?.text?.stringValue || '').trim(),
                correctCategory: String(item?.mapValue?.fields?.correctCategory?.stringValue || '').trim(),
              }))
              .filter((s: any) => s.id)
          : [];
        questionKeys[qId] = {
          questionId: qId,
          ...(getFsString(d, 'examId') ? { examId: getFsString(d, 'examId') } : {}),
          subject: getFsString(d, 'subject') || 'Umum',
          grade: getFsString(d, 'grade') || 'SMP',
          number: Math.max(1, getFsNumber(d, 'number') || 1),
          type: getFsString(d, 'type') || 'pilihan_ganda',
          options: optValues,
          categoryLabels: catLabels,
          statements: stmtValues,
          correctAnswer: getFsString(d, 'correctAnswer'),
          points: getFsNumber(d, 'points') || 10,
          updatedAt: new Date().toISOString(),
        };
      }
    }

    return {
      ok: true,
      participants,
      rooms,
      examResults,
      teachers,
      gasSettings,
      allowlist: {
        allowlistEnabled: sysDoc ? getFsBool(sysDoc, 'allowlistEnabled') : true,
        accounts: allowAccounts,
      },
      questionKeys,
    };
  } catch (err: any) {
    return {
      ok: false,
      status: 503,
      message: err?.message || 'Gagal mengambil data pemulihan langsung dari Cloud Firestore.',
    };
  }
}
