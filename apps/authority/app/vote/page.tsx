import Link from "next/link";
import { LogoutButton } from "@/components/LogoutButton";
import {
  VoterPortalClient,
  type VoterElectionEntry,
} from "@/components/VoterPortalClient";
import {
  fetchPublicElections,
  getBallotBoxBaseUrl,
  type PublicElectionSummary,
} from "@/lib/ballot-box-client";
import { prisma } from "@/lib/prisma";
import { requireVoterSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function VoterPortalPage() {
  // Protected route verified server-side via HttpOnly JWT session cookie
  const session = await requireVoterSession();
  const ballotBoxUrl = getBallotBoxBaseUrl();

  let publicElections: PublicElectionSummary[] = [];
  let ballotBoxError: string | null = null;

  try {
    publicElections = await fetchPublicElections();
  } catch {
    ballotBoxError = `Unable to reach the Ballot Box service at ${ballotBoxUrl}. Ensure apps/ballot-box is running on port 3002.`;
  }

  const electionsById = new Map(publicElections.map((e) => [e.id, e]));

  const citizen = await prisma.citizenRegistry.findUnique({
    where: { id: session.citizen_id },
    select: {
      full_name: true,
      virtual_id_card: {
        select: {
          card_number: true,
          is_locked: true,
        },
      },
      voter_eligibility: {
        select: {
          id: true,
          election_id: true,
          is_eligible: true,
          has_voted: true,
          voted_at: true,
        },
      },
    },
  });

  const electionEntries: VoterElectionEntry[] = (
    citizen?.voter_eligibility ?? []
  )
    .map((entry): VoterElectionEntry | null => {
      const election = electionsById.get(entry.election_id);
      if (!election) {
        return null;
      }
      return {
        eligibilityId: entry.id,
        isEligible: entry.is_eligible,
        hasVoted: entry.has_voted,
        votedAt: entry.voted_at ? entry.voted_at.toISOString() : null,
        election: {
          id: election.id,
          title: election.title,
          electionType: election.electionType,
          maxSelections: election.maxSelections,
          electionDate: election.electionDate,
          startTime: election.startTime,
          endTime: election.endTime,
          status: election.status,
          isWithinWindow: election.isWithinWindow,
        },
      };
    })
    .filter((entry): entry is VoterElectionEntry => entry !== null)
    .sort((a, b) =>
      a.election.electionDate.localeCompare(b.election.electionDate)
    );

  return (
    <main className="mx-auto max-w-4xl px-6 py-12">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-6">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-emerald-700">
            Authenticated Voter Session (15-Minute HttpOnly JWT)
          </p>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">
            Welcome, {citizen?.full_name ?? "Verified Voter"}
          </h1>
        </div>
        <div className="flex items-center gap-3">
          <Link
            href="/"
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-100"
          >
            Home
          </Link>
          <LogoutButton />
        </div>
      </div>

      <section className="mt-8 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-emerald-900">
            Virtual ID Card Session Verified — RFC 9474 Blind Signing Ready
          </h2>
          {citizen?.virtual_id_card && (
            <span className="rounded-full bg-slate-900 px-3 py-1 font-mono text-xs font-semibold text-emerald-300">
              {citizen.virtual_id_card.card_number}
            </span>
          )}
        </div>
        <p className="mt-1.5 text-sm text-emerald-800">
          When you cast a ballot, your browser blinds a random 32-byte token,
          requests a blind signature from the Authority (with PIN2), unblinds
          locally, encrypts your vote with RSA-OAEP, and posts with zero cookies
          to the Stateless Mix-Relay (:3001) for shuffled batch delivery to the
          isolated Ballot Box (:3002).
        </p>
      </section>

      {ballotBoxError ? (
        <div
          role="alert"
          className="mt-6 rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-800"
        >
          {ballotBoxError}
        </div>
      ) : (
        <VoterPortalClient initialEntries={electionEntries} />
      )}
    </main>
  );
}
