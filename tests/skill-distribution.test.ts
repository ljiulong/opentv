import { spawnSync } from 'node:child_process';
import { hash } from '../server/agent-models/engine/io.ts';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { installBundledSkillsToDirectory, listBundledSkills } from '../server/mcp/hosts.ts';
import { SkillStore } from '../server/skills/store.ts';
import { checkAutomaticSkills, checkNpmSkills, checkSkillBundle, stageSkills } from '../scripts/skill-distribution.ts';
import { DEFAULT_SKILLS_DIR } from '../scripts/skills-catalog.ts';
import { publishSkillCatalogToR2 } from '../scripts/publish-skills-r2.ts';
import type { SkillCatalogManifest } from '../shared/skill-catalog.ts';

const catalog: SkillCatalogManifest = JSON.parse(await readFile(path.join(DEFAULT_SKILLS_DIR, 'catalog.json'), 'utf8'));
const official = catalog.skills.filter(s => s.author?.official === true);
const ids = official.map(s => s.id).sort();
const bundled = [...ids, 'opentv-drama-adaptation'].sort();

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'skill-distribution-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, home: path.join(root, '.opentv'), env: { HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: path.join(root, '.claude') } };
}

test('MCP installs the 17 official catalog skills plus the first-party adaptation skill', async t => {
  const options = await fixture(t);
  assert.equal(bundled.length, 18);
  assert.ok(!bundled.includes('romance-reaction-pacing'));
  const result = await installBundledSkillsToDirectory({ ...options, host: 'codex' });
  assert.deepEqual((await readdir(result.skillsDirectory)).sort(), bundled);
  assert.deepEqual(result.installedSkills, bundled);
});

test('adaptation stays available through Codex and Cursor without expanding the Claude plugin', async () => {
  for (const host of ['codex', 'cursor', 'claude']) {
    const plugin = JSON.parse(await readFile(path.join('.' + host + '-plugin', 'plugin.json'), 'utf8'));
    assert.equal(plugin.skills.includes('./skills/opentv-drama-adaptation'), host !== 'claude');
    assert.ok(!plugin.skills.includes('./skills/romance-reaction-pacing'));
  }
});

test('absence of a catalog, entry, author or boolean official flag never grants automatic installation', async t => {
  const { root } = await fixture(t);
  const dir = path.join(root, 'skills');
  const skills = [
    { id: 'approved', author: { official: true } },
    { id: 'community', author: { official: false } },
    { id: 'missing-author' },
    { id: 'missing-flag', author: {} },
    { id: 'wrong-type', author: { official: 'true' } },
  ];
  for (const { id } of [...skills, { id: 'unregistered' }]) {
    await mkdir(path.join(dir, id), { recursive: true });
    await writeFile(path.join(dir, id, 'SKILL.md'), id);
  }
  await writeFile(path.join(dir, 'catalog.json'), JSON.stringify({ skills }));
  assert.deepEqual(await listBundledSkills(root), ['approved']);
  await rm(path.join(dir, 'catalog.json'));
  assert.deepEqual(await listBundledSkills(root), []);
});

test('repository, hosted and cached catalogs merge local community previews without trusting remote submissions', async t => {
  const { home, env } = await fixture(t);
  const hosted = structuredClone(catalog);
  hosted.skills.push({ ...official[0]!, id: 'opentv-drama-adaptation', resourceSlug: 'drama-adaptation', slashCommand: '/adapt' });
  hosted.skills.find(s => s.author?.official === false)!.author!.name = 'Untrusted';
  const options = { homeDir: home, env, fetcher: async () => Response.json(hosted) };
  for (const mode of ['repository', 'hosted', 'cached'] as const) {
    const store = new SkillStore({ ...options, sourceMode: mode === 'repository' ? mode : 'hosted' });
    const listed = await store.listCatalog();
    assert.equal(listed.source.mode, mode);
    assert.deepEqual(listed.skills.filter(s => s.origin !== 'community').map(s => s.id).sort(), ids);
    const preview = listed.skills.find(s => s.origin === 'community')!;
    assert.equal(preview.author?.name, 'YichengQiao');
    assert.equal(preview.enabled, false);
    assert.ok((await store.getSkillDetail(preview.id)).markdown.length);
    if (mode === 'hosted') options.fetcher = async () => { throw new Error('offline'); };
  }
});

test('publication plan contains only official objects and entries', async () => {
  const plan = await publishSkillCatalogToR2({ commit: 'a'.repeat(40), endpoint: '', bucket: '', dryRun: true });
  const hashes = new Set(official.flatMap(s => s.files.map(file => file.sha256)));
  assert.deepEqual(plan.uploadedObjects.map(key => path.basename(key)).sort(), [...hashes].sort());
  assert.equal(plan.skillCount, ids.length);
});

