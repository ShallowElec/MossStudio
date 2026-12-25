import { isIP } from 'node:net'
import { MOSS_IMAGE_MODELS, type MossImageModelId } from '@shared/mossApi'
import { codedError } from '../lib/codedError'
import { importImageBytes, MAX_IMPORT_BYTES } from './studioAssets'
import { getMossApiCredential } from './modelApiCredentials'
import { startExternalImageJob } from './supervisor'

const GENERATION_URL = 'https://api.moss.cn/v1/images/generations'
const GENERATION_TIMEOUT_MS = 15 * 60_000
const DOWNLOAD_TIMEOUT_MS = 2 * 60_000

export interface MossImageGenerationInput {
  projectId: string
  canvasId: string
  canvasLineage: string[]
  canvasTitle: string
  model: MossImageModelId
  prompt: string
  negativePrompt: string
  width: number
  height: number
  numInferenceSteps: number
  guidanceScale: number
  seed: number
  promptEnhance: boolean
}

interface MossImageResponse {
  data?: Array<{ url?: unknown }>
  usage?: unknown
  error?: string | { message?: unknown }
}

function messageFromBody(body: MossImageResponse | null): string | undefined {
  if (typeof body?.error === 'string') return body.error
  if (body?.error && typeof body.error === 'object' && typeof body.error.message === 'string') return body.error.message
  return undefined
}

function validateImageUrl(value: unknown): string {
  if (typeof value !== 'string') throw codedError('E_API_RESPONSE', 'MOSS API 没有返回图片地址')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw codedError('E_API_RESPONSE', 'MOSS API 返回的图片地址无效')
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '')
  const address = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    (url.port && url.port !== '443') ||
    isIP(address) ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw codedError('E_API_RESPONSE', 'MOSS API 返回了不安全的图片地址')
  }
  return url.href
}

async function readImageResponse(response: Response, signal: AbortSignal): Promise<Uint8Array> {
  if (!response.ok) throw codedError('E_API_DOWNLOAD', `下载 MOSS 生成图片失败（HTTP ${response.status}）`)
  const announcedSize = Number(response.headers.get('content-length'))
  if (Number.isFinite(announcedSize) && announcedSize > MAX_IMPORT_BYTES) {
    throw codedError('E_IMAGE_TOO_LARGE', '生成图片超过 80 MB，无法导入项目')
  }
  if (!response.body) throw codedError('E_API_DOWNLOAD', 'MOSS 图片下载没有返回内容')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_IMPORT_BYTES) {
        await reader.cancel()
        throw codedError('E_IMAGE_TOO_LARGE', '生成图片超过 80 MB，无法导入项目')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return new Uint8Array(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))))
}

export async function requestMossImage(
  input: Pick<
    MossImageGenerationInput,
    'model' | 'prompt' | 'negativePrompt' | 'width' | 'height' | 'numInferenceSteps' | 'guidanceScale' | 'seed' | 'promptEnhance'
  >,
  apiKey: string,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<{ bytes: Uint8Array; usage?: unknown }> {
  const generationSignal = AbortSignal.any([signal, AbortSignal.timeout(GENERATION_TIMEOUT_MS)])
  let response: Response
  try {
    response = await fetcher(GENERATION_URL, {
      method: 'POST',
      redirect: 'error',
      signal: generationSignal,
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: input.model,
        prompt: input.prompt,
        negative_prompt: input.negativePrompt,
        prompt_enhance: input.promptEnhance,
        size: `${input.width}x${input.height}`,
        n: 1,
        response_format: 'url',
        seed: input.seed,
        num_inference_steps: input.numInferenceSteps,
        guidance_scale: input.guidanceScale,
        output_watermark: true,
      }),
    })
  } catch (error) {
    if (signal.aborted) throw error
    if (generationSignal.aborted) throw codedError('E_API_TIMEOUT', 'MOSS Image 请求超时，请到「活动」查看任务状态')
    throw codedError('E_API_NETWORK', '无法连接 MOSS Image API，请检查网络后重试')
  }

  let body: MossImageResponse | null = null
  try {
    body = (await response.json()) as MossImageResponse
  } catch {
    if (signal.aborted) throw signal.reason
    if (generationSignal.aborted) throw codedError('E_API_TIMEOUT', 'MOSS Image 请求超时，请到「活动」查看任务状态')
    if (!response.ok) throw codedError('E_API_HTTP', `MOSS Image API 返回错误（HTTP ${response.status}）`)
    throw codedError('E_API_RESPONSE', 'MOSS Image API 返回的数据无法读取')
  }
  if (!body || typeof body !== 'object') throw codedError('E_API_RESPONSE', 'MOSS Image API 返回的数据无法读取')
  if (!response.ok) {
    const message = messageFromBody(body)
    const error =
      response.status === 401 || response.status === 403
        ? 'MOSS API Key 无效或无权限，请检查模型页的外部 API 配置'
        : response.status === 429
          ? 'MOSS Image API 请求过于频繁，请稍后再试'
          : (message ?? `MOSS Image API 返回错误（HTTP ${response.status}）`)
    throw codedError(`E_API_HTTP_${response.status}`, error)
  }

  const url = validateImageUrl(body.data?.[0]?.url)
  const downloadSignal = AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)])
  let imageResponse: Response
  try {
    imageResponse = await fetcher(url, { method: 'GET', redirect: 'error', signal: downloadSignal })
  } catch (error) {
    if (signal.aborted) throw error
    if (downloadSignal.aborted) throw codedError('E_API_DOWNLOAD_TIMEOUT', '下载生成图片超时，请稍后重试')
    throw codedError('E_API_DOWNLOAD', '无法下载 MOSS 生成的图片')
  }
  try {
    return {
      bytes: await readImageResponse(imageResponse, downloadSignal),
      ...(body.usage === undefined ? {} : { usage: body.usage }),
    }
  } catch (error) {
    if (signal.aborted) throw error
    if (downloadSignal.aborted) throw codedError('E_API_DOWNLOAD_TIMEOUT', '下载生成图片超时，请稍后重试')
    throw error
  }
}

export async function startMossImageGeneration(input: MossImageGenerationInput) {
  getMossApiCredential()
  const modelName = MOSS_IMAGE_MODELS.find((model) => model.id === input.model)?.name
  if (!modelName) throw codedError('E_INPUT', '所选 MOSS Image 模型无效')
  return startExternalImageJob({
    projectId: input.projectId,
    canvasId: input.canvasId,
    canvasLineage: input.canvasLineage,
    canvasTitle: input.canvasTitle,
    modelId: input.model,
    modelName,
    prompt: input.prompt,
    negativePrompt: input.negativePrompt,
    width: input.width,
    height: input.height,
    steps: input.numInferenceSteps,
    cfg: input.guidanceScale,
    seed: input.seed,
    promptEnhance: input.promptEnhance,
    execute: async (signal) => {
      const result = await requestMossImage(input, getMossApiCredential(), signal)
      const image = await importImageBytes(input.projectId, result.bytes, signal)
      return {
        ...image,
        modelSnapshot: {
          provider: 'moss-platform',
          modelId: input.model,
          promptEnhance: input.promptEnhance,
          ...(result.usage === undefined ? {} : { usage: result.usage }),
        },
      }
    },
  })
}
