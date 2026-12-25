import { Clock3, FolderOpen, MessageSquare, Plus, X } from 'lucide-react'
import type { MossBotThread } from '@shared/mossBot'
import type { ProjectSummary } from '@shared/types'
import { Notice } from '../../components/common/Notice'
import { Button, Card, EmptyState, IconButton, LoadingRow, Section } from '../../components/ui'
import { relative } from '../../lib/format'
import { cn } from '../../components/cn'

interface ConversationHistoryListProps {
  className?: string
  threads: readonly MossBotThread[]
  projects: readonly ProjectSummary[]
  selectedThreadId: string | null
  loading: boolean
  error: string | null
  enabled: boolean
  creating: boolean
  onSelect: (thread: MossBotThread) => void
  onCreate: () => void
  onClose: () => void
}

export function ConversationHistoryList({
  className,
  threads,
  projects,
  selectedThreadId,
  loading,
  error,
  enabled,
  creating,
  onSelect,
  onCreate,
  onClose,
}: ConversationHistoryListProps): React.JSX.Element {
  const projectNames = new Map(projects.map((project) => [project.id, project.name]))
  const sortedThreads = [...threads]
    .filter((thread) => thread.role === 'concierge')
    .sort((left, right) => (Date.parse(right.updatedAt) || 0) - (Date.parse(left.updatedAt) || 0))

  return (
    <aside id="home-conversation-history" aria-label="对话历史" className={cn('min-w-0 h-full overflow-y-auto p-4', className)}>
      <Section
        title="历史会话"
        description="选择一条继续，或开始新对话。"
        actions={
          <div className="flex shrink-0 items-center gap-1">
            <Button tone="ghost" size="xs" disabled={!enabled || creating} onClick={onCreate}>
              <Plus className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
              新对话
            </Button>
            <IconButton label="关闭历史会话" className="size-7" onClick={onClose}>
              <X className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
            </IconButton>
          </div>
        }
      >
        {error ? (
          <Notice tone="danger" title="对话列表暂时无法读取">
            {error}
          </Notice>
        ) : loading ? (
          <LoadingRow label="正在读取对话…" />
        ) : sortedThreads.length ? (
          <Card tone="panel" className="max-h-80 overflow-y-auto p-1.5">
            <div className="flex flex-col gap-1" role="list" aria-label="最近对话列表">
              {sortedThreads.map((thread) => {
                const selected = thread.id === selectedThreadId
                const projectName = thread.studioProjectId ? projectNames.get(thread.studioProjectId) : undefined
                return (
                  <div key={thread.id} role="listitem">
                    <button
                      type="button"
                      aria-pressed={selected}
                      aria-label={`打开对话「${thread.title}」`}
                      data-home-conversation={thread.id}
                      onClick={() => onSelect(thread)}
                      className={cn(
                        'group relative flex min-h-14 w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
                        selected ? 'bg-well text-ink' : 'text-ink-2 hover:bg-surface hover:text-ink',
                      )}
                    >
                      {selected ? <span aria-hidden="true" className="absolute inset-y-3 left-1 w-0.5 rounded-full bg-accent" /> : null}
                      <span
                        className={cn(
                          'flex size-8 shrink-0 items-center justify-center rounded-lg',
                          selected ? 'bg-accent-soft text-accent' : 'bg-well text-ink-2',
                        )}
                      >
                        {thread.studioProjectId ? (
                          <FolderOpen className="size-4" strokeWidth={1.6} aria-hidden="true" />
                        ) : (
                          <MessageSquare className="size-4" strokeWidth={1.6} aria-hidden="true" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-control font-medium">{thread.title}</span>
                        <span className="mt-1 flex items-center gap-1.5 truncate text-caption text-ink-2">
                          <span className="truncate">{projectName ?? '全局对话'}</span>
                          <span aria-hidden="true">·</span>
                          <Clock3 className="size-3 shrink-0" strokeWidth={1.6} aria-hidden="true" />
                          <span className="truncate">{relative(thread.updatedAt)}</span>
                        </span>
                      </span>
                    </button>
                  </div>
                )
              })}
            </div>
          </Card>
        ) : (
          <EmptyState
            size="section"
            icon={<MessageSquare className="size-5" strokeWidth={1.6} aria-hidden="true" />}
            title={enabled ? '还没有对话' : '启用 Moss Bot 后显示对话'}
            description={enabled ? '创建一条对话，开始整理创作想法。' : '打开 Moss Bot 后即可在这里查看和继续对话。'}
            action={
              enabled ? (
                <Button tone="secondary" disabled={creating} onClick={onCreate}>
                  <Plus className="size-4" strokeWidth={1.6} aria-hidden="true" />
                  新对话
                </Button>
              ) : undefined
            }
          />
        )}
      </Section>
    </aside>
  )
}
