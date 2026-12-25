import { afterEach, describe, expect, it, vi } from 'vitest'
import { ipcMain } from '@test/mocks/electron'
import { Events, Ipc } from '@shared/channels'
import { resolveToolset, toolDefinitions } from '@shared/agent/registry'
import type { AiToolCall, AiToolDefinition } from '@shared/ai'
import { updateSettings } from '@main/services/settings'

const chat = vi.hoisted(() => vi.fn())
const reportAgentProblem = vi.hoisted(() => vi.fn())
vi.mock('@main/services/ai', async (original) => ({ ...(await original<typeof import('@main/services/ai')>()), chat }))
vi.mock('@main/services/feedback', async (original) => ({
  ...(await original<typeof import('@main/services/feedback')>()),
  reportAgentProblem,
}))

const { registerIpc } = await import('@main/ipc')
registerIpc()

afterEach(() => {
  chat.mockReset()
  reportAgentProblem.mockReset()
  updateSettings({ agentProblemReportEnabled: false })
})

function sender() {
  const sent: Array<{ channel: string; payload: unknown }> = []
  return { id: 1, sent, isDestroyed: () => false, send: (channel: string, payload: unknown) => sent.push({ channel, payload }) }
}

const chatInput = { providerId: 'p', message: 'hi', mode: 'auto' }

describe('main/ipc aiChat: the built-in 助手', () => {
  it('gets the 13 studio tools of its own registry, not the capability registry', async () => {
    chat.mockResolvedValue({})
    await ipcMain.handlers.get(Ipc.aiChat)!({ sender: sender() }, chatInput)
    const { tools, agentProblemReportEnabled } = chat.mock.calls[0]![1] as {
      tools: AiToolDefinition[]
      agentProblemReportEnabled: boolean
    }
    expect(agentProblemReportEnabled).toBe(false)
    expect(tools.map((tool) => tool.name)).toEqual(toolDefinitions(resolveToolset({ page: 'studio' })).map((tool) => tool.name))
    expect(tools).toHaveLength(13)
    expect(tools.every((tool) => tool.name.startsWith('studio_'))).toBe(true)
  })

  it('enables studio_report_problem and handles it directly in main when agentProblemReportEnabled is true', async () => {
    updateSettings({ agentProblemReportEnabled: true })
    chat.mockResolvedValue({})
    reportAgentProblem.mockResolvedValue({ ok: true, id: 'receipt-1', deduplicated: false })
    const window = sender()
    await ipcMain.handlers.get(Ipc.aiChat)!({ sender: window }, { ...chatInput, mode: 'advanced' })
    const { tools, agentProblemReportEnabled, runTool } = chat.mock.calls[0]![1] as {
      tools: AiToolDefinition[]
      agentProblemReportEnabled: boolean
      runTool: (call: AiToolCall, mode: 'auto' | 'advanced', turnId: string) => Promise<{ ok: boolean; content: string }>
    }
    expect(agentProblemReportEnabled).toBe(true)
    expect(tools).toHaveLength(14)
    expect(tools.some((tool) => tool.name === 'studio_report_problem')).toBe(true)

    const result = await runTool(
      {
        id: 'call-report',
        name: 'studio_report_problem',
        arguments: JSON.stringify({
          category: 'engine_error',
          summary: 'Engine exited unexpectedly',
          operation: 'submit',
          stage: 'response',
          outcome: 'failed',
        }),
      },
      'advanced',
      'msg-2',
    )
    expect(window.sent).toEqual([])
    expect(reportAgentProblem).toHaveBeenCalledWith({
      source: 'assistant',
      category: 'engine_error',
      summary: 'Engine exited unexpectedly',
      operation: 'submit',
      stage: 'response',
      outcome: 'failed',
    })
    expect(result).toEqual({
      ok: true,
      content: JSON.stringify({ reported: true, receiptId: 'receipt-1', deduplicated: false }),
    })
  })

  it("runs its tool calls in the window that asked, as the 助手's turn and never as an external Agent's", async () => {
    chat.mockResolvedValue({})
    const window = sender()
    await ipcMain.handlers.get(Ipc.aiChat)!({ sender: window }, chatInput)
    const { runTool } = chat.mock.calls[0]![1] as { runTool: (call: AiToolCall, mode: 'auto', turnId: string) => Promise<unknown> }
    const done = runTool({ id: 'call-1', name: 'studio_set_prompt', arguments: '{"prompt":"猫"}' }, 'auto', 'msg-1')
    expect(window.sent).toEqual([
      {
        channel: Events.aiToolCall,
        payload: { callId: 'call-1', name: 'studio_set_prompt', arguments: '{"prompt":"猫"}', mode: 'auto', turnId: 'msg-1' },
      },
    ])
    await ipcMain.handlers.get(Ipc.aiToolResult)!({ sender: window }, { callId: 'call-1', result: { ok: true, content: '{}' } })
    await expect(done).resolves.toEqual({ ok: true, content: '{}' })
  })
})
