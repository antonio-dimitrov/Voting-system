import { ElectionStatus, ElectionType } from "@prisma-ballot/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AUDIT_GENESIS_HASH, computeAuditRowHash } from "../apps/ballot-box/lib/audit";
import { encryptBallotChoice } from "@evoting/shared-crypto/rsa-oaep";
import { generateElectionKeyPair } from "@evoting/shared-crypto/election-keys";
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

describe("Zero-Admin Signed Decrees, Automated Lifecycle & Offline Private-Key Tally", () => {
  beforeEach(() => {
    vi.clearAllMocks();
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

    // PUBLISHED is terminal regardless of timestamps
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

    // Tampering with title must fail signature verification
    const tampered = {
      ...signed,
      payload: {
        ...signed.payload,
        title: "Tampered Election Title",
      },
    };
    expect(verifyDecreeSignature(tampered).valid).toBe(false);
  });

  it("POST /api/decrees/ingest verifies signature, stores ONLY public_key_pem, syncs eligibility, and returns offline privateKeyPem once", async () => {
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

    let response: Response;
    try {
      response = await ingestDecreeRoute(
        new Request("http://localhost/api/decrees/ingest", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(signed),
        })
      );

      expect(response.status).toBe(201);
      const json = (await response.json()) as {
        ingested: boolean;
        privateKeyPem: string;
        privateKeyFilename: string;
        election: { id: string; eligibleCitizenCount: number; status: string };
      };

      expect(json.ingested).toBe(true);
      expect(json.privateKeyPem).toContain("BEGIN PRIVATE KEY");
      expect(json.privateKeyFilename).toBe(`election_${ELECTION_ID}_private.pem`);
      expect(json.election.eligibleCitizenCount).toBe(1);
      expect(json.election.status).toBe("SETUP");

      // Verify DB election.create received public_key_pem and NEVER any private key
      const createdData = electionCreate.mock.calls[0][0].data as Record<
        string,
        unknown
      >;
      expect(String(createdData.public_key_pem)).toContain("BEGIN PUBLIC KEY");
      expect(JSON.stringify(createdData)).not.toContain("PRIVATE KEY");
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

  describe("POST /api/elections/[electionId]/tally (Offline Private-Key Decryption)", () => {
    it("Invariant #5: rejects tallying while election is ACTIVE (403)", async () => {
      const { publicKeyPem, privateKeyPem } = generateElectionKeyPair();
      const now = Date.now();
      const activeElection = {
        id: ELECTION_ID,
        title: "Active Election",
        status: ElectionStatus.ACTIVE,
        start_time: new Date(now - 60_000),
        end_time: new Date(now + 60_000),
        public_key_pem: publicKeyPem,
        ballot_options: [],
      };

      mockPrisma.election.findUnique.mockResolvedValue(activeElection);

      const response = await tallyElectionRoute(
        new Request(`http://localhost/api/elections/${ELECTION_ID}/tally`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ privateKeyPem }),
        }),
        { params: Promise.resolve({ id: ELECTION_ID }) }
      );

      expect(response.status).toBe(403);
      expect(mockPrisma.ballotBox.findMany).not.toHaveBeenCalled();
    });

    it("rejects mismatched offline private key (400)", async () => {
      const electionKeyPair = generateElectionKeyPair();
      const wrongKeyPair = generateElectionKeyPair();
      const now = Date.now();

      mockPrisma.election.findUnique.mockResolvedValue({
        id: ELECTION_ID,
        title: "Closed Election",
        status: ElectionStatus.CLOSED,
        start_time: new Date(now - 120_000),
        end_time: new Date(now - 60_000),
        public_key_pem: electionKeyPair.publicKeyPem,
        ballot_options: [],
      });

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

      const response = await tallyElectionRoute(
        new Request(`http://localhost/api/elections/${ELECTION_ID}/tally`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ privateKeyPem: wrongKeyPair.privateKeyPem }),
        }),
        { params: Promise.resolve({ id: ELECTION_ID }) }
      );

      expect(response.status).toBe(400);
      expect(mockPrisma.ballotBox.findMany).not.toHaveBeenCalled();
    });

    it("Invariant #6: aborts tally certification (409) when audit_logs SHA-256 chain is tampered", async () => {
      const { publicKeyPem, privateKeyPem } = generateElectionKeyPair();
      const now = Date.now();

      mockPrisma.election.findUnique.mockResolvedValue({
        id: ELECTION_ID,
        title: "Closed Election",
        status: ElectionStatus.CLOSED,
        start_time: new Date(now - 120_000),
        end_time: new Date(now - 60_000),
        public_key_pem: publicKeyPem,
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
          body: JSON.stringify({ privateKeyPem }),
        }),
        { params: Promise.resolve({ id: ELECTION_ID }) }
      );

      expect(response.status).toBe(409);
      expect(mockPrisma.ballotBox.findMany).not.toHaveBeenCalled();
    });

    it("decrypts RSA-OAEP SHA-256 ballots in memory, verifies audit chain, stores certified totals, and transitions to PUBLISHED", async () => {
      const { publicKeyPem, privateKeyPem } = generateElectionKeyPair();
      const now = Date.now();

      // Encrypt 3 ballots using the browser Web Crypto RSA-OAEP helper (2 for OPT_1, 1 for OPT_2)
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

      const response = await tallyElectionRoute(
        new Request(`http://localhost/api/elections/${ELECTION_ID}/tally`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ privateKeyPem }),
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
        options: Array<{ id: string; certifiedVoteCount: number }>;
      };

      expect(json.published).toBe(true);
      expect(json.status).toBe("PUBLISHED");
      expect(json.totalTalliedBallots).toBe(3);
      expect(json.invalidBallotsCount).toBe(0);
      expect(json.auditChainVerified).toBe(true);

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
      // Private key must NEVER appear in audit metadata
      const auditMeta = JSON.stringify(
        auditCreate.mock.calls[0][0].data.metadata_json
      );
      expect(auditMeta).not.toContain("PRIVATE KEY");
    });
  });

  describe("GET /api/results/verify-receipt", () => {
    it("confirms receipt inclusion in a PUBLISHED election without revealing ballot choice or voter identity", async () => {
      const receiptHash = "a".repeat(64);
      const now = Date.now();
      mockPrisma.ballotBox.findUnique.mockResolvedValue({
        receipt_hash: receiptHash,
        cast_at: new Date("2026-12-16T12:00:00.000Z"),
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
