import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDisallowedDefaultOrWeakSecret } from './auth-config.ts';

export const BOOTSTRAPPED_PRIMARY_ADMIN_EMAIL = 'smpn1pabedilan.159@gmail.com';
export const MIN_BOOTSTRAP_SECRET_BYTES = 32;
export const MAX_BOOTSTRAP_SECRET_LENGTH = 512;

const EXTRA_DISALLOWED_PLACEHOLDER_PATTERNS: RegExp[] = [
  /^(my_|your_|test_|dev_|demo_|sample_|dummy_|placeholder|example|changeme|change_me|replace_me|bootstrap_secret|default_)/i,
  /^(secret|password|admin|root|token|key)[_-]?(123|000|abc|test)/i,
];

export type BootstrapSecretConfigValidation =
  | { configured: true; secret: string }
  | { configured: false; reason: string };

function calculateShannonEntropy(value: string): number {
  if (!value) return 0;
  const counts = new Map<string, number>();
  for (const ch of value) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  const len = value.length;
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function hasRepeatingPattern(value: string): boolean {
  const len = value.length;
  for (let period = 1; period <= Math.floor(len / 2); period += 1) {
    if (len % period !== 0) continue;
    const chunk = value.slice(0, period);
    if (chunk.repeat(len / period) === value) {
      return true;
    }
  }
  return false;
}

/**
 * Memvalidasi bahwa `BOOTSTRAP_ADMIN_SECRET` telah diset pada environment server,
 * bukan nilai default/placeholder, dan memiliki entropi tinggi minimal 32 byte acak.
 */
export function validateBootstrapAdminSecretConfig(
  rawSecret: unknown = process.env.BOOTSTRAP_ADMIN_SECRET
): BootstrapSecretConfigValidation {
  if (typeof rawSecret !== 'string') {
    return {
      configured: false,
      reason: 'BOOTSTRAP_ADMIN_SECRET belum dikonfigurasi pada environment server.',
    };
  }

  const trimmed = rawSecret.trim();
  if (!trimmed) {
    return {
      configured: false,
      reason: 'BOOTSTRAP_ADMIN_SECRET kosong pada environment server.',
    };
  }

  if (/[\s\0]/.test(trimmed)) {
    return {
      configured: false,
      reason: 'BOOTSTRAP_ADMIN_SECRET tidak boleh mengandung spasi atau karakter kontrol.',
    };
  }

  if (trimmed.length > MAX_BOOTSTRAP_SECRET_LENGTH) {
    return {
      configured: false,
      reason: 'BOOTSTRAP_ADMIN_SECRET melebihi panjang maksimum yang diizinkan.',
    };
  }

  if (
    isDisallowedDefaultOrWeakSecret(trimmed) ||
    EXTRA_DISALLOWED_PLACEHOLDER_PATTERNS.some((re) => re.test(trimmed))
  ) {
    return {
      configured: false,
      reason: 'BOOTSTRAP_ADMIN_SECRET tidak boleh menggunakan nilai default atau placeholder.',
    };
  }

  const isPureHex = /^[0-9a-f]+$/i.test(trimmed);
  if (isPureHex) {
    if (trimmed.length < MIN_BOOTSTRAP_SECRET_BYTES * 2) {
      return {
        configured: false,
        reason: 'BOOTSTRAP_ADMIN_SECRET format hex minimal harus 64 karakter (32 byte acak).',
      };
    }
  } else if (Buffer.byteLength(trimmed, 'utf8') < MIN_BOOTSTRAP_SECRET_BYTES) {
    return {
      configured: false,
      reason: 'BOOTSTRAP_ADMIN_SECRET minimal harus memiliki panjang setara 32 byte acak.',
    };
  }

  if (hasRepeatingPattern(trimmed)) {
    return {
      configured: false,
      reason: 'BOOTSTRAP_ADMIN_SECRET mengandung pola berulang dan tidak memenuhi syarat entropi.',
    };
  }

  const uniqueChars = new Set(trimmed).size;
  if (uniqueChars < 10) {
    return {
      configured: false,
      reason: 'BOOTSTRAP_ADMIN_SECRET memiliki variasi karakter terlalu rendah.',
    };
  }

  const entropy = calculateShannonEntropy(trimmed);
  if (entropy < 3.0) {
    return {
      configured: false,
      reason: 'BOOTSTRAP_ADMIN_SECRET tidak memenuhi syarat entropi tinggi.',
    };
  }

  return { configured: true, secret: trimmed };
}

/**
 * Memvalidasi format dan panjang input sebelum melakukan perbandingan constant-time.
 */
export function verifyBootstrapActivationSecret(
  suppliedRaw: unknown,
  configuredSecret: string
): boolean {
  if (typeof suppliedRaw !== 'string' || typeof configuredSecret !== 'string') {
    return false;
  }

  // Validasi format & panjang input terlebih dahulu (tanpa normalisasi berbahaya)
  if (!suppliedRaw || suppliedRaw.trim() !== suppliedRaw || /[\s\0]/.test(suppliedRaw)) {
    return false;
  }
  if (
    suppliedRaw.length < MIN_BOOTSTRAP_SECRET_BYTES ||
    suppliedRaw.length > MAX_BOOTSTRAP_SECRET_LENGTH
  ) {
    return false;
  }

  // Constant-time comparison pada digest SHA-256 panjang tetap + verifikasi byte-exact
  const expectedDigest = crypto.createHash('sha256').update(configuredSecret, 'utf8').digest();
  const suppliedDigest = crypto.createHash('sha256').update(suppliedRaw, 'utf8').digest();
  const digestEqual = crypto.timingSafeEqual(suppliedDigest, expectedDigest);

  const expectedBuf = Buffer.from(configuredSecret, 'utf8');
  const suppliedBuf = Buffer.from(suppliedRaw, 'utf8');
  const lengthEqual = suppliedBuf.length === expectedBuf.length;
  const rawEqual = lengthEqual
    ? crypto.timingSafeEqual(suppliedBuf, expectedBuf)
    : false;

  return digestEqual && lengthEqual && rawEqual;
}

export function getDesignatedBootstrapAdminEmails(
  envOverride?: string
): string[] {
  const raw = String(
    envOverride ??
      process.env.BOOTSTRAP_PRIMARY_ADMIN_EMAIL ??
      process.env.INITIAL_ADMIN_EMAIL ??
      ''
  ).trim();

  if (raw) {
    const parsed = raw
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item.includes('@') && item.length >= 3 && item.length <= 160);
    if (parsed.length > 0) {
      return Array.from(new Set(parsed));
    }
  }

  return [BOOTSTRAPPED_PRIMARY_ADMIN_EMAIL];
}

