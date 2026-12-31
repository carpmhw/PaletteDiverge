<div align="center">

<img src="apps/explorer/src/favicon.svg" alt="" width="80" height="80">

# PaletteDiverge

**為網站挑選深色、淺色或成對主題，在實際介面樣板中比較，再匯出設計色票。**

[線上試用 Explorer](https://carpmhw.github.io/PaletteDiverge/) · [下載 Release](https://github.com/carpmhw/PaletteDiverge/releases/latest) · [安裝 Agent Skill](#agent-skill)

[![CI](https://github.com/carpmhw/PaletteDiverge/actions/workflows/ci.yml/badge.svg)](https://github.com/carpmhw/PaletteDiverge/actions/workflows/ci.yml)
![Version](https://img.shields.io/github/v/release/carpmhw/PaletteDiverge)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)

</div>

PaletteDiverge 先篩掉未通過必要對比的配色，再挑出差異足夠的候選。Explorer、CLI 與 Agent Skill 共用引擎；相同引擎版本、seed、設定與排除資料可重現結果。圖片、色票與專案資料都在本機處理。

## 快速開始

想直接看效果，開啟 [Palette Explorer](https://carpmhw.github.io/PaletteDiverge/)，選擇主題模式後按「生成」。也可以匯入[深淺配對範例](examples/explorer/theme-pair.json)並排預覽。

要在本機執行，準備 [Node.js 24](https://nodejs.org/) 與 Corepack，在儲存庫根目錄安裝依賴：

```sh
git clone https://github.com/carpmhw/PaletteDiverge.git
cd PaletteDiverge
corepack pnpm install --frozen-lockfile
corepack pnpm --filter explorer dev
```

只用 [CLI](#cli) 時，安裝依賴後即可執行，無須啟動開發伺服器。

## Palette Explorer

直接按「生成」即可取得預設的 12 組結果。要重現某次生成，請使用相同種子與設定，也可在種子欄按 Enter。展開「進階生成」可調整候選數（1–4096）、配色關係、鎖色、鎖色 JSON 與歷史排除；收合後設定仍有效。「生成說明」列出種子、候選數與結果數的用途。

生成區下方的工具列提供「圖片取色」、「資料集」、「匯入」、「專案」、「歷史」與「CSS 健檢」。桌面的工具與候選清單共用左欄：首次開啟顯示圖片取色，生成成功後換成候選清單；開啟工具會暫時取代清單，按「關閉工具」即可返回，原本的捲動位置與勾選都會保留。手機底部面板預設收起，可直接切換工具，按「關閉工具」或 Esc 收起。切換工具會保留當頁草稿。

**手機操作**：按「色票」開關候選清單，選取後清單會收起並回到預覽；清單與工具共用底部面板，開啟其中一項就會收起另一項。用方向鍵移到工具，按 Enter 或空白鍵開啟。面板頂端的「關閉工具」隨時可用，內容可獨立捲動。審閱時按 Esc 先關對話框，再按一次收起面板。留在「匯入」時，色票 JSON 匯入成功會收起面板並聚焦新預覽，取消選檔則留在原入口。在「圖片取色」按「使用參考色」或在「資料集」按「套用資料集參考色」，會回到「生效中的限制」查看數量和待生成狀態，按「生成」才換批次。

**匯入檔案**：在「匯入」選擇「匯入色票 JSON」，驗證通過後會新增一張色票或一組主題配對並立即預覽，保留原比較勾選及基準。選擇「匯入 DESIGN.md」（上限 256 KiB）後，先核對角色映射及模式，確認才更新設定，再按「生成」換批次。取消審閱會捨棄該次映射，焦點回到文件入口。

選錯檔案時可依欄位旁的提示重選同一檔案，取消選檔不會改動內容。鎖色 JSON 請到「進階生成」，歷史與色彩資料集 JSON 分別到「歷史」與「資料集」，專案設定 JSON 到「專案」的「專案設定」載入或移除。

讀檔期間可切換工具。文件或 CSS 健檢在離開後讀取完成，可返回原工具按「繼續審閱」。色票會加入讀取完成時的候選清單。「重設」或確認「恢復這份快照」會讓仍在讀取的色票、文件、鎖色、專案設定、資料集、圖片與健檢檔案失效。已開啟過的健檢草稿與獨立的歷史匯入會保留。重新載入頁面後，原始檔案須重新選取。

1. **選起點**：從 [30 組風格](examples/references/)挑選「保留原色」、「自由延伸」或「相似風格」，也能從圖片取色、匯入 JSON 或 `DESIGN.md`。風格可依冷暖、主色彩度、背景明度與文字對比篩選，已有色票時還能依相近或差異程度排序。確認設定後按「生成」，表單第二列的「生效中的限制」會列出鎖色、專案規則，以及尚未套用到目前結果的變更。
   圖片取色後按「使用參考色」才會更新生成條件。若看到「待生成」，可展開「生效中的限制」查看與上次生成批次的差異、來源及授權。還原所有差異後提示會消失。運算中修改的條件留待下次生成；取消或失敗會保留前一批結果。
2. **比較與檢查**：一次最多生成 32 組，在候選清單中上下捲動瀏覽。預覽上方可直接接受、拒絕、儲存或匯出；按「色值」查看各角色的 HEX，雙主題會分側列出，「加入專案」、「局部調整」與推薦入口則收在「更多操作」。最多勾選四組，桌面每列最多並排兩組，手機一次查看一組，在儀表板、管理後台或內容網站樣板切換預覽。可模擬色覺差異或切換灰階，查看相近的圖表色與狀態色；勾選「加強文字對比」會另列 7:1 結果，不影響基本檢查。也能編輯 HEX 並重新檢查對比。勾選兩組以上時，預覽下方會列出各組與基準的差異：變更角色、最低文字對比、難以分辨的圖表色，展開後可看逐角色色差與各狀態最差對比。基準預設為第一個勾選的色票，可隨時切換；缺少的一側標為無法比較。
3. **推薦另一模式**：在預覽或檢查的「更多操作」中按「推薦對應淺色／深色主題」（雙主題可選保留哪一側），以畫面上的色值固定該側，只生成另一模式。可切換品牌一致、嚴格保留主色或相似風格延伸，調整 seed 與組數，並把最多四組推薦和保留側並列比較；展開「排名依據」可看各項差異與分側檢查。選「嚴格保留主色」時會先列出固定條件是否衝突；結果不足時可看未通過的色對，並自行決定改試品牌一致，或搜尋相近明度的主色（另外列出，不算嚴格結果）；改試成功後才會切換策略，取消或失敗時嚴格結果與已找到的主色都保留。按「建立雙主題」才會加入清單，原批次、比較勾選與歷史都不變，「返回原批次」會回到原本的選取。結果和 CLI `counterpart` 相同。
4. **局部調整**：在「更多操作」中按「局部調整」，選取要改的角色群組（背景與表面、文字與邊框、圖表色、狀態色、主色與強調色）或個別角色，再選擇重新產生、微調明度／彩度／冷暖，或修正文字對比。未選取、已鎖定的角色與雙主題另一側完全不變。沒有合格草稿時會列出受阻的色對，由你決定是否擴大範圍；範圍外原有的未通過項目也會標明。確認草稿後才加入為新候選，可復原最近一次，生成新批次後不能再復原。
5. **留存與交付**：接受、拒絕或儲存候選，下一輪可排除已拒絕的色票。歷史保存在瀏覽器，可透過 JSON 與 CLI 交換。切換網域前請先匯出。

**整理專案**：按色票「更多操作」中或歷史紀錄旁的「加入專案」，即可存成具名版本，並加上標籤、備註與收藏。在「專案」中可用名稱、標籤、收藏、主題、來源風格及主色 HEX 組合搜尋，也能選取二到四個版本並排比較。同一組色票存進不同專案後各自獨立，收藏不影響歷史決策或排除規則。

**保存與恢復工作**：「保存快照」會為每個專案保留最近一份生成設定、色票與比較勾選。重開頁面時只會提示，確認後才恢復，對比會重新檢查，不會自動生成。圖片、匯入的檔案、檔名與路徑都不保存；原本若用了專案設定或 `DESIGN.md` 風格目標，須重新提供同一份檔案，或明確放棄後才能繼續生成。快照另外記錄這批色票生成時的專案設定識別；若保存前改載了別的設定，恢復並補回檔案後仍會提示「尚未套用到目前色票」，直到換回原設定或重新生成。

資料集來源若含斜線或反斜線（合法的公開網址除外），會視為本機路徑，在快照中改記為 `Missing`，因此名稱含斜線的來源也會被遮蔽；授權與參考色照常保留，原資料集不變。

舊版快照仍可恢復，但沒有記錄批次的專案設定，會標明無法確認；再次保存後改用新格式，舊版 Explorer 無法讀取。舊快照中的路徑在恢復時只遮蔽顯示，不會自動改寫；要從瀏覽器移除，請恢復後再按「保存快照」，或使用「清除專案」。

> [!IMPORTANT]
> 專案、版本與快照只留在目前的瀏覽器與網域，不包含在歷史 JSON 中，也無法匯出到其他裝置；清除網站資料會一併移除。「清除專案」不會刪除歷史，歷史須在「歷史」另行清除。

**匯入 `DESIGN.md`**：支援 UTF-8 文件（上限 256 KiB）中 YAML 前置區塊的單層 `colors:`、Markdown 色表及色彩段落條列。只讀取不透明的 `#RRGGBB`，略過程式碼與 HTML。套用前可核對原名、模式與角色，處理衝突或略過不需要的色值。文件原文不會存入歷史。

**健檢既有網站**：在「CSS 健檢」選取本機 CSS（上限 256 KiB），確認每個變數的模式與角色後執行。結果列出未通過與未驗證的色對、重複與近似色，以及缺少對側的角色，報告可下載為 JSON。只讀取靜態自訂變數，不推論層疊；檔案不會上傳、儲存或修改。

**交付到 Tailwind CSS v4 或 shadcn/ui**：在檢查檢視按「準備框架主題」，逐模式核對變數、來源角色、作用域與缺漏，也可選取本機 CSS 比對差異。勾選確認後才能下載；套用後再選取同一個檔案，即可找出不符的變數、未達門檻的色對，以及可能被其他宣告改寫而無法驗證的色對。與 CLI 使用相同的輸入時，輸出一致。

> [!NOTE]
> 對比檢查僅涵蓋已驗證的色對與狀態，不能據此判定整個網站符合 WCAG。詳見[色彩公式與門檻](packages/color-engine/README.md)。

## CLI

### 生成與預覽

```sh
node apps/cli/src/index.ts generate --mode dark --seed 20261205 --out ./dark
node apps/cli/src/index.ts generate --mode both --pairing paired --seed 20261205 --out ./dual
```

用瀏覽器開啟輸出目錄內的 `preview.html`。預設從 512 個候選中選出最多 12 組。單色票放在 `palettes/`，完整雙主題放在 `pairs/`。雙主題用 `paired` 共用品牌方向，或用 `independent` 分開取樣。

### 固定一側，推薦另一側

例如喜歡上一批深色的第 7 組，可保留整張色票，只生成淺色候選。若來源已是雙主題，用 `--keep` 指定保留側：

```sh
node apps/cli/src/index.ts counterpart --from ./dark/palettes/007.json --out ./matches
node apps/cli/src/index.ts counterpart --from ./dual/pairs/001.json --keep light --strategy similar --out ./dark-options
node apps/cli/src/index.ts counterpart --from ./dark/palettes/007.json --strategy strict --diagnose --suggest-accent --out ./strict
```

預設推薦 6 組。`--strategy brand` 優先維持主色色相，`strict` 固定主色 HEX，`similar` 保留冷暖與層次、允許主色變化。嚴格保色可能沒有合格結果，工具不會自動放寬限制。

`counterpart-report.json` 的分數表示風格相似度，改色後原分數失效。`--diagnose` 說明候選為何不足；`--suggest-accent` 另外列出調整主色明度後可行的配對，不計入嚴格結果，組數不足仍回傳 4。詳見[推薦策略](skills/color-exploration/references/counterpart.md)、[30 組實測](examples/references/COUNTERPARTS.md)與[主色替代實測](examples/references/ACCENT-SUGGESTIONS.md)。

### 驗證與匯出

選定 `matches` 的第一組後，檢查兩側並匯出 CSS 與設計交接文件：

```sh
node apps/cli/src/index.ts validate ./matches/pairs/001.json --json
node apps/cli/src/index.ts export ./matches/pairs/001.json --format css --out ./theme.css
node apps/cli/src/index.ts export ./matches/pairs/001.json --format design --out ./DESIGN.md
```

另支援 JSON、DTCG 2025.10。自動化可用 `--json` 讀取標準輸出。退出碼：`0` 成功、`1` 執行錯誤、`2` 無效輸入、`3` 驗證失敗、`4` 候選不足（保留合格結果與診斷）。

鎖色、參考色、圖片取色、風格偏好、歷史與自訂 HTML 預覽見 [CLI 指南](skills/color-exploration/references/cli-usage.md)。

### 健檢既有 CSS

先列出變數與審閱草稿，確認 `review` 中的模式、角色與底層後另存成檔案，再執行檢查：

```sh
node apps/cli/src/index.ts audit examples/explorer/site.css --json
node apps/cli/src/index.ts audit examples/explorer/site.css --map examples/explorer/site-review.json --json
```

有必檢色對未通過時仍輸出報告並回傳 `3`；回傳 `0` 只代表沒有已知失敗，須另看未驗證數與完整度。支援的語法與報告欄位見[健檢指南](skills/color-exploration/references/audit.md)。

## 專案整合

用 [project.json](examples/explorer/project.json) 加入文字對比、色相、彩度與固定色限制，再用 [mapping.json](examples/explorer/mapping.json) 將角色映射到網站既有的 CSS 變數：

```sh
node apps/cli/src/index.ts generate --integration examples/explorer/project.json --seed 20261205 --out ./project
node apps/cli/src/index.ts export ./project/palettes/001.json --format css --map examples/explorer/mapping.json --integration examples/explorer/project.json --out ./mapped.css
```

Tailwind CSS v4 與 shadcn/ui 使用獨立的框架映射。先以 `--dry-run` 核對提案與基準差異，再輸出；自行套用後，用 `compare-css` 重讀檔案，核對變數並重算對比：

```sh
node apps/cli/src/index.ts export examples/explorer/theme-pair.json --format shadcn --map examples/explorer/shadcn-mapping.json --baseline examples/explorer/site.css --dry-run
node apps/cli/src/index.ts export examples/explorer/theme-pair.json --format tailwind-v4 --map examples/explorer/tailwind-mapping.json --out ./tailwind-theme.css
node apps/cli/src/index.ts compare-css ./tailwind-theme.css --theme examples/explorer/theme-pair.json --map examples/explorer/tailwind-mapping.json
```

單側色票只輸出該側。shadcn/ui 輸出完整 HEX，不相容以 `hsl(var(--name))` 引用通道的舊模板。詳見[框架指南](skills/color-exploration/references/frameworks.md)。

匯出 `DESIGN.md` 時也可加上 `--integration`，依當前色值列出 `accentText`、`inkOn*` 等衍生文字色可用的底色與狀態。工具不會修改網站。詳見[整合指南](skills/color-exploration/references/integration.md)與 [Explorer 範例](examples/explorer/)。

## Agent Skill

```sh
npx --yes skills@latest add carpmhw/PaletteDiverge --skill color-exploration -a codex claude-code opencode -y
```

安裝後，Agent 可用 Node.js 24 離線執行[內附 CLI](skills/color-exploration/SKILL.md)。例如：「產生 6 組深色主題讓我比較，等我選定後再推薦對應淺色。」選定後才匯出，修改網站需另行授權。固定版本可在來源後加 `@<tag-or-sha>`。

## 部署

**靜態主機**：執行 `corepack pnpm --filter explorer build`，透過 HTTP(S) 提供 `apps/explorer/dist/`。GitHub Pages 在 **Settings → Pages** 選 **GitHub Actions**，正式發佈後自動部署。

**Docker**：以建置時的專案版本標記映像，開啟 <http://127.0.0.1:8080/>。

```sh
VERSION=$(node -p 'require("./package.json").version') &&
  docker build --tag "palettediverge:$VERSION" . &&
  docker run --rm --name palette-explorer -p 127.0.0.1:8080:80 "palettediverge:$VERSION"
```

在另一個終端驗收。測試 Pages 時改用實際部署網址（結尾保留 `/`）與該次部署的版本。

```sh
IMAGE=$(docker inspect --format '{{.Config.Image}}' palette-explorer) &&
  EXPLORER_BASE_URL='http://127.0.0.1:8080/' EXPLORER_VERSION="${IMAGE##*:}" \
  corepack pnpm exec playwright test deployment.spec.ts
```

## 開發

在根目錄以 `corepack pnpm <指令>` 執行。首次跑瀏覽器測試前，先執行 `corepack pnpm exec playwright install chromium`。

| 用途 | 指令 |
| --- | --- |
| 程式檢查與測試 | `lint`、`typecheck`、`test`、`test:e2e` |
| 建置與生成品質 | `build`、`check:coverage` |
| 配方、風格與跨主題推薦 | `check:references`、`check:style-profiles`、`check:counterparts` |
| Skill 打包與離線驗收 | `skill:build`、`skill:check`、`skill:install-smoke --offline` |

CI 也會執行 `check:references`、`check:style-profiles` 與 `check:counterparts`，只核對、不改寫。報告過期時會指出檔名；確認變動符合預期後，在本機為該指令加上 `--write` 重寫，並審閱差異再提交。

## 發佈

1. 合入 `main` 後，[Prepare release](https://github.com/carpmhw/PaletteDiverge/actions/workflows/prepare-release.yml) 依 Conventional Commits 建議版號，重建 Skill、現行與相容配方報告並驗證。合併發佈 PR 即核准版本，請勿直接修改 `release/next`。
2. 確認該 `main` 提交通過 CI，手動執行 [Publish release](https://github.com/carpmhw/PaletteDiverge/actions/workflows/release.yml)，`tag` 留空。流程建立 tag 與 Release、部署 Pages，再將 tag 合回 `dev`。
3. 失敗時重跑原工作流程，保留既有 tag。若只有 Pages 失敗，使用 **Deploy Explorer to GitHub Pages** 重新部署同一 tag。合回 `dev` 發生衝突時，在本機執行 `git merge vX.Y.Z` 解決後推送。
