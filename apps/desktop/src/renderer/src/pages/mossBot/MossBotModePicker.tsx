import { Bot, ChevronDown, MessageCircle, Sparkles, type LucideIcon } from 'lucide-react'
import type { MossBotAgentMode } from '@shared/mossBot'
import { Popover } from '../../components/common/Popover'
import { cn } from '../../components/cn'
import { Button } from '../../components/ui'

const MODE_OPTIONS: Array<{
  value: MossBotAgentMode
  label: string
  shortLabel: string
  hint: string
  icon: LucideIcon
}> = [
  {
    value: 'standard',
    label: '标准创作',
    shortLabel: '创作',
    hint: '使用 MossStudio 创作工具与创作技能',
    icon: Sparkles,
  },
  {
    value: 'chat',
    label: '纯聊天',
    shortLabel: '纯聊',
    hint: '不使用工具、不读取项目或文件，只进行对话',
    icon: MessageCircle,
  },
  {
    value: 'omp',
    label: '通用 OMP',
    shortLabel: '通用',
    hint: '通用助手风格，使用当前已授权的 MossStudio 工具',
    icon: Bot,
  },
]

export function MossBotModePicker({
  mode,
  disabled = false,
  side = 'bottom',
  onSelect,
}: {
  mode: MossBotAgentMode
  disabled?: boolean
  side?: 'top' | 'bottom'
  onSelect: (mode: MossBotAgentMode) => void
}): React.JSX.Element {
  const current = MODE_OPTIONS.find((item) => item.value === mode) ?? MODE_OPTIONS[0]!
  const Icon = current.icon

  return (
    <Popover
      align="start"
      side={side}
      label="Agent 模式"
      rootClassName="shrink-0"
      className="w-72 max-w-[calc(100vw-2rem)]"
      trigger={({ toggle, ...triggerProps }) => (
        <Button
          {...triggerProps}
          size="xs"
          tone="ghost"
          className="shrink-0"
          disabled={disabled}
          onClick={toggle}
          data-agent-mode-picker
          title={`${current.label}：${current.hint}`}
        >
          <Icon className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
          <span>{current.shortLabel}</span>
          <ChevronDown className="size-3 text-ink-3" strokeWidth={1.6} aria-hidden="true" />
        </Button>
      )}
    >
      {(close) => (
        <>
          {MODE_OPTIONS.map((option) => {
            const OptionIcon = option.icon
            const selected = mode === option.value
            return (
              <button
                key={option.value}
                type="button"
                role="menuitem"
                aria-current={selected ? 'true' : undefined}
                data-agent-mode-choice={option.value}
                onClick={() => {
                  close()
                  onSelect(option.value)
                }}
                className={cn(
                  'flex min-h-14 w-full min-w-0 flex-col items-start gap-1 rounded-lg px-2.5 py-2 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
                  selected ? 'bg-well-strong text-ink' : 'text-ink enabled:hover:bg-well',
                )}
              >
                <span className="flex min-w-0 items-center gap-2 text-control font-medium">
                  <OptionIcon className="size-3.5 shrink-0" strokeWidth={1.6} aria-hidden="true" />
                  <span>{option.label}</span>
                </span>
                <span className="w-full whitespace-normal break-words text-caption leading-relaxed text-ink-2">{option.hint}</span>
              </button>
            )
          })}
        </>
      )}
    </Popover>
  )
}
