export const GEMINI_API_BASE_V1BETA = 'https://generativelanguage.googleapis.com/v1beta';

export const PREFERRED_GEMINI_MODELS = [
  'gemini-3.5-flash',
  'gemini-4-hydrogen',
  'gemini-3-flash-preview',
  'gemini-2.5-flash',
  'gemini-3.1-flash-lite',
  'gemini-3.1-flash-lite-preview',
  'gemini-2.5-flash-lite',
  'gemini-3.1-pro-preview',
] as const;

const EXCLUDED_MODEL_PATTERNS = [
  'embedding',
  'imagen',
  'veo',
  'lyria',
  '-tts',
  'transcribe',
  '-live',
  'omni',
  'genie',
  '-image',
  'decision',
  'aqa',
  'gemini-1.0',
  'gemini-1.5',
  'gemini-2.0',
  'gemini-pro',
  'gemini-2.5-pro',
];

export interface GeminiModelInfo {
  name: string; // e.g. "models/gemini-3.5-flash"
  baseName: string; // e.g. "gemini-3.5-flash"
  displayName: string;
  supportedGenerationMethods: string[];
  supportsGenerateContent: boolean;
}

export interface GeminiErrorDetails {
  status: number;
  message: string;
  friendlyMessage: string;
  isAuthFailure: boolean;
  isRetryable: boolean;
}

export class GeminiApiError extends Error {
  status: number;
  friendlyMessage: string;
  isAuthFailure: boolean;
  isRetryable: boolean;

  constructor(details: GeminiErrorDetails) {
    super(details.message);
    this.name = 'GeminiApiError';
    this.status = details.status;
    this.friendlyMessage = details.friendlyMessage;
    this.isAuthFailure = details.isAuthFailure;
    this.isRetryable = details.isRetryable;
  }
}

