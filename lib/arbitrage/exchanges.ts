import {
  EXCHANGES as EXCHANGE_REGISTRY,
  getCoinName,
  normalizeUsdtSymbol,
  parseLevels,
  type ArbitrageMarket,
  type ArbitrageQuoteSnapshot,
  type ExchangeId,
  type ExchangeOrderBook,
  type PublicTradingFee,
  type TradingPairRules,
  type TransferNetwork,
} from './types'

const TIMEOUT_MS = 8_000
const COIN_NAME_TIMEOUT_MS = 4_000
const EXCHANGES = EXCHANGE_REGISTRY.map((exchange) => exchange.id)
const marketCache = new Map<ExchangeId, { expiresAt: number; markets: ArbitrageMarket[] }>()
const pairMarketCache = new Map<string, { expiresAt: number; markets: ArbitrageMarket[] }>()
let coinNameCache: { expiresAt: number; names: Map<string, string> } | null = null
const feeCache = new Map<string, { expiresAt: number; value: Record<ExchangeId, PublicTradingFee> }>()
const networkCache = new Map<string, { expiresAt: number; value: TransferNetwork[] }>()

type Json = Record<string, any>
type Adapter = {
  markets: (symbol?: string) => Promise<any[]>
  book: (symbol: string) => Promise<Json>
  market: (row: any) => ArbitrageMarket | null
}

