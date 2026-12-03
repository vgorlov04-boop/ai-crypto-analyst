import { NextResponse } from 'next/server'
import { z } from 'zod'
import { exchangeMobileAuthorizationCode, isSecureRequest, isValidCodeVerifier, isValidState } from '@/lib/mobile-auth'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const bodySchema = z.object({
  state: z.string().refine(isValidState),
  code: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  codeVerifier: z.string().refine(isValidCodeVerifier),
}).strict()

export async function POST(request: Request) {
  if (!isSecureRequest(request)) return NextResponse.json({ ok: false, error: 'Авторизация доступна только по HTTPS.' }, { status: 403 })
  try {
    if (Number(request.headers.get('content-length') ?? '0') > 2_048) return NextResponse.json({ ok: false, error: 'Размер запроса превышает допустимый.' }, { status: 413 })
    const raw = await request.text()
    if (new TextEncoder().encode(raw).byteLength > 2_048) return NextResponse.json({ ok: false, error: 'Размер запроса превышает допустимый.' }, { status: 413 })
    let input: unknown
    try { input = JSON.parse(raw) } catch { return NextResponse.json({ ok: false, error: 'Код авторизации некорректен или истёк.' }, { status: 400 }) }
    const body = bodySchema.safeParse(input)
    if (!body.success) return NextResponse.json({ ok: false, error: 'Код авторизации некорректен или истёк.' }, { status: 400 })
    const result = await exchangeMobileAuthorizationCode(body.data.state, body.data.code, body.data.codeVerifier)
    if (!result) return NextResponse.json({ ok: false, error: 'Код авторизации некорректен, уже использован или истёк.' }, { status: 401 })
    const response = NextResponse.json({ ok: true, token: result.token, expiresAt: result.expiresAt.toISOString() })
    response.headers.set('Cache-Control', 'no-store, max-age=0')
    response.headers.set('Pragma', 'no-cache')
    response.headers.set('X-Content-Type-Options', 'nosniff')
    return response
  } catch {
    return NextResponse.json({ ok: false, error: 'Не удалось завершить авторизацию.' }, { status: 503 })
  }
}
