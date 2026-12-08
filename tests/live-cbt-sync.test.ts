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

const PRIMARY_ADMIN_EMAIL = 'smpn1pabedilan.159@gmail.com';
const PRIMARY_ADMIN_UID = 'uid_primary_admin_live_sync';
const ADMIN_PASS = 'AdminKuat123!';
const GURU_EMAIL = 'guru.mtk@smpn1pabedilan.sch.id';
const GURU_PASS = 'GuruMtkKuat123!';
const PENGAWAS_EMAIL = 'pengawas.live@smpn1pabedilan.sch.id';
const PENGAWAS_PASS = 'PengawasLive123!';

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
  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-live-sync-'));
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

test('POST /api/questions/sync restricts access by role and persists authoritative answer keys safely', async () => {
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

  const guruCreate = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      name: 'Guru Matematika',
      email: GURU_EMAIL,
      password: GURU_PASS,
      subject: 'Matematika',
      role: 'Guru Mapel',
    }),
  });
  assert.equal(guruCreate.status, 201);
  const guruJwt = await mintTeacherJwt({
    sub: guruCreate.body.teacher.id,
    email: GURU_EMAIL,
    role: 'Guru Mapel',
  });

  const pengawasCreate = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      name: 'Pengawas Ujian',
      email: PENGAWAS_EMAIL,
      password: PENGAWAS_PASS,
      role: 'Pengawas',
    }),
  });
  assert.equal(pengawasCreate.status, 201);
  const pengawasJwt = await mintTeacherJwt({
    sub: pengawasCreate.body.teacher.id,
    email: PENGAWAS_EMAIL,
    role: 'Pengawas',
  });

  const payload = {
    questions: [
      {
        questionId: 'q_pg_1',
        examId: 'MTK9',
        subject: 'Matematika',
        grade: 'IX',
        number: 1,
        type: 'pilihan_ganda',
        correctAnswer: 'B',
        points: 20,
      },
    ],
  };

  // Unauthenticated caller rejected
  const unauthRes = await apiFetch('/api/questions/sync', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  assert.equal(unauthRes.status, 401);

  // Pengawas rejected (403)
  const pengawasRes = await apiFetch('/api/questions/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${pengawasJwt}` },
    body: JSON.stringify(payload),
  });
  assert.equal(pengawasRes.status, 403);

  // Guru Mapel permitted (200)
  const guruRes = await apiFetch('/api/questions/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruJwt}` },
    body: JSON.stringify(payload),
  });
  assert.equal(guruRes.status, 200);
  assert.equal(guruRes.body.success, true);
  assert.equal(guruRes.body.count, 1);

  // Room metadata never discloses persisted answer keys
  await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      token: 'MTK9',
      title: 'PAS Matematika',
      subject: 'Matematika',
      grade: 'IX',
      isActive: true,
    }),
  });
  const publicRoomRes = await apiFetch('/api/rooms/MTK9');
  assert.equal(publicRoomRes.status, 200);
  assert.equal(JSON.stringify(publicRoomRes.body).includes('"correctAnswer"'), false);
});

