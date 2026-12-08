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
import { safeExternalUrl } from '../src/utils/safeUrl.ts';

const PRIMARY_ADMIN_EMAIL = 'smpn1pabedilan.159@gmail.com';
const PRIMARY_ADMIN_UID = 'uid_primary_admin_sec_audit';
const ADMIN_SEKOLAH_EMAIL = 'admin.sekolah@smpn1pabedilan.sch.id';
const GURU_A_EMAIL = 'guru.ipa@smpn1pabedilan.sch.id';
const GURU_B_EMAIL = 'guru.ips@smpn1pabedilan.sch.id';
const PENGAWAS_EMAIL = 'pengawas.sec@smpn1pabedilan.sch.id';
const LEGACY_REMOVED_EMAIL = 'feri.yana111783@gmail.com';
const STRONG_PASS = 'KeamananAuditSpenpasa123!';

let tempDataDir = '';
let serverModule: typeof import('../server.ts');
let httpServer: http.Server;
let baseUrl = '';
const originalFetch = globalThis.fetch;

let primaryAdminId = '';
let primaryAdminJwt = '';
let adminSekolahId = '';
let adminSekolahJwt = '';
let guruAId = '';
let guruAJwt = '';
let guruBId = '';
let guruBJwt = '';
let pengawasId = '';
let pengawasJwt = '';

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

async function mintStudentJwt(params: {
  nisn: string;
  studentName: string;
  kelas: string;
  token: string;
  deviceId: string;
}) {
  return new SignJWT({
    purpose: 'student_exam_session',
    nisn: params.nisn,
    studentName: params.studentName,
    kelas: params.kelas,
    token: params.token,
    deviceId: params.deviceId,
    openExamMode: false,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(`stu_${params.nisn}`)
    .setIssuer(STUDENT_SESSION_ISSUER)
    .setAudience(STUDENT_SESSION_AUDIENCE)
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime('2h')
    .sign(getStudentSessionSecret());
}

before(async () => {
  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-sec-audit-'));
  process.env.SOALPINTAR_DATA_DIR = tempDataDir;
  process.env.NODE_ENV = 'test';
  serverModule = await import('../server.ts');
  httpServer = http.createServer(serverModule.app);
  await new Promise<void>((resolve) => {
    httpServer.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = httpServer.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to start test HTTP server');
  }
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const adminSeed = serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    adminUid: PRIMARY_ADMIN_UID,
    name: 'Admin Utama SPENPASA',
    password: STRONG_PASS,
    allowlistEnabled: false,
  });
  primaryAdminId = adminSeed.teacherId;
  primaryAdminJwt = await mintTeacherJwt({
    sub: primaryAdminId,
    email: PRIMARY_ADMIN_EMAIL,
    name: 'Admin Utama SPENPASA',
    role: 'Admin Sekolah',
  });

  const adminSekolahCreate = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      name: 'Admin Sekolah',
      email: ADMIN_SEKOLAH_EMAIL,
      password: STRONG_PASS,
      role: 'Admin Sekolah',
    }),
  });
  assert.equal(adminSekolahCreate.status, 201);
  adminSekolahId = adminSekolahCreate.body.teacher.id;
  adminSekolahJwt = await mintTeacherJwt({
    sub: adminSekolahId,
    email: ADMIN_SEKOLAH_EMAIL,
    name: 'Admin Sekolah',
    role: 'Admin Sekolah',
  });

  const guruACreate = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      name: 'Guru IPA',
      email: GURU_A_EMAIL,
      password: STRONG_PASS,
      subject: 'IPA',
      role: 'Guru Mapel',
    }),
  });
  assert.equal(guruACreate.status, 201);
  guruAId = guruACreate.body.teacher.id;
  guruAJwt = await mintTeacherJwt({
    sub: guruAId,
    email: GURU_A_EMAIL,
    name: 'Guru IPA',
    role: 'Guru Mapel',
  });

  const guruBCreate = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      name: 'Guru IPS',
      email: GURU_B_EMAIL,
      password: STRONG_PASS,
      subject: 'IPS',
      role: 'Guru Mapel',
    }),
  });
  assert.equal(guruBCreate.status, 201);
  guruBId = guruBCreate.body.teacher.id;
  guruBJwt = await mintTeacherJwt({
    sub: guruBId,
    email: GURU_B_EMAIL,
    name: 'Guru IPS',
    role: 'Guru Mapel',
  });

  const pengawasCreate = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      name: 'Pengawas Ruang',
      email: PENGAWAS_EMAIL,
      password: STRONG_PASS,
      role: 'Pengawas',
    }),
  });
  assert.equal(pengawasCreate.status, 201);
  pengawasId = pengawasCreate.body.teacher.id;
  pengawasJwt = await mintTeacherJwt({
    sub: pengawasId,
    email: PENGAWAS_EMAIL,
    name: 'Pengawas Ruang',
    role: 'Pengawas',
  });
});

