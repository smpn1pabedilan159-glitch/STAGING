import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { SignJWT } from 'jose';
import { JWT_AUDIENCE, JWT_ISSUER, getTeacherJwtSecret } from '../lib/auth-config.ts';
import { consumeRateLimit, testRedisConnection } from '../lib/rate-limit.ts';
import {
  auditStorageFiles,
  createPreMigrationBackup,
  detectFilesystemPersistence,
  readVerifiedBackupBundle,
  validateMigrationCounts,
  verifyBackupBundleIntegrity,
} from '../lib/storage-migration.ts';

const PRIMARY_ADMIN_EMAIL = 'smpn1pabedilan.159@gmail.com';
const PRIMARY_ADMIN_UID = 'uid_primary_admin_storage_test';
const ADMIN_PASS = 'AdminKuat123!';
const GURU_EMAIL = 'guru.storage@smpn1pabedilan.sch.id';
const GURU_PASS = 'GuruKuat123!';
const PENGAWAS_EMAIL = 'pengawas.storage@smpn1pabedilan.sch.id';
const PENGAWAS_PASS = 'PengawasKuat123!';
const LEGACY_REMOVED_EMAIL = 'feri.yana111783@gmail.com';
const TEST_REDIS_TOKEN = 'test_super_secret_redis_rest_token_do_not_leak';

const REAL_DATA_FILES = [
  '.soalpintar-participants.json',
  '.soalpintar-rooms.json',
  '.soalpintar-gas-settings.json',
  '.soalpintar-gas-settings.bak.json',
  '.soalpintar-allowlist.json',
  '.soalpintar-teachers.json',
  '.soalpintar-exam-results.json',
];

let workspaceChecksumsBefore: Record<string, string> = {};
let tempDataDir = '';
let serverModule: typeof import('../server.ts');
let httpServer: http.Server;
let baseUrl = '';

// Mock Upstash Redis REST server
let mockRedisServer: http.Server;
let mockRedisUrl = '';
let mockRedisFailMode = false;
const mockRedisStore = new Map<string, { value: number; expiresAt: number }>();

// Mock Cloud Firestore REST v1 server
const VALID_FIREBASE_ID_TOKEN = 'mock-firebase-id-token-primary-admin';
const UNVERIFIED_FIREBASE_ID_TOKEN = 'mock-firebase-id-token-unverified';
const GURU_FIREBASE_ID_TOKEN = 'mock-firebase-id-token-guru';
const PENGAWAS_FIREBASE_ID_TOKEN = 'mock-firebase-id-token-pengawas';
const OTHER_FIREBASE_ID_TOKEN = 'mock-firebase-id-token-other-admin';
let mockFirestoreServer: http.Server;
let mockFirestoreUrl = '';
let mockFirestoreEnforceListRules = false;
let mockFirestoreDenyAllMode = false;
const mockFirestoreDenyRunQueryCollections = new Set<string>();
const mockFirestoreState: {
  systemSettingsPrimary: Record<string, any> | null;
  webAppSettingsPrimary: Record<string, any> | null;
  collections: Record<string, Map<string, Record<string, any>>>;
} = {
  systemSettingsPrimary: null,
  webAppSettingsPrimary: null,
  collections: {
    students: new Map(),
    exams: new Map(),
    teacherAccounts: new Map(),
    allowedAccounts: new Map(),
    examResults: new Map(),
  },
};

function resetMockFirestoreState(): void {
  mockFirestoreEnforceListRules = false;
  mockFirestoreDenyAllMode = false;
  mockFirestoreDenyRunQueryCollections.clear();
  mockFirestoreState.systemSettingsPrimary = null;
  mockFirestoreState.webAppSettingsPrimary = null;
  for (const col of Object.values(mockFirestoreState.collections)) {
    col.clear();
  }
}

function toFsValue(val: unknown): Record<string, any> {
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number' && Number.isFinite(val)) {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  return { stringValue: String(val ?? '') };
}

function toFsDoc(docName: string, obj: Record<string, any>): Record<string, any> {
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    fields[k] = toFsValue(v);
  }
  return { name: docName, fields };
}

const origConsoleInfo = console.info;
const origConsoleWarn = console.warn;
const origConsoleError = console.error;

function sha256File(filePath: string, fileName?: string): string {
  const raw = fs.readFileSync(filePath, 'utf-8');
  if (fileName === '.soalpintar-rooms.json') {
    // Background dev server timer decrements remainingSeconds & updates updatedAt every second on active rooms
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.rooms && typeof parsed.rooms === 'object') {
        const stableRooms: Record<string, any> = {};
        for (const [k, v] of Object.entries<any>(parsed.rooms)) {
          if (v && typeof v === 'object') {
            const { remainingSeconds: _rem, ...rest } = v;
            stableRooms[k] = rest;
          }
        }
        return crypto
          .createHash('sha256')
          .update(JSON.stringify({ rooms: stableRooms, completedFormLocks: parsed.completedFormLocks || [] }))
          .digest('hex');
      }
    } catch {
      // fallback to raw bytes
    }
  }
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function captureWorkspaceChecksums(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of REAL_DATA_FILES) {
    const p = path.resolve(process.cwd(), name);
    if (fs.existsSync(p)) {
      out[name] = sha256File(p, name);
    }
  }
  return out;
}

