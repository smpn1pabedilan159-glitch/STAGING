import type {
  ExamParticipantRecord,
  ManagedTokenEntry,
  QuestionPackage,
  StudentScoreRecord,
  StudentViolationLog,
  TeacherAccount,
} from '../types';

export interface OutboxManualFormEntry {
  id: string;
  label: string;
  url: string;
  createdAt: string;
  timeAgo?: string;
}

export interface OutboxWebAppSettings {
  webAppUrl: string;
  guruName: string;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  customCodeGs: string;
}

export interface OutboxRekapMetaEntry {
  formId?: string;
  editUrl?: string;
  title?: string;
  lastSyncedAt?: number;
  maxScore?: number;
  shuffleQuestions?: boolean;
  shuffleOptions?: boolean;
  items?: any[];
}

export interface OutboxSchoolPreferencesPatch {
  dismissedLiveTokens?: string[];
  hiddenFormKeys?: string[];
  utsSchedule?: {
    utsScheduled: boolean;
    utsDate: string;
    utsStudentCount: string;
    utsNotes: string;
  };
  printMeta?: {
    schoolName: string;
    academicYear: string;
    city: string;
    printDate: string;
    principalName: string;
    principalNip: string;
    subjectTeacherName: string;
    subjectTeacherNip: string;
  };
  autoArchiveConfig?: {
    enabled: boolean;
    frequency: 'after_exam' | 'daily' | 'weekly' | 'manual';
    retentionDays: number;
    includePackages: boolean;
    includeParticipants: boolean;
    includeTokens: boolean;
    includeScores: boolean;
    includeViolations: boolean;
    lastArchivedAt?: string;
  };
  driveBackupFolderUrl?: string;
}

export const TEMP_SYNC_OUTBOX_KEY = 'soalpintar_temp_sync_outbox_v1';

export const LEGACY_PERMANENT_STORAGE_KEYS = [
  'soalpintar_packages_v1',
  'soalpintar_scores_v1',
  'soalpintar_exam_participants_v1',
  'soalpintar_created_tokens_v2',
  'soalpintar_violations_v1',
  'soalpintar_manual_google_forms',
  'soalpintar_registered_teachers',
] as const;

export type LegacyPermanentStorageKey = (typeof LEGACY_PERMANENT_STORAGE_KEYS)[number];

export interface TempSyncOutbox {
  upsertPackages: QuestionPackage[];
  deletePackageIds: string[];
  upsertStudents: ExamParticipantRecord[];
  deleteStudentIds: string[];
  upsertTokens: ManagedTokenEntry[];
  deleteTokens: string[];
  upsertScores: StudentScoreRecord[];
  deleteScoreIds: string[];
  upsertManualForms: OutboxManualFormEntry[];
  deleteManualFormIds: string[];
  upsertViolations: StudentViolationLog[];
  deleteViolationIds: string[];
  pendingWebAppSettings: OutboxWebAppSettings | null;
  upsertRekapMeta: Record<string, OutboxRekapMetaEntry>;
  deleteRekapMetaKeys: string[];
  pendingSchoolPreferences: OutboxSchoolPreferencesPatch | null;
  updatedAt: number;
}

const EMPTY_OUTBOX: TempSyncOutbox = {
  upsertPackages: [],
  deletePackageIds: [],
  upsertStudents: [],
  deleteStudentIds: [],
  upsertTokens: [],
  deleteTokens: [],
  upsertScores: [],
  deleteScoreIds: [],
  upsertManualForms: [],
  deleteManualFormIds: [],
  upsertViolations: [],
  deleteViolationIds: [],
  pendingWebAppSettings: null,
  upsertRekapMeta: {},
  deleteRekapMetaKeys: [],
  pendingSchoolPreferences: null,
  updatedAt: 0,
};

