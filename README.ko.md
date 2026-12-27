<p align="center"><img src="docs/assets/readme/opentv-wordmark.svg" width="270" alt="OpenTV"></p>

<p align="center"><strong>🎬 Higgsfield &amp; LibTV 오픈소스 대안 —— 💸 AI 영상 제작 비용을 1/10로 절감, 🚀 100만 조회수 바이럴과 10만 달러급 숏드라마 제작</strong></p>

<p align="center">
  <img src="docs/assets/readme/opentv-hero.ko.webp" width="100%" alt="OpenTV —— Higgsfield & LibTV 오픈소스 대안. 22개 로컬 AI 에이전트와 1/10 비용 멀티모달 모델로 9:16 숏드라마·모션 코믹·AI 영화를 제작하세요.">
</p>

<p align="center">
  <a href="package.json"><img src="docs/assets/readme/badges/node.svg" alt="Node.js 22.19+"></a>
  <a href="LICENSE"><img src="docs/assets/readme/badges/license.ko.svg" alt="Apache 2.0 라이선스"></a>
  <a href="https://github.com/nexu-io/open-design"><img src="docs/assets/readme/badges/built-by-opendesign.ko.svg" alt="OpenDesign 제작"></a>
</p>

<p align="center">
  <a href="https://go.open-design.ai/?utm_source=github&amp;utm_medium=referral&amp;utm_campaign=opentv&amp;utm_content=readme_ko"><img src="docs/assets/readme/badges/opendesign-go.svg" alt="OpenDesign Go" /></a>
  <a href="https://discord.com/invite/M7NnHS9gNa"><img src="docs/assets/readme/badges/discord.svg" alt="OpenTV Discord" /></a>
  <a href="https://x.com/OpenDesignHQ"><img src="docs/assets/readme/badges/x-opendesignhq.svg" alt="@OpenDesignHQ" /></a>
  <a href="https://x.com/OpenDesignDevs"><img src="docs/assets/readme/badges/x-opendesigndevs.svg" alt="@OpenDesignDevs" /></a>
  <a href="https://www.youtube.com/channel/UChtshixMhvtgBWzoD9R_Qfg"><img src="docs/assets/readme/badges/youtube.svg" alt="OpenDesign YouTube" /></a>
</p>

<p align="center"><a href="#workspace">작업 화면</a> · <a href="#quick-start">빠른 시작</a> · <a href="#agent-wall">지원 에이전트</a> · <a href="#showcase">제작 사례</a> · <a href="#features">핵심 기능</a> · <a href="#publish-monetize">글로벌 플랫폼 &amp; 로드맵</a> · <a href="#technical-guide">MCP 설정</a> · <a href="#community">커뮤니티</a></p>

<div align="center">

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · **한국어** · [Bahasa Indonesia](README.id.md) · [ภาษาไทย](README.th.md) · [Türkçe](README.tr.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Português (Brasil)](README.pt-BR.md)

</div>

# 📺 OpenTV 소개

✨ OpenTV는 **오픈소스·로컬 퍼스트 Higgsfield & LibTV 대안**이자, **ReelShort·DramaBox·PineDrama·DramaWave·Vigloo·NetShort** 같은 글로벌 숏드라마와 모션 코믹을 **💸 1/10 비용으로 제작하고 바로 감상할 수 있는** 올인원 AI 영상 스튜디오입니다.

