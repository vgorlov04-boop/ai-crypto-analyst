import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Browser } from '@capacitor/browser'
import { App } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { ArrowLeftRight, ExternalLink, KeyRound, LogIn, LogOut, Power, RefreshCw, ShieldCheck, Trash2, UserRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Input } from '@/components/ui/input'
import { apiUrl, getJson, secureApiUrl } from './api'
import {
  clearNativeSessionToken,
  clearPendingNativeOAuth,
  getNativeSessionToken,
  savePendingNativeOAuth,
} from './secure-session'
import type { NativeAuthResult } from './native-auth-callback'

type AuthProvider = { id: string; name: string }
type SessionPayload = { user?: { name?: string | null; email?: string | null }; credentials?: CredentialMetadata[] }
type CredentialMetadata = { exchange: string; updatedAt: string; lastValidatedAt: string | null }
type AccountStatus = 'checking' | 'ready' | 'not_configured' | 'unavailable' | 'error'
type ExchangeId = 'binance' | 'bybit' | 'okx' | 'kucoin' | 'gateio' | 'bitget' | 'mexc' | 'htx' | 'bingx' | 'cryptocom'

const EXCHANGES: { id: ExchangeId; name: string; passphrase: boolean }[] = [
  { id: 'binance', name: 'Binance', passphrase: false }, { id: 'bybit', name: 'Bybit', passphrase: false },
  { id: 'okx', name: 'OKX', passphrase: true },
]

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = ''
  bytes.forEach((byte) => { binary += String.fromCharCode(byte) })
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function randomToken(): string {
  return encodeBase64Url(crypto.getRandomValues(new Uint8Array(32)))
}

async function readResponse<T>(response: Response): Promise<T> {
  if (!response.headers.get('content-type')?.toLowerCase().includes('json')) throw new Error('Сервер вернул неожиданный ответ.')
  const payload: unknown = await response.json()
  if (!response.ok || !payload || typeof payload !== 'object' || (payload as { ok?: boolean }).ok !== true) {
    const message = payload && typeof payload === 'object' && typeof (payload as { error?: unknown }).error === 'string'
      ? (payload as { error: string }).error
      : 'Запрос не выполнен.'
    throw new Error(message)
  }
  return payload as T
}

async function startNativeOAuth(provider: AuthProvider): Promise<void> {
  const state = randomToken()
  const codeVerifier = randomToken() + randomToken()
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier))
  const codeChallenge = encodeBase64Url(new Uint8Array(digest))
  await savePendingNativeOAuth({ state, codeVerifier })
  try {
    await readResponse(await fetch(secureApiUrl('/api/mobile-auth/start'), {
      method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ state, codeChallenge }),
    }))
    const loginUrl = new URL('/login', apiUrl('/'))
    loginUrl.searchParams.set('callbackUrl', `/api/mobile-auth/complete?state=${encodeURIComponent(state)}`)
    loginUrl.searchParams.set('provider', provider.id)
    await Browser.open({ url: loginUrl.toString() })
  } catch (error) {
    await clearPendingNativeOAuth()
    throw error
  }
}

