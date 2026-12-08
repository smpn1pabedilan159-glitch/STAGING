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
  InMemoryTransactionalFirestoreDriver,
  LEGACY_TO_PRIMARY_COLLECTION_MAPPING,
  PRIMARY_RESULT_COLLECTION,
  QUESTION_KEYS_COLLECTION,
  QUESTION_KEY_META_COLLECTION,
  RESULT_LEDGER_COLLECTION,
  getAdminFirestoreInstance,
  migrateLegacyResultCollectionsToPrimary,
  type FirestoreAdminDriver,
} from '../lib/firebase-admin-store.ts';
import {
  mergeUnifiedExamResults,
  summarizeExamAttempts,
} from '../src/services/resultAdapter.ts';

const PRIMARY_ADMIN_EMAIL = 'smpn1pabedilan.159@gmail.com';
const PRIMARY_ADMIN_UID = 'uid_primary_admin_t21';
const GURU_EMAIL = 'guru.t21@smpn1pabedilan.sch.id';
const PENGAWAS_EMAIL = 'pengawas.t21@smpn1pabedilan.sch.id';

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

async function setupRoomAndAccounts(token: string) {
  const { teacherId } = serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    adminUid: PRIMARY_ADMIN_UID,
    name: 'Admin Utama',
    password: 'AdminT21StrongPassword!',
    allowlistEnabled: false,
  });
  const adminJwt = await mintTeacherJwt({
    sub: teacherId,
    email: PRIMARY_ADMIN_EMAIL,
    role: 'Admin Sekolah',
  });

  await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      name: 'Guru T21',
      email: GURU_EMAIL,
      password: 'GuruT21StrongPassword!',
      role: 'Guru Mapel',
      status: 'Aktif',
    }),
  });
  await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      name: 'Pengawas T21',
      email: PENGAWAS_EMAIL,
      password: 'PengawasT21StrongPassword!',
      role: 'Pengawas',
      status: 'Aktif',
    }),
  });

  const roomRes = await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      token,
      title: `Ujian Permanen ${token}`,
      subject: 'IPA',
      grade: '9',
      isActive: true,
      finalScorePolicy: 'highest',
    }),
  });
  assert.equal(roomRes.status, 200);

  const partRes = await apiFetch('/api/participants', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      name: 'Budi Permanen',
      nisn: '0099887766',
      kelas: '9A',
      status: 'Aktif',
      accessCode: '9988776',
    }),
  });
  assert.equal(partRes.status, 200);

  const listTeachers = await apiFetch('/api/teachers', {
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
  });
  const guruAcc = listTeachers.body.teachers.find((t: any) => t.email === GURU_EMAIL);
  const pengawasAcc = listTeachers.body.teachers.find((t: any) => t.email === PENGAWAS_EMAIL);
  const guruJwt = await mintTeacherJwt({
    sub: guruAcc.id,
    email: GURU_EMAIL,
    role: 'Guru Mapel',
  });
  const pengawasJwt = await mintTeacherJwt({
    sub: pengawasAcc.id,
    email: PENGAWAS_EMAIL,
    role: 'Pengawas',
  });

  return { adminJwt, guruJwt, pengawasJwt };
}

