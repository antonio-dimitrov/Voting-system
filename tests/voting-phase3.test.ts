import crypto from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  base64ToUint8Array,
  uint8ArrayToBase64,
} from "@evoting/shared-crypto/base64";
import {
  computeTokenHash,
  finalizeBlindSignature,
  generateBlindRsaKeyPairPem,
  importBlindRsaPrivateKey,
  importBlindRsaPublicKey,
  prepareAndBlindToken,
} from "@evoting/shared-crypto/blind-rsa";
import { generateElectionKeyPair } from "@evoting/shared-crypto/election-keys";
import {
  computeReceiptHash,
  encryptBallotChoice,
} from "@evoting/shared-crypto/rsa-oaep";
import { assertNoRawEgnInMetadata } from "../apps/ballot-box/lib/audit";
import {
  generateVirtualCardKeyPairs,
  signChallengeWithCardKey,
} from "../apps/authority/lib/client-eid";
import {
  clearEidAuthStores,
  createCardChallenge,
  hashCardSecret,
} from "../apps/authority/lib/eid";
import {
  isValidEncryptedVote,
  truncateToHour,
} from "../apps/ballot-box/lib/voting";

const {
  mockAuthorityPrisma,
  mockBallotPrisma,
  mockGetVoterSession,
  mockFetchPublicElectionById,
  mockGetOrCreateActiveBlindKey,
  mockGetPinnedAuthorityBlindPublicKey,
} = vi.hoisted(() => ({
  mockAuthorityPrisma: {
    $transaction: vi.fn(),
  },
  mockBallotPrisma: {
    $transaction: vi.fn(),
  },
  mockGetVoterSession: vi.fn(),
  mockFetchPublicElectionById: vi.fn(),
  mockGetOrCreateActiveBlindKey: vi.fn(),
  mockGetPinnedAuthorityBlindPublicKey: vi.fn(),
}));

vi.mock("../apps/authority/lib/prisma", () => ({
  prisma: mockAuthorityPrisma,
}));

vi.mock("../apps/ballot-box/lib/prisma", () => ({
  prisma: mockBallotPrisma,
}));

vi.mock("../apps/authority/lib/session", () => ({
  getVoterSession: mockGetVoterSession,
}));

vi.mock("../apps/authority/lib/ballot-box-client", () => ({
  fetchPublicElectionById: mockFetchPublicElectionById,
}));

vi.mock("../apps/authority/lib/blind-authority", () => ({
  getOrCreateActiveBlindKey: mockGetOrCreateActiveBlindKey,
}));

vi.mock("../apps/ballot-box/lib/authority-key", () => ({
  getPinnedAuthorityBlindPublicKey: mockGetPinnedAuthorityBlindPublicKey,
}));

import { POST as blindSignRoute } from "../apps/authority/app/api/elections/[electionId]/blind-sign/route";
import {
  OPTIONS as castOptionsRoute,
  POST as castVoteRoute,
} from "../apps/ballot-box/app/api/cast/route";

const ELECTION_ID = "11111111-1111-4111-8111-111111111111";
const CITIZEN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OPTION_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CARD_NUMBER = "BG-EID-902104";

function buildActiveBallotElection() {
  const now = Date.now();
  return {
    id: ELECTION_ID,
    status: "ACTIVE",
    start_time: new Date(now - 60 * 60 * 1000),
    end_time: new Date(now + 60 * 60 * 1000),
  };
}

function buildActivePublicElectionSummary() {
  const now = Date.now();
  return {
    id: ELECTION_ID,
    title: "Test Presidential Election",
    electionType: "PRESIDENTIAL",
    maxSelections: 1,
    electionDate: "2026-12-14",
    startTime: new Date(now - 60 * 60 * 1000).toISOString(),
    endTime: new Date(now + 60 * 60 * 1000).toISOString(),
    status: "ACTIVE",
    isWithinWindow: true,
    decreeNumber: null,
    publicKeyPem: "",
    ballotOptions: [],
  };
}

