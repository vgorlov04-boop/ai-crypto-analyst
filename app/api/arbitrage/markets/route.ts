import { NextResponse } from 'next/server'
import { searchArbitrageMarkets } from '@/lib/arbitrage/exchanges'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams.get('q')?.trim().slice(0, 40) ?? ''
  const enabled = new URL(request.url).searchParams.get('exchanges')?.split(',').filter(Boolean)
  try {
    const result = await searchArbitrageMarkets(query, enabled)
    return NextResponse.json({ ok: true, ...result, updatedAt: Date.now() })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Не удалось загрузить список торговых пар'
    return NextResponse.json({ ok: false, error: message }, { status: 502 })
  }
}
