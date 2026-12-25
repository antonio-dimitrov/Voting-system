import { NextResponse } from "next/server";
import { getCorsHeaders, handleCorsPreflight } from "@/lib/cors";
import {
  computeEffectiveElectionStatus,
  syncElectionLifecycles,
} from "@/lib/lifecycle";
import { prisma } from "@/lib/prisma";
import { isElectionWithinVotingWindow } from "@/lib/voting";

export async function OPTIONS(request: Request) {
  return handleCorsPreflight(request, "GET, OPTIONS");
}

/**
 * Public read endpoint exposing election metadata and time-driven status.
 * Core Security Invariant #5: NEVER returns per-option vote counts or partial tallies.
 */
export async function GET(request: Request) {
  const now = new Date();
  await syncElectionLifecycles(prisma, now);

  const elections = await prisma.election.findMany({
    orderBy: { election_date: "asc" },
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
    },
  });

  return NextResponse.json(
    {
      serverTime: now.toISOString(),
      elections: elections.map((e) => ({
        id: e.id,
        title: e.title,
        electionType: e.election_type,
        maxSelections: e.max_selections,
        electionDate: e.election_date.toISOString().slice(0, 10),
        startTime: e.start_time.toISOString(),
        endTime: e.end_time.toISOString(),
        status: computeEffectiveElectionStatus(e, now),
        isWithinWindow: isElectionWithinVotingWindow(e, now),
        decreeNumber: e.decree_number,
      })),
    },
    { status: 200, headers: getCorsHeaders(request, "GET, OPTIONS") }
  );
}
