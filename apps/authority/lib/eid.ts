import crypto from "node:crypto";

export const OTP_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const OTP_MAX_ATTEMPTS = 5;
export const CARD_CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const MAX_PIN_ATTEMPTS = 3;

export const CARD_NUMBER_REGEX = /^BG-EID-\d{6}$/;
export const PIN1_REGEX = /^\d{4}$/;
export const PIN2_REGEX = /^\d{5}$/;
export const PUK_REGEX = /^\d{8}$/;

export type CardChallengePurpose = "login" | "unlock" | "sign";

/**
 * Generates a Bulgarian Virtual ID Card serial number in the format `BG-EID-XXXXXX`.
 */
export function generateCardNumber(): string {
  const digits = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
  return `BG-EID-${digits}`;
}

export function isValidCardNumber(value: unknown): value is string {
  return typeof value === "string" && CARD_NUMBER_REGEX.test(value.trim());
}

/**
 * Generates a cryptographically random 4-digit PIN1.
 */
export function generatePin1(): string {
  return crypto.randomInt(0, 10_000).toString().padStart(4, "0");
}

/**
 * Generates a cryptographically random 5-digit PIN2.
 */
export function generatePin2(): string {
  return crypto.randomInt(0, 100_000).toString().padStart(5, "0");
}

/**
 * Generates a cryptographically random 8-digit PUK.
 */
export function generatePuk(): string {
  return crypto.randomInt(0, 100_000_000).toString().padStart(8, "0");
}

export function isValidPin1(value: unknown): value is string {
  return typeof value === "string" && PIN1_REGEX.test(value.trim());
}

export function isValidPin2(value: unknown): value is string {
  return typeof value === "string" && PIN2_REGEX.test(value.trim());
}

export function isValidPuk(value: unknown): value is string {
  return typeof value === "string" && PUK_REGEX.test(value.trim());
}

/**
 * Computes a per-secret salted SHA-256 hash (`<32-hex-salt>:<64-hex-sha256>`)
 * for PIN1, PIN2, or PUK storage in `virtual_id_cards`.
 */
export function hashCardSecret(secret: string): string {
  if (typeof secret !== "string" || secret.length === 0) {
    throw new Error("Card secret must be a non-empty string.");
  }
  const saltHex = crypto.randomBytes(16).toString("hex");
  const digestHex = crypto
    .createHash("sha256")
    .update(`${saltHex}:${secret}`, "utf8")
    .digest("hex");
  return `${saltHex}:${digestHex}`;
}

/**
 * Verifies a submitted PIN1, PIN2, or PUK against a stored `<saltHex>:<digestHex>` hash
 * using constant-time digest comparison (`crypto.timingSafeEqual`).
 */
export function verifyCardSecret(secret: string, storedHash: string): boolean {
  if (typeof secret !== "string" || typeof storedHash !== "string") {
    return false;
  }

  const parts = storedHash.split(":");
  if (parts.length !== 2) {
    return false;
  }

  const [saltHex, expectedDigestHex] = parts;
  if (
    !/^[0-9a-f]{32}$/i.test(saltHex) ||
    !/^[0-9a-f]{64}$/i.test(expectedDigestHex)
  ) {
    return false;
  }

  const computedDigest = crypto
    .createHash("sha256")
    .update(`${saltHex}:${secret}`, "utf8")
    .digest();
  const expectedDigest = Buffer.from(expectedDigestHex, "hex");

  return (
    computedDigest.length === expectedDigest.length &&
    crypto.timingSafeEqual(computedDigest, expectedDigest)
  );
}

/**
 * Validates that a string is a well-formed SPKI PEM ECDSA P-256 (`prime256v1`) public key.
 */
export function validateEcP256PublicKeyPem(pem: unknown): pem is string {
  if (typeof pem !== "string") {
    return false;
  }
  const normalized = pem.trim();
  if (
    !normalized.startsWith("-----BEGIN PUBLIC KEY-----") ||
    !normalized.endsWith("-----END PUBLIC KEY-----")
  ) {
    return false;
  }

  try {
    const keyObject = crypto.createPublicKey({
      key: normalized,
      format: "pem",
      type: "spki",
    });

    if (keyObject.asymmetricKeyType !== "ec") {
      return false;
    }

    const details = keyObject.asymmetricKeyDetails;
    return (
      details?.namedCurve === "prime256v1" || details?.namedCurve === "P-256"
    );
  } catch {
    return false;
  }
}