export function readTempSyncOutbox(): TempSyncOutbox {
  if (typeof window === 'undefined') return { ...EMPTY_OUTBOX };
  try {
    const raw = localStorage.getItem(TEMP_SYNC_OUTBOX_KEY);
    if (!raw) return { ...EMPTY_OUTBOX };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...EMPTY_OUTBOX };
    return {
      upsertPackages: Array.isArray(parsed.upsertPackages) ? parsed.upsertPackages : [],
      deletePackageIds: Array.isArray(parsed.deletePackageIds) ? parsed.deletePackageIds.map(String) : [],
      upsertStudents: Array.isArray(parsed.upsertStudents) ? parsed.upsertStudents : [],
      deleteStudentIds: Array.isArray(parsed.deleteStudentIds) ? parsed.deleteStudentIds.map(String) : [],
      upsertTokens: Array.isArray(parsed.upsertTokens) ? parsed.upsertTokens : [],
      deleteTokens: Array.isArray(parsed.deleteTokens) ? parsed.deleteTokens.map(String) : [],
      upsertScores: Array.isArray(parsed.upsertScores) ? parsed.upsertScores : [],
      deleteScoreIds: Array.isArray(parsed.deleteScoreIds) ? parsed.deleteScoreIds.map(String) : [],
      upsertManualForms: Array.isArray(parsed.upsertManualForms) ? parsed.upsertManualForms : [],
      deleteManualFormIds: Array.isArray(parsed.deleteManualFormIds) ? parsed.deleteManualFormIds.map(String) : [],
      upsertViolations: Array.isArray(parsed.upsertViolations) ? parsed.upsertViolations : [],
      deleteViolationIds: Array.isArray(parsed.deleteViolationIds) ? parsed.deleteViolationIds.map(String) : [],
      pendingWebAppSettings:
        parsed.pendingWebAppSettings && typeof parsed.pendingWebAppSettings === 'object'
          ? parsed.pendingWebAppSettings
          : null,
      upsertRekapMeta:
        parsed.upsertRekapMeta && typeof parsed.upsertRekapMeta === 'object' && !Array.isArray(parsed.upsertRekapMeta)
          ? parsed.upsertRekapMeta
          : {},
      deleteRekapMetaKeys: Array.isArray(parsed.deleteRekapMetaKeys)
        ? parsed.deleteRekapMetaKeys.map(String)
        : [],
      pendingSchoolPreferences:
        parsed.pendingSchoolPreferences && typeof parsed.pendingSchoolPreferences === 'object'
          ? parsed.pendingSchoolPreferences
          : null,
      updatedAt: Number(parsed.updatedAt) || 0,
    };
  } catch {
    return { ...EMPTY_OUTBOX };
  }
}

export function isTempOutboxEmpty(box: TempSyncOutbox): boolean {
  return (
    box.upsertPackages.length === 0 &&
    box.deletePackageIds.length === 0 &&
    box.upsertStudents.length === 0 &&
    box.deleteStudentIds.length === 0 &&
    box.upsertTokens.length === 0 &&
    box.deleteTokens.length === 0 &&
    box.upsertScores.length === 0 &&
    box.deleteScoreIds.length === 0 &&
    box.upsertManualForms.length === 0 &&
    box.deleteManualFormIds.length === 0 &&
    box.upsertViolations.length === 0 &&
    box.deleteViolationIds.length === 0 &&
    box.pendingWebAppSettings === null &&
    Object.keys(box.upsertRekapMeta).length === 0 &&
    box.deleteRekapMetaKeys.length === 0 &&
    (box.pendingSchoolPreferences === null || Object.keys(box.pendingSchoolPreferences).length === 0)
  );
}

export function countTempSyncOutboxItems(box: TempSyncOutbox): number {
  return (
    box.upsertPackages.length +
    box.deletePackageIds.length +
    box.upsertStudents.length +
    box.deleteStudentIds.length +
    box.upsertTokens.length +
    box.deleteTokens.length +
    box.upsertScores.length +
    box.deleteScoreIds.length +
    box.upsertManualForms.length +
    box.deleteManualFormIds.length +
    box.upsertViolations.length +
    box.deleteViolationIds.length +
    (box.pendingWebAppSettings ? 1 : 0) +
    Object.keys(box.upsertRekapMeta).length +
    box.deleteRekapMetaKeys.length +
    (box.pendingSchoolPreferences && Object.keys(box.pendingSchoolPreferences).length > 0 ? 1 : 0)
  );
}