export function isDesignatedBootstrapAdminEmail(
  email: string | undefined | null,
  envOverride?: string
): boolean {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean || !clean.includes('@')) return false;
  const designated = getDesignatedBootstrapAdminEmails(envOverride);
  return designated.includes(clean);
}

export function redactBootstrapSecrets(
  input: unknown,
  extraSecrets: Array<unknown> = []
): string {
  let output = typeof input === 'string' ? input : input instanceof Error ? input.message : String(input ?? '');
  const candidates = new Set<string>();
  const envSecret = String(process.env.BOOTSTRAP_ADMIN_SECRET || '').trim();
  if (envSecret.length >= 6) candidates.add(envSecret);
  for (const item of extraSecrets) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed.length >= 6) candidates.add(trimmed);
    }
  }

  for (const secret of candidates) {
    if (output.includes(secret)) {
      output = output.split(secret).join('[REDACTED]');
    }
  }

  output = output.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  output = output.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9._-]+\b/g, '[REDACTED_TOKEN]');
  return output;
}

export interface BootstrapAuditEntry {
  event?: 'bootstrap' | 'primary_migration';
  timestamp: string;
  ip: string;
  outcome: 'completed' | 'rejected' | 'error';
  statusCode: number;
  reason: string;
  email?: string;
}

export interface PersistedBootstrapState {
  completed: boolean;
  status: 'pending' | 'completed';
  primaryAdminEmail?: string;
  adminUid?: string;
  completedAt?: string;
  revokedSessionsBeforeMs?: Record<string, number>;
  auditLogs: BootstrapAuditEntry[];
}

function normalizeRevokedSessionsMap(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const normalized: Record<string, number> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const cleanEmail = String(key || '').trim().toLowerCase();
    const num = Number(val);
    if (cleanEmail && cleanEmail.includes('@') && Number.isFinite(num) && num > 0) {
      normalized[cleanEmail] = Math.floor(num);
    }
  }
  return normalized;
}