after(async () => {
  globalThis.fetch = originalFetch;
  await new Promise<void>((resolve) => {
    httpServer.close(() => resolve());
  });
  if (tempDataDir && fs.existsSync(tempDataDir)) {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
});

beforeEach(() => {
  globalThis.fetch = originalFetch;
  serverModule.resetPortalStateForTest();
});

test('1 & 9. Unauthenticated users cannot access private endpoints or data', async () => {
  const endpoints: Array<{ method: string; path: string; body?: Record<string, unknown> }> = [
    { method: 'GET', path: '/api/teachers' },
    { method: 'GET', path: '/api/rooms' },
    { method: 'GET', path: '/api/exam-results' },
    { method: 'GET', path: '/api/admin/security-logs' },
    { method: 'GET', path: '/api/gas/settings' },
    { method: 'POST', path: '/api/questions/sync', body: { questions: [] } },
    { method: 'POST', path: '/api/admin/clear-data', body: { scope: 'live_sessions' } },
    { method: 'POST', path: '/api/results/grade-and-save', body: { examId: 'UJIAN1', answers: {} } },
  ];

  for (const ep of endpoints) {
    const res = await apiFetch(ep.path, {
      method: ep.method,
      ...(ep.body ? { body: JSON.stringify(ep.body) } : {}),
    });
    assert.equal(res.status, 401, `Expected 401 for unauthenticated ${ep.method} ${ep.path}`);
  }
});

test('2 & 8. Student isolation (no cross-student access) and no UID/role spoofing', async () => {
  await apiFetch('/api/participants/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      participants: [
        { id: 's-1', name: 'Siswa Satu', nisn: '0091112221', kelas: '9A', status: 'Aktif', accessCode: '1111111' },
        { id: 's-2', name: 'Siswa Dua', nisn: '0091112222', kelas: '9A', status: 'Aktif', accessCode: '2222222' },
      ],
    }),
  });

  await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruAJwt}` },
    body: JSON.stringify({
      token: 'SECEXAM1',
      title: 'Ujian Keamanan IPA',
      subject: 'IPA',
      grade: '9',
      totalQuestions: 1,
      durationMinutes: 60,
      maxViolations: 3,
      waitingRoomEnabled: false,
      isExamStarted: true,
    }),
  });

  await apiFetch('/api/questions/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruAJwt}` },
    body: JSON.stringify({
      questions: [
        {
          questionId: 'q_sec_1',
          examId: 'SECEXAM1',
          subject: 'IPA',
          grade: '9',
          number: 1,
          type: 'pilihan_ganda',
          correctAnswer: 'A',
          points: 100,
        },
      ],
    }),
  });

  const s1Jwt = await mintStudentJwt({
    nisn: '0091112221',
    studentName: 'Siswa Satu',
    kelas: '9A',
    token: 'SECEXAM1',
    deviceId: 'dev-s1',
  });

  // Siswa Satu mencoba sync dengan NISN Siswa Dua -> ditolak 403
  const crossSync = await apiFetch('/api/rooms/SECEXAM1/student-sync', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': s1Jwt },
    body: JSON.stringify({
      studentId: 's-2',
      name: 'Siswa Dua',
      nisn: '0091112222',
      kelas: '9A',
      deviceId: 'dev-s2',
      status: 'mengerjakan',
    }),
  });
  assert.equal(crossSync.status, 403);

  // Siswa Satu mencoba submit grade-and-save mengatasnamakan Siswa Dua + role spoof di body -> tetap dinilai atas nama Siswa Satu (tidak memalsukan UID/role)
  const spoofSubmit = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': s1Jwt },
    body: JSON.stringify({
      examId: 'SECEXAM1',
      uid: 'uid_siswa_dua_spoof',
      role: 'Primary Admin',
      isPrimaryAdmin: true,
      studentName: 'Siswa Dua',
      studentCode: '0091112222',
      answers: { q_sec_1: 'A' },
      questionIds: ['q_sec_1'],
      idempotencyKey: 'idem-s1-sec',
    }),
  });
  assert.equal(spoofSubmit.status, 200);
  assert.equal(spoofSubmit.body.result.studentName, 'Siswa Satu');
  assert.equal(spoofSubmit.body.result.studentCode, '0091112221');

  // Forged JWT dengan role palsu harus ditolak 401
  const forgedJwt = await new SignJWT({
    sub: 'fake-id',
    email: PRIMARY_ADMIN_EMAIL,
    role: 'Admin Sekolah',
    tokenVersion: 1,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode('wrong-secret-key-0123456789abcdef0123456789'));

  const forgedRes = await apiFetch('/api/admin/security-logs', {
    method: 'GET',
    rawHeaders: { Authorization: `Bearer ${forgedJwt}` },
  });
  assert.equal(forgedRes.status, 401);
});

