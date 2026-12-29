import crypto from "node:crypto";
import { ElectionStatus } from "@prisma-ballot/client";
import {
  reconstructAndDecryptElectionPrivateKey,
  type TrusteeSharePayload,
} from "@evoting/shared-crypto/election-keys";
import { NextResponse } from "next/server";
import {
  appendAuditLogInTransaction,
  appendAuditLogLocked,
  verifyAuditChain,
} from "@/lib/audit";
import {
  computeEffectiveElectionStatus,
  syncSingleElectionLifecycle,
} from "@/lib/lifecycle";
import { prisma } from "@/lib/prisma";
import { isValidUuid } from "@/lib/voting";

const ROUTE_PATH = "/api/elections/[id]/tally";
const HEX_REGEX = /^[0-9a-f]+$/i;
const INVALID_SHARES_ERROR = "Invalid or mismatched trustee shares.";

interface RawShareCandidate {
  electionId?: unknown;
  trusteeIndex?: unknown;
  shareHex?: unknown;
}

function parseShareObject(raw: unknown): RawShareCandidate | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  return raw as RawShareCandidate;
}

async function extractTrusteeShares(
  request: Request
): Promise<RawShareCandidate[] | null> {
  const contentType = request.headers.get("content-type") ?? "";

  if (contentType.includes("multipart/form-data")) {
    try {
      const formData = await request.formData();
      const entries = [
        ...formData.getAll("shares"),
        ...formData.getAll("files"),
        ...formData.getAll("file"),
      ];

      if (entries.length === 0) {
        return null;
      }

      const parsedShares: RawShareCandidate[] = [];
      for (const entry of entries) {
        let text: string;
        if (entry && typeof entry === "object" && "text" in entry) {
          text = (await (entry as File).text()).trim();
        } else if (typeof entry === "string") {
          text = entry.trim();
        } else {
          return null;
        }
        const parsed = parseShareObject(JSON.parse(text));
        if (!parsed) {
          return null;
        }
        parsedShares.push(parsed);
      }
      return parsedShares;
    } catch {
      return null;
    }
  }

  try {
    const body = (await request.json()) as { shares?: unknown };
    if (!Array.isArray(body.shares)) {
      return null;
    }
    const parsedShares: RawShareCandidate[] = [];
    for (const item of body.shares) {
      const parsed = parseShareObject(item);
      if (!parsed) {
        return null;
      }
      parsedShares.push(parsed);
    }
    return parsedShares;
  } catch {
    return null;
  }
}

