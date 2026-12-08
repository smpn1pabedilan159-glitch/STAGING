import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { SignJWT } from 'jose';
import { JWT_AUDIENCE, JWT_ISSUER, getTeacherJwtSecret } from '../lib/auth-config.ts';

const PRIMARY_ADMIN_EMAIL = 'smpn1pabedilan.159@gmail.com';
const PRIMARY_ADMIN_UID = 'uid_primary_teacher_dir_test';
const ADMIN_PASS = 'AdminKuat123!';

let tempDataDir = '';
let serverModule: typeof import('../server.ts');
let httpServer: http.Server;
let baseUrl = '';

const origConsoleInfo = console.info;
const origConsoleWarn = console.warn;
const origConsoleError = console.error;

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
}) {
  return new SignJWT({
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
    .setIssuedAt()
    .setExpirationTime('2h')
    .sign(getTeacherJwtSecret());
}

before(async () => {
  console.info = () => {};
  console.warn = () => {};
  console.error = () => {};

  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soalpintar-teacher-login-allowlist-test-'));
  process.env.SOALPINTAR_DATA_DIR = tempDataDir;
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'test-jwt-secret-teacher-dir-must-be-32-chars!!';
  process.env.ALLOW_DEV_EPHEMERAL_SECRETS = 'false';

  serverModule = await import('../server.ts');
  httpServer = http.createServer(serverModule.app);
  await new Promise<void>((resolve) => {
    httpServer.listen(0, '127.0.0.1', () => {
      const addr = httpServer.address();
      assert.ok(addr && typeof addr === 'object');
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  if (httpServer) {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }
  if (tempDataDir && fs.existsSync(tempDataDir)) {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
  console.info = origConsoleInfo;
  console.warn = origConsoleWarn;
  console.error = origConsoleError;
});

beforeEach(() => {
  process.env.NODE_ENV = 'test';
  delete process.env.APP_ENV;
  serverModule.resetBootstrapStateForTest();
  serverModule.resetPortalStateForTest();
});


async function setupPrimaryAdmin() {
  const { teacherId: primaryId } = serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    adminUid: PRIMARY_ADMIN_UID,
    name: 'Admin Utama',
    password: ADMIN_PASS,
    // Kondisi produksi setelah bootstrap: allowlist AKTIF
    allowlistEnabled: true,
  });
  const primaryJwt = await mintTeacherJwt({
    sub: primaryId,
    email: PRIMARY_ADMIN_EMAIL,
    role: 'Admin Sekolah',
  });
  return { primaryJwt };
}

test('A. Guru yang ditambahkan lewat menu Pengguna Guru bisa login saat allowlist aktif', async () => {
  const { primaryJwt } = await setupPrimaryAdmin();

  const createRes = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      name: 'Bu Sari',
      email: 'Sari.Guru@smpn1pabedilan.sch.id',
      password: 'SandiGuru123!',
      subject: 'IPA',
      role: 'Guru Mapel',
      status: 'Aktif',
    }),
  });
  assert.equal(createRes.status, 201);
  assert.equal(createRes.body?.teacher?.needsPasswordReset, false);

  const loginRes = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({
      email: 'sari.guru@smpn1pabedilan.sch.id',
      password: 'SandiGuru123!',
      portal: 'guru',
    }),
  });
  assert.equal(loginRes.status, 200, JSON.stringify(loginRes.body));
  assert.equal(loginRes.body?.success, true);
  assert.equal(typeof loginRes.body?.sessionToken, 'string');

  // Sesi yang diterbitkan juga lolos gerbang requireAuth (/api/teachers/me)
  const meRes = await apiFetch('/api/teachers/me', {
    rawHeaders: { Authorization: `Bearer ${loginRes.body.sessionToken}` },
  });
  assert.equal(meRes.status, 200, JSON.stringify(meRes.body));
  assert.equal(meRes.body?.teacher?.email, 'sari.guru@smpn1pabedilan.sch.id');
});

test('B. Pengawas baru juga bisa login lewat portal Pengawas saat allowlist aktif', async () => {
  const { primaryJwt } = await setupPrimaryAdmin();
  const createRes = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      name: 'Pak Dedi',
      email: 'dedi.pengawas@smpn1pabedilan.sch.id',
      password: 'SandiPengawas123!',
      role: 'Pengawas',
    }),
  });
  assert.equal(createRes.status, 201);
  const loginRes = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({
      email: 'dedi.pengawas@smpn1pabedilan.sch.id',
      password: 'SandiPengawas123!',
      portal: 'pengawas',
    }),
  });
  assert.equal(loginRes.status, 200, JSON.stringify(loginRes.body));
});

