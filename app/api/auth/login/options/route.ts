import { generateAuthenticationOptions } from "@simplewebauthn/server";
import { NextResponse } from "next/server";
import { appendAuditLogLocked } from "@/lib/audit";
import { hashEgn, validateEgnForElection } from "@/lib/egn";
import { prisma } from "@/lib/prisma";
import { guardAuthRequest, recordFailedAttempt } from "@/lib/security";
import {
  findReferenceElection,
  getWebAuthnConfig,
  storeWebAuthnChallenge,
} from "@/lib/webauthn";

const ROUTE_PATH = "/api/auth/login/options";
const GENERIC_LOGIN_ERROR =
  "Unable to start Passkey login. Please verify your EGN is eligible and has an enrolled Passkey.";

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
      eventType: "LOGIN_OPTIONS_FAILED",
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
    await appendAuditLogLocked(prisma, {
      eventType: "LOGIN_OPTIONS_FAILED",
      metadataJson: {
        route: ROUTE_PATH,
        ipHash: guard.ipHash,
        reason: "NO_ACTIVE_OR_UPCOMING_ELECTION",
      },
    });
    return NextResponse.json({ error: GENERIC_LOGIN_ERROR }, { status: 401 });
  }

  const validation = validateEgnForElection(
    rawEgn,
    referenceElection.election_date
  );
  if (!validation.valid) {
    recordFailedAttempt(guard.clientIp);
    await appendAuditLogLocked(prisma, {
      electionId: referenceElection.id,
      eventType: "LOGIN_OPTIONS_FAILED",
      metadataJson: {
        route: ROUTE_PATH,
        ipHash: guard.ipHash,
        reason: validation.errorCode,
      },
    });
    return NextResponse.json({ error: GENERIC_LOGIN_ERROR }, { status: 401 });
  }

  // Security Invariant #2: Hash EGN in memory and discard raw EGN immediately
  const egnHash = hashEgn(rawEgn);

  const citizen = await prisma.citizenRegistry.findUnique({
    where: { egn_hash: egnHash },
    select: {
      id: true,
      webauthn_credentials: {
        select: { credential_id: true },
      },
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

  if (
    !citizen ||
    citizen.voter_eligibility.length === 0 ||
    citizen.webauthn_credentials.length === 0
  ) {
    recordFailedAttempt(guard.clientIp);
    const reason = !citizen
      ? "CITIZEN_NOT_FOUND"
      : citizen.voter_eligibility.length === 0
        ? "NOT_ELIGIBLE"
        : "NO_PASSKEY_ENROLLED";

    await appendAuditLogLocked(prisma, {
      electionId: referenceElection.id,
      eventType: "LOGIN_OPTIONS_FAILED",
      metadataJson: {
        route: ROUTE_PATH,
        ipHash: guard.ipHash,
        reason,
        ...(citizen ? { citizenId: citizen.id } : {}),
      },
    });
    return NextResponse.json({ error: GENERIC_LOGIN_ERROR }, { status: 401 });
  }

  const config = getWebAuthnConfig();
  const options = await generateAuthenticationOptions({
    rpID: config.rpID,
    userVerification: "required",
    allowCredentials: citizen.webauthn_credentials.map((cred) => ({
      id: cred.credential_id,
    })),
  });

  const authToken = storeWebAuthnChallenge(
    "authentication",
    citizen.id,
    options.challenge
  );

  await appendAuditLogLocked(prisma, {
    electionId: referenceElection.id,
    eventType: "LOGIN_CHALLENGE_ISSUED",
    metadataJson: {
      route: ROUTE_PATH,
      citizenId: citizen.id,
      ipHash: guard.ipHash,
    },
  });

  return NextResponse.json({
    authToken,
    options,
  });
}
