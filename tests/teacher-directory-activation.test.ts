import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { SignJWT } from 'jose';
import { JWT_AUDIENCE, JWT_ISSUER, getTeacherJwtSecret } from '../lib/auth-config.ts';
import {
  mergeTeachersServerAndCloud,
  type PendingTeacherMutation,
} from '../src/utils/teacherDirectorySync.ts';
import type { TeacherAccount } from '../src/types/index.ts';

const PRIMARY_ADMIN_EMAIL = 'smpn1pabedilan.159@gmail.com';
const PRIMARY_ADMIN_UID = 'uid_primary_teacher_dir_test';
const ADMIN_PASS = 'AdminKuat123!';
const SEC_ADMIN_EMAIL = 'wakasek.kurikulum@smpn1pabedilan.sch.id';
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

before(async () => {
  console.info = () => {};
  console.warn = () => {};
  console.error = () => {};

  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soalpintar-teacher-dir-test-'));
  process.env.SOALPINTAR_DATA_DIR = tempDataDir;
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'test-jwt-secret-teacher-dir-must-be-32-chars!!';
  process.env.ALLOW_DEV_EPHEMERAL_SECRETS = 'false';

  serverModule = await import('../server.ts');
  httpServer = http.createServer(serverModule.app);
  await new Promise<void>((resolve) => {
    httpServer.listen(0, '127.0.0.1', () => {
      const addr = httpServer.address();
      assert.ok(addr && typeof addr === 'object');
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  if (httpServer) {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }
  if (tempDataDir && fs.existsSync(tempDataDir)) {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
  console.info = origConsoleInfo;
  console.warn = origConsoleWarn;
  console.error = origConsoleError;
});

beforeEach(() => {
  process.env.NODE_ENV = 'test';
  delete process.env.APP_ENV;
  serverModule.resetBootstrapStateForTest();
  serverModule.resetPortalStateForTest();
});

test('1. mergeTeachersServerAndCloud: pembaruan lokal Aktif tidak ditimpa balik ke Nonaktif oleh snapshot Cloud lama', () => {
  const pending = new Map<string, PendingTeacherMutation>();
  const serverTeacher: TeacherAccount = {
    id: 'teacher-srv-1',
    name: 'Periyana',
    email: 'feri.yana111783@gmail.com',
    subject: 'IPA',
    school: 'SMPN 1 Pabedilan',
    role: 'Guru Mapel',
    status: 'Aktif',
    isActive: true,
    createdAt: '2026-11-30T10:00:00.000Z',
    source: 'pengaturan',
  };
  pending.set('feri.yana111783@gmail.com', {
    teacher: serverTeacher,
    updatedAtMs: 1_000_000,
  });

  const staleCloudTeacher: TeacherAccount = {
    ...serverTeacher,
    id: 'feri_yana111783_gmail_com',
    status: 'Nonaktif',
    isActive: false,
  };

  const merged = mergeTeachersServerAndCloud({
    serverTeachers: [serverTeacher],
    cloudTeachers: [staleCloudTeacher],
    pendingLocalByEmail: pending,
    isPrimaryAdmin: true,
    nowMs: 1_005_000,
  });

  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'teacher-srv-1');
  assert.equal(merged[0].status, 'Aktif');
  assert.equal(merged[0].isActive, true);
  assert.equal(pending.has('feri.yana111783@gmail.com'), true);

  // Setelah snapshot Cloud menyusul jadi Aktif, pending mutation dibersihkan otomatis
  const syncedCloudTeacher: TeacherAccount = {
    ...staleCloudTeacher,
    status: 'Aktif',
    isActive: true,
  };
  const mergedAfterSync = mergeTeachersServerAndCloud({
    serverTeachers: [serverTeacher],
    cloudTeachers: [syncedCloudTeacher],
    pendingLocalByEmail: pending,
    isPrimaryAdmin: true,
    nowMs: 1_006_000,
  });
  assert.equal(mergedAfterSync[0].status, 'Aktif');
  assert.equal(pending.has('feri.yana111783@gmail.com'), false);
});

test('2. mergeTeachersServerAndCloud: Admin Sekolah sekunder mempertahankan status server tanpa ditimpa Firestore', () => {
  const serverGuru: TeacherAccount = {
    id: 'teacher-srv-2',
    name: 'Guru Mapel 2',
    email: 'guru2@smpn1pabedilan.sch.id',
    role: 'Guru Mapel',
    status: 'Aktif',
    isActive: true,
    createdAt: '2026-11-30T10:00:00.000Z',
  };
  const cloudGuru: TeacherAccount = {
    ...serverGuru,
    id: 'cloud-doc-2',
    status: 'Nonaktif',
    isActive: false,
  };
  const cloudOnlyGuru: TeacherAccount = {
    id: 'cloud-only-3',
    name: 'Pengawas Cloud',
    email: 'pengawas.cloud@smpn1pabedilan.sch.id',
    role: 'Pengawas',
    status: 'Nonaktif',
    isActive: false,
    createdAt: '2026-11-30T10:00:00.000Z',
  };

  const merged = mergeTeachersServerAndCloud({
    serverTeachers: [serverGuru],
    cloudTeachers: [cloudGuru, cloudOnlyGuru],
    isPrimaryAdmin: false,
  });

  assert.equal(merged.length, 2);
  const byEmail = new Map(merged.map((m) => [m.email, m]));
  assert.equal(byEmail.get('guru2@smpn1pabedilan.sch.id')?.status, 'Aktif');
  assert.equal(byEmail.get('guru2@smpn1pabedilan.sch.id')?.id, 'teacher-srv-2');
  assert.equal(byEmail.get('pengawas.cloud@smpn1pabedilan.sch.id')?.status, 'Nonaktif');
});

test('3. PUT /api/teachers/:id mengaktifkan guru Nonaktif hasil hidrasi Cloud tanpa 404 & menyinkronkan allowlist', async () => {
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

  // Simulasikan allowlist memiliki akun Nonaktif, sedangkan .soalpintar-teachers.json belum memuat guru tsb (mis. pasca restart server)
  const allowSyncRes = await apiFetch('/api/auth/allowlist-sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
      allowlistEnabled: true,
      accounts: [
        {
          id: 'feri_yana111783_gmail_com',
          email: 'feri.yana111783@gmail.com',
          displayName: 'Periyana',
          role: 'Guru Mapel',
          isActive: false,
        },
      ],
    }),
  });
  assert.equal(allowSyncRes.status, 200);

  // Klik "Aktifkan" pada UI untuk akun yang baru datang dari cloudTeacherAccounts (id Firestore berbeda/belum ada di server)
  const activateRes = await apiFetch('/api/teachers/feri_yana111783_gmail_com', {
    method: 'PUT',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      status: 'Aktif',
      isActive: true,
      cloudFallback: {
        name: 'Periyana',
        email: 'feri.yana111783@gmail.com',
        subject: 'Matematika',
        school: 'SMPN 1 Pabedilan',
        role: 'Guru Mapel',
        status: 'Nonaktif',
        isActive: false,
        source: 'pengaturan',
      },
    }),
  });

  assert.equal(activateRes.status, 200);
  assert.equal(activateRes.body?.success, true);
  assert.equal(activateRes.body?.teacher?.email, 'feri.yana111783@gmail.com');
  assert.equal(activateRes.body?.teacher?.status, 'Aktif');
  assert.equal(activateRes.body?.teacher?.isActive, true);

  // Pastikan daftar guru di server kini memuat akun tersebut dalam status Aktif
  const listRes = await apiFetch('/api/teachers', {
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
  });
  assert.equal(listRes.status, 200);
  const found = (listRes.body?.teachers || []).find(
    (t: any) => t.email === 'feri.yana111783@gmail.com'
  );
  assert.ok(found);
  assert.equal(found.status, 'Aktif');
  assert.equal(found.isActive, true);

  // Atur sandi agar bisa diuji login & pastikan allowlist tidak memblokir lagi (isActive allowlist ikut tersinkron)
  const pwdRes = await apiFetch('/api/teachers/feri_yana111783_gmail_com', {
    method: 'PUT',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({ password: 'PasswordBaru123!' }),
  });
  assert.equal(pwdRes.status, 200);

  const loginRes = await apiFetch('/api/teachers/login', {
    method: 'POST',
    body: JSON.stringify({
      email: 'feri.yana111783@gmail.com',
      password: 'PasswordBaru123!',
      portal: 'guru',
    }),
  });
  assert.equal(loginRes.status, 200);
  assert.equal(loginRes.body?.success, true);
});

