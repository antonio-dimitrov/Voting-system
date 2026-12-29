# Distributed Zero-Trust Multi-Election E-Voting Architecture

This document defines the authoritative architecture, monorepo layout, dual-database isolation boundaries, RFC 9474 Blind RSA protocol, and **Core Security Invariants** for the Bulgarian National Multi-Election E-Voting System.

---

## 1. Distributed Monorepo Topology (npm Workspaces)

```text
├── docker-compose.yml              # 5-container isolated cluster (3 bridge networks)
├── packages/
│   └── shared-crypto/              # @evoting/shared-crypto
│       ├── src/base64.ts           # Browser/Node safe base64, hex, and PEM helpers
│       ├── src/egn.ts              # Bulgarian EGN checksum, century & 18+ validator (Node)
│       ├── src/election-keys.ts    # RSA-2048 election keypair & AES-256-GCM helpers (Node)
│       ├── src/rsa-oaep.ts         # Browser Web Crypto RSA-OAEP & SHA-256 receipt hash
│       └── src/blind-rsa.ts        # RFC 9474 RSABSSA-SHA384-PSS-Randomized helpers
└── apps/
    ├── authority/                  # Next.js 15 on Port 3000 (Voter Identity & Blind Signer)
    │   └── prisma/schema.prisma    # Schema A -> postgres-authority:5433/authority_db
    ├── relay/                      # Fastify Stateless Mix-Relay on Port 3001 (Zero DB, Zero Logging)
    │   └── src/                    # Header stripping + crypto.randomInt Fisher-Yates batch flusher
    └── ballot-box/                 # Next.js 15 on Port 3002 (Anonymous Ballot Box & Verification)
        └── prisma/schema.prisma    # Schema B -> postgres-ballot:5434/ballot_db
```

| Layer | Technology |
| --- | --- |
| Monorepo | npm workspaces (`apps/*`, `packages/*`), `concurrently` dev runner |
| Authority Service (`apps/authority`) | Next.js 15 (App Router, Port 3000), Prisma Client A (`@prisma-authority/client`) |
| Stateless Mix-Relay (`apps/relay`) | Fastify (Node.js/TypeScript, Port 3001), zero DB, zero access/IP logging, Fisher-Yates batch mixer |
| Ballot Box Service (`apps/ballot-box`) | Next.js 15 (App Router, Port 3002), Prisma Client B (`@prisma-ballot/client`) |
| Authority Database | PostgreSQL 16 container `postgres-authority` on `localhost:5433` (`authority_net`) |
| Ballot Box Database | PostgreSQL 16 container `postgres-ballot` on `localhost:5434` (`ballot_net`) |
| Authentication | Simulated Estonian Smart Card (ECDSA P-256 Auth + Sign keys, PIN1 / PIN2 / PUK, 15-min HttpOnly JWT) |
| Blind Signatures | True RFC 9474 RSA Blind Signatures via `@cloudflare/blindrsa-ts` (`RSABSSA.SHA384.PSS.Randomized()`) |
| Ballot Encryption | Client-side Web Crypto RSA-OAEP (SHA-256); RSA private key encrypted at rest with AES-256-GCM and split into 3-of-5 Shamir trustee shares (`shamir-secret-sharing`) |
| Audit Trail | Append-only SHA-256 hash-chained `audit_logs` on Ballot Box (`ballot_db`) |

---

## 2. Physical 5-Container Network & Dual-Database Isolation (`docker-compose.yml`)

Five isolated containers run across three separate Docker bridge networks (`authority_net`, `relay_net`, `ballot_net`) with **zero cross-database connections, foreign keys, or shared credentials**:

| Service | Host Port | Network(s) | Database / Access | Notes |
| --- | --- | --- | --- | --- |
| `postgres-authority` | `5433` | `authority_net` | `authority_db` (`authority` / `authority_pass`) | Accessed by `authority` ONLY |
| `authority` | `3000` | `authority_net` | `postgres-authority` ONLY | CANNOT reach `postgres-ballot` |
| `relay` | `3001` | `relay_net` | NONE | Stateless Mix-Relay; zero DB access |
| `ballot-box` | `3002` | `relay_net`, `ballot_net` | `postgres-ballot` ONLY | CANNOT reach `postgres-authority` |
| `postgres-ballot` | `5434` | `ballot_net` | `ballot_db` (`ballot` / `ballot_pass`) | Accessed by `ballot-box` ONLY |

### Schema A — Authority Database (`apps/authority/prisma/schema.prisma`)

