import { BookOpen, Clock3, FolderOpen, Image, ImagePlus, PanelLeftOpen, Plus, Send, Sparkles, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { languageProvider } from '@shared/ai'
import { Events, Ipc } from '@shared/channels'
import type {
  MossBotAgentMode,
  MossBotAttachment,
  MossBotConversationScope,
  MossBotConversationSnapshot,
  MossBotEventEnvelope,
  MossBotThread,
} from '@shared/mossBot'
import type { ProjectSummary } from '@shared/types'
import { Notice } from '../../components/common/Notice'
import { Button, Card, EmptyState, IconButton, LoadingRow, Pill, Section, Textarea, useToast } from '../../components/ui'
import { Select } from '../../components/form'
import { call, onEvent } from '../../lib/api'
import { cloverUrl } from '../../lib/clover'
import { dimensions, relative } from '../../lib/format'
import { useProviders } from '../../lib/useProviders'
import { useApp } from '../../store'
import { ConversationHistoryList } from './ConversationHistoryList'
import { MossBotModePicker } from '../mossBot/MossBotModePicker'

const MOSI_PLATFORM_URL = 'https://platform.moss.cn/'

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

const HOME_PROMPTS = [
  { label: '构思电影海报', prompt: '帮我构思一张电影感海报，先说明主体、构图和色彩方向。' },
  { label: '分析构图与用色', prompt: '请从视觉重心、构图层次和色彩关系分析这张参考图。' },
  { label: '编写短视频分镜', prompt: '把我的创意整理成一段 15 秒短视频分镜，包含镜头和节奏。' },
  { label: '撰写配音文案', prompt: '为我的创意写一段自然、有画面感的中文配音文案。' },
] as const

/** Project home: a direct creation conversation above a compact list of real projects. */
export function HomePage(): React.JSX.Element {
  const location = useLocation()
  const navigate = useNavigate()
  const toast = useToast()
  const settings = useApp((state) => state.settings)
  const { providers, loaded: providersLoaded } = useProviders()
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [openLesson, setOpenLesson] = useState<(typeof LESSONS)[number]['id'] | null>(null)
  const [draft, setDraft] = useState('')
  const [attachments, setAttachments] = useState<MossBotAttachment[]>([])
  const [importingImages, setImportingImages] = useState(false)
  const [sending, setSending] = useState(false)
  const [conversations, setConversations] = useState<MossBotConversationSnapshot | null>(null)
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null)
  const [conversationsLoading, setConversationsLoading] = useState(false)
  const [conversationsError, setConversationsError] = useState<string | null>(null)
  const [creatingConversation, setCreatingConversation] = useState(false)
  const [changingAgentMode, setChangingAgentMode] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)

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
    () => [...projects].sort((left, right) => (Date.parse(right.updatedAt) || 0) - (Date.parse(left.updatedAt) || 0)).slice(0, 5),
    [projects],
  )
  const lesson = LESSONS.find((item) => item.id === openLesson)
  const botEnabled = settings?.mossBotEnabled === true
  const selectedThread = conversations?.threads.find((thread) => thread.id === selectedThreadId)
  const selectedScope =
    selectedThread?.scope ??
    (selectedThread?.studioProjectId
      ? { type: 'project' as const, projectId: selectedThread.studioProjectId }
      : { type: 'global' as const })
  const inheritedProviderId = settings?.mossBotProviderId ?? settings?.languageProviderId
  const provider = languageProvider(
    providers,
    selectedScope.type === 'project' ? (selectedThread?.providerId ?? inheritedProviderId) : inheritedProviderId,
  )
  const needsProvider = providersLoaded && !provider

  useEffect(() => {
    if (location.pathname !== '/home') return
    if (!botEnabled) {
      setConversations(null)
      setSelectedThreadId(null)
      setConversationsError(null)
      setConversationsLoading(false)
      return
    }

    let active = true
    setConversationsLoading(true)
    setConversationsError(null)
    void call<MossBotConversationSnapshot>(Ipc.mossBotThreadsList)
      .then((snapshot) => {
        if (!active) return
        setConversations(snapshot)
        setSelectedThreadId((current) => {
          if (current && snapshot.threads.some((thread) => thread.id === current && thread.role === 'concierge')) return current
          if (snapshot.threads.some((thread) => thread.id === snapshot.activeThreadId && thread.role === 'concierge')) {
            return snapshot.activeThreadId
          }
          return (
            snapshot.threads.find((thread) => thread.id === 'th_main' && thread.role === 'concierge')?.id ??
            snapshot.threads.find((thread) => thread.role === 'concierge')?.id ??
            null
          )
        })
      })
      .catch((error: unknown) => {
        if (!active) return
        const message = error instanceof Error ? error.message : String(error)
        setConversationsError(message)
      })
      .finally(() => {
        if (active) setConversationsLoading(false)
      })

    return () => {
      active = false
    }
  }, [botEnabled, location.pathname])

  useEffect(() => {
    if (!botEnabled) return
    return onEvent<MossBotEventEnvelope>(Events.mossBotEvent, ({ payload }) => {
      if (payload.kind === 'agent-mode-updated') {
        setConversations((current) => (current ? { ...current, agentMode: payload.agentMode } : current))
      } else if (payload.kind === 'thread-updated' && payload.thread.role === 'concierge') {
        setConversations((current) => {
          if (!current) return current
          const exists = current.threads.some((thread) => thread.id === payload.thread.id)
          const threads = exists
            ? current.threads.map((thread) => (thread.id === payload.thread.id ? payload.thread : thread))
            : [...current.threads, payload.thread]
          return { ...current, threads }
        })
      }
    })
  }, [botEnabled])

  const navigateToConversation = (threadId: string): void => {
    const thread = conversations?.threads.find((item) => item.id === threadId)
    const params = new URLSearchParams({ threadId })
    if (thread?.studioProjectId) params.set('project', thread.studioProjectId)
    void navigate(`/moss-bot?${params.toString()}`)
  }

  const createConversation = async (scope: MossBotConversationScope = { type: 'global' }): Promise<void> => {
    if (!botEnabled || creatingConversation) return
    setCreatingConversation(true)
    try {
      const thread = await call<MossBotThread>(Ipc.mossBotThreadCreate, { scope })
      setSelectedThreadId(thread.id)
      setConversations((current) => ({
        activeThreadId: thread.id,
        agentMode: current?.agentMode ?? 'standard',
        threads: [...(current?.threads ?? []).filter((item) => item.id !== thread.id), thread],
      }))
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setCreatingConversation(false)
    }
  }

  const changeConversationScope = (value: string): void => {
    if (value === 'global') {
      if (selectedScope.type !== 'global') void createConversation({ type: 'global' })
      return
    }
    const projectId = value.startsWith('project:') ? value.slice('project:'.length) : ''
    if (!projectId || (selectedScope.type === 'project' && selectedScope.projectId === projectId)) return
    if (projects.some((project) => project.id === projectId)) void createConversation({ type: 'project', projectId })
  }

  const changeConversationProvider = async (value: string): Promise<void> => {
    if (!selectedThreadId || selectedScope.type !== 'project') return
    const updated = await call<MossBotThread>(Ipc.mossBotThreadProviderSet, {
      threadId: selectedThreadId,
      providerId: value === 'inherit' ? null : value,
    })
    setConversations((current) =>
      current ? { ...current, threads: current.threads.map((thread) => (thread.id === updated.id ? updated : thread)) } : current,
    )
  }

  const selectAgentMode = async (mode: MossBotAgentMode): Promise<void> => {
    if (!botEnabled || changingAgentMode || mode === conversations?.agentMode) return
    setChangingAgentMode(true)
    try {
      await call(Ipc.mossBotAgentModeSet, { mode })
      setConversations((current) => (current ? { ...current, agentMode: mode } : current))
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setChangingAgentMode(false)
    }
  }

  const openConversation = async (thread: MossBotThread): Promise<void> => {
    const previousThreadId = selectedThreadId
    setSelectedThreadId(thread.id)
    try {
      const activeThread = await call<MossBotThread>(Ipc.mossBotThreadActivate, { threadId: thread.id })
      setConversations((current) => (current ? { ...current, activeThreadId: activeThread.id } : current))
      if (activeThread.studioProjectId) navigateToConversation(activeThread.id)
      else void navigate('/home')
    } catch (error) {
      setSelectedThreadId(previousThreadId)
      toast.push(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  const startNewProject = (): void => {
    void navigate('/studio?new=1')
  }
  const openProject = (id: string): void => {
    void navigate(`/studio?project=${encodeURIComponent(id)}`)
  }
  const pickReferenceImages = async (): Promise<void> => {
    if (importingImages || attachments.length >= 4) return
    setImportingImages(true)
    try {
      const paths = await call<string[]>(Ipc.pickImages, { title: '选择参考图' })
      for (const path of paths.slice(0, 4 - attachments.length)) {
        try {
          const imported = await call<MossBotAttachment>(Ipc.mossBotImportImage, { path })
          setAttachments((current) => (current.some((item) => item.path === imported.path) ? current : [...current, imported]))
        } catch (error) {
          toast.push(error instanceof Error ? error.message : String(error), 'error')
        }
      }
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setImportingImages(false)
    }
  }
  const sendPrompt = async (): Promise<void> => {
    const message = draft.trim()
    if ((!message && !attachments.length) || !botEnabled || !provider || !selectedThreadId || sending) return
    setSending(true)
    try {
      await call(Ipc.mossBotSend, {
        threadId: selectedThreadId,
        message,
        ...(attachments.length ? { attachments: attachments.map((attachment) => attachment.path) } : {}),
      })
      setDraft('')
      setAttachments([])
      navigateToConversation(selectedThreadId)
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setSending(false)
    }
  }
  const openMosiPlatform = async (): Promise<void> => {
    try {
      await call(Ipc.openExternal, { url: MOSI_PLATFORM_URL })
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  return (
    <div className="relative h-full min-h-0 bg-board">
      <div className="h-full min-h-0 overflow-y-auto">
        <div data-home-content className="mx-auto flex w-full max-w-[1480px] flex-col items-stretch gap-8 px-6 py-8 md:py-12">
          <section className="flex min-w-0 flex-col items-center gap-5 py-3 text-center sm:py-6" aria-label="创作对话">
            <div className="w-full">
              <h1 className="text-[30px] font-semibold tracking-tight text-ink">和 MOSS 一起创造</h1>
              <p className="mx-auto mt-2 max-w-3xl text-ui leading-relaxed text-ink-2">
                从生成声音和图像，到视频理解与实时对话，用 MOSS API 实现你的创意。
              </p>
            </div>

            <nav aria-label="创作入口" className="flex max-w-full items-center gap-1 overflow-x-auto rounded-full bg-panel p-1">
              <Button tone="primary" size="sm" aria-current="page" data-home-entry="agent" onClick={() => void navigate('/home')}>
                Agent
              </Button>
              <Button tone="ghost" size="sm" data-home-entry="canvas" onClick={() => void navigate('/studio')}>
                画布
              </Button>
              <Button tone="ghost" size="sm" data-home-entry="manga" onClick={() => void navigate('/manga')}>
                漫画
              </Button>
              <Button tone="ghost" size="sm" data-home-entry="library" onClick={() => void navigate('/library')}>
                作品
              </Button>
            </nav>

            <div className="relative w-full text-left">
              {needsProvider ? (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -inset-1 rounded-[26px] ring-1 ring-danger/35 motion-safe:animate-[pulse_5s_ease-in-out_infinite] motion-reduce:animate-none"
                />
              ) : null}
              <Card tone="surface" className="relative z-10 flex flex-col gap-3 rounded-2xl p-3 sm:p-4">
                {attachments.length ? (
                  <div className="flex flex-wrap gap-2">
                    {attachments.map((attachment) => (
                      <div key={attachment.path} className="flex items-center gap-2 rounded-xl bg-well p-1.5 pr-2">
                        <img src={cloverUrl(attachment.path)} alt={attachment.name} className="size-12 rounded-lg object-cover" />
                        <span className="max-w-32 truncate text-caption text-ink">{attachment.name}</span>
                        <IconButton
                          label={`移除 ${attachment.name}`}
                          className="size-7"
                          onClick={() => setAttachments((current) => current.filter((item) => item.path !== attachment.path))}
                        >
                          <X className="size-3.5" strokeWidth={1.6} />
                        </IconButton>
                      </div>
                    ))}
                  </div>
                ) : null}
                <Textarea
                  aria-label="给 Moss Bot 的消息"
                  maxLength={40000}
                  rows={3}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault()
                      void sendPrompt()
                    }
                  }}
                  placeholder="例如：帮我构思一张海边灯塔的电影海报……"
                  className="min-h-24 border-0 bg-transparent px-2 py-2 shadow-none focus-visible:ring-0"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <IconButton
                      label="添加参考图"
                      className="size-9"
                      disabled={importingImages || attachments.length >= 4}
                      onClick={() => void pickReferenceImages()}
                    >
                      <ImagePlus className="size-4" strokeWidth={1.6} />
                    </IconButton>
                    <MossBotModePicker
                      mode={conversations?.agentMode ?? 'standard'}
                      disabled={
                        !botEnabled ||
                        conversationsLoading ||
                        changingAgentMode ||
                        Boolean(conversations?.threads.some((thread) => thread.status === 'running'))
                      }
                      onSelect={(mode) => void selectAgentMode(mode)}
                    />
                    <Select
                      aria-label="对话范围"
                      className="w-auto min-w-32 max-w-56"
                      value={selectedScope.type === 'project' ? `project:${selectedScope.projectId}` : 'global'}
                      disabled={!botEnabled || conversationsLoading || creatingConversation}
                      onValueChange={changeConversationScope}
                    >
                      <option value="global">全局范围</option>
                      {projects.map((project) => (
                        <option key={project.id} value={`project:${project.id}`}>
                          项目：{project.name}
                        </option>
                      ))}
                    </Select>
                    {provider ? (
                      <span className="max-w-64 truncate text-caption text-ink-2">
                        {provider.name} · {provider.model}
                      </span>
                    ) : (
                      <span className="text-caption text-ink-2">{providersLoaded ? '尚未连接模型服务' : '正在读取模型服务…'}</span>
                    )}
                    {provider ? (
                      <Button tone="ghost" size="xs" onClick={() => void navigate('/settings/llm')}>
                        切换模型
                      </Button>
                    ) : null}
                    {selectedScope.type === 'project' ? (
                      <Select
                        aria-label="当前对话模型"
                        className="w-auto min-w-28 max-w-52"
                        value={selectedThread?.providerId ?? 'inherit'}
                        disabled={!botEnabled || !providersLoaded || changingAgentMode || Boolean(selectedThread?.status === 'running')}
                        onValueChange={(value) =>
                          void changeConversationProvider(value).catch((error: unknown) =>
                            toast.push(error instanceof Error ? error.message : String(error), 'error'),
                          )
                        }
                      >
                        <option value="inherit">继承全局模型</option>
                        {providers.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name} · {item.model}
                          </option>
                        ))}
                      </Select>
                    ) : null}
                  </div>
                  <Button
                    tone="primary"
                    disabled={
                      sending ||
                      importingImages ||
                      changingAgentMode ||
                      !botEnabled ||
                      !provider ||
                      !selectedThreadId ||
                      (!draft.trim() && !attachments.length)
                    }
                    onClick={() => void sendPrompt()}
                  >
                    <Send className="size-4" strokeWidth={1.6} aria-hidden="true" />
                    {conversations?.agentMode === 'chat' ? '发送消息' : '开始共创'}
                  </Button>
                </div>
              </Card>
            </div>

            <div className="flex w-full flex-wrap justify-center gap-2" aria-label="灵感提示">
              {HOME_PROMPTS.map((item) => (
                <Button
                  key={item.label}
                  tone="ghost"
                  size="xs"
                  data-home-prompt-suggestion={item.label}
                  onClick={() => setDraft(item.prompt)}
                >
                  <Sparkles className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
                  {item.label}
                </Button>
              ))}
            </div>

            {needsProvider ? (
              <div className="flex w-full flex-wrap items-center justify-between gap-3 px-1" role="status" aria-live="polite">
                <p className="text-ui text-danger motion-safe:animate-[pulse_7s_ease-in-out_infinite] motion-reduce:animate-none">
                  请选择配置自己的 API（全局可用），或在浏览器中登录 MOSI 账号。
                </p>
                <div className="flex shrink-0 items-center gap-2">
                  <Button tone="secondary" size="sm" onClick={() => void navigate('/settings/llm')}>
                    配置全局 API
                  </Button>
                  <Button tone="ghost" size="sm" onClick={() => void openMosiPlatform()}>
                    前往 MOSI 平台
                  </Button>
                </div>
              </div>
            ) : null}
            {settings && !botEnabled ? (
              <div className="flex w-full flex-wrap items-center justify-between gap-3 px-1" role="status">
                <p className="text-caption text-ink-2">启用 Moss Bot 后即可从这里开始对话。</p>
                <Button tone="ghost" size="sm" onClick={() => void navigate('/settings/features')}>
                  启用 Moss Bot
                </Button>
              </div>
            ) : null}
          </section>

          <Section
            title="最近项目"
            description="继续上次的创作，或新建一个项目。"
            actions={
              <>
                <Button tone="ghost" size="sm" onClick={() => setOpenLesson('composition')}>
                  <BookOpen className="size-4" strokeWidth={1.6} aria-hidden="true" />
                  创作参考
                </Button>
                {projects.length > 5 ? (
                  <Button tone="ghost" size="sm" onClick={() => void navigate('/studio')}>
                    查看全部
                  </Button>
                ) : null}
                <Button tone="secondary" size="sm" onClick={startNewProject}>
                  <Plus className="size-4" strokeWidth={1.6} aria-hidden="true" />
                  新建项目
                </Button>
              </>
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
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
                {recentProjects.map((project) => (
                  <button
                    key={project.id}
                    type="button"
                    aria-label={`打开「${project.name}」`}
                    data-home-project={project.id}
                    onClick={() => openProject(project.id)}
                    className="group flex min-h-16 w-full items-center gap-3 rounded-xl bg-panel px-4 py-3 text-left transition-colors hover:bg-raised focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-well text-ink-2">
                      <FolderOpen className="size-4" strokeWidth={1.6} aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <h3 className="truncate text-control font-medium text-ink">{project.name}</h3>
                      <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-ink-2">
                        <span>{dimensions(project.width, project.height)}</span>
                        <span className="inline-flex items-center gap-1">
                          <Clock3 className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
                          {relative(project.updatedAt)}
                        </span>
                      </p>
                    </span>
                    <span className="text-caption text-ink-2 transition-colors group-hover:text-ink">打开</span>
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
        </div>
      </div>

      {historyOpen ? (
        <div className="absolute inset-y-4 left-4 z-40 w-[22rem] max-w-[calc(100%-2rem)] overflow-hidden rounded-2xl bg-surface shadow-float">
          <ConversationHistoryList
            threads={conversations?.threads ?? []}
            projects={projects}
            selectedThreadId={selectedThreadId}
            loading={conversationsLoading}
            error={conversationsError}
            enabled={botEnabled}
            creating={creatingConversation || conversationsLoading}
            onSelect={(thread) => void openConversation(thread)}
            onCreate={() => void createConversation()}
            onClose={() => setHistoryOpen(false)}
          />
        </div>
      ) : null}
      {!historyOpen ? (
        <Button
          tone="secondary"
          size="sm"
          aria-expanded={false}
          aria-controls="home-conversation-history"
          onClick={() => setHistoryOpen(true)}
          className="absolute left-4 top-4 z-50 shadow-float"
        >
          <PanelLeftOpen className="size-4" strokeWidth={1.6} aria-hidden="true" />
          历史会话
        </Button>
      ) : null}

      {lesson ? (
        <aside
          role="dialog"
          aria-modal="false"
          aria-label="创作参考小窗"
          className="fixed right-6 top-20 z-40 w-[min(360px,calc(100vw-3rem))]"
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
