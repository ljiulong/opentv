import { SwitchError } from '../../server/agent-models/error.ts';
import { InstallTransaction } from '../../server/mcp/install-transaction.ts';
import { cleanupLocalIntegrations } from '../../server/mcp/cleanup.ts';
import { enable, preview } from '../../server/agent-models/engine/index.ts';
import { searchDirs } from '../../server/toolchain.ts';
import { buildExternalAgentEnv } from '../../server/agents/environment.ts';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import fs, { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { parseConfig, lookup } from '../../server/agent-models/engine/patch.ts';
import { buildLocalCliInvocation } from '../../server/agents/runtime.ts';
import { agentInvocation } from '../../server/agents/discovery.ts';
import {
  bootstrapDetectedMcpHosts, detectInstalledMcpHosts, inspectMcpHostStatuses, isOwnedEntry, setupMcpHost,
  syncInstalledMcpHosts, uninstallMcpHost,
} from '../../server/mcp/hosts.ts';

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'local integrations-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, '.opentv');
  const env = { HERMES_HOME: path.join(root, '.hermes'), HOME: root, USERPROFILE: root, PATH: '', OPENTV_HOME: home };
  return { root, home, env, platform: process.platform, applicationsDirs: [path.join(root, 'Applications')] };
}

test('stale configuration directories alone do not opt hosts into startup writes', async t => {
  const opts = await fixture(t);
  for (const dir of ['.codex', '.cursor', '.config/opencode', '.gemini/config', '.config/Claude', '.hermes']) {
    await mkdir(path.join(opts.root, dir), { recursive: true });
  }
  assert.deepEqual(detectInstalledMcpHosts(opts), []);
});

test('one-shot agents shed desktop environment while keeping the explicit MCP URL', () => {
  const baseEnv = {
    ELECTRON_RUN_AS_NODE: '1', OPENTV_PARENT_PID: '32', OPENTV_DESKTOP_APP: '1',
    OPENTV_DESKTOP_PACKAGED: '1', OPENTV_SKILLS_SOURCE: 'hosted', PATH: 'keep',
  };
  const { env } = buildLocalCliInvocation({
    agentId: 'claude', mode: 'auto', projectRootDir: '.', instructions: '', latestUserMsg: '',
    mcpUrl: 'http://localhost/mcp', baseEnv,
  });
  assert.deepEqual(env, { PATH: 'keep', OPENTV_MCP_URL: 'http://localhost/mcp' });
  assert.equal(baseEnv.ELECTRON_RUN_AS_NODE, '1');
});

test('ownership ignores comments, substrings and unrelated environment values', () => {
  const launcher = '/home/me/run-mcp.mjs';
  for (const entry of [{ args: [launcher + '.other'] }, { env: { OTHER: launcher } },
    '[mcp_servers.opentv]\ncommand = "custom" # "' + launcher + '"']) {
    assert.equal(isOwnedEntry(entry, undefined, launcher, 'http://localhost/mcp', '/repo'), false);
  }
});

test('Codex preserves multiline strings and inline tables across setup and removal', async t => {
  const opts = await fixture(t);
  const configFile = path.join(opts.root, 'config.toml');
  const before = 'description = """\n[mcp_servers.opentv]\nkeep this\n"""\nmcp_servers = { sibling = { command = "mine" } } # keep\n';
  await writeFile(configFile, before);
  await setupMcpHost({ ...opts, host: 'codex', configFile });
  const text = await readFile(configFile, 'utf8');
  assert.equal(lookup(parseConfig('toml', text), ['description']), '[mcp_servers.opentv]\nkeep this\n');
  assert.match(text, /# keep/);
  await uninstallMcpHost({ ...opts, host: 'codex' });
  assert.equal(await readFile(configFile, 'utf8'), before);
});

test('OpenCode JSONC startup and removal preserve comments and later edits', async t => {
  const opts = await fixture(t);
  const dir = path.join(opts.root, '.config/opencode');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'opencode.jsonc');
  await writeFile(file, '{ // keep\n "mcp": { "other": { "enabled": true }, },\n}');
  const result = await bootstrapDetectedMcpHosts({ ...opts, installSkills: false });
  assert.deepEqual(result.connectedHosts, ['opencode']);
  const text = await readFile(file, 'utf8');
  assert.match(text, /run-mcp/);
  assert.ok(!existsSync(path.join(dir, 'opencode.json')));
  await writeFile(file, text.replace('true', 'false'));
  await uninstallMcpHost({ ...opts, host: 'opencode' });
  const after = await readFile(file, 'utf8');
  assert.match(after, /\/\/ keep/);
  assert.deepEqual(parseConfig('jsonc', after), { mcp: { other: { enabled: false } } });
});

