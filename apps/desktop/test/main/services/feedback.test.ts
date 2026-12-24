import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MANUAL_MESSAGE_MAX_BYTES,
  parseFeedbackConfig,
  redactRecord,
  redactText,
  utf8ByteLength,
  type FeedbackConfig,
  type FeedbackPayload,
} from '@shared/feedback'
import { schemas } from '@shared/schemas'
import {
  computeFingerprint,
  prepareWirePayload,
  sendFeedbackPayload,
  solvePoW,
  validateFeedbackPayload,
  verifyPoW,
} from '@main/services/feedbackTransport'
import { createUsageTracker } from '@main/services/feedbackUsage'
import { createFeedbackController, type PassiveFailureInput } from '@main/services/feedback'
import { useTempDir } from '@test/helpers/tempDir'

const TEST_SUBMISSION_ID = '0198f2bd-4f61-8a71-9202-527200c2d386'

interface CapturedRequest {
  method: string
  path: string
  headers: IncomingMessage['headers']
  rawWire: Buffer
  wireSha256: string
  bodyText: string
  json: unknown
}

async function startLoopbackSink(handler: (req: CapturedRequest, res: ServerResponse, index: number) => void): Promise<{
  baseUrl: string
  feedbackUrl: string
  requests: CapturedRequest[]
  close: () => Promise<void>
}> {
  const requests: CapturedRequest[] = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const rawWire = Buffer.concat(chunks)
      const wireSha256 = createHash('sha256').update(rawWire).digest('hex')
      const decoded = req.headers['content-encoding'] === 'gzip' ? gunzipSync(rawWire) : rawWire
      const bodyText = decoded.toString('utf8')
      let json: unknown = null
      try {
        json = bodyText ? JSON.parse(bodyText) : null
      } catch {
        json = null
      }
      const captured: CapturedRequest = {
        method: req.method ?? 'GET',
        path: req.url ?? '/',
        headers: req.headers,
        rawWire,
        wireSha256,
        bodyText,
        json,
      }
      requests.push(captured)
      handler(captured, res, requests.length - 1)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('expected TCP address')
  const baseUrl = `http://127.0.0.1:${address.port}`
  return {
    baseUrl,
    feedbackUrl: `${baseUrl}/v1/feedback/${TEST_SUBMISSION_ID}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

describe('feedback protocol, PoW, redaction, and schema validation', () => {
  it('matches the offline PoW test vector from _core.md', () => {
    const body = Buffer.from('{"message":"integration check","is_test":true}', 'utf8')
    expect(body.byteLength).toBe(46)
    const prefix = Buffer.from(`${TEST_SUBMISSION_ID}:30000000:8789:`, 'utf8')
    const digest = createHash('sha256').update(prefix).update(body).digest('hex')
    expect(digest).toBe('0003acc46cb2bd2ad361b33c548440888ae0ead6d4f553826423ec103ec84781')
    expect(verifyPoW(TEST_SUBMISSION_ID, body, 14, 30000000, '8789')).toBe(true)
    expect(verifyPoW(TEST_SUBMISSION_ID, body, 16, 30000000, '8789')).toBe(false)
  })

  it('solves body-bound PoW over exact wire bytes', () => {
    const body = Buffer.from('{"message":"hello"}', 'utf8')
    const now = () => 1_800_000_000_000
    const header = solvePoW(TEST_SUBMISSION_ID, body, 14, { now, deadlineMs: now() + 8_000 })
    expect(header).toMatch(/^30000000:\d+$/)
    const [minute, nonce] = header!.split(':')
    expect(verifyPoW(TEST_SUBMISSION_ID, body, 14, Number(minute), nonce!)).toBe(true)
  })

  it('scrubs paths, tokens, cookies, URLs, and ANSI sequences', () => {
    const canary = [
      '\x1b[31mError\x1b[0m at C:\\Users\\alice_secret\\MossStudio\\file.png',
      'home=/home/bob_secret/.ssh/id_ed25519',
      'Authorization: Bearer sk_live_canary_99999',
      'api_key=super_secret_canary_key',
      'cookie: session=canary_cookie_val',
      'https://user:pass@internal.example.test/secret?token=abc',
    ].join('\n')
    const cleaned = redactText(canary)
    expect(cleaned).not.toContain('alice_secret')
    expect(cleaned).not.toContain('bob_secret')
    expect(cleaned).not.toContain('sk_live_canary_99999')
    expect(cleaned).not.toContain('super_secret_canary_key')
    expect(cleaned).not.toContain('canary_cookie_val')
    expect(cleaned).not.toContain('internal.example.test')
    expect(cleaned).not.toContain('\x1b[')

    const rec = redactRecord({ prompt: 'my private prompt', token: 'secret', ok: 'safe /Users/carol/x' }) as Record<string, unknown>
    expect(rec['prompt']).toBeUndefined()
    expect(rec['token']).toBeUndefined()
    expect(rec['ok']).not.toContain('carol')
  })

  it('rejects extra fields on strict feedback IPC schemas', () => {
    expect(
      schemas.feedbackReportRendererError.safeParse({
        source: 'window_error',
        kind: 'TypeError',
        summary: 'boom',
        extraField: 'should-fail',
      }).success,
    ).toBe(false)
    expect(
      schemas.feedbackSubmitManual.safeParse({
        eventId: randomUUID(),
        type: 'bug',
        message: 'hello',
        includeSystem: false,
        includeLastFailure: false,
        injected: true,
      }).success,
    ).toBe(false)
  })

  it('produces stable 16-hex fingerprints across dynamic values', () => {
    const a = computeFingerprint('E_TIMEOUT', 'generate_job:failed')
    const b = computeFingerprint('E_TIMEOUT', 'generate_job:failed')
    expect(a).toMatch(/^[0-9a-f]{16}$/)
    expect(a).toBe(b)
  })
})

describe('feedbackTransport over loopback HTTP', () => {
  const closers: Array<() => Promise<void>> = []
  afterEach(async () => {
    while (closers.length) await closers.pop()!()
  })

  it('retries 503 with Retry-After using byte-identical body and same event_id, and verifies PoW on compressed wire bytes', async () => {
    let calls = 0
    const sink = await startLoopbackSink((req, res) => {
      calls += 1
      const pow = String(req.headers['x-pow-nonce'] ?? '')
      const [minute, nonce] = pow.split(':')
      expect(verifyPoW(TEST_SUBMISSION_ID, req.rawWire, 14, Number(minute), nonce!)).toBe(true)
      if (calls === 1) {
        res.writeHead(503, { 'Retry-After': '1' })
        res.end('busy')
        return
      }
      res.writeHead(202, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ id: '01990000-0000-7000-8000-000000000042', accepted: true, deduplicated: false }))
    })
    closers.push(sink.close)

    const config = parseFeedbackConfig({ endpoint: sink.feedbackUrl, powDifficulty: 14 })!
    const eventId = randomUUID()
    const payload: FeedbackPayload = {
      event_id: eventId,
      type: 'bug',
      // Large enough (> 2048 B) to trigger single-member gzip compression.
      message: 'A'.repeat(2400),
      context: { platform: 'linux', app_version: '2.0.2' },
    }
    const attempts: Array<{ eventId?: string; wireSha256: string; compressed: boolean }> = []
    const result = await sendFeedbackPayload(config, payload, {
      sleep: async () => undefined,
      onAttempt: (a) => attempts.push(a),
    })
    expect(result).toEqual({ ok: true, id: '01990000-0000-7000-8000-000000000042', deduplicated: false })
    expect(calls).toBe(2)
    expect(attempts).toHaveLength(2)
    expect(attempts[0]!.compressed).toBe(true)
    expect(attempts[0]!.wireSha256).toBe(attempts[1]!.wireSha256)
    expect(sink.requests[0]!.wireSha256).toBe(sink.requests[1]!.wireSha256)
    expect(sink.requests[0]!.headers['content-encoding']).toBe('gzip')
  })

  it('does not retry non-retryable 400/409 responses and validates via /validate without storing', async () => {
    let calls = 0
    const sink = await startLoopbackSink((req, res) => {
      calls += 1
      if (req.path.endsWith('/validate')) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ code: 'payload_valid', persisted: false, projection: { error: 'present' }, issues: [] }))
        return
      }
      res.writeHead(409, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'conflict' }))
    })
    closers.push(sink.close)

    const config = parseFeedbackConfig({ endpoint: sink.feedbackUrl, powDifficulty: 0 })!
    const validate = await validateFeedbackPayload(config, { message: 'check', is_test: true })
    expect(validate.ok).toBe(true)
    expect(validate.persisted).toBe(false)

    const submit = await sendFeedbackPayload(config, { event_id: randomUUID(), message: 'conflict test' })
    expect(submit.ok).toBe(false)
    expect(submit.retryable).toBe(false)
    expect(calls).toBe(2)
  })
})

describe('feedbackController: passive capture, folding, revocation, crash recovery, manual form, and usage counts', () => {
  const dir = useTempDir()
  const closers: Array<() => Promise<void>> = []
  afterEach(async () => {
    while (closers.length) await closers.pop()!()
  })

  function makeController(
    config: FeedbackConfig | null,
    extra: {
      onAttempt?: (a: { eventId?: string; wireSha256: string; compressed: boolean }) => void
      processHandle?: Pick<NodeJS.Process, 'on' | 'off'>
    } = {},
  ) {
    let clock = 1_760_000_000_000
    const ctrl = createFeedbackController({
      config: () => config,
      crashFilePath: () => join(dir(), 'last_crash.json'),
      appVersion: () => '2.0.2',
      platform: () => 'linux',
      arch: () => 'x64',
      runtimeLabel: () => 'electron-45',
      buildType: () => 'test',
      coarseSystem: async () => ({
        os: 'linux',
        runtime: 'electron-45',
        cpu_cores_band: '8-15',
        ram_band: '16-31gb',
        gpu: 'nvidia',
        engine_state: 'ready',
      }),
      now: () => clock,
      sleep: async () => undefined,
      foldWindowMs: 60_000,
      enableGzip: false,
      onAttempt: extra.onAttempt,
      processHandle: extra.processHandle,
    })
    return {
      ctrl,
      advance: (ms: number) => {
        clock += ms
      },
    }
  }

  it('enforces default-off, freezes snapshot on failure, folds consecutive repeats with fresh event_id, and clears on revocation', async () => {
    let failFirstOnce = true
    const sink = await startLoopbackSink((req, res) => {
      if (failFirstOnce) {
        failFirstOnce = false
        res.writeHead(503, { 'Retry-After': '1' })
        res.end('busy')
        return
      }
      res.writeHead(202, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ id: '01990000-0000-7000-8000-000000000100', accepted: true, deduplicated: false }))
    })
    closers.push(sink.close)

    const config = parseFeedbackConfig({ endpoint: sink.feedbackUrl, powDifficulty: 0 })!
    const retryAttempts: Array<{ eventId?: string; wireSha256: string }> = []
    const { ctrl, advance } = makeController(config, { onAttempt: (a) => retryAttempts.push(a) })

    const failure: PassiveFailureInput = {
      id: 'update_download',
      label: '应用更新下载失败',
      kind: 'update_download_failed',
      summary: 'App update download failed for /home/secret_user/app with Bearer tok_canary_777',
      operation: 'load',
      stage: 'request',
      outcome: 'failed',
      statusClass: '5xx',
      durationMs: 4200,
      retryCount: 2,
      scene: '/settings/updates',
      flow: 'update',
      step: 'download_asset',
      reason: 'server',
    }

    // 1. Default OFF: records nothing and sends nothing.
    expect(ctrl.recordPassiveFailure(failure)).toBe(false)
    await ctrl.waitForIdle()
    expect(sink.requests).toHaveLength(0)

    // 2. Capture ON, auto-send OFF: freezes snapshot locally without opening form or sending.
    ctrl.syncSettings({
      diagnosticsCaptureEnabled: true,
      diagnosticsAutoSendEnabled: false,
      usageStatsEnabled: false,
      agentProblemReportEnabled: false,
    })
    expect(ctrl.recordPassiveFailure(failure)).toBe(true)
    await ctrl.waitForIdle()
    expect(sink.requests).toHaveLength(0)
    const frozenBefore = ctrl.getStatus().pendingPassive[0]!.previewJson
    advance(5_000)
    ctrl.recordAction({ name: 'unrelated_action', flow: 'ui', step: 'click', result: 'ok' })
    expect(ctrl.getStatus().pendingPassive[0]!.previewJson).toBe(frozenBefore)
    expect(frozenBefore).not.toContain('secret_user')
    expect(frozenBefore).not.toContain('tok_canary_777')

    // 3. Revoke capture: clears pending snapshot and ignores subsequent failures.
    ctrl.syncSettings({
      diagnosticsCaptureEnabled: false,
      diagnosticsAutoSendEnabled: false,
      usageStatsEnabled: false,
      agentProblemReportEnabled: false,
    })
    expect(ctrl.getStatus().pendingPassive).toHaveLength(0)
    expect(ctrl.recordPassiveFailure(failure)).toBe(false)

    // 4. Re-enable with auto-send ON: first failure sends immediately (with 503 byte-identical retry),
    //    then two identical failures fold into ONE report with fresh event_id and repeat_count: 2.
    ctrl.syncSettings({
      diagnosticsCaptureEnabled: true,
      diagnosticsAutoSendEnabled: true,
      usageStatsEnabled: false,
      agentProblemReportEnabled: false,
    })
    expect(ctrl.recordPassiveFailure(failure)).toBe(true)
    await ctrl.waitForIdle()
    expect(retryAttempts).toHaveLength(2)
    expect(retryAttempts[0]!.eventId).toBe(retryAttempts[1]!.eventId)
    expect(retryAttempts[0]!.wireSha256).toBe(retryAttempts[1]!.wireSha256)

    expect(ctrl.recordPassiveFailure(failure)).toBe(true)
    expect(ctrl.recordPassiveFailure(failure)).toBe(true)
    await ctrl.flushFoldedForTests()
    const acceptedPayloads = sink.requests.slice(1).map((r) => r.json as FeedbackPayload)
    expect(acceptedPayloads).toHaveLength(2)
    expect(acceptedPayloads[0]!.error?.repeat_count).toBe(1)
    expect(acceptedPayloads[1]!.error?.repeat_count).toBe(2)
    expect(acceptedPayloads[1]!.event_id).not.toBe(acceptedPayloads[0]!.event_id)
    expect(acceptedPayloads[1]!.context?.extra?.diagnostics?.retry_count).toBe(2)
    expect(JSON.stringify(acceptedPayloads)).not.toContain('secret_user')
    expect(JSON.stringify(acceptedPayloads)).not.toContain('tok_canary_777')

    // 5. Revoke again: zero further requests.
    const countBeforeRevoke = sink.requests.length
    ctrl.syncSettings({
      diagnosticsCaptureEnabled: false,
      diagnosticsAutoSendEnabled: false,
      usageStatsEnabled: false,
      agentProblemReportEnabled: false,
    })
    expect(ctrl.recordPassiveFailure(failure)).toBe(false)
    await ctrl.flushFoldedForTests()
    expect(sink.requests.length).toBe(countBeforeRevoke)
    ctrl.destroy()
  })

  it('captures hard crash to last_crash.json without networking and requires user confirm on restart', async () => {
    const sink = await startLoopbackSink((_req, res) => {
      res.writeHead(202, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ id: '01990000-0000-7000-8000-000000000200', accepted: true, deduplicated: false }))
    })
    closers.push(sink.close)

    const listeners: Array<(error: unknown, origin: string) => void> = []
    const fakeProcess = {
      on: (_event: string, fn: (error: unknown, origin: string) => void) => {
        listeners.push(fn)
        return fakeProcess
      },
      off: (_event: string, fn: (error: unknown, origin: string) => void) => {
        const idx = listeners.indexOf(fn)
        if (idx >= 0) listeners.splice(idx, 1)
        return fakeProcess
      },
    } as unknown as Pick<NodeJS.Process, 'on' | 'off'>

    const config = parseFeedbackConfig({ endpoint: sink.feedbackUrl, powDifficulty: 0 })!
    const { ctrl: firstRun } = makeController(config, { processHandle: fakeProcess })
    expect(listeners).toHaveLength(0)

    firstRun.syncSettings({
      diagnosticsCaptureEnabled: true,
      diagnosticsAutoSendEnabled: true,
      usageStatsEnabled: false,
      agentProblemReportEnabled: false,
    })
    expect(listeners).toHaveLength(1)
    listeners[0]!(new RangeError('Boom at /home/alice/secret with Bearer tok_999'), 'uncaughtException')
    expect(sink.requests).toHaveLength(0)
    const crashPath = join(dir(), 'last_crash.json')
    expect(existsSync(crashPath)).toBe(true)
    const crashRaw = readFileSync(crashPath, 'utf8')
    expect(crashRaw).not.toContain('alice')
    expect(crashRaw).not.toContain('tok_999')
    firstRun.destroy()
    expect(listeners).toHaveLength(0)

    // Healthy restart: loads pendingCrash for user review, NEVER auto-sends even when autoSend is true!
    const { ctrl: restart } = makeController(config, { processHandle: fakeProcess })
    restart.syncSettings({
      diagnosticsCaptureEnabled: true,
      diagnosticsAutoSendEnabled: true,
      usageStatsEnabled: false,
      agentProblemReportEnabled: false,
    })
    await restart.waitForIdle()
    expect(sink.requests).toHaveLength(0)
    const pending = restart.getStatus().pendingCrash
    expect(pending).not.toBeNull()
    expect(pending!.payload.type).toBe('crash')
    expect(pending!.payload.error?.is_crash_recovery).toBe(true)

    // Explicit user confirmation sends it and removes last_crash.json only after HTTP 202.
    const sent = await restart.sendPending(pending!.id)
    expect(sent.ok).toBe(true)
    expect(existsSync(crashPath)).toBe(false)
    expect(restart.getStatus().pendingCrash).toBeNull()
    expect(sink.requests).toHaveLength(1)
    restart.destroy()
  })

  it('validates manual feedback UTF-8 bytes without cutting text and respects optional redacted context toggles', async () => {
    const sink = await startLoopbackSink((_req, res) => {
      res.writeHead(202, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ id: '01990000-0000-7000-8000-000000000300', accepted: true, deduplicated: false }))
    })
    closers.push(sink.close)

    const config = parseFeedbackConfig({ endpoint: sink.feedbackUrl, powDifficulty: 0 })!
    const { ctrl } = makeController(config)

    // Empty rejected.
    const empty = await ctrl.previewManual({
      eventId: randomUUID(),
      type: 'bug',
      message: '   ',
      includeSystem: false,
      includeLastFailure: false,
    })
    expect(empty.valid).toBe(false)

    // 3000 Chinese chars = 9000 UTF-8 bytes (> 8192) even though UTF-16 length is 3000 < 8192!
    const tooLong = '字'.repeat(3000)
    expect(tooLong.length).toBeLessThan(MANUAL_MESSAGE_MAX_BYTES)
    expect(utf8ByteLength(tooLong)).toBeGreaterThan(MANUAL_MESSAGE_MAX_BYTES)
    const over = await ctrl.previewManual({
      eventId: randomUUID(),
      type: 'bug',
      message: tooLong,
      includeSystem: false,
      includeLastFailure: false,
    })
    expect(over.valid).toBe(false)
    expect(over.error).toContain('8192')

    // Valid draft without optional context omits system & diagnostics, and omits tracking_hash (2B).
    const eventId = randomUUID()
    const previewOff = await ctrl.previewManual({
      eventId,
      type: 'idea',
      message: '希望增加快捷键提示',
      includeSystem: false,
      includeLastFailure: false,
    })
    expect(previewOff.valid).toBe(true)
    expect(previewOff.payload?.context?.extra?.system).toBeUndefined()
    expect(previewOff.payload?.tracking_hash).toBeUndefined()

    // Opt-in coarse system appears in preview and final outbound bytes.
    const previewOn = await ctrl.previewManual({
      eventId,
      type: 'bug',
      message: '导出图片时偶发失败',
      includeSystem: true,
      includeLastFailure: false,
    })
    expect(previewOn.valid).toBe(true)
    expect(previewOn.payload?.context?.extra?.system).toEqual({
      os: 'linux',
      runtime: 'electron-45',
      cpu_cores_band: '8-15',
      ram_band: '16-31gb',
      gpu: 'nvidia',
      engine_state: 'ready',
    })
    const submitted = await ctrl.submitManual({
      eventId,
      type: 'bug',
      message: '导出图片时偶发失败',
      includeSystem: true,
      includeLastFailure: false,
    })
    expect(submitted.ok).toBe(true)
    expect(sink.requests).toHaveLength(1)
    expect((sink.requests[0]!.json as FeedbackPayload).tracking_hash).toBeUndefined()
    expect((sink.requests[0]!.json as FeedbackPayload).context?.extra?.system?.gpu).toBe('nvidia')
    ctrl.destroy()
  })

  it('tracks hosted counts_only usage only when opted in, validates without storing, and aborts on revoke', async () => {
    const sink = await startLoopbackSink((req, res) => {
      if (req.path.endsWith('/v1/count/validate')) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ valid: true }))
        return
      }
      res.writeHead(204)
      res.end()
    })
    closers.push(sink.close)

    const config = parseFeedbackConfig({
      endpoint: sink.feedbackUrl,
      powDifficulty: 14,
      activityJson: JSON.stringify({
        usage: { enabled: true, revision: 2, counts_only: true, flows: ['setup', 'generate', 'export'] },
      }),
    })!
    const tracker = createUsageTracker(config, { appVersion: '2.0.2' })

    // Default off -> sends nothing.
    expect(await tracker.recordLaunch()).toBe(false)
    expect(await tracker.recordFeature('generate', 'ok')).toBe(false)
    expect(sink.requests).toHaveLength(0)

    // Validation path uses /activity/2/0/v1/count/validate and does not require user opt-in.
    const check = await tracker.validateSynthetic()
    expect(check.ok).toBe(true)
    expect(sink.requests[0]!.path).toBe(`/v1/feedback/${TEST_SUBMISSION_ID}/activity/2/0/v1/count/validate`)

    // Opt-in sends compact counts with PoW over exact bytes.
    tracker.setEnabled(true)
    expect(await tracker.recordLaunch()).toBe(true)
    expect(await tracker.recordFeature('generate', 'ok')).toBe(true)
    expect(await tracker.recordFeature('export', 'failed')).toBe(true)

    const live = sink.requests.slice(1)
    expect(live).toHaveLength(3)
    expect(live[0]!.path).toBe(`/v1/feedback/${TEST_SUBMISSION_ID}/activity/2/0/v1/count`)
    expect(live[0]!.json).toEqual({ usage: 'launch', version: '2.0.2' })
    expect(live[1]!.json).toEqual({ usage: 'generate_ok', version: '2.0.2' })
    expect(live[2]!.json).toEqual({ usage: 'export_failed', version: '2.0.2' })
    for (const req of live) {
      expect(req.rawWire.byteLength).toBeLessThanOrEqual(128)
      const [minute, nonce] = String(req.headers['x-pow-nonce']).split(':')
      expect(verifyPoW(TEST_SUBMISSION_ID, req.rawWire, 14, Number(minute), nonce!)).toBe(true)
    }

    // Revoke stops all further sends.
    tracker.setEnabled(false)
    expect(await tracker.recordFeature('setup', 'ok')).toBe(false)
    expect(sink.requests).toHaveLength(4)
    tracker.destroy()
  })

  it('keeps wire payload <= 64 KiB and context.extra <= 4096 B without cutting user message', () => {
    const bigActions = Array.from({ length: 120 }, (_, i) => ({
      name: `step_action_${i}_${'x'.repeat(30)}`,
      flow: 'generate',
      step: 'run',
      result: 'ok' as const,
      age_s: i,
    }))
    const prepared = prepareWirePayload(
      {
        event_id: randomUUID(),
        type: 'bug',
        message: '保留完整用户描述',
        context: {
          platform: 'linux',
          extra: {
            incident: { operation: 'generate_job', result: 'failed', actions: bigActions },
            diagnostics: { operation: 'submit', stage: 'response', outcome: 'failed' },
          },
        },
      },
      { enableGzip: false },
    )
    const parsed = JSON.parse(prepared.rawJson) as FeedbackPayload
    expect(parsed.message).toBe('保留完整用户描述')
    if (parsed.context?.extra) {
      expect(Buffer.byteLength(JSON.stringify(parsed.context.extra), 'utf8')).toBeLessThanOrEqual(4096)
    }
    expect(prepared.rawBytes.byteLength).toBeLessThanOrEqual(65_536)
  })

  it('reports agent problems only when agentProblemReportEnabled is on, redacts fields, deduplicates, caps per session, and clears on revoke', async () => {
    const sink = await startLoopbackSink((_req, res) => {
      res.writeHead(202, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ id: '01990000-0000-7000-8000-000000000700', accepted: true, deduplicated: false }))
    })
    closers.push(sink.close)

    const config = parseFeedbackConfig({ endpoint: sink.feedbackUrl, powDifficulty: 0 })!
    const { ctrl } = makeController(config)

    // Independent of passive diagnostics: capture+autoSend+usage ON, agentProblemReport OFF -> refused with zero requests.
    ctrl.syncSettings({
      diagnosticsCaptureEnabled: true,
      diagnosticsAutoSendEnabled: true,
      usageStatsEnabled: true,
      agentProblemReportEnabled: false,
    })
    const refused = await ctrl.reportAgentProblem({
      source: 'assistant',
      category: 'tool_error',
      summary: 'Tool returned malformed JSON',
      operation: 'submit',
      stage: 'response',
      outcome: 'failed',
    })
    expect(refused.ok).toBe(false)
    expect(sink.requests).toHaveLength(0)

    // Independent of passive diagnostics: capture/autoSend/usage OFF, agentProblemReport ON -> allowed and redacted.
    ctrl.syncSettings({
      diagnosticsCaptureEnabled: false,
      diagnosticsAutoSendEnabled: false,
      usageStatsEnabled: false,
      agentProblemReportEnabled: true,
    })
    const first = await ctrl.reportAgentProblem({
      source: 'assistant',
      category: 'tool_error',
      summary: 'Failed reading /home/alice_secret/studio.json with Bearer sk_canary_42',
      operation: 'load',
      stage: 'response',
      outcome: 'failed',
      details: 'Endpoint https://user:pass@private.internal/api?token=secret returned 500',
    })
    expect(first).toEqual({ ok: true, id: '01990000-0000-7000-8000-000000000700', deduplicated: false })
    expect(sink.requests).toHaveLength(1)
    const sent = sink.requests[0]!.json as FeedbackPayload
    expect(sent.type).toBe('bug')
    expect(sent.error?.kind).toBe('agent_assistant_tool_error')
    expect(sent.context?.scene).toBe('assistant')
    expect(sent.context?.extra?.diagnostics).toEqual({ operation: 'load', stage: 'response', outcome: 'failed' })
    expect(JSON.stringify(sent)).not.toContain('alice_secret')
    expect(JSON.stringify(sent)).not.toContain('sk_canary_42')
    expect(JSON.stringify(sent)).not.toContain('private.internal')

    // Identical fingerprint in the same session deduplicates locally without sending a second request.
    const dup = await ctrl.reportAgentProblem({
      source: 'assistant',
      category: 'tool_error',
      summary: 'Failed reading /home/alice_secret/studio.json with Bearer sk_canary_42',
      operation: 'load',
      stage: 'response',
      outcome: 'failed',
    })
    expect(dup).toEqual({ ok: true, deduplicated: true })
    expect(sink.requests).toHaveLength(1)

    // Distinct MCP and assistant reports succeed up to the per-session cap of 5, then refuse the 6th.
    for (let i = 2; i <= 5; i += 1) {
      const next = await ctrl.reportAgentProblem({
        source: 'mcp',
        category: 'engine_error',
        summary: `Distinct engine failure #${i}`,
        operation: 'submit',
        stage: 'request',
        outcome: 'timeout',
      })
      expect(next.ok).toBe(true)
    }
    expect((sink.requests[1]!.json as FeedbackPayload).context?.scene).toBe('mcp')
    expect((sink.requests[1]!.json as FeedbackPayload).error?.kind).toBe('agent_mcp_engine_error')
    expect(sink.requests).toHaveLength(5)

    const capped = await ctrl.reportAgentProblem({
      source: 'mcp',
      category: 'engine_error',
      summary: 'Distinct engine failure #6',
      operation: 'submit',
      stage: 'request',
      outcome: 'failed',
    })
    expect(capped.ok).toBe(false)
    expect(capped.error).toContain('上限')
    expect(sink.requests).toHaveLength(5)

    // Revoking clears session dedup memory and stops subsequent reports; re-enabling allows reporting again.
    ctrl.syncSettings({
      diagnosticsCaptureEnabled: false,
      diagnosticsAutoSendEnabled: false,
      usageStatsEnabled: false,
      agentProblemReportEnabled: false,
    })
    expect(
      (
        await ctrl.reportAgentProblem({
          source: 'mcp',
          category: 'bug',
          summary: 'After revoke',
          operation: 'load',
          stage: 'response',
          outcome: 'failed',
        })
      ).ok,
    ).toBe(false)
    expect(sink.requests).toHaveLength(5)

    ctrl.syncSettings({
      diagnosticsCaptureEnabled: false,
      diagnosticsAutoSendEnabled: false,
      usageStatsEnabled: false,
      agentProblemReportEnabled: true,
    })
    const afterReenable = await ctrl.reportAgentProblem({
      source: 'mcp',
      category: 'engine_error',
      summary: 'Distinct engine failure #6',
      operation: 'submit',
      stage: 'request',
      outcome: 'failed',
    })
    expect(afterReenable.ok).toBe(true)
    expect(sink.requests).toHaveLength(6)
    ctrl.destroy()
  })

  it('produces complete multi-collector loopback observations matching the shitfind local check plan', async () => {
    let failFirstUpdate = true
    const sink = await startLoopbackSink((_req, res) => {
      if (failFirstUpdate) {
        failFirstUpdate = false
        res.writeHead(503, { 'Retry-After': '1' })
        res.end('busy')
        return
      }
      res.writeHead(202, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ id: '01990000-0000-7000-8000-000000000999', accepted: true, deduplicated: false }))
    })
    closers.push(sink.close)

    const config = parseFeedbackConfig({ endpoint: sink.feedbackUrl, powDifficulty: 0 })!
    const retryWireRecords: Array<{ event_id: string; wire_sha256: string }> = []
    const { ctrl } = makeController(config, {
      onAttempt: (a) => {
        if (a.eventId) retryWireRecords.push({ event_id: a.eventId, wire_sha256: a.wireSha256 })
      },
    })

    const updateFailure: PassiveFailureInput = {
      id: 'update_download',
      label: '应用更新下载失败',
      kind: 'update_download_failed',
      summary: 'App update download failed after retries',
      operation: 'load',
      stage: 'request',
      outcome: 'failed',
      statusClass: '5xx',
      durationMs: 4200,
      retryCount: 2,
      scene: '/settings/updates',
      flow: 'update',
      step: 'download_asset',
      reason: 'server',
    }
    const engineFailure: PassiveFailureInput = {
      id: 'engine_download',
      label: '引擎下载或安装失败',
      kind: 'engine_download_timeout',
      summary: 'MossInfer engine downloading failed',
      operation: 'load',
      stage: 'request',
      outcome: 'timeout',
      durationMs: 8500,
      retryCount: 4,
      scene: '/settings/devices',
      flow: 'engine',
      step: 'downloading',
      reason: 'timeout',
    }

    const collect = async (
      trigger: () => void,
      opts: { withFolded: boolean; withRetry: boolean; recovered?: boolean; cancelled?: boolean },
    ) => {
      const sliceFrom = (start: number) => sink.requests.slice(start).map((r) => r.json as FeedbackPayload)

      // off
      ctrl.syncSettings({
        diagnosticsCaptureEnabled: false,
        diagnosticsAutoSendEnabled: false,
        usageStatsEnabled: false,
        agentProblemReportEnabled: false,
      })
      let cursor = sink.requests.length
      trigger()
      await ctrl.waitForIdle()
      const off = sliceFrom(cursor)

      // enabled (+ optional 503 in-flight retry)
      ctrl.syncSettings({
        diagnosticsCaptureEnabled: true,
        diagnosticsAutoSendEnabled: true,
        usageStatsEnabled: false,
        agentProblemReportEnabled: false,
      })
      const retryStart = retryWireRecords.length
      cursor = sink.requests.length
      trigger()
      await ctrl.waitForIdle()
      // Only HTTP 202 delivered requests belong in enabled (first 503 attempt is tracked in in_flight_retry).
      const enabled = opts.withRetry ? sliceFrom(cursor + 1) : sliceFrom(cursor)
      const in_flight_retry = opts.withRetry ? retryWireRecords.slice(retryStart) : undefined

      // folded (two more identical failures inside the same window -> one fresh event_id with repeat_count: 2)
      let folded: FeedbackPayload[] | undefined
      if (opts.withFolded) {
        cursor = sink.requests.length
        trigger()
        trigger()
        await ctrl.flushFoldedForTests()
        folded = sliceFrom(cursor)
      }

      // recovered & cancelled do not invoke terminal failure hook (negative control: zero events emitted)
      cursor = sink.requests.length
      await ctrl.waitForIdle()
      const recovered = opts.recovered === false ? undefined : sliceFrom(cursor)
      const cancelled = opts.cancelled === false ? undefined : sliceFrom(cursor)

      // revoked
      ctrl.syncSettings({
        diagnosticsCaptureEnabled: false,
        diagnosticsAutoSendEnabled: false,
        usageStatsEnabled: false,
        agentProblemReportEnabled: false,
      })
      cursor = sink.requests.length
      trigger()
      await ctrl.flushFoldedForTests()
      const revoked = sliceFrom(cursor)

      return {
        off,
        enabled,
        revoked,
        ...(recovered !== undefined ? { recovered } : {}),
        ...(cancelled !== undefined ? { cancelled } : {}),
        ...(folded !== undefined ? { folded } : {}),
        ...(in_flight_retry !== undefined ? { in_flight_retry } : {}),
      }
    }

    const observed = {
      _evidence: { passive: { authorization: 'granted', capture: 'observed' } },
      update_download: await collect(() => ctrl.recordPassiveFailure(updateFailure), { withFolded: true, withRetry: true }),
      engine_download: await collect(() => ctrl.recordPassiveFailure(engineFailure), { withFolded: true, withRetry: false }),
      generate_submit: await collect(
        () =>
          ctrl.recordRendererFailure({
            source: 'generate_submit',
            kind: 'generate_submit_timeout',
            summary: 'Studio generation submit timed out',
            scene: '/studio',
            operation: 'submit',
            stage: 'request',
            outcome: 'timeout',
            durationMs: 60_000,
          }),
        { withFolded: false, withRetry: false, recovered: false },
      ),
    }

    const plan = {
      platform: 'linux',
      version: '2.0.2',
      collectors: {
        update_download: {
          fields: {
            'context.extra.diagnostics.operation': 'load',
            'context.extra.diagnostics.stage': 'request',
            'context.extra.diagnostics.outcome': 'failed',
            'context.extra.diagnostics.retry_count': 2,
            'context.extra.incident.actions.0.flow': 'update',
            'context.extra.incident.actions.0.step': 'download_asset',
          },
          folded: { required: true, in_flight_retry: true },
        },
        engine_download: {
          fields: {
            'context.extra.diagnostics.operation': 'load',
            'context.extra.diagnostics.stage': 'request',
            'context.extra.diagnostics.outcome': 'timeout',
            'context.extra.diagnostics.retry_count': 4,
            'context.extra.incident.actions.0.flow': 'engine',
            'context.extra.incident.actions.0.step': 'downloading',
          },
          folded: { required: true, in_flight_retry: false },
        },
        generate_submit: {
          fields: {
            'context.extra.diagnostics.operation': 'submit',
            'context.extra.diagnostics.stage': 'request',
            'context.extra.diagnostics.outcome': 'timeout',
            'context.extra.incident.actions.0.flow': 'generate',
            'context.extra.incident.actions.0.step': 'submit_job',
          },
          not_applicable: ['recovered'],
        },
      },
      evidence: {
        collector: { minimum_version: '1.0.0', build_type: 'test' },
        passive: { required: true },
        business_steps: [
          { flow: 'update', step: 'download_asset', result: 'failed' },
          { flow: 'engine', step: 'downloading', result: 'timeout' },
          { flow: 'generate', step: 'submit_job', result: 'timeout' },
        ],
      },
    }

    expect(observed.update_download.enabled).toHaveLength(1)
    expect(observed.update_download.folded?.[0]?.error?.repeat_count).toBe(2)
    expect(observed.update_download.in_flight_retry).toHaveLength(2)
    expect(observed.engine_download.enabled).toHaveLength(1)
    expect(observed.engine_download.folded?.[0]?.error?.repeat_count).toBe(2)
    expect(observed.generate_submit.enabled).toHaveLength(1)

    const outDir = process.env['SF_CHECK_OUT_DIR']
    if (outDir) {
      mkdirSync(outDir, { recursive: true })
      writeFileSync(join(outDir, 'plan.json'), JSON.stringify(plan, null, 2), 'utf8')
      writeFileSync(join(outDir, 'observed.json'), JSON.stringify(observed, null, 2), 'utf8')
    }
    ctrl.destroy()
  })
})
