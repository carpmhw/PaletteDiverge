# 風格參考範例

現行共 30 種風格，全部取自 [VoltAgent/awesome-design-md](SOURCES.md)（MIT，固定版本）。第一期擴充風格庫時新增 20 組，第七期沿用原十組的 ID 與名稱重新取材。現行配方及出處見 [`catalog.json`](catalog.json)（格式見 [`CATALOG.md`](CATALOG.md)），30 份配方的量測見 [`quality-report.json`](quality-report.json)。舊的 [`index.json`](index.json) 只列本機相容版的原始配方。

`style-profile.json` 是由 `deep-teal-data` 來源原色算出的風格特徵範例，可直接傳給 `generate --style-profile`。啟用前後的足額率、組內距離與偏差見 [`STYLE-PROFILES.md`](STYLE-PROFILES.md)。

## 舊十組（本機相容版）

這十組的原版與建議版來自未標示授權的社群圖鑑，現行版已改用 awesome-design-md 重新製作（見下方「現行三十組」）。舊配方原樣保留供重現：目錄、[`index.json`](index.json) 與以下指令都不變，同一引擎與參數會得到相同的 HEX、雜湊、順序與組數。機器可讀的條目在 [`legacy-catalog.json`](legacy-catalog.json)（格式同 `catalog.json`），量測在 [`legacy-quality-report.json`](legacy-quality-report.json)；相容索引只留在本機，不會進入 Explorer 建置。

原十組是常見產品設計語言的起點配色。每組原本只有背景、卡片、邊框與強調 4 色；這裡把它們拆成 `generate` 可以直接讀的鎖色（`--locks`）與參考色（`--anchors`），其餘角色由引擎補齊並驗證對比。名稱只描述風格，不代表任何品牌的官方配色。

`tests/contracts/reference-examples.test.ts` 會用下表的 seed 與組數實際生成一次，確認每組仍生得出來、鎖色沒有被改動。

| 目錄 | 模式 | 風格 | 背景／卡片／邊框 | 強調色 | 組數 |
| --- | --- | --- | --- | --- | --- |
| [`precise-dark`](precise-dark/) | dark | 精密暗黑：炭灰分層、1px 微光描邊 | `#08090a` `#141517` `#26272b` | 參考 `#5e6ad2` | 3 |
| [`monochrome`](monochrome/) | dark | 極致黑白：純黑底、白色主鈕 | `#000000` `#0a0a0a` `#262626` | 鎖定 `#ffffff` | 2 |
| [`fintech-grid`](fintech-grid/) | light | 金融精密：冰藍淺底、網格線 | `#f6f9fc` `#ffffff` `#e3e8ee` | 鎖定 `#635bff` | 2 |
| [`warm-document`](warm-document/) | light | 溫潤文檔：紙感暖灰，另鎖文字 `#37352f` | `#ffffff` `#f7f6f3` `#e9e9e6` | 參考 `#2383e2` | 3 |
| [`airy-gallery`](airy-gallery/) | light | 光感留白：畫廊淺灰、大圓角 | `#f5f5f7` `#ffffff` `#e5e5ea` | 鎖定 `#0071e3` | 2 |
| [`industrial-hardware`](industrial-hardware/) | light | 工業硬體：陽極鋁灰、功能橙 | `#ecece8` `#dfdfd9` `#b5b5ac` | 參考 `#ff4f00` | 3 |
| [`dark-glass`](dark-glass/) | dark | 效率毛玻璃：深炭底、珊瑚光 | `#111113` `#1c1c22` `#2e2e38` | 鎖定 `#ff6363` | 2 |
| [`dot-matrix`](dot-matrix/) | dark | 點陣機械：啞黑、單點紅 | `#0a0a0a` `#141414` `#2a2a2a` | 參考 `#d71921` | 3 |
| [`mood-pastel`](mood-pastel/) | light | 情緒色彩：霧紫柔彩、懸浮白窗 | `#ede8ff` `#ffffff` `#d8d2f8` | 鎖定 `#4c5bff` | 2 |
| [`swiss-functional`](swiss-functional/) | light | 功能主義：檔案米白、墨黑直線、信號紅 | `#f4f3ee` `#eae8e1` `#141413` | 鎖定 `#e60012` | 2 |

機器可讀的同一份清單在 [`index.json`](index.json)。

## 舊十組使用方式

