# 風格參考範例

10 組常見產品設計語言的起點配色，取自社群整理的設計語言圖鑑。每組原本只有背景、卡片、邊框與強調 4 色；這裡把它們拆成 `generate` 可以直接讀的鎖色（`--locks`）與參考色（`--anchors`），其餘角色由引擎補齊並驗證對比。名稱只描述風格，不代表任何品牌的官方配色。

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

## 使用方式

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

## 為什麼有些強調色不鎖定

- **改用參考色**：`precise-dark`、`warm-document`、`industrial-hardware`、`dot-matrix` 的原強調色亮度在中間，白字和黑字放上去都到不了 4.5:1，`onAccent / accent` 無法合格；`industrial-hardware` 的 `#ff4f00` 在卡片 `#dfdfd9` 上也不到 3:1。鎖定時 512 個候選全數被淘汰，因此改成參考色：保留色相與彩度，由引擎調整亮度。調整後的強調色可能比原色深或淺不少，例如 `industrial-hardware` 會變成較深的磚紅。
- **鎖定組只要 2 組**：4 色全鎖時，候選的差異只剩文字色、次要強調色等少數角色，第 3 組以後會因為太像已選出的組（預設 `--min-distance 0.06`）而被略過，不是對比問題。需要更多組時可以調低 `--min-distance`。
- **換 seed 時組數可能變少**：表中組數只保證 seed `20261211`。以 seed 1–20 試跑，`monochrome`、`dark-glass` 約六成只出 1 組，原因是引擎補出的 `borderInteractive`、`textMuted` 在 `surfaceHover` 上差一點對比；其他鎖定組與 `warm-document` 偶爾少 1 組；`precise-dark`、`industrial-hardware`、`dot-matrix` 都能穩定出 3 組。
