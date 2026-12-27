<!-- opentv-utm-source-supported -->
# Install OpenTV

Follow this guide to install **OpenTV** (`nexu-io/opentv`) locally and connect its Headless MCP server and Director Skills to your local Coding Agent.

## Prerequisites

- **Node.js `>= 22.19.0`**, **npm**, and **Git**
- **FFmpeg & FFprobe** (required for video stitching and media probing; e.g. `brew install ffmpeg`)
- Model credentials via **[OpenDesign Go](https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=install_md)** (`vela login`) or login-free **BYOK** (`.env.local` / **Settings → Model Manager**)

## 1. Clone, install, and build

```sh
git clone --depth 1 --single-branch --branch main https://github.com/nexu-io/opentv.git
cd opentv
npm ci
npm run build
```

Keep project data outside the checkout (default `~/OpenTVProjects`, overridable via `OPENTV_PROJECTS_DIR`).

## 2. Connect your local Agent

From the repository root (the directory containing `desktop/`), run the setup command for **one** agent host. Setup creates `~/.opentv/run-mcp.mjs`, installs the built-in Skills and checks the MCP connection. Supported adapters register `opentv` without overwriting unrelated entries. When setup prints `agentRegistration`, use the matching configuration from Studio’s `/mcp-hub` if available. Then refresh MCP in the client and run `opentv_list_projects` there. OpenTV’s own check only tests the server.

| Current Agent | Setup command | Notes |
| --- | --- | --- |
| **Codex CLI** | `npm run setup -- --host codex` | Updates `~/.codex/config.toml` (respects `CODEX_HOME`) |
| **Claude Code** | `npm run setup -- --host claude` | Updates `~/.claude.json` (respects `CLAUDE_CONFIG_DIR`) |
| **Antigravity (`agy`)** | `npm run setup -- --host agy` | Updates `~/.gemini/config/mcp_config.json` (respects `AGY_CONFIG_DIR`) |
| **Cursor** | `npm run setup -- --host cursor` | Updates `~/.cursor/mcp.json` |
| **OpenCode** | `npm run setup -- --host opencode` | Updates `~/.config/opencode/opencode.json` |
| **WorkBuddy** | `npm run setup -- --host workbuddy` | In Studio, choose WorkBuddy and copy the Stdio configuration into the client's MCP settings |
| **DeepSeek Harness (DSH)** | `npm run setup -- --host dsh` | Choose DSH in Studio to keep its tool timeout |

### Manual registration

`setup.agentRegistration` describes how to start the server. Pasting the entire object into client settings skips the client’s configuration format.

For a local client that uses `mcpServers` JSON and a registration with `transport.type` set to `stdio`, add or update just `mcpServers.opentv`. Copy `transport.command` to `command`, `transport.args` to `args` (keep the array), and `transport.env` to `env` if present. Use the absolute paths from setup in place of the [example paths](README.md#manual-mcp). Leave other server entries intact. `skillsDirectory` is separate from the launch settings.

For hosted ChatGPT, follow [OpenAI’s connection guide](https://developers.openai.com/plugins/deploy/connect-chatgpt). The local launcher alone cannot register a hosted connection. Keep Studio’s local port and session credentials private.

### Transport options

- Default transport is **`stdio`** (via `~/.opentv/run-mcp.mjs`), which stays stable across Studio/Desktop restarts and works even before Studio starts.
- Long-running video generation and multi-shot workflows default to a **1200s (20 min)** MCP tool timeout on Codex (`tool_timeout_sec`) and Antigravity (`timeoutSeconds`) so renders are not cut off at 60s.
- For managed Streamable HTTP, add `--transport http`. Desktop rotates its local address and session token on restart. For manual setup, select your client under Settings → MCP and copy the HTTP configuration into that client. The address alone cannot authenticate. Keep the configuration private and copy it again after restarting Desktop. To rebind a stale custom port, use Repair in the MCP panel.
- To reconnect a voice service from versions 0.1.1–0.1.3, start it and open Settings → OpenSkydive → Check services. Verify the process on the displayed loopback port, allow only services you trust, then restart Desktop. You can revoke access in the same panel.
- Pass `--dry-run` to preview changes without writing files, `--projects-dir /abs/path` to bind a custom workspace directory, or `--utm-source <channel>` (with optional `--utm-medium` / `--utm-campaign` / `--utm-content` / `--utm-term` / `--ref`) to record anonymous install-channel attribution when telemetry is enabled.

## 3. Start Studio and verify the real MCP handshake

```sh
npm start
```

Open http://127.0.0.1:41730. To run the desktop app instead, use `npm --prefix desktop install` followed by `npm --prefix desktop run dev` from the repository root.

Leave Studio running. In a second terminal at the repository root, verify both transports. This checks initialization, the tool and resource lists and `opentv_list_projects` with secrets redacted.

```sh
npm run mcp:check -- --transport both
```

## 4. First Agent verification

After refreshing MCP in your host (or opening a new chat):
1. Call `opentv_doctor` to verify local workspace, FFmpeg/FFprobe, and configured model providers. If needed, call `opentv_account_login`, open the link, and check `opentv_account_status`. See [MCP sign-in](docs/MCP.md).
2. Read `opentv://skills/director` before orchestrating multi-shot canvas workflows.
3. Use `opentv_import_asset` to pull local media into `assets/` and attach to nodes in one step, `opentv_get_job`/`opentv_list_jobs` to track active runs, and `opentv_inspect_media` to verify final MP4 outputs with FFprobe.
4. For concurrent canvas edits alongside the UI, read `canvasRevision` from `opentv_get_canvas` / `opentv_get_node` and pass `expectedRevision` on writes; re-read on `CANVAS_REVISION_CONFLICT`.
