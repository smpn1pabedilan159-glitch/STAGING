import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { SignJWT } from 'jose';
import { JWT_AUDIENCE, JWT_ISSUER, getTeacherJwtSecret } from '../lib/auth-config.ts';
import { executeFirestorePrimaryAdminMigration } from '../lib/bootstrap-admin.ts';

const OWNER_EMAIL = 'smpn1pabedilan.159@gmail.com';
const OWNER_UID = 'uid_owner_smpn1pabedilan';
const REMOVED_LEGACY_EMAIL = 'feri.yana111783@gmail.com';
const REMOVED_LEGACY_UID = 'uid_legacy_feri';
const NEW_VERIFIED_EMAIL = 'kepala.sekolah.baru@gmail.com';
const NEW_VERIFIED_UID = 'uid_new_owner_999';
const SECRET_TEST_TOKEN_CURRENT = 'firebase_token_current_admin_secret_value_abc';
const SECRET_TEST_TOKEN_NEW = 'firebase_token_new_admin_secret_value_xyz';
const SECRET_TEST_TOKEN_UNVERIFIED = 'firebase_token_unverified_value';
const SECRET_TEST_TOKEN_LEGACY = 'firebase_token_legacy_feri_value';
const SECRET_TEST_TOKEN_STALE_REAUTH = 'firebase_token_stale_reauth_value';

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