```sh
# 強調色鎖定的組（目錄內只有 locks.json）
node apps/cli/src/index.ts generate --mode light --seed 20261211 --count 2 \
  --locks examples/references/fintech-grid/locks.json --out ./fintech-grid

# 強調色作為參考色的組（另有 anchors.json）
node apps/cli/src/index.ts generate --mode dark --seed 20261211 --count 3 \
  --locks examples/references/precise-dark/locks.json \
  --anchors examples/references/precise-dark/anchors.json --out ./precise-dark
```

想只取氣氛、不保留原本的明暗層次時，可以拿掉 `--locks`，只用 `--anchors`。

`anchors.json` 是色彩資料集格式（`colors`、`source`、`license`），CLI 只讀 `colors`；出處留在檔案裡，在 Explorer 匯入時會顯示。

**在 Palette Explorer 使用**：先把主題模式切到表中的模式，再匯入同一份檔案：

1. 展開「進階生成」，在「鎖定顏色」按「匯入鎖色 JSON」選 `locks.json`。背景與強調色會填入欄位，其他角色列在下方，可個別移除。
2. 有 `anchors.json` 的組：展開「色彩資料集工具」，以「匯入色彩資料集」選 `anchors.json`，確認出處後按「套用資料集參考色」。
3. 種子填 `20261211`、結果數填表中組數，再生成。

## 現行三十組

每組資料夾都有 `locks.json` 與 `anchors.json`（參考色檔的 `source` 標明衍生出處），用法與舊十組相同。原十組的現行版放在 `refreshed/<id>/`，不引用舊資料夾。來源文件、擷取的原色與授權範圍見 [`SOURCES.md`](SOURCES.md)；為什麼鎖定或改用參考色寫在 `catalog.json` 的 `rationale`。

