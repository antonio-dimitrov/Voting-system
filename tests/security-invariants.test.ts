import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  AUDIT_GENESIS_HASH,
  computeAuditRowHash,
  verifyAuditChain,
} from "../apps/ballot-box/lib/audit";
import {
  decryptElectionPrivateKey,
  encryptElectionPrivateKey,
  generateElectionKeyPair,
} from "@evoting/shared-crypto/election-keys";
import { parseAndValidateEgn, validateEgnForElection } from "@evoting/shared-crypto/egn";
import { SEED_CITIZENS } from "../apps/authority/prisma/seed";

describe("Zero-Trust Distributed Security Invariants & Dual-Database Isolation", () => {
  it("Docker Compose defines 5 isolated containers across authority_net, relay_net, and ballot_net", () => {
    const composePath = path.resolve(process.cwd(), "docker-compose.yml");
    const composeText = fs.readFileSync(composePath, "utf8");

    for (const service of [
      "postgres-authority:",
      "authority:",
      "relay:",
      "ballot-box:",
      "postgres-ballot:",
    ]) {
      expect(composeText).toContain(service);
    }
    expect(composeText).toContain("5433:5432");
    expect(composeText).toContain("5434:5432");
    expect(composeText).toContain("3000:3000");
    expect(composeText).toContain("3001:3001");
    expect(composeText).toContain("3002:3002");
    expect(composeText).toContain("authority_net");
    expect(composeText).toContain("relay_net");
    expect(composeText).toContain("ballot_net");
    expect(composeText).toContain("authority_db");
    expect(composeText).toContain("ballot_db");

    // Verify per-service network isolation blocks
    const extractBlock = (name: string, nextName?: string): string => {
      const start = composeText.indexOf(`\n  ${name}:\n`);
      expect(start).toBeGreaterThan(-1);
      const end = nextName
        ? composeText.indexOf(`\n  ${nextName}:\n`, start + 1)
        : composeText.indexOf("\nnetworks:", start + 1);
      return composeText.slice(start, end);
    };

    const pgAuthBlock = extractBlock("postgres-authority", "authority");
    const authBlock = extractBlock("authority", "relay");
    const relayBlock = extractBlock("relay", "ballot-box");
    const ballotBoxBlock = extractBlock("ballot-box", "postgres-ballot");
    const pgBallotBlock = extractBlock("postgres-ballot");

    expect(pgAuthBlock).toContain("- authority_net");
    expect(pgAuthBlock).not.toContain("ballot_net");
    expect(pgAuthBlock).not.toContain("relay_net");

    expect(authBlock).toContain("- authority_net");
    expect(authBlock).not.toContain("ballot_net");
    expect(authBlock).not.toContain("relay_net");
    expect(authBlock).not.toContain("BALLOT_DATABASE_URL");

    expect(relayBlock).toContain("- relay_net");
    expect(relayBlock).not.toContain("authority_net");
    expect(relayBlock).not.toContain("ballot_net");
    expect(relayBlock).not.toContain("DATABASE_URL");

    expect(ballotBoxBlock).toContain("- relay_net");
    expect(ballotBoxBlock).toContain("- ballot_net");
    expect(ballotBoxBlock).not.toContain("authority_net");
    expect(ballotBoxBlock).not.toContain("AUTHORITY_DATABASE_URL");

    expect(pgBallotBlock).toContain("- ballot_net");
    expect(pgBallotBlock).not.toContain("authority_net");
    expect(pgBallotBlock).not.toContain("relay_net");

    // Verify all 3 production Dockerfiles exist and relay Dockerfile has zero DB/Prisma references
    expect(
      fs.existsSync(path.resolve(process.cwd(), "apps/authority/Dockerfile"))
    ).toBe(true);
    expect(
      fs.existsSync(path.resolve(process.cwd(), "apps/ballot-box/Dockerfile"))
    ).toBe(true);
    const relayDockerfile = fs.readFileSync(
      path.resolve(process.cwd(), "apps/relay/Dockerfile"),
      "utf8"
    );
    const relayDockerfileCode = relayDockerfile
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith("#"))
      .join("\n");
    expect(relayDockerfileCode).not.toMatch(/prisma|postgres|DATABASE_URL|\bpg\b/i);
  });

  it("Invariant #1: Authority Schema A and Ballot Box Schema B are physically separated with zero cross-DB links", () => {
    const authoritySchema = fs.readFileSync(
      path.resolve(process.cwd(), "apps/authority/prisma/schema.prisma"),
      "utf8"
    );
    const ballotSchema = fs.readFileSync(
      path.resolve(process.cwd(), "apps/ballot-box/prisma/schema.prisma"),
      "utf8"
    );

    // Schema A MUST contain only the 4 Authority tables
    for (const table of [
      "citizens_registry",
      "virtual_id_cards",
      "voter_eligibility",
      "authority_keys",
    ]) {
      expect(authoritySchema).toContain(`@@map("${table}")`);
    }
    expect(authoritySchema).toContain('env("AUTHORITY_DATABASE_URL")');
    expect(authoritySchema).not.toContain("BALLOT_DATABASE_URL");
    for (const forbidden of [
      '@@map("elections")',
      '@@map("ballot_options")',
      '@@map("used_tokens")',
      '@@map("voting_tokens")',
      '@@map("ballot_box")',
      '@@map("audit_logs")',
    ]) {
      expect(authoritySchema).not.toContain(forbidden);
    }

    // Schema B MUST contain only the 5 Ballot Box tables
    for (const table of [
      "elections",
      "ballot_options",
      "used_tokens",
      "ballot_box",
      "audit_logs",
    ]) {
      expect(ballotSchema).toContain(`@@map("${table}")`);
    }
    expect(ballotSchema).toContain('env("BALLOT_DATABASE_URL")');
    expect(ballotSchema).not.toContain("AUTHORITY_DATABASE_URL");
    // Phase C Shamir 3-of-5 encrypted key columns present; no plaintext private key column
    for (const col of [
      "encrypted_private_key",
      "key_iv",
      "key_auth_tag",
      "threshold_k",
      "total_shares_n",
    ]) {
      expect(ballotSchema).toContain(col);
    }
    expect(ballotSchema).not.toMatch(/^\s*private_key_pem\s+/m);
    for (const forbidden of [
      '@@map("citizens_registry")',
      '@@map("virtual_id_cards")',
      '@@map("voter_eligibility")',
      '@@map("authority_keys")',
      "citizen_id",
      "voter_eligibility_id",
      "egn_hash",
    ]) {
      expect(ballotSchema).not.toContain(forbidden);
    }

    // Verify UsedToken has UNIQUE token_hash and no identity/ballot links
    const usedTokenMatch = /model\s+UsedToken\s*\{([\s\S]*?)\}/m.exec(
      ballotSchema
    );
    expect(usedTokenMatch).not.toBeNull();
    expect(usedTokenMatch![1]).toMatch(/token_hash\s+String\s+@unique/);
    expect(usedTokenMatch![1]).not.toMatch(/BallotBox|CitizenRegistry/i);

    // Verify BallotBox has no token, identity, or timestamp links and uses random UUID PK
    const ballotBoxMatch = /model\s+BallotBox\s*\{([\s\S]*?)\}/m.exec(
      ballotSchema
    );
    expect(ballotBoxMatch).not.toBeNull();
    expect(ballotBoxMatch![1]).toMatch(/id\s+String\s+@id\s+@default\(uuid\(\)\)\s+@db\.Uuid/);
    expect(ballotBoxMatch![1]).not.toMatch(/cast_at|DateTime/i);
    expect(ballotBoxMatch![1]).not.toMatch(
      /UsedToken|token_hash|CitizenRegistry|VoterEligibility|ip_address|session_id/i
    );
  });

  it("Phase B: Relay service has zero database dependencies or Prisma imports", () => {
    const relayPkg = JSON.parse(
      fs.readFileSync(
        path.resolve(process.cwd(), "apps/relay/package.json"),
        "utf8"
      )
    ) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const allDeps = [
      ...Object.keys(relayPkg.dependencies ?? {}),
      ...Object.keys(relayPkg.devDependencies ?? {}),
    ];
    for (const dep of allDeps) {
      expect(dep).not.toMatch(/prisma|pg|postgres|mysql|sqlite|mongodb|pino|morgan/i);
    }

    const relaySrcDir = path.resolve(process.cwd(), "apps/relay/src");
    const files = fs
      .readdirSync(relaySrcDir)
      .filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const content = fs.readFileSync(path.join(relaySrcDir, file), "utf8");
      expect(content).not.toMatch(/@prisma|DATABASE_URL|PrismaClient|node-postgres|\bpg\b/i);
    }
  });

  it("Election RSA keypair generation & offline private key encryption/decryption round-trip", () => {
    const secret = crypto.randomBytes(32).toString("hex");
    const { publicKeyPem, privateKeyPem } = generateElectionKeyPair();

    expect(publicKeyPem).toContain("BEGIN PUBLIC KEY");
    expect(privateKeyPem).toContain("BEGIN PRIVATE KEY");

    const encryptedOffline = encryptElectionPrivateKey(privateKeyPem, secret);
    expect(encryptedOffline).not.toContain("PRIVATE KEY");
    expect(decryptElectionPrivateKey(encryptedOffline, secret)).toBe(
      privateKeyPem
    );

    const tampered = `${encryptedOffline.slice(0, -4)}AAAA`;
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
    expect(SEED_CITIZENS.filter((c) => c.category === "UNDERAGE")).toHaveLength(2);
    expect(SEED_CITIZENS.filter((c) => c.category === "INELIGIBLE")).toHaveLength(1);
    expect(SEED_CITIZENS.filter((c) => c.category === "ELIGIBLE")).toHaveLength(7);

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
