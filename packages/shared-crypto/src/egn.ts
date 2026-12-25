import crypto from "node:crypto";

/**
 * Official Bulgarian EGN checksum weights applied to the first 9 digits.
 */
export const EGN_WEIGHTS = [2, 4, 8, 5, 10, 9, 7, 3, 6] as const;

export const MINIMUM_VOTING_AGE = 18;
const MIN_SALT_LENGTH = 16;

export interface CalendarDate {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
}

export type EgnErrorCode =
  | "INVALID_FORMAT"
  | "INVALID_DATE"
  | "INVALID_CHECKSUM"
  | "INVALID_ELECTION_DATE"
  | "UNDERAGE";

export type EgnParseResult =
  | {
      valid: true;
      birthDate: Date;
      birthYear: number;
      birthMonth: number;
      birthDay: number;
    }
  | {
      valid: false;
      errorCode: "INVALID_FORMAT" | "INVALID_DATE" | "INVALID_CHECKSUM";
      error: string;
    };

export type EgnEligibilityResult =
  | {
      valid: true;
      birthDate: Date;
      birthYear: number;
      birthMonth: number;
      birthDay: number;
      ageOnElectionDate: number;
    }
  | {
      valid: false;
      errorCode: EgnErrorCode;
      error: string;
      birthDate?: Date;
      ageOnElectionDate?: number;
    };

/**
 * Computes the official 10th-digit checksum for the first 9 digits of a Bulgarian EGN.
 */
export function computeEgnChecksum(firstNineDigits: string): number {
  if (!/^\d{9}$/.test(firstNineDigits)) {
    throw new Error("EGN prefix must consist of exactly 9 ASCII digits.");
  }

  let weightedSum = 0;
  for (let i = 0; i < 9; i += 1) {
    weightedSum += Number(firstNineDigits[i]) * EGN_WEIGHTS[i];
  }

  const remainder = weightedSum % 11;
  return remainder === 10 ? 0 : remainder;
}

/**
 * Validates that a (year, month, day) triple represents a real Gregorian calendar date,
 * including leap-year rules (e.g., 2000-02-29 is valid, 1900-02-29 is invalid).
 */
function createValidatedUtcDate(
  year: number,
  month: number,
  day: number
): Date | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return date;
}

/**
 * Parses and validates a 10-digit Bulgarian EGN strictly in memory:
 * - Exact 10 ASCII digits (YYMMDDXXXC)
 * - Century offset decoding (+40 for 2000-2099, +20 for 1800-1899, +0 for 1900-1999)
 * - Real Gregorian calendar date validation (including leap years)
 * - Official weighted checksum verification
 *
 * Security Invariant #2: Error messages NEVER include the raw EGN value.
 */
export function parseAndValidateEgn(egn: string): EgnParseResult {
  if (typeof egn !== "string" || !/^\d{10}$/.test(egn)) {
    return {
      valid: false,
      errorCode: "INVALID_FORMAT",
      error: "EGN must consist of exactly 10 ASCII digits.",
    };
  }

  const yy = Number(egn.slice(0, 2));
  const rawMonth = Number(egn.slice(2, 4));
  const day = Number(egn.slice(4, 6));

  let year: number;
  let month: number;

  if (rawMonth >= 41 && rawMonth <= 52) {
    year = 2000 + yy;
    month = rawMonth - 40;
  } else if (rawMonth >= 21 && rawMonth <= 32) {
    year = 1800 + yy;
    month = rawMonth - 20;
  } else if (rawMonth >= 1 && rawMonth <= 12) {
    year = 1900 + yy;
    month = rawMonth;
  } else {
    return {
      valid: false,
      errorCode: "INVALID_DATE",
      error: "EGN contains an invalid month or century offset.",
    };
  }

  const birthDate = createValidatedUtcDate(year, month, day);
  if (!birthDate) {
    return {
      valid: false,
      errorCode: "INVALID_DATE",
      error: "EGN does not encode a valid calendar birth date.",
    };
  }

  const expectedChecksum = computeEgnChecksum(egn.slice(0, 9));
  const actualChecksum = Number(egn[9]);

  if (actualChecksum !== expectedChecksum) {
    return {
      valid: false,
      errorCode: "INVALID_CHECKSUM",
      error: "EGN checksum verification failed.",
    };
  }

  return {
    valid: true,
    birthDate,
    birthYear: year,
    birthMonth: month,
    birthDay: day,
  };
}

