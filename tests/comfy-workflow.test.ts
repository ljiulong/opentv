import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { CanvasNode } from '../shared/types.ts';
import { getAllowedAspectRatios } from '../shared/model-capabilities.ts';
import { isolateLocalWorkflows } from './helpers/local-workflows.ts';
import { operationFailure } from '../server/workflows/http-jobs.ts';
import graph from '../scripts/local-h3/comfy-image.example.json' with { type: 'json' };
import { callOpenTvMcpTool, createDefaultMcpDeps } from '../server/mcp/tools.ts';
import { createWorkflowProviderAdapter, ProviderService } from '../server/providers/store.ts';
import { localDiagnostics } from '../server/providers/local-diagnostics.ts';
import { readComfyUploadName } from '../server/providers/comfy-output.ts';
import { generateLocalImage, generateLocalVideo, listLocalVideoModels } from '../server/providers/local-video.ts';
import { makeValidJpeg, makeValidPng, VALID_MP4_BUFFER, VALID_PNG_BUFFER } from './fixtures/media.ts';

const options = {
  baseUrl: 'http://127.0.0.1:8188', notes: 'engine=comfyui', model: 'local/minimax-h3-image',
  prompt: 'a "blue" bird\n{{SEED}}', negativePrompt: 'blur', aspectRatio: '9:16', seed: 0,
};

const videoOptions = {
  baseUrl: 'http://127.0.0.1:8188', notes: 'engine=comfyui', model: 'local/minimax-h3-fl2va',
  prompt: 'Title: "{{SEED}}"\n{{FIRST_FRAME}}', seed: 0, duration: 5,
};
const videoTemplate = `{"1":{"class_type":"Video","inputs":{
  "text":"shot: {{PROMPT}}","model":"{{MODEL}}","frames":{{FRAMES}},"fps":{{FPS}},"seed":{{SEED}},
  "size":"{{WIDTH}}x{{HEIGHT}}","label":"{{SEED}}","start":"{{FIRST_FRAME}}","end":"{{LAST_FRAME}}","ref":"{{REF_IMAGE_1}}"
}}}`;

function backend(t: TestContext, video = false, keepUploadName = false) {
  const requests: string[] = [];
  const prompts: unknown[] = [];
  const uploads: Buffer[] = [];
  const filenames: string[] = [];
  const mimeTypes: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const route = new URL(url).pathname;
    requests.push(route);
    if (route === '/system_stats' || route === '/health') return Response.json({ ready: true });
    if (route === '/object_info/MiniMaxH3ImageGenerate') return Response.json({ MiniMaxH3ImageGenerate: {} });
    if (init.method === 'OPTIONS') return new Response(null, { headers: { Allow: 'POST' } });
    if (route === '/upload/image') {
      const form = init.body as FormData;
      assert.equal(form.has('overwrite'), false, 'queued jobs may still need a file with the same name');
      const file = form.get('image') as File;
      filenames.push(file.name);
      mimeTypes.push(file.type);
      uploads.push(Buffer.from(await file.arrayBuffer()));
      if (keepUploadName) return Response.json({ name: file.name, subfolder: '' });
      const first = video ? 'start "{{LAST_FRAME}}".png' : 'ref "{{WIDTH}}".png';
      return Response.json({ name: uploads.length === 1 ? first : 'ref (1).png', subfolder: 'inputs' });
    }
    if (route === '/prompt') {
      prompts.push(JSON.parse(String(init.body)).prompt);
      return Response.json({ prompt_id: 'job' });
    }
    if (route === '/history/job') {
      const output = video ? { videos: [{ filename: 'clip.mp4' }] } : { images: [{ filename: 'out.png' }] };
      return Response.json({ job: { outputs: { 7: output } } });
    }
    if (route === '/view') return new Response(new Uint8Array(video ? VALID_MP4_BUFFER : VALID_PNG_BUFFER));
    assert.fail('Unexpected request to ' + route);
  });
  return { requests, prompts, uploads, filenames, mimeTypes };
}

const webp = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=', 'base64');

