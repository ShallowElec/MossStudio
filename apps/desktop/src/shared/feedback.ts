/**
 * Shared types, allowlists, redaction, and configuration parsing for shitfind
 * feedback, passive diagnostics, and opt-in hosted usage counts.
 *
 * Pure module: no Electron or Node imports (bundled into the renderer too).
 */

export type FeedbackType = 'bug' | 'idea' | 'crash' | 'other'
export type ManualFeedbackType = 'bug' | 'idea' | 'other'
export type FeedbackBuildType = 'development' | 'release' | 'test'

export type DiagnosticStage = 'prepare' | 'request' | 'response' | 'render' | 'recovery'
export type DiagnosticOperation = 'load' | 'submit' | 'save' | 'retry' | 'render' | 'recover' | 'boot' | 'resume'
export type DiagnosticOutcome = 'failed' | 'timeout' | 'cancelled'
export type DiagnosticStatusClass = '4xx' | '5xx'

export type UsageFlow = 'setup' | 'generate' | 'export'
export type UsageOutcome = 'ok' | 'recovered' | 'failed' | 'cancelled'

export const USAGE_FLOWS: readonly UsageFlow[] = ['setup', 'generate', 'export'] as const
export const COLLECTOR_VERSION = '1.0.0'

export const MANUAL_MESSAGE_MAX_BYTES = 8_192
export const CONTACT_MAX_BYTES = 256
export const EXTRA_MAX_BYTES = 4_096
export const PAYLOAD_MAX_BYTES = 65_536
export const STACK_MAX_BYTES = 16_384
export const POW_DIFFICULTIES = [0, 14, 16, 18] as const
export type PowDifficulty = (typeof POW_DIFFICULTIES)[number]

export interface HostedUsageConfig {
  enabled: true
  revision: number
  counts_only: boolean
  flows: readonly string[]
}

export interface HostedActivityConfig {
  usage?: HostedUsageConfig
}

export interface FeedbackConfig {
  feedbackUrl: string
  submissionId: string
  endpointHost: string
  powDifficulty: PowDifficulty
  activity: HostedActivityConfig
}

export interface FeedbackCoarseSystem {
  os: 'windows' | 'macos' | 'linux' | 'other'
  runtime: string
  cpu_cores_band?: '1-3' | '4-7' | '8-15' | '16+'
  ram_band?: '<8gb' | '8-15gb' | '16-31gb' | '32gb+'
  gpu?: 'nvidia' | 'amd' | 'intel' | 'apple' | 'none' | 'unknown'
  engine_state?: 'ready' | 'missing' | 'error' | 'unknown'
}

export interface FeedbackIncidentAction {
  name: string
  flow?: string
  step?: string
  result?: 'ok' | 'failed' | 'timeout' | 'cancelled' | 'recovered'
  age_s: number
  reason?: 'offline' | 'network' | 'denied' | 'invalid' | 'server' | 'limited' | 'timeout' | 'unknown'
}

export interface FeedbackDiagnosticsExtra {
  operation: DiagnosticOperation
  stage: DiagnosticStage
  outcome: DiagnosticOutcome
  status_class?: DiagnosticStatusClass
  duration_ms?: number
  retry_count?: number
  network?: 'offline' | 'online' | 'unknown'
}

export interface FeedbackCaptureExtra {
  collector_version: string
  build_type: FeedbackBuildType
}

export interface FeedbackPayload {
  event_id?: string
  type?: FeedbackType
  message?: string
  contact?: string
  is_test?: boolean
  tracking_hash?: string
  context?: {
    app_version?: string
    platform?: string
    arch?: string
    runtime?: string
    scene?: string
    extra?: {
      system?: FeedbackCoarseSystem
      incident?: {
        actions?: FeedbackIncidentAction[]
        operation?: string
        result?: string
      }
      diagnostics?: FeedbackDiagnosticsExtra
      capture?: FeedbackCaptureExtra
    }
  }
  error?: {
    kind?: string
    summary: string
    stack_trace?: string
    fingerprint?: string
    repeat_count?: number
    is_crash_recovery?: boolean
  }
}

export interface PendingFeedbackItem {
  id: string
  source: 'crash' | 'passive'
  label: string
  createdAt: string
  repeatCount: number
  payload: FeedbackPayload
  previewJson: string
  byteLength: number
}

export type AgentProblemCategory = 'bug' | 'tool_error' | 'engine_error' | 'model_error' | 'ui_error' | 'other'

export interface AgentProblemReportInput {
  source: 'assistant' | 'mcp'
  category: AgentProblemCategory
  summary: string
  operation: DiagnosticOperation
  stage: DiagnosticStage
  outcome: DiagnosticOutcome
  details?: string
}

