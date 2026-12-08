import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { SignJWT } from 'jose';
import {
  JWT_AUDIENCE,
  JWT_ISSUER,
  STUDENT_SESSION_AUDIENCE,
  STUDENT_SESSION_ISSUER,
  getStudentSessionSecret,
  getTeacherJwtSecret,
} from '../lib/auth-config.ts';
import { consumeRateLimit } from '../lib/rate-limit.ts';
import {
  canRenderAuthenticatedPortal,
  evaluateStudentVerificationResponse,
  evaluateTeacherVerificationResponse,
  getInitialSessionVerification,
} from '../src/utils/sessionVerification.ts';
import {
  buildDistZip,
  collectDistEntries,
  isForbiddenArchivePath,
  verifyArchiveContents,
} from '../scripts/build-dist-zip.mjs';

const PRIMARY_ADMIN_EMAIL = 'smpn1pabedilan.159@gmail.com';
const PRIMARY_ADMIN_UID = 'uid_primary_admin_audit';
const ADMIN_PASS = 'AdminKuat123!';
const GURU_EMAIL = 'guru.ipa@smpn1pabedilan.sch.id';
const GURU_PASS = 'GuruIpaKuat123!';
const PENGAWAS_EMAIL = 'pengawas.ruang@smpn1pabedilan.sch.id';
const PENGAWAS_PASS = 'PengawasKuat123!';
const SEC_ADMIN_EMAIL = 'wakasek.admin@smpn1pabedilan.sch.id';
const SEC_ADMIN_PASS = 'WakasekKuat123!';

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

async function seedStandardPortalFixtures() {
  const { teacherId: primaryAdminId } = serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    adminUid: PRIMARY_ADMIN_UID,
    name: 'Admin Utama SMPN 1 Pabedilan',
    password: ADMIN_PASS,
    allowlistEnabled: false,
  });

  const primaryAdminJwt = await mintTeacherJwt({
    sub: primaryAdminId,
    email: PRIMARY_ADMIN_EMAIL,
    name: 'Admin Utama SMPN 1 Pabedilan',
    role: 'Admin Sekolah',
  });

  const guruRes = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      name: 'Budi Santoso, S.Pd.',
      email: GURU_EMAIL,
      password: GURU_PASS,
      subject: 'IPA',
      role: 'Guru Mapel',
    }),
  });
  assert.equal(guruRes.status, 201);

  const pengawasRes = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      name: 'Siti Rahma, S.Pd.',
      email: PENGAWAS_EMAIL,
      password: PENGAWAS_PASS,
      role: 'Pengawas',
    }),
  });
  assert.equal(pengawasRes.status, 201);

  const secAdminRes = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      name: 'Wakasek Kurikulum',
      email: SEC_ADMIN_EMAIL,
      password: SEC_ADMIN_PASS,
      role: 'Admin Sekolah',
    }),
  });
  assert.equal(secAdminRes.status, 201);

  const activeParticipantRes = await apiFetch('/api/participants', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      name: 'Dewi Lestari',
      nisn: '0091234501',
      kelas: '9A',
      ruang: 'R01',
      status: 'Aktif',
      accessCode: '1234567',
    }),
  });
  assert.equal(activeParticipantRes.status, 200);

  const inactiveParticipantRes = await apiFetch('/api/participants', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      name: 'Rudi Hartono',
      nisn: '0091234502',
      kelas: '9B',
      ruang: 'R02',
      status: 'Nonaktif',
      accessCode: '7654321',
    }),
  });
  assert.equal(inactiveParticipantRes.status, 200);

  const activeRoomRes = await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      title: 'PAS IPA Kelas 9',
      subject: 'IPA',
      grade: 'IX',
      isActive: true,
      expiryDateTime: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    }),
  });
  assert.equal(activeRoomRes.status, 200);

  const pausedRoomRes = await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      token: 'UJIANJEDA',
      title: 'PAS IPS Dijeda',
      subject: 'IPS',
      grade: 'IX',
      isActive: false,
      expiryDateTime: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    }),
  });
  assert.equal(pausedRoomRes.status, 200);

  const expiredRoomRes = await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      token: 'UJIANEXPIRED',
      title: 'PAS Matematika Kedaluwarsa',
      subject: 'Matematika',
      grade: 'IX',
      isActive: true,
      expiryDateTime: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    }),
  });
  assert.equal(expiredRoomRes.status, 200);

  return {
    primaryAdminId,
    primaryAdminJwt,
    guru: guruRes.body.teacher,
    pengawas: pengawasRes.body.teacher,
    secondaryAdmin: secAdminRes.body.teacher,
  };
}

before(async () => {
  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soalpintar-login-audit-'));
  process.env.NODE_ENV = 'test';
  process.env.SOALPINTAR_NO_LISTEN = '1';
  process.env.SOALPINTAR_ALLOW_TEST_HOOKS = '1';
  process.env.SOALPINTAR_DATA_DIR = tempDataDir;
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
  process.env.BOOTSTRAP_ADMIN_SECRET = crypto.randomBytes(32).toString('hex');

  console.info = () => {};
  console.warn = () => {};
  console.error = () => {};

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
  serverModule.resetBootstrapStateForTest();
  serverModule.resetPortalStateForTest();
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

test('1. Peserta dengan identitas, token aktif, dan kode akses benar berhasil login & memperoleh studentSessionToken', async () => {
  await seedStandardPortalFixtures();

  const verifyRes = await apiFetch('/api/portal/participants/verify-access', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      accessCode: '1234567',
      deviceId: 'dev-student-001',
    }),
  });
  assert.equal(verifyRes.status, 200);
  assert.equal(verifyRes.body.success, true);
  assert.equal(verifyRes.body.verified, true);
  assert.equal(typeof verifyRes.body.studentSessionToken, 'string');
  assert.ok(verifyRes.body.studentSessionToken.length > 20);

  const loginRes = await apiFetch('/api/student-login', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': verifyRes.body.studentSessionToken },
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      kelas: '9A',
      accessCode: '1234567',
      deviceId: 'dev-student-001',
    }),
  });
  assert.equal(loginRes.status, 200);
  assert.equal(loginRes.body.success, true);
  assert.equal(typeof loginRes.body.studentSessionToken, 'string');
  assert.ok(loginRes.body.studentSessionToken.length > 20);
  assert.equal(loginRes.body.participant.nisn, '0091234501');
  assert.equal(loginRes.body.participant.name, 'Dewi Lestari');
});

test('2. Peserta dengan NISN salah, nama tidak cocok, atau kode akses salah ditolak tanpa studentSessionToken', async () => {
  await seedStandardPortalFixtures();

  const wrongNisn = await apiFetch('/api/portal/participants/verify-access', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Dewi Lestari',
      nisn: '9999999999',
      accessCode: '1234567',
      deviceId: 'dev-student-001',
    }),
  });
  assert.equal(wrongNisn.status, 403);
  assert.equal(wrongNisn.body.verified, false);
  assert.equal(wrongNisn.body.studentSessionToken, undefined);

  const mismatchName = await apiFetch('/api/portal/participants/verify-access', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Bukan Dewi',
      nisn: '0091234501',
      accessCode: '1234567',
      deviceId: 'dev-student-001',
    }),
  });
  assert.equal(mismatchName.status, 403);
  assert.equal(mismatchName.body.studentSessionToken, undefined);

  const wrongCode = await apiFetch('/api/portal/participants/verify-access', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      accessCode: '9999999',
      deviceId: 'dev-student-001',
    }),
  });
  assert.equal(wrongCode.status, 403);
  assert.equal(wrongCode.body.studentSessionToken, undefined);

  const directBypass = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      kelas: '9A',
      deviceId: 'dev-student-001',
    }),
  });
  assert.equal(directBypass.status, 400);
  assert.equal(directBypass.body.studentSessionToken, undefined);
});

test('3. Peserta dengan token ujian salah atau tidak terdaftar ditolak (404) tanpa studentSessionToken', async () => {
  await seedStandardPortalFixtures();

  const verifyUnknown = await apiFetch('/api/portal/participants/verify-access', {
    method: 'POST',
    body: JSON.stringify({
      token: 'TIDAKADA',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      accessCode: '1234567',
      deviceId: 'dev-student-001',
    }),
  });
  assert.equal(verifyUnknown.status, 404);
  assert.equal(verifyUnknown.body.studentSessionToken, undefined);

  const loginUnknown = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'TIDAKADA',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      accessCode: '1234567',
      deviceId: 'dev-student-001',
    }),
  });
  assert.equal(loginUnknown.status, 404);
  assert.equal(loginUnknown.body.studentSessionToken, undefined);
});

test('4. Peserta berstatus Nonaktif ditolak (403) tanpa studentSessionToken', async () => {
  await seedStandardPortalFixtures();

  const verifyRes = await apiFetch('/api/portal/participants/verify-access', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Rudi Hartono',
      nisn: '0091234502',
      accessCode: '7654321',
      deviceId: 'dev-student-002',
    }),
  });
  assert.equal(verifyRes.status, 403);
  assert.equal(verifyRes.body.studentSessionToken, undefined);

  const loginRes = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Rudi Hartono',
      nisn: '0091234502',
      accessCode: '7654321',
      deviceId: 'dev-student-002',
    }),
  });
  assert.equal(loginRes.status, 403);
  assert.equal(loginRes.body.studentSessionToken, undefined);
});

test('5. Token ujian yang sudah kedaluwarsa ditolak (403) tanpa studentSessionToken', async () => {
  await seedStandardPortalFixtures();

  const verifyExpired = await apiFetch('/api/portal/participants/verify-access', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANEXPIRED',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      accessCode: '1234567',
      deviceId: 'dev-student-001',
    }),
  });
  assert.equal(verifyExpired.status, 403);
  assert.equal(verifyExpired.body.studentSessionToken, undefined);

  const loginExpired = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANEXPIRED',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      accessCode: '1234567',
      deviceId: 'dev-student-001',
    }),
  });
  assert.equal(loginExpired.status, 403);
  assert.equal(loginExpired.body.studentSessionToken, undefined);
});

test('6. Token ujian yang dijeda (isActive === false) ditolak (403) tanpa studentSessionToken', async () => {
  await seedStandardPortalFixtures();

  const verifyPaused = await apiFetch('/api/portal/participants/verify-access', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANJEDA',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      accessCode: '1234567',
      deviceId: 'dev-student-001',
    }),
  });
  assert.equal(verifyPaused.status, 403);
  assert.equal(verifyPaused.body.studentSessionToken, undefined);

  const loginPaused = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANJEDA',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      accessCode: '1234567',
      deviceId: 'dev-student-001',
    }),
  });
  assert.equal(loginPaused.status, 403);
  assert.equal(loginPaused.body.studentSessionToken, undefined);
});

