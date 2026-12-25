import { NextResponse } from "next/server";
import {
  base64ToUint8Array,
  uint8ArrayToBase64,
} from "@evoting/shared-crypto/base64";
import { blindSignMessage } from "@evoting/shared-crypto/blind-rsa";
import { fetchPublicElectionById } from "@/lib/ballot-box-client";
import { getOrCreateActiveBlindKey } from "@/lib/blind-authority";
import {
  MAX_PIN_ATTEMPTS,
  consumeCardChallenge,
  isValidPin2,
  verifyCardSecret,
  verifyEcdsaP256Signature,
} from "@/lib/eid";
import { prisma } from "@/lib/prisma";
import { logAuthoritySecurityEvent } from "@/lib/security";
import { getVoterSession } from "@/lib/session";
import { isValidBlindedMessageBase64, isValidUuid } from "@/lib/validation";

const ROUTE_PATH = "/api/elections/[electionId]/blind-sign";

interface LockedEligibilityRow {
  id: string;
  is_eligible: boolean;
  has_voted: boolean;
  voted_at: Date | null;
}

interface LockedVirtualCardRow {
  id: string;
  card_number: string;
  sign_public_key: string;
  pin2_hash: string;
  pin2_attempts: number;
  is_locked: boolean;
}

type BlindSignTxResult =
  | { kind: "NOT_ELIGIBLE" }
  | { kind: "ALREADY_CLAIMED" }
  | { kind: "CARD_NOT_FOUND" }
  | { kind: "CARD_LOCKED" }
  | { kind: "INVALID_SIGNATURE" }
  | { kind: "INVALID_PIN2"; remainingAttempts: number }
  | { kind: "LOCKED_NOW" }
  | { kind: "SIGNED"; blindSigBase64: string; keyId: string };