test('Hermes uses the active YAML profile', async t => {
  const opts = await fixture(t);
  const dir = path.join(opts.root, '.hermes/profiles/work');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(opts.root, '.hermes/active_profile'), 'work');
  const file = path.join(dir, 'config.yaml');
  await writeFile(file, '# keep\nmcp_servers:\n  other: {command: test}\n');
  const result = await setupMcpHost({ ...opts, host: 'hermes' });
  assert.equal(result.configFile, file);
  const after = await readFile(file, 'utf8');
  assert.match(after, /# keep/);
  assert.deepEqual(lookup(parseConfig('yaml', after), ['mcp_servers', 'opentv', 'args']), [result.launcherPath]);
});

test('official npx.cmd bypasses cmd.exe and only the Electron fallback re-enables Node', async t => {
  const { root } = await fixture(t);
  const cmd = path.join(root, 'npx.cmd');
  const script = path.join(root, 'node_modules/npm/bin/npx-cli.js');
  await mkdir(path.dirname(script), { recursive: true });
  await writeFile(script, '');
  await writeFile(cmd, '"%NODE_EXE%" "%NPX_CLI_JS%" %*');
  const args = ['-p', 'sculta-3d', 'sculta', 'space & %VAR% "literal"'];
  const base = { ELECTRON_RUN_AS_NODE: '1', OPENTV_PARENT_PID: '3', OPENTV_MCP_URL: 'old', PATH: 'keep' };
  t.mock.property(process, 'env', { ...base });
  const fallback = await agentInvocation(cmd, args);
  assert.equal(fallback.bin, process.execPath);
  assert.deepEqual(fallback.args, [script, ...args]);
  assert.deepEqual(buildExternalAgentEnv(base, 'new', fallback.spawnOptions?.env),
    { PATH: 'keep', OPENTV_MCP_URL: 'new', ELECTRON_RUN_AS_NODE: '1' });
  const node = path.join(root, 'node.exe');
  await writeFile(node, '');
  const bundled = await agentInvocation(cmd, args);
  assert.equal(bundled.bin, node);
  assert.deepEqual(buildExternalAgentEnv(base, undefined, bundled.spawnOptions?.env), { PATH: 'keep' });
});

test('packaged Windows app runs npm shims with console node.exe so native CLIs stay hidden', async t => {
  const { root } = await fixture(t);
  const npm = path.join(root, 'npm');
  const script = path.join(npm, 'node_modules/@openai/codex/bin/codex.js');
  await mkdir(path.dirname(script), { recursive: true });
  await writeFile(script, '');
  // npm's generated cmd-shim, as installed by `npm i -g @openai/codex` on Windows.
  const cmd = path.join(npm, 'codex.cmd');
  await writeFile(cmd, [
    '@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0',
    'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', ')',
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
  ].join('\r\n'));
  const nodeDir = path.join(root, 'nodejs');
  const node = path.join(nodeDir, 'node.exe');
  const empty = path.join(root, 'empty');
  await mkdir(nodeDir, { recursive: true });
  await mkdir(empty, { recursive: true });
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', OPENTV_DESKTOP_APP: '1', PATH: '' };
  t.mock.property(process, 'env', env);
  const args = ['--version'];
  // Restore before fixture cleanup and the POSIX check below.
  const platform = t.mock.property(process, 'platform', 'win32');
  let fallback;
  try {
    // No node.exe on PATH: keep the Electron fallback so detection still works.
    env.PATH = ['relative', empty].join(path.delimiter);
    fallback = await agentInvocation(cmd, args);
    assert.deepEqual(fallback, {
      bin: process.execPath, args: [script, ...args], spawnOptions: { env: { ELECTRON_RUN_AS_NODE: '1' } },
    });

    // The shim itself would run `node` from PATH. Electron-only variables must not reach it.
    await writeFile(node, '');
    env.PATH = ['relative', empty, nodeDir].join(path.delimiter);
    const consoleNode = await agentInvocation(cmd, args);
    assert.deepEqual(consoleNode, { bin: node, args: [script, ...args] });
    assert.equal(buildExternalAgentEnv(env, undefined, consoleNode.spawnOptions?.env).ELECTRON_RUN_AS_NODE, undefined);
  } finally {
    platform.mock.restore();
  }

  // macOS and Linux keep running the shim target with the current runtime.
  if (process.platform !== 'win32') assert.deepEqual(await agentInvocation(cmd, args), fallback);
});

