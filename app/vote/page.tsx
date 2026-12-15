import Link from "next/link";
import { LogoutButton } from "@/components/LogoutButton";
import { prisma } from "@/lib/prisma";
import { requireVoterSession } from "@/lib/session";

export default async function VoterPortalPage() {
  // Protected route verified server-side via HttpOnly JWT session cookie
  const session = await requireVoterSession();

  const citizen = await prisma.citizenRegistry.findUnique({
    where: { id: session.citizen_id },
    select: {
      full_name: true,
      webauthn_credentials: {
        select: { id: true, counter: true },
      },
      voter_eligibility: {
        include: {
          election: {
            select: {
              id: true,
              title: true,
              election_type: true,
              election_date: true,
              status: true,
            },
          },
        },
        orderBy: {
          election: { election_date: "asc" },
        },
      },
    },
  });

  return (
    <main className="mx-auto max-w-4xl px-6 py-12">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-6">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-emerald-700">
            Authenticated Voter Session (15-Minute HttpOnly JWT)
          </p>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">
            Welcome, {citizen?.full_name ?? "Verified Voter"}
          </h1>
        </div>
        <div className="flex items-center gap-3">
          <Link
            href="/"
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-100"
          >
            Home
          </Link>
          <LogoutButton />
        </div>
      </div>

      <section className="mt-8 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-6">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-emerald-900">
          Passkey Session Verified
        </h2>
        <p className="mt-1 text-sm text-emerald-800">
          You are signed in with a cryptographic Passkey (
          {citizen?.webauthn_credentials.length ?? 0} credential
          {citizen?.webauthn_credentials.length === 1 ? "" : "s"} enrolled).
          Encrypted ballot casting will be unlocked in Phase 3.
        </p>
      </section>

      <section className="mt-8">
        <h2 className="text-lg font-semibold text-slate-900">
          Your Election Eligibility Roll
        </h2>
        <div className="mt-4 space-y-3">
          {citizen?.voter_eligibility.map((entry) => (
            <div
              key={entry.id}
              className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-5 shadow-2xs"
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
                    {entry.election.election_type}
                  </span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      entry.election.status === "ACTIVE"
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    {entry.election.status}
                  </span>
                </div>
                <h3 className="mt-2 text-base font-semibold text-slate-900">
                  {entry.election.title}
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  Election Date:{" "}
                  {entry.election.election_date.toISOString().slice(0, 10)}
                </p>
              </div>

              <div className="text-right text-xs font-semibold">
                {!entry.is_eligible ? (
                  <span className="rounded-lg bg-red-50 px-3 py-1.5 text-red-700">
                    Not Eligible
                  </span>
                ) : entry.has_voted ? (
                  <span className="rounded-lg bg-emerald-50 px-3 py-1.5 text-emerald-800">
                    Vote Recorded
                  </span>
                ) : (
                  <span className="rounded-lg bg-sky-50 px-3 py-1.5 text-sky-800">
                    Eligible — Ballot Ready (Phase 3)
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>
    </main>
  );
}
