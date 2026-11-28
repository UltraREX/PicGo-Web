FROM node:22-bookworm-slim AS base
WORKDIR /app
RUN npm install --global pnpm@10.28.2

FROM base AS dependencies
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
RUN pnpm install --frozen-lockfile

FROM dependencies AS build
COPY apps/ apps/
RUN pnpm build

FROM base AS production-dependencies
COPY --from=dependencies /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml ./
COPY --from=dependencies /app/apps/server/package.json apps/server/package.json
COPY --from=dependencies /app/apps/web/package.json apps/web/package.json
RUN pnpm install --prod --frozen-lockfile --filter @picgo-web/server...

FROM production-dependencies AS runtime
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATA_DIR=/data WEB_DIST_DIR=/app/apps/web/dist
COPY --from=build /app/apps/server/dist apps/server/dist
COPY --from=build /app/apps/web/dist apps/web/dist
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 3000
CMD ["pnpm", "start"]
