import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  AUDIT_GENESIS_HASH,
  computeAuditRowHash,
  verifyAuditChain,
} from "../lib/audit";
import {
  decryptElectionPrivateKey,
  generateElectionKeyPair,
} from "../lib/crypto";
import { parseAndValidateEgn, validateEgnForElection } from "../lib/egn";
import { SEED_CITIZENS } from "../prisma/seed";

describe("Core Security Invariants & Schema Verification", () => {
  it("Invariant #1: ballot_box has ZERO foreign keys or relations to citizens_registry or voter_eligibility", () => {
    const schemaPath = path.resolve(process.cwd(), "prisma/schema.prisma");
    const schemaText = fs.readFileSync(schemaPath, "utf8");

    // Verify all 8 required tables are mapped
    for (const table of [
      "citizens_registry",
      "webauthn_credentials",
      "elections",
      "voter_eligibility",
      "ballot_options",
      "voting_tokens",
      "ballot_box",
      "audit_logs",
    ]) {
      expect(schemaText).toContain(`@@map("${table}")`);
    }

    // Verify unique composite constraint on voter_eligibility
    expect(schemaText).toContain("@@unique([citizen_id, election_id])");

    // Extract VotingToken model block and verify strict isolation from voter identity & ballot_box
    const votingTokenMatch = /model\s+VotingToken\s*\{([\s\S]*?)\}/m.exec(
      schemaText
    );
    expect(votingTokenMatch).not.toBeNull();
    const votingTokenBody = votingTokenMatch![1];
    expect(votingTokenBody).toMatch(/key_hash\s+String\s+@unique/);
    expect(votingTokenBody).toMatch(/is_used\s+Boolean\s+@default\(false\)/);
    expect(votingTokenBody).not.toMatch(/CitizenRegistry/i);
    expect(votingTokenBody).not.toMatch(/VoterEligibility/i);
    expect(votingTokenBody).not.toMatch(/BallotBox/i);
    expect(votingTokenBody).not.toMatch(/citizen_id/i);
    expect(votingTokenBody).not.toMatch(/voter_eligibility_id/i);
    expect(votingTokenBody).not.toMatch(/egn_hash/i);

    // Extract BallotBox model block and verify strict isolation
    const ballotBoxMatch = /model\s+BallotBox\s*\{([\s\S]*?)\}/m.exec(schemaText);
    expect(ballotBoxMatch).not.toBeNull();
    const ballotBoxBody = ballotBoxMatch![1];

    expect(ballotBoxBody).not.toMatch(/CitizenRegistry/i);
    expect(ballotBoxBody).not.toMatch(/VoterEligibility/i);
    expect(ballotBoxBody).not.toMatch(/VotingToken/i);
    expect(ballotBoxBody).not.toMatch(/citizen_id/i);
    expect(ballotBoxBody).not.toMatch(/voter_eligibility_id/i);
    expect(ballotBoxBody).not.toMatch(/egn_hash/i);
    expect(ballotBoxBody).not.toMatch(/ip_address|session_id/i);

    // Also verify CitizenRegistry and VoterEligibility have no back-relations to BallotBox or VotingToken
    const citizenMatch = /model\s+CitizenRegistry\s*\{([\s\S]*?)\}/m.exec(schemaText);
    const eligibilityMatch = /model\s+VoterEligibility\s*\{([\s\S]*?)\}/m.exec(schemaText);
    expect(citizenMatch![1]).not.toMatch(/BallotBox|ballot_box|VotingToken|voting_tokens/);
    expect(eligibilityMatch![1]).not.toMatch(/BallotBox|ballot_box|VotingToken|voting_tokens/);
  });

  it("Election RSA keypair generation & AES-256-GCM private key encryption round-trip and tamper detection", () => {
    const secret = crypto.randomBytes(32).toString("hex");
    const { publicKeyPem, privateKeyEncrypted } = generateElectionKeyPair(secret);

    expect(publicKeyPem).toContain("BEGIN PUBLIC KEY");
    expect(privateKeyEncrypted).not.toContain("PRIVATE KEY");
    expect(privateKeyEncrypted.startsWith("v1:")).toBe(true);

    const decryptedPrivateKey = decryptElectionPrivateKey(
      privateKeyEncrypted,
      secret
    );
    expect(decryptedPrivateKey).toContain("BEGIN PRIVATE KEY");

    // Verify RSA-OAEP ballot encrypt -> decrypt round-trip works with the generated keys
    const ballotPayload = JSON.stringify({ optionIds: ["opt-1"], nonce: "abc" });
    const encryptedBallot = crypto.publicEncrypt(
      {
        key: publicKeyPem,
        padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: "sha256",
      },
      Buffer.from(ballotPayload, "utf8")
    );
    const decryptedBallot = crypto
      .privateDecrypt(
        {
          key: decryptedPrivateKey,
          padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
          oaepHash: "sha256",
        },
        encryptedBallot
      )
      .toString("utf8");
    expect(decryptedBallot).toBe(ballotPayload);

    // Tampering with ciphertext must fail GCM authentication
    const tampered = `${privateKeyEncrypted.slice(0, -4)}AAAA`;
    expect(() => decryptElectionPrivateKey(tampered, secret)).toThrow();
  });

  it("Invariant #6: SHA-256 audit log hash chaining is deterministic and detects tampering", () => {
    const t1 = new Date("2026-12-14T10:00:00.000Z");
    const t2 = new Date("2026-12-14T10:01:00.000Z");

    const hash1 = computeAuditRowHash({
      prevRowHash: AUDIT_GENESIS_HASH,
      electionId: "11111111-1111-4111-8111-111111111111",
      eventType: "ELECTION_CREATED",
      metadataJson: { b: 2, a: 1 },
      createdAt: t1,
    });

    // Reordered keys (e.g. PostgreSQL jsonb) must produce identical hash
    const hash1Reordered = computeAuditRowHash({
      prevRowHash: AUDIT_GENESIS_HASH,
      electionId: "11111111-1111-4111-8111-111111111111",
      eventType: "ELECTION_CREATED",
      metadataJson: { a: 1, b: 2 },
      createdAt: t1,
    });
    expect(hash1).toBe(hash1Reordered);

    const hash2 = computeAuditRowHash({
      prevRowHash: hash1,
      electionId: "11111111-1111-4111-8111-111111111111",
      eventType: "ELECTION_OPENED",
      metadataJson: { status: "ACTIVE" },
      createdAt: t2,
    });

    const validRows = [
      {
        id: 1n,
        election_id: "11111111-1111-4111-8111-111111111111",
        event_type: "ELECTION_CREATED",
        metadata_json: { a: 1, b: 2 },
        prev_row_hash: AUDIT_GENESIS_HASH,
        row_hash: hash1,
        created_at: t1,
      },
      {
        id: 2n,
        election_id: "11111111-1111-4111-8111-111111111111",
        event_type: "ELECTION_OPENED",
        metadata_json: { status: "ACTIVE" },
        prev_row_hash: hash1,
        row_hash: hash2,
        created_at: t2,
      },
    ];

    expect(verifyAuditChain(validRows)).toEqual({ valid: true });

    // Tamper with row 1 metadata -> verification fails at row 1
    const tamperedRows = [
      { ...validRows[0], metadata_json: { a: 999, b: 2 } },
      validRows[1],
    ];
    expect(verifyAuditChain(tamperedRows)).toMatchObject({
      valid: false,
      brokenAtId: 1n,
    });
  });

  it("Seed dataset contains 10 valid citizens (2 underage, 1 ineligible, 7 eligible 18+)", () => {
    expect(SEED_CITIZENS).toHaveLength(10);

    const underage = SEED_CITIZENS.filter((c) => c.category === "UNDERAGE");
    const ineligible = SEED_CITIZENS.filter((c) => c.category === "INELIGIBLE");
    const eligible = SEED_CITIZENS.filter((c) => c.category === "ELIGIBLE");

    expect(underage).toHaveLength(2);
    expect(ineligible).toHaveLength(1);
    expect(eligible).toHaveLength(7);

    const uniqueEgns = new Set(SEED_CITIZENS.map((c) => c.egn));
    expect(uniqueEgns.size).toBe(10);

    for (const citizen of SEED_CITIZENS) {
      expect(parseAndValidateEgn(citizen.egn).valid).toBe(true);
      const ageCheck = validateEgnForElection(citizen.egn, "2026-12-14");
      if (citizen.category === "UNDERAGE") {
        expect(ageCheck).toMatchObject({ valid: false, errorCode: "UNDERAGE" });
      } else {
        expect(ageCheck.valid).toBe(true);
      }
    }
  });
});
