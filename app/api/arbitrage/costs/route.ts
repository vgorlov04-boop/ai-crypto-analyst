import { NextResponse } from 'next/server'
import { fetchArbitrageCostData } from '@/lib/arbitrage/exchanges'
import { fetchAccountTradingFees } from '@/lib/arbitrage/account-fees'
import { getExchangeCredential, listExchangeCredentialMetadata, markExchangeCredentialValidated } from '@/lib/arbitrage/credential-vault'
import { EXCHANGES, normalizeUsdtSymbol } from '@/lib/arbitrage/types'
import { authenticatedRequestUser, hasSameOrigin, isSecureRequest } from '@/lib/mobile-auth'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

function json(data: unknown, init?: ResponseInit) {
  const response = NextResponse.json(data, init)
  response.headers.set('Cache-Control', 'no-store, max-age=0')
  response.headers.set('Pragma', 'no-cache')
  return response
}

async function getCostData(url: URL) {
  const symbol = normalizeUsdtSymbol(url.searchParams.get('symbol') ?? '')
  if (!symbol) return { error: json({ ok: false, error: 'Укажите корректную пару к USDT' }, { status: 400 }) }
  const known = new Set(EXCHANGES.map((exchange) => exchange.id))
  const enabled = url.searchParams.get('exchanges')?.split(',').filter((id) => known.has(id))
  const data = await fetchArbitrageCostData(symbol, enabled)
  return { symbol, enabled, data }
}

export async function GET(request: Request) {
  const url = new URL(request.url)
  try {
    const result = await getCostData(url)
    if (result.error) return result.error
    return json({ ok: true, ...result.data, updatedAt: Date.now() })
  } catch { return json({ ok: false, error: 'Не удалось загрузить публичные торговые расходы.' }, { status: 502 }) }
}

export async function POST(request: Request) {
  const user = await authenticatedRequestUser(request)
  if (!user) return json({ ok: false, error: 'Требуется вход в аккаунт.' }, { status: 401 })
  const originAllowed = user.method === 'web'
    ? hasSameOrigin(request)
    : isSecureRequest(request)
  if (!originAllowed) return json({ ok: false, error: 'Запрос отклонён проверкой источника.' }, { status: 403 })

  try {
    const body = await request.json() as { symbol?: unknown; exchanges?: unknown }
    const symbol = normalizeUsdtSymbol(typeof body.symbol === 'string' ? body.symbol : '')
    if (!symbol) return json({ ok: false, error: 'Укажите корректную пару к USDT' }, { status: 400 })
    const known = new Set(EXCHANGES.map((exchange) => exchange.id))
    const enabled = Array.isArray(body.exchanges) ? body.exchanges.filter((id): id is string => typeof id === 'string' && known.has(id)) : undefined
    const data = await fetchArbitrageCostData(symbol, enabled)
    const selected = new Set(enabled ?? [...known])
    const credentials = (await listExchangeCredentialMetadata(user.userId))
      .filter(({ exchange }) => selected.has(exchange))
    const accountCredentials = await Promise.all(credentials.map(async ({ exchange }) => {
      const secret = await getExchangeCredential(user.userId, exchange)
      return secret ? { exchange, ...secret } : null
    }))
    const validCredentials = accountCredentials.filter((credential): credential is NonNullable<typeof credential> => credential !== null)
    const accountTradingFees = await fetchAccountTradingFees(symbol, validCredentials)
    await Promise.all(Object.entries(accountTradingFees).map(([exchange, fee]) =>
      fee && (fee.status === 'available' || fee.status === 'partial')
        ? markExchangeCredentialValidated(user.userId, exchange)
        : Promise.resolve(),
    ))
    return json({ ok: true, ...data, accountTradingFees, updatedAt: Date.now() })
  } catch {
    // Request bodies, credentials and upstream responses are intentionally never logged or echoed.
    return json({ ok: false, error: 'Не удалось безопасно получить персональные комиссии.' }, { status: 502 })
  }
}
