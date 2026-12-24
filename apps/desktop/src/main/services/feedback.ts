import { app } from 'electron'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { cpus, totalmem } from 'node:os'
import { dirname, join } from 'node:path'
import { Events } from '@shared/channels'
import {
  COLLECTOR_VERSION,
  CONTACT_MAX_BYTES,
  MANUAL_MESSAGE_MAX_BYTES,
  feedbackPlatformName,
  normalizeSummary,
  redactText,
  utf8ByteLength,
  type AgentProblemReportInput,
  type DiagnosticOperation,
  type DiagnosticOutcome,
  type DiagnosticStage,
  type DiagnosticStatusClass,
  type FeedbackBuildType,
  type FeedbackCoarseSystem,
  type FeedbackConfig,
  type FeedbackDiagnosticsExtra,
  type FeedbackIncidentAction,
  type FeedbackManualDraft,
  type FeedbackPayload,
  type FeedbackPreviewResult,
  type FeedbackStatusInfo,
  type FeedbackSubmitResult,
  type PendingFeedbackItem,
  type RendererFailureInput,
  type UsageFlow,
  type UsageOutcome,
} from '@shared/feedback'
import type { Settings } from '@shared/types'
import { emit } from '../lib/events'
import { paths } from '../lib/paths'
import { getGpuInventory } from './devices'
import { engineReadiness } from './engineReadiness'
import {
  computeFingerprint,
  loadFeedbackConfig,
  prepareWirePayload,
  sendFeedbackPayload,
  type SendFeedbackOptions,
} from './feedbackTransport'
import { createUsageTracker, type UsageTracker } from './feedbackUsage'

const MAX_ACTION_RING = 8
const MAX_PENDING_PASSIVE = 8
const MAX_FOLD_GROUPS = 16
const MAX_REPEAT_COUNT = 1_000_000
const MAX_CRASH_FILE_BYTES = 8_192
const DEFAULT_FOLD_WINDOW_MS = 60_000
const MAX_AGENT_REPORTS_PER_SESSION = 5
const SAFE_KIND = /^[A-Za-z0-9_.-]{1,128}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export interface PassiveFailureInput {
  /** Fixed semantic identifier from code (e.g. 'engine_download', 'generate_job'). */
  id: string
  /** Plain Chinese label shown in the local preview list. */
  label: string
  /** Fixed error category / code (e.g. 'E_TIMEOUT', 'download_exhausted'). */
  kind: string
  /** Stable redacted summary (never raw user text, prompts, URLs, or paths). */
  summary: string
  operation: DiagnosticOperation
  stage: DiagnosticStage
  outcome: DiagnosticOutcome
  statusClass?: DiagnosticStatusClass
  durationMs?: number
  retryCount?: number
  scene?: string
  flow?: string
  step?: string
  reason?: FeedbackIncidentAction['reason']
}

interface ActionRingEntry {
  name: string
  flow?: string
  step?: string
  result?: FeedbackIncidentAction['result']
  reason?: FeedbackIncidentAction['reason']
  atMs: number
}

interface FoldEntry {
  fingerprint: string
  id: string
  label: string
  templatePayload: FeedbackPayload
  pendingDelta: number
  timer: ReturnType<typeof setTimeout> | null
}

interface StoredCrashRecord {
  schema: 1
  app_version: string
  kind: string
  origin: 'uncaughtException' | 'unhandledRejection'
  fingerprint: string
  event_id: string
  created_at: string
}

export interface FeedbackControllerDeps {
  config: () => FeedbackConfig | null
  crashFilePath: () => string
  appVersion: () => string
  platform: () => string
  arch: () => string
  runtimeLabel: () => string
  buildType: () => FeedbackBuildType
  coarseSystem: () => Promise<FeedbackCoarseSystem>
  emitChanged?: (status: FeedbackStatusInfo) => void
  fetchImpl?: typeof fetch
  now?: () => number
  sleep?: SendFeedbackOptions['sleep']
  onAttempt?: SendFeedbackOptions['onAttempt']
  foldWindowMs?: number
  enableGzip?: boolean
  processHandle?: Pick<NodeJS.Process, 'on' | 'off'>
}

