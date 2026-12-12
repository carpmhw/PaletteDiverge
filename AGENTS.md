# PaletteDiverge 開發指引

PaletteDiverge 是 TypeScript／pnpm 工作區，提供共用的配色生成與驗證引擎、CLI、React／Vite Explorer，以及可離線執行的 Agent Skill。

## 專案結構

| 路徑 | 職責 |
| --- | --- |
| `packages/palette-schema/` | 色票、配對、歷史、專案設定與映射的資料契約 |
| `packages/color-engine/` | 生成、配對、距離、對比與專案規則；CLI 與 Explorer 共用 |
| `packages/palette-export/`、`packages/preview-components/` | 匯出格式與共用預覽樣板 |
| `apps/cli/` | 命令列參數、檔案 I/O 與輸出 |
| `apps/explorer/` | 靜態瀏覽器介面；生成使用 Worker，預覽使用隔離的 iframe |
| `skills/color-exploration/` | 可安裝的 Skill、使用指引與發佈產物 |
| `tests/contracts/`、`tests/e2e/` | Vitest 契約測試與 Playwright 瀏覽器驗收 |

## 修改原則

- 文件與程式註解用繁體中文。新增或修改的函數在簽章上方交代意圖或限制；簡單 getter 與測試案例除外。
- 規則改在共用套件，入口只處理各自的互動與 I/O。避免在 CLI、Explorer 或 Skill 各寫一套驗證。
- 保持相同 seed 與設定下的結果可重現。改動生成、配對或匯入時，核對舊資料、色值、雜湊及順序；未啟用專案設定時維持原結果。若需要改變資料契約，先在規格中說明相容策略。
- 色票、圖片、歷史及專案設定留在使用者裝置。沿用 Explorer 的本機處理與 iframe 隔離；CLI／Skill 的離線執行不可依賴 CDN 或額外安裝。
- CLI 審閱頁的自訂 HTML 範本須可離線顯示。每組候選使用獨立的 iframe，保留 `sandbox` 與 CSP 限制，攔截外部導覽並允許同頁錨點跳轉。
- Explorer 的操作文字及輔助名稱透過 `apps/explorer/src/locale.ts` 維護繁體中文與英文。變更互動時核對鍵盤操作、焦點與窄螢幕；介面語言不應改動匯出資料的欄位或識別值。
- 行為變更與可重現的缺陷應有對應驗收：引擎、CLI 與資料契約放 `tests/contracts/`，實際瀏覽器操作放 `tests/e2e/`。CLI 子程序測試沿用既有局部逾時設定，避免調高全域逾時。

## 開發與驗證

- 使用 Node.js 24 和 `package.json` 指定的 pnpm。從根目錄執行 `corepack pnpm install --frozen-lockfile`。Playwright 與 Chromium 版本以鎖檔為準；需要安裝瀏覽器時用 `corepack pnpm exec playwright install chromium`。
- 一般檢查：`corepack pnpm lint`、`corepack pnpm typecheck`、`corepack pnpm test`。涉及建置或部署時加跑 `corepack pnpm build`。
- 修改配色生成、色彩距離或對比規則時，加跑 `corepack pnpm check:coverage`，檢查深色與淺色模式的生成品質。
- 修改 Explorer、CLI 離線預覽或共用預覽元件時，加跑 `corepack pnpm test:e2e`。
- 修改 CLI、共用引擎或預覽樣板時，執行 `corepack pnpm skill:check`。若產物過時，先確認來源正確，再執行 `corepack pnpm skill:build` 並重跑比對。不要手改生成的 bundle、manifest 或預覽樣板產物。安裝或離線能力有變更時，使用 `corepack pnpm skill:install-smoke --offline` 驗收。
- `.github/workflows/ci.yml` 僅在推送至 `dev` 或 `main` 時自動執行，也可手動啟動。建立 PR 不會另行觸發 CI。
- 若工作涉及 OpenSpec，從 `openspec list --json` 找到對應變更，讀取其提案、設計、差異規格與任務；完成驗收才勾選。`openspec/`、`docs/` 與本機工具暫存依 `.gitignore` 排除，不強制加入提交，也不把缺少本機規格的 checkout 視為故障。

## 提交與發佈

- 使用 Conventional Commits：`fix` 建議修訂版、`feat` 建議次版，不相容變更使用 `!` 或 `BREAKING CHANGE` footer。日常開發不調版號；`main` 上的 **Prepare release** 會維護發佈 PR、同步工作區版本並重建 Skill。
- 合併發佈 PR 是對版號的核准；正式發佈仍須人工啟動，並等待要發佈的同一提交通過 CI。保留既有 tag；GitHub Pages 另以正式 Release tag 部署。未經授權，不推送、合併、發佈或部署。
- README 的 Docker 映像標籤取自所建置的 `package.json`，Pages 驗收使用實際部署的 tag。使用者安裝範例可用 `skills@latest`；CI 使用工作區鎖定的 Skills CLI。
