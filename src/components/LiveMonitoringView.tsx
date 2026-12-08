import React, { useState, useEffect, useMemo } from 'react';
import {
  Users,
  AlertTriangle,
  RefreshCw,
  CheckCircle2,
  QrCode,
  Copy,
  Search,
  PlayCircle,
  Check,
  Radio,
  ArrowLeft,
  X,
  Trash2,
  DoorOpen,
  LayoutGrid,
  List,
  Layers,
  Filter,
} from 'lucide-react';
import {
  StudentExamSession,
  ExamTokenConfig,
  QuestionPackage,
  ManagedTokenEntry,
  ExamParticipantRecord,
} from '../types';
import { generateQrCodeDataUrl } from '../utils/qr';
import { parseResponseJsonSafe } from '../utils/safeFetchJson';

const ALL_ROOMS_TOKEN = '__ALL_ROOMS__';
const UNASSIGNED_ROOM_LABEL = 'Belum Ada Ruang';

interface LiveRoomData {
  token: string;
  quizId?: string;
  title: string;
  subject: string;
  grade?: string;
  totalQuestions?: number;
  durationMinutes: number;
  remainingSeconds: number;
  maxViolations: number;
  waitingRoomEnabled?: boolean;
  isExamStarted?: boolean;
  isActive?: boolean;
  expiryDateTime?: string;
  googleFormUrl?: string;
  googleFormEditUrl?: string;
  driveFolderUrl?: string;
  createdAt?: number;
  participants: Record<string, StudentExamSession>;
  activeCount?: number;
  totalParticipantsCount?: number;
}

interface LiveMonitoringViewProps {
  config: ExamTokenConfig;
  onOpenProjector: () => void;
  onOpenStudentSimulation: (token: string) => void;
  packages?: QuestionPackage[];
  managedTokens?: ManagedTokenEntry[];
  registeredParticipants?: ExamParticipantRecord[];
  dismissedTokens?: string[];
  onDismissToken?: (token: string) => void;
  onClearDismissedTokens?: () => void;
  onNavigateToToken?: () => void;
}

function combineRoomAndSession(rawRoom?: string, rawSesi?: string): string {
  const room = String(rawRoom || '').trim();
  const sesi = String(rawSesi || '').trim();
  if (room && sesi) {
    if (room.toLowerCase().includes(sesi.toLowerCase())) {
      return room;
    }
    return `${room} / ${sesi}`;
  }
  return room || sesi || UNASSIGNED_ROOM_LABEL;
}

function sortRoomLabels(labels: string[]): string[] {
  return [...labels].sort((a, b) => {
    if (a === UNASSIGNED_ROOM_LABEL && b !== UNASSIGNED_ROOM_LABEL) return 1;
    if (b === UNASSIGNED_ROOM_LABEL && a !== UNASSIGNED_ROOM_LABEL) return -1;
    return a.localeCompare(b, 'id', { numeric: true, sensitivity: 'base' });
  });
}