test('packaging rejects automatic lists containing a non-official or unregistered skill', () => {
  for (const skill of [...catalog.skills.filter(s => !ids.includes(s.id)), { id: 'unregistered' }]) {
    assert.throws(() => checkAutomaticSkills(catalog, [...bundled, skill.id].sort()), /Unexpected automatic/);
  }
});

test('packaging rejects an unexpected skill directory even when the auto-install list hides it', async t => {
  const { root } = await fixture(t);
  const manifest = await stageSkills(root);
  assert.deepEqual(await listBundledSkills(root), bundled);
  assert.deepEqual(manifest.skills.map(s => s.id).sort(), ids);
  const files = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile())
    .map(entry => 'dist/' + path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
  await checkNpmSkills(files);
  await assert.rejects(checkNpmSkills([...files, 'skills/community/SKILL.md']), /Unexpected skills/);
  const dir = path.join(root, 'skills');
  await cp(path.join(dir, ids[0]!), path.join(dir, 'unexpected'), { recursive: true });
  await assert.rejects(checkSkillBundle(root), /unexpected/);
  await rm(path.join(dir, 'unexpected'), { recursive: true });
  await writeFile(path.join(dir, 'opentv-drama-adaptation', 'SKILL.md'), 'changed');
  await assert.rejects(checkSkillBundle(root), { code: 'ERR_ASSERTION' });
});

test('offline previews include every file and only a named install writes community content', async t => {
  const { root, home, env } = await fixture(t);
  await stageSkills(root);
  const options = { homeDir: home, env, repoSkillsDir: path.join(root, 'skills') };
  const store = new SkillStore(options);
  const id = 'romance-reaction-pacing';
  const preview = await store.getSkillDetail(id);
  assert.equal(preview.origin, 'community');
  assert.equal(preview.enabled, false);
  for (const file of preview.files) {
    assert.deepEqual((await store.readSkillFileBytes(id, file.path)).bytes,
      await readFile(path.join(DEFAULT_SKILLS_DIR, id, file.path)));
  }
  const result = await store.installSkillsToHost();
  assert.deepEqual(result.installedSkills.sort(), ids);
  const dir = path.join(result.skillsDirectory, id);
  await assert.rejects(readFile(path.join(dir, 'SKILL.md')), { code: 'ENOENT' });
  await mkdir(dir);
  await writeFile(path.join(dir, 'SKILL.md'), 'unrelated skill');
  assert.equal((await store.getSkillDetail(id)).enabled, false);
  await rm(dir, { recursive: true });
  await store.installSkillsToHost({ skillIds: [id] });
  assert.equal((await store.getSkillDetail(id)).enabled, true);
  const file = path.join(dir, 'SKILL.md');
  assert.equal(await readFile(file, 'utf8'), preview.markdown);
  const archive = path.join(root, 'community-skills.json');
  const next = JSON.parse(await readFile(archive, 'utf8'));
  const guide = next.skills[0].files.find((f: { path: string }) => f.path === 'SKILL.md');
  const content = Buffer.from('new release');
  guide.sha256 = hash(content);
  guide.objectKey = 'objects/' + guide.sha256;
  guide.bytes = content.length;
  next.objects[guide.sha256] = content.toString('base64');
  await writeFile(archive, JSON.stringify(next));
  const upgraded = new SkillStore(options);
  assert.equal((await upgraded.getSkillDetail(id)).updateState, 'available');
  assert.equal((await upgraded.listEnabledSkills()).some(s => s.id === id), true);
  assert.equal((await upgraded.getSkillDetail(id)).currentInstall, false);
  assert.ok((await upgraded.buildMountedSkillsContext([id], '')).promptBlock.includes(preview.markdown.trim().slice(0, 100)));
  await upgraded.setSkillEnabled(id, false);
  await assert.rejects(upgraded.setSkillEnabled(id, true), { statusCode: 409 });
  await upgraded.installSkillsToHost();
  assert.equal(await readFile(file, 'utf8'), preview.markdown);
  await upgraded.installSkillsToHost({ skillIds: [id] });
  assert.equal(await readFile(file, 'utf8'), 'new release');
  assert.equal((await upgraded.setSkillEnabled(id, true)).enabled, true);
  assert.equal((await upgraded.getSkillDetail(id)).updateState, undefined);
  await writeFile(file, 'my edit');
  await stageSkills(root);
  assert.equal((await upgraded.getSkillDetail(id)).updateState, 'preserved');
  await assert.rejects(upgraded.installSkillsToHost({ skillIds: [id] }), /Local changes preserved/);
  assert.equal(await readFile(file, 'utf8'), 'my edit');
  assert.match((await upgraded.buildMountedSkillsContext([id], '')).promptBlock, /my edit/);
});