test('3, 4 & 5. Role boundaries: Guru cannot touch Owner or other teacher rooms; Pengawas cannot edit grades; Admin Sekolah cannot hijack Owner', async () => {
  // Guru tidak boleh akses endpoint eksklusif Primary Admin
  for (const pathItem of [
    '/api/admin/security-logs',
    '/api/admin/clear-data',
    '/api/auth/allowlist-sync',
    '/api/admin/open-exam-policy',
  ]) {
    const res = await apiFetch(pathItem, {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${guruAJwt}` },
      body: JSON.stringify({}),
    });
    assert.ok(res.status === 403 || res.status === 404, `Expected 403/404 for Guru on ${pathItem}, got ${res.status}`);
  }

  // Admin Sekolah tidak boleh mengambil alih / menghapus / menurunkan Primary Admin atau membuat Admin Sekolah baru
  const adminPromoteSelf = await apiFetch(`/api/teachers/${primaryAdminId}`, {
    method: 'PATCH',
    rawHeaders: { Authorization: `Bearer ${adminSekolahJwt}` },
    body: JSON.stringify({ role: 'Guru Mapel', isActive: false }),
  });
  assert.equal(adminPromoteSelf.status, 403);

  const adminCreateAdmin = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminSekolahJwt}` },
    body: JSON.stringify({
      name: 'Rogue Admin',
      email: 'rogue.admin@smpn1pabedilan.sch.id',
      password: STRONG_PASS,
      role: 'Admin Sekolah',
    }),
  });
  assert.equal(adminCreateAdmin.status, 403);

  const adminOpenPolicy = await apiFetch('/api/admin/open-exam-policy', {
    method: 'PUT',
    rawHeaders: { Authorization: `Bearer ${adminSekolahJwt}` },
    body: JSON.stringify({ openExamModeEnabled: true, openExamAccessCode: '1234567', allowedRoomTokens: ['TEST'] }),
  });
  assert.equal(adminOpenPolicy.status, 403);

  const adminLogsDenied = await apiFetch('/api/admin/security-logs', {
    method: 'GET',
    rawHeaders: { Authorization: `Bearer ${adminSekolahJwt}` },
  });
  assert.equal(adminLogsDenied.status, 403);

  // Guru A buat room, Guru B tidak boleh ubah/hapus room Guru A (anti-IDOR)
  const createRoom = await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruAJwt}` },
    body: JSON.stringify({ token: 'ROOMA1', title: 'IPA 9A' }),
  });
  assert.equal(createRoom.status, 200);

  const guruBUpdate = await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruBJwt}` },
    body: JSON.stringify({ token: 'ROOMA1', title: 'Dibajak IPS' }),
  });
  assert.equal(guruBUpdate.status, 403);

  const guruBDelete = await apiFetch('/api/rooms/ROOMA1', {
    method: 'DELETE',
    rawHeaders: { Authorization: `Bearer ${guruBJwt}` },
  });
  assert.equal(guruBDelete.status, 403);

  // Guru Mapel tidak boleh global unlock tanpa token spesifik
  const guruGlobalUnlock = await apiFetch('/api/monitor/student-logins/unlock', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruAJwt}` },
    body: JSON.stringify({ deviceId: 'dev-any', nisn: '0091112221' }),
  });
  assert.equal(guruGlobalUnlock.status, 403);

  // Pengawas tidak boleh ubah nilai, sinkron kunci soal, finish_exam, set_final_score_policy, atau extend_time melampaui batas
  const pengawasSyncKeys = await apiFetch('/api/questions/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${pengawasJwt}` },
    body: JSON.stringify({ questions: [] }),
  });
  assert.equal(pengawasSyncKeys.status, 403);

  const pengawasGrade = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${pengawasJwt}` },
    body: JSON.stringify({ examId: 'ROOMA1', answers: {} }),
  });
  assert.equal(pengawasGrade.status, 403);

  const pengawasExamRes = await apiFetch('/api/exam-results', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${pengawasJwt}` },
    body: JSON.stringify({ studentName: 'X', token: 'ROOMA1', score: 100 }),
  });
  assert.equal(pengawasExamRes.status, 403);

  // Pengawas yang tidak di-share pada ROOMA1 ditolak (403); pada room yang di-share, Pengawas tetap ditolak untuk aksi guru/nilai (finish_exam, set_final_score_policy) dan dibatasi bounds extend_time
  const pengawasUnsharedFinish = await apiFetch('/api/rooms/ROOMA1/actions', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${pengawasJwt}` },
    body: JSON.stringify({ action: 'send_warning', message: 'Test' }),
  });
  assert.equal(pengawasUnsharedFinish.status, 403);

  const createSharedRoom = await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruAJwt}` },
    body: JSON.stringify({
      token: 'ROOMP1',
      title: 'IPA Pengawas Shared',
      sharedEmails: [PENGAWAS_EMAIL],
    }),
  });
  assert.equal(createSharedRoom.status, 200);

  const pengawasFinish = await apiFetch('/api/rooms/ROOMP1/actions', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${pengawasJwt}` },
    body: JSON.stringify({ action: 'finish_exam' }),
  });
  assert.equal(pengawasFinish.status, 403);

  const pengawasPolicy = await apiFetch('/api/rooms/ROOMP1/actions', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${pengawasJwt}` },
    body: JSON.stringify({ action: 'set_final_score_policy', finalScorePolicy: 'latest' }),
  });
  assert.equal(pengawasPolicy.status, 403);

  const badExtend = await apiFetch('/api/rooms/ROOMP1/actions', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${pengawasJwt}` },
    body: JSON.stringify({ action: 'extend_time', addMinutes: 9999 }),
  });
  assert.equal(badExtend.status, 400);

  const okExtend = await apiFetch('/api/rooms/ROOMP1/actions', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${pengawasJwt}` },
    body: JSON.stringify({ action: 'extend_time', addMinutes: 15 }),
  });
  assert.equal(okExtend.status, 200);
});