export function loadPersistedBootstrapState(stateFilePath: string): PersistedBootstrapState {
  try {
    if (fs.existsSync(stateFilePath)) {
      const raw = fs.readFileSync(stateFilePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const completed = parsed.completed === true || parsed.status === 'completed';
        const revokedMap = normalizeRevokedSessionsMap(parsed.revokedSessionsBeforeMs);
        return {
          completed,
          status: completed ? 'completed' : 'pending',
          ...(typeof parsed.primaryAdminEmail === 'string' && parsed.primaryAdminEmail.trim()
            ? { primaryAdminEmail: parsed.primaryAdminEmail.trim().toLowerCase() }
            : {}),
          ...(typeof parsed.adminUid === 'string' && parsed.adminUid.trim()
            ? { adminUid: parsed.adminUid.trim() }
            : {}),
          ...(typeof parsed.completedAt === 'string' && parsed.completedAt.trim()
            ? { completedAt: parsed.completedAt.trim() }
            : {}),
          ...(Object.keys(revokedMap).length > 0 ? { revokedSessionsBeforeMs: revokedMap } : {}),
          auditLogs: Array.isArray(parsed.auditLogs)
            ? parsed.auditLogs
                .filter((entry: any) => entry && typeof entry === 'object' && entry.timestamp)
                .slice(0, 100)
                .map((entry: any) => ({
                  ...(entry.event === 'primary_migration' ? { event: 'primary_migration' as const } : { event: 'bootstrap' as const }),
                  timestamp: String(entry.timestamp),
                  ip: String(entry.ip || 'unknown'),
                  outcome:
                    entry.outcome === 'completed'
                      ? 'completed'
                      : entry.outcome === 'error'
                        ? 'error'
                        : 'rejected',
                  statusCode: Number(entry.statusCode) || 400,
                  reason: redactBootstrapSecrets(String(entry.reason || '')),
                  ...(typeof entry.email === 'string' && entry.email
                    ? { email: String(entry.email).trim().toLowerCase() }
                    : {}),
                }))
            : [],
        };
      }
    }
  } catch (err) {
    console.warn('Could not read persisted bootstrap state:', redactBootstrapSecrets(err));
  }

  return {
    completed: false,
    status: 'pending',
    auditLogs: [],
  };
}

