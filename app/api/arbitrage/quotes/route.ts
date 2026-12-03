import { NextResponse } from 'next/server'
import { fetchArbitrageBooks } from '@/lib/arbitrage/exchanges'
import { normalizeUsdtSymbol } from '@/lib/arbitrage/types'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const url = new URL(request.url)
  const symbol = normalizeUsdtSymbol(url.searchParams.get('symbol') ?? '')
  const enabled = url.searchParams.get('exchanges')?.split(',').filter(Boolean)
  if (!symbol) return NextResponse.json({ ok: false, error: 'Укажите корректную пару к USDT' }, { status: 400 })
  try {
    const snapshot = await fetchArbitrageBooks(symbol, enabled)
    if (!snapshot.books.some((book) => book.bids.length && book.asks.length)) {
      return NextResponse.json({ ok: false, ...snapshot, error: 'Не удалось получить ни одного стакана' }, { status: 502 })
    }
    return NextResponse.json({ ok: true, symbol, ...snapshot, updatedAt: Date.now() })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Не удалось загрузить стаканы'
    return NextResponse.json({ ok: false, error: message }, { status: 502 })
  }
}
