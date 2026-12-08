import React from 'react';
import { Menu, Moon, Sun, QrCode, ShieldCheck, Copy, Check, LogOut, Radio } from 'lucide-react';
import { useFirebase } from '../contexts/FirebaseContext';

interface TopHeaderProps {
  onToggleMobileMenu: () => void;
  activeTab: string;
  isDark: boolean;
  onToggleTheme: () => void;
  onOpenProjector: () => void;
  onOpenStudentMode: () => void;
  onLogout: () => void;
  showLogout?: boolean;
  tokenCode: string;
  teacherRole?: 'Guru Mapel' | 'Admin Sekolah' | 'Pengawas';
  isPrimaryAdmin?: boolean;
}

const tabTitles: Record<string, { category: string; title: string }> = {
  dashboard: { category: 'Utama', title: 'Dashboard Ringkasan' },
  generator: { category: 'Pembuatan Soal', title: 'AI Generator Soal Cerdas' },
  bank: { category: 'Pembuatan Soal', title: 'Bank Soal Guru' },
  google_forms: { category: 'Pembuatan Soal', title: 'Google Forms' },
  token: { category: 'Distribusi & Pelaksanaan', title: 'Token Siswa & Manajemen Akses' },
  distribusi: { category: 'Distribusi & Pelaksanaan', title: 'Distribusi Google Form' },
  monitoring: { category: 'Distribusi & Pelaksanaan', title: 'Ujian Live' },
  nilai_siswa: { category: 'Distribusi & Pelaksanaan', title: 'Nilai Siswa' },
  rekap: { category: 'Evaluasi & Analisis', title: 'Rekap Nilai Siswa' },
  pelanggaran: { category: 'Evaluasi & Analisis', title: 'Riwayat Pelanggaran' },
  monitor_login: { category: 'Evaluasi & Analisis', title: 'Monitor Peserta Login & ID Komputer / Laptop' },
  teacher_users: { category: 'Administrasi Sekolah', title: 'Pengguna Guru & Pengawas' },
  exam_participants: { category: 'Pengaturan & Sistem', title: 'Peserta Ujian' },
  settings_gas: { category: 'Administrasi Sekolah', title: 'Setting Web App (Code.gs)' },
  database_backup: { category: 'Administrasi Sekolah', title: 'Pengaturan & Cadangan Database' },
  clear_data: { category: 'Administrasi Sekolah', title: 'Clear Data & Cache' },
  download: { category: 'Pengaturan & Sistem', title: 'Download Aplikasi' },
  paket: { category: 'Administrasi Sekolah', title: 'Status Paket & Akun' },
};

