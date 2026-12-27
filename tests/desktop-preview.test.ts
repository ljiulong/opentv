import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as planeCli from '../scripts/ci/preview-plane.ts';
import { test } from 'node:test';
import { parse } from 'yaml';
import { BRAND } from '../shared/brand.ts';
import { comment, evidence, plan, repo } from '../.github/scripts/desktop-preview.ts';
import { handoff, workItem } from '../scripts/ci/preview-plane.ts';

const sha = 'a'.repeat(40);
const original = 'org/original';
const pr = {
  labels: [{ name: 'preview:mac' }], number: 32, user: { login: 'author' }, state: 'open', updated_at: '2026-04-01T00:00:00Z', title: 'OPEND-45', body: null,
  base: { ref: 'main', repo: { id: Number(BRAND.repositoryId) } }, head: { repo: { full_name: original }, ref: 'feature/preview', sha },
};
// The CLI and comment handler use the module's resolved repository. plan() has its own fixture environment.
const cliPr = { ...pr, head: { ...pr.head, repo: { full_name: repo } } };
const env = {
  GITHUB_REPOSITORY: original, GITHUB_REPOSITORY_ID: BRAND.repositoryId, GITHUB_EVENT_NAME: 'issue_comment',
  GITHUB_ACTOR: 'developer', GITHUB_TRIGGERING_ACTOR: 'developer',
};
const request = {
  issue: { number: 32, pull_request: {} },
  comment: { body: '/pack win test', created_at: pr.updated_at, user: { login: 'developer' } },
};
const signal = {
  event: 'pull_request', conclusion: 'success', path: '.github/workflows/desktop-preview-label.yml',
  head_repository: { full_name: original }, head_sha: sha, head_branch: pr.head.ref,
  display_title: 'preview:mac #32', actor: { login: 'developer' }, triggering_actor: { login: 'developer' },
};
const label = { workflow_run: signal };
const target = { ...env, GITHUB_EVENT_NAME: 'workflow_run' };
const approval = { user: { login: 'maintainer', type: 'User' }, state: 'APPROVED', commit_id: sha };
function grant(path: string) {
  if (path === 'pulls/32') return pr;
  if (path.includes('/reviews?')) return [[approval]];
  if (path.includes('/maintainer/')) return { permission: 'write', role_name: 'maintain' };
  return { permission: 'write' };
}
const digest = 'sha256:' + 'c'.repeat(64);
const artifacts = [
  { id: 10, name: `test-pr-32-${sha}-desktop-windows-2025-x64`, digest, expired: false },
  { id: 11, name: 'ui-smoke-screenshots-stage-Windows-x64', digest, expired: false },
];

test('the original, renamed and fork repositories in plan fixtures are distinct', () => {
  assert.equal(new Set([env.GITHUB_REPOSITORY, 'nexu-io/renamed', 'fork/repo']).size, 3);
});

test('label and command select only the requested test platforms at an immutable head', () => {
  assert.deepEqual(plan(request, env, grant), { id: 'pr-32', sha, platforms: ['windows'] });
  assert.deepEqual(plan(label, target, grant)?.platforms, ['mac-arm64']);
  assert.equal(plan(label, target, () => ({ ...pr, head: { ...pr.head, sha: 'b'.repeat(40) } })), undefined);
  assert.deepEqual(plan({ ...request, comment: { ...request.comment, body: '/pack all' } }, env, grant)?.platforms,
    ['mac-arm64', 'windows']);
  for (const body of ['/pack win prod', '/pack mac\nextra', '/pack windows', '/pack win; echo bad']) {
    assert.equal(plan({ ...request, comment: { ...request.comment, body } }, env, grant), undefined);
  }
});

test('label relay requires the expected successful same-repository run, current head, live label and write actors', () => {
  for (const overrides of [
    { event: 'push' }, { conclusion: 'failure' }, { path: '.github/workflows/ci.yml' },
    { display_title: 'preview:mac #32 extra' }, { head_repository: { full_name: 'fork/repo' } },
    { head_branch: 'other' }, { head_sha: 'f'.repeat(40) }, { display_title: 'preview:win #32' },
    { actor: { login: 'reader' } }, { triggering_actor: { login: 'reader' } },
  ]) {
    assert.equal(plan({ workflow_run: { ...signal, ...overrides } }, target,
      path => path.includes('/reader/') ? { permission: 'read' } : grant(path)), undefined);
  }
  assert.equal(plan(label, target, path => path === 'pulls/32' ? { ...pr, labels: [] } : grant(path)), undefined);
  assert.equal(plan(label, target, path => path === 'pulls/32' ? { ...pr, head: { ...pr.head, repo: null } } : grant(path)), undefined);
});

