import { NextResponse } from "next/server";
import { appendAuditLogLocked } from "@/lib/audit";
import { prisma } from "@/lib/prisma";
import { extractClientIp, hashClientIp } from "@/lib/security";
import {
  getClearedSessionCookieOptions,
  getVoterSession,
} from "@/lib/session";

const ROUTE_PATH = "/api/auth/logout";

export async function POST(request: Request) {
  const session = await getVoterSession();
  const ipHash = hashClientIp(extractClientIp(request.headers));

  if (session) {
    try {
      await appendAuditLogLocked(prisma, {
        eventType: "LOGOUT",
        metadataJson: {
          route: ROUTE_PATH,
          citizenId: session.citizen_id,
          ipHash,
        },
      });
    } catch {
      // Always clear the session cookie even if audit logging fails transiently
    }
  }

  const response = NextResponse.json({ loggedOut: true });
  response.cookies.set(getClearedSessionCookieOptions());
  return response;
}
