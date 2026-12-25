import { BookOpen, Bot, Clock3, Eye, Image, Music2, Plus, Sparkles, X, type LucideIcon } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Ipc } from '@shared/channels'
import type { ProjectSummary } from '@shared/types'
import { Notice } from '../../components/common/Notice'
import { Button, Card, EmptyState, LoadingRow, PageHeader, Pill, Section, Tag } from '../../components/ui'
import { call } from '../../lib/api'
import { dimensions, relative } from '../../lib/format'
import { useApp } from '../../store'

const LESSONS = [
  {
    id: 'composition',
    title: '先找到画面的视觉重心',
    category: '构图',
    summary: '用主次、留白和视线方向，让观众先看到你最想表达的部分。',
    body: '先选定一个最重要的主体，再安排陪衬元素。把主体放在视觉重心附近，给它留出呼吸空间；其余元素负责引导视线，而不是和主体争抢注意力。',
  },
  {
    id: 'color',
    title: '让颜色帮助观众读懂层次',
    category: '色彩',
    summary: '主色建立氛围，辅助色区分层次，强调色提示重点。',
    body: '先用少量主色定下整体情绪，再用明度和冷暖拉开前后关系。强调色只留给最重要的细节，重复出现时也要有明确理由。',
  },
  {
    id: 'layout',
    title: '用留白整理版面节奏',
    category: '平面设计',
    summary: '间距不只是空出来的地方，也能说明内容之间的关系。',
    body: '把相关内容放得更近，把不同层级拉开距离。统一的边距和间距会带来秩序，局部变化则可以制造节奏。先让信息清楚，再考虑装饰。',
  },
] as const

interface CapabilityEntry {
  title: string
  model: string
  description: string
  status: string
  tone: 'ok' | 'neutral' | 'warn'
  icon: LucideIcon
  route?: string
}

const CAPABILITIES: CapabilityEntry[] = [
  {
    title: '图像创作',
    model: 'MOSS Image',
    description: '沿用现有画布，组织提示、区域和生成结果。',
    status: '现有工作区',
    tone: 'ok',
    icon: Image,
    route: '/studio',
  },
  {
    title: '语音与声音',
    model: 'MOSS-TTS',
    description: '语音生成入口正在梳理本地与在线可用路径。',
    status: '能力调研中',
    tone: 'neutral',
    icon: Music2,
  },
  {
    title: '实时看图',
    model: 'MOSS-VL-Realtime',
    description: '连续视觉理解仍需验证模型、隐私和运行方式。',
    status: '方案验证中',
    tone: 'neutral',
    icon: Eye,
  },
  {
    title: '官方服务与账号',
    model: 'MOSS 平台',
    description: '授权、额度和计费接口尚待官方资料确认。',
    status: '接口待核实',
    tone: 'warn',
    icon: Sparkles,
  },
] as const

