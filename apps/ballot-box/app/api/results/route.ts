import { ElectionStatus } from "@prisma-ballot/client";
import { NextResponse } from "next/server";
import { verifyAuditChain } from "@/lib/audit";
import { getAuthorityBaseUrl } from "@/lib/authority-key";
import {
  computeEffectiveElectionStatus,
  syncElectionLifecycles,
} from "@/lib/lifecycle";
import { prisma } from "@/lib/prisma";

interface AuthorityTurnoutStats {
  eligibleCount: number;
  votedCount: number;
}

async function fetchAggregateTurnoutStats(): Promise<
  Record<string, AuthorityTurnoutStats>
> {
  try {
    const res = await fetch(`${getAuthorityBaseUrl()}/api/eligibility/stats`, {
      method: "GET",
      cache: "no-store",
    });
    if (!res.ok) {
      return {};
    }
    const data = (await res.json()) as {
      statsByElectionId?: Record<string, AuthorityTurnoutStats>;
    };
    return data.statsByElectionId ?? {};
  } catch {
    return {};
  }
}

export async function GET() {
  const now = new Date();
  await syncElectionLifecycles(prisma, now);

  const [elections, auditRows, turnoutByElection] = await Promise.all([
    prisma.election.findMany({
      orderBy: [{ start_time: "desc" }],
      select: {
        id: true,
        title: true,
        election_type: true,
        max_selections: true,
        election_date: true,
        start_time: true,
        end_time: true,
        status: true,
        threshold_k: true,
        total_shares_n: true,
        decree_number: true,
        published_at: true,
        total_tallied_ballots: true,
        invalid_ballots_count: true,
        audit_chain_verified: true,
        ballot_options: {
          orderBy: { option_number: "asc" },
          select: {
            id: true,
            option_number: true,
            title: true,
            subtitle_or_party: true,
            is_none_of_above: true,
            certified_vote_count: true,
          },
        },
        _count: {
          select: {
            ballot_box: true,
          },
        },
      },
    }),
    prisma.auditLog.findMany({
      orderBy: { id: "asc" },
      select: {
        id: true,
        election_id: true,
        event_type: true,
        metadata_json: true,
        prev_row_hash: true,
        row_hash: true,
        created_at: true,
      },
    }),
    fetchAggregateTurnoutStats(),
  ]);

  const auditChainCheck = verifyAuditChain(auditRows);
  const latestAuditRow =
    auditRows.length > 0 ? auditRows[auditRows.length - 1] : null;

  const electionSummaries = elections.map((election) => {
    const effectiveStatus = computeEffectiveElectionStatus(election, now);
    const stats = turnoutByElection[election.id];
    const eligibleCount = stats?.eligibleCount ?? 0;
    const votedCount = stats?.votedCount ?? election._count.ballot_box;
    const turnoutPercent =
      eligibleCount > 0
        ? Math.round((votedCount / eligibleCount) * 1000) / 10
        : 0;

    const isPublished = effectiveStatus === ElectionStatus.PUBLISHED;
    const totalTallied = election.total_tallied_ballots ?? 0;

    return {
      id: election.id,
      title: election.title,
      electionType: election.election_type,
      maxSelections: election.max_selections,
      electionDate: election.election_date.toISOString().slice(0, 10),
      startTime: election.start_time.toISOString(),
      endTime: election.end_time.toISOString(),
      status: effectiveStatus,
      thresholdK: election.threshold_k,
      totalSharesN: election.total_shares_n,
      decreeNumber: election.decree_number,
      publishedAt: election.published_at
        ? election.published_at.toISOString()
        : null,
      turnout: {
        eligibleCount,
        votedCount,
        ballotBoxCount: election._count.ballot_box,
        turnoutPercent,
      },
      // Core Security Invariant #5: Never expose option counts until PUBLISHED
      tally: isPublished
        ? {
            totalTalliedBallots: totalTallied,
            invalidBallotsCount: election.invalid_ballots_count ?? 0,
            auditChainVerified: election.audit_chain_verified,
            options: election.ballot_options.map((opt) => {
              const count = opt.certified_vote_count ?? 0;
              const votePercent =
                totalTallied > 0
                  ? Math.round((count / totalTallied) * 1000) / 10
                  : 0;
              return {
                id: opt.id,
                optionNumber: opt.option_number,
                title: opt.title,
                subtitleOrParty: opt.subtitle_or_party,
                isNoneOfAbove: opt.is_none_of_above,
                certifiedVoteCount: count,
                votePercent,
              };
            }),
          }
        : null,
      optionsPreview: election.ballot_options.map((opt) => ({
        id: opt.id,
        optionNumber: opt.option_number,
        title: opt.title,
        subtitleOrParty: opt.subtitle_or_party,
        isNoneOfAbove: opt.is_none_of_above,
      })),
    };
  });

  return NextResponse.json(
    {
      serverTime: now.toISOString(),
      auditChain: {
        valid: auditChainCheck.valid,
        totalEvents: auditRows.length,
        latestRowHash: latestAuditRow?.row_hash ?? null,
        brokenAtId: auditChainCheck.brokenAtId?.toString() ?? null,
        reason: auditChainCheck.reason ?? null,
      },
      elections: electionSummaries,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