async function startMockRedisServer(): Promise<void> {
  mockRedisServer = http.createServer((req, res) => {
    if (mockRedisFailMode) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Simulated Redis outage' }));
      return;
    }
    const auth = String(req.headers.authorization || '');
    if (auth !== `Bearer ${TEST_REDIS_TOKEN}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
        if (!Array.isArray(body)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Expected pipeline array' }));
          return;
        }
        const now = Date.now();
        const results = body.map((cmd: unknown[]) => {
          const op = String(cmd[0] || '').toUpperCase();
          if (op === 'PING') {
            return { result: 'PONG' };
          }
          if (op === 'INCR') {
            const key = String(cmd[1] || '');
            const existing = mockRedisStore.get(key);
            if (!existing || existing.expiresAt <= now) {
              mockRedisStore.set(key, { value: 1, expiresAt: now + 60_000 });
              return { result: 1 };
            }
            existing.value += 1;
            return { result: existing.value };
          }
          if (op === 'PEXPIRE') {
            const key = String(cmd[1] || '');
            const ttlMs = Number(cmd[2]) || 60_000;
            const flag = String(cmd[3] || '');
            const existing = mockRedisStore.get(key);
            if (!existing) return { result: 0 };
            if (flag === 'NX' && existing.expiresAt > now) {
              // Keep initial expiry if not expired
              return { result: 1 };
            }
            existing.expiresAt = now + ttlMs;
            return { result: 1 };
          }
          if (op === 'PTTL') {
            const key = String(cmd[1] || '');
            const existing = mockRedisStore.get(key);
            if (!existing || existing.expiresAt <= now) return { result: -2 };
            return { result: Math.max(1, existing.expiresAt - now) };
          }
          if (op === 'DEL') {
            let deleted = 0;
            for (const k of cmd.slice(1)) {
              if (mockRedisStore.delete(String(k))) deleted++;
            }
            return { result: deleted };
          }
          return { error: `Unsupported mock command: ${op}` };
        });

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(results));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Bad JSON pipeline' }));
      }
    });
  });

  await new Promise<void>((resolve) => {
    mockRedisServer.listen(0, '127.0.0.1', () => {
      const addr = mockRedisServer.address();
      assert.ok(addr && typeof addr === 'object');
      mockRedisUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
}

async function startMockFirestoreServer(): Promise<void> {
  mockFirestoreServer = http.createServer((req, res) => {
    const auth = String(req.headers.authorization || '');
    if (auth !== `Bearer ${VALID_FIREBASE_ID_TOKEN}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 401, message: 'Unauthorized Firebase token' } }));
      return;
    }

    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = reqUrl.pathname;
    const docsMarker = '/documents';
    const docsIdx = pathname.indexOf(docsMarker);
    if (docsIdx === -1) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 404, message: 'Not found' } }));
      return;
    }
    const baseDocsPrefix = pathname.slice(0, docsIdx + docsMarker.length).replace(/^\/+/, '');
    const suffix = pathname.slice(docsIdx + docsMarker.length);

    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(Buffer.from(c)));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf-8');
      let bodyJson: any = {};
      if (rawBody) {
        try {
          bodyJson = JSON.parse(rawBody);
        } catch {
          bodyJson = {};
        }
      }

      if (mockFirestoreDenyAllMode) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 403, message: 'Missing or insufficient permissions.' } }));
        return;
      }

      if (req.method === 'GET' && suffix === '/systemSettings/primary') {
        if (!mockFirestoreState.systemSettingsPrimary) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 404, message: 'Not found' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify(
            toFsDoc(`${baseDocsPrefix}/systemSettings/primary`, mockFirestoreState.systemSettingsPrimary)
          )
        );
        return;
      }

      if (req.method === 'GET' && suffix === '/webAppSettings/primary') {
        if (!mockFirestoreState.webAppSettingsPrimary) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 404, message: 'Not found' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify(
            toFsDoc(`${baseDocsPrefix}/webAppSettings/primary`, mockFirestoreState.webAppSettingsPrimary)
          )
        );
        return;
      }

      if (req.method === 'POST' && suffix === ':batchGet') {
        const docNames: string[] = Array.isArray(bodyJson?.documents) ? bodyJson.documents : [];
        const results = docNames.map((fullName) => {
          const idx = fullName.indexOf('/documents/');
          const rel = idx >= 0 ? fullName.slice(idx + '/documents/'.length) : '';
          const parts = rel.split('/');
          const colName = parts[0];
          const docId = decodeURIComponent(parts.slice(1).join('/'));
          const colMap = mockFirestoreState.collections[colName];
          const rec = colMap?.get(docId);
          if (!rec) return { missing: fullName };
          return { found: toFsDoc(fullName, rec) };
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(results));
        return;
      }

      if (req.method === 'POST' && suffix === ':runQuery') {
        const colId = String(bodyJson?.structuredQuery?.from?.[0]?.collectionId || '');
        if (mockFirestoreDenyRunQueryCollections.has(colId)) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({ error: { code: 403, message: `Denied :runQuery on ${colId}` } })
          );
          return;
        }
        const filterVal = String(
          bodyJson?.structuredQuery?.where?.fieldFilter?.value?.stringValue || ''
        )
          .trim()
          .toLowerCase();
        const colMap = mockFirestoreState.collections[colId];
        if (!colMap) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify([{ readTime: new Date().toISOString() }]));
          return;
        }
        const rows: Array<{ document: Record<string, any> }> = [];
        for (const [docId, rec] of colMap.entries()) {
          const recScope = String(rec.primaryAdminEmail || '').trim().toLowerCase();
          if (!filterVal || recScope === filterVal) {
            rows.push({
              document: toFsDoc(`${baseDocsPrefix}/${colId}/${encodeURIComponent(docId)}`, rec),
            });
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(rows.length > 0 ? rows : [{ readTime: new Date().toISOString() }]));
        return;
      }

      if (req.method === 'GET' && suffix.startsWith('/')) {
        const colName = decodeURIComponent(suffix.slice(1).split('/')[0] || '');
        if (mockFirestoreEnforceListRules) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 403, message: 'Missing or insufficient permissions.' } }));
          return;
        }
        const colMap = mockFirestoreState.collections[colName];
        const documents = colMap
          ? Array.from(colMap.entries()).map(([docId, rec]) =>
              toFsDoc(`${baseDocsPrefix}/${colName}/${encodeURIComponent(docId)}`, rec)
            )
          : [];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ documents }));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 404, message: `Unhandled mock Firestore route ${suffix}` } }));
    });
  });

  await new Promise<void>((resolve) => {
    mockFirestoreServer.listen(0, '127.0.0.1', () => {
      const addr = mockFirestoreServer.address();
      assert.ok(addr && typeof addr === 'object');
      mockFirestoreUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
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
  workspaceChecksumsBefore = captureWorkspaceChecksums();

  console.info = () => {};
  console.warn = () => {};
  console.error = () => {};

  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soalpintar-storage-redis-'));
  process.env.NODE_ENV = 'test';
  process.env.SOALPINTAR_NO_LISTEN = '1';
  process.env.SOALPINTAR_DATA_DIR = tempDataDir;
  process.env.SOALPINTAR_ALLOW_TEST_HOOKS = '1';
  process.env.ALLOW_E2E_TEACHER_JWT = '1';
  delete process.env.RATE_LIMIT_REDIS_REST_URL;
  delete process.env.RATE_LIMIT_REDIS_REST_TOKEN;
  delete process.env.SOALPINTAR_FORCE_REDIS_FAIL_CLOSED;

  await startMockRedisServer();
  await startMockFirestoreServer();

  serverModule = await import('../server.ts');
  httpServer = await new Promise<http.Server>((resolve) => {
    const srv = serverModule.app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const addr = httpServer.address();
  assert.ok(addr && typeof addr === 'object');
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  delete process.env.SOALPINTAR_FORCE_REDIS_FAIL_CLOSED;
  delete process.env.RATE_LIMIT_REDIS_REST_URL;
  delete process.env.RATE_LIMIT_REDIS_REST_TOKEN;
  delete process.env.SOALPINTAR_DATA_DIR;

  if (httpServer) {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }
  if (mockRedisServer) {
    await new Promise<void>((resolve) => mockRedisServer.close(() => resolve()));
  }
  if (mockFirestoreServer) {
    await new Promise<void>((resolve) => mockFirestoreServer.close(() => resolve()));
  }
  if (tempDataDir && fs.existsSync(tempDataDir)) {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }

  console.info = origConsoleInfo;
  console.warn = origConsoleWarn;
  console.error = origConsoleError;

  // Guard: guarantee real workspace .soalpintar-*.json files were NEVER modified or deleted
  const workspaceChecksumsAfter = captureWorkspaceChecksums();
  assert.deepEqual(workspaceChecksumsAfter, workspaceChecksumsBefore);
});

beforeEach(() => {
  process.env.NODE_ENV = 'test';
  delete process.env.SOALPINTAR_FORCE_REDIS_FAIL_CLOSED;
  delete process.env.RATE_LIMIT_REDIS_REST_URL;
  delete process.env.RATE_LIMIT_REDIS_REST_TOKEN;
  mockRedisFailMode = false;
  mockRedisStore.clear();
  resetMockFirestoreState();
  if (tempDataDir && fs.existsSync(tempDataDir)) {
    for (const entry of fs.readdirSync(tempDataDir)) {
      fs.rmSync(path.resolve(tempDataDir, entry), { recursive: true, force: true });
    }
  }
  serverModule.reloadStorageStateFromDiskForTest();
  serverModule.resetPortalStateForTest();
  serverModule.setStorageVerificationTestHooks({
    firestoreBaseUrlOverride: mockFirestoreUrl,
    verifyFirebaseToken: async (token: string) => {
      if (token === VALID_FIREBASE_ID_TOKEN) {
        return {
          ok: true,
          uid: PRIMARY_ADMIN_UID,
          email: PRIMARY_ADMIN_EMAIL,
          emailVerified: true,
          name: 'Admin Utama',
        };
      }
      if (token === UNVERIFIED_FIREBASE_ID_TOKEN) {
        return {
          ok: true,
          uid: PRIMARY_ADMIN_UID,
          email: PRIMARY_ADMIN_EMAIL,
          emailVerified: false as unknown as true,
          name: 'Admin Utama Unverified',
        };
      }
      if (token === GURU_FIREBASE_ID_TOKEN) {
        return {
          ok: true,
          uid: 'uid_guru_mapel',
          email: GURU_EMAIL,
          emailVerified: true,
          name: 'Guru Mapel 1',
        };
      }
      if (token === PENGAWAS_FIREBASE_ID_TOKEN) {
        return {
          ok: true,
          uid: 'uid_pengawas',
          email: PENGAWAS_EMAIL,
          emailVerified: true,
          name: 'Pengawas 1',
        };
      }
      if (token === OTHER_FIREBASE_ID_TOKEN) {
        return {
          ok: true,
          uid: 'uid_other_admin',
          email: 'wakil.admin@smpn1pabedilan.sch.id',
          emailVerified: true,
          name: 'Admin Sekolah Lain',
        };
      }
      return { ok: false, status: 401, message: 'Firebase ID token tidak valid.' };
    },
  });
});

// =========================================================================
// 1. REDIS CONNECTION, REAL PING & NO-TOKEN-LEAKAGE AUDIT
// =========================================================================
test('1. Redis REST connection test: honest unconfigured state, unreachable redaction, and real PING/PONG', async () => {
  const unconfigured = await testRedisConnection();
  assert.equal(unconfigured.configured, false);
  assert.equal(unconfigured.connected, false);
  assert.equal(unconfigured.urlHost, null);

  // Outage / 500 response must not report connected=true and must never leak token
  process.env.RATE_LIMIT_REDIS_REST_URL = mockRedisUrl;
  process.env.RATE_LIMIT_REDIS_REST_TOKEN = TEST_REDIS_TOKEN;
  mockRedisFailMode = true;

  const failed = await testRedisConnection();
  assert.equal(failed.configured, true);
  assert.equal(failed.connected, false);
  assert.ok(failed.error);
  assert.equal(JSON.stringify(failed).includes(TEST_REDIS_TOKEN), false);

  // Unreachable port including secret in URL or error must also redact token
  process.env.RATE_LIMIT_REDIS_REST_URL = `http://127.0.0.1:1/${TEST_REDIS_TOKEN}`;
  const unreachable = await testRedisConnection(500);
  assert.equal(unreachable.configured, true);
  assert.equal(unreachable.connected, false);
  assert.equal(JSON.stringify(unreachable).includes(TEST_REDIS_TOKEN), false);

  // Wrong token returns HTTP 401 -> must report connected=false and never leak token
  mockRedisFailMode = false;
  process.env.RATE_LIMIT_REDIS_REST_URL = mockRedisUrl;
  process.env.RATE_LIMIT_REDIS_REST_TOKEN = 'wrong_token_invalid_secret';
  const wrongToken = await testRedisConnection();
  assert.equal(wrongToken.configured, true);
  assert.equal(wrongToken.connected, false);
  assert.ok(wrongToken.error);
  assert.equal(JSON.stringify(wrongToken).includes('wrong_token_invalid_secret'), false);

  // Healthy Redis responds PING -> PONG
  process.env.RATE_LIMIT_REDIS_REST_URL = mockRedisUrl;
  process.env.RATE_LIMIT_REDIS_REST_TOKEN = TEST_REDIS_TOKEN;
  const healthy = await testRedisConnection();
  assert.equal(healthy.configured, true);
  assert.equal(healthy.connected, true);
  assert.equal(typeof healthy.latencyMs, 'number');
  assert.equal(JSON.stringify(healthy).includes(TEST_REDIS_TOKEN), false);
});

// =========================================================================
// 2. CROSS-INSTANCE SHARED REDIS RATE LIMITING
// =========================================================================
test('2. Shared Redis rate limit works consistently across separate instance data directories', async () => {
  process.env.RATE_LIMIT_REDIS_REST_URL = mockRedisUrl;
  process.env.RATE_LIMIT_REDIS_REST_TOKEN = TEST_REDIS_TOKEN;

  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-inst-a-'));
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-inst-b-'));
  try {
    const r1 = await consumeRateLimit('cross-instance:test-key', 3, 60_000, {
      dataDir: dirA,
      failClosed: true,
    });
    const r2 = await consumeRateLimit('cross-instance:test-key', 3, 60_000, {
      dataDir: dirB,
      failClosed: true,
    });
    const r3 = await consumeRateLimit('cross-instance:test-key', 3, 60_000, {
      dataDir: dirA,
      failClosed: true,
    });
    const r4 = await consumeRateLimit('cross-instance:test-key', 3, 60_000, {
      dataDir: dirB,
      failClosed: true,
    });

    assert.equal(r1.allowed, true);
    assert.equal(r1.backend, 'redis_rest');
    assert.equal(r2.allowed, true);
    assert.equal(r2.backend, 'redis_rest');
    assert.equal(r3.allowed, true);
    assert.equal(r3.backend, 'redis_rest');
    assert.equal(r4.allowed, false);
    assert.equal(r4.backend, 'redis_rest');
    assert.equal(Boolean(r4.unavailable), false);
    assert.ok(r4.retryAfterSec >= 1);
  } finally {
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

// =========================================================================
// 3. FAIL-CLOSED HTTP 503 ON ALL SENSITIVE ENDPOINTS IN PRODUCTION
// =========================================================================
test('3. Strict fail-closed HTTP 503 on ALL sensitive endpoints when Redis is missing OR failing in production', async () => {
  const { teacherId: primaryId } = serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    adminUid: PRIMARY_ADMIN_UID,
    name: 'Admin Utama',
    password: ADMIN_PASS,
    allowlistEnabled: false,
  });
  const primaryJwt = await mintTeacherJwt({
    sub: primaryId,
    email: PRIMARY_ADMIN_EMAIL,
    role: 'Admin Sekolah',
  });

  const sensitiveCalls: Array<{
    label: string;
    path: string;
    method: string;
    body?: any;
    headers?: Record<string, string>;
  }> = [
    {
      label: 'POST /api/student-login',
      path: '/api/student-login',
      method: 'POST',
      body: { name: 'Siswa', nisn: '123456', token: 'MAT01', accessCode: '1234567' },
    },
    {
      label: 'POST /api/portal/participants/verify-access',
      path: '/api/portal/participants/verify-access',
      method: 'POST',
      body: { name: 'Siswa', nisn: '123456', token: 'MAT01', accessCode: '1234567' },
    },
    {
      label: 'GET /api/portal/participants/lookup',
      path: '/api/portal/participants/lookup?nisn=123456',
      method: 'GET',
    },
    {
      label: 'POST /api/teachers/login',
      path: '/api/teachers/login',
      method: 'POST',
      body: { email: PRIMARY_ADMIN_EMAIL, password: ADMIN_PASS },
    },
    {
      label: 'POST /api/teachers/change-password',
      path: '/api/teachers/change-password',
      method: 'POST',
      headers: { Authorization: `Bearer ${primaryJwt}` },
      body: { currentPassword: ADMIN_PASS, newPassword: 'NewPassword123!' },
    },
    {
      label: 'POST /api/auth/bootstrap-admin',
      path: '/api/auth/bootstrap-admin',
      method: 'POST',
      body: { name: 'Admin', email: PRIMARY_ADMIN_EMAIL, password: ADMIN_PASS },
    },
    {
      label: 'POST /api/auth/migrate-primary-admin',
      path: '/api/auth/migrate-primary-admin',
      method: 'POST',
      headers: { Authorization: `Bearer ${primaryJwt}` },
      body: { confirmTransfer: true },
    },
    {
      label: 'POST /api/gas/settings/verify-password',
      path: '/api/gas/settings/verify-password',
      method: 'POST',
      headers: { Authorization: `Bearer ${primaryJwt}` },
      body: { password: 'test' },
    },
    {
      label: 'POST /api/gas/settings/password',
      path: '/api/gas/settings/password',
      method: 'POST',
      headers: { Authorization: `Bearer ${primaryJwt}` },
      body: { newPassword: 'GasPassword123!' },
    },
    {
      label: 'PUT /api/admin/open-exam-policy',
      path: '/api/admin/open-exam-policy',
      method: 'PUT',
      headers: { Authorization: `Bearer ${primaryJwt}` },
      body: { openExamModeEnabled: true, openExamAccessCode: '7654321', allowedRoomTokens: ['MAT01'] },
    },
    {
      label: 'POST /api/auth/allowlist-sync',
      path: '/api/auth/allowlist-sync',
      method: 'POST',
      headers: { Authorization: `Bearer ${primaryJwt}` },
      body: { primaryAdminEmail: PRIMARY_ADMIN_EMAIL, allowlistEnabled: true, accounts: [] },
    },
    {
      label: 'POST /api/teachers',
      path: '/api/teachers',
      method: 'POST',
      headers: { Authorization: `Bearer ${primaryJwt}` },
      body: { name: 'Guru', email: GURU_EMAIL, password: GURU_PASS, role: 'Guru Mapel' },
    },
    {
      label: 'POST /api/admin/clear-data',
      path: '/api/admin/clear-data',
      method: 'POST',
      headers: { Authorization: `Bearer ${primaryJwt}` },
      body: { target: 'violations' },
    },
    {
      label: 'POST /api/admin/storage/backup-and-validate',
      path: '/api/admin/storage/backup-and-validate',
      method: 'POST',
      headers: { Authorization: `Bearer ${primaryJwt}` },
    },
    {
      label: 'POST /api/admin/storage/verify-migration',
      path: '/api/admin/storage/verify-migration',
      method: 'POST',
      headers: { Authorization: `Bearer ${primaryJwt}` },
      body: { firebaseIdToken: VALID_FIREBASE_ID_TOKEN },
    },
    {
      label: 'POST /api/admin/storage/hydrate-from-cloud',
      path: '/api/admin/storage/hydrate-from-cloud',
      method: 'POST',
      headers: { Authorization: `Bearer ${primaryJwt}` },
      body: { participants: [] },
    },
    {
      label: 'POST /api/admin/storage/restore',
      path: '/api/admin/storage/restore',
      method: 'POST',
      headers: { Authorization: `Bearer ${primaryJwt}` },
      body: { backupFileName: 'dummy.json' },
    },
  ];

  // Mode A: Production fail-closed active & Redis env completely UNCONFIGURED
  process.env.SOALPINTAR_FORCE_REDIS_FAIL_CLOSED = '1';
  delete process.env.RATE_LIMIT_REDIS_REST_URL;
  delete process.env.RATE_LIMIT_REDIS_REST_TOKEN;

  for (const c of sensitiveCalls) {
    const res = await apiFetch(c.path, {
      method: c.method,
      rawHeaders: c.headers,
      body: c.body ? JSON.stringify(c.body) : undefined,
    });
    assert.equal(res.status, 503, `Expected 503 for ${c.label} when Redis unconfigured`);
    assert.equal(res.body?.code, 'rate_limiter_unavailable', `Expected rate_limiter_unavailable on ${c.label}`);
    assert.equal(Boolean(res.body?.studentSessionToken), false);
    assert.equal(Boolean(res.body?.sessionToken), false);
  }

  // Mode B: Production fail-closed active & Redis configured BUT Redis outage (HTTP 500) -> STILL 503 (no unsafe fallback)
  process.env.RATE_LIMIT_REDIS_REST_URL = mockRedisUrl;
  process.env.RATE_LIMIT_REDIS_REST_TOKEN = TEST_REDIS_TOKEN;
  mockRedisFailMode = true;

  for (const c of sensitiveCalls) {
    const res = await apiFetch(c.path, {
      method: c.method,
      rawHeaders: c.headers,
      body: c.body ? JSON.stringify(c.body) : undefined,
    });
    assert.equal(res.status, 503, `Expected 503 for ${c.label} during Redis outage`);
    assert.equal(res.body?.code, 'rate_limiter_unavailable');
    assert.equal(res.rawText.includes(TEST_REDIS_TOKEN), false);
  }

  // Mode C: Wrong Redis token in NODE_ENV=production without PREVIEW_MODE=true -> ALSO 503 fail-closed
  delete process.env.SOALPINTAR_FORCE_REDIS_FAIL_CLOSED;
  const prevNodeEnv = process.env.NODE_ENV;
  const prevPreview = process.env.PREVIEW_MODE;
  process.env.NODE_ENV = 'production';
  delete process.env.PREVIEW_MODE;
  mockRedisFailMode = false;
  process.env.RATE_LIMIT_REDIS_REST_TOKEN = 'wrong_redis_token_prod';
  try {
    const prodWrongTokRes = await apiFetch('/api/student-login', {
      method: 'POST',
      body: JSON.stringify({ name: 'Siswa', nisn: '123456', token: 'MAT01', accessCode: '1234567' }),
    });
    assert.equal(prodWrongTokRes.status, 503);
    assert.equal(prodWrongTokRes.body?.code, 'rate_limiter_unavailable');
    assert.equal(prodWrongTokRes.rawText.includes('wrong_redis_token_prod'), false);
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    if (prevPreview !== undefined) process.env.PREVIEW_MODE = prevPreview;
  }
});

// =========================================================================
// 4. REAL DATA AUDIT (NON-DESTRUCTIVE), PRE-MIGRATION BACKUP & SECRET GUARD
// =========================================================================
test('4. Audit real workspace JSON files non-destructively, validate pre-migration backup & block secret exposure', async () => {
  // 4A. Direct read-only audit of whatever real workspace JSON files currently exist in cwd
  const realAudit = auditStorageFiles(process.cwd());
  assert.equal(realAudit.validationPassed, true);
  assert.equal(realAudit.allValidJson, true);
  assert.equal(realAudit.summaryCounts.primaryAdminEmail, PRIMARY_ADMIN_EMAIL);

  // 4B. Copy existing workspace JSON files into isolated tempDataDir & ensure full 342-participant fixture exists there
  try {
    for (const name of REAL_DATA_FILES) {
      const src = path.resolve(process.cwd(), name);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.resolve(tempDataDir, name));
      }
    }

    // Ensure full deterministic fixture (342 participants, 2 rooms, GAS settings, 2 allowlist, 1 teacher, 2 exam results)
    if (!fs.existsSync(path.resolve(tempDataDir, '.soalpintar-participants.json'))) {
      const syntheticParticipants = Array.from({ length: 342 }, (_, idx) => ({
        id: `stu-${idx + 1}`,
        name: `Peserta Uji ${idx + 1}`,
        nisn: String(1000000000 + idx),
        kelas: idx % 2 === 0 ? '8A' : '8B',
        status: 'Aktif',
        accessCode: String(1000000 + idx),
        source: 'excel',
        createdAt: new Date().toISOString(),
      }));
      fs.writeFileSync(
        path.resolve(tempDataDir, '.soalpintar-participants.json'),
        JSON.stringify({ participants: syntheticParticipants, updatedAt: new Date().toISOString() }, null, 2)
      );
    }
    if (!fs.existsSync(path.resolve(tempDataDir, '.soalpintar-rooms.json'))) {
      fs.writeFileSync(
        path.resolve(tempDataDir, '.soalpintar-rooms.json'),
        JSON.stringify({
          rooms: {
            RM01: { token: 'RM01', quizId: 'q1', title: 'Ujian 1', subject: 'IPA', grade: '8', totalQuestions: 40, durationMinutes: 90, maxViolations: 3, isActive: true, isExamStarted: true },
            RM02: { token: 'RM02', quizId: 'q2', title: 'Ujian 2', subject: 'Matematika', grade: '8', totalQuestions: 35, durationMinutes: 90, maxViolations: 3, isActive: true, isExamStarted: true },
          },
          completedFormLocks: [],
          updatedAt: new Date().toISOString(),
        }, null, 2)
      );
    }
    if (!fs.existsSync(path.resolve(tempDataDir, '.soalpintar-gas-settings.json'))) {
      fs.writeFileSync(
        path.resolve(tempDataDir, '.soalpintar-gas-settings.json'),
        JSON.stringify({
          webAppUrl: 'https://script.google.com/macros/s/demo/exec',
          guruName: 'Admin SMPN 1 Pabedilan',
          apiSecret: 'secret_should_never_leak_to_migration_payload',
          settingsPasswordHash: 'scrypt:salt:hash_should_never_leak',
          shuffleQuestions: true,
          shuffleOptions: true,
          customCodeGs: 'function doGet() { return ContentService.createTextOutput("ok"); }',
          updatedAt: new Date().toISOString(),
        }, null, 2)
      );
    }

    serverModule.reloadStorageStateFromDiskForTest();

    const tempAudit = auditStorageFiles(tempDataDir);
    const copiedTeachersRaw = JSON.parse(
      fs.readFileSync(path.resolve(tempDataDir, '.soalpintar-teachers.json'), 'utf-8')
    );
    const realPrimaryTeacher = Array.isArray(copiedTeachersRaw?.teachers)
      ? copiedTeachersRaw.teachers.find(
          (t: any) => String(t?.email || '').toLowerCase() === PRIMARY_ADMIN_EMAIL
        )
      : null;
    assert.ok(realPrimaryTeacher?.id);

    process.env.RATE_LIMIT_REDIS_REST_URL = mockRedisUrl;
    process.env.RATE_LIMIT_REDIS_REST_TOKEN = TEST_REDIS_TOKEN;
    process.env.SOALPINTAR_FORCE_REDIS_FAIL_CLOSED = '1';

    const primaryJwt = await mintTeacherJwt({
      sub: String(realPrimaryTeacher.id),
      email: PRIMARY_ADMIN_EMAIL,
      role: 'Admin Sekolah',
      tokenVersion: Number(realPrimaryTeacher.tokenVersion) || 1,
    });

    const statusRes = await apiFetch('/api/admin/storage-redis-status', {
      method: 'GET',
      rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    });
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.body?.storage?.summaryCounts?.participants, tempAudit.summaryCounts.participants);
    assert.equal(statusRes.body?.storage?.summaryCounts?.rooms, tempAudit.summaryCounts.rooms);
    assert.equal(statusRes.body?.storage?.summaryCounts?.examResults, tempAudit.summaryCounts.examResults);
    assert.equal(statusRes.body?.redis?.connected, true);
    assert.equal(statusRes.rawText.includes(TEST_REDIS_TOKEN), false);

    // Register a non-primary Guru Mapel and verify they receive 403 on Primary Admin endpoint
    const guruCreateRes = await apiFetch('/api/teachers', {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
      body: JSON.stringify({
        name: 'Guru Audit',
        email: GURU_EMAIL,
        password: GURU_PASS,
        subject: 'IPA',
        role: 'Guru Mapel',
      }),
    });
    assert.equal(guruCreateRes.status, 201);
    const guruJwt = await mintTeacherJwt({
      sub: String(guruCreateRes.body.teacher.id),
      email: GURU_EMAIL,
      role: 'Guru Mapel',
    });
    const forbiddenRes = await apiFetch('/api/admin/storage-redis-status', {
      method: 'GET',
      rawHeaders: { Authorization: `Bearer ${guruJwt}` },
    });
    assert.equal(forbiddenRes.status, 403);

    // Remove the temporary test guru before backup-and-validate
    await apiFetch(`/api/teachers/${encodeURIComponent(guruCreateRes.body.teacher.id)}`, {
      method: 'DELETE',
      rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    });

    // Backup and validate
    const bkpRes = await apiFetch('/api/admin/storage/backup-and-validate', {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    });
    assert.equal(bkpRes.status, 200);
    assert.equal(bkpRes.body?.validationPassed, true);
    assert.equal(bkpRes.body?.backup?.expectedCounts?.participants, tempAudit.summaryCounts.participants);
    assert.equal(bkpRes.body?.backup?.expectedCounts?.rooms, tempAudit.summaryCounts.rooms);
    assert.equal(bkpRes.body?.backup?.expectedCounts?.examResults, tempAudit.summaryCounts.examResults);

    // Ensure ZERO sensitive hashes or tokens leaked in sanitized migrationData
    assert.equal(bkpRes.rawText.includes('passwordHash'), false);
    assert.equal(bkpRes.rawText.includes('settingsPasswordHash'), false);
    assert.equal(bkpRes.rawText.includes('apiSecret'), false);
    assert.equal(bkpRes.rawText.includes(TEST_REDIS_TOKEN), false);

    const migrationVerifyReceiptPath = path.resolve(
      tempDataDir,
      '.soalpintar-backups',
      'migration-verified.json'
    );

    // Zero-trust 1: Reject HS256-only request without verified Firebase ID Token -> 401
    const noFbAuthRes = await apiFetch('/api/admin/storage/verify-migration', {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
      body: JSON.stringify({
        backupId: bkpRes.body.backup.backupId,
        firestoreCounts: {
          students: tempAudit.summaryCounts.participants,
          exams: tempAudit.summaryCounts.rooms,
          hasWebAppSettings: true,
          allowedAccounts: tempAudit.summaryCounts.allowlistAccounts,
          teacherAccounts: tempAudit.summaryCounts.teachers,
          examResults: tempAudit.summaryCounts.examResults,
          primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
          migrationApproved: true,
        },
      }),
    });
    assert.equal(noFbAuthRes.status, 401);
    assert.equal(noFbAuthRes.body?.code, 'firebase_auth_required');
    assert.equal(fs.existsSync(migrationVerifyReceiptPath), false);

    // Zero-trust 2: Browser sends spoofed complete firestoreCounts while real Firestore is empty -> MUST fail 422!
    const spoofedRes = await apiFetch('/api/admin/storage/verify-migration', {
      method: 'POST',
      rawHeaders: {
        Cookie: `teacher_session=${primaryJwt}`,
        Authorization: `Bearer ${VALID_FIREBASE_ID_TOKEN}`,
      },
      body: JSON.stringify({
        backupId: bkpRes.body.backup.backupId,
        firestoreCounts: {
          students: 9999,
          exams: 9999,
          hasWebAppSettings: true,
          allowedAccounts: 9999,
          teacherAccounts: 9999,
          examResults: 9999,
          primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
          migrationApproved: true,
        },
      }),
    });
    assert.equal(spoofedRes.status, 422);
    assert.equal(spoofedRes.body?.verified, false);
    assert.equal(spoofedRes.body?.verificationSource, 'firestore_server_rest');
    assert.equal(fs.existsSync(migrationVerifyReceiptPath), false);

    // Populate mock Firestore from bkpRes.body.migrationData
    const mig = bkpRes.body.migrationData;
    const populateMockFirestore = (opts?: {
      primaryAdminEmail?: string;
      mutateFirstStudentNisn?: string;
      omitSecondRoom?: boolean;
    }) => {
      resetMockFirestoreState();
      mockFirestoreEnforceListRules = true; // Verify scoped :runQuery fallback matches firestore.rules!
      mockFirestoreState.systemSettingsPrimary = {
        id: 'primary',
        primaryAdminEmail: opts?.primaryAdminEmail ?? PRIMARY_ADMIN_EMAIL,
        allowlistEnabled: Boolean(mig.allowlist?.allowlistEnabled),
        migrationApproved: false,
      };
      if (mig.gasSettings && (mig.gasSettings.webAppUrl || mig.gasSettings.customCodeGs)) {
        mockFirestoreState.webAppSettingsPrimary = {
          id: 'primary',
          webAppUrl: mig.gasSettings.webAppUrl || '',
          guruName: mig.gasSettings.guruName || 'Guru',
          shuffleQuestions: Boolean(mig.gasSettings.shuffleQuestions),
          shuffleOptions: Boolean(mig.gasSettings.shuffleOptions),
          customCodeGs: String(mig.gasSettings.customCodeGs || '').slice(0, 120000),
          primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
        };
      }
      (mig.participants || []).forEach((p: any, idx: number) => {
        const docId = String(p.id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
        mockFirestoreState.collections.students.set(docId, {
          id: docId,
          name: p.name,
          nisn: idx === 0 && opts?.mutateFirstStudentNisn ? opts.mutateFirstStudentNisn : p.nisn,
          kelas: p.kelas,
          status: p.status,
          primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
        });
      });
      (mig.rooms || []).forEach((r: any, idx: number) => {
        if (opts?.omitSecondRoom && idx === 1) return;
        const tok = String(r.token).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
        mockFirestoreState.collections.exams.set(tok, {
          token: tok,
          quizTitle: r.quizTitle,
          subject: r.subject,
          grade: r.grade,
          totalQuestions: r.totalQuestions,
          durationMinutes: r.durationMinutes,
          maxViolations: r.maxViolations,
          isActive: r.isActive,
          isExamStarted: r.isExamStarted,
          primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
        });
      });
      (mig.teachers || []).forEach((t: any) => {
        const docId = String(t.id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
        mockFirestoreState.collections.teacherAccounts.set(docId, {
          id: docId,
          email: String(t.email || '').toLowerCase(),
          name: t.name,
          role: t.role,
          primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
        });
      });
      (mig.allowlist?.accounts || []).forEach((a: any) => {
        const cleanEmail = String(a.email || '').trim().toLowerCase();
        if (!cleanEmail || cleanEmail === LEGACY_REMOVED_EMAIL) return;
        const docId = cleanEmail.replace(/[^a-z0-9_-]/g, '_').slice(0, 128);
        mockFirestoreState.collections.allowedAccounts.set(docId, {
          id: docId,
          email: cleanEmail,
          displayName: a.displayName,
          role: a.role,
          isActive: a.isActive !== false,
          primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
        });
      });
      (mig.examResults || []).forEach((er: any) => {
        const docId = String(er.id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
        mockFirestoreState.collections.examResults.set(docId, {
          id: docId,
          token: String(er.token || '').trim().toUpperCase(),
          studentName: er.studentName,
          nisn: er.nisn || '-',
          score: er.score,
          maxScore: er.maxScore,
          primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
        });
      });
    };

    // Zero-trust 3: Empty primaryAdminEmail in Firestore MUST fail 422
    populateMockFirestore({ primaryAdminEmail: '' });
    const emptyPrimaryRes = await apiFetch('/api/admin/storage/verify-migration', {
      method: 'POST',
      rawHeaders: {
        Cookie: `teacher_session=${primaryJwt}`,
        Authorization: `Bearer ${VALID_FIREBASE_ID_TOKEN}`,
      },
      body: JSON.stringify({ backupId: bkpRes.body.backup.backupId }),
    });
    assert.equal(emptyPrimaryRes.status, 422);
    assert.equal(emptyPrimaryRes.body?.verified, false);
    assert.equal(fs.existsSync(migrationVerifyReceiptPath), false);

    // Zero-trust 4: Wrong / legacy primaryAdminEmail in Firestore MUST fail 422
    populateMockFirestore({ primaryAdminEmail: LEGACY_REMOVED_EMAIL });
    const legacyPrimaryRes = await apiFetch('/api/admin/storage/verify-migration', {
      method: 'POST',
      rawHeaders: {
        Cookie: `teacher_session=${primaryJwt}`,
        Authorization: `Bearer ${VALID_FIREBASE_ID_TOKEN}`,
      },
      body: JSON.stringify({ backupId: bkpRes.body.backup.backupId }),
    });
    assert.equal(legacyPrimaryRes.status, 422);
    assert.equal(legacyPrimaryRes.body?.verified, false);
    assert.equal(fs.existsSync(migrationVerifyReceiptPath), false);

    // Zero-trust 5: Matching count BUT mismatched student NISN field MUST fail 422 (document identity check!)
    populateMockFirestore({ mutateFirstStudentNisn: '0000000000-TAMPERED' });
    const mismatchFieldRes = await apiFetch('/api/admin/storage/verify-migration', {
      method: 'POST',
      rawHeaders: {
        Cookie: `teacher_session=${primaryJwt}`,
        Authorization: `Bearer ${VALID_FIREBASE_ID_TOKEN}`,
      },
      body: JSON.stringify({ backupId: bkpRes.body.backup.backupId }),
    });
    assert.equal(mismatchFieldRes.status, 422);
    assert.equal(mismatchFieldRes.body?.verified, false);
    assert.equal(fs.existsSync(migrationVerifyReceiptPath), false);

    // Zero-trust 6: Complete, identity-exact Firestore state (with 403 list fallback to :runQuery) succeeds 200 & writes receipt!
    populateMockFirestore();
    const matchVerify = await apiFetch('/api/admin/storage/verify-migration', {
      method: 'POST',
      rawHeaders: {
        Cookie: `teacher_session=${primaryJwt}`,
        Authorization: `Bearer ${VALID_FIREBASE_ID_TOKEN}`,
      },
      body: JSON.stringify({
        backupId: bkpRes.body.backup.backupId,
        // Even if client sends wrong/stale counts, server trusts Firestore directly!
        firestoreCounts: { students: 0, exams: 0 },
      }),
    });
    assert.equal(matchVerify.status, 200);
    assert.equal(matchVerify.body?.verified, true);
    assert.equal(matchVerify.body?.verificationSource, 'firestore_server_rest');
    assert.equal(matchVerify.body?.comparison?.primaryAdminEmail?.ok, true);
    assert.equal(matchVerify.body?.comparison?.participants?.ok, true);
    assert.equal(matchVerify.body?.comparison?.rooms?.ok, true);
    assert.equal(matchVerify.body?.comparison?.gasSettings?.ok, true);
    assert.equal(fs.existsSync(migrationVerifyReceiptPath), true);
  } finally {
    for (const name of REAL_DATA_FILES) {
      const p = path.resolve(tempDataDir, name);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
    serverModule.reloadStorageStateFromDiskForTest();
  }

  // Verify original workspace JSON checksums remained untouched throughout
  assert.deepEqual(captureWorkspaceChecksums(), workspaceChecksumsBefore);
});

// =========================================================================
// 5. RESTART SURVIVAL (SOALPINTAR_DATA_DIR), HYDRATION & CHECKSUM RESTORE
// =========================================================================
test('5. State survives simulated restart via SOALPINTAR_DATA_DIR, cloud hydration merges non-destructively, and restore enforces SHA-256', async () => {
  const { teacherId: primaryId } = serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    adminUid: PRIMARY_ADMIN_UID,
    name: 'Admin Utama Persist',
    password: ADMIN_PASS,
    allowlistEnabled: true,
  });
  const primaryJwt = await mintTeacherJwt({
    sub: primaryId,
    email: PRIMARY_ADMIN_EMAIL,
    role: 'Admin Sekolah',
  });

  // Persist allowlist & secondary teacher via real HTTP endpoints so disk files survive simulated restart
  const syncAllowRes = await apiFetch('/api/auth/allowlist-sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
      allowlistEnabled: true,
      accounts: [
        {
          id: 'acc_guru_persist',
          email: GURU_EMAIL,
          displayName: 'Guru Persist',
          role: 'Guru Mapel',
          isActive: true,
        },
      ],
    }),
  });
  assert.equal(syncAllowRes.status, 200);

  const createTeacherRes = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      name: 'Guru Persist',
      email: GURU_EMAIL,
      password: GURU_PASS,
      subject: 'IPA',
      role: 'Guru Mapel',
    }),
  });
  assert.equal(createTeacherRes.status, 201);
  const persistedGuruId = String(createTeacherRes.body?.teacher?.id || '');
  assert.ok(persistedGuruId);

  // Seed participants + room + GAS + allowlist + exam results into tempDataDir
  await apiFetch('/api/participants/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      replaceExisting: true,
      participants: [
        {
          id: 'p-1',
          name: 'Ahmad Fauzi',
          nisn: '0011223344',
          kelas: '8A',
          status: 'Aktif',
          accessCode: '7654321',
        },
      ],
    }),
  });

  await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      token: 'UJIAN8A',
      quizTitle: 'ASAS IPA Kelas 8',
      subject: 'IPA',
      grade: '8',
      totalQuestions: 40,
      durationMinutes: 90,
      maxViolations: 3,
      isActive: true,
      isExamStarted: true,
    }),
  });

  const beforeSnap = serverModule.getStorageCountsSnapshotForTest();
  assert.equal(beforeSnap.participants, 1);
  assert.equal(beforeSnap.rooms, 1);
  assert.equal(beforeSnap.activeDataDir, path.resolve(tempDataDir));

  // Create verified pre-migration backup snapshot
  const bkpRes = await apiFetch('/api/admin/storage/backup-and-validate', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
  });
  assert.equal(bkpRes.status, 200);
  const backupFileName = String(bkpRes.body.backup.backupFileName);

  // Tampering SHA-256 or stripping sha256 MUST fail with 400
  const backupFilePath = path.resolve(tempDataDir, '.soalpintar-backups', backupFileName);
  const origJson = JSON.parse(fs.readFileSync(backupFilePath, 'utf-8'));

  const tamperedPath = path.resolve(
    tempDataDir,
    '.soalpintar-backups',
    'pre-migration-tampered.json'
  );
  fs.writeFileSync(tamperedPath, JSON.stringify({ ...origJson, sha256: 'deadbeef' }, null, 2));
  const tamperedRes = await apiFetch('/api/admin/storage/restore', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({ backupFileName: 'pre-migration-tampered.json' }),
  });
  assert.equal(tamperedRes.status, 400);

  const missingShaPath = path.resolve(
    tempDataDir,
    '.soalpintar-backups',
    'pre-migration-nosha.json'
  );
  const { sha256: _drop, ...withoutSha } = origJson;
  fs.writeFileSync(missingShaPath, JSON.stringify(withoutSha, null, 2));
  const noShaRes = await apiFetch('/api/admin/storage/restore', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({ backupFileName: 'pre-migration-nosha.json' }),
  });
  assert.equal(noShaRes.status, 400);

  // Simulate restart: reload state from persistent SOALPINTAR_DATA_DIR
  serverModule.reloadStorageStateFromDiskForTest();
  // Re-attach primary admin in-memory fixture (already persisted allowlist & guru on disk survived reload)
  serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    adminUid: PRIMARY_ADMIN_UID,
    teacherId: primaryId,
    name: 'Admin Utama Persist',
    password: ADMIN_PASS,
    allowlistEnabled: true,
  });
  const afterReload = serverModule.getStorageCountsSnapshotForTest();
  assert.equal(afterReload.participants, 1);
  assert.equal(afterReload.rooms, 1);
  assert.equal(afterReload.teachers, 2); // primary admin + persisted Guru Persist reloaded from disk
  assert.equal(afterReload.allowlistAccounts, 1);
  assert.equal(afterReload.primaryAdminEmail, PRIMARY_ADMIN_EMAIL);

  // Confirm persisted Guru Persist can still authenticate after simulated restart
  const guruAfterRestart = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({ email: GURU_EMAIL, password: GURU_PASS }),
  });
  assert.equal(guruAfterRestart.status, 200);
  assert.equal(guruAfterRestart.body?.teacher?.email, GURU_EMAIL);

  // Hydrate missing data from Firestore cloud non-destructively (existing p-1 kept, p-2 & result added, removed legacy email blocked)
  const hydrateRes = await apiFetch('/api/admin/storage/hydrate-from-cloud', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      participants: [
        {
          id: 'p-1',
          name: 'Should Not Duplicate',
          nisn: '0011223344',
          kelas: '8A',
          status: 'Aktif',
          accessCode: '7654321',
        },
        {
          id: 'p-2',
          name: 'Siti Aisyah',
          nisn: '0099887766',
          kelas: '8B',
          status: 'Aktif',
          accessCode: '1122334',
        },
      ],
      rooms: [
        {
          token: 'UJIAN8B',
          quizTitle: 'ASAS Matematika Kelas 8',
          subject: 'Matematika',
          grade: '8',
          totalQuestions: 35,
          durationMinutes: 90,
          maxViolations: 3,
          isActive: true,
          isExamStarted: true,
        },
      ],
      examResults: [
        {
          id: 'res-1',
          studentName: 'Ahmad Fauzi',
          nisn: '0011223344',
          kelas: '8A',
          token: 'UJIAN8A',
          score: 90,
          maxScore: 100,
          percentage: 90,
          statusKetuntasan: 'Tuntas',
          submittedAt: new Date().toISOString(),
          violations: 0,
        },
      ],
      gasSettings: {
        webAppUrl: 'https://script.google.com/macros/s/demo/exec',
        guruName: 'Admin SMPN 1 Pabedilan',
        shuffleQuestions: true,
        shuffleOptions: false,
        customCodeGs: 'function doGet() {}',
      },
      allowlist: {
        allowlistEnabled: true,
        accounts: [
          {
            email: LEGACY_REMOVED_EMAIL,
            displayName: 'Removed Legacy Admin',
            role: 'Admin Sekolah',
            isActive: true,
          },
          {
            email: 'guru.baru.cloud@smpn1pabedilan.sch.id',
            displayName: 'Guru Baru Cloud',
            role: 'Guru Mapel',
            isActive: true,
          },
        ],
      },
    }),
  });
  assert.equal(hydrateRes.status, 200);
  assert.equal(hydrateRes.body?.stats?.participantsAdded, 1);
  assert.equal(hydrateRes.body?.stats?.roomsAdded, 1);
  assert.equal(hydrateRes.body?.stats?.examResultsAdded, 1);
  assert.equal(hydrateRes.body?.stats?.gasSettingsHydrated, true);
  assert.equal(hydrateRes.body?.stats?.allowlistAccountsAdded, 1); // Legacy email skipped!
  assert.equal(hydrateRes.body?.counts?.participants, 2);
  assert.equal(hydrateRes.body?.counts?.rooms, 2);

  // Verify download endpoint returns exact SHA-256 verified backup bundle
  const downloadRes = await apiFetch(`/api/admin/storage/backups/${encodeURIComponent(backupFileName)}`, {
    method: 'GET',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
  });
  assert.equal(downloadRes.status, 200);
  const downloadedBundle = downloadRes.body;
  assert.equal(downloadedBundle?.sha256, bkpRes.body.backup.sha256);

  // Verify uploaded backupBundle with tampered sha256 fails 400, and valid bundle succeeds
  const badBundleRes = await apiFetch('/api/admin/storage/restore', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      backupBundle: { ...downloadedBundle, sha256: 'badsha256hash' },
    }),
  });
  assert.equal(badBundleRes.status, 400);

  // Verify verified backup restore rolls back cleanly + creates safety snapshot
  const restoreOk = await apiFetch('/api/admin/storage/restore', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({ backupBundle: downloadedBundle }),
  });
  assert.equal(restoreOk.status, 200);
  assert.equal(restoreOk.body?.counts?.participants, 1);
  assert.equal(restoreOk.body?.counts?.rooms, 1);
  assert.ok(restoreOk.body?.safetyBackupId);

  // Simulate complete container loss (empty local JSON + empty runtime memory) and test direct Firestore hydration (fetchFromFirestore: true)
  for (const entry of fs.readdirSync(tempDataDir)) {
    fs.rmSync(path.resolve(tempDataDir, entry), { recursive: true, force: true });
  }
  serverModule.reloadStorageStateFromDiskForTest();
  serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    adminUid: PRIMARY_ADMIN_UID,
    teacherId: primaryId,
    name: 'Admin Utama Persist',
    password: ADMIN_PASS,
    allowlistEnabled: true,
  });
  mockFirestoreEnforceListRules = true;
  mockFirestoreState.systemSettingsPrimary = {
    id: 'primary',
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    allowlistEnabled: true,
  };
  mockFirestoreState.collections.students.set('p-cloud-1', {
    id: 'p-cloud-1',
    name: 'Nadia Cloud',
    nisn: '5544332211',
    kelas: '9C',
    status: 'Aktif',
    accessCode: '6543210',
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
  });
  mockFirestoreState.collections.exams.set('CLOUD01', {
    token: 'CLOUD01',
    quizTitle: 'Ujian Cloud Recovery',
    subject: 'IPS',
    grade: '9',
    totalQuestions: 30,
    durationMinutes: 60,
    maxViolations: 3,
    isActive: true,
    isExamStarted: true,
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
  });

  const directHydrateRes = await apiFetch('/api/admin/storage/hydrate-from-cloud', {
    method: 'POST',
    rawHeaders: {
      Cookie: `teacher_session=${primaryJwt}`,
      Authorization: `Bearer ${VALID_FIREBASE_ID_TOKEN}`,
    },
    body: JSON.stringify({ fetchFromFirestore: true }),
  });
  assert.equal(directHydrateRes.status, 200);
  assert.equal(directHydrateRes.body?.stats?.participantsAdded, 1);
  assert.equal(directHydrateRes.body?.stats?.roomsAdded, 1);
  assert.equal(directHydrateRes.body?.counts?.participants, 1);
  assert.equal(directHydrateRes.body?.counts?.rooms, 1);
});

