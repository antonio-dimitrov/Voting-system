import fs from "node:fs";
import path from "path";
import { defineConfig } from "vitest/config";

function resolveAppLocalAlias() {
  const appsRoot = path.resolve(__dirname, "apps");
  const extensions = ["", ".ts", ".tsx", ".js", ".mjs", "/index.ts", "/index.js"];

  return {
    name: "evoting-app-local-alias",
    resolveId(source: string, importer?: string) {
      if (!source.startsWith("@/") || !importer) {
        return null;
      }
      const normalizedImporter = importer.replace(/\\/g, "/");
      const appsPrefix = appsRoot.replace(/\\/g, "/") + "/";
      if (!normalizedImporter.startsWith(appsPrefix)) {
        return null;
      }
      const rel = normalizedImporter.slice(appsPrefix.length);
      const appName = rel.split("/")[0];
      const baseTarget = path.join(appsRoot, appName, source.slice(2));
      for (const ext of extensions) {
        const candidate = baseTarget + ext;
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      }
      return null;
    },
  };
}

export default defineConfig({
  plugins: [resolveAppLocalAlias()],
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
  resolve: {
    alias: {
      "@evoting/shared-crypto/base64": path.resolve(
        __dirname,
        "packages/shared-crypto/src/base64.ts"
      ),
      "@evoting/shared-crypto/egn": path.resolve(
        __dirname,
        "packages/shared-crypto/src/egn.ts"
      ),
      "@evoting/shared-crypto/election-keys": path.resolve(
        __dirname,
        "packages/shared-crypto/src/election-keys.ts"
      ),
      "@evoting/shared-crypto/rsa-oaep": path.resolve(
        __dirname,
        "packages/shared-crypto/src/rsa-oaep.ts"
      ),
      "@evoting/shared-crypto/blind-rsa": path.resolve(
        __dirname,
        "packages/shared-crypto/src/blind-rsa.ts"
      ),
      "@evoting/shared-crypto": path.resolve(
        __dirname,
        "packages/shared-crypto/src/index.ts"
      ),
      "@authority": path.resolve(__dirname, "apps/authority"),
      "@ballot-box": path.resolve(__dirname, "apps/ballot-box"),
    },
  },
});