test('7. Tidak ada fallback bypass offline/demo PII di frontend dan akses langsung student-login tanpa kode akses ditolak', async () => {
  await seedStandardPortalFixtures();

  // Attempt student-login with placeholder '-' NISN or missing accessCode
  const placeholderNisn = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Dewi Lestari',
      nisn: '-',
      accessCode: '1234567',
      deviceId: 'dev-student-001',
    }),
  });
  assert.equal(placeholderNisn.status, 400);
  assert.equal(placeholderNisn.body.studentSessionToken, undefined);

  const missingCode = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      deviceId: 'dev-student-001',
    }),
  });
  assert.equal(missingCode.status, 400);
  assert.equal(missingCode.body.studentSessionToken, undefined);

  const loginViewSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/LoginView.tsx'), 'utf8');
  const examPlayerSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/SecureExamPlayer.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');

  // Verify no fallback offline bypass & no hardcoded demo student PII in LoginView / SecureExamPlayer
  assert.equal(loginViewSrc.includes('Ahmad Raihan Pratama'), false);
  assert.equal(loginViewSrc.includes('0089283741'), false);
  assert.equal(loginViewSrc.includes('registeredTeachers'), false);
  assert.equal(loginViewSrc.includes('Login belum dapat diverifikasi oleh server'), true);
  assert.equal(examPlayerSrc.includes('fallbackToken'), false);
  assert.equal(examPlayerSrc.includes('Login belum dapat diverifikasi oleh server'), true);
  assert.equal(appSrc.includes('<LoginView'), true);
  assert.equal(appSrc.includes('getStudentExamSessionToken()'), true);
});

test('8. Guru Mapel dengan password salah ditolak (401), brute-force dibatasi (429), dan role ditentukan server', async () => {
  await seedStandardPortalFixtures();

  for (let i = 0; i < 8; i += 1) {
    const wrongPassRes = await apiFetch('/api/teachers/login', {
      method: 'POST',
      body: JSON.stringify({
        email: GURU_EMAIL,
        password: 'SalahPassword123',
        role: 'Admin Sekolah', // spoofed client role must not grant privileges
      }),
    });
    assert.equal(wrongPassRes.status, 401);
    assert.equal(wrongPassRes.body.sessionToken, undefined);
    assert.equal(wrongPassRes.headers.get('set-cookie'), null);
  }

  // 9th consecutive failed attempt hits rate limiter (429)
  const limitedRes = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({
      email: GURU_EMAIL,
      password: GURU_PASS,
    }),
  });
  assert.equal(limitedRes.status, 429);
  assert.ok(Number(limitedRes.headers.get('retry-after')) >= 1);

  // Clear rate limit & confirm valid Guru Mapel login preserves server role
  serverModule.resetBootstrapStateForTest();
  serverModule.resetPortalStateForTest();
  await seedStandardPortalFixtures();
  const validGuruRes = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({
      email: GURU_EMAIL,
      password: GURU_PASS,
      role: 'Admin Sekolah',
    }),
  });
  assert.equal(validGuruRes.status, 200);
  assert.equal(validGuruRes.body.teacher.role, 'Guru Mapel');
  assert.equal(validGuruRes.body.teacher.isPrimaryAdmin, false);
});

test('9. Guru Mapel berstatus Nonaktif ditolak (403) saat login', async () => {
  const { primaryAdminJwt, guru } = await seedStandardPortalFixtures();

  const deactivateRes = await apiFetch(`/api/teachers/${guru.id}`, {
    method: 'PATCH',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({ status: 'Nonaktif', isActive: false }),
  });
  assert.equal(deactivateRes.status, 200);

  const loginRes = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({
      email: GURU_EMAIL,
      password: GURU_PASS,
    }),
  });
  assert.equal(loginRes.status, 403);
  assert.equal(loginRes.body.sessionToken, undefined);
});

test('10. Pengawas hanya bisa mengakses fitur pengawasan dan ditolak (403) pada endpoint Admin & Guru Mapel', async () => {
  const { primaryAdminJwt } = await seedStandardPortalFixtures();

  const pengawasLogin = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({
      email: PENGAWAS_EMAIL,
      password: PENGAWAS_PASS,
    }),
  });
  assert.equal(pengawasLogin.status, 200);
  assert.equal(pengawasLogin.body.teacher.role, 'Pengawas');
  const pengawasJwt = pengawasLogin.body.sessionToken as string;

  // Allowed monitoring routes
  const allowedMonitoring = await Promise.all([
    apiFetch('/api/rooms', { rawHeaders: { Authorization: `Bearer ${pengawasJwt}` } }),
    apiFetch('/api/violations', { rawHeaders: { Authorization: `Bearer ${pengawasJwt}` } }),
    apiFetch('/api/monitor/student-logins', { rawHeaders: { Authorization: `Bearer ${pengawasJwt}` } }),
    apiFetch('/api/participants', { rawHeaders: { Authorization: `Bearer ${pengawasJwt}` } }),
  ]);
  for (const r of allowedMonitoring) {
    assert.equal(r.status, 200);
  }

  // Forbidden Admin & Guru endpoints -> ALL 403
  const forbiddenForPengawas = await Promise.all([
    apiFetch('/api/teachers', { rawHeaders: { Authorization: `Bearer ${pengawasJwt}` } }),
    apiFetch('/api/participants', {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${pengawasJwt}` },
      body: JSON.stringify({ name: 'Siswa Illegal', nisn: '0099999999', kelas: '9A' }),
    }),
    apiFetch('/api/rooms', {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${pengawasJwt}` },
      body: JSON.stringify({ token: 'ROGUE1', title: 'Illegal Room' }),
    }),
    apiFetch('/api/rooms/UJIANAKTIF', {
      method: 'DELETE',
      rawHeaders: { Authorization: `Bearer ${pengawasJwt}` },
    }),
    apiFetch('/api/admin/clear-data', {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${pengawasJwt}` },
      body: JSON.stringify({ scope: 'live_sessions' }),
    }),
    apiFetch('/api/gas/settings', {
      method: 'PUT',
      rawHeaders: { Authorization: `Bearer ${pengawasJwt}` },
      body: JSON.stringify({ explicitAdminSave: true, guruName: 'Hack' }),
    }),
    apiFetch('/api/generate-questions', {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${pengawasJwt}` },
      body: JSON.stringify({ topic: 'Matematika' }),
    }),
  ]);
  for (const r of forbiddenForPengawas) {
    assert.equal(r.status, 403);
  }

  // Verify primary admin still works as sanity check
  const adminMe = await apiFetch('/api/teachers/me', {
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
  });
  assert.equal(adminMe.status, 200);
  assert.equal(adminMe.body.teacher.isPrimaryAdmin, true);
});

