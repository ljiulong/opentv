import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { enable, preview, restore } from '../../server/agent-models/engine/index.ts';
import { lookup, parseConfig, patch } from '../../server/agent-models/engine/patch.ts';
import type { AgentAdapter, AgentContext, SwitchTarget } from '../../server/agent-models/types.ts';

// The real search also appends system directories to PATH. Keep version managers
// in the fixture, but never run a developer's installed CLI in a missing-CLI test.
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== '../../toolchain.ts' || !context.parentURL?.endsWith('/adapters/codex.ts')) {
      return next(specifier, context);
    }
    const source = `
      import { searchDirs } from ${JSON.stringify(new URL(specifier, context.parentURL).href)};
      import { sep } from 'node:path';
      export function localDirs(env, platform, home) {
        return searchDirs(env, platform, home).filter(dir => dir === home || dir.startsWith(home + sep));
      }
      export { localDirs as searchDirs };
    `;
    return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true };
  },
});
const { ADAPTERS } = await import('../../server/agent-models/adapters/index.ts').finally(() => hook.deregister());
const { codexAdapter: codex, missingCli } = await import('../../server/agent-models/adapters/codex.ts');
const { claudeAdapter: claude } = await import('../../server/agent-models/adapters/claude.ts');

const target: SwitchTarget = {
  model: 'test-model', models: ['test-model'], apiKey: randomUUID(), linkBaseUrl: 'https://link.invalid/',
};

