import { useCallback, useEffect, useRef, useState } from 'react'
import { Events, Ipc } from '@shared/channels'
import { call, onEvent } from '../../lib/api'
import { parseWorkerLoras, type WorkerLoraItem } from './remoteWorkerLoras'

export interface WorkerLoras {
  /** The Worker's registered LoRA; null while unknown (no host, still reading, or the read failed). */
  items: WorkerLoraItem[] | null
  loading: boolean
  error: string | null
  refresh: () => Promise<WorkerLoraItem[] | null>
  reload: () => void
}

/** The LoRA the Worker host picked as 运行位置 has registered. Nothing is read without one. */
export function useWorkerLoras(hostId: string | null): WorkerLoras {
  const [answer, setAnswer] = useState<{ hostId: string; items: WorkerLoraItem[] | null; error: string | null } | null>(null)
  const [loadingHost, setLoadingHost] = useState<string | null>(null)
  const seq = useRef(0)
  const activeHost = useRef(hostId)
  activeHost.current = hostId
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      seq.current += 1
    }
  }, [])

  const fetchHost = useCallback(async (targetHostId: string | null): Promise<WorkerLoraItem[] | null> => {
    if (!mounted.current || activeHost.current !== targetHostId) return null
    const request = ++seq.current
    if (!targetHostId) {
      setAnswer(null)
      setLoadingHost(null)
      return null
    }
    setLoadingHost(targetHostId)
    try {
      const fresh = parseWorkerLoras(await call<unknown>(Ipc.remoteWorkerLoras, { hostId: targetHostId }))
      if (!mounted.current || request !== seq.current || activeHost.current !== targetHostId) return null
      setAnswer({ hostId: targetHostId, items: fresh, error: null })
      return fresh
    } catch (reason: unknown) {
      if (mounted.current && request === seq.current && activeHost.current === targetHostId) {
        setAnswer({ hostId: targetHostId, items: null, error: reason instanceof Error ? reason.message : String(reason) })
      }
      return null
    } finally {
      if (mounted.current && request === seq.current) {
        setLoadingHost((current) => (current === targetHostId ? null : current))
      }
    }
  }, [])

  useEffect(() => {
    void fetchHost(hostId)
    return () => {
      seq.current += 1
    }
  }, [fetchHost, hostId])

  useEffect(() => {
    if (!hostId) return
    const onModels = (payload: unknown): void => {
      const target = (payload as { hostId?: string } | null)?.hostId
      if (!target || target === hostId) void fetchHost(hostId)
    }
    const onHosts = (payload: unknown): void => {
      const target = (payload as { id?: string } | null)?.id
      if (!target || target === hostId) void fetchHost(hostId)
    }
    const stopModels = onEvent(Events.modelsChanged, onModels)
    const stopHosts = onEvent(Events.hostsChanged, onHosts)
    return () => {
      stopModels()
      stopHosts()
    }
  }, [fetchHost, hostId])

  const refresh = useCallback(() => fetchHost(hostId), [fetchHost, hostId])
  const reload = useCallback(() => {
    void fetchHost(hostId)
  }, [fetchHost, hostId])
  const matched = hostId !== null && answer?.hostId === hostId
  const loading = Boolean(hostId && (loadingHost === hostId || !matched))
  return {
    items: matched ? answer.items : null,
    loading,
    error: loading ? null : matched ? answer.error : null,
    refresh,
    reload,
  }
}
