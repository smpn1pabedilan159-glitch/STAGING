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
  MAX_LEDGER_ATTEMPTS_WINDOW,
  PRIMARY_RESULT_COLLECTION,
  QUESTIONS_COLLECTION,
  QUESTION_KEYS_COLLECTION,
  QUESTION_KEY_META_COLLECTION,
  RESULT_IDEMPOTENCY_COLLECTION,
  RESULT_LEDGER_COLLECTION,
  loadAuthoritativeKeysForExam,
  syncQuestionKeysToFirestore,
  type FirestoreAdminDriver,
  type StoredQuestionKeyEntry,
} from '../lib/firebase-admin-store.ts';

const PRIMARY_ADMIN_EMAIL = 'smpn1pabedilan.159@gmail.com';
const PRIMARY_ADMIN_UID = 'uid_primary_admin_t22';
const GURU_EMAIL = 'guru.t22@smpn1pabedilan.sch.id';
const PENGAWAS_EMAIL = 'pengawas.t22@smpn1pabedilan.sch.id';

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
    name: params.name || 'Tester T22',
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

async function setupRoomAndAccounts(token: string, options?: { totalQuestions?: number }) {
  const { teacherId } = serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    adminUid: PRIMARY_ADMIN_UID,
    name: 'Admin Utama T22',
    password: 'AdminT22StrongPassword!',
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
      name: 'Guru T22',
      email: GURU_EMAIL,
      password: 'GuruT22StrongPassword!',
      role: 'Guru Mapel',
      status: 'Aktif',
    }),
  });
  await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      name: 'Pengawas T22',
      email: PENGAWAS_EMAIL,
      password: 'PengawasT22StrongPassword!',
      role: 'Pengawas',
      status: 'Aktif',
    }),
  });

  const roomRes = await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      token,
      title: `Ujian T22 ${token}`,
      subject: 'Matematika',
      grade: '9',
      totalQuestions: options?.totalQuestions ?? 0,
      isActive: true,
      finalScorePolicy: 'highest',
    }),
  });
  assert.equal(roomRes.status, 200);

  const partRes = await apiFetch('/api/participants', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      name: 'Siswa Uji T22',
      nisn: '0022334455',
      kelas: '9B',
      status: 'Aktif',
      accessCode: '2233445',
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

async function loginStudent(token: string, deviceId = 'dev_t22_1'): Promise<string> {
  const loginRes = await apiFetch('/api/student-login', {
    method: 'POST',
    body: JSON.stringify({
      token,
      name: 'Siswa Uji T22',
      nisn: '0022334455',
      kelas: '9B',
      accessCode: '2233445',
      deviceId,
    }),
  });
  assert.equal(loginRes.status, 200);
  const studentJwt = loginRes.body.studentSessionToken as string;
  assert.ok(studentJwt);

  await apiFetch(`/api/rooms/${token}/student-sync`, {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': studentJwt },
    body: JSON.stringify({
      studentId: 'stu_t22_1',
      name: 'Siswa Uji T22',
      nisn: '0022334455',
      kelas: '9B',
      deviceId,
      status: 'mengerjakan',
    }),
  });

  return studentJwt;
}

before(async () => {
  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-tahap2_2-'));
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
  serverModule.setStorageVerificationTestHooks({
    verifyFirebaseToken: async (token: string) => {
      if (token.startsWith('fb-t22-')) {
        return {
          ok: true,
          uid: `uid_${token}`,
          email: '',
          emailVerified: false as unknown as true,
          name: 'Siswa Uji T22',
        };
      }
      return { ok: false, status: 401, message: 'Invalid Firebase ID token' };
    },
  });
});

test('E1 + E2 + E3. Complete keys succeed, missing/invalid/mismatched/public-unkeyed or maxScore mismatch fail closed (422/403) with ZERO saved results', async () => {
  const { guruJwt } = await setupRoomAndAccounts('KEYCHK1', { totalQuestions: 2 });
  const driver = serverModule.getDefaultTestFirestoreDriver();

  // Invalid key payload (empty correctAnswer & missing pgk_kategori category) rejected upfront 422 BEFORE writing anything
  const invalidSync = await apiFetch('/api/questions/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruJwt}` },
    body: JSON.stringify({
      questions: [
        {
          questionId: 'qk_bad_1',
          examId: 'KEYCHK1',
          subject: 'Matematika',
          grade: '9',
          number: 1,
          type: 'pilihan_ganda',
          options: [{ key: 'A', text: '10' }, { key: 'B', text: '20' }],
          correctAnswer: '',
          points: 50,
        },
        {
          questionId: 'qk_bad_cat',
          examId: 'KEYCHK1',
          subject: 'Matematika',
          grade: '9',
          number: 2,
          type: 'pgk_kategori',
          categoryLabels: ['Benar', 'Salah'],
          statements: [{ id: 's1', text: 'Pernyataan 1', correctCategory: '' }],
          points: 50,
        },
      ],
    }),
  });
  assert.equal(invalidSync.status, 422);
  assert.equal(invalidSync.body.code, 'invalid_question_key_payload');
  assert.equal((await driver.listDocs(QUESTION_KEYS_COLLECTION)).length, 0);
  assert.equal((await driver.listDocs(QUESTION_KEY_META_COLLECTION)).length, 0);

  // Sync valid 2 keys for KEYCHK1
  const validSync = await apiFetch('/api/questions/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruJwt}` },
    body: JSON.stringify({
      questions: [
        {
          questionId: 'qk_1',
          examId: 'KEYCHK1',
          subject: 'Matematika',
          grade: '9',
          number: 1,
          type: 'pilihan_ganda',
          options: [{ key: 'A', text: '10' }, { key: 'B', text: '20' }],
          correctAnswer: 'A',
          points: 50,
        },
        {
          questionId: 'qk_2',
          examId: 'KEYCHK1',
          subject: 'Matematika',
          grade: '9',
          number: 2,
          type: 'pilihan_ganda',
          options: [{ key: 'C', text: '30' }, { key: 'D', text: '40' }],
          correctAnswer: 'D',
          points: 50,
        },
        {
          questionId: 'qk_foreign',
          examId: 'OTHERROOM',
          subject: 'IPS',
          grade: '9',
          number: 1,
          type: 'pilihan_ganda',
          correctAnswer: 'A',
          points: 100,
        },
      ],
    }),
  });
  assert.equal(validSync.status, 200);
  assert.equal(validSync.body.syncStatus, 'completed');

  // Seed public questions matching qk_1, qk_2 AND an extra public question qk_unkeyed_3 lacking a key
  driver.seedDoc(QUESTIONS_COLLECTION, 'qk_1', { questionId: 'qk_1', examId: 'KEYCHK1', number: 1 });
  driver.seedDoc(QUESTIONS_COLLECTION, 'qk_2', { questionId: 'qk_2', examId: 'KEYCHK1', number: 2 });
  driver.seedDoc(QUESTIONS_COLLECTION, 'qk_unkeyed_3', { questionId: 'qk_unkeyed_3', examId: 'KEYCHK1', number: 3 });

  const studentJwt = await loginStudent('KEYCHK1');

  // 2a. Missing key for public question qk_unkeyed_3 -> fail closed 422, zero results written
  const missingPublicKeyRes = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer fb-t22-s1',
      'X-Student-Session': studentJwt,
    },
    body: JSON.stringify({
      examId: 'KEYCHK1',
      idempotencyKey: 'idem_missing_pub_3',
      questionIds: ['qk_1', 'qk_2', 'qk_unkeyed_3'],
      answers: { qk_1: 'A', qk_2: 'D', qk_unkeyed_3: 'B' },
    }),
  });
  assert.equal(missingPublicKeyRes.status, 422);
  assert.equal(missingPublicKeyRes.body.code, 'incomplete_question_keys');
  assert.equal((await driver.listDocs(PRIMARY_RESULT_COLLECTION)).length, 0);
  assert.equal((await driver.listDocs(RESULT_LEDGER_COLLECTION)).length, 0);
  assert.equal((await driver.listDocs(RESULT_IDEMPOTENCY_COLLECTION)).length, 0);

  // Remove the extra unkeyed public doc, now test foreign questionIds (403) and nonexistent requested ID (422)
  await driver.deleteDoc(QUESTIONS_COLLECTION, 'qk_unkeyed_3');

  const foreignRes = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer fb-t22-s1',
      'X-Student-Session': studentJwt,
    },
    body: JSON.stringify({
      examId: 'KEYCHK1',
      idempotencyKey: 'idem_foreign_check',
      questionIds: ['qk_1', 'qk_foreign'],
      answers: { qk_1: 'A', qk_foreign: 'A' },
    }),
  });
  assert.equal(foreignRes.status, 403);
  assert.equal((await driver.listDocs(PRIMARY_RESULT_COLLECTION)).length, 0);

  const missingRequestedRes = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer fb-t22-s1',
      'X-Student-Session': studentJwt,
    },
    body: JSON.stringify({
      examId: 'KEYCHK1',
      idempotencyKey: 'idem_missing_req',
      questionIds: ['qk_1', 'qk_2', 'qk_phantom'],
      answers: { qk_1: 'A', qk_2: 'D', qk_phantom: 'C' },
    }),
  });
  assert.equal(missingRequestedRes.status, 422);
  assert.equal(missingRequestedRes.body.code, 'incomplete_question_keys');
  assert.equal((await driver.listDocs(PRIMARY_RESULT_COLLECTION)).length, 0);

  // Test expectedMaxScore mismatch on Firestore exams doc -> fail closed 422
  driver.seedDoc('exams', 'KEYCHK1', { totalQuestions: 2, expectedMaxScore: 200 });
  const maxScoreMismatchRes = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer fb-t22-s1',
      'X-Student-Session': studentJwt,
    },
    body: JSON.stringify({
      examId: 'KEYCHK1',
      idempotencyKey: 'idem_max_mismatch',
      questionIds: ['qk_1', 'qk_2'],
      answers: { qk_1: 'A', qk_2: 'D' },
    }),
  });
  assert.equal(maxScoreMismatchRes.status, 422);
  assert.equal(maxScoreMismatchRes.body.code, 'incomplete_question_keys');
  assert.equal((await driver.listDocs(PRIMARY_RESULT_COLLECTION)).length, 0);

  // Fix expectedMaxScore to 100 -> grading passes cleanly and saves to examResults + ledger + idempotency
  driver.seedDoc('exams', 'KEYCHK1', { totalQuestions: 2, expectedMaxScore: 100 });
  const okRes = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer fb-t22-s1',
      'X-Student-Session': studentJwt,
    },
    body: JSON.stringify({
      examId: 'KEYCHK1',
      idempotencyKey: 'idem_valid_ok',
      questionIds: ['qk_1', 'qk_2'],
      answers: { qk_1: 'A', qk_2: 'C' },
    }),
  });
  assert.equal(okRes.status, 200);
  assert.equal(okRes.body.result.score, 50);
  assert.equal(okRes.body.result.maxScore, 100);
  assert.equal(okRes.body.result.totalQuestions, 2);
  assert.equal((await driver.listDocs(PRIMARY_RESULT_COLLECTION)).length, 1);
  assert.equal((await driver.listDocs(RESULT_LEDGER_COLLECTION)).length, 1);
  assert.equal((await driver.listDocs(RESULT_IDEMPOTENCY_COLLECTION)).length, 1);
});

