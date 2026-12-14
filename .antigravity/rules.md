# Repository Agent Rules

Before planning or modifying any code in this repository, you MUST read ARCHITECTURE.md and strictly obey all Core Security Invariants listed inside it.

## Non-Negotiable Core Security Invariants Summary

1. **No Voter-to-Ballot Link**: NEVER create a foreign key, relation, or shared identifier between `citizens_registry` / `voter_eligibility` and `ballot_box`.
2. **No Plain-Text EGNs**: NEVER store raw plain-text EGNs in the database, logs, or persistent storage—only salted SHA-256 `egn_hash`.
3. **Atomic 1-Person-1-Vote**: Enforce strict 1-person-1-vote per election via atomic database transactions using `SELECT ... FOR UPDATE` on `voter_eligibility`.
4. **Post-Vote Coercion Protection**: Show selected option(s) ONLY in client memory on the immediate confirmation screen; on return logins, display only `Vote Recorded` status and the `receipt_hash`.
5. **No Interim Tallies**: Hide all option vote counts while `election.status === 'ACTIVE'`.
6. **Hash-Chained Append-Only Audit Logs**: All system events must write to the append-only `audit_logs` table with SHA-256 hash chaining (`prev_row_hash -> row_hash`). Never mutate or delete audit log rows.
