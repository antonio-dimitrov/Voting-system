import Link from "next/link";
import { PublicResultsClient } from "@/components/PublicResultsClient";
import { getPublicAuthorityBaseUrl } from "@/lib/authority-key";

export const dynamic = "force-dynamic";

export default function PublicResultsPage() {
  const authorityUrl = getPublicAuthorityBaseUrl();

  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b border-[#E2E7EE] bg-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-6 py-4">
          <h1 className="text-base font-semibold text-[#111827]">
            National Voting Results
          </h1>
          <a
            href={`${authorityUrl}/login`}
            className="text-sm font-medium text-[#5B6472] transition hover:text-[#1D3E6A]"
          >
            Sign In to Vote
          </a>
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl flex-1 px-6 py-10">
        <PublicResultsClient />
      </main>

      <footer className="py-8 text-center">
        <Link
          href="/admin"
          className="text-xs text-[#9CA3AF] transition hover:text-[#5B6472]"
        >
          Admin
        </Link>
      </footer>
    </div>
  );
}
