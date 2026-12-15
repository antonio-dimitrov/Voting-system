import {
  verifyAuthenticationResponse,
  type AuthenticationResponseJSON,
} from "@simplewebauthn/server";
import { NextResponse } from "next/server";
import { appendAuditLogLocked } from "@/lib/audit";
import { prisma } from "@/lib/prisma";
import { guardAuthRequest, recordFailedAttempt } from "@/lib/security";
import { createSessionToken, getSessionCookieOptions } from "@/lib/session";
import { consumeWebAuthnChallenge, getWebAuthnConfig } from "@/lib/webauthn";

const ROUTE_PATH = "/api/auth/login/verify";

export async function POST(request: Request) {
  const guard = await guardAuthRequest(request, ROUTE_PATH);
  if (!guard.ok) {
    return guard.response;
  }

  let body: { authToken?: unknown; response?: unknown };
  try {
    body = (await request.json()) as {
      authToken?: unknown;
      response?: unknown;
    };
  } catch {
    recordFailedAttempt(guard.clientIp);
    await appendAuditLogLocked(prisma, {
      eventType: "LOGIN_FAILED",
      metadataJson: {
        route: ROUTE_PATH,
        ipHash: guard.ipHash,
        reason: "MALFORMED_JSON",
      },
    });
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  const authToken =
    typeof body.authToken === "string" ? body.authToken.trim() : "";
  const assertionResponse = body.response as AuthenticationResponseJSON | undefined;

  const storedChallenge = consumeWebAuthnChallenge(authToken, "authentication");
  if (
    !storedChallenge ||
    !assertionResponse ||
    typeof assertionResponse !== "object" ||
    typeof assertionResponse.id !== "string"
  ) {
    recordFailedAttempt(guard.clientIp);
    await appendAuditLogLocked(prisma, {
      eventType: "LOGIN_FAILED",
      metadataJson: {
        route: ROUTE_PATH,
        ipHash: guard.ipHash,
        reason: "CHALLENGE_INVALID_OR_EXPIRED",
      },
    });
    return NextResponse.json(
      { error: "Login challenge expired. Please try again." },
      { status: 401 }
    );
  }

  const credential = await prisma.webAuthnCredential.findFirst({
    where: {
      credential_id: assertionResponse.id,
      citizen_id: storedChallenge.citizenId,
    },
    select: {
      id: true,
      credential_id: true,
      public_key: true,
      counter: true,
    },
  });

  if (!credential) {
    recordFailedAttempt(guard.clientIp);
    await appendAuditLogLocked(prisma, {
      eventType: "LOGIN_FAILED",
      metadataJson: {
        route: ROUTE_PATH,
        citizenId: storedChallenge.citizenId,
        ipHash: guard.ipHash,
        reason: "CREDENTIAL_NOT_FOUND",
      },
    });
    return NextResponse.json(
      { error: "Passkey authentication failed." },
      { status: 401 }
    );
  }

  const config = getWebAuthnConfig();

  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: assertionResponse,
      expectedChallenge: storedChallenge.challenge,
      expectedOrigin: config.origin,
      expectedRPID: config.rpID,
      requireUserVerification: true,
      credential: {
        id: credential.credential_id,
        publicKey: Uint8Array.from(credential.public_key),
        counter: Number(credential.counter),
      },
    });
  } catch {
    recordFailedAttempt(guard.clientIp);
    await appendAuditLogLocked(prisma, {
      eventType: "LOGIN_FAILED",
      metadataJson: {
        route: ROUTE_PATH,
        citizenId: storedChallenge.citizenId,
        ipHash: guard.ipHash,
        reason: "ASSERTION_VERIFICATION_ERROR",
      },
    });
    return NextResponse.json(
      { error: "Passkey authentication failed." },
      { status: 401 }
    );
  }

  if (!verification.verified) {
    recordFailedAttempt(guard.clientIp);
    await appendAuditLogLocked(prisma, {
      eventType: "LOGIN_FAILED",
      metadataJson: {
        route: ROUTE_PATH,
        citizenId: storedChallenge.citizenId,
        ipHash: guard.ipHash,
        reason: "ASSERTION_NOT_VERIFIED",
      },
    });
    return NextResponse.json(
      { error: "Passkey authentication failed." },
      { status: 401 }
    );
  }

  const newCounter = verification.authenticationInfo.newCounter;

  await prisma.webAuthnCredential.update({
    where: { id: credential.id },
    data: { counter: BigInt(newCounter) },
  });

  const sessionToken = await createSessionToken(storedChallenge.citizenId);

  await appendAuditLogLocked(prisma, {
    eventType: "LOGIN_SUCCEEDED",
    metadataJson: {
      route: ROUTE_PATH,
      citizenId: storedChallenge.citizenId,
      credentialIdPrefix: credential.credential_id.slice(0, 16),
      newCounter,
      ipHash: guard.ipHash,
    },
  });

  const response = NextResponse.json({ authenticated: true });
  response.cookies.set({
    ...getSessionCookieOptions(),
    value: sessionToken,
  });

  return response;
}
