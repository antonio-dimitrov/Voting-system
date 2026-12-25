import { NextResponse } from "next/server";
import { getOrCreateActiveBlindKey } from "@/lib/blind-authority";

function getCorsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get("origin");
  const ballotBoxOrigin = (
    process.env.BALLOT_BOX_URL ??
    process.env.NEXT_PUBLIC_BALLOT_BOX_URL ??
    "http://localhost:3002"
  ).replace(/\/+$/, "");

  const allowedOrigins = new Set([
    "http://localhost:3000",
    ballotBoxOrigin,
  ]);

  const allowOrigin =
    origin && allowedOrigins.has(origin) ? origin : ballotBoxOrigin;

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    Vary: "Origin",
    "Cache-Control": "no-store",
  };
}

export async function OPTIONS(request: Request) {
  return new NextResponse(null, {
    status: 204,
    headers: getCorsHeaders(request),
  });
}

/**
 * Exposes the Authority's active 2048-bit RFC 9474 Blind RSA SPKI public key
 * (`RSABSSA-SHA384-PSS-Randomized`) so browsers can blind tokens and Ballot Box
 * can fetch/pin the key for mathematical verification.
 */
export async function GET(request: Request) {
  const key = await getOrCreateActiveBlindKey();

  return NextResponse.json(
    {
      keyId: key.keyId,
      suite: key.suite,
      publicKeyPem: key.publicKeyPem,
    },
    {
      status: 200,
      headers: getCorsHeaders(request),
    }
  );
}
