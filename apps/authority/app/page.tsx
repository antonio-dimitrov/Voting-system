import Link from "next/link";
import { LogoutButton } from "@/components/LogoutButton";
import { getBallotBoxBaseUrl } from "@/lib/ballot-box-client";
import { getVoterSession } from "@/lib/session";

export default async function HomePage() {
  const session = await getVoterSession();
  const ballotBoxUrl = getBallotBoxBaseUrl();

  const navActions = [
    {
      href: "/enroll",
      external: false,
      label: "Issue Virtual ID Card",
      badge: "Authority • First-Time Setup",
      description:
        "Verify your Bulgarian EGN eligibility via one-time code to generate your ECDSA P-256 Virtual Smart Card with PIN1, PIN2, and PUK.",
      accent: "border-emerald-200 hover:border-emerald-400 hover:bg-emerald-50/40",
      buttonStyle: "bg-emerald-700 text-white group-hover:bg-emerald-800",
    },
    {
      href: "/login",
      external: false,
      label: "Card Tap & PIN1 Login",
      badge: "Authority • Smart Card Auth",
      description:
        "Tap your stored Virtual ID Card or import a .eid file and enter your 4-digit PIN1 for a 15-minute secure voting session.",
      accent: "border-sky-200 hover:border-sky-400 hover:bg-sky-50/40",
      buttonStyle: "bg-sky-700 text-white group-hover:bg-sky-800",
    },
    {
      href: `${ballotBoxUrl}/results`,
      external: true,
      label: "Public Results",
      badge: "Ballot Box • Port 3002",
      description:
        "Inspect published election results, verify your SHA-256 ballot receipt inclusion, and audit the hash-chained event log.",
      accent: "border-slate-200 hover:border-slate-400 hover:bg-slate-50",
      buttonStyle: "bg-slate-800 text-white group-hover:bg-slate-900",
    },
    {
      href: `${ballotBoxUrl}/decrees`,
      external: true,
      label: "Signed Decree Portal",
      badge: "Ballot Box • Port 3002",
      description:
        "Ingest cryptographically signed Presidential or CIK election decrees, generate offline RSA tally keys, and schedule elections.",
      accent: "border-amber-200 hover:border-amber-400 hover:bg-amber-50/40",
      buttonStyle: "bg-amber-700 text-white group-hover:bg-amber-800",
    },
  ] as const;

  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col justify-between px-6 py-12">
      <div>
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-6">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-emerald-700">
              Republic of Bulgaria • Voter Authority Service (Port 3000)
            </p>
            <h1 className="mt-1 text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">
              Multi-Election E-Voting Portal
            </h1>
          </div>

          {session ? (
            <div className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5">
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-600" />
              <span className="text-sm font-medium text-emerald-900">
                Voter Session Active
              </span>
              <Link
                href="/vote"
                className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-800"
              >
                Open Voter Portal
              </Link>
              <LogoutButton className="rounded-md border border-emerald-300 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-100" />
            </div>
          ) : (
            <span className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-600 shadow-2xs">
              <span className="h-2 w-2 rounded-full bg-emerald-600" />
              Zero-Trust Blind RSA Authority (RFC 9474)
            </span>
          )}
        </header>

        <section className="mt-8">
          <p className="max-w-3xl text-base leading-relaxed text-slate-600">
            This isolated Authority service verifies voter identity and issues
            RFC 9474 blind signatures (`RSABSSA-SHA384-PSS-Randomized`) without
            ever seeing your ballot token or vote choice. Encrypted ballots are
            routed from your browser with zero cookies through the Stateless
            Mix-Relay (port 3001) before shuffled batch delivery to the isolated
            Ballot Box service ({ballotBoxUrl}).
          </p>

          <div className="mt-8 grid gap-5 sm:grid-cols-2">
            {navActions.map((item) => {
              const cardContent = (
                <>
                  <div>
                    <span className="inline-block rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-slate-700">
                      {item.badge}
                    </span>
                    <h2 className="mt-3 text-xl font-semibold text-slate-900">
                      {item.label}
                    </h2>
                    <p className="mt-2 text-sm leading-relaxed text-slate-600">
                      {item.description}
                    </p>
                  </div>

                  <div className="mt-6">
                    <span
                      className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition ${item.buttonStyle}`}
                    >
                      {item.label}
                      <span aria-hidden="true">→</span>
                    </span>
                  </div>
                </>
              );

              if (item.external) {
                return (
                  <a
                    key={item.href}
                    href={item.href}
                    className={`group flex flex-col justify-between rounded-2xl border bg-white p-6 shadow-xs transition ${item.accent}`}
                  >
                    {cardContent}
                  </a>
                );
              }

              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`group flex flex-col justify-between rounded-2xl border bg-white p-6 shadow-xs transition ${item.accent}`}
                >
                  {cardContent}
                </Link>
              );
            })}
          </div>
        </section>

        <section className="mt-10 grid gap-4 rounded-2xl border border-slate-200 bg-white p-6 sm:grid-cols-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Physical DB Isolation
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Authority connects ONLY to{" "}
              <span className="font-mono">authority_db:5433</span> and has zero
              database access to <span className="font-mono">ballot_db:5434</span>.
            </p>
          </div>
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              RFC 9474 Blind Signatures
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Your browser blinds a random 32-byte token locally before signing;
              the Authority signs without ever seeing your unblinded token.
            </p>
          </div>
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Zero-Cookie Anonymous Cast
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Ballots are RSA-OAEP encrypted locally and submitted with{" "}
              <span className="font-mono">credentials: &apos;omit&apos;</span>{" "}
              through the Stateless Mix-Relay to the Ballot Box service.
            </p>
          </div>
        </section>
      </div>

      <footer className="mt-12 border-t border-slate-200 pt-5 text-xs text-slate-500">
        Bulgarian Distributed Zero-Trust E-Voting • Authority Service (Port 3000)
      </footer>
    </main>
  );
}
