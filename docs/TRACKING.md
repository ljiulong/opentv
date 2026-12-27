# OpenTV Tracert 埋点上报文档

本文档为 `nexu-io/opentv` 仓库内 `@powerformer/lens`（底层托管 `@powerformer/tracert`）埋点集成的单一事实源，覆盖接入配置、环境与隐私门禁、跨端会话串联、全量事件总览、公参/私参字典及本地验收方式。事件结构借鉴《OpenDesign 埋点上报规范 v2》并与当前代码实现保持 1:1 一致。

---

## 1. 接入概览与上线配置

- **SDK**：`@powerformer/lens@^0.1.7`（统一埋点 Facade，内部托管 `@powerformer/tracert@^0.10.1`）
  - 浏览器 / Electron Renderer：`@powerformer/lens/web`（`createWebLens`，独立懒加载分包 `vendor-tracking`；未配置 `spmA` 时零下载、零初始化；显式关闭 `fallbackSession` 与全量 DOM `autoClick`/`autoExpo`/`autoSubmit`/`autoChange`/`autoDeadClick` 以及 `webPerformance.resources`，通过 `tracker.extraConfig.beforeSend` 保障全事件 UTM 注入与脱敏兜底）
  - Node 服务端 / HTTP MCP / Stdio MCP：`@powerformer/lens/plugins/tracert/node`（`TracertNode`，避免污染 MCP stdio `stdout` 并完整保留 `context.attribution`）
  - 挂载版由宿主负责埋点。仅 standalone 入口注册浏览器 SDK 的动态加载函数；未注册 loader 时 `shouldCollectNow` / `syncTrackingConsent` / `getTrackingAttributionHeaders` 严格零操作，挂载包不包含 SDK 和独立版出站归因参数写入逻辑，不写浏览器存储、不缓存本地事件。
- **默认采集入口**：`https://tracert-analytics.com/t/events`
- **基础配置文件**：[`shared/tracking-config.json`](../shared/tracking-config.json)

桌面候选包或源码选择 Test API 环境时，OpenTV 强制关闭 Node、MCP 和渲染进程的 Tracert 上报，锁定遥测开关，出站链接不附带归因参数。切换环境会重启。Prod API 下，正式包和更新渠道为 `test` 的候选包按下表配置和用户授权采集。本地包（更新渠道 `none`）只允许显式选择测试采集环境。挂载版只使用宿主的埋点机制。

### 环境变量与启动参数说明

| 环境变量 / 参数 | 说明 | 生产建议值 | 测试 / 联调建议值 |
| --- | --- | --- | --- |
| `OPENTV_TRACERT_SPM_A` | Tracert 站点标识（正整数或 1–256 字符非空串）；非空时覆盖 `shared/tracking-config.json`（默认 `9`）。留空沿用默认配置；如需停用请设 `OPENTV_TELEMETRY=0` 或 `DO_NOT_TRACK=1` | 留空（走默认 `9`） | 同左 |
| `OPENTV_TRACERT_ENV` | 上报环境标签（`prod` / `production` 归一为 `prod`，`test` 为测试） | `prod` | `test`（必填，显式放行本地开发联调并隔离生产数仓） |
| `OPENTV_TRACERT_ENDPOINT` | 可选，覆盖采集地址（服务端仅允许绝对 `https://` 或 loopback `http://`；浏览器额外允许同源相对路径如 `/t/events`） | 留空（走默认地址） | 留空或指向本地 Mock Collector |
| `OPENTV_DEV_MODE` / `--dev` | 本地开发静默标记（`npm run dev`、`npm run dev:server` 与未打包 Electron sidecar 自动注入）。仅放行 `OPENTV_TRACERT_ENV=test`，防止研发本地启动污染 `prod` 数仓；浏览器端与服务端同时叠加 `import.meta.env.DEV`、本地 Vite 开发/预览端口（`5173–5199` / `4173`）与无头/自动化浏览器（`navigator.webdriver` / `HeadlessChrome` 等）在 `environment === 'prod'` 下的防护 | 留空（打包发布与 `npm start` 不设置） | 配合 `OPENTV_TRACERT_ENV=test` 放行 |
| `OPENTV_APP_VERSION` | 可选，覆盖上报 `context.app_version`（默认回退 `package.json` 版本，上限 128 字符） | Electron 桌面端或发版脚本注入 | 留空 |
| `OPENTV_TELEMETRY` | 设为 `0` / `false` / `off` 时强制关闭全部端上报，锁定设置页隐私开关，且禁止一切 UTM 落盘 | 留空 | 留空 |
| `DO_NOT_TRACK` | 设为 `1` / `true` 时同 `OPENTV_TELEMETRY=0`，强制关闭并锁定开关 | 留空 | 留空 |
| `OPENTV_UTM_SOURCE` | 可选，桌面端 / CLI 首次安装归因渠道（`[A-Za-z0-9_.-]{1,64}`）；另支持可选 `OPENTV_UTM_MEDIUM` / `OPENTV_UTM_CAMPAIGN` / `OPENTV_UTM_CONTENT` / `OPENTV_UTM_TERM` / `OPENTV_UTM_REF` | 留空或由分发渠道注入 | 留空 |
| `OPENTV_INSTALL_ATTRIBUTION_FILE` | 可选，指向安装归因标记 JSON 文件路径（优先级高于 `<configDir>/install-attribution.json` 与 `shared/install-attribution.json`） | 由桌面安装包自动传入（若打包） | 留空 |

### 站点配置

OpenTV 的默认站点标识为 `spmA=9`，配置见 [`shared/tracking-config.json`](../shared/tracking-config.json)。

---

## 2. 身份模型、跨端串联与隐私红线

### 跨端身份与会话关联

| 端 | `surface` | `anonymous_id` / `device_id` | `session_id` | `user_id` | 持久化 / 队列 |
| --- | --- | --- | --- | --- | --- |
| Web 浏览器 | `web` | 独立本地回环访问复用本机统一设备 ID（OS 机器 ID 单向加盐 `HMAC-SHA256` 派生 UUID，见 [`server/machine-id.ts`](../server/machine-id.ts)，不可用时回退 `~/.opentv/tracking-identity.json` 的 `installation_id`）；远端/托管访问回退 Tracert 浏览器匿名 ID | Tracert 浏览器 30 分钟跨 Tab 会话 | 登录 OpenDesign Go 后通过 `identify(userId)` 绑定，登出 `reset()` | `identity: localStorage`、`queueStorage: sessionStorage` |
| Electron 桌面壳 | `desktop`（检测到 `window.__OPENTV_DESKTOP__`） | 同上（与浏览器/主进程/服务端/MCP 统一设备 ID） | 同上 | 同上 | `identity: localStorage`、`queueStorage: localStorage`（支持关窗重开补报） |
| Electron 主进程（原生更新、会话健康与性能） | `desktop` | 本机统一设备 ID（OS 机器 ID 单向哈希，回退 `installation_id`） | 进程会话 UUID | 无 | 现有 `OpenTvTracker` 内存队列，退出和安装报错时限时排空 |
| Node 服务端 API | `web` / `desktop`（读取 `X-OpenTV-Surface`） / `server` | 优先复用请求头 `X-Tracert-Anonymous-Id`（本地客户端自动附带统一设备 ID）；缺省回退本机统一设备 ID（OS 机器 ID 单向哈希，回退 `installation_id`） | 优先复用请求头 `X-Tracert-Session-Id`；缺省回退进程会话 UUID | 同步读取 `getCachedAccountUserId()` | 内存队列；`server.close()` 优雅 `shutdown(3000)` 排空 |
| Studio 内置 / 托管 Agent | 继承发起轮次的 `web` / `desktop` | 继承提交轮次时内存缓存的 `trackingContext`（不落盘、不进 SSE） | 同上 | 同上 | 内存队列；`POST /mcp?turn=...` 通过 `TurnGuard.trackingContext` 复用 |
| 外部 HTTP / Stdio MCP | `external_mcp` | HTTP 优先读请求头，否则回退本机统一设备 ID；Stdio 用本机统一设备 ID | HTTP 优先读请求头，否则进程会话 UUID | 同上 | 内存队列；退出时 `shutdown(3000)` 排空，零 `stdout` 输出 |

- **本机统一设备 ID（OS 机器 ID 单向哈希）**：实现见 [`server/machine-id.ts`](../server/machine-id.ts)。仅在遥测激活且允许采集、且请求未携带 `DNT`/`Sec-GPC`/`X-OpenTV-DNT` 时惰性读取系统级机器标识（macOS `IOPlatformUUID` / Windows `HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid` / Linux `/etc/machine-id` 等候选路径），在本地使用固定应用域盐做单向 `HMAC-SHA256` 并格式化为确定性 RFC-4122 UUID（**绝不上报、不落盘、不下发原始硬件/系统 ID**）。该哈希用于统一本机 `identity.anonymous_id` / `identity.device_id`，同时各配置目录/渠道的 `tracking-identity.json` 仍保留各自独立的 `installation_id` 供桌面 `context.custom.install_id` 关联而不跨渠道混用。仅独立本地直连回环请求（`localStudio` 且无 `X-Forwarded-For`/`X-Forwarded-Host`/`Forwarded` 反向代理头）通过 HTML 注入与 `GET /api/tracking/config` 只读下发 `deviceId`，使同一物理机上切换任意浏览器、无痕窗口、本地端口、重装或多目录配置都收敛为同一设备；远端/托管部署（`canAccessProject`、配置 `OPENTV_PUBLIC_ORIGIN` 或经反向代理）绝不下发服务端 `deviceId`。系统标识不可读取或为全零/`uninitialized` 等占位值时自动跳过并回退至 `tracking-identity.json` 持久化的随机 `installation_id`；关闭遥测、开启 DNT 或处于静默模式时完全不探测系统 ID，在设置页由关转开时前端会强制刷新 `/api/tracking/config` 补齐 `deviceId` 与 `installUtm`。
- 浏览器与桌面渲染器仅发送 `type=capture` 且 `event` 非空白的事件。首次绑定账号时继续调用 `identify(userId)` 更新 SDK 本地身份，后续事件保留 `identity.user_id`，登出照常重置。SDK 的 `type=identify` 身份消息按协议没有 `event`，在 `beforeSend` 丢弃，不再单独上送 `previous_identity` 与账号属性。跨登录分析可用同一匿名 ID 或会话 ID 关联。历史事件统计应筛选 `type=capture`。
- 桌面主进程与渲染端按 `context.custom.install_id` 关联安装，再按 `context.custom.tracert_session_id` 关联一次启动。两端保留各自的 SDK 身份。仅在渲染端设置加载成功并允许采集后，通过受信任的主窗口 IPC 获取这两个 UUID，主进程返回前复核授权。复用原有安装文件和进程会话，不新增持久化，不写入 HTML 或公共配置接口。正式版沿用原有配置和安装身份。使用 Prod API 的测试更新渠道与 sidecar 共用隔离目录 `~/.opentv/desktop-candidate/prod/` 中的授权和安装身份，不迁入正式版标识。旧壳或 IPC 不可用时省略安装键，回退到 SDK 会话。上次启动的补报使用原会话 ID。
- 浏览器端启用 `httpPropagation` 插件（`targets: [window.location.origin]`，排除当前 API 前缀下的 `/events` SSE 与 `/tracking/config`，独立运行用 `/api`，平台挂载用 `/api/opentv`），自动向同源 `/api/*` 注入 `X-Tracert-Session-Id`；独立本地模式由 [`web/src/api/client.ts`](../web/src/api/client.ts) 与 [`web/src/api/remake.ts`](../web/src/api/remake.ts) 附带统一设备 ID（`X-Tracert-Anonymous-Id`）及 `X-OpenTV-Utm-*` / `X-OpenTV-Ref` 请求头，使前端 `page_view` / `element_viewed` / `element_clicked` / `draft_edited` 与后端 `work_created` / `generation_finished` / `workflow_run_finished` / `export_finished` / `turn_finished` / `feedback_submitted` / `account_sign_in_result` 共享同一设备、会话与归因链路。

### AMR 请求关联

OpenDesign 账号请求仅对正式 API 和 Link 两个精确 HTTPS origin 发送 `X-AMR-Client-Source: opentv` 和 W3C `traceparent`。每次独立生成随机 trace ID 和 span ID，不转发来访标识。仅当入站 v00 请求已采样、使用统计获准且没有 DNT/GPC 时继承 sampled 位，其余为 00。BYOK、第三方源、存储上下行及跨源跳转不附带这些头。网关须另行允许 `opentv` 才能完成归因。

### 隐私开关、防污染门禁与标识符脱敏

1. **用户开关**：设置中心「隐私与数据」的「使用统计」控制 Tracert（`userSettings.telemetryEnabled`），「基础诊断」独立控制桌面 Sentry（`userSettings.diagnosticsEnabled`）。两项均关闭时停止全部遥测。新安装沿用开启默认值。0.1.2 / 0.1.3 配置缺失诊断字段时继承旧开关，新客户端切换使用统计时只提交该开关及 `usageOnly: true`，服务端保留磁盘中的最新诊断授权。旧客户端单独提交 `telemetryEnabled: false` 仍撤销两项。
   - 关闭使用统计后：浏览器立即调用 `lensClient.setConsent('denied')` 清空内存队列与 outbox，并**立即清除 `localStorage['opentv.tracking.first_touch']` 与 `sessionStorage['opentv.tracking.session_utm']`**，同时站内出站转化链接退化为不带 `od_entry_id` / `utm_*` 的干净 URL；服务端同步销毁 `TracertNode`；长驻 Stdio MCP 在下一次采集、排空队列或实际发送前检测撤回并丢弃待发队列。
   - 桌面主进程、sidecar、CLI 和 MCP 共用 Node 发送检查。定时发送、批量发送、失败重试、`flush` 和 `shutdown` 都复核授权。设置从开启变为关闭时，本地 `config.json` 的 `telemetryRevocation` 计数加一。即使空闲进程在下一次操作时看到的已是重新开启的状态，也会销毁旧队列。计数不随事件上报。撤回前已经发出的请求无法收回。
   - 服务端用文件标识、大小、修改时间和状态变更时间共同判断配置是否变化。连续写入的修改时间相同时，也要识别文件替换和配置损坏。
   - 若启动期拉取 `/api/settings` 失败、本地 `config.json` 损坏或任一遥测授权字段类型错误，均 **fail-closed（不采集、不写 `localStorage`/`sessionStorage`/`tracking-identity.json`、不覆写已有 `denied` 决定）**。
