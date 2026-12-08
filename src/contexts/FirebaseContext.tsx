import React, { createContext, useContext, useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { deleteApp, initializeApp } from 'firebase/app';
import {
  browserPopupRedirectResolver,
  getAuth,
  GoogleAuthProvider,
  reauthenticateWithPopup,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  DocumentData,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  onSnapshot,
  Query,
  query,
  QueryDocumentSnapshot,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  auth,
  db,
  firebaseClientOptions,
  googleProvider,
  BOOTSTRAPPED_ADMIN_EMAIL,
  BLUEPRINT_LIMITS,
  OperationType,
  emailToAllowlistId,
  handleFirestoreError,
  isBootstrappedAdminEmail,
  isNetworkOrOfflineError,
  sanitizeBlueprintId,
  sanitizeBlueprintToken,
  truncateString,
  verifyFirestoreConnection,
} from '../lib/firebase';
import {
  formatGooglePopupAuthError,
  runExclusivePopupOperation,
  subscribeAuthState,
  signInAdminWithGoogle,
  signOutCurrentSession,
} from '../lib/auth';
import { getTeacherSessionToken, setTeacherSessionToken } from '../utils/apiClient';
import {
  clearAllManagedListeners,
  registerProtectedListener,
  type DataSyncState,
} from '../lib/firestore';
import {
  normalizeQuestionDocId,
  subscribeQuestionKeys,
  subscribeQuestions,
  saveQuestionToCloud,
  deleteQuestionFromCloud,
  syncQuestionPackageToLiveQuestions,
  syncQuestionsKeysToServer,
  type LiveQuestionRecord,
  type PrivateQuestionKeyRecord,
  type SaveLiveQuestionInput,
} from '../services/questionService';
import {
  submitAnswer,
  subscribeExam,
  subscribeMyAnswers,
  type LiveExamRecord,
  type LiveAnswerRecord,
  type SubmitAnswerInput,
} from '../services/examService';
import {
  saveExamResult,
  subscribeAllLiveResults,
  subscribeMyResults,
  getStudentResult,
  type LiveExamResultRecord,
  type SaveExamResultInput,
} from '../services/resultService';
import type {
  ExamParticipantRecord,
  ExamTokenConfig,
  FormItemMeta,
  ManagedTokenEntry,
  QuestionItem,
  QuestionPackage,
  StudentScoreRecord,
  StudentViolationLog,
  TeacherAccount,
} from '../types';
import type { OutboxManualFormEntry } from '../utils/tempSyncOutbox';

export interface CloudAllowedAccount {
  id: string;
  email: string;
  displayName: string;
  role: 'Guru Mapel' | 'Pengawas' | 'Admin Sekolah';
  isActive: boolean;
  addedByUid: string;
}

export interface CloudSystemSettings {
  primaryAdminEmail: string;
  allowlistEnabled: boolean;
  migrationApproved: boolean;
  schoolName: string;
  updatedByUid?: string;
}

export interface CloudWebAppSettings {
  webAppUrl: string;
  guruName: string;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  customCodeGs: string;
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

export interface FirestoreServerReadbackResult {
  checkedAt: string;
  status?: MigrationVerificationStatus;
  verificationSource?: 'firestore_server_rest' | 'manual_unit';
  verified?: boolean;
  mismatches?: string[];
  comparison?: Record<string, unknown>;
  verificationReport?: MigrationVerificationReport;
  firestoreCounts: {
    students: number;
    exams: number;
    hasWebAppSettings: boolean;
    allowedAccounts: number;
    teacherAccounts: number;
    examResults: number;
    primaryAdminEmail: string;
    migrationApproved: boolean;
  };
}

export interface ServerBackupMigrationPayload {
  participants: ExamParticipantRecord[];
  rooms: Array<{
    token: string;
    quizId?: string;
    quizTitle: string;
    subject: string;
    grade: string;
    totalQuestions: number;
    durationMinutes: number;
    maxViolations: number;
    waitingRoomEnabled: boolean;
    isExamStarted: boolean;
    isActive: boolean;
    expiryDateTime?: string;
    googleFormUrl?: string;
    googleFormEditUrl?: string;
    driveFolderUrl?: string;
    createdAt?: number;
  }>;
  gasSettings?: {
    webAppUrl: string;
    guruName: string;
    shuffleQuestions: boolean;
    shuffleOptions: boolean;
    customCodeGs: string;
  };
  allowlist?: {
    primaryAdminEmail: string;
    allowlistEnabled: boolean;
    accounts: Array<{
      id?: string;
      email: string;
      displayName: string;
      role: 'Guru Mapel' | 'Pengawas' | 'Admin Sekolah';
      isActive: boolean;
    }>;
  };
  teachers?: TeacherAccount[];
  examResults?: StudentScoreRecord[];
}

export interface CloudRekapFormMetaEntry {
  formId?: string;
  editUrl?: string;
  title?: string;
  lastSyncedAt?: number;
  maxScore?: number;
  shuffleQuestions?: boolean;
  shuffleOptions?: boolean;
  items?: FormItemMeta[];
}

export type CloudRekapMetaMap = Record<string, CloudRekapFormMetaEntry>;

export interface CloudUtsSchedule {
  utsScheduled: boolean;
  utsDate: string;
  utsStudentCount: string;
  utsNotes: string;
}

export interface CloudPrintReportMeta {
  schoolName: string;
  academicYear: string;
  city: string;
  printDate: string;
  principalName: string;
  principalNip: string;
  subjectTeacherName: string;
  subjectTeacherNip: string;
}

export interface CloudAutoArchiveConfig {
  enabled: boolean;
  frequency: 'after_exam' | 'daily' | 'weekly' | 'manual';
  retentionDays: number;
  includePackages: boolean;
  includeParticipants: boolean;
  includeTokens: boolean;
  includeScores: boolean;
  includeViolations: boolean;
  lastArchivedAt?: string;
}

export interface CloudSchoolPreferences {
  dismissedLiveTokens: string[];
  hiddenFormKeys: string[];
  utsSchedule?: CloudUtsSchedule;
  printMeta?: CloudPrintReportMeta;
  autoArchiveConfig?: CloudAutoArchiveConfig;
  driveBackupFolderUrl?: string;
}

export interface CloudActivityLogEntry {
  id: string;
  actorUid?: string;
  action: string;
  targetCollection: string;
  targetId: string;
  details: string;
  createdAt: string;
}

export interface CollectionCounters {
  students: number;
  questionBanks: number;
  exams: number;
  examResults: number;
  activityLogs: number;
  manualForms: number;
  violations: number;
  rekapMeta: number;
  teacherAccounts: number;
}

interface FirebaseContextValue {
  user: User | null;
  authUid: string | null;
  isAuthReady: boolean;
  isAnonymous: boolean;
  authMode: 'initializing' | 'anonymous' | 'admin_google' | 'error';
  anonymousAuthError: string | null;
  isSignedIn: boolean;
  isAllowed: boolean;
  isPrimaryAdmin: boolean;
  cloudRole: 'Guru Mapel' | 'Pengawas' | 'Admin Sekolah' | 'Admin Utama' | null;
  primaryAdminUid: string | null;
  isOffline: boolean;
  firebaseStatus: 'connecting' | 'online' | 'offline' | 'error';
  dataSaveStatus: DataSyncState;
  lastSavedAt: number | null;
  isSigningIn: boolean;
  authError: string | null;
  syncError: string | null;
  systemSettings: CloudSystemSettings | null;
  webAppSettings: CloudWebAppSettings | null;
  allowedAccounts: CloudAllowedAccount[];
  collectionCounts: CollectionCounters;
  liveQuestions: LiveQuestionRecord[];
  liveExams: LiveExamRecord[];
  liveAnswers: LiveAnswerRecord[];
  liveResults: LiveExamResultRecord[];
  hasHydratedLiveQuestions: boolean;
  cloudStudents: ExamParticipantRecord[];
  cloudQuestionBanks: QuestionPackage[];
  cloudExams: ManagedTokenEntry[];
  cloudExamResults: StudentScoreRecord[];
  cloudManualForms: OutboxManualFormEntry[];
  cloudViolations: StudentViolationLog[];
  cloudRekapMetaMap: CloudRekapMetaMap;
  cloudTeacherAccounts: TeacherAccount[];
  cloudSchoolPreferences: CloudSchoolPreferences | null;
  cloudActivityLogs: CloudActivityLogEntry[];
  hasHydratedWebAppSettings: boolean;
  hasHydratedStudents: boolean;
  hasHydratedQuestionBanks: boolean;
  hasHydratedExams: boolean;
  hasHydratedExamResults: boolean;
  hasHydratedManualForms: boolean;
  hasHydratedViolations: boolean;
  hasHydratedRekapMeta: boolean;
  hasHydratedTeacherAccounts: boolean;
  hasHydratedSchoolPreferences: boolean;
  isCloudHydrated: boolean;
  isSyncingToCloud: boolean;
  lastSyncNotice: string | null;
  verifyCloudPersistence: () => Promise<boolean>;
  signInWithGoogle: () => Promise<User | null>;
  signOutFirebase: () => Promise<void>;
  clearAuthError: () => void;
  submitLiveAnswer: (
    input: SubmitAnswerInput
  ) => Promise<{ success: boolean; answerId?: string; message: string }>;
  saveLiveExamResult: (
    input: SaveExamResultInput
  ) => Promise<{ success: boolean; result?: LiveExamResultRecord; message: string }>;
  saveLiveQuestion: (
    input: SaveLiveQuestionInput
  ) => Promise<{ success: boolean; questionId?: string; message: string }>;
  deleteLiveQuestion: (questionId: string) => Promise<void>;
  syncPackageToLiveQuestions: (
    pkg: QuestionPackage,
    examToken?: string
  ) => Promise<{ success: boolean; count: number; message?: string }>;
  fetchStudentResults: (examId?: string) => Promise<LiveExamResultRecord[]>;
  addAllowedAccount: (input: {
    email: string;
    displayName: string;
    role: 'Guru Mapel' | 'Pengawas' | 'Admin Sekolah';
  }) => Promise<{ success: boolean; message: string }>;
  toggleAllowedAccount: (
    accountId: string,
    isActive: boolean
  ) => Promise<{ success: boolean; message: string }>;
  removeAllowedAccount: (accountId: string) => Promise<{ success: boolean; message: string }>;
  updatePrimaryAdminSettings: (input: {
    primaryAdminEmail: string;
    schoolName: string;
    allowlistEnabled: boolean;
  }) => Promise<{ success: boolean; message: string }>;
  migratePrimaryAdminAccount: (input: {
    schoolName?: string;
    confirmTransfer: boolean;
  }) => Promise<{ success: boolean; message: string; newPrimaryAdminEmail?: string }>;
  syncWebAppSettingsToCloud: (
    input: CloudWebAppSettings
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  syncStudentToCloud: (
    student: ExamParticipantRecord
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  syncStudentsBatchToCloud: (
    students: ExamParticipantRecord[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  deleteStudentFromCloud: (
    studentId: string
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  clearStudentsInCloud: (
    ids?: string[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  syncQuestionBankToCloud: (
    pkg: QuestionPackage
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  syncQuestionBanksBatchToCloud: (
    pkgs: QuestionPackage[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  deleteQuestionBankFromCloud: (
    bankId: string
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  clearQuestionBanksInCloud: (
    ids?: string[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  syncExamToCloud: (
    entry: ManagedTokenEntry
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  syncExamsBatchToCloud: (
    entries: ManagedTokenEntry[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  deleteExamFromCloud: (
    token: string
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  clearExamsInCloud: (
    tokens?: string[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  syncExamResultToCloud: (
    record: StudentScoreRecord,
    fallbackExam?: ManagedTokenEntry | ExamTokenConfig
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  syncExamResultsBatchToCloud: (
    records: StudentScoreRecord[],
    fallbackExam?: ManagedTokenEntry | ExamTokenConfig
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  deleteExamResultFromCloud: (
    resultId: string
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  clearExamResultsInCloud: (
    ids?: string[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  syncManualFormToCloud: (
    form: OutboxManualFormEntry
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  syncManualFormsBatchToCloud: (
    forms: OutboxManualFormEntry[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  deleteManualFormFromCloud: (
    formId: string
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  clearManualFormsInCloud: (
    ids?: string[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  syncViolationToCloud: (
    log: StudentViolationLog
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  syncViolationsBatchToCloud: (
    logs: StudentViolationLog[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  deleteViolationFromCloud: (
    violationId: string
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  clearViolationsInCloud: (
    ids?: string[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  upsertRekapMetaToCloud: (
    metaKey: string,
    meta: CloudRekapFormMetaEntry
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  deleteRekapMetaFromCloud: (
    metaKey: string
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  clearRekapMetaInCloud: (
    keys?: string[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  syncTeacherAccountToCloud: (
    teacher: TeacherAccount
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  syncTeacherAccountsBatchToCloud: (
    teachers: TeacherAccount[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  deleteTeacherAccountFromCloud: (
    teacherId: string
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  syncSchoolPreferencesToCloud: (
    updates: Partial<CloudSchoolPreferences>
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  migrateLegacyDataToCloud: (payload: {
    participants: ExamParticipantRecord[];
    packages: QuestionPackage[];
    tokens: ManagedTokenEntry[];
    scores: StudentScoreRecord[];
    manualForms?: OutboxManualFormEntry[];
    violations?: StudentViolationLog[];
    fallbackExamConfig?: ExamTokenConfig;
  }) => Promise<{
    success: boolean;
    verified?: boolean;
    summary: { students: number; questionBanks: number; exams: number; examResults: number };
    message: string;
  }>;
  verifyFirestoreServerReadback: (backupId?: string) => Promise<{
    success: boolean;
    verified?: boolean;
    data?: FirestoreServerReadbackResult;
    message: string;
  }>;
  migrateServerBackupToCloud: (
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
}

const FirebaseContext = createContext<FirebaseContextValue | null>(null);

export function useFirebase(): FirebaseContextValue {
  const ctx = useContext(FirebaseContext);
  if (!ctx) {
    throw new Error('useFirebase must be used inside FirebaseProvider');
  }
  return ctx;
}

function timestampToIso(ts: unknown, fallback = ''): string {
  if (ts instanceof Timestamp) {
    return ts.toDate().toISOString();
  }
  if (ts && typeof (ts as { toDate?: () => Date }).toDate === 'function') {
    try {
      return (ts as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return fallback;
    }
  }
  if (typeof ts === 'string' && ts.trim()) return ts;
  return fallback;
}

function timestampToMillis(ts: unknown, fallback = Date.now()): number {
  if (ts instanceof Timestamp) {
    return ts.toMillis();
  }
  if (ts && typeof (ts as { toMillis?: () => number }).toMillis === 'function') {
    try {
      return (ts as { toMillis: () => number }).toMillis();
    } catch {
      return fallback;
    }
  }
  const n = Number(ts);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function normalizeEmailList(emails: Array<string | undefined | null>): string[] {
  const set = new Set<string>();
  for (const raw of emails) {
    const clean = String(raw || '').trim().toLowerCase();
    if (clean && clean.includes('@') && clean.length <= BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH) {
      set.add(clean);
    }
    if (set.size >= 100) break;
  }
  return Array.from(set).sort();
}

function arraysEqual(a: unknown, b: string[]): boolean {
  if (!Array.isArray(a)) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < b.length; i++) {
    if (String(a[i] || '').toLowerCase() !== b[i]) return false;
  }
  return true;
}

function mapStudentDoc(docId: string, data: Record<string, any>): ExamParticipantRecord {
  const cleanCode = String(data.accessCode ?? '').replace(/\D/g, '');
  const cleanRuang = String(data.ruang || '').trim();
  const cleanSesi = String(data.sesi || '').trim();
  return {
    id: String(data.id || docId),
    name: String(data.name || 'Siswa').trim(),
    nisn: String(data.nisn || '-').trim() || '-',
    absen: data.absen ? String(data.absen).trim() : '',
    kelas: String(data.kelas || '-').trim() || '-',
    ruang: cleanRuang,
    sesi: cleanSesi,
    roomNumber: [cleanRuang, cleanSesi].filter(Boolean).join(' / '),
    email: data.email ? String(data.email).trim() : '',
    gender: data.gender === 'L' || data.gender === 'P' ? data.gender : '',
    status: data.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
    accessCode: /^\d{7}$/.test(cleanCode) ? cleanCode : '',
    createdAt: timestampToIso(data.createdAt, new Date().toISOString()),
    source: data.source === 'excel' ? 'excel' : 'manual',
  };
}

function buildQuestionBankPayload(pkg: QuestionPackage) {
  const mappedSummary = Array.isArray(pkg.questions)
    ? pkg.questions.slice(0, BLUEPRINT_LIMITS.MAX_QUESTIONS_LIST).map((q, idx) => {
        const validType =
          q.type === 'pgk_mcma' ||
          q.type === 'pgk_kategori' ||
          q.type === 'isian' ||
          q.type === 'uraian'
            ? q.type
            : 'pilihan_ganda';
        return {
          id: sanitizeBlueprintId(q.id || `q_${idx + 1}`, `q_${idx + 1}`),
          number: Math.min(500, Math.max(1, Math.round(Number(q.number) || idx + 1))),
          type: validType,
          question: truncateString(q.question || '', BLUEPRINT_LIMITS.MAX_QUESTION_TEXT_LENGTH, ''),
          correctAnswer: truncateString(
            typeof q.correctAnswer === 'string'
              ? q.correctAnswer
              : q.correctAnswer != null
              ? JSON.stringify(q.correctAnswer)
              : '',
            BLUEPRINT_LIMITS.MAX_ANSWER_TEXT_LENGTH,
            ''
          ),
          points: Math.min(1000, Math.max(0, Number(q.points) || 0)),
        };
      })
    : [];

  const optionCount = Number(pkg.optionCount);
  const contentFields: Record<string, any> = {
    title: truncateString(pkg.title, BLUEPRINT_LIMITS.MAX_TITLE_LENGTH, 'Paket Soal'),
    subject: truncateString(pkg.subject, BLUEPRINT_LIMITS.MAX_SUBJECT_LENGTH, 'Umum'),
    grade: truncateString(pkg.grade, BLUEPRINT_LIMITS.MAX_GRADE_LENGTH, 'SMP'),
    topic: truncateString(pkg.topic || '', BLUEPRINT_LIMITS.MAX_TOPIC_LENGTH, ''),
    questionCount: Math.min(
      500,
      Math.max(0, Number(pkg.questions?.length ?? mappedSummary.length) || 0)
    ),
    questions: mappedSummary,
    googleFormUrl: truncateString(pkg.googleFormUrl || '', BLUEPRINT_LIMITS.MAX_URL_LENGTH, ''),
    googleFormEditUrl: truncateString(pkg.googleFormEditUrl || '', BLUEPRINT_LIMITS.MAX_URL_LENGTH, ''),
    driveFolderUrl: truncateString(pkg.driveFolderUrl || '', BLUEPRINT_LIMITS.MAX_URL_LENGTH, ''),
    formId: truncateString(pkg.formId || '', 160, ''),
    batchCode: truncateString(pkg.batchCode || '', 60, ''),
  };
  if (Number.isFinite(optionCount) && optionCount >= 2 && optionCount <= 6) {
    contentFields.optionCount = Math.round(optionCount);
  }
  return { contentFields, mappedSummary };
}

function buildQuestionItemPayload(q: QuestionItem, idx: number, ownerId: string) {
  const safeItemId = sanitizeBlueprintId(q.id || `q_${idx + 1}`, `q_${idx + 1}`);
  const validType =
    q.type === 'pgk_mcma' ||
    q.type === 'pgk_kategori' ||
    q.type === 'isian' ||
    q.type === 'uraian'
      ? q.type
      : 'pilihan_ganda';
  const options = Array.isArray(q.options)
    ? q.options.slice(0, 6).map((opt, optIdx) => ({
        key: truncateString(opt?.key || String.fromCharCode(65 + optIdx), 8, String.fromCharCode(65 + optIdx)),
        text: truncateString(opt?.text || '', 2000, ''),
      }))
    : [];
  const categoryLabels = Array.isArray(q.categoryLabels)
    ? q.categoryLabels.slice(0, 6).map((c) => truncateString(c, 100, '')).filter(Boolean)
    : [];
  const statements = Array.isArray(q.statements)
    ? q.statements.slice(0, 20).map((st, sIdx) => ({
        id: sanitizeBlueprintId(st?.id || `st_${idx + 1}_${sIdx + 1}`, `st_${sIdx + 1}`),
        text: truncateString(st?.text || '', 1000, ''),
        correctCategory: truncateString(st?.correctCategory || '', 100, ''),
      }))
    : [];

  return {
    safeItemId,
    payloadCore: {
      number: Math.min(500, Math.max(1, Math.round(Number(q.number) || idx + 1))),
      type: validType,
      stimulus: truncateString(q.stimulus || '', 4000, ''),
      question: truncateString(q.question || '', 4000, ''),
      options,
      categoryLabels,
      statements,
      correctAnswer: truncateString(
        typeof q.correctAnswer === 'string'
          ? q.correctAnswer
          : q.correctAnswer != null
          ? JSON.stringify(q.correctAnswer)
          : '',
        BLUEPRINT_LIMITS.MAX_ANSWER_TEXT_LENGTH,
        ''
      ),
      explanation: truncateString(q.explanation || '', 4000, ''),
      cognitiveLevel: truncateString(q.cognitiveLevel || 'C2', 32, 'C2'),
      points: Math.min(1000, Math.max(0, Number(q.points) || 0)),
    },
    ownerId,
  };
}

function buildStudentPayloadCore(student: ExamParticipantRecord) {
  const cleanCode = String(student.accessCode ?? '').replace(/\D/g, '');
  return {
    name: truncateString(student.name, BLUEPRINT_LIMITS.MAX_STUDENT_NAME_LENGTH, 'Siswa'),
    nisn: truncateString(student.nisn, BLUEPRINT_LIMITS.MAX_NISN_LENGTH, '-'),
    kelas: truncateString(student.kelas, BLUEPRINT_LIMITS.MAX_KELAS_LENGTH, '-'),
    ruang: truncateString(
      student.ruang || student.roomNumber || '',
      BLUEPRINT_LIMITS.MAX_SHORT_TEXT_LENGTH,
      ''
    ),
    sesi: truncateString(student.sesi || '', BLUEPRINT_LIMITS.MAX_SHORT_TEXT_LENGTH, ''),
    status: student.status === 'Nonaktif' ? ('Nonaktif' as const) : ('Aktif' as const),
    absen: truncateString(student.absen || '', 30, ''),
    email: truncateString(student.email || '', 160, ''),
    gender: student.gender === 'L' || student.gender === 'P' ? student.gender : '',
    accessCode: /^\d{7}$/.test(cleanCode) ? cleanCode : '',
    source: student.source === 'excel' ? ('excel' as const) : ('manual' as const),
  };
}

export const FirebaseProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [anonymousAuthError, setAnonymousAuthError] = useState<string | null>(null);
  const [isAllowed, setIsAllowed] = useState(false);
  const [isPrimaryAdmin, setIsPrimaryAdmin] = useState(false);
  const [cloudRole, setCloudRole] = useState<'Guru Mapel' | 'Pengawas' | 'Admin Sekolah' | 'Admin Utama' | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [systemSettings, setSystemSettings] = useState<CloudSystemSettings | null>(null);
  const [webAppSettings, setWebAppSettings] = useState<CloudWebAppSettings | null>(null);
  const [allowedAccounts, setAllowedAccounts] = useState<CloudAllowedAccount[]>([]);
  const [collectionCounts, setCollectionCounts] = useState<CollectionCounters>({
    students: 0,
    questionBanks: 0,
    exams: 0,
    examResults: 0,
    activityLogs: 0,
    manualForms: 0,
    violations: 0,
    rekapMeta: 0,
    teacherAccounts: 0,
  });

  const [liveQuestions, setLiveQuestions] = useState<LiveQuestionRecord[]>([]);
  const [privateQuestionKeys, setPrivateQuestionKeys] = useState<PrivateQuestionKeyRecord[]>([]);
  const [liveExams, setLiveExams] = useState<LiveExamRecord[]>([]);
  const [liveAnswers, setLiveAnswers] = useState<LiveAnswerRecord[]>([]);
  const [liveResults, setLiveResults] = useState<LiveExamResultRecord[]>([]);
  const [hasHydratedLiveQuestions, setHasHydratedLiveQuestions] = useState(false);

  const [cloudStudents, setCloudStudents] = useState<ExamParticipantRecord[]>([]);
  const [cloudQuestionBanks, setCloudQuestionBanks] = useState<QuestionPackage[]>([]);
  const [cloudExams, setCloudExams] = useState<ManagedTokenEntry[]>([]);
  const [cloudExamResults, setCloudExamResults] = useState<StudentScoreRecord[]>([]);
  const [cloudManualForms, setCloudManualForms] = useState<OutboxManualFormEntry[]>([]);
  const [cloudViolations, setCloudViolations] = useState<StudentViolationLog[]>([]);
  const [cloudRekapMetaMap, setCloudRekapMetaMap] = useState<CloudRekapMetaMap>({});
  const [cloudTeacherAccounts, setCloudTeacherAccounts] = useState<TeacherAccount[]>([]);
  const cloudTeacherAccountsRef = useRef<TeacherAccount[]>([]);
  cloudTeacherAccountsRef.current = cloudTeacherAccounts;
  const [cloudSchoolPreferences, setCloudSchoolPreferences] = useState<CloudSchoolPreferences | null>(null);
  const [cloudActivityLogs, setCloudActivityLogs] = useState<CloudActivityLogEntry[]>([]);

  const [hasHydratedWebAppSettings, setHasHydratedWebAppSettings] = useState(false);
  const [hasHydratedStudents, setHasHydratedStudents] = useState(false);
  const [hasHydratedQuestionBanks, setHasHydratedQuestionBanks] = useState(false);
  const [hasHydratedExams, setHasHydratedExams] = useState(false);
  const [hasHydratedExamResults, setHasHydratedExamResults] = useState(false);
  const [hasHydratedManualForms, setHasHydratedManualForms] = useState(false);
  const [hasHydratedViolations, setHasHydratedViolations] = useState(false);
  const [hasHydratedRekapMeta, setHasHydratedRekapMeta] = useState(false);
  const [hasHydratedTeacherAccounts, setHasHydratedTeacherAccounts] = useState(false);
  const [hasHydratedSchoolPreferences, setHasHydratedSchoolPreferences] = useState(false);

  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine === false : false
  );
  const [pendingOpsCount, setPendingOpsCount] = useState(0);
  const [dataSaveStatus, setDataSaveStatus] = useState<DataSyncState>('idle');
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [lastSyncNotice, setLastSyncNotice] = useState<string | null>(null);

  const bankItemsRefreshSeq = useRef(0);
  const backfillDoneSigRef = useRef<string>('');
  const allowlistSyncSigRef = useRef<string>('');
  const rejectedGoogleAuthErrorRef = useRef<string | null>(null);

  const markCloudReachable = useCallback(() => {
    setIsOffline(false);
    setSyncError((prev) => {
      if (!prev) return prev;
      const lower = prev.toLowerCase();
      if (
        lower.includes('offline') ||
        lower.includes('unavailable') ||
        lower.includes('network')
      ) {
        return null;
      }
      return prev;
    });
  }, []);

  const pendingOpsCountRef = useRef(0);
  const beginSync = useCallback(() => {
    pendingOpsCountRef.current += 1;
    setPendingOpsCount(pendingOpsCountRef.current);
    setDataSaveStatus('saving');
  }, []);
  const endSync = useCallback(() => {
    const next = Math.max(0, pendingOpsCountRef.current - 1);
    pendingOpsCountRef.current = next;
    setPendingOpsCount(next);
    if (next === 0) {
      setDataSaveStatus((prevStatus) => (prevStatus === 'error' ? 'error' : 'saved'));
      setLastSavedAt(Date.now());
    }
  }, []);

  const reportNonFatalSyncError = useCallback(
    (err: unknown, operationType: OperationType, path: string | null) => {
      const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: unknown }).code || '').toLowerCase()
          : '';
      // Ignore permission-denied callbacks triggered mid-teardown after auth.currentUser becomes null
      if (
        !auth.currentUser &&
        (code === 'permission-denied' ||
          msg.includes('missing or insufficient permissions') ||
          msg.includes('permission-denied'))
      ) {
        return;
      }
      if (isNetworkOrOfflineError(err)) {
        setIsOffline(true);
      }
      setDataSaveStatus('error');
      try {
        handleFirestoreError(err, operationType, path);
      } catch (wrapped) {
        setSyncError(wrapped instanceof Error ? wrapped.message : String(wrapped));
      }
    },
    []
  );

  const verifyCloudPersistence = useCallback(async (): Promise<boolean> => {
    const status = await verifyFirestoreConnection();
    setIsOffline(!status.online);
    if (status.online) {
      markCloudReachable();
    }
    return status.online;
  }, [markCloudReachable]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOnline = () => {
      void verifyCloudPersistence();
    };
    const handleOffline = () => {
      setIsOffline(true);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [verifyCloudPersistence]);

  const getSharedScopeFields = useCallback((): {
    primaryAdminEmail: string;
    sharedEmails: string[];
  } => {
    const primaryAdminEmail = truncateString(
      (systemSettings?.primaryAdminEmail || BOOTSTRAPPED_ADMIN_EMAIL).toLowerCase(),
      BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH,
      BOOTSTRAPPED_ADMIN_EMAIL
    ).toLowerCase();
    const sharedEmails = normalizeEmailList([
      primaryAdminEmail,
      user?.email,
      ...allowedAccounts.filter((a) => a.isActive).map((a) => a.email),
    ]);
    return { primaryAdminEmail, sharedEmails };
  }, [systemSettings?.primaryAdminEmail, user?.email, allowedAccounts]);

  const getQuestionKeyScopeFields = useCallback((): {
    primaryAdminEmail: string;
    sharedEmails: string[];
  } => {
    const primaryAdminEmail = truncateString(
      (systemSettings?.primaryAdminEmail || BOOTSTRAPPED_ADMIN_EMAIL).toLowerCase(),
      BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH,
      BOOTSTRAPPED_ADMIN_EMAIL
    ).toLowerCase();
    const sharedEmails = normalizeEmailList([
      primaryAdminEmail,
      ...(cloudRole !== 'Pengawas' ? [user?.email] : []),
      ...allowedAccounts
        .filter((a) => a.isActive && a.role !== 'Pengawas')
        .map((a) => a.email),
    ]);
    return { primaryAdminEmail, sharedEmails };
  }, [systemSettings?.primaryAdminEmail, user?.email, allowedAccounts, cloudRole]);

  const writeActivityLog = useCallback(
    async (
      uid: string,
      action: string,
      targetCollection: string,
      targetId: string,
      details: string
    ) => {
      const logId = sanitizeBlueprintId(
        `log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        'log'
      );
      const path = `activityLogs/${logId}`;
      const primaryEmail = truncateString(
        (systemSettings?.primaryAdminEmail || BOOTSTRAPPED_ADMIN_EMAIL).toLowerCase(),
        BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH,
        BOOTSTRAPPED_ADMIN_EMAIL
      );
      try {
        await setDoc(doc(db, 'activityLogs', logId), {
          id: logId,
          actorUid: uid,
          ownerId: uid,
          primaryAdminEmail: primaryEmail,
          action: truncateString(action, BLUEPRINT_LIMITS.MAX_LOG_ACTION_LENGTH, 'EVENT'),
          targetCollection: truncateString(
            targetCollection,
            BLUEPRINT_LIMITS.MAX_LOG_COLLECTION_LENGTH,
            'system'
          ),
          targetId: truncateString(targetId, BLUEPRINT_LIMITS.MAX_ID_LENGTH, ''),
          details: truncateString(details, BLUEPRINT_LIMITS.MAX_LOG_DETAILS_LENGTH, ''),
          createdAt: serverTimestamp(),
        });
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.CREATE, path);
      }
    },
    [systemSettings?.primaryAdminEmail, reportNonFatalSyncError]
  );

  useEffect(() => {
    const unsubscribe = subscribeAuthState(async (nextUser, anonError) => {
      setUser(nextUser);

      if (!nextUser) {
        setIsAnonymous(false);
        setAnonymousAuthError(anonError);
        setAuthError(anonError);
        setIsAllowed(false);
        setIsPrimaryAdmin(false);
        setCloudRole(null);
        setSyncError(null);
        setSystemSettings(null);
        setWebAppSettings(null);
        setAllowedAccounts([]);
        setLiveQuestions([]);
        setPrivateQuestionKeys([]);
        setLiveExams([]);
        setLiveAnswers([]);
        setLiveResults([]);
        setHasHydratedLiveQuestions(false);
        setCloudStudents([]);
        setCloudQuestionBanks([]);
        setCloudExams([]);
        setCloudExamResults([]);
        setCloudManualForms([]);
        setCloudViolations([]);
        setCloudRekapMetaMap({});
        setCloudTeacherAccounts([]);
        setCloudSchoolPreferences(null);
        setHasHydratedWebAppSettings(false);
        setHasHydratedStudents(false);
        setHasHydratedQuestionBanks(false);
        setHasHydratedExams(false);
        setHasHydratedExamResults(false);
        setHasHydratedManualForms(false);
        setHasHydratedViolations(false);
        setHasHydratedRekapMeta(false);
        setHasHydratedTeacherAccounts(false);
        setHasHydratedSchoolPreferences(false);
        setCollectionCounts({
          students: 0,
          questionBanks: 0,
          exams: 0,
          examResults: 0,
          activityLogs: 0,
          manualForms: 0,
          violations: 0,
          rekapMeta: 0,
          teacherAccounts: 0,
        });
        setIsAuthReady(true);
        return;
      }

      // Sesi Anonim Aktif (otomatis tanpa login manual)
      if (nextUser.isAnonymous || !nextUser.emailVerified || !nextUser.email) {
        setIsAnonymous(true);
        setAnonymousAuthError(null);
        setAuthError(getTeacherSessionToken() ? null : rejectedGoogleAuthErrorRef.current);
        setSyncError(null);
        setIsAllowed(false);
        setIsPrimaryAdmin(false);
        setCloudRole(null);
        setSystemSettings(null);
        setWebAppSettings(null);
        setAllowedAccounts([]);
        setPrivateQuestionKeys([]);
        setCloudStudents([]);
        setCloudQuestionBanks([]);
        setCloudExamResults([]);
        setCloudManualForms([]);
        setCloudViolations([]);
        setCloudRekapMetaMap({});
        setCloudTeacherAccounts([]);
        setCloudSchoolPreferences(null);
        setIsAuthReady(true);
        return;
      }

      setIsAnonymous(false);
      setAnonymousAuthError(null);

      const cleanEmail = nextUser.email.trim().toLowerCase();
      const safeUid = sanitizeBlueprintId(nextUser.uid, 'user');

      let adminMatch = false;
      let loadedSettings: CloudSystemSettings | null = null;

      try {
        const settingsRef = doc(db, 'systemSettings', 'primary');
        const settingsSnap = await getDoc(settingsRef);
        if (settingsSnap.exists()) {
          const data = settingsSnap.data();
          const storedAdminUid = data.updatedByUid
            ? sanitizeBlueprintId(String(data.updatedByUid), 'admin')
            : '';
          loadedSettings = {
            primaryAdminEmail: String(data.primaryAdminEmail || '').toLowerCase(),
            allowlistEnabled: Boolean(data.allowlistEnabled),
            migrationApproved: Boolean(data.migrationApproved),
            schoolName: String(data.schoolName || ''),
            ...(storedAdminUid ? { updatedByUid: storedAdminUid } : {}),
          };
          adminMatch =
            loadedSettings.primaryAdminEmail === cleanEmail &&
            (!storedAdminUid || storedAdminUid === safeUid);
        }
      } catch {
        // Non-admin -> proceed to allowlist check
      }

      if (!loadedSettings && isBootstrappedAdminEmail(cleanEmail)) {
        adminMatch = true;
        const settingsPath = 'systemSettings/primary';
        try {
          const defaultSettings = {
            id: 'primary',
            primaryAdminEmail: cleanEmail,
            allowlistEnabled: true,
            migrationApproved: false,
            schoolName: 'SoalPintar.ai School',
            updatedByUid: safeUid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          await setDoc(doc(db, 'systemSettings', 'primary'), defaultSettings);
          loadedSettings = {
            primaryAdminEmail: cleanEmail,
            allowlistEnabled: true,
            migrationApproved: false,
            schoolName: 'SoalPintar.ai School',
            updatedByUid: safeUid,
          };
        } catch (err) {
          reportNonFatalSyncError(err, OperationType.CREATE, settingsPath);
          setIsAuthReady(true);
          return;
        }
      }

      let allowlistRole: 'Guru Mapel' | 'Pengawas' | 'Admin Sekolah' | 'Admin Utama' = adminMatch
        ? 'Admin Utama'
        : 'Guru Mapel';
      let userAllowed = adminMatch;

      if (!adminMatch) {
        const allowId = emailToAllowlistId(cleanEmail);
        const allowPath = `allowedAccounts/${allowId}`;
        try {
          const allowSnap = await getDoc(doc(db, 'allowedAccounts', allowId));
          if (allowSnap.exists() && allowSnap.data()?.isActive === true) {
            userAllowed = true;
            const rawRole = allowSnap.data()?.role;
            allowlistRole =
              rawRole === 'Pengawas'
                ? 'Pengawas'
                : rawRole === 'Admin Sekolah'
                  ? 'Admin Sekolah'
                  : 'Guru Mapel';
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!msg.toLowerCase().includes('permission')) {
            reportNonFatalSyncError(err, OperationType.GET, allowPath);
          }
          userAllowed = false;
        }
      }

      if (!userAllowed) {
        if (!getTeacherSessionToken()) {
          const denyMsg = `Akses ditolak: akun Google (${cleanEmail}) belum terdaftar pada daftar izin (allowlist) Administrator Utama.`;
          rejectedGoogleAuthErrorRef.current = denyMsg;
          setAuthError(denyMsg);
        } else {
          rejectedGoogleAuthErrorRef.current = null;
          setAuthError(null);
        }
        setIsAllowed(false);
        setIsPrimaryAdmin(false);
        setCloudRole(null);
        setPrivateQuestionKeys([]);
        setIsAuthReady(true);
        clearAllManagedListeners();
        await signOut(auth);
        return;
      }

      rejectedGoogleAuthErrorRef.current = null;
      setAuthError(null);
      setSyncError(null);
      setIsPrimaryAdmin(adminMatch);
      setCloudRole(allowlistRole);
      setIsAllowed(true);
      if (loadedSettings) setSystemSettings(loadedSettings);

      const userDocPath = `users/${safeUid}`;
      const privateDocPath = `users/${safeUid}/private/info`;

      try {
        const userRef = doc(db, 'users', safeUid);
        const existingUser = await getDoc(userRef);
        if (!existingUser.exists()) {
          await setDoc(userRef, {
            uid: safeUid,
            displayName: truncateString(
              nextUser.displayName || cleanEmail.split('@')[0] || 'Guru',
              BLUEPRINT_LIMITS.MAX_DISPLAY_NAME_LENGTH,
              'Guru'
            ),
            photoURL: truncateString(
              nextUser.photoURL || '',
              BLUEPRINT_LIMITS.MAX_PHOTO_URL_LENGTH
            ),
            role: allowlistRole,
            isActive: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, userDocPath);
      }

      try {
        const privRef = doc(db, 'users', safeUid, 'private', 'info');
        const existingPriv = await getDoc(privRef);
        if (!existingPriv.exists()) {
          await setDoc(privRef, {
            uid: safeUid,
            email: truncateString(cleanEmail, BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, privateDocPath);
      }

      setIsAuthReady(true);
    });

    return () => unsubscribe();
  }, [reportNonFatalSyncError]);

  // Attach real-time onSnapshot listeners for shared live collections (works for BOTH Anonymous & Google users)
  useEffect(() => {
    if (!isAuthReady || !user || !auth.currentUser || auth.currentUser.uid !== user.uid) {
      return;
    }

    const unsubQuestions = subscribeQuestions(
      (qs) => {
        markCloudReachable();
        setLiveQuestions(qs);
        setHasHydratedLiveQuestions(true);
      },
      (err) => {
        reportNonFatalSyncError(err, OperationType.LIST, 'questions');
        setHasHydratedLiveQuestions(true);
      }
    );

    const unsubAnswers = subscribeMyAnswers(
      (ans) => {
        markCloudReachable();
        setLiveAnswers(ans);
      },
      undefined,
      (err) => {
        reportNonFatalSyncError(err, OperationType.LIST, 'answers');
      }
    );

    const canStaffListLiveResults =
      !isAnonymous && isAllowed && Boolean(user.emailVerified && user.email);
    const adminPrimaryEmail = (
      systemSettings?.primaryAdminEmail ||
      user.email ||
      BOOTSTRAPPED_ADMIN_EMAIL
    )
      .trim()
      .toLowerCase();
    const staffEmailLower = (user.email || '').trim().toLowerCase();

    const unsubResults = canStaffListLiveResults
      ? subscribeAllLiveResults(
          adminPrimaryEmail,
          isBootstrappedAdminEmail(staffEmailLower),
          (resList) => {
            markCloudReachable();
            setLiveResults(resList);
          },
          (err) => {
            reportNonFatalSyncError(err, OperationType.LIST, 'examResults');
          },
          staffEmailLower,
          isPrimaryAdmin
        )
      : subscribeMyResults(
          (resList) => {
            markCloudReachable();
            setLiveResults(resList);
          },
          (err) => {
            reportNonFatalSyncError(err, OperationType.LIST, 'examResults');
          }
        );

    let questionKeysEffectCancelled = false;
    const activeStaffUid = user.uid;
    let unsubQuestionKeys: (() => void) | null = null;
    if (canStaffListLiveResults && cloudRole && cloudRole !== 'Pengawas') {
      unsubQuestionKeys = subscribeQuestionKeys(
        {
          uid: sanitizeBlueprintId(user.uid, 'user'),
          email: staffEmailLower,
          isPrimaryAdmin,
          isBootstrappedPrimary: isBootstrappedAdminEmail(staffEmailLower),
        },
        (keys) => {
          if (questionKeysEffectCancelled) return;
          markCloudReachable();
          setPrivateQuestionKeys(keys);
        },
        (err) => {
          if (
            questionKeysEffectCancelled ||
            !auth.currentUser ||
            auth.currentUser.isAnonymous ||
            !auth.currentUser.emailVerified ||
            auth.currentUser.uid !== activeStaffUid
          ) {
            return;
          }
          reportNonFatalSyncError(err, OperationType.LIST, 'questionKeys');
        }
      );
    } else {
      setPrivateQuestionKeys([]);
    }

    let unsubPublicExams: (() => void) | null = null;
    if (isAnonymous || !isAllowed) {
      unsubPublicExams = subscribeExam(
        (examsList) => {
          markCloudReachable();
          setLiveExams(examsList);
          setHasHydratedExams(true);
        },
        (err) => {
          reportNonFatalSyncError(err, OperationType.LIST, 'exams');
          setHasHydratedExams(true);
        },
        false
      );
    }

    return () => {
      questionKeysEffectCancelled = true;
      unsubQuestions();
      unsubAnswers();
      unsubResults();
      unsubQuestionKeys?.();
      unsubPublicExams?.();
    };
  }, [
    isAuthReady,
    user,
    isAnonymous,
    isAllowed,
    isPrimaryAdmin,
    cloudRole,
    systemSettings?.primaryAdminEmail,
    markCloudReachable,
    reportNonFatalSyncError,
  ]);

  // Attach real-time onSnapshot listeners ONLY when auth is ready, verified, and allowlisted
  useEffect(() => {
    if (
      !isAuthReady ||
      !user ||
      user.isAnonymous ||
      !user.emailVerified ||
      !isAllowed ||
      !auth.currentUser ||
      auth.currentUser.isAnonymous ||
      !auth.currentUser.emailVerified ||
      auth.currentUser.uid !== user.uid
    ) {
      return;
    }

    let effectCancelled = false;
    const listenerUid = user.uid;
    const isStaleAuthTeardown = () =>
      effectCancelled ||
      !auth.currentUser ||
      auth.currentUser.isAnonymous ||
      !auth.currentUser.emailVerified ||
      auth.currentUser.uid !== listenerUid;

    const cleanEmail = (user.email || '').trim().toLowerCase();
    const unsubscribers: Array<() => void> = [];

    const subscribeMergedCollection = (
      colName: string,
      onDocs: (docs: QueryDocumentSnapshot[]) => void,
      onErr?: (err: unknown) => void
    ) => {
      const buckets: Record<string, Map<string, QueryDocumentSnapshot<DocumentData>>> = {};
      const queryEntries: Array<{ key: string; q: Query<DocumentData> }> = [
        { key: 'owned', q: query(collection(db, colName), where('ownerId', '==', user.uid)) },
        {
          key: 'shared',
          q: query(collection(db, colName), where('sharedEmails', 'array-contains', cleanEmail)),
        },
      ];
      if (isPrimaryAdmin) {
        queryEntries.push({
          key: 'admin',
          q: query(collection(db, colName), where('primaryAdminEmail', '==', cleanEmail)),
        });
      }

      const emitMerged = () => {
        if (effectCancelled) return;
        const merged = new Map<string, QueryDocumentSnapshot>();
        for (const entry of queryEntries) {
          const bucket = buckets[entry.key];
          if (!bucket) continue;
          for (const [docId, docSnap] of bucket) {
            merged.set(docId, docSnap);
          }
        }
        onDocs(Array.from(merged.values()));
      };

      for (const entry of queryEntries) {
        unsubscribers.push(
          registerProtectedListener(
            onSnapshot(
              entry.q,
              (snap) => {
                if (effectCancelled) return;
                const map = new Map<string, QueryDocumentSnapshot>();
                snap.docs.forEach((d) => map.set(d.id, d));
                buckets[entry.key] = map;
                emitMerged();
              },
              (err) => {
                if (isStaleAuthTeardown()) return;
                reportNonFatalSyncError(err, OperationType.LIST, colName);
                if (!buckets[entry.key]) {
                  buckets[entry.key] = new Map();
                }
                emitMerged();
                onErr?.(err);
              }
            )
          )
        );
      }
    };

    // 0a. Allowlist listener (Primary Admin only, strictly scoped)
    if (isPrimaryAdmin) {
      const allowQuery = query(
        collection(db, 'allowedAccounts'),
        where('primaryAdminEmail', '==', cleanEmail)
      );
      unsubscribers.push(
        registerProtectedListener(
          onSnapshot(
            allowQuery,
            (snap) => {
              if (effectCancelled) return;
              setAllowedAccounts(
                snap.docs.map((d) => {
                  const data = d.data();
                  return {
                    id: String(data.id || d.id),
                    email: String(data.email || ''),
                    displayName: String(data.displayName || ''),
                    role:
                      data.role === 'Pengawas'
                        ? 'Pengawas'
                        : data.role === 'Admin Sekolah'
                          ? 'Admin Sekolah'
                          : 'Guru Mapel',
                    isActive: Boolean(data.isActive),
                    addedByUid: String(data.addedByUid || ''),
                  };
                })
              );
            },
            (err) => {
              if (isStaleAuthTeardown()) return;
              reportNonFatalSyncError(err, OperationType.LIST, 'allowedAccounts');
            }
          )
        )
      );
    }

    // 0b. Real-time Web App Settings listener (readable by all allowlisted users across devices)
    unsubscribers.push(
      registerProtectedListener(
        onSnapshot(
          doc(db, 'webAppSettings', 'primary'),
          (snap) => {
            if (effectCancelled) return;
            markCloudReachable();
            if (snap.exists()) {
              const w = snap.data();
              setWebAppSettings({
                webAppUrl: String(w.webAppUrl || ''),
                guruName: String(w.guruName || 'Apendi Mukdor, S.Pd.'),
                shuffleQuestions: Boolean(w.shuffleQuestions),
                shuffleOptions: Boolean(w.shuffleOptions),
                customCodeGs: String(w.customCodeGs || ''),
              });
            } else {
              setWebAppSettings(null);
            }
            setHasHydratedWebAppSettings(true);
          },
          (err) => {
            if (isStaleAuthTeardown()) return;
            reportNonFatalSyncError(err, OperationType.GET, 'webAppSettings/primary');
            setHasHydratedWebAppSettings(true);
          }
        )
      )
    );

    // 0c. Real-time School Operational & UI Preferences listener
    unsubscribers.push(
      registerProtectedListener(
        onSnapshot(
          doc(db, 'schoolPreferences', 'primary'),
          (snap) => {
            if (effectCancelled) return;
            markCloudReachable();
            if (snap.exists()) {
              const d = snap.data();
              setCloudSchoolPreferences({
                dismissedLiveTokens: Array.isArray(d.dismissedLiveTokens)
                  ? d.dismissedLiveTokens.map((t: unknown) => String(t || '').trim().toUpperCase()).filter(Boolean)
                  : [],
                hiddenFormKeys: Array.isArray(d.hiddenFormKeys)
                  ? d.hiddenFormKeys.map((k: unknown) => String(k || '').trim()).filter(Boolean)
                  : [],
                ...(d.utsSchedule && typeof d.utsSchedule === 'object' ? { utsSchedule: d.utsSchedule } : {}),
                ...(d.printMeta && typeof d.printMeta === 'object' ? { printMeta: d.printMeta } : {}),
                ...(d.autoArchiveConfig && typeof d.autoArchiveConfig === 'object'
                  ? { autoArchiveConfig: d.autoArchiveConfig }
                  : {}),
                ...(typeof d.driveBackupFolderUrl === 'string'
                  ? { driveBackupFolderUrl: d.driveBackupFolderUrl }
                  : {}),
              });
            } else {
              setCloudSchoolPreferences(null);
            }
            setHasHydratedSchoolPreferences(true);
          },
          (err) => {
            if (isStaleAuthTeardown()) return;
            reportNonFatalSyncError(err, OperationType.GET, 'schoolPreferences/primary');
            setHasHydratedSchoolPreferences(true);
          }
        )
      )
    );

    // 1. Students listener (hydrates ExamParticipantRecord[])
    subscribeMergedCollection(
      'students',
      (docs) => {
        setCollectionCounts((prev) => ({ ...prev, students: docs.length }));
        const list = docs
          .map((d) => mapStudentDoc(d.id, d.data()))
          .sort((a, b) => a.name.localeCompare(b.name, 'id'));
        setCloudStudents(list);
        setHasHydratedStudents(true);
      },
      () => setHasHydratedStudents(true)
    );

    // 2. QuestionBanks listener (hydrates QuestionPackage[] + native /items subcollection; strictly Teacher/Admin only)
    if (cloudRole === 'Pengawas') {
      setCloudQuestionBanks([]);
      setCollectionCounts((prev) => ({ ...prev, questionBanks: 0 }));
      setHasHydratedQuestionBanks(true);
    } else {
    subscribeMergedCollection(
      'questionBanks',
      async (docs) => {
        setCollectionCounts((prev) => ({ ...prev, questionBanks: docs.length }));
        const seq = ++bankItemsRefreshSeq.current;

        const hydrated = await Promise.all(
          docs.map(async (d) => {
            const data = d.data();
            const safeBankId = String(data.id || d.id);
            const summaryQuestions: QuestionItem[] = Array.isArray(data.questions)
              ? data.questions.map((q: any, idx: number) => ({
                  id: String(q?.id || `q-${idx + 1}`),
                  number: Number(q?.number) || idx + 1,
                  type:
                    q?.type === 'pgk_mcma' ||
                    q?.type === 'pgk_kategori' ||
                    q?.type === 'isian' ||
                    q?.type === 'uraian'
                      ? q.type
                      : 'pilihan_ganda',
                  stimulus: '',
                  question: String(q?.question || ''),
                  options: [],
                  correctAnswer: String(q?.correctAnswer || ''),
                  explanation: '',
                  cognitiveLevel: 'C2',
                  points: Number(q?.points) || 10,
                }))
              : [];

            let fullQuestions: QuestionItem[] = summaryQuestions;
            try {
              const itemsCol = collection(db, 'questionBanks', safeBankId, 'items');
              let itemDocs: QueryDocumentSnapshot[] = [];
              const map = new Map<string, QueryDocumentSnapshot>();
              const [ownedSnap, sharedSnap] = await Promise.allSettled([
                getDocs(query(itemsCol, where('ownerId', '==', user.uid))),
                getDocs(query(itemsCol, where('sharedEmails', 'array-contains', cleanEmail))),
              ]);
              if (ownedSnap.status === 'fulfilled') {
                ownedSnap.value.docs.forEach((docSnap) => map.set(docSnap.id, docSnap));
              }
              if (sharedSnap.status === 'fulfilled') {
                sharedSnap.value.docs.forEach((docSnap) => map.set(docSnap.id, docSnap));
              }
              if (isPrimaryAdmin) {
                try {
                  const adminSnap = await getDocs(
                    query(itemsCol, where('primaryAdminEmail', '==', cleanEmail))
                  );
                  adminSnap.docs.forEach((docSnap) => map.set(docSnap.id, docSnap));
                } catch {
                  // Ignore optional fallback query
                }
              }
              itemDocs = Array.from(map.values());

              if (itemDocs.length > 0) {
                fullQuestions = itemDocs
                  .map((itemDoc) => {
                    const qData = itemDoc.data();
                    const categoryLabels = Array.isArray(qData.categoryLabels)
                      ? qData.categoryLabels.map(String).filter(Boolean)
                      : undefined;
                    const statements = Array.isArray(qData.statements)
                      ? qData.statements
                          .filter((st: any) => Boolean(st && typeof st === 'object'))
                          .map((st: any, sIdx: number) => ({
                            id: String(st.id || `st-${sIdx + 1}`),
                            text: String(st.text || ''),
                            correctCategory: String(st.correctCategory || ''),
                          }))
                      : undefined;
                    return {
                      id: String(qData.id || itemDoc.id),
                      number: Number(qData.number) || 1,
                      type:
                        qData.type === 'pgk_mcma' ||
                        qData.type === 'pgk_kategori' ||
                        qData.type === 'isian' ||
                        qData.type === 'uraian'
                          ? qData.type
                          : 'pilihan_ganda',
                      stimulus: qData.stimulus ? String(qData.stimulus) : '',
                      question: String(qData.question || ''),
                      options: Array.isArray(qData.options)
                        ? qData.options.map((o: any, oIdx: number) => ({
                            key: String(o?.key || String.fromCharCode(65 + oIdx)),
                            text: String(o?.text || ''),
                          }))
                        : [],
                      ...(categoryLabels && categoryLabels.length > 0 ? { categoryLabels } : {}),
                      ...(statements && statements.length > 0 ? { statements } : {}),
                      correctAnswer: String(qData.correctAnswer || ''),
                      explanation: String(qData.explanation || ''),
                      cognitiveLevel: String(qData.cognitiveLevel || 'C2'),
                      points: Number(qData.points) || 10,
                    } as QuestionItem;
                  })
                  .sort((a, b) => a.number - b.number);
              }
            } catch {
              // Keep summary questions fallback if subcollection hasn't been created yet
            }

            const createdIso = timestampToIso(data.createdAt, new Date().toISOString());
            return {
              id: safeBankId,
              title: String(data.title || 'Paket Soal'),
              subject: String(data.subject || 'Umum'),
              grade: String(data.grade || 'SMP'),
              topic: String(data.topic || ''),
              createdAt: createdIso,
              questions: fullQuestions,
              googleFormUrl: String(data.googleFormUrl || ''),
              googleFormEditUrl: String(data.googleFormEditUrl || ''),
              driveFolderUrl: String(data.driveFolderUrl || 'https://drive.google.com'),
              formId: String(data.formId || ''),
              batchCode: String(data.batchCode || ''),
              ...(typeof data.optionCount === 'number' ? { optionCount: data.optionCount } : {}),
              status: String(data.status || 'draft'),
            } as QuestionPackage;
          })
        );

        if (effectCancelled || seq !== bankItemsRefreshSeq.current) return;
        hydrated.sort(
          (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)
        );
        setCloudQuestionBanks(hydrated);
        setHasHydratedQuestionBanks(true);
      },
      () => setHasHydratedQuestionBanks(true)
    );
    }

    // 3. Exams listener (hydrates ManagedTokenEntry[]; enriches edit/Drive URLs from private/adminMeta for Teacher/Admin)
    subscribeMergedCollection(
      'exams',
      (docs) => {
        setCollectionCounts((prev) => ({ ...prev, exams: docs.length }));
        const list: ManagedTokenEntry[] = docs
          .map((d) => {
            const data = d.data();
            const isStaffAdminOrTeacher = cloudRole !== 'Pengawas';
            return {
              token: String(data.token || d.id).trim().toUpperCase(),
              label: String(data.label || 'ASAS'),
              quizTitle: String(data.quizTitle || 'Ujian CBT'),
              subject: String(data.subject || 'Umum'),
              grade: String(data.grade || 'SMP'),
              totalQuestions: Math.max(0, Number(data.totalQuestions) || 0),
              durationMinutes: Number.isFinite(Number(data.durationMinutes))
                ? Number(data.durationMinutes)
                : 90,
              googleFormUrl: String(data.googleFormUrl || ''),
              googleFormEditUrl: isStaffAdminOrTeacher ? String(data.googleFormEditUrl || '') : '',
              driveFolderUrl: isStaffAdminOrTeacher
                ? String(data.driveFolderUrl || 'https://drive.google.com')
                : '',
              maxViolations: Math.max(1, Number(data.maxViolations) || 3),
              expiryDateTime: String(data.expiryDateTime || ''),
              waitingRoomEnabled: Boolean(data.waitingRoomEnabled),
              isExamStarted: data.isExamStarted !== false,
              isActive: data.isActive !== false,
              finalScorePolicy:
                data.finalScorePolicy === 'latest' || data.finalScorePolicy === 'first'
                  ? data.finalScorePolicy
                  : 'highest',
              createdAt: timestampToMillis(data.createdAt, Date.now()),
            };
          })
          .sort((a, b) => b.createdAt - a.createdAt);

        setCloudExams(list);
        setLiveExams(
          list.map((e) => ({
            ...e,
            examId: e.token,
            title: e.quizTitle,
            duration: e.durationMinutes ?? 90,
            status: e.isActive === false ? ('finished' as const) : ('active' as const),
          }))
        );
        setHasHydratedExams(true);

        if (cloudRole !== 'Pengawas' && list.length > 0) {
          void Promise.allSettled(
            list.map(async (entry) => {
              const privSnap = await getDoc(doc(db, 'exams', entry.token, 'private', 'adminMeta'));
              if (!privSnap.exists()) return null;
              const pData = privSnap.data() || {};
              return {
                token: entry.token,
                googleFormEditUrl: String(pData.googleFormEditUrl || ''),
                driveFolderUrl: String(pData.driveFolderUrl || ''),
              };
            })
          ).then((results) => {
            if (effectCancelled) return;
            const overrides = new Map<string, { googleFormEditUrl: string; driveFolderUrl: string }>();
            for (const r of results) {
              if (r.status === 'fulfilled' && r.value) {
                overrides.set(r.value.token, r.value);
              }
            }
            if (overrides.size === 0) return;
            setCloudExams((prev) =>
              prev.map((item) => {
                const ov = overrides.get(item.token);
                if (!ov) return item;
                return {
                  ...item,
                  googleFormEditUrl: ov.googleFormEditUrl || item.googleFormEditUrl,
                  driveFolderUrl: ov.driveFolderUrl || item.driveFolderUrl,
                };
              })
            );
          });
        }
      },
      () => setHasHydratedExams(true)
    );

    // 4. ExamResults listener (hydrates StudentScoreRecord[])
    subscribeMergedCollection(
      'examResults',
      (docs) => {
        setCollectionCounts((prev) => ({ ...prev, examResults: docs.length }));
        const list: StudentScoreRecord[] = docs
          .map((d) => {
            const data = d.data();
            const subTs = Number(data.submittedTimestamp);
            return {
              id: String(data.id || d.id),
              studentName: String(data.studentName || 'Siswa'),
              nisn: String(data.nisn || '-'),
              kelas: String(data.kelas || '-'),
              token: String(data.token || data.examId || 'CBT'),
              score: Number(data.score) || 0,
              maxScore: Number(data.maxScore) || 100,
              percentage: Number(data.percentage) || 0,
              statusKetuntasan:
                data.statusKetuntasan === 'Tuntas' ? ('Tuntas' as const) : ('Belum Tuntas' as const),
              submittedAt: String(data.submittedAt || '-'),
              violations: Number(data.violations) || 0,
              ...(data.absen ? { absen: String(data.absen) } : {}),
              ...(data.email ? { email: String(data.email) } : {}),
              ...(data.uid ? { uid: String(data.uid) } : {}),
              ...(data.formId ? { formId: String(data.formId) } : {}),
              ...(data.formTitle ? { formTitle: String(data.formTitle) } : {}),
              ...(Number.isFinite(Number(data.attemptNumber)) && Number(data.attemptNumber) >= 1
                ? { attemptNumber: Math.round(Number(data.attemptNumber)) }
                : {}),
              ...(data.attemptId ? { attemptId: String(data.attemptId) } : {}),
              ...(data.idempotencyKey ? { idempotencyKey: String(data.idempotencyKey) } : {}),
              ...(data.finalScorePolicy === 'highest' ||
              data.finalScorePolicy === 'latest' ||
              data.finalScorePolicy === 'first'
                ? { finalScorePolicy: data.finalScorePolicy }
                : {}),
              ...(typeof data.isEffectiveResult === 'boolean'
                ? { isEffectiveResult: data.isEffectiveResult }
                : {}),
              sourceCollection: String(data.sourceCollection || 'examResults'),
              ...(typeof data.gradedOnServer === 'boolean'
                ? { gradedOnServer: data.gradedOnServer }
                : {}),
              ...(data.gradingSignature ? { gradingSignature: String(data.gradingSignature) } : {}),
              ...(Number.isFinite(subTs) && subTs > 0
                ? { submittedTimestamp: subTs }
                : { submittedTimestamp: timestampToMillis(data.createdAt, Date.now()) }),
            };
          })
          .sort(
            (a, b) => (Number(b.submittedTimestamp) || 0) - (Number(a.submittedTimestamp) || 0)
          );
        setCloudExamResults(list);
        setHasHydratedExamResults(true);
      },
      () => setHasHydratedExamResults(true)
    );

    // 5. ManualForms listener (Strictly Teacher/Admin only — Pengawas blocked)
    if (cloudRole === 'Pengawas') {
      setCloudManualForms([]);
      setCollectionCounts((prev) => ({ ...prev, manualForms: 0 }));
      setHasHydratedManualForms(true);
    } else {
      subscribeMergedCollection(
        'manualForms',
        (docs) => {
          setCollectionCounts((prev) => ({ ...prev, manualForms: docs.length }));
          const list: OutboxManualFormEntry[] = docs
            .map((d) => {
              const data = d.data();
              return {
                id: String(data.id || d.id),
                label: String(data.label || 'Google Form Kuis'),
                url: String(data.url || ''),
                createdAt: timestampToIso(data.createdAt, new Date().toISOString()),
                timeAgo: String(data.timeAgo || 'Tersinkron Cloud'),
              };
            })
            .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
          setCloudManualForms(list);
          setHasHydratedManualForms(true);
        },
        () => setHasHydratedManualForms(true)
      );
    }

    // 6. Violations listener
    subscribeMergedCollection(
      'violations',
      (docs) => {
        setCollectionCounts((prev) => ({ ...prev, violations: docs.length }));
        const list: StudentViolationLog[] = docs
          .map((d) => {
            const data = d.data();
            return {
              id: String(data.id || d.id),
              studentId: String(data.studentId || data.nisn || d.id),
              studentName: String(data.studentName || 'Siswa'),
              nisn: String(data.nisn || '-'),
              kelas: String(data.kelas || '-'),
              token: String(data.token || '-'),
              ...(data.roomTitle ? { roomTitle: String(data.roomTitle) } : {}),
              ...(typeof data.isBlocked === 'boolean' ? { isBlocked: data.isBlocked } : {}),
              timestamp: Number(data.timestamp) || timestampToMillis(data.createdAt, Date.now()),
              type: (data.type || 'Pindah Tab') as StudentViolationLog['type'],
              penaltySeconds: Number(data.penaltySeconds) || 10,
            };
          })
          .sort((a, b) => b.timestamp - a.timestamp);
        setCloudViolations(list);
        setHasHydratedViolations(true);
      },
      () => setHasHydratedViolations(true)
    );

    // 7. RekapMeta listener (Strictly Teacher/Admin only — Pengawas blocked)
    if (cloudRole === 'Pengawas') {
      setCloudRekapMetaMap({});
      setCollectionCounts((prev) => ({ ...prev, rekapMeta: 0 }));
      setHasHydratedRekapMeta(true);
    } else {
      subscribeMergedCollection(
        'rekapMeta',
        (docs) => {
          setCollectionCounts((prev) => ({ ...prev, rekapMeta: docs.length }));
          const nextMap: CloudRekapMetaMap = {};
          for (const d of docs) {
            const data = d.data();
            const key = String(data.metaKey || d.id);
            nextMap[key] = {
              ...(data.formId ? { formId: String(data.formId) } : {}),
              ...(data.editUrl ? { editUrl: String(data.editUrl) } : {}),
              ...(data.title ? { title: String(data.title) } : {}),
              ...(typeof data.lastSyncedAt === 'number' ? { lastSyncedAt: data.lastSyncedAt } : {}),
              ...(typeof data.maxScore === 'number' ? { maxScore: data.maxScore } : {}),
              ...(typeof data.shuffleQuestions === 'boolean'
                ? { shuffleQuestions: data.shuffleQuestions }
                : {}),
              ...(typeof data.shuffleOptions === 'boolean'
                ? { shuffleOptions: data.shuffleOptions }
                : {}),
              ...(Array.isArray(data.items) ? { items: data.items } : {}),
            };
          }
          setCloudRekapMetaMap(nextMap);
          setHasHydratedRekapMeta(true);
        },
        () => setHasHydratedRekapMeta(true)
      );
    }

    // 8. TeacherAccounts (Non-secret directory) listener
    subscribeMergedCollection(
      'teacherAccounts',
      (docs) => {
        setCollectionCounts((prev) => ({ ...prev, teacherAccounts: docs.length }));
        const list: TeacherAccount[] = docs
          .map((d) => {
            const data = d.data();
            const isActive = data.status !== 'Nonaktif' && data.isActive !== false;
            return {
              id: String(data.id || d.id),
              name: String(data.name || ''),
              email: String(data.email || '').toLowerCase(),
              subject: String(data.subject || ''),
              school: String(data.school || ''),
              role:
                data.role === 'Admin Sekolah' || data.role === 'Pengawas'
                  ? data.role
                  : 'Guru Mapel',
              status: isActive ? ('Aktif' as const) : ('Nonaktif' as const),
              isActive,
              createdAt: timestampToIso(data.createdAt, new Date().toISOString()),
              source: data.source === 'portal_daftar' ? ('portal_daftar' as const) : ('pengaturan' as const),
            };
          })
          .filter((t) => Boolean(t.email && t.name))
          .sort((a, b) => a.name.localeCompare(b.name, 'id'));
        setCloudTeacherAccounts(list);
        setHasHydratedTeacherAccounts(true);
      },
      () => setHasHydratedTeacherAccounts(true)
    );

    // 9. ActivityLogs count + sanitized snapshot listener
    subscribeMergedCollection('activityLogs', (docs) => {
      setCollectionCounts((prev) => ({ ...prev, activityLogs: docs.length }));
      const mappedLogs: CloudActivityLogEntry[] = docs
        .map((d) => {
          const data = d.data() || {};
          const createdTs =
            typeof data.createdAt?.toDate === 'function'
              ? data.createdAt.toDate().toISOString()
              : typeof data.createdAt === 'string'
                ? data.createdAt
                : '';
          return {
            id: String(data.id || d.id),
            ...(typeof data.actorUid === 'string' ? { actorUid: data.actorUid } : {}),
            action: String(data.action || 'EVENT'),
            targetCollection: String(data.targetCollection || ''),
            targetId: String(data.targetId || ''),
            details: String(data.details || ''),
            createdAt: createdTs,
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 500);
      setCloudActivityLogs(mappedLogs);
    });

    return () => {
      effectCancelled = true;
      unsubscribers.forEach((unsub) => unsub());
    };
  }, [isAuthReady, user, isAllowed, isPrimaryAdmin, cloudRole, markCloudReachable, reportNonFatalSyncError]);

  // Background backfill: Primary Admin keeps sharedEmails & primaryAdminEmail synchronized across all school docs (strictly scoped)
  useEffect(() => {
    if (!isAuthReady || !user || !user.emailVerified || !isPrimaryAdmin) return;
    const { primaryAdminEmail, sharedEmails } = getSharedScopeFields();
    const { sharedEmails: keySharedEmails } = getQuestionKeyScopeFields();
    const sig = `${user.uid}|${primaryAdminEmail}|${sharedEmails.join(',')}|${keySharedEmails.join(',')}`;
    if (backfillDoneSigRef.current === sig) return;
    backfillDoneSigRef.current = sig;

    let cancelled = false;
    (async () => {
      const targetCollections = [
        'students',
        'questionBanks',
        'exams',
        'examResults',
        'manualForms',
        'violations',
        'rekapMeta',
        'teacherAccounts',
      ] as const;

      for (const colName of targetCollections) {
        if (cancelled) return;
        const targetSharedEmails =
          colName === 'questionBanks' || colName === 'manualForms' || colName === 'rekapMeta'
            ? keySharedEmails
            : sharedEmails;
        try {
          const seenDocs = new Map<string, QueryDocumentSnapshot>();
          const [ownedSnap, adminSnap] = await Promise.allSettled([
            getDocs(query(collection(db, colName), where('ownerId', '==', user.uid))),
            getDocs(query(collection(db, colName), where('primaryAdminEmail', '==', primaryAdminEmail))),
          ]);
          if (ownedSnap.status === 'fulfilled') ownedSnap.value.docs.forEach((d) => seenDocs.set(d.id, d));
          if (adminSnap.status === 'fulfilled') adminSnap.value.docs.forEach((d) => seenDocs.set(d.id, d));

          for (const d of seenDocs.values()) {
            if (cancelled) return;
            const data = d.data();
            // Server-graded examResults are immutable from client browsers per firestore.rules
            if (colName === 'examResults' && data.gradedOnServer === true) continue;
            const needsPrimary = data.primaryAdminEmail !== primaryAdminEmail;
            const needsShared = !arraysEqual(data.sharedEmails, targetSharedEmails);
            if (!needsPrimary && !needsShared) continue;

            const updatePayload: Record<string, any> = {
              primaryAdminEmail,
              sharedEmails: targetSharedEmails,
            };
            if (colName !== 'examResults') {
              updatePayload.updatedAt = serverTimestamp();
            }
            try {
              await updateDoc(d.ref, updatePayload);
            } catch {
              // Ignore single doc skip on partial mismatch
            }

            if (colName === 'questionBanks') {
              try {
                const itemsCol = collection(db, 'questionBanks', d.id, 'items');
                const itemSeen = new Map<string, QueryDocumentSnapshot>();
                const [iOwned, iAdmin] = await Promise.allSettled([
                  getDocs(query(itemsCol, where('ownerId', '==', user.uid))),
                  getDocs(query(itemsCol, where('primaryAdminEmail', '==', primaryAdminEmail))),
                ]);
                if (iOwned.status === 'fulfilled') iOwned.value.docs.forEach((docSnap) => itemSeen.set(docSnap.id, docSnap));
                if (iAdmin.status === 'fulfilled') iAdmin.value.docs.forEach((docSnap) => itemSeen.set(docSnap.id, docSnap));
                for (const itemDoc of itemSeen.values()) {
                  if (cancelled) return;
                  const iData = itemDoc.data();
                  if (
                    iData.primaryAdminEmail !== primaryAdminEmail ||
                    !arraysEqual(iData.sharedEmails, keySharedEmails)
                  ) {
                    await updateDoc(itemDoc.ref, {
                      primaryAdminEmail,
                      sharedEmails: keySharedEmails,
                      updatedAt: serverTimestamp(),
                    }).catch(() => {});
                  }
                }
              } catch {
                // Ignore items backfill failure
              }
            }
          }
        } catch {
          // Non-fatal scoped backfill skip
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isAuthReady, user, isPrimaryAdmin, getSharedScopeFields, getQuestionKeyScopeFields]);

  // Sinkronkan allowlist & primaryAdminEmail ke backend Express agar kedua jalur autentikasi konsisten
  useEffect(() => {
    if (!isAuthReady || !user || !user.emailVerified || !isPrimaryAdmin) return;
    if (!systemSettings && allowedAccounts.length === 0) return;
    const primaryEmail = (
      systemSettings?.primaryAdminEmail ||
      user.email ||
      BOOTSTRAPPED_ADMIN_EMAIL
    )
      .trim()
      .toLowerCase();
    const payload = {
      primaryAdminEmail: primaryEmail,
      allowlistEnabled: systemSettings?.allowlistEnabled ?? true,
      accounts: allowedAccounts.map((a) => ({
        id: a.id,
        email: a.email,
        displayName: a.displayName,
        role: a.role,
        isActive: a.isActive,
      })),
    };
    const sig = JSON.stringify(payload);
    if (allowlistSyncSigRef.current === sig) return;
    allowlistSyncSigRef.current = sig;

    let cancelled = false;
    (async () => {
      try {
        const idToken = await user.getIdToken();
        if (cancelled || !idToken) return;
        const res = await fetch('/api/auth/allowlist-sync', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
            'X-Requested-With': 'SoalPintar',
          },
          credentials: 'include',
          body: JSON.stringify(payload),
        });
        if (!res.ok && !cancelled) {
          allowlistSyncSigRef.current = '';
        }
      } catch {
        if (!cancelled) allowlistSyncSigRef.current = '';
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isAuthReady, user, isPrimaryAdmin, systemSettings, allowedAccounts]);

  const signInWithGoogle = useCallback(async (): Promise<User | null> => {
    rejectedGoogleAuthErrorRef.current = null;
    setAuthError(null);
    setSyncError(null);
    setIsSigningIn(true);
    try {
      return await signInAdminWithGoogle();
    } catch (err) {
      const msg = formatGooglePopupAuthError(err);
      setAuthError(msg);
      return null;
    } finally {
      setIsSigningIn(false);
    }
  }, []);

  const signOutFirebase = useCallback(async (): Promise<void> => {
    rejectedGoogleAuthErrorRef.current = null;
    setAuthError(null);
    setSyncError(null);
    await signOutCurrentSession();
  }, []);

  const clearAuthError = useCallback((): void => {
    rejectedGoogleAuthErrorRef.current = null;
    setAuthError(null);
  }, []);

  const submitLiveAnswer = useCallback(
    async (input: SubmitAnswerInput) => {
      beginSync();
      try {
        const res = await submitAnswer(input);
        markCloudReachable();
        setLastSyncNotice('Jawaban tersimpan secara real-time di Cloud Firestore.');
        return res;
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, 'answers');
        return {
          success: false,
          message: err instanceof Error ? err.message : 'Gagal menyimpan jawaban.',
        };
      } finally {
        endSync();
      }
    },
    [beginSync, endSync, markCloudReachable, reportNonFatalSyncError]
  );

  const saveLiveExamResult = useCallback(
    async (input: SaveExamResultInput) => {
      beginSync();
      try {
        const res = await saveExamResult({
          ...input,
          primaryAdminEmail:
            input.primaryAdminEmail ||
            systemSettings?.primaryAdminEmail ||
            BOOTSTRAPPED_ADMIN_EMAIL,
        });
        if (res.success) {
          markCloudReachable();
          setLastSyncNotice('Nilai terverifikasi tersimpan ke Cloud Firestore.');
        } else {
          setSyncError(res.message);
        }
        return res;
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.CREATE, 'examResults');
        return {
          success: false,
          message: err instanceof Error ? err.message : 'Gagal menyimpan hasil ujian.',
        };
      } finally {
        endSync();
      }
    },
    [beginSync, endSync, markCloudReachable, reportNonFatalSyncError, systemSettings?.primaryAdminEmail]
  );

  const saveLiveQuestion = useCallback(
    async (input: SaveLiveQuestionInput) => {
      beginSync();
      try {
        const scope = getSharedScopeFields();
        const keyScope = getQuestionKeyScopeFields();
        const res = await saveQuestionToCloud({
          ...input,
          primaryAdminEmail: input.primaryAdminEmail || scope.primaryAdminEmail,
          sharedEmails: input.sharedEmails || scope.sharedEmails,
          keySharedEmails: input.keySharedEmails || keyScope.sharedEmails,
        });
        if (res.success) {
          markCloudReachable();
          setLastSyncNotice('Soal bersama tersimpan ke Cloud Firestore.');
        } else {
          setSyncError(res.message);
        }
        return res;
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, 'questions');
        return {
          success: false,
          message: err instanceof Error ? err.message : 'Gagal menyimpan soal.',
        };
      } finally {
        endSync();
      }
    },
    [
      beginSync,
      endSync,
      getQuestionKeyScopeFields,
      getSharedScopeFields,
      markCloudReachable,
      reportNonFatalSyncError,
    ]
  );

  const deleteLiveQuestion = useCallback(
    async (questionId: string) => {
      beginSync();
      try {
        await deleteQuestionFromCloud(questionId);
        markCloudReachable();
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, `questions/${questionId}`);
      } finally {
        endSync();
      }
    },
    [beginSync, endSync, markCloudReachable, reportNonFatalSyncError]
  );

  const syncPackageToLiveQuestions = useCallback(
    async (pkg: QuestionPackage, examToken?: string) => {
      beginSync();
      try {
        const scope = getSharedScopeFields();
        const keyScope = getQuestionKeyScopeFields();
        const res = await syncQuestionPackageToLiveQuestions(pkg, examToken, {
          primaryAdminEmail: scope.primaryAdminEmail,
          sharedEmails: scope.sharedEmails,
          keySharedEmails: keyScope.sharedEmails,
        });
        if (res.success) {
          markCloudReachable();
        } else if (res.message) {
          setSyncError(res.message);
        }
        return res;
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, 'questions');
        return {
          success: false,
          count: 0,
          message: err instanceof Error ? err.message : 'Gagal menyinkronkan soal ke Firestore.',
        };
      } finally {
        endSync();
      }
    },
    [
      beginSync,
      endSync,
      getQuestionKeyScopeFields,
      getSharedScopeFields,
      markCloudReachable,
      reportNonFatalSyncError,
    ]
  );

  const fetchStudentResults = useCallback(async (examId?: string) => {
    return getStudentResult(examId);
  }, []);

  // Auto-sync answer keys from private questionKeys & cloudQuestionBanks to server when Guru/Admin is active (never Pengawas or stripped liveQuestions)
  useEffect(() => {
    if (!isAuthReady || !user || user.isAnonymous || !isAllowed || cloudRole === 'Pengawas') return;
    if (cloudQuestionBanks.length === 0 && privateQuestionKeys.length === 0) return;

    const bankKeyItems = cloudQuestionBanks.flatMap((pkg) =>
      (pkg.questions || []).map((q, idx) => ({
        questionId: normalizeQuestionDocId(`${pkg.id}_${q.id || `q_${idx + 1}`}`),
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
      }))
    );

    const privateKeyItems = privateQuestionKeys.map((pk) => ({
      questionId: pk.questionId,
      examId: pk.examId,
      subject: pk.subject,
      grade: pk.grade,
      number: pk.number,
      type: pk.type,
      question: pk.questionId,
      options: pk.options || [],
      categoryLabels: pk.categoryLabels || [],
      statements: pk.statements || [],
      correctAnswer: pk.correctAnswer,
      points: pk.points,
    }));

    const combinedMap = new Map<string, (typeof bankKeyItems)[number] & { examId?: string }>();
    for (const item of bankKeyItems) combinedMap.set(item.questionId, item);
    for (const item of privateKeyItems) {
      const existing = combinedMap.get(item.questionId);
      combinedMap.set(item.questionId, {
        ...item,
        question: existing?.question || item.question,
      });
    }
    const keyItems = Array.from(combinedMap.values()).filter((item) => {
      if (!Number.isFinite(Number(item.points)) || Number(item.points) <= 0) return false;
      if (item.type === 'pgk_kategori') {
        return Array.isArray(item.statements) && item.statements.length > 0 && item.statements.every((s) => Boolean(String(s?.correctCategory || '').trim()));
      }
      return Boolean(String(item.correctAnswer || '').trim());
    });

    if (keyItems.length > 0) {
      void syncQuestionsKeysToServer(keyItems).then((res) => {
        if (res.success) {
          setSyncError((prev) =>
            prev && /kunci jawaban|questionKeys|Firestore Admin SDK|HTTP 200/i.test(prev)
              ? null
              : prev
          );
        } else if (res.message) {
          setSyncError(res.message);
        }
      });
    }
  }, [isAuthReady, user, isAllowed, cloudRole, cloudQuestionBanks, privateQuestionKeys]);

  const addAllowedAccount = useCallback(
    async (input: {
      email: string;
      displayName: string;
      role: 'Guru Mapel' | 'Pengawas' | 'Admin Sekolah';
    }): Promise<{ success: boolean; message: string }> => {
      if (!user || !isPrimaryAdmin) {
        return {
          success: false,
          message: 'Hanya Administrator Utama yang dapat menambahkan daftar izin Google.',
        };
      }
      const cleanEmail = String(input.email || '').trim().toLowerCase();
      if (!cleanEmail || !cleanEmail.includes('@')) {
        return { success: false, message: 'Format email Google tidak valid.' };
      }

      const accountId = emailToAllowlistId(cleanEmail);
      const path = `allowedAccounts/${accountId}`;
      const safeUid = sanitizeBlueprintId(user.uid, 'admin');
      const { primaryAdminEmail } = getSharedScopeFields();
      const normalizedRole =
        input.role === 'Pengawas'
          ? 'Pengawas'
          : input.role === 'Admin Sekolah'
            ? 'Admin Sekolah'
            : 'Guru Mapel';

      try {
        await setDoc(doc(db, 'allowedAccounts', accountId), {
          id: accountId,
          email: truncateString(cleanEmail, BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH),
          displayName: truncateString(
            input.displayName || cleanEmail.split('@')[0],
            BLUEPRINT_LIMITS.MAX_DISPLAY_NAME_LENGTH,
            'Guru'
          ),
          role: normalizedRole,
          isActive: true,
          addedByUid: safeUid,
          primaryAdminEmail,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        const existingCloudTeacher = cloudTeacherAccountsRef.current.find(
          (ct) => ct.email.toLowerCase() === cleanEmail
        );
        if (!existingCloudTeacher) {
          const scope = getSharedScopeFields();
          const teacherRef = doc(db, 'teacherAccounts', accountId);
          const existingTeacherSnap = await getDoc(teacherRef).catch(() => null);
          if (!existingTeacherSnap || !existingTeacherSnap.exists()) {
            await setDoc(teacherRef, {
              id: accountId,
              ownerId: safeUid,
              ...scope,
              name: truncateString(
                input.displayName || cleanEmail.split('@')[0],
                BLUEPRINT_LIMITS.MAX_DISPLAY_NAME_LENGTH,
                'Guru'
              ),
              email: truncateString(cleanEmail, BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH),
              subject: '',
              school: '',
              role: normalizedRole,
              status: 'Aktif',
              isActive: true,
              source: 'pengaturan',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            }).catch(() => {});
          }
        }

        await writeActivityLog(
          safeUid,
          'ALLOWLIST_ADD',
          'allowedAccounts',
          accountId,
          `Menambahkan ${cleanEmail} (${input.role}) ke daftar izin Google.`
        );

        return {
          success: true,
          message: `Akun ${cleanEmail} berhasil ditambahkan ke daftar izin (allowlist).`,
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.CREATE, path);
        return {
          success: false,
          message: err instanceof Error ? err.message : 'Gagal menyimpan akun ke allowlist.',
        };
      }
    },
    [user, isPrimaryAdmin, getSharedScopeFields, writeActivityLog, reportNonFatalSyncError]
  );

  const toggleAllowedAccount = useCallback(
    async (accountId: string, isActive: boolean): Promise<{ success: boolean; message: string }> => {
      if (!user || !isPrimaryAdmin) {
        return { success: false, message: 'Hanya Administrator Utama yang dapat mengubah allowlist.' };
      }
      const safeId = sanitizeBlueprintId(accountId, 'acc');
      const path = `allowedAccounts/${safeId}`;
      try {
        await updateDoc(doc(db, 'allowedAccounts', safeId), {
          isActive: Boolean(isActive),
          updatedAt: serverTimestamp(),
        });
        await writeActivityLog(
          sanitizeBlueprintId(user.uid, 'admin'),
          'ALLOWLIST_TOGGLE',
          'allowedAccounts',
          safeId,
          `Status izin akun ${safeId} diubah menjadi ${isActive ? 'Aktif' : 'Nonaktif'}.`
        );
        return { success: true, message: 'Status akun allowlist berhasil diperbarui.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.UPDATE, path);
        return { success: false, message: 'Gagal memperbarui status allowlist.' };
      }
    },
    [user, isPrimaryAdmin, writeActivityLog, reportNonFatalSyncError]
  );

  const removeAllowedAccount = useCallback(
    async (accountId: string): Promise<{ success: boolean; message: string }> => {
      if (!user || !isPrimaryAdmin) {
        return { success: false, message: 'Hanya Administrator Utama yang dapat menghapus allowlist.' };
      }
      const safeId = sanitizeBlueprintId(accountId, 'acc');
      const path = `allowedAccounts/${safeId}`;
      try {
        await deleteDoc(doc(db, 'allowedAccounts', safeId));
        await writeActivityLog(
          sanitizeBlueprintId(user.uid, 'admin'),
          'ALLOWLIST_DELETE',
          'allowedAccounts',
          safeId,
          `Menghapus akun ${safeId} dari daftar izin Google.`
        );
        return { success: true, message: 'Akun berhasil dihapus dari allowlist.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, path);
        return { success: false, message: 'Gagal menghapus akun dari allowlist.' };
      }
    },
    [user, isPrimaryAdmin, writeActivityLog, reportNonFatalSyncError]
  );

  const updatePrimaryAdminSettings = useCallback(
    async (input: {
      primaryAdminEmail: string;
      schoolName: string;
      allowlistEnabled: boolean;
    }): Promise<{ success: boolean; message: string }> => {
      if (!user || !isPrimaryAdmin) {
        return {
          success: false,
          message: 'Hanya Administrator Utama yang dapat mengubah pengaturan sistem.',
        };
      }
      const lockedAdminEmail = truncateString(
        (systemSettings?.primaryAdminEmail || user.email || BOOTSTRAPPED_ADMIN_EMAIL).toLowerCase(),
        BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH,
        BOOTSTRAPPED_ADMIN_EMAIL
      ).toLowerCase();
      const requestedEmail = String(input.primaryAdminEmail || '').trim().toLowerCase();
      if (requestedEmail && requestedEmail !== lockedAdminEmail) {
        return {
          success: false,
          message:
            'Email Administrator Utama tidak dapat diubah langsung. Gunakan tombol "Migrasi Admin Utama" untuk verifikasi ulang & kepemilikan email baru.',
        };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'admin');
      const path = 'systemSettings/primary';
      const currentMigrationApproved = Boolean(systemSettings?.migrationApproved);
      try {
        await updateDoc(doc(db, 'systemSettings', 'primary'), {
          primaryAdminEmail: lockedAdminEmail,
          schoolName: truncateString(
            input.schoolName,
            BLUEPRINT_LIMITS.MAX_SCHOOL_NAME_LENGTH,
            'SoalPintar.ai School'
          ),
          allowlistEnabled: Boolean(input.allowlistEnabled),
          migrationApproved: currentMigrationApproved,
          updatedByUid: safeUid,
          updatedAt: serverTimestamp(),
        });
        setSystemSettings({
          primaryAdminEmail: lockedAdminEmail,
          schoolName: input.schoolName.trim(),
          allowlistEnabled: Boolean(input.allowlistEnabled),
          migrationApproved: currentMigrationApproved,
          updatedByUid: safeUid,
        });
        await writeActivityLog(
          safeUid,
          'UPDATE_SYSTEM_SETTINGS',
          'systemSettings',
          'primary',
          `Pengaturan sekolah Administrator Utama diperbarui (${lockedAdminEmail}).`
        );
        return {
          success: true,
          message: 'Pengaturan sekolah & Allowlist berhasil disimpan di Firestore.',
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.UPDATE, path);
        return { success: false, message: 'Gagal menyimpan pengaturan sistem.' };
      }
    },
    [
      user,
      isPrimaryAdmin,
      systemSettings?.primaryAdminEmail,
      systemSettings?.migrationApproved,
      writeActivityLog,
      reportNonFatalSyncError,
    ]
  );

  const migratePrimaryAdminAccount = useCallback(
    async (input: {
      schoolName?: string;
      confirmTransfer: boolean;
    }): Promise<{ success: boolean; message: string; newPrimaryAdminEmail?: string }> => {
      if (!user || user.isAnonymous || !user.emailVerified || !isPrimaryAdmin) {
        return {
          success: false,
          message: 'Hanya Administrator Utama yang sedang login dan terverifikasi yang dapat melakukan migrasi Admin Utama.',
        };
      }
      if (!input.confirmTransfer) {
        return {
          success: false,
          message: 'Harap centang konfirmasi pemindahan hak Administrator Utama terlebih dahulu.',
        };
      }

      const tempApp = initializeApp(
        firebaseClientOptions,
        `primaryAdminTransferVerify_${Date.now()}`
      );
      const tempAuth = getAuth(tempApp);
      try {
        const { currentAdminIdToken, targetUser, newPrimaryEmail, newAdminIdToken } =
          await runExclusivePopupOperation(async () => {
            // 1. Verifikasi ulang Admin Utama aktif saat ini agar auth_time segar
            await reauthenticateWithPopup(user, googleProvider, browserPopupRedirectResolver);
            const currToken = await user.getIdToken(true);

            // 2. Autentikasi akun Google Admin Utama baru secara terisolasi untuk membuktikan kepemilikan email
            const targetProvider = new GoogleAuthProvider();
            targetProvider.setCustomParameters({ prompt: 'select_account' });
            const targetCred = await signInWithPopup(
              tempAuth,
              targetProvider,
              browserPopupRedirectResolver
            );
            const tUser = targetCred.user;
            if (!tUser || !tUser.email || !tUser.emailVerified) {
              throw new Error('Akun Google Admin Utama baru harus memiliki email terverifikasi.');
            }
            const nextEmail = tUser.email.trim().toLowerCase();
            if (nextEmail === (user.email || '').trim().toLowerCase()) {
              throw new Error('Silakan pilih akun Google berbeda sebagai Administrator Utama baru.');
            }
            const nextToken = await tUser.getIdToken(true);
            return {
              currentAdminIdToken: currToken,
              targetUser: tUser,
              newPrimaryEmail: nextEmail,
              newAdminIdToken: nextToken,
            };
          });

        if (!targetUser) {
          return {
            success: false,
            message: 'Autentikasi akun Google Admin Utama baru dibatalkan.',
          };
        }

        // 3. Jalankan migrasi atomik pada backend + transaksi Firestore dua fase
        const res = await fetch('/api/auth/migrate-primary-admin', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${currentAdminIdToken}`,
            'X-Requested-With': 'SoalPintar',
          },
          credentials: 'include',
          body: JSON.stringify({
            currentAdminIdToken,
            newAdminIdToken,
            newPrimaryAdminEmail: newPrimaryEmail,
            schoolName:
              String(input.schoolName || systemSettings?.schoolName || 'SMPN 1 Pabedilan').trim(),
            confirmTransfer: true,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.success) {
          return {
            success: false,
            message:
              typeof data?.message === 'string' && data.message
                ? data.message
                : 'Migrasi Administrator Utama gagal dilakukan.',
          };
        }

        // 4. Bersihkan sesi lama di klien dan arahkan login ulang dengan akun baru
        setTeacherSessionToken(null);
        await signOutCurrentSession();
        return {
          success: true,
          newPrimaryAdminEmail: String(data.primaryAdminEmail || newPrimaryEmail),
          message:
            typeof data.message === 'string' && data.message
              ? data.message
              : `Administrator Utama berhasil dipindahkan ke ${newPrimaryEmail}. Silakan masuk kembali dengan akun Google baru.`,
        };
      } catch (err) {
        const msg = formatGooglePopupAuthError(err);
        return { success: false, message: msg };
      } finally {
        await signOut(tempAuth).catch(() => {});
        await deleteApp(tempApp).catch(() => {});
      }
    },
    [user, isPrimaryAdmin, systemSettings?.schoolName]
  );

  const syncWebAppSettingsToCloud = useCallback(
    async (
      input: CloudWebAppSettings
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isPrimaryAdmin) {
        return {
          success: false,
          skipped: true,
          message: 'Hanya Administrator Utama Firebase yang dapat menyinkronkan Setting Web App ke cloud.',
        };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'admin');
      const path = 'webAppSettings/primary';
      const coreFields = {
        webAppUrl: truncateString(input.webAppUrl || '', BLUEPRINT_LIMITS.MAX_URL_LENGTH, ''),
        guruName: truncateString(
          input.guruName || 'Guru',
          BLUEPRINT_LIMITS.MAX_DISPLAY_NAME_LENGTH,
          'Guru'
        ),
        shuffleQuestions: Boolean(input.shuffleQuestions),
        shuffleOptions: Boolean(input.shuffleOptions),
        customCodeGs: String(input.customCodeGs || '').slice(0, BLUEPRINT_LIMITS.MAX_CODE_GS_LENGTH),
        updatedByUid: safeUid,
      };
      beginSync();
      try {
        const ref = doc(db, 'webAppSettings', 'primary');
        const existing = await getDoc(ref);
        if (existing.exists()) {
          await updateDoc(ref, {
            ...coreFields,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(ref, {
            id: 'primary',
            ownerId: safeUid,
            ...coreFields,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        setWebAppSettings({
          webAppUrl: coreFields.webAppUrl,
          guruName: coreFields.guruName,
          shuffleQuestions: coreFields.shuffleQuestions,
          shuffleOptions: coreFields.shuffleOptions,
          customCodeGs: coreFields.customCodeGs,
        });
        return {
          success: true,
          message: 'Setting Web App (Code.gs) tersimpan permanen di Cloud Firestore.',
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, path);
        return { success: false, message: 'Gagal menyimpan Setting Web App ke Cloud Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isPrimaryAdmin, beginSync, endSync, reportNonFatalSyncError]
  );

  const ensureExamDocForToken = useCallback(
    async (
      rawToken: string,
      safeUid: string,
      fallbackExam?: ManagedTokenEntry | ExamTokenConfig
    ): Promise<string> => {
      const safeToken = sanitizeBlueprintToken(rawToken || 'CBT');
      const examRef = doc(db, 'exams', safeToken);
      const existingSnap = await getDoc(examRef);
      if (existingSnap.exists()) {
        return safeToken;
      }

      const isManaged = Boolean(fallbackExam && 'quizTitle' in fallbackExam);
      const quizTitle = isManaged
        ? (fallbackExam as ManagedTokenEntry).quizTitle
        : (fallbackExam as ExamTokenConfig | undefined)?.title || `Ujian ${safeToken}`;
      const isActive = fallbackExam ? fallbackExam.isActive !== false : true;
      const isExamStarted = fallbackExam ? fallbackExam.isExamStarted !== false : true;
      const status: 'scheduled' | 'active' = isActive && isExamStarted ? 'active' : 'scheduled';
      const scope = getSharedScopeFields();

      await setDoc(examRef, {
        token: safeToken,
        ownerId: safeUid,
        ...scope,
        quizTitle: truncateString(quizTitle, BLUEPRINT_LIMITS.MAX_TITLE_LENGTH, `Ujian ${safeToken}`),
        subject: truncateString(fallbackExam?.subject || 'Umum', BLUEPRINT_LIMITS.MAX_SUBJECT_LENGTH, 'Umum'),
        grade: truncateString(fallbackExam?.grade || 'SMP', BLUEPRINT_LIMITS.MAX_GRADE_LENGTH, 'SMP'),
        totalQuestions: Math.min(500, Math.max(0, Math.round(Number(fallbackExam?.totalQuestions) || 0))),
        durationMinutes: Math.min(
          600,
          Math.max(0, Math.round(Number(fallbackExam?.durationMinutes ?? 90) || 0))
        ),
        maxViolations: Math.min(50, Math.max(1, Math.round(Number(fallbackExam?.maxViolations) || 3))),
        waitingRoomEnabled: Boolean(fallbackExam?.waitingRoomEnabled),
        isExamStarted,
        isActive,
        status,
        expiryDateTime: truncateString(
          fallbackExam?.expiryDateTime || '',
          BLUEPRINT_LIMITS.MAX_TIMESTAMP_TEXT_LENGTH,
          ''
        ),
        label: truncateString(
          isManaged ? (fallbackExam as ManagedTokenEntry).label : 'ASAS',
          60,
          'ASAS'
        ),
        googleFormUrl: truncateString(
          fallbackExam?.googleFormUrl || '',
          BLUEPRINT_LIMITS.MAX_URL_LENGTH,
          ''
        ),
        googleFormEditUrl: '',
        driveFolderUrl: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const editUrl = truncateString(fallbackExam?.googleFormEditUrl || '', BLUEPRINT_LIMITS.MAX_URL_LENGTH, '');
      const driveUrl = truncateString(fallbackExam?.driveFolderUrl || '', BLUEPRINT_LIMITS.MAX_URL_LENGTH, '');
      if (editUrl || driveUrl) {
        const keyScope = getQuestionKeyScopeFields();
        await setDoc(doc(db, 'exams', safeToken, 'private', 'adminMeta'), {
          id: 'adminMeta',
          examId: safeToken,
          ownerId: safeUid,
          ...keyScope,
          googleFormEditUrl: editUrl,
          driveFolderUrl: driveUrl,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
      return safeToken;
    },
    [getSharedScopeFields, getQuestionKeyScopeFields]
  );

  // ---------------- STUDENTS ----------------

  const syncStudentToCloud = useCallback(
    async (
      student: ExamParticipantRecord
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return {
          success: false,
          skipped: true,
          message: 'Firebase belum login; menunggu sinkronisasi cloud.',
        };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeId = sanitizeBlueprintId(student.id, 'stu');
      const path = `students/${safeId}`;
      const payloadCore = buildStudentPayloadCore(student);
      const scope = getSharedScopeFields();

      beginSync();
      try {
        const ref = doc(db, 'students', safeId);
        const existing = await getDoc(ref);
        if (existing.exists()) {
          await updateDoc(ref, {
            ...payloadCore,
            ...(isPrimaryAdmin ? scope : {}),
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(ref, {
            id: safeId,
            ownerId: safeUid,
            ...scope,
            ...payloadCore,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        await writeActivityLog(
          safeUid,
          existing.exists() ? 'STUDENT_UPDATE' : 'STUDENT_CREATE',
          'students',
          safeId,
          `Data peserta "${payloadCore.name}" (${payloadCore.kelas}) disimpan ke Firestore.`
        );
        const msg = `Peserta "${payloadCore.name}" tersimpan ke Cloud Firestore.`;
        setLastSyncNotice(msg);
        return { success: true, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, path);
        return { success: false, message: 'Gagal menyimpan data siswa ke Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, isPrimaryAdmin, getSharedScopeFields, writeActivityLog, beginSync, endSync, reportNonFatalSyncError]
  );

  const syncStudentsBatchToCloud = useCallback(
    async (
      students: ExamParticipantRecord[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || students.length === 0) {
        return {
          success: false,
          skipped: true,
          count: 0,
          message: 'Firebase belum login atau daftar siswa kosong.',
        };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const scope = getSharedScopeFields();
      let savedCount = 0;
      beginSync();
      try {
        for (const student of students) {
          const safeId = sanitizeBlueprintId(student.id, 'stu');
          const ref = doc(db, 'students', safeId);
          const payloadCore = buildStudentPayloadCore(student);
          const existing = await getDoc(ref);
          if (existing.exists()) {
            await updateDoc(ref, {
              ...payloadCore,
              ...(isPrimaryAdmin ? scope : {}),
              updatedAt: serverTimestamp(),
            });
          } else {
            await setDoc(ref, {
              id: safeId,
              ownerId: safeUid,
              ...scope,
              ...payloadCore,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
          savedCount++;
        }

        await writeActivityLog(
          safeUid,
          'STUDENT_IMPORT',
          'students',
          `batch_${Date.now()}`,
          `Sinkronisasi ${savedCount} peserta ke Cloud Firestore.`
        );
        const msg = `${savedCount} peserta tersimpan ke Cloud Firestore.`;
        setLastSyncNotice(msg);
        return { success: true, count: savedCount, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, 'students');
        return {
          success: false,
          count: savedCount,
          message: 'Gagal menyimpan batch siswa ke Firestore.',
        };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, isPrimaryAdmin, getSharedScopeFields, writeActivityLog, beginSync, endSync, reportNonFatalSyncError]
  );

  const deleteStudentFromCloud = useCallback(
    async (
      studentId: string
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, message: 'Firebase belum login.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeId = sanitizeBlueprintId(studentId, 'stu');
      const path = `students/${safeId}`;
      beginSync();
      try {
        await deleteDoc(doc(db, 'students', safeId));
        await writeActivityLog(
          safeUid,
          'STUDENT_DELETE',
          'students',
          safeId,
          `Peserta ${safeId} dihapus dari Cloud Firestore.`
        );
        return { success: true, message: 'Peserta dihapus dari Cloud Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, path);
        return { success: false, message: 'Gagal menghapus data siswa dari Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, writeActivityLog, beginSync, endSync, reportNonFatalSyncError]
  );

  const clearStudentsInCloud = useCallback(
    async (
      ids?: string[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, count: 0, message: 'Firebase belum login.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const targetIds =
        ids && ids.length > 0
          ? ids.map((id) => sanitizeBlueprintId(id, 'stu'))
          : cloudStudents.map((s) => sanitizeBlueprintId(s.id, 'stu'));
      if (targetIds.length === 0) {
        return { success: true, count: 0, message: 'Data siswa di Firestore sudah kosong.' };
      }
      beginSync();
      let deleted = 0;
      try {
        for (const id of targetIds) {
          await deleteDoc(doc(db, 'students', id));
          deleted++;
        }
        await writeActivityLog(
          safeUid,
          'STUDENT_CLEAR',
          'students',
          'bulk_clear',
          `Menghapus ${deleted} data peserta dari Cloud Firestore.`
        );
        return {
          success: true,
          count: deleted,
          message: `${deleted} data peserta dihapus dari Cloud Firestore.`,
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, 'students');
        return { success: false, count: deleted, message: 'Gagal mengosongkan data siswa di Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, cloudStudents, writeActivityLog, beginSync, endSync, reportNonFatalSyncError]
  );

  // ---------------- QUESTION BANKS ----------------

  const upsertQuestionBankInternal = useCallback(
    async (pkg: QuestionPackage, safeUid: string) => {
      const safeId = sanitizeBlueprintId(pkg.id, 'bank');
      const { contentFields } = buildQuestionBankPayload(pkg);
      const desiredStatus: 'draft' | 'published' =
        pkg.status === 'published' || Boolean(contentFields.googleFormUrl) ? 'published' : 'draft';
      const scope = getQuestionKeyScopeFields();

      const ref = doc(db, 'questionBanks', safeId);
      const existing = await getDoc(ref);

      if (existing.exists()) {
        await updateDoc(ref, {
          ...contentFields,
          ...(isPrimaryAdmin ? scope : {}),
          updatedAt: serverTimestamp(),
        });
        if (existing.data()?.status !== desiredStatus) {
          await updateDoc(ref, {
            status: desiredStatus,
            updatedAt: serverTimestamp(),
          });
        }
      } else {
        await setDoc(ref, {
          id: safeId,
          ownerId: safeUid,
          ...scope,
          ...contentFields,
          status: desiredStatus,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      // Sync full native items subcollection (/questionBanks/{safeId}/items/{itemId})
      const itemsList = Array.isArray(pkg.questions) ? pkg.questions : [];
      const nextItemIds = new Set<string>();
      for (let idx = 0; idx < itemsList.length; idx++) {
        const { safeItemId, payloadCore } = buildQuestionItemPayload(
          itemsList[idx],
          idx,
          safeUid
        );
        nextItemIds.add(safeItemId);
        const itemRef = doc(db, 'questionBanks', safeId, 'items', safeItemId);
        const existingItem = await getDoc(itemRef);
        if (existingItem.exists()) {
          await updateDoc(itemRef, {
            ...payloadCore,
            ...(isPrimaryAdmin ? scope : {}),
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(itemRef, {
            id: safeItemId,
            ownerId: safeUid,
            ...scope,
            ...payloadCore,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }

      // Delete removed question items inside subcollection (strictly scoped query)
      try {
        const cleanEmail = (user?.email || '').trim().toLowerCase();
        const itemsCol = collection(db, 'questionBanks', safeId, 'items');
        const seen = new Map<string, QueryDocumentSnapshot>();
        const [ownedSnap, sharedSnap] = await Promise.allSettled([
          getDocs(query(itemsCol, where('ownerId', '==', safeUid))),
          getDocs(query(itemsCol, where('sharedEmails', 'array-contains', cleanEmail))),
        ]);
        if (ownedSnap.status === 'fulfilled') ownedSnap.value.docs.forEach((d) => seen.set(d.id, d));
        if (sharedSnap.status === 'fulfilled') sharedSnap.value.docs.forEach((d) => seen.set(d.id, d));
        if (isPrimaryAdmin) {
          const adminSnap = await getDocs(query(itemsCol, where('primaryAdminEmail', '==', cleanEmail))).catch(() => null);
          adminSnap?.docs.forEach((d) => seen.set(d.id, d));
        }
        for (const itemDoc of seen.values()) {
          if (!nextItemIds.has(itemDoc.id)) {
            await deleteDoc(itemDoc.ref);
          }
        }
      } catch {
        // Non-fatal if cleanup list fails
      }

      return { safeId, contentFields, existed: existing.exists() };
    },
    [user?.email, isPrimaryAdmin, getQuestionKeyScopeFields]
  );

  const syncQuestionBankToCloud = useCallback(
    async (
      pkg: QuestionPackage
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return {
          success: false,
          skipped: true,
          message: 'Firebase belum login; menunggu sinkronisasi cloud.',
        };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeId = sanitizeBlueprintId(pkg.id, 'bank');
      const path = `questionBanks/${safeId}`;

      beginSync();
      try {
        const res = await upsertQuestionBankInternal(pkg, safeUid);
        await writeActivityLog(
          safeUid,
          res.existed ? 'BANK_UPDATE' : 'BANK_CREATE',
          'questionBanks',
          safeId,
          `Bank soal "${res.contentFields.title}" (${res.contentFields.questionCount} soal) disimpan ke Firestore.`
        );
        const msg = `Bank soal "${res.contentFields.title}" tersimpan ke Cloud Firestore.`;
        setLastSyncNotice(msg);
        return { success: true, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, path);
        return { success: false, message: 'Gagal menyimpan bank soal ke Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, upsertQuestionBankInternal, writeActivityLog, beginSync, endSync, reportNonFatalSyncError]
  );

  const syncQuestionBanksBatchToCloud = useCallback(
    async (
      pkgs: QuestionPackage[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || pkgs.length === 0) {
        return {
          success: false,
          skipped: true,
          count: 0,
          message: 'Firebase belum login atau daftar bank soal kosong.',
        };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      let savedCount = 0;
      beginSync();
      try {
        for (const pkg of pkgs) {
          await upsertQuestionBankInternal(pkg, safeUid);
          savedCount++;
        }
        await writeActivityLog(
          safeUid,
          'BANK_BATCH_SYNC',
          'questionBanks',
          `batch_${Date.now()}`,
          `Sinkronisasi ${savedCount} paket bank soal ke Cloud Firestore.`
        );
        const msg = `${savedCount} paket bank soal tersimpan ke Cloud Firestore.`;
        setLastSyncNotice(msg);
        return { success: true, count: savedCount, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, 'questionBanks');
        return {
          success: false,
          count: savedCount,
          message: 'Gagal menyimpan batch bank soal ke Firestore.',
        };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, upsertQuestionBankInternal, writeActivityLog, beginSync, endSync, reportNonFatalSyncError]
  );

  const deleteQuestionBankInternal = useCallback(
    async (safeBankId: string, safeUid: string) => {
      try {
        const cleanEmail = (user?.email || '').trim().toLowerCase();
        const itemsCol = collection(db, 'questionBanks', safeBankId, 'items');
        const seen = new Map<string, QueryDocumentSnapshot>();
        const [ownedSnap, sharedSnap] = await Promise.allSettled([
          getDocs(query(itemsCol, where('ownerId', '==', safeUid))),
          getDocs(query(itemsCol, where('sharedEmails', 'array-contains', cleanEmail))),
        ]);
        if (ownedSnap.status === 'fulfilled') ownedSnap.value.docs.forEach((d) => seen.set(d.id, d));
        if (sharedSnap.status === 'fulfilled') sharedSnap.value.docs.forEach((d) => seen.set(d.id, d));
        if (isPrimaryAdmin) {
          const adminSnap = await getDocs(query(itemsCol, where('primaryAdminEmail', '==', cleanEmail))).catch(() => null);
          adminSnap?.docs.forEach((d) => seen.set(d.id, d));
        }
        for (const itemDoc of seen.values()) {
          await deleteDoc(itemDoc.ref);
        }
      } catch {
        // Proceed to delete parent doc cleanly
      }
      await deleteDoc(doc(db, 'questionBanks', safeBankId));
    },
    [user?.email, isPrimaryAdmin]
  );

  const deleteQuestionBankFromCloud = useCallback(
    async (
      bankId: string
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, message: 'Firebase belum login.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeId = sanitizeBlueprintId(bankId, 'bank');
      const path = `questionBanks/${safeId}`;
      beginSync();
      try {
        await deleteQuestionBankInternal(safeId, safeUid);
        await writeActivityLog(
          safeUid,
          'BANK_DELETE',
          'questionBanks',
          safeId,
          `Bank soal ${safeId} dihapus dari Cloud Firestore.`
        );
        return { success: true, message: 'Bank soal dihapus dari Cloud Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, path);
        return { success: false, message: 'Gagal menghapus bank soal dari Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, deleteQuestionBankInternal, writeActivityLog, beginSync, endSync, reportNonFatalSyncError]
  );

  const clearQuestionBanksInCloud = useCallback(
    async (
      ids?: string[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, count: 0, message: 'Firebase belum login.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const targetIds =
        ids && ids.length > 0
          ? ids.map((id) => sanitizeBlueprintId(id, 'bank'))
          : cloudQuestionBanks.map((b) => sanitizeBlueprintId(b.id, 'bank'));
      if (targetIds.length === 0) {
        return { success: true, count: 0, message: 'Bank soal di Firestore sudah kosong.' };
      }
      beginSync();
      let deleted = 0;
      try {
        for (const id of targetIds) {
          await deleteQuestionBankInternal(id, safeUid);
          deleted++;
        }
        await writeActivityLog(
          safeUid,
          'BANK_CLEAR',
          'questionBanks',
          'bulk_clear',
          `Menghapus ${deleted} paket bank soal dari Cloud Firestore.`
        );
        return {
          success: true,
          count: deleted,
          message: `${deleted} paket bank soal dihapus dari Cloud Firestore.`,
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, 'questionBanks');
        return { success: false, count: deleted, message: 'Gagal mengosongkan bank soal di Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, cloudQuestionBanks, deleteQuestionBankInternal, writeActivityLog, beginSync, endSync, reportNonFatalSyncError]
  );

  // ---------------- EXAMS ----------------

  const upsertExamInternal = useCallback(
    async (entry: ManagedTokenEntry, safeUid: string) => {
      const safeToken = sanitizeBlueprintToken(entry.token);
      const isActive = entry.isActive !== false;
      const isExamStarted = entry.isExamStarted !== false;
      const status: 'scheduled' | 'active' = isActive && isExamStarted ? 'active' : 'scheduled';
      const scope = getSharedScopeFields();
      const keyScope = getQuestionKeyScopeFields();

      const privateEditUrl = truncateString(
        entry.googleFormEditUrl || '',
        BLUEPRINT_LIMITS.MAX_URL_LENGTH,
        ''
      );
      const privateDriveUrl = truncateString(
        entry.driveFolderUrl || 'https://drive.google.com',
        BLUEPRINT_LIMITS.MAX_URL_LENGTH,
        ''
      );

      const metadataFields = {
        quizTitle: truncateString(
          entry.quizTitle,
          BLUEPRINT_LIMITS.MAX_TITLE_LENGTH,
          `Ujian ${safeToken}`
        ),
        subject: truncateString(entry.subject, BLUEPRINT_LIMITS.MAX_SUBJECT_LENGTH, 'Umum'),
        grade: truncateString(entry.grade, BLUEPRINT_LIMITS.MAX_GRADE_LENGTH, 'SMP'),
        totalQuestions: Math.min(500, Math.max(0, Math.round(Number(entry.totalQuestions) || 0))),
        durationMinutes: Math.min(
          600,
          Math.max(0, Math.round(Number(entry.durationMinutes ?? 90) || 0))
        ),
        maxViolations: Math.min(50, Math.max(1, Math.round(Number(entry.maxViolations) || 3))),
        expiryDateTime: truncateString(
          entry.expiryDateTime || '',
          BLUEPRINT_LIMITS.MAX_TIMESTAMP_TEXT_LENGTH,
          ''
        ),
        label: truncateString(entry.label || 'ASAS', 60, 'ASAS'),
        googleFormUrl: truncateString(entry.googleFormUrl || '', BLUEPRINT_LIMITS.MAX_URL_LENGTH, ''),
        // Strip sensitive edit & Drive folder URLs from student-readable exams doc
        googleFormEditUrl: '',
        driveFolderUrl: '',
        finalScorePolicy:
          entry.finalScorePolicy === 'latest' || entry.finalScorePolicy === 'first'
            ? entry.finalScorePolicy
            : 'highest',
      };

      const stateFields = {
        waitingRoomEnabled: Boolean(entry.waitingRoomEnabled),
        isExamStarted,
        isActive,
        status,
      };

      const ref = doc(db, 'exams', safeToken);
      const existing = await getDoc(ref);
      if (existing.exists()) {
        await updateDoc(ref, {
          ...metadataFields,
          ...(isPrimaryAdmin ? scope : {}),
          updatedAt: serverTimestamp(),
        });
        await updateDoc(ref, {
          ...stateFields,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, {
          token: safeToken,
          ownerId: safeUid,
          ...scope,
          ...metadataFields,
          ...stateFields,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      if (cloudRole !== 'Pengawas') {
        const privRef = doc(db, 'exams', safeToken, 'private', 'adminMeta');
        const existingPriv = await getDoc(privRef).catch(() => null);
        if (existingPriv?.exists()) {
          await updateDoc(privRef, {
            googleFormEditUrl: privateEditUrl,
            driveFolderUrl: privateDriveUrl,
            ...(isPrimaryAdmin ? keyScope : {}),
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        } else {
          await setDoc(privRef, {
            id: 'adminMeta',
            examId: safeToken,
            ownerId: safeUid,
            ...keyScope,
            googleFormEditUrl: privateEditUrl,
            driveFolderUrl: privateDriveUrl,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        }
      }
      return { safeToken, metadataFields, existed: existing.exists() };
    },
    [isPrimaryAdmin, cloudRole, getSharedScopeFields, getQuestionKeyScopeFields]
  );

  const syncExamToCloud = useCallback(
    async (
      entry: ManagedTokenEntry
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return {
          success: false,
          skipped: true,
          message: 'Firebase belum login; menunggu sinkronisasi cloud.',
        };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeToken = sanitizeBlueprintToken(entry.token);
      const path = `exams/${safeToken}`;

      beginSync();
      try {
        const res = await upsertExamInternal(entry, safeUid);
        await writeActivityLog(
          safeUid,
          res.existed ? 'EXAM_UPDATE' : 'EXAM_CREATE',
          'exams',
          safeToken,
          `Token ujian "${safeToken}" (${res.metadataFields.quizTitle}) disimpan ke Firestore.`
        );
        const msg = `Token ujian "${safeToken}" tersimpan ke Cloud Firestore.`;
        setLastSyncNotice(msg);
        return { success: true, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, path);
        return { success: false, message: 'Gagal menyimpan data ujian ke Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, upsertExamInternal, writeActivityLog, beginSync, endSync, reportNonFatalSyncError]
  );

  const syncExamsBatchToCloud = useCallback(
    async (
      entries: ManagedTokenEntry[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || entries.length === 0) {
        return {
          success: false,
          skipped: true,
          count: 0,
          message: 'Firebase belum login atau daftar token kosong.',
        };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      let savedCount = 0;
      beginSync();
      try {
        for (const entry of entries) {
          await upsertExamInternal(entry, safeUid);
          savedCount++;
        }
        await writeActivityLog(
          safeUid,
          'EXAM_BATCH_SYNC',
          'exams',
          `batch_${Date.now()}`,
          `Sinkronisasi ${savedCount} token ujian ke Cloud Firestore.`
        );
        return {
          success: true,
          count: savedCount,
          message: `${savedCount} token ujian tersimpan ke Cloud Firestore.`,
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, 'exams');
        return {
          success: false,
          count: savedCount,
          message: 'Gagal menyimpan batch token ujian ke Firestore.',
        };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, upsertExamInternal, writeActivityLog, beginSync, endSync, reportNonFatalSyncError]
  );

  const deleteExamFromCloud = useCallback(
    async (token: string): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, message: 'Firebase belum login.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeToken = sanitizeBlueprintToken(token);
      const path = `exams/${safeToken}`;
      beginSync();
      try {
        await deleteDoc(doc(db, 'exams', safeToken, 'private', 'adminMeta')).catch(() => {});
        await deleteDoc(doc(db, 'exams', safeToken));
        await writeActivityLog(
          safeUid,
          'EXAM_DELETE',
          'exams',
          safeToken,
          `Token ujian "${safeToken}" dihapus dari Cloud Firestore.`
        );
        return { success: true, message: `Token ujian "${safeToken}" dihapus dari Cloud Firestore.` };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, path);
        return { success: false, message: 'Gagal menghapus token ujian dari Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, writeActivityLog, beginSync, endSync, reportNonFatalSyncError]
  );

  const clearExamsInCloud = useCallback(
    async (
      tokens?: string[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, count: 0, message: 'Firebase belum login.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const targetTokens =
        tokens && tokens.length > 0
          ? tokens.map((t) => sanitizeBlueprintToken(t))
          : cloudExams.map((e) => sanitizeBlueprintToken(e.token));
      if (targetTokens.length === 0) {
        return { success: true, count: 0, message: 'Daftar token ujian di Firestore sudah kosong.' };
      }
      beginSync();
      let deleted = 0;
      try {
        for (const tok of targetTokens) {
          await deleteDoc(doc(db, 'exams', tok, 'private', 'adminMeta')).catch(() => {});
          await deleteDoc(doc(db, 'exams', tok));
          deleted++;
        }
        await writeActivityLog(
          safeUid,
          'EXAM_CLEAR',
          'exams',
          'bulk_clear',
          `Menghapus ${deleted} token ujian dari Cloud Firestore.`
        );
        return {
          success: true,
          count: deleted,
          message: `${deleted} token ujian dihapus dari Cloud Firestore.`,
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, 'exams');
        return { success: false, count: deleted, message: 'Gagal mengosongkan token ujian di Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, cloudExams, writeActivityLog, beginSync, endSync, reportNonFatalSyncError]
  );

  // ---------------- EXAM RESULTS ----------------

  const upsertExamResultInternal = useCallback(
    async (
      record: StudentScoreRecord,
      safeUid: string,
      fallbackExam?: ManagedTokenEntry | ExamTokenConfig
    ) => {
      const safeId = sanitizeBlueprintId(record.id, 'res');
      const safeToken = await ensureExamDocForToken(record.token || 'CBT', safeUid, fallbackExam);
      const maxScore = Math.min(10000, Math.max(1, Number(record.maxScore) || 100));
      const score = Math.min(10000, Math.max(0, Number(record.score) || 0));
      const percentage = Math.min(
        100,
        Math.max(
          0,
          Number.isFinite(Number(record.percentage))
            ? Number(record.percentage)
            : Math.round((score / maxScore) * 100)
        )
      );
      const statusKetuntasan = record.statusKetuntasan === 'Tuntas' ? 'Tuntas' : 'Belum Tuntas';
      const violations = Math.min(1000, Math.max(0, Math.round(Number(record.violations) || 0)));
      const submittedAt = truncateString(
        record.submittedAt || new Date().toISOString(),
        BLUEPRINT_LIMITS.MAX_TIMESTAMP_TEXT_LENGTH,
        '-'
      );
      const optionalMeta: Record<string, any> = {
        absen: truncateString(record.absen || '', 30, ''),
        email: truncateString(record.email || '', 160, ''),
        formId: truncateString(record.formId || '', 160, ''),
        formTitle: truncateString(record.formTitle || '', 180, ''),
        submittedTimestamp: Number.isFinite(Number(record.submittedTimestamp))
          ? Math.max(0, Math.round(Number(record.submittedTimestamp)))
          : Date.now(),
        ...(record.uid ? { uid: truncateString(record.uid, 120, '') } : {}),
        ...(Number.isFinite(Number(record.attemptNumber)) && Number(record.attemptNumber) >= 1
          ? { attemptNumber: Math.round(Number(record.attemptNumber)) }
          : {}),
        ...(record.attemptId ? { attemptId: truncateString(record.attemptId, 160, '') } : {}),
        ...(record.idempotencyKey
          ? { idempotencyKey: truncateString(record.idempotencyKey, 160, '') }
          : {}),
        ...(typeof record.gradedOnServer === 'boolean'
          ? { gradedOnServer: record.gradedOnServer }
          : {}),
        ...(record.gradingSignature
          ? { gradingSignature: truncateString(record.gradingSignature, 200, '') }
          : {}),
      };
      const scope = getSharedScopeFields();

      const ref = doc(db, 'examResults', safeId);
      const existing = await getDoc(ref);
      if (existing.exists()) {
        await updateDoc(ref, {
          score,
          maxScore,
          percentage,
          statusKetuntasan,
          violations,
          submittedAt,
          ...optionalMeta,
          ...(isPrimaryAdmin ? scope : {}),
        });
      } else {
        await setDoc(ref, {
          id: safeId,
          examId: safeToken,
          ownerId: safeUid,
          ...scope,
          studentName: truncateString(
            record.studentName,
            BLUEPRINT_LIMITS.MAX_STUDENT_NAME_LENGTH,
            'Siswa'
          ),
          nisn: truncateString(record.nisn, BLUEPRINT_LIMITS.MAX_NISN_LENGTH, '-'),
          kelas: truncateString(record.kelas, BLUEPRINT_LIMITS.MAX_KELAS_LENGTH, '-'),
          token: safeToken,
          score,
          maxScore,
          percentage,
          statusKetuntasan,
          violations,
          submittedAt,
          ...optionalMeta,
          createdAt: serverTimestamp(),
        });
      }
      return { safeId, safeToken, score, maxScore, existed: existing.exists() };
    },
    [ensureExamDocForToken, isPrimaryAdmin, getSharedScopeFields]
  );

  const syncExamResultToCloud = useCallback(
    async (
      record: StudentScoreRecord,
      fallbackExam?: ManagedTokenEntry | ExamTokenConfig
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return {
          success: false,
          skipped: true,
          message: 'Firebase belum login; menunggu sinkronisasi cloud.',
        };
      }
      if (record.gradedOnServer === true) {
        return {
          success: true,
          skipped: true,
          message: 'Hasil penilaian server tersimpan permanen di Firestore oleh backend.',
        };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeId = sanitizeBlueprintId(record.id, 'res');
      const path = `examResults/${safeId}`;

      beginSync();
      try {
        const res = await upsertExamResultInternal(record, safeUid, fallbackExam);
        await writeActivityLog(
          safeUid,
          res.existed ? 'RESULT_UPDATE' : 'RESULT_CREATE',
          'examResults',
          safeId,
          `Nilai "${record.studentName}" (${res.score}/${res.maxScore}) untuk token ${res.safeToken} disimpan ke Firestore.`
        );
        const msg = `Nilai "${record.studentName}" (${res.safeToken}) tersimpan ke Cloud Firestore.`;
        setLastSyncNotice(msg);
        return { success: true, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, path);
        return { success: false, message: 'Gagal menyimpan nilai siswa ke Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, upsertExamResultInternal, writeActivityLog, beginSync, endSync, reportNonFatalSyncError]
  );

  const syncExamResultsBatchToCloud = useCallback(
    async (
      records: StudentScoreRecord[],
      fallbackExam?: ManagedTokenEntry | ExamTokenConfig
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || records.length === 0) {
        return {
          success: false,
          skipped: true,
          count: 0,
          message: 'Firebase belum login atau daftar nilai kosong.',
        };
      }
      const clientWritableRecords = records.filter((rec) => rec.gradedOnServer !== true);
      if (clientWritableRecords.length === 0) {
        return {
          success: true,
          skipped: true,
          count: 0,
          message: 'Seluruh hasil penilaian server sudah dikelola langsung oleh backend Firestore.',
        };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      let savedCount = 0;
      beginSync();
      try {
        for (const rec of clientWritableRecords) {
          await upsertExamResultInternal(rec, safeUid, fallbackExam);
          savedCount++;
        }
        await writeActivityLog(
          safeUid,
          'RESULT_BATCH_SYNC',
          'examResults',
          `batch_${Date.now()}`,
          `Sinkronisasi ${savedCount} rekap nilai siswa ke Cloud Firestore.`
        );
        const msg = `${savedCount} nilai siswa tersimpan ke Cloud Firestore.`;
        setLastSyncNotice(msg);
        return { success: true, count: savedCount, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, 'examResults');
        return {
          success: false,
          count: savedCount,
          message: 'Gagal menyimpan batch nilai siswa ke Firestore.',
        };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, upsertExamResultInternal, writeActivityLog, beginSync, endSync, reportNonFatalSyncError]
  );

  const deleteExamResultFromCloud = useCallback(
    async (resultId: string): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, message: 'Firebase belum login.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeId = sanitizeBlueprintId(resultId, 'res');
      const path = `examResults/${safeId}`;
      beginSync();
      try {
        await deleteDoc(doc(db, 'examResults', safeId));
        await writeActivityLog(
          safeUid,
          'RESULT_DELETE',
          'examResults',
          safeId,
          `Nilai ${safeId} dihapus dari Cloud Firestore.`
        );
        return { success: true, message: 'Nilai dihapus dari Cloud Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, path);
        return { success: false, message: 'Gagal menghapus nilai dari Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, writeActivityLog, beginSync, endSync, reportNonFatalSyncError]
  );

  const clearExamResultsInCloud = useCallback(
    async (
      ids?: string[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, count: 0, message: 'Firebase belum login.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const targetIds =
        ids && ids.length > 0
          ? ids.map((id) => sanitizeBlueprintId(id, 'res'))
          : cloudExamResults.map((r) => sanitizeBlueprintId(r.id, 'res'));
      if (targetIds.length === 0) {
        return { success: true, count: 0, message: 'Rekap nilai di Firestore sudah kosong.' };
      }
      beginSync();
      let deleted = 0;
      try {
        for (const id of targetIds) {
          await deleteDoc(doc(db, 'examResults', id));
          deleted++;
        }
        await writeActivityLog(
          safeUid,
          'RESULT_CLEAR',
          'examResults',
          'bulk_clear',
          `Menghapus ${deleted} rekap nilai siswa dari Cloud Firestore.`
        );
        return {
          success: true,
          count: deleted,
          message: `${deleted} nilai siswa dihapus dari Cloud Firestore.`,
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, 'examResults');
        return { success: false, count: deleted, message: 'Gagal mengosongkan nilai siswa di Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, cloudExamResults, writeActivityLog, beginSync, endSync, reportNonFatalSyncError]
  );

  // ---------------- MANUAL GOOGLE FORMS ----------------

  const syncManualFormToCloud = useCallback(
    async (
      form: OutboxManualFormEntry
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, message: 'Firebase belum login.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeId = sanitizeBlueprintId(form.id, 'gform');
      const scope = getQuestionKeyScopeFields();
      const core = {
        label: truncateString(form.label || 'Google Form Kuis', BLUEPRINT_LIMITS.MAX_TITLE_LENGTH, 'Google Form Kuis'),
        url: truncateString(form.url || '', BLUEPRINT_LIMITS.MAX_URL_LENGTH, ''),
        timeAgo: truncateString(form.timeAgo || 'Tersinkron Cloud', 64, 'Tersinkron Cloud'),
      };
      if (!core.url) {
        return { success: false, message: 'URL Google Form kosong.' };
      }
      beginSync();
      try {
        const ref = doc(db, 'manualForms', safeId);
        const existing = await getDoc(ref);
        if (existing.exists()) {
          await updateDoc(ref, {
            ...core,
            ...(isPrimaryAdmin ? scope : {}),
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(ref, {
            id: safeId,
            ownerId: safeUid,
            ...scope,
            ...core,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        return { success: true, message: 'Tautan Google Form tersimpan di Cloud Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, `manualForms/${safeId}`);
        return { success: false, message: 'Gagal menyimpan Google Form manual ke Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, isPrimaryAdmin, getQuestionKeyScopeFields, beginSync, endSync, reportNonFatalSyncError]
  );

  const syncManualFormsBatchToCloud = useCallback(
    async (
      forms: OutboxManualFormEntry[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || forms.length === 0) {
        return { success: false, skipped: true, count: 0, message: 'Tidak ada data manual form.' };
      }
      let saved = 0;
      for (const f of forms) {
        const r = await syncManualFormToCloud(f);
        if (r.success) saved++;
      }
      return {
        success: saved > 0 || forms.length === 0,
        count: saved,
        message: `${saved} Google Form manual tersinkron ke Cloud Firestore.`,
      };
    },
    [user, isAllowed, syncManualFormToCloud]
  );

  const deleteManualFormFromCloud = useCallback(
    async (formId: string): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, message: 'Firebase belum login.' };
      }
      const safeId = sanitizeBlueprintId(formId, 'gform');
      beginSync();
      try {
        await deleteDoc(doc(db, 'manualForms', safeId));
        return { success: true, message: 'Tautan Google Form dihapus dari Cloud Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, `manualForms/${safeId}`);
        return { success: false, message: 'Gagal menghapus Google Form manual dari Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, beginSync, endSync, reportNonFatalSyncError]
  );

  const clearManualFormsInCloud = useCallback(
    async (
      ids?: string[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, count: 0, message: 'Firebase belum login.' };
      }
      const targetIds =
        ids && ids.length > 0
          ? ids.map((id) => sanitizeBlueprintId(id, 'gform'))
          : cloudManualForms.map((f) => sanitizeBlueprintId(f.id, 'gform'));
      if (targetIds.length === 0) {
        return { success: true, count: 0, message: 'Daftar Google Form manual di Firestore sudah kosong.' };
      }
      beginSync();
      let deleted = 0;
      try {
        for (const id of targetIds) {
          await deleteDoc(doc(db, 'manualForms', id));
          deleted++;
        }
        return { success: true, count: deleted, message: `${deleted} Google Form dihapus dari Firestore.` };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, 'manualForms');
        return { success: false, count: deleted, message: 'Gagal membersihkan Google Form dari Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, cloudManualForms, beginSync, endSync, reportNonFatalSyncError]
  );

  // ---------------- VIOLATIONS ----------------

  const syncViolationToCloud = useCallback(
    async (
      log: StudentViolationLog
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, message: 'Firebase belum login.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeId = sanitizeBlueprintId(log.id, 'viol');
      const scope = getSharedScopeFields();
      const core = {
        studentId: truncateString(log.studentId || log.nisn || safeId, BLUEPRINT_LIMITS.MAX_ID_LENGTH, safeId),
        studentName: truncateString(log.studentName || 'Siswa', BLUEPRINT_LIMITS.MAX_STUDENT_NAME_LENGTH, 'Siswa'),
        nisn: truncateString(log.nisn || '-', BLUEPRINT_LIMITS.MAX_NISN_LENGTH, '-'),
        kelas: truncateString(log.kelas || '-', BLUEPRINT_LIMITS.MAX_KELAS_LENGTH, '-'),
        token: truncateString(log.token || '-', BLUEPRINT_LIMITS.MAX_TOKEN_LENGTH, '-'),
        roomTitle: truncateString(log.roomTitle || '', BLUEPRINT_LIMITS.MAX_TITLE_LENGTH, ''),
        isBlocked: Boolean(log.isBlocked),
        timestamp: Number.isFinite(Number(log.timestamp)) ? Math.max(0, Math.round(Number(log.timestamp))) : Date.now(),
        type: truncateString(log.type || 'Pindah Tab', 80, 'Pindah Tab'),
        penaltySeconds: Math.min(86400, Math.max(0, Math.round(Number(log.penaltySeconds) || 0))),
      };
      beginSync();
      try {
        const ref = doc(db, 'violations', safeId);
        const existing = await getDoc(ref);
        if (existing.exists()) {
          await updateDoc(ref, {
            ...core,
            ...(isPrimaryAdmin ? scope : {}),
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(ref, {
            id: safeId,
            ownerId: safeUid,
            ...scope,
            ...core,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        return { success: true, message: 'Pelanggaran siswa tersimpan ke Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, `violations/${safeId}`);
        return { success: false, message: 'Gagal menyimpan log pelanggaran ke Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, isPrimaryAdmin, getSharedScopeFields, beginSync, endSync, reportNonFatalSyncError]
  );

  const syncViolationsBatchToCloud = useCallback(
    async (
      logs: StudentViolationLog[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || logs.length === 0) {
        return { success: false, skipped: true, count: 0, message: 'Tidak ada log pelanggaran.' };
      }
      let saved = 0;
      for (const l of logs) {
        const r = await syncViolationToCloud(l);
        if (r.success) saved++;
      }
      return {
        success: saved > 0 || logs.length === 0,
        count: saved,
        message: `${saved} log pelanggaran tersinkron ke Firestore.`,
      };
    },
    [user, isAllowed, syncViolationToCloud]
  );

  const deleteViolationFromCloud = useCallback(
    async (violationId: string): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, message: 'Firebase belum login.' };
      }
      const safeId = sanitizeBlueprintId(violationId, 'viol');
      beginSync();
      try {
        await deleteDoc(doc(db, 'violations', safeId));
        return { success: true, message: 'Pelanggaran dihapus dari Cloud Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, `violations/${safeId}`);
        return { success: false, message: 'Gagal menghapus pelanggaran dari Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, beginSync, endSync, reportNonFatalSyncError]
  );

  const clearViolationsInCloud = useCallback(
    async (
      ids?: string[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, count: 0, message: 'Firebase belum login.' };
      }
      const targetIds =
        ids && ids.length > 0
          ? ids.map((id) => sanitizeBlueprintId(id, 'viol'))
          : cloudViolations.map((v) => sanitizeBlueprintId(v.id, 'viol'));
      if (targetIds.length === 0) {
        return { success: true, count: 0, message: 'Riwayat pelanggaran di Firestore sudah kosong.' };
      }
      beginSync();
      let deleted = 0;
      try {
        for (const id of targetIds) {
          await deleteDoc(doc(db, 'violations', id));
          deleted++;
        }
        return {
          success: true,
          count: deleted,
          message: `${deleted} log pelanggaran dihapus dari Firestore.`,
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, 'violations');
        return { success: false, count: deleted, message: 'Gagal mengosongkan pelanggaran di Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, cloudViolations, beginSync, endSync, reportNonFatalSyncError]
  );

  // ---------------- REKAP FORM META ----------------

  const upsertRekapMetaToCloud = useCallback(
    async (
      metaKey: string,
      meta: CloudRekapFormMetaEntry
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || !metaKey.trim()) {
        return { success: false, skipped: true, message: 'Firebase belum login atau key kosong.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeId = sanitizeBlueprintId(metaKey, 'meta');
      const scope = getQuestionKeyScopeFields();
      const sanitizedItems = Array.isArray(meta.items)
        ? meta.items.slice(0, 500).map((it, idx) => ({
            id: sanitizeBlueprintId(it?.id || `item_${idx + 1}`, `item_${idx + 1}`),
            title: truncateString(it?.title || `Soal ${idx + 1}`, 1000, `Soal ${idx + 1}`),
            type: truncateString(it?.type || 'MULTIPLE_CHOICE', 60, 'MULTIPLE_CHOICE'),
            points: Math.min(1000, Math.max(0, Number(it?.points) || 0)),
            ...(Array.isArray(it?.choices) ? { choices: it.choices.slice(0, 20) } : {}),
          }))
        : undefined;

      const core: Record<string, any> = {
        metaKey: truncateString(metaKey, 160, safeId),
        ...(meta.formId !== undefined ? { formId: truncateString(meta.formId, 160, '') } : {}),
        ...(meta.editUrl !== undefined
          ? { editUrl: truncateString(meta.editUrl, BLUEPRINT_LIMITS.MAX_URL_LENGTH, '') }
          : {}),
        ...(meta.title !== undefined
          ? { title: truncateString(meta.title, BLUEPRINT_LIMITS.MAX_TITLE_LENGTH, '') }
          : {}),
        ...(typeof meta.lastSyncedAt === 'number' && Number.isFinite(meta.lastSyncedAt)
          ? { lastSyncedAt: Math.max(0, Math.round(meta.lastSyncedAt)) }
          : {}),
        ...(typeof meta.maxScore === 'number' && Number.isFinite(meta.maxScore)
          ? { maxScore: Math.max(0, Number(meta.maxScore)) }
          : {}),
        ...(typeof meta.shuffleQuestions === 'boolean'
          ? { shuffleQuestions: meta.shuffleQuestions }
          : {}),
        ...(typeof meta.shuffleOptions === 'boolean' ? { shuffleOptions: meta.shuffleOptions } : {}),
        ...(sanitizedItems ? { items: sanitizedItems } : {}),
      };

      beginSync();
      try {
        const ref = doc(db, 'rekapMeta', safeId);
        const existing = await getDoc(ref);
        if (existing.exists()) {
          await updateDoc(ref, {
            ...core,
            ...(isPrimaryAdmin ? scope : {}),
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(ref, {
            id: safeId,
            ownerId: safeUid,
            ...scope,
            ...core,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        return { success: true, message: 'Metadata form tersimpan di Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, `rekapMeta/${safeId}`);
        return { success: false, message: 'Gagal menyimpan metadata form ke Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, isPrimaryAdmin, getQuestionKeyScopeFields, beginSync, endSync, reportNonFatalSyncError]
  );

  const deleteRekapMetaFromCloud = useCallback(
    async (metaKey: string): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, message: 'Firebase belum login.' };
      }
      const safeId = sanitizeBlueprintId(metaKey, 'meta');
      beginSync();
      try {
        await deleteDoc(doc(db, 'rekapMeta', safeId));
        return { success: true, message: 'Metadata form dihapus dari Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, `rekapMeta/${safeId}`);
        return { success: false, message: 'Gagal menghapus metadata form dari Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, beginSync, endSync, reportNonFatalSyncError]
  );

  const clearRekapMetaInCloud = useCallback(
    async (
      keys?: string[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, count: 0, message: 'Firebase belum login.' };
      }
      const targetKeys =
        keys && keys.length > 0 ? keys : Object.keys(cloudRekapMetaMap);
      if (targetKeys.length === 0) {
        return { success: true, count: 0, message: 'Metadata rekap di Firestore sudah kosong.' };
      }
      beginSync();
      let deleted = 0;
      try {
        for (const k of targetKeys) {
          await deleteDoc(doc(db, 'rekapMeta', sanitizeBlueprintId(k, 'meta')));
          deleted++;
        }
        return { success: true, count: deleted, message: `${deleted} metadata rekap dihapus.` };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, 'rekapMeta');
        return { success: false, count: deleted, message: 'Gagal membersihkan metadata rekap.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, cloudRekapMetaMap, beginSync, endSync, reportNonFatalSyncError]
  );

  // ---------------- TEACHER DIRECTORY (NON-SECRET METADATA ONLY) ----------------

  const syncTeacherAccountToCloud = useCallback(
    async (
      teacher: TeacherAccount
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isPrimaryAdmin) {
        return { success: false, skipped: true, message: 'Hanya Administrator Utama.' };
      }
      const cleanEmail = String(teacher.email || '').trim().toLowerCase();
      if (!cleanEmail || !cleanEmail.includes('@')) {
        return { success: false, message: 'Email guru tidak valid.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'admin');
      const safeId = sanitizeBlueprintId(teacher.id || emailToAllowlistId(cleanEmail), 'teacher');
      const scope = getSharedScopeFields();
      const isActive = teacher.status !== 'Nonaktif' && teacher.isActive !== false;
      const core = {
        name: truncateString(teacher.name, BLUEPRINT_LIMITS.MAX_DISPLAY_NAME_LENGTH, 'Guru'),
        email: truncateString(cleanEmail, BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH),
        subject: truncateString(teacher.subject || '', 120, ''),
        school: truncateString(teacher.school || '', 160, ''),
        role:
          teacher.role === 'Admin Sekolah' || teacher.role === 'Pengawas'
            ? teacher.role
            : 'Guru Mapel',
        status: isActive ? ('Aktif' as const) : ('Nonaktif' as const),
        isActive,
        source: teacher.source === 'portal_daftar' ? ('portal_daftar' as const) : ('pengaturan' as const),
      };
      beginSync();
      try {
        const ref = doc(db, 'teacherAccounts', safeId);
        const existing = await getDoc(ref);
        if (existing.exists()) {
          await updateDoc(ref, {
            ...core,
            ...scope,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(ref, {
            id: safeId,
            ownerId: safeUid,
            ...scope,
            ...core,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        // Bersihkan dokumen duplikat dengan email yang sama tetapi doc ID lama/berbeda agar status Nonaktif lama tidak menimpa status terbaru
        const duplicates = cloudTeacherAccountsRef.current.filter(
          (ct) =>
            ct.email.toLowerCase() === cleanEmail &&
            sanitizeBlueprintId(ct.id, 'teacher') !== safeId
        );
        for (const dup of duplicates) {
          const dupId = sanitizeBlueprintId(dup.id, 'teacher');
          if (dupId && dupId !== safeId) {
            await deleteDoc(doc(db, 'teacherAccounts', dupId)).catch(() => {});
          }
        }
        return { success: true, message: 'Direktori guru tersinkron ke Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, `teacherAccounts/${safeId}`);
        return { success: false, message: 'Gagal menyinkronkan direktori guru ke Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isPrimaryAdmin, getSharedScopeFields, beginSync, endSync, reportNonFatalSyncError]
  );

  const syncTeacherAccountsBatchToCloud = useCallback(
    async (
      teachers: TeacherAccount[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isPrimaryAdmin || teachers.length === 0) {
        return { success: false, skipped: true, count: 0, message: 'Tidak ada data guru.' };
      }
      let saved = 0;
      for (const t of teachers) {
        const r = await syncTeacherAccountToCloud(t);
        if (r.success) saved++;
      }
      return {
        success: saved > 0,
        count: saved,
        message: `${saved} akun guru tersimpan di direktori Firestore.`,
      };
    },
    [user, isPrimaryAdmin, syncTeacherAccountToCloud]
  );

  const deleteTeacherAccountFromCloud = useCallback(
    async (teacherId: string): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isPrimaryAdmin) {
        return { success: false, skipped: true, message: 'Hanya Administrator Utama.' };
      }
      const safeId = sanitizeBlueprintId(teacherId, 'teacher');
      beginSync();
      try {
        await deleteDoc(doc(db, 'teacherAccounts', safeId));
        return { success: true, message: 'Akun direktori guru dihapus dari Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, `teacherAccounts/${safeId}`);
        return { success: false, message: 'Gagal menghapus akun direktori guru.' };
      } finally {
        endSync();
      }
    },
    [user, isPrimaryAdmin, beginSync, endSync, reportNonFatalSyncError]
  );

  // ---------------- SCHOOL OPERATIONAL PREFERENCES ----------------

  const syncSchoolPreferencesToCloud = useCallback(
    async (
      updates: Partial<CloudSchoolPreferences>
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, message: 'Firebase belum login.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const ref = doc(db, 'schoolPreferences', 'primary');
      const nextPayload: Record<string, any> = {
        updatedByUid: safeUid,
      };
      if (updates.dismissedLiveTokens !== undefined) {
        nextPayload.dismissedLiveTokens = updates.dismissedLiveTokens
          .slice(0, 200)
          .map((t) => truncateString(String(t || '').toUpperCase(), 32, ''))
          .filter(Boolean);
      }
      if (updates.hiddenFormKeys !== undefined) {
        nextPayload.hiddenFormKeys = updates.hiddenFormKeys
          .slice(0, 200)
          .map((k) => truncateString(k, 160, ''))
          .filter(Boolean);
      }
      if (updates.utsSchedule !== undefined) {
        nextPayload.utsSchedule = {
          utsScheduled: Boolean(updates.utsSchedule.utsScheduled),
          utsDate: truncateString(updates.utsSchedule.utsDate || '', 40, ''),
          utsStudentCount: truncateString(updates.utsSchedule.utsStudentCount || '', 20, ''),
          utsNotes: truncateString(updates.utsSchedule.utsNotes || '', 300, ''),
        };
      }
      if (updates.printMeta !== undefined) {
        nextPayload.printMeta = {
          schoolName: truncateString(updates.printMeta.schoolName || '', 160, ''),
          academicYear: truncateString(updates.printMeta.academicYear || '', 60, ''),
          city: truncateString(updates.printMeta.city || '', 100, ''),
          printDate: truncateString(updates.printMeta.printDate || '', 60, ''),
          principalName: truncateString(updates.printMeta.principalName || '', 120, ''),
          principalNip: truncateString(updates.printMeta.principalNip || '', 60, ''),
          subjectTeacherName: truncateString(updates.printMeta.subjectTeacherName || '', 120, ''),
          subjectTeacherNip: truncateString(updates.printMeta.subjectTeacherNip || '', 60, ''),
        };
      }
      if (updates.autoArchiveConfig !== undefined) {
        nextPayload.autoArchiveConfig = {
          enabled: Boolean(updates.autoArchiveConfig.enabled),
          frequency: updates.autoArchiveConfig.frequency || 'daily',
          retentionDays: Number(updates.autoArchiveConfig.retentionDays) || 30,
          includePackages: Boolean(updates.autoArchiveConfig.includePackages),
          includeParticipants: Boolean(updates.autoArchiveConfig.includeParticipants),
          includeTokens: Boolean(updates.autoArchiveConfig.includeTokens),
          includeScores: Boolean(updates.autoArchiveConfig.includeScores),
          includeViolations: Boolean(updates.autoArchiveConfig.includeViolations),
          ...(updates.autoArchiveConfig.lastArchivedAt
            ? {
                lastArchivedAt: truncateString(updates.autoArchiveConfig.lastArchivedAt, 64, ''),
              }
            : {}),
        };
      }
      if (updates.driveBackupFolderUrl !== undefined) {
        nextPayload.driveBackupFolderUrl = truncateString(
          updates.driveBackupFolderUrl || '',
          BLUEPRINT_LIMITS.MAX_URL_LENGTH,
          ''
        );
      }

      beginSync();
      try {
        const existing = await getDoc(ref);
        if (existing.exists()) {
          await updateDoc(ref, {
            ...nextPayload,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(ref, {
            id: 'primary',
            ownerId: safeUid,
            dismissedLiveTokens: nextPayload.dismissedLiveTokens ?? [],
            hiddenFormKeys: nextPayload.hiddenFormKeys ?? [],
            ...nextPayload,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        return { success: true, message: 'Preferensi sekolah tersinkron ke Cloud Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, 'schoolPreferences/primary');
        return { success: false, message: 'Gagal menyinkronkan preferensi sekolah.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, beginSync, endSync, reportNonFatalSyncError]
  );

  // ---------------- LEGACY MIGRATION HELPER ----------------

  const migrateLegacyDataToCloud = useCallback(
    async (payload: {
      participants: ExamParticipantRecord[];
      packages: QuestionPackage[];
      tokens: ManagedTokenEntry[];
      scores: StudentScoreRecord[];
      manualForms?: OutboxManualFormEntry[];
      violations?: StudentViolationLog[];
      fallbackExamConfig?: ExamTokenConfig;
    }): Promise<{
      success: boolean;
      verified?: boolean;
      summary: { students: number; questionBanks: number; exams: number; examResults: number };
      message: string;
    }> => {
      const emptySummary = { students: 0, questionBanks: 0, exams: 0, examResults: 0 };
      if (!user || !user.emailVerified || !isPrimaryAdmin) {
        return {
          success: false,
          verified: false,
          summary: emptySummary,
          message: 'Hanya Administrator Utama yang dapat menyalin data lama ke Firestore.',
        };
      }

      const safeUid = sanitizeBlueprintId(user.uid, 'admin');
      const scope = getSharedScopeFields();
      const summary = { ...emptySummary };

      beginSync();
      try {
        for (const student of payload.participants || []) {
          const safeId = sanitizeBlueprintId(student.id, 'stu');
          const ref = doc(db, 'students', safeId);
          const core = buildStudentPayloadCore(student);
          const existing = await getDoc(ref);
          if (existing.exists()) {
            await updateDoc(ref, { ...core, ...scope, updatedAt: serverTimestamp() });
          } else {
            await setDoc(ref, {
              id: safeId,
              ownerId: safeUid,
              ...scope,
              ...core,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
          summary.students++;
        }

        for (const pkg of payload.packages || []) {
          await upsertQuestionBankInternal(pkg, safeUid);
          summary.questionBanks++;
        }

        for (const entry of payload.tokens || []) {
          await upsertExamInternal(entry, safeUid);
          summary.exams++;
        }

        for (const record of payload.scores || []) {
          const matchedToken =
            (payload.tokens || []).find(
              (t) => t.token.toUpperCase() === String(record.token || '').toUpperCase()
            ) || payload.fallbackExamConfig;
          await upsertExamResultInternal(record, safeUid, matchedToken);
          summary.examResults++;
        }

        if (Array.isArray(payload.manualForms) && payload.manualForms.length > 0) {
          for (const mf of payload.manualForms) {
            const mfRes = await syncManualFormToCloud(mf);
            if (!mfRes.success) {
              throw new Error(mfRes.message || 'Gagal memigrasikan Google Form manual.');
            }
          }
        }
        if (Array.isArray(payload.violations) && payload.violations.length > 0) {
          for (const v of payload.violations) {
            const vRes = await syncViolationToCloud(v);
            if (!vRes.success) {
              throw new Error(vRes.message || 'Gagal memigrasikan log pelanggaran.');
            }
          }
        }

        const settingsRef = doc(db, 'systemSettings', 'primary');
        await updateDoc(settingsRef, {
          migrationApproved: true,
          updatedByUid: safeUid,
          updatedAt: serverTimestamp(),
        });

        // Server readback verification before declaring migration verified
        const verifiedSnap = await getDocFromServer(settingsRef);
        const isVerified = verifiedSnap.exists() && verifiedSnap.data()?.migrationApproved === true;

        setSystemSettings((prev) =>
          prev ? { ...prev, migrationApproved: isVerified, updatedByUid: safeUid } : prev
        );

        const detailMsg = `Salin data lama ke Firestore: ${summary.students} siswa, ${summary.questionBanks} bank soal, ${summary.exams} ujian, ${summary.examResults} nilai.`;
        await writeActivityLog(safeUid, 'MIGRATE_LEGACY_COPY', 'systemSettings', 'primary', detailMsg);

        const msg = isVerified
          ? `Berhasil menyalin & memverifikasi di Firestore (${summary.students} siswa, ${summary.questionBanks} bank soal, ${summary.exams} ujian, ${summary.examResults} nilai).`
          : 'Data ditulis ke antrean lokal; menunggu verifikasi server Cloud Firestore.';
        if (isVerified) {
          markCloudReachable();
          setLastSyncNotice(msg);
        }
        return { success: isVerified, verified: isVerified, summary, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, 'migration_copy');
        return {
          success: false,
          verified: false,
          summary,
          message: 'Gagal menyalin dan memverifikasi data lama ke Cloud Firestore.',
        };
      } finally {
        endSync();
      }
    },
    [
      user,
      isPrimaryAdmin,
      getSharedScopeFields,
      upsertQuestionBankInternal,
      upsertExamInternal,
      upsertExamResultInternal,
      syncManualFormToCloud,
      syncViolationToCloud,
      writeActivityLog,
      beginSync,
      endSync,
      markCloudReachable,
      reportNonFatalSyncError,
    ]
  );

  const verifyFirestoreServerReadback = useCallback(
    async (
      backupId?: string
    ): Promise<{
      success: boolean;
      verified?: boolean;
      data?: FirestoreServerReadbackResult;
      message: string;
    }> => {
      if (!user || !user.emailVerified || !isPrimaryAdmin) {
        return {
          success: false,
          verified: false,
          message:
            'Hanya Administrator Utama yang dapat memverifikasi migrasi langsung dari Cloud Firestore.',
        };
      }

      try {
        // Minta Firebase ID token terbaru untuk diverifikasi server saat membaca Firestore REST API secara langsung
        const firebaseIdToken = await user.getIdToken(true);
        const verifyRes = await fetch('/api/admin/storage/verify-migration', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${firebaseIdToken}`,
            'X-Requested-With': 'SoalPintar',
          },
          body: JSON.stringify({
            ...(backupId ? { backupId } : {}),
          }),
        });
        const verifyData = await verifyRes.json().catch(() => null);

        // Juga ambil metadata status migrationApproved langsung dari systemSettings/primary
        const systemSnap = await getDocFromServer(doc(db, 'systemSettings', 'primary')).catch(
          () => null
        );
        const sysData = systemSnap?.exists() ? (systemSnap.data() as DocumentData) : null;

        const serverReadback = verifyData?.firestoreReadback?.firestoreCounts;
        const report =
          verifyData?.verificationReport && typeof verifyData.verificationReport === 'object'
            ? (verifyData.verificationReport as MigrationVerificationReport)
            : undefined;
        const isStrictlyVerified = Boolean(verifyRes.ok && verifyData?.verified === true);
        const resolvedStatus: MigrationVerificationStatus =
          verifyData?.status === 'MIGRATION VERIFIED' && isStrictlyVerified
            ? 'MIGRATION VERIFIED'
            : 'NOT VERIFIED';

        const data: FirestoreServerReadbackResult | undefined =
          serverReadback || report
            ? {
                checkedAt: String(
                  verifyData?.checkedAt || report?.checkedAt || new Date().toISOString()
                ),
                status: resolvedStatus,
                verificationSource: verifyData?.verificationSource || 'firestore_server_rest',
                verified: isStrictlyVerified,
                mismatches: Array.isArray(verifyData?.mismatches)
                  ? verifyData.mismatches
                  : Array.isArray(report?.unmatched?.reasons)
                    ? report.unmatched.reasons
                    : [],
                comparison:
                  verifyData?.comparison && typeof verifyData.comparison === 'object'
                    ? verifyData.comparison
                    : undefined,
                verificationReport: report,
                firestoreCounts: {
                  students: Number(serverReadback?.students ?? report?.destination?.counts?.students ?? 0),
                  exams: Number(serverReadback?.exams ?? report?.destination?.counts?.exams ?? 0),
                  hasWebAppSettings: Boolean(
                    serverReadback?.hasWebAppSettings ??
                      report?.destination?.counts?.hasWebAppSettings
                  ),
                  allowedAccounts: Number(
                    serverReadback?.allowedAccounts ??
                      report?.destination?.counts?.allowedAccounts ??
                      0
                  ),
                  teacherAccounts: Number(
                    serverReadback?.teacherAccounts ??
                      report?.destination?.counts?.teacherAccounts ??
                      0
                  ),
                  examResults: Number(
                    serverReadback?.examResults ?? report?.destination?.counts?.examResults ?? 0
                  ),
                  primaryAdminEmail: String(
                    serverReadback?.primaryAdminEmail ||
                      report?.destination?.counts?.primaryAdminEmail ||
                      sysData?.primaryAdminEmail ||
                      ''
                  )
                    .trim()
                    .toLowerCase(),
                  migrationApproved: Boolean(
                    serverReadback?.migrationApproved ?? sysData?.migrationApproved
                  ),
                },
              }
            : undefined;

        markCloudReachable();
        if (!isStrictlyVerified) {
          return {
            success: false,
            verified: false,
            data,
            message:
              verifyData?.message ||
              'Verifikasi pasca-migrasi langsung dari Cloud Firestore belum lolos.',
          };
        }

        return {
          success: true,
          verified: true,
          data,
          message:
            verifyData.message ||
            'Seluruh dokumen dan Email Admin Utama terverifikasi langsung dari server Cloud Firestore.',
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.GET, 'firestore_readback');
        return {
          success: false,
          verified: false,
          message: 'Gagal melakukan verifikasi langsung ke server Cloud Firestore.',
        };
      }
    },
    [user, isPrimaryAdmin, markCloudReachable, reportNonFatalSyncError]
  );

  const migrateServerBackupToCloud = useCallback(
    async (
      payload: ServerBackupMigrationPayload,
      options?: { backupId?: string }
    ): Promise<{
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
    }> => {
      const summary = {
        participants: 0,
        rooms: 0,
        examResults: 0,
        teachers: 0,
        allowlistAccounts: 0,
        gasSettingsSynced: false,
      };
      if (!user || !user.emailVerified || !isPrimaryAdmin || !user.email) {
        return {
          success: false,
          verified: false,
          summary,
          message: 'Hanya Administrator Utama yang dapat memigrasikan backup server ke Firestore.',
        };
      }

      const safeUid = sanitizeBlueprintId(user.uid, 'admin');
      const scope = getSharedScopeFields();
      const cleanAdminEmail = user.email.trim().toLowerCase();
      beginSync();
      try {
        // Pastikan dokumen systemSettings/primary memiliki primaryAdminEmail yang valid (BELUM approved sebelum verifikasi lolos)
        const settingsRef = doc(db, 'systemSettings', 'primary');
        const existingSettings = await getDocFromServer(settingsRef).catch(() => null);
        if (!existingSettings || !existingSettings.exists()) {
          await setDoc(settingsRef, {
            id: 'primary',
            primaryAdminEmail: cleanAdminEmail,
            allowlistEnabled: Boolean(payload.allowlist?.allowlistEnabled ?? true),
            migrationApproved: false,
            schoolName: 'SMPN 1 Pabedilan',
            updatedByUid: safeUid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        // 1. Participants -> students
        for (const student of payload.participants || []) {
          const safeId = sanitizeBlueprintId(student.id, 'stu');
          const ref = doc(db, 'students', safeId);
          const core = buildStudentPayloadCore(student);
          const existing = await getDoc(ref);
          if (existing.exists()) {
            await updateDoc(ref, { ...core, ...scope, updatedAt: serverTimestamp() });
          } else {
            await setDoc(ref, {
              id: safeId,
              ownerId: safeUid,
              ...scope,
              ...core,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
          summary.participants++;
        }

        // 2. Rooms -> exams
        const fallbackEntries: ManagedTokenEntry[] = [];
        for (const room of payload.rooms || []) {
          const entry: ManagedTokenEntry = {
            token: String(room.token || '').trim().toUpperCase(),
            label: 'ASAS',
            quizTitle: room.quizTitle || `Ujian ${room.token}`,
            subject: room.subject || 'Umum',
            grade: room.grade || 'SMP',
            totalQuestions: Number(room.totalQuestions) || 0,
            durationMinutes: Number(room.durationMinutes ?? 90),
            maxViolations: Number(room.maxViolations) || 3,
            waitingRoomEnabled: Boolean(room.waitingRoomEnabled),
            isExamStarted: room.isExamStarted !== false,
            isActive: room.isActive !== false,
            expiryDateTime: room.expiryDateTime || '',
            googleFormUrl: room.googleFormUrl || '',
            googleFormEditUrl: room.googleFormEditUrl || '',
            driveFolderUrl: room.driveFolderUrl || 'https://drive.google.com',
            createdAt: room.createdAt || Date.now(),
          };
          if (!entry.token) continue;
          await upsertExamInternal(entry, safeUid);
          fallbackEntries.push(entry);
          summary.rooms++;
        }

        // 3. Non-secret GAS Settings -> webAppSettings/primary
        if (
          payload.gasSettings &&
          (payload.gasSettings.webAppUrl || payload.gasSettings.customCodeGs)
        ) {
          const gasRes = await syncWebAppSettingsToCloud({
            webAppUrl: payload.gasSettings.webAppUrl || '',
            guruName: payload.gasSettings.guruName || 'Guru',
            shuffleQuestions: Boolean(payload.gasSettings.shuffleQuestions),
            shuffleOptions: Boolean(payload.gasSettings.shuffleOptions),
            customCodeGs: payload.gasSettings.customCodeGs || '',
          });
          if (!gasRes.success) {
            throw new Error(gasRes.message || 'Gagal menyinkronkan Web App Settings ke Firestore.');
          }
          summary.gasSettingsSynced = true;
        }

        // 4. Allowlist accounts -> allowedAccounts (never add removed legacy primary admin)
        if (payload.allowlist?.accounts && Array.isArray(payload.allowlist.accounts)) {
          for (const acc of payload.allowlist.accounts) {
            const cleanEmail = String(acc.email || '').trim().toLowerCase();
            if (
              !cleanEmail ||
              !cleanEmail.includes('@') ||
              cleanEmail === 'feri.yana111783@gmail.com'
            ) {
              continue;
            }
            const accountId = emailToAllowlistId(cleanEmail);
            const accRef = doc(db, 'allowedAccounts', accountId);
            const existingAcc = await getDoc(accRef);
            const normalizedRole: 'Guru Mapel' | 'Pengawas' | 'Admin Sekolah' =
              acc.role === 'Pengawas'
                ? 'Pengawas'
                : acc.role === 'Admin Sekolah'
                  ? 'Admin Sekolah'
                  : 'Guru Mapel';
            if (existingAcc.exists()) {
              await updateDoc(accRef, {
                displayName: truncateString(
                  acc.displayName || cleanEmail,
                  BLUEPRINT_LIMITS.MAX_DISPLAY_NAME_LENGTH,
                  'Guru'
                ),
                role: normalizedRole,
                isActive: acc.isActive !== false,
                primaryAdminEmail: scope.primaryAdminEmail,
                updatedAt: serverTimestamp(),
              });
            } else {
              await setDoc(accRef, {
                id: accountId,
                email: truncateString(cleanEmail, BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH),
                displayName: truncateString(
                  acc.displayName || cleanEmail,
                  BLUEPRINT_LIMITS.MAX_DISPLAY_NAME_LENGTH,
                  'Guru'
                ),
                role: normalizedRole,
                isActive: acc.isActive !== false,
                addedByUid: safeUid,
                primaryAdminEmail: scope.primaryAdminEmail,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
            }
            summary.allowlistAccounts++;
          }
        }

        // 5. Non-secret Teacher Directory -> teacherAccounts
        for (const teacher of payload.teachers || []) {
          const cleanEmail = String(teacher.email || '').trim().toLowerCase();
          if (!cleanEmail || !cleanEmail.includes('@')) continue;
          const tRes = await syncTeacherAccountToCloud(teacher);
          if (!tRes.success && !tRes.skipped) {
            throw new Error(tRes.message || 'Gagal menyinkronkan direktori guru ke Firestore.');
          }
          if (tRes.success) summary.teachers++;
        }

        // 6. Exam Results -> examResults
        for (const record of payload.examResults || []) {
          const matchedExam = fallbackEntries.find(
            (e) => e.token.toUpperCase() === String(record.token || '').toUpperCase()
          );
          await upsertExamResultInternal(record, safeUid, matchedExam);
          summary.examResults++;
        }

        // 7. Verifikasi server langsung ke Cloud Firestore SEBELUM menetapkan migrationApproved: true
        const serverVerify = await verifyFirestoreServerReadback(options?.backupId);
        if (!serverVerify.success || !serverVerify.verified || !serverVerify.data) {
          return {
            success: false,
            verified: false,
            summary,
            readback: serverVerify.data,
            message: serverVerify.message,
          };
        }

        await updateDoc(settingsRef, {
          migrationApproved: true,
          updatedByUid: safeUid,
          updatedAt: serverTimestamp(),
        });

        const readbackWithApproval: FirestoreServerReadbackResult = {
          ...serverVerify.data,
          status: serverVerify.data.verified ? 'MIGRATION VERIFIED' : 'NOT VERIFIED',
          firestoreCounts: {
            ...serverVerify.data.firestoreCounts,
            migrationApproved: true,
          },
        };

        setSystemSettings((prev) =>
          prev
            ? {
                ...prev,
                migrationApproved: true,
                updatedByUid: safeUid,
              }
            : prev
        );

        const detailMsg = `Migrasi backup server terverifikasi langsung dari Firestore: ${summary.participants} siswa, ${summary.rooms} ruang ujian, ${summary.examResults} nilai, ${summary.teachers} guru.`;
        await writeActivityLog(safeUid, 'SERVER_BACKUP_MIGRATION', 'systemSettings', 'primary', detailMsg);
        markCloudReachable();
        setLastSyncNotice(detailMsg);

        return {
          success: true,
          verified: true,
          summary,
          readback: readbackWithApproval,
          message: detailMsg,
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, 'server_backup_migration');
        return {
          success: false,
          verified: false,
          summary,
          message:
            err instanceof Error
              ? err.message
              : 'Gagal memigrasikan backup server ke Cloud Firestore.',
        };
      } finally {
        endSync();
      }
    },
    [
      user,
      isPrimaryAdmin,
      getSharedScopeFields,
      upsertExamInternal,
      syncWebAppSettingsToCloud,
      syncTeacherAccountToCloud,
      upsertExamResultInternal,
      verifyFirestoreServerReadback,
      writeActivityLog,
      beginSync,
      endSync,
      markCloudReachable,
      reportNonFatalSyncError,
    ]
  );

  const authMode: FirebaseContextValue['authMode'] = !isAuthReady
    ? 'initializing'
    : user && user.emailVerified && isAllowed
      ? 'admin_google'
      : user
        ? 'anonymous'
        : 'error';

  const firebaseStatus: FirebaseContextValue['firebaseStatus'] = !isAuthReady
    ? 'connecting'
    : isOffline
      ? 'offline'
      : anonymousAuthError || (syncError && !user)
        ? 'error'
        : 'online';

  const contextValue = useMemo<FirebaseContextValue>(
    () => ({
      user,
      authUid: user?.uid || null,
      isAuthReady,
      isAnonymous,
      authMode,
      anonymousAuthError,
      isSignedIn: Boolean(user && user.emailVerified && isAllowed),
      isAllowed,
      isPrimaryAdmin,
      cloudRole,
      primaryAdminUid: systemSettings?.updatedByUid || (isPrimaryAdmin && user ? user.uid : null),
      isOffline,
      firebaseStatus,
      dataSaveStatus,
      lastSavedAt,
      isSigningIn,
      authError,
      syncError,
      systemSettings,
      webAppSettings,
      allowedAccounts,
      collectionCounts,
      liveQuestions,
      liveExams,
      liveAnswers,
      liveResults,
      hasHydratedLiveQuestions,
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
      isCloudHydrated:
        hasHydratedWebAppSettings &&
        hasHydratedSchoolPreferences &&
        hasHydratedStudents &&
        hasHydratedQuestionBanks &&
        hasHydratedExams &&
        hasHydratedExamResults &&
        hasHydratedManualForms &&
        hasHydratedViolations &&
        hasHydratedRekapMeta &&
        hasHydratedTeacherAccounts,
      isSyncingToCloud: pendingOpsCount > 0,
      lastSyncNotice,
      verifyCloudPersistence,
      signInWithGoogle,
      signOutFirebase,
      clearAuthError,
      submitLiveAnswer,
      saveLiveExamResult,
      saveLiveQuestion,
      deleteLiveQuestion,
      syncPackageToLiveQuestions,
      fetchStudentResults,
      addAllowedAccount,
      toggleAllowedAccount,
      removeAllowedAccount,
      updatePrimaryAdminSettings,
      migratePrimaryAdminAccount,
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
      syncSchoolPreferencesToCloud,
      migrateLegacyDataToCloud,
      verifyFirestoreServerReadback,
      migrateServerBackupToCloud,
    }),
    [
      user,
      isAuthReady,
      isAnonymous,
      authMode,
      anonymousAuthError,
      isAllowed,
      isPrimaryAdmin,
      cloudRole,
      systemSettings,
      isOffline,
      firebaseStatus,
      dataSaveStatus,
      lastSavedAt,
      isSigningIn,
      authError,
      syncError,
      webAppSettings,
      allowedAccounts,
      collectionCounts,
      liveQuestions,
      liveExams,
      liveAnswers,
      liveResults,
      hasHydratedLiveQuestions,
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
      pendingOpsCount,
      lastSyncNotice,
      verifyCloudPersistence,
      signInWithGoogle,
      signOutFirebase,
      submitLiveAnswer,
      saveLiveExamResult,
      saveLiveQuestion,
      deleteLiveQuestion,
      syncPackageToLiveQuestions,
      fetchStudentResults,
      addAllowedAccount,
      toggleAllowedAccount,
      removeAllowedAccount,
      updatePrimaryAdminSettings,
      migratePrimaryAdminAccount,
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
      syncSchoolPreferencesToCloud,
      migrateLegacyDataToCloud,
      verifyFirestoreServerReadback,
      migrateServerBackupToCloud,
    ]
  );

  return <FirebaseContext.Provider value={contextValue}>{children}</FirebaseContext.Provider>;
};
