import {
  verifyRegistrationResponse,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { NextResponse } from "next/server";
import { appendAuditLogLocked } from "@/lib/audit";
import { prisma } from "@/lib/prisma";
import { guardAuthRequest, recordFailedAttempt } from "@/lib/security";
import { consumeWebAuthnChallenge, getWebAuthnConfig } from "@/lib/webauthn";

const ROUTE_PATH = "/api/auth/enroll/verify-passkey";

export async function POST(request: Request) {
  const guard = await guardAuthRequest(request, ROUTE_PATH);
  if (!guard.ok) {
    return guard.response;
  }

  let body: { registrationToken?: unknown; response?: unknown };
  try {
    body = (await request.json()) as {
      registrationToken?: unknown;
      response?: unknown;
    };
  } catch {
    recordFailedAttempt(guard.clientIp);
    await appendAuditLogLocked(prisma, {
      eventType: "PASSKEY_ENROLLMENT_FAILED",
      metadataJson: {
        route: ROUTE_PATH,
        ipHash: guard.ipHash,
        reason: "MALFORMED_JSON",
      },
    });
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  const registrationToken =
    typeof body.registrationToken === "string"
      ? body.registrationToken.trim()
      : "";
  const attestationResponse = body.response as RegistrationResponseJSON | undefined;

  const storedChallenge = consumeWebAuthnChallenge(
    registrationToken,
    "registration"
  );
  if (!storedChallenge || !attestationResponse || typeof attestationResponse !== "object") {
    recordFailedAttempt(guard.clientIp);
    await appendAuditLogLocked(prisma, {
      eventType: "PASSKEY_ENROLLMENT_FAILED",
      metadataJson: {
        route: ROUTE_PATH,
        ipHash: guard.ipHash,
        reason: "CHALLENGE_INVALID_OR_EXPIRED",
      },
    });
    return NextResponse.json(
      { error: "Passkey registration session expired. Please restart enrollment." },
      { status: 400 }
    );
  }

  const config = getWebAuthnConfig();

  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: attestationResponse,
      expectedChallenge: storedChallenge.challenge,
      expectedOrigin: config.origin,
      expectedRPID: config.rpID,
      requireUserVerification: true,
    });
  } catch {
    recordFailedAttempt(guard.clientIp);
    await appendAuditLogLocked(prisma, {
      eventType: "PASSKEY_ENROLLMENT_FAILED",
      metadataJson: {
        route: ROUTE_PATH,
        citizenId: storedChallenge.citizenId,
        ipHash: guard.ipHash,
        reason: "ATTESTATION_VERIFICATION_ERROR",
      },
    });
    return NextResponse.json(
      { error: "Passkey cryptographic verification failed." },
      { status: 400 }
    );
  }

  if (!verification.verified || !verification.registrationInfo) {
    recordFailedAttempt(guard.clientIp);
    await appendAuditLogLocked(prisma, {
      eventType: "PASSKEY_ENROLLMENT_FAILED",
      metadataJson: {
        route: ROUTE_PATH,
        citizenId: storedChallenge.citizenId,
        ipHash: guard.ipHash,
        reason: "ATTESTATION_NOT_VERIFIED",
      },
    });
    return NextResponse.json(
      { error: "Passkey verification did not succeed." },
      { status: 400 }
    );
  }

  const { credential } = verification.registrationInfo;

  try {
    await prisma.webAuthnCredential.create({
      data: {
        citizen_id: storedChallenge.citizenId,
        credential_id: credential.id,
        public_key: Buffer.from(credential.publicKey),
        counter: BigInt(credential.counter),
      },
    });
  } catch {
    recordFailedAttempt(guard.clientIp);
    await appendAuditLogLocked(prisma, {
      eventType: "PASSKEY_ENROLLMENT_FAILED",
      metadataJson: {
        route: ROUTE_PATH,
        citizenId: storedChallenge.citizenId,
        ipHash: guard.ipHash,
        reason: "CREDENTIAL_PERSISTENCE_ERROR",
      },
    });
    return NextResponse.json(
      { error: "This Passkey credential is already registered or could not be saved." },
      { status: 409 }
    );
  }

  await appendAuditLogLocked(prisma, {
    eventType: "PASSKEY_ENROLLED",
    metadataJson: {
      route: ROUTE_PATH,
      citizenId: storedChallenge.citizenId,
      credentialIdPrefix: credential.id.slice(0, 16),
      counter: credential.counter,
      ipHash: guard.ipHash,
    },
  });

  return NextResponse.json({ enrolled: true });
}
