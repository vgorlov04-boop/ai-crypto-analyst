'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'

const EXCHANGES = [
  ['binance', 'Binance'], ['bybit', 'Bybit'], ['okx', 'OKX'], ['kucoin', 'KuCoin'], ['gateio', 'Gate.io'],
  ['bitget', 'Bitget'], ['mexc', 'MEXC'], ['htx', 'HTX'], ['bingx', 'BingX'], ['cryptocom', 'Crypto.com'],
] as const

type Exchange = typeof EXCHANGES[number][0]
type CredentialMetadata = { exchange: Exchange; createdAt: string; updatedAt: string; lastValidatedAt: string | null }

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const contentType = response.headers.get('content-type') ?? ''
  if (!contentType.includes('application/json')) throw new Error('Сервер вернул неожиданный ответ.')
  const payload: unknown = await response.json()
  if (!payload || typeof payload !== 'object') throw new Error('Сервер вернул некорректный ответ.')
  const result = payload as Record<string, unknown>
  if (!response.ok || result.ok !== true) throw new Error(typeof result.error === 'string' ? result.error : 'Запрос не выполнен.')
  return result
}

export function ArbitrageCredentialSettings() {
  const [exchange, setExchange] = useState<Exchange>('binance')
  const [apiKey, setApiKey] = useState('')
  const [apiSecret, setApiSecret] = useState('')
  const [apiPassphrase, setApiPassphrase] = useState('')
  const [readOnlyConfirmed, setReadOnlyConfirmed] = useState(false)
  const [credentials, setCredentials] = useState<CredentialMetadata[]>([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const payload = await readJson(await fetch('/api/arbitrage/credentials', { cache: 'no-store', credentials: 'same-origin' }))
      setCredentials(Array.isArray(payload.credentials) ? payload.credentials as CredentialMetadata[] : [])
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось получить список подключений.')
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => { void refresh() }, 0)
    return () => window.clearTimeout(timer)
  }, [refresh])

  const save = async (event: FormEvent) => {
    event.preventDefault()
    setError(null); setMessage(null)
    if (!readOnlyConfirmed) { setError('Подтвердите, что на бирже выключены Trade и Withdraw.'); return }
    setBusy(true)
    try {
      const payload = await readJson(await fetch('/api/arbitrage/credentials', {
        method: 'POST', cache: 'no-store', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ exchange, apiKey, apiSecret, ...(apiPassphrase ? { apiPassphrase } : {}), readOnlyConfirmed: true }),
      }))
      setMessage(`Подключение ${exchange} зашифровано и сохранено на сервере.`)
      setCredentials((current) => [...current.filter((item) => item.exchange !== exchange), payload.credential as CredentialMetadata])
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось сохранить ключ.')
    } finally {
      setApiKey(''); setApiSecret(''); setApiPassphrase(''); setReadOnlyConfirmed(false); setBusy(false)
    }
  }

  const remove = async (id: Exchange) => {
    setError(null); setMessage(null); setBusy(true)
    try {
      await readJson(await fetch(`/api/arbitrage/credentials?exchange=${encodeURIComponent(id)}`, { method: 'DELETE', cache: 'no-store', credentials: 'same-origin' }))
      setCredentials((current) => current.filter((item) => item.exchange !== id))
      setMessage(`Подключение ${id} удалено.`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось удалить подключение.')
    } finally { setBusy(false) }
  }

  return <section className="mx-auto mt-8 w-full max-w-3xl rounded-xl border border-slate-700 bg-slate-900 p-5 text-slate-100 shadow-xl sm:p-7">
    <h1 className="text-xl font-semibold">API-ключи для комиссий Arbitrage Scanner</h1>
    <p className="mt-2 text-sm text-slate-300">Ключи используются только для read-only запросов комиссий. Запросы на торговлю и вывод средств в приложении отсутствуют. Перед сохранением создайте на бирже ключ без Trade и Withdraw.</p>
    <form className="mt-6 grid gap-4 sm:grid-cols-2" onSubmit={(event) => void save(event)}>
      <label className="grid gap-1 text-sm">Биржа<select className="h-10 rounded-md border border-slate-600 bg-slate-950 px-3" value={exchange} onChange={(event) => setExchange(event.target.value as Exchange)}>{EXCHANGES.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
      <div />
      <label className="grid gap-1 text-sm">API Key<input required type="password" maxLength={256} autoComplete="off" spellCheck={false} className="h-10 rounded-md border border-slate-600 bg-slate-950 px-3" value={apiKey} onChange={(event) => setApiKey(event.target.value)} /></label>
      <label className="grid gap-1 text-sm">API Secret<input required type="password" maxLength={512} autoComplete="new-password" spellCheck={false} className="h-10 rounded-md border border-slate-600 bg-slate-950 px-3" value={apiSecret} onChange={(event) => setApiSecret(event.target.value)} /></label>
      {['okx', 'kucoin', 'bitget'].includes(exchange) && <label className="grid gap-1 text-sm">API Passphrase<input type="password" maxLength={512} autoComplete="new-password" spellCheck={false} className="h-10 rounded-md border border-slate-600 bg-slate-950 px-3" value={apiPassphrase} onChange={(event) => setApiPassphrase(event.target.value)} /></label>}
      <label className="flex items-start gap-2 text-sm sm:col-span-2"><input required type="checkbox" checked={readOnlyConfirmed} onChange={(event) => setReadOnlyConfirmed(event.target.checked)} /><span>Подтверждаю, что для этого ключа разрешено только чтение; права Trade и Withdraw отключены.</span></label>
      <button disabled={busy} className="min-h-11 rounded-md bg-cyan-500 px-4 font-semibold text-slate-950 disabled:opacity-60 sm:col-span-2">{busy ? 'Сохранение…' : 'Зашифровать и сохранить'}</button>
    </form>
    <p className="mt-3 text-xs text-slate-400">При вводе значения кратковременно находятся в памяти открытой вкладки, затем передаются по HTTPS и очищаются из формы. Клиент не сохраняет их в постоянном хранилище; API никогда не возвращает секреты. Не вставляйте ключи в сообщения поддержки.</p>
    {message && <p role="status" className="mt-4 text-sm text-emerald-300">{message}</p>}
    {error && <p role="alert" className="mt-4 text-sm text-rose-300">{error}</p>}
    <h2 className="mt-8 font-medium">Подключённые биржи</h2>
    {credentials.length ? <ul className="mt-3 divide-y divide-slate-700">{credentials.map((item) => <li key={item.exchange} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"><span>{EXCHANGES.find(([id]) => id === item.exchange)?.[1] ?? item.exchange} · только метаданные{item.lastValidatedAt ? ` · проверено ${new Date(item.lastValidatedAt).toLocaleString()}` : ' · ещё не проверено'}</span><button type="button" disabled={busy} onClick={() => void remove(item.exchange)} className="rounded border border-slate-600 px-3 py-2 hover:bg-slate-800 disabled:opacity-60">Удалить</button></li>)}</ul> : <p className="mt-2 text-sm text-slate-400">Подключений пока нет.</p>}
  </section>
}
