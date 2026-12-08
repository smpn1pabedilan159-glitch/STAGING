import React, { useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  GraduationCap,
  Upload,
  Download,
  FileSpreadsheet,
  UserPlus,
  Search,
  Edit3,
  Trash2,
  Check,
  X,
  AlertTriangle,
  ChevronDown,
  RefreshCw,
  Copy,
  KeyRound,
  ShieldCheck,
  Lock,
} from 'lucide-react';
import { ExamParticipantRecord } from '../types';
import { parseResponseJsonSafe } from '../utils/safeFetchJson';

export type ParticipantPayload = Omit<ExamParticipantRecord, 'id' | 'createdAt'>;

interface ExamParticipantsViewProps {
  participants: ExamParticipantRecord[];
  teacherRole?: 'Guru Mapel' | 'Admin Sekolah' | 'Pengawas';
  isPrimaryAdmin?: boolean;
  onCreateParticipant: (
    payload: ParticipantPayload
  ) => Promise<{ success: boolean; message?: string; participant?: ExamParticipantRecord }>;
  onImportParticipants: (
    rows: ParticipantPayload[],
    replaceExisting: boolean
  ) => Promise<{ success: boolean; importedCount?: number; message?: string }>;
  onUpdateParticipant: (
    id: string,
    updates: Partial<ParticipantPayload> & { regenerateAccessCode?: boolean }
  ) => Promise<{ success: boolean; message?: string }>;
  onDeleteParticipant: (id: string) => Promise<{ success: boolean; message?: string }>;
  onClearAllParticipants: () => Promise<{ success: boolean; message?: string }>;
}

