CREATE TABLE "MobileAuthChallenge" (
    "id" TEXT NOT NULL,
    "stateHash" VARCHAR(64) NOT NULL,
    "codeChallenge" VARCHAR(64) NOT NULL,
    "codeHash" VARCHAR(64),
    "userId" VARCHAR(191),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MobileAuthChallenge_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MobileAuthSession" (
    "id" TEXT NOT NULL,
    "tokenHash" VARCHAR(64) NOT NULL,
    "userId" VARCHAR(191) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MobileAuthSession_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MobileAuthChallenge_stateHash_key" ON "MobileAuthChallenge"("stateHash");
CREATE UNIQUE INDEX "MobileAuthChallenge_codeHash_key" ON "MobileAuthChallenge"("codeHash");
CREATE INDEX "MobileAuthChallenge_expiresAt_idx" ON "MobileAuthChallenge"("expiresAt");
CREATE INDEX "MobileAuthChallenge_userId_idx" ON "MobileAuthChallenge"("userId");
CREATE UNIQUE INDEX "MobileAuthSession_tokenHash_key" ON "MobileAuthSession"("tokenHash");
CREATE INDEX "MobileAuthSession_userId_idx" ON "MobileAuthSession"("userId");
CREATE INDEX "MobileAuthSession_expiresAt_idx" ON "MobileAuthSession"("expiresAt");

ALTER TABLE "MobileAuthChallenge" ADD CONSTRAINT "MobileAuthChallenge_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MobileAuthSession" ADD CONSTRAINT "MobileAuthSession_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