2. **DNT / GPC 联动**：浏览器检测到 `navigator.doNotTrack === '1'` 或 `navigator.globalPrivacyControl === true` 时暂停前端采集、清除/禁写 UTM 存储、退化出站链接为干净 URL、锁定使用统计开关（桌面基础诊断仍可单独撤销），并向 API 附带 `X-OpenTV-DNT: 1`；服务端识别 `DNT: 1`、`Sec-GPC: 1`、`X-OpenTV-DNT: 1` 并跳过对应请求的上报。
3. **测试、CI、无头浏览器与本地开发静默隔离**：
   - 检测到 `NODE_ENV=test`、`OPENTV_TEST_MODE=1`、`NODE_TEST_CONTEXT`、`JEST_WORKER_ID`、`VITEST`、Playwright 的 `TEST_WORKER_INDEX` / `PLAYWRIGHT_TEST` / `PLAYWRIGHT_WORKER_INDEX` / `PW_TEST_SOURCE_TRANSFORM`、`CI=true|1` 或 `process.execArgv` 含 `--test` / `--test-*` 时自动关闭上报，且禁用/未配置状态下**不会读取系统机器 ID，也不会向磁盘写入 `tracking-identity.json`**。
   - 本地开发模式（`npm run dev` / `npm run dev:server` 传入 `--dev`，或未打包 Electron sidecar 注入 `OPENTV_DEV_MODE=1`）在上报环境不为 `test` 时自动静默（`lockReason: 'dev_mode'`），前端额外拦截 `import.meta.env.DEV && environment === 'prod'`；研发联调需显式设置 `OPENTV_TRACERT_ENV=test`。
   - 源码运行时，启动阶段还会检查平台地址。未指定 `OPENTV_API_ENV` 时，`OPENTV_AMR_PROFILE=test` 或 `feature-test` 禁止生产采集。正式配置下按 Vela 的本机和共享登录顺序取有效配置，`apiUrl`、`linkUrl`、`linkBaseUrl` 只要有一项指向非正式地址，服务端、MCP 和浏览器均停用生产采集。未覆盖地址或显式使用正式地址时沿用原授权和开发环境检查。显式测试采集不受此项限制。地址和登录文件内容不进入事件。
   - 更新渠道 `test` 和 `none` 都标为 `candidate`。只有 `none` 禁止主进程、sidecar、渲染器和打包的 MCP 向生产 Tracert 上报，联调时显式指定 `OPENTV_TRACERT_ENV=test`。签发的 `test.N` 候选包使用 Prod API 时默认上报 prod，供发版放行看板使用。Sentry 沿用独立的授权和环境检查。
   - 源码桌面进程、源码下的 `NODE_ENV=development` 和显式 `OPENTV_DESKTOP_PACKAGED=0` 适用开发静默规则。已打包程序继承的 `NODE_ENV=development` 不影响上报。旧版受管 MCP 启动器只设置 `OPENTV_DESKTOP_APP=1` 和应用版本，缺少打包变量时按编译渠道处理，无需重写启动器。
   - 仅显式指定 `forceAllowInTests: true` 且上报环境为 `test` 的自动化测试可联调。单独指定站点 ID 不能绕过隔离。当 `environment !== 'test'` 时，前端（[`web/src/tracking/browser-guards.ts`](../web/src/tracking/browser-guards.ts)）与服务端（[`shared/tracking-guards.ts`](../shared/tracking-guards.ts)、[`server/tracking.ts`](../server/tracking.ts)）双端拦截 `navigator.webdriver === true`、自动化 UA（`HeadlessChrome` / `Playwright` / `Puppeteer` / `PhantomJS` / `Selenium` / `Cypress`）、自动化全局标记、Vite `import.meta.env.DEV` 及回环开发/预览端口（`127.0.0.1` / `localhost` / `[::1]` 的 `5173–5199` 与 `4173`）——不加载 `vendor-tracking`、出站链接退化干净 URL、随 API 请求发送 `X-OpenTV-DNT: 1` 且服务端同步停报。自动化标志本身不清除已存归因，仍按用户授权、DNT 和 GPC 决定是否清除；`environment === 'test'` 正常放行以支持无头浏览器回归验收。
   - 桌面 CI 在打包冒烟、安装检查和升级演练时同时设置 `OPENTV_TELEMETRY=0` 和 `DO_NOT_TRACK=1`。两者从 0.1.0 起可关闭 Tracert。MCP 自检启动子进程时会清理 `OPENTV_*`，保留 `DO_NOT_TRACK`。0.1.4 的自动化检测（#556）依赖环境变量、浏览器或请求特征，无法单凭正式包的身份识别由系统重启的应用。
   - 升级前在一次性用户配置中写入 `settings.telemetryEnabled=false` 和 `settings.diagnosticsEnabled=false`，交给安装器重启前复核。0.1.3 的 Sentry 和 Tracert 共用前一项，0.1.4 起分开授权。查看冒烟日志中的 `Telemetry check`，直接启动须显示 `environment lock=true`。ShipIt 或 Explorer 重启可能丢失环境变量，此时仍须确认两项授权关闭、未返回设备 ID 且未生成追踪身份文件。
   - 本地 E2E/演示脚本（`scripts/browser-e2e.mjs`、`scripts/run-dramas.ts`）显式传入 `tracking: { spmA: null }`，防止污染 `prod` 数仓。
4. **字段脱敏与自由命名白名单红线**：
   - Web 和桌面渲染器在 SDK 入队前先从事件自身的路径推导 `work_id`、`page` 和 `scene`，再用受控路由模板重建页面字段。未知路径归入 `/other`，不复制挂载前缀、主机、查询串、片段、标题、文件名或来源 URL。独立版文档使用 `strict-origin`，包括同源采集请求在内的 HTTP `Referer` 最多携带源。经校验的 UTM 和外部来源域名仍按第 5 节处理。
   - SDK 恢复本地待发记录时不会重跑发送钩子。初始化前检查当前站点和环境的 Tracert v1 队列，丢弃页面字段不符合模板的旧记录。无法检查存储时仅使用内存队列。
   - 前后端统一经过 [`sanitizeTrackingProperties`](../shared/tracking-config.ts) 递归过滤，**严禁采集**以下敏感键名（忽略大小写）：
     `prompt`, `prompts`, `systemPrompt`, `negativePrompt`, `dialogue`, `dialogueText`, `script`, `content`, `message`, `apiKey`, `token`, `accessToken`, `secret`, `password`, `email`, `authorization`, `cookie`, `rootDir`, `filePath`, `absPath`, `fileName`, `projectName`, `projectId`, `canvasId`, `url`, `path`, `referrer`, `title`, `stderr`, `stdout`。
     （注：UTM 字段 `utm_content` / `first_utm_content` / `session_utm_content` 使用独立前缀键名，均通过正则白名单校验且不会被 `content` 精确黑名单误删。）
   - **`work_id` 匿名化（`toTrackingWorkId`）**：系统生成的标准 ID（`proj-<8hex>` / `linked-<8hex>`）原样透传；外部自定义或带可读目录名的项目 ID 统一经确定性双路 FNV-1a 哈希归一化为 `work_<16hex>`，杜绝项目名/目录名泄露同时保持前后端精确 Join。
   - **自由命名字段归一**：自定义供应商 ID 不上报。生成终态的 `model_provider` 可按已解析的供应商类型映射到白名单值，无法映射的 `model_provider` / `provider_id` 归一为 `custom_byok`；自定义 BYOK 模型 `model` / `model_id` 在自定义/兼容供应商下归一为 `custom_model`；非官方/用户自建模板 `template_id` 归一为 `custom`；MCP 宿主 ID 非白名单归一为 `other`；对话反馈原因 `reason_tags` 仅允许标准枚举白名单，绝不上报用户自由填写的 `note` 原文。

---

## 3. 事件总览

| 事件名 | 层 | 上报端 | 触发时机 | 代码位置 | 支撑指标 |
| --- | --- | --- | --- | --- | --- |
| `page_view` | 界面（SDK 自动） | Web / Desktop 前端 | History 路由首次到达及每次软路由切换（`/`, `/remake`, `/interactive`, `/projects`, `/assets`, `/mcp-hub`, `/plugins`, `/pricing`, `/usage`, `/academy`, `/featured`, `/challenge`, `/skills`, `/settings/:section`, `/projects/:id/canvas/:cid`, `/projects/:id/storyboard/:cid`, `/projects/:id/interactive/:cid`） | [`web/src/tracking/tracert.ts`](../web/src/tracking/tracert.ts)（`pageViews({ mode: 'history' })`） | DAU / UV、页面到达与路由转化 |
| `page_engagement` | 界面（SDK 自动） | Web / Desktop 前端 | 前台活跃停留心跳（15s 间隔，分析侧按 `engagement_id` 取最大 `sample_seq`） | [`web/src/tracking/tracert.ts`](../web/src/tracking/tracert.ts)（`pageViews.engagement`） | 页面有效停留时长 |
| `page_performance` | 性能（SDK 自动） | Web / Desktop 前端 | 硬加载 Web Vitals（TTFB/FCP/LCP/CLS/INP）、软路由绘制耗时与长任务 | [`web/src/tracking/tracert.ts`](../web/src/tracking/tracert.ts)（`webPerformance`） | 首屏与切页性能监控 |
| `element_viewed` | 界面曝光 | Web / Desktop 前端 | 核心卡点、弹窗、付费墙、空态引导与 Agent 交互卡片真实曝光时（StrictMode 去重单报） | [`web/src/tracking/useElementViewed.ts`](../web/src/tracking/useElementViewed.ts) 及各卡点组件 | 曝光→点击转化分母、阻断率与关闭流失 |
| `element_clicked` | 界面交互 | Web / Desktop 前端 | 首页启创、模板探索、画布编辑/运行、3D 舞台、故事板、Agent 协作、导出、生态连接、付费转化与弹窗关闭 `dismiss` | [`web/src/tracking/tracert.ts`](../web/src/tracking/tracert.ts) 及各交互入口 | 功能渗透率、主漏斗点击意图与主动放弃 |
| `draft_edited` | 界面交互 | Web / Desktop 前端 | 首页导演输入框首次有效动笔输入（带中文输入法合成防抖，单草稿只报一次，不含文本） | [`web/src/components/home/HomeView.tsx`](../web/src/components/home/HomeView.tsx) | 拆分「到达未动笔」vs「动笔未提交」 |
| `external_navigation_result` | 外部跳转诊断 | Web / Desktop 前端 | 尝试打开外部服务后记录客户端处理结果 | [Billing.tsx](../web/src/components/billing/Billing.tsx) | 区分跳转发起、失败与中止 |
| `renderer_long_frame` | 性能 | Web / Desktop 前端 | 已授权页面的 5%，前台每分钟至多一次 | [帧采样](../web/src/tracking/renderer-performance.ts) | 长帧与脚本归因 |
| `desktop_stall` | 稳定性 | Electron 主进程 | 每进程角色每 5 分钟至多一次 | [卡顿采样](../desktop/src/stability.ts) | 卡顿分布 |
| `desktop_sidecar_health` | 稳定性 | Electron 主进程 | 本地服务首次异常及恢复 | [服务健康](../desktop/src/stability.ts) | 重启震荡 |
| `desktop_startup` | 性能 | Electron 主进程 | 首页或画布首次可见 | [首帧采集](../desktop/src/firstFrame.ts) | 各阶段 P50 / P95 |
| `desktop_recovery_event` | 稳定性 | Electron 主进程 | 空白窗口或停留在静态启动画面的窗口请求重载，每进程抽样 5%，每分钟最多一次 | [白屏探针](../desktop/src/blank-window.ts) | 自动恢复尝试 |
| `daemon-health` | 性能 | Desktop sidecar | 每进程抽样 5%，每分钟最多一次 | [看门狗](../server/desktop-watchdog.ts) | V8 堆压力 |
| `desktop_fps_sample` | 性能 | Desktop 前端 | 每页抽样 5%，前台每分钟最多一次 | [帧采样](../web/src/tracking/fps.ts) | 前台帧率 |
| `desktop_memory_sample` | 性能 | Electron 主进程 | 按主进程抽样 5%，每分钟最多一条 | [内存采样](../desktop/src/memory-sampler.ts) | 分进程 RSS |
| `desktop_launch_finished` | 业务事实 | Electron 主进程 | 进程首次启动成功或失败、补报上次启动、进程内重开或唤起窗口 | [会话健康](../desktop/src/sessionHealth.ts) | 冷启动成功率、分阶段耗时、热启动次数 |
| `desktop_session_ended` | 业务事实 | Electron 主进程 | 下次启动回报上次运行终态 | 同上 | 无崩溃会话和设备占比、异常退出率 |
| `agent_connect_finished` | 业务事实 | Node 服务端 | 本机 Agent 检测、MCP 检查、配置、手动同步或启动自动连接完成 | [连接结果](../server/connection-tracking.ts) | 连接成功率 |
| `desktop_update_check_started` | 业务事实 | Electron 主进程 | 支持的安装包实际开始检查 | [更新流程](../desktop/src/updates.ts) | 检查次数 |
| `desktop_update_check_finished` | 业务事实 | Electron 主进程 | 检查结束，含已是最新、发现新版和失败 | 同上 | 检查成功率、新版可用率 |
| `desktop_update_download_started` | 业务事实 | Electron 主进程 | 开始等待自动下载或缓存校验 | 同上 | 下载尝试次数 |
| `desktop_update_download_finished` | 业务事实 | Electron 主进程 | macOS 或 Windows NSIS 下载并验证完成或失败 | 同上 | 下载成功率、耗时和差分占比 |
| `desktop_update_prompt_failed` | 业务事实 | Electron 主进程 | 静音通知、弹窗调用、打开下载页或写入跳过版本失败 | 同上 | 提示及操作错误分布 |
| `desktop_update_install_skipped` | 业务事实 | Electron 主进程 | 位置不支持、离线、撤回或启动补装条件不满足 | 同上 | 未安装原因 |
| `desktop_update_install_started` | 业务事实 | Electron 主进程 | 准备退出安装、立即重启安装或启动补装 | 同上 | 安装尝试次数 |
| `desktop_update_install_finished` | 业务事实 | Electron 主进程 | 安装报错或下次启动确认目标版本 | [更新流程](../desktop/src/updates.ts)、[更新埋点](../desktop/src/updateTracking.ts) | 已确认的安装结果 |
| `account_sign_in_result` | 业务事实 | Node 服务端 | `POST /api/account/login` 或 MCP `opentv_account_login` 启动的 OpenDesign (`vela`) 登录到达终态 | [`server/index.ts`](../server/index.ts)、[`server/mcp/account.ts`](../server/mcp/account.ts) | 账号登录转化率、各触点 `hook_id` 归因与失败分布 |
| `work_created` | 业务事实 | Node 服务端 / MCP | 项目创建（空白 / 首页 Prompt / 模板 / 目录关联 / ZIP 导入）成功，含 UI 与外部 MCP | [`server/index.ts`](../server/index.ts)、[`server/mcp/tools.ts`](../server/mcp/tools.ts) | 发起创作数、入口来源分布、模板复用率 |
| `generation_started` | 业务事实 | Node 服务端 / MCP | 节点进入执行、Sculta 构建/渲染或 Remake/Retake 开始生成 | [生成埋点](../server/generation-tracking.ts) | 生成尝试采样和转化分母 |
| `generation_finished` | 业务事实 | Node 服务端 / MCP | 任意画布节点执行到达终态（统一收口在 `WorkflowExecutor.runNode`，覆盖单节点、整图批量子节点、Agent 与 MCP，零双计） | [`server/workflows/executor.ts`](../server/workflows/executor.ts) | 节点生成成功率、模型/渠道分布、重试率与成本 |
| `workflow_run_finished` | 业务事实 | Node 服务端 / MCP | 画布工作流批量执行到达终态（统一收口在 `WorkflowExecutor.runWorkflow`，含节点完成/失败/取消明细计数） | [`server/workflows/executor.ts`](../server/workflows/executor.ts) | 端到端批量出片成功率、中断率与耗时 |
| `export_started` | 业务事实 | Node 服务端 / MCP | ZIP 打包或成片拼接进入执行 | 同下 | 导出尝试采样和转化分母 |
| `export_finished` | 业务事实 | Node 服务端 / MCP | FFmpeg 成片拼接（`video_stitch`）或项目归档导出（`project_zip`）到达终态，覆盖 UI、Agent 与 MCP | [`server/index.ts`](../server/index.ts)、[`server/agents/runtime.ts`](../server/agents/runtime.ts)、[`server/mcp/tools.ts`](../server/mcp/tools.ts) | 成片导出成功率与交付转化 |
| `turn_finished` | 业务事实 | Node 服务端 | Agent 实际执行的一轮任务结束时上报一次（`success` / `failure` / `cancelled`），含工具与卡片诊断字段 | [`server/agents/runtime.ts`](../server/agents/runtime.ts) | Agent 对话成功率、模型分布、改画布率与取消率 |
| `feedback_submitted` | 业务事实 | Node 服务端 | 用户在 Agent 轮次底部提交或修改点赞/点踩反馈 | [`server/index.ts`](../server/index.ts)（`POST .../agent/sessions/:sid/feedback`） | AI 助手满意度与负面归因标签分布 |
| `tool_call_finished` | 业务事实 | Node 服务端 / Stdio MCP | 真实 MCP 协议（HTTP / Stdio）工具调用返回（内嵌进程内 Pi 调用跳过，避免双计） | [`server/mcp/tools.ts`](../server/mcp/tools.ts)（`callOpenTvMcpTool`） | MCP 工具调用分布、成功率与外部生态渗透 |