function positive(value: unknown): number | null {
  const parsed = value === null || value === undefined || value === '' ? NaN : Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function precisionStep(value: unknown): number | null {
  const raw = value === null || value === undefined || value === '' ? NaN : Number(value)
  if (!Number.isFinite(raw) || raw < 0) return null
  // Some venues return the increment itself (e.g. 0.0001), others return the
  // number of decimal places (e.g. 4). Zero decimal places means a step of 1.
  if (raw === 0) return 1
  if (raw < 1) return raw
  if (Number.isInteger(raw) && raw <= 18) return 10 ** -raw
  return null
}

function pairRules(values: Partial<TradingPairRules>): TradingPairRules {
  return {
    minimumQuantity: values.minimumQuantity ?? null,
    minimumNotional: values.minimumNotional ?? null,
    quantityStep: values.quantityStep ?? null,
    priceTick: values.priceTick ?? null,
  }
}

function binanceRules(row: Json): TradingPairRules {
  const filters = row.filters ?? []
  const lot = filters.find((filter: Json) => filter.filterType === 'LOT_SIZE')
  const notional = filters.find((filter: Json) => filter.filterType === 'NOTIONAL' || filter.filterType === 'MIN_NOTIONAL')
  const price = filters.find((filter: Json) => filter.filterType === 'PRICE_FILTER')
  return pairRules({ minimumQuantity: positive(lot?.minQty), minimumNotional: positive(notional?.minNotional), quantityStep: positive(lot?.stepSize), priceTick: positive(price?.tickSize) })
}

function normalizedMarket(rawSymbol: unknown, rawBase: unknown, rawQuote: unknown, exchange?: ExchangeId, rules?: TradingPairRules): ArbitrageMarket | null {
  const base = String(rawBase ?? '').toUpperCase()
  const quote = String(rawQuote ?? '').toUpperCase()
  if (!base || quote !== 'USDT') return null
  const symbol = normalizeUsdtSymbol(String(rawSymbol ?? '')) ?? normalizeUsdtSymbol(`${base}USDT`)
  return symbol ? { symbol, base, quote: 'USDT', name: getCoinName(base), exchanges: [], ...(rules && exchange ? { rules: { [exchange]: rules } } : {}) } : null
}

async function getJson(url: string): Promise<Json> {
  const response = await fetch(url, { cache: 'no-store', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return await response.json() as Json
}

function marketRows(value: unknown, exchange: string): any[] {
  if (!Array.isArray(value)) throw new Error(`${exchange}: API вернул неполный или некорректный список торговых пар.`)
  return value
}

const adapters: Record<ExchangeId, Adapter> = {
  binance: {
    markets: async (symbol) => { const query = symbol ? `?symbol=${encodeURIComponent(symbol)}` : '?permissions=SPOT'; const p = await getJson(`https://data-api.binance.vision/api/v3/exchangeInfo${query}`); return marketRows(p.symbols, 'Binance') },
    book: async (s) => { const p = await getJson(`https://data-api.binance.vision/api/v3/depth?symbol=${encodeURIComponent(s)}&limit=100`); return p },
    market: (r) => r.status === 'TRADING' && r.isSpotTradingAllowed !== false ? normalizedMarket(r.symbol, r.baseAsset, r.quoteAsset, 'binance', binanceRules(r)) : null,
  },
  bybit: {
    markets: async () => { const p = await getJson('https://api.bybit.com/v5/market/instruments-info?category=spot'); if (p.retCode !== 0) throw new Error(p.retMsg ?? 'Bybit API error'); return marketRows(p.result?.list, 'Bybit') },
    book: async (s) => { const p = await getJson(`https://api.bybit.com/v5/market/orderbook?category=spot&symbol=${encodeURIComponent(s)}&limit=50`); if (p.retCode !== 0) throw new Error(p.retMsg ?? 'Bybit API error'); return { bids: p.result?.b, asks: p.result?.a } },
    market: (r) => r.status === 'Trading' ? normalizedMarket(r.symbol, r.baseCoin, r.quoteCoin, 'bybit', pairRules({ minimumQuantity: null, minimumNotional: positive(r.lotSizeFilter?.minOrderAmt ?? r.lotSizeFilter?.minNotionalValue), quantityStep: positive(r.lotSizeFilter?.qtyStep ?? r.lotSizeFilter?.basePrecision), priceTick: positive(r.priceFilter?.tickSize) })) : null,
  },
  okx: {
    markets: async () => { const p = await getJson('https://www.okx.com/api/v5/public/instruments?instType=SPOT'); if (p.code !== '0') throw new Error(p.msg ?? 'OKX API error'); return marketRows(p.data, 'OKX') },
    book: async (s) => { const p = await getJson(`https://www.okx.com/api/v5/market/books?instId=${encodeURIComponent(`${s.slice(0, -4)}-USDT`)}&sz=50`); if (p.code !== '0') throw new Error(p.msg ?? 'OKX API error'); return p.data?.[0] ?? {} },
    market: (r) => r.state === 'live' ? normalizedMarket(r.instId, r.baseCcy, r.quoteCcy, 'okx', pairRules({ minimumQuantity: positive(r.minSz), quantityStep: positive(r.lotSz), priceTick: positive(r.tickSz) })) : null,
  },
  kucoin: {
    markets: async () => { const p = await getJson('https://api.kucoin.com/api/v2/symbols'); if (p.code !== '200000') throw new Error(p.msg ?? 'KuCoin API error'); return marketRows(p.data, 'KuCoin') },
    book: async (s) => { const p = await getJson(`https://api.kucoin.com/api/v1/market/orderbook/level2_20?symbol=${encodeURIComponent(`${s.slice(0, -4)}-USDT`)}`); if (p.code !== '200000') throw new Error(p.msg ?? 'KuCoin API error'); return p.data ?? {} },
    market: (r) => r.enableTrading === true ? normalizedMarket(r.symbol, r.baseCurrency, r.quoteCurrency, 'kucoin', pairRules({ minimumQuantity: positive(r.baseMinSize), minimumNotional: positive(r.minFunds), quantityStep: positive(r.baseIncrement), priceTick: positive(r.priceIncrement) })) : null,
  },
  gateio: {
    markets: async () => marketRows(await getJson('https://api.gateio.ws/api/v4/spot/currency_pairs'), 'Gate.io'),
    book: async (s) => await getJson(`https://api.gateio.ws/api/v4/spot/order_book?currency_pair=${encodeURIComponent(`${s.slice(0, -4)}_USDT`)}&limit=100`),
    market: (r) => r.trade_status === 'tradable' ? normalizedMarket(r.id, r.base, r.quote, 'gateio', pairRules({ minimumQuantity: positive(r.min_base_amount), minimumNotional: positive(r.min_quote_amount), quantityStep: precisionStep(r.amount_precision), priceTick: precisionStep(r.precision) })) : null,
  },
  bitget: {
    markets: async () => {
      const [symbols, instruments] = await Promise.all([
        getJson('https://api.bitget.com/api/v2/spot/public/symbols'),
        getJson('https://api.bitget.com/api/v3/market/instruments?category=SPOT'),
      ])
      if (symbols.code !== '00000') throw new Error(symbols.msg ?? 'Bitget API error')
      if (instruments.code !== '00000') throw new Error(instruments.msg ?? 'Bitget market rules API error')
      const symbolRows = marketRows(symbols.data, 'Bitget')
      const instrumentRows = marketRows(instruments.data, 'Bitget rules')
      const rules = new Map<string, Json>(instrumentRows.map((row: Json) => [String(row.symbol), row]))
      return symbolRows.map((row: Json) => ({ ...rules.get(row.symbol), ...row, spotRules: rules.get(row.symbol) ?? null }))
    },
    book: async (s) => { const p = await getJson(`https://api.bitget.com/api/v2/spot/market/orderbook?symbol=${encodeURIComponent(s)}&type=step0&limit=100`); if (p.code !== '00000') throw new Error(p.msg ?? 'Bitget API error'); return p.data ?? {} },
    market: (r) => r.status === 'online' ? normalizedMarket(r.symbol, r.baseCoin, r.quoteCoin, 'bitget', pairRules({ minimumQuantity: null, minimumNotional: positive(r.spotRules?.minOrderAmount) ?? positive(r.minTradeUSDT), quantityStep: precisionStep(r.quantityPrecision), priceTick: precisionStep(r.pricePrecision) })) : null,
  },
  mexc: {
    markets: async () => { const p = await getJson('https://api.mexc.com/api/v3/exchangeInfo'); return marketRows(p.symbols, 'MEXC') },
    book: async (s) => await getJson(`https://api.mexc.com/api/v3/depth?symbol=${encodeURIComponent(s)}&limit=100`),
    market: (r) => (r.status === '1' || r.status === 1) && r.isSpotTradingAllowed !== false ? normalizedMarket(r.symbol, r.baseAsset, r.quoteAsset, 'mexc', pairRules({ minimumQuantity: positive(r.baseSizePrecision), minimumNotional: positive(r.quoteAmountPrecision), quantityStep: precisionStep(r.baseAssetPrecision), priceTick: precisionStep(r.quotePrecision) })) : null,
  },
  htx: {
    markets: async () => { const p = await getJson('https://api.huobi.pro/v1/common/symbols'); if (p.status !== 'ok') throw new Error(p['err-msg'] ?? 'HTX API error'); return marketRows(p.data, 'HTX') },
    book: async (s) => { const p = await getJson(`https://api.huobi.pro/market/depth?symbol=${encodeURIComponent(s.toLowerCase())}&type=step0`); if (p.status !== 'ok') throw new Error(p['err-msg'] ?? 'HTX API error'); return p.tick ?? {} },
    market: (r) => r.state === 'online' ? normalizedMarket(r.symbol, r['base-currency'], r['quote-currency'], 'htx', pairRules({ minimumQuantity: positive(r['sell-market-min-order-amt']) ?? positive(r['limit-order-min-order-amt']) ?? positive(r['min-order-amt']), minimumNotional: positive(r['min-order-value']), quantityStep: precisionStep(r['amount-precision']), priceTick: precisionStep(r['price-precision']) })) : null,
  },
  bingx: {
    markets: async () => { const p = await getJson('https://open-api.bingx.com/openApi/spot/v1/common/symbols'); if (p.code !== 0) throw new Error(p.msg ?? 'BingX API error'); return marketRows(p.data?.symbols, 'BingX') },
    book: async (s) => { const p = await getJson(`https://open-api.bingx.com/openApi/spot/v1/market/depth?symbol=${encodeURIComponent(`${s.slice(0, -4)}-USDT`)}&limit=50`); if (p.code !== 0) throw new Error(p.msg ?? 'BingX API error'); return p.data ?? {} },
    market: (r) => Number(r.status) === 1 && Boolean(r.apiStateBuy) && Boolean(r.apiStateSell) ? normalizedMarket(r.symbol, String(r.symbol ?? '').split('-')[0], String(r.symbol ?? '').split('-')[1], 'bingx', pairRules({ minimumQuantity: positive(r.minQty), minimumNotional: positive(r.minNotional), quantityStep: positive(r.stepSize), priceTick: positive(r.tickSize) })) : null,
  },
  cryptocom: {
    markets: async () => { const p = await getJson('https://api.crypto.com/exchange/v1/public/get-instruments'); if (p.code !== 0) throw new Error('Crypto.com API error'); return marketRows(p.result?.data, 'Crypto.com') },
    book: async (s) => { const p = await getJson(`https://api.crypto.com/exchange/v1/public/get-book?instrument_name=${encodeURIComponent(`${s.slice(0, -4)}_USDT`)}&depth=50`); if (p.code !== 0) throw new Error('Crypto.com API error'); return p.result?.data?.[0] ?? {} },
    market: (r) => r.inst_type === 'CCY_PAIR' && r.tradable === true ? normalizedMarket(r.symbol, r.base_ccy, r.quote_ccy, 'cryptocom', pairRules({ minimumQuantity: positive(r.min_quantity) ?? positive(r.qty_tick_size), minimumNotional: positive(r.min_notional), quantityStep: positive(r.qty_tick_size), priceTick: positive(r.price_tick_size) })) : null,
  },
}

async function fetchCoinNames(): Promise<Map<string, string>> {
  if (coinNameCache && coinNameCache.expiresAt > Date.now()) return coinNameCache.names
  try {
    const response = await fetch('https://api.coinpaprika.com/v1/coins', { cache: 'no-store', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(COIN_NAME_TIMEOUT_MS) })
    if (!response.ok) throw new Error('Coin name catalog unavailable')
    const rows = await response.json() as Array<{ symbol?: string; name?: string; rank?: number; is_active?: boolean }>
    const names = new Map<string, string>()
    for (const row of rows.filter((coin) => coin.is_active && coin.symbol && coin.name).sort((a, b) => (a.rank || Number.MAX_SAFE_INTEGER) - (b.rank || Number.MAX_SAFE_INTEGER))) if (!names.has(row.symbol!.toUpperCase())) names.set(row.symbol!.toUpperCase(), row.name!)
    coinNameCache = { names, expiresAt: Date.now() + 24 * 60 * 60_000 }
    return names
  } catch { const names = new Map<string, string>(); coinNameCache = { names, expiresAt: Date.now() + 10 * 60_000 }; return names }
}

function selectedExchanges(ids?: string[]): ExchangeId[] {
  if (!ids) return EXCHANGES
  const enabled = new Set(ids)
  return EXCHANGES.filter((id) => enabled.has(id))
}

async function fetchExchangeMarkets(exchange: ExchangeId, exactSymbol?: string): Promise<ArbitrageMarket[]> {
  // Binance's full Spot catalog is large and may exceed the API timeout. For
  // exact-pair searches use its official symbol-filtered exchangeInfo response.
  const pairKey = exchange === 'binance' && exactSymbol ? `${exchange}:${exactSymbol}` : null
  if (pairKey) {
    const cachedPair = pairMarketCache.get(pairKey)
    if (cachedPair && cachedPair.expiresAt > Date.now()) return cachedPair.markets
  } else {
    const cached = marketCache.get(exchange)
    if (cached && cached.expiresAt > Date.now()) return cached.markets
  }
  const adapter = adapters[exchange]
  const rows = await adapter.markets(pairKey ? exactSymbol : undefined)
  const markets = rows.flatMap((row) => { const market = adapter.market(row); return market ? [{ ...market, exchanges: [exchange] }] : [] })
  if (pairKey) pairMarketCache.set(pairKey, { markets, expiresAt: Date.now() + 30 * 60_000 })
  else marketCache.set(exchange, { markets, expiresAt: Date.now() + 30 * 60_000 })
  return markets
}

export async function searchArbitrageMarkets(query: string, enabledExchanges?: string[]): Promise<{ markets: ArbitrageMarket[]; sources: Record<ExchangeId, string | null> }> {
  const exchanges = selectedExchanges(enabledExchanges)
  const exactSymbol = normalizeUsdtSymbol(query)
  const settled = await Promise.allSettled(exchanges.map(async (exchange) => [exchange, await fetchExchangeMarkets(exchange, exactSymbol ?? undefined)] as const))
  const sources: Record<ExchangeId, string | null> = Object.fromEntries(EXCHANGES.map((exchange) => [exchange, exchanges.includes(exchange) ? null : 'Отключена пользователем']))
  const merged = new Map<string, ArbitrageMarket>()
  settled.forEach((result, index) => {
    const exchange = exchanges[index]
    if (result.status === 'rejected') { sources[exchange] = result.reason instanceof Error ? result.reason.message : 'Нет соединения с API'; return }
    for (const market of result.value[1]) {
      const current = merged.get(market.symbol)
      if (current) {
        current.exchanges.push(exchange)
        current.rules = { ...current.rules, ...market.rules }
      } else merged.set(market.symbol, { ...market, exchanges: [exchange] })
    }
  })
  const normalized = query.trim().toLowerCase().replace(/\s+/g, '')
  const all = [...merged.values()]
  let markets = all.filter((m) => !normalized || m.symbol.toLowerCase().includes(normalized) || m.base.toLowerCase().includes(normalized) || m.name.toLowerCase().replace(/\s+/g, '').includes(normalized))
  if (normalized && !markets.length && !/^[a-z0-9]{2,16}usdt$/.test(normalized)) {
    const names = await fetchCoinNames()
    markets = all.map((m) => ({ ...m, name: names.get(m.base) ?? m.name })).filter((m) => m.name.toLowerCase().replace(/\s+/g, '').includes(normalized))
  }
  return { markets: markets.sort((a, b) => b.exchanges.length - a.exchanges.length || a.base.localeCompare(b.base)).slice(0, 80), sources }
}

async function fetchOrderBook(exchange: ExchangeId, symbol: string): Promise<ExchangeOrderBook> {
  const raw = await adapters[exchange].book(symbol)
  if (!Array.isArray(raw.bids) || !Array.isArray(raw.asks)) throw new Error(`${exchange}: API вернул неполные или некорректные данные стакана.`)
  const bids = parseLevels(raw.bids).sort((a, b) => b.price - a.price)
  const asks = parseLevels(raw.asks).sort((a, b) => a.price - b.price)
  if (!bids.length || !asks.length) throw new Error('Пустой стакан')
  return { exchange, symbol, bids, asks, updatedAt: Date.now() }
}

export async function fetchArbitrageBooks(symbol: string, enabledExchanges?: string[]): Promise<ArbitrageQuoteSnapshot> {
  const normalized = normalizeUsdtSymbol(symbol)
  if (!normalized) throw new Error('Некорректный тикер. Используйте пару к USDT.')
  const exchanges = selectedExchanges(enabledExchanges)
  const [marketResult, booksResult] = await Promise.all([
    searchArbitrageMarkets(normalized, exchanges),
    Promise.allSettled(exchanges.map((exchange) => fetchOrderBook(exchange, normalized))),
  ])
  const market = marketResult.markets.find((item) => item.symbol === normalized)
  if (!market) throw new Error(`Пара ${normalized} не найдена на подключённых биржах.`)
  const books = exchanges.map((exchange, index) => {
    if (!market.exchanges.includes(exchange)) return { exchange, symbol: normalized, bids: [], asks: [], updatedAt: Date.now(), error: marketResult.sources[exchange] ?? 'Пара не торгуется на этой бирже.' }
    const result = booksResult[index]
    return result.status === 'fulfilled' ? { ...result.value, rules: market.rules?.[exchange] } : { exchange, symbol: normalized, bids: [], asks: [], updatedAt: Date.now(), error: result.reason instanceof Error ? result.reason.message : 'Ошибка запроса' }
  })
  return { books, supportedExchanges: market.exchanges, sources: marketResult.sources }
}

function apiRateToPercent(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null
  const rate = Number(value)
  // A negative maker rate is a valid rebate on some products. Preserve the
  // API value rather than silently treating it as unknown or changing it.
  return Number.isFinite(rate) ? rate * 100 : null
}

function feeStatus(exchange: ExchangeId): PublicTradingFee {
  const accountReasons: Record<string, string> = {
    binance: 'Персональная комиссия пары доступна через подписанный Account Commission endpoint; подключение API-ключа пока не настроено.',
    bybit: 'GET /v5/account/fee-rate требует подписанные заголовки API-ключа аккаунта.',
    okx: 'GET /api/v5/account/trade-fee — приватный endpoint; требуется API-ключ аккаунта.',
    kucoin: 'GET /api/v1/trade-fees возвращает фактическую ставку пары только с подписанным API-ключом аккаунта.',
    gateio: 'Точная комиссия аккаунта доступна через приватный fee endpoint Gate; требуется API-ключ.',
    htx: 'GET /v2/reference/transact-fee-rate требует ключ с Read-разрешением.',
    bingx: 'GET /openApi/spot/v1/user/commissionRate возвращает персональную ставку пары и требует подписанный API-ключ.',
    cryptocom: 'private/get-instrument-fee-rate возвращает ставку выбранной пары и требует подписанную авторизацию.',
  }
  if (accountReasons[exchange]) return {
    makerPercent: null, takerPercent: null, source: 'unknown', scope: 'account', status: 'auth_required',
    reason: accountReasons[exchange], retryable: false, updatedAt: null,
  }
  return {
    makerPercent: null, takerPercent: null, source: 'unknown', scope: 'unknown',
    status: 'public_api_unavailable',
    reason: 'Публичный Spot API не предоставляет подтверждённую ставку Maker/Taker для этой пары. Введите ставку аккаунта вручную; значение не предполагается.',
    retryable: false, updatedAt: null,
  }
}

async function getFeeJsonWithRetry(url: string): Promise<Json> {
  let lastError: unknown
  for (let attempt = 0; attempt < 2; attempt++) {
    try { return await getJson(url) }
    catch (error) {
      lastError = error
      const message = error instanceof Error ? error.message : String(error)
      const retryable = /HTTP (429|5\d\d)|timed? ?out|timeout|fetch failed|network|econn|socket/i.test(message)
      if (!retryable || attempt === 1) break
      await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)))
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError ?? 'Ошибка API'))
}

