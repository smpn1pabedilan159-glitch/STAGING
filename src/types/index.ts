export type QuestionType = 'pilihan_ganda' | 'pgk_mcma' | 'pgk_kategori' | 'isian' | 'uraian';

export interface QuestionOption {
  key: string; // A, B, C, D, E
  text: string;
}

export interface QuestionStatement {
  id?: string;
  text: string;
  correctCategory: string;
}

export interface QuestionItem {
  id: string;
  number: number;
  type: QuestionType;
  stimulus?: string;
  question: string;
  options?: QuestionOption[];
  categoryLabels?: string[];
  statements?: QuestionStatement[];
  correctAnswer: string;
  explanation: string;
  cognitiveLevel: string; // C1-C6, HOTS
  points: number;
}

export interface QuestionPackage {
  id: string;
  title: string;
  subject: string;
  grade: string;
  topic: string;
  createdAt: string;
  questions: QuestionItem[];
  googleAppsScript?: string;
  googleFormUrl?: string;
  googleFormEditUrl?: string;
  driveFolderUrl?: string;
  formId?: string;
  status?: string;
  batchCode?: string;
  timeAgo?: string;
  optionCount?: number;
}

export interface ExamTokenConfig {
  token: string;
  title: string;
  subject: string;
  grade: string;
  durationMinutes: number;
  remainingSeconds: number;
  maxViolations: number;
  waitingRoomEnabled: boolean;
  isExamStarted: boolean;
  isActive?: boolean;
  googleFormUrl: string;
  googleFormEditUrl?: string;
  driveFolderUrl?: string;
  expiryMode: 'datetime' | 'jp';
  jpCount?: number; // Jam Pelajaran (1 JP = 45 min)
  expiryDateTime?: string;
  totalQuestions: number;
  finalScorePolicy?: 'highest' | 'latest' | 'first';
}

export interface StudentViolationLog {
  id: string;
  studentId: string;
  studentName: string;
  nisn: string;
  kelas: string;
  token?: string;
  roomTitle?: string;
  isBlocked?: boolean;
  timestamp: number;
  type: 'Pindah Tab' | 'Keluar Fullscreen' | 'Split Screen / Resize' | 'Aplikasi Mengambang' | 'Kombinasi Tombol Dilarang';
  penaltySeconds: number;
}

export interface ManagedTokenEntry {
  token: string;
  label: string;
  quizTitle: string;
  subject: string;
  grade: string;
  totalQuestions: number;
  durationMinutes?: number;
  googleFormUrl: string;
  googleFormEditUrl?: string;
  driveFolderUrl?: string;
  maxViolations: number;
  expiryDateTime: string;
  waitingRoomEnabled: boolean;
  isExamStarted: boolean;
  isActive: boolean;
  finalScorePolicy?: 'highest' | 'latest' | 'first';
  createdAt: number;
}

export interface StudentExamSession {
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
  roomNumber?: string;
  ruang?: string;
  sesi?: string;
}

export interface FormItemMeta {
  id: string;
  title: string;
  type: string;
  points: number;
  choices?: Array<{ value: string; correct?: boolean }>;
}

export interface StudentScoreRecord {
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
  answers?: Record<string, { r: string; s: number }>;
  uid?: string;
  attemptNumber?: number;
  attemptId?: string;
  idempotencyKey?: string;
  finalScorePolicy?: 'highest' | 'latest' | 'first';
  isEffectiveResult?: boolean;
  sourceCollection?: string;
  gradedOnServer?: boolean;
  gradingSignature?: string;
}

export interface TeacherAccount {
  id: string;
  name: string;
  email: string;
  password?: string;
  subject?: string;
  school?: string;
  role: 'Guru Mapel' | 'Admin Sekolah' | 'Pengawas';
  status: 'Aktif' | 'Nonaktif';
  isActive?: boolean;
  createdAt: string;
  source?: 'portal_daftar' | 'pengaturan';
  /** Dari server: akun belum punya kata sandi lokal (hasil pemulihan Cloud) sehingga belum bisa login. */
  needsPasswordReset?: boolean;
}

export interface ExamParticipantRecord {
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
  accessCode?: string;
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

export interface StudentDeviceLoginRecord {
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
  deviceType: 'Komputer / Laptop' | 'HP / Tablet' | string;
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

export interface StudentDeviceMonitorSummary {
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
}

