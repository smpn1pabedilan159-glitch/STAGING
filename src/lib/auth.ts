import {
  browserPopupRedirectResolver,
  onAuthStateChanged,
  signInAnonymously,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { auth, googleProvider } from './firebase';

export interface AuthInitState {
  ready: boolean;
  user: User | null;
  error: string | null;
}

let inFlightEnsurePromise: Promise<User | null> | null = null;
let inFlightGoogleSignInPromise: Promise<User | null> | null = null;
let inFlightPopupMutex: Promise<unknown> | null = null;
let popupRejectionGuardInstalled = false;
let initialAuthResolved = false;
let lastAuthErrorMessage: string | null = null;
const authTeardownHooks = new Set<() => void>();

export function isFirebasePendingPromiseAssertionError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error || '');
  return msg.includes('Pending promise was never set');
}

export function formatGooglePopupAuthError(error: unknown): string {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';
  if (code === 'auth/popup-closed-by-user') {
    return 'Jendela login Google ditutup sebelum proses masuk selesai. Silakan coba lagi.';
  }
  if (code === 'auth/cancelled-popup-request') {
    return 'Permintaan login Google dibatalkan karena ada jendela popup lain yang dibuka. Silakan coba sekali lagi.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Popup login Google diblokir oleh browser. Izinkan popup untuk situs ini lalu coba lagi.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Koneksi jaringan gagal saat menghubungi layanan autentikasi Google.';
  }
  if (code === 'auth/user-mismatch') {
    return 'Akun Google yang dipilih tidak sesuai dengan akun yang sedang aktif.';
  }
  if (isFirebasePendingPromiseAssertionError(error) || code === 'auth/internal-error') {
    return 'Sesi popup login Google terhenti sebelum selesai. Tutup jendela login yang tersisa dan coba masuk kembali.';
  }
  return error instanceof Error ? error.message : 'Gagal masuk dengan Google Firebase.';
}

function installPopupAssertionRejectionGuard(): void {
  if (popupRejectionGuardInstalled || typeof window === 'undefined') return;
  popupRejectionGuardInstalled = true;
  window.addEventListener('unhandledrejection', (event) => {
    if (isFirebasePendingPromiseAssertionError(event.reason)) {
      // Workaround upstream @firebase/auth 13.4.0 race in PopupOperation.onAuthEvent when popup closes/cancels mid-task
      event.preventDefault();
      inFlightGoogleSignInPromise = null;
      inFlightPopupMutex = null;
    }
  });
}

installPopupAssertionRejectionGuard();

export async function runExclusivePopupOperation<T>(task: () => Promise<T>): Promise<T> {
  if (inFlightEnsurePromise) {
    try {
      await inFlightEnsurePromise;
    } catch {
      // Ignore anonymous session init error before explicit Google popup
    }
  }
  if (inFlightPopupMutex) {
    throw new Error(
      'Proses autentikasi popup Google masih berjalan. Selesaikan atau tutup popup yang aktif terlebih dahulu.'
    );
  }
  const run = (async () => task())();
  inFlightPopupMutex = run;
  try {
    return await run;
  } finally {
    if (inFlightPopupMutex === run) {
      inFlightPopupMutex = null;
    }
  }
}

export function registerAuthTeardownHook(hook: () => void): () => void {
  authTeardownHooks.add(hook);
  return () => {
    authTeardownHooks.delete(hook);
  };
}

export function runAuthTeardownHooks(): void {
  for (const hook of Array.from(authTeardownHooks)) {
    try {
      hook();
    } catch {
      // Ignore listener teardown error
    }
  }
}

function formatAnonymousAuthError(error: unknown): string {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';
  if (code === 'auth/operation-not-allowed' || code === 'auth/admin-restricted-operation') {
    return 'Firebase Anonymous Authentication belum diaktifkan di Firebase Console (Authentication -> Sign-in method -> Anonymous).';
  }
  if (code === 'auth/network-request-failed') {
    return 'Gagal melakukan autentikasi anonim otomatis karena koneksi internet terputus.';
  }
  return error instanceof Error
    ? error.message
    : 'Gagal menginisialisasi autentikasi anonim Firebase.';
}

export function getLastAnonymousAuthError(): string | null {
  return lastAuthErrorMessage;
}

/**
 * Memastikan pengguna memiliki sesi Firebase Auth aktif.
 * - Jika pengguna sudah login (Anonim atau Google), TIDAK membuat akun anonim baru.
 * - Jika belum ada sesi aktif, menjalankan signInAnonymously(auth) secara otomatis dengan singleton guard.
 */
export async function ensureAnonymousSession(): Promise<User | null> {
  if (auth.currentUser) {
    initialAuthResolved = true;
    lastAuthErrorMessage = null;
    return auth.currentUser;
  }

  if (inFlightEnsurePromise) {
    return inFlightEnsurePromise;
  }

  inFlightEnsurePromise = new Promise<User | null>((resolve) => {
    let settled = false;
    const finish = (u: User | null) => {
      if (settled) return;
      settled = true;
      initialAuthResolved = true;
      inFlightEnsurePromise = null;
      resolve(u);
    };

    const unsubscribe = onAuthStateChanged(auth, async (current) => {
      unsubscribe();
      if (current) {
        lastAuthErrorMessage = null;
        finish(current);
        return;
      }
      // Double-check synchronous auth.currentUser in case a staff Google/Email session started concurrently
      if (auth.currentUser) {
        lastAuthErrorMessage = null;
        finish(auth.currentUser);
        return;
      }

      try {
        const cred = await signInAnonymously(auth);
        lastAuthErrorMessage = null;
        finish(cred.user);
      } catch (err) {
        lastAuthErrorMessage = formatAnonymousAuthError(err);
        console.warn('Automatic anonymous sign-in warning:', lastAuthErrorMessage);
        finish(null);
      }
    });
  });

  return inFlightEnsurePromise;
}

