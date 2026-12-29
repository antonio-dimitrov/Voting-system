import { AdminLoginForm } from "@/components/AdminLoginForm";
import {
  AdminPortalClient,
  type AdminElectionSummary,
} from "@/components/AdminPortalClient";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import {
  computeEffectiveElectionStatus,
  syncElectionLifecycles,
} from "@/lib/lifecycle";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const authenticated = await isAdminAuthenticated();

  if (!authenticated) {
    return <AdminLoginForm />;
  }

  const now = new Date();
  await syncElectionLifecycles(prisma, now);

  const elections = await prisma.election.findMany({
    orderBy: { start_time: "desc" },
    select: {
      id: true,
      title: true,
      election_type: true,
      start_time: true,
      end_time: true,
      status: true,
      threshold_k: true,
      total_shares_n: true,
    },
  });

  const initialElections: AdminElectionSummary[] = elections.map((e) => ({
    id: e.id,
    title: e.title,
    electionType: e.election_type,
    startTime: e.start_time.toISOString(),
    endTime: e.end_time.toISOString(),
    status: computeEffectiveElectionStatus(e, now),
    thresholdK: e.threshold_k,
    totalSharesN: e.total_shares_n,
  }));

  return <AdminPortalClient initialElections={initialElections} />;
}
