import crypto from "node:crypto";
import { ElectionStatus, type PrismaClient } from "@prisma/client";

export const OTP_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const OTP_MAX_ATTEMPTS = 5;
export const WEBAUTHN_CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes

export interface WebAuthnConfig {
  rpName: string;
  rpID: string;
  origin: string;
}

/**
 * Returns WebAuthn Relying Party configuration from environment variables,
 * defaulting to localhost for local development.
 */
export function getWebAuthnConfig(): WebAuthnConfig {
  return {
    rpName: process.env.WEBAUTHN_RP_NAME?.trim() || "Republic of Bulgaria E-Voting",
    rpID: process.env.WEBAUTHN_RP_ID?.trim() || "localhost",
    origin: process.env.WEBAUTHN_ORIGIN?.trim() || "http://localhost:3000",
  };
}

export interface ReferenceElection {
  id: string;
  title: string;
  election_date: Date;
  status: ElectionStatus;
}

/**
 * Selects the nearest active or upcoming election from `elections` for 18+ age verification:
 * 1. Earliest `ACTIVE` election by `election_date`
 * 2. Else nearest upcoming `SETUP` election (`election_date >= today UTC`)
 * 3. Else earliest `SETUP` election
 */
export async function findReferenceElection(
  db: PrismaClient,
  now: Date = new Date()
): Promise<ReferenceElection | null> {
  const activeElection = await db.election.findFirst({
    where: { status: ElectionStatus.ACTIVE },
    orderBy: { election_date: "asc" },
    select: { id: true, title: true, election_date: true, status: true },
  });

  if (activeElection) {
    return activeElection;
  }

  const todayUtcStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  );

  const upcomingSetup = await db.election.findFirst({
    where: {
      status: ElectionStatus.SETUP,
      election_date: { gte: todayUtcStart },
    },
    orderBy: { election_date: "asc" },
    select: { id: true, title: true, election_date: true, status: true },
  });

  if (upcomingSetup) {
    return upcomingSetup;
  }

  return db.election.findFirst({
    where: { status: ElectionStatus.SETUP },
    orderBy: { election_date: "asc" },
    select: { id: true, title: true, election_date: true, status: true },
  });
}

interface EnrollmentOtpRecord {
  citizenId: string | null;
  electionId: string | null;
  otpHash: string | null;
  expiresAt: number;
  attemptsRemaining: number;
}

interface WebAuthnChallengeRecord {
  type: "registration" | "authentication";
  citizenId: string;
  challenge: string;
  expiresAt: number;
}

const globalForAuthStores = globalThis as unknown as {
  evotingOtpStore?: Map<string, EnrollmentOtpRecord>;
  evotingChallengeStore?: Map<string, WebAuthnChallengeRecord>;
};

function getOtpStore(): Map<string, EnrollmentOtpRecord> {
  if (!globalForAuthStores.evotingOtpStore) {
    globalForAuthStores.evotingOtpStore = new Map<string, EnrollmentOtpRecord>();
  }
  return globalForAuthStores.evotingOtpStore;
}

function getChallengeStore(): Map<string, WebAuthnChallengeRecord> {
  if (!globalForAuthStores.evotingChallengeStore) {
    globalForAuthStores.evotingChallengeStore = new Map<
      string,
      WebAuthnChallengeRecord
    >();
  }
  return globalForAuthStores.evotingChallengeStore;
}

export function clearAuthStores(): void {
  getOtpStore().clear();
  getChallengeStore().clear();
}

function pruneExpiredOtpRecords(now: number): void {
  const store = getOtpStore();
  for (const [token, record] of store.entries()) {
    if (record.expiresAt <= now) {
      store.delete(token);
    }
  }
}

function pruneExpiredChallenges(now: number): void {
  const store = getChallengeStore();
  for (const [token, record] of store.entries()) {
    if (record.expiresAt <= now) {
      store.delete(token);
    }
  }
}

function hashOtp(enrollmentToken: string, otp: string): string {
  return crypto
    .createHash("sha256")
    .update(`${enrollmentToken}:${otp}`, "utf8")
    .digest("hex");
}

/**
 * Generates a cryptographically random 6-digit OTP and stores only its SHA-256 hash in memory.
 */
export function createEnrollmentOtp(
  citizenId: string,
  electionId: string,
  now: number = Date.now()
): { enrollmentToken: string; otp: string; expiresAt: number } {
  pruneExpiredOtpRecords(now);

  const enrollmentToken = crypto.randomBytes(32).toString("hex");
  const otp = crypto.randomInt(100000, 1000000).toString();
  const expiresAt = now + OTP_TTL_MS;

  getOtpStore().set(enrollmentToken, {
    citizenId,
    electionId,
    otpHash: hashOtp(enrollmentToken, otp),
    expiresAt,
    attemptsRemaining: OTP_MAX_ATTEMPTS,
  });

  return { enrollmentToken, otp, expiresAt };
}

