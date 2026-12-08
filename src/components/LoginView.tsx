import React, { useState } from 'react';
import {
  ShieldCheck,
  GraduationCap,
  Users,
  Mail,
  Lock,
  Eye,
  EyeOff,
  LogIn,
  KeyRound,
  User,
  Hash,
  BookOpen,
  AlertTriangle,
  Sparkles,
  UserPlus,
  Building2,
  CheckCircle2,
  Monitor,
  Smartphone,
  Loader2,
  ArrowLeft,
  HelpCircle,
} from 'lucide-react';
import { ManagedTokenEntry, TeacherAccount, ExamParticipantRecord } from '../types';
import { parseResponseJsonSafe } from '../utils/safeFetchJson';
import { setStudentExamSessionToken, setTeacherSessionToken } from '../utils/apiClient';
import { useFirebase } from '../contexts/FirebaseContext';
import {
  getSyncDeviceId,
  getOrCreateDeviceId,
  detectDeviceCategory,
  getDeviceSystemMeta,
} from '../utils/deviceId';

export interface TeacherAuthPayload {
  role: 'teacher';
  accountRole?: 'Guru Mapel' | 'Admin Sekolah' | 'Pengawas';
  isPrimaryAdmin?: boolean;
  name: string;
  email: string;
  loggedInAt: number;
}

export interface StudentAuthPayload {
  role: 'student';
  name: string;
  nisn: string;
  kelas: string;
  token: string;
  loggedInAt: number;
}

export type AuthSession = TeacherAuthPayload | StudentAuthPayload;

interface LoginViewProps {
  defaultRole?: 'teacher' | 'student';
  defaultToken?: string;
  activeExamToken?: string;
  availableTokens?: ManagedTokenEntry[];
  registeredParticipants?: ExamParticipantRecord[];
  initialNotice?: string | null;
  onLoginSuccess: (session: AuthSession) => void;
}

