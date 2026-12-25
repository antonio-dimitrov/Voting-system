import crypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MixBatchBuffer,
  secureShuffleInPlace,
  validateAndSanitizeBallotPayload,
} from "../apps/relay/src/mix-buffer";
import {
  createRelayServer,
  STRIPPED_CLIENT_HEADERS,
} from "../apps/relay/src/server";

const ELECTION_ID = "11111111-1111-4111-8111-111111111111";

function buildValidBallotPayload(seed: number) {
  const preparedMsg = crypto
    .createHash("sha256")
    .update(`token-${seed}`)
    .digest()
    .toString("base64");
  const signature = Buffer.alloc(256, seed & 0xff).toString("base64");
  const encryptedVote = Buffer.alloc(256, (seed + 7) & 0xff).toString("base64");
  const receiptHash = crypto
    .createHash("sha256")
    .update(encryptedVote, "utf8")
    .digest("hex");

  return {
    electionId: ELECTION_ID,
    preparedMsg,
    signature,
    encryptedVote,
    receiptHash,
  };
}

describe("Stateless Mix-Relay Service (apps/relay)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("handles CORS preflight for http://localhost:3000 without Allow-Credentials", async () => {
    const { app } = createRelayServer({
      allowedOrigin: "http://localhost:3000",
      nodeEnv: "test",
    });

    const res = await app.inject({
      method: "OPTIONS",
      url: "/relay/cast",
      headers: { origin: "http://localhost:3000" },
    });

    expect(res.statusCode).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe(
      "http://localhost:3000"
    );
    expect(res.headers["access-control-allow-credentials"]).toBeUndefined();
    await app.close();
  });

  it("strips identifying headers & extra fields, queues without immediate forward, and returns 202", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ success: true }), { status: 200 })
    );
    const { app, mixBuffer } = createRelayServer({
      ballotBoxUrl: "http://localhost:3002",
      batchIntervalMs: 10_000,
      allowedOrigin: "http://localhost:3000",
      relayNodeId: "mix-relay-1",
      nodeEnv: "test",
      fetchImpl: fetchMock,
    });

    const valid = buildValidBallotPayload(1);
    let capturedHeaders: Record<string, unknown> = {};
    app.addHook("onResponse", async (request) => {
      if (request.url === "/relay/cast") {
        capturedHeaders = { ...request.headers };
      }
    });

    const res = await app.inject({
      method: "POST",
      url: "/relay/cast",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.42",
        "x-real-ip": "198.51.100.7",
        "user-agent": "Mozilla/5.0 SecretBrowser",
        referer: "http://localhost:3000/vote/123",
        origin: "http://localhost:3000",
        cookie: "evoting_session=secret-jwt-value",
      },
      payload: {
        ...valid,
        extraTracker: "should-be-dropped",
        voterId: "should-be-dropped",
      },
    });

    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ status: "QUEUED_FOR_MIX_BATCH" });
    expect(res.headers["access-control-allow-origin"]).toBe(
      "http://localhost:3000"
    );
    expect(res.headers["access-control-allow-credentials"]).toBeUndefined();

    // Must NOT forward immediately on POST /relay/cast
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mixBuffer.getQueuedCount()).toBe(1);

    // All client-identifying headers must have been stripped
    for (const header of STRIPPED_CLIENT_HEADERS) {
      expect(capturedHeaders[header]).toBeUndefined();
    }

    // Flush and verify only the 5 sanitized fields & standardized headers leave the Relay
    await mixBuffer.flushBatch();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://localhost:3002/api/cast");
    expect(init?.headers).toEqual({
      "Content-Type": "application/json",
      "X-Relay-Node": "mix-relay-1",
    });
    expect(JSON.parse(String(init?.body))).toEqual(valid);
    expect(mixBuffer.getQueuedCount()).toBe(0);

    await app.close();
  });

  it("rejects malformed payloads and mismatched receiptHash with 400", async () => {
    const valid = buildValidBallotPayload(2);
    expect(validateAndSanitizeBallotPayload(null).valid).toBe(false);
    expect(
      validateAndSanitizeBallotPayload({
        ...valid,
        receiptHash: "0".repeat(64),
      }).valid
    ).toBe(false);

    const { app, mixBuffer } = createRelayServer({ nodeEnv: "test" });
    const res = await app.inject({
      method: "POST",
      url: "/relay/cast",
      payload: {
        ...valid,
        receiptHash: "f".repeat(64),
      },
    });
    expect(res.statusCode).toBe(400);
    expect(mixBuffer.getQueuedCount()).toBe(0);
    await app.close();
  });

  it("GET /relay/status exposes ONLY queuedCount and batchIntervalMs in dev and 404 in production", async () => {
    const devServer = createRelayServer({
      batchIntervalMs: 10_000,
      nodeEnv: "development",
    });
    devServer.mixBuffer.enqueue(buildValidBallotPayload(3));

    const statusRes = await devServer.app.inject({
      method: "GET",
      url: "/relay/status",
    });
    expect(statusRes.statusCode).toBe(200);
    const statusJson = statusRes.json() as Record<string, unknown>;
    expect(Object.keys(statusJson).sort()).toEqual([
      "batchIntervalMs",
      "queuedCount",
    ]);
    expect(statusJson).toEqual({ queuedCount: 1, batchIntervalMs: 10_000 });
    await devServer.app.close();

    const prodServer = createRelayServer({ nodeEnv: "production" });
    const prodRes = await prodServer.app.inject({
      method: "GET",
      url: "/relay/status",
    });
    expect(prodRes.statusCode).toBe(404);
    await prodServer.app.close();
  });

  it("shuffles a batch of 20 ballots via crypto.randomInt Fisher-Yates before forwarding", async () => {
    const original = Array.from({ length: 20 }, (_, i) => i);
    const shuffledCopy = secureShuffleInPlace([...original]);
    expect(shuffledCopy.sort((a, b) => a - b)).toEqual(original);

    const receivedReceiptOrder: string[] = [];
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { receiptHash: string };
      receivedReceiptOrder.push(body.receiptHash);
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    });

    const buffer = new MixBatchBuffer({
      ballotBoxUrl: "http://localhost:3002",
      batchIntervalMs: 10_000,
      relayNodeId: "mix-relay-1",
      fetchImpl: fetchMock,
    });

    const inputOrder: string[] = [];
    for (let i = 1; i <= 20; i++) {
      const ballot = buildValidBallotPayload(i);
      inputOrder.push(ballot.receiptHash);
      buffer.enqueue(ballot);
    }

    const result = await buffer.flushBatch();
    expect(result).toEqual({
      flushedCount: 20,
      succeededCount: 20,
      failedCount: 0,
    });
    expect(buffer.getQueuedCount()).toBe(0);
    expect(receivedReceiptOrder).toHaveLength(20);
    expect([...receivedReceiptOrder].sort()).toEqual([...inputOrder].sort());
    // Probability of 20-element CSPRNG Fisher-Yates yielding exact identity order is 1/20! (~4e-19)
    expect(receivedReceiptOrder).not.toEqual(inputOrder);
  });

  it("automatically flushes on interval and re-queues transient 5xx/network failures", async () => {
    vi.useFakeTimers();
    let callCount = 0;
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response("upstream error", { status: 503 });
      }
      if (callCount === 2) {
        throw new Error("ECONNREFUSED");
      }
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    });

    const buffer = new MixBatchBuffer({
      ballotBoxUrl: "http://localhost:3002",
      batchIntervalMs: 10_000,
      fetchImpl: fetchMock,
    });

    buffer.enqueue(buildValidBallotPayload(10));
    buffer.enqueue(buildValidBallotPayload(11));
    buffer.start();

    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Both failed transiently, so both must remain queued for retry
    expect(buffer.getQueuedCount()).toBe(2);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(buffer.getQueuedCount()).toBe(0);

    buffer.stop();
  });
});