test('tool lookup orders Node versions numerically and includes user package managers', async t => {
  const { root } = await fixture(t);
  for (const version of ['v9.1.0', 'v22.9.2', 'v22.12.0']) {
    await mkdir(path.join(root, '.nvm/versions/node', version, 'bin'), { recursive: true });
  }
  await mkdir(path.join(root, 'fnm/node-versions/v24.1.0/installation/bin'), { recursive: true });
  const dirs = searchDirs({ HOME: root, FNM_DIR: path.join(root, 'fnm') }, process.platform);
  if (process.platform !== 'win32') {
    assert.deepEqual(dirs.filter(d => d.includes('/.nvm/')).map(d => path.basename(path.dirname(d))),
      ['v22.12.0', 'v22.9.2', 'v9.1.0']);
    assert.ok(dirs.includes(path.join(root, 'fnm/node-versions/v24.1.0/installation/bin')));
  }
  const windows = searchDirs({
    VP_HOME: 'C:\\vite', USERPROFILE: 'C:\\User', APPDATA: 'D:\\AppData', PATH: '.;relative;\\\\server\\bin',
  }, 'win32');
  assert.ok(windows.includes('D:\\AppData\\npm'));
  assert.ok(windows.includes('C:\\User\\scoop\\shims'));
  assert.ok(windows.includes('C:\\vite\\bin'));
  assert.ok(windows.every(dir => /^[a-z]:\\/i.test(dir)));
});

test('late state-write failure rolls back host, skills and launcher together', async t => {
  const opts = await fixture(t);
  const configFile = path.join(opts.root, 'mcp.json');
  const original = '{ "existing": 1 }';
  await writeFile(configFile, original);
  const repoRoot = path.join(opts.root, 'repo');
  await mkdir(path.join(repoRoot, 'skills/test'), { recursive: true });
  await writeFile(path.join(repoRoot, 'skills/catalog.json'), JSON.stringify({ skills: [{ id: 'test', author: { official: true } }] }));
  await writeFile(path.join(repoRoot, 'skills/test/SKILL.md'), 'example');
  const rename = fs.rename;
  const mock = t.mock.method(fs, 'rename', async (src: string, dest: string) => {
    if (dest === path.join(opts.home, 'install-state.json')) throw new Error('Injected state failure');
    await rename(src, dest);
  });
  const setup = { ...opts, host: 'cursor', configFile, repoRoot, installSkills: true };
  await assert.rejects(setupMcpHost(setup), /Injected state failure/);
  mock.mock.restore();
  assert.equal(await readFile(configFile, 'utf8'), original);
  assert.ok(!existsSync(path.join(opts.root, '.agents/skills/test/SKILL.md')));
  assert.ok(!existsSync(path.join(opts.home, 'run-mcp.mjs')));
  await setupMcpHost(setup);
});

