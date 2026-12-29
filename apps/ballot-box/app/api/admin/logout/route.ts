import { NextResponse } from "next/server";
import { getClearedAdminCookieOptions } from "@/lib/admin-auth";

export async function POST() {
  const response = NextResponse.json(
    { authenticated: false },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
  response.cookies.set(getClearedAdminCookieOptions());
  return response;
}
