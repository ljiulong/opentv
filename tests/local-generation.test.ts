import { VALID_MP4_BUFFER } from './fixtures/media.ts';
import { operationFailure } from '../server/workflows/http-jobs.ts';
import { formatUserError } from '../web/src/utils/errorDisplay.ts';
import { localDiagnostics } from '../server/providers/local-diagnostics.ts';
import { generateLocalVideo, testLocalVideoConnection } from '../server/providers/local-video.ts';
import { getLocalH3LaunchStatus, startLocalH3 } from '../server/providers/h3-install.ts';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, beforeEach, type TestContext } from 'node:test';
import { isolateLocalWorkflows } from './helpers/local-workflows.ts';
import { createWorkflowProviderAdapter, ProviderService } from '../server/providers/store.ts';
import type { CanvasNode } from '../shared/types.ts';
import { listLocalVideoModels } from '../server/providers/local-video.ts';
import { GenerationTrace } from '../server/generation-tracking.ts';
import { OpenTvTracker } from '../server/tracking.ts';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { makeValidJpeg, makeValidPng } from './fixtures/media.ts';

beforeEach(t => { if ('mock' in t) isolateLocalWorkflows(t); });

async function fixture(t: TestContext, engine: string, enabled = true) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'local generation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = path.join(root, 'config.json');
  const provider = { id: 'local-minimax-h3', kind: 'local-video' as const, enabled,
    name: 'fixture', baseUrl: 'http://localhost:8188', notes: 'engine=' + engine };
  await writeFile(config, JSON.stringify({ providers: [provider,
    { id: 'opendesign-account', kind: 'opendesign-account', enabled: false },
    { id: 'atlascloud', kind: 'atlascloud', enabled: true, apiKey: 'fixture' },
  ] }));
  return { provider, service: new ProviderService(config) };
}

for (const engine of ['h3c', 'h3-ncnn']) {
  test(engine + ' excludes images and rejects stale selections before dispatch', async t => {
    const { provider, service } = await fixture(t, engine);
    assert.deepEqual(listLocalVideoModels(provider).map(m => m.modality), ['video', 'video']);
    let dispatched = false;
    for (const model of ['local-h3-image', 'local/minimax-h3-image', 'local/h3-image']) {
      await assert.rejects(service.generateImage({ model, prompt: 'test', providerId: provider.id,
        beforeDispatch: async () => { dispatched = true; } }),
        { message: "This endpoint doesn't support images. Switch to an engine that does." });
    }
    assert.equal(dispatched, false);
  });
}

test('local aliases never reach a cloud catalog, even with a stale hint', async t => {
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => { requests++; throw new Error('unexpected'); });
  const { service } = await fixture(t, 'sglang');
  const off = await fixture(t, 'sglang', false);
  for (const m of listLocalVideoModels(off.provider)) {
    for (const alias of [m.id, ...m.aliases ?? []]) {
      const result = await service.resolveModel(alias, m.modality, 'atlascloud');
      assert.equal(result.model.id, m.id);
      assert.equal(result.provider.id, off.provider.id);
      assert.equal((await service.resolveModel(alias, m.modality, 'opendesign-account')).provider.id, off.provider.id);
      await assert.rejects(service.resolveModel(alias, m.modality, 'atlascloud', undefined, true), /local/i);
      await assert.rejects(off.service.resolveModel(alias, m.modality), /local/i);
      await assert.rejects(service.resolveModel(alias, m.modality === 'image' ? 'video' : 'image'), /support|available/);
      await assert.rejects(service.resolveModel(alias, 'audio'), /support/);
    }
  }
  assert.equal(requests, 0);
});

test('workflow preflight checks the resolved reference channel without limiting Tela or first/last frames', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected request'); });
  for (const engine of ['comfyui', 'freevideo', 'sglang', 'tela']) {
    const { service, provider } = await fixture(t, engine);
    const { validateMediaBindings } = createWorkflowProviderAdapter(service);
    const check = (mode: string, referenceImages: string[]) => {
      const model = mode === 'first-last-frame' ? 'local/minimax-h3-fl2va' : 'local/minimax-h3-ref2va';
      const node: CanvasNode = { id: 'shot', type: 'video', position: { x: 0, y: 0 },
        data: { label: 'Shot', nodeType: 'video', status: 'idle', model, mode, providerId: provider.id } };
      return validateMediaBindings([node], undefined, new Map([[node.id, { mode, videoInputs: { referenceImages } }]]), true);
    };
    await check('first-last-frame', ['a.png', 'b.png']);
    await check('reference-to-video', ['a.png']);
    const two = check('reference-to-video', ['a.png', 'b.png']);
    if (engine === 'tela') await two;
    else await assert.rejects(two, { code: 'video_ref_single_image' });
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('single-image video channels reject extra references as input errors before dispatch', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected request'); });
  const dispatch = t.mock.fn(async () => {});
  for (const engine of ['comfyui', 'freevideo', 'sglang']) {
    const { service, provider } = await fixture(t, engine);
    await assert.rejects(service.generateVideo({
      providerId: provider.id, model: 'local/minimax-h3-ref2va', mode: 'reference-to-video', prompt: 'test',
      referenceImages: [makeValidPng(), makeValidPng(0, 0, 255)], beforeDispatch: dispatch,
    }), error => {
      assert.ok(error instanceof Error);
      assert.deepEqual(operationFailure(error), { status: 400, code: 'node_validation_error', reason: 'video_ref_single_image' });
      assert.equal(localDiagnostics(undefined, error, true).local_failure_source, 'input');
      const en = formatUserError(error, 'en-US', { context: 'toast' });
      assert.match(en, /one reference image/);
      const zh = formatUserError(error, 'zh-CN');
      assert.match(zh, /一张参考图/);
      assert.equal(formatUserError(zh, 'en-US'), en);
      assert.match(formatUserError(error, 'ja-JP'), /参照画像/);
      assert.match(formatUserError(error, 'ko-KR'), /참조 이미지/);
      return true;
    });
  }
  assert.equal(dispatch.mock.callCount(), 0);
  assert.equal(fetch.mock.callCount(), 0);
});

test('concurrent local image and video failures retain actual HTTP status and engine', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    url.includes('/object_info') ? Response.json({ MiniMaxH3ImageGenerate: {} }) : new Response('Not Found synthetic-private', { status: url.endsWith('/prompt') ? 400 : 404 }));
  await Promise.all(['comfyui', 'sglang'].map(async engine => {
    const { service } = await fixture(t, engine);
    const image = engine === 'comfyui';
    let props: Record<string, unknown> = {};
    const tracker = Object.create(OpenTvTracker.prototype);
    tracker.capture = (_: string, data: Record<string, unknown>) => { props = data; };
    const trace = new GenerationTrace(tracker, { nodeType: image ? 'image' : 'video' });
    await trace.run(async () => {
      try {
        if (image) await service.generateImage({ model: 'local/minimax-h3-image', prompt: 'test' });
        else await service.generateVideo({ model: 'local/minimax-h3-fl2va', prompt: 'test' });
        assert.fail('expected rejection');
      } catch (error) {
        trace.finish({ error, outcome: 'failure' });
      }
    });
    assert.equal(props.http_status, image ? 400 : 404);
    assert.equal(props.local_engine, engine);
    assert.equal(props.local_failure_source, image ? 'invalid_request' : 'endpoint_unsupported');
    assert.equal(props.local_missing_resource, image ? undefined : 'endpoint');
    assert.equal(props.error_category, 'validation');
    assert.ok(!JSON.stringify(props).includes('synthetic-private'));
  }));
});