test('11. Admin Sekolah non-utama ditolak (403) pada seluruh fungsi eksklusif Admin Utama', async () => {
  const { secondaryAdmin } = await seedStandardPortalFixtures();

  const secAdminLogin = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({
      email: SEC_ADMIN_EMAIL,
      password: SEC_ADMIN_PASS,
    }),
  });
  assert.equal(secAdminLogin.status, 200);
  assert.equal(secAdminLogin.body.teacher.role, 'Admin Sekolah');
  assert.equal(secAdminLogin.body.teacher.isPrimaryAdmin, false);
  const secAdminJwt = secAdminLogin.body.sessionToken as string;

  const meRes = await apiFetch('/api/teachers/me', {
    rawHeaders: { Authorization: `Bearer ${secAdminJwt}` },
  });
  assert.equal(meRes.status, 200);
  assert.equal(meRes.body.teacher.isPrimaryAdmin, false);
  assert.equal(meRes.body.teacher.canonicalRole, 'Admin Sekolah');

  // Non-primary Admin Sekolah CAN create Guru Mapel
  const createGuru = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${secAdminJwt}` },
    body: JSON.stringify({
      name: 'Guru Bahasa',
      email: 'guru.bahasa@smpn1pabedilan.sch.id',
      password: 'PasswordKuat123!',
      role: 'Guru Mapel',
    }),
  });
  assert.equal(createGuru.status, 201);

  // Non-primary Admin Sekolah MUST be rejected (403) on Primary Admin endpoints
  const primaryOnlyAttempts = await Promise.all([
    apiFetch('/api/auth/migrate-primary-admin', {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${secAdminJwt}` },
      body: JSON.stringify({ confirmTransfer: true }),
    }),
    apiFetch('/api/auth/allowlist-sync', {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${secAdminJwt}` },
      body: JSON.stringify({ allowlistEnabled: false, accounts: [] }),
    }),
    apiFetch('/api/admin/clear-data', {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${secAdminJwt}` },
      body: JSON.stringify({ scope: 'all' }),
    }),
    apiFetch('/api/gas/settings', {
      method: 'PUT',
      rawHeaders: { Authorization: `Bearer ${secAdminJwt}` },
      body: JSON.stringify({ explicitAdminSave: true, webAppUrl: 'https://evil.example/exec' }),
    }),
    apiFetch('/api/gas/settings/sync', {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${secAdminJwt}` },
      body: JSON.stringify({ webAppUrl: 'https://evil.example/exec' }),
    }),
    apiFetch('/api/gas/settings/password', {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${secAdminJwt}` },
      body: JSON.stringify({ action: 'set', newPassword: 'NewPassword123!' }),
    }),
    apiFetch('/api/teachers', {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${secAdminJwt}` },
      body: JSON.stringify({
        name: 'Rogue Admin Sekolah',
        email: 'rogue.admin@smpn1pabedilan.sch.id',
        password: 'PasswordKuat123!',
        role: 'Admin Sekolah',
      }),
    }),
    apiFetch(`/api/teachers/${secondaryAdmin.id}`, {
      method: 'PATCH',
      rawHeaders: { Authorization: `Bearer ${secAdminJwt}` },
      body: JSON.stringify({ name: 'Self Edit Blocked For Admin Sekolah' }),
    }),
  ]);
  for (const r of primaryOnlyAttempts) {
    assert.equal(r.status, 403);
  }
});

test('12. Pengguna tanpa autentikasi ditolak (401) pada endpoint privat & endpoint publik portal bebas kebocoran PII', async () => {
  await seedStandardPortalFixtures();

  const protectedGets = [
    '/api/teachers/me',
    '/api/auth/session',
    '/api/teachers',
    '/api/participants',
    '/api/rooms',
    '/api/violations',
    '/api/monitor/student-logins',
    '/api/exam-results',
    '/api/gas/settings',
  ];

  for (const endpoint of protectedGets) {
    const res = await apiFetch(endpoint);
    assert.equal(res.status, 401, `Expected 401 for unauthenticated GET ${endpoint}, got ${res.status}`);
  }

  // Public portal endpoints MUST NOT expose teacher emails or participant NISN/names/accessCodes
  const portalTeachers = await apiFetch('/api/portal/teachers');
  assert.equal(portalTeachers.status, 200);
  assert.deepEqual(portalTeachers.body.teachers, []);
  assert.equal(portalTeachers.rawText.includes(GURU_EMAIL), false);
  assert.equal(portalTeachers.rawText.includes(PENGAWAS_EMAIL), false);
  assert.equal(portalTeachers.rawText.includes(PRIMARY_ADMIN_EMAIL), false);

  const portalParticipants = await apiFetch('/api/portal/participants');
  assert.equal(portalParticipants.status, 200);
  assert.equal(portalParticipants.body.requiresAccessCode, true);
  assert.deepEqual(portalParticipants.body.participants, []);
  assert.equal(portalParticipants.rawText.includes('Dewi Lestari'), false);
  assert.equal(portalParticipants.rawText.includes('0091234501'), false);
  assert.equal(portalParticipants.rawText.includes('1234567'), false);

  const partialLookup = await apiFetch('/api/portal/participants/lookup?nisn=0091234501');
  assert.equal(partialLookup.status, 200);
  assert.equal(partialLookup.body.found, false);
  assert.equal(partialLookup.body.participant, null);
});

test('13. Sesi aktif (JWT / Cookie) langsung ditolak begitu akun dinonaktifkan oleh Admin', async () => {
  const { primaryAdminJwt, guru } = await seedStandardPortalFixtures();

  const guruLogin = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({
      email: GURU_EMAIL,
      password: GURU_PASS,
    }),
  });
  assert.equal(guruLogin.status, 200);
  const oldGuruJwt = guruLogin.body.sessionToken as string;

  // Before deactivation: session works
  const beforeMe = await apiFetch('/api/teachers/me', {
    rawHeaders: { Authorization: `Bearer ${oldGuruJwt}` },
  });
  assert.equal(beforeMe.status, 200);

  // Admin deactivates Guru Mapel
  const deactivateRes = await apiFetch(`/api/teachers/${guru.id}`, {
    method: 'PATCH',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({ status: 'Nonaktif', isActive: false }),
  });
  assert.equal(deactivateRes.status, 200);

  // Old JWT is immediately rejected on /api/teachers/me, /api/auth/session, and protected resources
  const afterMe = await apiFetch('/api/teachers/me', {
    rawHeaders: { Authorization: `Bearer ${oldGuruJwt}` },
  });
  assert.ok(afterMe.status === 401 || afterMe.status === 403);

  const afterSession = await apiFetch('/api/auth/session', {
    rawHeaders: { Authorization: `Bearer ${oldGuruJwt}` },
  });
  assert.ok(afterSession.status === 401 || afterSession.status === 403);

  const afterRooms = await apiFetch('/api/rooms', {
    rawHeaders: { Authorization: `Bearer ${oldGuruJwt}` },
  });
  assert.ok(afterRooms.status === 401 || afterRooms.status === 403);
});

test('14. Daftar peserta kosong dan Mode Ujian Terbuka nonaktif menolak login & kode 7 digit sembarang dengan pesan jelas', async () => {
  const { teacherId: primaryAdminId } = serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    adminUid: PRIMARY_ADMIN_UID,
    name: 'Admin Utama SMPN 1 Pabedilan',
    password: ADMIN_PASS,
    allowlistEnabled: false,
  });
  const primaryAdminJwt = await mintTeacherJwt({
    sub: primaryAdminId,
    email: PRIMARY_ADMIN_EMAIL,
    name: 'Admin Utama SMPN 1 Pabedilan',
    role: 'Admin Sekolah',
  });

  const createRoom = await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      title: 'PAS IPA Kelas 9',
      subject: 'IPA',
      grade: 'IX',
      isActive: true,
      expiryDateTime: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    }),
  });
  assert.equal(createRoom.status, 200);

  const portalMeta = await apiFetch('/api/portal/participants');
  assert.equal(portalMeta.status, 200);
  assert.equal(portalMeta.body.hasRegistry, false);
  assert.equal(portalMeta.body.participantRegistryRequired, true);
  assert.equal(portalMeta.body.openExamModeEnabled, false);
  assert.equal(portalMeta.body.requiresAccessCode, true);

  const publicRoom = await apiFetch('/api/rooms/UJIANAKTIF');
  assert.equal(publicRoom.status, 200);
  assert.equal(publicRoom.body.room.hasRegistry, false);
  assert.equal(publicRoom.body.room.participantRegistryRequired, true);
  assert.equal(publicRoom.body.room.openExamModeEnabled, false);
  assert.equal(publicRoom.body.room.requiresAccessCode, true);

  const publicRoomsList = await apiFetch('/api/portal/rooms');
  assert.equal(publicRoomsList.status, 200);
  assert.equal(publicRoomsList.body.hasRegistry, false);
  assert.equal(publicRoomsList.body.openExamModeEnabled, false);
  assert.equal(publicRoomsList.body.requiresAccessCode, true);

  // Arbitrary 7-digit access code MUST NOT verify when registry is empty and open mode is OFF
  const verifyEmpty = await apiFetch('/api/portal/participants/verify-access', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Siswa Sembarang',
      nisn: '0099887766',
      accessCode: '1234567',
      deviceId: 'dev-empty-01',
    }),
  });
  assert.equal(verifyEmpty.status, 403);
  assert.equal(verifyEmpty.body.verified, false);
  assert.equal(verifyEmpty.body.code, 'participant_registry_empty');
  assert.match(verifyEmpty.body.message, /Daftar peserta ujian belum tersedia/i);
  assert.equal(verifyEmpty.body.studentSessionToken, undefined);

  // Direct student-login without code AND with arbitrary 7-digit code MUST fail (403)
  const loginNoCode = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Siswa Sembarang',
      nisn: '0099887766',
      kelas: '9A',
      deviceId: 'dev-empty-01',
    }),
  });
  assert.equal(loginNoCode.status, 403);
  assert.equal(loginNoCode.body.code, 'participant_registry_empty');
  assert.match(loginNoCode.body.message, /Daftar peserta ujian belum tersedia/i);
  assert.equal(loginNoCode.body.studentSessionToken, undefined);

  const loginArbitraryCode = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Siswa Sembarang',
      nisn: '0099887766',
      kelas: '9A',
      accessCode: '7654321',
      deviceId: 'dev-empty-01',
    }),
  });
  assert.equal(loginArbitraryCode.status, 403);
  assert.equal(loginArbitraryCode.body.code, 'participant_registry_empty');
  assert.equal(loginArbitraryCode.body.studentSessionToken, undefined);
});

test('15. Mode Ujian Terbuka hanya bisa diatur Admin Utama, mewajibkan kebijakan akses khusus, dan menonaktifkan sesi lama saat dimatikan', async () => {
  const { primaryAdminJwt } = await seedStandardPortalFixtures();

  // Create a second active room outside the open-mode allowlist
  const extraRoom = await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      token: 'UJIANLAIN',
      title: 'PAS Bahasa Indonesia',
      subject: 'Bahasa Indonesia',
      grade: 'IX',
      isActive: true,
      expiryDateTime: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    }),
  });
  assert.equal(extraRoom.status, 200);

  // Default policy is disabled & does not allow open exam access
  const defaultPolicyRes = await apiFetch('/api/admin/open-exam-policy', {
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
  });
  assert.equal(defaultPolicyRes.status, 200);
  assert.equal(defaultPolicyRes.body.policy.openExamModeEnabled, false);
  assert.equal(defaultPolicyRes.body.policy.requireOpenExamAccessCode, true);
  assert.equal(defaultPolicyRes.body.policy.hasOpenExamAccessCode, false);

  // Non-primary Admin Sekolah, Guru Mapel, and Pengawas are blocked (403) from mutating open exam policy
  for (const creds of [
    { email: SEC_ADMIN_EMAIL, password: SEC_ADMIN_PASS },
    { email: GURU_EMAIL, password: GURU_PASS },
    { email: PENGAWAS_EMAIL, password: PENGAWAS_PASS },
  ]) {
    const staffLogin = await apiFetch('/api/teachers/login', {
      method: 'POST',
      body: JSON.stringify(creds),
    });
    assert.equal(staffLogin.status, 200);
    const staffJwt = staffLogin.body.sessionToken as string;

    const putAttempt = await apiFetch('/api/admin/open-exam-policy', {
      method: 'PUT',
      rawHeaders: { Authorization: `Bearer ${staffJwt}` },
      body: JSON.stringify({
        openExamModeEnabled: true,
        requireOpenExamAccessCode: false,
      }),
    });
    assert.equal(putAttempt.status, 403);
  }

  // Primary Admin cannot enable open mode with requireOpenExamAccessCode=true without configuring a 7-digit code
  const missingOpenCode = await apiFetch('/api/admin/open-exam-policy', {
    method: 'PUT',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      openExamModeEnabled: true,
      requireOpenExamAccessCode: true,
    }),
  });
  assert.equal(missingOpenCode.status, 400);

  // Invalid format code rejected
  const invalidFormatCode = await apiFetch('/api/admin/open-exam-policy', {
    method: 'PUT',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      openExamModeEnabled: true,
      requireOpenExamAccessCode: true,
      openExamAccessCode: '123',
    }),
  });
  assert.equal(invalidFormatCode.status, 400);

  // Primary Admin enables Open Exam Mode explicitly with dedicated 7-digit code & token allowlist
  const enableOpenMode = await apiFetch('/api/admin/open-exam-policy', {
    method: 'PUT',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      openExamModeEnabled: true,
      requireOpenExamAccessCode: true,
      openExamAccessCode: '8844221',
      allowedRoomTokens: ['UJIANAKTIF'],
    }),
  });
  assert.equal(enableOpenMode.status, 200);
  assert.equal(enableOpenMode.body.policy.openExamModeEnabled, true);
  assert.equal(enableOpenMode.body.policy.hasOpenExamAccessCode, true);
  assert.deepEqual(enableOpenMode.body.policy.allowedRoomTokens, ['UJIANAKTIF']);
  assert.equal(enableOpenMode.rawText.includes('8844221'), false);

  const policyDiskPath = path.join(tempDataDir, '.soalpintar-open-exam-policy.json');
  const policyDiskRaw = fs.readFileSync(policyDiskPath, 'utf8');
  assert.equal(policyDiskRaw.includes('8844221'), false);
  const policyDiskJson = JSON.parse(policyDiskRaw);
  assert.match(policyDiskJson.openExamAccessCodeHash, /^[a-f0-9]{32}:[a-f0-9]{128}$/);

  // Arbitrary 7-digit code rejected even when Open Exam Mode is ON
  const wrongOpenCode = await apiFetch('/api/portal/participants/verify-access', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Peserta Tamu',
      nisn: '0098887771',
      accessCode: '1234567',
      deviceId: 'dev-open-01',
    }),
  });
  assert.equal(wrongOpenCode.status, 403);
  assert.equal(wrongOpenCode.body.studentSessionToken, undefined);

  // Room not in allowedRoomTokens rejected even with valid open-mode code
  const disallowedRoom = await apiFetch('/api/portal/participants/verify-access', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANLAIN',
      name: 'Peserta Tamu',
      nisn: '0098887771',
      accessCode: '8844221',
      deviceId: 'dev-open-01',
    }),
  });
  assert.equal(disallowedRoom.status, 403);
  assert.equal(disallowedRoom.body.studentSessionToken, undefined);

  // Valid open-mode code + allowlisted room issues openMode studentSessionToken
  const validOpenVerify = await apiFetch('/api/portal/participants/verify-access', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Peserta Tamu',
      nisn: '0098887771',
      accessCode: '8844221',
      deviceId: 'dev-open-01',
    }),
  });
  assert.equal(validOpenVerify.status, 200);
  assert.equal(validOpenVerify.body.verified, true);
  assert.equal(validOpenVerify.body.openExamMode, true);
  const openSessionToken = validOpenVerify.body.studentSessionToken as string;
  assert.ok(openSessionToken.length > 20);

  const validOpenLogin = await apiFetch('/api/student-login', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': openSessionToken },
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Peserta Tamu',
      nisn: '0098887771',
      kelas: '9C',
      accessCode: '8844221',
      deviceId: 'dev-open-01',
    }),
  });
  assert.equal(validOpenLogin.status, 200);
  assert.equal(validOpenLogin.body.openExamMode, true);
  const activeOpenSessionToken = validOpenLogin.body.studentSessionToken as string;

  const activeOpenSync = await apiFetch('/api/rooms/UJIANAKTIF/student-sync', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': activeOpenSessionToken },
    body: JSON.stringify({
      studentId: 'stu-open-1',
      name: 'Peserta Tamu',
      nisn: '0098887771',
      kelas: '9C',
      status: 'mengerjakan',
      deviceId: 'dev-open-01',
    }),
  });
  assert.equal(activeOpenSync.status, 200);

  // Primary Admin turns Open Exam Mode OFF -> stale open-mode tokens and new unregistered logins are immediately blocked
  const disableOpenMode = await apiFetch('/api/admin/open-exam-policy', {
    method: 'PUT',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({ openExamModeEnabled: false }),
  });
  assert.equal(disableOpenMode.status, 200);
  assert.equal(disableOpenMode.body.policy.openExamModeEnabled, false);

  const staleLoginAfterDisable = await apiFetch('/api/student-login', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': activeOpenSessionToken },
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Peserta Tamu',
      nisn: '0098887771',
      kelas: '9C',
      accessCode: '8844221',
      deviceId: 'dev-open-01',
    }),
  });
  assert.equal(staleLoginAfterDisable.status, 403);
  assert.equal(staleLoginAfterDisable.body.studentSessionToken, undefined);

  const staleSyncAfterDisable = await apiFetch('/api/rooms/UJIANAKTIF/student-sync', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': activeOpenSessionToken },
    body: JSON.stringify({
      studentId: 'stu-open-1',
      name: 'Peserta Tamu',
      nisn: '0098887771',
      kelas: '9C',
      status: 'mengerjakan',
      deviceId: 'dev-open-01',
    }),
  });
  assert.equal(staleSyncAfterDisable.status, 403);
});

test('16. NISN tidak terdaftar ditolak pada verify-access dan student-login saat daftar peserta terisi dan Mode Terbuka nonaktif', async () => {
  await seedStandardPortalFixtures();

  const verifyUnregistered = await apiFetch('/api/portal/participants/verify-access', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Siswa Luar Daftar',
      nisn: '0099999999',
      accessCode: '1234567',
      deviceId: 'dev-unreg-01',
    }),
  });
  assert.equal(verifyUnregistered.status, 403);
  assert.equal(verifyUnregistered.body.verified, false);
  assert.equal(verifyUnregistered.body.studentSessionToken, undefined);

  const loginUnregistered = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Siswa Luar Daftar',
      nisn: '0099999999',
      kelas: '9A',
      accessCode: '1234567',
      deviceId: 'dev-unreg-01',
    }),
  });
  assert.equal(loginUnregistered.status, 403);
  assert.equal(loginUnregistered.body.studentSessionToken, undefined);
});

test('17. Audit Ketiga (A & B): Pengunjung publik & peserta belum terverifikasi tidak memperoleh googleFormUrl/driveFolderUrl', async () => {
  const { primaryAdminJwt } = await seedStandardPortalFixtures();

  const secretFormUrl = 'https://docs.google.com/forms/d/e/RAHASIA_FORM_12345/viewform';
  const secretDriveUrl = 'https://drive.google.com/drive/folders/RAHASIA_DRIVE_67890';

  const createSecretRoom = await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      token: 'UJIANRAHASIA',
      title: 'PAS Rahasia',
      subject: 'Informatika',
      grade: 'IX',
      isActive: true,
      googleFormUrl: secretFormUrl,
      driveFolderUrl: secretDriveUrl,
      expiryDateTime: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    }),
  });
  assert.equal(createSecretRoom.status, 200);

  // A. Pengunjung tanpa login tidak boleh memperoleh tautan Google Form / Drive dari API publik
  const publicSingleRoom = await apiFetch('/api/rooms/UJIANRAHASIA');
  assert.equal(publicSingleRoom.status, 200);
  assert.equal(publicSingleRoom.body.room.token, 'UJIANRAHASIA');
  assert.equal(publicSingleRoom.body.room.title, 'PAS Rahasia');
  assert.equal(publicSingleRoom.body.room.googleFormUrl, undefined);
  assert.equal(publicSingleRoom.body.room.driveFolderUrl, undefined);
  assert.equal(publicSingleRoom.rawText.includes('RAHASIA_FORM_12345'), false);
  assert.equal(publicSingleRoom.rawText.includes('RAHASIA_DRIVE_67890'), false);

  const publicRoomsList = await apiFetch('/api/portal/rooms');
  assert.equal(publicRoomsList.status, 200);
  assert.equal(publicRoomsList.rawText.includes('RAHASIA_FORM_12345'), false);
  assert.equal(publicRoomsList.rawText.includes('RAHASIA_DRIVE_67890'), false);

  // B. Peserta yang belum terverifikasi / header sesi palsu tidak boleh memperoleh tautan ujian
  const forgedSessionRoom = await apiFetch('/api/rooms/UJIANRAHASIA', {
    rawHeaders: { 'X-Student-Session': 'forged.jwt.token' },
  });
  assert.equal(forgedSessionRoom.status, 200);
  assert.equal(forgedSessionRoom.body.room.googleFormUrl, undefined);
  assert.equal(forgedSessionRoom.rawText.includes('RAHASIA_FORM_12345'), false);

  const failedLogin = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANRAHASIA',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      accessCode: '0000000',
      deviceId: 'dev-secret-01',
    }),
  });
  assert.equal(failedLogin.status, 403);
  assert.equal(failedLogin.rawText.includes('RAHASIA_FORM_12345'), false);

  // Setelah verifikasi peserta berhasil -> Google Form & Drive URL diberikan secara aman
  const verifyOk = await apiFetch('/api/portal/participants/verify-access', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANRAHASIA',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      accessCode: '1234567',
      deviceId: 'dev-secret-01',
    }),
  });
  assert.equal(verifyOk.status, 200);

  const verifiedLogin = await apiFetch('/api/student-login', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': verifyOk.body.studentSessionToken },
    body: JSON.stringify({
      token: 'UJIANRAHASIA',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      kelas: '9A',
      accessCode: '1234567',
      deviceId: 'dev-secret-01',
    }),
  });
  assert.equal(verifiedLogin.status, 200);
  assert.equal(verifiedLogin.body.room.googleFormUrl, secretFormUrl);
  assert.equal(verifiedLogin.body.room.driveFolderUrl, secretDriveUrl);

  const verifiedRoomGet = await apiFetch('/api/rooms/UJIANRAHASIA', {
    rawHeaders: { 'X-Student-Session': verifiedLogin.body.studentSessionToken },
  });
  assert.equal(verifiedRoomGet.status, 200);
  assert.equal(verifiedRoomGet.body.room.googleFormUrl, secretFormUrl);

  const teacherViewerGet = await apiFetch('/api/rooms/UJIANRAHASIA?viewer=teacher', {
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
  });
  assert.equal(teacherViewerGet.status, 200);
  assert.equal(teacherViewerGet.body.room.googleFormUrl, secretFormUrl);
});

test('18. Audit Ketiga (C, D, E): Mode Ujian Terbuka wajib kode 7 digit & daftar token, serta rotasi kebijakan mencabut sesi lama', async () => {
  const { primaryAdminJwt } = await seedStandardPortalFixtures();

  // C. Mode Ujian Terbuka tanpa kode akses (atau requireOpenExamAccessCode: false) wajib ditolak (400)
  const rejectNoCodeFlag = await apiFetch('/api/admin/open-exam-policy', {
    method: 'PUT',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      openExamModeEnabled: true,
      requireOpenExamAccessCode: false,
      allowedRoomTokens: ['UJIANAKTIF'],
    }),
  });
  assert.equal(rejectNoCodeFlag.status, 400);

  const rejectMissingCode = await apiFetch('/api/admin/open-exam-policy', {
    method: 'PUT',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      openExamModeEnabled: true,
      allowedRoomTokens: ['UJIANAKTIF'],
    }),
  });
  assert.equal(rejectMissingCode.status, 400);

  // D. Mode Ujian Terbuka dengan kode valid tetapi daftar token kosong wajib ditolak (400)
  const rejectEmptyTokens = await apiFetch('/api/admin/open-exam-policy', {
    method: 'PUT',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      openExamModeEnabled: true,
      requireOpenExamAccessCode: true,
      openExamAccessCode: '8844221',
      allowedRoomTokens: [],
    }),
  });
  assert.equal(rejectEmptyTokens.status, 400);

  // Kebijakan tetap nonaktif setelah semua penolakan di atas
  const policyAfterRejects = await apiFetch('/api/admin/open-exam-policy', {
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
  });
  assert.equal(policyAfterRejects.status, 200);
  assert.equal(policyAfterRejects.body.policy.openExamModeEnabled, false);

  // Aktifkan Mode Terbuka secara sah dengan kode 7 digit + allowlist token
  const enableOk = await apiFetch('/api/admin/open-exam-policy', {
    method: 'PUT',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      openExamModeEnabled: true,
      requireOpenExamAccessCode: true,
      openExamAccessCode: '8844221',
      allowedRoomTokens: ['UJIANAKTIF'],
    }),
  });
  assert.equal(enableOk.status, 200);

  const openLogin = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Tamu Terverifikasi',
      nisn: '0095551111',
      kelas: '9A',
      accessCode: '8844221',
      deviceId: 'dev-open-rot-1',
    }),
  });
  assert.equal(openLogin.status, 200);
  const staleOpenSession = openLogin.body.studentSessionToken as string;

  // Rotasi kode akses (meski Mode Terbuka tetap aktif) harus langsung mencabut sesi mode terbuka lama
  const rotateCode = await apiFetch('/api/admin/open-exam-policy', {
    method: 'PUT',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      openExamModeEnabled: true,
      openExamAccessCode: '5566778',
      allowedRoomTokens: ['UJIANAKTIF'],
    }),
  });
  assert.equal(rotateCode.status, 200);

  const staleSyncAfterRotation = await apiFetch('/api/rooms/UJIANAKTIF/student-sync', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': staleOpenSession },
    body: JSON.stringify({
      studentId: 'stu-rot-1',
      name: 'Tamu Terverifikasi',
      nisn: '0095551111',
      kelas: '9A',
      status: 'mengerjakan',
      deviceId: 'dev-open-rot-1',
    }),
  });
  assert.equal(staleSyncAfterRotation.status, 403);
});

test('19. Audit Ketiga (F): Kegagalan penyimpanan kebijakan mengembalikan HTTP 500 tanpa mutasi memori & konfigurasi bertahan setelah restart', async () => {
  const { primaryAdminJwt } = await seedStandardPortalFixtures();

  serverModule.setOpenExamPolicyPersistenceHookForTest(() => {
    throw new Error('EACCES: permission denied writing open-exam-policy');
  });

  try {
    const failedSave = await apiFetch('/api/admin/open-exam-policy', {
      method: 'PUT',
      rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
      body: JSON.stringify({
        openExamModeEnabled: true,
        requireOpenExamAccessCode: true,
        openExamAccessCode: '9191919',
        allowedRoomTokens: ['UJIANAKTIF'],
      }),
    });
    assert.equal(failedSave.status, 500);
    assert.equal(failedSave.body.success, false);
    assert.match(failedSave.body.message, /Gagal menyimpan kebijakan/i);

    // Pastikan kebijakan di memori TIDAK berubah diam-diam
    const checkPolicyAfterError = await apiFetch('/api/admin/open-exam-policy', {
      rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    });
    assert.equal(checkPolicyAfterError.status, 200);
    assert.equal(checkPolicyAfterError.body.policy.openExamModeEnabled, false);
    assert.equal(checkPolicyAfterError.body.policy.hasOpenExamAccessCode, false);
  } finally {
    serverModule.setOpenExamPolicyPersistenceHookForTest(null);
  }

  // Simpan kebijakan secara sah lalu simulasikan restart server dengan memuat ulang dari disk
  const validSave = await apiFetch('/api/admin/open-exam-policy', {
    method: 'PUT',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      openExamModeEnabled: true,
      requireOpenExamAccessCode: true,
      openExamAccessCode: '9191919',
      allowedRoomTokens: ['UJIANAKTIF'],
    }),
  });
  assert.equal(validSave.status, 200);

  const reloaded = serverModule.reloadOpenExamPolicyFromDiskForTest();
  assert.equal(reloaded.openExamModeEnabled, true);
  assert.deepEqual(reloaded.allowedRoomTokens, ['UJIANAKTIF']);

  const afterReloadGet = await apiFetch('/api/admin/open-exam-policy', {
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
  });
  assert.equal(afterReloadGet.status, 200);
  assert.equal(afterReloadGet.body.policy.openExamModeEnabled, true);
  assert.equal(afterReloadGet.body.policy.hasOpenExamAccessCode, true);

  const verifyAfterRestart = await apiFetch('/api/portal/participants/verify-access', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Peserta Restart Test',
      nisn: '0097776661',
      accessCode: '9191919',
      deviceId: 'dev-restart-01',
    }),
  });
  assert.equal(verifyAfterRestart.status, 200);
  assert.equal(verifyAfterRestart.body.verified, true);
});

test('20. Audit Ketiga (Prioritas 4): Rate limiting bersama antar-instance dan anti-bypass rotasi IP pada login peserta', async () => {
  await seedStandardPortalFixtures();

  // 1. Uji penyimpanan bersama multi-instance memakai SOALPINTAR_DATA_DIR yang sama
  const sharedBucket = `multi-instance-probe:${Date.now()}`;
  for (let i = 0; i < 3; i += 1) {
    const r = await consumeRateLimit(sharedBucket, 3, 60_000, { dataDir: tempDataDir });
    assert.equal(r.allowed, true);
    assert.equal(r.backend, 'shared_file');
  }
  // Instance kedua membaca state yang sama dan langsung membatasi percobaan ke-4
  const instance2Blocked = await consumeRateLimit(sharedBucket, 3, 60_000, {
    dataDir: tempDataDir,
  });
  assert.equal(instance2Blocked.allowed, false);
  assert.ok(instance2Blocked.retryAfterSec >= 1);

  // 2. Uji rotasi X-Forwarded-For IP terhadap NISN + Token yang sama tetap terkena limit (429)
  for (let i = 0; i < 10; i += 1) {
    const attempt = await apiFetch('/api/portal/participants/verify-access', {
      method: 'POST',
      rawHeaders: { 'X-Forwarded-For': `198.51.100.${10 + i}` },
      body: JSON.stringify({
        token: 'UJIANAKTIF',
        name: 'Dewi Lestari',
        nisn: '0091234501',
        accessCode: '9999999',
        deviceId: `dev-ip-rot-${i}`,
      }),
    });
    assert.equal(attempt.status, 403);
  }

  const rotatedIpLimited = await apiFetch('/api/portal/participants/verify-access', {
    method: 'POST',
    rawHeaders: { 'X-Forwarded-For': '203.0.113.99' },
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      accessCode: '1234567',
      deviceId: 'dev-ip-rot-99',
    }),
  });
  assert.equal(rotatedIpLimited.status, 429);
  assert.ok(Number(rotatedIpLimited.headers.get('retry-after')) >= 1);
});

test('21. Audit Ketiga (G): Seluruh empat portal (Peserta, Pengawas, Guru Mapel, Admin Sekolah/Utama) tetap berfungsi utuh', async () => {
  await seedStandardPortalFixtures();

  const [adminLogin, secAdminLogin, guruLogin, pengawasLogin, studentLogin] = await Promise.all([
    apiFetch('/api/teachers/login', {
      method: 'POST',
      body: JSON.stringify({ email: PRIMARY_ADMIN_EMAIL, password: ADMIN_PASS }),
    }),
    apiFetch('/api/teachers/login', {
      method: 'POST',
      body: JSON.stringify({ email: SEC_ADMIN_EMAIL, password: SEC_ADMIN_PASS }),
    }),
    apiFetch('/api/teachers/login', {
      method: 'POST',
      body: JSON.stringify({ email: GURU_EMAIL, password: GURU_PASS }),
    }),
    apiFetch('/api/teachers/login', {
      method: 'POST',
      body: JSON.stringify({ email: PENGAWAS_EMAIL, password: PENGAWAS_PASS }),
    }),
    apiFetch('/api/student-login', {
      method: 'POST',
      body: JSON.stringify({
        token: 'UJIANAKTIF',
        name: 'Dewi Lestari',
        nisn: '0091234501',
        kelas: '9A',
        accessCode: '1234567',
        deviceId: 'dev-portal-4',
      }),
    }),
  ]);

  assert.equal(adminLogin.status, 200);
  assert.equal(adminLogin.body.teacher.isPrimaryAdmin, true);
  assert.equal(secAdminLogin.status, 200);
  assert.equal(secAdminLogin.body.teacher.role, 'Admin Sekolah');
  assert.equal(secAdminLogin.body.teacher.isPrimaryAdmin, false);
  assert.equal(guruLogin.status, 200);
  assert.equal(guruLogin.body.teacher.role, 'Guru Mapel');
  assert.equal(pengawasLogin.status, 200);
  assert.equal(pengawasLogin.body.teacher.role, 'Pengawas');
  assert.equal(studentLogin.status, 200);
  assert.ok(studentLogin.body.studentSessionToken);
});

test('22. Enforsi portal login di server (portal: guru/pengawas/admin) menolak lintas portal dengan 403 tanpa menerbitkan token/cookie', async () => {
  await seedStandardPortalFixtures();

  const guruToAdmin = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({ email: GURU_EMAIL, password: GURU_PASS, portal: 'admin' }),
  });
  assert.equal(guruToAdmin.status, 403);
  assert.equal(guruToAdmin.body.code, 'portal_role_mismatch');
  assert.equal(guruToAdmin.body.sessionToken, undefined);
  assert.equal(guruToAdmin.headers.get('set-cookie'), null);

  const pengawasToGuru = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({ email: PENGAWAS_EMAIL, password: PENGAWAS_PASS, portal: 'guru' }),
  });
  assert.equal(pengawasToGuru.status, 403);
  assert.equal(pengawasToGuru.body.code, 'portal_role_mismatch');
  assert.equal(pengawasToGuru.body.sessionToken, undefined);

  const adminToPengawas = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({ email: SEC_ADMIN_EMAIL, password: SEC_ADMIN_PASS, portal: 'pengawas' }),
  });
  assert.equal(adminToPengawas.status, 403);
  assert.equal(adminToPengawas.body.code, 'portal_role_mismatch');

  const matchingGuru = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({ email: GURU_EMAIL, password: GURU_PASS, portal: 'guru' }),
  });
  assert.equal(matchingGuru.status, 200);
  assert.equal(matchingGuru.headers.get('cache-control'), 'no-store');
  assert.match(String(matchingGuru.headers.get('set-cookie') || ''), /teacher_session=/);
});

test('23. Sesi peserta HttpOnly cookie, /api/student-session/me, dan pencabutan jti saat /api/student-logout', async () => {
  await seedStandardPortalFixtures();

  const loginRes = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      kelas: '9A',
      accessCode: '1234567',
      deviceId: 'dev-cookie-01',
    }),
  });
  assert.equal(loginRes.status, 200);
  const setCookieHeader = String(loginRes.headers.get('set-cookie') || '');
  assert.match(setCookieHeader, /student_exam_session=/);
  assert.match(setCookieHeader, /HttpOnly/i);
  const studentCookiePair = setCookieHeader.split(';')[0];
  const studentToken = loginRes.body.studentSessionToken as string;

  // Verifikasi sesi via cookie HttpOnly (tanpa header X-Student-Session)
  const meViaCookie = await apiFetch('/api/student-session/me', {
    rawHeaders: { Cookie: studentCookiePair },
  });
  assert.equal(meViaCookie.status, 200);
  assert.equal(meViaCookie.headers.get('cache-control'), 'no-store');
  assert.equal(meViaCookie.body.verified, true);
  assert.equal(meViaCookie.body.student.nisn, '0091234501');

  // Logout mencabut jti sesi dan menghapus cookie
  const logoutRes = await apiFetch('/api/student-logout', {
    method: 'POST',
    rawHeaders: { Cookie: studentCookiePair },
  });
  assert.equal(logoutRes.status, 200);
  assert.equal(logoutRes.body.success, true);

  // Token lama langsung ditolak oleh /api/student-session/me dan /api/rooms/:token/student-sync
  const meAfterLogout = await apiFetch('/api/student-session/me', {
    rawHeaders: { 'X-Student-Session': studentToken },
  });
  assert.equal(meAfterLogout.status, 401);
  assert.equal(meAfterLogout.body.verified, false);

  const syncAfterLogout = await apiFetch('/api/rooms/UJIANAKTIF/student-sync', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': studentToken },
    body: JSON.stringify({
      studentId: 'stu-after-logout',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      kelas: '9A',
      status: 'mengerjakan',
      deviceId: 'dev-cookie-01',
    }),
  });
  assert.equal(syncAfterLogout.status, 401);
});

test('24. JWT guru dan token sesi siswa yang sudah kedaluwarsa ditolak dengan HTTP 401', async () => {
  const { guru } = await seedStandardPortalFixtures();
  const pastExp = Math.floor(Date.now() / 1000) - 120;

  const expiredTeacherJwt = await new SignJWT({
    sub: guru.id,
    email: GURU_EMAIL,
    name: guru.name,
    role: 'Guru Mapel',
    tokenVersion: 1,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setJti(crypto.randomUUID())
    .setIssuedAt(pastExp - 300)
    .setExpirationTime(pastExp)
    .sign(getTeacherJwtSecret());

  const teacherMeExpired = await apiFetch('/api/teachers/me', {
    rawHeaders: { Authorization: `Bearer ${expiredTeacherJwt}` },
  });
  assert.equal(teacherMeExpired.status, 401);

  const expiredStudentJwt = await new SignJWT({
    token: 'UJIANAKTIF',
    nisn: '0091234501',
    studentName: 'Dewi Lestari',
    deviceId: 'dev-exp-01',
    openExamMode: false,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(STUDENT_SESSION_ISSUER)
    .setAudience(STUDENT_SESSION_AUDIENCE)
    .setJti(crypto.randomUUID())
    .setIssuedAt(pastExp - 300)
    .setExpirationTime(pastExp)
    .sign(getStudentSessionSecret());

  const studentMeExpired = await apiFetch('/api/student-session/me', {
    rawHeaders: { 'X-Student-Session': expiredStudentJwt },
  });
  assert.equal(studentMeExpired.status, 401);
});

test('25. Isolasi kepemilikan peserta (anti-IDOR studentId/exam-results) & sanitasi /api/rooms/:token/check-device', async () => {
  const { primaryAdminJwt } = await seedStandardPortalFixtures();

  const secondParticipant = await apiFetch('/api/participants', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      name: 'Bagus Pratama',
      nisn: '0091234509',
      kelas: '9A',
      ruang: 'R01',
      status: 'Aktif',
      accessCode: '7654321',
    }),
  });
  assert.equal(secondParticipant.status, 200);

  const dewiLogin = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      kelas: '9A',
      accessCode: '1234567',
      deviceId: 'dev-dewi-01',
    }),
  });
  assert.equal(dewiLogin.status, 200);
  const dewiToken = dewiLogin.body.studentSessionToken as string;

  const bagusLogin = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Bagus Pratama',
      nisn: '0091234509',
      kelas: '9A',
      accessCode: '7654321',
      deviceId: 'dev-bagus-01',
    }),
  });
  assert.equal(bagusLogin.status, 200);
  const bagusToken = bagusLogin.body.studentSessionToken as string;

  // Dewi memulai sinkronisasi pada studentId miliknya
  const dewiSync = await apiFetch('/api/rooms/UJIANAKTIF/student-sync', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': dewiToken },
    body: JSON.stringify({
      studentId: 'sid-dewi',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      kelas: '9A',
      status: 'mengerjakan',
      deviceId: 'dev-dewi-01',
    }),
  });
  assert.equal(dewiSync.status, 200);

  // Bagus mencoba menimpa state milik Dewi ('sid-dewi') atau mengirim nilai atas nama Dewi -> ditolak (403)
  const bagusHijackSync = await apiFetch('/api/rooms/UJIANAKTIF/student-sync', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': bagusToken },
    body: JSON.stringify({
      studentId: 'sid-dewi',
      name: 'Bagus Pratama',
      nisn: '0091234509',
      kelas: '9A',
      status: 'selesai',
      deviceId: 'dev-bagus-01',
    }),
  });
  assert.equal(bagusHijackSync.status, 403);

  const bagusSpoofResult = await apiFetch('/api/exam-results', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': bagusToken },
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      studentName: 'Dewi Lestari',
      nisn: '0091234501',
      kelas: '9A',
      score: 100,
      maxScore: 100,
    }),
  });
  assert.equal(bagusSpoofResult.status, 403);

  // Dewi selesai ujian secara sah (student-sync status selesai + exam-results); check-device publik tidak membocorkan googleFormUrl, nisn, atau studentName
  const dewiFinishSync = await apiFetch('/api/rooms/UJIANAKTIF/student-sync', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': dewiToken },
    body: JSON.stringify({
      studentId: 'sid-dewi',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      kelas: '9A',
      status: 'selesai',
      deviceId: 'dev-dewi-01',
    }),
  });
  assert.equal(dewiFinishSync.status, 200);

  const dewiSpoofCbtSubmit = await apiFetch('/api/exam-results', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': dewiToken },
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      studentName: 'Dewi Lestari',
      nisn: '0091234501',
      kelas: '9A',
      score: 90,
      maxScore: 100,
      deviceId: 'dev-dewi-01',
    }),
  });
  assert.equal(dewiSpoofCbtSubmit.status, 403);

  // Untuk ruang bertipe Google Form tanpa kunci soal, pengiriman tanda selesai bertanda isGoogleFormSubmission: true tetap diterima (200)
  const formRoomRes = await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      token: 'UJIANFORM',
      title: 'Kuis Google Form',
      subject: 'IPA',
      grade: 'IX',
      isActive: true,
      googleFormUrl: 'https://docs.google.com/forms/d/e/test-form-25/viewform',
      expiryDateTime: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    }),
  });
  assert.equal(formRoomRes.status, 200);
  const dewiFormLogin = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANFORM',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      kelas: '9A',
      accessCode: '1234567',
      deviceId: 'dev-dewi-form-01',
    }),
  });
  assert.equal(dewiFormLogin.status, 200);
  const dewiFormSubmit = await apiFetch('/api/exam-results', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': dewiFormLogin.body.studentSessionToken },
    body: JSON.stringify({
      token: 'UJIANFORM',
      studentName: 'Dewi Lestari',
      nisn: '0091234501',
      kelas: '9A',
      score: 0,
      maxScore: 100,
      isGoogleFormSubmission: true,
      deviceId: 'dev-dewi-form-01',
    }),
  });
  assert.equal(dewiFormSubmit.status, 200);

  const publicCheckDevice = await apiFetch(
    '/api/rooms/UJIANAKTIF/check-device?deviceId=dev-dewi-01'
  );
  assert.equal(publicCheckDevice.status, 200);
  assert.equal(publicCheckDevice.body.locked, true);
  assert.equal(publicCheckDevice.body.lockInfo.googleFormUrl, undefined);
  assert.equal(publicCheckDevice.body.lockInfo.nisn, undefined);
  assert.equal(publicCheckDevice.body.lockInfo.studentName, undefined);
});

test('26. Model 3-status verifikasi sesi (TERVALIDASI / TIDAK VALID / SERVER TIDAK TERSEDIA) menahan portal saat server gagal/offline', () => {
  const initTeacher = getInitialSessionVerification({
    role: 'teacher',
    email: GURU_EMAIL,
    name: 'Guru',
  });
  assert.equal(initTeacher.status, 'TIDAK VALID');
  assert.equal(initTeacher.isVerifying, true);
  assert.equal(canRenderAuthenticatedPortal(true, initTeacher.status, initTeacher.isVerifying), false);

  const networkTeacher = evaluateTeacherVerificationResponse({ networkError: true });
  assert.equal(networkTeacher.status, 'SERVER TIDAK TERSEDIA');
  assert.equal(networkTeacher.shouldClearSession, false);
  assert.equal(canRenderAuthenticatedPortal(true, networkTeacher.status, false), false);

  const server503Teacher = evaluateTeacherVerificationResponse({ httpStatus: 503 });
  assert.equal(server503Teacher.status, 'SERVER TIDAK TERSEDIA');
  assert.equal(canRenderAuthenticatedPortal(true, server503Teacher.status, false), false);

  const invalidTeacher = evaluateTeacherVerificationResponse({ httpStatus: 401 });
  assert.equal(invalidTeacher.status, 'TIDAK VALID');
  assert.equal(invalidTeacher.shouldClearSession, true);

  const okTeacher = evaluateTeacherVerificationResponse({
    httpStatus: 200,
    success: true,
    hasTeacher: true,
  });
  assert.equal(okTeacher.status, 'TERVALIDASI');
  assert.equal(canRenderAuthenticatedPortal(true, okTeacher.status, false), true);

  const networkStudent = evaluateStudentVerificationResponse({ networkError: true });
  assert.equal(networkStudent.status, 'SERVER TIDAK TERSEDIA');
  assert.equal(canRenderAuthenticatedPortal(true, networkStudent.status, false), false);

  const revokedStudent = evaluateStudentVerificationResponse({ httpStatus: 403 });
  assert.equal(revokedStudent.status, 'TIDAK VALID');
  assert.equal(revokedStudent.shouldClearSession, true);

  const okStudent = evaluateStudentVerificationResponse({
    httpStatus: 200,
    success: true,
    verified: true,
  });
  assert.equal(okStudent.status, 'TERVALIDASI');
  assert.equal(canRenderAuthenticatedPortal(true, okStudent.status, false), true);
});

test('27. UI 4 portal CBT SPENPASA konsisten, menyediakan tombol kembali & bantuan login, dan App.tsx memblokir akses sebelum TERVALIDASI', () => {
  const loginViewSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/LoginView.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');

  assert.equal(loginViewSrc.includes('CBT SPENPASA'), true);
  assert.equal(loginViewSrc.includes('Guru Mapel'), true);
  assert.equal(loginViewSrc.includes('Pengawas Ujian'), true);
  assert.equal(loginViewSrc.includes('Admin Sekolah / Admin Utama'), true);
  assert.equal(loginViewSrc.includes('Siswa'), true);
  assert.equal(loginViewSrc.includes('Kembali ke Pilihan Portal'), true);
  assert.equal(loginViewSrc.includes('Bantuan Login'), true);
  assert.equal(loginViewSrc.includes('portal: roleTab'), true);

  assert.equal(appSrc.includes("sessionVerificationStatus === 'SERVER TIDAK TERSEDIA'"), true);
  assert.equal(appSrc.includes('canRenderAuthenticatedPortal('), true);
  assert.equal(appSrc.includes('/api/student-session/me'), true);
  assert.equal(appSrc.includes('/api/student-logout'), true);
});

test('28. Sinkronisasi sesi siswa: /api/student-login & /api/student-session/me menyamakan struktur student & participant serta App.tsx memprioritaskan data server', async () => {
  const { primaryAdminJwt } = await seedStandardPortalFixtures();

  const lookupDewi = await apiFetch('/api/participants/lookup?nisn=0091234501', {
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
  });
  assert.equal(lookupDewi.status, 200);
  const studentParticipant = lookupDewi.body.participant;
  assert.ok(studentParticipant?.id);

  const loginRes = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      kelas: '9A',
      accessCode: '1234567',
      deviceId: 'dev-sync-159',
    }),
  });
  assert.equal(loginRes.status, 200);
  assert.deepEqual(loginRes.body.student, loginRes.body.participant);
  assert.equal(loginRes.body.student.name, 'Dewi Lestari');
  assert.equal(loginRes.body.student.nisn, '0091234501');
  assert.equal(loginRes.body.student.kelas, '9A');
  assert.equal(loginRes.body.student.token, 'UJIANAKTIF');
  assert.equal(loginRes.body.student.deviceId, 'dev-sync-159');
  assert.equal(loginRes.body.student.verified, true);

  const studentToken = loginRes.body.studentSessionToken as string;
  const meInitial = await apiFetch('/api/student-session/me', {
    rawHeaders: { 'X-Student-Session': studentToken },
  });
  assert.equal(meInitial.status, 200);
  assert.deepEqual(meInitial.body.student, meInitial.body.participant);
  assert.equal(meInitial.body.participant.name, 'Dewi Lestari');
  assert.equal(meInitial.body.participant.token, 'UJIANAKTIF');

  // Admin memperbarui nama & kelas peserta; /api/student-session/me harus mengembalikan identitas terbaru yang identik di student & participant
  const patchRes = await apiFetch(`/api/participants/${encodeURIComponent(studentParticipant.id)}`, {
    method: 'PATCH',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      name: 'Dewi Lestari Updated',
      kelas: '9B',
    }),
  });
  assert.equal(patchRes.status, 200);

  const meAfterPatch = await apiFetch('/api/student-session/me', {
    rawHeaders: { 'X-Student-Session': studentToken },
  });
  assert.equal(meAfterPatch.status, 200);
  assert.deepEqual(meAfterPatch.body.student, meAfterPatch.body.participant);
  assert.equal(meAfterPatch.body.student.name, 'Dewi Lestari Updated');
  assert.equal(meAfterPatch.body.student.kelas, '9B');
  assert.equal(meAfterPatch.body.participant.name, 'Dewi Lestari Updated');
  assert.equal(meAfterPatch.body.participant.kelas, '9B');
  assert.equal(meAfterPatch.body.participant.token, 'UJIANAKTIF');

  // Pastikan App.tsx tidak lagi memakai localStorage sebagai sumber identitas utama siswa dan membaca participant || student
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.equal(appSrc.includes('data?.participant && typeof data.participant'), true);
  assert.equal(appSrc.includes('data?.student && typeof data.student'), true);
  assert.equal(
    appSrc.includes("session.role === 'student'\n          ? { role: 'student', loggedInAt: session.loggedInAt }"),
    true
  );
  assert.equal(appSrc.includes('String(data.participant.name || prev.name)'), false);
});

test('29. Perlindungan backup produksi: akses HTTP ke .soalpintar-backups/.soalpintar-*.json/.env diblokir (404), serta .gitignore & vite.config.ts mengecualikan backup', async () => {
  const blockedPaths = [
    '/.soalpintar-backups/pre-migration-bkp-2026-11-29T08-53-41-020Z-f7a155.json',
    '/.soalpintar-backups/',
    '/.soalpintar-participants.json',
    '/.env',
    '/.git/config',
    '/%2e%73%6f%61%6c%70%69%6e%74%61%72%2d%62%61%63%6b%75%70%73/secret.json',
  ];
  for (const p of blockedPaths) {
    const res = await fetch(`${baseUrl}${p}`);
    assert.equal(res.status, 404, `Path ${p} seharusnya mengembalikan 404`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }

  const gitignoreSrc = fs.readFileSync(path.resolve(process.cwd(), '.gitignore'), 'utf8');
  const viteConfigSrc = fs.readFileSync(path.resolve(process.cwd(), 'vite.config.ts'), 'utf8');
  assert.equal(gitignoreSrc.includes('.soalpintar-backups/'), true);
  assert.equal(gitignoreSrc.includes('.soalpintar-*.json'), true);
  assert.equal(viteConfigSrc.includes('.soalpintar-backups'), true);
});

test('30. Penguatan check-device lintas peserta & pembatasan hydrate-from-cloud Admin Sekolah non-utama', async () => {
  const { primaryAdminJwt, secondaryAdmin } = await seedStandardPortalFixtures();
  const secAdminJwt = await mintTeacherJwt({
    sub: secondaryAdmin.id,
    email: SEC_ADMIN_EMAIL,
    name: secondaryAdmin.name,
    role: 'Admin Sekolah',
  });

  const secondParticipant = await apiFetch('/api/participants', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      name: 'Raka Mahendra',
      nisn: '0091234599',
      kelas: '9C',
      ruang: 'R02',
      status: 'Aktif',
      accessCode: '2468135',
    }),
  });
  assert.equal(secondParticipant.status, 200);

  const dewiLogin = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      kelas: '9A',
      accessCode: '1234567',
      deviceId: 'dev-lock-owner',
    }),
  });
  assert.equal(dewiLogin.status, 200);
  const dewiToken = dewiLogin.body.studentSessionToken as string;

  const rakaLogin = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'UJIANAKTIF',
      name: 'Raka Mahendra',
      nisn: '0091234599',
      kelas: '9C',
      accessCode: '2468135',
      deviceId: 'dev-lock-other',
    }),
  });
  assert.equal(rakaLogin.status, 200);
  const rakaToken = rakaLogin.body.studentSessionToken as string;

  const finishRes = await apiFetch('/api/rooms/UJIANAKTIF/student-sync', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': dewiToken },
    body: JSON.stringify({
      studentId: 'sid-dewi-check',
      name: 'Dewi Lestari',
      nisn: '0091234501',
      kelas: '9A',
      status: 'selesai',
      deviceId: 'dev-lock-owner',
    }),
  });
  assert.equal(finishRes.status, 200);

  // Raka memakai sesi miliknya untuk mengecek NISN Dewi -> lock.studentName tidak boleh bocor
  const crossCheck = await apiFetch('/api/rooms/UJIANAKTIF/check-device?nisn=0091234501', {
    rawHeaders: { 'X-Student-Session': rakaToken },
  });
  assert.equal(crossCheck.status, 200);
  assert.equal(crossCheck.body.locked, true);
  assert.equal(crossCheck.body.lockInfo.studentName, undefined);

  // Dewi mengecek perangkatnya sendiri -> boleh melihat namanya sendiri
  const ownerCheck = await apiFetch('/api/rooms/UJIANAKTIF/check-device?nisn=0091234501', {
    rawHeaders: { 'X-Student-Session': dewiToken },
  });
  assert.equal(ownerCheck.status, 200);
  assert.equal(ownerCheck.body.locked, true);
  assert.equal(ownerCheck.body.lockInfo.studentName, 'Dewi Lestari');

  // Admin Sekolah non-utama tidak boleh menyisipkan akun Admin Sekolah baru lewat hydrate-from-cloud
  const hydrateAttempt = await apiFetch('/api/admin/storage/hydrate-from-cloud', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${secAdminJwt}` },
    body: JSON.stringify({
      teachers: [
        {
          id: 'teacher-injected-admin',
          name: 'Injected Admin',
          email: 'injected.admin@smpn1pabedilan.sch.id',
          role: 'Admin Sekolah',
          status: 'Aktif',
        },
        {
          id: 'teacher-valid-guru',
          name: 'Guru Tambahan',
          email: 'guru.tambahan@smpn1pabedilan.sch.id',
          role: 'Guru Mapel',
          status: 'Aktif',
        },
      ],
    }),
  });
  assert.equal(hydrateAttempt.status, 200);
  assert.equal(hydrateAttempt.body.stats.teachersAdded, 0);

  // Admin Sekolah non-utama tidak boleh menyisipkan akun Admin Sekolah baru lewat POST /api/teachers/sync (hanya Guru/Pengawas yang diizinkan)
  const syncAttempt = await apiFetch('/api/teachers/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${secAdminJwt}` },
    body: JSON.stringify({
      allowMetadataOnly: true,
      teachers: [
        {
          id: 'teacher-injected-admin-sync',
          name: 'Injected Admin Sync',
          email: 'injected.admin@smpn1pabedilan.sch.id',
          role: 'Admin Sekolah',
          status: 'Aktif',
        },
        {
          id: 'teacher-valid-guru-sync',
          name: 'Guru Tambahan Sync',
          email: 'guru.tambahan@smpn1pabedilan.sch.id',
          role: 'Guru Mapel',
          status: 'Aktif',
        },
      ],
    }),
  });
  assert.equal(syncAttempt.status, 200);

  const teachersAfterHydrate = await apiFetch('/api/teachers', {
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
  });
  assert.equal(teachersAfterHydrate.status, 200);
  const emailsAfter = (teachersAfterHydrate.body.teachers || []).map((t: any) => t.email);
  assert.equal(emailsAfter.includes('injected.admin@smpn1pabedilan.sch.id'), false);
  assert.equal(emailsAfter.includes('guru.tambahan@smpn1pabedilan.sch.id'), true);
});

