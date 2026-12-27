import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { localDiagnostics } from '../server/providers/local-diagnostics.ts';
import { ProviderService } from '../server/providers/store.ts';
import { makeValidJpeg, makeValidPng } from './fixtures/media.ts';
import { isolateLocalWorkflows } from './helpers/local-workflows.ts';

for (const engine of ['sglang', 'tela'] as const) {
  test(engine + ' checks the entire image batch before replacing any saved frames', async t => {
    isolateLocalWorkflows(t);
    const dir = await mkdtemp(join(tmpdir(), 'local-still-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const saveToPath = join(dir, 'frame.png');
    const second = join(dir, 'frame-2.png');
    const previous = makeValidPng(255, 0, 0);
    await writeFile(saveToPath, previous);
    await writeFile(second, previous);
    const first = makeValidPng(0, 255, 0);
    const encoded = { b64_json: first.toString('base64') };
    let data: unknown = [];
    let download: Buffer = Buffer.from('\uFEFF <!-- proxy --> <!-- gateway --> <!DOCTYPE html><html>private-detail</html>');
    const server = createServer((req, res) => {
      req.resume();
      if (req.url === '/frame.png') return res.writeHead(200, { 'Content-Type': 'image/png' }).end(download);
      if (req.method === 'POST' && req.url === '/v1/images/generations') {
        return res.end(data === null ? '<html>private-detail</html>' : JSON.stringify({ data }));
      }
      res.end(JSON.stringify({ data: [] }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.close(); server.closeAllConnections(); });
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const service = new ProviderService(join(dir, 'config.json'));
    const providerId = 'local-minimax-h3';
    await service.upsertProvider({ id: providerId, kind: 'local-video', name: 'Local', enabled: true,
      notes: 'engine=' + engine, baseUrl: 'http://127.0.0.1:' + address.port });
    const run = () => service.generateImage({
      providerId, requiredProviderId: providerId, model: 'local/minimax-h3-image', prompt: 'rain', saveToPath,
    });

    const url = { url: '/frame.png' };
    const document = { b64_json: Buffer.from(' [{"error":"private-detail"}]').toString('base64') };
    for (const batch of [null, [encoded, url], [document], [encoded, { b64_json: '  ' }], [null, encoded], [{}, encoded]]) {
      data = batch;
      await assert.rejects(run(), error => {
        assert.ok(error instanceof Error);
        assert.doesNotMatch(error.message, /private-detail/);
        assert.equal(localDiagnostics(engine, error, true).local_failure_source, 'output');
        return 'code' in error && error.code === 'LOCAL_OUTPUT_INVALID';
      });
      assert.deepEqual(await readFile(saveToPath), previous);
      assert.deepEqual(await readFile(second), previous);
    }
    data = [encoded, url];
    download = Buffer.alloc(0);
    await assert.rejects(run(), { code: 'LOCAL_OUTPUT_INVALID' });
    assert.deepEqual(await readFile(saveToPath), previous);
    assert.deepEqual(await readFile(second), previous);
    download = makeValidPng(0, 0, 255);
    await run();
    assert.deepEqual(await readFile(saveToPath), first);
    assert.deepEqual(await readFile(second), download);

    // The caller can reuse these paths as video frames even if the backend returned JPEGs.
    const jpeg = makeValidJpeg(1);
    data = [{ b64_json: jpeg.toString('base64') }, url];
    download = makeValidJpeg(2);
    const result = await run();
    assert.deepEqual(result.outputs.map(output => output.mimeType), ['image/jpeg', 'image/jpeg']);
    assert.deepEqual(await readFile(saveToPath), jpeg);
    assert.deepEqual(await readFile(second), download);
  });
}