before(async () => {
  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-tahap2_1-'));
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

test('A1. ADC configuration targets gentle-magpie-mmn89 and named Firestore DB without static JSON key files', () => {
  const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  const rawCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
  const adminInfo = getAdminFirestoreInstance();
  assert.equal(adminInfo.projectId, rawCfg.projectId);
  assert.equal(adminInfo.databaseId, rawCfg.firestoreDatabaseId);
  assert.ok(adminInfo.db);
  assert.equal(PRIMARY_RESULT_COLLECTION, 'examResults');
  assert.ok(LEGACY_TO_PRIMARY_COLLECTION_MAPPING.length >= 4);
});

test('A2. Fail-closed 503 when Firestore Admin SDK raises PERMISSION_DENIED (zero silent fallback to local JSON)', async () => {
  const { adminJwt } = await setupRoomAndAccounts('FAIL503');

  const permDeniedDriver: FirestoreAdminDriver = {
    kind: 'firebase_admin_live',
    async getDoc() {
      const err = new Error('7 PERMISSION_DENIED: Missing or insufficient permissions.') as Error & { code: number };
      err.code = 7;
      throw err;
    },
    async setDoc() {
      const err = new Error('7 PERMISSION_DENIED: Missing or insufficient permissions.') as Error & { code: number };
      err.code = 7;
      throw err;
    },
    async deleteDoc() {
      const err = new Error('7 PERMISSION_DENIED: Missing or insufficient permissions.') as Error & { code: number };
      err.code = 7;
      throw err;
    },
    async listDocs() {
      const err = new Error('7 PERMISSION_DENIED: Missing or insufficient permissions.') as Error & { code: number };
      err.code = 7;
      throw err;
    },
    async runTransaction() {
      const err = new Error('7 PERMISSION_DENIED: Missing or insufficient permissions.') as Error & { code: number };
      err.code = 7;
      throw err;
    },
  };

  serverModule.setFirebaseAdminDriverForTest(permDeniedDriver);

  const syncRes = await apiFetch('/api/questions/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      questions: [
        { questionId: 'f1', examId: 'FAIL503', subject: 'IPA', grade: '9', number: 1, type: 'pilihan_ganda', correctAnswer: 'A', points: 10 },
      ],
    }),
  });
  assert.equal(syncRes.status, 503);
  assert.equal(syncRes.body.code, 'firestore_permission_denied');

  const getResultsRes = await apiFetch('/api/exam-results', {
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
  });
  assert.equal(getResultsRes.status, 503);
  assert.equal(getResultsRes.body.code, 'firestore_permission_denied');

  const statusRes = await apiFetch('/api/admin/storage-redis-status', {
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
  });
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.body.storage.primaryResultCollection, 'examResults');
  assert.ok(Array.isArray(statusRes.body.storage.collectionMapping));
});

