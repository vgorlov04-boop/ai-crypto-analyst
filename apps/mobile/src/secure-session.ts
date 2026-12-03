import { Capacitor } from '@capacitor/core'
import { SecureStorage } from '@aparajita/capacitor-secure-storage'

const SESSION_TOKEN_KEY = 'ai-crypto-analyst-native-session-v1'
const OAUTH_PENDING_KEY = 'ai-crypto-analyst-native-oauth-pending-v1'

export type PendingNativeOAuth = { state: string; codeVerifier: string }

export async function getNativeSessionToken(): Promise<string | null> {
  if (!Capacitor.isNativePlatform()) return null
  const value = await SecureStorage.getItem(SESSION_TOKEN_KEY)
  return value && /^[A-Za-z0-9_-]{64}$/.test(value) ? value : null
}

export async function setNativeSessionToken(token: string): Promise<void> {
  if (!Capacitor.isNativePlatform() || !/^[A-Za-z0-9_-]{64}$/.test(token)) throw new Error('Не удалось сохранить защищённую сессию.')
  await SecureStorage.setItem(SESSION_TOKEN_KEY, token)
}

export async function clearNativeSessionToken(): Promise<void> {
  if (Capacitor.isNativePlatform()) await SecureStorage.removeItem(SESSION_TOKEN_KEY)
}

export async function savePendingNativeOAuth(pending: PendingNativeOAuth): Promise<void> {
  if (!Capacitor.isNativePlatform()) throw new Error('Нативная авторизация недоступна в браузере.')
  await SecureStorage.set(OAUTH_PENDING_KEY, pending)
}

export async function getPendingNativeOAuth(): Promise<PendingNativeOAuth | null> {
  if (!Capacitor.isNativePlatform()) return null
  const value = await SecureStorage.get(OAUTH_PENDING_KEY)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const pending = value as Record<string, unknown>
  return typeof pending.state === 'string' && typeof pending.codeVerifier === 'string'
    ? { state: pending.state, codeVerifier: pending.codeVerifier }
    : null
}

export async function clearPendingNativeOAuth(): Promise<void> {
  if (Capacitor.isNativePlatform()) await SecureStorage.removeItem(OAUTH_PENDING_KEY)
}
