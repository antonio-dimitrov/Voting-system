import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertNoRawEgnInMetadata } from "../lib/audit";
import {
  OTP_TTL_MS,
  WEBAUTHN_CHALLENGE_TTL_MS,
  clearAuthStores,
  consumeWebAuthnChallenge,
  createDummyEnrollmentOtp,
  createEnrollmentOtp,
  getWebAuthnConfig,
  storeWebAuthnChallenge,
  verifyEnrollmentOtp,
} from "../lib/webauthn";

const CITIZEN_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const ELECTION_ID = "11111111-1111-4111-8111-111111111111";

describe("WebAuthn Config, OTP Verification, Challenge Store & Audit EGN Guard", () => {
  const originalEnv = {
    WEBAUTHN_RP_NAME: process.env.WEBAUTHN_RP_NAME,
    WEBAUTHN_RP_ID: process.env.WEBAUTHN_RP_ID,
    WEBAUTHN_ORIGIN: process.env.WEBAUTHN_ORIGIN,
  };

  beforeEach(() => {
    clearAuthStores();
  });

  afterEach(() => {
    process.env.WEBAUTHN_RP_NAME = originalEnv.WEBAUTHN_RP_NAME;
    process.env.WEBAUTHN_RP_ID = originalEnv.WEBAUTHN_RP_ID;
    process.env.WEBAUTHN_ORIGIN = originalEnv.WEBAUTHN_ORIGIN;
  });

  it("defaults WebAuthn RP config to localhost and respects env overrides", () => {
    delete process.env.WEBAUTHN_RP_NAME;
    delete process.env.WEBAUTHN_RP_ID;
    delete process.env.WEBAUTHN_ORIGIN;

    expect(getWebAuthnConfig()).toEqual({
      rpName: "Republic of Bulgaria E-Voting",
      rpID: "localhost",
      origin: "http://localhost:3000",
    });

    process.env.WEBAUTHN_RP_ID = "vote.bg.gov";
    process.env.WEBAUTHN_ORIGIN = "https://vote.bg.gov";
    expect(getWebAuthnConfig()).toMatchObject({
      rpID: "vote.bg.gov",
      origin: "https://vote.bg.gov",
    });
  });

  it("verifies valid 6-digit OTP once, rejects wrong codes, expiry, and dummy anti-enumeration tokens", () => {
    const now = 1_700_000_000_000;
    const { enrollmentToken, otp } = createEnrollmentOtp(
      CITIZEN_ID,
      ELECTION_ID,
      now
    );

    expect(otp).toMatch(/^\d{6}$/);

    // Wrong code fails
    const wrongOtp = otp === "123456" ? "654321" : "123456";
    expect(verifyEnrollmentOtp(enrollmentToken, wrongOtp, now + 1000)).toMatchObject({
      valid: false,
      reason: "MISMATCH",
    });

    // Correct code succeeds
    expect(verifyEnrollmentOtp(enrollmentToken, otp, now + 2000)).toEqual({
      valid: true,
      citizenId: CITIZEN_ID,
      electionId: ELECTION_ID,
    });

    // Single-use: second verification fails
    expect(verifyEnrollmentOtp(enrollmentToken, otp, now + 3000)).toMatchObject({
      valid: false,
      reason: "TOKEN_NOT_FOUND",
    });

    // Expired OTP fails
    const expiring = createEnrollmentOtp(CITIZEN_ID, ELECTION_ID, now);
    expect(
      verifyEnrollmentOtp(expiring.enrollmentToken, expiring.otp, now + OTP_TTL_MS + 1)
    ).toMatchObject({
      valid: false,
      reason: "TOKEN_NOT_FOUND",
    });

    // Dummy anti-enumeration token always rejects
    const dummy = createDummyEnrollmentOtp(now);
    expect(verifyEnrollmentOtp(dummy.enrollmentToken, "123456", now + 500)).toMatchObject({
      valid: false,
      reason: "MISMATCH",
    });
  });

  it("enforces single-use, type-scoped, expiring WebAuthn challenges", () => {
    const now = 1_700_000_000_000;
    const regToken = storeWebAuthnChallenge(
      "registration",
      CITIZEN_ID,
      "challenge-abc",
      now
    );

    // Wrong type consumes and rejects
    expect(
      consumeWebAuthnChallenge(regToken, "authentication", now + 500)
    ).toBeNull();
    expect(consumeWebAuthnChallenge(regToken, "registration", now + 600)).toBeNull();

    // Valid single-use consumption
    const authToken = storeWebAuthnChallenge(
      "authentication",
      CITIZEN_ID,
      "challenge-xyz",
      now
    );
    expect(consumeWebAuthnChallenge(authToken, "authentication", now + 1000)).toEqual({
      citizenId: CITIZEN_ID,
      challenge: "challenge-xyz",
    });
    expect(consumeWebAuthnChallenge(authToken, "authentication", now + 1500)).toBeNull();

    // Expired challenge returns null
    const expiredToken = storeWebAuthnChallenge(
      "authentication",
      CITIZEN_ID,
      "challenge-old",
      now
    );
    expect(
      consumeWebAuthnChallenge(
        expiredToken,
        "authentication",
        now + WEBAUTHN_CHALLENGE_TTL_MS + 1
      )
    ).toBeNull();
  });

  it("Invariant #2: blocks raw plain-text EGNs in audit_logs metadata", () => {
    expect(() =>
      assertNoRawEgnInMetadata({
        citizenId: CITIZEN_ID,
        ipHash: "a1b2c3d4e5f6a1b2c3d4e5f6",
        route: "/api/auth/login/options",
      })
    ).not.toThrow();

    expect(() =>
      assertNoRawEgnInMetadata({
        egn: "7803196250",
      })
    ).toThrow(/Security Invariant #2/);

    expect(() =>
      assertNoRawEgnInMetadata({
        nested: { input: "7803196250" },
      })
    ).toThrow(/Security Invariant #2/);
  });
});
