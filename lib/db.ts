import { PrismaClient } from '@prisma/client'

function normalizedDatabaseUrl(value: string | undefined): string | undefined {
  if (!value) return undefined

  const trimBoundaryCharacters = (input: string) =>
    input.replace(/^[\\s\\p{Cf}\\p{Cc}]+|[\\s\\p{Cf}\\p{Cc}]+$/gu, '')

  let url = trimBoundaryCharacters(value)

  // Accept a copied .env line as well as the raw Vercel environment value.
  const envAssignment = url.match(/^(?:export\\s+)?DATABASE_URL\\s*=\\s*([\\s\\S]*)$/i)
  if (envAssignment) url = trimBoundaryCharacters(envAssignment[1])

  const quoted = url.match(/^\\\\?(['"])([\\s\\S]*)\\\\?\\1$/)
  if (quoted) url = trimBoundaryCharacters(quoted[2])

  // Prisma accepts both schemes; use the canonical spelling in every runtime.
  return url.replace(/^postgres:\/\\//i, 'postgresql://')
}

const rawDatabaseUrl = process.env.DATABASE_URL
const databaseUrl = normalizedDatabaseUrl(rawDatabaseUrl)
if (databaseUrl) process.env.DATABASE_URL = databaseUrl

if (process.env.VERCEL === '1') {
  const scheme = (value: string | undefined) => {
    if (!value) return 'missing'
    const match = value.replace(/^[\\s\\p{Cf}\\p{Cc}"']+/u, '').match(/^([a-z][a-z\\d+.-]*):\\/\\//i)
    return match?.[1].toLowerCase() ?? 'invalid'
  }
  console.info('[db] Prisma datasource scheme', {
    raw: scheme(rawDatabaseUrl),
    normalized: scheme(databaseUrl),
  })
}

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
}

export const prisma = globalForPrisma.prisma ?? new PrismaClient(
  databaseUrl ? { datasources: { db: { url: databaseUrl } } } : undefined,
)

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma
