import { NextResponse } from "next/server";
import { base64ToUint8Array } from "@evoting/shared-crypto/base64";
import {
  computeTokenHash,
  verifyBlindSignature,
} from "@evoting/shared-crypto/blind-rsa";
import { computeReceiptHash } from "@evoting/shared-crypto/rsa-oaep";
import { appendAuditLogInTransaction } from "@/lib/audit";
import { getPinnedAuthorityBlindPublicKey } from "@/lib/authority-key";
import { getCorsHeaders, handleCorsPreflight } from "@/lib/cors";
import { prisma } from "@/lib/prisma";
import {
  isElectionWithinVotingWindow,
  isValidBase64Bytes,
  isValidEncryptedVote,
  isValidReceiptHash,
  isValidUuid,
  truncateToHour,
} from "@/lib/voting";

type CastBallotTxResult =
  | { kind: "NOT_FOUND" }
  | { kind: "ELECTION_NOT_ACTIVE" }
  | { kind: "TOKEN_ALREADY_USED" }
  | { kind: "CAST"; receiptHash: string };

export async function OPTIONS(request: Request) {
  return handleCorsPreflight(request, "POST, OPTIONS");
}

/**
 * Zero-Trust Anonymous Ballot Casting Endpoint (Port 3002).
 *
 * - Receives shuffled, header-stripped ballots forwarded by the Stateless Mix-Relay (:3001)
 *   (and allows credential-less CORS `POST` from `http://localhost:3000`).
 * - NEVER reads or logs client IP addresses, cookies, or identifying headers.
 * - Verifies the unblinded RFC 9474 RSA Blind Signature (`RSABSSA-SHA384-PSS-Randomized`)
 *   against the Authority's pinned public key.
 * - Verifies `receiptHash === SHA-256(encryptedVote)`.
 * - Atomically records `SHA-256(preparedMsg)` in `used_tokens` (UNIQUE double-voting guard),
 *   inserts the encrypted ballot in `ballot_box` with a random UUID v4 PK and ZERO timestamps,
 *   and appends `VOTE_CAST` to the hash-chained `audit_logs` table.
 */