async function mintTeacherJwt(params: {
  sub: string;
  email: string;
  name?: string;
  role: 'Admin Sekolah' | 'Guru Mapel' | 'Pengawas';
  tokenVersion?: number;
  iatSeconds?: number;
}) {
  const secret = getTeacherJwtSecret();
  const builder = new SignJWT({
    sub: params.sub,
    email: params.email,
    name: params.name || 'Tester',
    role: params.role,
    tokenVersion: params.tokenVersion ?? 1,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setJti(crypto.randomUUID())
    .setExpirationTime('2h');
  if (params.iatSeconds !== undefined) {
    builder.setIssuedAt(params.iatSeconds);
  } else {
    builder.setIssuedAt();
  }
  return builder.sign(secret);
}

before(async () => {
  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soalpintar-primary-migration-test-'));
  process.env.NODE_ENV = 'test';
  process.env.SOALPINTAR_NO_LISTEN = '1';
  process.env.SOALPINTAR_ALLOW_TEST_HOOKS = '1';
  process.env.SOALPINTAR_DATA_DIR = tempDataDir;
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
  process.env.BOOTSTRAP_ADMIN_SECRET = crypto.randomBytes(32).toString('hex');
  delete process.env.BOOTSTRAP_PRIMARY_ADMIN_EMAIL;
  delete process.env.INITIAL_ADMIN_EMAIL;

  console.info = (...args: unknown[]) => captureConsoleArgs(args);
  console.warn = (...args: unknown[]) => captureConsoleArgs(args);
  console.error = (...args: unknown[]) => captureConsoleArgs(args);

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
  capturedLogLines.length = 0;
  capturedResponseBodies.length = 0;
  serverModule.resetBootstrapStateForTest();
  const nowSec = Math.floor(Date.now() / 1000);
  serverModule.setBootstrapTestOverrides({
    verifyFirebaseToken: async (token: string) => {
      if (token === SECRET_TEST_TOKEN_CURRENT) {
        return {
          ok: true,
          uid: OWNER_UID,
          email: OWNER_EMAIL,
          emailVerified: true,
          name: 'Admin Utama SMPN 1 Pabedilan',
          authTime: nowSec - 10,
          issuedAt: nowSec - 10,
        };
      }
      if (token === SECRET_TEST_TOKEN_NEW) {
        return {
          ok: true,
          uid: NEW_VERIFIED_UID,
          email: NEW_VERIFIED_EMAIL,
          emailVerified: true,
          name: 'Admin Utama Baru',
          authTime: nowSec - 5,
          issuedAt: nowSec - 5,
        };
      }
      if (token === SECRET_TEST_TOKEN_LEGACY) {
        return {
          ok: true,
          uid: REMOVED_LEGACY_UID,
          email: REMOVED_LEGACY_EMAIL,
          emailVerified: true,
          name: 'Legacy Removed Admin',
          authTime: nowSec - 5,
          issuedAt: nowSec - 5,
        };
      }
      if (token === SECRET_TEST_TOKEN_STALE_REAUTH) {
        return {
          ok: true,
          uid: OWNER_UID,
          email: OWNER_EMAIL,
          emailVerified: true,
          name: 'Admin Utama SMPN 1 Pabedilan',
          authTime: nowSec - 3600,
          issuedAt: nowSec - 10,
        };
      }
      if (token === SECRET_TEST_TOKEN_UNVERIFIED) {
        return {
          ok: false,
          status: 403,
          message: 'Email akun Google belum terverifikasi (email_verified wajib true).',
        };
      }
      return { ok: false, status: 401, message: 'Token Firebase tidak valid.' };
    },
    runFirestoreTransaction: async () => ({
      ok: true,
      status: 201,
      completedAt: new Date().toISOString(),
    }),
    runPrimaryMigrationTransaction: async () => ({
      ok: true,
      status: 200,
      migratedAt: new Date().toISOString(),
      createdSettingsDoc: false,
    }),
  });
});

after(async () => {
  console.info = origConsoleInfo;
  console.warn = origConsoleWarn;
  console.error = origConsoleError;
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

test('1. smpn1pabedilan.159@gmail.com is sole Primary Admin & feri.yana111783@gmail.com has zero Primary Admin rights', async () => {
  assert.equal(serverModule.getEffectivePrimaryAdminEmail(), OWNER_EMAIL);

  // Attempt bootstrap with removed legacy email must fail (403)
  const legacyBoot = await apiFetch('/api/auth/bootstrap-admin', {
    method: 'POST',
    body: JSON.stringify({
      activationSecret: process.env.BOOTSTRAP_ADMIN_SECRET,
      firebaseIdToken: SECRET_TEST_TOKEN_LEGACY,
      name: 'Legacy Admin',
    }),
  });
  assert.equal(legacyBoot.status, 403);

  // Bootstrap with sole owner smpn1pabedilan.159@gmail.com succeeds (201)
  const ownerBoot = await apiFetch('/api/auth/bootstrap-admin', {
    method: 'POST',
    body: JSON.stringify({
      activationSecret: process.env.BOOTSTRAP_ADMIN_SECRET,
      firebaseIdToken: SECRET_TEST_TOKEN_CURRENT,
      name: 'Admin Utama SMPN 1 Pabedilan',
    }),
  });
  assert.equal(ownerBoot.status, 201);
  assert.equal(ownerBoot.body.teacher.email, OWNER_EMAIL);
  assert.equal(ownerBoot.body.teacher.isPrimaryAdmin, true);

  // Even if feri.yana111783@gmail.com holds a teacher record, isPrimaryAdmin MUST be false & denied
  const legacyTeacherJwt = await mintTeacherJwt({
    sub: 'teacher-legacy-1',
    email: REMOVED_LEGACY_EMAIL,
    role: 'Guru Mapel',
  });
  const legacyAttempt = await apiFetch('/api/auth/allowlist-sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${legacyTeacherJwt}` },
    body: JSON.stringify({ primaryAdminEmail: REMOVED_LEGACY_EMAIL, allowlistEnabled: true, accounts: [] }),
  });
  assert.ok(legacyAttempt.status === 401 || legacyAttempt.status === 403);

  // Check source invariants: no feri.yana111783@gmail.com in firestore.rules or src/lib/firebase.ts
  const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
  const clientFbText = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/firebase.ts'), 'utf8');
  assert.equal(rulesText.includes(REMOVED_LEGACY_EMAIL), false);
  assert.equal(clientFbText.includes(REMOVED_LEGACY_EMAIL), false);
  assert.equal(rulesText.includes(OWNER_EMAIL), true);
  assert.equal(clientFbText.includes(OWNER_EMAIL), true);
});

test('2. Verified dual-auth Primary Admin migration succeeds atomically & revokes old admin rights/sessions', async () => {
  const { teacherId: oldTeacherId } = serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: OWNER_EMAIL,
    adminUid: OWNER_UID,
    name: 'Admin Utama SMPN 1 Pabedilan',
  });

  // Old admin has an active teacher_session JWT minted BEFORE migration
  const preMigrationJwt = await mintTeacherJwt({
    sub: oldTeacherId,
    email: OWNER_EMAIL,
    role: 'Admin Sekolah',
    tokenVersion: 1,
    iatSeconds: Math.floor(Date.now() / 1000) - 30,
  });

  // Seed a regular teacher, participant, and room to verify zero data loss
  const guruCreate = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${preMigrationJwt}` },
    body: JSON.stringify({
      name: 'Guru Matematika',
      email: 'guru.mtk@smpn1pabedilan.sch.id',
      password: 'PasswordKuat123!',
      role: 'Guru Mapel',
    }),
  });
  assert.equal(guruCreate.status, 201);

  const participantCreate = await apiFetch('/api/participants', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${preMigrationJwt}` },
    body: JSON.stringify({
      name: 'Siti Aminah',
      nisn: '0099887766',
      kelas: '9A',
      ruang: 'R01',
    }),
  });
  assert.equal(participantCreate.status, 200);

  const roomCreate = await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${preMigrationJwt}` },
    body: JSON.stringify({
      token: 'UJIAN9A',
      title: 'PAS Matematika Kelas 9',
      subject: 'Matematika',
      grade: 'IX',
      isActive: true,
    }),
  });
  assert.equal(roomCreate.status, 200);

  // Execute dual-verified migration to NEW_VERIFIED_EMAIL
  const migrateRes = await apiFetch('/api/auth/migrate-primary-admin', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${preMigrationJwt}` },
    body: JSON.stringify({
      currentAdminIdToken: SECRET_TEST_TOKEN_CURRENT,
      newAdminIdToken: SECRET_TEST_TOKEN_NEW,
      newPrimaryAdminEmail: NEW_VERIFIED_EMAIL,
      schoolName: 'SMPN 1 Pabedilan',
      confirmTransfer: true,
    }),
  });
  assert.equal(migrateRes.status, 200);
  assert.equal(migrateRes.body.success, true);
  assert.equal(migrateRes.body.primaryAdminEmail, NEW_VERIFIED_EMAIL);
  assert.equal(migrateRes.body.previousPrimaryAdminEmail, OWNER_EMAIL);
  assert.equal(migrateRes.body.oldSessionsRevoked, true);
  assert.equal(serverModule.getEffectivePrimaryAdminEmail(), NEW_VERIFIED_EMAIL);

  // Old pre-migration JWT MUST be rejected immediately (401)
  const oldSessionCheck = await apiFetch('/api/auth/session', {
    method: 'GET',
    rawHeaders: { Authorization: `Bearer ${preMigrationJwt}` },
  });
  assert.equal(oldSessionCheck.status, 401);

  // Even a freshly minted JWT for the old email MUST lose Primary Admin & Admin Sekolah rights (403 on admin actions)
  const postMigrationOldAdminJwt = await mintTeacherJwt({
    sub: oldTeacherId,
    email: OWNER_EMAIL,
    role: 'Admin Sekolah',
    tokenVersion: 2,
    iatSeconds: Math.floor(Date.now() / 1000) + 1,
  });
  const oldAdminForbidden = await apiFetch('/api/auth/allowlist-sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${postMigrationOldAdminJwt}` },
    body: JSON.stringify({ allowlistEnabled: true, accounts: [] }),
  });
  assert.equal(oldAdminForbidden.status, 403);

  // Bootstrap stays permanently locked (409)
  const reopenBootstrap = await apiFetch('/api/auth/bootstrap-admin', {
    method: 'POST',
    body: JSON.stringify({
      activationSecret: process.env.BOOTSTRAP_ADMIN_SECRET,
      firebaseIdToken: SECRET_TEST_TOKEN_NEW,
      name: 'Attempt Reopen',
    }),
  });
  assert.equal(reopenBootstrap.status, 409);

  // Verify ALL existing teachers, participants, and exam rooms remain intact!
  const newAdminJwt = await (async () => {
    const teachersFile = JSON.parse(
      fs.readFileSync(path.join(tempDataDir, '.soalpintar-teachers.json'), 'utf8')
    );
    const newEntry = teachersFile.teachers.find((t: any) => t.email === NEW_VERIFIED_EMAIL);
    assert.ok(newEntry, 'New primary admin record must exist in teachers file');
    assert.equal(newEntry.role, 'Admin Sekolah');
    const oldEntry = teachersFile.teachers.find((t: any) => t.email === OWNER_EMAIL);
    assert.ok(oldEntry, 'Old primary admin record preserved without deletion');
    assert.equal(oldEntry.role, 'Guru Mapel');
    return mintTeacherJwt({
      sub: newEntry.id,
      email: NEW_VERIFIED_EMAIL,
      role: 'Admin Sekolah',
      tokenVersion: newEntry.tokenVersion,
    });
  })();

  const teachersAfter = await apiFetch('/api/teachers', {
    method: 'GET',
    rawHeaders: { Authorization: `Bearer ${newAdminJwt}` },
  });
  assert.equal(teachersAfter.status, 200);
  assert.ok(
    teachersAfter.body.teachers.some((t: any) => t.email === 'guru.mtk@smpn1pabedilan.sch.id')
  );
  assert.ok(
    teachersAfter.body.teachers.some((t: any) => t.email === OWNER_EMAIL)
  );

  const newSessionCheck = await apiFetch('/api/auth/session', {
    method: 'GET',
    rawHeaders: { Authorization: `Bearer ${newAdminJwt}` },
  });
  assert.equal(newSessionCheck.status, 200);
  assert.equal(newSessionCheck.body.session.isPrimaryAdmin, true);
  assert.equal(newSessionCheck.body.session.canonicalRole, 'Primary Admin');

  const participantsAfter = await apiFetch('/api/participants', {
    method: 'GET',
    rawHeaders: { Authorization: `Bearer ${newAdminJwt}` },
  });
  assert.equal(participantsAfter.status, 200);
  assert.ok(participantsAfter.body.participants.some((p: any) => p.nisn === '0099887766'));

  const roomsAfter = await apiFetch('/api/rooms', {
    method: 'GET',
    rawHeaders: { Authorization: `Bearer ${newAdminJwt}` },
  });
  assert.equal(roomsAfter.status, 200);
  assert.ok(roomsAfter.body.rooms.some((r: any) => r.token === 'UJIAN9A'));
});

