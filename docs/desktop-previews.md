# 桌面端 PR 预览包与 Nightly

## 从 PR 拿包

工作流进入默认分支后，有仓库写权限的成员可在同仓、目标为 main 的开放 PR 上触发。Mac 构建会用签名证书运行该提交的打包脚本。请求 `mac` 或 `all` 前，须由 PR 作者以外、拥有 Maintain 或 Admin 权限的成员审查代码、依赖和打包脚本，并在 GitHub 批准当前 SHA。仅有写权限不能批准签名。新提交需重新批准。请求时如审批缺失或已撤销，整个请求跳过，批准后重新触发即可。单独请求 `win` 无需签名审批。

| PR 评论（单独一行） | 等价标签 | 产物 |
| --- | --- | --- |
| `/pack win` | `preview:win` | Windows x64，未签名 NSIS |
| `/pack mac` | `preview:mac` | Apple Silicon，Developer ID 签名，免公证 |
| `/pack all` | `preview:all` | 两个独立的单平台任务 |

可在平台后指定当前提交的 7 至 40 位 SHA，例如 `/pack mac a1b2c3d`。签名前建议使用完整 SHA。命令末尾也可加 ` test`。固定使用 `profile=test`、`api_env=test` 和 GitHub 托管的 Windows 2025、macOS 15。两平台都需要 [测试端点配置](../desktop/README.md#api-environment) `OPENTV_TEST_ENDPOINTS`，地址对测试包下载者可见。Mac 还需 `APPLE_SIGNING_CERTIFICATE_BASE64`、`APPLE_SIGNING_CERTIFICATE_PASSWORD` 和 `APPLE_TEAM_ID`。可选的缓存公共地址为 `CLOUDFLARE_R2_CI_CACHE_PUBLIC_ORIGIN`。管理员可按需创建上表标签。评论入口不依赖标签。

- 标签由 `Desktop preview label` 接收。这个作业不检出代码，也不传递密钥或产物。主分支上的 `Desktop test previews` 在它成功后重新核对仓库、分支、提交、当前标签、触发和重跑账号及签名审批。取包或交接 Plane 时，请使用后者的运行 ID。普通标签会跳过。
- 修改预览或候选包工作流的同仓 PR 会自动运行 `contract / validate`，检查测试环境、更新渠道和构建矩阵。这次检查不打包、不签名、不回贴。
- 评论事件需要只读查询 PR 才能判断来源。外部 fork、无写权限、过期请求均不会进入构建或评论步骤。未指定 SHA 且排队期间 PR 有更新时，用该 PR 最新一次 OpenTV CI 的提交和创建时间核对评论，避免后续讨论使请求失效。若无法确认，Actions 的 `request` 日志会显示跳过原因。核对当前提交后，可带 SHA 重新评论或添加对应标签。后续 push 不会自动打包。
- 成功后 GitHub Actions 按平台更新自己的评论。核对版本、完整 SHA 和构建链接，登录 GitHub 下载产物及冒烟截图，保留 7 天。评论中的 SHA-256 校验下载的整个 artifact ZIP。若 PR 已更新，旧构建不会回贴到新提交。两平台一起请求时要等两者都成功。失败时从 Actions 运行页检查日志和已上传的分平台截图。
- 真机验证时，先核验 ZIP，再解压。Windows 运行安装程序，核对 SmartScreen 提示和安装后的首次启动。Mac 挂载 DMG，把应用拖入 Applications，检查 Developer ID 和未经公证的首次打开提示。仅对已核验的包使用系统的“仍要运行”或“仍要打开”。确认连接测试环境，重新登录，新建、保存、重开项目并导出，记录平台和结果。CI 冒烟的生成服务是本地模拟服务。

## 把证据交给 Plane

在可信 main 检出中使用 Node 24 和已登录的 `gh`。PR 标题或正文只出现一个不同的工单号，例如 `Plane: OPEND-1234`。从评论的 Build 链接取得运行 ID。以下数字均为示例。

```sh
node scripts/ci/preview-plane.ts --pr 123 --run 456
```

预演只读 GitHub。确认工单、SHA、下载与截图链接正确后，使用已有的 `plane auth login` 登录态，在 plane.toml 中配置 workspace_slug 或设置 `PLANE_WORKSPACE_SLUG`。无交互环境支持 Plane CLI 自带的 `PLANE_API_KEY`。账号需要 OPEND 项目的状态和工单读取、评论和修改状态权限。GitHub Actions 不需要 Plane secret。Windows 请在 PATH 中提供官方安装的 `plane.cmd` 或 `plane.exe`。脚本读取官方包装文件指向的程序，直接调用 `plane.exe`。

```sh
node scripts/ci/preview-plane.ts --pr 123 --run 456 --apply OPEND-1234
```

脚本要求当前非草稿 PR、预览运行成功、当前提交的包及截图未过期，且 OpenTV CI 工作流成功。OpenTV checks 必须实际通过。若 Windows platform tests 跳过，仅当同一次运行的 Plan checks 成功时才放行，证据会标注 `Windows platform tests (skipped by scope)`。脚本查找唯一的“待测试”或“Ready for QA”状态，先写评论，再改状态。若状态更新失败，重跑同一条命令会复用已有证据评论。关闭的工单不会流转。两次独立构建请分别提交证据。

## 每日测试包

每天 UTC 18:23（北京时间次日 02:23）从 main 构建上述两个平台。在 [Desktop test previews](https://github.com/nexu-io/opentv/actions/workflows/pr-desktop-preview.yml) 选择 Nightly，下载 `test-nightly-<sha>-*` 和分平台截图。默认仅保留 7 天 Actions 产物。

若需免登录直链，管理员须先批准公开测试包，给 `opentv/desktop/test/nightly/` 配置 7 天生命周期，确认已有发布桶变量 `CLOUDFLARE_R2_RELEASES_BUCKET`、`CLOUDFLARE_R2_RELEASES_URL`、`CLOUDFLARE_R2_RELEASES_PUBLIC_ORIGIN` 和密钥 `CLOUDFLARE_R2_RELEASES_AK`、`CLOUDFLARE_R2_RELEASES_SK` 可用，再设置仓库变量 `DESKTOP_NIGHTLY_R2=true`。仅定时任务把两个安装包放在该前缀下按运行 ID 分隔的目录，运行摘要列出下载地址和各安装包 SHA-256。不会更新 test 的 latest.json、自动更新源、stable 或 GitHub Release。PR 包始终只留在 Actions。
