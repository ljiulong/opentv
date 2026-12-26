import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveEffectiveNodeSpecs } from '../shared/canvas-node-specs.ts';
import { resolveCanvasVideoMode } from '../shared/node-validation.ts';
import { videoOrderInputKey, videoOrderInputsChanged } from '../shared/video-order-inputs.ts';
import type { CanvasDocument, CanvasEdge, CanvasNode, ModelDescriptor, VideoOrder } from '../shared/types.ts';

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

test('video order keys preserve pre-upgrade, catalogless server, unmodeled 2-image, and unpinned receipts while detecting changes', () => {
  const flfModel: ModelDescriptor = {
    id: 'opendesign:kling-4.5-preview', name: 'kling-4.5-preview', displayName: 'Kling 4.5',
    providerId: 'opendesign-account', providerKind: 'opendesign-account', modality: 'video',
    available: true, categories: ['TEXT-TO-VIDEO', 'IMAGE-TO-VIDEO', 'FIRST-LAST-FRAME'], costTier: 'standard',
    supportedModes: ['text-to-video', 'image-to-video', 'first-last-frame'],
    capabilities: { durations: [8, 10], defaultDuration: 10, resolutions: ['1080p'], defaultResolution: '1080p', aspectRatios: ['16:9'], defaultAspectRatio: '16:9' },
  };
  const refModel: ModelDescriptor = {
    id: 'bytedance/seedance/reference-to-video', name: 'seedance-ref2v', displayName: 'Seedance Ref2V',
    providerId: 'atlascloud', providerKind: 'atlascloud', modality: 'video',
    available: true, categories: ['REFERENCE-TO-VIDEO'], costTier: 'standard',
    supportedModes: ['reference-to-video'],
    capabilities: { durations: [5, 8], defaultDuration: 8, resolutions: ['720p', '1080p'], defaultResolution: '1080p', maxInputVideos: 1, maxInputAudio: 1 },
  };
  const dedicatedFlfModel: ModelDescriptor = {
    id: 'kwaivgi/kling/first-last-frame', name: 'kling-flf', displayName: 'Kling FLF',
    providerId: 'atlascloud', providerKind: 'atlascloud', modality: 'video',
    available: true, categories: ['FIRST-LAST-FRAME'], costTier: 'standard',
    supportedModes: ['first-last-frame'],
    capabilities: { durations: [8, 10], defaultDuration: 10, resolutions: ['1080p'], defaultResolution: '1080p', aspectRatios: ['16:9'], defaultAspectRatio: '16:9' },
  };
  const fullCat = [flfModel, refModel, dedicatedFlfModel];
  const imgNode = (id: string, rel: string): CanvasNode => ({
    id, type: 'image', position: { x: 0, y: 0 },
    data: { label: id, nodeType: 'image', status: 'completed', outputAssets: [{ id, kind: 'image', name: rel, relativePath: rel, createdAt: '' }] },
  });
  const makeDoc = (data: CanvasNode['data'], edges: CanvasEdge[]) => {
    const node: CanvasNode = { id: 'vid', type: 'video', position: { x: 200, y: 0 }, data };
    const doc = { id: 'c1', projectId: 'p1', name: 'C', nodes: [imgNode('i1', 'assets/1.png'), imgNode('i2', 'assets/2.png'), node], edges } as unknown as CanvasDocument;
    return { doc, node };
  };

  // Unmodeled 2-image node on an FLF-capable model: server creates order without catalog, client checks with catalog -> unchanged on both sides.
  const twoImgEdges: CanvasEdge[] = [{ id: 'e1', source: 'i1', target: 'vid' }, { id: 'e2', source: 'i2', target: 'vid' }];
  const { doc: twoImgDoc, node: twoImgNode } = makeDoc({ label: 'TwoImg', nodeType: 'video', status: 'idle', model: flfModel.id, prompt: 'Arc' }, twoImgEdges);
  const twoImgServerOrder = {
    inputKey: videoOrderInputKey({ aspectRatio: '9:16' }, twoImgDoc, twoImgNode, false),
    take: { id: 't-2i', createdAt: '', prompt: 'Arc', modelId: flfModel.id, mode: 'image-to-video', durationSec: 10, resolution: '1080p', aspectRatio: '16:9' as const },
  };
  assert.equal(videoOrderInputsChanged(twoImgServerOrder, { aspectRatio: '9:16' }, twoImgDoc, twoImgNode), false);
  assert.equal(videoOrderInputsChanged(twoImgServerOrder, { aspectRatio: '9:16' }, twoImgDoc, twoImgNode, fullCat), false);
  assert.equal(videoOrderInputsChanged(twoImgServerOrder, { aspectRatio: '9:16' }, twoImgDoc, { ...twoImgNode, data: { ...twoImgNode.data, mode: 'first-last-frame' } }, fullCat), true);
  assert.equal(videoOrderInputsChanged(twoImgServerOrder, { aspectRatio: '9:16' }, { ...twoImgDoc, edges: [twoImgEdges[0]] }, twoImgNode, fullCat), true);

  const { doc: defDoc, node: defNode } = makeDoc({ label: 'Def', nodeType: 'video', status: 'idle', model: flfModel.id, prompt: 'Sunrise' }, []);
  const klingOrder = {
    inputKey: videoOrderInputKey({ aspectRatio: '9:16' }, defDoc, defNode, false, fullCat),
    take: { id: 't0', createdAt: '', prompt: 'Sunrise', modelId: flfModel.id, mode: 'text-to-video', durationSec: 10, resolution: '1080p', aspectRatio: '16:9' as const },
  };
  assert.equal(videoOrderInputsChanged(klingOrder, { aspectRatio: '9:16' }, defDoc, { ...defNode, data: { ...defNode.data, prompt: 'Edited' } }, fullCat), false);
  assert.equal(videoOrderInputsChanged(klingOrder, { aspectRatio: '9:16' }, defDoc, { ...defNode, data: { ...defNode.data, durationSec: 5 } }), true);

  // Server order created without catalog matches unchanged node when UI passes full catalog, and detects explicit edits.
  const cataloglessServerOrder = {
    inputKey: videoOrderInputKey({ aspectRatio: '9:16' }, defDoc, defNode, false),
    take: { id: 't-srv', createdAt: '', prompt: 'Sunrise', modelId: flfModel.id, mode: 'text-to-video', durationSec: 10, resolution: '1080p' },
  };
  assert.equal(videoOrderInputsChanged(cataloglessServerOrder, { aspectRatio: '9:16' }, defDoc, defNode, fullCat), false);
  assert.equal(videoOrderInputsChanged(cataloglessServerOrder, { aspectRatio: '9:16' }, defDoc, { ...defNode, data: { ...defNode.data, durationSec: 8 } }, fullCat), true);

  // Pre-upgrade legacy order key compatibility and detection of added media.
  const legacyPreUpgradeOrder = {
    inputKey: '["kling-4.5-preview","",5,"","9:16",[],false]',
    take: { id: 't-leg', createdAt: '', prompt: 'Sunrise', modelId: flfModel.id, mode: 'text-to-video', durationSec: 10, resolution: '1080p' },
  };
  assert.equal(videoOrderInputsChanged(legacyPreUpgradeOrder, { aspectRatio: '9:16' }, defDoc, defNode, fullCat), false);
  assert.equal(videoOrderInputsChanged(legacyPreUpgradeOrder, { aspectRatio: '9:16' }, defDoc, { ...defNode, data: { ...defNode.data, durationSec: 5 } }, fullCat), true);
  assert.equal(videoOrderInputsChanged(legacyPreUpgradeOrder, { aspectRatio: '9:16' }, twoImgDoc, twoImgNode, fullCat), true);

  const refVidDoc = (rel: string) => makeDoc(
    { label: 'RV', nodeType: 'video', status: 'idle', model: refModel.id, prompt: 'Cut', inputAssets: [{ id: rel, kind: 'video', name: rel, relativePath: rel, createdAt: '' }] },
    [],
  );
  const r1 = refVidDoc('assets/a.mp4');
  const r2 = refVidDoc('assets/b.mp4');
  const refOrder = {
    inputKey: videoOrderInputKey({ aspectRatio: '9:16' }, r1.doc, r1.node, false, fullCat),
    take: { id: 'tr', createdAt: '', prompt: 'Cut', modelId: refModel.id, mode: 'reference-to-video', durationSec: 5, resolution: '720p' },
  };
  assert.equal(videoOrderInputsChanged(refOrder, { aspectRatio: '9:16' }, r2.doc, r2.node, fullCat), true);
  const legacyRefOrder = {
    inputKey: '["bytedance/seedance/reference-to-video","",5,"","9:16",[],false]',
    take: { id: 't-r', createdAt: '', prompt: 'Cut', modelId: refModel.id, mode: 'reference-to-video', durationSec: 5, resolution: '720p' },
  };
  assert.equal(videoOrderInputsChanged(legacyRefOrder, { aspectRatio: '9:16' }, r1.doc, r1.node, fullCat), true);

  // Unpinned model order keys stay stable across T2V and dedicated first-last-frame with or without catalog.
  const { doc: unpinnedFlfDoc, node: unpinnedFlfNode } = makeDoc({ label: 'UnpinnedFLF', nodeType: 'video', status: 'idle', prompt: 'Arc' }, twoImgEdges);
  const createdFlfKey = videoOrderInputKey({ aspectRatio: '9:16' }, unpinnedFlfDoc, unpinnedFlfNode, false, [dedicatedFlfModel], undefined, dedicatedFlfModel);
  const unpinnedFlfOrder = {
    inputKey: createdFlfKey,
    take: { id: 't-flf', createdAt: '', prompt: 'Arc', modelId: dedicatedFlfModel.id, mode: 'first-last-frame', durationSec: 10, resolution: '1080p', aspectRatio: '16:9' as const },
  };
  assert.equal(videoOrderInputsChanged(unpinnedFlfOrder, { aspectRatio: '9:16' }, unpinnedFlfDoc, unpinnedFlfNode, fullCat), false);
  assert.equal(videoOrderInputsChanged(unpinnedFlfOrder, { aspectRatio: '9:16' }, unpinnedFlfDoc, unpinnedFlfNode), false);
  assert.equal(videoOrderInputsChanged(unpinnedFlfOrder, { aspectRatio: '9:16' }, { ...unpinnedFlfDoc, edges: [] }, unpinnedFlfNode), true);

  const { doc: unpinnedDoc, node: unpinnedNode } = makeDoc({ label: 'Unpinned', nodeType: 'video', status: 'idle', prompt: 'Sunrise' }, []);
  const createdUnpinnedKey = videoOrderInputKey({ aspectRatio: '9:16' }, unpinnedDoc, unpinnedNode, false, [flfModel], undefined, flfModel);
  const unpinnedOrder = {
    inputKey: createdUnpinnedKey,
    take: { id: 't-unpin', createdAt: '', prompt: 'Sunrise', modelId: flfModel.id, mode: 'text-to-video', durationSec: 10, resolution: '1080p', aspectRatio: '16:9' as const },
  };
  assert.equal(videoOrderInputsChanged(unpinnedOrder, { aspectRatio: '9:16' }, unpinnedDoc, unpinnedNode, fullCat), false);
  assert.equal(videoOrderInputsChanged(unpinnedOrder, { aspectRatio: '9:16' }, unpinnedDoc, unpinnedNode), false);
  assert.equal(videoOrderInputsChanged(unpinnedOrder, { aspectRatio: '9:16' }, unpinnedDoc, { ...unpinnedNode, data: { ...unpinnedNode.data, durationSec: 5 } }), true);

  // Server order created without catalog on a 9:16 project for a 16:9-only model with explicit 10s/1080p must stay unchanged with or without catalog.
  const fixedRatioNode: CanvasNode = {
    id: 'v-fixed-ratio', type: 'video', position: { x: 0, y: 0 },
    data: { label: 'Fixed Ratio', nodeType: 'video', status: 'idle', prompt: 'Pan', model: flfModel.id, durationSec: 10, resolution: '1080p' },
  };
  const fixedRatioDoc: CanvasDocument = {
    id: 'c1', projectId: 'p1', name: 'Main', createdAt: '', updatedAt: '',
    nodes: [
      { id: 'img-a', type: 'image', position: { x: 0, y: 0 }, data: { label: 'A', nodeType: 'image', status: 'completed', outputAssets: [{ id: 'a', kind: 'image', name: 'a.png', relativePath: 'a.png', createdAt: '' }] } },
      { id: 'img-b', type: 'image', position: { x: 0, y: 0 }, data: { label: 'B', nodeType: 'image', status: 'completed', outputAssets: [{ id: 'b', kind: 'image', name: 'b.png', relativePath: 'b.png', createdAt: '' }] } },
      fixedRatioNode,
    ],
    edges: [
      { id: 'ea', source: 'img-a', target: 'v-fixed-ratio' },
      { id: 'eb', source: 'img-b', target: 'v-fixed-ratio' },
    ],
  };
  const fixedRatioOrder = {
    inputKey: videoOrderInputKey({ aspectRatio: '9:16' }, fixedRatioDoc, fixedRatioNode),
    take: { id: 't-ratio', createdAt: '', prompt: 'Pan', modelId: flfModel.id, mode: 'image-to-video', durationSec: 10, resolution: '1080p', aspectRatio: '16:9' as const },
  };
  assert.equal(videoOrderInputsChanged(fixedRatioOrder, { aspectRatio: '9:16' }, fixedRatioDoc, fixedRatioNode), false);
  assert.equal(videoOrderInputsChanged(fixedRatioOrder, { aspectRatio: '9:16' }, fixedRatioDoc, fixedRatioNode, fullCat), false);
  assert.equal(videoOrderInputsChanged(fixedRatioOrder, { aspectRatio: '9:16' }, fixedRatioDoc, { ...fixedRatioNode, data: { ...fixedRatioNode.data, aspectRatio: '4:3' } }, fullCat), true);

  // Connected image nodes without outputs yet must still resolve image-to-video consistently with NodeParamDock and executor.
  const ungeneratedDoc: CanvasDocument = {
    ...fixedRatioDoc,
    nodes: fixedRatioDoc.nodes.map(n => (n.type === 'image' ? { ...n, data: { ...n.data, outputAssets: [] } } : n)),
  };
  assert.equal(resolveEffectiveNodeSpecs(fixedRatioNode, { canvas: ungeneratedDoc, catalog: fullCat }).mode, 'image-to-video');
});