test('31. Pengemasan ZIP distribusi mengecualikan .soalpintar-backups/, semua .soalpintar-*.json, .env, dan direktori tersembunyi tanpa menghapus backup asli', async () => {
  const npmignoreSrc = fs.readFileSync(path.resolve(process.cwd(), '.npmignore'), 'utf8');
  const gitignoreSrc = fs.readFileSync(path.resolve(process.cwd(), '.gitignore'), 'utf8');
  assert.equal(npmignoreSrc.includes('.soalpintar-backups/'), true);
  assert.equal(npmignoreSrc.includes('.soalpintar-*.json'), true);
  assert.equal(npmignoreSrc.includes('.aistudio/'), true);
  assert.equal(gitignoreSrc.includes('dist-bundle/'), true);
  assert.equal(gitignoreSrc.includes('*.zip'), true);

  assert.equal(isForbiddenArchivePath('.soalpintar-backups/bkp.json'), true);
  assert.equal(isForbiddenArchivePath('.soalpintar-participants.json'), true);
  assert.equal(isForbiddenArchivePath('.soalpintar-teachers.json'), true);
  assert.equal(isForbiddenArchivePath('.env'), true);
  assert.equal(isForbiddenArchivePath('.env.production'), true);
  assert.equal(isForbiddenArchivePath('.aistudio/secret.json'), true);
  assert.equal(isForbiddenArchivePath('.env.example'), false);
  assert.equal(isForbiddenArchivePath('public/assets/aistudio/logo.png'), false);

  // Uji penyaringan pada workspace nyata saat ini
  const workspaceScan = collectDistEntries(process.cwd());
  assert.equal(
    workspaceScan.included.some((entry) =>
      entry.includes('.soalpintar') ||
      entry === '.aistudio' ||
      entry.startsWith('.aistudio/') ||
      entry === '.git' ||
      entry.startsWith('.git/') ||
      entry === '.env' ||
      (entry.startsWith('.env.') && entry !== '.env.example')
    ),
    false
  );
  if (fs.existsSync(path.join(process.cwd(), '.soalpintar-backups'))) {
    assert.equal(
      workspaceScan.excludedSensitive.some((entry) => entry.startsWith('.soalpintar-backups')),
      true
    );
  }
  assert.equal(
    workspaceScan.excludedSensitive.some((entry) => entry.startsWith('.soalpintar-')),
    true
  );

  // Simulasikan paket ZIP lengkap dengan file sensitif, dist/, public/, dan source code
  const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'spenpasa-zip-audit-'));
  try {
    const filesToCreate: Record<string, string> = {
      'package.json': '{"name":"cbt-spenpasa-test"}',
      'index.html': '<!doctype html><html></html>',
      'server.ts': 'export const ok = true;',
      '.env.example': 'JWT_SECRET=placeholder',
      '.gitignore': '.soalpintar-backups/\n.soalpintar-*.json\n',
      '.npmignore': '.soalpintar-backups/\n.soalpintar-*.json\n',
      'src/App.tsx': 'export default function App() { return null; }',
      'dist/index.html': '<!doctype html><html><body>ok</body></html>',
      'dist/server.js': 'console.log("built");',
      'public/favicon.ico': 'ico',
      'public/assets/aistudio/logo.png': 'png',
      '.soalpintar-backups/pre-migration-bkp-sample.json': '{"participants":[{"nisn":"009"}]}',
      '.soalpintar-participants.json': '[{"nisn":"009"}]',
      '.soalpintar-teachers.json': '[{"email":"admin@test"}]',
      '.soalpintar-gas-settings.json': '{"secretToken":"tok"}',
      '.env': 'JWT_SECRET=real-secret',
      '.env.local': 'GEMINI_API_KEY=real-key',
      '.aistudio/state.json': '{}',
      '.git/config': '[core]',
    };
    for (const [rel, content] of Object.entries(filesToCreate)) {
      const abs = path.join(sandboxRoot, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, 'utf8');
    }

    const zipResult = buildDistZip({
      rootDir: sandboxRoot,
      outputZip: path.join('dist-bundle', 'test-dist.zip'),
    });

    const verified = verifyArchiveContents(zipResult.outputZip);
    assert.equal(verified.includes('dist/index.html'), true);
    assert.equal(verified.includes('dist/server.js'), true);
    assert.equal(verified.includes('public/favicon.ico'), true);
    assert.equal(verified.includes('public/assets/aistudio/logo.png'), true);
    assert.equal(verified.includes('src/App.tsx'), true);
    assert.equal(verified.includes('server.ts'), true);
    assert.equal(verified.includes('.env.example'), true);

    for (const entry of verified) {
      assert.equal(entry.includes('.soalpintar-backups'), false, `ZIP tidak boleh memuat ${entry}`);
      assert.equal(entry.includes('.soalpintar-'), false, `ZIP tidak boleh memuat ${entry}`);
      assert.equal(entry === '.env' || entry.startsWith('.env.'), entry === '.env.example');
      assert.equal(entry === '.aistudio' || entry.startsWith('.aistudio/'), false, `ZIP tidak boleh memuat ${entry}`);
      assert.equal(entry === '.git' || entry.startsWith('.git/'), false, `ZIP tidak boleh memuat ${entry}`);
    }

    // Backup asli di sandbox tetap utuh dan tidak terhapus oleh proses pengemasan
    assert.equal(
      fs.existsSync(path.join(sandboxRoot, '.soalpintar-backups/pre-migration-bkp-sample.json')),
      true
    );
  } finally {
    fs.rmSync(sandboxRoot, { recursive: true, force: true });
  }
});

