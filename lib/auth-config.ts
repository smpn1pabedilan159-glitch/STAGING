import crypto from 'node:crypto';
import type { CookieOptions, Request } from 'express';

export const TEACHER_SESSION_COOKIE_NAME = 'teacher_session';
export const STUDENT_SESSION_COOKIE_NAME = 'student_exam_session';

export type RuntimeSecretMode = 'development' | 'preview' | 'production';

export interface StartupSecretStatus {
  mode: RuntimeSecretMode;
  secretSource: 'env' | 'ephemeral-preview' | 'ephemeral-runtime' | 'local-dev-default';
  ephemeral: boolean;
}

/**
 * Nilai default khusus development lokal agar mudah dijalankan saat develop.
 * Nilai ini JUGA didaftarkan ke DISALLOWED_DEFAULT_SECRETS sehingga dijamin
 * ditolak (fail-fast) jika terbawa ke mode production/non-development.
 */
const LOCAL_DEV_ONLY_JWT_SECRET =
  'soalpintar-local-dev-jwt-secret-only-not-for-production';

const MIN_PRODUCTION_SECRET_LENGTH = 32;

const DISALLOWED_DEFAULT_SECRETS = new Set<string>([
  LOCAL_DEV_ONLY_JWT_SECRET.toLowerCase(),
  'soalpintar-dev-preview-jwt-secret-key-2026-v1',
  'my_jwt_secret',
  'my-jwt-secret',
  'my_session_secret',
  'my-session-secret',
  'my_auth_secret',
  'my-auth-secret',
  'jwt_secret',
  'auth_secret',
  'session_secret',
  'secret_key',
  'signing_key',
  'secret',
  'secret-key',
  'my_secret_key',
  'my-secret-key',
  'your-secret-key',
  'your_secret_key',
  'changeme',
  'change-me',
  'change_me',
  'replace-me',
  'replace_me',
  'default',
  'default-secret',
  'default_secret',
  'dev-secret',
  'dev_secret',
  'development-secret',
  'development_secret',
  'preview-secret',
  'preview_secret',
  'test-secret',
  'test_secret',
  'password',
  '123456',
  '12345678',
  'admin',
  'supersecret',
]);

let cachedRuntimeSecret: string | null = null;
let cachedSecretStatus: StartupSecretStatus | null = null;

