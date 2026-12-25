import crypto from "node:crypto";
import { ElectionType } from "@prisma-ballot/client";
import { canonicalizeJson } from "./audit";

export type DecreeIssuingAuthority =
  | "PRESIDENT_OF_BULGARIA"
  | "CENTRAL_ELECTORAL_COMMISSION_CIK";

export interface DecreeBallotOptionInput {
  optionNumber: number;
  title: string;
  subtitleOrParty?: string | null;
  isNoneOfAbove?: boolean;
}

export interface ElectionDecreePayload {
  decreeNumber: string;
  issuingAuthority: DecreeIssuingAuthority;
  issuedAt: string;
  title: string;
  electionType: ElectionType;
  maxSelections: number;
  electionDate: string; // YYYY-MM-DD
  startTime: string; // ISO-8601
  endTime: string; // ISO-8601
  ballotOptions: DecreeBallotOptionInput[];
}

export interface SignedDecreeEnvelope {
  authorityKeyId: string;
  payload: ElectionDecreePayload;
  signature: string; // base64 ECDSA P-256 SHA-256 DER signature
}

export const DEV_TEST_AUTHORITY_KEY_ID = "DEV-TEST-CIK-AUTHORITY-2026";
export const PROD_AUTHORITY_KEY_ID = "OFFICIAL-BG-DECREE-AUTHORITY";

const DEV_TEST_AUTHORITY_PUBLIC_KEY_PEM = [
  "-----BEGIN PUBLIC KEY-----",
  "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAESChQDKo8EBJI0wabfTWhBjCshU8h",
  "+ZTmckCf7frbXu5KqNr4nfF7I06qHVy/cy3ywHJYbm1fk4vBdfo7OPyoDA==",
  "-----END PUBLIC KEY-----",
].join("\n");

const DEV_TEST_AUTHORITY_PRIVATE_KEY_PEM = [
  "-----BEGIN PRIVATE KEY-----",
  "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg+xz6EE+mmaJqx6BJ",
  "nF//o/63h28CY39IpDrHVfc0+1yhRANCAARIKFAMqjwQEkjTBpt9NaEGMKyFTyH5",
  "lOZyQJ/t+tte7kqo2vid8XsjTqodXL9zLfLAclhubV+Ti8F1+js4/KgM",
  "-----END PRIVATE KEY-----",
].join("\n");

const VALID_AUTHORITIES = new Set<DecreeIssuingAuthority>([
  "PRESIDENT_OF_BULGARIA",
  "CENTRAL_ELECTORAL_COMMISSION_CIK",
]);

const VALID_ELECTION_TYPES = new Set<ElectionType>([
  ElectionType.PRESIDENTIAL,
  ElectionType.PARLIAMENTARY,
  ElectionType.REFERENDUM,
  ElectionType.LOCAL,
]);

export function isTestDecreeSignerEnabled(): boolean {
  return (
    process.env.NODE_ENV !== "production" ||
    process.env.ALLOW_TEST_DECREE_SIGNER === "true"
  );
}

export function getTrustedDecreeAuthorityPublicKeys(): Record<string, string> {
  const keys: Record<string, string> = {};

  const configuredPem = process.env.DECREE_AUTHORITY_PUBLIC_KEY_PEM?.trim();
  if (configuredPem) {
    keys[PROD_AUTHORITY_KEY_ID] = configuredPem.replace(/\\n/g, "\n");
  }

  if (isTestDecreeSignerEnabled()) {
    keys[DEV_TEST_AUTHORITY_KEY_ID] = DEV_TEST_AUTHORITY_PUBLIC_KEY_PEM;
  }

  return keys;
}

export type DecreeValidationResult =
  | {
      valid: true;
      normalized: ElectionDecreePayload;
      startTimeDate: Date;
      endTimeDate: Date;
      electionDateObj: Date;
    }
  | {
      valid: false;
      error: string;
    };

