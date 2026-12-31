# Command Center's worker: one bundled file, no Next.js, so it builds and starts in seconds.
# Railway: RAILWAY_DOCKERFILE_PATH=deploy/command-worker.Dockerfile
FROM node:20-bookworm-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts && npm rebuild esbuild
COPY tsconfig.json ./
COPY scripts/build-command-worker.mjs ./scripts/
COPY src ./src
RUN node scripts/build-command-worker.mjs

FROM node:20-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production DB_SKIP_MIGRATIONS=1 PORT=3000
COPY --from=builder /app/dist/command-worker.mjs ./
USER node
CMD ["node", "--enable-source-maps", "command-worker.mjs"]
