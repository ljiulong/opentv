import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProviderService } from '../server/providers/store.ts';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { it, beforeEach, type TestContext } from 'node:test';
import { isolateLocalWorkflows } from './helpers/local-workflows.ts';
import { makeValidPng } from './fixtures/media.ts';
import { generateLocalImage, generateLocalVideo } from '../server/providers/local-video.ts';
import { localDiagnostics } from '../server/providers/local-diagnostics.ts';
import { formatUserError } from '../web/src/utils/errorDisplay.ts';
import { localMediaMessage } from '../web/src/i18n/local-media.ts';
import { classifyTrackingError } from '../shared/tracking-config.ts';
import { operationFailure } from '../server/workflows/http-jobs.ts';

beforeEach(t => { if ('mock' in t) isolateLocalWorkflows(t); });

const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const mp4 = Buffer.from('000000186674797069736f6d0000020069736f6d6d703431', 'hex');
type Candidate = [
  filename: string, body: Buffer, mime?: string, status?: number | 'disconnect' | 'truncated',
  type?: string | null, format?: string,
];

async function workflow(t: TestContext, files: Candidate[], onView?: () => void, duplicate = false) {
  const outputs = Object.fromEntries(files.map(([filename, , , , type, format], index) => [
    index, { [filename.endsWith('.png') ? 'images' : 'videos']: [{ filename, type, format }] },
  ]));
  if (duplicate && files[0]) {
    const first = Object.values(outputs[0])[0];
    outputs.duplicate = { videos: first, gifs: first };
  }
  const server = createServer((req, res) => {
    req.resume();
    const url = new URL(req.url!, 'http://localhost');
    if (url.pathname === '/object_info') return res.end(JSON.stringify({ FreeVideoGenerate: {}, SaveVideo: {} }));
    if (url.pathname === '/object_info/MiniMaxH3ImageGenerate') return res.end(JSON.stringify({ MiniMaxH3ImageGenerate: {} }));
    if (url.pathname === '/view') {
      onView?.();
      const [, body, mime, status = 200] = files.find(([name]) => name === url.searchParams.get('filename'))!;
      if (status === 'disconnect') return res.destroy();
      if (status === 'truncated') {
        res.writeHead(200, { 'Content-Length': body.length + 1, Connection: 'close' });
      } else {
        res.statusCode = status;
      }
      if (mime) res.setHeader('Content-Type', mime);
      res.end(body);
      return;
    }
    res.end(JSON.stringify(url.pathname === '/prompt' ? { prompt_id: 'job' }
      : url.pathname === '/history/job' ? { job: { status: { completed: true }, outputs } } : {}));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return { baseUrl: 'http://127.0.0.1:' + address.port, notes: 'engine=comfyui', model: 'local-h3', prompt: 'blue' };
}

for (const [kind, generate, wrong, expected] of [
  ['image', generateLocalImage, mp4, 'image/png'],
  ['video', generateLocalVideo, png, 'video/mp4'],
] as const) {
  const filename = kind === 'image' ? 'still.png' : 'clip.mp4';
  const cases: Record<string, Candidate[]> = {
    missing: [],
    empty: [[filename, Buffer.alloc(0), expected]],
    'empty without MIME': [[filename, Buffer.alloc(0)]],
    'non-media': [['error.txt', Buffer.from('error'), 'text/plain']],
    'opposite extension': [[kind === 'image' ? 'clip.mp4' : 'still.png', Buffer.from('fixture')]],
    'opposite MIME': [['unknown', Buffer.from('fixture'), kind === 'image' ? 'video/mp4' : 'image/png']],
    opposite: [[kind === 'image' ? 'clip.mp4' : 'still.png', wrong, kind === 'image' ? 'video/mp4' : 'image/png']],
    untyped: [['unknown', wrong]],
    mislabeled: [[filename, wrong, expected]],
  };
  for (const [label, files] of Object.entries(cases)) {
    it(`rejects ${label} ComfyUI ${kind} output before completion`, async t => {
      const progress: string[] = [];
      const opts = await workflow(t, files);
      await assert.rejects(generate({ ...opts, onProgress: message => { progress.push(message); } }),
        { code: 'LOCAL_OUTPUT_INVALID' });
      assert.ok(!progress.includes('Local generation complete'));
    });
  }
}

it('isolates concurrent requests and retains matching outputs across preview and empty nodes', async t => {
  const opts = await workflow(t, [
    ['preview.png', png], ['empty.mp4', Buffer.alloc(0)], ['clip.mp4', mp4, 'application/octet-stream'],
    ['still', png, 'IMAGE/PNG; charset=binary'],
  ]);
  const [image, video] = await Promise.all([generateLocalImage(opts), generateLocalVideo(opts)]);
  assert.deepEqual(image.outputs.map(o => o.buffer), [png, png]);
  assert.deepEqual(video.outputs.map(o => o.buffer), [mp4]);
  assert.equal(video.outputs[0].mimeType, 'video/mp4');
});

it('keeps saved images in batch order and falls back to previews only when no saved image succeeds', async t => {
  const files: Candidate[] = [
    ['small.png', png, 'image/png', 200, 'temp'],
    ['first.png', png, 'image/png', 200, 'output'],
    ['crop.png', png, 'image/png', 200, 'temp'],
    ['second.png', png],
  ];
  const names = async (candidates: Candidate[]) => {
    const result = await generateLocalImage(await workflow(t, candidates));
    return result.outputs.map(o => new URL(o.sourceUrl!).searchParams.get('filename'));
  };
  assert.deepEqual(await names(files), ['first.png', 'second.png']);
  assert.deepEqual(await names([files[0], files[2]]), ['small.png', 'crop.png']);
  assert.deepEqual(await names([files[0], ['missing.png', png, 'image/png', 404]]), ['small.png']);
});

it('never downloads a ComfyUI input as the result of an image edit', async t => {
  const input: Candidate = ['reference.png', png, 'image/png', 200, 'input'];
  const preview: Candidate = ['preview.png', png, 'image/png', 200, 'temp'];
  let downloads = 0;
  const view = () => { downloads++; };
  await assert.rejects(generateLocalImage(await workflow(t, [input], view)), { code: 'LOCAL_OUTPUT_INVALID' });
  assert.equal(downloads, 0);
  const result = await generateLocalImage(await workflow(t, [input, preview], view));
  assert.equal(downloads, 1);
  assert.equal(new URL(result.outputs[0].sourceUrl!).searchParams.get('filename'), 'preview.png');
});

it('preserves legacy image and video formats without specific MIME headers', async t => {
  const formats = [
    ['a.jpg', 'image/jpeg'], ['b.jpeg', 'image/jpeg'], ['c.webp', 'image/webp'], ['d.gif', 'image/gif'],
    ['e.mov', 'video/quicktime'], ['f.webm', 'video/webm'],
  ];
  const opts = await workflow(t, formats.map(([name]) => [name, Buffer.from('fixture\0')]));
  const image = await generateLocalImage(opts);
  const video = await generateLocalVideo(opts);
  assert.deepEqual(image.outputs.map(o => o.mimeType), formats.slice(0, 4).map(([, mime]) => mime));
  assert.deepEqual(video.outputs.map(o => o.mimeType), ['image/gif', 'video/quicktime', 'video/webm']);
});

it('propagates download cancellation', async t => {
  const controller = new AbortController();
  const opts = await workflow(t, [['a.png', png]], () => controller.abort());
  await assert.rejects(generateLocalImage({ ...opts, signal: controller.signal }), { name: 'AbortError' });
});

it('uses signatures without labels and preserves specific MIME for other formats', async t => {
  const opts = await workflow(t, [
    ['a', png], ['b', mp4], ['c', Buffer.from('000000186674797061766966', 'hex'), 'image/avif'],
    ['d', Buffer.from('fixture\0'), 'VIDEO/X-MATROSKA; version=1'],
  ]);
  const image = await generateLocalImage(opts);
  const video = await generateLocalVideo(opts);
  assert.deepEqual(image.outputs.map(o => o.mimeType), ['image/png', 'image/avif']);
  assert.deepEqual(video.outputs.map(o => o.mimeType), ['video/mp4', 'video/x-matroska']);
});

for (const image of [true, false]) {
  it(`preserves the output error code and recovers on the next ${image ? 'image' : 'video'} service request`, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'comfy-output-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const files: Candidate[] = [['one', Buffer.alloc(0)], ['two', Buffer.alloc(0)]];
    const { baseUrl, notes } = await workflow(t, files);
    const service = new ProviderService(join(dir, 'config.json'));
    const id = 'local-minimax-h3';
    await service.upsertProvider({ id, kind: 'local-video', name: 'Test', enabled: true, baseUrl, notes });
    const request = { prompt: 'blue', providerId: id, requiredProviderId: id };
    const generate = () => image
      ? service.generateImage({ ...request, model: 'local/minimax-h3-image' })
      : service.generateVideo({ ...request, model: 'local-h3' });
    await assert.rejects(generate(), { code: 'LOCAL_OUTPUT_INVALID' });
    files[0][1] = files[1][1] = image ? mp4 : png;
    await assert.rejects(generate(), { code: 'LOCAL_OUTPUT_INVALID' });
    const expected = image ? png : mp4;
    files[1][1] = expected;
    const result = await generate();
    assert.deepEqual(result.outputs.map(o => o.buffer), [expected]);
  });
}

it('retains valid media before and after an expired preview but reports download failures without usable media', async t => {
  const expired: Candidate = ['preview.png', Buffer.alloc(0), undefined, 404];
  const clip: Candidate = ['clip.mp4', mp4];
  for (const files of [[clip, expired], [expired, clip]]) {
    const video = await generateLocalVideo(await workflow(t, files));
    assert.deepEqual(video.outputs.map(o => o.buffer), [mp4]);
  }
  await assert.rejects(generateLocalVideo(await workflow(t, [expired])), /HTTP 404/);
});

it('keeps a saved frame when ComfyUI returns documents and still accepts a valid preview', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'comfy-still-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const saveToPath = join(dir, 'frame.png');
  await writeFile(saveToPath, png);
  const files: Candidate[] = [
    ['frame.png', Buffer.from('<html>private-detail</html>'), 'image/png'],
    ['preview.png', Buffer.from('{"error":"private-detail"}'), 'application/octet-stream', 200, 'temp'],
  ];
  const { baseUrl, notes } = await workflow(t, files);
  const service = new ProviderService(join(dir, 'config.json'));
  const providerId = 'local-minimax-h3';
  await service.upsertProvider({ id: providerId, kind: 'local-video', name: 'Test', enabled: true, baseUrl, notes });
  await assert.rejects(service.generateImage({
    providerId, model: 'local/minimax-h3-image', prompt: 'blue', saveToPath,
  }), { code: 'LOCAL_OUTPUT_INVALID' });
  assert.deepEqual(await readFile(saveToPath), png);
  files[1][1] = png;
  const result = await generateLocalImage({ baseUrl, notes: 'engine=freevideo', model: 'local/minimax-h3-image', prompt: 'blue' });
  assert.deepEqual(result.outputs.map(o => o.buffer), [png]);
});

