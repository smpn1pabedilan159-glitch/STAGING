import React, { useState, useEffect } from 'react';
import {
  Cloud,
  AlertTriangle,
  Radio,
  CheckCircle2,
  ShieldAlert,
  RefreshCw,
  LogOut,
  Loader2,
} from 'lucide-react';
import { Sidebar } from './components/Sidebar';
import { TopHeader } from './components/TopHeader';
import { AiGeneratorView } from './components/AiGeneratorView';
import { BankSoalView } from './components/BankSoalView';
import { TokenManagerView } from './components/TokenManagerView';
import { DistribusiGoogleFormView } from './components/DistribusiGoogleFormView';
import { LiveMonitoringView } from './components/LiveMonitoringView';
import { ProjectorScreenModal } from './components/ProjectorScreenModal';
import { SecureExamPlayer } from './components/SecureExamPlayer';
import { RekapNilaiView } from './components/RekapNilaiView';
import { RiwayatPelanggaranView } from './components/RiwayatPelanggaranView';
import { DownloadAplikasiView } from './components/DownloadAplikasiView';
import { StatusPaketView } from './components/StatusPaketView';
import { GasSettingsView } from './components/GasSettingsView';
import { DashboardView } from './components/DashboardView';
import { GoogleFormsView, ManualGoogleFormEntry } from './components/GoogleFormsView';
import { LoginView, type AuthSession } from './components/LoginView';
import { TeacherUsersView } from './components/TeacherUsersView';
import { ExamParticipantsView } from './components/ExamParticipantsView';
import { ClearDataView } from './components/ClearDataView';
import { MonitorLoginDeviceView } from './components/MonitorLoginDeviceView';
import { DatabaseBackupView } from './components/DatabaseBackupView';
import {
  QuestionPackage,
  ExamTokenConfig,
  StudentScoreRecord,
  StudentViolationLog,
  TeacherAccount,
  ManagedTokenEntry,
  ExamParticipantRecord,
  PublicGasSettings,
} from './types';
import { parseResponseJsonSafe } from './utils/safeFetchJson';
import {
  getStudentExamSessionToken,
  getTeacherSessionToken,
  setStudentExamSessionToken,
  setTeacherSessionToken,
} from './utils/apiClient';
import {
  type SessionVerificationStatus,
  getInitialSessionVerification,
  evaluateTeacherVerificationResponse,
  evaluateStudentVerificationResponse,
  canRenderAuthenticatedPortal,
} from './utils/sessionVerification';
import {
  mergeTeachersServerAndCloud,
  normalizeTeacherRecord,
  type PendingTeacherMutation,
} from './utils/teacherDirectorySync';
import { mergeUnifiedExamResults } from './services/resultAdapter';
import { useFirebase } from './contexts/FirebaseContext';
import {
  readLegacyPermanentLocalStorage,
  purgeLegacyPermanentLocalStorage,
  hasLegacyLocalData,
  readTempSyncOutbox,
  writeTempSyncOutbox,
  countTempSyncOutboxItems,
  enqueuePackageUpsert,
  enqueuePackageDelete,
  enqueueStudentUpsert,
  enqueueStudentDelete,
  enqueueTokenUpsert,
  enqueueTokenDelete,
  enqueueScoreUpsert,
  enqueueScoreDelete,
  enqueueManualFormUpsert,
  enqueueManualFormDelete,
  enqueueViolationUpsert,
  enqueueViolationDelete,
  enqueueWebAppSettingsUpsert,
  enqueueRekapMetaUpsert,
  enqueueRekapMetaDelete,
  enqueueSchoolPreferencesPatch,
  isTempOutboxEmpty,
  type LegacyLocalDataSnapshot,
  type LegacyPermanentStorageKey,
} from './utils/tempSyncOutbox';

const AUTH_SESSION_STORAGE_KEY = 'soalpintar_auth_session';
const GAS_HAS_PWD_STORAGE_KEY = 'soalpintar_gas_has_pwd';
const GAS_HAS_API_SECRET_STORAGE_KEY = 'soalpintar_gas_has_api_secret';
const DISMISSED_LIVE_TOKENS_STORAGE_KEY = 'soalpintar_dismissed_live_tokens_v1';

const DEFAULT_MANAGED_TOKENS: ManagedTokenEntry[] = [];

const DEFAULT_TEACHER_ACCOUNTS: TeacherAccount[] = [];

let cachedLegacyLocalSnapshot: LegacyLocalDataSnapshot | null = null;
function getLegacySnapshotOnce(): LegacyLocalDataSnapshot {
  if (cachedLegacyLocalSnapshot) return cachedLegacyLocalSnapshot;
  cachedLegacyLocalSnapshot = readLegacyPermanentLocalStorage();
  return cachedLegacyLocalSnapshot;
}

const ADMIN_ONLY_TABS = new Set([
  'teacher_users',
  'settings_gas',
  'database_backup',
  'clear_data',
  'paket',
]);

const PRIMARY_ADMIN_ONLY_TABS = new Set([
  'settings_gas',
  'clear_data',
]);

const PENGAWAS_ALLOWED_TABS = new Set([
  'dashboard',
  'monitoring',
  'monitor_login',
  'pelanggaran',
  'token',
  'exam_participants',
  'download',
]);

const GURU_MAPEL_ALLOWED_TABS = new Set([
  'dashboard',
  'generator',
  'bank',
  'google_forms',
  'token',
  'distribusi',
  'nilai_siswa',
  'rekap',
  'exam_participants',
  'download',
]);

function sanitizePackages(raw: unknown): QuestionPackage[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, any> => Boolean(item && typeof item === 'object' && item.id))
    .map((p) => ({
      ...p,
      id: String(p.id),
      title: String(p.title || 'Paket Soal Tanpa Judul'),
      subject: String(p.subject || 'Umum'),
      grade: String(p.grade || 'SMP'),
      topic: String(p.topic || ''),
      createdAt: String(p.createdAt || ''),
      questions: Array.isArray(p.questions)
        ? p.questions
            .filter((q: unknown): q is Record<string, any> => Boolean(q && typeof q === 'object'))
                .map((q: any, idx: number) => {
              const qType =
                q.type === 'isian' ||
                q.type === 'uraian' ||
                q.type === 'pgk_mcma' ||
                q.type === 'pgk_kategori'
                  ? q.type
                  : 'pilihan_ganda';
              const rawAns =
                q.correctAnswer !== undefined && q.correctAnswer !== null
                  ? String(q.correctAnswer)
                  : '';
              const categoryLabels = Array.isArray(q.categoryLabels)
                ? q.categoryLabels.map((c: unknown) => String(c || '').trim()).filter(Boolean)
                : undefined;
              const statements = Array.isArray(q.statements)
                ? q.statements
                    .filter((s: unknown): s is Record<string, any> => Boolean(s && typeof s === 'object'))
                    .map((s: any, sIdx: number) => ({
                      id: s.id ? String(s.id) : `st-${idx + 1}-${sIdx + 1}`,
                      text: String(s.text || ''),
                      correctCategory: String(s.correctCategory || ''),
                    }))
                : undefined;
              return {
                ...q,
                id: String(q.id || `q-${idx + 1}`),
                number: Number(q.number) || idx + 1,
                type: qType,
                stimulus: q.stimulus ? String(q.stimulus) : '',
                question: String(q.question || ''),
                options: Array.isArray(q.options)
                  ? q.options
                      .filter((o: unknown): o is Record<string, any> => Boolean(o && typeof o === 'object'))
                      .map((o: any, oIdx: number) => ({
                        key: String(o.key || String.fromCharCode(65 + oIdx)),
                        text: String(o.text || ''),
                      }))
                  : [],
                ...(categoryLabels && categoryLabels.length > 0 ? { categoryLabels } : {}),
                ...(statements && statements.length > 0 ? { statements } : {}),
                correctAnswer:
                  rawAns.trim() !== '' ? rawAns : qType === 'pilihan_ganda' ? 'A' : '',
                explanation: String(q.explanation || ''),
                cognitiveLevel: String(q.cognitiveLevel || 'C2'),
                points: Number(q.points) > 0 ? Number(q.points) : 10,
              };
            })
        : [],
    }));
}

function sanitizeManualForms(raw: unknown): ManualGoogleFormEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, any> => Boolean(item && typeof item === 'object' && item.url))
    .map((m, idx) => ({
      id: String(m.id || `gform-${idx}`),
      label: String(m.label || 'Google Form Kuis'),
      url: String(m.url || ''),
      createdAt: String(m.createdAt || ''),
      timeAgo: String(m.timeAgo || 'Baru saja'),
    }));
}

function sanitizeScores(raw: unknown): StudentScoreRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, any> => Boolean(item && typeof item === 'object'))
    .map((s, idx) => {
      const score = Number.isFinite(Number(s.score)) ? Number(s.score) : 0;
      const maxScore = Number.isFinite(Number(s.maxScore)) && Number(s.maxScore) > 0 ? Number(s.maxScore) : 100;
      const pct = Number.isFinite(Number(s.percentage))
        ? Number(s.percentage)
        : Math.round((score / maxScore) * 100);
      return {
        id: String(s.id || `score-${idx}`),
        studentName: String(s.studentName || `Siswa ${idx + 1}`),
        nisn: String(s.nisn || '-'),
        kelas: String(s.kelas || '-'),
        token: String(s.token || '-'),
        score,
        maxScore,
        percentage: pct,
        statusKetuntasan: s.statusKetuntasan === 'Tuntas' ? 'Tuntas' : 'Belum Tuntas',
        submittedAt: String(s.submittedAt || '-'),
        violations: Number.isFinite(Number(s.violations)) ? Number(s.violations) : 0,
        ...(s.absen !== undefined ? { absen: String(s.absen) } : {}),
        ...(s.email !== undefined ? { email: String(s.email) } : {}),
        ...(s.formId !== undefined ? { formId: String(s.formId) } : {}),
        ...(s.formTitle !== undefined ? { formTitle: String(s.formTitle) } : {}),
        ...(Number.isFinite(Number(s.submittedTimestamp)) ? { submittedTimestamp: Number(s.submittedTimestamp) } : {}),
        ...(s.answers && typeof s.answers === 'object' ? { answers: s.answers } : {}),
      };
    });
}

function sanitizeViolations(raw: unknown): StudentViolationLog[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, any> => Boolean(item && typeof item === 'object'))
    .map((v, idx) => ({
      id: String(v.id || `viol-${idx}`),
      studentId: String(v.studentId || v.nisn || `std-${idx}`),
      studentName: String(v.studentName || 'Siswa'),
      nisn: String(v.nisn || '-'),
      kelas: String(v.kelas || '-'),
      token: String(v.token || '-'),
      ...(v.roomTitle ? { roomTitle: String(v.roomTitle) } : {}),
      ...(typeof v.isBlocked === 'boolean' ? { isBlocked: v.isBlocked } : {}),
      timestamp: Number.isFinite(Number(v.timestamp)) ? Number(v.timestamp) : Date.now(),
      type: (v.type || 'Pindah Tab') as StudentViolationLog['type'],
      penaltySeconds: Number.isFinite(Number(v.penaltySeconds)) ? Number(v.penaltySeconds) : 10,
    }));
}

function getViolationFingerprint(v: StudentViolationLog): string {
  const cleanNisn = v.nisn && v.nisn !== '-' ? v.nisn.trim().toLowerCase() : '';
  const studentKey =
    cleanNisn ||
    String(v.studentId || v.studentName || 'siswa')
      .trim()
      .toLowerCase();
  const bucket = Math.floor((Number(v.timestamp) || 0) / 3000);
  return `${studentKey}::${v.type}::${bucket}`;
}

function mergeViolationsWithServer(
  localList: StudentViolationLog[],
  serverList: StudentViolationLog[]
): StudentViolationLog[] {
  const byId = new Map<string, StudentViolationLog>();
  const byFingerprint = new Map<string, StudentViolationLog>();

  for (const s of serverList) {
    byId.set(s.id, s);
    byFingerprint.set(getViolationFingerprint(s), s);
  }

  for (const l of localList) {
    if (byId.has(l.id)) continue;
    const fp = getViolationFingerprint(l);
    if (byFingerprint.has(fp)) continue;
    byId.set(l.id, l);
    byFingerprint.set(fp, l);
  }

  return Array.from(byId.values()).sort(
    (a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0)
  );
}

function sanitizeTeachers(raw: unknown): TeacherAccount[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, any> => Boolean(item && typeof item === 'object' && item.email && item.name))
    .map((t, idx) => {
      const resolvedStatus: 'Aktif' | 'Nonaktif' =
        t.status === 'Nonaktif' || t.isActive === false ? 'Nonaktif' : 'Aktif';
      return {
        id: String(t.id || `teacher-${idx}`),
        name: String(t.name),
        email: String(t.email).toLowerCase(),
        subject: t.subject ? String(t.subject) : '',
        school: t.school ? String(t.school) : '',
        role: t.role === 'Admin Sekolah' || t.role === 'Pengawas' ? t.role : 'Guru Mapel',
        status: resolvedStatus,
        isActive: resolvedStatus === 'Aktif',
        createdAt: String(t.createdAt || new Date().toISOString()),
        source: t.source === 'portal_daftar' ? 'portal_daftar' : 'pengaturan',
        ...(t.needsPasswordReset === true ? { needsPasswordReset: true } : {}),
      };
    });
}

function sanitizeParticipants(raw: unknown): ExamParticipantRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, any> => Boolean(item && typeof item === 'object' && item.name))
    .map((p, idx) => {
      const cleanedCode = String(p.accessCode ?? '').replace(/\D/g, '');
      return {
        id: String(p.id || `peserta-${idx}`),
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
        accessCode: /^\d{7}$/.test(cleanedCode) ? cleanedCode : '',
        createdAt: String(p.createdAt || new Date().toISOString()),
        source: p.source === 'excel' ? 'excel' : 'manual',
      };
    });
}

function sanitizeManagedTokens(raw: unknown): ManagedTokenEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, any> => Boolean(item && typeof item === 'object' && String(item.token || '').trim() !== ''))
    .map((item) => ({
      token: String(item.token).trim().toUpperCase(),
      label: String(item.label || 'ASAS'),
      quizTitle: String(item.quizTitle || 'Ujian CBT'),
      subject: String(item.subject || 'Umum'),
      grade: String(item.grade || 'SMP'),
      totalQuestions: Math.max(0, Number.isFinite(Number(item.totalQuestions)) ? Number(item.totalQuestions) : 10),
      durationMinutes: Number.isFinite(Number(item.durationMinutes)) && Number(item.durationMinutes) >= 0 ? Number(item.durationMinutes) : 90,
      googleFormUrl: String(item.googleFormUrl || ''),
      googleFormEditUrl: item.googleFormEditUrl ? String(item.googleFormEditUrl) : '',
      driveFolderUrl: String(item.driveFolderUrl || 'https://drive.google.com'),
      maxViolations: Math.max(1, Number(item.maxViolations) || 3),
      expiryDateTime: String(item.expiryDateTime || ''),
      waitingRoomEnabled: Boolean(item.waitingRoomEnabled),
      isExamStarted: item.isExamStarted !== false,
      isActive: item.isActive !== false,
      finalScorePolicy:
        item.finalScorePolicy === 'latest' || item.finalScorePolicy === 'first'
          ? item.finalScorePolicy
          : 'highest',
      createdAt: Number(item.createdAt) || Date.now(),
    }));
}

