import { NextResponse } from "next/server";
import {
  isTestDecreeSignerEnabled,
  signTestDecreePayload,
  validateDecreePayload,
} from "@/lib/decrees";

export async function POST(request: Request) {
  if (!isTestDecreeSignerEnabled()) {
    return NextResponse.json(
      { error: "Test decree signer is disabled in production environments." },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }

  let body: { payload?: unknown };
  try {
    body = (await request.json()) as { payload?: unknown };
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const validation = validateDecreePayload(body.payload ?? body);
  if (!validation.valid) {
    return NextResponse.json(
      { error: validation.error },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const signedEnvelope = signTestDecreePayload(validation.normalized);

  return NextResponse.json(signedEnvelope, {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
