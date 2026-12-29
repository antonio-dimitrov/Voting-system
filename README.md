# Bulgarian Distributed Zero-Trust Multi-Election E-Voting System

A distributed, zero-trust cryptographic e-voting prototype inspired by Bulgaria's **EGN + GRAO/CIK** voter registry model and Estonia's **two-PIN (`PIN1` / `PIN2`) smart card** architecture. It runs as an npm workspaces monorepo deployed across 5 isolated Docker containers and 3 bridge networks, separating voter identity from anonymous encrypted ballots using RFC 9474 RSA blind signatures, a stateless mix-relay, client-side RSA-OAEP encryption, and 3-of-5 Shamir's Secret Sharing.

> [!NOTE]
> **Prototype Disclaimer:** This project is an educational and academic simulation built with mock citizen registry data. It is not audited, certified, or intended for real public elections.

---

## Prerequisites & Quick Start

### Prerequisites

- **Git**
- **Docker Desktop** (on Windows, enable the WSL 2 backend and wait until the Docker Engine reports *Running*)
- **Node.js 22 LTS** (optional — only needed if running services outside Docker or executing the test suite locally)

### 1. Clone the Repository

```bash
git clone <REPOSITORY_URL>
cd <PROJECT_FOLDER>
```

### 2. Environment Setup

Template files are provided at the repository root (`.env.example`) and inside each service (`apps/authority/.env.example`, `apps/relay/.env.example`, `apps/ballot-box/.env.example`). Actual `.env` files stay local and are ignored by Git.

`docker-compose.yml` supplies local prototype fallback defaults so the cluster starts out of the box. Override the secrets below via your shell environment or a local `.env` file before sharing or deploying beyond local testing.

| Variable | Service | Default in Docker Compose | Purpose |
| --- | --- | --- | --- |
| `AUTHORITY_DATABASE_URL` | `authority` | `postgres-authority:5432/authority_db` | Authority PostgreSQL connection string (`localhost:5433` for local dev) |
| `BALLOT_DATABASE_URL` | `ballot-box` | `postgres-ballot:5432/ballot_db` | Ballot Box PostgreSQL connection string (`localhost:5434` for local dev) |
| `EGN_HASH_SALT` | `authority` | local dev default (override) | 64-hex-char salt for salted SHA-256 EGN hashing (min 16 chars) |
| `JWT_SECRET` | `authority` | local dev default (override) | Signing secret for 15-min HttpOnly HS256 voter session JWTs (min 32 chars) |
| `INTERNAL_SYNC_SECRET` | `authority`, `ballot-box` | local dev default (override) | Shared secret authenticating server-to-server eligibility sync |
| `SHOW_DEV_OTP` | `authority` | `true` | Displays the 6-digit Prototype Verification Code banner on `/enroll` even in production Docker builds |
| `ADMIN_PASSWORD` | `ballot-box` | `admin1234` (local prototype default — override) | Protects `/admin` via an 8-hour HttpOnly HMAC-signed session cookie |
| `RELAY_BATCH_INTERVAL_MS` | `relay` | `10000` | In-memory mix-batch shuffle and flush interval in milliseconds |
| `RELAY_PORT` | `relay` | `3001` | Listening port for the stateless mix-relay |
| `RELAY_NODE_ID` | `relay` | `mix-relay-1` | Identifier sent in `X-Relay-Node` when forwarding shuffled ballots |
| `ALLOWED_ORIGIN` | `relay`, `ballot-box` | `http://localhost:3000` | Credential-less CORS origin for browser ballot casting requests |
| `ALLOW_TEST_DECREE_SIGNER` | `ballot-box` | `true` | Enables test decree signing endpoints; set `false` and provide `DECREE_AUTHORITY_PUBLIC_KEY_PEM` in production |
| `AUTHORITY_BLIND_PUBLIC_KEY_PEM` | `ballot-box` | *(optional)* | Pins the Authority's Blind RSA SPKI public key instead of live fetch |

### 3. Start the Cluster & Check Health

```bash
docker compose up --build -d
docker compose ps
```

On startup, `authority` and `ballot-box` automatically push their Prisma schemas and run their idempotent seed scripts before starting Next.js.

### Service URLs & Ports

