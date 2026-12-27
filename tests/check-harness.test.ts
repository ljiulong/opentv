import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { parse } from 'yaml';

const { jobs } = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
const steps = jobs.core.steps;
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';

function fixture(t: TestContext, defaultBranch = 'trunk') {
  const cwd = mkdtempSync(join(tmpdir(), 'harness test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q');
  const commit = (message = 'fixture') => git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    'commit', '-qm', message, '--allow-empty', '--no-gpg-sign');
  writeFileSync(join(cwd, 'oxlint-suppressions.json'), '{}');
  git('add', '.');
  commit();
  const parent = git('rev-parse', 'HEAD');
  git('update-ref', `refs/remotes/origin/${defaultBranch}`, parent);
  commit();
  copyFileSync('.github/scripts/check-harness.sh', join(cwd, 'check-harness.sh'));
  mkdirSync(join(cwd, 'node_modules/.bin'), { recursive: true });

  function run(command: string, ...args: string[]) {
    const result = spawnSync(bash, ['-eo', 'pipefail', '-c', `
      export RUNNER_TEMP=. GITHUB_STEP_SUMMARY=summary GITHUB_OUTPUT=output
      ${command}`, 'test', ...args], { cwd, encoding: 'utf8' });
    assert.ifError(result.error);
    return { status: result.status, log: result.stdout + result.stderr };
  }

  function verify(code: number, report: string, base = 'HEAD^1') {
    writeFileSync(join(cwd, 'node_modules/.bin/od-harness'), `#!/usr/bin/env bash
echo "$*" > invocation
echo '${report}'
exit ${code}
`, { mode: 0o755 });
    // Git Bash may resolve Windows timeout.exe, and macOS lacks GNU timeout.
    return run(`
      timeout() { shift 3; "$@"; }
      export DEFAULT_BRANCH="$2"
      source ./check-harness.sh "$1"
    `, base, defaultBranch);
  }

  const read = (file: string) => readFileSync(join(cwd, file), 'utf8').trim();
  function plan(event: string, before = '', branch = defaultBranch, queueRun = '') {
    const scope = jobs.scope.steps.find((s: { id?: string }) => s.id === 'scope');
    writeFileSync(join(cwd, 'output'), '');
    const result = run('EVENT_NAME="$1" PUSH_BEFORE_SHA="$2" DEFAULT_BRANCH="$3" QUEUE_RUN="$4"\n' + scope.run,
      event, before, branch, queueRun);
    assert.equal(result.status, 0, result.log);
    const outputs = Object.fromEntries(read('output').split(/\r?\n/).map(line => line.split('=')));
    return { outputs, log: result.log };
  }
  return { git, parent, commit, run, verify, read, plan };
}

const pass = '{"exitCode":0,"ok":true,"diagnostics":[]}';

test('PR verifies against the checked-out merge parent', t => {
  const { verify, read } = fixture(t);
  const result = verify(0, pass);
  assert.equal(result.status, 0, result.log);
  assert.equal(read('invocation'), 'verify --base HEAD^1 --format json');
});

test('structured findings fail with exit 1 and a diagnostic summary', t => {
  const { verify, read } = fixture(t);
  const result = verify(1, JSON.stringify({
    exitCode: 1, ok: false, diagnostics: [{ kind: 'lint', severity: 'error', file: 'broken.ts', line: 1 }],
  }));
  assert.equal(result.status, 1, result.log);
  assert.match(result.log, /::error::Harness found violations/);
  assert.match(read('summary'), /broken\.ts/);
});

test('notices alone pass, while suppression growth blocks like other findings', t => {
  const { verify, read } = fixture(t);
  const notice = { kind: 'lint', severity: 'notice' };
  const clean = verify(0, JSON.stringify({ exitCode: 0, ok: true, diagnostics: [notice] }));
  assert.equal(clean.status, 0, clean.log);
  const growth = verify(1, JSON.stringify({
    exitCode: 1, ok: false, diagnostics: [notice, { kind: 'suppression-growth', file: 'new.ts', line: 1 }],
  }));
  assert.equal(growth.status, 1, growth.log);
  assert.match(read('summary'), /1 diagnostics[\s\S]*suppression-growth/);
});

test('no usable base fails unverified even if the tool would pass an empty diff', t => {
  const { git, verify } = fixture(t);
  git('update-ref', 'refs/remotes/origin/trunk', 'HEAD');
  for (const base of ['', 'missing-survey-ref']) {
    const result = verify(0, pass, base);
    assert.equal(result.status, 2, result.log);
    assert.match(result.log, /::error::.*unverified.*base/i);
  }
});

