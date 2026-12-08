import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export type RateLimitBackend =
  | 'redis_rest'
  | 'redis_unavailable'
  | 'shared_file'
  | 'memory';

export interface RateLimitCheckResult {
  allowed: boolean;
  unavailable?: boolean;
  retryAfterSec: number;
  backend: RateLimitBackend;
  reason?: string;
}

export interface RedisRestStatusInfo {
  configured: boolean;
  urlHost: string | null;
  tokenConfigured: boolean;
  connected: boolean;
  latencyMs?: number;
  checkedAt: string;
  error?: string;
}

interface StoredBucketEntry {
  count: number;
  resetAt: number;
}

const memoryBuckets = new Map<string, StoredBucketEntry>();
const LOCK_STALE_MS = 2000;
const LOCK_WAIT_TIMEOUT_MS = 300;
const MAX_BUCKETS = 5000;
const DEFAULT_REDIS_TIMEOUT_MS = 2500;

function resolveActiveDataDir(overrideDir?: string): string {
  const candidate = String(
    overrideDir ?? process.env.SOALPINTAR_DATA_DIR ?? ''
  ).trim();
  return candidate || process.cwd();
}

function resolveRateLimitFilePath(overrideDir?: string): string {
  return path.resolve(resolveActiveDataDir(overrideDir), '.soalpintar-rate-limits.json');
}

function sleepSync(ms: number): void {
  const sab = new SharedArrayBuffer(4);
  const view = new Int32Array(sab);
  Atomics.wait(view, 0, 0, Math.max(1, ms));
}

function redactSecretValue(text: string, secret?: string): string {
  let out = String(text || '');
  if (secret && secret.length >= 4) {
    out = out.split(secret).join('[REDACTED]');
  }
  return out.replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]');
}

function pruneBucketsMap(mapObj: Record<string, StoredBucketEntry>, now: number): void {
  const keys = Object.keys(mapObj);
  for (const k of keys) {
    const entry = mapObj[k];
    if (!entry || typeof entry.resetAt !== 'number' || entry.resetAt <= now) {
      delete mapObj[k];
    }
  }
  const remaining = Object.keys(mapObj);
  if (remaining.length > MAX_BUCKETS) {
    remaining.sort((a, b) => (mapObj[a]?.resetAt || 0) - (mapObj[b]?.resetAt || 0));
    const excess = remaining.length - MAX_BUCKETS;
    for (let i = 0; i < excess; i += 1) {
      delete mapObj[remaining[i]];
    }
  }
}

function withFileLock<T>(filePath: string, fn: () => T): T {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const lockPath = `${filePath}.lock`;
  const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
  let acquired = false;

  while (!acquired) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeFileSync(fd, `${process.pid}:${Date.now()}`, 'utf-8');
      } finally {
        fs.closeSync(fd);
      }
      acquired = true;
    } catch (err: any) {
      if (err?.code !== 'EEXIST') {
        throw err;
      }
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {
        // Lock removed concurrently; retry immediately
      }
      if (Date.now() >= deadline) {
        throw new Error('Timed out waiting for shared rate-limit lock');
      }
      sleepSync(5);
    }
  }

  try {
    return fn();
  } finally {
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // Ignore cleanup error
    }
  }
}