test('C. Guru hasil sinkron metadata Cloud ditandai butuh sandi, lalu bisa login setelah sandi diatur', async () => {
  const { primaryJwt } = await setupPrimaryAdmin();

  const syncRes = await apiFetch('/api/teachers/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      allowMetadataOnly: true,
      teachers: [
        { id: 'cloud-1', name: 'Bu Rina', email: 'rina@smpn1pabedilan.sch.id', role: 'Guru Mapel', status: 'Aktif' },
      ],
    }),
  });
  assert.equal(syncRes.status, 200);
  const synced = (syncRes.body?.teachers || []).find((t: any) => t.email === 'rina@smpn1pabedilan.sch.id');
  assert.ok(synced);
  assert.equal(synced.needsPasswordReset, true);
  assert.equal('passwordHash' in synced, false);
  assert.equal('passwordSet' in synced, false);

  const resetRes = await apiFetch(`/api/teachers/${encodeURIComponent(synced.id)}`, {
    method: 'PUT',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({ password: 'SandiRina123!' }),
  });
  assert.equal(resetRes.status, 200);
  assert.equal(resetRes.body?.teacher?.needsPasswordReset, false);

  const loginRes = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'rina@smpn1pabedilan.sch.id', password: 'SandiRina123!', portal: 'guru' }),
  });
  assert.equal(loginRes.status, 200, JSON.stringify(loginRes.body));
});

test('D. Guru yang dinonaktifkan tetap ditolak walau sudah masuk allowlist', async () => {
  const { primaryJwt } = await setupPrimaryAdmin();
  const createRes = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({ name: 'Pak Budi', email: 'budi@smpn1pabedilan.sch.id', password: 'SandiBudi123!' }),
  });
  assert.equal(createRes.status, 201);
  const offRes = await apiFetch(`/api/teachers/${encodeURIComponent(createRes.body.teacher.id)}`, {
    method: 'PUT',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({ status: 'Nonaktif' }),
  });
  assert.equal(offRes.status, 200);
  const loginRes = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'budi@smpn1pabedilan.sch.id', password: 'SandiBudi123!', portal: 'guru' }),
  });
  assert.equal(loginRes.status, 403);
});

test('E. Daftar Pengawas lewat portal login tersimpan Nonaktif sampai diaktifkan Admin dan menolak spoofing role/admin', async () => {
  await setupPrimaryAdmin();

  // 1. Pendaftaran email Admin Utama ditolak 403
  const spoofPrimary = await apiFetch('/api/teachers/register-pengawas', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Palsu',
      email: PRIMARY_ADMIN_EMAIL,
      password: 'PasswordKuat123!',
      role: 'Admin Sekolah',
    }),
  });
  assert.equal(spoofPrimary.status, 403);

  // 2. Daftar Pengawas baru (mencoba menyisipkan role: Admin Sekolah harus diabaikan & tetap dipaksa Pengawas + Nonaktif)
  const regRes = await apiFetch('/api/teachers/register-pengawas', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Drs. Ahmad Pengawas',
      email: 'Ahmad.Pengawas@smpn1pabedilan.sch.id',
      password: 'SandiAhmad123!',
      subject: 'Pengawas Ruang 1',
      school: 'SMPN 1 Pabedilan',
      role: 'Admin Sekolah',
      status: 'Aktif',
      isActive: true,
    }),
  });
  assert.equal(regRes.status, 202, JSON.stringify(regRes.body));
  assert.equal(regRes.body?.pendingApproval, true);
  assert.equal(regRes.body?.teacher?.role, 'Pengawas');
  assert.equal(regRes.body?.teacher?.status, 'Nonaktif');
  assert.equal(regRes.body?.teacher?.source, 'portal_daftar');

  // 3. Belum bisa login sebelum diaktifkan Admin (403 pending_approval)
  const preApprovalLogin = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({
      email: 'ahmad.pengawas@smpn1pabedilan.sch.id',
      password: 'SandiAhmad123!',
      portal: 'pengawas',
    }),
  });
  assert.equal(preApprovalLogin.status, 403);
  assert.equal(preApprovalLogin.body?.code, 'pending_approval');

  // 4. Daftar ulang email yang masih pending mengembalikan 409 pending_approval
  const dupPending = await apiFetch('/api/teachers/register-pengawas', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Drs. Ahmad Pengawas',
      email: 'ahmad.pengawas@smpn1pabedilan.sch.id',
      password: 'SandiAhmad123!',
    }),
  });
  assert.equal(dupPending.status, 409);
  assert.equal(dupPending.body?.code, 'pending_approval');
});

