import { beforeEach, describe, expect, it, vi } from "vitest";
import { assertNoRawEgnInMetadata } from "../apps/ballot-box/lib/audit";
import {
  generateVirtualCardKeyPairs,
  parseEidCardFile,
  signChallengeWithCardKey,
} from "../apps/authority/lib/client-eid";
import {
  CARD_CHALLENGE_TTL_MS,
  OTP_TTL_MS,
  clearEidAuthStores,
  consumeCardChallenge,
  createCardChallenge,
  createDummyEnrollmentOtp,
  createEnrollmentOtp,
  generateCardNumber,
  generatePin1,
  generatePin2,
  generatePuk,
  hashCardSecret,
  validateEcP256PublicKeyPem,
  verifyCardSecret,
  verifyEcdsaP256Signature,
  verifyEnrollmentOtp,
} from "../apps/authority/lib/eid";
import { resetRateLimitStore } from "../apps/authority/lib/security";

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    virtualIdCard: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    auditLog: {
      findFirst: vi.fn(),
      create: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

vi.mock("../apps/authority/lib/prisma", () => ({
  prisma: mockPrisma,
}));

import { POST as loginVerifyRoute } from "../apps/authority/app/api/auth/login/verify/route";
import { POST as unlockRoute } from "../apps/authority/app/api/auth/card/unlock/route";

const CITIZEN_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const ELECTION_ID = "11111111-1111-4111-8111-111111111111";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

describe("Simulated Estonian Smart Card Auth (PIN1, PIN2, PUK, ECDSA P-256)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearEidAuthStores();
    resetRateLimitStore();
    process.env.JWT_SECRET = "a".repeat(64);
  });

  it("generates distinct Web Crypto ECDSA P-256 keypairs and verifies IEEE P1363 signatures on Node.js server", async () => {
    const keyPairs = await generateVirtualCardKeyPairs();

    expect(validateEcP256PublicKeyPem(keyPairs.authPublicKey)).toBe(true);
    expect(validateEcP256PublicKeyPem(keyPairs.signPublicKey)).toBe(true);
    expect(keyPairs.authPublicKey).not.toBe(keyPairs.signPublicKey);

    const challenge = "BG-EID:login:BG-EID-123456:deadbeef";
    const authSig = await signChallengeWithCardKey(
      keyPairs.authPrivateKey,
      challenge
    );

    // Valid signature passes with matching public key
    expect(
      verifyEcdsaP256Signature(keyPairs.authPublicKey, challenge, authSig)
    ).toBe(true);

    // Fails with wrong public key (sign key instead of auth key)
    expect(
      verifyEcdsaP256Signature(keyPairs.signPublicKey, challenge, authSig)
    ).toBe(false);

    // Fails with tampered challenge
    expect(
      verifyEcdsaP256Signature(
        keyPairs.authPublicKey,
        `${challenge}-tampered`,
        authSig
      )
    ).toBe(false);
  });

  it("generates properly formatted BG-EID card numbers, PIN1, PIN2, PUK, and salted SHA-256 hashes", () => {
    const cardNumber = generateCardNumber();
    const pin1 = generatePin1();
    const pin2 = generatePin2();
    const puk = generatePuk();

    expect(cardNumber).toMatch(/^BG-EID-\d{6}$/);
    expect(pin1).toMatch(/^\d{4}$/);
    expect(pin2).toMatch(/^\d{5}$/);
    expect(puk).toMatch(/^\d{8}$/);

    const h1 = hashCardSecret(pin1);
    const h2 = hashCardSecret(pin1);
    // Independent random salts per hash
    expect(h1).not.toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{32}:[0-9a-f]{64}$/);
    expect(verifyCardSecret(pin1, h1)).toBe(true);
    expect(verifyCardSecret(pin1, h2)).toBe(true);
    expect(verifyCardSecret(pin1 === "0000" ? "0001" : "0000", h1)).toBe(false);
  });

  it("rejects .eid card files containing forbidden EGN or PIN/PUK fields", async () => {
    const keyPairs = await generateVirtualCardKeyPairs();
    const validCard = {
      version: 1,
      issuer: "Republic of Bulgaria — National E-Voting Authority",
      cardNumber: "BG-EID-482910",
      holderName: "Elena Vasileva Dimitrova",
      issuedAt: "2026-12-16T10:00:00.000Z",
      ...keyPairs,
    };

    expect(parseEidCardFile(JSON.stringify(validCard)).cardNumber).toBe(
      "BG-EID-482910"
    );

    expect(() =>
      parseEidCardFile(JSON.stringify({ ...validCard, egn: "7803196250" }))
    ).toThrow(/unexpected sensitive field/i);
    expect(() =>
      parseEidCardFile(JSON.stringify({ ...validCard, pin1: "1234" }))
    ).toThrow(/unexpected sensitive field/i);
  });

  it("verifies 6-digit enrollment OTP once, rejects wrong/expired codes and dummy anti-enumeration tokens", () => {
    const now = 1_700_000_000_000;
    const { enrollmentToken, otp } = createEnrollmentOtp(
      CITIZEN_ID,
      ELECTION_ID,
      now
    );

    expect(otp).toMatch(/^\d{6}$/);

    const wrongOtp = otp === "123456" ? "654321" : "123456";
    expect(
      verifyEnrollmentOtp(enrollmentToken, wrongOtp, now + 1000)
    ).toMatchObject({ valid: false, reason: "MISMATCH" });

    expect(verifyEnrollmentOtp(enrollmentToken, otp, now + 2000)).toEqual({
      valid: true,
      citizenId: CITIZEN_ID,
      electionId: ELECTION_ID,
    });

    // Single-use
    expect(
      verifyEnrollmentOtp(enrollmentToken, otp, now + 3000)
    ).toMatchObject({ valid: false, reason: "TOKEN_NOT_FOUND" });

    // Expired
    const expiring = createEnrollmentOtp(CITIZEN_ID, ELECTION_ID, now);
    expect(
      verifyEnrollmentOtp(
        expiring.enrollmentToken,
        expiring.otp,
        now + OTP_TTL_MS + 1
      )
    ).toMatchObject({ valid: false, reason: "TOKEN_NOT_FOUND" });

    // Dummy anti-enumeration token
    const dummy = createDummyEnrollmentOtp(now);
    expect(
      verifyEnrollmentOtp(dummy.enrollmentToken, "123456", now + 500)
    ).toMatchObject({ valid: false, reason: "MISMATCH" });
  });

  it("enforces single-use, purpose-scoped, expiring card challenges", () => {
    const now = 1_700_000_000_000;
    const loginCh = createCardChallenge(
      { purpose: "login", cardNumber: "BG-EID-111222", citizenId: CITIZEN_ID },
      now
    );

    // Wrong purpose consumes & rejects
    expect(
      consumeCardChallenge(loginCh.challengeToken, "sign", now + 500)
    ).toBeNull();
    expect(
      consumeCardChallenge(loginCh.challengeToken, "login", now + 600)
    ).toBeNull();

    // Valid single-use sign challenge
    const signCh = createCardChallenge(
      {
        purpose: "sign",
        cardNumber: "BG-EID-111222",
        citizenId: CITIZEN_ID,
        electionId: ELECTION_ID,
      },
      now
    );
    expect(
      consumeCardChallenge(signCh.challengeToken, "sign", now + 1000)
    ).toMatchObject({
      purpose: "sign",
      cardNumber: "BG-EID-111222",
      citizenId: CITIZEN_ID,
      electionId: ELECTION_ID,
    });
    expect(
      consumeCardChallenge(signCh.challengeToken, "sign", now + 1500)
    ).toBeNull();

    // Expired challenge
    const expCh = createCardChallenge(
      { purpose: "unlock", cardNumber: "BG-EID-111222", citizenId: CITIZEN_ID },
      now
    );
    expect(
      consumeCardChallenge(
        expCh.challengeToken,
        "unlock",
        now + CARD_CHALLENGE_TTL_MS + 1
      )
    ).toBeNull();
  });

  it("locks Virtual ID Card after 3 failed PIN1 attempts, unlocks with PUK + new PIN1/PIN2, and issues 15-min JWT on valid login", async () => {
    const keyPairs = await generateVirtualCardKeyPairs();
    const cardNumber = "BG-EID-654321";
    const initialPin1 = "4829";
    const puk = "87654321";

    const cardState = {
      id: "card-1",
      citizen_id: CITIZEN_ID,
      card_number: cardNumber,
      auth_public_key: keyPairs.authPublicKey,
      sign_public_key: keyPairs.signPublicKey,
      pin1_hash: hashCardSecret(initialPin1),
      pin2_hash: hashCardSecret("54321"),
      puk_hash: hashCardSecret(puk),
      pin1_attempts: 0,
      pin2_attempts: 0,
      is_locked: false,
    };

    mockPrisma.$transaction.mockImplementation(
      async (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          $queryRaw: vi.fn().mockResolvedValue([{ ...cardState }]),
          $executeRaw: vi.fn().mockResolvedValue(1),
          virtualIdCard: {
            update: vi.fn().mockImplementation(async ({ data }) => {
              Object.assign(cardState, data);
              return cardState;
            }),
          },
          auditLog: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({ id: 1n }),
          },
        })
    );

    // 3 consecutive wrong PIN1 attempts
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const ch = createCardChallenge({
        purpose: "login",
        cardNumber,
        citizenId: CITIZEN_ID,
      });
      const sig = await signChallengeWithCardKey(
        keyPairs.authPrivateKey,
        ch.challenge
      );

      const res = await loginVerifyRoute(
        new Request("http://localhost/api/auth/login/verify", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": BROWSER_UA,
          },
          body: JSON.stringify({
            challengeToken: ch.challengeToken,
            cardNumber,
            signature: sig,
            pin1: "0000",
          }),
        })
      );

      if (attempt < 3) {
        expect(res.status).toBe(401);
        const body = (await res.json()) as {
          locked: boolean;
          remainingAttempts: number;
        };
        expect(body.locked).toBe(false);
        expect(body.remainingAttempts).toBe(3 - attempt);
        expect(cardState.is_locked).toBe(false);
      } else {
        expect(res.status).toBe(423);
        const body = (await res.json()) as { locked: boolean };
        expect(body.locked).toBe(true);
        expect(cardState.is_locked).toBe(true);
        expect(cardState.pin1_attempts).toBe(3);
      }
    }

    // Unlock using 8-digit PUK + new PIN1/PIN2
    const unlockCh = createCardChallenge({
      purpose: "unlock",
      cardNumber,
      citizenId: CITIZEN_ID,
    });
    const unlockSig = await signChallengeWithCardKey(
      keyPairs.authPrivateKey,
      unlockCh.challenge
    );

    const unlockRes = await unlockRoute(
      new Request("http://localhost/api/auth/card/unlock", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": BROWSER_UA,
        },
        body: JSON.stringify({
          challengeToken: unlockCh.challengeToken,
          cardNumber,
          signature: unlockSig,
          puk,
          newPin1: "9182",
          newPin2: "73645",
        }),
      })
    );

    expect(unlockRes.status).toBe(200);
    expect(cardState.is_locked).toBe(false);
    expect(cardState.pin1_attempts).toBe(0);
    expect(cardState.pin2_attempts).toBe(0);
    expect(verifyCardSecret("9182", cardState.pin1_hash)).toBe(true);
    expect(verifyCardSecret("73645", cardState.pin2_hash)).toBe(true);

    // Login with the newly set PIN1 succeeds and sets HttpOnly session cookie
    const finalCh = createCardChallenge({
      purpose: "login",
      cardNumber,
      citizenId: CITIZEN_ID,
    });
    const finalSig = await signChallengeWithCardKey(
      keyPairs.authPrivateKey,
      finalCh.challenge
    );

    const loginRes = await loginVerifyRoute(
      new Request("http://localhost/api/auth/login/verify", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": BROWSER_UA,
        },
        body: JSON.stringify({
          challengeToken: finalCh.challengeToken,
          cardNumber,
          signature: finalSig,
          pin1: "9182",
        }),
      })
    );

    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("evoting_session=");
    expect(setCookie.toLowerCase()).toContain("httponly");
  });

  it("Invariants #1 & #2: blocks raw EGN, PIN1, PIN2, PUK, and private keys in audit_logs metadata", () => {
    expect(() =>
      assertNoRawEgnInMetadata({
        citizenId: CITIZEN_ID,
        cardNumber: "BG-EID-123456",
        route: "/api/auth/login/verify",
      })
    ).not.toThrow();

    expect(() =>
      assertNoRawEgnInMetadata({ egn: "7803196250" })
    ).toThrow(/Security Invariant #2/);
    expect(() =>
      assertNoRawEgnInMetadata({ pin1: "1234" })
    ).toThrow(/Security Invariant #1/);
    expect(() =>
      assertNoRawEgnInMetadata({ pin2: "12345" })
    ).toThrow(/Security Invariant #1/);
    expect(() =>
      assertNoRawEgnInMetadata({ puk: "12345678" })
    ).toThrow(/Security Invariant #1/);
    expect(() =>
      assertNoRawEgnInMetadata({ authPrivateKey: "secret" })
    ).toThrow(/Security Invariant #1/);
  });
});
