import crypto from "node:crypto";
import type { ElectionStatus } from "@prisma/client";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VOTER_KEY_HEX_REGEX = /^[0-9a-f]{64}$/i;
const BASE64_REGEX =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const MIN_ENCRYPTED_VOTE_BYTES = 256; // 2048-bit RSA ciphertext
const MAX_ENCRYPTED_VOTE_BYTES = 512; // Up to 4096-bit RSA ciphertext

/**
 * Truncates a timestamp to the UTC hour boundary (minutes = 0, seconds = 0, ms = 0)
 * to prevent timing correlation between `voter_eligibility.voted_at` and `ballot_box.cast_at`.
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

/**
 * Generates a cryptographically random 32-byte (256-bit) hex blind voter key.
 * Returned once to the authenticated citizen and NEVER persisted in plaintext.
 */
export function generateVoterKey(): string {
  return crypto.randomBytes(32).toString("hex");
}

/**
 * Computes the SHA-256 hex hash of a blind voter key.
 * Only this hash (`key_hash`) is persisted in `voting_tokens`.
 */
export function hashVoterKey(voterKey: string): string {
  return crypto.createHash("sha256").update(voterKey.toLowerCase(), "utf8").digest("hex");
}

/**
 * Generates a unique cryptographic receipt hash for a cast encrypted ballot.
 * Salted with 16 random bytes so receipts are unlinkable and collision-free.
 */
export function generateReceiptHash(
  electionId: string,
  encryptedVote: string
): string {
  const randomSalt = crypto.randomBytes(16).toString("hex");
  return crypto
    .createHash("sha256")
    .update(`${electionId}:${encryptedVote}:${randomSalt}`, "utf8")
    .digest("hex");
}

export function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

export function isValidVoterKey(value: unknown): value is string {
  return typeof value === "string" && VOTER_KEY_HEX_REGEX.test(value.trim());
}

export function isValidEncryptedVote(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length % 4 !== 0 || !BASE64_REGEX.test(trimmed)) {
    return false;
  }

  const decoded = Buffer.from(trimmed, "base64");
  return (
    decoded.length >= MIN_ENCRYPTED_VOTE_BYTES &&
    decoded.length <= MAX_ENCRYPTED_VOTE_BYTES
  );
}

export interface ElectionWindowCheckInput {
  status: ElectionStatus | string;
  start_time: Date;
  end_time: Date;
}

/**
 * Checks whether an election is ACTIVE and currently within [start_time, end_time].
 */
export function isElectionWithinVotingWindow(
  election: ElectionWindowCheckInput,
  now: Date = new Date()
): boolean {
  if (election.status !== "ACTIVE") {
    return false;
  }
  const nowMs = now.getTime();
  return (
    nowMs >= election.start_time.getTime() &&
    nowMs <= election.end_time.getTime()
  );
}