---

## 4. 公参与私参字典

### 4.1 公共属性、统一关联键与可扩展规范（UI 注册表 SSOT）

> **未来扩展总原则（永不膨胀）**：未来新增任意页面、弹窗、抽屉或按钮，**严禁新建页面/按钮专属事件名**，全部收敛至 `page_view`（自动）、`element_viewed`（按需容器/卡点曝光）、`element_clicked`（全量按钮点击）3 个界面事件，并在唯一编译态事实源 [`shared/tracking-registry.ts`](../shared/tracking-registry.ts) 注册 `(area, element)` 与分级标签 `ui_tier`——未注册的埋点会在 `npm run typecheck` 编译期直接阻断。
>
> **3 条曝光边界铁律**：仅对 ① 非首屏默认可见的容器（弹窗、抽屉、浮层、空态/报错横幅）、② 带 `hook_id` + `entry_id` 的登录/付费转化卡点、③ 可折叠核心工作区（如导演助手面板）发 `element_viewed`；页面常驻按钮严禁逐个打曝光，统一以同 `page` 的 `page_view` 作为渗透率分母。

| 字段 | 类型 | 枚举 / 说明 | 所在位置 |
| --- | --- | --- | --- |
| `product` | `string` | 固定 `'opentv'`（用于数仓与其他 OpenDesign 产品隔离） | `properties.product` / `context.runtime` |
| `build_channel` | `string` | `source` 源码或未打包开发进程，`stable` 正式更新渠道桌面包，`candidate` 测试渠道或关闭更新的桌面包。按构建配置判定，浏览器沿用服务端来源，外部 MCP 运行打包版时沿用包渠道 | `properties.build_channel` |
| `is_packaged` | `boolean` | `stable` 和 `candidate` 为 true，`source` 为 false。统计正式包登录时筛选 `build_channel=stable` 且 `context.environment=prod`。旧服务端缺少构建信息时浏览器省略两项，不按源码统计 | `properties.is_packaged` |
| `surface` | `string` | `'web' \| 'desktop' \| 'external_mcp' \| 'server'` | `properties.surface` / `context.runtime` |
| `install_id` | `string` | 桌面安装 UUID，复用 `tracking-identity.json` 的 `installation_id`，普通网页不提供 | `context.custom.install_id` |
| `tracert_session_id` | `string` | 桌面渲染端与主进程共用进程会话 UUID。普通网页和由请求头关联的桌面 API 事件取 SDK 会话（仅复制合法 UUID）。请求缺少合法会话头时省略此字段，`identity.session_id` 仍保留原有回退规则 | `context.custom.tracert_session_id` |
| `platform` / `arch` | `string` | Node、HTTP / Stdio MCP 和桌面主进程的运行平台与架构，取 Node 的 `process.platform` 和 `process.arch`。桌面补报上次会话时沿用当时的架构 | `context.custom` 和 `properties` 同名字段，另写 `context.device.os` |
| `release_channel` | `string` | 稳定更新包为 `stable`，测试渠道或关闭更新的桌面包为 `candidate`，独立运行的服务端和 MCP 为 `standalone`。候选包切到 Prod API 后仍为 `candidate` | `context.custom.release_channel` / `properties.release_channel` |
| `os_version` | `string` | 操作系统内核版本，仅取 `os.release()` 开头至多四段数字，无法解析时为 `unknown`，不传构建后缀 | `context.custom.os_version` / `context.device.os_version` / `properties.os_version` |
| `page` | `string` | **全浏览器事件自动注入**（含自动 `page_view` / `page_engagement` / `page_performance` 与全部自定义事件，空值和非法值按事件自身路径、规范路径、当前路由依次回退，无法识别时用 `other`），17 值闭集：`home \| projects \| canvas \| storyboard \| interactive \| featured \| remake \| academy \| challenge \| skills \| assets \| mcp \| plugins \| pricing \| usage \| settings \| other` | `properties.page` |
| 页面路由 | `string` | 所有浏览器事件使用相同模板。工作区取 `/projects/:id/canvas/:cid`、`/projects/:id/storyboard/:cid`、`/projects/:id/interactive/:cid`，设置取 `/settings/:section`，首页取 `/`，其余已知页面保留固定路由。原绝对 URL 改为相对模板，省略 `host`、`title`、`referrer`。保留 `instance_id`、`view_id` 与语言 | `context.page.id`、`name`、`path`、`canonical_path`、`url` |
| 导航与页面位置 | `string` | 软导航性能事件的前后路径分别取对应模板。自动浏览和离开事件的 `spm_b` 取页面模板，`spm` 取站点编号、点号与该模板（如 `9./projects/:id/canvas/:cid`）。按 `properties.page` 分组的口径不变 | `properties.from_path`、`to_path`（如有）、`spm_b`、`spm` |
| `scene` | `string` | 可选，多子页路由自动注入的受控子场景（如设置中心 `/settings/models` → `'providers'`、`/settings/feedback` → `'help'`，白名单闭集） | `properties.scene` |
| `ui_tier` | `string` | **注册表自动注入**（仅 `element_viewed` / `element_clicked`），3 级信号分层：`core`（核心创作/商业化/转化/反馈） \| `navigation`（导航/抽屉/标签切换/入口路由） \| `utility`（画布微操作：撤销/缩放/平移/布局/小地图/折叠/主题语言），供 BI 大盘一键降噪 | `properties.ui_tier` |
| `nav_target` | `string` | 可选（点击跳转去向，优先取注册表默认值或动态路由目标）：`page` 枚举 \| `'modal'` \| `'drawer'` \| `'popover'` \| `'external'` \| `'none'` | `properties.nav_target` |
| `work_id` | `string` | 项目级关联键（经 `toTrackingWorkId` 匿名化；工作区路由 `/projects/:id/...` 下所有浏览器事件自动注入，贯穿前后端与 `page_view`） | `properties.work_id` |
| `chat_id` / `turn_id` | `string` | Agent 会话与轮次关联键（串联 `turn_finished`、`feedback_submitted` 与 Agent 触发的 `generation_finished` / `workflow_run_finished`） | `properties.chat_id` / `properties.turn_id` |
| `locale` | `string` | `'zh-CN' \| 'en-US' \| 'ja-JP' \| 'ko-KR'`（含首次自动浏览。Lens 的 browser scope 合并到事件属性，Tracert v1 无旧文档所列的 `context.browser.locale`。体检读取 `properties_json` 的 `$.locale`，空字符串或 null 都算缺失） | `properties.locale` / `context.page.locale` |
| `environment` | `string` | `'prod' \| 'test'` | `context.environment` |
| `app_version` | `string` | 来自 `OPENTV_APP_VERSION` 或 `package.json`（上限 128 字符） | `context.app_version` |
| `sdk.name` | `string` | `'tracert-browser'` / `'tracert-node'` / `'tracert-mcp-stdio'` | `context.sdk.name` |

### 4.2 `element_viewed` 曝光点位清单（编译态注册表 `UI_VIEW_REGISTRY`）

渲染进程的曝光通过 [`useElementViewed`](../web/src/tracking/useElementViewed.ts) 触发，受 [`shared/tracking-registry.ts`](../shared/tracking-registry.ts) 编译态强校验，利用 `useRef` 逻辑去重键防 React 19 `<StrictMode>` 双发，且不写入任何浏览器存储。涉及转化外链/登录的曝光与其按钮共用同一受控 `entry_id`。

| `area` | `element` | `ui_tier` | 额外维度字段 | 触发条件 |
| --- | --- | --- | --- | --- |
| `desktop_update` | `prompt` | `utility` | `prompt_kind`、更新公参（见 4.6） | 原生对话框打开、静音通知触发 `show`，或应用内「新版本已就绪」卡片进入可见状态 |
| `home_campaign` | `modal` | `core` | `hook_id: 'home_campaign_pricing'` | 首页活动弹窗实际打开，同一活动每天首次展示 |
| `home_banner` | `promo_banner` | `core` | `hook_id: 'home_banner_pricing'` | 顶部活动或默认模型推广公告横幅曝光 |
| `home_banner` | `seedance_banner` | `core` | `option_value: 'seedance_26_launch'`、`entry_id`（与点击和 `work_created` 共用） | 首页 Seedance 2.6 动态视频宣传横幅进入视口曝光 |
| `home_composer` | `agent_picker` / `settings_popover` | `core` | — | 首页导演台智能体/模型选择器或执行设置浮层打开 |
| `provider_setup` | `modal` | `core` | `trigger`（`home_launch \| agent_message \| run_node \| run_workflow \| manual`）、`hook_id: 'provider_setup_gate'`、`entry_id`、`work_id` | 冷启动未配置凭据引导弹窗打开 |
| `pricing` | `membership` / `membership_campaign` | `core` | 会员上下文 | 会员方案及页面内活动横幅分别进入视口，活动需在有效期内 |
| `pricing` | `wallet` | `core` | `signed_in` | 按量充值面板标题进入视口 |
| `pricing` | `model_info` / `recharge_blocked` | `core` | `model_slug`、`placement`、档位 `amount_usd` 或 `reason` | 悬停或聚焦连续 500 ms 的模型说明（仅内置目录标识，其他记为 `other`），或无权限、余额不可用提示 |
| `pricing_modal` | `modal` | `core` | `hook_id`（来源触点）、`entry_id`、`work_id` | 套餐 / 积分定价弹窗打开 |
| `export_modal` | `modal` / `upgrade_banner` | `core` | `hook_id`、`entry_id`（仅升级横幅）、`work_id` | 导出成片 / ZIP 弹窗或内嵌首次升级横幅曝光 |
| `template_detail` | `modal` | `core` | `template_id`（官方原值 / 自建 `custom`） | 模板详情预览弹窗打开 |
| `canvas_empty_state` | `guide_cards` | `core` | `work_id` | 空白画布冷启动 4 张引导卡片曝光 |
| `canvas_left_rail` | `drawer` | `navigation` | `option_value`（`nodes \| materials \| assets \| add \| tools`）、`work_id` | 画布左侧 5 大功能抽屉展开 |
| `canvas_header` | `jobs_popover` / `billing_popover` / `save_template_popover` | `navigation` / `core` | `work_id` | 画布顶栏任务队列、余额花费或存为模板浮层打开 |
| `canvas_node_error` | `paywall_cta` / `signin_cta` | `core` | `hook_id`（`node_402_topup \| node_403_upgrade \| session_expired_401`）、`entry_id`、`node_type`、`work_id` | 画布节点出现 402/403 计费或 401 登录过期引导条 |
| `model_picker` | `upgrade_cta` | `core` | `hook_id: 'model_picker_upgrade'`、`entry_id`、`option_value`（模态）、`work_id` | 模型选择面板内多模态升级引导可见 |
| `agent_panel` | `panel` / `empty_state` / `session_drawer` / `agent_picker` / `settings_popover` | `core` / `navigation` | `option_value`（`sidebar \| floating`）、`work_id` | 右侧导演助手面板、空态示例卡、历史会话抽屉、模型选择器或设置浮层曝光 |
| `agent_card` | `choice_card` / `approval_card` | `core` | `work_id`、`chat_id`、`turn_id`（选择卡）或 `option_value`（审批类型） | Agent 返回结构化选择卡或危险操作审批卡 |
| `agent_error` | `paywall_cta` / `signin_cta` | `core` | `hook_id`（`agent_topup \| agent_upgrade \| agent_auth_signin`）、`entry_id`、`work_id` | Agent 面板出现余额不足 / 套餐受限 / 未登录引导卡。余额不足曝光用 option_value 区分发送前拦截（preflight）和执行时余额错误（server_402），前者不产生 turn_finished |
| `billing_toast` | `paywall_cta` | `core` | `hook_id`（`toast_billing_topup \| toast_billing_upgrade`）、`entry_id`、`work_id` | 全局计费告警 Toast 出现升级/充值 CTA |
| `session_expired_bar` | `banner` | `core` | `hook_id: 'session_expired_401'`、`entry_id`、`work_id` | 顶部全局会话过期恢复横幅可见 |

### 4.3 `draft_edited` 动笔事件

首页按账号和工作区在内存中隔离草稿 ID。切换后再返回可继续使用原草稿 ID，进入供应商设置时保留发起提交的 ID。仅附件或恢复草稿的提交重试沿用原 ID，清空或提交成功后重置。纯附件草稿移除最后一个附件后重置，仍有文字或附件时沿用原 ID，删除文字但保留附件后重新输入不重复计动笔。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `area` | `string` | `'home_composer'` |
| `input_kind` | `string` | `'text'` |
| `draft_id` | `string` | 单次输入草稿会话 UUID，与 `home_composer.launch_prompt` 串联 |
| `work_id` | `string` | 首页动笔时项目尚未创建，取 `toTrackingWorkId(draft_id)`。用 `draft_id` 连接 `work_created` 获取正式项目 ID，项目数统计排除草稿临时键 |
| `page` | `string` | 自动注入 `'home'` |

- 触发规则：仅在非输入法合成态（`!isComposing`）下从空白首次输入非空内容时触发一次，清空或提交后重置状态；**严禁上报输入正文与字数细节以外的敏感文本**。

### 4.4 `element_clicked` 点位清单（编译态注册表 `UI_CLICK_REGISTRY`）

所有按钮点击均受 [`shared/tracking-registry.ts`](../shared/tracking-registry.ts) 编译态强校验，自动附带 `ui_tier`（`core` / `navigation` / `utility`）、默认 `nav_target`、当前 `page` 与路由推导 `work_id`；同类按钮组通过 `option_value` 复用单一 `element` 防止枚举膨胀。