test('A3 + B + D. Server-side grading uses Firestore questionKeys + versioned cache, rejects tampered scores & Pengawas key sync, and serializes retakes via transaction', async () => {
  const { adminJwt, guruJwt, pengawasJwt } = await setupRoomAndAccounts('IPA21');
  const driver = serverModule.getDefaultTestFirestoreDriver();

  serverModule.setStorageVerificationTestHooks({
    verifyFirebaseToken: async (token: string) => {
      if (token === 'anon-budi-t21') {
        return {
          ok: true,
          uid: 'anon_budi_t21',
          email: '',
          emailVerified: false as unknown as true,
          name: 'Budi Permanen',
        };
      }
      return { ok: false, status: 401, message: 'Invalid Firebase ID token' };
    },
  });

  // Pengawas MUST be denied from syncing question keys
  const pengawasSync = await apiFetch('/api/questions/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${pengawasJwt}` },
    body: JSON.stringify({
      questions: [
        { questionId: 'q_t21_1', examId: 'IPA21', subject: 'IPA', grade: '9', number: 1, type: 'pilihan_ganda', correctAnswer: 'A', points: 50 },
      ],
    }),
  });
  assert.equal(pengawasSync.status, 403);

  // Guru Mapel syncs authoritative answer keys to Firestore `questionKeys` + `questionKeyMeta`
  const guruSync = await apiFetch('/api/questions/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruJwt}` },
    body: JSON.stringify({
      questions: [
        { questionId: 'q_t21_1', examId: 'IPA21', subject: 'IPA', grade: '9', number: 1, type: 'pilihan_ganda', correctAnswer: 'B', points: 60 },
        { questionId: 'q_t21_2', examId: 'IPA21', subject: 'IPA', grade: '9', number: 2, type: 'pilihan_ganda', correctAnswer: 'D', points: 40 },
        { questionId: 'q_foreign_other', examId: 'OTHER99', subject: 'IPS', grade: '9', number: 1, type: 'pilihan_ganda', correctAnswer: 'A', points: 10 },
      ],
    }),
  });
  assert.equal(guruSync.status, 200);
  assert.equal(guruSync.body.storageCollection, QUESTION_KEYS_COLLECTION);

  // Verify Firestore actually holds the private keys + version meta
  const storedKey1 = await driver.getDoc(QUESTION_KEYS_COLLECTION, 'q_t21_1');
  const storedMeta = await driver.getDoc(QUESTION_KEY_META_COLLECTION, 'IPA21');
  assert.equal(storedKey1.exists, true);
  assert.equal(storedKey1.data?.correctAnswer, 'B');
  assert.equal(storedMeta.exists, true);
  const initialVersion = Number(storedMeta.data?.version || 0);
  assert.ok(initialVersion > 0);

  // Student login
  const loginRes = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'IPA21',
      name: 'Budi Permanen',
      nisn: '0099887766',
      kelas: '9A',
      accessCode: '9988776',
      deviceId: 'dev_budi_t21',
    }),
  });
  assert.equal(loginRes.status, 200);
  const studentJwt = loginRes.body.studentSessionToken as string;

  await apiFetch('/api/rooms/IPA21/student-sync', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': studentJwt },
    body: JSON.stringify({
      studentId: 'stu_budi_t21',
      name: 'Budi Permanen',
      nisn: '0099887766',
      kelas: '9A',
      deviceId: 'dev_budi_t21',
      status: 'mengerjakan',
    }),
  });

  // Foreign exam questionId injection MUST fail 403
  const foreignRes = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer anon-budi-t21',
      'X-Student-Session': studentJwt,
    },
    body: JSON.stringify({
      examId: 'IPA21',
      idempotencyKey: 'idem_foreign',
      questionIds: ['q_t21_1', 'q_foreign_other'],
      answers: { q_t21_1: 'B', q_foreign_other: 'A' },
    }),
  });
  assert.equal(foreignRes.status, 403);

  // Parallel double-submit race with tampered client score/percentage fields:
  // Server MUST ignore client score=999/percentage=100, compute 60/100 from q_t21_1 only,
  // and serialize transactionally (one 200, one 409 lock conflict)
  const [race1, race2] = await Promise.all([
    apiFetch('/api/results/grade-and-save', {
      method: 'POST',
      rawHeaders: {
        Authorization: 'Bearer anon-budi-t21',
        'X-Student-Session': studentJwt,
      },
      body: JSON.stringify({
        examId: 'IPA21',
        idempotencyKey: 'idem_t21_att1_a',
        questionIds: ['q_t21_1', 'q_t21_2'],
        answers: { q_t21_1: 'B', q_t21_2: 'A' }, // 60/100
        score: 999,
        percentage: 100,
        statusKetuntasan: 'Tuntas',
        gradedOnServer: true,
      }),
    }),
    apiFetch('/api/results/grade-and-save', {
      method: 'POST',
      rawHeaders: {
        Authorization: 'Bearer anon-budi-t21',
        'X-Student-Session': studentJwt,
      },
      body: JSON.stringify({
        examId: 'IPA21',
        idempotencyKey: 'idem_t21_att1_b',
        questionIds: ['q_t21_1', 'q_t21_2'],
        answers: { q_t21_1: 'B', q_t21_2: 'A' },
        score: 999,
        percentage: 100,
      }),
    }),
  ]);
  assert.deepEqual([race1.status, race2.status].sort((a, b) => a - b), [200, 409]);
  const att1 = race1.status === 200 ? race1 : race2;
  assert.equal(att1.body.storageCollection, PRIMARY_RESULT_COLLECTION);
  assert.equal(att1.body.result.attemptNumber, 1);
  assert.equal(att1.body.result.score, 60);
  assert.equal(att1.body.result.percentage, 60);
  assert.equal(att1.body.result.statusKetuntasan, 'Belum Tuntas');
  assert.equal(att1.body.result.isEffectiveResult, true);

  // Replay exact same idempotencyKey returns cached authoritative result without creating attempt 2
  const replay = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer anon-budi-t21',
      'X-Student-Session': studentJwt,
    },
    body: JSON.stringify({
      examId: 'IPA21',
      idempotencyKey: att1.body.result.idempotencyKey,
      questionIds: ['q_t21_1', 'q_t21_2'],
      answers: { q_t21_1: 'B', q_t21_2: 'D' },
    }),
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.idempotentReplay, true);
  assert.equal(replay.body.result.attemptNumber, 1);
  assert.equal(replay.body.result.score, 60);

  // Simulate another staff instance updating q_t21_2 key in Firestore directly + bumping keyVersion metadata
  driver.seedDoc(QUESTION_KEYS_COLLECTION, 'q_t21_2', {
    ...storedKey1.data,
    questionId: 'q_t21_2',
    number: 2,
    correctAnswer: 'C',
    points: 40,
    keyVersion: initialVersion + 50,
  });
  driver.seedDoc(QUESTION_KEY_META_COLLECTION, 'IPA21', {
    examId: 'IPA21',
    version: initialVersion + 50,
    questionCount: 2,
    updatedAt: new Date().toISOString(),
  });

  // Unlock retake and submit Attempt 2 answering q_t21_2 = 'C' (new updated key!) -> should get 100/100!
  const unlock = await apiFetch('/api/rooms/IPA21/actions', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({ action: 'reset_unblock', nisn: '0099887766', deviceId: 'dev_budi_t21' }),
  });
  assert.equal(unlock.status, 200);

  const att2 = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer anon-budi-t21',
      'X-Student-Session': studentJwt,
    },
    body: JSON.stringify({
      examId: 'IPA21',
      idempotencyKey: 'idem_t21_att2',
      questionIds: ['q_t21_1', 'q_t21_2'],
      answers: { q_t21_1: 'B', q_t21_2: 'C' },
    }),
  });
  assert.equal(att2.status, 200);
  assert.equal(att2.body.result.attemptNumber, 2);
  assert.equal(att2.body.result.score, 100);
  assert.equal(att2.body.result.isEffectiveResult, true);

  // Verify Attempt 1 doc in Firestore `examResults` had `isEffectiveResult` flipped to false under `highest` policy
  const storedAtt1Doc = await driver.getDoc(PRIMARY_RESULT_COLLECTION, att1.body.result.resultId);
  const storedAtt2Doc = await driver.getDoc(PRIMARY_RESULT_COLLECTION, att2.body.result.resultId);
  assert.equal(storedAtt1Doc.data?.isEffectiveResult, false);
  assert.equal(storedAtt2Doc.data?.isEffectiveResult, true);

  // Verify ledger doc exists in examResultLedgers with 2 sequential attempts
  const ledgers = await driver.listDocs(RESULT_LEDGER_COLLECTION);
  assert.equal(ledgers.length, 1);
  assert.equal(ledgers[0].data.attemptCount, 2);

  // Switch policy to 'first' -> Attempt 1 becomes effective in Firestore examResults and /api/exam-results
  const policyRes = await apiFetch('/api/rooms/IPA21/actions', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({ action: 'set_final_score_policy', finalScorePolicy: 'first' }),
  });
  assert.equal(policyRes.status, 200);
  const storedAtt1AfterPolicy = await driver.getDoc(PRIMARY_RESULT_COLLECTION, att1.body.result.resultId);
  const storedAtt2AfterPolicy = await driver.getDoc(PRIMARY_RESULT_COLLECTION, att2.body.result.resultId);
  assert.equal(storedAtt1AfterPolicy.data?.isEffectiveResult, true);
  assert.equal(storedAtt2AfterPolicy.data?.isEffectiveResult, false);
});