function readBucketsFile(filePath: string): Record<string, StoredBucketEntry> {
  try {
    if (!fs.existsSync(filePath)) return {};
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, StoredBucketEntry> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (
        v &&
        typeof v === 'object' &&
        typeof (v as any).count === 'number' &&
        typeof (v as any).resetAt === 'number'
      ) {
        out[k] = {
          count: Math.max(0, Math.floor((v as any).count)),
          resetAt: (v as any).resetAt,
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeBucketsFileAtomically(
  filePath: string,
  buckets: Record<string, StoredBucketEntry>
): void {
  const tempPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tempPath, JSON.stringify(buckets), 'utf-8');
    fs.renameSync(tempPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

function consumeInMemory(
  bucketKey: string,
  maxAttempts: number,
  windowMs: number
): RateLimitCheckResult {
  const now = Date.now();
  const existing = memoryBuckets.get(bucketKey);
  if (!existing || existing.resetAt <= now) {
    memoryBuckets.set(bucketKey, { count: 1, resetAt: now + windowMs });
    if (memoryBuckets.size > MAX_BUCKETS) {
      for (const [k, v] of memoryBuckets.entries()) {
        if (v.resetAt <= now) memoryBuckets.delete(k);
      }
    }
    return { allowed: true, retryAfterSec: 0, backend: 'memory' };
  }
  if (existing.count >= maxAttempts) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
      backend: 'memory',
    };
  }
  existing.count += 1;
  return { allowed: true, retryAfterSec: 0, backend: 'memory' };
}

export function getRedisRestConfig(): { url: string; urlHost: string; token: string } | null {
  const rawUrl = String(
    process.env.RATE_LIMIT_REDIS_REST_URL ||
      process.env.UPSTASH_REDIS_REST_URL ||
      ''
  ).trim();
  const token = String(
    process.env.RATE_LIMIT_REDIS_REST_TOKEN ||
      process.env.UPSTASH_REDIS_REST_TOKEN ||
      ''
  ).trim();
  if (!rawUrl || !token) return null;

  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (!parsed.hostname) return null;
    const normalizedPath = parsed.pathname.replace(/\/+$/, '');
    const normalizedUrl = `${parsed.origin}${normalizedPath === '/' ? '' : normalizedPath}`;
    return { url: normalizedUrl, urlHost: parsed.host, token };
  } catch {
    return null;
  }
}

export async function testRedisConnection(
  timeoutMs = DEFAULT_REDIS_TIMEOUT_MS
): Promise<RedisRestStatusInfo> {
  const checkedAt = new Date().toISOString();
  const cfg = getRedisRestConfig();
  const rawUrlPresent = Boolean(
    String(
      process.env.RATE_LIMIT_REDIS_REST_URL || process.env.UPSTASH_REDIS_REST_URL || ''
    ).trim()
  );
  const rawTokenPresent = Boolean(
    String(
      process.env.RATE_LIMIT_REDIS_REST_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || ''
    ).trim()
  );

  if (!cfg) {
    return {
      configured: false,
      urlHost: null,
      tokenConfigured: rawTokenPresent,
      connected: false,
      checkedAt,
      error: rawUrlPresent || rawTokenPresent
        ? 'Konfigurasi RATE_LIMIT_REDIS_REST_URL atau RATE_LIMIT_REDIS_REST_TOKEN belum lengkap atau format URL tidak valid.'
        : 'RATE_LIMIT_REDIS_REST_URL dan RATE_LIMIT_REDIS_REST_TOKEN belum dikonfigurasi.',
    };
  }

  const startedAt = Date.now();
  try {
    const res = await fetch(`${cfg.url}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([['PING']]),
      signal: AbortSignal.timeout(Math.max(500, timeoutMs)),
    });

    const latencyMs = Math.max(0, Date.now() - startedAt);
    if (!res.ok) {
      return {
        configured: true,
        urlHost: cfg.urlHost,
        tokenConfigured: true,
        connected: false,
        latencyMs,
        checkedAt,
        error: `Endpoint Redis REST merespons HTTP ${res.status}.`,
      };
    }

    const payload = (await res.json()) as unknown;
    const firstResult = Array.isArray(payload)
      ? (payload[0] as { result?: unknown; error?: unknown } | undefined)
      : (payload as { result?: unknown; error?: unknown } | undefined);

    if (firstResult?.error) {
      return {
        configured: true,
        urlHost: cfg.urlHost,
        tokenConfigured: true,
        connected: false,
        latencyMs,
        checkedAt,
        error: redactSecretValue(String(firstResult.error), cfg.token),
      };
    }

    const pingResult = String(firstResult?.result || '').trim().toUpperCase();
    if (pingResult !== 'PONG') {
      return {
        configured: true,
        urlHost: cfg.urlHost,
        tokenConfigured: true,
        connected: false,
        latencyMs,
        checkedAt,
        error: 'Respons Redis PING bukan PONG.',
      };
    }

    return {
      configured: true,
      urlHost: cfg.urlHost,
      tokenConfigured: true,
      connected: true,
      latencyMs,
      checkedAt,
    };
  } catch (err: any) {
    return {
      configured: true,
      urlHost: cfg.urlHost,
      tokenConfigured: true,
      connected: false,
      latencyMs: Math.max(0, Date.now() - startedAt),
      checkedAt,
      error: redactSecretValue(
        err?.message || 'Gagal menghubungi endpoint Redis REST.',
        cfg.token
      ),
    };
  }
}

async function consumeRedisRest(
  cfg: { url: string; token: string },
  bucketKey: string,
  maxAttempts: number,
  windowMs: number,
  timeoutMs = DEFAULT_REDIS_TIMEOUT_MS
): Promise<RateLimitCheckResult | null> {
  const redisKey = `soalpintar:rl:${crypto
    .createHash('sha256')
    .update(bucketKey)
    .digest('hex')}`;
  try {
    const res = await fetch(`${cfg.url}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([
        ['INCR', redisKey],
        ['PEXPIRE', redisKey, String(windowMs), 'NX'],
        ['PTTL', redisKey],
      ]),
      signal: AbortSignal.timeout(Math.max(500, timeoutMs)),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Array<{ result?: unknown; error?: unknown }>;
    if (!Array.isArray(data) || data.length < 3) return null;
    if (data.some((entry) => entry && entry.error !== undefined && entry.error !== null)) {
      return null;
    }
    const count = Number(data[0]?.result);
    const ttlMsRaw = Number(data[2]?.result);
    const ttlMs = Number.isFinite(ttlMsRaw) && ttlMsRaw > 0 ? ttlMsRaw : windowMs;
    if (!Number.isFinite(count) || count < 1) return null;
    if (count > maxAttempts) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil(ttlMs / 1000)),
        backend: 'redis_rest',
      };
    }
    return { allowed: true, retryAfterSec: 0, backend: 'redis_rest' };
  } catch {
    return null;
  }
}

