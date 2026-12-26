import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clientProject } from '../server/projects/store.ts';
import { resolveEffectiveNodeSpecs } from '../shared/canvas-node-specs.ts';
import { resolveCanvasVideoMode } from '../shared/node-validation.ts';
import { videoOrderInputKey, videoOrderInputsChanged } from '../shared/video-order-inputs.ts';
import type { AspectRatio, CanvasDocument, CanvasEdge, CanvasNode, ModelDescriptor, ProjectMetadata, VideoOrder } from '../shared/types.ts';

const project = { aspectRatio: '9:16' as const, entities: [] };

function film(data: Partial<CanvasNode['data']> = {}): CanvasNode {
  return {
    id: 'film', type: 'video', position: { x: 0, y: 0 },
    data: {
      label: 'Film', nodeType: 'video', status: 'idle', mode: 'image-to-video', model: 'opendesign:seedance-2-5-flash',
      prompt: 'a', durationSec: 5, resolution: '720p', ...data,
    },
  };
}

function canvasWith(node: CanvasNode, frame = 'assets/frame-1.png'): CanvasDocument {
  const image: CanvasNode = {
    id: 'frame', type: 'image', position: { x: 0, y: 0 },
    data: {
      label: 'Frame', nodeType: 'image', status: 'completed',
      outputAssets: [{ id: 'img-1', kind: 'image', relativePath: frame, name: 'frame.png', createdAt: '' }],
    },
  };
  return {
    id: 'c1', projectId: 'p1', name: 'Canvas', nodes: [image, node],
    edges: [{ id: 'e1', source: 'frame', target: 'film' }],
  } as unknown as CanvasDocument;
}

function orderFor(node: CanvasNode, canvas = canvasWith(node)): Pick<VideoOrder, 'inputKey' | 'take'> {
  return {
    inputKey: videoOrderInputKey(project, canvas, node),
    take: { id: 't1', createdAt: '', prompt: 'a', modelId: node.data.model },
  };
}

test('video order inputs: unchanged requests and prompt edits keep checking the original order', () => {
  const node = film();
  const order = orderFor(node);
  assert.equal(videoOrderInputsChanged(order, project, canvasWith(node), node), false);
  const edited = film({ prompt: 'a different prompt' });
  assert.equal(videoOrderInputsChanged(order, project, canvasWith(edited), edited), false);
  const upper = film({ resolution: '720P' });
  assert.equal(videoOrderInputsChanged(order, project, canvasWith(upper), upper), false, 'resolution case');
  const prefixless = film({ model: 'seedance-2-5-flash' });
  assert.equal(videoOrderInputsChanged(order, project, canvasWith(prefixless), prefixless), false);
});

test('video order inputs: model, duration, resolution, ratio and first frame changes are new requests', () => {
  const order = orderFor(film());
  for (const change of [
    { model: 'opendesign:magi-2' }, { durationSec: 10 }, { resolution: '1080p' }, { aspectRatio: '16:9' as const },
    { generateAudio: true },
  ]) {
    const node = film(change);
    assert.equal(videoOrderInputsChanged(order, project, canvasWith(node), node), true, JSON.stringify(change));
  }
  const node = film();
  assert.equal(videoOrderInputsChanged(order, project, canvasWith(node, 'assets/frame-2.png'), node), true, 'first frame');
});

test('video order inputs: older orders without a key only compare an explicit model', () => {
  const legacy = { take: { id: 't1', createdAt: '', prompt: 'a', modelId: 'opendesign:seedance-2-5-flash' } };
  const same = film({ durationSec: 10 });
  assert.equal(videoOrderInputsChanged(legacy, project, canvasWith(same), same), false);
  const unset = film({ model: undefined });
  assert.equal(videoOrderInputsChanged(legacy, project, canvasWith(unset), unset), false);
  const magi = film({ model: 'opendesign:magi-2' });
  assert.equal(videoOrderInputsChanged(legacy, project, canvasWith(magi), magi), true);
});

