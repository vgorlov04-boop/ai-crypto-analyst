import { NextResponse } from 'next/server'
import { authenticatedRequestUser, revokeNativeSession } from '@/lib/mobile-auth'
import { prisma } from '@/lib/db'
import { listExchangeCredentialMetadata } from '@/lib/arbitrage/credential-vault'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache', 'X-Content-Type-Options': 'nosniff' } })
}

export async function GET(request: Request) {
  const user = await authenticatedRequestUser(request)
  if (!user) return json({ ok: false, error: 'Требуется вход в аккаунт.' }, 401)
  try {
    const [profile, credentials] = await Promise.all([
      prisma.user.findUnique({ where: { id: user.userId }, select: { name: true, email: true } }),
      listExchangeCredentialMetadata(user.userId),
    ])
    if (!profile) return json({ ok: false, error: 'Аккаунт не найден.' }, 401)
    return json({ ok: true, user: profile, credentials })
  } catch {
    return json({ ok: false, error: 'Не удалось загрузить данные аккаунта.' }, 503)
  }
}

export async function DELETE(request: Request) {
  const user = await authenticatedRequestUser(request)
  if (!user || user.method !== 'native') return json({ ok: false, error: 'Требуется нативная сессия.' }, 401)
  try {
    await revokeNativeSession(request)
    return json({ ok: true })
  } catch {
    return json({ ok: false, error: 'Не удалось завершить мобильную сессию.' }, 503)
  }
}
