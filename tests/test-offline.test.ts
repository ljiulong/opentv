import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { childCompileCache } from './fixtures/compile-cache.ts';
import { liveCases } from '../scripts/test-live-exclusions.mjs';

function sandbox(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'offline-runner-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'tests/agents'), { recursive: true });
  const summary = join(cwd, 'summary');
  const env = { ...process.env, GITHUB_STEP_SUMMARY: summary, OPENTV_TEST_ARTIFACTS: join(cwd, 'artifacts') };
  for (const key of ['NODE_TEST_CONTEXT', 'OPENTV_SKIP_BROWSER_TESTS', 'OPENTV_SKIP_HEAVY_3D_TESTS',
    'OPENTV_TEST_CONCURRENCY', 'OPENTV_BROWSER_CONCURRENCY']) Reflect.deleteProperty(env, key);
  return {
    cwd, env, summary,
    fixture(name: string, body: string) {
      writeFileSync(join(cwd, 'tests/agents', name + '.test.ts'), `
        import { test } from 'node:test';
        import assert from 'node:assert/strict';
        import { appendFileSync, existsSync } from 'node:fs';
        test('${name}', () => {
          assert.equal(process.env.OPENTV_TEST_MODE, '1');
          const first = !existsSync('${name}');
          appendFileSync('${name}', 'x');
          ${body}
        });
      `);
    },
    attempts(name: string) {
      return readFileSync(join(cwd, name), 'utf8').length;
    },
    run(...args: string[]) {
      return spawnSync(process.execPath, [resolve('scripts/test-offline.mjs'), '--agents', ...args],
        { cwd, env, encoding: 'utf8' });
    },
  };
}

test('isolated child environments inherit only the offline compile cache setting', () => {
  const settings = { OPENTV_TEST_MODE: '1', NODE_COMPILE_CACHE: 'cache', HOME: 'private', NODE_OPTIONS: '--trace-warnings' };
  assert.deepEqual(childCompileCache(settings), { NODE_COMPILE_CACHE: 'cache' });
  assert.deepEqual(childCompileCache({ ...settings, OPENTV_TEST_MODE: '0' }), {});
  assert.deepEqual(childCompileCache({ ...settings, NODE_DISABLE_COMPILE_CACHE: '1' }), {});
  assert.deepEqual(childCompileCache({ ...settings, NODE_V8_COVERAGE: 'coverage' }), {});
});

test('the Node pool shares a temporary compile cache across files and removes it after a failure', t => {
  const box = sandbox(t);
  for (const key of ['NODE_COMPILE_CACHE', 'NODE_DISABLE_COMPILE_CACHE', 'NODE_V8_COVERAGE']) {
    Reflect.deleteProperty(box.env, key);
  }
  for (const name of ['one', 'two']) {
    box.fixture(name, `
      assert.ok(process.env.NODE_COMPILE_CACHE);
      assert.ok(existsSync(process.env.NODE_COMPILE_CACHE));
      appendFileSync('directories', process.env.NODE_COMPILE_CACHE + '\\n');
      if ('${name}' === 'two') assert.fail('exercising cleanup');
    `);
  }
  const result = box.run();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /exercising cleanup/);
  const directories = readFileSync(join(box.cwd, 'directories'), 'utf8').trim().split('\n');
  assert.equal(directories.length, 2);
  assert.equal(directories[0], directories[1]);
  assert.equal(existsSync(directories[0]), false);
});

test('the offline runner preserves an explicit cache and respects opt-out and coverage runs', t => {
  const box = sandbox(t);
  for (const key of ['NODE_COMPILE_CACHE', 'NODE_DISABLE_COMPILE_CACHE', 'NODE_V8_COVERAGE']) {
    Reflect.deleteProperty(box.env, key);
  }
  const cache = join(box.cwd, 'explicit cache');
  mkdirSync(cache);
  Object.assign(box.env, { NODE_COMPILE_CACHE: cache });
  box.fixture('configured', `assert.equal(process.env.NODE_COMPILE_CACHE, ${JSON.stringify(cache)});`);
  const configured = box.run();
  assert.equal(configured.status, 0, configured.stdout + configured.stderr);
  assert.ok(existsSync(cache));
  Reflect.deleteProperty(box.env, 'NODE_COMPILE_CACHE');
  box.fixture('configured', 'assert.equal(process.env.NODE_COMPILE_CACHE, undefined);');
  for (const [key, value] of [['NODE_DISABLE_COMPILE_CACHE', '1'], ['NODE_V8_COVERAGE', join(box.cwd, 'coverage')]]) {
    Object.assign(box.env, { [key]: value });
    const result = box.run();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    Reflect.deleteProperty(box.env, key);
  }
});

