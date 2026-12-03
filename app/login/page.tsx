import { ProviderSignIn } from '@/components/auth/provider-sign-in'
import { configuredAuthProviders } from '@/auth'

export const dynamic = 'force-dynamic'

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; callbackUrl?: string; provider?: string }> }) {
  const { error, callbackUrl, provider } = await searchParams
  const safeCallbackUrl = callbackUrl?.startsWith('/') && !callbackUrl.startsWith('//') ? callbackUrl : '/'
  const preferredProvider = provider && configuredAuthProviders.some((item) => item.id === provider) ? provider : undefined
  return <main className="min-h-screen bg-slate-950 px-4 py-12">
    <ProviderSignIn providers={configuredAuthProviders} error={error} callbackUrl={safeCallbackUrl} preferredProvider={preferredProvider} />
  </main>
}
