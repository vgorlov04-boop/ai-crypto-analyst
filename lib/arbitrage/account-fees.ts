import 'server-only'

import { createHash, createHmac } from 'node:crypto'
import type { ExchangeId, PublicTradingFee } from './types'

export interface ExchangeApiCredential {
  exchange: ExchangeId
  apiKey: string
  apiSecret: string
  apiPassphrase?: string
  readOnlyConfirmed: boolean
}

const MAX_API_TIME_MS = 8_000
const supportedAccountFees = new Set(['binance', 'bybit', 'okx', 'kucoin', 'gateio', 'bitget', 'mexc', 'htx', 'bingx', 'cryptocom'])

type ApiJson = Record<string, any>
class ExchangeRequestError extends Error {
  constructor(message: string, readonly status: 'auth_error' | 'api_error', readonly retryable = false) { super(message) }
}

function hmac(secret: string, message: string, digest: 'hex' | 'base64' = 'hex'): string {
  return createHmac('sha256', secret).update(message).digest(digest)
}

function safeApiMessage(payload: ApiJson, fallback: string, credentials?: ExchangeApiCredential): string {
  const error = payload.error
  let message = String(payload.msg ?? payload.retMsg ?? payload.message ?? payload.errMsg ?? payload['err-msg'] ?? payload.error_message ?? (typeof error === 'string' ? error : error?.message) ?? '').replace(/[\r\n\t]/g, ' ').slice(0, 180)
  for (const secret of [credentials?.apiKey, credentials?.apiSecret, credentials?.apiPassphrase]) {
    if (secret) message = message.split(secret).join('[redacted]')
  }
  return message || fallback
}

function classifyApiError(exchange: string, payload: ApiJson, httpStatus: number, credentials?: ExchangeApiCredential): ExchangeRequestError {
  const code = String(payload.code ?? payload.retCode ?? payload.error_code ?? '')
  const message = safeApiMessage(payload, `API вернул HTTP ${httpStatus || 'ошибку'}`, credentials)
  const authCodes: Record<string, Set<string>> = {
    bybit: new Set(['10003', '10004', '10005', '10007']),
    okx: new Set(['50110', '50111', '50112', '50113', '50114', '50119']),
    kucoin: new Set(['400001', '400002', '400003', '400004', '400005', '400006']),
    bitget: new Set(['40005', '40006', '40009', '40012', '40014']),
    mexc: new Set(['-2014', '-2015']),
    cryptocom: new Set(['40101', '40102', '40103']),
  }
  const authError = httpStatus === 401 || httpStatus === 403 || authCodes[exchange.toLowerCase()]?.has(code) === true
    || /invalid api|invalid key|invalid sign|signature|permission|unauthori[sz]ed|forbidden|api.?key|passphrase|access denied|read.?only/i.test(`${code} ${message}`)
  return new ExchangeRequestError(`${exchange}: ${authError ? 'ключ, подпись или право чтения отклонены' : message}.`, authError ? 'auth_error' : 'api_error', httpStatus === 429 || httpStatus >= 500)
}

async function requestJson(exchange: string, url: string, init: RequestInit, credentials: ExchangeApiCredential): Promise<ApiJson> {
  let lastError: unknown
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(MAX_API_TIME_MS) })
      const raw = await response.text()
      let payload: ApiJson
      try { payload = JSON.parse(raw) as ApiJson }
      catch { throw new ExchangeRequestError(`${exchange}: ответ комиссии не является JSON (HTTP ${response.status}).`, response.status === 401 || response.status === 403 ? 'auth_error' : 'api_error', response.status === 429 || response.status >= 500) }
      if (!response.ok) throw classifyApiError(exchange, payload, response.status, credentials)
      return payload
    } catch (error) {
      lastError = error
      const retryable = error instanceof ExchangeRequestError ? error.retryable : true
      if (!retryable || attempt === 1) break
      await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)))
    }
  }
  if (lastError instanceof ExchangeRequestError) throw lastError
  throw new ExchangeRequestError(`${exchange}: сетевой запрос комиссии завершился ошибкой или по тайм-ауту.`, 'api_error', true)
}

function percent(value: unknown): number | null {
  if ((typeof value !== 'number' && typeof value !== 'string') || (typeof value === 'string' && !value.trim())) return null
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric * 100 : null
}

