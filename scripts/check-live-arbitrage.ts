import { EXCHANGES, type ExchangeFeeConfig } from '../lib/arbitrage/types'
import { fetchArbitrageBooks, fetchArbitrageCostData, searchArbitrageMarkets } from '../lib/arbitrage/exchanges'
import { calculateOpportunities } from '../apps/mobile/src/arbitrage-math'

async function main() {
const ids = EXCHANGES.map(({ id }) => id)
for (const symbol of ['BTCUSDT', 'ETHUSDT']) {
const [marketResult, snapshot, costs] = await Promise.all([
  searchArbitrageMarkets(symbol, ids),
  fetchArbitrageBooks(symbol, ids),
  fetchArbitrageCostData(symbol, ids),
])
const fees = Object.fromEntries(ids.map((id) => {
  const fee = costs.tradingFees[id]
  return [id, {
    makerPercent: fee.makerPercent, takerPercent: fee.takerPercent,
    makerBuyPercent: fee.makerBuyPercent, makerSellPercent: fee.makerSellPercent,
    takerBuyPercent: fee.takerBuyPercent, takerSellPercent: fee.takerSellPercent,
    feeCurrencyBuy: fee.feeCurrencyBuy, feeCurrencySell: fee.feeCurrencySell, feeCurrency: fee.feeCurrency,
    makerSource: fee.source === 'public_api' ? 'exchange_api' : 'unknown',
    takerSource: fee.source === 'public_api' ? 'exchange_api' : 'unknown',
  } satisfies ExchangeFeeConfig]
}))
const opportunities = calculateOpportunities(snapshot.books, 100, fees, { transferMode: 'prefunded' })
for (const id of ids) {
  const market = marketResult.markets.find((row) => row.symbol === symbol)
  const book = snapshot.books.find((row) => row.exchange === id)
  const fee = costs.tradingFees[id]
  console.log(JSON.stringify({ symbol, exchange: id, market: Boolean(market?.exchanges.includes(id)), sourceError: marketResult.sources[id], book: book?.asks.length && book?.bids.length ? 'ok' : book?.error ?? 'unavailable', bid: book?.bids[0]?.price ?? null, ask: book?.asks[0]?.price ?? null, minQty: book?.rules?.minimumQuantity ?? null, minNotional: book?.rules?.minimumNotional ?? null, qtyStep: book?.rules?.quantityStep ?? null, priceTick: book?.rules?.priceTick ?? null, makerPct: fee.makerPercent, takerPct: fee.takerPercent, feeStatus: fee.status, feeReason: fee.reason }))
}
console.log(JSON.stringify({ symbol, pairCount: marketResult.markets.length, supportedExchanges: snapshot.supportedExchanges, directionCount: opportunities.length, knownNetCount: opportunities.filter((item) => item.netProfit !== null).length, unknownNetCount: opportunities.filter((item) => item.netProfit === null).length, profitableNetCount: opportunities.filter((item) => item.netProfit !== null && item.netProfit > 0).length }))
}

}
void main().catch((error) => { console.error(error instanceof Error ? error.message : 'Live API check failed'); process.exitCode = 1 })