export default function App() {
  // Read pre-existing permanent domain data non-destructively (purged only after verified Firestore sync)
  const initialLegacySnapshot = getLegacySnapshotOnce();
  const initialOutbox = React.useMemo(() => readTempSyncOutbox(), []);

  const urlParams = new URLSearchParams(window.location.search);
  const [managedTokens, setManagedTokens] = useState<ManagedTokenEntry[]>(() => {
    const outboxMap = new Map<string, ManagedTokenEntry>();
    for (const t of sanitizeManagedTokens(initialLegacySnapshot.tokens)) {
      outboxMap.set(t.token.toUpperCase(), t);
    }
    for (const t of sanitizeManagedTokens(initialOutbox.upsertTokens)) {
      outboxMap.set(t.token.toUpperCase(), t);
    }
    for (const delTok of initialOutbox.deleteTokens) {
      outboxMap.delete(String(delTok || '').toUpperCase());
    }
    return outboxMap.size > 0 ? Array.from(outboxMap.values()) : DEFAULT_MANAGED_TOKENS;
  });

  const [dismissedLiveTokens, setDismissedLiveTokens] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(DISMISSED_LIVE_TOKENS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed
            .map((t) => String(t || '').trim().toUpperCase())
            .filter(Boolean);
        }
      }
    } catch {
      // Ignore storage error
    }
    return [];
  });
  const prevManagedTokenCodesRef = React.useRef<string[]>(
    managedTokens.map((t) => String(t.token || '').trim().toUpperCase()).filter(Boolean)
  );

  const initialTokenParam = (() => {
    const fromUrl = urlParams.get('token');
    if (fromUrl) return fromUrl.trim().toUpperCase();
    return managedTokens[0]?.token || '';
  })();

  const [authSession, setAuthSession] = useState<AuthSession | null>(() => {
    try {
      const saved = localStorage.getItem(AUTH_SESSION_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.role === 'teacher' && parsed.email && parsed.name) {
          const parsedAccRole: TeacherAccount['role'] | undefined =
            parsed.accountRole === 'Admin Sekolah' ||
            parsed.accountRole === 'Pengawas' ||
            parsed.accountRole === 'Guru Mapel'
              ? parsed.accountRole
              : undefined;
          return {
            ...parsed,
            role: 'teacher',
            ...(parsedAccRole ? { accountRole: parsedAccRole } : {}),
            isPrimaryAdmin: Boolean(parsed.isPrimaryAdmin),
            name: String(parsed.name),
            email: String(parsed.email),
            loggedInAt: Number(parsed.loggedInAt) || Date.now(),
          } as AuthSession;
        }
        // Penanda reload sesi peserta dari localStorage hanya memicu verifikasi /api/student-session/me; identitas selalu diambil dari server
        if (parsed && parsed.role === 'student') {
          return {
            role: 'student',
            name: '',
            token: '',
            nisn: '',
            kelas: '',
            loggedInAt: Number(parsed.loggedInAt) || Date.now(),
          } as AuthSession;
        }
      }
    } catch {
      // Ignore storage error
    }
    return null;
  });

  const initialSessionVerif = getInitialSessionVerification(authSession);
  const [sessionVerificationStatus, setSessionVerificationStatus] =
    useState<SessionVerificationStatus>(initialSessionVerif.status);
  const [isVerifyingSession, setIsVerifyingSession] = useState<boolean>(
    initialSessionVerif.isVerifying
  );
  const [sessionNotice, setSessionNotice] = useState<string | null>(
    initialSessionVerif.message
  );
  const [verifySessionTick, setVerifySessionTick] = useState<number>(0);

  const [mode, setMode] = useState<'teacher' | 'student'>(() => {
    if (authSession?.role === 'student') return 'student';
    if (authSession?.role === 'teacher' && urlParams.get('mode') === 'student') return 'student';
    return 'teacher';
  });
  const [activeTab, setActiveTab] = useState<string>('dashboard');
  const [isDark, setIsDark] = useState<boolean>(true); // screenshot is dark navy theme
  const [showProjectorModal, setShowProjectorModal] = useState<boolean>(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState<boolean>(false);

  // Google Apps Script Web App & Code.gs Setting State (Persisted in localStorage + Server)
  const [webAppUrl, setWebAppUrl] = useState<string>(() => {
    try {
      return localStorage.getItem('soalpintar_gas_webapp_url') || '';
    } catch {
      return '';
    }
  });
  const [guruName, setGuruName] = useState<string>(() => {
    try {
      return localStorage.getItem('soalpintar_gas_guru_name') || 'Apendi Mukdor, S.Pd.';
    } catch {
      return 'Apendi Mukdor, S.Pd.';
    }
  });
  const [hasApiSecret, setHasApiSecret] = useState<boolean>(() => {
    try {
      return localStorage.getItem(GAS_HAS_API_SECRET_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [shuffleQuestions, setShuffleQuestions] = useState<boolean>(() => {
    try {
      return localStorage.getItem('soalpintar_gas_shuffle_q') !== 'false';
    } catch {
      return true;
    }
  });
  const [shuffleOptions, setShuffleOptions] = useState<boolean>(() => {
    try {
      return localStorage.getItem('soalpintar_gas_shuffle_o') === 'true';
    } catch {
      return false;
    }
  });
  const [customCodeGs, setCustomCodeGs] = useState<string>(() => {
    try {
      return localStorage.getItem('soalpintar_gas_custom_code_gs') || '';
    } catch {
      return '';
    }
  });
  const [serverHasGasPassword, setServerHasGasPassword] = useState<boolean>(() => {
    try {
      return localStorage.getItem(GAS_HAS_PWD_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const hasGasSettingsPassword = serverHasGasPassword;

  const {
    isAuthReady: isFirebaseAuthReady,
    isSignedIn: isFirebaseSignedIn,
    isSigningIn: isFirebaseSigningIn,
    isPrimaryAdmin: isFirebasePrimaryAdmin,
    isOffline: isFirebaseOffline,
    authUid,
    isAnonymous: isFirebaseAnonymous,
    anonymousAuthError,
    authError: firebaseAuthError,
    firebaseStatus,
    dataSaveStatus,
    lastSavedAt,
    syncError: firebaseSyncError,
    liveQuestions,
    liveExams,
    liveAnswers,
    liveResults,
    hasHydratedLiveQuestions,
    webAppSettings: cloudWebAppSettings,
    systemSettings: cloudSystemSettings,
    allowedAccounts,
    cloudStudents,
    cloudQuestionBanks,
    cloudExams,
    cloudExamResults,
    cloudManualForms,
    cloudViolations,
    cloudRekapMetaMap,
    cloudTeacherAccounts,
    cloudSchoolPreferences,
    cloudActivityLogs,
    hasHydratedWebAppSettings,
    hasHydratedStudents,
    hasHydratedQuestionBanks,
    hasHydratedExams,
    hasHydratedExamResults,
    hasHydratedManualForms,
    hasHydratedViolations,
    hasHydratedRekapMeta,
    hasHydratedTeacherAccounts,
    hasHydratedSchoolPreferences,
    isCloudHydrated,
    signInWithGoogle,
    signOutFirebase,
    clearAuthError: clearFirebaseAuthError,
    syncWebAppSettingsToCloud,
    syncStudentToCloud,
    syncStudentsBatchToCloud,
    deleteStudentFromCloud,
    clearStudentsInCloud,
    syncQuestionBankToCloud,
    syncQuestionBanksBatchToCloud,
    deleteQuestionBankFromCloud,
    clearQuestionBanksInCloud,
    syncExamToCloud,
    syncExamsBatchToCloud,
    deleteExamFromCloud,
    clearExamsInCloud,
    syncExamResultToCloud,
    syncExamResultsBatchToCloud,
    deleteExamResultFromCloud,
    clearExamResultsInCloud,
    syncManualFormToCloud,
    syncManualFormsBatchToCloud,
    deleteManualFormFromCloud,
    clearManualFormsInCloud,
    syncViolationToCloud,
    syncViolationsBatchToCloud,
    deleteViolationFromCloud,
    clearViolationsInCloud,
    upsertRekapMetaToCloud,
    deleteRekapMetaFromCloud,
    clearRekapMetaInCloud,
    syncTeacherAccountToCloud,
    syncTeacherAccountsBatchToCloud,
    deleteTeacherAccountFromCloud,
    addAllowedAccount,
    toggleAllowedAccount,
    syncSchoolPreferencesToCloud,
    syncPackageToLiveQuestions,
    migrateLegacyDataToCloud,
    verifyCloudPersistence,
    verifyFirestoreServerReadback,
    migrateServerBackupToCloud,
  } = useFirebase();
  const isSchoolAdminRef = React.useRef<boolean>(false);
  const isFlushingCloudRef = React.useRef<boolean>(false);
  const hadCloudStudentsRef = React.useRef<boolean>(false);
  const hasAutoHydratedServerRef = React.useRef<boolean>(false);
  const knownCloudViolationIdsRef = React.useRef<Set<string>>(new Set());
  const recentlyRemovedViolationIdsRef = React.useRef<Set<string>>(new Set());
  const pendingTeacherUpdatesRef = React.useRef<Map<string, PendingTeacherMutation>>(new Map());
  const managedTokensRef = React.useRef<ManagedTokenEntry[]>(managedTokens);
  managedTokensRef.current = managedTokens;
  const [outboxRetryTick, setOutboxRetryTick] = useState(0);

  const persistGasSettingsToServer = async (payload: {
    webAppUrl?: string;
    guruName?: string;
    apiSecret?: string;
    shuffleQuestions?: boolean;
    shuffleOptions?: boolean;
    customCodeGs?: string;
    explicitAdminSave: true;
  }): Promise<PublicGasSettings | null> => {
    try {
      const res = await fetch('/api/gas/settings', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = res.ok ? await parseResponseJsonSafe(res) : null;
      const s = data?.settings as PublicGasSettings | undefined;
      if (data?.success && s) {
        const nextHasSecret = Boolean(s.hasApiSecret);
        setHasApiSecret(nextHasSecret);
        try {
          localStorage.setItem(GAS_HAS_API_SECRET_STORAGE_KEY, nextHasSecret ? '1' : '0');
          localStorage.removeItem('soalpintar_gas_api_secret');
        } catch {
          // Ignore storage error
        }
        return s;
      }
    } catch {
      // Ignore offline error; localStorage already holds the saved non-secret values
    }
    return null;
  };

  // Fallback legacy setters locked: only explicit Admin save via handleSaveAllGasSettings mutates server/cloud settings
  const handleSaveWebAppUrl = (url: string) => {
    if (!isSchoolAdminRef.current) return;
    const clean = String(url ?? '').trim();
    setWebAppUrl(clean);
  };

  const handleSaveGuruName = (name: string) => {
    if (!isSchoolAdminRef.current) return;
    const clean = String(name ?? '').trim() || 'Guru';
    setGuruName(clean);
  };

  const handleSaveShuffleQ = (val: boolean) => {
    if (!isSchoolAdminRef.current) return;
    setShuffleQuestions(val);
  };

  const handleSaveShuffleO = (val: boolean) => {
    if (!isSchoolAdminRef.current) return;
    setShuffleOptions(val);
  };

  const handleSaveAllGasSettings = async (next: {
    webAppUrl: string;
    guruName: string;
    apiSecret?: string;
    shuffleQuestions: boolean;
    shuffleOptions: boolean;
    customCodeGs: string;
  }): Promise<boolean> => {
    if (!isSchoolAdminRef.current) {
      return false;
    }

    const cleanUrl = String(next.webAppUrl ?? '').trim();
    const cleanGuru = String(next.guruName ?? '').trim() || 'Guru';
    const cleanSecret = String(next.apiSecret ?? '').trim();
    const cleanCode = String(next.customCodeGs ?? '');

    const updated = await persistGasSettingsToServer({
      webAppUrl: cleanUrl,
      guruName: cleanGuru,
      ...(cleanSecret ? { apiSecret: cleanSecret } : {}),
      shuffleQuestions: next.shuffleQuestions,
      shuffleOptions: next.shuffleOptions,
      customCodeGs: cleanCode,
      explicitAdminSave: true,
    });
    if (!updated) {
      return false;
    }

    setWebAppUrl(cleanUrl);
    setGuruName(cleanGuru);
    setShuffleQuestions(next.shuffleQuestions);
    setShuffleOptions(next.shuffleOptions);
    setCustomCodeGs(cleanCode);

    try {
      localStorage.setItem('soalpintar_gas_webapp_url', cleanUrl);
      localStorage.setItem('soalpintar_gas_guru_name', cleanGuru);
      localStorage.removeItem('soalpintar_gas_api_secret');
      localStorage.setItem('soalpintar_gas_shuffle_q', String(next.shuffleQuestions));
      localStorage.setItem('soalpintar_gas_shuffle_o', String(next.shuffleOptions));
      if (cleanCode) {
        localStorage.setItem('soalpintar_gas_custom_code_gs', cleanCode);
      } else {
        localStorage.removeItem('soalpintar_gas_custom_code_gs');
      }
    } catch {
      // Ignore storage error
    }

    // Sinkronkan cadangan permanen non-rahasia ke Firestore jika Admin Utama Google sedang aktif; antrekan ke outbox jika offline/gagal
    const gasCloudPayload = {
      webAppUrl: cleanUrl,
      guruName: cleanGuru,
      shuffleQuestions: next.shuffleQuestions,
      shuffleOptions: next.shuffleOptions,
      customCodeGs: cleanCode,
    };
    if (isFirebaseSignedIn && isFirebasePrimaryAdmin) {
      const cloudRes = await syncWebAppSettingsToCloud(gasCloudPayload);
      if (!cloudRes.success) {
        enqueueWebAppSettingsUpsert(gasCloudPayload);
      }
    } else {
      enqueueWebAppSettingsUpsert(gasCloudPayload);
    }

    return true;
  };

  // Core Data State (Cloud Firestore primary DB; only temporary unsynced outbox in localStorage)
  const [packages, setPackages] = useState<QuestionPackage[]>(() => {
    const map = new Map<string, QuestionPackage>();
    for (const p of sanitizePackages(initialLegacySnapshot.packages)) {
      map.set(p.id, p);
    }
    for (const p of sanitizePackages(initialOutbox.upsertPackages)) {
      map.set(p.id, p);
    }
    for (const delId of initialOutbox.deletePackageIds) {
      map.delete(delId);
    }
    return Array.from(map.values());
  });
  const [manualForms, setManualForms] = useState<ManualGoogleFormEntry[]>(() => {
    const map = new Map<string, ManualGoogleFormEntry>();
    for (const mf of sanitizeManualForms(initialLegacySnapshot.manualForms)) {
      map.set(mf.id, mf);
    }
    for (const mf of sanitizeManualForms(initialOutbox.upsertManualForms)) {
      map.set(mf.id, mf);
    }
    for (const delId of initialOutbox.deleteManualFormIds) {
      map.delete(delId);
    }
    return Array.from(map.values());
  });
  const [scores, setScores] = useState<StudentScoreRecord[]>(() => {
    const map = new Map<string, StudentScoreRecord>();
    for (const s of sanitizeScores(initialLegacySnapshot.scores)) {
      map.set(s.id, s);
    }
    for (const s of sanitizeScores(initialOutbox.upsertScores)) {
      map.set(s.id, s);
    }
    for (const delId of initialOutbox.deleteScoreIds) {
      map.delete(delId);
    }
    return Array.from(map.values());
  });
  const [serverLedgerScores, setServerLedgerScores] = useState<StudentScoreRecord[]>([]);
  const [violations, setViolations] = useState<StudentViolationLog[]>(() => {
    const map = new Map<string, StudentViolationLog>();
    for (const v of sanitizeViolations(initialLegacySnapshot.violations)) {
      if (!initialOutbox.deleteViolationIds.includes(v.id)) {
        map.set(v.id, v);
      }
    }
    for (const v of sanitizeViolations(initialOutbox.upsertViolations)) {
      if (!initialOutbox.deleteViolationIds.includes(v.id)) {
        map.set(v.id, v);
      }
    }
    return Array.from(map.values());
  });

  const [registeredTeachers, setRegisteredTeachers] = useState<TeacherAccount[]>(() => {
    const legacyTeachers = sanitizeTeachers(initialLegacySnapshot.teachers);
    return legacyTeachers.length > 0 ? legacyTeachers : DEFAULT_TEACHER_ACCOUNTS;
  });

  const [examParticipants, setExamParticipants] = useState<ExamParticipantRecord[]>(() => {
    const map = new Map<string, ExamParticipantRecord>();
    for (const s of sanitizeParticipants(initialLegacySnapshot.participants)) {
      map.set(s.id, s);
    }
    for (const s of sanitizeParticipants(initialOutbox.upsertStudents)) {
      map.set(s.id, s);
    }
    for (const delId of initialOutbox.deleteStudentIds) {
      map.delete(delId);
    }
    return Array.from(map.values());
  });

  useEffect(() => {
    try {
      localStorage.setItem(
        DISMISSED_LIVE_TOKENS_STORAGE_KEY,
        JSON.stringify(dismissedLiveTokens)
      );
    } catch {
      // Ignore storage error
    }
  }, [dismissedLiveTokens]);

  const dismissedLiveTokensRef = React.useRef<string[]>(dismissedLiveTokens);
  dismissedLiveTokensRef.current = dismissedLiveTokens;

  const updateDismissedLiveTokens = React.useCallback(
    (updater: (prev: string[]) => string[]) => {
      const next = Array.from(
        new Set(
          updater(dismissedLiveTokensRef.current)
            .map((t) => String(t || '').trim().toUpperCase())
            .filter(Boolean)
        )
      );
      dismissedLiveTokensRef.current = next;
      setDismissedLiveTokens(next);
      if (isFirebaseSignedIn) {
        void syncSchoolPreferencesToCloud({ dismissedLiveTokens: next }).then((res) => {
          if (!res.success) enqueueSchoolPreferencesPatch({ dismissedLiveTokens: next });
        });
      } else {
        enqueueSchoolPreferencesPatch({ dismissedLiveTokens: next });
      }
    },
    [isFirebaseSignedIn, syncSchoolPreferencesToCloud]
  );

  // Verify HttpOnly session cookie / Bearer session with server and synchronize role on mount / login / focus / interval
  useEffect(() => {
    if (authSession?.role !== 'teacher') return;
    if (!isFirebaseAuthReady && !getTeacherSessionToken()) return;
    let active = true;

    const verifyTeacherSession = async (isManualRetry = false) => {
      if (isManualRetry) {
        setIsVerifyingSession(true);
      }
      try {
        const res = await fetch('/api/teachers/me', {
          method: 'GET',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
        });
        if (!active) return;
        const data = await parseResponseJsonSafe(res);
        if (!active) return;

        const outcome = evaluateTeacherVerificationResponse({
          httpStatus: res.status,
          success: Boolean(data?.success),
          hasTeacher: Boolean(data?.teacher),
          serverMessage: data?.message ? String(data.message) : null,
        });

        setSessionVerificationStatus(outcome.status);
        setIsVerifyingSession(false);

        if (outcome.status === 'TIDAK VALID' && outcome.shouldClearSession) {
          setTeacherSessionToken(null);
          setSessionNotice(outcome.message);
          setAuthSession(null);
          try {
            localStorage.removeItem(AUTH_SESSION_STORAGE_KEY);
          } catch {
            // Ignore storage error
          }
          return;
        }

        if (outcome.status === 'SERVER TIDAK TERSEDIA') {
          setSessionNotice(outcome.message);
          return;
        }

        setSessionNotice(null);
        if (data?.teacher) {
          const serverRole: TeacherAccount['role'] =
            data.teacher.role === 'Admin Sekolah' || data.teacher.role === 'Pengawas'
              ? data.teacher.role
              : 'Guru Mapel';
          const serverPrimary = Boolean(data.teacher.isPrimaryAdmin);
          setAuthSession((prev) => {
            if (!prev || prev.role !== 'teacher') return prev;
            if (
              prev.accountRole === serverRole &&
              Boolean(prev.isPrimaryAdmin) === serverPrimary &&
              prev.name === data.teacher.name &&
              prev.email === data.teacher.email
            ) {
              return prev;
            }
            const updated: AuthSession = {
              ...prev,
              accountRole: serverRole,
              isPrimaryAdmin: serverPrimary,
              name: data.teacher.name || prev.name,
              email: data.teacher.email || prev.email,
            };
            try {
              localStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify(updated));
            } catch {
              // Ignore storage error
            }
            return updated;
          });
        }
      } catch {
        if (!active) return;
        const outcome = evaluateTeacherVerificationResponse({ networkError: true });
        setSessionVerificationStatus(outcome.status);
        setIsVerifyingSession(false);
        setSessionNotice(outcome.message);
      }
    };

    void verifyTeacherSession(verifySessionTick > 0);
    const onFocus = () => {
      void verifyTeacherSession(false);
    };
    window.addEventListener('focus', onFocus);
    const intervalId = window.setInterval(() => {
      void verifyTeacherSession(false);
    }, 60000);

    return () => {
      active = false;
      window.removeEventListener('focus', onFocus);
      window.clearInterval(intervalId);
    };
  }, [authSession?.role, authSession?.loggedInAt, isFirebaseAuthReady, verifySessionTick]);

  // Verify student HttpOnly cookie / X-Student-Session with server before rendering exam player and periodically thereafter
  useEffect(() => {
    if (authSession?.role !== 'student') return;
    let active = true;

    const verifyStudentSession = async (isManualRetry = false) => {
      if (isManualRetry) {
        setIsVerifyingSession(true);
      }
      const inMemoryStudentToken = getStudentExamSessionToken();
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (inMemoryStudentToken) {
          headers['X-Student-Session'] = inMemoryStudentToken;
        }
        const res = await fetch('/api/student-session/me', {
          method: 'GET',
          credentials: 'include',
          headers,
        });
        if (!active) return;
        const data = await parseResponseJsonSafe(res);
        if (!active) return;

        const serverParticipant =
          data?.participant && typeof data.participant === 'object'
            ? data.participant
            : data?.student && typeof data.student === 'object'
              ? data.student
              : null;
        const resolvedServerName = String(serverParticipant?.name || '').trim();
        const resolvedServerToken = String(
          serverParticipant?.token || data?.room?.token || ''
        )
          .trim()
          .toUpperCase();
        const hasVerifiedIdentity = Boolean(
          data?.verified && resolvedServerName && resolvedServerToken
        );

        const outcome = evaluateStudentVerificationResponse({
          httpStatus: res.status,
          success: Boolean(data?.success),
          verified: hasVerifiedIdentity,
          serverMessage: data?.message ? String(data.message) : null,
        });

        setSessionVerificationStatus(outcome.status);
        setIsVerifyingSession(false);

        if (outcome.status === 'TIDAK VALID' && outcome.shouldClearSession) {
          setStudentExamSessionToken(null);
          setSessionNotice(outcome.message);
          setAuthSession(null);
          try {
            localStorage.removeItem(AUTH_SESSION_STORAGE_KEY);
          } catch {
            // Ignore storage error
          }
          return;
        }

        if (outcome.status === 'SERVER TIDAK TERSEDIA') {
          setSessionNotice(outcome.message);
          return;
        }

        setSessionNotice(null);
        if (serverParticipant) {
          setAuthSession((prev) => {
            if (!prev || prev.role !== 'student') return prev;
            const nextName = resolvedServerName;
            const nextNisn = String(serverParticipant.nisn || '-').trim() || '-';
            const nextKelas = String(serverParticipant.kelas || '-').trim() || '-';
            const nextToken = resolvedServerToken;
            if (
              prev.name === nextName &&
              prev.nisn === nextNisn &&
              prev.kelas === nextKelas &&
              prev.token === nextToken
            ) {
              return prev;
            }
            const updated: AuthSession = {
              ...prev,
              name: nextName,
              nisn: nextNisn,
              kelas: nextKelas,
              token: nextToken,
            };
            try {
              localStorage.setItem(
                AUTH_SESSION_STORAGE_KEY,
                JSON.stringify({ role: 'student', loggedInAt: updated.loggedInAt })
              );
            } catch {
              // Ignore storage error
            }
            return updated;
          });
        }
      } catch {
        if (!active) return;
        const outcome = evaluateStudentVerificationResponse({ networkError: true });
        setSessionVerificationStatus(outcome.status);
        setIsVerifyingSession(false);
        setSessionNotice(outcome.message);
      }
    };

    void verifyStudentSession(verifySessionTick > 0);
    const onFocus = () => {
      void verifyStudentSession(false);
    };
    window.addEventListener('focus', onFocus);
    const intervalId = window.setInterval(() => {
      void verifyStudentSession(false);
    }, 60000);

    return () => {
      active = false;
      window.removeEventListener('focus', onFocus);
      window.clearInterval(intervalId);
    };
  }, [authSession?.role, authSession?.loggedInAt, verifySessionTick]);

  // Sync local registered teachers, participants, and GAS settings with backend store once authenticated
  useEffect(() => {
    if (authSession?.role !== 'teacher' || sessionVerificationStatus !== 'TERVALIDASI') return;
    const accRole = authSession.accountRole;
    const hasPrimaryAdminAuthority = Boolean(
      authSession.isPrimaryAdmin !== undefined
        ? authSession.isPrimaryAdmin
        : isFirebasePrimaryAdmin
    );

    if (accRole === 'Admin Sekolah') {
      fetch('/api/teachers', {
        method: 'GET',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      })
        .then((res) => (res.ok ? parseResponseJsonSafe(res) : null))
        .then((data) => {
          if (data?.success && Array.isArray(data.teachers)) {
            const list = sanitizeTeachers(data.teachers);
            if (isFirebaseSignedIn && hasHydratedTeacherAccounts && cloudTeacherAccounts.length > 0) {
              const merged = mergeTeachersServerAndCloud({
                serverTeachers: list,
                cloudTeachers: sanitizeTeachers(cloudTeacherAccounts),
                pendingLocalByEmail: pendingTeacherUpdatesRef.current,
                isPrimaryAdmin: hasPrimaryAdminAuthority,
              });
              setRegisteredTeachers(merged);
            } else {
              setRegisteredTeachers(list);
              if (isFirebaseSignedIn && isFirebasePrimaryAdmin && hasHydratedTeacherAccounts && list.length > 0) {
                void syncTeacherAccountsBatchToCloud(list);
              }
            }
          }
        })
        .catch(() => {
          // Ignore offline error
        });

      if (hasPrimaryAdminAuthority) {
        const legacyLocalSecret = (() => {
          try {
            return localStorage.getItem('soalpintar_gas_api_secret') || '';
          } catch {
            return '';
          }
        })();

        fetch('/api/gas/settings/sync', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            webAppUrl,
            guruName,
            ...(legacyLocalSecret ? { apiSecret: legacyLocalSecret } : {}),
            shuffleQuestions,
            shuffleOptions,
            customCodeGs,
          }),
        })
          .then((res) => (res.ok ? parseResponseJsonSafe(res) : null))
          .then((data) => {
            const s = data?.settings as PublicGasSettings | undefined;
            if (!data?.success || !s) return;

            const serverHasPwd = Boolean(s.hasSettingsPassword);
            setServerHasGasPassword(serverHasPwd);
            const serverHasSecret = Boolean(s.hasApiSecret);
            setHasApiSecret(serverHasSecret);
            try {
              localStorage.setItem(GAS_HAS_PWD_STORAGE_KEY, serverHasPwd ? '1' : '0');
              localStorage.setItem(GAS_HAS_API_SECRET_STORAGE_KEY, serverHasSecret ? '1' : '0');
              localStorage.removeItem('soalpintar_gas_api_secret');
              localStorage.removeItem('soalpintar_gas_pwd_hash');
            } catch {
              // Ignore storage error
            }

            const hasServerData = Boolean(
              s.updatedAt || s.webAppUrl || s.customCodeGs || s.hasApiSecret || serverHasPwd
            );
            if (!hasServerData) return;

            const syncedUrl = String(s.webAppUrl ?? '');
            const syncedGuru = String(s.guruName ?? '') || 'Apendi Mukdor, S.Pd.';
            const syncedCode = String(s.customCodeGs ?? '');

            setWebAppUrl(syncedUrl);
            setGuruName(syncedGuru);
            setShuffleQuestions(Boolean(s.shuffleQuestions));
            setShuffleOptions(Boolean(s.shuffleOptions));
            setCustomCodeGs(syncedCode);

            try {
              localStorage.setItem('soalpintar_gas_webapp_url', syncedUrl);
              localStorage.setItem('soalpintar_gas_guru_name', syncedGuru);
              localStorage.setItem('soalpintar_gas_shuffle_q', String(Boolean(s.shuffleQuestions)));
              localStorage.setItem('soalpintar_gas_shuffle_o', String(Boolean(s.shuffleOptions)));
              if (s.customCodeGs) {
                localStorage.setItem('soalpintar_gas_custom_code_gs', s.customCodeGs);
              } else {
                localStorage.removeItem('soalpintar_gas_custom_code_gs');
              }
            } catch {
              // Ignore storage error
            }
          })
          .catch(() => {
            // Ignore offline error
          });
      }
    }

    if (accRole === 'Guru Mapel' || (accRole === 'Admin Sekolah' && !hasPrimaryAdminAuthority)) {
      fetch('/api/gas/settings', {
        method: 'GET',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      })
        .then((res) => (res.ok ? parseResponseJsonSafe(res) : null))
        .then((data) => {
          const s = data?.settings as PublicGasSettings | undefined;
          if (!data?.success || !s) return;

          const serverHasSecret = Boolean(s.hasApiSecret);
          setHasApiSecret(serverHasSecret);
          setServerHasGasPassword(Boolean(s.hasSettingsPassword));

          const hasServerData = Boolean(
            s.updatedAt || s.webAppUrl || s.customCodeGs || s.hasApiSecret || s.hasSettingsPassword
          );
          if (!hasServerData) return;

          const syncedUrl = String(s.webAppUrl ?? '');
          const syncedGuru = String(s.guruName ?? '') || 'Apendi Mukdor, S.Pd.';
          const syncedCode = String(s.customCodeGs ?? '');

          setWebAppUrl(syncedUrl);
          setGuruName(syncedGuru);
          setShuffleQuestions(Boolean(s.shuffleQuestions));
          setShuffleOptions(Boolean(s.shuffleOptions));
          setCustomCodeGs(syncedCode);

          try {
            localStorage.setItem(GAS_HAS_API_SECRET_STORAGE_KEY, serverHasSecret ? '1' : '0');
            localStorage.setItem('soalpintar_gas_webapp_url', syncedUrl);
            localStorage.setItem('soalpintar_gas_guru_name', syncedGuru);
            localStorage.setItem('soalpintar_gas_shuffle_q', String(Boolean(s.shuffleQuestions)));
            localStorage.setItem('soalpintar_gas_shuffle_o', String(Boolean(s.shuffleOptions)));
            if (s.customCodeGs) {
              localStorage.setItem('soalpintar_gas_custom_code_gs', s.customCodeGs);
            } else {
              localStorage.removeItem('soalpintar_gas_custom_code_gs');
            }
          } catch {
            // Ignore storage error
          }
        })
        .catch(() => {
          // Ignore offline error
        });
    }

    if (accRole === 'Admin Sekolah' || accRole === 'Guru Mapel') {
      // Only fetch/sync server registry if Cloud Firestore hasn't hydrated yet or has no student docs yet
      if (!isFirebaseSignedIn || !hasHydratedStudents || cloudStudents.length === 0) {
        fetch('/api/participants/sync', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ participants: examParticipants }),
        })
          .then((res) => (res.ok ? parseResponseJsonSafe(res) : null))
          .then((data) => {
            if (data?.success && Array.isArray(data.participants)) {
              setExamParticipants(sanitizeParticipants(data.participants));
            }
          })
          .catch(() => {
            // Ignore offline error
          });
      }
    }
  }, [authSession?.role, authSession?.loggedInAt, sessionVerificationStatus]);

  // Keep server live rooms synchronized for authenticated teacher sessions without wiping rooms from other sessions or resurrecting deleted rooms
  useEffect(() => {
    const currentCodes = managedTokens
      .map((t) => String(t.token || '').trim().toUpperCase())
      .filter(Boolean);
    const currentSet = new Set(currentCodes);
    const removedCodes = prevManagedTokenCodesRef.current.filter(
      (code) => !currentSet.has(code)
    );
    prevManagedTokenCodesRef.current = currentCodes;

    if (authSession?.role !== 'teacher' || sessionVerificationStatus !== 'TERVALIDASI' || mode !== 'teacher') return;

    for (const removedCode of removedCodes) {
      fetch(`/api/rooms/${encodeURIComponent(removedCode)}`, {
        method: 'DELETE',
        credentials: 'include',
      }).catch(() => {
        // Ignore offline error
      });
    }

    const dismissedSet = new Set(
      dismissedLiveTokens.map((t) => String(t || '').trim().toUpperCase())
    );
    const tokensToSync = managedTokens.filter(
      (t) => !dismissedSet.has(String(t.token || '').trim().toUpperCase())
    );
    if (tokensToSync.length === 0) return;

    fetch('/api/rooms/sync', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tokens: tokensToSync }),
    }).catch(() => {
      // Ignore offline error
    });
  }, [authSession?.role, sessionVerificationStatus, mode, managedTokens, dismissedLiveTokens]);

  const authTeacherAccountRole =
    authSession?.role === 'teacher' ? authSession.accountRole : undefined;
  const authTeacherIsPrimary =
    authSession?.role === 'teacher' ? Boolean(authSession.isPrimaryAdmin) : false;

  // Refresh teachers list whenever Admin opens Pengguna Guru & Pengawas tab
  useEffect(() => {
    if (
      authSession?.role !== 'teacher' ||
      sessionVerificationStatus !== 'TERVALIDASI' ||
      authTeacherAccountRole !== 'Admin Sekolah'
    )
      return;
    if (activeTab !== 'teacher_users') return;

    fetch('/api/teachers', {
      method: 'GET',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
    })
      .then((res) => (res.ok ? parseResponseJsonSafe(res) : null))
      .then((data) => {
        if (data?.success && Array.isArray(data.teachers)) {
          const list = sanitizeTeachers(data.teachers);
          if (isFirebaseSignedIn && hasHydratedTeacherAccounts && cloudTeacherAccounts.length > 0) {
            const serverEmails = new Set(list.map((t) => t.email.toLowerCase()));
            const missingFromServer = sanitizeTeachers(cloudTeacherAccounts).filter(
              (ct) => !serverEmails.has(ct.email.toLowerCase())
            );
            if (missingFromServer.length > 0) {
              void fetch('/api/teachers/sync', {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  teachers: missingFromServer,
                  allowMetadataOnly: true,
                }),
              }).catch(() => {});
            }
            const cloudEmails = new Set(
              sanitizeTeachers(cloudTeacherAccounts).map((ct) => ct.email.toLowerCase())
            );
            const missingFromCloud = list.filter(
              (st) => !cloudEmails.has(st.email.toLowerCase())
            );
            if (missingFromCloud.length > 0 && isFirebasePrimaryAdmin) {
              void syncTeacherAccountsBatchToCloud(missingFromCloud);
            }
            const merged = mergeTeachersServerAndCloud({
              serverTeachers: list,
              cloudTeachers: sanitizeTeachers(cloudTeacherAccounts),
              pendingLocalByEmail: pendingTeacherUpdatesRef.current,
              isPrimaryAdmin: Boolean(
                authSession.isPrimaryAdmin !== undefined
                  ? authTeacherIsPrimary
                  : isFirebasePrimaryAdmin
              ),
            });
            setRegisteredTeachers(merged);
          } else {
            setRegisteredTeachers(list);
            if (isFirebaseSignedIn && isFirebasePrimaryAdmin && hasHydratedTeacherAccounts && list.length > 0) {
              void syncTeacherAccountsBatchToCloud(list);
            }
          }
        }
      })
      .catch(() => {
        // Ignore offline error
      });
  }, [
    authSession?.role,
    authTeacherIsPrimary,
    sessionVerificationStatus,
    authTeacherAccountRole,
    activeTab,
    isFirebaseSignedIn,
    isFirebasePrimaryAdmin,
    hasHydratedTeacherAccounts,
    cloudTeacherAccounts,
    syncTeacherAccountsBatchToCloud,
  ]);

  // Refresh participants list whenever Admin, Guru Mapel, or Pengawas opens Peserta Ujian tab (merges with Cloud Firestore)
  useEffect(() => {
    if (authSession?.role !== 'teacher' || sessionVerificationStatus !== 'TERVALIDASI') return;
    if (
      authTeacherAccountRole !== 'Admin Sekolah' &&
      authTeacherAccountRole !== 'Guru Mapel' &&
      authTeacherAccountRole !== 'Pengawas'
    )
      return;
    if (activeTab !== 'exam_participants') return;

    fetch('/api/participants', {
      method: 'GET',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
    })
      .then((res) => (res.ok ? parseResponseJsonSafe(res) : null))
      .then((data) => {
        if (data?.success && Array.isArray(data.participants)) {
          const serverList = sanitizeParticipants(data.participants);
          if (!isFirebaseSignedIn || !hasHydratedStudents || cloudStudents.length === 0) {
            setExamParticipants(serverList);
          }
        }
      })
      .catch(() => {
        // Ignore offline error
      });
  }, [authSession?.role, sessionVerificationStatus, authTeacherAccountRole, activeTab, isFirebaseSignedIn, hasHydratedStudents, cloudStudents.length]);

  const handleCreateTeacher = async (
    payload: Omit<TeacherAccount, 'id' | 'createdAt'>
  ): Promise<{ success: boolean; message?: string; teacher?: TeacherAccount }> => {
    try {
      const res = await fetch('/api/teachers', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await parseResponseJsonSafe(res);
      if (res.status === 401 || res.status === 403) {
        return {
          success: false,
          message:
            data?.message ||
            'Sesi Admin Sekolah diperlukan atau telah berakhir. Silakan logout dan login kembali sebagai Admin Sekolah.',
        };
      }
      if (!res.ok || !data?.success || !data?.teacher) {
        return { success: false, message: data?.message || data?.error || 'Gagal mendaftarkan guru.' };
      }
      const createdTeacher = sanitizeTeachers([data.teacher])[0];
      if (createdTeacher) {
        pendingTeacherUpdatesRef.current.set(createdTeacher.email.toLowerCase(), {
          teacher: createdTeacher,
          updatedAtMs: Date.now(),
        });
      }
      if (Array.isArray(data.teachers)) {
        const list = sanitizeTeachers(data.teachers);
        setRegisteredTeachers((prev) =>
          mergeTeachersServerAndCloud({
            serverTeachers: list,
            cloudTeachers: prev.filter(
              (p) => !list.some((s) => s.email.toLowerCase() === p.email.toLowerCase())
            ),
            pendingLocalByEmail: pendingTeacherUpdatesRef.current,
            isPrimaryAdmin,
          })
        );
      } else if (createdTeacher) {
        setRegisteredTeachers((prev) => [createdTeacher, ...prev]);
      }
      if (createdTeacher && isFirebaseSignedIn && isFirebasePrimaryAdmin) {
        await syncTeacherAccountToCloud(createdTeacher);
        if (
          createdTeacher.status === 'Aktif' &&
          createdTeacher.isActive !== false &&
          !allowedAccounts.some(
            (a) => a.email.toLowerCase() === createdTeacher.email.toLowerCase()
          )
        ) {
          await addAllowedAccount({
            email: createdTeacher.email,
            displayName: createdTeacher.name,
            role: createdTeacher.role,
          }).catch(() => {});
        }
      }
      return { success: true, teacher: createdTeacher };
    } catch {
      return { success: false, message: 'Tidak dapat terhubung ke server untuk menyimpan data guru.' };
    }
  };

  const handleUpdateTeacher = async (
    id: string,
    updates: Partial<Omit<TeacherAccount, 'id' | 'createdAt'>>
  ): Promise<{ success: boolean; message?: string }> => {
    const existingTeacher = registeredTeachers.find((t) => t.id === id);
    try {
      const requestBody: Record<string, unknown> = { ...updates };
      if (existingTeacher) {
        requestBody.cloudFallback = {
          name: existingTeacher.name,
          email: existingTeacher.email,
          subject: existingTeacher.subject || '',
          school: existingTeacher.school || '',
          role: existingTeacher.role,
          status: existingTeacher.status,
          isActive: existingTeacher.isActive !== false && existingTeacher.status !== 'Nonaktif',
          createdAt: existingTeacher.createdAt,
          source: existingTeacher.source || 'pengaturan',
        };
      }

      const res = await fetch(`/api/teachers/${encodeURIComponent(id)}`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      });
      const data = await parseResponseJsonSafe(res);
      if (res.status === 401 || res.status === 403) {
        return {
          success: false,
          message:
            data?.message ||
            'Sesi Admin Sekolah diperlukan atau telah berakhir. Silakan logout dan login kembali sebagai Admin Sekolah.',
        };
      }
      if (!res.ok) {
        return { success: false, message: data?.message || data?.error || 'Gagal memperbarui data guru.' };
      }

      const updatedFromServer = data?.teacher ? sanitizeTeachers([data.teacher])[0] : undefined;
      const { password: _removedPwd, ...safeUpdates } = updates;
      const fallbackUpdated =
        updatedFromServer ||
        (existingTeacher
          ? normalizeTeacherRecord({
              ...existingTeacher,
              ...safeUpdates,
              ...(safeUpdates.status !== undefined
                ? { isActive: safeUpdates.status === 'Aktif' }
                : safeUpdates.isActive !== undefined
                  ? { status: safeUpdates.isActive ? 'Aktif' : 'Nonaktif' }
                  : {}),
            })
          : undefined);

      if (fallbackUpdated) {
        pendingTeacherUpdatesRef.current.set(fallbackUpdated.email.toLowerCase(), {
          teacher: fallbackUpdated,
          updatedAtMs: Date.now(),
        });
        if (
          existingTeacher &&
          existingTeacher.email.toLowerCase() !== fallbackUpdated.email.toLowerCase()
        ) {
          pendingTeacherUpdatesRef.current.delete(existingTeacher.email.toLowerCase());
        }
      }

      if (Array.isArray(data?.teachers)) {
        const list = sanitizeTeachers(data.teachers);
        setRegisteredTeachers((prev) =>
          mergeTeachersServerAndCloud({
            serverTeachers: list,
            cloudTeachers: prev.filter(
              (p) => !list.some((s) => s.email.toLowerCase() === p.email.toLowerCase())
            ),
            pendingLocalByEmail: pendingTeacherUpdatesRef.current,
            isPrimaryAdmin,
          })
        );
      } else if (fallbackUpdated) {
        setRegisteredTeachers((prev) =>
          prev.map((t) =>
            t.id === id || (existingTeacher && t.email.toLowerCase() === existingTeacher.email.toLowerCase())
              ? fallbackUpdated
              : t
          )
        );
      }

      if (fallbackUpdated && isFirebaseSignedIn && isFirebasePrimaryAdmin) {
        const cloudSyncRes = await syncTeacherAccountToCloud(fallbackUpdated);
        if (!cloudSyncRes.success && !cloudSyncRes.skipped) {
          return {
            success: false,
            message:
              cloudSyncRes.message ||
              'Status diperbarui di server, tetapi gagal menyinkronkan ke Cloud Firestore.',
          };
        }
        if (
          updates.status !== undefined ||
          updates.isActive !== undefined ||
          updates.role !== undefined
        ) {
          const matchingAllow = allowedAccounts.find(
            (a) => a.email.toLowerCase() === fallbackUpdated.email.toLowerCase()
          );
          const nextActive = fallbackUpdated.status === 'Aktif' && fallbackUpdated.isActive !== false;
          if (matchingAllow && matchingAllow.isActive !== nextActive) {
            await toggleAllowedAccount(matchingAllow.id, nextActive);
          } else if (!matchingAllow && nextActive) {
            await addAllowedAccount({
              email: fallbackUpdated.email,
              displayName: fallbackUpdated.name,
              role: fallbackUpdated.role,
            }).catch(() => {});
          }
        }
      }
      return { success: true };
    } catch {
      return { success: false, message: 'Tidak dapat terhubung ke server untuk memperbarui data guru.' };
    }
  };

  const handleDeleteTeacher = async (
    id: string
  ): Promise<{ success: boolean; message?: string }> => {
    const target = registeredTeachers.find((t) => t.id === id);
    if (target && activeTeacherEmail && target.email.toLowerCase() === activeTeacherEmail.toLowerCase()) {
      return { success: false, message: 'Akun Admin yang sedang login tidak dapat dihapus.' };
    }

    try {
      const emailParam = target?.email ? `?email=${encodeURIComponent(target.email)}` : '';
      const res = await fetch(`/api/teachers/${encodeURIComponent(id)}${emailParam}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await parseResponseJsonSafe(res);
      if (res.status === 401 || res.status === 403) {
        return {
          success: false,
          message:
            data?.message ||
            'Sesi Admin Sekolah diperlukan atau telah berakhir. Silakan logout dan login kembali sebagai Admin Sekolah.',
        };
      }
      if (!res.ok && res.status !== 404) {
        return { success: false, message: data?.message || data?.error || 'Gagal menghapus akun guru.' };
      }
      if (target?.email) {
        pendingTeacherUpdatesRef.current.delete(target.email.toLowerCase());
      }
      if (res.ok && Array.isArray(data?.teachers)) {
        const list = sanitizeTeachers(data.teachers);
        setRegisteredTeachers((prev) =>
          prev
            .filter(
              (p) =>
                p.id !== id &&
                (!target?.email || p.email.toLowerCase() !== target.email.toLowerCase())
            )
            .map((p) => list.find((s) => s.email.toLowerCase() === p.email.toLowerCase()) || p)
            .concat(
              list.filter(
                (s) =>
                  !registeredTeachers.some(
                    (p) => p.email.toLowerCase() === s.email.toLowerCase()
                  )
              )
            )
        );
      } else {
        setRegisteredTeachers((prev) =>
          prev.filter(
            (t) =>
              t.id !== id &&
              (!target?.email || t.email.toLowerCase() !== target.email.toLowerCase())
          )
        );
      }
      if (isFirebaseSignedIn && isFirebasePrimaryAdmin) {
        const cloudMatchIds = new Set<string>([id]);
        if (target?.email) {
          for (const ct of cloudTeacherAccounts) {
            if (ct.email.toLowerCase() === target.email.toLowerCase()) {
              cloudMatchIds.add(ct.id);
            }
          }
        }
        for (const cid of cloudMatchIds) {
          await deleteTeacherAccountFromCloud(cid);
        }
      }
      return { success: true };
    } catch {
      return { success: false, message: 'Tidak dapat terhubung ke server untuk menghapus akun guru.' };
    }
  };

  const handleCreateParticipant = async (
    payload: Omit<ExamParticipantRecord, 'id' | 'createdAt'>
  ): Promise<{ success: boolean; message?: string; participant?: ExamParticipantRecord }> => {
    if (activeTeacherRole === 'Pengawas') {
      return { success: false, message: 'Pengawas hanya memiliki akses lihat daftar peserta.' };
    }
    const cleanName = String(payload.name || '').trim();
    const cleanNisn = String(payload.nisn || '').trim();
    const cleanKelas = String(payload.kelas || '').trim();
    if (!cleanName || !cleanNisn || !cleanKelas) {
      return {
        success: false,
        message: 'Nama lengkap, NISN / Nomor Peserta, dan Kelas wajib diisi.',
      };
    }

    if (
      cleanNisn !== '-' &&
      examParticipants.some((p) => p.nisn.trim().toLowerCase() === cleanNisn.toLowerCase())
    ) {
      return {
        success: false,
        message: `NISN / ID Peserta "${cleanNisn}" sudah terdaftar.`,
      };
    }

    const rawAccessDigits = String(payload.accessCode ?? '').replace(/\D/g, '');
    if (payload.accessCode && rawAccessDigits.length !== 7) {
      return {
        success: false,
        message: 'Kode akses peserta harus terdiri dari tepat 7 angka.',
      };
    }

    const cleanRuang = String(payload.ruang ?? '').trim();
    const cleanSesi = String(payload.sesi ?? '').trim();
    const cleanRoomNumber =
      String(payload.roomNumber ?? '').trim() ||
      [cleanRuang, cleanSesi].filter(Boolean).join(' / ');

    const normalizedPayload: Omit<ExamParticipantRecord, 'id' | 'createdAt'> = {
      ...payload,
      name: cleanName,
      nisn: cleanNisn,
      kelas: cleanKelas,
      ruang: cleanRuang || cleanRoomNumber,
      sesi: cleanSesi,
      roomNumber: cleanRoomNumber,
      email: String(payload.email ?? '').trim(),
      accessCode: rawAccessDigits.length === 7 ? rawAccessDigits : undefined,
      source: 'manual',
    };

    try {
      const res = await fetch('/api/participants', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(normalizedPayload),
      });
      const data = await parseResponseJsonSafe(res);
      if (res.status === 401 || res.status === 403) {
        return {
          success: false,
          message:
            data?.message ||
            'Sesi Admin Sekolah / Guru Mapel tidak aktif. Silakan login kembali.',
        };
      }
      if (!res.ok) {
        return {
          success: false,
          message: data?.message || data?.error || `Gagal menyimpan peserta ke server (HTTP ${res.status}).`,
        };
      }
      if (data?.success && Array.isArray(data.participants)) {
        const syncedList = sanitizeParticipants(data.participants);
        setExamParticipants(syncedList);
        const createdParticipant = (data.participant as ExamParticipantRecord | undefined) || syncedList[0];
        if (createdParticipant) {
          if (isFirebaseSignedIn) {
            void syncStudentToCloud(createdParticipant).then((cloudRes) => {
              if (!cloudRes.success) enqueueStudentUpsert(createdParticipant);
            });
          } else {
            enqueueStudentUpsert(createdParticipant);
          }
        }
        return { success: true, participant: createdParticipant };
      }
      return {
        success: false,
        message: data?.message || 'Respons server tidak valid saat menambah peserta.',
      };
    } catch {
      return {
        success: false,
        message: 'Tidak dapat terhubung ke server untuk menyimpan peserta baru.',
      };
    }
  };

  const handleImportParticipants = async (
    rows: Array<Omit<ExamParticipantRecord, 'id' | 'createdAt'>>,
    replaceExisting: boolean
  ): Promise<{ success: boolean; message?: string; importedCount?: number }> => {
    if (activeTeacherRole === 'Pengawas') {
      return { success: false, message: 'Pengawas tidak memiliki hak akses untuk mengimpor peserta.' };
    }
    try {
      const res = await fetch('/api/participants/import', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ participants: rows, replaceExisting }),
      });
      const data = await parseResponseJsonSafe(res);
      if (!res.ok && res.status !== 404 && data) {
        return { success: false, message: data?.message || 'Gagal mengimpor peserta dari Excel.' };
      }
      if (data?.success && Array.isArray(data.participants)) {
        const cleanedList = sanitizeParticipants(data.participants);
        setExamParticipants(cleanedList);
        if (isFirebaseSignedIn) {
          void (async () => {
            if (replaceExisting) {
              await clearStudentsInCloud();
            }
            const batchRes = await syncStudentsBatchToCloud(cleanedList);
            if (!batchRes.success) {
              cleanedList.forEach((s) => enqueueStudentUpsert(s));
            }
          })();
        } else {
          cleanedList.forEach((s) => enqueueStudentUpsert(s));
        }
        return { success: true, importedCount: data.importedCount ?? rows.length };
      }
    } catch {
      // Offline fallback below
    }

    const now = Date.now();
    const mapped: ExamParticipantRecord[] = rows.map((r, idx) => {
      const cleanCode = r.accessCode ? String(r.accessCode).replace(/\D/g, '') : '';
      return {
        ...r,
        id: `peserta-xls-${now}-${idx}`,
        accessCode: /^\d{7}$/.test(cleanCode)
          ? cleanCode
          : String(Math.floor(1000000 + Math.random() * 9000000)),
        createdAt: new Date().toISOString(),
        source: 'excel',
      };
    });

    setExamParticipants((prev) => (replaceExisting ? mapped : [...prev, ...mapped]));
    if (isFirebaseSignedIn) {
      void (async () => {
        if (replaceExisting) {
          await clearStudentsInCloud();
        }
        const batchRes = await syncStudentsBatchToCloud(mapped);
        if (!batchRes.success) {
          mapped.forEach((s) => enqueueStudentUpsert(s));
        }
      })();
    } else {
      mapped.forEach((s) => enqueueStudentUpsert(s));
    }
    return { success: true, importedCount: mapped.length };
  };

  const handleUpdateParticipant = async (
    id: string,
    updates: Partial<Omit<ExamParticipantRecord, 'id' | 'createdAt'>> & {
      regenerateAccessCode?: boolean;
    }
  ): Promise<{ success: boolean; message?: string }> => {
    if (activeTeacherRole === 'Pengawas') {
      return { success: false, message: 'Pengawas tidak memiliki hak akses untuk mengubah peserta.' };
    }
    const existingTarget = examParticipants.find((p) => p.id === id);

    if (updates.name !== undefined && !String(updates.name).trim()) {
      return { success: false, message: 'Nama lengkap peserta wajib diisi.' };
    }
    if (updates.kelas !== undefined && !String(updates.kelas).trim()) {
      return { success: false, message: 'Kelas / Rombel peserta wajib diisi.' };
    }
    if (updates.nisn !== undefined) {
      const cleanNisn = String(updates.nisn).trim();
      if (!cleanNisn) {
        return { success: false, message: 'NISN / Nomor Peserta tidak boleh kosong.' };
      }
      if (
        cleanNisn !== '-' &&
        examParticipants.some((p) => p.id !== id && p.nisn.trim().toLowerCase() === cleanNisn.toLowerCase())
      ) {
        return {
          success: false,
          message: `NISN / ID "${cleanNisn}" sudah digunakan peserta lain.`,
        };
      }
    }
    if (!updates.regenerateAccessCode && updates.accessCode !== undefined) {
      const cleanCode = String(updates.accessCode).trim();
      if (cleanCode && !/^\d{7}$/.test(cleanCode)) {
        return { success: false, message: 'Kode akses harus terdiri dari tepat 7 digit angka.' };
      }
    }

    const requestBody = {
      ...updates,
      ...(existingTarget?.nisn ? { originalNisn: existingTarget.nisn } : {}),
    };

    try {
      const res = await fetch(`/api/participants/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      });
      const data = await parseResponseJsonSafe(res);

      // Jika data hanya ada di cache lokal dan belum tercatat di server (404), daftarkan ulang sebagai peserta server
      if (res.status === 404 && existingTarget) {
        const mergedPayload: Omit<ExamParticipantRecord, 'id' | 'createdAt'> = {
          name: updates.name !== undefined ? String(updates.name).trim() : existingTarget.name,
          nisn: updates.nisn !== undefined ? String(updates.nisn).trim() : existingTarget.nisn,
          absen: updates.absen !== undefined ? String(updates.absen).trim() : existingTarget.absen || '',
          kelas: updates.kelas !== undefined ? String(updates.kelas).trim() : existingTarget.kelas,
          ruang: updates.ruang !== undefined ? String(updates.ruang).trim() : existingTarget.ruang || '',
          sesi: updates.sesi !== undefined ? String(updates.sesi).trim() : existingTarget.sesi || '',
          roomNumber:
            updates.roomNumber !== undefined
              ? String(updates.roomNumber).trim()
              : existingTarget.roomNumber || '',
          email: updates.email !== undefined ? String(updates.email).trim() : existingTarget.email || '',
          gender: existingTarget.gender || '',
          status: updates.status || existingTarget.status,
          source: existingTarget.source || 'manual',
          ...(updates.regenerateAccessCode
            ? {}
            : updates.accessCode
            ? { accessCode: updates.accessCode }
            : existingTarget.accessCode
            ? { accessCode: existingTarget.accessCode }
            : {}),
        };
        const recreateRes = await fetch('/api/participants', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(mergedPayload),
        });
        const recreateData = await parseResponseJsonSafe(recreateRes);
        if (recreateRes.ok && recreateData?.success && Array.isArray(recreateData.participants)) {
          setExamParticipants(sanitizeParticipants(recreateData.participants));
          if (recreateData.participant) {
            if (isFirebaseSignedIn) {
              void syncStudentToCloud(recreateData.participant).then((cloudRes) => {
                if (!cloudRes.success) enqueueStudentUpsert(recreateData.participant);
              });
            } else {
              enqueueStudentUpsert(recreateData.participant);
            }
          }
          return { success: true };
        }
        return {
          success: false,
          message: recreateData?.message || 'Data peserta tidak ditemukan di server.',
        };
      }

      if (res.status === 401 || res.status === 403) {
        return {
          success: false,
          message:
            data?.message ||
            'Sesi Admin Sekolah / Guru Mapel tidak aktif. Silakan login kembali untuk mengedit peserta.',
        };
      }

      if (!res.ok) {
        return {
          success: false,
          message: data?.message || data?.error || `Gagal memperbarui data peserta (HTTP ${res.status}).`,
        };
      }

      if (data?.success && Array.isArray(data.participants)) {
        const syncedList = sanitizeParticipants(data.participants);
        setExamParticipants(syncedList);
        const updatedParticipant =
          (data.participant as ExamParticipantRecord | undefined) ||
          syncedList.find((p) => p.id === id);
        if (updatedParticipant) {
          if (isFirebaseSignedIn) {
            void syncStudentToCloud(updatedParticipant).then((cloudRes) => {
              if (!cloudRes.success) enqueueStudentUpsert(updatedParticipant);
            });
          } else {
            enqueueStudentUpsert(updatedParticipant);
          }
        }
        return { success: true };
      }

      return {
        success: false,
        message: data?.message || 'Respons server tidak valid saat menyimpan perubahan.',
      };
    } catch {
      return {
        success: false,
        message: 'Tidak dapat terhubung ke server untuk menyimpan perubahan peserta.',
      };
    }
  };

  const handleDeleteParticipant = async (
    id: string
  ): Promise<{ success: boolean; message?: string }> => {
    if (activeTeacherRole === 'Pengawas') {
      return { success: false, message: 'Pengawas tidak memiliki hak akses untuk menghapus peserta.' };
    }
    const target = examParticipants.find((p) => p.id === id);
    const nisnQuery =
      target?.nisn && target.nisn !== '-'
        ? `?nisn=${encodeURIComponent(target.nisn)}`
        : '';
    try {
      const res = await fetch(`/api/participants/${encodeURIComponent(id)}${nisnQuery}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      const data = await parseResponseJsonSafe(res);
      if (res.status === 401 || res.status === 403) {
        return {
          success: false,
          message:
            data?.message ||
            'Sesi Admin / Guru Mapel diperlukan atau telah berakhir. Silakan login kembali untuk menghapus peserta.',
        };
      }
      if (res.status === 404) {
        setExamParticipants((prev) => prev.filter((p) => p.id !== id));
        if (isFirebaseSignedIn) {
          void deleteStudentFromCloud(id).then((cloudRes) => {
            if (!cloudRes.success) enqueueStudentDelete(id);
          });
        } else {
          enqueueStudentDelete(id);
        }
        return { success: true };
      }
      if (!res.ok) {
        return {
          success: false,
          message: data?.message || data?.error || 'Gagal menghapus data peserta dari server.',
        };
      }
      if (data?.success && Array.isArray(data.participants)) {
        setExamParticipants(sanitizeParticipants(data.participants));
        if (isFirebaseSignedIn) {
          void deleteStudentFromCloud(id).then((cloudRes) => {
            if (!cloudRes.success) enqueueStudentDelete(id);
          });
        } else {
          enqueueStudentDelete(id);
        }
        return { success: true };
      }
    } catch {
      return {
        success: false,
        message: 'Tidak dapat terhubung ke server untuk menghapus data peserta.',
      };
    }

    setExamParticipants((prev) => prev.filter((p) => p.id !== id));
    if (isFirebaseSignedIn) {
      void deleteStudentFromCloud(id).then((cloudRes) => {
        if (!cloudRes.success) enqueueStudentDelete(id);
      });
    } else {
      enqueueStudentDelete(id);
    }
    return { success: true };
  };

  const handleClearParticipants = async (): Promise<{ success: boolean; message?: string }> => {
    if (activeTeacherRole === 'Pengawas') {
      return { success: false, message: 'Pengawas tidak memiliki hak akses untuk mengosongkan peserta.' };
    }
    const existingIds = examParticipants.map((p) => p.id);
    try {
      const res = await fetch('/api/participants', {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: existingIds, confirmClearAll: true }),
      });
      const data = await parseResponseJsonSafe(res);
      if (res.status === 401 || res.status === 403) {
        return {
          success: false,
          message:
            data?.message ||
            'Sesi Admin / Guru Mapel diperlukan atau telah berakhir. Silakan login kembali untuk mengosongkan peserta.',
        };
      }
      if (!res.ok) {
        return {
          success: false,
          message: data?.message || data?.error || 'Gagal mengosongkan daftar peserta di server.',
        };
      }
      setExamParticipants([]);
      if (isFirebaseSignedIn) {
        await clearStudentsInCloud(existingIds);
      } else {
        existingIds.forEach((pid) => enqueueStudentDelete(pid));
      }
      return { success: true };
    } catch {
      return {
        success: false,
        message: 'Tidak dapat terhubung ke server untuk mengosongkan daftar peserta.',
      };
    }
  };

  const handleAddManualForm = (entry: ManualGoogleFormEntry) => {
    const cleaned = sanitizeManualForms([entry])[0] || entry;
    setManualForms((prev) => [cleaned, ...prev.filter((m) => m.id !== cleaned.id)]);
    if (isFirebaseSignedIn) {
      void syncManualFormToCloud(cleaned).then((res) => {
        if (!res.success) enqueueManualFormUpsert(cleaned);
      });
    } else {
      enqueueManualFormUpsert(cleaned);
    }
  };

  const handleDeleteManualForm = (id: string) => {
    setManualForms((prev) => prev.filter((m) => m.id !== id));
    if (isFirebaseSignedIn) {
      void deleteManualFormFromCloud(id).then((res) => {
        if (!res.success) enqueueManualFormDelete(id);
      });
    } else {
      enqueueManualFormDelete(id);
    }
  };

  // Active Exam Token & Room Configuration (synced from managedTokens)
  const [examConfig, setExamConfig] = useState<ExamTokenConfig>(() => {
    const cleanToken = initialTokenParam.toUpperCase();
    if (managedTokens.length === 0 && !urlParams.get('token')) {
      return {
        token: '',
        title: '',
        subject: '',
        grade: '',
        totalQuestions: 0,
        durationMinutes: 90,
        remainingSeconds: 90 * 60,
        maxViolations: 3,
        waitingRoomEnabled: false,
        isExamStarted: false,
        isActive: false,
        googleFormUrl: '',
        googleFormEditUrl: '',
        driveFolderUrl: 'https://drive.google.com',
        expiryMode: 'jp',
        jpCount: 2,
      };
    }

    const matched =
      managedTokens.find((t) => t.token.toUpperCase() === cleanToken) || managedTokens[0];
    if (matched) {
      const dur = matched.durationMinutes ?? 90;
      return {
        token: matched.token || cleanToken,
        title: matched.quizTitle || 'Ujian CBT',
        subject: matched.subject || 'Umum',
        grade: matched.grade || 'SMP',
        totalQuestions: matched.totalQuestions,
        durationMinutes: dur,
        remainingSeconds: dur * 60,
        maxViolations: matched.maxViolations || 3,
        waitingRoomEnabled: Boolean(matched.waitingRoomEnabled),
        isExamStarted: matched.isExamStarted !== false,
        isActive: matched.isActive !== false,
        googleFormUrl: matched.googleFormUrl || '',
        googleFormEditUrl: matched.googleFormEditUrl || '',
        driveFolderUrl: matched.driveFolderUrl || 'https://drive.google.com',
        expiryMode: matched.expiryDateTime ? 'datetime' : 'jp',
        expiryDateTime: matched.expiryDateTime || undefined,
        jpCount: 2,
      };
    }

    const firstPkg = packages[0];
    return {
      token: cleanToken,
      title: firstPkg?.title || 'Ujian CBT',
      subject: firstPkg?.subject || 'Umum',
      grade: firstPkg?.grade || 'SMP',
      totalQuestions: firstPkg?.questions?.length || 0,
      durationMinutes: 90,
      remainingSeconds: 90 * 60,
      maxViolations: 3,
      waitingRoomEnabled: false,
      isExamStarted: true,
      isActive: true,
      googleFormUrl: firstPkg?.googleFormUrl || '',
      googleFormEditUrl: firstPkg?.googleFormEditUrl || '',
      driveFolderUrl: firstPkg?.driveFolderUrl || 'https://drive.google.com',
      expiryMode: 'jp',
      jpCount: 2,
    };
  });

  // Sync dark mode class
  useEffect(() => {
    if (isDark) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [isDark]);

  // Background timer countdown for active exam
  useEffect(() => {
    const timer = setInterval(() => {
      setExamConfig((prev) => {
        if (prev.isExamStarted && prev.isActive !== false && prev.remainingSeconds > 0) {
          return { ...prev, remainingSeconds: prev.remainingSeconds - 1 };
        }
        return prev;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const activeTeacherName =
    authSession?.role === 'teacher' ? authSession.name : guruName;
  const activeTeacherEmail =
    authSession?.role === 'teacher' ? authSession.email : '';
  const matchedTeacherAccount = registeredTeachers.find(
    (t) => t.email.toLowerCase() === activeTeacherEmail.toLowerCase()
  );
  const activeTeacherRole: TeacherAccount['role'] =
    (authSession?.role === 'teacher' ? authSession.accountRole : undefined) ||
    matchedTeacherAccount?.role ||
    'Guru Mapel';
  const isSchoolAdmin = authSession?.role === 'teacher' && activeTeacherRole === 'Admin Sekolah';
  const isPrimaryAdmin = Boolean(
    isSchoolAdmin &&
      (authSession.isPrimaryAdmin !== undefined
        ? authSession.isPrimaryAdmin
        : isFirebasePrimaryAdmin)
  );
  isSchoolAdminRef.current = isPrimaryAdmin;

  // Sinkronkan Setting Web App (Code.gs) dua arah antara Cloud Firestore dan server/state untuk Admin & Guru Mapel yang ter-allowlist
  useEffect(() => {
    if (authSession?.role !== 'teacher' || !isFirebaseSignedIn || !hasHydratedWebAppSettings) return;
    if (activeTeacherRole === 'Pengawas') return;

    const pendingOutboxWebApp = readTempSyncOutbox().pendingWebAppSettings;
    if (pendingOutboxWebApp) return;

    const cloudHasSettings = Boolean(
      cloudWebAppSettings &&
        (cloudWebAppSettings.webAppUrl || cloudWebAppSettings.customCodeGs)
    );

    if (cloudHasSettings && cloudWebAppSettings) {
      const cloudUrl = String(cloudWebAppSettings.webAppUrl ?? '');
      const cloudGuru = String(cloudWebAppSettings.guruName ?? '') || 'Apendi Mukdor, S.Pd.';
      const cloudCode = String(cloudWebAppSettings.customCodeGs ?? '');
      const cloudShuffleQ = Boolean(cloudWebAppSettings.shuffleQuestions);
      const cloudShuffleO = Boolean(cloudWebAppSettings.shuffleOptions);

      if (activeTeacherRole === 'Guru Mapel') {
        if (cloudUrl && webAppUrl !== cloudUrl) setWebAppUrl(cloudUrl);
        if (cloudCode && customCodeGs !== cloudCode) setCustomCodeGs(cloudCode);
        if (cloudGuru && guruName !== cloudGuru) setGuruName(cloudGuru);
        setShuffleQuestions(cloudShuffleQ);
        setShuffleOptions(cloudShuffleO);
        return;
      }

      if (!isSchoolAdmin) return;

      // Update local state/cache immediately if Cloud Firestore was updated from another Admin device
      if (
        cloudUrl !== webAppUrl ||
        cloudCode !== customCodeGs ||
        cloudGuru !== guruName ||
        cloudShuffleQ !== shuffleQuestions ||
        cloudShuffleO !== shuffleOptions
      ) {
        setWebAppUrl(cloudUrl);
        setGuruName(cloudGuru);
        setShuffleQuestions(cloudShuffleQ);
        setShuffleOptions(cloudShuffleO);
        setCustomCodeGs(cloudCode);
        try {
          localStorage.setItem('soalpintar_gas_webapp_url', cloudUrl);
          localStorage.setItem('soalpintar_gas_guru_name', cloudGuru);
          localStorage.setItem('soalpintar_gas_shuffle_q', String(cloudShuffleQ));
          localStorage.setItem('soalpintar_gas_shuffle_o', String(cloudShuffleO));
          if (cloudCode) {
            localStorage.setItem('soalpintar_gas_custom_code_gs', cloudCode);
          } else {
            localStorage.removeItem('soalpintar_gas_custom_code_gs');
          }
        } catch {
          // Ignore storage error
        }
      }

      let active = true;
      fetch('/api/gas/settings', {
        method: 'GET',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      })
        .then((res) => (res.ok ? parseResponseJsonSafe(res) : null))
        .then(async (data) => {
          if (!active || !data?.success || !data.settings) return;
          const s = data.settings as PublicGasSettings;
          const serverAlreadyHasData = Boolean(
            s.updatedAt || s.webAppUrl || s.customCodeGs || s.hasApiSecret || s.hasSettingsPassword
          );
          if (serverAlreadyHasData) return;

          const syncRes = await fetch('/api/gas/settings/sync', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              webAppUrl: cloudUrl,
              guruName: cloudGuru,
              shuffleQuestions: cloudShuffleQ,
              shuffleOptions: cloudShuffleO,
              customCodeGs: cloudCode,
            }),
          });
          const syncData = syncRes.ok ? await parseResponseJsonSafe(syncRes) : null;
          const restored = syncData?.settings as PublicGasSettings | undefined;
          if (!active || !syncData?.success || !restored) return;

          const restoredUrl = String(restored.webAppUrl ?? '');
          const restoredGuru = String(restored.guruName ?? '') || 'Apendi Mukdor, S.Pd.';
          const restoredCode = String(restored.customCodeGs ?? '');

          setWebAppUrl(restoredUrl);
          setGuruName(restoredGuru);
          setShuffleQuestions(Boolean(restored.shuffleQuestions));
          setShuffleOptions(Boolean(restored.shuffleOptions));
          setCustomCodeGs(restoredCode);
        })
        .catch(() => {
          // Ignore offline error
        });

      return () => {
        active = false;
      };
    } else if (
      isSchoolAdmin &&
      isFirebasePrimaryAdmin &&
      cloudWebAppSettings === null &&
      (webAppUrl || customCodeGs)
    ) {
      // Backfill awal pengaturan Web App dari server/state lokal ke Firestore hanya setelah snapshot terhidrasi kosong
      void syncWebAppSettingsToCloud({
        webAppUrl,
        guruName,
        shuffleQuestions,
        shuffleOptions,
        customCodeGs,
      });
    }
  }, [
    authSession?.role,
    activeTeacherRole,
    isSchoolAdmin,
    isFirebaseSignedIn,
    isFirebasePrimaryAdmin,
    hasHydratedWebAppSettings,
    cloudWebAppSettings,
    webAppUrl,
    guruName,
    shuffleQuestions,
    shuffleOptions,
    customCodeGs,
    syncWebAppSettingsToCloud,
  ]);

  const handleVerifyGasSettingsPassword = async (
    password: string
  ): Promise<{ success: boolean; message?: string }> => {
    if (!hasGasSettingsPassword) {
      return { success: true };
    }
    try {
      const res = await fetch('/api/gas/settings/verify-password', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const data = await parseResponseJsonSafe(res);
      if (res.ok && data?.success && data?.verified) {
        return { success: true };
      }
      return {
        success: false,
        message: data?.message || 'Kata sandi Setting Web App tidak sesuai.',
      };
    } catch {
      return {
        success: false,
        message: 'Gagal memverifikasi kata sandi ke server. Pastikan koneksi aktif.',
      };
    }
  };

  const handleUpdateGasSettingsPassword = async (payload: {
    action: 'set' | 'remove';
    currentPassword?: string;
    newPassword?: string;
    adminPassword?: string;
  }): Promise<{ success: boolean; message?: string }> => {
    const cleanNew = String(payload.newPassword ?? '').trim();
    if (payload.action === 'set' && cleanNew.length < 8) {
      return {
        success: false,
        message: 'Kata sandi Setting Web App minimal harus 8 karakter agar lebih aman.',
      };
    }

    const adminEmail = activeTeacherEmail;
    try {
      const res = await fetch('/api/gas/settings/password', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          newPassword: cleanNew,
          adminEmail,
        }),
      });
      const data = await parseResponseJsonSafe(res);
      if (!res.ok) {
        return {
          success: false,
          message: data?.message || 'Gagal memperbarui kata sandi Setting Web App.',
        };
      }
      if (data?.success) {
        const nextHasPwd =
          payload.action === 'remove' ? false : Boolean(data.hasSettingsPassword ?? true);
        setServerHasGasPassword(nextHasPwd);
        try {
          localStorage.removeItem('soalpintar_gas_pwd_hash');
          localStorage.setItem(GAS_HAS_PWD_STORAGE_KEY, nextHasPwd ? '1' : '0');
        } catch {
          // Ignore storage error
        }
        return {
          success: true,
          message:
            data.message ||
            (nextHasPwd
              ? 'Kata sandi Setting Web App berhasil disimpan!'
              : 'Proteksi kata sandi Setting Web App dinonaktifkan.'),
        };
      }
      return {
        success: false,
        message: data?.message || 'Gagal memperbarui kata sandi Setting Web App.',
      };
    } catch {
      return {
        success: false,
        message: 'Gagal menghubungi server untuk memperbarui kata sandi Setting Web App.',
      };
    }
  };

  const syncViolationsFromServer = React.useCallback(async () => {
    if (authSession?.role !== 'teacher' || sessionVerificationStatus !== 'TERVALIDASI') return;
    try {
      const res = await fetch('/api/violations', {
        method: 'GET',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      });
      if (!res.ok) return;
      const data = await parseResponseJsonSafe(res);
      if (data?.success && Array.isArray(data.violations)) {
        const outbox = readTempSyncOutbox();
        const deletedIds = new Set([
          ...outbox.deleteViolationIds,
          ...Array.from(recentlyRemovedViolationIdsRef.current),
        ]);
        const cleanedServer = sanitizeViolations(data.violations).filter(
          (v) => !deletedIds.has(v.id)
        );
        const cloudReady = isFirebaseSignedIn && hasHydratedViolations;
        const cloudIds = new Set(cloudViolations.map((c) => c.id));
        const cloudOutbox = sanitizeViolations(outbox.upsertViolations).filter(
          (v) => !deletedIds.has(v.id)
        );

        if (cloudReady) {
          // Do NOT resurrect items already deleted from Cloud Firestore; only upload genuine new student-device logs
          const unsyncedServer = cleanedServer.filter((v) => !cloudIds.has(v.id));
          setViolations(mergeViolationsWithServer([...cloudViolations, ...cloudOutbox], unsyncedServer));
          if (unsyncedServer.length > 0) {
            void syncViolationsBatchToCloud(unsyncedServer);
          }
        } else {
          setViolations((prev) => mergeViolationsWithServer(prev, cleanedServer));
        }
      }
    } catch {
      // Ignore transient offline error
    }
  }, [
    authSession?.role,
    isFirebaseSignedIn,
    hasHydratedViolations,
    cloudViolations,
    syncViolationsBatchToCloud,
  ]);

  const handleDeleteViolation = React.useCallback(
    async (id: string) => {
      const matchingIds = new Set<string>([id]);
      setViolations((prev) => {
        const target = prev.find((v) => v.id === id);
        const targetFp = target ? getViolationFingerprint(target) : null;
        return prev.filter((v) => {
          const same = v.id === id || (targetFp && getViolationFingerprint(v) === targetFp);
          if (same) matchingIds.add(v.id);
          return !same;
        });
      });

      const idsToRemove = Array.from(matchingIds);
      idsToRemove.forEach((rmId) => recentlyRemovedViolationIdsRef.current.add(rmId));

      if (isFirebaseSignedIn) {
        for (const rmId of idsToRemove) {
          void deleteViolationFromCloud(rmId).then((res) => {
            if (!res.success) enqueueViolationDelete(rmId);
          });
        }
      } else {
        idsToRemove.forEach((rmId) => enqueueViolationDelete(rmId));
      }

      try {
        const res = await fetch(`/api/violations/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
        });
        if (res.ok) {
          const data = await parseResponseJsonSafe(res);
          if (data?.success && Array.isArray(data.violations)) {
            const outbox = readTempSyncOutbox();
            const delSet = new Set([
              ...outbox.deleteViolationIds,
              ...Array.from(recentlyRemovedViolationIdsRef.current),
            ]);
            const cleanedServer = sanitizeViolations(data.violations).filter(
              (v) => !delSet.has(v.id) && !matchingIds.has(v.id)
            );
            setViolations((prev) => mergeViolationsWithServer(prev, cleanedServer));
          }
        }
      } catch {
        // Ignore offline error
      }
    },
    [isFirebaseSignedIn, deleteViolationFromCloud]
  );

  const handleClearViolations = React.useCallback(async () => {
    const existingIds = Array.from(
      new Set([...violations.map((v) => v.id), ...cloudViolations.map((v) => v.id)])
    );
    existingIds.forEach((vid) => recentlyRemovedViolationIdsRef.current.add(vid));
    setViolations([]);
    if (isFirebaseSignedIn) {
      const clearRes = await clearViolationsInCloud(existingIds);
      if (!clearRes.success) {
        existingIds.forEach((vid) => enqueueViolationDelete(vid));
      }
    } else {
      existingIds.forEach((vid) => enqueueViolationDelete(vid));
    }
    try {
      await fetch('/api/violations/clear', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      });
    } catch {
      // Ignore offline error
    }
  }, [violations, cloudViolations, isFirebaseSignedIn, clearViolationsInCloud]);

  useEffect(() => {
    if (authSession?.role !== 'teacher' || sessionVerificationStatus !== 'TERVALIDASI' || mode !== 'teacher') return;
    syncViolationsFromServer();
    if (activeTab !== 'pelanggaran' && activeTab !== 'dashboard') return;
    const timer = setInterval(() => {
      syncViolationsFromServer();
    }, 6000);
    return () => clearInterval(timer);
  }, [authSession?.role, sessionVerificationStatus, mode, activeTab, syncViolationsFromServer]);

  useEffect(() => {
    if (isSchoolAdmin && !isPrimaryAdmin && PRIMARY_ADMIN_ONLY_TABS.has(activeTab)) {
      setActiveTab('dashboard');
      return;
    }
    if (activeTeacherRole === 'Admin Sekolah') return;
    if (ADMIN_ONLY_TABS.has(activeTab)) {
      setActiveTab('dashboard');
      return;
    }
    if (activeTeacherRole === 'Pengawas' && !PENGAWAS_ALLOWED_TABS.has(activeTab)) {
      setActiveTab('dashboard');
      return;
    }
    if (activeTeacherRole === 'Guru Mapel' && !GURU_MAPEL_ALLOWED_TABS.has(activeTab)) {
      setActiveTab('dashboard');
    }
  }, [activeTeacherRole, isSchoolAdmin, isPrimaryAdmin, activeTab]);

  // Cloud Firestore real-time hydration & bidirectional sync for students, questionBanks, exams, examResults, manualForms, violations, teacherAccounts, and schoolPreferences
  useEffect(() => {
    if (!isFirebaseSignedIn || !hasHydratedStudents) return;
    if (cloudStudents.length > 0) hadCloudStudentsRef.current = true;
    const outbox = readTempSyncOutbox();
    const deleteSet = new Set(outbox.deleteStudentIds);
    const map = new Map<string, ExamParticipantRecord>();
    for (const s of cloudStudents) {
      if (!deleteSet.has(s.id)) map.set(s.id, s);
    }
    for (const s of sanitizeParticipants(outbox.upsertStudents)) {
      if (!deleteSet.has(s.id)) map.set(s.id, s);
    }
    const merged = Array.from(map.values());
    if (merged.length > 0 || cloudStudents.length === 0) {
      setExamParticipants(merged);
    }
    if (
      authSession?.role === 'teacher' &&
      (activeTeacherRole === 'Admin Sekolah' || activeTeacherRole === 'Guru Mapel') &&
      (cloudStudents.length > 0 || hadCloudStudentsRef.current)
    ) {
      fetch('/api/participants/sync', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          participants: merged,
          replaceExisting: !isFlushingCloudRef.current && isTempOutboxEmpty(outbox),
        }),
      }).catch(() => {
        // Ignore offline error
      });
    }
  }, [isFirebaseSignedIn, hasHydratedStudents, cloudStudents, authSession?.role, activeTeacherRole]);

  useEffect(() => {
    if (!isFirebaseSignedIn || !hasHydratedQuestionBanks) return;
    const outbox = readTempSyncOutbox();
    const deleteSet = new Set(outbox.deletePackageIds);
    const map = new Map<string, QuestionPackage>();
    for (const p of cloudQuestionBanks) {
      if (!deleteSet.has(p.id)) map.set(p.id, p);
    }
    for (const p of sanitizePackages(outbox.upsertPackages)) {
      if (!deleteSet.has(p.id)) map.set(p.id, p);
    }
    setPackages(Array.from(map.values()));
  }, [isFirebaseSignedIn, hasHydratedQuestionBanks, cloudQuestionBanks]);

  // Real-time hydration for Anonymous / public sessions from shared `questions` and active `exams`
  useEffect(() => {
    if (isFirebaseSignedIn || !hasHydratedLiveQuestions || liveQuestions.length === 0) return;
    const grouped = new Map<string, QuestionPackage>();
    for (const lq of liveQuestions) {
      const groupKey = lq.examId
        ? `live_${lq.examId}`
        : `live_${(lq.subject || 'Umum').replace(/[^a-zA-Z0-9_-]/g, '_')}_${(lq.grade || 'SMP').replace(/[^a-zA-Z0-9_-]/g, '_')}`;
      const existing = grouped.get(groupKey);
      const qItem = {
        id: lq.questionId,
        number: lq.number,
        type: lq.type,
        stimulus: lq.stimulus || '',
        question: lq.question,
        options: lq.options || [],
        ...(lq.categoryLabels ? { categoryLabels: lq.categoryLabels } : {}),
        ...(lq.statements ? { statements: lq.statements } : {}),
        correctAnswer: lq.correctAnswer,
        explanation: lq.explanation || '',
        cognitiveLevel: lq.cognitiveLevel || 'C2',
        points: lq.points || 10,
      };
      if (existing) {
        existing.questions.push(qItem);
      } else {
        grouped.set(groupKey, {
          id: groupKey,
          title: lq.examId ? `Ujian Live (${lq.examId})` : `Soal Bersama · ${lq.subject}`,
          subject: lq.subject || 'Umum',
          grade: lq.grade || 'SMP',
          topic: 'Cloud Firestore Live',
          createdAt: new Date(lq.createdAtMs || Date.now()).toISOString(),
          questions: [qItem],
          ...(lq.examId ? { batchCode: lq.examId } : {}),
        });
      }
    }
    const cloudLivePkgs = Array.from(grouped.values()).map((p) => ({
      ...p,
      questions: [...p.questions].sort((a, b) => a.number - b.number),
    }));
    setPackages((prev) => {
      const nonLiveLocal = prev.filter((p) => !p.id.startsWith('live_'));
      return [...cloudLivePkgs, ...nonLiveLocal];
    });
  }, [isFirebaseSignedIn, hasHydratedLiveQuestions, liveQuestions]);

  useEffect(() => {
    if (isFirebaseSignedIn || liveExams.length === 0) return;
    const outbox = readTempSyncOutbox();
    const deleteSet = new Set(outbox.deleteTokens.map((t) => String(t).toUpperCase()));
    setManagedTokens((prev) => {
      const map = new Map<string, ManagedTokenEntry>();
      for (const localTok of prev) {
        const code = localTok.token.toUpperCase();
        if (!deleteSet.has(code)) map.set(code, localTok);
      }
      for (const e of liveExams) {
        const code = e.token.toUpperCase();
        if (!deleteSet.has(code)) map.set(code, e);
      }
      return Array.from(map.values());
    });
  }, [isFirebaseSignedIn, liveExams]);

  useEffect(() => {
    if (!isFirebaseSignedIn || !hasHydratedExams) return;
    const outbox = readTempSyncOutbox();
    const deleteSet = new Set(outbox.deleteTokens.map((t) => String(t).toUpperCase()));
    const map = new Map<string, ManagedTokenEntry>();
    for (const e of cloudExams) {
      const code = e.token.toUpperCase();
      if (!deleteSet.has(code)) map.set(code, e);
    }
    for (const e of sanitizeManagedTokens(outbox.upsertTokens)) {
      const code = e.token.toUpperCase();
      if (!deleteSet.has(code)) map.set(code, e);
    }
    const mergedTokens = Array.from(map.values());
    setManagedTokens(mergedTokens);

    setExamConfig((prev) => {
      if (!prev.token) return prev;
      const matched = mergedTokens.find((t) => t.token.toUpperCase() === prev.token.toUpperCase());
      if (!matched) return prev;
      return {
        ...prev,
        title: matched.quizTitle || prev.title,
        subject: matched.subject || prev.subject,
        grade: matched.grade || prev.grade,
        totalQuestions: matched.totalQuestions ?? prev.totalQuestions,
        durationMinutes: matched.durationMinutes ?? prev.durationMinutes,
        maxViolations: matched.maxViolations ?? prev.maxViolations,
        waitingRoomEnabled: Boolean(matched.waitingRoomEnabled),
        isExamStarted: matched.isExamStarted !== false,
        isActive: matched.isActive !== false,
        finalScorePolicy: matched.finalScorePolicy || prev.finalScorePolicy || 'highest',
        googleFormUrl: matched.googleFormUrl ?? prev.googleFormUrl,
        googleFormEditUrl: matched.googleFormEditUrl ?? prev.googleFormEditUrl,
        driveFolderUrl: matched.driveFolderUrl || prev.driveFolderUrl,
        expiryDateTime: matched.expiryDateTime || undefined,
      };
    });
  }, [isFirebaseSignedIn, hasHydratedExams, cloudExams]);

  useEffect(() => {
    const outbox = readTempSyncOutbox();
    const shouldIncludeLegacyFallback = !isFirebaseSignedIn || !hasHydratedExamResults;
    const localBase = shouldIncludeLegacyFallback
      ? [...sanitizeScores(initialLegacySnapshot.scores), ...sanitizeScores(outbox.upsertScores)]
      : sanitizeScores(outbox.upsertScores);
    const merged = mergeUnifiedExamResults({
      cloudExamResults: isFirebaseSignedIn ? cloudExamResults : [],
      liveResults,
      serverResults: serverLedgerScores,
      localScores: localBase,
      deletedIds: outbox.deleteScoreIds,
    });
    if (
      hasHydratedExamResults ||
      liveResults.length > 0 ||
      serverLedgerScores.length > 0 ||
      merged.length > 0
    ) {
      setScores(merged);
    }
  }, [
    isFirebaseSignedIn,
    hasHydratedExamResults,
    cloudExamResults,
    liveResults,
    serverLedgerScores,
    initialLegacySnapshot.scores,
  ]);

  useEffect(() => {
    if (!isFirebaseSignedIn || !hasHydratedManualForms) return;
    const outbox = readTempSyncOutbox();
    const deleteSet = new Set(outbox.deleteManualFormIds);
    const map = new Map<string, ManualGoogleFormEntry>();
    for (const mf of sanitizeManualForms(cloudManualForms)) {
      if (!deleteSet.has(mf.id)) map.set(mf.id, mf);
    }
    for (const mf of sanitizeManualForms(outbox.upsertManualForms)) {
      if (!deleteSet.has(mf.id)) map.set(mf.id, mf);
    }
    setManualForms(Array.from(map.values()));
  }, [isFirebaseSignedIn, hasHydratedManualForms, cloudManualForms]);

  useEffect(() => {
    if (!isFirebaseSignedIn || !hasHydratedViolations) return;
    const outbox = readTempSyncOutbox();
    const deleteSet = new Set(outbox.deleteViolationIds);
    const currentCloudIds = new Set(cloudViolations.map((v) => v.id));

    // Track cloud-side deletions from another device so local Express /api/violations won't resurrect them
    for (const prevCloudId of knownCloudViolationIdsRef.current) {
      if (!currentCloudIds.has(prevCloudId)) {
        recentlyRemovedViolationIdsRef.current.add(prevCloudId);
        if (authSession?.role === 'teacher') {
          fetch(`/api/violations/${encodeURIComponent(prevCloudId)}`, {
            method: 'DELETE',
            credentials: 'include',
          }).catch(() => {});
        }
      }
    }
    knownCloudViolationIdsRef.current = currentCloudIds;

    const filteredCloud = sanitizeViolations(cloudViolations).filter(
      (v) => !deleteSet.has(v.id)
    );
    const filteredOutbox = sanitizeViolations(outbox.upsertViolations).filter(
      (v) => !deleteSet.has(v.id)
    );
    setViolations(mergeViolationsWithServer([], [...filteredCloud, ...filteredOutbox]));
  }, [isFirebaseSignedIn, hasHydratedViolations, cloudViolations, authSession?.role]);

  useEffect(() => {
    if (!isFirebaseSignedIn || !hasHydratedTeacherAccounts) {
      return;
    }
    if (cloudTeacherAccounts.length === 0) return;
    setRegisteredTeachers((prev) =>
      mergeTeachersServerAndCloud({
        serverTeachers: sanitizeTeachers(prev),
        cloudTeachers: sanitizeTeachers(cloudTeacherAccounts),
        pendingLocalByEmail: pendingTeacherUpdatesRef.current,
        isPrimaryAdmin,
      })
    );
  }, [isFirebaseSignedIn, hasHydratedTeacherAccounts, cloudTeacherAccounts, isPrimaryAdmin]);

  useEffect(() => {
    if (!isFirebaseSignedIn || !hasHydratedSchoolPreferences || !cloudSchoolPreferences) return;
    if (Array.isArray(cloudSchoolPreferences.dismissedLiveTokens)) {
      setDismissedLiveTokens(
        cloudSchoolPreferences.dismissedLiveTokens
          .map((t) => String(t || '').trim().toUpperCase())
          .filter(Boolean)
      );
    }
  }, [isFirebaseSignedIn, hasHydratedSchoolPreferences, cloudSchoolPreferences]);

  const handleHydrateServerFromCloud = React.useCallback(async (): Promise<{
    success: boolean;
    message: string;
    counts?: Record<string, number>;
  }> => {
    if (!isSchoolAdmin || !isFirebaseSignedIn) {
      return {
        success: false,
        message: 'Masuk sebagai Admin Firebase terautentikasi untuk memulihkan cache server.',
      };
    }
    try {
      const res = await fetch('/api/admin/storage/hydrate-from-cloud', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          participants: cloudStudents,
          rooms: cloudExams,
          examResults: cloudExamResults,
          teachers: cloudTeacherAccounts,
          gasSettings: cloudWebAppSettings || undefined,
          allowlist: {
            allowlistEnabled: cloudSystemSettings?.allowlistEnabled ?? true,
            accounts: allowedAccounts,
          },
        }),
      });
      const data = await parseResponseJsonSafe(res);
      if (!res.ok || !data?.success) {
        return {
          success: false,
          message: data?.message || 'Gagal memulihkan cache server dari Firestore.',
        };
      }
      const s = data.stats || {};
      return {
        success: true,
        counts: data.counts,
        message: `Cache server dipulihkan non-destruktif dari Firestore (+${Number(s.participantsAdded) || 0} peserta, +${Number(s.roomsAdded) || 0} ruang, +${Number(s.examResultsAdded) || 0} nilai, +${Number(s.teachersAdded) || 0} guru, +${Number(s.allowlistAccountsAdded) || 0} allowlist).`,
      };
    } catch {
      return {
        success: false,
        message: 'Gagal menghubungi server untuk memulihkan cache dari Cloud Firestore.',
      };
    }
  }, [
    isSchoolAdmin,
    isFirebaseSignedIn,
    cloudStudents,
    cloudExams,
    cloudExamResults,
    cloudTeacherAccounts,
    cloudWebAppSettings,
    cloudSystemSettings?.allowlistEnabled,
    allowedAccounts,
  ]);

  // Non-destructive startup recovery: hydrate missing server state from Cloud Firestore after container restart
  useEffect(() => {
    if (
      hasAutoHydratedServerRef.current ||
      !isSchoolAdmin ||
      !isFirebaseSignedIn ||
      authSession?.role !== 'teacher' ||
      sessionVerificationStatus !== 'TERVALIDASI' ||
      !hasHydratedStudents ||
      !hasHydratedExams ||
      !hasHydratedExamResults ||
      !hasHydratedTeacherAccounts ||
      !hasHydratedWebAppSettings
    ) {
      return;
    }
    hasAutoHydratedServerRef.current = true;
    void handleHydrateServerFromCloud();
  }, [
    isSchoolAdmin,
    isFirebaseSignedIn,
    authSession?.role,
    sessionVerificationStatus,
    hasHydratedStudents,
    hasHydratedExams,
    hasHydratedExamResults,
    hasHydratedTeacherAccounts,
    hasHydratedWebAppSettings,
    handleHydrateServerFromCloud,
  ]);

  // Trigger automatic outbox retry on browser reconnect and periodically when items remain pending
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const triggerFlush = () => setOutboxRetryTick((t) => t + 1);
    window.addEventListener('online', triggerFlush);
    const timer = setInterval(() => {
      if (isFirebaseSignedIn && !isTempOutboxEmpty(readTempSyncOutbox())) {
        triggerFlush();
      }
    }, 15000);
    return () => {
      window.removeEventListener('online', triggerFlush);
      clearInterval(timer);
    };
  }, [isFirebaseSignedIn]);

  // Flush temporary outbox + any pre-existing legacy localStorage snapshot into Cloud Firestore once authenticated & hydrated
  // Legacy localStorage keys are ONLY purged after verified Cloud Firestore write confirmation.
  useEffect(() => {
    if (!isFirebaseSignedIn || !isCloudHydrated || isFlushingCloudRef.current) return;
    const outbox = readTempSyncOutbox();
    const legacy = cachedLegacyLocalSnapshot;
    const hasLegacy = hasLegacyLocalData(legacy);
    if (isTempOutboxEmpty(outbox) && !hasLegacy) return;

    let active = true;
    isFlushingCloudRef.current = true;

    (async () => {
      try {
        const nextBox = readTempSyncOutbox();

        if (nextBox.upsertPackages.length > 0) {
          const res = await syncQuestionBanksBatchToCloud(sanitizePackages(nextBox.upsertPackages));
          if (res.success) nextBox.upsertPackages = [];
        }
        if (nextBox.deletePackageIds.length > 0) {
          const remainingDeletes: string[] = [];
          for (const id of nextBox.deletePackageIds) {
            const res = await deleteQuestionBankFromCloud(id);
            if (!res.success) remainingDeletes.push(id);
          }
          nextBox.deletePackageIds = remainingDeletes;
        }

        if (nextBox.upsertStudents.length > 0) {
          const res = await syncStudentsBatchToCloud(sanitizeParticipants(nextBox.upsertStudents));
          if (res.success) nextBox.upsertStudents = [];
        }
        if (nextBox.deleteStudentIds.length > 0) {
          const remainingDeletes: string[] = [];
          for (const id of nextBox.deleteStudentIds) {
            const res = await deleteStudentFromCloud(id);
            if (!res.success) remainingDeletes.push(id);
          }
          nextBox.deleteStudentIds = remainingDeletes;
        }

        if (nextBox.upsertTokens.length > 0) {
          const res = await syncExamsBatchToCloud(sanitizeManagedTokens(nextBox.upsertTokens));
          if (res.success) nextBox.upsertTokens = [];
        }
        if (nextBox.deleteTokens.length > 0) {
          const remainingDeletes: string[] = [];
          for (const tok of nextBox.deleteTokens) {
            const res = await deleteExamFromCloud(tok);
            if (!res.success) remainingDeletes.push(tok);
          }
          nextBox.deleteTokens = remainingDeletes;
        }

        if (nextBox.upsertScores.length > 0 && isFirebasePrimaryAdmin) {
          const res = await syncExamResultsBatchToCloud(
            sanitizeScores(nextBox.upsertScores),
            examConfig
          );
          if (res.success) nextBox.upsertScores = [];
        }
        if (nextBox.deleteScoreIds.length > 0) {
          const remainingDeletes: string[] = [];
          for (const id of nextBox.deleteScoreIds) {
            const res = await deleteExamResultFromCloud(id);
            if (!res.success) remainingDeletes.push(id);
          }
          nextBox.deleteScoreIds = remainingDeletes;
        }

        if (nextBox.upsertManualForms.length > 0) {
          const res = await syncManualFormsBatchToCloud(
            sanitizeManualForms(nextBox.upsertManualForms)
          );
          if (res.success) nextBox.upsertManualForms = [];
        }
        if (nextBox.deleteManualFormIds.length > 0) {
          const remainingDeletes: string[] = [];
          for (const id of nextBox.deleteManualFormIds) {
            const res = await deleteManualFormFromCloud(id);
            if (!res.success) remainingDeletes.push(id);
          }
          nextBox.deleteManualFormIds = remainingDeletes;
        }

        if (nextBox.upsertViolations.length > 0) {
          const res = await syncViolationsBatchToCloud(
            sanitizeViolations(nextBox.upsertViolations)
          );
          if (res.success) nextBox.upsertViolations = [];
        }
        if (nextBox.deleteViolationIds.length > 0) {
          const remainingDeletes: string[] = [];
          for (const id of nextBox.deleteViolationIds) {
            const res = await deleteViolationFromCloud(id);
            if (!res.success) remainingDeletes.push(id);
          }
          nextBox.deleteViolationIds = remainingDeletes;
        }

        if (nextBox.pendingWebAppSettings && isFirebasePrimaryAdmin) {
          const res = await syncWebAppSettingsToCloud(nextBox.pendingWebAppSettings);
          if (res.success) nextBox.pendingWebAppSettings = null;
        }

        const rekapUpsertEntries = Object.entries(nextBox.upsertRekapMeta || {});
        if (rekapUpsertEntries.length > 0) {
          const remainingRekap: typeof nextBox.upsertRekapMeta = {};
          for (const [k, metaVal] of rekapUpsertEntries) {
            const res = await upsertRekapMetaToCloud(k, metaVal);
            if (!res.success) remainingRekap[k] = metaVal;
          }
          nextBox.upsertRekapMeta = remainingRekap;
        }
        if (nextBox.deleteRekapMetaKeys.length > 0) {
          const remainingRekapDeletes: string[] = [];
          for (const k of nextBox.deleteRekapMetaKeys) {
            const res = await deleteRekapMetaFromCloud(k);
            if (!res.success) remainingRekapDeletes.push(k);
          }
          nextBox.deleteRekapMetaKeys = remainingRekapDeletes;
        }

        if (nextBox.pendingSchoolPreferences && Object.keys(nextBox.pendingSchoolPreferences).length > 0) {
          const res = await syncSchoolPreferencesToCloud(nextBox.pendingSchoolPreferences);
          if (res.success) nextBox.pendingSchoolPreferences = null;
        }

        writeTempSyncOutbox(nextBox);

        // Migrate legacy localStorage records ONLY when authenticated, verified in Cloud Firestore, and zero data loss guaranteed
        if (
          legacy &&
          hasLegacy &&
          (activeTeacherRole === 'Admin Sekolah' || activeTeacherRole === 'Guru Mapel')
        ) {
          const verifiedKeysToPurge: LegacyPermanentStorageKey[] = [];

          const existingPkgIds = new Set(cloudQuestionBanks.map((p) => p.id));
          const missingPkgs = sanitizePackages(legacy.packages).filter((p) => !existingPkgIds.has(p.id));
          const pkgOk =
            missingPkgs.length === 0 || (await syncQuestionBanksBatchToCloud(missingPkgs)).success;
          if (pkgOk) verifiedKeysToPurge.push('soalpintar_packages_v1');

          const existingStuIds = new Set(cloudStudents.map((s) => s.id));
          const missingStus = sanitizeParticipants(legacy.participants).filter(
            (s) => !existingStuIds.has(s.id)
          );
          const stuOk =
            missingStus.length === 0 || (await syncStudentsBatchToCloud(missingStus)).success;
          if (stuOk) verifiedKeysToPurge.push('soalpintar_exam_participants_v1');

          const existingToks = new Set(cloudExams.map((e) => e.token.toUpperCase()));
          const missingToks = sanitizeManagedTokens(legacy.tokens).filter(
            (t) => !existingToks.has(t.token.toUpperCase())
          );
          const tokOk =
            missingToks.length === 0 || (await syncExamsBatchToCloud(missingToks)).success;
          if (tokOk) verifiedKeysToPurge.push('soalpintar_created_tokens_v2');

          const existingResIds = new Set(cloudExamResults.map((r) => r.id));
          const missingRes = sanitizeScores(legacy.scores).filter((r) => !existingResIds.has(r.id));
          const resOk =
            !isFirebasePrimaryAdmin ||
            missingRes.length === 0 ||
            (await syncExamResultsBatchToCloud(missingRes, examConfig)).success;
          if (resOk && isFirebasePrimaryAdmin) verifiedKeysToPurge.push('soalpintar_scores_v1');

          const existingFormIds = new Set(cloudManualForms.map((m) => m.id));
          const missingForms = sanitizeManualForms(legacy.manualForms).filter(
            (m) => !existingFormIds.has(m.id)
          );
          const formsOk =
            missingForms.length === 0 || (await syncManualFormsBatchToCloud(missingForms)).success;
          if (formsOk) verifiedKeysToPurge.push('soalpintar_manual_google_forms');

          const existingViolIds = new Set(cloudViolations.map((v) => v.id));
          const missingViols = sanitizeViolations(legacy.violations).filter(
            (v) => !existingViolIds.has(v.id)
          );
          const violsOk =
            missingViols.length === 0 || (await syncViolationsBatchToCloud(missingViols)).success;
          if (violsOk) verifiedKeysToPurge.push('soalpintar_violations_v1');

          let teachersOk = true;
          if (isFirebasePrimaryAdmin) {
            const existingTeacherEmails = new Set(
              cloudTeacherAccounts.map((t) => t.email.toLowerCase())
            );
            const missingTeachers = sanitizeTeachers(legacy.teachers).filter(
              (t) => !existingTeacherEmails.has(t.email.toLowerCase())
            );
            if (missingTeachers.length > 0) {
              teachersOk = (await syncTeacherAccountsBatchToCloud(missingTeachers)).success;
            }
            if (teachersOk) verifiedKeysToPurge.push('soalpintar_registered_teachers');
          }

          // Verify server reachability/persistence before deleting ANY legacy localStorage key
          const cloudReachable = await verifyCloudPersistence();
          if (cloudReachable && verifiedKeysToPurge.length > 0) {
            if (
              isFirebasePrimaryAdmin &&
              pkgOk &&
              stuOk &&
              tokOk &&
              resOk &&
              formsOk &&
              violsOk &&
              teachersOk
            ) {
              const migRes = await migrateLegacyDataToCloud({
                participants: [],
                packages: [],
                tokens: [],
                scores: [],
                fallbackExamConfig: examConfig,
              });
              if (migRes.success && migRes.verified) {
                purgeLegacyPermanentLocalStorage(verifiedKeysToPurge);
                cachedLegacyLocalSnapshot = {
                  packages: [],
                  scores: [],
                  participants: [],
                  tokens: [],
                  manualForms: [],
                  violations: [],
                  teachers: [],
                };
              }
            } else {
              purgeLegacyPermanentLocalStorage(verifiedKeysToPurge);
              if (pkgOk) legacy.packages = [];
              if (stuOk) legacy.participants = [];
              if (tokOk) legacy.tokens = [];
              if (resOk) legacy.scores = [];
              if (formsOk) legacy.manualForms = [];
              if (violsOk) legacy.violations = [];
              if (teachersOk && isFirebasePrimaryAdmin) legacy.teachers = [];
            }
          }
        }
      } finally {
        if (active) isFlushingCloudRef.current = false;
        else isFlushingCloudRef.current = false;
      }
    })();

    return () => {
      active = false;
    };
  }, [
    isFirebaseSignedIn,
    isFirebasePrimaryAdmin,
    isCloudHydrated,
    outboxRetryTick,
    activeTeacherRole,
    cloudQuestionBanks,
    cloudStudents,
    cloudExams,
    cloudExamResults,
    cloudManualForms,
    cloudViolations,
    cloudTeacherAccounts,
    syncQuestionBanksBatchToCloud,
    deleteQuestionBankFromCloud,
    syncStudentsBatchToCloud,
    deleteStudentFromCloud,
    syncExamsBatchToCloud,
    deleteExamFromCloud,
    syncExamResultsBatchToCloud,
    deleteExamResultFromCloud,
    syncManualFormsBatchToCloud,
    deleteManualFormFromCloud,
    syncViolationsBatchToCloud,
    deleteViolationFromCloud,
    syncWebAppSettingsToCloud,
    upsertRekapMetaToCloud,
    deleteRekapMetaFromCloud,
    syncSchoolPreferencesToCloud,
    syncTeacherAccountsBatchToCloud,
    migrateLegacyDataToCloud,
    verifyCloudPersistence,
    examConfig,
  ]);

  // Pull live server-graded ledger & buffered student exam scores across all staff portals
  const pullBufferedStudentResultsToCloud = React.useCallback(async () => {
    if (authSession?.role !== 'teacher') {
      return;
    }
    try {
      const res = await fetch('/api/exam-results', {
        method: 'GET',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      });
      if (!res.ok) return;
      const data = await parseResponseJsonSafe(res);
      const ledgerList = Array.isArray(data?.ledgerResults)
        ? sanitizeScores(data.ledgerResults)
        : Array.isArray(data?.results)
          ? sanitizeScores(data.results)
          : [];
      setServerLedgerScores(ledgerList);

      const pending = Array.isArray(data?.results) ? sanitizeScores(data.results) : [];
      const nonServerPending = pending.filter((p) => p.gradedOnServer !== true);
      if (nonServerPending.length === 0 || !isFirebaseSignedIn || !isFirebasePrimaryAdmin) return;

      const cloudRes = await syncExamResultsBatchToCloud(nonServerPending, examConfig);
      if (cloudRes.success) {
        await fetch('/api/exam-results/ack', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: nonServerPending.map((p) => p.id) }),
        });
      }
    } catch {
      // Ignore offline error; buffer retains unacknowledged scores on server
    }
  }, [
    isFirebaseSignedIn,
    isFirebasePrimaryAdmin,
    authSession?.role,
    syncExamResultsBatchToCloud,
    examConfig,
  ]);

  useEffect(() => {
    if (authSession?.role !== 'teacher' || mode !== 'teacher') {
      return;
    }
    void pullBufferedStudentResultsToCloud();
    if (
      activeTab !== 'dashboard' &&
      activeTab !== 'nilai_siswa' &&
      activeTab !== 'rekap' &&
      activeTab !== 'monitoring' &&
      activeTab !== 'pelanggaran'
    ) {
      return;
    }
    const timer = setInterval(() => {
      void pullBufferedStudentResultsToCloud();
    }, 12000);
    return () => clearInterval(timer);
  }, [
    authSession?.role,
    mode,
    activeTab,
    pullBufferedStudentResultsToCloud,
  ]);

  const handleUpdateManagedTokens: React.Dispatch<React.SetStateAction<ManagedTokenEntry[]>> = (
    updater
  ) => {
    const prevList = managedTokensRef.current;
    const rawNext = typeof updater === 'function' ? updater(prevList) : updater;
    const nextList = sanitizeManagedTokens(rawNext);
    managedTokensRef.current = nextList;
    setManagedTokens(nextList);

    const prevMap = new Map(prevList.map((t) => [t.token.toUpperCase(), t]));
    const nextMap = new Map(nextList.map((t) => [t.token.toUpperCase(), t]));

    for (const [tok] of prevMap) {
      if (!nextMap.has(tok)) {
        if (isFirebaseSignedIn) {
          void deleteExamFromCloud(tok).then((res) => {
            if (!res.success) enqueueTokenDelete(tok);
          });
        } else {
          enqueueTokenDelete(tok);
        }
      }
    }

    for (const [tok, entry] of nextMap) {
      const oldEntry = prevMap.get(tok);
      if (!oldEntry || JSON.stringify(oldEntry) !== JSON.stringify(entry)) {
        if (isFirebaseSignedIn) {
          void syncExamToCloud(entry).then((res) => {
            if (!res.success) enqueueTokenUpsert(entry);
          });
        } else {
          enqueueTokenUpsert(entry);
        }
      }
    }
  };

  const handleSyncTokenEntry = (tokenCode: string, updates: Partial<ManagedTokenEntry>) => {
    const clean = String(tokenCode || '').trim().toUpperCase();
    if (!clean) return;
    handleUpdateManagedTokens((prev) =>
      prev.map((t) => (t.token.toUpperCase() === clean ? { ...t, ...updates } : t))
    );
  };

  const handleAddPackage = (pkg: QuestionPackage) => {
    if (activeTeacherRole === 'Pengawas') return;
    const cleaned = sanitizePackages([pkg])[0] || pkg;
    setPackages((prev) => [cleaned, ...prev.filter((p) => p.id !== cleaned.id)]);
    if (isFirebaseSignedIn) {
      void syncQuestionBankToCloud(cleaned).then((res) => {
        if (!res.success) enqueuePackageUpsert(cleaned);
      });
    } else {
      enqueuePackageUpsert(cleaned);
    }
    if (authSession?.role === 'teacher' || isFirebasePrimaryAdmin) {
      void syncPackageToLiveQuestions(cleaned, cleaned.batchCode || examConfig.token);
    }
  };

  const handleUpdatePackage = (updatedPkg: QuestionPackage) => {
    if (activeTeacherRole === 'Pengawas') return;
    const cleaned = sanitizePackages([updatedPkg])[0] || updatedPkg;
    setPackages((prev) => prev.map((p) => (p.id === cleaned.id ? cleaned : p)));
    if (isFirebaseSignedIn) {
      void syncQuestionBankToCloud(cleaned).then((res) => {
        if (!res.success) enqueuePackageUpsert(cleaned);
      });
    } else {
      enqueuePackageUpsert(cleaned);
    }
    if (authSession?.role === 'teacher' || isFirebasePrimaryAdmin) {
      void syncPackageToLiveQuestions(cleaned, cleaned.batchCode || examConfig.token);
    }
  };

  const handleDeletePackage = (id: string) => {
    if (activeTeacherRole === 'Pengawas') return;
    setPackages((prev) => prev.filter((p) => p.id !== id));
    if (isFirebaseSignedIn) {
      void deleteQuestionBankFromCloud(id).then((res) => {
        if (!res.success) enqueuePackageDelete(id);
      });
    } else {
      enqueuePackageDelete(id);
    }
  };

  const handleDistributePackage = (pkg: QuestionPackage) => {
    const nextConfig: ExamTokenConfig = {
      ...examConfig,
      title: pkg.title,
      subject: pkg.subject,
      grade: pkg.grade,
      totalQuestions: pkg.questions.length,
      googleFormUrl: pkg.googleFormUrl || '',
      googleFormEditUrl: pkg.googleFormEditUrl || '',
      driveFolderUrl: pkg.driveFolderUrl || 'https://drive.google.com',
    };
    setExamConfig(nextConfig);
    setActiveTab('token');
  };

  const handleLogout = async () => {
    const wasTeacher = authSession?.role === 'teacher';
    const wasStudent = authSession?.role === 'student';
    if (wasTeacher) {
      try {
        await fetch('/api/teachers/logout', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
        });
      } catch {
        // Ignore transient logout network error
      }
      if (isFirebaseSignedIn) {
        try {
          await signOutFirebase();
        } catch {
          // Ignore Firebase sign-out error
        }
      }
    } else if (wasStudent) {
      try {
        const studentHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
        const stTok = getStudentExamSessionToken();
        if (stTok) {
          studentHeaders['X-Student-Session'] = stTok;
        }
        await fetch('/api/student-logout', {
          method: 'POST',
          credentials: 'include',
          headers: studentHeaders,
        });
      } catch {
        // Ignore transient logout network error
      }
    }
    setTeacherSessionToken(null);
    setStudentExamSessionToken(null);
    setAuthSession(null);
    setSessionVerificationStatus('TIDAK VALID');
    setIsVerifyingSession(false);
    setSessionNotice(null);
    setShowProjectorModal(false);
    setIsMobileMenuOpen(false);
    try {
      localStorage.removeItem(AUTH_SESSION_STORAGE_KEY);
    } catch {
      // Ignore storage error
    }
    if (window.location.search) {
      window.history.replaceState({}, '', window.location.pathname);
    }
    setMode('teacher');
    setActiveTab('dashboard');
  };

  const handleLoginSuccess = (session: AuthSession) => {
    clearFirebaseAuthError();
    setSessionVerificationStatus('TERVALIDASI');
    setIsVerifyingSession(false);
    setSessionNotice(null);
    setAuthSession(session);
    try {
      const storagePayload =
        session.role === 'student'
          ? { role: 'student', loggedInAt: session.loggedInAt }
          : session;
      localStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify(storagePayload));
    } catch {
      // Ignore storage error
    }
    if (session.role === 'student') {
      setMode('student');
    } else {
      setMode('teacher');
      setActiveTab('dashboard');
    }
  };

  if (!authSession) {
    return (
      <LoginView
        defaultRole={urlParams.get('mode') === 'student' ? 'student' : 'teacher'}
        defaultToken={initialTokenParam}
        activeExamToken={examConfig.token}
        availableTokens={managedTokens}
        initialNotice={sessionNotice}
        onLoginSuccess={handleLoginSuccess}
      />
    );
  }

  if (sessionVerificationStatus === 'SERVER TIDAK TERSEDIA') {
    return (
      <div className="min-h-screen bg-[#020617] text-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-[#0b1324] border border-amber-700/60 rounded-2xl p-6 shadow-2xl space-y-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-amber-950/80 border border-amber-700/70 flex items-center justify-center text-amber-400 shrink-0">
              <ShieldAlert className="w-6 h-6" />
            </div>
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-amber-400">
                Status Sesi: SERVER TIDAK TERSEDIA
              </div>
              <h2 className="text-base font-bold text-white">
                Verifikasi Server Diperlukan
              </h2>
            </div>
          </div>

          <p className="text-xs text-slate-300 leading-relaxed">
            {sessionNotice ||
              'Server autentikasi CBT SPENPASA belum dapat dijangkau. Demi keamanan, portal belum dapat dibuka sebelum sesi diverifikasi oleh server.'}
          </p>

          <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => {
                setIsVerifyingSession(true);
                setVerifySessionTick((t) => t + 1);
              }}
              className="flex-1 py-2.5 px-4 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              <span>Coba Verifikasi Ulang</span>
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="py-2.5 px-4 rounded-xl bg-[#0e172a] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              <span>Kembali ke Login</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!canRenderAuthenticatedPortal(Boolean(authSession), sessionVerificationStatus, isVerifyingSession)) {
    return (
      <div className="min-h-screen bg-[#020617] text-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-sm bg-[#0b1324] border border-slate-800 rounded-2xl p-6 shadow-2xl text-center space-y-3">
          <Loader2 className="w-8 h-8 text-emerald-400 animate-spin mx-auto" />
          <div className="text-sm font-semibold text-white">
            Memverifikasi Sesi dengan Server...
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Mohon tunggu, CBT SPENPASA sedang memastikan validitas sesi pada server sebelum membuka portal.
          </p>
        </div>
      </div>
    );
  }

  // If student mode or logged-in student session is active, render the Anti-Cheat Exam Player
  if (mode === 'student' || authSession.role === 'student') {
    const isTeacherPreview = authSession.role === 'teacher';
    const playerPackages: QuestionPackage[] = isTeacherPreview
      ? packages
      : packages.map((pkg) => ({
          ...pkg,
          questions: (pkg.questions || []).map((q) => ({
            ...q,
            correctAnswer: '',
            explanation: '',
            ...(Array.isArray(q.statements)
              ? {
                  statements: q.statements.map((st) => ({
                    ...st,
                    correctCategory: '',
                  })),
                }
              : {}),
          })),
        }));
    return (
      <SecureExamPlayer
        initialToken={authSession?.role === 'student' ? authSession.token : examConfig.token}
        availableTokens={managedTokens}
        initialStudentName={authSession?.role === 'student' ? authSession.name : ''}
        initialStudentNisn={authSession?.role === 'student' ? authSession.nisn : ''}
        initialStudentKelas={authSession?.role === 'student' ? authSession.kelas : 'VII-A'}
        isTeacherPreview={isTeacherPreview}
        defaultPackages={playerPackages}
        guruName={guruName}
        fallbackExamConfig={examConfig}
        onLogout={handleLogout}
        onRecordScore={(rec) => {
          setScores((prev) => [rec, ...prev.filter((s) => s.id !== rec.id)]);
          if (!rec.gradedOnServer) {
            fetch('/api/exam-results', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(rec),
            }).catch(() => {
              // Ignore offline error
            });
          }
          if (isFirebaseSignedIn && isFirebasePrimaryAdmin) {
            const matchedTok =
              managedTokens.find((t) => t.token.toUpperCase() === String(rec.token || '').toUpperCase()) ||
              examConfig;
            void syncExamResultToCloud(rec, matchedTok).then((res) => {
              if (!res.success) enqueueScoreUpsert(rec);
            });
          } else if (isTeacherPreview) {
            enqueueScoreUpsert(rec);
          }
        }}
        onRecordViolation={(log) => {
          setViolations((prev) => [log, ...prev]);
          if (isFirebaseSignedIn) {
            void syncViolationToCloud(log).then((res) => {
              if (!res.success) enqueueViolationUpsert(log);
            });
          } else if (isTeacherPreview) {
            enqueueViolationUpsert(log);
          }
        }}
        onExitToTeacherDashboard={() => {
          if (isTeacherPreview) {
            setMode('teacher');
          } else {
            handleLogout();
          }
        }}
      />
    );
  }

  const pendingOutboxCount = countTempSyncOutboxItems(readTempSyncOutbox());

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex font-sans transition-colors duration-200">
      {/* 1. Left Sidebar Navigation Menu */}
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onOpenProjector={() => setShowProjectorModal(true)}
        onOpenStudentMode={() => setMode('student')}
        onLogout={handleLogout}
        showLogout={Boolean(authSession || isFirebaseSignedIn)}
        isOpenMobile={isMobileMenuOpen}
        onCloseMobile={() => setIsMobileMenuOpen(false)}
        tokenCode={examConfig.token}
        teacherName={activeTeacherName}
        teacherEmail={activeTeacherEmail}
        teacherRole={activeTeacherRole}
        isPrimaryAdmin={isPrimaryAdmin}
        teachersCount={registeredTeachers.length}
        participantsCount={examParticipants.length}
      />

      {/* 2. Main Content Viewport (offset by 272px) */}
      <div className="flex-1 lg:pl-[272px] flex flex-col min-w-0 min-h-screen">
        {/* Top Header Bar */}
        <TopHeader
          onToggleMobileMenu={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
          activeTab={activeTab}
          isDark={isDark}
          onToggleTheme={() => setIsDark(!isDark)}
          onOpenProjector={() => setShowProjectorModal(true)}
          onOpenStudentMode={() => setMode('student')}
          onLogout={handleLogout}
          showLogout={Boolean(authSession || isFirebaseSignedIn)}
          tokenCode={examConfig.token}
          teacherRole={activeTeacherRole}
          isPrimaryAdmin={isPrimaryAdmin}
        />

        {/* Viewport Content */}
        <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8">
          {/* Live Cloud Firestore & Automatic Auth Status Strip (No Login Gate / Prompt) */}
          <div
            className={`mb-5 rounded-xl border px-4 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 text-xs ${
              firebaseAuthError || firebaseSyncError || anonymousAuthError || firebaseStatus === 'error'
                ? 'bg-rose-950/50 border-rose-800/80 text-rose-200'
                : isFirebaseOffline || firebaseStatus === 'offline'
                ? 'bg-amber-950/40 border-amber-800/70 text-amber-100'
                : 'bg-emerald-950/30 border-emerald-800/60 text-emerald-100'
            }`}
          >
            <div className="flex items-start sm:items-center gap-2.5 min-w-0">
              {firebaseAuthError || firebaseSyncError || anonymousAuthError || firebaseStatus === 'error' ? (
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5 sm:mt-0" />
              ) : isFirebaseOffline || firebaseStatus === 'offline' ? (
                <Cloud className="w-4 h-4 text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
              ) : (
                <Radio className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5 sm:mt-0 animate-pulse" />
              )}
              <div className="leading-relaxed min-w-0">
                <span className="font-semibold">
                  {firebaseAuthError
                    ? firebaseAuthError
                    : anonymousAuthError
                    ? `Autentikasi Anonim Firebase belum aktif: ${anonymousAuthError}`
                    : firebaseSyncError
                    ? firebaseSyncError
                    : isFirebaseOffline || firebaseStatus === 'offline'
                    ? pendingOutboxCount > 0
                      ? `Mode Offline (${pendingOutboxCount} perubahan antre sinkronisasi otomatis saat kembali online).`
                      : 'Mode Offline. Sinkronisasi Cloud Firestore akan dilanjutkan otomatis saat koneksi kembali.'
                    : firebaseStatus === 'connecting'
                    ? 'Menghubungkan ke Cloud Firestore & menyiapkan sesi otomatis...'
                    : isFirebaseAnonymous
                    ? `Cloud Firestore Live Aktif · Autentikasi Anonim Otomatis (UID: ${authUid ? `${authUid.slice(0, 10)}...` : 'memuat'})`
                    : `Cloud Firestore Live Aktif · Akun Terverifikasi (${authUid ? `${authUid.slice(0, 10)}...` : 'aktif'})`}
                </span>
                <span className="ml-2 text-[11px] opacity-80">
                  · Soal Live: {liveQuestions.length} · Jawaban Saya: {liveAnswers.length} · Hasil Saya: {liveResults.length}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0 text-[11px] font-medium">
              {(!isFirebaseSignedIn || isFirebaseAnonymous) && (
                <button
                  type="button"
                  disabled={isFirebaseSigningIn}
                  onClick={() => void signInWithGoogle()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white transition-colors cursor-pointer whitespace-nowrap"
                >
                  <span>{isFirebaseSigningIn ? 'Login...' : 'Login Google Guru/Admin'}</span>
                </button>
              )}
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-black/25 border border-white/10">
                <CheckCircle2
                  className={`w-3.5 h-3.5 ${
                    dataSaveStatus === 'error'
                      ? 'text-rose-400'
                      : dataSaveStatus === 'saving'
                      ? 'text-sky-400 animate-spin'
                      : 'text-emerald-400'
                  }`}
                />
                <span>
                  {dataSaveStatus === 'saving'
                    ? 'Menyimpan...'
                    : dataSaveStatus === 'error'
                    ? 'Gagal Simpan'
                    : lastSavedAt
                    ? `Tersimpan ${new Date(lastSavedAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}`
                    : 'Sinkron Real-Time'}
                </span>
              </span>
            </div>
          </div>

          {activeTab === 'dashboard' && (
            <DashboardView
              teacherName={activeTeacherName || 'Apendi Mukdor, S.Pd.'}
              teacherRole={activeTeacherRole}
              participants={examParticipants}
              packages={packages}
              manualForms={manualForms}
              violations={violations}
              scores={scores}
              examConfig={examConfig}
              managedTokens={managedTokens}
              cloudUtsSchedule={cloudSchoolPreferences?.utsSchedule}
              onSaveUtsSchedule={(nextSchedule) => {
                if (isFirebaseSignedIn) {
                  void syncSchoolPreferencesToCloud({ utsSchedule: nextSchedule }).then((res) => {
                    if (!res.success) enqueueSchoolPreferencesPatch({ utsSchedule: nextSchedule });
                  });
                } else {
                  enqueueSchoolPreferencesPatch({ utsSchedule: nextSchedule });
                }
              }}
              onNavigate={(tab) => setActiveTab(tab)}
              onOpenStudentMode={() => setMode('student')}
              onSelectPackageForDistribution={(pkg) => handleDistributePackage(pkg)}
            />
          )}

          {(activeTeacherRole === 'Admin Sekolah' || activeTeacherRole === 'Guru Mapel') &&
            activeTab === 'generator' && (
              <AiGeneratorView
                onSaveToBank={handleAddPackage}
                onUpdatePackage={handleUpdatePackage}
                onOpenDistribusi={handleDistributePackage}
                webAppUrl={webAppUrl}
                guruName={guruName}
                shuffleQuestions={shuffleQuestions}
                shuffleOptions={shuffleOptions}
                onOpenGasSettings={() => setActiveTab('settings_gas')}
              />
            )}

          {(activeTeacherRole === 'Admin Sekolah' || activeTeacherRole === 'Guru Mapel') &&
            activeTab === 'bank' && (
              <BankSoalView
                packages={packages}
                onAddPackage={handleAddPackage}
                onUpdatePackage={handleUpdatePackage}
                onDeletePackage={handleDeletePackage}
                onDistributePackage={handleDistributePackage}
                onGoToAiGenerator={() => setActiveTab('generator')}
                webAppUrl={webAppUrl}
                guruName={guruName}
                shuffleQuestions={shuffleQuestions}
                shuffleOptions={shuffleOptions}
                onOpenGasSettings={() => setActiveTab('settings_gas')}
              />
            )}

          {(activeTeacherRole === 'Admin Sekolah' || activeTeacherRole === 'Guru Mapel') &&
            activeTab === 'google_forms' && (
              <GoogleFormsView
                packages={packages}
                examConfig={examConfig}
                managedTokens={managedTokens}
                manualForms={manualForms}
                onAddManualForm={handleAddManualForm}
                onDeleteManualForm={handleDeleteManualForm}
                onUpdatePackage={handleUpdatePackage}
                onOpenBankSoal={() => setActiveTab('bank')}
              />
            )}

          {activeTab === 'token' && (
            <TokenManagerView
              tokens={managedTokens}
              onUpdateTokens={handleUpdateManagedTokens}
              currentConfig={examConfig}
              onUpdateConfig={setExamConfig}
              onOpenProjector={() => setShowProjectorModal(true)}
              onOpenLiveMonitoring={() =>
                setActiveTab(activeTeacherRole === 'Guru Mapel' ? 'nilai_siswa' : 'monitoring')
              }
              onOpenGoogleForms={() => setActiveTab('google_forms')}
              onOpenStudentMode={() => setMode('student')}
              onRestoreLiveToken={(tok) => {
                const clean = String(tok || '').trim().toUpperCase();
                if (!clean) return;
                updateDismissedLiveTokens((prev) => prev.filter((t) => t !== clean));
              }}
              packages={packages}
              manualForms={manualForms}
            />
          )}

          {(activeTeacherRole === 'Admin Sekolah' || activeTeacherRole === 'Guru Mapel') &&
            activeTab === 'distribusi' && (
              <DistribusiGoogleFormView
                config={examConfig}
                onUpdateConfig={setExamConfig}
                onSyncTokenEntry={handleSyncTokenEntry}
                onOpenLiveMonitoring={() =>
                  setActiveTab(activeTeacherRole === 'Guru Mapel' ? 'nilai_siswa' : 'monitoring')
                }
                onOpenSecureExam={() => setMode('student')}
              />
            )}

          {(activeTeacherRole === 'Admin Sekolah' || activeTeacherRole === 'Pengawas') &&
            activeTab === 'monitoring' && (
              <LiveMonitoringView
                config={examConfig}
                packages={packages}
                managedTokens={managedTokens}
                registeredParticipants={examParticipants}
                dismissedTokens={dismissedLiveTokens}
                onDismissToken={(tok) => {
                  const clean = String(tok || '').trim().toUpperCase();
                  if (!clean) return;
                  updateDismissedLiveTokens((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
                }}
                onClearDismissedTokens={() => updateDismissedLiveTokens(() => [])}
                onNavigateToToken={() => setActiveTab('token')}
                onOpenProjector={() => setShowProjectorModal(true)}
                onOpenStudentSimulation={(tok) => {
                  const cleanTok = String(tok || '').trim().toUpperCase();
                  const matched = managedTokens.find((t) => t.token.toUpperCase() === cleanTok);
                  if (matched) {
                    const dur = matched.durationMinutes ?? examConfig.durationMinutes;
                    setExamConfig({
                      ...examConfig,
                      token: matched.token.toUpperCase(),
                      title: matched.quizTitle || examConfig.title,
                      subject: matched.subject || examConfig.subject,
                      grade: matched.grade || examConfig.grade,
                      totalQuestions: matched.totalQuestions ?? examConfig.totalQuestions,
                      durationMinutes: dur,
                      remainingSeconds: dur * 60,
                      maxViolations: matched.maxViolations ?? examConfig.maxViolations,
                      googleFormUrl: matched.googleFormUrl ?? '',
                      googleFormEditUrl: matched.googleFormEditUrl ?? '',
                      driveFolderUrl: matched.driveFolderUrl || examConfig.driveFolderUrl,
                    });
                  } else {
                    setExamConfig({ ...examConfig, token: cleanTok });
                  }
                  setMode('student');
                }}
              />
            )}

          {(activeTeacherRole === 'Admin Sekolah' || activeTeacherRole === 'Guru Mapel') &&
            activeTab === 'nilai_siswa' && (
              <RekapNilaiView
                key="nilai-siswa-overview"
                initialViewMode="list"
                scores={scores}
                packages={packages}
                managedTokens={managedTokens}
                manualForms={manualForms}
                dismissedTokens={dismissedLiveTokens}
                onDismissToken={(tok) => {
                  const clean = String(tok || '').trim().toUpperCase();
                  if (!clean) return;
                  updateDismissedLiveTokens((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
                }}
                onDeleteManualForm={handleDeleteManualForm}
                webAppUrl={webAppUrl}
                teacherName={activeTeacherName}
                defaultSchoolName={
                  registeredTeachers.find(
                    (t) => t.email.toLowerCase() === activeTeacherEmail.toLowerCase()
                  )?.school || 'SMP Negeri Penggerak'
                }
                cloudFormMetaMap={cloudRekapMetaMap}
                hasHydratedCloudFormMeta={isFirebaseSignedIn && hasHydratedRekapMeta}
                onSyncFormMeta={(key, meta) => {
                  if (isFirebaseSignedIn) {
                    void upsertRekapMetaToCloud(key, meta).then((res) => {
                      if (!res.success) enqueueRekapMetaUpsert(key, meta);
                    });
                  } else {
                    enqueueRekapMetaUpsert(key, meta);
                  }
                }}
                onDeleteFormMeta={(key) => {
                  if (isFirebaseSignedIn) {
                    void deleteRekapMetaFromCloud(key).then((res) => {
                      if (!res.success) enqueueRekapMetaDelete(key);
                    });
                  } else {
                    enqueueRekapMetaDelete(key);
                  }
                }}
                cloudHiddenFormKeys={
                  isFirebaseSignedIn && hasHydratedSchoolPreferences
                    ? cloudSchoolPreferences?.hiddenFormKeys
                    : undefined
                }
                onUpdateHiddenFormKeys={(next) => {
                  if (isFirebaseSignedIn) {
                    void syncSchoolPreferencesToCloud({ hiddenFormKeys: next }).then((res) => {
                      if (!res.success) enqueueSchoolPreferencesPatch({ hiddenFormKeys: next });
                    });
                  } else {
                    enqueueSchoolPreferencesPatch({ hiddenFormKeys: next });
                  }
                }}
                cloudPrintMeta={cloudSchoolPreferences?.printMeta}
                onUpdatePrintMeta={(next) => {
                  if (isFirebaseSignedIn) {
                    void syncSchoolPreferencesToCloud({ printMeta: next }).then((res) => {
                      if (!res.success) enqueueSchoolPreferencesPatch({ printMeta: next });
                    });
                  } else {
                    enqueueSchoolPreferencesPatch({ printMeta: next });
                  }
                }}
                onOpenGasSettings={() => setActiveTab('settings_gas')}
                onImportScores={(newScores) => {
                  const cleaned = sanitizeScores(newScores);
                  setScores(cleaned);
                  const existingMap = new Map(scores.map((s) => [s.id, JSON.stringify(s)]));
                  const changed = cleaned.filter((s) => existingMap.get(s.id) !== JSON.stringify(s));
                  if (changed.length > 0) {
                    if (isFirebaseSignedIn && isFirebasePrimaryAdmin) {
                      void syncExamResultsBatchToCloud(changed, examConfig).then((res) => {
                        if (!res.success) changed.forEach((c) => enqueueScoreUpsert(c));
                      });
                    } else {
                      changed.forEach((c) => enqueueScoreUpsert(c));
                    }
                  }
                }}
                onUpdatePackage={handleUpdatePackage}
              />
            )}

          {(activeTeacherRole === 'Admin Sekolah' || activeTeacherRole === 'Guru Mapel') &&
            activeTab === 'rekap' && (
              <RekapNilaiView
                key="rekap-detail"
                initialViewMode="detail"
                scores={scores}
                packages={packages}
                managedTokens={managedTokens}
                manualForms={manualForms}
                dismissedTokens={dismissedLiveTokens}
                onDismissToken={(tok) => {
                  const clean = String(tok || '').trim().toUpperCase();
                  if (!clean) return;
                  updateDismissedLiveTokens((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
                }}
                onDeleteManualForm={handleDeleteManualForm}
                webAppUrl={webAppUrl}
                teacherName={activeTeacherName}
                defaultSchoolName={
                  registeredTeachers.find(
                    (t) => t.email.toLowerCase() === activeTeacherEmail.toLowerCase()
                  )?.school || 'SMP Negeri Penggerak'
                }
                cloudFormMetaMap={cloudRekapMetaMap}
                hasHydratedCloudFormMeta={isFirebaseSignedIn && hasHydratedRekapMeta}
                onSyncFormMeta={(key, meta) => {
                  if (isFirebaseSignedIn) {
                    void upsertRekapMetaToCloud(key, meta).then((res) => {
                      if (!res.success) enqueueRekapMetaUpsert(key, meta);
                    });
                  } else {
                    enqueueRekapMetaUpsert(key, meta);
                  }
                }}
                onDeleteFormMeta={(key) => {
                  if (isFirebaseSignedIn) {
                    void deleteRekapMetaFromCloud(key).then((res) => {
                      if (!res.success) enqueueRekapMetaDelete(key);
                    });
                  } else {
                    enqueueRekapMetaDelete(key);
                  }
                }}
                cloudHiddenFormKeys={
                  isFirebaseSignedIn && hasHydratedSchoolPreferences
                    ? cloudSchoolPreferences?.hiddenFormKeys
                    : undefined
                }
                onUpdateHiddenFormKeys={(next) => {
                  if (isFirebaseSignedIn) {
                    void syncSchoolPreferencesToCloud({ hiddenFormKeys: next }).then((res) => {
                      if (!res.success) enqueueSchoolPreferencesPatch({ hiddenFormKeys: next });
                    });
                  } else {
                    enqueueSchoolPreferencesPatch({ hiddenFormKeys: next });
                  }
                }}
                cloudPrintMeta={cloudSchoolPreferences?.printMeta}
                onUpdatePrintMeta={(next) => {
                  if (isFirebaseSignedIn) {
                    void syncSchoolPreferencesToCloud({ printMeta: next }).then((res) => {
                      if (!res.success) enqueueSchoolPreferencesPatch({ printMeta: next });
                    });
                  } else {
                    enqueueSchoolPreferencesPatch({ printMeta: next });
                  }
                }}
                onOpenGasSettings={() => setActiveTab('settings_gas')}
                onImportScores={(newScores) => {
                  const cleaned = sanitizeScores(newScores);
                  setScores(cleaned);
                  const existingMap = new Map(scores.map((s) => [s.id, JSON.stringify(s)]));
                  const changed = cleaned.filter((s) => existingMap.get(s.id) !== JSON.stringify(s));
                  if (changed.length > 0) {
                    if (isFirebaseSignedIn && isFirebasePrimaryAdmin) {
                      void syncExamResultsBatchToCloud(changed, examConfig).then((res) => {
                        if (!res.success) changed.forEach((c) => enqueueScoreUpsert(c));
                      });
                    } else {
                      changed.forEach((c) => enqueueScoreUpsert(c));
                    }
                  }
                }}
                onUpdatePackage={handleUpdatePackage}
              />
            )}

          {(activeTeacherRole === 'Admin Sekolah' || activeTeacherRole === 'Pengawas') &&
            activeTab === 'pelanggaran' && (
              <RiwayatPelanggaranView
                violations={violations}
                teacherRole={activeTeacherRole}
                onRefresh={syncViolationsFromServer}
                onDeleteViolation={handleDeleteViolation}
                onClearViolations={handleClearViolations}
              />
            )}

          {(activeTeacherRole === 'Admin Sekolah' || activeTeacherRole === 'Pengawas') &&
            activeTab === 'monitor_login' && (
              <MonitorLoginDeviceView teacherRole={activeTeacherRole} />
            )}

          {isSchoolAdmin && activeTab === 'teacher_users' && (
            <TeacherUsersView
              teachers={registeredTeachers}
              activeTeacherEmail={activeTeacherEmail}
              isPrimaryAdmin={isPrimaryAdmin}
              onCreateTeacher={handleCreateTeacher}
              onUpdateTeacher={handleUpdateTeacher}
              onDeleteTeacher={handleDeleteTeacher}
            />
          )}

          {activeTab === 'exam_participants' && (
            <ExamParticipantsView
              participants={examParticipants}
              teacherRole={activeTeacherRole}
              isPrimaryAdmin={isPrimaryAdmin}
              onCreateParticipant={handleCreateParticipant}
              onImportParticipants={handleImportParticipants}
              onUpdateParticipant={handleUpdateParticipant}
              onDeleteParticipant={handleDeleteParticipant}
              onClearAllParticipants={handleClearParticipants}
            />
          )}

          {isPrimaryAdmin && activeTab === 'settings_gas' && (
            <GasSettingsView
              webAppUrl={webAppUrl}
              onSaveWebAppUrl={handleSaveWebAppUrl}
              guruName={guruName}
              onSaveGuruName={handleSaveGuruName}
              hasApiSecret={hasApiSecret}
              shuffleQuestions={shuffleQuestions}
              onSaveShuffleQuestions={handleSaveShuffleQ}
              shuffleOptions={shuffleOptions}
              onSaveShuffleOptions={handleSaveShuffleO}
              customCodeGs={customCodeGs}
              onSaveAllSettings={handleSaveAllGasSettings}
              hasSettingsPassword={hasGasSettingsPassword}
              activeTeacherEmail={activeTeacherEmail}
              onVerifySettingsPassword={handleVerifyGasSettingsPassword}
              onUpdateSettingsPassword={handleUpdateGasSettingsPassword}
            />
          )}

          {isSchoolAdmin && activeTab === 'database_backup' && (
            <DatabaseBackupView
              teacherName={activeTeacherName || 'Admin Sekolah'}
              isPrimaryAdmin={isPrimaryAdmin}
              isFirebaseSignedIn={isFirebaseSignedIn}
              packages={packages}
              scores={scores}
              violations={violations}
              manualForms={manualForms}
              tokens={managedTokens}
              participants={examParticipants}
              rekapMetaMap={cloudRekapMetaMap}
              schoolPreferences={cloudSchoolPreferences}
              gasSettingsSnapshot={{
                webAppUrl,
                guruName,
                shuffleQuestions,
                shuffleOptions,
                customCodeGs,
                hasApiSecret,
                hasSettingsPassword: hasGasSettingsPassword,
              }}
              allowlistSnapshot={{
                primaryAdminEmail: cloudSystemSettings?.primaryAdminEmail || '',
                allowlistEnabled: Boolean(cloudSystemSettings?.allowlistEnabled),
                schoolName: cloudSystemSettings?.schoolName || '',
                accounts: allowedAccounts.map((a) => ({
                  id: a.id,
                  email: a.email,
                  displayName: a.displayName,
                  role: a.role,
                  isActive: a.isActive !== false,
                })),
              }}
              teacherAccounts={
                cloudTeacherAccounts.length > 0 ? cloudTeacherAccounts : registeredTeachers
              }
              activityLogs={cloudActivityLogs}
              webAppUrl={webAppUrl}
              defaultDriveFolderUrl={examConfig.driveFolderUrl}
              cloudArchiveConfig={cloudSchoolPreferences?.autoArchiveConfig}
              cloudDriveFolderUrl={cloudSchoolPreferences?.driveBackupFolderUrl}
              onMigrateServerBackupToCloud={migrateServerBackupToCloud}
              onVerifyFirestoreReadback={verifyFirestoreServerReadback}
              onHydrateServerFromCloud={handleHydrateServerFromCloud}
              onUpdateArchiveConfig={(nextCfg) => {
                if (isFirebaseSignedIn) {
                  void syncSchoolPreferencesToCloud({ autoArchiveConfig: nextCfg }).then((res) => {
                    if (!res.success) enqueueSchoolPreferencesPatch({ autoArchiveConfig: nextCfg });
                  });
                } else {
                  enqueueSchoolPreferencesPatch({ autoArchiveConfig: nextCfg });
                }
              }}
              onUpdateDriveFolderUrl={(url) => {
                if (isFirebaseSignedIn) {
                  void syncSchoolPreferencesToCloud({ driveBackupFolderUrl: url }).then((res) => {
                    if (!res.success) enqueueSchoolPreferencesPatch({ driveBackupFolderUrl: url });
                  });
                } else {
                  enqueueSchoolPreferencesPatch({ driveBackupFolderUrl: url });
                }
              }}
              onNavigate={(tab) => setActiveTab(tab)}
              onRestoreBackup={async (restored) => {
                if (!isSchoolAdmin) return;
                if (restored.packages) {
                  const cleanedPkgs = sanitizePackages(restored.packages);
                  setPackages(cleanedPkgs);
                  if (isFirebaseSignedIn) {
                    await syncQuestionBanksBatchToCloud(cleanedPkgs);
                  } else {
                    cleanedPkgs.forEach((p) => enqueuePackageUpsert(p));
                  }
                }
                if (restored.tokens) {
                  const cleanedToks = sanitizeManagedTokens(restored.tokens);
                  setManagedTokens(cleanedToks);
                  managedTokensRef.current = cleanedToks;
                  if (isFirebaseSignedIn) {
                    await syncExamsBatchToCloud(cleanedToks);
                  } else {
                    cleanedToks.forEach((t) => enqueueTokenUpsert(t));
                  }
                }
                if (restored.scores) {
                  const cleanedScores = sanitizeScores(restored.scores);
                  setScores(cleanedScores);
                  if (isFirebaseSignedIn && isFirebasePrimaryAdmin) {
                    await syncExamResultsBatchToCloud(cleanedScores, examConfig);
                  } else {
                    cleanedScores.forEach((s) => enqueueScoreUpsert(s));
                  }
                }
                if (restored.violations) {
                  const cleanedViols = sanitizeViolations(restored.violations);
                  setViolations(cleanedViols);
                  if (isFirebaseSignedIn) {
                    await syncViolationsBatchToCloud(cleanedViols);
                  } else {
                    cleanedViols.forEach((v) => enqueueViolationUpsert(v));
                  }
                }
                if (restored.manualForms) {
                  const cleanedForms = sanitizeManualForms(restored.manualForms);
                  setManualForms(cleanedForms);
                  if (isFirebaseSignedIn) {
                    await syncManualFormsBatchToCloud(cleanedForms);
                  } else {
                    cleanedForms.forEach((mf) => enqueueManualFormUpsert(mf));
                  }
                }
                if (restored.participants) {
                  const prevCodeById = new Map<string, string>();
                  const prevCodeByNisn = new Map<string, string>();
                  for (const existingP of examParticipants) {
                    const code = String(existingP.accessCode || '').replace(/\D/g, '');
                    if (/^\d{7}$/.test(code)) {
                      prevCodeById.set(existingP.id, code);
                      const nisnKey = String(existingP.nisn || '').trim().toLowerCase();
                      if (nisnKey && nisnKey !== '-') prevCodeByNisn.set(nisnKey, code);
                    }
                  }
                  const cleanedParticipants = sanitizeParticipants(restored.participants).map(
                    (p) => {
                      if (p.accessCode) return p;
                      const nisnKey = String(p.nisn || '').trim().toLowerCase();
                      const preserved =
                        prevCodeById.get(p.id) ||
                        (nisnKey !== '-' ? prevCodeByNisn.get(nisnKey) : undefined) ||
                        '';
                      return preserved ? { ...p, accessCode: preserved } : p;
                    }
                  );
                  let syncedParticipants = cleanedParticipants;
                  try {
                    const importRes = await fetch('/api/participants/import', {
                      method: 'POST',
                      credentials: 'include',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        participants: cleanedParticipants,
                        replaceExisting: true,
                      }),
                    });
                    const importData = await parseResponseJsonSafe(importRes);
                    if (importRes.ok && Array.isArray(importData?.participants)) {
                      syncedParticipants = sanitizeParticipants(importData.participants);
                    }
                  } catch {
                    // Continue to Firestore sync
                  }
                  setExamParticipants(syncedParticipants);
                  if (isFirebaseSignedIn) {
                    await clearStudentsInCloud();
                    await syncStudentsBatchToCloud(syncedParticipants);
                  } else {
                    syncedParticipants.forEach((s) => enqueueStudentUpsert(s));
                  }
                }
                if (restored.rekapMeta && typeof restored.rekapMeta === 'object') {
                  for (const [metaKey, metaVal] of Object.entries(restored.rekapMeta)) {
                    if (!metaKey || !metaVal || typeof metaVal !== 'object') continue;
                    if (isFirebaseSignedIn) {
                      const res = await upsertRekapMetaToCloud(metaKey, metaVal);
                      if (!res.success) enqueueRekapMetaUpsert(metaKey, metaVal);
                    } else {
                      enqueueRekapMetaUpsert(metaKey, metaVal);
                    }
                  }
                }
                if (restored.schoolPreferences && typeof restored.schoolPreferences === 'object') {
                  const sp = restored.schoolPreferences;
                  const patch: Record<string, unknown> = {};
                  if (Array.isArray(sp.dismissedLiveTokens)) {
                    patch.dismissedLiveTokens = sp.dismissedLiveTokens;
                    setDismissedLiveTokens(sp.dismissedLiveTokens);
                  }
                  if (Array.isArray(sp.hiddenFormKeys)) patch.hiddenFormKeys = sp.hiddenFormKeys;
                  if (sp.utsSchedule && typeof sp.utsSchedule === 'object') patch.utsSchedule = sp.utsSchedule;
                  if (sp.printMeta && typeof sp.printMeta === 'object') patch.printMeta = sp.printMeta;
                  if (sp.autoArchiveConfig && typeof sp.autoArchiveConfig === 'object') {
                    patch.autoArchiveConfig = sp.autoArchiveConfig;
                  }
                  if (typeof sp.driveBackupFolderUrl === 'string') {
                    patch.driveBackupFolderUrl = sp.driveBackupFolderUrl;
                  }
                  if (Object.keys(patch).length > 0) {
                    if (isFirebaseSignedIn) {
                      const res = await syncSchoolPreferencesToCloud(patch as any);
                      if (!res.success) enqueueSchoolPreferencesPatch(patch as any);
                    } else {
                      enqueueSchoolPreferencesPatch(patch as any);
                    }
                  }
                }
                if (Array.isArray(restored.materialBank)) {
                  try {
                    localStorage.setItem(
                      'soalpintar_reference_library_v1',
                      JSON.stringify(restored.materialBank)
                    );
                  } catch {
                    // Ignore storage quota errors
                  }
                }
              }}
            />
          )}

          {isPrimaryAdmin && activeTab === 'clear_data' && (
            <ClearDataView
              packages={packages}
              scores={scores}
              violations={violations}
              manualForms={manualForms}
              tokens={managedTokens}
              onClearViolations={handleClearViolations}
              onClearScores={async () => {
                if (!isSchoolAdmin) return;
                const ids = Array.from(
                  new Set([...scores.map((s) => s.id), ...cloudExamResults.map((s) => s.id)])
                );
                setScores([]);
                if (isFirebaseSignedIn) {
                  const res = await clearExamResultsInCloud(ids);
                  if (!res.success) ids.forEach((id) => enqueueScoreDelete(id));
                } else {
                  ids.forEach((id) => enqueueScoreDelete(id));
                }
              }}
              onClearGoogleForms={async () => {
                if (!isSchoolAdmin) return;
                const manualFormIds = Array.from(
                  new Set([...manualForms.map((m) => m.id), ...cloudManualForms.map((m) => m.id)])
                );
                const rekapKeys = Object.keys(cloudRekapMetaMap);
                setManualForms([]);
                const updatedPkgs = packages.map((p) => ({
                  ...p,
                  googleFormUrl: '',
                  googleFormEditUrl: '',
                  formId: '',
                }));
                const updatedToks = managedTokens.map((t) => ({
                  ...t,
                  googleFormUrl: '',
                  googleFormEditUrl: '',
                }));
                setPackages(updatedPkgs);
                setManagedTokens(updatedToks);
                managedTokensRef.current = updatedToks;
                setExamConfig((prev) => ({
                  ...prev,
                  googleFormUrl: '',
                  googleFormEditUrl: '',
                }));
                if (isFirebaseSignedIn) {
                  const mfRes = await clearManualFormsInCloud(manualFormIds);
                  if (!mfRes.success) manualFormIds.forEach((fid) => enqueueManualFormDelete(fid));
                  const rmRes = await clearRekapMetaInCloud(rekapKeys);
                  if (!rmRes.success) rekapKeys.forEach((k) => enqueueRekapMetaDelete(k));
                  const spRes = await syncSchoolPreferencesToCloud({ hiddenFormKeys: [] });
                  if (!spRes.success) enqueueSchoolPreferencesPatch({ hiddenFormKeys: [] });
                  if (updatedPkgs.length > 0) {
                    const pRes = await syncQuestionBanksBatchToCloud(updatedPkgs);
                    if (!pRes.success) updatedPkgs.forEach((p) => enqueuePackageUpsert(p));
                  }
                  if (updatedToks.length > 0) {
                    const tRes = await syncExamsBatchToCloud(updatedToks);
                    if (!tRes.success) updatedToks.forEach((t) => enqueueTokenUpsert(t));
                  }
                } else {
                  manualFormIds.forEach((fid) => enqueueManualFormDelete(fid));
                  rekapKeys.forEach((k) => enqueueRekapMetaDelete(k));
                  enqueueSchoolPreferencesPatch({ hiddenFormKeys: [] });
                  updatedPkgs.forEach((p) => enqueuePackageUpsert(p));
                  updatedToks.forEach((t) => enqueueTokenUpsert(t));
                }
              }}
              onClearTokens={async () => {
                if (!isSchoolAdmin) return;
                const tokList = Array.from(
                  new Set([...managedTokens.map((t) => t.token), ...cloudExams.map((t) => t.token)])
                );
                setManagedTokens([]);
                managedTokensRef.current = [];
                updateDismissedLiveTokens(() => []);
                setExamConfig((prev) => ({
                  ...prev,
                  token: '',
                  title: '',
                  subject: '',
                  grade: '',
                  totalQuestions: 0,
                  isActive: false,
                  isExamStarted: false,
                }));
                if (isFirebaseSignedIn) {
                  const res = await clearExamsInCloud(tokList);
                  if (!res.success) tokList.forEach((t) => enqueueTokenDelete(t));
                } else {
                  tokList.forEach((t) => enqueueTokenDelete(t));
                }
              }}
              onClearPackages={async () => {
                if (!isSchoolAdmin) return;
                const pkgIds = Array.from(
                  new Set([...packages.map((p) => p.id), ...cloudQuestionBanks.map((p) => p.id)])
                );
                setPackages([]);
                if (isFirebaseSignedIn) {
                  const res = await clearQuestionBanksInCloud(pkgIds);
                  if (!res.success) pkgIds.forEach((id) => enqueuePackageDelete(id));
                } else {
                  pkgIds.forEach((id) => enqueuePackageDelete(id));
                }
              }}
              onClearLogsAndHistory={async () => {
                if (!isSchoolAdmin) return;
                const scoreIds = Array.from(
                  new Set([...scores.map((s) => s.id), ...cloudExamResults.map((s) => s.id)])
                );
                const manualFormIds = Array.from(
                  new Set([...manualForms.map((m) => m.id), ...cloudManualForms.map((m) => m.id)])
                );
                const rekapKeys = Object.keys(cloudRekapMetaMap);
                const updatedPkgs = packages.map((p) => ({
                  ...p,
                  googleFormUrl: '',
                  googleFormEditUrl: '',
                  formId: '',
                }));
                const updatedToks = managedTokens.map((t) => ({
                  ...t,
                  googleFormUrl: '',
                  googleFormEditUrl: '',
                }));
                await handleClearViolations();
                setScores([]);
                setManualForms([]);
                updateDismissedLiveTokens(() => []);
                setPackages(updatedPkgs);
                setManagedTokens(updatedToks);
                managedTokensRef.current = updatedToks;
                setExamConfig((prev) => ({
                  ...prev,
                  googleFormUrl: '',
                  googleFormEditUrl: '',
                }));
                if (isFirebaseSignedIn) {
                  const sRes = await clearExamResultsInCloud(scoreIds);
                  if (!sRes.success) scoreIds.forEach((id) => enqueueScoreDelete(id));
                  const mfRes = await clearManualFormsInCloud(manualFormIds);
                  if (!mfRes.success) manualFormIds.forEach((fid) => enqueueManualFormDelete(fid));
                  const rmRes = await clearRekapMetaInCloud(rekapKeys);
                  if (!rmRes.success) rekapKeys.forEach((k) => enqueueRekapMetaDelete(k));
                  const spRes = await syncSchoolPreferencesToCloud({
                    dismissedLiveTokens: [],
                    hiddenFormKeys: [],
                  });
                  if (!spRes.success) {
                    enqueueSchoolPreferencesPatch({ dismissedLiveTokens: [], hiddenFormKeys: [] });
                  }
                  if (updatedPkgs.length > 0) {
                    const pRes = await syncQuestionBanksBatchToCloud(updatedPkgs);
                    if (!pRes.success) updatedPkgs.forEach((p) => enqueuePackageUpsert(p));
                  }
                  if (updatedToks.length > 0) {
                    const tRes = await syncExamsBatchToCloud(updatedToks);
                    if (!tRes.success) updatedToks.forEach((t) => enqueueTokenUpsert(t));
                  }
                } else {
                  scoreIds.forEach((id) => enqueueScoreDelete(id));
                  manualFormIds.forEach((fid) => enqueueManualFormDelete(fid));
                  rekapKeys.forEach((k) => enqueueRekapMetaDelete(k));
                  enqueueSchoolPreferencesPatch({ dismissedLiveTokens: [], hiddenFormKeys: [] });
                  updatedPkgs.forEach((p) => enqueuePackageUpsert(p));
                  updatedToks.forEach((t) => enqueueTokenUpsert(t));
                }
              }}
              onClearAllData={async () => {
                if (!isSchoolAdmin) return;
                const scoreIds = Array.from(
                  new Set([...scores.map((s) => s.id), ...cloudExamResults.map((s) => s.id)])
                );
                const pkgIds = Array.from(
                  new Set([...packages.map((p) => p.id), ...cloudQuestionBanks.map((p) => p.id)])
                );
                const tokList = Array.from(
                  new Set([...managedTokens.map((t) => t.token), ...cloudExams.map((t) => t.token)])
                );
                const manualFormIds = Array.from(
                  new Set([...manualForms.map((m) => m.id), ...cloudManualForms.map((m) => m.id)])
                );
                const rekapKeys = Object.keys(cloudRekapMetaMap);
                await handleClearViolations();
                setScores([]);
                setManualForms([]);
                setPackages([]);
                setManagedTokens([]);
                managedTokensRef.current = [];
                updateDismissedLiveTokens(() => []);
                setExamConfig((prev) => ({
                  ...prev,
                  token: '',
                  title: '',
                  subject: '',
                  grade: '',
                  totalQuestions: 0,
                  isActive: false,
                  isExamStarted: false,
                  googleFormUrl: '',
                  googleFormEditUrl: '',
                }));
                if (isFirebaseSignedIn) {
                  const sRes = await clearExamResultsInCloud(scoreIds);
                  if (!sRes.success) scoreIds.forEach((id) => enqueueScoreDelete(id));
                  const tRes = await clearExamsInCloud(tokList);
                  if (!tRes.success) tokList.forEach((t) => enqueueTokenDelete(t));
                  const pRes = await clearQuestionBanksInCloud(pkgIds);
                  if (!pRes.success) pkgIds.forEach((id) => enqueuePackageDelete(id));
                  const mfRes = await clearManualFormsInCloud(manualFormIds);
                  if (!mfRes.success) manualFormIds.forEach((fid) => enqueueManualFormDelete(fid));
                  const rmRes = await clearRekapMetaInCloud(rekapKeys);
                  if (!rmRes.success) rekapKeys.forEach((k) => enqueueRekapMetaDelete(k));
                  const spRes = await syncSchoolPreferencesToCloud({
                    dismissedLiveTokens: [],
                    hiddenFormKeys: [],
                  });
                  if (!spRes.success) {
                    enqueueSchoolPreferencesPatch({ dismissedLiveTokens: [], hiddenFormKeys: [] });
                  }
                } else {
                  scoreIds.forEach((id) => enqueueScoreDelete(id));
                  tokList.forEach((t) => enqueueTokenDelete(t));
                  pkgIds.forEach((id) => enqueuePackageDelete(id));
                  manualFormIds.forEach((fid) => enqueueManualFormDelete(fid));
                  rekapKeys.forEach((k) => enqueueRekapMetaDelete(k));
                  enqueueSchoolPreferencesPatch({ dismissedLiveTokens: [], hiddenFormKeys: [] });
                }
              }}
            />
          )}

          {activeTab === 'download' && <DownloadAplikasiView />}

          {isSchoolAdmin && activeTab === 'paket' && (
            <StatusPaketView
              teacherEmail={activeTeacherEmail}
              teacherName={activeTeacherName}
            />
          )}
        </main>

        {/* Editorial Footer */}
        <footer className="border-t border-slate-200 dark:border-slate-800 py-5 px-6 text-xs text-slate-500 flex flex-col sm:flex-row items-center justify-between gap-3 bg-white dark:bg-slate-900 mt-auto">
          <div>
            Soalpintar.ai &copy; 2026 · Platform AI Asesmen & CBT Google Forms
          </div>
          <div className="flex items-center gap-3 text-slate-400">
            <span>Kurikulum Merdeka</span>
            <span>·</span>
            <span>Kemdikbudristek Belajar.id</span>
            <span>·</span>
            <span>Safe Exam Anti-Cheat</span>
          </div>
        </footer>
      </div>

      {/* Classroom Projector Modal */}
      {showProjectorModal && (
        <ProjectorScreenModal
          config={examConfig}
          availableTokens={managedTokens}
          onSelectToken={(tokCode) => {
            const cleanTok = String(tokCode || '').trim().toUpperCase();
            const matched = managedTokens.find((t) => t.token.toUpperCase() === cleanTok);
            if (matched) {
              const dur = matched.durationMinutes ?? examConfig.durationMinutes;
              setExamConfig({
                ...examConfig,
                token: matched.token.toUpperCase(),
                title: matched.quizTitle || examConfig.title,
                subject: matched.subject || examConfig.subject,
                grade: matched.grade || examConfig.grade,
                totalQuestions: matched.totalQuestions ?? examConfig.totalQuestions,
                durationMinutes: dur,
                remainingSeconds: dur * 60,
                maxViolations: matched.maxViolations ?? examConfig.maxViolations,
                googleFormUrl: matched.googleFormUrl ?? '',
                googleFormEditUrl: matched.googleFormEditUrl ?? '',
                driveFolderUrl: matched.driveFolderUrl || examConfig.driveFolderUrl,
              });
            } else {
              setExamConfig({ ...examConfig, token: cleanTok });
            }
          }}
          onClose={() => setShowProjectorModal(false)}
        />
      )}
    </div>
  );
}