export const TopHeader: React.FC<TopHeaderProps> = ({
  onToggleMobileMenu,
  activeTab,
  isDark,
  onToggleTheme,
  onOpenProjector,
  onOpenStudentMode,
  onLogout,
  showLogout = false,
  tokenCode,
  teacherRole = 'Admin Sekolah',
  isPrimaryAdmin = false,
}) => {
  const { firebaseStatus, isAnonymous, dataSaveStatus } = useFirebase();
  const isSchoolAdmin = teacherRole === 'Admin Sekolah';
  const isPengawas = teacherRole === 'Pengawas';
  const rawInfo = tabTitles[activeTab] || { category: 'Dashboard', title: 'Ringkasan' };
  const currentInfo = isPengawas
    ? activeTab === 'monitoring'
      ? { category: 'Pengawasan Ruang Ujian', title: 'Ujian Live (Pengawasan)' }
      : activeTab === 'pelanggaran'
      ? { category: 'Pengawasan Ruang Ujian', title: 'Riwayat Pelanggaran' }
      : activeTab === 'monitor_login'
      ? { category: 'Pengawasan Ruang Ujian', title: 'Monitor Peserta Login & ID Komputer / Laptop' }
      : activeTab === 'exam_participants'
      ? { category: 'Data Peserta', title: 'Daftar Peserta & Kode Akses' }
      : rawInfo
    : rawInfo;

  const [copied, setCopied] = React.useState(false);

  const roleLabel = isSchoolAdmin
    ? isPrimaryAdmin
      ? 'Admin Utama'
      : 'Admin Sekolah'
    : isPengawas
    ? 'Pengawas Ujian'
    : 'Guru Mapel';

  const roleBadgeClass = isSchoolAdmin
    ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
    : isPengawas
    ? 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60'
    : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60';

  const handleCopyToken = () => {
    if (!tokenCode) return;
    navigator.clipboard.writeText(tokenCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const liveBadgeText =
    dataSaveStatus === 'saving'
      ? 'MENYIMPAN...'
      : firebaseStatus === 'online'
      ? isAnonymous
        ? 'FIRESTORE LIVE · ANONIM'
        : 'FIRESTORE LIVE'
      : firebaseStatus === 'connecting'
      ? 'MENGHUBUNGKAN...'
      : firebaseStatus === 'offline'
      ? 'OFFLINE'
      : 'SYNC ERROR';

  const liveBadgeClass =
    firebaseStatus === 'online'
      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
      : firebaseStatus === 'connecting'
      ? 'bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800/60'
      : firebaseStatus === 'offline'
      ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
      : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60';

  return (
    <header className="h-16 px-4 sm:px-6 bg-white/90 dark:bg-[#080f1e]/90 backdrop-blur-md border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between gap-4 sticky top-0 z-30">
      {/* Left: Mobile Toggle & Single-Line Breadcrumb */}
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onToggleMobileMenu}
          aria-label="Buka Menu Navigasi"
          className="lg:hidden min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer shrink-0"
        >
          <Menu className="w-5 h-5" />
        </button>

        <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm min-w-0">
          <span className="hidden sm:inline text-slate-400 dark:text-slate-500 font-medium whitespace-nowrap">
            {currentInfo.category}
          </span>
          <span className="hidden sm:inline text-slate-300 dark:text-slate-700" aria-hidden="true">
            /
          </span>
          <h2 className="font-semibold text-slate-900 dark:text-slate-100 tracking-tight truncate">
            {currentInfo.title}
          </h2>
        </nav>
      </div>

      {/* Right: Clean Actions */}
      <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
        <span
          title="Status Koneksi Cloud Firestore & Autentikasi Otomatis"
          className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[10px] font-bold tracking-wide border whitespace-nowrap ${liveBadgeClass}`}
        >
          <Radio className={`w-3 h-3 shrink-0 ${firebaseStatus === 'online' ? 'animate-pulse' : ''}`} />
          <span>{liveBadgeText}</span>
        </span>

        <span
          className={`hidden xl:inline-flex items-center px-2.5 py-1 rounded-lg text-[11px] font-semibold border whitespace-nowrap ${roleBadgeClass}`}
        >
          {roleLabel}
        </span>

        {tokenCode && (
          <button
            type="button"
            onClick={handleCopyToken}
            title="Salin kode token aktif"
            className="hidden md:inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/80 border border-slate-200/90 dark:border-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <span className="text-slate-400 dark:text-slate-500">Token</span>
            <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
              {tokenCode}
            </span>
            {copied ? (
              <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
            ) : (
              <Copy className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            )}
          </button>
        )}

        <button
          type="button"
          onClick={onOpenProjector}
          className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100/80 dark:bg-slate-800/70 hover:bg-slate-200/80 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          title="Tampilkan Layar QR Proyektor"
        >
          <QrCode className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <span className="hidden md:inline">Layar Proyektor</span>
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          aria-label="Ganti Tema Gelap atau Terang"
          title="Ganti Tema Gelap / Terang"
          className="h-9 w-9 flex items-center justify-center text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer shrink-0"
        >
          {isDark ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
        </button>

        <button
          type="button"
          onClick={onOpenStudentMode}
          className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden sm:inline">Portal Siswa</span>
        </button>

        {showLogout && (
          <button
            type="button"
            onClick={onLogout}
            aria-label="Reset Sesi"
            title={`Keluar / Reset Sesi ${roleLabel}`}
            className="h-9 w-9 flex items-center justify-center text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-lg transition-colors cursor-pointer shrink-0"
          >
            <LogOut className="w-4 h-4" />
          </button>
        )}
      </div>
    </header>
  );
};
