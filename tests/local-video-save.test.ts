import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import type { FileHandle } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import fs, { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ProviderService } from '../server/providers/store.ts';
import { LocalMediaSaveError, saveLocalMedia } from '../server/providers/local-media-save.ts';
import { VALID_MP4_BUFFER } from './fixtures/media.ts';

const clips = [VALID_MP4_BUFFER, Buffer.concat([VALID_MP4_BUFFER, Buffer.from('0000000866726565', 'hex')])];

for (const engine of ['tela', 'sglang']) {
  test(engine + ' retries a failed local save without regenerating or discarding the job', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'local takes-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const target = join(dir, 'take.mp4'), second = join(dir, 'take-2.mp4');
    await writeFile(target, 'original');
    await mkdir(second);
    await writeFile(join(second, 'keep'), 'untouched');
    const calls: string[] = [];
    const server = createServer((req, res) => {
      req.resume();
      if (req.url === '/v1/models') return res.end('{"data":[]}');
      calls.push(req.method + ' ' + req.url);
      if (req.method === 'POST' && req.url === '/v1/videos') {
        return res.end(JSON.stringify({ id: 'job', status: 'completed', data: clips.map(clip => ({ b64_json: clip.toString('base64') })) }));
      }
      if (req.method === 'DELETE' && req.url === '/v1/videos/job') return res.writeHead(204).end();
      res.writeHead(404).end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.close(); server.closeAllConnections(); });
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const id = 'local-minimax-h3';
    const service = new ProviderService(join(dir, 'config.json'));
    await service.upsertProvider({ id, kind: 'local-video', name: 'Local', enabled: true,
      notes: 'engine=' + engine, baseUrl: 'http://127.0.0.1:' + address.port });
    const run = (saveToPath: string) => service.generateVideo({
      providerId: id, requiredProviderId: id, model: 'local-h3', prompt: 'rain', saveToPath,
    });
    await assert.rejects(run(target + '/'), { code: 'EINVAL' });
    assert.deepEqual(calls.splice(0), ['POST /v1/videos']);
    assert.equal(await readFile(target, 'utf8'), 'original');
    const error = await run(target).then(() => assert.fail('save should fail'), (error: unknown) => error);

    assert.deepEqual(calls, ['POST /v1/videos']);
    assert.equal(await readFile(target, 'utf8'), 'original');
    assert.equal(await readFile(join(second, 'keep'), 'utf8'), 'untouched');
    assert.ok(error instanceof LocalMediaSaveError);
    assert.equal(error.code, 'EISDIR');
    await assert.rejects(error.retrySave(), { code: 'EISDIR' });
    await rename(second, join(dir, 'kept'));
    const [result, repeated] = await Promise.all([error.retrySave(), error.retrySave()]);
    assert.equal(result, repeated);
    assert.equal(result.predictionId, 'job');
    assert.deepEqual(result.outputs.map(output => output.savedPath), [target, second]);
    assert.deepEqual(await readFile(target), clips[0]);
    assert.deepEqual(await readFile(second), clips[1]);
    assert.deepEqual(calls, ['POST /v1/videos', ...(engine === 'tela' ? ['DELETE /v1/videos/job'] : [])]);
    assert.deepEqual((await readdir(dir)).filter(name => name.startsWith('.opentv-')), []);
  });
}

test('a Tela content download stays available until a single-file retry succeeds', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tela content-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, 'clip.mp4');
  await mkdir(target);
  const service = new ProviderService(join(dir, 'config.json'));
  const id = 'local-minimax-h3';
  await service.upsertProvider({ id, kind: 'local-video', name: 'Local', enabled: true,
    notes: 'engine=tela', baseUrl: 'http://127.0.0.1:8765' });
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === '/v1/models') return Response.json({ data: [] });
    calls.push(init.method + ' ' + path);
    if (init.method === 'POST') return Response.json({ id: 'job', status: 'completed' });
    if (path.endsWith('/content')) return new Response(new Uint8Array(clips[0]));
    return new Response(null, { status: 204 });
  });
  const error = await service.generateVideo({
    providerId: id, requiredProviderId: id, model: 'local-h3', prompt: 'rain', saveToPath: target,
  }).then(() => assert.fail('expected a failed save'), (error: unknown) => error);
  assert.ok(error instanceof LocalMediaSaveError);
  assert.deepEqual(calls, ['POST /v1/videos', 'GET /v1/videos/job/content']);
  await rename(target, join(dir, 'kept'));
  await error.retrySave();
  assert.deepEqual(await readFile(target), clips[0]);
  assert.deepEqual(calls, ['POST /v1/videos', 'GET /v1/videos/job/content', 'DELETE /v1/videos/job']);
});