| `area` | `element` | `ui_tier` | 关键维度字段 | 触发入口 |
| --- | --- | --- | --- | --- |
| `desktop_update` | `prompt` | `utility` | `option_value`、`prompt_kind`、更新公参（见 4.6） | 原生更新对话框返回用户选择、用户点击就绪通知，或点击应用内卡片及设置里的重启按钮 |
| `sidebar` | `brand_logo` / `nav_item` / `open_pricing` / `open_account_menu` / `switch_theme` / `switch_locale` / `open_settings` / `open_shortcuts` / `open_feedback` / `open_help` | `navigation` / `core` / `utility` | `option_value`（导航项/主题/语言）、`nav_target`、`hook_id` | 首页左侧栏全部导航、社区入口、会员/账户菜单与右下角帮助 |
| `home_campaign` | `open_pricing` / `dismiss` | `core` / `utility` | 打开套餐页携带 `hook_id: 'home_campaign_pricing'` | 首页活动弹窗进入套餐页或关闭 |
| `home_banner` | `open_pricing` / `dismiss` | `core` / `utility` | 打开套餐页携带 `hook_id: 'home_banner_pricing'` | 顶部活动或默认模型推广横幅点击与关闭 |
| `home_banner` | `launch_seedance_banner` | `core` | `option_value: 'seedance_26_launch'`、`entry_id`、`nav_target: 'canvas'` | 首页 Seedance 2.6 动态横幅直达视频节点 |
| `home_banner` | `toggle_seedance_preview` | `utility` | `option_value: 'pause' \| 'play'` | 首页 Seedance 2.6 动态横幅预览暂停或播放 |
| `project_tab_bar` | `back_home` / `switch_project_tab` / `close_project_tab` / `open_project_switcher` / `open_feedback` / `open_github` | `navigation` / `core` / `utility` | `work_id`、`trigger`（`tab \| project_switcher \| host_select`） | 顶部全局项目标签栏回首页、切/关项目标签、项目下拉、问题反馈与 GitHub Star |
| `skill_marketplace` | `filter_category` | `core` | `category`（`'all'` 或分类组 ID） | 技能广场切换分类筛选 |
| `skill_marketplace` | `view_detail` | `core` | `skill_id`（自定义本地导入统一脱敏为 `'custom'`）、`category`、`origin`（`'official' \| 'hosted' \| 'custom'`） | 打开技能详情弹窗 |
| `skill_marketplace` | `install_skill` | `core` | `skill_id`（官方 ID、`'all'` 或 `'custom'`）、`host`、`scope`（`'single' \| 'all'`） | 安装单个或同步全部技能到本机 Agent 目录 |
| `skill_marketplace` | `toggle_skill` | `core` | `skill_id`（自定义脱敏为 `'custom'`）、`enabled`（boolean） | 启用或停用技能对 MCP 与 `/` 入口的开放 |
| `skill_marketplace` | `create_custom_skill` | `core` | `category`、`file_count`（不含命令、名称、描述、正文或本地路径） | 在本地工作室新建自定义 Skill 成功 |
| `skill_marketplace` | `import_custom_skill` | `core` | `category`、`file_count`（不含本地路径与自定义目录名） | 导入本地自定义 Skill 目录成功 |
| `skill_marketplace` | `mount_skill` | `core` | `skill_id`（自定义脱敏为 `'custom'`）、`source`（`'marketplace' \| 'home_slash' \| 'agent_slash'`） | 将技能挂载到创作页或画布 Agent 对话框 |
| `home_composer` | `open_import_menu` / `attach_files` / `attach_folder` / `import_files_to_canvas` / `link_folder` / `import_zip` / `open_mention` / `select_mention` / `open_slash` / `select_slash` / `open_agent_picker` / `select_agent` / `select_model` / `open_settings` / `switch_agent_mode` / `toggle_permission` / `select_aspect_ratio` / `starter_pill` / `launch_prompt` | `core` | `option_value`（归一化 Agent / 快捷指令 / 比例 / 示例 ID）、`model_id`、`draft_id`、`position`、`attachment_count`、`trigger` | 首页导演台全部输入工具、附件/导入、`@` 引用、`/` 指令、切智能体/模型、参数设置、示例词条与提交 |
| `featured_wall` | `view_all_templates` / `filter_category` / `filter_mode` / `open_template_detail` / `use_template` | `navigation` / `core` | `option_value`、`template_id`、`position`、`trigger` | 首页精选模板「全部模板」、分类/模式筛选、查看详情与直接使用模板 |
| `template_detail` | `use_template` / `dismiss` | `core` | `template_id` | 模板详情弹窗使用模板或主动关闭 |
| `project_create` / `project_import` / `projects` | `create_blank` / `link_folder` / `import_zip` / `download_bundle` | `core` | `trigger`、`work_id` | 各入口新建空白项目、关联目录、导入与下载项目包 |
| `usage` | `open_pricing` | `core` | `hook_id: 'settings_usage_pricing'` | 积分与用量页打开定价 |
| `canvas_header` | `rename_project` / `switch_canvas` / `create_canvas` / `open_canvas_switcher` / `delete_canvas` / `undo` / `redo` / `retry_sync` / `open_jobs` / `open_budget_models` / `open_pricing` / `open_billing` / `refresh_balance` / `switch_workspace` / `open_usage_settings` / `open_account_settings` / `reopen_agent` / `open_save_template` / `save_template` / `open_more_menu` / `open_export` | `core` / `navigation` / `utility` | `work_id`、`option_value`（`video \| bundle` / 模板品类）、`hook_id`、`trigger` | 工作区顶栏全局账户/余额浮层、画布二级顶栏按钮、「更多」菜单与工作区 Agent 悬浮入口（`reopen_agent`） |
| `canvas_left_rail` | `toggle_drawer` / `open_settings` / `open_shortcuts` / `open_help` | `navigation` / `utility` | `option_value`（`nodes \| materials \| assets \| add \| tools`）、`trigger`（`open \| close`）、`work_id` | 画布左侧 5 个抽屉开关与左下角设置/快捷键/帮助 |
| `canvas_bottom_bar` | `open_tool_menu` / `switch_tool_mode` / `switch_input_mode` / `open_view_menu` / `auto_layout` / `open_zoom_menu` / `set_zoom` / `fit_view` / `toggle_minimap` | `utility` / `navigation` | `option_value`（`select \| pan`、`auto \| trackpad \| mouse`、缩放档位、`on \| off`）、`work_id` | 画布底部控制条全量工具、布局、缩放、适应视口与小地图 |
| `canvas_create` | `add_node` / `add_preset_chain` | `core` | `node_type` / `option_value`、`trigger`（`empty_guide \| add_drawer \| quick_connect \| context_menu \| all_tools`）、`work_id` | 空画布卡片、抽屉、连线快建与右键菜单添加节点或预设链 |
| `canvas_run` | `run_node` / `run_selected` / `run_stale` / `run_all` / `cancel_job` / `run_blocked` | `core` | `node_type`、`option_value`、`work_id` | 节点停靠栏、多选条、右键菜单、底栏运行、取消或校验阻断。节点顶部的重新生成按钮和画布右键菜单的批量重新生成操作各记录一次 `run_stale`。底栏「运行当前分镜」记为 `run_selected`，附带 `option_value=current_shots`。「运行全部」无论从主按钮还是分支菜单触发，都只记一次 `run_all`。停靠栏提前拦截空提示词时记录一次 `run_blocked`，工作流有多项错误时只记录首个原因。因沿用被拒图片阻止运行时，`option_value` 为 `content_policy` |
| `node_dock` | `select_model` / `select_take` | `core` | `node_type`、`option_value`、`work_id` | 节点停靠栏切换模型或历史 Take |
| `canvas_node_error` | `node_402_topup` / `node_403_upgrade` / `open_byok` | `core` | `hook_id`、`entry_id`、`node_type`、`work_id` | 节点计费报错点击充值/升级或切换 BYOK |
| `template_quick_edit` | `select_step` / `dismiss` | `core` / `utility` | `work_id` | 模板快速编辑切步或关闭 |
| `stage3d` | `add_stage3d` / `open_sculta` / `open_director_3d` / `sync_cameras` / `build_scene` | `core` | `trigger`、`option_value`、`work_id` | 左侧 3D 场景按钮、3D 节点与 Sculta 工作室交互 |
| `remake` | `analyze_reference` / `draft_script` / `build_workflow` | `core` | `option_value`、`aspect_ratio`、`shot_count` | 短剧改编的分析、写剧本、创建工作流。旧版 `create_session`、`generate_cast`、`start_job` 已退出注册表 |
| `storyboard` | `stitch_all` | `core` | `work_id` | 故事板一键合成成片 |
| `interactive` | `create_story` / `import_canvas` / `switch_mode` / `play_story` / `swap_media` / `generate_media` / `canvas_sync` / `run_simulation` / `export_story` / `share_story` | `core` / `navigation` | `work_id`、`template_id`、`option_value`、`trigger` | 互动影游大厅与工作台建树、画布导入、模式切换、立即试玩、换片、节点 AI 生图/生视频、主画布精修同步、全路径模拟、离线导出与云端公开分享 |
| `workspace_chrome` / `overlay` | `switch_view_mode` / `open_modal` | `navigation` / `core` | `view_mode`、`nav_target`、`modal_kind`、`work_id` | 切换无限画布 / 故事板视图与打开 3D 导演/剪辑工作台/AI 扩图 |
| `agent_panel` | `open_session_drawer` / `create_session` / `compact_session` / `export_session_md` / `toggle_dock` / `starter_prompt` / `open_attach_menu` / `open_mention` / `open_slash` / `open_agent_picker` / `select_agent` / `select_model` / `open_settings` / `switch_agent_mode` / `toggle_permission` / `switch_followup_mode` / `send_message` / `stop_turn` | `core` / `navigation` / `utility` | `option_value`（归一化 Agent / 模式 / 策略 / 停靠态）、`model_id`、`position`、`trigger`（`button \| enter`）、`work_id`、`chat_id` | 右侧导演助手顶栏、空态示例卡、输入工具栏、切模型/策略与发送/中止 |
| `agent_card` | `confirm_choice` / `approve_tool` / `reject_tool` | `core` | `work_id`、`chat_id`、`turn_id` | 选择卡确认与危险操作审批通过/拒绝 |
| `agent_error` / `billing_toast` / `session_expired_bar` / `model_picker` | `signin_cta` / `agent_topup` / `agent_upgrade` / `toast_billing_topup` / `toast_billing_upgrade` / `dismiss` / `model_picker_upgrade` | `core` | `hook_id`、`entry_id`、出站参数、`work_id` | 各类报错卡、计费 Toast、会话过期条与模型选择器升级转化 |
| `pricing` | `switch_tab` / `switch_period` | `navigation` | 会员上下文、`option_value` | 手动切换到 `plans` / `wallet` 或 `month` / `year`，默认选中和重复点击不计 |
| `pricing` | `subscribe` / `manage_subscription` | `core` | 会员上下文、`plan_action`、订阅的 `target_plan`、外跳归因 | 点击订阅或管理订阅，每次只发一个外跳事件 |
| `pricing` | `top_up` / `custom_amount` / `contact_sales` | `core` | 充值上下文、金额或校验结果、`large_amount` | 发起充值、自定义金额编辑完成、联系销售 |
| `pricing` | `model_category` / `refresh_balance` | `navigation` / `utility` | `option_value` 或充值上下文 | 切换模型分类或手动刷新余额 |
| `provider_setup` / `pricing_modal` / `export_modal` | `open_byok` / `open_local_h3` / `continue_after_ready` / `open_pricing` / `open_upgrade` / `open_recharge` / `start_stitch` / `download_bundle` / `export_first_upgrade` / `dismiss_upgrade` / `dismiss` | `core` | `hook_id`、`entry_id`、`trigger`、`work_id` | 三大核心转化弹窗主动作、外链转化与对称关闭 |
| `mcp_hub` | `copy_config` / `run_self_check` / `install_host` / `uninstall_host` / `sync_all` | `core` | `option_value`（白名单宿主 ID / transport） | MCP Hub 一键安装/卸载、复制配置、自检与全量同步 |
| `settings_local_h3` / `settings_providers` / `settings_account` / `settings_usage` / `account` | `connect_local_h3` / `start_local_h3` / `save_provider` / `test_provider` / `open_go` / `open_console` / `manage_subscription` / `open_recharge` / `signin_click` / `signout_click` | `core` | `provider_id`、`hook_id`、`entry_id`、`work_id` | 本地 H3、供应商配置、官网/订阅跳转与全站登录/登出 |

桌面签名配置关闭定价时，隐藏的定价入口和付费按钮不产生点击或曝光。维护公告替换推广横幅期间不计入 `promo_banner`，公告正文不进入埋点。

**独立版会员转化**。会员上下文包含 `signed_in`、`current_plan`（未登录 guest、缺数据 unknown、未知档 other）、可用时的 `current_interval`、所选 `billing_interval`（month / year）以及有效活动的 `campaign_id`。当前套餐反映本工作区的状态，无法判断用户历史上是否付过费。切换周期记录切换后的值。活动 ID 取配置中的短标识，禁止发送标题、工作区 ID、名称或余额。面板和活动在前台可见时分别计一次，离开再进入重新计，倒计时、价格刷新和月年切换不重复计。会员配置解析前不记旧推广横幅、充值面板及受限提示，`recharge_blocked` 仅在充值提示可见时计入。

会员页沿用 `pricing_modal_upgrade` 的云端来源，按 `od_placement_id` 区分 `tv_membership_subscribe` 和 `tv_membership_manage`。订阅的 `plan_action` 取报价动作 purchase / upgrade / switch_to_yearly，`target_plan` 保留子档（如 ultra_200），`recommended_plan` 保留基础档。管理动作为 manage，不计订阅。活动订阅把活动标识作为 `utm_campaign`。TV 点击 `entry_id` 与外链 `od_entry_id` 一致，关联 AMR `checkout_payment_started.entry_id` 后按 `operation_id` 匹配 `workspace_billing_payment_result` 的 success，按订单去重。实际购买的套餐、周期和支付结果以 AMR 为准。未授权统计时使用无归因链接。

独立版 Pricing 入口使用 `element_clicked` 的 `open_pricing`，目标为 `nav_target=pricing`。侧栏链接和账号菜单使用 `sidebar_pricing`，首页横幅使用 `home_banner_pricing`，活动弹窗使用 `home_campaign_pricing`，画布使用 `canvas_header_pricing`。每次点击只上报一次。直接访问页面、轮询余额和返回窗口不补发点击事件。事件不含金额、工作区、登录意图或支付地址。

Seedance 2.6 活动沿用本页的 `home_banner` 和 `home_campaign` 事件。仅当 Prism 的 `tracking.campaignId` 命中 `seedance_26_launch` 时，曝光、点击套餐和关闭操作增加 `option_value=seedance_26_launch`。统计本次活动时按此值筛选，避免计入默认模型推广条。其他活动标识、素材地址、链接和文案不透传。

**Pricing 充值分析**（独立版，排除演示数据）

- 用 `page_view(page=pricing)` 统计到达，按会话关联入口。用 `pricing.top_up` 统计充值意向，每次有效操作生成一个 `entry_id`。未登录时 `next_step=login`，沿用该 ID 关联登录点击与结果。登录请求和浏览器授权等待期间忽略重复点击，失败后重试生成新 ID。已登录时记录 `amr` 或 `blocked`。禁用态的错误提示按 `recharge_blocked` 曝光统计。
- 充值上下文包括 `signed_in`、`recharge_kind`（first / repeat / unknown）和 `balance_band`（empty / under_10 / 10_to_99 / 100_plus / unknown）。首充资格优先，未返回首充标志且命中有效复充活动时记为 `repeat`，缺少资格信息时记为 `unknown`。余额不传精确值。金额按 `amount_kind` 区分 preset / custom，`amount_usd` 是所选本金，`estimated_bonus_cents` 是预估赠金（美分）。自定义金额达到 $1,000 时只记 `amount_band=1000_plus`。
- `custom_amount` 在用户编辑后失焦或提交时仅记一次。无效输入仅记校验分类（below_minimum / above_limit / invalid），不传输入内容。联系销售的 `large_amount` 按当前配置阈值计算。
- 用 `entry_id` 关联 `external_navigation_result(target=amr_recharge)`。按 `request_sent` 区分是否发起请求，按 `stage` 定位准备、弹窗、请求、响应、工作区变更或打开外链阶段。明确返回 409 `workspace_changed` 时记为 `aborted/scope_changed`，返回 409 `offer_changed` 或换金额核销发现旧单已付（`already_paid`）时记为 `aborted/response`，503 等请求失败记为 `failed/request`。结果为 `failed`、`aborted` 或 `dispatched`。最后一项仅代表客户端已发起跳转，无法判断 AMR/Stripe 是否加载或付款到账。新增事件不含工作区标识、订单编号、原始错误、登录凭证或目标链接。

### 4.5 服务端与 MCP 业务事件私参

- **统一错误分类 `error_category`**：由 [`classifyTrackingError`](../shared/tracking-config.ts) 优先解析结构化错误对象（`billing.code`、`authExpired`、`status`、`statusCode`、`linkStatus`、`code`），闭集枚举为：
  `insufficient_balance | tier_limit_exceeded | auth_expired | cancelled | timeout | auth | rate_limit | server_error | media_tool | not_found | validation | network | runtime | input_policy_rejected | output_policy_rejected | content_policy | unknown`（绝不传原始异常文本或 stderr）。
  消息中的显式状态码（如 `HTTP 503`、`status 502`、`AtlasCloud error (500)`）优先于网关报错字样和请求编号。没有显式状态码时，`Bad Gateway`、`Service Unavailable`、`Gateway Timeout` 等上游错误归为 `server_error`。HTTP 429 仍归为 `rate_limit`，普通请求超时仍归为 `timeout`。

- **自 0.1.4 起的口径变更**：以下上游 HTTP 5xx 统一改记为 `server_error`。跨版本对比 `rate_limit`、`timeout`、`network`、`runtime` 的趋势时，请以 0.1.4 为分界，按版本拆分查看，避免把分类变化误读为故障减少。

  | 0.1.4 之前的分类 | 自 0.1.4 起改记为 `server_error` 的错误 |
  | --- | --- |
  | `runtime` | 数值状态码或消息文本中的 HTTP 500–599 |
  | `rate_limit` | `AgentTurnError` 中 `linkStatus=503` 的错误 |
  | `timeout` | `Gateway Timeout` |
  | `network` | 含 `fetch` 的 5xx，如 `fal result fetch HTTP 503`、`Failed to fetch reference image (502)` |

