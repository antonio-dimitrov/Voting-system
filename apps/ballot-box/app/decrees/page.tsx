import Link from "next/link";
import {
  DecreePortalClient,
  type ExistingDecreeElectionView,
} from "@/components/DecreePortalClient";
import { getAuthorityBaseUrl } from "@/lib/authority-key";
import { isTestDecreeSignerEnabled } from "@/lib/decrees";
import {
  computeEffectiveElectionStatus,
  syncElectionLifecycles,
} from "@/lib/lifecycle";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export default async function DecreesPortalPage() {
  const now = new Date();
  await syncElectionLifecycles(prisma, now);
  const authorityUrl = getAuthorityBaseUrl();

  const elections = await prisma.election.findMany({
    orderBy: { start_time: "desc" },
    select: {
      id: true,
      title: true,
      election_type: true,
      election_date: true,
      start_time: true,
      end_time: true,
      status: true,
      decree_number: true,
      _count: {
        select: {
          ballot_options: true,
        },
      },
    },
  });

  const initialElections: ExistingDecreeElectionView[] = elections.map((e) => ({
    id: e.id,
    title: e.title,
    electionType: e.election_type,
    electionDate: e.election_date.toISOString().slice(0, 10),
    startTime: e.start_time.toISOString(),
    endTime: e.end_time.toISOString(),
    status: computeEffectiveElectionStatus(e, now),
    decreeNumber: e.decree_number,
    optionCount: e._count.ballot_options,
  }));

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
          <a
            href={`${authorityUrl}/vote`}
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            Voter Portal (Port 3000)
          </a>
          <Link
            href="/results"
            className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800"
          >
            Public Results Board →
          </Link>
        </div>
      </div>

      <header className="border-b border-slate-200 pb-6">
        <p className="text-xs font-semibold uppercase tracking-widest text-amber-700">
          Zero-Admin Cryptographic Decree Ingestion (Ballot Box Service)
        </p>
        <h1 className="mt-1 text-3xl font-bold tracking-tight text-slate-900">
          Signed Presidential &amp; CIK Decree Portal
        </h1>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-slate-600">
          There is no manual admin dashboard. New elections enter the system
          solely through digitally signed Presidential or Central Electoral
          Commission (CIK) decrees. Lifecycle transitions (
          <span className="font-mono font-semibold">
            SETUP → ACTIVE → CLOSED
          </span>
          ) are enforced automatically by server timestamps, and each
          election&apos;s RSA-2048 private key is downloaded directly for offline
          custody and never persisted on the server.
        </p>
      </header>

      <DecreePortalClient
        initialElections={initialElections}
        testSignerEnabled={isTestDecreeSignerEnabled()}
      />
    </main>
  );
}