test('non-media local models cannot be dispatched to a configured media provider', async t => {
  const { service } = await fixture(t, 'sglang');
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async () => { requests.push('network'); throw new Error('unexpected'); });
  for (const [providerId, model] of [['local-agent', 'local-agent/codex'], ['sculta', 'sculta-3d'], ['local', 'local:previous-frame']]) {
    for (const modality of ['image', 'video', 'audio'] as const) {
      await assert.rejects(service.resolveModel(model, modality, providerId), /support|available|incompatible/);
    }
  }
  assert.deepEqual(requests, []);
});

for (const engine of ['sglang', 'tela']) {
  test(engine + ' uses the encoded frame format for remote and inline image data URLs', async t => {
    const { service, provider } = await fixture(t, engine);
    const first = makeValidJpeg(), last = makeValidPng();
    let payload: Record<string, unknown> = {};
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      const route = new URL(url).pathname;
      if (route === '/v1/models') return Response.json({ data: [] });
      if (route === '/frame') return new Response(new Uint8Array(first), { headers: { 'Content-Type': 'application/octet-stream' } });
      assert.equal(route, '/v1/videos');
      payload = JSON.parse(String(init.body));
      return Response.json({ data: [{ b64_json: VALID_MP4_BUFFER.toString('base64') }] });
    });
    await service.generateVideo({ providerId: provider.id, model: 'local-h3', prompt: 'shot', mode: 'first-last-frame',
      image: provider.baseUrl + '/frame', lastImage: 'data:image/jpeg;base64,' + last.toString('base64') });
    assert.equal(payload[engine === 'tela' ? 'first_frame' : 'input_reference'], 'data:image/jpeg;base64,' + first.toString('base64'));
    assert.equal(payload.last_frame, 'data:image/png;base64,' + last.toString('base64'));
  });
}

test('Tela preserves the canvas reference order when only Ref2VA is available', async t => {
  const { service, provider } = await fixture(t, 'tela');
  const checkpoint = 'minimax_h3_ref2va_pruned_int8_convrot.safetensors';
  const first = makeValidPng(255, 0, 0), last = makeValidPng(0, 0, 255);
  const uri = (image: Buffer) => 'data:image/png;base64,' + image.toString('base64');
  let payload: Record<string, unknown> = {};
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (new URL(url).pathname === '/v1/models') return Response.json({ data: [{ id: checkpoint }] });
    assert.equal(new URL(url).pathname, '/v1/videos');
    payload = JSON.parse(String(init.body));
    return Response.json({ data: [{ b64_json: VALID_MP4_BUFFER.toString('base64') }] });
  });
  await service.generateVideo({ providerId: provider.id, model: 'local-h3', prompt: 'test',
    mode: 'first-last-frame', image: first, lastImage: last, referenceImages: [first, last] });
  assert.equal(payload.model, checkpoint);
  assert.equal(payload.input_reference, undefined);
  assert.equal(payload.first_frame, undefined);
  assert.equal(payload.last_frame, uri(last));
  assert.deepEqual(payload.refs, [uri(first), uri(last)]);
  await service.generateVideo({ providerId: provider.id, model: 'local-h3-ref', prompt: 'test',
    mode: 'image-to-video', image: first, referenceImages: [last, first] });
  assert.equal(payload.input_reference, undefined);
  assert.deepEqual(payload.refs, [uri(last), uri(first)]);
});