| Service | Container Name | Host URL / Port | Docker Network(s) | Purpose |
| --- | --- | --- | --- | --- |
| `authority` | `evoting-authority` | [http://localhost:3000](http://localhost:3000) (`3000:3000`) | `authority_net` | Voter enrollment (`/enroll`), `.eid` login (`/login`), voting UI (`/vote`), RFC 9474 blind signer |
| `relay` | `evoting-relay` | [http://localhost:3001](http://localhost:3001) (`3001:3001`) | `relay_net` | Stateless Mix-Relay (`POST /relay/cast`), header stripping, Fisher-Yates batch shuffle |
| `ballot-box` | `evoting-ballot-box` | [http://localhost:3002](http://localhost:3002) (`3002:3002`) | `relay_net`, `ballot_net` | Anonymous ballot store (`POST /api/cast`), Admin Portal (`/admin`), Public Results (`/results`) |
| `postgres-authority` | `postgres-authority` | `localhost:5433` (`5433:5432`) | `authority_net` | PostgreSQL 16 (`authority_db`) — identity, Virtual ID Cards, eligibility, blind keys |
| `postgres-ballot` | `postgres-ballot` | `localhost:5434` (`5434:5432`) | `ballot_net` | PostgreSQL 16 (`ballot_db`) — elections, options, `used_tokens`, `ballot_box`, `audit_logs` |

### Everyday Commands

```bash
# Follow live logs across all services
docker compose logs -f

# Rebuild and restart after code changes
docker compose up -d --build authority ballot-box

# Rebuild the relay service if modified
docker compose up -d --build relay

# Stop containers safely while preserving database volumes
docker compose down
```

> [!WARNING]
> Avoid `docker compose down -v` unless you want to **permanently delete** both database volumes (`authority_pgdata` and `ballot_pgdata`).

### Optional: Local Development Outside Docker

Local host mode lets you iterate with hot reload and run Vitest, though it **skips Docker container network isolation**:

```bash
# Keep only the two isolated PostgreSQL containers running
docker compose stop authority relay ballot-box

# Copy env templates inside each app (edit secrets if needed)
cp apps/authority/.env.example apps/authority/.env
cp apps/relay/.env.example apps/relay/.env
cp apps/ballot-box/.env.example apps/ballot-box/.env

# Install dependencies, prepare both schemas, and start all 3 apps
npm install
npm run db:generate
npm run db:push
npm run db:seed
npm run dev
```

Useful root scripts: `npm test` (Vitest suite), `npm run lint`, and `npm run build`.

---

## Architecture & Docker Network Isolation

The system runs **5 containers** across **3 isolated Docker bridge networks** (`authority_net`, `relay_net`, `ballot_net`) with **2 physically separate PostgreSQL 16 databases** (`authority_db` and `ballot_db`). There are zero cross-database foreign keys, shared database users, or shared voter/ballot identifiers.

| Service | Role | Database & Tables | What It Sees | What It Never Sees |
| --- | --- | --- | --- | --- |
| `authority` + `postgres-authority` | Identity verification, Virtual ID Card issuance/login, eligibility locking, RFC 9474 blind signing | `authority_db`: `citizens_registry`, `virtual_id_cards`, `voter_eligibility`, `authority_keys` | Salted `egn_hash`, ECDSA card public keys, per-election eligibility, blinded token `blindedMsg` | Unblinded `preparedMsg`, unblinded `signature`, encrypted ballot, `receipt_hash`, candidate choice |
| `relay` | Stateless Mix-Relay anonymizing network metadata and casting order | **None** (zero DB, zero persistent logs) | Transient client headers/IP (immediately deleted), opaque `{ electionId, preparedMsg, signature, encryptedVote, receiptHash }` in RAM | Voter identity, EGN, card number, session cookies (`credentials: 'omit'`), plaintext choice |
| `ballot-box` + `postgres-ballot` | Anonymous ballot storage, Admin Portal, 3-of-5 Shamir tally certification, public results | `ballot_db`: `elections`, `ballot_options`, `used_tokens`, `ballot_box`, `audit_logs` | Shuffled ballots from `mix-relay-1`, blind signatures, `SHA-256(preparedMsg)` uniqueness, encrypted vote ciphertext | Voter identity, EGN, card number, session cookie, client IP, plaintext choice prior to tally unlock |

### Network Isolation Diagram

```mermaid
flowchart LR
  Browser["Voter or Admin Browser"]

  subgraph auth_net["authority_net (Isolated Bridge)"]
    Authority["evoting-authority (:3000)"]
    AuthDB[("postgres-authority (authority_db :5433)")]
    Authority --> AuthDB
  end

  subgraph rel_net["relay_net (Isolated Bridge)"]
    Relay["evoting-relay (:3001, Zero DB, Zero Logs)"]
  end

  subgraph bal_net["ballot_net (Isolated Bridge)"]
    BallotBox["evoting-ballot-box (:3002)"]
    BallotDB[("postgres-ballot (ballot_db :5434)")]
    BallotBox --> BallotDB
  end

  Browser -->|"HTTPS/HTTP with session cookie (enroll, login, blind-sign)"| Authority
  Browser -->|"POST /relay/cast (credentials: omit)"| Relay
  Browser -->|"Admin Portal (/admin) and Results (/results)"| BallotBox
  Relay -->|"Shuffled batch (X-Relay-Node: mix-relay-1)"| BallotBox
```

The browser connects to each service independently while `authority_net`, `relay_net`, and `ballot_net` prevent any container from reaching the other service's database.

---

## End-to-End Application Flow

```mermaid
flowchart TD
  subgraph S1["1. Enrollment (/enroll)"]
    E1["Enter 10-digit EGN"] --> E2["Validate format, century, checksum, 18+ age and mock registry"]
    E2 --> E3["6-digit OTP verification (in-memory SHA-256)"]
    E3 --> E4["Browser generates ECDSA P-256 auth and sign keys"]
    E4 --> E5["Save .eid card plus PIN1 (4 digits), PIN2 (5 digits), PUK (8 digits)"]
  end

  subgraph S2["2. Login (/login)"]
    L1["Select .eid card and sign challenge with PIN1"] --> L2["15-min HttpOnly HS256 JWT cookie (evoting_session)"]
  end

  subgraph S3["3. Casting (/vote/[electionId])"]
    V1["Choose candidate and enter 5-digit PIN2"] --> V2["Browser creates 32-byte random token, prepares and blinds it"]
    V2 --> V3["Authority verifies PIN2, locks eligibility (has_voted = true), blind-signs"]
    V3 --> V4["Browser unblinds signature locally (finalize)"]
    V4 --> V5["Browser encrypts choice with RSA-OAEP and hashes receipt (SHA-256)"]
  end

  subgraph S4["4. Oblivious Relay (POST /relay/cast)"]
    R1["Browser sends payload with credentials: omit"] --> R2["Strip 11 identifying headers, IPs and cookies"]
    R2 --> R3["Queue in RAM (202 Accepted) and Fisher-Yates shuffle every interval"]
  end

  subgraph S5["5. Ballot Box (POST /api/cast)"]
    B1["Verify receiptHash and RFC 9474 blind signature"] --> B2["Insert SHA-256(preparedMsg) into used_tokens (UTC hour)"]
    B2 --> B3["Store encrypted_vote + receipt_hash in ballot_box (UUID v4, no cast_at)"]
    B3 --> B4["Append VOTE_CAST to SHA-256 hash-chained audit_logs"]
  end

  subgraph S6["6. Certification (/admin)"]
    T1["Clock-driven close (ACTIVE -> CLOSED)"] --> T2["Upload any 3-of-5 Shamir .share files"]
    T2 --> T3["Reconstruct AES-256-GCM key in RAM and decrypt RSA-2048 key"]
    T3 --> T4["Verify audit_logs hash chain, decrypt ballots, publish and zero key RAM"]
  end

  subgraph S7["7. Public Results (/results)"]
    P1["Recharts donut chart with percentages"]
    P2["64-char receipt_hash inclusion verifier"]
  end

  E5 --> L1
  L2 --> V1
  V5 --> R1
  R3 --> B1
  B4 --> T1
  T4 --> P1
  T4 --> P2
```

Every vote moves from identity-bound blind signing on `authority` through a credential-less, header-stripping mix-relay into `ballot-box`, where results stay encrypted until 3 of 5 trustee shares unlock certification after close.

---

## How the Project Works

### Bulgarian EGN Validation & Mock Registry

Implemented in [`packages/shared-crypto/src/egn.ts`](packages/shared-crypto/src/egn.ts) and seeded via [`apps/authority/prisma/seed.ts`](apps/authority/prisma/seed.ts):

- Validates 10 ASCII digits (`YYMMDDXXXC`) strictly in memory.
- Decodes century offsets from the month digits: `+0` (`1900–1999`), `+20` (`1800–1899`), and `+40` (`2000–2099`), then verifies the Gregorian calendar date including leap-year rules (e.g., `2004-02-29`).
- Checks the 10th-digit checksum using official weights `[2, 4, 8, 5, 10, 9, 7, 3, 6]` modulo 11 (`10 -> 0`).
- Computes exact UTC age on `election_date` to enforce **18+ voting eligibility** (turning 18 on election day qualifies).
- Persists only a salted SHA-256 digest (`egn_hash`); raw EGNs are never stored or logged.
- **Enumeration protection:** `POST /api/auth/enroll/request-otp` returns the same generic message and a non-verifiable dummy `enrollmentToken` for invalid, underage, or ineligible EGNs.

### Simulated Estonian Virtual ID Card

Implemented in [`apps/authority/lib/client-eid.ts`](apps/authority/lib/client-eid.ts) and [`apps/authority/lib/eid.ts`](apps/authority/lib/eid.ts):

- **Why a two-PIN smart card instead of biometrics/Face ID?** Shared-device biometrics tie voting to hardware sensors and conflate authentication with legal consent. A portable two-PIN card cleanly separates identity session login (`PIN1`) from deliberate ballot authorization (`PIN2`) and works across browsers via `.eid` import/export.
- During `/enroll`, the browser generates two independent **ECDSA P-256** keypairs (`auth` and `sign`) using Web Crypto and saves `<cardNumber>.eid` (`BG-EID-XXXXXX.eid`) JSON. Card files never contain EGNs, PINs, or PUKs.
- **PIN1** (4 digits) signs login challenges to issue a 15-minute HttpOnly `evoting_session` cookie.
- **PIN2** (5 digits) signs the ballot authorization challenge during casting.
- **3-strike lockout & PUK unlock:** 3 consecutive failed `PIN1` or `PIN2` attempts lock the card (`is_locked = true`). An 8-digit **PUK** unlocks the card on `/login` (`POST /api/auth/card/unlock`) and resets both PINs. Server-side PIN1/PIN2/PUK values are stored only as per-secret salted SHA-256 hashes verified with `crypto.timingSafeEqual`.

### Automated Election Lifecycle

Implemented in [`apps/ballot-box/lib/lifecycle.ts`](apps/ballot-box/lib/lifecycle.ts):

- Deterministic server-clock state machine: `SETUP -> ACTIVE -> CLOSED -> PUBLISHED`.
- `now < start_time` = `SETUP`, `start_time <= now <= end_time` = `ACTIVE`, `now > end_time` = `CLOSED`, and `PUBLISHED` is terminal after certification.
- Live vote counts are strictly withheld (`tally: null`) in `GET /api/results` until `status === PUBLISHED`.
- Automatic transitions record hash-chained `ELECTION_AUTO_OPENED` and `ELECTION_AUTO_CLOSED` events in `audit_logs`.

### Admin Creation & 3-of-5 Shamir Tally Ceremony

Implemented in [`apps/ballot-box/app/admin/page.tsx`](apps/ballot-box/app/admin/page.tsx), [`apps/ballot-box/app/api/admin/publish-vote/route.ts`](apps/ballot-box/app/api/admin/publish-vote/route.ts), [`apps/ballot-box/app/api/elections/[id]/tally/route.ts`](apps/ballot-box/app/api/elections/[id]/tally/route.ts), and [`packages/shared-crypto/src/election-keys.ts`](packages/shared-crypto/src/election-keys.ts):

- Administrators sign in at `/admin` using `ADMIN_PASSWORD` (the legacy `/decrees` page redirects to `/admin`, while `/api/decrees/ingest` and `/api/decrees/sign-test` remain available for signed-decree API workflows).
- Creating a vote automatically appends **None of the Above**, generates an independent **RSA-2048** election keypair, encrypts the private key PEM with a random 32-byte **AES-256-GCM** key (`encrypted_private_key`, `key_iv`, `key_auth_tag`), and splits the AES key into **5 trustee `.share` files** (`threshold_k = 3`, `total_shares_n = 5`) using `shamir-secret-sharing`. Raw keys and shares are zeroed in RAM immediately after creation, and eligibility is synced to `authority` via `POST /api/eligibility/sync-election`.
- Once the server clock passes `end_time` (`CLOSED`), uploading any **3 distinct valid `.share` files** on `/admin` (**Tally Unlock** tab) reconstructs the AES-256-GCM key strictly in RAM, decrypts the RSA-2048 private key, verifies the entire `audit_logs` SHA-256 chain, decrypts all `ballot_box` rows, persists certified option counts, marks the election `PUBLISHED`, and zeroes all key buffers.

### Public Results & Visualization

Implemented in [`apps/ballot-box/components/PublicResultsClient.tsx`](apps/ballot-box/components/PublicResultsClient.tsx):

- Renders published elections with a responsive **Recharts** donut/ring chart displaying the centered total vote count, color-coded slices, tooltips, and a legend with exact counts and percentage ratios.
- Before certification, displays only status messages (*Voting is open* or *Voting has closed. Final results will appear once certified.*).
- Includes a compact **Verify receipt** bar backed by `GET /api/results/verify-receipt` so voters can confirm their optional 64-character SHA-256 `receipt_hash` was recorded and included in the official tally.

---

## How Anonymity & Integrity Are Preserved

### Defense Layers

1. **Architectural & Database Isolation:** Separate containers, Docker bridge networks, PostgreSQL 16 instances, and Prisma clients (`@prisma-authority/client` and `@prisma-ballot/client`). No cross-DB foreign keys or shared identity/ballot IDs exist.
2. **Double Envelope + RFC 9474 RSA Blind Signatures:** Uses [`@cloudflare/blindrsa-ts`](packages/shared-crypto/src/blind-rsa.ts) with the **`RSABSSA-SHA384-PSS-Randomized`** suite (`RSABSSA.SHA384.PSS.Randomized()`, 2048-bit RSA):
   - **`prepare`:** Browser wraps a random 32-byte token into `preparedMsg`.
   - **`blind`:** Browser masks `preparedMsg` with a random blinding factor (`inv`) so `blindedMsg` looks like random noise.
   - **`blindSign`:** Authority verifies eligibility and `PIN2`, marks `has_voted = true`, and signs `blindedMsg` without ever seeing `preparedMsg`.
   - **`finalize`:** Browser removes the blinding factor locally using `inv`, obtaining a valid RSA-PSS signature over `preparedMsg` that cannot be linked back to the signing session.
   - **`verify`:** Ballot Box verifies the unblinded signature mathematically against the Authority's public key and enforces single use via `UNIQUE(used_tokens.token_hash)`.
3. **Client-Side Ballot Encryption:** [`packages/shared-crypto/src/rsa-oaep.ts`](packages/shared-crypto/src/rsa-oaep.ts) uses the browser **Web Crypto API** (`RSA-OAEP` with `SHA-256`) to encrypt `{"optionId": "...", "nonce": "<16-byte-hex>"}` before leaving the browser. It also computes `receiptHash = SHA-256(encryptedVote)` locally.
4. **Network & Timing Anonymity:** The browser posts to the relay with `credentials: 'omit'`. Fastify in [`apps/relay/src/server.ts`](apps/relay/src/server.ts) runs with `logger: false` and `trustProxy: false`, strips 11 identifying headers (`x-forwarded-for`, `x-real-ip`, `user-agent`, `referer`, `origin`, `cookie`, `forwarded`, `via`, `x-client-ip`, `cf-connecting-ip`, `true-client-ip`), discards extra JSON properties, holds ballots in RAM, and shuffles each batch in place with `crypto.randomInt` Fisher-Yates before forwarding to `ballot-box` with only `Content-Type` and `X-Relay-Node`. On `ballot-box`, `ballot_box` uses a random UUID v4 PK with **zero timestamp columns** (no `cast_at`), and `used_tokens.used_at` is truncated to the UTC hour.
5. **Tamper-Evident Audit Chain & Coercion Resistance:** [`apps/ballot-box/lib/audit.ts`](apps/ballot-box/lib/audit.ts) chains `audit_logs` rows via `prev_row_hash -> row_hash` (SHA-256 over canonical JSON) serialized with `pg_advisory_xact_lock`, and throws on forbidden metadata keys (raw EGNs, blind tokens, signatures, receipt hashes, choices, PINs, private keys, IPs). After casting, [`ElectionBallotClient.tsx`](apps/authority/components/ElectionBallotClient.tsx) never persists or re-displays the chosen candidate — reloading shows only *"You have already voted."*

### Honest Threat Model

| Attack Scenario | Protected? | Reason |
| --- | --- | --- |
| Full dump of both `authority_db` and `ballot_db` | **Yes** | No shared IDs or foreign keys; `used_tokens` stores only `SHA-256(preparedMsg)` (UTC-hour timestamp); `ballot_box` has random UUIDs and no `cast_at`; RSA private keys are AES-256-GCM encrypted and Shamir-split. |
| Malicious Authority logging requests & signing timestamps | **Yes** | Authority only ever sees `blindedMsg` (never `preparedMsg`, unblinded signature, ciphertext, or receipt hash), and `ballot_box` stores no timestamps. |
| Ballot Box tracking client IP, cookies, or device headers | **Yes** | Browser sends with `credentials: 'omit'` to `relay`, which strips 11 client headers and forwards with standardized headers only (`X-Relay-Node: mix-relay-1`). |
| Mid-election peeking by admin or DB operator | **Yes** | Ballots are RSA-OAEP encrypted client-side; `tally` stays `null` until `PUBLISHED`; decrypting requires any 3 of 5 trustee `.share` files after `end_time`. |
| Low-traffic timing correlation (e.g., 1 voter per 10s batch) | **Partial** | A single-ballot flush offers limited anonymity-set size even with Fisher-Yates shuffling; a small UTC-hour window on `used_tokens.used_at` reduces fine-grained correlation. |
| Simultaneous Authority + Relay network/IP collusion | **No** | If an adversary observes both `authority` login/signing and incoming `relay` connections from the same IP in a narrow window, traffic analysis may link them. |
| Compromised voter device or physical shoulder-surfing | **No** | Malware on the voter's browser or someone watching the screen can capture the plaintext choice before encryption. (Post-vote screens hide the choice to limit after-the-fact coercion.) |

**Production mitigations for remaining network/timing risks:**
- Enforce a minimum batch-size threshold before flushing the relay buffer, or decouple blind-token claiming from ballot casting across separate time windows.
- Route ballot submissions through **Oblivious HTTP (OHTTP)**, a multi-hop mixnet, or **Tor** so no single relay node sees both source IP and ballot destination.

---

## Demo / Reviewer Walkthrough (~5 Minutes)

The seeded citizens in [`apps/authority/prisma/seed.ts`](apps/authority/prisma/seed.ts) are **mock academic test data only**.

### 1. Pick a Mock Test EGN

| Category | EGN | Mock Name | Notes |
| --- | --- | --- | --- |
| Eligible (18+) | `7803196250` | Elena Vasileva Dimitrova | Born 1978-03-19 (checksum remainder 10 -> 0) |
| Eligible (18+) | `9212086318` | Viktoriya Stefanova Koleva | Born 1992-12-08 |
| Eligible (18+) | `0148156271` | Desislava Angelova Marinova | Born 2001-08-15 (`+40` century offset) |
| Eligible (18+) | `0442296404` | Kaloyan Borislavov Yordanov | Born 2004-02-29 (leap day + `+40` offset) |
| Ineligible (18+) | `8507036625` | Dimitar Ivanov Hristov | Adult, marked `is_eligible = false` |
| Underage (<18) | `0945146258` | Maria Georgieva Nikolova | Born 2009-05-14 (blocked by age check) |

### 2. Enroll a Virtual ID Card

1. Open [http://localhost:3000/enroll](http://localhost:3000/enroll) and enter an eligible EGN (e.g., `7803196250`).
2. Read the 6-digit **Prototype Verification Code** displayed on screen (enabled by `SHOW_DEV_OTP=true`). As a fallback, check the server log:
   ```bash
   docker compose logs -f authority
   ```
3. Verify the code, then **Download `.eid`** and copy your **PIN1** (4 digits), **PIN2** (5 digits), and **PUK** (8 digits) — they are shown only once.

### 3. Create a Short Test Election

1. Open [http://localhost:3002/admin](http://localhost:3002/admin) and sign in with `ADMIN_PASSWORD` (local prototype default: `admin1234`).
2. On **Create & Publish Vote**, pick a vote type, enter a title, set the **End Date & Time** to **2–3 minutes** from now, add 2+ options, and click **Publish Vote**.
3. Immediately download all 5 `.share` files (**Download All** or click **Share 1** through **Share 5** individually).

### 4. Sign In & Cast a Vote

1. Open [http://localhost:3000/login](http://localhost:3000/login), select your `.eid` card, and enter **PIN1**.
2. Open your test election on `/vote`, select an option, click **Cast Vote**, and confirm with your 5-digit **PIN2**.
3. Confirm *"Your vote has been accepted successfully."* Optionally expand **Verify receipt (optional)** and copy the 64-character SHA-256 receipt code.

### 5. Wait for Relay Flush & Election Close

1. Wait at least `RELAY_BATCH_INTERVAL_MS` (default **10 seconds**) for the mix-relay to flush your ballot to `ballot-box`.
2. Wait until the election's end time passes, and check [http://localhost:3002/results](http://localhost:3002/results) to confirm vote counts stay hidden until certified.

### 6. Unlock Tally (3-of-5 Shares) & Verify Results

1. Return to [http://localhost:3002/admin](http://localhost:3002/admin) and switch to **Tally Unlock**.
2. Drop or upload **any 3 of the 5** `.share` files for your test election. The server reconstructs the AES-256-GCM key in RAM, verifies the audit chain, decrypts all ballots, and publishes results automatically.
3. Refresh [http://localhost:3002/results](http://localhost:3002/results) to view the donut chart and percentage ratios, and paste your optional receipt code into **Verify receipt** to verify inclusion.

---

## Verification & Security Checks

### 1. Docker Network & DNS Isolation

```bash
# Confirm authority CANNOT resolve or reach postgres-ballot
docker compose exec authority node -e "require('dns').promises.lookup('postgres-ballot').then(()=>process.exit(1)).catch(e=>console.log('ISOLATED OK:', e.code))"

# Confirm ballot-box CANNOT resolve or reach postgres-authority
docker compose exec ballot-box node -e "require('dns').promises.lookup('postgres-authority').then(()=>process.exit(1)).catch(e=>console.log('ISOLATED OK:', e.code))"

# Confirm relay CANNOT resolve either PostgreSQL host
docker compose exec relay node -e "Promise.allSettled([require('dns').promises.lookup('postgres-authority'), require('dns').promises.lookup('postgres-ballot')]).then(r=>console.log(r.map(x=>x.status)))"
```

### 2. Schema & Encrypted Key-at-Rest Checks (`psql`)

```bash
# Confirm ballot_box has NO cast_at column or timestamps
docker compose exec postgres-ballot psql -U ballot -d ballot_db -c "\d ballot_box"

# Confirm elections stores only AES-256-GCM encrypted key material (no plaintext private key column)
docker compose exec postgres-ballot psql -U ballot -d ballot_db -c "\d elections"
docker compose exec postgres-ballot psql -U ballot -d ballot_db -c "SELECT id, status, left(encrypted_private_key, 24) AS enc_key_preview, key_iv IS NOT NULL AS has_iv, key_auth_tag IS NOT NULL AS has_tag FROM elections;"
```

### 3. Relay Zero-Logging Check

```bash
docker compose logs relay --tail=20
```

Expected output contains only the startup banner (`[relay] Stateless mix-relay listening...`) with zero client IPs, headers, cookies, or ballot payloads.

### 4. Automated Test Suite

```bash
npm test
```

Runs the Vitest suite covering EGN validation, Virtual ID Card authentication, RFC 9474 blind signatures, relay header stripping and batch shuffling, decree/Shamir tallying, and core security invariants.

---

## Repository Structure, Tech Stack & Troubleshooting

### Repository Structure

```text
├── docker-compose.yml                # 5-container isolated cluster & 3 bridge networks
├── ARCHITECTURE.md                   # Detailed protocol specification & security invariants
├── package.json                      # npm workspaces root scripts
├── .env.example                      # Root environment template
├── .gitignore                        # Excludes .env, *.share, *.eid, *.pem, build artifacts
├── packages/
│   └── shared-crypto/                # @evoting/shared-crypto
│       └── src/                      # base64, egn, blind-rsa, rsa-oaep, election-keys
├── apps/
│   ├── authority/                    # Next.js 15 (:3000) — Identity, .eid & Blind Signer
│   │   ├── app/                      # /enroll, /login, /vote, /vote/[electionId], /api/*
│   │   ├── components/               # ElectionBallotClient, VoterPortalClient, LogoutButton
│   │   ├── lib/                      # eid, client-eid, blind-authority, jwt, session, security
│   │   └── prisma/                   # schema.prisma (authority_db), seed.ts
│   ├── relay/                        # Fastify 5 (:3001) — Stateless Mix-Relay
│   │   └── src/                      # index.ts, server.ts, mix-buffer.ts
│   └── ballot-box/                   # Next.js 15 (:3002) — Ballot Box, Admin & Results
│       ├── app/                      # /admin, /decrees (redirect), /results, /api/*
│       ├── components/               # AdminPortalClient, AdminLoginForm, PublicResultsClient
│       ├── lib/                      # admin-auth, audit, authority-key, cors, decrees, lifecycle, voting
│       └── prisma/                   # schema.prisma (ballot_db), seed.ts
└── tests/                            # Vitest unit & security invariant tests
```

### Tech Stack

- **Frontend:** Next.js 15 (`^15.5.0`, App Router), React 19 (`^19.1.0`), Tailwind CSS 4 (`^4.1.0`), Recharts 3 (`^3.11.3`), Web Crypto API
- **Backend:** Next.js Route Handlers (`authority`, `ballot-box`), Fastify 5 (`^5.3.3`, `relay`), TypeScript 5 (`^5.8.3`), `jose` (`^6.3.1`, HS256 JWTs)
- **Databases:** PostgreSQL 16 (`postgres:16-alpine`), Prisma 6 (`^6.19.0`) with dual isolated clients (`@prisma-authority/client`, `@prisma-ballot/client`)
- **Cryptography:** `@cloudflare/blindrsa-ts` (`^0.3.2`, RFC 9474 `RSABSSA-SHA384-PSS-Randomized`), `shamir-secret-sharing` (`^0.0.4`, 3-of-5 threshold), Web Crypto & Node `crypto` (ECDSA P-256, RSA-OAEP SHA-256, AES-256-GCM, SHA-256 audit chaining, `crypto.randomInt` Fisher-Yates)
- **Infrastructure & Testing:** Docker Compose (5 containers, 3 bridge networks, 2 named volumes), npm workspaces, Vitest 3 (`^3.2.0`)

### Troubleshooting

- **Port already in use (`EADDRINUSE` on `3000`, `3001`, `3002`, `5433`, or `5434`):** Stop any local dev server or conflicting PostgreSQL service, or run `docker compose down` before restarting.
- **Stale container images after code or dependency changes:** Rebuild without cache using `docker compose build --no-cache authority ballot-box` (or `relay`), then run `docker compose up -d`.
- **OTP banner not appearing on `/enroll`:** Verify `SHOW_DEV_OTP=true` is set on the `authority` container, or read the code directly via `docker compose logs -f authority`. Note that invalid, underage, or ineligible EGNs intentionally never generate or display an OTP due to enumeration protection.
- **Browser blocking multiple `.share` downloads:** When clicking **Download All**, allow automatic multiple downloads for `http://localhost:3002` in your browser address bar, or click **Share 1**–**Share 5** individually.
- **Keeping secrets out of Git:** `.gitignore` excludes `.env`, `.env.*` (keeping `*.env.example`), `apps/*/.env`, `*.share`, `*.eid`, and `*.pem` so credentials, Virtual ID Cards, keys, and Shamir trustee shares are never committed.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the complete protocol specification and Core Security Invariants.
