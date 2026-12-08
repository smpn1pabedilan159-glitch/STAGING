import React, { useState } from 'react';
import {
  Users,
  UserPlus,
  Mail,
  Lock,
  Eye,
  EyeOff,
  BookOpen,
  Building2,
  ShieldCheck,
  Search,
  Edit3,
  Trash2,
  Check,
  X,
  UserCheck,
  AlertTriangle,
} from 'lucide-react';
import { TeacherAccount } from '../types';

interface TeacherUsersViewProps {
  teachers: TeacherAccount[];
  activeTeacherEmail?: string;
  isPrimaryAdmin?: boolean;
  onCreateTeacher: (
    payload: Omit<TeacherAccount, 'id' | 'createdAt'>
  ) => Promise<{ success: boolean; message?: string; teacher?: TeacherAccount }>;
  onUpdateTeacher: (
    id: string,
    updates: Partial<Omit<TeacherAccount, 'id' | 'createdAt'>>
  ) => Promise<{ success: boolean; message?: string }>;
  onDeleteTeacher: (id: string) => Promise<{ success: boolean; message?: string }>;
}

export const TeacherUsersView: React.FC<TeacherUsersViewProps> = ({
  teachers,
  activeTeacherEmail = '',
  isPrimaryAdmin = false,
  onCreateTeacher,
  onUpdateTeacher,
  onDeleteTeacher,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | 'Admin Sekolah' | 'Pengawas' | 'Guru Mapel'>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Form states
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [subject, setSubject] = useState('');
  const [school, setSchool] = useState('');
  const [role, setRole] = useState<'Guru Mapel' | 'Admin Sekolah' | 'Pengawas'>('Guru Mapel');
  const [status, setStatus] = useState<'Aktif' | 'Nonaktif'>('Aktif');

  const [isSaving, setIsSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [directoryError, setDirectoryError] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3500);
  };

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setEmail('');
    setPassword('');
    setSubject('');
    setSchool('');
    setRole('Guru Mapel');
    setStatus('Aktif');
    setFormError(null);
  };

  const handleStartEdit = (teacher: TeacherAccount) => {
    if (!isPrimaryAdmin && teacher.role === 'Admin Sekolah') {
      setFormError('Hanya Admin Utama yang dapat mengubah akun Admin Sekolah.');
      return;
    }
    setEditingId(teacher.id);
    setName(teacher.name);
    setEmail(teacher.email);
    setPassword(''); // leave blank unless changing password
    setSubject(teacher.subject || '');
    setSchool(teacher.school || '');
    setRole(teacher.role);
    setStatus(teacher.status);
    setFormError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const cleanName = name.trim();
    const cleanEmail = email.trim().toLowerCase();
    const roleSubjectLabel = role === 'Pengawas' ? 'Pengawas' : role === 'Admin Sekolah' ? 'Admin Sekolah' : 'Guru';

    if (!cleanName) {
      setFormError(`Nama lengkap ${roleSubjectLabel} wajib diisi.`);
      return;
    }
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setFormError(`Harap masukkan alamat email ${roleSubjectLabel} yang valid.`);
      return;
    }
    if (!editingId && (!password.trim() || password.length < 8)) {
      setFormError(`Kata sandi minimal 8 karakter untuk pendaftaran ${roleSubjectLabel} baru.`);
      return;
    }
    if (editingId && password && (!password.trim() || password.length < 8)) {
      setFormError('Jika ingin mengubah kata sandi, minimal 8 karakter dan tidak boleh hanya spasi.');
      return;
    }

    setIsSaving(true);
    try {
      if (editingId) {
        const updates: Partial<Omit<TeacherAccount, 'id' | 'createdAt'>> = {
          name: cleanName,
          email: cleanEmail,
          subject: subject.trim(),
          school: school.trim(),
          role,
          status,
        };
        if (password) {
          updates.password = password;
        }
        const res = await onUpdateTeacher(editingId, updates);
        if (!res.success) {
          setFormError(res.message || `Gagal memperbarui data ${roleSubjectLabel}.`);
        } else {
          showToast(`Data akun "${cleanName}" (${role}) berhasil diperbarui!`);
          resetForm();
        }
      } else {
        const res = await onCreateTeacher({
          name: cleanName,
          email: cleanEmail,
          password,
          subject: subject.trim(),
          school: school.trim(),
          role,
          status,
          source: 'pengaturan',
        });
        if (!res.success) {
          setFormError(res.message || `Gagal mendaftarkan akun ${roleSubjectLabel}.`);
        } else {
          showToast(`Pengguna "${cleanName}" (${role}) berhasil ditambahkan dan ${status === 'Aktif' ? 'langsung aktif' : 'disimpan sebagai Nonaktif'}!`);
          resetForm();
        }
      }
    } catch (err: any) {
      setFormError(err?.message || 'Terjadi kesalahan tak terduga saat menyimpan akun.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleStatus = async (teacher: TeacherAccount) => {
    if (togglingId) return;
    setDirectoryError(null);
    const nextStatus = teacher.status === 'Aktif' ? 'Nonaktif' : 'Aktif';
    setTogglingId(teacher.id);
    try {
      const res = await onUpdateTeacher(teacher.id, {
        status: nextStatus,
        isActive: nextStatus === 'Aktif',
      });
      if (res.success) {
        showToast(`Status "${teacher.name}" diubah menjadi ${nextStatus}.`);
      } else {
        const errText = res.message || `Gagal mengubah status "${teacher.name}" menjadi ${nextStatus}.`;
        setDirectoryError(errText);
        showToast(errText);
      }
    } catch (err: any) {
      const errText = err?.message || 'Terjadi kesalahan saat mengubah status pengguna guru.';
      setDirectoryError(errText);
      showToast(errText);
    } finally {
      setTogglingId(null);
    }
  };

  const handleConfirmDelete = async (teacher: TeacherAccount) => {
    setDirectoryError(null);
    const res = await onDeleteTeacher(teacher.id);
    setConfirmDeleteId(null);
    if (res.success) {
      if (editingId === teacher.id) resetForm();
      showToast(`Akun guru "${teacher.name}" telah dihapus.`);
    } else {
      const errText = res.message || 'Gagal menghapus akun guru.';
      setDirectoryError(errText);
      showToast(errText);
    }
  };

  const filteredTeachers = teachers.filter((t) => {
    if (roleFilter !== 'all' && t.role !== roleFilter) return false;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      t.name.toLowerCase().includes(q) ||
      t.email.toLowerCase().includes(q) ||
      (t.subject || '').toLowerCase().includes(q) ||
      (t.school || '').toLowerCase().includes(q) ||
      t.role.toLowerCase().includes(q)
    );
  });

  const activeCount = teachers.filter((t) => t.status === 'Aktif').length;
  const pendingPortalCount = teachers.filter(
    (t) => t.status === 'Nonaktif' && t.source === 'portal_daftar'
  ).length;
  const adminCount = teachers.filter((t) => t.role === 'Admin Sekolah').length;
  const guruMapelCount = teachers.filter((t) => t.role === 'Guru Mapel').length;
  const pengawasCount = teachers.filter((t) => t.role === 'Pengawas').length;

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-[11px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 px-2.5 py-1 rounded-md border border-emerald-200 dark:border-emerald-800">
              PENGATURAN &amp; APLIKASI
            </span>
            <span className="text-xs text-slate-400">· Sinkron dengan Portal Login Terpadu</span>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100 mt-1">
            Daftar &amp; Manajemen Pengguna Guru &amp; Pengawas
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Akun Admin Sekolah, Guru Mapel, dan Pengawas yang ditambahkan di sini langsung aktif dan tersimpan aman di server.
          </p>
        </div>

        {/* Summary Counters */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs">
            <span className="text-slate-400">Admin Sekolah: </span>
            <span className="font-bold text-amber-500 font-mono">{adminCount}</span>
          </div>
          <div className="px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs">
            <span className="text-slate-400">Guru Mapel: </span>
            <span className="font-bold text-indigo-400 font-mono">{guruMapelCount}</span>
          </div>
          <div className="px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs">
            <span className="text-slate-400">Pengawas: </span>
            <span className="font-bold text-emerald-500 font-mono">{pengawasCount}</span>
          </div>
          <div className="px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs">
            <span className="text-slate-400">Aktif: </span>
            <span className="font-bold text-slate-900 dark:text-white font-mono">{activeCount}</span>
          </div>
        </div>
      </div>

      {/* Main Grid: Add/Edit Form Left, Teacher Directory Right */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left: Add / Edit Form */}
        <div className="lg:col-span-5">
          <form
            onSubmit={handleSubmit}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-xs space-y-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-slate-100">
                <UserPlus className="w-4 h-4 text-emerald-600" />
                <span>
                  {editingId
                    ? role === 'Pengawas'
                      ? 'Edit Akun Pengawas'
                      : 'Edit Pengguna Guru & Pengawas'
                    : role === 'Pengawas'
                    ? 'Tambah / Daftar Pengawas'
                    : 'Tambah / Daftar Guru & Pengawas'}
                </span>
              </div>
              {editingId && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="text-xs text-slate-400 hover:text-slate-200 flex items-center gap-1 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  Batal
                </button>
              )}
            </div>

            {formError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{formError}</span>
              </div>
            )}

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Nama Lengkap &amp; Gelar
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Contoh: Siti Rahayu, S.Pd."
                required
                className="w-full text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-slate-900 dark:text-slate-100 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                {role === 'Pengawas'
                  ? 'Email Pengawas (Belajar.id / Gmail)'
                  : 'Email Pengguna (Belajar.id / Gmail)'}
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={role === 'Pengawas' ? 'pengawas@sekolah.sch.id' : 'nama@guru.smp.belajar.id'}
                  required
                  className="w-full text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl pl-9 pr-3.5 py-2.5 text-slate-900 dark:text-slate-100 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {role === 'Pengawas'
                    ? 'Ruang / Tugas Pengawasan'
                    : role === 'Admin Sekolah'
                    ? 'Jabatan / Bidang'
                    : 'Mata Pelajaran'}
                </label>
                <div className="relative">
                  <BookOpen className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder={role === 'Pengawas' ? 'Pengawas Ruang 1' : 'Matematika / IPA'}
                    className="w-full text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl pl-8 pr-3 py-2.5 text-slate-900 dark:text-slate-100 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Sekolah / Instansi
                </label>
                <div className="relative">
                  <Building2 className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={school}
                    onChange={(e) => setSchool(e.target.value)}
                    placeholder="SMPN 1..."
                    className="w-full text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl pl-8 pr-3 py-2.5 text-slate-900 dark:text-slate-100 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Peran Akun
                </label>
                <select
                  value={role}
                  onChange={(e) => setRole(e.target.value as TeacherAccount['role'])}
                  className="w-full text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2.5 text-slate-900 dark:text-slate-100 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="Guru Mapel">Guru Mapel</option>
                  {isPrimaryAdmin && <option value="Admin Sekolah">Admin Sekolah</option>}
                  <option value="Pengawas">Pengawas</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Status Akses
                </label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as 'Aktif' | 'Nonaktif')}
                  className="w-full text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2.5 text-slate-900 dark:text-slate-100 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="Aktif">Aktif</option>
                  <option value="Nonaktif">Nonaktif</option>
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                {editingId ? 'Kata Sandi Baru (Kosongkan jika tidak diubah)' : 'Kata Sandi Login'}
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={editingId ? 'Biarkan kosong untuk tetap' : 'Minimal 8 karakter'}
                  required={!editingId}
                  className="w-full text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl pl-9 pr-10 py-2.5 text-slate-900 dark:text-slate-100 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={isSaving}
              className="w-full py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white rounded-xl text-xs font-semibold transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-xs"
            >
              <Check className="w-4 h-4" />
              <span>
                {isSaving
                  ? 'Menyimpan...'
                  : editingId
                  ? 'Simpan Perubahan Akun'
                  : role === 'Pengawas'
                  ? 'Simpan & Daftarkan Pengawas'
                  : 'Simpan & Daftarkan Pengguna'}
              </span>
            </button>
          </form>
        </div>

        {/* Right: Registered Teachers List */}
        <div className="lg:col-span-7 space-y-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-slate-100">
                <Users className="w-4 h-4 text-indigo-500" />
                <span>Daftar Pengguna Guru Terdaftar ({filteredTeachers.length})</span>
              </div>

              <div className="relative w-full sm:w-64">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Cari nama, email, mapel..."
                  className="w-full text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl pl-8 pr-3 py-2 text-slate-900 dark:text-slate-100 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            </div>

            {/* Role Filter Tabs */}
            <div className="flex flex-wrap items-center gap-1.5">
              {(['all', 'Admin Sekolah', 'Pengawas', 'Guru Mapel'] as const).map((rf) => (
                <button
                  key={rf}
                  type="button"
                  onClick={() => setRoleFilter(rf)}
                  className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
                    roleFilter === rf
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  {rf === 'all' ? 'Semua Peran' : rf}
                </button>
              ))}
            </div>

            {pendingPortalCount > 0 && (
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200 flex items-center justify-between gap-2">
                <span>
                  Terdapat <strong>{pendingPortalCount}</strong> pendaftaran dari portal login yang masih berstatus <strong>Nonaktif</strong>. Klik tombol <strong>Aktifkan</strong> pada akun terkait agar dapat login.
                </span>
                {roleFilter !== 'Pengawas' && (
                  <button
                    type="button"
                    onClick={() => setRoleFilter('Pengawas')}
                    className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 text-[11px] font-semibold shrink-0 cursor-pointer"
                  >
                    Filter Pengawas
                  </button>
                )}
              </div>
            )}

            {directoryError && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-500 flex items-start justify-between gap-2">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{directoryError}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setDirectoryError(null)}
                  className="text-rose-400 hover:text-rose-300 shrink-0 cursor-pointer"
                  aria-label="Tutup pesan error"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {filteredTeachers.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-400">
                Tidak ada pengguna guru yang cocok dengan pencarian Anda.
              </div>
            ) : (
              <div className="space-y-3">
                {filteredTeachers.map((teacher) => {
                  const isCurrentActiveUser =
                    Boolean(activeTeacherEmail) &&
                    String(teacher?.email || '').toLowerCase() === String(activeTeacherEmail || '').toLowerCase();
                  const isPrimaryDefault = isCurrentActiveUser;

                  return (
                    <div
                      key={teacher.id}
                      className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-xl bg-emerald-600/15 border border-emerald-500/30 text-emerald-500 flex items-center justify-center font-bold text-xs shrink-0">
                          {String(teacher?.name || '')
                            .split(/\s+/)
                            .filter(Boolean)
                            .slice(0, 2)
                            .map((p) => p[0]?.toUpperCase() || '')
                            .join('') || 'GR'}
                        </div>

                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                              {teacher.name}
                            </span>
                            {isCurrentActiveUser && (
                              <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                                <UserCheck className="w-3 h-3" />
                                Sedang Login
                              </span>
                            )}
                            <span
                              className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                                teacher.status === 'Aktif'
                                  ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                                  : 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                              }`}
                            >
                              {teacher.status}
                            </span>
                            {teacher.needsPasswordReset && (
                              <span
                                title="Akun ini dipulihkan dari Cloud tanpa kata sandi lokal, sehingga belum bisa login. Klik Edit lalu isi Kata Sandi baru."
                                className="text-[10px] font-semibold px-2 py-0.5 rounded-full border bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-700"
                              >
                                Belum ada sandi – atur ulang
                              </span>
                            )}
                            <span
                              className={`text-[10px] font-semibold px-2 py-0.5 rounded-md border ${
                                teacher.role === 'Admin Sekolah'
                                  ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/70'
                                  : teacher.role === 'Pengawas'
                                  ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
                                  : 'bg-slate-200/70 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                              }`}
                            >
                              {teacher.role}
                            </span>
                            {teacher.source === 'portal_daftar' && (
                              <span className="text-[10px] font-medium px-2 py-0.5 rounded-md bg-indigo-500/15 text-indigo-400 border border-indigo-500/30">
                                Daftar via Portal
                              </span>
                            )}
                          </div>

                          <div className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
                            {teacher.email}
                          </div>

                          {(teacher.subject || teacher.school) && (
                            <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-2">
                              {teacher.subject && (
                                <span>
                                  {teacher.role === 'Pengawas' ? 'Tugas: ' : 'Mapel: '}
                                  {teacher.subject}
                                </span>
                              )}
                              {teacher.subject && teacher.school && <span>·</span>}
                              {teacher.school && <span>{teacher.school}</span>}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Actions */}
                      <div className="flex items-center gap-1.5 shrink-0">
                        {(() => {
                          const lockAdminAccount =
                            !isPrimaryAdmin && teacher.role === 'Admin Sekolah';
                          const isToggling = togglingId === teacher.id;
                          const disableToggle = isPrimaryDefault || lockAdminAccount || isToggling;
                          return (
                            <>
                              <button
                                type="button"
                                onClick={() => handleToggleStatus(teacher)}
                                disabled={disableToggle}
                                title={
                                  lockAdminAccount
                                    ? 'Hanya Admin Utama yang dapat mengubah status Admin Sekolah'
                                    : isPrimaryDefault
                                    ? 'Akun sedang aktif digunakan'
                                    : teacher.status === 'Aktif'
                                    ? 'Nonaktifkan akun'
                                    : 'Aktifkan akun'
                                }
                                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium border disabled:opacity-40 cursor-pointer transition-colors ${
                                  teacher.status !== 'Aktif' && !disableToggle
                                    ? 'bg-emerald-600 hover:bg-emerald-700 border-emerald-600 text-white'
                                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                                }`}
                              >
                                {isToggling
                                  ? 'Memproses...'
                                  : teacher.status === 'Aktif'
                                  ? 'Nonaktifkan'
                                  : 'Aktifkan'}
                              </button>

                              <button
                                type="button"
                                onClick={() => handleStartEdit(teacher)}
                                disabled={lockAdminAccount}
                                title={
                                  lockAdminAccount
                                    ? 'Hanya Admin Utama yang dapat mengedit Admin Sekolah'
                                    : 'Edit pengguna guru'
                                }
                                className="p-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-emerald-500 hover:border-emerald-500/40 disabled:opacity-40 cursor-pointer"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>

                              {!isPrimaryDefault &&
                                !lockAdminAccount &&
                                (confirmDeleteId === teacher.id ? (
                                  <div className="flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => handleConfirmDelete(teacher)}
                                      className="px-2 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold cursor-pointer"
                                    >
                                      Ya, Hapus
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteId(null)}
                                      className="px-2 py-1 rounded-lg bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] cursor-pointer"
                                    >
                                      Batal
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(teacher.id)}
                                    title="Hapus pengguna guru"
                                    className="p-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-rose-500 hover:bg-rose-950/30 hover:border-rose-500/40 cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                ))}
                            </>
                          );
                        })()}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {toastMsg && (
        <div className="fixed bottom-6 right-6 z-50 animate-in fade-in slide-in-from-bottom-3 duration-200">
          <div className="flex items-center gap-2.5 px-4 py-3 rounded-xl bg-slate-900 border border-slate-700 text-white shadow-2xl text-xs font-medium">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{toastMsg}</span>
          </div>
        </div>
      )}
    </div>
  );
};
