# PaletteDiverge 開發指引

## 專案結構（TypeScript／pnpm）

| 路徑 | 職責 |
| --- | --- |
| `packages/palette-schema/` | 色票、配對、歷史、專案設定與映射契約 |
| `packages/color-engine/` | 生成、配對、距離、對比與專案規則 |
| `packages/palette-export/`、`packages/preview-components/` | 匯出格式與共用預覽樣板 |
| `apps/cli/` | 參數、檔案 I/O 與輸出 |
| `apps/explorer/` | React／Vite 介面、Worker 生成與 iframe 預覽 |
| `skills/color-exploration/` | 離線 Skill、指引與發佈產物 |
| `scripts/` | 生成品質檢查、Skill 打包、部署驗收與發佈 |
| `tests/contracts/`、`tests/e2e/` | Vitest 契約測試、Playwright 瀏覽器驗收 |

## 修改原則

- 文件與程式註解用繁體中文。新增或修改的函數在簽章上方交代意圖或限制；簡單 getter 與測試案例除外。
- 規則與驗證集中在共用套件，CLI、Explorer 與 Skill 只處理各自的互動與 I/O。
- 相同 seed 與設定須可重現，未啟用專案設定時維持原結果。修改生成、配對或匯入時核對舊資料、色值、雜湊與順序；變更契約前先在規格說明相容策略。
- 色票、圖片、歷史與專案設定留在本機。Explorer 維持 iframe 隔離；CLI／Skill 離線執行不得依賴 CDN 或額外安裝。
- CLI 審閱頁的自訂 HTML 範本須可離線顯示。每組候選用獨立 iframe，保留 `sandbox` 與 CSP，阻擋外部導覽並允許同頁錨點。
- Explorer 操作文字與輔助名稱在 `apps/explorer/src/locale.ts` 維護繁中與英文。變更互動時核對鍵盤、焦點與窄螢幕；語言切換不得改動匯出欄位或識別值。
- 行為變更與可重現缺陷須補契約或瀏覽器測試。CLI 子程序沿用局部逾時，避免調高全域逾時。
- 涉及 OpenSpec 時，用 `openspec list --json` 找出變更，讀取提案、設計、差異規格與任務，驗收後才勾選。勿強制加入 Git 忽略的 `openspec/`、`docs/` 或暫存檔；缺少本機規格屬正常情況。

## 開發與驗證

使用 Node.js 24 與 `package.json` 指定的 pnpm。以下 pnpm 指令均在根目錄加上 `corepack pnpm` 前綴。

安裝依賴用 `install --frozen-lockfile`，按需用 `exec playwright install chromium` 安裝鎖定版瀏覽器。

純文件修改執行 `git diff --check` 並核對指令與連結。程式修改按下表累加驗證。

| 修改範圍 | 驗證指令 |
| --- | --- |
| 所有程式修改 | `lint`、`typecheck`、`test` |
| 建置或部署 | `build` |
| 配色生成、色彩距離或對比規則 | `check:coverage`（深色與淺色生成品質） |
| 生成、配對、推薦、風格規則或參考配方 | `check:references`、`check:style-profiles`、`check:counterparts`（CI 同樣執行；`--write` 只在本機使用，須審閱差異） |
| Explorer、CLI 離線預覽或共用預覽元件 | `test:e2e` |
| CLI、`color-engine`、`palette-schema`、`palette-export`、預覽樣板或 Skill 打包 | `skill:check` |
| Skill 安裝或離線能力 | `skill:install-smoke --offline` |

若 Skill 產物過時，先核對來源，再執行 `skill:build` 並重跑 `skill:check`。勿手改生成的 bundle、manifest 或預覽樣板。

## 提交與發佈

- 使用 Conventional Commits，不相容變更標記 `!` 或 `BREAKING CHANGE` footer。日常開發不調版號。
- CI 僅在推送至 `dev`、`main` 或手動啟動時執行，建立 PR 不會觸發。
- 未經授權不得推送、合併、發佈或部署。保留既有 tag，流程見 [README 發佈說明](README.md#發佈)。
- README 的 Docker 標籤取自建置時的 `package.json`，Pages 驗收用實際部署的 tag。安裝範例可用 `skills@latest`，CI 使用鎖定版 Skills CLI。
