import { NextResponse } from "next/server";
import {
  extractClientIp,
  hashClientIp,
  logAuthoritySecurityEvent,
} from "@/lib/security";
import {
  getClearedSessionCookieOptions,
  getVoterSession,
} from "@/lib/session";

const ROUTE_PATH = "/api/auth/logout";

export async function POST(request: Request) {
  const session = await getVoterSession();
  const ipHash = hashClientIp(extractClientIp(request.headers));

  if (session) {
    logAuthoritySecurityEvent("LOGOUT", {
      route: ROUTE_PATH,
      citizenId: session.citizen_id,
      ipHash,
    });
  }

  const response = NextResponse.json({ loggedOut: true });
  response.cookies.set(getClearedSessionCookieOptions());
  return response;
}