- 策略拒绝互斥归类。提交或轮询明确拒绝输入图片（`InputImageSensitiveContentDetected*` 或 `content_policy_violation` 附输入图片标记）统一记为 `content_policy`，不采集图片、文件名或上游报错原文。其他输入提示词或素材命中 `input_policy` 等记为 `input_policy_rejected`，生成结果命中对应 Output 码记为 `output_policy_rejected`。仅有通用审核信号（如 `nsfw`、`safety_system`）或两侧同时出现时也记为 `content_policy`。界面与埋点共用分类函数。Link 在脱敏前检查对象、字符串及扁平错误字段，已分类的结果不再按截断后的展示文本重判。

- **`account_sign_in_result`**
  - `source_product`: 固定 `'opentv'`；`source_detail`: 固定 `'opentv_studio_login'`
  - `hook_id`: 白名单触点 ID（见第 5 节，缺省回退 `'settings_account_signin'`）
  - `entry_id`: 与前端 `element_viewed` / `account.signin_click` 共用的 UUID
  - `entry_occurred_at`: ISO-8601 UTC 时间戳
  - `outcome` 取 `success | failure | cancelled | timeout`，`duration_ms` 为整数毫秒。一个登录进程只上报一次终态，重复点击复用当前授权。重新开始会先取消旧进程。
  - 登录专用 `error_category` 仅在非成功时上报。用户取消、网页拒绝授权（`oauth_denied`）记 `cancelled`，授权过期、等待授权链接或确认超时记 `timeout`。浏览器启动失败后仍允许手动完成，若最终等待超时则记 `outcome=timeout` 和 `error_category=browser_open_error`。
  - 其他失败类别为 `network_error`、`browser_open_error`、`credential_persist_error`、`vela_binary_missing`、`invalid_authorization_url`、`invalid_state`、`runtime`（无法识别）。旧版连接器按已知诊断和退出码归类。
  - 可选 `exit_code` 为已知的进程退出码（整数）。可选 `auth_stage` 只取匹配本次尝试的 jsonl-v1 阶段 `attempt_started | device_auth_create_result | activation_ready | browser_open_result | device_authorization_result | token_exchange_result | credential_persist_result`。不上传授权 URL、设备码、原始输出、错误文本或凭据。
  - 登录终态附加 `auth_url_ready`（是否收到可信链接）、`auth_browser_result`（`unknown | success | failed`，启动成功不代表用户确认）和 `auth_stop_source`（`connector` 非零退出或信号、`cancel` 本地取消、`url_deadline` 等待链接超时、`login_deadline` 整体超时、`local` 本地校验或其他终态）。
  - 仅 `network_error` 有依据时附加 `auth_network_phase`（`create | poll`）与 `auth_network_reason`（`dns | refused | unreachable | timeout | tls | reset`）。未识别的原因省略，连接器的网络分类本身不能证明底层原因。
- **`work_created`**
  - 首页提交（含配置供应商后继续）可附带经 UUID 校验的 `draft_id`，不写入项目文件。
  - 从首页 Seedance 2.6 动态横幅创建项目时记录 `source='seedance_banner'` 并附带经 UUID 校验的 `entry_id`（不写入项目文件、不占用 `template_id`），用于将 `home_banner.seedance_banner` → `home_banner.launch_seedance_banner` → `work_created` → 下游同 `work_id` 的生成与付费事件完整串联；非白名单 `source` 回退为 `'blank'`。
  - `work_id` 为必填的匿名化项目 ID。从 0.1.5 起，用 Prism 模板 ZIP 新建项目时，每次分配独立的 `proj-<UUID>`，经 `toTrackingWorkId` 得到 `work_<16hex>`。按模板聚合用 `template_id`。在已有项目中添加模板画布沿用目标项目的 `work_id`。普通 ZIP 导入规则和已有项目 ID 不变，历史碰撞不回填。
  - `source`: `'blank' | 'home_prompt' | 'template' | 'link_folder' | 'import_zip' | 'remake' | 'adapt' | 'seedance_banner'`（必填，含项目模板、画布模板 `/canvases/from-template` 与首页 Seedance 横幅直达。当前短剧改编上报 `adapt`，`remake` 仅用于兼容历史翻拍数据。）
  - `caller`: `'ui' | 'agent' | 'external_mcp'`（必填）
  - `project_kind`: `string`（可选）；`template_id`: `string`（可选，官方原值 / 自建 `'custom'`）；`aspect_ratio`: `string`（可选）
- **生成和导出的采样与节流**。每个服务端或 MCP 跟踪实例对 `generation_started` 和 `export_started` 分别计数。每个 60 秒窗口前 60 次全报，之后每 10 次取 1 次，每类最多 120 条。拒绝采集的请求不计入窗口。终态沿用全量口径，每次执行只记录首个终态。计算开始到完成的转化率时，按执行 ID 关联已采样的开始事件和对应终态。费用汇总使用全部终态。
- **`generation_started` / `generation_finished`**（`WorkflowExecutor.runNode`、Sculta 3D 构建/渲染及 Remake/Retake）
  - `generation_id` 为单次执行 UUID。开始和终态均带执行 ID、节点类型、调用方、运行范围及可用关联键。工作流每个实际执行的节点单独计一次。命中缓存、仅取回已下单视频、启动前入参校验拒绝不另计。舞台预设实际构建 Sculta 模型时计一次，单改灯光、机位或复用现有模型不计。启动后的规格或版本冲突计失败。供应商预检异常沿用已有失败计数。
  - `work_id`: 项目 ID；`chat_id` / `turn_id`: 仅 Agent 触发时附带
  - `node_type`: `'text' | 'script' | 'director' | 'image' | 'video' | 'audio' | 'editor' | 'stage3d'`
  - 以下字段仅终态上报。`task_id` 为最后一次接受的 OpenDesign 媒体任务 ID（1–120 位英数字、下划线、连字符），`task_id_source=platform`。无合法上游 ID 时用本次 `generation_id`，`task_id_source=local`。不上传自定义接口返回的预测 ID。
  - `requested_count` 是本次请求的生成条数（1–4），`succeeded_count` 是本次成功写入节点历史的条数，`failed_count` 等于前两者之差，包含失败、取消和未执行的条数。单条也记录三个字段。每条按一次生成计数，末条版本聚合的资产和旧版本不重复计数。无画布节点的单条任务按既有终态判断成功。
  - `node_id` 仅用于关联同一节点的多次执行。对项目、画布、节点编号构成的 JSON 数组做 SHA-256，记录 64 位小写十六进制摘要。节点编号可由外部指定，禁止上报原值、节点名或提示词。无节点的任务省略该字段。
  - 视频终态的 `has_first_frame` 和 `has_last_frame` 分别表示是否发送首帧和尾帧。平台视频按提交载荷中的 `first_frame` 和 `last_frame` 角色计，风格参考图不算首帧。尚未提交时使用已解析的输入。无法判断时两项均省略，分析时要区分缺失和 `false`。
  - 节点失败沿用 `failure_stage`。按准备输入和模型解析 `prepare`、读取或校验素材 `read`、上传 `upload`、询价 `quote`、排队 `queue`、提交 `submit`、轮询 `poll`、直接生成 `generate`、下载 `download` 和保存 `save` 区分。只标记导致终止的操作。生图前参考图读取或校验失败由原先的 `prepare` 改记 `read`。可回退的询价失败不单独计失败。阶段细分不改变五段计时、工作流阶段或 `error_category`。未选模式时模型不可用，单节点记一次准备失败，整图预检记一次 `workflow_run_finished`（`preflight`，执行节点数为零）。
  - 仅平台媒体任务接单后，轮询返回明确失败终态时记录 `upstream_error_code`。从任务的 `error.code` 或字符串 `error` 取值，去除首尾空白，统一小写。允许值为 `insufficient_balance`、`insufficient_credits`、`tier_limit_exceeded`、`plan_required`、`forbidden`、`not_entitled`、`unauthorized`、`auth_expired`、`invalid_token`、`token_expired`、`rate_limited`、`rate_limit_exceeded`、`too_many_requests`、`video_concurrency_limit_exceeded`、`request_state_unknown`、`content_policy_violation`、`input_image_rejected`、`inputimagesensitivecontentdetected`。未知或缺失记 `other`。不提取 HTTP 错误正文、下载错误或异常消息，不上传上游原文。
  - 仅 `billing_route=local` 且已识别引擎时记录 `local_engine`（`h3c`、`h3-ncnn`、`comfyui`、`freevideo`、`sglang`、`tela`）。预检也能识别引擎，该字段不代表已启动进程。仅本地 `outcome=failure` 记录 `local_failure_source`，按失败操作区分 `weights`、`executable`、`input`、`output`、`backend_route`（后端接口返回 404/405，不能据此断定缺路由）、`backend_response`、`unsupported`、`unknown`。沿用原 `error_category`。本地 HTTP 失败记录已知状态，输入和输出下载优先按资源标记。结构化错误码 `LOCAL_OUTPUT_INVALID` 归入 `output`，不匹配消息文本。新字段均不含路径、响应正文、模型名、设备标识或凭据。
  - 本地 H3 生图额外区分四个 `local_failure_source`。引擎未启用、仍在加载或返回 503 记 `engine_not_ready`，仅支持视频、缺少生图节点、接口明确不允许 POST 或提交返回 404/405 记 `endpoint_unsupported`，提交返回 400/422 或 ComfyUI 明确拒绝工作流记 `invalid_request`，连接失败记 `connection_failed`。这四类分别使用 `local_image_` 加来源作为错误码。连接失败归为 `network`，503 归为 `server_error`，其余归为 `validation`。仅提交和探测失败保留实际 HTTP 错误状态，未观测到错误状态记 0。旧服务不提供可选探测接口时，仍以实际提交结果为准。取消与超时沿用原分类。
  - ComfyUI 拒绝视频工作流时沿用 `local_video_invalid_request`，归为 `validation`。已接收的任务执行失败时用 `comfy_execution_failed`，归为 `runtime`。节点编号仅用于界面提示，不作为 HTTP 状态或跟踪属性。
  - 本地 H3 视频提交的 `local_video_backend_response` 按 HTTP 状态分类，401/403 记 `auth`，429 记 `rate_limit`，5xx 记 `server_error`，其余（含 402）记 `runtime`。本地响应不推断云端余额、登录或套餐状态。
  - 本地 H3 视频在提交前检查内置工作流节点和可识别的模型清单。缺节点或提交返回 404/405 记 `endpoint_unsupported`，缺模型或提交返回 503 记 `engine_not_ready`，提交返回 400/422 或工作流被拒记 `invalid_request`，提交连接失败记 `connection_failed`。错误码前缀为 `local_video_`，分类同生图。上传失败记 `input`。预检缺失不伪造 HTTP 状态，探测不可用时仍按原流程提交。
  - 仅本地视频失败时按需记录 `local_missing_resource`，固定枚举为 `node`（未注册所需节点）、`model`（列表缺所需模型）、`endpoint`（提交接口返回 404/405，不能证明路由不存在）。普通 400 不推断缺失类型。该字段不含节点名、模型名、文件名、路径或错误正文。
  - Sculta 构建和渲染仅在失败时记录 `failure_stage=build | render | save`，从开始持久化文件到登记素材均为 `save`。按结构化错误码记录 `failure_reason=missing_input | engine_unavailable | unsupported | process | invalid_output | disk_full | permission | missing_file | other`，不解析脚本、日志或异常文本。
  - `http_status` 为结构化 HTTP 错误码或最后观测的 OpenDesign 媒体提交/轮询或主文本生成接口（含 AtlasCloud）状态码，未观测取 0。辅助审片不覆盖生成状态，图片提交重试前取消仍保留已观测的 503。HTTP 成功不等于生成成功，业务成功率用 `outcome`。`requeue_429_count` 只累计平台视频并发 429 确认重新入队的次数，排队通知、轮询重试及直接失败不计。
  - `t1_ms` 准备与上传、`t2_ms` 等待视频并发位、`t3_ms` 媒体提交、`t4_ms` 生成与轮询、`t5_ms` 结果下载与保存。使用单调时钟，各阶段多次进入累加，未进入记 0。无法拆分的直接调用计入 T4。五项取整之和为 `duration_ms`，终点为本次业务终态。
  - `model`: 归一化模型 ID（自定义供应商归一 `'custom_model'`，Sculta 固定 `'sculta-3d'`）；`model_provider`: 白名单供应商 ID（自定义 ID 按已解析的类型归类，`local-video` 记为 `local-minimax-h3`，`opendesign-account`、`openai-compatible` 等白名单类型沿用类型名，未知类型记为 `custom_byok`。Sculta 为 `'sculta'`）
  - `billing_route` 取 `platform | local | byok | unknown`。优先采用实际解析的供应商和模型，自定义 ID 的本地视频供应商按类型归入 `local`。画布本地编码 Agent 按 `local` 计费，保留明确的零费用，模型与供应商统一记 `local-agent`，不上传 Agent 名称。直接提取上一段尾帧时取 `local`，不沿用未调用的云供应商。缺失的 `model` / `model_provider` 取 `unknown`，对应 `model_unknown_reason` / `model_provider_unknown_reason` 取 `no_model_required | not_reported | failure | cancelled`，模型过滤另有 `redacted`。
  - `director` 节点使用平台默认文本模型时，即使生成请求因余额不足返回 402，仍记录 `billing_route=platform`、`model_provider=opendesign-account` 和已解析的 `model`（去掉 `opendesign:` 前缀）。计费通道由供应商决定，不能仅凭 402 推断。
  - `estimated_cost_usd` 有有效估值时为数字，免费或明确零费用保留 0。批量执行优先累计已结算金额（精确到小数点后六位），仅未报告金额的批次使用估值。Remake 同一关键帧多轮换角累计各轮费用，校验或保存失败仍保留已知费用。平台图片或音频生成成功且有结果链接时，在下载前保留可用估价，实际结算金额优先。视频成功回执的估价按批次去重，翻拍和补拍下载失败时也保留。未定价或未取得费用时取字符串 `unknown`，附 `estimated_cost_usd_unknown_reason=not_priced | failure | cancelled`。聚合费用使用 `TRY_CAST` 并单列未知占比，不用零补缺。
  - `attempt_no`: `number`（该节点第几次生成尝试，从 1 递增，便于区分首次生成与失败/不满意重试）
  - `caller`: `'ui' | 'agent' | 'external_mcp'`（必填）
  - `run_scope`: `'single_node' | 'workflow'`（必填，与 `caller` 正交，彻底补齐整图批量执行中子节点生成数据）
  - `duration_ms`: 整数毫秒；`estimated_cost_usd`: 最多 6 位小数；`outcome`: `'success' | 'failure' | 'cancelled'`；`error_category`: 仅非 `success` 时上报
- **`workflow_run_finished`**（`WorkflowExecutor.runWorkflow` 唯一发射点）
  - `work_id`: 项目 ID；`chat_id` / `turn_id`: 仅 Agent 触发时附带；`caller`: `'ui' | 'agent' | 'external_mcp'`
  - `total_nodes` / `executed_nodes` / `succeeded_nodes` / `failed_nodes` / `cancelled_nodes`: 节点计数明细
  - `duration_ms`: 整数毫秒；`outcome`: `'success' | 'failure' | 'cancelled'`；`error_category`: 仅非 `success` 时上报
  - 仅失败记录 `failure_stage=preflight | prepare | queue | submit | generate | save | workflow`。整图供应商预检失败记 `preflight`，无对应节点的工作流异常记 `workflow`。节点异常沿用该次生成最后所处的阶段，并附 `failed_node_type`（同上方节点类型枚举）和已开始执行时的 `failed_generation_id`（本地生成的 UUID，可关联 `generation_finished`）。继续执行的批次取首个失败，因失败停止的批次取导致停止的节点。成功和取消省略这些字段。
  - 失败的 `failure_reason` 只允许上述 Sculta 原因和四个本地生图来源，无已知结构化原因记 `other`。原有 `error_category` 与计数口径保留。禁止上传节点 ID、标签、供应商响应和原始错误。