test('F. Admin Sekolah sekunder bisa mengaktifkan Pengawas hasil daftar portal dan Pengawas hanya bisa login di portal Pengawas', async () => {
  const { primaryJwt } = await setupPrimaryAdmin();

  const secAdminCreate = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      name: 'Admin Sekunder',
      email: 'sec.admin@smpn1pabedilan.sch.id',
      password: 'SandiSecAdmin123!',
      role: 'Admin Sekolah',
      status: 'Aktif',
    }),
  });
  assert.equal(secAdminCreate.status, 201);
  const secAdminJwt = await mintTeacherJwt({
    sub: String(secAdminCreate.body.teacher.id),
    email: 'sec.admin@smpn1pabedilan.sch.id',
    role: 'Admin Sekolah',
  });

  const regRes = await apiFetch('/api/teachers/register-pengawas', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Ibu Pengawas Baru',
      email: 'pengawas.baru@smpn1pabedilan.sch.id',
      password: 'SandiPengawasBaru123!',
      subject: 'Ruang 2',
    }),
  });
  assert.equal(regRes.status, 202);
  const pengawasId = String(regRes.body.teacher.id);

  // Admin Sekolah sekunder mengaktifkan Pengawas
  const activateRes = await apiFetch(`/api/teachers/${encodeURIComponent(pengawasId)}`, {
    method: 'PUT',
    rawHeaders: { Authorization: `Bearer ${secAdminJwt}` },
    body: JSON.stringify({ status: 'Aktif', isActive: true }),
  });
  assert.equal(activateRes.status, 200, JSON.stringify(activateRes.body));
  assert.equal(activateRes.body?.teacher?.status, 'Aktif');
  assert.equal(activateRes.body?.teacher?.role, 'Pengawas');

  // Login lewat portal Pengawas berhasil
  const loginPengawas = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({
      email: 'pengawas.baru@smpn1pabedilan.sch.id',
      password: 'SandiPengawasBaru123!',
      portal: 'pengawas',
    }),
  });
  assert.equal(loginPengawas.status, 200, JSON.stringify(loginPengawas.body));
  assert.equal(loginPengawas.body?.teacher?.role, 'Pengawas');
  assert.ok(loginPengawas.headers.get('set-cookie')?.includes('teacher_session='));

  // Login lintas portal (admin / guru) tetap ditolak 403 portal_role_mismatch
  const wrongPortal = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({
      email: 'pengawas.baru@smpn1pabedilan.sch.id',
      password: 'SandiPengawasBaru123!',
      portal: 'admin',
    }),
  });
  assert.equal(wrongPortal.status, 403);
  assert.equal(wrongPortal.body?.code, 'portal_role_mismatch');
});

