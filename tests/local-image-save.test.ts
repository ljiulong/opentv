import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ProviderService } from '../server/providers/store.ts';
import { LocalMediaSaveError } from '../server/providers/local-media-save.ts';
import { makeValidPng } from './fixtures/media.ts';
import { isolateLocalWorkflows } from './helpers/local-workflows.ts';

const original = makeValidPng(255, 0, 0);
const frames = [makeValidPng(0, 255, 0), makeValidPng(0, 0, 255)];

async function fixture(t: TestContext, engine: 'tela' | 'sglang') {
  isolateLocalWorkflows(t);
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'local frames-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = join(dir, 'frame.png'), second = join(dir, 'frame-2.png');
  await writeFile(first, original);
  const requests: string[] = [];
  const server = createServer((req, res) => {
    req.resume();
    if (req.method === 'POST' && req.url === '/v1/images/generations') {
      requests.push('generate');
      return res.end(JSON.stringify({ data: [{ b64_json: frames[0].toString('base64') }, { url: '/second' }] }));
    }
    if (req.url === '/second') {
      requests.push('download');
      return res.writeHead(200, { 'Content-Type': 'image/png' }).end(frames[1]);
    }
    res.end(JSON.stringify({ data: [] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const providerId = 'local-minimax-h3';
  const service = new ProviderService(join(dir, 'config.json'));
  await service.upsertProvider({ id: providerId, kind: 'local-video', name: 'Local', enabled: true,
    notes: 'engine=' + engine, baseUrl: 'http://127.0.0.1:' + address.port });
  const save = () => service.generateImage({
    providerId, requiredProviderId: providerId, model: 'local/minimax-h3-image', prompt: 'rain', saveToPath: first,
  }).then(() => assert.fail('expected a failed save'), (error: unknown) => error);
  return { dir, first, second, requests, save };
}

for (const engine of ['tela', 'sglang'] as const) {
  test(engine + ' preserves a frame on a directory conflict and retries without regenerating', async t => {
    const { dir, first, second, requests, save } = await fixture(t, engine);
    await mkdir(second);
    await writeFile(join(second, 'keep'), 'untouched');
    const error = await save();
    assert.deepEqual(await readFile(first), original);
    assert.equal(await readFile(join(second, 'keep'), 'utf8'), 'untouched');
    assert.ok(error instanceof LocalMediaSaveError);
    assert.equal(error.code, 'EISDIR');
    await assert.rejects(error.retrySave(), { code: 'EISDIR' });
    assert.deepEqual(await readFile(first), original);
    await rename(second, join(dir, 'kept'));
    const [result, repeated] = await Promise.all([error.retrySave(), error.retrySave()]);
    assert.equal(result, repeated);
    assert.deepEqual(result.outputs.map(output => output.savedPath), [first, second]);
    assert.equal(result.imageEdited, false);
    assert.deepEqual(result.outputs.map(output => output.buffer), frames);
    assert.deepEqual([await readFile(first), await readFile(second)], frames);
    assert.deepEqual(requests, ['generate', 'download']);
  });
}

for (const edited of ['first frame', 'unwritten tail', 'neither'] as const) {
  test('a partial second image write preserves existing work when editing ' + edited, async t => {
    const { dir, first, second, requests, save } = await fixture(t, 'sglang');
    const edit = makeValidPng(80, 100, 120);
    const secondAfter = Buffer.from(original);
    await writeFile(second, original);
    const sample = await open(second, 'r');
    const proto = Object.getPrototypeOf(sample);
    await sample.close();
    const { write } = proto;
    let published = false;
    const fault = t.mock.method(proto, 'write', async function(this: FileHandle, data: Buffer, offset: number, length: number, position: number) {
      if (data.equals(frames[1])) {
        if (!offset) return write.call(this, data, offset, data.length - 8, position);
        assert.deepEqual(await readFile(first), frames[0]);
        assert.notDeepEqual(await readFile(second), original);
        published = true;
        if (edited === 'first frame') await writeFile(first, edit);
        if (edited === 'unwritten tail') {
          frames[1].copy(secondAfter, 0, 0, offset);
          secondAfter[original.length - 1] ^= 1;
          await write.call(this, secondAfter, original.length - 1, 1, original.length - 1);
        }
        throw Object.assign(new Error('write failed'), { code: 'EIO' });
      }
      return write.call(this, data, offset, length, position);
    });
    const error = await save();
    fault.mock.restore();
    assert.ok(published);
    assert.ok(error instanceof LocalMediaSaveError);
    assert.deepEqual(await readFile(first), edited === 'first frame' ? edit : original);
    assert.deepEqual(await readFile(second), secondAfter);
    const stage = (await readdir(dir)).find(name => name.startsWith('.opentv-media-'));
    if (edited !== 'neither') {
      assert.ok(stage);
      assert.match(error.message, /incomplete.*\.opentv-media-.*backups/);
      const backup = edited === 'first frame' ? '0.old' : '1.old';
      assert.deepEqual(await readFile(join(dir, stage, backup)), original);
    } else {
      assert.equal(error.code, 'EIO');
      assert.equal(stage, undefined);
      await error.retrySave();
      assert.deepEqual([await readFile(first), await readFile(second)], frames);
    }
    assert.deepEqual(requests, ['generate', 'download']);
  });
}