- **`export_started` / `export_finished`**
  - `export_id` 为每次执行独立生成的 UUID，用于关联同一导出的开始与结束。排队未执行不计。仅终态包含耗时、结果、片段、字幕和错误字段。
  - `work_id`: 项目 ID；`export_kind`: `'video_stitch' | 'project_zip'`；`format`: `'mp4' | 'zip'`；`caller`: `'ui' | 'agent' | 'external_mcp'`
  - 界面拦下的空画面不提交导出。服务端复查时间线、已连接上游、指定路径或整画布时，缺少可合成画面的请求以 `clip_count=0` 和 `error_category=validation` 结束。
  - HTTP 成片导出时，素材路径解析失败或文件缺失、不可读记 `error_category=asset_read`。旧数据中路径解析失败可能落在 `runtime`、`not_found` 等类别，文件校验失败多记 `validation`，不能仅凭旧值回填。解析中断时省略 `clip_count`，避免把部分计数当成总数。解析完成后仍报实际片段数。不上报文件名、路径或异常原文。Agent 和 MCP 在素材校验通过后才开始记录导出。
  - 覆盖完整 `POST .../stitch`（含 pre-stitch 校验失败）、`POST .../export`、Remake 成片拼接与自动补拍重拼，以及 MCP 导出/合成。
  - `duration_ms`: 整数毫秒；`outcome`: `'success' | 'failure' | 'cancelled'`；`clip_count` / `has_subtitles`（仅 `video_stitch`）；`error_category`: 仅非 `success` 时上报
- **`turn_finished`**
  - 仅 `agent_id=dsh` 且 `outcome=failure` 时按内部错误代码附加 `dsh_stage` / `dsh_reason`。允许的组合为 `discovery` → `cli_unavailable`，`config` → `missing_provider | config_error`，`launch` → `launch_error`，`exit` → `missing_credential | terminal_error | reported_error | nonzero_exit | empty_output | timeout`。未知错误省略两字段，保留 `error_category`。不推断登录状态，不发送 CLI 输出、配置、路径或标识。
  - 异步 `/turn`、阻塞式 `/messages` 与队列排空使用同一计数规则；预检拒绝、入队与 `steer` 追加不另计。
  - 仅在内存中保留提交时已校验的 `trackingContext` 与账号归因，不落盘、不进 SSE；服务重启后失去归因的队列任务不补报。
  - `work_id` / `chat_id` / `turn_id`: 关联键；`agent_id`（内建 ID 或 `'custom'`）；`agent_mode`: `'auto' | 'plan' | 'canvas-only'`
  - `model_id` / `billing_route`: 归一化 Agent 模型与计费通道。原生轮次优先使用实际绑定的文本供应商，其次用模型前缀，取 `platform | byok | local`，外部 CLI 等无法判断时取 `unknown`。
  - `execution_turn_id` 关联执行中的工具及生成事件的 `turn_id`。原 `turn_id` 仍可用末条助手消息 ID 关联反馈。
  - `tool_call_count` / `tool_failure_count` / `attachment_count`: 轮次工具与附件统计
  - `is_work_modified` / `had_choice_card` / `had_approval_card`: 是否实际修改画布/文件、是否产出选择卡或审批卡
  - `ttft_ms` 从轮次执行开始至首个非空白助手正文增量（整数毫秒），排除排队，不计思考增量。无流式正文时省略。
  - `duration_ms`: 轮次实际执行耗时（不含排队等待）；`outcome`: `'success' | 'failure' | 'cancelled'`（用户主动停止记 `outcome: 'cancelled'` 且 `error_category: 'cancelled'`）；`error_category`: 仅非 `success` 时上报
- **`feedback_submitted`**
  - `submission_id`: 每次提交生成的 UUID v4；`feedback_id`: `<chat_id>:<turn_id>`；`feedback_scene`: 固定 `'turn'`
  - `action`: `'rate' | 'update'`（首次评价 vs 修改评价）；`rating`: `'positive' | 'negative'`
  - `reason_tags`: 白名单枚举数组（`accurate | good_workflow | off_target | too_slow | wrong_workflow | other`）；`has_note`: `boolean`（绝不上报备注正文）
  - `work_id` / `chat_id` / `turn_id`: 关联键
- **`tool_call_finished`**
  - `work_id` 优先取绑定项目，其次取工具参数或创建结果，按项目规则匿名化。仅默认使用当前项目的 3D 工具继承会话选择。`chat_id` 和 `turn_id` 只读 Studio TurnGuard。无对应上下文时三者各自取 `none`，不参与关联。
  - `client_app` 取 HTTP 会话或 stdio 连接初始化的 `clientInfo.name`。仅允许 `claude-code | claude-desktop | claude | codex | cursor | opencode | antigravity | workbuddy | windsurf | vscode | trae | kiro | dsh | hermes`，含 `codex-mcp-client`、`claude-ai`、`Visual Studio Code` 别名。未知名称记 `other`，缺省记 `none`。无效工具名记 `unknown`。
  - `tool_name`: `opentv_*` MCP 工具名；`transport`: `'http' | 'stdio'`；`duration_ms`: 整数毫秒；`outcome`: `'success' | 'failure'`；`error_category`: 仅失败时上报。
  - 外部 HTTP / stdio 的 `opentv_run_node` 和 `opentv_import_asset` 在公共工具层每次调用结束时记录一次，排除 Studio 轮次及协议层提前拒绝。`mcp_attempts` 为 0（未进入处理函数）或 1（已进入），不统计供应商尝试。`mcp_keyed` 仅表示是否有非空幂等键，导入固定为 false，不记录键值。
  - `mcp_retry_action` 取 `none`（成功）、`fix_input`（参数校验失败或输入图片被拒）、`refresh_canvas`（版本冲突）、`cancelled`（取消后失败）、`retry_later`（派发前 EBUSY 或视频节点已被占用）或 `check_state`（其他失败）。只有 retry_later 允许调用方稍后重试。取消与断线均不能证明上游未扣费，重新操作前请核对任务与素材。外部 run_node 的执行器终态为取消时（包括停服、客户端断开），generation_finished 保留 cancelled，tool_call_finished 保留 failure，两者 error_category 统一为 cancelled，工具动作也为 cancelled。单纯提供方超时、结果未明仍为 check_state。
  - Studio 托管 CLI Agent 通过 `POST /mcp?turn=...` 调用时复用发起轮次 `surface`；进程内 Pi Agent 调用通过 `skipToolCallTracking` 跳过，不与 `turn_finished` 混计。

#### Agent 与 MCP 连接结果

`agent_connect_finished` 每次操作记录一次 `action=inspect / mcp_check / mcp_setup / mcp_sync / auto_connect`、`outcome=success / failure` 和整数毫秒 `duration_ms`，失败另记有界 `error_category`，检查、配置、同步返回失败且未抛出异常时记为 `unknown`。检测成功指已检测到安装、无发现错误且未明确缺少认证。检查须所选传输均通过，配置如有验证则计入验证结果。跳过预演、无实际连接的自动扫描和未执行的同步。启动自动连接使用 server，用户请求沿用请求上下文和 DNT。不传 Agent 名称、宿主、端点、配置或输出。

只有 `inspect` 和 `auto_connect` 失败时附带闭集 `connection_reason`。旧版本缺失该字段时不可反推原因。

- `inspect` 按请求计数。调用方取消记 `cancelled`（类别同名），不改变其他共享探测者的结果。未解析到可执行文件记 `not_detected`（`not_found`），可能未安装或不在可搜索路径。发现报错或状态 failed 记 `discovery_failed`（`runtime`），明确需要认证记 `auth_missing`（`auth`）。未知认证本身不构成失败。分析探测故障时单列未检测到、需认证和取消，原始失败仍保留。
- `auto_connect` 按启动批次计数。存在失败且本次有新连接记 `partial_failure`，仅有失败和可能的跳过记 `host_failed`，两者类别均为 `runtime`。无成功也无失败的扫描不计。
- 两者抛出的异常记 `exception`，类别沿用统一分类器，已取消的检测请求优先记取消。

### 4.6 桌面更新

主进程通过 [`updateTracking.ts`](../desktop/src/updateTracking.ts) 复用 `OpenTvTracker`，本机服务停止后仍能记录安装错误。打包的 stable 和 test 更新渠道共用同一流程，开发版、none 渠道、Test API 不上报。主进程按本机服务的配置路径检查用户授权，沿用环境禁用、测试静默和配置损坏时停报的规则。

所有更新事件均附带 `surface=desktop`、`current_version`、`target_version`、`platform`、`arch`、`update_source`、`release_channel`（均按实际更新渠道取 stable 或 test）。test 渠道额外允许数字后缀 `-test.N`，其余版本只保留三段数字，去掉可选前缀 `v`，未知或不合规时填 `unknown`。错误大类沿用 `error_category`，取值限定为 `network`、`checksum`、`signature`、`disk`、`other`、`not_applied`（仅安装确认），以及 `notification_disabled`、`platform_unavailable`、`dropped`（仅就绪通知展示失败）。不传异常原文、日志、路径、用户名、URL 或查询参数。

| 事件 | 计数与属性 |
| --- | --- |
| `desktop_update_check_started`、`desktop_update_check_finished` | 两者都带 `trigger`，取首次发起的 `startup`、`scheduled`（每四小时随机浮动 ±15 分钟与唤醒复查）或 `manual`。并发加入同一次检查只计一次。`metadata_only=true` 表示仅检查元数据，包括已有就绪版本时的定时复查、便携版和 AppImage。手动操作也复查就绪版本。安装前的安全复查不独立上报。结束时带整数毫秒 `duration_ms`（检查开始到元数据返回或失败）及 `outcome=current / available / failure`，发现新版后下载失败不改变检查结果。仅检查失败附带 `check_failure`，不改变原有 `error_category`。清单缺失为 `manifest_404`，响应解析或版本非法为 `manifest_invalid`，文件约束不符为 `invalid_files`，本地配置缺失或损坏为 `config_missing`、`config_invalid`，发布者校验失败为 `publisher`。其余限定为 `certificate`、`proxy`、`timeout`、`aborted`、`network`、`disk`、`empty_result`（检查未返回结果）、`unknown`。 |
| `desktop_update_download_started` | 仅自动下载路径在发现新版后记录一次，含校验缓存包，不含已有就绪包的元数据复检。 |
| `desktop_update_download_finished` | `outcome=success / failure`、整数毫秒 `duration_ms`、布尔值 `differential`。根据 electron-updater 6.8 的差分与回退日志前缀在本地判断，回退全量或未观察到差分时为 `false`。`transferred_bytes` 和 `total_bytes` 是最后一次下载进度回调的已传输字节及计划传输字节（差分时为增量，回退时为全量），无进度回调则不传。download_mode 取 unobserved（无信号）、no_cache（Mac 缺旧 ZIP）、delta（差分）、fallback（差分回退）。失败时 download_failure 仅取 connection、timeout、http_4xx、http_5xx、cancelled、other，描述末次失败。download_retry 标识本次下载由延迟自动复查触发。普通后台下载遇到明确的瞬时连接错误、超时或 HTTP 5xx 时，30 秒后至多复查一次，原失败仍保留。全量下载收到 HTTP 4xx 或 5xx 时，`error_category` 记为 `network`，不采集下载地址、响应文本或状态码。macOS 下载完成指 ZIP 摘要已校验，Squirrel 验签延至安装前。复用已暂存版本或交给浏览器下载不计。 |
| `element_viewed`、`element_clicked` | `area=desktop_update`、`element=prompt`、`ui_tier=utility`、`page=other`、`prompt_kind=restart / release / notification / banner / settings`。静音通知以系统 `show` 为曝光，通知本体和操作按钮点击合计一次 `restart_install`。`banner` 是主窗口里的「新版本已就绪」常驻卡片：更新下载并校验完成且没有最低版本强制升级时显示，与系统通知是否弹出无关。每段可见期（就绪后首次显示、稍后到期再现、换版本或下次启动）只记一次曝光，渲染进程重载或重开窗口不重复计；点击记 `restart_install`、`later` 或 `skip_version`，卡片和重启对话框的 `skip_version` 表示暂不自动安装此版本，`later` 让本版本卡片隐藏 24 小时或到下次启动，到期由定时器、Mac 唤醒或窗口重新获得焦点触发再现。同一版本累计最多曝光 3 次，达到上限并收起后只保留可展开的小标记，不重复计曝光（跨启动计数，用户数据目录的 `update-reminders.json` 只记版本号和次数），设置里也保留状态和重启按钮。`settings` 是设置「关于」里的重启按钮，只记点击不记曝光。两者都由 Electron 主进程经更新埋点上报，受同一遥测同意控制；点击重启后按正常的 `install_started` 流程计安装，有任务运行而被拒绝时没有后续安装事件。点击的 `option_value` 为 `restart_install / later / open_download / skip_version`，仅打开下载页时 `nav_target=external`，其余为 `none`。 |
| `desktop_update_prompt_failed` | `outcome=failure`、`prompt_kind`、`action=show / open / skip`。打开下载页失败仍保留用户的点击意图。`prompt_kind=notification` 时 `error_category` 只取有界类别：`notification_disabled`（Windows 设置或应用能力阻止通知 0x803E0111 / 0x803E0112 / 0x803E0114，macOS 未授权通知）、`platform_unavailable`（通知平台不可用 0x803E0105 或权限不足 0x803E0208）、`dropped`（未展示即被丢弃 0x803E0207），其余为 `other`；不上报 Electron 返回的原文。通知失败或系统不支持通知时，应用内就绪卡片照常显示。 |
| `desktop_update_install_skipped` | `reason=location / offline / withdrawn`。位置不符合且有可用更新时才记 location 跳过。macOS 预检和检查事件携带有界 `install_location=applications / volume / translocated / outside / read_only`，无本地路径。退出复检离线或 3 秒超时只跳过安装。立即重启时仍按原口径上报复检错误。Windows 启动补装附 `install_mode=startup`，复用 `offline`（复查离线或 3 秒超时）和 `withdrawn`（撤回、替换或灰度未命中），另有 `not_newer`（版本不高）、`elevation`（需提权或无法确认按用户安装）、`launch_args`（打开参数或复查期间收到激活请求）、`already_attempted`（该版本已尝试）、`policy`（紧急控制、最低版本或策略不可用）、`verification`（缓存、清单或签名校验失败）、`busy`（无法确认服务空闲）、`storage`（无法写入防循环标记）。不发送路径、参数、签名或错误原文。 |
| `desktop_update_install_started` | 同进程内成功下载后再安装时附 `time_since_download_ms`（单调时钟整数毫秒，含缓存命中后的等待时间）。停止本机服务后，按首个已就绪版本记录 `install_mode=quit / restart / startup`（正常退出 / 立即重启 / Windows 冷启动补装）。用户数据目录的 `pending-update.json` 记录目标版本、方式、来源版本、开始时间和必要的补报状态。安装前复查不通过时取消安装。三种方式均在停止服务前排空一次。启动补装只复查已有缓存，不重复计检查和下载。停服失败不记开始，成功后将开始事件和下载等待时间写入固定用户目录，下一进程按原 ID 依次补报开始和结果。没有标记时不补报。开始和完成事件各自持久化随机 UUID，重试沿用相同的 SDK 事件 ID，采集端可按 ID 去重。 |
| `desktop_update_install_finished` | `install_mode`、`outcome=success / failure`。附 `from_version` 和从安装开始到首启或报错的 `duration_ms`（含用户等待时间，时钟回拨按零计）。旧标记无来源时记 unknown，缺时间则不传耗时。下次启动消费标记并立即排空，运行版本匹配才记成功。首次启动先原子写入独立的 `pending-update-results.json`，保留最近 8 次首次观察结果和时间供补报。每个结果最多在 3 次启动中尝试，超过上限后丢弃并记日志。确认排空或撤回授权后删除，不覆盖新安装标记。仅完成事件附带白名单字段 `install_evidence`。命中目标为 `target_version`，明确报错为 `reported_error`（仅安装环节收到 EBUSY 或 ERROR_SHARING_VIOLATION 才记 `error_category=file_busy`）。版本不匹配时，仍运行来源版本为 `source_version`，运行其他版本为 `other_version`，缺少来源为 `unknown_source`。等待退出或尚未首启且无明确错误时不推断结果。两个有效版本不符且无已知错误时记 `failure / not_applied`，无法区分安装器失败、取消和手动换版。已知错误优先，授权撤回或标记非法时丢弃。立即重启时，联网复核失败、Squirrel 验签失败或停止服务失败直接记录失败。停服后发生的安装错误沿用原 ID 记入标记，下次启动补报。安装前复核报错可以没有对应的 `install_started`，撤回或替换安装包不算安装失败。停服后补发的安装开始和已知错误使用原进程会话，首启观察的结果保留首次观察时的会话。旧标记缺少会话或 UUID 无效时仍保留失败事实，`identity.session_id` 为 null，省略 `context.custom.tracert_session_id`。未确认的安装没有终态。启动补装后仍是旧版且无已知错误时沿用 `not_applied`。用户目录下独立的空文件 `startup-install-<版本>` 保证每个目标版本最多补装一次，关闭遥测时仍生效，不用于上报。 |

