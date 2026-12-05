import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Capacitor } from '@capacitor/core'
import { App } from '@capacitor/app'
import { Preferences } from '@capacitor/preferences'
import { AlertTriangle, ArrowLeftRight, BarChart3, Clock, Info, Plus, RefreshCw, Search, Server, ShieldCheck, Sparkles, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Input } from '@/components/ui/input'
import { IndicatorsPanel } from '@/components/indicators-panel'
import { PriceCard } from '@/components/price-card'
import { SiteHeader } from '@/components/site-header'
import { getSymbolMeta, INTERVALS, INTERVAL_LABELS, isSymbolKey, pricePrecision, SYMBOLS, type Candle, type IndicatorsResponse, type Interval, type KlinesResponse, type SymbolKey, type TickerData } from '@/lib/market'
import { formatPrice } from '@/lib/format'
import { getJson } from './api'
import { ArbitrageSection } from './arbitrage-section'
import { AccountSection } from './account-section'
import { completeNativeOAuthCallback } from './native-auth-callback'

const CandlestickChart = lazy(() => import('@/components/candlestick-chart'))
const WATCHLIST_KEY = 'ai-crypto-analyst.watchlist'

type TickerPayload = { ok: true; data: TickerData[]; updatedAt: number }
type IndicatorPayload = IndicatorsResponse | { ok: false; error?: string }
type KlinePayload = KlinesResponse | { ok: false; error?: string }

