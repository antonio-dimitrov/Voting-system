import { NextResponse } from "next/server";
import {
  MAX_PIN_ATTEMPTS,
  consumeCardChallenge,
  isValidCardNumber,
  isValidPin1,
  verifyCardSecret,
  verifyEcdsaP256Signature,
} from "@/lib/eid";
import { prisma } from "@/lib/prisma";
import {
  guardAuthRequest,
  logAuthoritySecurityEvent,
  recordFailedAttempt,
} from "@/lib/security";
import { createSessionToken, getSessionCookieOptions } from "@/lib/session";

const ROUTE_PATH = "/api/auth/login/verify";

interface LockedCardRow {
  id: string;
  citizen_id: string;
  card_number: string;
  auth_public_key: string;
  pin1_hash: string;
  pin1_attempts: number;
  is_locked: boolean;
}

type LoginVerifyTxResult =
  | { kind: "CARD_NOT_FOUND" }
  | { kind: "LOCKED" }
  | { kind: "INVALID_SIGNATURE" }
  | { kind: "INVALID_PIN1"; remainingAttempts: number }
  | { kind: "LOCKED_NOW" }
  | { kind: "AUTHENTICATED"; citizenId: string; cardNumber: string };

export async function POST(request: Request) {
  const guard = await guardAuthRequest(request, ROUTE_PATH);
  if (!guard.ok) {
    return guard.response;
  }

  let body: {
    challengeToken?: unknown;
    cardNumber?: unknown;
    signature?: unknown;
    pin1?: unknown;
  };

  try {
    body = (await request.json()) as {
      challengeToken?: unknown;
      cardNumber?: unknown;
      signature?: unknown;
      pin1?: unknown;
    };
  } catch {
    recordFailedAttempt(guard.clientIp);
    logAuthoritySecurityEvent("LOGIN_FAILED", {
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
  const pin1 = typeof body.pin1 === "string" ? body.pin1.trim() : "";

  if (!isValidCardNumber(cardNumber) || !isValidPin1(pin1) || !signature) {
    recordFailedAttempt(guard.clientIp);
    logAuthoritySecurityEvent("LOGIN_FAILED", {
      route: ROUTE_PATH,
      ipHash: guard.ipHash,
      reason: "INVALID_INPUT_FORMAT",
    });
    return NextResponse.json(
      { error: "Valid Virtual ID Card, signature, and 4-digit PIN1 are required." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const storedChallenge = consumeCardChallenge(challengeToken, "login");
  if (!storedChallenge || storedChallenge.cardNumber !== cardNumber) {
    recordFailedAttempt(guard.clientIp);
    logAuthoritySecurityEvent("LOGIN_FAILED", {
      route: ROUTE_PATH,
      cardNumber,
      ipHash: guard.ipHash,
      reason: "CHALLENGE_INVALID_OR_EXPIRED",
    });
    return NextResponse.json(
      { error: "Login challenge expired. Please tap your card and try again." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  const result = await prisma.$transaction<LoginVerifyTxResult>(async (tx) => {
    const rows = await tx.$queryRaw<LockedCardRow[]>`
      SELECT id, citizen_id, card_number, auth_public_key, pin1_hash, pin1_attempts, is_locked
      FROM virtual_id_cards
      WHERE card_number = ${cardNumber}
      FOR UPDATE
    `;

    const card = rows[0];
    if (!card || card.citizen_id !== storedChallenge.citizenId) {
      return { kind: "CARD_NOT_FOUND" };
    }

    if (card.is_locked) {
      return { kind: "LOCKED" };
    }

    const validSignature = verifyEcdsaP256Signature(
      card.auth_public_key,
      storedChallenge.challenge,
      signature
    );

    if (!validSignature) {
      return { kind: "INVALID_SIGNATURE" };
    }

    const validPin1 = verifyCardSecret(pin1, card.pin1_hash);
    if (!validPin1) {
      const nextAttempts = card.pin1_attempts + 1;
      const nowLocked = nextAttempts >= MAX_PIN_ATTEMPTS;

      await tx.virtualIdCard.update({
        where: { id: card.id },
        data: {
          pin1_attempts: nextAttempts,
          is_locked: nowLocked,
        },
      });

      if (nowLocked) {
        return { kind: "LOCKED_NOW" };
      }

      return {
        kind: "INVALID_PIN1",
        remainingAttempts: Math.max(0, MAX_PIN_ATTEMPTS - nextAttempts),
      };
    }

    if (card.pin1_attempts !== 0) {
      await tx.virtualIdCard.update({
        where: { id: card.id },
        data: { pin1_attempts: 0 },
      });
    }

    return {
      kind: "AUTHENTICATED",
      citizenId: card.citizen_id,
      cardNumber: card.card_number,
    };
  });

  switch (result.kind) {
    case "CARD_NOT_FOUND":
    case "INVALID_SIGNATURE":
      recordFailedAttempt(guard.clientIp);
      logAuthoritySecurityEvent("LOGIN_FAILED", {
        route: ROUTE_PATH,
        cardNumber,
        ipHash: guard.ipHash,
        reason: result.kind,
      });
      return NextResponse.json(
        { error: "Virtual ID Card cryptographic verification failed." },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );

    case "LOCKED":
    case "LOCKED_NOW":
      recordFailedAttempt(guard.clientIp);
      logAuthoritySecurityEvent("CARD_LOCKED", {
        route: ROUTE_PATH,
        cardNumber,
        ipHash: guard.ipHash,
      });
      return NextResponse.json(
        {
          locked: true,
          remainingAttempts: 0,
          error:
            "Virtual ID Card is locked after 3 failed PIN1 attempts. Enter your 8-digit PUK to unlock it and set new PINs.",
        },
        { status: 423, headers: { "Cache-Control": "no-store" } }
      );

    case "INVALID_PIN1":
      recordFailedAttempt(guard.clientIp);
      logAuthoritySecurityEvent("CARD_PIN1_FAILED", {
        route: ROUTE_PATH,
        cardNumber,
        remainingAttempts: result.remainingAttempts,
        ipHash: guard.ipHash,
      });
      return NextResponse.json(
        {
          locked: false,
          remainingAttempts: result.remainingAttempts,
          error: `Incorrect PIN1. ${result.remainingAttempts} attempt${result.remainingAttempts === 1 ? "" : "s"} remaining before card lock.`,
        },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );

    case "AUTHENTICATED": {
      logAuthoritySecurityEvent("LOGIN_SUCCEEDED", {
        route: ROUTE_PATH,
        citizenId: result.citizenId,
        cardNumber: result.cardNumber,
        ipHash: guard.ipHash,
      });
      const sessionToken = await createSessionToken(result.citizenId);
      const response = NextResponse.json(
        { authenticated: true, cardNumber: result.cardNumber },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
      response.cookies.set({
        ...getSessionCookieOptions(),
        value: sessionToken,
      });
      return response;
    }
  }
}