export async function POST(request: Request) {
  const corsHeaders = getCorsHeaders(request, "POST, OPTIONS");

  let body: {
    electionId?: unknown;
    preparedMsg?: unknown;
    signature?: unknown;
    encryptedVote?: unknown;
    receiptHash?: unknown;
  };

  try {
    body = (await request.json()) as {
      electionId?: unknown;
      preparedMsg?: unknown;
      signature?: unknown;
      encryptedVote?: unknown;
      receiptHash?: unknown;
    };
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload." },
      { status: 400, headers: corsHeaders }
    );
  }

  const electionId =
    typeof body.electionId === "string" ? body.electionId.trim() : "";
  const preparedMsg =
    typeof body.preparedMsg === "string" ? body.preparedMsg.trim() : "";
  const signature =
    typeof body.signature === "string" ? body.signature.trim() : "";
  const encryptedVote =
    typeof body.encryptedVote === "string" ? body.encryptedVote.trim() : "";
  const receiptHash =
    typeof body.receiptHash === "string"
      ? body.receiptHash.trim().toLowerCase()
      : "";

  if (!isValidUuid(electionId)) {
    return NextResponse.json(
      { error: "Invalid election identifier." },
      { status: 400, headers: corsHeaders }
    );
  }

  if (!isValidBase64Bytes(preparedMsg, 32, 256)) {
    return NextResponse.json(
      { error: "Invalid preparedMsg token payload." },
      { status: 400, headers: corsHeaders }
    );
  }

  if (!isValidBase64Bytes(signature, 256, 512)) {
    return NextResponse.json(
      { error: "Invalid blind signature payload." },
      { status: 400, headers: corsHeaders }
    );
  }

  if (!isValidEncryptedVote(encryptedVote)) {
    return NextResponse.json(
      { error: "Invalid encrypted ballot payload." },
      { status: 400, headers: corsHeaders }
    );
  }

  if (!isValidReceiptHash(receiptHash)) {
    return NextResponse.json(
      { error: "Invalid SHA-256 receiptHash format." },
      { status: 400, headers: corsHeaders }
    );
  }

  // Verify browser-computed receiptHash strictly equals SHA-256(encryptedVote)
  const expectedReceiptHash = await computeReceiptHash(encryptedVote);
  if (receiptHash !== expectedReceiptHash) {
    return NextResponse.json(
      { error: "receiptHash does not match SHA-256(encryptedVote)." },
      { status: 400, headers: corsHeaders }
    );
  }

  const preparedMsgBytes = base64ToUint8Array(preparedMsg);
  const signatureBytes = base64ToUint8Array(signature);

  // Verify RFC 9474 RSA Blind Signature mathematically against Authority's public key
  let authorityKey;
  try {
    authorityKey = await getPinnedAuthorityBlindPublicKey();
  } catch (err) {
    console.error("[ballot-box] Could not load Authority Blind RSA public key:", err);
    return NextResponse.json(
      { error: "Unable to reach Authority public key for signature verification." },
      { status: 503, headers: corsHeaders }
    );
  }

  let signatureValid = await verifyBlindSignature(
    authorityKey.publicKey,
    signatureBytes,
    preparedMsgBytes
  );

  // Retry once after refreshing the pinned key in case Authority rotated/re-seeded its key
  if (!signatureValid) {
    try {
      const refreshedKey = await getPinnedAuthorityBlindPublicKey({
        forceRefresh: true,
      });
      if (refreshedKey.publicKeyPem !== authorityKey.publicKeyPem) {
        signatureValid = await verifyBlindSignature(
          refreshedKey.publicKey,
          signatureBytes,
          preparedMsgBytes
        );
      }
    } catch {
      // Keep original signatureValid = false
    }
  }

  if (!signatureValid) {
    return NextResponse.json(
      { error: "Invalid RFC 9474 blind signature." },
      { status: 403, headers: corsHeaders }
    );
  }

  const tokenHash = await computeTokenHash(preparedMsgBytes);
  const now = new Date();
  const usedAtHour = truncateToHour(now);

  let result: CastBallotTxResult;
  try {
    result = await prisma.$transaction<CastBallotTxResult>(async (tx) => {
      const election = await tx.election.findUnique({
        where: { id: electionId },
        select: {
          id: true,
          status: true,
          start_time: true,
          end_time: true,
        },
      });

      if (!election) {
        return { kind: "NOT_FOUND" };
      }

      if (!isElectionWithinVotingWindow(election, now)) {
        return { kind: "ELECTION_NOT_ACTIVE" };
      }

      const existingToken = await tx.usedToken.findUnique({
        where: { token_hash: tokenHash },
        select: { id: true },
      });

      if (existingToken) {
        return { kind: "TOKEN_ALREADY_USED" };
      }

      // Atomic double-voting guard: unique constraint on `used_tokens.token_hash`
      await tx.usedToken.create({
        data: {
          election_id: electionId,
          token_hash: tokenHash,
          used_at: usedAtHour,
        },
      });

      await tx.ballotBox.create({
        data: {
          election_id: electionId,
          encrypted_vote: encryptedVote,
          receipt_hash: receiptHash,
        },
      });

      // Core Security Invariants #1 & #6: Record anonymous VOTE_CAST without
      // token_hash, preparedMsg, signature, receiptHash, timestamps, IPs, or voter identity.
      await appendAuditLogInTransaction(tx, {
        electionId,
        eventType: "VOTE_CAST",
        metadataJson: {
          route: "/api/cast",
        },
      });

      return {
        kind: "CAST",
        receiptHash,
      };
    });
  } catch (err) {
    // Handle concurrent double-spend race hitting UNIQUE(token_hash) or UNIQUE(receipt_hash)
    const code = (err as { code?: string })?.code;
    if (code === "P2002") {
      return NextResponse.json(
        { error: "This blind voting token or ballot receipt has already been used." },
        { status: 403, headers: corsHeaders }
      );
    }
    throw err;
  }

  switch (result.kind) {
    case "NOT_FOUND":
      return NextResponse.json(
        { error: "Election not found." },
        { status: 404, headers: corsHeaders }
      );
    case "ELECTION_NOT_ACTIVE":
      return NextResponse.json(
        { error: "This election is not currently open for voting." },
        { status: 403, headers: corsHeaders }
      );
    case "TOKEN_ALREADY_USED":
      return NextResponse.json(
        { error: "This blind voting token has already been used." },
        { status: 403, headers: corsHeaders }
      );
    case "CAST":
      return NextResponse.json(
        {
          success: true,
          receiptHash: result.receiptHash,
        },
        { status: 200, headers: corsHeaders }
      );
  }
}
