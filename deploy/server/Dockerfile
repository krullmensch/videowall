# syntax=docker/dockerfile:1
# Build-Kontext ist das Repo-Root:  docker build -f deploy/server/Dockerfile -t wall-server .

FROM node:20-bookworm AS build
WORKDIR /app
RUN npm install -g pnpm@12.26.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
RUN pnpm install --frozen-lockfile
COPY packages packages
COPY apps apps
RUN pnpm build
# Nur Produktionsabhaengigkeiten des Servers (inkl. kompiliertem better-sqlite3)
RUN pnpm --filter @videowand/server deploy --prod --legacy /out/server

FROM node:20-bookworm-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /out/server/ ./
COPY --from=build /app/apps/web/dist ./web
ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data/media \
    DB_PATH=/data/db/wall.sqlite \
    STATIC_DIR=/app/web
RUN mkdir -p /data/media /data/db && chown -R node:node /data /app
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
