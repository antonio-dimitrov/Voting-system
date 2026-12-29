import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ElectionBallotClient,
  type ElectionBallotView,
} from "@/components/ElectionBallotClient";
import { LogoutButton } from "@/components/LogoutButton";
import {
  fetchPublicElectionById,
  getPublicBallotBoxBaseUrl,
  getPublicRelayBaseUrl,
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
  const ballotBoxUrl = getPublicBallotBoxBaseUrl();

  if (!isValidUuid(electionId)) {
    notFound();
  }

  const [citizen, election, eligibility] = await Promise.all([
    prisma.citizenRegistry.findUnique({
      where: { id: session.citizen_id },
      select: {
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
    <div className="min-h-screen">
      <header className="border-b border-[#E2E7EE] bg-white">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-4 px-6 py-4">
          <Link
            href="/vote"
            className="text-sm font-medium text-[#5B6472] transition hover:text-[#111827]"
          >
            Back
          </Link>
          <nav className="flex items-center gap-4">
            <a
              href={`${ballotBoxUrl}/results`}
              className="text-sm font-medium text-[#5B6472] transition hover:text-[#1D3E6A]"
            >
              Results
            </a>
            <LogoutButton className="text-sm font-medium text-[#5B6472] transition hover:text-[#111827] disabled:opacity-60" />
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-6 py-10">
        <ElectionBallotClient
          election={ballotView}
          ballotBoxUrl={ballotBoxUrl}
          relayUrl={getPublicRelayBaseUrl()}
          isEligible={Boolean(eligibility?.is_eligible)}
          initialHasVoted={Boolean(eligibility?.has_voted)}
          expectedCardNumber={citizen?.virtual_id_card?.card_number ?? null}
          initialCardLocked={Boolean(citizen?.virtual_id_card?.is_locked)}
        />
      </main>
    </div>
  );
}