test('preview requires the canonical repository ID and follows a rename for PR and run heads', () => {
  for (const GITHUB_REPOSITORY_ID of [undefined, '123']) {
    assert.equal(plan(request, { ...env, GITHUB_REPOSITORY_ID }, () => assert.fail('unexpected API call')), undefined);
    const output = execFileSync(process.execPath, ['.github/scripts/desktop-preview.ts', 'comment'], {
      encoding: 'utf8', env: { GITHUB_REPOSITORY: original, GITHUB_REPOSITORY_ID },
    });
    assert.match(output, /Skipping preview: Unexpected repository ID/);
  }
  const renamed = { full_name: 'nexu-io/renamed' };
  const lookup = (path: string) => path === 'pulls/32' ? { ...pr, head: { ...pr.head, repo: renamed } } : grant(path);
  assert.equal(plan(request, { ...env, GITHUB_REPOSITORY: renamed.full_name }, lookup)?.sha, sha);
  const run = { workflow_run: { ...signal, head_repository: renamed } };
  assert.equal(plan(run, { ...target, GITHUB_REPOSITORY: renamed.full_name }, lookup)?.sha, sha);
  assert.equal(plan(label, { ...target, GITHUB_REPOSITORY: renamed.full_name }, lookup), undefined);
});

test('preview rejects dot segments when resolving the repository', () => {
  for (const GITHUB_REPOSITORY of ['./repo', '../repo', 'org/.', 'org/..']) {
    const lookup = (path: string) => path === 'pulls/32'
      ? { ...pr, head: { ...pr.head, repo: { full_name: BRAND.repositorySlug } } } : grant(path);
    assert.equal(plan(request, { ...env, GITHUB_REPOSITORY }, lookup)?.sha, sha);
  }
});

test('reject forks, stale approvals, issue comments outside PRs and unauthorized actors including reruns', () => {
  for (const headRepo of [null, { full_name: 'fork/repo' }]) {
    assert.equal(plan(request, env, () => ({ ...pr, head: { ...pr.head, repo: headRepo } })), undefined);
  }
  assert.equal(plan(request, env, path => path === 'pulls/32'
    ? { ...pr, updated_at: '2026-04-02T00:00:00Z' } : { permission: 'write', workflow_runs: [] }), undefined);
  assert.equal(plan({ ...request, issue: { number: 32 } }, env, grant), undefined);
  assert.equal(plan(request, { ...env, GITHUB_REPOSITORY: 'fork/repo' }, grant), undefined);
  assert.equal(plan(request, env, path => path === 'pulls/32' ? pr : { permission: 'triage' }), undefined);
  assert.equal(plan(request, { ...env, GITHUB_TRIGGERING_ACTOR: 'guest' }, path =>
    path.includes('/guest/') ? { permission: 'read' } : grant(path)), undefined);
});

