import Link from "next/link";
import { getPublicAuthorityBaseUrl } from "@/lib/authority-key";

export default function BallotBoxHomePage() {
  const authorityUrl = getPublicAuthorityBaseUrl();

  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-between px-6 py-16">
      <div className="my-auto rounded-2xl border border-[#E2E7EE] bg-white p-8 sm:p-10">
        <h1 className="text-2xl font-semibold tracking-tight text-[#111827]">
          National Voting Results
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-[#5B6472]">
          View published results after voting closes, or verify your optional
          receipt code.
        </p>

        <div className="mt-8 space-y-3">
          <Link
            href="/results"
            className="flex w-full items-center justify-center rounded-lg bg-[#1D3E6A] px-4 py-3 text-sm font-medium text-white transition hover:bg-[#163154] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D3E6A]"
          >
            View Results
          </Link>
          <a
            href={`${authorityUrl}/login`}
            className="flex w-full items-center justify-center rounded-lg border border-[#E2E7EE] bg-white px-4 py-3 text-sm font-medium text-[#111827] transition hover:bg-[#F6F7F9]"
          >
            Sign In to Vote
          </a>
        </div>
      </div>

      <footer className="mt-10 text-center">
        <Link
          href="/admin"
          className="text-xs text-[#9CA3AF] transition hover:text-[#5B6472]"
        >
          Admin
        </Link>
      </footer>
    </main>
  );
}