export function validateDecreePayload(raw: unknown): DecreeValidationResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, error: "Decree payload must be a JSON object." };
  }

  const input = raw as Record<string, unknown>;
  const decreeNumber =
    typeof input.decreeNumber === "string" ? input.decreeNumber.trim() : "";
  const issuingAuthority =
    typeof input.issuingAuthority === "string"
      ? (input.issuingAuthority.trim() as DecreeIssuingAuthority)
      : ("" as DecreeIssuingAuthority);
  const issuedAt =
    typeof input.issuedAt === "string" ? input.issuedAt.trim() : "";
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const electionType =
    typeof input.electionType === "string"
      ? (input.electionType.trim() as ElectionType)
      : ("" as ElectionType);
  const maxSelections =
    typeof input.maxSelections === "number"
      ? input.maxSelections
      : Number(input.maxSelections ?? 1);
  const electionDate =
    typeof input.electionDate === "string" ? input.electionDate.trim() : "";
  const startTime =
    typeof input.startTime === "string" ? input.startTime.trim() : "";
  const endTime = typeof input.endTime === "string" ? input.endTime.trim() : "";

  if (!/^[A-Z0-9_-]{4,64}$/i.test(decreeNumber)) {
    return {
      valid: false,
      error:
        "decreeNumber must be 4–64 alphanumeric, dash, or underscore characters.",
    };
  }

  if (!VALID_AUTHORITIES.has(issuingAuthority)) {
    return {
      valid: false,
      error:
        "issuingAuthority must be PRESIDENT_OF_BULGARIA or CENTRAL_ELECTORAL_COMMISSION_CIK.",
    };
  }

  const issuedAtDate = new Date(issuedAt);
  if (!issuedAt || Number.isNaN(issuedAtDate.getTime())) {
    return { valid: false, error: "issuedAt must be a valid ISO-8601 timestamp." };
  }

  if (title.length < 5 || title.length > 200) {
    return {
      valid: false,
      error: "Election title must be between 5 and 200 characters.",
    };
  }

  if (!VALID_ELECTION_TYPES.has(electionType)) {
    return {
      valid: false,
      error:
        "electionType must be PRESIDENTIAL, PARLIAMENTARY, REFERENDUM, or LOCAL.",
    };
  }

  if (!Number.isInteger(maxSelections) || maxSelections < 1 || maxSelections > 10) {
    return {
      valid: false,
      error: "maxSelections must be an integer between 1 and 10.",
    };
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(electionDate)) {
    return {
      valid: false,
      error: "electionDate must be in YYYY-MM-DD format.",
    };
  }
  const electionDateObj = new Date(`${electionDate}T00:00:00.000Z`);
  if (Number.isNaN(electionDateObj.getTime())) {
    return { valid: false, error: "electionDate is not a valid calendar date." };
  }

  const startTimeDate = new Date(startTime);
  const endTimeDate = new Date(endTime);
  if (
    !startTime ||
    Number.isNaN(startTimeDate.getTime()) ||
    !endTime ||
    Number.isNaN(endTimeDate.getTime())
  ) {
    return {
      valid: false,
      error: "startTime and endTime must be valid ISO-8601 timestamps.",
    };
  }

  if (endTimeDate.getTime() <= startTimeDate.getTime()) {
    return {
      valid: false,
      error: "endTime must be strictly later than startTime.",
    };
  }

  if (!Array.isArray(input.ballotOptions) || input.ballotOptions.length < 2) {
    return {
      valid: false,
      error: "A decree must include at least 2 ballotOptions.",
    };
  }

  if (input.ballotOptions.length > 50) {
    return {
      valid: false,
      error: "A decree cannot exceed 50 ballotOptions.",
    };
  }

  const seenOptionNumbers = new Set<number>();
  const normalizedOptions: DecreeBallotOptionInput[] = [];

  for (const rawOpt of input.ballotOptions) {
    if (!rawOpt || typeof rawOpt !== "object" || Array.isArray(rawOpt)) {
      return { valid: false, error: "Each ballot option must be an object." };
    }
    const opt = rawOpt as Record<string, unknown>;
    const optionNumber =
      typeof opt.optionNumber === "number"
        ? opt.optionNumber
        : Number(opt.optionNumber);
    const optTitle = typeof opt.title === "string" ? opt.title.trim() : "";
    const subtitleOrParty =
      typeof opt.subtitleOrParty === "string" && opt.subtitleOrParty.trim().length > 0
        ? opt.subtitleOrParty.trim()
        : null;
    const isNoneOfAbove = Boolean(opt.isNoneOfAbove);

    if (!Number.isInteger(optionNumber) || optionNumber < 1) {
      return {
        valid: false,
        error: "Each ballot option requires a positive integer optionNumber.",
      };
    }

    if (seenOptionNumbers.has(optionNumber)) {
      return {
        valid: false,
        error: `Duplicate ballot optionNumber: ${optionNumber}.`,
      };
    }
    seenOptionNumbers.add(optionNumber);

    if (optTitle.length < 1 || optTitle.length > 160) {
      return {
        valid: false,
        error: "Each ballot option title must be between 1 and 160 characters.",
      };
    }

    normalizedOptions.push({
      optionNumber,
      title: optTitle,
      subtitleOrParty,
      isNoneOfAbove,
    });
  }

  normalizedOptions.sort((a, b) => a.optionNumber - b.optionNumber);

  return {
    valid: true,
    normalized: {
      decreeNumber,
      issuingAuthority,
      issuedAt,
      title,
      electionType,
      maxSelections,
      electionDate,
      startTime,
      endTime,
      ballotOptions: normalizedOptions,
    },
    startTimeDate,
    endTimeDate,
    electionDateObj,
  };
}