/**
 * Creates a non-verifiable dummy token for ineligible/invalid EGNs to prevent enumeration.
 */
export function createDummyEnrollmentOtp(now: number = Date.now()): {
  enrollmentToken: string;
  expiresAt: number;
} {
  pruneExpiredOtpRecords(now);

  const enrollmentToken = crypto.randomBytes(32).toString("hex");
  const expiresAt = now + OTP_TTL_MS;

  getOtpStore().set(enrollmentToken, {
    citizenId: null,
    electionId: null,
    otpHash: null,
    expiresAt,
    attemptsRemaining: OTP_MAX_ATTEMPTS,
  });

  return { enrollmentToken, expiresAt };
}

export type VerifyEnrollmentOtpResult =
  | {
      valid: true;
      citizenId: string;
      electionId: string;
    }
  | {
      valid: false;
      reason:
        | "INVALID_FORMAT"
        | "TOKEN_NOT_FOUND"
        | "EXPIRED"
        | "ATTEMPTS_EXCEEDED"
        | "MISMATCH";
      citizenId?: string;
      electionId?: string;
    };

/**
 * Verifies a 6-digit OTP using constant-time digest comparison and consumes it upon success.
 */
export function verifyEnrollmentOtp(
  enrollmentToken: string,
  otp: string,
  now: number = Date.now()
): VerifyEnrollmentOtpResult {
  pruneExpiredOtpRecords(now);

  if (
    typeof enrollmentToken !== "string" ||
    !/^[0-9a-f]{64}$/i.test(enrollmentToken) ||
    typeof otp !== "string" ||
    !/^\d{6}$/.test(otp)
  ) {
    return { valid: false, reason: "INVALID_FORMAT" };
  }

  const store = getOtpStore();
  const record = store.get(enrollmentToken);
  if (!record) {
    return { valid: false, reason: "TOKEN_NOT_FOUND" };
  }

  if (record.expiresAt <= now) {
    store.delete(enrollmentToken);
    return {
      valid: false,
      reason: "EXPIRED",
      citizenId: record.citizenId ?? undefined,
      electionId: record.electionId ?? undefined,
    };
  }

  if (record.attemptsRemaining <= 0) {
    store.delete(enrollmentToken);
    return {
      valid: false,
      reason: "ATTEMPTS_EXCEEDED",
      citizenId: record.citizenId ?? undefined,
      electionId: record.electionId ?? undefined,
    };
  }

  // Always compute a digest and run timingSafeEqual to minimize timing differences
  const submittedHash = Buffer.from(hashOtp(enrollmentToken, otp), "hex");
  const expectedHash = record.otpHash
    ? Buffer.from(record.otpHash, "hex")
    : crypto.randomBytes(32);

  const isMatch =
    record.otpHash !== null &&
    record.citizenId !== null &&
    record.electionId !== null &&
    submittedHash.length === expectedHash.length &&
    crypto.timingSafeEqual(submittedHash, expectedHash);

  if (!isMatch) {
    record.attemptsRemaining -= 1;
    if (record.attemptsRemaining <= 0) {
      store.delete(enrollmentToken);
    }
    return {
      valid: false,
      reason: "MISMATCH",
      citizenId: record.citizenId ?? undefined,
      electionId: record.electionId ?? undefined,
    };
  }

  // Single-use consumption
  store.delete(enrollmentToken);
  return {
    valid: true,
    citizenId: record.citizenId!,
    electionId: record.electionId!,
  };
}

/**
 * Stores a single-use WebAuthn challenge bound to a citizen ID.
 */
export function storeWebAuthnChallenge(
  type: "registration" | "authentication",
  citizenId: string,
  challenge: string,
  now: number = Date.now()
): string {
  pruneExpiredChallenges(now);

  const token = crypto.randomBytes(32).toString("hex");
  getChallengeStore().set(token, {
    type,
    citizenId,
    challenge,
    expiresAt: now + WEBAUTHN_CHALLENGE_TTL_MS,
  });

  return token;
}

/**
 * Atomically consumes and returns a stored WebAuthn challenge if valid, matching type, and unexpired.
 */
export function consumeWebAuthnChallenge(
  token: string,
  expectedType: "registration" | "authentication",
  now: number = Date.now()
): { citizenId: string; challenge: string } | null {
  pruneExpiredChallenges(now);

  if (typeof token !== "string" || !/^[0-9a-f]{64}$/i.test(token)) {
    return null;
  }

  const store = getChallengeStore();
  const record = store.get(token);
  if (!record) {
    return null;
  }

  // Always delete on retrieval attempt to guarantee single-use challenges
  store.delete(token);

  if (record.type !== expectedType || record.expiresAt <= now) {
    return null;
  }

  return {
    citizenId: record.citizenId,
    challenge: record.challenge,
  };
}