export async function consumeRateLimit(
  bucketKey: string,
  maxAttempts: number,
  windowMs: number,
  options?: { dataDir?: string; failClosed?: boolean; timeoutMs?: number }
): Promise<RateLimitCheckResult> {
  const redisCfg = getRedisRestConfig();
  if (options?.failClosed) {
    if (!redisCfg) {
      return {
        allowed: false,
        unavailable: true,
        retryAfterSec: 60,
        backend: 'redis_unavailable',
        reason: 'redis_not_configured',
      };
    }
    const redisResult = await consumeRedisRest(
      redisCfg,
      bucketKey,
      maxAttempts,
      windowMs,
      options.timeoutMs
    );
    if (!redisResult) {
      return {
        allowed: false,
        unavailable: true,
        retryAfterSec: 60,
        backend: 'redis_unavailable',
        reason: 'redis_connection_failed',
      };
    }
    return redisResult;
  }

  if (redisCfg) {
    const redisResult = await consumeRedisRest(
      redisCfg,
      bucketKey,
      maxAttempts,
      windowMs,
      options?.timeoutMs
    );
    if (redisResult) {
      return redisResult;
    }
  }

  const filePath = resolveRateLimitFilePath(options?.dataDir);
  try {
    return withFileLock(filePath, () => {
      const now = Date.now();
      const buckets = readBucketsFile(filePath);
      pruneBucketsMap(buckets, now);
      const existing = buckets[bucketKey];
      if (!existing || existing.resetAt <= now) {
        const nextEntry = { count: 1, resetAt: now + windowMs };
        buckets[bucketKey] = nextEntry;
        memoryBuckets.set(bucketKey, nextEntry);
        writeBucketsFileAtomically(filePath, buckets);
        return { allowed: true, retryAfterSec: 0, backend: 'shared_file' };
      }
      if (existing.count >= maxAttempts) {
        memoryBuckets.set(bucketKey, existing);
        return {
          allowed: false,
          retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
          backend: 'shared_file',
        };
      }
      const updated = { count: existing.count + 1, resetAt: existing.resetAt };
      buckets[bucketKey] = updated;
      memoryBuckets.set(bucketKey, updated);
      writeBucketsFileAtomically(filePath, buckets);
      return { allowed: true, retryAfterSec: 0, backend: 'shared_file' };
    });
  } catch {
    return consumeInMemory(bucketKey, maxAttempts, windowMs);
  }
}

export async function clearRateLimitBucket(
  bucketKey: string,
  options?: { dataDir?: string }
): Promise<void> {
  memoryBuckets.delete(bucketKey);

  const redisCfg = getRedisRestConfig();
  if (redisCfg) {
    const redisKey = `soalpintar:rl:${crypto
      .createHash('sha256')
      .update(bucketKey)
      .digest('hex')}`;
    try {
      await fetch(`${redisCfg.url}/pipeline`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${redisCfg.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify([['DEL', redisKey]]),
        signal: AbortSignal.timeout(DEFAULT_REDIS_TIMEOUT_MS),
      });
    } catch {
      // Ignore transient Redis error
    }
  }

  const filePath = resolveRateLimitFilePath(options?.dataDir);
  try {
    withFileLock(filePath, () => {
      if (!fs.existsSync(filePath)) return;
      const buckets = readBucketsFile(filePath);
      if (Object.prototype.hasOwnProperty.call(buckets, bucketKey)) {
        delete buckets[bucketKey];
        writeBucketsFileAtomically(filePath, buckets);
      }
    });
  } catch {
    // Ignore file cleanup error
  }
}

export function clearAllRateLimitBucketsSync(options?: { dataDir?: string }): void {
  memoryBuckets.clear();
  const filePath = resolveRateLimitFilePath(options?.dataDir);
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
    const lockPath = `${filePath}.lock`;
    if (fs.existsSync(lockPath)) {
      fs.unlinkSync(lockPath);
    }
  } catch {
    // Ignore cleanup error in test reset
  }
}
