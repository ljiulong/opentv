<p align="center"><img src="docs/assets/readme/opentv-wordmark.svg" width="270" alt="OpenTV"></p>

<p align="center"><strong>🎬 Higgsfield &amp; LibTV 开源替代 —— 💸 成本直降 10 倍，🚀 打造百万播放爆款与 10 万美金 AI 短剧</strong></p>

<p align="center">
  <img src="docs/assets/readme/opentv-hero.zh-CN.webp" width="100%" alt="OpenTV —— Higgsfield & LibTV 开源替代。用 22 个本地 AI Agent 与 1/10 成本多模态模型，在无限画布上一站式创作 9:16 短剧、漫剧与商业大片。">
</p>

<p align="center">
  <a href="package.json"><img src="docs/assets/readme/badges/node.svg" alt="Node.js 22.19+"></a>
  <a href="LICENSE"><img src="docs/assets/readme/badges/license.zh-CN.svg" alt="Apache 2.0 许可证"></a>
  <a href="https://github.com/nexu-io/open-design"><img src="docs/assets/readme/badges/built-by-opendesign.zh-CN.svg" alt="OpenDesign 出品"></a>
</p>

<p align="center">
  <a href="https://go.open-design.ai/?utm_source=github&amp;utm_medium=referral&amp;utm_campaign=opentv&amp;utm_content=readme_zh"><img src="docs/assets/readme/badges/opendesign-go.svg" alt="OpenDesign Go 模型订阅" /></a>
  <a href="https://discord.com/invite/M7NnHS9gNa"><img src="docs/assets/readme/badges/discord.svg" alt="加入 OpenTV Discord 社区" /></a>
  <a href="https://x.com/OpenDesignHQ"><img src="docs/assets/readme/badges/x-opendesignhq.svg" alt="OpenDesign 官方 X 账号 @OpenDesignHQ" /></a>
  <a href="https://x.com/OpenDesignDevs"><img src="docs/assets/readme/badges/x-opendesigndevs.svg" alt="OpenDesign 开发者 X 账号 @OpenDesignDevs" /></a>
  <a href="https://www.youtube.com/channel/UChtshixMhvtgBWzoD9R_Qfg"><img src="docs/assets/readme/badges/youtube.svg" alt="OpenDesign 的 YouTube 频道" /></a>
</p>

<p align="center"><a href="#workspace">工作台</a> · <a href="#quick-start">快速开始</a> · <a href="#agent-wall">支持的 Agent</a> · <a href="#showcase">短剧与漫剧案例</a> · <a href="#features">核心能力</a> · <a href="#publish-monetize">全球平台与路线图</a> · <a href="#technical-guide">接入与 MCP</a> · <a href="#community">社区共建</a></p>

<div align="center">

[English](README.md) · **简体中文** · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Bahasa Indonesia](README.id.md) · [ภาษาไทย](README.th.md) · [Türkçe](README.tr.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Português (Brasil)](README.pt-BR.md)

</div>

# 📺 认识 OpenTV

✨ OpenTV 是**开源、本地优先的 Higgsfield & LibTV 替代方案**，也是面向 **ReelShort、DramaBox、PineDrama、红果短剧** 等平台的**最佳开源短漫剧创作与观看工具——不仅能以 💸 1/10 成本一站式制作，还能在本地影院直接追看与复刻**。

