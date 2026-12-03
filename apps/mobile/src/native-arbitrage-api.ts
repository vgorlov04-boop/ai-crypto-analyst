import {
  fetchArbitrageBooks,
  fetchArbitrageCostData,
  searchArbitrageMarkets,
} from '../../../lib/arbitrage/exchanges'
import { EXCHANGES, normalizeUsdtSymbol } from '../../../lib/arbitrage/types'

function abortError(): DOMException {
  return new DOMException('Запрос отменён', 'AbortError')
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value) },
      (error) => { signal.removeEventListener('abort', onAbort); reject(error) },
    )
  })
}

/**
 * Vercel's currently published build returns its HTML 404 page for the
 * arbitrage routes. On native Capacitor, call the exact same public exchange
 * adapters locally. CapacitorHttp's configured fetch patch avoids WebView CORS.
 */
export async function requestNativeArbitrageApi(path: string, signal: AbortSignal): Promise<unknown> {
  const url = new URL(path, 'https://mobile.local')
  const enabled = url.searchParams.get('exchanges')?.split(',').filter(Boolean)

  if (url.pathname === '/api/arbitrage/markets') {
    const query = url.searchParams.get('q')?.trim().slice(0, 40) ?? ''
    const result = await abortable(searchArbitrageMarkets(query, enabled), signal)
    return { ok: true, ...result, updatedAt: Date.now() }
  }

  const symbol = normalizeUsdtSymbol(url.searchParams.get('symbol') ?? '')
  if (!symbol) throw new Error('Укажите корректную пару к USDT')

  if (url.pathname === '/api/arbitrage/quotes') {
    const result = await abortable(fetchArbitrageBooks(symbol, enabled), signal)
    if (!result.books.some((book) => book.bids.length && book.asks.length)) {
      const failed = result.books.filter((book) => book.error).map((book) => `${book.exchange}: ${book.error}`)
      throw new Error(`Не удалось получить стаканы. ${failed.join('; ') || 'Проверьте интернет-подключение.'}`)
    }
    return { ok: true, symbol, ...result, updatedAt: Date.now() }
  }

  if (url.pathname === '/api/arbitrage/costs') {
    const knownIds = new Set(EXCHANGES.map(({ id }) => id))
    const selected = enabled?.filter((id) => knownIds.has(id))
    const result = await abortable(fetchArbitrageCostData(symbol, selected), signal)
    return { ok: true, ...result, updatedAt: Date.now() }
  }

  throw new Error(`Неизвестный мобильный API маршрут: ${url.pathname}`)
}
