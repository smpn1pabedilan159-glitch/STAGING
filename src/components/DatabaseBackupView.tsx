import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Database,
  HardDrive,
  Archive,
  FolderOpen,
  Download,
  Upload,
  RefreshCw,
  Check,
  ShieldCheck,
  ExternalLink,
  Settings,
  Trash2,
  AlertTriangle,
  Server,
  CloudUpload,
  RotateCcw,
} from 'lucide-react';
import {
  QuestionPackage,
  StudentScoreRecord,
  StudentViolationLog,
  ManagedTokenEntry,
  ExamParticipantRecord,
  TeacherAccount,
} from '../types';
import type {
  CloudActivityLogEntry,
  CloudRekapMetaMap,
  CloudSchoolPreferences,
  FirestoreServerReadbackResult,
  MigrationVerificationReport,
  MigrationVerificationStatus,
  ServerBackupMigrationPayload,
} from '../contexts/FirebaseContext';
import { ManualGoogleFormEntry } from './GoogleFormsView';
import { parseResponseJsonSafe } from '../utils/safeFetchJson';

const AUTO_ARCHIVE_CONFIG_KEY = 'soalpintar_auto_archive_config_v1';
const ARCHIVE_HISTORY_KEY = 'soalpintar_archive_history_v1';
const DRIVE_BACKUP_FOLDER_KEY = 'soalpintar_backup_drive_folder_v1';
const REFERENCE_LIBRARY_STORAGE_KEY = 'soalpintar_reference_library_v1';

const CLIENT_REDACTED_SECRET_FIELDS = [
  'passwordHash',
  'settingsPasswordHash',
  'apiSecret',
  'accessCode',
  'openExamAccessCodeHash',
  'password',
  'jwtSecret',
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

const CLIENT_REDACTED_KEYS_LOWER = new Set<string>([
  'passwordhash',
  'settingspasswordhash',
  'apisecret',
  'accesscode',
  'openexamaccesscodehash',
  'password',
  'jwtsecret',
  'jwt_secret',
  'ratelimitredisresttoken',
  'geminiapikey',
  'apikey',
  'privatekey',
  'bearertoken',
  'firebaseidtoken',
  'sessiontoken',
  'studentexamsessiontoken',
  'credential',
  'clientsecret',
]);

function sanitizeClientBackupValue<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeClientBackupValue(item)) as unknown as T;
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    const lower = k.toLowerCase();
    if (CLIENT_REDACTED_KEYS_LOWER.has(lower)) {
      const hasVal = typeof v === 'string' && v.trim().length > 0;
      if (lower === 'accesscode' && hasVal) out.hasAccessCode = true;
      else if (lower === 'passwordhash' && hasVal) out.hasPasswordHash = true;
      else if (lower === 'settingspasswordhash' && hasVal) out.hasSettingsPasswordHash = true;
      else if (lower === 'apisecret' && hasVal) out.hasApiSecret = true;
      else if (lower === 'openexamaccesscodehash' && hasVal) out.hasOpenExamAccessCode = true;
      continue;
    }
    out[k] = sanitizeClientBackupValue(v);
  }
  return out as T;
}

async function computeSha256Hex(text: string): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new Error('Browser tidak mendukung Web Crypto SHA-256.');
  }
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export interface AutoArchiveConfig {
  enabled: boolean;
  frequency: 'after_exam' | 'daily' | 'weekly' | 'manual';
  retentionDays: number; // 7 | 30 | 90 | 0 (all)
  includePackages: boolean;
  includeParticipants: boolean;
  includeTokens: boolean;
  includeScores: boolean;
  includeViolations: boolean;
  lastArchivedAt?: string;
}

interface ArchiveSnapshotMeta {
  id: string;
  createdAt: string;
  trigger: 'auto' | 'manual';
  counts: {
    packages: number;
    participants: number;
    tokens: number;
    scores: number;
    violations: number;
  };
  sizeKb: string;
  payloadJson?: string;
}

interface DeviceStorageStats {
  localStorageKb: number;
  localStorageQuotaKb: number;
  breakdown: Array<{ label: string; kb: number }>;
  deviceUsageMb: number | null;
  deviceQuotaMb: number | null;
  devicePercent: number | null;
  persisted: boolean | null;
  deviceMemoryGb: number | null;
}

interface RestorePreviewState {
  fileName: string;
  schemaVersion?: string;
  backupId?: string;
  exportedAt?: string;
  sha256?: string;
  checksumVerified: boolean;
  packages?: QuestionPackage[];
  participants?: ExamParticipantRecord[];
  tokens?: ManagedTokenEntry[];
  scores?: StudentScoreRecord[];
  violations?: StudentViolationLog[];
  manualForms?: ManualGoogleFormEntry[];
  rekapMeta?: CloudRekapMetaMap;
  schoolPreferences?: CloudSchoolPreferences;
  materialBank?: unknown[];
}

export interface DatabaseBackupViewProps {
  teacherName?: string;
  isPrimaryAdmin?: boolean;
  isFirebaseSignedIn?: boolean;
  packages: QuestionPackage[];
  scores: StudentScoreRecord[];
  violations: StudentViolationLog[];
  manualForms: ManualGoogleFormEntry[];
  tokens: ManagedTokenEntry[];
  participants: ExamParticipantRecord[];
  rekapMetaMap?: CloudRekapMetaMap;
  schoolPreferences?: CloudSchoolPreferences | null;
  gasSettingsSnapshot?: {
    webAppUrl: string;
    guruName: string;
    shuffleQuestions: boolean;
    shuffleOptions: boolean;
    customCodeGs: string;
    hasApiSecret?: boolean;
    hasSettingsPassword?: boolean;
  };
  allowlistSnapshot?: {
    primaryAdminEmail: string;
    allowlistEnabled: boolean;
    schoolName?: string;
    accounts: Array<{
      id: string;
      email: string;
      displayName: string;
      role: string;
      isActive: boolean;
    }>;
  };
  teacherAccounts?: TeacherAccount[];
  activityLogs?: CloudActivityLogEntry[];
  webAppUrl?: string;
  defaultDriveFolderUrl?: string;
  cloudArchiveConfig?: AutoArchiveConfig | null;
  cloudDriveFolderUrl?: string;
  onUpdateArchiveConfig?: (next: AutoArchiveConfig) => void;
  onUpdateDriveFolderUrl?: (url: string) => void;
  onNavigate?: (tabId: string) => void;
  onMigrateServerBackupToCloud?: (
    payload: ServerBackupMigrationPayload,
    options?: { backupId?: string }
  ) => Promise<{
    success: boolean;
    verified?: boolean;
    summary: {
      participants: number;
      rooms: number;
      examResults: number;
      teachers: number;
      allowlistAccounts: number;
      gasSettingsSynced: boolean;
    };
    readback?: FirestoreServerReadbackResult;
    message: string;
  }>;
  onVerifyFirestoreReadback?: (backupId?: string) => Promise<{
    success: boolean;
    verified?: boolean;
    data?: FirestoreServerReadbackResult;
    message: string;
  }>;
  onHydrateServerFromCloud?: () => Promise<{
    success: boolean;
    message: string;
    counts?: Record<string, number>;
  }>;
  onRestoreBackup: (data: {
    packages?: QuestionPackage[];
    scores?: StudentScoreRecord[];
    violations?: StudentViolationLog[];
    manualForms?: ManualGoogleFormEntry[];
    tokens?: ManagedTokenEntry[];
    participants?: ExamParticipantRecord[];
    rekapMeta?: CloudRekapMetaMap;
    schoolPreferences?: CloudSchoolPreferences;
    materialBank?: unknown[];
  }) => Promise<void> | void;
}

const DEFAULT_ARCHIVE_CONFIG: AutoArchiveConfig = {
  enabled: true,
  frequency: 'daily',
  retentionDays: 30,
  includePackages: true,
  includeParticipants: true,
  includeTokens: true,
  includeScores: true,
  includeViolations: true,
};

function sanitizeExternalHttpUrl(raw: string, fallback = 'https://drive.google.com'): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return fallback;
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return trimmed;
  }
  return fallback;
}

function formatSizeMb(bytes: number): number {
  return Number((bytes / (1024 * 1024)).toFixed(2));
}

interface ServerStorageRedisStatus {
  storage: {
    checkedAt: string;
    dataDirConfigured: boolean;
    activeDataDir: string;
    isCloudRun: boolean;
    isProcessCwdEphemeral?: boolean;
    dataDirMountFsType?: string | null;
    isPersistentVolumeVerified?: boolean;
    persistentCloudPrimary?: string;
    ephemeralFilesystemWarning: boolean;
    totalExistingFiles: number;
    totalBytes: number;
    validationPassed: boolean;
    summaryCounts: {
      participants: number;
      rooms: number;
      hasGasSettings: boolean;
      customCodeGsLength: number;
      allowlistAccounts: number;
      primaryAdminEmail: string;
      teachers: number;
      examResults: number;
      bootstrapCompleted: boolean;
      openExamModeEnabled: boolean;
      deviceLogins: number;
    };
    runtimeCounts: {
      participants: number;
      rooms: number;
      teachers: number;
      allowlistAccounts: number;
      primaryAdminEmail: string;
      examResults: number;
      hasGasSettings: boolean;
      customCodeGsLength: number;
    };
    files: Array<{
      fileName: string;
      exists: boolean;
      sizeBytes: number;
      validJson: boolean;
      recordCount: number;
      permanentTarget: string;
      containsSecrets: boolean;
    }>;
    backups: Array<{
      backupFileName: string;
      backupId: string;
      createdAt: string;
      sha256: string;
      sizeBytes: number;
    }>;
    lastMigrationVerification: {
      status?: MigrationVerificationStatus;
      verified: boolean;
      checkedAt: string;
      verificationSource?: 'firestore_server_rest' | 'manual_unit';
      mismatches?: string[];
      verificationReport?: MigrationVerificationReport;
    } | null;
    errors: string[];
    warnings: string[];
  };
  redis: {
    configured: boolean;
    urlHost: string | null;
    tokenConfigured: boolean;
    connected: boolean;
    latencyMs?: number;
    checkedAt: string;
    error?: string;
    failClosedInProduction: boolean;
    failClosedCurrentlyActive: boolean;
  };
}

