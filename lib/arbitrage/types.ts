// Adapter IDs are strings so new exchange plugins can be registered without
// expanding a closed union throughout the mobile and API layers.
export type ExchangeId = string

export interface ExchangeDescriptor {
  id: ExchangeId
  name: string
  region: string
}

export const EXCHANGES: readonly ExchangeDescriptor[] = [
  { id: 'binance', name: 'Binance', region: 'Global' },
  { id: 'bybit', name: 'Bybit', region: 'Global' },
  { id: 'okx', name: 'OKX', region: 'Global' },
  { id: 'kucoin', name: 'KuCoin', region: 'Global' },
  { id: 'gateio', name: 'Gate.io', region: 'Global' },
  { id: 'bitget', name: 'Bitget', region: 'Global' },
  { id: 'mexc', name: 'MEXC', region: 'Global' },
  { id: 'htx', name: 'HTX', region: 'Global' },
  { id: 'bingx', name: 'BingX', region: 'Global' },
  { id: 'cryptocom', name: 'Crypto.com', region: 'Global' },
]

export interface ArbitrageMarket {
  symbol: string
  base: string
  quote: 'USDT'
  name: string
  exchanges: ExchangeId[]
  rules?: Partial<Record<ExchangeId, TradingPairRules>>
}

export interface TradingPairRules {
  minimumQuantity: number | null
  minimumNotional: number | null
  quantityStep: number | null
  priceTick: number | null
}

export interface OrderBookLevel {
  price: number
  quantity: number
}

export interface ExchangeOrderBook {
  exchange: ExchangeId
  symbol: string
  bids: OrderBookLevel[]
  asks: OrderBookLevel[]
  updatedAt: number
  error?: string
  rules?: TradingPairRules
}

export interface ExchangeFeeConfig {
  makerPercent: number | null
  takerPercent: number | null
  makerBuyPercent?: number | null
  takerBuyPercent?: number | null
  makerSellPercent?: number | null
  takerSellPercent?: number | null
  /** Currency in which the exchange deducts spot fees; fee-rate APIs often omit it. */
  feeCurrency?: 'quote' | 'base' | 'unknown'
  /** Side-specific fee asset when an exchange documents different BUY/SELL behavior. */
  feeCurrencyBuy?: 'quote' | 'base' | 'unknown'
  feeCurrencySell?: 'quote' | 'base' | 'unknown'
  makerSource: 'exchange_api' | 'account_api' | 'user' | 'unknown'
  takerSource: 'exchange_api' | 'account_api' | 'user' | 'unknown'
}

export interface PublicTradingFee {
  makerPercent: number | null
  takerPercent: number | null
  makerBuyPercent?: number | null
  takerBuyPercent?: number | null
  makerSellPercent?: number | null
  takerSellPercent?: number | null
  feeCurrency?: 'quote' | 'base' | 'unknown'
  feeCurrencyBuy?: 'quote' | 'base' | 'unknown'
  feeCurrencySell?: 'quote' | 'base' | 'unknown'
  /** Distinguishes public defaults from account-specific rates and local input. */
  source: 'public_api' | 'account_api' | 'user_input' | 'unknown'
  scope: 'symbol_default' | 'account' | 'user' | 'unknown'
  status: 'available' | 'partial' | 'auth_required' | 'auth_error' | 'public_api_unavailable' | 'pair_not_found' | 'api_error'
  reason: string | null
  retryable: boolean
  updatedAt: number | null
}

export interface TransferNetwork {
  exchange: ExchangeId
  id: string
  name: string
  withdrawEnabled: boolean
  depositEnabled: boolean
  withdrawalFeeCoin: number | null
  minimumWithdrawalFeeCoin: number | null
  withdrawalFeeRate: number | null
  minimumWithdrawalAmountCoin: number | null
  minimumDepositAmountCoin: number | null
  memoRequired: boolean
  feeSource: 'exchange_api' | 'unknown'
}

export interface ArbitrageQuoteSnapshot {
  books: ExchangeOrderBook[]
  supportedExchanges: ExchangeId[]
  sources: Record<ExchangeId, string | null>
}