test('preview workflow isolates signing, comment permissions and optional test-channel writes', () => {
  const workflow = (name: string) => parse(readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), 'utf8'));
  const { jobs, on } = workflow('pr-desktop-preview');
  const candidate = workflow('desktop-candidate');
  assert.equal(on.schedule.length, 1);
  assert.equal(on.pull_request_target, undefined);
  const relay = workflow('desktop-preview-label');
  assert.deepEqual(relay.on.pull_request.types, ['labeled']);
  assert.deepEqual(relay.permissions, {});
  assert.deepEqual(on.workflow_run.workflows, [relay.name]);
  assert.deepEqual(on.workflow_run.types, ['completed']);
  assert.equal(jobs.contract.uses, jobs.build.uses);
  assert.equal(jobs.contract.with.validate_only, true);
  assert.equal(jobs.contract.secrets, undefined);
  assert.match(candidate.jobs.package.if, /!inputs.validate_only/);
  assert.deepEqual(plan({}, { ...env, GITHUB_EVENT_NAME: 'schedule', GITHUB_REF: 'refs/heads/main', GITHUB_SHA: sha }),
    { id: 'nightly', sha, platforms: ['mac-arm64', 'windows'] });
  assert.equal(jobs.build.uses, './.github/workflows/desktop-candidate.yml');
  assert.equal(jobs.build.with.preview_sha, '${{ needs.request.outputs.sha }}');
  assert.deepEqual(candidate.jobs.package.permissions, { contents: 'read' });
  assert.deepEqual(candidate.jobs.validate.permissions, { contents: 'read', actions: 'read' });
  assert.equal(candidate.on.workflow_call.inputs.profile.default, 'test');
  assert.equal(candidate.on.workflow_call.inputs.api_env.default, 'test');
  assert.equal(candidate.on.workflow_call.inputs.mac_arm64_runner.default, 'macos-15');
  assert.deepEqual(Object.keys(jobs.build.secrets).sort(), [
    'APPLE_SIGNING_CERTIFICATE_BASE64', 'APPLE_SIGNING_CERTIFICATE_PASSWORD', 'APPLE_TEAM_ID',
    'CLOUDFLARE_R2_CI_CACHE_PUBLIC_ORIGIN', 'OPENTV_TEST_ENDPOINTS',
  ]);
  assert.match(jobs.build.secrets.APPLE_TEAM_ID, /matrix.platform == 'mac-arm64'/);
  assert.equal(jobs.build.secrets.OPENTV_TEST_ENDPOINTS, '${{ secrets.OPENTV_TEST_ENDPOINTS }}');
  assert.match(jobs.build.secrets.APPLE_SIGNING_CERTIFICATE_BASE64, /matrix.platform == 'mac-arm64'/);
  for (const job of [jobs.request, jobs.comment]) {
    assert.deepEqual(job.steps[0].with['sparse-checkout'].trim().split('\n'), ['.github/scripts', 'shared']);
    assert.equal(job.steps.at(-1).env.GITHUB_REPOSITORY_ID, '${{ github.repository_id }}');
  }
  assert.equal(jobs.request.outputs.artifact_prefix, '${{ steps.plan.outputs.artifact_prefix }}');
  assert.equal(jobs.nightly.steps.at(-1).env.ARTIFACT_PREFIX, '${{ needs.request.outputs.artifact_prefix }}');
  assert.equal(jobs.comment.permissions['pull-requests'], 'write');
  assert.equal(jobs.request.permissions['pull-requests'], 'read');
  assert.equal(jobs.request.permissions.actions, 'read');
  assert.ok(jobs.nightly.steps.at(-1).run.includes('${ORIGIN%/}/$key'));
  assert.match(jobs.nightly.if, /event_name == 'schedule'.*refs\/heads\/main.*DESKTOP_NIGHTLY_R2/);
  assert.match(jobs.nightly.steps.at(-1).run, /opentv\/desktop\/test\/nightly\//);
  assert.doesNotMatch(jobs.nightly.steps.at(-1).run, /latest|stable/);
});

