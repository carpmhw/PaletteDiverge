<div align="center">

<img src="apps/explorer/src/favicon.svg" alt="" width="96" height="96">

# PaletteDiverge

**從可重現的深色、淺色或雙主題候選中，選出網站的配色主題。**

[線上試用 Explorer](https://carpmhw.github.io/PaletteDiverge/) • [下載 Release](https://github.com/carpmhw/PaletteDiverge/releases/latest)

[![CI](https://github.com/carpmhw/PaletteDiverge/actions/workflows/ci.yml/badge.svg)](https://github.com/carpmhw/PaletteDiverge/actions/workflows/ci.yml)
![Version](https://img.shields.io/github/v/release/carpmhw/PaletteDiverge)
![License](https://img.shields.io/badge/license-MIT-green)
![Node.js](https://img.shields.io/badge/Node.js-24_LTS-5FA04E?logo=nodedotjs&logoColor=white)
![pnpm](https://img.shields.io/badge/pnpm-10.34.9-F69220?logo=pnpm&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6.0.3-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19.3.1-61DAFB?logo=react&logoColor=black)

[功能](#功能) • [快速開始](#快速開始) • [CLI](#cli) • [Explorer](#palette-explorer) • [專案整合](#專案整合) • [Agent Skill](#agent-skill) • [部署](#部署) • [開發](#開發) • [發佈](#發佈)

</div>

PaletteDiverge 以固定 seed 產生大量配色候選，用對比規則篩選後，留下彼此夠不同的方案供比較、檢查與匯出。CLI、瀏覽器端的 Explorer 和 Agent Skill 共用同一套色彩引擎，同一個 seed 在三者得到相同結果。

> [!NOTE]
> 工具內的對比檢查只是挑選配色的依據，**不代表網站已通過 WCAG**。

## 功能

- **可重現**：同一個 seed 產生相同候選；未指定時自動產生並記錄。
- **深色、淺色與雙主題**：雙主題可選 `paired`（共用品牌方向）或 `independent`（分開取樣）。
- **鎖色與參考色**：鎖定任一角色，或從圖片、外部色票 JSON 取得參考色。
- **比較與檢查**：最多並排四個候選，提供 Dashboard、管理後台、內容網站預覽與 protan／deutan／tritan 色覺模擬。
- **歷史紀錄**：拒絕過的候選在之後生成時排除，CLI 與 Explorer 可交換歷史 JSON。
- **專案整合**：以本機設定檔加入專案的對比、色相與固定色規則，並映射到既有 CSS 變數。
- **匯出**：CSS（以 `data-theme` 限定範圍）、JSON、DTCG 2025.10、`DESIGN.md` 與離線 `preview.html`。
- **完全本機**：不需連網，圖片與 JSON 只在你的電腦上讀取。

色彩公式、門檻與判定順序見 [`packages/color-engine/README.md`](packages/color-engine/README.md)。

## 快速開始

需要 [Node.js 24 LTS](https://nodejs.org/) 與 pnpm 10.34.9（透過 Corepack）。

```sh
git clone https://github.com/carpmhw/PaletteDiverge.git
cd PaletteDiverge
corepack pnpm install --frozen-lockfile

node apps/cli/src/index.ts generate --mode dark --seed 20261205 --out ./palette-output
node apps/cli/src/index.ts preview ./palette-output --out ./preview.html
```

用瀏覽器開啟 `preview.html` 比較候選。只想試用介面，直接開啟[線上 Explorer](https://carpmhw.github.io/PaletteDiverge/) 即可。

## CLI

```sh
node apps/cli/src/index.ts generate --mode both --pairing paired --seed 20261205 --out ./dual
node apps/cli/src/index.ts validate ./palette-output/palettes/001.json --json
node apps/cli/src/index.ts compare ./palette-output/palettes/001.json ./palette-output/palettes/002.json --json
node apps/cli/src/index.ts export ./palette-output/palettes/001.json --format css --out ./theme.css
node apps/cli/src/index.ts preview ./palette-output --layout review --template admin --out ./review.html
```

| `generate` 選項 | 說明 |
| --- | --- |
| `--mode dark\|light\|both` | 預設 `dark`；`both` 搭配 `--pairing paired\|independent` |
| `--candidates` / `--count` | 嘗試生成的組數（預設 512，1–4096）／最多回傳組數（預設 12，1–32） |
| `--harmony`、`--min-distance` | 色彩和諧方式；候選間的最小差異（預設 0.06） |
| `--locks <JSON>`、`--anchors <JSON>` | 角色對 HEX 的鎖色；參考色可為 HEX 陣列或色彩資料集 `{ colors, source, license }`（雙主題需 `paired`） |
| `--exclude <JSON>`、`--history <file>` | 排除指定 fingerprint 或歷史中已拒絕的候選；`--ignore-history` 略過歷史檔 |
| `--integration <file>` | 套用專案設定檔，見[專案整合](#專案整合) |
| `--style-profile <file>` | 優先選出背景色溫、表面層次與文字對比較接近目標風格的合格候選，偏差寫入 `style-report.json`；格式見 [`cli-usage.md`](skills/color-exploration/references/cli-usage.md#style-profiles) |
| `--summary`、`--lang en\|zh-TW` | 附上候選摘要與其語言 |
| `--force` | 替換本工具輸出、且沒有自訂檔案的目錄 |

候選不足時仍會輸出已合格的部分。雙主題以「完整一組」計數，輸出 `pairs/` 與各模式的 palette JSON。

| 退出碼 | `0` | `1` | `2` | `3` | `4` |
| --- | --- | --- | --- | --- | --- |
| 意義 | 滿足請求 | 執行錯誤 | 無效輸入 | 對比驗證未通過 | 候選不足 |

使用 `--json` 時 stdout 只輸出機器可讀內容。

**推薦另一模式**：已有滿意的一側時，固定它、只為另一模式挑選合格候選。

```sh
node apps/cli/src/index.ts counterpart --from ./palette-output/palettes/007.json --strategy brand --out ./counterparts
node apps/cli/src/index.ts counterpart --from ./dual/pairs/001.json --keep light --strategy similar --out ./dark-options
```

| `counterpart` 選項 | 說明 |
| --- | --- |
| `--from <file>` | 要保留的色票或配對；依 HEX 重建識別與對比，不採信檔案中的通過旗標，也不改寫來源檔 |
| `--keep dark\|light` | 保留側；配對必填，單色票預設為其模式 |
| `--strategy brand\|strict\|similar` | 品牌一致（預設，沿主色色相）、嚴格保留主色 HEX、相似風格延伸（主色可變，優先冷暖、層次與主次關係） |
| `--seed`、`--count`、`--candidates`、`--min-distance` | 預設沿用來源 seed、6 組、512 個候選、0.06；距離只比新生成的一側 |
| `--integration <file>`、`--exclude <JSON>` | 專案設定只檢查涵蓋的模式；排除只作用於新側模式 |

輸出沿用生成目錄（`pairs/`、分側 `palettes/`、`preview.html`），可直接交給 `preview`、`validate`、`export` 與 `history`；排名依據另存 `counterpart-report.json`，分數表示與保留側的相似度而非通過率，任一側改色後不再適用。來源不合格回 `3` 且不寫檔，結果不足回 `4` 並保留合格部分；嚴格策略不足時不會自動改用其他策略。選定方案後再以 `export --format design` 匯出。格式見 [`counterpart.md`](skills/color-exploration/references/counterpart.md)，30 組風格的雙向量測見 [`COUNTERPARTS.md`](examples/references/COUNTERPARTS.md)。

**歷史紀錄**：`history add <palette-or-pair.json> --file history.json --status saved|accepted|rejected` 記錄候選；`list`、`delete`、`clear --yes`、`import`、`export` 也都要指定 `--file`。若錯誤訊息指出檔案已鎖定，確認沒有程序在寫入後，再刪除訊息列出的 `.palette-history-lock`。

**從圖片取色**：

```sh
node apps/cli/src/index.ts extract inspiration.webp --seed 20261205 --count 5 --out anchors.json
node apps/cli/src/index.ts generate --anchors anchors.json --seed 20261205 --out ./palette-output
```

**從風格參考開始**：[`examples/references/`](examples/references/) 有 30 組常見設計語言的背景、卡片、邊框鎖色與強調色，可直接傳給 `--locks`／`--anchors`；索引與欄位說明見 [`CATALOG.md`](examples/references/CATALOG.md)。

**預覽**：`--layout grid`（預設）列出全部候選，`review` 一次一組並可釘選比較；`--template` 可選 `dashboard`、`admin`、`content` 或自訂 HTML 檔。

**匯出**：顯示的對比值一律無條件捨去到小數兩位，判定仍用原值。選定方案後以 `export <palette-or-pair.json> --format design --out DESIGN.md` 寫出交接文件，按用途列出各角色檢查過的底色、狀態、比值與門檻；只驗證為填色的顏色會註明未驗證作文字。雙主題另附各角色的深淺對照。`generate` 不會產生這份文件。`export <generation-dir> --format css --map mapping.json --out <dir>` 會為每個候選寫出 `NNN.css`，任一候選未通過就整批不寫。

自訂範本限制、批次匯出與 `--force` 的細節見 [`cli-usage.md`](skills/color-exploration/references/cli-usage.md)。

## Palette Explorer

在瀏覽器本機執行的介面，可開啟[線上版](https://carpmhw.github.io/PaletteDiverge/)，或在本機啟動：

```sh
corepack pnpm --filter explorer dev     # 開發伺服器
corepack pnpm --filter explorer build   # 產物在 apps/explorer/dist，需透過 HTTP 開啟
```

- **探索與預覽**：選模式與 seed 生成，點色票即開啟模板預覽。
- **決定**：接受、拒絕或儲存候選；狀態記在本機歷史，重新載入後保留。
- **比較**：勾選最多四個候選並排比較，可下載離線 HTML。
- **檢查**：編輯色碼後重新驗證，或複製、下載 token；改過色的色票視為新的一組。
- **風格參考**：「瀏覽風格參考」依模式與用途篩選 MIT 授權的 30 組風格，檢視原色、角色、來源與授權。套用前會列出模式、seed、結果數、鎖色與參考色的變更，按「套用風格」才整批取代，之後仍需按「生成」。「保留原色」帶入該版本的鎖色與參考色，結果與 CLI 使用同一份配方檔一致；「自由延伸」清除鎖色，只以主色作參考。之後手動改色或改用其他參考色會標示「已自訂」，「重設風格」清除風格帶入的鎖色與參考色，並還原套用前的模式與生成參數。
- **匯入 DESIGN.md**：「匯入 DESIGN.md」讀取本機 UTF-8 Markdown（上限 256 KiB），先在審閱草稿列出每個色彩的行號、原名、HEX、模式與建議角色，可修改、略過，或標為參考色。未讀取的行也會列出原因。
  - 支援格式：
    - 檔首 YAML 前置區塊的 `colors:` 單層鍵值。
    - 表頭含 HEX／sRGB／Color／Value 欄且有分隔列的 Markdown 色表，外側管線可省略，包含本工具匯出的單、雙模式色表。原名含底線時照原樣保留。
    - 標題含 Color／Palette／色彩等字樣的段落中，每行恰好一個色值的條列。
  - 讀取限制：只收不透明的六位 `#RRGGBB`；圍欄與縮排程式碼、HTML 與腳本都不讀取，也不跟隨連結或執行任何內容。前置區塊出現標籤、別名、巢狀 `colors`、重複的 `mode`，或 `mode`／`source`／`license` 引號未閉合時整份拒絕並指出行號。
  - 模式判定：只看前置 `mode:`、`Dark`／`Light` 標題、`- Mode:` 欄位或色表的 Mode 欄，其餘需手動指定。Mode 欄填了無法辨識的值時保留為未知，不沿用標題模式；無法辨識的原名不預填角色。同一模式的同一角色有不同值，或參考色超過 32 個時，解決前不能套用。
  - 原色檢查：草稿依已映射的角色檢查原色色對，只列出兩端都有值的色對，其餘標為未驗證，不視為整組合格。
  - 套用方式：「保留文件原色」鎖定所選模式的已映射角色；「允許調色」只以勾選的參考色引導；「相似風格」以背景、表面、文字與主色作為風格目標；「延伸深淺配對」以參考色生成品牌配對的雙主題，不把單側原色鎖到另一模式。
  - 套用後：按「套用文件設定」才取代模式、鎖色與參考色，仍需另按「生成」。檢查頁會標出結果中哪些角色沿用文件原色、哪些經過調整，沒有文件色彩的一側則標為衍生。文件內容不會存入歷史。
- **輔助工具**：歷史紀錄、圖片取色、匯入外部色彩資料集（1–32 個 `#RRGGBB`，上限 64 KiB）。
- **介面語言**：繁體中文或英文。

[`examples/explorer/`](examples/explorer/) 提供各工具可直接載入的範例檔，也可當格式參考。

## 專案整合

用兩份本機 JSON 描述既有網站的限制與變數名稱；工具只產生報告與 CSS，不會修改網站。

```json
{
  "schemaVersion": 1,
  "modes": {
    "dark": {
      "textUsage": { "accent": ["surface"] },
      "avoidHues": [{ "id": "avoid-tag-hue", "roles": ["link"], "from": 350, "to": 10 }],
      "maxChroma": { "background": 0.05 },
      "fixedColors": [{ "id": "address-tag", "hex": "#f6e27a", "on": ["surface"], "minContrast": 3 }]
    }
  }
}
```

| 欄位 | 用途 |
| --- | --- |
| `textUsage` | 把填色角色當文字檢查對比 |
| `avoidHues` | 讓角色避開某段色相 |
| `maxChroma` | 限制角色彩度 |
| `fixedColors` | 檢查網站固定色與配色的對比、色相距離 |
| `accentUsage`、`onText` | 推導 `accentText` 與填色上的文字色 `inkOn*` |
| `roleSet: "admin"` | 產生側邊欄、狀態色等後台角色 |

**CSS 映射檔**把角色或固定 HEX 對應到專案的 CSS 變數：

```json
{
  "schemaVersion": 1,
  "selector": "root-data-theme",
  "modes": { "dark": { "variables": [{ "name": "--paper", "role": "background" }] } }
}
```

```sh
node apps/cli/src/index.ts generate --integration project.json --seed 20261205 --out ./palette-output
node apps/cli/src/index.ts export ./palette-output/palettes/001.json --format css --map mapping.json --integration project.json --out ./mapped.css
node apps/cli/src/index.ts export ./palette-output/palettes/001.json --format design --integration project.json --out ./DESIGN.md
```

推導角色只出現在專案報告、映射後的 CSS 與搭配 `--integration` 匯出的 DESIGN.md，不寫進 palette JSON；DESIGN.md 未附專案設定或設定未涵蓋該模式時，專案用途標示為未驗證。完整欄位見 [`integration.md`](skills/color-exploration/references/integration.md)。

## Agent Skill

`skills/color-exploration` 讓 AI Agent 依固定流程使用本工具：生成候選、提供預覽、等你選定才匯出，取得明確同意才修改網站。

```sh
npx --yes skills@latest add carpmhw/PaletteDiverge --skill color-exploration -a codex claude-code opencode -y
```

- 固定版本時在來源後加 `@<tag-or-sha>`；`-g` 安裝到使用者層級，`--copy` 以複製取代連結。
- 安裝後以 Node 24 執行 Skill 內的 `scripts/color-explore.mjs`，不需 npm 套件或網路。
- `list`、`check`、`update`、`remove` 需使用與安裝時相同的 scope。

## 部署

Explorer 是純靜態網站，GitHub Pages、靜態主機與 Docker 使用同一份 dist，部署後以 `tests/e2e/deployment.spec.ts` 驗收。

- **GitHub Pages**：在 **Settings → Pages** 選 **GitHub Actions**。正式發佈後會自動部署並驗收；回退時手動執行 **Deploy Explorer to GitHub Pages** 並填入既有 Release tag。
- **靜態主機**：把 dist 解開到任意目錄，以 HTTP(S) 開啟；`index.html` 每次重新驗證，`assets/` 可長期快取。歷史紀錄存於 IndexedDB、依 origin 隔離，換網域時用歷史 JSON 搬移。
- **Docker**：

```sh
VERSION=$(node -p 'require("./package.json").version') &&
  docker build --tag "palettediverge:$VERSION" . &&
  docker run --rm --name palette-explorer -p 127.0.0.1:8080:80 "palettediverge:$VERSION"
```

在另一個終端驗收，版號取自容器使用的映像標籤（網址結尾需有 `/`）：

```sh
IMAGE=$(docker inspect --format '{{.Config.Image}}' palette-explorer) &&
  EXPLORER_BASE_URL='http://127.0.0.1:8080/' EXPLORER_VERSION="${IMAGE##*:}" \
  corepack pnpm exec playwright test deployment.spec.ts
```

`bash scripts/explorer-deploy-smoke.sh` 會在子路徑與容器中驗證兩種部署並比對 dist（需 Docker、Python 3、curl 與 Chromium）。

## 開發

```text
apps/cli/                 命令列工具
apps/explorer/            Palette Explorer（React + Vite）
packages/color-engine/    取樣、對比、配對、取色、色覺模擬與歷史邏輯
packages/palette-schema/  資料契約
packages/palette-export/  CSS、JSON、DTCG、DESIGN.md 匯出
packages/preview-components/  預覽模板
skills/color-exploration/ Agent Skill
examples/explorer/        Explorer 範例檔
examples/references/      風格參考的鎖色與參考色
tests/contracts/、tests/e2e/  Vitest 契約測試、Playwright 驗收
```

| 指令 | 說明 |
| --- | --- |
| `corepack pnpm lint` / `typecheck` / `test` | 一般檢查 |
| `corepack pnpm test:e2e` | 建置 Explorer 後執行 Playwright |
| `corepack pnpm build` | 建置所有套件與 Explorer |
| `corepack pnpm skill:build` / `skill:check` | 重新打包 Skill／檢查打包是否最新 |

> [!NOTE]
> 規格（`openspec/`）與設計文件（`docs/`）只保存在維護者本機，不隨儲存庫發佈。

## 發佈

1. **準備版本**：合入 `main` 後，[Prepare release](https://github.com/carpmhw/PaletteDiverge/actions/workflows/prepare-release.yml) 依 Conventional Commits 維護發佈 PR（`fix` 升修訂、`feat` 升次版、`!`／`BREAKING CHANGE` 升主版），並同步版號、重建 Skill，再以新版引擎重建 `examples/references/quality-report.json` 並執行 `check:references` 比對。任一配方的建議 seed 不足額、鎖色改變或必要對比失敗，或重建後比對不符時，就不更新發佈 PR。合併 PR 即核准版本；不要直接修改 `release/next`。
2. **正式發佈**：確認該 `main` 提交已通過 CI，手動執行 [Publish release](https://github.com/carpmhw/PaletteDiverge/actions/workflows/release.yml)（`tag` 留空）。工作流程建立 tag 與 Release，接著部署 Pages，並把 tag 帶回 `dev`。
3. **失敗處理**：重跑同一次 workflow 會沿用既有 tag，不移動 tag；部署失敗時 Release 保留，修正後重新部署同一 tag；帶回 `dev` 衝突時在本機 `git merge vX.Y.Z` 解決後推送。
