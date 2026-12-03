CREATE TABLE "ArbitrageApiCredential" (
    "id" TEXT NOT NULL,
    "ownerId" VARCHAR(191) NOT NULL,
    "exchange" VARCHAR(24) NOT NULL,
    "ciphertext" BYTEA NOT NULL,
    "iv" BYTEA NOT NULL,
    "encryptionVersion" INTEGER NOT NULL DEFAULT 1,
    "lastValidatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ArbitrageApiCredential_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ArbitrageApiCredential_ownerId_exchange_key"
    ON "ArbitrageApiCredential"("ownerId", "exchange");

CREATE INDEX "ArbitrageApiCredential_ownerId_idx"
    ON "ArbitrageApiCredential"("ownerId");