test('dependency installation failure fails the required harness step', t => {
  const { run } = fixture(t);
  const step = steps.find((s: { name?: string }) => s.name === 'Harness unavailable');
  assert.match(step.if, /!cancelled\(\).*run_harness == 'true'.*install.outcome != 'success'/);
  const result = run(step.run);
  assert.equal(result.status, 2, result.log);
  assert.match(result.log, /::error::.*installation failed/i);
});

for (const [reason, code, report] of [
  ['tool exit 2', 2, ''],
  ['tool exit 2 despite a clean report', 2, pass],
  ['launch error', 127, ''],
  ['timeout', 124, ''],
  ['conflicting reports', 0, '{}\n' + pass],
  ['incomplete success', 0, '{}'],
  ['missing diagnostics', 0, '{"exitCode":0,"ok":true}'],
  ['clean with a finding', 0, '{"exitCode":0,"ok":true,"diagnostics":[{"kind":"lint"}]}'],
  ['findings with a clean report', 1, pass],
  ['only notices on failure', 1, '{"exitCode":1,"ok":false,"diagnostics":[{"kind":"lint","severity":"notice"}]}'],
  ['unstructured failure', 1, ''],
] as const) {
  test(`${reason} fails unverified without blaming code`, t => {
    const result = fixture(t).verify(code, report);
    assert.equal(result.status, 2, result.log);
    assert.match(result.log, /::error::.*unverified/i);
    assert.doesNotMatch(result.log, /found violations/);
  });
}

test('push scope enables harness and passes the previous tip', t => {
  const { plan, parent, commit } = fixture(t);
  commit();
  const { outputs } = plan('push', parent);
  assert.equal(outputs.run_harness, 'true');
  assert.equal(outputs.base_ref, parent);
  const check = steps.find((s: { name?: string }) => s.name === 'Check harness on changed files');
  assert.match(check.env.BASE, /'pull_request' && 'HEAD\^1' \|\| github.event.before/);
  assert.match(check.env.DEFAULT_BRANCH, /github.event.repository.default_branch/);
});

test('main reuses a green queue run for everything but the gates and the harness', t => {
  const { git, plan, parent, commit } = fixture(t);
  git('mv', 'oxlint-suppressions.json', 'package.json');
  commit();
  const full = plan('push', parent).outputs;
  for (const gate of ['core', 'browser', 'desktop', 'product', 'templates', 'agents']) assert.equal(full[`run_${gate}`], 'true', gate);
  const reused = plan('push', parent, 'trunk', '123').outputs;
  assert.equal(reused.base_ref, parent);
  for (const [name, value] of Object.entries(reused)) {
    if (name.startsWith('run_')) assert.equal(value, String(name === 'run_harness'), name);
  }
  // A failed lookup must leave the run empty, not fail the plan.
  const queue = jobs.scope.steps.find((s: { id?: string }) => s.id === 'queue');
  assert.equal(queue.if, "github.event_name == 'push'");
  assert.match(queue.run, /event=merge_group&head_sha=\$GITHUB_SHA/);
  assert.match(queue.run, /\|\| run=""/);
});

test('Windows and lockfile scopes skip only unrelated changes and run after a diff error', t => {
  const { git, commit, run, read } = fixture(t);
  const review = parse(readFileSync('.github/workflows/dependency-review.yml', 'utf8')).jobs.review;
  const step = (job: { steps: { id?: string; run: string }[] }, id: string) => job.steps.find(s => s.id === id)!.run;
  const scopes = (event = 'pull_request', queueRun = '') => {
    writeFileSync(join(git('rev-parse', '--show-toplevel'), 'output'), '');
    for (const script of [step(jobs.scope, 'windows'), step(review, 'inputs')]) {
      const result = run(`GITHUB_EVENT_NAME="$1" QUEUE_RUN="$2"\n${script}`, event, queueRun);
      assert.equal(result.status, 0, result.log);
    }
    return read('output').split(/\r?\n/);
  };
  const change = (file: string) => {
    const root = git('rev-parse', '--show-toplevel');
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), file);
    git('add', file);
    commit();
  };
  change('web/src/pages/Home.tsx');
  assert.deepEqual(scopes(), ['run_windows=false', 'audit=false']);
  for (const event of ['merge_group', 'push']) assert.deepEqual(scopes(event), ['run_windows=true', 'audit=false'], event);
  for (const [file, windows, audit] of [
    ['server/index.ts', true, false], ['web/src/components/agent/Panel.tsx', true, false], ['desktop/README.md', false, false],
    ['.github/workflows/ci.yml', true, false], ['integrations/dsh/package-lock.json', true, true],
    ['packages/opentv/.npmrc', true, true], ['npm-shrinkwrap.json', false, true], ['scripts/ci/verify-lockfile-signatures.ts', false, true],
  ] as const) {
    change(file);
    assert.deepEqual(scopes(), [`run_windows=${windows}`, `audit=${audit}`], file);
  }
  assert.deepEqual(scopes('push', '123')[0], 'run_windows=false');
  git('checkout', '-q', '--orphan', 'orphan');
  commit('root');
  assert.deepEqual(scopes(), ['run_windows=true', 'audit=true']);
});

