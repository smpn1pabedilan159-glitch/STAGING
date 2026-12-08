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
const PRIMARY_ADMIN_UID = 'uid_primary_gas_audit';
const GURU_EMAIL = 'guru.gas@smpn1pabedilan.sch.id';
const TEST_GAS_URL = 'https://script.google.com/macros/s/AKfycbTestDeploymentGasVersionAudit123/exec';
const TEST_API_SECRET = 'SuperSecretGasTokenAudit_2026_Min24Chars';

let tempDataDir = '';
let serverModule: typeof import('../server.ts');
let httpServer: http.Server;
let baseUrl = '';
let primaryAdminJwt = '';
let guruJwt = '';

const originalFetch = globalThis.fetch;

interface MockGasBehavior {
  expectedSecret: string;
  version?: string | null;
  scriptVersionField?: 'version' | 'script_version';
  rejectPostPing?: boolean;
  rejectPostAction?: boolean;
  postPingErrorCode?: string;
  formUrl?: string;
  editUrl?: string;
  formId?: string;
  updated?: boolean;
  stale?: boolean;
  capturedRequests: Array<{ url: string; method: string; body: any }>;
}

let mockGas: MockGasBehavior;

function resetMockGas(overrides: Partial<MockGasBehavior> = {}) {
  mockGas = {
    expectedSecret: TEST_API_SECRET,
    version: '3.8',
    scriptVersionField: 'version',
    rejectPostPing: false,
    rejectPostAction: false,
    formUrl: 'https://docs.google.com/forms/d/e/1FAIpQLTestFormPublic/viewform',
    editUrl: 'https://docs.google.com/forms/d/FormEditorId123/edit',
    formId: 'FormEditorId123',
    updated: false,
    stale: false,
    capturedRequests: [],
    ...overrides,
  };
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
  const res = await originalFetch(`${baseUrl}${pathname}`, {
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
  name: string;
  role: 'Admin Sekolah' | 'Guru Mapel';
}) {
  return new SignJWT({
    sub: params.sub,
    email: params.email,
    name: params.name,
    role: params.role,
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

function buildVersionProps(): Record<string, unknown> {
  if (mockGas.version === undefined || mockGas.version === null) {
    return {};
  }
  if (mockGas.scriptVersionField === 'script_version') {
    return { script_version: mockGas.version };
  }
  return { version: mockGas.version };
}

before(async () => {
  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soalpintar-gas-version-test-'));
  process.env.NODE_ENV = 'test';
  process.env.SOALPINTAR_NO_LISTEN = '1';
  process.env.SOALPINTAR_ALLOW_TEST_HOOKS = '1';
  process.env.SOALPINTAR_DATA_DIR = tempDataDir;
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');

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

  // Intercept only outbound Google Apps Script calls; forward local calls to real fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith('https://script.google.com/macros/s/')) {
      return originalFetch(input, init);
    }

    const method = String(init?.method || 'GET').toUpperCase();
    let parsedBody: any = null;
    if (typeof init?.body === 'string') {
      try {
        parsedBody = JSON.parse(init.body);
      } catch {
        parsedBody = init.body;
      }
    }
    mockGas.capturedRequests.push({ url: urlStr, method, body: parsedBody });

    if (method === 'GET') {
      const parsedUrl = new URL(urlStr);
      const action = parsedUrl.searchParams.get('action') || '';
      const token = parsedUrl.searchParams.get('token') || '';
      if (action === 'version') {
        return new Response(
          JSON.stringify({
            status: 'ok',
            ...buildVersionProps(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (token !== mockGas.expectedSecret) {
        return new Response(
          JSON.stringify({
            status: 'error',
            code: 'unauthorized',
            message: 'Token API tidak valid.',
            ...buildVersionProps(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (action === 'responses') {
        return new Response(
          JSON.stringify({
            status: 'success',
            ...buildVersionProps(),
            is_quiz: true,
            max_score: 100,
            title: 'Quiz Uji Coba GET',
            responses: [{ email: 'siswa@test.sch.id', score: 90 }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (action === 'set_shuffle') {
        return new Response(
          JSON.stringify({
            status: 'success',
            ...buildVersionProps(),
            shuffle_questions: parsedUrl.searchParams.get('questions') === '1',
            shuffle_options: parsedUrl.searchParams.get('options') === '1',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
    }

    // POST path
    const token = String(parsedBody?.token || '');
    if (token !== mockGas.expectedSecret) {
      return new Response(
        JSON.stringify({
          status: 'error',
          code: 'unauthorized',
          message: 'Token API tidak valid.',
          ...buildVersionProps(),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (parsedBody?.action === 'ping') {
      if (mockGas.rejectPostPing) {
        return new Response(
          JSON.stringify({
            status: 'error',
            code: mockGas.postPingErrorCode || 'invalid_payload',
            message: 'Payload wajib berisi questions.',
            ...buildVersionProps(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          status: 'ok',
          message: 'soalpintar.ai Form Creator is running!',
          ...buildVersionProps(),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (parsedBody?.action === 'responses') {
      if (mockGas.rejectPostAction) {
        return new Response(
          JSON.stringify({
            status: 'error',
            code: 'invalid_payload',
            message: 'POST action belum didukung di versi lama.',
            ...buildVersionProps(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          status: 'success',
          ...buildVersionProps(),
          is_quiz: true,
          max_score: 100,
          title: 'Quiz Uji Coba POST',
          responses: [{ email: 'siswa@test.sch.id', score: 95 }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (parsedBody?.action === 'set_shuffle') {
      if (mockGas.rejectPostAction) {
        return new Response(
          JSON.stringify({
            status: 'error',
            code: 'invalid_payload',
            message: 'POST action belum didukung di versi lama.',
            ...buildVersionProps(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          status: 'success',
          ...buildVersionProps(),
          shuffle_questions: Boolean(parsedBody.questions),
          shuffle_options: Boolean(parsedBody.options),
          options_message: 'Berhasil diterapkan.',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Create / sync Google Form POST
    return new Response(
      JSON.stringify({
        status: 'success',
        ...buildVersionProps(),
        form_url: mockGas.formUrl,
        edit_url: mockGas.editUrl,
        form_id: mockGas.formId,
        folder: parsedBody?.folder_name || 'IPA',
        updated: Boolean(mockGas.updated),
        stale: Boolean(mockGas.stale),
        note: mockGas.updated ? 'Isi form diperbarui sesuai soal terbaru.' : '',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;
});

beforeEach(async () => {
  resetMockGas();
  serverModule.resetBootstrapStateForTest();
  serverModule.resetPortalStateForTest();
  const { teacherId: adminId } = serverModule.configurePrimaryAdminForTest({
    primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
    adminUid: PRIMARY_ADMIN_UID,
    name: 'Admin Utama',
    password: 'AdminPasswordKuat123!',
    allowlistEnabled: false,
  });
  primaryAdminJwt = await mintTeacherJwt({
    sub: adminId,
    email: PRIMARY_ADMIN_EMAIL,
    name: 'Admin Utama',
    role: 'Admin Sekolah',
  });

  const guruRes = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      name: 'Guru Mapel IPA',
      email: GURU_EMAIL,
      password: 'GuruPasswordKuat123!',
      subject: 'IPA',
      role: 'Guru Mapel',
    }),
  });
  assert.equal(guruRes.status, 201);
  guruJwt = await mintTeacherJwt({
    sub: guruRes.body.teacher.id,
    email: GURU_EMAIL,
    name: 'Guru Mapel IPA',
    role: 'Guru Mapel',
  });

  // Seed GAS settings with TEST_GAS_URL & TEST_API_SECRET
  const saveRes = await apiFetch('/api/gas/settings', {
    method: 'PUT',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({
      explicitAdminSave: true,
      webAppUrl: TEST_GAS_URL,
      guruName: 'Guru Mapel IPA',
      apiSecret: TEST_API_SECRET,
      shuffleQuestions: true,
      shuffleOptions: false,
    }),
  });
  assert.equal(saveRes.status, 200);
  assert.equal(saveRes.body.settings.hasApiSecret, true);
});

after(async () => {
  globalThis.fetch = originalFetch;
  if (httpServer) {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }
  if (tempDataDir && fs.existsSync(tempDataDir)) {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
});

test('1. Unit: parseVersionParts, isGasVersionAtLeast & evaluateGasVersion untuk 3.5, 3.6, 3.7, 3.8, dan versi invalid/kosong', () => {
  assert.deepEqual(serverModule.parseVersionParts('3.5'), [3, 5]);
  assert.deepEqual(serverModule.parseVersionParts('3.6'), [3, 6]);
  assert.deepEqual(serverModule.parseVersionParts('3.7'), [3, 7]);
  assert.deepEqual(serverModule.parseVersionParts('v3.8'), [3, 8]);
  assert.deepEqual(serverModule.parseVersionParts('3.8.1'), [3, 8, 1]);
  assert.deepEqual(serverModule.parseVersionParts(''), []);
  assert.deepEqual(serverModule.parseVersionParts(null), []);
  assert.deepEqual(serverModule.parseVersionParts('abc'), []);
  assert.deepEqual(serverModule.parseVersionParts('3.x'), []);

  assert.equal(serverModule.isGasVersionAtLeast('3.5', '3.6'), false);
  assert.equal(serverModule.isGasVersionAtLeast('3.5.3', '3.6'), false);
  assert.equal(serverModule.isGasVersionAtLeast('3.6', '3.6'), true);
  assert.equal(serverModule.isGasVersionAtLeast('3.7', '3.6'), true);
  assert.equal(serverModule.isGasVersionAtLeast('3.8', '3.6'), true);
  assert.equal(serverModule.isGasVersionAtLeast('4.0', '3.6'), true);
  assert.equal(serverModule.isGasVersionAtLeast('', '3.6'), false);
  assert.equal(serverModule.isGasVersionAtLeast('invalid', '3.6'), false);

  const v35 = serverModule.evaluateGasVersion('3.5', '3.6');
  assert.equal(v35.versionStatus, 'outdated');
  assert.equal(v35.needsScriptUpdate, true);
  assert.equal(v35.versionVerified, true);

  for (const ver of ['3.6', '3.7', '3.8', 'v3.8']) {
    const res = serverModule.evaluateGasVersion(ver, '3.6');
    assert.equal(res.versionStatus, 'supported');
    assert.equal(res.needsScriptUpdate, false);
    assert.equal(res.versionVerified, true);
    assert.equal(res.versionUnverified, false);
  }

  for (const bad of ['', null, undefined, 'unknown', '3.x-beta']) {
    const res = serverModule.evaluateGasVersion(bad, '3.6');
    assert.equal(res.versionStatus, 'unverified');
    assert.equal(res.versionVerified, false);
    assert.equal(res.versionUnverified, true);
    assert.equal(res.needsScriptUpdate, false);
    assert.match(res.message, /belum terverifikasi/i);
  }
});

test('2. /api/gas/test-connection: versi 3.5, 3.6, 3.7, 3.8 dan status belum terverifikasi jika versi kosong/tidak valid', async () => {
  // 3.5 via POST
  resetMockGas({ version: '3.5' });
  let res = await apiFetch('/api/gas/test-connection', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({ webAppUrl: TEST_GAS_URL }),
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.version, '3.5');
  assert.equal(res.body.versionStatus, 'outdated');
  assert.equal(res.body.needsScriptUpdate, true);
  assert.equal(res.body.versionVerified, true);

  // 3.5 via legacy GET fallback (saat script 3.5 menolak POST ping)
  resetMockGas({ version: '3.5', rejectPostPing: true });
  res = await apiFetch('/api/gas/test-connection', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({ webAppUrl: TEST_GAS_URL }),
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.version, '3.5');
  assert.equal(res.body.versionStatus, 'outdated');
  assert.equal(res.body.needsScriptUpdate, true);
  assert.equal(mockGas.capturedRequests.length, 2);
  assert.equal(mockGas.capturedRequests[1].method, 'GET');

  // 3.6, 3.7, 3.8 via POST
  for (const ver of ['3.6', '3.7', '3.8']) {
    resetMockGas({ version: ver });
    res = await apiFetch('/api/gas/test-connection', {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
      body: JSON.stringify({ webAppUrl: TEST_GAS_URL }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.version, ver);
    assert.equal(res.body.versionStatus, 'supported');
    assert.equal(res.body.needsScriptUpdate, false);
    assert.equal(res.body.versionVerified, true);
    assert.equal(res.body.versionUnverified, false);
    assert.equal(mockGas.capturedRequests.length, 1);
    assert.equal(mockGas.capturedRequests[0].body.token, TEST_API_SECRET);
  }

  // Versi kosong -> belum terverifikasi
  resetMockGas({ version: null });
  res = await apiFetch('/api/gas/test-connection', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({ webAppUrl: TEST_GAS_URL }),
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.versionStatus, 'unverified');
  assert.equal(res.body.versionVerified, false);
  assert.equal(res.body.versionUnverified, true);
  assert.equal(res.body.needsScriptUpdate, false);
  assert.match(res.body.message, /belum terverifikasi/i);

  // Format versi tidak valid -> belum terverifikasi
  resetMockGas({ version: '3.x-custom' });
  res = await apiFetch('/api/gas/test-connection', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({ webAppUrl: TEST_GAS_URL }),
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.version, '3.x-custom');
  assert.equal(res.body.versionStatus, 'unverified');
  assert.equal(res.body.versionVerified, false);
  assert.equal(res.body.versionUnverified, true);
  assert.equal(res.body.needsScriptUpdate, false);
  assert.match(res.body.message, /belum terverifikasi/i);
});

test('3. Validasi token API_SECRET & RBAC pada /api/gas/test-connection', async () => {
  // Token tidak cocok dengan Script Property API_SECRET di GAS -> 401
  resetMockGas({ version: '3.8', expectedSecret: 'SecretBerbedaDiAppsScript_1234567890' });
  const badTokenRes = await apiFetch('/api/gas/test-connection', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryAdminJwt}` },
    body: JSON.stringify({ webAppUrl: TEST_GAS_URL }),
  });
  assert.equal(badTokenRes.status, 401);
  assert.equal(badTokenRes.body.success, false);
  assert.equal(badTokenRes.body.code, 'unauthorized');
  assert.equal(badTokenRes.body.version, '3.8');
  assert.match(badTokenRes.body.message, /Token API tidak valid/i);

  // RBAC: Guru Mapel tidak boleh test-connection (khusus Primary Admin / Admin Sekolah)
  const guruRes = await apiFetch('/api/gas/test-connection', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruJwt}` },
    body: JSON.stringify({ webAppUrl: TEST_GAS_URL }),
  });
  assert.equal(guruRes.status, 403);

  // Unauthenticated ditolak 401
  const unauthRes = await apiFetch('/api/gas/test-connection', {
    method: 'POST',
    body: JSON.stringify({ webAppUrl: TEST_GAS_URL }),
  });
  assert.equal(unauthRes.status, 401);
});

test('4. /api/gas/create-form: versi 3.5, 3.6, 3.7, 3.8, unverified, token invalid, & tanpa regresi sinkronisasi soal', async () => {
  const sampleQuestions = [
    {
      number: 1,
      type: 'choice',
      question: '1. Ibu kota Indonesia adalah...',
      options: ['Bandung', 'Jakarta', 'Surabaya', 'Medan'],
      answer: 1,
    },
    {
      number: 2,
      type: 'essay',
      question: '2. Jelaskan proses fotosintesis secara singkat!',
      options: [],
      answer: 0,
    },
  ];

  // 3.6, 3.7, 3.8 tidak memicu needsScriptUpdate
  for (const ver of ['3.6', '3.7', '3.8']) {
    resetMockGas({ version: ver, scriptVersionField: 'script_version', updated: true });
    const res = await apiFetch('/api/gas/create-form', {
      method: 'POST',
      rawHeaders: { Authorization: `Bearer ${guruJwt}` },
      body: JSON.stringify({
        title: 'Latihan IPA Bab 1',
        quiz_id: 'pkg-ipa-01',
        guru_name: 'Guru Mapel IPA',
        folder_name: 'IPA',
        shuffle_questions: true,
        shuffle_options: false,
        questions: sampleQuestions,
      }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.version, ver);
    assert.equal(res.body.versionStatus, 'supported');
    assert.equal(res.body.needsScriptUpdate, false);
    assert.equal(res.body.updated, true);
    assert.ok(res.body.form_url);

    // Pastikan normalisasi sinkronisasi soal tetap berjalan utuh tanpa regresi
    const sentPayload = mockGas.capturedRequests[0].body;
    assert.equal(sentPayload.token, TEST_API_SECRET);
    assert.equal(sentPayload.quiz_id, 'pkg-ipa-01');
    assert.equal(sentPayload.questions.length, 2);
    assert.equal(sentPayload.questions[0].type, 'choice');
    assert.equal(sentPayload.questions[0].question, 'Ibu kota Indonesia adalah...');
    assert.equal(sentPayload.questions[0].answer, 1);
    assert.equal(sentPayload.questions[1].type, 'essay');
    assert.equal(sentPayload.questions[1].question, 'Jelaskan proses fotosintesis secara singkat!');
  }

  // 3.5 memicu needsScriptUpdate = true
  resetMockGas({ version: '3.5' });
  const res35 = await apiFetch('/api/gas/create-form', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruJwt}` },
    body: JSON.stringify({
      title: 'Latihan IPA Lama',
      questions: sampleQuestions,
    }),
  });
  assert.equal(res35.status, 200);
  assert.equal(res35.body.versionStatus, 'outdated');
  assert.equal(res35.body.needsScriptUpdate, true);

  // Versi kosong pada create-form -> unverified, bukan outdated
  resetMockGas({ version: null });
  const resUnverified = await apiFetch('/api/gas/create-form', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruJwt}` },
    body: JSON.stringify({
      title: 'Latihan IPA Tanpa Versi',
      questions: sampleQuestions,
    }),
  });
  assert.equal(resUnverified.status, 200);
  assert.equal(resUnverified.body.versionStatus, 'unverified');
  assert.equal(resUnverified.body.versionUnverified, true);
  assert.equal(resUnverified.body.needsScriptUpdate, false);

  // Token tidak valid pada create-form -> 401
  resetMockGas({ version: '3.8', expectedSecret: 'SecretLainYangSalah1234567890' });
  const resUnauth = await apiFetch('/api/gas/create-form', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruJwt}` },
    body: JSON.stringify({
      title: 'Latihan IPA Token Salah',
      questions: sampleQuestions,
    }),
  });
  assert.equal(resUnauth.status, 401);
  assert.equal(resUnauth.body.code, 'unauthorized');
});

test('5. /api/gas/get-responses & /api/gas/set-shuffle: tidak fallback ke GET pada v3.8 dan tetap fallback pada v3.5', async () => {
  // v3.8 sukses via POST tanpa bocor token ke URL GET
  resetMockGas({ version: '3.8' });
  const resp38 = await apiFetch('/api/gas/get-responses', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruJwt}` },
    body: JSON.stringify({
      webAppUrl: TEST_GAS_URL,
      form_id: 'FormEditorId123',
    }),
  });
  assert.equal(resp38.status, 200);
  assert.equal(resp38.body.success, true);
  assert.equal(mockGas.capturedRequests.length, 1);
  assert.equal(mockGas.capturedRequests[0].method, 'POST');

  // Jika v3.8 mengembalikan error non-auth, tidak perlu fallback GET
  resetMockGas({ version: '3.8', rejectPostAction: true });
  const err38 = await apiFetch('/api/gas/set-shuffle', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruJwt}` },
    body: JSON.stringify({
      webAppUrl: TEST_GAS_URL,
      form_id: 'FormEditorId123',
      questions: true,
      options: true,
    }),
  });
  assert.equal(err38.status, 400);
  assert.equal(mockGas.capturedRequests.length, 1);

  // Jika v3.5 menolak POST action, tetap fallback ke GET agar backward-compatible
  resetMockGas({ version: '3.5', rejectPostAction: true });
  const fallback35 = await apiFetch('/api/gas/get-responses', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${guruJwt}` },
    body: JSON.stringify({
      webAppUrl: TEST_GAS_URL,
      form_id: 'FormEditorId123',
    }),
  });
  assert.equal(fallback35.status, 200);
  assert.equal(fallback35.body.success, true);
  assert.equal(mockGas.capturedRequests.length, 2);
  assert.equal(mockGas.capturedRequests[0].method, 'POST');
  assert.equal(mockGas.capturedRequests[1].method, 'GET');
});