function toCalendarDate(input: CalendarDate | Date | string): CalendarDate | null {
  if (typeof input === "string") {
    const isoDateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input);
    if (isoDateOnly) {
      const year = Number(isoDateOnly[1]);
      const month = Number(isoDateOnly[2]);
      const day = Number(isoDateOnly[3]);
      const validated = createValidatedUtcDate(year, month, day);
      return validated ? { year, month, day } : null;
    }

    const parsed = new Date(input);
    if (Number.isNaN(parsed.getTime())) {
      return null;
    }
    return {
      year: parsed.getUTCFullYear(),
      month: parsed.getUTCMonth() + 1,
      day: parsed.getUTCDate(),
    };
  }

  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) {
      return null;
    }
    return {
      year: input.getUTCFullYear(),
      month: input.getUTCMonth() + 1,
      day: input.getUTCDate(),
    };
  }

  const validated = createValidatedUtcDate(input.year, input.month, input.day);
  return validated ? { ...input } : null;
}

/**
 * Calculates exact completed years of age on a given election_date using UTC calendar arithmetic.
 * Turning 18 on the election date itself yields 18.
 */
export function calculateAgeOnDate(
  birthDate: CalendarDate | Date | string,
  electionDate: CalendarDate | Date | string
): number {
  const birth = toCalendarDate(birthDate);
  if (!birth) {
    throw new Error("Invalid birth date supplied for age calculation.");
  }

  const election = toCalendarDate(electionDate);
  if (!election) {
    throw new Error("Invalid election date supplied for age calculation.");
  }

  let age = election.year - birth.year;
  if (
    election.month < birth.month ||
    (election.month === birth.month && election.day < birth.day)
  ) {
    age -= 1;
  }

  return age;
}

/**
 * Validates a Bulgarian EGN and enforces the minimum voting age (18+) on the specified election_date.
 */
export function validateEgnForElection(
  egn: string,
  electionDate: CalendarDate | Date | string
): EgnEligibilityResult {
  const parsed = parseAndValidateEgn(egn);
  if (!parsed.valid) {
    return parsed;
  }

  const targetDate = toCalendarDate(electionDate);
  if (!targetDate) {
    return {
      valid: false,
      errorCode: "INVALID_ELECTION_DATE",
      error: "Provided election_date is invalid.",
    };
  }

  const ageOnElectionDate = calculateAgeOnDate(
    {
      year: parsed.birthYear,
      month: parsed.birthMonth,
      day: parsed.birthDay,
    },
    targetDate
  );

  if (ageOnElectionDate < MINIMUM_VOTING_AGE) {
    return {
      valid: false,
      errorCode: "UNDERAGE",
      error: `Citizen must be at least ${MINIMUM_VOTING_AGE} years old on the election date.`,
      birthDate: parsed.birthDate,
      ageOnElectionDate,
    };
  }

  return {
    valid: true,
    birthDate: parsed.birthDate,
    birthYear: parsed.birthYear,
    birthMonth: parsed.birthMonth,
    birthDay: parsed.birthDay,
    ageOnElectionDate,
  };
}

/**
 * Generates a salted SHA-256 hex digest (`egn_hash`) after validating the EGN in memory.
 *
 * Security Invariant #2: Only the returned salted hash may be persisted.
 * Raw EGNs must be discarded immediately and are never included in thrown errors.
 */
export function hashEgn(egn: string, salt?: string): string {
  const parsed = parseAndValidateEgn(egn);
  if (!parsed.valid) {
    throw new Error(`Cannot hash invalid EGN: ${parsed.error}`);
  }

  const effectiveSalt = salt ?? process.env.EGN_HASH_SALT;
  if (!effectiveSalt || effectiveSalt.length < MIN_SALT_LENGTH) {
    throw new Error(
      `EGN_HASH_SALT must be configured with at least ${MIN_SALT_LENGTH} characters.`
    );
  }

  return crypto
    .createHash("sha256")
    .update(`${effectiveSalt}:${egn}`, "utf8")
    .digest("hex");
}