/**
 * Verifies a base64-encoded ECDSA P-256 SHA-256 signature in IEEE P1363 format
 * (native output of browser Web Crypto `crypto.subtle.sign` for ECDSA P-256).
 */
export function verifyEcdsaP256Signature(
  publicKeyPem: string,
  challenge: string,
  signatureBase64: string
): boolean {
  if (
    !validateEcP256PublicKeyPem(publicKeyPem) ||
    typeof challenge !== "string" ||
    challenge.length === 0 ||
    typeof signatureBase64 !== "string" ||
    signatureBase64.trim().length === 0
  ) {
    return false;
  }

  try {
    const signatureBytes = Buffer.from(signatureBase64.trim(), "base64");
    // P-256 IEEE P1363 raw (r || s) signature is exactly 64 bytes
    if (signatureBytes.length !== 64) {
      return false;
    }

    const keyObject = crypto.createPublicKey({
      key: publicKeyPem.trim(),
      format: "pem",
      type: "spki",
    });

    return crypto.verify(
      "sha256",
      Buffer.from(challenge, "utf8"),
      {
        key: keyObject,
        dsaEncoding: "ieee-p1363",
      },
      signatureBytes
    );
  } catch {
    return false;
  }
}

interface EnrollmentOtpRecord {
  citizenId: string | null;
  electionId: string | null;
  otpHash: string | null;
  expiresAt: number;
  attemptsRemaining: number;
}

export interface CardChallengeRecord {
  purpose: CardChallengePurpose;
  cardNumber: string;
  citizenId: string;
  electionId: string | null;
  challenge: string;
  expiresAt: number;
}

const globalForEidStores = globalThis as unknown as {
  evotingOtpStore?: Map<string, EnrollmentOtpRecord>;
  evotingCardChallengeStore?: Map<string, CardChallengeRecord>;
};

function getOtpStore(): Map<string, EnrollmentOtpRecord> {
  if (!globalForEidStores.evotingOtpStore) {
    globalForEidStores.evotingOtpStore = new Map<string, EnrollmentOtpRecord>();
  }
  return globalForEidStores.evotingOtpStore;
}

function getCardChallengeStore(): Map<string, CardChallengeRecord> {
  if (!globalForEidStores.evotingCardChallengeStore) {
    globalForEidStores.evotingCardChallengeStore = new Map<
      string,
      CardChallengeRecord
    >();
  }
  return globalForEidStores.evotingCardChallengeStore;
}

export function clearEidAuthStores(): void {
  getOtpStore().clear();
  getCardChallengeStore().clear();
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
  const store = getCardChallengeStore();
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

  store.delete(enrollmentToken);
  return {
    valid: true,
    citizenId: record.citizenId!,
    electionId: record.electionId!,
  };
}

/**
 * Creates a single-use cryptographic challenge bound to a Virtual ID Card and purpose.
 */
export function createCardChallenge(
  input: {
    purpose: CardChallengePurpose;
    cardNumber: string;
    citizenId: string;
    electionId?: string | null;
  },
  now: number = Date.now()
): { challengeToken: string; challenge: string; expiresAt: number } {
  pruneExpiredChallenges(now);

  const challengeToken = crypto.randomBytes(32).toString("hex");
  const nonce = crypto.randomBytes(32).toString("hex");
  const challenge = input.electionId
    ? `BG-EID:${input.purpose}:${input.cardNumber}:${input.electionId}:${nonce}`
    : `BG-EID:${input.purpose}:${input.cardNumber}:${nonce}`;
  const expiresAt = now + CARD_CHALLENGE_TTL_MS;

  getCardChallengeStore().set(challengeToken, {
    purpose: input.purpose,
    cardNumber: input.cardNumber,
    citizenId: input.citizenId,
    electionId: input.electionId ?? null,
    challenge,
    expiresAt,
  });

  return { challengeToken, challenge, expiresAt };
}

/**
 * Atomically consumes and validates a single-use Virtual ID Card challenge.
 */
export function consumeCardChallenge(
  challengeToken: string,
  expectedPurpose: CardChallengePurpose,
  now: number = Date.now()
): CardChallengeRecord | null {
  pruneExpiredChallenges(now);

  if (
    typeof challengeToken !== "string" ||
    !/^[0-9a-f]{64}$/i.test(challengeToken)
  ) {
    return null;
  }

  const store = getCardChallengeStore();
  const record = store.get(challengeToken);
  if (!record) {
    return null;
  }

  // Always delete immediately to enforce single-use replay protection
  store.delete(challengeToken);

  if (record.purpose !== expectedPurpose || record.expiresAt <= now) {
    return null;
  }

  return record;
}