test('G. Pengawas allowlist-only bisa aktivasi kata sandi lewat Google Auth terverifikasi dan tidak bisa ditimpa ulang', async () => {
  const { primaryJwt } = await setupPrimaryAdmin();
  const allowPengawasEmail = 'pengawas.allow@smpn1pabedilan.sch.id';

  const syncRes = await apiFetch('/api/auth/allowlist-sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      allowlistEnabled: true,
      accounts: [
        {
          id: 'pengawas_allow_id',
          email: allowPengawasEmail,
          displayName: 'Pak Pengawas Allowlist',
          role: 'Pengawas',
          isActive: true,
        },
      ],
    }),
  });
  assert.equal(syncRes.status, 200);

  // Tanpa Google verification, diarahkan ke aktivasi Google (409 activation_requires_google)
  const noGoogleRes = await apiFetch('/api/teachers/register-pengawas', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Pak Pengawas Allowlist',
      email: allowPengawasEmail,
      password: 'SandiAllow123!',
    }),
  });
  assert.equal(noGoogleRes.status, 409);
  assert.equal(noGoogleRes.body?.code, 'activation_requires_google');

  serverModule.setStorageVerificationTestHooks({
    verifyFirebaseToken: async (token: string) => {
      if (token === 'fb-pengawas-allow') {
        return {
          ok: true,
          uid: 'uid_pengawas_allow',
          email: allowPengawasEmail,
          emailVerified: true,
          name: 'Pak Pengawas Allowlist',
        };
      }
      if (token === 'fb-other-user') {
        return {
          ok: true,
          uid: 'uid_other',
          email: 'oranglain@smpn1pabedilan.sch.id',
          emailVerified: true,
          name: 'Orang Lain',
        };
      }
      return { ok: false, status: 401, message: 'Invalid token' };
    },
  });

  try {
    // Email Google berbeda ditolak 403
    const mismatchGoogle = await apiFetch('/api/teachers/register-pengawas', {
      method: 'POST',
      rawHeaders: { Authorization: 'Bearer fb-other-user' },
      body: JSON.stringify({
        name: 'Pak Pengawas Allowlist',
        email: allowPengawasEmail,
        password: 'SandiAllow123!',
      }),
    });
    assert.equal(mismatchGoogle.status, 403);

    // Email Google cocok -> aktivasi sandi + terbit sesi Pengawas (201)
    const activateRes = await apiFetch('/api/teachers/register-pengawas', {
      method: 'POST',
      rawHeaders: { Authorization: 'Bearer fb-pengawas-allow' },
      body: JSON.stringify({
        name: 'Pak Pengawas Allowlist',
        email: allowPengawasEmail,
        password: 'SandiAllow123!',
        subject: 'Ruang Lab Komputer',
      }),
    });
    assert.equal(activateRes.status, 201, JSON.stringify(activateRes.body));
    assert.equal(activateRes.body?.activated, true);
    assert.equal(activateRes.body?.teacher?.role, 'Pengawas');
    assert.ok(activateRes.body?.sessionToken);

    // Setelah sandi aktif, tidak bisa ditimpa ulang lewat register-pengawas
    const overwriteAttempt = await apiFetch('/api/teachers/register-pengawas', {
      method: 'POST',
      rawHeaders: { Authorization: 'Bearer fb-pengawas-allow' },
      body: JSON.stringify({
        name: 'Pak Pengawas Allowlist',
        email: allowPengawasEmail,
        password: 'SandiBaruBypass123!',
      }),
    });
    assert.equal(overwriteAttempt.status, 409);
    assert.equal(overwriteAttempt.body?.code, 'already_registered');

    // Sekarang login dengan Email + Kata Sandi berhasil
    const pwdLogin = await apiFetch('/api/teachers/login', {
      method: 'POST',
      body: JSON.stringify({
        email: allowPengawasEmail,
        password: 'SandiAllow123!',
        portal: 'pengawas',
      }),
    });
    assert.equal(pwdLogin.status, 200, JSON.stringify(pwdLogin.body));
  } finally {
    serverModule.setStorageVerificationTestHooks(undefined);
  }
});

test('H. Allowlist-sync dari cloud tidak menghapus Pengawas aktif yang baru ditambahkan lokal di server', async () => {
  const { primaryJwt } = await setupPrimaryAdmin();

  const createLocalPengawas = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      name: 'Pengawas Lokal Baru',
      email: 'pengawas.lokal@smpn1pabedilan.sch.id',
      password: 'SandiLokal123!',
      role: 'Pengawas',
      status: 'Aktif',
    }),
  });
  assert.equal(createLocalPengawas.status, 201);

  // Simulasikan client cloud lama melakukan allowlist-sync tanpa menyertakan pengawas.lokal
  const cloudSync = await apiFetch('/api/auth/allowlist-sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      allowlistEnabled: true,
      accounts: [
        {
          id: 'guru_cloud_1',
          email: 'guru.cloud@smpn1pabedilan.sch.id',
          displayName: 'Guru Cloud',
          role: 'Guru Mapel',
          isActive: true,
        },
      ],
    }),
  });
  assert.equal(cloudSync.status, 200);

  // Pengawas lokal tetap dapat login (tidak terhapus dari allowlist)
  const loginRes = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({
      email: 'pengawas.lokal@smpn1pabedilan.sch.id',
      password: 'SandiLokal123!',
      portal: 'pengawas',
    }),
  });
  assert.equal(loginRes.status, 200, JSON.stringify(loginRes.body));
});