export const LiveMonitoringView: React.FC<LiveMonitoringViewProps> = ({
  config,
  onOpenStudentSimulation,
  managedTokens = [],
  registeredParticipants = [],
  dismissedTokens = [],
  onDismissToken,
  onClearDismissedTokens,
  onNavigateToToken,
}) => {
  // Active rooms list state (synced from backend /api/rooms + managedTokens recovery)
  const [rooms, setRooms] = useState<LiveRoomData[]>([]);
  const [isLoadingRooms, setIsLoadingRooms] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);

  // Selected room for detailed real-time monitoring (null = overview, ALL_ROOMS_TOKEN = semua token)
  const [selectedRoomToken, setSelectedRoomToken] = useState<string | null>(null);
  const selectedRoomTokenRef = React.useRef<string | null>(null);
  const dismissedTokensRef = React.useRef<Set<string>>(
    new Set(dismissedTokens.map((t) => String(t || '').trim().toUpperCase()).filter(Boolean))
  );
  const hasAutoSyncedRef = React.useRef<boolean>(false);

  // Split / Select by Ruang & Sesi states
  const [overviewMode, setOverviewMode] = useState<'token' | 'ruang_sesi'>('token');
  const [selectedRuangSesi, setSelectedRuangSesi] = useState<string>('all');
  const [detailViewMode, setDetailViewMode] = useState<'single' | 'split_ruang'>('single');

  useEffect(() => {
    dismissedTokensRef.current = new Set(
      dismissedTokens.map((t) => String(t || '').trim().toUpperCase()).filter(Boolean)
    );
  }, [dismissedTokens]);

  useEffect(() => {
    selectedRoomTokenRef.current = selectedRoomToken;
  }, [selectedRoomToken]);

  // Dedicated QR Code Modal for specific room
  const [selectedQrRoom, setSelectedQrRoom] = useState<LiveRoomData | null>(null);
  const [qrModalDataUrl, setQrModalDataUrl] = useState<string>('');
  const [isCopiedQrLink, setIsCopiedQrLink] = useState(false);
  const [isCopiedToken, setIsCopiedToken] = useState(false);

  // Detail Room Monitoring State
  const [participants, setParticipants] = useState<StudentExamSession[]>([]);
  const [remainingSec, setRemainingSec] = useState<number>(config.remainingSeconds);
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Warning Modal State
  const [warningTargetStudent, setWarningTargetStudent] = useState<StudentExamSession | null>(null);
  const [warningTargetGroupStudents, setWarningTargetGroupStudents] = useState<StudentExamSession[] | null>(null);
  const [warningTargetGroupLabel, setWarningTargetGroupLabel] = useState<string>('');
  const [isBroadcastWarning, setIsBroadcastWarning] = useState<boolean>(false);
  const [warningText, setWarningText] = useState<string>(
    'Peringatan Pengawas: Harap tetap fokus pada layar ujian Anda!'
  );
  const [showWarningModal, setShowWarningModal] = useState<boolean>(false);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3000);
  };

  // Lookup map from registeredParticipants so Ruang / Sesi always resolves accurately
  const registeredLookup = useMemo(() => {
    const byNisn = new Map<string, ExamParticipantRecord>();
    const byName = new Map<string, ExamParticipantRecord>();
    for (const ep of registeredParticipants || []) {
      const n = String(ep.nisn || '').trim().toLowerCase();
      const nm = String(ep.name || '').trim().toLowerCase();
      if (n && n !== '-') byNisn.set(n, ep);
      if (nm) byName.set(nm, ep);
    }
    return { byNisn, byName };
  }, [registeredParticipants]);

  const resolveStudentRoomSession = (student: Partial<StudentExamSession>): string => {
    const cleanNisn = String(student?.nisn || '').trim().toLowerCase();
    const cleanName = String(student?.name || '').trim().toLowerCase();
    const matched =
      (cleanNisn && cleanNisn !== '-' ? registeredLookup.byNisn.get(cleanNisn) : undefined) ||
      (cleanName ? registeredLookup.byName.get(cleanName) : undefined);

    const rawRoom =
      student?.roomNumber ||
      student?.ruang ||
      matched?.roomNumber ||
      matched?.ruang ||
      '';
    const rawSesi = student?.sesi || matched?.sesi || '';
    return combineRoomAndSession(rawRoom, rawSesi);
  };

  const mapRawRooms = (rawRooms: any[]): LiveRoomData[] => {
    return rawRooms
      .filter((r) => r && typeof r === 'object' && String(r.token || '').trim() !== '')
      .map((r: any) => {
        const cleanToken = String(r.token).trim().toUpperCase();
        const parts = r.participants && typeof r.participants === 'object' ? Object.values(r.participants) : [];
        const active = parts.filter((p: any) => p?.status === 'mengerjakan').length;
        return {
          ...r,
          token: cleanToken,
          title: String(r.title || r.quizTitle || 'Ujian CBT'),
          subject: String(r.subject || 'Umum'),
          participants: r.participants && typeof r.participants === 'object' ? r.participants : {},
          activeCount: active,
          totalParticipantsCount: parts.length,
        };
      })
      .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
  };

  const syncManagedTokensToServer = async (forceAll = false): Promise<boolean> => {
    const tokensToSync = (Array.isArray(managedTokens) ? managedTokens : []).filter((t) => {
      const code = String(t?.token || '').trim().toUpperCase();
      if (!code) return false;
      if (!forceAll && dismissedTokensRef.current.has(code)) return false;
      return true;
    });

    if (forceAll) {
      dismissedTokensRef.current.clear();
      onClearDismissedTokens?.();
    }

    if (tokensToSync.length === 0) return false;

    try {
      const syncRes = await fetch('/api/rooms/sync', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tokens: tokensToSync }),
      });
      if (!syncRes.ok) return false;
      const syncData = await parseResponseJsonSafe(syncRes);
      if (syncData?.success && Array.isArray(syncData.rooms)) {
        const mapped = mapRawRooms(syncData.rooms).filter(
          (r) => !dismissedTokensRef.current.has(r.token)
        );
        setRooms(mapped);
        return mapped.length > 0;
      }
    } catch (err) {
      console.error('Error syncing managed tokens to Ujian Live:', err);
    }
    return false;
  };

  // Fetch all rooms for overview (and cross-token ALL_ROOMS_TOKEN view)
  const fetchAllRooms = async (manual = false) => {
    if (manual) setIsRefreshing(true);
    try {
      const res = await fetch('/api/rooms', { credentials: 'include' });
      if (!res.ok) return;
      const data = await parseResponseJsonSafe(res);
      if (data?.success && Array.isArray(data.rooms)) {
        const serverTokens = new Set(
          data.rooms
            .filter((r: any) => r && r.token)
            .map((r: any) => String(r.token).trim().toUpperCase())
        );

        const missingTokens = (Array.isArray(managedTokens) ? managedTokens : []).filter((t) => {
          const code = String(t?.token || '').trim().toUpperCase();
          return Boolean(code) && !serverTokens.has(code) && !dismissedTokensRef.current.has(code);
        });

        // Auto-recover rooms from persisted managedTokens if server lost in-memory state or missed sync
        if (!hasAutoSyncedRef.current && missingTokens.length > 0) {
          hasAutoSyncedRef.current = true;
          const syncedOk = await syncManagedTokensToServer(false);
          if (syncedOk) return;
        }

        const mapped = mapRawRooms(data.rooms);
        setRooms(mapped);

        const currentSelected = selectedRoomTokenRef.current;
        if (
          currentSelected &&
          currentSelected !== ALL_ROOMS_TOKEN &&
          !mapped.some((m) => m.token === currentSelected)
        ) {
          setSelectedRoomToken(null);
          setParticipants([]);
        }
      }
    } catch (err) {
      console.error('Error fetching rooms:', err);
    } finally {
      setIsLoadingRooms(false);
      if (manual) setIsRefreshing(false);
    }
  };

  // Delete a specific live room
  const handleDeleteRoom = async (token: string) => {
    const cleanToken = String(token || '').trim().toUpperCase();
    dismissedTokensRef.current.add(cleanToken);
    onDismissToken?.(cleanToken);
    try {
      await fetch(`/api/rooms/${encodeURIComponent(cleanToken)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      setRooms((prev) => prev.filter((r) => r.token !== cleanToken));
      if (selectedRoomToken === cleanToken) {
        setSelectedRoomToken(null);
        setParticipants([]);
      }
      if (selectedQrRoom?.token === cleanToken) {
        setSelectedQrRoom(null);
      }
      showToast(`Sesi ruang ujian "${cleanToken}" berhasil dihapus dari Ujian Live.`);
    } catch (err) {
      console.error('Error deleting room:', err);
    }
  };

  // Fetch specific room data when in detail monitoring mode
  const fetchActiveRoomDetail = async (token: string) => {
    const cleanToken = String(token || '').trim().toUpperCase();
    if (!cleanToken) return;
    if (cleanToken === ALL_ROOMS_TOKEN) {
      await fetchAllRooms(false);
      return;
    }
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(cleanToken)}?viewer=teacher`, {
        credentials: 'include',
      });
      if (!res.ok) {
        setParticipants([]);
        setSelectedRoomToken(null);
        return;
      }
      const data = await parseResponseJsonSafe(res);
      if (data?.success && data.room) {
        setParticipants(Object.values(data.room.participants || {}));
        setRemainingSec(Math.max(0, Number(data.room.remainingSeconds) || 0));
      } else {
        setParticipants([]);
        setSelectedRoomToken(null);
      }
    } catch (err) {
      console.error(err);
    }
  };

  useEffect(() => {
    fetchAllRooms();
    const interval = setInterval(() => fetchAllRooms(false), 4000);
    return () => clearInterval(interval);
  }, [managedTokens]);

  useEffect(() => {
    if (!selectedRoomToken) return;
    if (selectedRoomToken === ALL_ROOMS_TOKEN) {
      fetchAllRooms(false);
      const interval = setInterval(() => fetchAllRooms(false), 3000);
      return () => clearInterval(interval);
    }
    fetchActiveRoomDetail(selectedRoomToken);
    const interval = setInterval(() => fetchActiveRoomDetail(selectedRoomToken), 3000);
    return () => clearInterval(interval);
  }, [selectedRoomToken]);

  // All live participants across all rooms (for ALL_ROOMS_TOKEN & Ruang/Sesi overview grouping)
  const allLiveParticipants = useMemo(() => {
    const list: StudentExamSession[] = [];
    for (const r of rooms) {
      const parts = Object.values(r.participants || {}) as StudentExamSession[];
      for (const p of parts) {
        list.push({
          ...p,
          token: p.token || r.token,
        });
      }
    }
    return list;
  }, [rooms]);

  // Keep `participants` synchronized when in ALL_ROOMS_TOKEN mode
  const activeDetailParticipants = useMemo(() => {
    if (selectedRoomToken === ALL_ROOMS_TOKEN) {
      return allLiveParticipants;
    }
    return participants;
  }, [selectedRoomToken, allLiveParticipants, participants]);

  // Build list of all Ruang / Sesi options across registeredParticipants + live sessions
  const allRuangSesiOptions = useMemo(() => {
    const labelSet = new Set<string>();
    for (const ep of registeredParticipants || []) {
      const label = combineRoomAndSession(ep.roomNumber || ep.ruang, ep.sesi);
      if (label !== UNASSIGNED_ROOM_LABEL) {
        labelSet.add(label);
      }
    }
    for (const p of allLiveParticipants) {
      labelSet.add(resolveStudentRoomSession(p));
    }
    for (const p of activeDetailParticipants) {
      labelSet.add(resolveStudentRoomSession(p));
    }
    return sortRoomLabels(Array.from(labelSet));
  }, [registeredParticipants, allLiveParticipants, activeDetailParticipants, registeredLookup]);

  // Registered count per Ruang / Sesi
  const registeredCountByRuang = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ep of registeredParticipants || []) {
      if (ep.status === 'Nonaktif') continue;
      const label = combineRoomAndSession(ep.roomNumber || ep.ruang, ep.sesi);
      counts.set(label, (counts.get(label) || 0) + 1);
    }
    return counts;
  }, [registeredParticipants]);

  // Build Ruang / Sesi summary groups for Overview Mode ("Bagi per Ruang / Sesi")
  const ruangSesiGroups = useMemo(() => {
    const groupsMap = new Map<
      string,
      {
        label: string;
        registeredCount: number;
        students: StudentExamSession[];
        activeTokens: Set<string>;
        countActive: number;
        countWaiting: number;
        countBlocked: number;
        countDisconnected: number;
        countDone: number;
      }
    >();

    const ensureGroup = (label: string) => {
      if (!groupsMap.has(label)) {
        groupsMap.set(label, {
          label,
          registeredCount: registeredCountByRuang.get(label) || 0,
          students: [],
          activeTokens: new Set<string>(),
          countActive: 0,
          countWaiting: 0,
          countBlocked: 0,
          countDisconnected: 0,
          countDone: 0,
        });
      }
      return groupsMap.get(label)!;
    };

    for (const label of allRuangSesiOptions) {
      if (label !== UNASSIGNED_ROOM_LABEL) {
        ensureGroup(label);
      }
    }

    for (const p of allLiveParticipants) {
      const label = resolveStudentRoomSession(p);
      const grp = ensureGroup(label);
      grp.students.push(p);
      if (p.token) grp.activeTokens.add(String(p.token).toUpperCase());
      if (p.status === 'mengerjakan') grp.countActive += 1;
      else if (p.status === 'ruang_tunggu') grp.countWaiting += 1;
      else if (p.status === 'diblokir') grp.countBlocked += 1;
      else if (p.status === 'terputus') grp.countDisconnected += 1;
      else if (p.status === 'selesai') grp.countDone += 1;
    }

    const sortedLabels = sortRoomLabels(Array.from(groupsMap.keys()));
    return sortedLabels
      .map((lbl) => {
        const g = groupsMap.get(lbl)!;
        return {
          ...g,
          activeTokens: Array.from(g.activeTokens).sort(),
        };
      })
      .filter((g) => selectedRuangSesi === 'all' || g.label === selectedRuangSesi);
  }, [allRuangSesiOptions, allLiveParticipants, registeredCountByRuang, selectedRuangSesi, registeredLookup]);

  // Open Layar QR Modal
  const handleOpenQrModal = async (room: LiveRoomData) => {
    setSelectedQrRoom(room);
    const url = `${window.location.origin}/?mode=student&token=${room.token}`;
    const qrData = await generateQrCodeDataUrl(url);
    setQrModalDataUrl(qrData);
  };

  // Copy helpers
  const handleCopyQrUrl = () => {
    if (!selectedQrRoom) return;
    const url = `${window.location.origin}/?mode=student&token=${selectedQrRoom.token}`;
    navigator.clipboard.writeText(url);
    setIsCopiedQrLink(true);
    showToast('Tautan portal ujian siswa berhasil disalin!');
    setTimeout(() => setIsCopiedQrLink(false), 2000);
  };

  const handleCopyQrToken = () => {
    if (!selectedQrRoom) return;
    navigator.clipboard.writeText(selectedQrRoom.token);
    setIsCopiedToken(true);
    showToast(`Token "${selectedQrRoom.token}" berhasil disalin!`);
    setTimeout(() => setIsCopiedToken(false), 2000);
  };

  const handleSendWarning = async () => {
    if (!selectedRoomToken) return;
    try {
      if (warningTargetGroupStudents && warningTargetGroupStudents.length > 0) {
        // Group students by token so each room endpoint receives its matching studentIds
        const byToken = new Map<string, string[]>();
        for (const s of warningTargetGroupStudents) {
          const tok = String(s.token || (selectedRoomToken !== ALL_ROOMS_TOKEN ? selectedRoomToken : '')).toUpperCase();
          if (!tok) continue;
          if (!byToken.has(tok)) byToken.set(tok, []);
          byToken.get(tok)!.push(s.id);
        }
        await Promise.all(
          Array.from(byToken.entries()).map(([tok, ids]) =>
            fetch(`/api/rooms/${encodeURIComponent(tok)}/actions`, {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'send_warning',
                studentIds: ids,
                message: warningText,
              }),
            })
          )
        );
        setShowWarningModal(false);
        setWarningTargetGroupStudents(null);
        setWarningTargetGroupLabel('');
        showToast(`Peringatan berhasil dikirim ke ${warningTargetGroupStudents.length} siswa di ${warningTargetGroupLabel || 'ruang terpilih'}.`);
        return;
      }

      if (isBroadcastWarning) {
        if (selectedRoomToken === ALL_ROOMS_TOKEN) {
          const targetTokens = Array.from(
            new Set(
              participantsByRuang
                .map((s) => String(s.token || '').toUpperCase())
                .filter(Boolean)
            )
          );
          const tokensToSend = targetTokens.length > 0 ? targetTokens : rooms.map((r) => r.token);
          await Promise.all(
            tokensToSend.map((tok) =>
              fetch(`/api/rooms/${encodeURIComponent(tok)}/actions`, {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  action: 'send_warning',
                  studentIds:
                    selectedRuangSesi !== 'all'
                      ? participantsByRuang
                          .filter((s) => String(s.token || '').toUpperCase() === tok)
                          .map((s) => s.id)
                      : undefined,
                  message: warningText,
                }),
              })
            )
          );
        } else {
          await fetch(`/api/rooms/${encodeURIComponent(selectedRoomToken)}/actions`, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'send_warning',
              studentIds:
                selectedRuangSesi !== 'all'
                  ? participantsByRuang.map((s) => s.id)
                  : undefined,
              message: warningText,
            }),
          });
        }
        setShowWarningModal(false);
        showToast(
          selectedRuangSesi !== 'all'
            ? `Peringatan berhasil dikirim ke peserta ${selectedRuangSesi}!`
            : 'Peringatan umum pengawas berhasil dikirim!'
        );
        return;
      }

      const targetToken = String(
        warningTargetStudent?.token || (selectedRoomToken !== ALL_ROOMS_TOKEN ? selectedRoomToken : '')
      ).toUpperCase();
      if (!targetToken || !warningTargetStudent) return;

      await fetch(`/api/rooms/${encodeURIComponent(targetToken)}/actions`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send_warning',
          studentId: warningTargetStudent.id,
          message: warningText,
        }),
      });
      setShowWarningModal(false);
      showToast(`Peringatan untuk ${warningTargetStudent.name} berhasil dikirim!`);
    } catch (err) {
      console.error(err);
    }
  };

  const handleResetStudent = async (student: StudentExamSession) => {
    const targetToken = String(
      student.token || (selectedRoomToken && selectedRoomToken !== ALL_ROOMS_TOKEN ? selectedRoomToken : '')
    ).toUpperCase();
    if (!targetToken) return;
    try {
      await fetch(`/api/rooms/${encodeURIComponent(targetToken)}/actions`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'reset_device_lock',
          studentId: student.id,
          deviceId: student.deviceId,
          nisn: student.nisn,
        }),
      });
      if (selectedRoomToken) {
        fetchActiveRoomDetail(selectedRoomToken);
      }
      showToast(`Akses & kunci perangkat untuk ${student.name} berhasil dibuka ulang.`);
    } catch (err) {
      console.error(err);
    }
  };

  const handleStartExamAll = async () => {
    if (!selectedRoomToken) return;
    try {
      if (selectedRoomToken === ALL_ROOMS_TOKEN) {
        const targetTokens = Array.from(
          new Set(
            rooms
              .filter(
                (r) =>
                  !r.isExamStarted ||
                  Object.values(r.participants || {}).some((p) => p.status === 'ruang_tunggu')
              )
              .map((r) => r.token)
          )
        );
        await Promise.all(
          targetTokens.map((tok) =>
            fetch(`/api/rooms/${encodeURIComponent(tok)}/actions`, {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'start_exam' }),
            })
          )
        );
      } else {
        await fetch(`/api/rooms/${encodeURIComponent(selectedRoomToken)}/actions`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'start_exam' }),
        });
      }
      fetchActiveRoomDetail(selectedRoomToken);
      fetchAllRooms();
      showToast('Ujian serentak telah dimulai! Ruang tunggu dibuka.');
    } catch (err) {
      console.error(err);
    }
  };

  const copyExamLink = (tok: string) => {
    const url = `${window.location.origin}/?mode=student&token=${tok}`;
    navigator.clipboard.writeText(url);
    showToast('Tautan soal berhasil disalin ke clipboard!');
  };

  const formatSec = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  // Calculate total students currently taking exams across all rooms
  const totalActiveStudents = rooms.reduce((acc, r) => acc + (r.activeCount || 0), 0);

  // Filter detail participants by selected Ruang / Sesi first so KPI & status pills stay consistent
  const participantsByRuang = useMemo(() => {
    if (selectedRuangSesi === 'all') return activeDetailParticipants;
    return activeDetailParticipants.filter(
      (p) => resolveStudentRoomSession(p) === selectedRuangSesi
    );
  }, [activeDetailParticipants, selectedRuangSesi, registeredLookup]);

  const countActive = participantsByRuang.filter((p) => p.status === 'mengerjakan').length;
  const countWaiting = participantsByRuang.filter((p) => p.status === 'ruang_tunggu').length;
  const countBlocked = participantsByRuang.filter((p) => p.status === 'diblokir').length;
  const countDisconnected = participantsByRuang.filter((p) => p.status === 'terputus').length;
  const countDone = participantsByRuang.filter((p) => p.status === 'selesai').length;

  const detailRuangCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of activeDetailParticipants) {
      const label = resolveStudentRoomSession(p);
      counts.set(label, (counts.get(label) || 0) + 1);
    }
    return counts;
  }, [activeDetailParticipants, registeredLookup]);

  const detailRuangOptions = useMemo(() => {
    const merged = new Set<string>([
      ...allRuangSesiOptions,
      ...Array.from(detailRuangCounts.keys()),
    ]);
    return sortRoomLabels(Array.from(merged));
  }, [allRuangSesiOptions, detailRuangCounts]);

  const filtered = useMemo(() => {
    const q = searchQuery.toLowerCase();
    return participantsByRuang.filter((p) => {
      const ruangLabel = resolveStudentRoomSession(p).toLowerCase();
      const matchesQuery =
        String(p?.name || '').toLowerCase().includes(q) ||
        String(p?.nisn || '').toLowerCase().includes(q) ||
        String(p?.kelas || '').toLowerCase().includes(q) ||
        String(p?.token || '').toLowerCase().includes(q) ||
        ruangLabel.includes(q);
      const matchesFilter = filterStatus === 'all' || p?.status === filterStatus;
      return matchesQuery && matchesFilter;
    });
  }, [participantsByRuang, searchQuery, filterStatus, registeredLookup]);

  // Split filtered students into Ruang / Sesi cards when detailViewMode === 'split_ruang'
  const splitFilteredGroups = useMemo(() => {
    const map = new Map<string, StudentExamSession[]>();
    for (const s of filtered) {
      const label = resolveStudentRoomSession(s);
      if (!map.has(label)) map.set(label, []);
      map.get(label)!.push(s);
    }
    const labels = sortRoomLabels(Array.from(map.keys()));
    return labels.map((label) => ({
      label,
      students: map.get(label)!,
    }));
  }, [filtered, registeredLookup]);

  const activeRoomData =
    selectedRoomToken && selectedRoomToken !== ALL_ROOMS_TOKEN
      ? rooms.find((r) => r.token === selectedRoomToken)
      : undefined;

  const roomMetaMap = useMemo(() => {
    const m = new Map<string, LiveRoomData>();
    for (const r of rooms) {
      m.set(r.token, r);
    }
    return m;
  }, [rooms]);

  const anyRoomWaiting = useMemo(() => {
    if (selectedRoomToken === ALL_ROOMS_TOKEN) {
      return rooms.some((r) => !r.isExamStarted) || countWaiting > 0;
    }
    return Boolean(activeRoomData && (!activeRoomData.isExamStarted || countWaiting > 0));
  }, [selectedRoomToken, rooms, activeRoomData, countWaiting]);

  // Reusable participant rows renderer
  const renderParticipantRows = (list: StudentExamSession[], emptyText: string) => {
    if (list.length === 0) {
      return (
        <tr>
          <td colSpan={8} className="py-12 text-center text-slate-500 dark:text-slate-400 text-xs">
            {emptyText}
          </td>
        </tr>
      );
    }

    return list.map((student) => {
      const roomLabel = resolveStudentRoomSession(student);
      const studentToken = String(
        student.token || (selectedRoomToken !== ALL_ROOMS_TOKEN ? selectedRoomToken : '')
      ).toUpperCase();
      const totalQ = roomMetaMap.get(studentToken)?.totalQuestions ?? activeRoomData?.totalQuestions ?? 10;

      return (
        <tr
          key={`${studentToken}-${student.id}`}
          className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
        >
          <td className="py-3.5 px-4">
            <div className="font-semibold text-slate-900 dark:text-white">{student.name}</div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
              NISN: {student.nisn}
            </div>
            {student.deviceId && (
              <div
                className="text-[10px] text-slate-400 dark:text-slate-500 font-mono mt-0.5 truncate max-w-[200px]"
                title={`Device ID: ${student.deviceId}`}
              >
                {student.deviceType ? `${student.deviceType} · ` : ''}ID: {student.deviceId.slice(0, 12)}...
              </div>
            )}
          </td>
          <td className="py-3.5 px-4 text-slate-700 dark:text-slate-300 font-medium">
            <div>{student.kelas}</div>
            {selectedRoomToken === ALL_ROOMS_TOKEN && studentToken && (
              <span className="inline-block mt-1 px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800/50 text-[10px] font-mono font-bold text-indigo-600 dark:text-indigo-300">
                {studentToken}
              </span>
            )}
          </td>
          <td className="py-3.5 px-4">
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold border ${
                roomLabel === UNASSIGNED_ROOM_LABEL
                  ? 'bg-slate-100 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                  : 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/50'
              }`}
            >
              <DoorOpen className="w-3 h-3 shrink-0" />
              <span>{roomLabel}</span>
            </span>
          </td>
          <td className="py-3.5 px-4">
            {student.status === 'mengerjakan' && (
              <span className="inline-flex items-center gap-1.5 font-medium text-emerald-600 dark:text-emerald-400">
                <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
                Mengerjakan
              </span>
            )}
            {student.status === 'ruang_tunggu' && (
              <span className="inline-flex items-center gap-1.5 font-medium text-sky-600 dark:text-sky-400">
                <span className="w-2 h-2 rounded-full bg-sky-500 animate-pulse"></span>
                Ruang Tunggu
              </span>
            )}
            {student.status === 'terputus' && (
              <span className="inline-flex items-center gap-1.5 font-medium text-amber-600 dark:text-amber-400">
                <span className="w-2 h-2 rounded-full bg-amber-500"></span>
                Terputus (Lag)
              </span>
            )}
            {student.status === 'diblokir' && (
              <span className="inline-flex items-center gap-1.5 font-bold text-rose-600 dark:text-rose-400">
                <span className="w-2 h-2 rounded-full bg-rose-500"></span>
                Diblokir
              </span>
            )}
            {student.status === 'selesai' && (
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-500 dark:text-slate-400">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
                Selesai
              </span>
            )}
          </td>
          <td className="py-3.5 px-4 text-center">
            {student.violationsCount > 0 ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800/60">
                <AlertTriangle className="w-3 h-3" />
                {student.violationsCount}x Pelanggaran
              </span>
            ) : (
              <span className="text-slate-400 dark:text-slate-500 font-mono text-[11px]">0</span>
            )}
          </td>
          <td className="py-3.5 px-4 text-center">
            <span className="font-mono text-slate-700 dark:text-slate-300">
              {student.currentQuestionIndex || 0} / {totalQ}
            </span>
          </td>
          <td className="py-3.5 px-4 text-center">
            {student.score !== undefined ? (
              <span className="font-bold text-emerald-600 dark:text-emerald-400 font-mono">
                {student.score}
              </span>
            ) : (
              <span className="text-slate-400 dark:text-slate-500">-</span>
            )}
          </td>
          <td className="py-3.5 px-4 text-right">
            <div className="flex items-center justify-end gap-1.5">
              {student.status === 'diblokir' || student.status === 'selesai' ? (
                <button
                  type="button"
                  onClick={() => handleResetStudent(student)}
                  className="px-2.5 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 rounded-lg cursor-pointer"
                >
                  {student.status === 'selesai' ? 'Izinkan Ulang' : 'Buka Blokir'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setIsBroadcastWarning(false);
                    setWarningTargetGroupStudents(null);
                    setWarningTargetGroupLabel('');
                    setWarningTargetStudent(student);
                    setShowWarningModal(true);
                  }}
                  className="px-2.5 py-1 text-[11px] font-medium text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 hover:bg-amber-100 dark:hover:bg-amber-900/60 rounded-lg cursor-pointer"
                >
                  Tegur
                </button>
              )}
            </div>
          </td>
        </tr>
      );
    });
  };

  return (
    <div className="space-y-6">
      {/* =========================================================================
          VIEW MODE 1: ACTIVE ROOMS OVERVIEW
         ========================================================================= */}
      {!selectedRoomToken ? (
        <div className="space-y-6">
          {/* Page Header */}
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2.5">
                <Radio className="w-6 h-6 text-emerald-500 shrink-0" />
                <span>Ujian Live &amp; Pemantauan Real-Time</span>
              </h1>
              <p className="mt-1 text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                Pantau ruang ujian aktif, bagi atau pilih pengawasan berdasarkan Ruang / Sesi, tampilkan Layar QR, dan awasi status siswa secara langsung.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={async () => {
                  setIsRefreshing(true);
                  await syncManagedTokensToServer(false);
                  await fetchAllRooms(true);
                  showToast('Data ruang Ujian Live berhasil disegarkan.');
                }}
                disabled={isRefreshing}
                className="px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-xl transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                <span>Muat Ulang</span>
              </button>

              {rooms.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedRoomToken(ALL_ROOMS_TOKEN)}
                  className="px-3.5 py-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/60 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 rounded-xl transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Pantau Lintas Token</span>
                </button>
              )}

              {onNavigateToToken && (
                <button
                  type="button"
                  onClick={onNavigateToToken}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-xl transition-colors flex items-center gap-1.5 cursor-pointer shadow-xs"
                >
                  <QrCode className="w-3.5 h-3.5" />
                  <span>Kelola Token Siswa</span>
                </button>
              )}
            </div>
          </div>

          {/* Top Banner: Siswa sedang ujian di akun Anda */}
          <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/80 rounded-2xl p-4 md:p-5 flex flex-wrap items-center justify-between gap-3 shadow-sm">
            <div className="flex items-center gap-3.5">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 dark:bg-[#09221e] border border-emerald-200 dark:border-emerald-900/50 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0">
                <Radio className="w-5 h-5 animate-pulse" />
              </div>
              <div className="text-sm font-medium text-slate-600 dark:text-slate-300">
                Siswa sedang ujian di akun Anda:{' '}
                <strong className="font-bold text-slate-900 dark:text-white ml-1">{totalActiveStudents} / 999</strong>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs font-medium text-slate-500 dark:text-slate-400">
              <span>
                Token Aktif: <strong className="font-mono text-slate-900 dark:text-white">{rooms.length}</strong>
              </span>
              <span>
                Ruang / Sesi Terdata:{' '}
                <strong className="font-mono text-indigo-600 dark:text-indigo-400">
                  {allRuangSesiOptions.filter((r) => r !== UNASSIGNED_ROOM_LABEL).length}
                </strong>
              </span>
            </div>
          </div>

          {/* Toolbar: Bagi / Pilih Berdasarkan Ruang / Sesi */}
          {rooms.length > 0 && (
            <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/80 rounded-2xl p-3.5 sm:p-4 shadow-sm space-y-3">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                {/* Mode Tampilan: Per Token vs Bagi per Ruang / Sesi */}
                <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-800 rounded-xl w-full md:w-auto">
                  <button
                    type="button"
                    onClick={() => setOverviewMode('token')}
                    className={`flex-1 md:flex-none px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                      overviewMode === 'token'
                        ? 'bg-indigo-600 text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    <LayoutGrid className="w-3.5 h-3.5" />
                    <span>Per Token Ujian</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setOverviewMode('ruang_sesi')}
                    className={`flex-1 md:flex-none px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                      overviewMode === 'ruang_sesi'
                        ? 'bg-emerald-600 text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    <DoorOpen className="w-3.5 h-3.5" />
                    <span>Bagi per Ruang / Sesi</span>
                  </button>
                </div>

                {/* Dropdown Pilih Ruang / Sesi */}
                <div className="flex items-center gap-2 w-full md:w-auto">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 shrink-0">
                    <Filter className="w-3.5 h-3.5 text-indigo-500" />
                    <span>Pilih Ruang / Sesi:</span>
                  </div>
                  <select
                    value={selectedRuangSesi}
                    onChange={(e) => setSelectedRuangSesi(e.target.value)}
                    className="flex-1 md:w-64 text-xs font-medium bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-slate-900 dark:text-white focus:outline-hidden focus:ring-1 focus:ring-indigo-500 cursor-pointer"
                  >
                    <option value="all">Semua Ruang / Sesi</option>
                    {allRuangSesiOptions.map((label) => (
                      <option key={label} value={label}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Quick Filter Pills for Ruang / Sesi */}
              {allRuangSesiOptions.length > 0 && (
                <div className="flex items-center gap-1.5 flex-wrap pt-1 border-t border-slate-100 dark:border-slate-800/70">
                  <span className="text-[11px] font-medium text-slate-400 mr-1">Filter Cepat:</span>
                  <button
                    type="button"
                    onClick={() => setSelectedRuangSesi('all')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
                      selectedRuangSesi === 'all'
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    Semua
                  </button>
                  {allRuangSesiOptions.map((label) => {
                    const liveCount = allLiveParticipants.filter(
                      (p) => resolveStudentRoomSession(p) === label
                    ).length;
                    return (
                      <button
                        key={label}
                        type="button"
                        onClick={() => setSelectedRuangSesi(label)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer inline-flex items-center gap-1 ${
                          selectedRuangSesi === label
                            ? 'bg-emerald-600 text-white'
                            : 'bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                        }`}
                      >
                        <DoorOpen className="w-3 h-3" />
                        <span>{label}</span>
                        {liveCount > 0 && (
                          <span
                            className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${
                              selectedRuangSesi === label
                                ? 'bg-white/20 text-white'
                                : 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                            }`}
                          >
                            {liveCount}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Grid of Live Exam Cards or Empty State */}
          {isLoadingRooms && rooms.length === 0 ? (
            <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/80 rounded-2xl p-10 text-center space-y-3">
              <RefreshCw className="w-6 h-6 text-indigo-400 animate-spin mx-auto" />
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Memuat daftar ruang Ujian Live...
              </p>
            </div>
          ) : rooms.length === 0 ? (
            <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/80 rounded-2xl p-10 text-center space-y-4">
              <div className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-center mx-auto text-slate-500">
                <Radio className="w-6 h-6" />
              </div>
              <div className="space-y-1.5">
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Belum Ada Ruang Ujian Live Aktif
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
                  {managedTokens.length > 0
                    ? `Anda memiliki ${managedTokens.length} token tersimpan. Klik tombol di bawah untuk menampilkan kembali ruang ujian dari token Anda ke monitor Ujian Live.`
                    : 'Semua sesi Ujian Live sudah dibersihkan atau belum ada token yang dibuat. Buat token baru di menu Token Siswa untuk memulai sesi ujian live.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                {managedTokens.length > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      setIsRefreshing(true);
                      await syncManagedTokensToServer(true);
                      setIsRefreshing(false);
                      showToast(`${managedTokens.length} token berhasil dimuat ke Ujian Live.`);
                    }}
                    className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-xl transition-colors inline-flex items-center gap-2 cursor-pointer shadow-xs"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Muat {managedTokens.length} Token ke Ujian Live</span>
                  </button>
                )}
                {onNavigateToToken && (
                  <button
                    type="button"
                    onClick={onNavigateToToken}
                    className="px-4 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold rounded-xl transition-colors inline-flex items-center gap-2 cursor-pointer shadow-xs"
                  >
                    <PlayCircle className="w-3.5 h-3.5" />
                    <span>Buka Menu Token Siswa</span>
                  </button>
                )}
              </div>
            </div>
          ) : overviewMode === 'ruang_sesi' ? (
            /* =====================================================================
               OVERVIEW SUB-MODE B: BAGI PER RUANG / SESI
               ===================================================================== */
            ruangSesiGroups.length === 0 ? (
              <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/80 rounded-2xl p-10 text-center space-y-2">
                <DoorOpen className="w-8 h-8 text-slate-400 mx-auto" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Belum Ada Data Ruang / Sesi
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                  Isi kolom Ruang / Sesi di menu Peserta Ujian atau tunggu peserta bergabung untuk memantau berdasarkan Ruang / Sesi.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                {ruangSesiGroups.map((grp) => {
                  const totalLive = grp.students.length;
                  const targetTokenForMonitor =
                    grp.activeTokens.length === 1 ? grp.activeTokens[0] : ALL_ROOMS_TOKEN;

                  return (
                    <div
                      key={grp.label}
                      className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/80 rounded-2xl p-6 shadow-sm flex flex-col justify-between hover:border-emerald-300 dark:hover:border-emerald-700/60 transition-all"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/50 text-emerald-700 dark:text-emerald-300 font-bold text-xs rounded-lg">
                            <DoorOpen className="w-3.5 h-3.5" />
                            <span>{grp.label}</span>
                          </span>
                          <span className="text-[11px] font-mono font-semibold text-slate-500 dark:text-slate-400">
                            {totalLive} live / {grp.registeredCount || totalLive} terdaftar
                          </span>
                        </div>

                        {/* Status Mini Grid */}
                        <div className="grid grid-cols-4 gap-2 mt-4">
                          <div className="bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-800 rounded-xl p-2 text-center">
                            <span className="block text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold">
                              Aktif
                            </span>
                            <span className="text-sm font-bold font-mono text-slate-900 dark:text-white">
                              {grp.countActive}
                            </span>
                          </div>
                          <div className="bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-800 rounded-xl p-2 text-center">
                            <span className="block text-[10px] text-sky-600 dark:text-sky-400 font-semibold">
                              Tunggu
                            </span>
                            <span className="text-sm font-bold font-mono text-slate-900 dark:text-white">
                              {grp.countWaiting}
                            </span>
                          </div>
                          <div className="bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-800 rounded-xl p-2 text-center">
                            <span className="block text-[10px] text-rose-600 dark:text-rose-400 font-semibold">
                              Blokir
                            </span>
                            <span className="text-sm font-bold font-mono text-slate-900 dark:text-white">
                              {grp.countBlocked}
                            </span>
                          </div>
                          <div className="bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-800 rounded-xl p-2 text-center">
                            <span className="block text-[10px] text-slate-500 dark:text-slate-400 font-semibold">
                              Selesai
                            </span>
                            <span className="text-sm font-bold font-mono text-slate-900 dark:text-white">
                              {grp.countDone}
                            </span>
                          </div>
                        </div>

                        {/* Active Tokens in this Ruang / Sesi */}
                        <div className="mt-4">
                          <span className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                            Token Ujian di {grp.label}:
                          </span>
                          {grp.activeTokens.length === 0 ? (
                            <span className="text-[11px] text-slate-400 italic">
                              Belum ada peserta login dari ruang ini
                            </span>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {grp.activeTokens.map((tok) => (
                                <button
                                  key={tok}
                                  type="button"
                                  onClick={() => {
                                    setSelectedRuangSesi(grp.label);
                                    setSelectedRoomToken(tok);
                                  }}
                                  className="px-2 py-0.5 bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 border border-indigo-200 dark:border-indigo-800/50 text-indigo-700 dark:text-indigo-300 font-mono font-bold text-[11px] rounded-md cursor-pointer transition-colors"
                                  title={`Pantau token ${tok} khusus ${grp.label}`}
                                >
                                  {tok}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="mt-6">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedRuangSesi(grp.label);
                            setSelectedRoomToken(targetTokenForMonitor);
                          }}
                          className="w-full bg-emerald-600 hover:bg-emerald-500 text-white py-2.5 px-4 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer transition-colors shadow-xs"
                        >
                          <Radio className="w-4 h-4" />
                          <span>Pantau {grp.label}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : (
            /* =====================================================================
               OVERVIEW SUB-MODE A: PER TOKEN UJIAN (Supports selectedRuangSesi filter)
               ===================================================================== */
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {rooms.map((room) => {
                const roomParticipants = Object.values(room.participants || {}) as StudentExamSession[];
                const matchingRuangParticipants =
                  selectedRuangSesi === 'all'
                    ? roomParticipants
                    : roomParticipants.filter(
                        (p) => resolveStudentRoomSession(p) === selectedRuangSesi
                      );

                const activeCount = matchingRuangParticipants.filter(
                  (p) => p?.status === 'mengerjakan'
                ).length;
                const totalJoined = matchingRuangParticipants.length;

                const distinctRuangInRoom = sortRoomLabels(
                  Array.from(
                    new Set(roomParticipants.map((p) => resolveStudentRoomSession(p)))
                  )
                );

                const durationLabel =
                  room.durationMinutes && room.durationMinutes > 0
                    ? `${room.durationMinutes} menit`
                    : 'tanpa batas waktu';
                const isRoomPaused = room.isActive === false;

                return (
                  <div
                    key={room.token}
                    className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/80 rounded-2xl p-6 shadow-sm flex flex-col justify-between hover:border-slate-300 dark:hover:border-slate-700/80 transition-all"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          {/* Token Pill Badge */}
                          <span className="inline-block px-3 py-1 bg-indigo-50 dark:bg-[#18213e] border border-indigo-200 dark:border-indigo-800/40 text-indigo-700 dark:text-indigo-300 font-mono font-bold text-xs rounded-lg tracking-wider">
                            {room.token}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold border ${
                              isRoomPaused
                                ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 border-rose-200 dark:border-rose-800/40'
                                : room.isExamStarted === false
                                ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/40'
                                : 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800/40'
                            }`}
                          >
                            {isRoomPaused ? 'Dijeda' : room.isExamStarted === false ? 'Ruang Tunggu' : 'Live'}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleDeleteRoom(room.token)}
                          title="Hapus Ruang Ujian Live ini"
                          className="p-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/60 border border-rose-200 dark:border-rose-800/40 text-rose-500 dark:text-rose-400 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {/* Quiz Title */}
                      <h3 className="text-lg font-bold text-slate-900 dark:text-white mt-3.5 leading-snug">
                        {room.title}
                      </h3>

                      {/* Subject / Grade */}
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                        {room.subject || room.title}
                        {room.grade ? ` · ${room.grade}` : ''}
                      </p>

                      {/* Meta info: X mengerjakan · duration */}
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-3.5 flex items-center flex-wrap gap-1.5">
                        <span>
                          <strong className="text-slate-800 dark:text-slate-200 font-mono">
                            {activeCount}
                          </strong>{' '}
                          mengerjakan
                          {selectedRuangSesi !== 'all' ? ` (${selectedRuangSesi})` : ''}
                        </span>
                        {totalJoined > activeCount && (
                          <>
                            <span>·</span>
                            <span>{totalJoined} total bergabung</span>
                          </>
                        )}
                        <span>·</span>
                        <span>{durationLabel}</span>
                      </p>

                      {/* Ruang / Sesi tags present inside this token */}
                      {distinctRuangInRoom.length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-1.5">
                          {distinctRuangInRoom.slice(0, 3).map((rLbl) => (
                            <span
                              key={rLbl}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 text-[10px] font-medium"
                            >
                              <DoorOpen className="w-2.5 h-2.5 text-indigo-500" />
                              {rLbl}
                            </span>
                          ))}
                          {distinctRuangInRoom.length > 3 && (
                            <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-500 text-[10px] font-medium">
                              +{distinctRuangInRoom.length - 3} ruang
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Two Action Buttons: Layar QR & Pantau */}
                    <div className="mt-6 flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => handleOpenQrModal(room)}
                        className="flex-1 bg-indigo-50 dark:bg-[#1a233d] hover:bg-indigo-100 dark:hover:bg-[#233054] border border-indigo-200 dark:border-indigo-900/50 text-indigo-700 dark:text-indigo-200 py-2.5 px-4 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer transition-colors shadow-xs"
                        title="Tampilkan Kode QR Ujian di Layar Proyektor"
                      >
                        <QrCode className="w-4 h-4 text-indigo-600 dark:text-indigo-300" />
                        <span>Layar QR</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setSelectedRoomToken(room.token)}
                        className="flex-1 bg-emerald-50 dark:bg-[#0b2824] hover:bg-emerald-100 dark:hover:bg-[#103a34] border border-emerald-200 dark:border-emerald-900/50 text-emerald-700 dark:text-emerald-300 py-2.5 px-4 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer transition-colors shadow-xs"
                        title="Buka Pemantauan Real-Time Ruang Ujian Ini"
                      >
                        <Radio className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                        <span>Pantau</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        /* =========================================================================
            VIEW MODE 2: DETAIL LIVE ROOM MONITORING (Per Token or Cross-Token by Ruang/Sesi)
           ========================================================================= */
        <div className="space-y-6 animate-in fade-in">
          {/* Top Back Navigation & Fast Actions */}
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div className="space-y-1">
              <button
                type="button"
                onClick={() => setSelectedRoomToken(null)}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 px-3 py-1.5 rounded-xl transition-colors cursor-pointer mb-1"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Kembali ke Daftar Ujian Live</span>
              </button>

              <div className="flex flex-wrap items-center gap-2">
                {selectedRoomToken === ALL_ROOMS_TOKEN ? (
                  <span className="font-mono text-xs font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 px-2.5 py-1 rounded-lg border border-indigo-200 dark:border-indigo-800">
                    SEMUA TOKEN ({rooms.length} ROOM)
                  </span>
                ) : (
                  <span className="font-mono text-xs font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 px-2.5 py-1 rounded-lg border border-emerald-200 dark:border-emerald-800">
                    TOKEN: {selectedRoomToken}
                  </span>
                )}

                {selectedRuangSesi !== 'all' && (
                  <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 px-2.5 py-1 rounded-lg border border-emerald-200 dark:border-emerald-800">
                    <DoorOpen className="w-3.5 h-3.5" />
                    <span>{selectedRuangSesi}</span>
                  </span>
                )}

                {selectedRoomToken !== ALL_ROOMS_TOKEN && (
                  <span className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                    · {activeRoomData?.durationMinutes ? `Sisa: ${formatSec(remainingSec)}` : 'Tanpa Batas Waktu'}
                  </span>
                )}
              </div>

              <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white mt-1">
                {selectedRoomToken === ALL_ROOMS_TOKEN
                  ? `Ujian Live Lintas Token${selectedRuangSesi !== 'all' ? ` · ${selectedRuangSesi}` : ''}`
                  : `Ujian Live: ${activeRoomData?.title || 'Pemantauan Real-Time'}`}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {selectedRoomToken === ALL_ROOMS_TOKEN ? (
                  <>
                    Memantau peserta aktif di semua token ujian berdasarkan{' '}
                    <strong className="text-slate-800 dark:text-slate-200">Ruang / Sesi</strong> secara real-time.
                  </>
                ) : (
                  <>
                    Materi: <strong className="text-slate-800 dark:text-slate-200">{activeRoomData?.subject || 'Umum'}</strong> · Deteksi otomatis perpindahan tab, split-screen, dan kecurangan siswa.
                  </>
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selectedRoomToken !== ALL_ROOMS_TOKEN && (
                <button
                  type="button"
                  onClick={() => copyExamLink(selectedRoomToken)}
                  className="px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-[#0e172a] border border-slate-200 dark:border-slate-800 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5 text-slate-400" />
                  <span>Salin Tautan</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setIsBroadcastWarning(true);
                  setWarningTargetGroupStudents(null);
                  setWarningTargetGroupLabel('');
                  setWarningTargetStudent(null);
                  setShowWarningModal(true);
                }}
                className="px-3 py-2 text-xs font-medium text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800/60 rounded-xl hover:bg-amber-100 dark:hover:bg-amber-900/50 transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>
                  {selectedRuangSesi !== 'all'
                    ? `Peringatan (${selectedRuangSesi})`
                    : 'Kirim Peringatan Umum'}
                </span>
              </button>

              {activeRoomData && (
                <button
                  type="button"
                  onClick={() => handleOpenQrModal(activeRoomData)}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition-colors flex items-center gap-1.5 cursor-pointer shadow-xs"
                >
                  <QrCode className="w-3.5 h-3.5" />
                  <span>Layar QR Proyektor</span>
                </button>
              )}

              {anyRoomWaiting && (
                <button
                  type="button"
                  onClick={handleStartExamAll}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-xl transition-colors flex items-center gap-1.5 cursor-pointer shadow-xs"
                >
                  <PlayCircle className="w-3.5 h-3.5" />
                  <span>Mulai Ujian Serentak ({countWaiting})</span>
                </button>
              )}

              {selectedRoomToken !== ALL_ROOMS_TOKEN && (
                <button
                  type="button"
                  onClick={() => onOpenStudentSimulation(selectedRoomToken)}
                  className="px-3 py-2 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <PlayCircle className="w-3.5 h-3.5" />
                  <span>Tes Portal Siswa</span>
                </button>
              )}
            </div>
          </div>

          {/* Ruang / Sesi Selector & Split-View Controls */}
          <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/80 rounded-2xl p-4 shadow-xs space-y-3">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              {/* Pilih Ruang / Sesi Dropdown */}
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                  <DoorOpen className="w-4 h-4 text-emerald-500" />
                  <span>Pantau Ruang / Sesi:</span>
                </span>
                <select
                  value={selectedRuangSesi}
                  onChange={(e) => setSelectedRuangSesi(e.target.value)}
                  className="text-xs font-semibold bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-slate-900 dark:text-white focus:outline-hidden focus:ring-1 focus:ring-emerald-500 cursor-pointer min-w-[210px]"
                >
                  <option value="all">
                    Semua Ruang / Sesi ({activeDetailParticipants.length} peserta)
                  </option>
                  {detailRuangOptions.map((label) => (
                    <option key={label} value={label}>
                      {label} ({detailRuangCounts.get(label) || 0} peserta)
                    </option>
                  ))}
                </select>
              </div>

              {/* Bagi / Tabel Tunggal Toggle */}
              <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-800 rounded-xl w-full lg:w-auto">
                <button
                  type="button"
                  onClick={() => setDetailViewMode('single')}
                  className={`flex-1 lg:flex-none px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                    detailViewMode === 'single'
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <List className="w-3.5 h-3.5" />
                  <span>Tabel Tunggal</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedRuangSesi('all');
                    setDetailViewMode('split_ruang');
                  }}
                  className={`flex-1 lg:flex-none px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                    detailViewMode === 'split_ruang'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Bagi per Ruang / Sesi</span>
                </button>
              </div>
            </div>

            {/* Quick Clickable Ruang / Sesi Chips */}
            {detailRuangOptions.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap pt-2 border-t border-slate-100 dark:border-slate-800/70">
                <button
                  type="button"
                  onClick={() => setSelectedRuangSesi('all')}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
                    selectedRuangSesi === 'all'
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  Semua ({activeDetailParticipants.length})
                </button>
                {detailRuangOptions.map((label) => {
                  const cnt = detailRuangCounts.get(label) || 0;
                  return (
                    <button
                      key={label}
                      type="button"
                      onClick={() => setSelectedRuangSesi(label)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer inline-flex items-center gap-1 ${
                        selectedRuangSesi === label
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                      }`}
                    >
                      <span>{label}</span>
                      <span
                        className={`px-1.5 rounded-full text-[10px] font-mono ${
                          selectedRuangSesi === label
                            ? 'bg-white/20 text-white'
                            : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200'
                        }`}
                      >
                        {cnt}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* KPI Overview Strip */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/80 rounded-xl p-3.5">
              <span className="text-[11px] text-slate-500 dark:text-slate-400 uppercase tracking-wider font-semibold">
                Total Peserta
              </span>
              <div className="text-xl font-bold font-mono text-slate-900 dark:text-white mt-1">
                {participantsByRuang.length}
              </div>
            </div>
            <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/80 rounded-xl p-3.5">
              <span className="text-[11px] text-emerald-600 dark:text-emerald-400 uppercase tracking-wider font-semibold">
                Mengerjakan
              </span>
              <div className="text-xl font-bold font-mono text-emerald-600 dark:text-emerald-400 mt-1">
                {countActive}
              </div>
            </div>
            <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/80 rounded-xl p-3.5">
              <span className="text-[11px] text-amber-600 dark:text-amber-400 uppercase tracking-wider font-semibold">
                Terputus / Lag
              </span>
              <div className="text-xl font-bold font-mono text-amber-600 dark:text-amber-400 mt-1">
                {countDisconnected}
              </div>
            </div>
            <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/80 rounded-xl p-3.5">
              <span className="text-[11px] text-rose-600 dark:text-rose-400 uppercase tracking-wider font-semibold">
                Diblokir (Curang)
              </span>
              <div className="text-xl font-bold font-mono text-rose-600 dark:text-rose-400 mt-1">
                {countBlocked}
              </div>
            </div>
            <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/80 rounded-xl p-3.5">
              <span className="text-[11px] text-slate-500 dark:text-slate-400 uppercase tracking-wider font-semibold">
                Selesai Submit
              </span>
              <div className="text-xl font-bold font-mono text-slate-700 dark:text-slate-300 mt-1">
                {countDone}
              </div>
            </div>
          </div>

          {/* Search & Status Toolbar */}
          <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/80 rounded-2xl shadow-xs overflow-hidden">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col md:flex-row items-center justify-between gap-3">
              <div className="relative w-full md:w-80">
                <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Cari nama, NISN, kelas, atau ruang/sesi..."
                  className="w-full text-xs pl-9 pr-3 py-2 bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-800 rounded-xl text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-hidden focus:ring-1 focus:ring-indigo-500"
                />
              </div>

              {/* Segmented status filter buttons */}
              <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-800/80 rounded-xl text-xs font-medium w-full md:w-auto overflow-x-auto">
                <button
                  type="button"
                  onClick={() => setFilterStatus('all')}
                  className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                    filterStatus === 'all'
                      ? 'bg-indigo-600 text-white font-semibold shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Semua ({participantsByRuang.length})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterStatus('mengerjakan')}
                  className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                    filterStatus === 'mengerjakan'
                      ? 'bg-emerald-600 text-white font-semibold shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Mengerjakan ({countActive})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterStatus('ruang_tunggu')}
                  className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                    filterStatus === 'ruang_tunggu'
                      ? 'bg-sky-600 text-white font-semibold shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Ruang Tunggu ({countWaiting})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterStatus('diblokir')}
                  className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                    filterStatus === 'diblokir'
                      ? 'bg-rose-600 text-white font-semibold shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Diblokir ({countBlocked})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterStatus('terputus')}
                  className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                    filterStatus === 'terputus'
                      ? 'bg-amber-600 text-white font-semibold shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Terputus ({countDisconnected})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterStatus('selesai')}
                  className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                    filterStatus === 'selesai'
                      ? 'bg-slate-700 text-white font-semibold shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Selesai ({countDone})
                </button>
              </div>
            </div>

            {detailViewMode === 'single' ? (
              /* Single Unified Live Table */
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-[#0e172a] border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 uppercase tracking-wider font-semibold">
                    <tr>
                      <th className="py-3 px-4">Nama Siswa &amp; NISN</th>
                      <th className="py-3 px-4">Kelas</th>
                      <th className="py-3 px-4">Ruang / Sesi</th>
                      <th className="py-3 px-4">Status Real-Time</th>
                      <th className="py-3 px-4 text-center">Pelanggaran</th>
                      <th className="py-3 px-4 text-center">Progres Soal</th>
                      <th className="py-3 px-4 text-center">Nilai</th>
                      <th className="py-3 px-4 text-right">Tindakan Pengawas</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800/60">
                    {renderParticipantRows(
                      filtered,
                      activeDetailParticipants.length === 0
                        ? 'Belum ada siswa yang bergabung di ruang ujian ini. Siswa dapat scan Layar QR atau memasukkan Token.'
                        : 'Tidak ada siswa yang sesuai filter Ruang / Sesi atau pencarian.'
                    )}
                  </tbody>
                </table>
              </div>
            ) : (
              /* Split Groups View ("Bagi per Ruang / Sesi") */
              <div className="p-4 space-y-5 bg-slate-50/70 dark:bg-[#080f1e]">
                {splitFilteredGroups.length === 0 ? (
                  <div className="py-12 text-center text-slate-500 dark:text-slate-400 text-xs bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800 rounded-xl">
                    {activeDetailParticipants.length === 0
                      ? 'Belum ada siswa yang bergabung untuk dibagi per Ruang / Sesi.'
                      : 'Tidak ada siswa yang sesuai filter pencarian.'}
                  </div>
                ) : (
                  splitFilteredGroups.map((group) => {
                    const gActive = group.students.filter((s) => s.status === 'mengerjakan').length;
                    const gBlocked = group.students.filter((s) => s.status === 'diblokir').length;
                    const gDone = group.students.filter((s) => s.status === 'selesai').length;
                    return (
                      <div
                        key={group.label}
                        className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs"
                      >
                        <div className="px-4 py-3 bg-slate-50 dark:bg-[#0e172a] border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-2.5">
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/50 text-emerald-700 dark:text-emerald-300 font-bold text-xs">
                              <DoorOpen className="w-3.5 h-3.5" />
                              <span>{group.label}</span>
                            </span>
                            <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1">
                              <Users className="w-3.5 h-3.5 text-slate-400" />
                              {group.students.length} siswa
                            </span>
                            <span className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400">
                              · {gActive} aktif
                            </span>
                            {gBlocked > 0 && (
                              <span className="text-[11px] font-mono text-rose-600 dark:text-rose-400">
                                · {gBlocked} diblokir
                              </span>
                            )}
                            {gDone > 0 && (
                              <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                                · {gDone} selesai
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setIsBroadcastWarning(false);
                                setWarningTargetStudent(null);
                                setWarningTargetGroupStudents(group.students);
                                setWarningTargetGroupLabel(group.label);
                                setShowWarningModal(true);
                              }}
                              className="px-2.5 py-1.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800/60 hover:bg-amber-100 dark:hover:bg-amber-900/60 rounded-lg transition-colors inline-flex items-center gap-1 cursor-pointer"
                            >
                              <AlertTriangle className="w-3 h-3" />
                              <span>Tegur Ruang Ini</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedRuangSesi(group.label);
                                setDetailViewMode('single');
                              }}
                              className="px-2.5 py-1.5 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 rounded-lg transition-colors cursor-pointer"
                            >
                              Fokus Ruang Ini
                            </button>
                          </div>
                        </div>

                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-xs">
                            <thead className="bg-slate-50/50 dark:bg-[#0c1426] border-b border-slate-200 dark:border-slate-800/80 text-slate-500 dark:text-slate-400 uppercase tracking-wider font-semibold">
                              <tr>
                                <th className="py-2.5 px-4">Nama Siswa &amp; NISN</th>
                                <th className="py-2.5 px-4">Kelas</th>
                                <th className="py-2.5 px-4">Ruang / Sesi</th>
                                <th className="py-2.5 px-4">Status Real-Time</th>
                                <th className="py-2.5 px-4 text-center">Pelanggaran</th>
                                <th className="py-2.5 px-4 text-center">Progres Soal</th>
                                <th className="py-2.5 px-4 text-center">Nilai</th>
                                <th className="py-2.5 px-4 text-right">Tindakan Pengawas</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-200 dark:divide-slate-800/60">
                              {renderParticipantRows(
                                group.students,
                                'Tidak ada siswa di ruang ini.'
                              )}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL: LAYAR QR CODE (For Projector / Big Screen Classroom Display)
         ========================================================================= */}
      {selectedQrRoom && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-xs p-4 animate-in fade-in">
          <div className="bg-[#0b1324] border border-slate-800 rounded-3xl w-full max-w-lg p-6 md:p-8 shadow-2xl text-white text-center space-y-5">
            {/* Modal Header */}
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div className="flex items-center gap-2">
                <QrCode className="w-5 h-5 text-indigo-400" />
                <span className="font-bold text-base text-white">Layar QR Ujian Siswa</span>
              </div>
              <button
                type="button"
                onClick={() => setSelectedQrRoom(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Room Info */}
            <div>
              <h2 className="text-xl font-extrabold text-white">{selectedQrRoom.title}</h2>
              <p className="text-xs text-slate-400 mt-1">
                {selectedQrRoom.subject || 'Umum'} · {selectedQrRoom.grade || 'SMP'}
              </p>
            </div>

            {/* QR Code Graphic Box */}
            <div className="bg-white p-5 rounded-2xl inline-block mx-auto shadow-xl border-4 border-slate-800">
              {qrModalDataUrl ? (
                <img
                  src={qrModalDataUrl}
                  alt="QR Code Ujian Siswa"
                  className="w-56 h-56 object-contain mx-auto"
                />
              ) : (
                <div className="w-56 h-56 flex items-center justify-center text-slate-800 text-xs">
                  Membuat QR Code...
                </div>
              )}
            </div>

            {/* Big Token Display */}
            <div className="bg-[#0e172a] border border-slate-800 rounded-2xl p-4 flex items-center justify-between">
              <div className="text-left">
                <span className="block text-[11px] text-slate-400 uppercase font-semibold">
                  Kode Token Ujian
                </span>
                <span className="text-2xl font-mono font-black text-indigo-300 tracking-widest">
                  {selectedQrRoom.token}
                </span>
              </div>
              <button
                type="button"
                onClick={handleCopyQrToken}
                className="px-3 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                {isCopiedToken ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{isCopiedToken ? 'Tersalin' : 'Salin Token'}</span>
              </button>
            </div>

            {/* Instructions */}
            <p className="text-xs text-slate-400 leading-relaxed">
              Siswa cukup membuka kamera ponsel atau tablet dan memindai QR di atas untuk langsung masuk ke portal ujian anti-curang.
            </p>

            {/* Modal Bottom Buttons */}
            <div className="flex items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={handleCopyQrUrl}
                className="px-4 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                {isCopiedQrLink ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{isCopiedQrLink ? 'Tautan Tersalin' : 'Salin Tautan'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setSelectedRoomToken(selectedQrRoom.token);
                  setSelectedQrRoom(null);
                }}
                className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer shadow-xs"
              >
                <Radio className="w-3.5 h-3.5" />
                <span>Buka Pantauan Live</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL: KIRIM PERINGATAN (Warning Broadcast / Ruang / Individual)
         ========================================================================= */}
      {showWarningModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4 animate-in fade-in">
          <div className="bg-[#0b1324] border border-amber-900/60 rounded-2xl w-full max-w-md p-6 shadow-2xl text-slate-100 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-950/70 border border-amber-800/60 text-amber-400 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white">
                  {warningTargetGroupStudents
                    ? `Peringatan ke ${warningTargetGroupLabel || 'Ruang Ini'}`
                    : isBroadcastWarning
                    ? selectedRuangSesi !== 'all'
                      ? `Peringatan ke Peserta ${selectedRuangSesi}`
                      : 'Peringatan ke Semua Siswa'
                    : `Teguran ke ${warningTargetStudent?.name}`}
                </h3>
                <p className="text-xs text-slate-400">
                  Peringatan akan bergetar dan muncul melayang di layar ponsel/laptop siswa.
                </p>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Isi Pesan Peringatan
              </label>
              <textarea
                value={warningText}
                onChange={(e) => setWarningText(e.target.value)}
                rows={3}
                className="w-full text-xs bg-[#0e172a] border border-slate-800 rounded-xl p-3 text-white focus:outline-hidden focus:ring-1 focus:ring-amber-500"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setShowWarningModal(false);
                  setWarningTargetGroupStudents(null);
                  setWarningTargetGroupLabel('');
                }}
                className="px-3.5 py-2 text-xs text-slate-400 hover:text-white transition-colors cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleSendWarning}
                className="px-4 py-2 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-xl transition-colors cursor-pointer shadow-xs"
              >
                Kirim Peringatan Sekarang
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast Notification */}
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
