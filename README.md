# PaletteDiverge

從可重現的深色候選選出網站主題。CLI 及 Explorer 使用同一套色彩運算與對比規則；工具的色彩檢查不代表網站已通過 WCAG。

## 開發與 CLI

使用 Node.js 24 LTS。以 `corepack pnpm install --frozen-lockfile` 安裝 workspace；若已啟用 pnpm，可省略 `corepack`。

```sh
node apps/cli/src/index.ts generate --mode dark --seed 20261205 --out ./palette-output
node apps/cli/src/index.ts validate ./palette-output/palettes/001.json --json
node apps/cli/src/index.ts compare ./palette-output/palettes/001.json ./palette-output/palettes/002.json --json
node apps/cli/src/index.ts export ./palette-output/palettes/001.json --format css --out ./theme.css
node apps/cli/src/index.ts preview ./palette-output --out ./preview.html
```

`generate` 預設 512 個候選、最多回傳請求的 12 組；可指定 `--candidates`、`--count`、`--harmony`、`--min-distance`、`--locks <角色至 HEX 的 JSON>`、`--anchors <HEX 陣列的 JSON>`，或 `--exclude <fingerprint 陣列的 JSON>`。未指定 seed 時，CLI 產生並記錄 seed。候選不足時仍可使用已產生的合格部分。

退出碼：`0` 滿足請求、`1` 執行錯誤、`2` 無效輸入、`3` 對比驗證未通過、`4` 候選不足。`--json` 時 stdout 只含機器可讀輸出。`generate --force` 只替換本工具輸出且沒有自訂檔案的目錄。替換會先完整寫好新內容；切換期間目錄可能短暫不可讀。若切換中斷留下 `.palette-backup`，下一次 `generate` 會先恢復可驗證的舊輸出。

匯出支援 CSS、JSON 和 DTCG 2025.10。選定方案後可再使用 `export --format design --out ./DESIGN.md`。CSS 運用 `[data-theme="dark"]`，`preview.html` 可直接離線開啟。

## Palette Explorer

啟動開發：`corepack pnpm --filter explorer dev`。建置：`corepack pnpm --filter explorer build`，產物位於 `apps/explorer/dist`，以靜態 HTTP 服務開啟。Explorer 可獨立使用，無需安裝 Skill。

在 Explore 以 seed 生成配色，可鎖住背景及主色；Compare 最多並排四組；Inspect 可重新驗證編輯、複製或下載 token。全部運算在瀏覽器執行。

## 安裝 Agent Skill

已在本機驗證 Skills CLI `1.10.1`。從本 repo 開發目錄測試 discovery／安裝：

```sh
npx --yes skills@1.10.1 add /path/to/PaletteDiverge --list
npx --yes skills@1.10.1 add /path/to/PaletteDiverge --skill color-exploration -a codex claude-code opencode -y
```

預設裝到專案層；加 `-g` 裝到使用者層，`--copy` 要求複製。安裝完成後，請用 Node 24 LTS 執行 Skill 路徑下的 `scripts/color-explore.mjs`。不需要安裝 npm 套件、另取得 Explorer 或連外。

使用 `npx --yes skills@1.10.1 list`、`check`、`update color-exploration`、`remove color-exploration` 檢視或調整，依命令保留相同 scope。`check` 找到更新時會回傳 1。遠端來源啟用後，可透過 `OWNER/REPO@<tag-or-sha>` 固定版本；固定版本須明確以同一 scope 重新安裝指定的新版本。

`corepack pnpm skill:install-smoke --offline` 使用受控 Git refs、隔離工作目錄與 Linux 網路命名空間驗證安裝及執行；Agent 部分驗證安裝與資源，未執行真實 Agent runtime。正式遠端 tag 尚未驗收。