export function writeTempSyncOutbox(next: TempSyncOutbox): void {
  if (typeof window === 'undefined') return;
  try {
    if (isTempOutboxEmpty(next)) {
      localStorage.removeItem(TEMP_SYNC_OUTBOX_KEY);
    } else {
      localStorage.setItem(TEMP_SYNC_OUTBOX_KEY, JSON.stringify({ ...next, updatedAt: Date.now() }));
    }
  } catch {
    // Ignore storage quota error
  }
}

export function clearTempSyncOutbox(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(TEMP_SYNC_OUTBOX_KEY);
  } catch {
    // Ignore storage error
  }
}

export function enqueuePackageUpsert(pkg: QuestionPackage): void {
  const box = readTempSyncOutbox();
  box.deletePackageIds = box.deletePackageIds.filter((id) => id !== pkg.id);
  box.upsertPackages = [pkg, ...box.upsertPackages.filter((p) => p.id !== pkg.id)];
  writeTempSyncOutbox(box);
}

export function enqueuePackageDelete(id: string): void {
  const box = readTempSyncOutbox();
  box.upsertPackages = box.upsertPackages.filter((p) => p.id !== id);
  if (!box.deletePackageIds.includes(id)) box.deletePackageIds.push(id);
  writeTempSyncOutbox(box);
}

export function enqueueStudentUpsert(student: ExamParticipantRecord): void {
  const box = readTempSyncOutbox();
  box.deleteStudentIds = box.deleteStudentIds.filter((id) => id !== student.id);
  box.upsertStudents = [student, ...box.upsertStudents.filter((s) => s.id !== student.id)];
  writeTempSyncOutbox(box);
}

export function enqueueStudentDelete(id: string): void {
  const box = readTempSyncOutbox();
  box.upsertStudents = box.upsertStudents.filter((s) => s.id !== id);
  if (!box.deleteStudentIds.includes(id)) box.deleteStudentIds.push(id);
  writeTempSyncOutbox(box);
}

export function enqueueTokenUpsert(entry: ManagedTokenEntry): void {
  const cleanTok = String(entry.token || '').trim().toUpperCase();
  if (!cleanTok) return;
  const box = readTempSyncOutbox();
  box.deleteTokens = box.deleteTokens.filter((t) => t.toUpperCase() !== cleanTok);
  box.upsertTokens = [
    { ...entry, token: cleanTok },
    ...box.upsertTokens.filter((t) => String(t.token || '').toUpperCase() !== cleanTok),
  ];
  writeTempSyncOutbox(box);
}

export function enqueueTokenDelete(token: string): void {
  const cleanTok = String(token || '').trim().toUpperCase();
  if (!cleanTok) return;
  const box = readTempSyncOutbox();
  box.upsertTokens = box.upsertTokens.filter((t) => String(t.token || '').toUpperCase() !== cleanTok);
  if (!box.deleteTokens.some((t) => t.toUpperCase() === cleanTok)) box.deleteTokens.push(cleanTok);
  writeTempSyncOutbox(box);
}

export function enqueueScoreUpsert(score: StudentScoreRecord): void {
  const box = readTempSyncOutbox();
  box.deleteScoreIds = box.deleteScoreIds.filter((id) => id !== score.id);
  box.upsertScores = [score, ...box.upsertScores.filter((s) => s.id !== score.id)];
  writeTempSyncOutbox(box);
}

export function enqueueScoreDelete(id: string): void {
  const box = readTempSyncOutbox();
  box.upsertScores = box.upsertScores.filter((s) => s.id !== id);
  if (!box.deleteScoreIds.includes(id)) box.deleteScoreIds.push(id);
  writeTempSyncOutbox(box);
}

export function enqueueManualFormUpsert(form: OutboxManualFormEntry): void {
  const box = readTempSyncOutbox();
  box.deleteManualFormIds = box.deleteManualFormIds.filter((id) => id !== form.id);
  box.upsertManualForms = [form, ...box.upsertManualForms.filter((m) => m.id !== form.id)];
  writeTempSyncOutbox(box);
}

export function enqueueManualFormDelete(id: string): void {
  const box = readTempSyncOutbox();
  box.upsertManualForms = box.upsertManualForms.filter((m) => m.id !== id);
  if (!box.deleteManualFormIds.includes(id)) box.deleteManualFormIds.push(id);
  writeTempSyncOutbox(box);
}

