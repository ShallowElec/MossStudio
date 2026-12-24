import type { FeedbackConfig, UsageFlow, UsageOutcome } from '@shared/feedback'
import { solvePoW } from './feedbackTransport'

const MAX_IN_FLIGHT = 16
const DEFAULT_TIMEOUT_MS = 8_000
const ALLOWED_OUTCOMES = new Set<UsageOutcome>(['ok', 'recovered', 'failed', 'cancelled'])

export interface UsageTrackerOptions {
  fetchImpl?: typeof fetch
  now?: () => number
  timeoutMs?: number
  appVersion?: string
}

export interface UsageTracker {
  isConfigured(): boolean
  isEnabled(): boolean
  setEnabled(enabled: boolean): void
  recordLaunch(): Promise<boolean>
  recordFeature(flow: UsageFlow, outcome: UsageOutcome): Promise<boolean>
  validateSynthetic(): Promise<{ ok: boolean; status: number; valid?: boolean; error?: string }>
  destroy(): void
}

/**
 * Anonymous hosted usage counter (counts_only: true).
 *
 * Sends no installation markers, device IDs, cookies, referrer, timestamps, or
 * free text. Starts disabled; revoking aborts all in-flight requests immediately
 * and never replays past actions.
 */
export function createUsageTracker(config: FeedbackConfig | null, options: UsageTrackerOptions = {}): UsageTracker {
  const usage = config?.activity.usage
  const configured = Boolean(config && usage && usage.enabled && usage.counts_only)
  const fetcher = options.fetchImpl ?? fetch
  const now = options.now ?? Date.now
  const timeoutMs = Math.min(8_000, Math.max(500, options.timeoutMs ?? DEFAULT_TIMEOUT_MS))
  const version =
    typeof options.appVersion === 'string' && /^[A-Za-z0-9._+-]{1,32}$/.test(options.appVersion) ? options.appVersion : undefined

  let enabled = false
  let destroyed = false
  const controllers = new Set<AbortController>()

  function countEndpoint(): string {
    return `${config!.feedbackUrl}/activity/${usage!.revision}/0/v1/count`
  }

  function abortAll(): void {
    for (const controller of controllers) controller.abort()
    controllers.clear()
  }

  async function sendCount(payload: Record<string, string>): Promise<boolean> {
    if (destroyed || !configured || !enabled || controllers.size >= MAX_IN_FLIGHT) return false
    const bytes = Buffer.from(JSON.stringify(payload), 'utf8')
    if (bytes.byteLength > 128) return false
    const controller = new AbortController()
    controllers.add(controller)
    const deadlineMs = now() + timeoutMs
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const nonce =
        config!.powDifficulty > 0
          ? solvePoW(config!.submissionId, bytes, config!.powDifficulty, { now, deadlineMs, signal: controller.signal })
          : null
      if (controller.signal.aborted || (config!.powDifficulty > 0 && !nonce)) return false
      const response = await fetcher(countEndpoint(), {
        method: 'POST',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(nonce ? { 'X-PoW-Nonce': nonce } : {}),
        },
        body: new Uint8Array(bytes),
      })
      await response.body?.cancel().catch(() => undefined)
      return response.status === 204
    } catch {
      // Usage counts never retry or surface errors to the user.
      return false
    } finally {
      clearTimeout(timer)
      controllers.delete(controller)
    }
  }

  return {
    isConfigured: () => configured,
    isEnabled: () => configured && enabled && !destroyed,
    setEnabled(next: boolean) {
      if (destroyed) return
      if (!next) {
        enabled = false
        abortAll()
        return
      }
      enabled = configured
    },
    recordLaunch() {
      if (!configured || !enabled || destroyed) return Promise.resolve(false)
      return sendCount(version ? { usage: 'launch', version } : { usage: 'launch' })
    },
    recordFeature(flow: UsageFlow, outcome: UsageOutcome) {
      if (!configured || !enabled || destroyed) return Promise.resolve(false)
      if (!ALLOWED_OUTCOMES.has(outcome) || !usage!.flows.includes(flow)) return Promise.resolve(false)
      const event: Record<string, string> = { usage: `${flow}_${outcome}` }
      if (version) event['version'] = version
      return sendCount(event)
    },
    async validateSynthetic() {
      if (!configured) return { ok: false, status: 0, error: 'usage not configured' }
      const bytes = Buffer.from(JSON.stringify({ usage: 'launch' }), 'utf8')
      const controller = new AbortController()
      const deadlineMs = now() + timeoutMs
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const nonce =
          config!.powDifficulty > 0
            ? solvePoW(config!.submissionId, bytes, config!.powDifficulty, { now, deadlineMs, signal: controller.signal })
            : null
        if (config!.powDifficulty > 0 && !nonce) return { ok: false, status: 0, error: 'PoW timeout' }
        const response = await fetcher(`${countEndpoint()}/validate`, {
          method: 'POST',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          redirect: 'error',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            ...(nonce ? { 'X-PoW-Nonce': nonce } : {}),
          },
          body: new Uint8Array(bytes),
        })
        const body = (await response.json().catch(() => null)) as { valid?: unknown } | null
        return { ok: response.status === 200 && body?.valid === true, status: response.status, valid: body?.valid === true }
      } catch (error) {
        return { ok: false, status: 0, error: error instanceof Error ? error.message : String(error) }
      } finally {
        clearTimeout(timer)
      }
    },
    destroy() {
      destroyed = true
      enabled = false
      abortAll()
    },
  }
}
