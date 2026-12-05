import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Activity, Bell, BellOff, ChevronRight, RefreshCw, Search, Settings2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { getCoinName, quoteIsFresh, EXCHANGES, EXCHANGE_NAMES, DEFAULT_FEE_CONFIG, type ArbitrageMarket, type ArbitrageQuoteSnapshot, type ExchangeFeeConfig, type ExchangeId, type ExchangeOrderBook, type PublicTradingFee, type TransferNetwork } from '@/lib/arbitrage/types'
import { ArbitrageKeyManager } from './arbitrage-key-manager'
import { getJson, isNativeApiClient } from './api'
import { bookSideDepth, calculateOpportunities, type ArbitrageOpportunity } from './arbitrage-math'

type MarketResponse = { ok: true; markets: ArbitrageMarket[]; sources: Record<ExchangeId, string | null> }
type QuoteResponse = { ok: true; updatedAt: number } & ArbitrageQuoteSnapshot
type CostResponse = { ok: true; tradingFees: Record<ExchangeId, PublicTradingFee>; accountTradingFees?: Partial<Record<ExchangeId, PublicTradingFee>>; transferNetworks: TransferNetwork[] }
type AccountSettings = Record<'Binance' | 'Bybit' | 'OKX', { buy: number | null; sell: number | null }>
type PriceHistory = { at: number; prices: Partial<Record<ExchangeId, number>> }
type FullscreenDetail = { kind: 'exchange'; id: ExchangeId } | { kind: 'opportunity'; item: ArbitrageOpportunity }
const PALETTE = ['#f0b90b', '#f7a600', '#b8c4d6', '#25c7a5', '#18a5e5', '#00a99d', '#8b5cf6', '#2dd4bf', '#ff6b6b', '#06b6d4']
const LINE_COLORS = Object.fromEntries(EXCHANGES.map((item, i) => [item.id, PALETTE[i % PALETTE.length]])) as Record<ExchangeId, string>
const MIN_ALERT_PERCENT = 1
const FEE_MAX_AGE_MS = 15 * 60_000
const STORAGE_EXCHANGES = 'ai-crypto-arbitrage-exchanges'
const STORAGE_FEES = 'ai-crypto-arbitrage-fees'
const STORAGE_FEES_BACKUP = `${STORAGE_FEES}.pre-account-sync-v1`

function readStorage<T>(key: string, fallback: T): T {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) as T : fallback } catch { return fallback }
}
function money(value: number, digits = 2): string { return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: digits, minimumFractionDigits: digits }).format(value) }
function tokenPrice(value: number): string { return money(value, value >= 100 ? 2 : value >= 1 ? 4 : value >= 0.01 ? 6 : 8) }
function tokenQuantity(value: number): string {
  if (value !== 0 && Math.abs(value) < 1e-10) return value.toExponential(3)
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 12 }).format(value)
}
function depthValue(value: number): string {
  if (value !== 0 && Math.abs(value) < 1e-10) return `${value.toExponential(3)} USDT`
  const digits = value >= 1 ? 2 : Math.min(10, Math.max(2, Math.ceil(-Math.log10(Math.abs(value))) + 2))
  return money(value, digits)
}
function percentText(value: number | null | undefined): string {
  return value == null ? 'Неизвестно' : value.toFixed(6) + '%'
}
function feeSourceText(source: ExchangeFeeConfig['makerSource']): string {
  if (source === 'user') return 'Введено вручную'
  if (source === 'account_api') return 'Персональный тариф аккаунта'
  if (source === 'exchange_api') return 'Публичный тариф биржи'
  return 'Источник тарифа неизвестен'
}

function readManualFees(): Record<ExchangeId, ExchangeFeeConfig> {
  const stored = readStorage<Record<string, Partial<ExchangeFeeConfig> & { source?: string }>>(STORAGE_FEES, {})
  return Object.fromEntries(EXCHANGES.map(({ id }) => {
    const row = stored[id]
    const legacyMakerUser = row?.makerSource === 'user' && Number.isFinite(row.makerPercent)
    const legacyTakerUser = (row?.takerSource === 'user' || row?.source === 'user') && Number.isFinite(row.takerPercent)
    const makerBuyPercent = row?.makerSource === 'user' && Number.isFinite(row.makerBuyPercent)
      ? row.makerBuyPercent!
      : legacyMakerUser ? row!.makerPercent! : null
    const makerSellPercent = row?.makerSource === 'user' && Number.isFinite(row.makerSellPercent)
      ? row.makerSellPercent!
      : legacyMakerUser ? row!.makerPercent! : null
    const takerBuyPercent = (row?.takerSource === 'user' || row?.source === 'user') && Number.isFinite(row.takerBuyPercent)
      ? row.takerBuyPercent!
      : legacyTakerUser ? row!.takerPercent! : null
    const takerSellPercent = (row?.takerSource === 'user' || row?.source === 'user') && Number.isFinite(row.takerSellPercent)
      ? row.takerSellPercent!
      : legacyTakerUser ? row!.takerPercent! : null
    return [id, {
      makerPercent: null,
      takerPercent: null,
      makerBuyPercent,
      makerSellPercent,
      takerBuyPercent,
      takerSellPercent,
      makerSource: makerBuyPercent !== null || makerSellPercent !== null ? 'user' : 'unknown',
      takerSource: takerBuyPercent !== null || takerSellPercent !== null ? 'user' : 'unknown',
    }]
  })) as Record<ExchangeId, ExchangeFeeConfig>
}

function RelativePriceChart({ history, enabled }: { history: PriceHistory[]; enabled: ExchangeId[] }) {
  const lines = useMemo(() => {
    const series = enabled.flatMap((exchange) => {
    const values = history.flatMap((item) => item.prices[exchange] === undefined ? [] : [item.prices[exchange]!])
    if (values.length < 2 || values[0] <= 0) return []
    return [{ exchange, changes: values.map((price) => (price / values[0] - 1) * 100) }]
    })
    const low = Math.min(0, ...series.flatMap((line) => line.changes))
    const high = Math.max(0, ...series.flatMap((line) => line.changes))
    const range = Math.max(high - low, 0.01)
    return series.map(({ exchange, changes }) => ({ exchange, points: changes.map((value, index) => `${(index / (changes.length - 1)) * 300 + 10},${105 - ((value - low) / range) * 90}`).join(' ') }))
  }, [history, enabled])
  if (!lines.length) return <div className="arb-chart-empty">Собираем снимки цен для сравнительного графика…</div>
  return <div className="arb-chart-wrap"><svg className="arb-chart" viewBox="0 0 320 120" role="img" aria-label="Сравнительная динамика цен"><line x1="10" x2="310" y1="60" y2="60" className="arb-chart-zero" />{[25, 60, 95].map((y) => <line key={y} x1="10" x2="310" y1={y} y2={y} className="arb-chart-grid" />)}{lines.map(({ exchange, points }) => <polyline key={exchange} points={points} fill="none" stroke={LINE_COLORS[exchange]} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />)}</svg><div className="arb-chart-legend">{lines.map(({ exchange }) => <span key={exchange}><i style={{ backgroundColor: LINE_COLORS[exchange] }} />{EXCHANGE_NAMES[exchange]}</span>)}</div><div className="arb-chart-note">Изменение от первого снимка · {history.length > 1 ? `${Math.round((history[history.length - 1].at - history[0].at) / 60_000)} мин наблюдения` : 'меньше минуты наблюдения'}</div></div>
}

