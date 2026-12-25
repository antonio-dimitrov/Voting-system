import crypto from "node:crypto";
import { decodeJwt } from "jose";
import { describe, expect, it } from "vitest";
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  createSessionToken,
  getClearedSessionCookieOptions,
  getSessionCookieOptions,
  verifySessionToken,
} from "../apps/authority/lib/jwt";

const TEST_SECRET = crypto.randomBytes(32).toString("hex");
const TEST_CITIZEN_ID = "11111111-2222-4333-8444-555555555555";

describe("Edge-Compatible Session JWT Helpers (jose)", () => {
  it("issues a 15-minute JWT containing ONLY citizen_id (+ standard iat/exp)", async () => {
    const token = await createSessionToken(TEST_CITIZEN_ID, TEST_SECRET);
    const decoded = decodeJwt(token);

    expect(Object.keys(decoded).sort()).toEqual(["citizen_id", "exp", "iat"]);
    expect(decoded.citizen_id).toBe(TEST_CITIZEN_ID);
    expect(typeof decoded.iat).toBe("number");
    expect(typeof decoded.exp).toBe("number");
    expect(decoded.exp! - decoded.iat!).toBe(SESSION_TTL_SECONDS);
    expect(SESSION_TTL_SECONDS).toBe(900);

    const verified = await verifySessionToken(token, TEST_SECRET);
    expect(verified).toEqual({ citizen_id: TEST_CITIZEN_ID });
  });

  it("rejects tampered tokens and tokens signed with a different secret", async () => {
    const token = await createSessionToken(TEST_CITIZEN_ID, TEST_SECRET);
    const otherSecret = crypto.randomBytes(32).toString("hex");

    expect(await verifySessionToken(token, otherSecret)).toBeNull();

    const parts = token.split(".");
    const tampered = `${parts[0]}.${parts[1]}.tamperedSignature`;
    expect(await verifySessionToken(tampered, TEST_SECRET)).toBeNull();
  });

  it("rejects non-UUID citizen_id values and short secrets", async () => {
    await expect(
      createSessionToken("not-a-uuid", TEST_SECRET)
    ).rejects.toThrow(/Invalid citizen_id/);

    await expect(
      createSessionToken(TEST_CITIZEN_ID, "too-short")
    ).rejects.toThrow(/JWT_SECRET/);
  });

  it("configures HttpOnly, SameSite=Strict, 15-minute session cookies", () => {
    const opts = getSessionCookieOptions();
    expect(opts.name).toBe(SESSION_COOKIE_NAME);
    expect(opts.httpOnly).toBe(true);
    expect(opts.sameSite).toBe("strict");
    expect(opts.maxAge).toBe(900);
    expect(opts.path).toBe("/");

    const cleared = getClearedSessionCookieOptions();
    expect(cleared.name).toBe(SESSION_COOKIE_NAME);
    expect(cleared.httpOnly).toBe(true);
    expect(cleared.sameSite).toBe("strict");
    expect(cleared.maxAge).toBe(0);
    expect(cleared.value).toBe("");
  });
});
