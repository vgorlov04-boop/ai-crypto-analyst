import { NextResponse } from 'next/server'
import { z } from 'zod'
import { createMobileChallenge, isSecureRequest, isValidCodeChallenge, isValidState } from '@/lib/mobile-auth'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const bodySchema = z.object({ state: z.string().refine(isValidState), codeChallenge: z.string().refine(isValidCodeChallenge) }).strict()

export async function POST(request: Request) {
  if (!isSecureRequest(request)) return NextResponse.json({ ok: false, error: 'Авторизация доступна только по HTTPS.' }, { status: 403 })
  try {
    if (Number(request.headers.get('content-length') ?? '0') > 2_048) return NextResponse.json({ ok: false, error: 'Размер запроса превышает допустимый.' }, { status: 413 })
    const raw = await request.text()
    if (new TextEncoder().encode(raw).byteLength > 2_048) return NextResponse.json({ ok: false, error: 'Размер запроса превышает допустимый.' }, { status: 413 })
    let input: unknown
    try { input = JSON.parse(raw) } catch { return NextResponse.json({ ok: false, error: 'Некорректный запрос авторизации.' }, { status: 400 }) }
    const body = bodySchema.safeParse(input)
    if (!body.success) return NextResponse.json({ ok: false, error: 'Некорректный запрос авторизации.' }, { status: 400 })
    await createMobileChallenge(body.data.state, body.data.codeChallenge)
    return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } })
  } catch {
    return NextResponse.json({ ok: false, error: 'Не удалось начать безопасную авторизацию.' }, { status: 503 })
  }
}