function fraction(value: unknown): number | null {
  if ((typeof value !== 'number' && typeof value !== 'string') || (typeof value === 'string' && !value.trim())) return null
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric : null
}

function accountReport(makerPercent: number | null, takerPercent: number | null, reason: string, extras: Partial<PublicTradingFee> = {}): PublicTradingFee {
  const complete = Number.isFinite(makerPercent) && Number.isFinite(takerPercent)
  return {
    makerPercent, takerPercent, ...extras,
    source: 'account_api', scope: 'account', status: complete ? 'available' : 'partial',
    reason: complete ? reason : `${reason} API не вернул полную пару Maker/Taker.`,
    retryable: !complete, updatedAt: Date.now(),
  }
}

function assertCredentials(credentials: ExchangeApiCredential): void {
  if (!credentials.apiKey.trim() || !credentials.apiSecret.trim()) throw new ExchangeRequestError('Введите API Key и API Secret.', 'auth_error')
  if (credentials.readOnlyConfirmed !== true) throw new ExchangeRequestError('Сначала подтвердите, что для этого ключа выключены Trade и Withdraw.', 'auth_error')
  if (['okx', 'kucoin', 'bitget'].includes(credentials.exchange) && !credentials.apiPassphrase?.trim()) {
    throw new ExchangeRequestError(`${credentials.exchange}: для подписи этого API требуется passphrase.`, 'auth_error')
  }
  if (!supportedAccountFees.has(credentials.exchange)) throw new ExchangeRequestError('Для этой биржи не найден подтверждённый приватный endpoint комиссий.', 'api_error')
}

async function binanceFee(symbol: string, c: ExchangeApiCredential): Promise<PublicTradingFee> {
  const query = new URLSearchParams({ symbol, recvWindow: '5000', timestamp: String(Date.now()) }).toString()
  const signature = hmac(c.apiSecret, query)
  const p = await requestJson('Binance', `https://api.binance.com/api/v3/account/commission?${query}&signature=${signature}`, { headers: { 'X-MBX-APIKEY': c.apiKey, Accept: 'application/json' } }, c)
  const standard = p.standardCommission
  const special = p.specialCommission
  const tax = p.taxCommission
  if (!standard || !special || !tax) throw new ExchangeRequestError('Binance: в ответе отсутствует один из блоков standard/special/tax commission; точную ставку определить нельзя.', 'api_error')
  const sideRate = (mode: 'maker' | 'taker', side: 'buyer' | 'seller') => {
    const components = [standard[mode], standard[side], special[mode], special[side], tax[mode], tax[side]].map(fraction)
    return components.every((value): value is number => value !== null) ? components.reduce((sum, value) => sum + value, 0) * 100 : null
  }
  const makerBuyPercent = sideRate('maker', 'buyer')
  const makerSellPercent = sideRate('maker', 'seller')
  const takerBuyPercent = sideRate('taker', 'buyer')
  const takerSellPercent = sideRate('taker', 'seller')
  const makerPercent = makerBuyPercent === null || makerSellPercent === null ? null : Math.max(makerBuyPercent, makerSellPercent)
  const takerPercent = takerBuyPercent === null || takerSellPercent === null ? null : Math.max(takerBuyPercent, takerSellPercent)
  const discountEnabled = p.discount?.enabledForAccount === true && p.discount?.enabledForSymbol === true
  return accountReport(makerPercent, takerPercent,
    discountEnabled
      ? 'Персональная ставка пары с buyer/seller, special и tax компонентами. Для аккаунта включена оплата скидки отдельным активом; фактическое списание и достаточность баланса не подтверждаются, поэтому чистая доходность остаётся условной.'
      : 'Персональная ставка пары с buyer/seller, special и tax компонентами; fee asset соответствует получаемому активу Spot.',
    { makerBuyPercent, makerSellPercent, takerBuyPercent, takerSellPercent,
      feeCurrencyBuy: discountEnabled ? 'unknown' : 'base', feeCurrencySell: discountEnabled ? 'unknown' : 'quote' })
}