test('nightly CLI includes the public artifact prefix without changing the plan contract', t => {
  const dir = mkdtempSync(join(tmpdir(), 'opentv-nightly-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, 'output');
  const event = join(dir, 'event.json');
  writeFileSync(event, '{}');
  execFileSync(process.execPath, ['.github/scripts/desktop-preview.ts', 'plan'], {
    env: {
      ...env, GITHUB_EVENT_NAME: 'schedule', GITHUB_REF: 'refs/heads/main', GITHUB_SHA: sha,
      GITHUB_OUTPUT: output, GITHUB_EVENT_PATH: event,
    },
  });
  assert.equal(readFileSync(output, 'utf8'),
    `id=nightly\nsha=${sha}\nplatforms=["mac-arm64","windows"]\nartifact_prefix=${BRAND.artifactPrefix}\n`);
});

test('PR comment uses GitHub artifact digests and only updates the bot’s platform comment', () => {
  const actions: string[][] = [];
  const api = (path: string, ...args: string[]) => {
    if (path === 'pulls/32') return cliPr;
    if (path.startsWith('actions/')) return { artifacts };
    if (path.startsWith('contents/')) return { content: Buffer.from('{"version":"1.2.3"}').toString('base64') };
    if (path.includes('?per_page')) return [[{ id: 7, user: { login: 'user' }, body: '<!-- desktop-preview:windows -->' },
      { id: 8, user: { login: 'github-actions[bot]' }, body: '<!-- desktop-preview:windows -->' }]];
    actions.push([path, ...args]);
  };
  comment(32, sha, '99', ['windows'], api);
  assert.equal(actions.length, 1);
  assert.equal(actions[0][0], 'issues/comments/8');
  for (const value of [sha, 'v1.2.3', 'artifacts/10', 'artifacts/11', digest, 'SmartScreen']) {
    assert.ok(actions[0].at(-1)?.includes(value));
  }
  comment(32, 'b'.repeat(40), '99', ['windows'], api);
  assert.equal(actions.length, 1);
  assert.throws(() => evidence('99', 32, sha, artifacts.slice(0, 1)), /Missing/);
  assert.throws(() => evidence('99', 32, sha, artifacts.map(a => ({ ...a, expired: true }))), /expired/);
  assert.throws(() => evidence('99', 33, sha, artifacts), /No preview/);
});

function github(path: string) {
  if (path === 'pulls/32') return cliPr;
  if (path === 'actions/runs/99') return {
    event: 'issue_comment', head_repository: { full_name: repo }, run_attempt: 1,
    path: '.github/workflows/pr-desktop-preview.yml', conclusion: 'success',
  };
  if (path.includes('artifacts')) return { artifacts };
  if (path.includes('workflows/')) return { workflow_runs: [
    { id: 88, head_sha: sha, pull_requests: [{ number: 32 }], conclusion: 'success' },
  ] };
  return { jobs: ['OpenTV checks', 'Windows platform tests'].map(name => ({ name, conclusion: 'success' })) };
}

test('Plane rejects foreign or missing base repository IDs before reading evidence or contacting Plane', () => {
  for (const baseRepo of [{ id: 123 }, null, undefined]) {
    const get = (path: string) => {
      assert.equal(path, 'pulls/32');
      return { ...cliPr, base: { ...cliPr.base, repo: baseRepo } };
    };
    for (const apply of [undefined, 'OPEND-45']) {
      assert.throws(() => handoff(32, '99', apply, get, () => assert.fail('unexpected Plane call')), /same-repository/);
    }
  }
});

test('Plane rechecks the repository ID before writing even if the PR head is unchanged', () => {
  let reads = 0;
  const get = (path: string) => path === 'pulls/32' && ++reads === 2
    ? { ...cliPr, base: { ...cliPr.base, repo: { id: 123 } } } : github(path);
  const send = (...args: string[]) => {
    if (args[0] === 'state') return [{ name: '开发中', id: 'dev' }, { name: '待测试', id: 'qa' }];
    if (args[1] === 'get') return { state: 'dev' };
    if (args[1] === 'list') return [];
    assert.fail('unexpected Plane write');
  };
  assert.throws(() => handoff(32, '99', 'OPEND-45', get, send), /PR changed/);
});

test('Plane handoff requires a unique key, current artifacts and both actual checks', () => {
  assert.equal(workItem('Fix', 'Plane: OPEND-23'), 'OPEND-23');
  assert.throws(() => workItem('OPEND-12', 'OPEND-23'));
  assert.throws(() => workItem('Fix', null));
  const noPlane = () => assert.fail('no Plane access');
  assert.match(handoff(32, '99', undefined, github, noPlane).html, /UI screenshots/);
  const withEvent = (event: string) => (path: string) =>
    path === 'actions/runs/99' ? { ...github(path), event } : github(path);
  assert.match(handoff(32, '99', undefined, withEvent('workflow_run'), noPlane).html, /UI screenshots/);
  assert.throws(() => handoff(32, '99', undefined, withEvent('pull_request'), noPlane), /successful desktop PR preview/);
  assert.throws(() => handoff(32, '99', 'OPEND-46', github, noPlane), /Confirm/);
  assert.throws(() => handoff(32, '99', 'OPEND-45', path =>
    path.includes('jobs') ? { jobs: [{ name: 'OpenTV checks', conclusion: 'success' }] } : github(path), noPlane), /Windows/);
  assert.throws(() => handoff(32, '99', 'OPEND-45', path =>
    path.includes('artifacts') ? { artifacts: [] } : github(path), noPlane), /No preview/);
});

test('Plane transitions only after evidence is written, including partial retry', () => {
  const writes: string[] = [];
  const comments: { comment_html?: string | null }[] = [{ comment_html: null }, {}];
  const plane = (...args: string[]) => {
    if (args[0] === 'state') return [{ name: '开发中', id: 'dev' }, { name: '待测试', id: 'qa' }];
    if (args[1] === 'get') return { state: 'dev' };
    if (args[1] === 'list') return comments;
    writes.push(args[1]);
    if (args[1] === 'create') comments.push(JSON.parse(args.at(-1)!));
    else assert.deepEqual(JSON.parse(args.at(-1)!), { state: 'qa' });
  };
  handoff(32, '99', 'OPEND-45', github, plane);
  assert.deepEqual(writes, ['create', 'update']);
  handoff(32, '99', 'OPEND-45', github, plane);
  assert.deepEqual(writes, ['create', 'update', 'update']);
  assert.throws(() => handoff(32, '99', 'OPEND-45', github, (...args) => {
    if (args[1] === 'list' && args[0] === 'comment') return [];
    if (args[1] === 'create') throw new Error('failed comment');
    return plane(...args);
  }), /failed comment/);
  assert.equal(writes.length, 3);
});

test('a later comment does not invalidate a request for the same PR head', t => {
  const log = t.mock.method(console, 'log', () => {});
  const updated = { ...pr, updated_at: '2026-04-02T00:00:00Z' };
  const run = { created_at: '2026-03-31T23:59:00Z', head_sha: sha, pull_requests: [{ number: 32 }] };
  const lookup = (runs: typeof run[]) => (path: string) => {
    if (path === 'pulls/32') return updated;
    if (path.startsWith('actions/')) {
      assert.match(path, /branch=feature%2Fpreview/);
      return { workflow_runs: runs };
    }
    return grant(path);
  };
  assert.equal(plan(request, env, lookup([run]))?.sha, sha);
  const pinned = (ref: string) => ({ ...request, comment: { ...request.comment, body: '/pack mac ' + ref } });
  assert.equal(plan(pinned('AAAAAAA'), env, lookup([]))?.sha, sha);
  for (const ref of ['aaaaaa', 'b'.repeat(40), 'a'.repeat(41)]) {
    assert.equal(plan(pinned(ref), env, lookup([run])), undefined);
  }
  for (const newer of [{ ...run, created_at: updated.updated_at }, { ...run, head_sha: 'b'.repeat(40) }]) {
    assert.equal(plan(request, env, lookup([newer, run])), undefined);
  }
  assert.equal(plan(request, env, lookup([{ ...run, pull_requests: [{ number: 14 }] }])), undefined);
  assert.equal(log.mock.calls.length, 6);
  for (const call of log.mock.calls) assert.match(call.arguments[0], /^Skipping preview: /);
});

test('permission 404 skips with a safe diagnostic, other API errors still fail', t => {
  const log = t.mock.method(console, 'log', () => {});
  const lookup = (status: number) => (path: string) => {
    if (path === 'pulls/32') return pr;
    throw Object.assign(new Error('unexpected response'), { stderr: 'private details (HTTP ' + status + ')' });
  };
  assert.equal(plan(request, env, lookup(404)), undefined);
  assert.match(log.mock.calls[0].arguments[0], /permission/i);
  assert.doesNotMatch(log.mock.calls[0].arguments[0], /private/);
  assert.throws(() => plan(request, env, lookup(500)), /unexpected/);
});

test('only a successful Windows scope check justifies a skipped job in the evidence', () => {
  const lookup = (scope: string, windows = 'skipped', core = 'success') => (path: string) =>
    path.includes('/jobs') ? { jobs: [
      { name: 'OpenTV checks', conclusion: core },
      { name: 'Plan checks', conclusion: scope },
      { name: 'Windows platform tests', conclusion: windows },
    ] } : github(path);
  const { html } = handoff(32, '99', undefined, lookup('success'));
  assert.match(html, /Windows platform tests \(skipped by scope\)/);
  assert.doesNotMatch(html, /Windows platform tests ✓/);
  for (const status of ['skipped', 'failure', 'cancelled']) {
    assert.throws(() => handoff(32, '99', undefined, lookup(status)), /Windows/);
  }
  assert.throws(() => handoff(32, '99', undefined, lookup('success', 'failure')), /Windows/);
  assert.throws(() => handoff(32, '99', undefined, lookup('success', 'skipped', 'skipped')), /OpenTV/);
});

test('resolve the official Windows Plane shim and pass JSON to the native executable intact', t => {
  const dir = mkdtempSync(join(tmpdir(), 'plane test '));
  // Windows can briefly retain the executable image after the child exits.
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const bin = join(dir, 'plane.exe');
  const shimDir = mkdtempSync(join(dir, 'bin'));
  const shim = join(shimDir, 'plane.cmd');
  if (process.platform === 'win32') copyFileSync(process.execPath, bin);
  else symlinkSync(process.execPath, bin);
  writeFileSync(shim, '@echo off\r\n"' + bin + '" %*\r\n');
  assert.equal(planeCli.windowsPlaneExecutable(dir), bin);
  const executable = planeCli.windowsPlaneExecutable('"' + shimDir + '"');
  assert.equal(executable, bin);
  const payload = JSON.stringify({ comment_html: '<a href="https://example.invalid/">QA & %PATH%</a>' });
  assert.equal(execFileSync(executable, ['-p', 'process.argv[1]', payload], { encoding: 'utf8' }).trim(), payload);
  writeFileSync(shim, '@echo off\r\n"' + bin + '" %* & echo unexpected\r\n');
  assert.throws(() => planeCli.windowsPlaneExecutable(shimDir), /plane.exe/);
});

test('Mac signing requires independent, current maintainer approval for the exact head', () => {
  const lookup = (reviews: typeof approval[]) => (path: string) =>
    path.includes('/reviews?') ? [reviews] : grant(path);
  const all = { ...request, comment: { ...request.comment, body: '/pack all' } };
  assert.equal(plan(request, env, lookup([]))?.sha, sha);
  for (const reviews of [
    [], [{ ...approval, commit_id: 'b'.repeat(40) }],
    [{ ...approval, user: { ...pr.user, type: 'User' } }],
    [{ ...approval, user: { login: 'developer', type: 'User' } }],
    [{ ...approval, user: { login: 'maintainer', type: 'Bot' } }],
    [approval, { ...approval, state: 'CHANGES_REQUESTED' }],
    [{ ...approval, state: 'DISMISSED' }],
  ]) {
    assert.equal(plan(label, target, lookup(reviews)), undefined);
    assert.equal(plan(all, env, lookup(reviews)), undefined);
  }
  assert.equal(plan(all, env, lookup([approval, { ...approval, state: 'COMMENTED' }]))?.sha, sha);
  assert.equal(plan(label, target, path => path.includes('/maintainer/') ? { permission: 'admin' } : grant(path))?.sha, sha);
});

test('Plane can hand off unexpired pre-migration previews for the exact PR and SHA', () => {
  const legacy = { ...artifacts[0], id: 12, name: `test-pr-32-${sha}-OpenDesign-TV-windows-2025-x64` };
  const files = [legacy, artifacts[1]];
  const get = (path: string) => path.includes('artifacts') ? { artifacts: files } : github(path);
  assert.match(handoff(32, '99', undefined, get).html, /artifacts\/12/);
  assert.throws(() => evidence('99', 33, sha, files), /No preview/);
  assert.throws(() => evidence('99', 32, 'b'.repeat(40), files), /No preview/);
  for (const change of [{ expired: true }, { digest: 'invalid' }]) {
    assert.throws(() => evidence('99', 32, sha, [{ ...legacy, ...change }, artifacts[1]]), /Missing or expired/);
  }
  assert.throws(() => evidence('99', 32, sha, [legacy]), /Missing or expired/);
  assert.match(evidence('99', 32, sha, [legacy, ...artifacts])[0].url, /artifacts\/10$/);
});
