import Fastify, { type FastifyInstance } from "fastify";
import {
  MixBatchBuffer,
  validateAndSanitizeBallotPayload,
} from "./mix-buffer.js";

export const STRIPPED_CLIENT_HEADERS = [
  "x-forwarded-for",
  "x-real-ip",
  "user-agent",
  "referer",
  "origin",
  "cookie",
  "forwarded",
  "via",
  "x-client-ip",
  "cf-connecting-ip",
  "true-client-ip",
] as const;

export interface RelayServerOptions {
  ballotBoxUrl: string;
  batchIntervalMs: number;
  allowedOrigin: string;
  relayNodeId: string;
  nodeEnv: string;
  fetchImpl?: typeof fetch;
}

export interface RelayServerInstance {
  app: FastifyInstance;
  mixBuffer: MixBatchBuffer;
  config: RelayServerOptions;
}

function parseBatchIntervalMs(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }
  return 10_000;
}

export function createRelayServer(
  options: Partial<RelayServerOptions> = {}
): RelayServerInstance {
  const config: RelayServerOptions = {
    ballotBoxUrl: (
      options.ballotBoxUrl ??
      process.env.BALLOT_BOX_URL ??
      "http://localhost:3002"
    ).replace(/\/+$/, ""),
    batchIntervalMs:
      options.batchIntervalMs ??
      parseBatchIntervalMs(process.env.RELAY_BATCH_INTERVAL_MS),
    allowedOrigin: (
      options.allowedOrigin ??
      process.env.ALLOWED_ORIGIN ??
      "http://localhost:3000"
    ).replace(/\/+$/, ""),
    relayNodeId:
      options.relayNodeId ?? process.env.RELAY_NODE_ID ?? "mix-relay-1",
    nodeEnv: options.nodeEnv ?? process.env.NODE_ENV ?? "development",
    fetchImpl: options.fetchImpl,
  };

  // ZERO access logging, ZERO IP logging, ZERO proxy header trust.
  const app = Fastify({
    logger: false,
    trustProxy: false,
  });

  const mixBuffer = new MixBatchBuffer({
    ballotBoxUrl: config.ballotBoxUrl,
    batchIntervalMs: config.batchIntervalMs,
    relayNodeId: config.relayNodeId,
    fetchImpl: config.fetchImpl,
  });

  // Clean CORS policy without Access-Control-Allow-Credentials.
  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("Access-Control-Allow-Origin", config.allowedOrigin);
    reply.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    reply.header("Access-Control-Allow-Headers", "Content-Type");
    reply.header("Vary", "Origin");
    reply.header("Cache-Control", "no-store");
    return payload;
  });

  app.options("/relay/cast", async (_request, reply) => {
    return reply.code(204).send();
  });

  app.options("/relay/status", async (_request, reply) => {
    return reply.code(204).send();
  });

  app.post(
    "/relay/cast",
    {
      preHandler: async (request) => {
        for (const header of STRIPPED_CLIENT_HEADERS) {
          delete request.headers[header];
        }
      },
    },
    async (request, reply) => {
      const validation = validateAndSanitizeBallotPayload(request.body);
      if (!validation.valid) {
        return reply.code(400).send({ error: validation.error });
      }

      mixBuffer.enqueue(validation.payload);

      return reply.code(202).send({ status: "QUEUED_FOR_MIX_BATCH" });
    }
  );

  // Dev-only health endpoint exposing ONLY queue depth and batch interval.
  app.get("/relay/status", async (_request, reply) => {
    if (config.nodeEnv === "production") {
      return reply.code(404).send({ error: "Not found." });
    }

    return reply.code(200).send({
      queuedCount: mixBuffer.getQueuedCount(),
      batchIntervalMs: mixBuffer.getBatchIntervalMs(),
    });
  });

  app.addHook("onClose", async () => {
    mixBuffer.stop();
  });

  return { app, mixBuffer, config };
}
