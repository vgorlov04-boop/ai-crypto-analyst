import 'server-only'

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import type { ExchangeId } from './types'
import { prisma } from '@/lib/db'

const ENCRYPTION_VERSION = 1
const ALGORITHM = 'aes-256-gcm'
const NONCE_BYTES = 12
const TAG_BYTES = 16
const EXCHANGE_IDS = new Set<ExchangeId>([
  'binance', 'bybit', 'okx', 'kucoin', 'gateio', 'bitget', 'mexc', 'htx', 'bingx', 'cryptocom',
])

export interface ExchangeCredentialSecrets {
  apiKey: string
  apiSecret: string
  apiPassphrase?: string
  readOnlyConfirmed: true
}

export interface StoredCredentialMetadata {
  exchange: ExchangeId
  createdAt: string
  updatedAt: string
  lastValidatedAt: string | null
}

interface EncryptedPayload {
  apiKey: string
  apiSecret: string
  apiPassphrase?: string
  readOnlyConfirmed: true
}

function encryptionKey(): Buffer {
  const encoded = process.env.ARBITRAGE_CREDENTIALS_ENCRYPTION_KEY
  if (!encoded) throw new Error('Server credential encryption is not configured.')
  const key = Buffer.from(encoded, 'base64')
  if (key.length !== 32 || key.toString('base64') !== encoded) {
    throw new Error('Server credential encryption configuration is invalid.')
  }
  return key
}

function assertOwnerAndExchange(ownerId: string, exchange: string): asserts exchange is ExchangeId {
  if (!ownerId.trim() || ownerId.length > 191 || /[\r\n\0]/.test(ownerId)) throw new Error('Authenticated owner is required.')
  if (!EXCHANGE_IDS.has(exchange as ExchangeId)) throw new Error('Unsupported exchange.')
}

function additionalData(ownerId: string, exchange: ExchangeId): Buffer {
  return Buffer.from(`arbitrage-api-credential:v${ENCRYPTION_VERSION}:${ownerId}:${exchange}`, 'utf8')
}

function encrypt(ownerId: string, exchange: ExchangeId, secrets: ExchangeCredentialSecrets) {
  const key = encryptionKey()
  const iv = randomBytes(NONCE_BYTES)
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES })
  cipher.setAAD(additionalData(ownerId, exchange))
  const plaintext = Buffer.from(JSON.stringify(secrets), 'utf8')
  try {
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()])
    return { iv, ciphertext }
  } finally {
    plaintext.fill(0)
    key.fill(0)
  }
}

function decrypt(ownerId: string, exchange: ExchangeId, iv: Uint8Array, payload: Uint8Array): ExchangeCredentialSecrets {
  if (iv.byteLength !== NONCE_BYTES || payload.byteLength <= TAG_BYTES) throw new Error('Stored credential record is invalid.')
  const key = encryptionKey()
  const data = Buffer.from(payload)
  try {
    const ciphertext = data.subarray(0, data.length - TAG_BYTES)
    const tag = data.subarray(data.length - TAG_BYTES)
    const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(iv), { authTagLength: TAG_BYTES })
    decipher.setAAD(additionalData(ownerId, exchange))
    decipher.setAuthTag(tag)
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    try {
      const decoded: unknown = JSON.parse(plaintext.toString('utf8'))
      if (!decoded || typeof decoded !== 'object') throw new Error('Stored credential record is invalid.')
      const secrets = decoded as Partial<EncryptedPayload>
      if (typeof secrets.apiKey !== 'string' || !secrets.apiKey || typeof secrets.apiSecret !== 'string' || !secrets.apiSecret
        || (secrets.apiPassphrase !== undefined && typeof secrets.apiPassphrase !== 'string') || secrets.readOnlyConfirmed !== true) {
        throw new Error('Stored credential record is invalid.')
      }
      return { apiKey: secrets.apiKey, apiSecret: secrets.apiSecret, ...(secrets.apiPassphrase ? { apiPassphrase: secrets.apiPassphrase } : {}), readOnlyConfirmed: true }
    } finally {
      plaintext.fill(0)
    }
  } finally {
    key.fill(0)
    data.fill(0)
  }
}

/** Store only credentials belonging to a server-verified session subject. Never call with a client-supplied owner id. */
export async function saveExchangeCredential(ownerId: string, exchange: string, secrets: ExchangeCredentialSecrets): Promise<StoredCredentialMetadata> {
  assertOwnerAndExchange(ownerId, exchange)
  if (secrets.readOnlyConfirmed !== true) throw new Error('Only credentials explicitly confirmed as read-only may be stored.')
  if (!secrets.apiKey.trim() || !secrets.apiSecret.trim() || secrets.apiKey.length > 256 || secrets.apiSecret.length > 512
    || (secrets.apiPassphrase !== undefined && secrets.apiPassphrase.length > 512)) {
    throw new Error('Credential payload is invalid.')
  }
  const encrypted = encrypt(ownerId, exchange, secrets)
  const row = await prisma.arbitrageApiCredential.upsert({
    where: { ownerId_exchange: { ownerId, exchange } },
    create: { ownerId, exchange, ciphertext: encrypted.ciphertext, iv: encrypted.iv, encryptionVersion: ENCRYPTION_VERSION },
    update: { ciphertext: encrypted.ciphertext, iv: encrypted.iv, encryptionVersion: ENCRYPTION_VERSION, lastValidatedAt: null },
    select: { exchange: true, createdAt: true, updatedAt: true, lastValidatedAt: true },
  })
  return metadata(row)
}

/** This decrypted result must remain server-only and must never be serialized into an API response. */
export async function getExchangeCredential(ownerId: string, exchange: string): Promise<ExchangeCredentialSecrets | null> {
  assertOwnerAndExchange(ownerId, exchange)
  const row = await prisma.arbitrageApiCredential.findUnique({
    where: { ownerId_exchange: { ownerId, exchange } },
    select: { ciphertext: true, iv: true, encryptionVersion: true },
  })
  if (!row) return null
  if (row.encryptionVersion !== ENCRYPTION_VERSION) throw new Error('Stored credential encryption version is unsupported.')
  return decrypt(ownerId, exchange, row.iv, row.ciphertext)
}

/** Metadata only: API keys, ciphertext, and secrets are deliberately excluded. */
export async function listExchangeCredentialMetadata(ownerId: string): Promise<StoredCredentialMetadata[]> {
  if (!ownerId || ownerId.length > 191) throw new Error('Authenticated owner is required.')
  const rows = await prisma.arbitrageApiCredential.findMany({
    where: { ownerId }, orderBy: { exchange: 'asc' },
    select: { exchange: true, createdAt: true, updatedAt: true, lastValidatedAt: true },
  })
  return rows.filter((row) => EXCHANGE_IDS.has(row.exchange as ExchangeId)).map(metadata)
}

export async function deleteExchangeCredential(ownerId: string, exchange: string): Promise<void> {
  assertOwnerAndExchange(ownerId, exchange)
  await prisma.arbitrageApiCredential.deleteMany({ where: { ownerId, exchange } })
}

export async function markExchangeCredentialValidated(ownerId: string, exchange: string): Promise<void> {
  assertOwnerAndExchange(ownerId, exchange)
  await prisma.arbitrageApiCredential.updateMany({ where: { ownerId, exchange }, data: { lastValidatedAt: new Date() } })
}

function metadata(row: { exchange: string; createdAt: Date; updatedAt: Date; lastValidatedAt: Date | null }): StoredCredentialMetadata {
  return {
    exchange: row.exchange as ExchangeId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    lastValidatedAt: row.lastValidatedAt?.toISOString() ?? null,
  }
}
