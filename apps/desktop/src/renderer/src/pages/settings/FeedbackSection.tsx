import { useCallback, useEffect, useState } from 'react'
import { Eye, Send, Trash2 } from 'lucide-react'
import { Events, Ipc } from '@shared/channels'
import {
  MANUAL_MESSAGE_MAX_BYTES,
  utf8ByteLength,
  type FeedbackPreviewResult,
  type FeedbackStatusInfo,
  type FeedbackSubmitResult,
  type ManualFeedbackType,
  type PendingFeedbackItem,
} from '@shared/feedback'
import { call, onEvent } from '../../lib/api'
import { dateTime } from '../../lib/format'
import { useApp } from '../../store'
import { Notice } from '../../components/common/Notice'
import { Field, Input, Switch, Textarea } from '../../components/form'
import { Button, FieldLabel, Group, Pill, Row, Section, Segmented, useToast } from '../../components/ui'

function newEventId(): string {
  return crypto.randomUUID()
}

const FEEDBACK_TYPE_OPTIONS: Array<{ value: ManualFeedbackType; label: string }> = [
  { value: 'bug', label: '问题反馈' },
  { value: 'idea', label: '功能建议' },
  { value: 'other', label: '其他' },
]

function PendingReportCard({
  item,
  endpointHost,
  busy,
  onSend,
  onDiscard,
}: {
  item: PendingFeedbackItem
  endpointHost: string | null
  busy: boolean
  onSend: (id: string) => void
  onDiscard: (id: string) => void
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-2.5 rounded-xl bg-surface p-4" data-pending-feedback={item.id}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Pill tone={item.source === 'crash' ? 'danger' : 'warn'}>{item.source === 'crash' ? '崩溃恢复' : '待确认故障'}</Pill>
          <span className="truncate text-control font-medium text-ink">{item.label}</span>
        </div>
        <span className="tabular text-caption text-ink-2">
          {item.repeatCount > 1 ? `累计 ${item.repeatCount} 次 · ` : ''}
          {dateTime(item.createdAt)}
        </span>
      </div>
      <p className="text-caption text-ink-2">
        以下为将发送至 {endpointHost ?? 'shitfind.com'} 的完整脱敏内容（{item.byteLength} 字节），不含提示词、路径或凭据。确认后才会发送。
      </p>
      <pre className="selectable max-h-48 overflow-auto rounded-lg bg-well p-3 font-mono text-caption text-ink-2 [overflow-wrap:anywhere]">
        {item.previewJson}
      </pre>
      <div className="flex flex-wrap justify-end gap-2">
        <Button tone="ghost" size="sm" disabled={busy} onClick={() => onDiscard(item.id)}>
          <Trash2 className="size-4" strokeWidth={1.6} />
          丢弃
        </Button>
        <Button tone="secondary" size="sm" disabled={busy} onClick={() => onSend(item.id)}>
          <Send className="size-4" strokeWidth={1.6} />
          确认发送
        </Button>
      </div>
    </div>
  )
}