export interface ExchangeFee {
  maker: number
  taker: number
}

export const EXCHANGE_NAMES: Record<ExchangeId, string> = Object.fromEntries(EXCHANGES.map(({ id, name }) => [id, name]))

export const DEFAULT_FEE_CONFIG: Record<ExchangeId, ExchangeFeeConfig> = {
  binance: { makerPercent: null, takerPercent: null, makerSource: 'unknown', takerSource: 'unknown' },
  bybit: { makerPercent: null, takerPercent: null, makerSource: 'unknown', takerSource: 'unknown' },
  okx: { makerPercent: null, takerPercent: null, makerSource: 'unknown', takerSource: 'unknown' },
  kucoin: { makerPercent: null, takerPercent: null, makerSource: 'unknown', takerSource: 'unknown' },
  gateio: { makerPercent: null, takerPercent: null, makerSource: 'unknown', takerSource: 'unknown' },
  bitget: { makerPercent: null, takerPercent: null, makerSource: 'unknown', takerSource: 'unknown' },
  mexc: { makerPercent: null, takerPercent: null, makerSource: 'unknown', takerSource: 'unknown' },
  htx: { makerPercent: null, takerPercent: null, makerSource: 'unknown', takerSource: 'unknown' },
  bingx: { makerPercent: null, takerPercent: null, makerSource: 'unknown', takerSource: 'unknown' },
  cryptocom: { makerPercent: null, takerPercent: null, makerSource: 'unknown', takerSource: 'unknown' },
}

const COIN_NAMES: Record<string, string> = {
  BTC: 'Bitcoin', ETH: 'Ethereum', USDT: 'Tether', BNB: 'BNB', SOL: 'Solana', XRP: 'XRP',
  USDC: 'USD Coin', ADA: 'Cardano', DOGE: 'Dogecoin', AVAX: 'Avalanche', TRX: 'TRON',
  DOT: 'Polkadot', LINK: 'Chainlink', TON: 'Toncoin', GRAM: 'Gram', LTC: 'Litecoin', BCH: 'Bitcoin Cash',
  SHIB: 'Shiba Inu', DAI: 'Dai', UNI: 'Uniswap', XLM: 'Stellar', ETC: 'Ethereum Classic',
  APT: 'Aptos', SUI: 'Sui', NEAR: 'NEAR Protocol', ICP: 'Internet Computer', FIL: 'Filecoin',
  ATOM: 'Cosmos', ARB: 'Arbitrum', OP: 'Optimism', INJ: 'Injective', AAVE: 'Aave',
  PEPE: 'Pepe', WIF: 'dogwifhat', FET: 'Artificial Superintelligence', RENDER: 'Render',
  HBAR: 'Hedera', VET: 'VeChain', ALGO: 'Algorand', SEI: 'Sei', TIA: 'Celestia',
  MKR: 'Maker', XMR: 'Monero', ZEC: 'Zcash', EOS: 'EOS', QNT: 'Quant', GRT: 'The Graph',
  ONDO: 'Ondo', JUP: 'Jupiter', BONK: 'Bonk', PENDLE: 'Pendle', ENA: 'Ethena',
}

export function getCoinName(base: string): string {
  return COIN_NAMES[base.toUpperCase()] ?? base.toUpperCase()
}

export function normalizeUsdtSymbol(raw: string): string | null {
  const normalized = raw.toUpperCase().replace(/[-_/]/g, '')
  return /^[A-Z0-9]{2,20}USDT$/.test(normalized) ? normalized : null
}

export function parseLevels(raw: unknown): OrderBookLevel[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((row): OrderBookLevel[] => {
    if (!Array.isArray(row) || row.length < 2) return []
    const price = Number(row[0])
    const quantity = Number(row[1])
    return Number.isFinite(price) && price > 0 && Number.isFinite(quantity) && quantity > 0 ? [{ price, quantity }] : []
  })
}

export function quoteIsFresh(updatedAt: number, now = Date.now(), maxAgeMs = 30_000): boolean {
  return Number.isFinite(updatedAt) && updatedAt > 0 && now - updatedAt <= maxAgeMs
}
