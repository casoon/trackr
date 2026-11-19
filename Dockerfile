# trackr portal as a Node server: dashboard pages, API under /api, nightly maintenance.
# Needs DATABASE_URL (Postgres); see apps/README.md "Installation: Docker".
FROM node:24-slim AS build
WORKDIR /repo
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --ignore-scripts --filter "@trackr/dashboard..." \
 && pnpm --filter @casoon/trackr build \
 && pnpm --filter @trackr/dashboard build:node

FROM node:24-slim
WORKDIR /app
COPY --from=build /repo/apps/dashboard/dist-node/ ./
RUN printf '#!/bin/sh\nexec node /app/cli.js "$@"\n' > /usr/local/bin/trackr \
 && chmod +x /usr/local/bin/trackr
ENV NODE_ENV=production PORT=3000
USER node
EXPOSE 3000
CMD ["node", "server.js"]