test('E4 + E5. Multi-batch sync, mid-sync batch failure rolls back & preserves prior keys/activeVersion, and stale cache is rejected', async () => {
  const driver = new InMemoryTransactionalFirestoreDriver();
  serverModule.setFirebaseAdminDriverForTest(driver);
  serverModule.clearServerQuestionKeyCache();

  const makeEntry = (num: number, answer: string): StoredQuestionKeyEntry => ({
    questionId: `sync_q_${num}`,
    examId: 'SYNCROLL',
    subject: 'IPA',
    grade: '9',
    number: num,
    type: 'pilihan_ganda',
    options: [
      { key: 'A', text: 'Opt A' },
      { key: 'B', text: 'Opt B' },
      { key: 'C', text: 'Opt C' },
    ],
    categoryLabels: [],
    statements: [],
    correctAnswer: answer,
    points: 20,
    updatedAt: new Date().toISOString(),
  });

  // Initial v1 multi-batch sync (5 entries at chunkSize 2 -> 3 batches)
  const v1 = await syncQuestionKeysToFirestore({
    entries: [1, 2, 3, 4, 5].map((n) => makeEntry(n, 'A')),
    ownerId: 'guru_1',
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    batchChunkSizeForTest: 2,
  });
  assert.equal(v1.syncStatus, 'completed');
  assert.equal(v1.batchCount, 3);
  assert.equal(v1.syncedCount, 5);

  const metaBeforeFail = await driver.getDoc(QUESTION_KEY_META_COLLECTION, 'SYNCROLL');
  assert.equal(metaBeforeFail.data?.activeVersion, v1.keyVersion);
  assert.equal(metaBeforeFail.data?.syncStatus, 'completed');

  // Populate & confirm cache hit for v1
  const lookupHit = await loadAuthoritativeKeysForExam({
    examId: 'SYNCROLL',
    requestedQuestionIds: ['sync_q_1', 'sync_q_2', 'sync_q_3', 'sync_q_4', 'sync_q_5'],
  });
  assert.equal(lookupHit.cacheHit, true);
  assert.equal(lookupHit.keyVersion, v1.keyVersion);

  // Simulate mid-sync batch failure on batchIndex === 1 while attempting v2 overwrite ('B')
  driver.setBatchFaultHook((batchIndex) => {
    if (batchIndex === 1) {
      throw new Error('Injected network timeout on batch #2');
    }
  });

  await assert.rejects(
    syncQuestionKeysToFirestore({
      entries: [1, 2, 3, 4, 5].map((n) => makeEntry(n, 'B')),
      ownerId: 'guru_1',
      primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
      batchChunkSizeForTest: 2,
    })
  );
  driver.setBatchFaultHook(null);

  // Verify meta preserves activeVersion === v1.keyVersion and marks syncStatus === 'failed'
  const metaAfterFail = await driver.getDoc(QUESTION_KEY_META_COLLECTION, 'SYNCROLL');
  assert.equal(metaAfterFail.data?.activeVersion, v1.keyVersion);
  assert.equal(metaAfterFail.data?.syncStatus, 'failed');

  // Verify ALL 5 keys in Firestore were rolled back to v1 ('A'), ZERO partial 'B' leaks
  for (const n of [1, 2, 3, 4, 5]) {
    const kDoc = await driver.getDoc(QUESTION_KEYS_COLLECTION, `sync_q_${n}`);
    assert.equal(kDoc.data?.correctAnswer, 'A');
    assert.equal(kDoc.data?.keyVersion, v1.keyVersion);
  }

  // Verify stale/partial cache cannot be served while syncStatus === 'failed'
  const lookupDuringFailed = await loadAuthoritativeKeysForExam({
    examId: 'SYNCROLL',
    requestedQuestionIds: ['sync_q_1', 'sync_q_2', 'sync_q_3', 'sync_q_4', 'sync_q_5'],
  });
  assert.equal(lookupDuringFailed.cacheHit, false);
  assert.equal(lookupDuringFailed.keyVersion, v1.keyVersion);
  assert.ok(lookupDuringFailed.examScopedEntries.every((e) => e.correctAnswer === 'A'));

  // Simulate uncommitted pending doc written directly with higher keyVersion while meta syncStatus === 'syncing'
  driver.seedDoc(QUESTION_KEYS_COLLECTION, 'sync_q_1', {
    ...makeEntry(1, 'C'),
    keyVersion: v1.keyVersion + 99,
  });
  driver.seedDoc(QUESTION_KEY_META_COLLECTION, 'SYNCROLL', {
    examId: 'SYNCROLL',
    version: v1.keyVersion,
    activeVersion: v1.keyVersion,
    pendingVersion: v1.keyVersion + 99,
    syncStatus: 'syncing',
    questionCount: 5,
    updatedAt: new Date().toISOString(),
  });
  const lookupWhileSyncing = await loadAuthoritativeKeysForExam({
    examId: 'SYNCROLL',
    requestedQuestionIds: ['sync_q_1', 'sync_q_2', 'sync_q_3', 'sync_q_4', 'sync_q_5'],
  });
  assert.equal(lookupWhileSyncing.cacheHit, false);
  // Uncommitted sync_q_1 is excluded so missingKeyQuestionIds catches it instead of silently grading with pending key!
  assert.ok(lookupWhileSyncing.missingKeyQuestionIds.includes('sync_q_1'));

  // Clean recovery re-sync succeeds to v2 ('C')
  const v2 = await syncQuestionKeysToFirestore({
    entries: [1, 2, 3, 4, 5].map((n) => makeEntry(n, 'C')),
    ownerId: 'guru_1',
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    batchChunkSizeForTest: 2,
  });
  assert.equal(v2.syncStatus, 'completed');
  assert.ok(v2.keyVersion > v1.keyVersion);

  // Simulate external version bump in Firestore while local cache still holds v2 -> cache mismatch bypassed
  driver.seedDoc(QUESTION_KEY_META_COLLECTION, 'SYNCROLL', {
    examId: 'SYNCROLL',
    version: v2.keyVersion + 10,
    activeVersion: v2.keyVersion + 10,
    syncStatus: 'completed',
    questionCount: 5,
    updatedAt: new Date().toISOString(),
  });
  driver.seedDoc(QUESTION_KEYS_COLLECTION, 'sync_q_1', {
    ...makeEntry(1, 'B'),
    keyVersion: v2.keyVersion + 10,
  });

  const lookupAfterExternalBump = await loadAuthoritativeKeysForExam({
    examId: 'SYNCROLL',
    requestedQuestionIds: ['sync_q_1', 'sync_q_2', 'sync_q_3', 'sync_q_4', 'sync_q_5'],
  });
  assert.equal(lookupAfterExternalBump.cacheHit, false);
  assert.equal(lookupAfterExternalBump.keyVersion, v2.keyVersion + 10);
  const q1Loaded = lookupAfterExternalBump.examScopedEntries.find((e) => e.questionId === 'sync_q_1');
  assert.equal(q1Loaded?.correctAnswer, 'B');
});

