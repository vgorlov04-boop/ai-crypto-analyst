'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { signIn } from 'next-auth/react'

export function ProviderSignIn({ providers, error, callbackUrl = '/', preferredProvider }: { providers: { id: string; name: string }[]; error?: string; callbackUrl?: string; preferredProvider?: string }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const autoStarted = useRef(false)

  const startSignIn = useCallback(async (provider: string) => {
    setBusy(provider)
    setMessage(null)
    try {
      await signIn(provider, { redirectTo: callbackUrl })
    } catch {
      setMessage('Не удалось начать вход. Проверьте настройки OAuth-провайдера.')
      setBusy(null)
    }
  }, [callbackUrl])

  useEffect(() => {
    if (!preferredProvider || autoStarted.current || !providers.some(({ id }) => id === preferredProvider)) return
    autoStarted.current = true
    const timer = window.setTimeout(() => { void startSignIn(preferredProvider) }, 0)
    return () => window.clearTimeout(timer)
  }, [preferredProvider, providers, startSignIn])

  return <div className="mx-auto mt-12 w-full max-w-md rounded-xl border border-slate-700 bg-slate-900 p-6 text-slate-100 shadow-xl">
    <h1 className="text-xl font-semibold">Вход в AI Crypto Analyst</h1>
    <p className="mt-2 text-sm text-slate-300">Войдите через подключённого провайдера, чтобы управлять зашифрованными API-ключами.</p>
    {error && <p className="mt-4 rounded-md bg-amber-950 p-3 text-sm text-amber-200">Не удалось выполнить вход. Попробуйте ещё раз.</p>}
    {providers.length ? <div className="mt-5 grid gap-3">{providers.map((provider) => <button key={provider.id} type="button" disabled={busy !== null} onClick={() => void startSignIn(provider.id)} className="min-h-11 rounded-md bg-slate-100 px-4 py-2 font-medium text-slate-950 disabled:opacity-60">{busy === provider.id ? 'Переход к входу…' : `Продолжить с ${provider.name}`}</button>)}</div> : <p className="mt-5 rounded-md bg-slate-800 p-3 text-sm text-slate-300">OAuth-провайдер не настроен. Администратору нужно задать AUTH_GOOGLE_ID/AUTH_GOOGLE_SECRET или AUTH_GITHUB_ID/AUTH_GITHUB_SECRET.</p>}
    {message && <p role="alert" className="mt-4 text-sm text-rose-300">{message}</p>}
  </div>
}