export function ArbitrageSection() {
  const allIds = EXCHANGES.map((item) => item.id)
  const [enabled, setEnabled] = useState<ExchangeId[]>(() => { const saved = readStorage<unknown>(STORAGE_EXCHANGES, allIds); return Array.isArray(saved) ? allIds.filter((id) => saved.includes(id)) : allIds })
  const [fees, setFees] = useState<Record<ExchangeId, ExchangeFeeConfig>>(readManualFees)
  const [accountSettingsReady, setAccountSettingsReady] = useState(false)
  const [publicFees, setPublicFees] = useState<Partial<Record<ExchangeId, PublicTradingFee>>>({})
  const [accountFees, setAccountFees] = useState<Partial<Record<ExchangeId, PublicTradingFee>>>({})
  const [feeDataSymbol, setFeeDataSymbol] = useState<string | null>(null)
  const [clockNow, setClockNow] = useState<number | null>(null)
  const [transferNetworks, setTransferNetworks] = useState<TransferNetwork[]>([])
  const [costsError, setCostsError] = useState<string | null>(null)
  const [accountFeesError, setAccountFeesError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [markets, setMarkets] = useState<ArbitrageMarket[]>([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [sources, setSources] = useState<Record<ExchangeId, string | null> | null>(null)
  const [symbol, setSymbol] = useState('BTCUSDT')
  const [selectedMarket, setSelectedMarket] = useState<ArbitrageMarket | null>(null)
  const [books, setBooks] = useState<ExchangeOrderBook[]>([])
  const [supported, setSupported] = useState<ExchangeId[]>([])
  const [updatedAt, setUpdatedAt] = useState<number | null>(null)
  const [quoteError, setQuoteError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [notional, setNotional] = useState('100')
  const [minimumNetPercent, setMinimumNetPercent] = useState('0')
  const [includeUnknownOpportunities, setIncludeUnknownOpportunities] = useState(true)
  const [customAmount, setCustomAmount] = useState(false)
  const [transferMode, setTransferMode] = useState<'prefunded' | 'onchain'>('prefunded')
  const [networkId, setNetworkId] = useState('')
  const [manualNetworkName, setManualNetworkName] = useState('')
  const [manualWithdrawalFee, setManualWithdrawalFee] = useState('')
  const [manualNetworkConfirmed, setManualNetworkConfirmed] = useState(false)
  const [buyFeeMode, setBuyFeeMode] = useState<'maker' | 'taker'>('taker')
  const [sellFeeMode, setSellFeeMode] = useState<'maker' | 'taker'>('taker')
  const [showFees, setShowFees] = useState(false)
  const [showExchanges, setShowExchanges] = useState(false)
  const [alertsEnabled, setAlertsEnabled] = useState(true)
  const [history, setHistory] = useState<PriceHistory[]>([])
  const [fullscreenDetail, setFullscreenDetail] = useState<FullscreenDetail | null>(null)
  const notifiedOpportunity = useRef<string | null>(null)
  const queryController = useRef<AbortController | null>(null)
  const quoteController = useRef<AbortController | null>(null)
  const enabledParam = enabled.join(',')
  const selectedNetworkId = networkId === 'MANUAL' ? manualNetworkName.trim().toUpperCase() : networkId
  const feeNow = clockNow ?? 0

  useEffect(() => {
    const timeout = window.setTimeout(() => setClockNow(Date.now()), 0)
    const interval = window.setInterval(() => setClockNow(Date.now()), 60_000)
    return () => { window.clearTimeout(timeout); window.clearInterval(interval) }
  }, [])

  const effectiveFees = useMemo(() => Object.fromEntries(EXCHANGES.map(({ id }) => {
    const manual = fees[id] ?? DEFAULT_FEE_CONFIG[id]
    const account = feeDataSymbol === symbol ? accountFees[id] : undefined
    const usableAccount = account && (account.status === 'available' || account.status === 'partial') && account.updatedAt !== null && feeNow > 0 && feeNow - account.updatedAt <= FEE_MAX_AGE_MS ? account : null
    const publicReport = feeDataSymbol === symbol ? publicFees[id] : undefined
    const usablePublic = publicReport?.updatedAt !== null && publicReport?.updatedAt !== undefined && feeNow > 0 && feeNow - publicReport.updatedAt <= FEE_MAX_AGE_MS ? publicReport : null
    const resolveRate = (mode: 'maker' | 'taker', side: 'Buy' | 'Sell') => {
      const field = `${mode}${side}Percent` as 'makerBuyPercent' | 'makerSellPercent' | 'takerBuyPercent' | 'takerSellPercent'
      const manualRate = manual[field] ?? (manual[`${mode}Source`] === 'user' ? manual[`${mode}Percent`] : null)
      const accountRate = usableAccount?.[field] ?? usableAccount?.[`${mode}Percent`]
      const publicRate = usablePublic?.[field] ?? usablePublic?.[`${mode}Percent`]
      return manualRate ?? accountRate ?? publicRate ?? null
    }
    const resolveCurrency = (side: 'Buy' | 'Sell') => {
      const property = side === 'Buy' ? 'feeCurrencyBuy' : 'feeCurrencySell'
      const manualCurrency = manual[property] ?? manual.feeCurrency
      if (manualCurrency) return manualCurrency
      if (manual.makerSource === 'user' || manual.takerSource === 'user') return 'unknown'
      return usableAccount?.[property] ?? usablePublic?.[property] ?? usableAccount?.feeCurrency ?? usablePublic?.feeCurrency ?? 'unknown'
    }
    const hasAccountMaker = usableAccount?.makerBuyPercent != null || usableAccount?.makerSellPercent != null || usableAccount?.makerPercent != null
    const hasAccountTaker = usableAccount?.takerBuyPercent != null || usableAccount?.takerSellPercent != null || usableAccount?.takerPercent != null
    const hasPublicMaker = usablePublic?.makerBuyPercent != null || usablePublic?.makerSellPercent != null || usablePublic?.makerPercent != null
    const hasPublicTaker = usablePublic?.takerBuyPercent != null || usablePublic?.takerSellPercent != null || usablePublic?.takerPercent != null
    const makerSource = manual.makerSource === 'user' ? 'user' : hasAccountMaker ? 'account_api' : hasPublicMaker ? 'exchange_api' : 'unknown'
    const takerSource = manual.takerSource === 'user' ? 'user' : hasAccountTaker ? 'account_api' : hasPublicTaker ? 'exchange_api' : 'unknown'
    return [id, {
      makerPercent: manual.makerSource === 'user' ? manual.makerPercent : usableAccount?.makerPercent ?? usablePublic?.makerPercent ?? null,
      takerPercent: manual.takerSource === 'user' ? manual.takerPercent : usableAccount?.takerPercent ?? usablePublic?.takerPercent ?? null,
      makerBuyPercent: resolveRate('maker', 'Buy'),
      takerBuyPercent: resolveRate('taker', 'Buy'),
      makerSellPercent: resolveRate('maker', 'Sell'),
      takerSellPercent: resolveRate('taker', 'Sell'),
      feeCurrencyBuy: resolveCurrency('Buy'),
      feeCurrencySell: resolveCurrency('Sell'),
      makerSource, takerSource,
    }]
  })) as Record<ExchangeId, ExchangeFeeConfig>, [fees, publicFees, accountFees, feeDataSymbol, feeNow, symbol])

  useEffect(() => { localStorage.setItem(STORAGE_EXCHANGES, JSON.stringify(enabled)) }, [enabled])
  useEffect(() => { localStorage.setItem(STORAGE_FEES, JSON.stringify(fees)) }, [fees])
  useEffect(() => {
    const controller = new AbortController()
    const sync = async () => {
      try {
        const remote = await getJson<{ settings: AccountSettings | null }>('/api/arbitrage/user-settings', { signal: controller.signal })
        if (controller.signal.aborted) return
        if (!remote.settings) {
          const settings: AccountSettings = {
            Binance: { buy: fees.binance.takerBuyPercent ?? null, sell: fees.binance.takerSellPercent ?? null },
            Bybit: { buy: fees.bybit.takerBuyPercent ?? null, sell: fees.bybit.takerSellPercent ?? null },
            OKX: { buy: fees.okx.takerBuyPercent ?? null, sell: fees.okx.takerSellPercent ?? null },
          }
          await getJson('/api/arbitrage/user-settings', { method: 'POST', body: settings, signal: controller.signal })
        } else {
          const localRaw = localStorage.getItem(STORAGE_FEES)
          if (localRaw && localStorage.getItem(STORAGE_FEES_BACKUP) === null) localStorage.setItem(STORAGE_FEES_BACKUP, localRaw)
          setFees((current) => ({
            ...current,
            binance: { ...current.binance, ...(remote.settings!.Binance.buy !== null ? { takerBuyPercent: remote.settings!.Binance.buy, takerSource: 'user' as const } : {}), ...(remote.settings!.Binance.sell !== null ? { takerSellPercent: remote.settings!.Binance.sell, takerSource: 'user' as const } : {}) },
            bybit: { ...current.bybit, ...(remote.settings!.Bybit.buy !== null ? { takerBuyPercent: remote.settings!.Bybit.buy, takerSource: 'user' as const } : {}), ...(remote.settings!.Bybit.sell !== null ? { takerSellPercent: remote.settings!.Bybit.sell, takerSource: 'user' as const } : {}) },
            okx: { ...current.okx, ...(remote.settings!.OKX.buy !== null ? { takerBuyPercent: remote.settings!.OKX.buy, takerSource: 'user' as const } : {}), ...(remote.settings!.OKX.sell !== null ? { takerSellPercent: remote.settings!.OKX.sell, takerSource: 'user' as const } : {}) },
          }))
        }
        setAccountSettingsReady(true)
      } catch {
        // Guest mode remains local-only; the existing public arbitrage flow is unaffected.
      }
    }
    void sync()
    return () => controller.abort()
  }, [])
  useEffect(() => {
    if (!accountSettingsReady) return
    const settings: AccountSettings = {
      Binance: { buy: fees.binance.takerBuyPercent ?? null, sell: fees.binance.takerSellPercent ?? null },
      Bybit: { buy: fees.bybit.takerBuyPercent ?? null, sell: fees.bybit.takerSellPercent ?? null },
      OKX: { buy: fees.okx.takerBuyPercent ?? null, sell: fees.okx.takerSellPercent ?? null },
    }
    const timer = window.setTimeout(() => { void getJson('/api/arbitrage/user-settings', { method: 'POST', body: settings }).catch(() => undefined) }, 500)
    return () => window.clearTimeout(timer)
  }, [fees, accountSettingsReady])
  useEffect(() => {
    if (!enabled.length) return
    // Reports stay keyed to the pair they belong to so previous-symbol rates
    // are ignored immediately without a synchronous state update in the effect.
    const controller = new AbortController()
    const path = `/api/arbitrage/costs?symbol=${encodeURIComponent(symbol)}&exchanges=${encodeURIComponent(enabledParam)}`
    const refresh = async () => {
      try {
        const payload = await getJson<CostResponse>(path, { signal: controller.signal, timeoutMs: 25_000 })
        setPublicFees(payload.tradingFees ?? {})
        setFeeDataSymbol(symbol)
        setTransferNetworks(payload.transferNetworks ?? [])
        setCostsError(null)

        try {
          const personal = await getJson<CostResponse>('/api/arbitrage/costs', {
            method: 'POST',
            body: { symbol, exchanges: enabled },
            signal: controller.signal,
            timeoutMs: 25_000,
          })
          if (controller.signal.aborted) return
          setAccountFees(personal.accountTradingFees ?? {})
          setAccountFeesError(null)
        } catch (error) {
          if (controller.signal.aborted) return
          // A personal endpoint failure must not discard valid public rates.
          setAccountFees({})
          setAccountFeesError(error instanceof Error ? error.message : 'Не удалось получить персональные комиссии')
        }
      } catch (error) {
        if (controller.signal.aborted) return
        setPublicFees({}); setAccountFees({}); setFeeDataSymbol(symbol); setCostsError(error instanceof Error ? error.message : 'Не удалось обновить комиссии и сети'); setAccountFeesError(null)
      }
    }
    refresh()
    const interval = window.setInterval(refresh, 5 * 60_000)
    return () => { window.clearInterval(interval); controller.abort() }
  }, [symbol, enabledParam, enabled.length, enabled])
  useEffect(() => {
    const normalized = query.trim()
    if (!normalized || !enabled.length) return
    const controller = new AbortController(); queryController.current?.abort(); queryController.current = controller
    const timer = window.setTimeout(() => {
      setSearching(true); setSearchError(null)
      void getJson<MarketResponse>(`/api/arbitrage/markets?q=${encodeURIComponent(normalized)}&exchanges=${encodeURIComponent(enabledParam)}`, { signal: controller.signal, timeoutMs: 25_000 })
        .then((payload) => { setMarkets(payload.markets ?? []); setSources(payload.sources ?? null) })
        .catch((error) => { if (!controller.signal.aborted) setSearchError(error instanceof Error ? error.message : 'Не удалось выполнить поиск') })
        .finally(() => { if (!controller.signal.aborted) setSearching(false) })
    }, 350)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [query, enabledParam, enabled.length])

  const loadQuotes = useCallback(async (silent = false) => {
    quoteController.current?.abort(); const controller = new AbortController(); quoteController.current = controller
    if (!silent) setLoading(true)
    try {
      const payload = await getJson<QuoteResponse>(`/api/arbitrage/quotes?symbol=${encodeURIComponent(symbol)}&exchanges=${encodeURIComponent(enabledParam)}`, { signal: controller.signal, timeoutMs: 25_000 })
      if (controller.signal.aborted) return
      const good = (payload.books ?? []).filter((book) => book.bids?.length && book.asks?.length && !book.error && quoteIsFresh(book.updatedAt))
      setBooks(payload.books ?? []); setSupported(payload.supportedExchanges ?? []); setSources(payload.sources ?? null); setUpdatedAt(payload.updatedAt ?? Date.now())
      const staleOrFailed = (payload.books ?? []).filter((book) => book.error || !book.bids?.length || !book.asks?.length || !quoteIsFresh(book.updatedAt)).length
      setQuoteError(good.length ? staleOrFailed ? `${staleOrFailed} бирж не вернули актуальный стакан; они исключены из связок.` : null : 'Подключённые биржи не вернули актуальные стаканы.')
      if (good.length) { const prices: Partial<Record<ExchangeId, number>> = {}; for (const book of good) prices[book.exchange] = (book.bids[0].price + book.asks[0].price) / 2; setHistory((current) => [...current, { at: Date.now(), prices }].slice(-120)) }
    } catch (error) { if (!controller.signal.aborted) setQuoteError(error instanceof Error ? error.message : 'Не удалось обновить стаканы') }
    finally { if (!controller.signal.aborted) setLoading(false) }
  }, [symbol, enabledParam])

  useEffect(() => { const initial = window.setTimeout(() => void loadQuotes(true), 0); const interval = window.setInterval(() => void loadQuotes(true), 15_000); return () => { window.clearTimeout(initial); window.clearInterval(interval); quoteController.current?.abort() } }, [loadQuotes])

  const opportunities = useMemo(() => calculateOpportunities(books.filter((book) => enabled.includes(book.exchange)), Number(notional), effectiveFees, {
    buyFeeMode, sellFeeMode, transferMode, networkId: selectedNetworkId, networks: transferNetworks,
    manualWithdrawalFeeCoin: manualWithdrawalFee === '' ? null : Number(manualWithdrawalFee),
    manualNetworkConfirmed,
  }), [books, enabled, notional, effectiveFees, buyFeeMode, sellFeeMode, transferMode, selectedNetworkId, transferNetworks, manualWithdrawalFee, manualNetworkConfirmed])
  const visibleOpportunities = opportunities.filter((item) => item.netPercent === null
    ? includeUnknownOpportunities
    : item.netPercent >= (Number(minimumNetPercent) || 0))
  const best = opportunities.find((item) => item.netPercent !== null)
  useEffect(() => {
    if (!alertsEnabled || !best || best.netPercent! < MIN_ALERT_PERCENT) { if (!best || (best.netPercent ?? 0) < MIN_ALERT_PERCENT) notifiedOpportunity.current = null; return }
    const key = `${symbol}:${best.buyExchange}:${best.sellExchange}:${Math.floor(best.netPercent! * 10)}`
    if (notifiedOpportunity.current === key) return
    notifiedOpportunity.current = key
    if ('vibrate' in navigator) navigator.vibrate?.([80, 40, 80])
  }, [alertsEnabled, best, symbol])

  const selectMarket = (market: ArbitrageMarket) => { setSelectedMarket(market); setSymbol(market.symbol); setBooks([]); setHistory([]); setUpdatedAt(null); setLoading(true); setNetworkId(''); setManualNetworkName(''); setManualWithdrawalFee(''); setManualNetworkConfirmed(false); notifiedOpportunity.current = null; setQuery(''); setMarkets([]); setSearchError(null) }
  const available = books.filter((book) => enabled.includes(book.exchange) && book.bids.length && book.asks.length && !book.error && quoteIsFresh(book.updatedAt))
  const displayed = selectedMarket?.symbol === symbol ? selectedMarket : { symbol, base: symbol.replace(/USDT$/, ''), quote: 'USDT' as const, name: getCoinName(symbol.replace(/USDT$/, '')), exchanges: available.map((book) => book.exchange) }
  const alertMessage = alertsEnabled && best && best.netPercent! >= MIN_ALERT_PERCENT ? `Расчётная чистая доходность ${best.netPercent!.toFixed(2)}%: купить ${EXCHANGE_NAMES[best.buyExchange]}, продать ${EXCHANGE_NAMES[best.sellExchange]}.${buyFeeMode === 'maker' || sellFeeMode === 'maker' ? ' Maker-исполнение не гарантировано.' : ''}` : null
  const toggleExchange = (id: ExchangeId) => { setEnabled((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]); setMarkets([]); setSources(null) }
  const updateFee = (id: ExchangeId, mode: 'maker' | 'taker', side: 'buy' | 'sell', raw: string) => setFees((current) => {
    const suffix = side === 'buy' ? 'Buy' : 'Sell'
    const field = (mode + suffix + 'Percent') as 'makerBuyPercent' | 'makerSellPercent' | 'takerBuyPercent' | 'takerSellPercent'
    const counterpartField = (mode + (side === 'buy' ? 'Sell' : 'Buy') + 'Percent') as typeof field
    const parsed = raw.trim() === '' ? null : Number(raw)
    const value = parsed !== null && Number.isFinite(parsed) ? parsed : null
    const previous = current[id] ?? DEFAULT_FEE_CONFIG[id]
    const otherSideValue = previous[counterpartField]
    return {
      ...current,
      [id]: {
        ...previous,
        [field]: value,
        [mode + 'Percent']: null,
        [mode + 'Source']: value !== null || otherSideValue != null ? 'user' : 'unknown',
      },
    }
  })
  const availableNetworks = [...new Map(transferNetworks.map((network) => [network.id, network])).values()]
  const detailExchangeId = fullscreenDetail?.kind === 'exchange' ? fullscreenDetail.id : null
  const detailExchange = detailExchangeId ? EXCHANGES.find((exchange) => exchange.id === detailExchangeId) : null
  const detailBook = detailExchangeId ? books.find((book) => book.exchange === detailExchangeId) : null
  const detailFees = detailExchangeId ? effectiveFees[detailExchangeId] : null
  const detailBookFresh = Boolean(detailBook && quoteIsFresh(detailBook.updatedAt))
  const detailBookConnected = Boolean(detailBookFresh && detailBook?.bids.length && detailBook?.asks.length && !detailBook.error)

  return <section className="arb-section mt-7" aria-label="Арбитраж">
    <div className="arb-header"><div><div className="arb-eyebrow"><Activity size={14} /> СРАВНЕНИЕ SPOT РЫНКОВ</div><h2>Арбитраж</h2><p>Оценка исполнимой разницы по стаканам. Сделки автоматически не выполняются.</p></div><Button className="arb-refresh-button" variant="secondary" size="sm" onClick={() => void loadQuotes()} loading={loading}><RefreshCw size={16} className="mr-1.5" />Обновить</Button></div>
    <div className="arb-search-wrap"><label className="arb-search-label" htmlFor="arb-coin-search">Монета</label><div className="arb-search-input"><Search size={17} /><Input id="arb-coin-search" autoComplete="off" placeholder="Название или тикер, например Bitcoin или BTC" value={query} onChange={(event) => { setQuery(event.target.value); setMarkets([]); setSearchError(null) }} /></div>
      {query.trim() && searching && <div className="arb-search-state">Ищем пары на биржах…</div>}{query.trim() && searchError && <div role="alert" className="arb-inline-error">{searchError}</div>}{query.trim() && !enabled.length && <div className="arb-search-state">Включите хотя бы одну биржу.</div>}{query.trim() && !searching && !searchError && enabled.length > 0 && markets.length === 0 && <div className="arb-search-state">Ничего не найдено среди реально доступных USDT-пар.</div>}
      {query.trim() && markets.length > 0 && <div className="arb-search-results" role="listbox" aria-label="Найденные торговые пары">{markets.map((market) => <button type="button" key={market.symbol} role="option" aria-selected={market.symbol === symbol} onClick={() => selectMarket(market)}><span><strong>{market.name}</strong><small>{market.base}/USDT</small></span><span className="arb-market-venues">{market.exchanges.map((id) => EXCHANGE_NAMES[id]).join(' · ')}</span></button>)}</div>}
    </div>
    <div className="arb-toolbar"><Button variant="outline" size="sm" onClick={() => setShowExchanges((v) => !v)}><Settings2 size={15} className="mr-1.5" />Биржи ({enabled.length}/{EXCHANGES.length})</Button><Button variant="outline" size="sm" onClick={() => setShowFees((v) => !v)}><Settings2 size={15} className="mr-1.5" />Комиссии</Button></div>
    {showExchanges && <div className="arb-exchange-toggles" aria-label="Включённые биржи">{EXCHANGES.map((exchange) => <label key={exchange.id}><input type="checkbox" checked={enabled.includes(exchange.id)} onChange={() => toggleExchange(exchange.id)} />{exchange.name}</label>)}</div>}
    {sources && Object.values(sources).some((value) => value && value !== 'Отключена пользователем') && <div className="arb-source-warning">Некоторые биржи не ответили; доступные источники продолжают работать.</div>}
    <div className="arb-controls"><div className="arb-amount"><label htmlFor="arb-notional">Сумма сделки, USDT</label>{customAmount ? <><Input id="arb-notional" type="number" min="1" max="1000000" step="1" value={notional} onChange={(e) => setNotional(e.target.value)} /><button className="arb-custom-reset" type="button" onClick={() => setCustomAmount(false)}>Готовые суммы</button></> : <select id="arb-notional" value={['100', '500', '1000', '5000'].includes(notional) ? notional : 'custom'} onChange={(e) => { if (e.target.value === 'custom') setCustomAmount(true); else setNotional(e.target.value) }}><option value="100">100 USDT</option><option value="500">500 USDT</option><option value="1000">1 000 USDT</option><option value="5000">5 000 USDT</option><option value="custom">Другая сумма…</option></select>}</div>
      <div className="arb-execution-mode"><label htmlFor="arb-transfer-mode">Исполнение</label><select id="arb-transfer-mode" value={transferMode} onChange={(e) => setTransferMode(e.target.value as 'prefunded' | 'onchain')}><option value="prefunded">Без перевода · баланс на биржах</option><option value="onchain">С переводом монеты</option></select></div>
      <div className="arb-execution-mode"><label>Комиссия покупки</label><select value={buyFeeMode} onChange={(e) => setBuyFeeMode(e.target.value as 'maker' | 'taker')}><option value="taker">Taker</option><option value="maker">Maker</option></select></div>
      <div className="arb-execution-mode"><label>Комиссия продажи</label><select value={sellFeeMode} onChange={(e) => setSellFeeMode(e.target.value as 'maker' | 'taker')}><option value="taker">Taker</option><option value="maker">Maker</option></select></div>
      {transferMode === 'onchain' && <><div className="arb-execution-mode"><label htmlFor="arb-network">Сеть перевода</label><select id="arb-network" value={networkId} onChange={(e) => setNetworkId(e.target.value)}><option value="">Выберите сеть</option>{availableNetworks.map((network) => <option key={network.id} value={network.id}>{network.name} · {EXCHANGE_NAMES[network.exchange]}</option>)}<option value="MANUAL">Другая / введу вручную</option></select></div>{networkId === 'MANUAL' && <div className="arb-execution-mode"><label htmlFor="arb-manual-network">Название сети</label><Input id="arb-manual-network" placeholder="Например, Polygon" value={manualNetworkName} onChange={(e) => setManualNetworkName(e.target.value)} /></div>}<div className="arb-amount"><label htmlFor="arb-withdraw-fee">Комиссия вывода, {displayed.base}</label><Input id="arb-withdraw-fee" type="number" min="0" step="any" placeholder="Из API или вручную" value={manualWithdrawalFee} onChange={(e) => setManualWithdrawalFee(e.target.value)} />{manualWithdrawalFee === '' && <small>Используется ставка сети из API, если доступна</small>}</div><label className="arb-transfer-toggle"><input type="checkbox" checked={manualNetworkConfirmed} onChange={(e) => setManualNetworkConfirmed(e.target.checked)} />Подтверждаю доступность вывода и депозита, если API её не вернул</label></>}
      <Button className="arb-alert-toggle" variant={alertsEnabled ? 'secondary' : 'outline'} size="sm" onClick={() => setAlertsEnabled((v) => !v)}>{alertsEnabled ? <Bell size={15} className="mr-1.5" /> : <BellOff size={15} className="mr-1.5" />}{alertsEnabled ? 'Сигнал от 1%' : 'Сигналы выключены'}</Button></div>
    {(buyFeeMode === 'maker' || sellFeeMode === 'maker') && <div className="arb-source-warning">Maker-ставка рассчитана как сценарий лимитного размещения. Исполнение не гарантируется; если лимитный ордер сразу заберёт стакан, фактически применится taker-ставка.</div>}
    {showFees && <div className="arb-fees-panel">
      <div className="arb-fees-title">Maker/Taker, % за сторону. Отдельно показаны публичные тарифы пары и персональные ставки аккаунта.</div>
      {EXCHANGES.map(({ id, name }) => {
        const currentAccountFees = feeDataSymbol === symbol ? accountFees : {}
        const currentPublicFees = feeDataSymbol === symbol ? publicFees : {}
        const accountReport = currentAccountFees[id]
        const accountRateAvailable = accountReport?.status === 'available' || accountReport?.status === 'partial'
        const accountFresh = accountRateAvailable && accountReport.updatedAt !== null && feeNow > 0 && feeNow - accountReport.updatedAt <= FEE_MAX_AGE_MS
        const publicReport = currentPublicFees[id]
        const publicFresh = publicReport?.updatedAt !== null && publicReport?.updatedAt !== undefined && feeNow > 0 && feeNow - publicReport.updatedAt <= FEE_MAX_AGE_MS
        const accountUsable = accountRateAvailable && accountFresh
        const report = accountUsable ? accountReport : publicFresh ? publicReport : undefined
        return <div className="arb-fee-exchange" key={id}>
          <strong>{name}</strong>
          {(['buy', 'sell'] as const).flatMap((side) => (['maker', 'taker'] as const).map((mode) => {
            const manualValue = side === 'buy'
              ? mode === 'maker' ? fees[id].makerBuyPercent : fees[id].takerBuyPercent
              : mode === 'maker' ? fees[id].makerSellPercent : fees[id].takerSellPercent
            const reportRate = (feeReport: PublicTradingFee | undefined) => side === 'buy'
              ? mode === 'maker' ? feeReport?.makerBuyPercent ?? feeReport?.makerPercent : feeReport?.takerBuyPercent ?? feeReport?.takerPercent
              : mode === 'maker' ? feeReport?.makerSellPercent ?? feeReport?.makerPercent : feeReport?.takerSellPercent ?? feeReport?.takerPercent
            const accountValue = accountUsable ? reportRate(accountReport) : null
            const publicValue = publicFresh ? reportRate(publicReport) : null
            const apiValue = accountValue ?? publicValue
            const source = manualValue !== null && manualValue !== undefined
              ? 'user'
              : accountValue != null ? 'account_api' : publicValue != null ? 'exchange_api' : 'unknown'
            return <label key={side + '-' + mode}>
              {side === 'buy' ? 'Покупка' : 'Продажа'} · {mode === 'maker' ? 'Maker' : 'Taker'}
              <Input aria-label={name + ' ' + side + ' ' + mode + ' fee percent'} type="number" min="-10" max="10" step="0.001" placeholder="Неизвестна" value={manualValue ?? apiValue ?? ''} onChange={(e) => updateFee(id, mode, side, e.target.value)} />
              <small>{source === 'user' ? 'Введено вручную · пользовательская ставка' : source === 'account_api' ? 'Персональный тариф аккаунта' : source === 'exchange_api' ? 'Публичная базовая ставка' + (report?.scope === 'symbol_default' ? ' пары' : '') : report?.status === 'auth_required' ? 'Нужен read-only API-ключ' : report?.status === 'auth_error' ? 'Ключ или разрешение отклонены' : report?.status === 'api_error' ? 'Ошибка API · запрос повторяется' : 'Ставка недоступна'}</small>
            </label>
          }))}
          {(report?.makerBuyPercent != null || report?.makerSellPercent != null || report?.takerBuyPercent != null || report?.takerSellPercent != null) && <small>Для расчёта пары: Maker Buy {report.makerBuyPercent == null ? 'неизвестно' : `${report.makerBuyPercent.toFixed(6)}%`} / Sell {report.makerSellPercent == null ? 'неизвестно' : `${report.makerSellPercent.toFixed(6)}%`}; Taker Buy {report.takerBuyPercent == null ? (report.takerPercent == null ? 'неизвестно' : `${report.takerPercent.toFixed(6)}%`) : `${report.takerBuyPercent.toFixed(6)}%`} / Sell {report.takerSellPercent == null ? (report.takerPercent == null ? 'неизвестно' : `${report.takerPercent.toFixed(6)}%`) : `${report.takerSellPercent.toFixed(6)}%`}.</small>}
          <small className="arb-fee-reason">{report?.reason ?? 'Загрузка данных о комиссии…'}{report?.updatedAt ? ` Обновлено: ${new Date(report.updatedAt).toLocaleString()}.` : ''}</small>
          {accountReport && <small className="arb-fee-reason">Статус персонального API: {accountReport.status === 'available' && accountFresh ? 'ставка получена' : accountReport.status === 'partial' && accountFresh ? 'ответ API неполный' : accountReport.status === 'auth_error' ? 'ключ или право чтения отклонены' : accountReport.status === 'api_error' ? 'ошибка API' : accountRateAvailable ? 'ставка устарела' : accountReport.status === 'auth_required' ? 'нужна авторизация' : 'персональная ставка недоступна'}.</small>}
          {accountReport?.updatedAt && <small className="arb-fee-reason">Персональный тариф обновлён: {new Date(accountReport.updatedAt).toLocaleString()}.</small>}
          {!accountReport && !isNativeApiClient() && <small className="arb-fee-reason">Для этой биржи нет сохранённого API-ключа только для чтения или персональный запрос ещё не завершён.</small>}
          {accountRateAvailable && !accountFresh && <small className="arb-fee-reason">Персональный тариф устарел и не используется в расчёте.</small>}
          {publicReport && !publicFresh && <small className="arb-fee-reason">Публичная ставка устарела и не используется в расчёте.</small>}
          {accountReport && !accountRateAvailable && <small className="arb-fee-reason">Персональный тариф не получен: {accountReport.reason}. {publicFresh ? 'Калькулятор использует показанный выше публичный тариф.' : 'Без свежей ставки чистая прибыль для этой биржи не рассчитывается.'}</small>}
        </div>
      })}
      {accountFeesError && <small className="arb-fee-reason">Персональные комиссии: {accountFeesError}. Публичные и ручные ставки остаются доступными; неизвестные комиссии не считаются нулевыми.</small>}
      {!isNativeApiClient() && <a className="arb-fee-reason" href="/settings/arbitrage-credentials">Управление read-only API-ключами</a>}
      <small>Секреты передаются только защищённому серверному маршруту и не возвращаются клиенту. Неизвестные тарифы не подменяются; используйте только ключи с правами чтения.</small>
    </div>}
    <ArbitrageKeyManager open={showFees} />
    {costsError && <div className="arb-source-warning">Не удалось обновить комиссии/сети: {costsError}. Неизвестные расходы не включаются в чистую прибыль.</div>}
    {alertMessage && <div className="arb-alert-banner" role="alert"><Bell size={16} />{alertMessage}</div>}{quoteError && <div className="arb-inline-error" role="status">{quoteError}</div>}
    <div className="arb-market-title"><div><h3>{displayed.name} <span>{displayed.base}/USDT</span></h3><p>{available.length} из {enabled.length} включённых бирж с актуальным стаканом</p></div><span className="arb-updated">{updatedAt ? `Обновлено ${new Date(updatedAt).toLocaleTimeString()}` : 'Загрузка…'}</span></div>
    {available.length > 0 && <div className="arb-best-prices"><span>Лучший Ask <strong>{tokenPrice(Math.min(...available.map((book) => book.asks[0].price)))}</strong></span><span>Лучший Bid <strong>{tokenPrice(Math.max(...available.map((book) => book.bids[0].price)))}</strong></span><span>Разница <strong>{money(Math.max(...available.map((book) => book.bids[0].price)) - Math.min(...available.map((book) => book.asks[0].price)), 4)} · {((Math.max(...available.map((book) => book.bids[0].price)) / Math.min(...available.map((book) => book.asks[0].price)) - 1) * 100).toFixed(3)}%</strong></span></div>}
    <div className="arb-exchange-grid">{enabled.map((id) => { const exchange = EXCHANGES.find((item) => item.id === id)!; const book = books.find((item) => item.exchange === id); const fresh = Boolean(book && quoteIsFresh(book.updatedAt)); const connected = Boolean(book?.bids.length && book?.asks.length && !book.error && fresh); const bestAsk = connected && available.length ? Math.min(...available.map((b) => b.asks[0].price)) === book!.asks[0].price : false; const bestBid = connected && available.length ? Math.max(...available.map((b) => b.bids[0].price)) === book!.bids[0].price : false
      return (
        <article key={id} role="button" tabIndex={0} aria-haspopup="dialog" aria-label={'Подробности: ' + exchange.name} onClick={() => setFullscreenDetail({ kind: 'exchange', id })} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setFullscreenDetail({ kind: 'exchange', id }) } }} className={'arb-exchange-card ' + (connected ? '' : 'is-unavailable')}>
          <div className="arb-exchange-card-head"><strong>{exchange.name}</strong><span className={connected ? 'arb-status-online' : 'arb-status-offline'}>{connected ? 'Стакан получен' : !fresh && book?.bids.length && book?.asks.length ? 'Стакан устарел' : book?.error ? 'Недоступна' : 'Ожидание'}</span></div>
          {connected && book ? <>
            <div className="arb-price-row arb-price-ask"><span>Покупка (Ask){bestAsk ? ' · лучший' : ''}</span><strong>{tokenPrice(book.asks[0].price)}</strong></div>
            <div className="arb-price-row arb-price-bid"><span>Продажа (Bid){bestBid ? ' · лучший' : ''}</span><strong>{tokenPrice(book.bids[0].price)}</strong></div>
            {(() => { const askDepth = bookSideDepth(book.asks); const bidDepth = bookSideDepth(book.bids); return <div className="arb-depth-row">Стакан: Ask {depthValue(askDepth.quoteValue)} · {tokenQuantity(askDepth.quantity)} {displayed.base} ({book.asks.length} ур.) · Bid {depthValue(bidDepth.quoteValue)} · {tokenQuantity(bidDepth.quantity)} {displayed.base} ({book.bids.length} ур.)</div> })()}
          </> : <div className="arb-exchange-error">{!fresh && book?.bids.length && book?.asks.length ? 'Стакан устарел, связки по нему исключены.' : book?.error ?? (sources?.[id] ? 'Каталог: ' + sources[id] : supported.length && !supported.includes(id) ? 'Пара не торгуется на бирже.' : 'Ожидание стакана.')}</div>}
          <span className="arb-card-open-hint">Подробности <ChevronRight size={14} /></span>
        </article>
      )
    })}</div>
    <div className="arb-chart-panel"><div className="arb-panel-heading"><div><h3>Динамика цен</h3><p>Изменение цены относительно первого снимка</p></div><span>Обновление каждые 15 с</span></div><RelativePriceChart history={history} enabled={enabled} /></div>
    <div className="arb-opportunities"><div className="arb-panel-heading"><div><h3>Калькулятор чистой прибыли</h3><p>Глубина стакана · {transferMode === 'prefunded' ? 'баланс заранее размещён на биржах' : `перевод через ${selectedNetworkId || 'не выбранную сеть'}`} · сумма {money(Number(notional) || 0, 0)}</p></div><span className="arb-estimate-label">Расчётная оценка</span></div>
      <div className="arb-opportunity-filters"><label>Минимальная чистая доходность, %<Input aria-label="Минимальная чистая доходность" type="number" min="0" max="100" step="0.1" value={minimumNetPercent} onChange={(event) => setMinimumNetPercent(event.target.value)} /></label><label><input type="checkbox" checked={includeUnknownOpportunities} onChange={(event) => setIncludeUnknownOpportunities(event.target.checked)} />Показывать связки с неизвестными расходами</label></div>
      {!opportunities.length ? <div className="arb-empty">Нужны свежие стаканы минимум двух бирж, подходящая сеть перевода и положительная сумма сделки.</div> : !visibleOpportunities.length ? <div className="arb-empty">Нет связок выше заданного порога.</div> : <div className="arb-opportunity-list">{visibleOpportunities.slice(0, 8).map((item, index) => <OpportunityRow key={`${item.buyExchange}-${item.sellExchange}`} item={item} index={index} base={displayed.base} transferMode={transferMode} networkId={selectedNetworkId} memoRequired={transferNetworks.some((network) => network.id === selectedNetworkId && network.memoRequired && (network.exchange === item.buyExchange || network.exchange === item.sellExchange))} onOpen={() => setFullscreenDetail({ kind: 'opportunity', item })} />)}</div>}
      <p className="arb-disclaimer">Чистая прибыль учитывается только при известных расходах. Публичные комиссии API могут быть базовыми, а не индивидуальными; можно задать персональные Maker/Taker ставки вручную. Комиссия вывода биржи включает её сетевой сбор и вычитается в монетах. Для остальных площадок сеть и вывод должны быть подтверждены вручную. Проскальзывание рассчитано по текущей глубине стакана. Ни один результат не гарантирован; автоматических сделок нет.</p>
    </div>
    <Dialog open={fullscreenDetail !== null} onOpenChange={(open) => { if (!open) setFullscreenDetail(null) }}>
      <DialogContent className="arb-fullscreen-dialog">
        {detailExchange && detailFees && (
          <>
            <DialogHeader className="arb-fullscreen-header">
              <DialogTitle>{detailExchange.name} · {displayed.base}/USDT</DialogTitle>
              <DialogDescription>Подробности стакана и комиссии выбранной биржи</DialogDescription>
            </DialogHeader>
            <div className="arb-fullscreen-body">
              <span className={detailBookConnected ? 'arb-status-online arb-detail-status' : 'arb-status-offline arb-detail-status'}>{detailBookConnected ? 'Свежий стакан' : detailBook?.error ?? 'Стакан пока недоступен'}</span>
              {detailBookConnected && detailBook && (
                <>
                  <div className="arb-detail-metric-grid">
                    <DetailMetric label="Лучшая покупка · Ask" value={tokenPrice(detailBook.asks[0].price)} />
                    <DetailMetric label="Лучшая продажа · Bid" value={tokenPrice(detailBook.bids[0].price)} />
                    <DetailMetric label="Объём Ask" value={tokenQuantity(detailBook.asks[0].quantity) + ' ' + displayed.base} />
                    <DetailMetric label="Объём Bid" value={tokenQuantity(detailBook.bids[0].quantity) + ' ' + displayed.base} />
                    <DetailMetric label="Время стакана" value={new Date(detailBook.updatedAt).toLocaleTimeString()} />
                    <DetailMetric label="Пара" value={detailBook.symbol} />
                  </div>
                  <section className="arb-detail-section">
                    <h3>Глубина стакана</h3>
                    <div className="arb-book-sides">
                      <BookLevels title="Ask · покупка" levels={detailBook.asks} />
                      <BookLevels title="Bid · продажа" levels={detailBook.bids} />
                    </div>
                  </section>
                </>
              )}
              <section className="arb-detail-section">
                <h3>Комиссии Maker/Taker</h3>
                <div className="arb-detail-fees">
                  <DetailMetric label="Maker · покупка" value={percentText(detailFees.makerBuyPercent ?? detailFees.makerPercent)} />
                  <DetailMetric label="Maker · продажа" value={percentText(detailFees.makerSellPercent ?? detailFees.makerPercent)} />
                  <DetailMetric label="Taker · покупка" value={percentText(detailFees.takerBuyPercent ?? detailFees.takerPercent)} />
                  <DetailMetric label="Taker · продажа" value={percentText(detailFees.takerSellPercent ?? detailFees.takerPercent)} />
                </div>
                <p className="arb-detail-source">Maker: {feeSourceText(detailFees.makerSource)} · Taker: {feeSourceText(detailFees.takerSource)}</p>
              </section>
            </div>
          </>
        )}
        {fullscreenDetail?.kind === 'opportunity' && (
          <>
            <DialogHeader className="arb-fullscreen-header">
              <DialogTitle>{EXCHANGE_NAMES[fullscreenDetail.item.buyExchange]} → {EXCHANGE_NAMES[fullscreenDetail.item.sellExchange]}</DialogTitle>
              <DialogDescription>Подробности выбранной арбитражной связки · {displayed.base}/USDT</DialogDescription>
            </DialogHeader>
            <div className="arb-fullscreen-body">
              {fullscreenDetail.item.netProfit !== null && <div className="arb-detail-gross"><span>Валовая разница</span><strong>{fullscreenDetail.item.grossPercent.toFixed(3)}%</strong><small>{money(fullscreenDetail.item.grossSpread)} на top-of-book</small></div>}
              <OpportunityRow item={fullscreenDetail.item} index={0} base={displayed.base} transferMode={transferMode} networkId={selectedNetworkId} memoRequired={transferNetworks.some((network) => network.id === selectedNetworkId && network.memoRequired && (network.exchange === fullscreenDetail.item.buyExchange || network.exchange === fullscreenDetail.item.sellExchange))} fullScreen />
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  </section>
}

function DetailMetric({ label, value }: { label: string; value: string }) {
  return <div className="arb-detail-metric"><span>{label}</span><strong>{value}</strong></div>
}

function BookLevels({ title, levels }: { title: string; levels: ExchangeOrderBook['asks'] }) {
  return <div className="arb-book-side"><h4>{title}</h4><div className="arb-book-row arb-book-heading"><span>Цена</span><span>Количество</span></div>{levels.slice(0, 5).map((level, index) => <div className="arb-book-row" key={index}><span>{tokenPrice(level.price)}</span><span>{tokenQuantity(level.quantity)}</span></div>)}</div>
}

function OpportunityRow({ item, index, base, transferMode, networkId, memoRequired, onOpen, fullScreen = false }: { item: ArbitrageOpportunity; index: number; base: string; transferMode: 'prefunded' | 'onchain'; networkId: string; memoRequired: boolean; onOpen?: () => void; fullScreen?: boolean }) {
  const positive = item.netProfit !== null && item.netProfit > 0
  const route = EXCHANGE_NAMES[item.buyExchange] + ' → ' + EXCHANGE_NAMES[item.sellExchange]
  const className = ['arb-opportunity-row', onOpen ? 'is-expandable' : '', fullScreen ? 'is-fullscreen' : ''].filter(Boolean).join(' ')
  const openWithKeyboard = (event: React.KeyboardEvent<HTMLElement>) => {
    if (!onOpen || (event.key !== 'Enter' && event.key !== ' ')) return
    event.preventDefault()
    onOpen()
  }
  return <article className={className} role={onOpen ? 'button' : undefined} tabIndex={onOpen ? 0 : undefined} aria-haspopup={onOpen ? 'dialog' : undefined} aria-label={onOpen ? 'Подробности: ' + route : undefined} onClick={onOpen} onKeyDown={openWithKeyboard}>
    {!fullScreen && <span className="arb-rank">{index + 1}</span>}
    <div className="arb-route">
      <strong>{route}</strong>
      <small>Купить {tokenPrice(item.buyPrice)} · продать {tokenPrice(item.sellPrice)} · объём {tokenQuantity(item.quantity)} {base} → {tokenQuantity(item.sellQuantity)} {base} · фактически {money(item.buyCost)}{item.partialFill ? ' из ' + money(item.requestedNotional) + ' (частичное исполнение)' : ''}</small>
      <small>{item.netProfit !== null && <>Валовая разница {money(item.grossSpread)} · </>}покупка по стакану {money(item.buyCost)} · комиссия {item.buyFeeMode} {item.buyFee === null ? 'неизвестна' : money(item.buyFee)} · продажа по стакану {money(item.sellValue)} · комиссия {item.sellFeeMode} {item.sellFee === null ? 'неизвестна' : money(item.sellFee)}</small>
      <small>Проскальзывание: покупка {money(item.buySlippage)} + продажа {money(item.sellSlippage)} · {transferMode === 'onchain' ? 'сеть ' + (networkId || 'не выбрана') + ' · вывод ' + (item.withdrawalFeeCoin === null ? 'неизвестен' : item.withdrawalFeeCoin + ' ' + base + ' (' + money(item.withdrawalFeeUsd ?? 0) + ', учтён в объёме продажи)') + (memoRequired ? ' · требуется Memo/Tag' : '') : 'перевод не нужен'}</small>
      <small className={item.minimumBuyNotional != null && item.minimumSellNotional != null ? 'arb-minimum-confirmed' : 'arb-warning-detail'}>Минимальный размер подтверждён: покупка {item.minimumBuyNotional == null ? 'неизвестен' : money(item.minimumBuyNotional)} · продажа {item.minimumSellNotional == null ? 'неизвестен' : money(item.minimumSellNotional)}</small>
      {item.netProfit === null && <small className="arb-warning-detail">Неизвестные расходы: {item.unknownCosts.join('; ')} · известные расходы {money(item.knownExpenses)}</small>}
      {item.netProfit !== null && <small>Проскальзывание и комиссии: {money(item.totalExpenses ?? 0)}{transferMode === 'onchain' ? ' · комиссия вывода учтена в объёме продажи' : ''}</small>}
    </div>
    <div className="arb-result">
      {!fullScreen && item.netProfit !== null && <small className="arb-gross-percent">Валовая {item.grossPercent.toFixed(3)}%</small>}
      <strong className={positive ? 'is-positive' : item.netProfit === null ? '' : 'is-negative'}>{item.netPercent === null ? 'Чистая доходность неизвестна' : item.netPercent.toFixed(3) + '%'}</strong>
      <small>{item.netProfit === null ? 'Чистый результат не рассчитан' : (item.netProfit >= 0 ? '+' : '') + money(item.netProfit) + ' чистыми'}</small>
      <small>{item.status === 'confirmed' ? 'Подтверждена' : item.status === 'conditional' ? 'Условная' : item.status === 'loss_making' ? 'Убыточная' : 'Недостаточно данных'}</small>
      <small className={positive ? 'is-positive' : item.netProfit === null ? 'arb-warning-detail' : 'is-negative'}>{item.netProfit === null ? 'Нужны данные о расходах' : positive ? 'Потенциально выгодно · не гарантия' : 'Невыгодно по текущим данным'}</small>
    </div>
    {onOpen && <span className="arb-card-open-hint">Подробности <ChevronRight size={14} /></span>}
  </article>
}
