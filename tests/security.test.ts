import { beforeEach, describe, expect, it } from "vitest";
import {
  RATE_LIMIT_MAX_FAILED_ATTEMPTS,
  RATE_LIMIT_WINDOW_MS,
  checkRateLimit,
  detectAutomatedUserAgent,
  extractClientIp,
  recordFailedAttempt,
  resetRateLimitStore,
} from "../apps/authority/lib/security";

describe("Security Hardening: IP Rate Limiting & Bot User-Agent Filtering", () => {
  beforeEach(() => {
    resetRateLimitStore();
  });

  it("enforces max 5 failed attempts per 15 minutes per IP and resets after window", () => {
    const ip = "203.0.113.42";
    const start = 1_700_000_000_000;

    expect(checkRateLimit(ip, start).allowed).toBe(true);

    for (let i = 1; i < RATE_LIMIT_MAX_FAILED_ATTEMPTS; i += 1) {
      const status = recordFailedAttempt(ip, start + i * 1000);
      expect(status.allowed).toBe(true);
      expect(status.failedAttempts).toBe(i);
    }

    // 5th failed attempt hits the threshold -> subsequent checks are blocked
    const fifth = recordFailedAttempt(ip, start + 5000);
    expect(fifth.allowed).toBe(false);
    expect(fifth.failedAttempts).toBe(5);
    expect(fifth.retryAfterSeconds).toBeGreaterThan(0);

    // Different IP remains unaffected
    expect(checkRateLimit("198.51.100.7", start + 6000).allowed).toBe(true);

    // After 15 minutes + 1ms from the oldest attempt, the window clears
    const afterWindow = start + 1000 + RATE_LIMIT_WINDOW_MS + 1;
    const recovered = checkRateLimit(ip, afterWindow);
    expect(recovered.allowed).toBe(true);
    expect(recovered.remainingAttempts).toBeGreaterThan(0);
  });

  it("blocks automated, headless, CLI, and missing User-Agents", () => {
    const blockedAgents = [
      null,
      "",
      "   ",
      "curl/8.4.0",
      "Wget/1.21.4",
      "python-requests/2.31.0",
      "Go-http-client/1.1",
      "Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/121.0.0.0 Safari/537.36",
      "Mozilla/5.0 Puppeteer/21.0",
      "Playwright/1.44",
      "Scrapy/2.11.0 (+https://scrapy.org)",
      "axios/1.7.0",
    ];

    for (const ua of blockedAgents) {
      expect(detectAutomatedUserAgent(ua).blocked).toBe(true);
    }
  });

  it("allows standard desktop and mobile browser User-Agents", () => {
    const allowedAgents = [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
    ];

    for (const ua of allowedAgents) {
      expect(detectAutomatedUserAgent(ua).blocked).toBe(false);
    }
  });

  it("extracts client IP cleanly from proxy headers with localhost fallback", () => {
    expect(
      extractClientIp(
        new Headers({ "x-forwarded-for": "198.51.100.10, 10.0.0.1" })
      )
    ).toBe("198.51.100.10");

    expect(extractClientIp(new Headers({ "x-real-ip": "203.0.113.9" }))).toBe(
      "203.0.113.9"
    );

    expect(extractClientIp(new Headers())).toBe("127.0.0.1");
  });
});