// =========================================================================
// 6. ALL 4 PORTAL LOGINS WITH ACTIVE REDIS UNDER PRODUCTION FAIL-CLOSED MODE
// =========================================================================
test('6. All 4 portals succeed when Redis REST is active under strict production fail-closed mode', async () => {
  process.env.RATE_LIMIT_REDIS_REST_URL = mockRedisUrl;
  process.env.RATE_LIMIT_REDIS_REST_TOKEN = TEST_REDIS_TOKEN;
  process.env.SOALPINTAR_FORCE_REDIS_FAIL_CLOSED = '1';

  const { teacherId: primaryId } = serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    adminUid: PRIMARY_ADMIN_UID,
    name: 'Admin Utama',
    password: ADMIN_PASS,
    allowlistEnabled: false,
  });
  const primaryJwt = await mintTeacherJwt({
    sub: primaryId,
    email: PRIMARY_ADMIN_EMAIL,
    role: 'Admin Sekolah',
  });

  // Create Guru Mapel & Pengawas
  const guruCreate = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      name: 'Guru Storage',
      email: GURU_EMAIL,
      password: GURU_PASS,
      subject: 'Bahasa Indonesia',
      role: 'Guru Mapel',
    }),
  });
  assert.equal(guruCreate.status, 201);

  const pengawasCreate = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      name: 'Pengawas Storage',
      email: PENGAWAS_EMAIL,
      password: PENGAWAS_PASS,
      role: 'Pengawas',
    }),
  });
  assert.equal(pengawasCreate.status, 201);

  // Seed room & participant
  await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      token: 'PRD01',
      quizTitle: 'Ujian Produksi Redis',
      subject: 'IPA',
      grade: '9',
      totalQuestions: 25,
      durationMinutes: 60,
      maxViolations: 3,
      isActive: true,
      isExamStarted: true,
      googleFormUrl: 'https://docs.google.com/forms/d/e/prd01/viewform',
    }),
  });
  await apiFetch('/api/participants/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      replaceExisting: true,
      participants: [
        {
          id: 'stu-prd-1',
          name: 'Dewi Lestari',
          nisn: '9988776655',
          kelas: '9A',
          status: 'Aktif',
          accessCode: '5432198',
        },
      ],
    }),
  });

  // 1) Admin Utama login
  const adminLogin = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({ email: PRIMARY_ADMIN_EMAIL, password: ADMIN_PASS }),
  });
  assert.equal(adminLogin.status, 200);
  assert.equal(adminLogin.body?.teacher?.isPrimaryAdmin, true);

  // 2) Guru Mapel login
  const guruLogin = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({ email: GURU_EMAIL, password: GURU_PASS }),
  });
  assert.equal(guruLogin.status, 200);
  assert.equal(guruLogin.body?.teacher?.role, 'Guru Mapel');

  // 3) Pengawas login
  const pengawasLogin = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({ email: PENGAWAS_EMAIL, password: PENGAWAS_PASS }),
  });
  assert.equal(pengawasLogin.status, 200);
  assert.equal(pengawasLogin.body?.teacher?.role, 'Pengawas');

  // 4) Peserta Ujian verify-access + student-login
  const verifyRes = await apiFetch('/api/portal/participants/verify-access', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Dewi Lestari',
      nisn: '9988776655',
      token: 'PRD01',
      accessCode: '5432198',
      deviceId: 'DEV-PRD-1',
    }),
  });
  assert.equal(verifyRes.status, 200);
  assert.equal(verifyRes.body?.verified, true);
  assert.ok(verifyRes.body?.studentSessionToken);

  const studentLogin = await apiFetch('/api/student-login', {
    method: 'POST',
    rawHeaders: { 'X-Student-Session': verifyRes.body.studentSessionToken },
    body: JSON.stringify({
      name: 'Dewi Lestari',
      nisn: '9988776655',
      kelas: '9A',
      token: 'PRD01',
      accessCode: '5432198',
      deviceId: 'DEV-PRD-1',
    }),
  });
  assert.equal(studentLogin.status, 200);
  assert.equal(studentLogin.body?.success, true);
  assert.ok(studentLogin.body?.studentSessionToken);
  assert.equal(
    studentLogin.body?.room?.googleFormUrl,
    'https://docs.google.com/forms/d/e/prd01/viewform'
  );
});

