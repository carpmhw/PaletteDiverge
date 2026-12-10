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

[功能](#功能) • [快速開始](#快速開始) • [CLI](#cli) • [Palette Explorer](#palette-explorer) • [專案整合](#專案整合) • [Agent Skill](#agent-skill) • [部署](#部署) • [開發](#開發) • [發佈](#發佈)

</div>

PaletteDiverge 用固定的 seed 產生大量配色候選，以對比規則篩選後，留下彼此夠不同的方案供比較、檢查與匯出。CLI、瀏覽器端的 Palette Explorer 和 Agent Skill 共用同一套色彩運算與對比規則，所以同一個 seed 在三者都會得到相同結果。

> [!NOTE]
> 工具內的色彩對比檢查只是挑選配色的依據，**不代表網站已通過 WCAG**。

## 功能

- **可重現的生成**：同一個 seed 會產生相同的候選；沒有指定 seed 時，工具會自動產生並記錄。
- **深色、淺色與雙主題**：雙主題可選 `paired`（共用品牌方向）或 `independent`（分開取樣）。
- **鎖色與參考色**：可以鎖定背景或主色，也能從圖片或外部色票 JSON 取得 anchors。
- **比較與檢查**：最多並排比較四個候選，可在 Dashboard、管理後台、內容網站三種模板中預覽，也提供 protan、deutan、tritan 色覺模擬。
- **歷史紀錄**：已拒絕的候選會在之後生成時排除。CLI 和 Explorer 可以交換歷史 JSON。
- **專案整合**：用本機的專案設定檔加入額外的對比、色相與固定色規則，再把色票角色映射到既有的 CSS 變數。
- **多種匯出**：支援 CSS（依 `data-theme` 限定作用範圍）、JSON、DTCG 2025.10、`DESIGN.md`，以及可離線開啟的 `preview.html`。
- **全部在本機執行**：CLI、Explorer 和 Skill 都不需要連網，圖片與 JSON 只在你的電腦上讀取。

## 快速開始

### 先決條件

- [Node.js 24 LTS](https://nodejs.org/)
- pnpm 10.34.9（透過 Corepack 使用；若已啟用 pnpm，可省略指令中的 `corepack`）

### 安裝與第一次生成

```sh
git clone https://github.com/carpmhw/PaletteDiverge.git
cd PaletteDiverge
corepack pnpm install --frozen-lockfile

node apps/cli/src/index.ts generate --mode dark --seed 20261205 --out ./palette-output
node apps/cli/src/index.ts preview ./palette-output --out ./preview.html
```

用瀏覽器開啟 `preview.html`，就能比較產生的候選。

> [!TIP]
> 只想試用介面的話，不必安裝任何東西，直接開啟[線上 Explorer](https://carpmhw.github.io/PaletteDiverge/)。

## CLI

```sh
node apps/cli/src/index.ts generate --mode dark --seed 20261205 --out ./palette-output
node apps/cli/src/index.ts validate ./palette-output/palettes/001.json --json
node apps/cli/src/index.ts compare ./palette-output/palettes/001.json ./palette-output/palettes/002.json --json
node apps/cli/src/index.ts export ./palette-output/palettes/001.json --format css --out ./theme.css
node apps/cli/src/index.ts preview ./palette-output --out ./preview.html
node apps/cli/src/index.ts generate --mode light --seed 20261205 --out ./light
node apps/cli/src/index.ts generate --mode both --pairing paired --seed 20261205 --out ./dual
node apps/cli/src/index.ts validate ./dual/pairs/001.json --json
node apps/cli/src/index.ts preview ./palette-output --layout review --template admin --out ./review.html
node apps/cli/src/index.ts export ./palette-output --format css --map mapping.json --out ./tokens
```

### 生成選項

| 選項 | 說明 |
| --- | --- |
| `--mode dark\|light\|both` | 預設為 `dark` |
| `--pairing paired\|independent` | 雙主題的配對策略；`paired` 共用品牌方向，`independent` 分開取樣 |
| `--candidates` / `--count` | `--candidates` 是嘗試生成的組數，預設 512（1–4096）；`--count` 是最多回傳幾組，預設 12（1–32） |
| `--harmony`、`--min-distance` | 色彩和諧方式與候選之間的最小差異 |
| `--locks <JSON>` | 角色對應 HEX 的鎖色設定 |
| `--anchors <JSON>` | HEX 陣列形式的參考色；雙主題時需搭配 `paired` |
| `--exclude <JSON>` | 要排除的 fingerprint 陣列 |
| `--history <file>` / `--ignore-history` | 排除歷史中同模式且已拒絕的樣本；`--ignore-history` 不讀取歷史檔，但 `--exclude` 仍然生效 |
| `--integration <file>` | 套用本機專案設定檔，見[專案整合](#專案整合) |
| `--summary` / `--lang en\|zh-TW` | 為每個候選附上固定格式的摘要，並指定摘要語言（預設 `en`） |
| `--force` | 只會替換由本工具輸出、且沒有自訂檔案的目錄 |

候選不足時，仍會輸出已產生的合格部分。雙主題以「完整一組」計數，輸出包含 `pairs/`、各自的 palette JSON，以及依模式分開的診斷。

`--force` 會先完整寫好新內容再切換目錄，切換期間目錄可能短暫無法讀取。如果切換中斷而留下 `.palette-backup`，下一次執行 `generate` 時，會先恢復可驗證的舊輸出。

### 批次匯出

`export <generation-dir> --format css --map mapping.json --out <dir>` 會為每個候選寫出一個 `NNN.css`（雙主題檔含兩個模式）。這是全有或全無：只要有候選驗證未通過，就不寫任何檔案、回傳 `3` 並列出失敗的編號；映射沒有涵蓋候選的模式，或輸入錯誤（包含候選數為零的產出目錄）則回傳 `2`。`--force` 只會替換只含 `NNN.css` 的目錄；生成目錄自己的 `tokens/` 也符合，因此不要把 `--out` 指到它。`--integration` 只能搭配 `--map`。

### 退出碼

| 代碼 | 意義 |
| --- | --- |
| `0` | 滿足請求 |
| `1` | 執行錯誤 |
| `2` | 無效輸入 |
| `3` | 對比驗證未通過 |
| `4` | 候選不足 |

使用 `--json` 時，stdout 只會輸出機器可讀的內容。

### 歷史紀錄

```sh
node apps/cli/src/index.ts history add ./palette-output/palettes/001.json --file history.json --status accepted
node apps/cli/src/index.ts generate --history history.json --seed 20261206 --out ./next
```

- `history add <palette-or-pair.json> --file history.json --status saved|accepted|rejected`：記錄選定的候選。
- `history add <history.json>` 或 `history import <history.json>`：依 ID 合併從 Explorer 匯出的紀錄，並保留原本的狀態。
- `history list`、`delete <id>`、`clear --yes`、`export --out <copy.json>` 也都必須指定 `--file`。

> [!WARNING]
> 如果另一個 CLI 正在寫入同一個歷史檔，操作會回報檔案已鎖定，可以稍後重試。若寫入程序被強制終止，請先確認沒有程序正在寫入，再刪除錯誤訊息列出的 `.palette-history-lock`。

### 從圖片取色

```sh
node apps/cli/src/index.ts extract inspiration.webp --seed 20261205 --count 5 --out anchors.json
node apps/cli/src/index.ts generate --anchors anchors.json --seed 20261205 --out ./palette-output
```

取色只在本機進行。生成時還會輸出 `anchor-report.json`，列出每個主色與最接近的參考色之間的 OKLab 距離。

### 預覽選項

| 選項 | 說明 |
| --- | --- |
| `--template dashboard\|admin\|content` | 選擇範例頁面 |
| `--template <file.html>` | 自訂範本：需搭配 `--layout review`，每組候選（配對的每一側）以沙箱 iframe 顯示該檔案，並提供角色變數（有 `--map` 時加上專案變數）。範本只能以 CSS 變數引用顏色，不可含 script、事件屬性、`<link>`、`<iframe>`、`@import` 或外部網址，上限 512 KB；可從 `skills/color-exploration/assets/template-example.html` 開始。圖片與字型只能從 `data:` URL 載入，相對路徑（如 `logo.png`、`url(bg.png)`）雖能通過範本檢查，但會被預覽的 CSP 擋下而不顯示；範本內的外部連結不會被導覽（點擊無作用），`#` 錨點可用 |
| `--template-width <px>` | 自訂範本的設計寬度，預設 1280，只接受 320–2560 的整數。範本固定以此寬度渲染、再等比縮小到欄寬（不放大），窄欄或兩組並排時仍呈現專案的桌面版面；使用自訂範本時面板不分欄，範本在上、資訊在下。範本被縮小時，標題下方會出現 `Open at full size`，在同頁對話框以原尺寸檢視（`Close` 或 Escape 關閉）。只能搭配自訂範本檔，否則結束碼 2 |
| `--layout grid\|review` | 預設 `grid` 顯示所有候選；`review` 一次顯示一組，旁邊有候選清單、上一個／下一個，並可釘選一組做兩欄比較。`generate` 寫出的 `preview.html` 一律是 `grid` |
| `--map <file>` | 每個候選多一個收合的 `Mapped variables` 區塊，列出變數、來源與未映射角色；無法匯出時顯示 `Cannot export:` 與原因 |
| `--integration <file>` | 以專案設定檔重新驗證映射的角色；只能搭配 `--map`，須與匯出時使用同一份 |

### 匯出

匯出格式有 CSS、JSON 和 DTCG 2025.10。選定方案後，可以再用 `export --format design --out ./DESIGN.md` 匯出設計文件。CSS 以 `[data-theme="dark"]` 與 `[data-theme="light"]` 限定作用範圍；雙主題可以匯出成一份合併的 CSS，也可以分別匯出兩個 palette。顯示的對比值一律無條件捨去到小數第二位（例如 4.499 顯示 4.49），判定仍以原始數值為準。離線的 `preview.html` 可切換為跟隨系統偏好、手動選擇模式，或並排顯示。

## Palette Explorer

Explorer 是在瀏覽器執行的介面，所有運算都在本機完成，不需要安裝 Skill 也能使用。可以直接開啟[線上版](https://carpmhw.github.io/PaletteDiverge/)，或在本機啟動：

```sh
corepack pnpm --filter explorer dev     # 開發伺服器
corepack pnpm --filter explorer build   # 產物在 apps/explorer/dist，需透過靜態 HTTP 服務開啟
```

- **探索**：選擇深色、淺色或雙主題，以 seed 生成配色。常用設定一直顯示，鎖色等進階設定收在可展開的區塊。生成後畫面會捲到色票工作區，焦點移到預覽。
- **預覽**：點一下色票就會開啟預覽，可在 Dashboard、管理後台和內容網站模板之間切換。
- **決定**：預覽旁有「接受／拒絕／儲存候選」與「匯出」。每組色票只有一個目前狀態：按另一個狀態即取代，再按一次已按下的按鈕即撤銷。狀態記在本機歷史，重新載入或以相同設定重新生成後仍會顯示，卡片上也會標示「已接受／已拒絕／已儲存」。「匯出」會切到檢查並聚焦匯出格式。
- **比較**：勾選最多四個候選，再按比較並排顯示；並排最多兩欄，其餘往下排，下方還有候選時會提示。手機一次顯示一組，用分段按鈕切換。雙主題可以切換或並排，外框維持固定以便比較；也可以下載目前比較內容的離線 HTML（包含全部勾選的候選）。
- **檢查**：選擇模式、編輯後重新驗證，或複製、下載 token。在檢查中改過顏色的色票視為另一組，不沿用原本的決策狀態。
- **輔助工具**：頁面下方可展開「歷史紀錄工具」（搜尋、開啟、刪除、匯入匯出歷史 JSON、清空）、「圖片取色工具」（從本機圖片取參考色）與「色彩資料集工具」（見下節）。

> [!TIP]
> [`examples/explorer/`](examples/explorer/) 為每個會讀檔的工具準備了範例：色票、雙主題配對、專案設定、CSS 映射、色彩資料集、歷史紀錄與取色圖片，可直接載入試用，也可當成格式參考。
- **色覺模擬**：protan、deutan、tritan 模擬會標出圖表中可能難以分辨的類別。模擬不會修改原始 tokens 或對比報告，也不能當作診斷工具。
- **介面語言**：可切換繁體中文或英文，瀏覽器會記住你的選擇。桌面版的色票清單與預覽並排顯示，手機版則分成多個分頁。

### 匯入外部色彩

在 **Color dataset** 選取本機 JSON，確認色票與來源資訊後，按 **Use dataset anchors**。這個功能支援單一主題和 Brand paired 模式。

```json
{
  "colors": ["#284760", "#F2BD73"],
  "source": "自製品牌色票，2026-12",
  "license": "CC0-1.0"
}
```

- 檔案上限為 64 KiB，需包含 1 至 32 個不透明的 `#RRGGBB` 色值。重複的顏色會合併；格式錯誤時不會套用。
- `source` 和 `license` 可以是名稱、識別碼或 URL。空白或未提供時顯示 **Missing**，非文字值顯示 **Unrecognized**。
- 檔案只會在選取後由瀏覽器讀取。來源與授權只是檔案內的聲明，工具不會連線查證，也不會把它們寫入匯出的色票檔。

## 專案整合

把配色套到既有網站前，可以先用兩份本機 JSON 描述專案的限制和變數名稱。工具只會產生報告和 CSS 供你審查，不會修改網站。

**專案設定檔**（`project.json`）會在生成和驗證時加入專案規則，每個模式各自設定：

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
| `textUsage` | 宣告哪些填色角色會當成文字，放在哪些表面上，並檢查對比 |
| `avoidHues` | 讓指定角色避開某段色相；`roles` 可用群組 `@accents`（主色、hover、active、次要色、連結、focus ring）與 `@charts`（`chart1`–`chart4`）；列入規則的圖表角色在生成時會被移出該範圍，而非拒絕候選（見 `skills/color-exploration/references/integration.md`） |
| `maxChroma` | 限制角色的彩度上限 |
| `fixedColors` | 檢查網站上原有的固定色，與生成配色之間的對比是否足夠；`awayFrom`／`minHueDistance` 可用群組 `@accents`、`@charts` |
| `accentUsage` | `strict`（預設）或 `split`；`split` 讓 `accent` 只當填色，文字改用另外推導的 `accentText`（需搭配 `textUsage.accent`） |
| `onText` | `tinted` 或不透明 HEX，推導填色上的文字色 `inkOn*`；任一狀態不通過的角色會退回 `on*` 色 |
| `fixedColors[].textOn` | 檢查印在固定色上的文字（`{ "color": 角色或 HEX, "minContrast": 3\|4.5 }`）；逐候選檢查；`color` 為 HEX 且不通過時，所有候選都被拒絕；為角色時只拒絕該候選 |
| `roleSet: "admin"` | 以專案設定檔產生側邊欄、狀態色等管理後台角色 |

**CSS 映射檔**（`mapping.json`）把色票角色或固定 HEX 對應到專案原有的 CSS 變數：

```json
{
  "schemaVersion": 1,
  "selector": "root-data-theme",
  "modes": {
    "dark": { "variables": [
      { "name": "--paper", "role": "background" },
      { "name": "--tag", "hex": "#f6e27a" }
    ] }
  }
}
```

```sh
node apps/cli/src/index.ts generate --integration project.json --seed 20261205 --out ./palette-output
node apps/cli/src/index.ts validate ./palette-output/palettes/001.json --integration project.json --json
node apps/cli/src/index.ts export ./palette-output/palettes/001.json --format css --map mapping.json --integration project.json --out ./mapped.css
```

- 沒有專案設定檔、或設定檔未指定 `roleSet` 時，管理後台角色會在匯出時即時推導；推導的檢查有任何一項未通過，匯出會拒絕。`accentText` 與 `inkOn*` 不會即時推導，必須先在專案設定檔啟用 `accentUsage: "split"` 或 `onText`。
- 這些角色、`accentText` 與 `inkOn*` 只出現在專案報告和映射後的 CSS，不會寫進 palette JSON。
- 映射後的 CSS 在每個模式區塊後，會以 `/* Unmapped … */` 註解列出未映射的角色。
- 生成時會另外輸出 `integration-report.json`。專案規則的結果和基本對比分開列出，請兩者都看。
- `--map` 只能搭配 `--format css`，CLI 會列出沒有被映射到的角色。映射裡的固定 HEX 不會因此自動通過檢查。
- Explorer 的管理後台預覽會顯示狀態行：全部採用專案設定檔、即時推導，或部分採用專案設定檔（X／Y 組）其餘推導；推導的檢查未通過時，會接著列出失敗的檢查 id。
- Explorer 的 **專案設定**（Project settings）和 **審查 CSS 映射**（Review CSS mapping）也能載入相同的檔案，下載前可以先看映射結果。

完整的欄位說明見 [`skills/color-exploration/references/integration.md`](skills/color-exploration/references/integration.md)。

## Agent Skill

`skills/color-exploration` 讓 AI Agent 依照固定流程使用這套工具：生成候選、提供預覽、等你選定後才匯出，並在取得明確同意後才修改網站。以下使用最新的 Skills CLI，直接從 GitHub 安裝：

```sh
npx --yes skills@latest add carpmhw/PaletteDiverge --list
npx --yes skills@latest add carpmhw/PaletteDiverge --skill color-exploration -a codex claude-code opencode -y
```

- 這樣會追蹤預設分支；要固定版本時，在來源後加上 `@<tag-or-sha>`，例如 `carpmhw/PaletteDiverge@v3.0.0`。已經 clone 儲存庫時，也可以把 `carpmhw/PaletteDiverge` 換成本機路徑。
- 預設安裝到專案層級；加上 `-g` 會安裝到使用者層級，加上 `--copy` 則會複製檔案而不是建立連結。
- 安裝後，用 Node 24 LTS 執行 Skill 目錄內的 `scripts/color-explore.mjs`。不需要安裝 npm 套件、另外取得 Explorer，也不需要連網。
- 可用 `list`、`check`、`update color-exploration`、`remove color-exploration` 檢視或管理 Skill，每個指令都要使用與安裝時相同的 scope。`check` 發現有更新時會回傳 1。
- 要更新固定版本時，必須以相同 scope 明確重新安裝指定的新版本。

> [!TIP]
> `corepack pnpm skill:install-smoke --offline` 會使用受控的 Git refs、隔離的工作目錄和 Linux 網路命名空間，驗證安裝與執行流程。Agent 部分只驗證安裝和資源，不會執行真正的 Agent runtime。

## 部署

Explorer 是純靜態網站。GitHub Pages、任何靜態主機和 Docker 都使用同一份 dist，部署後都用 `tests/e2e/deployment.spec.ts` 驗收。

### GitHub Pages

首次使用前，在儲存庫的 **Settings → Pages → Build and deployment** 選擇 **GitHub Actions**。

[正式發佈](#正式發佈)成功後，**Publish release** 會接著部署同一個 Release，再對實際的 Pages URL 執行 `deployment.spec.ts`，並核對版號。Pages 更新需要一點時間，驗收最多重試 5 次。

如需回退或重新部署，從預設分支手動執行 **Deploy Explorer to GitHub Pages**，填入已公開的正式 Release tag。工作流程會驗證 `SHA256SUMS`、解開 `explorer-static.tar.gz`、回報 Pages URL，並用該 tag 的驗收測試核對實際網址；v4.0.0 以前的 tag 沒有驗收測試，會略過並在摘要註明。

要在本機重跑驗收時，把下列 URL 換成實際網址（結尾要有 `/`），並在提示時輸入部署使用的 tag：

```sh
printf '輸入本次部署的 Release tag：'
read -r DEPLOYED_TAG && [ -n "$DEPLOYED_TAG" ] &&
  EXPLORER_BASE_URL='https://carpmhw.github.io/PaletteDiverge/' \
  EXPLORER_VERSION="${DEPLOYED_TAG#v}" \
  corepack pnpm exec playwright test deployment.spec.ts
```

### 其他靜態主機

把 dist 原樣解開到網站根目錄或子目錄即可，相對資源路徑會跟著所在目錄。入口必須透過 HTTP(S) 開啟。讓 `index.html` 每次重新驗證快取，檔名帶內容雜湊的 `assets/` 則可以長期快取。

> [!NOTE]
> IndexedDB 中的歷史紀錄會依瀏覽器 origin 隔離。換到其他網域或 port 時，可以用歷史 JSON 搬移紀錄。

### Docker

請在已驗收版本的儲存庫根目錄建置，映像標籤取自該版本的 `package.json`。Node/pnpm 建置階段會產生 Explorer dist，Nginx runtime 只負責提供靜態檔案。

```sh
VERSION=$(node -p 'require("./package.json").version') &&
  docker build --tag "palettediverge:$VERSION" . &&
  docker run --rm --name palette-explorer -p 127.0.0.1:8080:80 "palettediverge:$VERSION"
```

在另一個終端從儲存庫根目錄執行驗收，預期版號取自目前容器使用的映像標籤：

```sh
IMAGE=$(docker inspect --format '{{.Config.Image}}' palette-explorer) &&
  EXPLORER_BASE_URL='http://127.0.0.1:8080/' \
  EXPLORER_VERSION="${IMAGE##*:}" \
  corepack pnpm exec playwright test deployment.spec.ts
```

回退時，先執行 `docker stop palette-explorer`，再用相同參數啟動部署前保留的上一版映像，並重新執行上述驗收。

<details>
<summary>首次部署：從 v3.0.0 靜態包建立回退 image</summary>

舊 tag 沒有 Dockerfile，因此要用正式發佈的 v3.0.0 靜態包另外建立 image：

```bash
set -euo pipefail
docker build --target runtime --tag palettediverge:nginx-runtime .
rollback=$(mktemp -d)
release=https://github.com/carpmhw/PaletteDiverge/releases/download/v3.0.0
curl -fsSL "$release/explorer-static.tar.gz" -o "$rollback/explorer-static.tar.gz"
curl -fsSL "$release/SHA256SUMS" -o "$rollback/SHA256SUMS"
(cd "$rollback" && grep -F '  explorer-static.tar.gz' SHA256SUMS | sha256sum --check)
mkdir "$rollback/dist"
tar -xzf "$rollback/explorer-static.tar.gz" -C "$rollback/dist"
docker build --tag palettediverge:3.0.0 -f - "$rollback" <<'EOF'
FROM palettediverge:nginx-runtime
COPY dist/ /srv/explorer/
EOF
```

</details>

### 部署煙霧測試

```sh
corepack pnpm --filter explorer build
bash scripts/explorer-deploy-smoke.sh
```

這個測試需要 Docker、Python 3、curl，以及用 `corepack pnpm exec playwright install chromium` 安裝的 Chromium。它會分別在專案子路徑和容器中驗證入口、靜態資源、深色與淺色生成、JSON 匯出，並逐檔比對兩種部署的 dist。

## 開發

### 專案結構

```text
apps/
  cli/                  命令列工具
  explorer/             Palette Explorer（React + Vite）
packages/
  color-engine/         共用的取樣、對比、雙主題配對、取色、色覺模擬與歷史邏輯
  palette-schema/       palette 與歷史紀錄的 schema
  palette-export/       CSS、JSON、DTCG、DESIGN.md 匯出
  preview-components/   預覽模板元件
skills/color-exploration/  Agent Skill（打包後的單檔腳本與參考文件）
examples/explorer/      Explorer 各工具的範例檔
scripts/                Skill 打包、覆蓋率、安裝與部署驗收、發佈版號腳本
tests/
  contracts/            Vitest 契約測試
  e2e/                  Playwright 瀏覽器與部署驗收
```

> [!NOTE]
> 規格（`openspec/`）與設計文件（`docs/`）只保存在維護者本機，不隨儲存庫發佈。

### 常用指令

| 指令 | 說明 |
| --- | --- |
| `corepack pnpm lint` | ESLint 檢查 |
| `corepack pnpm typecheck` | TypeScript 型別檢查 |
| `corepack pnpm test` | Vitest 單元與契約測試 |
| `corepack pnpm check:coverage` | 覆蓋率檢查 |
| `corepack pnpm test:e2e` | 建置 Explorer 後執行 Playwright 測試 |
| `corepack pnpm build` | 建置所有套件與 Explorer |
| `corepack pnpm skill:build` / `skill:check` | 重新打包 Skill，或檢查打包結果是否為最新版本 |

## 發佈

### 準備版本

合入 `main` 後，[Prepare release](https://github.com/carpmhw/PaletteDiverge/actions/workflows/prepare-release.yml) 會依上次正式發佈以來的提交維護一張發佈 PR：`fix:` 升修訂版、`feat:` 升次版，`!` 或 `BREAKING CHANGE` footer 升主版；純文件與維護提交不單獨升版。例如 `v4.1.0` 後合入 `feat(explorer): …` 會建議 `4.2.0`。PR 會列出依據、同步套件版號並重建 Skill。日常提交不需要調版號。

- 審閱並合併 PR 才算核准版本。若 `main` 剛更新，先等 **Prepare release** 跑完再審閱；若重算失敗，先處理該次錯誤。若要覆寫，在 **Prepare release** 選 `main`，填入未占用的正式 `version`（例如 `4.3.0`）；不可低於當前建議。重新執行時保留有效覆寫，請勿直接修改機器人分支 `release/next`。
- 如 GitHub 阻擋建立 PR，請確認組織政策允許，且儲存庫 **Settings → Actions → General → Workflow permissions** 已允許 GitHub Actions 建立 PR。工作流不會替 PR 核准或合併。
- 若 `main` 已核准新版但尚未建立正式 Release，準備流程會提示等待。正式發佈後可再次手動執行 **Prepare release**，或等下一次推送至 `main` 再計算。

### 正式發佈

1. 確認要發佈的 `main` 提交已通過 CI。
2. 在 GitHub Actions 開啟 [Publish release](https://github.com/carpmhw/PaletteDiverge/actions/workflows/release.yml)，選擇 `main`，保持 `publish` 與 `deploy` 勾選、`tag` 留空，然後按 **Run workflow**。
3. 工作流程會從該提交的 `package.json` 讀取版本並建立遠端 tag。驗證只做 CI 沒涵蓋的部分：相依套件稽核、建置、遠端安裝驗收與打包，通過後才建立 Release。
4. Release 建立後，會同時進行兩件事：
   - **部署**：部署到 GitHub Pages 並驗收，見 [GitHub Pages](#github-pages)。不想更新網站時，啟動前取消勾選 `deploy`。
   - **帶回 `dev`**：把 Release tag 指向的提交帶回 `dev`。能快轉就快轉，否則建立 `chore(release): 將 vX.Y.Z 帶回 dev` 合併提交。

- 如果 `main` 的版本已經正式發佈過（例如只合入了 `ci:`、`docs:`、`chore:` 提交），工作流程會在建立 tag 前停止並說明沒有新版本可發佈，既有的 Release、tag 與網站都不受影響。
- 如果驗證失敗，重新執行原本那次 workflow，就會沿用同一個提交的 tag；工作流程不會移動已存在的 tag。若只想驗收既有的 tag，取消勾選 `publish` 並填入該 tag。
- 部署或驗收失敗時，Release 與 tag 都會保留；修正後用 **Deploy Explorer to GitHub Pages** 重新部署同一個 tag。
- 帶回 `dev` 發生衝突時，該步驟會失敗並列出衝突檔案，`dev` 維持原狀。請在本機執行 `git switch dev && git merge vX.Y.Z`，解決衝突後推送。若 `dev` 設有分支保護，需允許 GitHub Actions 推送，否則同樣改為手動合併。
