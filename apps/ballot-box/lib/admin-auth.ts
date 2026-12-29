import crypto from "node:crypto";
import { cookies } from "next/headers";

export const ADMIN_COOKIE_NAME = "evoting_admin_session";
const ADMIN_SESSION_TTL_SECONDS = 8 * 60 * 60; // 8 hours

function getConfiguredAdminPassword(): string | null {
  const password = process.env.ADMIN_PASSWORD;
  if (!password || password.length === 0) {
    return null;
  }
  return password;
}

function getSigningKey(adminPassword: string): Buffer {
  return crypto
    .createHash("sha256")
    .update(`evoting-admin-session-v1:${adminPassword}`, "utf8")
    .digest();
}

export function verifyAdminPassword(candidate: string): boolean {
  const configured = getConfiguredAdminPassword();
  if (!configured || typeof candidate !== "string" || candidate.length === 0) {
    return false;
  }

  const candidateHash = crypto
    .createHash("sha256")
    .update(candidate, "utf8")
    .digest();
  const configuredHash = crypto
    .createHash("sha256")
    .update(configured, "utf8")
    .digest();

  return crypto.timingSafeEqual(candidateHash, configuredHash);
}

export function createAdminSessionToken(): string | null {
  const configured = getConfiguredAdminPassword();
  if (!configured) {
    return null;
  }

  const exp = Math.floor(Date.now() / 1000) + ADMIN_SESSION_TTL_SECONDS;
  const payload = String(exp);
  const sig = crypto
    .createHmac("sha256", getSigningKey(configured))
    .update(payload, "utf8")
    .digest("base64url");

  return `${payload}.${sig}`;
}

export function verifyAdminSessionToken(token: string | undefined): boolean {
  const configured = getConfiguredAdminPassword();
  if (!configured || !token || typeof token !== "string") {
    return false;
  }

  const parts = token.split(".");
  if (parts.length !== 2) {
    return false;
  }

  const [payload, sig] = parts;
  if (!/^\d+$/.test(payload) || !sig) {
    return false;
  }

  const exp = Number.parseInt(payload, 10);
  if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) {
    return false;
  }

  const expectedSig = crypto
    .createHmac("sha256", getSigningKey(configured))
    .update(payload, "utf8")
    .digest("base64url");

  const sigBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expectedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(sigBuf, expectedBuf);
}

export function getAdminCookieOptions() {
  return {
    name: ADMIN_COOKIE_NAME,
    httpOnly: true,
    sameSite: "strict" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: ADMIN_SESSION_TTL_SECONDS,
  };
}

export function getClearedAdminCookieOptions() {
  return {
    name: ADMIN_COOKIE_NAME,
    value: "",
    httpOnly: true,
    sameSite: "strict" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  };
}

export async function isAdminAuthenticated(): Promise<boolean> {
  const cookieStore = await cookies();
  const token = cookieStore.get(ADMIN_COOKIE_NAME)?.value;
  return verifyAdminSessionToken(token);
}
