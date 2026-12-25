import type { ElectionStatus } from "@prisma-ballot/client";
import { computeEffectiveElectionStatus } from "./lifecycle";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RECEIPT_HASH_REGEX = /^[0-9a-f]{64}$/i;
const BASE64_REGEX =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const MIN_ENCRYPTED_VOTE_BYTES = 256; // 2048-bit RSA ciphertext
const MAX_ENCRYPTED_VOTE_BYTES = 512; // Up to 4096-bit RSA ciphertext

/**
 * Truncates a timestamp to the UTC hour boundary (minutes = 0, seconds = 0, ms = 0)
 * to prevent timing correlation across `voter_eligibility.voted_at`, `used_tokens.used_at`,
 * and `ballot_box.cast_at`.
 */
export function truncateToHour(date: Date = new Date()): Date {
  return new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate(),
      date.getUTCHours(),
      0,
      0,
      0
    )
  );
}

export function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

export function isValidReceiptHash(value: unknown): value is string {
  return typeof value === "string" && RECEIPT_HASH_REGEX.test(value.trim());
}

export function isValidBase64Bytes(
  value: unknown,
  minBytes: number,
  maxBytes: number
): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length % 4 !== 0 ||
    !BASE64_REGEX.test(trimmed)
  ) {
    return false;
  }
  const decodedLength = Buffer.from(trimmed, "base64").length;
  return decodedLength >= minBytes && decodedLength <= maxBytes;
}

export function isValidEncryptedVote(value: unknown): value is string {
  return isValidBase64Bytes(
    value,
    MIN_ENCRYPTED_VOTE_BYTES,
    MAX_ENCRYPTED_VOTE_BYTES
  );
}

export interface ElectionWindowCheckInput {
  status: ElectionStatus | string;
  start_time: Date;
  end_time: Date;
}

/**
 * Checks whether an election is automatically ACTIVE based on server timestamps
 * (`start_time <= now <= end_time`) and has not yet been PUBLISHED.
 */
export function isElectionWithinVotingWindow(
  election: ElectionWindowCheckInput,
  now: Date = new Date()
): boolean {
  return computeEffectiveElectionStatus(election, now) === "ACTIVE";
}
