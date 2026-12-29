# Multi-stage production Dockerfile for apps/authority (Port 3000)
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

RUN npm ci --workspace=@evoting/authority --workspace=@evoting/shared-crypto --include-workspace-root

# Copy ONLY shared-crypto and authority sources (ZERO ballot-box access)
COPY packages/shared-crypto ./packages/shared-crypto
COPY apps/authority ./apps/authority

# Public browser-facing URLs baked into the Next.js client bundle
ARG NEXT_PUBLIC_BALLOT_BOX_URL=http://localhost:3002
ARG NEXT_PUBLIC_RELAY_URL=http://localhost:3001
ENV NEXT_PUBLIC_BALLOT_BOX_URL=$NEXT_PUBLIC_BALLOT_BOX_URL
ENV NEXT_PUBLIC_RELAY_URL=$NEXT_PUBLIC_RELAY_URL
ENV NEXT_TELEMETRY_DISABLED=1

RUN npm run db:generate --workspace=@evoting/authority
RUN npm run build --workspace=@evoting/authority

FROM node:22-slim AS runner
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/packages/shared-crypto ./packages/shared-crypto
COPY --from=builder --chown=node:node /app/apps/authority ./apps/authority

USER node
EXPOSE 3000

CMD ["sh", "-c", "npm run db:push --workspace=@evoting/authority -- --skip-generate && npm run db:seed --workspace=@evoting/authority && exec npm run start --workspace=@evoting/authority -- -H 0.0.0.0 -p 3000"]
