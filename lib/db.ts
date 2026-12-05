import { PrismaClient } from '@prisma/client'

function normalizedDatabaseUrl(value: string | undefined): string | undefined {
  if (!value) return undefined

  const trimBoundaryCharacters = (input: string) =>
    input.replace(/^[\s\p{Cf}]+|[\s\p{Cf}]+$/gu, '')

  let url = trimBoundaryCharacters(value)
  const quoted = url.match(/^\\?(['"])([\s\S]*)\\?\1$/)
  if (quoted) url = trimBoundaryCharacters(quoted[2])

  // Prisma accepts both schemes; use the canonical spelling in every runtime.
  return url.replace(/^postgres:\/\//i, 'postgresql://')
}

const databaseUrl = normalizedDatabaseUrl(process.env.DATABASE_URL)
if (databaseUrl) process.env.DATABASE_URL = databaseUrl

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
}

export const prisma = globalForPrisma.prisma ?? new PrismaClient(
  databaseUrl ? { datasources: { db: { url: databaseUrl } } } : undefined,
)

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma
