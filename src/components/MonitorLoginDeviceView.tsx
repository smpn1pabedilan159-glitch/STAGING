import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Laptop,
  Monitor,
  Smartphone,
  Search,
  RefreshCw,
  Copy,
  Check,
  Unlock,
  Lock,
  AlertTriangle,
  ShieldAlert,
  ShieldCheck,
  Download,
  Trash2,
  Eye,
  X,
  Globe,
  Clock,
  Users,
  Cpu,
} from 'lucide-react';
import { StudentDeviceLoginRecord, StudentDeviceMonitorSummary } from '../types';
import { parseResponseJsonSafe } from '../utils/safeFetchJson';

interface MonitorLoginDeviceViewProps {
  teacherRole?: 'Guru Mapel' | 'Admin Sekolah' | 'Pengawas';
}

const EMPTY_SUMMARY: StudentDeviceMonitorSummary = {
  totalRecords: 0,
  onlineCount: 0,
  desktopCount: 0,
  mobileCount: 0,
  uniqueDevicesCount: 0,
  lockedCount: 0,
  blockedCount: 0,
  sharedDevices: [],
  multiDeviceStudents: [],
  tokens: [],
  classes: [],
};

function formatDateTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '-';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '-';
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatRelativeTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '-';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 10) return 'Baru saja';
  if (diffSec < 60) return `${diffSec} dtk lalu`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} mnt lalu`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} jam lalu`;
  return `${Math.floor(hrs / 24)} hari lalu`;
}

