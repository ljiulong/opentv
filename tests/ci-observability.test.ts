import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from 'yaml';

const workflow = (name: string) => parse(readFileSync('.github/workflows/' + name + '.yml', 'utf8'));
const ci = workflow('ci');
type Step = { name?: string; uses?: string; run?: string; if?: string };

test('Windows preserves server and desktop diagnostics and offline TAP even on failure', () => {
  const steps = ci.jobs.windows.steps;
  const upload = steps.find((s: Step) => s.uses?.startsWith('actions/upload-artifact@'));
  assert.equal(upload?.if, 'failure()');
  assert.equal(upload.with.path, '${{ runner.temp }}/test-results/');
  const agents = steps.find((s: Step) => s.name?.startsWith('Offline agents'));
  assert.equal(agents.env.OPENTV_TEST_ARTIFACTS + '/', upload.with.path);
  for (const prefix of ['Desktop update', 'Desktop tool', 'Desktop startup', 'Server paths']) {
    const step = steps.find((s: Step) => s.name?.startsWith(prefix));
    assert.match(step.run, /test-results/);
    assert.match(step.run, /--test-reporter=tap|Tee-Object/);
  }
});

test('native LCOV covers server and desktop code without a threshold and release checks retain live suites', () => {
  const steps = ci.jobs.core.steps;
  const coverage = steps.find((s: Step) => s.run?.includes('--experimental-test-coverage'));
  assert.ok(coverage);
  for (const pattern of ['server/**/*.ts', 'desktop/src/**/*.ts', '--test-reporter=lcov']) {
    assert.ok(coverage.run.includes(pattern));
  }
  assert.doesNotMatch(coverage.run, /--test-coverage-(lines|functions|branches)/);
  assert.ok(steps.some((s: Step & { with?: { path?: string } }) =>
    s.uses?.startsWith('actions/upload-artifact@') && s.with?.path?.endsWith('coverage.info')));
  const verify = readFileSync('scripts/verify-all.ts', 'utf8');
  assert.match(verify, /'test:tools'/);
  assert.match(verify, /\['test'\].*live/);
  assert.doesNotMatch(readFileSync('docs/TEST_CASES.md', 'utf8'), /16\/16/);
});

test('required checks support merge groups without sharing a concurrency key', () => {
  assert.deepEqual(ci.on.merge_group.types, ['checks_requested']);
  assert.match(ci.concurrency.group, /github.run_id/);
  assert.match(ci.jobs.scope.steps.find((s: Step) => s.name === 'Detect changed scope').env.PUSH_BEFORE_SHA,
    /merge_group.base_sha/);
});

test('CI reports duration and retains browser and agent recovery history after failed suites', () => {
  const checks = ci.jobs.checks;
  const trend = checks.steps.find((s: Step) => s.run?.includes('actions/workflows/ci.yml/runs'));
  assert.equal(trend?.['continue-on-error'], true);
  assert.equal(checks.permissions.actions, 'read');
  for (const job of [ci.jobs.core, ci.jobs.browser, ci.jobs.windows, workflow('agent-models-test').jobs.test]) {
    const history = job.steps.find((s: Step) => s.uses === './.github/actions/offline-history');
    assert.match(history.if, /!cancelled/);
    assert.equal(history['continue-on-error'], true);
  }
  const action = parse(readFileSync('.github/actions/offline-history/action.yml', 'utf8'));
  const steps = action.runs.steps;
  assert.ok(steps.some((s: Step) => s.uses?.startsWith('actions/cache/restore@')));
  assert.ok(steps.some((s: Step) => s.uses?.startsWith('actions/cache/save@')));
  assert.ok(steps.some((s: Step) => s.uses?.startsWith('actions/upload-artifact@')));
});

test('history excludes stale samples and unexecuted files, deduplicates attempts and escapes filenames', async () => {
  const { rollup } = await import('../scripts/ci/offline-history.ts');
  const files = ['tests/a.test.ts', 'tests/<b>|.test.ts'];
  const current = { id: '3-1', time: Date.now(), durationMs: 4000, files, recovered: [files[1]], persistent: [files[0]] };
  const old = { ...current, id: '0-1', time: current.time - 15 * 86400000 };
  const failed = { ...current, id: '1-1', recovered: [], persistent: files };
  const shifted = { ...current, id: '2-1', files: [files[0]], recovered: [], persistent: [] };
  const { runs, summary } = rollup([old, failed, shifted, current], current);
  assert.deepEqual(runs, [failed, shifted, current]);
  assert.match(summary, /1\/2.*50\.0%/);
  assert.match(summary, /4\.0 s/);
  assert.doesNotMatch(summary, /<b>/);
});