const MODEL_CACHE_TTL_MS = 5 * 60 * 1000;
let cachedModels: { fetchedAt: number; keyFingerprint: string; models: GeminiModelInfo[] } | null = null;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function getServerGeminiApiKey(): string | null {
  const rawKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
  const cleanKey = rawKey.replace(/^['"]+|['"]+$/g, '').trim();
  if (!cleanKey || cleanKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return cleanKey;
}

export function redactGeminiSecrets(input: string, apiKey?: string | null): string {
  let out = String(input || '');
  if (apiKey && apiKey.length >= 6) {
    out = out.split(apiKey).join('[REDACTED]');
  }
  out = out.replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED]');
  out = out.replace(/AQ\.[0-9A-Za-z\-_]{20,}/g, '[REDACTED]');
  out = out.replace(/([?&]key=)[^&\s"']+/gi, '$1[REDACTED]');
  return out;
}

export function normalizeModelName(rawName: string): string {
  return String(rawName || '')
    .trim()
    .replace(/^models\//i, '');
}

function isUsableTextModel(baseName: string, supportedMethods: string[]): boolean {
  if (!supportedMethods.includes('generateContent')) return false;
  const lower = baseName.toLowerCase();
  if (!lower.startsWith('gemini-')) return false;
  if (EXCLUDED_MODEL_PATTERNS.some((pattern) => lower.includes(pattern))) {
    return false;
  }
  return true;
}

export function classifyGeminiError(
  err: any,
  wasTimedOut = false,
  apiKey?: string | null
): GeminiErrorDetails {
  const rawMessage = redactGeminiSecrets(String(err?.message || err || '').trim(), apiKey);
  let parsedCode: number | undefined;
  let parsedStatus = '';
  let parsedMsg = '';

  const jsonStart = rawMessage.indexOf('{');
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(rawMessage.slice(jsonStart));
      const inner = parsed?.error || parsed;
      if (typeof inner?.code === 'number') parsedCode = inner.code;
      if (typeof inner?.status === 'string') parsedStatus = inner.status;
      if (typeof inner?.message === 'string') parsedMsg = redactGeminiSecrets(inner.message, apiKey);
    } catch {
      // Abaikan jika bukan JSON
    }
  }

  const numericCode = Number(err?.status || err?.response?.status || err?.code || parsedCode || 0) || 0;
  const upperMsg = `${rawMessage} ${parsedStatus} ${parsedMsg}`.toUpperCase();
  const displayMsg = parsedMsg || rawMessage || 'Terjadi gangguan pada layanan Gemini API.';

  if (
    numericCode === 401 ||
    upperMsg.includes('UNAUTHENTICATED') ||
    upperMsg.includes('INVALID_API_KEY') ||
    upperMsg.includes('INCORRECT API KEY') ||
    upperMsg.includes('CREDENTIALS')
  ) {
    return {
      status: 401,
      message: displayMsg,
      friendlyMessage:
        'Autentikasi Gemini API gagal (401). Periksa kembali GEMINI_API_KEY pada panel Settings > Secrets.',
      isAuthFailure: true,
      isRetryable: false,
    };
  }

  if (
    numericCode === 403 ||
    upperMsg.includes('PERMISSION_DENIED') ||
    upperMsg.includes('API_KEY_INVALID') ||
    upperMsg.includes('API KEY NOT VALID')
  ) {
    const status = numericCode === 400 ? 400 : 403;
    return {
      status,
      message: displayMsg,
      friendlyMessage: `Izin akses Gemini API ditolak (${status}). Pastikan API Key valid dan aktif di Google AI Studio.`,
      isAuthFailure: true,
      isRetryable: false,
    };
  }

  if (
    numericCode === 404 ||
    upperMsg.includes('NOT_FOUND') ||
    upperMsg.includes('IS NOT FOUND FOR API VERSION') ||
    upperMsg.includes('NOT SUPPORTED FOR GENERATECONTENT')
  ) {
    return {
      status: 404,
      message: displayMsg,
      friendlyMessage:
        'Model AI atau endpoint tidak tersedia (404). Sistem akan mencoba model alternatif yang didukung secara otomatis.',
      isAuthFailure: false,
      isRetryable: false,
    };
  }

  if (numericCode === 400 || upperMsg.includes('INVALID_ARGUMENT')) {
    return {
      status: 400,
      message: displayMsg,
      friendlyMessage: `Permintaan ke Gemini API tidak valid (400): ${displayMsg.slice(0, 180)}`,
      isAuthFailure: false,
      isRetryable: false,
    };
  }

  if (
    numericCode === 429 ||
    upperMsg.includes('RESOURCE_EXHAUSTED') ||
    upperMsg.includes('RATE_LIMIT') ||
    upperMsg.includes('INSUFFICIENT_QUOTA')
  ) {
    return {
      status: 429,
      message: displayMsg,
      friendlyMessage:
        'Batas kuota permintaan Gemini API sedang penuh (429). Silakan tunggu sejenak lalu coba lagi.',
      isAuthFailure: false,
      isRetryable: true,
    };
  }

  if (
    wasTimedOut ||
    numericCode === 504 ||
    err?.name === 'AbortError' ||
    upperMsg.includes('DEADLINE_EXCEEDED') ||
    upperMsg.includes('ETIMEDOUT') ||
    upperMsg.includes('MELEBIHI BATAS WAKTU') ||
    upperMsg.includes('TIMEOUT')
  ) {
    return {
      status: 504,
      message: displayMsg,
      friendlyMessage:
        'Permintaan ke Gemini API melebihi batas waktu (Timeout). Coba kurangi jumlah soal atau coba kembali.',
      isAuthFailure: false,
      isRetryable: true,
    };
  }

  if (
    upperMsg.includes('FORMAT JSON') ||
    (upperMsg.includes('RESPONS') && upperMsg.includes('KOSONG')) ||
    upperMsg.includes('QUESTIONS KOSONG') ||
    err instanceof SyntaxError
  ) {
    return {
      status: 502,
      message: displayMsg,
      friendlyMessage:
        'Respons AI tidak lengkap atau bukan JSON valid (502). Silakan ulangi atau kurangi jumlah soal.',
      isAuthFailure: false,
      isRetryable: true,
    };
  }

  const serverCode = numericCode === 500 || numericCode === 502 || numericCode === 503 ? numericCode : 503;
  return {
    status: serverCode,
    message: displayMsg,
    friendlyMessage: `Layanan AI Gemini sedang sibuk atau mengalami gangguan sementara (${serverCode}). Silakan coba kembali beberapa saat lagi.`,
    isAuthFailure: false,
    isRetryable: true,
  };
}

export function invalidateGeminiModelsCache(): void {
  cachedModels = null;
}

/**
 * Mengambil daftar model yang tersedia pada API Key melalui Gemini API v1beta ListModels.
 */
export async function getAvailableModels(forceRefresh = false): Promise<GeminiModelInfo[]> {
  const apiKey = getServerGeminiApiKey();
  if (!apiKey) {
    throw new GeminiApiError({
      status: 500,
      message: 'GEMINI_API_KEY belum dikonfigurasi pada server.',
      friendlyMessage:
        'Kunci Gemini API (GEMINI_API_KEY) belum dikonfigurasi pada server. Silakan periksa panel Settings > Secrets.',
      isAuthFailure: true,
      isRetryable: false,
    });
  }

  const keyFingerprint = `${apiKey.slice(0, 4)}:${apiKey.length}`;
  if (
    !forceRefresh &&
    cachedModels &&
    cachedModels.keyFingerprint === keyFingerprint &&
    Date.now() - cachedModels.fetchedAt < MODEL_CACHE_TTL_MS
  ) {
    return cachedModels.models;
  }

  const collected: GeminiModelInfo[] = [];
  let pageToken = '';

  for (let page = 0; page < 5; page++) {
    const url = pageToken
      ? `${GEMINI_API_BASE_V1BETA}/models?pageSize=100&pageToken=${encodeURIComponent(pageToken)}`
      : `${GEMINI_API_BASE_V1BETA}/models?pageSize=100`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    let timedOut = false;

    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          'x-goog-api-key': apiKey,
          'User-Agent': 'aistudio-build',
        },
        signal: controller.signal,
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        const details = classifyGeminiError(
          { status: res.status, message: `HTTP ${res.status}: ${errBody}` },
          false,
          apiKey
        );
        throw new GeminiApiError(details);
      }

      const data = (await res.json()) as {
        models?: Array<{
          name?: string;
          displayName?: string;
          supportedGenerationMethods?: string[];
        }>;
        nextPageToken?: string;
      };

      const rawModels = Array.isArray(data?.models) ? data.models : [];
      for (const m of rawModels) {
        const name = String(m?.name || '').trim();
        const baseName = normalizeModelName(name);
        if (!baseName) continue;
        const methods = Array.isArray(m?.supportedGenerationMethods)
          ? m.supportedGenerationMethods.map((x) => String(x))
          : [];
        const supportsGenerateContent = methods.includes('generateContent');
        collected.push({
          name: name || `models/${baseName}`,
          baseName,
          displayName: String(m?.displayName || baseName),
          supportedGenerationMethods: methods,
          supportsGenerateContent,
        });
      }

      pageToken = String(data?.nextPageToken || '').trim();
      if (!pageToken) break;
    } catch (err: any) {
      if (err instanceof GeminiApiError) throw err;
      timedOut = err?.name === 'AbortError';
      throw new GeminiApiError(classifyGeminiError(err, timedOut, apiKey));
    } finally {
      clearTimeout(timer);
    }
  }

  cachedModels = {
    fetchedAt: Date.now(),
    keyFingerprint,
    models: collected,
  };
  return collected;
}