for (const [engine, type, slot] of [
  ['comfyui', 'output', 1], ['freevideo', 'output', 0],
  ['comfyui', 'temp', 1], ['freevideo', 'temp', 1],
] as const) {
  it(engine + ' leaves all saved frames intact when a failed image would shift the ' + type + ' batch', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'comfy-batch-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const paths = ['frame.png', 'frame-2.png', 'frame-3.png'].map(name => join(dir, name));
    const previous = paths.map((_, i) => makeValidPng(0, 0, i + 1));
    await Promise.all(paths.map((path, i) => writeFile(path, previous[i])));
    const frames = paths.map((_, i) => makeValidPng(i + 1, 0, 0));
    const files: Candidate[] = frames.map((frame, i) => [i + '.png', frame, 'image/png', 200, type]);
    if (engine === 'freevideo') files[slot] = ['unlabelled', frames[slot], 'application/octet-stream', 200, type, 'application/octet-stream'];
    if (type === 'output') files.push(['preview.png', png, 'image/png', 200, 'temp']);
    const { baseUrl } = await workflow(t, files);
    const service = new ProviderService(join(dir, 'config.json'));
    const providerId = 'local-minimax-h3';
    await service.upsertProvider({ id: providerId, kind: 'local-video', name: 'Test', enabled: true,
      baseUrl, notes: 'engine=' + engine });
    const run = () => service.generateImage({
      providerId, model: 'local/minimax-h3-image', prompt: 'blue', saveToPath: paths[0],
    });
    const saved = () => Promise.all(paths.map(path => readFile(path)));
    for (const body of ['<html>private-detail</html>', '{"error":"private-detail"}']) {
      files[slot][1] = Buffer.from(body);
      await assert.rejects(run(), { code: 'LOCAL_OUTPUT_INVALID' });
      assert.deepEqual(await saved(), previous);
    }
    files[slot][1] = frames[slot];
    files[slot][3] = 502;
    await assert.rejects(run(), /HTTP 502/);
    assert.deepEqual(await saved(), previous);
    files[slot][3] = 200;
    await run();
    assert.deepEqual(await saved(), frames);
  });
}