// =========================================================================
// 7. EPHEMERAL CONTAINER FILESYSTEM VS VERIFIED PERSISTENT VOLUME DETECTION
// =========================================================================
test('7. detectFilesystemPersistence flags overlay/tmpfs as ephemeral even when SOALPINTAR_DATA_DIR is set', () => {
  const sampleProcMounts = [
    'overlay / overlay rw,relatime,lowerdir=/a,upperdir=/b,workdir=/c 0 0',
    'tmpfs /tmp tmpfs rw,nosuid,nodev 0 0',
    '/dev/sdb /mnt/soalpintar-data ext4 rw,relatime 0 0',
  ].join('\n');

  const tmpDetect = detectFilesystemPersistence('/tmp/soalpintar-dir', sampleProcMounts);
  assert.equal(tmpDetect.fsType, 'tmpfs');
  assert.equal(tmpDetect.isEphemeralFs, true);

  const rootOverlayDetect = detectFilesystemPersistence('/app/applet', sampleProcMounts);
  assert.equal(rootOverlayDetect.fsType, 'overlay');
  assert.equal(rootOverlayDetect.isEphemeralFs, true);

  const persistentDetect = detectFilesystemPersistence('/mnt/soalpintar-data/sub', sampleProcMounts);
  assert.equal(persistentDetect.fsType, 'ext4');
  assert.equal(persistentDetect.isEphemeralFs, false);
});