test('rollback restores a backup too large for readFile in bounded chunks and allows a save-only retry', async t => {
  const dir = await fs.realpath(await mkdtemp(join(tmpdir(), 'large original-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = join(dir, 'take.mp4'), second = join(dir, 'take-2.mp4');
  const original = Buffer.alloc(2 * 1024 * 1024 + 17);
  for (let i = 0; i < original.length; i++) original[i] = i % 251;
  await writeFile(first, original, { mode: 0o640 });
  const before = await fs.stat(first);
  const read = fs.readFile, open = fs.open;
  let failed = false, reads = 0, writes = 0, maxRead = 0;
  // Reproduce the whole-file API limit without allocating a multi-GiB CI fixture.
  t.mock.method(fs, 'readFile', async (...args: Parameters<typeof read>) => {
    if (String(args[0]).endsWith('.old')) throw Object.assign(new Error('file too large'), { code: 'ERR_FS_FILE_TOO_LARGE' });
    return read(...args);
  });
  t.mock.method(fs, 'open', async (...args: Parameters<typeof open>) => {
    const handle = await open(...args);
    if (String(args[0]).endsWith('.old')) {
      const readChunk = handle.read.bind(handle);
      t.mock.method(handle, 'read', async (data: Buffer, offset: number, length: number, position: number) => {
        reads++;
        maxRead = Math.max(maxRead, length);
        return readChunk(data, offset, Math.min(length, 65531), position);
      });
    } else if (failed && args[0] === first) {
      const writeChunk = handle.write.bind(handle);
      t.mock.method(handle, 'write', async (data: Buffer, offset: number, length: number, position: number) => {
        writes++;
        return writeChunk(data, offset, Math.min(length, 8191), position);
      });
    }
    return handle;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (!failed && to === second) {
      assert.deepEqual(await read(first), clips[0]);
      failed = true;
      throw Object.assign(new Error('rename failed'), { code: 'EIO' });
    }
    await rename(from, to);
  });
  const outputs = clips.map(buffer => ({ buffer, mimeType: 'video/mp4' }));
  const cleanup = t.mock.fn(async () => {});
  const error = await saveLocalMedia({ modelId: 'local-h3', providerId: 'local', outputs }, first, cleanup)
    .then(() => assert.fail('expected a failed save'), (error: unknown) => error);
  assert.ok(error instanceof LocalMediaSaveError);
  assert.equal(error.code, 'EIO');
  assert.equal(cleanup.mock.callCount(), 0);
  assert.ok(reads > 1 && maxRead <= 1024 * 1024 && writes > reads);
  assert.deepEqual(await read(first), original);
  const after = await fs.stat(first);
  assert.equal(after.ino, before.ino);
  assert.equal(after.mode, before.mode);
  assert.deepEqual(await readdir(dir), ['take.mp4']);
  await error.retrySave();
  assert.deepEqual([await read(first), await read(second)], clips);
  assert.equal(cleanup.mock.callCount(), 1);
});

test('a same-size edit during the first backup read stops rollback even with unchanged mtime', async t => {
  const dir = await fs.realpath(await mkdtemp(join(tmpdir(), 'slow backup-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = join(dir, 'take.mp4'), second = join(dir, 'take-2.mp4');
  await writeFile(first, 'original');
  const edited = Buffer.from(clips[0]);
  edited[0] ^= 1;
  const stamp = 1700000000;
  let sameTime = false;
  const open = fs.open;
  t.mock.method(fs, 'open', async (...args: Parameters<typeof open>) => {
    const handle = await open(...args);
    if (args[0] === first) {
      const truncate = handle.truncate.bind(handle);
      t.mock.method(handle, 'truncate', async (length: number) => {
        await truncate(length);
        await handle.utimes(stamp, stamp);
      });
    }
    if (String(args[0]).endsWith('.old')) {
      const readChunk = handle.read.bind(handle);
      t.mock.method(handle, 'read', async (data: Buffer, offset: number, length: number, position: number) => {
        const before = await fs.stat(first);
        await writeFile(first, edited);
        await fs.utimes(first, stamp, stamp);
        sameTime = (await fs.stat(first)).mtimeMs === before.mtimeMs;
        return readChunk(data, offset, length, position);
      }, { times: 1 });
    }
    return handle;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (to === second) throw Object.assign(new Error('rename failed'), { code: 'EIO' });
    await rename(from, to);
  });
  const outputs = clips.map(buffer => ({ buffer, mimeType: 'video/mp4' }));
  await assert.rejects(saveLocalMedia({ modelId: 'local-h3', providerId: 'local', outputs }, first), /backups/);
  assert.ok(sameTime);
  assert.deepEqual(await readFile(first), edited);
  const stage = (await readdir(dir)).find(name => name.startsWith('.opentv-media-'));
  assert.ok(stage);
  assert.equal(await readFile(join(dir, stage, '0.old'), 'utf8'), 'original');
});

for (const failure of ['an edit to a restored chunk', 'a second backup read failure']) {
  test('keeps the original backup after ' + failure, async t => {
    const dir = await fs.realpath(await mkdtemp(join(tmpdir(), 'late rollback-')));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const first = join(dir, 'take.mp4'), second = join(dir, 'take-2.mp4');
    const original = Buffer.alloc(1024 * 1024 + 17, 1);
    await writeFile(first, original);
    const open = fs.open;
    let triggered = false;
    t.mock.method(fs, 'open', async (...args: Parameters<typeof open>) => {
      const handle = await open(...args);
      if (String(args[0]).endsWith('.old') && failure === 'a second backup read failure') {
        const read = handle.read.bind(handle);
        t.mock.method(handle, 'read', async (data: Buffer, offset: number, length: number, position: number) => {
          if (position) {
            triggered = true;
            throw Object.assign(new Error('backup read failed'), { code: 'EIO' });
          }
          return read(data, offset, length, position);
        });
      } else if (args[0] === first && failure === 'an edit to a restored chunk') {
        const write = handle.write.bind(handle);
        t.mock.method(handle, 'write', async (data: Buffer, offset: number, length: number, position: number) => {
          const result = await write(data, offset, length, position);
          if (position >= 1024 * 1024) {
            triggered = true;
            await write(Buffer.from([2]), 0, 1, 0);
          }
          return result;
        });
      }
      return handle;
    });
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    t.mock.method(fs, 'rename', async (from: string, to: string) => {
      if (to === second) throw Object.assign(new Error('rename failed'), { code: 'EIO' });
      await rename(from, to);
    });
    const outputs = clips.map(buffer => ({ buffer, mimeType: 'video/mp4' }));
    const error = await saveLocalMedia({ modelId: 'local-h3', providerId: 'local', outputs }, first)
      .then(() => assert.fail('expected a failed save'), (error: unknown) => error);
    assert.ok(triggered && error instanceof LocalMediaSaveError);
    const stage = (await readdir(dir)).find(name => name.startsWith('.opentv-media-'));
    assert.ok(stage);
    assert.deepEqual(await readFile(join(dir, stage, '0.old')), original);
    const destination = await readFile(first);
    if (failure === 'an edit to a restored chunk') assert.equal(destination[0], 2);
    else assert.deepEqual(destination, original.subarray(0, 1024 * 1024));
    assert.match(error.message, /incomplete.*\.opentv-media-.*backups/i);
  });
}

test('a close error rolls back the batch and defers cleanup until retry', async t => {
  const dir = await fs.realpath(await mkdtemp(join(tmpdir(), 'close failure-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = join(dir, 'take.mp4'), second = join(dir, 'take-2.mp4');
  await writeFile(first, 'first');
  await writeFile(second, 'second');
  const { open } = fs;
  let failed = false;
  const fault = t.mock.method(fs, 'open', async (...args: Parameters<typeof open>) => {
    const handle = await open(...args);
    if (args[0] === second && !failed) {
      const close = handle.close.bind(handle);
      handle.close = async () => {
        await close();
        failed = true;
        throw Object.assign(new Error('delayed write failure'), { code: 'EIO' });
      };
    }
    return handle;
  });
  syncBuiltinESMExports();
  t.after(() => { fault.mock.restore(); syncBuiltinESMExports(); });
  const cleanup = t.mock.fn(async () => {});
  const outputs = clips.map(buffer => ({ buffer, mimeType: 'video/mp4' }));
  const error = await saveLocalMedia({ modelId: 'local-h3', providerId: 'local', outputs }, first, cleanup)
    .then(() => assert.fail('expected a close error'), (error: unknown) => error);
  assert.ok(failed && error instanceof LocalMediaSaveError);
  assert.equal(error.code, 'EIO');
  assert.equal(cleanup.mock.callCount(), 0);
  assert.equal(await readFile(first, 'utf8'), 'first');
  assert.equal(await readFile(second, 'utf8'), 'second');
  await error.retrySave();
  assert.deepEqual([await readFile(first), await readFile(second)], clips);
  assert.equal(cleanup.mock.callCount(), 1);
});

test('existing writable clips can be saved without creating directory entries', {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, async t => {
  const dir = await fs.realpath(await mkdtemp(join(tmpdir(), 'shared directory-')));
  t.after(async () => { await fs.chmod(dir, 0o700); await rm(dir, { recursive: true, force: true }); });
  const first = join(dir, 'take.mp4'), second = join(dir, 'take-2.mp4');
  await writeFile(first, 'first');
  await writeFile(second, 'second');
  await fs.chmod(dir, 0o555);
  const outputs = clips.map(buffer => ({ buffer, mimeType: 'video/mp4' }));
  await saveLocalMedia({ modelId: 'local-h3', providerId: 'local', outputs }, first);
  assert.deepEqual([await readFile(first), await readFile(second)], clips);
  assert.deepEqual((await readdir(dir)).sort(), ['take-2.mp4', 'take.mp4']);
});

test('a backup copied from a group-only writable video remains readable for rollback', {
  skip: process.platform === 'win32',
}, async t => {
  const dir = await fs.realpath(await mkdtemp(join(tmpdir(), 'shared backup-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = join(dir, 'take.mp4'), second = join(dir, 'take-2.mp4');
  await writeFile(first, 'original');
  // copyFile inherits mode 0060, but the collaborator owns the new copy.
  const { copyFile } = fs;
  const copy = t.mock.method(fs, 'copyFile', async (...args: Parameters<typeof copyFile>) => {
    await copyFile(...args);
    await fs.chmod(args[1], 0o060);
  });
  syncBuiltinESMExports();
  t.after(() => { copy.mock.restore(); syncBuiltinESMExports(); });
  const fault = t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (to === second) {
      assert.deepEqual(await readFile(first), clips[0]);
      throw Object.assign(new Error('rename failed'), { code: 'EIO' });
    }
    await rename(from, to);
  });
  const outputs = clips.map(buffer => ({ buffer, mimeType: 'video/mp4' }));
  const result = { modelId: 'local-h3', providerId: 'local', outputs };
  await assert.rejects(saveLocalMedia(result, first), { code: 'EIO' });
  assert.equal(await readFile(first, 'utf8'), 'original');
  fault.mock.restore();
  await saveLocalMedia(result, first);
  assert.deepEqual([await readFile(first), await readFile(second)], clips);
});

test('local saves follow filesystem path traversal and preserve link targets and modes', {
  skip: process.platform === 'win32' && 'POSIX modes and symlink traversal',
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'linked takes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const actual = join(dir, 'actual');
  const first = join(actual, 'take.mp4'), second = join(dir, 'shared.mp4');
  await mkdir(join(actual, 'nested'), { recursive: true });
  await fs.symlink(join(actual, 'nested'), join(dir, 'alias'));
  await writeFile(join(dir, 'take.mp4'), 'unrelated');
  await writeFile(first, 'first');
  await writeFile(second, 'second');
  await fs.chmod(first, 0o664);
  await fs.chmod(second, 0o640);
  const link = join(actual, 'take-2.mp4');
  await fs.symlink('../shared.mp4', link);
  const target = dir + '/alias/../take.mp4';
  const outputs = clips.map(buffer => ({ buffer, mimeType: 'video/mp4' }));
  const saved = await saveLocalMedia({ modelId: 'local-h3', providerId: 'local', outputs }, target);
  assert.deepEqual(saved.outputs.map(o => o.savedPath), [target, dir + '/alias/../take-2.mp4']);
  assert.equal(await readFile(join(dir, 'take.mp4'), 'utf8'), 'unrelated');
  assert.deepEqual(await readFile(first), clips[0]);
  assert.deepEqual(await readFile(second), clips[1]);
  assert.equal(await fs.readlink(link), '../shared.mp4');
  assert.equal((await fs.stat(first)).mode & 0o777, 0o664);
  assert.equal((await fs.stat(second)).mode & 0o777, 0o640);
});

test('a prepared relative link creates its missing target and survives rollback and retry', {
  skip: process.platform === 'win32' && 'requires unprivileged symlinks',
}, async t => {
  const dir = await fs.realpath(await mkdtemp(join(tmpdir(), 'prepared link-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const link = join(dir, 'take.mp4'), target = join(dir, 'shots', 'first.mp4');
  await mkdir(join(dir, 'shots'));
  await fs.symlink('shots/first.mp4', link);
  const outputs = clips.map(buffer => ({ buffer, mimeType: 'video/mp4' }));
  const fault = t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (to === join(dir, 'take-2.mp4')) {
      assert.deepEqual(await readFile(link), clips[0]);
      throw Object.assign(new Error('rename failed'), { code: 'EIO' });
    }
    await rename(from, to);
  });
  const error = await saveLocalMedia({ modelId: 'local-h3', providerId: 'local', outputs }, link)
    .then(() => assert.fail('expected a failed publish'), (error: unknown) => error);
  assert.ok(error instanceof LocalMediaSaveError);
  assert.equal(error.code, 'EIO');
  assert.equal(await fs.readlink(link), 'shots/first.mp4');
  await assert.rejects(fs.stat(target), { code: 'ENOENT' });
  fault.mock.restore();
  const saved = await error.retrySave();
  assert.equal(saved.outputs[0].savedPath, link);
  assert.equal(await fs.readlink(link), 'shots/first.mp4');
  assert.deepEqual(await readFile(target), clips[0]);
  assert.deepEqual(await readFile(join(dir, 'take-2.mp4')), clips[1]);
});

test('shared videos retain their owner, group and permissions after rollback and replacement', {
  skip: process.platform === 'win32' && 'POSIX ownership',
}, async t => {
  const dir = await fs.realpath(await mkdtemp(join(tmpdir(), 'shared takes-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = join(dir, 'take.mp4'), second = join(dir, 'take-2.mp4');
  await writeFile(first, 'original');
  const { uid, gid } = await fs.stat(first);
  const group = process.getgroups!().find(id => id !== gid) ?? gid;
  await fs.chown(first, uid, group);
  await fs.chmod(first, 0o664);
  const checkAccess = async () => {
    const current = await fs.stat(first);
    assert.deepEqual([current.uid, current.gid, current.mode & 0o777], [uid, group, 0o664]);
  };
  const fault = t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (to === second) {
      await checkAccess();
      throw Object.assign(new Error('rename failed'), { code: 'EIO' });
    }
    await rename(from, to);
  });
  const outputs = clips.map(buffer => ({ buffer, mimeType: 'video/mp4' }));
  const result = { modelId: 'local-h3', providerId: 'local', outputs };
  await assert.rejects(saveLocalMedia(result, first), { code: 'EIO' });
  assert.equal(await readFile(first, 'utf8'), 'original');
  await checkAccess();
  fault.mock.restore();
  await saveLocalMedia(result, first);
  assert.deepEqual(await readFile(first), clips[0]);
  await checkAccess();
});

test('a collaborator can update a writable video without permission to change ownership', async t => {
  const dir = await fs.realpath(await mkdtemp(join(tmpdir(), 'shared owner-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = join(dir, 'take.mp4'), alias = join(dir, 'shared.mp4');
  await writeFile(first, 'original');
  await fs.link(first, alias);
  // Simulate the other UID and an unprivileged writer without requiring root.
  const original = await fs.stat(first);
  const sample = await fs.open(first, 'r');
  const proto = Object.getPrototypeOf(sample);
  await sample.close();
  const { lstat } = fs, { stat } = proto;
  const owner = t.mock.method(fs, 'lstat', async (file: string) => {
    const info = await lstat(file);
    if (file === first) info.uid = original.uid + 1;
    return info;
  });
  syncBuiltinESMExports();
  t.after(() => { owner.mock.restore(); syncBuiltinESMExports(); });
  t.mock.method(proto, 'stat', async function(this: FileHandle) {
    const info = await stat.call(this);
    if (info.dev === original.dev && info.ino === original.ino) info.uid = original.uid + 1;
    return info;
  });
  const chown = t.mock.method(proto, 'chown', async () => {
    throw Object.assign(new Error('not the owner'), { code: 'EPERM' });
  });
  const outputs = clips.map(buffer => ({ buffer, mimeType: 'video/mp4' }));
  await saveLocalMedia({ modelId: 'local-h3', providerId: 'local', outputs }, first);
  assert.equal(chown.mock.callCount(), 0);
  assert.deepEqual(await readFile(alias), clips[0]);
  assert.equal((await fs.stat(first)).ino, original.ino);
});

test('a short write followed by an error restores both existing clips before retry', async t => {
  const dir = await fs.realpath(await mkdtemp(join(tmpdir(), 'partial clips-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = join(dir, 'take.mp4'), second = join(dir, 'take-2.mp4');
  await writeFile(first, 'first');
  await writeFile(second, 'the longer original second clip');
  const sample = await fs.open(second, 'r');
  const proto = Object.getPrototypeOf(sample);
  await sample.close();
  const { write } = proto;
  const fault = t.mock.method(proto, 'write', async function(this: FileHandle, data: Buffer, offset: number, length: number, position: number) {
    if (data === clips[1]) {
      if (!offset) return write.call(this, data, offset, 12, position);
      assert.deepEqual(await readFile(first), clips[0]);
      assert.deepEqual((await readFile(second)).subarray(0, 12), data.subarray(0, 12));
      throw Object.assign(new Error('write failed'), { code: 'EIO' });
    }
    return write.call(this, data, offset, length, position);
  });
  const outputs = clips.map(buffer => ({ buffer, mimeType: 'video/mp4' }));
  const error = await saveLocalMedia({ modelId: 'local-h3', providerId: 'local', outputs }, first)
    .then(() => assert.fail('expected a partial write'), (error: unknown) => error);
  assert.ok(error instanceof LocalMediaSaveError);
  assert.equal(error.code, 'EIO');
  assert.equal(await readFile(first, 'utf8'), 'first');
  assert.equal(await readFile(second, 'utf8'), 'the longer original second clip');
  fault.mock.restore();
  await error.retrySave();
  assert.deepEqual(await readFile(first), clips[0]);
  assert.deepEqual(await readFile(second), clips[1]);
});

test('an explicit access entry survives both rollback and a successful save', async t => {
  const dir = await fs.realpath(await mkdtemp(join(tmpdir(), 'shared clips-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = join(dir, 'take.mp4'), second = join(dir, 'take-2.mp4');
  await writeFile(first, 'original');
  let acl: () => string;
  if (process.platform === 'win32') {
    const sid = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }).match(/S-1-[\d-]+/)?.[0];
    assert.ok(sid);
    acl = () => execFileSync('icacls.exe', [first], { encoding: 'utf8' });
    const inherited = acl();
    execFileSync('icacls.exe', [first, '/grant:r', '*' + sid + ':(M)']);
    assert.notEqual(acl(), inherited);
  } else if (process.platform === 'darwin') {
    const user = execFileSync('id', ['-un'], { encoding: 'utf8' }).trim();
    execFileSync('chmod', ['+a', 'user:' + user + ' allow read,write', first]);
    acl = () => execFileSync('ls', ['-le', first], { encoding: 'utf8' }).split('\n').slice(1).join('\n');
    assert.match(acl(), /allow/);
  } else if (process.platform === 'linux') {
    const collaborator = (await fs.stat(first)).uid === 65432 ? '65431' : '65432';
    const setup = spawnSync('setfacl', ['-m', 'u:' + collaborator + ':rw', first], { encoding: 'utf8' });
    if ((setup.error as NodeJS.ErrnoException)?.code === 'ENOENT' || /not supported/i.test(setup.stderr)) {
      return t.skip('requires setfacl and an ACL-capable filesystem');
    }
    assert.equal(setup.status, 0, setup.stderr);
    acl = () => execFileSync('getfacl', ['-cpn', first], { encoding: 'utf8' });
    assert.ok(acl().includes('user:' + collaborator + ':rw-'));
  } else {
    return t.skip('no ACL fixture for this platform');
  }
  const original = acl();
  const fault = t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (to === second) {
      assert.deepEqual(await readFile(first), clips[0]);
      throw Object.assign(new Error('rename failed'), { code: 'EIO' });
    }
    await rename(from, to);
  });
  const result = { modelId: 'local-h3', providerId: 'local', outputs: clips.map(buffer => ({ buffer, mimeType: 'video/mp4' })) };
  await assert.rejects(saveLocalMedia(result, first), { code: 'EIO' });
  assert.equal(await readFile(first, 'utf8'), 'original');
  assert.equal(acl(), original);
  fault.mock.restore();
  await saveLocalMedia(result, first);
  assert.deepEqual(await readFile(first), clips[0]);
  assert.equal(acl(), original);
});

test('a later publish failure restores existing videos and retries a locked new clip on Windows', async t => {
  const dir = await fs.realpath(await mkdtemp(join(tmpdir(), 'local rollback-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const paths = ['take.mp4', 'take-2.mp4', 'take-3.mp4'].map(file => join(dir, file));
  await writeFile(paths[0], 'first');
  const outputs = [...clips, clips[0]].map(buffer => ({ buffer, mimeType: 'video/mp4' }));
  t.mock.property(process, 'platform', 'win32');
  let rollbackAttempts = 0;
  const fault = t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (from === paths[1] && ++rollbackAttempts === 1) {
      throw Object.assign(new Error('sharing violation'), { code: 'EBUSY' });
    }
    if (to === paths[2]) {
      assert.deepEqual(await readFile(paths[0]), clips[0]);
      assert.deepEqual(await readFile(paths[1]), clips[1]);
      throw Object.assign(new Error('rename failed'), { code: 'EIO' });
    }
    await rename(from, to);
  });
  const cleanup = t.mock.fn(async () => {
    for (const [i, file] of paths.entries()) assert.deepEqual(await readFile(file), outputs[i].buffer);
  });
  const error = await saveLocalMedia({ modelId: 'local-h3', providerId: 'local', outputs }, paths[0], cleanup)
    .then(() => assert.fail('expected a failed publish'), (error: unknown) => error);
  assert.ok(error instanceof LocalMediaSaveError);
  assert.equal(error.code, 'EIO');
  assert.equal(rollbackAttempts, 2);
  assert.equal(cleanup.mock.callCount(), 0);
  assert.equal(await readFile(paths[0], 'utf8'), 'first');
  assert.deepEqual(await readdir(dir), ['take.mp4']);
  fault.mock.restore();
  await error.retrySave();
  assert.equal(cleanup.mock.callCount(), 1);
});

test('a short write does not roll back an edit to the unwritten tail', async t => {
  const dir = await fs.realpath(await mkdtemp(join(tmpdir(), 'partial edit-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = join(dir, 'take.mp4');
  const original = Buffer.alloc(70_000, 1);
  await writeFile(first, original);
  const sample = await fs.open(first, 'r');
  const proto = Object.getPrototypeOf(sample);
  await sample.close();
  const { write } = proto;
  t.mock.method(proto, 'write', async function(this: FileHandle, data: Buffer, offset: number, length: number, position: number) {
    if (data !== clips[0]) return write.call(this, data, offset, length, position);
    if (!offset) return write.call(this, data, offset, 12, position);
    await write.call(this, Buffer.from([2]), 0, 1, original.length - 1);
    throw Object.assign(new Error('write failed'), { code: 'EIO' });
  });
  const outputs = clips.map(buffer => ({ buffer, mimeType: 'video/mp4' }));
  await assert.rejects(saveLocalMedia({ modelId: 'local-h3', providerId: 'local', outputs }, first), /backups/);
  const edited = Buffer.from(original);
  clips[0].copy(edited, 0, 0, 12);
  edited[edited.length - 1] = 2;
  assert.deepEqual(await readFile(first), edited);
  const stage = (await readdir(dir)).find(name => name.startsWith('.opentv-media-'));
  assert.ok(stage);
  assert.deepEqual(await readFile(join(dir, stage, '0.old')), original);
});

test('rollback preserves an append between truncation and the final metadata check', async t => {
  const dir = await fs.realpath(await mkdtemp(join(tmpdir(), 'local append-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = join(dir, 'take.mp4'), second = join(dir, 'take-2.mp4');
  await writeFile(first, 'original');
  const sample = await fs.open(first, 'r');
  const proto = Object.getPrototypeOf(sample);
  await sample.close();
  const { truncate } = proto;
  t.mock.method(proto, 'truncate', async function(this: FileHandle, size: number) {
    await truncate.call(this, size);
    if (size === clips[0].length) await fs.appendFile(first, 'extra');
  });
  t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (to === second) throw Object.assign(new Error('rename failed'), { code: 'EIO' });
    await rename(from, to);
  });
  const outputs = clips.map(buffer => ({ buffer, mimeType: 'video/mp4' }));
  const cleanup = t.mock.fn(async () => {});
  const error = await saveLocalMedia({ modelId: 'local-h3', providerId: 'local', outputs }, first, cleanup)
    .then(() => assert.fail('expected the second save to fail'), (error: unknown) => error);
  assert.equal(cleanup.mock.callCount(), 0);
  assert.deepEqual(await readFile(first), Buffer.concat([clips[0], Buffer.from('extra')]));
  assert.ok(error instanceof LocalMediaSaveError);
  assert.equal(error.code, 'EIO');
  assert.match(error.message, /backups/);
  const stage = (await readdir(dir)).find(name => name.startsWith('.opentv-media-'));
  assert.ok(stage);
  assert.equal(await readFile(join(dir, stage, '0.old'), 'utf8'), 'original');
});

for (const code of ['EBUSY', 'EACCES', 'EPERM']) {
  test('rollback retries a temporary Windows lock while verifying a new clip: ' + code, async t => {
    const dir = await fs.realpath(await mkdtemp(join(tmpdir(), 'locked clip-')));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const first = join(dir, 'take.mp4'), second = join(dir, 'take-2.mp4');
    const open = fs.open;
    let checks = 0, moves = 0;
    const locked = () => Object.assign(new Error('sharing violation'), { code });
    t.mock.property(process, 'platform', 'win32');
    t.mock.method(fs, 'open', async (...args: Parameters<typeof open>) => {
      if (args[0] === first && ++checks <= 3) throw locked();
      return open(...args);
    });
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    t.mock.method(fs, 'rename', async (from: string, to: string) => {
      if (to === second) throw Object.assign(new Error('rename failed'), { code: 'EIO' });
      if (from === first && ++moves === 1) throw locked();
      await rename(from, to);
    });
    const outputs = clips.map(buffer => ({ buffer, mimeType: 'video/mp4' }));
    const cleanup = t.mock.fn(async () => {});
    const error = await saveLocalMedia({ modelId: 'local-h3', providerId: 'local', outputs }, first, cleanup)
      .then(() => assert.fail('expected the second save to fail'), (error: unknown) => error);
    assert.ok(error instanceof LocalMediaSaveError);
    assert.equal(error.code, 'EIO');
    assert.equal(checks, 5);
    assert.equal(moves, 2);
    assert.deepEqual(await readdir(dir), []);
    assert.equal(cleanup.mock.callCount(), 0);
  });
}

test('rollback rechecks a new clip edited without changing its size or mtime during a rename retry', async t => {
  const dir = await fs.realpath(await mkdtemp(join(tmpdir(), 'local edit-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = join(dir, 'take.mp4'), second = join(dir, 'take-2.mp4');
  const edited = Buffer.from(clips[0]);
  edited[edited.length - 1] ^= 1;
  // Pin the staged timestamp to a whole second so utimes can restore it exactly.
  const stamp = 1700000000;
  const write = fs.writeFile;
  t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof write>) => {
    await write(...args);
    if (typeof args[0] === 'string') await fs.utimes(args[0], stamp, stamp);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  t.mock.property(process, 'platform', 'win32');
  let attempts = 0;
  let sameTime = false;
  t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (to === second) throw Object.assign(new Error('rename failed'), { code: 'EIO' });
    if (from === first && ++attempts === 1) {
      const before = await fs.stat(first);
      await write(first, edited);
      await fs.utimes(first, stamp, stamp);
      sameTime = (await fs.stat(first)).mtimeMs === before.mtimeMs;
      throw Object.assign(new Error('sharing violation'), { code: 'EBUSY' });
    }
    await rename(from, to);
  });
  const outputs = clips.map(buffer => ({ buffer, mimeType: 'video/mp4' }));
  const cleanup = t.mock.fn(async () => {});
  await assert.rejects(saveLocalMedia({ modelId: 'local-h3', providerId: 'local', outputs }, first, cleanup), { code: 'EIO' });
  assert.equal(cleanup.mock.callCount(), 0);
  assert.ok(sameTime);
  assert.deepEqual(await readFile(first), edited);
  assert.equal(attempts, 1);
});

test('rollback preserves a newer edit and retains the original if it cannot restore it', async t => {
  const dir = await fs.realpath(await mkdtemp(join(tmpdir(), 'local edit-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = join(dir, 'take.mp4'), second = join(dir, 'take-2.mp4');
  await writeFile(first, 'original');
  const outputs = clips.map(buffer => ({ buffer, mimeType: 'video/mp4' }));
  t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (to === second) {
      await writeFile(first, 'another edit');
      throw Object.assign(new Error('rename failed'), { code: 'EIO' });
    }
    await rename(from, to);
  });
  const cleanup = t.mock.fn(async () => {});
  await assert.rejects(saveLocalMedia({ modelId: 'local-h3', providerId: 'local', outputs }, first, cleanup), /backups/);
  assert.equal(cleanup.mock.callCount(), 0);
  assert.equal(await readFile(first, 'utf8'), 'another edit');
  const stage = (await readdir(dir)).find(name => name.startsWith('.opentv-media-'));
  assert.ok(stage);
  assert.equal(await readFile(join(dir, stage, '0.old'), 'utf8'), 'original');
});
