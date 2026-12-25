import { NextResponse } from "next/server";
import { getCorsHeaders, handleCorsPreflight } from "@/lib/cors";
import {
  computeEffectiveElectionStatus,
  syncSingleElectionLifecycle,
} from "@/lib/lifecycle";
import { prisma } from "@/lib/prisma";
import { isElectionWithinVotingWindow, isValidUuid } from "@/lib/voting";

export async function OPTIONS(request: Request) {
  return handleCorsPreflight(request, "GET, OPTIONS");
}

/**
 * Public read endpoint exposing a single election's metadata, ballot options,
 * and RSA-OAEP SPKI public key (`publicKeyPem`).
 * Core Security Invariant #5: NEVER returns per-option vote counts.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  if (!isValidUuid(id)) {
    return NextResponse.json(
      { error: "Invalid election identifier." },
      { status: 400, headers: getCorsHeaders(request, "GET, OPTIONS") }
    );
  }

  const now = new Date();
  await syncSingleElectionLifecycle(prisma, id, now);

  const election = await prisma.election.findUnique({
    where: { id },
    select: {
      id: true,
      title: true,
      election_type: true,
      max_selections: true,
      election_date: true,
      start_time: true,
      end_time: true,
      status: true,
      decree_number: true,
      public_key_pem: true,
      ballot_options: {
        orderBy: { option_number: "asc" },
        select: {
          id: true,
          option_number: true,
          title: true,
          subtitle_or_party: true,
          is_none_of_above: true,
        },
      },
    },
  });

  if (!election) {
    return NextResponse.json(
      { error: "Election not found." },
      { status: 404, headers: getCorsHeaders(request, "GET, OPTIONS") }
    );
  }

  const effectiveStatus = computeEffectiveElectionStatus(election, now);

  return NextResponse.json(
    {
      election: {
        id: election.id,
        title: election.title,
        electionType: election.election_type,
        maxSelections: election.max_selections,
        electionDate: election.election_date.toISOString().slice(0, 10),
        startTime: election.start_time.toISOString(),
        endTime: election.end_time.toISOString(),
        status: effectiveStatus,
        isWithinWindow: isElectionWithinVotingWindow(election, now),
        decreeNumber: election.decree_number,
        publicKeyPem: election.public_key_pem,
        ballotOptions: election.ballot_options.map((opt) => ({
          id: opt.id,
          optionNumber: opt.option_number,
          title: opt.title,
          subtitleOrParty: opt.subtitle_or_party,
          isNoneOfAbove: opt.is_none_of_above,
        })),
      },
    },
    { status: 200, headers: getCorsHeaders(request, "GET, OPTIONS") }
  );
}