export interface FeedbackStatusInfo {
  configured: boolean
  endpointHost: string | null
  usageConfigured: boolean
  pendingCrash: PendingFeedbackItem | null
  pendingPassive: PendingFeedbackItem[]
  lastFailureLabel: string | null
}

export interface FeedbackManualDraft {
  eventId: string
  type: ManualFeedbackType
  message: string
  contact?: string
  includeSystem: boolean
  includeLastFailure: boolean
}

export interface FeedbackPreviewResult {
  valid: boolean
  error?: string
  messageBytes: number
  payloadBytes: number
  endpointHost: string | null
  payload?: FeedbackPayload
  previewJson?: string
}

export interface FeedbackSubmitResult {
  ok: boolean
  id?: string
  deduplicated?: boolean
  retryable?: boolean
  error?: string
}

export interface RendererFailureInput {
  source: 'error_boundary' | 'window_error' | 'unhandled_rejection' | 'generate_submit'
  kind: string
  summary: string
  scene?: string
  operation?: DiagnosticOperation
  stage?: DiagnosticStage
  outcome?: DiagnosticOutcome
  statusClass?: DiagnosticStatusClass
  durationMs?: number
}

const UUIDV8_PATH = /^\/v1\/feedback\/([0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/
const FLOW_NAME = /^[A-Za-z0-9_.-]{1,32}$/
const encoder = new TextEncoder()

/** Exact UTF-8 byte length (required by the shitfind protocol, never UTF-16 code units). */
export function utf8ByteLength(text: string): number {
  return encoder.encode(text).byteLength
}

/** Validates a public shitfind feedback URL (HTTPS or loopback HTTP, UUIDv8 path, no creds/query). */
export function parseFeedbackUrl(raw: string | null | undefined): { url: string; submissionId: string; host: string } | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  const loopback =
    parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]')
  if (parsed.protocol !== 'https:' && !loopback) return null
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null
  const match = UUIDV8_PATH.exec(parsed.pathname)
  if (!match) return null
  const submissionId = match[1]!
  return {
    url: `${parsed.origin}/v1/feedback/${submissionId}`,
    submissionId,
    host: parsed.host,
  }
}

/** Parses SHITFIND_POW_DIFFICULTY; defaults to 0 when unset, null when explicitly invalid. */
export function parsePowDifficulty(raw: string | number | null | undefined): PowDifficulty | null {
  if (raw === undefined || raw === null || raw === '') return 0
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim())
  if (num === 0 || num === 14 || num === 16 || num === 18) return num
  return null
}

/** Validates SHITFIND_ACTIVITY_JSON for supported hosted options (usage only in this app). */
export function parseHostedActivityJson(raw: unknown): HostedActivityConfig {
  let obj: unknown = raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return {}
    try {
      obj = JSON.parse(trimmed)
    } catch {
      return {}
    }
  }
  if (!obj || typeof obj !== 'object') return {}
  const record = obj as Record<string, unknown>
  const usageRaw = record['usage']
  if (!usageRaw || typeof usageRaw !== 'object') return {}
  const u = usageRaw as Record<string, unknown>
  if (u['enabled'] !== true) return {}
  if (typeof u['revision'] !== 'number' || !Number.isSafeInteger(u['revision']) || u['revision'] < 1) return {}
  if (u['counts_only'] !== undefined && typeof u['counts_only'] !== 'boolean') return {}
  if (!Array.isArray(u['flows']) || u['flows'].length > 16) return {}
  const flows: string[] = []
  for (const item of u['flows']) {
    if (typeof item !== 'string' || !FLOW_NAME.test(item) || flows.includes(item)) return {}
    flows.push(item)
  }
  return {
    usage: {
      enabled: true,
      revision: u['revision'],
      counts_only: u['counts_only'] === true,
      flows,
    },
  }
}

/** Parses endpoint, PoW difficulty and activity JSON into a validated FeedbackConfig or null. */
export function parseFeedbackConfig(input: {
  endpoint?: string | null
  powDifficulty?: string | number | null
  activityJson?: string | null
}): FeedbackConfig | null {
  const endpoint = parseFeedbackUrl(input.endpoint)
  if (!endpoint) return null
  const powDifficulty = parsePowDifficulty(input.powDifficulty)
  if (powDifficulty === null) return null
  return {
    feedbackUrl: endpoint.url,
    submissionId: endpoint.submissionId,
    endpointHost: endpoint.host,
    powDifficulty,
    activity: parseHostedActivityJson(input.activityJson),
  }
}

/**
 * Electron-vite main build defines for shitfind public settings.
 * Only public rotatable endpoint, PoW difficulty and public usage definition are accepted.
 */
