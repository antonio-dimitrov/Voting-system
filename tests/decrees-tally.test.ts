import { ElectionStatus, ElectionType } from "@prisma-ballot/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUDIT_GENESIS_HASH,
  computeAuditRowHash,
} from "../apps/ballot-box/lib/audit";
import { encryptBallotChoice } from "@evoting/shared-crypto/rsa-oaep";
import {
  encryptAndSplitElectionPrivateKey,
  generateElectionKeyPair,
  reconstructAndDecryptElectionPrivateKey,
  type TrusteeSharePayload,
} from "@evoting/shared-crypto/election-keys";
import {
  signTestDecreePayload,
  validateDecreePayload,
  verifyDecreeSignature,
  type ElectionDecreePayload,
} from "../apps/ballot-box/lib/decrees";
import { computeEffectiveElectionStatus } from "../apps/ballot-box/lib/lifecycle";

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    election: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    ballotBox: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
    },
    auditLog: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

vi.mock("../apps/ballot-box/lib/prisma", () => ({
  prisma: mockPrisma,
}));

import { POST as ingestDecreeRoute } from "../apps/ballot-box/app/api/decrees/ingest/route";
import { POST as tallyElectionRoute } from "../apps/ballot-box/app/api/elections/[id]/tally/route";
import { GET as verifyReceiptRoute } from "../apps/ballot-box/app/api/results/verify-receipt/route";

const ELECTION_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_ELECTION_ID = "55555555-5555-4555-8555-555555555555";
const OPT_1_ID = "44444444-4444-4444-8444-444444444441";
const OPT_2_ID = "44444444-4444-4444-8444-444444444442";

function buildValidAuditRow() {
  const createdAt = new Date("2026-12-16T10:00:00.000Z");
  const metadataJson = { decreeNumber: "UKAZ-2026-777777" };
  const rowHash = computeAuditRowHash({
    prevRowHash: AUDIT_GENESIS_HASH,
    electionId: ELECTION_ID,
    eventType: "DECREE_INGESTED",
    metadataJson,
    createdAt,
  });
  return {
    id: 1n,
    election_id: ELECTION_ID,
    event_type: "DECREE_INGESTED",
    metadata_json: metadataJson,
    prev_row_hash: AUDIT_GENESIS_HASH,
    row_hash: rowHash,
    created_at: createdAt,
  };
}

function buildSampleDecreePayload(): ElectionDecreePayload {
  const now = Date.now();
  return {
    decreeNumber: "UKAZ-2026-999111",
    issuingAuthority: "PRESIDENT_OF_BULGARIA",
    issuedAt: new Date(now).toISOString(),
    title: "2026 National Referendum on Open Governance",
    electionType: ElectionType.REFERENDUM,
    maxSelections: 1,
    electionDate: "2026-12-16",
    startTime: new Date(now + 2 * 60 * 1000).toISOString(),
    endTime: new Date(now + 5 * 60 * 1000).toISOString(),
    ballotOptions: [
      {
        optionNumber: 1,
        title: "Yes",
        subtitleOrParty: "Да",
        isNoneOfAbove: false,
      },
      {
        optionNumber: 2,
        title: "No",
        subtitleOrParty: "Не",
        isNoneOfAbove: false,
      },
    ],
  };
}

function makeSharePayloads(
  electionId: string,
  sharesHex: string[]
): TrusteeSharePayload[] {
  return sharesHex.map((shareHex, idx) => ({
    electionId,
    trusteeIndex: idx + 1,
    shareHex,
  }));
}

function flipLastHexByte(hex: string): string {
  const lastByte = Number.parseInt(hex.slice(-2), 16);
  const flipped = (lastByte ^ 0xff).toString(16).padStart(2, "0");
  return hex.slice(0, -2) + flipped;
}

