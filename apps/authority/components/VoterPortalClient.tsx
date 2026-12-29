"use client";

import Link from "next/link";

export interface VoterElectionEntry {
  eligibilityId: string;
  hasVoted: boolean;
  election: {
    id: string;
    title: string;
    electionType: string;
    endTime: string;
  };
}

interface VoterPortalClientProps {
  openElections: VoterElectionEntry[];
  ballotBoxUrl: string;
}

const VOTE_TYPE_LABELS: Record<string, string> = {
  PRESIDENTIAL: "Presidential",
  PARLIAMENTARY: "Parliamentary",
  REFERENDUM: "Referendum",
  LOCAL: "Local",
};

function formatClosingTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function VoterPortalClient({
  openElections,
  ballotBoxUrl,
}: VoterPortalClientProps) {
  if (openElections.length === 0) {
    return (
      <section className="rounded-2xl border border-[#E2E7EE] bg-white p-10 text-center">
        <h2 className="text-lg font-semibold text-[#111827]">
          No elections are currently open.
        </h2>
        <p className="mt-2 text-sm text-[#5B6472]">
          Check back when voting opens or view published results.
        </p>
        <div className="mt-6">
          <a
            href={`${ballotBoxUrl}/results`}
            className="inline-flex items-center justify-center rounded-lg border border-[#E2E7EE] bg-white px-4 py-2.5 text-sm font-medium text-[#111827] transition hover:bg-[#F6F7F9]"
          >
            View Results
          </a>
        </div>
      </section>
    );
  }

  return (
    <section className="space-y-4">
      {openElections.map((entry) => {
        const { election } = entry;
        const typeLabel =
          VOTE_TYPE_LABELS[election.electionType] ?? election.electionType;

        return (
          <article
            key={entry.eligibilityId}
            className="flex flex-col justify-between gap-4 rounded-2xl border border-[#E2E7EE] bg-white p-6 sm:flex-row sm:items-center"
          >
            <div className="min-w-0">
              <span className="inline-block rounded-full bg-[#EDF2F8] px-2.5 py-0.5 text-xs font-medium text-[#1D3E6A]">
                {typeLabel}
              </span>
              <h2 className="mt-2 text-lg font-semibold text-[#111827]">
                {election.title}
              </h2>
              <p className="mt-1 text-sm text-[#5B6472]">
                Closes {formatClosingTime(election.endTime)}
              </p>
            </div>

            <div className="shrink-0">
              {entry.hasVoted ? (
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#ECF6F1] px-3.5 py-2 text-sm font-medium text-[#1E6B4B]">
                  <svg
                    className="h-4 w-4"
                    fill="none"
                    viewBox="0 0 24 24"
                    strokeWidth={2}
                    stroke="currentColor"
                    aria-hidden="true"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M4.5 12.75l6 6 9-13.5"
                    />
                  </svg>
                  Already voted
                </span>
              ) : (
                <Link
                  href={`/vote/${election.id}`}
                  className="inline-flex items-center justify-center rounded-lg bg-[#1D3E6A] px-5 py-2.5 text-sm font-medium text-white transition hover:bg-[#163154] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D3E6A]"
                >
                  Cast Vote
                </Link>
              )}
            </div>
          </article>
        );
      })}
    </section>
  );
}