// =========================================================================
// 8. PHASE 1 MIGRATION VERIFICATION HARDENING (ZERO-TRUST, RBAC, STARTER TIER)
// =========================================================================
test('8. Phase 1 migration verification enforces Primary Admin RBAC, email_verified, Starter Tier fail-closed 403, field-identity matching, and full report', async () => {
  const { teacherId: primaryId } = serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    adminUid: PRIMARY_ADMIN_UID,
    name: 'Admin Utama',
    password: ADMIN_PASS,
    allowlistEnabled: true,
  });
  const primaryJwt = await mintTeacherJwt({
    sub: primaryId,
    email: PRIMARY_ADMIN_EMAIL,
    role: 'Admin Sekolah',
  });

  // Sync allowlist so secondary Admin Sekolah, Guru Mapel, and Pengawas accounts are allowed
  const SECONDARY_ADMIN_EMAIL = 'wakil.admin@smpn1pabedilan.sch.id';
  const syncAllow = await apiFetch('/api/auth/allowlist-sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
      allowlistEnabled: true,
      accounts: [
        {
          id: 'acc_admin2',
          email: SECONDARY_ADMIN_EMAIL,
          displayName: 'Admin Sekolah 2',
          role: 'Admin Sekolah',
          isActive: true,
        },
        {
          id: 'acc_guru1',
          email: GURU_EMAIL,
          displayName: 'Guru Mapel 1',
          role: 'Guru Mapel',
          isActive: true,
        },
        {
          id: 'acc_pengawas1',
          email: PENGAWAS_EMAIL,
          displayName: 'Pengawas 1',
          role: 'Pengawas',
          isActive: true,
        },
      ],
    }),
  });
  assert.equal(syncAllow.status, 200);

  const guruCreate = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      name: 'Guru Mapel 1',
      email: GURU_EMAIL,
      password: GURU_PASS,
      subject: 'IPA',
      role: 'Guru Mapel',
    }),
  });
  assert.equal(guruCreate.status, 201);
  const guruJwt = await mintTeacherJwt({
    sub: String(guruCreate.body.teacher.id),
    email: GURU_EMAIL,
    role: 'Guru Mapel',
  });

  const pengawasCreate = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      name: 'Pengawas 1',
      email: PENGAWAS_EMAIL,
      password: PENGAWAS_PASS,
      role: 'Pengawas',
    }),
  });
  assert.equal(pengawasCreate.status, 201);
  const pengawasJwt = await mintTeacherJwt({
    sub: String(pengawasCreate.body.teacher.id),
    email: PENGAWAS_EMAIL,
    role: 'Pengawas',
  });

  const secondaryAdminCreate = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      name: 'Admin Sekolah 2',
      email: SECONDARY_ADMIN_EMAIL,
      password: ADMIN_PASS,
      role: 'Admin Sekolah',
    }),
  });
  assert.equal(secondaryAdminCreate.status, 201);
  const secondaryAdminJwt = await mintTeacherJwt({
    sub: String(secondaryAdminCreate.body.teacher.id),
    email: SECONDARY_ADMIN_EMAIL,
    role: 'Admin Sekolah',
  });

  // Seed room & participant + log in student
  await apiFetch('/api/rooms', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      token: 'PH1TEST',
      title: 'Ujian Tahap 1',
      quizTitle: 'Ujian Tahap 1',
      subject: 'IPA',
      grade: '9',
      totalQuestions: 25,
      durationMinutes: 60,
      maxViolations: 3,
      isActive: true,
      isExamStarted: true,
      googleFormUrl: 'https://docs.google.com/forms/d/e/ph1/viewform',
    }),
  });
  await apiFetch('/api/participants/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      replaceExisting: true,
      participants: [
        {
          id: 'stu-ph1-1',
          name: 'Rina Kusuma',
          nisn: '8877665544',
          kelas: '9A',
          status: 'Aktif',
          accessCode: '7766554',
        },
      ],
    }),
  });

  const verifyStudentRes = await apiFetch('/api/portal/participants/verify-access', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Rina Kusuma',
      nisn: '8877665544',
      token: 'PH1TEST',
      accessCode: '7766554',
      deviceId: 'DEV-PH1',
    }),
  });
  assert.equal(verifyStudentRes.status, 200);
  const studentSessionToken = String(verifyStudentRes.body.studentSessionToken);

  // Seed 1 exam result & GAS settings
  await apiFetch('/api/exam-results', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      id: 'res-ph1-1',
      studentName: 'Rina Kusuma',
      nisn: '8877665544',
      kelas: '9A',
      token: 'PH1TEST',
      score: 92,
      maxScore: 100,
      percentage: 92,
      statusKetuntasan: 'Tuntas',
      submittedAt: new Date().toISOString(),
      violations: 0,
    }),
  });

  const gasSeedRes = await apiFetch('/api/gas/settings', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      explicitAdminSave: true,
      webAppUrl: 'https://script.google.com/macros/s/ph1/exec',
      guruName: 'Admin SMPN 1 Pabedilan',
      customCodeGs: 'function doGet() { return "PH1"; }',
    }),
  });
  assert.equal(gasSeedRes.status, 200);

  // 8A. RBAC checks: student, Guru Mapel, Pengawas, secondary Admin Sekolah MUST all be blocked
  for (const endpoint of ['/api/admin/storage/verify-migration', '/api/admin/storage/backup-and-validate']) {
    const stuHeaderBlock = await apiFetch(endpoint, {
      method: 'POST',
      rawHeaders: {
        'X-Student-Session': studentSessionToken,
      },
      body: JSON.stringify({}),
    });
    assert.equal(stuHeaderBlock.status, 401, `Student session header must be blocked on ${endpoint}`);

    const stuBearerBlock = await apiFetch(endpoint, {
      method: 'POST',
      rawHeaders: {
        Authorization: `Bearer ${studentSessionToken}`,
      },
      body: JSON.stringify({}),
    });
    assert.equal(stuBearerBlock.status, 401, `Student Bearer token must be blocked on ${endpoint}`);

    const guruBlock = await apiFetch(endpoint, {
      method: 'POST',
      rawHeaders: {
        Cookie: `teacher_session=${guruJwt}`,
        Authorization: `Bearer ${GURU_FIREBASE_ID_TOKEN}`,
      },
      body: JSON.stringify({}),
    });
    assert.equal(guruBlock.status, 403, `Guru Mapel must be blocked on ${endpoint}`);

    const guruCookieOnlyBlock = await apiFetch(endpoint, {
      method: 'POST',
      rawHeaders: {
        Cookie: `teacher_session=${guruJwt}`,
      },
      body: JSON.stringify({}),
    });
    assert.equal(guruCookieOnlyBlock.status, 403, `Guru Mapel cookie must be blocked on ${endpoint}`);

    const pengawasBlock = await apiFetch(endpoint, {
      method: 'POST',
      rawHeaders: {
        Cookie: `teacher_session=${pengawasJwt}`,
        Authorization: `Bearer ${PENGAWAS_FIREBASE_ID_TOKEN}`,
      },
      body: JSON.stringify({}),
    });
    assert.equal(pengawasBlock.status, 403, `Pengawas must be blocked on ${endpoint}`);

    const pengawasCookieOnlyBlock = await apiFetch(endpoint, {
      method: 'POST',
      rawHeaders: {
        Cookie: `teacher_session=${pengawasJwt}`,
      },
      body: JSON.stringify({}),
    });
    assert.equal(pengawasCookieOnlyBlock.status, 403, `Pengawas cookie must be blocked on ${endpoint}`);

    const admin2Block = await apiFetch(endpoint, {
      method: 'POST',
      rawHeaders: {
        Cookie: `teacher_session=${secondaryAdminJwt}`,
        Authorization: `Bearer ${OTHER_FIREBASE_ID_TOKEN}`,
      },
      body: JSON.stringify({}),
    });
    assert.equal(admin2Block.status, 403, `Secondary Admin Sekolah must be blocked on ${endpoint}`);
  }

  // 8B. Unverified Firebase email_verified MUST be rejected 403 both at requireAuth Bearer & inside verify-migration
  const unverifiedBearerRes = await apiFetch('/api/admin/storage/verify-migration', {
    method: 'POST',
    rawHeaders: {
      Cookie: `teacher_session=${primaryJwt}`,
      Authorization: `Bearer ${UNVERIFIED_FIREBASE_ID_TOKEN}`,
    },
    body: JSON.stringify({}),
  });
  assert.equal(unverifiedBearerRes.status, 403);

  const unverifiedBodyRes = await apiFetch('/api/admin/storage/verify-migration', {
    method: 'POST',
    rawHeaders: {
      Cookie: `teacher_session=${primaryJwt}`,
    },
    body: JSON.stringify({ firebaseIdToken: UNVERIFIED_FIREBASE_ID_TOKEN }),
  });
  assert.equal(unverifiedBodyRes.status, 403);
  assert.equal(unverifiedBodyRes.body?.status, 'NOT VERIFIED');
  assert.equal(unverifiedBodyRes.body?.verified, false);
  assert.equal(unverifiedBodyRes.body?.code, 'firebase_email_unverified');
  assert.equal(unverifiedBodyRes.body?.verificationReport?.status, 'NOT VERIFIED');

  // 8C. Starter Tier Firestore Security Rules 403 denial MUST fail closed with NOT VERIFIED & invalidate stale receipt
  const staleReceiptDir = path.resolve(tempDataDir, '.soalpintar-backups');
  fs.mkdirSync(staleReceiptDir, { recursive: true });
  const staleReceiptPath = path.resolve(staleReceiptDir, 'migration-verified.json');
  fs.writeFileSync(
    staleReceiptPath,
    JSON.stringify({ status: 'MIGRATION VERIFIED', verified: true }, null, 2)
  );
  assert.equal(fs.existsSync(staleReceiptPath), true);

  mockFirestoreDenyAllMode = true;
  const starterDenyRes = await apiFetch('/api/admin/storage/verify-migration', {
    method: 'POST',
    rawHeaders: {
      Cookie: `teacher_session=${primaryJwt}`,
      Authorization: `Bearer ${VALID_FIREBASE_ID_TOKEN}`,
    },
    body: JSON.stringify({}),
  });
  assert.equal(starterDenyRes.status, 403);
  assert.equal(starterDenyRes.body?.status, 'NOT VERIFIED');
  assert.equal(starterDenyRes.body?.verified, false);
  assert.equal(starterDenyRes.body?.code, 'firestore_forbidden');
  assert.equal(starterDenyRes.body?.verificationReport?.status, 'NOT VERIFIED');
  assert.equal(starterDenyRes.body?.verificationReport?.primaryAdminStatus?.ok, false);
  assert.equal(starterDenyRes.body?.verificationReport?.destination?.counts?.students, null);
  assert.equal(fs.existsSync(staleReceiptPath), false);

  // Confirm status endpoint does not expose a stale verified receipt after failed run
  const statusAfterFail = await apiFetch('/api/admin/storage-redis-status', {
    method: 'GET',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
  });
  assert.equal(statusAfterFail.status, 200);
  assert.equal(statusAfterFail.body?.storage?.lastMigrationVerification, null);

  // 8D. Even if a collection has 0 local docs, 403 on BOTH GET list & :runQuery MUST fail 403 NOT VERIFIED
  mockFirestoreDenyAllMode = false;
  mockFirestoreEnforceListRules = true;
  mockFirestoreDenyRunQueryCollections.add('students');
  mockFirestoreState.systemSettingsPrimary = {
    id: 'primary',
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    allowlistEnabled: true,
  };
  await apiFetch('/api/participants/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({ replaceExisting: true, participants: [] }),
  });
  const emptyList403Res = await apiFetch('/api/admin/storage/verify-migration', {
    method: 'POST',
    rawHeaders: {
      Cookie: `teacher_session=${primaryJwt}`,
      Authorization: `Bearer ${VALID_FIREBASE_ID_TOKEN}`,
    },
    body: JSON.stringify({}),
  });
  assert.equal(emptyList403Res.status, 403);
  assert.equal(emptyList403Res.body?.status, 'NOT VERIFIED');
  assert.equal(emptyList403Res.body?.verified, false);

  // Re-seed participant & clear :runQuery denial for full identity mismatch checks
  mockFirestoreDenyRunQueryCollections.clear();
  await apiFetch('/api/participants/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      replaceExisting: true,
      participants: [
        {
          id: 'stu-ph1-1',
          name: 'Rina Kusuma',
          nisn: '8877665544',
          kelas: '9A',
          status: 'Aktif',
          accessCode: '7766554',
        },
      ],
    }),
  });

  const seedCompleteFirestore = (mutate?: (state: typeof mockFirestoreState) => void) => {
    resetMockFirestoreState();
    mockFirestoreEnforceListRules = true;
    mockFirestoreState.systemSettingsPrimary = {
      id: 'primary',
      primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
      allowlistEnabled: true,
      migrationApproved: false,
    };
    mockFirestoreState.webAppSettingsPrimary = {
      id: 'primary',
      webAppUrl: 'https://script.google.com/macros/s/ph1/exec',
      guruName: 'Admin SMPN 1 Pabedilan',
      customCodeGs: 'function doGet() { return "PH1"; }',
      primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    };
    mockFirestoreState.collections.students.set('stu-ph1-1', {
      id: 'stu-ph1-1',
      name: 'Rina Kusuma',
      nisn: '8877665544',
      kelas: '9A',
      status: 'Aktif',
      primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    });
    mockFirestoreState.collections.exams.set('PH1TEST', {
      token: 'PH1TEST',
      quizTitle: 'Ujian Tahap 1',
      primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    });
    mockFirestoreState.collections.teacherAccounts.set(primaryId, {
      id: primaryId,
      email: PRIMARY_ADMIN_EMAIL,
      role: 'Admin Sekolah',
      primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    });
    mockFirestoreState.collections.teacherAccounts.set(guruCreate.body.teacher.id, {
      id: guruCreate.body.teacher.id,
      email: GURU_EMAIL,
      role: 'Guru Mapel',
      primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    });
    mockFirestoreState.collections.teacherAccounts.set(pengawasCreate.body.teacher.id, {
      id: pengawasCreate.body.teacher.id,
      email: PENGAWAS_EMAIL,
      role: 'Pengawas',
      primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    });
    mockFirestoreState.collections.teacherAccounts.set(secondaryAdminCreate.body.teacher.id, {
      id: secondaryAdminCreate.body.teacher.id,
      email: SECONDARY_ADMIN_EMAIL,
      role: 'Admin Sekolah',
      primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    });
    for (const acc of [
      { email: SECONDARY_ADMIN_EMAIL, role: 'Admin Sekolah', isActive: true },
      { email: GURU_EMAIL, role: 'Guru Mapel', isActive: true },
      { email: PENGAWAS_EMAIL, role: 'Pengawas', isActive: true },
    ]) {
      const id = acc.email.replace(/[^a-z0-9_-]/g, '_');
      mockFirestoreState.collections.allowedAccounts.set(id, {
        id,
        email: acc.email,
        role: acc.role,
        isActive: acc.isActive,
        primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
      });
    }
    mockFirestoreState.collections.examResults.set('res-ph1-1', {
      id: 'res-ph1-1',
      token: 'PH1TEST',
      studentName: 'Rina Kusuma',
      nisn: '8877665544',
      score: 92,
      maxScore: 100,
      primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    });
    mutate?.(mockFirestoreState);
  };

  // 8E. Mismatched teacher role -> 422 NOT VERIFIED
  seedCompleteFirestore((st) => {
    const rec = st.collections.teacherAccounts.get(guruCreate.body.teacher.id)!;
    rec.role = 'Pengawas';
  });
  const badRoleRes = await apiFetch('/api/admin/storage/verify-migration', {
    method: 'POST',
    rawHeaders: {
      Cookie: `teacher_session=${primaryJwt}`,
      Authorization: `Bearer ${VALID_FIREBASE_ID_TOKEN}`,
    },
    body: JSON.stringify({}),
  });
  assert.equal(badRoleRes.status, 422);
  assert.equal(badRoleRes.body?.status, 'NOT VERIFIED');
  assert.equal(badRoleRes.body?.verified, false);
  assert.ok(badRoleRes.body?.verificationReport?.unmatched?.byCollection?.teachers?.fieldMismatches?.length > 0);

  // 8F. Mismatched allowlist isActive -> 422 NOT VERIFIED
  seedCompleteFirestore((st) => {
    const id = GURU_EMAIL.replace(/[^a-z0-9_-]/g, '_');
    const rec = st.collections.allowedAccounts.get(id)!;
    rec.isActive = false;
  });
  const badAllowRes = await apiFetch('/api/admin/storage/verify-migration', {
    method: 'POST',
    rawHeaders: {
      Cookie: `teacher_session=${primaryJwt}`,
      Authorization: `Bearer ${VALID_FIREBASE_ID_TOKEN}`,
    },
    body: JSON.stringify({}),
  });
  assert.equal(badAllowRes.status, 422);
  assert.equal(badAllowRes.body?.status, 'NOT VERIFIED');
  assert.ok(badAllowRes.body?.verificationReport?.unmatched?.byCollection?.allowlistAccounts?.fieldMismatches?.length > 0);

  // 8G. Mismatched examResults score -> 422 NOT VERIFIED
  seedCompleteFirestore((st) => {
    const rec = st.collections.examResults.get('res-ph1-1')!;
    rec.score = 15;
  });
  const badScoreRes = await apiFetch('/api/admin/storage/verify-migration', {
    method: 'POST',
    rawHeaders: {
      Cookie: `teacher_session=${primaryJwt}`,
      Authorization: `Bearer ${VALID_FIREBASE_ID_TOKEN}`,
    },
    body: JSON.stringify({}),
  });
  assert.equal(badScoreRes.status, 422);
  assert.equal(badScoreRes.body?.status, 'NOT VERIFIED');
  assert.ok(badScoreRes.body?.verificationReport?.unmatched?.byCollection?.examResults?.fieldMismatches?.length > 0);

  // 8H. Mismatched GAS customCodeGs -> 422 NOT VERIFIED
  seedCompleteFirestore((st) => {
    st.webAppSettingsPrimary!.customCodeGs = 'function doGet() { return "TAMPERED"; }';
  });
  const badGasRes = await apiFetch('/api/admin/storage/verify-migration', {
    method: 'POST',
    rawHeaders: {
      Cookie: `teacher_session=${primaryJwt}`,
      Authorization: `Bearer ${VALID_FIREBASE_ID_TOKEN}`,
    },
    body: JSON.stringify({}),
  });
  assert.equal(badGasRes.status, 422);
  assert.equal(badGasRes.body?.status, 'NOT VERIFIED');
  assert.equal(badGasRes.body?.verificationReport?.unmatched?.byCollection?.gasSettings?.configMismatch, true);

  // 8I. Exact match across all 6 collections + Primary Admin + GAS -> 200 MIGRATION VERIFIED with complete report
  seedCompleteFirestore();
  const okRes = await apiFetch('/api/admin/storage/verify-migration', {
    method: 'POST',
    rawHeaders: {
      Cookie: `teacher_session=${primaryJwt}`,
      Authorization: `Bearer ${VALID_FIREBASE_ID_TOKEN}`,
    },
    body: JSON.stringify({
      firestoreCounts: {
        students: 999,
        exams: 999,
        hasWebAppSettings: false,
        allowedAccounts: 0,
        teacherAccounts: 0,
        examResults: 0,
        primaryAdminEmail: '',
      },
    }),
  });
  assert.equal(okRes.status, 200, `Expected 200 MIGRATION VERIFIED, got ${okRes.status}: ${JSON.stringify(okRes.body?.mismatches || okRes.body?.message)}`);
  assert.equal(okRes.body?.status, 'MIGRATION VERIFIED');
  assert.equal(okRes.body?.verified, true);
  assert.equal(okRes.body?.verifiedByEmail, PRIMARY_ADMIN_EMAIL);

  const report = okRes.body?.verificationReport;
  assert.ok(report);
  assert.equal(report.status, 'MIGRATION VERIFIED');
  assert.equal(report.source.counts.participants, 1);
  assert.equal(report.source.counts.rooms, 1);
  assert.equal(report.source.counts.teachers, 4);
  assert.equal(report.source.counts.allowlistAccounts, 3);
  assert.equal(report.source.counts.examResults, 1);
  assert.equal(report.source.counts.hasGasSettings, true);
  assert.equal(report.destination.counts.students, 1);
  assert.equal(report.destination.counts.exams, 1);
  assert.equal(report.destination.counts.teacherAccounts, 4);
  assert.equal(report.destination.counts.allowedAccounts, 3);
  assert.equal(report.destination.counts.examResults, 1);
  assert.equal(report.destination.counts.hasWebAppSettings, true);
  assert.equal(report.matched.counts.participants, 1);
  assert.equal(report.matched.counts.rooms, 1);
  assert.equal(report.matched.counts.teachers, 4);
  assert.equal(report.matched.counts.allowlistAccounts, 3);
  assert.equal(report.matched.counts.examResults, 1);
  assert.equal(report.matched.counts.gasSettings, true);
  assert.equal(report.matched.counts.primaryAdminEmail, true);
  assert.equal(report.unmatched.collections.length, 0);
  assert.equal(report.unmatched.reasons.length, 0);
  assert.equal(report.primaryAdminStatus.ok, true);
  assert.equal(report.primaryAdminStatus.matched, true);
  assert.equal(report.primaryAdminStatus.nonEmpty, true);
  assert.equal(report.primaryAdminStatus.expectedEmail, PRIMARY_ADMIN_EMAIL);
  assert.equal(report.primaryAdminStatus.firestoreEmail, PRIMARY_ADMIN_EMAIL);
});