- `citizens_registry`: `id`, `egn_hash` (UNIQUE salted SHA-256), `full_name`, `contact_email`
- `virtual_id_cards`: `id`, `citizen_id` (UNIQUE FK), `card_number` (UNIQUE), `auth_public_key`, `sign_public_key`, `pin1_hash`, `pin2_hash`, `puk_hash`, `pin1_attempts`, `pin2_attempts`, `is_locked`, `created_at`
- `voter_eligibility`: `id`, `citizen_id` (FK), `election_id` (logical UUID, no cross-DB FK), `is_eligible`, `has_voted`, `voted_at` (`UNIQUE (citizen_id, election_id)`)
- `authority_keys`: `id`, `key_id` (UNIQUE), `election_id` (nullable UNIQUE UUID), `suite` (`RSABSSA-SHA384-PSS-Randomized`), `public_key_pem`, `private_key_pem`, `is_active`, `created_at`

### Schema B — Ballot Box Database (`apps/ballot-box/prisma/schema.prisma`)

- `elections`: `id`, `title`, `election_type`, `max_selections`, `election_date`, `start_time`, `end_time`, `status`, `public_key_pem`, `encrypted_private_key`, `key_iv`, `key_auth_tag`, `threshold_k` (default `3`), `total_shares_n` (default `5`), `decree_number`, `decree_hash`, `published_at`, `total_tallied_ballots`, `invalid_ballots_count`, `audit_chain_verified`, `certified_audit_head_hash`
- `ballot_options`: `id`, `election_id` (FK), `option_number`, `title`, `subtitle_or_party`, `is_none_of_above`, `certified_vote_count`
- `used_tokens`: `id`, `election_id` (FK), `token_hash` (UNIQUE `SHA-256(preparedMsg)`), `used_at` (UTC-hour truncated)
- `ballot_box`: `id` (random UUID v4), `election_id` (FK), `encrypted_vote`, `receipt_hash` (UNIQUE `SHA-256(encryptedVote)`) — zero timestamps (`cast_at` removed)
- `audit_logs`: `id`, `election_id` (nullable FK), `event_type`, `metadata_json`, `prev_row_hash`, `row_hash` (UNIQUE), `created_at`

---

## 3. True RFC 9474 RSA Blind Signature Protocol (`RSABSSA.SHA384.PSS.Randomized()`)

1. **Public Key Discovery**: Authority exposes its active 2048-bit Blind RSA public key at `GET http://localhost:3000/api/blind-public-key`. Ballot Box fetches and pins this key for verification.
2. **Client Token Blinding (Browser)**: On "Confirm & Cast", the browser generates a random 32-byte `token`, prepares `preparedMsg = suite.prepare(token)`, and blinds it with `{ blindedMsg, inv } = await suite.blind(authorityPublicKey, preparedMsg)`.
3. **Authority Blind Signing (`POST http://localhost:3000/api/elections/[electionId]/blind-sign`)**:
   - Sends `{ blindedMsg, pin2, cardSignature, challengeToken }` with session cookie.
   - Authority verifies JWT, ECDSA P-256 `cardSignature`, and 5-digit `pin2`, atomically locks `voter_eligibility` (`SELECT ... FOR UPDATE`), marks `has_voted = true`, computes `blindSig = await suite.blindSign(authorityPrivateKey, blindedMsg)`, and returns `{ blindSig }`.
   - **Authority NEVER sees `preparedMsg`, `signature`, `encryptedVote`, or the voter's candidate choice.**
4. **Client Unblinding (Browser)**: Unblinds locally via `signature = await suite.finalize(authorityPublicKey, preparedMsg, blindSig, inv)`.
5. **Local Ballot Encryption & Receipt Hash (Browser)**: Encrypts `{"optionId": "...", "nonce": "..."}` locally with the election's RSA-OAEP public key (`window.crypto.subtle`), computes `receiptHash = SHA-256(encryptedVote)` locally, and sends `{ electionId, preparedMsg, signature, encryptedVote, receiptHash }` with **`credentials: 'omit'`** to the Stateless Mix-Relay at `POST http://localhost:3001/relay/cast`.
6. **Network Anonymization & Mix-Batching (`apps/relay` on Port 3001)**:
   - Strips all client-identifying headers (`X-Forwarded-For`, `X-Real-IP`, `User-Agent`, `Referer`, `Origin`, `Cookie`) and extra payload fields; ZERO database connection and ZERO access/IP logging.
   - Immediately responds `202 Accepted` with `{ status: "QUEUED_FOR_MIX_BATCH" }` while holding sanitized ballots in an in-memory buffer.
   - Every `RELAY_BATCH_INTERVAL_MS` (default `10000` ms), shuffles buffered ballots in-place with a cryptographically secure Fisher-Yates shuffle (`crypto.randomInt`) and forwards each to `POST http://localhost:3002/api/cast` with only `Content-Type: application/json` and `X-Relay-Node: mix-relay-1`.
