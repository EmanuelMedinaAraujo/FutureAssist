FROM docker.io/library/node:24-bookworm-slim AS build
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json .npmrc ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
COPY apps ./apps
COPY packages ./packages
RUN pnpm build && pnpm --filter @night-companion/server deploy --prod --legacy /opt/server

FROM docker.io/library/node:24-bookworm-slim AS runtime
ENV NODE_ENV=production PORT=8080 BIND_HOST=::
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends opus-tools \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir /app/data && chown node:node /app/data
COPY --from=build /opt/server ./apps/server
COPY --from=build /app/apps/web/dist ./apps/web/dist
USER node
EXPOSE 8080
CMD ["node", "apps/server/dist/index.js"]
