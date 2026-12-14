# Multi-Election E-Voting System Architecture

This document defines the authoritative architecture, domain rules, database schema, and **Core Security Invariants** for the Bulgarian National Multi-Election E-Voting System. All planning, implementation, migrations, and code reviews MUST adhere strictly to this specification.

---

## 1. Technology Stack

| Layer | Technology |
| --- | --- |
| Framework | Next.js (App Router) |
| Language | TypeScript (strict mode) |
| Styling | Tailwind CSS |
| ORM | Prisma ORM |
| Database | PostgreSQL |
| Authentication | WebAuthn / Passkeys via `@simplewebauthn/server` & `@simplewebauthn/browser` |
| Cryptography | Node.js built-in `crypto` module (SHA-256 hashing, asymmetric ballot encryption, encrypted key storage, hash-chained audit logs) |

---

## 2. Multi-Election Scope

The platform is designed as a general-purpose national e-voting system capable of supporting **any** Bulgarian election type, running sequentially over time or **simultaneously on the same election day** (e.g., Presidential + National Referendum held concurrently):

- `PRESIDENTIAL` — Presidential / Vice-Presidential candidate tickets
- `PARLIAMENTARY` — Political parties and coalitions
- `REFERENDUM` — National referendum questions (e.g., Yes / No options)
- `LOCAL` — Municipal / local elections

Each election operates with:
- Its own independent lifecycle (`SETUP` -> `ACTIVE` -> `CLOSED` -> `PUBLISHED`).
- Its own cryptographic keypair (`public_key_pem`, `private_key_encrypted`) so ballots for one election cannot be decrypted using another election's key.
- Its own configurable selection limit (`max_selections`, default `1`).
- Its own ballot options (`ballot_options`), including support for `"None of the Above"` (`is_none_of_above`).
- Its own per-election voter eligibility and participation state (`voter_eligibility`).

---

## 3. Domain & Eligibility Rules

### 3.1 Bulgarian EGN (ЕГН) Validation

Every voter identity lookup starts by validating the provided Bulgarian Personal Identification Number (EGN) **in memory** before hashing:

1. **Format**: Exactly 10 ASCII digits (`^\d{10}$`): `YYMMDDXXXC`.
2. **Date & Century Decoding**:
   - Extract `YY` (digits 0–1), `MM` (digits 2–3), `DD` (digits 4–5).
   - Apply century offsets to `MM`:
     - `MM` in `41..52` -> year = `2000 + YY`, month = `MM - 40` (`+40` offset for 2000s).
     - `MM` in `21..32` -> year = `1800 + YY`, month = `MM - 20` (`+20` offset for 1800s).
     - `MM` in `01..12` -> year = `1900 + YY`, month = `MM` (1900s).
     - Any other `MM` value is invalid.
   - Validate that `(year, month, DD)` is a real calendar date (including leap-year rules).
3. **Checksum Verification**:
   - Multiply the first 9 digits by weights `[2, 4, 8, 5, 10, 9, 7, 3, 6]`.
   - Compute `remainder = sum % 11`.
   - Expected 10th digit (checksum `C`): `remainder === 10 ? 0 : remainder`.
   - Reject if `C !== expected`.
4. **Minimum Voting Age (18+)**:
   - The citizen must be at least **18 years old on `election.election_date`** (inclusive of turning 18 on `election_date` itself).
   - Age eligibility is evaluated per election against that specific `election.election_date`, since simultaneous or future elections can have different dates.

### 3.2 Registry & Per-Election Eligibility Cross-Check

After EGN format, checksum, and age validation pass:
1. Compute the salted SHA-256 hash (`egn_hash`) in memory and immediately discard the raw EGN.
2. Cross-check `egn_hash` against `citizens_registry` to confirm the citizen exists.
3. Authenticate the citizen via WebAuthn (`webauthn_credentials`).
4. Cross-check `voter_eligibility` using the unique composite key `(citizen_id, election_id)`:
   - `is_eligible` MUST be `true`.
   - `has_voted` MUST be `false` to cast a ballot in that election.
   - The target election MUST have `status === 'ACTIVE'` and fall within its active voting window (`start_time` / `end_time`).

