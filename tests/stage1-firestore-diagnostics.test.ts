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
  FirestoreStoreError,
  InMemoryTransactionalFirestoreDriver,
  QUESTION_KEYS_COLLECTION,
  QUESTION_KEY_META_COLLECTION,
  getAdminFirestoreInstance,
  getAdminRuntimeDiagnostics,
  getResolvedFirebaseConfig,
  maskDiagnosticDocId,
  resetAdminFirestoreCacheForTest,
  sanitizeDiagnosticErrorMessage,
  syncQuestionKeysToFirestore,
  type BatchWriteOp,
  type FirestoreAdminDriver,
  type StoredQuestionKeyEntry,
} from '../lib/firebase-admin-store.ts';

const PRIMARY_ADMIN_EMAIL = 'smpn1pabedilan.159@gmail.com';
const PRIMARY_ADMIN_UID = 'uid_primary_admin_s1';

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

async function mintAdminJwt(sub: string) {
  return new SignJWT({
    sub,
    email: PRIMARY_ADMIN_EMAIL,
    name: 'Admin Stage 1',
    role: 'Admin Sekolah',
    tokenVersion: 1,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime('2h')
    .sign(getTeacherJwtSecret());
}

function makeSampleEntry(num = 1, examId = 'DIAG1'): StoredQuestionKeyEntry {
  return {
    questionId: `diag_q_${num}_secretStudentRef`,
    ...(examId ? { examId } : {}),
    subject: 'IPA',
    grade: '9',
    number: num,
    type: 'pilihan_ganda',
    options: [
      { key: 'A', text: 'Pilihan A' },
      { key: 'B', text: 'Pilihan B' },
    ],
    categoryLabels: [],
    statements: [],
    correctAnswer: 'A',
    points: 20,
    updatedAt: new Date().toISOString(),
  };
}

before(async () => {
  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-stage1-diag-'));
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
  resetAdminFirestoreCacheForTest();
});

test('S1-1. Exact operationLabel tagging across all stages of syncQuestionKeysToFirestore()', async () => {
  type StageSpec = {
    expectedLabel: string;
    expectedCollection: string;
    matchCall: (op: string, col: string, docId?: string, data?: Record<string, unknown>) => boolean;
    setupEntries?: StoredQuestionKeyEntry[];
  };

  const stages: StageSpec[] = [
    {
      expectedLabel: 'READ_QUESTION_KEY_META',
      expectedCollection: QUESTION_KEY_META_COLLECTION,
      matchCall: (op, col, docId) => op === 'getDoc' && col === QUESTION_KEY_META_COLLECTION && docId === 'DIAG1',
    },
    {
      expectedLabel: 'READ_GLOBAL_META',
      expectedCollection: QUESTION_KEY_META_COLLECTION,
      matchCall: (op, col, docId) => op === 'getDoc' && col === QUESTION_KEY_META_COLLECTION && docId === '__GLOBAL__',
    },
    {
      expectedLabel: 'READ_EXISTING_QUESTION_KEY',
      expectedCollection: QUESTION_KEYS_COLLECTION,
      matchCall: (op, col, docId) => op === 'getDoc' && col === QUESTION_KEYS_COLLECTION && docId === 'diag_q_1_secretStudentRef',
    },
    {
      expectedLabel: 'WRITE_SYNCING_META',
      expectedCollection: QUESTION_KEY_META_COLLECTION,
      matchCall: (op, col, docId, data) =>
        op === 'setDoc' && col === QUESTION_KEY_META_COLLECTION && docId === 'DIAG1' && data?.syncStatus === 'syncing',
    },
    {
      expectedLabel: 'BATCH_WRITE_QUESTION_KEYS',
      expectedCollection: QUESTION_KEYS_COLLECTION,
      matchCall: (op, col) => op === 'commitBatch' && col === QUESTION_KEYS_COLLECTION,
    },
    {
      expectedLabel: 'VERIFY_QUESTION_KEY',
      expectedCollection: QUESTION_KEYS_COLLECTION,
      // Second getDoc on questionKeys happens during post-batch verification
      matchCall: (() => {
        let seen = 0;
        return (op: string, col: string) => {
          if (op === 'getDoc' && col === QUESTION_KEYS_COLLECTION) {
            seen += 1;
            return seen === 2;
          }
          return false;
        };
      })(),
    },
    {
      expectedLabel: 'LIST_QUESTION_KEYS',
      expectedCollection: QUESTION_KEYS_COLLECTION,
      matchCall: (op, col) => op === 'listDocs' && col === QUESTION_KEYS_COLLECTION,
    },
    {
      expectedLabel: 'PUBLISH_COMPLETED_META',
      expectedCollection: QUESTION_KEY_META_COLLECTION,
      matchCall: (op, col, docId, data) =>
        op === 'setDoc' && col === QUESTION_KEY_META_COLLECTION && docId === 'DIAG1' && data?.syncStatus === 'completed',
    },
    {
      expectedLabel: 'PUBLISH_GLOBAL_META',
      expectedCollection: QUESTION_KEY_META_COLLECTION,
      matchCall: (op, col, docId, data) =>
        op === 'setDoc' && col === QUESTION_KEY_META_COLLECTION && docId === '__GLOBAL__' && data?.syncStatus === 'completed',
    },
  ];

  for (const stage of stages) {
    const baseDriver = new InMemoryTransactionalFirestoreDriver();
    const makeFaultError = () => {
      const err = new Error(`7 PERMISSION_DENIED: Denied at ${stage.expectedLabel}`) as Error & {
        code: number;
        reason: string;
      };
      err.code = 7;
      err.reason = 'IAM_OR_API_DENIED_TEST';
      return err;
    };

    const spyDriver: FirestoreAdminDriver = {
      kind: 'firebase_admin_live',
      async getDoc(col, docId) {
        if (stage.matchCall('getDoc', col, docId)) throw makeFaultError();
        return baseDriver.getDoc(col, docId);
      },
      async setDoc(col, docId, data, opts) {
        if (stage.matchCall('setDoc', col, docId, data)) throw makeFaultError();
        return baseDriver.setDoc(col, docId, data, opts);
      },
      async deleteDoc(col, docId) {
        return baseDriver.deleteDoc(col, docId);
      },
      async listDocs(col, filter) {
        if (stage.matchCall('listDocs', col)) throw makeFaultError();
        return baseDriver.listDocs(col, filter);
      },
      async runTransaction(fn) {
        return baseDriver.runTransaction(fn);
      },
      async commitBatch(ops: BatchWriteOp[], options) {
        if (stage.matchCall('commitBatch', ops[0]?.collectionName || QUESTION_KEYS_COLLECTION)) {
          throw makeFaultError();
        }
        return baseDriver.commitBatch(ops, options);
      },
    };

    serverModule.setFirebaseAdminDriverForTest(spyDriver);
    serverModule.clearServerQuestionKeyCache();

    let caught: unknown;
    try {
      await syncQuestionKeysToFirestore({
        entries: stage.setupEntries || [makeSampleEntry(1, 'DIAG1')],
        ownerId: 'owner_s1',
        primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
      });
    } catch (e) {
      caught = e;
    }

    assert.ok(caught instanceof FirestoreStoreError, `Expected FirestoreStoreError at ${stage.expectedLabel}`);
    assert.equal(caught.code, 'firestore_permission_denied');
    assert.equal(caught.httpStatus, 503);
    assert.equal(caught.details?.operationLabel, stage.expectedLabel);
    assert.equal(caught.details?.collectionName, stage.expectedCollection);
    assert.equal(caught.details?.originalCode, '7 (PERMISSION_DENIED)');
    assert.equal(caught.details?.rawCode, 7);
    assert.equal(caught.details?.projectId, 'gentle-magpie-mmn89');
    assert.equal(
      caught.details?.databaseId,
      'ai-studio-cbtspensapa159-9cc05ac8-70fe-445d-bd90-b86f9b81ce5f'
    );
    assert.equal(
      caught.message.includes('Pastikan izin IAM Cloud Datastore User (roles/datastore.user)'),
      false,
      'mapAdminError MUST NOT emit the old generic roles/datastore.user blame message'
    );
    assert.ok(
      caught.message.includes(stage.expectedLabel),
      `Error message must mention failing operationLabel ${stage.expectedLabel}`
    );
  }
});

test('S1-2. Diagnostic logging redacts secrets/tokens/PII/answer keys and logs ROLLBACK_QUESTION_KEYS + WRITE_FAILED_META on secondary failures', async () => {
  const capturedLogs: string[] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => {
    capturedLogs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  };

  try {
    const prevKRev = process.env.K_REVISION;
    process.env.K_REVISION = 'cbtspensapa-159-00005-vpk';

    const baseDriver = new InMemoryTransactionalFirestoreDriver();
    const failingDriver: FirestoreAdminDriver = {
      kind: 'firebase_admin_live',
      getDoc: (col, id) => baseDriver.getDoc(col, id),
      async setDoc(col, id, data, opts) {
        if (col === QUESTION_KEY_META_COLLECTION && data?.syncStatus === 'failed') {
          const e = new Error('7 PERMISSION_DENIED during failed meta write') as Error & { code: number };
          e.code = 7;
          throw e;
        }
        return baseDriver.setDoc(col, id, data, opts);
      },
      deleteDoc: (col, id) => baseDriver.deleteDoc(col, id),
      listDocs: (col, f) => baseDriver.listDocs(col, f),
      runTransaction: (fn) => baseDriver.runTransaction(fn),
      async commitBatch() {
        const fakeSecret = 'AIzaSyFakeKey1234567890abcdefghijklmno';
        const fakeJwt = 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.signaturexyz';
        const e = new Error(
          `7 PERMISSION_DENIED: ${fakeSecret} ${fakeJwt} cookie=session_abc correctAnswer=D password=topsecret`
        ) as Error & { code: number };
        e.code = 7;
        throw e;
      },
    };

    serverModule.setFirebaseAdminDriverForTest(failingDriver);

    let caught: unknown;
    try {
      await syncQuestionKeysToFirestore({
        entries: [makeSampleEntry(1, 'DIAG2')],
        ownerId: 'owner_s1',
        primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
      });
    } catch (e) {
      caught = e;
    }

    assert.ok(caught instanceof FirestoreStoreError);
    assert.equal(caught.details?.operationLabel, 'BATCH_WRITE_QUESTION_KEYS');
    assert.equal(caught.details?.cloudRunRevision, 'cbtspensapa-159-00005-vpk');

    const diagLines = capturedLogs.filter((l) => l.includes('[FirestoreAdminDiagnostic]'));
    assert.ok(diagLines.length >= 3, 'Expected primary, rollback, and failed-meta diagnostic logs');

    const joined = diagLines.join('\n');
    assert.ok(joined.includes('"operationLabel":"BATCH_WRITE_QUESTION_KEYS"'));
    assert.ok(joined.includes('"operationLabel":"ROLLBACK_QUESTION_KEYS"'));
    assert.ok(joined.includes('"operationLabel":"WRITE_FAILED_META"'));
    assert.ok(joined.includes('"cloudRunRevision":"cbtspensapa-159-00005-vpk"'));
    assert.ok(joined.includes('"originalCode":"7 (PERMISSION_DENIED)"'));

    // Strictly verify NO secrets, raw docIds, cookies, JWTs, or answer keys leaked
    assert.equal(joined.includes('AIzaSyFakeKey'), false);
    assert.equal(joined.includes('eyJhbGciOiJIUzI1NiJ9'), false);
    assert.equal(joined.includes('session_abc'), false);
    assert.equal(joined.includes('topsecret'), false);
    assert.equal(joined.includes('correctAnswer=D'), false);
    assert.equal(joined.includes('diag_q_1_secretStudentRef'), false);

    assert.ok(maskDiagnosticDocId('diag_q_1_secretStudentRef').includes('***'));
    assert.equal(
      sanitizeDiagnosticErrorMessage('Bearer eyJhbGciOiJIUzI1NiJ9.payload123.sig123 AIzaSySecret123456789012345'),
      'Bearer [REDACTED_TOKEN] [REDACTED_API_KEY]'
    );

    if (prevKRev === undefined) delete process.env.K_REVISION;
    else process.env.K_REVISION = prevKRev;
  } finally {
    console.error = origError;
  }
});

test('S1-3. Config consistency, ADC diagnostics, and singleton cache invalidation (never exposing apiKey)', () => {
  const prevProj = process.env.FIREBASE_PROJECT_ID;
  const prevDb = process.env.FIREBASE_DATABASE_ID;
  const prevGac = process.env.GOOGLE_APPLICATION_CREDENTIALS;

  try {
    delete process.env.FIREBASE_PROJECT_ID;
    delete process.env.FIREBASE_DATABASE_ID;
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    resetAdminFirestoreCacheForTest();

    const baseCfg = getResolvedFirebaseConfig();
    assert.equal(baseCfg.projectId, 'gentle-magpie-mmn89');
    assert.equal(
      baseCfg.firestoreDatabaseId,
      'ai-studio-cbtspensapa159-9cc05ac8-70fe-445d-bd90-b86f9b81ce5f'
    );
    assert.equal(baseCfg.configFileFound, true);
    assert.equal(baseCfg.configSource, 'file_only');
    assert.equal(baseCfg.usingDefaultDatabaseFallback, false);

    const baseDiag = getAdminRuntimeDiagnostics();
    assert.equal(baseDiag.adcUsed, true);
    assert.equal(baseDiag.credentialMode, 'application_default_credentials');
    assert.equal(JSON.stringify(baseDiag).includes('AIzaSy'), false);

    const inst1 = getAdminFirestoreInstance();
    assert.equal(inst1.projectId, 'gentle-magpie-mmn89');
    assert.equal(
      inst1.databaseId,
      'ai-studio-cbtspensapa159-9cc05ac8-70fe-445d-bd90-b86f9b81ce5f'
    );

    // Simulate FIREBASE_DATABASE_ID env override -> mismatch warning + cache invalidation creates a distinct DB instance
    process.env.FIREBASE_DATABASE_ID = '(default)';
    const overrideCfg = getResolvedFirebaseConfig();
    assert.equal(overrideCfg.databaseIdMismatch, true);
    assert.equal(overrideCfg.usingDefaultDatabaseFallback, true);
    assert.ok(overrideCfg.mismatchWarnings.length >= 1);

    const inst2 = getAdminFirestoreInstance();
    assert.equal(inst2.databaseId, '(default)');
    assert.notEqual(inst2.db, inst1.db, 'Singleton Firestore db cache must invalidate when databaseId changes');
  } finally {
    if (prevProj === undefined) delete process.env.FIREBASE_PROJECT_ID;
    else process.env.FIREBASE_PROJECT_ID = prevProj;
    if (prevDb === undefined) delete process.env.FIREBASE_DATABASE_ID;
    else process.env.FIREBASE_DATABASE_ID = prevDb;
    if (prevGac === undefined) delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    else process.env.GOOGLE_APPLICATION_CREDENTIALS = prevGac;
    resetAdminFirestoreCacheForTest();
  }
});

test('S1-4. /api/questions/sync returns operation-specific diagnostics and /api/admin/storage-redis-status exposes safe ADC metadata', async () => {
  const { teacherId } = serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    adminUid: PRIMARY_ADMIN_UID,
    name: 'Admin Stage 1',
    password: 'AdminStage1StrongPassword!',
    allowlistEnabled: false,
  });
  const adminJwt = await mintAdminJwt(teacherId);

  const metaDeniedDriver: FirestoreAdminDriver = {
    kind: 'firebase_admin_live',
    async getDoc(col, id) {
      if (col === QUESTION_KEY_META_COLLECTION) {
        const e = new Error('7 PERMISSION_DENIED: Denied on questionKeyMeta read') as Error & { code: number };
        e.code = 7;
        throw e;
      }
      return { exists: false, id, data: undefined };
    },
    async setDoc() {},
    async deleteDoc() {},
    async listDocs() {
      return [];
    },
    async runTransaction() {
      throw new Error('not used');
    },
  };
  serverModule.setFirebaseAdminDriverForTest(metaDeniedDriver);

  const syncRes = await apiFetch('/api/questions/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      questions: [makeSampleEntry(1, 'DIAGAPI')],
    }),
  });
  assert.equal(syncRes.status, 503);
  assert.equal(syncRes.body.code, 'firestore_permission_denied');
  assert.equal(syncRes.body.details?.operationLabel, 'READ_QUESTION_KEY_META');
  assert.equal(syncRes.body.details?.collectionName, 'questionKeyMeta');
  assert.equal(syncRes.body.details?.originalCode, '7 (PERMISSION_DENIED)');
  assert.equal(syncRes.body.details?.adcUsed, true);
  assert.ok(String(syncRes.body.message).includes('READ_QUESTION_KEY_META'));
  assert.ok(String(syncRes.body.message).includes('questionKeyMeta'));

  const statusRes = await apiFetch('/api/admin/storage-redis-status', {
    rawHeaders: { Authorization: `Bearer ${adminJwt}` },
  });
  assert.equal(statusRes.status, 200);
  const diag = statusRes.body.storage?.firestoreAdminDiagnostics;
  assert.ok(diag);
  assert.equal(diag.projectId, 'gentle-magpie-mmn89');
  assert.equal(diag.databaseId, 'ai-studio-cbtspensapa159-9cc05ac8-70fe-445d-bd90-b86f9b81ce5f');
  assert.equal(diag.adcUsed, true);
  assert.equal(JSON.stringify(statusRes.body).includes('AIzaSy'), false);
});
