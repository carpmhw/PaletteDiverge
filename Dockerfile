FROM node:24.16.0-bookworm-slim AS build
WORKDIR /workspace
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/cli/package.json apps/cli/package.json
COPY apps/explorer/package.json apps/explorer/package.json
COPY packages/color-engine/package.json packages/color-engine/package.json
COPY packages/palette-export/package.json packages/palette-export/package.json
COPY packages/palette-schema/package.json packages/palette-schema/package.json
COPY packages/preview-components/package.json packages/preview-components/package.json
RUN pnpm install --frozen-lockfile --filter explorer...
COPY apps/explorer/ apps/explorer/
COPY packages/ packages/
# vite.config.ts 在建置期由風格庫 catalog 產生 style-library.json，需要產生腳本與參考資料。
COPY scripts/style-library.ts scripts/reference-catalog.ts scripts/
COPY examples/references/ examples/references/
RUN pnpm --filter explorer build

FROM nginx:1.30-alpine AS runtime
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf

FROM runtime
COPY --from=build /workspace/apps/explorer/dist/ /srv/explorer/