export function writeBootstrapStateAtomically(
  stateFilePath: string,
  state: PersistedBootstrapState
): void {
  const dir = path.dirname(stateFilePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const revokedMap = normalizeRevokedSessionsMap(state.revokedSessionsBeforeMs);
  const safePayload: PersistedBootstrapState = {
    completed: Boolean(state.completed),
    status: state.completed ? 'completed' : 'pending',
    ...(state.primaryAdminEmail ? { primaryAdminEmail: state.primaryAdminEmail } : {}),
    ...(state.adminUid ? { adminUid: state.adminUid } : {}),
    ...(state.completedAt ? { completedAt: state.completedAt } : {}),
    ...(Object.keys(revokedMap).length > 0 ? { revokedSessionsBeforeMs: revokedMap } : {}),
    auditLogs: Array.isArray(state.auditLogs) ? state.auditLogs.slice(0, 100) : [],
  };

  const tempFilePath = `${stateFilePath}.tmp-${process.pid}-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
  fs.writeFileSync(tempFilePath, JSON.stringify(safePayload, null, 2), 'utf8');
  try {
    fs.renameSync(tempFilePath, stateFilePath);
  } catch (err) {
    try {
      if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

let bootstrapMutexTail: Promise<void> = Promise.resolve();

/**
 * Serialisasi seluruh eksekusi kritikal bootstrap dalam satu proses agar
 * dua permintaan bersamaan tidak pernah menimbulkan race condition.
 */
export async function withBootstrapMutex<T>(fn: () => Promise<T>): Promise<T> {
  const prev = bootstrapMutexTail;
  let release!: () => void;
  bootstrapMutexTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

export interface FirestoreBootstrapTransactionParams {
  projectId: string;
  databaseId?: string;
  firebaseIdToken: string;
  verifiedEmail: string;
  verifiedUid: string;
  schoolName: string;
  fetchImpl?: typeof fetch;
}

export type FirestoreBootstrapTransactionResult =
  | { ok: true; status: 201; completedAt: string }
  | {
      ok: false;
      status: 403 | 409 | 503;
      reason: 'already_completed' | 'firestore_forbidden' | 'firestore_unavailable';
      message: string;
    };

function getFirestoreFieldBoolean(doc: any, fieldName: string): boolean {
  return doc?.fields?.[fieldName]?.booleanValue === true;
}

function getFirestoreFieldString(doc: any, fieldName: string): string {
  const val = doc?.fields?.[fieldName]?.stringValue;
  return typeof val === 'string' ? val.trim() : '';
}

function isFirestoreConflictResponse(httpStatus: number, rawBodyText: string): boolean {
  if (httpStatus === 409) return true;
  const upper = rawBodyText.toUpperCase();
  return (
    upper.includes('ALREADY_EXISTS') ||
    upper.includes('ABORTED') ||
    upper.includes('FAILED_PRECONDITION')
  );
}

/**
 * Menjalankan transaksi atomik Firestore (beginTransaction -> batchGet -> commit)
 * memakai ID Token Firebase terverifikasi milik calon Admin Utama.
 * Dokumen kunci `systemBootstrap/primary` memakai precondition `exists: false`
 * dan rules `allow update, delete: if false` sehingga hanya satu permintaan
 * lintas perangkat/instans yang dapat berhasil.
 */
export async function executeFirestoreBootstrapTransaction(
  params: FirestoreBootstrapTransactionParams
): Promise<FirestoreBootstrapTransactionResult> {
  const fetchFn = params.fetchImpl ?? fetch;
  const cleanProjectId = String(params.projectId || '').trim();
  const cleanDbId = String(params.databaseId || '(default)').trim() || '(default)';

  if (!cleanProjectId) {
    return {
      ok: false,
      status: 503,
      reason: 'firestore_unavailable',
      message: 'Konfigurasi Firebase projectId belum tersedia di server.',
    };
  }

  const baseDocsPath = `projects/${encodeURIComponent(cleanProjectId)}/databases/${encodeURIComponent(
    cleanDbId
  )}/documents`;
  const baseUrl = `https://firestore.googleapis.com/v1/${baseDocsPath}`;
  const bootstrapDocName = `${baseDocsPath}/systemBootstrap/primary`;
  const settingsDocName = `${baseDocsPath}/systemSettings/primary`;

  const authHeaders = {
    Authorization: `Bearer ${params.firebaseIdToken}`,
    'Content-Type': 'application/json',
  };

  let transactionToken = '';

  const rollbackBestEffort = async () => {
    if (!transactionToken) return;
    try {
      await fetchFn(`${baseUrl}:rollback`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ transaction: transactionToken }),
      });
    } catch {
      // ignore best-effort rollback errors
    }
  };

  try {
    // 1. Begin readWrite transaction
    const beginRes = await fetchFn(`${baseUrl}:beginTransaction`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ options: { readWrite: {} } }),
    });
    const beginText = await beginRes.text();
    if (!beginRes.ok) {
      if (beginRes.status === 403 || beginRes.status === 401) {
        return {
          ok: false,
          status: 403,
          reason: 'firestore_forbidden',
          message: 'Otorisasi Firestore ditolak untuk akun Google ini.',
        };
      }
      return {
        ok: false,
        status: 503,
        reason: 'firestore_unavailable',
        message: 'Tidak dapat memulai transaksi Cloud Firestore.',
      };
    }

    const beginJson = JSON.parse(beginText);
    transactionToken = String(beginJson?.transaction || '').trim();
    if (!transactionToken) {
      return {
        ok: false,
        status: 503,
        reason: 'firestore_unavailable',
        message: 'Token transaksi Firestore tidak valid.',
      };
    }

    // 2. Read both systemBootstrap/primary & systemSettings/primary inside transaction
    const batchRes = await fetchFn(`${baseUrl}:batchGet`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        documents: [bootstrapDocName, settingsDocName],
        transaction: transactionToken,
      }),
    });
    const batchText = await batchRes.text();
    if (!batchRes.ok) {
      await rollbackBestEffort();
      if (batchRes.status === 403 || batchRes.status === 401) {
        return {
          ok: false,
          status: 403,
          reason: 'firestore_forbidden',
          message: 'Akses pembacaan status bootstrap di Firestore ditolak.',
        };
      }
      return {
        ok: false,
        status: 503,
        reason: 'firestore_unavailable',
        message: 'Gagal memeriksa status Admin Utama di Cloud Firestore.',
      };
    }

    const batchItems = JSON.parse(batchText);
    const itemsList = Array.isArray(batchItems) ? batchItems : [];
    let bootstrapFoundDoc: any = null;
    let settingsFoundDoc: any = null;

    for (const item of itemsList) {
      if (item?.found?.name === bootstrapDocName) {
        bootstrapFoundDoc = item.found;
      } else if (item?.found?.name === settingsDocName) {
        settingsFoundDoc = item.found;
      }
    }

    if (bootstrapFoundDoc) {
      await rollbackBestEffort();
      return {
        ok: false,
        status: 409,
        reason: 'already_completed',
        message: 'Bootstrap Admin Utama sudah berstatus completed dan tidak dapat diulang.',
      };
    }

    if (settingsFoundDoc) {
      const alreadyCompleted = getFirestoreFieldBoolean(settingsFoundDoc, 'bootstrapCompleted');
      const existingAdminEmail = getFirestoreFieldString(
        settingsFoundDoc,
        'primaryAdminEmail'
      ).toLowerCase();

      if (
        alreadyCompleted ||
        (existingAdminEmail && existingAdminEmail !== params.verifiedEmail.toLowerCase())
      ) {
        await rollbackBestEffort();
        return {
          ok: false,
          status: 409,
          reason: 'already_completed',
          message: 'Admin Utama sudah terdaftar di Firestore.',
        };
      }
    }

    const safeSchoolName =
      String(params.schoolName || '').trim().slice(0, 160) || 'SMPN 1 Pabedilan';

    const writes: any[] = [
      {
        currentDocument: { exists: false },
        update: {
          name: bootstrapDocName,
          fields: {
            id: { stringValue: 'primary' },
            status: { stringValue: 'completed' },
            primaryAdminEmail: { stringValue: params.verifiedEmail.toLowerCase() },
            adminUid: { stringValue: params.verifiedUid },
          },
        },
        updateTransforms: [
          { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'completedAt', setToServerValue: 'REQUEST_TIME' },
        ],
      },
    ];

    if (!settingsFoundDoc) {
      writes.push({
        currentDocument: { exists: false },
        update: {
          name: settingsDocName,
          fields: {
            id: { stringValue: 'primary' },
            primaryAdminEmail: { stringValue: params.verifiedEmail.toLowerCase() },
            allowlistEnabled: { booleanValue: true },
            migrationApproved: { booleanValue: false },
            bootstrapCompleted: { booleanValue: true },
            schoolName: { stringValue: safeSchoolName },
            updatedByUid: { stringValue: params.verifiedUid },
          },
        },
        updateTransforms: [
          { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'bootstrapCompletedAt', setToServerValue: 'REQUEST_TIME' },
        ],
      });
    } else {
      writes.push({
        currentDocument: settingsFoundDoc.updateTime
          ? { updateTime: settingsFoundDoc.updateTime }
          : { exists: true },
        updateMask: {
          fieldPaths: ['bootstrapCompleted', 'updatedByUid'],
        },
        update: {
          name: settingsDocName,
          fields: {
            bootstrapCompleted: { booleanValue: true },
            updatedByUid: { stringValue: params.verifiedUid },
          },
        },
        updateTransforms: [
          { fieldPath: 'bootstrapCompletedAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
      });
    }

    // 3. Commit atomically inside Firestore transaction
    const commitRes = await fetchFn(`${baseUrl}:commit`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        transaction: transactionToken,
        writes,
      }),
    });
    const commitText = await commitRes.text();

    if (!commitRes.ok) {
      if (isFirestoreConflictResponse(commitRes.status, commitText)) {
        return {
          ok: false,
          status: 409,
          reason: 'already_completed',
          message: 'Bootstrap Admin Utama sudah diselesaikan oleh permintaan lain secara bersamaan.',
        };
      }
      if (commitRes.status === 403 || commitRes.status === 401) {
        return {
          ok: false,
          status: 403,
          reason: 'firestore_forbidden',
          message: 'Penulisan dokumen Admin Utama ditolak oleh Firestore Security Rules.',
        };
      }
      return {
        ok: false,
        status: 503,
        reason: 'firestore_unavailable',
        message: 'Gagal melakukan commit transaksi Admin Utama ke Cloud Firestore.',
      };
    }

    return {
      ok: true,
      status: 201,
      completedAt: new Date().toISOString(),
    };
  } catch {
    await rollbackBestEffort();
    return {
      ok: false,
      status: 503,
      reason: 'firestore_unavailable',
      message: 'Koneksi ke Cloud Firestore terganggu saat mengunci status Admin Utama.',
    };
  }
}

