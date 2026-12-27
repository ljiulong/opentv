import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { parse } from 'yaml';
import { SkillStore } from '../server/skills/store.ts';
import { hostedApiPrefix } from '../shared/api-prefix.ts';
import { createServer } from './fixtures/server.ts';

const draft = {
  id: 'my-shot-list',
  title: 'Shot list',
  description: 'Directing: keep the camera "low" #1',
  instructions: 'Read opentv_get_canvas before planning.\n\n- Give each shot a duration.\n- Preserve continuity.',
};
const input = { draft, category: 'film-directing' };

async function fixture(t: TestContext, hosted = false) {
  const root = await mkdtemp(join(tmpdir(), 'studio-skill-'));
  const options = {
    homeDir: join(root, 'studio'),
    sourceMode: 'repository' as const,
    env: { HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: join(root, '.claude') },
  };
  const server = await createServer({
    configPath: join(root, 'config.json'), templatesPath: join(root, 'templates.json'),
    projectsDir: join(root, 'projects'), skills: options,
    enableWatcher: false, writeRuntimeState: false,
    ...(hosted ? { canAccessProject: () => true } : {}),
  });
  t.after(async () => { await server.close(); await rm(root, { recursive: true, force: true }); });
  const post = (data: unknown, origin?: string) => server.app.request((hosted ? hostedApiPrefix : '/api') + '/skills/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
    body: JSON.stringify(data),
  });
  const store = new SkillStore(options);
  return { post, store, dir: join(store.customSkillsDir, draft.id) };
}

test('a local draft becomes a portable, callable skill without installing it in an external host', async t => {
  const { post, store, dir } = await fixture(t);
  const response = await post(input);
  assert.equal(response.status, 201);
  const { skill } = await response.json();
  assert.equal(skill.origin, 'custom');
  assert.equal(skill.category, input.category);
  assert.equal(skill.titleEn, draft.title);
  assert.equal(skill.summaryEn, draft.description);
  assert.deepEqual(skill.applicableScenariosEn, [draft.description]);
  assert.deepEqual(skill.applicableScenariosZh, [draft.description]);
  assert.equal(skill.executionBoundary, 'canvas-confirm');
  assert.equal(skill.enabled, true);
  assert.equal(skill.slashCommand, '/' + draft.id);
  assert.deepEqual(skill.installedHosts, []);
  assert.deepEqual(skill.mcpTools, ['opentv_get_canvas']);
  assert.deepEqual(await readdir(dir), ['SKILL.md']);
  const bytes = await readFile(join(dir, 'SKILL.md'));
  assert.equal(skill.files.length, 1);
  assert.equal(skill.files[0].bytes, bytes.length);
  assert.equal(skill.files[0].sha256, createHash('sha256').update(bytes).digest('hex'));
  const detail = await store.getSkillDetail(draft.id);
  assert.equal(detail.markdown, bytes.toString());
  const [, header, body] = detail.markdown.split(/^---$/m);
  assert.deepEqual(parse(header), { name: draft.id, description: draft.description });
  assert.equal(body.trim(), '# ' + draft.title + '\n\n' + draft.instructions);
  const mounted = await store.buildMountedSkillsContext([], '/my-shot-list for the platform scene');
  assert.match(mounted.promptBlock, /Preserve continuity/);
  await store.deleteCustomSkill(draft.id);
  assert.equal((await store.listCatalog()).skills.some(item => item.id === draft.id), false);
  await assert.rejects(readdir(dir), { code: 'ENOENT' });
});

test('authoring never overwrites another draft, official command or unregistered directory', async t => {
  const { post, store, dir } = await fixture(t);
  const responses = await Promise.all([post(input), post(input)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [201, 409]);
  assert.equal((await post({ draft: { ...draft, id: 'shot-designer' } })).status, 409);
  assert.equal((await post({ draft: { ...draft, instructions: 'Changed' }, force: true })).status, 400);
  assert.match((await store.getSkillDetail(draft.id)).markdown, /Preserve continuity/);
  const orphan = join(dir, '..', 'local-work');
  await mkdir(orphan);
  await writeFile(join(orphan, 'notes.txt'), 'reserved');
  assert.equal((await post({ draft: { ...draft, id: 'local-work' } })).status, 409);
  assert.equal(await readFile(join(orphan, 'notes.txt'), 'utf8'), 'reserved');
});

test('reject an ambiguous source, invalid metadata or empty instructions before saving', async t => {
  const { post, store } = await fixture(t);
  for (const patch of [
    { id: '../my-shot-list' }, { id: 'install' }, { id: 'x'.repeat(37) }, { id: 'my--list' },
    { title: ' ' }, { description: 'short\n---\nname: test' }, { instructions: 42 },
    { instructions: ' \t' }, { instructions: 'x'.repeat(12_001) },
  ]) {
    assert.equal((await post({ draft: { ...draft, ...patch } })).status, 400);
  }
  for (const value of [null, { draft: null }, { ...input, sourceDir: '.' }, { ...input, category: 'bad' },
    { ...input, executionBoundary: 'plan-only' }, { ...input, id: 'other' }]) {
    assert.equal((await post(value)).status, 400);
  }
  assert.equal((await post(input, 'https://example.invalid')).status, 403);
  assert.equal((await store.listCatalog()).skills.some(skill => skill.origin === 'custom'), false);
});

test('hosted Studio rejects direct skill authoring', async t => {
  const { post } = await fixture(t, true);
  assert.equal((await post(input)).status, 403);
});
