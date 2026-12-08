import { auth } from '../firebase';

let inMemoryStudentExamSessionToken: string | null = null;
let inMemoryTeacherSessionToken: string | null = null;
let interceptorInstalled = false;

export function setStudentExamSessionToken(token: string | null): void {
  const clean = typeof token === 'string' ? token.trim() : '';
  inMemoryStudentExamSessionToken = clean || null;
}

export function getStudentExamSessionToken(): string | null {
  return inMemoryStudentExamSessionToken;
}

export function setTeacherSessionToken(token: string | null): void {
  const clean = typeof token === 'string' ? token.trim() : '';
  inMemoryTeacherSessionToken = clean || null;
}

export function getTeacherSessionToken(): string | null {
  return inMemoryTeacherSessionToken;
}

/**
 * Memasang interceptor fetch ringan khusus permintaan same-origin ke `/api/*`
 * untuk menyertakan:
 * - `credentials: 'include'` (cookie teacher_session)
 * - `X-Requested-With: SoalPintar` (anti-CSRF)
 * - `Authorization: Bearer <Firebase ID Token | Teacher JWT>` jika aktif
 * - `X-Student-Session: <token>` jika sesi ujian siswa aktif di memori
 */
export function installApiAuthInterceptor(): void {
  if (typeof window === 'undefined' || interceptorInstalled) {
    return;
  }
  interceptorInstalled = true;

  const nativeFetch = window.fetch ? window.fetch.bind(window) : globalThis.fetch.bind(globalThis);

  const patchedFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input instanceof Request
            ? input.url
            : '';

    let isSameOriginApi = false;
    try {
      const resolved = new URL(rawUrl, window.location.origin);
      isSameOriginApi =
        resolved.origin === window.location.origin && resolved.pathname.startsWith('/api/');
    } catch {
      isSameOriginApi = false;
    }

    if (!isSameOriginApi) {
      return nativeFetch(input, init);
    }

    const mergedHeaders = new Headers(
      input instanceof Request ? input.headers : undefined
    );
    if (init?.headers) {
      const initHeaders = new Headers(init.headers);
      initHeaders.forEach((value, key) => {
        mergedHeaders.set(key, value);
      });
    }

    if (!mergedHeaders.has('X-Requested-With')) {
      mergedHeaders.set('X-Requested-With', 'SoalPintar');
    }

    if (!mergedHeaders.has('Authorization')) {
      if (inMemoryTeacherSessionToken) {
        mergedHeaders.set('Authorization', `Bearer ${inMemoryTeacherSessionToken}`);
      } else if (
        auth.currentUser &&
        !auth.currentUser.isAnonymous &&
        auth.currentUser.emailVerified &&
        auth.currentUser.email
      ) {
        try {
          const idToken = await auth.currentUser.getIdToken();
          if (idToken) {
            mergedHeaders.set('Authorization', `Bearer ${idToken}`);
          }
        } catch {
          // Biarkan tetap berjalan menggunakan cookie teacher_session
        }
      }
    }

    if (!mergedHeaders.has('X-Student-Session') && inMemoryStudentExamSessionToken) {
      mergedHeaders.set('X-Student-Session', inMemoryStudentExamSessionToken);
    }

    const nextInit: RequestInit = {
      ...init,
      credentials: init?.credentials ?? 'include',
      headers: mergedHeaders,
    };

    return nativeFetch(input, nextInit);
  };

  try {
    Object.defineProperty(window, 'fetch', {
      value: patchedFetch,
      writable: true,
      configurable: true,
    });
  } catch (err) {
    console.warn('Failed to define window.fetch property via Object.defineProperty:', err);
  }
}
