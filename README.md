# Bulgarian Distributed Zero-Trust Multi-Election E-Voting System

A distributed, zero-trust electronic voting architecture implementing:

- **Physical Dual-Database Isolation** across separate PostgreSQL 16 containers and Docker bridge networks (`authority_db` vs `ballot_db`).
- **Virtual Smart Card Authentication** (ECDSA P-256 Auth + Sign keys, PIN1 / PIN2 / PUK, 15-minute HttpOnly JWT).
- **RFC 9474 RSA Blind Signatures** (`RSABSSA-SHA384-PSS-Randomized` via `@cloudflare/blindrsa-ts`) separating voter eligibility from cast ballot tokens.
- **Stateless Mix-Relay (`apps/relay`)** with header stripping, zero database access, zero access/IP logging, and `crypto.randomInt` Fisher-Yates batch shuffling.
- **3-of-5 Shamir's Secret Sharing (`shamir-secret-sharing`)** protecting each election's RSA-2048 private key encrypted at rest under AES-256-GCM; any 3 of 5 trustee `.share` files reconstruct the AES key strictly in RAM during post-close tallying.
- **Tamper-Evident Append-Only Audit Trail** (`audit_logs`) using SHA-256 hash chaining (`prev_row_hash -> row_hash`).

---

## Running the 5-Container National Election Cluster (Docker Compose)

Start the entire physically isolated 5-container cluster with a single command:

```bash
docker compose up --build
```

To run in detached mode:

```bash
docker compose up --build -d
```

To stop the cluster (preserving database volumes):

```bash
docker compose down
```

### Container Topology & Strict Network Isolation

| Service | Container Name | Host Port | Docker Networks | Database Access | Purpose |
| --- | --- | --- | --- | --- | --- |
| `postgres-authority` | `postgres-authority` | `5433` | `authority_net` | `authority_db` | Voter identity, Virtual ID Cards, eligibility, Blind RSA keys |
| `authority` | `evoting-authority` | `3000` | `authority_net` **only** | `postgres-authority` **only** | Enrollment, Smart Card login, RFC 9474 blind signer (**cannot reach `postgres-ballot`**) |
| `relay` | `evoting-relay` | `3001` | `relay_net` **only** | **None** | Stateless Mix-Relay, strips client headers, Fisher-Yates batch shuffle |
| `ballot-box` | `evoting-ballot-box` | `3002` | `relay_net`, `ballot_net` | `postgres-ballot` **only** | Anonymous ballot box, signed decrees, 3-of-5 Shamir tally ceremony (**cannot reach `postgres-authority`**) |
| `postgres-ballot` | `postgres-ballot` | `5434` | `ballot_net` | `ballot_db` | Elections, encrypted RSA keys, ballot options, `used_tokens`, `ballot_box`, `audit_logs` |

### Verifying Cluster Health & Network Isolation

```bash
# View running services and healthchecks
docker compose ps

# Confirm authority CANNOT resolve or reach postgres-ballot
docker exec evoting-authority node -e "fetch('http://postgres-ballot:5432').then(()=>process.exit(1)).catch(()=>console.log('ISOLATED OK'))"

# Confirm ballot-box CANNOT resolve or reach postgres-authority
docker exec evoting-ballot-box node -e "fetch('http://postgres-authority:5432').then(()=>process.exit(1)).catch(()=>console.log('ISOLATED OK'))"

# Confirm relay has zero access to either database
docker exec evoting-relay node -e "Promise.allSettled([fetch('http://postgres-authority:5432'),fetch('http://postgres-ballot:5432')]).then(r=>console.log(r.map(x=>x.status)))"
```

### Environment Overrides

For production deployments, override the development defaults before running `docker compose up --build`:

- `EGN_HASH_SALT`: 64-hex-character secret salt for EGN SHA-256 hashing.
- `JWT_SECRET`: 64-hex-character secret for HttpOnly voter session JWTs.
- `INTERNAL_SYNC_SECRET`: Shared secret for server-to-server eligibility sync.
- `RELAY_BATCH_INTERVAL_MS`: Mix-relay flush interval in milliseconds (default `10000`).
- `ALLOW_TEST_DECREE_SIGNER`: Set to `false` in production and provide `DECREE_AUTHORITY_PUBLIC_KEY_PEM`.

---

## Threshold Key Custody Ceremony (3-of-5 Shamir's Secret Sharing)

1. **Signed Decree Election Creation (`http://localhost:3002/decrees`)**:
   - Ingest a signed Presidential or CIK decree.
   - Ballot Box generates an RSA-2048 election keypair and a random 32-byte AES-256-GCM key.
   - The RSA private key PEM is encrypted with AES-256-GCM and stored as `encrypted_private_key`, `key_iv`, and `key_auth_tag` on `elections` (**never stored in plaintext**).
   - The 32-byte AES key is split into 5 trustee shares (threshold `k = 3`, total `n = 5`) via `shamir-secret-sharing`.
   - Raw AES key and RSA private key are immediately discarded from server memory; download all 5 JSON files (`election_<id>_trustee_1.share` through `trustee_5.share`).
2. **Multi-Trustee Tally & Certification (`http://localhost:3002/results`)**:
   - After the election's `end_time` passes (`CLOSED`), drop or select any **3 distinct valid `.share` files** for that election.
   - The server reconstructs the 32-byte AES key in RAM, authenticates and decrypts the RSA private key via AES-256-GCM, verifies the full `audit_logs` SHA-256 hash chain, decrypts all anonymous ballots, publishes the certified tally, and zeroes all key buffers immediately.

---

## Local Development & Testing

```bash
# Install dependencies
npm install

# Start isolated PostgreSQL containers only
docker compose up -d postgres-authority postgres-ballot

# Generate Prisma clients, push schemas, and seed sample data
npm run db:generate
npm run db:push
npm run db:seed

# Start all 3 services (authority:3000, relay:3001, ballot-box:3002)
npm run dev

# Run unit & security invariant tests
npm test

# Type-check, lint, and build all workspaces
npm run lint
npm run build
```

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the complete protocol specification and Core Security Invariants.