export const MonitorLoginDeviceView: React.FC<MonitorLoginDeviceViewProps> = ({
  teacherRole = 'Admin Sekolah',
}) => {
  const [records, setRecords] = useState<StudentDeviceLoginRecord[]>([]);
  const [summary, setSummary] = useState<StudentDeviceMonitorSummary>(EMPTY_SUMMARY);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [autoRefresh, setAutoRefresh] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [deviceFilter, setDeviceFilter] = useState<'all' | 'desktop' | 'mobile'>('all');
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'active' | 'mengerjakan' | 'selesai' | 'diblokir' | 'locked' | 'anomaly'
  >('all');
  const [tokenFilter, setTokenFilter] = useState<string>('all');

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<StudentDeviceLoginRecord | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState<boolean>(false);

  const isSchoolAdmin = teacherRole === 'Admin Sekolah';
  const canDeleteRecord = teacherRole === 'Admin Sekolah' || teacherRole === 'Pengawas';

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3200);
  };

  const fetchMonitorData = useCallback(async (manual = false) => {
    if (manual) setIsRefreshing(true);
    try {
      const res = await fetch('/api/monitor/student-logins', {
        method: 'GET',
        credentials: 'include',
      });
      const data = await parseResponseJsonSafe(res);
      if (!res.ok || !data?.success) {
        setErrorMsg(
          data?.message || data?.error || `Gagal memuat data monitor peserta (${res.status}).`
        );
        return;
      }
      setErrorMsg(null);
      setRecords(Array.isArray(data.records) ? data.records : []);
      setSummary(data.summary || EMPTY_SUMMARY);
    } catch {
      setErrorMsg('Tidak dapat terhubung ke server monitoring peserta.');
    } finally {
      setIsLoading(false);
      if (manual) setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchMonitorData(false);
  }, [fetchMonitorData]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(() => {
      fetchMonitorData(false);
    }, 5000);
    return () => clearInterval(timer);
  }, [autoRefresh, fetchMonitorData]);

  const sharedDeviceSet = useMemo(
    () => new Set(summary.sharedDevices.map((d) => d.deviceId.toLowerCase())),
    [summary.sharedDevices]
  );

  const multiDeviceStudentSet = useMemo(
    () => new Set(summary.multiDeviceStudents.map((s) => s.nisn.trim().toLowerCase())),
    [summary.multiDeviceStudents]
  );

  const anomalyTotalCount =
    summary.sharedDevices.length + summary.multiDeviceStudents.length;

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return records.filter((rec) => {
      const isShared = sharedDeviceSet.has(rec.deviceId.toLowerCase());
      const isMultiDev =
        rec.nisn && rec.nisn !== '-' && multiDeviceStudentSet.has(rec.nisn.trim().toLowerCase());

      if (deviceFilter === 'desktop' && String(rec.deviceType).toLowerCase().includes('hp')) {
        return false;
      }
      if (deviceFilter === 'mobile' && !String(rec.deviceType).toLowerCase().includes('hp')) {
        return false;
      }

      if (tokenFilter !== 'all' && rec.token.toUpperCase() !== tokenFilter.toUpperCase()) {
        return false;
      }

      if (statusFilter === 'active') {
        if (rec.status !== 'login' && rec.status !== 'ruang_tunggu' && rec.status !== 'mengerjakan') {
          return false;
        }
      } else if (statusFilter === 'mengerjakan' && rec.status !== 'mengerjakan') {
        return false;
      } else if (statusFilter === 'selesai' && rec.status !== 'selesai') {
        return false;
      } else if (statusFilter === 'diblokir' && rec.status !== 'diblokir') {
        return false;
      } else if (statusFilter === 'locked' && !rec.isDeviceLocked) {
        return false;
      } else if (statusFilter === 'anomaly' && !isShared && !isMultiDev) {
        return false;
      }

      if (!q) return true;
      return (
        rec.studentName.toLowerCase().includes(q) ||
        rec.nisn.toLowerCase().includes(q) ||
        rec.kelas.toLowerCase().includes(q) ||
        (rec.ruang || '').toLowerCase().includes(q) ||
        rec.token.toLowerCase().includes(q) ||
        rec.deviceId.toLowerCase().includes(q) ||
        rec.deviceCode.toLowerCase().includes(q) ||
        (rec.ipAddress || '').toLowerCase().includes(q) ||
        (rec.osName || '').toLowerCase().includes(q) ||
        (rec.browserName || '').toLowerCase().includes(q)
      );
    });
  }, [
    records,
    searchQuery,
    deviceFilter,
    statusFilter,
    tokenFilter,
    sharedDeviceSet,
    multiDeviceStudentSet,
  ]);

  const handleCopyDeviceId = (text: string, recordId: string) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopiedId(recordId);
    setTimeout(() => setCopiedId(null), 1800);
    showToast(`ID Perangkat disalin: ${text}`);
  };

  const handleUnlockDevice = async (rec: StudentDeviceLoginRecord) => {
    setActionBusyId(rec.id);
    try {
      const res = await fetch('/api/monitor/student-logins/unlock', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: rec.token,
          deviceId: rec.deviceId,
          nisn: rec.nisn,
        }),
      });
      const data = await parseResponseJsonSafe(res);
      if (!res.ok || !data?.success) {
        showToast(data?.message || 'Gagal membuka kunci perangkat.');
        return;
      }
      setRecords(Array.isArray(data.records) ? data.records : []);
      if (data.summary) setSummary(data.summary);
      if (selectedDetail && selectedDetail.id === rec.id) {
        setSelectedDetail({ ...selectedDetail, isDeviceLocked: false, status: 'login', violationsCount: 0 });
      }
      showToast(`Kunci perangkat ${rec.deviceCode} untuk ${rec.studentName} berhasil dibuka.`);
    } catch {
      showToast('Terjadi kesalahan koneksi saat membuka kunci perangkat.');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleDeleteRecord = async (rec: StudentDeviceLoginRecord) => {
    setActionBusyId(rec.id);
    try {
      const res = await fetch(`/api/monitor/student-logins/${encodeURIComponent(rec.id)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      const data = await parseResponseJsonSafe(res);
      if (!res.ok || !data?.success) {
        showToast(data?.message || 'Gagal menghapus log perangkat.');
        return;
      }
      setRecords(Array.isArray(data.records) ? data.records : []);
      if (data.summary) setSummary(data.summary);
      if (selectedDetail?.id === rec.id) setSelectedDetail(null);
      showToast(`Riwayat login ${rec.studentName} (${rec.deviceCode}) dihapus.`);
    } catch {
      showToast('Gagal menghapus catatan login perangkat.');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleClearAllLogs = async () => {
    try {
      const res = await fetch('/api/monitor/student-logins', {
        method: 'DELETE',
        credentials: 'include',
      });
      const data = await parseResponseJsonSafe(res);
      if (res.ok && data?.success) {
        setRecords(Array.isArray(data.records) ? data.records : []);
        if (data.summary) setSummary(data.summary);
        showToast('Seluruh riwayat monitor login perangkat berhasil dikosongkan.');
      } else {
        showToast(data?.message || 'Gagal mengosongkan riwayat.');
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.');
    } finally {
      setConfirmClearAll(false);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'No',
      'Nama Peserta',
      'NISN',
      'Kelas',
      'Ruang/Sesi',
      'Token Ujian',
      'Kode Komputer/Perangkat',
      'ID Perangkat (Full)',
      'Kategori Perangkat',
      'Sistem Operasi',
      'Browser',
      'Resolusi Layar',
      'Alamat IP',
      'Waktu Login',
      'Aktivitas Terakhir',
      'Frekuensi Login',
      'Status Sesi',
      'Kunci Perangkat',
      'Pelanggaran',
      'Catatan Anomali',
    ];

    const escapeCsv = (val: unknown) => {
      const str = String(val ?? '');
      return `"${str.replace(/"/g, '""')}"`;
    };

    const rows = filteredRecords.map((r, idx) => {
      const notes: string[] = [];
      if (sharedDeviceSet.has(r.deviceId.toLowerCase())) {
        notes.push('1 Perangkat Dipakai >1 Siswa');
      }
      if (r.nisn && r.nisn !== '-' && multiDeviceStudentSet.has(r.nisn.trim().toLowerCase())) {
        notes.push('1 Siswa Login di >1 Perangkat');
      }
      return [
        idx + 1,
        r.studentName,
        r.nisn,
        r.kelas,
        [r.ruang, r.sesi].filter(Boolean).join(' / ') || '-',
        r.token,
        r.deviceCode,
        r.deviceId,
        r.deviceType,
        r.osName,
        r.browserName,
        r.screenResolution || '-',
        r.ipAddress || '-',
        formatDateTime(r.loginAt),
        formatDateTime(r.lastActivityAt),
        `${r.loginCount}x`,
        r.status,
        r.isDeviceLocked ? 'Terkunci' : 'Terbuka',
        r.violationsCount,
        notes.join('; ') || 'Normal',
      ]
        .map(escapeCsv)
        .join(',');
    });

    const csvContent = '\uFEFF' + [headers.map(escapeCsv).join(','), ...rows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `Monitor_Login_ID_Komputer_Soalpintar_${Date.now()}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Laporan CSV Monitor Peserta Login & ID Komputer berhasil diunduh.');
  };

  return (
    <div className="space-y-6">
      {toastMsg && (
        <div className="fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-slate-800 text-white text-xs font-medium shadow-xl border border-slate-700 flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-indigo-950/70 border border-indigo-200 dark:border-indigo-800/70 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
              <Laptop className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                Monitor Peserta Login &amp; ID Komputer / Laptop
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-0.5">
                Pelacakan real-time peserta yang masuk portal ujian beserta ID perangkat keras komputer/laptop, IP address, sistem operasi, dan deteksi anomali multi-akun.
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setAutoRefresh((prev) => !prev)}
            className={`px-3 py-2 text-xs font-semibold rounded-xl border transition-colors flex items-center gap-1.5 cursor-pointer ${
              autoRefresh
                ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                autoRefresh ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'
              }`}
            />
            <span>{autoRefresh ? 'Live 5 dtk' : 'Auto-Refresh Off'}</span>
          </button>

          <button
            type="button"
            onClick={() => fetchMonitorData(true)}
            disabled={isRefreshing}
            className="px-3 py-2 text-xs font-semibold rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredRecords.length === 0}
            className="px-3.5 py-2 text-xs font-semibold rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Unduh Laporan CSV</span>
          </button>

          {isSchoolAdmin && records.length > 0 && (
            <button
              type="button"
              onClick={() => setConfirmClearAll(true)}
              className="px-3 py-2 text-xs font-semibold rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/70 text-rose-600 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-900/50 transition-colors flex items-center gap-1.5 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Bersihkan Log</span>
            </button>
          )}
        </div>
      </div>

      {/* KPI Evaluation Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/80 rounded-2xl p-4 sm:p-5 shadow-xs space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Peserta Login Terpantau
            </span>
            <div className="w-8 h-8 rounded-lg bg-emerald-50 dark:bg-emerald-950/70 border border-emerald-200 dark:border-emerald-800/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
              <Users className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl sm:text-3xl font-extrabold font-mono text-slate-900 dark:text-white">
            {summary.totalRecords}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            <span className="font-semibold text-emerald-600 dark:text-emerald-400">
              {summary.onlineCount} aktif/online
            </span>{' '}
            · {summary.tokens.length} token ujian
          </div>
        </div>

        <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/80 rounded-2xl p-4 sm:p-5 shadow-xs space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Komputer / Laptop
            </span>
            <div className="w-8 h-8 rounded-lg bg-indigo-50 dark:bg-indigo-950/70 border border-indigo-200 dark:border-indigo-800/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
              <Monitor className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl sm:text-3xl font-extrabold font-mono text-slate-900 dark:text-white">
            {summary.desktopCount}
            <span className="text-sm font-normal text-slate-400 ml-1.5">
              / {summary.uniqueDevicesCount} ID unik
            </span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            HP / Tablet: <strong className="font-mono text-slate-700 dark:text-slate-200">{summary.mobileCount}</strong> perangkat
          </div>
        </div>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'anomaly' ? 'all' : 'anomaly')}
          className={`text-left bg-white dark:bg-[#0b1324] border rounded-2xl p-4 sm:p-5 shadow-xs space-y-2 transition-colors cursor-pointer ${
            anomalyTotalCount > 0
              ? 'border-amber-300 dark:border-amber-700/70 hover:border-amber-400'
              : 'border-slate-200 dark:border-slate-800/80'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Evaluasi Anomali ID
            </span>
            <div
              className={`w-8 h-8 rounded-lg border flex items-center justify-center ${
                anomalyTotalCount > 0
                  ? 'bg-amber-50 dark:bg-amber-950/70 border-amber-200 dark:border-amber-800/60 text-amber-600 dark:text-amber-400'
                  : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-400'
              }`}
            >
              <AlertTriangle className="w-4 h-4" />
            </div>
          </div>
          <div
            className={`text-2xl sm:text-3xl font-extrabold font-mono ${
              anomalyTotalCount > 0
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-slate-900 dark:text-white'
            }`}
          >
            {anomalyTotalCount}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {summary.sharedDevices.length} PC multi-siswa · {summary.multiDeviceStudents.length} siswa multi-PC
          </div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'locked' ? 'all' : 'locked')}
          className="text-left bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/80 hover:border-slate-300 dark:hover:border-slate-700 rounded-2xl p-4 sm:p-5 shadow-xs space-y-2 transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Kunci &amp; Blokir Perangkat
            </span>
            <div className="w-8 h-8 rounded-lg bg-rose-50 dark:bg-rose-950/70 border border-rose-200 dark:border-rose-800/60 text-rose-600 dark:text-rose-400 flex items-center justify-center">
              <Lock className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl sm:text-3xl font-extrabold font-mono text-slate-900 dark:text-white">
            {summary.lockedCount}
            <span className="text-sm font-normal text-slate-400 ml-1.5">
              / {summary.blockedCount} diblokir
            </span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            Klik untuk filter perangkat terkunci
          </div>
        </button>
      </div>

      {/* Evaluasi & Analisis Anomali Perangkat */}
      {anomalyTotalCount > 0 && (
        <div className="bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/60 rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300 font-bold text-xs sm:text-sm">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>Analisis Keamanan Perangkat: Terdeteksi {anomalyTotalCount} Anomali Login</span>
            </div>
            {statusFilter !== 'anomaly' && (
              <button
                type="button"
                onClick={() => setStatusFilter('anomaly')}
                className="self-start sm:self-auto text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-amber-600 text-white hover:bg-amber-700 cursor-pointer"
              >
                Tampilkan Hanya Anomali
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {summary.sharedDevices.map((sd) => (
              <div
                key={sd.deviceId}
                className="bg-white dark:bg-[#0b1324] border border-amber-200 dark:border-amber-800/50 rounded-xl p-3 flex items-start justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <Laptop className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    <span className="font-mono">{sd.deviceCode}</span>
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-sm bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-300">
                      Dipakai {sd.students.length} Peserta
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {sd.students.map((s) => `${s.studentName} (${s.nisn})`).join(', ')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('all');
                    setSearchQuery(sd.deviceId);
                  }}
                  className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline shrink-0 cursor-pointer"
                >
                  Filter ID
                </button>
              </div>
            ))}

            {summary.multiDeviceStudents.map((ms) => (
              <div
                key={ms.nisn}
                className="bg-white dark:bg-[#0b1324] border border-rose-200 dark:border-rose-800/50 rounded-xl p-3 flex items-start justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5 flex-wrap">
                    <span>{ms.studentName}</span>
                    <span className="font-mono text-[11px] text-slate-500">({ms.nisn})</span>
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-sm bg-rose-100 dark:bg-rose-900/60 text-rose-700 dark:text-rose-300">
                      Login di {ms.devices.length} Perangkat
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate">
                    {ms.devices.map((d) => d.deviceCode).join(' · ')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('all');
                    setSearchQuery(ms.nisn);
                  }}
                  className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline shrink-0 cursor-pointer"
                >
                  Filter NISN
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Filter & Search Bar */}
      <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/80 rounded-2xl p-4 flex flex-col xl:flex-row gap-3 xl:items-center justify-between shadow-xs">
        <div className="relative flex-1 min-w-[240px]">
          <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cari nama siswa, NISN, kode PC / Device ID, IP address, OS, atau token..."
            className="w-full text-xs pl-9 pr-8 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-900 dark:text-slate-100 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              aria-label="Hapus pencarian"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={deviceFilter}
            onChange={(e) => setDeviceFilter(e.target.value as typeof deviceFilter)}
            aria-label="Filter jenis perangkat"
            className="text-xs bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-700 dark:text-slate-200"
          >
            <option value="all">Semua Perangkat</option>
            <option value="desktop">Komputer / Laptop</option>
            <option value="mobile">HP / Tablet</option>
          </select>

          <select
            value={tokenFilter}
            onChange={(e) => setTokenFilter(e.target.value)}
            aria-label="Filter token ujian"
            className="text-xs bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-700 dark:text-slate-200"
          >
            <option value="all">Semua Token ({summary.tokens.length})</option>
            {summary.tokens.map((tok) => (
              <option key={tok} value={tok}>
                Token: {tok}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
            aria-label="Filter status sesi"
            className="text-xs bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-700 dark:text-slate-200"
          >
            <option value="all">Semua Status</option>
            <option value="active">Aktif / Sedang Login</option>
            <option value="mengerjakan">Mengerjakan Ujian</option>
            <option value="selesai">Selesai Ujian</option>
            <option value="diblokir">Diblokir Anti-Cheat</option>
            <option value="locked">Perangkat Terkunci</option>
            <option value="anomaly">Anomali / Konflik ID</option>
          </select>
        </div>
      </div>

      {errorMsg && (
        <div className="p-4 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Main Table */}
      <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/90 rounded-2xl shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-[#0e172a] border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 uppercase tracking-wider font-semibold">
              <tr>
                <th className="py-3.5 px-4">Peserta &amp; Kelas</th>
                <th className="py-3.5 px-4">Token</th>
                <th className="py-3.5 px-4">ID Komputer / Laptop</th>
                <th className="py-3.5 px-4">Sistem &amp; IP</th>
                <th className="py-3.5 px-4">Login &amp; Aktivitas</th>
                <th className="py-3.5 px-4">Status &amp; Kunci</th>
                <th className="py-3.5 px-4 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {isLoading ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400">
                    Memuat data peserta login &amp; ID perangkat...
                  </td>
                </tr>
              ) : filteredRecords.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400">
                    {records.length === 0
                      ? 'Belum ada peserta yang login ke portal ujian. Data ID Komputer / Laptop akan otomatis terekam saat siswa masuk menggunakan Token Ujian.'
                      : 'Tidak ada data peserta atau ID perangkat yang cocok dengan filter.'}
                  </td>
                </tr>
              ) : (
                filteredRecords.map((rec) => {
                  const isMobile = String(rec.deviceType).toLowerCase().includes('hp');
                  const isShared = sharedDeviceSet.has(rec.deviceId.toLowerCase());
                  const isMultiDev =
                    rec.nisn &&
                    rec.nisn !== '-' &&
                    multiDeviceStudentSet.has(rec.nisn.trim().toLowerCase());
                  const isBusy = actionBusyId === rec.id;

                  return (
                    <tr
                      key={rec.id}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/30 transition-colors"
                    >
                      {/* Peserta */}
                      <td className="py-3.5 px-4">
                        <div className="font-semibold text-slate-900 dark:text-white">
                          {rec.studentName}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                          NISN: {rec.nisn} · {rec.kelas}
                        </div>
                        {(rec.ruang || rec.sesi) && (
                          <div className="text-[10px] text-indigo-600 dark:text-indigo-400 mt-0.5">
                            {[rec.ruang ? `Ruang ${rec.ruang}` : '', rec.sesi ? `Sesi ${rec.sesi}` : '']
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                        )}
                      </td>

                      {/* Token */}
                      <td className="py-3.5 px-4">
                        <span className="inline-block font-mono font-bold px-2 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
                          {rec.token}
                        </span>
                      </td>

                      {/* ID Komputer / Laptop */}
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2">
                          <div
                            className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 border ${
                              isMobile
                                ? 'bg-sky-50 dark:bg-sky-950/60 border-sky-200 dark:border-sky-800 text-sky-600 dark:text-sky-400'
                                : 'bg-indigo-50 dark:bg-indigo-950/60 border-indigo-200 dark:border-indigo-800 text-indigo-600 dark:text-indigo-400'
                            }`}
                            title={rec.deviceType}
                          >
                            {isMobile ? (
                              <Smartphone className="w-3.5 h-3.5" />
                            ) : (
                              <Laptop className="w-3.5 h-3.5" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono font-bold text-slate-900 dark:text-white">
                                {rec.deviceCode}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleCopyDeviceId(rec.deviceId, rec.id)}
                                className="text-slate-400 hover:text-indigo-500 cursor-pointer"
                                title={`Salin ID lengkap: ${rec.deviceId}`}
                              >
                                {copiedId === rec.id ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                            <div
                              className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate max-w-[180px]"
                              title={rec.deviceId}
                            >
                              {rec.deviceId}
                            </div>
                          </div>
                        </div>

                        {(isShared || isMultiDev) && (
                          <div className="flex flex-wrap gap-1 mt-1.5">
                            {isShared && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm text-[10px] font-semibold bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800">
                                <AlertTriangle className="w-2.5 h-2.5" />
                                PC Dipakai &gt;1 Siswa
                              </span>
                            )}
                            {isMultiDev && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm text-[10px] font-semibold bg-rose-100 dark:bg-rose-950/70 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800">
                                <AlertTriangle className="w-2.5 h-2.5" />
                                Siswa Ganti PC
                              </span>
                            )}
                          </div>
                        )}
                      </td>

                      {/* Sistem & IP */}
                      <td className="py-3.5 px-4">
                        <div className="text-slate-800 dark:text-slate-200 font-medium">
                          {rec.osName} · {rec.browserName}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 flex items-center gap-1.5 mt-0.5">
                          <Globe className="w-3 h-3 text-slate-400 shrink-0" />
                          <span>{rec.ipAddress || '-'}</span>
                          {rec.screenResolution && <span>· {rec.screenResolution}</span>}
                        </div>
                      </td>

                      {/* Login & Aktivitas */}
                      <td className="py-3.5 px-4">
                        <div className="text-slate-800 dark:text-slate-200 font-mono text-[11px]">
                          {formatDateTime(rec.loginAt)}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1">
                          <Clock className="w-3 h-3 shrink-0" />
                          <span>Aktif {formatRelativeTime(rec.lastActivityAt)}</span>
                          <span className="font-mono">({rec.loginCount}x)</span>
                        </div>
                      </td>

                      {/* Status & Kunci */}
                      <td className="py-3.5 px-4 space-y-1">
                        <div>
                          {rec.status === 'mengerjakan' && (
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                              Mengerjakan
                            </span>
                          )}
                          {rec.status === 'login' && (
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                              <span className="w-2 h-2 rounded-full bg-indigo-500" />
                              Login Portal
                            </span>
                          )}
                          {rec.status === 'ruang_tunggu' && (
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-sky-600 dark:text-sky-400">
                              <span className="w-2 h-2 rounded-full bg-sky-500" />
                              Ruang Tunggu
                            </span>
                          )}
                          {rec.status === 'terputus' && (
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                              <span className="w-2 h-2 rounded-full bg-amber-500" />
                              Terputus
                            </span>
                          )}
                          {rec.status === 'diblokir' && (
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-rose-600 dark:text-rose-400">
                              <span className="w-2 h-2 rounded-full bg-rose-500" />
                              Diblokir ({rec.violationsCount}x)
                            </span>
                          )}
                          {rec.status === 'selesai' && (
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                              <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                              Selesai Ujian
                            </span>
                          )}
                        </div>

                        <div>
                          {rec.isDeviceLocked ? (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm text-[10px] font-semibold bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800/70">
                              <Lock className="w-2.5 h-2.5" />
                              ID Terkunci
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm text-[10px] font-medium bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800/60">
                              Akses Terbuka
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Actions */}
                      <td className="py-3.5 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setSelectedDetail(rec)}
                            className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                            title="Detail Perangkat"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>

                          {(rec.isDeviceLocked || rec.status === 'diblokir') && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleUnlockDevice(rec)}
                              className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 flex items-center gap-1 cursor-pointer disabled:opacity-50"
                              title="Buka kunci Device ID / blokir siswa"
                            >
                              <Unlock className="w-3 h-3" />
                              <span>Buka Kunci</span>
                            </button>
                          )}

                          {canDeleteRecord && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleDeleteRecord(rec)}
                              className="p-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/50 text-rose-600 dark:text-rose-400 border border-rose-200/70 dark:border-rose-800/60 cursor-pointer disabled:opacity-50"
                              title="Hapus catatan login ini"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal Detail Perangkat */}
      {selectedDetail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
          <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-lg p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-indigo-950/70 border border-indigo-200 dark:border-indigo-800 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                  <Cpu className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    Detail ID Komputer / Laptop Peserta
                  </h3>
                  <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                    {selectedDetail.deviceCode} · Token {selectedDetail.token}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedDetail(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800">
                  <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                    Nama Peserta
                  </div>
                  <div className="font-bold text-slate-900 dark:text-white mt-0.5">
                    {selectedDetail.studentName}
                  </div>
                  <div className="font-mono text-[11px] text-slate-500 mt-0.5">
                    NISN: {selectedDetail.nisn} · {selectedDetail.kelas}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800">
                  <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                    Perangkat &amp; OS
                  </div>
                  <div className="font-bold text-slate-900 dark:text-white mt-0.5">
                    {selectedDetail.deviceType}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {selectedDetail.osName} · {selectedDetail.browserName}
                  </div>
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                    Hardware / Browser Device ID (32-Char Hex)
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopyDeviceId(selectedDetail.deviceId, selectedDetail.id)}
                    className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <Copy className="w-3 h-3" />
                    <span>Salin ID</span>
                  </button>
                </div>
                <div className="font-mono text-xs text-slate-900 dark:text-emerald-300 break-all bg-white dark:bg-slate-950 p-2 rounded-lg border border-slate-200 dark:border-slate-800">
                  {selectedDetail.deviceId}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800">
                  <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                    Alamat IP &amp; Layar
                  </div>
                  <div className="font-mono text-slate-800 dark:text-slate-200 mt-0.5">
                    {selectedDetail.ipAddress || '-'}
                  </div>
                  <div className="font-mono text-[11px] text-slate-500 mt-0.5">
                    Layar: {selectedDetail.screenResolution || '-'}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800">
                  <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                    Login Pertama &amp; Frekuensi
                  </div>
                  <div className="font-mono text-slate-800 dark:text-slate-200 mt-0.5">
                    {formatDateTime(selectedDetail.loginAt)}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Total login: {selectedDetail.loginCount}x · Pelanggaran: {selectedDetail.violationsCount}x
                  </div>
                </div>
              </div>

              {selectedDetail.userAgent && (
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800">
                  <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold mb-1">
                    User-Agent Browser
                  </div>
                  <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400 break-all">
                    {selectedDetail.userAgent}
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              {(selectedDetail.isDeviceLocked || selectedDetail.status === 'diblokir') && (
                <button
                  type="button"
                  onClick={() => handleUnlockDevice(selectedDetail)}
                  className="px-3.5 py-2 text-xs font-semibold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1.5 cursor-pointer"
                >
                  <Unlock className="w-3.5 h-3.5" />
                  <span>Buka Kunci ID Perangkat</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setSelectedDetail(null)}
                className="px-4 py-2 text-xs font-semibold rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Konfirmasi Clear All */}
      {confirmClearAll && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
          <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Bersihkan Riwayat Monitor Login &amp; ID Perangkat?
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Seluruh catatan histori login perangkat siswa akan dihapus dari daftar monitor. Sesi peserta yang sedang aktif ujian tetap dapat mengirim pembaruan otomatis berikutnya.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmClearAll(false)}
                className="px-4 py-2 text-xs font-semibold rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleClearAllLogs}
                className="px-4 py-2 text-xs font-semibold rounded-xl bg-rose-600 hover:bg-rose-700 text-white cursor-pointer"
              >
                Ya, Bersihkan Log
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