7. **Ballot Box Verification & Atomic Storage (`POST http://localhost:3002/api/cast`)**:
   - Clean CORS policy for `http://localhost:3000` **without** `Access-Control-Allow-Credentials`; zero IP logging.
   - Verifies `receiptHash === SHA-256(encryptedVote)`.
   - Verifies `await suite.verify(authorityPublicKey, signature, preparedMsg)`.
   - Atomically checks & inserts `token_hash = SHA-256(preparedMsg)` into `used_tokens` (UNIQUE double-voting guard), inserts the anonymous ballot into `ballot_box` with a random UUID v4 PK and zero timestamps, and appends `VOTE_CAST` to hash-chained `audit_logs` (without `token_hash`, `preparedMsg`, `signature`, `receiptHash`, timestamps, or client IPs).

---

## 4. Service Endpoints & UI Routes

### `apps/authority` (Port 3000)
- UI: `/`, `/enroll`, `/login` (Virtual ID Card `.eid` + PIN1 + PUK unlock), `/vote`, `/vote/[electionId]`
- API:
  - `GET /api/blind-public-key`
  - `POST /api/auth/enroll/request-otp`, `POST /api/auth/enroll/issue-card`
  - `POST /api/auth/login/challenge`, `POST /api/auth/login/verify`, `POST /api/auth/card/unlock`, `POST /api/auth/logout`
  - `POST /api/elections/[electionId]/sign-challenge`
  - `POST /api/elections/[electionId]/blind-sign`
  - `POST /api/eligibility/sync-election`, `GET /api/eligibility/stats` (aggregate-only)

### `apps/relay` (Port 3001)
- API:
  - `POST /relay/cast` (CORS enabled for `http://localhost:3000`, zero credentials, strips identifying headers, returns `202 Accepted` `{ status: "QUEUED_FOR_MIX_BATCH" }`)
  - `GET /relay/status` (dev-only health endpoint returning `{ queuedCount, batchIntervalMs }`; disabled in production)

### `apps/ballot-box` (Port 3002)
- UI: `/`, `/decrees`, `/results`
- API:
  - `GET /api/elections`, `GET /api/elections/[id]` (CORS enabled, zero vote counts while active)
  - `POST /api/cast` (CORS enabled for `http://localhost:3000`, zero credentials)
  - `POST /api/decrees/ingest`, `POST /api/decrees/sign-test`
  - `GET /api/results`, `GET /api/results/verify-receipt`
  - `POST /api/elections/[id]/tally`

---

## 5. Core Security Invariants (CRITICAL)

1. **Strict Ballot Secrecy & Identity Separation**: Physically enforced across separate PostgreSQL databases (`authority_db` vs `ballot_db`) on separate Docker networks (`authority_net` vs `ballot_net`). `ballot_box` and `used_tokens` contain zero voter identity columns or links to each other.
2. **Zero Plain-Text EGN Persistence**: Bulgarian EGNs are validated in memory (format, century offsets, leap-year calendar date, official weighted checksum, 18+ age check) and hashed with salted SHA-256 (`egn_hash`). Raw EGNs are never stored or logged.
3. **Atomic 1-Person-1-Vote Enforcement**: Authority enforces one blind signature per `(citizen_id, election_id)` via `SELECT ... FOR UPDATE` on `voter_eligibility`. Ballot Box enforces one cast per unblinded token via `UNIQUE(token_hash)` on `used_tokens`.
4. **Post-Vote Coercion Protection**: Selected ballot options are displayed ONLY in ephemeral client memory immediately after casting and never persisted to DB, cookies, `localStorage`, or `sessionStorage`.
5. **Zero Interim Tally Leakage**: Per-option vote counts remain strictly hidden until the election closes on server time and a 3-of-5 Shamir trustee threshold reconstructs the AES-256-GCM key to decrypt the RSA private key in RAM and certify publication (`PUBLISHED`).
6. **Tamper-Evident Append-Only Audit Trail**: Ballot Box appends security events to `audit_logs` with SHA-256 hash chaining (`prev_row_hash -> row_hash`) and PostgreSQL advisory locks. Application code never updates or deletes audit rows.
