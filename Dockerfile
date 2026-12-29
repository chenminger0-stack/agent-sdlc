# syntax=docker/dockerfile:1

FROM node:22-slim AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY packages/server/package.json packages/server/package.json
COPY packages/web/package.json packages/web/package.json

RUN npm ci

COPY packages ./packages
COPY agents.yaml ./agents.yaml
COPY templates ./templates

RUN npm run build

FROM node:22-slim AS runtime
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3847
ENV DB_PATH=/app/data/agent-sdlc.db

COPY --from=builder --chown=node:node /app/package.json /app/package-lock.json /app/tsconfig.base.json ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=builder --chown=node:node /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder --chown=node:node /app/packages/server/package.json ./packages/server/package.json
COPY --from=builder --chown=node:node /app/packages/server/dist ./packages/server/dist
COPY --from=builder --chown=node:node /app/packages/web/package.json ./packages/web/package.json
COPY --from=builder --chown=node:node /app/packages/web/dist ./packages/web/dist
COPY --from=builder --chown=node:node /app/agents.yaml ./agents.yaml
COPY --from=builder --chown=node:node /app/templates ./templates

RUN mkdir -p /app/data && chown -R node:node /app/data

USER node
EXPOSE 3847

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null || exit 1

CMD ["node", "packages/server/dist/index.js"]