// =========================================================================
// 9. EMPTY PRIMARY ADMIN EMAIL REJECTION IN AUDIT & VALIDATION
// =========================================================================
test('9. Empty primaryAdminEmail in .soalpintar-allowlist.json fails auditStorageFiles & validateMigrationCounts rejects missing identity maps', () => {
  const emptyAllowDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soalpintar-empty-admin-'));
  try {
    fs.writeFileSync(
      path.resolve(emptyAllowDir, '.soalpintar-allowlist.json'),
      JSON.stringify({
        primaryAdminEmail: '',
        allowlistEnabled: true,
        accounts: [],
      })
    );
    const audit = auditStorageFiles(emptyAllowDir);
    assert.equal(audit.validationPassed, false);
    assert.ok(audit.errors.some((e) => e.includes('primaryAdminEmail')));
    assert.equal(audit.summaryCounts.primaryAdminEmail, '');
  } finally {
    fs.rmSync(emptyAllowDir, { recursive: true, force: true });
  }

  // Unit check: matching raw numbers without expectedIdentities/firestoreDocs MUST return NOT VERIFIED
  const unitMissingIdentities = validateMigrationCounts({
    expected: {
      participants: 2,
      rooms: 1,
      hasGasSettings: false,
      allowlistAccounts: 0,
      teachers: 0,
      examResults: 0,
      primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    },
    firestoreCounts: {
      students: 2,
      exams: 1,
      hasWebAppSettings: false,
      allowedAccounts: 0,
      teacherAccounts: 0,
      examResults: 0,
      primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    },
  });
  assert.equal(unitMissingIdentities.verified, false);
  assert.equal(unitMissingIdentities.status, 'NOT VERIFIED');
  assert.equal(unitMissingIdentities.verificationReport.status, 'NOT VERIFIED');
});

