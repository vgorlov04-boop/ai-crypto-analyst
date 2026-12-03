import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import { issueMobileAuthorizationCode, isValidState } from '@/lib/mobile-auth'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(request: Request) {
  const session = await auth()
  const userId = session?.user?.id
  const state = new URL(request.url).searchParams.get('state')
  if (!userId || !isValidState(state)) return NextResponse.redirect(new URL('/login?error=mobile_auth', request.url))

  try {
    const code = await issueMobileAuthorizationCode(state, userId)
    if (!code) return NextResponse.redirect(new URL('/login?error=mobile_auth', request.url))
    const callback = new URL('com.aicryptoanalyst.mobile://auth/callback')
    callback.searchParams.set('state', state)
    callback.searchParams.set('code', code)
    const response = NextResponse.redirect(callback)
    response.headers.set('Cache-Control', 'no-store, max-age=0')
    response.headers.set('Referrer-Policy', 'no-referrer')
    return response
  } catch {
    return NextResponse.redirect(new URL('/login?error=mobile_auth', request.url))
  }
}
