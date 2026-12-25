import { NextResponse } from "next/server";
import {
  consumeCardChallenge,
  hashCardSecret,
  isValidCardNumber,
  isValidPin1,
  isValidPin2,
  isValidPuk,
  verifyCardSecret,
  verifyEcdsaP256Signature,
} from "@/lib/eid";
import { prisma } from "@/lib/prisma";
import {
  guardAuthRequest,
  logAuthoritySecurityEvent,
  recordFailedAttempt,
} from "@/lib/security";

const ROUTE_PATH = "/api/auth/card/unlock";

interface LockedCardForUnlockRow {
  id: string;
  citizen_id: string;
  card_number: string;
  auth_public_key: string;
  puk_hash: string;
  is_locked: boolean;
}

type UnlockTxResult =
  | { kind: "CARD_NOT_FOUND" }
  | { kind: "INVALID_SIGNATURE" }
  | { kind: "INVALID_PUK" }
  | { kind: "UNLOCKED"; cardNumber: string; wasLocked: boolean };

export async function POST(request: Request) {
  const guard = await guardAuthRequest(request, ROUTE_PATH);
  if (!guard.ok) {
    return guard.response;
  }

  let body: {
    challengeToken?: unknown;
    cardNumber?: unknown;
    signature?: unknown;
    puk?: unknown;
    newPin1?: unknown;
    newPin2?: unknown;
  };

  try {
    body = (await request.json()) as {
      challengeToken?: unknown;
      cardNumber?: unknown;
      signature?: unknown;
      puk?: unknown;
      newPin1?: unknown;
      newPin2?: unknown;
    };
  } catch {
    recordFailedAttempt(guard.clientIp);
    logAuthoritySecurityEvent("CARD_UNLOCK_FAILED", {
      route: ROUTE_PATH,
      ipHash: guard.ipHash,
      reason: "MALFORMED_JSON",
    });
    return NextResponse.json(
      { error: "Invalid request payload." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const challengeToken =
    typeof body.challengeToken === "string" ? body.challengeToken.trim() : "";
  const cardNumber =
    typeof body.cardNumber === "string" ? body.cardNumber.trim() : "";
  const signature =
    typeof body.signature === "string" ? body.signature.trim() : "";
  const puk = typeof body.puk === "string" ? body.puk.trim() : "";
  const newPin1 = typeof body.newPin1 === "string" ? body.newPin1.trim() : "";
  const newPin2 = typeof body.newPin2 === "string" ? body.newPin2.trim() : "";

  if (
    !isValidCardNumber(cardNumber) ||
    !signature ||
    !isValidPuk(puk) ||
    !isValidPin1(newPin1) ||
    !isValidPin2(newPin2)
  ) {
    recordFailedAttempt(guard.clientIp);
    logAuthoritySecurityEvent("CARD_UNLOCK_FAILED", {
      route: ROUTE_PATH,
      ipHash: guard.ipHash,
      reason: "INVALID_INPUT_FORMAT",
    });
    return NextResponse.json(
      {
        error:
          "Valid Virtual ID Card, 8-digit PUK, new 4-digit PIN1, and new 5-digit PIN2 are required.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const storedChallenge = consumeCardChallenge(challengeToken, "unlock");
  if (!storedChallenge || storedChallenge.cardNumber !== cardNumber) {
    recordFailedAttempt(guard.clientIp);
    logAuthoritySecurityEvent("CARD_UNLOCK_FAILED", {
      route: ROUTE_PATH,
      cardNumber,
      ipHash: guard.ipHash,
      reason: "CHALLENGE_INVALID_OR_EXPIRED",
    });
    return NextResponse.json(
      { error: "Unlock challenge expired. Please try again." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  const newPin1Hash = hashCardSecret(newPin1);
  const newPin2Hash = hashCardSecret(newPin2);

  const result = await prisma.$transaction<UnlockTxResult>(async (tx) => {
    const rows = await tx.$queryRaw<LockedCardForUnlockRow[]>`
      SELECT id, citizen_id, card_number, auth_public_key, puk_hash, is_locked
      FROM virtual_id_cards
      WHERE card_number = ${cardNumber}
      FOR UPDATE
    `;

    const card = rows[0];
    if (!card || card.citizen_id !== storedChallenge.citizenId) {
      return { kind: "CARD_NOT_FOUND" };
    }

    const validSignature = verifyEcdsaP256Signature(
      card.auth_public_key,
      storedChallenge.challenge,
      signature
    );

    if (!validSignature) {
      return { kind: "INVALID_SIGNATURE" };
    }

    const validPuk = verifyCardSecret(puk, card.puk_hash);
    if (!validPuk) {
      return { kind: "INVALID_PUK" };
    }

    await tx.virtualIdCard.update({
      where: { id: card.id },
      data: {
        pin1_hash: newPin1Hash,
        pin2_hash: newPin2Hash,
        pin1_attempts: 0,
        pin2_attempts: 0,
        is_locked: false,
      },
    });

    return {
      kind: "UNLOCKED",
      cardNumber: card.card_number,
      wasLocked: card.is_locked,
    };
  });

  switch (result.kind) {
    case "CARD_NOT_FOUND":
    case "INVALID_SIGNATURE":
      recordFailedAttempt(guard.clientIp);
      logAuthoritySecurityEvent("CARD_UNLOCK_FAILED", {
        route: ROUTE_PATH,
        cardNumber,
        ipHash: guard.ipHash,
        reason: result.kind,
      });
      return NextResponse.json(
        { error: "Virtual ID Card cryptographic verification failed." },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    case "INVALID_PUK":
      recordFailedAttempt(guard.clientIp);
      logAuthoritySecurityEvent("CARD_UNLOCK_FAILED", {
        route: ROUTE_PATH,
        cardNumber,
        ipHash: guard.ipHash,
        reason: "INVALID_PUK",
      });
      return NextResponse.json(
        { error: "Incorrect 8-digit PUK code." },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    case "UNLOCKED":
      logAuthoritySecurityEvent("CARD_UNLOCKED_WITH_PUK", {
        route: ROUTE_PATH,
        cardNumber: result.cardNumber,
        wasLocked: result.wasLocked,
        ipHash: guard.ipHash,
      });
      return NextResponse.json(
        {
          unlocked: true,
          cardNumber: result.cardNumber,
          message:
            "Virtual ID Card unlocked and PIN1/PIN2 updated. You may now sign in with your new PIN1.",
        },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
  }
}
