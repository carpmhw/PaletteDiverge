# 新增樣本來源與授權

新增的 20 組風格取自 [VoltAgent/awesome-design-md](https://github.com/VoltAgent/awesome-design-md)，固定在 commit [`f263c87`](https://github.com/VoltAgent/awesome-design-md/tree/f263c872e7ca1d41581cfee762df0017ce9018cc)。授權為 MIT，全文與上游聲明保存在 [`licenses/awesome-design-md.txt`](licenses/awesome-design-md.txt)。

## 使用範圍

- **只取色值事實**：從各 DESIGN.md 的色彩表擷取背景、卡片、邊框、文字與強調色，改寫成鎖色、參考色與中文說明；每個 HEX 都在固定版本的原文件中逐筆核對過。
- **不收錄**：標誌、原站圖片、字型檔或整份 DESIGN.md。
- **衍生標示**：風格名稱只描述風格（例如「翡翠平台」），不代表任何品牌的官方配色，也不表示與相關品牌有關聯。`anchors.json` 的 `source` 欄位標明「衍生，非官方配色」，在 Explorer 匯入時會顯示。上游聲明其文件來自公開網站可見的 CSS 值，且不主張任何網站的視覺識別；原站商標與視覺識別權利屬於各自的權利人。
- **可散布範圍**：上游 MIT 授權允許重製與散布，需保留著作權與授權通知（即 `licenses/awesome-design-md.txt`）。此來源在 `catalog.json` 標為 `"distribution": "bundle"`，Explorer 建置時會把這 20 組的鎖色、參考色與授權全文收進同源的 `style-library.json`，並在風格對話框顯示授權通知。
- **舊資料**：原十組來自未標示授權的社群圖鑑，在 `catalog.json` 標為 `未標示`，不改掛 MIT；未標 `distribution` 即只留在本機範例，不進入 Explorer 建置。

## 清單

| 目錄 | 名稱 | 原文件（固定版本） | 擷取的原色 | 強調色用法 |
| --- | --- | --- | --- | --- |
| [`emerald-platform`](emerald-platform/) | 翡翠平台 | [`design-md/supabase`](https://github.com/VoltAgent/awesome-design-md/blob/f263c872e7ca1d41581cfee762df0017ce9018cc/design-md/supabase/DESIGN.md) | canvas `#ffffff`、canvas-soft `#fafafa`、hairline `#dfdfdf`、ink `#171717`、primary `#3ecf8e` | 參考色（引擎調整亮度） |
| [`deep-teal-data`](deep-teal-data/) | 深青資料庫 | [`design-md/mongodb`](https://github.com/VoltAgent/awesome-design-md/blob/f263c872e7ca1d41581cfee762df0017ce9018cc/design-md/mongodb/DESIGN.md) | canvas-dark `#001e2b`、charcoal `#1c2d38`、brand-green `#00ed64`、on-primary `#001e2b` | 鎖定原色 |
| [`immersive-audio`](immersive-audio/) | 沉浸音訊 | [`design-md/spotify`](https://github.com/VoltAgent/awesome-design-md/blob/f263c872e7ca1d41581cfee762df0017ce9018cc/design-md/spotify/DESIGN.md) | Near Black `#121212`、Dark Surface `#181818`、White `#ffffff`、Spotify Green `#1ed760`、Silver `#b3b3b3` | 參考色（引擎調整亮度） |
| [`acid-newsroom`](acid-newsroom/) | 酸性新聞 | [`design-md/theverge`](https://github.com/VoltAgent/awesome-design-md/blob/f263c872e7ca1d41581cfee762df0017ce9018cc/design-md/theverge/DESIGN.md) | Canvas Black `#131313`、Surface Slate `#2d2d2d`、Jelly Mint `#3cffd0`、Verge Ultraviolet `#5200ff` | 參考色（引擎調整亮度） |
| [`cream-editorial`](cream-editorial/) | 奶油編輯 | [`design-md/claude`](https://github.com/VoltAgent/awesome-design-md/blob/f263c872e7ca1d41581cfee762df0017ce9018cc/design-md/claude/DESIGN.md) | canvas `#faf9f5`、surface-card `#efe9de`、hairline `#e6dfd8`、ink `#141413`、primary `#cc785c`、muted `#6c6a64` | 參考色（引擎調整亮度） |
| [`magazine-mono`](magazine-mono/) | 雜誌黑白 | [`design-md/wired`](https://github.com/VoltAgent/awesome-design-md/blob/f263c872e7ca1d41581cfee762df0017ce9018cc/design-md/wired/DESIGN.md) | canvas `#ffffff`、canvas-soft `#f5f5f5`、hairline `#e0e0e0`、ink `#000000`、primary `#000000`、link `#057dbc` | 鎖定原色 |
| [`olive-devtool`](olive-devtool/) | 橄欖開發工具 | [`design-md/posthog`](https://github.com/VoltAgent/awesome-design-md/blob/f263c872e7ca1d41581cfee762df0017ce9018cc/design-md/posthog/DESIGN.md) | canvas `#eeefe9`、surface-card `#ffffff`、hairline `#bfc1b7`、ink `#23251d`、primary `#f7a501` | 參考色（引擎調整亮度） |
| [`cafe-green`](cafe-green/) | 咖啡館綠 | [`design-md/starbucks`](https://github.com/VoltAgent/awesome-design-md/blob/f263c872e7ca1d41581cfee762df0017ce9018cc/design-md/starbucks/DESIGN.md) | Warm-neutral canvas `#f2f0eb`、White content sections `#ffffff`、Green Accent `#00754a`、House Green `#1e3932` | 鎖定原色 |
| [`creator-gallery`](creator-gallery/) | 創作者畫廊 | [`design-md/dribbble`](https://github.com/VoltAgent/awesome-design-md/blob/f263c872e7ca1d41581cfee762df0017ce9018cc/design-md/dribbble/DESIGN.md) | canvas `#ffffff`、surface-soft `#f3f3f6`、hairline `#e7e7e9`、ink `#0d0c22`、primary `#0d0c22`、accent `#ea4c89`、ink-muted `#6e6d7a` | 鎖定原色 |
| [`luxury-gold`](luxury-gold/) | 奢華金 | [`design-md/lamborghini`](https://github.com/VoltAgent/awesome-design-md/blob/f263c872e7ca1d41581cfee762df0017ce9018cc/design-md/lamborghini/DESIGN.md) | Absolute Black `#000000`、Charcoal `#202020`、Pure White `#ffffff`、Lamborghini Gold `#ffc000` | 參考色（引擎調整亮度） |
| [`console-blue`](console-blue/) | 主機藍 | [`design-md/playstation`](https://github.com/VoltAgent/awesome-design-md/blob/f263c872e7ca1d41581cfee762df0017ce9018cc/design-md/playstation/DESIGN.md) | canvas-dark `#000000`、surface-dark-elevated `#121314`、surface-dark-card `#181818`、primary `#0070d1`、on-primary `#ffffff` | 參考色（引擎調整亮度） |
| [`marketplace-coral`](marketplace-coral/) | 市集珊瑚 | [`design-md/airbnb`](https://github.com/VoltAgent/awesome-design-md/blob/f263c872e7ca1d41581cfee762df0017ce9018cc/design-md/airbnb/DESIGN.md) | canvas `#ffffff`、surface-soft `#f7f7f7`、hairline `#dddddd`、ink `#222222`、primary `#ff385c` | 參考色（引擎調整亮度） |
| [`enterprise-carbon`](enterprise-carbon/) | 企業碳灰 | [`design-md/ibm`](https://github.com/VoltAgent/awesome-design-md/blob/f263c872e7ca1d41581cfee762df0017ce9018cc/design-md/ibm/DESIGN.md) | canvas `#ffffff`、surface-1 `#f4f4f4`、hairline `#e0e0e0`、ink `#161616`、primary `#0f62fe` | 參考色（引擎調整亮度） |
| [`money-lime`](money-lime/) | 匯款萊姆 | [`design-md/wise`](https://github.com/VoltAgent/awesome-design-md/blob/f263c872e7ca1d41581cfee762df0017ce9018cc/design-md/wise/DESIGN.md) | canvas `#ffffff`、canvas-soft `#e8ebe6`、ink `#0e0f0c`、primary `#9fe870` | 參考色（引擎調整亮度） |
| [`aubergine-workplace`](aubergine-workplace/) | 茄紫協作 | [`design-md/slack`](https://github.com/VoltAgent/awesome-design-md/blob/f263c872e7ca1d41581cfee762df0017ce9018cc/design-md/slack/DESIGN.md) | canvas `#ffffff`、canvas-cream `#f4ede4`、hairline `#e6e6e6`、ink `#1d1d1d`、primary `#4a154b`、link-blue `#1264a3` | 參考色（引擎調整亮度） |
| [`sunset-cream`](sunset-cream/) | 夕陽奶油 | [`design-md/mistral.ai`](https://github.com/VoltAgent/awesome-design-md/blob/f263c872e7ca1d41581cfee762df0017ce9018cc/design-md/mistral.ai/DESIGN.md) | canvas `#ffffff`、surface-cream `#fff8e0`、hairline `#e5e5e5`、ink `#1f1f1f`、primary `#fa520f` | 參考色（引擎調整亮度） |
| [`wellness-earth`](wellness-earth/) | 健康大地 | [`design-md/oura`](https://github.com/VoltAgent/awesome-design-md/blob/f263c872e7ca1d41581cfee762df0017ce9018cc/design-md/oura/DESIGN.md) | canvas `#f7f1e8`、surface `#ffffff`、hairline `#e1dcd3`、ink `#1c1b1a`、primary `#2a72de` | 參考色（引擎調整亮度） |
| [`midnight-violet`](midnight-violet/) | 午夜紫羅蘭 | [`design-md/sentry`](https://github.com/VoltAgent/awesome-design-md/blob/f263c872e7ca1d41581cfee762df0017ce9018cc/design-md/sentry/DESIGN.md) | surface-night `#150f23`、surface-canvas-dark `#1f1633`、hairline-violet `#362d59`、accent-lime `#c2ef4e` | 參考色（引擎調整亮度） |
| [`retro-chrome`](retro-chrome/) | 復古鉻灰 | [`design-md/nintendo-2001`](https://github.com/VoltAgent/awesome-design-md/blob/f263c872e7ca1d41581cfee762df0017ce9018cc/design-md/nintendo-2001/DESIGN.md) | ice `#c0d5e6`、surface `#ffffff`、periwinkle `#8ba1d4`、chrome-indigo `#3d4f97` | 鎖定原色 |
| [`warm-tasks`](warm-tasks/) | 暖色待辦 | [`design-md/todoist`](https://github.com/VoltAgent/awesome-design-md/blob/f263c872e7ca1d41581cfee762df0017ce9018cc/design-md/todoist/DESIGN.md) | canvas `#fefdfc`、surface `#ffffff`、hairline `#d8d7d6`、ink `#25221e`、primary `#e34432`、ink-muted `#6f6c69` | 參考色（引擎調整亮度） |

各組的建議 seed、組數、調整理由與來源原色的角色對應記在 [`catalog.json`](catalog.json)。
