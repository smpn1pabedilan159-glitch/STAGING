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
  detectRuntimeMode,
  getTeacherJwtSecret,
  initializeStartupSecrets,
  resetStartupSecretsForTest,
} from '../lib/auth-config.ts';
import { auditStorageFiles, createPreMigrationBackup } from '../lib/storage-migration.ts';

const PRIMARY_ADMIN_EMAIL = 'smpn1pabedilan.159@gmail.com';
const ADMIN_PASS = 'AdminKuat123!';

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
  const res = await fetch(`${baseUrl}${pathname}`, { ...init, headers });
  const rawText = await res.text();
  let body: any = null;
  try {
    body = JSON.parse(rawText);
  } catch {
    body = rawText;
  }
  return { status: res.status, headers: res.headers, body, rawText };
}

async function mintAdminJwt(sub: string, email: string) {
  return new SignJWT({
    sub,
    email,
    name: 'Admin Utama',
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

before(async () => {
  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soalpintar-p3-test-'));
  process.env.NODE_ENV = 'test';
  process.env.SOALPINTAR_NO_LISTEN = '1';
  process.env.SOALPINTAR_DATA_DIR = tempDataDir;
  process.env.SOALPINTAR_ALLOW_TEST_HOOKS = '1';
  process.env.ALLOW_E2E_TEACHER_JWT = '1';

  serverModule = await import('../server.ts');
  httpServer = await new Promise<http.Server>((resolve) => {
    const srv = serverModule.app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const addr = httpServer.address();
  assert.ok(addr && typeof addr === 'object');
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  delete process.env.SOALPINTAR_DATA_DIR;
  if (httpServer) {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }
  if (tempDataDir && fs.existsSync(tempDataDir)) {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
});

beforeEach(() => {
  process.env.NODE_ENV = 'test';
  delete process.env.APP_ENV;
  delete process.env.PREVIEW_MODE;
  resetStartupSecretsForTest();
  if (tempDataDir && fs.existsSync(tempDataDir)) {
    for (const entry of fs.readdirSync(tempDataDir)) {
      fs.rmSync(path.resolve(tempDataDir, entry), { recursive: true, force: true });
    }
  }
  serverModule.reloadStorageStateFromDiskForTest();
  serverModule.resetPortalStateForTest();
});

test('P3.1: Production mode fails fast unless JWT_SECRET >= 32 chars and non-default', () => {
  const savedEnv = { ...process.env };
  try {
    delete process.env.PREVIEW_MODE;
    delete process.env.IS_PREVIEW;
    delete process.env.EPHEMERAL_SECRET_MODE;
    delete process.env.APP_URL;
    delete process.env.SHARED_APP_URL;
    delete process.env.AUTH_SECRET;
    delete process.env.SECRET_KEY;
    delete process.env.SESSION_SECRET;
    delete process.env.SIGNING_KEY;

    process.env.NODE_ENV = 'production';
    delete process.env.JWT_SECRET;
    resetStartupSecretsForTest();
    assert.equal(detectRuntimeMode(), 'production');

    // 1. Missing JWT_SECRET must fail-fast
    assert.throws(() => initializeStartupSecrets(), /JWT_SECRET wajib diset/i);

    // 2. AUTH_SECRET alone must NOT silently satisfy production JWT_SECRET
    process.env.AUTH_SECRET = crypto.randomBytes(32).toString('hex');
    resetStartupSecretsForTest();
    assert.throws(() => initializeStartupSecrets(), /JWT_SECRET wajib diset/i);
    delete process.env.AUTH_SECRET;

    // 3. Too short (< 32 chars) must fail-fast
    process.env.JWT_SECRET = 'short-secret-only-24-ch!';
    resetStartupSecretsForTest();
    assert.throws(() => initializeStartupSecrets(), /terlalu lemah/i);

    // 4. Local dev default secret must be rejected in production
    process.env.JWT_SECRET = 'soalpintar-local-dev-jwt-secret-only-not-for-production';
    resetStartupSecretsForTest();
    assert.throws(() => initializeStartupSecrets(), /terlalu lemah|default/i);

    // 5. Valid >= 32-char random JWT_SECRET succeeds with secretSource='env' & ephemeral=false
    process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
    resetStartupSecretsForTest();
    const okStatus = initializeStartupSecrets();
    assert.equal(okStatus.mode, 'production');
    assert.equal(okStatus.secretSource, 'env');
    assert.equal(okStatus.ephemeral, false);
  } finally {
    process.env = savedEnv;
    resetStartupSecretsForTest();
  }
});

test('P3.2: .soalpintar-question-keys.json is audited, backed up, restored, and hydrated cleanly', async () => {
  // Create question keys + room on disk
  fs.writeFileSync(
    path.resolve(tempDataDir, '.soalpintar-question-keys.json'),
    JSON.stringify(
      {
        keys: {
          q_p3_1: {
            questionId: 'q_p3_1',
            examId: 'P3EXAM',
            subject: 'Matematika',
            grade: '9',
            number: 1,
            type: 'pilihan_ganda',
            options: [
              { key: 'A', text: '10' },
              { key: 'B', text: '20' },
            ],
            categoryLabels: [],
            statements: [],
            correctAnswer: 'B',
            points: 10,
            updatedAt: new Date().toISOString(),
          },
        },
        updatedAt: new Date().toISOString(),
      },
      null,
      2
    )
  );
  serverModule.reloadStorageStateFromDiskForTest();

  // Audit must detect .soalpintar-question-keys.json -> firestore:questionKeys
  const audit = auditStorageFiles(tempDataDir);
  assert.equal(audit.validationPassed, true);
  assert.equal(audit.summaryCounts.questionKeys, 1);
  const qkFileAudit = audit.files.find((f) => f.fileName === '.soalpintar-question-keys.json');
  assert.ok(qkFileAudit);
  assert.equal(qkFileAudit.exists, true);
  assert.equal(qkFileAudit.permanentTarget, 'firestore:questionKeys');
  assert.equal(qkFileAudit.recordCount, 1);

  // Create verified pre-migration backup
  const backup = createPreMigrationBackup(tempDataDir, {
    projectId: 'gentle-magpie-mmn89',
    exportedByEmail: PRIMARY_ADMIN_EMAIL,
  });
  assert.ok(backup.filesIncluded.some((f) => f.fileName === '.soalpintar-question-keys.json'));

  // Simulate container wipe in memory & restore from verified backup
  fs.unlinkSync(path.resolve(tempDataDir, '.soalpintar-question-keys.json'));
  serverModule.reloadStorageStateFromDiskForTest();
  assert.equal(auditStorageFiles(tempDataDir).summaryCounts.questionKeys, 0);

  const { teacherId } = serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    adminUid: 'uid-primary-p3',
    name: 'Admin Utama',
    password: ADMIN_PASS,
    allowlistEnabled: false,
  });
  const jwt = await mintAdminJwt(teacherId, PRIMARY_ADMIN_EMAIL);

  const restoreRes = await apiFetch('/api/admin/storage/restore', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${jwt}` },
    body: JSON.stringify({ backupFileName: backup.backupFileName }),
  });
  assert.equal(restoreRes.status, 200);
  assert.equal(restoreRes.body?.counts?.questionKeys, 1);
  assert.equal(auditStorageFiles(tempDataDir).summaryCounts.questionKeys, 1);

  // Test hydrate-from-cloud non-destructive merge of questionKeys + openExamPolicy metadata
  const hydrateRes = await apiFetch('/api/admin/storage/hydrate-from-cloud', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${jwt}` },
    body: JSON.stringify({
      questionKeys: {
        q_p3_2: {
          questionId: 'q_p3_2',
          examId: 'P3EXAM',
          subject: 'IPA',
          grade: '9',
          number: 2,
          type: 'pilihan_ganda',
          options: [
            { key: 'A', text: 'Air' },
            { key: 'B', text: 'Batu' },
          ],
          correctAnswer: 'A',
          points: 10,
        },
      },
      openExamPolicy: {
        allowedRoomTokens: ['P3EXAM'],
        policyVersion: 3,
      },
    }),
  });
  assert.equal(hydrateRes.status, 200);
  assert.equal(hydrateRes.body?.stats?.questionKeysAdded, 1);
  assert.equal(hydrateRes.body?.stats?.openExamPolicyUpdated, true);
  assert.equal(hydrateRes.body?.counts?.questionKeys, 2);
});

test('P3.3: validateProductionStorageStartup fails fast in production on missing or ephemeral FS and succeeds on ext4 / non-production', async () => {
  const { validateProductionStorageStartup } = await import('../lib/storage-migration.ts');
  const sampleProcMounts = [
    'overlay / overlay rw,relatime,lowerdir=/a,upperdir=/b,workdir=/c 0 0',
    'tmpfs /tmp tmpfs rw,nosuid,nodev 0 0',
    '/dev/sdb /mnt/persistent ext4 rw,relatime 0 0',
  ].join('\n');

  // 1. Missing SOALPINTAR_DATA_DIR in production -> fatal throw
  assert.throws(
    () =>
      validateProductionStorageStartup({
        runtimeMode: 'production',
        dataDirEnv: '',
        activeDataDir: '/app/applet',
        procMountsOverride: sampleProcMounts,
        allowEphemeralOverride: false,
      }),
    /SOALPINTAR_DATA_DIR wajib disetel/i
  );

  // 2. Ephemeral overlay / tmpfs in production -> fatal throw
  assert.throws(
    () =>
      validateProductionStorageStartup({
        runtimeMode: 'production',
        dataDirEnv: '/tmp/ephemeral-cbt',
        activeDataDir: '/tmp/ephemeral-cbt',
        procMountsOverride: sampleProcMounts,
        allowEphemeralOverride: false,
      }),
    /filesystem sementara/i
  );

  // 3. Real persistent mount (ext4) in production -> succeeds
  const prodOk = validateProductionStorageStartup({
    runtimeMode: 'production',
    dataDirEnv: '/mnt/persistent/cbt-data',
    activeDataDir: '/mnt/persistent/cbt-data',
    procMountsOverride: sampleProcMounts,
    allowEphemeralOverride: false,
  });
  assert.equal(prodOk.ok, true);
  assert.equal(prodOk.isEphemeralFs, false);

  // 4. Preview / test mode with ephemeral mount logs warning but does NOT block startup
  const previewOk = validateProductionStorageStartup({
    runtimeMode: 'preview',
    dataDirEnv: '',
    activeDataDir: '/app/applet',
    procMountsOverride: sampleProcMounts,
  });
  assert.equal(previewOk.ok, true);
  assert.ok(previewOk.warning);
});

test('P3.4: Full backup & restore round-trip preserves attemptLedger, studentDeviceLogins, completedFormLocks, and demoted Guru Mapel account', async () => {
  const { teacherId } = serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    adminUid: 'uid-primary-p3-restore',
    name: 'Admin Utama',
    password: ADMIN_PASS,
    allowlistEnabled: true,
  });
  const jwt = await mintAdminJwt(teacherId, PRIMARY_ADMIN_EMAIL);

  // Seed legacy demoted email as Guru Mapel (must remain Guru Mapel across restore), a room with completedFormLocks, attemptLedger, and deviceLogins
  fs.writeFileSync(
    path.resolve(tempDataDir, '.soalpintar-teachers.json'),
    JSON.stringify(
      {
        teachers: [
          {
            id: teacherId,
            name: 'Admin Utama',
            email: PRIMARY_ADMIN_EMAIL,
            role: 'Admin Sekolah',
            status: 'Aktif',
            isActive: true,
            passwordHash: 'salt:hash',
            passwordSet: true,
            tokenVersion: 1,
            createdAt: new Date().toISOString(),
          },
          {
            id: 'guru-demoted-1',
            name: 'Feri Yana Guru',
            email: 'feri.yana111783@gmail.com',
            role: 'Guru Mapel',
            status: 'Aktif',
            isActive: true,
            passwordHash: 'salt:hash',
            passwordSet: true,
            tokenVersion: 1,
            createdAt: new Date().toISOString(),
          },
        ],
        updatedAt: new Date().toISOString(),
      },
      null,
      2
    )
  );
  fs.writeFileSync(
    path.resolve(tempDataDir, '.soalpintar-rooms.json'),
    JSON.stringify(
      {
        rooms: {
          REST01: {
            token: 'REST01',
            quizId: 'q_rest',
            title: 'Ujian Restore',
            subject: 'IPA',
            grade: '9',
            totalQuestions: 10,
            durationMinutes: 60,
            maxViolations: 3,
            isActive: true,
            isExamStarted: true,
            finalScorePolicy: 'latest',
            participants: {},
            completedLocks: ['nisn:0011223344'],
            unlockedLocks: [],
          },
        },
        completedFormLocks: [
          {
            token: 'REST01',
            deviceId: 'dev_rest_1',
            nisn: '0011223344',
            studentName: 'Budi Restore',
            completedAt: 1000,
          },
        ],
        updatedAt: new Date().toISOString(),
      },
      null,
      2
    )
  );
  fs.writeFileSync(
    path.resolve(tempDataDir, '.soalpintar-exam-results.json'),
    JSON.stringify(
      {
        results: [
          {
            id: 'uid_res_1',
            studentName: 'Budi Restore',
            nisn: '0011223344',
            kelas: '9A',
            token: 'REST01',
            score: 85,
            maxScore: 100,
            percentage: 85,
            statusKetuntasan: 'Tuntas',
            submittedAt: '2026-12-01T08:00:00Z',
            violations: 0,
          },
        ],
        attemptLedger: {
          '0011223344::REST01': {
            attemptCount: 2,
            lastSubmittedAtMs: 2000,
            attempts: [
              {
                resultId: 'uid_res_1',
                uid: 'uid_1',
                examId: 'REST01',
                studentCode: '0011223344',
                studentName: 'Budi Restore',
                kelas: '9A',
                totalQuestions: 10,
                correctCount: 7,
                score: 70,
                maxScore: 100,
                percentage: 70,
                statusKetuntasan: 'Belum Tuntas',
                violations: 0,
                gradedOnServer: true,
                gradingSignature: 'sig1',
                attemptNumber: 1,
                attemptId: 'uid_res_1_att_1',
                finalScorePolicy: 'latest',
                submittedAt: '2026-12-01T07:00:00Z',
              },
              {
                resultId: 'uid_res_1_att_2',
                uid: 'uid_1',
                examId: 'REST01',
                studentCode: '0011223344',
                studentName: 'Budi Restore',
                kelas: '9A',
                totalQuestions: 10,
                correctCount: 8,
                score: 85,
                maxScore: 100,
                percentage: 85,
                statusKetuntasan: 'Tuntas',
                violations: 0,
                gradedOnServer: true,
                gradingSignature: 'sig2',
                attemptNumber: 2,
                attemptId: 'uid_res_1_att_2',
                finalScorePolicy: 'latest',
                submittedAt: '2026-12-01T08:00:00Z',
              },
            ],
            lastResult: {
              resultId: 'uid_res_1_att_2',
              uid: 'uid_1',
              examId: 'REST01',
              studentCode: '0011223344',
              studentName: 'Budi Restore',
              kelas: '9A',
              totalQuestions: 10,
              correctCount: 8,
              score: 85,
              maxScore: 100,
              percentage: 85,
              statusKetuntasan: 'Tuntas',
              violations: 0,
              gradedOnServer: true,
              gradingSignature: 'sig2',
              attemptNumber: 2,
              attemptId: 'uid_res_1_att_2',
              finalScorePolicy: 'latest',
              submittedAt: '2026-12-01T08:00:00Z',
            },
            effectiveResult: {
              resultId: 'uid_res_1_att_2',
              uid: 'uid_1',
              examId: 'REST01',
              studentCode: '0011223344',
              studentName: 'Budi Restore',
              kelas: '9A',
              totalQuestions: 10,
              correctCount: 8,
              score: 85,
              maxScore: 100,
              percentage: 85,
              statusKetuntasan: 'Tuntas',
              violations: 0,
              gradedOnServer: true,
              gradingSignature: 'sig2',
              attemptNumber: 2,
              attemptId: 'uid_res_1_att_2',
              finalScorePolicy: 'latest',
              submittedAt: '2026-12-01T08:00:00Z',
            },
          },
        },
        updatedAt: new Date().toISOString(),
      },
      null,
      2
    )
  );
  fs.writeFileSync(
    path.resolve(tempDataDir, '.soalpintar-device-logins.json'),
    JSON.stringify(
      [
        {
          id: 'dl-1',
          studentName: 'Budi Restore',
          nisn: '0011223344',
          kelas: '9A',
          token: 'REST01',
          deviceId: 'dev_rest_1',
          loginAt: '2026-12-01T07:00:00Z',
          loginTimestamp: 1000,
        },
      ],
      null,
      2
    )
  );

  serverModule.reloadStorageStateFromDiskForTest();
  const auditBefore = auditStorageFiles(tempDataDir);
  assert.equal(auditBefore.summaryCounts.attemptLedgerEntries, 1);

  const backup = createPreMigrationBackup(tempDataDir, {
    projectId: 'gentle-magpie-mmn89',
    exportedByEmail: PRIMARY_ADMIN_EMAIL,
  });

  // Wipe runtime files and restore
  for (const fname of [
    '.soalpintar-rooms.json',
    '.soalpintar-exam-results.json',
    '.soalpintar-device-logins.json',
  ]) {
    fs.unlinkSync(path.resolve(tempDataDir, fname));
  }
  serverModule.reloadStorageStateFromDiskForTest();

  const restoreRes = await apiFetch('/api/admin/storage/restore', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${jwt}` },
    body: JSON.stringify({ backupFileName: backup.backupFileName }),
  });
  assert.equal(restoreRes.status, 200);
  assert.equal(restoreRes.body?.counts?.attemptLedger, 1);
  assert.equal(restoreRes.body?.counts?.deviceLogins, 1);

  // Reload from disk and inspect persisted JSON structures + demoted account preservation
  serverModule.reloadStorageStateFromDiskForTest();
  const restoredRoomsJson = JSON.parse(
    fs.readFileSync(path.resolve(tempDataDir, '.soalpintar-rooms.json'), 'utf-8')
  );
  assert.equal(restoredRoomsJson.rooms.REST01.finalScorePolicy, 'latest');
  assert.equal(Array.isArray(restoredRoomsJson.completedFormLocks), true);
  assert.equal(restoredRoomsJson.completedFormLocks.length, 1);
  assert.equal(restoredRoomsJson.completedFormLocks[0]?.nisn, '0011223344');

  const restoredLedgerJson = JSON.parse(
    fs.readFileSync(path.resolve(tempDataDir, '.soalpintar-exam-results.json'), 'utf-8')
  );
  assert.equal(restoredLedgerJson.attemptLedger['0011223344::REST01'].attemptCount, 2);
  assert.equal(restoredLedgerJson.attemptLedger['0011223344::REST01'].effectiveResult.score, 85);

  const teachersAfter = JSON.parse(
    fs.readFileSync(path.resolve(tempDataDir, '.soalpintar-teachers.json'), 'utf-8')
  );
  const demotedAcc = teachersAfter.teachers.find((t: any) => t.email === 'feri.yana111783@gmail.com');
  assert.ok(demotedAcc);
  assert.equal(demotedAcc.role, 'Guru Mapel');
});

