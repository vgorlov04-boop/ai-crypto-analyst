# Server-side arbitrage credential vault

## Current state

Auth.js v5 is configured with database sessions and optional Google and GitHub OAuth. The Prisma schema contains the Auth.js adapter tables and a foreign key from the credential vault to `User`. The management page is `/settings/arbitrage-credentials`; its API derives the user ID only from the Auth.js session. It never accepts an owner ID from the client. Credentials are posted once over HTTPS, encrypted immediately by the server, and never returned by the API or persisted by the page. Errors and logs are generic and do not contain credentials.

The fee route's public GET behavior is unchanged. Its authenticated POST accepts only symbol and exchange filters, loads that user's credentials from PostgreSQL server-side, and calls the existing read-only fee adapters. It returns fee reports, not secrets. All state-changing key routes require an authenticated session and same-origin `Origin` header. The separate Capacitor/Vite shell still does not implement OAuth session bridging; it does not read or send keys.

## Storage and cryptography

- PostgreSQL stores one row per authenticated user and exchange; the unique key is `(ownerId, exchange)` and the foreign key cascades on user deletion.
- API key, API secret, and optional passphrase are encrypted together with AES-256-GCM. Each write uses a fresh 96-bit nonce; the 128-bit authentication tag is appended to the ciphertext.
- The owner and exchange are authenticated as additional data, so swapping ciphertext between owners or exchanges fails authentication.
- The 32-byte encryption key is server-only `ARBITRAGE_CREDENTIALS_ENCRYPTION_KEY`, encoded as canonical base64. It must be set in the deployment secret store and must never use a `NEXT_PUBLIC_` or `VITE_` prefix.
- API responses expose only exchange, connection/validation state, and timestamps. Decrypted credentials are passed in memory to existing read-only fee adapters and are never logged or returned to clients. Adapter error messages redact the key, secret, and passphrase before they can reach a client.
- Exchange permissions cannot be verified solely by storing the user's read-only confirmation. On first use, validate the signed read endpoint; reject credentials on authentication/permission errors. The exchange key itself must have no Trade or Withdraw permissions.

Generate a development key with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`. Use a different random key per environment. Back it up in a managed secret store: losing it makes stored rows unrecoverable. Rotation requires a controlled decrypt/re-encrypt migration while both old and new keys are available; do not replace the key in place.

## Configuration and production rollout

Required server secrets: `AUTH_SECRET`, `DATABASE_URL`, and `ARBITRAGE_CREDENTIALS_ENCRYPTION_KEY`. Enable at least one OAuth provider by setting either `AUTH_GOOGLE_ID` plus `AUTH_GOOGLE_SECRET`, or `AUTH_GITHUB_ID` plus `AUTH_GITHUB_SECRET`. `AUTH_TRUST_HOST=true` is available for a trusted reverse proxy; Vercel sets the trusted deployment signal automatically.

Run `yarn prisma migrate deploy` after reviewing the two migration files, then `yarn prisma generate`. Do not use the fake validation URL from local checks as a real database. Production secrets must be set in a managed secret store. Use a different encryption key per environment and back it up: loss makes vault records unrecoverable. Rotation requires a controlled decrypt/re-encrypt migration while both old and new keys are available.

Exchange API keys must be created with only read permissions. The app's fee adapters have no order/trade/withdraw calls, and the UI requires explicit read-only confirmation; the exchange's permission page remains the authoritative control. Personal rate access is functional only after PostgreSQL migrations, OAuth provider secrets, Auth.js secret, and the encryption key are configured. The native Capacitor shell still needs a secure OAuth/session bridge and same-origin API flow before it can manage server-side credentials.