export const LoginView: React.FC<LoginViewProps> = ({
  defaultRole = 'teacher',
  defaultToken = '',
  activeExamToken = '',
  availableTokens = [],
  registeredParticipants = [],
  initialNotice = null,
  onLoginSuccess,
}) => {
  const [roleTab, setRoleTab] = useState<'guru' | 'pengawas' | 'admin' | 'student'>(
    defaultRole === 'student' ? 'student' : 'guru'
  );
  const [teacherMode, setTeacherMode] = useState<'login' | 'register'>('login');

  // Teacher / Admin login form state
  const [teacherEmail, setTeacherEmail] = useState('');
  const [teacherPassword, setTeacherPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Admin Utama initial bootstrap state
  const [regName, setRegName] = useState('');
  const [regSubject, setRegSubject] = useState('');
  const [regSchool, setRegSchool] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');
  const [showRegPassword, setShowRegPassword] = useState(false);
  const [activationSecret, setActivationSecret] = useState('');
  const [showActivationSecret, setShowActivationSecret] = useState(false);

  // Student login form state
  const [studentToken, setStudentToken] = useState(String(defaultToken || '').toUpperCase());
  const [studentName, setStudentName] = useState('');
  const [studentNisn, setStudentNisn] = useState('');
  const [studentKelas, setStudentKelas] = useState('');
  const [studentAccessCode, setStudentAccessCode] = useState('');
  const [showAccessCode, setShowAccessCode] = useState(false);
  const [manualKelasMode, setManualKelasMode] = useState(false);
  const [autoMatchedInfo, setAutoMatchedInfo] = useState<string | null>(null);

  const [errorMsg, setErrorMsg] = useState<string | null>(initialNotice || null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [pengawasNeedsGoogleActivation, setPengawasNeedsGoogleActivation] = useState(false);
  const [showLoginHelp, setShowLoginHelp] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState(false);
  const [deviceId, setDeviceId] = useState<string>(() => getSyncDeviceId());
  const deviceType = React.useMemo(() => detectDeviceCategory(), []);

  const [serverRoomsList, setServerRoomsList] = useState<any[]>([]);
  const [serverRoomsLoaded, setServerRoomsLoaded] = useState(false);
  const [serverParticipantClasses, setServerParticipantClasses] = useState<string[]>([]);
  const [serverRequiresAccessCode, setServerRequiresAccessCode] = useState<boolean>(true);
  const [serverHasRegistry, setServerHasRegistry] = useState<boolean>(true);
  const [serverOpenExamModeEnabled, setServerOpenExamModeEnabled] = useState<boolean>(false);
  const [serverRegistryChecked, setServerRegistryChecked] = useState<boolean>(false);
  const [bootstrapStatus, setBootstrapStatus] = useState<{
    loaded: boolean;
    hasAdmin: boolean;
    completed: boolean;
    bootstrapConfigured: boolean;
  }>({ loaded: false, hasAdmin: true, completed: false, bootstrapConfigured: false });
  const autoSwitchedAdminBootstrapRef = React.useRef(false);
  const googlePopupInFlightRef = React.useRef(false);

  const {
    user: firebaseUser,
    signInWithGoogle,
    signOutFirebase,
    clearAuthError: clearFirebaseAuthError,
    isSigningIn: isGoogleSigningIn,
    authError: firebaseAuthError,
    anonymousAuthError,
  } = useFirebase();

  React.useEffect(() => {
    if (initialNotice) {
      setErrorMsg(initialNotice);
    }
  }, [initialNotice]);

  React.useEffect(() => {
    if (firebaseAuthError) {
      setErrorMsg(firebaseAuthError);
    } else if (anonymousAuthError) {
      setErrorMsg((prev) => prev || anonymousAuthError);
    }
  }, [firebaseAuthError, anonymousAuthError]);

  React.useEffect(() => {
    if (roleTab !== 'admin') {
      autoSwitchedAdminBootstrapRef.current = false;
      return;
    }
    if (
      bootstrapStatus.loaded &&
      !bootstrapStatus.hasAdmin &&
      !autoSwitchedAdminBootstrapRef.current
    ) {
      autoSwitchedAdminBootstrapRef.current = true;
      setTeacherMode('register');
    }
  }, [roleTab, bootstrapStatus.loaded, bootstrapStatus.hasAdmin]);

  React.useEffect(() => {
    let active = true;
    fetch('/api/auth/bootstrap-status', { credentials: 'include' })
      .then((res) => (res.ok ? parseResponseJsonSafe(res) : null))
      .then((data) => {
        if (active && data?.success) {
          setBootstrapStatus({
            loaded: true,
            hasAdmin: Boolean(data.hasAdmin),
            completed: Boolean(data.completed ?? data.hasAdmin),
            bootstrapConfigured: Boolean(data.bootstrapConfigured),
          });
        }
      })
      .catch(() => {
        // Ignore offline error
      });

    fetch('/api/portal/rooms', { credentials: 'include' })
      .then((res) => (res.ok ? parseResponseJsonSafe(res) : null))
      .then((data) => {
        if (active && data?.success && Array.isArray(data.rooms)) {
          setServerRoomsList(data.rooms);
          setServerRoomsLoaded(true);
          if (typeof data.requiresAccessCode === 'boolean') {
            setServerRequiresAccessCode(data.requiresAccessCode);
          } else if (data.rooms.some((r: any) => Boolean(r?.requiresAccessCode))) {
            setServerRequiresAccessCode(true);
          }
          if (typeof data.hasRegistry === 'boolean') {
            setServerHasRegistry(data.hasRegistry);
          }
          if (typeof data.openExamModeEnabled === 'boolean') {
            setServerOpenExamModeEnabled(data.openExamModeEnabled);
          }
        }
      })
      .catch(() => {
        // Ignore offline error
      });

    fetch('/api/portal/participants', { credentials: 'include' })
      .then((res) => (res.ok ? parseResponseJsonSafe(res) : null))
      .then((data) => {
        if (active && data?.success) {
          setServerRegistryChecked(true);
          if (Array.isArray(data.classes)) {
            setServerParticipantClasses(
              data.classes
                .map((c: unknown) => String(c || '').trim())
                .filter((c: string) => Boolean(c) && c !== '-')
            );
          }
          if (typeof data.hasRegistry === 'boolean') {
            setServerHasRegistry(data.hasRegistry);
          }
          if (typeof data.openExamModeEnabled === 'boolean') {
            setServerOpenExamModeEnabled(data.openExamModeEnabled);
          }
          if (typeof data.requiresAccessCode === 'boolean') {
            setServerRequiresAccessCode(data.requiresAccessCode);
          }
        }
      })
      .catch(() => {
        // Ignore offline error
      });

    return () => {
      active = false;
    };
  }, []);

  const devDemoParticipants = React.useMemo(() => {
    if (import.meta.env.PROD) return [];
    return registeredParticipants.filter((p) => p && p.status !== 'Nonaktif');
  }, [registeredParticipants]);

  const participantClassOptions = React.useMemo(() => {
    const classSet = new Set<string>(serverParticipantClasses);
    for (const p of registeredParticipants) {
      if (p.status === 'Nonaktif') continue;
      const k = String(p.kelas || '').trim();
      if (k && k !== '-') classSet.add(k);
    }
    return Array.from(classSet).sort((a, b) => a.localeCompare(b, 'id'));
  }, [registeredParticipants, serverParticipantClasses]);

  // If only 1 class exists and none chosen yet, preselect the class safely (no PII exposed)
  React.useEffect(() => {
    if (participantClassOptions.length === 0) {
      if (autoMatchedInfo) setAutoMatchedInfo(null);
      return;
    }
    if (!studentKelas && !manualKelasMode && participantClassOptions.length === 1) {
      setStudentKelas(participantClassOptions[0]);
      setAutoMatchedInfo(`Kelas aktif tersedia (${participantClassOptions[0]})`);
    }
  }, [participantClassOptions, studentKelas, manualKelasMode, autoMatchedInfo]);

  const activeTokenOptions = React.useMemo(() => {
    const now = Date.now();
    const byToken = new Map<
      string,
      {
        token: string;
        label: string;
        quizTitle: string;
        subject: string;
        requiresAccessCode: boolean;
      }
    >();

    for (const r of serverRoomsList) {
      const code = String(r?.token || '').trim().toUpperCase();
      if (!code || r?.isActive === false) continue;
      if (r?.expiryDateTime) {
        const exp = new Date(r.expiryDateTime).getTime();
        if (Number.isFinite(exp) && exp > 0 && now > exp) continue;
      }
      byToken.set(code, {
        token: code,
        label: '',
        quizTitle: String(r.title || 'Ujian CBT'),
        subject: String(r.subject || 'Umum'),
        requiresAccessCode: Boolean(r?.requiresAccessCode ?? serverRequiresAccessCode),
      });
    }

    if (!serverRoomsLoaded) {
      for (const t of availableTokens) {
        const code = String(t.token || '').trim().toUpperCase();
        if (!code || t.isActive === false) continue;
        if (t.expiryDateTime) {
          const exp = new Date(t.expiryDateTime).getTime();
          if (Number.isFinite(exp) && exp > 0 && now > exp) continue;
        }
        if (!byToken.has(code)) {
          byToken.set(code, {
            token: code,
            label: t.label || '',
            quizTitle: t.quizTitle || 'Ujian CBT',
            subject: t.subject || 'Umum',
            requiresAccessCode: serverRequiresAccessCode,
          });
        }
      }
    }

    return Array.from(byToken.values());
  }, [availableTokens, serverRoomsList, serverRoomsLoaded, serverRequiresAccessCode]);

  const selectedRoomOption = React.useMemo(() => {
    const cleanTok = studentToken.trim().toUpperCase();
    return activeTokenOptions.find((o) => o.token === cleanTok);
  }, [activeTokenOptions, studentToken]);

  const isAccessCodeRequired = Boolean(
    selectedRoomOption?.requiresAccessCode ?? serverRequiresAccessCode
  );

  React.useEffect(() => {
    let active = true;
    getOrCreateDeviceId().then((id) => {
      if (active && id) setDeviceId(id);
    });
    return () => {
      active = false;
    };
  }, []);

  const validateRoleMatchForTab = (accRole: TeacherAccount['role']): string | null => {
    const isAdminTab = roleTab === 'admin';
    const isPengawasTab = roleTab === 'pengawas';
    const isGuruTab = roleTab === 'guru';
    if (isAdminTab && accRole !== 'Admin Sekolah') {
      return `Akun ini terdaftar sebagai ${accRole}. Silakan masuk melalui portal ${
        accRole === 'Pengawas' ? 'Pengawas Ujian' : 'Guru Mapel'
      }.`;
    }
    if (isPengawasTab && accRole !== 'Pengawas') {
      return `Akun ini terdaftar sebagai ${accRole}. Silakan masuk melalui portal ${
        accRole === 'Admin Sekolah' ? 'Admin Sekolah / Admin Utama' : 'Guru Mapel'
      }.`;
    }
    if (isGuruTab && accRole !== 'Guru Mapel') {
      return `Akun ini terdaftar sebagai ${accRole}. Silakan masuk melalui portal ${
        accRole === 'Admin Sekolah' ? 'Admin Sekolah / Admin Utama' : 'Pengawas Ujian'
      }.`;
    }
    return null;
  };

  const handleTeacherLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    const trimmedEmail = teacherEmail.trim().toLowerCase();

    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMsg('Harap masukkan alamat email yang valid.');
      return;
    }

    if (!teacherPassword) {
      setErrorMsg('Kata sandi wajib diisi.');
      return;
    }

    setIsLoading(true);
    try {
      const { signInStaffWithEmailPassword } = await import('../lib/auth');
      const fbPassRes = await signInStaffWithEmailPassword(trimmedEmail, teacherPassword);
      if (fbPassRes.rateLimited) {
        setErrorMsg(fbPassRes.message || 'Terlalu banyak percobaan login. Coba lagi nanti.');
        return;
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'SoalPintar',
      };
      if (fbPassRes.ok && fbPassRes.idToken) {
        headers.Authorization = `Bearer ${fbPassRes.idToken}`;
      }

      const res = await fetch('/api/teachers/login', {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({
          email: trimmedEmail,
          password: teacherPassword,
          portal: roleTab,
          ...(fbPassRes.ok && fbPassRes.idToken ? { idToken: fbPassRes.idToken } : {}),
        }),
      });
      const data = await parseResponseJsonSafe(res);
      if (res.ok && data?.success && data.teacher) {
        const serverRole: TeacherAccount['role'] =
          data.teacher.role === 'Admin Sekolah' || data.teacher.role === 'Pengawas'
            ? data.teacher.role
            : 'Guru Mapel';
        const roleMismatch = validateRoleMatchForTab(serverRole);
        if (roleMismatch) {
          setTeacherSessionToken(null);
          void fetch('/api/teachers/logout', {
            method: 'POST',
            credentials: 'include',
          }).catch(() => {});
          if (fbPassRes.ok || (firebaseUser && !firebaseUser.isAnonymous)) {
            await signOutFirebase().catch(() => {});
          }
          setErrorMsg(roleMismatch);
          return;
        }
        if (!fbPassRes.ok && firebaseUser && !firebaseUser.isAnonymous) {
          await signOutFirebase().catch(() => {});
        }
        clearFirebaseAuthError();
        setTeacherSessionToken(
          typeof data.sessionToken === 'string' ? data.sessionToken : null
        );
        onLoginSuccess({
          role: 'teacher',
          accountRole: serverRole,
          isPrimaryAdmin: Boolean(data.teacher.isPrimaryAdmin),
          name: data.teacher.name,
          email: data.teacher.email,
          loggedInAt: Date.now(),
        });
        return;
      }

      if (fbPassRes.ok) {
        await signOutFirebase().catch(() => {});
      }

      if (!data) {
        setErrorMsg('Server autentikasi mengembalikan respons tidak valid. Silakan coba beberapa saat lagi.');
        return;
      }

      const rawMessage =
        typeof data.message === 'string' && data.message.trim()
          ? data.message.trim()
          : 'Email atau kata sandi tidak sesuai.';
      if (res.status === 401 && roleTab === 'pengawas') {
        setErrorMsg(
          `${rawMessage} Pastikan akun Pengawas sudah didaftarkan & diaktifkan Admin, atau gunakan tab "Daftar Pengawas" / tombol "Masuk Pengawas dengan Google".`
        );
      } else {
        setErrorMsg(rawMessage);
      }
    } catch {
      setErrorMsg('Tidak dapat terhubung ke server autentikasi. Pastikan server berjalan dan coba lagi.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleGooglePortalLogin = async () => {
    if (googlePopupInFlightRef.current) return;
    googlePopupInFlightRef.current = true;
    setErrorMsg(null);
    setSuccessMsg(null);
    setIsLoading(true);
    try {
      const fbUser = await signInWithGoogle();
      if (!fbUser) {
        return;
      }
      const idToken = await fbUser.getIdToken();
      if (!idToken) {
        setErrorMsg('Gagal mendapatkan token autentikasi Google. Silakan coba lagi.');
        return;
      }
      const res = await fetch('/api/teachers/google-login', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
          'X-Requested-With': 'SoalPintar',
        },
        body: JSON.stringify({ portal: roleTab }),
      });
      const data = await parseResponseJsonSafe(res);
      if (!res.ok || !data?.success || !data?.teacher) {
        setTeacherSessionToken(null);
        await signOutFirebase().catch(() => {});
        setErrorMsg(
          data?.message ||
            'Akun Google Anda belum terdaftar sebagai Admin, Pengawas, atau Guru pada allowlist sekolah.'
        );
        return;
      }
      const serverRole: TeacherAccount['role'] =
        data.teacher.role === 'Admin Sekolah' || data.teacher.role === 'Pengawas'
          ? data.teacher.role
          : 'Guru Mapel';
      const roleMismatch = validateRoleMatchForTab(serverRole);
      if (roleMismatch) {
        setTeacherSessionToken(null);
        void fetch('/api/teachers/logout', {
          method: 'POST',
          credentials: 'include',
        }).catch(() => {});
        await signOutFirebase().catch(() => {});
        setErrorMsg(roleMismatch);
        return;
      }
      clearFirebaseAuthError();
      setTeacherSessionToken(
        typeof data.sessionToken === 'string' ? data.sessionToken : null
      );
      onLoginSuccess({
        role: 'teacher',
        accountRole: serverRole,
        isPrimaryAdmin: Boolean(data.teacher.isPrimaryAdmin),
        name: data.teacher.name || fbUser.displayName || data.teacher.email,
        email: data.teacher.email || fbUser.email || '',
        loggedInAt: Date.now(),
      });
    } catch {
      setErrorMsg('Gagal memverifikasi akun Google dengan server.');
    } finally {
      googlePopupInFlightRef.current = false;
      setIsLoading(false);
    }
  };

  const handleTeacherRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (roleTab !== 'admin') {
      setTeacherMode('login');
      setErrorMsg(
        'Pendaftaran Guru Mapel dan Pengawas dikelola oleh Admin melalui menu Pengguna Guru & Pengawas.'
      );
      return;
    }

    const cleanName = regName.trim();
    if (!cleanName) {
      setErrorMsg('Nama lengkap wajib diisi.');
      return;
    }

    if (bootstrapStatus.hasAdmin || bootstrapStatus.completed) {
      setTeacherMode('login');
      setErrorMsg(
        'Pendaftaran Admin Utama sudah selesai dan dikunci secara permanen. Silakan masuk sebagai Admin.'
      );
      return;
    }

    if (!activationSecret || /[\s\0]/.test(activationSecret) || activationSecret.length < 32) {
      setErrorMsg(
        'Kunci aktivasi Admin Utama wajib diisi (minimal 32 karakter acak tanpa spasi sesuai BOOTSTRAP_ADMIN_SECRET di server).'
      );
      return;
    }

    if (regPassword || regConfirmPassword) {
      if (regPassword.length < 8) {
        setErrorMsg('Kata sandi lokal minimal 8 karakter.');
        return;
      }
      if (regPassword !== regConfirmPassword) {
        setErrorMsg('Konfirmasi kata sandi lokal tidak cocok.');
        return;
      }
    }

    setIsLoading(true);
    try {
      const fbUser = firebaseUser?.emailVerified ? firebaseUser : await signInWithGoogle();
      if (!fbUser) {
        setErrorMsg('Autentikasi Google Admin Utama diperlukan untuk melanjutkan aktivasi.');
        return;
      }
      if (!fbUser.emailVerified || !fbUser.email) {
        await signOutFirebase().catch(() => {});
        setErrorMsg('Email Google Anda belum terverifikasi.');
        return;
      }
      const idToken = await fbUser.getIdToken(true);
      if (!idToken) {
        setErrorMsg('Gagal memperoleh Firebase Authentication ID Token yang valid.');
        return;
      }

      const res = await fetch('/api/auth/bootstrap-admin', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
          'X-Requested-With': 'SoalPintar',
        },
        body: JSON.stringify({
          activationSecret,
          name: cleanName,
          ...(regPassword ? { password: regPassword } : {}),
          subject: regSubject.trim(),
          school: regSchool.trim(),
        }),
      });
      const data = await parseResponseJsonSafe(res);
      if (!res.ok || !data?.success || !data?.teacher) {
        if (res.status === 409) {
          setBootstrapStatus((prev) => ({
            ...prev,
            loaded: true,
            hasAdmin: true,
            completed: true,
          }));
          setTeacherMode('login');
        }
        setErrorMsg(data?.message || 'Gagal mengaktifkan akun Admin Utama.');
        return;
      }
      setBootstrapStatus((prev) => ({
        ...prev,
        loaded: true,
        hasAdmin: true,
        completed: true,
      }));
      setTeacherSessionToken(
        typeof data.sessionToken === 'string' ? data.sessionToken : null
      );
      setSuccessMsg('Akun Admin Utama berhasil diaktifkan & dikunci permanen! Mengalihkan ke dashboard...');
      onLoginSuccess({
        role: 'teacher',
        accountRole: 'Admin Sekolah',
        isPrimaryAdmin: Boolean(data.teacher.isPrimaryAdmin ?? true),
        name: data.teacher.name || cleanName,
        email: data.teacher.email || fbUser.email,
        loggedInAt: Date.now(),
      });
    } catch {
      setErrorMsg('Tidak dapat terhubung ke server untuk mengaktifkan akun Admin Utama.');
    } finally {
      setActivationSecret('');
      setIsLoading(false);
    }
  };

  const handlePengawasRegister = async (
    e?: React.FormEvent,
    verifyWithGoogle = false
  ) => {
    if (e) e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    const cleanName = regName.trim();
    const cleanEmail = teacherEmail.trim().toLowerCase();

    if (!cleanName) {
      setErrorMsg('Nama lengkap & gelar Pengawas wajib diisi.');
      return;
    }
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg('Harap masukkan alamat email Pengawas yang valid.');
      return;
    }
    if (!regPassword.trim() || regPassword.length < 8) {
      setErrorMsg('Kata sandi Pengawas minimal 8 karakter dan tidak boleh hanya spasi.');
      return;
    }
    if (regPassword !== regConfirmPassword) {
      setErrorMsg('Konfirmasi kata sandi Pengawas tidak cocok.');
      return;
    }

    if (verifyWithGoogle && googlePopupInFlightRef.current) return;
    if (verifyWithGoogle) googlePopupInFlightRef.current = true;
    setIsLoading(true);
    try {
      let idToken = '';
      if (verifyWithGoogle) {
        const fbUser = await signInWithGoogle();
        if (!fbUser) {
          return;
        }
        if (!fbUser.emailVerified || !fbUser.email) {
          await signOutFirebase().catch(() => {});
          setErrorMsg('Email Google Anda belum terverifikasi.');
          return;
        }
        idToken = await fbUser.getIdToken(true);
        if (!idToken) {
          setErrorMsg('Gagal mendapatkan token verifikasi Google.');
          return;
        }
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'SoalPintar',
      };
      if (idToken) {
        headers.Authorization = `Bearer ${idToken}`;
      }

      const res = await fetch('/api/teachers/register-pengawas', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          name: cleanName,
          email: cleanEmail,
          password: regPassword,
          subject: regSubject.trim(),
          school: regSchool.trim(),
        }),
      });
      const data = await parseResponseJsonSafe(res);

      if (res.ok && data?.activated && data?.teacher) {
        clearFirebaseAuthError();
        setPengawasNeedsGoogleActivation(false);
        setTeacherSessionToken(
          typeof data.sessionToken === 'string' ? data.sessionToken : null
        );
        onLoginSuccess({
          role: 'teacher',
          accountRole: 'Pengawas',
          isPrimaryAdmin: false,
          name: data.teacher.name || cleanName,
          email: data.teacher.email || cleanEmail,
          loggedInAt: Date.now(),
        });
        return;
      }

      if (res.ok && data?.pendingApproval) {
        setPengawasNeedsGoogleActivation(false);
        setRegPassword('');
        setRegConfirmPassword('');
        setTeacherPassword('');
        setTeacherMode('login');
        setSuccessMsg(
          data.message ||
            'Pendaftaran Pengawas berhasil dikirim! Minta Admin Sekolah / Admin Utama mengaktifkan akun Anda di menu Pengguna Guru & Pengawas.'
        );
        return;
      }

      if (res.status === 409 && data?.code === 'activation_requires_google') {
        setPengawasNeedsGoogleActivation(true);
        setErrorMsg(
          data.message ||
            'Email Pengawas ini sudah diizinkan pada Allowlist tanpa sandi lokal. Klik tombol "Verifikasi Google & Aktifkan Sandi" di bawah.'
        );
        return;
      }

      setPengawasNeedsGoogleActivation(false);
      setErrorMsg(
        data?.message || 'Pendaftaran Pengawas belum berhasil. Periksa kembali data Anda.'
      );
    } catch {
      setErrorMsg('Tidak dapat terhubung ke server untuk memproses pendaftaran Pengawas.');
    } finally {
      if (verifyWithGoogle) googlePopupInFlightRef.current = false;
      setIsLoading(false);
    }
  };

  const handleStudentLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    const normalizedToken = studentToken.trim().toUpperCase();
    const trimmedName = studentName.trim();
    const trimmedNisn = studentNisn.replace(/\D/g, '').trim();
    const resolvedKelas = studentKelas.trim();
    const cleanAccessCode = studentAccessCode.replace(/\D/g, '').trim();

    if (!normalizedToken) {
      setErrorMsg('Kode Token Ujian wajib diisi.');
      return;
    }
    if (!trimmedName || !trimmedNisn || trimmedNisn.length < 3) {
      setErrorMsg('Harap lengkapi Nama Lengkap dan NISN yang valid.');
      return;
    }
    if (!resolvedKelas || resolvedKelas === '-') {
      setErrorMsg('Harap pilih atau isi Kelas / Rombel Anda.');
      return;
    }
    if (cleanAccessCode.length > 0 && !/^\d{7}$/.test(cleanAccessCode)) {
      setErrorMsg('Kode Akses Peserta harus terdiri dari 7 digit angka.');
      return;
    }

    setIsLoading(true);
    try {
      const currentDeviceId = deviceId || getDeviceSystemMeta().deviceId;

      // 1. Wajib verifikasi room ujian pada server (tidak ada fallback offline)
      const roomRes = await fetch(`/api/rooms/${encodeURIComponent(normalizedToken)}`, {
        credentials: 'include',
      });
      const roomCt = roomRes.headers.get('content-type') || '';
      const roomData = await parseResponseJsonSafe(roomRes);
      if (!roomRes.ok || !roomCt.includes('application/json') || !roomData?.success || !roomData?.room) {
        setErrorMsg(
          roomData?.message ||
            `Kode token "${normalizedToken}" tidak ditemukan, sedang dijeda, atau telah kedaluwarsa.`
        );
        return;
      }

      if (roomData.room?.participantRegistryRequired && !roomData.room?.hasRegistry) {
        setErrorMsg(
          'Daftar peserta ujian belum tersedia. Hubungi Admin Utama atau Pengawas sekolah untuk mengunggah daftar peserta.'
        );
        return;
      }

      const roomRequiresCode = Boolean(
        roomData.room?.requiresAccessCode ?? isAccessCodeRequired
      );
      if (roomRequiresCode && !/^\d{7}$/.test(cleanAccessCode)) {
        setErrorMsg('Kode Akses Peserta 7 digit wajib diisi untuk mengikuti ujian ini.');
        return;
      }

      let verifiedSessionToken = '';

      // 2. Verifikasi identitas + kode akses 7 digit melalui endpoint server
      if (roomRequiresCode || cleanAccessCode.length > 0) {
        const verifyRes = await fetch('/api/portal/participants/verify-access', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            nisn: trimmedNisn,
            name: trimmedName,
            accessCode: cleanAccessCode,
            token: normalizedToken,
            deviceId: currentDeviceId,
          }),
        });
        const verifyData = await parseResponseJsonSafe(verifyRes);
        if (!verifyRes.ok || !verifyData?.verified) {
          setErrorMsg(
            verifyData?.message ||
              'Verifikasi identitas dan kode akses 7 digit ditolak oleh server.'
          );
          return;
        }
        if (typeof verifyData.studentSessionToken === 'string' && verifyData.studentSessionToken.trim()) {
          verifiedSessionToken = verifyData.studentSessionToken.trim();
          setStudentExamSessionToken(verifiedSessionToken);
        }
      }

      // 3. Terbitkan sesi ujian + catat Device ID di server
      const meta = getDeviceSystemMeta();
      const loginHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (verifiedSessionToken) {
        loginHeaders['X-Student-Session'] = verifiedSessionToken;
      }
      const loginRes = await fetch('/api/student-login', {
        method: 'POST',
        credentials: 'include',
        headers: loginHeaders,
        body: JSON.stringify({
          name: trimmedName,
          nisn: trimmedNisn,
          kelas: resolvedKelas,
          token: normalizedToken,
          accessCode: cleanAccessCode,
          deviceId: currentDeviceId || meta.deviceId,
          deviceType: meta.deviceType,
          osName: meta.osName,
          browserName: meta.browserName,
          screenResolution: meta.screenResolution,
        }),
      });
      const loginData = await parseResponseJsonSafe(loginRes);
      if (
        !loginRes.ok ||
        !loginData?.success ||
        typeof loginData?.studentSessionToken !== 'string' ||
        !loginData.studentSessionToken.trim()
      ) {
        setStudentExamSessionToken(null);
        setErrorMsg(
          loginData?.message ||
            'Login belum dapat diverifikasi oleh server. Periksa NISN, nama, token, dan kode akses Anda.'
        );
        return;
      }

      setStudentExamSessionToken(loginData.studentSessionToken.trim());
      const resolvedParticipant = loginData.participant || loginData.student;
      onLoginSuccess({
        role: 'student',
        name: String(resolvedParticipant?.name || trimmedName),
        nisn: String(resolvedParticipant?.nisn || trimmedNisn),
        kelas: String(resolvedParticipant?.kelas || resolvedKelas),
        token: String(resolvedParticipant?.token || normalizedToken).toUpperCase(),
        loggedInAt: Date.now(),
      });
    } catch {
      setStudentExamSessionToken(null);
      setErrorMsg(
        'Login belum dapat diverifikasi oleh server. Periksa koneksi jaringan/server Anda lalu coba lagi.'
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleFillStudentDemo = () => {
    if (import.meta.env.PROD || devDemoParticipants.length === 0) return;
    setErrorMsg(null);
    setStudentToken((activeTokenOptions[0]?.token || activeExamToken || '').toUpperCase());
    const firstActive = devDemoParticipants[0];
    if (firstActive) {
      setStudentName(firstActive.name);
      setStudentNisn(firstActive.nisn !== '-' ? firstActive.nisn : '');
      const k = firstActive.kelas && firstActive.kelas !== '-' ? firstActive.kelas : '';
      setStudentKelas(k);
      if (firstActive.accessCode) {
        setStudentAccessCode(firstActive.accessCode);
      }
      setManualKelasMode(false);
      setAutoMatchedInfo(k ? `Diambil dari Peserta Ujian (${k})` : null);
    }
  };

  const handleBackToPortalSelection = () => {
    if (teacherMode === 'register') {
      setTeacherMode('login');
      setErrorMsg(null);
      setSuccessMsg(null);
      return;
    }
    setRoleTab('guru');
    setTeacherMode('login');
    setTeacherEmail('');
    setTeacherPassword('');
    setErrorMsg(null);
    setSuccessMsg(null);
  };

  return (
    <div className="min-h-screen bg-[#020617] text-slate-100 flex flex-col justify-center items-center p-4 sm:p-6">
      <div className="w-full max-w-lg space-y-5">
        {/* Brand Header */}
        <div className="text-center space-y-2">
          <div className="inline-flex items-center gap-2.5 px-3.5 py-1.5 rounded-2xl bg-[#0b1324] border border-slate-800 shadow-sm">
            <span className="w-8 h-8 rounded-xl bg-emerald-600 text-white flex items-center justify-center font-black text-base shadow-xs">
              S
            </span>
            <div className="text-left">
              <div className="text-sm font-extrabold tracking-tight text-white flex items-center gap-1.5">
                <span>CBT SPENPASA</span>
                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-sm bg-emerald-950/80 text-emerald-400 border border-emerald-800">
                  Soalpintar.ai
                </span>
              </div>
              <div className="text-[10px] text-slate-400">
                SMPN 1 Pabedilan · Sistem Asesmen &amp; CBT Anti-Curang
              </div>
            </div>
          </div>

          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white pt-1">
            Portal Autentikasi CBT SPENPASA
          </h1>
          <p className="text-xs text-slate-400 leading-relaxed">
            Pilih portal masuk sesuai peran: <strong>Guru Mapel</strong>, <strong>Pengawas Ujian</strong>,{' '}
            <strong>Admin Sekolah / Admin Utama</strong>, atau <strong>Siswa</strong>
          </p>
        </div>

        {/* Main Login Card */}
        <div className="bg-[#0b1324] border border-slate-800/90 rounded-2xl p-5 sm:p-6 shadow-2xl space-y-5">
          {/* Role Switcher Tabs: Guru Mapel | Pengawas Ujian | Admin Sekolah | Siswa */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 p-1 bg-[#0e172a] border border-slate-800 rounded-xl">
            <button
              type="button"
              onClick={() => {
                setRoleTab('guru');
                setTeacherMode('login');
                setPengawasNeedsGoogleActivation(false);
                setTeacherEmail('');
                setTeacherPassword('');
                setErrorMsg(null);
                setSuccessMsg(null);
              }}
              className={`py-2 px-2 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                roleTab === 'guru'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <GraduationCap className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Guru Mapel</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setRoleTab('pengawas');
                setTeacherMode('login');
                setPengawasNeedsGoogleActivation(false);
                setTeacherEmail('');
                setTeacherPassword('');
                setErrorMsg(null);
                setSuccessMsg(null);
              }}
              className={`py-2 px-2 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                roleTab === 'pengawas'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Eye className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Pengawas Ujian</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setRoleTab('admin');
                setTeacherMode(
                  bootstrapStatus.loaded && !bootstrapStatus.hasAdmin ? 'register' : 'login'
                );
                setPengawasNeedsGoogleActivation(false);
                setTeacherEmail('');
                setTeacherPassword('');
                setErrorMsg(null);
                setSuccessMsg(null);
              }}
              title="Portal Admin Sekolah / Admin Utama"
              className={`py-2 px-2 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                roleTab === 'admin'
                  ? 'bg-amber-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Admin Sekolah</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setRoleTab('student');
                setPengawasNeedsGoogleActivation(false);
                setErrorMsg(null);
                setSuccessMsg(null);
              }}
              className={`py-2 px-2 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                roleTab === 'student'
                  ? 'bg-sky-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Users className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Siswa</span>
            </button>
          </div>

          <div
            className={`px-3 py-2 rounded-xl border text-[11px] leading-relaxed ${
              roleTab === 'admin'
                ? 'bg-amber-950/30 border-amber-800/50 text-amber-200/90'
                : roleTab === 'pengawas'
                ? 'bg-indigo-950/30 border-indigo-800/50 text-indigo-200/90'
                : roleTab === 'student'
                ? 'bg-sky-950/30 border-sky-800/50 text-sky-200/90'
                : 'bg-emerald-950/30 border-emerald-800/50 text-emerald-200/90'
            }`}
          >
            {roleTab === 'admin'
              ? 'Portal Admin Sekolah / Admin Utama untuk pengelolaan pengguna, kebijakan ujian, cadangan data, dan kontrol akses sekolah.'
              : roleTab === 'pengawas'
              ? 'Portal Pengawas Ujian untuk pemantauan ujian live, ID perangkat peserta, dan catatan pelanggaran ruang.'
              : roleTab === 'student'
              ? 'Portal Siswa (Peserta Ujian) terverifikasi server dengan token aktif, NISN, kelas, dan kode akses 7 digit.'
              : 'Portal Guru Mapel untuk penyusunan bank soal, distribusi Google Form, dan rekap penilaian siswa.'}
          </div>

          {(roleTab !== 'guru' || teacherMode === 'register') && (
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={handleBackToPortalSelection}
                className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-400 hover:text-white transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>
                  {teacherMode === 'register'
                    ? roleTab === 'pengawas'
                      ? 'Kembali ke Login Pengawas Ujian'
                      : 'Kembali ke Login Admin Sekolah'
                    : 'Kembali ke Pilihan Portal'}
                </span>
              </button>
              <span className="text-[10px] font-mono uppercase tracking-wider text-slate-500">
                {roleTab === 'admin'
                  ? 'Portal: Admin Sekolah / Admin Utama'
                  : roleTab === 'pengawas'
                  ? 'Portal: Pengawas Ujian'
                  : 'Portal: Siswa'}
              </span>
            </div>
          )}

          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-950/70 border border-rose-800/80 text-rose-300 text-xs flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div className="p-3 rounded-xl bg-emerald-950/70 border border-emerald-800/80 text-emerald-300 text-xs flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          {roleTab === 'guru' || roleTab === 'pengawas' || roleTab === 'admin' ? (
            <div className="space-y-4">
              {roleTab === 'admin' && bootstrapStatus.loaded && !bootstrapStatus.hasAdmin && !bootstrapStatus.completed && (
                <div className="p-3 rounded-xl bg-amber-950/60 border border-amber-700/70 text-amber-200 text-[11px] leading-relaxed">
                  <div className="font-bold text-amber-300 mb-0.5">
                    Aktivasi Awal Admin Utama (Sekali Pakai)
                  </div>
                  Membutuhkan autentikasi <strong>Google Admin Utama</strong> yang terverifikasi serta{' '}
                  <strong>Kunci Aktivasi Rahasia</strong> dari konfigurasi server (
                  <code>BOOTSTRAP_ADMIN_SECRET</code>).
                  {!bootstrapStatus.bootstrapConfigured && (
                    <div className="mt-1.5 text-rose-300 font-medium">
                      Peringatan: Kunci aktivasi server belum dikonfigurasi pada environment Secrets.
                    </div>
                  )}
                </div>
              )}

              {/* Sub-mode switcher: Login vs Daftar Pengawas / Bootstrap Admin Pertama */}
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <button
                  type="button"
                  onClick={() => {
                    setTeacherMode('login');
                    setPengawasNeedsGoogleActivation(false);
                    setErrorMsg(null);
                    setSuccessMsg(null);
                  }}
                  className={`text-xs font-semibold pb-1 border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
                    teacherMode === 'login'
                      ? roleTab === 'admin'
                        ? 'border-amber-500 text-amber-400'
                        : roleTab === 'pengawas'
                        ? 'border-indigo-500 text-indigo-400'
                        : 'border-emerald-500 text-emerald-400'
                      : 'border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>
                    {roleTab === 'admin'
                      ? 'Masuk Admin Sekolah / Utama'
                      : roleTab === 'pengawas'
                      ? 'Masuk Pengawas Ujian'
                      : 'Masuk Guru Mapel'}
                  </span>
                </button>

                {roleTab === 'pengawas' && (
                  <button
                    type="button"
                    onClick={() => {
                      setTeacherMode('register');
                      setPengawasNeedsGoogleActivation(false);
                      setErrorMsg(null);
                      setSuccessMsg(null);
                    }}
                    className={`text-xs font-semibold pb-1 border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
                      teacherMode === 'register'
                        ? 'border-indigo-500 text-indigo-400'
                        : 'border-transparent text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>Daftar Pengawas</span>
                  </button>
                )}

                {roleTab === 'admin' &&
                  bootstrapStatus.loaded &&
                  !bootstrapStatus.hasAdmin &&
                  !bootstrapStatus.completed && (
                    <button
                      type="button"
                      onClick={() => {
                        setTeacherMode('register');
                        setErrorMsg(null);
                        setSuccessMsg(null);
                      }}
                      className={`text-xs font-semibold pb-1 border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
                        teacherMode === 'register'
                          ? 'border-amber-500 text-amber-400'
                          : 'border-transparent text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      <span>Buat Admin Pertama</span>
                    </button>
                  )}
              </div>

              {teacherMode === 'login' || (roleTab !== 'admin' && roleTab !== 'pengawas') ? (
                <form onSubmit={handleTeacherLogin} className="space-y-4">
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-slate-300">
                      {roleTab === 'admin'
                        ? 'Email Admin Sekolah / Admin Utama'
                        : roleTab === 'pengawas'
                        ? 'Email Pengawas Ujian (Belajar.id / Gmail)'
                        : 'Email Guru Mapel (Belajar.id / Gmail)'}
                    </label>
                    <div className="relative">
                      <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="email"
                        autoComplete="username"
                        value={teacherEmail}
                        onChange={(e) => setTeacherEmail(e.target.value)}
                        placeholder={
                          roleTab === 'admin'
                            ? 'admin@sekolah.sch.id'
                            : roleTab === 'pengawas'
                            ? 'pengawas@sekolah.sch.id'
                            : 'guru@sekolah.sch.id'
                        }
                        required
                        className={`w-full text-xs pl-10 pr-3.5 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 ${
                          roleTab === 'admin'
                            ? 'focus:ring-amber-500'
                            : roleTab === 'pengawas'
                            ? 'focus:ring-indigo-500'
                            : 'focus:ring-emerald-500'
                        }`}
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="block text-xs font-medium text-slate-300">
                        Kata Sandi
                      </label>
                    </div>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="current-password"
                        value={teacherPassword}
                        onChange={(e) => setTeacherPassword(e.target.value)}
                        placeholder="Masukkan kata sandi..."
                        required
                        className={`w-full text-xs pl-10 pr-10 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 ${
                          roleTab === 'admin'
                            ? 'focus:ring-amber-500'
                            : roleTab === 'pengawas'
                            ? 'focus:ring-indigo-500'
                            : 'focus:ring-emerald-500'
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? 'Sembunyikan sandi' : 'Lihat sandi'}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
                        title={showPassword ? 'Sembunyikan sandi' : 'Lihat sandi'}
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={isLoading || isGoogleSigningIn}
                    className={`w-full py-3 px-4 disabled:opacity-60 text-white font-semibold text-xs rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-lg ${
                      roleTab === 'admin'
                        ? 'bg-amber-600 hover:bg-amber-700 active:bg-amber-800'
                        : roleTab === 'pengawas'
                        ? 'bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800'
                        : 'bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800'
                    }`}
                  >
                    {isLoading ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <LogIn className="w-4 h-4" />
                    )}
                    <span>
                      {isLoading
                        ? 'Memverifikasi Akun...'
                        : roleTab === 'admin'
                        ? 'Masuk ke Dashboard Admin'
                        : roleTab === 'pengawas'
                        ? 'Masuk ke Ruang Pengawas Ujian'
                        : 'Masuk ke Dashboard Guru Mapel'}
                    </span>
                  </button>

                  <div className="relative py-1 flex items-center">
                    <div className="grow border-t border-slate-800" />
                    <span className="shrink mx-3 text-[10px] uppercase tracking-wider text-slate-500">
                      atau
                    </span>
                    <div className="grow border-t border-slate-800" />
                  </div>

                  <button
                    type="button"
                    onClick={handleGooglePortalLogin}
                    disabled={isLoading || isGoogleSigningIn}
                    className="w-full py-2.5 px-4 bg-[#0e172a] hover:bg-slate-800/90 border border-slate-700 text-slate-100 font-semibold text-xs rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                  >
                    {isGoogleSigningIn ? (
                      <Loader2 className="w-4 h-4 animate-spin text-amber-400 shrink-0" />
                    ) : (
                      <ShieldCheck
                        className={`w-4 h-4 shrink-0 ${
                          roleTab === 'admin'
                            ? 'text-amber-400'
                            : roleTab === 'pengawas'
                            ? 'text-indigo-400'
                            : 'text-emerald-400'
                        }`}
                      />
                    )}
                    <span>
                      {isGoogleSigningIn
                        ? 'Menghubungkan Akun Google...'
                        : roleTab === 'admin'
                        ? 'Masuk Admin dengan Google'
                        : roleTab === 'pengawas'
                        ? 'Masuk Pengawas dengan Google'
                        : 'Masuk Guru Mapel dengan Google'}
                    </span>
                  </button>

                  {roleTab === 'admin' && !bootstrapStatus.hasAdmin && !bootstrapStatus.completed && bootstrapStatus.loaded ? (
                    <div className="text-center pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setTeacherMode('register');
                          setErrorMsg(null);
                        }}
                        className="text-[11px] text-slate-400 hover:text-amber-400 transition-colors cursor-pointer"
                      >
                        Belum ada akun Admin Utama?{' '}
                        <span className="font-semibold underline">Buat Admin Pertama</span>
                      </button>
                    </div>
                  ) : roleTab === 'pengawas' ? (
                    <div className="text-center pt-1 space-y-1">
                      <button
                        type="button"
                        onClick={() => {
                          setTeacherMode('register');
                          setPengawasNeedsGoogleActivation(false);
                          setErrorMsg(null);
                          setSuccessMsg(null);
                        }}
                        className="text-[11px] text-slate-400 hover:text-indigo-400 transition-colors cursor-pointer"
                      >
                        Belum punya akun atau kata sandi Pengawas?{' '}
                        <span className="font-semibold underline">Daftar / Aktivasi Pengawas</span>
                      </button>
                      <p className="text-[10px] text-slate-500">
                        Pendaftaran baru memerlukan aktivasi oleh Admin Sekolah / Admin Utama.
                      </p>
                    </div>
                  ) : (
                    <p className="text-center text-[11px] text-slate-400 pt-1">
                      {roleTab === 'admin' ? (
                        <>
                          Akun Admin Sekolah tambahan dikelola oleh Admin Utama pada menu{' '}
                          <span className="text-slate-300 font-medium">Pengguna Guru &amp; Pengawas</span>.
                        </>
                      ) : (
                        <>
                          Akun Guru Mapel dikelola oleh{' '}
                          <span className="text-slate-300 font-medium">Admin Sekolah / Admin Utama</span>.
                        </>
                      )}
                    </p>
                  )}
                </form>
              ) : roleTab === 'pengawas' ? (
                <form onSubmit={(e) => void handlePengawasRegister(e, false)} className="space-y-3.5">
                  <div className="p-3 rounded-xl bg-indigo-950/50 border border-indigo-800/60 text-indigo-200 text-[11px] leading-relaxed">
                    Daftarkan akun <strong>Pengawas Ujian</strong> Anda. Jika email sudah diizinkan Admin di Allowlist sekolah, Anda bisa langsung mengaktifkan kata sandi lewat verifikasi Google; pendaftaran baru akan menunggu persetujuan Admin.
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-slate-300">
                      Nama Lengkap &amp; Gelar
                    </label>
                    <div className="relative">
                      <User className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={regName}
                        onChange={(e) => setRegName(e.target.value)}
                        placeholder="Contoh: Drs. Ahmad Fauzi"
                        required
                        className="w-full text-xs pl-10 pr-3.5 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-slate-300">
                      Email Pengawas (Belajar.id / Gmail)
                    </label>
                    <div className="relative">
                      <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="email"
                        autoComplete="email"
                        value={teacherEmail}
                        onChange={(e) => {
                          setTeacherEmail(e.target.value);
                          setPengawasNeedsGoogleActivation(false);
                        }}
                        placeholder="pengawas@sekolah.sch.id"
                        required
                        className="w-full text-xs pl-10 pr-3.5 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-slate-300">
                        Ruang / Tugas (Opsional)
                      </label>
                      <div className="relative">
                        <BookOpen className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={regSubject}
                          onChange={(e) => setRegSubject(e.target.value)}
                          placeholder="Pengawas Ruang 1"
                          className="w-full text-xs pl-8 pr-3 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-slate-300">
                        Asal Sekolah (Opsional)
                      </label>
                      <div className="relative">
                        <Building2 className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={regSchool}
                          onChange={(e) => setRegSchool(e.target.value)}
                          placeholder="SMPN 1 Pabedilan"
                          className="w-full text-xs pl-8 pr-3 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-slate-300">
                        Buat Kata Sandi
                      </label>
                      <div className="relative">
                        <Lock className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type={showRegPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          value={regPassword}
                          onChange={(e) => setRegPassword(e.target.value)}
                          placeholder="Minimal 8 karakter"
                          required
                          className="w-full text-xs pl-8 pr-8 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                        />
                        <button
                          type="button"
                          onClick={() => setShowRegPassword((prev) => !prev)}
                          aria-label={showRegPassword ? 'Sembunyikan sandi' : 'Lihat sandi'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
                        >
                          {showRegPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-slate-300">
                        Ulangi Kata Sandi
                      </label>
                      <div className="relative">
                        <Lock className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type={showRegPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          value={regConfirmPassword}
                          onChange={(e) => setRegConfirmPassword(e.target.value)}
                          placeholder="Ulangi sandi"
                          required
                          className="w-full text-xs pl-8 pr-3 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                    </div>
                  </div>

                  {pengawasNeedsGoogleActivation && (
                    <button
                      type="button"
                      onClick={() => void handlePengawasRegister(undefined, true)}
                      disabled={isLoading || isGoogleSigningIn}
                      className="w-full py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-semibold text-xs rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-md"
                    >
                      {isLoading || isGoogleSigningIn ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <ShieldCheck className="w-4 h-4" />
                      )}
                      <span>Verifikasi Google &amp; Aktifkan Sandi Pengawas</span>
                    </button>
                  )}

                  <button
                    type="submit"
                    disabled={isLoading || isGoogleSigningIn}
                    className="w-full py-3 px-4 disabled:opacity-60 text-white font-semibold text-xs rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-lg bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800"
                  >
                    {isLoading ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <UserPlus className="w-4 h-4" />
                    )}
                    <span>
                      {isLoading ? 'Mengirim Pendaftaran...' : 'Kirim Pendaftaran Pengawas'}
                    </span>
                  </button>

                  <div className="text-center pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setTeacherMode('login');
                        setPengawasNeedsGoogleActivation(false);
                        setErrorMsg(null);
                      }}
                      className="text-[11px] text-slate-400 hover:text-indigo-400 transition-colors cursor-pointer"
                    >
                      Sudah punya akun Pengawas aktif?{' '}
                      <span className="font-semibold underline">Masuk di sini</span>
                    </button>
                  </div>
                </form>
              ) : (
                <form onSubmit={handleTeacherRegister} className="space-y-3.5">
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-slate-300">
                      Nama Lengkap &amp; Gelar
                    </label>
                    <div className="relative">
                      <User className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={regName}
                        onChange={(e) => setRegName(e.target.value)}
                        placeholder="Contoh: Siti Rahayu, S.Pd."
                        required
                        className="w-full text-xs pl-10 pr-3.5 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-amber-500"
                      />
                    </div>
                  </div>

                  <div className="p-3 rounded-xl bg-[#0e172a] border border-amber-800/50 text-[11px] text-slate-300 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-400">Identitas Admin Utama (Google Auth):</span>
                      <span className="font-mono text-amber-300 truncate">
                        {firebaseUser?.email && firebaseUser.emailVerified
                          ? firebaseUser.email
                          : 'Verifikasi via Google saat aktivasi'}
                      </span>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-slate-300">
                      Kunci Aktivasi Admin Utama (Server Secret)
                    </label>
                    <div className="relative">
                      <KeyRound className="w-4 h-4 text-amber-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type={showActivationSecret ? 'text' : 'password'}
                        value={activationSecret}
                        onChange={(e) => setActivationSecret(e.target.value)}
                        placeholder="Masukkan BOOTSTRAP_ADMIN_SECRET (min. 32 karakter)"
                        autoComplete="off"
                        required
                        className="w-full font-mono text-xs pl-10 pr-10 py-2.5 bg-[#0e172a] border border-amber-700/60 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-amber-500"
                      />
                      <button
                        type="button"
                        onClick={() => setShowActivationSecret((prev) => !prev)}
                        aria-label={showActivationSecret ? 'Sembunyikan kunci aktivasi' : 'Lihat kunci aktivasi'}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
                        title={showActivationSecret ? 'Sembunyikan kunci aktivasi' : 'Lihat kunci aktivasi'}
                      >
                        {showActivationSecret ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-slate-300">
                        Jabatan / Tugas
                      </label>
                      <div className="relative">
                        <BookOpen className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={regSubject}
                          onChange={(e) => setRegSubject(e.target.value)}
                          placeholder="Kepala Lab / Proktor"
                          className="w-full text-xs pl-8 pr-3 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-amber-500"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-slate-300">
                        Asal Sekolah
                      </label>
                      <div className="relative">
                        <Building2 className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={regSchool}
                          onChange={(e) => setRegSchool(e.target.value)}
                          placeholder="SMPN 1..."
                          className="w-full text-xs pl-8 pr-3 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-amber-500"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-slate-300">
                        Sandi Lokal (Opsional)
                      </label>
                      <div className="relative">
                        <Lock className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type={showRegPassword ? 'text' : 'password'}
                          value={regPassword}
                          onChange={(e) => setRegPassword(e.target.value)}
                          placeholder="Opsional (min 8)"
                          className="w-full text-xs pl-8 pr-8 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-amber-500"
                        />
                        <button
                          type="button"
                          onClick={() => setShowRegPassword((prev) => !prev)}
                          aria-label={showRegPassword ? 'Sembunyikan sandi' : 'Lihat sandi'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
                        >
                          {showRegPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-slate-300">
                        Ulangi Sandi
                      </label>
                      <div className="relative">
                        <Lock className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type={showRegPassword ? 'text' : 'password'}
                          value={regConfirmPassword}
                          onChange={(e) => setRegConfirmPassword(e.target.value)}
                          placeholder="Ulangi sandi"
                          required={Boolean(regPassword)}
                          className="w-full text-xs pl-8 pr-3 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-amber-500"
                        />
                      </div>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={isLoading || isGoogleSigningIn}
                    className="w-full py-3 px-4 disabled:opacity-60 text-white font-semibold text-xs rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-lg bg-amber-600 hover:bg-amber-700 active:bg-amber-800"
                  >
                    {isLoading ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <UserPlus className="w-4 h-4" />
                    )}
                    <span>
                      {isLoading
                        ? 'Memverifikasi & Mengaktifkan...'
                        : 'Verifikasi Google & Aktifkan Admin Utama'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={handleGooglePortalLogin}
                    disabled={isLoading || isGoogleSigningIn}
                    className="w-full py-2.5 px-4 bg-[#0e172a] hover:bg-slate-800/90 border border-slate-700 text-slate-100 font-semibold text-xs rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                  >
                    {isGoogleSigningIn ? (
                      <Loader2 className="w-4 h-4 animate-spin text-amber-400 shrink-0" />
                    ) : (
                      <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0" />
                    )}
                    <span>
                      {isGoogleSigningIn
                        ? 'Menghubungkan Akun Google...'
                        : 'Masuk Admin dengan Google'}
                    </span>
                  </button>

                  <div className="text-center pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setTeacherMode('login');
                        setErrorMsg(null);
                      }}
                      className="text-[11px] text-slate-400 hover:text-emerald-400 transition-colors cursor-pointer"
                    >
                      Sudah punya akun? <span className="font-semibold underline">Masuk di sini</span>
                    </button>
                  </div>
                </form>
              )}
            </div>
          ) : (
            <form onSubmit={handleStudentLogin} className="space-y-4">
              {serverRegistryChecked && !serverHasRegistry && !serverOpenExamModeEnabled && (
                <div className="p-3 rounded-xl bg-amber-950/60 border border-amber-800/80 text-amber-200 text-xs flex items-start gap-2 leading-relaxed">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span>
                    Daftar peserta ujian belum tersedia. Hubungi Admin Utama atau Pengawas sekolah untuk mengunggah daftar peserta sebelum masuk ke ruang ujian.
                  </span>
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-medium text-slate-300">
                    Kode Token Ujian
                  </label>
                  {!import.meta.env.PROD && devDemoParticipants.length > 0 && (
                    <button
                      type="button"
                      onClick={handleFillStudentDemo}
                      className="text-[11px] text-sky-400 hover:text-sky-300 font-medium flex items-center gap-1 cursor-pointer"
                    >
                      <Sparkles className="w-3 h-3" />
                      <span>Isi Data Demo Peserta</span>
                    </button>
                  )}
                </div>

                {activeTokenOptions.length > 0 && (
                  <select
                    aria-label="Pilih Token yang Aktif"
                    value={
                      activeTokenOptions.some((o) => o.token === studentToken.trim().toUpperCase())
                        ? studentToken.trim().toUpperCase()
                        : ''
                    }
                    onChange={(e) => {
                      const val = e.target.value.toUpperCase();
                      if (val) {
                        setStudentToken(val);
                        setErrorMsg(null);
                      }
                    }}
                    className="w-full text-xs bg-[#0e172a] border border-sky-500/40 rounded-xl px-3 py-2 text-slate-200 focus:outline-hidden focus:ring-2 focus:ring-sky-500 cursor-pointer"
                  >
                    <option value="">
                      -- Pilih Token yang Aktif ({activeTokenOptions.length} tersedia) --
                    </option>
                    {activeTokenOptions.map((opt) => (
                      <option key={opt.token} value={opt.token}>
                        {opt.token} — {opt.quizTitle}
                        {opt.label ? ` (${opt.label})` : ''}
                      </option>
                    ))}
                  </select>
                )}

                <div className="relative">
                  <KeyRound className="w-4 h-4 text-sky-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={studentToken}
                    onChange={(e) => setStudentToken(e.target.value.toUpperCase())}
                    placeholder="Masukkan atau pilih kode token"
                    required
                    className="w-full font-mono text-sm font-bold tracking-widest pl-10 pr-3.5 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-sky-300 placeholder-slate-500 uppercase focus:outline-hidden focus:ring-2 focus:ring-sky-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <label className="block text-xs font-medium text-slate-300">
                      Kelas / Rombel
                    </label>
                    {participantClassOptions.length > 0 && manualKelasMode && (
                      <button
                        type="button"
                        onClick={() => setManualKelasMode(false)}
                        className="text-[10px] text-sky-400 hover:text-sky-300 cursor-pointer"
                      >
                        Pilih dari Daftar
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <BookOpen className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    {participantClassOptions.length > 0 && !manualKelasMode ? (
                      <select
                        aria-label="Pilih Kelas / Rombel"
                        value={
                          participantClassOptions.includes(studentKelas)
                            ? studentKelas
                            : ''
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === '__manual__') {
                            setManualKelasMode(true);
                            setAutoMatchedInfo(null);
                          } else {
                            setStudentKelas(val);
                            setErrorMsg(null);
                            setAutoMatchedInfo(val ? `Kelas terpilih (${val})` : null);
                          }
                        }}
                        required
                        className="w-full text-xs pl-9 pr-3 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white focus:outline-hidden focus:ring-2 focus:ring-sky-500 cursor-pointer"
                      >
                        <option value="">-- Pilih Kelas --</option>
                        {participantClassOptions.map((cls) => (
                          <option key={cls} value={cls}>
                            {cls}
                          </option>
                        ))}
                        <option value="__manual__">+ Ketik kelas manual...</option>
                      </select>
                    ) : (
                      <input
                        type="text"
                        value={studentKelas}
                        onChange={(e) => {
                          setStudentKelas(e.target.value);
                          setAutoMatchedInfo(null);
                        }}
                        placeholder="Contoh: VII-A"
                        required
                        className="w-full text-xs pl-9 pr-3 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-sky-500"
                      />
                    )}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-300">
                    NISN
                  </label>
                  <div className="relative">
                    <Hash className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      autoComplete="off"
                      value={studentNisn}
                      onChange={(e) => {
                        setStudentNisn(e.target.value.replace(/\D/g, ''));
                        setErrorMsg(null);
                      }}
                      placeholder="Masukkan angka NISN..."
                      required
                      className="w-full text-xs font-mono pl-9 pr-3 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-sky-500"
                    />
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">
                  Nama Lengkap Peserta
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    autoComplete="off"
                    value={studentName}
                    onChange={(e) => {
                      setStudentName(e.target.value);
                      setErrorMsg(null);
                    }}
                    placeholder="Nama lengkap sesuai kartu peserta ujian"
                    required
                    className="w-full text-xs pl-10 pr-3.5 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-sky-500"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="block text-xs font-medium text-slate-300">
                    Kode Akses Peserta (7 Digit)
                  </label>
                  <span
                    className={`text-[10px] font-semibold px-2 py-0.5 rounded-md border ${
                      isAccessCodeRequired || !serverOpenExamModeEnabled
                        ? 'bg-sky-950/70 text-sky-300 border-sky-800/70'
                        : 'bg-slate-900 text-slate-400 border-slate-700'
                    }`}
                  >
                    {isAccessCodeRequired || !serverOpenExamModeEnabled
                      ? 'Wajib 7 Angka'
                      : 'Opsional (Mode Ujian Terbuka)'}
                  </span>
                </div>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type={showAccessCode ? 'text' : 'password'}
                    inputMode="numeric"
                    pattern="[0-9]*"
                    maxLength={7}
                    autoComplete="off"
                    value={studentAccessCode}
                    onChange={(e) => {
                      setStudentAccessCode(e.target.value.replace(/\D/g, '').slice(0, 7));
                      setErrorMsg(null);
                    }}
                    placeholder="Masukkan 7 digit kode akses peserta"
                    required={isAccessCodeRequired}
                    className="w-full text-xs font-mono tracking-widest pl-10 pr-10 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-sky-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowAccessCode((prev) => !prev)}
                    aria-label={showAccessCode ? 'Sembunyikan kode akses' : 'Lihat kode akses'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
                    title={showAccessCode ? 'Sembunyikan kode akses' : 'Lihat kode akses'}
                  >
                    {showAccessCode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {autoMatchedInfo && (
                <div className="text-[11px] text-emerald-400 flex items-center gap-1.5 -mt-1">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{autoMatchedInfo}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={isLoading}
                className="w-full py-3 px-4 bg-sky-600 hover:bg-sky-700 active:bg-sky-800 disabled:opacity-60 text-white font-semibold text-xs rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-lg"
              >
                {isLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <ShieldCheck className="w-4 h-4" />
                )}
                <span>{isLoading ? 'Memverifikasi di Server...' : 'Masuk ke Portal Siswa'}</span>
              </button>

              <div className="pt-2 border-t border-slate-800/70 flex items-center justify-center gap-1.5 text-[11px] font-mono text-slate-400">
                {deviceType === 'HP / Tablet' ? (
                  <Smartphone className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                ) : (
                  <Monitor className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                )}
                <span className="truncate">{deviceType} · Device ID: {deviceId}</span>
              </div>
            </form>
          )}

          {/* Bantuan Login 4 Portal */}
          <div className="pt-3 border-t border-slate-800/80 space-y-2.5">
            <button
              type="button"
              onClick={() => setShowLoginHelp((prev) => !prev)}
              aria-expanded={showLoginHelp}
              className="w-full flex items-center justify-center gap-1.5 text-[11px] font-medium text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
            >
              <HelpCircle className="w-3.5 h-3.5 text-sky-400 shrink-0" />
              <span>
                {showLoginHelp ? 'Tutup Bantuan Login' : 'Bantuan Login & Panduan Portal'}
              </span>
            </button>

            {showLoginHelp && (
              <div className="p-3.5 rounded-xl bg-[#0e172a] border border-slate-800 text-[11px] text-slate-300 space-y-2 leading-relaxed">
                <div className="font-semibold text-white">Panduan Masuk Empat Portal CBT SPENPASA</div>
                <ul className="space-y-1.5 list-disc pl-4 text-slate-300">
                  <li>
                    <strong>Guru Mapel &amp; Pengawas Ujian:</strong> Masuk dengan email dan kata sandi atau akun Google sekolah yang sudah diaktifkan oleh Admin.
                  </li>
                  <li>
                    <strong>Admin Sekolah / Admin Utama:</strong> Gunakan portal Admin Sekolah untuk mengelola pengguna, daftar peserta, cadangan data, dan pengaturan integrasi.
                  </li>
                  <li>
                    <strong>Siswa (Peserta Ujian):</strong> Pilih token ujian aktif, isi kelas, NISN, nama lengkap sesuai kartu ujian, serta 7 digit kode akses peserta dari panitia/pengawas.
                  </li>
                </ul>
                <p className="text-[10px] text-slate-400">
                  Jika lupa kata sandi, kode akses 7 digit, atau perangkat terkunci, silakan hubungi Pengawas Ruang atau Admin Sekolah.
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <p className="text-center text-[11px] text-slate-500">
          CBT SPENPASA · Soalpintar.ai · SMPN 1 Pabedilan
        </p>
      </div>
    </div>
  );
};