// =========================================================================
// 10. SANITIZED BACKUP REDACTION, PER-FILE MANIFEST SHA-256 & NON-OVERWRITE
// =========================================================================
test('10. Sanitized backup strips ALL secrets, enforces per-file SHA-256 manifest integrity, and retains append-only snapshots', () => {
  const bkpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soalpintar-sanitized-bkp-'));
  try {
    fs.writeFileSync(
      path.resolve(bkpDir, '.soalpintar-participants.json'),
      JSON.stringify({
        participants: [
          {
            id: 'std-sec-1',
            name: 'Budi Santoso',
            nisn: '0099112233',
            kelas: '9A',
            status: 'Aktif',
            accessCode: '8877665',
          },
        ],
      })
    );
    fs.writeFileSync(
      path.resolve(bkpDir, '.soalpintar-rooms.json'),
      JSON.stringify({
        rooms: {
          MAT01: {
            token: 'MAT01',
            title: 'Matematika Kelas 9',
            subject: 'Matematika',
            grade: '9',
            totalQuestions: 40,
            durationMinutes: 90,
            maxViolations: 3,
            isActive: true,
            isExamStarted: true,
          },
        },
        completedFormLocks: {},
      })
    );
    fs.writeFileSync(
      path.resolve(bkpDir, '.soalpintar-teachers.json'),
      JSON.stringify({
        teachers: [
          {
            id: 't-sec-1',
            name: 'Guru Uji',
            email: GURU_EMAIL,
            role: 'Guru Mapel',
            status: 'Aktif',
            isActive: true,
            passwordHash: 'salt123:supersecretscryptdigest456',
            tokenVersion: 2,
          },
        ],
      })
    );
    fs.writeFileSync(
      path.resolve(bkpDir, '.soalpintar-gas-settings.json'),
      JSON.stringify({
        webAppUrl: 'https://script.google.com/macros/s/demo-sec/exec',
        guruName: 'Admin Uji',
        apiSecret: 'gas_secret_never_export_me',
        settingsPasswordHash: 'gassalt:gashash_never_export_me',
        shuffleQuestions: true,
        shuffleOptions: true,
        customCodeGs: 'function doGet() { return {}; }',
      })
    );
    fs.writeFileSync(
      path.resolve(bkpDir, '.soalpintar-allowlist.json'),
      JSON.stringify({
        primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
        allowlistEnabled: true,
        accounts: [
          {
            id: 'acc-1',
            email: GURU_EMAIL,
            displayName: 'Guru Uji',
            role: 'Guru Mapel',
            isActive: true,
          },
        ],
      })
    );
    fs.writeFileSync(
      path.resolve(bkpDir, '.soalpintar-open-exam-policy.json'),
      JSON.stringify({
        openExamModeEnabled: true,
        requireOpenExamAccessCode: true,
        openExamAccessCodeHash: 'opensalt:openhash_never_export_me',
        allowedRoomTokens: ['MAT01'],
        policyVersion: 3,
      })
    );
    fs.writeFileSync(
      path.resolve(bkpDir, '.soalpintar-rate-limits.json'),
      JSON.stringify({ transientBucket: { count: 99 } })
    );

    const first = createPreMigrationBackup(bkpDir, {
      projectId: 'gentle-magpie-mmn89',
      databaseId: 'test-db',
      exportedByEmail: PRIMARY_ADMIN_EMAIL,
    });
    assert.equal(first.schemaVersion, 'soalpintar-backup-v2');
    assert.equal(first.secretsSanitized, true);
    assert.equal(first.sourceIdentity.primaryAdminEmail, PRIMARY_ADMIN_EMAIL);

    const verified = readVerifiedBackupBundle(bkpDir, first.backupFileName);
    assert.equal(verified.manifestVerified, true);

    // Rate-limit transient file MUST be excluded
    assert.equal(Boolean(verified.parsed.files['.soalpintar-rate-limits.json']), false);

    // Secret values MUST NOT exist anywhere in raw backup file!
    assert.equal(verified.rawText.includes('8877665'), false);
    assert.equal(verified.rawText.includes('supersecretscryptdigest456'), false);
    assert.equal(verified.rawText.includes('gas_secret_never_export_me'), false);
    assert.equal(verified.rawText.includes('gashash_never_export_me'), false);
    assert.equal(verified.rawText.includes('openhash_never_export_me'), false);

    // Room token & safe presence flags MUST be preserved
    assert.equal(verified.parsed.files['.soalpintar-rooms.json'].rooms.MAT01.token, 'MAT01');
    assert.equal(
      verified.parsed.files['.soalpintar-participants.json'].participants[0].accessCode,
      undefined
    );
    assert.equal(
      verified.parsed.files['.soalpintar-participants.json'].participants[0].hasAccessCode,
      true
    );
    assert.equal(
      verified.parsed.files['.soalpintar-teachers.json'].teachers[0].passwordHash,
      undefined
    );
    assert.equal(
      verified.parsed.files['.soalpintar-teachers.json'].teachers[0].hasPasswordHash,
      true
    );
    assert.equal(
      verified.parsed.files['.soalpintar-gas-settings.json'].apiSecret,
      undefined
    );
    assert.equal(
      verified.parsed.files['.soalpintar-gas-settings.json'].hasApiSecret,
      true
    );
    assert.equal(
      verified.parsed.files['.soalpintar-open-exam-policy.json'].openExamAccessCodeHash,
      undefined
    );
    assert.equal(
      verified.parsed.files['.soalpintar-open-exam-policy.json'].hasOpenExamAccessCode,
      true
    );

    // Tampering a single inner file (even if top-level sha256 is recomputed!) MUST fail manifest check
    const innerTampered = JSON.parse(verified.rawText);
    innerTampered.files['.soalpintar-rooms.json'].rooms.MAT01.title = 'TAMPERED';
    const { sha256: _oldSha, ...withoutTopSha } = innerTampered;
    const recomputedTopSha = crypto
      .createHash('sha256')
      .update(JSON.stringify(withoutTopSha, null, 2), 'utf8')
      .digest('hex');
    innerTampered.sha256 = recomputedTopSha;
    assert.throws(
      () => verifyBackupBundleIntegrity(innerTampered),
      /manifest|checksum/i
    );

    // Append-only: second backup MUST NOT overwrite first backup
    const second = createPreMigrationBackup(bkpDir, {
      projectId: 'gentle-magpie-mmn89',
      databaseId: 'test-db',
      exportedByEmail: PRIMARY_ADMIN_EMAIL,
    });
    assert.notEqual(first.backupFileName, second.backupFileName);
    assert.equal(fs.existsSync(first.backupFilePath), true);
    assert.equal(fs.existsSync(second.backupFilePath), true);
  } finally {
    fs.rmSync(bkpDir, { recursive: true, force: true });
  }
});