### 4.7 桌面启动与会话健康

[主进程](../desktop/src/main.ts) 获得单实例锁后，启动、会话和原生更新共用一个 [OpenTvTracker](../desktop/src/desktopTracking.ts)。健康事件带 `surface=desktop`、`current_version`（三段数字，可带 `-test.N` 后缀，N 为 1–9 位数字。去除可选前缀 `v`，无法解析时为 `unknown`）、`release_channel`（`stable` 正式构建或 `candidate` 测试渠道、关闭更新或可切环境的候选构建）、`platform`、`arch`。分发来源另用已有的 `first_utm_source`。候选包只有使用 Prod API 时才可能记录健康事件。更新渠道独立选择，stable 和 test 渠道均可上报更新事件。开发版、Test API、CI、环境禁用、缺少站点配置或配置损坏均停报。首次安装还没有 config.json 时沿用使用统计默认开启的规则，不另设诊断通道。

- 从 0.1.4 起，`desktop_launch_finished` 新增 `launch_type`，枚举值为 `cold`（进程首次启动）和 `warm`（同一进程内重新打开窗口或从后台唤起）。看板按 `launch_type` 分组。计算进程启动次数、成功率和分阶段耗时只取 `cold`，单独统计 `warm` 次数。历史无此字段的数据单列，不能用 `startup_type` 推断。
- `launch_type=cold` 每个主进程至多一次，已有用户配置也算冷启动。首次 `loadURL` 成功且窗口已在 `ready-to-show` 显示后记 `outcome=success`。以进程启动为零点，`electron_ready_ms`、`sidecar_ready_ms`、`window_revealed_ms` 是各节点累计整数毫秒，`duration_ms` 为到终态的总耗时。该指标衡量窗口启动，不代表 React 已可交互。失败和下次启动补报的原进程启动结果也标为 `cold`。
- `launch_type=warm` 仅记录成功唤起（`outcome=success`）。macOS 关闭最后一个窗口后从 Dock 重开，等新窗口显示且工作区加载成功。已有窗口在后台、隐藏或最小化时，应用激活、`opendesign-tv://` 深链或第二实例转交等外部请求使主窗口重新获得焦点，计一次。一次唤起中的恢复、聚焦、导航合计一次。普通切换焦点、前台内导航、启动时随进程传入的链接不额外计数。热启动沿用原 `identity.session_id`，不创建会话、不重复发送 `desktop_startup` 或 `desktop_session_ended`，不带冷启动耗时和首帧数据。
- `startup_type=cold / warm` 保留 4.8 的配置判定，始终反映进程启动前 Chromium Preferences 是否存在。冷启动成功时另附 `home_interactive_ms`，沿用字段名表示首页或直达画布首次可交互的近似值。窗口启动耗时和运行状态在加载、显示时确定，仅发送等待首帧，最多等 10 秒。超时、观察失败、关闭、崩溃或首次热唤起时先报已有结果，缺失值不填 0，不因晚到首帧重报。等待首帧时若主进程意外退出，下次同渠道启动按原会话补报成功及已到达节点耗时。旧版中断记录可能没有 `startup_type`。
- 启动异常记 `outcome=failure`、`failure_stage=electron / sidecar / window`、`classifyTrackingError` 分类的 `error_category` 和已到达节点耗时，退出前最多排空 1 秒。若进程消失且只留下启动阶段，下次启动补记 `error_category=interrupted`，不推测耗时。用户确认退出或关闭尚在加载的窗口后取消启动记录，不算失败。选择「留下」则继续记录启动结果。启动失败不再计入运行期会话。
- 仅当本次 `desktop_launch_finished` 为 `cold`、`failure`、`failure_stage=sidecar` 且有明确首因时，附加以下字段。原 `error_category` 仍按原始异常分类。主动取消仍沿用取消逻辑，不新增事件。补报和其他阶段不推断字段。
  - `sidecar_failure` 为入口缺失 `entry`、端口探测异常 `port`、进程创建失败 `spawn`、就绪前退出 `exit`、IPC 断连 `disconnect`、就绪地址不匹配 `origin`、超时 `timeout`、启动取消异常 `cancelled` 或已创建进程的通信错误 `ipc`。取首次失败，断连可能先于退出。
  - `sidecar_errno` 仅记录系统错误码 `ENOENT/EACCES/EPERM/EADDRINUSE/EADDRNOTAVAIL/EMFILE/ENFILE/ENOMEM/EAGAIN/other`。退出或断连前收到的 `startup_failed` 可提供此码，例如绑定失败。两端均按白名单过滤。
  - `sidecar_exit` 在确认子进程退出时记录 `zero/nonzero/SIGKILL/SIGTERM/SIGABRT/SIGSEGV/other`。即使先断连也保留后续退出事实。
  - `sidecar_stop_action=none/shutdown/term/kill` 分别表示未清理、尝试 IPC 关闭、尝试 SIGTERM、尝试强杀，取最后一次父进程动作。失败后的清理有结果时单列 `sidecar_cleanup=clean/forced/abnormal/unconfirmed`。`forced` 要求强杀请求提交成功且已确认进程退出。提交或退出未获确认时记 `unconfirmed`。不能从信号推断来源，也不能从提交成功推断退出原因。清理不改首因。不传具体端口、地址、异常文本、凭据、路径或进程标识。
- `desktop_session_ended` 在下次同渠道启动时回报已成功启动的上一会话。按事件属性 `current_version`、`arch` 和原 `identity.session_id` 归属，采集时的 `context.app_version` 可能已升级。接受三段数字版本及其 `-test.N` 后缀（N 为 1–9 位数字），可带前缀 `v`。版本无法解析时，当次启动记为 `unknown`，下次启动丢弃无法归属版本的记录。主窗口渲染器 `crashed` / `oom` 或未正常退出且期间发现新 Crashpad `.dmp` 记 `status=crashed`。正常退出、系统关机或注销沿用 `status=exited`。无崩溃证据的非正常退出记 `abnormal`，单独观察。只检查文件时间，不读内容、不传文件名或路径。检查本地 Crashpad 目录及当前渠道独立的上传目录。Crashpad 启动失败或转储已清理时，主进程崩溃可能落入 `abnormal`。
  - 例如，`0.1.3-test.27` 启动成功后渲染器崩溃，升级到 `0.1.4-test.1` 再启动时，补报的 `desktop_session_ended` 仍取 `current_version=0.1.3-test.27` 和原启动会话 ID，`status=crashed`。
  - `end_reason` 仅取固定枚举。正常结束按首次确认事件记为 `app_quit`、`windows_session_end`（Windows 任一存活窗口确认系统会话结束）或 `power_shutdown`（macOS/Linux），旧记录或原因无效时为 `unknown`。关机询问、取消、休眠、唤醒及更新请求均不确认退出。退出过程中，仍关联主窗口的渲染器在确认结束前发生崩溃或内存不足时，保留证据且不重载窗口。正常销毁、退出中的 killed 和主动强制重载不算崩溃。确认结束后到达的故障保留独立诊断，不改写会话。渲染器崩溃证据优先，按最近一次记 `renderer_crash` 或 `renderer_oom`，旧记录或原因无效时为 `renderer_unknown`。遗留 running 标记有转储记 `crash_dump`，否则记 `unclean`，无法区分强杀、断电和无转储崩溃。
  - `session_duration_ms` 为上次会话的非负整数毫秒数。正常结束用进程运行时长，渲染器崩溃后未退出时用最后记录的崩溃时长，只有转储时用会话内最后一次转储修改时间估算。旧记录或异常中断无法确定时为 `null`，不把两次启动之间的停机时间算入。
  - `process_role` 取 `main`（正常退出）、`renderer`（主窗口渲染器崩溃或内存不足）、`unknown`（只有转储或异常中断）。不从转储文件名推断进程。
  - `incident_id` 为上次启动生成的随机诊断编号，与该次 Sentry 事件的同名标签一致。旧记录缺少编号或格式不合法时省略，不补用本次启动的编号。
- 用户数据目录 `desktop-session.json` 只保留一条记录（随机会话 UUID、启动时间、版本、渠道、架构、状态、诊断编号、已知时长、启动类型和等待首帧期间的启动耗时）。复用现有匿名安装身份，不新增设备标识。写入、发送和退出时复核授权。检测到撤回、渠道不符或记录损坏时丢弃，不在恢复授权后补发。没有再次启动、创建记录前退出、离线或磁盘故障均可能缺样。

- `desktop_recovery_event` 在主窗口加载完成或重新显示 15 秒后检查 React 根节点，间隔 5 秒在同一路由复核。仅在前台、服务正常、文档加载完成且未挂载画布保存钩子时检查。如果根节点没有可见子元素和文字（忽略隐藏的工具提示），或只剩初始样式和静态启动画面，走已有的保存保护请求重载，每个窗口最多一次。事件只表示尝试，`reason=blank_screen`、`action=reload`，不采集页面内容。撤销使用统计不关闭自愈。

### 4.8 渲染长帧、桌面启动、内存与稳定性

使用统计授权有效时，桌面 sidecar 和渲染器各独立抽样 5%，首次均等满一分钟，各自每分钟最多一条。两项都走现有 Tracert 队列，沿用环境隔离和撤销授权规则。

- `daemon-health` 仅传 V8 `heap_used_bytes`、`heap_limit_bytes` 和两者之比的整数百分数 `heap_usage_pct`。不含快照。
- `desktop_fps_sample` 的 `fps` 为两秒内 requestAnimationFrame 间隔数除以实际秒数后取整。隐藏或撤销时丢弃当前窗口，达到五秒的异常窗口不计。

`renderer_long_frame` 适用于 Web 与桌面渲染进程。以下四个 `desktop_*` 事件由稳定版主进程复用原生更新的 `OpenTvTracker`、授权和环境检查，都带 `platform`、`arch` 和 `surface=desktop`。开发版、候选版和自动化测试不发送这四个事件。无项目内容、路径、PID、堆快照或新增持久标识。

- `renderer_long_frame` 在使用统计开启后观察 ≥50 ms 的长动画帧，批次内取最长一帧。字段为 `kind=loaf`、`duration_ms`、`blocking_ms`（毫秒取整，上限 60000）、`bundle`（耗时最长的脚本，限 index、CanvasPage、canvas-core、vendor-react、vendor-xyflow、vendor-three-core、vendor-ui、other）。不记录脚本 URL、哈希、函数名或代码。无 LoAF 时回退为 `kind=longtask`，只附耗时。与 SDK 自动汇总的 page_performance 分开分析，不相加。
- 正式桌面渠道的 `desktop_stall` 按 `process_role=main|sidecar|renderer` 限频，`stall_reason` 为主进程与 sidecar 的 `event_loop_stall` 或渲染器的 `unresponsive`，`duration_ms` 上限 60000。主进程和 sidecar 每 30 秒检查一次事件循环延迟峰值（>2000 ms），渲染器取无响应对话框的 10000 ms 下限。系统唤醒后 30 秒内忽略。新授权不回传跨越授权时刻的采样窗口。本地 watchdog 记录的 ts 为采样窗口起点，仅用于本机 IPC 授权检查，不附加到上报事件。基础诊断在此基础上再应用下文的每日限额，向 Sentry 发送非致命异常，按 `fingerprint=[process_role, stall_reason]` 分组，不覆盖崩溃标记。使用统计独立发送同一角色和原因，无需 Sentry 收到事件。
- 正式桌面渠道的 `desktop_sidecar_health` 用 `state=down|recovered` 表示首次就绪后的服务中断和恢复，连续重试不重复计算。滚动五分钟内最多记录五次中断及其恢复，`outages_5m` 为中断发生时的窗口计数，恢复事件沿用同一计数和采样决定，`flapping` 在三次及以上为 true。撤销使用统计清空计数。
- `desktop_startup` 每个进程最多一次。以 Node 单调时钟原点为零，记录 `process_entry_ms`、`electron_ready_ms`、`sidecar_spawn_ms`、`sidecar_ready_ms`、`window_shown_ms`、`home_interactive_ms`，单位为毫秒。窗口创建即显示，服务与窗口的先后顺序可变。首页或画布挂载并经过两帧、元素可见时记录最后一项，作为可交互近似值。首个窗口加载后 30 秒内未观察到这两类页面时不计入。启动前已有 Chromium Preferences 时 `startup_type=warm`，否则为 `cold`，仅区分已有和新建配置，无法判断 OS 页缓存。
- `desktop_memory_sample` 在主进程启动时以 5% 的概率抽样一次，整个进程沿用同一结果。未命中时不启动定时器、不加载采样模块。命中的进程在采样器初始化 30 秒后首次尝试。每次尝试结束后至少等待 60 秒，每个主进程每分钟最多上报一条。记录 `uptime_ms` 和以字节计的 `main_rss_bytes`、`renderer_rss_bytes`、`gpu_rss_bytes`、`utility_rss_bytes`、`sidecar_rss_bytes`。同类 Chromium 进程按工作集求和，缺失的项省略。遥测关闭或授权撤回后立即停采停报。主进程在加载模块前后和子进程 RSS 返回后复核授权，丢弃等待期间失去授权的样本。恢复授权后沿用原抽样结果，不补发。

---

## 5. UTM 归因与出站转化链路（对齐公司 OpenDesign / AMR 数仓规范）

### 5.1 入站 UTM 采集、白名单校验与双层持久化

1. **支持参数与字符白名单**（实现见 [`shared/tracking-config.ts`](../shared/tracking-config.ts)）：
   - `utm_source`：`^[A-Za-z0-9_.-]{1,64}$`
   - `utm_medium` / `utm_campaign` / `utm_content` / `utm_term` / `ref`：`^[A-Za-z0-9_.-]{1,128}$`
   - `referring_domain`：自动解析外部 HTTP(S) `document.referrer` 的纯域名（同源忽略、丢弃路径与 query，防 PII 泄露）
   - 任何含空白、邮箱、路径斜杠、HTML/脚本字符或超长字符串的参数都会被直接丢弃，绝不落盘也不上报。
2. **Web / Electron Renderer 双层存储**（实现见 [`web/src/tracking/tracert.ts`](../web/src/tracking/tracert.ts)）：
   - 首次触达 `first_touch`：`localStorage['opentv.tracking.first_touch']` — 仅在首次携带合法 UTM/外部 referrer 或服务端下发 `installUtm` 时写入一次，后续访问**永不覆写**。
   - 当前会话 `session_utm`：`sessionStorage['opentv.tracking.session_utm']` — 当前访问 URL 携带任一合法 UTM 参数时覆盖刷新（不混拼旧 `first_touch` 子字段）。
   - **严格 fail-closed 门禁**：模块加载期仅在内存暂存首次到达 URL，在 `/api/settings` 确认 `telemetryEnabled === true` 且未触发 DNT / `OPENTV_TELEMETRY=0` / 未配置 `spmA` / 本地开发静默前**零读取、零写入 `localStorage`/`sessionStorage`**。