for (const engine of ['comfyui', 'freevideo']) {
  for (const extra of [
    ['metadata.json', Buffer.from('{"seed":42}'), 'application/json'],
    ['caption.TXT', Buffer.alloc(0), 'text/plain', 404],
    ['clip.mkv', Buffer.alloc(0), undefined, 404, 'output', 'video/h264-mkv'],
    ['extra.MKV', Buffer.alloc(0), undefined, 404],
    ['clip.AVI', Buffer.alloc(0), undefined, 502],
    ['sound.wav', Buffer.alloc(0), undefined, 404],
    ['movie', Buffer.alloc(0), undefined, 404, 'output', 'video/h264-mkv'],
    ['sound', Buffer.alloc(0), undefined, 502, 'output', 'audio/flac'],
    ['track', Buffer.from('{"error":true}'), 'audio/wav'],
  ] satisfies Candidate[]) {
    it(engine + ' saves the PNG alongside ' + extra[0], async t => {
      const dir = await mkdtemp(join(tmpdir(), 'comfy-sidecar-'));
      t.after(() => rm(dir, { recursive: true, force: true }));
      const saveToPath = join(dir, 'frame.png');
      const frame = makeValidPng(0, 255, 0);
      const { baseUrl } = await workflow(t, [extra, ['frame.png', frame, 'image/png']]);
      const service = new ProviderService(join(dir, 'config.json'));
      const providerId = 'local-minimax-h3';
      await service.upsertProvider({ id: providerId, kind: 'local-video', name: 'Test', enabled: true,
        baseUrl, notes: 'engine=' + engine });
      const result = await service.generateImage({
        providerId, model: 'local/minimax-h3-image', prompt: 'blue', saveToPath,
      });
      assert.deepEqual(result.outputs.map(output => output.savedPath), [saveToPath]);
      assert.deepEqual(await readFile(saveToPath), frame);
    });
  }
}

