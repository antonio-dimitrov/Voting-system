import { NextResponse } from "next/server";

/**
 * Clean CORS headers for anonymous cross-origin requests from the Authority UI
 * (`http://localhost:3000`).
 *
 * ZERO-TRUST GUARANTEE:
 * Intentionally NEVER sets `Access-Control-Allow-Credentials: true` so browsers
 * cannot attach Authority session cookies even if misconfigured.
 */
export function getCorsHeaders(
  request: Request,
  methods = "GET, POST, OPTIONS"
): Record<string, string> {
  const configuredOrigin = (
    process.env.ALLOWED_ORIGIN ?? "http://localhost:3000"
  ).replace(/\/+$/, "");

  const requestOrigin = request.headers.get("origin")?.replace(/\/+$/, "");
  const allowedOrigin =
    requestOrigin && requestOrigin === configuredOrigin
      ? requestOrigin
      : configuredOrigin;

  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Methods": methods,
    "Access-Control-Allow-Headers": "Content-Type",
    Vary: "Origin",
    "Cache-Control": "no-store",
  };
}

export function handleCorsPreflight(
  request: Request,
  methods = "GET, POST, OPTIONS"
): NextResponse {
  return new NextResponse(null, {
    status: 204,
    headers: getCorsHeaders(request, methods),
  });
}
