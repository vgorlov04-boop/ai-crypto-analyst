import 'server-only'

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { auth } from '@/auth'
import { prisma } from '@/lib/db'

const NATIVE_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1_000
const CHALLENGE_TTL_MS = 10 * 60 * 1_000

export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function secureEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8')
  const b = Buffer.from(right, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

export function randomBase64Url(bytes = 32): string {
  return randomBytes(bytes).toString('base64url')
}

export function isValidCodeVerifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9._~-]{43,128}$/.test(value)
}

export function isValidCodeChallenge(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
}

export function isValidState(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
}

export async function createMobileChallenge(state: string, codeChallenge: string): Promise<void> {
  const now = new Date()
  await prisma.$transaction([
    prisma.mobileAuthChallenge.deleteMany({ where: { expiresAt: { lte: now } } }),
    prisma.mobileAuthSession.deleteMany({ where: { expiresAt: { lte: now } } }),
  ])
  await prisma.mobileAuthChallenge.create({
    data: { stateHash: sha256(state), codeChallenge, expiresAt: new Date(now.getTime() + CHALLENGE_TTL_MS) },
  })
}

export async function issueMobileAuthorizationCode(state: string, userId: string): Promise<string | null> {
  const challenge = await prisma.mobileAuthChallenge.findUnique({ where: { stateHash: sha256(state) } })
  if (!challenge || challenge.expiresAt <= new Date() || challenge.userId || challenge.codeHash) return null
  const code = randomBase64Url()
  const update = await prisma.mobileAuthChallenge.updateMany({
    where: { id: challenge.id, userId: null, codeHash: null, expiresAt: { gt: new Date() } },
    data: { userId, codeHash: sha256(code) },
  })
  return update.count === 1 ? code : null
}

export async function exchangeMobileAuthorizationCode(state: string, code: string, verifier: string): Promise<{ token: string; expiresAt: Date } | null> {
  const now = new Date()
  const challenge = await prisma.mobileAuthChallenge.findUnique({ where: { stateHash: sha256(state) } })
  if (!challenge?.userId || !challenge.codeHash || challenge.expiresAt <= now) return null

  const expectedChallenge = createHash('sha256').update(verifier, 'utf8').digest('base64url')
  if (!secureEqual(challenge.codeChallenge, expectedChallenge) || !secureEqual(challenge.codeHash, sha256(code))) return null

  const token = randomBase64Url(48)
  const expiresAt = new Date(now.getTime() + NATIVE_SESSION_TTL_MS)
  const tokenHash = sha256(token)
  const consumed = await prisma.$transaction(async (tx) => {
    const deleted = await tx.mobileAuthChallenge.deleteMany({
      where: { id: challenge.id, userId: challenge.userId, codeHash: challenge.codeHash, expiresAt: { gt: now } },
    })
    if (deleted.count !== 1) return false
    await tx.mobileAuthSession.create({ data: { tokenHash, userId: challenge.userId!, expiresAt } })
    return true
  })
  return consumed ? { token, expiresAt } : null
}

function bearerToken(request: Request): string | null {
  const header = request.headers.get('authorization')
  const match = header?.match(/^Bearer ([A-Za-z0-9_-]{64})$/)
  return match?.[1] ?? null
}

export type AuthenticatedRequestUser = { userId: string; method: 'web' | 'native' }

/** Resolve a cookie session or a native opaque bearer; the raw native token is never stored server-side. */
export async function authenticatedRequestUser(request: Request): Promise<AuthenticatedRequestUser | null> {
  const token = bearerToken(request)
  if (token) {
    if (!isSecureRequest(request)) return null
    const now = new Date()
    const session = await prisma.mobileAuthSession.findUnique({
      where: { tokenHash: sha256(token) },
      select: { id: true, userId: true, expiresAt: true, lastUsedAt: true },
    })
    if (!session || session.expiresAt <= now) {
      if (session) await prisma.mobileAuthSession.deleteMany({ where: { id: session.id } })
      return null
    }
    if (now.getTime() - session.lastUsedAt.getTime() > 15 * 60 * 1_000) {
      await prisma.mobileAuthSession.updateMany({ where: { id: session.id }, data: { lastUsedAt: now } })
    }
    return { userId: session.userId, method: 'native' }
  }

  const session = await auth()
  return session?.user?.id ? { userId: session.user.id, method: 'web' } : null
}

export function hasSameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin')
  return Boolean(origin && origin === new URL(request.url).origin)
}

export function isSecureRequest(request: Request): boolean {
  const url = new URL(request.url)
  return url.protocol === 'https:' || request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() === 'https:'
    || ['localhost', '127.0.0.1'].includes(url.hostname)
}

export async function revokeNativeSession(request: Request): Promise<void> {
  const token = bearerToken(request)
  if (!token) return
  await prisma.mobileAuthSession.deleteMany({ where: { tokenHash: sha256(token) } })
}
