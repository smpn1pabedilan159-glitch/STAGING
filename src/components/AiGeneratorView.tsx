import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Sparkles,
  Copy,
  Check,
  FileSpreadsheet,
  Trash2,
  ArrowRight,
  BookOpen,
  GraduationCap,
  Layers,
  BrainCircuit,
  Target,
  Upload,
  FileText,
  CheckCircle2,
  AlertCircle,
  Zap,
  ShieldCheck,
  Clock,
  ListChecks,
  ListOrdered,
  CheckSquare,
  ToggleLeft,
  Pencil,
  X,
  Wifi,
  WifiOff,
  RefreshCw,
} from 'lucide-react';
import { QuestionPackage } from '../types';
import { parseResponseJsonSafe } from '../utils/safeFetchJson';
import {
  formatQuestionForGasBridge,
  getCategoryLabels,
  getQuestionTypeBadgeClass,
  getQuestionTypeLabel,
  isOptionCorrect,
} from '../utils/questionHelpers';
import { safeExternalUrl } from '../utils/safeUrl';

interface AiGeneratorViewProps {
  onSaveToBank: (pkg: QuestionPackage) => void;
  onUpdatePackage?: (pkg: QuestionPackage) => void;
  onOpenDistribusi: (pkg: QuestionPackage) => void;
  webAppUrl?: string;
  guruName?: string;
  shuffleQuestions?: boolean;
  shuffleOptions?: boolean;
  onOpenGasSettings?: () => void;
}

type CompositionKind = 'pg' | 'pg_kombinasi' | 'pg_centang' | 'benar_salah' | 'uraian';
type BloomLevel = 'campuran' | 'lots' | 'mots' | 'hots';
type ReferenceTab = 'none' | 'upload' | 'paste' | 'bank';

interface CompositionRowState {
  kind: CompositionKind;
  title: string;
  description: string;
  enabled: boolean;
  count: number;
  weight: number;
}

interface SavedReferenceMaterial {
  id: string;
  title: string;
  content: string;
  source: 'upload' | 'paste';
  savedAt: string;
}

const REFERENCE_LIBRARY_STORAGE_KEY = 'soalpintar_reference_library_v1';

const INITIAL_COMPOSITION: CompositionRowState[] = [
  {
    kind: 'pg',
    title: 'Pilihan ganda',
    description: 'Satu jawaban benar (A–E)',
    enabled: true,
    count: 10,
    weight: 1,
  },
  {
    kind: 'pg_kombinasi',
    title: 'PG kompleks (kombinasi)',
    description: '4 pernyataan, pilih kombinasi yang benar',
    enabled: false,
    count: 5,
    weight: 2,
  },
  {
    kind: 'pg_centang',
    title: 'PG kompleks (centang)',
    description: 'Jawaban benar lebih dari satu · Google Form kotak centang',
    enabled: false,
    count: 5,
    weight: 2,
  },
  {
    kind: 'benar_salah',
    title: 'Benar / Salah',
    description: 'Pernyataan dinilai benar atau salah',
    enabled: false,
    count: 5,
    weight: 1,
  },
  {
    kind: 'uraian',
    title: 'Uraian / esai',
    description: 'Jawaban ditulis siswa, dinilai guru',
    enabled: false,
    count: 5,
    weight: 2,
  },
];

const BLOOM_OPTIONS: Array<{
  id: BloomLevel;
  title: string;
  range: string;
  promptDesc: string;
}> = [
  {
    id: 'campuran',
    title: 'Campuran',
    range: 'C1-C6',
    promptDesc: 'Campuran (C1-C6: Seimbang dari LOTS hingga HOTS)',
  },
  {
    id: 'lots',
    title: 'LOTS',
    range: 'C1-C2',
    promptDesc: 'LOTS (C1-C2: Mengingat & Memahami)',
  },
  {
    id: 'mots',
    title: 'MOTS',
    range: 'C3',
    promptDesc: 'MOTS (C3: Mengaplikasikan)',
  },
  {
    id: 'hots',
    title: 'HOTS',
    range: 'C4-C6',
    promptDesc: 'HOTS (C4-C6: Menganalisis, Mengevaluasi, & Mencipta)',
  },
];

const PRESET_DEFINITIONS: Array<{
  id: string;
  label: string;
  apply: (rows: CompositionRowState[]) => CompositionRowState[];
}> = [
  {
    id: 'pg_saja',
    label: 'PG saja',
    apply: (rows) =>
      rows.map((r) =>
        r.kind === 'pg'
          ? { ...r, enabled: true, count: 10, weight: 1 }
          : { ...r, enabled: false }
      ),
  },
  {
    id: 'pg_uraian',
    label: 'PG + Uraian',
    apply: (rows) =>
      rows.map((r) => {
        if (r.kind === 'pg') return { ...r, enabled: true, count: 10, weight: 1 };
        if (r.kind === 'uraian') return { ...r, enabled: true, count: 3, weight: 2 };
        return { ...r, enabled: false };
      }),
  },
  {
    id: 'gaya_akm',
    label: 'Gaya AKM',
    apply: (rows) =>
      rows.map((r) => {
        if (r.kind === 'pg') return { ...r, enabled: true, count: 5, weight: 1 };
        if (r.kind === 'pg_kombinasi') return { ...r, enabled: true, count: 3, weight: 2 };
        if (r.kind === 'pg_centang') return { ...r, enabled: true, count: 3, weight: 2 };
        if (r.kind === 'benar_salah') return { ...r, enabled: true, count: 3, weight: 1 };
        return { ...r, enabled: false };
      }),
  },
  {
    id: 'bs_saja',
    label: 'Benar/Salah saja',
    apply: (rows) =>
      rows.map((r) =>
        r.kind === 'benar_salah'
          ? { ...r, enabled: true, count: 10, weight: 1 }
          : { ...r, enabled: false }
      ),
  },
  {
    id: 'bs_pg_centang',
    label: 'B/S + PG centang',
    apply: (rows) =>
      rows.map((r) => {
        if (r.kind === 'benar_salah') return { ...r, enabled: true, count: 5, weight: 1 };
        if (r.kind === 'pg_centang') return { ...r, enabled: true, count: 5, weight: 2 };
        return { ...r, enabled: false };
      }),
  },
];

function extractPrintableTextFromBuffer(bytes: Uint8Array): string {
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  // Hapus karakter kontrol biner jika file berasal dari format non-plain-text
  const cleaned = utf8
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]+/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  return cleaned;
}