// =========================================================================
// 11. SANITIZED RESTORE PRESERVES EXISTING SECRETS & INITIALIZES SAFE DEFAULTS
// =========================================================================
test('11. Restoring a sanitized v2 backup bundle via /api/admin/storage/restore preserves existing secrets and rejects inner manifest tamper', async () => {
  const { teacherId: primaryId } = serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    adminUid: PRIMARY_ADMIN_UID,
    name: 'Admin Restore Test',
    password: ADMIN_PASS,
    allowlistEnabled: true,
  });
  const primaryJwt = await mintTeacherJwt({
    sub: primaryId,
    email: PRIMARY_ADMIN_EMAIL,
    role: 'Admin Sekolah',
  });

  // Seed guru + participant with known secrets
  await apiFetch('/api/auth/allowlist-sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
      allowlistEnabled: true,
      accounts: [
        {
          id: 'acc_guru_restore',
          email: GURU_EMAIL,
          displayName: 'Guru Restore',
          role: 'Guru Mapel',
          isActive: true,
        },
      ],
    }),
  });
  const tCreate = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      name: 'Guru Restore',
      email: GURU_EMAIL,
      password: GURU_PASS,
      subject: 'IPS',
      role: 'Guru Mapel',
    }),
  });
  assert.equal(tCreate.status, 201);

  await apiFetch('/api/participants/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      replaceExisting: true,
      participants: [
        {
          id: 'p-restore-1',
          name: 'Dewi Lestari',
          nisn: '0055443322',
          kelas: '7A',
          status: 'Aktif',
          accessCode: '1357924',
        },
      ],
    }),
  });

  // Create sanitized backup via HTTP
  const bkpRes = await apiFetch('/api/admin/storage/backup-and-validate', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
  });
  assert.equal(bkpRes.status, 200);
  const backupFileName = String(bkpRes.body.backup.backupFileName);

  // Download sanitized bundle and assert zero secrets in downloaded JSON
  const dlRes = await apiFetch(`/api/admin/storage/backups/${encodeURIComponent(backupFileName)}`, {
    method: 'GET',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
  });
  assert.equal(dlRes.status, 200);
  assert.equal(dlRes.rawText.includes('1357924'), false);
  assert.equal(dlRes.rawText.includes('"passwordHash":'), false);
  assert.equal(dlRes.rawText.includes('"accessCode":'), false);
  assert.equal(dlRes.rawText.includes('"apiSecret":'), false);
  assert.equal(dlRes.rawText.includes('"settingsPasswordHash":'), false);

  // Inner-manifest tampering MUST return 400
  const forged = JSON.parse(dlRes.rawText);
  forged.files['.soalpintar-participants.json'].participants[0].name = 'FORGED';
  const { sha256: _s, ...forgedNoTopSha } = forged;
  forged.sha256 = crypto
    .createHash('sha256')
    .update(JSON.stringify(forgedNoTopSha, null, 2), 'utf8')
    .digest('hex');
  const forgedRes = await apiFetch('/api/admin/storage/restore', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({ backupBundle: forged }),
  });
  assert.equal(forgedRes.status, 400);

  // Restoring genuine sanitized bundle MUST preserve existing student accessCode and teacher passwordHash!
  const restoreRes = await apiFetch('/api/admin/storage/restore', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({ backupFileName }),
  });
  assert.equal(restoreRes.status, 200);
  assert.equal(restoreRes.body?.counts?.participants, 1);
  assert.equal(restoreRes.body?.counts?.teachers, 2);

  // Verify existing participant retained original 1357924 code
  const partRes = await apiFetch('/api/participants', {
    method: 'GET',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
  });
  assert.equal(partRes.status, 200);
  assert.equal(partRes.body?.participants?.[0]?.accessCode, '1357924');

  // Verify existing Guru Restore can still authenticate with original password!
  const guruLoginAfterRestore = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({ email: GURU_EMAIL, password: GURU_PASS }),
  });
  assert.equal(guruLoginAfterRestore.status, 200);
  assert.equal(guruLoginAfterRestore.body?.teacher?.email, GURU_EMAIL);
});