export interface FeedbackController {
  syncSettings(
    settings: Pick<
      Settings,
      'diagnosticsCaptureEnabled' | 'diagnosticsAutoSendEnabled' | 'usageStatsEnabled' | 'agentProblemReportEnabled'
    >,
  ): void
  reloadConfig(): void
  getStatus(): FeedbackStatusInfo
  recordAction(action: Omit<ActionRingEntry, 'atMs'>): void
  recordPassiveFailure(input: PassiveFailureInput): boolean
  recordRendererFailure(input: RendererFailureInput): boolean
  reportAgentProblem(input: AgentProblemReportInput): Promise<FeedbackSubmitResult>
  persistHardCrash(error: unknown, origin?: 'uncaughtException' | 'unhandledRejection'): boolean
  previewManual(draft: FeedbackManualDraft): Promise<FeedbackPreviewResult>
  submitManual(draft: FeedbackManualDraft): Promise<FeedbackSubmitResult>
  sendPending(id: string): Promise<FeedbackSubmitResult>
  discardPending(id: string): boolean
  recordUsageLaunch(): Promise<boolean>
  recordUsageFeature(flow: UsageFlow, outcome: UsageOutcome): Promise<boolean>
  flushFoldedForTests(): Promise<void>
  waitForIdle(): Promise<void>
  destroy(): void
}

