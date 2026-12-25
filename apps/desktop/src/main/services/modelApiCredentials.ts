import { hasAiKey, getAiKey, saveAiKeys } from './aiCredentials'
import { codedError } from '../lib/codedError'

export const MOSS_API_CREDENTIAL_ID = 'external-api:moss-platform'

export function getMossApiCredentialStatus(): { hasKey: boolean } {
  return { hasKey: hasAiKey(MOSS_API_CREDENTIAL_ID) }
}

export function saveMossApiCredential(apiKey: string | null): { hasKey: boolean } {
  saveAiKeys({ [MOSS_API_CREDENTIAL_ID]: apiKey })
  return getMossApiCredentialStatus()
}

export function getMossApiCredential(): string {
  const apiKey = getAiKey(MOSS_API_CREDENTIAL_ID)
  if (!apiKey) throw codedError('E_API_KEY', '请先在模型页的「外部 API」中配置 MOSS API Key')
  return apiKey
}