---

## 4. Database Schema

### `citizens_registry`
Stores registered citizens without ever persisting plain-text EGNs.

| Column | Type / Constraints | Description |
| --- | --- | --- |
| `id` | PK (UUID / CUID) | Internal citizen identifier |
| `egn_hash` | String, **Unique** | Salted SHA-256 hash of the citizen's EGN |
| `full_name` | String | Citizen's full legal name |
| `contact_email` | String | Citizen's contact email address |

### `webauthn_credentials`
Stores WebAuthn / FIDO2 public-key credentials bound to a citizen.

| Column | Type / Constraints | Description |
| --- | --- | --- |
| `id` | PK | Credential record identifier |
| `citizen_id` | FK -> `citizens_registry.id` | Owning citizen |
| `credential_id` | String / Bytes, **Unique** | WebAuthn credential identifier |
| `public_key` | Bytes / Base64URL | COSE/raw public key material |
| `counter` | BigInt / Int | Monotonic signature counter for clone detection |

### `elections`
Defines each election, its schedule, lifecycle status, and cryptographic keys.

| Column | Type / Constraints | Description |
| --- | --- | --- |
| `id` | PK | Election identifier |
| `title` | String | Human-readable election title |
| `election_type` | Enum (`PRESIDENTIAL`, `PARLIAMENTARY`, `REFERENDUM`, `LOCAL`) | Type of election |
| `max_selections` | Int (default `1`) | Maximum selectable ballot options per vote |
| `election_date` | Date / DateTime | Official election date (used for 18+ age verification) |
| `start_time` | DateTime | Voting window opening timestamp |
| `end_time` | DateTime | Voting window closing timestamp |
| `status` | Enum (`SETUP`, `ACTIVE`, `CLOSED`, `PUBLISHED`) | Election lifecycle state |
| `public_key_pem` | Text | Election public key (PEM) used to encrypt cast ballots |
| `private_key_encrypted` | Text | Encrypted election private key (decrypted only during tallying after `CLOSED`) |

### `voter_eligibility`
Per-election electoral roll and participation ledger.

| Column | Type / Constraints | Description |
| --- | --- | --- |
| `id` | PK | Eligibility record identifier |
| `citizen_id` | FK -> `citizens_registry.id` | Registered citizen |
| `election_id` | FK -> `elections.id` | Target election |
| `is_eligible` | Boolean | Whether the citizen is eligible to vote in this election |
| `has_voted` | Boolean (default `false`) | Whether the citizen has already cast a ballot in this election |
| `voted_at` | DateTime (nullable) | Timestamp when participation was recorded |

- **Unique Composite Constraint**: `UNIQUE (citizen_id, election_id)`.

### `ballot_options`
Options available on a given election's ballot (candidates, political parties, referendum Yes/No choices, and "None of the Above").

| Column | Type / Constraints | Description |
| --- | --- | --- |
| `id` | PK | Ballot option identifier |
| `election_id` | FK -> `elections.id` | Parent election |
| `option_number` | Int | Ballot number displayed to voters |
| `title` | String | Candidate name, party name, or referendum choice |
| `subtitle_or_party` | String (nullable) | Supporting subtitle, coalition, or party affiliation |
| `is_none_of_above` | Boolean (default `false`) | Marks the "None of the Above" ("Не подкрепям никого") option |

### `ballot_box`
Anonymous encrypted ballot store. **Strictly isolated from voter identity tables.**

| Column | Type / Constraints | Description |
| --- | --- | --- |
| `id` | PK | Anonymous ballot row identifier |
| `election_id` | FK -> `elections.id` | Target election |
| `encrypted_vote` | Text | Ballot payload encrypted under `elections.public_key_pem` |
| `receipt_hash` | String, **Unique** | Cryptographic receipt hash for ballot inclusion verification |
| `cast_at` | DateTime | Timestamp when the ballot was recorded |

> **CRITICAL ISOLATION BOUNDARY**: `ballot_box` MUST NOT contain `citizen_id`, `voter_eligibility_id`, `egn_hash`, session IDs, IP addresses, or any column/foreign key/shared identifier that links a ballot row back to `citizens_registry` or `voter_eligibility`.

