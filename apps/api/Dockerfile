# syntax=docker/dockerfile:1
# Build from the repository root: docker build -f apps/api/Dockerfile .

FROM node:22-slim AS build
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY packages/rules/package.json packages/rules/
COPY packages/contracts/package.json packages/contracts/
RUN pnpm install --frozen-lockfile --filter "@gadaboo/api..."
COPY packages packages
COPY apps/api apps/api
RUN pnpm --filter @gadaboo/api build \
 && pnpm --filter @gadaboo/api deploy --prod /out

FROM node:22-slim
# Chromium for the Gadaboo agent's Google Flights search (about 300 MB of image). --build-arg WITH_CHROMIUM=0
# leaves it out; the agent then shares the Google Flights link without reading fares.
# Cloud Run runs the API with 1 GiB (deploy.yml) so Node and one Chromium page fit together.
ARG WITH_CHROMIUM=1
RUN if [ "$WITH_CHROMIUM" = "1" ]; then \
      apt-get update && apt-get install -y --no-install-recommends chromium fonts-liberation && rm -rf /var/lib/apt/lists/*; \
    fi
WORKDIR /app
ENV NODE_ENV=production \
    FLIGHT_SEARCH_BROWSER=/usr/bin/chromium \
    PORT=8080 \
    SCHEMA_DIR=/app/db/schema \
    SEED_DIR=/app/seed
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/package.json ./package.json
COPY --from=build /repo/apps/api/dist ./dist
# Used when DB_AUTO_MIGRATE / DB_AUTO_SEED are on.
COPY db/schema ./db/schema
COPY seed ./seed
USER node
EXPOSE 8080
CMD ["node", "dist/server.js"]