test('3. Rejects unauthenticated, ordinary Guru/Pengawas/Admin Sekolah, unverified email, stale re-auth, and allowlist-sync spoofing', async () => {
  const { teacherId: adminId } = serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: OWNER_EMAIL,
    adminUid: OWNER_UID,
    name: 'Admin Utama',
  });
  const adminJwt = await mintTeacherJwt({ sub: adminId, email: OWNER_EMAIL, role: 'Admin Sekolah' });

  // Create regular Guru Mapel and non-primary Admin Sekolah
  const guruCreate = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      name: 'Guru Biasa',
      email: 'guru.biasa@smpn1pabedilan.sch.id',
      password: 'PasswordKuat123!',
      role: 'Guru Mapel',
    }),
  });
  assert.equal(guruCreate.status, 201);
  const guruJwt = await mintTeacherJwt({
    sub: guruCreate.body.teacher.id,
    email: 'guru.biasa@smpn1pabedilan.sch.id',
    role: 'Guru Mapel',
  });

  const secondaryAdminCreate = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      name: 'Admin Sekolah Biasa',
      email: 'wakasek@smpn1pabedilan.sch.id',
      password: 'PasswordKuat123!',
      role: 'Admin Sekolah',
    }),
  });
  assert.equal(secondaryAdminCreate.status, 201);
  const secondaryAdminJwt = await mintTeacherJwt({
    sub: secondaryAdminCreate.body.teacher.id,
    email: 'wakasek@smpn1pabedilan.sch.id',
    role: 'Admin Sekolah',
  });

  // 3a. Unauthenticated -> 401
  const unauthRes = await apiFetch('/api/auth/migrate-primary-admin', {
    method: 'POST',
    body: JSON.stringify({ confirmTransfer: true }),
  });
  assert.equal(unauthRes.status, 401);

  // 3b. Regular Guru Mapel -> 403
  const guruRes = await apiFetch('/api/auth/migrate-primary-admin', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruJwt}` },
    body: JSON.stringify({
      currentAdminIdToken: SECRET_TEST_TOKEN_CURRENT,
      newAdminIdToken: SECRET_TEST_TOKEN_NEW,
      confirmTransfer: true,
    }),
  });
  assert.equal(guruRes.status, 403);

  // 3c. Non-primary Admin Sekolah -> 403
  const secAdminRes = await apiFetch('/api/auth/migrate-primary-admin', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${secondaryAdminJwt}` },
    body: JSON.stringify({
      currentAdminIdToken: SECRET_TEST_TOKEN_CURRENT,
      newAdminIdToken: SECRET_TEST_TOKEN_NEW,
      confirmTransfer: true,
    }),
  });
  assert.equal(secAdminRes.status, 403);

  // 3d. Unverified target email -> 403
  const unverifiedTarget = await apiFetch('/api/auth/migrate-primary-admin', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      currentAdminIdToken: SECRET_TEST_TOKEN_CURRENT,
      newAdminIdToken: SECRET_TEST_TOKEN_UNVERIFIED,
      confirmTransfer: true,
    }),
  });
  assert.equal(unverifiedTarget.status, 403);

  // 3e. Stale re-auth timestamp (> 15 min) -> 403
  const staleReauth = await apiFetch('/api/auth/migrate-primary-admin', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      currentAdminIdToken: SECRET_TEST_TOKEN_STALE_REAUTH,
      newAdminIdToken: SECRET_TEST_TOKEN_NEW,
      confirmTransfer: true,
    }),
  });
  assert.equal(staleReauth.status, 403);

  // 3f. Mismatched body email spoofing claim -> 403
  const spoofEmailClaim = await apiFetch('/api/auth/migrate-primary-admin', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      currentAdminIdToken: SECRET_TEST_TOKEN_CURRENT,
      newAdminIdToken: SECRET_TEST_TOKEN_NEW,
      newPrimaryAdminEmail: 'attacker@gmail.com',
      confirmTransfer: true,
    }),
  });
  assert.equal(spoofEmailClaim.status, 403);

  // 3g. allowlist-sync cannot be used to change primaryAdminEmail -> 403
  const allowlistSpoof = await apiFetch('/api/auth/allowlist-sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      primaryAdminEmail: REMOVED_LEGACY_EMAIL,
      allowlistEnabled: true,
      accounts: [],
    }),
  });
  assert.equal(allowlistSpoof.status, 403);
  assert.equal(serverModule.getEffectivePrimaryAdminEmail(), OWNER_EMAIL);
});

