# Palette Explorer 範例檔

這些檔案可以直接載入 [Palette Explorer](https://carpmhw.github.io/PaletteDiverge/) 對應的工具，也可以當成自行撰寫或讓 Agent 產生同類檔案的格式參考。`tests/contracts/explorer-examples.test.ts` 會用 Explorer 相同的解析規則檢查每個檔案，格式改變時 CI 會提醒更新。

| 檔案 | 在 Explorer 的位置 | 載入後會看到 |
| --- | --- | --- |
| [`palette.json`](palette.json) | 探索區的 **Import palette JSON** | 一組深色色票加入清單並開啟預覽 |
| [`theme-pair.json`](theme-pair.json) | 同上 | 一組深淺主題配對，預覽可切換或並排 |
| [`project.json`](project.json) | **Project settings** | 生成與檢查時加入專案規則（深淺各自設定），預覽顯示專案檢查結果 |
| [`mapping.json`](mapping.json) | 檢查檢視的 **Review CSS mapping** | 目前色票的角色對應到 `--page-bg`、`--brand` 等變數，可預覽與下載 CSS |
| [`tailwind-mapping.json`](tailwind-mapping.json)、[`shadcn-mapping.json`](shadcn-mapping.json) | 檢查檢視的 **Prepare framework theme** | 載入 `theme-pair.json` 後，列出 Tailwind CSS v4 或 shadcn/ui 的變數、作用域與缺漏；可選 `site.css` 比對差異，確認後下載 |
| [`site.css`](site.css)、[`site-review.json`](site-review.json) | 頁面下方 **CSS audit** 選取 `site.css` | 列出 15 個色彩變數與 2 個略過項目；確認 `:root` 的模式後執行健檢，可看到次要文字對比不足、重複與近似色。`site-review.json` 是給 CLI 的已審閱清單 |
| [`color-dataset.json`](color-dataset.json) | 頁面下方 **Dataset tools** | 4 個品牌色與來源、授權資訊，按 **Use dataset anchors** 後作為參考色生成 |
| [`history.json`](history.json) | 頁面下方 **History tools** 的 **Import history JSON** | 已接受、已拒絕各一筆；啟用「排除歷史中已拒絕的色票」後，生成會略過被拒絕的那組 |
| [`inspiration.png`](inspiration.png) | 頁面下方 **Image tools** | 取出 `#284760`、`#f2bd73`、`#3f8f6b`、`#c2553d` 四個參考色，比例 50%、25%、16%、9% |

## 如何重新產生

色票、配對與歷史是用 CLI 以固定 seed 產生的，不是手寫。引擎版本改變後可以照下列步驟更新（`engineVersion` 舊了不影響匯入，Explorer 會用實際 token 重新驗證）：

```sh
out=$(mktemp -d)
node apps/cli/src/index.ts generate --mode dark --seed 20261205 --count 2 --out "$out/dark"
node apps/cli/src/index.ts generate --mode both --pairing paired --seed 20261205 --count 1 --out "$out/dual"
cp "$out/dark/palettes/001.json" examples/explorer/palette.json
cp "$out/dual/pairs/001.json" examples/explorer/theme-pair.json
rm -f examples/explorer/history.json
node apps/cli/src/index.ts history add "$out/dark/palettes/001.json" --file examples/explorer/history.json --status accepted
node apps/cli/src/index.ts history add "$out/dark/palettes/002.json" --file examples/explorer/history.json --status rejected
```

`project.json`、`mapping.json`、`color-dataset.json` 與 `site.css` 是手寫的。`tailwind-mapping.json` 與 `shadcn-mapping.json` 是框架映射草稿，內容須與 `frameworkMappingDraft` 相同，由契約測試核對。`site-review.json` 以 sha256 綁定 `site.css`；修改 `site.css` 後，須以 `audit --json` 輸出的 `review` 重建並重新確認。完整欄位說明見 [`integration.md`](../../skills/color-exploration/references/integration.md)。這些檔案也能用在 CLI，例如：

```sh
node apps/cli/src/index.ts generate --mode both --pairing paired --integration examples/explorer/project.json --out ./palette-output
node apps/cli/src/index.ts export examples/explorer/theme-pair.json --format css --map examples/explorer/mapping.json --out ./mapped.css
node apps/cli/src/index.ts export examples/explorer/theme-pair.json --format shadcn --map examples/explorer/shadcn-mapping.json --out ./shadcn-theme.css
node apps/cli/src/index.ts audit examples/explorer/site.css --map examples/explorer/site-review.json
node apps/cli/src/index.ts extract examples/explorer/inspiration.png --seed 20261205 --count 4 --out anchors.json
```