/**
 * Memeriksa apakah nama model tersedia pada API Key dan mendukung generateContent.
 */
export async function checkModelAvailability(
  modelName: string,
  forceRefresh = false
): Promise<{ available: boolean; model?: GeminiModelInfo; reason?: string }> {
  const target = normalizeModelName(modelName);
  if (!target) {
    return { available: false, reason: 'Nama model kosong.' };
  }
  const models = await getAvailableModels(forceRefresh);
  const matched = models.find((m) => m.baseName.toLowerCase() === target.toLowerCase());
  if (!matched) {
    return {
      available: false,
      reason: `Model '${target}' tidak ditemukan dalam daftar ListModels API Key Anda.`,
    };
  }
  if (!matched.supportsGenerateContent) {
    return {
      available: false,
      model: matched,
      reason: `Model '${target}' tidak mendukung metode generateContent.`,
    };
  }
  return { available: true, model: matched };
}

/**
 * Memilih model terbaik yang tersedia (memprioritaskan gemini-3.5-flash apabila tersedia)
 * beserta daftar fallback terurut.
 */
export async function selectWorkingModel(
  preferredCandidates: readonly string[] = PREFERRED_GEMINI_MODELS,
  forceRefresh = false
): Promise<{
  selectedModel: string;
  orderedCandidates: string[];
  availableModels: GeminiModelInfo[];
  usedFallback: boolean;
  preferredPrimaryAvailable: boolean;
}> {
  let models: GeminiModelInfo[] = [];
  let listFailed = false;

  try {
    models = await getAvailableModels(forceRefresh);
  } catch (err: any) {
    if (err instanceof GeminiApiError && err.isAuthFailure) {
      throw err;
    }
    try {
      await sleep(500);
      models = await getAvailableModels(true);
    } catch (retryErr: any) {
      if (retryErr instanceof GeminiApiError && retryErr.isAuthFailure) {
        throw retryErr;
      }
      listFailed = true;
    }
  }

  if (listFailed) {
    const fallbackList = Array.from(new Set(preferredCandidates.map(normalizeModelName)));
    return {
      selectedModel: fallbackList[0] || 'gemini-3.5-flash',
      orderedCandidates: fallbackList,
      availableModels: [],
      usedFallback: true,
      preferredPrimaryAvailable: false,
    };
  }

  const usable = models.filter((m) => isUsableTextModel(m.baseName, m.supportedGenerationMethods));
  const usableByLower = new Map(usable.map((m) => [m.baseName.toLowerCase(), m.baseName]));

  const ordered: string[] = [];
  for (const cand of preferredCandidates) {
    const norm = normalizeModelName(cand).toLowerCase();
    const matched = usableByLower.get(norm);
    if (matched && !ordered.includes(matched)) {
      ordered.push(matched);
    }
  }

  const paidOnlyTiers = new Set(['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-argon']);
  // Tambahkan model gemini aktif lain dari ListModels yang mendukung generateContent sebagai cadangan
  for (const m of usable) {
    if (!paidOnlyTiers.has(m.baseName.toLowerCase()) && !ordered.includes(m.baseName)) {
      ordered.push(m.baseName);
    }
  }
  for (const m of usable) {
    if (paidOnlyTiers.has(m.baseName.toLowerCase()) && !ordered.includes(m.baseName)) {
      ordered.push(m.baseName);
    }
  }

  if (ordered.length === 0) {
    throw new GeminiApiError({
      status: 404,
      message: 'Tidak ada model Gemini yang mendukung generateContent pada API Key ini.',
      friendlyMessage:
        'Tidak ditemukan model Gemini yang mendukung generateContent pada API Key Anda (404).',
      isAuthFailure: false,
      isRetryable: false,
    });
  }

  const preferredPrimary = normalizeModelName(preferredCandidates[0] || 'gemini-3.5-flash').toLowerCase();
  const preferredPrimaryAvailable = ordered[0].toLowerCase() === preferredPrimary;

  return {
    selectedModel: ordered[0],
    orderedCandidates: ordered,
    availableModels: usable,
    usedFallback: !preferredPrimaryAvailable,
    preferredPrimaryAvailable,
  };
}