| 目錄 | 模式 | 風格與場景 | 強調色 | seed／組數 |
| --- | --- | --- | --- | --- |
| [`precise-dark`](refreshed/precise-dark/) | dark | 精密暗黑：開發者工具、專案追蹤等資訊密集的深色產品介面 | 鎖定 `#5e6ad2` | 20261211／2 |
| [`monochrome`](refreshed/monochrome/) | dark | 極致黑白：作品集、發表頁等以黑白對比為主的深色頁面 | 鎖定 `#fcfdff` | 20261211／2 |
| [`fintech-grid`](refreshed/fintech-grid/) | light | 金融精密：金融、支付後台等冷色淺底與網格線介面 | 鎖定 `#533afd` | 20261211／2 |
| [`warm-document`](refreshed/warm-document/) | light | 溫潤文檔：筆記、文件、知識庫等長文閱讀介面 | 參考 `#5645d4` | 20261211／3 |
| [`airy-gallery`](refreshed/airy-gallery/) | light | 光感留白：產品展示、畫廊等大量留白的淺色頁面 | 鎖定 `#0066cc` | 20261211／2 |
| [`industrial-hardware`](refreshed/industrial-hardware/) | light | 工業硬體：硬體產品、工具類介面的陽極鋁灰與功能橙 | 鎖定 `#d74100` | 20261211／2 |
| [`dark-glass`](refreshed/dark-glass/) | dark | 效率毛玻璃：啟動器、指令面板等深炭底與珊瑚強調的工具 | 鎖定 `#ff6161` | 20261211／2 |
| [`dot-matrix`](refreshed/dot-matrix/) | dark | 點陣機械：硬體品牌、極簡工具等啞黑底單點紅介面 | 鎖定 `#da291c` | 20261211／2 |
| [`mood-pastel`](refreshed/mood-pastel/) | light | 情緒色彩：健康、生活風格等霧紫柔彩的淺色介面 | 鎖定 `#7b3ff2` | 20261211／2 |
| [`swiss-functional`](refreshed/swiss-functional/) | light | 功能主義：編輯、檔案類等淺灰底墨黑線條與信號紅的介面 | 鎖定 `#e60000` | 20261211／2 |
| [`emerald-platform`](emerald-platform/) | light | 翡翠平台：資料庫、後端平台等白底近黑字、單一翠綠行動鈕的開發者工具 | 參考 `#3ecf8e` | 20261211／3 |
| [`deep-teal-data`](deep-teal-data/) | dark | 深青資料庫：資料庫雲服務等深青底、亮綠膠囊按鈕的深色介面 | 鎖定 `#00ed64` | 20261211／2 |
| [`immersive-audio`](immersive-audio/) | dark | 沉浸音訊：音樂、串流播放器等近黑底、單一亮綠功能色的媒體介面 | 參考 `#1ed760` | 20261211／3 |
| [`acid-newsroom`](acid-newsroom/) | dark | 酸性新聞：科技新聞、媒體首頁等炭黑底配酸性薄荷與紫外線色塊的深色介面 | 參考 `#3cffd0` | 20261211／2 |
| [`cream-editorial`](cream-editorial/) | light | 奶油編輯：AI 產品、長文閱讀等奶油紙底、襯線標題與陶土色行動鈕的介面 | 參考 `#cc785c` | 20261211／3 |
| [`magazine-mono`](magazine-mono/) | light | 雜誌黑白：科技雜誌、評論網站等白底黑字、只以藍色連結點綴的編輯介面 | 鎖定 `#000000` | 20261211／2 |
| [`olive-devtool`](olive-devtool/) | light | 橄欖開發工具：產品分析等灰綠紙底、琥珀強調的活潑開發者工具 | 參考 `#f7a501` | 20261211／3 |
| [`cafe-green`](cafe-green/) | light | 咖啡館綠：零售、會員等暖米色底、品牌綠行動鈕的介面 | 鎖定 `#00754a` | 20261211／2 |
| [`creator-gallery`](creator-gallery/) | light | 創作者畫廊：作品集、設計社群等白底、墨黑膠囊按鈕配粉紅重點的畫廊介面 | 鎖定 `#0d0c22` | 20261211／2 |
| [`luxury-gold`](luxury-gold/) | dark | 奢華金：高級品牌、展示頁等純黑底、金色唯一行動鈕的深色介面 | 參考 `#ffc000` | 20261211／3 |
| [`console-blue`](console-blue/) | dark | 主機藍：遊戲平台、商店等純黑底與鈷藍行動鈕的深色介面 | 參考 `#0070d1` | 20261211／3 |
| [`marketplace-coral`](marketplace-coral/) | light | 市集珊瑚：訂房、市集等白底、珊瑚紅行動鈕的消費者介面 | 參考 `#ff385c` | 20261211／3 |
| [`enterprise-carbon`](enterprise-carbon/) | light | 企業碳灰：企業後台、文件等白底碳灰字、方角與單一藍色的介面 | 參考 `#0f62fe` | 20261211／3 |
| [`money-lime`](money-lime/) | light | 匯款萊姆：金融、匯款等白底灰綠卡片、萊姆綠品牌色的介面 | 參考 `#9fe870` | 20261211／3 |
| [`aubergine-workplace`](aubergine-workplace/) | light | 茄紫協作：團隊協作、訊息等白底與奶油色區塊、茄紫主色的介面 | 參考 `#4a154b` | 20261211／3 |
| [`sunset-cream`](sunset-cream/) | light | 夕陽奶油：AI 模型、品牌頁等奶油黃區塊與日落橙的介面 | 參考 `#fa520f` | 20261211／3 |
| [`wellness-earth`](wellness-earth/) | light | 健康大地：健康、生活風格等米色紙底、大地色系配藍色行動鈕的介面 | 參考 `#2a72de` | 20261211／3 |
| [`midnight-violet`](midnight-violet/) | dark | 午夜紫羅蘭：錯誤追蹤等深紫夜色底、電光萊姆強調的開發者工具 | 參考 `#c2ef4e` | 20261211／3 |
| [`retro-chrome`](retro-chrome/) | light | 復古鉻灰：懷舊遊戲、收藏站等淡冰藍底、白卡片與鉻靛藍邊框的介面 | 鎖定 `#3d4f97` | 20261211／2 |
| [`warm-tasks`](warm-tasks/) | light | 暖色待辦：待辦、生產力工具等暖白底、單一紅色行動鈕的介面 | 參考 `#e34432` | 20261211／3 |

```sh
node apps/cli/src/index.ts generate --mode light --seed 20261211 --count 3 \
  --locks examples/references/emerald-platform/locks.json \
  --anchors examples/references/emerald-platform/anchors.json --out ./emerald-platform
```

只想取氣氛時，可以只用 `anchors.json`；`catalog.json` 每個配方的 `primary` 是原始主色，也可以單獨當參考色使用。

## 舊十組建議版（本機相容版）

每組另有建議版（`<目錄>/suggested/`，或在建議值與原版相同時沿用原資料夾），配方、調整理由與來源原色記在 [`legacy-catalog.json`](legacy-catalog.json)，格式見 [`CATALOG.md`](CATALOG.md)。原版的檔案與輸出都不變。