it('uses a complete preview batch when all saved images fail and previews include sidecars', async t => {
  const frames = [makeValidPng(1), makeValidPng(2)];
  const result = await generateLocalImage(await workflow(t, [
    ['failed.png', Buffer.from('{"error":true}'), 'image/png', 200, 'output'],
    ['first.png', frames[0], 'image/png', 200, 'temp'],
    ['metadata.json', Buffer.from('{"seed":42}'), 'application/json', 200, 'temp'],
    ['caption.txt', Buffer.alloc(0), 'text/plain', 404, 'temp'],
    ['mix.opus', Buffer.alloc(0), undefined, 404, 'temp'],
    ['render', Buffer.alloc(0), undefined, 502, 'temp', 'video/h264-mkv'],
    ['second.png', frames[1], 'image/png', 200, 'temp'],
  ]));
  assert.deepEqual(result.outputs.map(output => output.buffer), frames);
});

it('retains SVG image outputs with an XML declaration', async t => {
  const svg = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>');
  const result = await generateLocalImage(await workflow(t, [['art.svg', svg, 'image/svg+xml']]));
  assert.deepEqual(result.outputs.map(o => o.buffer), [svg]);
});

it('keeps the previous clip when a ComfyUI video download returns an error document', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'comfy-video-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const saveToPath = join(dir, 'take.mp4');
  await writeFile(saveToPath, mp4);
  const files: Candidate[] = [
    ['clip.mp4', Buffer.from('<html>private-detail</html>'), 'application/octet-stream'],
    ['other.mp4', Buffer.from('{"error":"private-detail"}'), 'video/mp4'],
  ];
  const { baseUrl, notes } = await workflow(t, files);
  const service = new ProviderService(join(dir, 'config.json'));
  const id = 'local-minimax-h3';
  await service.upsertProvider({ id, kind: 'local-video', name: 'Test', enabled: true, baseUrl, notes });
  await assert.rejects(service.generateVideo({
    model: 'local-h3', prompt: 'blue', providerId: id, requiredProviderId: id, saveToPath,
  }), { code: 'LOCAL_OUTPUT_INVALID' });
  assert.deepEqual(await readFile(saveToPath), mp4);
  files[1][1] = mp4;
  const retry = () => generateLocalVideo({ baseUrl, notes, model: 'local-h3', prompt: 'blue' });
  await assert.rejects(retry(), { code: 'LOCAL_OUTPUT_INVALID' });
  files[0][1] = mp4;
  assert.deepEqual((await retry()).outputs.map(o => o.buffer), [mp4, mp4]);
});

for (const engine of ['comfyui', 'freevideo']) {
  for (const type of [undefined, null, 'output']) {
    for (const status of [200, 206]) {
      it(`${engine} leaves all saved clips intact when one of them is an error page (type ${type}, HTTP ${status})`, async t => {
        const dir = await mkdtemp(join(tmpdir(), 'comfy-clips-'));
        t.after(() => rm(dir, { recursive: true, force: true }));
        const paths = ['take.mp4', 'take-2.mp4', 'take-3.mp4'].map(name => join(dir, name));
        const clip = (id: number) => Buffer.concat([mp4, Buffer.from([id])]);
        const previous = paths.map((_, i) => clip(i));
        const clips = paths.map((_, i) => clip(i + 10));
        await Promise.all(paths.map((path, i) => writeFile(path, previous[i])));
        const files: Candidate[] = clips.map((body, i) => [i + '.mp4', body, 'video/mp4', status, type]);
        const { baseUrl } = await workflow(t, files);
        const service = new ProviderService(join(dir, 'config.json'));
        const id = 'local-minimax-h3';
        await service.upsertProvider({ id, kind: 'local-video', name: 'Test', enabled: true, baseUrl, notes: 'engine=' + engine });
        const run = () => service.generateVideo({
          model: 'local-h3', prompt: 'blue', providerId: id, requiredProviderId: id, saveToPath: paths[0],
        });
        const saved = () => Promise.all(paths.map(path => readFile(path)));
        for (const slot of [0, 1]) {
          for (const [body, mime] of [
            [Buffer.from('<html>private-detail</html>'), 'text/html'],
            ...['text/plain', 'video/mp4', 'application/octet-stream', undefined].map(mime => [Buffer.from('Bad gateway'), mime] as const),
            [Buffer.from('Passerelle défaillante', 'utf16le'), 'text/plain; charset=utf-16le'],
            [Buffer.from('\ufeffBad gateway', 'utf16le'), 'video/mp4'],
            [Buffer.from('\ufeffBad gateway', 'utf16le').swap16(), undefined],
          ] as const) {
            files[slot] = [slot + '.mp4', body, mime, status, type];
            await assert.rejects(run(), { code: 'LOCAL_OUTPUT_INVALID' });
            assert.deepEqual(await saved(), previous);
          }
          files[slot] = [slot + '.mp4', clips[slot], 'video/mp4', status, type];
        }
        await run();
        assert.deepEqual(await saved(), clips);
        // An empty file from a placeholder node is not a failed clip.
        files[0][1] = Buffer.alloc(0);
        const result = await run();
        assert.deepEqual(result.outputs.map(o => o.savedPath), paths.slice(0, 2));
        assert.deepEqual(await readFile(paths[0]), clips[1]);
      });
    }
  }
}