### `audit_logs`
Append-only tamper-evident system audit trail using SHA-256 hash chaining.

| Column | Type / Constraints | Description |
| --- | --- | --- |
| `id` | PK | Audit log entry identifier |
| `election_id` | FK -> `elections.id` (nullable) | Associated election, if applicable |
| `event_type` | String | Structured event name (e.g., `ELECTION_CREATED`, `ELECTION_OPENED`, `VOTE_CAST`, `TALLY_PUBLISHED`) |
| `metadata_json` | JSON / Text | Non-sensitive structured event metadata (never raw EGNs or ballot choices) |
| `prev_row_hash` | String | `row_hash` of the immediately preceding audit log row (or genesis hash for row 1) |
| `row_hash` | String | SHA-256 hash binding `prev_row_hash` and the current row's canonical payload |
| `created_at` | DateTime | Event creation timestamp |

---

## 5. Core Security Invariants (CRITICAL)

Every feature, API route, database migration, server action, and UI component MUST strictly obey the following six non-negotiable invariants:

1. **Strict Ballot Secrecy & Identity Separation**
   - **NEVER** create a foreign key, Prisma relation, join column, or shared identifier between `citizens_registry` / `voter_eligibility` and `ballot_box`.
   - Audit log metadata MUST NEVER record which citizen cast which `ballot_box` row, `receipt_hash`, or ballot option.

2. **Zero Plain-Text EGN Persistence**
   - **NEVER** store raw plain-text EGNs in the database, logs, audit metadata, or persistent browser storage—only the salted SHA-256 `egn_hash` is persisted in `citizens_registry`.

3. **Atomic 1-Person-1-Vote Enforcement**
   - Strict 1-person-1-vote per election MUST be enforced inside an atomic PostgreSQL transaction using row-level locking (`SELECT ... FOR UPDATE` on `voter_eligibility` for `(citizen_id, election_id)`).
   - Within the same atomic transaction: verify `is_eligible = true` and `has_voted = false`, mark `has_voted = true` with `voted_at`, insert the anonymous encrypted ballot into `ballot_box`, and append the hash-chained `audit_logs` entry. If any step fails, roll back the entire transaction.

4. **Post-Vote Coercion Protection**
   - Display the voter's selected option(s) **ONLY in ephemeral client memory** on the immediate post-vote confirmation screen.
   - Never persist the voter's plaintext selection in the database, `localStorage`, `sessionStorage`, or cookies.
   - On return logins (or page reloads after confirmation), display **only** the `Vote Recorded` status and the `receipt_hash`—never the selected option(s).

5. **Zero Interim Tally Leakage**
   - Hide all per-option vote counts and partial tallies while `election.status === 'ACTIVE'` (and before tally publication).
   - Server APIs MUST NOT return option counts or decrypt ballots while an election is `ACTIVE`. Turnout totals (aggregate participation counts) must never reveal candidate/option breakdowns.

6. **Tamper-Evident Append-Only Audit Trail**
   - All security-relevant system events (citizen registration/auth events, election lifecycle transitions, vote casting, tally decryption/publication, admin actions) MUST write to the append-only `audit_logs` table with SHA-256 hash chaining (`prev_row_hash -> row_hash`).
   - Application code MUST NEVER `UPDATE` or `DELETE` rows in `audit_logs`.

---

## 6. High-Level Election Lifecycle

1. **`SETUP`**: Election is configured (`title`, `election_type`, `max_selections`, `election_date`, `start_time`, `end_time`), asymmetric keypair is generated (`public_key_pem`, `private_key_encrypted`), `ballot_options` and `voter_eligibility` rolls are populated. No ballots can be cast.
2. **`ACTIVE`**: Eligible authenticated voters cast encrypted ballots. Vote counts per option are strictly hidden; private key remains encrypted and unused.
3. **`CLOSED`**: Voting window ends; no further ballots are accepted. Election administrators decrypt the election private key and tally `ballot_box` entries for that election.
4. **`PUBLISHED`**: Final verified tally results are made publicly viewable alongside audit log verification and receipt inclusion verification.
