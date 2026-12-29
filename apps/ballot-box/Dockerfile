# Multi-stage production Dockerfile for apps/ballot-box (Port 3002)
# Build context: repository root (.)

FROM node:22-slim AS builder
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Copy workspace manifests for deterministic npm ci
COPY package.json package-lock.json tsconfig.json ./
COPY packages/shared-crypto/package.json ./packages/shared-crypto/package.json
COPY apps/authority/package.json ./apps/authority/package.json
COPY apps/ballot-box/package.json ./apps/ballot-box/package.json
COPY apps/relay/package.json ./apps/relay/package.json

RUN npm ci --workspace=@evoting/ballot-box --workspace=@evoting/shared-crypto --include-workspace-root

# Copy ONLY shared-crypto and ballot-box sources (ZERO authority access)
COPY packages/shared-crypto ./packages/shared-crypto
COPY apps/ballot-box ./apps/ballot-box

# Public browser-facing URL baked into the Next.js client bundle
ARG NEXT_PUBLIC_AUTHORITY_URL=http://localhost:3000
ENV NEXT_PUBLIC_AUTHORITY_URL=$NEXT_PUBLIC_AUTHORITY_URL
ENV NEXT_TELEMETRY_DISABLED=1

RUN npm run db:generate --workspace=@evoting/ballot-box
RUN npm run build --workspace=@evoting/ballot-box

FROM node:22-slim AS runner
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3002
ENV HOSTNAME=0.0.0.0

COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/packages/shared-crypto ./packages/shared-crypto
COPY --from=builder --chown=node:node /app/apps/ballot-box ./apps/ballot-box

USER node
EXPOSE 3002

CMD ["sh", "-c", "npm run db:push --workspace=@evoting/ballot-box -- --skip-generate && npm run db:seed --workspace=@evoting/ballot-box && exec npm run start --workspace=@evoting/ballot-box -- -H 0.0.0.0 -p 3002"]
