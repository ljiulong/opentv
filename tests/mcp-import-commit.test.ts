import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { importProjectAssetAndAttach } from '../server/mcp/tools.ts';
import { projectFiles } from '../server/projects/project-files.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { VALID_PNG_BUFFER } from './fixtures/media.ts';

for (const target of ['create', 'input', 'output'] as const) {
  for (const failedWrite of ['canvas', 'project'] as const) {
    test(`import to ${target} keeps only committed media when the ${failedWrite} write fails`, async t => {
      const dir = await fs.mkdtemp(path.join(tmpdir(), 'opentv-import-'));
      t.after(() => fs.rm(dir, { recursive: true, force: true }));
      const sourcePath = path.join(dir, 'still.png');
      await fs.writeFile(sourcePath, VALID_PNG_BUFFER);
      const store = new ProjectStore(path.join(dir, 'projects'));
      const { project, canvas } = await store.createProject({ name: 'Import' });
      const current = target === 'create' ? canvas : await store.updateCanvas(project.id, canvas.id, {
        nodes: [{ id: 'shot', type: 'image', position: { x: 0, y: 0 },
          data: { nodeType: 'image', label: 'Shot', status: 'idle' } }],
      });
      const canvasFile = path.join(project.rootDir, project.canvases[0]!.file);
      const failure = Object.assign(new Error('write failed'), { code: 'ENOSPC' });
      const rename = fs.rename;
      let committed = false;
      t.mock.method(fs, 'rename', async (from: string, to: string) => {
        if (failedWrite === 'canvas' && to === canvasFile) throw failure;
        if (failedWrite === 'project' && committed && to === path.join(project.rootDir, 'project.json')) throw failure;
        await rename(from, to);
        if (to === canvasFile) committed = true;
      });

      await assert.rejects(importProjectAssetAndAttach({
        projectStore: store, projectId: project.id, canvasId: canvas.id, sourcePath,
        expectedRevision: current.revision,
        ...(target === 'create' ? { createNode: true } : { attachToNodeId: 'shot', attachTarget: target }),
      }), error => error === failure);
      assert.deepEqual(await fs.readFile(sourcePath), VALID_PNG_BUFFER);
      const reopened = new ProjectStore(store.projectsRoot);
      const saved = await reopened.getCanvas(project.id, canvas.id);
      const assets = await reopened.listProjectAssets(project.id);
      if (failedWrite === 'canvas') {
        assert.equal(saved.revision, current.revision);
        assert.deepEqual(assets, []);
        return;
      }
      const refs = saved.nodes[0]?.data[target === 'input' ? 'inputAssets' : 'outputAssets'];
      assert.ok(refs && refs.length === 1);
      const [ref] = refs;
      assert.ok(ref);
      assert.deepEqual(assets.map(a => a.relativePath), [ref.relativePath]);
      assert.deepEqual(await fs.readFile(path.join(project.rootDir, ref.relativePath)), VALID_PNG_BUFFER);
    });
  }
}

test('an existing project asset survives a rejected attachment', async t => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'opentv-attach-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new ProjectStore(dir);
  const { project, canvas } = await store.createProject({ name: 'Attach' });
  const asset = await store.saveAssetBuffer(project.id, {
    filename: 'kept.png', buffer: VALID_PNG_BUFFER, source: 'uploaded',
  });
  const failure = new Error('canvas unavailable');
  t.mock.method(store, 'mutateCanvas', async () => { throw failure; });
  await assert.rejects(importProjectAssetAndAttach({
    projectStore: store, projectId: project.id, canvasId: canvas.id,
    assetRelativePath: asset.relativePath, createNode: true,
  }), error => error === failure);
  assert.deepEqual(await fs.readFile(path.join(project.rootDir, asset.relativePath)), VALID_PNG_BUFFER);
});

test('the canvas commit is visible before the cleanup guard rechecks the library', async t => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'opentv-commit-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'canvas.json');
  let commits = 0;
  const failure = new Error('library moved');
  const files = projectFiles(() => { if (commits) throw failure; });
  await assert.rejects(files.writeJsonAtomic(file, { id: 'new' }, () => { commits++; }), error => error === failure);
  assert.equal(commits, 1);
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { id: 'new' });
});
