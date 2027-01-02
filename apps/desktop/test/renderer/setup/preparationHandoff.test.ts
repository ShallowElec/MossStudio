import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Events, Ipc } from '@shared/channels'
import type { DownloadTask } from '@shared/types'
import { engineDownloadFixture, engineMissingFixture, engineReadyFixture, engineVersionFixture } from '../../mocks/backend'
import { flush, loadStore } from '../../helpers/renderer'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let container: HTMLElement | null = null

vi.setConfig({ testTimeout: 30_000 })

beforeAll(async () => {
  await import('@renderer/components/ui')
  await import('@renderer/components/shell/PreparationChip')
  await import('@renderer/pages/Setup')
}, 120_000)

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
  container = null
  vi.useRealTimers()
})

interface MountHandle {
  backend: Awaited<ReturnType<typeof loadStore>>['backend']
  useApp: Awaited<ReturnType<typeof loadStore>>['useApp']
  store: Awaited<ReturnType<typeof loadStore>>['store']
  container: HTMLElement
  navigateTo: (to: string) => Promise<void>
  unmountChip: () => Promise<void>
  visited: string[]
}

async function mountSetupWithChip(initialRoute = '/setup'): Promise<MountHandle> {
  const { backend, useApp, store } = await loadStore('engineInstalling')
  await store().init()
  const { ToastProvider } = await import('@renderer/components/ui')
  const { PreparationChip } = await import('@renderer/components/shell/PreparationChip')
  const { SetupPage } = await import('@renderer/pages/Setup')

  const visited: string[] = []
  let navFn: ((to: string) => void) | null = null
  let showChip = true

  function RouterProbe(): React.JSX.Element {
    const { pathname } = useLocation()
    const navigate = useNavigate()
    navFn = (to: string) => void navigate(to)
    if (visited.at(-1) !== pathname) visited.push(pathname)
    return createElement('div', { 'data-current-route': pathname })
  }

  function Harness(): React.JSX.Element {
    return createElement(
      ToastProvider,
      null,
      createElement(
        MemoryRouter,
        { initialEntries: [initialRoute] },
        createElement(RouterProbe),
        showChip ? createElement(PreparationChip) : null,
        createElement(
          Routes,
          null,
          createElement(Route, { path: '/setup', element: createElement(SetupPage) }),
          createElement(Route, { path: '/studio', element: createElement('div', { 'data-studio-placeholder': '1' }) }),
          createElement(Route, { path: '/home', element: createElement('div', { 'data-home-placeholder': '1' }) }),
          createElement(Route, { path: '/models', element: createElement('div', { 'data-models-placeholder': '1' }) }),
        ),
      ),
    )
  }

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(createElement(Harness))
  })
  await act(async () => {
    await flush(8)
  })

  return {
    backend,
    useApp,
    store,
    container: container!,
    visited,
    async navigateTo(to: string) {
      await act(async () => {
        navFn?.(to)
        await flush(6)
      })
    },
    async unmountChip() {
      showChip = false
      await act(async () => {
        root!.render(createElement(Harness))
        await flush(4)
      })
    },
  }
}

function emitProgress(backend: Awaited<ReturnType<typeof loadStore>>['backend']): void {
  backend.emit(
    Events.mossInferDownload,
    engineDownloadFixture({ phase: 'downloading', bytes: 360_000_000, percent: 40, speedBps: 20_000_000 }),
  )
  for (const task of backend.state.downloads) {
    backend.emit(Events.download, {
      ...task,
      state: 'running',
      bytes: Math.floor(task.totalBytes / 4),
      speedBps: 30_000_000,
    } satisfies DownloadTask)
  }
}

function finishDownloads(backend: Awaited<ReturnType<typeof loadStore>>['backend'], markEngineReady = true): void {
  if (markEngineReady) {
    backend.state.engineReadiness = engineReadyFixture()
    backend.state.engineVersions = [engineVersionFixture()]
  }
  backend.emit(Events.mossInferDownload, engineDownloadFixture({ phase: 'done', bytes: 900_000_000, percent: 100 }))
  for (const task of [...backend.state.downloads]) backend.playDownload(task)
}

function settingsUpdates(backend: Awaited<ReturnType<typeof loadStore>>['backend']): Array<{ onboardingState?: string }> {
  return backend.callsTo(Ipc.settingsUpdate) as Array<{ onboardingState?: string }>
}

function findButton(container: HTMLElement, text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes(text))
  expect(found, `expected button containing "${text}"`).toBeTruthy()
  return found as HTMLButtonElement
}

