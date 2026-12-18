FROM --platform=$BUILDPLATFORM docker.io/library/node:22-slim AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build && npm run build:server

FROM docker.io/library/node:22-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      chromium \
      fonts-liberation \
      git \
      poppler-utils \
      qpdf \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    REVDESK_APP_ROOT=/app \
    REVDESK_DATA=/data/library \
    REVDESK_CHROME=/usr/bin/chromium \
    REVDESK_CHROME_NO_SANDBOX=1

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dist-server/server.mjs ./dist-server/server.mjs
COPY --from=builder /app/dist-server/cli.mjs ./dist-server/cli.mjs
COPY --from=builder /app/bin/revdesk ./bin/revdesk
COPY --from=builder /app/node_modules/mermaid/dist ./node_modules/mermaid/dist
COPY --from=builder /app/fixtures/ingest/catalogs ./fixtures/ingest/catalogs
COPY --from=builder /app/data ./data

RUN chmod +x /app/bin/revdesk \
    && ln -sf /app/bin/revdesk /usr/local/bin/revdesk \
    && mkdir -p /data \
    && chown -R node:node /app /data

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "dist-server/server.mjs"]
