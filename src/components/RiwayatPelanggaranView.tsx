import React, { useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  ShieldAlert,
  Download,
  Search,
  AlertTriangle,
  FileText,
  RefreshCw,
  Trash2,
  CheckCircle2,
  Lock,
  Radio,
  Users,
} from 'lucide-react';
import { StudentViolationLog } from '../types';

interface RiwayatPelanggaranViewProps {
  violations: StudentViolationLog[];
  teacherRole?: 'Guru Mapel' | 'Admin Sekolah' | 'Pengawas';
  onRefresh?: () => Promise<void> | void;
  onDeleteViolation?: (id: string) => Promise<void> | void;
  onClearViolations?: () => Promise<void> | void;
}

const VIOLATION_TYPES = [
  'Semua',
  'Pindah Tab',
  'Keluar Fullscreen',
  'Split Screen / Resize',
  'Kombinasi Tombol Dilarang',
  'Aplikasi Mengambang',
];

function formatDateTime(ts: number): string {
  const dt = new Date(Number(ts) || Date.now());
  if (isNaN(dt.getTime())) return '-';
  return dt.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export const RiwayatPelanggaranView: React.FC<RiwayatPelanggaranViewProps> = ({
  violations,
  teacherRole = 'Admin Sekolah',
  onRefresh,
  onDeleteViolation,
  onClearViolations,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('Semua');
  const [classFilter, setClassFilter] = useState('Semua');
  const [tokenFilter, setTokenFilter] = useState('Semua');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const canManage = teacherRole === 'Admin Sekolah' || teacherRole === 'Pengawas';

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3200);
  };

  const handleManualRefresh = async () => {
    if (!onRefresh) return;
    setIsRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    if (!onRefresh) return;
    onRefresh();
  }, [onRefresh]);

  useEffect(() => {
    if (!autoRefresh || !onRefresh) return;
    const timer = setInterval(() => {
      onRefresh();
    }, 5000);
    return () => clearInterval(timer);
  }, [autoRefresh, onRefresh]);

  const availableClasses = useMemo(() => {
    const set = new Set<string>();
    for (const v of violations) {
      const k = String(v.kelas || '').trim();
      if (k && k !== '-') set.add(k);
    }
    return ['Semua', ...Array.from(set).sort((a, b) => a.localeCompare(b, 'id'))];
  }, [violations]);

  const availableTokens = useMemo(() => {
    const set = new Set<string>();
    for (const v of violations) {
      const t = String(v.token || '').trim().toUpperCase();
      if (t && t !== '-') set.add(t);
    }
    return ['Semua', ...Array.from(set).sort()];
  }, [violations]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...violations]
      .sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0))
      .filter((v) => {
        const matchSearch =
          !q ||
          String(v.studentName || '').toLowerCase().includes(q) ||
          String(v.nisn || '').toLowerCase().includes(q) ||
          String(v.kelas || '').toLowerCase().includes(q) ||
          String(v.token || '').toLowerCase().includes(q) ||
          String(v.type || '').toLowerCase().includes(q);
        const matchType = typeFilter === 'Semua' || v.type === typeFilter;
        const matchClass = classFilter === 'Semua' || String(v.kelas || '').trim() === classFilter;
        const matchToken =
          tokenFilter === 'Semua' || String(v.token || '').trim().toUpperCase() === tokenFilter;
        return matchSearch && matchType && matchClass && matchToken;
      });
  }, [violations, searchQuery, typeFilter, classFilter, tokenFilter]);

  const stats = useMemo(() => {
    const oneDayAgo = Date.now() - 24 * 60 * 60 * 1000;
    const todayCount = violations.filter((v) => Number(v.timestamp) > oneDayAgo).length;
    const uniqueStudentKeys = new Set<string>();
    const blockedStudentKeys = new Set<string>();
    const countByStudent = new Map<string, number>();

    for (const v of violations) {
      const key =
        (v.nisn && v.nisn !== '-' ? v.nisn.trim().toLowerCase() : '') ||
        String(v.studentId || v.studentName || '').trim().toLowerCase();
      if (!key) continue;
      uniqueStudentKeys.add(key);
      const next = (countByStudent.get(key) || 0) + 1;
      countByStudent.set(key, next);
      if (v.isBlocked || next >= 3) {
        blockedStudentKeys.add(key);
      }
    }

    return {
      total: violations.length,
      todayCount,
      uniqueStudents: uniqueStudentKeys.size,
      blockedCount: blockedStudentKeys.size,
    };
  }, [violations]);

  const exportBeritaAcara = () => {
    const rows = filtered.length > 0 ? filtered : violations;
    const text = `BERITA ACARA AUDIT KEJUJURAN UJIAN CBT
Platform: Soalpintar.ai Secure Exam
Tanggal Cetak: ${new Date().toLocaleString('id-ID')}
Total Pelanggaran Terdeteksi: ${rows.length} Kejadian

DAFTAR BUKTI PELANGGARAN:
${
  rows.length === 0
    ? '- Tidak ada catatan pelanggaran (Seluruh peserta tertib).'
    : rows
        .map((v, i) => {
          return `${i + 1}. [${formatDateTime(v.timestamp)}] ${v.studentName || 'Siswa'} (NISN: ${
            v.nisn || '-'
          } | Kelas: ${v.kelas || '-'} | Token: ${v.token || '-'}) - Jenis: ${
            v.type
          } - Sanksi: Penalti ${v.penaltySeconds || 10} Detik${
            v.isBlocked ? ' [DIBLOKIR]' : ''
          }`;
        })
        .join('\n')
}

Mengetahui,
Pengawas Ujian / Admin Sekolah
`;
    const element = document.createElement('a');
    const file = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const objectUrl = URL.createObjectURL(file);
    element.href = objectUrl;
    element.download = `Berita_Acara_Pelanggaran_Soalpintar_${new Date().toISOString().slice(0, 10)}.txt`;
    document.body.appendChild(element);
    element.click();
    element.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    showToast('Berita acara pelanggaran (.txt) berhasil diunduh.');
  };

  const handleExportExcel = () => {
    const rows = filtered.length > 0 ? filtered : violations;
    if (rows.length === 0) {
      showToast('Belum ada data pelanggaran untuk diekspor.');
      return;
    }
    const sheetRows = rows.map((v, idx) => ({
      No: idx + 1,
      'Waktu Kejadian': formatDateTime(v.timestamp),
      'Nama Siswa': v.studentName || '-',
      NISN: v.nisn || '-',
      Kelas: v.kelas || '-',
      'Token Ujian': v.token || '-',
      'Jenis Pelanggaran': v.type,
      'Sanksi (Detik)': v.penaltySeconds || 10,
      'Status Peserta': v.isBlocked ? 'Diblokir Otomatis' : 'Terekam',
    }));
    const ws = XLSX.utils.json_to_sheet(sheetRows);
    ws['!cols'] = [
      { wch: 6 },
      { wch: 22 },
      { wch: 26 },
      { wch: 15 },
      { wch: 12 },
      { wch: 14 },
      { wch: 24 },
      { wch: 15 },
      { wch: 18 },
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Riwayat Pelanggaran');
    XLSX.writeFile(wb, `Riwayat_Pelanggaran_Ujian_${new Date().toISOString().slice(0, 10)}.xlsx`);
    showToast(`${rows.length} catatan pelanggaran diekspor ke Excel (.xlsx).`);
  };

  const handleDeleteOne = async (id: string) => {
    if (!onDeleteViolation) return;
    setBusyId(id);
    try {
      await onDeleteViolation(id);
      showToast('Catatan pelanggaran dihapus.');
    } finally {
      setBusyId(null);
    }
  };

  const handleClearAll = async () => {
    if (!onClearViolations) return;
    await onClearViolations();
    setConfirmClearAll(false);
    showToast('Seluruh riwayat pelanggaran telah dikosongkan.');
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Riwayat Pelanggaran Ujian
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Rekaman otomatis dari seluruh perangkat siswa saat melakukan pindah tab, keluar fullscreen, atau membuka jendela lain.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onRefresh && (
            <>
              <button
                type="button"
                onClick={() => setAutoRefresh((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border transition-colors cursor-pointer ${
                  autoRefresh
                    ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
                    : 'bg-white dark:bg-[#0d1424] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800'
                }`}
              >
                <Radio className={`w-3.5 h-3.5 ${autoRefresh ? 'animate-pulse text-emerald-500' : ''}`} />
                <span>{autoRefresh ? 'Auto-Sync 5 dtk' : 'Auto-Sync Mati'}</span>
              </button>

              <button
                type="button"
                onClick={handleManualRefresh}
                disabled={isRefreshing}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-white dark:bg-[#0d1424] hover:bg-slate-50 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                <span>Perbarui</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={handleExportExcel}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 border border-emerald-200 dark:border-emerald-800/70 rounded-lg transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Ekspor Excel</span>
          </button>

          <button
            type="button"
            onClick={exportBeritaAcara}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 dark:bg-indigo-600 hover:bg-slate-800 dark:hover:bg-indigo-500 rounded-lg transition-colors cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Berita Acara (TXT)</span>
          </button>
        </div>
      </div>

      {toastMsg && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/70 text-emerald-700 dark:text-emerald-300 text-xs font-medium flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* 4 KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-[#0d1424] border border-slate-200 dark:border-slate-800/80 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Total Pelanggaran</span>
            <ShieldAlert className="w-4 h-4 text-rose-500" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {stats.total}
          </div>
        </div>

        <div className="bg-white dark:bg-[#0d1424] border border-slate-200 dark:border-slate-800/80 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Hari Ini (24 Jam)</span>
            <AlertTriangle className="w-4 h-4 text-amber-500" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400">
            {stats.todayCount}
          </div>
        </div>

        <div className="bg-white dark:bg-[#0d1424] border border-slate-200 dark:border-slate-800/80 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Peserta Terlibat</span>
            <Users className="w-4 h-4 text-indigo-500" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-indigo-600 dark:text-indigo-400">
            {stats.uniqueStudents}
          </div>
        </div>

        <div className="bg-white dark:bg-[#0d1424] border border-slate-200 dark:border-slate-800/80 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Terblokir Otomatis</span>
            <Lock className="w-4 h-4 text-rose-500" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-rose-600 dark:text-rose-400">
            {stats.blockedCount}
          </div>
        </div>
      </div>

      {/* Filter & Actions Bar */}
      <div className="bg-white dark:bg-[#0d1424] border border-slate-200 dark:border-slate-800/80 rounded-xl p-4 flex flex-col xl:flex-row gap-3 xl:items-center justify-between">
        <div className="flex flex-wrap items-center gap-3 flex-1">
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari nama, NISN, kelas, token..."
              className="w-full text-xs pl-8 pr-3 py-2 bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
            />
          </div>

          <select
            aria-label="Filter Jenis Pelanggaran"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="text-xs bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 cursor-pointer"
          >
            {VIOLATION_TYPES.map((t) => (
              <option key={t} value={t}>
                {t === 'Semua' ? 'Semua Jenis Pelanggaran' : t}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter Kelas"
            value={classFilter}
            onChange={(e) => setClassFilter(e.target.value)}
            className="text-xs bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 cursor-pointer"
          >
            {availableClasses.map((cls) => (
              <option key={cls} value={cls}>
                {cls === 'Semua' ? 'Semua Kelas' : cls}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter Token"
            value={tokenFilter}
            onChange={(e) => setTokenFilter(e.target.value)}
            className="text-xs font-mono bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 cursor-pointer"
          >
            {availableTokens.map((tok) => (
              <option key={tok} value={tok}>
                {tok === 'Semua' ? 'Semua Token' : `Token: ${tok}`}
              </option>
            ))}
          </select>
        </div>

        {canManage && onClearViolations && violations.length > 0 && (
          <div className="flex items-center gap-2 shrink-0">
            {confirmClearAll ? (
              <div className="flex items-center gap-2">
                <span className="text-xs text-rose-500 font-medium">Kosongkan riwayat?</span>
                <button
                  type="button"
                  onClick={handleClearAll}
                  className="px-3 py-1.5 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-500 rounded-lg cursor-pointer"
                >
                  Ya, Hapus
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(false)}
                  className="px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 rounded-lg cursor-pointer"
                >
                  Batal
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClearAll(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/50 border border-rose-200 dark:border-rose-800/60 rounded-lg transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Kosongkan Riwayat</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Violations Audit Table */}
      <div className="bg-white dark:bg-[#0d1424] border border-slate-200 dark:border-slate-800/80 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50">
                <th className="py-3 px-4">Waktu Kejadian</th>
                <th className="py-3 px-4">Peserta & NISN</th>
                <th className="py-3 px-4">Kelas / Token</th>
                <th className="py-3 px-4">Jenis Pelanggaran</th>
                <th className="py-3 px-4">Sanksi Sistem</th>
                <th className="py-3 px-4 text-right">Status & Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 px-5 text-center space-y-2">
                    <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" />
                    <div className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                      {violations.length === 0
                        ? 'Belum ada catatan pelanggaran ujian'
                        : 'Tidak ada pelanggaran yang cocok dengan filter'}
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                      {violations.length === 0
                        ? 'Seluruh peserta mengerjakan ujian dengan tertib. Pelanggaran pindah tab, keluar fullscreen, atau split screen akan otomatis muncul di sini.'
                        : 'Ubah kata kunci pencarian atau pilih filter jenis/kelas/token lain.'}
                    </p>
                  </td>
                </tr>
              ) : (
                filtered.map((log) => (
                  <tr
                    key={log.id}
                    className="hover:bg-slate-50 dark:hover:bg-slate-900/50 transition-colors"
                  >
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {formatDateTime(log.timestamp)}
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {log.studentName || 'Siswa CBT'}
                      </div>
                      <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                        NISN: {log.nisn || '-'}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-700 dark:text-slate-200">
                        {log.kelas || '-'}
                      </div>
                      {log.token && log.token !== '-' && (
                        <div className="text-[11px] font-mono text-indigo-600 dark:text-indigo-400">
                          {log.token}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-rose-700 dark:text-rose-400">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>{log.type}</span>
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      Kunci Layar {log.penaltySeconds || 10} dtk
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center justify-end gap-2">
                        {log.isBlocked ? (
                          <span className="text-[11px] font-semibold text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/50 px-2 py-0.5 rounded-md border border-rose-200 dark:border-rose-800/70">
                            Diblokir
                          </span>
                        ) : (
                          <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded-md border border-emerald-200 dark:border-emerald-800">
                            Terekam
                          </span>
                        )}
                        {canManage && onDeleteViolation && (
                          <button
                            type="button"
                            onClick={() => handleDeleteOne(log.id)}
                            disabled={busyId === log.id}
                            title="Hapus catatan pelanggaran ini"
                            className="p-1.5 text-slate-400 hover:text-rose-500 dark:hover:text-rose-400 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
