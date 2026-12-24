import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import {
  EXTRA_MAX_BYTES,
  PAYLOAD_MAX_BYTES,
  parseFeedbackConfig,
  type FeedbackConfig,
  type FeedbackPayload,
  type FeedbackSubmitResult,
  type PowDifficulty,
} from '@shared/feedback'

const DEFAULT_TIMEOUT_MS = 8_000
const MAX_RETRY_AFTER_MS = 5_000
const MAX_EXTRA_RETRIES = 2
const GZIP_MIN_BYTES = 2_048

export interface PreparedWirePayload {
  rawJson: string
  rawBytes: Buffer
  wireBytes: Buffer
  compressed: boolean
  headers: Record<string, string>
}

export interface SendFeedbackOptions {
  fetchImpl?: typeof fetch
  signal?: AbortSignal
  timeoutMs?: number
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  enableGzip?: boolean
  /** Invoked right before each HTTP attempt so tests can verify byte-identical retries. */
  onAttempt?: (attempt: { eventId?: string; wireSha256: string; compressed: boolean; powNonce?: string }) => void
}

export interface ValidateFeedbackResult {
  ok: boolean
  status: number
  code?: string
  persisted?: boolean
  projection?: unknown
  issues?: unknown
  error?: string
}

/** Reads key=value pairs from a local .env file without expanding variables. */
function readDotenvFile(file: string): Record<string, string> {
  try {
    if (!existsSync(file)) return {}
    const out: Record<string, string> = {}
    for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const line = raw.trim()
      if (!line || line.startsWith('#')) continue
      const eq = line.indexOf('=')
      if (eq <= 0) continue
      const key = line
        .slice(0, eq)
        .trim()
        .replace(/^export\s+/, '')
      let value = line.slice(eq + 1).trim()
      if (value.length >= 2 && ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"')))) {
        value = value.slice(1, -1)
      }
      out[key] = value
    }
    return out
  } catch {
    // Missing or unreadable dotenv file simply leaves feedback unconfigured.
    return {}
  }
}

function buildDefine(name: '__MOSS_SHITFIND_ENDPOINT__' | '__MOSS_SHITFIND_POW_DIFFICULTY__' | '__MOSS_SHITFIND_ACTIVITY_JSON__'): string {
  try {
    if (name === '__MOSS_SHITFIND_ENDPOINT__' && typeof __MOSS_SHITFIND_ENDPOINT__ === 'string') return __MOSS_SHITFIND_ENDPOINT__
    if (name === '__MOSS_SHITFIND_POW_DIFFICULTY__' && typeof __MOSS_SHITFIND_POW_DIFFICULTY__ === 'string') {
      return __MOSS_SHITFIND_POW_DIFFICULTY__
    }
    if (name === '__MOSS_SHITFIND_ACTIVITY_JSON__' && typeof __MOSS_SHITFIND_ACTIVITY_JSON__ === 'string') {
      return __MOSS_SHITFIND_ACTIVITY_JSON__
    }
  } catch {
    // Build defines are absent in direct Vitest imports.
  }
  return ''
}

/**
 * Loads public shitfind settings in priority order:
 *   1. Runtime process.env overrides (tests / dev)
 *   2. Build-time defines (packaged builds from CI or .env.local at build time)
 *   3. Local .env.local in workspace/cwd (dev reload without rebuild)
 */
export function loadFeedbackConfig(
  env: Record<string, string | undefined> = process.env,
  searchDirs: readonly string[] = [process.cwd(), resolve(process.cwd(), '..', '..')],
): FeedbackConfig | null {
  let dotenv: Record<string, string> = {}
  for (const dir of [...searchDirs].reverse()) {
    dotenv = { ...dotenv, ...readDotenvFile(join(dir, '.env.local')) }
  }
  const endpoint = env['SHITFIND_ENDPOINT']?.trim() || buildDefine('__MOSS_SHITFIND_ENDPOINT__') || dotenv['SHITFIND_ENDPOINT']
  const powDifficulty =
    env['SHITFIND_POW_DIFFICULTY']?.trim() || buildDefine('__MOSS_SHITFIND_POW_DIFFICULTY__') || dotenv['SHITFIND_POW_DIFFICULTY']
  const activityJson =
    env['SHITFIND_ACTIVITY_JSON']?.trim() || buildDefine('__MOSS_SHITFIND_ACTIVITY_JSON__') || dotenv['SHITFIND_ACTIVITY_JSON']
  return parseFeedbackConfig({ endpoint, powDifficulty, activityJson })
}

