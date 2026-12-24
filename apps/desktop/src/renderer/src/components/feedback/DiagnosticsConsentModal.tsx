import { useState } from 'react'
import { useApp } from '../../store'
import { Button, Group, Modal, Row, useToast } from '../ui'
import { Switch } from '../form'

/**
 * First-launch consent prompt for passive diagnostics and anonymous usage counts.
 *
 * All settings stay false until the user confirms this dialog. Inside the dialog
 * the toggles start enabled so the user can review and manually turn off any
 * option before continuing, or click 全部关闭 / close to keep everything off.
 */
export function DiagnosticsConsentModal(): React.JSX.Element | null {
  const ready = useApp((state) => state.ready)
  const settings = useApp((state) => state.settings)
  const saveSettings = useApp((state) => state.saveSettings)
  const toast = useToast()

  const [capture, setCapture] = useState(true)
  const [autoSend, setAutoSend] = useState(true)
  const [usage, setUsage] = useState(true)
  const [agentReport, setAgentReport] = useState(true)
  const [saving, setSaving] = useState(false)

  const open = Boolean(ready && settings && !settings.diagnosticsConsentAsked)

  async function saveChoice(choice: { capture: boolean; autoSend: boolean; usage: boolean; agentReport: boolean }): Promise<void> {
    if (saving) return
    setSaving(true)
    try {
      await saveSettings({
        diagnosticsConsentAsked: true,
        diagnosticsCaptureEnabled: choice.capture,
        diagnosticsAutoSendEnabled: choice.capture && choice.autoSend,
        usageStatsEnabled: choice.usage,
        agentProblemReportEnabled: choice.agentReport,
      })
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      title="帮助我们改进 MossStudio"
      description="你的反馈对我们非常重要，非常感谢你愿意帮助我们把 MossStudio 做得更稳定、更好用。"
      width="max-w-lg"
      onClose={() => void saveChoice({ capture: false, autoSend: false, usage: false, agentReport: false })}
      footer={
        <>
          <Button
            tone="ghost"
            size="md"
            disabled={saving}
            onClick={() => void saveChoice({ capture: false, autoSend: false, usage: false, agentReport: false })}
          >
            全部关闭
          </Button>
          <Button
            tone="primary"
            size="md"
            disabled={saving}
            data-dialog-initial-focus
            onClick={() => void saveChoice({ capture, autoSend: capture && autoSend, usage, agentReport })}
          >
            确认并继续
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-ui text-ink-2">
          以下选项仅收集脱敏后的匿名故障摘要与功能次数统计（发送至 shitfind.com），
          <strong className="font-medium text-ink">绝不包含提示词、图片、文件路径、URL、账号、令牌、密码或原始日志等任何敏感信息</strong>
          。各项可分别开启或关闭，之后你随时可以在「设置 › 关于」里手动关闭。
        </p>

        <Group className="bg-well">
          <Row title="本地故障捕获" description="记录更新、引擎、模型下载、出图与崩溃的脱敏故障摘要；关闭后不监听也不保留快照。">
            <Switch
              aria-label="本地故障捕获"
              checked={capture}
              disabled={saving}
              onCheckedChange={(next) => {
                setCapture(next)
                if (!next) setAutoSend(false)
              }}
            />
          </Row>
          <Row
            title="自动发送匿名故障摘要"
            description="在故障发生后后台自动发送脱敏摘要（不含原始日志与堆栈）；关闭则仅保存在本地供你手动查看。"
          >
            <Switch
              aria-label="自动发送匿名故障摘要"
              checked={capture && autoSend}
              disabled={saving || !capture}
              onCheckedChange={setAutoSend}
            />
          </Row>
          <Row title="匿名使用统计" description="仅统计应用启动与准备、生成、导出核心流程的成败次数，不含设备、账号或运行标识。">
            <Switch aria-label="匿名使用统计" checked={usage} disabled={saving} onCheckedChange={setUsage} />
          </Row>
          <Row
            title="助手与 MCP 主动汇报问题"
            description="在内置创作助手与 MCP 外部 Agent 提示词中启用故障汇报：遇到软件异常时自动提交脱敏摘要，不含提示词、路径或凭据。"
          >
            <Switch aria-label="助手与 MCP 主动汇报问题" checked={agentReport} disabled={saving} onCheckedChange={setAgentReport} />
          </Row>
        </Group>
      </div>
    </Modal>
  )
}