test('C1. Restart & multi-instance durability: wiping local JSON + clearing caches still serves keys & results from Firestore', async () => {
  const { adminJwt, guruJwt } = await setupRoomAndAccounts('RESTART1');
  const driver = serverModule.getDefaultTestFirestoreDriver();

  serverModule.setStorageVerificationTestHooks({
    verifyFirebaseToken: async (token: string) => {
      if (token === 'anon-budi-restart') {
        return {
          ok: true,
          uid: 'anon_budi_restart',
          email: '',
          emailVerified: false as unknown as true,
          name: 'Budi Permanen',
        };
      }
      return { ok: false, status: 401, message: 'Invalid' };
    },
  });

  await apiFetch('/api/questions/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruJwt}` },
    body: JSON.stringify({
      questions: [
        { questionId: 'q_res_1', examId: 'RESTART1', subject: 'IPA', grade: '9', number: 1, type: 'pilihan_ganda', correctAnswer: 'A', points: 100 },
      ],
    }),
  });

  const loginRes = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token: 'RESTART1',
      name: 'Budi Permanen',
      nisn: '0099887766',
      kelas: '9A',
      accessCode: '9988776',
      deviceId: 'dev_restart',
    }),
  });
  const studentJwt = loginRes.body.studentSessionToken as string;

  const gradeRes = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer anon-budi-restart',
      'X-Student-Session': studentJwt,
    },
    body: JSON.stringify({
      examId: 'RESTART1',
      idempotencyKey: 'idem_res_1',
      questionIds: ['q_res_1'],
      answers: { q_res_1: 'A' },
    }),
  });
  assert.equal(gradeRes.status, 200);
  assert.equal(gradeRes.body.result.score, 100);

  // Delete local JSON files & clear in-memory server key cache to simulate a brand new container instance
  for (const name of ['.soalpintar-question-keys.json', '.soalpintar-exam-results.json']) {
    const fp = path.join(tempDataDir, name);
    if (fs.existsSync(fp)) fs.rmSync(fp, { force: true });
  }
  serverModule.clearServerQuestionKeyCache();
  serverModule.reloadStorageStateFromDiskForTest();
  // Re-attach the persistent Firestore instance driver representing cloud Firestore across restarts
  serverModule.setFirebaseAdminDriverForTest(driver);

  const afterRestartResults = await apiFetch('/api/exam-results', {
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
  });
  assert.equal(afterRestartResults.status, 200);
  assert.equal(afterRestartResults.body.primaryCollection, 'examResults');
  assert.equal(afterRestartResults.body.ledgerResults.length, 1);
  assert.equal(afterRestartResults.body.ledgerResults[0].score, 100);
  assert.equal(afterRestartResults.body.effectiveResults.length, 1);

  // Unlock & verify another grading attempt succeeds using Firestore questionKeys even with zero local key JSON!
  await apiFetch('/api/rooms/RESTART1/actions', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({ action: 'reset_unblock', nisn: '0099887766', deviceId: 'dev_restart' }),
  });

  const gradeAttempt2 = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer anon-budi-restart',
      'X-Student-Session': studentJwt,
    },
    body: JSON.stringify({
      examId: 'RESTART1',
      idempotencyKey: 'idem_res_2',
      questionIds: ['q_res_1'],
      answers: { q_res_1: 'A' },
    }),
  });
  assert.equal(gradeAttempt2.status, 200);
  assert.equal(gradeAttempt2.body.result.attemptNumber, 2);
});