test('browser files are excluded from Node and partitioned exactly once, including fixture launches', t => {
  const box = sandbox(t);
  box.fixture('node', '');
  box.fixture('foo', 'const launchBrowser = () => {}; launchBrowser();');
  box.fixture('bar', 'const launchBrowser = () => {}; launchBrowser();');
  Object.assign(box.env, { OPENTV_SKIP_BROWSER_TESTS: '1' });
  const node = box.run();
  assert.equal(node.status, 0, node.stdout + node.stderr);
  assert.match(node.stdout, /Running node \(1 files, concurrency 6\)/);
  Reflect.deleteProperty(box.env, 'OPENTV_SKIP_BROWSER_TESTS');
  for (const shard of [1, 2]) {
    const result = box.run('--browser-only', '--shard=' + shard + '/2');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /Running browser \(1 files, concurrency 2\)/);
  }
  for (const name of ['node', 'foo', 'bar']) assert.equal(box.attempts(name), 1);
});

test('isolated retries report recovered files and never re-run healthy siblings', t => {
  const box = sandbox(t);
  // Windows runs the agent suite without an artifact directory.
  Reflect.deleteProperty(box.env, 'OPENTV_TEST_ARTIFACTS');
  box.fixture('crash', '/* launchBrowser */ if (first) throw new Error("Page crashed!");');
  box.fixture('healthy', '/* launchBrowser */');
  const result = box.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(box.attempts('crash'), 2);
  assert.equal(box.attempts('healthy'), 1);
  assert.match(readFileSync(box.summary, 'utf8'), /FLAKY tests\/agents\/crash.test.ts/);
});

test('persistent startup failures stop after one retry, assertions and selector timeouts get none', t => {
  const box = sandbox(t);
  box.fixture('timeout', '/* launchBrowser */ throw Object.assign(new Error("Timed out after 30000 ms while waiting for the WS endpoint URL to appear in stdout!"), { name: "TimeoutError" });');
  box.fixture('assertion', '/* launchBrowser */ assert.fail("Page crashed!");');
  box.fixture('selector', '/* launchBrowser */ throw Object.assign(new Error("Waiting for selector failed"), { name: "TimeoutError" });');
  box.fixture('node', 'throw new Error("Page crashed!");');
  const result = box.run();
  assert.equal(result.status, 1);
  assert.equal(box.attempts('timeout'), 2, result.stdout + result.stderr);
  for (const name of ['assertion', 'selector', 'node']) assert.equal(box.attempts(name), 1);
});

test('the Node-only CI pool runs the guardrails and runner tests despite browser keywords', t => {
  const { cwd, env } = sandbox(t);
  writeFileSync(join(cwd, 'tests/reference-scenarios.test.ts'), liveCases.map(pattern => '// ' + pattern).join('\n'));
  for (const name of ['test-infrastructure', 'test-offline', 'browser-helper']) {
    writeFileSync(join(cwd, 'tests', name + '.test.ts'), '// puppeteer launchBrowser CHROME_PATH web/dist');
  }
  const result = spawnSync(process.execPath, [resolve('scripts/test-offline.mjs')], {
    cwd, env: { ...env, OPENTV_SKIP_BROWSER_TESTS: '1' }, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /tests\/test-infrastructure\.test\.ts/);
  assert.match(result.stdout, /tests\/test-offline\.test\.ts/);
  assert.doesNotMatch(result.stdout, /browser-helper/);
});

test('offline artifacts distinguish recovered retries from persistent failures and include healthy runs', t => {
  const box = sandbox(t);
  box.fixture('node', '');
  box.fixture('healthy', '/* launchBrowser */');
  box.fixture('crash', '/* launchBrowser */ if (first) throw new Error("Page crashed!");');
  box.fixture('persistent', '/* launchBrowser */ throw new Error("Target crashed");');
  const result = box.run();
  assert.equal(result.status, 1);
  const report = () => JSON.parse(readFileSync(join(box.env.OPENTV_TEST_ARTIFACTS, 'flaky-events.json'), 'utf8'));
  const sample = report();
  assert.deepEqual(sample.files, ['tests/agents/crash.test.ts', 'tests/agents/healthy.test.ts', 'tests/agents/persistent.test.ts']);
  assert.deepEqual(sample.recovered, ['tests/agents/crash.test.ts']);
  assert.deepEqual(sample.persistent, ['tests/agents/persistent.test.ts']);
  assert.ok(sample.durationMs > 0);
  box.fixture('persistent', '/* launchBrowser */');
  assert.equal(box.run().status, 0);
  assert.deepEqual(report().recovered, []);
  assert.deepEqual(report().persistent, []);
});