export interface GenerateGeminiContentParams<T = string> {
  prompt: string;
  jsonPromptInstruction?: string;
  systemInstruction?: string;
  responseMimeType?: string;
  responseSchema?: unknown;
  maxOutputTokens?: number;
  timeoutMs?: number;
  maxRetriesPerModel?: number;
  preferredCandidates?: readonly string[];
  abortSignal?: AbortSignal;
  parseResult?: (rawText: string, usedModel: string, attempt: number) => T;
}

export interface GenerateGeminiContentResult<T = string> {
  text: string;
  parsed: T;
  modelUsed: string;
  attempt: number;
  elapsedMs: number;
  attemptsLog: string[];
  availableModelsCount: number;
}

/**
 * Memanggil Gemini API v1beta :generateContent secara aman dengan deteksi ListModels otomatis,
 * retry terbatas dengan exponential backoff + jitter, serta fallback model otomatis.
 */
export async function generateGeminiContent<T = string>(
  params: GenerateGeminiContentParams<T>
): Promise<GenerateGeminiContentResult<T>> {
  const apiKey = getServerGeminiApiKey();
  if (!apiKey) {
    throw new GeminiApiError({
      status: 500,
      message: 'GEMINI_API_KEY belum dikonfigurasi pada server.',
      friendlyMessage:
        'Kunci Gemini API (GEMINI_API_KEY) belum dikonfigurasi pada server. Silakan periksa panel Settings > Secrets.',
      isAuthFailure: true,
      isRetryable: false,
    });
  }

  const selection = await selectWorkingModel(params.preferredCandidates || PREFERRED_GEMINI_MODELS);
  const candidates = selection.orderedCandidates.slice(0, 6);
  const maxRetriesPerModel = Math.min(Math.max(params.maxRetriesPerModel ?? 2, 1), 3);
  const timeoutMs = Math.min(Math.max(params.timeoutMs ?? 35000, 5000), 90000);
  const attemptsLog: string[] = [];

  let lastErrorDetails: GeminiErrorDetails = {
    status: 503,
    message: 'Semua model gagal merespons.',
    friendlyMessage:
      'Layanan AI Gemini sedang sibuk atau tidak tersedia sementara. Silakan coba lagi.',
    isAuthFailure: false,
    isRetryable: true,
  };

  outerLoop: for (const model of candidates) {
    for (let attempt = 1; attempt <= maxRetriesPerModel; attempt++) {
      if (params.abortSignal?.aborted) {
        break outerLoop;
      }

      const useStrictSchema = Boolean(params.responseSchema) && attempt === 1;
      const attemptStart = Date.now();
      const controller = new AbortController();
      let timedOut = false;

      const onParentAbort = () => controller.abort();
      params.abortSignal?.addEventListener('abort', onParentAbort, { once: true });

      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);

      try {
        const effectivePrompt =
          !useStrictSchema && params.jsonPromptInstruction
            ? params.jsonPromptInstruction
            : params.prompt;

        const generationConfig: Record<string, unknown> = {};
        if (params.responseMimeType && (useStrictSchema || !params.jsonPromptInstruction)) {
          generationConfig.responseMimeType = params.responseMimeType;
        }
        if (useStrictSchema && params.responseSchema) {
          generationConfig.responseSchema = params.responseSchema;
        }
        if (typeof params.maxOutputTokens === 'number' && params.maxOutputTokens > 0) {
          generationConfig.maxOutputTokens = params.maxOutputTokens;
        }

        const requestBody: Record<string, unknown> = {
          contents: [
            {
              role: 'user',
              parts: [{ text: effectivePrompt }],
            },
          ],
        };
        if (params.systemInstruction) {
          requestBody.systemInstruction = {
            parts: [{ text: params.systemInstruction }],
          };
        }
        if (Object.keys(generationConfig).length > 0) {
          requestBody.generationConfig = generationConfig;
        }

        const endpoint = `${GEMINI_API_BASE_V1BETA}/models/${encodeURIComponent(model)}:generateContent`;
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
            'User-Agent': 'aistudio-build',
          },
          body: JSON.stringify(requestBody),
          signal: controller.signal,
        });

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          throw { status: res.status, message: `HTTP ${res.status}: ${errText}` };
        }

        const payload = (await res.json()) as {
          candidates?: Array<{
            content?: { parts?: Array<{ text?: string }> };
          }>;
        };

        const rawText = String(
          payload?.candidates?.[0]?.content?.parts
            ?.map((p) => p?.text || '')
            .join('') || ''
        ).trim();

        if (!rawText) {
          throw new Error('Respons Gemini API kosong.');
        }

        const parsed = params.parseResult
          ? params.parseResult(rawText, model, attempt)
          : (rawText as unknown as T);

        const elapsedMs = Date.now() - attemptStart;
        return {
          text: rawText,
          parsed,
          modelUsed: model,
          attempt,
          elapsedMs,
          attemptsLog,
          availableModelsCount: selection.availableModels.length,
        };
      } catch (err: any) {
        if (params.abortSignal?.aborted && !timedOut) {
          break outerLoop;
        }

        const elapsedMs = Date.now() - attemptStart;
        const details = classifyGeminiError(err, timedOut, apiKey);
        lastErrorDetails = details;

        attemptsLog.push(
          `${model}#${attempt}:${details.status}(${elapsedMs}ms): ${details.message.slice(0, 120)}`
        );

        if (details.isAuthFailure) {
          break outerLoop;
        }

        // Pada 404 model/endpoint, invalidasi cache dan segera pindah ke model berikutnya
        if (details.status === 404) {
          invalidateGeminiModelsCache();
          break;
        }

        // Jika 400 dengan strict schema pada percobaan 1, coba ulang sekali tanpa schema sebelum pindah model
        const isSchemaReject =
          details.status === 400 &&
          useStrictSchema &&
          attempt < maxRetriesPerModel;

        if ((!details.isRetryable && !isSchemaReject) || attempt === maxRetriesPerModel) {
          break;
        }

        const baseDelayMs = Math.pow(2, attempt) * 1000;
        const jitterMs = Math.floor(Math.random() * 350);
        await sleep(baseDelayMs + jitterMs);
      } finally {
        clearTimeout(timer);
        params.abortSignal?.removeEventListener('abort', onParentAbort);
      }
    }
  }

  throw new GeminiApiError(lastErrorDetails);
}