export interface FirestorePrimaryAdminMigrationParams {
  projectId: string;
  databaseId?: string;
  currentAdminIdToken: string;
  currentAdminEmail: string;
  currentAdminUid: string;
  newAdminIdToken: string;
  newAdminEmail: string;
  newAdminUid: string;
  schoolName?: string;
  fetchImpl?: typeof fetch;
}

export type FirestorePrimaryAdminMigrationResult =
  | { ok: true; status: 200; migratedAt: string; createdSettingsDoc: boolean }
  | {
      ok: false;
      status: 403 | 409 | 503;
      reason: 'migration_conflict' | 'firestore_forbidden' | 'firestore_unavailable';
      message: string;
    };

/**
 * Menjalankan migrasi atomik dua-fase Admin Utama pada Cloud Firestore:
 * Fase 1 (token Admin Utama saat ini): memvalidasi kepemilikan `systemSettings/primary` saat ini
 * dan menulis tiket otorisasi `/systemMigrations/primaryTransfer` (`status: 'pending'`).
 * Fase 2 (token Admin Utama baru terverifikasi): dalam satu transaksi atomik `:commit`, memperbarui
 * `/systemSettings/primary` (`primaryAdminEmail` & `updatedByUid`) sekaligus menandai
 * `/systemMigrations/primaryTransfer` menjadi `status: 'completed'`.
 */
