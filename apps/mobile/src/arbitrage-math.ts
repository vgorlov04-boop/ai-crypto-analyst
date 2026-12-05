import { quoteIsFresh, type ExchangeFeeConfig, type ExchangeId, type ExchangeOrderBook, type OrderBookLevel, type TransferNetwork } from '../../../lib/arbitrage/types'

export interface ArbitrageOpportunity {
  status: 'confirmed' | 'conditional' | 'loss_making' | 'insufficient_data'
  buyExchange: ExchangeId
  sellExchange: ExchangeId
  buyPrice: number
  sellPrice: number
  quantity: number
  sellQuantity: number
  notional: number
  minimumBuyNotional: number | null
  minimumSellNotional: number | null
  requestedNotional: number
  partialFill: boolean
  buyCost: number
  buyFee: number | null
  buyFeeMode: 'maker' | 'taker'
  sellValue: number
  sellFee: number | null
  sellFeeMode: 'maker' | 'taker'
  buySlippage: number
  sellSlippage: number
  withdrawalFeeCoin: number | null
  withdrawalFeeUsd: number | null
  networkFeeUsd: number | null
  totalExpenses: number | null
  knownExpenses: number
  transferFee: number | null
  grossSpread: number
  grossPercent: number
  netProfit: number | null
  netPercent: number | null
  unknownCosts: string[]
}

function costForQuantity(levels: OrderBookLevel[], targetQuantity: number): number | null {
  let remaining = targetQuantity
  let total = 0
  for (const level of levels) {
    const quantity = Math.min(remaining, level.quantity)
    total += quantity * level.price
    remaining -= quantity
    if (remaining <= targetQuantity * 1e-10) return total
  }
  return null
}

export function bookSideDepth(levels: OrderBookLevel[]): { quantity: number; quoteValue: number } {
  return levels.reduce((total, level) => {
    if (!Number.isFinite(level.price) || level.price <= 0 || !Number.isFinite(level.quantity) || level.quantity <= 0) return total
    total.quantity += level.quantity
    total.quoteValue += level.price * level.quantity
    return total
  }, { quantity: 0, quoteValue: 0 })
}

function minimumOrderNotional(rules: ExchangeOrderBook['rules'], levels: OrderBookLevel[]): number | null {
  if (rules?.minimumNotional != null) return rules.minimumNotional
  if (rules?.minimumQuantity == null || rules.quantityStep == null || rules.minimumQuantity <= 0 || rules.quantityStep <= 0) return null
  const steps = Math.ceil(rules.minimumQuantity / rules.quantityStep - 1e-10)
  const executableMinimumQuantity = steps * rules.quantityStep
  return costForQuantity(levels, executableMinimumQuantity)
}

function unknownMinimumQuantity(book: ExchangeOrderBook): string {
  const reason = book.exchange === 'cryptocom'
    ? 'публичный каталог Crypto.com не содержит min_quantity'
    : 'API не передал корректный минимум количества'
  return `Минимальный объём ордера не подтверждён: ${book.exchange} (${reason})`
}

function unknownMinimumNotional(book: ExchangeOrderBook): string {
  const rules = book.rules
  let reason: string
  if (!rules) reason = 'торговые правила биржи не загружены'
  else if (book.exchange === 'cryptocom' && rules.minimumQuantity == null && rules.minimumNotional == null) reason = 'публичный каталог Crypto.com не содержит min_notional или min_quantity'
  else if (rules.minimumQuantity == null) reason = 'нет minQty, чтобы оценить сумму по текущей цене'
  else if (rules.quantityStep == null) reason = 'не подтверждён шаг количества'
  else reason = 'глубины стакана недостаточно для оценки минимального количества'
  return `Минимальная сумма ордера не подтверждена: ${book.exchange} (${reason})`
}

function quantityForBudget(levels: OrderBookLevel[], budget: number): number {
  let remaining = budget
  let quantity = 0
  for (const level of levels) {
    const spend = Math.min(remaining, level.price * level.quantity)
    quantity += spend / level.price
    remaining -= spend
    if (remaining <= budget * 1e-10) break
  }
  return quantity
}

function decimalScale(value: number): number {
  const text = value.toString().toLowerCase()
  const exponent = Number(text.split('e')[1] ?? 0)
  const decimals = (text.split('e')[0].split('.')[1]?.length ?? 0) - exponent
  return 10 ** Math.max(0, decimals)
}

