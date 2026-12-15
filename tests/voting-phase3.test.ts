import crypto from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { assertNoRawEgnInMetadata } from "../lib/audit";
import { encryptBallotChoice } from "../lib/client-crypto";
import {
  decryptElectionPrivateKey,
  generateElectionKeyPair,
} from "../lib/crypto";
import {
  generateVoterKey,
  hashVoterKey,
  isValidEncryptedVote,
  isValidVoterKey,
  truncateToHour,
} from "../lib/voting";

const { mockPrisma, mockGetVoterSession } = vi.hoisted(() => ({
  mockPrisma: {
    election: {
      findUnique: vi.fn(),
    },
    $transaction: vi.fn(),
  },
  mockGetVoterSession: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

vi.mock("@/lib/session", () => ({
  getVoterSession: mockGetVoterSession,
}));

import { GET as getPublicKeyRoute } from "../app/api/elections/[electionId]/public-key/route";
import { POST as claimKeyRoute } from "../app/api/elections/[electionId]/claim-key/route";
import { POST as castVoteRoute } from "../app/api/cast/route";

const ELECTION_ID = "11111111-1111-4111-8111-111111111111";
const CITIZEN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OPTION_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function buildActiveElection() {
  const now = Date.now();
  return {
    id: ELECTION_ID,
    status: "ACTIVE",
    start_time: new Date(now - 60 * 60 * 1000),
    end_time: new Date(now + 60 * 60 * 1000),
  };
}

describe("Phase 3: Blind Voter Keys & Client-Side Web Crypto Encryption", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("truncates ballot_box timestamps strictly to the UTC hour boundary", () => {
    const raw = new Date("2026-12-15T14:37:52.987Z");
    const truncated = truncateToHour(raw);

    expect(truncated.toISOString()).toBe("2026-12-15T14:00:00.000Z");
    expect(truncated.getUTCMinutes()).toBe(0);
    expect(truncated.getUTCSeconds()).toBe(0);
    expect(truncated.getUTCMilliseconds()).toBe(0);
  });

  it("encrypts { optionId, nonce } via Web Crypto RSA-OAEP SHA-256 and decrypts cleanly with election private key", async () => {
    const secret = crypto.randomBytes(32).toString("hex");
    const { publicKeyPem, privateKeyEncrypted } =
      generateElectionKeyPair(secret);
    const privateKeyPem = decryptElectionPrivateKey(
      privateKeyEncrypted,
      secret
    );

    const enc1 = await encryptBallotChoice(publicKeyPem, OPTION_ID);
    const enc2 = await encryptBallotChoice(publicKeyPem, OPTION_ID);

    // 16-byte random hex nonce (32 hex chars) and semantic randomness
    expect(enc1.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(enc2.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(enc1.nonce).not.toBe(enc2.nonce);
    expect(enc1.encryptedVote).not.toBe(enc2.encryptedVote);
    expect(isValidEncryptedVote(enc1.encryptedVote)).toBe(true);

    const decrypted = crypto
      .privateDecrypt(
        {
          key: privateKeyPem,
          padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
          oaepHash: "sha256",
        },
        Buffer.from(enc1.encryptedVote, "base64")
      )
      .toString("utf8");

    expect(JSON.parse(decrypted)).toEqual({
      optionId: OPTION_ID,
      nonce: enc1.nonce,
    });
  });

  it("rejects forbidden secret and ballot-linking keys in audit log metadata", () => {
    expect(() =>
      assertNoRawEgnInMetadata({ voterKey: "a".repeat(64) })
    ).toThrow(/Security Invariant #1/);
    expect(() =>
      assertNoRawEgnInMetadata({ key_hash: "b".repeat(64) })
    ).toThrow(/Security Invariant #1/);
    expect(() =>
      assertNoRawEgnInMetadata({ receipt_hash: "c".repeat(64) })
    ).toThrow(/Security Invariant #1/);
    expect(() =>
      assertNoRawEgnInMetadata({ optionId: OPTION_ID })
    ).toThrow(/Security Invariant #1/);
  });

  it("GET /api/elections/[electionId]/public-key returns SPKI public key without private key", async () => {
    const secret = crypto.randomBytes(32).toString("hex");
    const { publicKeyPem } = generateElectionKeyPair(secret);

    mockPrisma.election.findUnique.mockResolvedValue({
      id: ELECTION_ID,
      status: "ACTIVE",
      public_key_pem: publicKeyPem,
    });

    const response = await getPublicKeyRoute(
      new Request(`http://localhost/api/elections/${ELECTION_ID}/public-key`),
      { params: Promise.resolve({ electionId: ELECTION_ID }) }
    );

    expect(response.status).toBe(200);
    const json = (await response.json()) as Record<string, unknown>;
    expect(json.electionId).toBe(ELECTION_ID);
    expect(json.publicKeyPem).toBe(publicKeyPem);
    expect(json.privateKeyEncrypted).toBeUndefined();
    expect(json.private_key_encrypted).toBeUndefined();
  });

  describe("Phase A: POST /api/elections/[electionId]/claim-key", () => {
    it("returns 401 when no valid voter session JWT is present", async () => {
      mockGetVoterSession.mockResolvedValue(null);

      const response = await claimKeyRoute(
        new Request(`http://localhost/api/elections/${ELECTION_ID}/claim-key`, {
          method: "POST",
        }),
        { params: Promise.resolve({ electionId: ELECTION_ID }) }
      );

      expect(response.status).toBe(401);
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it("atomically locks voter_eligibility, marks has_voted, stores ONLY key_hash, logs TOKEN_ISSUED, and returns raw voterKey once", async () => {
      mockGetVoterSession.mockResolvedValue({ citizen_id: CITIZEN_ID });

      const eligibilityUpdate = vi.fn().mockResolvedValue({});
      const votingTokenCreate = vi.fn().mockResolvedValue({});
      const auditFindFirst = vi.fn().mockResolvedValue(null);
      const auditCreate = vi.fn().mockResolvedValue({ id: 1n });
      const executeRaw = vi.fn().mockResolvedValue(1);
      const queryRaw = vi.fn().mockResolvedValue([
        {
          id: "elig-1",
          is_eligible: true,
          has_voted: false,
          voted_at: null,
        },
      ]);

      mockPrisma.$transaction.mockImplementation(
        async (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            election: {
              findUnique: vi.fn().mockResolvedValue(buildActiveElection()),
            },
            $queryRaw: queryRaw,
            $executeRaw: executeRaw,
            voterEligibility: { update: eligibilityUpdate },
            votingToken: { create: votingTokenCreate },
            auditLog: { findFirst: auditFindFirst, create: auditCreate },
          })
      );

      const response = await claimKeyRoute(
        new Request(`http://localhost/api/elections/${ELECTION_ID}/claim-key`, {
          method: "POST",
        }),
        { params: Promise.resolve({ electionId: ELECTION_ID }) }
      );

      expect(response.status).toBe(200);
      const data = (await response.json()) as {
        alreadyClaimed: boolean;
        voterKey: string;
      };

      expect(data.alreadyClaimed).toBe(false);
      expect(isValidVoterKey(data.voterKey)).toBe(true);

      // Verify FOR UPDATE row lock query executed
      expect(queryRaw).toHaveBeenCalledTimes(1);
      const sqlFragments = queryRaw.mock.calls[0][0] as readonly string[];
      expect(sqlFragments.join(" ")).toContain("FOR UPDATE");

      // Verify voter_eligibility marked has_voted = true with voted_at
      expect(eligibilityUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "elig-1" },
          data: expect.objectContaining({
            has_voted: true,
            voted_at: expect.any(Date),
          }),
        })
      );

      // Verify ONLY SHA-256 key_hash is persisted in voting_tokens (never raw voterKey)
      const expectedKeyHash = hashVoterKey(data.voterKey);
      expect(votingTokenCreate).toHaveBeenCalledWith({
        data: {
          election_id: ELECTION_ID,
          key_hash: expectedKeyHash,
          is_used: false,
        },
      });
      expect(expectedKeyHash).not.toBe(data.voterKey);

      // Verify TOKEN_ISSUED audit entry contains no raw key, key_hash, or EGN
      expect(auditCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            election_id: ELECTION_ID,
            event_type: "TOKEN_ISSUED",
          }),
        })
      );
      const loggedMeta = JSON.stringify(
        auditCreate.mock.calls[0][0].data.metadata_json
      );
      expect(loggedMeta).not.toContain(data.voterKey);
      expect(loggedMeta).not.toContain(expectedKeyHash);
      expect(loggedMeta).not.toContain(CITIZEN_ID);
    });

    it("returns { alreadyClaimed: true } without issuing a new key when has_voted is already true", async () => {
      mockGetVoterSession.mockResolvedValue({ citizen_id: CITIZEN_ID });

      const votingTokenCreate = vi.fn();
      mockPrisma.$transaction.mockImplementation(
        async (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            election: {
              findUnique: vi.fn().mockResolvedValue(buildActiveElection()),
            },
            $queryRaw: vi.fn().mockResolvedValue([
              {
                id: "elig-1",
                is_eligible: true,
                has_voted: true,
                voted_at: new Date(),
              },
            ]),
            votingToken: { create: votingTokenCreate },
          })
      );

      const response = await claimKeyRoute(
        new Request(`http://localhost/api/elections/${ELECTION_ID}/claim-key`, {
          method: "POST",
        }),
        { params: Promise.resolve({ electionId: ELECTION_ID }) }
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ alreadyClaimed: true });
      expect(votingTokenCreate).not.toHaveBeenCalled();
    });

    it("returns 403 when election is not ACTIVE or outside its voting window", async () => {
      mockGetVoterSession.mockResolvedValue({ citizen_id: CITIZEN_ID });

      mockPrisma.$transaction.mockImplementation(
        async (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            election: {
              findUnique: vi.fn().mockResolvedValue({
                ...buildActiveElection(),
                status: "SETUP",
              }),
            },
          })
      );

      const response = await claimKeyRoute(
        new Request(`http://localhost/api/elections/${ELECTION_ID}/claim-key`, {
          method: "POST",
        }),
        { params: Promise.resolve({ electionId: ELECTION_ID }) }
      );

      expect(response.status).toBe(403);
    });
  });

  describe("Phase B: POST /api/cast (Unauthenticated)", () => {
    it("consumes unused blind token atomically, inserts hour-rounded ballot_box row, and appends VOTE_CAST without session auth", async () => {
      const voterKey = generateVoterKey();
      const expectedKeyHash = hashVoterKey(voterKey);
      const secret = crypto.randomBytes(32).toString("hex");
      const { publicKeyPem } = generateElectionKeyPair(secret);
      const { encryptedVote } = await encryptBallotChoice(
        publicKeyPem,
        OPTION_ID
      );

      const ballotCreate = vi.fn().mockResolvedValue({});
      const auditCreate = vi.fn().mockResolvedValue({ id: 2n });
      const queryRaw = vi.fn().mockResolvedValue([{ id: "tok-1" }]);

      mockPrisma.$transaction.mockImplementation(
        async (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            election: {
              findUnique: vi.fn().mockResolvedValue(buildActiveElection()),
            },
            $queryRaw: queryRaw,
            $executeRaw: vi.fn().mockResolvedValue(1),
            ballotBox: { create: ballotCreate },
            auditLog: {
              findFirst: vi.fn().mockResolvedValue(null),
              create: auditCreate,
            },
          })
      );

      const response = await castVoteRoute(
        new Request("http://localhost/api/cast", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            electionId: ELECTION_ID,
            voterKey,
            encryptedVote,
          }),
        })
      );

      // Phase B must NEVER call getVoterSession()
      expect(mockGetVoterSession).not.toHaveBeenCalled();

      expect(response.status).toBe(200);
      const json = (await response.json()) as {
        success: boolean;
        receiptHash: string;
        castAtHour: string;
      };

      expect(json.success).toBe(true);
      expect(json.receiptHash).toMatch(/^[0-9a-f]{64}$/);

      // Verify atomic conditional UPDATE used key_hash & election_id & is_used = false
      const sqlFragments = queryRaw.mock.calls[0][0] as readonly string[];
      const sqlText = sqlFragments.join(" ");
      expect(sqlText).toContain("UPDATE voting_tokens");
      expect(sqlText).toContain("is_used = true");
      expect(sqlText).toContain("is_used = false");
      expect(queryRaw.mock.calls[0][1]).toBe(expectedKeyHash);
      expect(queryRaw.mock.calls[0][2]).toBe(ELECTION_ID);

      // Verify ballot_box insert used hour-rounded cast_at
      expect(ballotCreate).toHaveBeenCalledTimes(1);
      const insertedBallot = ballotCreate.mock.calls[0][0].data as {
        election_id: string;
        encrypted_vote: string;
        receipt_hash: string;
        cast_at: Date;
      };
      expect(insertedBallot.election_id).toBe(ELECTION_ID);
      expect(insertedBallot.encrypted_vote).toBe(encryptedVote);
      expect(insertedBallot.receipt_hash).toBe(json.receiptHash);
      expect(insertedBallot.cast_at.getUTCMinutes()).toBe(0);
      expect(insertedBallot.cast_at.getUTCSeconds()).toBe(0);
      expect(insertedBallot.cast_at.getUTCMilliseconds()).toBe(0);

      // Verify VOTE_CAST audit log contains no key, key_hash, or receipt_hash
      expect(auditCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            election_id: ELECTION_ID,
            event_type: "VOTE_CAST",
          }),
        })
      );
      const auditMeta = JSON.stringify(
        auditCreate.mock.calls[0][0].data.metadata_json
      );
      expect(auditMeta).not.toContain(voterKey);
      expect(auditMeta).not.toContain(expectedKeyHash);
      expect(auditMeta).not.toContain(json.receiptHash);
    });

    it("rejects double-cast / already-used or invalid blind voting keys with 403", async () => {
      const voterKey = generateVoterKey();
      const secret = crypto.randomBytes(32).toString("hex");
      const { publicKeyPem } = generateElectionKeyPair(secret);
      const { encryptedVote } = await encryptBallotChoice(
        publicKeyPem,
        OPTION_ID
      );

      const ballotCreate = vi.fn();
      mockPrisma.$transaction.mockImplementation(
        async (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            election: {
              findUnique: vi.fn().mockResolvedValue(buildActiveElection()),
            },
            // Conditional UPDATE finds 0 unused rows
            $queryRaw: vi.fn().mockResolvedValue([]),
            ballotBox: { create: ballotCreate },
          })
      );

      const response = await castVoteRoute(
        new Request("http://localhost/api/cast", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            electionId: ELECTION_ID,
            voterKey,
            encryptedVote,
          }),
        })
      );

      expect(response.status).toBe(403);
      expect(ballotCreate).not.toHaveBeenCalled();
    });

    it("rejects malformed voterKey or encryptedVote payloads with 400", async () => {
      const response = await castVoteRoute(
        new Request("http://localhost/api/cast", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            electionId: ELECTION_ID,
            voterKey: "not-a-64-hex-key",
            encryptedVote: "short",
          }),
        })
      );

      expect(response.status).toBe(400);
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });
  });
});
