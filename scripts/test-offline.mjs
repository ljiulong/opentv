import { spawnSync } from 'node:child_process';
import { appendFileSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { liveCases, liveFiles } from './test-live-exclusions.mjs';
import { quarantine } from './test-quarantine.mjs';

const browserOnly = process.argv.includes('--browser-only');
const agents = process.argv.includes('--agents');
const skipBrowserTests = process.env.OPENTV_SKIP_BROWSER_TESTS === '1';
const skipHeavy3dTests = process.env.OPENTV_SKIP_HEAVY_3D_TESTS === '1';

// A renamed live scenario must fail discovery before a paid call can run.
if (!agents) {
  const source = readFileSync('tests/reference-scenarios.test.ts', 'utf8');
  for (const pattern of liveCases) {
    if (!source.includes(pattern.slice(1))) throw new Error('Stale live exclusion: ' + pattern);
  }
}

const isAgentTest = file => file.startsWith('tests/agent-models/') ||
  file.startsWith('tests/agents/') || file === 'tests/agent-stream-ui.test.ts' || file.startsWith('tests/pi-');

const HEAVY_3D_FILES = new Set([
  'tests/director3d-recording.test.ts',
]);

// Distribute long files across shards before the ordinary alphabetical tail.
// Keep catalog and balance away from the much longer workspace model suite.
const SLOW_TEST_ORDER = new Map([
  'tests/director3d-recording.test.ts',
  'tests/opendesign-workspace-model-guard.test.ts',
  'tests/opendesign-workspace-balance.test.ts',
  'tests/router-spa.test.ts',
  'tests/opendesign-catalog-availability.test.ts',
  'tests/mcp-agent.test.ts',
  'tests/workbench-inset-preview.test.ts',
  'tests/node-param-dock-popovers.test.ts',
  'tests/reference-scenarios.test.ts',
  'tests/lazy-chunk-recovery.test.ts',
  'tests/agent-composer-layout.test.ts',
  'tests/plane-qa-regressions.test.ts',
  'tests/agent-oneshot.test.ts',
  'tests/opend-7136-media-recovery.test.ts',
  'tests/agent-hermes.test.ts',
  'tests/tracert-tracking.test.ts',
  'tests/opend-7072-quick-connect.test.ts',
  'tests/seo-brand.test.ts',
  'tests/agent-models/account-text.test.ts',
].map((file, index) => [file, index]));

const BROWSER_TEST_PATTERN = /launchBrowser|puppeteer|CHROME_PATH|web\/dist|WEB_DIST|'web',\s*'dist'/;
// These tests inspect browser imports or synthesize test files as strings.
const NODE_GUARDS = new Set(['tests/test-infrastructure.test.ts', 'tests/test-offline.test.ts']);
const browserTestCache = new Map();
function isBrowserTest(file) {
  if (NODE_GUARDS.has(file)) return false;
  if (!browserTestCache.has(file)) {
    browserTestCache.set(file, BROWSER_TEST_PATTERN.test(readFileSync(file, 'utf8')));
  }
  return browserTestCache.get(file);
}

const shard = process.argv.find(arg => arg.startsWith('--shard='));
if (shard && (!browserOnly || !/^--shard=[12]\/2$/.test(shard))) {
  throw new Error('Expected --browser-only with --shard=1/2 or --shard=2/2');
}

const files = globSync('tests/**/*.test.ts')
  .map(file => file.split(sep).join('/'))
  .filter(file => !liveFiles.has(file) && isAgentTest(file) === agents)
  .filter(file => !browserOnly || isBrowserTest(file))
  .filter(file => !(skipBrowserTests && isBrowserTest(file)))
  .sort((a, b) => {
    const rankA = SLOW_TEST_ORDER.get(a) ?? (isBrowserTest(a) ? 100 : 200);
    const rankB = SLOW_TEST_ORDER.get(b) ?? (isBrowserTest(b) ? 100 : 200);
    return rankA - rankB || a.localeCompare(b);
  })
  // Partition before optional skips so the two most expensive files stay apart.
  .filter((_, index) => !shard || shard === `--shard=${index % 2 + 1}/2`)
  .filter(file => !(skipHeavy3dTests && HEAVY_3D_FILES.has(file)));

if (!files.length) throw new Error('No offline tests found');
const dir = process.env.OPENTV_TEST_ARTIFACTS;
if (dir) mkdirSync(dir, { recursive: true });
const scratch = mkdtempSync(join(tmpdir(), 'opentv-offline-'));

function positive(value, fallback) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

function warn(message) {
  console.warn('::warning::' + message);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '⚠️ ' + message + '\n\n');
}