test('a legacy keyless AtlasCloud selection with a platform receipt is unchanged', () => {
  const node = film({ providerId: 'atlascloud' });
  const order = orderFor(node);
  order.take.providerId = 'opendesign-account';
  assert.equal(order.inputKey, '["seedance-2-5-flash","image-to-video",5,"720p","9:16",[["","image","assets/frame-1.png"]],false]');
  assert.equal(videoOrderInputsChanged(order, project, canvasWith(node), node), false);
  assert.equal(videoOrderInputsChanged({ take: order.take }, project, canvasWith(node), node), false);
});

test('effective node specs stay aligned with upstream resolveCanvasVideoMode and execution defaults', () => {
  const flfModel: ModelDescriptor = {
    id: 'opendesign:kling-4.5-preview', name: 'kling-4.5-preview', displayName: 'Kling 4.5',
    providerId: 'opendesign-account', providerKind: 'opendesign-account', modality: 'video',
    available: true, categories: ['TEXT-TO-VIDEO', 'IMAGE-TO-VIDEO', 'FIRST-LAST-FRAME'], costTier: 'standard',
    supportedModes: ['text-to-video', 'image-to-video', 'first-last-frame'],
    capabilities: { durations: [8, 10], defaultDuration: 10, resolutions: ['1080p'], defaultResolution: '1080p', aspectRatios: ['16:9'], defaultAspectRatio: '16:9' },
  };
  const imgNode = (id: string, rel: string): CanvasNode => ({
    id, type: 'image', position: { x: 0, y: 0 },
    data: { label: id, nodeType: 'image', status: 'completed', outputAssets: [{ id, kind: 'image', name: rel, relativePath: rel, createdAt: '' }] },
  });
  const makeDoc = (data: CanvasNode['data'], edges: CanvasEdge[]) => {
    const node: CanvasNode = { id: 'vid', type: 'video', position: { x: 200, y: 0 }, data };
    const doc = { id: 'c1', projectId: 'p1', name: 'C', nodes: [imgNode('i1', 'assets/1.png'), imgNode('i2', 'assets/2.png'), node], edges } as unknown as CanvasDocument;
    return { doc, node };
  };
  const fullCat = [flfModel];

  const oneFrame = makeDoc({ label: 'V', nodeType: 'video', status: 'idle', model: flfModel.id, prompt: 'Pan' }, [{ id: 'e1', source: 'i1', target: 'vid' }]);
  assert.equal(resolveEffectiveNodeSpecs(oneFrame.node, { canvas: oneFrame.doc, catalog: fullCat }).mode, 'image-to-video');

  // Unmodeled 2-image nodes follow upstream resolveCanvasVideoMode (image-to-video) rather than diverging into first-last-frame.
  const twoFrames = makeDoc({ label: 'V', nodeType: 'video', status: 'idle', model: flfModel.id, prompt: 'Arc' }, [
    { id: 'e1', source: 'i1', target: 'vid', targetHandle: 'first_frame' },
    { id: 'e2', source: 'i2', target: 'vid', targetHandle: 'last_frame' },
  ]);
  const expectedTwoFrameMode = resolveCanvasVideoMode(twoFrames.doc, twoFrames.node, true, undefined, false, fullCat);
  assert.equal(expectedTwoFrameMode, 'image-to-video');
  assert.equal(resolveEffectiveNodeSpecs(twoFrames.node, { canvas: twoFrames.doc, catalog: fullCat }).mode, expectedTwoFrameMode);

  const explicitFlf = makeDoc({ label: 'FLF', nodeType: 'video', status: 'idle', mode: 'first-last-frame', model: flfModel.id, prompt: 'Arc' }, [
    { id: 'e1', source: 'i1', target: 'vid' },
    { id: 'e2', source: 'i2', target: 'vid' },
  ]);
  assert.equal(resolveEffectiveNodeSpecs(explicitFlf.node, { canvas: explicitFlf.doc, catalog: fullCat }).mode, 'first-last-frame');

  const defDoc = makeDoc({ label: 'Def', nodeType: 'video', status: 'idle', model: flfModel.id, prompt: 'Sunrise' }, []);
  assert.deepEqual(resolveEffectiveNodeSpecs(defDoc.node, { canvas: defDoc.doc, catalog: fullCat, projectAspectRatio: '9:16', preserveInvalidSaved: true }), {
    mode: 'text-to-video', aspectRatio: '16:9', resolution: '1080p', durationSec: 10,
  });
  const cinemaSpecs = resolveEffectiveNodeSpecs(
    { ...defDoc.node, data: { ...defDoc.node.data, aspectRatio: '2.39:1', durationSec: 3 } },
    { canvas: defDoc.doc, catalog: fullCat, preserveInvalidSaved: true },
  );
  assert.equal(cinemaSpecs.aspectRatio, '2.39:1');
  assert.equal(cinemaSpecs.durationSec, 3);
});

