import { AlertTriangle } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { preparationChip, timeLeftLabel } from '../../lib/preparation'
import { usePreparation } from '../../lib/usePreparation'
import { useApp } from '../../store'
import { cn, useToast } from '../ui'

const MAX_NOT_READY_TIMED_RETRIES = 2
const MAX_SAVE_AUTO_RETRIES = 2
const COMPLETION_RETRY_MS = 250

/**
 * While the first-run download goes on in the background, the title bar
 * carries it everywhere: how far, and how long. A click goes back to 准备.
 * When it all lands, setup completes and a toast says 生成 works now.
 */
export function PreparationChip(): React.JSX.Element | null {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const toast = useToast()
  const onboarding = useApp((s) => s.settings?.onboardingState)
  const onboardingCompleting = useApp((s) => s.onboardingCompleting)
  const completeOnboarding = useApp((s) => s.completeOnboarding)
  const engine = useApp((s) => s.engineReadiness)
  const catalog = useApp((s) => s.catalog)
  const downloads = useApp((s) => s.downloads)
  const { progress, recheck } = usePreparation()
  const mountedRef = useRef(true)
  const pathnameRef = useRef(pathname)
  pathnameRef.current = pathname
  const wasActive = useRef(false)
  const pendingCompletion = useRef(false)
  const checkingRef = useRef(false)
  const readinessVersionRef = useRef(0)
  const needsRecheckRef = useRef(false)
  const notReadyRetriesRef = useRef(0)
  const saveRetriesRef = useRef(0)
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastReadinessRef = useRef<{ engine: typeof engine; catalog: typeof catalog; downloads: typeof downloads } | null>(null)
  const [retryTick, setRetryTick] = useState(0)
  const [completionError, setCompletionError] = useState<string | null>(null)

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current)
      retryTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearRetryTimer()
    }
  }, [clearRetryTimer])

  const scheduleRetry = useCallback(() => {
    clearRetryTimer()
    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null
      if (mountedRef.current) setRetryTick((count) => count + 1)
    }, COMPLETION_RETRY_MS)
  }, [clearRetryTimer])

  // Finished while the user was elsewhere: complete setup and say so once.
  const active = Boolean(progress?.active)
  const failed = Boolean(progress?.failed)
  const paused = Boolean(progress?.paused)
  useEffect(() => {
    if (onboarding === 'completed' || onboarding === 'dismissed') {
      wasActive.current = false
      pendingCompletion.current = false
      needsRecheckRef.current = false
      readinessVersionRef.current += 1
      notReadyRetriesRef.current = 0
      saveRetriesRef.current = 0
      lastReadinessRef.current = null
      clearRetryTimer()
      setCompletionError(null)
      return
    }
    if (active) {
      wasActive.current = true
      pendingCompletion.current = false
      needsRecheckRef.current = false
      readinessVersionRef.current += 1
      notReadyRetriesRef.current = 0
      saveRetriesRef.current = 0
      lastReadinessRef.current = null
      clearRetryTimer()
      setCompletionError(null)
      return
    }
    if (failed || paused) {
      wasActive.current = false
      pendingCompletion.current = false
      needsRecheckRef.current = false
      readinessVersionRef.current += 1
      notReadyRetriesRef.current = 0
      saveRetriesRef.current = 0
      lastReadinessRef.current = null
      clearRetryTimer()
      setCompletionError(null)
      return
    }
    if (wasActive.current || onboardingCompleting) {
      pendingCompletion.current = true
    }
    // On 准备 the page itself finishes up; keep pendingCompletion/wasActive intact for mid-finish leave handoff.
    if (pathname.startsWith('/setup')) return
    wasActive.current = false
    const inFlight = useApp.getState().onboardingCompleting
    const canComplete = onboarding === 'active' || (onboarding === 'pending' && inFlight)
    if (!pendingCompletion.current || !canComplete) return

    // Track readiness changes even while a check is in flight so stale responses are discarded and re-evaluated.
    const prevReadiness = lastReadinessRef.current
    const readinessChanged =
      !prevReadiness || prevReadiness.engine !== engine || prevReadiness.catalog !== catalog || prevReadiness.downloads !== downloads
    if (readinessChanged) {
      lastReadinessRef.current = { engine, catalog, downloads }
      readinessVersionRef.current += 1
      notReadyRetriesRef.current = 0
      if (checkingRef.current) {
        needsRecheckRef.current = true
        return
      }
    }
    if (checkingRef.current) return
    if (!inFlight && saveRetriesRef.current > MAX_SAVE_AUTO_RETRIES) return

    const checkVersion = readinessVersionRef.current
    const startSnapshot = useApp.getState()
    const startEngine = startSnapshot.engineReadiness
    const startCatalog = startSnapshot.catalog
    const startDownloads = startSnapshot.downloads
    needsRecheckRef.current = false
    checkingRef.current = true
    clearRetryTimer()
    void (async () => {
      try {
        if (!useApp.getState().onboardingCompleting) {
          const status = await recheck()
          if (!mountedRef.current || pathnameRef.current.startsWith('/setup')) return
          const live = useApp.getState()
          const snapshotChanged = live.engineReadiness !== startEngine || live.catalog !== startCatalog || live.downloads !== startDownloads
          if (readinessVersionRef.current !== checkVersion || snapshotChanged) {
            notReadyRetriesRef.current = 0
            needsRecheckRef.current = true
            return
          }
          const latest = live.settings?.onboardingState
          if (latest !== 'active' && !(latest === 'pending' && live.onboardingCompleting)) {
            pendingCompletion.current = false
            return
          }
          if (!status?.ready) {
            if (notReadyRetriesRef.current < MAX_NOT_READY_TIMED_RETRIES) {
              notReadyRetriesRef.current += 1
              scheduleRetry()
            }
            return
          }
        }
        const completed = await completeOnboarding()
        if (!mountedRef.current) return
        pendingCompletion.current = false
        needsRecheckRef.current = false
        notReadyRetriesRef.current = 0
        saveRetriesRef.current = 0
        setCompletionError(null)
        if (completed && !pathnameRef.current.startsWith('/setup')) {
          toast.push('模型准备好了，可以生成了', 'success')
        }
      } catch (error: unknown) {
        if (!mountedRef.current) return
        saveRetriesRef.current += 1
        if (saveRetriesRef.current <= MAX_SAVE_AUTO_RETRIES) {
          scheduleRetry()
        } else {
          setCompletionError(error instanceof Error ? error.message : String(error))
        }
      } finally {
        checkingRef.current = false
        if (needsRecheckRef.current && mountedRef.current && !pathnameRef.current.startsWith('/setup')) {
          needsRecheckRef.current = false
          setRetryTick((count) => count + 1)
        }
      }
    })()
  }, [
    active,
    failed,
    paused,
    onboarding,
    onboardingCompleting,
    pathname,
    engine,
    catalog,
    downloads,
    retryTick,
    recheck,
    completeOnboarding,
    clearRetryTimer,
    scheduleRetry,
    toast,
  ])

  // The setup screen shows all of it itself.
  if (pathname.startsWith('/setup')) return null
  if (completionError && onboarding === 'active') {
    return (
      <button
        type="button"
        data-preparation-chip
        data-preparation-retry
        onClick={() => {
          saveRetriesRef.current = 0
          notReadyRetriesRef.current = 0
          pendingCompletion.current = true
          setCompletionError(null)
          setRetryTick((count) => count + 1)
        }}
        title={completionError}
        className="no-drag flex h-7 shrink-0 items-center gap-2 rounded-full bg-warn-soft px-3 text-caption font-medium text-warn transition-colors hover:bg-raised"
      >
        <AlertTriangle className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
        <span>保存完成状态失败 · 重试</span>
      </button>
    )
  }
  if (!progress || onboarding !== 'active') return null
  const chip = preparationChip(progress)
  if (!chip) return null
  const percent = Math.round(progress.percent)
  const left = timeLeftLabel(progress.secondsLeft)
  return (
    <button
      type="button"
      data-preparation-chip
      onClick={() => void navigate('/setup')}
      title={chip.title}
      className={cn(
        'no-drag flex h-7 shrink-0 items-center gap-2 rounded-full px-3 text-caption transition-colors hover:bg-raised',
        chip.warn ? 'bg-warn-soft font-medium text-warn' : 'bg-well text-ink',
      )}
    >
      {chip.warn ? <AlertTriangle className="size-3.5" strokeWidth={1.6} aria-hidden="true" /> : null}
      {chip.text ? (
        <span className="tabular">{chip.text}</span>
      ) : (
        <>
          <span className="tabular">准备中 {percent}%</span>
          <span aria-hidden="true" className="h-1 w-14 overflow-hidden rounded-full bg-well-strong">
            <span className="block h-full rounded-full bg-accent" style={{ width: `${percent}%` }} />
          </span>
          {left ? <span className="tabular text-ink-2">{left}</span> : null}
        </>
      )}
    </button>
  )
}