test('POST /api/results/grade-and-save performs authoritative grading, deduplication, HMAC signing, and binds verified student sessions', async () => {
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

  // Seed room + active & inactive participants
  await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      token: 'IPA01',
      title: 'Ujian IPA Live',
      subject: 'IPA',
      grade: 'IX',
      isActive: true,
    }),
  });
  await apiFetch('/api/participants', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      name: 'Siti Aminah',
      nisn: '0099887701',
      kelas: '9C',
      status: 'Aktif',
      accessCode: '1122334',
    }),
  });
  await apiFetch('/api/participants', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      name: 'Budi Nonaktif',
      nisn: '0099887702',
      kelas: '9C',
      status: 'Nonaktif',
      accessCode: '4433221',
    }),
  });

  // Sync authoritative answer keys (PG, PGK MCMA, PGK Kategori)
  const syncRes = await apiFetch('/api/questions/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      questions: [
        {
          questionId: 'pkg1_q1',
          examId: 'IPA01',
          subject: 'IPA',
          grade: 'IX',
          number: 1,
          type: 'pilihan_ganda',
          correctAnswer: 'C',
          points: 20,
        },
        {
          questionId: 'pkg1_q2',
          examId: 'IPA01',
          subject: 'IPA',
          grade: 'IX',
          number: 2,
          type: 'pgk_mcma',
          correctAnswer: 'A, C',
          points: 30,
        },
        {
          questionId: 'pkg1_q3',
          examId: 'IPA01',
          subject: 'IPA',
          grade: 'IX',
          number: 3,
          type: 'pgk_kategori',
          correctAnswer: '',
          categoryLabels: ['Benar', 'Salah'],
          statements: [
            { id: 's1', text: 'Air mendidih pada 100C', correctCategory: 'Benar' },
            { id: 's2', text: 'Matahari mengelilingi bumi', correctCategory: 'Salah' },
          ],
          points: 50,
        },
      ],
    }),
  });
  assert.equal(syncRes.status, 200);
  assert.equal(syncRes.body.count, 3);

  // Mock Firebase Anonymous UID bearer token verification
  serverModule.setStorageVerificationTestHooks({
    verifyFirebaseToken: async (token: string) => {
      if (token === 'anon-live-token-1') {
        return {
          ok: true,
          uid: 'anon_uid_123456',
          email: '',
          emailVerified: false as unknown as true,
          name: 'Peserta Anonim',
        };
      }
      return { ok: false, status: 401, message: 'Token Firebase tidak valid.' };
    },
  });

  // Unauthenticated caller rejected with 401
  const unauthGrade = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    body: JSON.stringify({ examId: 'IPA01', answers: { '1': 'C' } }),
  });
  assert.equal(unauthGrade.status, 401);

  // Bare anonymous Firebase token WITHOUT verified student session rejected with 401 (P1.B)
  const bareAnonRes = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: { Authorization: 'Bearer anon-live-token-1' },
    body: JSON.stringify({
      examId: 'IPA01',
      studentName: 'Peserta Anonim Tanpa Sesi',
      studentCode: '0099887799',
      questionIds: ['pkg1_q1', 'pkg1_q2', 'pkg1_q3'],
      answers: { pkg1_q1: 'C' },
    }),
  });
  assert.equal(bareAnonRes.status, 401);

  // Mint verified student session for IPA01
  const activeStudentSession = await mintStudentJwt({
    nisn: '0099887701',
    studentName: 'Siti Aminah',
    kelas: '9C',
    token: 'IPA01',
    deviceId: 'dev_student_1',
  });

  // Unauthenticated caller to /api/exam-results rejected (401); authenticated student tampering score on keyed room rejected (403)
  const unauthExamResPost = await apiFetch('/api/exam-results', {
    method: 'POST',
    body: JSON.stringify({
      id: 'fake_score_unauth',
      studentName: 'Siti Aminah',
      nisn: '0099887701',
      kelas: '9C',
      token: 'IPA01',
      score: 100,
    }),
  });
  assert.equal(unauthExamResPost.status, 401);

  const tamperPostRes = await apiFetch('/api/exam-results', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': activeStudentSession },
    body: JSON.stringify({
      id: 'fake_score_1',
      studentName: 'Siti Aminah',
      nisn: '0099887701',
      kelas: '9C',
      token: 'IPA01',
      score: 100,
      maxScore: 100,
      percentage: 100,
    }),
  });
  assert.equal(tamperPostRes.status, 403);

  // Active student missing question keys rejected fail-closed with 422
  await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      token: 'NOKEY99',
      title: 'Ujian Tanpa Kunci',
      subject: 'Seni',
      grade: 'IX',
      isActive: true,
    }),
  });
  const noKeySession = await mintStudentJwt({
    nisn: '0099887701',
    studentName: 'Siti Aminah',
    kelas: '9C',
    token: 'NOKEY99',
    deviceId: 'dev_student_1',
  });
  const noKeyRes = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer anon-live-token-1',
      'X-Student-Session': noKeySession,
    },
    body: JSON.stringify({
      examId: 'NOKEY99',
      questionIds: ['unknown_q1'],
      answers: { unknown_q1: 'A' },
    }),
  });
  assert.equal(noKeyRes.status, 422);

  // Verified student session grades authoritatively, deduplicates double questionIds, ignores spoofed identity/scores
  const studentBoundRes = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer anon-live-token-1',
      'X-Student-Session': activeStudentSession,
    },
    body: JSON.stringify({
      examId: 'IPA01',
      studentName: 'Nama Palsu',
      studentCode: '0000000',
      kelas: '7Z',
      idempotencyKey: 'idem_attempt_1',
      questionIds: ['q1', 'pkg1_q1', 'q2', 'pkg1_q2', 'q3', 'pkg1_q3'],
      answers: {
        q1: 'C',
        pkg1_q1: 'C',
        pkg1_q2: 'A', // partial/incomplete MCMA (1/2 * 30 = 15)
        pkg1_q3: JSON.stringify({ '0': 'Benar', '1': 'Benar' }), // 1/2 statements right (25)
      },
    }),
  });
  assert.equal(studentBoundRes.status, 200);
  assert.equal(studentBoundRes.body.success, true);
  assert.equal(studentBoundRes.body.result.resultId, 'anon_uid_123456_IPA01');
  assert.equal(studentBoundRes.body.result.attemptNumber, 1);
  assert.equal(studentBoundRes.body.result.totalQuestions, 3);
  assert.equal(studentBoundRes.body.result.score, 60);
  assert.equal(studentBoundRes.body.result.maxScore, 100);
  assert.equal(studentBoundRes.body.result.percentage, 60);
  assert.equal(studentBoundRes.body.result.studentName, 'Siti Aminah');
  assert.equal(studentBoundRes.body.result.studentCode, '0099887701');
  assert.equal(studentBoundRes.body.result.kelas, '9C');
  assert.equal(studentBoundRes.body.result.gradedOnServer, true);
  assert.match(String(studentBoundRes.body.result.gradingSignature), /^[a-f0-9]{64}$/);

  // Idempotent retry returns cached attempt 1 without creating duplicate score
  const replayRes = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer anon-live-token-1',
      'X-Student-Session': activeStudentSession,
    },
    body: JSON.stringify({
      examId: 'IPA01',
      idempotencyKey: 'idem_attempt_1',
      questionIds: ['pkg1_q1', 'pkg1_q2', 'pkg1_q3'],
      answers: { pkg1_q1: 'C', pkg1_q2: 'C, A', pkg1_q3: JSON.stringify({ '0': 'Benar', '1': 'Salah' }) },
    }),
  });
  assert.equal(replayRes.status, 200);
  assert.equal(replayRes.body.idempotentReplay, true);
  assert.equal(replayRes.body.result.score, 60);

  // Duplicate submission with a different idempotencyKey without supervisor unlock rejected with 409
  const duplicateRes = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer anon-live-token-1',
      'X-Student-Session': activeStudentSession,
    },
    body: JSON.stringify({
      examId: 'IPA01',
      idempotencyKey: 'idem_attempt_unapproved_retry',
      questionIds: ['pkg1_q1', 'pkg1_q2', 'pkg1_q3'],
      answers: { pkg1_q1: 'C', pkg1_q2: 'C, A', pkg1_q3: JSON.stringify({ '0': 'Benar', '1': 'Salah' }) },
    }),
  });
  assert.equal(duplicateRes.status, 409);

  // Supervisor unlocks retake -> Attempt 2 advances cleanly while preserving Attempt 1
  const unlockRes = await apiFetch('/api/rooms/IPA01/actions', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      action: 'reset_unblock',
      nisn: '0099887701',
      deviceId: 'dev_student_1',
    }),
  });
  assert.equal(unlockRes.status, 200);

  const attempt2Res = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer anon-live-token-1',
      'X-Student-Session': activeStudentSession,
    },
    body: JSON.stringify({
      examId: 'IPA01',
      idempotencyKey: 'idem_attempt_2',
      questionIds: ['pkg1_q1', 'pkg1_q2', 'pkg1_q3'],
      answers: {
        pkg1_q1: 'C',
        pkg1_q2: 'C, A',
        pkg1_q3: JSON.stringify({ '0': 'Benar', '1': 'Salah' }),
      },
    }),
  });
  assert.equal(attempt2Res.status, 200);
  assert.equal(attempt2Res.body.result.attemptNumber, 2);
  assert.equal(attempt2Res.body.result.attemptId, 'anon_uid_123456_IPA01_att_2');
  assert.equal(attempt2Res.body.result.resultId, 'anon_uid_123456_IPA01_att_2');
  assert.equal(attempt2Res.body.result.score, 100);
  assert.equal(attempt2Res.body.result.correctCount, 3);

  // Mismatched room token rejected with 403
  const wrongRoomRes = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer anon-live-token-1',
      'X-Student-Session': activeStudentSession,
    },
    body: JSON.stringify({
      examId: 'MTK99',
      answers: {},
    }),
  });
  assert.equal(wrongRoomRes.status, 403);

  // Deactivated student rejected with 403
  const inactiveStudentSession = await mintStudentJwt({
    nisn: '0099887702',
    studentName: 'Budi Nonaktif',
    kelas: '9C',
    token: 'IPA01',
    deviceId: 'dev_student_2',
  });
  const inactiveRes = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer anon-live-token-1',
      'X-Student-Session': inactiveStudentSession,
    },
    body: JSON.stringify({
      examId: 'IPA01',
      answers: {},
    }),
  });
  assert.equal(inactiveRes.status, 403);
});