function run(group, batch, concurrency, classify = false) {
  if (!batch.length) return { ok: true, retry: [] };
  console.log(`Running ${group} (${batch.length} files, concurrency ${concurrency}):\n${batch.join('\n')}`);
  const report = join(scratch, group + '.json');
  const args = [
    '--experimental-strip-types', '--test', '--test-force-exit',
    '--test-timeout=' + positive(process.env.OPENTV_TEST_FILE_TIMEOUT_MS, 240_000),
    '--test-concurrency=' + concurrency,
    '--test-skip-pattern=' + liveCases.join('|'),
    '--test-reporter=spec', '--test-reporter-destination=stdout',
  ];
  if (classify || dir) {
    const reporter = classify ? new URL('./test-browser-reporter.mjs', import.meta.url).href : 'tap';
    // Node flushes reporter destinations with fsync, which fails on Windows NUL.
    args.push('--test-reporter=' + reporter, '--test-reporter-destination=' + join(dir || scratch, group + '.tap'));
  }
  const env = { ...process.env, OPENTV_TEST_MODE: '1', OPENTV_BROWSER_REPORT: report };
  // Reuse compilation across isolated Node workers. Coverage needs fresh compilation.
  if (group === 'node' && env.NODE_COMPILE_CACHE === undefined &&
      env.NODE_DISABLE_COMPILE_CACHE !== '1' && !env.NODE_V8_COVERAGE) {
    env.NODE_COMPILE_CACHE = scratch;
  }
  const result = spawnSync(process.execPath, [...args, ...batch], { stdio: 'inherit', env });
  if (result.error) throw result.error;
  if (result.signal) throw new Error(group + ' interrupted by ' + result.signal);
  if (result.status !== 1 || !classify) return { ok: result.status === 0, retry: [] };
  const { retry, blocked } = JSON.parse(readFileSync(report, 'utf8'));
  const failed = batch.filter(file => retry.includes(resolve(file)));
  return { ok: !blocked && failed.length > 0 && failed.length === retry.length, retry: failed };
}

try {
  const node = files.filter(file => !isBrowserTest(file));
  const browser = files.filter(file => isBrowserTest(file) && !quarantine.has(file));
  const heavy = browser.filter(file => HEAVY_3D_FILES.has(file));
  const regular = browser.filter(file => !HEAVY_3D_FILES.has(file));
  const started = performance.now();
  const recovered = [];
  const persistent = [];
  let passed = run('node', node, positive(process.env.OPENTV_TEST_CONCURRENCY, 6)).ok;
  const retry = [];
  for (const result of [
    run('browser', regular, positive(process.env.OPENTV_BROWSER_CONCURRENCY, 2), true),
    run('swiftshader', heavy, 1, true),
  ]) {
    if (!result.ok) passed = false;
    retry.push(...result.retry);
  }
  for (const [index, file] of retry.entries()) {
    console.log('Retrying isolated browser failure once: ' + file);
    if (run('retry-' + index, [file], 1).ok) {
      recovered.push(file);
      warn('FLAKY ' + file + ' passed on the isolated retry.');
    } else {
      persistent.push(file);
      passed = false;
    }
  }
  let quarantineIndex = 0;
  for (const [file, issue] of quarantine) {
    if (!/^OPEND-\d+$/.test(issue) || !isBrowserTest(file)) throw new Error('Invalid quarantine entry: ' + file);
    if (!files.includes(file)) continue;
    const result = run(`quarantine-${issue}-${quarantineIndex++}`, [file], 1);
    warn(`QUARANTINE ${issue} ${file} ${result.ok ? 'passed' : 'failed'}`);
  }
  if (dir) {
    writeFileSync(join(dir, 'flaky-events.json'), JSON.stringify({
      time: Date.now(), durationMs: Math.ceil(performance.now() - started),
      files: browser, recovered, persistent,
    }));
  }
  if (!passed) process.exitCode = 1;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