function publicFeeReport(maker: unknown, taker: unknown, source: string, updatedAt = Date.now()): PublicTradingFee {
  const makerPercent = apiRateToPercent(maker)
  const takerPercent = apiRateToPercent(taker)
  const complete = makerPercent !== null && takerPercent !== null
  return {
    makerPercent, takerPercent, source: 'public_api', scope: 'symbol_default',
    status: complete ? 'available' : 'partial',
    reason: complete ? `Публичная базовая ставка из ${source}; индивидуальные тарифы и скидки аккаунта могут отличаться.` : `API ${source} вернул только часть полей комиссии.`,
    retryable: !complete, updatedAt,
  }
}

function publishedFeeReport(makerPercent: number, takerPercent: number, tier: string, sourceUrl: string, feeCurrencies: Pick<PublicTradingFee, 'feeCurrencyBuy' | 'feeCurrencySell'> = {}): PublicTradingFee {
  return {
    makerPercent, takerPercent, source: 'public_api', scope: 'symbol_default', status: 'available',
    ...feeCurrencies,
    reason: `Опубликованный базовый тариф ${tier} (не персональный тариф аккаунта); возможны региональные и парные исключения. Источник: ${sourceUrl}`,
    retryable: false, updatedAt: Date.now(),
  }
}

/** Future account-specific adapters must keep API secrets server-side and return this same provenance shape. */
export interface AuthenticatedFeeProvider {
  exchange: ExchangeId
  getFee(symbol: string): Promise<PublicTradingFee>
}