describe("Zero-Admin Signed Decrees, Automated Lifecycle & 3-of-5 Shamir Threshold Tally", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("encryptAndSplitElectionPrivateKey & reconstructAndDecryptElectionPrivateKey support any 3-of-5 subset and reject 2 shares or tampering", async () => {
    const { privateKeyPem } = generateElectionKeyPair();
    const bundle = await encryptAndSplitElectionPrivateKey(privateKeyPem, 5, 3);

    expect(bundle.thresholdK).toBe(3);
    expect(bundle.totalSharesN).toBe(5);
    expect(bundle.sharesHex).toHaveLength(5);
    expect(bundle.encryptedPrivateKey).not.toContain("PRIVATE KEY");

    // Any 3 of 5 subsets reconstruct accurately
    const subsets = [
      [0, 1, 2],
      [0, 2, 4],
      [1, 3, 4],
      [2, 3, 4],
    ];
    for (const subset of subsets) {
      const buf = await reconstructAndDecryptElectionPrivateKey({
        encryptedPrivateKey: bundle.encryptedPrivateKey,
        keyIv: bundle.keyIv,
        keyAuthTag: bundle.keyAuthTag,
        sharesHex: subset.map((i) => bundle.sharesHex[i]),
      });
      expect(buf.toString("utf8")).toBe(privateKeyPem);
      buf.fill(0);
    }

    // Only 2 shares must fail AES-256-GCM authentication
    await expect(
      reconstructAndDecryptElectionPrivateKey({
        encryptedPrivateKey: bundle.encryptedPrivateKey,
        keyIv: bundle.keyIv,
        keyAuthTag: bundle.keyAuthTag,
        sharesHex: [bundle.sharesHex[0], bundle.sharesHex[1]],
      })
    ).rejects.toThrow();

    // Corrupted share must fail AES-256-GCM authentication
    await expect(
      reconstructAndDecryptElectionPrivateKey({
        encryptedPrivateKey: bundle.encryptedPrivateKey,
        keyIv: bundle.keyIv,
        keyAuthTag: bundle.keyAuthTag,
        sharesHex: [
          bundle.sharesHex[0],
          bundle.sharesHex[1],
          flipLastHexByte(bundle.sharesHex[2]),
        ],
      })
    ).rejects.toThrow();

    // Tampered authTag must fail
    await expect(
      reconstructAndDecryptElectionPrivateKey({
        encryptedPrivateKey: bundle.encryptedPrivateKey,
        keyIv: bundle.keyIv,
        keyAuthTag: flipLastHexByte(bundle.keyAuthTag),
        sharesHex: bundle.sharesHex.slice(0, 3),
      })
    ).rejects.toThrow();
  });

  it("resolves automated time-driven lifecycle transitions (SETUP -> ACTIVE -> CLOSED -> PUBLISHED)", () => {
    const start = new Date("2026-12-16T12:00:00.000Z");
    const end = new Date("2026-12-16T12:05:00.000Z");

    expect(
      computeEffectiveElectionStatus(
        { status: ElectionStatus.SETUP, start_time: start, end_time: end },
        new Date("2026-12-16T11:59:59.000Z")
      )
    ).toBe(ElectionStatus.SETUP);

    expect(
      computeEffectiveElectionStatus(
        { status: ElectionStatus.SETUP, start_time: start, end_time: end },
        new Date("2026-12-16T12:02:00.000Z")
      )
    ).toBe(ElectionStatus.ACTIVE);

    expect(
      computeEffectiveElectionStatus(
        { status: ElectionStatus.ACTIVE, start_time: start, end_time: end },
        new Date("2026-12-16T12:05:01.000Z")
      )
    ).toBe(ElectionStatus.CLOSED);

    expect(
      computeEffectiveElectionStatus(
        { status: ElectionStatus.PUBLISHED, start_time: start, end_time: end },
        new Date("2026-12-16T12:02:00.000Z")
      )
    ).toBe(ElectionStatus.PUBLISHED);
  });

  it("verifies valid ECDSA P-256 signed decrees and rejects tampered payloads", () => {
    const payload = buildSampleDecreePayload();
    expect(validateDecreePayload(payload).valid).toBe(true);

    const signed = signTestDecreePayload(payload);
    expect(verifyDecreeSignature(signed)).toEqual({ valid: true });

    const tampered = {
      ...signed,
      payload: {
        ...signed.payload,
        title: "Tampered Election Title",
      },
    };
    expect(verifyDecreeSignature(tampered).valid).toBe(false);
  });

  it("POST /api/decrees/ingest encrypts RSA private key with AES-256-GCM, stores ciphertext+IV+authTag, and returns 5 Shamir trustee shares (no plaintext privateKeyPem)", async () => {
    const payload = buildSampleDecreePayload();
    const signed = signTestDecreePayload(payload);

    mockPrisma.election.findFirst.mockResolvedValue(null);

    const electionCreate = vi.fn().mockImplementation(async ({ data }) => ({
      id: ELECTION_ID,
      title: data.title,
      election_type: data.election_type,
      max_selections: data.max_selections,
      election_date: data.election_date,
      start_time: data.start_time,
      end_time: data.end_time,
      status: data.status,
      threshold_k: data.threshold_k,
      total_shares_n: data.total_shares_n,
      decree_number: data.decree_number,
      decree_hash: data.decree_hash,
      ballot_options: [
        {
          id: OPT_1_ID,
          option_number: 1,
          title: "Yes",
          subtitle_or_party: "Да",
          is_none_of_above: false,
        },
        {
          id: OPT_2_ID,
          option_number: 2,
          title: "No",
          subtitle_or_party: "Не",
          is_none_of_above: false,
        },
      ],
    }));
    const auditCreate = vi.fn().mockResolvedValue({ id: 1n });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          synced: true,
          electionId: ELECTION_ID,
          eligibleCitizenCount: 1,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    mockPrisma.$transaction.mockImplementation(
      async (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          election: { create: electionCreate },
          $executeRaw: vi.fn().mockResolvedValue(1),
          auditLog: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: auditCreate,
          },
        })
    );

    try {
      const response = await ingestDecreeRoute(
        new Request("http://localhost/api/decrees/ingest", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(signed),
        })
      );

      expect(response.status).toBe(201);
      const json = (await response.json()) as {
        ingested: boolean;
        privateKeyPem?: string;
        threshold: { k: number; n: number };
        trusteeShares: Array<{
          electionId: string;
          trusteeIndex: number;
          shareHex: string;
          filename: string;
        }>;
        election: {
          id: string;
          eligibleCitizenCount: number;
          status: string;
          thresholdK: number;
          totalSharesN: number;
        };
      };

      expect(json.ingested).toBe(true);
      expect(json.privateKeyPem).toBeUndefined();
      expect(json.threshold).toEqual({ k: 3, n: 5 });
      expect(json.trusteeShares).toHaveLength(5);
      expect(json.election.thresholdK).toBe(3);
      expect(json.election.totalSharesN).toBe(5);
      expect(json.election.eligibleCitizenCount).toBe(1);
      expect(json.election.status).toBe("SETUP");

      json.trusteeShares.forEach((share, idx) => {
        expect(share.electionId).toBe(ELECTION_ID);
        expect(share.trusteeIndex).toBe(idx + 1);
        expect(share.shareHex).toMatch(/^[0-9a-f]+$/);
        expect(share.filename).toBe(
          `election_${ELECTION_ID}_trustee_${idx + 1}.share`
        );
      });

      // Verify DB received encrypted key bundle and NEVER any plaintext RSA private key
      const createdData = electionCreate.mock.calls[0][0].data as Record<
        string,
        unknown
      >;
      expect(String(createdData.public_key_pem)).toContain("BEGIN PUBLIC KEY");
      expect(typeof createdData.encrypted_private_key).toBe("string");
      expect(String(createdData.key_iv)).toMatch(/^[0-9a-f]{24}$/);
      expect(String(createdData.key_auth_tag)).toMatch(/^[0-9a-f]{32}$/);
      expect(createdData.threshold_k).toBe(3);
      expect(createdData.total_shares_n).toBe(5);
      expect(JSON.stringify(createdData)).not.toContain("PRIVATE KEY");

      // Reconstruct from returned shares [0, 2, 4] and confirm it decrypts valid RSA key
      const reconstructedPemBuf = await reconstructAndDecryptElectionPrivateKey({
        encryptedPrivateKey: String(createdData.encrypted_private_key),
        keyIv: String(createdData.key_iv),
        keyAuthTag: String(createdData.key_auth_tag),
        sharesHex: [
          json.trusteeShares[0].shareHex,
          json.trusteeShares[2].shareHex,
          json.trusteeShares[4].shareHex,
        ],
      });
      expect(reconstructedPemBuf.toString("utf8")).toContain("BEGIN PRIVATE KEY");
      reconstructedPemBuf.fill(0);

      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining("/api/eligibility/sync-election"),
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ electionId: ELECTION_ID }),
        })
      );
      expect(auditCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            event_type: "DECREE_INGESTED",
            metadata_json: expect.objectContaining({
              thresholdK: 3,
              totalSharesN: 5,
            }),
          }),
        })
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("POST /api/decrees/ingest rejects tampered decree signatures with 401", async () => {
    const signed = signTestDecreePayload(buildSampleDecreePayload());
    const tampered = {
      ...signed,
      payload: {
        ...signed.payload,
        title: "Unauthorized Tampered Title",
      },
    };

    mockPrisma.$transaction.mockImplementation(
      async (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          $executeRaw: vi.fn().mockResolvedValue(1),
          auditLog: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({ id: 1n }),
          },
        })
    );

    const response = await ingestDecreeRoute(
      new Request("http://localhost/api/decrees/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(tampered),
      })
    );

    expect(response.status).toBe(401);
  });

  describe("POST /api/elections/[electionId]/tally (3-of-5 Shamir Threshold Unlock)", () => {
    it("Invariant #5: rejects tallying while election is ACTIVE (403)", async () => {
      const { publicKeyPem, privateKeyPem } = generateElectionKeyPair();
      const bundle = await encryptAndSplitElectionPrivateKey(privateKeyPem, 5, 3);
      const shares = makeSharePayloads(ELECTION_ID, bundle.sharesHex);
      const now = Date.now();

      mockPrisma.election.findUnique.mockResolvedValue({
        id: ELECTION_ID,
        title: "Active Election",
        status: ElectionStatus.ACTIVE,
        start_time: new Date(now - 60_000),
        end_time: new Date(now + 60_000),
        public_key_pem: publicKeyPem,
        encrypted_private_key: bundle.encryptedPrivateKey,
        key_iv: bundle.keyIv,
        key_auth_tag: bundle.keyAuthTag,
        threshold_k: 3,
        total_shares_n: 5,
        ballot_options: [],
      });

      const response = await tallyElectionRoute(
        new Request(`http://localhost/api/elections/${ELECTION_ID}/tally`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ shares: shares.slice(0, 3) }),
        }),
        { params: Promise.resolve({ id: ELECTION_ID }) }
      );

      expect(response.status).toBe(403);
      expect(mockPrisma.ballotBox.findMany).not.toHaveBeenCalled();
    });

    it("rejects fewer than 3 distinct shares (2 shares or duplicate index) with 400", async () => {
      const { publicKeyPem, privateKeyPem } = generateElectionKeyPair();
      const bundle = await encryptAndSplitElectionPrivateKey(privateKeyPem, 5, 3);
      const shares = makeSharePayloads(ELECTION_ID, bundle.sharesHex);
      const now = Date.now();

      mockPrisma.election.findUnique.mockResolvedValue({
        id: ELECTION_ID,
        title: "Closed Election",
        status: ElectionStatus.CLOSED,
        start_time: new Date(now - 120_000),
        end_time: new Date(now - 60_000),
        public_key_pem: publicKeyPem,
        encrypted_private_key: bundle.encryptedPrivateKey,
        key_iv: bundle.keyIv,
        key_auth_tag: bundle.keyAuthTag,
        threshold_k: 3,
        total_shares_n: 5,
        ballot_options: [],
      });

      const twoSharesRes = await tallyElectionRoute(
        new Request(`http://localhost/api/elections/${ELECTION_ID}/tally`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ shares: [shares[0], shares[1]] }),
        }),
        { params: Promise.resolve({ id: ELECTION_ID }) }
      );
      expect(twoSharesRes.status).toBe(400);

      const dupSharesRes = await tallyElectionRoute(
        new Request(`http://localhost/api/elections/${ELECTION_ID}/tally`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ shares: [shares[0], shares[0], shares[1]] }),
        }),
        { params: Promise.resolve({ id: ELECTION_ID }) }
      );
      expect(dupSharesRes.status).toBe(400);
      expect(mockPrisma.ballotBox.findMany).not.toHaveBeenCalled();
    });

    it("rejects shares belonging to a different election with 400", async () => {
      const { publicKeyPem, privateKeyPem } = generateElectionKeyPair();
      const bundle = await encryptAndSplitElectionPrivateKey(privateKeyPem, 5, 3);
      const wrongShares = makeSharePayloads(OTHER_ELECTION_ID, bundle.sharesHex);
      const now = Date.now();

      mockPrisma.election.findUnique.mockResolvedValue({
        id: ELECTION_ID,
        title: "Closed Election",
        status: ElectionStatus.CLOSED,
        start_time: new Date(now - 120_000),
        end_time: new Date(now - 60_000),
        public_key_pem: publicKeyPem,
        encrypted_private_key: bundle.encryptedPrivateKey,
        key_iv: bundle.keyIv,
        key_auth_tag: bundle.keyAuthTag,
        threshold_k: 3,
        total_shares_n: 5,
        ballot_options: [],
      });

      const response = await tallyElectionRoute(
        new Request(`http://localhost/api/elections/${ELECTION_ID}/tally`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ shares: wrongShares.slice(0, 3) }),
        }),
        { params: Promise.resolve({ id: ELECTION_ID }) }
      );

      expect(response.status).toBe(400);
      const json = (await response.json()) as { error: string };
      expect(json.error).toContain("Invalid or mismatched trustee shares");
      expect(mockPrisma.ballotBox.findMany).not.toHaveBeenCalled();
    });

    it("fails cleanly with AES-GCM error (400) on corrupted trustee shares and logs TALLY_SHARE_UNLOCK_FAILED without leaking shareHex", async () => {
      const { publicKeyPem, privateKeyPem } = generateElectionKeyPair();
      const bundle = await encryptAndSplitElectionPrivateKey(privateKeyPem, 5, 3);
      const shares = makeSharePayloads(ELECTION_ID, bundle.sharesHex);
      const corruptedShare = {
        ...shares[2],
        shareHex: flipLastHexByte(shares[2].shareHex),
      };
      const now = Date.now();

      mockPrisma.election.findUnique.mockResolvedValue({
        id: ELECTION_ID,
        title: "Closed Election",
        status: ElectionStatus.CLOSED,
        start_time: new Date(now - 120_000),
        end_time: new Date(now - 60_000),
        public_key_pem: publicKeyPem,
        encrypted_private_key: bundle.encryptedPrivateKey,
        key_iv: bundle.keyIv,
        key_auth_tag: bundle.keyAuthTag,
        threshold_k: 3,
        total_shares_n: 5,
        ballot_options: [],
      });

      const auditCreate = vi.fn().mockResolvedValue({ id: 1n });
      mockPrisma.$transaction.mockImplementation(
        async (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            $executeRaw: vi.fn().mockResolvedValue(1),
            auditLog: {
              findFirst: vi.fn().mockResolvedValue(null),
              create: auditCreate,
            },
          })
      );

      const response = await tallyElectionRoute(
        new Request(`http://localhost/api/elections/${ELECTION_ID}/tally`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            shares: [shares[0], shares[1], corruptedShare],
          }),
        }),
        { params: Promise.resolve({ id: ELECTION_ID }) }
      );

      expect(response.status).toBe(400);
      const json = (await response.json()) as { error: string };
      expect(json.error).toContain("Invalid or mismatched trustee shares");
      expect(mockPrisma.ballotBox.findMany).not.toHaveBeenCalled();

      expect(auditCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            event_type: "TALLY_SHARE_UNLOCK_FAILED",
          }),
        })
      );
      const auditMeta = JSON.stringify(
        auditCreate.mock.calls[0][0].data.metadata_json
      );
      expect(auditMeta).not.toContain(shares[0].shareHex);
      expect(auditMeta).not.toContain(corruptedShare.shareHex);
    });

    it("Invariant #6: aborts tally certification (409) when audit_logs SHA-256 chain is tampered", async () => {
      const { publicKeyPem, privateKeyPem } = generateElectionKeyPair();
      const bundle = await encryptAndSplitElectionPrivateKey(privateKeyPem, 5, 3);
      const shares = makeSharePayloads(ELECTION_ID, bundle.sharesHex);
      const now = Date.now();

      mockPrisma.election.findUnique.mockResolvedValue({
        id: ELECTION_ID,
        title: "Closed Election",
        status: ElectionStatus.CLOSED,
        start_time: new Date(now - 120_000),
        end_time: new Date(now - 60_000),
        public_key_pem: publicKeyPem,
        encrypted_private_key: bundle.encryptedPrivateKey,
        key_iv: bundle.keyIv,
        key_auth_tag: bundle.keyAuthTag,
        threshold_k: 3,
        total_shares_n: 5,
        ballot_options: [],
      });

      const validRow = buildValidAuditRow();
      mockPrisma.auditLog.findMany.mockResolvedValue([
        { ...validRow, metadata_json: { decreeNumber: "TAMPERED" } },
      ]);

      const response = await tallyElectionRoute(
        new Request(`http://localhost/api/elections/${ELECTION_ID}/tally`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ shares: shares.slice(0, 3) }),
        }),
        { params: Promise.resolve({ id: ELECTION_ID }) }
      );

      expect(response.status).toBe(409);
      expect(mockPrisma.ballotBox.findMany).not.toHaveBeenCalled();
    });

    it("reconstructs AES key from 3-of-5 multipart .share files, decrypts RSA-OAEP ballots in RAM, verifies audit chain, and publishes results", async () => {
      const { publicKeyPem, privateKeyPem } = generateElectionKeyPair();
      const bundle = await encryptAndSplitElectionPrivateKey(privateKeyPem, 5, 3);
      const shares = makeSharePayloads(ELECTION_ID, bundle.sharesHex);
      const now = Date.now();

      const b1 = await encryptBallotChoice(publicKeyPem, OPT_1_ID);
      const b2 = await encryptBallotChoice(publicKeyPem, OPT_2_ID);
      const b3 = await encryptBallotChoice(publicKeyPem, OPT_1_ID);

      mockPrisma.election.findUnique.mockResolvedValue({
        id: ELECTION_ID,
        title: "Closed Referendum",
        status: ElectionStatus.CLOSED,
        start_time: new Date(now - 120_000),
        end_time: new Date(now - 60_000),
        public_key_pem: publicKeyPem,
        encrypted_private_key: bundle.encryptedPrivateKey,
        key_iv: bundle.keyIv,
        key_auth_tag: bundle.keyAuthTag,
        threshold_k: 3,
        total_shares_n: 5,
        ballot_options: [
          {
            id: OPT_1_ID,
            option_number: 1,
            title: "Yes",
            subtitle_or_party: "Да",
            is_none_of_above: false,
          },
          {
            id: OPT_2_ID,
            option_number: 2,
            title: "No",
            subtitle_or_party: "Не",
            is_none_of_above: false,
          },
        ],
      });

      const validAudit = buildValidAuditRow();
      mockPrisma.auditLog.findMany.mockResolvedValue([validAudit]);
      mockPrisma.ballotBox.findMany.mockResolvedValue([
        { id: "ballot-1", encrypted_vote: b1.encryptedVote },
        { id: "ballot-2", encrypted_vote: b2.encryptedVote },
        { id: "ballot-3", encrypted_vote: b3.encryptedVote },
      ]);

      const optionUpdates: Array<{ id: string; count: number }> = [];
      const electionUpdate = vi.fn().mockResolvedValue({});
      const auditCreate = vi.fn().mockResolvedValue({ id: 2n });

      mockPrisma.$transaction.mockImplementation(
        async (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            $queryRaw: vi
              .fn()
              .mockResolvedValue([
                { id: ELECTION_ID, status: ElectionStatus.CLOSED },
              ]),
            $executeRaw: vi.fn().mockResolvedValue(1),
            ballotOption: {
              update: vi.fn().mockImplementation(async ({ where, data }) => {
                optionUpdates.push({
                  id: where.id,
                  count: data.certified_vote_count,
                });
                return {};
              }),
            },
            election: { update: electionUpdate },
            auditLog: {
              findFirst: vi
                .fn()
                .mockResolvedValue({ row_hash: validAudit.row_hash }),
              create: auditCreate,
            },
          })
      );

      const formData = new FormData();
      for (const idx of [0, 2, 4]) {
        const share = shares[idx];
        formData.append(
          "shares",
          new File([JSON.stringify(share)], `election_${ELECTION_ID}_trustee_${share.trusteeIndex}.share`, {
            type: "application/json",
          })
        );
      }

      const response = await tallyElectionRoute(
        new Request(`http://localhost/api/elections/${ELECTION_ID}/tally`, {
          method: "POST",
          body: formData,
        }),
        { params: Promise.resolve({ id: ELECTION_ID }) }
      );

      expect(response.status).toBe(200);
      const json = (await response.json()) as {
        published: boolean;
        status: string;
        totalTalliedBallots: number;
        invalidBallotsCount: number;
        auditChainVerified: boolean;
        sharesUsedCount: number;
        trusteeIndicesUsed: number[];
      };

      expect(json.published).toBe(true);
      expect(json.status).toBe("PUBLISHED");
      expect(json.totalTalliedBallots).toBe(3);
      expect(json.invalidBallotsCount).toBe(0);
      expect(json.auditChainVerified).toBe(true);
      expect(json.sharesUsedCount).toBe(3);
      expect(json.trusteeIndicesUsed).toEqual([1, 3, 5]);

      expect(optionUpdates).toEqual([
        { id: OPT_1_ID, count: 2 },
        { id: OPT_2_ID, count: 1 },
      ]);

      expect(electionUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: ELECTION_ID },
          data: expect.objectContaining({
            status: ElectionStatus.PUBLISHED,
            total_tallied_ballots: 3,
            invalid_ballots_count: 0,
            audit_chain_verified: true,
          }),
        })
      );

      expect(auditCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            election_id: ELECTION_ID,
            event_type: "TALLY_PUBLISHED",
          }),
        })
      );
      const auditMeta = JSON.stringify(
        auditCreate.mock.calls[0][0].data.metadata_json
      );
      expect(auditMeta).not.toContain("PRIVATE KEY");
      expect(auditMeta).not.toContain(shares[0].shareHex);
    });
  });

  describe("GET /api/results/verify-receipt", () => {
    it("confirms receipt inclusion in a PUBLISHED election without revealing ballot choice or voter identity", async () => {
      const receiptHash = "a".repeat(64);
      const now = Date.now();
      mockPrisma.ballotBox.findUnique.mockResolvedValue({
        receipt_hash: receiptHash,
        election: {
          id: ELECTION_ID,
          title: "Published Referendum",
          election_type: ElectionType.REFERENDUM,
          status: ElectionStatus.PUBLISHED,
          start_time: new Date(now - 120_000),
          end_time: new Date(now - 60_000),
          published_at: new Date("2026-12-16T12:10:00.000Z"),
        },
      });

      const response = await verifyReceiptRoute(
        new Request(
          `http://localhost/api/results/verify-receipt?receiptHash=${receiptHash}`
        )
      );

      expect(response.status).toBe(200);
      const json = (await response.json()) as Record<string, unknown>;
      expect(json.found).toBe(true);
      expect(json.includedInOfficialTally).toBe(true);
      expect(json.electionStatus).toBe("PUBLISHED");
      expect(json.encrypted_vote).toBeUndefined();
      expect(json.optionId).toBeUndefined();
      expect(json.castAtHour).toBeUndefined();
    });

    it("rejects malformed receipt hashes with 400", async () => {
      const response = await verifyReceiptRoute(
        new Request(
          "http://localhost/api/results/verify-receipt?receiptHash=not-a-hash"
        )
      );
      expect(response.status).toBe(400);
    });
  });
});