for (const engine of ['comfyui', 'freevideo', 'tela']) {
  test(engine + ' keeps FL2VA frame roles separate and reuses Ref2VA images', async t => {
    const { service, provider } = await fixture(t, engine);
    const first = makeValidPng(255, 0, 0), last = makeValidPng(0, 0, 255), ref = makeValidPng(0, 255, 0);
    const uri = (image: Buffer) => 'data:image/png;base64,' + image.toString('base64');
    const nodes = engine === 'comfyui' ? { MiniMaxH3Loader: {}, MiniMaxH3Sampler: {} } : { FreeVideoGenerate: {} };
    let payload: Record<string, unknown> = {};
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      const route = new URL(url).pathname;
      if (route === '/v1/models') return Response.json({ data: [] });
      if (route === '/object_info') return Response.json({ ...nodes, LoadImage: {}, VHS_VideoCombine: {} });
      if (route === '/upload/image') {
        const file = (init.body as FormData).get('image') as File;
        const bytes = Buffer.from(await file.arrayBuffer());
        return Response.json({ name: bytes.equals(first) ? 'first.png' : bytes.equals(last) ? 'last.png' : 'ref.png' });
      }
      if (route === '/v1/videos' || route === '/prompt') {
        payload = JSON.parse(String(init.body));
        return Response.json(route === '/prompt' ? { prompt_id: 'job' } : { data: [{ b64_json: VALID_MP4_BUFFER.toString('base64') }] });
      }
      if (route === '/history/job') return Response.json({ job: { outputs: { 7: { videos: [{ filename: 'clip.mp4' }] } } } });
      if (route === '/view') return new Response(new Uint8Array(VALID_MP4_BUFFER));
      assert.fail(route);
    });
    function graphInputs() {
      const graph = payload.prompt as Record<string, { class_type: string; inputs: Record<string, unknown> }>;
      const sampler = Object.values(graph).find(n => n.class_type === 'MiniMaxH3Sampler' || n.class_type === 'FreeVideoGenerate');
      assert.ok(sampler);
      const image = (link: unknown) => Array.isArray(link) ? graph[link[0]].inputs.image : undefined;
      return {
        first: image(sampler.inputs.first_frame), last: image(sampler.inputs.last_frame),
        reference: image(sampler.inputs.reference_image),
        loaders: Object.values(graph).filter(n => n.class_type === 'LoadImage').length,
      };
    }
    for (const lastImage of [undefined, last]) {
      const referenceImages = lastImage ? [first, lastImage] : [first];
      await service.generateVideo({ providerId: provider.id, model: 'local-h3', prompt: 'test',
        mode: lastImage ? 'first-last-frame' : 'image-to-video', image: first, lastImage, referenceImages });
      if (engine === 'tela') {
        assert.equal(payload.first_frame, uri(first));
        assert.equal(payload.input_reference, undefined);
        assert.equal(payload.last_frame, lastImage && uri(lastImage));
        assert.equal(payload.refs, undefined);
      } else {
        assert.deepEqual(graphInputs(), {
          first: 'first.png', last: lastImage && 'last.png', reference: undefined, loaders: referenceImages.length,
        });
      }
    }
    // Direct callers can pass a short alias without ProviderService canonicalizing it.
    await generateLocalVideo({ baseUrl: provider.baseUrl, notes: provider.notes, model: 'local-h3',
      prompt: 'test', image: first, referenceImages: [first, ref] });
    if (engine === 'tela') {
      assert.equal(payload.first_frame, uri(first));
      assert.equal(payload.input_reference, undefined);
      assert.deepEqual(payload.refs, [uri(ref)]);
    } else assert.deepEqual(graphInputs(), { first: 'first.png', last: undefined, reference: 'ref.png', loaders: 2 });
    await service.generateVideo({ providerId: provider.id, model: 'local-h3-ref', prompt: 'test',
      mode: 'reference-to-video', referenceImages: [ref] });
    if (engine === 'tela') assert.deepEqual(payload.refs, [uri(ref)]);
    else assert.deepEqual(graphInputs(), { first: undefined, last: undefined, reference: 'ref.png', loaders: 1 });
    await service.generateVideo({ providerId: provider.id, model: 'local-h3-ref', prompt: 'test',
      mode: 'image-to-video', image: first, referenceImages: [first] });
    if (engine === 'tela') {
      assert.equal(payload.input_reference, undefined);
      assert.equal(payload.first_frame, undefined);
      assert.deepEqual(payload.refs, [uri(first)]);
    } else {
      assert.deepEqual(graphInputs(), { first: 'first.png', last: undefined, reference: 'first.png', loaders: 1 });
    }
  });
}

