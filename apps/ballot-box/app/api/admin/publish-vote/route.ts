import { ElectionStatus, ElectionType } from "@prisma-ballot/client";
import {
  DEFAULT_THRESHOLD_K,
  DEFAULT_TOTAL_SHARES_N,
  encryptAndSplitElectionPrivateKey,
  generateElectionKeyPair,
} from "@evoting/shared-crypto/election-keys";
import { NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { appendAuditLogInTransaction } from "@/lib/audit";
import { getAuthorityBaseUrl } from "@/lib/authority-key";
import {
  computeDecreeHash,
  validateDecreePayload,
} from "@/lib/decrees";
import { computeEffectiveElectionStatus } from "@/lib/lifecycle";
import { prisma } from "@/lib/prisma";

const ROUTE_PATH = "/api/admin/publish-vote";

function generateVoteReference(): string {
  const year = new Date().getUTCFullYear();
  const suffix = Math.floor(100000 + Math.random() * 900000);
  return `VOTE-${year}-${suffix}`;
}

async function syncEligibilityWithAuthority(
  electionId: string
): Promise<number> {
  try {
    const url = `${getAuthorityBaseUrl()}/api/eligibility/sync-election`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (process.env.INTERNAL_SYNC_SECRET) {
      headers["x-internal-sync-secret"] = process.env.INTERNAL_SYNC_SECRET;
    }

    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ electionId }),
      cache: "no-store",
    });

    if (!res.ok) {
      return 0;
    }

    const data = (await res.json()) as { eligibleCitizenCount?: number };
    return typeof data.eligibleCitizenCount === "number"
      ? data.eligibleCitizenCount
      : 0;
  } catch {
    return 0;
  }
}