test('32. POST /api/teachers/google-login menerbitkan HttpOnly cookie untuk Admin Sekolah allowlist-only & mencegah portal mismatch', async () => {
  const { primaryAdminJwt } = await seedStandardPortalFixtures();
  const allowOnlyAdminEmail = 'yanaperiyana.admin@guru.smp.belajar.id';
  const allowOnlyAdminUid = 'uid_allow_only_sec_admin';

  // Tambahkan Admin Sekolah sekunder HANYA pada allowlist (tanpa entri di registeredTeachers), dan aktifkan allowlistEnabled
  const syncAllowRes = await apiFetch('/api/auth/allowlist-sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      allowlistEnabled: true,
      accounts: [
        {
          email: allowOnlyAdminEmail,
          displayName: 'Yana Periyana',
          role: 'Admin Sekolah',
          isActive: true,
        },
        {
          email: GURU_EMAIL,
          displayName: 'Budi Santoso, S.Pd.',
          role: 'Guru Mapel',
          isActive: true,
        },
      ],
    }),
  });
  assert.equal(syncAllowRes.status, 200);

  serverModule.setStorageVerificationTestHooks({
    verifyFirebaseToken: async (token: string) => {
      if (token === 'fb-token-allow-admin') {
        return {
          ok: true,
          uid: allowOnlyAdminUid,
          email: allowOnlyAdminEmail,
          emailVerified: true,
          name: 'Yana Periyana',
        };
      }
      if (token === 'fb-token-guru') {
        return {
          ok: true,
          uid: 'uid_guru_mapel',
          email: GURU_EMAIL,
          emailVerified: true,
          name: 'Budi Santoso, S.Pd.',
        };
      }
      return { ok: false, status: 401, message: 'Token tidak dikenal' };
    },
  });

  try {
    // 1. Guru Mapel mencoba login Google di portal admin -> wajib ditolak 403 tanpa cookie
    const mismatchRes = await apiFetch('/api/teachers/google-login', {
      method: 'POST',
      rawHeaders: { Authorization: 'Bearer fb-token-guru' },
      body: JSON.stringify({ portal: 'admin' }),
    });
    assert.equal(mismatchRes.status, 403);
    assert.equal(mismatchRes.body.code, 'portal_role_mismatch');
    assert.equal(mismatchRes.headers.get('set-cookie'), null);

    // 2. Admin Sekolah allowlist-only login Google via portal admin -> wajib sukses & dapat HttpOnly cookie + sessionToken
    const googleLoginRes = await apiFetch('/api/teachers/google-login', {
      method: 'POST',
      rawHeaders: { Authorization: 'Bearer fb-token-allow-admin' },
      body: JSON.stringify({ portal: 'admin' }),
    });
    assert.equal(googleLoginRes.status, 200);
    assert.equal(googleLoginRes.body.success, true);
    assert.equal(typeof googleLoginRes.body.sessionToken, 'string');
    assert.ok(googleLoginRes.body.sessionToken.length > 20);
    assert.equal(googleLoginRes.body.teacher.email, allowOnlyAdminEmail);
    assert.equal(googleLoginRes.body.teacher.role, 'Admin Sekolah');
    assert.equal(googleLoginRes.body.teacher.isPrimaryAdmin, false);

    const setCookieHeader = googleLoginRes.headers.get('set-cookie') || '';
    assert.ok(setCookieHeader.includes('teacher_session='));
    assert.ok(/httponly/i.test(setCookieHeader));
    const cookiePair = setCookieHeader.split(';')[0];

    // 3. Verifikasi GET /api/teachers/me hanya dengan cookie HttpOnly (bahkan tanpa Firebase Bearer token) tidak boleh mental 401
    const meWithCookie = await apiFetch('/api/teachers/me', {
      method: 'GET',
      rawHeaders: { Cookie: cookiePair },
    });
    assert.equal(meWithCookie.status, 200);
    assert.equal(meWithCookie.body.success, true);
    assert.equal(meWithCookie.body.teacher.email, allowOnlyAdminEmail);
    assert.equal(meWithCookie.body.teacher.role, 'Admin Sekolah');
    assert.equal(meWithCookie.body.teacher.isPrimaryAdmin, false);

    // 4. Verifikasi /api/teachers dan /api/auth/session juga dapat diakses dengan sessionToken/cookie tersebut
    const sessionRes = await apiFetch('/api/auth/session', {
      method: 'GET',
      rawHeaders: { Authorization: `Bearer ${googleLoginRes.body.sessionToken}` },
    });
    assert.equal(sessionRes.status, 200);
    assert.equal(sessionRes.body.session.canonicalRole, 'Admin Sekolah');
    assert.equal(sessionRes.body.session.isPrimaryAdmin, false);

    const listTeachersRes = await apiFetch('/api/teachers', {
      method: 'GET',
      rawHeaders: { Cookie: cookiePair },
    });
    assert.equal(listTeachersRes.status, 200);

    // 5. Jika Admin Utama menonaktifkan akun allowlist tersebut, cookie langsung ditolak (403)
    const deactivateRes = await apiFetch('/api/auth/allowlist-sync', {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
      body: JSON.stringify({
        allowlistEnabled: true,
        accounts: [
          {
            email: allowOnlyAdminEmail,
            displayName: 'Yana Periyana',
            role: 'Admin Sekolah',
            isActive: false,
          },
        ],
      }),
    });
    assert.equal(deactivateRes.status, 200);

    const meAfterDeactivate = await apiFetch('/api/teachers/me', {
      method: 'GET',
      rawHeaders: { Cookie: cookiePair },
    });
    assert.equal(meAfterDeactivate.status, 403);
  } finally {
    serverModule.setStorageVerificationTestHooks(undefined);
  }
});

