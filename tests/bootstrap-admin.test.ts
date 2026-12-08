import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { SignJWT } from 'jose';
import {
  executeFirestoreBootstrapTransaction,
  validateBootstrapAdminSecretConfig,
  verifyBootstrapActivationSecret,
} from '../lib/bootstrap-admin.ts';

const VALID_HEX_SECRET = crypto.randomBytes(32).toString('hex'); // 64 hex chars (32 random bytes)
const WRONG_HEX_SECRET = crypto.randomBytes(32).toString('hex');
const OWNER_EMAIL = 'smpn1pabedilan.159@gmail.com';
const OWNER_UID = 'uid_primary_owner_001';
const FAKE_FIREBASE_TOKEN =
  'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1aWRfcHJpbWFyeV9vd25lcl8wMDEiLCJlbWFpbCI6InNtcG4xcGFiZWRpbGFuLjE1OUBnbWFpbC5jb20ifQ.signature_test_value';

let tempDataDir = '';
let serverModule: typeof import('../server.ts');
let httpServer: http.Server;
let baseUrl = '';

const capturedLogLines: string[] = [];
const capturedResponseBodies: string[] = [];
const origConsoleInfo = console.info;
const origConsoleWarn = console.warn;
const origConsoleError = console.error;

function captureConsoleArgs(args: unknown[]) {
  const rendered = args
    .map((item) => {
      if (typeof item === 'string') return item;
      try {
        return JSON.stringify(item);
      } catch {
        return String(item);
      }
    })
    .join(' ');
  capturedLogLines.push(rendered);
}

async function apiFetch(
  pathname: string,
  init: RequestInit & { rawHeaders?: Record<string, string> } = {}
): Promise<{ status: number; headers: Headers; body: any; rawText: string }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'SoalPintar',
    ...(init.rawHeaders || {}),
  };
  const res = await fetch(`${baseUrl}${pathname}`, {
    ...init,
    headers,
  });
  const rawText = await res.text();
  capturedResponseBodies.push(rawText);
  let body: any = null;
  try {
    body = JSON.parse(rawText);
  } catch {
    body = rawText;
  }
  return { status: res.status, headers: res.headers, body, rawText };
}

