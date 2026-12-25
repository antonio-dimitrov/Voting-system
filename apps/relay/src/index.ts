import "dotenv/config";
import { createRelayServer } from "./server.js";

function parsePort(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (Number.isFinite(parsed) && parsed > 0 && parsed <= 65_535) {
    return parsed;
  }
  return 3001;
}

async function main(): Promise<void> {
  const port = parsePort(process.env.RELAY_PORT);
  const { app, mixBuffer, config } = createRelayServer();

  mixBuffer.start();

  const shutdown = async () => {
    mixBuffer.stop();
    await app.close();
    process.exit(0);
  };

  process.once("SIGINT", () => {
    void shutdown();
  });
  process.once("SIGTERM", () => {
    void shutdown();
  });

  await app.listen({ port, host: "0.0.0.0" });

  console.log(
    `[relay] Stateless mix-relay listening on http://localhost:${port} (node=${config.relayNodeId}, batchIntervalMs=${config.batchIntervalMs}, target=${config.ballotBoxUrl})`
  );
}

main().catch((err) => {
  console.error("[relay] Failed to start relay service:", err);
  process.exit(1);
});