async function bybitFee(symbol: string, c: ExchangeApiCredential): Promise<PublicTradingFee> {
  const query = `category=spot&symbol=${encodeURIComponent(symbol)}`
  const timestamp = String(Date.now())
  const recvWindow = '5000'
  const signature = hmac(c.apiSecret, `${timestamp}${c.apiKey}${recvWindow}${query}`)
  const p = await requestJson('Bybit', `https://api.bybit.com/v5/account/fee-rate?${query}`, { headers: { 'X-BAPI-API-KEY': c.apiKey, 'X-BAPI-TIMESTAMP': timestamp, 'X-BAPI-RECV-WINDOW': recvWindow, 'X-BAPI-SIGN': signature, Accept: 'application/json' } }, c)
  if (Number(p.retCode) !== 0) throw classifyApiError('Bybit', p, 200, c)
  const row = p.result?.list?.find((item: ApiJson) => item.symbol === symbol)
  return row ? accountReport(percent(row.makerFeeRate), percent(row.takerFeeRate), `Персональная Maker/Taker ставка аккаунта для ${symbol}; fee asset Spot: base при покупке и quote при продаже.`, { feeCurrencyBuy: 'base', feeCurrencySell: 'quote' }) : accountReport(null, null, `Bybit не вернул ставку для ${symbol}.`)
}

async function okxFee(symbol: string, c: ExchangeApiCredential): Promise<PublicTradingFee> {
  const instId = `${symbol.replace(/USDT$/, '')}-USDT`
  const requestPath = `/api/v5/account/trade-fee?instType=SPOT&instId=${encodeURIComponent(instId)}`
  const timestamp = new Date().toISOString()
  const signature = hmac(c.apiSecret, `${timestamp}GET${requestPath}`, 'base64')
  const p = await requestJson('OKX', `https://www.okx.com${requestPath}`, { headers: { 'OK-ACCESS-KEY': c.apiKey, 'OK-ACCESS-SIGN': signature, 'OK-ACCESS-TIMESTAMP': timestamp, 'OK-ACCESS-PASSPHRASE': c.apiPassphrase!, Accept: 'application/json' } }, c)
  if (String(p.code) !== '0') throw classifyApiError('OKX', p, 200, c)
  const row = p.data?.[0]
  if (!row) return accountReport(null, null, `OKX не вернул тариф для ${instId}.`)
  const configPath = '/api/v5/account/config'
  const configTimestamp = new Date().toISOString()
  const configSignature = hmac(c.apiSecret, `${configTimestamp}GET${configPath}`, 'base64')
  const config = await requestJson('OKX', `https://www.okx.com${configPath}`, { headers: { 'OK-ACCESS-KEY': c.apiKey, 'OK-ACCESS-SIGN': configSignature, 'OK-ACCESS-TIMESTAMP': configTimestamp, 'OK-ACCESS-PASSPHRASE': c.apiPassphrase!, Accept: 'application/json' } }, c)
  if (String(config.code) !== '0' || !config.data?.[0] || !['0', '1'].includes(String(config.data[0].feeType))) {
    return accountReport(percent(row.maker), percent(row.taker), `Персональная комиссия OKX для ${instId}; feeType аккаунта не подтверждён через GET /api/v5/account/config.`, { feeCurrencyBuy: 'unknown', feeCurrencySell: 'unknown' })
  }
  const quoteFeeMode = String(config.data[0].feeType) === '1'
  return accountReport(percent(row.maker), percent(row.taker), `Персональная комиссия OKX для ${instId}; feeType=${config.data[0].feeType} получен из read-only account config.`, {
    feeCurrencyBuy: quoteFeeMode ? 'quote' : 'base', feeCurrencySell: 'quote',
  })
}

async function kucoinFee(symbol: string, c: ExchangeApiCredential): Promise<PublicTradingFee> {
  const pair = `${symbol.replace(/USDT$/, '')}-USDT`
  const endpoint = `/api/v1/trade-fees?symbols=${encodeURIComponent(pair)}`
  const timestamp = String(Date.now())
  const signature = hmac(c.apiSecret, `${timestamp}GET${endpoint}`, 'base64')
  const passphrase = hmac(c.apiSecret, c.apiPassphrase!, 'base64')
  const p = await requestJson('KuCoin', `https://api.kucoin.com${endpoint}`, { headers: { 'KC-API-KEY': c.apiKey, 'KC-API-SIGN': signature, 'KC-API-TIMESTAMP': timestamp, 'KC-API-PASSPHRASE': passphrase, 'KC-API-KEY-VERSION': '2', Accept: 'application/json' } }, c)
  if (String(p.code) !== '200000') throw classifyApiError('KuCoin', p, 200, c)
  const row = (p.data ?? []).find((item: ApiJson) => item.symbol === pair)
  return row ? accountReport(percent(row.makerFeeRate), percent(row.takerFeeRate), `Фактическая персональная ставка KuCoin для ${pair}.`) : accountReport(null, null, `KuCoin не вернул тариф для ${pair}.`)
}