export function enqueueViolationUpsert(log: StudentViolationLog): void {
  const box = readTempSyncOutbox();
  box.deleteViolationIds = box.deleteViolationIds.filter((id) => id !== log.id);
  box.upsertViolations = [log, ...box.upsertViolations.filter((v) => v.id !== log.id)];
  writeTempSyncOutbox(box);
}

export function enqueueViolationDelete(id: string): void {
  const box = readTempSyncOutbox();
  box.upsertViolations = box.upsertViolations.filter((v) => v.id !== id);
  if (!box.deleteViolationIds.includes(id)) box.deleteViolationIds.push(id);
  writeTempSyncOutbox(box);
}

export function enqueueWebAppSettingsUpsert(settings: OutboxWebAppSettings): void {
  const box = readTempSyncOutbox();
  box.pendingWebAppSettings = settings;
  writeTempSyncOutbox(box);
}

export function enqueueRekapMetaUpsert(key: string, meta: OutboxRekapMetaEntry): void {
  const cleanKey = String(key || '').trim();
  if (!cleanKey) return;
  const box = readTempSyncOutbox();
  box.deleteRekapMetaKeys = box.deleteRekapMetaKeys.filter((k) => k !== cleanKey);
  box.upsertRekapMeta[cleanKey] = meta;
  writeTempSyncOutbox(box);
}

export function enqueueRekapMetaDelete(key: string): void {
  const cleanKey = String(key || '').trim();
  if (!cleanKey) return;
  const box = readTempSyncOutbox();
  delete box.upsertRekapMeta[cleanKey];
  if (!box.deleteRekapMetaKeys.includes(cleanKey)) {
    box.deleteRekapMetaKeys.push(cleanKey);
  }
  writeTempSyncOutbox(box);
}

export function enqueueSchoolPreferencesPatch(patch: OutboxSchoolPreferencesPatch): void {
  const box = readTempSyncOutbox();
  box.pendingSchoolPreferences = {
    ...(box.pendingSchoolPreferences || {}),
    ...patch,
  };
  writeTempSyncOutbox(box);
}

export interface LegacyLocalDataSnapshot {
  packages: QuestionPackage[];
  scores: StudentScoreRecord[];
  participants: ExamParticipantRecord[];
  tokens: ManagedTokenEntry[];
  manualForms: OutboxManualFormEntry[];
  violations: StudentViolationLog[];
  teachers: TeacherAccount[];
}

export function hasLegacyLocalData(snapshot: LegacyLocalDataSnapshot | null | undefined): boolean {
  if (!snapshot) return false;
  return (
    snapshot.packages.length > 0 ||
    snapshot.scores.length > 0 ||
    snapshot.participants.length > 0 ||
    snapshot.tokens.length > 0 ||
    snapshot.manualForms.length > 0 ||
    snapshot.violations.length > 0 ||
    snapshot.teachers.length > 0
  );
}

// Safe non-destructive read: retains legacy localStorage keys until Cloud Firestore migration is explicitly verified.
export function readLegacyPermanentLocalStorage(): LegacyLocalDataSnapshot {
  const empty: LegacyLocalDataSnapshot = {
    packages: [],
    scores: [],
    participants: [],
    tokens: [],
    manualForms: [],
    violations: [],
    teachers: [],
  };
  if (typeof window === 'undefined') return empty;

  const safeParseArray = (key: string): any[] => {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };

  return {
    packages: safeParseArray('soalpintar_packages_v1'),
    scores: safeParseArray('soalpintar_scores_v1'),
    participants: safeParseArray('soalpintar_exam_participants_v1'),
    tokens: safeParseArray('soalpintar_created_tokens_v2'),
    manualForms: safeParseArray('soalpintar_manual_google_forms'),
    violations: safeParseArray('soalpintar_violations_v1'),
    teachers: safeParseArray('soalpintar_registered_teachers'),
  };
}

// Purge only after cloud writes are confirmed and verified; accepts optional list of verified keys.
export function purgeLegacyPermanentLocalStorage(
  keysToRemove: readonly LegacyPermanentStorageKey[] = LEGACY_PERMANENT_STORAGE_KEYS
): void {
  if (typeof window === 'undefined') return;
  for (const key of keysToRemove) {
    try {
      localStorage.removeItem(key);
    } catch {
      // Ignore storage error
    }
  }
}