for (const engine of ['sglang', 'tela'] as const) {
  test(engine + ' rejects failed video jobs before downloading, saving or cleaning up partial results', async t => {
    const { service, provider } = await fixture(t, engine);
    const saveToPath = path.join(path.dirname(service.configPath), 'existing.mp4');
    await writeFile(saveToPath, 'original');
    const requests: string[] = [];
    const inline = [{ b64_json: VALID_MP4_BUFFER.toString('base64') }];
    const jobs = [
      { id: 'job', status: 'failed', video_url: '/partial.mp4' },
      { status: 'error', data: inline },
      { id: 'job', status: 'Cancelled', data: inline },
      { id: 'job', status: 'expired', url: '/partial.mp4' },
    ];
    for (const job of jobs) {
      const request = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
        if (url.endsWith('/v1/models')) return Response.json({ data: [] });
        requests.push((init.method ?? 'GET') + ' ' + new URL(url).pathname);
        if (init.method === 'POST') return Response.json({ ...job, error: 'private-detail' });
        return new Response(new Uint8Array(VALID_MP4_BUFFER));
      });
      await assert.rejects(service.generateVideo({ model: 'local-h3', providerId: provider.id, prompt: 'test', saveToPath }), error => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /video job (failed|cancelled|expired)/, job.status);
        assert.doesNotMatch(error.message, /private-detail/);
        assert.equal(localDiagnostics(engine, error, true).local_failure_source, 'backend_response');
        return true;
      });
      request.mock.restore();
      assert.deepEqual(requests.splice(0), ['POST /v1/videos']);
      assert.equal(await readFile(saveToPath, 'utf8'), 'original');
    }
  });

  test(engine + ' shows the video job outcome instead of a connection error', () => {
    const name = engine === 'sglang' ? 'SGLang' : 'Tela';
    for (const [status, english, chinese] of [
      ['failed', 'video job failed. Check the server logs.', '视频生成失败，请检查服务日志。'],
      ['cancelled', 'video job was cancelled.', '视频生成任务已取消。'],
      ['expired', 'video job expired. Start a new job.', '视频生成任务已过期，请重新提交。'],
    ]) {
      const message = name + ' video job ' + status + '. Check the local server logs.';
      assert.equal(formatUserError(new Error(message), 'en-US'), name + ' ' + english);
      assert.equal(formatUserError(message, 'zh-CN', { context: 'node' }), name + ' ' + chinese);
    }
  });

  test(engine + ' polls unknown or malformed statuses instead of saving the placeholder video', async t => {
    const { service, provider } = await fixture(t, engine);
    const routes: string[] = [];
    let status: unknown;
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      const route = new URL(url).pathname;
      if (route === '/v1/models') return Response.json({ data: [] });
      routes.push((init.method ?? 'GET') + ' ' + route);
      if (init.method === 'POST') return Response.json({ id: 'job', status, url: '/placeholder.mp4' });
      if (route === '/v1/videos/job' && init.method === 'GET') {
        assert.equal(routes.length, 2);
        return Response.json({ status: 'completed', url: '/final.mp4' });
      }
      return new Response(new Uint8Array(VALID_MP4_BUFFER));
    });
    for (status of ['starting', 'rejected', { toString: null }, null, '  ']) {
      const progress: string[] = [];
      const result = await service.generateVideo({
        model: 'local-h3', providerId: provider.id, prompt: 'test', onProgress: message => { progress.push(message); },
      });
      assert.ok(progress.length);
      assert.doesNotMatch(progress.join(' '), /\[object Object\]/);
      assert.deepEqual(routes.splice(0), ['POST /v1/videos', 'GET /v1/videos/job', 'GET /final.mp4',
        ...(engine === 'tela' ? ['DELETE /v1/videos/job'] : [])]);
      assert.deepEqual(result.outputs[0].buffer, VALID_MP4_BUFFER);
    }
  });

  test(engine + ' waits for completed video output and stops on either cancellation spelling', async t => {
    const { service, provider } = await fixture(t, engine);
    const requests: string[] = [];
    let status = 'completed';
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      const route = new URL(url).pathname;
      if (route === '/v1/models') return Response.json({ data: [] });
      requests.push((init.method ?? 'GET') + ' ' + route);
      if (init.method === 'POST') return Response.json({ id: 'job', status: 'queued', url: '/partial.mp4' });
      if (route === '/v1/videos/job' && init.method === 'GET') {
        if (status === 'completed' && requests.length === 2) return Response.json({ url: '/intermediate.mp4' });
        assert.equal(requests.length, status === 'completed' ? 3 : 2, 'unexpected extra poll');
        return Response.json({ status, video_url: '/final.mp4' });
      }
      return new Response(new Uint8Array(VALID_MP4_BUFFER));
    });
    const run = () => service.generateVideo({ model: 'local-h3', providerId: provider.id, prompt: 'test' });
    const result = await run();
    assert.deepEqual(result.outputs[0].buffer, VALID_MP4_BUFFER);
    const start = ['POST /v1/videos', 'GET /v1/videos/job'];
    assert.deepEqual(requests, [...start, 'GET /v1/videos/job', 'GET /final.mp4', ...(engine === 'tela' ? ['DELETE /v1/videos/job'] : [])]);
    for (status of ['canceled', 'cancelled']) {
      requests.length = 0;
      await assert.rejects(run(), /video job cancelled/);
      assert.deepEqual(requests, start);
    }
  });

  test(engine + ' still accepts a synchronous video without a status or job ID', async t => {
    const { service, provider } = await fixture(t, engine);
    t.mock.method(globalThis, 'fetch', async (url: string) => url.endsWith('/v1/models')
      ? Response.json({ data: [] }) : Response.json({ data: [{ b64_json: VALID_MP4_BUFFER.toString('base64') }] }));
    const result = await service.generateVideo({ model: 'local-h3', providerId: provider.id, prompt: 'test' });
    assert.deepEqual(result.outputs[0].buffer, VALID_MP4_BUFFER);
  });
}

test('already aborted local requests never contact a backend', async t => {
  const { service } = await fixture(t, 'sglang');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response('unexpected'); });
  for (const model of ['local-h3-image', 'local-h3']) {
    const request = { model, prompt: 'test', signal: AbortSignal.abort() };
    await assert.rejects(model === 'local-h3' ? service.generateVideo(request) : service.generateImage(request),
      { name: 'AbortError' });
  }
  assert.equal(calls, 0);
});

