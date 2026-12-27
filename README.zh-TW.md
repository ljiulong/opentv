<p align="center"><img src="docs/assets/readme/opentv-wordmark.svg" width="270" alt="OpenTV"></p>

<p align="center"><strong>🎬 Higgsfield 與 LibTV 的開源替代方案　💸 製作成本降至十分之一，🚀 打造百萬觀看、創下十萬美元收益的短劇</strong></p>

<p align="center">
  <img src="docs/assets/readme/opentv-hero.webp" width="100%" alt="OpenTV 是 Higgsfield 與 LibTV 的開源替代方案。搭配 22 個本機 AI 代理和成本僅十分之一的多模態模型，在無限畫布上執導 9:16 短劇、動態漫畫和 AI 電影。">
</p>

<p align="center">
  <a href="package.json"><img src="docs/assets/readme/badges/node.svg" alt="Node.js 22.19+"></a>
  <a href="LICENSE"><img src="docs/assets/readme/badges/license.svg" alt="Apache 2.0 授權條款"></a>
  <a href="https://github.com/nexu-io/open-design"><img src="docs/assets/readme/badges/built-by-opendesign.svg" alt="由 OpenDesign 開發"></a>
</p>

<p align="center">
  <a href="https://go.open-design.ai/?utm_source=github&amp;utm_medium=referral&amp;utm_campaign=opentv&amp;utm_content=readme_zh_tw"><img src="docs/assets/readme/badges/opendesign-go.svg" alt="OpenDesign Go 模型訂閱方案" /></a>
  <a href="https://discord.com/invite/M7NnHS9gNa"><img src="docs/assets/readme/badges/discord.svg" alt="加入 OpenTV 的 Discord 社群" /></a>
  <a href="https://x.com/OpenDesignHQ"><img src="docs/assets/readme/badges/x-opendesignhq.svg" alt="OpenDesign 的 X 帳號（@OpenDesignHQ）" /></a>
  <a href="https://x.com/OpenDesignDevs"><img src="docs/assets/readme/badges/x-opendesigndevs.svg" alt="OpenDesign 開發團隊的 X 帳號（@OpenDesignDevs）" /></a>
  <a href="https://www.youtube.com/channel/UChtshixMhvtgBWzoD9R_Qfg"><img src="docs/assets/readme/badges/youtube.svg" alt="OpenDesign 的 YouTube 頻道" /></a>
</p>

<p align="center"><a href="#workspace">工作區</a> · <a href="#quick-start">快速上手</a> · <a href="#agent-wall">代理工具</a> · <a href="#showcase">作品展示</a> · <a href="#features">為什麼選 OpenTV</a> · <a href="#publish-monetize">發行平台與開發計畫</a> · <a href="#technical-guide">設定與 MCP</a> · <a href="#community">社群</a></p>

<div align="center">

[English](README.md) · [简体中文](README.zh-CN.md) · **繁體中文** · [日本語](README.ja.md) · [한국어](README.ko.md) · [Bahasa Indonesia](README.id.md) · [ภาษาไทย](README.th.md) · [Türkçe](README.tr.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Português (Brasil)](README.pt-BR.md)

</div>

# 📺 認識 OpenTV

✨ OpenTV 是 **Higgsfield 與 LibTV 的開源替代方案，優先在本機運作**。想在 **ReelShort、DramaBox、PineDrama 和紅果短劇**上推出熱門短劇與動態漫畫？用 OpenTV 就能**製作並觀賞作品**，**💸 製作成本只要原本的十分之一**。