export async function fetchPublicTradingFees(symbol: string, _enabledExchanges?: string[]): Promise<Record<ExchangeId, PublicTradingFee>> {
  const normalized = normalizeUsdtSymbol(symbol)
  if (!normalized) return Object.fromEntries(EXCHANGES.map((id) => [id, { ...feeStatus(id), status: 'pair_not_found', reason: 'Некорректный тикер торговой пары.' }]))
  const cacheKey = normalized
  const cached = feeCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) return cached.value
  const result = Object.fromEntries(EXCHANGES.map((id) => [id, feeStatus(id)])) as Record<ExchangeId, PublicTradingFee>
  // Public schedules are clearly marked as non-account defaults. A fresh
  // private account rate later takes precedence in the mobile client.
  result.binance = publishedFeeReport(0.1, 0.1, 'Binance Regular User', 'https://www.binance.com/en/fee/trading')
  result.bybit = publishedFeeReport(0.1, 0.1, 'Bybit non-VIP Spot', 'https://www.bybit.com/en/help-center/article/Bybit-Spot-Fees-Explained', { feeCurrencyBuy: 'base', feeCurrencySell: 'quote' })
  result.okx = publishedFeeReport(0.08, 0.1, 'OKX EEA Regular Standard pair', 'https://www.okx.com/en-eu/fees')
  result.kucoin = publishedFeeReport(0.1, 0.1, 'KuCoin standard Spot baseline', 'https://www.kucoin.com/support/360015188494')
  result.gateio = publishedFeeReport(0.1, 0.1, 'Gate VIP0 standard Spot', 'https://www.gate.com/en/fee')
  result.bingx = publishedFeeReport(0.1, 0.1, 'BingX standard Spot from-rate', 'https://bingx.com/en/learn/article/crypto-trading-bingx-fees')
  result.cryptocom = publishedFeeReport(0.25, 0.5, 'Crypto.com Exchange Level 1 without CRO balance', 'https://crypto.com/exchange/document/fees-limits?tab=2')
  const requests: Promise<void>[] = []
  requests.push((async () => {
    try {
    const payload = await getFeeJsonWithRetry(`https://api.mexc.com/api/v3/exchangeInfo?symbol=${encodeURIComponent(normalized)}`)
    const row = marketRows(payload.symbols, 'MEXC fees').find((item: Json) => item.symbol === normalized)
    result.mexc = row ? publicFeeReport(row.makerCommission, row.takerCommission, 'GET /api/v3/exchangeInfo', Number(payload.serverTime) || Date.now()) : { ...feeStatus('mexc'), status: 'pair_not_found', reason: `Пара ${normalized} не найдена в публичном каталоге MEXC.` }
    } catch (error) { result.mexc = { ...feeStatus('mexc'), status: 'api_error', reason: `MEXC: ${error instanceof Error ? error.message : 'ошибка API'} (повтор запроса не помог).`, retryable: true, updatedAt: Date.now() } }
  })())
  requests.push((async () => {
    try {
    const payload = await getFeeJsonWithRetry(`https://api.bitget.com/api/v2/spot/public/symbols?symbol=${encodeURIComponent(normalized)}`)
    if (payload.code !== '00000') throw new Error(payload.msg ?? 'Bitget fee API error')
    const row = marketRows(payload.data, 'Bitget fees').find((item: Json) => item.symbol === normalized)
    result.bitget = row ? publicFeeReport(row.makerFeeRate, row.takerFeeRate, 'GET /api/v2/spot/public/symbols', Number(payload.requestTime) || Date.now()) : { ...feeStatus('bitget'), status: 'pair_not_found', reason: `Пара ${normalized} не найдена в публичном каталоге Bitget.` }
    } catch (error) { result.bitget = { ...feeStatus('bitget'), status: 'api_error', reason: `Bitget: ${error instanceof Error ? error.message : 'ошибка API'} (повтор запроса не помог).`, retryable: true, updatedAt: Date.now() } }
  })())
  await Promise.all(requests)
  const hasError = Object.values(result).some((fee) => fee.status === 'api_error')
  feeCache.set(cacheKey, { value: result, expiresAt: Date.now() + (hasError ? 30_000 : 5 * 60_000) })
  return result
}

