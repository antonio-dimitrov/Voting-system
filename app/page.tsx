export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-4xl flex-col justify-center px-6 py-16">
      <div className="rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-widest text-emerald-700">
          Phase 1 Foundation Ready
        </p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight text-slate-900">
          Bulgarian Multi-Election E-Voting System
        </h1>
        <p className="mt-4 text-base leading-relaxed text-slate-600">
          Core database schema, strict ballot-secrecy isolation, Bulgarian EGN
          validation, election cryptography primitives, and tamper-evident
          hash-chained audit logging have been initialized.
        </p>
        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-slate-100 bg-slate-50 p-4">
            <h2 className="text-sm font-semibold text-slate-900">
              7-Table Isolated Schema
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              Strict zero-link separation between voter identity tables and
              encrypted ballots.
            </p>
          </div>
          <div className="rounded-xl border border-slate-100 bg-slate-50 p-4">
            <h2 className="text-sm font-semibold text-slate-900">
              Strict EGN Verification
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              In-memory checksum, century offset, 18+ age check, and salted
              SHA-256 hashing.
            </p>
          </div>
        </div>
      </div>
    </main>
  );
}