test('local CLI resource errors identify the failed operation without disclosing paths', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'local fixture-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  t.mock.method(os, 'homedir', () => home);
  const request = { prompt: 'test', model: 'local/minimax-h3-fl2va' };
  const notes = 'engine=h3c;h3cBin=' + path.join(home, 'missing');
  const validBin = path.join(home, 'valid-h3');
  const validModelDir = path.join(home, 'valid-models');
  await mkdir(validModelDir);
  await writeFile(path.join(validModelDir, 'fixture'), 'weights');
  await writeFile(validBin, '#!/usr/bin/env node\nprocess.exit(0);');
  await chmod(validBin, 0o755);
  const originalSpawn = childProcess.spawn;
  const spawnMock = t.mock.method(childProcess, 'spawn', (file: string, args: string[], opts: childProcess.SpawnOptions) =>
    file === validBin ? originalSpawn(process.execPath, ['-e', 'process.exit(0)'], opts) : originalSpawn(file, args, opts));
  syncBuiltinESMExports();
  t.after(() => { spawnMock.mock.restore(); syncBuiltinESMExports(); });
  const inputNotes = `engine=h3c;h3cBin=${validBin};h3cModelDir=${validModelDir}`;
  for (const [opts, expected] of [
    [{ notes: 'engine=h3-ncnn' }, 'weights'],
    [{ notes: inputNotes, image: path.join(home, 'missing.png') }, 'input'],
    [{ notes }, 'executable'],
  ] as const) {
    await assert.rejects(generateLocalVideo({ ...request, ...opts }), error => {
      assert.deepEqual(localDiagnostics(undefined, error, true), { local_failure_source: expected });
      return true;
    });
  }
  const { provider } = await fixture(t, 'h3-ncnn');
  assert.equal((await testLocalVideoConnection(provider)).ok, false);
});

test('custom h3.c missing weights is rejected before dispatch guard', { skip: process.platform === 'win32' }, async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'local h3 preflight-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  t.mock.method(os, 'homedir', () => home);
  const bin = path.join(home, 'h3');
  await writeFile(bin, '#!/usr/bin/env node\nprocess.exit(0);');
  await chmod(bin, 0o755);
  let dispatched = false;
  await assert.rejects(generateLocalVideo({
    baseUrl: 'h3c://' + path.join(home, 'missing-models'),
    notes: `engine=h3c;h3cBin=${bin};h3cModelDir=${path.join(home, 'missing-models')}`,
    model: 'local/minimax-h3-fl2va', prompt: 'fixture',
    beforeDispatch: async () => { dispatched = true; },
  }), error => localDiagnostics(undefined, error, true).local_failure_source === 'weights');
  assert.equal(dispatched, false);
  const modelFile = path.join(home, 'model-file');
  await writeFile(modelFile, 'not a directory');
  await assert.rejects(generateLocalVideo({
    baseUrl: 'h3c://' + modelFile,
    notes: `engine=h3c;h3cBin=${bin};h3cModelDir=${modelFile}`,
    model: 'local/minimax-h3-fl2va', prompt: 'fixture',
  }), error => {
    assert.equal(localDiagnostics(undefined, error, true).local_failure_source, 'weights');
    assert.doesNotMatch((error as Error).message, new RegExp(home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    return true;
  });
});

test('h3.c spawn failures are reported as executable errors without paths', { skip: process.platform === 'win32' }, async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'local h3 spawn-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  t.mock.method(os, 'homedir', () => home);
  const parentFile = path.join(home, 'not-a-directory');
  await writeFile(parentFile, 'fixture');
  const bin = path.join(parentFile, 'h3');
  const modelDir = path.join(home, 'models');
  await mkdir(modelDir);
  await writeFile(path.join(modelDir, 'fixture'), 'weights');
  await assert.rejects(generateLocalVideo({
    baseUrl: 'h3c://' + modelDir,
    notes: `engine=h3c;h3cBin=${bin};h3cModelDir=${modelDir}`,
    model: 'local/minimax-h3-fl2va', prompt: 'fixture',
  }), error => {
    assert.equal(localDiagnostics(undefined, error, true).local_failure_source, 'executable');
    assert.match((error as Error).message, /h3\.c binary could not be started/);
    assert.doesNotMatch((error as Error).message, new RegExp(home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    return true;
  });
});

test('h3.c asynchronous spawn failures are executable errors without paths', { skip: process.platform === 'win32' }, async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'local h3 async spawn-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  t.mock.method(os, 'homedir', () => home);
  const bin = path.join(home, 'h3');
  const modelDir = path.join(home, 'models');
  await mkdir(modelDir);
  await writeFile(path.join(modelDir, 'fixture'), 'weights');
  const originalSpawn = childProcess.spawn;
  const spawnMock = t.mock.method(childProcess, 'spawn', (file: string, args: string[], opts: childProcess.SpawnOptions) => {
    if (file !== bin) return originalSpawn(file, args, opts);
    const child = originalSpawn(process.execPath, ['-e', 'process.exit(0)'], opts);
    queueMicrotask(() => child.emit('error', Object.assign(new Error(`spawn ${bin} failed`), { code: 'UNKNOWN', syscall: `spawn ${bin}` })));
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => { spawnMock.mock.restore(); syncBuiltinESMExports(); });
  await assert.rejects(generateLocalVideo({
    baseUrl: 'h3c://' + modelDir,
    notes: `engine=h3c;h3cBin=${bin};h3cModelDir=${modelDir}`,
    model: 'local/minimax-h3-fl2va', prompt: 'fixture',
  }), error => {
    assert.equal(localDiagnostics(undefined, error, true).local_failure_source, 'executable');
    assert.equal((error as Error).message, 'h3.c binary could not be started.');
    return true;
  });
});

test('explicit ncnn setup never registers a coincident ComfyUI service', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'local setup-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  t.mock.method(os, 'homedir', () => home);
  const { service } = await fixture(t, 'h3-ncnn');
  const upsert = t.mock.method(service, 'upsertProvider');
  let probes = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (String(url).endsWith('/system_stats')) {
      probes++;
      return Response.json({ devices: [] });
    }
    return new Response(null, { status: 404 });
  });
  startLocalH3(service, { engine: 'h3-ncnn' });
  const deadline = AbortSignal.timeout(15000);
  while (getLocalH3LaunchStatus(service).running) await delay(20, undefined, { signal: deadline });
  assert.equal(probes, 0);
  assert.equal(upsert.mock.callCount(), 0);
  assert.equal(getLocalH3LaunchStatus(service).exitCode, 1);
});

