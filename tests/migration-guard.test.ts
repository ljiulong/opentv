import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { probe } from '../desktop/src/libraryDisk.ts';
import { guardCopy } from '../desktop/src/migrationGuard.ts';

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'copy-guard-'));
  const source = path.join(root, 'source');
  const target = path.join(root, 'target');
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(source);
  await mkdir(target);
  type Listener = (event: string, name: string | null) => void;
  const listeners = new Map<string, Listener>();
  t.mock.method(fs, 'watch', (dir: string, _options: unknown, listener: Listener) => {
    listeners.set(dir, listener);
    return Object.assign(new EventEmitter(), { close() { listeners.delete(dir); } });
  });
  const completed = { dir: target, name: '.opentv-probe-0fae4405-dceb-4716-a73d-5e89d4739352' };
  const guard = await guardCopy([source, target], completed);
  t.after(guard.close);
  return { guard, source, target, name: completed.name, emit: (dir: string, name: string | null, event = 'rename') =>
    listeners.get(dir)!(event, name) };
}

test('the write probe identifies its own files only after removing them', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'probe-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const completed = await probe(dir);
  assert.equal(completed.dir, dir);
  assert.match(completed.name, /^\.opentv-probe-[0-9a-f-]+$/);
  assert.deepEqual(await readdir(dir), []);
});

test('late renames from the completed target probe do not roll back a verified copy', async t => {
  const { guard, target, name, emit } = await fixture(t);
  emit(target, name);
  emit(target, name + '.check');
  await guard.beforeRename();
  // Even the same names cannot be ignored again on a publication retry.
  emit(target, name);
  await assert.rejects(guard.beforeRename(), { code: 'changed' });
});

for (const event of ['source', 'nested', 'other probe', 'unnamed', 'write', 'recreated', 'root stamp']) {
  test('the final copy guard still rejects ' + event + ' changes', async t => {
    const { guard, source, target, name, emit } = await fixture(t);
    if (event === 'source') emit(source, name);
    if (event === 'nested') emit(target, path.join('sub', name));
    if (event === 'other probe') emit(target, name + '1.check');
    if (event === 'unnamed') emit(target, null);
    if (event === 'write') emit(target, name, 'change');
    if (event === 'recreated') {
      await writeFile(path.join(target, name), 'user data');
      emit(target, name);
    }
    if (event === 'root stamp') {
      emit(target, name);
      // A new entry can share the original timestamp on a whole-second filesystem.
      const earlier = new Date('2000-01-01T00:00:00Z');
      await utimes(target, earlier, earlier);
    }
    await assert.rejects(guard.beforeRename(), { code: 'changed' });
  });
}