test('33. Login sandi Admin Sekolah & apiClient tidak pernah mengirim token Firebase anonim untuk /api/*', async () => {
  await seedStandardPortalFixtures();

  const adminLoginRes = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({
      email: PRIMARY_ADMIN_EMAIL,
      password: ADMIN_PASS,
      portal: 'admin',
    }),
  });
  assert.equal(adminLoginRes.status, 200);
  assert.equal(adminLoginRes.body.success, true);
  assert.equal(adminLoginRes.body.teacher.isPrimaryAdmin, true);
  assert.equal(typeof adminLoginRes.body.sessionToken, 'string');

  const meWithSessionToken = await apiFetch('/api/teachers/me', {
    method: 'GET',
    rawHeaders: { Authorization: `Bearer ${adminLoginRes.body.sessionToken}` },
  });
  assert.equal(meWithSessionToken.status, 200);
  assert.equal(meWithSessionToken.body.teacher.email, PRIMARY_ADMIN_EMAIL);
  assert.equal(meWithSessionToken.body.teacher.isPrimaryAdmin, true);

  // Pastikan apiClient memprioritaskan inMemoryTeacherSessionToken & memblokir token Firebase anonim/unverified
  const apiClientSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/utils/apiClient.ts'), 'utf8');
  assert.ok(apiClientSrc.includes('!auth.currentUser.isAnonymous'));
  assert.ok(apiClientSrc.includes('auth.currentUser.emailVerified'));
  const memTokenIdx = apiClientSrc.indexOf('if (inMemoryTeacherSessionToken)');
  const fbUserIdx = apiClientSrc.indexOf('auth.currentUser &&');
  assert.ok(memTokenIdx !== -1 && fbUserIdx !== -1 && memTokenIdx < fbUserIdx);
});
