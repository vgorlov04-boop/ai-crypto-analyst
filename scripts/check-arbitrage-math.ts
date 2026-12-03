import assert from 'node:assert/strict'
import { calculateOpportunities } from '../apps/mobile/src/arbitrage-math'
import { EXCHANGES, type ExchangeFeeConfig, type ExchangeOrderBook } from '../lib/arbitrage/types'

const now = Date.now()
const rules = { minimumQuantity: 0.001, minimumNotional: 1, quantityStep: 0.001, priceTick: 0.01 }
const book = (exchange: string, ask = 100, bid = 101, depth = 10, extra = {}) => ({
  exchange, symbol: 'BTCUSDT', updatedAt: now, rules,
  asks: [{ price: ask, quantity: depth }], bids: [{ price: bid, quantity: depth }], ...extra,
}) as ExchangeOrderBook
const fees = Object.fromEntries(EXCHANGES.map(({ id }) => [id, {
  makerPercent: 0.1, takerPercent: 0.1, feeCurrencyBuy: 'quote' as const, feeCurrencySell: 'quote' as const, makerSource: 'exchange_api' as const, takerSource: 'exchange_api' as const,
}])) as Record<string, ExchangeFeeConfig>

const allBooks = EXCHANGES.map(({ id }) => book(id))
const allDirections = calculateOpportunities(allBooks, 100, fees, { now })
assert.equal(allDirections.length, 90, 'all unique exchange directions should be evaluated')
assert.equal(new Set(allDirections.map(({ buyExchange, sellExchange }) => `${buyExchange}>${sellExchange}`)).size, 90)

const pair = calculateOpportunities([book('binance', 100, 99), book('bybit', 102, 102)], 100, fees, { now })
const route = pair.find((item) => item.buyExchange === 'binance' && item.sellExchange === 'bybit')!
assert.ok(route)
assert.equal(route.buyCost, 100)
assert.equal(route.sellValue, 102)
assert.equal(route.buyFee, 0.1)
assert.ok(Math.abs((route.sellFee ?? 0) - 0.102) < 1e-10)
assert.ok(Math.abs((route.netProfit ?? 0) - 1.798) < 1e-10)
assert.equal(route.status, 'confirmed')

const unknownFees = { ...fees, bybit: { ...fees.bybit, takerPercent: null } }
const unknown = calculateOpportunities([book('binance', 100, 99), book('bybit', 102, 102)], 100, unknownFees, { now })
assert.equal(unknown.find((item) => item.buyExchange === 'binance' && item.sellExchange === 'bybit')?.netProfit, null)
assert.equal(unknown.find((item) => item.buyExchange === 'binance' && item.sellExchange === 'bybit')?.status, 'insufficient_data')

const unknownFeeAsset = { ...fees, bybit: { ...fees.bybit, feeCurrencyBuy: 'unknown' as const, feeCurrencySell: 'unknown' as const } }
const conditional = calculateOpportunities([book('binance', 100, 99), book('bybit', 102, 102)], 100, unknownFeeAsset, { now })
const conditionalRoute = conditional.find((item) => item.buyExchange === 'binance' && item.sellExchange === 'bybit')!
assert.equal(conditionalRoute.netProfit, null, 'do not claim a net result when fee deduction currency is not confirmed')
assert.equal(conditionalRoute.status, 'conditional')
assert.ok(conditionalRoute.unknownCosts.some((reason) => reason.includes('Валюта списания комиссии')))

const baseBuyFees = { ...fees, bybit: { ...fees.bybit, feeCurrencyBuy: 'base' as const, feeCurrencySell: 'quote' as const } }
const baseFeeRoute = calculateOpportunities([book('bybit', 100, 99), book('binance', 102, 102)], 100, baseBuyFees, { now })
  .find((item) => item.buyExchange === 'bybit' && item.sellExchange === 'binance')!
assert.ok(baseFeeRoute)
assert.ok(baseFeeRoute.sellQuantity < baseFeeRoute.quantity, 'a base-denominated buy fee must reduce sellable coin quantity')
assert.ok(baseFeeRoute.buyFee != null && baseFeeRoute.buyFee > 0, 'base fee should be reported as its quote value')
assert.ok(baseFeeRoute.netProfit != null, 'confirmed base-buy and quote-sell fees should allow a net result')
const baseSellFees = { ...fees, bybit: { ...fees.bybit, feeCurrencyBuy: 'quote' as const, feeCurrencySell: 'base' as const } }
const baseSellRoute = calculateOpportunities([book('binance', 100, 99), book('bybit', 102, 102)], 100, baseSellFees, { now })
  .find((item) => item.buyExchange === 'binance' && item.sellExchange === 'bybit')!
assert.ok(baseSellRoute)
assert.ok(baseSellRoute.sellQuantity < baseSellRoute.quantity, 'a base-denominated sell fee must be reserved from available coin')
assert.ok(baseSellRoute.sellFee != null && baseSellRoute.sellFee > 0, 'base sell fee should be reported as quote value')
assert.ok(baseSellRoute.netProfit != null, 'confirmed quote-buy and base-sell fees should allow a net result')

const partialBooks = [book('binance', 100, 99, 1), book('bybit', 102, 102, 1)]
const partial = calculateOpportunities(partialBooks, 200, fees, { now }).find((item) => item.buyExchange === 'binance' && item.sellExchange === 'bybit')!
assert.ok(partial?.partialFill, 'partial fill must reflect executable buy depth')

const stale = calculateOpportunities([book('binance'), book('bybit', 102, 102)], 100, fees, { now: now + 60_000 })
assert.equal(stale.length, 0, 'stale books must not produce opportunities')
console.log('PASS: 90 directions, quote/base fee currencies, separate buy/sell commissions, unknown-rate status, partial depth, stale-book exclusion')
