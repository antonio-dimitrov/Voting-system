import Link from "next/link";

export default function PublicResultsPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center px-6 py-12">
      <div className="mb-6">
        <Link
          href="/"
          className="text-sm font-medium text-slate-600 transition hover:text-slate-900"
        >
          ← Back to Home
        </Link>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-widest text-slate-600">
          Public Verification &amp; Results
        </p>
        <h1 className="mt-1 text-2xl font-bold text-slate-900">
          Public Election Results
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-slate-600">
          Per Core Security Invariant #5 (Zero Interim Tally Leakage), per-option
          vote counts remain encrypted and hidden while elections are{" "}
          <span className="font-semibold text-slate-800">ACTIVE</span>.
          Published tallies, receipt inclusion verification, and public audit
          chain verification will be enabled once elections are closed and
          tallied in upcoming phases.
        </p>
      </div>
    </main>
  );
}
