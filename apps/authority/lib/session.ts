import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  SESSION_COOKIE_NAME,
  verifySessionToken,
  type VoterSessionPayload,
} from "./jwt";

export {
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  createSessionToken,
  verifySessionToken,
  getSessionCookieOptions,
  getClearedSessionCookieOptions,
  type VoterSessionPayload,
} from "./jwt";

/**
 * Reads and verifies the short-lived HttpOnly voter session cookie on the server.
 * Returns `{ citizen_id }` if valid, or `null` if unauthenticated or expired.
 */
export async function getVoterSession(): Promise<VoterSessionPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) {
    return null;
  }

  return verifySessionToken(token);
}

/**
 * Server-side session verification helper for protected pages.
 * Redirects unauthenticated visitors to `/login`.
 */
export async function requireVoterSession(): Promise<VoterSessionPayload> {
  const session = await getVoterSession();
  if (!session) {
    redirect("/login");
  }
  return session;
}
