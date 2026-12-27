import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launchBrowser, resolveChromeBinary } from './helpers/browser.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';
import {
  clearAgentDiscoveryCache,
  discoverLocalAgents,
  inspectLocalAgent,
  saveCustomAgent,
  waitForAgentDiscoveryIdle,
} from '../server/agents/discovery.ts';
import {
  ensureMacOsIsolatedKeychain,
  MACOS_KEYCHAIN_DB_REL,
  MACOS_KEYCHAIN_MARKER_REL,
  MACOS_KEYCHAIN_PREFERENCES_REL,
} from '../server/agents/macos-isolated-keychain.ts';
import { createServer } from '../server/index.ts';
import { getLocalAgentProbeState } from '../shared/agent-utils.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_DIST_DIR = path.join(REPO_ROOT, 'web', 'dist');
const POSIX_ONLY = { skip: process.platform === 'win32' };

async function readSpawnLog(logPath: string): Promise<string[]> {
  try {
    const raw = await readFile(logPath, 'utf8');
    return raw
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    // fail-open: spawn log does not exist until a child process writes to it
    return [];
  }
}

async function writeSpyCli(
  binDir: string,
  name: string,
  logPath: string,
  bodyJs: string,
): Promise<string> {
  const binPath = path.join(binDir, name);
  const script = `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ bin: ${JSON.stringify(name)}, args }) + '\\n');
${bodyJs}
`;
  await writeFile(binPath, script, 'utf8');
  await chmod(binPath, 0o755);
  return binPath;
}