before(async () => {
  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soalpintar-bootstrap-test-'));
  process.env.NODE_ENV = 'test';
  process.env.SOALPINTAR_NO_LISTEN = '1';
  process.env.SOALPINTAR_ALLOW_TEST_HOOKS = '1';
  process.env.SOALPINTAR_DATA_DIR = tempDataDir;
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
  delete process.env.BOOTSTRAP_ADMIN_SECRET;
  delete process.env.BOOTSTRAP_PRIMARY_ADMIN_EMAIL;

  console.info = (...args: unknown[]) => {
    captureConsoleArgs(args);
  };
  console.warn = (...args: unknown[]) => {
    captureConsoleArgs(args);
  };
  console.error = (...args: unknown[]) => {
    captureConsoleArgs(args);
  };

  serverModule = await import('../server.ts');
  httpServer = http.createServer(serverModule.app);
  await new Promise<void>((resolve) => {
    httpServer.listen(0, '127.0.0.1', () => {
      const addr = httpServer.address();
      if (addr && typeof addr === 'object') {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
});

beforeEach(() => {
  process.env.NODE_ENV = 'test';
  delete process.env.APP_ENV;
  process.env.BOOTSTRAP_ADMIN_SECRET = VALID_HEX_SECRET;
  delete process.env.BOOTSTRAP_PRIMARY_ADMIN_EMAIL;
  serverModule.resetBootstrapStateForTest();
  serverModule.setBootstrapTestOverrides({
    verifyFirebaseToken: async (token: string) => {
      if (!token || token === 'invalid') {
        return { ok: false, status: 401, message: 'Token Firebase tidak valid.' };
      }
      return {
        ok: true,
        uid: OWNER_UID,
        email: OWNER_EMAIL,
        emailVerified: true,
        name: 'Admin Utama SMPN 1 Pabedilan',
      };
    },
    runFirestoreTransaction: async () => ({
      ok: true,
      status: 201,
      completedAt: new Date().toISOString(),
    }),
  });
});

after(async () => {
  console.info = origConsoleInfo;
  console.warn = origConsoleWarn;
  console.error = origConsoleError;

  if (httpServer) {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }
  if (tempDataDir && fs.existsSync(tempDataDir)) {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
});

test('A. Secret entropy validation rejects missing, placeholder, repeating, and short secrets', () => {
  delete process.env.BOOTSTRAP_ADMIN_SECRET;
  assert.equal(validateBootstrapAdminSecretConfig(undefined).configured, false);
  assert.equal(validateBootstrapAdminSecretConfig(null).configured, false);
  assert.equal(validateBootstrapAdminSecretConfig('').configured, false);
  assert.equal(validateBootstrapAdminSecretConfig('changeme123').configured, false);
  assert.equal(validateBootstrapAdminSecretConfig('placeholder_bootstrap_secret_1234567890').configured, false);
  assert.equal(validateBootstrapAdminSecretConfig('a'.repeat(64)).configured, false);
  assert.equal(validateBootstrapAdminSecretConfig('ab'.repeat(32)).configured, false);
  assert.equal(validateBootstrapAdminSecretConfig(crypto.randomBytes(16).toString('hex')).configured, false);
  assert.equal(validateBootstrapAdminSecretConfig(VALID_HEX_SECRET).configured, true);

  assert.equal(verifyBootstrapActivationSecret(VALID_HEX_SECRET, VALID_HEX_SECRET), true);
  assert.equal(verifyBootstrapActivationSecret(` ${VALID_HEX_SECRET} `, VALID_HEX_SECRET), false);
  assert.equal(verifyBootstrapActivationSecret(WRONG_HEX_SECRET, VALID_HEX_SECRET), false);
  assert.equal(verifyBootstrapActivationSecret('short', VALID_HEX_SECRET), false);
});

test('1. Secret tidak tersedia di server: bootstrap ditolak (HTTP 503)', async () => {
  delete process.env.BOOTSTRAP_ADMIN_SECRET;

  const statusRes = await apiFetch('/api/auth/bootstrap-status');
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.body.bootstrapConfigured, false);

  const res = await apiFetch('/api/auth/bootstrap-admin', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${FAKE_FIREBASE_TOKEN}` },
    body: JSON.stringify({
      activationSecret: VALID_HEX_SECRET,
      name: 'Admin Utama',
    }),
  });
  assert.equal(res.status, 503);
  assert.equal(res.body.success, false);
});

test('2. Secret salah atau format tidak valid: bootstrap ditolak (HTTP 403)', async () => {
  const wrongRes = await apiFetch('/api/auth/bootstrap-admin', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${FAKE_FIREBASE_TOKEN}` },
    body: JSON.stringify({
      activationSecret: WRONG_HEX_SECRET,
      name: 'Admin Utama',
    }),
  });
  assert.equal(wrongRes.status, 403);
  assert.equal(wrongRes.body.success, false);

  const shortRes = await apiFetch('/api/auth/bootstrap-admin', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${FAKE_FIREBASE_TOKEN}` },
    body: JSON.stringify({
      activationSecret: 'too-short-secret',
      name: 'Admin Utama',
    }),
  });
  assert.equal(shortRes.status, 403);
});

test('3. Email tidak sesuai atau email payload dipalsukan: bootstrap ditolak (HTTP 403)', async () => {
  serverModule.setBootstrapTestOverrides({
    verifyFirebaseToken: async () => ({
      ok: true,
      uid: 'uid_intruder_001',
      email: 'guru.bukan.owner@gmail.com',
      emailVerified: true,
      name: 'Penyusup',
    }),
    runFirestoreTransaction: async () => ({
      ok: true,
      status: 201,
      completedAt: new Date().toISOString(),
    }),
  });

  const mismatchRes = await apiFetch('/api/auth/bootstrap-admin', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${FAKE_FIREBASE_TOKEN}` },
    body: JSON.stringify({
      activationSecret: VALID_HEX_SECRET,
      name: 'Penyusup',
      email: OWNER_EMAIL,
    }),
  });
  assert.equal(mismatchRes.status, 403);

  // Valid owner token, but browser attempts email spoofing in JSON payload
  serverModule.setBootstrapTestOverrides({
    verifyFirebaseToken: async () => ({
      ok: true,
      uid: OWNER_UID,
      email: OWNER_EMAIL,
      emailVerified: true,
      name: 'Admin Utama',
    }),
    runFirestoreTransaction: async () => ({
      ok: true,
      status: 201,
      completedAt: new Date().toISOString(),
    }),
  });

  const spoofBodyRes = await apiFetch('/api/auth/bootstrap-admin', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${FAKE_FIREBASE_TOKEN}` },
    body: JSON.stringify({
      activationSecret: VALID_HEX_SECRET,
      name: 'Admin Utama',
      email: 'spoofed@evil.com',
    }),
  });
  assert.equal(spoofBodyRes.status, 403);
});

test('4. Email belum terverifikasi (email_verified=false): bootstrap ditolak (HTTP 403)', async () => {
  serverModule.setBootstrapTestOverrides({
    verifyFirebaseToken: async () => ({
      ok: false,
      status: 403,
      message: 'Email akun Google belum terverifikasi (email_verified wajib true).',
    }),
  });

  const res = await apiFetch('/api/auth/bootstrap-admin', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${FAKE_FIREBASE_TOKEN}` },
    body: JSON.stringify({
      activationSecret: VALID_HEX_SECRET,
      name: 'Admin Unverified',
    }),
  });
  assert.equal(res.status, 403);
  assert.equal(res.body.success, false);
});

