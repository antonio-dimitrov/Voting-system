import { NextResponse } from "next/server";
import {
  generateCardNumber,
  generatePin1,
  generatePin2,
  generatePuk,
  hashCardSecret,
  validateEcP256PublicKeyPem,
  verifyEnrollmentOtp,
} from "@/lib/eid";
import { prisma } from "@/lib/prisma";
import {
  guardAuthRequest,
  logAuthoritySecurityEvent,
  recordFailedAttempt,
} from "@/lib/security";

const ROUTE_PATH = "/api/auth/enroll/issue-card";

export async function POST(request: Request) {
  const guard = await guardAuthRequest(request, ROUTE_PATH);
  if (!guard.ok) {
    return guard.response;
  }

  let body: {
    enrollmentToken?: unknown;
    otp?: unknown;
    authPublicKey?: unknown;
    signPublicKey?: unknown;
  };

  try {
    body = (await request.json()) as {
      enrollmentToken?: unknown;
      otp?: unknown;
      authPublicKey?: unknown;
      signPublicKey?: unknown;
    };
  } catch {
    recordFailedAttempt(guard.clientIp);
    logAuthoritySecurityEvent("VIRTUAL_CARD_ISSUANCE_FAILED", {
      route: ROUTE_PATH,
      ipHash: guard.ipHash,
      reason: "MALFORMED_JSON",
    });
    return NextResponse.json(
      { error: "Invalid request payload." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const enrollmentToken =
    typeof body.enrollmentToken === "string" ? body.enrollmentToken.trim() : "";
  const otp = typeof body.otp === "string" ? body.otp.trim() : "";
  const authPublicKey =
    typeof body.authPublicKey === "string" ? body.authPublicKey.trim() : "";
  const signPublicKey =
    typeof body.signPublicKey === "string" ? body.signPublicKey.trim() : "";

  if (
    !validateEcP256PublicKeyPem(authPublicKey) ||
    !validateEcP256PublicKeyPem(signPublicKey) ||
    authPublicKey === signPublicKey
  ) {
    recordFailedAttempt(guard.clientIp);
    logAuthoritySecurityEvent("VIRTUAL_CARD_ISSUANCE_FAILED", {
      route: ROUTE_PATH,
      ipHash: guard.ipHash,
      reason: "INVALID_ECDSA_PUBLIC_KEYS",
    });
    return NextResponse.json(
      {
        error:
          "Distinct, valid ECDSA P-256 authentication and signing public keys are required.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const verification = verifyEnrollmentOtp(enrollmentToken, otp);
  if (!verification.valid) {
    recordFailedAttempt(guard.clientIp);
    logAuthoritySecurityEvent("ENROLLMENT_OTP_FAILED", {
      route: ROUTE_PATH,
      electionId: verification.electionId ?? null,
      ipHash: guard.ipHash,
      reason: verification.reason,
    });
    return NextResponse.json(
      { error: "Invalid or expired verification code." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const citizen = await prisma.citizenRegistry.findUnique({
    where: { id: verification.citizenId },
    select: {
      id: true,
      full_name: true,
      virtual_id_card: {
        select: { id: true },
      },
    },
  });

  if (!citizen) {
    recordFailedAttempt(guard.clientIp);
    logAuthoritySecurityEvent("VIRTUAL_CARD_ISSUANCE_FAILED", {
      route: ROUTE_PATH,
      electionId: verification.electionId,
      ipHash: guard.ipHash,
      reason: "CITIZEN_MISSING",
    });
    return NextResponse.json(
      { error: "Unable to issue Virtual ID Card." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  // Generate random 4-digit PIN1, 5-digit PIN2, and 8-digit PUK.
  // Persist ONLY per-secret salted SHA-256 hashes on the server.
  const pin1 = generatePin1();
  const pin2 = generatePin2();
  const puk = generatePuk();

  const pin1Hash = hashCardSecret(pin1);
  const pin2Hash = hashCardSecret(pin2);
  const pukHash = hashCardSecret(puk);
  const reissued = Boolean(citizen.virtual_id_card);

  let issuedCard: { card_number: string; created_at: Date } | null = null;

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidateCardNumber = generateCardNumber();
    try {
      issuedCard = await prisma.virtualIdCard.upsert({
        where: { citizen_id: citizen.id },
        update: {
          card_number: candidateCardNumber,
          auth_public_key: authPublicKey,
          sign_public_key: signPublicKey,
          pin1_hash: pin1Hash,
          pin2_hash: pin2Hash,
          puk_hash: pukHash,
          pin1_attempts: 0,
          pin2_attempts: 0,
          is_locked: false,
          created_at: new Date(),
        },
        create: {
          citizen_id: citizen.id,
          card_number: candidateCardNumber,
          auth_public_key: authPublicKey,
          sign_public_key: signPublicKey,
          pin1_hash: pin1Hash,
          pin2_hash: pin2Hash,
          puk_hash: pukHash,
          pin1_attempts: 0,
          pin2_attempts: 0,
          is_locked: false,
        },
        select: {
          card_number: true,
          created_at: true,
        },
      });
      logAuthoritySecurityEvent("VIRTUAL_CARD_ISSUED", {
        route: ROUTE_PATH,
        electionId: verification.electionId,
        citizenId: citizen.id,
        cardNumber: issuedCard.card_number,
        reissued,
        ipHash: guard.ipHash,
      });
      break;
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === "P2002" && attempt < 4) {
        continue;
      }
      throw err;
    }
  }

  if (!issuedCard) {
    return NextResponse.json(
      { error: "Unable to allocate a unique card number. Please try again." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }

  return NextResponse.json(
    {
      issued: true,
      cardNumber: issuedCard.card_number,
      holderName: citizen.full_name,
      issuedAt: issuedCard.created_at.toISOString(),
      pin1,
      pin2,
      puk,
    },
    {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    }
  );
}