function gcd(a: number, b: number): number {
  let left = Math.abs(a); let right = Math.abs(b)
  while (right) [left, right] = [right, left % right]
  return left
}

function commonQuantityStep(a: number, b: number): number | null {
  if (!Number.isFinite(a) || a <= 0 || !Number.isFinite(b) || b <= 0) return null
  const scale = Math.max(decimalScale(a), decimalScale(b))
  const left = Math.round(a * scale); const right = Math.round(b * scale)
  if (!left || !right) return null
  return (left / gcd(left, right) * right) / scale
}

function floorToStep(quantity: number, step: number): number {
  return Math.floor((quantity + step * 1e-10) / step) * step
}

export function calculateOpportunities(
  books: ExchangeOrderBook[],
  notionalUsd: number,
  fees: Record<ExchangeId, ExchangeFeeConfig>,
  options: {
    buyFeeMode?: 'maker' | 'taker'
    sellFeeMode?: 'maker' | 'taker'
    transferMode?: 'prefunded' | 'onchain'
    networkId?: string
    networks?: TransferNetwork[]
    manualWithdrawalFeeCoin?: number | null
    manualNetworkConfirmed?: boolean
    now?: number
  } = {},
): ArbitrageOpportunity[] {
  if (!Number.isFinite(notionalUsd) || notionalUsd <= 0) return []
  const now = options.now ?? Date.now()
  const healthy = books.filter((book) => book.bids.length && book.asks.length && !book.error && quoteIsFresh(book.updatedAt, now))
  const opportunities: ArbitrageOpportunity[] = []
  for (const buy of healthy) for (const sell of healthy) {
    if (buy.exchange === sell.exchange) continue
    const transferRequired = options.transferMode === 'onchain'
    const sourceNetwork = options.networks?.find((network) => network.exchange === buy.exchange && network.id === options.networkId)
    const destinationNetwork = options.networks?.find((network) => network.exchange === sell.exchange && network.id === options.networkId)
    if (transferRequired && sourceNetwork && !sourceNetwork.withdrawEnabled) continue
    if (transferRequired && destinationNetwork && !destinationNetwork.depositEnabled) continue
    const buyConfig = fees[buy.exchange]
    const sellConfig = fees[sell.exchange]
    const buyFeeMode = options.buyFeeMode ?? 'taker'
    const sellFeeMode = options.sellFeeMode ?? 'taker'
    const buyRate = buyFeeMode === 'maker' ? buyConfig?.makerBuyPercent ?? buyConfig?.makerPercent : buyConfig?.takerBuyPercent ?? buyConfig?.takerPercent
    const sellRate = sellFeeMode === 'maker' ? sellConfig?.makerSellPercent ?? sellConfig?.makerPercent : sellConfig?.takerSellPercent ?? sellConfig?.takerPercent
    const buyFeeCurrency = buyConfig?.feeCurrencyBuy ?? buyConfig?.feeCurrency ?? 'unknown'
    const sellFeeCurrency = sellConfig?.feeCurrencySell ?? sellConfig?.feeCurrency ?? 'unknown'
    const buyBaseFeeRate = buyFeeCurrency === 'base' && buyRate !== null ? Math.max(0, buyRate) / 100 : 0
    const sellBaseFeeRate = sellFeeCurrency === 'base' && sellRate !== null ? Math.max(0, sellRate) / 100 : 0
    const apiHasWithdrawalFee = sourceNetwork && (sourceNetwork.withdrawalFeeCoin != null || sourceNetwork.minimumWithdrawalFeeCoin != null || sourceNetwork.withdrawalFeeRate != null)
    const availableSellQuantity = sell.bids.reduce((sum, level) => sum + level.quantity, 0)
    const buyQuantity = quantityForBudget(buy.asks, notionalUsd)
    const fixedWithdrawalFee = Math.max(sourceNetwork?.withdrawalFeeCoin ?? 0, sourceNetwork?.minimumWithdrawalFeeCoin ?? 0)
    const withdrawalRate = sourceNetwork?.withdrawalFeeRate ?? 0
    let withdrawalFeeCoin = !transferRequired ? 0 : options.manualWithdrawalFeeCoin != null ? options.manualWithdrawalFeeCoin : apiHasWithdrawalFee ? Math.max(fixedWithdrawalFee, buyQuantity * withdrawalRate) : null
    const sellCapacityInBase = availableSellQuantity * (1 + sellBaseFeeRate)
    const rawQuantity = Math.min(buyQuantity, (sellCapacityInBase + (transferRequired && withdrawalFeeCoin !== null ? withdrawalFeeCoin : 0)) / (1 - buyBaseFeeRate))
    const buyStep = buy.rules?.quantityStep ?? null
    const sellStep = sell.rules?.quantityStep ?? null
    const matchedStep = commonQuantityStep(buyStep ?? 0, sellStep ?? 0)
    let quantity = rawQuantity
    if (!transferRequired && matchedStep !== null) quantity = floorToStep(quantity, matchedStep)
    else if (transferRequired && buyStep !== null) quantity = floorToStep(quantity, buyStep)
    if (quantity <= 0) continue
    const acquiredQuantity = quantity * (1 - buyBaseFeeRate)
    const depositQuantity = acquiredQuantity - (withdrawalFeeCoin ?? 0)
    if (transferRequired && sourceNetwork?.minimumWithdrawalAmountCoin != null && quantity < sourceNetwork.minimumWithdrawalAmountCoin) continue
    if (transferRequired && destinationNetwork?.minimumDepositAmountCoin != null && depositQuantity < destinationNetwork.minimumDepositAmountCoin) continue
    if (transferRequired && options.manualWithdrawalFeeCoin == null && apiHasWithdrawalFee) withdrawalFeeCoin = Math.max(fixedWithdrawalFee, quantity * withdrawalRate)
    const buyCost = costForQuantity(buy.asks, quantity)
    if (buyCost === null || buyCost <= 0) continue
    if (withdrawalFeeCoin !== null && (withdrawalFeeCoin < 0 || withdrawalFeeCoin >= quantity)) continue
    const sellQuantityTarget = Math.max(0, depositQuantity / (1 + sellBaseFeeRate))
    const sellQuantity = sellStep !== null ? floorToStep(sellQuantityTarget, sellStep) : sellQuantityTarget
    if (sellQuantity <= 0) continue
    const sellValue = costForQuantity(sell.bids, sellQuantity)
    if (sellValue === null) continue
    const buyRules = buy.rules
    const sellRules = sell.rules
    const minimumBuyNotional = minimumOrderNotional(buyRules, buy.asks)
    const minimumSellNotional = minimumOrderNotional(sellRules, sell.bids)
    if ((buyRules?.minimumQuantity != null && quantity + 1e-12 < buyRules.minimumQuantity)
      || (sellRules?.minimumQuantity != null && sellQuantity + 1e-12 < sellRules.minimumQuantity)
      || (minimumBuyNotional != null && buyCost + 1e-12 < minimumBuyNotional)
      || (minimumSellNotional != null && sellValue + 1e-12 < minimumSellNotional)) continue
    const buyFee = buyRate == null || buyFeeCurrency === 'unknown'
      ? null
      : buyFeeCurrency === 'quote' ? buyCost * buyRate / 100 : quantity * buyBaseFeeRate * (buyCost / quantity)
    const sellFee = sellRate == null || sellFeeCurrency === 'unknown'
      ? null
      : sellFeeCurrency === 'quote' ? sellValue * sellRate / 100 : sellQuantity * sellBaseFeeRate * (sellValue / sellQuantity)
    // The withdrawn coin is already reflected by selling fewer units than we
    // bought. Keep its quote value for display, but do not subtract it again
    // from P&L or knownExpenses.
    const withdrawalFeeUsd = !transferRequired ? 0 : withdrawalFeeCoin === null ? null : withdrawalFeeCoin * (buyCost / quantity)
    const transferFee = !transferRequired ? 0 : withdrawalFeeUsd
    // Gross opportunity is measured on executable quantities, including the
    // bought amount consumed by a withdrawal and any unsellable step remainder.
    const grossSpread = sellQuantity * sell.bids[0].price - quantity * buy.asks[0].price
    const buySlippage = Math.max(0, buyCost - quantity * buy.asks[0].price)
    const sellSlippage = Math.max(0, sellQuantity * sell.bids[0].price - sellValue)
    const networkKnown = !transferRequired || Boolean(options.networkId && ((sourceNetwork && destinationNetwork && sourceNetwork.withdrawEnabled && destinationNetwork.depositEnabled) || options.manualNetworkConfirmed))
    const unknownCosts = [
      buyRate === null ? `Комиссия ${buyFeeMode} при покупке: ${buy.exchange} (ставка неизвестна)` : buyFeeCurrency === 'unknown' ? `Валюта списания комиссии при покупке неизвестна: ${buy.exchange}` : '',
      sellRate === null ? `Комиссия ${sellFeeMode} при продаже: ${sell.exchange} (ставка неизвестна)` : sellFeeCurrency === 'unknown' ? `Валюта списания комиссии при продаже неизвестна: ${sell.exchange}` : '',
      (buyRules?.minimumQuantity == null || buyRules.minimumQuantity <= 0) && !(buy.exchange === 'bybit' && buyRules?.minimumNotional != null) ? unknownMinimumQuantity(buy) : '',
      (sellRules?.minimumQuantity == null || sellRules.minimumQuantity <= 0) && !(sell.exchange === 'bybit' && sellRules?.minimumNotional != null) ? unknownMinimumQuantity(sell) : '',
      minimumBuyNotional == null ? unknownMinimumNotional(buy) : '',
      minimumSellNotional == null ? unknownMinimumNotional(sell) : '',
      buyStep == null ? `Точность количества не подтверждена: ${buy.exchange}` : '',
      sellStep == null ? `Точность количества не подтверждена: ${sell.exchange}` : '',
      buy.rules?.priceTick == null || buy.rules.priceTick <= 0 ? `Точность цены не подтверждена: ${buy.exchange}` : '',
      sell.rules?.priceTick == null || sell.rules.priceTick <= 0 ? `Точность цены не подтверждена: ${sell.exchange}` : '',
      !transferRequired && matchedStep === null ? 'Нельзя подтвердить общий шаг количества для обеих бирж' : '',
      transferRequired && (buyStep === null || sellStep === null) ? 'Нельзя подтвердить точность количества при переводе' : '',
      transferRequired && !options.networkId ? 'Сеть перевода не выбрана' : '',
      transferRequired && options.networkId && !networkKnown ? 'Вывод/депозит для этой сети не подтверждён API' : '',
      transferRequired && withdrawalFeeCoin === null ? 'Комиссия вывода и сети неизвестна' : '',
    ].filter(Boolean)
    // Base-asset fees reduce the executable quantity above and are therefore
    // already reflected in grossSpread; only quote-denominated fees are
    // deducted separately from quote proceeds/cost.
    const knownExpenses = buySlippage + sellSlippage + (buyFeeCurrency === 'quote' ? buyFee ?? 0 : 0) + (sellFeeCurrency === 'quote' ? sellFee ?? 0 : 0)
    const totalExpenses = unknownCosts.length ? null : knownExpenses
    const netProfit = totalExpenses === null ? null : grossSpread - totalExpenses
    // Base-asset buy fees reduce the sellable quantity above; only a
    // quote-denominated fee increases the quote capital spent.
    const netCost = buyCost + (buyFeeCurrency === 'quote' ? buyFee ?? 0 : 0)
    opportunities.push({
      status: totalExpenses === null
        ? (buyRate === null || sellRate === null || minimumBuyNotional === null || minimumSellNotional === null || buyStep === null || sellStep === null ? 'insufficient_data' : 'conditional')
        : netProfit! < 0 ? 'loss_making' : 'confirmed',
      buyExchange: buy.exchange, sellExchange: sell.exchange,
      buyPrice: buyCost / quantity, sellPrice: sellValue / Math.max(sellQuantity, Number.EPSILON), quantity, sellQuantity, notional: buyCost,
      minimumBuyNotional, minimumSellNotional, requestedNotional: notionalUsd, partialFill: buyCost + Math.max(1e-8, notionalUsd * 1e-10) < notionalUsd,
      buyCost, buyFee, buyFeeMode, sellValue, sellFee, sellFeeMode, buySlippage, sellSlippage,
      withdrawalFeeCoin, withdrawalFeeUsd, networkFeeUsd: withdrawalFeeUsd, totalExpenses, knownExpenses, transferFee,
      grossSpread, grossPercent: grossSpread / buyCost * 100,
      netProfit, netPercent: netProfit === null ? null : netProfit / (netCost || buyCost) * 100,
      unknownCosts,
    })
  }
  return opportunities.sort((a, b) => {
    // An unknown net result is never ranked by gross spread as if it were a
    // realized opportunity. Keep such routes after every fully costed route.
    if (a.netProfit !== null && b.netProfit === null) return -1
    if (a.netProfit === null && b.netProfit !== null) return 1
    if (a.netProfit === null || b.netProfit === null) return 0
    return (b.netProfit ?? 0) - (a.netProfit ?? 0) || (b.netPercent ?? 0) - (a.netPercent ?? 0)
  })
}