function readParentDefaultKeychain(): string | null {
  const result = spawnSync('/usr/bin/security', ['default-keychain', '-d', 'user'], {
    env: { HOME: os.homedir(), PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  // An offline run may itself use a clean HOME without a login keychain.
  const missing = 'security: SecKeychainCopyDomainDefault user: A default keychain could not be found.';
  if (result.status === 1 && result.stderr.trim() === missing) {
    return null;
  }
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

describe('OPEND-7487: On-demand local Agent inspection (zero unsolicited CLI spawns)', () => {
  it(
    'never spawns unused CLIs (including --version/--help) across no-cache, valid-cache, expired-cache, and rescan',
    POSIX_ONLY,
    async (t) => {
      const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-7487-static-'));
      const fixture = manageOpenDesignFixture(t, root);
      const binDir = path.join(root, 'bin');
      const homeDir = path.join(root, 'isolated-home');
      const cachePath = path.join(root, 'agent-discovery-cache.json');
      const spawnLog = path.join(root, 'spawns.ndjson');

      await mkdir(binDir, { recursive: true });
      await mkdir(homeDir, { recursive: true });

      const traeBin = await writeSpyCli(
        binDir,
        'traecli',
        spawnLog,
        `console.error('TRAE MUST NOT BE SPAWNED'); process.exit(1);`,
      );
      const codexBin = await writeSpyCli(
        binDir,
        'codex',
        spawnLog,
        `
if (args[0] === '--version') { console.log('codex-cli 0.99.0'); process.exit(0); }
if (args[0] === 'login' && args[1] === 'status') { console.log('Logged in as test@example.com'); process.exit(0); }
if (args[0] === '--help') { console.log('Usage: codex [--model] [--effort]'); process.exit(0); }
if (args[0] === 'debug' && args[1] === 'models') { console.log(JSON.stringify({ models: [{ slug: 'gpt-5.4' }, { slug: 'gpt-5.3-codex' }] })); process.exit(0); }
process.exit(0);
`,
      );
      const customBin = await writeSpyCli(
        binDir,
        'my-custom-agent',
        spawnLog,
        `if (args[0] === '--version') { console.log('1.2.3'); process.exit(0); } process.exit(0);`,
      );

      fixture.setEnvironment({
        HOME: homeDir,
        OPENTV_HOME: root,
        PATH: binDir,
        OPENTV_AGENT_MODELS: '0',
        OPENTV_TELEMETRY: '0',
      });

      await saveCustomAgent({
        id: 'my-custom',
        label: 'My Custom CLI',
        bin: customBin,
        models: ['custom-model-1'],
        supportsMcp: true,
      });

      // 1. No cache: cold start + rescan detect installed binaries with ZERO CLI spawns
      clearAgentDiscoveryCache();
      const noCacheAgents = await discoverLocalAgents({ refresh: false });
      await waitForAgentDiscoveryIdle();
      const noCacheRescan = await discoverLocalAgents({ refresh: true });
      await waitForAgentDiscoveryIdle();

      assert.deepEqual(await readSpawnLog(spawnLog), [], 'No-cache discovery & rescan must spawn 0 CLIs');
      for (const list of [noCacheAgents, noCacheRescan]) {
        const trae = list.find((a) => a.id === 'trae-cli');
        const codex = list.find((a) => a.id === 'codex');
        const custom = list.find((a) => a.id === 'my-custom');
        assert.equal(trae?.installed, true);
        assert.equal(trae?.bin, traeBin);
        assert.equal(trae?.probeState, 'unchecked');
        assert.equal(getLocalAgentProbeState(trae!), 'unchecked');
        assert.equal(trae?.version, undefined);

        assert.equal(codex?.installed, true);
        assert.equal(codex?.bin, codexBin);
        assert.equal(codex?.probeState, 'unchecked');

        assert.equal(custom?.installed, true);
        assert.equal(custom?.probeState, 'unchecked');
        assert.equal(custom?.version, undefined);
      }

      // 2. Valid cache: restores cached version/models/state with ZERO CLI spawns
      await writeFile(
        cachePath,
        JSON.stringify({
          codex: {
            bin: codexBin,
            version: '0.99.0',
            auth: 'ready',
            probeState: 'ready',
            modelItems: [{ id: 'gpt-5.4', label: 'gpt-5.4', source: 'cli' }],
            checkedAt: new Date().toISOString(),
            connectedAt: new Date().toISOString(),
          },
          'trae-cli': {
            bin: traeBin,
            version: '0.120.52',
            auth: 'ready',
            probeState: 'ready',
            modelItems: [{ id: 'trae-pro', label: 'trae-pro', source: 'cli' }],
            checkedAt: new Date().toISOString(),
            connectedAt: new Date().toISOString(),
          },
        }),
        'utf8',
      );
      clearAgentDiscoveryCache();
      const validCacheAgents = await discoverLocalAgents({ refresh: true });
      await waitForAgentDiscoveryIdle();
      assert.deepEqual(await readSpawnLog(spawnLog), [], 'Valid-cache discovery must spawn 0 CLIs');
      const cachedCodex = validCacheAgents.find((a) => a.id === 'codex');
      assert.equal(cachedCodex?.probeState, 'ready');
      assert.equal(cachedCodex?.version, '0.99.0');
      assert.deepEqual(cachedCodex?.models, ['gpt-5.4']);

      // 3. Expired cache (> 24h old): falls back to unchecked with ZERO CLI spawns
      const expiredIso = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
      await writeFile(
        cachePath,
        JSON.stringify({
          codex: {
            bin: codexBin,
            version: '0.99.0',
            auth: 'ready',
            probeState: 'ready',
            modelItems: [{ id: 'gpt-5.4', label: 'gpt-5.4', source: 'cli' }],
            checkedAt: expiredIso,
            connectedAt: expiredIso,
          },
          'trae-cli': {
            bin: traeBin,
            version: '0.120.52',
            auth: 'ready',
            probeState: 'ready',
            modelItems: [{ id: 'trae-pro', label: 'trae-pro', source: 'cli' }],
            checkedAt: expiredIso,
            connectedAt: expiredIso,
          },
        }),
        'utf8',
      );
      clearAgentDiscoveryCache();
      const expiredAgents = await discoverLocalAgents({ refresh: true });
      await waitForAgentDiscoveryIdle();
      assert.deepEqual(await readSpawnLog(spawnLog), [], 'Expired-cache discovery must spawn 0 CLIs');
      assert.equal(expiredAgents.find((a) => a.id === 'trae-cli')?.probeState, 'unchecked');
      assert.equal(expiredAgents.find((a) => a.id === 'codex')?.probeState, 'unchecked');
      assert.equal(expiredAgents.find((a) => a.id === 'codex')?.version, undefined);
    },
  );

  it(
    'deduplicates concurrent single-agent inspect and handles timeout, cancellation, and missing credentials without auto-retry',
    POSIX_ONLY,
    async (t) => {
      const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-7487-inspect-'));
      const fixture = manageOpenDesignFixture(t, root);
      const binDir = path.join(root, 'bin');
      const homeDir = path.join(root, 'isolated-home');
      const spawnLog = path.join(root, 'spawns.ndjson');
      const authStateFile = path.join(root, 'codex-auth-state.txt');

      await mkdir(binDir, { recursive: true });
      await mkdir(homeDir, { recursive: true });
      await writeFile(authStateFile, 'missing', 'utf8');

      // Trae CLI must never be spawned during Codex / Gemini inspection
      await writeSpyCli(
        binDir,
        'traecli',
        spawnLog,
        `console.error('TRAE SHOULD NOT RUN'); process.exit(1);`,
      );

      // Codex CLI: first returns missing credentials, then becomes ready after manual sign-in
      await writeSpyCli(
        binDir,
        'codex',
        spawnLog,
        `
const state = fs.readFileSync(${JSON.stringify(authStateFile)}, 'utf8').trim();
setTimeout(() => {
  if (args[0] === '--version') { console.log('codex-cli 0.99.1'); process.exit(0); }
  if (args[0] === 'login' && args[1] === 'status') {
    if (state === 'missing') { console.error('Not logged in'); process.exit(1); }
    console.log('Logged in');
    process.exit(0);
  }
  if (args[0] === '--help') { console.log('Usage: codex [--model] [--effort]'); process.exit(0); }
  if (args[0] === 'debug' && args[1] === 'models') {
    if (state === 'missing') { process.exit(1); }
    console.log(JSON.stringify({ models: [{ slug: 'gpt-5.4' }, { slug: 'gpt-5.3-codex' }] }));
    process.exit(0);
  }
  process.exit(1);
}, 120);
`,
      );

      // Slow hanging CLI for timeout and cancellation tests
      await writeSpyCli(
        binDir,
        'gemini',
        spawnLog,
        `setInterval(() => {}, 10_000);`,
      );

      fixture.setEnvironment({
        HOME: homeDir,
        OPENTV_HOME: root,
        PATH: binDir,
        OPENTV_AGENT_MODELS: '0',
        OPENTV_TELEMETRY: '0',
      });

      await discoverLocalAgents();
      assert.deepEqual(await readSpawnLog(spawnLog), []);

      // 1. Concurrent inspection of codex merges into one run & surfaces auth_required without touching traecli
      const [c1, c2] = await Promise.all([inspectLocalAgent('codex'), inspectLocalAgent('codex')]);
      assert.equal(c1.probeState, 'auth_required');
      assert.equal(c2.probeState, 'auth_required');
      assert.equal(c1.auth, 'missing');
      const spawnsAfterAuth = (await readSpawnLog(spawnLog)).map((l) => JSON.parse(l) as { bin: string; args: string[] });
      assert.equal(
        spawnsAfterAuth.filter((s) => s.bin === 'traecli').length,
        0,
        'Inspecting codex must never spawn traecli',
      );
      assert.equal(
        spawnsAfterAuth.filter((s) => s.bin === 'codex' && s.args[0] === '--version').length,
        1,
        'Concurrent codex inspections must deduplicate into one probe',
      );

      // Subsequent passive discoverLocalAgents must NOT auto-retry codex
      const afterAuthDiscover = await discoverLocalAgents({ refresh: true });
      assert.equal(afterAuthDiscover.find((a) => a.id === 'codex')?.probeState, 'auth_required');
      assert.equal(
        (await readSpawnLog(spawnLog)).length,
        spawnsAfterAuth.length,
        'auth_required must not auto-retry on refresh',
      );

      // 2. Timeout on gemini transitions to failed, stops auto-retry, and leaves codex & traecli untouched
      const timedOut = await inspectLocalAgent('gemini', { timeoutMs: 250 });
      assert.equal(timedOut.probeState, 'failed');
      assert.match(timedOut.discoveryError ?? '', /timed out/i);
      const countAfterTimeout = (await readSpawnLog(spawnLog)).length;
      const afterTimeoutDiscover = await discoverLocalAgents({ refresh: true });
      assert.equal(afterTimeoutDiscover.find((a) => a.id === 'gemini')?.probeState, 'failed');
      assert.equal(
        (await readSpawnLog(spawnLog)).length,
        countAfterTimeout,
        'Timed-out agent must not auto-retry',
      );

      // 3. User cancellation aborts promptly, transitions to failed, and does not auto-retry
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 80);
      const cancelled = await inspectLocalAgent('gemini', { signal: controller.signal, timeoutMs: 5_000 });
      assert.equal(cancelled.probeState, 'failed');
      assert.match(cancelled.discoveryError ?? '', /cancelled/i);
      const countAfterCancel = (await readSpawnLog(spawnLog)).length;
      const afterCancelDiscover = await discoverLocalAgents({ refresh: true });
      assert.equal(afterCancelDiscover.find((a) => a.id === 'gemini')?.probeState, 'failed');
      assert.equal(
        (await readSpawnLog(spawnLog)).length,
        countAfterCancel,
        'Cancelled agent must not auto-retry',
      );

      // 4. Manual retry on codex after credentials are available succeeds without touching traecli or gemini
      await writeFile(authStateFile, 'ready', 'utf8');
      const lastWaiter = new AbortController();
      const abandoned = inspectLocalAgent('codex', { signal: lastWaiter.signal });
      lastWaiter.abort();
      // Two immediate retries must share a fresh run, never the abandoned result.
      const duringCleanup = new AbortController();
      const detached = inspectLocalAgent('codex', { signal: duringCleanup.signal });
      duringCleanup.abort();
      const retry = inspectLocalAgent('codex');
      const concurrentRetry = inspectLocalAgent('codex');
      assert.match((await abandoned).discoveryError ?? '', /cancelled/i);
      assert.match((await detached).discoveryError ?? '', /cancelled/i);
      const readyCodex = await retry;
      assert.equal(await concurrentRetry, readyCodex);
      assert.equal(readyCodex.probeState, 'ready');
      assert.equal(readyCodex.auth, 'ready');
      assert.ok(readyCodex.models.includes('gpt-5.4'));

      const finalSpawns = (await readSpawnLog(spawnLog)).map((l) => JSON.parse(l) as { bin: string; args: string[] });
      assert.equal(
        finalSpawns.filter((s) => s.bin === 'traecli').length,
        0,
        'Unused traecli must have 0 spawns throughout entire lifecycle',
      );
    },
  );

  it(
    'isolated HOME browser E2E: cold start, browsing picker, and rescan never spawn traecli; single recheck inspects only target agent',
    POSIX_ONLY,
    async (t) => {
      const chrome = resolveChromeBinary();
      if (!chrome || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
        t.skip('Chrome binary or web/dist not available');
        return;
      }

      const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-7487-e2e-'));
      const fixture = manageOpenDesignFixture(t, root);
      const binDir = path.join(root, 'bin');
      const homeDir = path.join(root, 'isolated-home');
      const configPath = path.join(root, 'config.json');
      const spawnLog = path.join(root, 'spawns.ndjson');

      await mkdir(binDir, { recursive: true });
      await mkdir(homeDir, { recursive: true });

      await writeSpyCli(
        binDir,
        'traecli',
        spawnLog,
        `console.error('TRAE MUST NOT RUN IN ISOLATED HOME'); process.exit(1);`,
      );
      await writeSpyCli(
        binDir,
        'claude',
        spawnLog,
        `console.error('CLAUDE MUST NOT RUN WHEN UNSELECTED'); process.exit(1);`,
      );
      await writeSpyCli(
        binDir,
        'codex',
        spawnLog,
        `
if (args[0] === '--version') { console.log('codex-cli 0.99.2'); process.exit(0); }
if (args[0] === 'login' && args[1] === 'status') { console.log('Logged in'); process.exit(0); }
if (args[0] === '--help') { console.log('Usage: codex [--model] [--effort]'); process.exit(0); }
if (args[0] === 'debug' && args[1] === 'models') { console.log(JSON.stringify({ models: [{ slug: 'gpt-5.4' }] })); process.exit(0); }
process.exit(1);
`,
      );

      fixture.setEnvironment({
        HOME: homeDir,
        OPENTV_HOME: root,
        PATH: binDir,
        OPENTV_AGENT_MODELS: '0',
        OPENTV_TELEMETRY: '0',
      });

      const handle = await createServer({
        projectsDir: path.join(root, 'projects'),
        configPath,
        templatesPath: path.join(root, 'templates.json'),
        webDistDir: WEB_DIST_DIR,
        prismCatalog: { env: 'off' },
        enableWatcher: false,
        tracking: { spmA: null },
      });
      fixture.trackStudio(handle);
      const addr = await handle.listen(0, '127.0.0.1');
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      const browser = await launchBrowser(t, {
        executablePath: chrome,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu'],
      });

      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 860 });

      // 1. Cold start Home page (uses built-in model by default) + open AgentModelPicker on built-in tab
      await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="home-agent-picker"]', { timeout: 15_000 });
      await page.click('[data-testid="home-agent-picker"]');
      await page.waitForSelector('[data-picker-agent="trae-cli"]', { timeout: 10_000 });
      await page.waitForSelector('[data-picker-agent="codex"]', { timeout: 10_000 });
      await new Promise((r) => setTimeout(r, 250));
      assert.deepEqual(
        await readSpawnLog(spawnLog),
        [],
        'Cold start and opening AgentModelPicker on built-in tab must spawn 0 third-party CLIs',
      );

      // 2. Open Settings -> Local Agents and rescan installation list (0 CLI spawns)
      await page.goto(`${baseUrl}/settings/local`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="local-agent-item-codex"]', { timeout: 15_000 });
      await page.waitForSelector('[data-testid="local-agent-item-claude"]', { timeout: 15_000 });

      const codexStateBefore = await page.$eval(
        '[data-testid="local-agent-item-codex"]',
        (el) => el.getAttribute('data-probe-state'),
      );
      const claudeStateBefore = await page.$eval(
        '[data-testid="local-agent-item-claude"]',
        (el) => el.getAttribute('data-probe-state'),
      );
      assert.equal(codexStateBefore, 'unchecked');
      assert.equal(claudeStateBefore, 'unchecked');

      // Click full list rescan button — must still NOT spawn any CLI
      await page.click('[data-testid="local-agents-rescan-btn"]');
      await new Promise((r) => setTimeout(r, 300));
      assert.deepEqual(
        await readSpawnLog(spawnLog),
        [],
        'Cold start + Settings Local Agents + Rescan must spawn 0 third-party CLIs',
      );

      // 3. Explicitly clicking Codex automatically inspects ONLY codex and surfaces live models & version,
      //    while claude and traecli remain untouched with 0 spawns
      await page.click('[data-testid="local-agent-item-codex"]');
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="local-agent-status-pill"]')?.getAttribute('data-probe-state') ===
          'ready',
        { timeout: 10_000 },
      );

      const spawns = (await readSpawnLog(spawnLog)).map((l) => JSON.parse(l) as { bin: string; args: string[] });
      assert.ok(spawns.some((s) => s.bin === 'codex'), 'Expected codex to be inspected on demand when clicked');
      assert.equal(
        spawns.filter((s) => s.bin === 'traecli').length,
        0,
        'Clicking codex must NEVER spawn traecli',
      );
      assert.equal(
        spawns.filter((s) => s.bin === 'claude').length,
        0,
        'Clicking codex must NEVER spawn claude',
      );
      const claudeStateAfter = await page.$eval(
        '[data-testid="local-agent-item-claude"]',
        (el) => el.getAttribute('data-probe-state'),
      );
      assert.equal(claudeStateAfter, 'unchecked');
    },
  );

  it('provisions isolated macOS empty keychain without ever touching the real host HOME', async (t) => {
    const isolatedHome = await mkdtemp(path.join(os.tmpdir(), 'opentv-7487-keychain-'));
    t.after(() => rm(isolatedHome, { recursive: true, force: true }));

    // Guard: never touches the real host HOME
    const realHome = os.userInfo().homedir;
    const hostCalls: string[][] = [];
    assert.equal(
      ensureMacOsIsolatedKeychain(realHome, {
        platform: 'darwin',
        hostHome: realHome,
        execSecurity: (args) => {
          hostCalls.push([...args]);
        },
      }),
      false,
    );
    assert.deepEqual(hostCalls, [], 'Real host HOME must never invoke security');

    // Cross-platform unit check with mocked security runner
    const mockCalls: string[][] = [];
    const mockHome = path.join(isolatedHome, 'mock');
    await mkdir(mockHome, { recursive: true });
    assert.equal(
      ensureMacOsIsolatedKeychain(mockHome, {
        platform: 'darwin',
        hostHome: realHome,
        execSecurity: (args) => {
          mockCalls.push([...args]);
          if (args[0] === 'create-keychain') {
            void mkdir(path.dirname(args[3]), { recursive: true }).catch(() => {
              // fail-open: mock directory creation in unit test
            });
          }
        },
      }),
      true,
    );
    assert.deepEqual(
      mockCalls.map((c) => c[0]),
      ['create-keychain', 'set-keychain-settings', 'default-keychain', 'list-keychains'],
    );
    assert.ok(existsSync(path.join(mockHome, MACOS_KEYCHAIN_MARKER_REL)));

    // Real macOS verification: isolated HOME accepts generic-password write with zero -25307 prompt
    if (process.platform === 'darwin') {
      const darwinHome = path.join(isolatedHome, 'real-darwin');
      await mkdir(darwinHome, { recursive: true });
      const hostDefaultBefore = readParentDefaultKeychain();
      assert.equal(ensureMacOsIsolatedKeychain(darwinHome), true);
      assert.ok(existsSync(path.join(darwinHome, MACOS_KEYCHAIN_DB_REL)));
      assert.ok(existsSync(path.join(darwinHome, MACOS_KEYCHAIN_PREFERENCES_REL)));
      const isolatedEnv = { HOME: darwinHome, PATH: '/usr/bin:/bin' };
      const isolatedDefault = execFileSync('/usr/bin/security', ['default-keychain', '-d', 'user'], {
        env: isolatedEnv,
        encoding: 'utf8',
      }).trim();
      assert.ok(isolatedDefault.includes('od-session.keychain-db'), isolatedDefault);
      execFileSync(
        '/usr/bin/security',
        ['add-generic-password', '-U', '-a', 'trae', '-s', 'test-key-opend-7487', '-w', 'ok'],
        {
          env: isolatedEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      const hostDefaultAfter = readParentDefaultKeychain();
      assert.equal(hostDefaultAfter, hostDefaultBefore, 'Host login keychain must remain completely untouched');
    }
  });
});