test('4. Concurrent migration requests cannot produce two Primary Admins & failed Firestore commit rolls back safely', async () => {
  const { teacherId: adminId } = serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: OWNER_EMAIL,
    adminUid: OWNER_UID,
    name: 'Admin Utama',
  });
  const adminJwt = await mintTeacherJwt({ sub: adminId, email: OWNER_EMAIL, role: 'Admin Sekolah' });

  // First test atomic fail-safe when Firestore rejects or conflicts
  serverModule.setBootstrapTestOverrides({
    verifyFirebaseToken: async (token) => {
      const nowSec = Math.floor(Date.now() / 1000);
      if (token === SECRET_TEST_TOKEN_CURRENT) {
        return { ok: true, uid: OWNER_UID, email: OWNER_EMAIL, emailVerified: true, name: 'Admin', authTime: nowSec - 5, issuedAt: nowSec - 5 };
      }
      if (token === SECRET_TEST_TOKEN_NEW) {
        return { ok: true, uid: NEW_VERIFIED_UID, email: NEW_VERIFIED_EMAIL, emailVerified: true, name: 'New', authTime: nowSec - 5, issuedAt: nowSec - 5 };
      }
      return { ok: false, status: 401, message: 'Invalid' };
    },
    runPrimaryMigrationTransaction: async () => ({
      ok: false,
      status: 409,
      reason: 'migration_conflict',
      message: 'Simulated Firestore conflict.',
    }),
  });

  const failRes = await apiFetch('/api/auth/migrate-primary-admin', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      currentAdminIdToken: SECRET_TEST_TOKEN_CURRENT,
      newAdminIdToken: SECRET_TEST_TOKEN_NEW,
      confirmTransfer: true,
    }),
  });
  assert.equal(failRes.status, 409);
  assert.equal(serverModule.getEffectivePrimaryAdminEmail(), OWNER_EMAIL);

  // Now simulate slow Firestore commit & fire 4 concurrent migration attempts
  let txExecutions = 0;
  serverModule.setBootstrapTestOverrides({
    verifyFirebaseToken: async (token) => {
      const nowSec = Math.floor(Date.now() / 1000);
      if (token === SECRET_TEST_TOKEN_CURRENT) {
        return { ok: true, uid: OWNER_UID, email: OWNER_EMAIL, emailVerified: true, name: 'Admin', authTime: nowSec - 5, issuedAt: nowSec - 5 };
      }
      if (token === SECRET_TEST_TOKEN_NEW) {
        return { ok: true, uid: NEW_VERIFIED_UID, email: NEW_VERIFIED_EMAIL, emailVerified: true, name: 'New', authTime: nowSec - 5, issuedAt: nowSec - 5 };
      }
      return { ok: false, status: 401, message: 'Invalid' };
    },
    runPrimaryMigrationTransaction: async () => {
      txExecutions += 1;
      await new Promise((r) => setTimeout(r, 40));
      return {
        ok: true,
        status: 200,
        migratedAt: new Date().toISOString(),
        createdSettingsDoc: false,
      };
    },
  });

  const concurrent = await Promise.all(
    Array.from({ length: 4 }).map(() =>
      apiFetch('/api/auth/migrate-primary-admin', {
        method: 'POST',
        rawHeaders: { Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          currentAdminIdToken: SECRET_TEST_TOKEN_CURRENT,
          newAdminIdToken: SECRET_TEST_TOKEN_NEW,
          confirmTransfer: true,
        }),
      })
    )
  );

  const succeeded = concurrent.filter((r) => r.status === 200);
  const rejected = concurrent.filter((r) => r.status !== 200);
  assert.equal(succeeded.length, 1);
  assert.equal(rejected.length, 3);
  assert.equal(txExecutions, 1);
  assert.equal(serverModule.getEffectivePrimaryAdminEmail(), NEW_VERIFIED_EMAIL);

  // Verify zero token leakage in logs & responses
  const allRendered = [...capturedLogLines, ...capturedResponseBodies].join('\n');
  assert.equal(allRendered.includes(SECRET_TEST_TOKEN_CURRENT), false);
  assert.equal(allRendered.includes(SECRET_TEST_TOKEN_NEW), false);
});

