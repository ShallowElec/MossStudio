import { describe, expect, it, vi } from 'vitest'
import { MOSS_IMAGE_MAX_PIXELS, mossImageDimensionsFit } from '@shared/mossApi'
import { requestMossImage } from '@main/services/mossImageApi'

const request = {
  model: 'moss-image-sft-1.0' as const,
  prompt: 'a lighthouse at sunset',
  negativePrompt: '',
  width: 1024,
  height: 1024,
  numInferenceSteps: 28,
  guidanceScale: 4.5,
  seed: 42,
  promptEnhance: false,
}

describe('MOSS Image API', () => {
  it('uses the official synchronous URL response and downloads without forwarding the API key', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ url: 'https://cdn.moss.cn/signed.png' }], usage: { images: 1 } })))
      .mockResolvedValueOnce(new Response(Uint8Array.of(1, 2, 3), { headers: { 'content-type': 'image/png' } }))

    const result = await requestMossImage(request, 'secret-key', new AbortController().signal, fetcher)

    expect(result.bytes).toEqual(Uint8Array.of(1, 2, 3))
    expect(result.usage).toEqual({ images: 1 })
    expect(fetcher).toHaveBeenCalledTimes(2)
    const [endpoint, init] = fetcher.mock.calls[0]!
    expect(endpoint).toBe('https://api.moss.cn/v1/images/generations')
    expect(init).toMatchObject({
      method: 'POST',
      redirect: 'error',
      headers: { authorization: 'Bearer secret-key', 'content-type': 'application/json' },
    })
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: request.model,
      prompt: request.prompt,
      negative_prompt: '',
      prompt_enhance: false,
      size: '1024x1024',
      n: 1,
      response_format: 'url',
      output_watermark: true,
    })
    expect(fetcher.mock.calls[1]?.[1]).toMatchObject({ method: 'GET', redirect: 'error' })
    expect(fetcher.mock.calls[1]?.[1]?.headers).toBeUndefined()
  })

  it('rejects insecure image URLs from the API response', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ url: 'http://127.0.0.1/private.png' }] })))
    await expect(requestMossImage(request, 'secret-key', new AbortController().signal, fetcher)).rejects.toThrow('不安全的图片地址')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('surfaces authentication and download-size errors', async () => {
    const unauthorized = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'invalid key' } }), { status: 401 }))
    await expect(requestMossImage(request, 'bad-key', new AbortController().signal, unauthorized)).rejects.toThrow('MOSS API Key 无效')

    const oversized = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ url: 'https://cdn.moss.cn/large.png' }] })))
      .mockResolvedValueOnce(new Response('', { headers: { 'content-length': String(80 * 1024 * 1024 + 1) } }))
    await expect(requestMossImage(request, 'secret-key', new AbortController().signal, oversized)).rejects.toThrow('超过 80 MB')
  })

  it('accepts only dimensions supported by MOSS Image', () => {
    expect(MOSS_IMAGE_MAX_PIXELS).toBe(2_097_152)
    expect(mossImageDimensionsFit(2048, 1024)).toBe(true)
    expect(mossImageDimensionsFit(2048, 2048)).toBe(false)
    expect(mossImageDimensionsFit(1000, 1024)).toBe(false)
  })
})
