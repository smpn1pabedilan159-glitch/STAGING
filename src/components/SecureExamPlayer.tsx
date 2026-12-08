import React, { useState, useEffect, useRef, useMemo } from 'react';
import { ShieldAlert, ShieldCheck, Maximize2, AlertTriangle, Clock, CheckCircle2, ArrowLeft, CheckSquare, FileText, Search, HelpCircle, Cloud, LogOut, UserCheck, Monitor, Smartphone, KeyRound, Radio } from 'lucide-react';
import { ExamTokenConfig, ManagedTokenEntry, QuestionItem, QuestionPackage, StudentScoreRecord, StudentViolationLog } from '../types';
import {
  getSyncDeviceId,
  getOrCreateDeviceId,
  detectDeviceCategory,
  getDeviceSystemMeta,
  findLocalExamLock,
  saveLocalExamLock,
  clearLocalExamLock,
} from '../utils/deviceId';
import {
  getCategoryLabels,
  isQuestionAnswered,
  parseCategoryAnswerMap,
  parseMcmaKeys,
  scoreQuestionItem,
} from '../utils/questionHelpers';
import {
  getStudentExamSessionToken,
  setStudentExamSessionToken,
} from '../utils/apiClient';
import { parseResponseJsonSafe } from '../utils/safeFetchJson';
import { useFirebase } from '../contexts/FirebaseContext';
import { normalizeQuestionDocId } from '../services/questionService';

interface SecureExamPlayerProps {
  initialToken?: string;
  availableTokens?: ManagedTokenEntry[];
  defaultPackages: QuestionPackage[];
  onExitToTeacherDashboard: () => void;
  guruName?: string;
  fallbackExamConfig?: ExamTokenConfig;
  initialStudentName?: string;
  initialStudentNisn?: string;
  initialStudentKelas?: string;
  isTeacherPreview?: boolean;
  onLogout?: () => void;
  onRecordScore?: (record: StudentScoreRecord) => void;
  onRecordViolation?: (log: StudentViolationLog) => void;
}

const normalizeGoogleFormEmbedUrl = (rawUrl?: string): string | null => {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes('contoh-')) return null;

  try {
    const parsed = new URL(trimmed);
    const isGoogleFormHost =
      parsed.hostname === 'docs.google.com' && parsed.pathname.startsWith('/forms/');
    const isShortFormHost = parsed.hostname === 'forms.gle';

    if (isShortFormHost) {
      return parsed.toString();
    }

    if (!isGoogleFormHost) {
      return null;
    }

    if (parsed.pathname.endsWith('/edit')) {
      parsed.pathname = parsed.pathname.replace(/\/edit$/, '/viewform');
    } else if (!parsed.pathname.endsWith('/viewform') && !parsed.pathname.endsWith('/formResponse')) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, '') + '/viewform';
    }

    parsed.searchParams.set('embedded', 'true');
    return parsed.toString();
  } catch {
    return null;
  }
};