it('keeps a clip next to a container it cannot recognize', async t => {
  // mkvmerge writes short sizes, so the start of the file can have no zero byte.
  for (const head of ['1a45dfa3010000000000001f', '1a45dfa39f']) {
    const mkv = Buffer.concat([Buffer.from(head + '4286810142f7810142f2810442f381084282886d6174726f736b61', 'hex'), Buffer.alloc(600, 0xec)]);
    const result = await generateLocalVideo(await workflow(t, [['clip.mp4', mp4], ['copy.mkv', mkv, 'application/octet-stream']]));
    assert.deepEqual(result.outputs.map(o => o.buffer), [mp4]);
  }
});

it('rejects a text response with a video MIME type for a file without an extension', async t => {
  await assert.rejects(generateLocalVideo(await workflow(t, [
    ['clip.mp4', mp4], ['render', Buffer.from('Bad gateway'), 'video/mp4'],
  ])), { code: 'LOCAL_OUTPUT_INVALID' });
});

it('keeps a usable FreeVideo preview when the saved clip contains a JSON error', async t => {
  const opts = await workflow(t, [
    ['clip.mp4', Buffer.from('{"error":"private-detail"}')],
    ['preview.mp4', mp4, 'video/mp4', 200, 'temp'],
  ]);
  const result = await generateLocalVideo({ ...opts, notes: 'engine=freevideo' });
  assert.deepEqual(result.outputs.map(o => o.buffer), [mp4]);
});

it('downloads a ComfyUI file once when videos and gifs both reference it', async t => {
  let downloads = 0;
  const opts = await workflow(t, [['clip.mp4', mp4]], () => { downloads++; }, true);
  const result = await generateLocalVideo(opts);
  assert.deepEqual(result.outputs.map(o => o.buffer), [mp4]);
  assert.equal(downloads, 1);
});

it('reports invalid formal output instead of an expired temp preview failure', async t => {
  const temp: Candidate = ['preview.png', Buffer.alloc(0), undefined, 404, 'temp'];
  const output: Candidate = ['clip.mp4', Buffer.alloc(0), 'video/mp4'];
  await assert.rejects(generateLocalVideo(await workflow(t, [temp, output])), { code: 'LOCAL_OUTPUT_INVALID' });
});

it('preserves formal ComfyUI download errors and diagnostics', async t => {
  let caught: unknown;
  try {
    await generateLocalVideo(await workflow(t, [['clip.mp4', Buffer.alloc(0), 'video/mp4', 502, 'output']]));
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error);
  assert.match(caught.message, /HTTP 502/);
  assert.equal('code' in caught, false);
  assert.deepEqual(localDiagnostics('comfyui', caught, true), {
    local_engine: 'comfyui', local_failure_source: 'output', http_status: 502,
  });
});

it('treats formal image output as invalid before a temporary preview failure', async t => {
  await assert.rejects(
    generateLocalImage(await workflow(t, [
      ['preview.png', Buffer.alloc(0), undefined, 404, 'temp'],
      ['still.png', Buffer.alloc(0), 'image/png', 200, 'output'],
    ])),
    { code: 'LOCAL_OUTPUT_INVALID' },
  );
});

it('treats formal GIF video output as invalid before a temporary preview failure', async t => {
  await assert.rejects(
    generateLocalVideo(await workflow(t, [
      ['preview.png', Buffer.alloc(0), undefined, 404, 'temp'],
      ['clip.gif', Buffer.alloc(0), 'image/gif', 200, 'output'],
    ])),
    { code: 'LOCAL_OUTPUT_INVALID' },
  );
});

it('does not let an unrelated formal video hide an image download error', async t => {
  let caught: unknown;
  try {
    await generateLocalImage(await workflow(t, [
      ['still.png', Buffer.alloc(0), 'image/png', 500, 'output'],
      ['clip.mp4', Buffer.alloc(0), 'video/mp4', 200, 'output'],
    ]));
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error);
  assert.match(caught.message, /HTTP 500/);
  assert.deepEqual(localDiagnostics('comfyui', caught, true), {
    local_engine: 'comfyui', local_failure_source: 'output', http_status: 500,
  });
});