| 風格 | 建議版調整 | seed／組數 | seed 1–20 足額（建議版／同組數原版） |
| --- | --- | --- | --- |
| `precise-dark` | 鎖定原色 `#5e6ad2`，懸停 `#5964cb`、按下 `#535ec5`、白字 | 20261211／2 | 5／20 |
| `monochrome` | 保留原值 | 20261211／2 | 7／7 |
| `fintech-grid` | 加入同色參考色，連結、焦點框、圖表跟隨主色色相 | 20261211／2 | 18／18 |
| `warm-document` | 次要文字鎖定暖灰 `#65635e` | 20261211／3 | 13／19 |
| `airy-gallery` | 互動邊框鎖定中性灰 `#6e6e73` | 20261212／2 | 18／16 |
| `industrial-hardware` | 鎖定保留色相的橙 `#d74100`，懸停 `#c13a00`、按下 `#ae3300` | 20261211／2 | 16／20 |
| `dark-glass` | 保留原值 | 20261211／2 | 8／8 |
| `dot-matrix` | 鎖定原色 `#d71921`，懸停 `#d00719`、按下 `#c80011`、白字 | 20261211／2 | 8／20 |
| `mood-pastel` | 加入同色參考色，連結、焦點框、圖表跟隨主色色相 | 20261211／2 | 18／18 |
| `swiss-functional` | 互動邊框鎖定與細線相同的墨黑 `#141413` | 20261211／2 | 15／15 |

建議版優先保留原色與風格一致性；足額率下降的組在 `legacy-catalog.json` 的 `rationale` 說明取捨。原版與建議版共 20 份配方的數字來自 [`legacy-quality-report.json`](legacy-quality-report.json)，以 `corepack pnpm check:references` 重現。

```sh
node apps/cli/src/index.ts generate --mode dark --seed 20261211 --count 2 \
  --locks examples/references/precise-dark/suggested/locks.json \
  --anchors examples/references/precise-dark/suggested/anchors.json --out ./precise-dark-suggested
```

## 舊十組為什麼有些強調色不鎖定

以下比值都是實測（`legacy-quality-report.json` 的 `sourceAccent`），分列預設、懸停、按下三種狀態，不以單一狀態概括全部：

- **`precise-dark`、`dot-matrix`**：原色配白字在預設狀態合格（`#5e6ad2` 4.69:1、`#d71921` 5.18:1），但深色模式下引擎把懸停、按下提亮（`#7180ea`／`#6e7ce6`、`#f13b38`／`#f8433f`），白字只剩 3.51／3.69:1、3.87／3.57:1；黑字則在預設狀態就不足（4.46:1、4.05:1）。`onAccent` 必須同時適用三種狀態，所以鎖定時 512 個候選全數被淘汰。原版改用參考色，代價是強調色變成亮紫 `#b2c1ff`、粉橘 `#ffa79c`；建議版改為連懸停、按下一起鎖成略暗的同色相，保留原色。
- **`warm-document`**：`#2383e2` 配白字 3.87:1，預設狀態就不合格；黑字 5.41:1 雖合格，但淺色模式的懸停、按下會變暗，黑字降到約 3:1。
- **`industrial-hardware`**：`#ff4f00` 對卡片 `#dfdfd9` 只有 2.46:1，白字 3.29:1。改用參考色後主色變成磚紅 `#b51b00`，色相由 37° 偏到約 32°，且與危險色幾乎相同；建議版改用保留色相的 `#d74100`。
- **鎖定組只要 2 組**：4 色全鎖時，候選的差異只剩文字色、次要強調色等少數角色，第 3 組以後會因為太像已選出的組（預設 `--min-distance 0.06`）而被略過，不是對比問題。需要更多組時可以調低 `--min-distance`。
- **換 seed 時組數可能變少**：表中組數只保證列出的 seed。以 seed 1–20 試跑，`monochrome` 有 13 個、`dark-glass` 有 12 個 seed 只出 1 組；原因是合格候選彼此距離低於 0.06（每個 seed 仍有四百多個對比合格的候選），不是對比不足。其他鎖定組偶爾少 1 組，原版 `precise-dark`、`industrial-hardware`、`dot-matrix` 都能穩定出 3 組。各 seed 的不足原因列在 `legacy-quality-report.json`。
