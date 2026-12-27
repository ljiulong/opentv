import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createServer } from './fixtures/server.ts';

const slug = 'drama-adaptation';
const guide = 'opentv://skills/' + slug;
const marker = 'Custom notes for the balcony scene.';

async function studio(t: TestContext) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'guide-owner-'));
  const server = await createServer({
    projectsDir: path.join(home, 'projects'), configPath: path.join(home, 'config.json'),
    templatesPath: path.join(home, 'templates.json'), enableWatcher: false, writeRuntimeState: false,
    skills: {
      homeDir: path.join(home, 'studio'), sourceMode: 'repository',
      env: { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude') },
    },
  });
  t.after(async () => { await server.close(); await rm(home, { recursive: true, force: true }); });
  const { url } = await server.listen(0, '127.0.0.1');
  const post = (route: string, data: unknown) => fetch(url + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  async function resource(uri: string) {
    const response = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri } });
    return (await response.json()).result?.contents[0]?.text;
  }
  async function names(uri: string) {
    const response = await post('/mcp', { jsonrpc: '2.0', id: 2, method: 'resources/list', params: {} });
    const entries: { uri: string; name: string }[] = (await response.json()).result.resources;
    return entries.filter(entry => entry.uri === uri).map(entry => entry.name);
  }
  const sourceDir = path.join(home, slug);
  await mkdir(sourceDir);
  const markdown = '# Scene notes\n\n' + marker + '\n';
  await writeFile(path.join(sourceDir, 'SKILL.md'), markdown);
  const add = (id?: string, force = false) => post('/api/skills/import', { sourceDir, id, force });
  return { add, store: server.agentRuntime.skillStore, names, resource, markdown, sourceDir };
}

test('folder names, front matter and explicit IDs cannot claim a bundled-only guide', async t => {
  const { add, sourceDir, resource, markdown } = await studio(t);
  const original = await resource(guide);
  assert.ok(original && !original.includes(marker));
  for (const id of [undefined, 'Drama Adaptation', 'opentv-drama-adaptation']) {
    const response = await add(id, true);
    assert.equal(response.status, 409);
    const body = await response.json();
    assert.equal(body.code, 'SKILL_ID_CONFLICT');
    assert.match(body.error, /choose|different/i);
  }
  await writeFile(path.join(sourceDir, 'SKILL.md'), '---\nname: ' + slug + '\n---\n' + markdown);
  assert.equal((await add()).status, 409);
  assert.equal(await resource(guide), original);
  assert.equal((await add('my-own-outline')).status, 201);
  assert.match(await resource('opentv://skills/my-own-outline'), /balcony/);
});

test('a legacy colliding skill stays readable in Studio without taking over or hiding the bundled MCP resource', async t => {
  const { add, store, names, resource, markdown } = await studio(t);
  const original = await resource(guide);
  assert.ok(original && !original.includes(marker));
  assert.equal((await add('scene-notes')).status, 201);
  // Reproduce a pre-fix registry and directory without relying on an import the server now rejects.
  const dir = store.customSkillsDir;
  const registry = path.join(dir, 'registry.json');
  const saved = JSON.parse(await readFile(registry, 'utf8'));
  Object.assign(saved.skills[0], { id: slug, resourceSlug: slug, slashCommand: '/' + slug });
  await rename(path.join(dir, 'scene-notes'), path.join(dir, slug));
  const before = JSON.stringify(saved);
  await writeFile(registry, before);

  for (const enabled of [true, false, true]) {
    await store.setSkillEnabled(slug, enabled);
    assert.deepEqual(await names(guide), ['opentv-drama-adaptation']);
    assert.equal(await resource(guide), original);
    assert.equal((await store.getSkillDetail(slug)).markdown, markdown);
  }
  assert.equal((await add(slug, true)).status, 409);
  assert.equal(await readFile(registry, 'utf8'), before);
  assert.equal(await readFile(path.join(dir, slug, 'SKILL.md'), 'utf8'), markdown);
  // The creator can recover their existing text with a new ID without moving the old folder.
  const recovered = await store.importCustomSkill({ sourceDir: path.join(dir, slug), id: 'recovered-outline' });
  assert.equal(await resource(recovered.resourceUri), markdown);
  assert.equal(await readFile(path.join(dir, slug, 'SKILL.md'), 'utf8'), markdown);
  assert.equal(await resource(guide), original);
  await store.setSkillEnabled('opentv-director', false);
  assert.deepEqual(await names('opentv://skills/director'), []);
  assert.equal(await resource('opentv://skills/director'), undefined);
});