export function AccountSection({ onBackToArbitrage }: { onBackToArbitrage: () => void }) {
  const isNative = Capacitor.isNativePlatform()
  const isAndroidNative = Capacitor.getPlatform() === 'android'
  const accountRequest = useCallback(<T,>(path: string, options: Parameters<typeof getJson<T>>[1] = {}) =>
    getJson<T>(path, { ...options, credentials: isNative ? 'omit' : 'include' }), [isNative])
  const [status, setStatus] = useState<AccountStatus>('checking')
  const [providers, setProviders] = useState<AuthProvider[]>([])
  const [session, setSession] = useState<SessionPayload | null>(null)
  const [credentials, setCredentials] = useState<CredentialMetadata[]>([])
  const [lastChecked, setLastChecked] = useState<number | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [exchange, setExchange] = useState<ExchangeId>('binance')
  const [apiKey, setApiKey] = useState('')
  const [apiSecret, setApiSecret] = useState('')
  const [apiPassphrase, setApiPassphrase] = useState('')
  const [readOnlyConfirmed, setReadOnlyConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [exitError, setExitError] = useState<string | null>(null)

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const controller = signal ? null : new AbortController()
    const requestSignal = signal ?? controller!.signal
    setStatus('checking')
    setError(null)
    try {
      const providerResponse = await accountRequest<Record<string, { id?: string; name?: string }>>('/api/auth/providers', { signal: requestSignal })
      const availableProviders = Object.entries(providerResponse ?? {}).map(([id, item]) => ({ id, name: item?.name ?? id }))
      setProviders(availableProviders)

      let currentSession: SessionPayload = {}
      if (isNative) {
        const token = await getNativeSessionToken()
        if (token) currentSession = await accountRequest<SessionPayload>('/api/mobile-auth/session', { signal: requestSignal })
      } else {
        currentSession = await accountRequest<SessionPayload>('/api/auth/session', { signal: requestSignal })
        if (currentSession?.user) {
          const payload = await accountRequest<{ credentials?: CredentialMetadata[] }>('/api/arbitrage/credentials', { signal: requestSignal })
          currentSession.credentials = Array.isArray(payload.credentials) ? payload.credentials : []
        }
      }
      if (requestSignal.aborted) return
      setSession(currentSession)
      const nextCredentials = Array.isArray(currentSession.credentials) ? currentSession.credentials : []
      setCredentials(nextCredentials)
      setStatus(availableProviders.length ? 'ready' : 'not_configured')
    } catch (cause) {
      if (requestSignal.aborted) return
      setSession(null)
      setCredentials([])
      const causeMessage = cause instanceof Error ? cause.message : ''
      if (causeMessage.includes('404') || causeMessage.toLowerCase().includes('не json')) {
        setStatus('unavailable')
      } else if (causeMessage.includes('401') || causeMessage.includes('Требуется вход')) {
        if (isNative) await clearNativeSessionToken()
        setStatus('ready')
      } else {
        setStatus('error')
        setError('Не удалось проверить состояние аккаунта. Проверьте соединение и повторите запрос.')
      }
    } finally {
      if (!requestSignal.aborted) setLastChecked(Date.now())
    }
  }, [accountRequest, isNative])

  useEffect(() => {
    const controller = new AbortController()
    const timer = window.setTimeout(() => { void refresh(controller.signal) }, 0)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [refresh])

  useEffect(() => {
    if (!isNative) return
    const onResult = (event: Event) => {
      const result = (event as CustomEvent<NativeAuthResult>).detail
      if (result.error) setError(result.error)
      else if (result.handled) {
        setError(null)
        setMessage('Вход выполнен. Сессия хранится в защищённом системном хранилище.')
        void refresh()
      }
      setBusy(false)
    }
    window.addEventListener('aica-native-auth-result', onResult)
    return () => window.removeEventListener('aica-native-auth-result', onResult)
  }, [isNative, refresh])

  const signedIn = Boolean(session?.user)
  const selectedExchange = EXCHANGES.find((item) => item.id === exchange)!

  const saveCredential = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(null); setMessage(null)
    if (!readOnlyConfirmed) { setError('Подтвердите, что на бирже выключены Trade и Withdraw.'); return }
    setBusy(true)
    try {
      const payload = await accountRequest<{ credential: CredentialMetadata }>('/api/arbitrage/credentials', {
        method: 'POST', body: { exchange, apiKey, apiSecret, ...(apiPassphrase ? { apiPassphrase } : {}), readOnlyConfirmed: true },
      })
      setCredentials((current) => [...current.filter((item) => item.exchange !== exchange), payload.credential])
      setMessage(`Подключение ${selectedExchange.name} зашифровано и сохранено на сервере.`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось сохранить подключение.')
    } finally {
      setApiKey(''); setApiSecret(''); setApiPassphrase(''); setReadOnlyConfirmed(false); setBusy(false)
    }
  }

  const removeCredential = async (id: ExchangeId) => {
    setError(null); setMessage(null); setBusy(true)
    try {
      await accountRequest('/api/arbitrage/credentials?exchange=' + encodeURIComponent(id), { method: 'DELETE' })
      setCredentials((current) => current.filter((item) => item.exchange !== id))
      setMessage(`Подключение ${EXCHANGES.find((item) => item.id === id)?.name ?? id} удалено.`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось удалить подключение.')
    } finally { setBusy(false) }
  }

  const signOut = async () => {
    setBusy(true); setError(null); setMessage(null)
    try {
      if (isNative) {
        try { await accountRequest('/api/mobile-auth/session', { method: 'DELETE' }) }
        finally { await clearNativeSessionToken() }
      } else {
        const csrf = await fetch(apiUrl('/api/auth/csrf'), { cache: 'no-store', credentials: 'include' })
        if (!csrf.headers.get('content-type')?.toLowerCase().includes('json')) throw new Error('csrf_unavailable')
        const csrfPayload = await csrf.json() as { csrfToken?: unknown }
        if (typeof csrfPayload.csrfToken !== 'string') throw new Error('csrf_unavailable')
        const body = new URLSearchParams({ csrfToken: csrfPayload.csrfToken, callbackUrl: apiUrl('/login') })
        await fetch(apiUrl('/api/auth/signout'), { method: 'POST', cache: 'no-store', credentials: 'include', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body })
      }
      setSession(null); setCredentials([]); setMessage('Вы вышли из аккаунта.')
    } catch {
      setError('Не удалось завершить сессию. Повторите попытку.')
    } finally { setBusy(false) }
  }

  const loginUrl = `${apiUrl('/login')}?callbackUrl=%2Fsettings%2Farbitrage-credentials`

  const exitApp = () => { void App.exitApp().catch(() => setExitError('Не удалось закрыть приложение.')) }

  return <section className="mt-6 grid gap-4" aria-label="Аккаунт и API-ключи">
    <Button type="button" variant="outline" className="min-h-11 w-full justify-start" onClick={onBackToArbitrage}>
      <ArrowLeftRight className="mr-2 h-4 w-4" />Вернуться в арбитраж
    </Button>
    <div className="panel rounded-xl p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><UserRound className="h-5 w-5" /></span>
          <div><h2 className="font-display text-base font-semibold">Аккаунт</h2><p className="mt-1 text-xs leading-relaxed text-muted-foreground">Вход нужен для управления зашифрованными API-ключами и персональными комиссиями.</p></div>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => void refresh()} disabled={status === 'checking' || busy} aria-label="Обновить состояние аккаунта">
          <RefreshCw className={`mr-1.5 h-4 w-4 ${status === 'checking' ? 'animate-spin' : ''}`} />Обновить
        </Button>
      </div>

      <div className="mt-4 rounded-lg border border-border/70 bg-background/60 p-3" role="status" aria-live="polite">
        {status === 'checking' && <p className="text-sm text-muted-foreground">Проверяем сервер авторизации…</p>}
        {status === 'unavailable' && <><p className="text-sm font-medium text-amber-300">Сервер авторизации пока недоступен</p><p className="mt-1 text-xs leading-relaxed text-muted-foreground">Опубликованный сервер должен содержать маршруты Auth.js и мобильной сессии. Публичная аналитика продолжает работать без входа.</p></>}
        {status === 'not_configured' && !signedIn && <><p className="text-sm font-medium text-amber-300">OAuth-провайдер не настроен</p><p className="mt-1 text-xs text-muted-foreground">Администратору нужно настроить Google или GitHub OAuth на сервере.</p></>}
        {status === 'ready' && !signedIn && <><p className="text-sm font-medium">Вход не выполнен</p><p className="mt-1 text-xs text-muted-foreground">Первый вход через Google или GitHub одновременно создаёт аккаунт.</p></>}
        {signedIn && <><p className="text-sm font-medium text-emerald-300">Вы вошли в аккаунт</p>{session?.user?.name && <p className="mt-1 text-xs text-muted-foreground">{session.user.name}</p>}<p className="mt-1 break-all text-xs text-muted-foreground">Электронная почта: {session?.user?.email || 'не предоставлена провайдером'}</p></>}
        {status === 'error' && <><p className="text-sm font-medium text-amber-300">Не удалось проверить вход</p><p className="mt-1 text-xs text-muted-foreground">{error ?? 'Проверьте подключение и повторите запрос.'}</p></>}
      </div>

      {!signedIn && status === 'ready' && providers.length > 0 && <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {providers.map((provider) => isNative
          ? <Button key={provider.id} type="button" className="min-h-11" disabled={busy} onClick={() => { setError(null); void startNativeOAuth(provider).catch((cause) => setError(cause instanceof Error ? cause.message : 'Не удалось открыть вход.')) }}><LogIn className="mr-2 h-4 w-4" />Продолжить с {provider.name}</Button>
          : <a key={provider.id} href={loginUrl} className="flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90"><LogIn className="h-4 w-4" />Продолжить с {provider.name}<ExternalLink className="h-3.5 w-3.5 opacity-70" /></a>)}
      </div>}

      {signedIn && <div className="mt-4 rounded-lg border border-border/70 p-3">
        <div className="flex items-center justify-between gap-3"><div className="flex items-center gap-2 text-sm font-medium"><KeyRound className="h-4 w-4 text-primary" />Подключённые биржи</div><Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void signOut()}><LogOut className="mr-1.5 h-4 w-4" />Выйти</Button></div>
        {credentials.length ? <ul className="mt-2 divide-y divide-border/70">{credentials.map((item) => <li key={item.exchange} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs"><span>{EXCHANGES.find((value) => value.id === item.exchange)?.name ?? item.exchange}</span><span className="text-muted-foreground">{item.lastValidatedAt ? `Проверено ${new Date(item.lastValidatedAt).toLocaleString()}` : `Сохранено ${new Date(item.updatedAt).toLocaleString()}`}</span><Button type="button" variant="ghost" size="sm" disabled={busy} aria-label={`Удалить подключение ${item.exchange}`} onClick={() => void removeCredential(item.exchange as ExchangeId)}><Trash2 className="h-4 w-4 text-muted-foreground" /></Button></li>)}</ul> : <p className="mt-2 text-xs text-muted-foreground">Подключений пока нет. Их можно добавить ниже; это необязательно.</p>}
      </div>}

      {status === 'not_configured' && providers.length === 0 && !signedIn && <p className="mt-3 text-xs text-muted-foreground">Вход и управление ключами останутся недоступны, пока на сервере не появятся OAuth-провайдеры.</p>}
      {lastChecked && <p className="mt-3 text-[10px] text-muted-foreground/70">Проверено {new Date(lastChecked).toLocaleTimeString()}</p>}
    </div>

    {signedIn && <div className="panel rounded-xl p-4 sm:p-5">
      <div className="flex items-center gap-2"><KeyRound className="h-4 w-4 text-primary" /><h3 className="font-display text-sm font-semibold">Подключить биржу</h3></div>
      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Подключение необязательно. Создайте API-ключ только с правом чтения комиссий; торговля, переводы и вывод средств не используются.</p>
      <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={(event) => void saveCredential(event)}>
        <label className="grid gap-1 text-xs text-muted-foreground">Биржа<select className="h-11 rounded-md border border-border bg-background px-3 text-sm text-foreground" value={exchange} onChange={(event) => setExchange(event.target.value as ExchangeId)}>{EXCHANGES.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <div />
        <label className="grid gap-1 text-xs text-muted-foreground">API Key<Input type="password" required maxLength={256} autoComplete="off" spellCheck={false} value={apiKey} onChange={(event) => setApiKey(event.target.value)} /></label>
        <label className="grid gap-1 text-xs text-muted-foreground">API Secret<Input type="password" required maxLength={512} autoComplete="new-password" spellCheck={false} value={apiSecret} onChange={(event) => setApiSecret(event.target.value)} /></label>
        {selectedExchange.passphrase && <label className="grid gap-1 text-xs text-muted-foreground">API Passphrase<Input type="password" maxLength={512} autoComplete="new-password" spellCheck={false} value={apiPassphrase} onChange={(event) => setApiPassphrase(event.target.value)} /></label>}
        <label className="flex min-h-11 items-start gap-2 text-xs leading-relaxed text-muted-foreground sm:col-span-2"><input required type="checkbox" checked={readOnlyConfirmed} onChange={(event) => setReadOnlyConfirmed(event.target.checked)} /><span>Подтверждаю, что ключ имеет права только на чтение; Trade, Transfer и Withdraw выключены.</span></label>
        <Button type="submit" disabled={busy} className="min-h-11 sm:col-span-2"><KeyRound className="mr-2 h-4 w-4" />Зашифровать и сохранить</Button>
      </form>
      <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">Секреты кратковременно находятся в памяти формы, передаются серверу по HTTPS, шифруются AES-256-GCM и никогда не возвращаются клиенту. Они не сохраняются в приложении.</p>
    </div>}

    {message && <p role="status" className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-xs text-emerald-300">{message}</p>}
    {error && status !== 'error' && <p role="alert" className="rounded-lg border border-down/30 bg-down-soft px-3 py-2 text-xs text-down">{error}</p>}
    <div className="panel flex items-start gap-3 rounded-xl p-4"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" /><p className="text-xs leading-relaxed text-muted-foreground">Публичные котировки и анализ всех бирж доступны без входа. Персональные комиссии появляются только у подключённых бирж; приложение не отправляет торговые запросы.</p></div>
    {isAndroidNative && <div className="panel mobile-exit-panel grid gap-3 rounded-xl p-4">
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-rose-500/15 text-rose-300"><Power className="h-5 w-5" /></span>
        <div><h3 className="font-display text-sm font-semibold">Завершение работы</h3><p className="mt-1 text-xs leading-relaxed text-muted-foreground">Закроет приложение на этом устройстве. Выход из аккаунта не выполняется.</p></div>
      </div>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button type="button" variant="outline" className="mobile-exit-trigger min-h-11 w-full border-rose-400/30 font-semibold text-rose-200 hover:text-white"><Power className="mr-2 h-4 w-4" />Выйти из приложения</Button>
        </AlertDialogTrigger>
        <AlertDialogContent className="mobile-exit-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Подтвердите выход</AlertDialogTitle>
            <AlertDialogDescription>Вы действительно хотите выйти из приложения? Учётная запись останется авторизованной.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="mobile-exit-actions">
            <AlertDialogCancel className="min-h-11">Отмена</AlertDialogCancel>
            <AlertDialogAction className="mobile-exit-confirm min-h-11 bg-rose-600 font-semibold text-white hover:bg-rose-500" onClick={exitApp}>Выйти</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {exitError && <p role="alert" className="text-xs text-down">{exitError}</p>}
    </div>}
  </section>
}