async function gateFee(symbol: string, c: ExchangeApiCredential): Promise<PublicTradingFee> {
  const pair = `${symbol.replace(/USDT$/, '')}_USDT`
  const query = `currency_pairs=${encodeURIComponent(pair)}`
  const requestPath = '/api/v4/spot/batch_fee'
  const path = `${requestPath}?${query}`
  const timestamp = String(Math.floor(Date.now() / 1000))
  const bodyHash = createHash('sha512').update('').digest('hex')
  // Gate's URL and signed canonical path both contain the /api/v4 prefix once.
  const signString = `GET\n${requestPath}\n${query}\n${bodyHash}\n${timestamp}`
  const signature = createHmac('sha512', c.apiSecret).update(signString).digest('hex')
  const p = await requestJson('Gate.io', `https://api.gateio.ws${path}`, { headers: { KEY: c.apiKey, SIGN: signature, Timestamp: timestamp, Accept: 'application/json' } }, c)
  const row = p[pair]
  if (!row) return accountReport(null, null, `Gate.io не вернул ставку для ${pair}.`)
  return accountReport(percent(row.maker_fee), percent(row.taker_fee), `Персональная комиссия Gate.io для ${pair}.`)
}

async function bitgetFee(symbol: string, c: ExchangeApiCredential): Promise<PublicTradingFee> {
  const endpoint = `/api/v3/account/all-fee-rate?category=SPOT&symbol=${encodeURIComponent(symbol)}`
  const timestamp = String(Date.now())
  const signature = hmac(c.apiSecret, `${timestamp}GET${endpoint}`, 'base64')
  const p = await requestJson('Bitget', `https://api.bitget.com${endpoint}`, { headers: { 'ACCESS-KEY': c.apiKey, 'ACCESS-SIGN': signature, 'ACCESS-PASSPHRASE': c.apiPassphrase!, 'ACCESS-TIMESTAMP': timestamp, 'locale': 'en-US', 'Content-Type': 'application/json', Accept: 'application/json' } }, c)
  if (String(p.code) !== '00000') throw classifyApiError('Bitget', p, 200, c)
  const row = (p.data ?? []).find((item: ApiJson) => item.symbol === symbol)
  return row ? accountReport(percent(row.makerFeeRate), percent(row.takerFeeRate), `Фактическая персональная ставка Bitget для ${symbol}.`) : accountReport(null, null, `Bitget не вернул тариф для ${symbol}.`)
}

async function mexcFee(symbol: string, c: ExchangeApiCredential): Promise<PublicTradingFee> {
  const query = new URLSearchParams({ symbol, timestamp: String(Date.now()), recvWindow: '5000' }).toString()
  const signature = hmac(c.apiSecret, query)
  const p = await requestJson('MEXC', `https://api.mexc.com/api/v3/tradeFee?${query}&signature=${signature}`, { headers: { 'X-MEXC-APIKEY': c.apiKey, Accept: 'application/json' } }, c)
  if (p.code !== undefined && Number(p.code) !== 0) throw classifyApiError('MEXC', p, 200, c)
  const row = p.data ?? p
  return accountReport(percent(row.makerCommission), percent(row.takerCommission), `Персональная комиссия MEXC для ${symbol}.`)
}

function htxQuerySignature(secret: string, path: string, parameters: Record<string, string>): string {
  const canonical = Object.entries(parameters).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&')
  const message = `GET\napi.huobi.pro\n${path}\n${canonical}`
  return createHmac('sha256', secret).update(message).digest('base64')
}