test('cleanup restores models and only installer-owned files, and prevents re-bootstrap', async t => {
  const opts = await fixture(t);
  const file = path.join(opts.root, 'model.json');
  const plan = async () => [{ file, format: 'json' as const, edits: [{ path: ['model'], value: 'test' }] }];
  const { signature } = await preview(opts.root, 'codex', plan, 'test');
  await enable(opts.root, 'codex', 'test', plan, 'test', signature, async () => true);
  const repoRoot = path.join(opts.root, 'repo');
  await mkdir(path.join(repoRoot, 'skills/sample'), { recursive: true });
  await writeFile(path.join(repoRoot, 'skills/catalog.json'), JSON.stringify({ skills: [{ id: 'sample', author: { official: true } }] }));
  await writeFile(path.join(repoRoot, 'skills/sample/SKILL.md'), 'sample');
  const configFile = path.join(opts.root, 'codex.toml');
  await writeFile(configFile, 'model = "keep"\n');
  const result = await setupMcpHost({ ...opts, host: 'codex', repoRoot, configFile, installSkills: true });
  const userFile = path.join(result.skillsDirectory!, 'sample/user.md');
  await writeFile(userFile, 'mine');
  const state = JSON.parse(await readFile(path.join(opts.home, 'install-state.json'), 'utf8'));
  assert.match(state.hosts.codex.snapshot, /^[a-f0-9]{64}-[a-f0-9]{64}$/);
  assert.deepEqual(await cleanupLocalIntegrations(opts.env), { ok: true, failedHosts: [] });
  assert.ok(!existsSync(result.launcherPath));
  assert.ok(!existsSync(file));
  assert.equal(await readFile(configFile, 'utf8'), 'model = "keep"\n');
  assert.equal(await readFile(userFile, 'utf8'), 'mine');
  assert.ok(!existsSync(path.join(result.skillsDirectory!, 'sample/SKILL.md')));
  await mkdir(path.join(opts.root, '.cursor'), { recursive: true });
  await writeFile(path.join(opts.root, '.cursor/mcp.json'), '{}');
  assert.deepEqual((await bootstrapDetectedMcpHosts(opts)).connectedHosts, []);
  assert.equal((await cleanupLocalIntegrations(opts.env)).ok, true);
});

test('cleanup preserves a customized entry, reports its host and allows retry', async t => {
  const opts = await fixture(t);
  const { configFile, launcherPath } = await setupMcpHost({ ...opts, host: 'cursor' });
  const managed = await readFile(configFile!, 'utf8');
  const json = JSON.parse(managed);
  json.mcpServers.opentv.args.push('--custom');
  await writeFile(configFile!, JSON.stringify(json));
  assert.deepEqual(await cleanupLocalIntegrations(opts.env), { ok: false, failedHosts: ['cursor'] });
  assert.deepEqual(JSON.parse(await readFile(configFile!, 'utf8')), json);
  assert.ok(existsSync(launcherPath));
  await writeFile(configFile!, managed);
  assert.equal((await cleanupLocalIntegrations(opts.env)).ok, true);
  assert.ok(!existsSync(launcherPath));
});

test('runtime repair preserves flags and reports invalid host documents', async t => {
  const opts = await fixture(t);
  const old = path.join(opts.root, 'removed');
  const a = await setupMcpHost({ ...opts, host: 'cursor', nodeBinary: old });
  const b = await setupMcpHost({ ...opts, host: 'codex', nodeBinary: old });
  const config = JSON.parse(await readFile(a.configFile!, 'utf8'));
  config.mcpServers.opentv.args.unshift('--no-warnings');
  config.mcpServers.opentv.env.USER_OPTION = 'keep';
  await writeFile(a.configFile!, JSON.stringify(config));
  await writeFile(b.configFile!, 'bad = [');
  const result = await syncInstalledMcpHosts({ ...opts, nodeBinary: process.execPath });
  assert.deepEqual(result.failedHosts, ['codex']);
  const entry = JSON.parse(await readFile(a.configFile!, 'utf8')).mcpServers.opentv;
  assert.deepEqual(entry.args, ['--no-warnings', a.launcherPath]);
  assert.deepEqual(entry.env, { USER_OPTION: 'keep' });
  assert.equal(entry.command, process.execPath);
  const conflict = { code: 'MCP_OWNERSHIP_CONFLICT' };
  await assert.rejects(setupMcpHost({ ...opts, host: 'cursor' }), conflict);
  await assert.rejects(uninstallMcpHost({ ...opts, host: 'cursor' }), conflict);
  assert.ok((await cleanupLocalIntegrations(opts.env)).failedHosts.includes('cursor'));
  assert.deepEqual(JSON.parse(await readFile(a.configFile!, 'utf8')).mcpServers.opentv, entry);
  assert.ok(existsSync(a.launcherPath));
});

test('forced replacement restores the previous entry without undoing subsequent user changes', async t => {
  const opts = await fixture(t);
  const configFile = path.join(opts.root, 'managed.jsonc');
  const original = { type: 'remote', url: 'https://user.invalid/mcp' };
  await writeFile(configFile, JSON.stringify({ mcp: { opentv: original }, theme: 'old' }));
  await setupMcpHost({ ...opts, host: 'opencode', configFile, force: true });
  const current = JSON.parse(await readFile(configFile, 'utf8'));
  current.theme = 'new';
  await writeFile(configFile, JSON.stringify(current));
  await setupMcpHost({ ...opts, host: 'opencode', transport: 'http' });
  assert.equal((await cleanupLocalIntegrations(opts.env)).ok, true);
  assert.deepEqual(JSON.parse(await readFile(configFile, 'utf8')), { mcp: { opentv: original }, theme: 'new' });
});