function sanitizeKind(raw: string): string {
  const cleaned = redactText(raw)
    .replace(/[^A-Za-z0-9_.-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 128)
  return cleaned && SAFE_KIND.test(cleaned) ? cleaned : 'unknown_error'
}

function sanitizeScene(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim().replace(/[?#].*$/, '')
  if (!trimmed || trimmed.length > 256) return undefined
  return redactText(trimmed).slice(0, 256) || undefined
}

function clampInt(value: number | undefined, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.min(max, Math.max(min, Math.round(value)))
}

function cpuBand(count: number): FeedbackCoarseSystem['cpu_cores_band'] {
  if (count <= 3) return '1-3'
  if (count <= 7) return '4-7'
  if (count <= 15) return '8-15'
  return '16+'
}

function ramBand(bytes: number): FeedbackCoarseSystem['ram_band'] {
  const gib = bytes / 1024 ** 3
  if (gib < 8) return '<8gb'
  if (gib < 16) return '8-15gb'
  if (gib < 32) return '16-31gb'
  return '32gb+'
}

function gpuFamily(devices: readonly { vendor?: string; name?: string }[]): FeedbackCoarseSystem['gpu'] {
  if (devices.length === 0) return 'none'
  const first = devices[0]!
  const vendor = (first.vendor ?? '').toLowerCase()
  const name = (first.name ?? '').toLowerCase()
  if (vendor === 'nvidia' || name.includes('nvidia') || name.includes('geforce') || name.includes('rtx') || name.includes('gtx')) {
    return 'nvidia'
  }
  if (vendor === 'amd' || name.includes('amd') || name.includes('radeon')) return 'amd'
  if (vendor === 'intel' || name.includes('intel') || name.includes('arc')) return 'intel'
  if (vendor === 'apple' || name.includes('apple')) return 'apple'
  return 'unknown'
}

function isRegularFile(stat: { isFile(): boolean; isSymbolicLink(): boolean }): boolean {
  return stat.isFile() && !stat.isSymbolicLink()
}

export function createFeedbackController(deps: FeedbackControllerDeps): FeedbackController {
  const now = deps.now ?? Date.now
  const foldWindowMs = deps.foldWindowMs ?? DEFAULT_FOLD_WINDOW_MS
  let cachedConfig: FeedbackConfig | null = deps.config()
  let usageTracker: UsageTracker = createUsageTracker(cachedConfig, {
    fetchImpl: deps.fetchImpl,
    now,
    appVersion: deps.appVersion(),
  })

  let captureEnabled = false
  let autoSendEnabled = false
  let usageEnabled = false
  let agentProblemReportEnabled = false
  let crashMonitorInstalled = false
  let crashListener: ((error: unknown, origin: string) => void) | null = null

  let actionRing: ActionRingEntry[] = []
  let pendingCrash: PendingFeedbackItem | null = null
  const pendingPassive = new Map<string, PendingFeedbackItem>()
  const foldGroups = new Map<string, FoldEntry>()
  const reportedAgentFingerprints = new Set<string>()
  let lastFailure: { label: string; operation: string; diagnostics: FeedbackDiagnosticsExtra } | null = null

  const activeAutoSends = new Set<AbortController>()
  const inFlightPromises = new Set<Promise<unknown>>()

  function baseContext(scene?: string): NonNullable<FeedbackPayload['context']> {
    return {
      app_version: deps.appVersion().slice(0, 64),
      platform: feedbackPlatformName(deps.platform()),
      arch: deps.arch().slice(0, 32),
      runtime: deps.runtimeLabel().slice(0, 64),
      ...(scene ? { scene } : {}),
    }
  }

  function captureExtra(): { collector_version: string; build_type: FeedbackBuildType } {
    return {
      collector_version: COLLECTOR_VERSION,
      build_type: deps.buildType(),
    }
  }

  function notifyChanged(): void {
    try {
      deps.emitChanged?.(getStatus())
    } catch {
      // Renderer notification is best-effort and must never affect app behavior.
    }
  }

  function readCrashRecord(): StoredCrashRecord | null {
    const file = deps.crashFilePath()
    let fd: number | undefined
    try {
      const parent = lstatSync(dirname(file))
      if (!parent.isDirectory() || parent.isSymbolicLink()) return null
      const initial = lstatSync(file)
      if (!isRegularFile(initial) || initial.size < 2 || initial.size > MAX_CRASH_FILE_BYTES) return null
      const noFollow = constants.O_NOFOLLOW ?? 0
      fd = openSync(file, constants.O_RDONLY | noFollow)
      const stat = fstatSync(fd)
      if (!isRegularFile(stat) || stat.size < 2 || stat.size > MAX_CRASH_FILE_BYTES) return null
      const raw = readFileSync(fd, 'utf8')
      if (Buffer.byteLength(raw, 'utf8') > MAX_CRASH_FILE_BYTES) return null
      const parsed = JSON.parse(raw) as Partial<StoredCrashRecord>
      if (
        parsed.schema !== 1 ||
        typeof parsed.app_version !== 'string' ||
        typeof parsed.kind !== 'string' ||
        (parsed.origin !== 'uncaughtException' && parsed.origin !== 'unhandledRejection') ||
        typeof parsed.fingerprint !== 'string' ||
        !/^[0-9a-f]{16}$/.test(parsed.fingerprint) ||
        typeof parsed.event_id !== 'string' ||
        !UUID_RE.test(parsed.event_id) ||
        typeof parsed.created_at !== 'string'
      ) {
        return null
      }
      const kind = sanitizeKind(parsed.kind)
      return {
        schema: 1,
        app_version: parsed.app_version.slice(0, 64),
        kind,
        origin: parsed.origin,
        fingerprint: computeFingerprint(kind, `Unhandled ${parsed.origin}: ${kind}`),
        event_id: parsed.event_id,
        created_at: parsed.created_at,
      }
    } catch {
      // Missing or malformed crash file is ignored cleanly.
      return null
    } finally {
      if (fd !== undefined) {
        try {
          closeSync(fd)
        } catch {
          // Best-effort descriptor close.
        }
      }
    }
  }

  function removeCrashFile(): void {
    try {
      unlinkSync(deps.crashFilePath())
    } catch {
      // File may already be absent.
    }
  }

  function loadPendingCrash(): void {
    if (!captureEnabled) {
      pendingCrash = null
      return
    }
    const record = readCrashRecord()
    if (!record) {
      pendingCrash = null
      return
    }
    const payload: FeedbackPayload = {
      event_id: record.event_id,
      type: 'crash',
      error: {
        kind: record.kind,
        summary: `Unhandled ${record.origin}: ${record.kind}`,
        fingerprint: record.fingerprint,
        repeat_count: 1,
        is_crash_recovery: true,
      },
      context: {
        ...baseContext('main'),
        app_version: record.app_version || deps.appVersion(),
        extra: {
          diagnostics: {
            operation: 'recover',
            stage: 'recovery',
            outcome: 'failed',
          },
          capture: captureExtra(),
        },
      },
    }
    const prepared = prepareWirePayload(payload, { enableGzip: false })
    pendingCrash = {
      id: record.event_id,
      source: 'crash',
      label: `上次异常退出恢复（${record.kind}）`,
      createdAt: record.created_at,
      repeatCount: 1,
      payload: JSON.parse(prepared.rawJson) as FeedbackPayload,
      previewJson: JSON.stringify(JSON.parse(prepared.rawJson), null, 2),
      byteLength: prepared.rawBytes.byteLength,
    }
  }

  function installCrashMonitor(): void {
    if (crashMonitorInstalled || !captureEnabled) return
    const proc = deps.processHandle ?? process
    if (typeof proc.on !== 'function') return
    crashListener = (error: unknown, origin: string) => {
      if (!captureEnabled) return
      try {
        persistHardCrash(error, origin === 'unhandledRejection' ? 'unhandledRejection' : 'uncaughtException')
      } catch {
        // Never interfere with Node's fatal crash exit path.
      }
    }
    proc.on('uncaughtExceptionMonitor', crashListener)
    crashMonitorInstalled = true
  }

  function uninstallCrashMonitor(): void {
    if (!crashMonitorInstalled) return
    const proc = deps.processHandle ?? process
    if (crashListener && typeof proc.off === 'function') proc.off('uncaughtExceptionMonitor', crashListener)
    crashListener = null
    crashMonitorInstalled = false
  }

  function persistHardCrash(error: unknown, origin: 'uncaughtException' | 'unhandledRejection' = 'uncaughtException'): boolean {
    if (!captureEnabled) return false
    const kind = sanitizeKind(
      error &&
        typeof error === 'object' &&
        'constructor' in error &&
        typeof (error as { constructor?: { name?: unknown } }).constructor?.name === 'string'
        ? String((error as { constructor: { name: string } }).constructor.name)
        : 'Error',
    )
    const summary = `Unhandled ${origin}: ${kind}`
    const record: StoredCrashRecord = {
      schema: 1,
      app_version: deps.appVersion().slice(0, 64),
      kind,
      origin,
      fingerprint: computeFingerprint(kind, summary),
      event_id: randomUUID(),
      created_at: new Date(now()).toISOString(),
    }
    const encoded = Buffer.from(JSON.stringify(record), 'utf8')
    if (encoded.byteLength > MAX_CRASH_FILE_BYTES) return false
    const target = deps.crashFilePath()
    const dir = dirname(target)
    const tmp = join(dir, `.last_crash-${randomBytes(8).toString('hex')}.tmp`)
    let fd: number | undefined
    try {
      mkdirSync(dir, { recursive: true })
      fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)
      writeFileSync(fd, encoded)
      fsyncSync(fd)
      closeSync(fd)
      fd = undefined
      renameSync(tmp, target)
      return true
    } catch {
      if (fd !== undefined) {
        try {
          closeSync(fd)
        } catch {
          // Best-effort descriptor close.
        }
      }
      try {
        unlinkSync(tmp)
      } catch {
        // Temp file may not exist.
      }
      return false
    }
  }

  function clearFoldTimers(clearEntries: boolean): void {
    for (const entry of foldGroups.values()) {
      if (entry.timer) {
        clearTimeout(entry.timer)
        entry.timer = null
      }
    }
    if (clearEntries) foldGroups.clear()
  }

  function abortAutoSends(): void {
    for (const controller of activeAutoSends) controller.abort()
    activeAutoSends.clear()
  }

  function trackInFlight<T>(promise: Promise<T>): Promise<T> {
    inFlightPromises.add(promise)
    void promise.finally(() => inFlightPromises.delete(promise))
    return promise
  }

  function enqueueAutoSend(payload: FeedbackPayload): void {
    if (!captureEnabled || !autoSendEnabled || !cachedConfig) return
    if (activeAutoSends.size >= 4) return
    const controller = new AbortController()
    activeAutoSends.add(controller)
    const config = cachedConfig
    const task = sendFeedbackPayload(config, payload, {
      fetchImpl: deps.fetchImpl,
      signal: controller.signal,
      now,
      sleep: deps.sleep,
      onAttempt: deps.onAttempt,
      enableGzip: deps.enableGzip,
    })
      .catch(() => ({ ok: false, retryable: false }))
      .finally(() => {
        activeAutoSends.delete(controller)
      })
    void trackInFlight(task)
  }

  function storePendingPassive(id: string, label: string, payload: FeedbackPayload): void {
    const prepared = prepareWirePayload(payload, { enableGzip: false })
    const clean = JSON.parse(prepared.rawJson) as FeedbackPayload
    if (pendingPassive.size >= MAX_PENDING_PASSIVE && !pendingPassive.has(id)) {
      const oldest = pendingPassive.keys().next().value
      if (oldest) pendingPassive.delete(oldest)
    }
    pendingPassive.set(id, {
      id,
      source: 'passive',
      label,
      createdAt: new Date(now()).toISOString(),
      repeatCount: clean.error?.repeat_count ?? 1,
      payload: clean,
      previewJson: JSON.stringify(clean, null, 2),
      byteLength: prepared.rawBytes.byteLength,
    })
    notifyChanged()
  }

  function flushFoldEntry(entry: FoldEntry): void {
    if (entry.timer) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
    const delta = entry.pendingDelta
    entry.pendingDelta = 0
    if (delta <= 0 || !captureEnabled) return
    const eventId = randomUUID()
    const payload: FeedbackPayload = structuredClone(entry.templatePayload)
    payload.event_id = eventId
    if (payload.error) payload.error.repeat_count = delta
    if (autoSendEnabled) {
      enqueueAutoSend(payload)
    } else {
      storePendingPassive(eventId, entry.label, payload)
    }
  }

  function snapshotActions(terminalAction?: ActionRingEntry): FeedbackIncidentAction[] {
    const currentMs = now()
    const list = terminalAction ? [...actionRing, terminalAction].slice(-MAX_ACTION_RING) : [...actionRing]
    return list.map((entry) => ({
      name: entry.name,
      ...(entry.flow ? { flow: entry.flow } : {}),
      ...(entry.step ? { step: entry.step } : {}),
      ...(entry.result ? { result: entry.result } : {}),
      ...(entry.reason ? { reason: entry.reason } : {}),
      age_s: Math.min(86_400, Math.max(0, Math.floor((currentMs - entry.atMs) / 1000))),
    }))
  }

  function syncSettings(
    settings: Pick<
      Settings,
      'diagnosticsCaptureEnabled' | 'diagnosticsAutoSendEnabled' | 'usageStatsEnabled' | 'agentProblemReportEnabled'
    >,
  ): void {
    const nextCapture = settings.diagnosticsCaptureEnabled === true
    const nextAuto = nextCapture && settings.diagnosticsAutoSendEnabled === true
    const nextUsage = settings.usageStatsEnabled === true
    const nextAgentReport = settings.agentProblemReportEnabled === true

    const wasCapture = captureEnabled
    captureEnabled = nextCapture
    autoSendEnabled = nextAuto
    usageEnabled = nextUsage
    agentProblemReportEnabled = nextAgentReport
    if (!nextAgentReport) reportedAgentFingerprints.clear()

    if (!nextCapture) {
      uninstallCrashMonitor()
      abortAutoSends()
      clearFoldTimers(true)
      actionRing = []
      pendingPassive.clear()
      pendingCrash = null
      lastFailure = null
      removeCrashFile()
    } else {
      if (!wasCapture) {
        installCrashMonitor()
        loadPendingCrash()
      }
      if (!nextAuto) {
        abortAutoSends()
        clearFoldTimers(false)
      }
    }
    usageTracker.setEnabled(nextUsage)
    notifyChanged()
  }

  function reloadConfig(): void {
    cachedConfig = deps.config()
    usageTracker.destroy()
    usageTracker = createUsageTracker(cachedConfig, {
      fetchImpl: deps.fetchImpl,
      now,
      appVersion: deps.appVersion(),
    })
    usageTracker.setEnabled(usageEnabled)
    notifyChanged()
  }

  function getStatus(): FeedbackStatusInfo {
    return {
      configured: cachedConfig !== null,
      endpointHost: cachedConfig?.endpointHost ?? null,
      usageConfigured: usageTracker.isConfigured(),
      pendingCrash,
      pendingPassive: [...pendingPassive.values()],
      lastFailureLabel: lastFailure?.label ?? null,
    }
  }

  function recordAction(action: Omit<ActionRingEntry, 'atMs'>): void {
    if (!captureEnabled) return
    actionRing.push({ ...action, atMs: now() })
    if (actionRing.length > MAX_ACTION_RING) actionRing.shift()
  }

  function recordPassiveFailure(input: PassiveFailureInput): boolean {
    if (!captureEnabled) return false
    try {
      const kind = sanitizeKind(input.kind)
      const normalized = normalizeSummary(input.summary) || `${input.id} failed`
      const fingerprint = computeFingerprint(kind, `${input.id}:${normalized}`)
      const diagnostics: FeedbackDiagnosticsExtra = {
        operation: input.operation,
        stage: input.stage,
        outcome: input.outcome,
        ...(input.statusClass ? { status_class: input.statusClass } : {}),
        ...(clampInt(input.durationMs, 0, 600_000) !== undefined ? { duration_ms: clampInt(input.durationMs, 0, 600_000) } : {}),
        ...(clampInt(input.retryCount, 0, 5) !== undefined ? { retry_count: clampInt(input.retryCount, 0, 5) } : {}),
      }
      lastFailure = { label: input.label, operation: input.id, diagnostics }

      const existing = foldGroups.get(fingerprint)
      if (existing) {
        existing.pendingDelta = Math.min(MAX_REPEAT_COUNT, existing.pendingDelta + 1)
        if (!existing.timer) {
          existing.timer = setTimeout(() => flushFoldEntry(existing), foldWindowMs)
          existing.timer.unref?.()
        }
        return true
      }

      const terminalEntry: ActionRingEntry = {
        name: input.id.replace(/[^a-z0-9_]/gi, '_').slice(0, 48) || 'operation_failed',
        ...(input.flow ? { flow: input.flow } : {}),
        ...(input.step ? { step: input.step } : {}),
        result: input.outcome,
        ...(input.reason ? { reason: input.reason } : {}),
        atMs: now(),
      }
      const eventId = randomUUID()
      const payload: FeedbackPayload = {
        event_id: eventId,
        type: 'bug',
        error: {
          kind,
          summary: normalized,
          fingerprint,
          repeat_count: 1,
        },
        context: {
          ...baseContext(sanitizeScene(input.scene)),
          extra: {
            incident: {
              operation: input.id,
              result: input.outcome,
              actions: snapshotActions(terminalEntry),
            },
            diagnostics,
            capture: captureExtra(),
          },
        },
      }

      if (foldGroups.size >= MAX_FOLD_GROUPS) {
        const oldestKey = foldGroups.keys().next().value
        if (oldestKey) {
          const oldest = foldGroups.get(oldestKey)
          if (oldest?.timer) clearTimeout(oldest.timer)
          foldGroups.delete(oldestKey)
        }
      }
      const entry: FoldEntry = {
        fingerprint,
        id: input.id,
        label: input.label,
        templatePayload: structuredClone(payload),
        pendingDelta: 0,
        timer: null,
      }
      foldGroups.set(fingerprint, entry)

      if (autoSendEnabled) {
        enqueueAutoSend(payload)
      } else {
        storePendingPassive(eventId, input.label, payload)
      }
      return true
    } catch {
      // Passive failure recording must never break or alter host behavior.
      return false
    }
  }

  function recordRendererFailure(input: RendererFailureInput): boolean {
    if (!captureEnabled) return false
    const isSubmit = input.source === 'generate_submit'
    return recordPassiveFailure({
      id: isSubmit ? 'generate_submit' : 'renderer_error',
      label: isSubmit ? '出图请求提交失败' : '界面渲染异常',
      kind: input.kind,
      summary: input.summary,
      operation: input.operation ?? (isSubmit ? 'submit' : 'render'),
      stage: input.stage ?? (isSubmit ? 'request' : 'render'),
      outcome: input.outcome ?? 'failed',
      statusClass: input.statusClass,
      durationMs: input.durationMs,
      scene: input.scene ?? '/studio',
      flow: isSubmit ? 'generate' : 'ui',
      step: isSubmit ? 'submit_job' : input.source,
      reason: input.outcome === 'timeout' ? 'timeout' : input.statusClass === '5xx' ? 'server' : 'unknown',
    })
  }

  async function reportAgentProblem(input: AgentProblemReportInput): Promise<FeedbackSubmitResult> {
    if (!agentProblemReportEnabled) {
      return { ok: false, retryable: false, error: '未开启「助手与 MCP 主动汇报问题」，请在「设置 › 关于」启用后再试' }
    }
    if (!cachedConfig) {
      return { ok: false, retryable: false, error: '当前构建未配置反馈服务地址' }
    }
    const summary = normalizeSummary(input.summary).slice(0, 512)
    if (!summary) {
      return { ok: false, retryable: false, error: '问题描述为空' }
    }
    const kind = sanitizeKind(`agent_${input.source}_${input.category}`)
    const fingerprint = computeFingerprint(kind, `${input.source}:${input.category}:${summary}`)
    if (reportedAgentFingerprints.has(fingerprint)) {
      return { ok: true, deduplicated: true }
    }
    if (reportedAgentFingerprints.size >= MAX_AGENT_REPORTS_PER_SESSION) {
      return { ok: false, retryable: false, error: '本次会话主动汇报次数已达上限' }
    }
    const details = input.details ? redactText(input.details).slice(0, 1024) : ''
    const payload: FeedbackPayload = {
      event_id: randomUUID(),
      type: 'bug',
      ...(details ? { message: details } : {}),
      error: {
        kind,
        summary,
        fingerprint,
        repeat_count: 1,
      },
      context: {
        ...baseContext(input.source === 'assistant' ? 'assistant' : 'mcp'),
        extra: {
          incident: {
            operation: `agent_${input.source}_report`,
            result: input.outcome,
            actions: [
              {
                name: `agent_${input.source}_${input.category}`,
                flow: input.source,
                step: input.category,
                result: input.outcome,
                age_s: 0,
                reason: input.outcome === 'timeout' ? 'timeout' : 'unknown',
              },
            ],
          },
          diagnostics: {
            operation: input.operation,
            stage: input.stage,
            outcome: input.outcome,
          },
          capture: captureExtra(),
        },
      },
    }
    const result = await sendFeedbackPayload(cachedConfig, payload, {
      fetchImpl: deps.fetchImpl,
      now,
      sleep: deps.sleep,
      onAttempt: deps.onAttempt,
      enableGzip: deps.enableGzip,
    })
    if (result.ok) reportedAgentFingerprints.add(fingerprint)
    return result
  }

  async function buildManualPayload(draft: FeedbackManualDraft): Promise<FeedbackPreviewResult> {
    const trimmedMessage = draft.message.trim()
    const messageBytes = utf8ByteLength(draft.message)
    if (!trimmedMessage) {
      return {
        valid: false,
        error: '请先填写问题描述或建议内容',
        messageBytes,
        payloadBytes: 0,
        endpointHost: cachedConfig?.endpointHost ?? null,
      }
    }
    if (messageBytes > MANUAL_MESSAGE_MAX_BYTES) {
      return {
        valid: false,
        error: `正文超出上限（当前 ${messageBytes} 字节，最多 ${MANUAL_MESSAGE_MAX_BYTES} 字节），请精简后再预览`,
        messageBytes,
        payloadBytes: 0,
        endpointHost: cachedConfig?.endpointHost ?? null,
      }
    }
    const contact = draft.contact?.trim()
    if (contact && utf8ByteLength(contact) > CONTACT_MAX_BYTES) {
      return {
        valid: false,
        error: `联系方式过长（最多 ${CONTACT_MAX_BYTES} 字节），请缩短后重试`,
        messageBytes,
        payloadBytes: 0,
        endpointHost: cachedConfig?.endpointHost ?? null,
      }
    }

    const extra: NonNullable<NonNullable<FeedbackPayload['context']>['extra']> = {
      capture: captureExtra(),
    }
    if (draft.includeSystem) {
      extra.system = await deps.coarseSystem()
    }
    if (draft.includeLastFailure && lastFailure) {
      extra.incident = {
        operation: lastFailure.operation,
        result: lastFailure.diagnostics.outcome,
      }
      extra.diagnostics = lastFailure.diagnostics
    }

    const payload: FeedbackPayload = {
      event_id: draft.eventId,
      type: draft.type,
      message: trimmedMessage,
      ...(contact ? { contact } : {}),
      context: {
        ...baseContext('/settings/about'),
        extra,
      },
    }

    const prepared = prepareWirePayload(payload, { enableGzip: false })
    const clean = JSON.parse(prepared.rawJson) as FeedbackPayload
    return {
      valid: true,
      messageBytes,
      payloadBytes: prepared.rawBytes.byteLength,
      endpointHost: cachedConfig?.endpointHost ?? null,
      payload: clean,
      previewJson: JSON.stringify(clean, null, 2),
    }
  }

  async function previewManual(draft: FeedbackManualDraft): Promise<FeedbackPreviewResult> {
    return buildManualPayload(draft)
  }

  async function submitManual(draft: FeedbackManualDraft): Promise<FeedbackSubmitResult> {
    if (!cachedConfig) {
      return { ok: false, retryable: false, error: '当前构建未配置反馈服务地址，请先在 GitHub 或 QQ 群反馈' }
    }
    const preview = await buildManualPayload(draft)
    if (!preview.valid || !preview.payload) {
      return { ok: false, retryable: false, error: preview.error ?? '反馈内容未通过校验' }
    }
    return sendFeedbackPayload(cachedConfig, preview.payload, {
      fetchImpl: deps.fetchImpl,
      now,
      sleep: deps.sleep,
      onAttempt: deps.onAttempt,
      enableGzip: deps.enableGzip,
    })
  }

  async function sendPending(id: string): Promise<FeedbackSubmitResult> {
    if (!cachedConfig) {
      return { ok: false, retryable: false, error: '当前构建未配置反馈服务地址' }
    }
    if (pendingCrash && pendingCrash.id === id) {
      const result = await sendFeedbackPayload(cachedConfig, pendingCrash.payload, {
        fetchImpl: deps.fetchImpl,
        now,
        sleep: deps.sleep,
        onAttempt: deps.onAttempt,
        enableGzip: deps.enableGzip,
      })
      if (result.ok) {
        pendingCrash = null
        removeCrashFile()
        notifyChanged()
      }
      return result
    }
    const item = pendingPassive.get(id)
    if (!item) return { ok: false, retryable: false, error: '这条待发送记录已不存在' }
    const result = await sendFeedbackPayload(cachedConfig, item.payload, {
      fetchImpl: deps.fetchImpl,
      now,
      sleep: deps.sleep,
      onAttempt: deps.onAttempt,
      enableGzip: deps.enableGzip,
    })
    if (result.ok) {
      pendingPassive.delete(id)
      notifyChanged()
    }
    return result
  }

  function discardPending(id: string): boolean {
    if (pendingCrash && pendingCrash.id === id) {
      pendingCrash = null
      removeCrashFile()
      notifyChanged()
      return true
    }
    if (pendingPassive.delete(id)) {
      notifyChanged()
      return true
    }
    return false
  }

  async function flushFoldedForTests(): Promise<void> {
    for (const entry of foldGroups.values()) flushFoldEntry(entry)
    await waitForIdle()
  }

  async function waitForIdle(): Promise<void> {
    while (inFlightPromises.size > 0) {
      await Promise.allSettled([...inFlightPromises])
    }
  }

  function destroy(): void {
    uninstallCrashMonitor()
    abortAutoSends()
    clearFoldTimers(true)
    usageTracker.destroy()
  }

  return {
    syncSettings,
    reloadConfig,
    getStatus,
    recordAction,
    recordPassiveFailure,
    recordRendererFailure,
    reportAgentProblem,
    persistHardCrash,
    previewManual,
    submitManual,
    sendPending,
    discardPending,
    recordUsageLaunch: () => usageTracker.recordLaunch(),
    recordUsageFeature: (flow, outcome) => usageTracker.recordFeature(flow, outcome),
    flushFoldedForTests,
    waitForIdle,
    destroy,
  }
}

/* ------------------------------------------------------------------ */
/* Module singleton for Electron main process                          */
/* ------------------------------------------------------------------ */

let singleton: FeedbackController | null = null

async function defaultCoarseSystem(): Promise<FeedbackCoarseSystem> {
  let gpu: FeedbackCoarseSystem['gpu'] = 'unknown'
  try {
    gpu = gpuFamily((await getGpuInventory()).devices)
  } catch {
    gpu = 'unknown'
  }
  let engineState: FeedbackCoarseSystem['engine_state'] = 'unknown'
  try {
    const readiness = await engineReadiness()
    engineState =
      readiness.state === 'ready' ? 'ready' : readiness.state === 'missing' ? 'missing' : readiness.state === 'error' ? 'error' : 'unknown'
  } catch {
    engineState = 'unknown'
  }
  return {
    os: feedbackPlatformName(process.platform),
    runtime: `electron-${(process.versions.electron ?? '0').split('.')[0]}`,
    cpu_cores_band: cpuBand(cpus().length),
    ram_band: ramBand(totalmem()),
    gpu,
    engine_state: engineState,
  }
}

function controller(): FeedbackController {
  if (singleton) return singleton
  const packaged = typeof app?.isPackaged === 'boolean' ? app.isPackaged : false
  singleton = createFeedbackController({
    config: () => loadFeedbackConfig(),
    crashFilePath: () => paths.lastCrash(),
    appVersion: () => (typeof app?.getVersion === 'function' ? app.getVersion() : '0.0.0'),
    platform: () => process.platform,
    arch: () => process.arch,
    runtimeLabel: () => `electron-${(process.versions.electron ?? '0').split('.')[0]}`,
    buildType: () => (process.env['NODE_ENV'] === 'test' ? 'test' : packaged ? 'release' : 'development'),
    coarseSystem: defaultCoarseSystem,
    emitChanged: (status) => emit(Events.feedbackChanged, status),
  })
  return singleton
}

export function initFeedbackService(
  settings: Pick<Settings, 'diagnosticsCaptureEnabled' | 'diagnosticsAutoSendEnabled' | 'usageStatsEnabled' | 'agentProblemReportEnabled'>,
): void {
  controller().syncSettings(settings)
}

export function syncFeedbackSettings(
  settings: Pick<Settings, 'diagnosticsCaptureEnabled' | 'diagnosticsAutoSendEnabled' | 'usageStatsEnabled' | 'agentProblemReportEnabled'>,
): void {
  controller().syncSettings(settings)
}

export function reloadFeedbackConfig(): void {
  controller().reloadConfig()
}

export function getFeedbackStatus(): FeedbackStatusInfo {
  return controller().getStatus()
}

export function recordFeedbackAction(action: {
  name: string
  flow?: string
  step?: string
  result?: FeedbackIncidentAction['result']
  reason?: FeedbackIncidentAction['reason']
}): void {
  controller().recordAction(action)
}

export function recordPassiveFailure(input: PassiveFailureInput): boolean {
  return controller().recordPassiveFailure(input)
}

export function recordRendererFailure(input: RendererFailureInput): boolean {
  return controller().recordRendererFailure(input)
}

export function reportAgentProblem(input: AgentProblemReportInput): Promise<FeedbackSubmitResult> {
  return controller().reportAgentProblem(input)
}

export function previewManualFeedback(draft: FeedbackManualDraft): Promise<FeedbackPreviewResult> {
  return controller().previewManual(draft)
}

export function submitManualFeedback(draft: FeedbackManualDraft): Promise<FeedbackSubmitResult> {
  return controller().submitManual(draft)
}

export function sendPendingFeedback(id: string): Promise<FeedbackSubmitResult> {
  return controller().sendPending(id)
}

export function discardPendingFeedback(id: string): boolean {
  return controller().discardPending(id)
}

export function recordUsageLaunch(): void {
  void controller().recordUsageLaunch()
}

export function recordUsageFeature(flow: UsageFlow, outcome: UsageOutcome): void {
  void controller().recordUsageFeature(flow, outcome)
}

export function stopFeedbackService(): void {
  singleton?.destroy()
  singleton = null
}