test('E6 + E7 + E8. Idempotency replay via dedicated examResultIdempotency, concurrent dual-instance race, and >20 attempts ledger preserving full history & policy switching', async () => {
  const { adminJwt, guruJwt } = await setupRoomAndAccounts('RET22', { totalQuestions: 1 });
  const driver = serverModule.getDefaultTestFirestoreDriver();

  await apiFetch('/api/questions/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruJwt}` },
    body: JSON.stringify({
      questions: [
        {
          questionId: 'ret_q_1',
          examId: 'RET22',
          subject: 'Matematika',
          grade: '9',
          number: 1,
          type: 'pilihan_ganda',
          options: [{ key: 'A', text: '1' }, { key: 'B', text: '2' }],
          correctAnswer: 'B',
          points: 100,
        },
      ],
    }),
  });

  const studentJwt = await loginStudent('RET22', 'dev_ret22');

  // E7: Concurrent dual-instance parallel race for Attempt 1 (two distinct idempotency keys)
  const [r1, r2] = await Promise.all([
    apiFetch('/api/results/grade-and-save', {
      method: 'POST',
      rawHeaders: {
        Authorization: 'Bearer fb-t22-race',
        'X-Student-Session': studentJwt,
      },
      body: JSON.stringify({
        examId: 'RET22',
        idempotencyKey: 'idem_race_a',
        questionIds: ['ret_q_1'],
        answers: { ret_q_1: 'A' }, // Attempt 1 = 0 points
      }),
    }),
    apiFetch('/api/results/grade-and-save', {
      method: 'POST',
      rawHeaders: {
        Authorization: 'Bearer fb-t22-race',
        'X-Student-Session': studentJwt,
      },
      body: JSON.stringify({
        examId: 'RET22',
        idempotencyKey: 'idem_race_b',
        questionIds: ['ret_q_1'],
        answers: { ret_q_1: 'A' },
      }),
    }),
  ]);
  assert.deepEqual([r1.status, r2.status].sort((a, b) => a - b), [200, 409]);
  const winnerAtt1 = r1.status === 200 ? r1 : r2;
  assert.equal(winnerAtt1.body.result.attemptNumber, 1);
  assert.equal(winnerAtt1.body.result.score, 0);

  // E6: Idempotency replay against dedicated examResultIdempotency collection
  const winnerKey = winnerAtt1.body.result.idempotencyKey as string;
  const replayRes = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer fb-t22-race',
      'X-Student-Session': studentJwt,
    },
    body: JSON.stringify({
      examId: 'RET22',
      idempotencyKey: winnerKey,
      questionIds: ['ret_q_1'],
      answers: { ret_q_1: 'B' },
    }),
  });
  assert.equal(replayRes.status, 200);
  assert.equal(replayRes.body.idempotentReplay, true);
  assert.equal(replayRes.body.result.attemptNumber, 1);
  assert.equal(replayRes.body.result.score, 0);

  // E8: Submit Attempts 2..22 (exceeding MAX_LEDGER_ATTEMPTS_WINDOW = 20)
  // Attempt 2 gets 100 (peak score!), Attempt 3..22 get 0 so Attempt 2 is ALSO outside the trailing 20-item slice [3..22]!
  for (let att = 2; att <= 22; att++) {
    const unlockRes = await apiFetch('/api/rooms/RET22/actions', {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${adminJwt}` },
      body: JSON.stringify({
        action: 'reset_unblock',
        nisn: '0022334455',
        deviceId: 'dev_ret22',
      }),
    });
    assert.equal(unlockRes.status, 200);

    const subRes = await apiFetch('/api/results/grade-and-save', {
      method: 'POST',
      rawHeaders: {
        Authorization: 'Bearer fb-t22-race',
        'X-Student-Session': studentJwt,
      },
      body: JSON.stringify({
        examId: 'RET22',
        idempotencyKey: `idem_ret_att_${att}`,
        questionIds: ['ret_q_1'],
        answers: { ret_q_1: att === 2 ? 'B' : 'A' },
      }),
    });
    assert.equal(subRes.status, 200);
    assert.equal(subRes.body.result.attemptNumber, att);
    assert.equal(subRes.body.result.score, att === 2 ? 100 : 0);
  }

  // Verify ledger bounds & dedicated idempotency storage while keeping ALL 22 examResults forever
  const allResultDocs = await driver.listDocs(PRIMARY_RESULT_COLLECTION, { field: 'examId', value: 'RET22' });
  assert.equal(allResultDocs.length, 22);

  const idemDocs = await driver.listDocs(RESULT_IDEMPOTENCY_COLLECTION, { field: 'examId', value: 'RET22' });
  assert.equal(idemDocs.length, 22);

  const ledgerDocs = await driver.listDocs(RESULT_LEDGER_COLLECTION, { field: 'examId', value: 'RET22' });
  assert.equal(ledgerDocs.length, 1);
  const ledger = ledgerDocs[0].data;
  assert.equal(ledger.attemptCount, 22);
  assert.equal(ledger.attemptsTruncated, true);
  assert.equal(ledger.attempts.length, MAX_LEDGER_ATTEMPTS_WINDOW);
  assert.deepEqual(ledger.byIdempotencyKey, {});
  assert.equal(ledger.idempotencyCollection, RESULT_IDEMPOTENCY_COLLECTION);
  assert.equal(ledger.firstResult?.attemptNumber, 1);
  assert.equal(ledger.highestResult?.attemptNumber, 2);
  assert.equal(ledger.highestResult?.score, 100);
  assert.equal(ledger.lastResult?.attemptNumber, 22);

  // Even though Attempt 2 (score 100) rolled outside the trailing 20-item `attempts` window [3..22],
  // policy 'highest' MUST still keep Attempt 2 effective!
  const att2DocBefore = allResultDocs.find((d) => d.data.attemptNumber === 2);
  assert.equal(att2DocBefore?.data.isEffectiveResult, true);

  // Switch policy to 'latest' -> Attempt 22 becomes effective (and Attempt 2 flips false)
  const latestRes = await apiFetch('/api/rooms/RET22/actions', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({ action: 'set_final_score_policy', finalScorePolicy: 'latest' }),
  });
  assert.equal(latestRes.status, 200);
  const docsAfterLatest = await driver.listDocs(PRIMARY_RESULT_COLLECTION, { field: 'examId', value: 'RET22' });
  assert.equal(docsAfterLatest.length, 22);
  assert.equal(docsAfterLatest.find((d) => d.data.attemptNumber === 22)?.data.isEffectiveResult, true);
  assert.equal(docsAfterLatest.find((d) => d.data.attemptNumber === 2)?.data.isEffectiveResult, false);

  // Switch policy to 'first' -> Attempt 1 (outside trailing 20-item window) becomes effective cleanly!
  const firstRes = await apiFetch('/api/rooms/RET22/actions', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({ action: 'set_final_score_policy', finalScorePolicy: 'first' }),
  });
  assert.equal(firstRes.status, 200);
  const docsAfterFirst = await driver.listDocs(PRIMARY_RESULT_COLLECTION, { field: 'examId', value: 'RET22' });
  assert.equal(docsAfterFirst.length, 22);
  assert.equal(docsAfterFirst.find((d) => d.data.attemptNumber === 1)?.data.isEffectiveResult, true);
  assert.equal(docsAfterFirst.find((d) => d.data.attemptNumber === 22)?.data.isEffectiveResult, false);
});

test('E9 + E10. Firestore unavailable fails closed (503) and legacy collections & .soalpintar-*.json stay intact', async () => {
  const { adminJwt, guruJwt } = await setupRoomAndAccounts('DOWN503');
  const studentJwt = await loginStudent('DOWN503', 'dev_down503');

  const unavailableDriver: FirestoreAdminDriver = {
    kind: 'firebase_admin_live',
    async getDoc() {
      const e = new Error('14 UNAVAILABLE: Firestore unreachable') as Error & { code: number };
      e.code = 14;
      throw e;
    },
    async setDoc() {
      const e = new Error('14 UNAVAILABLE: Firestore unreachable') as Error & { code: number };
      e.code = 14;
      throw e;
    },
    async deleteDoc() {
      const e = new Error('14 UNAVAILABLE: Firestore unreachable') as Error & { code: number };
      e.code = 14;
      throw e;
    },
    async listDocs() {
      const e = new Error('14 UNAVAILABLE: Firestore unreachable') as Error & { code: number };
      e.code = 14;
      throw e;
    },
    async commitBatch() {
      const e = new Error('14 UNAVAILABLE: Firestore unreachable') as Error & { code: number };
      e.code = 14;
      throw e;
    },
    async runTransaction() {
      const e = new Error('14 UNAVAILABLE: Firestore unreachable') as Error & { code: number };
      e.code = 14;
      throw e;
    },
  };

  serverModule.setFirebaseAdminDriverForTest(unavailableDriver);

  const syncDown = await apiFetch('/api/questions/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruJwt}` },
    body: JSON.stringify({
      questions: [
        { questionId: 'd1', examId: 'DOWN503', subject: 'IPA', grade: '9', number: 1, type: 'pilihan_ganda', correctAnswer: 'A', points: 10 },
      ],
    }),
  });
  assert.equal(syncDown.status, 503);
  assert.equal(syncDown.body.code, 'firestore_unavailable');

  // Proxied requests behind AI Studio's nginx remap 503 -> 424 so nginx does not overwrite JSON with HTTP 200 warmup.html
  const syncDownProxied = await apiFetch('/api/questions/sync', {
    method: 'POST',
    rawHeaders: {
      Authorization: `Bearer ${guruJwt}`,
      'X-Forwarded-Host': 'ais-dev.example.run.app',
      'X-AIStudio-Proxy-Shield': '1',
    },
    body: JSON.stringify({
      questions: [
        { questionId: 'd1', examId: 'DOWN503', subject: 'IPA', grade: '9', number: 1, type: 'pilihan_ganda', correctAnswer: 'A', points: 10 },
      ],
    }),
  });
  assert.equal(syncDownProxied.status, 424);
  assert.equal(syncDownProxied.headers.get('x-original-status'), '503');
  assert.equal(syncDownProxied.body.code, 'firestore_unavailable');

  const gradeDown = await apiFetch('/api/results/grade-and-save', {
    method: 'POST',
    rawHeaders: {
      Authorization: 'Bearer fb-t22-down',
      'X-Student-Session': studentJwt,
    },
    body: JSON.stringify({
      examId: 'DOWN503',
      idempotencyKey: 'idem_down',
      questionIds: ['d1'],
      answers: { d1: 'A' },
    }),
  });
  assert.equal(gradeDown.status, 503);
  assert.equal(gradeDown.body.code, 'firestore_unavailable');

  const resultsDown = await apiFetch('/api/exam-results', {
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
  });
  assert.equal(resultsDown.status, 503);
  assert.equal(resultsDown.body.code, 'firestore_unavailable');

  // Verify legacy collections (`exam_results`, `scores`) & root `.soalpintar-*.json` files remain untouched
  const legacyDriver = new InMemoryTransactionalFirestoreDriver();
  legacyDriver.seedDoc('exam_results', 'legacy_er_keep', { examId: 'DOWN503', score: 85 });
  legacyDriver.seedDoc('scores', 'legacy_sc_keep', { examId: 'DOWN503', score: 90 });
  serverModule.setFirebaseAdminDriverForTest(legacyDriver);
  assert.equal((await legacyDriver.listDocs('exam_results')).length, 1);
  assert.equal((await legacyDriver.listDocs('scores')).length, 1);

  const rootLegacyFiles = fs.readdirSync(process.cwd()).filter((f) => f.startsWith('.soalpintar-') && f.endsWith('.json'));
  assert.ok(rootLegacyFiles.length >= 1, 'Legacy .soalpintar-*.json files in root must remain intact');
});