function canonicalNetwork(raw: unknown): string {
  const value = String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  const aliases: Record<string, string> = {
    ERC20: 'ETH', ETHEREUM: 'ETH', ETH: 'ETH', TRC20: 'TRON', TRX: 'TRON', TRON: 'TRON',
    BEP20: 'BSC', BSC: 'BSC', BNBSMARTCHAIN: 'BSC', SOLANA: 'SOL', SOL: 'SOL',
    ARBITRUMONE: 'ARBITRUM', ARB: 'ARBITRUM', ARBITRUM: 'ARBITRUM', OPTIMISM: 'OPTIMISM', OP: 'OPTIMISM',
    POLYGON: 'POLYGON', MATIC: 'POLYGON', AVAXC: 'AVAXC', AVALANCHECCHAIN: 'AVAXC',
  }
  return aliases[value] ?? value
}

async function fetchBitgetNetworks(base: string): Promise<TransferNetwork[]> {
  const payload = await getJson(`https://api.bitget.com/api/v2/spot/public/coins?coin=${encodeURIComponent(base)}`)
  if (payload.code !== '00000') throw new Error(payload.msg ?? 'Bitget network API error')
  const coin = (payload.data ?? []).find((item: Json) => String(item.coin).toUpperCase() === base.toUpperCase())
  return (coin?.chains ?? []).map((chain: Json) => ({
    exchange: 'bitget',
    id: canonicalNetwork(chain.chain), name: String(chain.chain ?? ''),
    withdrawEnabled: String(chain.withdrawable).toLowerCase() === 'true',
    depositEnabled: String(chain.rechargeable).toLowerCase() === 'true',
    withdrawalFeeCoin: chain.withdrawFee === undefined || chain.withdrawFee === '' ? null : Number(chain.withdrawFee),
    minimumWithdrawalFeeCoin: null,
    withdrawalFeeRate: chain.extraWithdrawFee === undefined || chain.extraWithdrawFee === '' ? null : Number(chain.extraWithdrawFee),
    minimumWithdrawalAmountCoin: chain.minWithdrawAmount === undefined ? null : Number(chain.minWithdrawAmount),
    minimumDepositAmountCoin: chain.minDepositAmount === undefined ? null : Number(chain.minDepositAmount),
    memoRequired: String(chain.needTag).toLowerCase() === 'true',
    feeSource: chain.withdrawFee === undefined || chain.withdrawFee === '' ? (Number(chain.extraWithdrawFee) > 0 ? 'exchange_api' : 'unknown') : 'exchange_api',
  }))
}