- 🤖 **네이티브 BYOA: 내 코딩 에이전트로 숏드라마 전편 연출.** **50개 Headless MCP 도구**를 통해 **GPT-6.3 Astra**(프레임 분석·3D 이해·자막 추출), **Codex**, **Claude Code**, **DeepSeek(DSH)**, **Antigravity**, **WorkBuddy**가 무한 캔버스 DAG, 이미지·영상 생성, 립싱크, FFmpeg 마스터링까지 직접 실행합니다.
- 🎬 **210+ 원클릭 리믹스 숏드라마 워크플로우.** 210+개 숏드라마, 모션 코믹, 디지털 휴먼 광고, A/B 비교 템플릿 기본 내장. 캐릭터·화풍·성우·다국어 더빙을 몇 분 만에 교체할 수 있습니다.
- 🌍 **숏드라마 한 편으로 글로벌 수익화:** 🎨 제작 → 🗣️ 다국어 현지화 → 💰 글로벌 배포. **MiniMax H3**, **HappyWan**, **MAGI-2**, **Nano Banana 3**로 1/10 비용에 완성한 하나의 스토리보드에서 한·영·일·스페인어 더빙과 립싱크·자막을 원클릭 생성해 **Vigloo·DramaWave·ReelShort·DramaBox·PineDrama·BUMP·TikTok·Instagram Reels**에 동시 출시합니다.
- 💻 **로컬 퍼스트 & 무제한 병렬 처리.** 투명한 로컬 폴더 저장 + 네이티브 Electron 데스크톱 앱. **로그인 없는 100% BYOK**(631+ 모델) 또는 **[OpenDesign Go](https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=readme_ko)** 통합 구독으로 바로 시작할 수 있습니다.
- 🎥 **[OpenTV에서 Seedance 2.6 첫 공개 · 데스크톱에서 최대 85.7% 절약](https://open-design.ai/ko/pricing/?utm_source=github&utm_medium=referral&utm_campaign=seedance_26_launch&utm_content=readme_opentv_multimodal_ko)** — 월간·연간 Pro 이상 회원은 7일간 Seedance 2.6 동영상을 반값에 생성할 수 있습니다. OpenTV 데스크톱의 Ultra 연간 요금제(첫해 월 200달러)에서 멀티모달 크레딧을 모두 사용하면 720p 동영상은 공식 요금보다 최대 85.7% 저렴합니다. [웹 혜택 · 연간 결제 시 최대 60% 할인 · DeepSeek을 지원하는 Go 첫 달 8달러](https://open-design.ai/ko/pricing/?utm_source=github&utm_medium=referral&utm_campaign=seedance_26_launch&utm_content=readme_opentv_multimodal_plans_ko)

<a id="workspace"></a>

## 🎛️ OpenTV 작업 화면

<details open>
<summary><strong>화면 미리보기 (7장)</strong></summary>

<table width="100%">
<tr>
<td colspan="2">
<a href="docs/assets/readme/workspace.ko.webp"><img src="docs/assets/readme/workspace.ko.webp" width="100%" alt="OpenTV 캔버스 왼쪽의 인물과 의상 참고 이미지, 가운데의 배경과 스토리보드, 오른쪽의 영상 두 장면과 AI 감독 패널"></a><br>
<strong>작업 캔버스</strong> (Zeno의 MV 템플릿 <a href="https://r.open-design.ai/files/c6ab9fc7c809b45498e7f72e23019728a1b30a0a5c95ca02a6be87ecad701044">〈UnTouchable〉</a> 중 일부)
</td>
</tr>
<tr>
<td colspan="2">
<a href="docs/assets/readme/studio/director-3d.ko.webp"><img src="docs/assets/readme/studio/director-3d.ko.webp" width="100%" alt="궤도 정거장 세트에 세 인물을 배치하고 로우 앵글 카메라의 화면 비율과 초점 거리 조정"></a><br>
<strong>3D 디렉터 데스크</strong>
</td>
</tr>
<tr>
<td colspan="2">
<a href="docs/assets/readme/studio/editor.ko.webp"><img src="docs/assets/readme/studio/editor.ko.webp" width="100%" alt="타임라인에서 장면 순서와 길이를 조정하고 편집 결과 미리 보기"></a><br>
<strong>동영상 편집</strong>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="docs/assets/readme/studio/home.ko.webp"><img src="docs/assets/readme/studio/home.ko.webp" width="100%" alt="새 캔버스, 로컬 파일 또는 추천 템플릿으로 작업 시작"></a><br>
<strong>홈</strong>
</td>
<td width="50%" valign="top">
<a href="docs/assets/readme/studio/adapt.ko.webp"><img src="docs/assets/readme/studio/adapt.ko.webp" width="100%" alt="동영상 링크, 이야기, 샘플 또는 로컬 동영상으로 숏드라마 제작"></a><br>
<strong>숏드라마 각색</strong>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="docs/assets/readme/studio/media.ko.webp"><img src="docs/assets/readme/studio/media.ko.webp" width="100%" alt="〈UnTouchable〉의 참고 이미지 8장과 동영상 클립 2개"></a><br>
<strong>프로젝트 미디어</strong>
</td>
<td width="50%" valign="top">
<a href="docs/assets/readme/studio/export.ko.webp"><img src="docs/assets/readme/studio/export.ko.webp" width="100%" alt="영상을 미리 보고 파일 형식, 해상도, 프레임 속도 설정"></a><br>
<strong>내보내기 및 공유</strong>
</td>
</tr>
</table>

</details>

<a id="quick-start"></a>

## ⚡ 빠른 시작

### 1. 네이티브 데스크톱 앱 실행 (macOS / Windows / Linux)

로컬 엔진 내장, 네이티브 폴더 선택, 로컬 CLI 에이전트 자동 감지를 지원합니다.

**최신 안정 버전 다운로드**

[macOS (Apple Silicon)](https://releases.open-design.ai/opentv/desktop/stable/latest/OpenTV-mac-arm64.dmg) · [macOS (Intel)](https://releases.open-design.ai/opentv/desktop/stable/latest/OpenTV-mac-x64.dmg) · [Windows (x64)](https://releases.open-design.ai/opentv/desktop/stable/latest/OpenTV-win-x64-setup.exe)

[모든 버전, 릴리스 노트 및 대체 다운로드](https://github.com/nexu-io/opentv/releases)

소스에서 실행하려면 **Node.js `>= 22.19.0`** 및 **FFmpeg / FFprobe** (macOS: `brew install ffmpeg`)가 필요합니다.

```sh
git clone https://github.com/nexu-io/opentv.git
cd opentv && npm install && npm run build
npm --prefix desktop install && npm --prefix desktop run dev
```

### 2. 로컬 코딩 에이전트 연결 (BYOA)

저장소 루트(`desktop/` 폴더가 있는 디렉터리)에서 다음 두 명령을 실행하세요. 데스크톱 앱이 실행 중이면 루트에서 새 터미널을 여세요. 다른 에이전트를 사용하려면 `codex`를 `claude`, `agy`, `cursor`, `opencode`, `workbuddy`, `dsh` 등의 호스트 이름 중 하나로 바꾸세요.

설치 명령은 내장 Skill을 설치하고 로컬 MCP 서버를 테스트합니다. `agentRegistration`이 표시되면 Studio의 `/mcp-hub`에서 해당 클라이언트의 설정을 선택하거나 [`install.md`](install.md)에 따라 전송 설정을 입력하세요. 클라이언트에서 MCP를 새로 고친 후 `opentv_list_projects`를 실행해 연결을 확인하세요.

```sh
npm run setup -- --host codex
npm run mcp:check
```

연결 후 에이전트에게 바로 지시해 보세요:

```text
OpenTV MCP 도구와 opentv://skills/short-drama를 사용해 9:16 사이버펑크 미스터리 숏드라마를 만들어 주세요. 캐릭터와 화풍을 고정하고 MiniMax H3와 HappyWan으로 샷을 렌더링한 뒤, Gemini TTS 더빙과 SRT 자막을 합쳐 final.mp4를 출력해 주세요.
```

### 3. 기본 제공 프로덕션 Skill

[`skills/`](skills/)에 포함되어 있으며 5개 MCP Resources(실시간 캔버스 상태 `opentv://project/current/canvas` 포함)로도 노출됩니다:
- **`opentv-director`** (`opentv://skills/director`): 무한 캔버스 DAG 설계, 캐릭터 일관성 잠금, 멀티 테이크 관리.
- **`opentv-short-drama`** (`opentv://skills/short-drama`): 9:16 세로형 숏드라마 3초 후킹 구성과 1/10 비용 모델 라우팅.
- **`opentv-drama-adaptation`** (`opentv://skills/drama-adaptation`) — 장면 분석부터 대본 각색과 연출까지 단계별로 안내합니다.
- **`opentv-comic-drama`** (`opentv://skills/comic-drama`): 소설 스토리보드 분할, 캐릭터 시트 고정, 모션 코믹 합성.
- **`opentv-3d-sculta`** (`opentv://skills/sculta-3d`): GPU 불필요 순수 Rust **Sculta** 3D 화이트박스 블로킹 및 다각도 렌더링 연동.

### 4. 소스에서 Web Studio 실행 (브라우저 모드)

```sh
git clone https://github.com/nexu-io/opentv.git
cd opentv && npm install
cp .env.example .env.local   # ATLASCLOUD_API_KEY 입력 (또는 설정에서 OpenDesign Go 로그인)
npm run build && npm start   # http://127.0.0.1:41730 접속 (개발 모드는 npm run dev)
```

<a id="agent-wall"></a>

**22개 로컬 에이전트 지원 (BYOA)** · [에이전트 선택](#choose-agent)

<p align="center"><a href="#choose-agent"><picture><source media="(max-width: 600px)" srcset="docs/assets/readme/agents/local-agents.mobile.png"><img src="docs/assets/readme/agents/local-agents.png" width="100%" alt="WorkBuddy, Codex CLI, Claude Code, OpenCode, Hermes, Antigravity, Gemini CLI, Grok Build, Kimi CLI, Cursor Agent, Qwen Code, Qoder CLI, GitHub Copilot, Pi, Kiro CLI, Kilo, Mistral Vibe, DeepSeek TUI, Reasonix, Aider, Devin, Trae CLI"></picture></a></p>

<a id="showcase"></a>

## 🎬 210+ 리믹스 영상 템플릿 & 실제 렌더링 사례

OpenTV는 **210+개 원클릭 리믹스 영상 템플릿**(숏드라마·모션 코믹·AI 단편 영화·뮤직비디오·상업 TVC·펫 IP), 실제 완성본([`examples/`](examples/)), 순수 Rust **Sculta** 3D 세트 5종([`examples/sets/`](examples/sets/)), 16종 내장 디렉터 Skills([`skills/`](skills/))를 제공합니다.

### 210+ 영상 템플릿 엄선 미리보기

<table width="100%">
<tr>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/8c3542a75a1783dec0f368061b8afbf7f570b29fc28795216dbf9f47507a5f46"><img src="https://r.open-design.ai/files/e8c5fbbe69d55451be7612fe85720a49f3f14c951c27d3e69083c98e590d2948" width="100%" alt="The Peephole — 서스펜스 반전 숏드라마"></a><br>
<strong>The Peephole (고양이 눈)</strong> · <code>반전 서스펜스 숏드라마</code> · by Ziv生成中<br>
<a href="https://r.open-design.ai/files/8c3542a75a1783dec0f368061b8afbf7f570b29fc28795216dbf9f47507a5f46">영상 미리보기 보기 →</a>
</td>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/6707f1b92f2212ee50d7e47e56025072c03883b6cb89d6c222130f4d04c93d67"><img src="https://r.open-design.ai/files/baf366ae853f78b336757f92bc52b043545f54a29f38a6745a135f25ad539eac" width="100%" alt="GRID — SF AI 단편 영화"></a><br>
<strong>GRID (격자)</strong> · <code>AI 단편 영화 · 01:58</code> · by 星星<br>
<a href="https://r.open-design.ai/files/6707f1b92f2212ee50d7e47e56025072c03883b6cb89d6c222130f4d04c93d67">영상 미리보기 보기 →</a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/81f69cc3cd52a7f627b2e61988265c7f66c456f5d117faa7c0cf235bafa3472d"><img src="https://r.open-design.ai/files/6480709f805f14a7c463e45cd13e91d6839f8e77fbce1c32e94d3abbacf7f0fa" width="100%" alt="환골 — 동양 기담 애니메이션"></a><br>
<strong>환골 (Bone Swap)</strong> · <code>동양 기담 애니메이션 · 03:31</code> · by 都都沉Doc<br>
<a href="https://r.open-design.ai/files/81f69cc3cd52a7f627b2e61988265c7f66c456f5d117faa7c0cf235bafa3472d">영상 미리보기 보기 →</a>
</td>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/c6ab9fc7c809b45498e7f72e23019728a1b30a0a5c95ca02a6be87ecad701044"><img src="https://r.open-design.ai/files/e04a75358945df118225b206ddfdc93cfb62ba872389db83accee6bf8c0073da" width="100%" alt="UnTouchable — AI 뮤직비디오"></a><br>
<strong>UnTouchable</strong> · <code>AI 뮤직비디오 · 02:38</code> · by Zeno<br>
<a href="https://r.open-design.ai/files/c6ab9fc7c809b45498e7f72e23019728a1b30a0a5c95ca02a6be87ecad701044">영상 미리보기 보기 →</a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/c922fd7c55ac96a2f454de2f7d36cd79f914e8b731f9aaf6145e6ea5bcaa78f4"><img src="https://r.open-design.ai/files/92344d8a9f44831fc68af9394cd8f155851578d2bcd34df87a4676acc25f8cbd" width="100%" alt="GAEA Ep.4 — 에픽 판타지 모션 코믹"></a><br>
<strong>GAEA 4화 · 승룡</strong> · <code>에픽 판타지 코믹 · 04:01</code> · by Zorq<br>
<a href="https://r.open-design.ai/files/c922fd7c55ac96a2f454de2f7d36cd79f914e8b731f9aaf6145e6ea5bcaa78f4">영상 미리보기 보기 →</a>
</td>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/e8042a0e8c948f90876cbfc0db3b30b9bcede81285fa2fe210a021d780d7b3f5"><img src="https://r.open-design.ai/files/ba9ba1735f4c75d75d7a2c46801a5b1b107d322cde3a9b13d70bff491ea81914" width="100%" alt="박정 군주 — 사극 로맨스"></a><br>
<strong>박정 군주 · 섭정왕의 계략</strong> · <code>사극 로맨스 · 00:59</code> · by 短剧精选<br>
<a href="https://r.open-design.ai/files/e8042a0e8c948f90876cbfc0db3b30b9bcede81285fa2fe210a021d780d7b3f5">영상 미리보기 보기 →</a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/9dc8de9aab31ef5d5c06130d8016210b381207d1a964f64a804c75e91b5e3409"><img src="https://r.open-design.ai/files/d52b6c019166d8e4b9d2e1f411162cd0a772a2ccca266456bfceafa2b2b642e8" width="100%" alt="액션 카메라 TVC 광고"></a><br>
<strong>액션 카메라 TVC</strong> · <code>상업 제품 광고 · 00:41</code> · by 小杰AIGC<br>
<a href="https://r.open-design.ai/files/9dc8de9aab31ef5d5c06130d8016210b381207d1a964f64a804c75e91b5e3409">영상 미리보기 보기 →</a>
</td>
<td width="50%" valign="top">
<a href="https://r.open-design.ai/files/739583ba8cbfc2c32908bfdbe115b7eb9d9f04df9c1417d9c311e4da62c690f3"><img src="https://r.open-design.ai/files/cdacfd974fe8df8a5d52ea227b58eb378c3cdc74da76868e030b74fdc3ae29a4" width="100%" alt="치즈냥 두두네 가족 — 힐링 펫 IP 애니메이션"></a><br>
<strong>치즈냥 두두네 가족</strong> · <code>힐링 펫 IP 시리즈</code> · by 大壮二壮动漫馆<br>
<a href="https://r.open-design.ai/files/739583ba8cbfc2c32908bfdbe115b7eb9d9f04df9c1417d9c311e4da62c690f3">영상 미리보기 보기 →</a>
</td>
</tr>
</table>

<a id="features"></a>

## ✨ 핵심 기능

### 1. 클로즈드 SaaS (LibTV / Higgsfield / OpenArt) 비교

| 비교 항목 | 클로즈드 SaaS 스튜디오 | OpenTV |
| --- | --- | --- |
| **에이전트 아키텍처** | 폐쇄형 내장 어시스턴트 | **네이티브 BYOA + 50 Headless MCP 도구** (GPT-6.3 Astra / Codex / Claude Code / DeepSeek DSH) |
| **동시성 및 배치 생성** | 엄격한 단일 작업 대기열 | **로컬 병렬 스케줄링** + 멀티 프로바이더 BYOK + SHA-256 낙관적 락 |
| **모델 & 제작 단가** | 자체 크레딧 과금 (편당 `~$15–$50+`) | **오픈 BYOK** (631+ 모델) + **OpenDesign Go** 원가 직결 (**편당 `~$1.50–$3.50`**) |
| **통합 플랜** | 코딩 에이전트와 영상 크레딧 별도 결제 | **원플랜 동기화**: 데스크톱 `cc-switch` 연동(예정)으로 에이전트+영상 통합 이용 |
| **캔버스 & LLM 노드** | 고정 웹 워크플로우 | **단일 노드 정밀 제어 + Agent DAG** + 고급 LLM/VLM 노드(분할·프레임 분석·자막) |
| **소유권 & 오픈소스** | 클라우드 종속·비공개 | **로컬 폴더 저장** + `.opentv.zip` + **FFmpeg** + **Apache-2.0 오픈소스** |

<a id="model-wall"></a> <a id="cost-models"></a>

### 2. 풀스택 1/10 비용 멀티모달 모델 월 (BYOK + OpenDesign Go)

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

| 레이어 | 1/10 비용 주력 모델 | 플래그십 / 특화 모델 |
| --- | --- | --- |
| **대본·연출·영상 이해** | `DeepSeek V4.1 Flash` (`$0.14/1M`), `MiMo V2.6` | `GPT-6.3 Astra` (프레임 분석 / 3D / 자막), `Claude`, `Gemini` |
| **키프레임·코믹 컷** | `GPT Image 2.5 Flare` (`$0.003/장`), `Nano Banana 3` (`$0.017/장`) | `GPT Image 2.6`, `Seedream 5.5`, `FLUX`, `Image Upscaler` |
| **영상 생성·연기** | `MiniMax H3 Dev` (`$0.015/s`), `HappyWan` (`$0.045/s`) | `MAGI-2` (`$0.08/s`), `Kling 4.5`, `Seedance 2.5`, `Veo` |
| **립싱크·연장·업스케일** | `VEED Lip-Sync` (`$0.013`), `Video Upscaler` (`$0.018`) | `Sync Lip-Sync v3`, `H3 Ref2V`, `HappyWan Extend` |
| **음성·마스터링** | `Gemini 2.5 Flash TTS` (`$0.004`), 로컬 **FFmpeg** (`$0`) | `ElevenLabs v3`, `BytePlus Speech`, `Suno`, 3D 프리비즈 (로드맵) |

#### 10배 비용 절감 비교

| 플랫폼 / 구성 | 대표 모델 | 초당 참고 단가 | 60초 에피소드 예산 |
| --- | --- | --- | --- |
| **글로벌 클라우드 플래그십** (참고) | Artlist / Runway | `~$0.37 – $0.50/s` | `$25 – $50+` |
| **클로즈드 캔버스 플랫폼** (참고) | Higgsfield / OpenArt / LibTV | `~$0.12 – $0.265/s` | `$15 – $25+` |
| **플래그십 API 기준** | `bytedance/seedance-2.5` | `$0.125/s` | `~$8.50` |
| **OpenTV 표준 조합** | `happywan` · `magi-2` | **`$0.045 – $0.080/s`** | **`~$3.00 – $5.10`** |
| **OpenTV 1/10 비용 조합** | `minimax/h3-developer` · `nano-banana-3` | **`$0.015/s` · `$0.017/장`** | **`~$1.50 – $3.50`** |
| **OpenTV 로컬 H3** (로드맵) | 데스크톱 원클릭 로컬 MiniMax H3 | **`$0/s`** | **`$0` 추론 비용** |

### 3. 자동화된 제작 파이프라인

1. **자동 대본 분할 & 캐스팅**: 소설이나 시놉시스에서 캐릭터·배경·소품을 추출하고 보이스를 배정.
2. **캐릭터 & 화풍 일관성 잠금**: 고정된 외형과 참조 프레임을 하위 모든 이미지 및 `Ref2V` 영상 노드에 자동 주입.
3. **A/B 분기 & 멀티 테이크 이력**: 동일 샷에서 다중 모델을 병렬 비교하고 테이크 전환·작업 취소 지원.
4. **스토리보드 & 멀티트랙 타임라인**: 샷 순서대로 검수하고 대사·성우·BGM/SFX를 정밀 동기화.
5. **로컬 FFmpeg 마스터링**: `9:16` / `16:9` `1080p` 정규화, 오디오 믹싱, SRT 자막 임베딩까지 원클릭 출력.

<a id="publish-monetize"></a> <a id="roadmap"></a>

## 🚀 드라마 한 편으로 글로벌 수익화

대본과 스토리보드는 단 한 번만 만드세요. OpenTV로 다국어 더빙·립싱크·자막을 원클릭 생성해 전 세계 핵심 숏드라마 및 광고 플랫폼에 동시 배포하고, 첫 **10만 달러급 히트작**을 만들어 보세요:

### 글로벌 고수익 플랫폼 매트릭스

| 시장 권역 | 핵심 플랫폼 | 수익 모델 & 글로벌 배포 |
| --- | --- | --- |
| **🇰🇷 한국** | **NetShort**, **DramaBox**, **DramaWave**, **Vigloo** | **고 ARPU 구독·결제 시장**: 재벌·로맨스·스릴러 9:16 숏드라마 현지화 출시 |
| **🇯🇵 일본** | **NetShort**, **DramaBox**, **BUMP**, **Million (ミリオン)** | **프리미엄 구독·단건 결제 시장**: 애니메이션 모션 코믹 및 세로형 드라마 |
| **🇺🇸 미국 (글로벌 1위 IAP 시장)** | **ReelShort**, **DramaBox**, **PineDrama** | **전 세계 1위 인앱결제(IAP) 시장**: 원클릭 영어 더빙 & SRT로 고단가 시장 공략 |
| **🇬🇧🇨🇦🇦🇺🇪🇺 유럽·영미권** | **ReelShort**, **DramaBox**, **FlickReels** | **단일 캔버스 다국어 확장**: 재촬영 없이 영·불·독·스페인어 더빙 & 립싱크 동시 배포 |
| **🇨🇳 중국 본토** | **홍궈 숏드라마 (红果短剧)**, **Douyin**, **Kuaishou**, **Xiaohongshu**, **Bilibili** | **광고 수익 분배 + 유료 에피소드**: 9:16 바이럴 숏드라마 및 연재 모션 코믹 |
| **🇮🇩🇮🇳 동남아·인도** | **Melolo**, **PineDrama**, **FreeReels**, **Story TV**, **QuickTV**, **Kuku TV** | **신흥 시장 대량 스케일업**: 1/10 비용으로 대량 현지화해 고성장 트래픽 선점 |
| **🌍 글로벌 SNS & 퍼포먼스 광고** | **Instagram Reels**, **TikTok**, **YouTube Shorts**, **Meta / AppLovin** | **퍼포먼스 광고·커머스 수익**: 3초 후킹 UGC 광고 + **OpenTV × OpenGame** 연계 |

### 현재 지원 & 로드맵

| 영역 | 현재 지원 | 로드맵 (개발 중) |
| --- | --- | --- |
| **100+ 인기 템플릿** | 기본 4종 템플릿 + 캔버스 저장 + `.opentv.zip` | **TOP 100 숏드라마·연재 모션 코믹·광고 템플릿** (Vigloo / ReelShort / DramaBox 스타일) |
| **원플랜 에이전트 동기화** | OpenDesign Go 로그인 + `npm run setup` + 50 MCP 도구 | **데스크톱 `cc-switch` 동기화** (Codex / Claude / Antigravity / Hermes / OpenCode) + **DSH / WorkBuddy / ChatGPT** |
| **고급 VLM & 3D 프리비즈** | `text` / `script` / `director` LLM 노드 | **GPT-6.3 Astra 프레임 분석 & 자동 자막** + **Blender / 순수 Rust 3D (`Sculta`)** 블록아웃 렌더링 |
| **로컬 `$0/s` GPU 추론** | 듀얼 게이트웨이 (OpenDesign Go + BYOK) + Electron | **데스크톱 원클릭 로컬 MiniMax H3 / ComfyUI** (API 비용 없이 무제한 생성) |
| **플러그인 & Skill 마켓** | 기본 3종 Skill + MCP Resources | **Feishu / Notion / 웹소설 연동 플러그인** + **OpenTV Skill 마켓플레이스** |
| **광고 연계 & Video Arena** | 립싱크 광고 템플릿 + 동일 샷 A/B 분기 | **OpenTV × [OpenGame](https://github.com/nexu-io/opengame)** UA 숏드라마+플레이어블 게임 연계 & **실시간 Video Arena** |

<a id="technical-guide"></a>

## 🛠️ Headless MCP 설정 및 50개 도구

<a id="agent-setup"></a> <a id="choose-agent"></a>

### 로컬 에이전트 연결 (QR 불필요 · 전용 `/mcp-hub` 페이지)

Stdio (`~/.opentv/run-mcp.mjs`) 및 Streamable HTTP (`http://127.0.0.1:41730/mcp`)를 지원합니다. `npm run setup -- --host codex` 또는 `/mcp-hub`에서 원클릭으로 설정하세요:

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

- <a id="codex-setup"></a>**Codex CLI**: `npm run setup -- --host codex`
- <a id="claude-setup"></a>**Claude Code**: `npm run setup -- --host claude` 실행 후 `/mcp` 확인
- <a id="antigravity-setup"></a>**Antigravity**: `npm run setup -- --host agy`
- <a id="deepseek-setup"></a>**DeepSeek (DSH)** — `npm run setup -- --host dsh`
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

### 50개 Headless MCP 도구

| 그룹 | 도구 | 용도 |
| --- | --- | --- |
| **계정 (2)** | `opentv_account_login`, `opentv_account_status` | 브라우저 OpenDesign 로그인 및 API 키 상태 점검 |
| **숏드라마 각색 (6)** | `opentv_analyze_reference`, `opentv_adapt_analyze`, `opentv_adapt_list_sources`, `opentv_adapt_get_source`, `opentv_adapt_draft_script`, `opentv_adapt_build_workflow` | 참고 영상 분석, 원본 조회, 대본 초안 작성 및 편집 가능한 워크플로 구성 |
| **인터랙티브 필름-게임 (8)** | `opentv_interactive_list`, `opentv_interactive_get`, `opentv_interactive_create`, `opentv_interactive_import_canvas`, `opentv_interactive_save`, `opentv_interactive_validate`, `opentv_interactive_simulate`, `opentv_interactive_export` | 인터랙티브 스토리 작성, 검증, 시뮬레이션 및 내보내기 |
| **프로젝트·진단 (7)** | `opentv_doctor`, `opentv_list_projects`, `opentv_create_project`, `opentv_open_project`, `opentv_open_preview`, `opentv_list_canvases`, `opentv_create_canvas` | 환경/FFmpeg 점검, 프로젝트, 미리보기 및 캔버스 탭 관리 |
| **캔버스 그래프 (8)** | `opentv_get_canvas`, `opentv_get_node`, `opentv_add_node`, `opentv_update_node`, `opentv_delete_node`, `opentv_connect_nodes`, `opentv_disconnect_nodes`, `opentv_batch_build_workflow` | 노드 CRUD, 테이크 전환, DAG 일괄 생성 및 낙관적 락 |
| **에셋·품질 검사 (4)** | `opentv_list_assets`, `opentv_import_asset`, `opentv_extract_entities`, `opentv_inspect_media` | 로컬 파일 가져오기, 캐릭터·보이스 추출, FFprobe 검증 |
| **실행·모델 (7)** | `opentv_validate_canvas`, `opentv_run_node`, `opentv_run_workflow`, `opentv_get_job`, `opentv_list_jobs`, `opentv_cancel_job`, `opentv_list_models` | 사전 검증, 단일 샷/전체 DAG 실행, 비동기 작업 제어, 631+ 모델 검색 |
| **3D 블로킹·Local H3 (4)** | `opentv_build_3d_sculta`, `opentv_render_3d_views`, `opentv_stage_update`, `opentv_local_h3_status` | Rust Sculta `.glb` 생성, 다각도 뷰, `stage3d` 카메라 갱신 및 Local H3 GPU 확인 |
| **마스터링·템플릿 (4)** | `opentv_stitch_video`, `opentv_export_project`, `opentv_list_templates`, `opentv_instantiate_template` | FFmpeg 합성·SRT 임베딩, `.opentv.zip` 내보내기, 템플릿 생성 |

<a id="community"></a>

## 🤝 함께 만들어 가는 OpenTV

숏드라마·광고 템플릿([`server/projects/templates.ts`](server/projects/templates.ts)), 연출 Skill([`skills/`](skills/)), 로컬 GPU/BYOK 어댑터([`server/providers/`](server/providers/)) 기여를 환영합니다.

[Issue 등록](https://github.com/nexu-io/opentv/issues) · [Discord](https://discord.com/invite/M7NnHS9gNa) · [@OpenDesignHQ](https://x.com/OpenDesignHQ) · [@OpenDesignDevs](https://x.com/OpenDesignDevs)

**OpenDesign 오픈소스 패밀리:** [OpenDesign](https://github.com/nexu-io/open-design) · [OpenMotion](https://github.com/nexu-io/openmotion) · [OpenGame](https://github.com/nexu-io/opengame) · **OpenTV**

<a id="acknowledgements"></a>

## 🙏 감사의 글

| 프로젝트 | 라이선스 | 역할 |
| --- | --- | --- |
| **[OpenDesign](https://github.com/nexu-io/open-design)** &amp; **[OpenGame](https://github.com/nexu-io/opengame)** | Apache-2.0 | 공통 모델 게이트웨이, Electron Sidecar, BYOA 및 MCP 기반 |
| **[React Flow (`@xyflow/react`)](https://github.com/xyflow/xyflow)** · **[MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk)** · **[FFmpeg](https://ffmpeg.org/)** | MIT / LGPL | 무한 캔버스 그래프, 22개 에이전트 MCP 연동, 로컬 영상 마스터링 |
| **[Toonflow-app](https://github.com/HBAI-Ltd/Toonflow-app)** · **[WaooWaoo](https://github.com/waooAI/waoowaoo)** · **[BeefTV](https://github.com/glanderness/BeefTV)** · **[Nomi](https://github.com/aqm857886159/Nomi)** · **[open-ai-canvas](https://github.com/ddcat-ai/open-ai-canvas)** · **[infinite-canvas](https://github.com/basketikun/infinite-canvas)** · **[video-canvas](https://github.com/zaylora/video-canvas)** | 커뮤니티 참고 | 숏드라마/모션 코믹 파이프라인 및 무한 캔버스 UX 영감 ([`docs/REFERENCES.md`](docs/REFERENCES.md)) |
| **커뮤니티 템플릿 크리에이터** | 원저작자 귀속 | 템플릿 카탈로그 수록 작품의 원저작자·스튜디오·채널 목록 및 표기 수정/삭제 요청 ([`docs/TEMPLATE_CREDITS.md`](docs/TEMPLATE_CREDITS.md)) |

## 기여자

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

## 라이선스

[Apache-2.0](LICENSE) · [NOTICE](NOTICE)