function extractHostname(rawUrl: string | undefined): string {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  try {
    return new URL(clean).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function detectRuntimeMode(): RuntimeSecretMode {
  const explicitPreviewFlag = String(
    process.env.PREVIEW_MODE || process.env.IS_PREVIEW || ''
  )
    .trim()
    .toLowerCase();
  const nodeEnv = String(process.env.NODE_ENV || '')
    .trim()
    .toLowerCase();
  const appEnv = String(process.env.APP_ENV || '')
    .trim()
    .toLowerCase();
  const genericEnv = String(process.env.ENV || process.env.GO_ENV || '')
    .trim()
    .toLowerCase();
  const vercelEnv = String(process.env.VERCEL_ENV || '')
    .trim()
    .toLowerCase();
  const ephemeralFlag = String(process.env.EPHEMERAL_SECRET_MODE || '')
    .trim()
    .toLowerCase();

  if (explicitPreviewFlag !== 'false') {
    const appHost = extractHostname(process.env.APP_URL);
    const sharedHost = extractHostname(process.env.SHARED_APP_URL);
    const isAiStudioPreviewHost =
      appHost.startsWith('ais-pre-') || sharedHost.startsWith('ais-pre-');

    if (
      appEnv === 'preview' ||
      genericEnv === 'preview' ||
      nodeEnv === 'preview' ||
      explicitPreviewFlag === 'true' ||
      ephemeralFlag === 'true' ||
      vercelEnv === 'preview' ||
      isAiStudioPreviewHost
    ) {
      return 'preview';
    }
  }

  // Jika ENV, GO_ENV, atau APP_ENV secara eksplisit diset selain 'development', fail-closed ke production
  if (
    (appEnv && appEnv !== 'development') ||
    (genericEnv && genericEnv !== 'development')
  ) {
    return 'production';
  }

  if (
    nodeEnv === 'development' ||
    (nodeEnv === 'test' && appEnv !== 'production' && genericEnv !== 'production') ||
    (!nodeEnv && (appEnv === 'development' || genericEnv === 'development'))
  ) {
    return 'development';
  }

  return 'production';
}

export function isDisallowedDefaultOrWeakSecret(rawSecret: string): boolean {
  const trimmed = String(rawSecret || '').trim();
  if (!trimmed) return true;

  const normalized = trimmed.toLowerCase();
  if (DISALLOWED_DEFAULT_SECRETS.has(normalized)) {
    return true;
  }

  if (/^my_[a-z0-9_]*secret$/i.test(trimmed)) {
    return true;
  }

  if (trimmed.length < MIN_PRODUCTION_SECRET_LENGTH) {
    return true;
  }

  // Tolak string berulang dengan entropi sangat rendah (misal "aaaaaaaaaaaaaaaa")
  if (new Set(trimmed).size < 4) {
    return true;
  }

  return false;
}

export function initializeStartupSecrets(): StartupSecretStatus {
  if (typeof window !== 'undefined') {
    throw new Error(
      '[Startup Security] FATAL: Konfigurasi secret hanya boleh dimuat di sisi server.'
    );
  }

  if (cachedRuntimeSecret && cachedSecretStatus) {
    return cachedSecretStatus;
  }

  const mode = detectRuntimeMode();
  const jwtSecret = String(process.env.JWT_SECRET || '').trim();
  const secondaryCandidates: Array<{ name: string; value: string }> = [
    { name: 'AUTH_SECRET', value: String(process.env.AUTH_SECRET || '').trim() },
    { name: 'SECRET_KEY', value: String(process.env.SECRET_KEY || '').trim() },
    {
      name: 'SESSION_SECRET',
      value: String(process.env.SESSION_SECRET || '').trim(),
    },
    { name: 'SIGNING_KEY', value: String(process.env.SIGNING_KEY || '').trim() },
  ];

  const primaryCandidate =
    jwtSecret.length > 0
      ? { name: 'JWT_SECRET', value: jwtSecret }
      : secondaryCandidates.find((entry) => entry.value.length > 0);
  const envLabel =
    process.env.NODE_ENV ||
    process.env.APP_ENV ||
    process.env.ENV ||
    process.env.GO_ENV ||
    'unset';

  if (mode === 'production') {
    if (!jwtSecret) {
      throw new Error(
        `[Startup Security] FATAL (${envLabel}): Environment variable JWT_SECRET wajib diset pada mode production (minimal ${MIN_PRODUCTION_SECRET_LENGTH} karakter acak; fallback secret sementara maupun AUTH_SECRET/SECRET_KEY tidak diizinkan di production).`
      );
    }

    if (isDisallowedDefaultOrWeakSecret(jwtSecret)) {
      throw new Error(
        `[Startup Security] FATAL: JWT_SECRET menggunakan nilai default, placeholder, atau kunci yang terlalu lemah pada mode production (${envLabel}). Atur secret acak minimal ${MIN_PRODUCTION_SECRET_LENGTH} karakter sebelum menjalankan aplikasi.`
      );
    }

    cachedRuntimeSecret = jwtSecret;
    cachedSecretStatus = {
      mode,
      secretSource: 'env',
      ephemeral: false,
    };
    return cachedSecretStatus;
  }

  if (primaryCandidate && !isDisallowedDefaultOrWeakSecret(primaryCandidate.value)) {
    cachedRuntimeSecret = primaryCandidate.value;
    cachedSecretStatus = {
      mode,
      secretSource: 'env',
      ephemeral: false,
    };
    return cachedSecretStatus;
  }

  if (mode === 'preview') {
    const ephemeralSecret = crypto.randomBytes(32).toString('hex');
    cachedRuntimeSecret = ephemeralSecret;
    cachedSecretStatus = {
      mode,
      secretSource: 'ephemeral-preview',
      ephemeral: true,
    };
    console.warn(
      '[Startup Security] PERINGATAN (Mode Preview/Ephemeral): JWT_SECRET/SESSION_SECRET belum diatur atau masih default. Menghasilkan secret acak per-proses saat runtime; secret bersifat sementara (ephemeral) sehingga sesi dan token tidak akan bertahan lintas restart.'
    );
    return cachedSecretStatus;
  }

  // Mode development: gunakan default lokal khusus development (ditolak otomatis di production)
  cachedRuntimeSecret = LOCAL_DEV_ONLY_JWT_SECRET;
  cachedSecretStatus = {
    mode: 'development',
    secretSource: 'local-dev-default',
    ephemeral: false,
  };
  console.info(
    '[Startup Security] Info (Mode Development): JWT_SECRET belum diatur; menggunakan secret default khusus pengembangan lokal (diblokir di production).'
  );
  return cachedSecretStatus;
}

export function resetStartupSecretsForTest(): void {
  cachedRuntimeSecret = null;
  cachedSecretStatus = null;
}

export function getJwtSecretString(): string {
  if (!cachedRuntimeSecret) {
    initializeStartupSecrets();
  }
  if (!cachedRuntimeSecret) {
    throw new Error(
      '[Startup Security] FATAL: Kunci kriptografi sesi tidak tersedia.'
    );
  }
  return cachedRuntimeSecret;
}

export const JWT_ISSUER = 'soalpintar.ai';
export const JWT_AUDIENCE = 'soalpintar-teacher-api';
export const STUDENT_SESSION_ISSUER = 'soalpintar.ai';
export const STUDENT_SESSION_AUDIENCE = 'soalpintar-student-exam';

export function getTeacherJwtSecret(): Uint8Array {
  return new TextEncoder().encode(getJwtSecretString());
}

/**
 * Mengembalikan daftar kunci verifikasi JWT guru (kunci aktif + opsional JWT_SECRET_PREVIOUS)
 * agar rotasi secret di production dapat berjalan tanpa memutus seluruh sesi secara tiba-tiba.
 */
export function getTeacherJwtVerificationSecrets(): Uint8Array[] {
  const keys: Uint8Array[] = [getTeacherJwtSecret()];
  const previousRaw = String(process.env.JWT_SECRET_PREVIOUS || '').trim();
  if (previousRaw && !isDisallowedDefaultOrWeakSecret(previousRaw)) {
    keys.push(new TextEncoder().encode(previousRaw));
  }
  return keys;
}

/**
 * Menghasilkan kunci HMAC terpisah (domain-separated) untuk token sesi ujian siswa
 * agar tidak berbagi raw secret dengan JWT sesi guru/admin.
 */
export function getStudentSessionSecret(): Uint8Array {
  const derived = crypto
    .createHmac('sha256', getJwtSecretString())
    .update('soalpintar-student-session-v1', 'utf8')
    .digest();
  return new Uint8Array(derived);
}

export type TrustProxySetting = number | boolean | string[];

const ALLOWED_PROXY_PRESETS = new Set(['loopback', 'linklocal', 'uniquelocal']);
const SAFE_PROXY_IP_CIDR_REGEX = /^[0-9a-fA-F:./]+$/;

export class InsecureCookieTransportError extends Error {
  public readonly statusCode = 403;

  constructor(
    message = 'Cookie autentikasi sensitif ditolak pada koneksi non-HTTPS di mode production.'
  ) {
    super(message);
    this.name = 'InsecureCookieTransportError';
  }
}

/**
 * Mengunci konfigurasi Express `trust proxy` secara eksplisit (tidak pernah `true` atau wildcard).
 * Mendukung `TRUST_PROXY_IPS` (daftar preset `loopback`/`linklocal`/`uniquelocal` atau IP/CIDR tepercaya)
 * atau `TRUST_PROXY_HOPS` (jumlah hop integer terikat 0..10, default 1).
 */
export function getTrustProxyConfig(): TrustProxySetting {
  const rawIps = String(
    process.env.TRUST_PROXY_IPS || process.env.TRUST_PROXY_SUBNETS || ''
  ).trim();

  if (rawIps) {
    const lowerRaw = rawIps.toLowerCase();
    if (lowerRaw === 'false' || lowerRaw === 'off' || lowerRaw === 'no' || lowerRaw === '0') {
      return false;
    }
    if (lowerRaw === 'true' || lowerRaw === '*' || lowerRaw === 'all') {
      throw new Error(
        '[Startup Security] FATAL: TRUST_PROXY_IPS tidak boleh memakai true atau wildcard.'
      );
    }

    const entries = rawIps
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

    if (entries.length === 0) {
      throw new Error(
        '[Startup Security] FATAL: TRUST_PROXY_IPS kosong setelah parsing.'
      );
    }

    for (const entry of entries) {
      const normalized = entry.toLowerCase();
      if (
        !ALLOWED_PROXY_PRESETS.has(normalized) &&
        !SAFE_PROXY_IP_CIDR_REGEX.test(entry)
      ) {
        throw new Error(
          `[Startup Security] FATAL: Entri TRUST_PROXY_IPS tidak valid: ${entry}`
        );
      }
    }

    return entries;
  }

  const rawHops = String(process.env.TRUST_PROXY_HOPS || '').trim();
  if (!rawHops) {
    return 1;
  }

  const lowerHops = rawHops.toLowerCase();
  if (lowerHops === 'false' || lowerHops === 'off' || lowerHops === 'no') {
    return false;
  }
  if (lowerHops === 'true' || lowerHops === '*' || lowerHops === 'all') {
    throw new Error(
      '[Startup Security] FATAL: TRUST_PROXY_HOPS harus berupa angka hop tepercaya, bukan true/wildcard.'
    );
  }

  const parsedHops = Number(rawHops);
  if (!Number.isInteger(parsedHops) || parsedHops < 0 || parsedHops > 10) {
    throw new Error(
      `[Startup Security] FATAL: TRUST_PROXY_HOPS harus integer 0..10 (diterima: ${rawHops}).`
    );
  }

  return parsedHops === 0 ? false : parsedHops;
}

/**
 * Mem-parse URL mentah menjadi `origin` terkanonisasi (`https://host[:port]` atau `http://host[:port]`).
 * Menolak skema berbahaya, wildcard, maupun string malformed.
 */
export function parseValidOrigin(rawValue: unknown): string | null {
  if (typeof rawValue !== 'string') return null;
  const trimmed = rawValue.trim();
  if (!trimmed || trimmed === '*' || trimmed.toLowerCase() === 'null') {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (!parsed.hostname) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Mengembalikan daftar allowlist origin tepercaya dari `ALLOWED_ORIGINS` (dipisah koma),
 * dinormalisasi dengan `new URL(...).origin` untuk pencocokan eksak `Set.has(...)`.
 */
export function getAllowedOriginsSet(): Set<string> {
  const raw = String(process.env.ALLOWED_ORIGINS || '').trim();
  const allowed = new Set<string>();
  if (!raw) {
    return allowed;
  }

  for (const part of raw.split(',')) {
    const parsedOrigin = parseValidOrigin(part);
    if (parsedOrigin) {
      allowed.add(parsedOrigin);
    }
  }

  return allowed;
}

export function getVerifiedRequestOrigin(req: Request): string | null {
  if (req.secure !== true) {
    return null;
  }
  const hostHeader =
    typeof req.get === 'function' ? req.get('host') : req.headers?.host;
  const cleanHost = String(hostHeader || '').trim();
  if (!cleanHost || /[\s/\\]/.test(cleanHost)) {
    return null;
  }
  return parseValidOrigin(`https://${cleanHost}`);
}

export function getMatchedAllowedOrigin(
  req: Request,
  allowedOrigins: Set<string> = getAllowedOriginsSet()
): string | null {
  const headerOrigin = parseValidOrigin(req.headers?.origin);
  if (headerOrigin && allowedOrigins.has(headerOrigin)) {
    return headerOrigin;
  }

  // Fallback referer hanya jika origin tidak dikirim, dan tetap wajib lulus new URL(...).origin + Set.has(...)
  if (!req.headers?.origin) {
    const refererOrigin = parseValidOrigin(req.headers?.referer);
    if (refererOrigin && allowedOrigins.has(refererOrigin)) {
      return refererOrigin;
    }
  }

  return null;
}

/**
 * Hanya mempercayai `req.secure` hasil verifikasi `trust proxy` Express.
 * Tidak pernah mempercayai header mentah `origin`, `referer`, atau `x-forwarded-proto` secara manual.
 */
export function isHttpsRequest(req: Request): boolean {
  return req.secure === true;
}

export function getTeacherCookieOptions(req: Request): CookieOptions {
  const isVerifiedHttps = isHttpsRequest(req);

  if (!isVerifiedHttps) {
    const isTestHttpAllowed =
      String(process.env.NODE_ENV || '').trim().toLowerCase() === 'test' &&
      String(process.env.APP_ENV || '').trim().toLowerCase() !== 'production';
    if (detectRuntimeMode() === 'production' && !isTestHttpAllowed) {
      throw new InsecureCookieTransportError(
        'Penolakan keamanan: cookie autentikasi sensitif tidak boleh dikirim melalui HTTP non-terenkripsi (req.secure === false) di mode production.'
      );
    }

    // Local development / preview HTTP: gunakan secure: false dan hindari sameSite: 'none'
    return {
      httpOnly: true,
      sameSite: 'lax',
      secure: false,
      path: '/',
      maxAge: 28800 * 1000,
    };
  }

  const allowedOrigins = getAllowedOriginsSet();
  const matchedAllowedOrigin = getMatchedAllowedOrigin(req, allowedOrigins);
  const selfOrigin = getVerifiedRequestOrigin(req);
  const secFetchSite = String(req.headers?.['sec-fetch-site'] || '')
    .trim()
    .toLowerCase();

  const isTrustedHttpsOrigin = Boolean(
    matchedAllowedOrigin && matchedAllowedOrigin.startsWith('https://')
  );
  const isCrossSiteContext = Boolean(
    matchedAllowedOrigin &&
      ((selfOrigin && matchedAllowedOrigin !== selfOrigin) ||
        secFetchSite === 'cross-site' ||
        !selfOrigin)
  );

  const selfHost = selfOrigin ? extractHostname(selfOrigin) : '';
  const appHost = extractHostname(process.env.APP_URL);
  const sharedHost = extractHostname(process.env.SHARED_APP_URL);
  const isAiStudioHost =
    selfHost.startsWith('ais-dev-') ||
    selfHost.startsWith('ais-pre-') ||
    appHost.startsWith('ais-dev-') ||
    appHost.startsWith('ais-pre-') ||
    sharedHost.startsWith('ais-pre-') ||
    selfHost.endsWith('.run.app');
  const isAiStudioPreviewIframe = secFetchSite === 'cross-site' && isAiStudioHost;

  // sameSite: 'none' + partitioned: true hanya diizinkan saat secure === true DAN origin HTTPS terdaftar di ALLOWED_ORIGINS dalam konteks cross-site tepercaya
  // (serta konteks iframe AI Studio / Cloud Run yang terverifikasi HTTPS)
  if ((isTrustedHttpsOrigin && isCrossSiteContext) || isAiStudioPreviewIframe) {
    return {
      httpOnly: true,
      sameSite: 'none',
      secure: true,
      partitioned: true,
      path: '/',
      maxAge: 28800 * 1000,
    };
  }

  // Same-site HTTPS standar menggunakan sameSite: 'lax' + secure: true
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: true,
    path: '/',
    maxAge: 28800 * 1000,
  };
}

export function getTeacherClearCookieOptions(req: Request): CookieOptions {
  const { maxAge: _ignored, ...rest } = getTeacherCookieOptions(req);
  return rest;
}

export function getStudentCookieOptions(req: Request): CookieOptions {
  return {
    ...getTeacherCookieOptions(req),
    maxAge: 43200 * 1000, // 12 jam
  };
}

export function getStudentClearCookieOptions(req: Request): CookieOptions {
  const { maxAge: _ignored, ...rest } = getStudentCookieOptions(req);
  return rest;
}

/**
 * Memvalidasi header `Origin` / `Referer` dengan parsing kanonikal (`new URL(...).origin`)
 * dan pencocokan eksak (`Set.has(...)`) terhadap `ALLOWED_ORIGINS`, tidak pernah memakai
 * wildcard (`*`) atau refleksi nilai header mentah.
 */
export function isAllowedCrossOriginRequest(
  req: Request,
  allowedOrigins: Set<string> = getAllowedOriginsSet()
): { allowed: boolean; corsOrigin: string | null } {
  const rawOrigin = req.headers?.origin;
  if (typeof rawOrigin !== 'string' || !rawOrigin.trim()) {
    return { allowed: true, corsOrigin: null };
  }

  const parsedOrigin = parseValidOrigin(rawOrigin);
  if (!parsedOrigin) {
    return { allowed: false, corsOrigin: null };
  }

  // Same-origin dengan host terverifikasi server selalu diizinkan (tanpa perlu header CORS lintas-origin)
  const proto = req.secure === true ? 'https' : req.protocol || 'http';
  const hostHeader =
    typeof req.get === 'function' ? req.get('host') : req.headers?.host;
  const cleanHost = String(hostHeader || '').trim();
  const selfOrigin =
    cleanHost && !/[\s/\\]/.test(cleanHost)
      ? parseValidOrigin(`${proto}://${cleanHost}`)
      : null;

  if (allowedOrigins.has(parsedOrigin)) {
    return { allowed: true, corsOrigin: parsedOrigin };
  }

  if (selfOrigin && parsedOrigin === selfOrigin) {
    return { allowed: true, corsOrigin: null };
  }

  // Izinkan origin resmi milik server sendiri dari konfigurasi APP_URL / SHARED_APP_URL
  // (mis. saat proxy Nginx lokal meneruskan X-Forwarded-Proto: http di balik terminasi TLS eksternal)
  const configuredAppOrigin = parseValidOrigin(process.env.APP_URL);
  const configuredSharedOrigin = parseValidOrigin(process.env.SHARED_APP_URL);
  if (
    (configuredAppOrigin && parsedOrigin === configuredAppOrigin) ||
    (configuredSharedOrigin && parsedOrigin === configuredSharedOrigin)
  ) {
    return { allowed: true, corsOrigin: null };
  }

  return { allowed: false, corsOrigin: null };
}

/**
 * Validasi anti-CSRF tambahan untuk request mutasi (POST/PUT/PATCH/DELETE)
 * khususnya saat header `Origin` tidak dikirim oleh browser/form sederhana.
 */
export function isCsrfSafeMutationRequest(req: Request): boolean {
  const method = String(req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }

  const secFetchSite = String(req.headers?.['sec-fetch-site'] || '')
    .trim()
    .toLowerCase();
  const hasOrigin =
    typeof req.headers?.origin === 'string' && req.headers.origin.trim().length > 0;

  if (!hasOrigin) {
    if (secFetchSite === 'cross-site') {
      return false;
    }
    const contentType = String(req.headers?.['content-type'] || '').toLowerCase();
    const hasCustomHeader = Boolean(
      req.headers?.['x-requested-with'] ||
        req.headers?.authorization ||
        req.headers?.['x-student-session']
    );
    if (!contentType.includes('application/json') && !hasCustomHeader) {
      return false;
    }
  }

  return true;
}

