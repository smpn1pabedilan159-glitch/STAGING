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
  getTeacherJwtSecret,
} from '../lib/auth-config.ts';
import {
  mergeUnifiedExamResults,
  summarizeExamAttempts,
} from '../src/services/resultAdapter.ts';

const PRIMARY_ADMIN_EMAIL = 'smpn1pabedilan.159@gmail.com';
const PRIMARY_ADMIN_UID = 'uid_primary_admin_p2';
const ADMIN_PASS = 'AdminKuat123!';
const GURU_EMAIL = 'guru.p2@smpn1pabedilan.sch.id';
const GURU_PASS = 'GuruP2Kuat123!';
const PENGAWAS_EMAIL = 'pengawas.p2@smpn1pabedilan.sch.id';
const PENGAWAS_PASS = 'PengawasP2Kuat123!';
const SEC_ADMIN_EMAIL = 'wakasek.p2@smpn1pabedilan.sch.id';
const SEC_ADMIN_PASS = 'WakasekP2Kuat123!';
const NONAKTIF_EMAIL = 'nonaktif.p2@smpn1pabedilan.sch.id';
const NONAKTIF_PASS = 'NonaktifP2Kuat123!';

let tempDataDir = '';
let serverModule: typeof import('../server.ts');
let httpServer: http.Server;
let baseUrl = '';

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
  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-p2-auth-results-'));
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
});