async function htxFee(symbol: string, c: ExchangeApiCredential): Promise<PublicTradingFee> {
  const lowerSymbol = symbol.toLowerCase()
  const timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, '')
  const parameters = { AccessKeyId: c.apiKey, SignatureMethod: 'HmacSHA256', SignatureVersion: '2', Timestamp: timestamp, symbols: lowerSymbol }
  const signature = htxQuerySignature(c.apiSecret, '/v2/reference/transact-fee-rate', parameters)
  const query = new URLSearchParams({ ...parameters, Signature: signature }).toString()
  const p = await requestJson('HTX', `https://api.huobi.pro/v2/reference/transact-fee-rate?${query}`, { headers: { Accept: 'application/json' } }, c)
  if (Number(p.code) !== 200) throw classifyApiError('HTX', p, 200, c)
  const row = (p.data ?? []).find((item: ApiJson) => String(item.symbol).toLowerCase() === lowerSymbol)
  return row ? accountReport(percent(row.actualMakerRate ?? row.makerFeeRate), percent(row.actualTakerRate ?? row.takerFeeRate), `Фактическая ставка HTX для ${lowerSymbol}.`) : accountReport(null, null, `HTX не вернул тариф для ${lowerSymbol}.`)
}

async function bingxFee(symbol: string, c: ExchangeApiCredential): Promise<PublicTradingFee> {
  const timestamp = String(Date.now())
  const parameters = new URLSearchParams({ symbol: `${symbol.replace(/USDT$/, '')}-USDT`, timestamp }).toString()
  const signature = hmac(c.apiSecret, parameters)
  const p = await requestJson('BingX', `https://open-api.bingx.com/openApi/spot/v1/user/commissionRate?${parameters}&signature=${signature}`, {
    headers: { 'X-BX-APIKEY': c.apiKey, Accept: 'application/json' },
  }, c)
  if (Number(p.code) !== 0) throw classifyApiError('BingX', p, 200, c)
  const row = p.data ?? {}
  return accountReport(percent(row.makerCommissionRate), percent(row.takerCommissionRate), `Персональная комиссия BingX для ${row.symbol ?? symbol}.`)
}

async function cryptoComFee(symbol: string, c: ExchangeApiCredential): Promise<PublicTradingFee> {
  const id = Date.now()
  const nonce = Date.now()
  const method = 'private/get-instrument-fee-rate'
  const instrumentName = `${symbol.replace(/USDT$/, '')}_USDT`
  const parameterString = `instrument_name${instrumentName}`
  const signature = hmac(c.apiSecret, `${method}${id}${c.apiKey}${parameterString}${nonce}`)
  const p = await requestJson('Crypto.com', `https://api.crypto.com/exchange/v1/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ id, method, api_key: c.apiKey, params: { instrument_name: instrumentName }, nonce, sig: signature }),
  }, c)
  if (Number(p.code) !== 0) throw classifyApiError('Crypto.com', p, 200, c)
  const row = p.result ?? {}
  const maker = row.effective_maker_rate_bps === undefined ? null : Number(row.effective_maker_rate_bps) / 100
  const taker = row.effective_taker_rate_bps === undefined ? null : Number(row.effective_taker_rate_bps) / 100
  return accountReport(Number.isFinite(maker) ? maker : null, Number.isFinite(taker) ? taker : null, `Персональная комиссия Crypto.com для пары ${instrumentName}.`)
}

const providers: Record<string, (symbol: string, credentials: ExchangeApiCredential) => Promise<PublicTradingFee>> = {
  binance: binanceFee,
  bybit: bybitFee,
  okx: okxFee,
  kucoin: kucoinFee,
  gateio: gateFee,
  bitget: bitgetFee,
  mexc: mexcFee,
  htx: htxFee,
  bingx: bingxFee,
  cryptocom: cryptoComFee,
}

export async function fetchAccountTradingFees(symbol: string, credentials: ExchangeApiCredential[]): Promise<Partial<Record<ExchangeId, PublicTradingFee>>> {
  const unique = new Map(credentials.map((item) => [item.exchange, item]))
  const results = await Promise.all([...unique.entries()].map(async ([exchange, credential]) => {
    const provider = providers[exchange]
    try {
      assertCredentials(credential)
      return [exchange, await provider(symbol, credential)] as const
    } catch (error) {
      const known = error instanceof ExchangeRequestError ? error : new ExchangeRequestError(`${exchange}: неожиданный ответ приватного fee API.`, 'api_error')
      return [exchange, {
        makerPercent: null, takerPercent: null, source: 'unknown', scope: 'account', status: known.status,
        reason: known.message, retryable: known.retryable, updatedAt: Date.now(),
      } satisfies PublicTradingFee] as const
    }
  }))
  return Object.fromEntries(results)
}