export const DatabaseBackupView: React.FC<DatabaseBackupViewProps> = ({
  teacherName = 'Admin Sekolah',
  isPrimaryAdmin = false,
  isFirebaseSignedIn = false,
  packages,
  scores,
  violations,
  manualForms,
  tokens,
  participants,
  rekapMetaMap = {},
  schoolPreferences = null,
  gasSettingsSnapshot,
  allowlistSnapshot,
  teacherAccounts = [],
  activityLogs = [],
  webAppUrl = '',
  defaultDriveFolderUrl = 'https://drive.google.com',
  cloudArchiveConfig,
  cloudDriveFolderUrl,
  onUpdateArchiveConfig,
  onUpdateDriveFolderUrl,
  onNavigate,
  onMigrateServerBackupToCloud,
  onVerifyFirestoreReadback,
  onHydrateServerFromCloud,
  onRestoreBackup,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isRefreshingStorage, setIsRefreshingStorage] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [restorePreview, setRestorePreview] = useState<RestorePreviewState | null>(null);
  const [serverStatus, setServerStatus] = useState<ServerStorageRedisStatus | null>(null);
  const [isLoadingServerStatus, setIsLoadingServerStatus] = useState(false);
  const [isCreatingServerBackup, setIsCreatingServerBackup] = useState(false);
  const [isMigratingToFirestore, setIsMigratingToFirestore] = useState(false);
  const [isHydratingServer, setIsHydratingServer] = useState(false);
  const [firestoreReadback, setFirestoreReadback] = useState<FirestoreServerReadbackResult | null>(
    null
  );
  const [pendingServerRestoreFile, setPendingServerRestoreFile] = useState<string | null>(null);
  const [isRestoringServerBackup, setIsRestoringServerBackup] = useState(false);

  const [storageStats, setStorageStats] = useState<DeviceStorageStats>({
    localStorageKb: 0,
    localStorageQuotaKb: 5120,
    breakdown: [],
    deviceUsageMb: null,
    deviceQuotaMb: null,
    devicePercent: null,
    persisted: null,
    deviceMemoryGb: null,
  });

  const [archiveConfig, setArchiveConfig] = useState<AutoArchiveConfig>(() => {
    if (cloudArchiveConfig) return { ...DEFAULT_ARCHIVE_CONFIG, ...cloudArchiveConfig };
    try {
      const raw = localStorage.getItem(AUTO_ARCHIVE_CONFIG_KEY);
      if (raw) {
        return { ...DEFAULT_ARCHIVE_CONFIG, ...JSON.parse(raw) };
      }
    } catch {
      // Ignore parse error
    }
    return DEFAULT_ARCHIVE_CONFIG;
  });
  const archiveConfigRef = useRef<AutoArchiveConfig>(archiveConfig);

  useEffect(() => {
    archiveConfigRef.current = archiveConfig;
  }, [archiveConfig]);

  const applyArchiveConfigUpdate = useCallback(
    (updater: (prev: AutoArchiveConfig) => AutoArchiveConfig) => {
      const next = updater(archiveConfigRef.current);
      archiveConfigRef.current = next;
      setArchiveConfig(next);
      onUpdateArchiveConfig?.(next);
    },
    [onUpdateArchiveConfig]
  );

  const [archiveHistory, setArchiveHistory] = useState<ArchiveSnapshotMeta[]>(() => {
    try {
      const raw = localStorage.getItem(ARCHIVE_HISTORY_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const stripped: ArchiveSnapshotMeta[] = parsed.map((item: any) => ({
            id: String(item.id || `arc-${Date.now()}`),
            createdAt: String(item.createdAt || new Date().toISOString()),
            trigger: item.trigger === 'auto' ? 'auto' : 'manual',
            counts: {
              packages: Number(item?.counts?.packages) || 0,
              participants: Number(item?.counts?.participants) || 0,
              tokens: Number(item?.counts?.tokens) || 0,
              scores: Number(item?.counts?.scores) || 0,
              violations: Number(item?.counts?.violations) || 0,
            },
            sizeKb: String(item.sizeKb || '0.0'),
          }));
          if (parsed.some((item: any) => typeof item?.payloadJson === 'string')) {
            localStorage.setItem(ARCHIVE_HISTORY_KEY, JSON.stringify(stripped));
          }
          return stripped;
        }
      }
    } catch {
      // Ignore parse error
    }
    return [];
  });

  const [driveFolderInput, setDriveFolderInput] = useState<string>(() => {
    if (cloudDriveFolderUrl && cloudDriveFolderUrl.trim()) return cloudDriveFolderUrl.trim();
    try {
      const saved = localStorage.getItem(DRIVE_BACKUP_FOLDER_KEY);
      if (saved && saved.trim()) return saved.trim();
    } catch {
      // Ignore storage error
    }
    return defaultDriveFolderUrl || 'https://drive.google.com';
  });

  useEffect(() => {
    if (cloudArchiveConfig) {
      setArchiveConfig((prev) => ({ ...DEFAULT_ARCHIVE_CONFIG, ...prev, ...cloudArchiveConfig }));
    }
  }, [cloudArchiveConfig]);

  useEffect(() => {
    if (cloudDriveFolderUrl && cloudDriveFolderUrl.trim()) {
      setDriveFolderInput(cloudDriveFolderUrl.trim());
    }
  }, [cloudDriveFolderUrl]);

  const [exportOptions, setExportOptions] = useState({
    packages: true,
    participants: true,
    tokens: true,
    scores: true,
    violations: true,
    manualForms: true,
    rekapMeta: true,
    schoolPreferences: true,
    gasSettings: true,
    allowlist: true,
    teacherAccounts: true,
    activityLogs: true,
    materialBank: true,
  });

  const readMaterialBankFromLocalStorage = useCallback((): unknown[] => {
    try {
      const raw = localStorage.getItem(REFERENCE_LIBRARY_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? sanitizeClientBackupValue(parsed) : [];
    } catch {
      return [];
    }
  }, []);

  const showToast = useCallback((msg: string) => {
    setErrorMsg(null);
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3800);
  }, []);

  const showError = useCallback((msg: string) => {
    setToastMsg(null);
    setErrorMsg(msg);
    setTimeout(() => setErrorMsg(null), 4500);
  }, []);

  const refreshStorageStats = useCallback(async () => {
    setIsRefreshingStorage(true);
    try {
      let totalBytes = 0;
      let outboxBytes = 0;
      let prefsBytes = 0;
      let sessionBytes = 0;
      let archiveMetaBytes = 0;

      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i) || '';
        const val = localStorage.getItem(key) || '';
        const bytes = (key.length + val.length) * 2;
        totalBytes += bytes;

        if (key.includes('outbox') || key.includes('device_locks')) {
          outboxBytes += bytes;
        } else if (key.includes('rekap') || key.includes('uts_') || key.includes('drive_folder') || key.includes('auto_archive')) {
          prefsBytes += bytes;
        } else if (key.includes('archive_history')) {
          archiveMetaBytes += bytes;
        } else {
          sessionBytes += bytes;
        }
      }

      let deviceUsageMb: number | null = null;
      let deviceQuotaMb: number | null = null;
      let devicePercent: number | null = null;
      let persisted: boolean | null = null;

      if (typeof navigator !== 'undefined' && navigator.storage) {
        try {
          if (typeof navigator.storage.estimate === 'function') {
            const est = await navigator.storage.estimate();
            if (typeof est.usage === 'number' && typeof est.quota === 'number' && est.quota > 0) {
              deviceUsageMb = formatSizeMb(est.usage);
              deviceQuotaMb = formatSizeMb(est.quota);
              devicePercent = Math.min(100, Number(((est.usage / est.quota) * 100).toFixed(2)));
            }
          }
          if (typeof navigator.storage.persisted === 'function') {
            persisted = await navigator.storage.persisted();
          }
        } catch {
          // StorageManager API unavailable in restricted context
        }
      }

      const deviceMemoryGb =
        typeof navigator !== 'undefined' &&
        typeof (navigator as Navigator & { deviceMemory?: number }).deviceMemory === 'number'
          ? Number((navigator as Navigator & { deviceMemory?: number }).deviceMemory)
          : null;

      setStorageStats({
        localStorageKb: Number((totalBytes / 1024).toFixed(1)),
        localStorageQuotaKb: 5120,
        breakdown: [
          { label: 'Outbox & Kunci Sementara', kb: Number((outboxBytes / 1024).toFixed(1)) },
          { label: 'Preferensi & Filter UI', kb: Number((prefsBytes / 1024).toFixed(1)) },
          { label: 'Sesi & Setting GAS', kb: Number((sessionBytes / 1024).toFixed(1)) },
          { label: 'Metadata Riwayat Arsip', kb: Number((archiveMetaBytes / 1024).toFixed(1)) },
        ],
        deviceUsageMb,
        deviceQuotaMb,
        devicePercent,
        persisted,
        deviceMemoryGb,
      });
    } finally {
      setIsRefreshingStorage(false);
    }
  }, []);

  useEffect(() => {
    refreshStorageStats();
  }, [
    refreshStorageStats,
    packages.length,
    scores.length,
    violations.length,
    tokens.length,
    participants.length,
    archiveHistory.length,
  ]);

  // Persist auto-archive config
  useEffect(() => {
    try {
      localStorage.setItem(AUTO_ARCHIVE_CONFIG_KEY, JSON.stringify(archiveConfig));
    } catch {
      // Ignore storage error
    }
  }, [archiveConfig]);

  const resolveLatestParticipants = useCallback(async (): Promise<ExamParticipantRecord[]> => {
    try {
      const res = await fetch('/api/participants', { credentials: 'include' });
      if (res.ok) {
        const data = await parseResponseJsonSafe(res);
        if (data?.success && Array.isArray(data.participants)) {
          return data.participants;
        }
      }
    } catch {
      // Fall back to prop participants
    }
    return participants;
  }, [participants]);

  const buildBackupObject = useCallback(
    async (opts = exportOptions) => {
      const rawParticipants = opts.participants ? await resolveLatestParticipants() : [];
      const sanitizedParticipants = sanitizeClientBackupValue(rawParticipants);
      const sanitizedPackages = opts.packages ? sanitizeClientBackupValue(packages) : [];
      const sanitizedTokens = opts.tokens ? sanitizeClientBackupValue(tokens) : [];
      const sanitizedScores = opts.scores ? sanitizeClientBackupValue(scores) : [];
      const sanitizedViolations = opts.violations ? sanitizeClientBackupValue(violations) : [];
      const sanitizedManualForms = opts.manualForms ? sanitizeClientBackupValue(manualForms) : [];
      const sanitizedRekapMeta = opts.rekapMeta ? sanitizeClientBackupValue(rekapMetaMap) : {};
      const sanitizedSchoolPrefs = opts.schoolPreferences
        ? sanitizeClientBackupValue(schoolPreferences || {})
        : null;
      const sanitizedGas = opts.gasSettings
        ? sanitizeClientBackupValue(
            gasSettingsSnapshot || {
              webAppUrl,
              guruName: teacherName,
              shuffleQuestions: false,
              shuffleOptions: false,
              customCodeGs: '',
            }
          )
        : null;
      const sanitizedAllowlist = opts.allowlist
        ? sanitizeClientBackupValue(allowlistSnapshot || null)
        : null;
      const sanitizedTeachers = opts.teacherAccounts
        ? sanitizeClientBackupValue(teacherAccounts)
        : [];
      const sanitizedActivityLogs = opts.activityLogs
        ? sanitizeClientBackupValue(activityLogs)
        : [];
      const materialBankItems = opts.materialBank ? readMaterialBankFromLocalStorage() : [];

      const dataPayload: Record<string, unknown> = {
        ...(opts.packages ? { packages: sanitizedPackages } : {}),
        ...(opts.participants ? { participants: sanitizedParticipants } : {}),
        ...(opts.tokens ? { tokens: sanitizedTokens } : {}),
        ...(opts.scores ? { scores: sanitizedScores } : {}),
        ...(opts.violations ? { violations: sanitizedViolations } : {}),
        ...(opts.manualForms ? { manualForms: sanitizedManualForms } : {}),
        ...(opts.rekapMeta ? { rekapMeta: sanitizedRekapMeta } : {}),
        ...(opts.schoolPreferences && sanitizedSchoolPrefs
          ? { schoolPreferences: sanitizedSchoolPrefs }
          : {}),
        ...(opts.gasSettings && sanitizedGas ? { gasSettings: sanitizedGas } : {}),
        ...(opts.allowlist && sanitizedAllowlist ? { allowlist: sanitizedAllowlist } : {}),
        ...(opts.teacherAccounts ? { teacherAccounts: sanitizedTeachers } : {}),
        ...(opts.activityLogs ? { activityLogs: sanitizedActivityLogs } : {}),
        ...(opts.materialBank ? { materialBank: materialBankItems } : {}),
      };

      const sectionChecksums: Record<
        string,
        { recordCount: number; sizeBytes: number; sha256: string }
      > = {};
      for (const [sectionKey, sectionVal] of Object.entries(dataPayload)) {
        const serializedSec = JSON.stringify(sectionVal, null, 2);
        const count = Array.isArray(sectionVal)
          ? sectionVal.length
          : sectionVal && typeof sectionVal === 'object'
            ? Object.keys(sectionVal as Record<string, unknown>).length
            : 0;
        sectionChecksums[sectionKey] = {
          recordCount: count,
          sizeBytes: new TextEncoder().encode(serializedSec).byteLength,
          sha256: await computeSha256Hex(serializedSec),
        };
      }

      const manifestCore = {
        algorithm: 'SHA-256' as const,
        totalSections: Object.keys(sectionChecksums).length,
        sectionChecksums,
      };
      const manifestSha256 = await computeSha256Hex(JSON.stringify(manifestCore, null, 2));
      const exportedAt = new Date().toISOString();
      const backupId = `full-bkp-${exportedAt.replace(/[:.]/g, '-')}-${Math.random()
        .toString(36)
        .slice(2, 8)}`;

      const bundleWithoutSha = {
        app: 'SoalPintar.ai',
        schemaVersion: 'soalpintar-full-backup-v2',
        backupId,
        exportedAt,
        exportedBy: teacherName,
        secretsSanitized: true,
        redactedSecretFields: [...CLIENT_REDACTED_SECRET_FIELDS],
        sourceIdentity: {
          app: 'SoalPintar.ai',
          projectId: 'gentle-magpie-mmn89',
          primaryAdminEmail: allowlistSnapshot?.primaryAdminEmail || '',
          exportedBy: teacherName,
        },
        counts: {
          packages: sanitizedPackages.length,
          participants: sanitizedParticipants.length,
          tokens: sanitizedTokens.length,
          scores: sanitizedScores.length,
          violations: sanitizedViolations.length,
          manualForms: sanitizedManualForms.length,
          rekapMeta: Object.keys(sanitizedRekapMeta).length,
          teacherAccounts: sanitizedTeachers.length,
          allowlistAccounts: sanitizedAllowlist?.accounts?.length || 0,
          activityLogs: sanitizedActivityLogs.length,
          materialBank: materialBankItems.length,
        },
        manifest: {
          ...manifestCore,
          manifestSha256,
        },
        data: dataPayload,
      };

      const sha256 = await computeSha256Hex(JSON.stringify(bundleWithoutSha, null, 2));
      return {
        ...bundleWithoutSha,
        sha256,
      };
    },
    [
      exportOptions,
      resolveLatestParticipants,
      teacherName,
      packages,
      tokens,
      scores,
      violations,
      manualForms,
      rekapMetaMap,
      schoolPreferences,
      gasSettingsSnapshot,
      webAppUrl,
      allowlistSnapshot,
      teacherAccounts,
      activityLogs,
      readMaterialBankFromLocalStorage,
    ]
  );

  const runArchiveSnapshot = useCallback(
    async (trigger: 'auto' | 'manual') => {
      const payload = await buildBackupObject({
        packages: archiveConfig.includePackages,
        participants: archiveConfig.includeParticipants,
        tokens: archiveConfig.includeTokens,
        scores: archiveConfig.includeScores,
        violations: archiveConfig.includeViolations,
        manualForms: true,
        rekapMeta: true,
        schoolPreferences: true,
        gasSettings: true,
        allowlist: true,
        teacherAccounts: true,
        activityLogs: true,
        materialBank: true,
      });

      const payloadJson = JSON.stringify(payload, null, 2);
      const sizeKb = (new Blob([payloadJson]).size / 1024).toFixed(1);
      const nowIso = new Date().toISOString();

      const newSnap: ArchiveSnapshotMeta = {
        id: `arc-${Date.now()}`,
        createdAt: nowIso,
        trigger,
        counts: {
          packages: payload.counts.packages,
          participants: payload.counts.participants,
          tokens: payload.counts.tokens,
          scores: payload.counts.scores,
          violations: payload.counts.violations,
        },
        sizeKb,
        payloadJson,
      };

      setArchiveHistory((prev) => {
        const next = [newSnap, ...prev].slice(0, 5);
        const metadataOnly = next.map(({ payloadJson: _drop, ...meta }) => meta);
        try {
          localStorage.setItem(ARCHIVE_HISTORY_KEY, JSON.stringify(metadataOnly));
        } catch {
          // Ignore storage error
        }
        return next;
      });

      applyArchiveConfigUpdate((prev) => ({ ...prev, lastArchivedAt: nowIso }));

      if (trigger === 'manual') {
        showToast(`Arsip terverifikasi SHA-256 berhasil dibuat (${sizeKb} KB).`);
      }
    },
    [archiveConfig, applyArchiveConfigUpdate, buildBackupObject, showToast]
  );

  // Automatic background archive check when frequency threshold elapsed
  useEffect(() => {
    if (!archiveConfig.enabled) return;
    if (archiveConfig.frequency !== 'daily' && archiveConfig.frequency !== 'weekly') return;

    const totalItems =
      packages.length + participants.length + tokens.length + scores.length + violations.length;
    if (totalItems === 0) return;

    const intervalMs =
      archiveConfig.frequency === 'weekly' ? 7 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
    const lastTs = archiveConfig.lastArchivedAt
      ? new Date(archiveConfig.lastArchivedAt).getTime()
      : 0;

    if (!lastTs || Date.now() - lastTs >= intervalMs) {
      runArchiveSnapshot('auto');
    }
  }, [
    archiveConfig.enabled,
    archiveConfig.frequency,
    archiveConfig.lastArchivedAt,
    packages.length,
    participants.length,
    tokens.length,
    scores.length,
    violations.length,
    runArchiveSnapshot,
  ]);

  const handleRequestPersistentStorage = async () => {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
      showError('Browser saat ini tidak mendukung permintaan penyimpanan persisten.');
      return;
    }
    try {
      const granted = await navigator.storage.persist();
      await refreshStorageStats();
      if (granted) {
        showToast('Penyimpanan persisten diaktifkan oleh browser.');
      } else {
        showToast('Browser tetap menggunakan mode penyimpanan standar.');
      }
    } catch {
      showError('Gagal memeriksa status penyimpanan persisten.');
    }
  };

  const triggerJsonDownload = (jsonText: string, fileName: string) => {
    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleDownloadJsonBackup = async (forDrive = false) => {
    setIsExporting(true);
    try {
      const payload = await buildBackupObject(exportOptions);
      const dateStr = new Date().toISOString().slice(0, 10);
      const fileName = `soalpintar-database-backup-${dateStr}.json`;
      triggerJsonDownload(JSON.stringify(payload, null, 2), fileName);
      if (forDrive) {
        showToast(
          `File ${fileName} berhasil diunduh. Unggah file tersebut ke folder Google Drive sekolah Anda.`
        );
      } else {
        showToast(`Cadangan JSON berhasil diunduh (${fileName}).`);
      }
    } catch {
      showError('Gagal membuat file cadangan JSON.');
    } finally {
      setIsExporting(false);
    }
  };

  const handleSaveDriveFolderUrl = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = driveFolderInput.trim();
    if (cleaned && !cleaned.startsWith('https://') && !cleaned.startsWith('http://')) {
      showError('Tautan Google Drive harus diawali dengan https://');
      return;
    }
    const finalUrl = cleaned || 'https://drive.google.com';
    setDriveFolderInput(finalUrl);
    onUpdateDriveFolderUrl?.(finalUrl);
    try {
      localStorage.setItem(DRIVE_BACKUP_FOLDER_KEY, finalUrl);
    } catch {
      // Ignore storage error
    }
    showToast('Tautan folder cadangan Google Drive disimpan.');
  };

  const handleJsonFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const source = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
      if (!source || typeof source !== 'object') {
        showError('Format file JSON tidak dikenali sebagai cadangan Soalpintar.ai.');
        return;
      }

      let checksumVerified = false;
      const isV2 =
        parsed?.schemaVersion === 'soalpintar-full-backup-v2' ||
        Boolean(parsed?.sha256 && parsed?.manifest);
      if (isV2) {
        const { sha256: recordedSha, ...withoutSha } = parsed as Record<string, any>;
        if (!recordedSha || typeof recordedSha !== 'string') {
          showError('Verifikasi SHA-256 gagal: file backup v2 tidak memiliki checksum SHA-256.');
          return;
        }
        const computedSha = await computeSha256Hex(JSON.stringify(withoutSha, null, 2));
        if (computedSha !== recordedSha) {
          showError('Verifikasi checksum SHA-256 gagal: file cadangan telah diubah atau rusak.');
          return;
        }
        if (parsed.manifest && typeof parsed.manifest === 'object') {
          const { manifestSha256: recordedManifestSha, ...manifestCore } = parsed.manifest;
          const computedManifestSha = await computeSha256Hex(
            JSON.stringify(manifestCore, null, 2)
          );
          if (!recordedManifestSha || computedManifestSha !== recordedManifestSha) {
            showError('Verifikasi checksum manifest gagal: manifest cadangan telah diubah.');
            return;
          }
          const sectionMap = parsed.manifest.sectionChecksums || {};
          for (const [secKey, secMeta] of Object.entries(sectionMap)) {
            const expectedSecSha = (secMeta as { sha256?: string })?.sha256;
            const actualSecVal = source[secKey];
            if (!expectedSecSha || actualSecVal === undefined) {
              showError(`Manifest bagian "${secKey}" tidak cocok dengan isi file cadangan.`);
              return;
            }
            const actualSecSha = await computeSha256Hex(JSON.stringify(actualSecVal, null, 2));
            if (actualSecSha !== expectedSecSha) {
              showError(`Checksum SHA-256 bagian "${secKey}" tidak cocok (data korup/diubah).`);
              return;
            }
          }
        }
        checksumVerified = true;
      }

      const preview: RestorePreviewState = {
        fileName: file.name,
        schemaVersion: typeof parsed?.schemaVersion === 'string' ? parsed.schemaVersion : '1.0',
        backupId: typeof parsed?.backupId === 'string' ? parsed.backupId : undefined,
        exportedAt: typeof parsed?.exportedAt === 'string' ? parsed.exportedAt : undefined,
        sha256: typeof parsed?.sha256 === 'string' ? parsed.sha256 : undefined,
        checksumVerified,
        packages: Array.isArray(source.packages) ? source.packages : undefined,
        participants: Array.isArray(source.participants) ? source.participants : undefined,
        tokens: Array.isArray(source.tokens) ? source.tokens : undefined,
        scores: Array.isArray(source.scores) ? source.scores : undefined,
        violations: Array.isArray(source.violations) ? source.violations : undefined,
        manualForms: Array.isArray(source.manualForms) ? source.manualForms : undefined,
        rekapMeta:
          source.rekapMeta && typeof source.rekapMeta === 'object' && !Array.isArray(source.rekapMeta)
            ? source.rekapMeta
            : undefined,
        schoolPreferences:
          source.schoolPreferences &&
          typeof source.schoolPreferences === 'object' &&
          !Array.isArray(source.schoolPreferences)
            ? source.schoolPreferences
            : undefined,
        materialBank: Array.isArray(source.materialBank) ? source.materialBank : undefined,
      };

      const hasAnySection = Boolean(
        preview.packages ||
          preview.participants ||
          preview.tokens ||
          preview.scores ||
          preview.violations ||
          preview.manualForms ||
          preview.rekapMeta ||
          preview.schoolPreferences ||
          preview.materialBank
      );

      if (!hasAnySection) {
        showError('File JSON tidak memuat koleksi data yang valid.');
        return;
      }

      setRestorePreview(preview);
    } catch {
      showError('File JSON rusak atau gagal verifikasi integritas.');
    }
  };

  const handleConfirmRestore = async () => {
    if (!restorePreview) return;
    setIsRestoring(true);
    try {
      await onRestoreBackup({
        packages: restorePreview.packages,
        participants: restorePreview.participants,
        tokens: restorePreview.tokens,
        scores: restorePreview.scores,
        violations: restorePreview.violations,
        manualForms: restorePreview.manualForms,
        rekapMeta: restorePreview.rekapMeta,
        schoolPreferences: restorePreview.schoolPreferences,
        materialBank: restorePreview.materialBank,
      });
      setRestorePreview(null);
      await refreshStorageStats();
      showToast('Data cadangan JSON berhasil dipulihkan dan diverifikasi.');
    } catch {
      showError('Gagal memulihkan data dari file JSON.');
    } finally {
      setIsRestoring(false);
    }
  };

  const handleDeleteArchiveSnapshot = (id: string) => {
    setArchiveHistory((prev) => {
      const next = prev.filter((item) => item.id !== id);
      const metadataOnly = next.map(({ payloadJson: _drop, ...meta }) => meta);
      try {
        localStorage.setItem(ARCHIVE_HISTORY_KEY, JSON.stringify(metadataOnly));
      } catch {
        // Ignore storage error
      }
      return next;
    });
    showToast('Metadata riwayat arsip dihapus.');
  };

  const fetchServerStorageStatus = useCallback(async () => {
    if (!isPrimaryAdmin) return;
    setIsLoadingServerStatus(true);
    try {
      const res = await fetch('/api/admin/storage-redis-status', {
        method: 'GET',
        credentials: 'include',
      });
      const data = await parseResponseJsonSafe(res);
      if (res.ok && data?.success && data.storage && data.redis) {
        setServerStatus({ storage: data.storage, redis: data.redis });
      }
    } catch {
      // Ignore background fetch error; Admin can click refresh button
    } finally {
      setIsLoadingServerStatus(false);
    }
  }, [isPrimaryAdmin]);

  useEffect(() => {
    if (isPrimaryAdmin) {
      void fetchServerStorageStatus();
    }
  }, [isPrimaryAdmin, fetchServerStorageStatus]);

  const handleCreateServerBackupOnly = async () => {
    if (!isPrimaryAdmin) return;
    setIsCreatingServerBackup(true);
    try {
      const bkpRes = await fetch('/api/admin/storage/backup-and-validate', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      });
      const bkpData = await parseResponseJsonSafe(bkpRes);
      if (!bkpRes.ok || !bkpData?.success || !bkpData?.backup) {
        showError(bkpData?.message || 'Gagal membuat snapshot backup server SHA-256.');
        return;
      }
      showToast(
        `Snapshot backup server tersimpan (${bkpData.backup.backupFileName}, sha256:${String(
          bkpData.backup.sha256 || ''
        ).slice(0, 12)}).`
      );
      await fetchServerStorageStatus();
    } catch {
      showError('Gagal membuat snapshot backup server terverifikasi.');
    } finally {
      setIsCreatingServerBackup(false);
    }
  };

  const handleBackupAndMigrateToFirestore = async () => {
    if (!isPrimaryAdmin) return;
    if (!isFirebaseSignedIn || !onMigrateServerBackupToCloud) {
      showError('Masuk dengan Google Firebase Admin Utama untuk memigrasikan data ke Firestore.');
      return;
    }
    setIsMigratingToFirestore(true);
    try {
      const bkpRes = await fetch('/api/admin/storage/backup-and-validate', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      });
      const bkpData = await parseResponseJsonSafe(bkpRes);
      if (!bkpRes.ok || !bkpData?.success || !bkpData?.migrationData) {
        showError(bkpData?.message || 'Gagal membuat backup pra-migrasi & validasi JSON.');
        return;
      }

      const migRes = await onMigrateServerBackupToCloud(bkpData.migrationData, {
        backupId: bkpData.backup?.backupId,
      });
      if (migRes.readback) {
        setFirestoreReadback(migRes.readback);
      }
      if (!migRes.success || !migRes.verified || !migRes.readback) {
        showError(
          migRes.message ||
            'Migrasi atau verifikasi langsung server ke Cloud Firestore belum lolos.'
        );
      } else {
        showToast(
          `Backup (${bkpData.backup?.backupId}) & verifikasi server Firestore lolos (${migRes.readback.firestoreCounts.students} siswa, ${migRes.readback.firestoreCounts.exams} ruang, ${migRes.readback.firestoreCounts.examResults} nilai).`
        );
      }
      await fetchServerStorageStatus();
    } catch {
      showError('Terjadi kesalahan saat backup & migrasi ke Cloud Firestore.');
    } finally {
      setIsMigratingToFirestore(false);
    }
  };

  const handleVerifyFirestoreReadbackOnly = async () => {
    if (!isPrimaryAdmin) return;
    if (!isFirebaseSignedIn || !onVerifyFirestoreReadback) {
      showError('Masuk dengan Google Firebase Admin Utama terlebih dahulu.');
      return;
    }
    setIsMigratingToFirestore(true);
    try {
      const latestBackupId = serverStatus?.storage?.backups?.[0]?.backupId;
      const rb = await onVerifyFirestoreReadback(latestBackupId);
      if (rb.data) {
        setFirestoreReadback(rb.data);
      }
      if (rb.success && rb.verified) {
        showToast(
          rb.message ||
            'Verifikasi langsung server terhadap Cloud Firestore cocok 100% dengan data server.'
        );
      } else {
        showError(
          rb.message ||
            'Verifikasi server terhadap Cloud Firestore belum cocok atau Email Admin Utama belum sesuai.'
        );
      }
      await fetchServerStorageStatus();
    } catch {
      showError('Gagal melakukan verifikasi server ke Cloud Firestore.');
    } finally {
      setIsMigratingToFirestore(false);
    }
  };

  const handleDownloadVerifiedServerBackup = async (backupFileName: string) => {
    try {
      const res = await fetch(
        `/api/admin/storage/backups/${encodeURIComponent(backupFileName)}`,
        {
          method: 'GET',
          credentials: 'include',
        }
      );
      if (!res.ok) {
        const errData = await parseResponseJsonSafe(res);
        showError(errData?.message || 'Gagal mengunduh file backup server.');
        return;
      }
      const rawText = await res.text();
      triggerJsonDownload(rawText, backupFileName);
      showToast(`Backup server terverifikasi diunduh (${backupFileName}).`);
    } catch {
      showError('Gagal mengunduh file backup server.');
    }
  };

  const handleHydrateServerClick = async () => {
    if (!onHydrateServerFromCloud) return;
    setIsHydratingServer(true);
    try {
      const res = await onHydrateServerFromCloud();
      if (res.success) {
        showToast(res.message);
        await fetchServerStorageStatus();
      } else {
        showError(res.message);
      }
    } catch {
      showError('Gagal memulihkan cache server dari Cloud Firestore.');
    } finally {
      setIsHydratingServer(false);
    }
  };

  const handleConfirmServerBackupRestore = async () => {
    if (!pendingServerRestoreFile) return;
    setIsRestoringServerBackup(true);
    try {
      const res = await fetch('/api/admin/storage/restore', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ backupFileName: pendingServerRestoreFile }),
      });
      const data = await parseResponseJsonSafe(res);
      if (res.ok && data?.success) {
        showToast(data.message || 'Backup server berhasil dipulihkan.');
        setPendingServerRestoreFile(null);
        await fetchServerStorageStatus();
      } else {
        showError(data?.message || 'Gagal memulihkan snapshot backup server.');
      }
    } catch {
      showError('Gagal menghubungi server saat memulihkan backup.');
    } finally {
      setIsRestoringServerBackup(false);
    }
  };

  const localUsagePercent = Math.min(
    100,
    Number(((storageStats.localStorageKb / storageStats.localStorageQuotaKb) * 100).toFixed(1))
  );
  const safeDriveHref = sanitizeExternalHttpUrl(driveFolderInput);
  const isGasConnected = Boolean(webAppUrl && webAppUrl.trim().startsWith('https://'));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <Database className="w-6 h-6 text-emerald-500" />
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Pengaturan &amp; Cadangan Database
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            Pantau kapasitas memori perangkat, sistem pengarsipan otomatis, folder cadangan Google Drive, serta ekspor atau pemulihan JSON.
          </p>
        </div>

        <button
          type="button"
          disabled={isExporting}
          onClick={() => handleDownloadJsonBackup(false)}
          className="self-start md:self-auto inline-flex items-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 disabled:opacity-60 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer shrink-0 shadow-xs"
        >
          <Download className="w-4 h-4" />
          <span>{isExporting ? 'Menyiapkan JSON...' : 'Unduh JSON Lengkap'}</span>
        </button>
      </div>

      {/* Main 2-column grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* 1. Penyimpanan Lokal & Status Kapasitas Memori Perangkat */}
        <section className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/90 rounded-2xl p-5 sm:p-6 shadow-xs flex flex-col justify-between gap-5">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-950/70 border border-indigo-200 dark:border-indigo-800/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                  <HardDrive className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                    Penyimpanan Lokal &amp; Kapasitas Memori Perangkat
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Pemakaian browser localStorage serta kuota penyimpanan perangkat secara langsung.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isRefreshingStorage}
                onClick={refreshStorageStats}
                title="Segarkan pengukuran kapasitas"
                className="p-2 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
              >
                <RefreshCw className={`w-4 h-4 ${isRefreshingStorage ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {/* Progress: localStorage */}
            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  Penyimpanan Lokal (localStorage)
                </span>
                <span className="font-mono tabular-nums text-slate-900 dark:text-white font-semibold">
                  {storageStats.localStorageKb} KB / {storageStats.localStorageQuotaKb} KB ({localUsagePercent}%)
                </span>
              </div>
              <div className="w-full h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    localUsagePercent > 80
                      ? 'bg-rose-500'
                      : localUsagePercent > 50
                      ? 'bg-amber-500'
                      : 'bg-indigo-500'
                  }`}
                  style={{ width: `${Math.max(localUsagePercent, 2)}%` }}
                />
              </div>
            </div>

            {/* Device browser quota via StorageManager API */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  Kapasitas Memori Browser Perangkat
                </span>
                <span className="font-mono tabular-nums text-slate-900 dark:text-white font-semibold">
                  {storageStats.deviceUsageMb !== null && storageStats.deviceQuotaMb !== null
                    ? `${storageStats.deviceUsageMb} MB / ${storageStats.deviceQuotaMb} MB (${storageStats.devicePercent}%)`
                    : 'Tidak dilaporkan browser'}
                </span>
              </div>
              {storageStats.devicePercent !== null && (
                <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                    style={{ width: `${Math.max(storageStats.devicePercent, 1)}%` }}
                  />
                </div>
              )}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                <span>
                  Mode Persisten:{' '}
                  <strong className="text-slate-700 dark:text-slate-200">
                    {storageStats.persisted === true
                      ? 'Aktif (Terlindungi)'
                      : storageStats.persisted === false
                      ? 'Standar'
                      : 'Tidak tersedia'}
                  </strong>
                </span>
                {storageStats.deviceMemoryGb !== null && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      RAM Perangkat:{' '}
                      <strong className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                        ~{storageStats.deviceMemoryGb} GB
                      </strong>
                    </span>
                  </>
                )}
              </div>
            </div>

            {/* Breakdown */}
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
              {storageStats.breakdown.map((row) => (
                <div key={row.label} className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400 truncate">{row.label}</span>
                  <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200 font-medium shrink-0">
                    {row.kb} KB
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-3 flex-wrap">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {packages.length} paket · {participants.length} peserta · {scores.length} nilai
            </span>
            <button
              type="button"
              onClick={handleRequestPersistentStorage}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-[#0e172a] hover:bg-slate-200 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
              <span>Cek Penyimpanan Persisten</span>
            </button>
          </div>
        </section>

        {/* 2. Status Sistem Pengarsipan Otomatis */}
        <section className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/90 rounded-2xl p-5 sm:p-6 shadow-xs flex flex-col justify-between gap-5">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-50 dark:bg-amber-950/70 border border-amber-200 dark:border-amber-800/60 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                  <Archive className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                    Status Sistem Pengarsipan Otomatis
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Jadwal pencadangan snapshot lokal berkala agar data ujian aman sebelum dibersihkan.
                  </p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={archiveConfig.enabled}
                onClick={() =>
                  applyArchiveConfigUpdate((prev) => ({ ...prev, enabled: !prev.enabled }))
                }
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
                  archiveConfig.enabled
                    ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                    : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                {archiveConfig.enabled ? 'Aktif' : 'Nonaktif'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Frekuensi Pengarsipan
                </label>
                <select
                  value={archiveConfig.frequency}
                  onChange={(e) => {
                    const nextFrequency = e.target.value as AutoArchiveConfig['frequency'];
                    applyArchiveConfigUpdate((prev) => ({
                      ...prev,
                      frequency: nextFrequency,
                    }));
                  }}
                  className="w-full text-xs px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="daily">Otomatis Harian (Setiap 24 Jam)</option>
                  <option value="weekly">Otomatis Mingguan (7 Hari)</option>
                  <option value="after_exam">Setelah Sesi Ujian</option>
                  <option value="manual">Hanya Manual</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Retensi Riwayat
                </label>
                <select
                  value={archiveConfig.retentionDays}
                  onChange={(e) => {
                    const nextRetention = Number(e.target.value) || 0;
                    applyArchiveConfigUpdate((prev) => ({
                      ...prev,
                      retentionDays: nextRetention,
                    }));
                  }}
                  className="w-full text-xs px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                >
                  <option value={7}>7 Hari Terakhir</option>
                  <option value={30}>30 Hari Terakhir</option>
                  <option value={90}>90 Hari Terakhir</option>
                  <option value={0}>Simpan Semua</option>
                </select>
              </div>
            </div>

            <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>Arsip terakhir:</span>
              <strong className="font-mono text-slate-700 dark:text-slate-200">
                {archiveConfig.lastArchivedAt
                  ? new Date(archiveConfig.lastArchivedAt).toLocaleString('id-ID')
                  : 'Belum pernah dijalankan'}
              </strong>
              <span aria-hidden="true">·</span>
              <span>{archiveHistory.length} snapshot tersimpan</span>
            </div>

            {archiveHistory.length > 0 && (
              <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-slate-800/80 max-h-36 overflow-y-auto pr-1">
                {archiveHistory.map((snap) => (
                  <div
                    key={snap.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200/80 dark:border-slate-800 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-slate-800 dark:text-slate-200 truncate">
                        {new Date(snap.createdAt).toLocaleString('id-ID')} ({snap.trigger === 'auto' ? 'Otomatis' : 'Manual'})
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                        {snap.counts.packages} bank · {snap.counts.participants} peserta · {snap.counts.scores} nilai · {snap.sizeKb} KB
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={async () => {
                          const jsonText =
                            snap.payloadJson ||
                            JSON.stringify(
                              await buildBackupObject({
                                packages: archiveConfig.includePackages,
                                participants: archiveConfig.includeParticipants,
                                tokens: archiveConfig.includeTokens,
                                scores: archiveConfig.includeScores,
                                violations: archiveConfig.includeViolations,
                                manualForms: true,
                                rekapMeta: true,
                                schoolPreferences: true,
                                gasSettings: true,
                                allowlist: true,
                                teacherAccounts: true,
                                activityLogs: true,
                                materialBank: true,
                              }),
                              null,
                              2
                            );
                          triggerJsonDownload(
                            jsonText,
                            `soalpintar-arsip-${snap.createdAt.slice(0, 10)}.json`
                          );
                        }}
                        title="Unduh snapshot arsip ini"
                        className="p-1.5 rounded-lg text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/60 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteArchiveSnapshot(snap.id)}
                        title="Hapus snapshot arsip"
                        className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/60 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80 flex justify-end">
            <button
              type="button"
              onClick={() => runArchiveSnapshot('manual')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              <Archive className="w-3.5 h-3.5" />
              <span>Jalankan Arsip Sekarang</span>
            </button>
          </div>
        </section>

        {/* 3. Google Drive */}
        <section className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/90 rounded-2xl p-5 sm:p-6 shadow-xs flex flex-col justify-between gap-5">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-sky-50 dark:bg-sky-950/70 border border-sky-200 dark:border-sky-800/60 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                  <FolderOpen className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                    Google Drive
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Integrasi folder kuis <span className="font-mono">v2-soalpintar.ai</span> serta tautan folder cadangan Google Drive sekolah.
                  </p>
                </div>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-3 flex-wrap">
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Status Koneksi Google Apps Script &amp; Drive
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {isGasConnected
                    ? 'Web App aktif — pembuatan form otomatis tersimpan di folder v2-soalpintar.ai.'
                    : 'Web App Google Drive belum dikonfigurasi pada Setting Web App.'}
                </div>
              </div>
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('settings_gas')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
                >
                  <Settings className="w-3.5 h-3.5" />
                  <span>Setting Web App</span>
                </button>
              )}
            </div>

            <form onSubmit={handleSaveDriveFolderUrl} className="space-y-2">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Tautan Folder Cadangan Google Drive Sekolah
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="url"
                  value={driveFolderInput}
                  onChange={(e) => setDriveFolderInput(e.target.value)}
                  placeholder="https://drive.google.com/drive/folders/..."
                  className="flex-1 text-xs px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-sky-500"
                />
                <button
                  type="submit"
                  className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold transition-colors cursor-pointer shrink-0"
                >
                  Simpan Tautan
                </button>
              </div>
            </form>
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
            <a
              href={safeDriveHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold transition-colors"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Buka Google Drive</span>
            </a>

            <button
              type="button"
              disabled={isExporting}
              onClick={() => handleDownloadJsonBackup(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-[#0e172a] hover:bg-slate-200 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-sky-500" />
              <span>Unduh JSON untuk Upload ke Drive</span>
            </button>
          </div>
        </section>

        {/* 4. Unduh JSON & Pemulihan Cadangan */}
        <section className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/90 rounded-2xl p-5 sm:p-6 shadow-xs flex flex-col justify-between gap-5">
          <div className="space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 dark:bg-emerald-950/70 border border-emerald-200 dark:border-emerald-800/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <Download className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  Unduh JSON &amp; Pemulihan Cadangan
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Pilih koleksi data untuk diekspor ke file JSON terstruktur atau pulihkan cadangan JSON sebelumnya.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
              {(
                [
                  { key: 'packages', label: 'Bank Soal', count: packages.length },
                  { key: 'participants', label: 'Peserta Ujian', count: participants.length },
                  { key: 'tokens', label: 'Token Ujian', count: tokens.length },
                  { key: 'scores', label: 'Nilai Siswa', count: scores.length },
                  { key: 'violations', label: 'Pelanggaran', count: violations.length },
                  { key: 'manualForms', label: 'Google Forms', count: manualForms.length },
                  { key: 'rekapMeta', label: 'Metadata Rekap', count: Object.keys(rekapMetaMap).length },
                  { key: 'schoolPreferences', label: 'Preferensi Sekolah', count: schoolPreferences ? 1 : 0 },
                  { key: 'gasSettings', label: 'Setelan GAS (Aman)', count: webAppUrl || gasSettingsSnapshot?.customCodeGs ? 1 : 0 },
                  { key: 'allowlist', label: 'Allowlist Akses', count: allowlistSnapshot?.accounts?.length || 0 },
                  { key: 'teacherAccounts', label: 'Direktori Guru', count: teacherAccounts.length },
                  { key: 'activityLogs', label: 'Log Aktivitas', count: activityLogs.length },
                  { key: 'materialBank', label: 'Bank Referensi', count: readMaterialBankFromLocalStorage().length },
                ] as const
              ).map((item) => (
                <label
                  key={item.key}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200/80 dark:border-slate-800 cursor-pointer select-none"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={exportOptions[item.key]}
                      onChange={(e) =>
                        setExportOptions((prev) => ({
                          ...prev,
                          [item.key]: e.target.checked,
                        }))
                      }
                      className="rounded border-slate-400 text-emerald-600 focus:ring-emerald-500"
                    />
                    <span className="text-slate-700 dark:text-slate-200 truncate">{item.label}</span>
                  </span>
                  <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                    {item.count}
                  </span>
                </label>
              ))}
            </div>
            <p className="text-[11px] text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 rounded-xl px-3 py-2">
              Ekspor JSON otomatis menyertakan manifest &amp; checksum SHA-256 serta menyingkirkan password, kode akses 7 digit, token sesi, dan API secret.
            </p>
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleJsonFilePicked}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-[#0e172a] hover:bg-slate-200 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 text-indigo-500" />
              <span>Pulihkan dari JSON</span>
            </button>

            <button
              type="button"
              disabled={isExporting}
              onClick={() => handleDownloadJsonBackup(false)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{isExporting ? 'Mengunduh...' : 'Unduh JSON'}</span>
            </button>
          </div>
        </section>
      </div>

      {/* 5. Audit Penyimpanan Permanen Server, Migrasi Firestore & Status Redis (Admin Utama) */}
      {isPrimaryAdmin && (
        <section className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/90 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800/60 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                <Server className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  Penyimpanan Permanen Server, Migrasi Firestore &amp; Rate Limiter Redis
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Audit volume <code className="font-mono">SOALPINTAR_DATA_DIR</code>, migrasi aman non-destruktif ke Cloud Firestore (Client SDK), dan status Redis REST fail-closed produksi.
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={isLoadingServerStatus}
              onClick={() => void fetchServerStorageStatus()}
              className="self-start sm:self-auto inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-[#0e172a] hover:bg-slate-200 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingServerStatus ? 'animate-spin' : ''}`} />
              <span>Segarkan Audit Server</span>
            </button>
          </div>

          {serverStatus && (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* SOALPINTAR_DATA_DIR Card */}
                <div className="p-4 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-800 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-800 dark:text-slate-100">
                      Direktori State Server (SOALPINTAR_DATA_DIR)
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-md font-semibold shrink-0 ${
                        serverStatus.storage.isPersistentVolumeVerified
                          ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                          : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {serverStatus.storage.isPersistentVolumeVerified
                        ? 'Volume Persisten Terverifikasi'
                        : serverStatus.storage.dataDirConfigured
                          ? 'SOALPINTAR_DATA_DIR (FS Sementara)'
                          : 'Default Kerja (Ephemeral)'}
                    </span>
                  </div>
                  <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400 break-all">
                    Path aktif: {serverStatus.storage.activeDataDir}
                    {serverStatus.storage.dataDirMountFsType
                      ? ` · FS: ${serverStatus.storage.dataDirMountFsType}`
                      : ''}
                  </div>
                  <div className="flex flex-wrap gap-3 text-[11px] text-slate-600 dark:text-slate-300 font-mono tabular-nums">
                    <span>File JSON: {serverStatus.storage.totalExistingFiles}</span>
                    <span>
                      Ukuran: {(serverStatus.storage.totalBytes / 1024).toFixed(1)} KB
                    </span>
                    <span>
                      Validasi:{' '}
                      {serverStatus.storage.validationPassed ? 'Valid' : 'Perlu Periksa'}
                    </span>
                    <span>
                      Cloud Utama: {serverStatus.storage.persistentCloudPrimary || 'firestore'}
                    </span>
                  </div>
                  {serverStatus.storage.ephemeralFilesystemWarning && (
                    <p className="text-[11px] text-amber-600 dark:text-amber-300">
                      Filesystem container ({serverStatus.storage.dataDirMountFsType || 'ephemeral'}) tidak persisten lintas restart. Cloud Firestore ditetapkan sebagai penyimpanan permanen utama; pastikan sinkronisasi &amp; verifikasi server aktif.
                    </p>
                  )}
                </div>

                {/* Redis REST Card */}
                <div className="p-4 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-800 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-800 dark:text-slate-100">
                      Rate Limiter Redis REST (RATE_LIMIT_REDIS_REST_*)
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-md font-semibold ${
                        serverStatus.redis.connected
                          ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                          : serverStatus.redis.configured
                            ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                            : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {serverStatus.redis.connected
                        ? 'Terhubung (PING: PONG)'
                        : serverStatus.redis.configured
                          ? 'Gagal Koneksi'
                          : 'Belum Dikonfigurasi'}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-300">
                    {serverStatus.redis.connected
                      ? `Terhubung aktif ke endpoint Redis REST${serverStatus.redis.urlHost ? ` (${serverStatus.redis.urlHost})` : ''}.`
                      : serverStatus.redis.configured
                        ? serverStatus.redis.error || 'Koneksi ke endpoint Redis REST gagal atau timeout.'
                        : 'RATE_LIMIT_REDIS_REST_URL dan RATE_LIMIT_REDIS_REST_TOKEN belum dikonfigurasi.'}
                  </p>
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="px-2 py-0.5 rounded-md bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-300 font-semibold">
                      Kebijakan Produksi: Fail-Closed HTTP 503 Aktif
                    </span>
                    {typeof serverStatus.redis.latencyMs === 'number' && (
                      <span className="font-mono text-slate-500 dark:text-slate-400">
                        {serverStatus.redis.latencyMs} ms
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Comparison table */}
              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-[#0e172a] text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-3.5 py-2.5 font-semibold">Entitas Data</th>
                      <th className="px-3.5 py-2.5 font-semibold">JSON Server</th>
                      <th className="px-3.5 py-2.5 font-semibold">Memori Runtime</th>
                      <th className="px-3.5 py-2.5 font-semibold">Readback Firestore</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800/80 font-mono tabular-nums text-slate-700 dark:text-slate-200">
                    <tr>
                      <td className="px-3.5 py-2 font-sans">Peserta Ujian</td>
                      <td className="px-3.5 py-2">{serverStatus.storage.summaryCounts.participants}</td>
                      <td className="px-3.5 py-2">{serverStatus.storage.runtimeCounts.participants}</td>
                      <td className="px-3.5 py-2">
                        {firestoreReadback ? firestoreReadback.firestoreCounts.students : '-'}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-3.5 py-2 font-sans">Ruang &amp; Token Ujian</td>
                      <td className="px-3.5 py-2">{serverStatus.storage.summaryCounts.rooms}</td>
                      <td className="px-3.5 py-2">{serverStatus.storage.runtimeCounts.rooms}</td>
                      <td className="px-3.5 py-2">
                        {firestoreReadback ? firestoreReadback.firestoreCounts.exams : '-'}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-3.5 py-2 font-sans">Pengaturan Web App GAS / Code.gs</td>
                      <td className="px-3.5 py-2">
                        {serverStatus.storage.summaryCounts.hasGasSettings ? 'Ada' : 'Kosong'}
                      </td>
                      <td className="px-3.5 py-2">
                        {serverStatus.storage.runtimeCounts.hasGasSettings ? 'Ada' : 'Kosong'}
                      </td>
                      <td className="px-3.5 py-2">
                        {firestoreReadback
                          ? firestoreReadback.firestoreCounts.hasWebAppSettings
                            ? 'Ada'
                            : 'Kosong'
                          : '-'}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-3.5 py-2 font-sans">Allowlist Google Sekolah</td>
                      <td className="px-3.5 py-2">{serverStatus.storage.summaryCounts.allowlistAccounts}</td>
                      <td className="px-3.5 py-2">{serverStatus.storage.runtimeCounts.allowlistAccounts}</td>
                      <td className="px-3.5 py-2">
                        {firestoreReadback ? firestoreReadback.firestoreCounts.allowedAccounts : '-'}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-3.5 py-2 font-sans">Akun Guru &amp; Pengawas</td>
                      <td className="px-3.5 py-2">{serverStatus.storage.summaryCounts.teachers}</td>
                      <td className="px-3.5 py-2">{serverStatus.storage.runtimeCounts.teachers}</td>
                      <td className="px-3.5 py-2">
                        {firestoreReadback ? firestoreReadback.firestoreCounts.teacherAccounts : '-'}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-3.5 py-2 font-sans">Buffer Rekap Nilai</td>
                      <td className="px-3.5 py-2">{serverStatus.storage.summaryCounts.examResults}</td>
                      <td className="px-3.5 py-2">{serverStatus.storage.runtimeCounts.examResults}</td>
                      <td className="px-3.5 py-2">
                        {firestoreReadback ? firestoreReadback.firestoreCounts.examResults : '-'}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-3.5 py-2 font-sans">Email Admin Utama</td>
                      <td className="px-3.5 py-2 truncate max-w-[180px]">
                        {serverStatus.storage.summaryCounts.primaryAdminEmail || '-'}
                      </td>
                      <td className="px-3.5 py-2 truncate max-w-[180px]">
                        {serverStatus.storage.runtimeCounts.primaryAdminEmail || '-'}
                      </td>
                      <td className="px-3.5 py-2 truncate max-w-[180px]">
                        {firestoreReadback
                          ? firestoreReadback.firestoreCounts.primaryAdminEmail || '(kosong)'
                          : '-'}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {(firestoreReadback || serverStatus.storage.lastMigrationVerification) && (() => {
                const activeReport =
                  firestoreReadback?.verificationReport ||
                  serverStatus.storage.lastMigrationVerification?.verificationReport ||
                  null;
                const isVerified = Boolean(
                  (firestoreReadback?.verified ??
                    serverStatus.storage.lastMigrationVerification?.verified) === true &&
                    (activeReport ? activeReport.status === 'MIGRATION VERIFIED' : true)
                );
                const statusBadgeLabel: MigrationVerificationStatus = isVerified
                  ? 'MIGRATION VERIFIED'
                  : 'NOT VERIFIED';
                const activeMismatches =
                  firestoreReadback?.mismatches ||
                  serverStatus.storage.lastMigrationVerification?.mismatches ||
                  activeReport?.unmatched?.reasons ||
                  [];

                const reportRows = activeReport
                  ? [
                      {
                        label: 'Peserta (students)',
                        sourceCount: String(activeReport.source.counts.participants),
                        destCount:
                          activeReport.destination.counts.students === null
                            ? 'Tidak dapat dibaca'
                            : String(activeReport.destination.counts.students),
                        matchedCount: `${activeReport.matched.counts.participants} cocok`,
                        unmatchedDetails: [
                          ...activeReport.unmatched.byCollection.participants.missingIds.map(
                            (id) => `Hilang: ${id}`
                          ),
                          ...activeReport.unmatched.byCollection.participants.fieldMismatches,
                        ],
                      },
                      {
                        label: 'Ruang Ujian (exams)',
                        sourceCount: String(activeReport.source.counts.rooms),
                        destCount:
                          activeReport.destination.counts.exams === null
                            ? 'Tidak dapat dibaca'
                            : String(activeReport.destination.counts.exams),
                        matchedCount: `${activeReport.matched.counts.rooms} cocok`,
                        unmatchedDetails: [
                          ...activeReport.unmatched.byCollection.rooms.missingIds.map(
                            (id) => `Hilang: ${id}`
                          ),
                          ...activeReport.unmatched.byCollection.rooms.fieldMismatches,
                        ],
                      },
                      {
                        label: 'Guru (teacherAccounts)',
                        sourceCount: String(activeReport.source.counts.teachers),
                        destCount:
                          activeReport.destination.counts.teacherAccounts === null
                            ? 'Tidak dapat dibaca'
                            : String(activeReport.destination.counts.teacherAccounts),
                        matchedCount: `${activeReport.matched.counts.teachers} cocok`,
                        unmatchedDetails: [
                          ...activeReport.unmatched.byCollection.teachers.missingIds.map(
                            (id) => `Hilang: ${id}`
                          ),
                          ...activeReport.unmatched.byCollection.teachers.fieldMismatches,
                        ],
                      },
                      {
                        label: 'Allowlist (allowedAccounts)',
                        sourceCount: String(activeReport.source.counts.allowlistAccounts),
                        destCount:
                          activeReport.destination.counts.allowedAccounts === null
                            ? 'Tidak dapat dibaca'
                            : String(activeReport.destination.counts.allowedAccounts),
                        matchedCount: `${activeReport.matched.counts.allowlistAccounts} cocok`,
                        unmatchedDetails: [
                          ...activeReport.unmatched.byCollection.allowlistAccounts.missingIds.map(
                            (id) => `Hilang: ${id}`
                          ),
                          ...activeReport.unmatched.byCollection.allowlistAccounts.fieldMismatches,
                        ],
                      },
                      {
                        label: 'Hasil Ujian (examResults)',
                        sourceCount: String(activeReport.source.counts.examResults),
                        destCount:
                          activeReport.destination.counts.examResults === null
                            ? 'Tidak dapat dibaca'
                            : String(activeReport.destination.counts.examResults),
                        matchedCount: `${activeReport.matched.counts.examResults} cocok`,
                        unmatchedDetails: [
                          ...activeReport.unmatched.byCollection.examResults.missingIds.map(
                            (id) => `Hilang: ${id}`
                          ),
                          ...activeReport.unmatched.byCollection.examResults.fieldMismatches,
                        ],
                      },
                      {
                        label: 'Konfigurasi GAS (webAppSettings/primary)',
                        sourceCount: activeReport.source.counts.hasGasSettings ? 'Ada (1)' : 'Kosong (0)',
                        destCount:
                          activeReport.destination.counts.hasWebAppSettings === null
                            ? 'Tidak dapat dibaca'
                            : activeReport.destination.counts.hasWebAppSettings
                              ? 'Ada (1)'
                              : 'Kosong (0)',
                        matchedCount: activeReport.matched.counts.gasSettings ? 'Cocok' : 'Tidak Cocok',
                        unmatchedDetails: [
                          ...(activeReport.unmatched.byCollection.gasSettings.missing
                            ? ['Dokumen webAppSettings/primary tidak ditemukan']
                            : []),
                          ...(activeReport.unmatched.byCollection.gasSettings.configMismatch
                            ? ['webAppUrl atau customCodeGs tidak cocok']
                            : []),
                        ],
                      },
                    ]
                  : [];

                return (
                  <div
                    className={`p-3.5 rounded-xl border text-xs space-y-3 ${
                      isVerified
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                        : 'bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 font-semibold">
                        <span
                          className={`px-2 py-0.5 rounded-md font-mono text-[11px] font-bold ${
                            isVerified
                              ? 'bg-emerald-600 text-white'
                              : 'bg-rose-600 text-white'
                          }`}
                        >
                          {statusBadgeLabel}
                        </span>
                        <span>
                          {isVerified
                            ? 'Verifikasi Migrasi Firestore Terkonfirmasi Server'
                            : 'Verifikasi Migrasi Firestore Belum Lolos'}
                        </span>
                      </div>
                      <span className="font-mono text-[11px]">
                        Metode:{' '}
                        {firestoreReadback?.verificationSource ||
                          serverStatus.storage.lastMigrationVerification?.verificationSource ||
                          'firestore_server_rest'}
                      </span>
                    </div>

                    {activeReport && (
                      <div className="space-y-2.5 text-[11px]">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <div className="p-2.5 rounded-lg bg-white/60 dark:bg-[#0e172a]/80 border border-slate-200/70 dark:border-slate-800 space-y-1 text-slate-700 dark:text-slate-200">
                            <div className="font-semibold">Sumber Data</div>
                            <div>{activeReport.source.label}</div>
                            {activeReport.source.activeDataDir && (
                              <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400 break-all">
                                {activeReport.source.activeDataDir}
                              </div>
                            )}
                          </div>
                          <div className="p-2.5 rounded-lg bg-white/60 dark:bg-[#0e172a]/80 border border-slate-200/70 dark:border-slate-800 space-y-1 text-slate-700 dark:text-slate-200">
                            <div className="font-semibold">Tujuan Data</div>
                            <div>{activeReport.destination.label}</div>
                            <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                              Project: {activeReport.destination.projectId || '-'} · DB:{' '}
                              {activeReport.destination.databaseId || '-'}
                            </div>
                          </div>
                        </div>

                        <div className="p-2.5 rounded-lg bg-white/60 dark:bg-[#0e172a]/80 border border-slate-200/70 dark:border-slate-800 space-y-1 text-slate-700 dark:text-slate-200">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold">Status Admin Utama (systemSettings/primary)</span>
                            <span
                              className={`font-mono font-semibold ${
                                activeReport.primaryAdminStatus.ok
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {activeReport.primaryAdminStatus.ok ? 'COCOK & VALID' : 'TIDAK VALID / TIDAK COCOK'}
                            </span>
                          </div>
                          <div className="font-mono text-[10px] grid grid-cols-1 sm:grid-cols-2 gap-1">
                            <span>Server: {activeReport.primaryAdminStatus.expectedEmail || '(kosong)'}</span>
                            <span>Firestore: {activeReport.primaryAdminStatus.firestoreEmail || '(kosong)'}</span>
                          </div>
                        </div>

                        <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-slate-800 bg-white/70 dark:bg-[#0e172a]/90 text-slate-700 dark:text-slate-200">
                          <table className="w-full text-left text-[11px]">
                            <thead className="bg-slate-100/80 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800">
                              <tr>
                                <th className="px-2.5 py-1.5 font-semibold">Koleksi</th>
                                <th className="px-2.5 py-1.5 font-semibold">Jumlah Sumber</th>
                                <th className="px-2.5 py-1.5 font-semibold">Jumlah Tujuan</th>
                                <th className="px-2.5 py-1.5 font-semibold">Data Cocok</th>
                                <th className="px-2.5 py-1.5 font-semibold">Data Tidak Cocok</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800 font-mono tabular-nums">
                              {reportRows.map((row) => (
                                <tr key={row.label}>
                                  <td className="px-2.5 py-1.5 font-sans font-medium">{row.label}</td>
                                  <td className="px-2.5 py-1.5">{row.sourceCount}</td>
                                  <td className="px-2.5 py-1.5">{row.destCount}</td>
                                  <td className="px-2.5 py-1.5">{row.matchedCount}</td>
                                  <td className="px-2.5 py-1.5 font-sans">
                                    {row.unmatchedDetails.length > 0
                                      ? row.unmatchedDetails.slice(0, 3).join('; ')
                                      : '-'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}

                    {activeMismatches.length > 0 && (
                      <ul className="list-disc pl-4 text-[11px] space-y-0.5">
                        {activeMismatches.map((m, idx) => (
                          <li key={idx}>{m}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })()}

              {/* Action buttons */}
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={isCreatingServerBackup || isMigratingToFirestore}
                  onClick={() => void handleCreateServerBackupOnly()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer"
                >
                  <Archive className="w-3.5 h-3.5" />
                  <span>
                    {isCreatingServerBackup
                      ? 'Membuat Snapshot...'
                      : 'Buat Snapshot Backup Server (SHA-256)'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={isMigratingToFirestore || isCreatingServerBackup || !isFirebaseSignedIn}
                  onClick={() => void handleBackupAndMigrateToFirestore()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer"
                >
                  <CloudUpload className="w-3.5 h-3.5" />
                  <span>
                    {isMigratingToFirestore
                      ? 'Memproses Backup & Migrasi...'
                      : 'Backup Pra-Migrasi & Sinkron ke Firestore'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={isMigratingToFirestore || !isFirebaseSignedIn}
                  onClick={() => void handleVerifyFirestoreReadbackOnly()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-[#0e172a] hover:bg-slate-200 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer disabled:opacity-60"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                  <span>Verifikasi Server ke Firestore</span>
                </button>

                <button
                  type="button"
                  disabled={isHydratingServer || !isFirebaseSignedIn}
                  onClick={() => void handleHydrateServerClick()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-[#0e172a] hover:bg-slate-200 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer disabled:opacity-60"
                >
                  <RotateCcw className={`w-3.5 h-3.5 text-sky-500 ${isHydratingServer ? 'animate-spin' : ''}`} />
                  <span>
                    {isHydratingServer
                      ? 'Memulihkan Cache Server...'
                      : 'Pulihkan Cache Server dari Firestore'}
                  </span>
                </button>
              </div>

              {/* Server Snapshot Backup List */}
              {serverStatus.storage.backups.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Snapshot Backup Server Terverifikasi ({serverStatus.storage.backups.length})
                  </div>
                  <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                    {serverStatus.storage.backups.map((b) => (
                      <div
                        key={b.backupFileName}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-800 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-mono text-[11px] font-semibold text-slate-800 dark:text-slate-200 truncate">
                            {b.backupFileName}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                            {new Date(b.createdAt).toLocaleString('id-ID')} · {(b.sizeBytes / 1024).toFixed(1)} KB · sha256:{b.sha256.slice(0, 12)}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleDownloadVerifiedServerBackup(b.backupFileName)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-300 font-semibold transition-colors cursor-pointer"
                          >
                            <Download className="w-3 h-3" />
                            <span>Unduh SHA-256</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingServerRestoreFile(b.backupFileName)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 font-semibold transition-colors cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Pulihkan</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* Server Backup Restore Confirmation Modal */}
      {pendingServerRestoreFile && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
          <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-indigo-950/60 border border-indigo-800/60 text-indigo-400 flex items-center justify-center shrink-0">
                <RotateCcw className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Pulihkan Snapshot Backup Server?
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 break-all">
                  Snapshot <strong className="font-mono text-slate-700 dark:text-slate-200">{pendingServerRestoreFile}</strong> akan diverifikasi checksum SHA-256 terlebih dahulu. Backup pengaman kondisi saat ini juga akan dibuat otomatis sebelum pemulihan.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                disabled={isRestoringServerBackup}
                onClick={() => setPendingServerRestoreFile(null)}
                className="px-4 py-2 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={isRestoringServerBackup}
                onClick={() => void handleConfirmServerBackupRestore()}
                className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition-colors cursor-pointer disabled:opacity-60"
              >
                {isRestoringServerBackup ? 'Memulihkan...' : 'Ya, Pulihkan Snapshot'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Restore JSON Confirmation Modal */}
      {restorePreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
          <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-indigo-950/60 border border-indigo-800/60 text-indigo-400 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Pulihkan Cadangan JSON?
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 break-all">
                  File: <strong className="text-slate-700 dark:text-slate-200">{restorePreview.fileName}</strong>
                  {restorePreview.exportedAt
                    ? ` · Diekspor ${new Date(restorePreview.exportedAt).toLocaleString('id-ID')}`
                    : ''}
                </p>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-800 text-xs space-y-1 text-slate-700 dark:text-slate-300 font-mono tabular-nums">
              <div
                className={`mb-2 px-2 py-1 rounded-md font-sans text-[11px] font-semibold ${
                  restorePreview.checksumVerified
                    ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                    : 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                }`}
              >
                {restorePreview.checksumVerified
                  ? `Checksum SHA-256 & Manifest Terverifikasi (${restorePreview.sha256?.slice(0, 12)})`
                  : 'Format Cadangan Lama (v1 tanpa checksum SHA-256)'}
              </div>
              {restorePreview.packages && <div>• Bank Soal: {restorePreview.packages.length} paket</div>}
              {restorePreview.participants && <div>• Peserta Ujian: {restorePreview.participants.length} peserta</div>}
              {restorePreview.tokens && <div>• Token Ujian: {restorePreview.tokens.length} token</div>}
              {restorePreview.scores && <div>• Nilai Siswa: {restorePreview.scores.length} nilai</div>}
              {restorePreview.violations && <div>• Pelanggaran: {restorePreview.violations.length} log</div>}
              {restorePreview.manualForms && <div>• Google Forms: {restorePreview.manualForms.length} form</div>}
              {restorePreview.rekapMeta && (
                <div>• Metadata Rekap: {Object.keys(restorePreview.rekapMeta).length} entri</div>
              )}
              {restorePreview.schoolPreferences && <div>• Preferensi Sekolah: 1 objek</div>}
              {restorePreview.materialBank && (
                <div>• Bank Referensi: {restorePreview.materialBank.length} item</div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                disabled={isRestoring}
                onClick={() => setRestorePreview(null)}
                className="px-4 py-2 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={isRestoring}
                onClick={handleConfirmRestore}
                className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition-colors cursor-pointer disabled:opacity-60"
              >
                {isRestoring ? 'Memulihkan...' : 'Ya, Pulihkan Data'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast / Error Notification */}
      {(toastMsg || errorMsg) && (
        <div className="fixed bottom-6 right-6 z-50">
          <div
            className={`flex items-center gap-2.5 px-4 py-3 rounded-xl border shadow-2xl text-xs font-medium ${
              errorMsg
                ? 'bg-rose-950 border-rose-800 text-rose-100'
                : 'bg-slate-900 border-slate-700 text-white'
            }`}
          >
            {errorMsg ? (
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            ) : (
              <Check className="w-4 h-4 text-emerald-400 shrink-0" />
            )}
            <span>{errorMsg || toastMsg}</span>
          </div>
        </div>
      )}
    </div>
  );
};
