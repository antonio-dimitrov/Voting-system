import Link from "next/link";
import { LogoutButton } from "@/components/LogoutButton";
import { getPublicBallotBoxBaseUrl } from "@/lib/ballot-box-client";
import { getVoterSession } from "@/lib/session";

export default async function HomePage() {
  const session = await getVoterSession();
  const ballotBoxUrl = getPublicBallotBoxBaseUrl();

  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col items-center justify-center px-6 py-16">
      <div className="w-full rounded-2xl border border-[#E2E7EE] bg-white p-8 sm:p-10">
        <h1 className="text-2xl font-semibold tracking-tight text-[#111827]">
          National Voting Portal
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-[#5B6472]">
          Enroll your Virtual ID Card, sign in with your PIN, and cast your vote
          privately.
        </p>

        {session ? (
          <div className="mt-8 space-y-3">
            <Link
              href="/vote"
              className="flex w-full items-center justify-center rounded-lg bg-[#1D3E6A] px-4 py-3 text-sm font-medium text-white transition hover:bg-[#163154] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D3E6A]"
            >
              Open Voting
            </Link>
            <div className="flex items-center gap-3">
              <a
                href={`${ballotBoxUrl}/results`}
                className="flex flex-1 items-center justify-center rounded-lg border border-[#E2E7EE] bg-white px-4 py-2.5 text-sm font-medium text-[#111827] transition hover:bg-[#F6F7F9]"
              >
                View Results
              </a>
              <LogoutButton className="flex flex-1 items-center justify-center rounded-lg border border-[#E2E7EE] bg-white px-4 py-2.5 text-sm font-medium text-[#5B6472] transition hover:bg-[#F6F7F9] hover:text-[#111827] disabled:opacity-60" />
            </div>
          </div>
        ) : (
          <div className="mt-8 space-y-3">
            <Link
              href="/login"
              className="flex w-full items-center justify-center rounded-lg bg-[#1D3E6A] px-4 py-3 text-sm font-medium text-white transition hover:bg-[#163154] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D3E6A]"
            >
              Sign In
            </Link>
            <Link
              href="/enroll"
              className="flex w-full items-center justify-center rounded-lg border border-[#E2E7EE] bg-white px-4 py-3 text-sm font-medium text-[#111827] transition hover:bg-[#F6F7F9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D3E6A]"
            >
              Enroll Virtual ID Card
            </Link>
            <div className="pt-2 text-center">
              <a
                href={`${ballotBoxUrl}/results`}
                className="text-sm font-medium text-[#5B6472] transition hover:text-[#1D3E6A]"
              >
                View Public Results
              </a>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