function normalizePem(pem: string): string {
  return pem.replace(/\r\n/g, "\n").trim();
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id: electionId } = await context.params;
  if (!isValidUuid(electionId)) {
    return NextResponse.json(
      { error: "Invalid election identifier." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const rawShares = await extractTrusteeShares(request);
  if (!rawShares || rawShares.length === 0) {
    return NextResponse.json(
      { error: "Please upload valid trustee .share JSON files." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const now = new Date();
  await syncSingleElectionLifecycle(prisma, electionId, now);

  const election = await prisma.election.findUnique({
    where: { id: electionId },
    select: {
      id: true,
      title: true,
      status: true,
      start_time: true,
      end_time: true,
      public_key_pem: true,
      encrypted_private_key: true,
      key_iv: true,
      key_auth_tag: true,
      threshold_k: true,
      total_shares_n: true,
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

  if (!election) {
    return NextResponse.json(
      { error: "Election not found." },
      { status: 404, headers: { "Cache-Control": "no-store" } }
    );
  }

  const effectiveStatus = computeEffectiveElectionStatus(election, now);

  if (effectiveStatus === ElectionStatus.PUBLISHED) {
    return NextResponse.json(
      { error: "This election has already been tallied and published." },
      { status: 409, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (effectiveStatus !== ElectionStatus.CLOSED) {
    return NextResponse.json(
      {
        error: `Tallying is strictly prohibited while election is ${effectiveStatus}. Wait until the voting window closes at ${election.end_time.toISOString()}.`,
      },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (
    !election.encrypted_private_key ||
    !election.key_iv ||
    !election.key_auth_tag
  ) {
    return NextResponse.json(
      {
        error:
          "This election does not have an encrypted threshold-protected private key configured.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  // Validate and deduplicate trustee shares
  const seenIndices = new Set<number>();
  const seenHex = new Set<string>();
  const distinctShares: TrusteeSharePayload[] = [];

  for (const raw of rawShares) {
    const shareElectionId =
      typeof raw.electionId === "string" ? raw.electionId.trim() : "";
    if (shareElectionId !== election.id) {
      return NextResponse.json(
        {
          error:
            "Invalid or mismatched trustee shares: share belongs to a different election.",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const trusteeIndex =
      typeof raw.trusteeIndex === "number"
        ? raw.trusteeIndex
        : Number(raw.trusteeIndex);
    const shareHex =
      typeof raw.shareHex === "string" ? raw.shareHex.trim().toLowerCase() : "";

    if (
      !Number.isInteger(trusteeIndex) ||
      trusteeIndex < 1 ||
      trusteeIndex > election.total_shares_n ||
      shareHex.length === 0 ||
      shareHex.length % 2 !== 0 ||
      !HEX_REGEX.test(shareHex)
    ) {
      return NextResponse.json(
        { error: INVALID_SHARES_ERROR },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    if (seenIndices.has(trusteeIndex) || seenHex.has(shareHex)) {
      continue;
    }

    seenIndices.add(trusteeIndex);
    seenHex.add(shareHex);
    distinctShares.push({
      electionId: shareElectionId,
      trusteeIndex,
      shareHex,
    });
  }

  if (distinctShares.length < election.threshold_k) {
    return NextResponse.json(
      {
        error: `At least ${election.threshold_k} distinct trustee shares are required (received ${distinctShares.length}).`,
      },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const trusteeIndicesUsed = distinctShares
    .map((s) => s.trusteeIndex)
    .sort((a, b) => a - b);

  // Reconstruct AES-256-GCM key and decrypt RSA private key strictly in RAM
  let privateKeyBuffer: Buffer | null = null;
  let validBallots = 0;
  let invalidBallots = 0;
  let encryptedBallotCount = 0;
  let allAuditRowsCount = 0;
  let latestVerifiedAuditHash: string | null = null;
  const countsByOptionId = new Map<string, number>();

  for (const opt of election.ballot_options) {
    countsByOptionId.set(opt.id, 0);
  }

  try {
    try {
      privateKeyBuffer = await reconstructAndDecryptElectionPrivateKey({
        encryptedPrivateKey: election.encrypted_private_key,
        keyIv: election.key_iv,
        keyAuthTag: election.key_auth_tag,
        sharesHex: distinctShares.map((s) => s.shareHex),
      });
    } catch {
      await appendAuditLogLocked(prisma, {
        electionId: election.id,
        eventType: "TALLY_SHARE_UNLOCK_FAILED",
        metadataJson: {
          route: ROUTE_PATH,
          sharesProvidedCount: distinctShares.length,
          trusteeIndices: trusteeIndicesUsed,
          reason: "AES_GCM_AUTH_OR_SHARE_RECONSTRUCTION_FAILED",
        },
      });
      return NextResponse.json(
        { error: INVALID_SHARES_ERROR },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    let privateKeyObject: crypto.KeyObject;
    let derivedPublicKeyPem: string;
    try {
      privateKeyObject = crypto.createPrivateKey({
        key: privateKeyBuffer,
        format: "pem",
      });
      if (privateKeyObject.asymmetricKeyType !== "rsa") {
        throw new Error("Expected an RSA private key.");
      }
      derivedPublicKeyPem = crypto
        .createPublicKey(privateKeyObject)
        .export({ type: "spki", format: "pem" })
        .toString();
    } catch {
      await appendAuditLogLocked(prisma, {
        electionId: election.id,
        eventType: "TALLY_SHARE_UNLOCK_FAILED",
        metadataJson: {
          route: ROUTE_PATH,
          sharesProvidedCount: distinctShares.length,
          trusteeIndices: trusteeIndicesUsed,
          reason: "DECRYPTED_KEY_INVALID_RSA_PEM",
        },
      });
      return NextResponse.json(
        { error: INVALID_SHARES_ERROR },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    if (
      normalizePem(derivedPublicKeyPem) !== normalizePem(election.public_key_pem)
    ) {
      await appendAuditLogLocked(prisma, {
        electionId: election.id,
        eventType: "TALLY_KEY_MISMATCH",
        metadataJson: {
          route: ROUTE_PATH,
          reason: "RECONSTRUCTED_KEY_DOES_NOT_MATCH_ELECTION_PUBLIC_KEY",
          sharesProvidedCount: distinctShares.length,
          trusteeIndices: trusteeIndicesUsed,
        },
      });
      return NextResponse.json(
        { error: INVALID_SHARES_ERROR },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const allAuditRows = await prisma.auditLog.findMany({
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
    });

    const chainCheck = verifyAuditChain(allAuditRows);
    if (!chainCheck.valid) {
      return NextResponse.json(
        {
          error: `Tamper-evident audit log verification failed at entry #${chainCheck.brokenAtId?.toString() ?? "unknown"}: ${chainCheck.reason ?? "Hash mismatch."}`,
          auditChainValid: false,
        },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      );
    }

    allAuditRowsCount = allAuditRows.length;
    latestVerifiedAuditHash =
      allAuditRows.length > 0
        ? allAuditRows[allAuditRows.length - 1].row_hash
        : null;

    const encryptedBallots = await prisma.ballotBox.findMany({
      where: { election_id: election.id },
      select: {
        id: true,
        encrypted_vote: true,
      },
    });
    encryptedBallotCount = encryptedBallots.length;

    for (const row of encryptedBallots) {
      try {
        const plaintext = crypto
          .privateDecrypt(
            {
              key: privateKeyObject,
              padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
              oaepHash: "sha256",
            },
            Buffer.from(row.encrypted_vote, "base64")
          )
          .toString("utf8");

        const parsed = JSON.parse(plaintext) as {
          optionId?: unknown;
          nonce?: unknown;
        };

        if (
          typeof parsed.optionId === "string" &&
          typeof parsed.nonce === "string" &&
          parsed.nonce.length > 0 &&
          countsByOptionId.has(parsed.optionId)
        ) {
          countsByOptionId.set(
            parsed.optionId,
            (countsByOptionId.get(parsed.optionId) ?? 0) + 1
          );
          validBallots += 1;
        } else {
          invalidBallots += 1;
        }
      } catch {
        invalidBallots += 1;
      }
    }
  } finally {
    if (privateKeyBuffer) {
      privateKeyBuffer.fill(0);
    }
  }

  const txResult = await prisma.$transaction<
    { kind: "ALREADY_PUBLISHED" } | { kind: "PUBLISHED" }
  >(async (tx) => {
    const locked = await tx.$queryRaw<
      Array<{ id: string; status: ElectionStatus }>
    >`
      SELECT id, status
      FROM elections
      WHERE id = ${election.id}::uuid
      FOR UPDATE
    `;

    if (locked[0]?.status === ElectionStatus.PUBLISHED) {
      return { kind: "ALREADY_PUBLISHED" };
    }

    for (const opt of election.ballot_options) {
      await tx.ballotOption.update({
        where: { id: opt.id },
        data: {
          certified_vote_count: countsByOptionId.get(opt.id) ?? 0,
        },
      });
    }

    await tx.election.update({
      where: { id: election.id },
      data: {
        status: ElectionStatus.PUBLISHED,
        published_at: now,
        total_tallied_ballots: validBallots,
        invalid_ballots_count: invalidBallots,
        audit_chain_verified: true,
        certified_audit_head_hash: latestVerifiedAuditHash,
      },
    });

    await appendAuditLogInTransaction(tx, {
      electionId: election.id,
      eventType: "TALLY_PUBLISHED",
      metadataJson: {
        route: ROUTE_PATH,
        totalEncryptedBallots: encryptedBallotCount,
        validBallots,
        invalidBallots,
        auditChainRowsVerified: allAuditRowsCount,
        auditChainValid: true,
        publishedAt: now.toISOString(),
        thresholdK: election.threshold_k,
        totalSharesN: election.total_shares_n,
        sharesUsedCount: distinctShares.length,
        trusteeIndicesUsed,
      },
    });

    return { kind: "PUBLISHED" };
  });

  if (txResult.kind === "ALREADY_PUBLISHED") {
    return NextResponse.json(
      { error: "This election has already been tallied and published." },
      { status: 409, headers: { "Cache-Control": "no-store" } }
    );
  }

  return NextResponse.json(
    {
      published: true,
      electionId: election.id,
      status: ElectionStatus.PUBLISHED,
      publishedAt: now.toISOString(),
      totalTalliedBallots: validBallots,
      invalidBallotsCount: invalidBallots,
      auditChainVerified: true,
      auditChainRowsVerified: allAuditRowsCount,
      thresholdK: election.threshold_k,
      totalSharesN: election.total_shares_n,
      sharesUsedCount: distinctShares.length,
      trusteeIndicesUsed,
      options: election.ballot_options.map((opt) => ({
        id: opt.id,
        optionNumber: opt.option_number,
        title: opt.title,
        subtitleOrParty: opt.subtitle_or_party,
        isNoneOfAbove: opt.is_none_of_above,
        certifiedVoteCount: countsByOptionId.get(opt.id) ?? 0,
      })),
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
