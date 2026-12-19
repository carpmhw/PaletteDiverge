# 風格資料庫格式（catalog v1）

[`catalog.json`](catalog.json) 是現行風格資料庫。舊的 [`index.json`](index.json) 與原十組舊資料夾保持原樣，既有指令與匯入方式不必遷移；新消費端改讀 `catalog.json`。原十組的舊條目移到本機相容索引 [`legacy-catalog.json`](legacy-catalog.json)，格式相同、分開解析，避免同 ID、模式與版本碰撞；相容索引不得含可打包的來源，永不進入建置。結構由 `@palettediverge/palette-schema/references` 的 `parseReferenceCatalog` 驗證，檔案存在與鎖色內容由 `scripts/reference-catalog.ts` 的 `loadReferenceCatalog` 檢查。

## 結構

```jsonc
{
  "schemaVersion": 1,
  "sources": [ /* 來源紀錄 */ ],
  "styles": [ /* 風格 */ ],
  "legacy": { "catalog": "legacy-catalog.json", "replaced": [ /* 已替換的風格 ID */ ] }
}
```

`legacy` 可省略：指向本機相容索引，`replaced` 列出現行版已替換、舊配方仍可在相容索引重現的風格 ID，每個 ID 都必須存在於現行 `styles`。

### 來源（`sources[]`）

| 欄位 | 說明 |
| --- | --- |
| `id` | 來源代號，供風格的 `source.ref` 參照，不可重複 |
| `title`、`note` | 來源名稱與使用範圍說明 |
| `url`、`revision` | 原始網址與固定的 40 碼 commit；舊資料沒有就省略 |
| `license` | 授權名稱；舊資料缺漏時寫 `未標示`，不得改掛其他授權 |
| `notice` | 授權全文的相對路徑（相對於本目錄），必須存在 |
| `distribution` | `bundle` 表示可收進 Explorer 等對外發佈的建置（必須附 `notice`）；省略或 `local` 只留在本機範例 |

### 風格（`styles[]`）

| 欄位 | 說明 |
| --- | --- |
| `id` | 穩定的風格 ID（小寫、連字號），全庫唯一；深淺變體掛在同一 ID 下，不重複計數 |
| `name`、`scenario` | 風格名稱與適用場景；名稱只描述風格，不代表任何品牌的官方配色 |
| `source` | `ref` 指向來源 ID；`document` 為固定版本下的原文件網址 |
| `colors` | 來源原色：`name` 為原文件的角色名，`role` 為對應的 token 角色（無對應時省略） |
| `versions` | 可重現的配方，至少要有一個 `suggested` |

### 配方版本（`versions[]`）

| 欄位 | 說明 |
| --- | --- |
| `version`、`mode` | `original`（舊配方原樣）或 `suggested`（建議版）；同一風格內 `version`＋`mode` 不可重複 |
| `path` | 配方資料夾；建議值與原版相同時可沿用原資料夾，不同風格不可共用 |
| `locks`、`anchors` | 資料夾內的鎖色與參考色檔名，至少一個；格式與 CLI `--locks`、`--anchors` 相同 |
| `accentStrategy` | `lock`（鎖色含 `accent`）或 `anchor`（強調色交給參考色），讀取時會核對與鎖色是否一致 |
| `primary` | 自由延伸用的主色：只想取氣氛、不鎖色時可單獨拿來當參考色 |
| `seed`、`count` | 建議 seed 與組數，契約測試保證足額 |
| `rationale` | 為什麼這樣配；保留原值也要寫原因 |
| `adjustments` | 與來源相比的調整：`role`、`from`、`to`、`reason`；`from` 為 `null` 表示來源沒有該角色；`to` 為 `null` 表示不指定固定值，交由引擎產生（例如改用或加入參考色、來源色不鎖定），實際值見品質報告 |

來源原色寫在 `colors`，推導出的值只出現在配方檔與 `adjustments`，兩者不混用。

## 品質報告

[`quality-report.json`](quality-report.json) 記錄現行索引每個配方的量測結果，以 `id`＋`version`＋`mode` 對應 catalog；相容索引另寫 [`legacy-quality-report.json`](legacy-quality-report.json)，兩份不混算：

- `published`：建議 seed 的組數、鎖色是否保留、所有色對是否合格、組內最小距離，主色按鈕各狀態的實際前景／背景／比值／門檻（`interaction`），以及文字三階與主色／危險色距離（`readability`）。
- `sourceAccent`：直接鎖定來源強調色時，引擎補出的預設、懸停、按下狀態分別配白字、黑字與對卡片的比值，用來說明鎖色失敗出在哪個狀態。
- `alternatives`：seed 1–20 的足額數、零結果數、足額率、最小成對距離（每個 seed 少於兩組時不計入；全部不足兩組時為 `null`，表示不適用），以及每個不足 seed 的原因：`contrast` 表示合格候選本身不夠，`similarity` 表示合格候選彼此距離低於 0.06；`pairs` 列出最常淘汰候選的色對與門檻。
- `originalAtSameCount`：建議版改了組數時，以相同組數重算原版的 `alternatives`，方便直接比較。

基準固定為候選預算 512、最小距離 0.06，報告開頭記錄引擎版本。

## 重跑

```sh
# 比對已提交的報告（約 1 分鐘以上，依配方數增加）；結果不同時失敗
corepack pnpm check:references

# 調整配方或引擎升版後重寫報告，再檢視 diff 說明差異
corepack pnpm check:references --write
```

日常的 `corepack pnpm test` 只跑每個配方的建議 seed（`tests/contracts/reference-catalog.test.ts`）、原十組舊輸出金樣（`tests/contracts/reference-examples.test.ts`，比對 `tests/fixtures/reference-golden.json`）與相容索引金樣（`tests/contracts/legacy-references.test.ts`，比對 `tests/fixtures/legacy-reference-golden.json`）；完整矩陣在交付前另跑。