test('cleanup leaves a foreign installation and a modified launcher untouched', async t => {
  const opts = await fixture(t);
  const { launcherPath, configFile } = await setupMcpHost({ ...opts, host: 'cursor' });
  const statePath = path.join(opts.home, 'install-state.json');
  const state = await readFile(statePath, 'utf8');
  await writeFile(statePath, state.replace('@opentv/installer', 'other'));
  assert.equal((await cleanupLocalIntegrations(opts.env)).ok, false);
  assert.ok(existsSync(configFile!));
  await writeFile(statePath, state);
  await writeFile(launcherPath, '// mine');
  assert.deepEqual((await cleanupLocalIntegrations(opts.env)).failedHosts, ['launcher']);
  assert.equal(await readFile(launcherPath, 'utf8'), '// mine');
});

test('repair matches alternate launcher separators and keeps custom environment ownership external', async t => {
  const opts = await fixture(t);
  const { configFile, launcherPath } = await setupMcpHost({ ...opts, host: 'cursor', nodeBinary: path.join(opts.root, 'gone') });
  const config = JSON.parse(await readFile(configFile!, 'utf8'));
  const entry = config.mcpServers.opentv;
  entry.env.USER_OPTION = 'keep';
  entry.args[0] = process.platform === 'win32' ? launcherPath.replaceAll('\\', '/').toUpperCase() : launcherPath.replaceAll('/', '\\');
  await writeFile(configFile!, JSON.stringify(config));
  assert.deepEqual((await syncInstalledMcpHosts({ ...opts, nodeBinary: process.execPath })).updatedHosts, ['cursor']);
  assert.equal((await inspectMcpHostStatuses(opts)).hosts.cursor.status, 'external_conflict');
  assert.deepEqual(await cleanupLocalIntegrations(opts.env), { ok: false, failedHosts: ['cursor'] });
  assert.deepEqual(JSON.parse(await readFile(configFile!, 'utf8')).mcpServers.opentv,
    { command: process.execPath, args: [launcherPath], env: { USER_OPTION: 'keep' } });
});

test('missing Hermes profile only fails its own sync and does not strand a legacy launcher', async t => {
  const opts = await fixture(t);
  const { launcherPath } = await setupMcpHost({ ...opts, host: 'cursor', launcherOnly: true });
  const statePath = path.join(opts.home, 'install-state.json');
  const state = JSON.parse(await readFile(statePath, 'utf8'));
  delete state.preparedHosts;
  await mkdir(opts.env.HERMES_HOME);
  await writeFile(path.join(opts.env.HERMES_HOME, 'active_profile'), 'deleted-profile');
  await writeFile(statePath, JSON.stringify({ ...state, hosts: { hermes: { transport: 'stdio', launcherPath } } }));
  assert.deepEqual((await syncInstalledMcpHosts(opts)).failedHosts, ['hermes']);
  await writeFile(statePath, JSON.stringify(state));
  assert.deepEqual(await cleanupLocalIntegrations(opts.env), { ok: true, failedHosts: [] });
  assert.ok(!existsSync(launcherPath));
});