export const AiGeneratorView: React.FC<AiGeneratorViewProps> = ({
  onSaveToBank,
  onUpdatePackage,
  onOpenDistribusi,
  webAppUrl = '',
  guruName = 'Apendi Mukdor, S.Pd.',
  shuffleQuestions = true,
  shuffleOptions = false,
  onOpenGasSettings,
}) => {
  // Primary form fields matching reference layout
  const [topic, setTopic] = useState('');
  const [grade, setGrade] = useState('');
  const [composition, setComposition] = useState<CompositionRowState[]>(INITIAL_COMPOSITION);
  const [activePreset, setActivePreset] = useState<string>('pg_saja');
  const [cognitiveLevel, setCognitiveLevel] = useState<BloomLevel>('hots');
  const [learningIndicator, setLearningIndicator] = useState('');

  // Reference material state
  const [referenceTab, setReferenceTab] = useState<ReferenceTab>('none');
  const [pastedReferenceText, setPastedReferenceText] = useState('');
  const [uploadedFileName, setUploadedFileName] = useState('');
  const [uploadedReferenceText, setUploadedReferenceText] = useState('');
  const [materialBank, setMaterialBank] = useState<SavedReferenceMaterial[]>(() => {
    try {
      const raw = localStorage.getItem(REFERENCE_LIBRARY_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [selectedBankId, setSelectedBankId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Generation & progress modal state
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [generatedPackage, setGeneratedPackage] = useState<QuestionPackage | null>(null);

  // Gemini API connection test & status indicator state
  const [connectionStatus, setConnectionStatus] = useState<
    'idle' | 'testing' | 'connected' | 'error'
  >('idle');
  const [connectionMessage, setConnectionMessage] = useState<string | null>(null);
  const [connectedModel, setConnectedModel] = useState<string | null>(null);
  const [connectionLatencyMs, setConnectionLatencyMs] = useState<number | null>(null);
  const [availableModelsList, setAvailableModelsList] = useState<string[]>([]);

  // 5-Step checklist progress modal state
  const [timerSeconds, setTimerSeconds] = useState(0);
  const [currentStep, setCurrentStep] = useState(1);
  const [progressPercent, setProgressPercent] = useState(15);
  const [currentActionText, setCurrentActionText] = useState('Membaca topik, jenjang...');

  // Direct Web App creation state
  const [isSendingToDrive, setIsSendingToDrive] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [directFormResult, setDirectFormResult] = useState<{
    form_url: string;
    edit_url: string;
    folder: string;
  } | null>(null);

  // Google Apps Script state
  const [showGasModal, setShowGasModal] = useState(false);
  const [gasScript, setGasScript] = useState<string>('');
  const [isCopied, setIsCopied] = useState(false);

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stepTimeoutsRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const resultsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(REFERENCE_LIBRARY_STORAGE_KEY, JSON.stringify(materialBank));
    } catch {
      // Abaikan kuota penyimpanan penuh
    }
  }, [materialBank]);

  const clearProgressTimers = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    stepTimeoutsRef.current.forEach((t) => clearTimeout(t));
    stepTimeoutsRef.current = [];
  };

  useEffect(() => {
    return () => clearProgressTimers();
  }, []);

  const enabledComposition = useMemo(
    () => composition.filter((r) => r.enabled && r.count > 0),
    [composition]
  );

  const totalQuestions = useMemo(
    () => enabledComposition.reduce((sum, r) => sum + r.count, 0),
    [enabledComposition]
  );

  const estimatedSeconds = useMemo(() => {
    if (totalQuestions <= 0) return 0;
    return Math.min(60, Math.max(8, Math.round(totalQuestions * 1.4 + 4)));
  }, [totalQuestions]);

  const activeReferenceMaterial = useMemo(() => {
    if (referenceTab === 'none') return '';
    if (referenceTab === 'paste') return pastedReferenceText.trim();
    if (referenceTab === 'upload') return uploadedReferenceText.trim();
    if (referenceTab === 'bank' && selectedBankId) {
      return materialBank.find((m) => m.id === selectedBankId)?.content.trim() || '';
    }
    return '';
  }, [referenceTab, pastedReferenceText, uploadedReferenceText, selectedBankId, materialBank]);

  const toggleCompositionRow = (kind: CompositionKind) => {
    setActivePreset('');
    setComposition((prev) =>
      prev.map((row) =>
        row.kind === kind
          ? { ...row, enabled: !row.enabled, count: row.count > 0 ? row.count : 1 }
          : row
      )
    );
  };

  const updateCompositionCount = (kind: CompositionKind, rawVal: string) => {
    setActivePreset('');
    const parsed = Math.max(0, Math.min(50, parseInt(rawVal || '0', 10) || 0));
    setComposition((prev) =>
      prev.map((row) =>
        row.kind === kind
          ? { ...row, count: parsed, enabled: parsed > 0 ? true : row.enabled }
          : row
      )
    );
  };

  const updateCompositionWeight = (kind: CompositionKind, rawVal: string) => {
    const parsed = Math.max(1, Math.min(20, parseInt(rawVal || '1', 10) || 1));
    setComposition((prev) =>
      prev.map((row) => (row.kind === kind ? { ...row, weight: parsed } : row))
    );
  };

  const applyPreset = (presetId: string) => {
    const preset = PRESET_DEFINITIONS.find((p) => p.id === presetId);
    if (!preset) return;
    setActivePreset(presetId);
    setComposition((prev) => preset.apply(prev));
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    setUploadedFileName(file.name);

    try {
      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      if (ext === 'txt' || ext === 'md' || ext === 'csv' || ext === 'json' || ext === 'html') {
        const text = await file.text();
        setUploadedReferenceText(text.slice(0, 120000));
        return;
      }

      const buffer = await file.arrayBuffer();
      const extracted = extractPrintableTextFromBuffer(new Uint8Array(buffer));
      if (extracted.length < 40) {
        setToastMsg(
          'File biner tidak terbaca sebagai teks utuh. Gunakan file .txt/.md atau tempel teks materi.'
        );
        setTimeout(() => setToastMsg(null), 4000);
        setUploadedReferenceText('');
        return;
      }
      setUploadedReferenceText(extracted.slice(0, 120000));
    } catch {
      setToastMsg('Gagal membaca file materi referensi.');
      setTimeout(() => setToastMsg(null), 3500);
    }
  };

  const handleSaveToMaterialBank = (source: 'upload' | 'paste') => {
    const content = source === 'upload' ? uploadedReferenceText.trim() : pastedReferenceText.trim();
    if (!content) return;
    const defaultTitle =
      source === 'upload' && uploadedFileName
        ? uploadedFileName.replace(/\.[^.]+$/, '')
        : topic.trim() || `Materi ${new Date().toLocaleDateString('id-ID')}`;
    const newItem: SavedReferenceMaterial = {
      id: `mat-${Date.now()}`,
      title: defaultTitle,
      content: content.slice(0, 120000),
      source,
      savedAt: new Date().toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }),
    };
    setMaterialBank((prev) => [newItem, ...prev.slice(0, 19)]);
    setSelectedBankId(newItem.id);
    setToastMsg(`Materi "${defaultTitle}" disimpan ke Bank Materi.`);
    setTimeout(() => setToastMsg(null), 3000);
  };

  const handleDeleteBankMaterial = (id: string) => {
    setMaterialBank((prev) => prev.filter((item) => item.id !== id));
    if (selectedBankId === id) {
      setSelectedBankId(null);
    }
  };

  const handleTestGeminiConnection = async () => {
    if (connectionStatus === 'testing') return;
    setConnectionStatus('testing');
    setConnectionMessage('Menguji endpoint Gemini API v1beta & mendeteksi model tersedia...');
    setErrorMsg(null);

    try {
      const res = await fetch('/api/gemini/test-connection', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await parseResponseJsonSafe(res);

      if (!data) {
        setConnectionStatus('error');
        setConnectedModel(null);
        setConnectionLatencyMs(null);
        setAvailableModelsList([]);
        setConnectionMessage(
          `Server mengembalikan respons non-JSON (HTTP ${res.status}). Pastikan Anda login sebagai Guru Mapel / Admin.`
        );
        return;
      }

      if (res.ok && data.connected) {
        setConnectionStatus('connected');
        setConnectedModel(data.selectedModel || null);
        setConnectionLatencyMs(typeof data.latencyMs === 'number' ? data.latencyMs : null);
        setAvailableModelsList(Array.isArray(data.availableModels) ? data.availableModels : []);
        setConnectionMessage(
          data.message || `Terhubung ke Gemini API v1beta (${data.selectedModel || 'aktif'}).`
        );
      } else {
        setConnectionStatus('error');
        setConnectedModel(null);
        setConnectionLatencyMs(typeof data.latencyMs === 'number' ? data.latencyMs : null);
        setAvailableModelsList([]);
        setConnectionMessage(
          data.message || `Koneksi Gemini API gagal (HTTP ${data.status || res.status}).`
        );
      }
    } catch (err: any) {
      setConnectionStatus('error');
      setConnectedModel(null);
      setConnectionLatencyMs(null);
      setAvailableModelsList([]);
      setConnectionMessage(
        err?.message || 'Gagal menghubungi endpoint pengujian koneksi Gemini API.'
      );
    }
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);

    const cleanTopic = topic.trim();
    const cleanGrade = grade.trim();
    if (!cleanTopic) {
      setErrorMsg('Harap isi Topik / Materi terlebih dahulu.');
      return;
    }
    if (!cleanGrade) {
      setErrorMsg('Harap isi Jenjang & Kelas terlebih dahulu.');
      return;
    }
    if (totalQuestions <= 0 || enabledComposition.length === 0) {
      setErrorMsg('Pilih minimal 1 jenis soal pada Komposisi Soal dengan jumlah >= 1.');
      return;
    }
    if (totalQuestions > 50) {
      setErrorMsg('Total komposisi soal maksimal 50 butir per kali generate.');
      return;
    }

    const selectedBloom = BLOOM_OPTIONS.find((b) => b.id === cognitiveLevel) || BLOOM_OPTIONS[3];

    setIsLoading(true);
    setTimerSeconds(1);
    setCurrentStep(1);
    setProgressPercent(15);
    setCurrentActionText('Membaca topik, jenjang...');

    clearProgressTimers();

    timerRef.current = setInterval(() => {
      setTimerSeconds((prev) => prev + 1);
    }, 1000);

    stepTimeoutsRef.current.push(
      setTimeout(() => {
        setCurrentStep(2);
        setProgressPercent(38);
        setCurrentActionText('Menyusun pertanyaan sesuai Taksonomi Bloom...');
      }, 1800)
    );

    stepTimeoutsRef.current.push(
      setTimeout(() => {
        setCurrentStep(3);
        setProgressPercent(65);
        setCurrentActionText('Membuat pilihan jawaban, kunci & bobot skor...');
      }, 4500)
    );

    stepTimeoutsRef.current.push(
      setTimeout(() => {
        setCurrentStep(4);
        setProgressPercent(88);
        setCurrentActionText('Memeriksa kualitas & menghindari soal ganda...');
      }, 7500)
    );

    const controller = new AbortController();
    const requestTimeout = setTimeout(() => controller.abort(), 165000);

    try {
      const callGenerateApi = async (): Promise<{
        res: Response;
        rawText: string;
        data: any | null;
      }> => {
        const res = await fetch('/api/generate-questions', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            topic: cleanTopic,
            grade: cleanGrade,
            composition: enabledComposition.map((r) => ({
              kind: r.kind,
              count: r.count,
              weight: r.weight,
            })),
            totalQuestions,
            cognitiveLevel,
            difficulty: selectedBloom.promptDesc,
            learningIndicator: learningIndicator.trim(),
            referenceMaterial: activeReferenceMaterial,
          }),
        });
        const rawText = await res.text();
        let data: any = null;
        try {
          const trimmed = String(rawText || '').trim();
          if (trimmed && !trimmed.startsWith('<')) {
            data = JSON.parse(trimmed);
          }
        } catch {
          data = null;
        }
        return { res, rawText, data };
      };

      let { res, rawText, data } = await callGenerateApi();
      const isWarmupHtml =
        !data &&
        (/Starting Server/i.test(rawText) ||
          /Memuat server aplikasi/i.test(rawText) ||
          /warmup/i.test(rawText));

      if (isWarmupHtml) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        ({ res, rawText, data } = await callGenerateApi());
      }

      if (!data) {
        if (/forbidden/i.test(rawText) || res.status === 403) {
          setErrorMsg(
            'Akses ditolak (403). Pastikan Anda login sebagai Guru Mapel atau Admin Sekolah yang aktif, lalu muat ulang halaman.'
          );
        } else if (/Starting Server|Memuat server/i.test(rawText)) {
          setErrorMsg(
            'Server masih melakukan pemanasan atau sedang sibuk. Tunggu beberapa detik lalu klik Generate kembali.'
          );
        } else {
          setErrorMsg(
            `Server tidak mengembalikan respons JSON valid (HTTP ${res.status}). Pastikan server siap lalu klik Generate kembali.`
          );
        }
        return;
      }

      if (!res.ok || !data.success) {
        const baseMsg = data.message || `Gagal generate soal (HTTP ${res.status}).`;
        const detailSuffix =
          typeof data.detail === 'string' && data.detail.trim() && !baseMsg.includes(data.detail.trim())
            ? ` (${data.detail.trim()})`
            : '';
        setErrorMsg(`${baseMsg}${detailSuffix}`);
        if (data.code === 401 || data.code === 403 || data.code === 404 || res.status === 401 || res.status === 404) {
          setConnectionStatus('error');
          setConnectedModel(null);
          setConnectionMessage(baseMsg);
        }
        return;
      }

      if (data.usedModel) {
        setConnectionStatus('connected');
        setConnectedModel(String(data.usedModel));
        if (typeof data.elapsedMs === 'number') {
          setConnectionLatencyMs(data.elapsedMs);
        }
      }

      if (data.notice) {
        setNoticeMsg(data.notice);
      }

      const generated = data.data;
      const rawQuestions = Array.isArray(generated?.questions) ? generated.questions : [];
      if (rawQuestions.length === 0) {
        setErrorMsg('Model AI mengembalikan daftar soal kosong. Silakan klik Generate kembali.');
        return;
      }

      setCurrentStep(5);
      setProgressPercent(100);
      setCurrentActionText('Menyimpan ke Bank Soal...');

      const newPkg: QuestionPackage = {
        id: 'pkg-' + Date.now(),
        title: generated.title || `Asesmen ${cleanTopic} (${cleanGrade})`,
        subject: generated.subject || cleanTopic,
        grade: generated.grade || cleanGrade,
        topic: generated.topic || cleanTopic,
        createdAt: new Date().toISOString().split('T')[0],
        questions: rawQuestions.map((q: any, idx: number) => ({
          id: `q-${Date.now()}-${idx}`,
          number: q.number || idx + 1,
          type: q.type || 'pilihan_ganda',
          stimulus: q.stimulus || '',
          question: q.question || '',
          options: q.options || [],
          ...(Array.isArray(q.categoryLabels) && q.categoryLabels.length > 0
            ? { categoryLabels: q.categoryLabels }
            : {}),
          ...(Array.isArray(q.statements) && q.statements.length > 0
            ? { statements: q.statements }
            : {}),
          correctAnswer: q.correctAnswer || '',
          explanation: q.explanation || '',
          cognitiveLevel: q.cognitiveLevel || selectedBloom.range,
          points: q.points || 10,
        })),
        googleAppsScript: 'ready',
      };

      onSaveToBank(newPkg);

      await new Promise((resolve) => setTimeout(resolve, 700));

      setDirectFormResult(null);
      setGeneratedPackage(newPkg);
      setToastMsg(
        `✓ ${newPkg.questions.length} butir soal ${cleanTopic} berhasil dibuat & disimpan ke Bank Soal!`
      );
      setTimeout(() => setToastMsg(null), 4000);
      setTimeout(() => {
        resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 100);
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        setErrorMsg(
          'Permintaan generate soal melebihi batas waktu. Coba kurangi jumlah soal atau klik Generate kembali.'
        );
      } else {
        const msg = err?.message || '';
        if (msg.includes('503') || msg.includes('high demand') || msg.includes('UNAVAILABLE')) {
          setErrorMsg(
            'Server AI Gemini sedang mengalami lonjakan trafik (503 High Demand). Silakan klik Generate kembali.'
          );
        } else {
          setErrorMsg(msg || 'Terjadi kesalahan jaringan saat menghubungi server.');
        }
      }
    } finally {
      clearTimeout(requestTimeout);
      clearProgressTimers();
      setIsLoading(false);
    }
  };

  const handleGenerateGas = async () => {
    if (!generatedPackage) return;
    try {
      const res = await fetch('/api/generate-gas-script', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: generatedPackage.title,
          questions: generatedPackage.questions,
        }),
      });
      const data = await parseResponseJsonSafe(res);
      if (data?.success && data.script) {
        setGasScript(data.script);
        setShowGasModal(true);
      } else {
        setToastMsg(data?.message || `Gagal membuat script Apps Script (HTTP ${res.status}).`);
        setTimeout(() => setToastMsg(null), 3500);
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleDirectSendToDrive = async () => {
    if (!generatedPackage) return;
    if (!webAppUrl) {
      if (onOpenGasSettings) {
        onOpenGasSettings();
      } else {
        setToastMsg(
          'Harap masukkan dan simpan URL Web App terlebih dahulu di menu Setting Web App (Code.gs).'
        );
        setTimeout(() => setToastMsg(null), 3500);
      }
      return;
    }

    setIsSendingToDrive(true);
    setDirectFormResult(null);

    const formattedQuestions = generatedPackage.questions.map((q, idx) => ({
      number: idx + 1,
      ...formatQuestionForGasBridge(q),
    }));

    try {
      const res = await fetch('/api/gas/create-form', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          webAppUrl,
          title: generatedPackage.title,
          quiz_id: 'soal-' + Date.now().toString().slice(-6),
          guru_name: guruName || 'Guru',
          folder_name: generatedPackage.subject,
          questions: formattedQuestions,
          shuffle_questions: shuffleQuestions,
          shuffle_options: shuffleOptions,
        }),
      });

      const data = await parseResponseJsonSafe(res);
      if (data?.success && data.form_url) {
        const updatedPkg: QuestionPackage = {
          ...generatedPackage,
          googleFormUrl: data.form_url,
          googleFormEditUrl: data.edit_url || '',
          driveFolderUrl:
            data.folder_url ||
            generatedPackage.driveFolderUrl ||
            'https://drive.google.com/drive/folders/v2-soalpintar-ai',
          formId: data.form_id || generatedPackage.formId,
          status: 'Tersedia di Form',
        };
        setGeneratedPackage(updatedPkg);
        onUpdatePackage?.(updatedPkg);
        setDirectFormResult({
          form_url: data.form_url,
          edit_url: data.edit_url,
          folder: data.folder,
        });
        setToastMsg('Google Form berhasil dibuat di Google Drive Anda!');
        setTimeout(() => setToastMsg(null), 3500);
      } else {
        setToastMsg(
          'Gagal membuat Google Form via Web App: ' +
            (data?.message ||
              `Respons server bukan JSON valid (HTTP ${res.status}). Pastikan Web App Code.gs v3.6 atau terbaru sudah di-deploy ulang dengan akses "Anyone".`)
        );
        setTimeout(() => setToastMsg(null), 4500);
      }
    } catch (e: any) {
      setToastMsg('Error: ' + e.message);
      setTimeout(() => setToastMsg(null), 4000);
    } finally {
      setIsSendingToDrive(false);
    }
  };

  const copyToClipboard = () => {
    navigator.clipboard.writeText(gasScript);
    setIsCopied(true);
    setTimeout(() => setIsCopied(false), 2000);
  };

  const removeQuestionItem = (idx: number) => {
    if (!generatedPackage) return;
    const newQuestions = generatedPackage.questions
      .filter((_, i) => i !== idx)
      .map((q, newIdx) => ({ ...q, number: newIdx + 1 }));
    const updatedPkg = { ...generatedPackage, questions: newQuestions };
    setGeneratedPackage(updatedPkg);
    onUpdatePackage?.(updatedPkg);
  };

  const renderRowIcon = (kind: CompositionKind) => {
    switch (kind) {
      case 'pg':
        return <ListChecks className="w-4 h-4 text-indigo-400 shrink-0" />;
      case 'pg_kombinasi':
        return <ListOrdered className="w-4 h-4 text-slate-400 shrink-0" />;
      case 'pg_centang':
        return <CheckSquare className="w-4 h-4 text-indigo-400 shrink-0" />;
      case 'benar_salah':
        return <ToggleLeft className="w-4 h-4 text-slate-400 shrink-0" />;
      case 'uraian':
        return <Pencil className="w-4 h-4 text-slate-400 shrink-0" />;
    }
  };

  const canSubmit = !isLoading && totalQuestions > 0 && totalQuestions <= 50;

  return (
    <div className="max-w-4xl mx-auto space-y-6 pb-8">
      {/* Toast Notification Banner */}
      {toastMsg && (
        <div className="fixed top-5 right-5 z-50 bg-emerald-600 text-white px-4 py-2.5 rounded-xl shadow-xl flex items-center gap-2 text-xs font-semibold animate-in fade-in slide-in-from-top-2">
          <Check className="w-4 h-4 text-emerald-200 shrink-0" />
          <span>{toastMsg}</span>
          <button
            type="button"
            onClick={() => setToastMsg(null)}
            className="ml-2 text-emerald-200 hover:text-white cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* Main Generator Card */}
      <form
        onSubmit={handleGenerate}
        className="bg-[#0d111a] border border-slate-800/90 rounded-2xl p-6 sm:p-7 shadow-xl space-y-6 text-slate-100"
      >
        {/* Header Row + Status Koneksi & Tombol Test Koneksi Gemini API */}
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3.5">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-cyan-400 via-indigo-500 to-purple-500 flex items-center justify-center shadow-lg shadow-indigo-500/20 shrink-0">
                <Sparkles className="w-6 h-6 text-white" />
              </div>
              <div>
                <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
                  Generate Soal dengan AI
                </h1>
                <p className="text-xs sm:text-sm text-slate-400 mt-0.5">
                  Masukkan topik dan level, AI akan buatkan soal untuk Anda
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 sm:justify-end">
              <div
                className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  connectionStatus === 'connected'
                    ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                    : connectionStatus === 'error'
                      ? 'bg-rose-500/10 border-rose-500/35 text-rose-300'
                      : connectionStatus === 'testing'
                        ? 'bg-indigo-500/10 border-indigo-500/35 text-indigo-300'
                        : 'bg-[#131824] border-slate-800 text-slate-300'
                }`}
              >
                {connectionStatus === 'connected' ? (
                  <Wifi className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                ) : connectionStatus === 'error' ? (
                  <WifiOff className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                ) : connectionStatus === 'testing' ? (
                  <RefreshCw className="w-3.5 h-3.5 text-indigo-400 animate-spin shrink-0" />
                ) : (
                  <Wifi className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                )}
                <span>
                  {connectionStatus === 'connected'
                    ? `Terhubung${connectedModel ? ` · ${connectedModel}` : ''}`
                    : connectionStatus === 'error'
                      ? 'Koneksi Gagal'
                      : connectionStatus === 'testing'
                        ? 'Menguji v1beta...'
                        : 'Status: Siap Diuji'}
                </span>
              </div>

              <button
                type="button"
                onClick={handleTestGeminiConnection}
                disabled={connectionStatus === 'testing' || isLoading}
                className="px-3 py-1.5 rounded-lg bg-[#171d2c] hover:bg-[#1f273b] border border-slate-700/90 text-[11px] font-semibold text-slate-100 flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 text-indigo-400 ${
                    connectionStatus === 'testing' ? 'animate-spin' : ''
                  }`}
                />
                <span>Test Koneksi Gemini API</span>
              </button>
            </div>
          </div>

          {connectionMessage && (
            <div
              className={`px-3.5 py-2.5 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
                connectionStatus === 'connected'
                  ? 'bg-emerald-950/35 border-emerald-800/70 text-emerald-200'
                  : connectionStatus === 'error'
                    ? 'bg-rose-950/45 border-rose-800/70 text-rose-200'
                    : 'bg-indigo-950/35 border-indigo-800/70 text-indigo-200'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {connectionStatus === 'connected' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : connectionStatus === 'error' ? (
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                ) : (
                  <RefreshCw className="w-4 h-4 text-indigo-400 animate-spin shrink-0" />
                )}
                <span className="leading-relaxed">{connectionMessage}</span>
              </div>
              {connectionStatus === 'connected' && (
                <div className="flex items-center gap-2 text-[11px] text-emerald-300/90 font-mono tabular-nums shrink-0">
                  {connectionLatencyMs !== null && <span>{connectionLatencyMs} ms</span>}
                  {availableModelsList.length > 0 && (
                    <span>· {availableModelsList.length} model siap</span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Topik / Materi */}
        <div className="space-y-2">
          <label
            htmlFor="ai-topic-input"
            className="flex items-center gap-2 text-xs font-semibold text-slate-200"
          >
            <BookOpen className="w-4 h-4 text-slate-400" />
            <span>Topik / Materi</span>
          </label>
          <input
            id="ai-topic-input"
            type="text"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            placeholder="Contoh: Fotosintesis, Perang Diponegoro, Persamaan Kuadrat..."
            className="w-full rounded-xl bg-[#131824] border border-slate-800 px-4 py-3 text-sm text-white placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-indigo-500/70 focus:border-indigo-500 transition-colors"
            required
          />
        </div>

        {/* Jenjang & Kelas */}
        <div className="space-y-2">
          <label
            htmlFor="ai-grade-input"
            className="flex items-center gap-2 text-xs font-semibold text-slate-200"
          >
            <GraduationCap className="w-4 h-4 text-slate-400" />
            <span>Jenjang &amp; Kelas</span>
          </label>
          <input
            id="ai-grade-input"
            type="text"
            value={grade}
            onChange={(e) => setGrade(e.target.value)}
            placeholder="Contoh: SMA Kelas 11, SD Kelas 6, Universitas..."
            className="w-full rounded-xl bg-[#131824] border border-slate-800 px-4 py-3 text-sm text-white placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-indigo-500/70 focus:border-indigo-500 transition-colors"
            required
          />
        </div>

        {/* Komposisi Soal */}
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 flex-wrap">
              <Layers className="w-4 h-4 text-slate-400" />
              <span className="text-xs font-semibold text-slate-200">Komposisi Soal</span>
              <span className="px-2 py-0.5 rounded-md bg-indigo-500/15 border border-indigo-500/30 text-[11px] font-medium text-indigo-300">
                Max 50 soal
              </span>
            </div>
            <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-bold tracking-wider text-emerald-400">
              BARU
            </span>
          </div>

          {/* Preset Filter Buttons */}
          <div className="flex flex-wrap gap-2">
            {PRESET_DEFINITIONS.map((preset) => {
              const isSelected = activePreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyPreset(preset.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isSelected
                      ? 'bg-indigo-500/20 border-indigo-500/60 text-indigo-200'
                      : 'bg-[#131824] border-slate-800 text-slate-300 hover:border-slate-700 hover:text-white'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          {/* Composition Table */}
          <div className="rounded-xl bg-[#111622] border border-slate-800/90 overflow-hidden">
            <div className="grid grid-cols-[1fr_76px_68px] sm:grid-cols-[1fr_92px_84px] items-center gap-2 px-4 py-2.5 border-b border-slate-800/80 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
              <span>Jenis Soal</span>
              <span className="text-center">Jumlah</span>
              <span className="text-center">Bobot</span>
            </div>

            <div className="divide-y divide-slate-800/70">
              {composition.map((row) => (
                <div
                  key={row.kind}
                  className={`grid grid-cols-[1fr_76px_68px] sm:grid-cols-[1fr_92px_84px] items-center gap-2 px-4 py-3 transition-colors ${
                    row.enabled ? 'bg-indigo-500/[0.04]' : 'hover:bg-slate-800/20'
                  }`}
                >
                  <div
                    onClick={() => toggleCompositionRow(row.kind)}
                    className="flex items-start sm:items-center gap-3 min-w-0 cursor-pointer select-none"
                  >
                    <input
                      type="checkbox"
                      checked={row.enabled}
                      onChange={() => {}}
                      aria-label={row.title}
                      className="mt-0.5 sm:mt-0 w-4 h-4 rounded border-slate-600 bg-slate-900 accent-indigo-500 cursor-pointer shrink-0"
                    />
                    <div className="mt-0.5 sm:mt-0 shrink-0">{renderRowIcon(row.kind)}</div>
                    <div className="min-w-0">
                      <div className="text-xs sm:text-sm font-semibold text-white leading-snug">
                        {row.title}
                      </div>
                      <div className="text-[11px] text-slate-400 leading-snug">
                        {row.description}
                      </div>
                    </div>
                  </div>

                  <div className="flex justify-center">
                    <input
                      type="number"
                      min={0}
                      max={50}
                      value={row.count}
                      onChange={(e) => updateCompositionCount(row.kind, e.target.value)}
                      aria-label={`Jumlah ${row.title}`}
                      className={`w-full max-w-[82px] text-center font-mono tabular-nums text-xs sm:text-sm font-semibold rounded-lg py-1.5 border focus:outline-hidden focus:ring-2 focus:ring-indigo-500/70 ${
                        row.enabled
                          ? 'bg-[#1a2030] border-slate-700 text-white'
                          : 'bg-[#131824] border-slate-800 text-slate-500'
                      }`}
                    />
                  </div>

                  <div className="flex justify-center">
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={row.weight}
                      onChange={(e) => updateCompositionWeight(row.kind, e.target.value)}
                      aria-label={`Bobot ${row.title}`}
                      className={`w-full max-w-[74px] text-center font-mono tabular-nums text-xs sm:text-sm font-semibold rounded-lg py-1.5 border focus:outline-hidden focus:ring-2 focus:ring-indigo-500/70 ${
                        row.enabled
                          ? 'bg-[#1a2030] border-slate-700 text-white'
                          : 'bg-[#131824] border-slate-800 text-slate-500'
                      }`}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs text-slate-300">
              <span>
                Total:{' '}
                <strong
                  className={`font-bold tabular-nums ${
                    totalQuestions > 50 ? 'text-rose-400' : 'text-white'
                  }`}
                >
                  {totalQuestions}
                </strong>{' '}
                soal
              </span>
              {totalQuestions > 50 && (
                <span className="text-rose-400 font-medium">
                  Melebihi batas maksimal 50 soal
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              Bobot = nilai per soal (mis. PG kompleks 2 = dua kali PG), total tetap 100. Berlaku di Google Form bila Apps Script versi 3.4.
            </p>
          </div>
        </div>

        {/* Tingkat Kognitif (Taksonomi Bloom) */}
        <div className="space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
            <BrainCircuit className="w-4 h-4 text-slate-400" />
            <span>Tingkat Kognitif (Taksonomi Bloom)</span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {BLOOM_OPTIONS.map((opt) => {
              const isSelected = cognitiveLevel === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setCognitiveLevel(opt.id)}
                  className={`rounded-xl px-4 py-3.5 text-center border transition-all cursor-pointer ${
                    isSelected
                      ? 'border-amber-500 bg-amber-500/[0.08] shadow-[0_0_0_1px_rgba(245,158,11,0.25)]'
                      : 'border-slate-800 bg-[#131824] hover:border-slate-700'
                  }`}
                >
                  <div className="text-sm font-bold text-white">{opt.title}</div>
                  <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums">{opt.range}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Indikator Pembelajaran (Opsional) */}
        <div className="space-y-2">
          <label
            htmlFor="ai-indicator-input"
            className="flex items-center gap-2 text-xs font-semibold text-slate-200"
          >
            <Target className="w-4 h-4 text-slate-400" />
            <span>
              Indikator Pembelajaran{' '}
              <span className="font-normal text-slate-400">(Opsional)</span>
            </span>
          </label>
          <textarea
            id="ai-indicator-input"
            rows={3}
            value={learningIndicator}
            onChange={(e) => setLearningIndicator(e.target.value)}
            placeholder="Contoh: Siswa dapat menganalisis dampak hilangnya stomata terhadap fotosintesis..."
            className="w-full rounded-xl bg-[#131824] border border-slate-800 px-4 py-3 text-sm text-white placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-indigo-500/70 focus:border-indigo-500 transition-colors resize-y"
          />
          <p className="text-[11px] text-slate-400">
            Isi agar AI membuat soal yang jauh lebih relevan dan spesifik.
          </p>
        </div>

        {/* Materi Referensi (Opsional) */}
        <div className="rounded-xl bg-[#111622] border border-slate-800/90 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
              <BookOpen className="w-4 h-4 text-slate-400" />
              <span>
                Materi Referensi{' '}
                <span className="font-normal text-slate-400">(Opsional)</span>
              </span>
            </div>
            <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-bold tracking-wider text-emerald-400">
              BARU
            </span>
          </div>

          <p className="text-xs text-slate-400 leading-relaxed">
            AI membuat soal dari materi Anda sendiri (modul, buku, slide). Teks dibaca di server; hanya bagian yang relevan (±6.000 token) yang dikirim ke AI.
          </p>

          <div className="flex flex-wrap gap-2">
            {(
              [
                { id: 'none', label: 'Tanpa materi' },
                { id: 'upload', label: 'Upload file' },
                { id: 'paste', label: 'Tempel teks' },
                { id: 'bank', label: `Bank Materi (${materialBank.length})` },
              ] as Array<{ id: ReferenceTab; label: string }>
            ).map((tab) => {
              const active = referenceTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setReferenceTab(tab.id)}
                  className={`px-3.5 py-2 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-[#2a275c] border-indigo-400/60 text-indigo-100'
                      : 'bg-[#171d2c] border-slate-800 text-slate-300 hover:border-slate-700 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {referenceTab === 'upload' && (
            <div className="pt-1 space-y-2.5">
              <input
                ref={fileInputRef}
                type="file"
                accept=".txt,.md,.csv,.json,.html,.pdf"
                onChange={handleFileUpload}
                className="hidden"
              />
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-3.5 py-2 rounded-lg bg-[#171d2c] hover:bg-[#1e2538] border border-slate-700 text-xs font-medium text-slate-200 flex items-center gap-2 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-indigo-400" />
                  <span>Pilih File Modul / Bahan Ajar</span>
                </button>
                {uploadedFileName && (
                  <span className="text-xs text-emerald-300 flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5" />
                    {uploadedFileName}
                  </span>
                )}
              </div>
              {uploadedReferenceText && (
                <div className="space-y-2">
                  <textarea
                    rows={3}
                    value={uploadedReferenceText}
                    onChange={(e) => setUploadedReferenceText(e.target.value)}
                    className="w-full rounded-lg bg-[#0c1018] border border-slate-800 p-2.5 text-xs text-slate-200 focus:outline-hidden focus:ring-1 focus:ring-indigo-500"
                  />
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span className="tabular-nums">
                      {uploadedReferenceText.length.toLocaleString('id-ID')} karakter terbaca
                    </span>
                    <button
                      type="button"
                      onClick={() => handleSaveToMaterialBank('upload')}
                      className="text-indigo-400 hover:text-indigo-300 font-semibold cursor-pointer"
                    >
                      + Simpan ke Bank Materi
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {referenceTab === 'paste' && (
            <div className="pt-1 space-y-2">
              <textarea
                rows={4}
                value={pastedReferenceText}
                onChange={(e) => setPastedReferenceText(e.target.value)}
                placeholder="Tempel teks materi dari modul ajar, ringkasan buku, atau slide presentasi di sini..."
                className="w-full rounded-lg bg-[#0c1018] border border-slate-800 p-3 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-hidden focus:ring-1 focus:ring-indigo-500"
              />
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span className="tabular-nums">
                  {pastedReferenceText.trim().length.toLocaleString('id-ID')} karakter (±
                  {Math.ceil(pastedReferenceText.trim().length / 4).toLocaleString('id-ID')} token)
                </span>
                {pastedReferenceText.trim().length > 0 && (
                  <button
                    type="button"
                    onClick={() => handleSaveToMaterialBank('paste')}
                    className="text-indigo-400 hover:text-indigo-300 font-semibold cursor-pointer"
                  >
                    + Simpan ke Bank Materi
                  </button>
                )}
              </div>
            </div>
          )}

          {referenceTab === 'bank' && (
            <div className="pt-1 space-y-2">
              {materialBank.length === 0 ? (
                <p className="text-xs text-slate-400 py-2">
                  Belum ada materi tersimpan. Upload file atau tempel teks terlebih dahulu lalu klik Simpan ke Bank Materi.
                </p>
              ) : (
                <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                  {materialBank.map((item) => {
                    const selected = selectedBankId === item.id;
                    return (
                      <div
                        key={item.id}
                        className={`flex items-center justify-between gap-3 p-2.5 rounded-lg border text-xs transition-colors ${
                          selected
                            ? 'bg-indigo-500/15 border-indigo-500/60 text-white'
                            : 'bg-[#0c1018] border-slate-800 text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedBankId(item.id)}
                          className="flex-1 text-left min-w-0 cursor-pointer"
                        >
                          <div className="font-semibold truncate">{item.title}</div>
                          <div className="text-[11px] text-slate-400 tabular-nums">
                            {item.savedAt} · ±{Math.ceil(item.content.length / 4)} token
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteBankMaterial(item.id)}
                          className="text-slate-400 hover:text-rose-400 p-1 cursor-pointer shrink-0"
                          title="Hapus materi"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Error Notification */}
        {errorMsg && (
          <div className="p-3.5 text-xs text-rose-200 bg-rose-950/50 border border-rose-800/80 rounded-xl flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <div className="leading-relaxed">{errorMsg}</div>
          </div>
        )}

        {/* Primary Generate CTA Button */}
        <button
          type="submit"
          disabled={!canSubmit}
          className="w-full py-3.5 px-5 rounded-2xl bg-gradient-to-r from-[#7c6cf6] via-[#836cf8] to-[#906df7] hover:brightness-110 active:scale-[0.995] disabled:opacity-50 disabled:cursor-not-allowed transition-all flex items-center justify-between gap-3 shadow-lg shadow-indigo-950/50 cursor-pointer"
        >
          <span className="w-6 shrink-0" aria-hidden="true" />
          <div className="flex items-center gap-3 text-left">
            <div className="w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
              <Sparkles className="w-5 h-5 text-white" />
            </div>
            <div>
              <div className="text-sm sm:text-base font-bold text-white leading-tight tabular-nums">
                Generate {totalQuestions} Soal dengan AI
              </div>
              <div className="text-[11px] text-indigo-100/90 mt-0.5 tabular-nums">
                Perkiraan ± {estimatedSeconds} detik · soal tersimpan otomatis di Bank Soal
              </div>
            </div>
          </div>
          <ArrowRight className="w-5 h-5 text-white shrink-0" />
        </button>
      </form>

      {/* Bottom 3-Card Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-[#0d111a] border border-slate-800/90 rounded-2xl p-4 text-center space-y-1.5">
          <Zap className="w-5 h-5 text-amber-400 mx-auto" />
          <div className="text-[11px] text-slate-400">Ditenagai</div>
          <div className="text-xs font-bold text-white">AI Generatif</div>
        </div>
        <div className="bg-[#0d111a] border border-slate-800/90 rounded-2xl p-4 text-center space-y-1.5">
          <ShieldCheck className="w-5 h-5 text-emerald-400 mx-auto" />
          <div className="text-[11px] text-slate-400">Kualitas</div>
          <div className="text-xs font-bold text-white">Sesuai Jenjang</div>
        </div>
        <div className="bg-[#0d111a] border border-slate-800/90 rounded-2xl p-4 text-center space-y-1.5">
          <Clock className="w-5 h-5 text-indigo-400 mx-auto" />
          <div className="text-[11px] text-slate-400">Kecepatan</div>
          <div className="text-xs font-bold text-white tabular-nums">± 10–60 detik</div>
        </div>
      </div>

      {/* Results Section (Appears Below After Generation) */}
      {generatedPackage && !isLoading && (
        <div ref={resultsRef} className="space-y-4 pt-2">
          {noticeMsg && (
            <div className="p-3.5 rounded-xl bg-amber-950/40 border border-amber-800/60 text-amber-200 text-xs flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
              <span>{noticeMsg}</span>
            </div>
          )}

          {/* Top Action Bar */}
          <div className="bg-[#0d111a] border border-slate-800/90 rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4 shadow-sm">
            <div>
              <div className="flex items-center gap-2 text-xs">
                <span className="text-emerald-400 font-semibold">✓ Tersimpan di Bank Soal</span>
                <span className="text-slate-500" aria-hidden="true">·</span>
                <span className="text-slate-400">{generatedPackage.createdAt}</span>
              </div>
              <h2 className="text-base font-bold text-white mt-1">
                {generatedPackage.title}
              </h2>
              <div className="flex items-center gap-2 mt-0.5 text-xs text-slate-400">
                <span>{generatedPackage.subject}</span>
                <span aria-hidden="true">·</span>
                <span>{generatedPackage.grade}</span>
                <span aria-hidden="true">·</span>
                <span className="font-semibold text-slate-200 tabular-nums">
                  {generatedPackage.questions.length} Butir Soal
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleDirectSendToDrive}
                disabled={isSendingToDrive}
                className="px-3.5 py-2 text-xs font-semibold text-white bg-purple-600 hover:bg-purple-700 rounded-xl transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
                title={webAppUrl ? 'Buat langsung Google Form di Google Drive via Web App' : 'Atur Web App terlebih dahulu'}
              >
                <Sparkles className={`w-3.5 h-3.5 text-amber-300 ${isSendingToDrive ? 'animate-spin' : ''}`} />
                {isSendingToDrive ? 'Membuat di Drive...' : 'Buat Google Form'}
              </button>
              <button
                type="button"
                onClick={handleGenerateGas}
                className="px-3.5 py-2 text-xs font-medium text-slate-200 hover:text-white bg-slate-800 hover:bg-slate-700 rounded-xl transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                Kode Code.gs
              </button>
              <button
                type="button"
                onClick={() => onOpenDistribusi(generatedPackage)}
                className="px-3.5 py-2 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <ArrowRight className="w-3.5 h-3.5" />
                Distribusi / Token
              </button>
            </div>
          </div>

          {/* Direct Google Form Success View */}
          {directFormResult && (
            <div className="p-4 rounded-2xl bg-emerald-950/40 border border-emerald-800/80 space-y-3">
              <div className="flex items-center gap-2 text-emerald-400 text-xs font-bold">
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                <span>Google Form Berhasil Dibuat di Google Drive!</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                <a
                  href={safeExternalUrl(directFormResult.form_url)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="p-2.5 bg-slate-900/80 border border-slate-700 rounded-xl text-indigo-400 hover:text-indigo-300 flex items-center justify-between"
                >
                  <span className="font-semibold">Buka Form Siswa</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </a>
                <a
                  href={safeExternalUrl(directFormResult.edit_url)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="p-2.5 bg-slate-900/80 border border-slate-700 rounded-xl text-indigo-400 hover:text-indigo-300 flex items-center justify-between"
                >
                  <span className="font-semibold">Buka Editor Guru</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </a>
              </div>
            </div>
          )}

          {/* Questions Preview List */}
          <div className="space-y-3">
            {generatedPackage.questions.map((q, idx) => (
              <div
                key={q.id}
                className="bg-[#0d111a] border border-slate-800/90 rounded-2xl p-5 text-xs space-y-3 shadow-sm"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-slate-200 tabular-nums">No. {q.number}</span>
                    <span
                      className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${getQuestionTypeBadgeClass(q.type)}`}
                    >
                      {getQuestionTypeLabel(q.type)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                      {q.cognitiveLevel} · {q.points} Poin
                    </span>
                    <button
                      type="button"
                      onClick={() => removeQuestionItem(idx)}
                      className="text-slate-400 hover:text-rose-400 p-1 transition-colors cursor-pointer"
                      title="Hapus soal ini"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {q.stimulus && (
                  <p className="italic text-slate-300 bg-[#131824] p-3 rounded-xl border border-slate-800 leading-relaxed whitespace-pre-line">
                    {q.stimulus}
                  </p>
                )}

                <p className="font-medium text-slate-100 text-sm leading-relaxed whitespace-pre-line">
                  {q.question}
                </p>

                {q.options && q.options.length > 0 && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1">
                    {q.options.map((opt) => {
                      const isCorrectOpt = isOptionCorrect(opt, q);
                      return (
                        <div
                          key={opt.key}
                          className={`p-2.5 rounded-xl border text-xs flex items-center gap-2 ${
                            isCorrectOpt
                              ? 'bg-emerald-950/40 border-emerald-800 text-emerald-200 font-semibold'
                              : 'border-slate-800 text-slate-300'
                          }`}
                        >
                          {q.type === 'pgk_mcma' && (
                            <span
                              className={`w-4 h-4 rounded border flex items-center justify-center text-[10px] shrink-0 ${
                                isCorrectOpt
                                  ? 'bg-emerald-600 border-emerald-500 text-white'
                                  : 'border-slate-600 text-transparent'
                              }`}
                            >
                              ✓
                            </span>
                          )}
                          <span className="font-mono font-bold w-4 text-indigo-400">{opt.key}.</span>
                          <span>{opt.text}</span>
                        </div>
                      );
                    })}
                  </div>
                )}

                {q.type === 'pgk_kategori' && q.statements && q.statements.length > 0 && (
                  <div className="overflow-x-auto pt-1">
                    <table className="w-full text-xs border-collapse border border-slate-800 rounded-xl overflow-hidden">
                      <thead>
                        <tr className="bg-[#131824] text-slate-300">
                          <th className="p-2 border border-slate-800 text-left">Pernyataan</th>
                          {getCategoryLabels(q).map((lbl) => (
                            <th
                              key={lbl}
                              className="p-2 border border-slate-800 text-center w-24"
                            >
                              {lbl}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {q.statements.map((st, sIdx) => {
                          const labels = getCategoryLabels(q);
                          return (
                            <tr key={sIdx} className="border-t border-slate-800">
                              <td className="p-2 border border-slate-800 text-slate-200">
                                {sIdx + 1}. {st.text}
                              </td>
                              {labels.map((lbl) => {
                                const matched =
                                  st.correctCategory.trim().toLowerCase() === lbl.trim().toLowerCase();
                                return (
                                  <td
                                    key={lbl}
                                    className={`p-2 border border-slate-800 text-center font-bold ${
                                      matched
                                        ? 'bg-emerald-950/40 text-emerald-400'
                                        : 'text-slate-500'
                                    }`}
                                  >
                                    {matched ? '✓' : '—'}
                                  </td>
                                );
                              })}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="pt-2.5 text-[11px] text-slate-400 border-t border-slate-800/80 space-y-1">
                  <div className="font-semibold text-slate-200">
                    Kunci Jawaban: {q.correctAnswer}
                  </div>
                  <p className="text-slate-400 leading-relaxed">{q.explanation}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* MODAL 1: 5-Step AI Generation Progress Modal */}
      {isLoading && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-4 animate-in fade-in duration-200">
          <div className="w-full max-w-md bg-[#0c1322] border border-slate-800/80 rounded-3xl p-8 shadow-2xl space-y-6 text-slate-100">
            <div className="flex justify-center pt-1">
              <div className="w-20 h-20 rounded-full bg-gradient-to-tr from-cyan-500/20 via-indigo-500/30 to-purple-500/40 p-1 flex items-center justify-center shadow-[0_0_35px_rgba(79,70,229,0.35)]">
                <div className="w-16 h-16 rounded-full bg-gradient-to-b from-[#1b254b] to-[#0f172a] border border-indigo-400/50 flex items-center justify-center shadow-inner">
                  <Sparkles className="w-8 h-8 text-indigo-300 animate-pulse" />
                </div>
              </div>
            </div>

            <div className="text-center space-y-1">
              <h2 className="text-xl font-extrabold text-white tracking-tight tabular-nums">
                AI sedang menyusun {totalQuestions} soal
              </h2>
              <p className="text-sm font-medium text-slate-400">
                {topic} · {grade}
              </p>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-300 font-medium">{currentActionText}</span>
                <span className="text-slate-400 font-mono tabular-nums">{timerSeconds} dtk</span>
              </div>
              <div className="h-2 w-full bg-slate-800/80 rounded-full overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-teal-400 to-emerald-400 transition-all duration-300 rounded-full"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            </div>

            <div className="space-y-3.5 pt-1">
              {[
                { step: 1, label: 'Membaca topik, jenjang' },
                { step: 2, label: 'Menyusun pertanyaan sesuai tingkat kognitif' },
                { step: 3, label: 'Membuat pilihan jawaban & kunci' },
                { step: 4, label: 'Memeriksa kualitas & menghindari soal ganda' },
                { step: 5, label: 'Menyimpan ke Bank Soal' },
              ].map((item) => {
                const done = currentStep > item.step || (item.step === 5 && currentStep >= 5);
                const active = currentStep === item.step && item.step < 5;
                return (
                  <div key={item.step} className="flex items-center gap-3 text-xs">
                    {done ? (
                      <div className="w-5 h-5 rounded-full bg-emerald-500 text-slate-950 flex items-center justify-center font-bold text-xs shrink-0">
                        ✓
                      </div>
                    ) : active ? (
                      <div className="w-5 h-5 rounded-full border-2 border-indigo-400 text-indigo-400 flex items-center justify-center animate-pulse shrink-0">
                        <span className="w-2 h-2 rounded-full bg-indigo-400" />
                      </div>
                    ) : (
                      <div className="w-5 h-5 rounded-full border border-slate-700 shrink-0" />
                    )}
                    <span
                      className={
                        done
                          ? 'text-slate-200 font-medium'
                          : active
                            ? 'text-white font-semibold'
                            : 'text-slate-500'
                      }
                    >
                      {item.label}
                    </span>
                  </div>
                );
              })}
            </div>

            <div className="pt-2 text-center space-y-2 border-t border-slate-800/60">
              <p className="text-xs text-indigo-300/90 leading-relaxed px-2">
                Tips: unggah modul/buku Anda di Materi Referensi agar soal sesuai bahan ajar.
              </p>
              <p className="text-[11px] text-slate-500">Jangan tutup atau muat ulang halaman ini.</p>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2: Google Apps Script Modal */}
      {showGasModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div className="bg-[#0b1324] border border-slate-800 rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl text-slate-100">
            <div className="p-5 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-bold text-white">
                <FileSpreadsheet className="w-4 h-4 text-purple-400" />
                <span>Kode Google Apps Script: {generatedPackage?.title}</span>
              </div>
              <button
                type="button"
                onClick={() => setShowGasModal(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-3">
              <p className="text-xs text-slate-400">
                Salin dan tempel kode ini di <strong>script.google.com</strong> untuk membuat kuis Google Form mandiri:
              </p>
              <pre className="p-4 rounded-xl bg-slate-950 border border-slate-800 font-mono text-[11px] text-emerald-300 overflow-x-auto max-h-80 leading-relaxed">
                {gasScript}
              </pre>
            </div>

            <div className="p-5 border-t border-slate-800 flex items-center justify-between">
              <span className="text-[11px] text-slate-500">
                Dilengkapi kunci jawaban dan skor total 100
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowGasModal(false)}
                  className="px-3.5 py-1.5 text-xs text-slate-400 hover:text-white cursor-pointer"
                >
                  Tutup
                </button>
                <button
                  type="button"
                  onClick={copyToClipboard}
                  className="px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer shadow-xs"
                >
                  {isCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{isCopied ? 'Tersalin ke Clipboard!' : 'Salin Kode'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