/**
 * RFC 9474 Authority Blind-Signing Endpoint (`RSABSSA-SHA384-PSS-Randomized`).
 *
 * Zero-Trust Cryptographic Protocol:
 * 1. Verifies the voter's 15-minute HttpOnly JWT session.
 * 2. Verifies the election is ACTIVE via Ballot Box public API (zero DB link).
 * 3. Atomically locks `voter_eligibility` (`SELECT ... FOR UPDATE`) and `virtual_id_cards`.
 * 4. Verifies ECDSA P-256 `cardSignature` + 5-digit `pin2` (locking card after 3 failures
 *    WITHOUT burning `has_voted`).
 * 5. Marks `has_voted = true`, computes `blindSig = suite.blindSign(privateKey, blindedMsg)`,
 *    and returns `{ blindSig }`. The Authority NEVER sees `preparedMsg` or the ballot!
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ electionId: string }> }
) {
  const session = await getVoterSession();
  if (!session) {
    return NextResponse.json(
      {
        error:
          "Authentication required. Please sign in with your Virtual ID Card.",
      },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  const { electionId } = await context.params;
  if (!isValidUuid(electionId)) {
    return NextResponse.json(
      { error: "Invalid election identifier." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  let body: {
    blindedMsg?: unknown;
    pin2?: unknown;
    cardSignature?: unknown;
    signature?: unknown;
    challengeToken?: unknown;
  };

  try {
    body = (await request.json()) as {
      blindedMsg?: unknown;
      pin2?: unknown;
      cardSignature?: unknown;
      signature?: unknown;
      challengeToken?: unknown;
    };
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const blindedMsg =
    typeof body.blindedMsg === "string" ? body.blindedMsg.trim() : "";
  const challengeToken =
    typeof body.challengeToken === "string" ? body.challengeToken.trim() : "";
  const cardSignature =
    typeof body.cardSignature === "string"
      ? body.cardSignature.trim()
      : typeof body.signature === "string"
        ? body.signature.trim()
        : "";
  const pin2 = typeof body.pin2 === "string" ? body.pin2.trim() : "";

  if (!isValidBlindedMessageBase64(blindedMsg)) {
    return NextResponse.json(
      { error: "Invalid blinded message payload." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (!challengeToken || !cardSignature || !isValidPin2(pin2)) {
    return NextResponse.json(
      {
        error:
          "A valid 5-digit PIN2 and Virtual ID Card signing signature are required.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const election = await fetchPublicElectionById(electionId);
  if (!election) {
    return NextResponse.json(
      { error: "Election not found." },
      { status: 404, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (election.status !== "ACTIVE" || !election.isWithinWindow) {
    return NextResponse.json(
      { error: "This election is not currently open for voting." },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }

  const storedChallenge = consumeCardChallenge(challengeToken, "sign");
  if (
    !storedChallenge ||
    storedChallenge.citizenId !== session.citizen_id ||
    storedChallenge.electionId !== electionId
  ) {
    return NextResponse.json(
      {
        error:
          "Ballot signing challenge expired or invalid. Please re-enter PIN2 to sign.",
      },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  const authorityKey = await getOrCreateActiveBlindKey();
  const blindedMsgBytes = base64ToUint8Array(blindedMsg);
  const now = new Date();

  const result = await prisma.$transaction<BlindSignTxResult>(async (tx) => {
    // Core Security Invariant #3: Row-level lock on voter_eligibility
    const eligibilityRows = await tx.$queryRaw<LockedEligibilityRow[]>`
      SELECT id, is_eligible, has_voted, voted_at
      FROM voter_eligibility
      WHERE citizen_id = ${session.citizen_id}::uuid
        AND election_id = ${electionId}::uuid
      FOR UPDATE
    `;

    const eligibility = eligibilityRows[0];
    if (!eligibility || !eligibility.is_eligible) {
      return { kind: "NOT_ELIGIBLE" };
    }

    if (eligibility.has_voted) {
      return { kind: "ALREADY_CLAIMED" };
    }

    // Row-level lock on virtual_id_cards to enforce PIN2 attempt limits atomically
    const cardRows = await tx.$queryRaw<LockedVirtualCardRow[]>`
      SELECT id, card_number, sign_public_key, pin2_hash, pin2_attempts, is_locked
      FROM virtual_id_cards
      WHERE citizen_id = ${session.citizen_id}::uuid
      FOR UPDATE
    `;

    const card = cardRows[0];
    if (!card || card.card_number !== storedChallenge.cardNumber) {
      return { kind: "CARD_NOT_FOUND" };
    }

    if (card.is_locked) {
      return { kind: "CARD_LOCKED" };
    }

    const validSignature = verifyEcdsaP256Signature(
      card.sign_public_key,
      storedChallenge.challenge,
      cardSignature
    );

    if (!validSignature) {
      return { kind: "INVALID_SIGNATURE" };
    }

    const validPin2 = verifyCardSecret(pin2, card.pin2_hash);
    if (!validPin2) {
      const nextAttempts = card.pin2_attempts + 1;
      const nowLocked = nextAttempts >= MAX_PIN_ATTEMPTS;

      await tx.virtualIdCard.update({
        where: { id: card.id },
        data: {
          pin2_attempts: nextAttempts,
          is_locked: nowLocked,
        },
      });

      if (nowLocked) {
        return { kind: "LOCKED_NOW" };
      }

      return {
        kind: "INVALID_PIN2",
        remainingAttempts: Math.max(0, MAX_PIN_ATTEMPTS - nextAttempts),
      };
    }

    if (card.pin2_attempts !== 0) {
      await tx.virtualIdCard.update({
        where: { id: card.id },
        data: { pin2_attempts: 0 },
      });
    }

    // RFC 9474 blindSign: Authority mathematically signs blindedMsg without ever seeing preparedMsg
    const blindSigBytes = await blindSignMessage(
      authorityKey.privateKey,
      blindedMsgBytes
    );

    // Mark voter as having claimed their single blind signature for this election
    await tx.voterEligibility.update({
      where: { id: eligibility.id },
      data: {
        has_voted: true,
        voted_at: now,
      },
    });

    return {
      kind: "SIGNED",
      blindSigBase64: uint8ArrayToBase64(blindSigBytes),
      keyId: authorityKey.keyId,
    };
  });

  switch (result.kind) {
    case "NOT_ELIGIBLE":
      return NextResponse.json(
        { error: "You are not eligible to vote in this election." },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    case "ALREADY_CLAIMED":
      return NextResponse.json(
        { alreadyClaimed: true },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    case "CARD_NOT_FOUND":
      return NextResponse.json(
        {
          error:
            "Your Virtual ID Card does not match the active card on file. Please re-import your current .eid file.",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    case "CARD_LOCKED":
    case "LOCKED_NOW":
      logAuthoritySecurityEvent("CARD_LOCKED", {
        route: ROUTE_PATH,
        electionId,
        reason: "PIN2_MAX_ATTEMPTS",
      });
      return NextResponse.json(
        {
          locked: true,
          remainingAttempts: 0,
          error:
            "Your Virtual ID Card has been locked after 3 failed PIN2 attempts. Unlock it with your 8-digit PUK on the Login page to continue voting.",
        },
        { status: 423, headers: { "Cache-Control": "no-store" } }
      );
    case "INVALID_SIGNATURE":
      logAuthoritySecurityEvent("BALLOT_SIGN_FAILED", {
        route: ROUTE_PATH,
        electionId,
        reason: "INVALID_SIGN_SIGNATURE",
      });
      return NextResponse.json(
        { error: "Virtual ID Card signing signature verification failed." },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    case "INVALID_PIN2":
      logAuthoritySecurityEvent("CARD_PIN2_FAILED", {
        route: ROUTE_PATH,
        electionId,
        remainingAttempts: result.remainingAttempts,
      });
      return NextResponse.json(
        {
          locked: false,
          remainingAttempts: result.remainingAttempts,
          error: `Incorrect 5-digit PIN2. ${result.remainingAttempts} attempt${result.remainingAttempts === 1 ? "" : "s"} remaining before card lock.`,
        },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    case "SIGNED":
      logAuthoritySecurityEvent("BLIND_TOKEN_SIGNED", {
        route: ROUTE_PATH,
        electionId,
        keyId: result.keyId,
      });
      return NextResponse.json(
        {
          alreadyClaimed: false,
          blindSig: result.blindSigBase64,
          keyId: result.keyId,
        },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
  }
}
