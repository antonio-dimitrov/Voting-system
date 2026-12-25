import { NextResponse } from "next/server";
import { fetchPublicElectionById } from "@/lib/ballot-box-client";
import { createCardChallenge } from "@/lib/eid";
import { prisma } from "@/lib/prisma";
import { getVoterSession } from "@/lib/session";
import { isValidUuid } from "@/lib/validation";

/**
 * Authenticated endpoint that issues a single-use ECDSA P-256 signing challenge
 * bound to `(citizen_id, electionId, cardNumber)` for PIN2 ballot signing.
 */
export async function POST(
  _request: Request,
  context: { params: Promise<{ electionId: string }> }
) {
  const session = await getVoterSession();
  if (!session) {
    return NextResponse.json(
      { error: "Authentication required. Please sign in with your Virtual ID Card." },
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

  const [election, eligibility, card] = await Promise.all([
    fetchPublicElectionById(electionId),
    prisma.voterEligibility.findUnique({
      where: {
        citizen_id_election_id: {
          citizen_id: session.citizen_id,
          election_id: electionId,
        },
      },
      select: {
        is_eligible: true,
        has_voted: true,
      },
    }),
    prisma.virtualIdCard.findUnique({
      where: { citizen_id: session.citizen_id },
      select: {
        card_number: true,
        is_locked: true,
      },
    }),
  ]);

  if (!election) {
    return NextResponse.json(
      { error: "Election not found." },
      { status: 404, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (election.status !== "ACTIVE" || !election.isWithinWindow) {
    return NextResponse.json(
      { error: "This election is not currently open for voting." },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (!eligibility || !eligibility.is_eligible) {
    return NextResponse.json(
      { error: "You are not eligible to vote in this election." },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (eligibility.has_voted) {
    return NextResponse.json(
      { alreadyClaimed: true },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (!card) {
    return NextResponse.json(
      { error: "No active Virtual ID Card is bound to your account." },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (card.is_locked) {
    return NextResponse.json(
      {
        locked: true,
        error:
          "Your Virtual ID Card is locked. Unlock it on the Login page with your 8-digit PUK before signing a ballot.",
      },
      { status: 423, headers: { "Cache-Control": "no-store" } }
    );
  }

  const { challengeToken, challenge } = createCardChallenge({
    purpose: "sign",
    cardNumber: card.card_number,
    citizenId: session.citizen_id,
    electionId,
  });

  return NextResponse.json(
    {
      alreadyClaimed: false,
      cardNumber: card.card_number,
      challengeToken,
      challenge,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
