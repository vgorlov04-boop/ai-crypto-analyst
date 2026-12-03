import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { ArbitrageCredentialSettings } from '@/components/auth/arbitrage-credential-settings'
import { SignOutButton } from '@/components/auth/sign-out-button'

export const dynamic = 'force-dynamic'

export default async function ArbitrageCredentialSettingsPage() {
  const session = await auth()
  if (!session?.user?.id) redirect('/login?callbackUrl=%2Fsettings%2Farbitrage-credentials')
  return <main className="min-h-screen bg-slate-950 px-4 py-10">
    <div className="mx-auto flex w-full max-w-3xl justify-end"><SignOutButton /></div>
    <ArbitrageCredentialSettings />
  </main>
}