export async function executeFirestorePrimaryAdminMigration(
  params: FirestorePrimaryAdminMigrationParams
): Promise<FirestorePrimaryAdminMigrationResult> {
  const fetchFn = params.fetchImpl ?? fetch;
  const cleanProjectId = String(params.projectId || '').trim();
  const cleanDbId = String(params.databaseId || '(default)').trim() || '(default)';

  if (!cleanProjectId) {
    return {
      ok: false,
      status: 503,
      reason: 'firestore_unavailable',
      message: 'Konfigurasi Firebase projectId belum tersedia di server.',
    };
  }

  const cleanCurrentEmail = params.currentAdminEmail.trim().toLowerCase();
  const cleanNewEmail = params.newAdminEmail.trim().toLowerCase();
  const cleanCurrentUid = params.currentAdminUid.trim();
  const cleanNewUid = params.newAdminUid.trim();

  const baseDocsPath = `projects/${encodeURIComponent(cleanProjectId)}/databases/${encodeURIComponent(
    cleanDbId
  )}/documents`;
  const baseUrl = `https://firestore.googleapis.com/v1/${baseDocsPath}`;
  const settingsDocName = `${baseDocsPath}/systemSettings/primary`;
  const transferDocName = `${baseDocsPath}/systemMigrations/primaryTransfer`;

  const makeAuthHeaders = (token: string) => ({
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  });

  const rollbackBestEffort = async (txToken: string, token: string) => {
    if (!txToken) return;
    try {
      await fetchFn(`${baseUrl}:rollback`, {
        method: 'POST',
        headers: makeAuthHeaders(token),
        body: JSON.stringify({ transaction: txToken }),
      });
    } catch {
      // ignore best-effort rollback errors
    }
  };

  let settingsExistedInPhase1 = false;
  let phase1Tx = '';

  try {
    // FASE 1: Admin Utama aktif memulai tiket transfer dengan currentAdminIdToken
    const begin1Res = await fetchFn(`${baseUrl}:beginTransaction`, {
      method: 'POST',
      headers: makeAuthHeaders(params.currentAdminIdToken),
      body: JSON.stringify({ options: { readWrite: {} } }),
    });
    const begin1Text = await begin1Res.text();
    if (!begin1Res.ok) {
      if (begin1Res.status === 401 || begin1Res.status === 403) {
        return {
          ok: false,
          status: 403,
          reason: 'firestore_forbidden',
          message: 'Otorisasi Firestore ditolak untuk akun Admin Utama saat ini.',
        };
      }
      return {
        ok: false,
        status: 503,
        reason: 'firestore_unavailable',
        message: 'Tidak dapat memulai transaksi migrasi Fase 1 pada Cloud Firestore.',
      };
    }

    phase1Tx = String(JSON.parse(begin1Text)?.transaction || '').trim();
    if (!phase1Tx) {
      return {
        ok: false,
        status: 503,
        reason: 'firestore_unavailable',
        message: 'Token transaksi Firestore Fase 1 tidak valid.',
      };
    }

    const batch1Res = await fetchFn(`${baseUrl}:batchGet`, {
      method: 'POST',
      headers: makeAuthHeaders(params.currentAdminIdToken),
      body: JSON.stringify({
        documents: [settingsDocName, transferDocName],
        transaction: phase1Tx,
      }),
    });
    const batch1Text = await batch1Res.text();
    if (!batch1Res.ok) {
      await rollbackBestEffort(phase1Tx, params.currentAdminIdToken);
      return {
        ok: false,
        status: batch1Res.status === 401 || batch1Res.status === 403 ? 403 : 503,
        reason:
          batch1Res.status === 401 || batch1Res.status === 403
            ? 'firestore_forbidden'
            : 'firestore_unavailable',
        message: 'Gagal memeriksa dokumen systemSettings/primary di Cloud Firestore.',
      };
    }

    const batch1Items = JSON.parse(batch1Text);
    const items1 = Array.isArray(batch1Items) ? batch1Items : [];
    let settingsDoc1: any = null;
    let transferDoc1: any = null;
    for (const item of items1) {
      if (item?.found?.name === settingsDocName) settingsDoc1 = item.found;
      if (item?.found?.name === transferDocName) transferDoc1 = item.found;
    }

    if (settingsDoc1) {
      settingsExistedInPhase1 = true;
      const existingEmail = getFirestoreFieldString(settingsDoc1, 'primaryAdminEmail').toLowerCase();
      const existingUid = getFirestoreFieldString(settingsDoc1, 'updatedByUid');
      if (existingEmail && existingEmail !== cleanCurrentEmail) {
        await rollbackBestEffort(phase1Tx, params.currentAdminIdToken);
        return {
          ok: false,
          status: 409,
          reason: 'migration_conflict',
          message: 'Admin Utama di Firestore sudah berubah dan tidak lagi cocok dengan pemohon saat ini.',
        };
      }
      if (existingUid && existingUid !== cleanCurrentUid) {
        await rollbackBestEffort(phase1Tx, params.currentAdminIdToken);
        return {
          ok: false,
          status: 403,
          reason: 'firestore_forbidden',
          message: 'UID pemilik dokumen systemSettings/primary tidak cocok dengan sesi Admin Utama saat ini.',
        };
      }

      const transferWrite: any = {
        currentDocument: transferDoc1?.updateTime
          ? { updateTime: transferDoc1.updateTime }
          : { exists: false },
        update: {
          name: transferDocName,
          fields: {
            id: { stringValue: 'primaryTransfer' },
            status: { stringValue: 'pending' },
            fromEmail: { stringValue: cleanCurrentEmail },
            fromUid: { stringValue: cleanCurrentUid },
            targetEmail: { stringValue: cleanNewEmail },
            targetUid: { stringValue: cleanNewUid },
          },
        },
        updateTransforms: [
          ...(transferDoc1 ? [] : [{ fieldPath: 'initiatedAt', setToServerValue: 'REQUEST_TIME' }]),
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
      };

      if (transferDoc1) {
        transferWrite.updateMask = {
          fieldPaths: ['id', 'status', 'fromEmail', 'fromUid', 'targetEmail', 'targetUid'],
        };
      }

      const commit1Res = await fetchFn(`${baseUrl}:commit`, {
        method: 'POST',
        headers: makeAuthHeaders(params.currentAdminIdToken),
        body: JSON.stringify({
          transaction: phase1Tx,
          writes: [transferWrite],
        }),
      });
      const commit1Text = await commit1Res.text();
      if (!commit1Res.ok) {
        if (isFirestoreConflictResponse(commit1Res.status, commit1Text)) {
          return {
            ok: false,
            status: 409,
            reason: 'migration_conflict',
            message: 'Terjadi konflik transaksi paralel saat mempersiapkan transfer Admin Utama.',
          };
        }
        return {
          ok: false,
          status: commit1Res.status === 401 || commit1Res.status === 403 ? 403 : 503,
          reason:
            commit1Res.status === 401 || commit1Res.status === 403
              ? 'firestore_forbidden'
              : 'firestore_unavailable',
          message: 'Gagal mengotorisasi tiket transfer Admin Utama di Cloud Firestore.',
        };
      }
      phase1Tx = '';
    } else {
      // systemSettings/primary belum pernah diinisialisasi di Firestore; rollback transaksi baca fase 1
      await rollbackBestEffort(phase1Tx, params.currentAdminIdToken);
      phase1Tx = '';
    }
  } catch {
    await rollbackBestEffort(phase1Tx, params.currentAdminIdToken);
    return {
      ok: false,
      status: 503,
      reason: 'firestore_unavailable',
      message: 'Koneksi ke Cloud Firestore terganggu saat fase otorisasi migrasi.',
    };
  }

  // FASE 2: Akun Admin Utama baru mengeksekusi commit atomik dengan newAdminIdToken
  let phase2Tx = '';
  try {
    const begin2Res = await fetchFn(`${baseUrl}:beginTransaction`, {
      method: 'POST',
      headers: makeAuthHeaders(params.newAdminIdToken),
      body: JSON.stringify({ options: { readWrite: {} } }),
    });
    const begin2Text = await begin2Res.text();
    if (!begin2Res.ok) {
      if (begin2Res.status === 401 || begin2Res.status === 403) {
        return {
          ok: false,
          status: 403,
          reason: 'firestore_forbidden',
          message: 'Otorisasi Firestore ditolak untuk akun Admin Utama baru.',
        };
      }
      return {
        ok: false,
        status: 503,
        reason: 'firestore_unavailable',
        message: 'Tidak dapat memulai transaksi finalisasi Admin Utama di Cloud Firestore.',
      };
    }

    phase2Tx = String(JSON.parse(begin2Text)?.transaction || '').trim();
    if (!phase2Tx) {
      return {
        ok: false,
        status: 503,
        reason: 'firestore_unavailable',
        message: 'Token transaksi Firestore Fase 2 tidak valid.',
      };
    }

    const batch2Res = await fetchFn(`${baseUrl}:batchGet`, {
      method: 'POST',
      headers: makeAuthHeaders(params.newAdminIdToken),
      body: JSON.stringify({
        documents: [settingsDocName, transferDocName],
        transaction: phase2Tx,
      }),
    });
    const batch2Text = await batch2Res.text();
    if (!batch2Res.ok) {
      await rollbackBestEffort(phase2Tx, params.newAdminIdToken);
      return {
        ok: false,
        status: batch2Res.status === 401 || batch2Res.status === 403 ? 403 : 503,
        reason:
          batch2Res.status === 401 || batch2Res.status === 403
            ? 'firestore_forbidden'
            : 'firestore_unavailable',
        message: 'Akun Admin Utama baru tidak diizinkan membaca status transfer di Firestore.',
      };
    }

    const batch2Items = JSON.parse(batch2Text);
    const items2 = Array.isArray(batch2Items) ? batch2Items : [];
    let settingsDoc2: any = null;
    let transferDoc2: any = null;
    for (const item of items2) {
      if (item?.found?.name === settingsDocName) settingsDoc2 = item.found;
      if (item?.found?.name === transferDocName) transferDoc2 = item.found;
    }

    const safeSchoolName =
      String(params.schoolName || '').trim().slice(0, 160) || 'SMPN 1 Pabedilan';

    const writes: any[] = [];
    let createdSettingsDoc = false;

    if (!settingsDoc2) {
      if (settingsExistedInPhase1) {
        await rollbackBestEffort(phase2Tx, params.newAdminIdToken);
        return {
          ok: false,
          status: 409,
          reason: 'migration_conflict',
          message: 'Dokumen systemSettings/primary hilang atau berubah saat migrasi berlangsung.',
        };
      }
      createdSettingsDoc = true;
      writes.push({
        currentDocument: { exists: false },
        update: {
          name: settingsDocName,
          fields: {
            id: { stringValue: 'primary' },
            primaryAdminEmail: { stringValue: cleanNewEmail },
            allowlistEnabled: { booleanValue: true },
            migrationApproved: { booleanValue: false },
            schoolName: { stringValue: safeSchoolName },
            updatedByUid: { stringValue: cleanNewUid },
          },
        },
        updateTransforms: [
          { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
      });
    } else {
      const ticketStatus = getFirestoreFieldString(transferDoc2, 'status');
      const ticketTargetEmail = getFirestoreFieldString(transferDoc2, 'targetEmail').toLowerCase();
      const ticketTargetUid = getFirestoreFieldString(transferDoc2, 'targetUid');

      if (
        !transferDoc2 ||
        ticketStatus !== 'pending' ||
        ticketTargetEmail !== cleanNewEmail ||
        ticketTargetUid !== cleanNewUid
      ) {
        await rollbackBestEffort(phase2Tx, params.newAdminIdToken);
        return {
          ok: false,
          status: 409,
          reason: 'migration_conflict',
          message: 'Tiket transfer Admin Utama sudah dipakai, dibatalkan, atau sedang bersaing dengan proses lain.',
        };
      }

      writes.push({
        currentDocument: settingsDoc2.updateTime
          ? { updateTime: settingsDoc2.updateTime }
          : { exists: true },
        updateMask: {
          fieldPaths: ['primaryAdminEmail', 'updatedByUid'],
        },
        update: {
          name: settingsDocName,
          fields: {
            primaryAdminEmail: { stringValue: cleanNewEmail },
            updatedByUid: { stringValue: cleanNewUid },
          },
        },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
      });

      writes.push({
        currentDocument: transferDoc2.updateTime
          ? { updateTime: transferDoc2.updateTime }
          : { exists: true },
        updateMask: {
          fieldPaths: ['status'],
        },
        update: {
          name: transferDocName,
          fields: {
            status: { stringValue: 'completed' },
          },
        },
        updateTransforms: [
          { fieldPath: 'completedAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
      });
    }

    const commit2Res = await fetchFn(`${baseUrl}:commit`, {
      method: 'POST',
      headers: makeAuthHeaders(params.newAdminIdToken),
      body: JSON.stringify({
        transaction: phase2Tx,
        writes,
      }),
    });
    const commit2Text = await commit2Res.text();
    if (!commit2Res.ok) {
      if (isFirestoreConflictResponse(commit2Res.status, commit2Text)) {
        return {
          ok: false,
          status: 409,
          reason: 'migration_conflict',
          message: 'Migrasi Admin Utama bertabrakan dengan transaksi lain. Hanya satu Admin Utama yang diizinkan.',
        };
      }
      if (commit2Res.status === 401 || commit2Res.status === 403) {
        return {
          ok: false,
          status: 403,
          reason: 'firestore_forbidden',
          message: 'Finalisasi migrasi Admin Utama ditolak oleh Firestore Security Rules.',
        };
      }
      return {
        ok: false,
        status: 503,
        reason: 'firestore_unavailable',
        message: 'Gagal menyimpan pembaruan Admin Utama ke Cloud Firestore.',
      };
    }

    return {
      ok: true,
      status: 200,
      migratedAt: new Date().toISOString(),
      createdSettingsDoc,
    };
  } catch {
    await rollbackBestEffort(phase2Tx, params.newAdminIdToken);
    return {
      ok: false,
      status: 503,
      reason: 'firestore_unavailable',
      message: 'Koneksi ke Cloud Firestore terganggu saat memfinalisasi migrasi Admin Utama.',
    };
  }
}
