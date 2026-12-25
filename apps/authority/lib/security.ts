import crypto from "node:crypto";
import { NextResponse } from "next/server";

export const RATE_LIMIT_MAX_FAILED_ATTEMPTS = 5;
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

interface RateLimitEntry {
  failedTimestamps: number[];
}

const globalForSecurity = globalThis as unknown as {
  evotingRateLimitStore?: Map<string, RateLimitEntry>;
};

function getRateLimitStore(): Map<string, RateLimitEntry> {
  if (!globalForSecurity.evotingRateLimitStore) {
    globalForSecurity.evotingRateLimitStore = new Map<string, RateLimitEntry>();
  }
  return globalForSecurity.evotingRateLimitStore;
}

/**
 * Resets the in-memory rate limiter store (intended for unit tests).
 */
export function resetRateLimitStore(): void {
  getRateLimitStore().clear();
}

/**
 * Structured non-PII security event log for the isolated Authority service.
 * NEVER pass raw EGNs, PIN1/PIN2/PUK, blinded tokens, or ballot choices.
 */
export function logAuthoritySecurityEvent(
  eventType: string,
  metadata: Record<string, string | number | boolean | null | undefined>
): void {
  if (process.env.VITEST) {
    return;
  }
  console.warn(
    JSON.stringify({
      service: "authority",
      eventType,
      timestamp: new Date().toISOString(),
      ...metadata,
    })
  );
}

/**
 * Extracts a normalized client IP address from request headers.
 * Falls back to 127.0.0.1 for local Next.js requests without proxy headers.
 */
export function extractClientIp(headers: Headers): string {
  const forwardedFor = headers.get("x-forwarded-for");
  if (forwardedFor) {
    const first = forwardedFor.split(",")[0]?.trim();
    if (first) {
      return first;
    }
  }

  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) {
    return realIp;
  }

  const cfConnectingIp = headers.get("cf-connecting-ip")?.trim();
  if (cfConnectingIp) {
    return cfConnectingIp;
  }

  return "127.0.0.1";
}

/**
 * Produces a privacy-preserving SHA-256 hash prefix of the client IP for logs.
 */
export function hashClientIp(ip: string): string {
  const salt = process.env.EGN_HASH_SALT ?? "local-dev-ip-audit-salt";
  return crypto
    .createHash("sha256")
    .update(`${salt}:ip:${ip}`, "utf8")
    .digest("hex")
    .slice(0, 24);
}

function pruneEntry(entry: RateLimitEntry, now: number): number[] {
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  entry.failedTimestamps = entry.failedTimestamps.filter((ts) => ts > cutoff);
  return entry.failedTimestamps;
}

function pruneStoreIfLarge(store: Map<string, RateLimitEntry>, now: number): void {
  if (store.size < 500) {
    return;
  }
  for (const [key, entry] of store.entries()) {
    if (pruneEntry(entry, now).length === 0) {
      store.delete(key);
    }
  }
}

export interface RateLimitStatus {
  allowed: boolean;
  failedAttempts: number;
  remainingAttempts: number;
  retryAfterSeconds: number;
}

/**
 * Checks whether the IP is currently allowed under the 5 failed attempts / 15 min sliding window.
 */
export function checkRateLimit(
  ip: string,
  now: number = Date.now()
): RateLimitStatus {
  const store = getRateLimitStore();
  pruneStoreIfLarge(store, now);

  const entry = store.get(ip);
  if (!entry) {
    return {
      allowed: true,
      failedAttempts: 0,
      remainingAttempts: RATE_LIMIT_MAX_FAILED_ATTEMPTS,
      retryAfterSeconds: 0,
    };
  }

  const active = pruneEntry(entry, now);
  if (active.length === 0) {
    store.delete(ip);
    return {
      allowed: true,
      failedAttempts: 0,
      remainingAttempts: RATE_LIMIT_MAX_FAILED_ATTEMPTS,
      retryAfterSeconds: 0,
    };
  }

  if (active.length >= RATE_LIMIT_MAX_FAILED_ATTEMPTS) {
    const oldestRelevant = active[0];
    const retryAfterMs = Math.max(1000, oldestRelevant + RATE_LIMIT_WINDOW_MS - now);
    return {
      allowed: false,
      failedAttempts: active.length,
      remainingAttempts: 0,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
    };
  }

  return {
    allowed: true,
    failedAttempts: active.length,
    remainingAttempts: RATE_LIMIT_MAX_FAILED_ATTEMPTS - active.length,
    retryAfterSeconds: 0,
  };
}

