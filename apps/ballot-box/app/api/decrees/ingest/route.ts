import { ElectionStatus } from "@prisma-ballot/client";
import {
  DEFAULT_THRESHOLD_K,
  DEFAULT_TOTAL_SHARES_N,
  encryptAndSplitElectionPrivateKey,
  generateElectionKeyPair,
} from "@evoting/shared-crypto/election-keys";
import { NextResponse } from "next/server";
import { appendAuditLogInTransaction, appendAuditLogLocked } from "@/lib/audit";
import { getAuthorityBaseUrl } from "@/lib/authority-key";
import {
  computeDecreeHash,
  validateDecreePayload,
  verifyDecreeSignature,
  type SignedDecreeEnvelope,
} from "@/lib/decrees";
import { computeEffectiveElectionStatus } from "@/lib/lifecycle";
import { prisma } from "@/lib/prisma";

const ROUTE_PATH = "/api/decrees/ingest";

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
  let body: Partial<SignedDecreeEnvelope>;
  try {
    body = (await request.json()) as Partial<SignedDecreeEnvelope>;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON decree envelope." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const authorityKeyId =
    typeof body.authorityKeyId === "string" ? body.authorityKeyId.trim() : "";
  const signature =
    typeof body.signature === "string" ? body.signature.trim() : "";

  if (!authorityKeyId || !signature || !body.payload) {
    return NextResponse.json(
      {
        error:
          "Signed decree envelope must include authorityKeyId, payload, and signature.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const validation = validateDecreePayload(body.payload);
  if (!validation.valid) {
    return NextResponse.json(
      { error: validation.error },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const sigCheck = verifyDecreeSignature({
    authorityKeyId,
    payload: body.payload,
    signature,
  });

  if (!sigCheck.valid) {
    await appendAuditLogLocked(prisma, {
      eventType: "DECREE_SIGNATURE_REJECTED",
      metadataJson: {
        route: ROUTE_PATH,
        authorityKeyId,
        decreeNumber: validation.normalized.decreeNumber,
        reason: sigCheck.reason ?? "INVALID_SIGNATURE",
      },
    });
    return NextResponse.json(
      {
        error:
          "Digital signature verification failed. Decree payload may have been tampered with or signed by an untrusted authority.",
        reason: sigCheck.reason,
      },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  const payload = validation.normalized;
  const decreeHash = computeDecreeHash(payload);

  const existing = await prisma.election.findFirst({
    where: {
      OR: [
        { decree_number: payload.decreeNumber },
        { decree_hash: decreeHash },
      ],
    },
    select: { id: true, decree_number: true },
  });

  if (existing) {
    return NextResponse.json(
      {
        error: `Decree ${payload.decreeNumber} has already been ingested.`,
        electionId: existing.id,
      },
      { status: 409, headers: { "Cache-Control": "no-store" } }
    );
  }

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
        title: payload.title,
        election_type: payload.electionType,
        max_selections: payload.maxSelections,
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
        decree_number: payload.decreeNumber,
        decree_hash: decreeHash,
        ballot_options: {
          create: payload.ballotOptions.map((opt) => ({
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
        decree_hash: true,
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
        decreeNumber: payload.decreeNumber,
        decreeHash,
        issuingAuthority: payload.issuingAuthority,
        authorityKeyId,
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

  // Notify isolated Authority service over HTTP to populate voter_eligibility in authority_db
  const eligibleCitizenCount = await syncEligibilityWithAuthority(created.id);

  const trusteeShares = encryptedKeyBundle.sharesHex.map((shareHex, index) => ({
    electionId: created.id,
    trusteeIndex: index + 1,
    shareHex,
    filename: `election_${created.id}_trustee_${index + 1}.share`,
  }));

  return NextResponse.json(
    {
      ingested: true,
      election: {
        id: created.id,
        title: created.title,
        electionType: created.election_type,
        maxSelections: created.max_selections,
        electionDate: created.election_date.toISOString().slice(0, 10),
        startTime: created.start_time.toISOString(),
        endTime: created.end_time.toISOString(),
        status: created.status,
        thresholdK: created.threshold_k,
        totalSharesN: created.total_shares_n,
        decreeNumber: created.decree_number,
        decreeHash: created.decree_hash,
        eligibleCitizenCount,
        ballotOptions: created.ballot_options.map((opt) => ({
          id: opt.id,
          optionNumber: opt.option_number,
          title: opt.title,
          subtitleOrParty: opt.subtitle_or_party,
          isNoneOfAbove: opt.is_none_of_above,
        })),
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
