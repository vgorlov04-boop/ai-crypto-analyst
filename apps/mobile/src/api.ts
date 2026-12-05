import { Capacitor } from '@capacitor/core'
import { requestNativeArbitrageApi } from './native-arbitrage-api'
import { getNativeSessionToken } from './secure-session'

const PRODUCTION_API = 'https://ai-crypto-analyst-xi.vercel.app'
const DEFAULT_TIMEOUT_MS = 15_000

export function isNativeApiClient(): boolean {
  return Capacitor.isNativePlatform()
}

interface JsonRequestOptions {
  signal?: AbortSignal
  timeoutMs?: number
  method?: 'GET' | 'POST' | 'DELETE'
  body?: unknown
  credentials?: RequestCredentials
}

export function apiUrl(path: string): string {
  const base = import.meta.env?.VITE_API_BASE_URL?.trim()
  const isNative = Capacitor.isNativePlatform()
  const fallback = isNative ? PRODUCTION_API : window.location.origin

  if (!base) return isNative ? new URL(path, fallback).toString() : path

  let configured: URL
  try {
    configured = new URL(base, fallback)
  } catch {
    throw new Error('VITE_API_BASE_URL должен быть корректным URL API.')
  }

  if (
    !['https:', 'http:'].includes(configured.protocol)
    || configured.username
    || configured.password
    || configured.search
    || configured.hash
  ) {
    throw new Error('VITE_API_BASE_URL должен содержать только адрес API без параметров.')
  }
  if (isNative && configured.protocol !== 'https:') {
    throw new Error('Мобильное приложение требует HTTPS API.')
  }
  if (!isNative && window.location.protocol === 'https:' && configured.protocol !== 'https:') {
    throw new Error('Веб-приложение требует HTTPS API.')
  }

  // Accept either an origin or an API base ending in /api. Request paths
  // already contain /api, so strip that suffix before joining to avoid /api/api.
  const basePath = configured.pathname.replace(/\/+$/, '').replace(/\/api$/i, '')
  const requestPath = path.startsWith('/') ? path : `/${path}`
  return new URL(`${basePath}${requestPath}`, configured.origin).toString()
}

export function secureApiUrl(path: string): string {
  const url = new URL(apiUrl(path), window.location.origin)
  if (Capacitor.isNativePlatform() && url.protocol !== 'https:') {
    throw new Error('Защищённая авторизация требует HTTPS API.')
  }
  return url.toString()
}

export async function getJson<T>(path: string, options: JsonRequestOptions = {}): Promise<T> {
  const controller = new AbortController()
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  let timedOut = false
  const abortFromCaller = () => controller.abort(options.signal?.reason)
  if (options.signal?.aborted) abortFromCaller()
  else options.signal?.addEventListener('abort', abortFromCaller, { once: true })
  const timeoutId = window.setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  try {
    // Public native market/cost GETs use the shared exchange adapters because
    // those routes are not present in the current production deployment.
    // Authenticated cost POSTs stay server-side so exchange secrets never ship
    // in the APK; CapacitorHttp patches fetch on-device.
    if (Capacitor.isNativePlatform() && /^\/api\/arbitrage\/(markets|quotes|costs)(?:\?|$)/.test(path) && (options.method ?? 'GET') === 'GET') {
      return await requestNativeArbitrageApi(path, controller.signal) as T
    }

    const method = options.method ?? 'GET'
    const headers = new Headers({ Accept: 'application/json' })
    if (options.body !== undefined) headers.set('Content-Type', 'application/json')
    if (Capacitor.isNativePlatform() && (path.startsWith('/api/arbitrage/credentials') || path.startsWith('/api/arbitrage/account-fees') || path.startsWith('/api/arbitrage/user-settings') || (path === '/api/arbitrage/costs' && (options.method ?? 'GET') !== 'GET') || path === '/api/mobile-auth/session')) {
      const token = await getNativeSessionToken()
      if (token) headers.set('Authorization', `Bearer ${token}`)
    }
    const sensitiveNativeRoute = path.startsWith('/api/mobile-auth')
      || path.startsWith('/api/arbitrage/credentials')
      || path.startsWith('/api/arbitrage/account-fees')
      || path.startsWith('/api/arbitrage/user-settings')
      || (path.startsWith('/api/arbitrage/costs') && (options.method ?? 'GET') !== 'GET')
    const requestUrl = Capacitor.isNativePlatform() && sensitiveNativeRoute ? secureApiUrl(path) : apiUrl(path)
    const response = await fetch(requestUrl, {
      method,
      credentials: options.credentials,
      cache: 'no-store',
      signal: controller.signal,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    })
    const body = await response.text()
    const contentType = response.headers.get('content-type') ?? ''
    if (!contentType.toLowerCase().includes('json')) {
      const preview = body.replace(/\s+/g, ' ').slice(0, 180)
      throw new Error(`API вернул не JSON (HTTP ${response.status}, ${contentType || 'тип не указан'}): ${preview || 'пустой ответ'}`)
    }
    let payload: T & { ok?: boolean; error?: string }
    try {
      payload = JSON.parse(body) as T & { ok?: boolean; error?: string }
    } catch {
      throw new Error(`API вернул некорректный JSON (HTTP ${response.status})`)
    }
    if (!response.ok || payload?.ok === false) {
      throw new Error(payload?.error ?? `Ошибка запроса (${response.status})`)
    }
    return payload
  } catch (error) {
    if (timedOut) throw new Error(`Превышено время ожидания запроса (${Math.ceil(timeoutMs / 1000)} с).`)
    throw error
  } finally {
    window.clearTimeout(timeoutId)
    options.signal?.removeEventListener('abort', abortFromCaller)
  }
}