test('only structured output-invalid codes classify a local failure as output', () => {
  for (const error of [{ code: 'LOCAL_OUTPUT_INVALID' }, Object.assign(new Error('opaque'), { code: 'LOCAL_OUTPUT_INVALID' })]) {
    assert.deepEqual(localDiagnostics('freevideo', error, true), { local_engine: 'freevideo', local_failure_source: 'output' });
    assert.deepEqual(localDiagnostics('comfyui', error, false), { local_engine: 'comfyui' });
  }
  for (const error of [new Error('LOCAL_OUTPUT_INVALID'), { code: 'local_output_invalid' }, { code: 'OTHER' }, null]) {
    assert.equal(localDiagnostics('comfyui', error, true).local_failure_source, 'unknown');
  }
});

test('a saved alias never silently switches to another server', async t => {
  const { service, provider } = await fixture(t, 'sglang');
  const model = 'local-h3-image';
  const compatible = {
    id: 'studio', kind: 'openai-compatible' as const, name: 'Studio', enabled: true, baseUrl: 'http://localhost:1234',
    customModels: [{ id: model, modality: 'image' as const, name: model, displayName: model, providerId: 'studio',
      providerKind: 'openai-compatible' as const, categories: [], costTier: 'standard' as const }],
  };
  await service.upsertProvider(compatible);
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    requests.push(new URL(url).host);
    return Response.json({ data: [{ b64_json: 'AQID' }] });
  });
  assert.equal((await service.resolveNodeModelBinding({ nodeType: 'image', model, providerId: 'studio' })).providerId, 'studio');
  await service.generateImage({ model, providerId: 'studio', prompt: 'synthetic' });
  assert.deepEqual(requests, ['localhost:1234', 'localhost:1234']);
  await assert.rejects(service.resolveModel(model, 'image'), /Ambiguous/);
  await service.upsertProvider({ ...provider, id: 'retired', enabled: false });
  for (const id of ['retired', 'removed']) {
    const expected = id === 'retired' ? { code: 'local_image_engine_not_ready' } : /disabled|unavailable/;
    await assert.rejects(service.generateImage({ model, providerId: id, prompt: 'synthetic' }), expected);
    await assert.rejects(service.resolveNodeModelBinding({ nodeType: 'image', model, providerId: id }), expected);
  }
  await service.upsertProvider({ ...provider, id: 'retired', enabled: false,
    customModels: [{ ...compatible.customModels[0], providerId: 'retired', providerKind: 'local-video' }] });
  await assert.rejects(service.generateImage({ model, providerId: 'retired', prompt: 'synthetic' }),
    { name: 'MissingProviderCredentialsError' });
  assert.deepEqual(requests, ['localhost:1234', 'localhost:1234']);
});

test('Ref2VA aliases retain required inputs at binding and dispatch', async t => {
  const { service } = await fixture(t, 'sglang');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; throw new Error('unexpected'); });
  for (const model of ['local-h3-ref', 'local/h3-ref2va', 'local/minimax-h3-ref2va']) {
    const binding = await service.resolveNodeModelBinding({ nodeType: 'video', model });
    assert.equal(binding.model, 'local/minimax-h3-ref2va');
    await assert.rejects(service.generateVideo({ model, prompt: 'test',
      beforeDispatch: async () => { calls++; } }), { code: 'video_ref_missing_image' });
  }
  assert.equal(calls, 0);
});

test('previous and explicit compatible bindings own matching short and slash aliases', async t => {
  const { service } = await fixture(t, 'sglang');
  const aliases = ['local-h3-image', 'local/h3-image'];
  await service.upsertProvider({
    id: 'studio', kind: 'openai-compatible', name: 'Studio', enabled: true, baseUrl: 'http://localhost:1234',
    customModels: [{ id: 'studio-img', aliases, modality: 'image', name: 'Still', displayName: 'Still',
      providerId: 'studio', providerKind: 'openai-compatible', categories: [], costTier: 'standard' }],
  });
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(new URL(url).host, 'localhost:1234');
    return Response.json({ data: [{ b64_json: 'AQID' }] });
  });
  for (const model of aliases) {
    for (const binding of [{ previousProviderId: 'studio' }, { providerId: 'studio' }]) {
      const result = await service.resolveNodeModelBinding({ nodeType: 'image', model, ...binding });
      assert.equal(result.providerId, 'studio');
      assert.equal(result.model, 'studio-img');
    }
    const direct = await service.generateImage({ model, providerId: 'studio', prompt: 'synthetic' });
    assert.equal(direct.providerId, 'studio');
    await assert.rejects(service.resolveNodeModelBinding({ nodeType: 'image', model, previousProviderId: 'gone' }), /unavailable/);
  }
});

test('bare short aliases cannot change a dynamic catalog endpoint; canonical model switches stay local', async t => {
  const { service } = await fixture(t, 'sglang');
  await service.upsertProvider({ id: 'studio', kind: 'openai-compatible', name: 'Studio', enabled: true,
    baseUrl: 'http://localhost:1234' });
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(url);
    return Response.json({ data: [{ id: 'local-h3-image' }] });
  });
  const model = 'local-h3-image';
  await assert.rejects(service.generateImage({ model, prompt: 'test' }), /Ambiguous/);
  assert.equal(calls.length, 0);
  const preserved = await service.resolveNodeModelBinding({ nodeType: 'image', model, previousProviderId: 'studio' });
  assert.equal(preserved.providerId, 'studio');
  assert.ok(calls.length && calls.every(url => url === 'http://localhost:1234/models'));
  await assert.rejects(service.resolveNodeModelBinding({
    nodeType: 'image', previousProviderId: 'gone', previousModel: 'local/minimax-h3-image', model: 'local/minimax-h3-image',
  }), /unavailable/);
  for (const previousProviderId of ['studio', 'fal']) {
    const changed = await service.resolveNodeModelBinding({
      nodeType: 'image', previousProviderId, model: 'local/minimax-h3-image',
    });
    assert.equal(changed.providerId, 'local-minimax-h3');
  }
});

