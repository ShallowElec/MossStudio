export const MOSS_IMAGE_MODELS = [
  { id: 'moss-image-base-1.0', name: 'MOSS Image Base 1.0' },
  { id: 'moss-image-sft-1.0', name: 'MOSS Image SFT 1.0' },
] as const

export const MOSS_IMAGE_MODEL_IDS = ['moss-image-base-1.0', 'moss-image-sft-1.0'] as const

export type MossImageModelId = (typeof MOSS_IMAGE_MODELS)[number]['id']

export const MOSS_IMAGE_MAX_PROMPT_LENGTH = 4000
export const MOSS_IMAGE_MAX_PIXELS = 2_097_152

export function isMossImageModelId(value: string): value is MossImageModelId {
  return MOSS_IMAGE_MODEL_IDS.some((modelId) => modelId === value)
}

export function mossImageDimensionsFit(width: number, height: number): boolean {
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width >= 256 &&
    height >= 256 &&
    width <= 2048 &&
    height <= 2048 &&
    width % 16 === 0 &&
    height % 16 === 0 &&
    width * height <= MOSS_IMAGE_MAX_PIXELS
  )
}
