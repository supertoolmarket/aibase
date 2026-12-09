FROM node:24-bookworm-slim AS builder

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV NODE_OPTIONS="--max-old-space-size=4096"

RUN corepack enable && corepack prepare pnpm@10.34.4 --activate

WORKDIR /app

COPY . .

RUN pnpm install \
  && pnpm build \
  && (pnpm store prune || true)

FROM node:24-bookworm-slim AS runner

WORKDIR /app

COPY --from=builder /app /app

RUN mkdir -p /data/config

ENV NODE_ENV=production \
    PORT=3008 \
    SERVER_PORT=3008 \
    SERVER_HOST=0.0.0.0 \
    ADMIN_ENV_FILE_PATH=/data/config/.env

EXPOSE 3008

WORKDIR /app/packages/app

HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=6 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.SERVER_PORT || 3008) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "scripts/start.mjs"]
