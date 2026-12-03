export interface ExchangeApiCredential {
  exchange: string
  apiKey: string
  apiSecret: string
  apiPassphrase?: string
  /** Explicit user confirmation; legacy vault entries remain blocked until confirmed. */
  readOnlyConfirmed?: boolean
}

export interface EncryptedFeeVault {
  version: 1
  algorithm: 'AES-GCM-256/PBKDF2-SHA256'
  iterations: 310_000
  salt: string
  iv: string
  ciphertext: string
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value)
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

async function deriveVaultKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

export async function encryptFeeVault(passphrase: string, credentials: ExchangeApiCredential[]): Promise<EncryptedFeeVault> {
  if (passphrase.trim().length < 12) throw new Error('Пароль хранилища должен содержать не менее 12 символов.')
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveVaultKey(passphrase, salt, 310_000)
  const plaintext = new TextEncoder().encode(JSON.stringify(credentials))
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext)
  plaintext.fill(0)
  return {
    version: 1,
    algorithm: 'AES-GCM-256/PBKDF2-SHA256',
    iterations: 310_000,
    salt: encodeBase64(salt),
    iv: encodeBase64(iv),
    ciphertext: encodeBase64(new Uint8Array(ciphertext)),
  }
}

export async function decryptFeeVault(vault: EncryptedFeeVault, passphrase: string): Promise<ExchangeApiCredential[]> {
  if (vault.version !== 1 || vault.algorithm !== 'AES-GCM-256/PBKDF2-SHA256' || vault.iterations < 310_000 || vault.iterations > 1_000_000) {
    throw new Error('Формат хранилища API-ключей не поддерживается.')
  }
  try {
    const key = await deriveVaultKey(passphrase, decodeBase64(vault.salt), vault.iterations)
    const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decodeBase64(vault.iv) }, key, decodeBase64(vault.ciphertext))
    const parsed: unknown = JSON.parse(new TextDecoder().decode(decrypted))
    if (!Array.isArray(parsed) || parsed.some((entry) => !entry || typeof entry.exchange !== 'string' || typeof entry.apiKey !== 'string' || typeof entry.apiSecret !== 'string')) {
      throw new Error('Некорректное содержимое хранилища.')
    }
    return parsed as ExchangeApiCredential[]
  } catch {
    throw new Error('Не удалось открыть хранилище. Проверьте пароль.')
  }
}