test('Static audit verifies Firestore rules coverage, zero get()/exists() in allow list, and client live-sync guards', () => {
  const rootDir = process.cwd();
  const rulesText = fs.readFileSync(path.join(rootDir, 'firestore.rules'), 'utf8');
  const authText = fs.readFileSync(path.join(rootDir, 'src/lib/auth.ts'), 'utf8');
  const ctxText = fs.readFileSync(path.join(rootDir, 'src/contexts/FirebaseContext.tsx'), 'utf8');

  // Global default deny & zero wildcard open allow
  assert.equal(rulesText.includes('allow read, write: if false;'), true);
  assert.equal(/allow\s+read\s*,\s*write\s*:\s*if\s+true\b/.test(rulesText), false);
  assert.equal(/allow\s+(read|write)\s*:\s*if\s+true\b/.test(rulesText), false);

  // All live collections present in firestore.rules
  for (const col of [
    'match /questions/{questionId}',
    'match /questionKeys/{questionId}',
    'match /exams/{examId}',
    'match /answers/{answerId}',
    'match /scores/{scoreId}',
    'match /exam_results/{resultId}',
  ]) {
    assert.equal(rulesText.includes(col), true, `Missing match block for ${col}`);
  }
  assert.equal(rulesText.includes('allow create, update, delete: if false;'), true);

  // Zero get()/exists()/helper DB reads inside any `allow list:` statement
  const listStatements = rulesText.match(/allow\s+list\s*:[\s\S]*?;/g) || [];
  assert.ok(listStatements.length >= 10, 'Expected allow list statements in firestore.rules');
  for (const stmt of listStatements) {
    assert.equal(/\b(get|exists)\s*\(/.test(stmt), false, `Forbidden DB call in allow list: ${stmt}`);
    assert.equal(
      /\b(isAllowlisted|isPrimaryAdmin|isTeacherOrAdmin)\s*\(/.test(stmt),
      false,
      `Forbidden get-backed helper in allow list: ${stmt}`
    );
  }

  // Single-init anonymous auth & real-time exam listener checks
  assert.equal(authText.includes('signInAnonymously(auth)'), true);
  assert.equal(authText.includes('onAuthStateChanged'), true);
  assert.equal(ctxText.includes('subscribeExam('), true);
  assert.equal(ctxText.includes('subscribeQuestions('), true);
  assert.equal(ctxText.includes('subscribeMyAnswers('), true);
  assert.equal(ctxText.includes('subscribeAllLiveResults('), true);
});

test('P1 Security Hardening: blocks questionIds subset omission, foreign-exam keys, forged Google Form flags, student-sync score injection, and Pengawas writes', async () => {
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
  const pengawasP1Email = 'pengawas.p1.hardening@smpn1pabedilan.sch.id';
  const pengawasCreate = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      name: 'Pengawas P1',
      email: pengawasP1Email,
      password: PENGAWAS_PASS,
      role: 'Pengawas',
    }),
  });
  assert.equal(pengawasCreate.status, 201);
  const pengawasJwt = await mintTeacherJwt({
    sub: pengawasCreate.body.teacher.id,
    email: pengawasP1Email,
    role: 'Pengawas',
  });

  await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      token: 'IPAHARD1',
      title: 'Ujian IPA Hardening',
      subject: 'IPA',
      grade: 'IX',
      isActive: true,
    }),
  });
  await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      token: 'MTKHARD9',
      title: 'Ujian MTK Lain',
      subject: 'Matematika',
      grade: 'IX',
      isActive: true,
    }),
  });
  await apiFetch('/api/participants', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      name: 'Andi Wijaya',
      nisn: '0088776699',
      kelas: '9A',
      status: 'Aktif',
      accessCode: '5544332',
    }),
  });

  const syncKeysRes = await apiFetch('/api/questions/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      questions: [
        { questionId: 'ipah_q1', examId: 'IPAHARD1', subject: 'IPA', grade: 'IX', number: 1, type: 'pilihan_ganda', correctAnswer: 'A', points: 20 },
        { questionId: 'ipah_q2', examId: 'IPAHARD1', subject: 'IPA', grade: 'IX', number: 2, type: 'pilihan_ganda', correctAnswer: 'B', points: 30 },
        { questionId: 'ipah_q3', examId: 'IPAHARD1', subject: 'IPA', grade: 'IX', number: 3, type: 'pilihan_ganda', correctAnswer: 'C', points: 50 },
        { questionId: 'mtkh_q1', examId: 'MTKHARD9', subject: 'Matematika', grade: 'IX', number: 1, type: 'pilihan_ganda', correctAnswer: 'D', points: 100 },
      ],
    }),
  });
  assert.equal(syncKeysRes.status, 200);

  serverModule.setStorageVerificationTestHooks({
    verifyFirebaseToken: async (token: string) => {
      if (token === 'anon-p1-token') {
        return {
          ok: true,
          uid: 'anon_uid_p1_test',
          email: '',
          emailVerified: false as unknown as true,
          name: 'Peserta',
        };
      }
      return { ok: false, status: 401, message: 'Invalid' };
    },
  });

  const studentSession = await mintStudentJwt({
    nisn: '0088776699',
    studentName: 'Andi Wijaya',
    kelas: '9A',
    token: 'IPAHARD1',
    deviceId: 'dev_p1_andi',
  });

  // 1. Foreign-exam questionId rejected with 403
  const foreignKeyAttempt = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer anon-p1-token',
      'X-Student-Session': studentSession,
    },
    body: JSON.stringify({
      examId: 'IPAHARD1',
      idempotencyKey: 'idem_foreign_1',
      questionIds: ['ipah_q1', 'mtkh_q1'],
      answers: { ipah_q1: 'A', mtkh_q1: 'D' },
    }),
  });
  assert.equal(foreignKeyAttempt.status, 403);

  // 2. Forged isGoogleFormSubmission on non-Google-Form CBT room rejected with 403 on BOTH grade-and-save and exam-results
  const forgedFormGrade = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer anon-p1-token',
      'X-Student-Session': studentSession,
    },
    body: JSON.stringify({
      examId: 'IPAHARD1',
      isGoogleFormSubmission: true,
      answers: {},
    }),
  });
  assert.equal(forgedFormGrade.status, 403);

  const forgedFormExamRes = await apiFetch('/api/exam-results', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': studentSession },
    body: JSON.stringify({
      token: 'IPAHARD1',
      studentName: 'Andi Wijaya',
      nisn: '0088776699',
      kelas: '9A',
      score: 100,
      maxScore: 100,
      isGoogleFormSubmission: true,
    }),
  });
  assert.equal(forgedFormExamRes.status, 403);

  // 3. Subset questionIds omission attack does NOT inflate score to 100% — graded across ALL 3 keyed exam questions
  const subsetAttempt = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer anon-p1-token',
      'X-Student-Session': studentSession,
    },
    body: JSON.stringify({
      examId: 'IPAHARD1',
      idempotencyKey: 'idem_subset_1',
      questionIds: ['ipah_q1'],
      answers: { ipah_q1: 'A' },
    }),
  });
  assert.equal(subsetAttempt.status, 200);
  assert.equal(subsetAttempt.body.result.totalQuestions, 3);
  assert.equal(subsetAttempt.body.result.score, 20);
  assert.equal(subsetAttempt.body.result.maxScore, 100);
  assert.equal(subsetAttempt.body.result.percentage, 20);

  // 4. student-sync client score injection is ignored & authoritative score (20) is preserved
  const spoofSync = await apiFetch('/api/rooms/IPAHARD1/student-sync', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': studentSession },
    body: JSON.stringify({
      studentId: 'stu_p1_andi',
      name: 'Andi Wijaya',
      nisn: '0088776699',
      kelas: '9A',
      deviceId: 'dev_p1_andi',
      status: 'selesai',
      score: 100,
      totalScore: 100,
    }),
  });
  assert.equal(spoofSync.status, 200);
  assert.equal(spoofSync.body.participant?.score, 20);
  const adminRoomCheck = await apiFetch('/api/rooms/IPAHARD1?viewer=teacher', {
    method: 'GET',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
  });
  assert.equal(adminRoomCheck.status, 200);
  assert.equal(adminRoomCheck.body.room?.participants?.stu_p1_andi?.score, 20);

  // 5. Pengawas is denied (403) on grade-and-save, POST /api/exam-results, and set_final_score_policy
  const pengawasGrade = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${pengawasJwt}` },
    body: JSON.stringify({ examId: 'IPAHARD1', answers: { ipah_q1: 'A' } }),
  });
  assert.equal(pengawasGrade.status, 403);

  const pengawasExamRes = await apiFetch('/api/exam-results', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${pengawasJwt}` },
    body: JSON.stringify({ token: 'IPAHARD1', studentName: 'Andi Wijaya', nisn: '0088776699', score: 100 }),
  });
  assert.equal(pengawasExamRes.status, 403);

  const pengawasPolicy = await apiFetch('/api/rooms/IPAHARD1/actions', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${pengawasJwt}` },
    body: JSON.stringify({ action: 'set_final_score_policy', finalScorePolicy: 'latest' }),
  });
  assert.equal(pengawasPolicy.status, 403);
});

