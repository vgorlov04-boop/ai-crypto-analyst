import { NextResponse } from 'next/server'
import { z } from 'zod'
import { deleteExchangeCredential, listExchangeCredentialMetadata, saveExchangeCredential } from '@/lib/arbitrage/credential-vault'
import { authenticatedRequestUser, hasSameOrigin, isSecureRequest } from '@/lib/mobile-auth'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const credentialSchema = z.object({
  exchange: z.enum(['binance', 'bybit', 'okx', 'kucoin', 'gateio', 'bitget', 'mexc', 'htx', 'bingx', 'cryptocom']),
  apiKey: z.string().trim().min(1).max(256),
  apiSecret: z.string().trim().min(1).max(512),
  apiPassphrase: z.string().max(512).optional(),
  readOnlyConfirmed: z.literal(true),
})

function json(payload: unknown, status = 200) {
  const response = NextResponse.json(payload, { status })
  response.headers.set('Cache-Control', 'no-store, max-age=0')
  response.headers.set('Pragma', 'no-cache')
  response.headers.set('X-Content-Type-Options', 'nosniff')
  return response
}

async function authenticatedOwner(request: Request) {
  return authenticatedRequestUser(request)
}

function mutationOriginAllowed(request: Request, method: 'web' | 'native'): boolean {
  return method === 'web' ? hasSameOrigin(request) : isSecureRequest(request)
}

export async function GET(request: Request) {
  const user = await authenticatedOwner(request)
  if (!user) return json({ ok: false, error: 'Требуется вход в аккаунт.' }, 401)
  try {
    const credentials = await listExchangeCredentialMetadata(user.userId)
    return json({ ok: true, credentials })
  } catch {
    return json({ ok: false, error: 'Не удалось загрузить состояние подключений.' }, 503)
  }
}

export async function POST(request: Request) {
  const user = await authenticatedOwner(request)
  if (!user) return json({ ok: false, error: 'Требуется вход в аккаунт.' }, 401)
  if (!mutationOriginAllowed(request, user.method)) return json({ ok: false, error: 'Запрос отклонён проверкой источника.' }, 403)
  const contentLength = Number(request.headers.get('content-length') ?? '0')
  if (contentLength > 8_192) return json({ ok: false, error: 'Размер запроса превышает допустимый.' }, 413)

  try {
    const raw = await request.text()
    if (new TextEncoder().encode(raw).byteLength > 8_192) return json({ ok: false, error: 'Размер запроса превышает допустимый.' }, 413)
    const parsed = credentialSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) return json({ ok: false, error: 'Некорректные данные или не подтверждены права только для чтения.' }, 400)
    const metadata = await saveExchangeCredential(user.userId, parsed.data.exchange, parsed.data)
    // Only non-sensitive connection metadata is returned. Never echo raw credentials or ciphertext.
    return json({ ok: true, credential: metadata }, 201)
  } catch {
    return json({ ok: false, error: 'Не удалось зашифровать и сохранить подключение.' }, 503)
  }
}

export async function DELETE(request: Request) {
  const user = await authenticatedOwner(request)
  if (!user) return json({ ok: false, error: 'Требуется вход в аккаунт.' }, 401)
  if (!mutationOriginAllowed(request, user.method)) return json({ ok: false, error: 'Запрос отклонён проверкой источника.' }, 403)
  const exchange = new URL(request.url).searchParams.get('exchange') ?? ''
  try {
    await deleteExchangeCredential(user.userId, exchange)
    return json({ ok: true })
  } catch {
    return json({ ok: false, error: 'Не удалось удалить подключение.' }, 400)
  }
}
