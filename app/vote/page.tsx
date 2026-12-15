import Link from "next/link";
import { LogoutButton } from "@/components/LogoutButton";
import {
  VoterPortalClient,
  type VoterElectionEntry,
} from "@/components/VoterPortalClient";
import { prisma } from "@/lib/prisma";
import { requireVoterSession } from "@/lib/session";
import { isElectionWithinVotingWindow } from "@/lib/voting";

export default async function VoterPortalPage() {
  // Protected route verified server-side via HttpOnly JWT session cookie
  const session = await requireVoterSession();

  const citizen = await prisma.citizenRegistry.findUnique({
    where: { id: session.citizen_id },
    select: {
      full_name: true,
      webauthn_credentials: {
        select: { id: true },
      },
      voter_eligibility: {
        include: {
          election: {
            select: {
              id: true,
              title: true,
              election_type: true,
              max_selections: true,
              election_date: true,
              start_time: true,
              end_time: true,
              status: true,
              ballot_options: {
                select: {
                  id: true,
                  option_number: true,
                  title: true,
                  subtitle_or_party: true,
                  is_none_of_above: true,
                },
                orderBy: {
                  option_number: "asc",
                },
              },
            },
          },
        },
        orderBy: {
          election: { election_date: "asc" },
        },
      },
    },
  });

  const now = new Date();
  const electionEntries: VoterElectionEntry[] = (
    citizen?.voter_eligibility ?? []
  ).map((entry) => ({
    eligibilityId: entry.id,
    isEligible: entry.is_eligible,
    hasVoted: entry.has_voted,
    votedAt: entry.voted_at ? entry.voted_at.toISOString() : null,
    election: {
      id: entry.election.id,
      title: entry.election.title,
      electionType: entry.election.election_type,
      maxSelections: entry.election.max_selections,
      electionDate: entry.election.election_date.toISOString().slice(0, 10),
      startTime: entry.election.start_time.toISOString(),
      endTime: entry.election.end_time.toISOString(),
      status: entry.election.status,
      isWithinWindow: isElectionWithinVotingWindow(entry.election, now),
      ballotOptions: entry.election.ballot_options.map((opt) => ({
        id: opt.id,
        optionNumber: opt.option_number,
        title: opt.title,
        subtitleOrParty: opt.subtitle_or_party,
        isNoneOfAbove: opt.is_none_of_above,
      })),
    },
  }));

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
        <h2 className="text-sm font-semibold uppercase tracking-wide text-emerald-900">
          Passkey Session Verified — Blind Ballot Privacy Enabled
        </h2>
        <p className="mt-1 text-sm text-emerald-800">
          You are signed in with a cryptographic Passkey (
          {citizen?.webauthn_credentials.length ?? 0} credential
          {citizen?.webauthn_credentials.length === 1 ? "" : "s"} enrolled).
          When you cast a vote, your choice is encrypted locally in your browser
          and submitted without session cookies using a one-time blind voting
          key.
        </p>
      </section>

      <VoterPortalClient initialEntries={electionEntries} />
    </main>
  );
}