/** Project home prototype: real project records, with capability availability kept explicit. */
export function HomePage(): React.JSX.Element {
  const location = useLocation()
  const navigate = useNavigate()
  const settings = useApp((state) => state.settings)
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [openLesson, setOpenLesson] = useState<(typeof LESSONS)[number]['id'] | null>(null)

  const loadProjects = useCallback(async () => {
    setLoading(true)
    setLoadError(false)
    try {
      setProjects(await call<ProjectSummary[]>(Ipc.projectsList))
    } catch {
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (location.pathname !== '/home') return
    void loadProjects()
  }, [loadProjects, location.pathname])

  const recentProjects = useMemo(
    () => [...projects].sort((left, right) => (Date.parse(right.updatedAt) || 0) - (Date.parse(left.updatedAt) || 0)).slice(0, 6),
    [projects],
  )
  const lesson = LESSONS.find((item) => item.id === openLesson)
  const botEnabled = settings?.mossBotEnabled === true

  const startNewProject = (): void => {
    void navigate('/studio?new=1')
  }
  const openProject = (id: string): void => {
    void navigate(`/studio?project=${encodeURIComponent(id)}`)
  }

  return (
    <div className="relative h-full min-h-0 overflow-y-auto bg-board">
      <div className="mx-auto flex max-w-[1480px] flex-col gap-7 px-6 py-7 xl:px-10">
        <PageHeader
          title="每一次创作，都从一个好念头开始"
          description="项目、创作能力和灵感资料，都从这里进入。"
          actions={
            <Button tone="primary" size="lg" onClick={startNewProject}>
              <Plus className="size-4" strokeWidth={1.6} aria-hidden="true" />
              新建项目
            </Button>
          }
        />

        <div className="grid gap-4 xl:grid-cols-[1.45fr_1fr]">
          <Card tone="surface" className="flex min-h-[220px] flex-col justify-between gap-6 p-6 sm:p-8">
            <div className="flex flex-col gap-3">
              <Tag>创作者工作台原型</Tag>
              <div>
                <h2 className="text-section font-semibold text-ink">让灵感有一个可以继续生长的地方</h2>
                <p className="mt-2 max-w-2xl text-ui text-ink-2">从图像创作开始，把不同类型的任务和作品逐步放回同一个项目里。</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button tone="secondary" onClick={() => void navigate('/studio')}>
                继续图像创作
              </Button>
              <Button tone="ghost" onClick={() => setOpenLesson('composition')}>
                <BookOpen className="size-4" strokeWidth={1.6} aria-hidden="true" />
                看一条创作参考
              </Button>
            </div>
          </Card>

          <Card tone="panel" className="flex min-h-[220px] flex-col justify-between gap-5 p-6">
            <div className="flex items-start gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-well text-ink">
                <Bot className="size-5" strokeWidth={1.6} aria-hidden="true" />
              </span>
              <div>
                <h2 className="text-section font-semibold text-ink">让 Agent 陪你推进创作</h2>
                <p className="mt-1 text-ui text-ink-2">讨论构图、整理想法，再把决定落实到项目里。</p>
              </div>
            </div>
            <Button tone="secondary" onClick={() => void navigate(botEnabled ? '/moss-bot' : '/settings/features')}>
              {botEnabled ? '打开 Moss Bot' : '前往开启 Moss Bot'}
            </Button>
          </Card>
        </div>

        <Section
          title="最近项目"
          description="继续上次的创作，或从一个空白项目开始。"
          actions={
            projects.length > 6 ? (
              <Button tone="ghost" size="sm" onClick={() => void navigate('/studio')}>
                在创作页切换
              </Button>
            ) : null
          }
        >
          {loading ? (
            <LoadingRow label="正在读取项目…" />
          ) : loadError ? (
            <Notice
              tone="danger"
              title="项目列表暂时无法读取"
              action={
                <Button tone="secondary" size="sm" onClick={() => void loadProjects()}>
                  重试
                </Button>
              }
            >
              请稍后重试；现有项目不会受到影响。
            </Notice>
          ) : recentProjects.length ? (
            <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
              {recentProjects.map((project) => (
                <button
                  key={project.id}
                  type="button"
                  aria-label={`打开「${project.name}」`}
                  data-home-project={project.id}
                  onClick={() => openProject(project.id)}
                  className="group flex min-h-32 flex-col justify-between gap-4 rounded-xl bg-panel p-4 text-left transition-colors hover:bg-raised focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <div className="flex items-start justify-between gap-3">
                    <span className="flex size-9 items-center justify-center rounded-lg bg-well text-ink-2">
                      <Image className="size-4" strokeWidth={1.6} aria-hidden="true" />
                    </span>
                    <span className="text-caption text-ink-2 transition-colors group-hover:text-ink">打开项目</span>
                  </div>
                  <div className="min-w-0">
                    <h3 className="truncate text-control font-medium text-ink">{project.name}</h3>
                    <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-ink-2">
                      <span>{dimensions(project.width, project.height)}</span>
                      <span className="inline-flex items-center gap-1">
                        <Clock3 className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
                        {relative(project.updatedAt)}
                      </span>
                    </p>
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <EmptyState
              size="section"
              icon={<Image className="size-5" strokeWidth={1.6} aria-hidden="true" />}
              title="还没有项目"
              description="新建一个项目，开始整理你的创作。"
              action={
                <Button tone="secondary" onClick={startNewProject}>
                  <Plus className="size-4" strokeWidth={1.6} aria-hidden="true" />
                  新建项目
                </Button>
              }
            />
          )}
        </Section>

        <Section title="MOSS 能力入口" description="先使用已经接入的图像工作区，其余能力会在验证后开放。">
          <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-4">
            {CAPABILITIES.map((capability) => {
              const Icon = capability.icon
              const route = capability.route
              const content = (
                <>
                  <div className="flex items-start justify-between gap-3">
                    <span className="flex size-9 items-center justify-center rounded-lg bg-well text-ink">
                      <Icon className="size-4" strokeWidth={1.6} aria-hidden="true" />
                    </span>
                    <Pill tone={capability.tone}>{capability.status}</Pill>
                  </div>
                  <div>
                    <p className="text-caption text-ink-2">{capability.model}</p>
                    <h3 className="mt-1 text-control font-semibold text-ink">{capability.title}</h3>
                    <p className="mt-1 text-caption leading-relaxed text-ink-2">{capability.description}</p>
                  </div>
                </>
              )
              return route ? (
                <button
                  key={capability.title}
                  type="button"
                  onClick={() => void navigate(route)}
                  className="flex min-h-40 flex-col justify-between gap-5 rounded-xl bg-panel p-4 text-left transition-colors hover:bg-raised focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                >
                  {content}
                </button>
              ) : (
                <Card key={capability.title} className="flex min-h-40 flex-col justify-between gap-5 p-4">
                  {content}
                </Card>
              )
            })}
          </div>
        </Section>

        <Section
          title="灵感参考"
          description="随手打开一张小课，看看构图、色彩和版式的思路。"
          actions={<span className="text-caption text-ink-2">参考内容可在小窗中查看</span>}
        >
          <div className="grid gap-3 md:grid-cols-3">
            {LESSONS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setOpenLesson(item.id)}
                className="flex min-h-28 flex-col items-start justify-between gap-3 rounded-xl bg-panel p-4 text-left transition-colors hover:bg-raised focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              >
                <Pill>{item.category}</Pill>
                <span>
                  <span className="block text-control font-medium text-ink">{item.title}</span>
                  <span className="mt-1 block text-caption leading-relaxed text-ink-2">{item.summary}</span>
                </span>
              </button>
            ))}
          </div>
        </Section>
      </div>

      <Button
        tone="secondary"
        size="lg"
        className="fixed bottom-6 right-24 z-30 rounded-full shadow-lg"
        aria-label={botEnabled ? '打开全局 Moss Bot' : '前往开启 Moss Bot'}
        onClick={() => void navigate(botEnabled ? '/moss-bot' : '/settings/features')}
      >
        <Bot className="size-4" strokeWidth={1.6} aria-hidden="true" />
        {botEnabled ? 'Moss Bot' : 'Agent'}
      </Button>

      {lesson ? (
        <aside
          role="dialog"
          aria-modal="false"
          aria-label="创作参考小窗"
          className="fixed right-24 top-20 z-40 w-[min(360px,calc(100vw-8rem))]"
        >
          <Card tone="raised" className="flex flex-col gap-4 p-5 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <Pill>{lesson.category}</Pill>
                <h2 className="mt-2 text-section font-semibold text-ink">{lesson.title}</h2>
              </div>
              <Button tone="ghost" size="xs" aria-label="关闭参考小窗" onClick={() => setOpenLesson(null)}>
                <X className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
                收起
              </Button>
            </div>
            <p className="text-ui leading-relaxed text-ink-2">{lesson.body}</p>
          </Card>
        </aside>
      ) : null}
    </div>
  )
}
