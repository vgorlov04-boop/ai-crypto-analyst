import Link from 'next/link'
import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { ArbitrageCredentialSettings } from '@/components/auth/arbitrage-credential-settings'
import { SignOutButton } from '@/components/auth/sign-out-button'

export const dynamic = 'force-dynamic'

export default async function ArbitrageCredentialSettingsPage() {
  const session = await auth()
  if (!session?.user?.id) redirect('/login?callbackUrl=%2Fsettings%2Farbitrage-credentials')
  return <main className="min-h-screen bg-slate-950 px-4 py-10">
    <div className="mx-auto w-full max-w-3xl">
      <div className="mb-6 flex items-center justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-slate-100">Аккаунт</p>
          {session.user.email ? <p className="mt-1 text-sm text-slate-300">{session.user.email}</p> : null}
        </div>
        <SignOutButton />
      </div>
      <Link href="/?section=arbitrage" className="mb-6 inline-flex min-h-11 items-center rounded-lg border border-slate-700 px-4 text-sm font-medium text-slate-100 transition hover:bg-slate-800">
        Вернуться в арбитраж
      </Link>
      <ArbitrageCredentialSettings />
    </div>
  </main>
}