/**
 * Menguji koneksi Gemini API v1beta, mengambil daftar model via ListModels,
 * memilih model yang bekerja (prioritas gemini-3.5-flash), dan memverifikasi generateContent.
 */
export async function testGeminiConnection(): Promise<{
  connected: boolean;
  status: number;
  apiVersion: 'v1beta';
  selectedModel: string | null;
  preferredPrimaryModel: string;
  preferredPrimaryAvailable: boolean;
  availableModels: string[];
  totalAvailableModels: number;
  latencyMs: number;
  message: string;
}> {
  const start = Date.now();
  const preferredPrimaryModel = 'gemini-3.5-flash';
  const apiKey = getServerGeminiApiKey();

  if (!apiKey) {
    return {
      connected: false,
      status: 500,
      apiVersion: 'v1beta',
      selectedModel: null,
      preferredPrimaryModel,
      preferredPrimaryAvailable: false,
      availableModels: [],
      totalAvailableModels: 0,
      latencyMs: Date.now() - start,
      message:
        'API Key Gemini belum dikonfigurasi pada server. Periksa GEMINI_API_KEY di panel Settings > Secrets.',
    };
  }

  try {
    const selection = await selectWorkingModel(PREFERRED_GEMINI_MODELS, true);
    const generationResult = await generateGeminiContent<string>({
      prompt: 'Balas hanya dengan satu kata: OK',
      maxOutputTokens: 16,
      timeoutMs: 15000,
      maxRetriesPerModel: 1,
      preferredCandidates: selection.orderedCandidates,
    });

    const latencyMs = Date.now() - start;
    const preferredCheck = await checkModelAvailability(preferredPrimaryModel);
    const availableNames = selection.availableModels.map((m) => m.baseName);

    return {
      connected: true,
      status: 200,
      apiVersion: 'v1beta',
      selectedModel: generationResult.modelUsed,
      preferredPrimaryModel,
      preferredPrimaryAvailable: preferredCheck.available,
      availableModels: availableNames.slice(0, 12),
      totalAvailableModels: availableNames.length,
      latencyMs,
      message: preferredCheck.available
        ? `Terhubung ke Gemini API v1beta (${generationResult.modelUsed}).`
        : `Terhubung ke Gemini API v1beta menggunakan model alternatif ${generationResult.modelUsed} (${preferredPrimaryModel} tidak tersedia pada key ini).`,
    };
  } catch (err: any) {
    const details =
      err instanceof GeminiApiError
        ? err
        : classifyGeminiError(err, false, apiKey);

    return {
      connected: false,
      status: details.status,
      apiVersion: 'v1beta',
      selectedModel: null,
      preferredPrimaryModel,
      preferredPrimaryAvailable: false,
      availableModels: [],
      totalAvailableModels: 0,
      latencyMs: Date.now() - start,
      message: details.friendlyMessage,
    };
  }
}
