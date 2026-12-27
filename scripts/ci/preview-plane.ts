// Run from a trusted checkout. No Plane credentials are used by GitHub Actions.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';
import { api, evidence, github, repo, trusted } from '../../.github/scripts/desktop-preview.ts';

export function workItem(title: string, body: string | null) {
  const keys = new Set(`${title}\n${body ?? ''}`.match(/\bOPEND-[1-9]\d*\b/g));
  if (keys.size !== 1) throw new Error('Expected exactly one OPEND key in the PR title and body');
  return [...keys][0];
}

// The official installer writes @echo off followed by "<version dir>\plane.exe" %*.
// Keep JSON arguments out of cmd.exe, including its percent-variable expansion.
export function windowsPlaneExecutable(path = process.env.PATH ?? '') {
  for (const entry of path.split(';')) {
    const dir = entry.trim().replace(/^"(.*)"$/, '$1');
    if (!isAbsolute(dir)) continue;
    const executable = join(dir, 'plane.exe');
    if (existsSync(executable)) return executable;
    const wrapper = join(dir, 'plane.cmd');
    if (!existsSync(wrapper)) continue;
    const target = /^@echo off\r?\n"([^"\r\n]+[\\/]plane\.exe)" %\*\s*$/i.exec(readFileSync(wrapper, 'utf8'))?.[1];
    if (target && isAbsolute(target) && existsSync(target)) return target;
    throw new Error('Cannot resolve plane.exe from plane.cmd. Check your Plane CLI installation.');
  }
  throw new Error('Add plane.exe or the official plane.cmd to PATH.');
}

function plane(...args: string[]) {
  const executable = process.platform === 'win32' ? windowsPlaneExecutable() : 'plane';
  return JSON.parse(execFileSync(executable, ['api', ...args, '--json'], {
    encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'],
  }));
}

const link = (url: string, text: string) => `<a href="${url}">${text}</a>`;
const list = (response: any) => Array.isArray(response) ? response : response.results;

export function handoff(number: number, run: string, apply?: string, get = api, send = plane) {
  if (!Number.isSafeInteger(number) || number < 1 || !/^[1-9]\d*$/.test(run)) throw new Error('Expected --pr NUMBER --run ID');
  const pr = get(`pulls/${number}`);
  const sha = pr.head.sha;
  if (!trusted(pr, sha) || pr.draft) throw new Error('Expected an open same-repository PR ready for review');
  const key = workItem(pr.title, pr.body);
  if (apply !== undefined && key !== apply) throw new Error('Confirm the parsed work item with --apply OPEND-…');

  const path = `actions/runs/${run}`;
  const build = get(path);
  if (build.path !== '.github/workflows/pr-desktop-preview.yml' || build.conclusion !== 'success' ||
      !['workflow_run', 'issue_comment'].includes(build.event) || build.head_repository?.full_name !== repo) {
    throw new Error('Expected a successful desktop PR preview');
  }
  const packages = evidence(run, number, sha, get(`${path}/artifacts?per_page=100`).artifacts);
  const runs = get(`actions/workflows/ci.yml/runs?event=pull_request&head_sha=${sha}&per_page=100`);
  const latest = runs.workflow_runs.find((r: { pull_requests: { number: number }[] }) =>
    r.pull_requests.some(p => p.number === number));
  if (latest?.conclusion !== 'success' || latest.head_sha !== sha) throw new Error(`OpenTV CI must pass on ${sha}`);
  const jobs: { name: string; conclusion: string | null }[] = get(`actions/runs/${latest.id}/jobs`).jobs;
  const checks = ['OpenTV checks', 'Windows platform tests'].map(name => {
    const result = jobs.find(job => job.name === name)?.conclusion;
    const skipped = name === 'Windows platform tests' && result === 'skipped' &&
      jobs.some(job => job.name === 'Plan checks' && job.conclusion === 'success');
    if (!skipped && result !== 'success') throw new Error(`${name} must pass on ${sha}`);
    return link(`${github}/actions/runs/${latest.id}`, name + (skipped ? ' (skipped by scope)' : ' ✓'));
  });

  const marker = `Desktop preview #${number} / ${run} / ${build.run_attempt}`;
  const html = [
    `<p><strong>${marker}</strong></p>`,
    `<p>${link(`${github}/pull/${number}`, 'PR')} · ${link(`${github}/commit/${sha}`, sha)} · ${link(`${github}/${path}`, 'Build')}</p>`,
    `<p>${checks.join(' · ')}</p>`,
    ...packages.map(p => `<p>${link(p.url, p.platform + ' test')} · ${link(p.screenshots, 'UI screenshots')} · ZIP ${p.digest}</p>`),
    '<p>GitHub 登录后下载，有效期 7 天。打包 UI 冒烟通过（启动、新建、保存、重开、模拟生成、导出）。仍需真机验收。</p>',
  ].join('');
  if (apply === undefined) return { key, html };

  const states = list(send('state', 'list', '--project', 'OPEND', '--all'));
  const matches = states.filter((s: { name: string }) => ['待测试', 'Ready for QA'].includes(s.name));
  if (matches.length !== 1 || !matches[0].id) throw new Error('Cannot uniquely resolve Ready for QA');
  const item = send('work-item', 'get', key);
  const current = states.find((s: { id: string }) => s.id === item.state);
  if (!current || ['completed', 'cancelled'].includes(current.group)) throw new Error('Unknown or closed Plane state');
  const comments = list(send('comment', 'list', '--work-item', key, '--all'));
  const fresh = get(`pulls/${number}`);
  if (!trusted(fresh, sha) || fresh.draft || workItem(fresh.title, fresh.body) !== key) throw new Error('PR changed during handoff');
  if (!comments.some((c: { comment_html?: string | null }) =>
    typeof c.comment_html === 'string' && c.comment_html.includes(marker))) {
    send('comment', 'create', '--work-item', key, '--data', JSON.stringify({ comment_html: html }));
  }
  if (current.id !== matches[0].id) {
    send('work-item', 'update', key, '--data', JSON.stringify({ state: matches[0].id }));
  }
  return { key, html };
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { pr: { type: 'string' }, run: { type: 'string' }, apply: { type: 'string' } } });
  const { key, html } = handoff(Number(values.pr), values.run ?? '', values.apply);
  console.log(key, values.apply ? 'Ready for QA' : 'dry run', html);
}
