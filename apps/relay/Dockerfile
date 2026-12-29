# Multi-stage production Dockerfile for apps/relay (Port 3001)
# Stateless Mix-Relay: ZERO database access, ZERO Prisma, ZERO access logging
# Build context: repository root (.)

FROM node:22-slim AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.json ./
COPY packages/shared-crypto/package.json ./packages/shared-crypto/package.json
COPY apps/authority/package.json ./apps/authority/package.json
COPY apps/ballot-box/package.json ./apps/ballot-box/package.json
COPY apps/relay/package.json ./apps/relay/package.json

RUN npm ci --workspace=@evoting/relay --include-workspace-root

COPY apps/relay ./apps/relay
RUN npm run build --workspace=@evoting/relay

FROM node:22-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV RELAY_PORT=3001

COPY package.json package-lock.json ./
COPY packages/shared-crypto/package.json ./packages/shared-crypto/package.json
COPY apps/authority/package.json ./apps/authority/package.json
COPY apps/ballot-box/package.json ./apps/ballot-box/package.json
COPY apps/relay/package.json ./apps/relay/package.json

RUN npm ci --omit=dev --workspace=@evoting/relay && chown -R node:node /app
COPY --from=builder --chown=node:node /app/apps/relay/dist ./apps/relay/dist

USER node
EXPOSE 3001

CMD ["node", "apps/relay/dist/index.js"]