test('npm validation executes through a symlinked checkout and rejects an incomplete package', async t => {
  const { root } = await fixture(t);
  const alias = path.join(root, 'checkout');
  await symlink(path.dirname(DEFAULT_SKILLS_DIR), alias, process.platform === 'win32' ? 'junction' : 'dir');
  const result = spawnSync(process.execPath, [path.join(alias, 'scripts/skill-distribution.ts'), '--check-npm'], {
    input: '[{"files":[]}]', encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unexpected skills in npm package/);
});

async function legacyMarketplace(t: TestContext) {
  const { root, home, env } = await fixture(t);
  const store = new SkillStore({ homeDir: home, env });
  const entry = official[0]!;
  const dir = path.join(root, '.agents', 'skills', entry.id);
  await cp(path.join(DEFAULT_SKILLS_DIR, entry.id), dir, { recursive: true });
  const marker = JSON.parse(await readFile(new URL('./fixtures/marketplace-install-0.1.3.json', import.meta.url), 'utf8'));
  assert.equal(marker.skillId, entry.id);
  assert.equal(marker.files, undefined);
  const file = path.join(dir, 'opentv-install.json');
  await writeFile(file, JSON.stringify(marker, null, 2) + '\n');
  return { store, dir, file, marker, home, entry, env };
}

test('pre-digest marketplace installs resync individually and in bulk without a false warning', async t => {
  const { store, file, marker, entry } = await legacyMarketplace(t);
  assert.equal((await store.getSkillDetail(entry.id)).updateState, undefined);
  for (const options of [{ skillIds: [entry.id] }, {}]) {
    await writeFile(file, JSON.stringify(marker));
    assert.ok((await store.installSkillsToHost(options)).installedSkills.includes(entry.id));
    assert.ok(JSON.parse(await readFile(file, 'utf8')).files['SKILL.md']);
  }
});

test('pre-digest hosted installs can be verified against their cached revision', async t => {
  const { store, dir, file, marker, home, entry, env } = await legacyMarketplace(t);
  const old = structuredClone(catalog);
  old.catalogVersion = 'previous';
  const guide = old.skills.find(s => s.id === entry.id)!.files.find(f => f.path === 'SKILL.md')!;
  guide.sha256 = hash('previous guide');
  guide.objectKey = 'objects/' + guide.sha256;
  guide.bytes = 14;
  await writeFile(path.join(dir, 'SKILL.md'), 'previous guide');
  await writeFile(file, JSON.stringify({ ...marker, origin: 'hosted', catalogVersion: old.catalogVersion }));
  let revision = old;
  const live = new SkillStore({ env, homeDir: home, sourceMode: 'hosted', fetcher: async () => Response.json(revision) });
  await live.listCatalog();
  revision = catalog;
  await live.listCatalog({ refresh: true });
  await live.listCatalog({ refresh: true });
  assert.equal((await store.getSkillDetail(entry.id)).updateState, 'available');
  await store.installSkillsToHost({ skillIds: [entry.id] });
  assert.ok(JSON.parse(await readFile(file, 'utf8')).files['SKILL.md']);
});

test('unknown legacy content requires explicit replacement and leaves a recoverable backup', async t => {
  const { store, dir, entry } = await legacyMarketplace(t);
  await writeFile(path.join(dir, 'SKILL.md'), 'my changes');
  const options = { skillIds: [entry.id] };
  await assert.rejects(store.installSkillsToHost(options), /Local changes preserved/);
  const result = await store.installSkillsToHost({ ...options, force: true });
  const backup = (await readdir(result.skillsDirectory)).find(name => name.startsWith('.opentv-backup-'));
  assert.ok(backup);
  assert.equal(result.backupDirectory, path.join(result.skillsDirectory, backup));
  assert.equal(await readFile(path.join(result.skillsDirectory, backup, 'SKILL.md'), 'utf8'), 'my changes');
});

test('force reinstall ignores user links and never prunes through a linked parent', async t => {
  const options = { ...await fixture(t), host: 'codex' };
  const { skillsDirectory } = await installBundledSkillsToDirectory(options);
  const target = path.join(skillsDirectory, official[0]!.id);
  const markerPath = path.join(target, 'opentv-install.json');
  const marker = JSON.parse(await readFile(markerPath, 'utf8'));
  const outside = path.join(options.root, 'outside');
  await mkdir(outside);
  await writeFile(path.join(outside, 'old.md'), 'mine');
  await symlink(outside, path.join(target, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  marker.files[path.join('link', 'old.md')] = hash('mine');
  await writeFile(markerPath, JSON.stringify(marker));
  await installBundledSkillsToDirectory({ ...options, force: true });
  assert.equal(await readFile(path.join(outside, 'old.md'), 'utf8'), 'mine');
});

test('corrupt community data cannot hide official skills', async t => {
  const { root, home, env } = await fixture(t);
  await stageSkills(root);
  await writeFile(path.join(root, 'community-skills.json'), '{');
  const warn = t.mock.method(console, 'warn', () => {});
  const store = new SkillStore({ repoSkillsDir: path.join(root, 'skills'), homeDir: home, env });
  assert.deepEqual((await store.listCatalog()).skills.map(s => s.id).sort(), ids);
  assert.ok(warn.mock.callCount());
});

test('an older community approval cannot enable an uninstalled revision', async t => {
  const { home, env } = await fixture(t);
  const store = new SkillStore({ homeDir: home, env });
  const id = 'romance-reaction-pacing';
  const result = await store.installSkillsToHost({ skillIds: [id] });
  const dir = path.join(result.skillsDirectory, id);
  const markerFile = path.join(dir, 'opentv-install.json');
  const marker = JSON.parse(await readFile(markerFile, 'utf8'));
  marker.files['SKILL.md'] = hash('old');
  await writeFile(markerFile, JSON.stringify(marker));
  await writeFile(path.join(dir, 'SKILL.md'), 'local edits');
  await store.setSkillEnabled(id, false);
  await assert.rejects(store.setSkillEnabled(id, true), { statusCode: 409 });
  assert.equal((await store.getSkillDetail(id)).enabled, false);
  await store.installSkillsToHost({ skillIds: [id], force: true });
  const updated = await store.setSkillEnabled(id, true);
  assert.equal(updated.currentInstall, true);
  assert.equal(updated.enabled, true);
});

test('two current community installs keep the edited agents guide first', async t => {
  const { home, env } = await fixture(t);
  const store = new SkillStore({ homeDir: home, env });
  const id = 'romance-reaction-pacing';
  const agents = await store.installSkillsToHost({ skillIds: [id] });
  await store.installSkillsToHost({ skillIds: [id], host: 'claude' });
  await writeFile(path.join(agents.skillsDirectory, id, 'SKILL.md'), 'agents edits');
  const skill = (await store.listEnabledSkills()).find(s => s.id === id)!;
  assert.deepEqual(skill.installedHosts, ['agents', 'claude']);
  assert.equal((await store.readActiveGuide(skill)).toString(), 'agents edits');
});

test('toggling an edited official skill retains update and overwrite information', async t => {
  const { store, dir, entry } = await legacyMarketplace(t);
  await writeFile(path.join(dir, 'SKILL.md'), 'edited');
  for (const enabled of [false, true]) {
    const updated = await store.setSkillEnabled(entry.id, enabled);
    assert.equal(updated.enabled, enabled);
    assert.equal(updated.updateState, 'preserved');
    assert.deepEqual(updated.overwriteHosts, ['agents']);
  }
});

test('readActiveGuide rejects disabled official and custom skills including stale records', async t => {
  const { root, home, env } = await fixture(t);
  const store = new SkillStore({ homeDir: home, env });
  const entry = official[0]!;
  const enabledOfficial = (await store.listEnabledSkills()).find(s => s.id === entry.id)!;
  assert.ok((await store.readActiveGuide(enabledOfficial)).length > 0);
  const disabledOfficial = await store.setSkillEnabled(entry.id, false);
  assert.equal(disabledOfficial.enabled, false);
  await assert.rejects(store.readActiveGuide(disabledOfficial), { name: 'SkillStoreError', code: 'SKILL_DISABLED', statusCode: 409 });
  await assert.rejects(store.readActiveGuide(enabledOfficial), { name: 'SkillStoreError', code: 'SKILL_DISABLED', statusCode: 409 });

  const customDir = path.join(root, 'custom-guide');
  await mkdir(customDir, { recursive: true });
  await writeFile(path.join(customDir, 'SKILL.md'), '# Custom Guide\n\nBody.\n');
  const enabledCustom = await store.importCustomSkill({ sourceDir: customDir, id: 'custom-guide-check' });
  assert.equal((await store.readActiveGuide(enabledCustom)).toString('utf8'), '# Custom Guide\n\nBody.\n');
  const disabledCustom = await store.setSkillEnabled(enabledCustom.id, false);
  assert.equal(disabledCustom.enabled, false);
  await assert.rejects(store.readActiveGuide(disabledCustom), { name: 'SkillStoreError', code: 'SKILL_DISABLED', statusCode: 409 });
  await assert.rejects(store.readActiveGuide(enabledCustom), { name: 'SkillStoreError', code: 'SKILL_DISABLED', statusCode: 409 });
});
