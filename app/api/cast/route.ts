import { NextResponse } from "next/server";
import { appendAuditLogInTransaction } from "@/lib/audit";
import { prisma } from "@/lib/prisma";
import {
  generateReceiptHash,
  hashVoterKey,
  isElectionWithinVotingWindow,
  isValidEncryptedVote,
  isValidUuid,
  isValidVoterKey,
  truncateToHour,
} from "@/lib/voting";

type CastBallotTxResult =
  | { kind: "NOT_FOUND" }
  | { kind: "ELECTION_NOT_ACTIVE" }
  | { kind: "INVALID_OR_USED_TOKEN" }
  | { kind: "CAST"; receiptHash: string; castAtHour: string };

/**
 * Phase B — Unauthenticated Anonymous Ballot Casting.
 *
 * Intentionally NEVER reads session cookies, JWTs, or citizen identity.
 * Accepts ONLY `{ electionId, voterKey, encryptedVote }`, hashes `voterKey` with
 * SHA-256, atomically consumes the unlinked `voting_tokens` row (`is_used = false -> true`),
 * stores the encrypted ballot in `ballot_box` with an hour-truncated `cast_at` timestamp,
 * and appends `VOTE_CAST` to the hash-chained `audit_logs` table.
 */
export async function POST(request: Request) {
  let body: {
    electionId?: unknown;
    voterKey?: unknown;
    encryptedVote?: unknown;
  };

  try {
    body = (await request.json()) as {
      electionId?: unknown;
      voterKey?: unknown;
      encryptedVote?: unknown;
    };
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const electionId =
    typeof body.electionId === "string" ? body.electionId.trim() : "";
  const voterKey =
    typeof body.voterKey === "string" ? body.voterKey.trim().toLowerCase() : "";
  const encryptedVote =
    typeof body.encryptedVote === "string" ? body.encryptedVote.trim() : "";

  if (!isValidUuid(electionId)) {
    return NextResponse.json(
      { error: "Invalid election identifier." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (!isValidVoterKey(voterKey)) {
    return NextResponse.json(
      { error: "Invalid blind voting key format." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (!isValidEncryptedVote(encryptedVote)) {
    return NextResponse.json(
      { error: "Invalid encrypted ballot payload." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const keyHash = hashVoterKey(voterKey);
  const now = new Date();

  const result = await prisma.$transaction<CastBallotTxResult>(async (tx) => {
    const election = await tx.election.findUnique({
      where: { id: electionId },
      select: {
        id: true,
        status: true,
        start_time: true,
        end_time: true,
      },
    });

    if (!election) {
      return { kind: "NOT_FOUND" };
    }

    if (!isElectionWithinVotingWindow(election, now)) {
      return { kind: "ELECTION_NOT_ACTIVE" };
    }

    // Atomically claim and consume the blind voting token (single-use guarantee)
    const consumedTokens = await tx.$queryRaw<Array<{ id: string }>>`
      UPDATE voting_tokens
      SET is_used = true
      WHERE key_hash = ${keyHash}
        AND election_id = ${electionId}::uuid
        AND is_used = false
      RETURNING id
    `;

    if (consumedTokens.length !== 1) {
      return { kind: "INVALID_OR_USED_TOKEN" };
    }

    const receiptHash = generateReceiptHash(electionId, encryptedVote);
    const castAt = truncateToHour(now);

    await tx.ballotBox.create({
      data: {
        election_id: electionId,
        encrypted_vote: encryptedVote,
        receipt_hash: receiptHash,
        cast_at: castAt,
      },
    });

    // Core Security Invariants #1 & #6: Record anonymous VOTE_CAST without
    // citizen identity, IP hash, key_hash, or receipt_hash.
    await appendAuditLogInTransaction(tx, {
      electionId,
      eventType: "VOTE_CAST",
      metadataJson: {
        route: "/api/cast",
        castAtHour: castAt.toISOString(),
      },
    });

    return {
      kind: "CAST",
      receiptHash,
      castAtHour: castAt.toISOString(),
    };
  });

  switch (result.kind) {
    case "NOT_FOUND":
      return NextResponse.json(
        { error: "Election not found." },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    case "ELECTION_NOT_ACTIVE":
      return NextResponse.json(
        { error: "This election is not currently open for voting." },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    case "INVALID_OR_USED_TOKEN":
      return NextResponse.json(
        { error: "Voting key is invalid or has already been used." },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    case "CAST":
      return NextResponse.json(
        {
          success: true,
          receiptHash: result.receiptHash,
          castAtHour: result.castAtHour,
        },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
  }
}