test('5. executeFirestorePrimaryAdminMigration executes two-phase atomic REST transaction cleanly', async () => {
  const calls: Array<{ url: string; authHeader: string; body: any }> = [];
  const fakeFetch: typeof fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const urlStr = String(url);
    const headers = new Headers(init?.headers);
    const authHeader = headers.get('Authorization') || '';
    const parsedBody = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ url: urlStr, authHeader, body: parsedBody });

    if (urlStr.endsWith(':beginTransaction')) {
      const txId = calls.length === 1 ? 'tx_phase_1' : 'tx_phase_2';
      return new Response(JSON.stringify({ transaction: txId }), { status: 200 });
    }
    if (urlStr.endsWith(':batchGet')) {
      const isPhase1 = parsedBody.transaction === 'tx_phase_1';
      return new Response(
        JSON.stringify([
          {
            found: {
              name: parsedBody.documents[0],
              updateTime: '2026-01-01T00:00:00Z',
              fields: {
                primaryAdminEmail: { stringValue: OWNER_EMAIL },
                updatedByUid: { stringValue: OWNER_UID },
              },
            },
          },
          isPhase1
            ? { missing: parsedBody.documents[1] }
            : {
                found: {
                  name: parsedBody.documents[1],
                  updateTime: '2026-01-01T00:00:01Z',
                  fields: {
                    status: { stringValue: 'pending' },
                    targetEmail: { stringValue: NEW_VERIFIED_EMAIL },
                    targetUid: { stringValue: NEW_VERIFIED_UID },
                  },
                },
              },
        ]),
        { status: 200 }
      );
    }
    if (urlStr.endsWith(':commit')) {
      return new Response(JSON.stringify({ writeResults: [{}, {}] }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const result = await executeFirestorePrimaryAdminMigration({
    projectId: 'gentle-magpie-mmn89',
    databaseId: 'test-db',
    currentAdminIdToken: SECRET_TEST_TOKEN_CURRENT,
    currentAdminEmail: OWNER_EMAIL,
    currentAdminUid: OWNER_UID,
    newAdminIdToken: SECRET_TEST_TOKEN_NEW,
    newAdminEmail: NEW_VERIFIED_EMAIL,
    newAdminUid: NEW_VERIFIED_UID,
    fetchImpl: fakeFetch,
  });

  assert.equal(result.ok, true);
  assert.equal(calls.length, 6);
  assert.equal(calls[2].authHeader, `Bearer ${SECRET_TEST_TOKEN_CURRENT}`);
  assert.equal(calls[5].authHeader, `Bearer ${SECRET_TEST_TOKEN_NEW}`);
  assert.equal(calls[5].body.writes.length, 2);
  assert.equal(calls[5].body.writes[0].update.fields.primaryAdminEmail.stringValue, NEW_VERIFIED_EMAIL);
  assert.equal(calls[5].body.writes[1].update.fields.status.stringValue, 'completed');
});