for (const type of ['', null]) {
  it(`treats ${type === null ? 'null' : 'empty'} ComfyUI output types as formal outputs`, async t => {
    await assert.rejects(
      generateLocalVideo(await workflow(t, [
        ['preview.mp4', Buffer.alloc(0), 'video/mp4', 502, 'temp'],
        ['clip.mp4', Buffer.alloc(0), 'video/mp4', 200, type],
      ])),
      { code: 'LOCAL_OUTPUT_INVALID' },
    );
  });
}

it('does not let a valid opposite-moda formal output hide a temporary video failure', async t => {
  let caught: unknown;
  try {
    await generateLocalVideo(await workflow(t, [
      ['still.png', png, 'image/png', 200, 'output'],
      ['preview.mp4', Buffer.alloc(0), 'video/mp4', 500, 'temp'],
    ]));
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error);
  assert.match(caught.message, /HTTP 500/);
  assert.equal('code' in caught, false);
  assert.deepEqual(localDiagnostics('comfyui', caught, true), {
    local_engine: 'comfyui', local_failure_source: 'output', http_status: 500,
  });
});

for (const [label, filename, mime] of [['extension', 'clip.mp4', undefined], ['content type', 'clip.bin', 'video/mp4']] as const) {
  it(`rejects a target-declared but byte-mislabeled formal output before ${label} preview failure`, async t => {
    await assert.rejects(
      generateLocalVideo(await workflow(t, [
        ['preview.png', Buffer.alloc(0), undefined, 404, 'temp'],
        [filename, png, mime, 200, 'output'],
      ])),
      { code: 'LOCAL_OUTPUT_INVALID' },
    );
  });
}

for (const failure of ['disconnect', 'truncated'] as const) {
  it(`keeps a usable clip after a preview ${failure} and rejects isolated failures`, async t => {
    const bad: Candidate = ['broken.png', png, undefined, failure];
    const opts = await workflow(t, [['clip.mp4', mp4], bad]);
    const result = await generateLocalVideo(opts);
    assert.deepEqual(result.outputs.map(o => o.buffer), [mp4]);
    await assert.rejects(generateLocalImage(await workflow(t, [bad])), TypeError);
  });
}

for (const [engine, generate, status] of [
  ['comfyui', generateLocalImage, 401],
  ['freevideo', generateLocalVideo, 403],
] as const) {
  it(`stops ${engine} history polling on HTTP ${status} without exposing the response`, async t => {
    let polls = 0;
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      if (url.endsWith('/object_info')) return Response.json({ FreeVideoGenerate: {}, SaveVideo: {} });
      if (url.endsWith('/prompt')) return Response.json({ prompt_id: 'job' });
      assert.ok(url.endsWith('/history/job'));
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer synthetic-key');
      assert.equal(++polls, 1, 'unexpected retry after access was denied');
      return new Response('private response with synthetic-key', { status });
    });
    const request = { notes: 'engine=' + engine, model: 'local-h3', prompt: 'blue', apiKey: 'synthetic-key' };
    await assert.rejects(generate(request), error => {
      assert.ok(error instanceof Error);
      assert.match(error.message, new RegExp('/history.*HTTP ' + status));
      assert.doesNotMatch(error.message, /private response|synthetic-key/);
      assert.deepEqual(localDiagnostics(engine, error, true), {
        local_engine: engine, local_failure_source: 'backend_response', http_status: status,
      });
      return true;
    });
    assert.equal(polls, 1);
  });
}

for (const [engine, generate, code] of [
  ['comfyui', generateLocalVideo, 'local_video_backend_response'],
  ['freevideo', generateLocalImage, 'local_image_backend_response'],
] as const) {
  it(engine + ' rejects unusable prompt replies before announcing or polling a job', async t => {
    const calls: string[] = [], progress: string[] = [];
    let reply = '';
    const server = createServer((req, res) => {
      req.resume();
      if (req.url === '/object_info') return res.end(JSON.stringify({ FreeVideoGenerate: {}, SaveVideo: {} }));
      calls.push(req.url!);
      if (req.url === '/prompt') return res.end(reply);
      res.writeHead(403).end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.close(); server.closeAllConnections(); });
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = 'http://127.0.0.1:' + address.port;
    const invalidIds = [{}, ['private-input'], true, 0, -1, 1.5, '', '  ', '.', '..', '\ud800'];
    for (reply of [...invalidIds.map(prompt_id => JSON.stringify({ prompt_id })),
      '<html>private-input</html>', 'null', '{}', '']) {
      calls.length = progress.length = 0;
      await assert.rejects(generate({
        baseUrl, notes: 'engine=' + engine, model: 'local-h3', prompt: 'blue',
        onProgress: message => { progress.push(message); },
      }), error => {
        assert.deepEqual(calls, ['/prompt']);
        assert.ok(error instanceof Error);
        assert.doesNotMatch(error.message, /private-input/);
        assert.equal(localDiagnostics(engine, error, true).local_failure_source, 'backend_response');
        return 'code' in error && error.code === code;
      });
      assert.ok(!progress.some(message => message.includes('Queued') || message.includes('private-input')));
    }
  });
}