- 🤖 **帶上慣用的程式設計代理（BYOA），執導整部短劇。** 透過 **50 個無介面 MCP 工具**，就能在 **GPT-6.3 Astra**（支援逐格讀圖、3D 與字幕）、**Codex**、**Claude Code**、**DeepSeek（DSH）**、**Antigravity** 或 **WorkBuddy** 裡拆解劇本、在無限畫布上編排有向無環圖（DAG）、製作關鍵影格與影片、同步嘴形，再用 FFmpeg 輸出母帶。
- 🎬 **超過 210 種短劇製作流程，一鍵套用再改編。** 從內建的短劇、動態漫畫、對嘴廣告和 A/B 測試範本開始，幾分鐘就能換演員、畫風、配音和語言。
- 🌍 **一部短劇，全球發行。** 🎨 創作 → 🗣️ 在地化 → 💰 發行獲利。搭配 **MiniMax H3**、**HappyWan**、**MAGI-2** 和 **Nano Banana 3**，把製作成本降至十分之一。用同一份分鏡製作英、日、韓、西班牙語配音，同步嘴形並匯出 SRT 字幕，就能在 **ReelShort、DramaBox、PineDrama、BUMP、Vigloo、紅果短劇、TikTok 和 Instagram Reels** 同步發行。
- 💻 **優先在本機執行，不限制同時執行的工作數。** 用一般資料夾保存專案，搭配原生 Electron 桌面應用程式。**自備金鑰（BYOK）就能免登入**使用 `631+` 個模型，也可以登入 **[OpenDesign Go](https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=readme_zh_tw)**，統一存取新一代大型語言模型和多模態模型。
- 🎥 **[OpenTV 已支援 Seedance 2.6，桌面版最高可省 85.7%](https://open-design.ai/pricing/?utm_source=github&utm_medium=referral&utm_campaign=seedance_26_launch&utm_content=readme_opentv_multimodal_zh_tw)**。Pro、Max 和 Ultra 月繳及年繳方案都享有 7 天 Seedance 2.6 半價優惠。以 OpenTV Ultra 年繳方案（首年每月 200 美元）為例，若在優惠期間用完所有多模態點數，製作 720p 影片的成本比官方定價最高可省 85.7%。[網頁版優惠 · 年繳方案最低四折 · Go 搭配 DeepSeek 首月 8 美元](https://open-design.ai/pricing/?utm_source=github&utm_medium=referral&utm_campaign=seedance_26_launch&utm_content=readme_opentv_multimodal_plans_zh_tw)

<a id="workspace"></a>

## 🎛️ 一覽 OpenTV 工作環境

<details open>
<summary><strong>功能畫面（7 張）</strong></summary>

<table width="100%">
<tr>
<td colspan="2">
<a href="docs/assets/readme/workspace.webp"><img src="docs/assets/readme/workspace.webp" width="100%" alt="OpenTV 畫布左側是角色與服裝參考圖，中間是場景設計，右側兩個影片鏡頭緊鄰 AI 導演面板"></a><br>
<strong>畫布</strong>（取自 Zeno 的〈<a href="https://r.open-design.ai/files/c6ab9fc7c809b45498e7f72e23019728a1b30a0a5c95ca02a6be87ecad701044">UnTouchable</a>〉音樂錄影帶範本）
</td>
</tr>
<tr>
<td colspan="2">
<a href="docs/assets/readme/studio/director-3d.webp"><img src="docs/assets/readme/studio/director-3d.webp" width="100%" alt="三位演員站在軌道太空站的布景中，已選取低角度攝影機，可調整畫面比例與焦距"></a><br>
<strong>3D 導演台</strong>
</td>
</tr>
<tr>
<td colspan="2">
<a href="docs/assets/readme/studio/editor.webp"><img src="docs/assets/readme/studio/editor.webp" width="100%" alt="在時間軸排列、修剪鏡頭並預覽剪輯成果"></a><br>
<strong>影片剪輯器</strong>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="docs/assets/readme/studio/home.webp"><img src="docs/assets/readme/studio/home.webp" width="100%" alt="從空白畫布、本機檔案或精選範本開始創作"></a><br>
<strong>首頁</strong>
</td>
<td width="50%" valign="top">
<a href="docs/assets/readme/studio/adapt.webp"><img src="docs/assets/readme/studio/adapt.webp" width="100%" alt="將影片連結、故事、範例或本機影片改編成短劇"></a><br>
<strong>短劇改編</strong>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="docs/assets/readme/studio/media.webp"><img src="docs/assets/readme/studio/media.webp" width="100%" alt="《UnTouchable》的八張參考圖與兩段影片"></a><br>
<strong>專案媒體</strong>
</td>
<td width="50%" valign="top">
<a href="docs/assets/readme/studio/export.webp"><img src="docs/assets/readme/studio/export.webp" width="100%" alt="預覽影片並選擇輸出格式、解析度和影格率"></a><br>
<strong>匯出與分享</strong>
</td>
</tr>
</table>

</details>

<a id="quick-start"></a>

## ⚡ 快速上手

### 1. 啟動原生桌面版（macOS、Windows 與 Linux）

桌面版內建本機引擎與系統原生的資料夾選擇器，還會自動尋找電腦上的命令列代理工具。

**下載最新穩定版**

[macOS (Apple silicon)](https://releases.open-design.ai/opentv/desktop/stable/latest/OpenTV-mac-arm64.dmg) · [macOS (Intel)](https://releases.open-design.ai/opentv/desktop/stable/latest/OpenTV-mac-x64.dmg) · [Windows (x64)](https://releases.open-design.ai/opentv/desktop/stable/latest/OpenTV-win-x64-setup.exe)

[所有版本、版本說明與備用下載連結](https://github.com/nexu-io/opentv/releases)

若要從原始碼執行，請先安裝 **Node.js `>= 22.19.0`** 及 **FFmpeg / FFprobe**（macOS 可執行 `brew install ffmpeg`）。

```sh
git clone https://github.com/nexu-io/opentv.git
cd opentv && npm install && npm run build
npm --prefix desktop install && npm --prefix desktop run dev
```

### 2. 連接本機程式設計代理（BYOA）

請在儲存庫根目錄（含有 `desktop/` 的那一層）執行以下兩個指令。若桌面版仍在執行，請在根目錄另開一個終端機視窗。若使用其他代理，請將 `codex` 換成一個主程式名稱，例如 `claude`、`agy`、`cursor`、`opencode`、`workbuddy` 或 `dsh`。

安裝指令會加入內建技能並測試本機 MCP 服務。若輸出包含 `agentRegistration`，請在 Studio 的 `/mcp-hub` 選取對應用戶端的設定，或依照 [`install.md`](install.md) 填入傳輸參數。接著在用戶端重新整理 MCP，並呼叫 `opentv_list_projects` 確認連線。

```sh
npm run setup -- --host codex
npm run mcp:check
```

接著就能直接向代理下指令，例如請它完成這部短劇。

```text
請用 OpenTV 的 MCP 工具和 opentv://skills/short-drama 製作一部 9:16 的賽博龐克懸疑短劇。鎖定角色造型與畫風，用 MiniMax H3 和 HappyWan 生成各個鏡頭，再用 Gemini TTS 配音。最後用 FFmpeg 串接鏡頭、嵌入 SRT 字幕，輸出 final.mp4。
```

### 3. 內建製作技能

在 [`skills/`](skills/) 可找到下列五項技能，也可透過 MCP 資源讀取。`opentv://project/current/canvas` 另提供畫布的即時狀態。
- **`opentv-director`**（`opentv://skills/director`）可在無限畫布上編排 DAG、鎖定角色等元素，並管理同一鏡頭的多個版本。
- **`opentv-short-drama`**（`opentv://skills/short-drama`）掌握 `9:16` 直式短劇的開場節奏，搭配成本僅十分之一的模型。
- **`opentv-drama-adaptation`**（`opentv://skills/drama-adaptation`）帶你逐步完成短劇的分場、編劇與導演工作。
- **`opentv-comic-drama`**（`opentv://skills/comic-drama`）將小說改編成分鏡，製作角色設定圖並合成動畫。
- **`opentv-3d-sculta`**（`opentv://skills/sculta-3d`）用純 Rust 開發的 **Sculta** 搭建 3D 白模、安排走位，再將預演結果用於關鍵影格與影片。白模預演無需 GPU。

### 4. 從原始碼啟動網頁版 Studio（瀏覽器模式）

```sh
git clone https://github.com/nexu-io/opentv.git
cd opentv && npm install
cp .env.example .env.local   # 填入 ATLASCLOUD_API_KEY，或在「設定」登入 OpenDesign Go
npm run build && npm start   # 開啟 http://127.0.0.1:41730，開發時可用 `npm run dev` 即時重新載入
```

從原始碼執行或自行架設時，仍須安裝 FFmpeg 和 FFprobe。處理影音平台連結時，
OpenTV 會優先使用已驗證的快取。只有當本機 yt-dlp 的 SHA-256 與指定版本相符時，
才會沿用該執行檔。否則，執行 `npm install` 或 `npm ci` 時會自動將它下載到
`node_modules/.cache/opentv`，無需在系統中另外安裝。
若略過了安裝指令碼、Docker 建置層只複製了套件清單，或初次設定失敗，
OpenTV 會在第一次處理平台連結時自動重試。
若專案目錄為唯讀，則改用執行服務的帳號下的 `~/.opentv/tools`。
缺少執行檔時，伺服器必須能連上 GitHub Releases。若容器要在離線環境執行，
請在建置時複製原始碼後執行 `npm run postinstall`，
並將快取保留在最終映像檔中。上傳本機檔案及使用影片直連網址都不需要 yt-dlp。
在 CI 環境或設定 `OPENTV_SKIP_YTDLP_DOWNLOAD=1` 時，只會略過安裝階段的設定。
若 CI 需要離線建置，請先在網路連線可用時執行下列指令來建立快取。
`node --experimental-strip-types -e "import('./server/remake/resolver.ts').then(m => m.resolver.ensure())"`
若使用的 Node 版本支援環境變數代理，可設定 `NODE_USE_ENV_PROXY=1` 透過代理伺服器下載。

<a id="agent-wall"></a>

**支援 22 種本機代理工具（BYOA）** · [選擇你的代理工具](#choose-agent)

<p align="center"><a href="#choose-agent"><picture><source media="(max-width: 600px)" srcset="docs/assets/readme/agents/local-agents.mobile.png"><img src="docs/assets/readme/agents/local-agents.png" width="100%" alt="WorkBuddy, Codex CLI, Claude Code, OpenCode, Hermes, Antigravity, Gemini CLI, Grok Build, Kimi CLI, Cursor Agent, Qwen Code, Qoder CLI, GitHub Copilot, Pi, Kiro CLI, Kilo, Mistral Vibe, DeepSeek TUI, Reasonix, Aider, Devin, Trae CLI"></picture></a></p>

<a id="showcase"></a>

## 🎬 超過 210 種可改編的影片範本與實際成片

OpenTV 提供**超過 210 種可直接改編的影片範本**，涵蓋短劇、動態漫畫、AI 電影、音樂錄影帶、電視廣告與寵物 IP。你也可以查看完整流程製作的成片（[`examples/`](examples/)）、5 個無需 GPU 的 **Sculta** 3D 場景（[`examples/sets/`](examples/sets/)）及 16 項內建導演技能（[`skills/`](skills/)）。

### 從 210 多種影片範本中精選

<table width="100%">
<tr>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/8c3542a75a1783dec0f368061b8afbf7f570b29fc28795216dbf9f47507a5f46"><img src="https://r.open-design.ai/files/e8c5fbbe69d55451be7612fe85720a49f3f14c951c27d3e69083c98e590d2948" width="100%" alt="《貓眼》懸疑反轉短劇"></a><br>
<strong>貓眼（The Peephole）</strong> · <code>短劇 · 懸疑反轉</code> · Ziv生成中 製作<br>
<a href="https://r.open-design.ai/files/8c3542a75a1783dec0f368061b8afbf7f570b29fc28795216dbf9f47507a5f46">觀看片段 →</a>
</td>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/6707f1b92f2212ee50d7e47e56025072c03883b6cb89d6c222130f4d04c93d67"><img src="https://r.open-design.ai/files/baf366ae853f78b336757f92bc52b043545f54a29f38a6745a135f25ad539eac" width="100%" alt="《格子》科幻電影短片"></a><br>
<strong>格子（GRID）</strong> · <code>AI 短片 · 01:58</code> · 星星 製作<br>
<a href="https://r.open-design.ai/files/6707f1b92f2212ee50d7e47e56025072c03883b6cb89d6c222130f4d04c93d67">觀看片段 →</a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/81f69cc3cd52a7f627b2e61988265c7f66c456f5d117faa7c0cf235bafa3472d"><img src="https://r.open-design.ai/files/6480709f805f14a7c463e45cd13e91d6839f8e77fbce1c32e94d3abbacf7f0fa" width="100%" alt="《換骨》東方民間傳說動畫"></a><br>
<strong>換骨（Bone Swap）</strong> · <code>東方民間傳說 · 03:31</code> · 都都沉Doc 製作<br>
<a href="https://r.open-design.ai/files/81f69cc3cd52a7f627b2e61988265c7f66c456f5d117faa7c0cf235bafa3472d">觀看片段 →</a>
</td>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/c6ab9fc7c809b45498e7f72e23019728a1b30a0a5c95ca02a6be87ecad701044"><img src="https://r.open-design.ai/files/e04a75358945df118225b206ddfdc93cfb62ba872389db83accee6bf8c0073da" width="100%" alt="《UnTouchable》AI 音樂錄影帶"></a><br>
<strong>UnTouchable</strong> · <code>AI 音樂錄影帶 · 02:38</code> · Zeno 製作<br>
<a href="https://r.open-design.ai/files/c6ab9fc7c809b45498e7f72e23019728a1b30a0a5c95ca02a6be87ecad701044">觀看片段 →</a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/c922fd7c55ac96a2f454de2f7d36cd79f914e8b731f9aaf6145e6ea5bcaa78f4"><img src="https://r.open-design.ai/files/92344d8a9f44831fc68af9394cd8f155851578d2bcd34df87a4676acc25f8cbd" width="100%" alt="《GAEA》第 4 集，史詩奇幻動態漫畫"></a><br>
<strong>GAEA 第 4 集 · 升龍</strong> · <code>史詩奇幻 · 04:01</code> · Zorq 製作<br>
<a href="https://r.open-design.ai/files/c922fd7c55ac96a2f454de2f7d36cd79f914e8b731f9aaf6145e6ea5bcaa78f4">觀看片段 →</a>
</td>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/e8042a0e8c948f90876cbfc0db3b30b9bcede81285fa2fe210a021d780d7b3f5"><img src="https://r.open-design.ai/files/ba9ba1735f4c75d75d7a2c46801a5b1b107d322cde3a9b13d70bff491ea81914" width="100%" alt="《薄情郡主》古裝愛情短劇"></a><br>
<strong>薄情郡主（The Regent’s Scheme）</strong> · <code>古裝愛情 · 00:59</code> · 短剧精选 製作<br>
<a href="https://r.open-design.ai/files/e8042a0e8c948f90876cbfc0db3b30b9bcede81285fa2fe210a021d780d7b3f5">觀看片段 →</a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/9dc8de9aab31ef5d5c06130d8016210b381207d1a964f64a804c75e91b5e3409"><img src="https://r.open-design.ai/files/d52b6c019166d8e4b9d2e1f411162cd0a772a2ccca266456bfceafa2b2b642e8" width="100%" alt="運動攝影機商品電視廣告"></a><br>
<strong>運動攝影機電視廣告</strong> · <code>商品廣告 · 00:41</code> · 小杰AIGC 製作<br>
<a href="https://r.open-design.ai/files/9dc8de9aab31ef5d5c06130d8016210b381207d1a964f64a804c75e91b5e3409">觀看片段 →</a>
</td>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/739583ba8cbfc2c32908bfdbe115b7eb9d9f04df9c1417d9c311e4da62c690f3"><img src="https://r.open-design.ai/files/cdacfd974fe8df8a5d52ea227b58eb378c3cdc74da76868e030b74fdc3ae29a4" width="100%" alt="《橘貓豆豆的一家》寵物 IP 動畫"></a><br>
<strong>橘貓豆豆的一家</strong> · <code>寵物 IP 系列 · 動畫</code> · 大壮二壮动漫馆 製作<br>
<a href="https://r.open-design.ai/files/739583ba8cbfc2c32908bfdbe115b7eb9d9f04df9c1417d9c311e4da62c690f3">觀看片段 →</a>
</td>
</tr>
</table>

<a id="features"></a>

## ✨ 為什麼選 OpenTV

### 1. 與封閉式雲端創作平台比較（LibTV / Higgsfield / OpenArt）

| 比較項目 | 封閉式雲端創作平台 | OpenTV |
| --- | --- | --- |
| **代理架構** | 僅限內建助理 | **原生支援 BYOA 與 50 個無介面 MCP 工具**（GPT-6.3 Astra / Codex / Claude Code / DeepSeek DSH） |
| **同時執行的工作數** | 在雲端逐件排隊（`HTTP 429`） | **本機排程不設上限**，可自備多家供應商的金鑰，並以 SHA-256 實作樂觀鎖定 |
| **模型與成本** | 平台專屬點數（每集 `~$15–$50+`） | **自備金鑰**（631 個以上的模型），或用 **OpenDesign Go** 以成本價存取（**每集 `~$1.50–$3.50`**） |
| **共用訂閱方案** | 程式設計代理與影片製作分開計費 | 透過桌面版 **`cc-switch` 同步**，程式設計代理與多模態影片共用一個方案 |
| **畫布與語言模型節點** | 固定的網頁流程 | **逐一微調節點，或交給代理編排 DAG**，並用進階 LLM / VLM 節點拆解劇本、逐格讀圖、製作字幕 |
| **作品管理與授權** | 存放在封閉的雲端平台 | **一般本機資料夾**、`.opentv.zip`、**FFmpeg** 與 **Apache-2.0 開源授權** |

**試著把下列提示詞交給你的代理。**

```text
# 1. 9:16 直式懸疑短劇（鎖定角色並附上 SRT 字幕）
請用 opentv_create_project 和 opentv_extract_entities 製作一部 9:16 賽博龐克偵探短劇。鎖定角色造型與畫風，以 nano-banana-3 生成關鍵影格，用 minimax/h3-developer 和 happywan 製作每段 5 秒的鏡頭，再用 gemini-2.5-flash-tts 配音。最後串接鏡頭並加上 SRT 字幕，輸出 final.mp4。
```

```text
# 2. 將小說章節改編為 16:9 動態漫畫
讀取 assets/scripts/，為每位角色選擇不同的音色。用 gpt-image-2.5-flare 和 nano-banana-3 繪製分鏡，用 magi-2 製作動畫，再匯出 16:9 母帶。
```

<a id="model-wall"></a> <a id="cost-models"></a>

### 2. 製作成本降至十分之一的多模態模型組合（BYOK + OpenDesign Go）

<p>
  <img src="docs/assets/readme/models/minimax-h3.svg" width="144" alt="MiniMax H3">&nbsp;&nbsp;
  <img src="docs/assets/readme/models/happywan.svg" width="144" alt="HappyWan">&nbsp;&nbsp;
  <img src="docs/assets/readme/models/magi-2.svg" width="144" alt="MAGI-2">&nbsp;&nbsp;
  <img src="docs/assets/readme/models/seedance.svg" width="144" alt="Seedance 2.5">
</p>
<p>
  <img src="docs/assets/readme/models/kling.svg" width="144" alt="Kling 4.5">&nbsp;&nbsp;
  <img src="docs/assets/readme/models/veed-lipsync.svg" width="144" alt="VEED Lip-Sync">&nbsp;&nbsp;
  <img src="docs/assets/readme/models/nano-banana.svg" width="144" alt="Nano Banana 3">&nbsp;&nbsp;
  <img src="docs/assets/readme/models/gpt-image.svg" width="144" alt="GPT Image 2.5 / 2.6">
</p>
<p>
  <img src="docs/assets/readme/models/seedream.svg" width="144" alt="Seedream 5.5">&nbsp;&nbsp;
  <img src="docs/assets/readme/models/flux.svg" width="144" alt="FLUX">&nbsp;&nbsp;
  <img src="docs/assets/readme/models/elevenlabs.svg" width="144" alt="ElevenLabs">&nbsp;&nbsp;
  <img src="docs/assets/readme/models/gemini-tts.svg" width="144" alt="Gemini TTS">
</p>

| 製作環節 | 成本降至十分之一的主力模型 | 旗艦模型與專用工具 |
| --- | --- | --- |
| **劇本、導演與視覺理解** | `DeepSeek V4.1 Flash`（`$0.14/1M`）、`MiMo V2.6` | `GPT-6.3 Astra`（逐格讀圖、3D、字幕）、`Claude`、`Gemini` |
| **關鍵影格與漫畫分鏡** | `GPT Image 2.5 Flare`（`$0.003/img`）、`Nano Banana 3`（`$0.017/img`） | `GPT Image 2.6`、`Seedream 5.5`、`FLUX`、`Image Upscaler` |
| **鏡頭生成與角色表演** | `MiniMax H3 Dev`（`$0.015/s`）、`HappyWan`（`$0.045/s`） | `MAGI-2`（`$0.08/s`）、`Kling 4.5`、`Seedance 2.5`、`Veo` |
| **嘴形同步、續拍與提高解析度** | `VEED Lip-Sync`（`$0.013`）、`Video Upscaler`（`$0.018`） | `Sync Lip-Sync v3`、`H3 Ref2V`、`HappyWan Extend` |
| **音訊與母帶製作** | `Gemini 2.5 Flash TTS`（`$0.004`）、本機 **FFmpeg**（`$0`） | `ElevenLabs v3`、`BytePlus Speech`、`Suno`、3D 預演（規劃中） |

#### 製作成本如何降至十分之一

| 工具組合／平台 | 代表模型或服務 | 費率 | 每集 60 秒的費用 |
| --- | --- | --- | --- |
| **國際旗艦雲端平台**（參考） | Artlist / Runway | `~$0.37 – $0.50/s` | `$25 – $50+` |
| **封閉式畫布平台**（參考） | Higgsfield / OpenArt / LibTV | `~$0.12 – $0.265/s` | `$15 – $25+` |
| **旗艦 API 基準** | `bytedance/seedance-2.5` | `$0.125/s` | `~$8.50` |
| **OpenTV 標準組合** | `happywan` · `magi-2` | **`$0.045 – $0.080/s`** | **`~$3.00 – $5.10`** |
| **OpenTV 十分之一成本組合** | `minimax/h3-developer` · `nano-banana-3` | **`$0.015/s` · `$0.017/img`** | **`~$1.50 – $3.50`** |
| **OpenTV 本機 H3**（規劃中） | 桌面版一鍵啟動本機 MiniMax H3 | **`$0/s`** | **推論費用 `$0`** |

<details>
<summary><strong>展開 52 個精選模型及其別名（<code>shared/model-presets.ts</code>）</strong></summary>

| 類型 | 模型 ID | 費率 | 適用情境 |
| --- | --- | --- | --- |
| **影片** | `minimax/h3-developer/image-to-video` | **`$0.015/s`** | 大量製作鏡頭，每秒費用約為 Seedance 2.5 的 12% |
| **影片** | `minimax/h3-max-turbo/image-to-video` | **`$0.024/s`** | 快速將圖片轉成清晰的影片 |
| **影片** | `alibaba/happywan/image-to-video` · `video-extend` | **`$0.045/s`** | 細膩的角色表演、`Ref2V`、首尾影格與影片延伸 |
| **影片** | `sand-ai/magi-2/image-to-video` | **`$0.080/s`** | 長鏡頭的物理效果與動作連貫性 |
| **影片** | `kwaivgi/kling-v3.0-pro/image-to-video` | **`$0.095/s`** | 電影感的運鏡設計 |
| **影片** | `veed/lipsync` · `atlascloud/video-upscaler` | **`$0.013` / `$0.018`** | 嘴形同步與 HD / 4K 影片放大 |
| **圖片** | `openai/gpt-image-2.5-flare/text-to-image` | **`$0.003/img`** | 以低成本繪製分鏡草稿與漫畫格 |
| **圖片** | `google/nano-banana-3/text-to-image` · `edit` | **`$0.017/img`** | 統一角色造型，搭配多張參考圖編修 |
| **文字／音訊** | `deepseek-v4.1-flash` · `gemini-2.5-flash-tts` | **`$0.14/1M` · `$0.004`** | 拆解劇本、選角與多音色語音合成 |

</details>

> OpenTV 不收軟體訂閱費。前往**設定 → 模型供應商**填入自己的金鑰（AtlasCloud、Fal、WaveSpeed、ImagineArt、OpenRouter、OpenAI 相容介面），或登入 **[OpenDesign Go](https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=readme_zh_tw)**。

使用 **OpenAI 相容的影片服務**時，請輸入 API 基底網址（依需要加上 `/v1`）和金鑰，重新整理模型清單，再到影片節點選擇模型。服務端必須在 `GET /models` 的回應中宣告 `type: "video"` 或 `modality: "video"`，也可以由你手動指定模型設定。OpenTV 會透過 `POST /videos` 提交工作，以 `GET /videos/{id}` 輪詢進度，再從 `GET /videos/{id}/content` 下載 MP4。

模型 ID 能協助選單將模型分類，光看 ID 無法確定是否支援 Videos API。「設定」裡沒有模型類型選單。若要手動指定類型，請在送往 `POST /api/providers` 的供應商設定中加入 `customModels`，填入伺服器回傳的完整 ID，將 `modality` 設為 `"video"`，並保留其他自訂項目。以下節錄一段供應商設定。

```json
{
  "customModels": [
    {
      "id": "my-video-id",
      "name": "My Video",
      "displayName": "My Video",
      "modality": "video",
      "categories": ["TEXT-TO-VIDEO"],
      "supportedModes": ["text-to-video"]
    }
  ]
}
```

若模型宣告支援 `capabilities.first_frame` 或 `capabilities.input_reference`，請選擇 **First Frame（首格）** 並連接一張首格圖片。OpenTV 會以 `input_reference` 傳送這張圖。若模型宣告 `reference_images`、大於零的 `max_reference_images` 或支援 `reference-to-video` 模式，則可選擇 **Reference（參考圖）**，依指定的圖片順序引導影片生成。只有一般的 `max_input_images` 上限並不足以啟用此模式。這項功能使用選配的 `reference_images` 擴充欄位，每張本機 JPEG、PNG 或 WebP 圖片會以獨立的 multipart 欄位傳送。

使用 **Video Edit（影片編修）** 時，閘道必須宣告 `type: "video-to-video"`，或在影片模型的 `supported_modes`（或手動設定的 `supportedModes`）列出 `"video-to-video"`。請連接一個不超過 256 MiB 的本機 MP4 檔。若節點未指定模式，且模型只能編修影片，或模型支援編修並已接上來源影片，OpenTV 就會自動選用 **Video Edit**。手動指定的模式優先，系統不會只憑模型名稱選擇編修模式。若等待處理時換了影片，你可以查詢原訂單或確認送出新訂單，兩筆都可能計費。OpenTV 會將 `model`、`prompt` 和放在 `video` 欄位的原始檔送至 `POST /videos/edits`。時間與尺寸由來源影片決定，查詢進度與下載則沿用影片生成的 API。

請將風格參考圖直接連到編修節點。使用 OpenAI 相容介面編修影片時，一致性鎖定只會補上文字提示。OpenDesign 帳號與 AtlasCloud 的編修流程會保留原有的角色參考圖。若要使用風格參考圖，閘道必須支援 `capabilities.edit_reference_images: true` 擴充功能。OpenTV 會依序將每張圖放在同名的 `reference_images` 欄位，最多可傳送 `max_input_images` 張（預設一張）。若閘道只在生成影片時接受圖片，編修時就無法傳入風格圖。原生 Ark 要求提供已託管的來源網址或供應商素材 ID，因此無法編修本機 MP4。

明確指定的 `capabilities.protocol` 必須與管道相符。通用介面使用 `openai-videos`，透過中繼服務使用 Seedance 與 Agnes 模型 ID 時也必須明確宣告此協定。原生 Ark 搭配 Seedance ID 時使用 `ark-video`。Agnes 官方主機使用 `agnes-video`，並以 `video_id` 輪詢 `/agnesapi`。各協定無法互換。即使同一管道可免金鑰處理文字或圖片，生成影片仍須提供金鑰。

若要在 [Runway](https://docs.dev.runwayml.com/api) 指定**首尾影格**，請使用 `https://api.dev.runwayml.com/v1` 和 Runway 金鑰。依照前述自訂模型設定方式，加入 `veo3.1` 或 `veo3.1_fast`，並設定 `modality: "video"`、`supportedModes: ["first-last-frame"]` 和 `categories: ["FIRST-LAST-FRAME"]`。分別連接首格與尾格的輸入端，選擇 4、6 或 8 秒的片長、720p 或 1080p 的解析度，以及 16:9 或 9:16 的畫面比例。OpenTV 會透過 `POST /image_to_video`，以有順序的 `promptImage` 位置傳送兩張圖片，要求生成無聲影片，再輪詢 `GET /tasks/{id}`。每張本機圖片編碼後的資料 URI 不得超過 5 MiB。Runway 可能會向你的帳號收費。通用的 `/videos` 端點無法將兩張參考圖配成首尾影格。

只要伺服器尚未重新啟動，以相同端點、帳號、冪等鍵與請求內容重試時，就會沿用已受理的工作 ID。若提交途中斷線且尚未取得 ID，請先向供應商查詢訂單，再決定是否建立新工作。短暫的查詢失敗只會重查同一筆工作，伺服器不會自動重新提交或改用其他供應商。當保留的冪等鍵達到 10,000 個，系統會暫停接受附帶新鍵的訂單，以保留既有回執和仍待確認的提交紀錄。

使用 **Agnes 文字生成影片**時，請新增 OpenAI 相容供應商，依金鑰所屬區域選擇基底網址
（[中國大陸](https://agnes-ai.cn/zh-Hans/docs/agnes-video-25) `https://api.agnes-ai.cn/v1` 或
[國際版](https://agnes-ai.com/en/docs/agnes-video-25) `https://apihub.agnes-ai.com/v1`）。
儲存並同步模型後，在影片節點選取可用的 `agnes-video-2.5`、`agnes-video-2.5-flash` 或
`agnes-video-3.0-preview`。Flash 使用 720p。Preview 請選擇 1080p、16:9、
片長 5 秒。這些模型不支援本機影格或參考圖，生成影片時供應商可能會收費。

### 3. 自動化製片流程

1. **拆解劇本與選角**　擷取角色、地點和道具，為每位角色分配音色。
2. **鎖定一致性**　把已鎖定的外觀特徵與參考影格帶入後續每張圖片和每個 `Ref2V` 鏡頭。
3. **A/B 分支與多版本紀錄**　讓多個模型同時生成同一鏡頭，比較結果、切換版本，或取消執行中的工作。
4. **分鏡與多軌時間軸**　依序檢視各個鏡頭，直接編輯台詞和音色，對齊語音合成、背景音樂與音效。
5. **用本機 FFmpeg 製作母帶**　將影片統一為 `9:16` 或 `16:9` 的 `1080p` 畫面，完成混音並封裝 SRT 字幕。

<a id="publish-monetize"></a> <a id="roadmap"></a>

## 🚀 一部短劇，全球發行獲利

只要完成一份劇本和分鏡，就能用 OpenTV 製作多語配音、同步嘴形並產生字幕，同步在熱門短劇應用程式和廣告聯播網推出作品，挑戰首部**收益達十萬美元的熱門影集**。

### 全球發行與獲利平台

| 地區 | 主要平台 | 發行與獲利方式 |
| --- | --- | --- |
| **🇺🇸 美國（App 內購市場第一）** | **ReelShort**、**DramaBox**、**PineDrama** | **全球 App 內購營收最高的市場**。一鍵製作英語配音和 SRT 字幕，吸引終身價值高的觀眾 |
| **🇬🇧🇨🇦🇦🇺🇪🇺 英國、加拿大、澳洲與歐洲** | **ReelShort**、**DramaBox**、**FlickReels** | **一劇多語**。沿用同一份 DAG 製作英、法、德、西班牙語配音並同步嘴形，省下重拍費用 |
| **🇨🇳 中國大陸** | **紅果短劇**、**抖音**、**快手**、**小紅書**、**嗶哩嗶哩** | 以熱門 9:16 短劇和連載動態漫畫賺取**廣告分潤與單集付費收入** |
| **🇯🇵🇰🇷 日本與韓國** | **NetShort**、**DramaBox**、**DramaWave**、**BUMP**、**Million**、**Vigloo** | **平均每位使用者營收較高的訂閱市場**，適合推出在地化動漫劇和直式驚悚短劇 |
| **🇮🇩🇮🇳 東南亞與印度** | **Melolo**、**PineDrama**、**FreeReels**、**Story TV**、**QuickTV**、**Kuku TV** | **快速成長的市場**。以十分之一的成本批次製作在地版本，快速觸及新興市場觀眾 |
| **🌍 全球社群與廣告平台** | **Instagram Reels**、**TikTok**、**YouTube Shorts**、**Meta / AppLovin** | **成效廣告與開發新客**。製作前三秒就抓住目光的 UGC 廣告，結合 **OpenTV × OpenGame** 打造可試玩的互動廣告 |

### 已推出的功能與開發計畫

| 項目 | 已推出 | 開發中 |
| --- | --- | --- |
| **100 多種熱門範本** | 4 個內建範本、可儲存任意畫布、支援 `.opentv.zip` | **百大短劇、連載動態漫畫及廣告範本**（ReelShort / DramaBox / 紅果短劇） |
| **代理工具共用訂閱** | OpenDesign Go 登入、`npm run setup` 及 50 個 MCP 工具 | 透過**桌面版 `cc-switch` 同步語言模型設定**至 Codex、Claude、Antigravity、Hermes、OpenCode 及 **DSH / WorkBuddy / ChatGPT** |
| **視覺語言模型與 3D 白模預演** | 專用的 `text`、`script` 和 `director` 語言模型節點 | **GPT-6.3 Astra 逐格讀圖與自動上字幕**，搭配 **Computer Use 操作 Blender 或純 Rust 3D 工具（`Sculta`）** 彩排場面調度，讓成本再降至十分之一 |
| **本機 GPU 推論（`$0/s`）** | 雙模式閘道（OpenDesign Go + BYOK）與 Electron 桌面版 | **在桌面版一鍵啟動本機 MiniMax H3 / ComfyUI**，以 `$0/s` 在本機不限次數生成 |
| **外掛與技能市集** | 3 項內建技能與 MCP 資源 | **飛書、Notion、網路小說外掛**可將劇本直接匯入畫布，另有**技能市集** |
| **吸引新客與影片競技場** | 對嘴廣告範本及同鏡頭 A/B 分支 | **OpenTV × [OpenGame](https://github.com/nexu-io/opengame)** 推廣短劇與試玩廣告，以及**即時影片競技場** |

<a id="technical-guide"></a>

## 🛠️ 無介面設定與 50 個 MCP 工具

<a id="agent-setup"></a> <a id="choose-agent"></a>

### 連接本機代理工具（無需掃碼，提供專用的 `/mcp-hub`）

透過代管的 Stdio（`~/.opentv/run-mcp.mjs`）或 Streamable HTTP（`http://127.0.0.1:41730/mcp`）即可在無介面的環境中完整操作 OpenTV。無需掃描 OAuth QR Code，可直接匯入本機素材，不限制本機同時執行的工作數，並支援 SHA-256 樂觀鎖定。算圖逾時上限為 1,200 秒。請執行 `npm run setup -- --host codex` 或開啟 `/mcp-hub`。

<p>
  <a href="#codex-setup"><img src="docs/assets/readme/agents/codex-badge.svg" width="138" height="32" alt="Codex CLI" /></a>&nbsp;&nbsp;
  <a href="#claude-setup"><img src="docs/assets/readme/agents/claude-code-badge.svg" width="138" height="32" alt="Claude Code" /></a>&nbsp;&nbsp;
  <a href="#antigravity-setup"><img src="docs/assets/readme/agents/antigravity-badge.svg" width="138" height="32" alt="Antigravity" /></a>&nbsp;&nbsp;
  <a href="#deepseek-setup"><img src="docs/assets/readme/agents/deepseek-badge.svg" width="138" height="32" alt="DeepSeek TUI / Harness" /></a>&nbsp;&nbsp;
  <a href="#manual-mcp"><img src="docs/assets/readme/agents/workbuddy-badge.svg" width="138" height="32" alt="WorkBuddy" /></a>
</p>
<p>
  <a href="#manual-mcp"><img src="docs/assets/readme/agents/opencode-badge.svg" width="138" height="32" alt="OpenCode" /></a>&nbsp;&nbsp;
  <a href="#manual-mcp"><img src="docs/assets/readme/agents/hermes-badge.svg" width="138" height="32" alt="Hermes" /></a>&nbsp;&nbsp;
  <a href="#manual-mcp"><img src="docs/assets/readme/agents/gemini-badge.svg" width="138" height="32" alt="Gemini CLI" /></a>&nbsp;&nbsp;
  <a href="#manual-mcp"><img src="docs/assets/readme/agents/grok-build-badge.svg" width="138" height="32" alt="Grok Build" /></a>&nbsp;&nbsp;
  <a href="#manual-mcp"><img src="docs/assets/readme/agents/kimi-badge.svg" width="138" height="32" alt="Kimi CLI" /></a>
</p>
<p>
  <a href="#manual-mcp"><img src="docs/assets/readme/agents/cursor-badge.svg" width="138" height="32" alt="Cursor Agent" /></a>&nbsp;&nbsp;
  <a href="#manual-mcp"><img src="docs/assets/readme/agents/qwen-badge.svg" width="138" height="32" alt="Qwen Code" /></a>&nbsp;&nbsp;
  <a href="#manual-mcp"><img src="docs/assets/readme/agents/qoder-badge.svg" width="138" height="32" alt="Qoder CLI" /></a>&nbsp;&nbsp;
  <a href="#manual-mcp"><img src="docs/assets/readme/agents/copilot-badge.svg" width="138" height="32" alt="GitHub Copilot" /></a>&nbsp;&nbsp;
  <a href="#manual-mcp"><img src="docs/assets/readme/agents/pi-badge.svg" width="138" height="32" alt="Pi" /></a>
</p>
<p>
  <a href="#manual-mcp"><img src="docs/assets/readme/agents/kiro-badge.svg" width="138" height="32" alt="Kiro CLI" /></a>&nbsp;&nbsp;
  <a href="#manual-mcp"><img src="docs/assets/readme/agents/kilo-badge.svg" width="138" height="32" alt="Kilo" /></a>&nbsp;&nbsp;
  <a href="#manual-mcp"><img src="docs/assets/readme/agents/vibe-badge.svg" width="138" height="32" alt="Mistral Vibe" /></a>&nbsp;&nbsp;
  <a href="#manual-mcp"><img src="docs/assets/readme/agents/reasonix-badge.svg" width="138" height="32" alt="Reasonix" /></a>&nbsp;&nbsp;
  <a href="#manual-mcp"><img src="docs/assets/readme/agents/aider-badge.svg" width="138" height="32" alt="Aider" /></a>
</p>
<p>
  <a href="#manual-mcp"><img src="docs/assets/readme/agents/devin-badge.svg" width="138" height="32" alt="Devin" /></a>&nbsp;&nbsp;
  <a href="#manual-mcp"><img src="docs/assets/readme/agents/trae-badge.svg" width="138" height="32" alt="Trae CLI" /></a>
</p>

- <a id="codex-setup"></a>**Codex CLI**　執行 `npm run setup -- --host codex`，或使用 `http://127.0.0.1:41730/mcp` 並設定 `tool_timeout_sec = 1200`。
- <a id="claude-setup"></a>**Claude Code**　執行 `npm run setup -- --host claude`，接著執行 `/mcp`。
- <a id="antigravity-setup"></a>**Antigravity**　執行 `npm run setup -- --host agy`。
- <a id="deepseek-setup"></a>**DeepSeek（DSH）** — `npm run setup -- --host dsh`，或從 `/mcp-hub` 複製設定。
- **WorkBuddy** — `npm run setup -- --host workbuddy`
- **[ChatGPT ↗](https://developers.openai.com/plugins/deploy/connect-chatgpt)**

<a id="manual-mcp"></a>

```json
{
  "mcpServers": {
    "opentv": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/.opentv/run-mcp.mjs"]
    }
  }
}
```

### 50 個無介面 MCP 工具

- **工作流程 API 已更新。** 呼叫 `opentv_run_workflow` 和 `POST /api/projects/:id/canvases/:cid/run` 時，請提供非空且不重複的 `nodeIds`，或明確指定 `all: true`。範圍缺漏、語意不明或清單為空的請求都會遭到拒絕。若代理執行後的結果不明，請先查詢工作狀態與供應商紀錄，再決定是否回到 Studio 手動重新生成。
- 在 Studio 裡，選取節點能指出要處理的對象。若要限制這一輪操作，請明確選擇執行範圍和媒體來源。若 Studio 工作階段只回傳部分結果，請使用 `readMore.tool` 指定的工具，帶入回傳的呼叫 ID 和偏移量以繼續讀取。獨立的 MCP 用戶端可在執行時用 `requiredProviderId` 指定媒體來源。

| 群組 | 工具 | 用途 |
| --- | --- | --- |
| **帳號（2）** | `opentv_account_login`, `opentv_account_status` | 用瀏覽器登入 OpenDesign，查詢 API 金鑰狀態 |
| **改編（6）** | `opentv_analyze_reference`, `opentv_adapt_analyze`, `opentv_adapt_list_sources`, `opentv_adapt_get_source`, `opentv_adapt_draft_script`, `opentv_adapt_build_workflow` | 分析參考作品、取得來源素材、擬定劇本並建立可編輯的工作流程 |
| **互動影遊（8）** | `opentv_interactive_list`, `opentv_interactive_get`, `opentv_interactive_create`, `opentv_interactive_import_canvas`, `opentv_interactive_save`, `opentv_interactive_validate`, `opentv_interactive_simulate`, `opentv_interactive_export` | 撰寫、驗證、模擬及匯出互動電影遊戲的劇情 |
| **專案與環境診斷（7）** | `opentv_doctor`, `opentv_list_projects`, `opentv_create_project`, `opentv_open_project`, `opentv_open_preview`, `opentv_list_canvases`, `opentv_create_canvas` | 診斷 FFmpeg 與供應商連線，管理專案、預覽及畫布分頁 |
| **畫布圖形（8）** | `opentv_get_canvas`, `opentv_get_node`, `opentv_add_node`, `opentv_update_node`, `opentv_delete_node`, `opentv_connect_nodes`, `opentv_disconnect_nodes`, `opentv_batch_build_workflow` | 新增、讀取、更新、刪除節點，切換版本，以原子操作批次建立 DAG 並管理鎖定狀態 |
| **素材與品質檢查（4）** | `opentv_list_assets`, `opentv_import_asset`, `opentv_extract_entities`, `opentv_inspect_media` | 直接匯入檔案、擷取劇情元素與音色，以 FFprobe 檢查品質 |
| **執行與模型（7）** | `opentv_validate_canvas`, `opentv_run_node`, `opentv_run_workflow`, `opentv_get_job`, `opentv_list_jobs`, `opentv_cancel_job`, `opentv_list_models` | 執行前驗證、單一鏡頭與 DAG 執行、非同步工作及 631 個以上的模型 |
| **3D 走位與本機 H3（4）** | `opentv_build_3d_sculta`, `opentv_render_3d_views`, `opentv_stage_update`, `opentv_local_h3_status` | 用 Rust 開發的 Sculta 建立 `.glb` 場景，產生多角度視圖、設定 `stage3d` 攝影機並檢查本機 H3 所需的 GPU |
| **母帶製作與範本（4）** | `opentv_stitch_video`, `opentv_export_project`, `opentv_list_templates`, `opentv_instantiate_template` | 用 FFmpeg 串接影片並封裝 SRT 字幕，管理 `.opentv.zip` 與範本 |

### 技術架構與原始碼導覽

| 元件 | 核心技術 | 進入點 |
| --- | --- | --- |
| **Studio 使用者介面** | React 19, TypeScript 5.9, Vite 6, `@xyflow/react`, Zustand | [`web/src/App.tsx`](web/src/App.tsx) · [`CanvasWorkspace.tsx`](web/src/components/canvas/CanvasWorkspace.tsx) |
| **後端與 FFmpeg** | Node.js 22.19+, Hono 5, SSE, FFmpeg / FFprobe | [`server/index.ts`](server/index.ts) · [`server/media/ffmpeg.ts`](server/media/ffmpeg.ts) |
| **模型閘道** | OpenDesign Go (`vela`) + AtlasCloud / Fal / WaveSpeed | [`server/providers/`](server/providers/) · [`shared/model-presets.ts`](shared/model-presets.ts) |
| **MCP 與桌面版** | `@modelcontextprotocol/sdk` + Electron 輔助程序 | [`mcp/index.ts`](mcp/index.ts) · [`desktop/src/main.ts`](desktop/src/main.ts) |

<a id="community"></a>

## 🤝 一起開發 OpenTV

歡迎貢獻短劇與廣告範本（[`server/projects/templates.ts`](server/projects/templates.ts)）、製作技能（[`skills/`](skills/)）、本機 GPU 與 BYOK 供應商介面（[`server/providers/`](server/providers/)），以及串接飛書、Notion 或 3D 工具的外掛。

[提出 Issue](https://github.com/nexu-io/opentv/issues) · [Discord](https://discord.com/invite/M7NnHS9gNa) · [@OpenDesignHQ](https://x.com/OpenDesignHQ) · [@OpenDesignDevs](https://x.com/OpenDesignDevs)

**OpenDesign 開源家族**　[OpenDesign](https://github.com/nexu-io/open-design) · [OpenMotion](https://github.com/nexu-io/openmotion) · [OpenGame](https://github.com/nexu-io/opengame) · **OpenTV**

<a id="acknowledgements"></a>

## 🙏 致謝

| 專案 | 授權條款 | 用途 |
| --- | --- | --- |
| **[OpenDesign](https://github.com/nexu-io/open-design)** &amp; **[OpenGame](https://github.com/nexu-io/opengame)** | Apache-2.0 | 共用模型閘道、Electron 輔助程序、BYOA 和 MCP 基礎架構 |
| **[React Flow (`@xyflow/react`)](https://github.com/xyflow/xyflow)** · **[MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk)** · **[FFmpeg](https://ffmpeg.org/)** | MIT / LGPL | 無限畫布節點圖、22 種代理工具的 MCP 通訊協定，以及本機母帶製作 |
| **[Toonflow-app](https://github.com/HBAI-Ltd/Toonflow-app)** · **[WaooWaoo](https://github.com/waooAI/waoowaoo)** · **[BeefTV](https://github.com/glanderness/BeefTV)** · **[Nomi](https://github.com/aqm857886159/Nomi)** · **[open-ai-canvas](https://github.com/ddcat-ai/open-ai-canvas)** · **[infinite-canvas](https://github.com/basketikun/infinite-canvas)** · **[video-canvas](https://github.com/zaylora/video-canvas)** | 社群參考專案 | 為短劇及動態漫畫製作流程、畫布與分鏡操作提供靈感 ([`docs/REFERENCES.md`](docs/REFERENCES.md)) |
| **社群範本創作者** | 原作者 | 範本目錄中原創者、工作室與頻道的署名，以及申請更正或移除的方式（[`docs/TEMPLATE_CREDITS.md`](docs/TEMPLATE_CREDITS.md)） |

## 貢獻者

<a href="https://github.com/nexu-io/opentv/graphs/contributors">
  <img src="https://raw.githubusercontent.com/nexu-io/opentv/readme-contributors/contributors.svg" alt="OpenTV 貢獻者" />
</a>

## GitHub 星號數成長趨勢

<a href="https://www.star-history.com/#nexu-io/opentv&amp;Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=nexu-io%2Fopentv&amp;type=Date&amp;theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=nexu-io%2Fopentv&amp;type=Date" />
    <img alt="OpenTV 在 GitHub 的星號數成長趨勢" src="https://api.star-history.com/svg?repos=nexu-io%2Fopentv&amp;type=Date" />
  </picture>
</a>

## 授權條款

[Apache-2.0](LICENSE) · [NOTICE](NOTICE)