test('MCP model changes do not inherit a saved endpoint for H3 aliases', async t => {
  const { ProjectStore } = await import('../server/projects/store.ts');
  const { OPENTV_MCP_TOOL_MAP } = await import('../server/mcp/tools.ts');
  const { WorkflowExecutor } = await import('../server/workflows/executor.ts');
  const { createWorkflowProviderAdapter } = await import('../server/providers/store.ts');
  const { service: providers } = await fixture(t, 'sglang');
  await providers.upsertProvider({ id: 'studio', kind: 'openai-compatible', name: 'Studio', enabled: true,
    baseUrl: 'http://localhost:1234' });
  const root = await mkdtemp(path.join(os.tmpdir(), 'local graph-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  t.mock.method(os, 'homedir', () => root);
  const projectStore = new ProjectStore(root);
  const { project, canvas } = await projectStore.createProject({ name: 'alias' });
  const deps = { projectStore, providers, executor: new WorkflowExecutor(projectStore, createWorkflowProviderAdapter(providers)) };
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(url);
    return Response.json({ data: [{ id: 'local/h3-image' }, { id: 'local-h3-image' }] });
  });
  async function change(providerId: string, model: string) {
    const { node } = await projectStore.addNode(project.id, canvas.id, {
      type: 'image', data: { model: 'old-image', providerId, prompt: 'test' },
    });
    return await OPENTV_MCP_TOOL_MAP.get('opentv_update_node')!.handler({
      projectId: project.id, canvasId: canvas.id, nodeId: node.id, model,
    }, deps) as { node: { data: { providerId?: string } } };
  }
  assert.equal((await change('studio', 'local/h3-image')).node.data.providerId, 'local-minimax-h3');
  await assert.rejects(change('atlascloud', 'local-h3-image'), /Ambiguous/);
  for (const enabled of [true, false]) {
    await providers.upsertProvider({ id: 'studio', kind: 'openai-compatible', name: 'Studio', enabled,
      baseUrl: 'http://localhost:1234', customModels: [{
        id: 'studio-image', aliases: ['local/h3-image'], name: 'Still', displayName: 'Still',
        providerId: 'studio', providerKind: 'openai-compatible', modality: 'image', categories: [], costTier: 'standard',
      }] });
    assert.equal((await change('studio', 'local/h3-image')).node.data.providerId, 'local-minimax-h3');
  }
  assert.deepEqual(calls, []);
});

test('exact local model IDs take precedence over built-in aliases in the submitted payload', async t => {
  const { service, provider } = await fixture(t, 'sglang');
  const ids = ['local/h3-image', 'local-h3-image', 'local-h3-ref'];
  await service.upsertProvider({ ...provider, customModels: ids.map(id => ({
    id, providerId: provider.id, providerKind: provider.kind, name: id, displayName: id,
    modality: 'image', categories: [], costTier: 'standard',
  })) });
  const submitted: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    submitted.push(JSON.parse(String(init.body)).model);
    return Response.json({ data: [{ b64_json: 'AQID' }] });
  });
  for (const model of ids) {
    const binding = await service.resolveNodeModelBinding({ nodeType: 'image', model, providerId: provider.id });
    assert.equal(binding.model, model);
    for (const requiredProviderId of [provider.id, undefined]) {
      await service.generateImage({ providerId: provider.id, requiredProviderId, model, prompt: 'test' });
      assert.equal(submitted.at(-1), model);
    }
  }
  assert.equal(submitted.length, 6);
});

test('an unbound local path uses its exact registered owner across engines', async t => {
  const { service, provider } = await fixture(t, 'sglang');
  const model = 'local/h3-image';
  const owner = { ...provider, id: 'second', baseUrl: 'http://localhost:8002', customModels: [{
    id: model, name: 'Still', displayName: 'Still', providerId: 'second', providerKind: provider.kind,
    modality: 'image' as const, categories: [], costTier: 'standard' as const,
  }] };
  await service.upsertProvider(owner);
  const calls: string[][] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'OPTIONS' || init.method === 'GET') return new Response(null);
    calls.push([new URL(url).host, JSON.parse(String(init.body)).model]);
    return Response.json({ data: [{ b64_json: 'AQID' }] });
  });
  await service.generateImage({ model, prompt: 'test' });
  assert.deepEqual(calls, [['localhost:8002', model]]);
  assert.equal((await service.resolveNodeModelBinding({ nodeType: 'image', model })).providerId, owner.id);
  await service.generateImage({ model, providerId: provider.id, prompt: 'test' });
  assert.deepEqual(calls[1], ['localhost:8188', 'local/minimax-h3-image']);
  await service.upsertProvider({ ...owner, id: 'third' });
  await assert.rejects(service.generateImage({ model, prompt: 'test' }), /Ambiguous/);
  assert.equal(calls.length, 2);
});