describe('SetupPage and PreparationChip completion handoff', () => {
  it('stays on /studio without transiently visiting /home and persists completed exactly once when downloads finish mid-leave', async () => {
    const { backend, store, container, visited } = await mountSetupWithChip()
    await act(async () => {
      emitProgress(backend)
      await flush(6)
    })

    const leaveButton = findButton(container, '先去看看')
    const heldSave = backend.hold(Ipc.settingsUpdate)
    await act(async () => {
      leaveButton.click()
      await heldSave.called
    })

    await act(async () => {
      finishDownloads(backend)
      await flush(6)
    })

    // Intermediate invariant: while leave() is pending, SetupPage must neither redirect to /home nor write completed.
    expect(container.querySelector('[data-current-route]')?.getAttribute('data-current-route')).toBe('/setup')
    expect(visited).not.toContain('/home')
    expect(settingsUpdates(backend).filter((call) => call.onboardingState === 'completed')).toHaveLength(0)

    await act(async () => {
      await heldSave.release()
      await flush(10)
    })

    expect(container.querySelector('[data-current-route]')?.getAttribute('data-current-route')).toBe('/studio')
    expect(visited).not.toContain('/home')
    expect(store().settings?.onboardingState).toBe('completed')
    expect(backend.state.settings.onboardingState).toBe('completed')
    expect(settingsUpdates(backend).filter((call) => call.onboardingState === 'completed')).toHaveLength(1)
    expect(document.body.textContent).toContain('模型准备好了，可以生成了')
  })

  it('recovers and completes setup when leave() fails after downloads finish', async () => {
    const { backend, store, container } = await mountSetupWithChip()
    await act(async () => {
      emitProgress(backend)
      await flush(6)
    })

    const leaveButton = findButton(container, '先去看看')
    const heldSave = backend.hold(Ipc.settingsUpdate)
    await act(async () => {
      leaveButton.click()
      await heldSave.called
    })

    await act(async () => {
      finishDownloads(backend)
      await flush(6)
    })

    await act(async () => {
      await heldSave.reject({ code: 'E_WRITE', message: 'disk temporarily busy' })
      await flush(12)
    })

    expect(container.querySelector('[data-current-route]')?.getAttribute('data-current-route')).toBe('/home')
    expect(store().settings?.onboardingState).toBe('completed')
    expect(backend.state.settings.onboardingState).toBe('completed')
    expect(settingsUpdates(backend).filter((call) => call.onboardingState === 'completed')).toHaveLength(1)
  })

  it('retains pending completion in PreparationChip when recheck() is transiently unready and completes once ready', async () => {
    const { backend, store, container } = await mountSetupWithChip()
    await act(async () => {
      emitProgress(backend)
      await flush(6)
    })

    await act(async () => {
      findButton(container, '先去看看').click()
      await flush(8)
    })
    expect(container.querySelector('[data-current-route]')?.getAttribute('data-current-route')).toBe('/studio')

    // Downloads finish before engineReadiness reports ready, so onboarding:status returns ready: false first.
    await act(async () => {
      finishDownloads(backend, false)
      await flush(8)
    })
    expect(store().settings?.onboardingState).toBe('active')
    expect(settingsUpdates(backend).filter((call) => call.onboardingState === 'completed')).toHaveLength(0)

    // Engine readiness settles later -> PreparationChip re-evaluates and completes onboarding cleanly.
    await act(async () => {
      backend.state.engineReadiness = engineReadyFixture()
      backend.state.engineVersions = [engineVersionFixture()]
      await store().refreshEngineReadiness()
      await flush(10)
    })
    expect(container.querySelector('[data-current-route]')?.getAttribute('data-current-route')).toBe('/studio')
    expect(store().settings?.onboardingState).toBe('completed')
    expect(backend.state.settings.onboardingState).toBe('completed')
    expect(settingsUpdates(backend).filter((call) => call.onboardingState === 'completed')).toHaveLength(1)
    expect(document.body.textContent).toContain('模型准备好了，可以生成了')
  })

  it('retries a failed completion save in PreparationChip and completes onboarding cleanly', async () => {
    const { backend, store, container } = await mountSetupWithChip()
    await act(async () => {
      emitProgress(backend)
      await flush(6)
    })

    await act(async () => {
      findButton(container, '先去看看').click()
      await flush(8)
    })

    backend.fail(Ipc.settingsUpdate, { code: 'E_WRITE', message: 'transient save failure' }, { times: 1 })
    await act(async () => {
      finishDownloads(backend)
      await flush(8)
    })
    expect(store().settings?.onboardingState).toBe('active')

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350))
      await flush(10)
    })
    expect(container.querySelector('[data-current-route]')?.getAttribute('data-current-route')).toBe('/studio')
    expect(store().settings?.onboardingState).toBe('completed')
    expect(backend.state.settings.onboardingState).toBe('completed')
    expect(document.body.textContent).toContain('模型准备好了，可以生成了')
  })

  it('recovers when SetupPage automatic completion save fails once on /setup', async () => {
    const { backend, store, container } = await mountSetupWithChip()
    await act(async () => {
      emitProgress(backend)
      await flush(6)
    })

    backend.fail(Ipc.settingsUpdate, { code: 'E_WRITE', message: 'settings write locked' }, { times: 1 })
    await act(async () => {
      finishDownloads(backend)
      await flush(10)
    })
    expect(container.querySelector('[data-current-route]')?.getAttribute('data-current-route')).toBe('/setup')
    expect(container.querySelector('[data-setup-finish-error]')).not.toBeNull()

    // Subsequent readiness refresh triggers bounded automatic recovery.
    await act(async () => {
      await store().refreshEngineReadiness()
      await flush(10)
    })
    expect(container.querySelector('[data-current-route]')?.getAttribute('data-current-route')).toBe('/home')
    expect(store().settings?.onboardingState).toBe('completed')
    expect(backend.state.settings.onboardingState).toBe('completed')
  })

  it('offers an explicit retry button on /setup after automatic completion save fails', async () => {
    const { backend, store, container } = await mountSetupWithChip()
    await act(async () => {
      emitProgress(backend)
      await flush(6)
    })

    backend.fail(Ipc.settingsUpdate, { code: 'E_WRITE', message: 'settings write locked' }, { times: 1 })
    await act(async () => {
      finishDownloads(backend)
      await flush(10)
    })
    const retryButton = container.querySelector('[data-setup-finish-error] button') as HTMLButtonElement | null
    expect(retryButton).not.toBeNull()

    await act(async () => {
      retryButton!.click()
      await flush(10)
    })
    expect(container.querySelector('[data-current-route]')?.getAttribute('data-current-route')).toBe('/home')
    expect(store().settings?.onboardingState).toBe('completed')
    expect(backend.state.settings.onboardingState).toBe('completed')
  })

  it('shares a single in-flight completion save when navigating away from /setup mid-save', async () => {
    const { backend, store, container, navigateTo } = await mountSetupWithChip()
    await act(async () => {
      emitProgress(backend)
      await flush(6)
    })

    const heldComplete = backend.hold(Ipc.settingsUpdate)
    await act(async () => {
      finishDownloads(backend)
      await heldComplete.called
    })

    // Leave /setup while the completion save is still in flight.
    await navigateTo('/studio')

    await act(async () => {
      await heldComplete.release()
      await flush(10)
    })

    expect(container.querySelector('[data-current-route]')?.getAttribute('data-current-route')).toBe('/studio')
    expect(store().settings?.onboardingState).toBe('completed')
    expect(backend.state.settings.onboardingState).toBe('completed')
    expect(settingsUpdates(backend).filter((call) => call.onboardingState === 'completed')).toHaveLength(1)
    expect(document.body.textContent).toContain('模型准备好了，可以生成了')
  })

  it('does not overwrite a newer route when SetupPage leave() resolves after unmount', async () => {
    const { backend, container, navigateTo } = await mountSetupWithChip()
    await act(async () => {
      emitProgress(backend)
      await flush(6)
    })

    const heldSave = backend.hold(Ipc.settingsUpdate)
    await act(async () => {
      findButton(container, '先去看看').click()
      await heldSave.called
    })

    await navigateTo('/models')
    expect(container.querySelector('[data-current-route]')?.getAttribute('data-current-route')).toBe('/models')

    await act(async () => {
      await heldSave.release()
      await flush(8)
    })
    expect(container.querySelector('[data-current-route]')?.getAttribute('data-current-route')).toBe('/models')
  })

  it('stops chip-owned completion continuation when PreparationChip unmounts during recheck()', async () => {
    const { backend, store, container, unmountChip } = await mountSetupWithChip()
    await act(async () => {
      emitProgress(backend)
      await flush(6)
    })

    await act(async () => {
      findButton(container, '先去看看').click()
      await flush(8)
    })

    const pendingRechecks: Array<() => void> = []
    backend.handle(Ipc.onboardingStatus, () => {
      return new Promise((resolve) => {
        pendingRechecks.push(() => resolve({ ready: true, steps: [] }))
      })
    })
    await act(async () => {
      finishDownloads(backend)
      await flush(6)
    })
    expect(pendingRechecks.length).toBeGreaterThan(0)

    await unmountChip()

    await act(async () => {
      while (pendingRechecks.length) pendingRechecks.shift()!()
      await flush(8)
    })

    expect(store().settings?.onboardingState).toBe('active')
    expect(settingsUpdates(backend).filter((call) => call.onboardingState === 'completed')).toHaveLength(0)
    expect(document.body.textContent).not.toContain('模型准备好了，可以生成了')
  })

  it('navigates to /home once when finishing while still on /setup', async () => {
    const { backend, store, container } = await mountSetupWithChip()
    await act(async () => {
      emitProgress(backend)
      await flush(6)
    })

    await act(async () => {
      finishDownloads(backend)
      await flush(10)
    })

    expect(container.querySelector('[data-current-route]')?.getAttribute('data-current-route')).toBe('/home')
    expect(store().settings?.onboardingState).toBe('completed')
    expect(backend.state.settings.onboardingState).toBe('completed')
    expect(settingsUpdates(backend).filter((call) => call.onboardingState === 'completed')).toHaveLength(1)
    expect(document.body.textContent).toContain('模型准备好了，可以生成了')
  })

  it('navigates to /home when dismissal fails after overlapping completion save succeeds', async () => {
    const { backend, store, container } = await mountSetupWithChip()
    await act(async () => {
      emitProgress(backend)
      await flush(6)
    })

    const heldComplete = backend.hold(Ipc.settingsUpdate)
    await act(async () => {
      finishDownloads(backend)
      await heldComplete.called
    })

    const heldDismiss = backend.hold(Ipc.settingsUpdate)
    await act(async () => {
      findButton(container, '稍后').click()
      await heldDismiss.called
    })

    await act(async () => {
      await heldComplete.release()
      await flush(6)
    })
    expect(container.querySelector('[data-current-route]')?.getAttribute('data-current-route')).toBe('/setup')

    await act(async () => {
      await heldDismiss.reject({ code: 'E_WRITE', message: 'dismiss save failed' })
      await flush(10)
    })

    expect(container.querySelector('[data-current-route]')?.getAttribute('data-current-route')).toBe('/home')
    expect(store().settings?.onboardingState).toBe('completed')
    expect(backend.state.settings.onboardingState).toBe('completed')
    expect(settingsUpdates(backend).filter((call) => call.onboardingState === 'completed')).toHaveLength(1)
  })

  it('recovers with retry UI when both overlapping completion and dismissal fail', async () => {
    const { backend, store, container } = await mountSetupWithChip()
    await act(async () => {
      emitProgress(backend)
      await flush(6)
    })

    const heldComplete = backend.hold(Ipc.settingsUpdate)
    await act(async () => {
      finishDownloads(backend)
      await heldComplete.called
    })

    const heldDismiss = backend.hold(Ipc.settingsUpdate)
    await act(async () => {
      findButton(container, '稍后').click()
      await heldDismiss.called
    })

    await act(async () => {
      await heldComplete.reject({ code: 'E_WRITE', message: 'complete save failed' })
      await flush(6)
    })

    // Fail the immediate recovery save once so retry UI appears, then verify manual retry finishes setup.
    backend.fail(Ipc.settingsUpdate, { code: 'E_WRITE', message: 'still locked' }, { times: 1 })
    await act(async () => {
      await heldDismiss.reject({ code: 'E_WRITE', message: 'dismiss save failed' })
      await flush(10)
    })

    expect(container.querySelector('[data-current-route]')?.getAttribute('data-current-route')).toBe('/setup')
    const retryButton = container.querySelector('[data-setup-finish-error] button') as HTMLButtonElement | null
    expect(retryButton).not.toBeNull()

    await act(async () => {
      retryButton!.click()
      await flush(10)
    })

    expect(container.querySelector('[data-current-route]')?.getAttribute('data-current-route')).toBe('/home')
    expect(store().settings?.onboardingState).toBe('completed')
    expect(backend.state.settings.onboardingState).toBe('completed')
  })

  it('re-checks when engine becomes ready during an in-flight recheck that returns stale ready:false', async () => {
    const { backend, store, container } = await mountSetupWithChip()
    await act(async () => {
      emitProgress(backend)
      await flush(6)
    })

    await act(async () => {
      findButton(container, '先去看看').click()
      await flush(8)
    })

    let engineBecameReady = false
    const pendingStale: Array<() => void> = []
    backend.handle(Ipc.onboardingStatus, () => {
      if (!engineBecameReady) {
        return new Promise((resolve) => {
          pendingStale.push(() => resolve({ ready: false, steps: [] }))
        })
      }
      return { ready: true, steps: [] }
    })

    await act(async () => {
      finishDownloads(backend, false)
      await flush(6)
    })
    expect(pendingStale.length).toBeGreaterThan(0)

    // Let readiness flip to ready while the in-flight recheck is still unresolved.
    engineBecameReady = true
    await act(async () => {
      backend.state.engineReadiness = engineReadyFixture()
      backend.state.engineVersions = [engineVersionFixture()]
      await store().refreshEngineReadiness()
      await flush(4)
    })

    // Resolve the stale ready:false response now; chip must discard it and perform a fresh recheck.
    await act(async () => {
      while (pendingStale.length) pendingStale.shift()!()
      await flush(12)
    })

    expect(container.querySelector('[data-current-route]')?.getAttribute('data-current-route')).toBe('/studio')
    expect(store().settings?.onboardingState).toBe('completed')
    expect(backend.state.settings.onboardingState).toBe('completed')
    expect(settingsUpdates(backend).filter((call) => call.onboardingState === 'completed')).toHaveLength(1)
  })

  it('discards a stale ready:true recheck when engine becomes unavailable mid-flight', async () => {
    const { backend, store, container } = await mountSetupWithChip()
    await act(async () => {
      emitProgress(backend)
      await flush(6)
    })

    await act(async () => {
      findButton(container, '先去看看').click()
      await flush(8)
    })

    let engineBecameMissing = false
    const staleTrueResolvers: Array<() => void> = []
    backend.handle(Ipc.onboardingStatus, () => {
      if (!engineBecameMissing) {
        return new Promise((resolve) => {
          staleTrueResolvers.push(() => resolve({ ready: true, steps: [] }))
        })
      }
      return { ready: false, steps: [] }
    })

    await act(async () => {
      finishDownloads(backend, true)
      await flush(6)
    })
    expect(staleTrueResolvers.length).toBeGreaterThan(0)

    // Engine becomes missing before the in-flight ready:true response arrives.
    engineBecameMissing = true
    await act(async () => {
      backend.state.engineReadiness = engineMissingFixture()
      backend.state.engineVersions = []
      await store().refreshEngineReadiness()
      await flush(4)
    })

    await act(async () => {
      while (staleTrueResolvers.length) staleTrueResolvers.shift()!()
      await flush(12)
    })

    expect(store().settings?.onboardingState).toBe('active')
    expect(backend.state.settings.onboardingState).toBe('active')
    expect(settingsUpdates(backend).filter((call) => call.onboardingState === 'completed')).toHaveLength(0)
    expect(document.body.textContent).not.toContain('模型准备好了，可以生成了')
  })

  it('deduplicates synchronous store subscriber re-entrancy and records setup ok feedback only once after persistence succeeds', async () => {
    const { backend, useApp, store } = await loadStore('engineInstalling')
    await store().init()

    let reentered: Promise<boolean> | null = null
    const unsubscribe = useApp.subscribe((state, prev) => {
      if (!prev.onboardingCompleting && state.onboardingCompleting && !reentered) {
        reentered = store().completeOnboarding({ recordFeedback: true })
      }
    })

    // First attempt fails -> must NOT record feedback ok.
    backend.fail(Ipc.settingsUpdate, { code: 'E_WRITE', message: 'save failed' }, { times: 1 })
    await expect(store().completeOnboarding({ recordFeedback: true })).rejects.toThrow()
    expect(reentered).not.toBeNull()
    await expect(reentered!).rejects.toThrow()
    const okBefore = (backend.callsTo(Ipc.feedbackRecordUsage) as Array<{ flow?: string; outcome?: string }>).filter(
      (call) => call.flow === 'setup' && call.outcome === 'ok',
    )
    expect(okBefore).toHaveLength(0)

    // Second attempt succeeds with synchronous subscriber re-entry -> exactly 1 completed write and 1 ok telemetry.
    reentered = null
    const firstPromise = store().completeOnboarding({ recordFeedback: true })
    expect(reentered).not.toBeNull()
    const [first, second] = await Promise.all([firstPromise, reentered!])
    unsubscribe()
    expect(first).toBe(true)
    expect(second).toBe(true)
    expect(settingsUpdates(backend).filter((call) => call.onboardingState === 'completed')).toHaveLength(2)
    expect(backend.state.settings.onboardingState).toBe('completed')
    const okAfter = (backend.callsTo(Ipc.feedbackRecordUsage) as Array<{ flow?: string; outcome?: string }>).filter(
      (call) => call.flow === 'setup' && call.outcome === 'ok',
    )
    expect(okAfter).toHaveLength(1)
  })
})