test('5. Token Firebase tidak valid / hilang / HS256 palsu: bootstrap ditolak (HTTP 401)', async () => {
  const missingTokenRes = await apiFetch('/api/auth/bootstrap-admin', {
    method: 'POST',
    body: JSON.stringify({
      activationSecret: VALID_HEX_SECRET,
      name: 'Admin Utama',
    }),
  });
  assert.equal(missingTokenRes.status, 401);

  // Restore real Firebase ID token verifier (JWKS RS256 verification)
  serverModule.setBootstrapTestOverrides();

  const forgedHs256Jwt = await new SignJWT({
    user_id: OWNER_UID,
    email: OWNER_EMAIL,
    email_verified: true,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer('https://securetoken.google.com/gentle-magpie-mmn89')
    .setAudience('gentle-magpie-mmn89')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(crypto.randomBytes(32).toString('hex')));

  const forgedRes = await apiFetch('/api/auth/bootstrap-admin', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${forgedHs256Jwt}` },
    body: JSON.stringify({
      activationSecret: VALID_HEX_SECRET,
      name: 'Admin Utama',
    }),
  });
  assert.equal(forgedRes.status, 401);

  const malformedRes = await apiFetch('/api/auth/bootstrap-admin', {
    method: 'POST',
    rawHeaders: { Authorization: 'Bearer not.a.valid.firebase.jwt' },
    body: JSON.stringify({
      activationSecret: VALID_HEX_SECRET,
      name: 'Admin Utama',
    }),
  });
  assert.equal(malformedRes.status, 401);
});

test('6. Admin sudah ada di Firestore / sistem: bootstrap ditolak (HTTP 409) & jalur alternatif terproteksi', async () => {
  serverModule.setBootstrapTestOverrides({
    verifyFirebaseToken: async () => ({
      ok: true,
      uid: OWNER_UID,
      email: OWNER_EMAIL,
      emailVerified: true,
      name: 'Admin Utama',
    }),
    runFirestoreTransaction: async () => ({
      ok: false,
      status: 409,
      reason: 'already_completed',
      message: 'Admin Utama sudah terdaftar di Firestore.',
    }),
  });

  const conflictRes = await apiFetch('/api/auth/bootstrap-admin', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${FAKE_FIREBASE_TOKEN}` },
    body: JSON.stringify({
      activationSecret: VALID_HEX_SECRET,
      name: 'Admin Utama',
    }),
  });
  assert.equal(conflictRes.status, 409);

  // Alternate endpoint POST /api/teachers cannot be called unauthenticated
  const unauthTeacherRes = await apiFetch('/api/teachers', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Rogue Admin',
      email: 'rogue@evil.com',
      password: 'PasswordKuat123!',
      role: 'Admin Sekolah',
    }),
  });
  assert.equal(unauthTeacherRes.status, 401);
});

test('7. Dua permintaan bootstrap bersamaan (race condition): tepat satu berhasil (201) dan satu ditolak (409)', async () => {
  let txExecutions = 0;
  serverModule.setBootstrapTestOverrides({
    verifyFirebaseToken: async () => ({
      ok: true,
      uid: OWNER_UID,
      email: OWNER_EMAIL,
      emailVerified: true,
      name: 'Admin Utama',
    }),
    runFirestoreTransaction: async () => {
      txExecutions += 1;
      await new Promise((r) => setTimeout(r, 40));
      return {
        ok: true,
        status: 201,
        completedAt: new Date().toISOString(),
      };
    },
  });

  const payload = JSON.stringify({
    activationSecret: VALID_HEX_SECRET,
    name: 'Admin Utama',
    school: 'SMPN 1 Pabedilan',
  });

  const [r1, r2] = await Promise.all([
    apiFetch('/api/auth/bootstrap-admin', {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${FAKE_FIREBASE_TOKEN}` },
      body: payload,
    }),
    apiFetch('/api/auth/bootstrap-admin', {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${FAKE_FIREBASE_TOKEN}` },
      body: payload,
    }),
  ]);

  const statuses = [r1.status, r2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [201, 409]);
  assert.equal(txExecutions, 1);
});

