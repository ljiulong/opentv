import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { LocalH3DoctorReport, ProviderConfig } from '../shared/types.ts';
import {
  detectLocalVideoEngine,
  generateLocalImage,
  generateLocalVideo,
  isTelaEndpointUrl,
  listLocalVideoModels,
  pickTelaCheckpointId,
  testLocalVideoConnection,
} from '../server/providers/local-video.ts';
import { createServer } from './fixtures/server.ts';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const SYNTHETIC_MP4 = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31,
]);

const SYNTHETIC_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

describe('Local MiniMax H3 BYO Tela Server Suite', () => {
  const tempDirs: string[] = [];
  const servers: http.Server[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  async function startMockServer(
    handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
  ): Promise<{ server: http.Server; baseUrl: string }> {
    const server = http.createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
  }

  after(async () => {
    for (const s of servers) {
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    for (const dir of tempDirs) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('stopping a queued Tela render removes only the accepted job before the first poll', async () => {
    const controller = new AbortController();
    const queue = new Set(['other']);
    const calls: string[] = [];
    const { baseUrl } = await startMockServer((req, res) => {
      if (req.url === '/tela/v1/models') return res.end('{"data":[]}');
      calls.push(req.method + ' ' + req.url);
      if (req.method === 'POST') {
        queue.add('my job');
        return res.writeHead(202).end('{"id":"my job","status":"queued"}');
      }
      if (req.method === 'DELETE' && req.headers.authorization === 'Bearer fixture') {
        queue.delete(decodeURIComponent(req.url?.split('/').at(-1) ?? ''));
        return res.writeHead(204).end();
      }
      res.writeHead(404).end();
    });
    await assert.rejects(generateLocalVideo({
      baseUrl: baseUrl + '/tela/v1', notes: 'engine=tela', apiKey: 'fixture', prompt: 'test',
      model: 'local-h3', signal: controller.signal,
      onProgress(message) { if (message.startsWith('Tela rendering')) controller.abort(); },
    }), /cancel|abort/i);
    assert.deepEqual([...queue], ['other']);
    assert.deepEqual(calls, ['POST /tela/v1/videos', 'DELETE /tela/v1/videos/my%20job']);
  });

  it('stopping at acceptance cancels an ID-only Tela job but leaves direct output alone', async t => {
    const calls: string[] = [];
    let controller: AbortController;
    let job: { id: string; url?: string };
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      if (path === '/v1/models') return Response.json({ data: [] });
      calls.push(init.method + ' ' + path);
      if (init.method === 'POST') {
        controller.abort();
        return Response.json(job);
      }
      return new Response(null, { status: 409 });
    });
    for (job of [{ id: 'queued' }, { id: 'done', url: '/clip.mp4' }]) {
      controller = new AbortController();
      await assert.rejects(generateLocalVideo({
        notes: 'engine=tela', model: 'local-h3', prompt: 'test', signal: controller.signal,
      }), { name: 'AbortError' });
    }
    assert.deepEqual(calls, ['POST /v1/videos', 'DELETE /v1/videos/queued', 'POST /v1/videos']);
  });

  it('an aborted Tela poll keeps its error even when cancellation fails', async t => {
    const controller = new AbortController();
    const reason = new Error('stopped during poll');
    const calls: string[] = [];
    let cleanup: RequestInit | undefined;
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      if (path === '/v1/models') return Response.json({ data: [] });
      calls.push(init.method + ' ' + path);
      if (init.method === 'POST') return Response.json({ id: 'mine', status: 'in_progress' });
      if (init.method === 'GET') {
        controller.abort(reason);
        init.signal?.throwIfAborted();
      }
      cleanup = init;
      throw new Error('server unavailable');
    });
    await assert.rejects(generateLocalVideo({
      notes: 'engine=tela', model: 'local-h3', prompt: 'test', signal: controller.signal,
    }), error => error === reason);
    assert.deepEqual(calls, ['POST /v1/videos', 'GET /v1/videos/mine', 'DELETE /v1/videos/mine']);
    assert.equal(cleanup?.signal?.aborted, false);
    assert.equal(cleanup?.redirect, 'error');
  });

  for (const outcome of ['poll timeout', 'queued', 'completed', 'failed']) {
    it('handles the final Tela poll at the deadline: ' + outcome, async t => {
      const calls: string[] = [];
      const poll = new AbortController();
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      t.mock.method(AbortSignal, 'timeout', (ms: number) => ms === 15_000 ? poll.signal : timeout(ms));
      let now = Date.now();
      t.mock.method(Date, 'now', () => now);
      t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
        const path = new URL(url).pathname;
        if (path === '/v1/models') return Response.json({ data: [] });
        calls.push(init.method + ' ' + path);
        if (init.method === 'POST') return Response.json({ id: 'mine', status: 'queued' });
        if (init.method === 'DELETE') return new Response(null, { status: 204 });
        if (path.endsWith('/content')) return new Response(new Uint8Array(SYNTHETIC_MP4));
        if (outcome === 'poll timeout') {
          poll.abort(new DOMException('Poll timed out', 'TimeoutError'));
          init.signal?.throwIfAborted();
        }
        now += 15 * 60_000;
        return Response.json({ status: outcome });
      });
      const render = generateLocalVideo({ notes: 'engine=tela', model: 'local-h3', prompt: 'test' });
      if (outcome === 'completed') assert.deepEqual((await render).outputs[0].buffer, SYNTHETIC_MP4);
      else if (outcome === 'poll timeout') await assert.rejects(render, { name: 'TimeoutError' });
      else await assert.rejects(render, outcome === 'failed' ? /job failed/ : /job mine timed out/);
      const expected = ['POST /v1/videos', 'GET /v1/videos/mine'];
      if (outcome === 'completed') expected.push('GET /v1/videos/mine/content');
      if (outcome !== 'failed') expected.push('DELETE /v1/videos/mine');
      assert.deepEqual(calls, expected);
    });
  }

  for (const completed of [false, true]) {
    it('does not cancel Tela jobs on ' + (completed ? 'an interrupted download' : 'a poll error'), async t => {
      const controller = new AbortController();
      const calls: string[] = [];
      t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
        const path = new URL(url).pathname;
        if (path === '/v1/models') return Response.json({ data: [] });
        calls.push(init.method + ' ' + path);
        if (init.method === 'POST') return Response.json({ id: 'job', status: completed ? 'completed' : 'queued' });
        if (completed) controller.abort();
        init.signal?.throwIfAborted();
        return new Response(null, { status: 503 });
      });
      await assert.rejects(generateLocalVideo({
        notes: 'engine=tela', model: 'local-h3', prompt: 'test', signal: controller.signal,
      }), completed ? /abort/i : /poll failed/i);
      controller.abort();
      assert.deepEqual(calls, ['POST /v1/videos', 'GET /v1/videos/job' + (completed ? '/content' : '')]);
    });
  }

  it('auto-detects, connects, and renders video & image via BYO tela serve HTTP endpoints', async () => {
    assert.equal(isTelaEndpointUrl('http://127.0.0.1:8765'), true);
    assert.equal(isTelaEndpointUrl('http://192.168.1.42:8765/v1'), true);
    assert.equal(isTelaEndpointUrl('http://127.0.0.1:8188'), false);
    assert.equal(detectLocalVideoEngine({ baseUrl: 'http://127.0.0.1:8765' }), 'tela');
    assert.equal(detectLocalVideoEngine({ baseUrl: 'http://192.168.1.42:9000', notes: 'engine=tela' }), 'tela');

    const telaModels = listLocalVideoModels({
      id: 'local-minimax-h3',
      kind: 'local-video',
      name: 'Tela',
      enabled: true,
      baseUrl: 'http://127.0.0.1:8765',
      notes: 'engine=tela',
    });
    assert.ok(telaModels.some((m) => m.id === 'local/minimax-h3-ref2va' && m.name.includes('Tela')));

    const checkpoints = [
      'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
      'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
      'minimax_h3_image_pruned_int8_convrot.safetensors',
    ];
    assert.equal(pickTelaCheckpointId(checkpoints, 'local/minimax-h3-ref2va', 'video'), checkpoints[1]);
    assert.equal(pickTelaCheckpointId(checkpoints, 'local/minimax-h3-fl2va', 'video'), checkpoints[0]);
    assert.equal(pickTelaCheckpointId(checkpoints, 'local/minimax-h3-image', 'image'), checkpoints[2]);
    assert.equal(pickTelaCheckpointId([], 'local/minimax-h3-fl2va', 'video'), undefined);
    assert.equal(
      pickTelaCheckpointId(checkpoints, 'ideogram_4.6_int8_convrot.safetensors', 'image'),
      'ideogram_4.6_int8_convrot.safetensors',
    );

    const API_KEY = 'tela-secret-key';
    const captured: {
      videoPayload: Record<string, unknown> | null;
      imagePath: string;
      imagePayload: Record<string, unknown> | null;
    } = { videoPayload: null, imagePath: '', imagePayload: null };
    let pollCount = 0;
    let deletedJobId = '';

    const { baseUrl } = await startMockServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', version: '0.5.24', gpu: 'NVIDIA GeForce RTX 4090' }));
        return;
      }

      if (req.headers.authorization !== `Bearer ${API_KEY}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: checkpoints.map((id) => ({ id, object: 'model' })) }));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/v1/videos') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          captured.videoPayload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
          pollCount = 0;
          res.writeHead(202, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 'vid_tela_01', object: 'video', status: 'queued', progress: 0 }));
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/v1/videos/vid_tela_01') {
        pollCount += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (pollCount === 1) {
          res.end(JSON.stringify({ id: 'vid_tela_01', status: 'running', progress: 50 }));
        } else {
          res.end(JSON.stringify({ id: 'vid_tela_01', status: 'completed', progress: 100 }));
        }
        return;
      }

      if (req.method === 'GET' && url.pathname === '/v1/videos/vid_tela_01/content') {
        res.writeHead(200, { 'Content-Type': 'video/mp4' });
        res.end(SYNTHETIC_MP4);
        return;
      }

      if (req.method === 'DELETE' && url.pathname === '/v1/videos/vid_tela_01') {
        deletedJobId = 'vid_tela_01';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ deleted: true }));
        return;
      }

      if (req.method === 'POST' && (url.pathname === '/v1/images/generations' || url.pathname === '/v1/images/edits')) {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          captured.imagePath = url.pathname;
          captured.imagePayload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ b64_json: SYNTHETIC_PNG.toString('base64') }] }));
        });
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const unauthTest = await testLocalVideoConnection({
      id: 'local-minimax-h3', kind: 'local-video', name: 'Tela', enabled: true, baseUrl, notes: 'engine=tela',
    });
    assert.equal(unauthTest.ok, false);
    assert.match(unauthTest.message, /API key/i);

    const authTest = await testLocalVideoConnection({
      id: 'local-minimax-h3', kind: 'local-video', name: 'Tela', enabled: true, baseUrl, apiKey: API_KEY, notes: 'engine=tela',
    });
    assert.equal(authTest.ok, true);
    assert.match(authTest.message, /v0\.5\.24/);
    assert.match(authTest.message, /RTX 4090/);
    assert.equal(authTest.modelCount, 3);

    const progressLog: string[] = [];
    const videoRes = await generateLocalVideo({
      baseUrl,
      apiKey: API_KEY,
      notes: 'engine=tela',
      model: 'local/minimax-h3-ref2va',
      prompt: 'Combine <Picture 1> and <Picture 2> in a rainy neon street',
      referenceImages: [SYNTHETIC_PNG, SYNTHETIC_PNG],
      duration: 4,
      aspectRatio: '16:9',
      resolution: '720p',
      seed: 42,
      onProgress: (msg) => {
        progressLog.push(msg);
      },
    });
    assert.equal(videoRes.outputs.length, 1);
    assert.deepEqual(videoRes.outputs[0].buffer, SYNTHETIC_MP4);
    assert.equal(captured.videoPayload?.model, checkpoints[1]);
    // tela requires both dimensions to be multiples of 32 (720 -> 736).
    assert.equal(captured.videoPayload?.size, '1280x736');
    assert.equal(Array.isArray(captured.videoPayload?.refs) ? captured.videoPayload.refs.length : 0, 2);
    assert.equal(deletedJobId, 'vid_tela_01');
    assert.ok(progressLog.some((line) => line.includes('50%')));

    const t2iRes = await generateLocalImage({
      baseUrl,
      apiKey: API_KEY,
      notes: 'engine=tela',
      model: 'local/minimax-h3-image',
      prompt: 'Editorial portrait',
      aspectRatio: '1:1',
      resolution: '720p',
    });
    assert.equal(captured.imagePath, '/v1/images/generations');
    assert.equal(captured.imagePayload?.model, checkpoints[2]);
    assert.equal(captured.imagePayload?.size, '736x736');
    assert.deepEqual(t2iRes.outputs[0].buffer, SYNTHETIC_PNG);

    const editRes = await generateLocalImage({
      baseUrl,
      apiKey: API_KEY,
      notes: 'engine=tela',
      model: 'local/minimax-h3-image',
      prompt: 'Change jacket to black leather',
      referenceImages: [SYNTHETIC_PNG],
      aspectRatio: '4:5',
      resolution: '720p',
    });
    assert.equal(captured.imagePath, '/v1/images/edits');
    assert.equal(captured.imagePayload?.size, '736x896');
    assert.equal(typeof captured.imagePayload?.image, 'string');
    assert.deepEqual(editRes.outputs[0].buffer, SYNTHETIC_PNG);

    const regDir = await makeTempDir('h3-tela-reg-');
    const cfgPath = path.join(regDir, 'config.json');
    const { stdout: regOut } = await execFileAsync(process.execPath, [
      path.join(REPO_ROOT, 'scripts/local-h3/register-h3.mjs'),
      '--engine', 'tela',
      '--base-url', baseUrl,
      '--api-key', API_KEY,
      '--config', cfgPath,
      '--json',
    ]);
    assert.ok(!regOut.includes(API_KEY), 'API key must not leak in --json output');
    const savedCfg = JSON.parse(await readFile(cfgPath, 'utf8')) as { providers: ProviderConfig[] };
    const savedLocal = savedCfg.providers.find((p) => p.id === 'local-minimax-h3');
    assert.equal(savedLocal?.baseUrl, baseUrl);
    assert.equal(savedLocal?.apiKey, API_KEY);
    assert.equal(savedLocal?.notes, 'engine=tela');

    const srv = await createServer();
    try {
      const badUrlRes = await srv.app.request('/api/local-h3/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ engine: 'tela', baseUrl: 'ftp://127.0.0.1:8765', verify: true }),
      });
      assert.equal(badUrlRes.status, 400);

      const badKeyRes = await srv.app.request('/api/local-h3/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ engine: 'tela', baseUrl, apiKey: 'wrong', verify: true }),
      });
      assert.equal(badKeyRes.status, 400);

      const okRes = await srv.app.request('/api/local-h3/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ engine: 'tela', baseUrl, apiKey: API_KEY, verify: true }),
      });
      assert.equal(okRes.status, 200);
      const okBody = (await okRes.json()) as { provider: ProviderConfig };
      assert.equal(okBody.provider.baseUrl, baseUrl);
      assert.equal(okBody.provider.notes, 'engine=tela');
    } finally {
      await srv.close();
    }

    const preload = path.join(regDir, 'tela-doctor.mjs');
    await writeFile(
      preload,
      `
        import os from 'node:os';
        import child from 'node:child_process';
        import { syncBuiltinESMExports } from 'node:module';
        os.platform = () => 'linux';
        os.arch = () => 'x64';
        os.totalmem = () => 32 * 1024 ** 3;
        child.execFileSync = (cmd) => cmd === 'nvidia-smi' ? 'NVIDIA GeForce RTX 4090, 24576, 8.9\\n' : '';
        syncBuiltinESMExports();
        globalThis.fetch = async (url) => {
          const u = String(url);
          if (u === 'http://127.0.0.1:8765/health') {
            return { ok: true, status: 200, json: async () => ({ status: 'ok', version: '0.5.24', gpu: 'RTX 4090' }) };
          }
          if (u === 'http://127.0.0.1:8765/v1/models') {
            return { ok: true, status: 200, json: async () => ({ data: [{ id: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors' }] }) };
          }
          return { ok: false, status: 0, json: async () => null };
        };
      `,
    );
    const { stdout: docOut } = await execFileAsync(
      process.execPath,
      ['--import', pathToFileURL(preload).href, path.join(REPO_ROOT, 'scripts/local-h3/doctor-h3.mjs'), '--json', '--install-dir', regDir],
    );
    const docReport = JSON.parse(docOut) as LocalH3DoctorReport;
    assert.equal(docReport.canRunLocally, true);
    assert.equal(docReport.recommendedEngine, 'tela');
    assert.equal(docReport.recommendationCode, 'nvidia_tela_running');
    assert.equal(docReport.activeEngine, 'tela');
    assert.equal(docReport.activeEndpoint, 'http://127.0.0.1:8765');
    const telaSvc = docReport.services.find((s) => s.engine === 'tela');
    assert.equal(telaSvc?.running, true);
    assert.match(telaSvc?.detail || '', /v0\.5\.24/);
  });
});
