#!/usr/bin/env bash
set -euo pipefail

# 重用已建置的 dist，以 release 的壓縮檔格式驗證專案子路徑及容器內容。
temp=$(mktemp -d)
static_pid=
container=
# 清理本次驗收建立的服務，讓其他驗收可接著使用同一連接埠。
cleanup() {
  if [[ -n "$static_pid" ]]; then kill "$static_pid" 2>/dev/null || true; fi
  if [[ -n "$container" ]]; then docker stop "$container" >/dev/null; fi
  rm -r "$temp"
}
trap cleanup EXIT
static_port=${STATIC_SMOKE_PORT:-4181}
container_port=${DOCKER_SMOKE_PORT:-4182}
image=${EXPLORER_SMOKE_IMAGE:-palettediverge:deploy-smoke}
export EXPLORER_VERSION
EXPLORER_VERSION=$(node -p 'require("./package.json").version')
mkdir "$temp/PaletteDiverge"
tar -czf "$temp/explorer-static.tar.gz" -C apps/explorer/dist .
tar -xzf "$temp/explorer-static.tar.gz" -C "$temp/PaletteDiverge"
python3 -m http.server "$static_port" --bind 127.0.0.1 --directory "$temp" >"$temp/static.log" 2>&1 &
static_pid=$!
static_url="http://127.0.0.1:$static_port/PaletteDiverge/"
curl --fail --silent --retry 5 --retry-all-errors --retry-delay 1 "$static_url" -o /dev/null
EXPLORER_BASE_URL="$static_url" corepack pnpm exec playwright test deployment.spec.ts --output=test-results/deploy-static

docker build --tag "$image" .
container=$(docker run --rm -d -p "127.0.0.1:$container_port:80" "$image")
docker_url="http://127.0.0.1:$container_port/"
curl --fail --silent --retry 5 --retry-all-errors --retry-delay 1 "$docker_url" -o /dev/null
docker cp "$container:/srv/explorer" "$temp/container-dist"
diff -qr "$temp/PaletteDiverge" "$temp/container-dist"
curl -fsSI "$docker_url" | grep -i '^cache-control: no-cache'
EXPLORER_BASE_URL="$docker_url" corepack pnpm exec playwright test deployment.spec.ts --output=test-results/deploy-docker
