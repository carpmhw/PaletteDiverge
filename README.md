# PaletteDiverge

![Version](https://img.shields.io/badge/version-3.0.0-blue)
![License](https://img.shields.io/badge/license-MIT-green)
![Node.js](https://img.shields.io/badge/Node.js-24_LTS-5FA04E?logo=nodedotjs&logoColor=white)
![pnpm](https://img.shields.io/badge/pnpm-10.34.9-F69220?logo=pnpm&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6.0.3-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19.3.1-61DAFB?logo=react&logoColor=black)
![Vite](https://img.shields.io/badge/Vite-8.4.1-646CFF?logo=vite&logoColor=white)
![Zod](https://img.shields.io/badge/Zod-4.6.7-3E67B1?logo=zod&logoColor=white)
![culori](https://img.shields.io/badge/culori-4.0.2-E34F26)
![Vitest](https://img.shields.io/badge/Vitest-4.1.12-6E9F18?logo=vitest&logoColor=white)
![Playwright](https://img.shields.io/badge/Playwright-1.65.1-2EAD33?logo=playwright&logoColor=white)
![ESLint](https://img.shields.io/badge/ESLint-10.16.0-4B32C3?logo=eslint&logoColor=white)
![OpenSpec](https://img.shields.io/badge/spec-OpenSpec-black)

從可重現的深色、淺色或雙主題候選選出網站主題。CLI 及 Explorer 使用同一套色彩運算與對比規則；工具的色彩檢查不代表網站已通過 WCAG。

## 開發與 CLI

使用 Node.js 24 LTS。以 `corepack pnpm install --frozen-lockfile` 安裝 workspace；若已啟用 pnpm，可省略 `corepack`。

```sh
node apps/cli/src/index.ts generate --mode dark --seed 20261205 --out ./palette-output
node apps/cli/src/index.ts validate ./palette-output/palettes/001.json --json
node apps/cli/src/index.ts compare ./palette-output/palettes/001.json ./palette-output/palettes/002.json --json
node apps/cli/src/index.ts export ./palette-output/palettes/001.json --format css --out ./theme.css
node apps/cli/src/index.ts preview ./palette-output --out ./preview.html
node apps/cli/src/index.ts generate --mode light --seed 20261205 --out ./light
node apps/cli/src/index.ts generate --mode both --pairing paired --seed 20261205 --out ./dual
node apps/cli/src/index.ts validate ./dual/pairs/001.json --json
```

`generate` 預設 512 個候選、最多回傳請求的 12 組；可指定 `--candidates`、`--count`、`--harmony`、`--min-distance`、`--locks <角色至 HEX 的 JSON>`、`--anchors <HEX 陣列的 JSON>`，或 `--exclude <fingerprint 陣列的 JSON>`。未指定 seed 時，CLI 產生並記錄 seed。候選不足時仍可使用已產生的合格部分。

退出碼：`0` 滿足請求、`1` 執行錯誤、`2` 無效輸入、`3` 對比驗證未通過、`4` 候選不足。`--json` 時 stdout 只含機器可讀輸出。`generate --force` 只替換本工具輸出且沒有自訂檔案的目錄。替換會先完整寫好新內容；切換期間目錄可能短暫不可讀。若切換中斷留下 `.palette-backup`，下一次 `generate` 會先恢復可驗證的舊輸出。

預設為 `dark`。雙主題以完整組計數；`paired` 共享品牌方向，可指定 `--anchors`；`independent` 分開取樣。雙主題輸出含 `pairs/`、個別 palette JSON 與分模式診斷。

`history add <palette-or-pair.json> --file history.json --status saved|accepted|rejected` 明確記錄選定候選。`history add <history.json>` 或 `history import <history.json>` 可將 Explorer 匯出的紀錄按 ID 合併並保留原狀態。`history list`、`delete <id>`、`clear --yes` 和 `export --out <copy.json>` 也都須指定 `--file`。`generate --history history.json` 只排除拒絕的同模式樣本；`--ignore-history` 不讀取歷史檔，既有 `--exclude` 仍生效。

若寫入歷史時另一個 CLI 正在使用同一檔案，該操作會回報鎖定並可重試。若寫入程序被強制終止，確認沒有程序在寫入後，移除錯誤訊息所列的 `.palette-history-lock` 再重試。

本機取色：`extract inspiration.webp --seed 20261205 --count 5 --out anchors.json`；將輸出交給 `generate --anchors anchors.json`。生成時另輸出 `anchor-report.json`，列出主色與最接近的參考色之間的 OKLab 距離。

匯出支援 CSS、JSON 和 DTCG 2025.10。選定方案後可再使用 `export --format design --out ./DESIGN.md`。CSS 使用 `[data-theme="dark"]` 與 `[data-theme="light"]` 隔離作用範圍；可匯出合併的配對 CSS 或分別匯出兩個 palette。離線 `preview.html` 可切換系統偏好、手動模式或並排。

## Palette Explorer

啟動開發：`corepack pnpm --filter explorer dev`。建置：`corepack pnpm --filter explorer build`，產物位於 `apps/explorer/dist`，以靜態 HTTP 服務開啟。Explorer 可獨立使用，無需安裝 Skill。

在 Explore 選擇深色、淺色或雙主題，再以 seed 生成配色，可鎖住背景及主色。Compare 最多比較四個候選，雙主題預覽能切換或並排，工具外框維持固定。Inspect 可選擇模式、編輯並重新驗證，或複製及下載 token。全部運算在瀏覽器執行。

比較區可切換 Dashboard、管理後台與內容網站模板，並下載目前比較的離線 HTML。Protan、deutan、tritan 模擬會提示可能相似的圖表類別，不修改原始 tokens 或對比報告，也不是診斷工具。

## 安裝 Agent Skill

已在本機驗證 Skills CLI `1.10.1`。從本 repo 開發目錄測試 discovery／安裝：

```sh
npx --yes skills@1.10.1 add /path/to/PaletteDiverge --list
npx --yes skills@1.10.1 add /path/to/PaletteDiverge --skill color-exploration -a codex claude-code opencode -y
```

預設裝到專案層；加 `-g` 裝到使用者層，`--copy` 要求複製。安裝完成後，請用 Node 24 LTS 執行 Skill 路徑下的 `scripts/color-explore.mjs`。不需要安裝 npm 套件、另取得 Explorer 或連外。

使用 `npx --yes skills@1.10.1 list`、`check`、`update color-exploration`、`remove color-exploration` 檢視或調整，依命令保留相同 scope。`check` 找到更新時會回傳 1。遠端來源啟用後，可透過 `OWNER/REPO@<tag-or-sha>` 固定版本；固定版本須明確以同一 scope 重新安裝指定的新版本。

`corepack pnpm skill:install-smoke --offline` 使用受控 Git refs、隔離工作目錄與 Linux 網路命名空間驗證安裝及執行；Agent 部分驗證安裝與資源，未執行真實 Agent runtime。

## 發佈

待要發佈的 `main` 提交通過 CI，至 GitHub Actions 的 [Publish release](https://github.com/carpmhw/PaletteDiverge/actions/workflows/release.yml) 選擇 `main`，保留 `publish` 勾選、`tag` 留空，再按 **Run workflow**。流程從該提交的 `package.json` 取得版本、建立遠端 tag，並在遠端安裝驗收通過後發佈。若驗收失敗，可重跑原執行以沿用同一提交的 tag；流程不會移動既有 tag。

若只需驗收既有 tag，取消勾選 `publish` 並填入 tag。