export const SecureExamPlayer: React.FC<SecureExamPlayerProps> = ({
  initialToken = '',
  availableTokens = [],
  defaultPackages,
  onExitToTeacherDashboard,
  guruName = 'Apendi Mukdor, S.Pd.',
  fallbackExamConfig,
  initialStudentName = '',
  initialStudentNisn = '',
  initialStudentKelas = 'VII-A',
  isTeacherPreview = false,
  onLogout,
  onRecordScore,
  onRecordViolation,
}) => {
  const {
    authUid,
    isAnonymous,
    firebaseStatus,
    dataSaveStatus,
    liveQuestions,
    liveExams,
    liveAnswers,
    submitLiveAnswer,
    saveLiveExamResult,
  } = useFirebase();

  // Student Auth State
  const [token, setToken] = useState(String(initialToken || '').toUpperCase());
  const [studentName, setStudentName] = useState(initialStudentName);
  const [studentNisn, setStudentNisn] = useState(initialStudentNisn);
  const [studentKelas, setStudentKelas] = useState(initialStudentKelas || 'VII-A');
  const [accessCodeDigits, setAccessCodeDigits] = useState<string[]>(() => Array(7).fill(''));
  const accessCodeInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const entryFormRef = useRef<HTMLFormElement | null>(null);
  const hasStudentServerSessionRef = useRef<boolean>(
    Boolean(getStudentExamSessionToken())
  );
  const attemptIdempotencyKeyRef = useRef<string | null>(null);
  const textAnswerDebounceRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const [hasStarted, setHasStarted] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isExamCompleted, setIsExamCompleted] = useState(false);
  const [examResult, setExamResult] = useState<{
    score: number;
    maxScore: number;
    percentage: number;
    isGoogleFormSubmission?: boolean;
  } | null>(null);
  const [roomStatusError, setRoomStatusError] = useState<'not_found' | 'paused' | 'expired' | null>(null);
  const [roomStatusMessage, setRoomStatusMessage] = useState<string | null>(null);
  const [cloudSyncWarning, setCloudSyncWarning] = useState<string | null>(null);

  // Automatic Device ID Detection & Lock State
  const [deviceId, setDeviceId] = useState<string>(() => getSyncDeviceId());
  const deviceType = useMemo(() => detectDeviceCategory(), []);
  const [alreadyCompletedLock, setAlreadyCompletedLock] = useState<{
    deviceId: string;
    studentName?: string;
  } | null>(null);

  useEffect(() => {
    let active = true;
    getOrCreateDeviceId().then((id) => {
      if (active && id) setDeviceId(id);
    });
    return () => {
      active = false;
    };
  }, []);

  const [serverRoomsList, setServerRoomsList] = useState<any[]>([]);

  useEffect(() => {
    if (hasStarted) return;
    let active = true;
    fetch('/api/portal/rooms')
      .then((res) => parseResponseJsonSafe(res))
      .then((data) => {
        if (active && data?.success && Array.isArray(data.rooms)) {
          setServerRoomsList(data.rooms);
        }
      })
      .catch(() => {
        // Ignore offline error
      });
    return () => {
      active = false;
    };
  }, [hasStarted]);

  const activeTokenOptions = useMemo(() => {
    const now = Date.now();
    const byToken = new Map<
      string,
      {
        token: string;
        label: string;
        quizTitle: string;
        subject: string;
        durationMinutes: number;
      }
    >();

    for (const t of [...availableTokens, ...liveExams]) {
      const code = String(t.token || '').trim().toUpperCase();
      if (!code || t.isActive === false) continue;
      if (t.expiryDateTime) {
        const exp = new Date(t.expiryDateTime).getTime();
        if (Number.isFinite(exp) && exp > 0 && now > exp) continue;
      }
      if (!byToken.has(code)) {
        byToken.set(code, {
          token: code,
          label: t.label || '',
          quizTitle: t.quizTitle || 'Ujian CBT',
          subject: t.subject || 'Umum',
          durationMinutes: t.durationMinutes ?? 90,
        });
      }
    }

    for (const r of serverRoomsList) {
      const code = String(r?.token || '').trim().toUpperCase();
      if (!code || r?.isActive === false) continue;
      if (r?.expiryDateTime) {
        const exp = new Date(r.expiryDateTime).getTime();
        if (Number.isFinite(exp) && exp > 0 && now > exp) continue;
      }
      if (!byToken.has(code)) {
        byToken.set(code, {
          token: code,
          label: '',
          quizTitle: String(r.title || 'Ujian CBT'),
          subject: String(r.subject || 'Umum'),
          durationMinutes: Number.isFinite(Number(r.durationMinutes)) ? Number(r.durationMinutes) : 90,
        });
      }
    }

    return Array.from(byToken.values());
  }, [availableTokens, liveExams, serverRoomsList]);

  useEffect(() => {
    if (!hasStarted) {
      hasStudentServerSessionRef.current = false;
      const cleanInitialToken = String(initialToken || '').trim().toUpperCase();
      const resolvedTok =
        cleanInitialToken ||
        activeTokenOptions[0]?.token ||
        (liveQuestions.length > 0 ? 'CBT_LIVE' : '');
      if (!isTeacherPreview && cleanInitialToken) {
        setToken(cleanInitialToken);
      } else if (resolvedTok && !token) {
        setToken(resolvedTok);
      }
      if (initialStudentName) {
        setStudentName(initialStudentName);
      } else if (isTeacherPreview) {
        setStudentName(guruName ? `Simulasi (${guruName})` : 'Simulasi Guru');
      }
      if (initialStudentNisn) {
        setStudentNisn(initialStudentNisn);
      } else if (isTeacherPreview) {
        setStudentNisn('PREVIEW');
      } else if (!studentNisn && authUid) {
        setStudentNisn(authUid.slice(0, 8).toUpperCase());
      }
      if (initialStudentKelas) {
        setStudentKelas(initialStudentKelas);
      }
    }
  }, [
    initialToken,
    initialStudentName,
    initialStudentNisn,
    initialStudentKelas,
    isTeacherPreview,
    guruName,
    activeTokenOptions,
    liveQuestions.length,
    authUid,
    hasStarted,
  ]);

  useEffect(() => {
    if (!hasStarted) {
      setAccessCodeDigits(Array(7).fill(''));
    }
  }, [initialStudentName, initialStudentNisn, initialToken, hasStarted]);

  const handleAccessDigitChange = (index: number, rawValue: string) => {
    const cleanDigits = rawValue.replace(/\D/g, '');
    setLoginError(null);

    if (!cleanDigits) {
      setAccessCodeDigits((prev) => {
        const next = [...prev];
        next[index] = '';
        return next;
      });
      return;
    }

    if (cleanDigits.length > 1) {
      const startIndex = cleanDigits.length >= 7 ? 0 : index;
      const chars = cleanDigits.slice(0, 7 - startIndex).split('');
      setAccessCodeDigits((prev) => {
        const next = [...prev];
        chars.forEach((ch, offset) => {
          if (startIndex + offset < 7) {
            next[startIndex + offset] = ch;
          }
        });
        return next;
      });
      const focusIdx = Math.min(6, startIndex + chars.length);
      accessCodeInputRefs.current[focusIdx]?.focus();
      return;
    }

    setAccessCodeDigits((prev) => {
      const next = [...prev];
      next[index] = cleanDigits;
      return next;
    });
    if (index < 6) {
      accessCodeInputRefs.current[index + 1]?.focus();
    }
  };

  const handleAccessDigitKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace') {
      if (!accessCodeDigits[index] && index > 0) {
        e.preventDefault();
        setAccessCodeDigits((prev) => {
          const next = [...prev];
          next[index - 1] = '';
          return next;
        });
        accessCodeInputRefs.current[index - 1]?.focus();
      }
      return;
    }
    if (e.key === 'ArrowLeft' && index > 0) {
      e.preventDefault();
      accessCodeInputRefs.current[index - 1]?.focus();
      return;
    }
    if (e.key === 'ArrowRight' && index < 6) {
      e.preventDefault();
      accessCodeInputRefs.current[index + 1]?.focus();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      entryFormRef.current?.requestSubmit();
    }
  };

  const handleAccessDigitPaste = (index: number, e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData?.getData('text')?.replace(/\D/g, '') || '';
    if (!pasted) return;
    e.preventDefault();
    handleAccessDigitChange(index, pasted);
  };

  // Room config state
  const [room, setRoom] = useState<ExamTokenConfig | null>(null);
  const [remainingSec, setRemainingSec] = useState<number>(
    fallbackExamConfig?.remainingSeconds && fallbackExamConfig.remainingSeconds > 0
      ? fallbackExamConfig.remainingSeconds
      : 90 * 60
  );
  const [isWaitingRoom, setIsWaitingRoom] = useState(false);

  // Anti-Cheat State
  const [violationsCount, setViolationsCount] = useState<number>(0);
  const [penaltySecondsRemaining, setPenaltySecondsRemaining] = useState<number>(0);
  const [isPenaltyActive, setIsPenaltyActive] = useState<boolean>(false);
  const [penaltyReason, setPenaltyReason] = useState<string>('');
  const [isPermanentlyBlocked, setIsPermanentlyBlocked] = useState<boolean>(false);
  const [incomingTeacherWarning, setIncomingTeacherWarning] = useState<string | null>(null);

  // Zoom feature (80% - 125%)
  const [zoomLevel, setZoomLevel] = useState<number>(100);

  const handleCycleZoom = () => {
    setZoomLevel((prev) => {
      if (prev === 100) return 110;
      if (prev === 110) return 125;
      if (prev === 125) return 80;
      if (prev === 80) return 90;
      return 100;
    });
  };

  // Interactive Answers & Google Form Sections State (used when no external form URL is linked)
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [currentQIndex, setCurrentQIndex] = useState(0);
  const [showSubmitModal, setShowSubmitModal] = useState<boolean>(false);
  const [formSection, setFormSection] = useState<1 | 2>(1);
  const [formAbsen, setFormAbsen] = useState('');
  const [formNama, setFormNama] = useState('');
  const [formKelas, setFormKelas] = useState('');
  const [formValidationErrors, setFormValidationErrors] = useState<{
    absen?: boolean;
    nama?: boolean;
    kelas?: boolean;
  }>({});

  const studentIdRef = useRef<string>('std-' + Math.random().toString(36).substring(2, 8));
  const lastWindowWidthRef = useRef<number>(window.innerWidth);
  const mainScrollRef = useRef<HTMLElement | null>(null);

  const selectedManagedToken = useMemo(() => {
    const clean = String(token || '').trim().toUpperCase();
    if (!clean) return undefined;
    return (
      availableTokens.find((t) => String(t?.token || '').toUpperCase() === clean) ||
      liveExams.find((t) => String(t?.token || '').toUpperCase() === clean)
    );
  }, [availableTokens, liveExams, token]);

  // Fetch Room on token change
  useEffect(() => {
    const cleanToken = String(token || '').trim().toUpperCase();
    if (!cleanToken) {
      setRoom(null);
      setRoomStatusError(null);
      setRoomStatusMessage(null);
      return;
    }

    let cancelled = false;
    const fetchRoom = async () => {
      try {
        const roomUrl = isTeacherPreview
          ? `/api/rooms/${encodeURIComponent(cleanToken)}?viewer=teacher`
          : `/api/rooms/${encodeURIComponent(cleanToken)}`;
        const res = await fetch(roomUrl, { credentials: 'include' });
        const data = await parseResponseJsonSafe(res);
        if (cancelled) return;
        if (!res.ok) {
          if ((res.status === 403 || res.status === 410 || res.status === 423) && (data?.paused || data?.expired)) {
            setRoom(null);
            setRoomStatusError(data.expired ? 'expired' : 'paused');
            setRoomStatusMessage(data.message || 'Token ujian tidak aktif atau telah kedaluwarsa.');
            return;
          }

          if (res.status === 404 && selectedManagedToken) {
            const expTs = selectedManagedToken.expiryDateTime
              ? new Date(selectedManagedToken.expiryDateTime).getTime()
              : NaN;
            const isLocalExpired = Number.isFinite(expTs) && expTs > 0 && Date.now() > expTs;

            if (selectedManagedToken.isActive === false) {
              setRoom(null);
              setRoomStatusError('paused');
              setRoomStatusMessage('Token ujian sedang dijeda sementara oleh pengawas.');
              return;
            }
            if (isLocalExpired) {
              setRoom(null);
              setRoomStatusError('expired');
              setRoomStatusMessage('Masa berlaku token ujian telah berakhir.');
              return;
            }

            const dur = Number.isFinite(Number(selectedManagedToken.durationMinutes))
              ? Math.max(0, Number(selectedManagedToken.durationMinutes))
              : 90;
            const synthesizedRoom: ExamTokenConfig = {
              token: cleanToken,
              title: selectedManagedToken.quizTitle || 'Ujian CBT',
              subject: selectedManagedToken.subject || 'Umum',
              grade: selectedManagedToken.grade || 'SMP',
              totalQuestions: selectedManagedToken.totalQuestions ?? 0,
              durationMinutes: dur,
              remainingSeconds: dur * 60,
              maxViolations: Math.max(1, Number(selectedManagedToken.maxViolations) || 3),
              waitingRoomEnabled: Boolean(selectedManagedToken.waitingRoomEnabled),
              isExamStarted: selectedManagedToken.isExamStarted !== false,
              isActive: true,
              googleFormUrl: selectedManagedToken.googleFormUrl || '',
              googleFormEditUrl: selectedManagedToken.googleFormEditUrl || '',
              driveFolderUrl: selectedManagedToken.driveFolderUrl || 'https://drive.google.com',
              expiryMode: selectedManagedToken.expiryDateTime ? 'datetime' : 'jp',
              expiryDateTime: selectedManagedToken.expiryDateTime || undefined,
            };
            setRoom(synthesizedRoom);
            setRoomStatusError(null);
            setRoomStatusMessage(null);
            setRemainingSec(dur === 0 ? 0 : dur * 60);

            // Ensure room exists on server only when opened by an authenticated teacher preview
            if (isTeacherPreview) {
              fetch('/api/rooms', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(synthesizedRoom),
              }).catch(() => {});
            }
            return;
          }

          setRoom(null);
          setRoomStatusError(res.status === 404 ? 'not_found' : null);
          setRoomStatusMessage(null);
          return;
        }
        if (data?.success && data.room) {
          setRoom(data.room);
          setRoomStatusError(null);
          setRoomStatusMessage(null);
          if (data.room.durationMinutes === 0) {
            setRemainingSec(0);
          } else if (data.room.remainingSeconds !== undefined && data.room.remainingSeconds !== null) {
            setRemainingSec(Math.max(0, Number(data.room.remainingSeconds) || 0));
          } else if (fallbackExamConfig?.remainingSeconds && fallbackExamConfig.remainingSeconds > 0) {
            setRemainingSec(fallbackExamConfig.remainingSeconds);
          } else {
            setRemainingSec(90 * 60);
          }
        }
      } catch (err) {
        console.error(err);
      }
    };
    fetchRoom();
    return () => {
      cancelled = true;
    };
  }, [token, selectedManagedToken, isTeacherPreview]);

  // Smooth 1-second local countdown timer while exam is active
  useEffect(() => {
    if (!hasStarted || isExamCompleted || isWaitingRoom || isPermanentlyBlocked) return;
    const timer = setInterval(() => {
      setRemainingSec((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [hasStarted, isExamCompleted, isWaitingRoom, isPermanentlyBlocked]);

  // Questions to display: match room or selectedManagedToken or fallbackExamConfig title/subject/googleFormUrl with defaultPackages
  const activePackage = useMemo(() => {
    const targetTitle = String(
      room?.title || selectedManagedToken?.quizTitle || fallbackExamConfig?.title || ''
    )
      .trim()
      .toLowerCase();
    const targetSubject = String(
      room?.subject || selectedManagedToken?.subject || fallbackExamConfig?.subject || ''
    )
      .trim()
      .toLowerCase();
    const targetFormUrl = String(
      room
        ? room.googleFormUrl || ''
        : selectedManagedToken
          ? selectedManagedToken.googleFormUrl || ''
          : fallbackExamConfig?.googleFormUrl || ''
    ).trim();
    return (
      (targetFormUrl
        ? defaultPackages.find((p) => p?.googleFormUrl && p.googleFormUrl === targetFormUrl)
        : undefined) ||
      (targetTitle ? defaultPackages.find((p) => String(p?.title || '').toLowerCase() === targetTitle) : undefined) ||
      (targetSubject ? defaultPackages.find((p) => String(p?.title || '').toLowerCase() === targetSubject) : undefined) ||
      (targetSubject ? defaultPackages.find((p) => String(p?.subject || '').toLowerCase() === targetSubject) : undefined) ||
      (targetSubject ? defaultPackages.find((p) => String(p?.subject || '').toLowerCase().includes(targetSubject)) : undefined) ||
      (!targetTitle || targetTitle === 'ujian cbt' ? defaultPackages[0] : undefined)
    );
  }, [
    defaultPackages,
    room,
    selectedManagedToken,
    fallbackExamConfig?.title,
    fallbackExamConfig?.subject,
    fallbackExamConfig?.googleFormUrl,
  ]);

  const questions: QuestionItem[] = useMemo(() => {
    if (activePackage?.questions && activePackage.questions.length > 0) {
      return activePackage.questions;
    }
    if (liveQuestions.length === 0) return [];
    const cleanTok = String(token || '').trim().toUpperCase();
    const matchedByExam = cleanTok
      ? liveQuestions.filter((q) => String(q.examId || '').toUpperCase() === cleanTok)
      : [];
    const sourceList = matchedByExam.length > 0 ? matchedByExam : liveQuestions;
    return sourceList.map((lq) => ({
      id: lq.questionId,
      number: lq.number,
      type: lq.type,
      stimulus: lq.stimulus || '',
      question: lq.question,
      options: lq.options || [],
      ...(lq.categoryLabels ? { categoryLabels: lq.categoryLabels } : {}),
      ...(lq.statements ? { statements: lq.statements } : {}),
      correctAnswer: lq.correctAnswer,
      explanation: lq.explanation || '',
      cognitiveLevel: lq.cognitiveLevel || 'C2',
      points: lq.points || 10,
    }));
  }, [activePackage, liveQuestions, token]);

  // Hydrate previously saved live answers from Cloud Firestore for the active UID & exam
  useEffect(() => {
    if (!hasStarted || liveAnswers.length === 0 || questions.length === 0) return;
    const cleanExam = String(token || 'CBT_LIVE').trim().toUpperCase();
    setAnswers((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const q of questions) {
        if (next[q.number] !== undefined && next[q.number] !== '') continue;
        const altId = activePackage ? normalizeQuestionDocId(`${activePackage.id}_${q.id}`) : q.id;
        const matched = liveAnswers.find(
          (a) =>
            (a.examId.toUpperCase() === cleanExam || cleanExam === 'CBT_LIVE') &&
            (a.questionId === q.id || a.questionId === altId)
        );
        if (matched && matched.selectedAnswer) {
          next[q.number] = matched.selectedAnswer;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [hasStarted, liveAnswers, questions, token, activePackage]);

  const activeExamId = String(token || activePackage?.batchCode || 'CBT_LIVE').trim().toUpperCase() || 'CBT_LIVE';
  const activeStudentCode = (formAbsen || studentNisn || authUid?.slice(0, 10) || 'ANON').trim();

  const persistLiveAnswerNow = React.useCallback(
    (qId: string, selectedAnswer: string) => {
      void submitLiveAnswer({
        examId: activeExamId,
        studentCode: activeStudentCode,
        questionId: qId,
        selectedAnswer,
      }).then((res) => {
        if (res.success) {
          setCloudSyncWarning(null);
        } else if (res.message) {
          setCloudSyncWarning(res.message);
        }
      });
    },
    [submitLiveAnswer, activeExamId, activeStudentCode]
  );

  const persistLiveAnswerDebounced = React.useCallback(
    (qId: string, selectedAnswer: string) => {
      if (textAnswerDebounceRef.current[qId]) {
        clearTimeout(textAnswerDebounceRef.current[qId]);
      }
      textAnswerDebounceRef.current[qId] = setTimeout(() => {
        persistLiveAnswerNow(qId, selectedAnswer);
      }, 450);
    },
    [persistLiveAnswerNow]
  );

  const embeddedGoogleFormUrl = useMemo(() => {
    const canRevealExamForm =
      isTeacherPreview || hasStarted || Boolean(getStudentExamSessionToken());
    if (!canRevealExamForm) {
      return '';
    }
    if (room?.googleFormUrl) {
      return normalizeGoogleFormEmbedUrl(room.googleFormUrl);
    }
    if (isTeacherPreview && selectedManagedToken?.googleFormUrl) {
      return normalizeGoogleFormEmbedUrl(selectedManagedToken.googleFormUrl);
    }
    if (isTeacherPreview) {
      return (
        normalizeGoogleFormEmbedUrl(fallbackExamConfig?.googleFormUrl) ||
        normalizeGoogleFormEmbedUrl(activePackage?.googleFormUrl)
      );
    }
    return '';
  }, [
    isTeacherPreview,
    hasStarted,
    room,
    selectedManagedToken,
    fallbackExamConfig?.googleFormUrl,
    activePackage?.googleFormUrl,
  ]);

  // Automatic check whether this Device ID / link has already completed this exam
  useEffect(() => {
    if (isTeacherPreview || hasStarted || isExamCompleted) return;
    const rawFormUrl =
      room?.googleFormUrl || fallbackExamConfig?.googleFormUrl || activePackage?.googleFormUrl || '';

    const localLock = findLocalExamLock({
      token,
      googleFormUrl: rawFormUrl,
      deviceId,
      nisn: studentNisn,
    });
    if (localLock) {
      setAlreadyCompletedLock({
        deviceId: localLock.deviceId || deviceId,
        studentName: localLock.studentName,
      });
    }

    const cleanToken = String(token || '').trim().toUpperCase();
    let cancelled = false;
    const checkServerDevice = async () => {
      try {
        const params = new URLSearchParams({
          deviceId,
          nisn: studentNisn || '',
          googleFormUrl: rawFormUrl,
          localCompletedAt: localLock ? String(localLock.completedAt || 0) : '0',
        });
        const res = await fetch(`/api/rooms/${encodeURIComponent(cleanToken)}/check-device?${params.toString()}`);
        if (!res.ok) return;
        const data = await parseResponseJsonSafe(res);
        if (cancelled || !data) return;
        if (data?.unlockedByTeacher) {
          clearLocalExamLock({ token: cleanToken, googleFormUrl: rawFormUrl, deviceId });
          setAlreadyCompletedLock(null);
        } else if (data?.success && data.locked) {
          setAlreadyCompletedLock({
            deviceId: data.lockInfo?.deviceId || deviceId,
            studentName: data.lockInfo?.studentName,
          });
        } else if (!localLock) {
          setAlreadyCompletedLock(null);
        }
      } catch {
        // Ignore offline check error
      }
    };
    if (cleanToken && deviceId) {
      checkServerDevice();
    }
    return () => {
      cancelled = true;
    };
  }, [
    token,
    deviceId,
    studentNisn,
    room?.googleFormUrl,
    fallbackExamConfig?.googleFormUrl,
    activePackage?.googleFormUrl,
    isTeacherPreview,
    hasStarted,
    isExamCompleted,
  ]);

  // Register Violation Helper
  const reportViolation = async (type: 'Pindah Tab' | 'Keluar Fullscreen' | 'Split Screen / Resize' | 'Aplikasi Mengambang' | 'Kombinasi Tombol Dilarang') => {
    if (!hasStarted || isExamCompleted || isPenaltyActive || isPermanentlyBlocked) return;

    const nextCount = violationsCount + 1;
    setViolationsCount(nextCount);
    setPenaltyReason(type);
    setIsPenaltyActive(true);
    setPenaltySecondsRemaining(10);

    const maxLimit = room?.maxViolations || selectedManagedToken?.maxViolations || fallbackExamConfig?.maxViolations || 3;
    if (nextCount >= maxLimit) {
      setIsPermanentlyBlocked(true);
    }

    const cleanToken = String(token || '').trim().toUpperCase();

    onRecordViolation?.({
      id: 'viol-' + Date.now(),
      studentId: studentIdRef.current,
      studentName: studentName.trim() || 'Siswa CBT',
      nisn: studentNisn.trim() || '-',
      kelas: studentKelas.trim() || '-',
      token: cleanToken || '-',
      timestamp: Date.now(),
      type,
      penaltySeconds: 10,
    });

    if (!cleanToken) return;

    try {
      const devMeta = getDeviceSystemMeta();
      await fetch(`/api/rooms/${encodeURIComponent(cleanToken)}/student-sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          studentId: studentIdRef.current,
          name: studentName,
          nisn: studentNisn,
          kelas: studentKelas,
          deviceId: deviceId || devMeta.deviceId,
          deviceType: deviceType || devMeta.deviceType,
          osName: devMeta.osName,
          browserName: devMeta.browserName,
          screenResolution: devMeta.screenResolution,
          newViolation: {
            type,
            penaltySeconds: 10,
          },
        }),
      });
    } catch (e) {
      console.error(e);
    }
  };

  // Fullscreen, Visibility, Resize Detection Listeners
  useEffect(() => {
    if (!hasStarted || isExamCompleted) return;

    // 1. Fullscreen Change
    const handleFullscreenChange = () => {
      if (!document.fullscreenElement && hasStarted && !isPenaltyActive && !isPermanentlyBlocked) {
        reportViolation('Keluar Fullscreen');
      }
    };

    // 2. Tab Switch / Window Hidden
    const handleVisibilityChange = () => {
      if (document.hidden && hasStarted && !isPenaltyActive && !isPermanentlyBlocked) {
        reportViolation('Pindah Tab');
      }
    };

    // 3. Window Blur (bypassed so interacting with embedded Google Form iframe is not penalized)
    const handleWindowBlur = () => {
      // Intentionally empty to prevent false-positive violation when clicking inside iframe
    };

    // 4. Split Screen / Resize Detection
    const handleWindowResize = () => {
      const currentWidth = window.innerWidth;
      // If width shrinks by > 20% suddenly
      if (lastWindowWidthRef.current - currentWidth > 220) {
        reportViolation('Split Screen / Resize');
      }
      lastWindowWidthRef.current = currentWidth;
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('resize', handleWindowResize);

    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('resize', handleWindowResize);
    };
  }, [hasStarted, isExamCompleted, isPenaltyActive, isPermanentlyBlocked, violationsCount]);

  // Penalty 10s Countdown
  useEffect(() => {
    if (!isPenaltyActive) return;
    if (penaltySecondsRemaining <= 0) {
      return;
    }

    const timer = setInterval(() => {
      setPenaltySecondsRemaining((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [isPenaltyActive, penaltySecondsRemaining]);

  // Periodic Heartbeat Sync with Teacher Server (runs only when teacher preview or verified 7-digit Express session exists)
  useEffect(() => {
    const cleanToken = String(token || '').trim().toUpperCase();
    if (
      !hasStarted ||
      isExamCompleted ||
      !cleanToken ||
      (!isTeacherPreview && !hasStudentServerSessionRef.current)
    ) {
      return;
    }

    const interval = setInterval(async () => {
      try {
        const devMeta = getDeviceSystemMeta();
        const res = await fetch(`/api/rooms/${encodeURIComponent(cleanToken)}/student-sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            studentId: studentIdRef.current,
            name: studentName,
            nisn: studentNisn,
            kelas: studentKelas,
            deviceId: deviceId || devMeta.deviceId,
            deviceType: deviceType || devMeta.deviceType,
            osName: devMeta.osName,
            browserName: devMeta.browserName,
            screenResolution: devMeta.screenResolution,
            currentQuestionIndex: currentQIndex + 1,
          }),
        });
        const data = await parseResponseJsonSafe(res);
        if (!res.ok) {
          if ((res.status === 410 || res.status === 423) && (data?.paused || data?.expired || data?.disabled)) {
            setHasStarted(false);
            setRoomStatusError(data.expired ? 'expired' : 'paused');
            setRoomStatusMessage(data.message || 'Sesi ujian dihentikan oleh pengawas.');
            if (document.fullscreenElement) {
              document.exitFullscreen().catch(() => {});
            }
          }
          return;
        }
        if (data?.success) {
          if (data.roomRemainingSeconds !== undefined) {
            setRemainingSec(Math.max(0, Number(data.roomRemainingSeconds) || 0));
          }
          if (data.warningMessage) {
            setIncomingTeacherWarning(data.warningMessage);
          }
          // Teacher unblocked student
          if (data.isBlocked === false && isPermanentlyBlocked) {
            setIsPermanentlyBlocked(false);
            setIsPenaltyActive(false);
            setViolationsCount(0);
          }
          // Waiting room unlocked by teacher
          if (data.isExamStarted && isWaitingRoom) {
            setIsWaitingRoom(false);
          }
        }
      } catch (e) {
        console.error(e);
      }
    }, 3000);

    return () => clearInterval(interval);
  }, [hasStarted, isExamCompleted, token, studentName, studentNisn, studentKelas, currentQIndex, isPermanentlyBlocked, isWaitingRoom]);

  const [loginError, setLoginError] = useState<string | null>(null);

  // Start Exam Handler with Fullscreen Lock & Device ID Check
  const handleStartExam = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    const cleanToken = String(
      token || initialToken || activeTokenOptions[0]?.token || (liveQuestions.length > 0 || questions.length > 0 ? 'CBT_LIVE' : '')
    )
      .trim()
      .toUpperCase();
    if (!cleanToken) {
      setLoginError('Belum ada token ujian atau paket soal aktif. Silakan buat/pilih soal terlebih dahulu.');
      return;
    }

    const effectiveName = studentName.trim() || (isTeacherPreview ? `Simulasi (${guruName})` : '');
    const effectiveNisn = studentNisn.trim() || (isTeacherPreview ? 'PREVIEW' : authUid ? authUid.slice(0, 8).toUpperCase() : '');

    if (!isTeacherPreview && !effectiveName) {
      setLoginError('Harap isi Nama Lengkap Anda terlebih dahulu sebelum memulai ujian.');
      return;
    }

    if (!studentName.trim() && effectiveName) {
      setStudentName(effectiveName);
    }
    if (!studentNisn.trim() && effectiveNisn) {
      setStudentNisn(effectiveNisn);
    }

    const enteredAccessCode = accessCodeDigits.map((d) => d.trim()).join('');
    if (!isTeacherPreview && enteredAccessCode.length > 0) {
      if (!/^\d{7}$/.test(enteredAccessCode)) {
        setLoginError('Harap lengkapi seluruh 7 angka kode akses ujian.');
        const firstEmptyIdx = accessCodeDigits.findIndex((d) => !/^\d$/.test(d));
        accessCodeInputRefs.current[firstEmptyIdx >= 0 ? firstEmptyIdx : 0]?.focus();
        return;
      }

      try {
        const currentDeviceId = deviceId || getDeviceSystemMeta().deviceId;
        const verifyRes = await fetch('/api/portal/participants/verify-access', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            nisn: effectiveNisn,
            name: effectiveName,
            accessCode: enteredAccessCode,
            token: cleanToken,
            deviceId: currentDeviceId,
          }),
        });
        const verifyData = await parseResponseJsonSafe(verifyRes);
        if (!verifyRes.ok || !verifyData?.verified) {
          setLoginError(
            verifyData?.message ||
              'Kode akses 7 angka tidak valid atau tidak sesuai dengan data Peserta Ujian.'
          );
          return;
        }
        if (verifyData?.studentSessionToken) {
          hasStudentServerSessionRef.current = true;
          setStudentExamSessionToken(verifyData.studentSessionToken);
        }
      } catch {
        setLoginError('Login belum dapat diverifikasi oleh server. Periksa koneksi jaringan Anda.');
        return;
      }
    }

    let resolvedRoom = room;
    const matchedLocal =
      availableTokens.find((t) => String(t?.token || '').toUpperCase() === cleanToken) ||
      liveExams.find((t) => String(t?.token || '').toUpperCase() === cleanToken);
    if (!isTeacherPreview) {
      try {
        const roomRes = await fetch(`/api/rooms/${encodeURIComponent(cleanToken)}`, {
          credentials: 'include',
        });
        const roomData = await parseResponseJsonSafe(roomRes);
        if (!roomRes.ok || !roomData?.success || !roomData?.room) {
          setLoginError(
            roomData?.message ||
              `Kode token "${cleanToken}" tidak ditemukan, sedang dijeda, atau telah kedaluwarsa.`
          );
          return;
        }
        resolvedRoom = roomData.room;
        setRoom(roomData.room);

        if (roomData.room?.participantRegistryRequired && !roomData.room?.hasRegistry) {
          setLoginError(
            'Daftar peserta ujian belum tersedia. Hubungi Admin atau Pengawas sekolah untuk mengunggah daftar peserta.'
          );
          return;
        }
        const mustVerifyCode = Boolean(
          roomData.room?.requiresAccessCode ?? !roomData.room?.openExamModeEnabled
        );
        if (
          mustVerifyCode &&
          !hasStudentServerSessionRef.current &&
          !getStudentExamSessionToken() &&
          !/^\d{7}$/.test(enteredAccessCode)
        ) {
          setLoginError('Harap masukkan 7 angka kode akses ujian dari daftar peserta atau Admin.');
          accessCodeInputRefs.current[0]?.focus();
          return;
        }
      } catch {
        setLoginError(
          'Login belum dapat diverifikasi oleh server. Periksa koneksi jaringan/server Anda lalu coba lagi.'
        );
        return;
      }

      if (!hasStudentServerSessionRef.current && !getStudentExamSessionToken()) {
        try {
          const devMeta = getDeviceSystemMeta();
          const loginRes = await fetch('/api/student-login', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: effectiveName,
              nisn: effectiveNisn,
              kelas: studentKelas.trim() || '-',
              token: cleanToken,
              accessCode: enteredAccessCode,
              deviceId: deviceId || devMeta.deviceId,
              deviceType: deviceType || devMeta.deviceType,
              osName: devMeta.osName,
              browserName: devMeta.browserName,
              screenResolution: devMeta.screenResolution,
            }),
          });
          const loginData = await parseResponseJsonSafe(loginRes);
          if (
            !loginRes.ok ||
            !loginData?.success ||
            typeof loginData?.studentSessionToken !== 'string' ||
            !loginData.studentSessionToken.trim()
          ) {
            setLoginError(
              loginData?.message ||
                'Verifikasi sesi peserta ditolak server. Periksa NISN, nama, token, dan kode akses.'
            );
            return;
          }
          hasStudentServerSessionRef.current = true;
          setStudentExamSessionToken(loginData.studentSessionToken.trim());
          if (loginData?.room) {
            resolvedRoom = loginData.room;
            setRoom(loginData.room);
          }
        } catch {
          setLoginError(
            'Login belum dapat diverifikasi oleh server. Periksa koneksi jaringan/server Anda lalu coba lagi.'
          );
          return;
        }
      } else {
        hasStudentServerSessionRef.current = true;
      }
    } else if (!resolvedRoom && matchedLocal) {
      const dur = Number.isFinite(Number(matchedLocal.durationMinutes))
        ? Math.max(0, Number(matchedLocal.durationMinutes))
        : 90;
      resolvedRoom = {
        token: cleanToken,
        title: matchedLocal.quizTitle || 'Ujian CBT',
        subject: matchedLocal.subject || 'Umum',
        grade: matchedLocal.grade || 'SMP',
        totalQuestions: matchedLocal.totalQuestions ?? 0,
        durationMinutes: dur,
        remainingSeconds: dur * 60,
        maxViolations: Math.max(1, Number(matchedLocal.maxViolations) || 3),
        waitingRoomEnabled: Boolean(matchedLocal.waitingRoomEnabled),
        isExamStarted: matchedLocal.isExamStarted !== false,
        isActive: matchedLocal.isActive !== false,
        googleFormUrl: matchedLocal.googleFormUrl || '',
        googleFormEditUrl: matchedLocal.googleFormEditUrl || '',
        driveFolderUrl: matchedLocal.driveFolderUrl || 'https://drive.google.com',
        expiryMode: matchedLocal.expiryDateTime ? 'datetime' : 'jp',
        expiryDateTime: matchedLocal.expiryDateTime || undefined,
      };
      setRoom(resolvedRoom);
    }

    const rawFormUrl =
      resolvedRoom !== null
        ? resolvedRoom.googleFormUrl || ''
        : matchedLocal !== undefined
          ? matchedLocal.googleFormUrl || ''
          : fallbackExamConfig?.googleFormUrl || activePackage?.googleFormUrl || '';

    if (!isTeacherPreview) {
      const localLock = findLocalExamLock({
        token: cleanToken,
        googleFormUrl: rawFormUrl,
        deviceId,
        nisn: studentNisn,
      });
      if (localLock) {
        setAlreadyCompletedLock({
          deviceId: localLock.deviceId || deviceId,
          studentName: localLock.studentName,
        });
        return;
      }

      try {
        const params = new URLSearchParams({
          deviceId,
          nisn: studentNisn.trim(),
          googleFormUrl: rawFormUrl,
        });
        const checkRes = await fetch(
          `/api/rooms/${encodeURIComponent(cleanToken)}/check-device?${params.toString()}`,
          { credentials: 'include' }
        );
        if (checkRes.ok) {
          const checkData = await parseResponseJsonSafe(checkRes);
          if (checkData?.success && checkData.locked) {
            setAlreadyCompletedLock({
              deviceId: checkData.lockInfo?.deviceId || deviceId,
              studentName: checkData.lockInfo?.studentName,
            });
            return;
          }
        }
      } catch {
        // Proceed if transient check fails; student-sync enforces server session
      }
    }

    // Check waiting room
    if (resolvedRoom?.waitingRoomEnabled && !resolvedRoom.isExamStarted) {
      setIsWaitingRoom(true);
    }

    // Request Fullscreen
    try {
      if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      }
    } catch (err) {
      console.warn('Fullscreen request bypassed or denied:', err);
    }

    setToken(cleanToken);
    setFormAbsen(effectiveNisn);
    setFormNama(effectiveName);
    setFormKelas(studentKelas.trim() || 'VII-A');
    setFormSection(1);
    attemptIdempotencyKeyRef.current = null;
    setSubmitError(null);
    setHasStarted(true);
    lastWindowWidthRef.current = window.innerWidth;

    // Initial sync with Device ID (only when verified Express session or teacher preview is active)
    if (isTeacherPreview || hasStudentServerSessionRef.current) {
      try {
        const devMeta = getDeviceSystemMeta();
        const syncRes = await fetch(`/api/rooms/${encodeURIComponent(cleanToken)}/student-sync`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            studentId: studentIdRef.current,
            name: effectiveName,
            nisn: effectiveNisn,
            kelas: studentKelas,
            deviceId: deviceId || devMeta.deviceId,
            deviceType: deviceType || devMeta.deviceType,
            osName: devMeta.osName,
            browserName: devMeta.browserName,
            screenResolution: devMeta.screenResolution,
            googleFormUrl: rawFormUrl,
            bypassDeviceLock: isTeacherPreview,
            status: resolvedRoom?.waitingRoomEnabled && !resolvedRoom?.isExamStarted ? 'ruang_tunggu' : 'mengerjakan',
          }),
        });
        const syncData = await parseResponseJsonSafe(syncRes);
        if (syncRes.ok && syncData?.room) {
          setRoom(syncData.room);
        }
        if (!syncRes.ok) {
          if (!isTeacherPreview || syncRes.status === 401 || syncRes.status === 403 || syncRes.status === 410 || syncRes.status === 423) {
            setHasStarted(false);
            setLoginError(syncData?.message || 'Gagal memulai sesi ujian terverifikasi di server.');
            if (document.fullscreenElement) {
              document.exitFullscreen().catch(() => {});
            }
          }
        } else if (syncData?.alreadyCompleted && !isTeacherPreview) {
          setHasStarted(false);
          setAlreadyCompletedLock({
            deviceId: syncData.lockInfo?.deviceId || deviceId,
            studentName: syncData.lockInfo?.studentName,
          });
          if (document.fullscreenElement) {
            document.exitFullscreen().catch(() => {});
          }
        }
      } catch {
        if (!isTeacherPreview) {
          setHasStarted(false);
          setLoginError('Sesi ujian belum dapat diverifikasi oleh server. Periksa koneksi Anda.');
          if (document.fullscreenElement) {
            document.exitFullscreen().catch(() => {});
          }
        }
      }
    }
  };

  // Resume from 10s penalty
  const handleResumeFromPenalty = async () => {
    if (penaltySecondsRemaining > 0) return;
    try {
      if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      }
    } catch (e) {}
    setIsPenaltyActive(false);
  };

  // Submit Exam
  const handleSubmitExam = () => {
    setSubmitError(null);
    setShowSubmitModal(true);
  };

  const executeSubmitExam = async () => {
    if (isSubmitting) return;
    setSubmitError(null);
    setIsSubmitting(true);

    const isGoogleFormMode = Boolean(embeddedGoogleFormUrl);
    if (!isGoogleFormMode && !isTeacherPreview && questions.length === 0) {
      setSubmitError(
        'Belum ada butir soal resmi yang termuat untuk sesi ujian ini. Hubungi pengawas atau muat ulang halaman.'
      );
      setShowSubmitModal(true);
      setIsSubmitting(false);
      return;
    }

    const answersByKey: Record<string, string> = {};
    const questionIdList: string[] = [];
    let previewTotalPoints = 0;
    let previewEarnedPoints = 0;

    questions.forEach((q) => {
      const qPts = Number(q.points) || 10;
      const ansVal = answers[q.number] || '';
      if (isTeacherPreview) {
        previewTotalPoints += qPts;
        previewEarnedPoints += scoreQuestionItem(q, ansVal);
      }

      const alreadyPrefixed =
        activePackage &&
        (q.id.startsWith(`${activePackage.id}_`) || q.id === normalizeQuestionDocId(q.id) && !activePackage.questions?.some((pq) => pq.id === q.id));
      const altId =
        activePackage && !alreadyPrefixed
          ? normalizeQuestionDocId(`${activePackage.id}_${q.id}`)
          : q.id;
      questionIdList.push(q.id);
      if (altId !== q.id) questionIdList.push(altId);
      answersByKey[q.id] = ansVal;
      answersByKey[altId] = ansVal;
      answersByKey[String(q.number)] = ansVal;
    });

    if (!attemptIdempotencyKeyRef.current) {
      attemptIdempotencyKeyRef.current = `idem_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    }
    const idempotencyKey = attemptIdempotencyKeyRef.current;

    const cleanToken = String(token || 'CBT_LIVE').trim().toUpperCase() || 'CBT_LIVE';
    const rawFormUrl =
      room?.googleFormUrl || fallbackExamConfig?.googleFormUrl || activePackage?.googleFormUrl || '';
    const resolvedName = formNama.trim() || studentName.trim() || 'Peserta CBT';
    const resolvedNisn = formAbsen.trim() || studentNisn.trim() || authUid?.slice(0, 8) || '-';
    const resolvedKelas = formKelas.trim() || studentKelas.trim() || '-';

    let finalScore = isTeacherPreview ? previewEarnedPoints : 0;
    let finalMaxScore = isTeacherPreview ? previewTotalPoints : 100;
    let finalPercentage =
      isTeacherPreview && previewTotalPoints > 0
        ? Math.round((previewEarnedPoints / previewTotalPoints) * 100)
        : 0;
    let gradedServerResult: Awaited<ReturnType<typeof saveLiveExamResult>>['result'];

    // Authoritative server-side grading (mandatory for non-preview CBT)
    try {
      const serverSaveRes = await saveLiveExamResult({
        examId: cleanToken,
        studentCode: resolvedNisn,
        studentName: resolvedName,
        kelas: resolvedKelas,
        answers: answersByKey,
        questionIds: questionIdList,
        violations: violationsCount,
        isGoogleFormSubmission: isGoogleFormMode,
        googleFormUrl: rawFormUrl,
        idempotencyKey,
      });

      if (!serverSaveRes.success || !serverSaveRes.result) {
        if (!isTeacherPreview && !isGoogleFormMode) {
          setSubmitError(
            serverSaveRes.message ||
              'Penilaian server-side gagal diproses. Pastikan kunci jawaban lengkap lalu klik Coba Kirim Ulang.'
          );
          setShowSubmitModal(true);
          setIsSubmitting(false);
          return;
        }
        if (serverSaveRes.message) {
          setCloudSyncWarning(serverSaveRes.message);
        }
      } else {
        setCloudSyncWarning(null);
        gradedServerResult = serverSaveRes.result;
        if (!isGoogleFormMode && (serverSaveRes.result.totalQuestions > 0 || !isTeacherPreview)) {
          finalScore = serverSaveRes.result.score;
          finalMaxScore = serverSaveRes.result.maxScore;
          finalPercentage = serverSaveRes.result.percentage;
        }
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Koneksi ke server penilaian terputus. Silakan coba kirim ulang.';
      if (!isTeacherPreview && !isGoogleFormMode) {
        setSubmitError(msg);
        setShowSubmitModal(true);
        setIsSubmitting(false);
        return;
      }
      setCloudSyncWarning(msg);
    }

    setShowSubmitModal(false);

    if (!isTeacherPreview && cleanToken) {
      saveLocalExamLock({
        token: cleanToken,
        googleFormUrl: rawFormUrl,
        deviceId,
        nisn: resolvedNisn,
        studentName: resolvedName,
        completedAt: Date.now(),
      });
    }

    if (!isTeacherPreview && !isGoogleFormMode && gradedServerResult) {
      onRecordScore?.({
        id: gradedServerResult.resultId || `sc_${Date.now()}`,
        uid: gradedServerResult.uid,
        studentName: gradedServerResult.studentName || resolvedName,
        nisn: gradedServerResult.studentCode || resolvedNisn,
        kelas: gradedServerResult.kelas || resolvedKelas,
        token: cleanToken || '-',
        score: finalScore,
        maxScore: finalMaxScore,
        percentage: finalPercentage,
        statusKetuntasan: gradedServerResult.statusKetuntasan || (finalPercentage >= 75 ? 'Tuntas' : 'Belum Tuntas'),
        submittedAt: new Date().toLocaleString('id-ID', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        }),
        submittedTimestamp: Date.now(),
        violations: violationsCount,
        attemptNumber: gradedServerResult.attemptNumber || 1,
        attemptId: gradedServerResult.attemptId,
        idempotencyKey: gradedServerResult.idempotencyKey || idempotencyKey,
        gradedOnServer: true,
        gradingSignature: gradedServerResult.gradingSignature,
      });
    }

    if (cleanToken && (isTeacherPreview || hasStudentServerSessionRef.current)) {
      try {
        const devMeta = getDeviceSystemMeta();
        const syncHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
        const stTok = getStudentExamSessionToken();
        if (stTok) syncHeaders['X-Student-Session'] = stTok;
        await fetch(`/api/rooms/${encodeURIComponent(cleanToken)}/student-sync`, {
          method: 'POST',
          credentials: 'include',
          headers: syncHeaders,
          body: JSON.stringify({
            studentId: studentIdRef.current,
            name: resolvedName,
            nisn: resolvedNisn,
            kelas: resolvedKelas,
            deviceId: deviceId || devMeta.deviceId,
            deviceType: deviceType || devMeta.deviceType,
            osName: devMeta.osName,
            browserName: devMeta.browserName,
            screenResolution: devMeta.screenResolution,
            googleFormUrl: rawFormUrl,
            bypassDeviceLock: isTeacherPreview,
            status: 'selesai',
            ...(isTeacherPreview && !isGoogleFormMode
              ? { score: finalScore, totalScore: finalMaxScore }
              : {}),
          }),
        });
      } catch (e) {
        console.error(e);
      }
    }

    attemptIdempotencyKeyRef.current = null;
    setExamResult({
      score: finalScore,
      maxScore: finalMaxScore,
      percentage: finalPercentage,
      isGoogleFormSubmission: isGoogleFormMode,
    });
    setIsExamCompleted(true);
    setIsSubmitting(false);

    // Exit fullscreen if desired
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  };

  const formatSeconds = (sec: number) => {
    const hours = Math.floor(sec / 3600);
    const minutes = Math.floor((sec % 3600) / 60);
    const seconds = sec % 60;
    return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
  };

  // 0. Device & Identity Lock Screen ("UJIAN SUDAH SELESAI")
  if (!isTeacherPreview && alreadyCompletedLock && !isExamCompleted) {
    return (
      <div className="min-h-screen bg-[#0b1324] text-white flex flex-col justify-center items-center p-6 text-center select-none">
        <div className="max-w-lg w-full flex flex-col items-center space-y-5">
          <div className="w-20 h-20 rounded-full border-[4.5px] border-emerald-400 flex items-center justify-center text-emerald-400 shadow-lg shadow-emerald-500/10">
            <CheckCircle2 className="w-11 h-11 stroke-[2.2]" />
          </div>

          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-wide text-emerald-400 uppercase">
            UJIAN SUDAH SELESAI
          </h1>

          <p className="text-sm sm:text-base text-slate-100 leading-relaxed max-w-md font-medium">
            Anda sudah menyelesaikan ujian ini sebelumnya. Token sudah dikunci untuk perangkat dan identitas ini.
          </p>

          <div className="pt-2 font-mono text-xs sm:text-sm text-slate-400 tracking-wide">
            Device ID: {alreadyCompletedLock.deviceId || deviceId}
          </div>

          {onLogout && (
            <div className="pt-4">
              <button
                type="button"
                onClick={onLogout}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-800/80 hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-300 hover:text-white transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Keluar / Ganti Akun</span>
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // 1. Entry Gate / Login Screen
  if (!hasStarted) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex flex-col justify-center items-center p-4">
        <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-2xl space-y-6">
          <div className="text-center space-y-2">
            <div className="w-12 h-12 rounded-xl bg-emerald-600/20 border border-emerald-500/40 text-emerald-400 flex items-center justify-center mx-auto">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <h1 className="text-xl font-bold tracking-tight text-white">
              Portal Ujian CBT Siswa (Secure Exam)
            </h1>
            <p className="text-xs text-slate-400">
              Sistem Ujian Aman Berbasis Cloud Firestore Live &amp; Anti-Curang
            </p>
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-950/70 border border-emerald-700/60 text-emerald-300 text-[10px] font-semibold">
              <Radio className="w-3 h-3 text-emerald-400" />
              <span>
                FIRESTORE {firebaseStatus.toUpperCase()} ·{' '}
                {isAnonymous && authUid ? `Anonim UID: ${authUid.slice(0, 8)}...` : 'Sesi Aktif'} · Soal Live: {liveQuestions.length}
              </span>
            </div>
            {!isTeacherPreview && initialStudentName && (
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-950/80 border border-indigo-700/60 text-indigo-300 text-[11px] font-medium mt-1">
                <UserCheck className="w-3.5 h-3.5 text-indigo-400" />
                <span>
                  Peserta Aktif: {initialStudentName}
                  {initialStudentKelas ? ` · Kelas ${initialStudentKelas}` : ''}
                </span>
              </div>
            )}
          </div>

          <form ref={entryFormRef} onSubmit={handleStartExam} className="space-y-4">
            {(loginError || (roomStatusError && roomStatusMessage)) && (
              <div className="p-3 rounded-lg bg-rose-950/80 border border-rose-800 text-rose-300 text-xs font-medium flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                <span>{loginError || roomStatusMessage}</span>
              </div>
            )}

            {!isTeacherPreview && !initialStudentName && (
              <div className="space-y-2.5 bg-slate-950/50 p-3.5 rounded-xl border border-slate-800/80">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Nama Lengkap *</label>
                    <input
                      type="text"
                      value={studentName}
                      onChange={(e) => setStudentName(e.target.value)}
                      placeholder="Contoh: Ahmad Fauzi"
                      className="w-full px-3 py-2 text-xs rounded-lg bg-slate-900 border border-slate-700 text-white placeholder:text-slate-500 focus:outline-hidden focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Kode Siswa / NISN</label>
                    <input
                      type="text"
                      value={studentNisn}
                      onChange={(e) => setStudentNisn(e.target.value)}
                      placeholder="Otomatis dari UID"
                      className="w-full px-3 py-2 text-xs rounded-lg bg-slate-900 border border-slate-700 text-white placeholder:text-slate-500 focus:outline-hidden focus:ring-1 focus:ring-emerald-500 font-mono"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Kelas</label>
                    <input
                      type="text"
                      value={studentKelas}
                      onChange={(e) => setStudentKelas(e.target.value)}
                      placeholder="VII-A"
                      className="w-full px-3 py-2 text-xs rounded-lg bg-slate-900 border border-slate-700 text-white placeholder:text-slate-500 focus:outline-hidden focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Token Ujian</label>
                    {activeTokenOptions.length > 0 ? (
                      <select
                        value={token}
                        onChange={(e) => setToken(e.target.value)}
                        className="w-full px-3 py-2 text-xs rounded-lg bg-slate-900 border border-slate-700 text-white focus:outline-hidden focus:ring-1 focus:ring-emerald-500 font-mono"
                      >
                        {activeTokenOptions.map((opt) => (
                          <option key={opt.token} value={opt.token}>
                            {opt.token} · {opt.quizTitle}
                          </option>
                        ))}
                        {liveQuestions.length > 0 && <option value="CBT_LIVE">CBT_LIVE · Soal Bersama</option>}
                      </select>
                    ) : (
                      <input
                        type="text"
                        value={token}
                        onChange={(e) => setToken(e.target.value.toUpperCase())}
                        placeholder="CBT_LIVE"
                        className="w-full px-3 py-2 text-xs rounded-lg bg-slate-900 border border-slate-700 text-white placeholder:text-slate-500 focus:outline-hidden focus:ring-1 focus:ring-emerald-500 font-mono uppercase"
                      />
                    )}
                  </div>
                </div>
              </div>
            )}

            {!isTeacherPreview && (
              <div className="pt-1 space-y-2 text-center">
                <div className="flex items-center justify-center gap-1.5 text-[11px] font-semibold text-slate-300">
                  <KeyRound className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Kode Akses Peserta 7 Angka</span>
                </div>
                <div
                  className="flex items-center justify-center gap-1.5 sm:gap-2"
                  onPaste={(e) => {
                    const pasted = e.clipboardData?.getData('text')?.replace(/\D/g, '') || '';
                    if (!pasted) return;
                    e.preventDefault();
                    handleAccessDigitChange(0, pasted);
                  }}
                >
                  {accessCodeDigits.map((digit, idx) => (
                    <input
                      key={idx}
                      ref={(el) => {
                        accessCodeInputRefs.current[idx] = el;
                      }}
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      maxLength={7}
                      value={digit}
                      aria-label={`Angka kode akses ke-${idx + 1}`}
                      placeholder="•"
                      onChange={(e) => handleAccessDigitChange(idx, e.target.value)}
                      onKeyDown={(e) => handleAccessDigitKeyDown(idx, e)}
                      onPaste={(e) => handleAccessDigitPaste(idx, e)}
                      onFocus={(e) => e.target.select()}
                      className={`w-9 h-11 sm:w-10 sm:h-11 text-center font-mono text-base font-bold rounded-lg border transition-all focus:outline-hidden focus:ring-2 focus:ring-emerald-500 ${
                        digit
                          ? 'bg-emerald-950/50 border-emerald-500/70 text-emerald-300'
                          : 'bg-slate-800/90 border-slate-700 text-white placeholder:text-slate-600'
                      }`}
                    />
                  ))}
                </div>
                <p className="text-[10px] text-slate-400">
                  Masukkan 7 angka kode akses sesuai kartu peserta (atau kode Mode Ujian Terbuka jika diaktifkan Admin Utama).
                </p>
              </div>
            )}

            {/* Rules Reminder */}
            <div className="bg-slate-950/70 p-3.5 rounded-xl border border-slate-800/90 text-[11px] text-slate-400 space-y-1.5 leading-relaxed">
              <div className="font-semibold text-amber-400 flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5" />
                <span>Ketentuan Integritas Ujian:</span>
              </div>
              <ul className="list-disc list-inside space-y-1 text-slate-300">
                <li>Layar akan otomatis terkunci ke <strong>Fullscreen (Layar Penuh)</strong>.</li>
                <li>Dilarang berpindah tab, membuka split screen, atau memperkecil browser.</li>
                <li>Setiap kecurangan memicu <strong>Penalti 10 Detik</strong> atau <strong>Blokir Permanen</strong>.</li>
              </ul>
            </div>

            <button
              type="submit"
              className="w-full py-3 px-4 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-semibold text-xs rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-lg"
            >
              <Maximize2 className="w-4 h-4" />
              Mulai Ujian Aman (Kunci Fullscreen)
            </button>
          </form>

          <div className="pt-2 border-t border-slate-800/70 space-y-2 text-center">
            <div className="flex items-center justify-center gap-1.5 text-[11px] font-mono text-slate-400">
              {deviceType === 'HP / Tablet' ? (
                <Smartphone className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              ) : (
                <Monitor className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              )}
              <span>{deviceType} · Device ID: {deviceId}</span>
            </div>

            <div className="flex items-center justify-center gap-4">
              {isTeacherPreview ? (
                <button
                  type="button"
                  onClick={onExitToTeacherDashboard}
                  className="text-xs text-slate-400 hover:text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Kembali ke Dashboard Guru
                </button>
              ) : onLogout ? (
                <button
                  type="button"
                  onClick={onLogout}
                  className="text-xs text-rose-400 hover:text-rose-300 font-medium flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg hover:bg-rose-950/50 transition-colors cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Logout Peserta
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onExitToTeacherDashboard}
                  className="text-xs text-slate-500 hover:text-slate-300 flex items-center justify-center gap-1 mx-auto cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Kembali ke Menu Utama
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 2. Waiting Room Screen
  if (isWaitingRoom) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex flex-col justify-center items-center p-6 text-center">
        <div className="max-w-md space-y-4">
          <div className="w-16 h-16 rounded-2xl bg-indigo-950/60 border border-indigo-500/40 text-indigo-400 flex items-center justify-center mx-auto animate-pulse">
            <Clock className="w-8 h-8" />
          </div>
          <h2 className="text-xl font-bold">Ruang Tunggu Ujian (Waiting Room)</h2>
          <p className="text-xs text-slate-400 leading-relaxed">
            Identitas Anda (<span className="text-white font-semibold">{studentName}</span> - {studentKelas}) telah tercatat. Harap menunggu pengawas kelas memulai ujian serentak.
          </p>
          <div className="p-3 bg-slate-900 border border-slate-800 rounded-xl text-xs font-mono text-emerald-400">
            Status: Menunggu Sinyal Pengawas...
          </div>
        </div>
      </div>
    );
  }

  // 3. Exam Finished Result Screen
  if (isExamCompleted && examResult) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex flex-col justify-center items-center p-6">
        <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-2xl text-center space-y-6">
          <div className="w-14 h-14 rounded-2xl bg-emerald-600/20 border border-emerald-500/40 text-emerald-400 flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-8 h-8" />
          </div>

          <div>
            <h2 className="text-xl font-bold text-white">Ujian Berhasil Dikumpulkan!</h2>
            <p className="text-xs text-slate-400 mt-1">
              Jawaban Anda telah tersimpan di sistem Soalpintar.ai & Google Forms.
            </p>
          </div>

          <div className="p-5 bg-slate-950/80 rounded-xl border border-slate-800 space-y-3">
            {examResult.isGoogleFormSubmission ? (
              <>
                <div className="text-xs text-slate-400 uppercase font-semibold">Sesi Google Form Selesai</div>
                <div className="text-sm text-emerald-400 font-semibold">
                  Formulir jawaban Anda telah dikirimkan.
                </div>
                <div className="text-xs text-slate-400 leading-relaxed">
                  Nilai ujian direkap oleh sistem Google Forms dan dapat ditinjau oleh guru melalui menu Rekap Nilai.
                </div>
              </>
            ) : examResult.maxScore === 0 ? (
              <>
                <div className="text-xs text-slate-400 uppercase font-semibold">Sesi Ujian Selesai</div>
                <div className="text-sm text-slate-300 font-medium">
                  Belum ada butir soal bernilai pada paket ini.
                </div>
              </>
            ) : (
              <>
                <div className="text-xs text-slate-400 uppercase font-semibold">Perolehan Nilai Kuis</div>
                <div className="text-4xl font-extrabold font-mono text-emerald-400">
                  {examResult.score} <span className="text-base text-slate-500">/ {examResult.maxScore}</span>
                </div>
                <div className="text-xs text-slate-300 font-medium">
                  Skor Persentase: {examResult.percentage}% · Status: {examResult.percentage >= 75 ? 'Tuntas (KKTP Tercapai)' : 'Perlu Remedial'}
                </div>
              </>
            )}
          </div>

          <div className="text-xs text-slate-400 space-y-1 text-left bg-slate-800/40 p-3 rounded-lg">
            <div>Siswa: <span className="text-white font-medium">{studentName}</span></div>
            <div>NISN: <span className="text-white font-mono">{studentNisn}</span></div>
            <div>Total Pelanggaran: <span className="text-white font-mono">{violationsCount}x</span></div>
          </div>

          {cloudSyncWarning && (
            <div className="p-3 rounded-xl bg-amber-950/60 border border-amber-700/70 text-amber-200 text-xs text-left flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span>Catatan sinkronisasi cloud: {cloudSyncWarning}</span>
            </div>
          )}

          {!isTeacherPreview && onLogout ? (
            <button
              type="button"
              onClick={onLogout}
              className="w-full py-2.5 px-4 bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/40 text-rose-300 text-xs font-semibold rounded-xl transition-colors cursor-pointer flex items-center justify-center gap-2"
            >
              <LogOut className="w-4 h-4" />
              <span>Selesai &amp; Logout Peserta</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onExitToTeacherDashboard}
              className="w-full py-2.5 px-4 bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer"
            >
              Selesai &amp; Keluar ke Menu Utama
            </button>
          )}
        </div>
      </div>
    );
  }

  const quizTitle = room?.title || selectedManagedToken?.quizTitle || activePackage?.title || 'Ujian CBT';
  const quizGrade = room?.grade || selectedManagedToken?.grade || activePackage?.grade || 'SMP';
  const quizIdLabel = activePackage?.batchCode || room?.token || String(token || '').trim().toUpperCase() || 'CBT';
  const safeGuruName = String(guruName || 'Apendi Mukdor, S.Pd.');
  const activeParticipantName = (formNama || studentName || initialStudentName || '').trim();
  const activeParticipantKelas = (formKelas || studentKelas || initialStudentKelas || '').trim();
  const teacherEmailHandle = safeGuruName
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 20) || 'guru';

  const handleFormNextSection = () => {
    const errors = {
      absen: !formAbsen.trim(),
      nama: !formNama.trim(),
      kelas: !formKelas.trim(),
    };
    setFormValidationErrors(errors);
    if (errors.absen || errors.nama || errors.kelas) return;
    setFormSection(2);
    mainScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleClearForm = () => {
    if (formSection === 1) {
      setFormAbsen('');
      setFormNama('');
      setFormKelas('');
      setFormValidationErrors({});
    } else {
      setAnswers({});
    }
  };

  return (
    <div className="h-screen w-screen bg-[#f0ebf8] text-slate-900 flex flex-col overflow-hidden select-none">
      {/* 4. Layar Penalti 10 Detik (Anti-Cheat Lock) */}
      {isPenaltyActive && !isPermanentlyBlocked && (
        <div className="fixed inset-0 z-50 bg-black/95 text-white flex flex-col items-center justify-center p-6 text-center backdrop-blur-md">
          <div className="max-w-md space-y-5 animate-bounce">
            <div className="w-16 h-16 rounded-2xl bg-rose-600/20 border border-rose-500 text-rose-500 flex items-center justify-center mx-auto">
              <ShieldAlert className="w-8 h-8" />
            </div>
            <div>
              <div className="text-xs uppercase font-extrabold tracking-widest text-rose-500">
                PERINGATAN SANKSI DISIPLIN CBT
              </div>
              <h2 className="text-2xl font-black mt-1">Layar Terkunci: 10 Detik</h2>
              <p className="text-xs text-slate-400 mt-2">
                Terdeteksi pelanggaran: <strong className="text-white">{penaltyReason}</strong>.
                Layar dibekukan selama 10 detik sebelum Anda diizinkan melanjutkan ujian.
              </p>
            </div>

            {/* Giant Countdown */}
            <div className="py-2">
              <div className="text-6xl font-black font-mono text-rose-500">
                {penaltySecondsRemaining}s
              </div>
              <div className="text-xs text-slate-500 mt-1">
                Pelanggaran ke-{violationsCount} dari {room?.maxViolations || selectedManagedToken?.maxViolations || 3}x batas toleransi.
              </div>
            </div>

            <button
              onClick={handleResumeFromPenalty}
              disabled={penaltySecondsRemaining > 0}
              className={`w-full py-3 px-4 rounded-xl text-xs font-bold transition-all ${
                penaltySecondsRemaining === 0
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer shadow-lg'
                  : 'bg-slate-800 text-slate-500 cursor-not-allowed'
              }`}
            >
              {penaltySecondsRemaining > 0
                ? `Tunggu ${penaltySecondsRemaining} detik...`
                : 'Saya Mengerti & Kembali ke Fullscreen Ujian'}
            </button>
          </div>
        </div>
      )}

      {/* 5. Layar Blokir Permanen */}
      {isPermanentlyBlocked && (
        <div className="fixed inset-0 z-50 bg-rose-950 text-white flex flex-col items-center justify-center p-6 text-center">
          <div className="max-w-md bg-rose-900/40 border border-rose-500/60 rounded-3xl p-8 space-y-4 shadow-2xl">
            <div className="w-16 h-16 rounded-2xl bg-rose-600 text-white flex items-center justify-center mx-auto">
              <ShieldAlert className="w-9 h-9" />
            </div>
            <h2 className="text-2xl font-black text-rose-100">UJIAN DIBLOKIR PERMANEN</h2>
            <p className="text-xs text-rose-200 leading-relaxed">
              Anda telah melampaui batas toleransi pelanggaran ({room?.maxViolations || selectedManagedToken?.maxViolations || 3}x).
              Seluruh rekam jejak kecurangan telah dikirimkan ke komputer pengawas.
            </p>
            <div className="p-3 bg-black/40 rounded-xl text-xs font-mono text-rose-300">
              Segera hubungi Pengawas Ujian di depan kelas untuk permohonan "Izinkan Ulang".
            </div>
            <div className="text-[11px] text-rose-400">
              Sistem sedang mendengarkan perintah unblock dari pengawas secara real-time...
            </div>
          </div>
        </div>
      )}

      {/* 6. Incoming Teacher Warning Banner */}
      {incomingTeacherWarning && (
        <div className="bg-amber-500 text-slate-950 px-4 py-2.5 text-xs font-bold flex items-center justify-between shadow-md z-40 shrink-0">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{incomingTeacherWarning}</span>
          </div>
          <button
            onClick={() => setIncomingTeacherWarning(null)}
            className="text-xs underline cursor-pointer ml-4 font-semibold"
          >
            Tutup
          </button>
        </div>
      )}

      {/* Top Navigation Bar of Exam Player */}
      <header className="h-14 md:h-16 bg-[#1a2336] border-b border-slate-800 px-4 md:px-6 flex items-center justify-between gap-4 shrink-0 shadow-md z-30">
        {/* Left Header Section */}
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-[#0e382c] border border-emerald-700/60 flex items-center justify-center shrink-0 text-emerald-400">
            <FileText className="w-4 h-4" />
          </div>

          <div className="flex flex-col min-w-0">
            <span className="text-[10px] text-emerald-300 font-bold uppercase tracking-wider leading-none truncate">
              {activeParticipantName
                ? `${activeParticipantName.toUpperCase()}${
                    activeParticipantKelas ? ` · KELAS ${activeParticipantKelas.toUpperCase()}` : ''
                  }`
                : !isTeacherPreview
                  ? 'PESERTA UJIAN'
                  : `GURU: ${safeGuruName.toUpperCase()}`}
            </span>
            <h2 className="text-sm font-bold text-white tracking-tight leading-snug truncate">
              {quizTitle}
            </h2>
          </div>

          {/* Blue Zoom Pill Button */}
          <button
            type="button"
            onClick={handleCycleZoom}
            className="ml-2 px-3 py-1.5 rounded-xl bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-xs font-bold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer active:scale-95 shrink-0"
            title="Ubah Ukuran Teks / Zoom"
          >
            <Search className="w-3.5 h-3.5" />
            <span>{zoomLevel}%</span>
          </button>
        </div>

        {/* Right Header Section */}
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="hidden sm:flex items-center gap-1.5 px-2.5 py-1.5 bg-[#131b2e] rounded-xl border border-slate-800/80 text-[11px] font-medium text-emerald-300">
            <Radio className="w-3 h-3 text-emerald-400 shrink-0" />
            <span>
              {dataSaveStatus === 'saving'
                ? 'Menyimpan...'
                : dataSaveStatus === 'error'
                ? 'Sync Error'
                : 'Firestore Live'}
            </span>
          </div>
          {/* Dark Pill Timer */}
          <div className="flex items-center gap-2 px-3.5 py-1.5 bg-[#131b2e] rounded-xl border border-slate-800/80 font-mono text-xs font-semibold text-slate-200 shadow-xs">
            <Clock className="w-3.5 h-3.5 text-amber-400" />
            <span className="tabular-nums">
              {room?.durationMinutes === 0 ? 'Bebas Waktu' : formatSeconds(remainingSec)}
            </span>
          </div>

          {/* Red Submit Button */}
          <button
            type="button"
            onClick={handleSubmitExam}
            className="px-4 py-1.5 bg-[#ef4444] hover:bg-[#dc2626] text-white text-xs font-bold rounded-xl transition-all shadow-md flex items-center gap-1.5 cursor-pointer active:scale-95 shrink-0"
          >
            <CheckSquare className="w-4 h-4" />
            <span>Selesai</span>
          </button>
        </div>
      </header>

      {/* Main Content Area: Full 100% Google Form View */}
      <main
        ref={mainScrollRef}
        className={`flex-1 w-full min-h-0 bg-[#f0ebf8] relative ${
          embeddedGoogleFormUrl ? 'overflow-hidden' : 'overflow-y-auto'
        }`}
      >
        {embeddedGoogleFormUrl ? (
          <div className="w-full h-full overflow-hidden">
            <div
              className="origin-top-left transition-transform duration-150"
              style={{
                transform: `scale(${zoomLevel / 100})`,
                width: `${(100 * 100) / zoomLevel}%`,
                height: `${(100 * 100) / zoomLevel}%`,
              }}
            >
              <iframe
                src={embeddedGoogleFormUrl}
                className="w-full h-full border-0 bg-[#f0ebf8]"
                title="Google Form Exam Sheet"
                allow="fullscreen"
                referrerPolicy="no-referrer-when-downgrade"
              />
            </div>
          </div>
        ) : (
          <div
            className="w-full min-h-full py-4 md:py-5 px-3 sm:px-4 relative flex flex-col items-center"
            style={{ zoom: zoomLevel / 100 }}
          >
            <div className="w-full max-w-[640px] space-y-3 pb-10">
              {/* Google Form Top Header Card */}
              <div className="bg-white rounded-lg border border-[#dadce0] overflow-hidden shadow-[0_1px_2px_rgba(60,64,67,0.08)]">
                <div className="h-[10px] w-full bg-[#673ab7]" />
                <div className="px-6 pt-5 pb-4 space-y-3">
                  <h1 className="text-[28px] md:text-[32px] font-normal text-[#202124] leading-tight tracking-tight">
                    Quiz: {quizTitle} ({quizGrade}) [{quizIdLabel}]
                  </h1>
                  <div className="text-sm text-[#202124] space-y-2.5 leading-relaxed">
                    <p>Quiz dibuat oleh {guruName}</p>
                    <p>Isi data diri Anda di bagian pertama, lalu kerjakan soal di bagian berikutnya.</p>
                    <p className="text-xs text-[#5f6368]">[Quiz ID: {quizIdLabel}]</p>
                  </div>
                </div>

                {/* Account Info Divider */}
                <div className="border-t border-[#dadce0] px-6 py-3 flex items-start justify-between gap-3">
                  <div className="space-y-1 text-xs">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-bold text-[#5f6368]">
                        {teacherEmailHandle}@guru.smp.belajar.id
                      </span>
                      <span className="text-[#5f6368]">·</span>
                      <span className="text-[#1a73e8] font-medium">Terhubung</span>
                    </div>
                    <div className="text-[#5f6368] text-[12px]">
                      Jawaban disimpan ke sesi ujian token <span className="font-mono font-semibold">{token}</span>
                    </div>
                  </div>
                  <Cloud className="w-5 h-5 text-[#5f6368] shrink-0 mt-0.5" />
                </div>

                {/* Required Indicator */}
                <div className="border-t border-[#dadce0] px-6 py-3">
                  <span className="text-[13px] text-[#d93025]">
                    * Menunjukkan pertanyaan yang wajib diisi
                  </span>
                </div>
              </div>

              {formSection === 1 ? (
                <>
                  {/* Card: Nomor Absen */}
                  <div
                    className={`bg-white rounded-lg border p-6 space-y-4 shadow-[0_1px_2px_rgba(60,64,67,0.08)] ${
                      formValidationErrors.absen ? 'border-[#d93025]' : 'border-[#dadce0]'
                    }`}
                  >
                    <div>
                      <label className="block text-[15px] font-normal text-[#202124]">
                        Nomor Absen <span className="text-[#d93025]">*</span>
                      </label>
                      <p className="text-xs text-[#202124] mt-1">Masukkan nomor absen atau NISN Anda</p>
                    </div>
                    <div className="pt-1">
                      <input
                        type="text"
                        value={formAbsen}
                        onChange={(e) => {
                          setFormAbsen(e.target.value);
                          if (formValidationErrors.absen) {
                            setFormValidationErrors((prev) => ({ ...prev, absen: false }));
                          }
                        }}
                        placeholder="Jawaban Anda"
                        className="w-full max-w-[300px] text-sm text-[#202124] placeholder:text-[#70757a] border-b border-[#dadce0] focus:border-b-2 focus:border-[#673ab7] focus:outline-none py-1.5 bg-transparent select-text transition-colors"
                      />
                    </div>
                    {formValidationErrors.absen && (
                      <div className="flex items-center gap-1.5 text-xs text-[#d93025]">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>Pertanyaan ini wajib diisi</span>
                      </div>
                    )}
                  </div>

                  {/* Card: Nama Lengkap */}
                  <div
                    className={`bg-white rounded-lg border p-6 space-y-4 shadow-[0_1px_2px_rgba(60,64,67,0.08)] ${
                      formValidationErrors.nama ? 'border-[#d93025]' : 'border-[#dadce0]'
                    }`}
                  >
                    <div>
                      <label className="block text-[15px] font-normal text-[#202124]">
                        Nama Lengkap <span className="text-[#d93025]">*</span>
                      </label>
                      <p className="text-xs text-[#202124] mt-1">Masukkan nama lengkap Anda</p>
                    </div>
                    <div className="pt-1">
                      <input
                        type="text"
                        value={formNama}
                        onChange={(e) => {
                          setFormNama(e.target.value);
                          if (formValidationErrors.nama) {
                            setFormValidationErrors((prev) => ({ ...prev, nama: false }));
                          }
                        }}
                        placeholder="Jawaban Anda"
                        className="w-full max-w-[360px] text-sm text-[#202124] placeholder:text-[#70757a] border-b border-[#dadce0] focus:border-b-2 focus:border-[#673ab7] focus:outline-none py-1.5 bg-transparent select-text transition-colors"
                      />
                    </div>
                    {formValidationErrors.nama && (
                      <div className="flex items-center gap-1.5 text-xs text-[#d93025]">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>Pertanyaan ini wajib diisi</span>
                      </div>
                    )}
                  </div>

                  {/* Card: Kelas */}
                  <div
                    className={`bg-white rounded-lg border p-6 space-y-4 shadow-[0_1px_2px_rgba(60,64,67,0.08)] ${
                      formValidationErrors.kelas ? 'border-[#d93025]' : 'border-[#dadce0]'
                    }`}
                  >
                    <div>
                      <label className="block text-[15px] font-normal text-[#202124]">
                        Kelas <span className="text-[#d93025]">*</span>
                      </label>
                      <p className="text-xs text-[#202124] mt-1">Contoh: 9A, 10 IPA 2, 7B</p>
                    </div>
                    <div className="pt-1">
                      <input
                        type="text"
                        value={formKelas}
                        onChange={(e) => {
                          setFormKelas(e.target.value);
                          if (formValidationErrors.kelas) {
                            setFormValidationErrors((prev) => ({ ...prev, kelas: false }));
                          }
                        }}
                        placeholder="Jawaban Anda"
                        className="w-full max-w-[300px] text-sm text-[#202124] placeholder:text-[#70757a] border-b border-[#dadce0] focus:border-b-2 focus:border-[#673ab7] focus:outline-none py-1.5 bg-transparent select-text transition-colors"
                      />
                    </div>
                    {formValidationErrors.kelas && (
                      <div className="flex items-center gap-1.5 text-xs text-[#d93025]">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>Pertanyaan ini wajib diisi</span>
                      </div>
                    )}
                  </div>

                  {/* Section 1 Bottom Action Row */}
                  <div className="flex items-center justify-between pt-2">
                    <button
                      type="button"
                      onClick={handleFormNextSection}
                      className="px-6 py-2 bg-white hover:bg-[#f8f5fc] text-[#673ab7] text-sm font-medium rounded-sm border border-[#dadce0] shadow-[0_1px_2px_rgba(60,64,67,0.12)] cursor-pointer transition-colors"
                    >
                      Berikutnya
                    </button>
                    <button
                      type="button"
                      onClick={handleClearForm}
                      className="px-3 py-2 text-sm font-medium text-[#673ab7] hover:bg-[#673ab7]/5 rounded-sm cursor-pointer transition-colors"
                    >
                      Kosongkan formulir
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {/* Section 2 Header Banner */}
                  <div className="bg-white rounded-lg border border-[#dadce0] overflow-hidden shadow-[0_1px_2px_rgba(60,64,67,0.08)]">
                    <div className="bg-[#673ab7] text-white px-6 py-2.5 text-sm font-medium flex items-center justify-between">
                      <span>Lembar Pengerjaan Soal</span>
                      <span className="text-xs opacity-90">
                        {questions.filter((q) => isQuestionAnswered(q, answers[q.number])).length} / {questions.length} terjawab
                      </span>
                    </div>
                    <div className="px-6 py-3 text-xs text-[#5f6368] flex flex-wrap items-center justify-between gap-2">
                      <span>
                        Peserta: <strong className="text-[#202124]">{formNama || studentName}</strong> ({formKelas || studentKelas} · Absen/NISN: {formAbsen || studentNisn})
                      </span>
                      <span>Pilih jawaban yang paling tepat sesuai bentuk masing-masing soal.</span>
                    </div>
                  </div>

                  {/* Question Cards List */}
                  {questions.length === 0 ? (
                    <div className="bg-white rounded-lg border border-[#dadce0] p-6 text-center space-y-2 shadow-[0_1px_2px_rgba(60,64,67,0.08)]">
                      <p className="text-sm font-medium text-[#202124]">
                        Belum ada butir soal lokal pada paket ujian ini.
                      </p>
                      <p className="text-xs text-[#5f6368]">
                        Pastikan tautan Google Form sudah ditautkan pada token ujian ini atau tambahkan soal di Bank Soal Guru.
                      </p>
                    </div>
                  ) : (
                    questions.map((q, idx) => {
                      const selectedAnswer = answers[q.number] || '';
                      return (
                        <div
                          key={q.id || q.number}
                          onClick={() => setCurrentQIndex(idx)}
                          className="bg-white rounded-lg border border-[#dadce0] p-6 space-y-4 shadow-[0_1px_2px_rgba(60,64,67,0.08)]"
                        >
                          <div className="flex items-start justify-between gap-4">
                            <div className="space-y-2.5 flex-1">
                              {q.stimulus && (
                                <div className="bg-[#f8f9fa] border-l-4 border-[#673ab7] px-3.5 py-2.5 text-xs text-[#3c4043] leading-relaxed rounded-r-sm select-text">
                                  {q.stimulus}
                                </div>
                              )}
                              <div className="text-[15px] font-normal text-[#202124] leading-relaxed select-text">
                                {String(q.question || '').replace(/^\s*(?:No\.?\s*)?\d+\s*[.)]\s*/i, '')}
                                <span className="text-[#d93025] ml-1">*</span>
                              </div>
                              {q.type === 'pgk_mcma' && (
                                <p className="text-[11px] font-medium text-[#673ab7]">
                                  PGK MCMA · Pilih lebih dari satu jawaban yang benar
                                </p>
                              )}
                              {q.type === 'pgk_kategori' && (
                                <p className="text-[11px] font-medium text-[#673ab7]">
                                  PGK Kategori · Pilih kategori yang sesuai untuk setiap pernyataan
                                </p>
                              )}
                            </div>
                          <span className="text-xs text-[#70757a] whitespace-nowrap shrink-0 pt-0.5">
                            {q.points || 10} poin
                          </span>
                        </div>

                        {q.type === 'pgk_kategori' && q.statements && q.statements.length > 0 ? (
                          <div className="overflow-x-auto pt-1">
                            {(() => {
                              const labels = getCategoryLabels(q);
                              const ansMap = parseCategoryAnswerMap(selectedAnswer);
                              return (
                                <table className="w-full text-xs border-collapse">
                                  <thead>
                                    <tr>
                                      <th className="py-2 px-3 text-left font-medium text-[#5f6368] border-b border-[#dadce0]">
                                        Pernyataan
                                      </th>
                                      {labels.map((lbl) => (
                                        <th
                                          key={lbl}
                                          className="py-2 px-3 text-center font-medium text-[#202124] border-b border-[#dadce0] w-28"
                                        >
                                          {lbl}
                                        </th>
                                      ))}
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {q.statements.map((st, sIdx) => {
                                      const picked = ansMap[sIdx] || '';
                                      return (
                                        <tr
                                          key={sIdx}
                                          className="border-b border-[#dadce0]/70 hover:bg-[#f8f9fa]"
                                        >
                                          <td className="py-2.5 px-3 text-sm text-[#202124] select-text">
                                            {sIdx + 1}. {st.text}
                                          </td>
                                          {labels.map((lbl) => {
                                            const isChecked =
                                              picked.trim().toLowerCase() === lbl.trim().toLowerCase();
                                            return (
                                              <td key={lbl} className="py-2.5 px-3 text-center">
                                                <label className="inline-flex items-center justify-center cursor-pointer p-1">
                                                  <input
                                                    type="radio"
                                                    name={`question-${q.number}-stmt-${sIdx}`}
                                                    value={lbl}
                                                    checked={isChecked}
                                                    onChange={() => {
                                                      const nextMap = { ...ansMap, [sIdx]: lbl };
                                                      const serialized = JSON.stringify(nextMap);
                                                      setAnswers((prev) => ({
                                                        ...prev,
                                                        [q.number]: serialized,
                                                      }));
                                                      setCurrentQIndex(idx);
                                                      persistLiveAnswerNow(q.id, serialized);
                                                    }}
                                                    className="sr-only"
                                                  />
                                                  <span
                                                    className={`w-[18px] h-[18px] rounded-full border-2 flex items-center justify-center transition-colors ${
                                                      isChecked ? 'border-[#673ab7]' : 'border-[#5f6368]'
                                                    }`}
                                                  >
                                                    {isChecked && (
                                                      <span className="w-2.5 h-2.5 rounded-full bg-[#673ab7]" />
                                                    )}
                                                  </span>
                                                </label>
                                              </td>
                                            );
                                          })}
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              );
                            })()}
                          </div>
                        ) : q.type === 'pgk_mcma' && q.options && q.options.length > 0 ? (
                          <div className="space-y-1.5 pt-1">
                            {q.options.map((opt) => {
                              const pickedKeys = parseMcmaKeys(selectedAnswer, q.options);
                              const optKey = opt.key.trim().toUpperCase();
                              const isSelected = pickedKeys.includes(optKey);
                              return (
                                <label
                                  key={opt.key}
                                  className={`flex items-start gap-3 px-2.5 py-2 rounded-md cursor-pointer transition-colors ${
                                    isSelected ? 'bg-[#f3eefa]' : 'hover:bg-[#f8f9fa]'
                                  }`}
                                >
                                  <span className="relative flex items-center justify-center w-5 h-5 shrink-0 mt-0.5">
                                    <input
                                      type="checkbox"
                                      value={opt.key}
                                      checked={isSelected}
                                      onChange={() => {
                                        const nextKeys = isSelected
                                          ? pickedKeys.filter((k) => k !== optKey)
                                          : [...pickedKeys, optKey].sort();
                                        const joined = nextKeys.join(', ');
                                        setAnswers((prev) => ({
                                          ...prev,
                                          [q.number]: joined,
                                        }));
                                        setCurrentQIndex(idx);
                                        persistLiveAnswerNow(q.id, joined);
                                      }}
                                      className="sr-only"
                                    />
                                    <span
                                      className={`w-[18px] h-[18px] rounded-[3px] border-2 flex items-center justify-center text-[11px] font-bold transition-colors ${
                                        isSelected
                                          ? 'border-[#673ab7] bg-[#673ab7] text-white'
                                          : 'border-[#5f6368] bg-white text-transparent'
                                      }`}
                                    >
                                      ✓
                                    </span>
                                  </span>
                                  <span className="text-sm text-[#202124] leading-relaxed select-text">
                                    <span className="font-medium mr-1.5">{opt.key}.</span>
                                    {opt.text}
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        ) : q.options && q.options.length > 0 ? (
                          <div className="space-y-1.5 pt-1">
                            {q.options.map((opt) => {
                              const isSelected = selectedAnswer === opt.key;
                              return (
                                <label
                                  key={opt.key}
                                  className={`flex items-start gap-3 px-2.5 py-2 rounded-md cursor-pointer transition-colors ${
                                    isSelected ? 'bg-[#f3eefa]' : 'hover:bg-[#f8f9fa]'
                                  }`}
                                >
                                  <span className="relative flex items-center justify-center w-5 h-5 shrink-0 mt-0.5">
                                    <input
                                      type="radio"
                                      name={`question-${q.number}`}
                                      value={opt.key}
                                      checked={isSelected}
                                      onChange={() => {
                                        setAnswers((prev) => ({ ...prev, [q.number]: opt.key }));
                                        setCurrentQIndex(idx);
                                        persistLiveAnswerNow(q.id, opt.key);
                                      }}
                                      className="sr-only"
                                    />
                                    <span
                                      className={`w-[18px] h-[18px] rounded-full border-2 flex items-center justify-center transition-colors ${
                                        isSelected ? 'border-[#673ab7]' : 'border-[#5f6368]'
                                      }`}
                                    >
                                      {isSelected && <span className="w-2.5 h-2.5 rounded-full bg-[#673ab7]" />}
                                    </span>
                                  </span>
                                  <span className="text-sm text-[#202124] leading-relaxed select-text">
                                    <span className="font-medium mr-1.5">{opt.key}.</span>
                                    {opt.text}
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        ) : (
                          <div className="pt-1">
                            <input
                              type="text"
                              value={selectedAnswer}
                              onChange={(e) => {
                                const val = e.target.value;
                                setAnswers((prev) => ({ ...prev, [q.number]: val }));
                                setCurrentQIndex(idx);
                                persistLiveAnswerDebounced(q.id, val);
                              }}
                              placeholder="Jawaban Anda"
                              className="w-full text-sm text-[#202124] placeholder:text-[#70757a] border-b border-[#dadce0] focus:border-b-2 focus:border-[#673ab7] focus:outline-none py-1.5 bg-transparent select-text transition-colors"
                            />
                          </div>
                        )}
                      </div>
                    );
                  })
                  )}

                  {/* Section 2 Bottom Action Row */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          setFormSection(1);
                          mainScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
                        }}
                        className="px-5 py-2 bg-white hover:bg-[#f8f5fc] text-[#673ab7] text-sm font-medium rounded-sm border border-[#dadce0] shadow-[0_1px_2px_rgba(60,64,67,0.12)] cursor-pointer transition-colors"
                      >
                        Kembali
                      </button>
                      <button
                        type="button"
                        onClick={handleSubmitExam}
                        className="px-6 py-2 bg-[#673ab7] hover:bg-[#5e35b1] text-white text-sm font-medium rounded-sm shadow-[0_1px_2px_rgba(60,64,67,0.2)] cursor-pointer transition-colors"
                      >
                        Kirim
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={handleClearForm}
                      className="px-3 py-2 text-sm font-medium text-[#673ab7] hover:bg-[#673ab7]/5 rounded-sm cursor-pointer transition-colors"
                    >
                      Kosongkan formulir
                    </button>
                  </div>
                </>
              )}

              {/* Subtle Google Forms-style Footer */}
              <div className="pt-4 text-center space-y-2 text-[11px] text-[#5f6368]">
                <p>Formulir ujian ini terintegrasi dengan Sistem CBT Anti-Curang Soalpintar.ai.</p>
                <div className="text-sm font-medium text-[#5f6368]/80 tracking-tight">
                  Soalpintar <span className="font-normal">Forms</span>
                </div>
              </div>
            </div>

            {/* Bottom-left Help Icon */}
            <button
              type="button"
              onClick={handleCycleZoom}
              title="Ubah Zoom Tampilan Soal"
              className="fixed bottom-3 left-3 w-7 h-7 rounded-full bg-white/80 hover:bg-white border border-[#dadce0] text-[#5f6368] flex items-center justify-center shadow-xs cursor-pointer"
            >
              <HelpCircle className="w-4 h-4" />
            </button>
          </div>
        )}
      </main>

      {/* SUBMIT CONFIRMATION MODAL (Replaces window.confirm) */}
      {showSubmitModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md p-6 shadow-2xl text-slate-100 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-950 border border-emerald-800 text-emerald-400 flex items-center justify-center shrink-0">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-bold text-white">Selesaikan & Kumpulkan Ujian?</h3>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Apakah Anda yakin ingin menyelesaikan ujian ini? Pastikan seluruh butir soal telah diperiksa kembali sebelum dikirimkan.
                </p>
                {!embeddedGoogleFormUrl && (
                  <div className="p-2.5 bg-slate-950 rounded-lg text-xs text-slate-400 font-mono">
                    Dijawab:{' '}
                    <span className="text-emerald-400 font-bold">
                      {questions.filter((q) => isQuestionAnswered(q, answers[q.number])).length}
                    </span>{' '}
                    dari {questions.length} butir soal
                  </div>
                )}
              </div>
            </div>

            {submitError && (
              <div className="p-3 rounded-xl bg-rose-950/70 border border-rose-500/60 text-rose-200 text-xs flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span>{submitError}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-800">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => {
                  setSubmitError(null);
                  setShowSubmitModal(false);
                }}
                className="px-4 py-2 text-xs font-medium text-slate-400 hover:text-white cursor-pointer"
              >
                Periksa Lagi
              </button>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={executeSubmitExam}
                className="px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-all shadow-md cursor-pointer"
              >
                {isSubmitting ? 'Mengirim...' : submitError ? 'Coba Kirim Ulang' : 'Ya, Kumpulkan Ujian'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