test('video order keys stay isomorphic across server and Studio-serialized receipts for missing specs and ratio changes', () => {
  const fixed16x9Model: ModelDescriptor = {
    id: 'opendesign:kling-4.5-preview', name: 'kling-4.5-preview', displayName: 'Kling 4.5',
    providerId: 'opendesign-account', providerKind: 'opendesign-account', modality: 'video',
    available: true, categories: ['TEXT-TO-VIDEO', 'IMAGE-TO-VIDEO', 'FIRST-LAST-FRAME'], costTier: 'standard',
    supportedModes: ['text-to-video', 'image-to-video', 'first-last-frame'],
    capabilities: { durations: [8, 10], defaultDuration: 10, resolutions: ['1080p'], defaultResolution: '1080p', aspectRatios: ['16:9'], defaultAspectRatio: '16:9' },
  };
  const dualRatioModel: ModelDescriptor = {
    id: 'opendesign:kling-dual-ratio', name: 'kling-dual-ratio', displayName: 'Kling Dual',
    providerId: 'opendesign-account', providerKind: 'opendesign-account', modality: 'video',
    available: true, categories: ['TEXT-TO-VIDEO', 'IMAGE-TO-VIDEO'], costTier: 'standard',
    supportedModes: ['text-to-video', 'image-to-video'],
    capabilities: { durations: [8, 10], defaultDuration: 10, resolutions: ['720p', '1080p'], defaultResolution: '1080p', aspectRatios: ['9:16', '16:9'], defaultAspectRatio: '9:16' },
  };
  const refModel: ModelDescriptor = {
    id: 'bytedance/seedance/reference-to-video', name: 'seedance-ref2v', displayName: 'Seedance Ref2V',
    providerId: 'atlascloud', providerKind: 'atlascloud', modality: 'video',
    available: true, categories: ['REFERENCE-TO-VIDEO'], costTier: 'standard',
    supportedModes: ['reference-to-video'],
    capabilities: { durations: [5, 8], defaultDuration: 8, resolutions: ['720p', '1080p'], defaultResolution: '1080p', maxInputVideos: 1, maxInputAudio: 1 },
  };
  const fullCat = [fixed16x9Model, dualRatioModel, refModel];

  const imgNode = (id: string, rel: string): CanvasNode => ({
    id, type: 'image', position: { x: 0, y: 0 },
    data: { label: id, nodeType: 'image', status: 'completed', outputAssets: [{ id, kind: 'image', name: rel, relativePath: rel, createdAt: '' }] },
  });
  const makeCanvas = (node: CanvasNode, frames: string[] = []): CanvasDocument => {
    const images = frames.map((rel, idx) => imgNode(`img-${idx + 1}`, rel));
    return {
      id: 'c1', projectId: 'p1', name: 'Canvas', createdAt: '', updatedAt: '',
      nodes: [...images, node],
      edges: images.map((img, idx) => ({ id: `e${idx + 1}`, source: img.id, target: node.id })),
    };
  };
  const makeServerAndClientOrders = (
    node: CanvasNode,
    canvas: CanvasDocument,
    aspectRatio: AspectRatio,
    takeOverrides: Partial<VideoOrder['take']> = {},
  ) => {
    const proj = { aspectRatio, entities: [] };
    const serverOrder: VideoOrder = {
      id: 'ord-1', jobId: 'job-1', taskId: 'vwt_1', accountHash: '', canvasId: canvas.id, nodeId: node.id, status: 'pending',
      inputKey: videoOrderInputKey(proj, canvas, node),
      take: {
        id: 't1', createdAt: '', prompt: node.data.prompt ?? '', modelId: node.data.model,
        mode: node.data.mode ?? 'text-to-video',
        durationSec: node.data.durationSec ?? 10,
        resolution: node.data.resolution ?? '1080p',
        aspectRatio: node.data.aspectRatio ?? aspectRatio,
        ...takeOverrides,
      },
    };
    const meta = { id: 'p1', name: 'P1', rootDir: '/tmp/p1', aspectRatio, createdAt: '', updatedAt: '', videoOrders: [serverOrder] } as ProjectMetadata;
    const serialized = clientProject(meta).videoOrders![0];
    assert.deepEqual(serialized.take, { modelId: node.data.model }, 'clientProject strips take settings');
    return { serverOrder, clientOrder: serialized };
  };
  const assertBoth = (
    orders: { serverOrder: VideoOrder; clientOrder: ReturnType<typeof clientProject>['videoOrders'] extends Array<infer T> | undefined ? T : never },
    aspectRatio: AspectRatio,
    canvas: CanvasDocument,
    node: CanvasNode,
    expected: boolean,
    label: string,
  ) => {
    assert.equal(videoOrderInputsChanged(orders.serverOrder, { aspectRatio }, canvas, node), expected, `server: ${label}`);
    assert.equal(videoOrderInputsChanged(orders.clientOrder, { aspectRatio }, canvas, node), expected, `client: ${label}`);
  };

  // Case A: only durationSec missing (unchanged -> false; explicit duration change -> true) on both server and Studio receipt.
  const onlyMissingDuration: CanvasNode = {
    id: 'vid-dur', type: 'video', position: { x: 0, y: 0 },
    data: { label: 'Dur', nodeType: 'video', status: 'idle', model: fixed16x9Model.id, mode: 'text-to-video', resolution: '1080p', aspectRatio: '16:9', prompt: 'Pan' },
  };
  const durCanvas = makeCanvas(onlyMissingDuration);
  const caseA = makeServerAndClientOrders(onlyMissingDuration, durCanvas, '9:16', { durationSec: 10 });
  assertBoth(caseA, '9:16', durCanvas, onlyMissingDuration, false, 'Case A unchanged');
  assertBoth(caseA, '9:16', durCanvas, { ...onlyMissingDuration, data: { ...onlyMissingDuration.data, prompt: 'Edited' } }, false, 'Case A prompt edit');
  for (const explicitDur of [8, 10]) {
    const edited = { ...onlyMissingDuration, data: { ...onlyMissingDuration.data, durationSec: explicitDur } };
    assertBoth(caseA, '9:16', makeCanvas(edited), edited, true, `Case A explicit duration ${explicitDur}`);
  }

  // Case B: only aspectRatio missing on 9:16 project with 16:9-only model; unchanged -> false on both sides.
  const onlyMissingAspect: CanvasNode = {
    id: 'vid-ar', type: 'video', position: { x: 0, y: 0 },
    data: { label: 'AR', nodeType: 'video', status: 'idle', model: fixed16x9Model.id, mode: 'text-to-video', durationSec: 10, resolution: '1080p', prompt: 'Pan' },
  };
  const arCanvas = makeCanvas(onlyMissingAspect);
  const caseB = makeServerAndClientOrders(onlyMissingAspect, arCanvas, '9:16', { aspectRatio: '9:16' });
  assertBoth(caseB, '9:16', arCanvas, onlyMissingAspect, false, 'Case B unchanged');

  // Case C: project ratio changes 9:16 -> 16:9 and 16:9 -> 9:16 with node inheriting ratio on a dual-ratio model.
  const inheritedDual: CanvasNode = {
    id: 'vid-dual', type: 'video', position: { x: 0, y: 0 },
    data: { label: 'Dual', nodeType: 'video', status: 'idle', model: dualRatioModel.id, mode: 'text-to-video', durationSec: 10, resolution: '1080p', prompt: 'Pan' },
  };
  const dualCanvas = makeCanvas(inheritedDual);
  const caseC = makeServerAndClientOrders(inheritedDual, dualCanvas, '9:16', { aspectRatio: '9:16' });
  assertBoth(caseC, '9:16', dualCanvas, inheritedDual, false, 'Case C unchanged 9:16');
  assertBoth(caseC, '16:9', dualCanvas, inheritedDual, true, 'Case C project 9:16 -> 16:9');
  const caseCReverse = makeServerAndClientOrders(inheritedDual, dualCanvas, '16:9', { aspectRatio: '16:9' });
  assertBoth(caseCReverse, '9:16', dualCanvas, inheritedDual, true, 'Case C project 16:9 -> 9:16');

  // Case D: project ratio changes in BOTH directions (9:16 -> 16:9 AND 16:9 -> 9:16) on 16:9-only model inheriting ratio.
  assertBoth(caseB, '16:9', arCanvas, onlyMissingAspect, true, 'Case D 16:9-only model project 9:16 -> 16:9');
  const caseDReverse = makeServerAndClientOrders(onlyMissingAspect, arCanvas, '16:9', { aspectRatio: '16:9' });
  assertBoth(caseDReverse, '16:9', arCanvas, onlyMissingAspect, false, 'Case D 16:9-only unchanged 16:9');
  assertBoth(caseDReverse, '9:16', arCanvas, onlyMissingAspect, true, 'Case D 16:9-only model project 16:9 -> 9:16');

  // Case E: unmodeled 2-image, reference-to-video, unpinned model, and explicit changes to duration/resolution/aspectRatio/mode/media.
  const unmodeledTwoImg: CanvasNode = {
    id: 'vid-2i', type: 'video', position: { x: 0, y: 0 },
    data: { label: 'TwoImg', nodeType: 'video', status: 'idle', model: fixed16x9Model.id, prompt: 'Arc' },
  };
  const twoImgCanvas = makeCanvas(unmodeledTwoImg, ['assets/1.png', 'assets/2.png']);
  const twoImgOrders = makeServerAndClientOrders(unmodeledTwoImg, twoImgCanvas, '9:16', { mode: 'image-to-video', durationSec: 10, resolution: '1080p', aspectRatio: '9:16' });
  assertBoth(twoImgOrders, '9:16', twoImgCanvas, unmodeledTwoImg, false, 'Case E unmodeled 2-image unchanged');
  for (const patch of [
    { durationSec: 8 },
    { resolution: '720p' },
    { aspectRatio: '16:9' as const },
    { mode: 'first-last-frame' },
    { model: dualRatioModel.id },
  ]) {
    const edited = { ...unmodeledTwoImg, data: { ...unmodeledTwoImg.data, ...patch } };
    assertBoth(twoImgOrders, '9:16', makeCanvas(edited, ['assets/1.png', 'assets/2.png']), edited, true, `Case E patch ${JSON.stringify(patch)}`);
  }
  assertBoth(twoImgOrders, '9:16', makeCanvas(unmodeledTwoImg, ['assets/1.png']), unmodeledTwoImg, true, 'Case E removed frame');

  const refNode = (rel: string): CanvasNode => ({
    id: 'vid-ref', type: 'video', position: { x: 0, y: 0 },
    data: { label: 'RV', nodeType: 'video', status: 'idle', model: refModel.id, prompt: 'Cut', inputAssets: [{ id: rel, kind: 'video', name: rel, relativePath: rel, createdAt: '' }] },
  });
  const ref1 = refNode('assets/a.mp4');
  const ref2 = refNode('assets/b.mp4');
  const refOrders = makeServerAndClientOrders(ref1, makeCanvas(ref1), '9:16', { mode: 'reference-to-video', durationSec: 5, resolution: '720p' });
  assertBoth(refOrders, '9:16', makeCanvas(ref1), ref1, false, 'Case E ref unchanged');
  assertBoth(refOrders, '9:16', makeCanvas(ref2), ref2, true, 'Case E ref video changed');

  // Connected image nodes without outputs yet still resolve image-to-video consistently in resolveEffectiveNodeSpecs.
  const ungeneratedDoc: CanvasDocument = {
    ...twoImgCanvas,
    nodes: twoImgCanvas.nodes.map(n => (n.type === 'image' ? { ...n, data: { ...n.data, outputAssets: [] } } : n)),
  };
  assert.equal(resolveEffectiveNodeSpecs(unmodeledTwoImg, { canvas: ungeneratedDoc, catalog: fullCat }).mode, 'image-to-video');
});