/** Stable 16-char lowercase hex fingerprint: first 8 bytes of SHA-256(kind + NUL + normalizedSummary). */
export function computeFingerprint(kind: string, normalizedSummary: string): string {
  return createHash('sha256').update(`${kind}\0${normalizedSummary}`, 'utf8').digest('hex').slice(0, 16)
}

/** Counts MSB-first leading zero bits in a digest buffer. */
export function leadingZeroBits(digest: Uint8Array): number {
  let total = 0
  for (const byte of digest) {
    if (byte === 0) {
      total += 8
      continue
    }
    for (let mask = 0x80; (byte & mask) === 0; mask >>= 1) total += 1
    return total
  }
  return total
}

/** Verifies whether a (minute, nonce) pair satisfies SHA-256(uuid:minute:nonce: || wireBytes) >= difficulty. */
export function verifyPoW(submissionId: string, wireBytes: Uint8Array, difficulty: PowDifficulty, minute: number, nonce: string): boolean {
  if (difficulty === 0) return true
  const prefix = Buffer.from(`${submissionId}:${minute}:${nonce}:`, 'utf8')
  const digest = createHash('sha256').update(prefix).update(wireBytes).digest()
  return leadingZeroBits(digest) >= difficulty
}

/** Solves body-bound PoW over exact wire bytes within the remaining deadline and abort signal. */
export function solvePoW(
  submissionId: string,
  wireBytes: Uint8Array,
  difficulty: PowDifficulty,
  options: { now?: () => number; deadlineMs?: number; signal?: AbortSignal; maxAttempts?: number } = {},
): string | null {
  if (difficulty === 0) return null
  const now = options.now ?? Date.now
  const deadlineMs = options.deadlineMs ?? now() + DEFAULT_TIMEOUT_MS
  const maxAttempts = options.maxAttempts ?? Math.max(100_000, 12 * 2 ** difficulty)
  const minute = Math.floor(now() / 60_000)
  for (let counter = 0; counter < maxAttempts; counter += 1) {
    if ((counter & 0x3ff) === 0) {
      if (options.signal?.aborted) return null
      if (now() >= deadlineMs) return null
    }
    const nonce = String(counter)
    if (verifyPoW(submissionId, wireBytes, difficulty, minute, nonce)) {
      return `${minute}:${nonce}`
    }
  }
  return null
}

/** Ensures context.extra stays <= 4096 UTF-8 bytes and the whole payload <= 65536 bytes without cutting message. */
export function fitPayloadToLimits(input: FeedbackPayload): FeedbackPayload {
  const payload: FeedbackPayload = structuredClone(input)
  const extra = payload.context?.extra
  if (extra) {
    // Trim incident.actions first, then drop optional extra blocks if still over 4096 B.
    while (Buffer.byteLength(JSON.stringify(extra), 'utf8') > EXTRA_MAX_BYTES) {
      if (extra.incident?.actions && extra.incident.actions.length > 0) {
        extra.incident.actions.shift()
        continue
      }
      if (extra.incident) {
        delete extra.incident
        continue
      }
      if (extra.system) {
        delete extra.system
        continue
      }
      if (extra.diagnostics) {
        delete extra.diagnostics
        continue
      }
      break
    }
    if (Buffer.byteLength(JSON.stringify(extra), 'utf8') > EXTRA_MAX_BYTES || Object.keys(extra).length === 0) {
      delete payload.context!.extra
    }
  }
  if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > PAYLOAD_MAX_BYTES && payload.context?.extra) {
    delete payload.context.extra
  }
  if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > PAYLOAD_MAX_BYTES && payload.error?.stack_trace) {
    delete payload.error.stack_trace
  }
  return payload
}

