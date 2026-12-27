<p align="center"><img src="docs/assets/readme/opentv-wordmark.svg" width="270" alt="OpenTV"></p>

<p align="center"><strong>🎬 Higgsfield &amp; LibTV のオープンソース代替 —— 💸 AI 動画制作コストを 1/10 に削減、🚀 100 万再生ヒットと 10 万ドル級ショートドラマを実現</strong></p>

<p align="center">
  <img src="docs/assets/readme/opentv-hero.ja.webp" width="100%" alt="OpenTV —— Higgsfield & LibTV のオープンソース代替。22 のローカル AI Agent と 1/10 コストのマルチモーダルモデルで、9:16 ショートドラマ・モーションコミック・AI 映像を制作。">
</p>

<p align="center">
  <a href="package.json"><img src="docs/assets/readme/badges/node.svg" alt="Node.js 22.19+"></a>
  <a href="LICENSE"><img src="docs/assets/readme/badges/license.ja.svg" alt="Apache 2.0 ライセンス"></a>
  <a href="https://github.com/nexu-io/open-design"><img src="docs/assets/readme/badges/built-by-opendesign.ja.svg" alt="OpenDesign 制作"></a>
</p>

<p align="center">
  <a href="https://go.open-design.ai/?utm_source=github&amp;utm_medium=referral&amp;utm_campaign=opentv&amp;utm_content=readme_ja"><img src="docs/assets/readme/badges/opendesign-go.svg" alt="OpenDesign Go" /></a>
  <a href="https://discord.com/invite/M7NnHS9gNa"><img src="docs/assets/readme/badges/discord.svg" alt="OpenTV Discord" /></a>
  <a href="https://x.com/OpenDesignHQ"><img src="docs/assets/readme/badges/x-opendesignhq.svg" alt="@OpenDesignHQ" /></a>
  <a href="https://x.com/OpenDesignDevs"><img src="docs/assets/readme/badges/x-opendesigndevs.svg" alt="@OpenDesignDevs" /></a>
  <a href="https://www.youtube.com/channel/UChtshixMhvtgBWzoD9R_Qfg"><img src="docs/assets/readme/badges/youtube.svg" alt="OpenDesign YouTube" /></a>
</p>

<p align="center"><a href="#workspace">ワークスペース</a> · <a href="#quick-start">クイックスタート</a> · <a href="#agent-wall">対応 Agent</a> · <a href="#showcase">制作事例</a> · <a href="#features">主な特徴</a> · <a href="#publish-monetize">配信プラットフォームとロードマップ</a> · <a href="#technical-guide">MCP 設定</a> · <a href="#community">コミュニティ</a></p>

<div align="center">

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · **日本語** · [한국어](README.ko.md) · [Bahasa Indonesia](README.id.md) · [ภาษาไทย](README.th.md) · [Türkçe](README.tr.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Português (Brasil)](README.pt-BR.md)

</div>

# 📺 OpenTV とは

✨ OpenTV は、**オープンソース・ローカルファーストの Higgsfield & LibTV 代替ツール**であり、**ReelShort・DramaBox・PineDrama・NetShort・BUMP・Million** などのショートドラマ／モーションコミックを **💸 1/10 コストで「作る」だけでなく「観る」こともできる** フルスタック AI 映像制作スタジオです。

