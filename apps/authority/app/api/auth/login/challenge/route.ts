import { NextResponse } from "next/server";
import { createCardChallenge, isValidCardNumber } from "@/lib/eid";
import { prisma } from "@/lib/prisma";
import {
  guardAuthRequest,
  logAuthoritySecurityEvent,
  recordFailedAttempt,
} from "@/lib/security";

const ROUTE_PATH = "/api/auth/login/challenge";

export async function POST(request: Request) {
  const guard = await guardAuthRequest(request, ROUTE_PATH);
  if (!guard.ok) {
    return guard.response;
  }

  let body: { cardNumber?: unknown; purpose?: unknown };
  try {
    body = (await request.json()) as { cardNumber?: unknown; purpose?: unknown };
  } catch {
    recordFailedAttempt(guard.clientIp);
    logAuthoritySecurityEvent("CARD_CHALLENGE_FAILED", {
      route: ROUTE_PATH,
      ipHash: guard.ipHash,
      reason: "MALFORMED_JSON",
    });
    return NextResponse.json(
      { error: "Invalid request payload." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const cardNumber =
    typeof body.cardNumber === "string" ? body.cardNumber.trim() : "";
  const purpose =
    body.purpose === "unlock"
      ? "unlock"
      : body.purpose === undefined || body.purpose === "login"
        ? "login"
        : null;

  if (!isValidCardNumber(cardNumber) || !purpose) {
    recordFailedAttempt(guard.clientIp);
    logAuthoritySecurityEvent("CARD_CHALLENGE_FAILED", {
      route: ROUTE_PATH,
      ipHash: guard.ipHash,
      reason: "INVALID_CARD_NUMBER_OR_PURPOSE",
    });
    return NextResponse.json(
      { error: "Invalid Virtual ID Card format." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const card = await prisma.virtualIdCard.findUnique({
    where: { card_number: cardNumber },
    select: {
      id: true,
      citizen_id: true,
      card_number: true,
      is_locked: true,
    },
  });

  if (!card) {
    recordFailedAttempt(guard.clientIp);
    logAuthoritySecurityEvent("CARD_CHALLENGE_FAILED", {
      route: ROUTE_PATH,
      ipHash: guard.ipHash,
      reason: "CARD_NOT_FOUND",
    });
    return NextResponse.json(
      {
        error:
          "Virtual ID Card not recognized. It may have been replaced by a newly issued card.",
      },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (purpose === "login" && card.is_locked) {
    logAuthoritySecurityEvent("CARD_LOGIN_BLOCKED_LOCKED", {
      route: ROUTE_PATH,
      citizenId: card.citizen_id,
      cardNumber: card.card_number,
      ipHash: guard.ipHash,
    });
    return NextResponse.json(
      {
        locked: true,
        error:
          "This Virtual ID Card is locked after 3 failed PIN attempts. Enter your 8-digit PUK to unlock it and set new PINs.",
      },
      { status: 423, headers: { "Cache-Control": "no-store" } }
    );
  }

  const { challengeToken, challenge } = createCardChallenge({
    purpose,
    cardNumber: card.card_number,
    citizenId: card.citizen_id,
  });

  logAuthoritySecurityEvent("CARD_CHALLENGE_ISSUED", {
    route: ROUTE_PATH,
    citizenId: card.citizen_id,
    cardNumber: card.card_number,
    purpose,
    ipHash: guard.ipHash,
  });

  return NextResponse.json(
    {
      challengeToken,
      challenge,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