async function fetchKucoinNetworks(base: string): Promise<TransferNetwork[]> {
  const payload = await getJson(`https://api.kucoin.com/api/v3/currencies/${encodeURIComponent(base)}`)
  if (payload.code !== '200000') throw new Error(payload.msg ?? 'KuCoin network API error')
  return (payload.data?.chains ?? []).map((chain: Json) => ({
    exchange: 'kucoin',
    id: canonicalNetwork(chain.chainName ?? chain.chainId), name: String(chain.chainName ?? chain.chainId ?? ''),
    withdrawEnabled: chain.isWithdrawEnabled === true,
    depositEnabled: chain.isDepositEnabled === true,
    withdrawalFeeCoin: null,
    minimumWithdrawalFeeCoin: chain.withdrawalMinFee === undefined && chain.withdrawMinFee === undefined ? null : Number(chain.withdrawalMinFee ?? chain.withdrawMinFee),
    withdrawalFeeRate: chain.withdrawFeeRate === undefined ? null : Number(chain.withdrawFeeRate),
    minimumWithdrawalAmountCoin: chain.withdrawalMinSize === undefined && chain.withdrawMinSize === undefined ? null : Number(chain.withdrawalMinSize ?? chain.withdrawMinSize),
    minimumDepositAmountCoin: chain.depositMinSize === undefined ? null : Number(chain.depositMinSize),
    memoRequired: chain.needTag === true,
    feeSource: chain.withdrawalMinFee === undefined && chain.withdrawMinFee === undefined && chain.withdrawFeeRate === undefined ? 'unknown' : 'exchange_api',
  }))
}