- 🤖 **ネイティブ BYOA：手元のコーディング Agent でショートドラマ全編を演出。** **50 個の Headless MCP ツール**を通じ、**GPT-6.3 Astra**（フレーム読解・3D 理解・字幕生成）、**Codex**、**Claude Code**、**DeepSeek（DSH）**、**Antigravity**、**WorkBuddy** から無限キャンバス DAG、画像・動画生成、リップシンク、FFmpeg マスタリングまで一気通貫で自動化。
- 🎬 **210+ ヒット作のワークフローをワンクリックでリミックス。** 210+ 種のショートドラマ、モーションコミック、デジタルヒューマン広告、A/B 比較テンプレートを標準搭載。キャラ・画風・ボイス・多言語吹き替えを数分で差し替え可能。
- 🌍 **1 本作って世界中で収益化：** 🎨 制作 → 🗣️ 多言語展開 → 💰 グローバル配信。**MiniMax H3**、**HappyWan**、**MAGI-2**、**Nano Banana 3** で 1/10 コストで完成させた 1 つの絵コンテから、日・英・韓・西の多言語吹き替え＆リップシンクを一括生成し、**BUMP・Million・ReelShort・DramaBox・PineDrama・Vigloo・TikTok・Instagram Reels** へ同時配信。
- 💻 **ローカルファースト＆並列制限なし。** 透過的なローカルフォルダ管理＋ネイティブ Electron デスクトップアプリ。**ログイン不要の 100% BYOK**（631+ モデル）に対応し、**[OpenDesign Go](https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=readme_ja)** での一括利用も可能です。
- 🎥 **[Seedance 2.6 が OpenTV に登場 · デスクトップ版で最大 85.7% お得に](https://open-design.ai/ja/pricing/?utm_source=github&utm_medium=referral&utm_campaign=seedance_26_launch&utm_content=readme_opentv_multimodal_ja)** — Pro 以上なら月払い・年払いともに、Seedance 2.6 での動画生成が 7 日間半額になります。OpenTV デスクトップ版の Ultra 年払い（初年度は月額 200 ドル）でマルチモーダル枠を使い切ると、720p 動画は 公式料金より最大 85.7% お得です。 [公式サイトの特典 · 年払い最大 60% オフ · DeepSeek が使える Go は初月 8 ドル](https://open-design.ai/ja/pricing/?utm_source=github&utm_medium=referral&utm_campaign=seedance_26_launch&utm_content=readme_opentv_multimodal_plans_ja)

<a id="workspace"></a>

## 🎛️ OpenTV のワークスペース

<details open>
<summary><strong>画面プレビュー（7 枚）</strong></summary>

<table width="100%">
<tr>
<td colspan="2">
<a href="docs/assets/readme/workspace.ja.webp"><img src="docs/assets/readme/workspace.ja.webp" width="100%" alt="OpenTV のキャンバス。左に人物と衣装の参考画像、中央に背景と絵コンテ、右に映像 2 カットと AI ディレクター"></a><br>
<strong>制作キャンバス</strong>（Zeno の MV テンプレート<a href="https://r.open-design.ai/files/c6ab9fc7c809b45498e7f72e23019728a1b30a0a5c95ca02a6be87ecad701044">『UnTouchable』</a>より）
</td>
</tr>
<tr>
<td colspan="2">
<a href="docs/assets/readme/studio/director-3d.ja.webp"><img src="docs/assets/readme/studio/director-3d.ja.webp" width="100%" alt="軌道ステーションのセットに登場人物 3 人を配置し、ローアングルのカメラで画面比率と焦点距離を調整"></a><br>
<strong>3D ディレクターデスク</strong>
</td>
</tr>
<tr>
<td colspan="2">
<a href="docs/assets/readme/studio/editor.ja.webp"><img src="docs/assets/readme/studio/editor.ja.webp" width="100%" alt="タイムラインでカットの順序と長さを調整し、映像をプレビュー"></a><br>
<strong>動画編集</strong>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="docs/assets/readme/studio/home.ja.webp"><img src="docs/assets/readme/studio/home.ja.webp" width="100%" alt="新規キャンバス、ローカルファイル、おすすめのテンプレートから制作を開始"></a><br>
<strong>ホーム</strong>
</td>
<td width="50%" valign="top">
<a href="docs/assets/readme/studio/adapt.ja.webp"><img src="docs/assets/readme/studio/adapt.ja.webp" width="100%" alt="動画リンク、物語、サンプル、ローカル動画からショートドラマを制作"></a><br>
<strong>ショートドラマ化</strong>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="docs/assets/readme/studio/media.ja.webp"><img src="docs/assets/readme/studio/media.ja.webp" width="100%" alt="『UnTouchable』の参考画像 8 枚と動画クリップ 2 本"></a><br>
<strong>プロジェクト素材</strong>
</td>
<td width="50%" valign="top">
<a href="docs/assets/readme/studio/export.ja.webp"><img src="docs/assets/readme/studio/export.ja.webp" width="100%" alt="映像を確認し、出力形式、解像度、フレームレートを設定"></a><br>
<strong>書き出しと共有</strong>
</td>
</tr>
</table>

</details>

<a id="quick-start"></a>

## ⚡ クイックスタート

### 1. ネイティブデスクトップアプリを起動（macOS / Windows / Linux）

ローカルエンジン内蔵、ネイティブフォルダ選択、ローカル CLI Agent 自動検出に対応。

**最新の安定版をダウンロード**

[macOS (Apple シリコン)](https://releases.open-design.ai/opentv/desktop/stable/latest/OpenTV-mac-arm64.dmg) · [macOS (Intel)](https://releases.open-design.ai/opentv/desktop/stable/latest/OpenTV-mac-x64.dmg) · [Windows (x64)](https://releases.open-design.ai/opentv/desktop/stable/latest/OpenTV-win-x64-setup.exe)

[すべてのバージョン、リリースノート、予備のダウンロード先](https://github.com/nexu-io/opentv/releases)

ソースから実行するには **Node.js `>= 22.19.0`** および **FFmpeg / FFprobe**（macOS：`brew install ffmpeg`）が必要です。

```sh
git clone https://github.com/nexu-io/opentv.git
cd opentv && npm install && npm run build
npm --prefix desktop install && npm --prefix desktop run dev
```

### 2. ローカルのコーディングエージェントを接続（BYOA）

次の 2 つのコマンドはリポジトリのルート（`desktop/` があるディレクトリ）で実行します。デスクトップアプリが起動中の場合は、ルートで別のターミナルを開いてください。別のエージェントを使う場合は `codex` を `claude`、`agy`、`cursor`、`opencode`、`workbuddy`、`dsh` などのホスト名のいずれかに置き換えます。

セットアップでは組み込みの Skill をインストールし、ローカルの MCP サーバーをテストします。`agentRegistration` が表示されたら、Studio の `/mcp-hub` でクライアントに合う設定を選ぶか、[`install.md`](install.md) に沿って通信設定を入力します。クライアント側で MCP を再読み込みし、`opentv_list_projects` を実行して接続を確認してください。

```sh
npm run setup -- --host codex
npm run mcp:check
```

接続後、そのまま Agent に指示できます：

```text
OpenTV MCP ツールと opentv://skills/short-drama を使って、9:16 サイバーパンク推理ショートドラマを作成してください。キャラクターと画風を固定し、MiniMax H3 と HappyWan で各カットを生成、Gemini TTS で吹き替え、FFmpeg で SRT 字幕付き final.mp4 を書き出してください。
```

### 3. 内蔵プロダクション Skill

[`skills/`](skills/) に収録され、5 つの MCP Resources（ライブキャンバス状態 `opentv://project/current/canvas` を含む）として公開されます：
- **`opentv-director`**（`opentv://skills/director`）：無限キャンバス DAG 設計、キャラクター固定、マルチテイク管理。
- **`opentv-short-drama`**（`opentv://skills/short-drama`）：9:16 縦型ドラマの冒頭 3 秒フック構成と 1/10 コストモデル設計。
- **`opentv-drama-adaptation`** (`opentv://skills/drama-adaptation`) — シーンの分析から脚本の翻案、演出までの手順を案内します。
- **`opentv-comic-drama`**（`opentv://skills/comic-drama`）：小説からの絵コンテ分解、キャラ三面図固定、モーションコミック合成。
- **`opentv-3d-sculta`**（`opentv://skills/sculta-3d`）：GPU 不要の純 Rust **Sculta** 3D ホワイトボックス配置と多視点レンダリング連携。

### 4. ソースから Web Studio を起動（ブラウザモード）

```sh
git clone https://github.com/nexu-io/opentv.git
cd opentv && npm install
cp .env.example .env.local   # ATLASCLOUD_API_KEY を設定（または設定画面で OpenDesign Go にログイン）
npm run build && npm start   # http://127.0.0.1:41730 を開く（開発時は npm run dev）
```

<a id="agent-wall"></a>

**22 のローカル Agent に対応（BYOA）** · [Agent を選ぶ](#choose-agent)

<p align="center"><a href="#choose-agent"><picture><source media="(max-width: 600px)" srcset="docs/assets/readme/agents/local-agents.mobile.png"><img src="docs/assets/readme/agents/local-agents.png" width="100%" alt="WorkBuddy, Codex CLI, Claude Code, OpenCode, Hermes, Antigravity, Gemini CLI, Grok Build, Kimi CLI, Cursor Agent, Qwen Code, Qoder CLI, GitHub Copilot, Pi, Kiro CLI, Kilo, Mistral Vibe, DeepSeek TUI, Reasonix, Aider, Devin, Trae CLI"></picture></a></p>

<a id="showcase"></a>

## 🎬 210+ 動画テンプレート & 実機レンダリング事例

OpenTV には **210+ 種の複製可能な動画テンプレート**（ショートドラマ・モーションコミック・AI 短編映画・MV・CM・ペット IP）、実機完成作品（[`examples/`](examples/)）、5 種の純 Rust **Sculta** 3D セット（[`examples/sets/`](examples/sets/)）、16 種の監督 Skills（[`skills/`](skills/)）が収録されています。

### 210+ 動画テンプレートからの厳選プレビュー

<table width="100%">
<tr>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/8c3542a75a1783dec0f368061b8afbf7f570b29fc28795216dbf9f47507a5f46"><img src="https://r.open-design.ai/files/e8c5fbbe69d55451be7612fe85720a49f3f14c951c27d3e69083c98e590d2948" width="100%" alt="The Peephole — サスペンス短編"></a><br>
<strong>The Peephole（猫眼）</strong> · <code>サスペンス短編</code> · by Ziv生成中<br>
<a href="https://r.open-design.ai/files/8c3542a75a1783dec0f368061b8afbf7f570b29fc28795216dbf9f47507a5f46">動画プレビューを視聴 →</a>
</td>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/6707f1b92f2212ee50d7e47e56025072c03883b6cb89d6c222130f4d04c93d67"><img src="https://r.open-design.ai/files/baf366ae853f78b336757f92bc52b043545f54a29f38a6745a135f25ad539eac" width="100%" alt="GRID — SF 短編映画"></a><br>
<strong>GRID（格子）</strong> · <code>AI 短編映画 · 01:58</code> · by 星星<br>
<a href="https://r.open-design.ai/files/6707f1b92f2212ee50d7e47e56025072c03883b6cb89d6c222130f4d04c93d67">動画プレビューを視聴 →</a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/81f69cc3cd52a7f627b2e61988265c7f66c456f5d117faa7c0cf235bafa3472d"><img src="https://r.open-design.ai/files/6480709f805f14a7c463e45cd13e91d6839f8e77fbce1c32e94d3abbacf7f0fa" width="100%" alt="換骨 — 東洋幻想アニメ"></a><br>
<strong>換骨（Bone Swap）</strong> · <code>東洋幻想アニメ · 03:31</code> · by 都都沉Doc<br>
<a href="https://r.open-design.ai/files/81f69cc3cd52a7f627b2e61988265c7f66c456f5d117faa7c0cf235bafa3472d">動画プレビューを視聴 →</a>
</td>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/c6ab9fc7c809b45498e7f72e23019728a1b30a0a5c95ca02a6be87ecad701044"><img src="https://r.open-design.ai/files/e04a75358945df118225b206ddfdc93cfb62ba872389db83accee6bf8c0073da" width="100%" alt="UnTouchable — AI MV"></a><br>
<strong>UnTouchable</strong> · <code>AI 音楽 MV · 02:38</code> · by Zeno<br>
<a href="https://r.open-design.ai/files/c6ab9fc7c809b45498e7f72e23019728a1b30a0a5c95ca02a6be87ecad701044">動画プレビューを視聴 →</a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/c922fd7c55ac96a2f454de2f7d36cd79f914e8b731f9aaf6145e6ea5bcaa78f4"><img src="https://r.open-design.ai/files/92344d8a9f44831fc68af9394cd8f155851578d2bcd34df87a4676acc25f8cbd" width="100%" alt="GAEA Ep.4 — ファンタジー大作"></a><br>
<strong>GAEA 第 4 話・昇龍</strong> · <code>ファンタジー漫劇 · 04:01</code> · by Zorq<br>
<a href="https://r.open-design.ai/files/c922fd7c55ac96a2f454de2f7d36cd79f914e8b731f9aaf6145e6ea5bcaa78f4">動画プレビューを視聴 →</a>
</td>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/e8042a0e8c948f90876cbfc0db3b30b9bcede81285fa2fe210a021d780d7b3f5"><img src="https://r.open-design.ai/files/ba9ba1735f4c75d75d7a2c46801a5b1b107d322cde3a9b13d70bff491ea81914" width="100%" alt="薄情郡主 — 時代劇ロマンス"></a><br>
<strong>薄情郡主・摂政王の計略</strong> · <code>時代劇ロマンス · 00:59</code> · by 短剧精选<br>
<a href="https://r.open-design.ai/files/e8042a0e8c948f90876cbfc0db3b30b9bcede81285fa2fe210a021d780d7b3f5">動画プレビューを視聴 →</a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/9dc8de9aab31ef5d5c06130d8016210b381207d1a964f64a804c75e91b5e3409"><img src="https://r.open-design.ai/files/d52b6c019166d8e4b9d2e1f411162cd0a772a2ccca266456bfceafa2b2b642e8" width="100%" alt="アクションカメラ TVC"></a><br>
<strong>アクションカメラ TVC</strong> · <code>商用プロダクト CM · 00:41</code> · by 小杰AIGC<br>
<a href="https://r.open-design.ai/files/9dc8de9aab31ef5d5c06130d8016210b381207d1a964f64a804c75e91b5e3409">動画プレビューを視聴 →</a>
</td>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/739583ba8cbfc2c32908bfdbe115b7eb9d9f04df9c1417d9c311e4da62c690f3"><img src="https://r.open-design.ai/files/cdacfd974fe8df8a5d52ea227b58eb378c3cdc74da76868e030b74fdc3ae29a4" width="100%" alt="茶トラ猫ドウドウの一家 — ペット IP アニメ"></a><br>
<strong>茶トラ猫ドウドウの一家</strong> · <code>癒やしペット IP アニメ</code> · by 大壮二壮动漫馆<br>
<a href="https://r.open-design.ai/files/739583ba8cbfc2c32908bfdbe115b7eb9d9f04df9c1417d9c311e4da62c690f3">動画プレビューを視聴 →</a>
</td>
</tr>
</table>

<a id="features"></a>

## ✨ 主な特徴

### 1. クローズド SaaS（LibTV / Higgsfield / OpenArt）との比較

| 比較項目 | クローズド SaaS 動画ツール | OpenTV |
| --- | --- | --- |
| **Agent 構成** | 固定の組み込みアシスタントのみ | **ネイティブ BYOA + 50 Headless MCP ツール**（GPT-6.3 Astra / Codex / Claude Code / DeepSeek DSH） |
| **並列実行** | クラウド側の厳格な直列制限 | **ローカル並列スケジューリング** + マルチプロバイダ BYOK + SHA-256 楽観ロック |
| **モデルとコスト** | 独自クレジット制（1 話 `~$15–$50+`） | **オープン BYOK**（631+ モデル）+ **OpenDesign Go** 原価直結（**`~$1.50–$3.50`/話**） |
| **統合プラン** | Agent と動画クレジットが別課金 | **ワンストップ統合**：デスクトップ `cc-switch` 連携（予定）で Agent と動画を 1 プランでカバー |
| **キャンバス & LLM** | 固定 Web フロー | **単ノード微調整 + Agent DAG** + 高度 LLM/VLM ノード（絵コンテ分解・フレーム読解・字幕化） |
| **資産主権 & 公開** | クラウド専有・クローズド | **ローカルフォルダ保存** + `.opentv.zip` + **FFmpeg** + **Apache-2.0 オープンソース** |

<a id="model-wall"></a> <a id="cost-models"></a>

### 2. フルスタック 1/10 コスト・マルチモーダルモデル（BYOK + OpenDesign Go）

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

| レイヤー | 1/10 コスト主力 | フラグシップ / 専門モデル |
| --- | --- | --- |
| **脚本・演出・映像理解** | `DeepSeek V4.1 Flash`（`$0.14/1M`）、`MiMo V2.6` | `GPT-6.3 Astra`（フレーム読解 / 3D / 字幕）、`Claude`、`Gemini` |
| **キーフレーム・コミック** | `GPT Image 2.5 Flare`（`$0.003/枚`）、`Nano Banana 3`（`$0.017/枚`） | `GPT Image 2.6`、`Seedream 5.5`、`FLUX`、`Image Upscaler` |
| **動画生成・演技** | `MiniMax H3 Dev`（`$0.015/s`）、`HappyWan`（`$0.045/s`） | `MAGI-2`（`$0.08/s`）、`Kling 4.5`、`Seedance 2.5`、`Veo` |
| **リップシンク・延長・超解像** | `VEED Lip-Sync`（`$0.013`）、`Video Upscaler`（`$0.018`） | `Sync Lip-Sync v3`、`H3 Ref2V`、`HappyWan Extend` |
| **音声・マスタリング** | `Gemini 2.5 Flash TTS`（`$0.004`）、ローカル **FFmpeg**（`$0`） | `ElevenLabs v3`、`BytePlus Speech`、`Suno`、3D プリビズ（予定） |

#### 10 倍コスト削減比較

| プラットフォーム / 構成 | 代表モデル | 秒単価目安 | 60 秒エピソード予算 |
| --- | --- | --- | --- |
| **海外クラウドフラグシップ**（参考） | Artlist / Runway | `~$0.37 – $0.50/s` | `$25 – $50+` |
| **クローズドキャンバス**（参考） | Higgsfield / OpenArt / LibTV | `~$0.12 – $0.265/s` | `$15 – $25+` |
| **フラグシップ API 基準** | `bytedance/seedance-2.5` | `$0.125/s` | `~$8.50` |
| **OpenTV 標準構成** | `happywan` · `magi-2` | **`$0.045 – $0.080/s`** | **`~$3.00 – $5.10`** |
| **OpenTV 1/10 コスト構成** | `minimax/h3-developer` · `nano-banana-3` | **`$0.015/s` · `$0.017/枚`** | **`~$1.50 – $3.50`** |
| **OpenTV ローカル H3**（ロードマップ） | デスクトップ内蔵ローカル MiniMax H3 | **`$0/s`** | **`$0` 推論費** |

### 3. 自動化された映像制作ループ

1. **自動脚本分解 & キャスティング**：小説やプロットからキャラ・背景・小道具を抽出しボイスを割り当て。
2. **キャラクター & 画風ロック**：固定したビジュアル特徴と参照フレームを下流の全画像・`Ref2V` 動画ノードへ自動注入。
3. **同カット A/B 比較 & テイク履歴**：複数モデルを並列比較し、履歴の切り替えや実行中ジョブの中断が可能。
4. **ストーリーボード & マルチトラック**：カット単位で台詞・音声を編集し、映像・TTS・BGM/SFX を同期。
5. **ローカル FFmpeg 書き出し**：`9:16` / `16:9` `1080p` 正規化、音声ミックス、SRT 字幕埋め込みを一括完了。

<a id="publish-monetize"></a> <a id="roadmap"></a>

## 🚀 1 本作って世界中で収益化

脚本と絵コンテ制作は一度だけ。OpenTV で多言語吹き替え・リップシンク・字幕を一括展開し、世界の高収益ショートドラマ＆広告市場へ同時配信して、最初の **10 万ドル級ヒット作** を実現しましょう：

### グローバル高収益プラットフォーム一覧

| 地域・市場 | 主要プラットフォーム | 収益モデル & 海外展開 |
| --- | --- | --- |
| **🇯🇵 日本** | **NetShort**、**DramaBox**、**BUMP**、**Million（ミリオン）** | **高 ARPU 課金・サブスク市場**：アニメ／モーションコミック＆縦型ドラマ |
| **🇰🇷 韓国** | **NetShort**、**DramaBox**、**DramaWave**、**Vigloo** | **高単価ドラマ市場**：サスペンス・ロマンス縦型劇の韓国語ローカライズ |
| **🇺🇸 米国（世界最大 IAP 市場）** | **ReelShort**、**DramaBox**、**PineDrama** | **世界最大のアプリ内課金市場**：英語吹き替え＋SRT で高単価ユーザーへ直結 |
| **🇬🇧🇨🇦🇦🇺🇪🇺 欧米・豪州** | **ReelShort**、**DramaBox**、**FlickReels** | **単一キャンバスで多言語展開**：再撮影ゼロで英・仏・独・西語へ同時配信 |
| **🇨🇳 中国本土** | **紅果短劇（Hongguo）**、**Douyin**、**Kuaishou**、**Xiaohongshu**、**Bilibili** | **広告レベニューシェア＋有料配信**：9:16 連続ショートドラマ＆長編漫劇 |
| **🇮🇩🇮🇳 東南アジア・インド** | **Melolo**、**PineDrama**、**FreeReels**、**Story TV**、**QuickTV**、**Kuku TV** | **急成長市場への大量展開**：1/10 コストで多言語量産し高成長トラフィックを獲得 |
| **🌍 SNS & 獲得広告** | **Instagram Reels**、**TikTok**、**YouTube Shorts**、**Meta / AppLovin** | **獲得広告・コマース収益**：冒頭 3 秒 UGC 広告＋**OpenTV × OpenGame** 連携 |

### 対応状況とロードマップ

| 領域 | 現在対応済み | ロードマップ（開発中） |
| --- | --- | --- |
| **100+ ヒットテンプレート** | 標準 4 テンプレート + 任意キャンバス保存 + `.opentv.zip` | **TOP 100 ショートドラマ・連続漫劇・広告テンプレート**（BUMP / ReelShort / DramaBox 準拠） |
| **ワン・プラン Agent 連携** | OpenDesign Go ログイン + `npm run setup` + 50 MCP ツール | **デスクトップ `cc-switch` 同期**（Codex / Claude / Antigravity / Hermes / OpenCode）+ **DSH / WorkBuddy / ChatGPT** |
| **高度 VLM & 3D プリビズ** | `text` / `script` / `director` LLM ノード | **GPT-6.3 Astra 映像フレーム読解＆自動字幕** + **Blender / 純 Rust 3D (`Sculta`)** 白箱プリビズ連携 |
| **ローカル `$0/s` GPU 推論** | デュアルゲートウェイ（OpenDesign Go + BYOK）+ Electron | **デスクトップワンクリック MiniMax H3 / ComfyUI ローカル導入**（API 費ゼロで無制限生成） |
| **プラグイン & Skill 市場** | 内蔵 3 Skill + MCP Resources | **Feishu / Notion / 小説プラットフォーム連携プラグイン** + **Skill マーケットプレイス** |
| **広告連携 & Video Arena** | リップシンク広告テンプレート + 同カット A/B 分岐 | **OpenTV × [OpenGame](https://github.com/nexu-io/opengame)** 動画広告＋プレイアブル広告連携 & **リアルタイム Video Arena** |

<a id="technical-guide"></a>

## 🛠️ Headless MCP 設定と 50 ツール

<a id="agent-setup"></a> <a id="choose-agent"></a>

### ローカル Agent を接続（QR 不要 · 専用 `/mcp-hub` 画面）

Stdio（`~/.opentv/run-mcp.mjs`）および Streamable HTTP（`http://127.0.0.1:41730/mcp`）に対応。`npm run setup -- --host codex` または `/mcp-hub` からワンクリック設定できます：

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

- <a id="codex-setup"></a>**Codex CLI**：`npm run setup -- --host codex`
- <a id="claude-setup"></a>**Claude Code**：`npm run setup -- --host claude` 実行後、`/mcp` で確認
- <a id="antigravity-setup"></a>**Antigravity**：`npm run setup -- --host agy`
- <a id="deepseek-setup"></a>**DeepSeek（DSH）** — `npm run setup -- --host dsh`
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

### 50 個の Headless MCP ツール

| グループ | ツール | 用途 |
| --- | --- | --- |
| **アカウント（2）** | `opentv_account_login`, `opentv_account_status` | ブラウザでの OpenDesign ログインと API キー状態確認 |
| **短編ドラマの翻案 (6)** | `opentv_analyze_reference`, `opentv_adapt_analyze`, `opentv_adapt_list_sources`, `opentv_adapt_get_source`, `opentv_adapt_draft_script`, `opentv_adapt_build_workflow` | 参考映像の分析、素材の検索、脚本の下書き、編集可能なワークフローの作成 |
| **インタラクティブ作品（8）** | `opentv_interactive_list`, `opentv_interactive_get`, `opentv_interactive_create`, `opentv_interactive_import_canvas`, `opentv_interactive_save`, `opentv_interactive_validate`, `opentv_interactive_simulate`, `opentv_interactive_export` | インタラクティブ作品の制作、検証、シミュレーション、書き出し |
| **プロジェクト・診断（7）** | `opentv_doctor`, `opentv_list_projects`, `opentv_create_project`, `opentv_open_project`, `opentv_open_preview`, `opentv_list_canvases`, `opentv_create_canvas` | 環境・FFmpeg 診断、プロジェクト、プレビュー・キャンバスタブ管理 |
| **キャンバス構成（8）** | `opentv_get_canvas`, `opentv_get_node`, `opentv_add_node`, `opentv_update_node`, `opentv_delete_node`, `opentv_connect_nodes`, `opentv_disconnect_nodes`, `opentv_batch_build_workflow` | ノード操作、テイク切替、DAG 一括構築＆楽観ロック |
| **素材・検査（4）** | `opentv_list_assets`, `opentv_import_asset`, `opentv_extract_entities`, `opentv_inspect_media` | ローカル素材取込、キャラ・音声抽出、FFprobe 検証 |
| **実行・モデル（7）** | `opentv_validate_canvas`, `opentv_run_node`, `opentv_run_workflow`, `opentv_get_job`, `opentv_list_jobs`, `opentv_cancel_job`, `opentv_list_models` | 事前検証、単カット／全工程実行、ジョブ管理、631+ モデル検索 |
| **3D 空間配置・Local H3（4）** | `opentv_build_3d_sculta`, `opentv_render_3d_views`, `opentv_stage_update`, `opentv_local_h3_status` | Rust Sculta `.glb` 生成、多視点レンダリング、`stage3d` カメラ更新、Local H3 GPU 確認 |
| **書き出し・テンプレート（4）** | `opentv_stitch_video`, `opentv_export_project`, `opentv_list_templates`, `opentv_instantiate_template` | FFmpeg 結合・SRT 埋込、`.opentv.zip`、テンプレート展開 |

<a id="community"></a>

## 🤝 OpenTV を一緒に育てましょう

ショートドラマ／広告テンプレート（[`server/projects/templates.ts`](server/projects/templates.ts)）、演出 Skill（[`skills/`](skills/)）、ローカル GPU／BYOK アダプタ（[`server/providers/`](server/providers/)）などのコントリビューションを歓迎します。

[Issue を投稿](https://github.com/nexu-io/opentv/issues) · [Discord](https://discord.com/invite/M7NnHS9gNa) · [@OpenDesignHQ](https://x.com/OpenDesignHQ) · [@OpenDesignDevs](https://x.com/OpenDesignDevs)

**OpenDesign オープンソースファミリー：** [OpenDesign](https://github.com/nexu-io/open-design) · [OpenMotion](https://github.com/nexu-io/openmotion) · [OpenGame](https://github.com/nexu-io/opengame) · **OpenTV**

<a id="acknowledgements"></a>

## 🙏 謝辞

| プロジェクト | ライセンス | 役割 |
| --- | --- | --- |
| **[OpenDesign](https://github.com/nexu-io/open-design)** &amp; **[OpenGame](https://github.com/nexu-io/opengame)** | Apache-2.0 | 共通モデルゲートウェイ、Electron Sidecar、BYOA・MCP 基盤 |
| **[React Flow (`@xyflow/react`)](https://github.com/xyflow/xyflow)** · **[MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk)** · **[FFmpeg](https://ffmpeg.org/)** | MIT / LGPL | 無限キャンバスエンジン、22 Agent 連携、ローカル動画マスタリング |
| **[Toonflow-app](https://github.com/HBAI-Ltd/Toonflow-app)** · **[WaooWaoo](https://github.com/waooAI/waoowaoo)** · **[BeefTV](https://github.com/glanderness/BeefTV)** · **[Nomi](https://github.com/aqm857886159/Nomi)** · **[open-ai-canvas](https://github.com/ddcat-ai/open-ai-canvas)** · **[infinite-canvas](https://github.com/basketikun/infinite-canvas)** · **[video-canvas](https://github.com/zaylora/video-canvas)** | コミュニティ参考 | ショートドラマ／漫劇パイプライン、無限キャンバス UX の着想（[`docs/REFERENCES.md`](docs/REFERENCES.md)） |
| **コミュニティテンプレート制作者** | 原著作者に帰属 | テンプレートカタログ収録作品の原著作者・スタジオ・チャンネル一覧および修正／削除依頼（[`docs/TEMPLATE_CREDITS.md`](docs/TEMPLATE_CREDITS.md)） |

## コントリビューター

<a href="https://github.com/nexu-io/opentv/graphs/contributors">
  <img src="https://raw.githubusercontent.com/nexu-io/opentv/readme-contributors/contributors.svg" alt="OpenTV Contributors" />
</a>

## Star History

<a href="https://www.star-history.com/#nexu-io/opentv&amp;Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=nexu-io%2Fopentv&amp;type=Date&amp;theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=nexu-io%2Fopentv&amp;type=Date" />
    <img alt="OpenTV Star History" src="https://api.star-history.com/svg?repos=nexu-io%2Fopentv&amp;type=Date" />
  </picture>
</a>

## ライセンス

[Apache-2.0](LICENSE) · [NOTICE](NOTICE)
