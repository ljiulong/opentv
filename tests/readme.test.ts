import { BRAND } from '../shared/brand.ts';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { listMcpResourceCatalog, listMcpToolCatalog } from '../server/mcp/tools.ts';
import { importProjectZip } from '../server/projects/archive.ts';
import { ProjectStore } from '../server/projects/store.ts';

const root = join(import.meta.dirname, '..');
const readmes = ['README.md', 'README.zh-CN.md', 'README.zh-TW.md', 'README.ja.md', 'README.ko.md', 'README.id.md', 'README.th.md', 'README.tr.md', 'README.es.md', 'README.de.md'];

test('the contributor guide clones the current fork and enters its default directory', async () => {
  const guide = await readFile(join(root, 'CONTRIBUTING.md'), 'utf8');
  const [, repo] = BRAND.repositorySlug.split('/');
  const commands = guide.match(/^git clone [^\r\n]+\r?\ncd [^\r\n]+/m)?.[0].split(/\r?\n/);
  assert.deepEqual(commands, [`git clone https://github.com/<your-handle>/${repo}.git`, `cd ${repo}`]);
});

test('each README links to every other language above the Quick Start', async () => {
  for (const file of readmes) {
    const header = (await readFile(join(root, file), 'utf8')).split('<a id="quick-start"></a>')[0];
    for (const target of readmes) {
      if (target !== file) assert.ok(header.includes('](' + target + ')'), file + ' is missing ' + target);
    }
  }
});

test('each Quick Start links to stable desktop installers before the GitHub fallback', async () => {
  const base = 'https://releases.open-design.ai/opentv/desktop/stable/latest/';
  const releases = `https://github.com/${BRAND.repositorySlug}/releases`;
  for (const file of readmes) {
    const markdown = await readFile(join(root, file), 'utf8');
    const quickStart = markdown.split('<a id="quick-start"></a>')[1]?.split('```sh')[0] ?? '';
    const links = [...quickStart.matchAll(/\[([^\]]+)\]\((https:\/\/[^)]+)\)/g)]
      .filter(([, , url]) => url.startsWith(base) || url.startsWith(releases));
    assert.deepEqual(links.map(([, , url]) => url), [
      base + BRAND.artifactPrefix + '-mac-arm64.dmg',
      base + BRAND.artifactPrefix + '-mac-x64.dmg',
      base + BRAND.artifactPrefix + '-win-x64-setup.exe',
      releases,
    ], file);
    assert.match(links[0][1], /Apple/, file);
    assert.match(links[1][1], /Intel/, file);
    assert.match(links[2][1], /Windows/, file);
  }
});

test('all localized READMEs cover the published MCP tools and resources', async () => {
  const catalog = [
    ...listMcpToolCatalog().map((tool) => tool.name),
    ...listMcpResourceCatalog().map((resource) => resource.uri),
  ].sort();
  for (const file of readmes) {
    const markdown = await readFile(join(root, file), 'utf8');
    for (const line of markdown.split('\n')) {
      if (!line.startsWith('| **') || !line.includes('| `opentv_')) continue;
      const [, group, tools] = line.split('|');
      const count = group.match(/[(（](\d+)[)）]/)?.[1];
      assert.equal(Number(count), tools.match(/`opentv_\w+`/g)?.length, `${file}: ${group}`);
    }
    const entries = markdown.matchAll(/`(opentv_[a-z0-9_]+|opentv:\/\/[a-z0-9/-]+)`/g);
    const names = new Set(Array.from(entries, (entry) => entry[1]));
    assert.deepEqual([...names].sort(), catalog, file);
  }
});

test('Last Ferry opens with the published stills and a separate 3D prop canvas', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'opentv-ferry-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new ProjectStore(dir);
  const example = join(root, 'examples', 'last-ferry');
  const archive = await readFile(join(example, 'last-ferry.opentv.zip'));
  const { project, canvas } = await importProjectZip(store, archive);
  const shots = canvas.nodes.find((node) => node.type === 'script')?.data.scriptShots;
  assert.ok(shots);
  const stills = ['crossing.webp', 'tape.webp', 'turn.webp'];
  assert.equal(shots.length, stills.length);
  for (const [index, shot] of shots.entries()) {
    const image = canvas.nodes.find((node) => node.id === shot.imageNodeId);
    assert.ok(image?.data.outputAssets?.length);
    const file = image.data.outputAssets[0].relativePath;
    assert.deepEqual(
      await readFile(join(project.rootDir, file)),
      await readFile(join(example, stills[index])),
    );
    assert.ok(canvas.edges.some((edge) =>
      edge.source === shot.imageNodeId && edge.target === shot.videoNodeId,
    ));
  }
  const stage = await store.getCanvas(project.id, 'cassette');
  const prop = stage.nodes.find((node) => node.type === 'stage3d')?.data.stage3d;
  assert.ok(prop?.glbRelativePath);
  assert.equal(prop.cameras.length, 2);
  assert.deepEqual(
    await readFile(join(project.rootDir, prop.glbRelativePath)),
    await readFile(join(example, 'cassette.glb')),
  );
});