export async function fetchPublicTransferNetworks(base: string, enabledExchanges?: string[]): Promise<TransferNetwork[]> {
  const normalizedBase = base.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20)
  if (!normalizedBase) return []
  const enabled = selectedExchanges(enabledExchanges)
  const cacheKey = `${normalizedBase}:${enabled.filter((id) => id === 'bitget' || id === 'kucoin').sort().join(',')}`
  const cached = networkCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) return cached.value
  const requests: Promise<TransferNetwork[]>[] = []
  if (enabled.includes('bitget')) requests.push(fetchBitgetNetworks(normalizedBase))
  if (enabled.includes('kucoin')) requests.push(fetchKucoinNetworks(normalizedBase))
  const settled = await Promise.allSettled(requests)
  const networks = settled.flatMap((result) => result.status === 'fulfilled' ? result.value : [])
  networkCache.set(cacheKey, { value: networks, expiresAt: Date.now() + 5 * 60_000 })
  return networks
}

export async function fetchArbitrageCostData(symbol: string, enabledExchanges?: string[]): Promise<{
  tradingFees: Record<ExchangeId, PublicTradingFee>
  transferNetworks: TransferNetwork[]
}> {
  const normalized = normalizeUsdtSymbol(symbol)
  if (!normalized) throw new Error('Некорректный тикер. Используйте пару к USDT.')
  const tradingFees = await fetchPublicTradingFees(normalized, enabledExchanges)
  const transferNetworks = await fetchPublicTransferNetworks(normalized.replace(/USDT$/, ''), enabledExchanges)
  return { tradingFees, transferNetworks }
}
