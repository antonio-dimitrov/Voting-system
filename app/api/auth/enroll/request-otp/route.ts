import { NextResponse } from "next/server";
import { appendAuditLogLocked } from "@/lib/audit";
import { hashEgn, validateEgnForElection } from "@/lib/egn";
import { prisma } from "@/lib/prisma";
import { guardAuthRequest, recordFailedAttempt } from "@/lib/security";
import {
  createDummyEnrollmentOtp,
  createEnrollmentOtp,
  findReferenceElection,
} from "@/lib/webauthn";

const ROUTE_PATH = "/api/auth/enroll/request-otp";
const GENERIC_ENROLLMENT_MESSAGE =
  "If this EGN is eligible, a verification code has been sent.";

export async function POST(request: Request) {
  const guard = await guardAuthRequest(request, ROUTE_PATH);
  if (!guard.ok) {
    return guard.response;
  }

  let body: { egn?: unknown };
  try {
    body = (await request.json()) as { egn?: unknown };
  } catch {
    recordFailedAttempt(guard.clientIp);
    await appendAuditLogLocked(prisma, {
      eventType: "ENROLLMENT_OTP_REJECTED",
      metadataJson: {
        route: ROUTE_PATH,
        ipHash: guard.ipHash,
        reason: "MALFORMED_JSON",
      },
    });
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  const rawEgn = typeof body.egn === "string" ? body.egn.trim() : "";

  const referenceElection = await findReferenceElection(prisma);
  if (!referenceElection) {
    recordFailedAttempt(guard.clientIp);
    const dummy = createDummyEnrollmentOtp();
    await appendAuditLogLocked(prisma, {
      eventType: "ENROLLMENT_OTP_REJECTED",
      metadataJson: {
        route: ROUTE_PATH,
        ipHash: guard.ipHash,
        reason: "NO_ACTIVE_OR_UPCOMING_ELECTION",
      },
    });
    return NextResponse.json({
      message: GENERIC_ENROLLMENT_MESSAGE,
      enrollmentToken: dummy.enrollmentToken,
    });
  }

  const validation = validateEgnForElection(
    rawEgn,
    referenceElection.election_date
  );
  if (!validation.valid) {
    recordFailedAttempt(guard.clientIp);
    const dummy = createDummyEnrollmentOtp();
    await appendAuditLogLocked(prisma, {
      electionId: referenceElection.id,
      eventType: "ENROLLMENT_OTP_REJECTED",
      metadataJson: {
        route: ROUTE_PATH,
        ipHash: guard.ipHash,
        reason: validation.errorCode,
      },
    });
    return NextResponse.json({
      message: GENERIC_ENROLLMENT_MESSAGE,
      enrollmentToken: dummy.enrollmentToken,
    });
  }

  // Security Invariant #2: Hash EGN in memory and never persist or log raw EGN
  const egnHash = hashEgn(rawEgn);

  const citizen = await prisma.citizenRegistry.findUnique({
    where: { egn_hash: egnHash },
    select: {
      id: true,
      voter_eligibility: {
        where: {
          election_id: referenceElection.id,
          is_eligible: true,
        },
        select: { id: true },
        take: 1,
      },
    },
  });

  if (!citizen || citizen.voter_eligibility.length === 0) {
    recordFailedAttempt(guard.clientIp);
    const dummy = createDummyEnrollmentOtp();
    await appendAuditLogLocked(prisma, {
      electionId: referenceElection.id,
      eventType: "ENROLLMENT_OTP_REJECTED",
      metadataJson: {
        route: ROUTE_PATH,
        ipHash: guard.ipHash,
        reason: citizen ? "NOT_ELIGIBLE" : "CITIZEN_NOT_FOUND",
        ...(citizen ? { citizenId: citizen.id } : {}),
      },
    });
    return NextResponse.json({
      message: GENERIC_ENROLLMENT_MESSAGE,
      enrollmentToken: dummy.enrollmentToken,
    });
  }

  const { enrollmentToken, otp } = createEnrollmentOtp(
    citizen.id,
    referenceElection.id
  );

  // Print 6-digit OTP in server terminal for local testing (NEVER print raw EGN)
  console.info(
    `[DEV MODE OTP] Citizen ${citizen.id.slice(0, 8)}... | Verification Code: ${otp} (valid for 5 minutes)`
  );

  await appendAuditLogLocked(prisma, {
    electionId: referenceElection.id,
    eventType: "ENROLLMENT_OTP_ISSUED",
    metadataJson: {
      route: ROUTE_PATH,
      citizenId: citizen.id,
      ipHash: guard.ipHash,
    },
  });

  const isDevMode = process.env.NODE_ENV !== "production";

  return NextResponse.json({
    message: GENERIC_ENROLLMENT_MESSAGE,
    enrollmentToken,
    ...(isDevMode ? { devOtp: otp } : {}),
  });
}