test('7b. Transaksi Firestore REST atomik: commit success + rollback/conflict 409 saat race lintas instans', async () => {
  const recordedOps: Array<{ url: string; body: any }> = [];
  const okFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const parsedBody = init?.body ? JSON.parse(String(init.body)) : null;
    recordedOps.push({ url, body: parsedBody });

    if (url.endsWith(':beginTransaction')) {
      return new Response(JSON.stringify({ transaction: 'tx-abc-123' }), { status: 200 });
    }
    if (url.endsWith(':batchGet')) {
      return new Response(JSON.stringify([{ missing: 'systemBootstrap/primary' }]), { status: 200 });
    }
    if (url.endsWith(':commit')) {
      return new Response(JSON.stringify({ writeResults: [{}, {}] }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  };

  const successTx = await executeFirestoreBootstrapTransaction({
    projectId: 'gentle-magpie-mmn89',
    databaseId: 'db-test',
    firebaseIdToken: 'firebase-id-tok-sample',
    verifiedEmail: OWNER_EMAIL,
    verifiedUid: OWNER_UID,
    schoolName: 'SMPN 1 Pabedilan',
    fetchImpl: okFetch,
  });
  assert.equal(successTx.ok, true);
  assert.equal(successTx.status, 201);

  const commitCall = recordedOps.find((op) => op.url.endsWith(':commit'));
  assert.ok(commitCall);
  assert.equal(commitCall.body.writes[0].currentDocument.exists, false);
  assert.equal(commitCall.body.writes[0].update.fields.status.stringValue, 'completed');
  assert.equal(commitCall.body.writes[1].update.fields.bootstrapCompleted.booleanValue, true);
  assert.equal(commitCall.body.writes[1].update.fields.migrationApproved.booleanValue, false);

  // Concurrent cross-instance commit conflict (ALREADY_EXISTS -> 409)
  const conflictFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith(':beginTransaction')) {
      return new Response(JSON.stringify({ transaction: 'tx-race-456' }), { status: 200 });
    }
    if (url.endsWith(':batchGet')) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (url.endsWith(':commit')) {
      return new Response(
        JSON.stringify({ error: { code: 409, status: 'ALREADY_EXISTS', message: 'Document exists' } }),
        { status: 409 }
      );
    }
    return new Response('{}', { status: 200 });
  };

  const raceTx = await executeFirestoreBootstrapTransaction({
    projectId: 'gentle-magpie-mmn89',
    databaseId: 'db-test',
    firebaseIdToken: 'firebase-id-tok-sample',
    verifiedEmail: OWNER_EMAIL,
    verifiedUid: OWNER_UID,
    schoolName: 'SMPN 1 Pabedilan',
    fetchImpl: conflictFetch,
  });
  assert.equal(raceTx.ok, false);
  if (!raceTx.ok) {
    assert.equal(raceTx.status, 409);
    assert.equal(raceTx.reason, 'already_completed');
  }
});

test('8 & 9. Bootstrap berhasil, status completed tersimpan permanen, role dipaksa Admin Sekolah, permintaan ke-2 -> HTTP 409', async () => {
  const firstRes = await apiFetch('/api/auth/bootstrap-admin', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${FAKE_FIREBASE_TOKEN}` },
    body: JSON.stringify({
      activationSecret: VALID_HEX_SECRET,
      name: 'Admin Utama Sekolah',
      school: 'SMPN 1 Pabedilan',
      role: 'Guru Mapel', // Attempt role manipulation from browser
    }),
  });

  assert.equal(firstRes.status, 201);
  assert.equal(firstRes.body.success, true);
  assert.equal(firstRes.body.bootstrapStatus, 'completed');
  assert.equal(firstRes.body.teacher.email, OWNER_EMAIL);
  assert.equal(firstRes.body.teacher.role, 'Admin Sekolah');
  assert.equal(firstRes.body.teacher.passwordHash, undefined);
  assert.equal(firstRes.body.teacher.password, undefined);

  // Verify permanent state file
  const bootstrapStatePath = path.join(tempDataDir, '.soalpintar-bootstrap.json');
  assert.equal(fs.existsSync(bootstrapStatePath), true);
  const persistedState = JSON.parse(fs.readFileSync(bootstrapStatePath, 'utf8'));
  assert.equal(persistedState.completed, true);
  assert.equal(persistedState.status, 'completed');
  assert.equal(persistedState.primaryAdminEmail, OWNER_EMAIL);

  const statusAfter = await apiFetch('/api/auth/bootstrap-status');
  assert.equal(statusAfter.status, 200);
  assert.equal(statusAfter.body.hasAdmin, true);
  assert.equal(statusAfter.body.completed, true);

  // Second request after completion MUST return HTTP 409
  const secondRes = await apiFetch('/api/auth/bootstrap-admin', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${FAKE_FIREBASE_TOKEN}` },
    body: JSON.stringify({
      activationSecret: VALID_HEX_SECRET,
      name: 'Admin Kedua',
    }),
  });
  assert.equal(secondRes.status, 409);
  assert.equal(secondRes.body.success, false);
});

