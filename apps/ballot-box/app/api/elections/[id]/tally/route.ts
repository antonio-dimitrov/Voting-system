import crypto from "node:crypto";
import { ElectionStatus } from "@prisma-ballot/client";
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

async function extractPrivateKeyPem(request: Request): Promise<string | null> {
  const contentType = request.headers.get("content-type") ?? "";

  if (contentType.includes("multipart/form-data")) {
    const formData = await request.formData();
    const fileEntry = formData.get("privateKey") ?? formData.get("file");
    if (fileEntry && typeof fileEntry === "object" && "text" in fileEntry) {
      return (await (fileEntry as File).text()).trim();
    }
    if (typeof fileEntry === "string") {
      return fileEntry.trim();
    }
    return null;
  }

  try {
    const body = (await request.json()) as { privateKeyPem?: unknown };
    return typeof body.privateKeyPem === "string"
      ? body.privateKeyPem.trim()
      : null;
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

  const privateKeyPem = await extractPrivateKeyPem(request);
  if (
    !privateKeyPem ||
    !privateKeyPem.includes("-----BEGIN") ||
    !privateKeyPem.includes("PRIVATE KEY-----")
  ) {
    return NextResponse.json(
      { error: "Please upload a valid RSA private key (.pem) file." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  let privateKeyObject: crypto.KeyObject;
  let derivedPublicKeyPem: string;
  try {
    privateKeyObject = crypto.createPrivateKey({
      key: privateKeyPem,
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
    return NextResponse.json(
      { error: "Uploaded .pem file is not a valid RSA private key." },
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

  if (normalizePem(derivedPublicKeyPem) !== normalizePem(election.public_key_pem)) {
    await appendAuditLogLocked(prisma, {
      electionId: election.id,
      eventType: "TALLY_KEY_MISMATCH",
      metadataJson: {
        route: ROUTE_PATH,
        reason: "PRIVATE_KEY_DOES_NOT_MATCH_ELECTION_PUBLIC_KEY",
      },
    });
    return NextResponse.json(
      {
        error:
          "Uploaded private key does not match this election's public key. Ensure you selected the correct election_<id>_private.pem file.",
      },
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

  const latestVerifiedAuditHash =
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

  const countsByOptionId = new Map<string, number>();
  for (const opt of election.ballot_options) {
    countsByOptionId.set(opt.id, 0);
  }

  let validBallots = 0;
  let invalidBallots = 0;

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

  const txResult = await prisma.$transaction<
    { kind: "ALREADY_PUBLISHED" } | { kind: "PUBLISHED" }
  >(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ id: string; status: ElectionStatus }>>`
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
        totalEncryptedBallots: encryptedBallots.length,
        validBallots,
        invalidBallots,
        auditChainRowsVerified: allAuditRows.length,
        auditChainValid: true,
        publishedAt: now.toISOString(),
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
      auditChainRowsVerified: allAuditRows.length,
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
