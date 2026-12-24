# color-engine：色彩運算與判定規則

本文件記錄 `packages/color-engine/src/` 使用的色彩公式、門檻與判定順序，供維護者修改前核對。CLI、Explorer 與 Skill 都呼叫這裡的實作，所以本文件的數值就是三者的共同規則。

> [!IMPORTANT]
> 這裡列的常數（取樣範圍、門檻、權重、亂數的取用順序）都會影響「相同 seed 得到相同結果」。改動任何一項都會讓舊 seed 產生不同色票；請依 `AGENTS.md` 的相容原則先評估，並同步更新本文件。

## 目錄

1. [色彩空間與量化](#1-色彩空間與量化)
2. [可重現性：亂數、雜湊與身分](#2-可重現性亂數雜湊與身分)
3. [候選生成](#3-候選生成)
4. [對比驗證](#4-對比驗證)
5. [篩選、距離與多樣性選取](#5-篩選距離與多樣性選取)
6. [雙主題配對](#6-雙主題配對)
7. [專案規則](#7-專案規則)
8. [推導角色](#8-推導角色)
9. [色覺模擬與加強檢視](#9-色覺模擬與加強檢視)
10. [圖片取色與參考色距離](#10-圖片取色與參考色距離)
11. [候選摘要標籤](#11-候選摘要標籤)
12. [局部精修](#12-局部精修)
13. [候選差異比較](#13-候選差異比較)
14. [既有專案配色健檢](#14-既有專案配色健檢)

另見 [6.1 推薦另一模式](#61-推薦另一模式)、[6.2 嚴格保色診斷](#62-嚴格保色診斷)與 [6.3 主色明度替代搜尋](#63-主色明度替代搜尋)。

## 1. 色彩空間與量化

| 用途 | 色彩空間 | 實作 |
| --- | --- | --- |
| 生成取樣、色相／彩度規則 | OKLCH | `generation.ts`、`project-integration.ts` |
| 色差、距離、聚類 | OKLab 歐氏距離 | `exploration.ts`、`anchors.ts`、`image.ts`、`color-vision.ts` |
| 透明疊色 | sRGB（gamma 編碼值，非線性 sRGB） | `contrast.ts` 的 `paint` |
| 對比 | WCAG 2 相對亮度 | `contrast.ts` |
| 色覺模擬矩陣 | 線性 sRGB | `color-vision.ts` |

**HEX 是唯一真值。** 生成出來的 OKLCH 先以 culori 的 `toGamut('rgb', 'oklch')` 映射回 sRGB 色域（CSS Color 4 的作法：保持 L、H，逐步降低 C），再量化成 8 位元 HEX（不透明時 `#rrggbb`，有 alpha 時 `#rrggbbaa`）。之後的對比、距離、雜湊都以量化後的 HEX 計算，不使用原始 OKLCH。

`tokenFromHex` 由 HEX 反算 `oklch()` 字串：

- L、C、H 與 alpha 取小數 8 位並去掉尾端 0，不使用指數記號。
- C 四捨五入後為 `0` 時，H 一律寫 `0`（無彩色沒有定義色相）。
- alpha 為 1 時省略 `/ alpha`。
- 鎖色與匯入都直接走 `tokenFromHex`，不經 gamut mapping，以忠實保留原 HEX。

## 2. 可重現性：亂數、雜湊與身分

**亂數**（`reproducibility.ts`）：seed 字串先以 UTF-8 編碼，經 32 位元 FNV-1a 雜湊（offset `0x811c9dc5`、prime `0x01000193`）得到初始狀態，再以 Mulberry32 產生 `[0, 1)` 的數列。數列的**取用順序**是生成結果的一部分；在 `candidatesFor` 中增減、調換任何一次 `random()` 都會改變之後所有候選。

**正規化 JSON**：物件鍵依碼位排序，陣列順序保留。`canonicalHash` = 正規化 JSON 的 UTF-8 位元組做 SHA-256，輸出小寫十六進位。

**身分**：

| 欄位 | 計算 |
| --- | --- |
| `tokenHash` | `canonicalHash({ mode, roles })`，`roles` 為角色對 HEX；不含引擎版本，可跨版本比較色值 |
| palette `id` | `${mode}-${engineVersion}-${tokenHash}` |
| `pairId` | `pair-` + `canonicalHash({ dark: dark.id, light: light.id, anchors, strategy })` |
| `profileHash` | 專案設定檔的 `canonicalHash` |

色碼一改，`id`、`fingerprint` 與對比報告都重新計算（`buildPalette`、`restorePalette`），不沿用舊的合格標記。

## 3. 候選生成

實作：`generation.ts` 的 `candidatesFor`。

### 3.1 色相分箱

每次請求先產生兩組 0–11 的 Fisher–Yates 洗牌（背景用一組、主色用一組，分開洗牌以免兩者永遠保持固定相對角度）。第 `i` 個候選：

```text
backgroundHue = baseBins[i mod 12] × 30 + random() × 30
accentHue     = accentBins[i mod 12] × 30 + random() × 30
```

如此前 12 個候選的背景與主色各自不重複地落在 12 個 30° 區間。

### 3.2 和諧方式與次要色相

`harmony` 為 `any` 時，每個候選從 `mono, analogous, complementary, split, triadic, free` 隨機選一。`direction` 以 `random() < 0.5` 決定 ±1。

| harmony | 次要色相位移 |
| --- | --- |
| `mono` | 0° |
| `analogous` | ±30° |
| `complementary` | 180° |
| `split` | ±150° |
| `triadic` | ±120° |
| `free` | `random() × 360°` |

次要色 `accentSecondary` 的色相 = 主色最終色相 + 位移。所有色相以 `((h mod 360) + 360) mod 360` 正規化。

### 3.3 參考色（anchors）與鎖色

- 有 anchors 時，第 `i` 個候選使用 `anchors[i mod n]`：主色色相改用參考色的 H，彩度取參考色 C 並夾在 `[0.06, 0.22]`。參考色是無彩色（H 未定義）時，色相退回 `accentHue`。
- 鎖定的角色直接使用鎖定 HEX（`tokenFromHex`），不參與亮度修正；其他角色仍照常生成，因此鎖色不合格時候選會在驗證階段被淘汰。

### 3.4 取樣範圍（OKLCH）

下表列出各角色的 L、C 與色相來源；`r` 表示一次 `random()`。

| 角色 | 深色 L | 淺色 L | C | H |
| --- | --- | --- | --- | --- |
| `background` | 0.14 + 0.16r | 0.88 + 0.11r | 見下方 baseChroma | backgroundHue |
| `surface` | bg L + step | bg L + step | baseChroma × 0.85 | backgroundHue |
| `surfaceRaised` | bg L + step + 0.025 | bg L + step + 0.02 | baseChroma × 0.8 | backgroundHue |
| `surfaceHover` | bg L + step + 0.045 | bg L + step − 0.035 | baseChroma × 0.75 | backgroundHue |
| `borderSubtle` | hover L + 0.025 | hover L − 0.02 | baseChroma | backgroundHue |
| `borderInteractive` | 0.64 | 0.53 | 0.035 | backgroundHue |
| `text` | 0.86 + 0.1r | 0.15 + 0.17r | 0.03r | textHue |
| `textMuted` | 0.75 + 0.065r | 0.32 + 0.085r | 0.025 | textHue |
| `textDisabled` | 0.57 | 0.55 | 0.02 | textHue |
| `accent` | 0.55 + 0.33r | 0.31 + 0.25r | 0.06 + 0.16r（或參考色） | accentHue（或參考色） |
| `accentHover` | accent L + 0.045（上限 0.96） | accent L − 0.045 | 同 accent | 同 accent |
| `accentActive` | max(0.55, accent L − 0.045) | accent L − 0.085 | 同 accent | 同 accent |
| `accentSecondary` | 0.64 + 0.24r | 0.35 + 0.34r | 0.08 + 0.14r | accent H + 位移 |
| `link` | 0.81 | 0.43 | 同 accent | mainHue |
| `focusRing` | 0.87 | 0.49 | 0.15 | mainHue + 45° |
| `success` | 0.77 | 0.50 | 0.155 | 146° |
| `warning` | 0.83 | 0.65 | 0.155 | 77° |
| `danger` | 0.72 | 0.49 | 0.18 | 24° |
| `info` | 0.76 | 0.51 | 0.135 | 245° |
| `chart1`–`chart4` | 0.76／0.78／0.74／0.81 | 0.51／0.55／0.48／0.57 | 0.16 | mainHue + 0／90／180／270° |

- `baseChroma`：候選序號為 7 的倍數時固定為 0（保證有純中性底色的候選）；否則深色 `0.015 + 0.055r`、淺色 `0.012 + 0.033r`。
- `step`（surface 相對 background 的明度差）：深色 `+(0.035 + 0.045r)`、淺色 `−(0.02 + 0.035r)`。
- `textHue`：`random() < 0.5` 時 72°（偏暖），否則 255°（偏冷）。
- `mainHue`：有參考色時為參考色色相，否則為 `accentHue`。
- `accentHover`、`accentActive`、`link` 等以 `accent` **量化後**的 OKLCH 為基準，而不是取樣值。

### 3.5 亮度修正（`fitLuminance`）

部分角色在量化後檢查 WCAG 相對亮度 `Y`：深色模式要求 `Y ≥ limit`，淺色模式要求 `Y ≤ limit`。不符合時每次把 L 移動 0.025（深色往上、淺色往下）重新映射，直到符合或 L 超出 `[0, 1]`。這只是讓候選較可能通過對比，最終仍由第 4 節的驗證判定。

| 角色 | 深色 `Y ≥` | 淺色 `Y ≤` |
| --- | --- | --- |
| `accent`、`accentHover`、`accentActive` | 0.22 | 0.115 |
| `accentSecondary`、`success`、`warning`、`danger`、`info` | 0.22 | 不修正 |
| `borderInteractive` | 0.19 | 0.12 |
| `focusRing` | 0.28 | 0.11 |
| `link` | 0.32 | 0.065 |
| `chart1`–`chart4` | 0.2 | 0.16 |

### 3.6 填色上的文字（`on*`）

`onAccent`、`onAccentSecondary`、`onSuccess`、`onWarning`、`onDanger`、`onInfo` 只會是黑（`#000000`）或白（`#ffffff`）：

1. 分別計算黑字與白字在該填色**所有狀態**上的最低對比（`onAccent` 同時看 `accent`、`accentHover`、`accentActive`）。
2. 選最低對比較高者；相等時選黑。
3. 疊色底層：`onAccentSecondary` 用 background，其他用 surface → background；淺色模式再墊白色畫布。

## 4. 對比驗證

實作：`contrast.ts`。

### 4.1 公式

**相對亮度**（WCAG 2，culori `wcagLuminance`）：

```text
c_lin = c / 12.92                    若 c ≤ 0.04045
      = ((c + 0.055) / 1.055)^2.4    否則
Y     = 0.2126 R_lin + 0.7152 G_lin + 0.0722 B_lin
```

**對比值**：`(Y_亮 + 0.05) / (Y_暗 + 0.05)`。

**透明疊色**（`paint`）：在 gamma 編碼的 sRGB 上逐通道 `fg × α + bg × (1 − α)`，結果保留浮點、不量化。這對應瀏覽器預設的合成方式。

### 4.2 疊層與最不利情況

每個色對都先把背景疊到它實際相鄰的不透明底層，再把前景疊到該結果上，然後比較。底層由下往上：

```text
畫布（深色 #000000、淺色 #ffffff）→ background → surface → surfaceRaised／surfaceHover
```

| 背景角色 | 預設底層 |
| --- | --- |
| `background` | 畫布 |
| `surface` | background |
| `surfaceRaised`、`surfaceHover` | surface → background |
| 填色（`accent`、狀態色） | surface → background |
| `accentSecondary` | background |

同一色對若在預覽中出現在多種疊層（例如 `text` 在 `surface` 上，也出現在 dialog 的 `surfaceRaised → surface → background`），取所有疊層中**最低**的對比值判定。

### 4.3 必要色對與門檻

| 前景 | 背景 | 門檻 | 狀態 |
| --- | --- | --- | --- |
| `text`、`textMuted`、`link` | background、surface、surfaceRaised、surfaceHover | 4.5 | default（`text`／`surfaceHover` 另有 hover） |
| `borderInteractive` | 同上四種表面 | 3 | default |
| `focusRing` | 同上四種表面 | 3 | focus |
| `borderSubtle`、`textDisabled` | 同上四種表面 | 0（只記錄，不判定） | default |
| `onAccent` | accent／accentHover／accentActive | 4.5 | default／hover／active |
| `accent`、`accentHover`、`accentActive` | surface | 3 | default／hover／active |
| `onAccentSecondary` | accentSecondary | 4.5 | selected |
| `onSuccess`、`onWarning`、`onDanger`、`onInfo` | 對應狀態色 | 4.5 | default |
| `chart1`–`chart4` | surfaceRaised | 3 | default |

完整清單以 `previewPairs` 為準；Skill 打包時會寫成 `skills/color-exploration/assets/preview-pairs.json`。

判定：`ratio ≥ required` 即通過，任一色對未通過整個候選就淘汰。

`contrastUsage` 由門檻反推用途：0 → `decor`、4.5 → `text`、3 且前景以 `accent` 開頭 → `fill`、其餘 3 → `border`。

### 4.4 顯示值

`formatRatio` 把對比值**無條件捨去**到小數兩位：`floor(ratio × 100 + 1e-9) / 100`。用捨去是為了避免 4.4955 被四捨五入成「4.50」卻標示未通過；`1e-9` 只用來吸收浮點誤差（例如 `4.56 × 100 = 455.99999999999994`）。合格判定與 JSON 一律使用未捨去的原值。

### 4.5 專案表面

專案規則使用 `projectSurfaceColor` 算出表面的實際顏色：畫布 → background → surface（→ surfaceRaised／surfaceHover），保留浮點值。`projectContrast(color, surface)` 再把前景疊到該表面上計算對比。

## 5. 篩選、距離與多樣性選取

實作：`exploration.ts`。

### 5.1 單一候選的判定順序

```text
生成 → （有專案設定時）移開撞色圖表色 → 必要色對驗證 → 專案規則 → 重複／歷史排除 → 候選池
```

1. **圖表色調整**：見 [7.6](#76-圖表色避開調整)。調整後必要色對與專案規則須全部通過才採用，否則退回原色票，讓後續淘汰與診斷計數維持不變。
2. **必要色對**：任一未通過 → `rejectedContrast`，並統計失敗色對（診斷只列最常見的 4 組）。
3. **專案規則**：任一未通過 → `rejectedConstraint`。
4. **重複與歷史**：`id` 已出現過，或與任一歷史排除樣本（只比較同模式）的距離 `< minDistance` → `rejectedSimilarity`。

### 5.2 色票距離

以 fingerprint 的五個角色在 OKLab 中的歐氏距離加權總和：

```text
d(P, Q) = Σ wᵢ × ‖Labᵢ(P) − Labᵢ(Q)‖₂
```

| 角色 | 權重 |
| --- | --- |
| `background` | 0.30 |
| `surface` | 0.20 |
| `accent` | 0.25 |
| `accentSecondary` | 0.15 |
| `text` | 0.10 |

只有同模式能比較，跨模式呼叫會拋出 `RangeError`。`minDistance` 預設 0.06。

### 5.3 max-min 選取

1. 候選池依取樣順序排列，每個候選的「最近距離」初始為 ∞。
2. 選出最近距離最大的候選（相同時取最早者；第一輪即為池中第一個）。
3. 以新選入者更新其餘候選的最近距離；`< minDistance` 的直接移除並計入 `rejectedSimilarity`。
4. 重複直到選滿 `count` 或池空。不足時回傳已選部分，不以相似候選補足。

## 6. 雙主題配對

實作：`theme-pairing.ts`。

| 策略 | seed | anchors | 配對方式 |
| --- | --- | --- | --- |
| `paired` | 深淺共用同一 seed | 共用 | 同一取樣序號的深色與淺色**都**合格才成組 |
| `independent` | `${seed}:dark`、`${seed}:light` | 不使用 | 各自選取後依名次配成組 |

- `paired` 且 `harmony` 為 `any` 時，先用 `seededRandom(seed)` 的第一個值從 `mono, analogous, complementary, split, triadic`（不含 `free`）選出一種，深淺共用。
- 因為深淺兩邊的亂數取用順序相同，同序號的兩個候選有相同的色相分箱與和諧方式，這就是「共用品牌方向」的來源。
- `paired` 的多樣性選取以組為單位：候選的最近距離取深色與淺色兩邊距離中**較小**者，因此兩邊都要夠不同。

### 6.1 推薦另一模式

實作：`counterpart.ts`（`recommendCounterparts`）。固定使用者選定的一側，只為相反模式取樣。

- 來源依最終 HEX 以 `restorePalette` 重建（保留來源引擎版本），必要色對或適用的專案規則不合格即拋出 `VALIDATION_FAILED`，不調整。
- 新側沿用來源 seed 與 `harmony`、512 候選、6 組、距離 0.06。`brand` 以原主色為 anchors；`strict` 以 `locks.accent` 鎖原 HEX，不足不降級；`similar` 不引導主色。
- 合格候選依相似度 `100 × (1 − Σ權重×偏差 / Σ有效權重)` 由高到低排序，未評分排最後，同分保留取樣原序；每輪剔除與已選**新側**距離小於門檻者（固定側相同，不參與距離）。歷史排除只作用於新側模式。
- 特徵與權重（brand/strict｜similar）：主色色相 30｜10、背景冷暖 20｜25、表面層次 15｜20、主次關係 15｜20、文字對比 10｜15、邊框強度 10｜10。色相取最短弧 ÷180，C < 0.02 改比彩度差 ÷0.4；表面層次比明度差絕對值 ÷1；比值差 ÷20。透明色依預覽疊層合成後量測。
- 結果以 `updateThemePair` 組成 `paired` 的 ThemePair v1；分數存於獨立報告，`findCounterpartEvidence` 只在 pairId 與兩側 ID、tokenHash 都相符時引用。

### 6.2 嚴格保色診斷

實作：`strict-preflight.ts`（預檢）與 `counterpart.ts` 的 `diagnoseCounterpartRequest`。診斷取自同一輪取樣，不改變推薦、排序、`warnings` 或計數。

**預檢**（只用於 `strict`）只對取樣前就固定的顏色下結論：

- 鎖定不透明主色後，`accentHover`、`accentActive` 由主色推導，`onAccent` 取黑白中最低對比較高者（[3.6](#36-填色上的文字on)），都不受亂數影響。
- `onAccent` 在任一狀態不足 4.5，代表黑白都不行，任何文字色也不行（`luminance-bound`）。彩度上限與固定色上的文字屬 `fixed-value`；避開色相及與固定色的色相距離屬 `avoided-hue`。
- 另一端是表面時一律 `pending`，只列門檻，不引用任何候選的實測。透明主色要合成後才知道結果，相關檢查也是 `pending`。
- 有任何 `conflict` 即 `infeasible`；否則是 `unknown`，不保證有解。

例：深色 `#008cb5` 求淺色時，白字在主色上只有 3.87（門檻 4.5），判定無解；淺色 `#003560` 求深色時，hover 被提亮成 `#5a8abb`，白字只有 3.62，同樣無解。

**取樣計數**滿足兩個等式：

```text
預算 = 對比淘汰 + 規則淘汰 + 重複 + 歷史排除 + 合格
合格 = 回傳 + 與已選太近 + 未選
```

各色對（分狀態）與規則的次數是「未通過該項的候選數」，同一候選可同時列入多項，因此不可相加；每項保留取樣順序中的第一筆實例。

### 6.3 主色明度替代搜尋

實作：`accent-suggestions.ts` 的 `suggestAccents`。只在明確要求時執行，結果標為 `accent-lightness`，不併入嚴格推薦。

1. 固定原主色的 OKLCH 色相，以 0.005 為步距列出整個明度範圍；超出色域時由 gamut mapping 降低彩度，`C < 0.02` 的主色一律取 `C = 0`。
2. 量化成 HEX、去除重複與原主色後，依與原主色的 OKLab 色差由近到遠排列。
3. 逐一預檢，略過無解者；其餘鎖定為主色，沿用同一 seed 的取樣，每個主色評估前 128 個序號，並重驗必要色對、專案規則與歷史排除。
4. 合格者依色差、取樣序收下，新側彼此距離須 `≥ minDistance`，直到達到要求組數（`filled`）、試完範圍（`range`）或達到上限（`limit`）。

預檢一個主色或評估一個候選各算一次試算，總數上限 4096。結果只是此搜尋範圍內的最近值；沒有建議時，只有 `infeasible = accents`（每個主色都被預檢證明無解）才能說整個色相無解；`limit` 與有取樣的 `range` 都只代表這次沒找到。每個主色取 128 個序號，是因為邊界附近的主色可能只有零星候選合格，用滿 512 個會在八個主色後耗盡上限。

例（seed `20261205` 第 7 組）：深色 `#008cb5` → 淺色用 `#0080a8`，色差 0.0369，白字對比由 3.87 升為 4.51，共 143 次試算；淺色 `#003560` → 深色用 `#4878a8`，色差 0.2358，共 222 次試算。

`acceptAccentSuggestion` 會比對輸入識別（來源、harmony、策略、seed、預算、距離、專案設定、適用的排除資料與引擎版本），任一不同就拒絕舊建議。

## 7. 專案規則

實作：`project-integration.ts`。所有規則都以候選的最終 HEX 判定，不會為了通過規則去改色（第 7.6 節的圖表色調整是唯一例外，且只在生成階段）。

**中性色門檻**：OKLCH `C < 0.02` 視為無彩色，色相規則一律不認定它落在某個色相範圍。

### 7.1 `textUsage`

把填色角色當文字檢查：`projectContrast(角色, 表面) ≥ 4.5`。

### 7.2 `avoidHues`

- 範圍含兩端點；`from < to` 時為 `from ≤ h ≤ to`，否則視為跨越 0°：`h ≥ from 或 h ≤ to`。
- 通過條件：`C < 0.02` 或色相不在範圍內。
- 透明角色需要 `over` 指定疊色表面，否則判為失敗（原因：`Specify a compositing surface.`）；有 `over` 時以疊色後的顏色判定。

### 7.3 `maxChroma`

疊色後（或不透明角色本身）的 OKLCH `C ≤ limit`。透明角色同樣需要 `over`。

### 7.4 `fixedColors`

- **對比**：固定色疊在每個 `on` 表面上，`ratio ≥ minContrast`（3 或 4.5）。
- **`awayFrom` 色相距離**：環狀差 `min(|h₁ − h₂|, 360 − |h₁ − h₂|) ≥ minHueDistance`，且固定色與角色兩者的 `C` 都須 `≥ 0.02`（任一方為中性色即判失敗）。
- **`textOn`**：文字色（角色或 HEX）直接印在固定色上，`ratio ≥ minContrast`。與表面無關，每個候選只檢查一次。

### 7.5 `accentUsage: "split"`

1. 先看主色在所有宣告的 `textUsage.accent` 表面上是否都 `≥ 4.5`。
2. 全部達標：`accentText` 直接沿用主色 HEX，主色的檢查列視為一般文字檢查。
3. 任一未達標：主色只作填色（記錄比值、標為 `fill`，不因此淘汰），`accentText` 以 `fitHue`（見 [8.1](#81-fithue-搜尋)）從主色推導，要求在所有宣告表面都 `≥ 4.5`。

### 7.6 圖表色避開調整

只在生成階段、且有專案設定時進行：

1. 依規則順序檢查列在 `avoidHues.roles` 中、未被鎖定的 `chart1`–`chart4`。
2. 彩色且落在範圍內的圖表色，保留 L、C，把色相移到較近邊界外 5°（較靠近 `from` 時移到 `from − 5°`，否則移到 `to + 5°`），再重新映射色域。
3. 有任何調整時，所有彩色圖表色（`C ≥ 0.02`）須兩兩環狀相差 `≥ 30°`，否則放棄調整、以原色票走淘汰流程。
4. 調整紀錄寫進專案報告的 `avoidHues.<id>.adjusted`。

## 8. 推導角色

推導角色只出現在專案報告與映射後的 CSS，不寫進 palette JSON，也不影響 `tokenHash` 與 fingerprint。

### 8.1 `fitHue` 搜尋

保留色相，依序在彩度倍率 `1 → 0.5 → 0` 下搜尋明度：先試原 L，再以 0.02 為步距向兩側擴展（先減後加），最多 ±50 步（±1.0），超出 `[0, 1]` 的略過。第一個通過條件的色值即為結果；全部失敗時回傳原 L、原 C 的色值，由呼叫端的檢查回報失敗。

### 8.2 `onText`（`inkOn*`）

- `tinted`：取實際 background 的色相，`L = 0.18`、`C = min(background C, 0.03)`。
- 也可指定不透明 HEX。
- 把對應的 `on*` 暫時換成該色，沿用第 4 節的必要色對檢查；同一角色任一狀態未通過，就整組退回原本的 `on*` 色。

### 8.3 管理後台角色（`roleSet: "admin"`）

所有檢查都用實際疊色後的底色。`dir` 在深色為 −1、淺色為 +1。

| 角色 | 起點 | 條件 |
| --- | --- | --- |
| `navBackground` | background，L + 0.05 × dir | 深色時 Y 低於 background、淺色時高於（層級可辨） |
| `navHover`、`navActive` | navBackground，L − 0.045／0.09 × dir | `text` 在其上 ≥ 4.5 |
| `navText`、`navTextMuted` | `text`／`textMuted` | 在 nav 三種狀態上都 ≥ 4.5 |
| `surfaceSunken` | background 與 surface 的 L 平均 | Y 介於兩者之間，且 `text`、`textMuted` 在其上 ≥ 4.5 |
| `accentSubtle` | 主色，L = surface L、C ≤ 0.045 | `text`、`link` 在其上 ≥ 4.5 |
| `<status>Subtle` | 狀態色，L = surface L、C ≤ 0.045 | `text` 在其上 ≥ 4.5 |
| `<status>Text` | 狀態色 | 在 `<status>Subtle` 上 ≥ 4.5 |
| `<status>Border` | 狀態色 | 在 `<status>Subtle` 與 surface 上都 ≥ 3 |

每個色對都寫進報告（`admin.<前景>.<背景>`）。background 與 surface 亮度相同時沒有中間層，`surfaceSunken` 判為不適用。

## 9. 色覺模擬與加強檢視

實作：`color-vision.ts`。

- 採 Machado、Oliveira 與 Fernandes（2009）嚴重度 1.0 的 protan、deutan、tritan 矩陣，在**線性 sRGB** 上相乘，結果夾在 `[0, 1]` 後轉回 HEX；alpha 保留。
- **灰階**：在線性 sRGB 上取相對亮度 `Y = 0.2126 R + 0.7152 G + 0.0722 B` 作為三個通道，再轉回 HEX。灰階只供檢視，[候選差異比較](#13-候選差異比較)仍只看三種色覺。
- 模擬只供顯示，不替換來源 token，也不改變對比報告。
- **圖表相近提示**：把模擬後的 `chart1`–`chart4` 依預覽疊層（畫布 → background → surface → surfaceRaised → 圖表色）合成，轉成 OKLab，兩兩距離 `< 0.08` 即標示為難以分辨。
- **狀態色相近提示**：`success`、`warning`、`danger`、`info` 另成一組，在畫布 → background → surface 上以相同門檻比較，列出名稱與距離。後台版型的狀態以 `successText` 等衍生文字色呈現，因此改比較這些顏色。兩組不互相比較。
- **加強文字檢視**：`enhancedText` 以未模擬的對比值另列一般文字 `7:1` 與大字 `4.5:1`（24px 以上，或 18.66px 以上粗體），不影響必檢結果、生成或排序。

## 10. 圖片取色與參考色距離

實作：`image.ts`、`anchors.ts`。

**輸入限制**：檔案 ≤ 10 MB、像素 ≤ 20 MP、取色數 1–32；只讀取 PNG、JPEG、WebP 的標頭判斷格式與尺寸（不信任副檔名或 MIME），動態 WebP 只取第一格。

**縮圖取樣**：

1. 長邊縮到最多 128 px，每格對原圖區塊取平均；alpha 為 0 的像素不計入，其餘像素不論 alpha 等權。
2. 平均值四捨五入成 8 位元 RGB，相同顏色合併為直方圖，權重為可見像素數。
3. 依 RGB 整數值排序，使結果與掃描順序無關。

**加權 k-means++（OKLab）**：

1. 用 seed 的亂數挑第一個中心；之後依「到最近中心的平方距離 × 權重」的機率挑下一個中心。
2. 指派與更新使用平方歐氏距離與加權平均，最多 24 輪，指派不再改變即停止。
3. 中心映射回 sRGB 並量化成 HEX，相同 HEX 合併；依占比遞減排序，占比相同時依 HEX 字串排序。

**參考色距離**（`anchor-report.json`）：最終主色與每個參考色的 OKLab 歐氏距離，取最近者。

## 11. 候選摘要標籤

實作：`candidate-summary.ts`。摘要在選取完成後才計算，不影響篩選或身分。

- **色相名稱**：`floor(H / 30)` 對應 12 個名稱（紅、橙、黃、黃綠、綠、翠綠、青、天藍、藍、靛、紫、玫紅）；`C < 0.02` 為「中性」。
- **背景彩度**：`C < 0.02` 為 `neutral`、`< 0.05` 為 `low`，其餘 `high`。
- **重名處理**：同模式內標籤相同時，先依背景 L 加詞（`< 0.2` 深、`< 0.3` 暗、其餘 灰），仍相同再依順序加編號。
- **最近鄰**：同模式內第 5.2 節距離最小的另一組候選。
- **主色作文字**：有相符的專案檢查（`id`、`mode`、`tokenHash` 皆相同）時採用專案結果，否則以主色在 background、surface、surfaceRaised 上的對比作參考值（門檻 4.5）。

## 12. 局部精修

實作：`refinement.ts` 的 `refinePalette`；請求契約為 `palette-schema/refinement` v1。一般生成、推薦與 CLI 都不使用這條路徑。

**範圍**：只有「選取且未鎖定」的角色會改變，其餘角色與配對另一側的 HEX 完全不變。角色依固定順序正規化，點選順序不影響結果；全部鎖定時直接拒絕。來源先依最終 HEX 重建，不採信檔案中的識別與通過旗標。

**動作**

- **重生**：把範圍外的角色鎖在來源 HEX 後，沿用[候選生成](#3-候選生成)的取樣。有三處改用局部規則：主色不在範圍內時，連結與焦點色跟著來源主色，圖表色照常換色相；狀態色在原色附近變化（L ±0.06、C 0.75–1.25 倍、H ±14°）；細邊框依實際懸停表面推導（L 相差 0.02–0.06）。
- **微調**：只有一組結果。L、C 直接加減後做色域映射，保留透明度。冷暖沿較短方向移往 60°（暖）或 240°（冷），不越過極點。`C < 0.02` 的角色不移動色相也不增加彩度，列在 `neutral`。`on*` 文字維持原色，只有填色改變後不足時才改用黑白中較佳者。
- **修正文字**：只接受以 4.5 驗證的文字角色。色相與彩度不變，以 0.005 為步距由近到遠找明度最接近的合格值，最後才試黑與白。每試一色算一次，總數上限為候選預算。任一角色無法通過就不交付草稿。

**合格條件**：結果取決於可動角色的必要色對（含各狀態）與適用專案規則都必須通過。取決關係包含衍生角色的推導來源（例如 `surfaceSunken` 取決於 `background` 與 `surface`）及半透明底色下的圖層。與可動角色無關的既有失敗不阻擋精修，但一律列在 `unresolved`，不能視為全部通過。

**重生的挑選**：依取樣順序收下，與來源及已收草稿相比，至少一個可動角色的 OKLab 距離須達 `minDistance`（預設 0.04）。這不是整組色票距離（[5.2](#52-色票距離)），因為圖表與狀態色不在那五個角色內。

| `outcome` | 意義 |
| --- | --- |
| `ready` | 有草稿 |
| `unchanged` | 檢查合格，但與來源相同或差異太小 |
| `blocked` | 沒有合格結果；`blocked` 列出受阻色對與規則，次數為候選數，不可相加 |
| `limit` | 文字修正用完預算，仍可能有解 |

**限制**：重生與修正只搜尋上述範圍，`blocked` 不代表整個色彩空間無解。要解除牽制，須由使用者明確擴大選取範圍，引擎不會自行改動底色。

`acceptRefinement` 會比對輸入識別（來源兩側色值、harmony、範圍、鎖定、動作、seed、預算、專案設定與引擎版本），任一不同就拒絕舊草稿。

## 13. 候選差異比較

實作：`role-comparison.ts` 的 `compareThemes`。只比較同一模式；雙主題分側處理，缺少的一側標為 `missing`。

- **角色差異**：OKLab 歐氏距離、OKLCH 明度差與彩度差，方向為「比較對象 − 基準」。任一側透明時先依固定預覽的疊層合成，並註明底色（`over`）與實際顏色（`shown`）。
- **對比變化**：逐一比較門檻大於 0 的必要色對。`worst` 依前景與狀態取最低比值，兩側的最差底色可以不同。
- **缺值**：缺角色為 `missing-role`，透明色缺底色為 `missing-base`；對應的差異、對比、最差值與摘要都是空值，不以 0 代替。必要對比的每條疊層路徑只需要資料到第一個不透明色（含尾碼 `ff`），被它遮住的圖層缺值不影響結果；任一路徑在那之前缺層，該側比值才是空值。
- **摘要**：變更角色、最低文字對比（門檻 4.5 的色對）與各色覺模擬下新增或消失的難辨圖表色對（[第 9 節](#9-色覺模擬與加強檢視)）。數值都取自明細，不合併成單一好壞分數。

## 14. 既有專案配色健檢

實作：`project-audit.ts` 的 `inventoryProjectCss`、`auditProjectCss`，語法切分在 `palette-schema/src/project-css.ts`。CLI 與 Explorer 都從原始位元組走同一入口。

**讀取範圍**：UTF-8、256 KiB 以內的 CSS。只讀頂層 `:root`、`.dark`、`:root.dark`、`[data-theme="dark|light"]` 與 `:root[data-theme="dark|light"]` 裡的自訂變數，值須為 6／8 位 HEX 或同作用域的單純 `var(--name)`。`:root` 的模式一律待確認。不推論層疊，也不載入 `@import` 或 `url()`。頂層多出的 `;` 或 `}` 會讓瀏覽器丟棄下一條規則，因此該規則內的變數也列為略過。

**選擇器清單**：瀏覽器遇到清單中任一無效選擇器就捨棄整條規則，因此先判定整條清單，再挑出支援的作用域。

- 有空成員（多餘的逗號）或未知偽類、偽元素：整條規則標為 `syntax`，其變數不列入，也不供引用。
- 合法但不支援的成員（如 `.card`、`section > a`）：只略過該成員，保留 `:root` 等支援的作用域。
- 無法可靠判定（含括號函式、中間夾註解、各瀏覽器支援不一的偽類或前綴等）：保守略過整條規則，標為 `selector`。

| 略過原因 | 意義 |
| --- | --- |
| `selector`、`at-rule` | 不在支援的選擇器內（含巢狀規則），或位於 `@media`、`@layer` 等規則中 |
| `property` | 一般屬性直接寫入 HEX |
| `format`、`function`、`value`、`external` | HEX 位數不符或混有其他內容；函數或帶預設值的 `var()`；其他值；外部資源 |
| `undefined`、`cross-scope`、`ambiguous`、`cycle`、`unresolved` | 引用未定義、只在其他作用域定義、同名異值、循環，或引用對象不是支援的色值 |
| `syntax` | 未關閉的註解、字串或區塊、無法辨識的語法，以及選擇器清單無效的規則 |

**審閱清單 v1**：以 sha256 綁定來源，逐項記錄行、欄、作用域、名稱、模式（`dark`、`light`、`both`、`ignore`）、角色與底層（`over`）。來源位元組改變、項目對不上，或同模式同角色有不同色值時都拒絕執行。

**報告 v1**：順序依模式、來源位置與固定色對表，與審閱清單的排列無關。

- **重複**：正規化後 HEX 完全相同（`#rrggbbff` 等同 `#rrggbb`）。各成員沿 `var()` 都指向同一筆宣告時標為 `shared`。選擇器清單裡的同一筆宣告只算一次，未映射與缺少對側的計數相同。
- **近似**：同模式、同底色合成後 OKLab 距離 `< 0.02`。不透明色可與任何一色比較，半透明色須有相同底色；相同 HEX 只比較第一次出現的位置。每個模式最多列出最接近的 200 對，其餘計入 `similarOmitted`。門檻以原值判定，排序與輸出取到小數六位，避免不同執行環境的浮點末位影響順序。只列出，不合併。
- **對比**：沿用[第 4.3 節](#43-必要色對與門檻)的色對與門檻，涵蓋 default、hover、active、selected、focus。底層由上到下疊到第一個不透明色，預設同[第 4.2 節](#42-疊層與最不利情況)的主要疊層，可用 `over` 改寫。半透明的 `accent`、`accentHover`、`accentActive` 指定 `over` 後，填色本身的 `3:1` 改和該表面比較，其上文字使用同一合成結果；各狀態分開設定，未指定或不透明時仍和 `surface` 比較。`background` 半透明時須提供畫布色，不假設為黑或白。
- **未驗證**：色對只有一端已映射，或底層、畫布不明時列入 `unverified` 並指出缺項，不計為通過或失敗。
- **加強文字**：文字色對另列一般文字 `7:1` 與大字 `4.5:1`，不影響必檢結果。
- **缺少對側**：有角色的依角色、其餘依變數名稱，找出只在一種模式出現的項目。
- **結論**：`failed`、`no-known-failures` 或 `nothing-checked`。`complete` 為真時，代表沒有未驗證、未映射、未審閱、缺少對側、無法比較或略過的項目（只有 `value` 類略過不影響）。兩者都不代表整站合格。
