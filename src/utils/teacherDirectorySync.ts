import { TeacherAccount } from '../types';

export interface PendingTeacherMutation {
  teacher: TeacherAccount;
  updatedAtMs: number;
}

export function normalizeTeacherRecord(raw: TeacherAccount): TeacherAccount {
  const isActive = raw.status !== 'Nonaktif' && raw.isActive !== false;
  return {
    ...raw,
    email: String(raw.email || '').trim().toLowerCase(),
    name: String(raw.name || '').trim() || 'Guru',
    subject: raw.subject ? String(raw.subject).trim() : '',
    school: raw.school ? String(raw.school).trim() : '',
    role:
      raw.role === 'Admin Sekolah' || raw.role === 'Pengawas'
        ? raw.role
        : 'Guru Mapel',
    status: isActive ? 'Aktif' : 'Nonaktif',
    isActive,
    createdAt: String(raw.createdAt || new Date().toISOString()),
    source: raw.source === 'portal_daftar' ? 'portal_daftar' : 'pengaturan',
  };
}

export function isPendingTeacherSynced(
  pending: TeacherAccount,
  cloud: TeacherAccount
): boolean {
  const p = normalizeTeacherRecord(pending);
  const c = normalizeTeacherRecord(cloud);
  return (
    p.email === c.email &&
    p.name === c.name &&
    p.role === c.role &&
    p.status === c.status &&
    p.isActive === c.isActive &&
    (p.subject || '') === (c.subject || '') &&
    (p.school || '') === (c.school || '')
  );
}

/**
 * Menggabungkan direktori guru dari Server Express dan Cloud Firestore tanpa menimpa
 * pembaruan terbaru (mis. klik "Aktifkan"/"Nonaktifkan" yang baru dilakukan di sesi ini)
 * serta menjaga ID server kanonis agar endpoint PUT/DELETE /api/teachers/:id selalu cocok.
 */
export function mergeTeachersServerAndCloud(params: {
  serverTeachers: TeacherAccount[];
  cloudTeachers: TeacherAccount[];
  pendingLocalByEmail?: Map<string, PendingTeacherMutation>;
  isPrimaryAdmin?: boolean;
  nowMs?: number;
  pendingTtlMs?: number;
}): TeacherAccount[] {
  const {
    serverTeachers,
    cloudTeachers,
    pendingLocalByEmail,
    isPrimaryAdmin = true,
    nowMs = Date.now(),
    pendingTtlMs = 20000,
  } = params;

  const byEmail = new Map<string, TeacherAccount>();

  for (const raw of serverTeachers) {
    if (!raw?.email) continue;
    const normalized = normalizeTeacherRecord(raw);
    byEmail.set(normalized.email, normalized);
  }

  for (const rawCloud of cloudTeachers) {
    if (!rawCloud?.email) continue;
    const cloud = normalizeTeacherRecord(rawCloud);
    const emailKey = cloud.email;
    const existingServer = byEmail.get(emailKey);
    const pending = pendingLocalByEmail?.get(emailKey);

    if (pending) {
      if (isPendingTeacherSynced(pending.teacher, cloud)) {
        pendingLocalByEmail?.delete(emailKey);
      } else if (nowMs - pending.updatedAtMs < pendingTtlMs || !isPrimaryAdmin) {
        // Pertahankan perubahan lokal/server terbaru sampai Firestore selesai sinkron
        const kept = normalizeTeacherRecord(pending.teacher);
        byEmail.set(
          emailKey,
          existingServer
            ? {
                ...kept,
                id: existingServer.id,
                ...(existingServer.needsPasswordReset ? { needsPasswordReset: true } : {}),
              }
            : kept
        );
        continue;
      }
    }

    if (existingServer) {
      // Jika bukan Admin Utama, server tetap sumber kebenaran untuk status/peran guru & pengawas
      // karena Admin Sekolah sekunder tidak memiliki izin tulis langsung ke collection teacherAccounts di Firestore.
      if (!isPrimaryAdmin) {
        byEmail.set(emailKey, existingServer);
      } else {
        // Pertahankan ID kanonis milik server agar PUT/DELETE /api/teachers/:id selalu sinkron
        byEmail.set(emailKey, {
          ...cloud,
          id: existingServer.id,
          // Status sandi hanya diketahui server (Firestore tidak menyimpan hash sandi)
          ...(existingServer.needsPasswordReset ? { needsPasswordReset: true } : {}),
        });
      }
    } else {
      // Hanya ada di Firestore (belum ada di server login) => pasti belum bisa login dengan sandi
      byEmail.set(emailKey, { ...cloud, needsPasswordReset: true });
    }
  }

  // Pastikan mutasi lokal yang baru dibuat tetap ikut meski belum muncul di snapshot cloud
  if (pendingLocalByEmail) {
    for (const [emailKey, pending] of pendingLocalByEmail.entries()) {
      if (!byEmail.has(emailKey) && (nowMs - pending.updatedAtMs < pendingTtlMs || !isPrimaryAdmin)) {
        byEmail.set(emailKey, normalizeTeacherRecord(pending.teacher));
      }
    }
  }

  return Array.from(byEmail.values());
}