test('D. Rate limiting (429), Production HTTPS check (403), Origin/CSRF guard (403), dan Privasi Peserta Portal', async () => {
  // 1. Disallowed cross-origin mutation rejected
  const badOriginRes = await apiFetch('/api/auth/bootstrap-admin', {
    method: 'POST',
    rawHeaders: {
      Origin: 'https://attacker.example.com',
      Authorization: `Bearer ${FAKE_FIREBASE_TOKEN}`,
    },
    body: JSON.stringify({
      activationSecret: VALID_HEX_SECRET,
      name: 'Admin',
    }),
  });
  assert.equal(badOriginRes.status, 403);

  // 2. Non-HTTPS request in production rejected
  process.env.NODE_ENV = 'production';
  const insecureProdRes = await apiFetch('/api/auth/bootstrap-admin', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${FAKE_FIREBASE_TOKEN}` },
    body: JSON.stringify({
      activationSecret: VALID_HEX_SECRET,
      name: 'Admin',
    }),
  });
  assert.equal(insecureProdRes.status, 403);
  process.env.NODE_ENV = 'test';

  // 3. Rate limiter blocks 9th attempt (above limit 8) with HTTP 429
  serverModule.resetBootstrapStateForTest();
  for (let i = 0; i < 8; i += 1) {
    const r = await apiFetch('/api/auth/bootstrap-admin', {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${FAKE_FIREBASE_TOKEN}` },
      body: JSON.stringify({
        activationSecret: WRONG_HEX_SECRET,
        name: 'Brute Force',
      }),
    });
    assert.equal(r.status, 403);
  }
  const limitedRes = await apiFetch('/api/auth/bootstrap-admin', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${FAKE_FIREBASE_TOKEN}` },
    body: JSON.stringify({
      activationSecret: VALID_HEX_SECRET,
      name: 'Blocked Attempt',
    }),
  });
  assert.equal(limitedRes.status, 429);
  assert.ok(Number(limitedRes.headers.get('retry-after')) >= 1);

  // 4. Student portal privacy check (Prioritas 1)
  const portalRes = await apiFetch('/api/portal/participants');
  assert.equal(portalRes.status, 200);
  assert.equal(portalRes.body.success, true);
  assert.deepEqual(portalRes.body.participants, []);
  assert.ok(Array.isArray(portalRes.body.classes));

  const nisnOnlyLookup = await apiFetch('/api/portal/participants/lookup?nisn=0081234567');
  assert.equal(nisnOnlyLookup.status, 200);
  assert.equal(nisnOnlyLookup.body.found, false);
  assert.equal(nisnOnlyLookup.body.participant, null);
});

test('10. Tidak ada secret atau Firebase ID Token yang bocor di log, respons API, maupun file state', async () => {
  const allSecrets = [VALID_HEX_SECRET, WRONG_HEX_SECRET, FAKE_FIREBASE_TOKEN];
  const bootstrapStatePath = path.join(tempDataDir, '.soalpintar-bootstrap.json');
  const teachersStatePath = path.join(tempDataDir, '.soalpintar-teachers.json');

  const filesToInspect: string[] = [];
  if (fs.existsSync(bootstrapStatePath)) {
    filesToInspect.push(fs.readFileSync(bootstrapStatePath, 'utf8'));
  }
  if (fs.existsSync(teachersStatePath)) {
    filesToInspect.push(fs.readFileSync(teachersStatePath, 'utf8'));
  }

  const combinedText = [
    ...capturedLogLines,
    ...capturedResponseBodies,
    ...filesToInspect,
  ].join('\n');

  for (const secretVal of allSecrets) {
    assert.equal(
      combinedText.includes(secretVal),
      false,
      'Detected secret or token leakage in logs/responses/files!'
    );
  }
});
