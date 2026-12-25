import { describe, expect, it } from "vitest";
import {
  EGN_WEIGHTS,
  calculateAgeOnDate,
  computeEgnChecksum,
  hashEgn,
  parseAndValidateEgn,
  validateEgnForElection,
} from "@evoting/shared-crypto/egn";

function makeValidEgn(
  year: number,
  month: number,
  day: number,
  regionSeq = "625"
): string {
  const yy = String(year % 100).padStart(2, "0");
  let encodedMonth = month;
  if (year >= 2000 && year <= 2099) {
    encodedMonth = month + 40;
  } else if (year >= 1800 && year <= 1899) {
    encodedMonth = month + 20;
  } else if (year < 1900 || year > 1999) {
    throw new Error("Unsupported year for EGN");
  }

  const mm = String(encodedMonth).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  const firstNine = `${yy}${mm}${dd}${regionSeq}`;
  const checksum = computeEgnChecksum(firstNine);
  return `${firstNine}${checksum}`;
}

describe("Bulgarian EGN validation utility (lib/egn.ts)", () => {
  it("uses the exact official checksum weights [2, 4, 8, 5, 10, 9, 7, 3, 6]", () => {
    expect(EGN_WEIGHTS).toEqual([2, 4, 8, 5, 10, 9, 7, 3, 6]);
  });

  it("validates 1900s, 2000s (+40 month), and 1800s (+20 month) EGNs accurately", () => {
    const egn1900s = makeValidEgn(1985, 7, 3, "662");
    const res1900s = parseAndValidateEgn(egn1900s);
    expect(res1900s.valid).toBe(true);
    if (res1900s.valid) {
      expect(res1900s.birthYear).toBe(1985);
      expect(res1900s.birthMonth).toBe(7);
      expect(res1900s.birthDay).toBe(3);
      expect(res1900s.birthDate.toISOString()).toBe("1985-07-03T00:00:00.000Z");
    }

    const egn2000s = makeValidEgn(2004, 2, 29, "640");
    expect(egn2000s.slice(2, 4)).toBe("42"); // 02 + 40
    const res2000s = parseAndValidateEgn(egn2000s);
    expect(res2000s.valid).toBe(true);
    if (res2000s.valid) {
      expect(res2000s.birthYear).toBe(2004);
      expect(res2000s.birthMonth).toBe(2);
      expect(res2000s.birthDay).toBe(29);
    }

    const egn1800s = makeValidEgn(1899, 12, 31, "120");
    expect(egn1800s.slice(2, 4)).toBe("32"); // 12 + 20
    const res1800s = parseAndValidateEgn(egn1800s);
    expect(res1800s.valid).toBe(true);
    if (res1800s.valid) {
      expect(res1800s.birthYear).toBe(1899);
      expect(res1800s.birthMonth).toBe(12);
      expect(res1800s.birthDay).toBe(31);
    }
  });

  it("handles remainder === 10 mapping to checksum digit 0", () => {
    // 780319625 -> weighted sum = 230 -> 230 % 11 = 10 -> checksum = 0
    expect(computeEgnChecksum("780319625")).toBe(0);
    expect(parseAndValidateEgn("7803196250").valid).toBe(true);
    expect(parseAndValidateEgn("7803196251")).toMatchObject({
      valid: false,
      errorCode: "INVALID_CHECKSUM",
    });
  });

  it("rejects malformed strings, invalid months, non-existent dates, and bad checksums", () => {
    for (const bad of ["", "123456789", "12345678901", "780319625a", " 7803196250"]) {
      expect(parseAndValidateEgn(bad)).toMatchObject({
        valid: false,
        errorCode: "INVALID_FORMAT",
      });
    }

    // Invalid months (00, 13, 20, 33, 40, 53)
    for (const badMonth of ["00", "13", "20", "33", "40", "53"]) {
      const prefix = `90${badMonth}15100`;
      const egn = `${prefix}${computeEgnChecksum(prefix)}`;
      expect(parseAndValidateEgn(egn)).toMatchObject({
        valid: false,
        errorCode: "INVALID_DATE",
      });
    }

    // Leap-year edge cases: 1900-02-29 invalid, 2000-02-29 valid, 2023-02-29 invalid, April 31 invalid
    const invalid1900Leap = `000229100${computeEgnChecksum("000229100")}`;
    expect(parseAndValidateEgn(invalid1900Leap)).toMatchObject({
      valid: false,
      errorCode: "INVALID_DATE",
    });

    const valid2000Leap = `004229100${computeEgnChecksum("004229100")}`;
    expect(parseAndValidateEgn(valid2000Leap).valid).toBe(true);

    const invalid2023Leap = `234229100${computeEgnChecksum("234229100")}`;
    expect(parseAndValidateEgn(invalid2023Leap)).toMatchObject({
      valid: false,
      errorCode: "INVALID_DATE",
    });

    const invalidApril31 = `950431100${computeEgnChecksum("950431100")}`;
    expect(parseAndValidateEgn(invalidApril31)).toMatchObject({
      valid: false,
      errorCode: "INVALID_DATE",
    });
  });

  it("enforces exact 18+ age eligibility on election_date (inclusive of turning 18 on election day)", () => {
    const electionDate = "2026-12-14";

    // Turns 18 ON election_date (2008-12-14) -> ACCEPTED
    const turning18OnDay = makeValidEgn(2008, 12, 14, "623");
    const onDayResult = validateEgnForElection(turning18OnDay, electionDate);
    expect(onDayResult.valid).toBe(true);
    if (onDayResult.valid) {
      expect(onDayResult.ageOnElectionDate).toBe(18);
    }

    // Turns 18 ONE DAY AFTER election_date (2008-12-15) -> REJECTED (age 17)
    const turning18NextDay = makeValidEgn(2008, 12, 15, "623");
    const nextDayResult = validateEgnForElection(turning18NextDay, electionDate);
    expect(nextDayResult).toMatchObject({
      valid: false,
      errorCode: "UNDERAGE",
      ageOnElectionDate: 17,
    });

    // Feb 29 leap-day birth (2008-02-29): 17 on 2026-02-28, 18 on 2026-03-01
    expect(calculateAgeOnDate("2008-02-29", "2026-02-28")).toBe(17);
    expect(calculateAgeOnDate("2008-02-29", "2026-03-01")).toBe(18);
  });

  it("generates deterministic salted SHA-256 hashes and never leaks raw EGNs in errors", () => {
    const validEgn = "7803196250";
    const saltA = "a".repeat(32);
    const saltB = "b".repeat(32);

    const hash1 = hashEgn(validEgn, saltA);
    const hash2 = hashEgn(validEgn, saltA);
    const hashDifferentSalt = hashEgn(validEgn, saltB);

    expect(hash1).toMatch(/^[0-9a-f]{64}$/);
    expect(hash1).toBe(hash2);
    expect(hash1).not.toBe(hashDifferentSalt);
    expect(hash1).not.toContain(validEgn);

    // Reject missing or short salt
    expect(() => hashEgn(validEgn, "too-short")).toThrow(/EGN_HASH_SALT/);

    // Invalid EGN error must not leak raw input
    const badEgn = "9999999999";
    let caughtMessage = "";
    try {
      hashEgn(badEgn, saltA);
    } catch (error) {
      caughtMessage = error instanceof Error ? error.message : String(error);
    }
    expect(caughtMessage).not.toContain(badEgn);
  });
});