test('4. PUT /api/teachers/:id fallback lookup by email jika ID Firestore berbeda & non-Primary Admin tetap dibatasi RBAC', async () => {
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

  // Buat Admin Sekolah sekunder dan Guru Mapel Nonaktif di server
  const secAdminCreate = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      name: 'Wakasek Admin',
      email: SEC_ADMIN_EMAIL,
      password: SEC_ADMIN_PASS,
      role: 'Admin Sekolah',
      status: 'Aktif',
    }),
  });
  assert.equal(secAdminCreate.status, 201);
  const secAdminJwt = await mintTeacherJwt({
    sub: secAdminCreate.body.teacher.id,
    email: SEC_ADMIN_EMAIL,
    role: 'Admin Sekolah',
  });

  const guruCreate = await apiFetch('/api/teachers', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      name: 'Guru Nonaktif',
      email: 'guru.nonaktif@smpn1pabedilan.sch.id',
      password: 'GuruPassword123!',
      role: 'Guru Mapel',
      status: 'Nonaktif',
    }),
  });
  assert.equal(guruCreate.status, 201);
  assert.equal(guruCreate.body.teacher.status, 'Nonaktif');

  // Admin Sekolah sekunder mengirim PUT dengan ID doc Firestore yang berbeda + cloudFallback email -> harus berhasil mengaktifkan Guru Mapel
  const activateByEmailRes = await apiFetch('/api/teachers/firestore_alt_doc_id', {
    method: 'PUT',
    rawHeaders: { Authorization: `Bearer ${secAdminJwt}` },
    body: JSON.stringify({
      status: 'Aktif',
      isActive: true,
      cloudFallback: {
        name: 'Guru Nonaktif',
        email: 'guru.nonaktif@smpn1pabedilan.sch.id',
        role: 'Guru Mapel',
        status: 'Nonaktif',
      },
    }),
  });
  assert.equal(activateByEmailRes.status, 200);
  assert.equal(activateByEmailRes.body.teacher.status, 'Aktif');
  assert.equal(activateByEmailRes.body.teacher.isActive, true);

  // RBAC: Admin Sekolah sekunder TIDAK boleh menyisipkan atau mengaktifkan akun Admin Sekolah via cloudFallback
  const forbiddenUpsert = await apiFetch('/api/teachers/forged_admin_id', {
    method: 'PUT',
    rawHeaders: { Authorization: `Bearer ${secAdminJwt}` },
    body: JSON.stringify({
      status: 'Aktif',
      cloudFallback: {
        name: 'Fake Admin',
        email: 'fake.admin@smpn1pabedilan.sch.id',
        role: 'Admin Sekolah',
        status: 'Nonaktif',
      },
    }),
  });
  assert.equal(forbiddenUpsert.status, 403);
});