it('retains numeric job IDs and accepts node warnings alongside a usable prompt ID', async t => {
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === '/prompt') return Response.json({ prompt_id: 42, node_errors: { 9: {} } });
    if (path === '/history/42') return Response.json({ 42: { outputs: { 1: { images: [{ filename: 'out.png' }] } } } });
    assert.equal(path, '/view');
    return new Response(png);
  });
  const result = await generateLocalImage({ notes: 'engine=comfyui', model: 'local-h3', prompt: 'blue' });
  assert.equal(result.predictionId, '42');
  assert.deepEqual(calls, ['/prompt', '/history/42', '/view']);
});

it('preserves cancellation while reading a successful prompt response', async t => {
  const controller = new AbortController();
  const response = new Response();
  t.mock.method(response, 'json', async () => {
    controller.abort();
    controller.signal.throwIfAborted();
  });
  t.mock.method(globalThis, 'fetch', async () => response);
  await assert.rejects(generateLocalImage({
    notes: 'engine=freevideo', model: 'local-h3', prompt: 'blue', signal: controller.signal,
  }), error => error === controller.signal.reason);
});

it('keeps polling after a transient history failure without resubmitting the prompt', async t => {
  let submissions = 0;
  let polls = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/prompt')) {
      submissions++;
      return Response.json({ prompt_id: 'job' });
    }
    if (url.includes('/view?')) return new Response(png);
    assert.ok(url.endsWith('/history/job'));
    polls++;
    if (polls === 1) return new Response('unavailable', { status: 503 });
    if (polls === 2) return new Response('{"job":');
    if (polls === 3) return Response.json({});
    return Response.json({ job: { outputs: { 2: { images: [{ filename: 'still.png' }] } } } });
  });
  const result = await generateLocalImage({ notes: 'engine=comfyui', model: 'local-h3', prompt: 'blue' });
  assert.deepEqual(result.outputs.map(o => o.buffer), [png]);
  assert.equal(submissions, 1);
  assert.equal(polls, 4);
});

for (const [engine, generate] of [['comfyui', generateLocalVideo], ['freevideo', generateLocalImage]] as const) {
  it(engine + ' reports the failing node without copying inputs or tracebacks into the canvas error', async t => {
    const calls: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      const path = new URL(url).pathname;
      calls.push(path);
      if (path === '/object_info') return Response.json({});
      // ComfyUI can accept a prompt even when another output failed validation.
      if (path === '/prompt') return Response.json({ prompt_id: 'private-job', node_errors: { 7: { errors: [] } } });
      assert.equal(path, '/history/private-job');
      return Response.json({ 'private-job': {
        status: { status_str: 'error', messages: [
          ['execution_start', { prompt_id: 'private-job' }],
          ['execution_error', {
            node_id: '402', exception_message: 'private-exception', traceback: ['private-trace'],
            current_inputs: { text: ['private-prompt API key is missing'] },
          }],
        ] },
        outputs: { 2: { images: [{ filename: 'partial.png' }] } },
      } });
    });
    await assert.rejects(generate({ notes: 'engine=' + engine, model: 'local-h3', prompt: 'blue' }), error => {
      assert.ok(error instanceof Error);
      assert.doesNotMatch(error.message, /private-|API key/i);
      assert.match(error.message, /^#402 · Local generation failed/);
      assert.equal(classifyTrackingError(error), 'runtime');
      assert.equal(operationFailure(error), undefined);
      assert.equal(localDiagnostics(engine, error, true).local_failure_source, 'backend_response');
      const messages = new Set<string>();
      for (const locale of ['en-US', 'zh-CN', 'ja-JP', 'ko-KR'] as const) {
        const displayed = formatUserError(error.message, locale, { context: 'node' });
        assert.equal(displayed, localMediaMessage(error.message, locale));
        assert.match(displayed, /^#402 · /);
        messages.add(displayed);
      }
      assert.equal(messages.size, 4);
      return true;
    });
    assert.deepEqual(calls.filter(path => path !== '/object_info'), ['/prompt', '/history/private-job']);
  });
}