/** Settings › 关于: diagnostics/usage consent toggles, pending crash/passive review, and manual feedback form. */
export function FeedbackSection(): React.JSX.Element {
  const settings = useApp((state) => state.settings)
  const saveSettings = useApp((state) => state.saveSettings)
  const toast = useToast()

  const [status, setStatus] = useState<FeedbackStatusInfo | null>(null)
  const [savingToggle, setSavingToggle] = useState(false)
  const [pendingBusy, setPendingBusy] = useState<string | null>(null)

  const [eventId, setEventId] = useState<string>(newEventId)
  const [type, setType] = useState<ManualFeedbackType>('bug')
  const [message, setMessage] = useState('')
  const [contact, setContact] = useState('')
  const [includeSystem, setIncludeSystem] = useState(false)
  const [includeLastFailure, setIncludeLastFailure] = useState(false)
  const [preview, setPreview] = useState<FeedbackPreviewResult | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [submitResult, setSubmitResult] = useState<FeedbackSubmitResult | null>(null)

  const loadStatus = useCallback(async () => {
    try {
      setStatus(await call<FeedbackStatusInfo>(Ipc.feedbackStatus))
    } catch {
      // Status stays null if unavailable.
    }
  }, [])

  useEffect(() => {
    void loadStatus()
    return onEvent<FeedbackStatusInfo>(Events.feedbackChanged, (next) => setStatus(next))
  }, [loadStatus])

  const invalidateDraft = useCallback(() => {
    setPreview(null)
    setSubmitResult(null)
    setEventId(newEventId())
  }, [])

  const messageBytes = utf8ByteLength(message)
  const overMessageLimit = messageBytes > MANUAL_MESSAGE_MAX_BYTES

  async function updateConsent(patch: {
    diagnosticsCaptureEnabled?: boolean
    diagnosticsAutoSendEnabled?: boolean
    usageStatsEnabled?: boolean
    agentProblemReportEnabled?: boolean
  }): Promise<void> {
    if (savingToggle) return
    setSavingToggle(true)
    try {
      await saveSettings({ diagnosticsConsentAsked: true, ...patch })
      await loadStatus()
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setSavingToggle(false)
    }
  }

  async function handlePreview(): Promise<void> {
    if (previewing) return
    setPreviewing(true)
    setSubmitResult(null)
    try {
      const result = await call<FeedbackPreviewResult>(Ipc.feedbackPreviewManual, {
        eventId,
        type,
        message,
        ...(contact.trim() ? { contact: contact.trim() } : {}),
        includeSystem,
        includeLastFailure: includeLastFailure && Boolean(status?.lastFailureLabel),
      })
      setPreview(result)
    } catch (error) {
      setPreview({
        valid: false,
        error: error instanceof Error ? error.message : String(error),
        messageBytes,
        payloadBytes: 0,
        endpointHost: status?.endpointHost ?? null,
      })
    } finally {
      setPreviewing(false)
    }
  }

  async function handleSubmit(): Promise<void> {
    if (!preview?.valid || submitting) return
    setSubmitting(true)
    try {
      const result = await call<FeedbackSubmitResult>(Ipc.feedbackSubmitManual, {
        eventId,
        type,
        message,
        ...(contact.trim() ? { contact: contact.trim() } : {}),
        includeSystem,
        includeLastFailure: includeLastFailure && Boolean(status?.lastFailureLabel),
      })
      setSubmitResult(result)
      if (result.ok) {
        toast.push('反馈已发送，感谢你的帮助', 'success')
        setMessage('')
        setContact('')
        setIncludeSystem(false)
        setIncludeLastFailure(false)
        setPreview(null)
        setEventId(newEventId())
      }
    } catch (error) {
      setSubmitResult({
        ok: false,
        retryable: true,
        error: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setSubmitting(false)
    }
  }

  async function handleSendPending(id: string): Promise<void> {
    setPendingBusy(id)
    try {
      const result = await call<FeedbackSubmitResult>(Ipc.feedbackSendPending, { id })
      if (result.ok) {
        toast.push('故障报告已发送', 'success')
        await loadStatus()
      } else {
        toast.push(result.error ?? '发送失败，请稍后重试', 'error')
      }
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setPendingBusy(null)
    }
  }

  async function handleDiscardPending(id: string): Promise<void> {
    setPendingBusy(id)
    try {
      await call(Ipc.feedbackDiscardPending, { id })
      toast.push('已丢弃待发送记录', 'info')
      await loadStatus()
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setPendingBusy(null)
    }
  }

  const captureOn = settings?.diagnosticsCaptureEnabled === true
  const autoSendOn = captureOn && settings?.diagnosticsAutoSendEnabled === true
  const usageOn = settings?.usageStatsEnabled === true
  const agentReportOn = settings?.agentProblemReportEnabled === true
  const pendingItems: PendingFeedbackItem[] = [...(status?.pendingCrash ? [status.pendingCrash] : []), ...(status?.pendingPassive ?? [])]

  return (
    <>
      <Section
        title="诊断与使用统计"
        description="随时可以在这里手动开启或关闭。所有上报均经过脱敏，不含提示词、图片、文件路径、URL、账号、令牌或密码等任何敏感信息。"
      >
        <Group>
          <Row
            title="本地故障捕获"
            description="记录更新、引擎、模型下载、出图与崩溃的脱敏故障摘要；关闭后立即停止监听并清空本地待发记录。"
          >
            <Switch
              aria-label="本地故障捕获"
              checked={captureOn}
              disabled={savingToggle}
              onCheckedChange={(checked) =>
                void updateConsent({
                  diagnosticsCaptureEnabled: checked,
                  ...(checked ? {} : { diagnosticsAutoSendEnabled: false }),
                })
              }
            />
          </Row>
          <Row
            title="自动发送匿名故障摘要"
            description={`开启后将脱敏故障摘要后台发送至 ${status?.endpointHost ?? 'shitfind.com'}（不含原始日志与堆栈）；关闭则仅保留在本地供你手动审阅。`}
          >
            <Switch
              aria-label="自动发送匿名故障摘要"
              checked={autoSendOn}
              disabled={savingToggle || !captureOn}
              onCheckedChange={(checked) => void updateConsent({ diagnosticsAutoSendEnabled: checked })}
            />
          </Row>
          <Row title="匿名使用统计" description="仅统计应用启动及准备、生成、导出核心流程的成败次数，不含设备、账号或运行标识。">
            <Switch
              aria-label="匿名使用统计"
              checked={usageOn}
              disabled={savingToggle}
              onCheckedChange={(checked) => void updateConsent({ usageStatsEnabled: checked })}
            />
          </Row>
          <Row
            title="助手与 MCP 主动汇报问题"
            description="开启后向内置助手与 MCP 外部 Agent 提供故障汇报提示词与工具，遇到软件问题时主动提交脱敏摘要；不含提示词、路径或凭据。"
          >
            <Switch
              aria-label="助手与 MCP 主动汇报问题"
              checked={agentReportOn}
              disabled={savingToggle}
              onCheckedChange={(checked) => void updateConsent({ agentProblemReportEnabled: checked })}
            />
          </Row>
        </Group>
      </Section>

      {pendingItems.length > 0 ? (
        <Section title="待确认的故障报告" description="以下脱敏故障仅保留在本地，经你审阅确认后才会发送。">
          <div className="flex flex-col gap-3">
            {pendingItems.map((item) => (
              <PendingReportCard
                key={item.id}
                item={item}
                endpointHost={status?.endpointHost ?? null}
                busy={pendingBusy === item.id}
                onSend={(id) => void handleSendPending(id)}
                onDiscard={(id) => void handleDiscardPending(id)}
              />
            ))}
          </div>
        </Section>
      ) : null}

      <div className="flex flex-col gap-3 rounded-xl bg-surface p-4" data-feedback-form>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <FieldLabel as="h3">直接提交反馈</FieldLabel>
          <span className="text-caption text-ink-2">发送至 {status?.endpointHost ?? 'shitfind.com'} · 发送前可预览完整内容</span>
        </div>

        <Segmented
          label="反馈类型"
          value={type}
          onChange={(next) => {
            setType(next)
            invalidateDraft()
          }}
          options={FEEDBACK_TYPE_OPTIONS}
        />

        <Field
          label="描述你的问题或建议"
          hint={
            <span className={overMessageLimit ? 'text-danger' : undefined}>
              已用 {messageBytes} / {MANUAL_MESSAGE_MAX_BYTES} UTF-8 字节（超限不会自动截断，请适当精简）
            </span>
          }
        >
          <Textarea
            rows={4}
            value={message}
            onChange={(event) => {
              setMessage(event.target.value)
              invalidateDraft()
            }}
            placeholder="请描述遇到的问题、期望结果或改进建议……（请勿填写密码、密钥或令牌）"
          />
        </Field>

        {overMessageLimit ? (
          <Notice tone="danger" title="正文超出 8192 字节上限">
            当前为 {messageBytes} 字节，请精简描述后再预览发送；我们不会自动裁切你的原文。
          </Notice>
        ) : null}

        <Field label="联系方式（可选）" hint="仅用于回复跟进，不填也可以直接提交。">
          <Input
            value={contact}
            onChange={(event) => {
              setContact(event.target.value)
              invalidateDraft()
            }}
            placeholder="邮箱、GitHub ID 或 QQ（可选）"
          />
        </Field>

        <Group className="bg-well">
          <Row
            title="附带粗粒度系统与版本信息"
            description="仅包含系统类型、架构、Electron 主版本、CPU/内存档位、显卡品牌与引擎状态，不含路径、主机名或序列号。"
          >
            <Switch
              aria-label="附带粗粒度系统与版本信息"
              checked={includeSystem}
              onCheckedChange={(checked) => {
                setIncludeSystem(checked)
                invalidateDraft()
              }}
            />
          </Row>
          {status?.lastFailureLabel ? (
            <Row
              title="附带最近一次脱敏失败摘要"
              description={`最近一次：${status.lastFailureLabel}（仅含固定操作名与状态分类，不含原始日志或提示词）`}
            >
              <Switch
                aria-label="附带最近一次脱敏失败摘要"
                checked={includeLastFailure}
                onCheckedChange={(checked) => {
                  setIncludeLastFailure(checked)
                  invalidateDraft()
                }}
              />
            </Row>
          ) : null}
        </Group>

        {preview ? (
          preview.valid && preview.previewJson ? (
            <div className="flex flex-col gap-1.5" data-feedback-preview>
              <div className="flex items-center justify-between gap-2 text-caption text-ink-2">
                <span>最终发送内容预览（修改上方任意内容后需重新预览）</span>
                <span className="tabular">{preview.payloadBytes} 字节</span>
              </div>
              <pre className="selectable max-h-56 overflow-auto rounded-lg bg-well p-3 font-mono text-caption text-ink-2 [overflow-wrap:anywhere]">
                {preview.previewJson}
              </pre>
            </div>
          ) : (
            <Notice tone="danger" title="无法生成预览">
              {preview.error ?? '请检查反馈内容后再试。'}
            </Notice>
          )
        ) : null}

        {submitResult ? (
          submitResult.ok ? (
            <Notice tone="info" title="反馈已收到">
              感谢你的反馈！回执编号：{submitResult.id ?? '已入队'}
              {submitResult.deduplicated ? '（已与刚提交的相同内容合并）' : ''}
            </Notice>
          ) : (
            <Notice
              tone="danger"
              title="反馈发送失败"
              action={
                submitResult.retryable && preview?.valid ? (
                  <Button size="xs" disabled={submitting} onClick={() => void handleSubmit()}>
                    重试发送
                  </Button>
                ) : undefined
              }
            >
              {submitResult.error ?? '请稍后重试。'}
            </Notice>
          )
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            tone="secondary"
            size="sm"
            disabled={previewing || submitting || !message.trim() || overMessageLimit}
            onClick={() => void handlePreview()}
          >
            <Eye className="size-4" strokeWidth={1.6} />
            {previewing ? '正在生成预览…' : '预览将发送的内容'}
          </Button>
          <Button tone="primary" size="sm" disabled={!preview?.valid || submitting} onClick={() => void handleSubmit()}>
            <Send className="size-4" strokeWidth={1.6} />
            {submitting ? '正在发送…' : '确认发送'}
          </Button>
        </div>
      </div>
    </>
  )
}
