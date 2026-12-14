import crypto from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";

export const AUDIT_GENESIS_HASH = "0".repeat(64);

type AuditDbClient = PrismaClient | Prisma.TransactionClient;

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
