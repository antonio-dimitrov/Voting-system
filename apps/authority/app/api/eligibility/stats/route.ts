import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

/**
 * Returns strictly aggregate integer turnout statistics per election_id
 * (zero citizen IDs, card numbers, or timestamps).
 * Consumed by Ballot Box `/api/results` for public turnout percentages.
 */
export async function GET() {
  const [eligibleGroups, votedGroups] = await Promise.all([
    prisma.voterEligibility.groupBy({
      by: ["election_id"],
      where: { is_eligible: true },
      _count: { _all: true },
    }),
    prisma.voterEligibility.groupBy({
      by: ["election_id"],
      where: { is_eligible: true, has_voted: true },
      _count: { _all: true },
    }),
  ]);

  const statsByElectionId: Record<
    string,
    { eligibleCount: number; votedCount: number }
  > = {};

  for (const row of eligibleGroups) {
    statsByElectionId[row.election_id] = {
      eligibleCount: row._count._all,
      votedCount: 0,
    };
  }

  for (const row of votedGroups) {
    if (!statsByElectionId[row.election_id]) {
      statsByElectionId[row.election_id] = {
        eligibleCount: 0,
        votedCount: row._count._all,
      };
    } else {
      statsByElectionId[row.election_id].votedCount = row._count._all;
    }
  }

  return NextResponse.json(
    { statsByElectionId },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
