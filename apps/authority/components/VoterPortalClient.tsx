"use client";

import Link from "next/link";

export interface VoterElectionEntry {
  eligibilityId: string;
  isEligible: boolean;
  hasVoted: boolean;
  votedAt: string | null;
  election: {
    id: string;
    title: string;
    electionType: string;
    maxSelections: number;
    electionDate: string;
    startTime: string;
    endTime: string;
    status: string;
    isWithinWindow: boolean;
  };
}

interface VoterPortalClientProps {
  initialEntries: VoterElectionEntry[];
}

export function VoterPortalClient({ initialEntries }: VoterPortalClientProps) {
  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold text-slate-900">
        Your Election Eligibility Roll
      </h2>
      <p className="mt-1 text-sm text-slate-600">
        Select an open election below to review candidates, sign with your
        5-digit PIN2, and cast an anonymous browser-encrypted ballot.
      </p>

      <div className="mt-5 space-y-5">
        {initialEntries.map((entry) => {
          const { election } = entry;
          const isOpenForVoting =
            election.status === "ACTIVE" && election.isWithinWindow;

          return (
            <div
              key={entry.eligibilityId}
              className="rounded-2xl border border-slate-200 bg-white p-6 shadow-2xs"
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
                      {election.electionType}
                    </span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                        election.status === "ACTIVE"
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-slate-100 text-slate-600"
                      }`}
                    >
                      {election.status}
                    </span>
                  </div>
                  <h3 className="mt-2 text-lg font-semibold text-slate-900">
                    {election.title}
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Election Date: {election.electionDate}
                  </p>
                </div>

                <div className="text-right text-xs font-semibold">
                  {!entry.isEligible ? (
                    <span className="inline-block rounded-lg bg-red-50 px-3 py-1.5 text-red-700">
                      Not Eligible
                    </span>
                  ) : entry.hasVoted ? (
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-50 px-3 py-1.5 text-emerald-800">
                      <span aria-hidden="true">🔒</span> Vote Recorded
                    </span>
                  ) : !isOpenForVoting ? (
                    <span className="inline-block rounded-lg bg-slate-100 px-3 py-1.5 text-slate-600">
                      {election.status === "ACTIVE"
                        ? "Voting Window Closed"
                        : `Not Open (${election.status})`}
                    </span>
                  ) : (
                    <Link
                      href={`/vote/${election.id}`}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-sky-800"
                    >
                      Open Ballot <span aria-hidden="true">→</span>
                    </Link>
                  )}
                </div>
              </div>

              {entry.isEligible && entry.hasVoted && (
                <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-4">
                  <p className="text-xs leading-relaxed text-slate-600">
                    <strong>Vote Recorded — Ballot Locked:</strong> Your
                    participation has been recorded. To prevent coercion and
                    preserve ballot secrecy, your encrypted vote is decoupled
                    from your identity and your selection cannot be displayed
                    again.
                  </p>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