export async function POST(request: Request) {
  if (!(await isAdminAuthenticated())) {
    return NextResponse.json(
      { error: "Unauthorized." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  let body: {
    electionType?: unknown;
    title?: unknown;
    startTime?: unknown;
    endTime?: unknown;
    candidates?: unknown;
  };

  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { error: "Invalid request payload." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const rawType =
    typeof body.electionType === "string"
      ? body.electionType.trim().toUpperCase()
      : "";
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const startTimeRaw =
    typeof body.startTime === "string" ? body.startTime.trim() : "";
  const endTimeRaw =
    typeof body.endTime === "string" ? body.endTime.trim() : "";
  const rawCandidates = Array.isArray(body.candidates) ? body.candidates : [];

  const cleanedCandidates: Array<{
    title: string;
    subtitleOrParty: string | null;
  }> = [];

  for (const item of rawCandidates) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as { title?: unknown; subtitleOrParty?: unknown };
    const candidateTitle =
      typeof obj.title === "string" ? obj.title.trim() : "";
    if (!candidateTitle) continue;
    if (candidateTitle.toLowerCase() === "none of the above") continue;
    const subtitle =
      typeof obj.subtitleOrParty === "string" &&
      obj.subtitleOrParty.trim().length > 0
        ? obj.subtitleOrParty.trim()
        : null;
    cleanedCandidates.push({
      title: candidateTitle,
      subtitleOrParty: subtitle,
    });
  }

  if (cleanedCandidates.length < 1) {
    return NextResponse.json(
      { error: "Add at least one candidate or option." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const startDate = new Date(startTimeRaw);
  const endDate = new Date(endTimeRaw);
  if (
    !startTimeRaw ||
    Number.isNaN(startDate.getTime()) ||
    !endTimeRaw ||
    Number.isNaN(endDate.getTime())
  ) {
    return NextResponse.json(
      { error: "Enter valid start and end dates." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  // Automatically append "None of the Above" at the end
  const ballotOptions = [
    ...cleanedCandidates.map((c, idx) => ({
      optionNumber: idx + 1,
      title: c.title,
      subtitleOrParty: c.subtitleOrParty,
      isNoneOfAbove: false,
    })),
    {
      optionNumber: cleanedCandidates.length + 1,
      title: "None of the Above",
      subtitleOrParty: null,
      isNoneOfAbove: true,
    },
  ];

  const payload = {
    decreeNumber: generateVoteReference(),
    issuingAuthority: "CENTRAL_ELECTORAL_COMMISSION_CIK" as const,
    issuedAt: new Date().toISOString(),
    title,
    electionType: rawType as ElectionType,
    maxSelections: 1,
    electionDate: startDate.toISOString().slice(0, 10),
    startTime: startDate.toISOString(),
    endTime: endDate.toISOString(),
    ballotOptions,
  };

  const validation = validateDecreePayload(payload);
  if (!validation.valid) {
    return NextResponse.json(
      { error: validation.error },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const normalized = validation.normalized;
  const decreeHash = computeDecreeHash(normalized);

  const { publicKeyPem, privateKeyPem } = generateElectionKeyPair();
  const encryptedKeyBundle = await encryptAndSplitElectionPrivateKey(
    privateKeyPem,
    DEFAULT_TOTAL_SHARES_N,
    DEFAULT_THRESHOLD_K
  );

  const now = new Date();
  const initialStatus = computeEffectiveElectionStatus(
    {
      status: ElectionStatus.SETUP,
      start_time: validation.startTimeDate,
      end_time: validation.endTimeDate,
    },
    now
  );

  const created = await prisma.$transaction(async (tx) => {
    const election = await tx.election.create({
      data: {
        title: normalized.title,
        election_type: normalized.electionType,
        max_selections: normalized.maxSelections,
        election_date: validation.electionDateObj,
        start_time: validation.startTimeDate,
        end_time: validation.endTimeDate,
        status: initialStatus,
        public_key_pem: publicKeyPem,
        encrypted_private_key: encryptedKeyBundle.encryptedPrivateKey,
        key_iv: encryptedKeyBundle.keyIv,
        key_auth_tag: encryptedKeyBundle.keyAuthTag,
        threshold_k: encryptedKeyBundle.thresholdK,
        total_shares_n: encryptedKeyBundle.totalSharesN,
        decree_number: normalized.decreeNumber,
        decree_hash: decreeHash,
        ballot_options: {
          create: normalized.ballotOptions.map((opt) => ({
            option_number: opt.optionNumber,
            title: opt.title,
            subtitle_or_party: opt.subtitleOrParty ?? null,
            is_none_of_above: Boolean(opt.isNoneOfAbove),
          })),
        },
      },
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
        ballot_options: {
          orderBy: { option_number: "asc" },
          select: {
            id: true,
            option_number: true,
            title: true,
            subtitle_or_party: true,
            is_none_of_above: true,
          },
        },
      },
    });

    await appendAuditLogInTransaction(tx, {
      electionId: election.id,
      eventType: "DECREE_INGESTED",
      metadataJson: {
        route: ROUTE_PATH,
        decreeNumber: normalized.decreeNumber,
        decreeHash,
        issuingAuthority: normalized.issuingAuthority,
        authorityKeyId: "ADMIN-PORTAL",
        electionTitle: election.title,
        electionType: election.election_type,
        initialStatus: election.status,
        optionCount: election.ballot_options.length,
        thresholdK: encryptedKeyBundle.thresholdK,
        totalSharesN: encryptedKeyBundle.totalSharesN,
      },
    });

    return election;
  });

  const eligibleCitizenCount = await syncEligibilityWithAuthority(created.id);

  const trusteeShares = encryptedKeyBundle.sharesHex.map((shareHex, index) => ({
    electionId: created.id,
    trusteeIndex: index + 1,
    shareHex,
    filename: `election_${created.id}_trustee_${index + 1}.share`,
  }));

  return NextResponse.json(
    {
      published: true,
      election: {
        id: created.id,
        title: created.title,
        electionType: created.election_type,
        startTime: created.start_time.toISOString(),
        endTime: created.end_time.toISOString(),
        status: created.status,
        thresholdK: created.threshold_k,
        totalSharesN: created.total_shares_n,
        eligibleCitizenCount,
        optionCount: created.ballot_options.length,
      },
      threshold: {
        k: encryptedKeyBundle.thresholdK,
        n: encryptedKeyBundle.totalSharesN,
      },
      trusteeShares,
    },
    { status: 201, headers: { "Cache-Control": "no-store" } }
  );
}