export function MobileDashboard() {
  const [symbols, setSymbols] = useState<string[]>([...SYMBOLS])
  const [watchlistReady, setWatchlistReady] = useState(false)
  const [newTicker, setNewTicker] = useState('')
  const [watchlistError, setWatchlistError] = useState<string | null>(null)
  const [tickerSearchLoading, setTickerSearchLoading] = useState(false)
  const [tickers, setTickers] = useState<Record<string, TickerData>>({})
  const [tickerError, setTickerError] = useState<string | null>(null)
  const [tickerUpdatedAt, setTickerUpdatedAt] = useState<number | null>(null)
  const [symbol, setSymbol] = useState<SymbolKey>('BTCUSDT')
  const [timeframe, setTimeframe] = useState<Interval>('1h')
  const [candles, setCandles] = useState<Candle[]>([])
  const [indicators, setIndicators] = useState<IndicatorsResponse | null>(null)
  const [analysisLoading, setAnalysisLoading] = useState(true)
  const [analysisError, setAnalysisError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [exitDialogOpen, setExitDialogOpen] = useState(false)
  const [activeSection, setActiveSection] = useState<'analysis' | 'arbitrage' | 'account'>('analysis')
  const analysisRequestRef = useRef(0)
  const analysisAbortRef = useRef<AbortController | null>(null)
  const nativeAuthCallbackRef = useRef(false)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const stored = Capacitor.isNativePlatform()
          ? (await Preferences.get({ key: WATCHLIST_KEY })).value
          : localStorage.getItem(WATCHLIST_KEY)
        if (!cancelled && stored) {
          const parsed: unknown = JSON.parse(stored)
          if (Array.isArray(parsed)) {
            const valid = [...new Set(parsed.filter((item): item is string => typeof item === 'string' && isSymbolKey(item) && item !== 'APEXUSDT'))]
            if (valid.length) {
              setSymbols(valid)
              setSymbol(valid[0])
            }
          }
        }
      } catch {
        // Keep the default watchlist available when storage is unavailable.
      } finally {
        if (!cancelled) setWatchlistReady(true)
      }
    })()
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    if (!watchlistReady) return
    const value = JSON.stringify(symbols)
    if (Capacitor.isNativePlatform()) {
      void Preferences.set({ key: WATCHLIST_KEY, value }).catch(() => {
        // The current session remains usable when persistence is unavailable.
      })
      return
    }
    try { localStorage.setItem(WATCHLIST_KEY, value) }
    catch { /* Keep the watchlist usable for this session. */ }
  }, [symbols, watchlistReady])

  const loadTickers = useCallback(async () => {
    if (!symbols.length) return
    try {
      const payload = await getJson<TickerPayload>(`/api/binance/ticker?symbols=${encodeURIComponent(symbols.join(','))}`)
      const map: Record<string, TickerData> = {}
      for (const item of payload.data ?? []) if (item?.symbol) map[item.symbol] = item
      if (Object.keys(map).length) setTickers((current) => ({ ...current, ...map }))
      setTickerUpdatedAt(payload.updatedAt ?? Date.now())
      setTickerError(Object.keys(map).length ? null : 'Binance не вернул котировки для списка.')
    } catch (error) {
      setTickerError(error instanceof Error ? error.message : 'Не удалось загрузить котировки')
    }
  }, [symbols])

  const loadAnalysis = useCallback(async (activeSymbol: SymbolKey, interval: Interval, silent = false) => {
    analysisAbortRef.current?.abort()
    const controller = new AbortController()
    analysisAbortRef.current = controller
    const requestId = ++analysisRequestRef.current
    if (!silent) setAnalysisLoading(true)
    setAnalysisError(null)
    if (!silent) {
      setCandles([])
      setIndicators(null)
    }
    try {
      const [klineResult, indicatorResult] = await Promise.allSettled([
        getJson<KlinePayload>(`/api/binance/klines?symbol=${encodeURIComponent(activeSymbol)}&interval=${interval}&limit=500`, { signal: controller.signal }),
        getJson<IndicatorPayload>(`/api/indicators?symbol=${encodeURIComponent(activeSymbol)}&interval=${interval}&limit=500`, { signal: controller.signal }),
      ])
      if (controller.signal.aborted || analysisRequestRef.current !== requestId) return
      const errors: string[] = []
      if (klineResult.status === 'fulfilled' && klineResult.value.ok) setCandles(klineResult.value.candles)
      else errors.push(klineResult.status === 'rejected' ? String(klineResult.reason) : klineResult.value.ok === false ? klineResult.value.error ?? 'Не удалось получить свечи' : 'Не удалось получить свечи')
      if (indicatorResult.status === 'fulfilled' && indicatorResult.value.ok) setIndicators(indicatorResult.value)
      else errors.push(indicatorResult.status === 'rejected' ? String(indicatorResult.reason) : indicatorResult.value.ok === false ? indicatorResult.value.error ?? 'Не удалось получить индикаторы' : 'Не удалось получить индикаторы')
      setAnalysisError(errors.length ? errors.join(' · ') : null)
    } catch (error) {
      if (!controller.signal.aborted && analysisRequestRef.current === requestId) {
        setAnalysisError(error instanceof Error ? error.message : 'Не удалось загрузить анализ')
      }
    } finally {
      if (!controller.signal.aborted && analysisRequestRef.current === requestId) {
        setAnalysisLoading(false)
        if (analysisAbortRef.current === controller) analysisAbortRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadTickers() }, 0)
    return () => window.clearTimeout(timer)
  }, [loadTickers])
  useEffect(() => {
    const timer = window.setInterval(() => void loadTickers(), 30_000)
    return () => window.clearInterval(timer)
  }, [loadTickers])
  useEffect(() => {
    const timer = window.setTimeout(() => { void loadAnalysis(symbol, timeframe) }, 0)
    return () => {
      window.clearTimeout(timer)
      analysisAbortRef.current?.abort()
      analysisAbortRef.current = null
    }
  }, [symbol, timeframe, loadAnalysis])
  useEffect(() => {
    const timer = window.setInterval(() => void loadAnalysis(symbol, timeframe, true), 60_000)
    return () => window.clearInterval(timer)
  }, [symbol, timeframe, loadAnalysis])

  const refreshAll = useCallback(async () => {
    setRefreshing(true)
    try { await Promise.all([loadTickers(), loadAnalysis(symbol, timeframe, true)]) }
    finally { setRefreshing(false) }
  }, [loadTickers, loadAnalysis, symbol, timeframe])

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return
    let cancelled = false
    const handleAuthUrl = async (url: string) => {
      if (nativeAuthCallbackRef.current) return
      nativeAuthCallbackRef.current = true
      try {
        const result = await completeNativeOAuthCallback(url)
        if (result.handled) {
          setActiveSection('account')
          window.setTimeout(() => window.dispatchEvent(new CustomEvent('aica-native-auth-result', { detail: result })), 0)
        }
      } finally {
        nativeAuthCallbackRef.current = false
      }
    }
    const authListener = App.addListener('appUrlOpen', ({ url }) => { void handleAuthUrl(url) })
    void App.getLaunchUrl().then((result) => {
      if (!cancelled && result?.url) void handleAuthUrl(result.url)
    }).catch(() => { /* App may have been opened without a deep link. */ })
    const listener = App.addListener('appStateChange', ({ isActive }) => {
      if (isActive) void refreshAll()
    })
    return () => {
      cancelled = true
      void listener.then((handle) => handle.remove())
      void authListener.then((handle) => handle.remove())
    }
  }, [refreshAll])

  const addTicker = useCallback(async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const text = newTicker.trim().toUpperCase().replace(/\s+/g, '')
    const pair = text.endsWith('USDT') ? text : `${text}USDT`
    if (!isSymbolKey(pair)) { setWatchlistError('Введите тикер монеты, например ETH или GRAMUSDT.'); return }
    if (symbols.includes(pair)) { setWatchlistError(`${pair} уже есть в списке.`); return }
    setTickerSearchLoading(true)
    setWatchlistError(null)
    try {
      const payload = await getJson<TickerPayload>(`/api/binance/ticker?symbol=${encodeURIComponent(pair)}`)
      const ticker = payload.data?.find((item) => item.symbol === pair)
      if (!ticker) throw new Error(`Пара ${pair} не найдена на Binance.`)
      setSymbols((current) => current.includes(pair) ? current : [...current, pair])
      setTickers((current) => ({ ...current, [pair]: ticker }))
      setNewTicker('')
    } catch (error) {
      setWatchlistError(error instanceof Error ? error.message : 'Не удалось найти эту монету на Binance.')
    } finally {
      setTickerSearchLoading(false)
    }
  }, [newTicker, symbols])

  const selectSymbol = useCallback((nextSymbol: SymbolKey) => {
    if (nextSymbol === symbol) return
    setCandles([])
    setIndicators(null)
    setAnalysisError(null)
    setSymbol(nextSymbol)
  }, [symbol])

  const selectTimeframe = useCallback((nextTimeframe: Interval) => {
    if (nextTimeframe === timeframe) return
    setCandles([])
    setIndicators(null)
    setAnalysisError(null)
    setTimeframe(nextTimeframe)
  }, [timeframe])

  const removeTicker = useCallback((removed: string) => {
    if (symbols.length <= 1) return
    const next = symbols.filter((item) => item !== removed)
    if (next.length === symbols.length) return
    setSymbols(next)
    if (symbol === removed) selectSymbol(next[0])
  }, [selectSymbol, symbol, symbols])

  const meta = useMemo(() => getSymbolMeta(symbol), [symbol])
  const referencePrice = tickers[symbol]?.price ?? candles[candles.length - 1]?.close ?? 0
  const precision = pricePrecision(referencePrice)

  return (
    <div className="mobile-dashboard min-h-screen bg-background">
      <SiteHeader lastUpdate={tickerUpdatedAt} hasError={Boolean(tickerError)} onExitApp={Capacitor.isNativePlatform() ? () => setExitDialogOpen(true) : undefined} onAccountClick={() => setActiveSection("account")} accountActive={activeSection === "account"} />
      <main className="terminal-bg mobile-terminal-bg">
        <div className="mobile-page-container mx-auto w-full max-w-[1200px] px-4 pb-14 pt-6 sm:px-6 sm:pt-8">
          <div className="mobile-hero flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-2xl">
              <div className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-card/60 px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground"><Sparkles className="h-3 w-3 text-primary" /> Этап 1 · Рыночная аналитика</div>
              <h1 className="mt-3 font-display text-[28px] font-semibold leading-tight tracking-tight sm:text-4xl">AI Crypto Analyst</h1>
              <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">Живые котировки, свечи и технические индикаторы для списка монет с агрегированной оценкой сигнала. Без подключения биржевых счетов и без реальных сделок.</p>
            </div>
            <div className="mobile-source-status grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
              <div className="mobile-source-info panel flex items-center gap-2 px-3 py-2"><Server className="h-3.5 w-3.5 text-muted-foreground" /><div className="leading-tight"><div className="text-[10px] uppercase tracking-wide text-muted-foreground">Источник</div><div className="text-[11px] font-medium">Binance Spot</div></div></div>
              <div className="mobile-source-info panel flex items-center gap-2 px-3 py-2"><Clock className="h-3.5 w-3.5 text-muted-foreground" /><div className="leading-tight"><div className="text-[10px] uppercase tracking-wide text-muted-foreground">Обновление</div><div className="text-[11px] font-medium">каждые 30 секунд</div></div></div>
            </div>
          </div>

          <nav className="mobile-section-nav mt-6 grid grid-cols-2 gap-1 min-[720px]:flex min-[720px]:gap-2" aria-label="Разделы приложения">
            <Button type="button" className="mobile-section-button mobile-section-button-analysis" size="sm" variant={activeSection === 'analysis' ? 'secondary' : 'ghost'} aria-current={activeSection === 'analysis' ? 'page' : undefined} onClick={() => setActiveSection('analysis')}><BarChart3 className="h-4 w-4" />Аналитика</Button>
            <Button type="button" className="mobile-section-button mobile-section-button-arbitrage" size="sm" variant={activeSection === 'arbitrage' ? 'secondary' : 'ghost'} aria-current={activeSection === 'arbitrage' ? 'page' : undefined} onClick={() => setActiveSection('arbitrage')}><ArrowLeftRight className="h-4 w-4" />Арбитраж</Button>
          </nav>

          {activeSection === 'account' && <AccountSection onBackToArbitrage={() => setActiveSection('arbitrage')} />}
          {tickerError && <div className="mt-5 flex flex-col gap-2 rounded-lg border border-down/30 bg-down-soft px-4 py-3 sm:flex-row sm:items-center sm:justify-between"><div className="text-xs text-down">Ошибка загрузки части котировок: {tickerError}</div><Button variant="secondary" size="xs" onClick={() => void refreshAll()} loading={refreshing}>Повторить</Button></div>}

          {activeSection === 'arbitrage' && <ArbitrageSection />}
          {activeSection === 'analysis' && <>
          <section aria-label="Обзор рынка" className="mt-6">
            <form onSubmit={(event) => void addTicker(event)} className="mobile-watchlist-form mb-3 flex flex-col gap-2 sm:flex-row sm:items-start">
              <div className="mobile-watchlist-fields flex flex-1 items-center gap-2"><div className="mobile-ticker-field relative w-full max-w-sm"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" /><Input aria-label="Поиск монеты по тикеру" placeholder="Тикер, например ETH или GRAMUSDT" value={newTicker} onChange={(event) => setNewTicker(event.target.value)} className="pl-9" /></div><Button type="submit" size="sm" loading={tickerSearchLoading} disabled={tickerSearchLoading} className="mobile-add-button"><Plus className="mr-1 h-4 w-4" />Добавить</Button></div>
              {watchlistError && <p role="alert" className="text-xs text-down sm:pt-2">{watchlistError}</p>}
            </form>
            <div className="mobile-coin-grid grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">{symbols.map((item) => <div key={item} className="mobile-coin-card relative"><PriceCard meta={getSymbolMeta(item)} ticker={tickers[item] ?? null} active={item === symbol} onSelect={selectSymbol} />{symbols.length > 1 && <button type="button" aria-label={`Удалить ${item} из списка`} onClick={() => removeTicker(item)} className="mobile-coin-remove absolute right-2 top-2 z-10 rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground"><X className="h-3.5 w-3.5" /></button>}</div>)}</div>
          </section>

          <section aria-label="Технический анализ" className="mt-8">
            <div className="mobile-analysis-heading flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between"><div className="mobile-analysis-title flex items-center gap-2"><BarChart3 className="h-4 w-4 text-primary" /><h2 className="font-display text-lg font-semibold tracking-tight">Технический анализ</h2><span className="rounded-md bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">{meta.base}/USDT</span></div>
              <div className="mobile-control-groups flex flex-wrap items-center gap-2"><div role="tablist" aria-label="Выбор актива" className="mobile-symbol-tabs flex rounded-lg border border-border bg-card p-0.5">{symbols.map((item) => <button key={item} type="button" role="tab" aria-selected={item === symbol} onClick={() => selectSymbol(item)} className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors duration-fast ${item === symbol ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:bg-secondary hover:text-foreground'}`}>{getSymbolMeta(item).base}</button>)}</div>
              <div role="tablist" aria-label="Таймфрейм" className="mobile-interval-tabs flex rounded-lg border border-border bg-card p-0.5">{INTERVALS.map((item) => <button key={item} type="button" role="tab" aria-selected={item === timeframe} onClick={() => selectTimeframe(item)} className={`rounded-md px-2.5 py-1 font-mono text-[11px] font-medium transition-colors duration-fast ${item === timeframe ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:bg-secondary/70 hover:text-foreground'}`}>{INTERVAL_LABELS[item]}</button>)}</div></div>
            </div>
            <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_340px]">
              <div className="mobile-chart-panel panel min-w-0 self-start overflow-hidden"><div className="mobile-chart-heading flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-3 py-2.5 sm:px-4"><div className="flex items-baseline gap-2"><span className="font-display text-sm font-semibold tracking-tight">{meta.base}/USDT</span><span className="tabular font-mono text-xs text-muted-foreground">{referencePrice ? formatPrice(referencePrice, precision) : '—'}</span><span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">{INTERVAL_LABELS[timeframe]}</span></div><div className="mobile-chart-legend flex flex-wrap items-center gap-3 text-[10px] text-muted-foreground">EMA20 · EMA50 · EMA200</div></div>
                <div className="mobile-chart-stage relative h-[460px] w-full px-1 pb-1 sm:h-[500px] lg:h-[660px]">{candles.length ? <Suspense fallback={<div className="flex h-full items-center justify-center text-xs text-muted-foreground">Загрузка графика…</div>}><CandlestickChart candles={candles} ema20={indicators?.ema20 ?? []} ema50={indicators?.ema50 ?? []} ema200={indicators?.ema200 ?? []} rsi={indicators?.rsi ?? []} macd={indicators?.macd ?? []} interval={timeframe} precision={precision} /></Suspense> : <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">{analysisError ? <><AlertTriangle className="h-5 w-5 text-down" /><p className="text-xs text-muted-foreground">{analysisError}</p><Button variant="secondary" size="xs" onClick={() => void refreshAll()}>Повторить</Button></> : <><RefreshCw className="h-4 w-4 animate-spin text-muted-foreground" /><p className="text-xs text-muted-foreground">Загрузка свечных данных…</p></>}</div>}</div>
                <div className="mobile-chart-footer flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-3 py-2 sm:px-4"><span className="font-mono text-[10px] text-muted-foreground">RSI 14 · MACD 12·26·9</span><span className="text-[10px] text-muted-foreground/70">{candles.length ? `${candles.length} свечей · Binance` : 'Binance Public API'}</span></div>
              </div>
              <div className="mobile-indicator-column min-w-0 self-start"><IndicatorsPanel data={indicators} loading={analysisLoading} error={analysisError} timeframe={timeframe} onRetry={() => void refreshAll()} /></div>
            </div>
          </section>
          </>}
          <footer className="mt-10 border-t border-border/60 pt-5"><div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"><p className="flex items-start gap-2 text-xs text-muted-foreground"><ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />Только для образовательных целей. Не является финансовым советом.</p><p className="flex items-center gap-1.5 text-[11px] text-muted-foreground/70"><Info className="h-3 w-3" />Данные: Binance Public API · индикаторы рассчитаны на сервере</p></div></footer>
        </div>
      </main>
      <AlertDialog open={exitDialogOpen} onOpenChange={setExitDialogOpen}>
        <AlertDialogContent className="mobile-exit-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Подтвердите выход</AlertDialogTitle>
            <AlertDialogDescription>Вы действительно хотите выйти из приложения? Сессия аккаунта останется активной.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="mobile-exit-actions">
            <AlertDialogCancel className="min-h-11">Отмена</AlertDialogCancel>
            <AlertDialogAction className="mobile-exit-confirm min-h-11" onClick={() => { void App.exitApp().catch((error) => console.error('Не удалось закрыть приложение', error)) }}>ОК</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