/**
 * Menunggu hingga pemeriksaan sesi auth awal (dan auto signInAnonymously jika belum ada sesi) selesai.
 * Seluruh operasi Firestore harus memanggil ini terlebih dahulu sebelum membaca/menulis.
 */
export async function waitForAuthReady(): Promise<User | null> {
  if (auth.currentUser && initialAuthResolved) {
    return auth.currentUser;
  }
  return ensureAnonymousSession();
}

/**
 * Berlangganan perubahan status auth secara real-time via onAuthStateChanged.
 * Tidak membuang sesi aktif dan otomatis memicu signInAnonymously(auth) hanya bila user === null.
 */
export function subscribeAuthState(
  onUserChange: (user: User | null, error: string | null) => void
): () => void {
  let active = true;
  let anonymousTriggered = false;
  let lastObservedUid: string | null = null;

  const unsubscribe = onAuthStateChanged(
    auth,
    async (nextUser) => {
      if (!active) return;

      if (nextUser) {
        if (lastObservedUid && lastObservedUid !== nextUser.uid) {
          runAuthTeardownHooks();
        }
        lastObservedUid = nextUser.uid;
        anonymousTriggered = false;
        initialAuthResolved = true;
        lastAuthErrorMessage = null;
        onUserChange(nextUser, null);
        return;
      }

      // Immediately detach protected listeners and clear React auth state BEFORE async anonymous sign-in
      lastObservedUid = null;
      runAuthTeardownHooks();
      onUserChange(null, null);

      if (!anonymousTriggered) {
        anonymousTriggered = true;
        const anonUser = await ensureAnonymousSession();
        if (!active) return;
        if (anonUser) {
          lastObservedUid = anonUser.uid;
          onUserChange(anonUser, null);
          return;
        }
        onUserChange(null, lastAuthErrorMessage);
        return;
      }

      onUserChange(null, lastAuthErrorMessage);
    },
    (err) => {
      if (!active) return;
      runAuthTeardownHooks();
      const msg = formatAnonymousAuthError(err);
      lastAuthErrorMessage = msg;
      onUserChange(null, msg);
    }
  );

  return () => {
    active = false;
    unsubscribe();
  };
}

export async function signInAdminWithGoogle(): Promise<User | null> {
  installPopupAssertionRejectionGuard();
  if (inFlightGoogleSignInPromise) {
    return inFlightGoogleSignInPromise;
  }

  const run = runExclusivePopupOperation(async () => {
    try {
      const result = await signInWithPopup(auth, googleProvider, browserPopupRedirectResolver);
      lastAuthErrorMessage = null;
      initialAuthResolved = true;
      return result.user;
    } catch (err) {
      throw new Error(formatGooglePopupAuthError(err));
    }
  });

  inFlightGoogleSignInPromise = run;
  try {
    return await run;
  } finally {
    if (inFlightGoogleSignInPromise === run) {
      inFlightGoogleSignInPromise = null;
    }
  }
}

export async function signOutCurrentSession(): Promise<void> {
  runAuthTeardownHooks();
  await signOut(auth);
}

export interface StaffEmailSignInResult {
  ok: boolean;
  user?: User;
  idToken?: string;
  providerDisabled?: boolean;
  rateLimited?: boolean;
  code?: string;
  message?: string;
}

/**
 * Autentikasi staf (Guru Mapel / Pengawas / Admin Sekolah) via Firebase Email/Password.
 * Tidak menimpa sesi anonim atau gagal keras jika provider Email/Password belum diaktifkan di Firebase Console.
 */
export async function signInStaffWithEmailPassword(
  email: string,
  password: string
): Promise<StaffEmailSignInResult> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !password) {
    return { ok: false, message: 'Email dan kata sandi wajib diisi.' };
  }
  try {
    const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
    const idToken = await cred.user.getIdToken();
    lastAuthErrorMessage = null;
    initialAuthResolved = true;
    return {
      ok: true,
      user: cred.user,
      idToken,
    };
  } catch (err) {
    const code =
      err && typeof err === 'object' && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    if (
      code === 'auth/operation-not-allowed' ||
      code === 'auth/admin-restricted-operation' ||
      code === 'auth/configuration-not-found'
    ) {
      return {
        ok: false,
        providerDisabled: true,
        code,
        message: 'Firebase Email/Password Sign-In belum diaktifkan di Firebase Console.',
      };
    }
    if (code === 'auth/too-many-requests') {
      return {
        ok: false,
        rateLimited: true,
        code,
        message: 'Terlalu banyak percobaan login Firebase. Silakan coba lagi beberapa saat.',
      };
    }
    return {
      ok: false,
      code,
      message: err instanceof Error ? err.message : 'Gagal masuk dengan Email/Password Firebase.',
    };
  }
}

export async function getFirebaseBearerToken(): Promise<string | null> {
  const activeUser = await waitForAuthReady();
  if (!activeUser) return null;
  try {
    return await activeUser.getIdToken();
  } catch {
    return null;
  }
}
