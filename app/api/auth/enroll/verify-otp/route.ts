import { generateRegistrationOptions } from "@simplewebauthn/server";
import { NextResponse } from "next/server";
import { appendAuditLogLocked } from "@/lib/audit";
import { prisma } from "@/lib/prisma";
import { guardAuthRequest, recordFailedAttempt } from "@/lib/security";
import {
  getWebAuthnConfig,
  storeWebAuthnChallenge,
  verifyEnrollmentOtp,
} from "@/lib/webauthn";

const ROUTE_PATH = "/api/auth/enroll/verify-otp";

export async function POST(request: Request) {
  const guard = await guardAuthRequest(request, ROUTE_PATH);
  if (!guard.ok) {
    return guard.response;
  }

  let body: { enrollmentToken?: unknown; otp?: unknown };
  try {
    body = (await request.json()) as { enrollmentToken?: unknown; otp?: unknown };
  } catch {
    recordFailedAttempt(guard.clientIp);
    await appendAuditLogLocked(prisma, {
      eventType: "ENROLLMENT_OTP_FAILED",
      metadataJson: {
        route: ROUTE_PATH,
        ipHash: guard.ipHash,
        reason: "MALFORMED_JSON",
      },
    });
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  const enrollmentToken =
    typeof body.enrollmentToken === "string" ? body.enrollmentToken.trim() : "";
  const otp = typeof body.otp === "string" ? body.otp.trim() : "";

  const verification = verifyEnrollmentOtp(enrollmentToken, otp);
  if (!verification.valid) {
    recordFailedAttempt(guard.clientIp);
    await appendAuditLogLocked(prisma, {
      electionId: verification.electionId ?? null,
      eventType: "ENROLLMENT_OTP_FAILED",
      metadataJson: {
        route: ROUTE_PATH,
        ipHash: guard.ipHash,
        reason: verification.reason,
        ...(verification.citizenId ? { citizenId: verification.citizenId } : {}),
      },
    });
    return NextResponse.json(
      { error: "Invalid or expired verification code." },
      { status: 400 }
    );
  }

  const citizen = await prisma.citizenRegistry.findUnique({
    where: { id: verification.citizenId },
    select: {
      id: true,
      full_name: true,
      contact_email: true,
      webauthn_credentials: {
        select: { credential_id: true },
      },
    },
  });

  if (!citizen) {
    recordFailedAttempt(guard.clientIp);
    await appendAuditLogLocked(prisma, {
      electionId: verification.electionId,
      eventType: "ENROLLMENT_OTP_FAILED",
      metadataJson: {
        route: ROUTE_PATH,
        ipHash: guard.ipHash,
        reason: "CITIZEN_MISSING",
      },
    });
    return NextResponse.json(
      { error: "Unable to initialize Passkey registration." },
      { status: 400 }
    );
  }

  const config = getWebAuthnConfig();
  const options = await generateRegistrationOptions({
    rpName: config.rpName,
    rpID: config.rpID,
    userName: citizen.contact_email,
    userDisplayName: citizen.full_name,
    userID: new TextEncoder().encode(citizen.id),
    attestationType: "none",
    excludeCredentials: citizen.webauthn_credentials.map((cred) => ({
      id: cred.credential_id,
    })),
    authenticatorSelection: {
      residentKey: "preferred",
      userVerification: "required",
    },
  });

  const registrationToken = storeWebAuthnChallenge(
    "registration",
    citizen.id,
    options.challenge
  );

  await appendAuditLogLocked(prisma, {
    electionId: verification.electionId,
    eventType: "ENROLLMENT_OTP_VERIFIED",
    metadataJson: {
      route: ROUTE_PATH,
      citizenId: citizen.id,
      ipHash: guard.ipHash,
    },
  });

  return NextResponse.json({
    verified: true,
    registrationToken,
    options,
  });
}