/** Serializes the payload once and optionally compresses with single-member gzip when smaller. */
export function prepareWirePayload(input: FeedbackPayload, options: { enableGzip?: boolean } = {}): PreparedWirePayload {
  const fitted = fitPayloadToLimits(input)
  const rawJson = JSON.stringify(fitted)
  const rawBytes = Buffer.from(rawJson, 'utf8')
  if (rawBytes.byteLength > PAYLOAD_MAX_BYTES) {
    throw new Error('反馈内容超出 64 KiB 上限，请精简后再试')
  }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  let wireBytes: Buffer = rawBytes
  let compressed = false
  if (options.enableGzip !== false && rawBytes.byteLength >= GZIP_MIN_BYTES) {
    const gz = gzipSync(rawBytes)
    if (gz.byteLength < rawBytes.byteLength && gz.byteLength <= PAYLOAD_MAX_BYTES) {
      wireBytes = gz
      compressed = true
      headers['Content-Encoding'] = 'gzip'
    }
  }
  return { rawJson, rawBytes, wireBytes, compressed, headers }
}

function parseRetryAfterMs(header: string | null): number {
  if (!header) return 0
  const seconds = Number(header.trim())
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(MAX_RETRY_AFTER_MS, Math.ceil(seconds * 1000))
  const dateMs = Date.parse(header)
  if (Number.isFinite(dateMs)) return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, dateMs - Date.now()))
  return 0
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(new Error('aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolvePromise()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      rejectPromise(new Error('aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Posts one feedback payload to the configured feedback_url using exact wire bytes.
 * Retries only HTTP 429 and 503 at most twice within the total 5-8s budget, reusing identical bytes & event_id.
 */
export async function sendFeedbackPayload(
  config: FeedbackConfig,
  payload: FeedbackPayload,
  options: SendFeedbackOptions = {},
): Promise<FeedbackSubmitResult> {
  const fetcher = options.fetchImpl ?? fetch
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? defaultSleep
  const timeoutMs = Math.min(8_000, Math.max(500, options.timeoutMs ?? DEFAULT_TIMEOUT_MS))
  const deadlineMs = now() + timeoutMs
  let prepared: PreparedWirePayload
  try {
    prepared = prepareWirePayload(payload, { enableGzip: options.enableGzip })
  } catch (error) {
    return { ok: false, retryable: false, error: error instanceof Error ? error.message : String(error) }
  }
  const wireSha256 = createHash('sha256').update(prepared.wireBytes).digest('hex')
  let lastMinute = -1
  let cachedNonce: string | null = null

  for (let attempt = 0; attempt <= MAX_EXTRA_RETRIES; attempt += 1) {
    if (options.signal?.aborted) return { ok: false, retryable: false, error: '已取消发送' }
    const remainingForPow = deadlineMs - now()
    if (remainingForPow <= 0) return { ok: false, retryable: true, error: '发送超时，请稍后再试' }

    const currentMinute = Math.floor(now() / 60_000)
    if (config.powDifficulty > 0 && (cachedNonce === null || currentMinute !== lastMinute)) {
      cachedNonce = solvePoW(config.submissionId, prepared.wireBytes, config.powDifficulty, {
        now,
        deadlineMs,
        signal: options.signal,
      })
      lastMinute = currentMinute
      if (!cachedNonce) {
        return {
          ok: false,
          retryable: !options.signal?.aborted,
          error: options.signal?.aborted ? '已取消发送' : '校验计算超时，请稍后再试',
        }
      }
    }

    const headers: Record<string, string> = {
      ...prepared.headers,
      ...(cachedNonce ? { 'X-PoW-Nonce': cachedNonce } : {}),
    }
    options.onAttempt?.({
      eventId: payload.event_id,
      wireSha256,
      compressed: prepared.compressed,
      powNonce: cachedNonce ?? undefined,
    })

    const remaining = deadlineMs - now()
    if (remaining <= 0) return { ok: false, retryable: true, error: '发送超时，请稍后再试' }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), remaining)
    const onParentAbort = (): void => controller.abort()
    options.signal?.addEventListener('abort', onParentAbort, { once: true })
    let response: Response
    try {
      response = await fetcher(config.feedbackUrl, {
        method: 'POST',
        headers,
        body: new Uint8Array(prepared.wireBytes),
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        signal: controller.signal,
      })
    } catch {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onParentAbort)
      if (options.signal?.aborted) return { ok: false, retryable: false, error: '已取消发送' }
      return { ok: false, retryable: true, error: '网络连接失败或超时，反馈可能未送达，请稍后重试' }
    }
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onParentAbort)

    if (response.status === 202) {
      try {
        const body = (await response.json()) as { id?: unknown; accepted?: unknown; deduplicated?: unknown }
        if (body.accepted === true && typeof body.id === 'string') {
          return { ok: true, id: body.id, deduplicated: body.deduplicated === true }
        }
      } catch {
        // Non-JSON 202 body still indicates acceptance was unexpected.
      }
      return { ok: false, retryable: false, error: '反馈服务返回了无法识别的回执' }
    }

    // Drain body best-effort so connections return cleanly to the pool.
    await response.body?.cancel().catch(() => undefined)

    if ((response.status === 429 || response.status === 503) && attempt < MAX_EXTRA_RETRIES) {
      const retryAfter = parseRetryAfterMs(response.headers.get('retry-after'))
      const backoff = Math.min(2_000, 300 * 2 ** attempt) + Math.floor(Math.random() * 120)
      const waitMs = Math.max(retryAfter, backoff)
      if (now() + waitMs >= deadlineMs) {
        return { ok: false, retryable: true, error: '服务暂时繁忙（限流或排队中），请稍后再试' }
      }
      try {
        await sleep(waitMs, options.signal)
      } catch {
        return { ok: false, retryable: false, error: '已取消发送' }
      }
      continue
    }

    if (response.status === 429 || response.status === 503) {
      return { ok: false, retryable: true, error: '服务暂时繁忙，请稍后重试' }
    }
    if (response.status === 401) return { ok: false, retryable: false, error: '反馈地址已失效，请联系开发者更新版本' }
    if (response.status === 403) return { ok: false, retryable: false, error: '提交校验未通过（403），请重试或检查系统时间' }
    if (response.status === 409) return { ok: false, retryable: false, error: '请求内容与原提交编号不一致（409），请重新预览后再试' }
    if (response.status === 413) return { ok: false, retryable: false, error: '反馈内容过大（413），请精简后重试' }
    if (response.status === 400 || response.status === 415) {
      return { ok: false, retryable: false, error: `反馈格式不被服务接受（HTTP ${response.status}）` }
    }
    return { ok: false, retryable: response.status >= 500 || response.status === 408, error: `发送失败（HTTP ${response.status}）` }
  }

  return { ok: false, retryable: true, error: '服务暂时繁忙，请稍后重试' }
}

