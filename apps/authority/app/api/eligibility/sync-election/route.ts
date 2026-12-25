import { NextResponse } from "next/server";
import { fetchPublicElectionById } from "@/lib/ballot-box-client";
import { prisma } from "@/lib/prisma";
import { isValidUuid } from "@/lib/validation";

/**
 * Internal eligibility roll sync endpoint triggered when Ballot Box ingests a signed decree.
 * Verifies the election actually exists on Ballot Box and populates `voter_eligibility`
 * in `authority_db` using citizens' existing eligibility baseline.
 * Returns ONLY aggregate counts (zero PII).
 */
export async function POST(request: Request) {
  const configuredSecret = process.env.INTERNAL_SYNC_SECRET;
  if (configuredSecret) {
    const providedSecret = request.headers.get("x-internal-sync-secret");
    if (providedSecret !== configuredSecret) {
      return NextResponse.json(
        { error: "Unauthorized sync request." },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }
  }

  let body: { electionId?: unknown };
  try {
    body = (await request.json()) as { electionId?: unknown };
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const electionId =
    typeof body.electionId === "string" ? body.electionId.trim() : "";
  if (!isValidUuid(electionId)) {
    return NextResponse.json(
      { error: "Invalid election identifier." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const election = await fetchPublicElectionById(electionId);
  if (!election) {
    return NextResponse.json(
      { error: "Election does not exist on Ballot Box." },
      { status: 404, headers: { "Cache-Control": "no-store" } }
    );
  }

  const citizens = await prisma.citizenRegistry.findMany({
    select: {
      id: true,
      voter_eligibility: {
        where: { is_eligible: true },
        select: { id: true },
        take: 1,
      },
    },
  });

  let eligibleCitizenCount = 0;
  if (citizens.length > 0) {
    const rows = citizens.map((c) => {
      const isEligible = c.voter_eligibility.length > 0;
      if (isEligible) {
        eligibleCitizenCount += 1;
      }
      return {
        citizen_id: c.id,
        election_id: electionId,
        is_eligible: isEligible,
        has_voted: false,
        voted_at: null,
      };
    });

    await prisma.voterEligibility.createMany({
      data: rows,
      skipDuplicates: true,
    });
  }

  return NextResponse.json(
    { synced: true, electionId, eligibleCitizenCount },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
