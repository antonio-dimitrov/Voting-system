import { NextResponse } from "next/server";
import { appendAuditLogInTransaction } from "@/lib/audit";
import { prisma } from "@/lib/prisma";
import { getVoterSession } from "@/lib/session";
import {
  generateVoterKey,
  hashVoterKey,
  isElectionWithinVotingWindow,
  isValidUuid,
} from "@/lib/voting";

interface LockedEligibilityRow {
  id: string;
  is_eligible: boolean;
  has_voted: boolean;
  voted_at: Date | null;
}

type ClaimKeyTxResult =
  | { kind: "NOT_FOUND" }
  | { kind: "ELECTION_NOT_ACTIVE" }
  | { kind: "NOT_ELIGIBLE" }
  | { kind: "ALREADY_CLAIMED" }
  | { kind: "ISSUED"; voterKey: string };

/**
 * Phase A — Authenticated Blind Voter Key Issuance.
 *
 * Verifies the citizen's session JWT and per-election eligibility inside an atomic
 * transaction with row-level locking (`FOR UPDATE`) on `voter_eligibility`.
 * Marks `has_voted = true`, inserts ONLY the SHA-256 `key_hash` into the unlinked
 * `voting_tokens` table, logs `TOKEN_ISSUED` to `audit_logs`, and returns the raw
 * `voterKey` once to the client.
 */
export async function POST(
  _request: Request,
  context: { params: Promise<{ electionId: string }> }
) {
  const session = await getVoterSession();
  if (!session) {
    return NextResponse.json(
      { error: "Authentication required. Please log in with your Passkey." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  const { electionId } = await context.params;
  if (!isValidUuid(electionId)) {
    return NextResponse.json(
      { error: "Invalid election identifier." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const now = new Date();

  const result = await prisma.$transaction<ClaimKeyTxResult>(async (tx) => {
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

    // Core Security Invariant #3: Row-level lock on voter_eligibility
    const eligibilityRows = await tx.$queryRaw<LockedEligibilityRow[]>`
      SELECT id, is_eligible, has_voted, voted_at
      FROM voter_eligibility
      WHERE citizen_id = ${session.citizen_id}::uuid
        AND election_id = ${electionId}::uuid
      FOR UPDATE
    `;

    const eligibility = eligibilityRows[0];
    if (!eligibility || !eligibility.is_eligible) {
      return { kind: "NOT_ELIGIBLE" };
    }

    if (eligibility.has_voted) {
      return { kind: "ALREADY_CLAIMED" };
    }

    await tx.voterEligibility.update({
      where: { id: eligibility.id },
      data: {
        has_voted: true,
        voted_at: now,
      },
    });

    const voterKey = generateVoterKey();
    const keyHash = hashVoterKey(voterKey);

    // Core Security Invariant #1: Store ONLY SHA-256 key_hash in unlinked voting_tokens
    await tx.votingToken.create({
      data: {
        election_id: electionId,
        key_hash: keyHash,
        is_used: false,
      },
    });

    // Core Security Invariants #1, #2, #6: Append hash-chained TOKEN_ISSUED audit entry
    // without raw EGN, raw voter_key, key_hash, or ballot-correlating fields.
    await appendAuditLogInTransaction(tx, {
      electionId,
      eventType: "TOKEN_ISSUED",
      metadataJson: {
        route: "/api/elections/[electionId]/claim-key",
        status: "ISSUED",
      },
    });

    return { kind: "ISSUED", voterKey };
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
    case "NOT_ELIGIBLE":
      return NextResponse.json(
        { error: "You are not eligible to vote in this election." },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    case "ALREADY_CLAIMED":
      return NextResponse.json(
        { alreadyClaimed: true },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    case "ISSUED":
      return NextResponse.json(
        { alreadyClaimed: false, voterKey: result.voterKey },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
  }
}