3. **Desktop / CLI 安装与首次启动归因**（实现见 [`server/tracking.ts`](../server/tracking.ts)、[`desktop/src/sidecar.ts`](../desktop/src/sidecar.ts)、[`scripts/setup-mcp.ts`](../scripts/setup-mcp.ts)）：
   - `tracking-identity.json`（位于 `~/.opentv/tracking-identity.json`，权限 `0600`，原子写入）普通启动**永不覆写已有首次归因**；仅显式 `npm run setup -- --host <host> --utm-source <channel>` 且遥测开启时创建/更新 `utm_source` 并保留原 `installation_id`。
   - Web API 请求头透传：`web/src/api/client.ts` 在遥测激活且非 DNT 时通过 `X-OpenTV-First-Utm-*` 与 `X-OpenTV-Utm-*` 分别透传首访与当前会话快照，服务端 `extractRequestTrackingContext()` 合并写入后端业务事件。

### 5.2 事件公参归因字段字典

所有前后端与 MCP 事件在存在合法归因时自动附带以下字段（同时写入 `properties` 与标准 `context.attribution`）：

| 字段 | 来源 | 说明 |
| --- | --- | --- |
| `utm_source` | 生效归因（会话优先，否则首次） | 标准渠道标识，与数仓通用字段对齐 |
| `od_utm_source` | 同 `utm_source` | 公司 OpenDesign / OpenGame 数仓兼容字段 |
| `utm_medium` / `utm_campaign` / `utm_content` / `utm_term` | 生效归因 | 标准广告/活动维度（仅在当前生效触达中存在时上报） |
| `utm_ref` | 生效归因的 `ref` | 推荐人/分销标识 |
| `first_touch_source` / `first_utm_*` | `first_touch` | 首次获客归因快照（长期不变） |
| `session_source` / `session_utm_*` | `session_utm` | 当前会话归因快照 |
| `context.attribution` | Tracert 标准上下文 | 结构化归因对象（含 `utm_*`、`od_utm_source`、`referring_domain`、`first_touch`、`session`） |

### 5.3 出站转化链接与 `entry_id` 闭环串联
充值和升级按钮只接受通过当前环境域名校验的服务端地址。地址缺失或校验失败时，分别使用 `/cloud/dashboard?billing=recharge` 和 `/cloud/dashboard?billing=plan`，继续执行工作区校验。


所有站内指向 OpenDesign Go / 官网套餐 / 订阅升级 / 积分充值的外链统一由 [`buildOpenDesignOutboundUrl`](../shared/tracking-config.ts) 与 [`AttributedOutboundLink`](../web/src/components/common/AttributedOutboundLink.tsx) 生成（**严禁在 `web/src` 中手写裸 `<a>` 链接**）：

| URL 参数 | 值规范 | 用途 |
| --- | --- | --- |
| `workspaceId` | OpenTV 已确认的当前工作区 | 仅用于控制台升级和充值路由，关闭归因时保留，不写入点击事件 |
| `od_origin` | 固定 `opentv` | 对齐 AMR `openDesignAmrSourceProductSchema` |
| `od_entry_source` | `opentv_<hook_id>` | 对齐 AMR `openDesignAmrEntrySourceSchema` |
| `od_entry_id` | 每次点击独立生成的 UUID v4 | 与 `element_viewed.properties.entry_id`、`element_clicked.properties.entry_id` **精确一致**，点击后通过 `onEntryIdRotated` 自动轮换新 UUID |
| `od_entry_at` | 点击时刻 ISO-8601 UTC | 跨端点击-到达时间窗口校验 |
| `hook_id` | 闭集白名单 `OPENTV_HOOK_IDS` | 精确归因到具体页面与按钮位置 |
| `utm_source` | 固定 `opentv` | 客户端引流来源 |
| `utm_medium` | `pricing_modal` / `settings_account` / `settings_usage` 等 | 站内触点模块 |
| `utm_campaign` | `pricing` / `opendesign_go` / `billing_upgrade` / `billing_recharge` | 转化目标分类 |
| `od_placement_id` | 当前项目的模板 ID（可选） | 关闭归因时省略 |
| `plan` | 推荐套餐（可选，当前为 `plus`） | 关闭归因时省略 |
| `utm_content` | 同 `hook_id` | 细粒度按钮位 |

- **曝光→点击→出站/登录 `entry_id` 三段精确对齐**：父组件生成受控 `entryId` 传入 `useElementViewed` 与 `AttributedOutboundLink`（或 `loginOpenDesign({ hookId, entryId })`），保证 `element_viewed.entry_id === element_clicked.entry_id === 出站 URL od_entry_id / account_sign_in_result.entry_id`，点击后通过 `onEntryIdRotated` 轮换新 UUID。
- **隐私退化规则**：关闭遥测开关、开启 DNT/GPC 或环境强制关闭遥测时，外链退化为干净目标 URL（不含 `od_*` / `utm_*`），且点击零上报。
- **闭集 `OPENTV_HOOK_IDS` 清单**：
  - 定价入口：`home_campaign_pricing`、`home_banner_pricing`、`sidebar_pricing`、`canvas_header_pricing`、`settings_usage_pricing`
  - 冷启动与登录触点：`provider_setup_gate`、`sidebar_signin`、`canvas_avatar_signin`、`model_manager_signin`、`session_expired_401`、`agent_auth_signin`、`mcp_account_signin`（`surface=external_mcp`；`opentv_account_login` 与 `opentv_account_status` 每次调用各记录一次 `tool_call_finished`，仅发起登录的调用绑定 `account_sign_in_result`，授权链接、凭据与 vela 输出不得上报）
  - 计费报错与弹窗转化：`pricing_modal_plans`、`pricing_modal_upgrade`、`pricing_modal_recharge`、`pricing_modal_signin`、`agent_topup`、`agent_upgrade`、`toast_billing_topup`、`toast_billing_upgrade`、`node_402_topup`、`node_403_upgrade`、`model_picker_upgrade`、`export_first_upgrade`（只接受校验通过的 OpenDesign HTTPS 地址，未登录独立版用户点击控制台升级或充值入口时打开公开价格页，确认工作区后才可跳转至计费控制台）
  - 设置中心账号与订阅：`settings_account_signin`、`settings_account_console`、`settings_subscription_manage`、`settings_subscription_recharge`

### 5.4 仓库 README 与宣发外链规范

仓库文档中指向 `https://go.open-design.ai/` 的引流链接统一采用以下规范（已有自动化回归测试防漂移）：

- `README.md`：`https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=readme_en`
- `README.zh-CN.md`：`https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=readme_zh`
- `README.zh-TW.md`：`https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=readme_zh_tw`
- `README.ja.md`：`https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=readme_ja`
- `README.ko.md`：`https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=readme_ko`
- `README.id.md`：`https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=readme_id`
- `README.th.md`：`https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=readme_th`
- `README.tr.md`：`https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=readme_tr`
- `README.es.md`：`https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=readme_es`
- `README.de.md`：`https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=readme_de`
- `README.pt-BR.md`：`https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=readme_pt_br`
- `install.md`：`https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=install_md`

---

## 6. 本地验证与联调

### 自动化验证（零线上污染）

```bash
npm run typecheck
npm run lint:ui
npm run build
node --experimental-strip-types --test --test-reporter=spec tests/tracert-tracking.test.ts tests/tracking-privacy.test.ts tests/tracking-device-and-guards.test.ts
npm --prefix desktop run test:updates
```

[`tests/tracert-tracking.test.ts`](../tests/tracert-tracking.test.ts) 使用本地临时 Mock Collector（完整校验 Collector v1 `schema_version: 1` + `request_id` ACK 协议），覆盖：

1. 配置解析、本地开发静默门禁（`--dev` / `OPENTV_DEV_MODE=1` vs `OPENTV_TRACERT_ENV=test`）、`OPENTV_APP_VERSION`、`toTrackingWorkId` 哈希、白名单归一化（供应商/模型/模板/宿主/反馈原因）与 `classifyTrackingError`（402/403/401 独立拆分、429 与 5xx 区分）；
2. 默认 `spmA: 9` 配置加载、空白 `.env` 占位符回退，以及显式未配置 / 环境变量锁定 / 自动化测试环境 / 磁盘配置损坏时的 fail-closed 与零磁盘身份写入；
3. 入站 UTM 白名单解析与 PII 清洗、首次/会话归因不串味、`tracking-identity.json` 首次留存与普通启动不覆写；
4. 服务端 & MCP 全链路业务事件：`work_created`（`home_prompt` / `blank` / 外部 MCP）、`WorkflowExecutor` 单点发射 `generation_finished`（含整图批量 `run_scope: 'workflow'` 零双计）与 `workflow_run_finished`、`export_finished`、`turn_finished`（含 `outcome: 'cancelled'` 与诊断字段）、`feedback_submitted`（`rate` → `update`，不泄备注原文）及 `account_sign_in_result`；
5. 出站链接规范、受控 `entry_id` 曝光→点击→URL 三段一致、关闭遥测退化干净 URL 及文档外链防漂移检查；
6. Headless Chrome 实测未配置时零加载 `vendor-tracking`、入站 UTM 落盘、StrictMode `element_viewed` 单次曝光、`draft_edited` 无正文泄漏、`PricingModal` / `ProviderSetupModal` `entry_id` 闭环与 `dismiss` 对称点击、以及隐私开关关闭后的零存储与零发送。

### 手动联调（使用默认 `spmA=9`）

```bash
# 直接运行 npm run dev 默认静默（不发数仓）；显式指定 test 环境才启用联调上报
OPENTV_TRACERT_ENV=test npm run dev
```

打开 DevTools Network 过滤 `/t/events`（确认发往 `spmA: 9`、`environment: "test"`），确认返回 HTTP `200` 且 `results[].status === "accepted"`，再从数仓回读 `context.environment = 'test'`、`properties.product = 'opentv'` 与 `properties.utm_source` / `properties.od_utm_source` 的入库记录。

## Electron 崩溃报告与本地诊断

根路由和子路由错误边界均通过 `recordClientDiagnosticError` 记录 `route_boundary`，桌面端沿用现有异常上报通道。根路由错误记录使用固定模板 `/`，仅保留白名单异常类型、资源加载失败标记等摘要，不记录异常原文或实际访问路径。

主进程在取得单实例锁后、创建窗口前启动 Crashpad。主进程、渲染器和 GPU 可生成本地转储，独立 Node sidecar 通过父子 IPC 发送异常摘要或退出状态。无法根据退出状态推断 sidecar 生成了原生转储。

- 仅构建时读取公开的 `OPENTV_SENTRY_DSN`。无有效 HTTPS DSN、未打包、Test API、CI、自动化测试、环境强制禁用、损坏的配置、用户关闭基础诊断时均不发送。主进程与 Tracert 共用环境门禁，单独检查基础诊断授权。关闭时取消发送，清除该渠道的重试队列和匿名会话标识。
- Sentry Envelope 使用 `opendesign-tv-desktop@版本号`，按 stable、candidate-test、candidate-prod 区分。异常仅含进程角色、固定原因、异常类型、已知构建文件名与行列、Debug ID、系统名称与数字版本、壳版本、架构、已就绪的活动 GPU 厂商和型号数字编号及数字驱动版本、诊断编号和最近 50 条结构化异常摘要。不附加用户身份、主机名、设备名称或内核自定义后缀。每次启动产生随机诊断编号。Release Health 使用随机安装标识和会话 UUID，系统关机或注销时同步保存结束时间，下次启动确认上次正常退出、崩溃或异常中断。仅有结束时间时上报会话时长（秒），避免把停机时间计入时长。每个渠道每分钟最多尝试发送 20 次，重启不会重置计数，离线保留最多 20 条、最多 7 天，队列满时优先淘汰普通错误，再淘汰整页错误，最后才淘汰最旧的会话或崩溃。它们独立于 Tracert 事件。
- 每台设备的独立安装配置按渠道和 UTC 日去重。版本变更或换日时重新计算指纹与发送次数，保留累计抑制数。普通非致命错误取前 12 个不同指纹，含重放最多尝试 24 次。整页错误 `route_boundary` 独享 3 个指纹和 6 次尝试。指纹只取角色、原因、白名单异常类型和验证后栈位置的摘要。下一条获准入队的非致命事件以 `extra.suppressed_since_last_event` 携带累计抑制数。撤回授权清除记录。
- 每次发送优先按入队顺序处理崩溃与会话，再处理整页和其他非致命错误。非致命事件遇 429 不重放该条，遇暂时失败保留该条，两者均暂停本轮其余非致命发送，进程内至少间隔一分钟再试。明确的任务取消、渲染器 API 401/402 和离线时参数有效的公共 CMS 请求网络失败仅留本地。普通 AbortError、本机服务失败和参数错误保留上报。以上规则不减少本地诊断、会话错误计数、致命事件及原生转储。
- 仅配置 DSN 时，Crashpad 保持本地模式。原始内存可能包含项目、账号和密钥。启用原生上传前须完成隐私审批、用户告知和 Sentry 服务端内存清除与符号化保留设置，启用 Electron Symbol Server。只有单独设置构建变量 `OPENTV_SENTRY_NATIVE_REPORTS=1`，并在启动时读取到本机 `config.json` 顶层单独授权 `nativeCrashReportsEnabled: true` 及明确保存的 `settings.telemetryEnabled: true`、`settings.diagnosticsEnabled: true` 才会直传。普通设置和旧版授权均不能开启原始内存上传。关闭任一开关时清除原始内存授权，本次运行不再开启原生上传。
- 桌面候选构建使用隐藏的 Web source map 和外置的壳与服务端 source map。构建后移出打包目录，按平台归档为 `desktop-symbols-*`，保留 14 天。正式版和测试版组装期间，只有发布标签通过 main 祖先校验且候选包的标签与提交均匹配、非演练且配置了 DSN、`SENTRY_ORG`、`SENTRY_PROJECT` 及机密 `SENTRY_AUTH_TOKEN` 时才使用经过 SHA-256 校验的固定版本 Sentry CLI 上传。符号归档不得加入发布资产。

GPU 进程在一分钟内连续异常退出三次时，本次运行最多提示一次。仅在用户确认后，下次启动使用软件渲染一次。不会自动重启或永久修改图形设置。

通过「帮助 → 导出诊断包」或 Ctrl/Cmd+Shift+D 收集诊断。启动失败提示、运行期恢复页和恢复页无法显示时的原生对话框共用同一个导出入口和诊断编号。自动重载和本地服务重启期间不另弹诊断框。一次本地服务故障以首次异常或退出信息为准，重试失败只写日志，恢复健康后再记录新故障。默认 ZIP 仅含脱敏日志、转储清单、GPU 和运行环境摘要，以及可用时由本地服务提供的白名单 JSON。仅在手动选择包含转储后附带最多 32 MiB 原始内存，含转储的压缩包只能私下交给支持人员。用 manifest.json 的 incidentId 搜索 Sentry 的 incident_id，再核对 crash-marker.json、logs/sidecar.previous.log 和 recent-events.json。服务不可用时 manifest.json 记录缺失原因。

「帮助 → 打开日志文件夹」可查看 main、renderer、updater 和 sidecar 四路日志。每个文件最多 2 MiB，保留上次启动日志及每路一份滚动归档（sidecar 两份）。按时间、级别、模块、启动诊断编号、事件名和可选 JSON 字段排列。进程输出仅保留错误分类、已知错误码、阶段和 HTTP 状态码。日志级别由 `OPENTV_LOG_LEVEL` 控制，可选 debug、info（默认）、warn、error。原始进程输出只提取已知状态和错误分类，调试级别同样不保存自由文本。

macOS 手动导出诊断包时只读取当前渠道 ShipIt_stderr.log 的最后 64 KiB，仅输出最近 256 个固定信号（permission、read_only、disk_full、signature、installed、failure），不复制原文，不上传。
