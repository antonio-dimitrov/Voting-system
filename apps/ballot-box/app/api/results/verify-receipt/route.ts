import { ElectionStatus } from "@prisma-ballot/client";
import { NextResponse } from "next/server";
import { computeEffectiveElectionStatus } from "@/lib/lifecycle";
import { prisma } from "@/lib/prisma";

const RECEIPT_HASH_REGEX = /^[0-9a-f]{64}$/i;

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const receiptHash = (searchParams.get("receiptHash") ?? "").trim().toLowerCase();

  if (!RECEIPT_HASH_REGEX.test(receiptHash)) {
    return NextResponse.json(
      {
        error:
          "Please enter a valid 64-character hexadecimal SHA-256 receipt hash.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const ballot = await prisma.ballotBox.findUnique({
    where: { receipt_hash: receiptHash },
    select: {
      receipt_hash: true,
      cast_at: true,
      election: {
        select: {
          id: true,
          title: true,
          election_type: true,
          status: true,
          start_time: true,
          end_time: true,
          published_at: true,
        },
      },
    },
  });

  if (!ballot) {
    return NextResponse.json(
      {
        found: false,
        receiptHash,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  const effectiveStatus = computeEffectiveElectionStatus(
    ballot.election,
    new Date()
  );

  return NextResponse.json(
    {
      found: true,
      receiptHash: ballot.receipt_hash,
      castAtHour: ballot.cast_at.toISOString(),
      electionId: ballot.election.id,
      electionTitle: ballot.election.title,
      electionType: ballot.election.election_type,
      electionStatus: effectiveStatus,
      includedInOfficialTally: effectiveStatus === ElectionStatus.PUBLISHED,
      publishedAt: ballot.election.published_at
        ? ballot.election.published_at.toISOString()
        : null,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