function normalizeHeader(h: string): string {
  return String(h || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function findColumnValue(row: Record<string, any>, candidates: string[]): string {
  const entries = Object.entries(row);
  for (const cand of candidates) {
    for (const [key, val] of entries) {
      if (normalizeHeader(key) === cand) {
        return String(val ?? '').trim();
      }
    }
  }
  for (const cand of candidates) {
    for (const [key, val] of entries) {
      if (normalizeHeader(key).includes(cand)) {
        return String(val ?? '').trim();
      }
    }
  }
  return '';
}

function generateRandom7DigitCode(): string {
  return String(Math.floor(1000000 + Math.random() * 9000000));
}

function splitRoomAndSession(p: ExamParticipantRecord): { ruang: string; sesi: string } {
  const rawRuang = String(p.ruang || '').trim();
  const rawSesi = String(p.sesi || '').trim();
  const rawCombined = String(p.roomNumber || '').trim();

  if (rawRuang || rawSesi) {
    if (rawRuang && !rawSesi && rawRuang.includes('/')) {
      const [left, ...rest] = rawRuang.split('/');
      return { ruang: left.trim(), sesi: rest.join('/').trim() };
    }
    return { ruang: rawRuang, sesi: rawSesi };
  }

  if (rawCombined.includes('/')) {
    const [left, ...rest] = rawCombined.split('/');
    return { ruang: left.trim(), sesi: rest.join('/').trim() };
  }

  return { ruang: rawCombined, sesi: '' };
}

export const ExamParticipantsView: React.FC<ExamParticipantsViewProps> = ({
  participants,
  teacherRole = 'Admin Sekolah',
  isPrimaryAdmin = false,
  onCreateParticipant,
  onImportParticipants,
  onUpdateParticipant,
  onDeleteParticipant,
  onClearAllParticipants,
}) => {
  const isReadOnly = teacherRole === 'Pengawas';

  // Open Exam Policy state (explicitly managed by Admin Utama only)
  const [openPolicyLoaded, setOpenPolicyLoaded] = useState(false);
  const [openExamModeEnabled, setOpenExamModeEnabled] = useState(false);
  const [requireOpenExamAccessCode, setRequireOpenExamAccessCode] = useState(true);
  const [hasOpenExamAccessCode, setHasOpenExamAccessCode] = useState(false);
  const [openExamCodeInput, setOpenExamCodeInput] = useState('');
  const [allowedOpenTokensInput, setAllowedOpenTokensInput] = useState('');
  const [isSavingOpenPolicy, setIsSavingOpenPolicy] = useState(false);
  const [openPolicyMsg, setOpenPolicyMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  React.useEffect(() => {
    let active = true;
    fetch('/api/admin/open-exam-policy', { credentials: 'include' })
      .then((res) => (res.ok ? parseResponseJsonSafe(res) : null))
      .then((data) => {
        if (active && data?.success && data.policy) {
          setOpenExamModeEnabled(Boolean(data.policy.openExamModeEnabled));
          setRequireOpenExamAccessCode(Boolean(data.policy.requireOpenExamAccessCode ?? true));
          setHasOpenExamAccessCode(Boolean(data.policy.hasOpenExamAccessCode));
          setAllowedOpenTokensInput(
            Array.isArray(data.policy.allowedRoomTokens)
              ? data.policy.allowedRoomTokens.join(', ')
              : ''
          );
          setOpenPolicyLoaded(true);
        }
      })
      .catch(() => {
        // Ignore transient network error
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSaveOpenExamPolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isPrimaryAdmin) return;
    setOpenPolicyMsg(null);
    const cleanCode = openExamCodeInput.replace(/\D/g, '').trim();
    if (cleanCode && !/^\d{7}$/.test(cleanCode)) {
      setOpenPolicyMsg({
        type: 'err',
        text: 'Kode Akses Mode Ujian Terbuka harus tepat 7 digit angka.',
      });
      return;
    }
    const parsedAllowedTokens = allowedOpenTokensInput
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    if (openExamModeEnabled && !hasOpenExamAccessCode && !cleanCode) {
      setOpenPolicyMsg({
        type: 'err',
        text: 'Tetapkan Kode Akses khusus 7 digit terlebih dahulu untuk mengaktifkan Mode Ujian Terbuka.',
      });
      return;
    }
    if (openExamModeEnabled && parsedAllowedTokens.length === 0) {
      setOpenPolicyMsg({
        type: 'err',
        text: 'Masukkan minimal satu Token Ujian yang diizinkan untuk mengaktifkan Mode Ujian Terbuka.',
      });
      return;
    }
    setIsSavingOpenPolicy(true);
    try {
      const res = await fetch('/api/admin/open-exam-policy', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          openExamModeEnabled,
          requireOpenExamAccessCode: true,
          ...(cleanCode ? { openExamAccessCode: cleanCode } : {}),
          allowedRoomTokens: parsedAllowedTokens,
        }),
      });
      const data = await parseResponseJsonSafe(res);
      if (!res.ok || !data?.success) {
        setOpenPolicyMsg({
          type: 'err',
          text: data?.message || 'Gagal menyimpan kebijakan Mode Ujian Terbuka.',
        });
        return;
      }
      setOpenExamModeEnabled(Boolean(data.policy.openExamModeEnabled));
      setRequireOpenExamAccessCode(Boolean(data.policy.requireOpenExamAccessCode));
      setHasOpenExamAccessCode(Boolean(data.policy.hasOpenExamAccessCode));
      setOpenExamCodeInput('');
      setOpenPolicyMsg({
        type: 'ok',
        text: data.policy.openExamModeEnabled
          ? 'Mode Ujian Terbuka aktif sesuai kebijakan Admin Utama.'
          : 'Mode Ujian Terbuka dinonaktifkan. Daftar peserta wajib digunakan.',
      });
    } catch {
      setOpenPolicyMsg({
        type: 'err',
        text: 'Tidak dapat menghubungi server untuk menyimpan kebijakan.',
      });
    } finally {
      setIsSavingOpenPolicy(false);
    }
  };
  // Table filters
  const [searchQuery, setSearchQuery] = useState('');
  const [classFilter, setClassFilter] = useState('all');
  const [roomFilter, setRoomFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'Aktif' | 'Nonaktif'>('all');

  // Manual Add Form state
  const [name, setName] = useState('');
  const [nisn, setNisn] = useState('');
  const [kelas, setKelas] = useState('');
  const [ruang, setRuang] = useState('');
  const [sesi, setSesi] = useState('');
  const [accessCode, setAccessCode] = useState('');
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<'Aktif' | 'Nonaktif'>('Aktif');
  const [isSavingManual, setIsSavingManual] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Dedicated Edit Modal state
  const [editingParticipant, setEditingParticipant] = useState<ExamParticipantRecord | null>(null);
  const [editName, setEditName] = useState('');
  const [editNisn, setEditNisn] = useState('');
  const [editKelas, setEditKelas] = useState('');
  const [editRuang, setEditRuang] = useState('');
  const [editSesi, setEditSesi] = useState('');
  const [editAccessCode, setEditAccessCode] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editStatus, setEditStatus] = useState<'Aktif' | 'Nonaktif'>('Aktif');
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const editNameInputRef = useRef<HTMLInputElement>(null);

  // Excel upload & preview state
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [selectedFileName, setSelectedFileName] = useState('');
  const [parsedPreview, setParsedPreview] = useState<ParticipantPayload[]>([]);
  const [parseSkippedCount, setParseSkippedCount] = useState(0);
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  // Delete confirmations, copy & toast
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [regeneratingId, setRegeneratingId] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3500);
  };

  const handleCopyAccessCode = (p: ExamParticipantRecord) => {
    if (!p.accessCode) return;
    navigator.clipboard?.writeText(p.accessCode).catch(() => {});
    setCopiedId(p.id);
    showToast(`Kode akses ${p.accessCode} untuk "${p.name}" disalin.`);
    setTimeout(() => setCopiedId((prev) => (prev === p.id ? null : prev)), 2000);
  };

  const handleRegenerateAccessCode = async (p: ExamParticipantRecord) => {
    setRegeneratingId(p.id);
    try {
      const res = await onUpdateParticipant(p.id, { regenerateAccessCode: true });
      if (res.success) {
        showToast(`Kode akses baru untuk "${p.name}" telah diacak ulang.`);
      } else {
        showToast(res.message || 'Gagal mengacak ulang kode akses.');
      }
    } finally {
      setRegeneratingId(null);
    }
  };

  const resetManualForm = () => {
    setName('');
    setNisn('');
    setKelas('');
    setRuang('');
    setSesi('');
    setAccessCode('');
    setEmail('');
    setStatus('Aktif');
    setFormError(null);
  };

  const closeEditModal = () => {
    setEditingParticipant(null);
    setEditError(null);
    setIsSavingEdit(false);
  };

  const handleStartEdit = (p: ExamParticipantRecord) => {
    const parsedRoom = splitRoomAndSession(p);
    setEditingParticipant(p);
    setEditName(p.name || '');
    setEditNisn(p.nisn === '-' ? '' : p.nisn || '');
    setEditKelas(p.kelas === '-' ? '' : p.kelas || '');
    setEditRuang(parsedRoom.ruang);
    setEditSesi(parsedRoom.sesi);
    setEditAccessCode(p.accessCode || '');
    setEditEmail(p.email && p.email !== '-' ? p.email : '');
    setEditStatus(p.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif');
    setEditError(null);
    setTimeout(() => {
      editNameInputRef.current?.focus();
    }, 50);
  };

  const duplicateAddNisnOwner = useMemo(() => {
    const clean = nisn.trim().toLowerCase();
    if (!clean || clean === '-') return null;
    return participants.find((p) => p.nisn.trim().toLowerCase() === clean) || null;
  }, [nisn, participants]);

  const duplicateEditNisnOwner = useMemo(() => {
    if (!editingParticipant) return null;
    const clean = editNisn.trim().toLowerCase();
    if (!clean || clean === '-') return null;
    return (
      participants.find(
        (p) => p.id !== editingParticipant.id && p.nisn.trim().toLowerCase() === clean
      ) || null
    );
  }, [editNisn, editingParticipant, participants]);

  const handleSubmitManual = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const cleanName = name.trim();
    const cleanNisn = nisn.trim();
    const cleanKelas = kelas.trim();
    const cleanRuang = ruang.trim();
    const cleanSesi = sesi.trim();
    const cleanRoomNumber = [cleanRuang, cleanSesi].filter(Boolean).join(' / ');
    const cleanEmail = email.trim();
    const cleanAccess = accessCode.replace(/\D/g, '');

    if (!cleanName) {
      setFormError('Nama lengkap peserta wajib diisi.');
      return;
    }
    if (!cleanNisn) {
      setFormError('NISN / Nomor Peserta wajib diisi.');
      return;
    }
    if (duplicateAddNisnOwner) {
      setFormError(
        `NISN "${cleanNisn}" sudah terdaftar atas nama ${duplicateAddNisnOwner.name} (${duplicateAddNisnOwner.kelas}).`
      );
      return;
    }
    if (!cleanKelas) {
      setFormError('Kelas / Rombel wajib diisi.');
      return;
    }
    if (accessCode.trim() && cleanAccess.length !== 7) {
      setFormError('Kode akses harus terdiri dari tepat 7 angka (atau kosongkan agar diacak otomatis).');
      return;
    }
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setFormError('Format email siswa tidak valid. Kosongkan jika tidak menggunakan email.');
      return;
    }

    setIsSavingManual(true);
    try {
      const res = await onCreateParticipant({
        name: cleanName,
        nisn: cleanNisn,
        kelas: cleanKelas,
        ruang: cleanRuang,
        sesi: cleanSesi,
        roomNumber: cleanRoomNumber,
        email: cleanEmail,
        status,
        ...(cleanAccess.length === 7 ? { accessCode: cleanAccess } : {}),
        source: 'manual',
      });
      if (!res.success) {
        setFormError(res.message || 'Gagal menambahkan peserta ujian.');
      } else {
        const finalCode = res.participant?.accessCode;
        showToast(
          finalCode
            ? `Peserta "${cleanName}" ditambahkan (Kode Akses: ${finalCode}).`
            : `Peserta "${cleanName}" berhasil ditambahkan.`
        );
        resetManualForm();
      }
    } finally {
      setIsSavingManual(false);
    }
  };

  const handleSubmitEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingParticipant) return;
    setEditError(null);

    const cleanName = editName.trim();
    const cleanNisn = editNisn.trim();
    const cleanKelas = editKelas.trim();
    const cleanRuang = editRuang.trim();
    const cleanSesi = editSesi.trim();
    const cleanRoomNumber = [cleanRuang, cleanSesi].filter(Boolean).join(' / ');
    const cleanEmail = editEmail.trim();
    const cleanAccess = editAccessCode.replace(/\D/g, '');

    if (!cleanName) {
      setEditError('Nama lengkap peserta wajib diisi.');
      return;
    }
    if (!cleanNisn) {
      setEditError('NISN / Nomor Peserta wajib diisi.');
      return;
    }
    if (duplicateEditNisnOwner) {
      setEditError(
        `NISN "${cleanNisn}" sudah dipakai oleh peserta ${duplicateEditNisnOwner.name} (${duplicateEditNisnOwner.kelas}).`
      );
      return;
    }
    if (!cleanKelas) {
      setEditError('Kelas / Rombel wajib diisi.');
      return;
    }
    if (editAccessCode.trim() && cleanAccess.length !== 7) {
      setEditError('Kode akses harus terdiri dari tepat 7 angka.');
      return;
    }
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setEditError('Format email siswa tidak valid. Kosongkan jika tidak menggunakan email.');
      return;
    }

    setIsSavingEdit(true);
    try {
      const res = await onUpdateParticipant(editingParticipant.id, {
        name: cleanName,
        nisn: cleanNisn,
        kelas: cleanKelas,
        ruang: cleanRuang,
        sesi: cleanSesi,
        roomNumber: cleanRoomNumber,
        email: cleanEmail,
        status: editStatus,
        ...(cleanAccess.length === 7 ? { accessCode: cleanAccess } : {}),
      });
      if (!res.success) {
        setEditError(res.message || 'Gagal memperbarui data peserta.');
      } else {
        showToast(`Data peserta "${cleanName}" berhasil diperbarui.`);
        closeEditModal();
      }
    } finally {
      setIsSavingEdit(false);
    }
  };

  const processExcelFile = async (file: File) => {
    setImportError(null);
    setParsedPreview([]);
    setParseSkippedCount(0);
    setSelectedFileName(file.name);

    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array' });
      const firstSheet = workbook.SheetNames[0];
      if (!firstSheet) {
        setImportError('File Excel tidak memiliki sheet data yang dapat dibaca.');
        return;
      }

      const sheet = workbook.Sheets[firstSheet];
      const rows = XLSX.utils.sheet_to_json<Record<string, any>>(sheet, { defval: '' });

      if (!rows || rows.length === 0) {
        setImportError('Lembar Excel kosong atau tidak memiliki baris data.');
        return;
      }

      const validRows: ParticipantPayload[] = [];
      let skipped = 0;

      for (const row of rows) {
        const parsedName = findColumnValue(row, [
          'namalengkap',
          'namasiswa',
          'namapeserta',
          'nama',
          'fullname',
          'studentname',
          'name',
        ]);
        const parsedNisn = findColumnValue(row, [
          'nisn',
          'nomorpeserta',
          'nopeserta',
          'noujian',
          'nis',
          'idpeserta',
          'noabsen',
          'absen',
          'id',
        ]);
        const parsedKelas = findColumnValue(row, ['kelas', 'rombel', 'class', 'tingkat']);
        const parsedRoom = findColumnValue(row, ['ruang', 'ruangan', 'sesi', 'room', 'roomnumber', 'lokasi']);
        const parsedEmail = findColumnValue(row, ['email', 'surel', 'mail']);
        const rawStatus = findColumnValue(row, ['status', 'aktif', 'keterangan']).toLowerCase();
        const rawAccessCode = findColumnValue(row, ['kodeakses', 'accesscode', 'akses']).replace(/\D/g, '');

        if (!parsedName) {
          skipped += 1;
          continue;
        }

        const resolvedStatus: 'Aktif' | 'Nonaktif' =
          rawStatus.includes('non') || rawStatus === 'tidak' || rawStatus === '0'
            ? 'Nonaktif'
            : 'Aktif';

        validRows.push({
          name: parsedName,
          nisn: parsedNisn || '-',
          kelas: parsedKelas || '-',
          roomNumber: parsedRoom,
          email: parsedEmail,
          status: resolvedStatus,
          ...( /^\d{7}$/.test(rawAccessCode) ? { accessCode: rawAccessCode } : {} ),
          source: 'excel',
        });
      }

      if (validRows.length === 0) {
        setImportError(
          'Tidak ditemukan kolom "Nama" yang terisi pada file Excel. Gunakan Template Excel agar struktur kolom sesuai.'
        );
        return;
      }

      setParsedPreview(validRows);
      setParseSkippedCount(skipped);
    } catch (err: any) {
      setImportError('Gagal membaca file Excel/CSV: ' + (err?.message || 'Format file tidak didukung'));
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      processExcelFile(file);
    }
  };

  const handleConfirmImport = async () => {
    if (parsedPreview.length === 0) return;
    setIsImporting(true);
    setImportError(null);
    try {
      const res = await onImportParticipants(parsedPreview, replaceExisting);
      if (!res.success) {
        setImportError(res.message || 'Gagal mengimpor data peserta.');
        return;
      }
      showToast(
        `${res.importedCount ?? parsedPreview.length} peserta ujian berhasil diimpor dari ${selectedFileName}.`
      );
      setParsedPreview([]);
      setSelectedFileName('');
      setParseSkippedCount(0);
      setReplaceExisting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    } finally {
      setIsImporting(false);
    }
  };

  const handleCancelImportPreview = () => {
    setParsedPreview([]);
    setSelectedFileName('');
    setParseSkippedCount(0);
    setImportError(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleDownloadTemplate = () => {
    const sampleRows = [
      {
        NISN: '0089283741',
        'Nama Lengkap': 'Ahmad Raihan Pratama',
        Kelas: 'IX-A',
        'Ruang / Sesi': 'Ruang 01 / Sesi 1',
        Email: 'raihan@siswa.smp.belajar.id',
        Status: 'Aktif',
      },
      {
        NISN: '0089283742',
        'Nama Lengkap': 'Siti Aisyah Putri',
        Kelas: 'IX-A',
        'Ruang / Sesi': 'Ruang 01 / Sesi 1',
        Email: 'aisyah@siswa.smp.belajar.id',
        Status: 'Aktif',
      },
      {
        NISN: '0089283743',
        'Nama Lengkap': 'Budi Santoso',
        Kelas: 'IX-B',
        'Ruang / Sesi': 'Ruang 02 / Sesi 1',
        Email: '',
        Status: 'Aktif',
      },
    ];
    const ws = XLSX.utils.json_to_sheet(sampleRows);
    ws['!cols'] = [{ wch: 15 }, { wch: 28 }, { wch: 12 }, { wch: 20 }, { wch: 30 }, { wch: 10 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Peserta Ujian');
    XLSX.writeFile(wb, 'Template_Peserta_Ujian_Soalpintar.xlsx');
    showToast('Template Excel (.xlsx) berhasil diunduh.');
  };

  const handleExportExcel = () => {
    if (filteredParticipants.length === 0) {
      showToast('Tidak ada data peserta untuk diekspor.');
      return;
    }
    const exportRows = filteredParticipants.map((p, idx) => {
      const parsedRoom = splitRoomAndSession(p);
      return {
        No: idx + 1,
        NISN: p.nisn,
        'Nama Lengkap': p.name,
        Kelas: p.kelas,
        'Ruang / Sesi': [parsedRoom.ruang, parsedRoom.sesi].filter(Boolean).join(' / ') || '-',
        Email: p.email || '-',
        Status: p.status,
        'Kode Akses': p.accessCode || '-',
      };
    });
    const ws = XLSX.utils.json_to_sheet(exportRows);
    ws['!cols'] = [
      { wch: 6 },
      { wch: 16 },
      { wch: 28 },
      { wch: 12 },
      { wch: 20 },
      { wch: 28 },
      { wch: 10 },
      { wch: 14 },
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Daftar Peserta');
    XLSX.writeFile(wb, `Daftar_Peserta_Ujian_${new Date().toISOString().slice(0, 10)}.xlsx`);
    showToast(`${filteredParticipants.length} data peserta diekspor ke Excel (.xlsx).`);
  };

  const availableClasses = useMemo(() => {
    const set = new Set<string>();
    for (const p of participants) {
      const k = String(p.kelas || '').trim();
      if (k && k !== '-') set.add(k);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'id'));
  }, [participants]);

  const availableRooms = useMemo(() => {
    const set = new Set<string>();
    for (const p of participants) {
      const { ruang: r } = splitRoomAndSession(p);
      if (r) set.add(r);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'id', { numeric: true }));
  }, [participants]);

  const availableSessions = useMemo(() => {
    const set = new Set<string>();
    for (const p of participants) {
      const { sesi: s } = splitRoomAndSession(p);
      if (s) set.add(s);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'id', { numeric: true }));
  }, [participants]);

  const availableRoomSessionFilters = useMemo(() => {
    const set = new Set<string>();
    for (const p of participants) {
      const { ruang: r, sesi: s } = splitRoomAndSession(p);
      const label = [r, s].filter(Boolean).join(' / ');
      if (label) set.add(label);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'id', { numeric: true }));
  }, [participants]);

  const filteredParticipants = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return participants.filter((p) => {
      const { ruang: r, sesi: s } = splitRoomAndSession(p);
      const roomLabel = [r, s].filter(Boolean).join(' / ');
      const matchSearch =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.nisn.toLowerCase().includes(q) ||
        p.kelas.toLowerCase().includes(q) ||
        roomLabel.toLowerCase().includes(q) ||
        (p.roomNumber || '').toLowerCase().includes(q) ||
        (p.email || '').toLowerCase().includes(q) ||
        (p.accessCode || '').toLowerCase().includes(q);
      const matchClass = classFilter === 'all' || p.kelas === classFilter;
      const matchRoom = roomFilter === 'all' || roomLabel === roomFilter;
      const matchStatus = statusFilter === 'all' || p.status === statusFilter;
      return matchSearch && matchClass && matchRoom && matchStatus;
    });
  }, [participants, searchQuery, classFilter, roomFilter, statusFilter]);

  const activeCount = participants.filter((p) => p.status === 'Aktif').length;
  const inactiveCount = participants.filter((p) => p.status === 'Nonaktif').length;

  const handleToggleStatus = async (p: ExamParticipantRecord) => {
    const nextStatus = p.status === 'Aktif' ? 'Nonaktif' : 'Aktif';
    const res = await onUpdateParticipant(p.id, { status: nextStatus });
    if (res.success) {
      showToast(`Status "${p.name}" diubah menjadi ${nextStatus}.`);
    } else {
      showToast(res.message || 'Gagal mengubah status peserta.');
    }
  };

  const handleConfirmDelete = async (p: ExamParticipantRecord) => {
    const res = await onDeleteParticipant(p.id);
    setConfirmDeleteId(null);
    if (res.success) {
      if (editingParticipant?.id === p.id) closeEditModal();
      showToast(`Peserta "${p.name}" dihapus.`);
    } else {
      showToast(res.message || 'Gagal menghapus peserta.');
    }
  };

  const handleConfirmClearAll = async () => {
    const res = await onClearAllParticipants();
    setConfirmClearAll(false);
    if (res.success) {
      closeEditModal();
      resetManualForm();
      showToast('Seluruh daftar peserta ujian telah dikosongkan.');
    } else {
      showToast(res.message || 'Gagal mengosongkan daftar peserta.');
    }
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {isReadOnly ? 'Daftar Peserta & Kode Akses Ujian' : 'Peserta Ujian'}
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {isReadOnly
              ? 'Daftar peserta ujian dan kode akses 7 angka untuk keperluan pengawasan ruang ujian.'
              : 'Kelola daftar induk peserta ujian secara manual atau impor massal langsung dari file Excel (.xlsx / .xls / .csv).'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {!isReadOnly && (
            <button
              type="button"
              onClick={handleDownloadTemplate}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-white dark:bg-[#0d1424] hover:bg-slate-50 dark:hover:bg-slate-800/80 border border-slate-200 dark:border-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-500" />
              <span>Unduh Template Excel</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleExportExcel}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 border border-emerald-200 dark:border-emerald-800/70 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Ekspor Excel (.xlsx)</span>
          </button>
        </div>
      </div>

      {/* 4 KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-[#0d1424] border border-slate-200 dark:border-slate-800/80 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Total Peserta</div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {participants.length}
          </div>
        </div>

        <div className="bg-white dark:bg-[#0d1424] border border-slate-200 dark:border-slate-800/80 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Status Aktif</div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
            {activeCount}
          </div>
        </div>

        <div className="bg-white dark:bg-[#0d1424] border border-slate-200 dark:border-slate-800/80 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Nonaktif</div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400">
            {inactiveCount}
          </div>
        </div>

        <div className="bg-white dark:bg-[#0d1424] border border-slate-200 dark:border-slate-800/80 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Jumlah Kelas / Rombel</div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-indigo-600 dark:text-indigo-400">
            {availableClasses.length}
          </div>
        </div>
      </div>

      {/* Kebijakan Akses Portal Peserta & Mode Ujian Terbuka */}
      <div className="bg-white dark:bg-[#0d1424] border border-slate-200 dark:border-slate-800/80 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className={`w-4 h-4 ${openExamModeEnabled ? 'text-amber-500' : 'text-emerald-500'}`} />
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Kebijakan Verifikasi Login Peserta (Mode Ujian Terbuka)
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Secara default daftar peserta wajib digunakan. Mode Ujian Terbuka hanya boleh diaktifkan secara eksplisit oleh Admin Utama.
              </p>
            </div>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-lg border w-fit ${
              openExamModeEnabled
                ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/70'
                : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
            }`}
          >
            <Lock className="w-3 h-3" />
            <span>
              {openPolicyLoaded
                ? openExamModeEnabled
                  ? 'Mode Ujian Terbuka: AKTIF'
                  : 'Mode Terkunci (Daftar Peserta Wajib)'
                : 'Memuat kebijakan...'}
            </span>
          </span>
        </div>

        {isPrimaryAdmin ? (
          <form onSubmit={handleSaveOpenExamPolicy} className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800/80">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <label className="flex items-start gap-2.5 p-3 rounded-lg bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={openExamModeEnabled}
                  onChange={(e) => {
                    setOpenExamModeEnabled(e.target.checked);
                    setOpenPolicyMsg(null);
                  }}
                  className="mt-0.5 rounded border-slate-400 dark:border-slate-600 text-amber-600"
                />
                <span className="text-xs text-slate-700 dark:text-slate-200 leading-relaxed">
                  <strong>Aktifkan Mode Ujian Terbuka</strong>
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                    Izinkan peserta masuk ketika NISN belum terdaftar di daftar peserta sesuai kebijakan khusus di samping.
                  </span>
                </span>
              </label>

              <div className="flex items-start gap-2.5 p-3 rounded-lg bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-800">
                <input
                  type="checkbox"
                  checked={true}
                  disabled
                  readOnly
                  className="mt-0.5 rounded border-slate-400 dark:border-slate-600 text-indigo-600 opacity-80"
                />
                <span className="text-xs text-slate-700 dark:text-slate-200 leading-relaxed">
                  <strong>Wajib Kode Akses Khusus Mode Terbuka (Selalu Aktif)</strong>
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                    Mode Ujian Terbuka mewajibkan Kode Akses khusus 7 digit dan daftar token yang diizinkan Admin Utama.
                  </span>
                </span>
              </div>
            </div>

            {openExamModeEnabled && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    Kode Akses Khusus Mode Terbuka (7 Digit, Wajib){' '}
                    {hasOpenExamAccessCode && (
                      <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                        · Sudah terkonfigurasi
                      </span>
                    )}
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={7}
                    value={openExamCodeInput}
                    onChange={(e) => setOpenExamCodeInput(e.target.value.replace(/\D/g, '').slice(0, 7))}
                    placeholder={hasOpenExamAccessCode ? 'Kosongkan untuk mempertahankan kode lama' : 'Masukkan 7 angka kode akses baru'}
                    className="w-full px-3 py-2 text-xs font-mono tracking-widest rounded-lg bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white focus:outline-hidden focus:ring-1 focus:ring-indigo-500"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    Daftar Token Ujian yang Diizinkan (Wajib, pisahkan koma)
                  </label>
                  <input
                    type="text"
                    value={allowedOpenTokensInput}
                    onChange={(e) => setAllowedOpenTokensInput(e.target.value.toUpperCase())}
                    placeholder="Contoh: TRYOUT1, LATIHAN9 (wajib diisi)"
                    className="w-full px-3 py-2 text-xs font-mono uppercase rounded-lg bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white focus:outline-hidden focus:ring-1 focus:ring-indigo-500"
                  />
                </div>
              </div>
            )}

            {openPolicyMsg && (
              <div
                className={`p-2.5 rounded-lg text-xs border ${
                  openPolicyMsg.type === 'ok'
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                    : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                }`}
              >
                {openPolicyMsg.text}
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={isSavingOpenPolicy}
                className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                {isSavingOpenPolicy ? 'Menyimpan Kebijakan...' : 'Simpan Kebijakan Akses'}
              </button>
            </div>
          </form>
        ) : (
          <div className="text-[11px] text-slate-500 dark:text-slate-400 pt-1">
            Pengaturan Mode Ujian Terbuka hanya dapat diaktifkan atau diubah oleh Admin Utama.
          </div>
        )}
      </div>

      {/* Row 1: Excel Upload + Manual Entry (Admin Sekolah & Guru Mapel only) */}
      {isReadOnly ? (
        <div className="p-3.5 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800/70 text-xs text-indigo-800 dark:text-indigo-300 flex items-center gap-2.5">
          <KeyRound className="w-4 h-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
          <span>
            Mode Pengawas Ujian: Anda dapat mencari peserta, melihat status keikutsertaan, menyalin kode akses 7 angka untuk dibagikan ke peserta, dan mengekspor Excel. Penambahan atau penghapusan master peserta dilakukan oleh Admin Sekolah / Guru Mapel.
          </span>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left: Upload File Excel */}
        <div className="lg:col-span-7 bg-white dark:bg-[#0d1424] border border-slate-200 dark:border-slate-800/80 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <Upload className="w-4 h-4 text-indigo-500" />
                <span>Upload File Excel Peserta Ujian</span>
              </div>
              <span className="text-[11px] text-slate-400 dark:text-slate-500 font-mono">
                .xlsx · .xls · .csv
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Impor ratusan data siswa sekaligus dari spreadsheet. Kolom yang dikenali otomatis:{' '}
              <strong className="font-semibold text-slate-700 dark:text-slate-200">NISN</strong>,{' '}
              <strong className="font-semibold text-slate-700 dark:text-slate-200">Nama Lengkap</strong>,{' '}
              <strong className="font-semibold text-slate-700 dark:text-slate-200">Kelas</strong>,{' '}
              <strong className="font-semibold text-slate-700 dark:text-slate-200">Ruang / Sesi</strong>,{' '}
              <strong className="font-semibold text-slate-700 dark:text-slate-200">Email</strong>, dan{' '}
              <strong className="font-semibold text-slate-700 dark:text-slate-200">Status</strong>.
            </p>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            onChange={handleFileChange}
            className="hidden"
          />

          <div
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const file = e.dataTransfer.files?.[0];
              if (file) processExcelFile(file);
            }}
            className={`border border-dashed rounded-xl p-5 text-center transition-colors cursor-pointer ${
              isDragging
                ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/30'
                : 'border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-[#090f1d] hover:border-indigo-400 dark:hover:border-indigo-600'
            }`}
          >
            <FileSpreadsheet className="w-8 h-8 text-indigo-500 mx-auto mb-2" />
            <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
              {selectedFileName
                ? `File dipilih: ${selectedFileName}`
                : 'Klik untuk memilih file Excel atau tarik & lepas ke sini'}
            </div>
            <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              Mendukung format Microsoft Excel (.xlsx, .xls) maupun CSV
            </div>
          </div>

          {importError && (
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{importError}</span>
            </div>
          )}

          {parsedPreview.length > 0 && (
            <div className="space-y-3 pt-1 border-t border-slate-200 dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="text-slate-700 dark:text-slate-200">
                  Siap diimpor:{' '}
                  <strong className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                    {parsedPreview.length} peserta
                  </strong>
                  {parseSkippedCount > 0 && (
                    <span className="text-slate-400 ml-2">
                      · {parseSkippedCount} baris kosong dilewati
                    </span>
                  )}
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={replaceExisting}
                    onChange={(e) => setReplaceExisting(e.target.checked)}
                    className="w-3.5 h-3.5 rounded border-slate-300 dark:border-slate-700 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>Ganti seluruh data peserta lama</span>
                </label>
              </div>

              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg">
                <table className="w-full text-left text-[11px]">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-slate-500 dark:text-slate-400 font-semibold">
                      <th className="py-2 px-3">NISN</th>
                      <th className="py-2 px-3">Nama Lengkap</th>
                      <th className="py-2 px-3">Kelas</th>
                      <th className="py-2 px-3">Ruang / Sesi</th>
                      <th className="py-2 px-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                    {parsedPreview.slice(0, 5).map((row, i) => (
                      <tr key={`${row.nisn}-${i}`}>
                        <td className="py-2 px-3 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {row.nisn}
                        </td>
                        <td className="py-2 px-3 font-medium text-slate-900 dark:text-slate-100">
                          {row.name}
                        </td>
                        <td className="py-2 px-3 text-slate-700 dark:text-slate-300">{row.kelas}</td>
                        <td className="py-2 px-3 text-slate-500 dark:text-slate-400">
                          {row.roomNumber || '-'}
                        </td>
                        <td className="py-2 px-3 text-slate-700 dark:text-slate-300">{row.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {parsedPreview.length > 5 && (
                  <div className="px-3 py-1.5 text-[11px] text-slate-400 bg-slate-50/50 dark:bg-slate-900/40 border-t border-slate-200 dark:border-slate-800">
                    ...dan {parsedPreview.length - 5} baris lainnya.
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={handleCancelImportPreview}
                  className="px-3.5 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={handleConfirmImport}
                  disabled={isImporting}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {isImporting ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span>Mengimpor...</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>Simpan {parsedPreview.length} Peserta</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Right: Manual Add Form */}
        <form
          onSubmit={handleSubmitManual}
          noValidate
          className="lg:col-span-5 bg-white dark:bg-[#0d1424] border border-slate-200 dark:border-slate-800/80 rounded-xl p-5 flex flex-col justify-between gap-3.5"
        >
          <div className="space-y-3">
            <div className="flex items-center justify-between pb-2.5 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <UserPlus className="w-4 h-4 text-emerald-500" />
                <span>Tambah Peserta Manual</span>
              </div>
              {(name || nisn || kelas || ruang || sesi || accessCode || email) && (
                <button
                  type="button"
                  onClick={resetManualForm}
                  className="text-xs text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 flex items-center gap-1 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Bersihkan</span>
                </button>
              )}
            </div>

            {formError && (
              <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{formError}</span>
              </div>
            )}

            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Nama Lengkap Siswa <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Contoh: Ahmad Raihan Pratama"
                className="w-full text-xs bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  NISN / No. Peserta <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={nisn}
                  onChange={(e) => setNisn(e.target.value)}
                  placeholder="0089283741"
                  className={`w-full font-mono text-xs bg-slate-50 dark:bg-[#090f1d] border rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:outline-none ${
                    duplicateAddNisnOwner
                      ? 'border-rose-500 focus:border-rose-500'
                      : 'border-slate-200 dark:border-slate-700/80 focus:border-indigo-500'
                  }`}
                />
                {duplicateAddNisnOwner && (
                  <p className="text-[11px] text-rose-500">
                    Terdaftar: {duplicateAddNisnOwner.name}
                  </p>
                )}
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Kelas / Rombel <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  list="participants-kelas-options"
                  value={kelas}
                  onChange={(e) => setKelas(e.target.value)}
                  placeholder="IX-A"
                  className="w-full text-xs bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Ruang
                </label>
                <input
                  type="text"
                  list="participants-ruang-options"
                  value={ruang}
                  onChange={(e) => setRuang(e.target.value)}
                  placeholder="Ruang 01"
                  className="w-full text-xs bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Sesi
                </label>
                <input
                  type="text"
                  list="participants-sesi-options"
                  value={sesi}
                  onChange={(e) => setSesi(e.target.value)}
                  placeholder="Sesi 1"
                  className="w-full text-xs bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Kode Akses (7 Angka)
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={7}
                    value={accessCode}
                    onChange={(e) => setAccessCode(e.target.value.replace(/\D/g, '').slice(0, 7))}
                    placeholder="Otomatis 7 angka"
                    className="w-full font-mono text-xs bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg px-2.5 py-2 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={() => setAccessCode(generateRandom7DigitCode())}
                    title="Acak 7 angka kode akses"
                    className="px-2.5 py-2 text-[11px] font-medium text-indigo-600 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 border border-indigo-200 dark:border-indigo-800/80 rounded-lg shrink-0 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Status Peserta
                </label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as 'Aktif' | 'Nonaktif')}
                  className="w-full text-xs bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500 cursor-pointer"
                >
                  <option value="Aktif">Aktif</option>
                  <option value="Nonaktif">Nonaktif</option>
                </select>
              </div>
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Email Siswa (Opsional)
              </label>
              <input
                type="text"
                inputMode="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="nama@siswa.smp.belajar.id"
                className="w-full text-xs bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
              />
            </div>

            <datalist id="participants-kelas-options">
              {availableClasses.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
            <datalist id="participants-ruang-options">
              {availableRooms.map((r) => (
                <option key={r} value={r} />
              ))}
            </datalist>
            <datalist id="participants-sesi-options">
              {availableSessions.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </div>

          <button
            type="submit"
            disabled={isSavingManual}
            className="w-full py-2.5 px-4 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white rounded-lg text-xs font-semibold transition-colors flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
          >
            {isSavingManual ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <Check className="w-4 h-4" />
            )}
            <span>{isSavingManual ? 'Menyimpan...' : 'Simpan Peserta Ujian'}</span>
          </button>
        </form>
      </div>
      )}

      {/* Row 2: Participant Table */}
      <div className="bg-white dark:bg-[#0d1424] border border-slate-200 dark:border-slate-800/80 rounded-xl overflow-hidden">
        {/* Toolbar */}
        <div className="p-5 flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-slate-100 dark:border-slate-800/80">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <label className="block text-[11px] text-slate-500 dark:text-slate-400">
                Cari peserta
              </label>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Nama, NISN, kelas, ruang, kode akses..."
                  className="w-60 text-xs pl-8 pr-3 py-2 bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] text-slate-500 dark:text-slate-400">
                Kelas
              </label>
              <div className="relative">
                <select
                  value={classFilter}
                  onChange={(e) => setClassFilter(e.target.value)}
                  className="appearance-none text-xs pl-3 pr-8 py-2 bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500 cursor-pointer"
                >
                  <option value="all">Semua kelas</option>
                  {availableClasses.map((cls) => (
                    <option key={cls} value={cls}>
                      {cls}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-2.5 pointer-events-none" />
              </div>
            </div>

            {availableRoomSessionFilters.length > 0 && (
              <div className="space-y-1">
                <label className="block text-[11px] text-slate-500 dark:text-slate-400">
                  Ruang / Sesi
                </label>
                <div className="relative">
                  <select
                    value={roomFilter}
                    onChange={(e) => setRoomFilter(e.target.value)}
                    className="appearance-none text-xs pl-3 pr-8 py-2 bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500 cursor-pointer"
                  >
                    <option value="all">Semua ruang</option>
                    {availableRoomSessionFilters.map((rm) => (
                      <option key={rm} value={rm}>
                        {rm}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-2.5 pointer-events-none" />
                </div>
              </div>
            )}

            <div className="space-y-1">
              <label className="block text-[11px] text-slate-500 dark:text-slate-400">
                Status
              </label>
              <div className="relative">
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as 'all' | 'Aktif' | 'Nonaktif')}
                  className="appearance-none text-xs pl-3 pr-8 py-2 bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500 cursor-pointer"
                >
                  <option value="all">Semua status</option>
                  <option value="Aktif">Aktif</option>
                  <option value="Nonaktif">Nonaktif</option>
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-2.5 pointer-events-none" />
              </div>
            </div>
          </div>

          {!isReadOnly && participants.length > 0 && (
            <div className="flex items-center gap-2 shrink-0">
              {confirmClearAll ? (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-rose-500 font-medium">Hapus semua peserta?</span>
                  <button
                    type="button"
                    onClick={handleConfirmClearAll}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-500 rounded-lg whitespace-nowrap cursor-pointer"
                  >
                    Ya, Kosongkan
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(false)}
                    className="px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 rounded-lg whitespace-nowrap cursor-pointer"
                  >
                    Batal
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/50 border border-rose-200 dark:border-rose-800/60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Kosongkan Daftar</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Table Body */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <th className="py-3 px-5 w-12">No</th>
                <th className="py-3 px-4">NISN / ID</th>
                <th className="py-3 px-4">Nama Lengkap</th>
                <th className="py-3 px-4">Kelas</th>
                <th className="py-3 px-4">Ruang / Sesi</th>
                <th className="py-3 px-4">Akses</th>
                <th className="py-3 px-4">Status</th>
                {!isReadOnly && <th className="py-3 px-5 text-right">Aksi</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
              {filteredParticipants.length === 0 ? (
                <tr>
                  <td colSpan={isReadOnly ? 7 : 8} className="py-12 px-5 text-center space-y-3">
                    <GraduationCap className="w-9 h-9 text-indigo-400 mx-auto" />
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {participants.length === 0
                        ? 'Belum ada data peserta ujian terdaftar'
                        : 'Tidak ada peserta yang cocok dengan filter pencarian'}
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                      {participants.length === 0
                        ? isReadOnly
                          ? 'Belum ada daftar peserta ujian yang ditambahkan oleh Admin Sekolah atau Guru Mapel.'
                          : 'Unggah file Excel (.xlsx / .xls / .csv) atau tambahkan peserta secara manual di atas.'
                        : 'Ubah kata kunci pencarian atau pilih filter kelas dan status lain.'}
                    </p>
                    {!isReadOnly && participants.length === 0 && (
                      <div className="flex items-center justify-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={handleDownloadTemplate}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg cursor-pointer"
                        >
                          <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-500" />
                          <span>Unduh Template Excel</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg cursor-pointer"
                        >
                          <Upload className="w-3.5 h-3.5" />
                          <span>Upload File Excel</span>
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ) : (
                filteredParticipants.map((p, idx) => {
                  const parsedRoom = splitRoomAndSession(p);
                  const isBeingEdited = editingParticipant?.id === p.id;
                  return (
                  <tr
                    key={p.id}
                    className={`transition-colors ${
                      isBeingEdited
                        ? 'bg-indigo-50/70 dark:bg-indigo-950/30'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-900/50'
                    }`}
                  >
                    <td className="py-3 px-5 font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {idx + 1}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums font-medium text-slate-800 dark:text-slate-200">
                      {p.nisn}
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">{p.name}</div>
                      {p.email && (
                        <div className="text-[11px] font-mono text-slate-400 dark:text-slate-500">
                          {p.email}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-slate-700 dark:text-slate-200">{p.kelas}</td>
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                      {parsedRoom.ruang || parsedRoom.sesi ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {parsedRoom.ruang && (
                            <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium">
                              {parsedRoom.ruang}
                            </span>
                          )}
                          {parsedRoom.sesi && (
                            <span className="px-2 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-medium">
                              {parsedRoom.sesi}
                            </span>
                          )}
                        </div>
                      ) : (
                        '-'
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <div className="inline-flex items-center gap-1.5">
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200/80 dark:border-indigo-800/70 font-mono tabular-nums text-xs font-bold tracking-wider text-indigo-700 dark:text-indigo-300">
                          <KeyRound className="w-3 h-3 text-indigo-500 dark:text-indigo-400 shrink-0" />
                          <span>{p.accessCode || '-------'}</span>
                        </span>
                        {p.accessCode && (
                          <button
                            type="button"
                            onClick={() => handleCopyAccessCode(p)}
                            title="Salin kode akses 7 angka"
                            className="p-1 text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            {copiedId === p.id ? (
                              <Check className="w-3.5 h-3.5 text-emerald-500" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        )}
                        {!isReadOnly && (
                          <button
                            type="button"
                            onClick={() => handleRegenerateAccessCode(p)}
                            disabled={regeneratingId === p.id}
                            title="Acak ulang kode akses 7 angka"
                            className="p-1 text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 rounded hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                          >
                            <RefreshCw
                              className={`w-3.5 h-3.5 ${regeneratingId === p.id ? 'animate-spin' : ''}`}
                            />
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`font-medium ${
                          p.status === 'Aktif'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {p.status}
                      </span>
                    </td>
                    {!isReadOnly && (
                      <td className="py-3 px-5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleToggleStatus(p)}
                            className="px-2.5 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md whitespace-nowrap cursor-pointer"
                          >
                            {p.status === 'Aktif' ? 'Nonaktifkan' : 'Aktifkan'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleStartEdit(p)}
                            title="Edit peserta"
                            className="p-1.5 text-slate-400 hover:text-indigo-500 dark:hover:text-indigo-400 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          {confirmDeleteId === p.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleConfirmDelete(p)}
                                className="px-2 py-1 text-[11px] font-semibold text-white bg-rose-600 hover:bg-rose-500 rounded-md cursor-pointer"
                              >
                                Hapus
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="px-2 py-1 text-[11px] text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 rounded-md cursor-pointer"
                              >
                                Batal
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(p.id)}
                              title="Hapus peserta"
                              className="p-1.5 text-slate-400 hover:text-rose-500 dark:hover:text-rose-400 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Dedicated Edit Participant Modal */}
      {editingParticipant && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-xs animate-in fade-in duration-150"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeEditModal();
          }}
        >
          <div
            className="w-full max-w-lg bg-white dark:bg-[#0d1424] border border-slate-200 dark:border-slate-700/80 rounded-2xl shadow-2xl overflow-hidden"
            onKeyDown={(e) => {
              if (e.key === 'Escape') closeEditModal();
            }}
          >
            <div className="px-6 py-4 flex items-center justify-between border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-500 dark:text-indigo-400">
                  <Edit3 className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    Edit Data Peserta Ujian
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Memperbarui data: <strong className="text-slate-700 dark:text-slate-200">{editingParticipant.name}</strong>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeEditModal}
                aria-label="Tutup modal edit"
                className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-lg hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitEdit} noValidate className="p-6 space-y-4">
              {editError && (
                <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{editError}</span>
                </div>
              )}

              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Nama Lengkap Siswa <span className="text-rose-500">*</span>
                </label>
                <input
                  ref={editNameInputRef}
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  placeholder="Nama lengkap siswa"
                  className="w-full text-xs bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg px-3 py-2.5 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    NISN / No. Peserta <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={editNisn}
                    onChange={(e) => setEditNisn(e.target.value)}
                    placeholder="0089283741"
                    className={`w-full font-mono text-xs bg-slate-50 dark:bg-[#090f1d] border rounded-lg px-3 py-2.5 text-slate-900 dark:text-slate-100 focus:outline-none ${
                      duplicateEditNisnOwner
                        ? 'border-rose-500 focus:border-rose-500'
                        : 'border-slate-200 dark:border-slate-700/80 focus:border-indigo-500'
                    }`}
                  />
                  {duplicateEditNisnOwner && (
                    <p className="text-[11px] text-rose-500">
                      Dipakai oleh: {duplicateEditNisnOwner.name}
                    </p>
                  )}
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Kelas / Rombel <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    list="participants-kelas-options"
                    value={editKelas}
                    onChange={(e) => setEditKelas(e.target.value)}
                    placeholder="IX-A"
                    className="w-full text-xs bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg px-3 py-2.5 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Ruang
                  </label>
                  <input
                    type="text"
                    list="participants-ruang-options"
                    value={editRuang}
                    onChange={(e) => setEditRuang(e.target.value)}
                    placeholder="Ruang 01"
                    className="w-full text-xs bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg px-3 py-2.5 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Sesi
                  </label>
                  <input
                    type="text"
                    list="participants-sesi-options"
                    value={editSesi}
                    onChange={(e) => setEditSesi(e.target.value)}
                    placeholder="Sesi 1"
                    className="w-full text-xs bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg px-3 py-2.5 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Kode Akses (7 Angka)
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={7}
                      value={editAccessCode}
                      onChange={(e) =>
                        setEditAccessCode(e.target.value.replace(/\D/g, '').slice(0, 7))
                      }
                      placeholder="7 angka"
                      className="w-full font-mono font-bold tracking-wider text-xs bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg px-3 py-2.5 text-indigo-600 dark:text-indigo-300 focus:outline-none focus:border-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={() => setEditAccessCode(generateRandom7DigitCode())}
                      title="Acak kode akses 7 angka baru"
                      className="px-3 py-2.5 text-xs font-medium text-indigo-600 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 border border-indigo-200 dark:border-indigo-800/80 rounded-lg shrink-0 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Acak</span>
                    </button>
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Status Peserta
                  </label>
                  <select
                    value={editStatus}
                    onChange={(e) => setEditStatus(e.target.value as 'Aktif' | 'Nonaktif')}
                    className="w-full text-xs bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg px-3 py-2.5 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500 cursor-pointer"
                  >
                    <option value="Aktif">Aktif</option>
                    <option value="Nonaktif">Nonaktif</option>
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Email Siswa (Opsional)
                </label>
                <input
                  type="text"
                  inputMode="email"
                  value={editEmail}
                  onChange={(e) => setEditEmail(e.target.value)}
                  placeholder="nama@siswa.smp.belajar.id"
                  className="w-full text-xs bg-slate-50 dark:bg-[#090f1d] border border-slate-200 dark:border-slate-700/80 rounded-lg px-3 py-2.5 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={closeEditModal}
                  className="px-4 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isSavingEdit}
                  className="inline-flex items-center gap-2 px-5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                >
                  {isSavingEdit ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Check className="w-3.5 h-3.5" />
                  )}
                  <span>{isSavingEdit ? 'Menyimpan...' : 'Simpan Perubahan'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Toast Feedback */}
      {toastMsg && (
        <div className="fixed bottom-6 right-6 z-50 animate-in fade-in slide-in-from-bottom-3 duration-200">
          <div className="flex items-center gap-2.5 px-4 py-3 rounded-xl bg-slate-900 border border-slate-700 text-white shadow-2xl text-xs font-medium">
            <Check className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{toastMsg}</span>
          </div>
        </div>
      )}
    </div>
  );
};