/**
 * Records a failed authentication/OTP attempt for an IP address.
 */
export function recordFailedAttempt(
  ip: string,
  now: number = Date.now()
): RateLimitStatus {
  const store = getRateLimitStore();
  pruneStoreIfLarge(store, now);

  const entry = store.get(ip) ?? { failedTimestamps: [] };
  pruneEntry(entry, now);
  entry.failedTimestamps.push(now);
  store.set(ip, entry);

  return checkRateLimit(ip, now);
}

const AUTOMATED_UA_PATTERNS: ReadonlyArray<{ name: string; regex: RegExp }> = [
  { name: "curl", regex: /\bcurl\//i },
  { name: "wget", regex: /\bwget\b/i },
  { name: "python-requests", regex: /python-requests|python-urllib|aiohttp|httpx/i },
  { name: "go-http-client", regex: /go-http-client/i },
  { name: "java-client", regex: /\bjava\/|apache-httpclient|okhttp/i },
  { name: "node-http-client", regex: /\baxios\/|node-fetch|\bundici\b|got\//i },
  { name: "perl-ruby-php", regex: /libwww-perl|lwp-trivial|ruby|php\//i },
  { name: "headless-browser", regex: /headlesschrome|phantomjs|slimerjs/i },
  { name: "browser-automation", regex: /selenium|webdriver|puppeteer|playwright/i },
  { name: "scraper-bot", regex: /scrapy|crawler|spider|httpclient|postmanruntime|insomnia/i },
  { name: "datacenter-bot", regex: /\b(?:bot|crawl|scrape|fetch|probe|scanner)\b/i },
];

export interface UserAgentCheckResult {
  blocked: boolean;
  reason?: string;
  matchedPattern?: string;
}

/**
 * Basic datacenter and automated bot User-Agent filter.
 */
export function detectAutomatedUserAgent(
  userAgent: string | null
): UserAgentCheckResult {
  const trimmed = userAgent?.trim() ?? "";
  if (trimmed.length === 0) {
    return {
      blocked: true,
      reason: "MISSING_USER_AGENT",
      matchedPattern: "empty",
    };
  }

  for (const pattern of AUTOMATED_UA_PATTERNS) {
    if (pattern.regex.test(trimmed)) {
      return {
        blocked: true,
        reason: "AUTOMATED_USER_AGENT",
        matchedPattern: pattern.name,
      };
    }
  }

  return { blocked: false };
}

export interface AuthGuardSuccess {
  ok: true;
  clientIp: string;
  ipHash: string;
}

export interface AuthGuardFailure {
  ok: false;
  response: NextResponse;
}

/**
 * Applies bot User-Agent filtering and IP failed-attempt rate limiting to auth endpoints.
 */
export async function guardAuthRequest(
  request: Request,
  route: string
): Promise<AuthGuardSuccess | AuthGuardFailure> {
  const clientIp = extractClientIp(request.headers);
  const ipHash = hashClientIp(clientIp);
  const userAgent = request.headers.get("user-agent");

  const uaCheck = detectAutomatedUserAgent(userAgent);
  if (uaCheck.blocked) {
    logAuthoritySecurityEvent("AUTH_BOT_UA_BLOCKED", {
      route,
      ipHash,
      reason: uaCheck.reason ?? "AUTOMATED_USER_AGENT",
      matchedPattern: uaCheck.matchedPattern ?? "unknown",
    });

    return {
      ok: false,
      response: NextResponse.json(
        { error: "Automated or unsupported clients are not permitted." },
        { status: 403 }
      ),
    };
  }

  const rateStatus = checkRateLimit(clientIp);
  if (!rateStatus.allowed) {
    logAuthoritySecurityEvent("AUTH_RATE_LIMIT_BLOCKED", {
      route,
      ipHash,
      failedAttempts: rateStatus.failedAttempts,
      retryAfterSeconds: rateStatus.retryAfterSeconds,
    });

    return {
      ok: false,
      response: NextResponse.json(
        {
          error:
            "Too many failed attempts from this address. Please try again later.",
          retryAfterSeconds: rateStatus.retryAfterSeconds,
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(rateStatus.retryAfterSeconds),
          },
        }
      ),
    };
  }

  return { ok: true, clientIp, ipHash };
}