test('6 & 7. Students cannot read answer keys, submit after exam finished/waiting room/blocked, or spoof Form scores', async () => {
  await apiFetch('/api/participants/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      participants: [
        { id: 's-wait', name: 'Siswa Tunggu', nisn: '0095550001', kelas: '9B', status: 'Aktif', accessCode: '7654321' },
      ],
    }),
  });

  // Ruang dengan Waiting Room aktif (belum dimulai pengawas)
  await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruAJwt}` },
    body: JSON.stringify({
      token: 'WAIT01',
      title: 'Ujian Waiting Room',
      totalQuestions: 1,
      waitingRoomEnabled: true,
      isExamStarted: false,
    }),
  });

  await apiFetch('/api/questions/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruAJwt}` },
    body: JSON.stringify({
      questions: [
        {
          questionId: 'q_wait_1',
          examId: 'WAIT01',
          subject: 'IPA',
          grade: '9',
          number: 1,
          type: 'pilihan_ganda',
          correctAnswer: 'C',
          points: 100,
        },
      ],
    }),
  });

  const stuJwt = await mintStudentJwt({
    nisn: '0095550001',
    studentName: 'Siswa Tunggu',
    kelas: '9B',
    token: 'WAIT01',
    deviceId: 'dev-wait-1',
  });

  // 1) Tidak boleh submit jawaban saat masih di Ruang Tunggu (isExamStarted === false)
  const submitWait = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': stuJwt },
    body: JSON.stringify({
      examId: 'WAIT01',
      answers: { q_wait_1: 'C' },
      questionIds: ['q_wait_1'],
      idempotencyKey: 'wait-try-1',
    }),
  });
  assert.equal(submitWait.status, 403);

  // Mulai ujian, lalu blokir peserta setelah melanggar
  await apiFetch('/api/rooms/WAIT01/actions', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruAJwt}` },
    body: JSON.stringify({ action: 'start_exam' }),
  });

  // Catat 3 pelanggaran hingga status peserta diblokir
  for (let i = 0; i < 3; i++) {
    await apiFetch('/api/rooms/WAIT01/student-sync', {
      method: 'POST',
      rawHeaders: { 'X-Student-Session': stuJwt },
      body: JSON.stringify({
        studentId: 's-wait',
        name: 'Siswa Tunggu',
        nisn: '0095550001',
        kelas: '9B',
        deviceId: 'dev-wait-1',
        newViolation: { type: 'Pindah Tab', penaltySeconds: 10 },
      }),
    });
  }

  // Peserta diblokir tidak boleh login ulang atau submit jawaban
  const blockedRelogin = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Siswa Tunggu',
      nisn: '0095550001',
      kelas: '9B',
      token: 'WAIT01',
      deviceId: 'dev-wait-1',
      accessCode: '7654321',
    }),
  });
  assert.equal(blockedRelogin.status, 403);
  assert.equal(blockedRelogin.body.blocked, true);

  const blockedSubmit = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': stuJwt },
    body: JSON.stringify({
      examId: 'WAIT01',
      answers: { q_wait_1: 'C' },
      questionIds: ['q_wait_1'],
      idempotencyKey: 'blocked-try-1',
    }),
  });
  assert.equal(blockedSubmit.status, 403);

  // Akhiri ujian permanen (finish_exam) -> seluruh endpoint siswa harus menolak
  const finishRes = await apiFetch('/api/rooms/WAIT01/actions', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruAJwt}` },
    body: JSON.stringify({ action: 'finish_exam' }),
  });
  assert.equal(finishRes.status, 200);

  const publicRoomAfterFinish = await apiFetch('/api/rooms/WAIT01');
  assert.equal(publicRoomAfterFinish.status, 410);
  assert.equal(publicRoomAfterFinish.body.finished, true);

  const sessionMeAfterFinish = await apiFetch('/api/student-session/me', {
    rawHeaders: { 'X-Student-Session': stuJwt },
  });
  assert.equal(sessionMeAfterFinish.status, 410);

  const syncAfterFinish = await apiFetch('/api/rooms/WAIT01/student-sync', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': stuJwt },
    body: JSON.stringify({
      studentId: 's-wait',
      name: 'Siswa Tunggu',
      nisn: '0095550001',
      deviceId: 'dev-wait-1',
    }),
  });
  assert.equal(syncAfterFinish.status, 410);

  const portalRooms = await apiFetch('/api/portal/rooms');
  assert.equal(
    (portalRooms.body.rooms || []).some((r: any) => r.token === 'WAIT01'),
    false
  );

  // Ruang Google Form tanpa kunci soal: siswa tidak bisa memalsukan nilai (score dikunci ke 0 di server)
  await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruAJwt}` },
    body: JSON.stringify({
      token: 'GFORM01',
      title: 'Form Eksternal',
      googleFormUrl: 'https://docs.google.com/forms/d/e/testform/viewform',
      googleFormEditUrl: 'https://docs.google.com/forms/d/editid/edit',
    }),
  });
  const formStuJwt = await mintStudentJwt({
    nisn: '0095550001',
    studentName: 'Siswa Tunggu',
    kelas: '9B',
    token: 'GFORM01',
    deviceId: 'dev-form-1',
  });
  const formSpoofRes = await apiFetch('/api/exam-results', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': formStuJwt },
    body: JSON.stringify({
      token: 'GFORM01',
      studentName: 'Siswa Tunggu',
      nisn: '0095550001',
      kelas: '9B',
      score: 100,
      maxScore: 100,
      percentage: 100,
      isGoogleFormSubmission: true,
    }),
  });
  assert.equal(formSpoofRes.status, 200);
  assert.equal(formSpoofRes.body.result.score, 0);
  assert.equal(formSpoofRes.body.result.percentage, 0);
});

test('SSRF, apiSecret boundary, and XSS javascript: URL blocking across server & UI helper', async () => {
  assert.equal(safeExternalUrl('javascript:alert(1)'), '#');
  assert.equal(safeExternalUrl('data:text/html,<script>alert(1)</script>'), '#');
  assert.equal(safeExternalUrl('https://docs.google.com/forms/d/123/edit'), 'https://docs.google.com/forms/d/123/edit');

  // Room creation rejects javascript: or data: URLs
  const xssRoom = await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruAJwt}` },
    body: JSON.stringify({
      token: 'XSSROOM',
      googleFormUrl: 'javascript:alert(document.cookie)',
    }),
  });
  assert.equal(xssRoom.status, 400);

  // Seed GAS Web App & secret as Primary Admin
  const configuredGasUrl = 'https://script.google.com/macros/s/TRUSTED_ID/exec';
  const rogueGasUrl = 'https://script.google.com/macros/s/ATTACKER_ID/exec';
  const apiSecret = 'TopSecretGasKey_9876543210';

  await apiFetch('/api/gas/settings', {
    method: 'PUT',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      explicitAdminSave: true,
      webAppUrl: configuredGasUrl,
      apiSecret,
    }),
  });

  const capturedPayloads: Array<{ url: string; body: any }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!u.startsWith('https://script.google.com/')) {
      return originalFetch(input, init);
    }
    capturedPayloads.push({
      url: u,
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    return new Response(
      JSON.stringify({ status: 'ok', version: '3.8', script_version: '3.8' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  // Guru Mapel dilarang mengarahkan create-form ke URL Web App asing -> 403
  const guruOverrideDenied = await apiFetch('/api/gas/create-form', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruAJwt}` },
    body: JSON.stringify({
      webAppUrl: rogueGasUrl,
      title: 'Coba SSRF',
      questions: [],
    }),
  });
  assert.equal(guruOverrideDenied.status, 403);

  // Primary Admin menguji URL Web App berbeda dari konfigurasi -> apiSecret TIDAK BOLEH ikut terkirim!
  const adminTestOtherUrl = await apiFetch('/api/gas/test-connection', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({ webAppUrl: rogueGasUrl }),
  });
  assert.equal(adminTestOtherUrl.status, 200);
  assert.equal(capturedPayloads.length, 1);
  assert.equal(capturedPayloads[0].body.token, undefined);

  // URL host non-Google Apps Script ditolak 400 (anti-SSRF)
  const ssrfAttempt = await apiFetch('/api/gas/test-connection', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({ webAppUrl: 'http://169.254.169.254/latest/meta-data/' }),
  });
  assert.equal(ssrfAttempt.status, 400);
});

test('10. Immutable Security Audit Trail records events, redacts secrets, and blocks tampering', async () => {
  // Memicu event login gagal & event create room
  await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({
      email: GURU_A_EMAIL,
      password: 'WrongPasswordAttempt123!',
    }),
  });

  await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruAJwt}` },
    body: JSON.stringify({ token: 'AUDITRM1', title: 'Ruang Audit' }),
  });

  // Siswa/Guru biasa tidak bisa mengakses atau menghapus log audit
  const guruReadLogs = await apiFetch('/api/admin/security-logs', {
    method: 'GET',
    rawHeaders: { Authorization: `Bearer ${guruAJwt}` },
  });
  assert.equal(guruReadLogs.status, 403);

  const tamperLogsDel = await apiFetch('/api/admin/security-logs', {
    method: 'DELETE',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
  });
  assert.equal(tamperLogsDel.status, 403);

  const tamperLogsPut = await apiFetch('/api/admin/security-logs', {
    method: 'PUT',
    rawHeaders: { Authorization: `Bearer ${guruAJwt}` },
    body: JSON.stringify({ logs: [] }),
  });
  assert.equal(tamperLogsPut.status, 403);

  // Primary Admin membaca log audit: gagal login & room_create tercatat tanpa bocoran sandi/secret
  const logsRes = await apiFetch('/api/admin/security-logs', {
    method: 'GET',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
  });
  assert.equal(logsRes.status, 200);
  assert.equal(logsRes.body.immutable, true);
  assert.ok(logsRes.body.logs.some((l: any) => l.event === 'teacher_login' && l.outcome === 'failure'));
  assert.ok(logsRes.body.logs.some((l: any) => l.event === 'room_create' && l.target === 'AUDITRM1'));
  assert.equal(logsRes.rawText.includes('WrongPasswordAttempt123!'), false);

  const auditDiskFile = path.resolve(tempDataDir, '.soalpintar-security-audit.json');
  assert.equal(fs.existsSync(auditDiskFile), true);
  const diskText = fs.readFileSync(auditDiskFile, 'utf-8');
  assert.equal(diskText.includes('WrongPasswordAttempt123!'), false);
  assert.equal(diskText.includes(STRONG_PASS), false);
});

test('11. Firestore Security Rules static hardening & backward-compatibility invariants', () => {
  const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');
  assert.match(rulesText, /allow read, write: if false;/);
  assert.equal(rulesText.includes('isBootstrappedAdmin'), false, 'isBootstrappedAdmin must be removed');
  assert.match(rulesText, /match \/private\/\{docId\}/);
  assert.match(rulesText, /function isExamOpenForAnswers\(examId\)/);
  assert.match(rulesText, /\(isPrimaryAdmin\(\) \|\| \(isTeacherOrAdminNonPrimary\(\)/);
  assert.match(rulesText, /function isSharedWithUserForList\(data\)/);
  assert.equal(
    /allow list:[^\n]*isSharedWithUser\(/.test(rulesText),
    false,
    'allow list must use isSharedWithUserForList so array-contains queries on sharedEmails satisfy Firestore query analyzer'
  );
  assert.equal(
    rulesText.includes(LEGACY_REMOVED_EMAIL),
    false,
    'Legacy demoted email must not appear as hardcoded admin in firestore.rules'
  );
});
