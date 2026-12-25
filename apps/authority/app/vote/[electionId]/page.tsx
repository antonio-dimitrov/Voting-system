import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ElectionBallotClient,
  type ElectionBallotView,
} from "@/components/ElectionBallotClient";
import { LogoutButton } from "@/components/LogoutButton";
import {
  fetchPublicElectionById,
  getBallotBoxBaseUrl,
  getRelayBaseUrl,
} from "@/lib/ballot-box-client";
import { prisma } from "@/lib/prisma";
import { requireVoterSession } from "@/lib/session";
import { isValidUuid } from "@/lib/validation";

export const dynamic = "force-dynamic";

export default async function ElectionBallotPage(context: {
  params: Promise<{ electionId: string }>;
}) {
  const session = await requireVoterSession();
  const { electionId } = await context.params;

  if (!isValidUuid(electionId)) {
    notFound();
  }

  const [citizen, election, eligibility] = await Promise.all([
    prisma.citizenRegistry.findUnique({
      where: { id: session.citizen_id },
      select: {
        full_name: true,
        virtual_id_card: {
          select: {
            card_number: true,
            is_locked: true,
          },
        },
      },
    }),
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
        voted_at: true,
      },
    }),
  ]);

  if (!election) {
    notFound();
  }

  const ballotView: ElectionBallotView = {
    id: election.id,
    title: election.title,
    electionType: election.electionType,
    maxSelections: election.maxSelections,
    electionDate: election.electionDate,
    status: election.status,
    isWithinWindow: election.isWithinWindow,
    publicKeyPem: election.publicKeyPem,
    ballotOptions: election.ballotOptions,
  };

  return (
    <main className="mx-auto max-w-3xl px-6 py-12">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-6">
        <div>
          <Link
            href="/vote"
            className="text-xs font-semibold text-slate-600 transition hover:text-slate-900"
          >
            ← Back to Election Roll
          </Link>
          <h1 className="mt-2 text-2xl font-bold text-slate-900">
            {election.title}
          </h1>
          <p className="mt-0.5 text-xs text-slate-500">
            Voter: {citizen?.full_name ?? "Verified Voter"} • Election Date:{" "}
            {ballotView.electionDate}
          </p>
        </div>
        <LogoutButton />
      </div>

      <ElectionBallotClient
        election={ballotView}
        ballotBoxUrl={getBallotBoxBaseUrl()}
        relayUrl={getRelayBaseUrl()}
        isEligible={Boolean(eligibility?.is_eligible)}
        initialHasVoted={Boolean(eligibility?.has_voted)}
        expectedCardNumber={citizen?.virtual_id_card?.card_number ?? null}
        initialCardLocked={Boolean(citizen?.virtual_id_card?.is_locked)}
      />
    </main>
  );
}
