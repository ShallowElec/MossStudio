import { AudioLines, Captions, Eye, Image, Mic, Radio, Video } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Ipc } from '@shared/channels'
import { Field, Input } from '../../components/form'
import { Notice } from '../../components/common/Notice'
import { Button, Card, Section } from '../../components/ui'
import { call } from '../../lib/api'

const MODEL_DOCS = 'https://platform.moss.cn/docs/models'
const PRICING_DOCS = 'https://platform.moss.cn/pricing'

const modelFamilies = [
  {
    name: '图像生成',
    description: '文本生成图像',
    models: 'moss-image-base-1.0 · moss-image-sft-1.0',
    route: 'POST /v1/images/generations',
    Icon: Image,
  },
  {
    name: '视频生成',
    description: '文生视频，也可使用首尾帧',
    models: 'moss-mova-1.1',
    route: 'POST /v1/videos/generations',
    Icon: Video,
  },
  {
    name: '配音与多人语音',
    description: '单人文本转语音或多说话人合成',
    models: 'moss-tts-2.0-flash-preview · moss-tts-2.0-pro-preview · moss-ttsd-1.0',
    route: 'POST /v1/audio/speech · /v1/audio/speech/speakers',
    Icon: AudioLines,
  },
  {
    name: '音色设计',
    description: '用文字描述音色并生成试听音频',
    models: 'moss-voice-design-2.0',
    route: 'POST /v1/audio/voice/generations',
    Icon: Mic,
  },
  {
    name: '语音转写',
    description: '音频转写与说话人识别',
    models: 'moss-transcribe-diarize-pro',
    route: 'POST /v1/audio/transcriptions',
    Icon: Captions,
  },
  {
    name: '多模态理解',
    description: '文本、图片或视频输入，返回文本',
    models: 'nex-n2.6 · moss-vl-1.0',
    route: 'POST /v1/chat/completions · /v1/responses',
    Icon: Eye,
  },
  {
    name: '实时音视频',
    description: '实时语音交互或连续视频理解',
    models: 'moss-live-1.1 · moss-vl-realtime-1.0',
    route: 'WebSocket /v1/realtime · WebRTC /v1/realtime/rtc/grants',
    Icon: Radio,
  },
]

interface MossApiStatus {
  hasKey: boolean
}

export function ExternalApisTab(): React.JSX.Element {
  const [hasKey, setHasKey] = useState<boolean | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    let active = true
    void call<MossApiStatus>(Ipc.modelApiMossStatus)
      .then((status) => {
        if (active) setHasKey(status.hasKey)
      })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : String(cause))
      })
      .finally(() => {
        if (active) setLoaded(true)
      })
    return () => {
      active = false
    }
  }, [])

  async function saveKey(value: string | null): Promise<void> {
    setBusy(true)
    setError('')
    try {
      const status = await call<MossApiStatus>(Ipc.modelApiMossKeySave, { apiKey: value })
      setHasKey(status.hasKey)
      setApiKey('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function open(url: string): Promise<void> {
    setError('')
    try {
      await call(Ipc.openExternal, { url })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <Section title="MOSS 平台" description="官方 API 入口：api.moss.cn/v1">
        <Card className="grid gap-4 p-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
          <div className="grid gap-3">
            <Field label="MOSS API Key" hint="密钥只保存在本机系统安全存储中，不会回传到界面。">
              <Input
                type="password"
                autoComplete="off"
                value={apiKey}
                placeholder={hasKey ? '已保存；输入新密钥可替换' : '粘贴平台 API Key'}
                onChange={(event) => setApiKey(event.target.value)}
              />
            </Field>
            <p className="text-caption text-ink-2">
              {loaded ? (hasKey === null ? '连接状态无法读取' : hasKey ? '密钥已保存' : '尚未配置密钥') : '正在读取连接状态…'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button tone="primary" disabled={busy || !apiKey.trim()} onClick={() => void saveKey(apiKey)}>
              保存密钥
            </Button>
            {hasKey ? (
              <Button tone="ghost" disabled={busy} onClick={() => void saveKey(null)}>
                移除密钥
              </Button>
            ) : null}
          </div>
        </Card>
      </Section>

      <Notice tone="info">
        保存密钥不会发起 API 请求或产生费用。MOSS Image 已可在 Studio
        的画面设置中生成；其他模型能力仍在分步接入。实际使用会按平台规则计费，模型可用性和价格可能变化，请以 MOSS 平台为准。
      </Notice>

      <Section
        title="模型与能力"
        description="不同任务使用各自的 API 路由，不按通用聊天接口处理。"
        actions={
          <div className="flex gap-2">
            <Button tone="ghost" onClick={() => void open(MODEL_DOCS)}>
              官方模型文档
            </Button>
            <Button tone="ghost" onClick={() => void open(PRICING_DOCS)}>
              官方计费
            </Button>
          </div>
        }
      >
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {modelFamilies.map(({ name, description, models, route, Icon }) => (
            <Card key={name} className="flex min-w-0 flex-col gap-3 p-4">
              <div className="flex items-center gap-2 text-ink">
                <Icon className="size-4 shrink-0 text-accent" strokeWidth={1.7} />
                <h3 className="text-control font-semibold">{name}</h3>
              </div>
              <p className="text-caption text-ink-2">{description}</p>
              <p className="break-words text-caption text-ink">{models}</p>
              <code className="break-all text-caption text-ink-2">{route}</code>
            </Card>
          ))}
        </div>
      </Section>
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </div>
  )
}