test('5. POST /api/teachers/sync (allowMetadataOnly) & /api/admin/storage/hydrate-from-cloud memulihkan guru Cloud ke server', async () => {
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

  const hydrateRes = await apiFetch('/api/admin/storage/hydrate-from-cloud', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      teachers: [
        {
          id: 'cloud_teacher_pengawas',
          name: 'Pengawas Cloud',
          email: 'pengawas.cloud@smpn1pabedilan.sch.id',
          role: 'Pengawas',
          status: 'Nonaktif',
          isActive: false,
        },
      ],
    }),
  });
  assert.equal(hydrateRes.status, 200);
  assert.equal(hydrateRes.body?.stats?.teachersAdded, 1);

  const syncMetaRes = await apiFetch('/api/teachers/sync', {
    method: 'POST',
    rawHeaders: { Authorization: `Bearer ${primaryJwt}` },
    body: JSON.stringify({
      allowMetadataOnly: true,
      teachers: [
        {
          id: 'cloud_teacher_mapel',
          name: 'Guru Cloud',
          email: 'guru.cloud@smpn1pabedilan.sch.id',
          role: 'Guru Mapel',
          status: 'Aktif',
          isActive: true,
        },
      ],
    }),
  });
  assert.equal(syncMetaRes.status, 200);
  const emails = (syncMetaRes.body?.teachers || []).map((t: any) => t.email);
  assert.ok(emails.includes('pengawas.cloud@smpn1pabedilan.sch.id'));
  assert.ok(emails.includes('guru.cloud@smpn1pabedilan.sch.id'));
});