test('ComfyUI leaves room for collision suffixes on corrected frame names without changing local files', async t => {
  const { filenames, uploads } = backend(t, true);
  const dir = await mkdtemp(join(tmpdir(), 'long-frames-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const other = Buffer.from('UklGRhwAAABXRUJQVlA4TA8AAAAvAUAAAAcQ9Y/+ByKi/wEA', 'base64');
  for (const stem of ['a'.repeat(247), 'b'.repeat(251), '界'.repeat(83) + 'é']) {
    const image = join(dir, stem + '.png'), lastImage = join(dir, stem + '.jpg');
    await writeFile(image, webp);
    await writeFile(lastImage, other);
    await generateLocalVideo({ ...videoOptions, mode: 'first-last-frame', image, lastImage }, { OPENTV_LOCAL_H3_WORKFLOW: videoTemplate });
    for (const name of filenames.slice(-2)) {
      assert.match(name, /^.+\.webp$/);
      assert.ok(stem.startsWith(name.slice(0, -5)));
      assert.ok(Buffer.byteLength(name.replace(/\.webp$/, ' (1).webp')) <= 255);
    }
    assert.deepEqual(uploads.slice(-2), [webp, other]);
    assert.deepEqual(await readFile(image), webp);
    assert.deepEqual(await readFile(lastImage), other);
  }
});

test('upload replies preserve nested relative names and server-assigned suffixes', async () => {
  assert.equal(await readComfyUploadName(Response.json({ name: 'A:take.png' })), 'A:take.png');
  const name = 'take..2/  水面 (1) {{PROMPT}}.png';
  for (const subfolder of ['', null, '镜头 1/scene A', 'shots\\scene B']) {
    assert.equal(await readComfyUploadName(Response.json({ name, subfolder })), subfolder ? subfolder + '/' + name : name);
  }
});

for (const kind of ['image', 'video']) {
  test('ComfyUI keeps a POSIX filename with a colon in the ' + kind + ' graph', {
    skip: process.platform === 'win32' && 'Requires a colon in a local filename',
  }, async t => {
    const { prompts, filenames, uploads } = backend(t, kind === 'video', true);
    const dir = await mkdtemp(join(tmpdir(), 'comfy-frame-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const image = join(dir, 'A:take.png');
    await writeFile(image, VALID_PNG_BUFFER);
    const loader = { class_type: 'LoadImage', inputs: { image: kind === 'video' ? '{{FIRST_FRAME}}' : '{{REF_IMAGE_1}}' } };
    const spec = JSON.stringify({ 1: loader, 2: { class_type: 'CLIPTextEncode', inputs: { text: '{{PROMPT}}' } } });
    if (kind === 'video') await generateLocalVideo({ ...videoOptions, image }, { OPENTV_LOCAL_H3_WORKFLOW: spec });
    else await generateLocalImage({ ...options, referenceImages: [image] }, { OPENTV_LOCAL_H3_IMAGE_EDIT_WORKFLOW: spec });
    assert.deepEqual(filenames, ['A:take.png']);
    assert.deepEqual(uploads, [VALID_PNG_BUFFER]);
    assert.equal((prompts[0] as Record<string, { inputs: { image: string } }>)['1'].inputs.image, 'A:take.png');
  });
}

for (const engine of ['comfyui', 'freevideo'] as const) {
  test(engine + ' stops on an unusable upload name before sending another image or queuing a prompt', async t => {
    const notes = 'engine=' + engine;
    const calls: string[] = [];
    let reply = '';
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      const route = new URL(url).pathname;
      if (route === '/system_stats') return Response.json({ ready: true });
      calls.push(route);
      if (route === '/upload/image') return new Response(reply);
      assert.fail('Unexpected request to ' + route);
    });
    const edit = {
      1: { class_type: 'LoadImage', inputs: { image: '{{REF_IMAGE_1}}' } },
      2: { class_type: 'LoadImage', inputs: { image: '{{REF_IMAGE_2}}' } },
      3: { class_type: 'CLIPTextEncode', inputs: { text: '{{PROMPT}}' } },
    };
    const image = () => generateLocalImage({ ...options, notes, referenceImages: [VALID_PNG_BUFFER, webp] },
      { OPENTV_LOCAL_H3_IMAGE_EDIT_WORKFLOW: JSON.stringify(edit) });
    const video = () => generateLocalVideo({ ...videoOptions, notes, mode: 'first-last-frame', image: webp, lastImage: VALID_PNG_BUFFER },
      { OPENTV_LOCAL_H3_WORKFLOW: videoTemplate });
    const invalidPaths = [
      '..', '../ref.png', 'shots/..', 'shots\\..\\ref.png', '/ref.png', '\\ref.png',
      'C:\\ref.png', 'A:/take.png', '\\\\host\\ref.png', '\ud800', 'bad\0',
    ];
    const names = ['   ', '.', 'folder/', 'shots/.', 'shots\\', 'shots/  ', 7, true, ['private-input'], { filename: 'private-input' }, ...invalidPaths];
    const folders = [{ name: 'folder' }, ['inputs'], ...invalidPaths];
    for (reply of [
      ...names.map(name => JSON.stringify({ name })),
      ...folders.map(subfolder => JSON.stringify({ name: 'private-input.png', subfolder })),
      '{}', '<html>private-input</html>',
    ]) {
      for (const [kind, run] of [['image', image], ['video', video]] as const) {
        calls.length = 0;
        await assert.rejects(run(), error => {
          assert.deepEqual(calls, ['/upload/image']);
          assert.ok(error instanceof Error);
          assert.doesNotMatch(error.message, /private-input/);
          assert.equal(localDiagnostics(engine, error, true).local_failure_source, 'backend_response');
          return 'code' in error && error.code === 'local_' + kind + '_backend_response';
        });
      }
    }
  });
}

test('cancelling while reading the upload reply preserves the abort reason', async t => {
  const controller = new AbortController();
  const response = new Response();
  t.mock.method(response, 'json', async () => {
    controller.abort();
    controller.signal.throwIfAborted();
  });
  t.mock.method(globalThis, 'fetch', async () => response);
  await assert.rejects(generateLocalVideo({ ...videoOptions, image: webp, signal: controller.signal },
    { OPENTV_LOCAL_H3_WORKFLOW: videoTemplate }), error => error === controller.signal.reason);
});

test('ComfyUI edits upload buffered references with their encoded formats and original bytes', async t => {
  const { filenames, mimeTypes, uploads } = backend(t);
  const jpeg = makeValidJpeg();
  const edit = { 1: { class_type: 'CustomEdit', inputs: { text: '{{PROMPT}}', refs: ['{{REF_IMAGE_1}}', '{{REF_IMAGE_2}}'] } } };
  await generateLocalImage({ ...options, referenceImages: [jpeg, webp] }, { OPENTV_LOCAL_H3_IMAGE_EDIT_WORKFLOW: JSON.stringify(edit) });
  assert.deepEqual(uploads, [jpeg, webp]);
  assert.deepEqual(filenames, ['ref_1.jpg', 'ref_2.webp']);
  assert.deepEqual(mimeTypes, ['image/jpeg', 'image/webp']);
});

test('binds a ComfyUI image API graph once, preserving numeric fields, links and literal prompt text', async t => {
  const { prompts, requests } = backend(t);
  const result = await generateLocalImage(options, { OPENTV_LOCAL_H3_IMAGE_WORKFLOW: JSON.stringify(graph) });
  assert.deepEqual(requests, ['/system_stats', '/prompt', '/history/job', '/view']);
  assert.deepEqual(prompts, [{
    ...graph,
    '2': { ...graph['2'], inputs: { clip: ['1', 1], text: options.prompt } },
    '3': { ...graph['3'], inputs: { clip: ['1', 1], text: options.negativePrompt } },
    '4': { ...graph['4'], inputs: { width: 720, height: 1280, batch_size: 1 } },
    '5': { ...graph['5'], inputs: { ...graph['5'].inputs, seed: 0 } },
  }]);
  assert.equal(result.outputs[0].mimeType, 'image/png');
});

test('loads a graph from a path with spaces and binds the returned upload name without injecting H3 nodes', async t => {
  const { prompts, requests } = backend(t);
  const dir = await mkdtemp(join(tmpdir(), 'local workflow '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'image.json');
  const template = {
    ...graph,
    '2': { ...graph['2'], inputs: { clip: ['1', 1], text: 'Portrait: {{PROMPT}}' } },
    '4': { class_type: 'VAEEncode', inputs: { pixels: ['8', 0], vae: ['1', 2] } },
    '8': { class_type: 'LoadImage', inputs: { image: '{{REF_IMAGE_1}}' } },
  };
  await writeFile(path, JSON.stringify(template));
  await generateLocalImage({ ...options, referenceImages: [Buffer.from('ref')] }, { OPENTV_LOCAL_H3_IMAGE_EDIT_WORKFLOW: path, OPENTV_LOCAL_H3_IMAGE_WORKFLOW: 'unused.json' });
  assert.deepEqual(requests, ['/system_stats', '/upload/image', '/prompt', '/history/job', '/view']);
  const submitted = prompts[0] as typeof template;
  assert.deepEqual(Object.keys(submitted), Object.keys(template));
  assert.equal(submitted['2'].inputs.text, 'Portrait: ' + options.prompt);
  assert.deepEqual(submitted['8'], { class_type: 'LoadImage', inputs: { image: 'inputs/ref "{{WIDTH}}".png' } });
});

test('numbered edit inputs follow canvas order and reuse uploads for repeated slots', async t => {
  const { prompts, uploads, filenames } = backend(t);
  const edit = {
    '1': { class_type: 'LoadImage', inputs: { image: '{{REF_IMAGE_2}}' } },
    '2': { class_type: 'LoadImage', inputs: { image: '{{REF_IMAGE_1}}' } },
    '3': { class_type: 'CustomEdit', inputs: { text: '{{PROMPT}}', refs: ['{{REF_IMAGE_1}}', '{{REF_IMAGE_2}}'] } },
  };
  const referenceImages = [makeValidPng(255, 0, 0), makeValidPng(0, 0, 255)];
  await generateLocalImage({ ...options, referenceImages, prompt: 'literal {{REF_IMAGE_2}}' },
    { OPENTV_LOCAL_H3_IMAGE_EDIT_WORKFLOW: JSON.stringify(edit) });
  assert.deepEqual(uploads, referenceImages);
  assert.deepEqual(filenames, ['ref_1.png', 'ref_2.png']);
  const submitted = prompts[0] as typeof edit;
  const first = 'inputs/ref "{{WIDTH}}".png', second = 'inputs/ref (1).png';
  assert.equal(submitted['1'].inputs.image, second);
  assert.equal(submitted['2'].inputs.image, first);
  assert.deepEqual(submitted['3'].inputs, { text: 'literal {{REF_IMAGE_2}}', refs: [first, second] });
});

test('missing, extra or non-contiguous image slots fail before dispatch or upload', async t => {
  const { requests } = backend(t);
  let dispatched = 0;
  for (const [refs, slots] of [[2, [1]], [1, [1, 2]], [2, [1, 3]], [2, [1, 1]], [0, [2]], [1, [0]]] as const) {
    const edit = { '1': { class_type: 'CustomEdit', inputs: {
      text: '{{PROMPT}}', refs: slots.map(n => '{{REF_IMAGE_' + n + '}}'),
    } } };
    const spec = JSON.stringify(edit);
    await assert.rejects(generateLocalImage({
      ...options, referenceImages: Array(refs).fill(VALID_PNG_BUFFER), beforeDispatch: async () => { dispatched++; },
    }, { OPENTV_LOCAL_H3_IMAGE_EDIT_WORKFLOW: spec, OPENTV_LOCAL_H3_IMAGE_WORKFLOW: spec }), /REF_IMAGE/);
  }
  await assert.rejects(generateLocalImage({
    ...options, referenceImages: [VALID_PNG_BUFFER, VALID_PNG_BUFFER], beforeDispatch: async () => { dispatched++; },
  }, {}), /OPENTV_LOCAL_H3_IMAGE_EDIT_WORKFLOW/);
  assert.equal(dispatched, 0);
  assert.deepEqual(requests, []);
});

test('the video override alone leaves the built-in image graph intact', async t => {
  const { prompts } = backend(t);
  await generateLocalImage(options, { OPENTV_LOCAL_H3_WORKFLOW: 'missing-video.json' });
  assert.equal((prompts[0] as Record<string, { class_type: string }>)['1'].class_type, 'MiniMaxH3ImageGenerate');
});

test('invalid image workflows fail before upload or submission without leaking template contents', async t => {
  const { requests } = backend(t);
  for (const spec of ['{"private-text":', '{"nodes":[]}', '{}', 'private-text-handled-as-a-missing-file.json']) {
    await assert.rejects(generateLocalImage({ ...options, referenceImages: [Buffer.from('ref')] },
      { OPENTV_LOCAL_H3_IMAGE_EDIT_WORKFLOW: spec }), error => {
      assert.ok(error instanceof Error);
      assert.deepEqual(operationFailure(error), { status: 400, code: 'node_validation_error' });
      assert.match(error.message, /OPENTV_LOCAL_H3_IMAGE_EDIT_WORKFLOW/);
      assert.doesNotMatch(error.message, /private-text/);
      return true;
    });
  }
  assert.deepEqual(requests, []);
});

test('invalid ComfyUI video graphs leave the dispatch guard and input frames untouched', async t => {
  const { requests } = backend(t, true);
  let dispatched = 0;
  for (const spec of ['{"private-token":', 'private-token-missing-file.json', '{"nodes":[]}', '{}', '{"1":{"class_type":"Video","inputs":[]}}']) {
    await assert.rejects(generateLocalVideo({
      ...videoOptions, image: VALID_PNG_BUFFER, beforeDispatch: async () => { dispatched++; },
    }, { OPENTV_LOCAL_H3_WORKFLOW: spec }), error => {
      assert.ok(error instanceof Error);
      assert.deepEqual(operationFailure(error), { status: 400, code: 'node_validation_error' });
      assert.match(error.message, /OPENTV_LOCAL_H3_WORKFLOW/);
      assert.doesNotMatch(error.message, /private-token/);
      return true;
    });
  }
  assert.equal(dispatched, 0);
  assert.deepEqual(requests, []);
});

test('cancelling before or during the video graph read leaves the dispatch guard untouched', async t => {
  const { requests } = backend(t, true);
  const beforeDispatch = t.mock.fn(async () => {});
  for (const alreadyAborted of [true, false]) {
    const controller = new AbortController();
    if (alreadyAborted) controller.abort();
    const pending = generateLocalVideo({ ...videoOptions, signal: controller.signal, beforeDispatch },
      { OPENTV_LOCAL_H3_WORKFLOW: alreadyAborted ? '{}' : videoTemplate });
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
  }
  assert.equal(beforeDispatch.mock.callCount(), 0);
  assert.deepEqual(requests, []);
});

test('video placeholders bind once and repeated frames share the server filename within a job', async t => {
  const { requests, prompts } = backend(t, true);
  const start = VALID_PNG_BUFFER;
  const input = { ...videoOptions, image: start, lastImage: Buffer.from(start), referenceImages: [start] };
  const result = await generateLocalVideo(input, { OPENTV_LOCAL_H3_WORKFLOW: videoTemplate });
  assert.equal(result.outputs[0].mimeType, 'video/mp4');
  assert.deepEqual(prompts, [{ 1: { class_type: 'Video', inputs: {
    text: 'shot: ' + videoOptions.prompt, model: videoOptions.model, frames: 120, fps: 24, seed: 0, size: '1280x720', label: '0',
    start: 'inputs/start "{{LAST_FRAME}}".png', end: 'inputs/ref (1).png', ref: 'inputs/start "{{LAST_FRAME}}".png',
  } } }]);
  assert.deepEqual(requests, ['/upload/image', '/upload/image', '/prompt', '/history/job', '/view']);
});

test('a FreeVideo job uses the graph checked before dispatch even if the file changes', async t => {
  const { prompts } = backend(t, true);
  const dir = await mkdtemp(join(tmpdir(), 'comfy graph-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'workflow.json');
  await writeFile(file, videoTemplate);
  await generateLocalVideo({
    ...videoOptions, notes: 'engine=freevideo', beforeDispatch: () => writeFile(file, '{}'),
  }, { OPENTV_LOCAL_H3_WORKFLOW: file });
  assert.equal((prompts[0] as { 1: { class_type: string } })[1].class_type, 'Video');
});

for (const type of ['image', 'video'] as const) {
  test(`an external MCP ${type} run can reuse its key after repairing an invalid local graph`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'comfy-retry-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const video = type === 'video';
    const setting = video ? 'OPENTV_LOCAL_H3_WORKFLOW' : 'OPENTV_LOCAL_H3_IMAGE_WORKFLOW';
    const spec = join(root, type + ' graph.json');
    const configPath = join(root, 'config.json');
    const providerId = 'local-minimax-h3';
    Object.assign(isolateLocalWorkflows(t), { HOME: root, USERPROFILE: root, OPENTV_HOME: root,
      OPENTV_TELEMETRY: '0', [setting]: spec });
    await writeFile(configPath, JSON.stringify({ providers: [{
      id: providerId, name: 'Local', enabled: true, kind: 'local-video', baseUrl: options.baseUrl, notes: options.notes,
    }] }));
    const deps = createDefaultMcpDeps({ projectsRoot: root, configPath, transport: 'stdio' });
    const { project, canvas } = await deps.projectStore.createProject({ name: 'Retry' });
    const data = video ? {
      model: videoOptions.model, mode: 'image-to-video',
      inputAssets: [await deps.projectStore.saveAssetBuffer(project.id, {
        filename: 'input.png', role: 'first_frame', buffer: VALID_PNG_BUFFER,
      })],
    } : { model: options.model };
    const { node } = await deps.projectStore.addNode(project.id, canvas.id, {
      type, data: { ...data, providerId, prompt: 'Rain' },
    });
    const { requests } = backend(t, video);
    const run = () => callOpenTvMcpTool('opentv_run_node', {
      projectId: project.id, canvasId: canvas.id, nodeId: node.id, idempotencyKey: 'retry',
    }, deps);
    await writeFile(spec, '{}');
    const invalid = await run();
    assert.equal(invalid.isError, true);
    const failed = await deps.projectStore.getCanvas(project.id, canvas.id);
    assert.match(failed.nodes.find(n => n.id === node.id)?.data.errorMessage ?? '', new RegExp(setting));
    assert.deepEqual(requests, []);
    await writeFile(spec, video ? '\uFEFF' + videoTemplate : JSON.stringify(graph));
    const repaired = await run();
    assert.ok(!repaired.isError, JSON.stringify(repaired.content));
    assert.equal((await run()).isError, true);
    assert.deepEqual(requests, [...(video ? ['/upload/image'] : ['/system_stats']), '/prompt', '/history/job', '/view']);
  });
}

test('the image dispatch guard runs before any upload or generation request', async t => {
  const { requests } = backend(t);
  const stopped = new Error('cancelled before dispatch');
  const beforeDispatch = async () => { throw stopped; };
  for (const engine of ['comfyui', 'freevideo', 'tela', 'sglang']) {
    const input = { ...options, notes: 'engine=' + engine, beforeDispatch };
    await assert.rejects(generateLocalImage(input, {}), err => err === stopped);
  }
  const edit = { ...graph, '8': { class_type: 'LoadImage', inputs: { image: '{{REF_IMAGE_1}}' } } };
  await assert.rejects(generateLocalImage({ ...options, beforeDispatch, referenceImages: [VALID_PNG_BUFFER] },
    { OPENTV_LOCAL_H3_IMAGE_EDIT_WORKFLOW: JSON.stringify(edit) }), err => err === stopped);
  assert.deepEqual(requests, [
    '/system_stats', '/object_info/MiniMaxH3ImageGenerate',
    '/system_stats', '/object_info/MiniMaxH3ImageGenerate',
    '/health', '/v1/images/generations', '/health', '/v1/images/generations', '/system_stats',
  ]);
});

test('rejects missing prompt and mismatched references before sending any data', async t => {
  const { requests } = backend(t);
  const plain = { '1': { class_type: 'CLIPTextEncode', inputs: { '{{PROMPT}}': 'static text' } } };
  const withRef = { ...graph, '8': { class_type: 'LoadImage', inputs: { image: '{{REF_IMAGE_1}}' } } };
  const env = (template: unknown) => ({
    OPENTV_LOCAL_H3_IMAGE_WORKFLOW: JSON.stringify(template),
    OPENTV_LOCAL_H3_IMAGE_EDIT_WORKFLOW: JSON.stringify(template),
  });
  await assert.rejects(generateLocalImage(options, env(plain)), /PROMPT/);
  await assert.rejects(generateLocalImage(options, env(withRef)), /REF_IMAGE_1/);
  await assert.rejects(generateLocalImage({ ...options, referenceImages: [Buffer.from('ref')] }, env(graph)), /REF_IMAGE_1/);
  assert.deepEqual(requests, []);
});

async function localService(t: TestContext, notes = options.notes) {
  const dir = await mkdtemp(join(tmpdir(), 'comfy-service-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = isolateLocalWorkflows(t);
  const service = new ProviderService(join(dir, 'config.json'));
  const id = 'local-minimax-h3';
  await service.upsertProvider({ id, kind: 'local-video', name: 'Local', enabled: true,
    baseUrl: options.baseUrl, notes });
  return { service, id, env };
}

for (const video of [false, true]) {
  test('non-finite seeds fall back to a numeric seed in a custom ' + (video ? 'video' : 'image') + ' workflow', async t => {
    const { prompts } = backend(t, video);
    const { service, id, env } = await localService(t);
    env.OPENTV_LOCAL_H3_WORKFLOW = videoTemplate;
    env.OPENTV_LOCAL_H3_IMAGE_WORKFLOW = JSON.stringify(graph);
    for (const seed of [NaN, Infinity, -Infinity, 0]) {
      const request = { providerId: id, prompt: 'Rain', extraParams: { seed } };
      if (video) await service.generateVideo({ ...request, model: videoOptions.model });
      else await service.generateImage({ ...request, model: options.model });
      const submitted = prompts.at(-1) as Record<string, { inputs: { seed: number } }>;
      const actual = submitted[video ? '1' : '5'].inputs.seed;
      assert.ok(Number.isFinite(actual));
      if (seed === 0) assert.equal(actual, 0);
    }
  });
}

test('invalid video reference slots fail before dispatch or upload', async t => {
  const { requests } = backend(t, true);
  const { service, id, env } = await localService(t);
  const beforeDispatch = t.mock.fn(async () => {});
  const request = {
    providerId: id, model: 'local/minimax-h3-ref2va', mode: 'reference-to-video', prompt: 'shot',
    referenceImages: [makeValidPng(), makeValidPng(0, 0, 255)], beforeDispatch,
  };
  env.OPENTV_LOCAL_H3_WORKFLOW = JSON.stringify({
    1: { class_type: 'Video', inputs: { text: '{{PROMPT}}' }, _meta: { title: '{{REF_IMAGE_1}}' } },
  });
  await assert.rejects(service.generateVideo({ ...request, referenceImages: [request.referenceImages[0]] }), /REF_IMAGE_1/);
  for (const slots of [[], [1], [1, 1], [1, 3], [0, 1], [1, 2, 3]]) {
    env.OPENTV_LOCAL_H3_WORKFLOW = JSON.stringify({
      1: { class_type: 'Video', inputs: { refs: slots.map(n => '{{REF_IMAGE_' + n + '}}') },
        _meta: { title: '{{REF_IMAGE_2}}' } },
    });
    await assert.rejects(service.generateVideo(request), /OPENTV_LOCAL_H3_WORKFLOW.*REF_IMAGE_1/);
  }
  assert.equal(beforeDispatch.mock.callCount(), 0);
  assert.deepEqual(requests, []);
});

test('a registered local model checks its custom graph even for one reference during preflight', async t => {
  const { requests } = backend(t, true);
  const { service, id, env } = await localService(t);
  const model = 'studio-video';
  const mode = 'reference-to-video';
  await service.upsertProvider({ id, kind: 'local-video', name: 'Local', enabled: true, baseUrl: options.baseUrl,
    notes: options.notes, customModels: [model, 'local/studio-video'].map(name => ({
      id: name, providerId: id, providerKind: 'local-video', name, displayName: name,
      modality: 'video', categories: [], costTier: 'standard', supportedModes: [mode], supportsReferenceImages: true,
    })) });
  env.OPENTV_LOCAL_H3_WORKFLOW = JSON.stringify({
    1: { class_type: 'Video', inputs: { refs: ['{{REF_IMAGE_1}}', '{{REF_IMAGE_2}}'] } },
  });
  const node: CanvasNode = { id: 'shot', type: 'video', position: { x: 0, y: 0 },
    data: { label: 'Shot', nodeType: 'video', status: 'idle', model, mode, providerId: id } };
  const adapter = createWorkflowProviderAdapter(service);
  const check = (referenceImages: string[]) => adapter.validateMediaBindings([node], undefined,
    new Map([[node.id, { mode, videoInputs: { referenceImages } }]]), true);
  await assert.rejects(check(['a.png']), /REF_IMAGE_1/);
  await check(['a.png', 'b.png']);
  node.data.providerId = undefined;
  node.data.model = 'local/studio-video';
  await assert.rejects(check(['a.png']), /REF_IMAGE_1/);
  await check(['a.png', 'b.png']);
  assert.deepEqual(requests, []);
});

for (const engine of ['comfyui', 'freevideo']) {
  test(engine + ' uploads canvas frames by content while preserving matching filenames', async t => {
    const { filenames, mimeTypes, uploads } = backend(t, true);
    const { service, id, env } = await localService(t, 'engine=' + engine);
    env.OPENTV_LOCAL_H3_WORKFLOW = videoTemplate;
    const dir = await mkdtemp(join(tmpdir(), 'canvas frames-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const firstFramePath = join(dir, 'opening.frame.png'), lastFramePath = join(dir, 'end.JPEG');
    const first = makeValidJpeg(1), last = makeValidJpeg(2);
    await writeFile(firstFramePath, first);
    await writeFile(lastFramePath, last);
    await createWorkflowProviderAdapter(service).generateVideo({
      providerId: id, model: videoOptions.model, mode: 'first-last-frame', prompt: 'shot', firstFramePath, lastFramePath,
    });
    assert.deepEqual(uploads, [first, last]);
    assert.deepEqual(filenames, ['opening.frame.jpg', 'end.JPEG']);
    assert.deepEqual(mimeTypes, ['image/jpeg', 'image/jpeg']);
  });

  test(engine + ' ignores unused reference slots for a first/last-frame shot', async t => {
    const { prompts, uploads } = backend(t, true);
    const { service, id, env } = await localService(t, 'engine=' + engine);
    env.OPENTV_LOCAL_H3_WORKFLOW = JSON.stringify({
      1: { class_type: 'LoadImage', inputs: { image: '{{FIRST_FRAME}}' } },
      2: { class_type: 'LoadImage', inputs: { image: '{{LAST_FRAME}}' } },
      3: { class_type: 'Video', inputs: { start: ['1', 0], end: ['2', 0] } },
      4: { class_type: 'Video', inputs: { refs: ['{{REF_IMAGE_1}}', '{{REF_IMAGE_2}}'] } },
    });
    const first = makeValidPng(), last = makeValidPng(0, 0, 255);
    await service.generateVideo({ providerId: id, model: videoOptions.model, mode: 'first-last-frame', prompt: 'shot',
      image: first, lastImage: last, referenceImages: [first, last] });
    assert.deepEqual(uploads, [first, last]);
    const graph = prompts[0] as Record<string, { inputs: { image: string } }>;
    assert.equal(graph['1'].inputs.image, 'inputs/start "{{LAST_FRAME}}".png');
    assert.equal(graph['2'].inputs.image, 'inputs/ref (1).png');
  });

  test(engine + ' binds numbered video references in canvas order even when the graph reads them in reverse', async t => {
    const { uploads, prompts, requests } = backend(t, true);
    const { service, id, env } = await localService(t, 'engine=' + engine);
    const adapter = createWorkflowProviderAdapter(service);
    const model = 'local/minimax-h3-ref2va';
    const mode = 'reference-to-video';
    const node: CanvasNode = { id: 'shot', type: 'video', position: { x: 0, y: 0 },
      data: { label: 'Shot', nodeType: 'video', status: 'idle', model, mode, providerId: id } };
    const dir = await mkdtemp(join(tmpdir(), 'video refs-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const paths = ['a.png', 'b.png'].map(name => join(dir, name));
    const images = [makeValidPng(), makeValidPng(0, 0, 255)];
    for (const [i, path] of paths.entries()) await writeFile(path, images[i]);
    const workflow = '{"1":{"class_type":"LoadImage","inputs":{"image":"{{REF_IMAGE_2}}"}},' +
      '"2":{"class_type":"LoadImage","inputs":{"image":"{{REF_IMAGE_1}}"}},' +
      '"3":{"class_type":"Video","inputs":{"fps":{{FPS}},"text":"{{PROMPT}}","labels":["again: {{REF_IMAGE_2}}"]}}}';
    const file = join(dir, 'video.json');
    env.OPENTV_LOCAL_H3_WORKFLOW = file;
    const check = (referenceImages: string[]) => adapter.validateMediaBindings([node], undefined,
      new Map([[node.id, { mode, videoInputs: { referenceImages } }]]), true);
    const single = paths.slice(0, 1);
    await writeFile(file, '{"1":{"class_type":"Video","inputs":{"text":"{{PROMPT}}"}}}');
    await assert.rejects(check(single), /REF_IMAGE_1/);
    await writeFile(file, videoTemplate);
    await check(single);
    await writeFile(file, workflow);
    await assert.rejects(check(single), /REF_IMAGE_1/);
    await check(paths);
    await writeFile(file, videoTemplate);
    await assert.rejects(adapter.generateVideo({
      providerId: id, model, mode, prompt: 'changed graph', referenceImagePaths: paths,
    }), /REF_IMAGE_1/);
    assert.deepEqual(requests, []);
    await writeFile(file, workflow);
    await adapter.generateVideo({ providerId: id, model, mode, prompt: 'literal {{REF_IMAGE_2}}', referenceImagePaths: paths });
    assert.deepEqual(uploads, images);
    assert.deepEqual(prompts, [{
      1: { class_type: 'LoadImage', inputs: { image: 'inputs/ref (1).png' } },
      2: { class_type: 'LoadImage', inputs: { image: 'inputs/start "{{LAST_FRAME}}".png' } },
      3: { class_type: 'Video', inputs: { fps: 24, text: 'literal {{REF_IMAGE_2}}', labels: ['again: inputs/ref (1).png'] } },
    }]);
  });

  test(engine + ' maps the selected canvas ratio to custom video graph dimensions', async t => {
    const { prompts } = backend(t, true);
    const notes = 'engine=' + engine;
    const { service, id, env } = await localService(t, notes);
    const model = 'studio-video';
    const cases = [
      ['2:3', 720, 1088], ['21:9', 1680, 720], ['2.39:1', 1728, 720], ['auto', 1280, 720],
    ] as const;
    await service.upsertProvider({ id, kind: 'local-video', name: 'Local', enabled: true, baseUrl: options.baseUrl, notes,
      customModels: [{
        id: model, providerId: id, providerKind: 'local-video', name: model, displayName: model,
        modality: 'video', categories: [], costTier: 'standard', supportedModes: ['text-to-video'],
        capabilities: { aspectRatios: cases.map(([ratio]) => ratio) },
      }] });
    const allowed = getAllowedAspectRatios('video', (await service.resolveModel(model, 'video', id)).model);
    const adapter = createWorkflowProviderAdapter(service);
    env.OPENTV_LOCAL_H3_WORKFLOW = '{"1":{"class_type":"Video","inputs":{"width":{{WIDTH}},"height":{{HEIGHT}},"text":"{{PROMPT}}"}}}';
    for (const [aspectRatio, width, height] of cases) {
      assert.ok(allowed.includes(aspectRatio), aspectRatio);
      await adapter.generateVideo({ model, providerId: id, prompt: 'shot', aspectRatio, resolution: '720p' });
      assert.deepEqual(prompts.at(-1), { 1: { class_type: 'Video', inputs: { width, height, text: 'shot' } } }, aspectRatio);
    }
  });

  test(engine + ' binds the canvas negative prompt once in a custom video graph', async t => {
    const { prompts } = backend(t, true);
    const { service, id, env } = await localService(t, 'engine=' + engine);
    const adapter = createWorkflowProviderAdapter(service);
    env.OPENTV_LOCAL_H3_WORKFLOW = JSON.stringify({
      1: { class_type: 'Video', inputs: {
        text: '{{PROMPT}}', negative: '{{NEGATIVE_PROMPT}}', label: 'avoid: {{NEGATIVE_PROMPT}}',
      } },
    });
    const prompt = 'Rain {{NEGATIVE_PROMPT}}';
    for (const negativePrompt of ['blur, "watermark"\n{{PROMPT}} {{SEED}}', undefined]) {
      await adapter.generateVideo({ model: videoOptions.model, providerId: id, prompt, negativePrompt });
      assert.deepEqual(prompts.at(-1), {
        1: { class_type: 'Video', inputs: {
          text: prompt, negative: negativePrompt ?? '', label: 'avoid: ' + (negativePrompt ?? ''),
        } },
      });
    }
  });
}

test('the workflow adapter preserves negative prompts and explicit image seeds including zero', async t => {
  const { prompts } = backend(t);
  const { service, id } = await localService(t);
  const adapter = createWorkflowProviderAdapter(service);
  for (const seed of [0, 1]) {
    await adapter.generateImage({ providerId: id, requiredProviderId: id, model: options.model,
      prompt: options.prompt, negativePrompt: options.negativePrompt, seed });
  }
  const submitted = prompts as Array<Record<string, { inputs: Record<string, unknown> }>>;
  assert.deepEqual(submitted.map(graph => graph['1'].inputs.seed), [0, 1]);
  assert.equal(submitted[0]['1'].inputs.negative_prompt, options.negativePrompt);
});

test('custom edits only upload optional character images when the whole set fits', async t => {
  const { prompts, uploads } = backend(t);
  const root = await mkdtemp(join(tmpdir(), 'comfy-characters-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const character = join(root, 'character.png');
  await writeFile(character, VALID_PNG_BUFFER);
  Object.assign(isolateLocalWorkflows(t), { OPENTV_LOCAL_H3_IMAGE_WORKFLOW: JSON.stringify(graph),
    OPENTV_LOCAL_H3_IMAGE_EDIT_WORKFLOW: JSON.stringify({
      1: { class_type: 'Edit', inputs: { text: '{{PROMPT}}', image: '{{REF_IMAGE_1}}' } },
    }) });
  const service = new ProviderService(join(root, 'config.json'));
  const providerId = 'local-minimax-h3';
  await service.upsertProvider({ id: providerId, kind: 'local-video', name: 'Local', enabled: true,
    baseUrl: options.baseUrl, notes: options.notes });
  const request = { providerId, model: options.model, prompt: 'Rain', consistencyImagePaths: [character] };
  const direct = makeValidPng(255, 0, 0);
  const fallback = await service.generateImage({ ...request, consistencyImagePaths: [character, join(root, 'unused.png')] });
  assert.equal(fallback.imageEdited, false);
  assert.deepEqual(uploads, []);
  const edit = await service.generateImage({ ...request, referenceImages: [direct] });
  const locked = await service.generateImage(request);
  assert.equal(edit.imageEdited, true);
  assert.equal(locked.imageEdited, true);
  assert.deepEqual(uploads, [direct, VALID_PNG_BUFFER]);
  assert.deepEqual(prompts.map(p => (p as Record<string, { class_type: string }>)['1'].class_type),
    [graph['1'].class_type, 'Edit', 'Edit']);
});

test('only an edit workflow enables image references for ComfyUI and FreeVideo', () => {
  const modes = (engine: string, env: NodeJS.ProcessEnv) => listLocalVideoModels({
    id: 'local-minimax-h3', name: 'Local', enabled: true, kind: 'local-video', notes: 'engine=' + engine,
  }, env).find(m => m.modality === 'image')?.supportedModes;
  const edit = { OPENTV_LOCAL_H3_IMAGE_EDIT_WORKFLOW: 'edit.json' };
  for (const engine of ['comfyui', 'freevideo']) {
    assert.deepEqual(modes(engine, {}), ['text-to-image']);
    assert.deepEqual(modes(engine, { OPENTV_LOCAL_H3_IMAGE_WORKFLOW: 'text.json' }), ['text-to-image']);
    assert.deepEqual(modes(engine, edit), ['text-to-image', 'image-to-image']);
  }
  assert.deepEqual(modes('sglang', edit), ['text-to-image']);
  assert.deepEqual(modes('tela', {}), ['text-to-image', 'image-to-image']);
});
