import { ElectionStatus, type PrismaClient } from "@prisma-ballot/client";
import { appendAuditLogInTransaction } from "./audit";

export interface LifecycleElectionInput {
  status: ElectionStatus | string;
  start_time: Date;
  end_time: Date;
}

/**
 * Pure deterministic time-driven election lifecycle resolver (Zero-Admin Engine):
 * - PUBLISHED: terminal certified state (never reverted)
 * - SETUP: now < start_time
 * - ACTIVE: start_time <= now <= end_time
 * - CLOSED: now > end_time (awaiting offline private-key tally)
 */
export function computeEffectiveElectionStatus(
  election: LifecycleElectionInput,
  now: Date = new Date()
): ElectionStatus {
  if (election.status === ElectionStatus.PUBLISHED) {
    return ElectionStatus.PUBLISHED;
  }

  const nowMs = now.getTime();
  const startMs = election.start_time.getTime();
  const endMs = election.end_time.getTime();

  if (nowMs < startMs) {
    return ElectionStatus.SETUP;
  }

  if (nowMs <= endMs) {
    return ElectionStatus.ACTIVE;
  }

  return ElectionStatus.CLOSED;
}

function getTransitionEventType(nextStatus: ElectionStatus): string | null {
  switch (nextStatus) {
    case ElectionStatus.ACTIVE:
      return "ELECTION_AUTO_OPENED";
    case ElectionStatus.CLOSED:
      return "ELECTION_AUTO_CLOSED";
    case ElectionStatus.SETUP:
      return "ELECTION_STATUS_SYNCED";
    default:
      return null;
  }
}

/**
 * Synchronizes a single non-PUBLISHED election's persisted `status` to match
 * the server clock (`start_time` / `end_time`), recording any automatic
 * transition in the tamper-evident `audit_logs` chain.
 */
export async function syncSingleElectionLifecycle(
  db: PrismaClient,
  electionId: string,
  now: Date = new Date()
): Promise<ElectionStatus | null> {
  const election = await db.election.findUnique({
    where: { id: electionId },
    select: {
      id: true,
      title: true,
      status: true,
      start_time: true,
      end_time: true,
    },
  });

  if (!election) {
    return null;
  }

  const targetStatus = computeEffectiveElectionStatus(election, now);
  if (election.status === targetStatus) {
    return targetStatus;
  }

  await db.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<
      Array<{ id: string; status: ElectionStatus; start_time: Date; end_time: Date }>
    >`
      SELECT id, status, start_time, end_time
      FROM elections
      WHERE id = ${electionId}::uuid
      FOR UPDATE
    `;

    const current = locked[0];
    if (!current || current.status === ElectionStatus.PUBLISHED) {
      return;
    }

    const effectiveNow = computeEffectiveElectionStatus(current, now);
    if (current.status === effectiveNow) {
      return;
    }

    await tx.election.update({
      where: { id: current.id },
      data: { status: effectiveNow },
    });

    const eventType = getTransitionEventType(effectiveNow);
    if (eventType) {
      await appendAuditLogInTransaction(tx, {
        electionId: current.id,
        eventType,
        metadataJson: {
          previousStatus: current.status,
          newStatus: effectiveNow,
          syncedAt: now.toISOString(),
        },
      });
    }
  });

  return targetStatus;
}

/**
 * Synchronizes all non-PUBLISHED elections whose persisted `status` lags behind
 * server timestamps (`SETUP` -> `ACTIVE` -> `CLOSED`), writing hash-chained
 * `audit_logs` entries for every automatic transition.
 */
export async function syncElectionLifecycles(
  db: PrismaClient,
  now: Date = new Date()
): Promise<number> {
  const pendingElections = await db.election.findMany({
    where: {
      status: {
        not: ElectionStatus.PUBLISHED,
      },
    },
    select: {
      id: true,
      status: true,
      start_time: true,
      end_time: true,
    },
  });

  let transitions = 0;
  for (const election of pendingElections) {
    const effective = computeEffectiveElectionStatus(election, now);
    if (effective !== election.status) {
      await syncSingleElectionLifecycle(db, election.id, now);
      transitions += 1;
    }
  }

  return transitions;
}
