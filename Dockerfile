# syntax=docker/dockerfile:1
# Multi-stage build: dashboard assets + compiled TypeScript backend, then a lean production runtime image.
FROM node:22-bookworm-slim AS dashboard
WORKDIR /dashboard
COPY dashboard/package.json dashboard/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY dashboard/ ./
COPY src/assets/ /src/assets/
RUN npm run build

FROM node:22-bookworm-slim AS builder
WORKDIR /build
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --no-audit --no-fund
COPY src/ ./src/
RUN npm run build

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
# ca-certificates ensures TLS verification for Neon PostgreSQL and external APIs.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=builder /build/dist/ ./dist/
COPY --from=dashboard /dashboard/dist/ ./dashboard/dist/
# Run as the built-in node user (uid/gid 1000); ensure fallback data directory is writable.
RUN mkdir -p /app/data \
  && chown -R node:node /app \
  && chmod -R 777 /app/data
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
