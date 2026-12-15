import Link from "next/link";
import { LogoutButton } from "@/components/LogoutButton";
import { getVoterSession } from "@/lib/session";

const NAV_ACTIONS = [
  {
    href: "/enroll",
    label: "Enroll Passkey",
    badge: "First-Time Setup",
    description:
      "Verify your Bulgarian EGN eligibility via one-time code and bind a biometric Passkey to your device.",
    accent: "border-emerald-200 hover:border-emerald-400 hover:bg-emerald-50/40",
    buttonStyle: "bg-emerald-700 text-white group-hover:bg-emerald-800",
  },
  {
    href: "/login",
    label: "Voter Login",
    badge: "Biometric Auth",
    description:
      "Authenticate with your enrolled WebAuthn Passkey to enter active elections with a 15-minute secure session.",
    accent: "border-sky-200 hover:border-sky-400 hover:bg-sky-50/40",
    buttonStyle: "bg-sky-700 text-white group-hover:bg-sky-800",
  },
  {
    href: "/results",
    label: "Public Results",
    badge: "Verifiable Tallies",
    description:
      "Inspect published election results, verify ballot receipt inclusion, and audit the SHA-256 event chain.",
    accent: "border-slate-200 hover:border-slate-400 hover:bg-slate-50",
    buttonStyle: "bg-slate-800 text-white group-hover:bg-slate-900",
  },
  {
    href: "/admin",
    label: "Admin Portal",
    badge: "Election Commission",
    description:
      "Manage election lifecycles, open or close voting windows, and execute post-close cryptographic tallying.",
    accent: "border-amber-200 hover:border-amber-400 hover:bg-amber-50/40",
    buttonStyle: "bg-amber-700 text-white group-hover:bg-amber-800",
  },
] as const;

export default async function HomePage() {
  const session = await getVoterSession();

  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col justify-between px-6 py-12">
      <div>
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-6">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-emerald-700">
              Republic of Bulgaria • National Electronic Voting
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
              WebAuthn Passkey Protected
            </span>
          )}
        </header>

        <section className="mt-8">
          <p className="max-w-3xl text-base leading-relaxed text-slate-600">
            Cryptographically verifiable, ballot-secret electronic voting
            supporting Presidential, Parliamentary, Referendum, and Local
            elections. Select an action below to enroll your Passkey, sign in to
            vote, review published results, or open the Election Commission
            portal.
          </p>

          <div className="mt-8 grid gap-5 sm:grid-cols-2">
            {NAV_ACTIONS.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className={`group flex flex-col justify-between rounded-2xl border bg-white p-6 shadow-xs transition ${item.accent}`}
              >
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
              </Link>
            ))}
          </div>
        </section>

        <section className="mt-10 grid gap-4 rounded-2xl border border-slate-200 bg-white p-6 sm:grid-cols-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Zero Plain-Text EGN Storage
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Bulgarian EGNs are validated for checksum and 18+ age strictly in
              memory, hashed with salted SHA-256, and immediately discarded.
            </p>
          </div>
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Phishing-Resistant Passkeys
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Hardware-backed FIDO2 / WebAuthn biometric authentication with
              monotonic signature counters and 15-minute HttpOnly sessions.
            </p>
          </div>
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Tamper-Evident Audit Trail
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Every authentication and election event is appended to a
              SHA-256 hash-chained log isolated from encrypted ballots.
            </p>
          </div>
        </section>
      </div>

      <footer className="mt-12 border-t border-slate-200 pt-5 text-xs text-slate-500">
        Bulgarian Multi-Election E-Voting System • Strict Ballot Secrecy &amp;
        Cryptographic Integrity
      </footer>
    </main>
  );
}