export function computeDecreeHash(payload: ElectionDecreePayload): string {
  return crypto
    .createHash("sha256")
    .update(canonicalizeJson(payload), "utf8")
    .digest("hex");
}

export function signTestDecreePayload(
  payload: ElectionDecreePayload
): SignedDecreeEnvelope {
  if (!isTestDecreeSignerEnabled()) {
    throw new Error("Test decree signer is disabled in production.");
  }

  const canonical = canonicalizeJson(payload);
  const signature = crypto
    .sign("sha256", Buffer.from(canonical, "utf8"), {
      key: DEV_TEST_AUTHORITY_PRIVATE_KEY_PEM,
    })
    .toString("base64");

  return {
    authorityKeyId: DEV_TEST_AUTHORITY_KEY_ID,
    payload,
    signature,
  };
}

export function verifyDecreeSignature(
  envelope: SignedDecreeEnvelope,
  trustedKeysOverride?: Record<string, string>
): { valid: boolean; reason?: string } {
  if (
    !envelope ||
    typeof envelope.authorityKeyId !== "string" ||
    typeof envelope.signature !== "string" ||
    !envelope.payload
  ) {
    return { valid: false, reason: "MALFORMED_ENVELOPE" };
  }

  const trustedKeys =
    trustedKeysOverride ?? getTrustedDecreeAuthorityPublicKeys();
  const authorityPubPem = trustedKeys[envelope.authorityKeyId.trim()];

  if (!authorityPubPem) {
    return { valid: false, reason: "UNTRUSTED_AUTHORITY_KEY_ID" };
  }

  try {
    const canonical = canonicalizeJson(envelope.payload);
    const sigBytes = Buffer.from(envelope.signature.trim(), "base64");
    if (sigBytes.length === 0) {
      return { valid: false, reason: "EMPTY_SIGNATURE" };
    }

    const ok = crypto.verify(
      "sha256",
      Buffer.from(canonical, "utf8"),
      { key: authorityPubPem },
      sigBytes
    );

    return ok ? { valid: true } : { valid: false, reason: "SIGNATURE_MISMATCH" };
  } catch {
    return { valid: false, reason: "SIGNATURE_VERIFICATION_ERROR" };
  }
}