/** Validates a synthetic payload against `{feedback_url}/validate` without storing anything. */
export async function validateFeedbackPayload(
  config: FeedbackConfig,
  payload: FeedbackPayload,
  options: Pick<SendFeedbackOptions, 'fetchImpl' | 'signal' | 'timeoutMs' | 'now' | 'enableGzip'> = {},
): Promise<ValidateFeedbackResult> {
  const fetcher = options.fetchImpl ?? fetch
  const now = options.now ?? Date.now
  const timeoutMs = Math.min(8_000, Math.max(500, options.timeoutMs ?? DEFAULT_TIMEOUT_MS))
  const deadlineMs = now() + timeoutMs
  const prepared = prepareWirePayload(payload, { enableGzip: options.enableGzip })
  const powNonce =
    config.powDifficulty > 0
      ? solvePoW(config.submissionId, prepared.wireBytes, config.powDifficulty, { now, deadlineMs, signal: options.signal })
      : null
  if (config.powDifficulty > 0 && !powNonce) {
    return { ok: false, status: 0, error: '校验计算超时' }
  }
  const headers: Record<string, string> = {
    ...prepared.headers,
    ...(powNonce ? { 'X-PoW-Nonce': powNonce } : {}),
  }
  const remaining = Math.max(100, deadlineMs - now())
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), remaining)
  const onParentAbort = (): void => controller.abort()
  options.signal?.addEventListener('abort', onParentAbort, { once: true })
  try {
    const response = await fetcher(`${config.feedbackUrl}/validate`, {
      method: 'POST',
      headers,
      body: new Uint8Array(prepared.wireBytes),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      signal: controller.signal,
    })
    const body = (await response.json().catch(() => null)) as Record<string, unknown> | null
    return {
      ok: response.status === 200 && body?.['code'] === 'payload_valid' && body?.['persisted'] === false,
      status: response.status,
      code: typeof body?.['code'] === 'string' ? body['code'] : undefined,
      persisted: typeof body?.['persisted'] === 'boolean' ? body['persisted'] : undefined,
      projection: body?.['projection'],
      issues: body?.['issues'],
    }
  } catch (error) {
    return { ok: false, status: 0, error: error instanceof Error ? error.message : String(error) }
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onParentAbort)
  }
}