test('E + C2. Non-destructive legacy migration (`exam_results` & `scores` -> `examResults`) and frontend adapter unification', async () => {
  const driver = new InMemoryTransactionalFirestoreDriver();
  serverModule.setFirebaseAdminDriverForTest(driver);

  // Seed legacy documents in `exam_results` and `scores` plus 1 existing canonical doc in `examResults`
  driver.seedDoc('exam_results', 'leg_er_1', {
    resultId: 'leg_er_1',
    uid: 'u_leg_1',
    examId: 'BIO1',
    studentCode: '001122',
    studentName: 'Sari Legacy',
    kelas: '8A',
    totalQuestions: 10,
    correctCount: 8,
    score: 80,
    maxScore: 100,
    percentage: 80,
    statusKetuntasan: 'Tuntas',
    violations: 0,
    gradedOnServer: true,
    gradingSignature: 'sig_leg_er_1',
    attemptNumber: 1,
    submittedAt: '2026-01-05T08:00:00Z',
    createdAt: '2026-01-05T08:00:00Z',
  });
  driver.seedDoc('scores', 'leg_sc_2', {
    resultId: 'leg_sc_2',
    uid: 'u_leg_1',
    examId: 'BIO1',
    studentCode: '001122',
    studentName: 'Sari Legacy',
    kelas: '8A',
    totalQuestions: 10,
    correctCount: 9,
    score: 90,
    maxScore: 100,
    percentage: 90,
    statusKetuntasan: 'Tuntas',
    violations: 0,
    gradedOnServer: true,
    gradingSignature: 'sig_leg_sc_2',
    attemptNumber: 2,
    submittedAt: '2026-01-06T08:00:00Z',
    createdAt: '2026-01-06T08:00:00Z',
  });
  driver.seedDoc('examResults', 'canon_existing', {
    id: 'canon_existing',
    resultId: 'canon_existing',
    examId: 'BIO1',
    token: 'BIO1',
    ownerId: 'admin',
    uid: 'u_canon',
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    studentName: 'Andi Canonical',
    nisn: '009999',
    studentCode: '009999',
    kelas: '8A',
    score: 95,
    maxScore: 100,
    percentage: 95,
    statusKetuntasan: 'Tuntas',
    violations: 0,
    gradedOnServer: true,
    attemptNumber: 1,
    submittedAt: '2026-01-07T08:00:00Z',
    submittedTimestamp: Date.parse('2026-01-07T08:00:00Z'),
    createdAt: '2026-01-07T08:00:00Z',
  });

  const drySummary = await migrateLegacyResultCollectionsToPrimary({ dryRun: true });
  assert.equal(drySummary.dryRun, true);
  assert.deepEqual(drySummary.sourceCounts, { exam_results: 1, scores: 1, examResultsBefore: 1 });
  assert.equal(drySummary.destinationCountAfter, 3);
  assert.deepEqual(drySummary.migratedIds.sort(), ['leg_er_1', 'leg_sc_2']);

  const execSummary = await migrateLegacyResultCollectionsToPrimary({ dryRun: false });
  assert.equal(execSummary.dryRun, false);
  assert.equal(execSummary.destinationCountAfter, 3);

  // Source collections MUST NOT be deleted (non-destructive migration rule)
  assert.equal((await driver.listDocs('exam_results')).length, 1);
  assert.equal((await driver.listDocs('scores')).length, 1);
  assert.equal((await driver.listDocs('examResults')).length, 3);

  // Frontend resultAdapter prefers canonical examResults over stale legacy scores record on ID collision
  const merged = mergeUnifiedExamResults({
    cloudExamResults: [
      {
        id: 'leg_sc_2',
        studentName: 'Sari Legacy',
        nisn: '001122',
        kelas: '8A',
        token: 'BIO1',
        score: 90,
        maxScore: 100,
        percentage: 90,
        statusKetuntasan: 'Tuntas',
        submittedAt: '2026-01-06T08:00:00Z',
        submittedTimestamp: 2000,
        violations: 0,
        attemptNumber: 2,
        gradedOnServer: true,
        sourceCollection: 'examResults',
      },
    ],
    liveResults: [
      {
        resultId: 'leg_er_1',
        uid: 'u_leg_1',
        examId: 'BIO1',
        studentCode: '001122',
        studentName: 'Sari Legacy',
        kelas: '8A',
        totalQuestions: 10,
        correctCount: 8,
        score: 80,
        maxScore: 100,
        percentage: 80,
        statusKetuntasan: 'Tuntas',
        violations: 0,
        gradedOnServer: true,
        gradingSignature: 'sig1',
        attemptNumber: 1,
        sourceCollection: 'exam_results',
        submittedAt: '2026-01-05T08:00:00Z',
        completedAtMs: 1000,
      },
      {
        resultId: 'leg_sc_2',
        uid: 'u_leg_1',
        examId: 'BIO1',
        studentCode: '001122',
        studentName: 'Sari Stale',
        kelas: '8A',
        totalQuestions: 10,
        correctCount: 5,
        score: 50,
        maxScore: 100,
        percentage: 50,
        statusKetuntasan: 'Belum Tuntas',
        violations: 0,
        gradedOnServer: true,
        gradingSignature: 'sig_stale',
        attemptNumber: 2,
        sourceCollection: 'scores',
        submittedAt: '2026-01-06T08:00:00Z',
        completedAtMs: 2000,
      },
    ],
  });

  assert.equal(merged.length, 2);
  const att2Merged = merged.find((m) => m.id === 'leg_sc_2');
  assert.equal(att2Merged?.score, 90);
  assert.equal(att2Merged?.studentName, 'Sari Legacy');

  const summaries = summarizeExamAttempts(merged, 'highest');
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].attemptsCount, 2);
  assert.equal(summaries[0].selectedResult.score, 90);
});