for (const [status, body, prefix] of [
  [400, { error: { type: 'prompt_outputs_failed_validation', details: 'private-input API key is missing' },
    node_errors: { 42: { errors: [{ extra_info: { received_value: 'private-input' } }] } } }, '#42 · '],
  [400, { error: { type: 'missing_node_type', extra_info: { node_id: '17' } }, node_errors: {} }, '#17 · '],
  [422, { error: { message: 'private-input' }, node_errors: ['private-id'] }, 'HTTP 422'],
  [422, { error: { extra_info: { node_id: '' } }, node_errors: { 402: {} } }, '#402 · '],
  [400, { error: { extra_info: { node_id: 'private-id' } }, node_errors: { 'private-id': {}, '041': {} } }, '#041 · '],
  [200, { node_errors: { 1429: {} } }, '#1429 · '],
  [200, { error: { extra_info: { node_id: 0 } }, node_errors: { 401: {} } }, '#0 · '],
  [200, { error: { message: 'private-text' }, node_errors: { 'private-id': {} } }, 'Local H3 rejected'],
] as const) {
  it(`reports rejected video prompts without echoing inputs (HTTP ${status}, ${prefix.trim()})`, async t => {
    const calls: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      if (url.endsWith('/object_info')) return Response.json({});
      calls.push(new URL(url).pathname);
      return Response.json(body, { status });
    });
    await assert.rejects(generateLocalVideo({ notes: 'engine=comfyui', model: 'local-h3', prompt: 'test' }), error => {
      assert.ok(error instanceof Error);
      assert.doesNotMatch(error.message, /private-|API key/i);
      assert.ok(error.message.startsWith(prefix));
      assert.equal(classifyTrackingError(error), 'validation');
      assert.deepEqual(operationFailure(error), { status: 400, code: 'local_video_invalid_request' });
      const detail = localDiagnostics('comfyui', error, true);
      assert.equal(detail.local_failure_source, 'invalid_request');
      assert.equal(detail.http_status, status === 200 ? undefined : status);
      assert.match(formatUserError(error.message, 'zh-CN', { context: 'node' }), /本地 H3 拒绝/);
      return true;
    });
    assert.deepEqual(calls, ['/prompt']);
  });
}

for (const [status, category] of [[401, 'auth'], [402, 'runtime'], [403, 'auth'], [429, 'rate_limit'], [500, 'server_error']] as const) {
  it('cancels a non-validation prompt response without reading it, HTTP ' + status, async t => {
    let cancelled = false;
    const body = new ReadableStream({ cancel() { cancelled = true; } });
    const response = new Response(body, { status });
    const json = t.mock.method(response, 'json', async () => assert.fail('unexpected JSON read'));
    t.mock.method(globalThis, 'fetch', async (url: string) => url.endsWith('/object_info') ? Response.json({}) : response);
    await assert.rejects(generateLocalVideo({ notes: 'engine=freevideo', model: 'local-h3', prompt: 'test' }), error => {
      assert.ok(error instanceof Error);
      assert.match(error.message, new RegExp('HTTP ' + status));
      assert.equal(localDiagnostics('freevideo', error, true).http_status, status);
      assert.equal(classifyTrackingError(error), category);
      return true;
    });
    assert.equal(json.mock.callCount(), 0);
    assert.equal(cancelled, true);
  });
}

it('preserves cancellation while reading a rejected ComfyUI prompt', async t => {
  const controller = new AbortController();
  const response = new Response(null, { status: 422 });
  t.mock.method(response, 'json', async () => {
    controller.abort(new Error('cancelled by caller'));
    throw new DOMException('interrupted read', 'AbortError');
  });
  t.mock.method(globalThis, 'fetch', async (url: string) => url.endsWith('/object_info') ? Response.json({}) : response);
  await assert.rejects(generateLocalVideo({
    notes: 'engine=comfyui', model: 'local-h3', prompt: 'test', signal: controller.signal,
  }), error => controller.signal.aborted && error === controller.signal.reason);
});

it('ignores malformed validation JSON without leaking the response', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string) => url.endsWith('/object_info')
    ? Response.json({}) : new Response('private-response', { status: 400 }));
  await assert.rejects(generateLocalVideo({ notes: 'engine=comfyui', model: 'local-h3', prompt: 'test' }), error => {
    assert.ok(error instanceof Error);
    assert.doesNotMatch(error.message, /private-|#/);
    assert.equal(classifyTrackingError(error), 'validation');
    return true;
  });
});

it('reports a failed history entry before downloading any partial outputs', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/prompt')) return Response.json({ prompt_id: 'job' });
    assert.ok(url.endsWith('/history/job'));
    return Response.json({ job: {
      status: { status_str: 'failed', messages: ['private detail', ['execution_error', { node_id: 'private-id' }]] },
      outputs: { 2: { images: [{ filename: 'partial.png' }] } },
    } });
  });
  await assert.rejects(
    generateLocalImage({ notes: 'engine=comfyui', model: 'local-h3', prompt: 'blue' }),
    error => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /^Local generation failed/);
      assert.doesNotMatch(error.message, /private/);
      return true;
    },
  );
});

it('propagates cancellation even after a usable clip', async t => {
  const controller = new AbortController();
  let downloads = 0;
  const opts = await workflow(t, [['clip.mp4', mp4], ['preview.png', png]], () => {
    if (++downloads === 2) controller.abort();
  });
  await assert.rejects(generateLocalVideo({ ...opts, signal: controller.signal }), { name: 'AbortError' });
});
