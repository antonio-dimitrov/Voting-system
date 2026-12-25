import { SignJWT, jwtVerify } from "jose";

export const SESSION_COOKIE_NAME = "evoting_session";
export const SESSION_TTL_SECONDS = 15 * 60; // 15 minutes
const MIN_JWT_SECRET_LENGTH = 32;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface VoterSessionPayload {
  citizen_id: string;
}

function getJwtSecretBytes(secretOverride?: string): Uint8Array {
  const secret = secretOverride ?? process.env.JWT_SECRET;
  if (!secret || secret.length < MIN_JWT_SECRET_LENGTH) {
    throw new Error(
      `JWT_SECRET must be configured with at least ${MIN_JWT_SECRET_LENGTH} characters.`
    );
  }
  return new TextEncoder().encode(secret);
}

/**
 * Signs an Edge-compatible HS256 JWT containing ONLY `citizen_id` (plus standard `iat` and `exp`).
 * Expires in 15 minutes.
 */
export async function createSessionToken(
  citizenId: string,
  secretOverride?: string
): Promise<string> {
  if (!UUID_REGEX.test(citizenId)) {
    throw new Error("Invalid citizen_id format for session token.");
  }

  const secretKey = getJwtSecretBytes(secretOverride);

  return new SignJWT({ citizen_id: citizenId })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
    .sign(secretKey);
}

/**
 * Verifies an Edge-compatible session JWT and returns strictly `{ citizen_id }` or `null`.
 */
export async function verifySessionToken(
  token: string,
  secretOverride?: string
): Promise<VoterSessionPayload | null> {
  if (!token || typeof token !== "string") {
    return null;
  }

  try {
    const secretKey = getJwtSecretBytes(secretOverride);
    const { payload } = await jwtVerify(token, secretKey, {
      algorithms: ["HS256"],
    });

    const citizenId = payload.citizen_id;
    if (typeof citizenId !== "string" || !UUID_REGEX.test(citizenId)) {
      return null;
    }

    return { citizen_id: citizenId };
  } catch {
    return null;
  }
}

export function getSessionCookieOptions() {
  return {
    name: SESSION_COOKIE_NAME,
    httpOnly: true,
    sameSite: "strict" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  };
}

export function getClearedSessionCookieOptions() {
  return {
    name: SESSION_COOKIE_NAME,
    value: "",
    httpOnly: true,
    sameSite: "strict" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  };
}