for (const [engine, scenario, source, status, category] of [
  ['freevideo', 'disabled', 'engine_not_ready', 0, 'validation'],
  ['comfyui', 'bound-disabled', 'engine_not_ready', 0, 'validation'],
  ['h3c', 'video-only', 'endpoint_unsupported', 0, 'validation'],
  ['comfyui', 'missing-node', 'endpoint_unsupported', 0, 'validation'],
  ['sglang', 'loading', 'engine_not_ready', 0, 'validation'],
  ['freevideo', 'warming', 'engine_not_ready', 503, 'server_error'],
  ['sglang', 'no-post', 'endpoint_unsupported', 0, 'validation'],
  ['sglang', 'disconnected', 'connection_failed', 0, 'network'],
  ['tela', 'submit-disconnected', 'connection_failed', 0, 'network'],
  ['tela', 'missing-route', 'endpoint_unsupported', 404, 'validation'],
  ['comfyui', 'bad-request', 'invalid_request', 400, 'validation'],
] as const) {
  test('local H3 image diagnoses ' + scenario + ' without forwarding backend content', async t => {
    const { service } = await fixture(t, engine, !scenario.endsWith('disabled'));
    const tracker = new OpenTvTracker({ spmA: null });
    const capture = t.mock.method(tracker, 'capture');
    const trace = new GenerationTrace(tracker, { nodeType: 'image' });
    let dispatched = 0, submissions = 0;
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      if (scenario === 'disconnected') throw new TypeError('private connection detail');
      if (scenario === 'loading') return Response.json({ ready: false });
      if (scenario === 'warming') return new Response(null, { status: 503 });
      if (url.endsWith('/models')) return Response.json({ data: [] });
      if (url.endsWith('/health') || url.endsWith('/system_stats')) return new Response(null);
      if (init.method === 'OPTIONS') return new Response(null, { headers: { Allow: scenario === 'no-post' ? 'GET' : 'POST' } });
      if (url.includes('/object_info')) return Response.json(scenario === 'missing-node' ? {} : { MiniMaxH3ImageGenerate: {} });
      submissions++;
      if (scenario === 'submit-disconnected') throw new TypeError('private connection detail');
      return new Response('Not Found private prompt', { status: status || 400 });
    });
    await trace.run(async () => {
      await assert.rejects(service.generateImage({
        providerId: scenario === 'bound-disabled' ? 'local-minimax-h3' : undefined,
        prompt: 'private prompt', model: 'local/minimax-h3-image', beforeDispatch: async () => { dispatched++; },
      }), error => {
        assert.ok(error instanceof Error);
        trace.finish({ outcome: 'failure', error });
        const code = 'local_image_' + source;
        assert.equal((error as { code?: string }).code, code);
        assert.doesNotMatch(error.message, /private/);
        assert.deepEqual(operationFailure(error), { status: 400, code });
        const localized = formatUserError(error, 'zh-CN');
        assert.notEqual(localized, error.message);
        assert.equal(formatUserError(error.message, 'en-US'), error.message);
        assert.equal(formatUserError(localized, 'zh-CN'), localized);
        return true;
      });
    });
    const expected = ['bad-request', 'submit-disconnected', 'missing-route'].includes(scenario) ? 1 : 0;
    assert.equal(dispatched, expected);
    assert.equal(submissions, expected);
    const props = capture.mock.calls.at(-1)!.arguments[1]!;
    assert.equal(props.local_failure_source, source);
    assert.equal(props.http_status, status);
    assert.equal(props.error_category, category);
    assert.doesNotMatch(JSON.stringify(props), /private/);
  });
}

test('workflow preflight rejects missing H3 image support before submitting any sibling', async t => {
  const { createWorkflowProviderAdapter } = await import('../server/providers/store.ts');
  const { ProjectStore } = await import('../server/projects/store.ts');
  const { WorkflowExecutor } = await import('../server/workflows/executor.ts');
  const { service } = await fixture(t, 'comfyui');
  const root = await mkdtemp(path.join(os.tmpdir(), 'h3-workflow-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { project, canvas } = await store.createProject({ name: 'fixture' });
  for (const type of ['text', 'image'] as const) {
    await store.addNode(project.id, canvas.id, { type, data: {
      prompt: 'private', ...(type === 'image' ? { model: 'local/h3-image', providerId: 'local-minimax-h3' } : {}),
    } });
  }
  const tracker = new OpenTvTracker({ spmA: null });
  const capture = t.mock.method(tracker, 'capture');
  const executor = new WorkflowExecutor(store, createWorkflowProviderAdapter(service), {}, tracker);
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(init.method + ' ' + new URL(url).pathname);
    return Response.json({});
  });
  await assert.rejects(executor.runWorkflow(project.id, canvas.id, { all: true }), { code: 'local_image_endpoint_unsupported' });
  assert.deepEqual(calls, ['GET /system_stats', 'GET /object_info/MiniMaxH3ImageGenerate']);
  assert.deepEqual(capture.mock.calls.map(call => call.arguments[0]), ['workflow_run_finished']);
  assert.partialDeepStrictEqual(capture.mock.calls[0].arguments[1], {
    failure_stage: 'preflight', failure_reason: 'endpoint_unsupported', executed_nodes: 0,
  });
});

test('optional discovery can be absent and cancellation during preflight never dispatches', async t => {
  const { service } = await fixture(t, 'sglang');
  const controller = new AbortController();
  let submits = 0, dispatches = 0;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    if (init.method === 'POST') {
      submits++;
      return Response.json({ data: [{ b64_json: 'AQID' }] });
    }
    if (submits) controller.abort();
    assert.equal(init.body, undefined);
    return new Response(null, { status: 404 });
  });
  const run = () => service.generateImage({
    prompt: 'still', model: 'local/minimax-h3-image', signal: controller.signal, beforeDispatch: async () => { dispatches++; },
  });
  assert.equal((await run()).outputs.length, 1);
  await assert.rejects(run(), { name: 'AbortError' });
  assert.equal(submits, 1);
  assert.equal(dispatches, 1);
});