export function feedbackBuildDefines(
  env: Record<string, string | undefined>,
): Record<'__MOSS_SHITFIND_ENDPOINT__' | '__MOSS_SHITFIND_POW_DIFFICULTY__' | '__MOSS_SHITFIND_ACTIVITY_JSON__', string> {
  const parsed = parseFeedbackConfig({
    endpoint: env['SHITFIND_ENDPOINT'],
    powDifficulty: env['SHITFIND_POW_DIFFICULTY'],
    activityJson: env['SHITFIND_ACTIVITY_JSON'],
  })
  return {
    __MOSS_SHITFIND_ENDPOINT__: JSON.stringify(parsed?.feedbackUrl ?? ''),
    __MOSS_SHITFIND_POW_DIFFICULTY__: JSON.stringify(parsed ? String(parsed.powDifficulty) : '0'),
    __MOSS_SHITFIND_ACTIVITY_JSON__: JSON.stringify(parsed && parsed.activity.usage ? JSON.stringify(parsed.activity) : ''),
  }
}

// eslint-disable-next-line no-control-regex -- Intentional: strips ANSI CSI escape sequences per shitfind redaction rules.
const ANSI_CSI = /\x1B\[[0-?]*[ -/]*[@-~]/g
// eslint-disable-next-line no-control-regex -- Intentional: strips ANSI OSC escape sequences per shitfind redaction rules.
const ANSI_OSC = /\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)/g
const WIN_USER_PATH = /([A-Za-z]:[\\/](?:Users|Documents and Settings)[\\/])[^\\/\r\n]+/gi
const UNIX_USER_PATH = /(\/(?:Users|home)\/)[^/\r\n]+/g
const BEARER_RE = /\bBearer[ \t]+[^\s,;]+/gi
const SENSITIVE_KV_LINE =
  /["']?\b(?:access_token|refresh_token|token|api[_-]?key|password|cookie|set-cookie|authorization)\b["']?[ \t]*[:=].*/gi
const URL_WITH_CREDS = /https?:\/\/[^\s"'<>]+/gi
// eslint-disable-next-line no-control-regex -- Intentional: removes non-printable control characters while keeping tabs/newlines.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g
const SENSITIVE_KEY_NAME = /^(?:.*(?:token|secret|password|passwd|cookie|authorization|api[_-]?key|credential|prompt|negative)).*$/i

/** Applies the shitfind minimum redaction rules to plain text before storage or transmission. */
export function redactText(raw: string): string {
  const lines = raw.replace(ANSI_OSC, '').replace(ANSI_CSI, '').split(/\r?\n/)
  const cleaned = lines.map((line) =>
    line
      .replace(SENSITIVE_KV_LINE, '[redacted]')
      .replace(BEARER_RE, 'Bearer [redacted]')
      .replace(URL_WITH_CREDS, '[url]')
      .replace(WIN_USER_PATH, '$1[user]')
      .replace(UNIX_USER_PATH, '$1[user]')
      .replace(CONTROL_CHARS, ''),
  )
  return cleaned.join('\n').trim()
}

/** Normalizes a redacted error summary so fingerprints stay stable across runs and machines. */
export function normalizeSummary(raw: string): string {
  return redactText(raw)
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[id]')
    .replace(/\b0x[0-9a-f]+\b/gi, '[addr]')
    .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g, '[time]')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '[ip]')
    .replace(/[A-Za-z]:\\[^\s"'<>]+/g, '[path]')
    .replace(/\/(?:[\w.-]+\/)+[\w.-]+/g, '[path]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1024)
}

/** Recursively strips sensitive keys and redacts string values in an object. */
export function redactRecord(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) return undefined
  if (typeof value === 'string') return redactText(value)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.map((item) => redactRecord(item, depth + 1)).filter((item) => item !== undefined)
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_NAME.test(key)) continue
      const clean = redactRecord(entry, depth + 1)
      if (clean !== undefined) out[key] = clean
    }
    return out
  }
  return undefined
}

/** Coarse platform label accepted by shitfind context.platform. */
export function feedbackPlatformName(platform: string): 'windows' | 'macos' | 'linux' | 'other' {
  if (platform === 'win32') return 'windows'
  if (platform === 'darwin') return 'macos'
  if (platform === 'linux') return 'linux'
  return 'other'
}

/** Maps an HTTP status code into shitfind's coarse 4xx/5xx class. */
export function httpStatusClass(status: number | undefined): DiagnosticStatusClass | undefined {
  if (typeof status !== 'number' || !Number.isFinite(status)) return undefined
  if (status >= 400 && status <= 499) return '4xx'
  if (status >= 500 && status <= 599) return '5xx'
  return undefined
}