test('Hermes accepts comment-only YAML and empty sections but rejects non-mapping sections', async t => {
  const opts = await fixture(t);
  const configFile = path.join(opts.root, 'config.yaml');
  const setup = { ...opts, configFile, host: 'hermes' };
  for (const before of ['# keep\n', '---\n# keep\n', '# keep\nnull\n', 'mcp_servers: # keep\n', '# keep\nmcp_servers: null\n']) {
    await writeFile(configFile, before);
    const result = await setupMcpHost(setup);
    const after = await readFile(configFile, 'utf8');
    assert.match(after, /# keep/);
    assert.deepEqual(lookup(parseConfig('yaml', after), ['mcp_servers', 'opentv', 'args']), [result.launcherPath]);
    await uninstallMcpHost(setup);
    assert.equal(await readFile(configFile, 'utf8'), before);
  }
  for (const invalid of ['mcp_servers: []', 'mcp_servers: text', 'false']) {
    await writeFile(configFile, invalid);
    await assert.rejects(setupMcpHost(setup), { code: 'MCP_CONFIG_INVALID' });
    assert.equal(await readFile(configFile, 'utf8'), invalid);
  }
});

test('missing snapshot permits removing a managed addition without losing siblings', async t => {
  const opts = await fixture(t);
  const configFile = path.join(opts.root, 'mcp.json');
  await writeFile(configFile, '{"mcpServers":{"other":{"command":"keep"}}}');
  await setupMcpHost({ ...opts, host: 'cursor', configFile });
  const state = JSON.parse(await readFile(path.join(opts.home, 'install-state.json'), 'utf8'));
  const lock = t.mock.method(InstallTransaction.prototype, 'original', async () => { throw new SwitchError('lock_lost'); });
  await assert.rejects(uninstallMcpHost({ ...opts, host: 'cursor', force: true }), { code: 'lock_lost' });
  lock.mock.restore();
  await rm(new InstallTransaction(opts.home).backup(state.hosts.cursor.snapshot));
  assert.deepEqual(await cleanupLocalIntegrations(opts.env), { ok: true, failedHosts: [] });
  assert.deepEqual(JSON.parse(await readFile(configFile, 'utf8')), { mcpServers: { other: { command: 'keep' } } });
});

test('damaged replacement snapshot requires explicit force before deleting the managed entry', async t => {
  const opts = await fixture(t);
  const configFile = path.join(opts.root, 'mcp.json');
  await writeFile(configFile, '{"mcpServers":{"opentv":{"command":"user"}}}');
  const setup = { ...opts, host: 'cursor', configFile };
  await setupMcpHost({ ...setup, force: true });
  const state = JSON.parse(await readFile(path.join(opts.home, 'install-state.json'), 'utf8'));
  await writeFile(new InstallTransaction(opts.home).backup(state.hosts.cursor.snapshot), 'corrupt');
  const edited = JSON.stringify({ ...JSON.parse(await readFile(configFile, 'utf8')), theme: 'new' });
  await writeFile(configFile, edited);
  assert.deepEqual((await cleanupLocalIntegrations(opts.env)).failedHosts, ['cursor']);
  assert.equal(await readFile(configFile, 'utf8'), edited);
  await uninstallMcpHost({ ...setup, force: true });
  assert.deepEqual(JSON.parse(await readFile(configFile, 'utf8')), { mcpServers: {}, theme: 'new' });
});

test('cleanup waits for an in-flight first install before checking for state', async t => {
  const opts = await fixture(t);
  const [setup, cleanup] = await Promise.all([setupMcpHost({ ...opts, host: 'cursor' }), cleanupLocalIntegrations(opts.env)]);
  assert.equal(cleanup.ok, true);
  assert.ok(!existsSync(setup.launcherPath));
  assert.ok(!existsSync(setup.configFile!));
});

test('MCP routes consume startup notices once and replace stale failures on uninstall and cleanup', async t => {
  const { createServer } = await import('../fixtures/server.ts');
  const { root, env } = await fixture(t);
  const agy = path.join(root, '.gemini/config/mcp_config.json');
  const cursor = path.join(root, '.cursor/mcp.json');
  const codex = path.join(root, '.codex/config.toml');
  const opencode = path.join(root, '.config/opencode/opencode.jsonc');
  for (const file of [agy, cursor, codex, opencode]) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, file === cursor || file === opencode ? '{}' : '[');
  }
  t.mock.property(process, 'env', {
    ...env, SystemRoot: process.env.SystemRoot, OPENTV_AUTO_CONNECT_MCP: '1', OPENTV_DESKTOP_APP: '1',
    OPENTV_TELEMETRY: '0', AMR_HOME: path.join(root, '.amr'),
  });
  const server = await createServer({
    writeRuntimeState: true, enableWatcher: false, projectsDir: path.join(root, 'projects'),
    configPath: path.join(root, 'config.json'),
  });
  const auth = { 'X-OpenTV-Token': server.apiToken! };
  const post = (route: string, body: object, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
    server.app.request('/api/mcp/' + route, { method: 'POST', body: JSON.stringify(body), headers: { ...auth, ...headers } });
  const config = async () => {
    const response = await server.app.request('/api/mcp/config', { headers: auth });
    assert.equal(response.status, 200);
    return response.json() as Promise<{ newHosts: string[]; failedHosts: string[] }>;
  };
  try {
    await server.listen(0, '127.0.0.1');
    assert.equal((await server.app.request('/api/mcp/config', { headers: { ...auth, host: 'example.org' } })).status, 403);
    assert.equal((await post('cleanup', { confirm: true }, { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await post('cleanup', {})).status, 403);
    assert.equal((await post('cleanup', { confirm: true }, {
      'content-type': 'application/json', origin: 'https://example.org',
    })).status, 403);
    // Disconnect before the first config read, while startup notifications are pending.
    assert.equal((await post('uninstall', { host: 'opencode' })).status, 200);
    const first = await config();
    assert.ok(!first.newHosts.includes('opencode'));
    assert.ok(first.newHosts.includes('cursor'));
    assert.deepEqual(first.failedHosts.sort(), ['agy', 'codex']);
    assert.deepEqual((await config()).newHosts, []);
    await writeFile(agy, '{}');
    assert.equal((await post('uninstall', { host: 'antigravity' })).status, 200);
    assert.deepEqual((await config()).failedHosts, ['codex']);
    const managed = await readFile(cursor, 'utf8');
    await writeFile(cursor, '[');
    assert.deepEqual(await (await post('cleanup', { confirm: true })).json(), { ok: false, failedHosts: ['cursor'] });
    assert.deepEqual((await config()).failedHosts, ['cursor']);
    await writeFile(cursor, managed);
    assert.deepEqual(await (await post('cleanup', { confirm: true })).json(), { ok: true, failedHosts: [] });
    assert.deepEqual((await config()).failedHosts, []);
    assert.deepEqual((await config()).newHosts, []);
  } finally {
    await server.close();
  }
});

test('null JSON and JSONC documents and server sections round-trip without losing comments', async t => {
  const opts = await fixture(t);
  for (const [host, before] of [
    ['cursor', 'null'], ['cursor', '{"mcpServers": null}'],
    ['opencode', '// keep\nnull'], ['opencode', '{"mcp": null /* keep */}'],
  ]) {
    const configFile = path.join(opts.root, 'hosts.json');
    await writeFile(configFile, before);
    await setupMcpHost({ ...opts, host, configFile });
    const installed = await readFile(configFile, 'utf8');
    assert.match(installed, /run-mcp/);
    if (host === 'opencode') assert.match(installed, /keep/);
    await uninstallMcpHost({ ...opts, host });
    assert.equal(await readFile(configFile, 'utf8'), before);
  }
});

test('OpenCode removes the final server without a trailing comma after a sibling edit', async t => {
  const opts = await fixture(t);
  const configFile = path.join(opts.root, 'opencode.jsonc');
  await writeFile(configFile, '{"mcp":{"other":{"enabled":true}}}');
  await setupMcpHost({ ...opts, host: 'opencode', configFile });
  const { mcp } = JSON.parse(await readFile(configFile, 'utf8'));
  await writeFile(configFile, '{"mcp":{"other":{"enabled":false}, /* keep */ "opentv":' + JSON.stringify(mcp.opentv) + '}}');
  await uninstallMcpHost({ ...opts, host: 'opencode' });
  const after = await readFile(configFile, 'utf8');
  assert.match(after, /keep/);
  assert.deepEqual(parseConfig('jsonc', after), { mcp: { other: { enabled: false } } });
});

test('cleanup protects a restored launcher reference in a non-default host file', async t => {
  const opts = await fixture(t);
  const configFile = path.join(opts.root, 'custom-cursor.json');
  const launcherPath = path.join(opts.home, 'run-mcp.mjs');
  const original = JSON.stringify({ mcpServers: { opentv: { command: 'node', args: ['--no-warnings', launcherPath] } } });
  await writeFile(configFile, original);
  await setupMcpHost({ ...opts, host: 'cursor', configFile, force: true });
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await cleanupLocalIntegrations(opts.env), { ok: false, failedHosts: ['cursor'] });
    assert.equal(await readFile(configFile, 'utf8'), original);
    assert.ok(existsSync(launcherPath));
  }
  await writeFile(configFile, '{}');
  assert.equal((await cleanupLocalIntegrations(opts.env)).ok, true);
  assert.ok(!existsSync(launcherPath));
});
