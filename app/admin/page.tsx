import Link from "next/link";

export default function AdminPortalPage() {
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
        <p className="text-xs font-semibold uppercase tracking-widest text-amber-700">
          Election Commission Administration
        </p>
        <h1 className="mt-1 text-2xl font-bold text-slate-900">
          Admin Portal
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-slate-600">
          Election lifecycle management (SETUP → ACTIVE → CLOSED → PUBLISHED),
          key decryption, and tally publication controls will be implemented in
          the Admin &amp; Tallying phase.
        </p>
      </div>
    </main>
  );
}
