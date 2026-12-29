import { LogoutButton } from "@/components/LogoutButton";
import {
  VoterPortalClient,
  type VoterElectionEntry,
} from "@/components/VoterPortalClient";
import {
  fetchPublicElections,
  getPublicBallotBoxBaseUrl,
  type PublicElectionSummary,
} from "@/lib/ballot-box-client";
import { prisma } from "@/lib/prisma";
import { requireVoterSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function VoterPortalPage() {
  const session = await requireVoterSession();
  const ballotBoxUrl = getPublicBallotBoxBaseUrl();

  let publicElections: PublicElectionSummary[] = [];
  let loadError: string | null = null;

  try {
    publicElections = await fetchPublicElections();
  } catch {
    loadError = "Unable to load open elections right now. Please try again.";
  }

  const electionsById = new Map(publicElections.map((e) => [e.id, e]));

  const citizen = await prisma.citizenRegistry.findUnique({
    where: { id: session.citizen_id },
    select: {
      full_name: true,
      voter_eligibility: {
        select: {
          id: true,
          election_id: true,
          is_eligible: true,
          has_voted: true,
        },
      },
    },
  });

  // Show ONLY currently open (ACTIVE and within voting window) eligible elections
  const openElections: VoterElectionEntry[] = (citizen?.voter_eligibility ?? [])
    .map((entry): VoterElectionEntry | null => {
      if (!entry.is_eligible) return null;
      const election = electionsById.get(entry.election_id);
      if (!election) return null;
      if (election.status !== "ACTIVE" || !election.isWithinWindow) {
        return null;
      }
      return {
        eligibilityId: entry.id,
        hasVoted: entry.has_voted,
        election: {
          id: election.id,
          title: election.title,
          electionType: election.electionType,
          endTime: election.endTime,
        },
      };
    })
    .filter((entry): entry is VoterElectionEntry => entry !== null)
    .sort((a, b) => a.election.endTime.localeCompare(b.election.endTime));

  return (
    <div className="min-h-screen">
      <header className="border-b border-[#E2E7EE] bg-white">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-4 px-6 py-4">
          <h1 className="text-base font-semibold text-[#111827]">
            Open Votes
          </h1>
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
        {loadError ? (
          <div
            role="alert"
            className="rounded-xl border border-[#F5C6C2] bg-[#FEF3F2] p-5 text-sm text-[#B42318]"
          >
            {loadError}
          </div>
        ) : (
          <VoterPortalClient
            openElections={openElections}
            ballotBoxUrl={ballotBoxUrl}
          />
        )}
      </main>
    </div>
  );
}
