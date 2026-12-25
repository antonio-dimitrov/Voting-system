import Link from "next/link";
import { PublicResultsClient } from "@/components/PublicResultsClient";
import { getAuthorityBaseUrl } from "@/lib/authority-key";

export const dynamic = "force-dynamic";

export default function PublicResultsPage() {
  const authorityUrl = getAuthorityBaseUrl();

  return (
    <main className="mx-auto max-w-5xl px-6 py-12">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/"
          className="text-sm font-medium text-slate-600 transition hover:text-slate-900"
        >
          ← Back to Ballot Box Home
        </Link>
        <div className="flex items-center gap-3">
          <Link
            href="/decrees"
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            Signed Decree Portal
          </Link>
          <a
            href={`${authorityUrl}/vote`}
            className="rounded-lg bg-emerald-700 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-800"
          >
            Voter Portal (Port 3000) →
          </a>
        </div>
      </div>

      <header className="border-b border-slate-200 pb-6">
        <p className="text-xs font-semibold uppercase tracking-widest text-slate-600">
          Public Verification, Live Turnout &amp; Certified Tallies (Ballot Box Service)
        </p>
        <h1 className="mt-1 text-3xl font-bold tracking-tight text-slate-900">
          Public Election Results Board
        </h1>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-slate-600">
          Monitor live turnout in real time while per-option vote counts remain
          strictly hidden during active voting (Core Security Invariant #5).
          Once an election closes on server time, upload the offline CIK private
          key (<span className="font-mono">.pem</span>) to decrypt ballots in
          memory, verify the full SHA-256 audit chain, and publish certified
          results.
        </p>
      </header>

      <PublicResultsClient />
    </main>
  );
}