describe("Distributed RFC 9474 Blind-Sign (Authority) + Anonymous Cast (Ballot Box)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearEidAuthStores();
  });

  it("truncates used_tokens timestamps strictly to the UTC hour boundary", () => {
    const raw = new Date("2026-12-15T14:37:52.987Z");
    const truncated = truncateToHour(raw);

    expect(truncated.toISOString()).toBe("2026-12-15T14:00:00.000Z");
  });

  it("encrypts { optionId, nonce } via Web Crypto RSA-OAEP SHA-256 and decrypts cleanly", async () => {
    const { publicKeyPem, privateKeyPem } = generateElectionKeyPair();
    const enc = await encryptBallotChoice(publicKeyPem, OPTION_ID);

    expect(isValidEncryptedVote(enc.encryptedVote)).toBe(true);

    const decrypted = crypto
      .privateDecrypt(
        {
          key: privateKeyPem,
          padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
          oaepHash: "sha256",
        },
        Buffer.from(enc.encryptedVote, "base64")
      )
      .toString("utf8");

    expect(JSON.parse(decrypted)).toEqual({
      optionId: OPTION_ID,
      nonce: enc.nonce,
    });
  });

  it("rejects forbidden blind-token and linking keys in audit metadata", () => {
    expect(() =>
      assertNoRawEgnInMetadata({ token_hash: "a".repeat(64) })
    ).toThrow(/Security Invariant #1/);
    expect(() =>
      assertNoRawEgnInMetadata({ preparedMsg: "abc" })
    ).toThrow(/Security Invariant #1/);
    expect(() =>
      assertNoRawEgnInMetadata({ signature: "xyz" })
    ).toThrow(/Security Invariant #1/);
    expect(() =>
      assertNoRawEgnInMetadata({ receiptHash: "c".repeat(64) })
    ).toThrow(/Security Invariant #1/);
    expect(() =>
      assertNoRawEgnInMetadata({ optionId: OPTION_ID })
    ).toThrow(/Security Invariant #1/);
    expect(() =>
      assertNoRawEgnInMetadata({ ip: "127.0.0.1" })
    ).toThrow(/Security Invariant #1/);
    expect(() =>
      assertNoRawEgnInMetadata({ ipAddress: "127.0.0.1" })
    ).toThrow(/Security Invariant #1/);
    expect(() =>
      assertNoRawEgnInMetadata({ xForwardedFor: "203.0.113.1" })
    ).toThrow(/Security Invariant #1/);
    expect(() =>
      assertNoRawEgnInMetadata({ userAgent: "Mozilla/5.0" })
    ).toThrow(/Security Invariant #1/);
  });

  it("CORS OPTIONS /api/cast allows http://localhost:3000 without Allow-Credentials", async () => {
    const res = await castOptionsRoute(
      new Request("http://localhost:3002/api/cast", {
        method: "OPTIONS",
        headers: { Origin: "http://localhost:3000" },
      })
    );

    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(
      "http://localhost:3000"
    );
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
  });

  it("end-to-end RFC 9474 flow: blind -> blind-sign (Authority) -> unblind -> cast (Ballot Box)", async () => {
    const blindKey = await generateBlindRsaKeyPairPem();
    const authorityPriv = await importBlindRsaPrivateKey(blindKey.privateKeyPem);
    const authorityPub = await importBlindRsaPublicKey(blindKey.publicKeyPem);

    mockGetOrCreateActiveBlindKey.mockResolvedValue({
      keyId: "TEST-BLIND-KEY",
      suite: blindKey.suite,
      publicKeyPem: blindKey.publicKeyPem,
      publicKey: authorityPub,
      privateKey: authorityPriv,
    });
    mockGetPinnedAuthorityBlindPublicKey.mockResolvedValue({
      keyId: "TEST-BLIND-KEY",
      suite: blindKey.suite,
      publicKeyPem: blindKey.publicKeyPem,
      publicKey: authorityPub,
      fetchedAt: Date.now(),
    });
    mockFetchPublicElectionById.mockResolvedValue(
      buildActivePublicElectionSummary()
    );
    mockGetVoterSession.mockResolvedValue({ citizen_id: CITIZEN_ID });

    // 1. Browser prepares & blinds a 32-byte random token
    const { preparedMsg, blindedMsg, inv } =
      await prepareAndBlindToken(authorityPub);

    // 2. Browser signs ECDSA card challenge with PIN2 key
    const cardKeys = await generateVirtualCardKeyPairs();
    const pin2 = "58392";
    const ch = createCardChallenge({
      purpose: "sign",
      cardNumber: CARD_NUMBER,
      citizenId: CITIZEN_ID,
      electionId: ELECTION_ID,
    });
    const cardSignature = await signChallengeWithCardKey(
      cardKeys.signPrivateKey,
      ch.challenge
    );

    const eligibilityUpdate = vi.fn().mockResolvedValue({});
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([
        {
          id: "elig-1",
          is_eligible: true,
          has_voted: false,
          voted_at: null,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: "card-1",
          card_number: CARD_NUMBER,
          sign_public_key: cardKeys.signPublicKey,
          pin2_hash: hashCardSecret(pin2),
          pin2_attempts: 0,
          is_locked: false,
        },
      ]);

    mockAuthorityPrisma.$transaction.mockImplementation(
      async (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          $queryRaw: queryRaw,
          voterEligibility: { update: eligibilityUpdate },
          virtualIdCard: { update: vi.fn() },
        })
    );

    // 3. Authority blind-signs blindedMsg WITHOUT receiving preparedMsg
    const blindSignRes = await blindSignRoute(
      new Request(
        `http://localhost:3000/api/elections/${ELECTION_ID}/blind-sign`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            blindedMsg: uint8ArrayToBase64(blindedMsg),
            pin2,
            cardSignature,
            challengeToken: ch.challengeToken,
          }),
        }
      ),
      { params: Promise.resolve({ electionId: ELECTION_ID }) }
    );

    expect(blindSignRes.status).toBe(200);
    const blindSignJson = (await blindSignRes.json()) as {
      alreadyClaimed: boolean;
      blindSig: string;
    };
    expect(blindSignJson.alreadyClaimed).toBe(false);
    expect(queryRaw).toHaveBeenCalledTimes(2);
    expect((queryRaw.mock.calls[0][0] as readonly string[]).join(" ")).toContain(
      "FOR UPDATE"
    );
    expect(eligibilityUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ has_voted: true }),
      })
    );

    // 4. Browser unblinds locally
    const unblindedSig = await finalizeBlindSignature(
      authorityPub,
      preparedMsg,
      base64ToUint8Array(blindSignJson.blindSig),
      inv
    );

    // 5. Browser encrypts ballot & computes receiptHash = SHA-256(encryptedVote)
    const { publicKeyPem } = generateElectionKeyPair();
    const { encryptedVote } = await encryptBallotChoice(
      publicKeyPem,
      OPTION_ID
    );
    const receiptHash = await computeReceiptHash(encryptedVote);
    const expectedTokenHash = await computeTokenHash(preparedMsg);

    const usedTokenCreate = vi.fn().mockResolvedValue({});
    const ballotBoxCreate = vi.fn().mockResolvedValue({});
    const auditCreate = vi.fn().mockResolvedValue({ id: 1n });

    mockBallotPrisma.$transaction.mockImplementation(
      async (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          election: {
            findUnique: vi.fn().mockResolvedValue(buildActiveBallotElection()),
          },
          usedToken: {
            findUnique: vi.fn().mockResolvedValue(null),
            create: usedTokenCreate,
          },
          ballotBox: { create: ballotBoxCreate },
          auditLog: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: auditCreate,
          },
          $executeRaw: vi.fn().mockResolvedValue(1),
        })
    );

    // 6. Browser casts anonymously to Ballot Box (zero cookies)
    const castRes = await castVoteRoute(
      new Request("http://localhost:3002/api/cast", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://localhost:3000",
        },
        body: JSON.stringify({
          electionId: ELECTION_ID,
          preparedMsg: uint8ArrayToBase64(preparedMsg),
          signature: uint8ArrayToBase64(unblindedSig),
          encryptedVote,
          receiptHash,
        }),
      })
    );

    expect(castRes.status).toBe(200);
    expect(castRes.headers.get("access-control-allow-origin")).toBe(
      "http://localhost:3000"
    );
    const castJson = (await castRes.json()) as {
      success: boolean;
      receiptHash: string;
      castAtHour?: string;
    };
    expect(castJson.success).toBe(true);
    expect(castJson.receiptHash).toBe(receiptHash);
    expect(castJson.castAtHour).toBeUndefined();

    expect(usedTokenCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        election_id: ELECTION_ID,
        token_hash: expectedTokenHash,
      }),
    });
    expect(ballotBoxCreate).toHaveBeenCalledWith({
      data: {
        election_id: ELECTION_ID,
        encrypted_vote: encryptedVote,
        receipt_hash: receiptHash,
      },
    });
    expect(ballotBoxCreate.mock.calls[0][0].data.cast_at).toBeUndefined();

    // Audit log MUST NOT contain token_hash, receiptHash, preparedMsg, castAtHour, or IP fields
    const auditMeta = JSON.stringify(
      auditCreate.mock.calls[0][0].data.metadata_json
    );
    expect(auditMeta).not.toContain(expectedTokenHash);
    expect(auditMeta).not.toContain(receiptHash);
    expect(auditMeta).not.toContain("castAtHour");
    expect(auditMeta).not.toContain("ipAddress");
  });

  it("rejects mismatched receiptHash with 400 and double-spent token_hash with 403", async () => {
    const blindKey = await generateBlindRsaKeyPairPem();
    const authorityPriv = await importBlindRsaPrivateKey(blindKey.privateKeyPem);
    const authorityPub = await importBlindRsaPublicKey(blindKey.publicKeyPem);
    mockGetPinnedAuthorityBlindPublicKey.mockResolvedValue({
      keyId: "TEST-KEY",
      suite: blindKey.suite,
      publicKeyPem: blindKey.publicKeyPem,
      publicKey: authorityPub,
      fetchedAt: Date.now(),
    });

    const { preparedMsg, blindedMsg, inv } =
      await prepareAndBlindToken(authorityPub);
    const blindSig = await import("../packages/shared-crypto/src/blind-rsa").then(
      (m) => m.blindSignMessage(authorityPriv, blindedMsg)
    );
    const signature = await finalizeBlindSignature(
      authorityPub,
      preparedMsg,
      blindSig,
      inv
    );

    const { publicKeyPem } = generateElectionKeyPair();
    const { encryptedVote } = await encryptBallotChoice(
      publicKeyPem,
      OPTION_ID
    );
    const validReceiptHash = await computeReceiptHash(encryptedVote);

    // Tampered receiptHash -> 400
    const badReceiptRes = await castVoteRoute(
      new Request("http://localhost:3002/api/cast", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          electionId: ELECTION_ID,
          preparedMsg: uint8ArrayToBase64(preparedMsg),
          signature: uint8ArrayToBase64(signature),
          encryptedVote,
          receiptHash: "0".repeat(64),
        }),
      })
    );
    expect(badReceiptRes.status).toBe(400);

    // Already-used token_hash -> 403
    const ballotBoxCreate = vi.fn();
    mockBallotPrisma.$transaction.mockImplementation(
      async (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          election: {
            findUnique: vi.fn().mockResolvedValue(buildActiveBallotElection()),
          },
          usedToken: {
            findUnique: vi.fn().mockResolvedValue({ id: "used-1" }),
          },
          ballotBox: { create: ballotBoxCreate },
        })
    );

    const replayRes = await castVoteRoute(
      new Request("http://localhost:3002/api/cast", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          electionId: ELECTION_ID,
          preparedMsg: uint8ArrayToBase64(preparedMsg),
          signature: uint8ArrayToBase64(signature),
          encryptedVote,
          receiptHash: validReceiptHash,
        }),
      })
    );
    expect(replayRes.status).toBe(403);
    expect(ballotBoxCreate).not.toHaveBeenCalled();
  });

  it("locks card after 3 wrong PIN2s on blind-sign WITHOUT marking has_voted = true", async () => {
    const blindKey = await generateBlindRsaKeyPairPem();
    const authorityPriv = await importBlindRsaPrivateKey(blindKey.privateKeyPem);
    const authorityPub = await importBlindRsaPublicKey(blindKey.publicKeyPem);
    mockGetOrCreateActiveBlindKey.mockResolvedValue({
      keyId: "TEST-BLIND-KEY",
      suite: blindKey.suite,
      publicKeyPem: blindKey.publicKeyPem,
      publicKey: authorityPub,
      privateKey: authorityPriv,
    });
    mockFetchPublicElectionById.mockResolvedValue(
      buildActivePublicElectionSummary()
    );
    mockGetVoterSession.mockResolvedValue({ citizen_id: CITIZEN_ID });

    const { blindedMsg } = await prepareAndBlindToken(authorityPub);
    const cardKeys = await generateVirtualCardKeyPairs();
    const ch = createCardChallenge({
      purpose: "sign",
      cardNumber: CARD_NUMBER,
      citizenId: CITIZEN_ID,
      electionId: ELECTION_ID,
    });
    const cardSignature = await signChallengeWithCardKey(
      cardKeys.signPrivateKey,
      ch.challenge
    );

    const cardState = {
      id: "card-1",
      card_number: CARD_NUMBER,
      sign_public_key: cardKeys.signPublicKey,
      pin2_hash: hashCardSecret("58392"),
      pin2_attempts: 2,
      is_locked: false,
    };
    const eligibilityUpdate = vi.fn();

    mockAuthorityPrisma.$transaction.mockImplementation(
      async (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          $queryRaw: vi
            .fn()
            .mockResolvedValueOnce([
              {
                id: "elig-1",
                is_eligible: true,
                has_voted: false,
                voted_at: null,
              },
            ])
            .mockResolvedValueOnce([{ ...cardState }]),
          voterEligibility: { update: eligibilityUpdate },
          virtualIdCard: {
            update: vi.fn().mockImplementation(async ({ data }) => {
              Object.assign(cardState, data);
              return cardState;
            }),
          },
        })
    );

    const res = await blindSignRoute(
      new Request(
        `http://localhost:3000/api/elections/${ELECTION_ID}/blind-sign`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            blindedMsg: uint8ArrayToBase64(blindedMsg),
            pin2: "00000",
            cardSignature,
            challengeToken: ch.challengeToken,
          }),
        }
      ),
      { params: Promise.resolve({ electionId: ELECTION_ID }) }
    );

    expect(res.status).toBe(423);
    expect(cardState.is_locked).toBe(true);
    expect(cardState.pin2_attempts).toBe(3);
    expect(eligibilityUpdate).not.toHaveBeenCalled();
  });
});
