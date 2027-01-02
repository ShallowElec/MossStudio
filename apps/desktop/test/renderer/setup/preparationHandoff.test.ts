import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Events, Ipc } from '@shared/channels'
import type { DownloadTask } from '@shared/types'
import { engineDownloadFixture, engineReadyFixture, engineVersionFixture } from '../../mocks/backend'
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
})

function LocationProbe(): React.JSX.Element {
  const { pathname } = useLocation()
  return createElement('div', { 'data-current-route': pathname })
}

async function mountSetupWithChip() {
  const { backend, store } = await loadStore('engineInstalling')
  await store().init()
  const { ToastProvider } = await import('@renderer/components/ui')
  const { PreparationChip } = await import('@renderer/components/shell/PreparationChip')
  const { SetupPage } = await import('@renderer/pages/Setup')

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(
      createElement(
        ToastProvider,
        null,
        createElement(
          MemoryRouter,
          { initialEntries: ['/setup'] },
          createElement(LocationProbe),
          createElement(PreparationChip),
          createElement(
            Routes,
            null,
            createElement(Route, { path: '/setup', element: createElement(SetupPage) }),
            createElement(Route, { path: '/studio', element: createElement('div', { 'data-studio-placeholder': '1' }) }),
            createElement(Route, { path: '/home', element: createElement('div', { 'data-home-placeholder': '1' }) }),
          ),
        ),
      ),
    )
  })
  await act(async () => {
    await flush(8)
  })
  return { backend, store, container: container! }
}

function finishDownloads(backend: Awaited<ReturnType<typeof loadStore>>['backend']): void {
  backend.state.engineReadiness = engineReadyFixture()
  backend.state.engineVersions = [engineVersionFixture()]
  backend.emit(Events.mossInferDownload, engineDownloadFixture({ phase: 'done', bytes: 900_000_000, percent: 100 }))
  for (const task of [...backend.state.downloads]) backend.playDownload(task)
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

describe('SetupPage and PreparationChip completion handoff', () => {
  it('stays on /studio and still completes onboarding when downloads finish while leaving /setup', async () => {
    const { backend, container } = await mountSetupWithChip()
    await act(async () => {
      emitProgress(backend)
      await flush(6)
    })

    const leaveButton = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('先去看看'))
    expect(leaveButton).toBeTruthy()

    // Pause settings:update while leaving /setup so downloads finish mid-navigation.
    const heldSave = backend.hold(Ipc.settingsUpdate)
    await act(async () => {
      ;(leaveButton as HTMLButtonElement).click()
      await heldSave.called
    })

    await act(async () => {
      finishDownloads(backend)
      await flush(6)
    })

    await act(async () => {
      await heldSave.release()
      await flush(10)
    })

    expect(container.querySelector('[data-current-route]')?.getAttribute('data-current-route')).toBe('/studio')
    expect(container.querySelector('[data-home-placeholder]')).toBeNull()
    const onboardingUpdates = (backend.callsTo(Ipc.settingsUpdate) as Array<{ onboardingState?: string }>).map(
      (call) => call.onboardingState,
    )
    expect(onboardingUpdates.at(-1)).toBe('completed')
    expect(document.body.textContent).toContain('模型准备好了，可以生成了')
  })

  it('navigates to /home once when finishing while still on /setup', async () => {
    const { backend, container } = await mountSetupWithChip()
    await act(async () => {
      emitProgress(backend)
      await flush(6)
    })

    await act(async () => {
      finishDownloads(backend)
      await flush(10)
    })

    expect(container.querySelector('[data-current-route]')?.getAttribute('data-current-route')).toBe('/home')
    const completedUpdates = (backend.callsTo(Ipc.settingsUpdate) as Array<{ onboardingState?: string }>).filter(
      (call) => call.onboardingState === 'completed',
    )
    expect(completedUpdates).toHaveLength(1)
    expect(document.body.textContent).toContain('模型准备好了，可以生成了')
  })
})