test('a failed plan still starts the required Windows job and the lockfile audit', () => {
  assert.match(jobs.windows.if, /!cancelled\(\).*run_windows != 'false'/s);
  assert.equal(jobs.windows.name, 'Windows platform tests');
  const { audit } = parse(readFileSync('.github/workflows/dependency-review.yml', 'utf8')).jobs;
  assert.match(audit.if, /!cancelled\(\).*outputs.audit != 'false'/s);
});

for (const [event, before] of [['workflow_dispatch', ''], ['push', '0'.repeat(40)]]) {
  test(`${event} without a previous tip verifies the full parent SHA on main`, t => {
    const { git, plan, parent, verify, read } = fixture(t, 'main');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const { outputs } = plan(event, before);
    assert.match(outputs.base_ref, /^[0-9a-f]{40}$/);
    assert.equal(outputs.base_ref, parent);
    assert.deepEqual(outputs, plan('push', parent).outputs);
    const result = verify(0, pass, outputs.base_ref);
    assert.equal(result.status, 0, result.log);
    assert.equal(read('invocation'), `verify --base ${parent} --format json`);
  });
}

test('dispatch covers every topic commit back to the fork point', t => {
  const { git, commit, plan, parent } = fixture(t);
  git('update-ref', 'refs/remotes/origin/trunk', 'HEAD');
  git('checkout', '-qb', 'topic', parent);
  git('mv', 'oxlint-suppressions.json', 'package.json');
  commit();
  commit();
  assert.notEqual(git('rev-parse', 'HEAD^1'), parent);
  const { outputs } = plan('workflow_dispatch');
  assert.equal(outputs.base_ref, parent);
  assert.equal(outputs.run_desktop, 'true');
});

test('an empty default branch name falls back to main', t => {
  const { git, plan, parent } = fixture(t, 'main');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  assert.equal(plan('workflow_dispatch', '', '').outputs.base_ref, parent);
});

for (const reason of ['unavailable push tip', 'missing default ref', 'root commit', 'orphan branch']) {
  test(`${reason} keeps checks scheduled and fails the harness as unverified`, t => {
    const { git, commit, plan, parent, verify } = fixture(t, 'main');
    if (reason === 'missing default ref') git('update-ref', '-d', 'refs/remotes/origin/main');
    if (reason === 'root commit') git('checkout', '-q', '--detach', parent);
    if (reason === 'orphan branch') {
      git('checkout', '-q', '--orphan', 'orphan');
      commit('unrelated root');
      commit();
    }
    const before = reason === 'unavailable push tip' ? '1'.repeat(40) : '';
    const { outputs, log } = plan(before ? 'push' : 'workflow_dispatch', before);
    assert.match(log, /No usable diff\. Running all checks\./);
    for (const gate of ['core', 'browser', 'heavy_3d', 'desktop', 'product', 'ui_lint', 'templates', 'harness']) {
      assert.equal(outputs[`run_${gate}`], 'true', gate);
    }
    assert.equal(outputs.base_ref, before);
    const result = verify(0, pass, outputs.base_ref);
    assert.equal(result.status, 2, result.log);
    assert.match(result.log, /Harness unverified\. No usable comparison base/);
  });
}

test('storage uses the planned base and harness rejects the all-zero push tip', () => {
  const storage = steps.find((s: { id?: string }) => s.id === 'storage');
  assert.equal(storage.env.BASE_SHA, '${{ needs.scope.outputs.base_ref }}');
  const check = steps.find((s: { name?: string }) => s.name === 'Check harness on changed files');
  assert.match(check.env.BASE, /github\.event\.before != '0{40}' && github\.event\.before \|\| needs\.scope\.outputs\.base_ref/);
});

test('first pushes and dispatches compare with the default branch fork point', t => {
  const { parent, verify, read } = fixture(t);
  for (const base of ['0'.repeat(40), '']) {
    const result = verify(0, pass, base);
    assert.equal(result.status, 0, result.log);
    assert.equal(read('invocation'), `verify --base ${parent} --format json`);
  }
});
