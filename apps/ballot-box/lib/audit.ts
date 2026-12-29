import crypto from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma-ballot/client";

export const AUDIT_GENESIS_HASH = "0".repeat(64);
const AUDIT_LOG_ADVISORY_LOCK_KEY = 7391042158;

type AuditDbClient = PrismaClient | Prisma.TransactionClient;

const FORBIDDEN_EGN_KEYS = new Set([
  "egn",
  "rawegn",
  "plainegn",
  "plaintextegn",
  "citizenegn",
  "voteregn",
]);

const FORBIDDEN_SECRET_AND_LINKING_KEYS = new Set([
  "voterkey",
  "rawvoterkey",
  "votingkey",
  "keyhash",
  "tokenhash",
  "preparedmsg",
  "blindedmsg",
  "blindsig",
  "signature",
  "optionid",
  "optionids",
  "selectedoption",
  "selectedoptions",
  "plaintextvote",
  "ballotchoice",
  "receipthash",
  "pin1",
  "pin2",
  "puk",
  "pin1hash",
  "pin2hash",
  "pukhash",
  "authprivatekey",
  "signprivatekey",
  "privatekey",
  "privatekeypem",
  "encryptedprivatekey",
  "aeskey",
  "sharehex",
  "trusteeshares",
  "newpin1",
  "newpin2",
  "ip",
  "ipaddress",
  "clientip",
  "xforwardedfor",
  "xrealip",
  "useragent",
]);

/**
 * Security Invariants #1 & #2 safeguard: rejects audit metadata containing raw plain-text EGNs,
 * blind tokens/hashes/signatures, receipt hashes, or plaintext ballot choices.
 */
export function assertNoRawEgnInMetadata(value: unknown, path = "metadata"): void {
  if (typeof value === "string") {
    if (/^\d{10}$/.test(value.trim())) {
      throw new Error(
        `Security Invariant #2 violation: potential raw 10-digit EGN detected in audit log field "${path}".`
      );
    }
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      assertNoRawEgnInMetadata(item, `${path}[${index}]`)
    );
    return;
  }

  if (value !== null && typeof value === "object") {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      const normalizedKey = key.toLowerCase().replace(/[_-]/g, "");
      if (FORBIDDEN_EGN_KEYS.has(normalizedKey)) {
        throw new Error(
          `Security Invariant #2 violation: forbidden raw EGN key "${key}" in audit metadata.`
        );
      }
      if (FORBIDDEN_SECRET_AND_LINKING_KEYS.has(normalizedKey)) {
        throw new Error(
          `Security Invariant #1 violation: forbidden ballot-linking or secret key "${key}" in audit metadata.`
        );
      }
      assertNoRawEgnInMetadata(nested, `${path}.${key}`);
    }
  }
}

export interface AuditRowHashInput {
  prevRowHash: string;
  electionId: string | null;
  eventType: string;
  metadataJson: Prisma.InputJsonValue | unknown;
  createdAt: Date;
}

export interface AppendAuditLogInput {
  electionId?: string | null;
  eventType: string;
  metadataJson: Prisma.InputJsonObject;
  createdAt?: Date;
}

/**
 * Produces a deterministic canonical JSON string with recursively sorted object keys
 * so SHA-256 verification remains identical even after PostgreSQL jsonb normalization.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }

  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  const entries = sortedKeys
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`);

  return `{${entries.join(",")}}`;
}

/**
 * Computes the SHA-256 chain hash binding prev_row_hash and the row's canonical payload.
 */
export function computeAuditRowHash(input: AuditRowHashInput): string {
  const payload = [
    input.prevRowHash,
    input.electionId ?? "",
    input.eventType,
    canonicalizeJson(input.metadataJson),
    input.createdAt.toISOString(),
  ].join("|");

  return crypto.createHash("sha256").update(payload, "utf8").digest("hex");
}

/**
 * Appends a tamper-evident hash-chained row to `audit_logs`.
 * Security Invariant #6: NEVER UPDATE or DELETE rows in `audit_logs`.
 */
export async function appendAuditLog(
  db: AuditDbClient,
  input: AppendAuditLogInput
) {
  assertNoRawEgnInMetadata(input.metadataJson);

  const latest = await db.auditLog.findFirst({
    orderBy: { id: "desc" },
    select: { row_hash: true },
  });

  const prevRowHash = latest?.row_hash ?? AUDIT_GENESIS_HASH;
  const createdAt = input.createdAt ?? new Date();
  const electionId = input.electionId ?? null;

  const rowHash = computeAuditRowHash({
    prevRowHash,
    electionId,
    eventType: input.eventType,
    metadataJson: input.metadataJson,
    createdAt,
  });

  return db.auditLog.create({
    data: {
      election_id: electionId,
      event_type: input.eventType,
      metadata_json: input.metadataJson,
      prev_row_hash: prevRowHash,
      row_hash: rowHash,
      created_at: createdAt,
    },
  });
}

/**
 * Appends a tamper-evident hash-chained row inside an existing Prisma transaction,
 * acquiring the PostgreSQL transaction-scoped advisory lock first so concurrent
 * transactions maintain a strictly linear `prev_row_hash -> row_hash` chain.
 */
export async function appendAuditLogInTransaction(
  tx: Prisma.TransactionClient,
  input: AppendAuditLogInput
) {
  assertNoRawEgnInMetadata(input.metadataJson);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${AUDIT_LOG_ADVISORY_LOCK_KEY})`;
  return appendAuditLog(tx, input);
}

/**
 * Serializes concurrent audit_logs appends using a PostgreSQL transaction-scoped advisory lock.
 */
export async function appendAuditLogLocked(
  prisma: PrismaClient,
  input: AppendAuditLogInput
) {
  assertNoRawEgnInMetadata(input.metadataJson);

  return prisma.$transaction(async (tx) => {
    return appendAuditLogInTransaction(tx, input);
  });
}

export interface VerifiableAuditRow {
  id: bigint;
  election_id: string | null;
  event_type: string;
  metadata_json: unknown;
  prev_row_hash: string;
  row_hash: string;
  created_at: Date;
}

/**
 * Verifies integrity and linkage of an ordered sequence of audit_logs rows (ORDER BY id ASC).
 */
export function verifyAuditChain(rows: VerifiableAuditRow[]): {
  valid: boolean;
  brokenAtId?: bigint;
  reason?: string;
} {
  let expectedPrevHash = AUDIT_GENESIS_HASH;

  for (const row of rows) {
    if (row.prev_row_hash !== expectedPrevHash) {
      return {
        valid: false,
        brokenAtId: row.id,
        reason: "prev_row_hash does not match the preceding row_hash.",
      };
    }

    const expectedRowHash = computeAuditRowHash({
      prevRowHash: row.prev_row_hash,
      electionId: row.election_id,
      eventType: row.event_type,
      metadataJson: row.metadata_json,
      createdAt: row.created_at,
    });

    if (row.row_hash !== expectedRowHash) {
      return {
        valid: false,
        brokenAtId: row.id,
        reason: "row_hash does not match recomputed SHA-256 payload hash.",
      };
    }

    expectedPrevHash = row.row_hash;
  }

  return { valid: true };
}