async function fixture(t: TestContext): Promise<AgentContext> {
  const home = await mkdtemp(path.join(tmpdir(), 'opentv-adapter-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  return {
    home, platform: process.platform === 'win32' ? 'win32' : 'linux', env: { HOME: home, PATH: home },
    async readText(file) {
      if (!file.startsWith(home + path.sep)) return null;
      try { return await readFile(file, 'utf8'); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },
    async exists(file) {
      return file.startsWith(home + path.sep) && !!await stat(file).catch(() => null);
    },
  };
}

async function switchOn(ctx: AgentContext, adapter: AgentAdapter, file: string, input: string, old = '') {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, input);
  const plan = () => adapter.planEnable(ctx, target);
  const edits = await plan();
  assert.deepEqual(edits.map(f => f.file), [file]);
  assert.equal(edits[0].private, true);
  assert.ok(edits[0].edits.some(e => e.value === target.apiKey && e.secret));
  const { signature, files } = await preview(ctx.home, adapter.id, plan, target.apiKey);
  assert.ok((await ctx.readText(file)) === input);
  const verify = async () => (await adapter.verify(ctx, target)).ok;
  await enable(ctx.home, adapter.id, target.model, plan, target.apiKey, signature, verify);
  const state = await readFile(path.join(ctx.home, '.opentv', 'agent-models', 'state.json'), 'utf8');
  for (const key of [target.apiKey, old].filter(Boolean)) {
    assert.ok(!JSON.stringify(files).includes(key) && !state.includes(key));
  }
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.ok(await verify());
  return readFile(file, 'utf8');
}

test('Codex switches only config.toml and preserves ChatGPT login, other providers and comments', async t => {
  const ctx = await fixture(t);
  const dir = ctx.env.CODEX_HOME = path.join(ctx.home, 'custom codex');
  await mkdir(dir);
  const auth = path.join(dir, 'auth.json');
  const login = JSON.stringify({ auth_mode: 'chatgpt', tokens: { refresh_token: randomUUID() } });
  await writeFile(auth, login);
  const file = path.join(dir, 'config.toml');
  const input = '# preferences\nmodel = "old" # keep\nmodel_provider = "other"\n'
    + '[model_providers.other]\nname = "Other"\nwire_api = "responses"\n[mcp_servers.tools]\ncommand = "tools"\n';
  const output = await switchOn(ctx, codex, file, input);
  assert.ok(await ctx.readText(auth) === login);
  assert.ok(output.includes('# keep') && output.includes('# preferences'));
  const config = parseConfig('toml', output);
  assert.equal(lookup(config, ['model_provider']), 'opendesign');
  assert.equal(lookup(config, ['model']), target.model);
  const provider = lookup(config, ['model_providers', 'opendesign']) as Record<string, unknown>;
  assert.equal(provider.base_url, 'https://link.invalid/v1');
  assert.equal(provider.wire_api, 'responses');
  assert.equal(provider.requires_openai_auth, false);
  assert.ok(provider.experimental_bearer_token === target.apiKey);
  assert.equal(lookup(config, ['model_providers', 'other', 'name']), 'Other');
  assert.equal(lookup(config, ['mcp_servers', 'tools', 'command']), 'tools');
  assert.deepEqual(await restore(ctx.home, 'codex'), []);
  assert.ok(await ctx.readText(auth) === login);
  assert.ok(await ctx.readText(file) === input);
});

test('Claude Code replaces legacy env routing without changing MCP or permissions and restores secrets', async t => {
  const ctx = await fixture(t);
  ctx.env.CLAUDE_CONFIG_DIR = path.join(ctx.home, 'custom claude');
  const file = path.join(ctx.env.CLAUDE_CONFIG_DIR, 'settings.json');
  const old = randomUUID();
  const settings = {
    model: 'opus', permissions: { deny: ['Read(.env)'] }, enabledMcpjsonServers: ['tools'],
    env: { KEEP: 'yes', CLAUDE_CODE_SUBAGENT_MODEL: 'local', ANTHROPIC_MODEL: 'old', ANTHROPIC_API_KEY: old, ANTHROPIC_AUTH_TOKEN: old },
  };
  const input = JSON.stringify(settings, null, 2) + '\n';
  const result = JSON.parse(await switchOn(ctx, claude, file, input, old));
  assert.deepEqual(result.permissions, settings.permissions);
  assert.deepEqual(result.enabledMcpjsonServers, settings.enabledMcpjsonServers);
  assert.equal(result.model, target.model);
  assert.equal(result.env.KEEP, 'yes');
  assert.ok(!('CLAUDE_CODE_SUBAGENT_MODEL' in result.env));
  assert.equal(result.env.ANTHROPIC_BASE_URL, 'https://link.invalid');
  assert.ok(result.env.ANTHROPIC_AUTH_TOKEN === target.apiKey);
  assert.ok(!('ANTHROPIC_MODEL' in result.env) && !('ANTHROPIC_API_KEY' in result.env));
  for (const tier of ['HAIKU', 'SONNET', 'OPUS', 'FABLE']) {
    assert.equal(result.env[`ANTHROPIC_DEFAULT_${tier}_MODEL`], target.model);
  }
  assert.deepEqual(await restore(ctx.home, 'claude'), []);
  assert.ok(await ctx.readText(file) === input);
});

for (const adapter of [codex, claude]) {
  test(`${adapter.id} handles absent and empty configs, detects secret drift and redacts parse failures`, async t => {
    const ctx = await fixture(t);
    assert.ok(ADAPTERS.includes(adapter));
    const [plan] = await adapter.planEnable(ctx, target);
    assert.equal(await ctx.readText(plan.file), null);
    assert.ok(plan.edits.every(edit => edit.value !== undefined));
    assert.equal((await adapter.verify(ctx, target)).ok, false);
    const output = await switchOn(ctx, adapter, plan.file, '');
    const secret = plan.edits.find(e => e.value === target.apiKey)!;
    await writeFile(plan.file, patch(plan.format, output, [{ ...secret, value: randomUUID() }]));
    assert.deepEqual(await adapter.verify(ctx, target), { ok: false, problems: [secret.path.join('.')] });
    await writeFile(plan.file, '[' + target.apiKey);
    const invalid = await adapter.verify(ctx, target);
    assert.ok(!invalid.ok && !JSON.stringify(invalid).includes(target.apiKey));
  });

  test(`${adapter.id} detects missing and obsolete CLIs, environment and policy overrides`,
    { skip: process.platform === 'win32' }, async t => {
      const ctx = await fixture(t);
      const cli = path.join(ctx.home, adapter.id);
      const stub = (version: string) => writeFile(cli,
        `#!/bin/sh\n[ "$1" = "--version" ] || exit 1\necho '${version}'\n`, { mode: 0o700 });
      assert.equal((await adapter.detect(ctx)).installed, false);
      await stub('0.1.0');
      assert.ok((await adapter.detect(ctx)).unsupportedReason);
      const isCodex = adapter === codex;
      await stub(isCodex ? 'codex-cli 0.110.0' : '2.1.45 (Claude Code)');
      const result = await adapter.detect(ctx);
      assert.equal(result.installed, true);
      assert.equal(result.version, isCodex ? '0.110.0' : '2.1.45');
      assert.equal(result.unsupportedReason, undefined);
      if (isCodex) assert.ok(result.notes.length);
      const key = isCodex ? 'CODEX_MODEL_PROVIDER' : 'ANTHROPIC_MODEL';
      ctx.env[key] = target.apiKey;
      const reason = (await adapter.detect(ctx)).unsupportedReason;
      if (isCodex) assert.equal(reason, undefined);
      else {
        assert.ok(reason?.includes(key) && !reason.includes(target.apiKey));
        assert.ok(result.notes.some(note => note.includes('ANTHROPIC_*')));
      }
      delete ctx.env[key];
      const read = ctx.readText;
      ctx.readText = async file => {
        if (file === '/etc/codex/requirements.toml') return 'allowed_model_providers = ["opendesign"]';
        if (file === '/etc/claude-code/managed-settings.json') return '{"env":{"ANTHROPIC_BASE_URL":"locked"}}';
        return read(file);
      };
      assert.ok((await adapter.detect(ctx)).unsupportedReason);
      ctx.readText = async file => file !== result.configFiles[0] ? null : isCodex
        ? 'profile = "work"\n[profiles.work]\nmodel_provider = "other"'
        : '{"apiKeyHelper":"other"}';
      assert.ok((await adapter.detect(ctx)).unsupportedReason);
    });
}

test('paths respect Windows and macOS configuration roots', async t => {
  const ctx = await fixture(t);
  ctx.platform = 'win32';
  ctx.home = 'C:\\Users\\Test';
  ctx.env.CODEX_HOME = 'D:\\Apps\\codex';
  assert.equal((await codex.planEnable(ctx, target))[0].file, 'D:\\Apps\\codex\\config.toml');
  assert.equal((await claude.planEnable(ctx, target))[0].file, 'C:\\Users\\Test\\.claude\\settings.json');
  ctx.platform = 'darwin';
  ctx.home = '/Users/test';
  delete ctx.env.CODEX_HOME;
  assert.equal((await codex.planEnable(ctx, target))[0].file, '/Users/test/.codex/config.toml');
  assert.equal((await claude.planEnable(ctx, target))[0].file, '/Users/test/.claude/settings.json');
});

test('Codex restore removes a newly created provider after unrelated user edits', async t => {
  const ctx = await fixture(t);
  const file = path.join(ctx.home, '.codex', 'config.toml');
  const output = await switchOn(ctx, codex, file, 'model = "old"\n');
  await writeFile(file, output + '\n[mcp_servers.new]\ncommand = "new"\n');
  assert.deepEqual(await restore(ctx.home, 'codex'), []);
  const config = parseConfig('toml', await readFile(file, 'utf8'));
  assert.equal(lookup(config, ['model']), 'old');
  assert.ok(lookup(config, ['model_providers', 'opendesign']) === undefined);
  assert.equal(lookup(config, ['mcp_servers', 'new', 'command']), 'new');
});

test('Codex restores an existing provider token and preserves independent options', async t => {
  const ctx = await fixture(t);
  const file = path.join(ctx.home, '.codex', 'config.toml');
  const old = randomUUID();
  const input = `[model_providers.opendesign]\nname = "Custom"\nexperimental_bearer_token = "${old}"\nrequest_max_retries = 2\n`;
  const output = await switchOn(ctx, codex, file, input, old);
  assert.ok(output.includes('request_max_retries = 2'));
  assert.deepEqual(await restore(ctx.home, 'codex'), []);
  assert.ok(await ctx.readText(file) === input);
});

test('missing token backup leaves the entire file intact and permits a later retry', async t => {
  const ctx = await fixture(t);
  const file = path.join(ctx.home, '.codex', 'config.toml');
  const old = randomUUID();
  const input = `[model_providers.opendesign]\nname = "Old"\nexperimental_bearer_token = "${old}"\n`;
  const switched = await switchOn(ctx, codex, file, input, old);
  const edited = switched + '\n[mcp_servers.mine]\ncommand = "keep"\n';
  await writeFile(file, edited);
  const dir = path.join(ctx.home, '.opentv', 'agent-models');
  const state = JSON.parse(await readFile(path.join(dir, 'state.json'), 'utf8'));
  const snapshot = path.join(dir, 'backups', state.agents.codex.files[0].baseline);
  await rm(snapshot);
  const conflicts = await restore(ctx.home, 'codex');
  assert.deepEqual(conflicts.map(c => c.field), ['model_providers.opendesign.experimental_bearer_token']);
  assert.ok(await ctx.readText(file) === edited);
  await writeFile(snapshot, input, { mode: 0o600 });
  assert.deepEqual(await restore(ctx.home, 'codex'), []);
  const result = parseConfig('toml', (await ctx.readText(file))!);
  assert.ok(lookup(result, ['model_providers', 'opendesign', 'experimental_bearer_token']) === old);
  assert.equal(lookup(result, ['mcp_servers', 'mine', 'command']), 'keep');
});

test('Windows command lookup distinguishes a missing CLI from an installed CLI that failed', () => {
  assert.equal(missingCli(9009, true), true);
  assert.equal(missingCli(1, true), false);
  assert.equal(missingCli(9009, false), false);
  assert.equal(missingCli('ENOENT', false), true);
});

test('desktop probes find version managers, reject conflicting providers and ignore disabled flags',
  { skip: process.platform === 'win32' }, async t => {
    const ctx = await fixture(t);
    for (const dir of ['.volta/bin', '.asdf/shims', '.bun/bin']) {
      const bin = path.join(ctx.home, dir);
      await mkdir(bin, { recursive: true });
      const stub = path.join(bin, 'codex');
      await writeFile(stub, '#!/bin/sh\necho 1.0.0\n', { mode: 0o700 });
      ctx.readText = async file => file.endsWith('.codex/config.toml') ? '[model_providers.opendesign.aws]\n' : null;
      assert.match((await codex.detect(ctx)).unsupportedReason!, /opendesign/);
      await rm(stub);
    }
    await writeFile(path.join(ctx.home, 'claude'), '#!/bin/sh\necho 3.0.0\n', { mode: 0o700 });
    let settings: object = { env: { CLAUDE_CODE_USE_GATEWAY: '0', CLAUDE_CODE_USE_VERTEX: ' false ' } };
    ctx.readText = async file => file.endsWith('.claude/settings.json') ? JSON.stringify(settings) : null;
    ctx.env.ANTHROPIC_API_KEY = '   ';
    ctx.env.CLAUDE_CODE_USE_MANTLE = 'FaLsE';
    assert.equal((await claude.detect(ctx)).unsupportedReason, undefined);
    for (const value of [' yes ', '1', 'TRUE']) {
      ctx.env.CLAUDE_CODE_USE_MANTLE = value;
      assert.match((await claude.detect(ctx)).unsupportedReason!, /MANTLE/);
    }
    delete ctx.env.CLAUDE_CODE_USE_MANTLE;
    for (settings of [{ modelOverrides: {} }, { env: { CLAUDE_CODE_USE_GATEWAY: 'YES' } }]) {
      assert.ok((await claude.detect(ctx)).unsupportedReason);
    }
  });

test('Claude restores the prior API key and subagent model alongside unrelated user edits', async t => {
  const ctx = await fixture(t);
  const file = path.join(ctx.home, '.claude', 'settings.json');
  const old = randomUUID();
  const env = { ANTHROPIC_API_KEY: old, CLAUDE_CODE_SUBAGENT_MODEL: 'local' };
  const active = JSON.parse(await switchOn(ctx, claude, file, JSON.stringify({ env }), old));
  assert.ok(!('ANTHROPIC_API_KEY' in active.env) && !('CLAUDE_CODE_SUBAGENT_MODEL' in active.env));
  await writeFile(file, JSON.stringify({ ...active, theme: 'dark' }));
  assert.deepEqual(await restore(ctx.home, 'claude'), []);
  const result = JSON.parse(await readFile(file, 'utf8'));
  assert.ok(result.env.ANTHROPIC_API_KEY === old);
  assert.equal(result.env.CLAUDE_CODE_SUBAGENT_MODEL, 'local');
  assert.equal(result.theme, 'dark');
});
