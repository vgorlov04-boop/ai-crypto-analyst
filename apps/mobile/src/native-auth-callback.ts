import { Browser } from '@capacitor/browser'
import { Capacitor } from '@capacitor/core'
import { secureApiUrl } from './api'
import { clearNativeSessionToken, clearPendingNativeOAuth, getPendingNativeOAuth, setNativeSessionToken } from './secure-session'

export type NativeAuthResult = { handled: boolean; error?: string }

export async function completeNativeOAuthCallback(callbackValue: string): Promise<NativeAuthResult> {
  if (!Capacitor.isNativePlatform()) return { handled: false }
  let callback: URL
  try { callback = new URL(callbackValue) } catch { return { handled: false } }
  if (callback.protocol !== 'com.aicryptoanalyst.mobile:' || callback.hostname !== 'auth' || callback.pathname !== '/callback') return { handled: false }

  try {
    const state = callback.searchParams.get('state') ?? ''
    const code = callback.searchParams.get('code') ?? ''
    const pending = await getPendingNativeOAuth()
    if (!pending || pending.state !== state || !code) throw new Error('Ответ авторизации не совпал с текущим запросом.')
    const response = await fetch(secureApiUrl('/api/mobile-auth/exchange'), {
      method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ state, code, codeVerifier: pending.codeVerifier }),
    })
    if (!response.headers.get('content-type')?.toLowerCase().includes('json')) throw new Error('Сервер авторизации вернул неожиданный ответ.')
    const result = await response.json() as { ok?: boolean; token?: unknown; error?: unknown }
    if (!response.ok || result.ok !== true || typeof result.token !== 'string') {
      throw new Error(typeof result.error === 'string' ? result.error : 'Не удалось завершить вход.')
    }
    await setNativeSessionToken(result.token)
    await clearPendingNativeOAuth()
    try { await Browser.close() } catch { /* The system browser may already have closed. */ }
    return { handled: true }
  } catch (cause) {
    await clearPendingNativeOAuth()
    await clearNativeSessionToken()
    return { handled: true, error: cause instanceof Error ? cause.message : 'Не удалось завершить вход.' }
  }
}