after(async () => {
  await new Promise<void>((resolve) => {
    httpServer.close(() => resolve());
  });
  if (tempDataDir && fs.existsSync(tempDataDir)) {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
});

beforeEach(() => {
  serverModule.resetPortalStateForTest();
});

test('Unified Firebase Email/Password ID Token login verifies role, blocks inactive & mismatched portals, and omits passwords', async () => {
  const { teacherId } = serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    adminUid: PRIMARY_ADMIN_UID,
    name: 'Admin Utama',
    password: ADMIN_PASS,
    allowlistEnabled: false,
  });
  const adminJwt = await mintTeacherJwt({
    sub: teacherId,
    email: PRIMARY_ADMIN_EMAIL,
    role: 'Admin Sekolah',
  });

  // Seed Guru Mapel, Pengawas, Admin Sekolah, and Nonaktif Guru
  const createPayloads = [
    { name: 'Guru P2', email: GURU_EMAIL, password: GURU_PASS, role: 'Guru Mapel', status: 'Aktif' },
    { name: 'Pengawas P2', email: PENGAWAS_EMAIL, password: PENGAWAS_PASS, role: 'Pengawas', status: 'Aktif' },
    { name: 'Admin Sekolah P2', email: SEC_ADMIN_EMAIL, password: SEC_ADMIN_PASS, role: 'Admin Sekolah', status: 'Aktif' },
    { name: 'Guru Nonaktif P2', email: NONAKTIF_EMAIL, password: NONAKTIF_PASS, role: 'Guru Mapel', status: 'Nonaktif' },
  ];
  for (const body of createPayloads) {
    const r = await apiFetch('/api/teachers', {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${adminJwt}` },
      body: JSON.stringify(body),
    });
    assert.equal(r.status, 201);
  }

  // Zero passwords / hashes exposed in GET /api/teachers
  const listRes = await apiFetch('/api/teachers', {
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
  });
  assert.equal(listRes.status, 200);
  for (const t of listRes.body.teachers) {
    assert.equal('password' in t, false);
    assert.equal('passwordHash' in t, false);
    assert.equal('passwordSalt' in t, false);
  }

  // Hook Firebase ID Token verifier with sign_in_provider: 'password'
  serverModule.setStorageVerificationTestHooks({
    verifyFirebaseToken: async (idToken: string) => {
      if (idToken === 'fb-pw-guru') {
        return {
          ok: true,
          uid: 'uid_fb_guru_p2',
          email: GURU_EMAIL,
          emailVerified: false,
          name: 'Guru P2',
          signInProvider: 'password',
        };
      }
      if (idToken === 'fb-pw-pengawas') {
        return {
          ok: true,
          uid: 'uid_fb_pengawas_p2',
          email: PENGAWAS_EMAIL,
          emailVerified: false,
          name: 'Pengawas P2',
          signInProvider: 'password',
        };
      }
      if (idToken === 'fb-pw-admin-sek') {
        return {
          ok: true,
          uid: 'uid_fb_secadmin_p2',
          email: SEC_ADMIN_EMAIL,
          emailVerified: true,
          name: 'Admin Sekolah P2',
          signInProvider: 'password',
        };
      }
      if (idToken === 'fb-pw-nonaktif') {
        return {
          ok: true,
          uid: 'uid_fb_nonaktif_p2',
          email: NONAKTIF_EMAIL,
          emailVerified: true,
          name: 'Guru Nonaktif P2',
          signInProvider: 'password',
        };
      }
      return { ok: false, status: 401, message: 'Token tidak dikenal' };
    },
  });

  // 1. Guru Mapel succeeds on 'guru' portal with Firebase Password ID token
  const guruLogin = await apiFetch('/api/teachers/login', {
    method: 'POST',
    rawHeaders: { Authorization: 'Bearer fb-pw-guru' },
    body: JSON.stringify({ email: GURU_EMAIL, password: 'any-placeholder-verified-by-fb', portal: 'guru' }),
  });
  assert.equal(guruLogin.status, 200);
  assert.equal(guruLogin.body.authKind, 'firebase_password');
  assert.equal(guruLogin.body.teacher.role, 'Guru Mapel');
  assert.ok(guruLogin.headers.get('set-cookie')?.includes('teacher_session='));

  // 2. Guru Mapel cannot access Primary Admin endpoints
  const guruToken = guruLogin.body.sessionToken;
  const guruAllowlistAttempt = await apiFetch('/api/auth/allowlist-sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruToken}` },
    body: JSON.stringify({ primaryAdminEmail: PRIMARY_ADMIN_EMAIL, allowlistEnabled: true, accounts: [] }),
  });
  assert.equal(guruAllowlistAttempt.status, 403);

  // 3. Guru Mapel rejected when attempting 'admin' portal
  const guruWrongPortal = await apiFetch('/api/teachers/login', {
    method: 'POST',
    rawHeaders: { Authorization: 'Bearer fb-pw-guru' },
    body: JSON.stringify({ email: GURU_EMAIL, portal: 'admin' }),
  });
  assert.equal(guruWrongPortal.status, 403);
  assert.equal(guruWrongPortal.body.code, 'portal_role_mismatch');

  // 4. Pengawas succeeds on 'pengawas' portal, reads GET /api/exam-results, denied ack POST
  const pengawasLogin = await apiFetch('/api/teachers/login', {
    method: 'POST',
    rawHeaders: { Authorization: 'Bearer fb-pw-pengawas' },
    body: JSON.stringify({ email: PENGAWAS_EMAIL, portal: 'pengawas' }),
  });
  assert.equal(pengawasLogin.status, 200);
  assert.equal(pengawasLogin.body.teacher.role, 'Pengawas');

  const pengawasResultsRes = await apiFetch('/api/exam-results', {
    rawHeaders: { Authorization: `Bearer ${pengawasLogin.body.sessionToken}` },
  });
  assert.equal(pengawasResultsRes.status, 200);
  assert.ok(Array.isArray(pengawasResultsRes.body.ledgerResults));

  const pengawasAckDenied = await apiFetch('/api/exam-results/ack', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${pengawasLogin.body.sessionToken}` },
    body: JSON.stringify({ ids: ['res-1'] }),
  });
  assert.equal(pengawasAckDenied.status, 403);

  // 5. Admin Sekolah succeeds on 'admin' portal but is NOT Primary Admin
  const secAdminLogin = await apiFetch('/api/teachers/login', {
    method: 'POST',
    rawHeaders: { Authorization: 'Bearer fb-pw-admin-sek' },
    body: JSON.stringify({ email: SEC_ADMIN_EMAIL, portal: 'admin' }),
  });
  assert.equal(secAdminLogin.status, 200);
  assert.equal(secAdminLogin.body.teacher.role, 'Admin Sekolah');
  assert.equal(secAdminLogin.body.teacher.isPrimaryAdmin, false);

  // 6. Inactive user rejected even if Firebase ID token is valid and emailVerified=true
  const inactiveLogin = await apiFetch('/api/teachers/login', {
    method: 'POST',
    rawHeaders: { Authorization: 'Bearer fb-pw-nonaktif' },
    body: JSON.stringify({ email: NONAKTIF_EMAIL, password: NONAKTIF_PASS, portal: 'guru' }),
  });
  assert.ok(inactiveLogin.status === 401 || inactiveLogin.status === 403);
});

test('mergeUnifiedExamResults and summarizeExamAttempts preserve retake history and enforce highest/latest/first policies', () => {
  const attempt1 = {
    id: 'uid1_IPA01_att_1',
    uid: 'uid1',
    studentName: 'Siti Aminah',
    nisn: '2026001',
    kelas: '9A',
    token: 'IPA01',
    score: 70,
    maxScore: 100,
    percentage: 70,
    statusKetuntasan: 'Belum Tuntas' as const,
    submittedAt: '2026-12-01T08:00:00Z',
    submittedTimestamp: 1000,
    violations: 0,
    attemptNumber: 1,
    attemptId: 'uid1_IPA01_att_1',
    gradedOnServer: true,
    gradingSignature: 'sig_1',
  };

  const attempt2 = {
    id: 'uid1_IPA01_att_2',
    uid: 'uid1',
    studentName: 'Siti Aminah',
    nisn: '2026001',
    kelas: '9A',
    token: 'IPA01',
    score: 90,
    maxScore: 100,
    percentage: 90,
    statusKetuntasan: 'Tuntas' as const,
    submittedAt: '2026-12-01T09:00:00Z',
    submittedTimestamp: 2000,
    violations: 0,
    attemptNumber: 2,
    attemptId: 'uid1_IPA01_att_2',
    gradedOnServer: true,
    gradingSignature: 'sig_2',
  };

  const attempt3LatestLower = {
    id: 'uid1_IPA01_att_3',
    uid: 'uid1',
    studentName: 'Siti Aminah',
    nisn: '2026001',
    kelas: '9A',
    token: 'IPA01',
    score: 80,
    maxScore: 100,
    percentage: 80,
    statusKetuntasan: 'Tuntas' as const,
    submittedAt: '2026-12-01T10:00:00Z',
    submittedTimestamp: 3000,
    violations: 0,
    attemptNumber: 3,
    attemptId: 'uid1_IPA01_att_3',
    gradedOnServer: true,
    gradingSignature: 'sig_3',
  };

  // Simulate tampered local record with same ID as attempt1
  const fakeLocalTamper = {
    ...attempt1,
    score: 100,
    percentage: 100,
    gradedOnServer: false,
    gradingSignature: undefined,
  };

  const merged = mergeUnifiedExamResults({
    cloudExamResults: [attempt1],
    serverResults: [attempt2, attempt3LatestLower],
    localScores: [fakeLocalTamper],
  });

  // All 3 attempts preserved & fake local score never overwrites authoritative server score
  assert.equal(merged.length, 3);
  const att1Merged = merged.find((m) => m.id === 'uid1_IPA01_att_1');
  assert.equal(att1Merged?.percentage, 70);
  assert.equal(att1Merged?.gradedOnServer, true);

  const highest = summarizeExamAttempts(merged, 'highest');
  assert.equal(highest.length, 1);
  assert.equal(highest[0].attemptsCount, 3);
  assert.equal(highest[0].selectedResult.percentage, 90);
  assert.equal(highest[0].selectedResult.attemptNumber, 2);

  const latest = summarizeExamAttempts(merged, 'latest');
  assert.equal(latest[0].selectedResult.percentage, 80);
  assert.equal(latest[0].selectedResult.attemptNumber, 3);

  const first = summarizeExamAttempts(merged, 'first');
  assert.equal(first[0].selectedResult.percentage, 70);
  assert.equal(first[0].selectedResult.attemptNumber, 1);
});

test('P2 Retake Policy & Concurrency Mutex: serializes parallel submits and recalculates effectiveResult across highest/latest/first', async () => {
  const { teacherId } = serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    adminUid: PRIMARY_ADMIN_UID,
    name: 'Admin Utama',
    password: ADMIN_PASS,
    allowlistEnabled: false,
  });
  const adminJwt = await mintTeacherJwt({
    sub: teacherId,
    email: PRIMARY_ADMIN_EMAIL,
    role: 'Admin Sekolah',
  });

  await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      token: 'MTKP2',
      title: 'Ujian Kebijakan Nilai',
      subject: 'Matematika',
      grade: '9',
      isActive: true,
      finalScorePolicy: 'highest',
    }),
  });
  await apiFetch('/api/participants', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      name: 'Rina P2',
      nisn: '0077665544',
      kelas: '9B',
      status: 'Aktif',
      accessCode: '7766554',
    }),
  });
  await apiFetch('/api/questions/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      questions: [
        { questionId: 'mtk_p2_1', examId: 'MTKP2', subject: 'Matematika', grade: '9', number: 1, type: 'pilihan_ganda', correctAnswer: 'A', points: 60 },
        { questionId: 'mtk_p2_2', examId: 'MTKP2', subject: 'Matematika', grade: '9', number: 2, type: 'pilihan_ganda', correctAnswer: 'B', points: 40 },
      ],
    }),
  });

  serverModule.setStorageVerificationTestHooks({
    verifyFirebaseToken: async (token: string) => {
      if (token === 'anon-p2-rina') {
        return {
          ok: true,
          uid: 'anon_rina_p2',
          email: '',
          emailVerified: false as unknown as true,
          name: 'Rina P2',
        };
      }
      return { ok: false, status: 401, message: 'Invalid' };
    },
  });

  const loginRes = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'MTKP2',
      name: 'Rina P2',
      nisn: '0077665544',
      kelas: '9B',
      accessCode: '7766554',
      deviceId: 'dev_rina_p2',
    }),
  });
  assert.equal(loginRes.status, 200);
  const studentJwt = loginRes.body.studentSessionToken as string;

  await apiFetch('/api/rooms/MTKP2/student-sync', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': studentJwt },
    body: JSON.stringify({
      studentId: 'stu_rina_p2',
      name: 'Rina P2',
      nisn: '0077665544',
      kelas: '9B',
      deviceId: 'dev_rina_p2',
      status: 'mengerjakan',
    }),
  });

  // 1. Concurrent double submit race protection (different idempotency keys): 1 wins with 200 (Attempt 1 = 60), 1 gets 409
  const [raceA, raceB] = await Promise.all([
    apiFetch('/api/results/grade-and-save', {
      method: 'POST',
      rawHeaders: {
        Authorization: 'Bearer anon-p2-rina',
        'X-Student-Session': studentJwt,
      },
      body: JSON.stringify({
        examId: 'MTKP2',
        idempotencyKey: 'race_1',
        questionIds: ['mtk_p2_1', 'mtk_p2_2'],
        answers: { mtk_p2_1: 'A', mtk_p2_2: 'C' },
      }),
    }),
    apiFetch('/api/results/grade-and-save', {
      method: 'POST',
      rawHeaders: {
        Authorization: 'Bearer anon-p2-rina',
        'X-Student-Session': studentJwt,
      },
      body: JSON.stringify({
        examId: 'MTKP2',
        idempotencyKey: 'race_2',
        questionIds: ['mtk_p2_1', 'mtk_p2_2'],
        answers: { mtk_p2_1: 'A', mtk_p2_2: 'C' },
      }),
    }),
  ]);
  const statuses = [raceA.status, raceB.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409]);

  // Unlock & submit Attempt 2 (100 points)
  const unlock1 = await apiFetch('/api/rooms/MTKP2/actions', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({ action: 'reset_unblock', nisn: '0077665544', deviceId: 'dev_rina_p2' }),
  });
  assert.equal(unlock1.status, 200);
  const att2 = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer anon-p2-rina',
      'X-Student-Session': studentJwt,
    },
    body: JSON.stringify({
      examId: 'MTKP2',
      idempotencyKey: 'idem_att_2',
      questionIds: ['mtk_p2_1', 'mtk_p2_2'],
      answers: { mtk_p2_1: 'A', mtk_p2_2: 'B' },
    }),
  });
  assert.equal(att2.status, 200);
  assert.equal(att2.body.result.attemptNumber, 2);
  assert.equal(att2.body.result.score, 100);

  // Unlock & submit Attempt 3 (40 points - lower latest score)
  await apiFetch('/api/rooms/MTKP2/actions', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({ action: 'reset_unblock', nisn: '0077665544', deviceId: 'dev_rina_p2' }),
  });
  const att3 = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer anon-p2-rina',
      'X-Student-Session': studentJwt,
    },
    body: JSON.stringify({
      examId: 'MTKP2',
      idempotencyKey: 'idem_att_3',
      questionIds: ['mtk_p2_1', 'mtk_p2_2'],
      answers: { mtk_p2_1: 'C', mtk_p2_2: 'B' },
    }),
  });
  assert.equal(att3.status, 200);
  assert.equal(att3.body.result.attemptNumber, 3);
  assert.equal(att3.body.result.score, 40);
  assert.equal(att3.body.finalScorePolicy, 'highest');
  assert.equal(att3.body.effectiveResult.score, 100);

  // Switch policy to 'latest' -> effective score becomes 40 everywhere (rooms + GET /api/exam-results)
  const setLatest = await apiFetch('/api/rooms/MTKP2/actions', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({ action: 'set_final_score_policy', finalScorePolicy: 'latest' }),
  });
  assert.equal(setLatest.status, 200);
  assert.equal(setLatest.body.finalScorePolicy, 'latest');
  assert.equal(setLatest.body.room.participants.stu_rina_p2.score, 40);

  let resultsAfter = await apiFetch('/api/exam-results', {
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
  });
  assert.equal(resultsAfter.status, 200);
  assert.equal(resultsAfter.body.effectiveResults[0].score, 40);

  // Switch policy to 'first' -> effective score becomes 60
  const setFirst = await apiFetch('/api/rooms/MTKP2/actions', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({ action: 'set_final_score_policy', finalScorePolicy: 'first' }),
  });
  assert.equal(setFirst.status, 200);
  assert.equal(setFirst.body.room.participants.stu_rina_p2.score, 60);

  resultsAfter = await apiFetch('/api/exam-results', {
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
  });
  assert.equal(resultsAfter.body.effectiveResults[0].score, 60);
});