- 🤖 **原生 BYOA，用编程 Agent 执导整部短剧。** 通过 **50 个 Headless MCP 工具**，让 **GPT-6.3 Astra**（读帧 / 3D 理解 / 转字幕）、**Codex**、**Claude Code**、**DeepSeek（DSH）**、**Antigravity** 或 **WorkBuddy** 直接编排无限画布、生图生视频、配音口型同步与 FFmpeg 字幕成片。
- 🎬 **210+ 一键复刻爆款工作流。** 内置 210+ 套短剧、漫剧、数字人口型广告与同镜对比模板，几分钟完成换角色、换画风、换音色与多语种改版。
- 🌍 **制作一部剧，全球分发赚钱：** 🎨 制作 → 🗣️ 多语种本地化 → 💰 全球变现。自由混搭 **MiniMax H3**、**HappyWan**、**MAGI-2** 与 **Nano Banana 3** 以 1/10 成本完成成片，同一套分镜画布一键切换英/日/韩/西语配音、口型同步与字幕，同步分发到 **ReelShort、DramaBox、PineDrama、红果短剧、BUMP、Vigloo、TikTok 与 Instagram Reels**，一部剧赚遍全球高收入市场。
- 💻 **本地优先，不限并发。** 透明本地目录 + 原生 Electron 桌面端，支持 **100% 免登录 BYOK**（631+ 模型），或一键登录 **[OpenDesign Go](https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=readme_zh)** 统一调用前沿语言模型与多模态模型。
- 🎥 **[Seedance 2.6 在 OpenTV 首发 · 桌面端低至 1.43 折](https://open-design.ai/zh/pricing/?utm_source=github&utm_medium=referral&utm_campaign=seedance_26_launch&utm_content=readme_opentv_multimodal_zh-cn)** — Pro 及以上月付、年付会员使用 Seedance 2.6 均享 7 天五折。优惠期内，按 OpenTV 桌面端 Ultra 首年年付（$200/月）用满多模态额度折算，720p 视频低至官价的 1.43 折。 [官网优惠 · 年付低至 4 折 · DeepSeek 套餐 Go 首月 $8](https://open-design.ai/zh/pricing/?utm_source=github&utm_medium=referral&utm_campaign=seedance_26_launch&utm_content=readme_opentv_multimodal_plans_zh-cn)

<a id="workspace"></a>

## 🎛️ OpenTV 创作工作台

<details open>
<summary><strong>界面预览（7 张）</strong></summary>

<table width="100%">
<tr>
<td colspan="2">
<a href="docs/assets/readme/workspace.zh-CN.webp"><img src="docs/assets/readme/workspace.zh-CN.webp" width="100%" alt="OpenTV 画布左侧是角色和服装参考，中间是场景与分镜，右侧是两个视频镜头和 AI 导演助手"></a><br>
<strong>创作画布</strong>（节选自 Zeno 的 MV 模板<a href="https://r.open-design.ai/files/c6ab9fc7c809b45498e7f72e23019728a1b30a0a5c95ca02a6be87ecad701044">《UnTouchable》</a>）
</td>
</tr>
<tr>
<td colspan="2">
<a href="docs/assets/readme/studio/director-3d.zh-CN.webp"><img src="docs/assets/readme/studio/director-3d.zh-CN.webp" width="100%" alt="在轨道站布景中安排三个角色的站位，选择低机位并调整画幅和焦距"></a><br>
<strong>3D 导演台</strong>
</td>
</tr>
<tr>
<td colspan="2">
<a href="docs/assets/readme/studio/editor.zh-CN.webp"><img src="docs/assets/readme/studio/editor.zh-CN.webp" width="100%" alt="在时间线上调整镜头顺序和时长，预览剪辑效果"></a><br>
<strong>剪辑工作台</strong>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="docs/assets/readme/studio/home.zh-CN.webp"><img src="docs/assets/readme/studio/home.zh-CN.webp" width="100%" alt="新建画布、导入本地文件或从精选模板开始创作"></a><br>
<strong>创作首页</strong>
</td>
<td width="50%" valign="top">
<a href="docs/assets/readme/studio/adapt.zh-CN.webp"><img src="docs/assets/readme/studio/adapt.zh-CN.webp" width="100%" alt="从视频链接、故事、样片或本地视频开始改编"></a><br>
<strong>短剧改编</strong>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="docs/assets/readme/studio/media.zh-CN.webp"><img src="docs/assets/readme/studio/media.zh-CN.webp" width="100%" alt="《UnTouchable》的 8 张参考图和 2 段视频素材"></a><br>
<strong>项目素材</strong>
</td>
<td width="50%" valign="top">
<a href="docs/assets/readme/studio/export.zh-CN.webp"><img src="docs/assets/readme/studio/export.zh-CN.webp" width="100%" alt="预览视频并设置导出格式、分辨率和帧率"></a><br>
<strong>导出与分享</strong>
</td>
</tr>
</table>

</details>

<a id="quick-start"></a> <a id="快速开始"></a>

## ⚡ 快速开始

### 1. 启动原生桌面客户端（macOS / Windows / Linux）

内置原生 **Electron 客户端**（`desktop/`），自动托管本地引擎、支持原生文件夹选择与本地 CLI Agent 自动探测。

**下载最新稳定版**

[macOS (Apple 芯片)](https://releases.open-design.ai/opentv/desktop/stable/latest/OpenTV-mac-arm64.dmg) · [macOS (Intel)](https://releases.open-design.ai/opentv/desktop/stable/latest/OpenTV-mac-x64.dmg) · [Windows (x64)](https://releases.open-design.ai/opentv/desktop/stable/latest/OpenTV-win-x64-setup.exe)

[查看全部版本、更新说明和备用下载](https://github.com/nexu-io/opentv/releases)

从源码运行需先安装 **Node.js `>= 22.19.0`** 与 **FFmpeg / FFprobe**（macOS：`brew install ffmpeg`）。

```sh
git clone https://github.com/nexu-io/opentv.git
cd opentv && npm install && npm run build
npm --prefix desktop install && npm --prefix desktop run dev
```

### 2. 接入本地编程代理（BYOA）

请在仓库根目录（包含 `desktop/` 的那一层）执行下面两条命令。如果桌面应用正在运行，请在根目录另开一个终端。使用其他代理时，把 `codex` 换成一个宿主名称，例如 `claude`、`agy`、`cursor`、`opencode`、`workbuddy` 或 `dsh`。

安装命令会写入内置技能并测试本地 MCP 服务。若输出包含 `agentRegistration`，请在 Studio 的 `/mcp-hub` 选择对应客户端的配置，或按 [`install.md`](install.md) 填写传输参数。然后在客户端内刷新 MCP 并调用 `opentv_list_projects` 验证连接。

```sh
npm run setup -- --host codex
npm run mcp:check
```

接入后直接对你的 Agent 下指令：

```text
使用 OpenTV MCP 工具与 opentv://skills/short-drama 创建一部 9:16 赛博悬疑短剧，锁定角色与画风，用 MiniMax H3 和 HappyWan 生成分镜，Gemini TTS 配音，并用 FFmpeg 导出带内嵌 SRT 字幕的 final.mp4。
```

### 3. 内置生产 Skill

位于 [`skills/`](skills/)，同时暴露为 5 个 MCP Resources（含实时画布状态 `opentv://project/current/canvas`）：
- **`opentv-director`**（`opentv://skills/director`）：无限画布 DAG 编排、角色锁与多版本管理。
- **`opentv-short-drama`**（`opentv://skills/short-drama`）：9:16 竖屏短剧黄金三秒节奏与 1/10 成本模型路由。
- **`opentv-drama-adaptation`** (`opentv://skills/drama-adaptation`) — 按场景拆解故事，指导剧本改编和分镜拍摄。
- **`opentv-comic-drama`**（`opentv://skills/comic-drama`）：小说拆镜、漫剧三视图风格锁定与动态合成。
- **`opentv-3d-sculta`**（`opentv://skills/sculta-3d`）：零 GPU 纯 Rust **Sculta** 3D 白模分镜与多视角渲染工作流。

### 4. 源码启动 Web Studio（浏览器模式）

```sh
git clone https://github.com/nexu-io/opentv.git
cd opentv && npm install
cp .env.example .env.local   # 填入 ATLASCLOUD_API_KEY（或在设置中登录 OpenDesign Go）
npm run build && npm start   # 访问 http://127.0.0.1:41730（开发热更新用 npm run dev）
```

源码和自托管部署仍需准备 FFmpeg 与 FFprobe。优先使用已校验的缓存。系统 yt-dlp 只有在 SHA-256 与固定版本相符时才会复用。没有匹配项时，
`npm install` 或 `npm ci` 会将固定版本下载到 `node_modules/.cache/opentv`，校验后使用，
无需全局安装。若跳过安装脚本、Docker 构建时只复制了依赖清单，或下载失败，首次使用平台
链接时会自动重试。项目只读时会尝试服务用户的 `~/.opentv/tools`。下载工具需要服务端能访问
GitHub Releases。离线容器可以在构建阶段复制源码后执行 `npm run postinstall`，并在最终镜像
中保留缓存。本地上传和视频直链不依赖 yt-dlp。
CI 或设置 `OPENTV_SKIP_YTDLP_DOWNLOAD=1` 只跳过安装阶段的下载。CI 制作离线镜像时可在联网阶段运行
`node --experimental-strip-types -e "import('./server/remake/resolver.ts').then(m => m.resolver.ensure())"`。
支持环境代理的 Node 版本可设置 `NODE_USE_ENV_PROXY=1` 通过代理下载安装工具。

<a id="agent-wall"></a>

**支持 22 个本地 Agent（BYOA）** · [选择你的 Agent](#choose-agent)

<p align="center"><a href="#choose-agent"><picture><source media="(max-width: 600px)" srcset="docs/assets/readme/agents/local-agents.mobile.png"><img src="docs/assets/readme/agents/local-agents.png" width="100%" alt="WorkBuddy, Codex CLI, Claude Code, OpenCode, Hermes, Antigravity, Gemini CLI, Grok Build, Kimi CLI, Cursor Agent, Qwen Code, Qoder CLI, GitHub Copilot, Pi, Kiro CLI, Kilo, Mistral Vibe, DeepSeek TUI, Reasonix, Aider, Devin, Trae CLI"></picture></a></p>

<a id="showcase"></a>

## 🎬 210+ 可复刻视频模板与真机实拍案例

OpenTV 内置 **210+ 套一键复刻视频模板**（覆盖短剧、国风漫剧、AI 电影短片、音乐 MV、商业 TVC 与萌宠 IP）、真机跑通的成片工程（[`examples/`](examples/)）、5 套零 GPU **Sculta** 3D 布景（[`examples/sets/`](examples/sets/)）与 16 套导演 Skills（[`skills/`](skills/)）。

### 精选 210+ 视频模板预览

<table width="100%">
<tr>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/8c3542a75a1783dec0f368061b8afbf7f570b29fc28795216dbf9f47507a5f46"><img src="https://r.open-design.ai/files/e8c5fbbe69d55451be7612fe85720a49f3f14c951c27d3e69083c98e590d2948" width="100%" alt="猫眼 — 悬疑反转短片"></a><br>
<strong>《猫眼 · The Peephole》</strong> · <code>悬疑反转短剧</code> · 作者：Ziv生成中<br>
<a href="https://r.open-design.ai/files/8c3542a75a1783dec0f368061b8afbf7f570b29fc28795216dbf9f47507a5f46">观看成片预览 →</a>
</td>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/6707f1b92f2212ee50d7e47e56025072c03883b6cb89d6c222130f4d04c93d67"><img src="https://r.open-design.ai/files/baf366ae853f78b336757f92bc52b043545f54a29f38a6745a135f25ad539eac" width="100%" alt="格子 GRID — 科幻电影短片"></a><br>
<strong>《格子 · GRID》</strong> · <code>AI 电影短片 · 01:58</code> · 作者：星星<br>
<a href="https://r.open-design.ai/files/6707f1b92f2212ee50d7e47e56025072c03883b6cb89d6c222130f4d04c93d67">观看成片预览 →</a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/81f69cc3cd52a7f627b2e61988265c7f66c456f5d117faa7c0cf235bafa3472d"><img src="https://r.open-design.ai/files/6480709f805f14a7c463e45cd13e91d6839f8e77fbce1c32e94d3abbacf7f0fa" width="100%" alt="换骨 — 东方志怪短片"></a><br>
<strong>《换骨》</strong> · <code>东方志怪国风动画 · 03:31</code> · 作者：都都沉Doc<br>
<a href="https://r.open-design.ai/files/81f69cc3cd52a7f627b2e61988265c7f66c456f5d117faa7c0cf235bafa3472d">观看成片预览 →</a>
</td>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/c6ab9fc7c809b45498e7f72e23019728a1b30a0a5c95ca02a6be87ecad701044"><img src="https://r.open-design.ai/files/e04a75358945df118225b206ddfdc93cfb62ba872389db83accee6bf8c0073da" width="100%" alt="UnTouchable — AI 音乐 MV 短片"></a><br>
<strong>《UnTouchable》</strong> · <code>暗黑赛博 AI MV · 02:38</code> · 作者：Zeno<br>
<a href="https://r.open-design.ai/files/c6ab9fc7c809b45498e7f72e23019728a1b30a0a5c95ca02a6be87ecad701044">观看成片预览 →</a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/c922fd7c55ac96a2f454de2f7d36cd79f914e8b731f9aaf6145e6ea5bcaa78f4"><img src="https://r.open-design.ai/files/92344d8a9f44831fc68af9394cd8f155851578d2bcd34df87a4676acc25f8cbd" width="100%" alt="GAEA 第四集 升龙 — 史诗奇幻动画"></a><br>
<strong>《GAEA · 升龙》</strong> · <code>史诗奇幻漫剧 · 04:01</code> · 作者：Zorq<br>
<a href="https://r.open-design.ai/files/c922fd7c55ac96a2f454de2f7d36cd79f914e8b731f9aaf6145e6ea5bcaa78f4">观看成片预览 →</a>
</td>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/e8042a0e8c948f90876cbfc0db3b30b9bcede81285fa2fe210a021d780d7b3f5"><img src="https://r.open-design.ai/files/ba9ba1735f4c75d75d7a2c46801a5b1b107d322cde3a9b13d70bff491ea81914" width="100%" alt="薄情郡主：摄政王别套路我 — 古装爆款漫剧"></a><br>
<strong>《薄情郡主：摄政王别套路我》</strong> · <code>古装权谋甜宠 · 00:59</code> · 作者：短剧精选<br>
<a href="https://r.open-design.ai/files/e8042a0e8c948f90876cbfc0db3b30b9bcede81285fa2fe210a021d780d7b3f5">观看成片预览 →</a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/9dc8de9aab31ef5d5c06130d8016210b381207d1a964f64a804c75e91b5e3409"><img src="https://r.open-design.ai/files/d52b6c019166d8e4b9d2e1f411162cd0a772a2ccca266456bfceafa2b2b642e8" width="100%" alt="运动相机 TVC 广告"></a><br>
<strong>《运动相机 TVC》</strong> · <code>商业产品广告 · 00:41</code> · 作者：小杰AIGC<br>
<a href="https://r.open-design.ai/files/9dc8de9aab31ef5d5c06130d8016210b381207d1a964f64a804c75e91b5e3409">观看成片预览 →</a>
</td>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/739583ba8cbfc2c32908bfdbe115b7eb9d9f04df9c1417d9c311e4da62c690f3"><img src="https://r.open-design.ai/files/cdacfd974fe8df8a5d52ea227b58eb378c3cdc74da76868e030b74fdc3ae29a4" width="100%" alt="橘猫豆豆的一家 — 治愈萌宠动画短剧"></a><br>
<strong>《橘猫豆豆的一家》</strong> · <code>治愈萌宠动画 IP</code> · 作者：大壮二壮动漫馆<br>
<a href="https://r.open-design.ai/files/739583ba8cbfc2c32908bfdbe115b7eb9d9f04df9c1417d9c311e4da62c690f3">观看成片预览 →</a>
</td>
</tr>
</table>

<a id="features"></a>

## ✨ 核心能力

### 1. 对比闭源平台（LibTV / Higgsfield / OpenArt）

| 对比维度 | 闭源 SaaS 视频平台 | OpenTV |
| --- | --- | --- |
| **Agent 架构** | 封闭内置助手 | **原生 BYOA + 50 工具 Headless MCP**（GPT-6.3 Astra / Codex / Claude Code / DeepSeek DSH） |
| **并发与批量出片** | 云端单并发排队（频繁 `429`） | **本地调度不锁并发** + 多 Provider 路由 + SHA-256 乐观锁 |
| **模型与成本** | 闭源积分（单集 `~$15–$50+`） | **开放 BYOK**（631+ 模型）+ **OpenDesign Go** 原价直连（**`~$1.50–$3.50`/集**） |
| **一套套餐打通** | 编程 Agent 与视频积分分开付 | **桌面端 `cc-switch` 同步**：一套套餐同时供本地 Agent 与多模态出片 |
| **画布与 LLM 节点** | 固定 Web 流程 | **单节点精调 + Agent DAG** + 高级 LLM/VLM 节点（拆镜、视频读帧、转字幕） |
| **资产与开源** | 云端托管、闭源 | **本地真实文件夹** + `.opentv.zip` + **FFmpeg** + **Apache-2.0 开源** |

**在你的 Agent 中试试这些指令：**

```text
# 1. 9:16 竖屏短剧（含角色锁定与内嵌字幕）
调用 opentv_create_project 与 opentv_extract_entities 创建 9:16 赛博侦探短剧，锁定角色画风，用 nano-banana-3 生图，minimax/h3-developer 与 happywan 生成 5 秒镜头，gemini-2.5-flash-tts 配音并合成带 SRT 字幕的 final.mp4。
```

```text
# 2. 小说章节直出 16:9 漫剧
读取 assets/scripts/ 章节，提取角色并分配不同音色，用 gpt-image-2.5-flare 与 nano-banana-3 绘制画格，magi-2 动态化后导出 16:9 成片。
```

<a id="model-wall"></a> <a id="cost-models"></a>

### 2. 全栈 1/10 成本多模态模型墙（BYOK + OpenDesign Go）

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

| 环节 | 1/10 成本主力 | 旗舰与扩展 |
| --- | --- | --- |
| **剧本、导演与读帧 LLM** | `DeepSeek V4.1 Flash`（`$0.14/1M`）、`MiMo V2.6` | `GPT-6.3 Astra`（视频读帧 / 3D / 字幕）、`Claude`、`Gemini` |
| **关键帧与漫剧画格** | `GPT Image 2.5 Flare`（`$0.003/张`）、`Nano Banana 3`（`$0.017/张`） | `GPT Image 2.6`、`Seedream 5.5`、`FLUX`、`Image Upscaler` |
| **分镜视频与表演** | `MiniMax H3 Dev`（`$0.015/s`）、`HappyWan`（`$0.045/s`） | `MAGI-2`（`$0.08/s`）、`Kling 4.5`、`Seedance 2.5`、`Veo` |
| **口型同步、续写与超分** | `VEED Lip-Sync`（`$0.013`）、`Video Upscaler`（`$0.018`） | `Sync Lip-Sync v3`、`H3 Ref2V`、`HappyWan Extend` |
| **配音、音效与成片** | `Gemini 2.5 Flash TTS`（`$0.004`）、本地 **FFmpeg**（`$0`） | `ElevenLabs v3`、`BytePlus Speech`、`Suno`、3D 预演（路线图） |

#### 10 倍降本单集预算对比

| 方案 / 平台 | 代表模型 | 单秒价格 | 60 秒单集预算 |
| --- | --- | --- | --- |
| **海外云端旗舰**（公开参考） | Artlist / Runway | `~$0.37 – $0.50/s` | `$25 – $50+` |
| **闭源画布平台**（公开参考） | Higgsfield / OpenArt / LibTV | `~$0.12 – $0.265/s` | `$15 – $25+` |
| **旗舰 API 基准** | `bytedance/seedance-2.5` | `$0.125/s` | `~$8.50` |
| **OpenTV 标准混搭** | `happywan` · `magi-2` | **`$0.045 – $0.080/s`** | **`~$3.00 – $5.10`** |
| **OpenTV 1/10 价混搭** | `minimax/h3-developer` · `nano-banana-3` | **`$0.015/s` · `$0.017/张`** | **`~$1.50 – $3.50`** |
| **OpenTV 本地 H3**（路线图） | 桌面端一键本地部署 MiniMax H3 | **`$0/s`** | **`$0` 推理费** |

<details>
<summary><strong>展开查看 52 款精选模型与快捷别名（<code>shared/model-presets.ts</code>）</strong></summary>

| 模态 | 模型 ID | 单价 | 适用场景 |
| --- | --- | --- | --- |
| **视频** | `minimax/h3-developer/image-to-video` | **`$0.015/s`** | 批量分镜出片（比 Seedance 2.5 便宜 8.3 倍） |
| **视频** | `minimax/h3-max-turbo/image-to-video` | **`$0.024/s`** | 高速清晰图生视频 |
| **视频** | `alibaba/happywan/image-to-video` · `video-extend` | **`$0.045/s`** | 强表演力镜头、`Ref2V`、首尾帧与续写 |
| **视频** | `sand-ai/magi-2/image-to-video` | **`$0.080/s`** | 长时序物理运动与动作连贯性 |
| **视频** | `kwaivgi/kling-v3.0-pro/image-to-video` | **`$0.095/s`** | 电影级运镜与首尾帧过渡 |
| **视频** | `veed/lipsync` · `atlascloud/video-upscaler` | **`$0.013` / `$0.018`** | 口型同步与 HD/4K 超分 |
| **图片** | `openai/gpt-image-2.5-flare/text-to-image` | **`$0.003/张`** | 极低成本分镜草图与漫剧画格 |
| **图片** | `google/nano-banana-3/text-to-image` · `edit` | **`$0.017/张`** | 高一致性角色定妆与多图参考改图 |
| **文本 / 音频** | `deepseek-v4.1-flash` · `gemini-2.5-flash-tts` | **`$0.14/1M` · `$0.004`** | 剧本拆镜、实体提取与多角色配音 |

</details>

> OpenTV 本地栈完全免费，支持在 **设置 → 模型供应商** 填入自有 Key（AtlasCloud、Fal、WaveSpeed、OpenRouter、OpenAI 兼容接口），或一键登录 **[OpenDesign Go](https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=readme_zh)**。

### 3. 工程化自动化成片闭环

1. **自动拆镜与选角**：从小说或梗概提取角色、场景、道具并分配音色。
2. **角色与画风一致锁**：自动把参考帧与视觉设定注入下游所有生图与 `Ref2V` 视频节点。
3. **同镜 A/B 分支与多版本回溯**：同镜头并排跑多模型对比，随时切换历史 take 或取消运行任务。
4. **故事板与多轨时间轴**：按镜头审片、行内改台词音色，对齐视频、对白 TTS 与 BGM/SFX。
5. **本地确定性 FFmpeg 交付**：一键归一化 `9:16` / `16:9` `1080p`、混音并内嵌 SRT 字幕。

<a id="publish-monetize"></a> <a id="roadmap"></a>

## 🚀 制作一部剧，全球分发赚钱

一部剧的剧本与分镜只需做一次，用 OpenTV 一键生成多语种配音、口型同步与字幕，同时上架全球高收入短剧平台与买量渠道，跑通你的第一部 **10 万美金级爆款短剧**：

### 全球高收入短剧与变现平台矩阵

| 市场区域 | 核心热门平台 | 变现方式与一键出海 |
| --- | --- | --- |
| **🇨🇳 中国大陆** | **红果短剧**、**抖音**、**快手**、**小红书**、**B 站** | **免费广告分账 + 付费追剧**：9:16 竖屏爽剧与多集连载漫剧直出 |
| **🇺🇸 美国（全球收入第一）** | **ReelShort**、**DramaBox**、**PineDrama** | **全球内购（IAP）收入第一市场**：一键英文配音与 SRT 抢占高付费用户 |
| **🇬🇧🇨🇦🇦🇺🇪🇺 英 / 加 / 澳 / 欧洲** | **ReelShort**、**DramaBox**、**FlickReels** | **同一画布多语套利**：一键换英/法/德/西语配音与口型同步，零重复拍片成本 |
| **🇯🇵🇰🇷 日本 & 韩国** | **NetShort**、**DramaBox**、**DramaWave**、**BUMP**、**Million**、**Vigloo** | **高 ARPU 精品订阅市场**：二次元漫剧与悬疑情感竖屏剧日韩本地化直发 |
| **🇮🇩🇮🇳 东南亚 & 印度** | **Melolo**、**PineDrama**、**FreeReels**、**Story TV**、**QuickTV**、**Kuku TV** | **新兴市场规模放量**：1/10 成本批量本地化，低门槛抢占高增长流量 |
| **🌍 全球社媒与买量** | **Instagram Reels**、**TikTok**、**YouTube Shorts**、**Meta / AppLovin** | **信息流买量与带货变现**：黄金三秒 UGC 广告 + **OpenTV × OpenGame** 短剧与试玩游戏联动 |

### 当前已支持与路线图

| 方向 | 当前已支持 | 路线图（推进中） |
| --- | --- | --- |
| **100+ 爆款模板库** | 4 套内置模板 + 任意画布一键存为模板 + `.opentv.zip` | **TOP 100 短剧 / 多集漫剧 / 带货广告模板**（对标红果、ReelShort、DramaBox） |
| **一套套餐同步 Agent** | OpenDesign Go 登录 + `npm run setup` + 50 MCP 工具 | **桌面端 `cc-switch` 一键写入模型**至 Codex / Claude / Antigravity / Hermes / OpenCode + **DSH / WorkBuddy / ChatGPT** 适配 |
| **高级 VLM 与 3D 白模分镜** | 独立 `text` / `script` / `director` LLM 节点 | **GPT-6.3 Astra 视频读帧与自动转字幕** + **Computer Use 驱动 Blender / 纯 Rust 无头 3D 引擎（Sculta）** 白模分镜渲染，成本再降 10x |
| **本地 `$0/s` 视频推理** | 双模网关（OpenDesign Go + 100% BYOK）+ Electron 桌面端 | **桌面端一键部署本地 MiniMax H3 / ComfyUI**，本地 GPU 免费无限生成 |
| **插件与技能市场** | 3 套内置生产 Skill + MCP Resources | **飞书文档 / Notion / 网文插件**（剧本直连上画布）+ **OpenTV 技能市场** |
| **买量联动与 Video Arena** | 数字人口播模板 + 画布同镜 A/B 对比 | **OpenTV × [OpenGame](https://github.com/nexu-io/opengame)** 短剧买量 + 试玩游戏联动 + **实时 Video Arena 排行榜** |

<a id="technical-guide"></a>

## 🛠️ Headless 接入与 50 个 MCP 工具

<a id="agent-setup"></a> <a id="choose-agent"></a>

### 接入本地 Agent（零扫码 · 独立 `/mcp-hub` 页面）

通过受管 Stdio（`~/.opentv/run-mcp.mjs`）或本地 Streamable HTTP（`http://127.0.0.1:41730/mcp`）开放全套无头能力：免扫码、本地素材直导、无人工并发限制、SHA-256 乐观锁、1200s 长视频超时。运行 `npm run setup -- --host codex` 或打开 `/mcp-hub` 一键配置：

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

- <a id="codex-setup"></a>**Codex CLI**：`npm run setup -- --host codex`（或配置 `http://127.0.0.1:41730/mcp` + `tool_timeout_sec = 1200`）
- <a id="claude-setup"></a>**Claude Code**：`npm run setup -- --host claude`，运行 `/mcp` 确认就绪
- <a id="antigravity-setup"></a>**Antigravity**：`npm run setup -- --host agy`
- <a id="deepseek-setup"></a>**DeepSeek（DSH）** — `npm run setup -- --host dsh` 或在 `/mcp-hub` 复制配置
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

### 50 个 Headless MCP 工具

- **工作流接口变更**　调用 `opentv_run_workflow` 或 `POST /api/projects/:id/canvases/:cid/run` 时，局部执行传非空、不重复的 `nodeIds`，整图执行单独传 `all: true`。缺参、空数组或同时传两项都会被拒绝。Agent 任务结果未知时，先核实任务和服务商状态，再决定是否在 Studio 手动重新生成。
- 在 Studio 中，选中节点用于指明对象。要限制本轮可执行范围或指定媒体来源，请在发送前从菜单选择。绑定本轮的 MCP 若只返回摘要，可用返回的调用 ID 和偏移量调用 `readMore.tool` 指定的工具，分页取回详情。外部独立 MCP 可在执行时传 `requiredProviderId` 指定媒体来源。

| 分组 | 工具 | 用途 |
| --- | --- | --- |
| **账号（2）** | `opentv_account_login`, `opentv_account_status` | 浏览器登录 OpenDesign 与密钥就绪状态检查 |
| **短剧改编（6）** | `opentv_analyze_reference`, `opentv_adapt_analyze`, `opentv_adapt_list_sources`, `opentv_adapt_get_source`, `opentv_adapt_draft_script`, `opentv_adapt_build_workflow` | 拆解参考视频，查询素材，起草剧本，搭建可编辑的工作流 |
| **互动影游（8）** | `opentv_interactive_list`, `opentv_interactive_get`, `opentv_interactive_create`, `opentv_interactive_import_canvas`, `opentv_interactive_save`, `opentv_interactive_validate`, `opentv_interactive_simulate`, `opentv_interactive_export` | 编写、校验、模拟与导出互动影游故事 |
| **项目与诊断（7）** | `opentv_doctor`, `opentv_list_projects`, `opentv_create_project`, `opentv_open_project`, `opentv_open_preview`, `opentv_list_canvases`, `opentv_create_canvas` | 环境/FFmpeg 自检、项目管理、预览打开与多画布切换 |
| **画布编排（8）** | `opentv_get_canvas`, `opentv_get_node`, `opentv_add_node`, `opentv_update_node`, `opentv_delete_node`, `opentv_connect_nodes`, `opentv_disconnect_nodes`, `opentv_batch_build_workflow` | 节点读写、多版本切换、原子批建 DAG 与乐观锁 |
| **资源与质检（4）** | `opentv_list_assets`, `opentv_import_asset`, `opentv_extract_entities`, `opentv_inspect_media` | 本地文件直导、实体/音色提取与 FFprobe 质检 |
| **执行与模型（7）** | `opentv_validate_canvas`, `opentv_run_node`, `opentv_run_workflow`, `opentv_get_job`, `opentv_list_jobs`, `opentv_cancel_job`, `opentv_list_models` | 画布预检、单镜/全流执行、异步任务控制与 631+ 模型检索 |
| **3D 分镜与本地 H3（4）** | `opentv_build_3d_sculta`, `opentv_render_3d_views`, `opentv_stage_update`, `opentv_local_h3_status` | Rust Sculta 3D 白模、零 GPU 多视角渲染、`stage3d` 机位更新与本地 H3 检查 |
| **成片与模板（4）** | `opentv_stitch_video`, `opentv_export_project`, `opentv_list_templates`, `opentv_instantiate_template` | FFmpeg 合成与 SRT 封装、`.opentv.zip` 导出与模板实例化 |

### 技术栈与源码导航

| 层级 | 核心技术 | 入口 |
| --- | --- | --- |
| **Studio 界面** | React 19, TypeScript 5.9, Vite 6, `@xyflow/react`, Zustand | [`web/src/App.tsx`](web/src/App.tsx) · [`CanvasWorkspace.tsx`](web/src/components/canvas/CanvasWorkspace.tsx) |
| **后端与 FFmpeg** | Node.js 22.19+, Hono 5, SSE, FFmpeg / FFprobe | [`server/index.ts`](server/index.ts) · [`server/media/ffmpeg.ts`](server/media/ffmpeg.ts) |
| **多模态网关** | OpenDesign Go (`vela`) + AtlasCloud / Fal / WaveSpeed | [`server/providers/`](server/providers/) · [`shared/model-presets.ts`](shared/model-presets.ts) |
| **MCP 与桌面端** | `@modelcontextprotocol/sdk` + Electron Sidecar | [`mcp/index.ts`](mcp/index.ts) · [`desktop/src/main.ts`](desktop/src/main.ts) |

<a id="community"></a>

## 🤝 一起共建 OpenTV

欢迎贡献短漫剧与广告模板（[`server/projects/templates.ts`](server/projects/templates.ts)）、影视工艺 Skill（[`skills/`](skills/)）、本地 GPU / BYOK 模型适配（[`server/providers/`](server/providers/)）以及飞书 / Notion / 3D 桥接插件。

[提交 Issue](https://github.com/nexu-io/opentv/issues) · [Discord 社区](https://discord.com/invite/M7NnHS9gNa) · [@OpenDesignHQ](https://x.com/OpenDesignHQ) · [@OpenDesignDevs](https://x.com/OpenDesignDevs)

**OpenDesign 开源家族：** [OpenDesign](https://github.com/nexu-io/open-design) · [OpenMotion](https://github.com/nexu-io/openmotion) · [OpenGame](https://github.com/nexu-io/opengame) · **OpenTV**

<a id="acknowledgements"></a>

## 🙏 开源致谢

| 项目 | 许可证 | 说明 |
| --- | --- | --- |
| **[OpenDesign](https://github.com/nexu-io/open-design)** &amp; **[OpenGame](https://github.com/nexu-io/opengame)** | Apache-2.0 | 同源模型网关、Electron Sidecar、BYOA 与 MCP 底座 |
| **[React Flow (`@xyflow/react`)](https://github.com/xyflow/xyflow)** · **[MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk)** · **[FFmpeg](https://ffmpeg.org/)** | MIT / LGPL | 无限画布引擎、22 Agent 协议接入与本地视频合成 |
| **[Toonflow-app](https://github.com/HBAI-Ltd/Toonflow-app)** · **[WaooWaoo](https://github.com/waooAI/waoowaoo)** · **[BeefTV](https://github.com/glanderness/BeefTV)** · **[Nomi](https://github.com/aqm857886159/Nomi)** · **[open-ai-canvas](https://github.com/ddcat-ai/open-ai-canvas)** · **[infinite-canvas](https://github.com/basketikun/infinite-canvas)** · **[video-canvas](https://github.com/zaylora/video-canvas)** | 社区参考 | 短剧/漫剧管线、无限画布与故事板工作流启发（详见 [`docs/REFERENCES.md`](docs/REFERENCES.md)） |
| **社区模板创作者** | 原作者版权 | 模板库收录作品的原作者、工作室与来源频道完整致谢及更正/移除说明（详见 [`docs/TEMPLATE_CREDITS.md`](docs/TEMPLATE_CREDITS.md)） |

## 贡献者

<a href="https://github.com/nexu-io/opentv/graphs/contributors">
  <img src="https://raw.githubusercontent.com/nexu-io/opentv/readme-contributors/contributors.svg" alt="OpenTV 贡献者" />
</a>

## Star History

<a href="https://www.star-history.com/#nexu-io/opentv&amp;Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=nexu-io%2Fopentv&amp;type=Date&amp;theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=nexu-io%2Fopentv&amp;type=Date" />
    <img alt="OpenTV Star History" src="https://api.star-history.com/svg?repos=nexu-io%2Fopentv&amp;type=Date" />
  </picture>
</a>

## 开源协议

[Apache-2.0](LICENSE) · [NOTICE](NOTICE)
