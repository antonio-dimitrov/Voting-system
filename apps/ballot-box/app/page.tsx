import Link from "next/link";
import { getAuthorityBaseUrl } from "@/lib/authority-key";

export default function BallotBoxHomePage() {
  const authorityUrl = getAuthorityBaseUrl();

  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col justify-between px-6 py-12">
      <div>
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-6">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-amber-700">
              Republic of Bulgaria • Ballot Box Service (Port 3002)
            </p>
            <h1 className="mt-1 text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">
              Anonymous Ballot Box &amp; Verification Hub
            </h1>
          </div>

          <span className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-600 shadow-2xs">
            <span className="h-2 w-2 rounded-full bg-amber-600" />
            Zero Identity Access (ballot_db:5434)
          </span>
        </header>

        <section className="mt-8">
          <p className="max-w-3xl text-base leading-relaxed text-slate-600">
            This isolated Ballot Box service stores encrypted anonymous ballots,
            verifies RFC 9474 blind signatures mathematically, prevents double
            voting via <span className="font-mono">used_tokens</span>, ingests
            signed decrees, and maintains the tamper-evident SHA-256 audit
            chain. It has ZERO connection to{" "}
            <span className="font-mono">authority_db</span>.
          </p>

          <div className="mt-8 grid gap-5 sm:grid-cols-2">
            <Link
              href="/results"
              className="group flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-6 shadow-xs transition hover:border-slate-400 hover:bg-slate-50"
            >
              <div>
                <span className="inline-block rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-slate-700">
                  Verifiable Tallies
                </span>
                <h2 className="mt-3 text-xl font-semibold text-slate-900">
                  Public Results Board
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">
                  Monitor live turnout, verify SHA-256 ballot receipt inclusion,
                  inspect the audit chain, and certify closed elections with the
                  offline CIK private key.
                </p>
              </div>
              <div className="mt-6">
                <span className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white transition group-hover:bg-slate-800">
                  Open Public Results →
                </span>
              </div>
            </Link>

            <Link
              href="/decrees"
              className="group flex flex-col justify-between rounded-2xl border border-amber-200 bg-white p-6 shadow-xs transition hover:border-amber-400 hover:bg-amber-50/40"
            >
              <div>
                <span className="inline-block rounded-full bg-amber-100 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-amber-800">
                  Zero-Admin Decrees
                </span>
                <h2 className="mt-3 text-xl font-semibold text-slate-900">
                  Signed Decree Portal
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">
                  Ingest cryptographically signed Presidential or CIK election
                  decrees, generate offline RSA-2048 tally keys, and schedule
                  elections automatically.
                </p>
              </div>
              <div className="mt-6">
                <span className="inline-flex items-center gap-2 rounded-lg bg-amber-700 px-4 py-2 text-sm font-semibold text-white transition group-hover:bg-amber-800">
                  Open Decree Portal →
                </span>
              </div>
            </Link>
          </div>

          <div className="mt-6 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-bold text-emerald-950">
                Ready to Cast a Ballot?
              </h3>
              <p className="mt-0.5 text-xs text-emerald-800">
                Authentication and RFC 9474 blind token signing are hosted on
                the isolated Voter Authority service ({authorityUrl}).
              </p>
            </div>
            <div className="flex flex-wrap gap-2.5">
              <a
                href={`${authorityUrl}/login`}
                className="rounded-lg border border-emerald-700 bg-white px-4 py-2 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-50"
              >
                Voter Login (Port 3000)
              </a>
              <a
                href={`${authorityUrl}/vote`}
                className="rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-800"
              >
                Open Voter Portal →
              </a>
            </div>
          </div>
        </section>
      </div>

      <footer className="mt-12 border-t border-slate-200 pt-5 text-xs text-slate-500">
        Bulgarian Distributed Zero-Trust E-Voting • Ballot Box Service (Port 3002)
      </footer>
    </main>
  );
}
