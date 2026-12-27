import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { configureProduction, directVideoLocked, readProduction, supportsDirectVideo } from '../shared/adapt-production.ts';
import type { AdaptProductionSettings, CanvasEdge, CanvasNode, ModelDescriptor } from '../shared/types.ts';
import { ProjectStore } from '../server/projects/store.ts';
import type { ProviderService } from '../server/providers/store.ts';
import { AdaptService } from '../server/remake/adapt.ts';
import { RemakeService } from '../server/remake/service.ts';

const model = { id: 'direct', modality: 'video', supportedModes: ['text-to-video'], supportsAudioOutput: true } as ModelDescriptor;
const settings: AdaptProductionSettings = {
  imageModel: 'image', videoModel: model.id, audioModel: 'tts', audioSyncMode: 'native', burnSubtitles: true,
};
const story = {
  characters: ['甲', '乙'].map((name, i) => ({
    id: name, name, role: '', description: '', visualPrompt: 'costume' + i, voiceStyle: 'voice' + i,
  })),
  scenes: [{ id: 's', name: '街', description: '', visualPrompt: 'wet pavement' }],
  shots: [1, 2].map(i => ({
    index: i, sceneId: 's', characterIds: i === 1 ? ['甲', '乙'] : ['乙'], title: '', durationSec: 5, camera: 'medium',
    visualPrompt: 'opening' + i, motionPrompt: 'move' + i, speakerName: '乙', dialogue: i === 1 ? '出发' : '',
  })),
};

function setup() {
  const nodes: CanvasNode[] = [], edges: CanvasEdge[] = [];
  function add(id: string, type: CanvasNode['type']) {
    const node: CanvasNode = { id, type, data: { label: id, nodeType: type, status: 'idle' }, position: { x: 0, y: 0 } };
    nodes.push(node);
    return node;
  }
  const script = add('adapt-script', 'script');
  add('adapt-editor', 'editor');
  script.data.scriptShots = story.shots.map(s => {
    const image = add('adapt-shot-' + s.index + '-img', 'image');
    image.data.status = 'error';
    const video = add('adapt-shot-' + s.index + '-vid', 'video');
    edges.push({ id: 'e' + s.index, source: image.id, target: video.id, targetHandle: 'first_frame' });
    return { ...s, id: 's' + s.index, scene: '街', imageNodeId: image.id, videoNodeId: video.id };
  });
  configureProduction({ nodes, edges }, story, settings);
  return { nodes, edges };
}

test('direct route detaches only the frame inputs, keeps cast, speech, action and restores image-to-video on round-trip', () => {
  const graph = setup();
  const [,, image, first,, second] = graph.nodes;
  assert.equal(first.data.mode, 'image-to-video');
  assert.equal(second.data.mode, 'image-to-video');
  first.data.prompt = 'custom action';
  const original = structuredClone(graph.edges);
  const direct = { ...settings, directVideo: true };
  configureProduction(graph, story, direct, model);
  assert.equal(readProduction(graph.nodes).directVideo, true);
  assert.equal(graph.edges.length, 0);
  assert.equal(first.data.mode, 'text-to-video');
  assert.equal(second.data.mode, 'text-to-video');
  assert.match(first.data.prompt!, /甲：costume0.*乙：costume1.*wet pavement.*opening1.*move1.*voice1.*出发/s);
  assert.doesNotMatch(second.data.prompt!, /costume0/);
  assert.match(second.data.prompt!, /costume1.*opening2.*move2.*只保留环境声/s);
  assert.equal(image.data.status, 'error');
  configureProduction(graph, story, { ...direct, audioSyncMode: 'tts' }, model);
  assert.equal(first.data.generateAudio, false);
  assert.doesNotMatch(first.data.prompt!, /出发/);
  assert.equal(graph.nodes.find(n => n.type === 'audio')?.data.dialogueText, '出发');
  configureProduction(graph, story, settings, model);
  assert.deepEqual(graph.edges, original);
  assert.equal(first.data.prompt, 'custom action');
  assert.equal(first.data.mode, 'image-to-video');
  assert.equal(second.data.mode, 'image-to-video');
});

test('direct mode rejects uncertain capabilities, wired or paid media and keeps the graph untouched on failure', () => {
  assert.equal(supportsDirectVideo({ ...model, available: false }), false);
  assert.equal(supportsDirectVideo({ ...model, supportedModes: [] }), false);
  const graph = setup();
  const enable = (m?: ModelDescriptor) => configureProduction(graph, story, { ...settings, directVideo: true }, m);
  assert.throws(() => enable(), /文生视频/);
  const custom = structuredClone(graph.edges);
  graph.edges.pop();
  const before = structuredClone(graph);
  assert.throws(() => enable(model), /连线/);
  assert.deepEqual(graph, before);
  graph.edges = custom;
  graph.nodes[2].data.status = 'completed';
  assert.equal(directVideoLocked(graph.nodes), true);
  assert.throws(() => enable(model), /已有画面/);
  graph.nodes[2].data.status = 'idle';
  enable(model);
  graph.nodes[3].data.status = 'completed';
  assert.throws(() => configureProduction(graph, story, settings, model), /已有画面/);
});

test('buildWorkflow syncs imageProviderId, sets initial image-to-video mode, and round-trips directVideo', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-adapt-wf-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const analysisId = 'adapt-model-sync-test';
  const dir = path.join(root, '.adaptations', analysisId);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'analysis.json'), JSON.stringify({
    id: analysisId, sourceKind: 'story', sourceTitle: '午夜电话', aspectRatio: '9:16', modelUsed: 'm',
    logline: '侦探在雨夜查案。',
    viralFormula: { openingHook: '', coreConflict: '', turningPoint: '', pacingNote: '' },
    characters: [], relationships: [], beats: [], suggestions: [], createdAt: '2026-01-01T00:00:00.000Z',
  }));
  const video = { id: 'vid-both', providerId: 'p-vid', modality: 'video', supportedModes: ['image-to-video', 'text-to-video'], supportsAudioOutput: true } as ModelDescriptor;
  const img = { id: 'shared-img', providerId: 'prov-custom', modality: 'image', supportedModes: ['text-to-image'] } as ModelDescriptor;
  const store = new ProjectStore(root);
  const providers = { listModels: async ({ modality }: { modality?: string } = {}) => (modality === 'image' ? [img] : [video]) } as unknown as ProviderService;
  const remake = new RemakeService(store, providers);
  const adapt = new AdaptService(store, providers, remake);

  const wf = await adapt.buildWorkflow({
    analysisId,
    imageProviderId: 'prov-custom',
    imageModel: 'shared-img',
    videoModel: video.id,
    audioModel: 'opendesign:byteplus-tts-2',
    audioSyncMode: 'tts',
    directVideo: false,
    draft: {
      analysisId, adaptedTitle: '暗线', logline: '查案', genreTag: '悬疑', visualStyle: '实拍',
      recommendedKind: 'short-drama', recommendedVideoModel: video.id, aspectRatio: '9:16', modelUsed: 'm',
      characters: [
        { id: 'c1', name: '林侦探', role: '主角', description: '现场行动', visualPrompt: 'trench coat', voiceStyle: '冷峻男声' },
      ],
      scenes: [{ id: 's1', name: '走廊', description: '昏暗走廊', visualPrompt: 'corridor' }],
      shots: [
        { index: 1, title: '走廊巡查', sceneId: 's1', characterIds: ['c1'], durationSec: 4, camera: '特写', visualPrompt: '昏暗走廊', motionPrompt: '缓步前行', dialogue: '有人吗？', speakerName: '林侦探' },
      ],
    },
  });

  const canvas = await store.getCanvas(wf.projectId, wf.canvasId);
  assert.equal(wf.imageProviderId, 'prov-custom');
  assert.equal(wf.imageModel, 'shared-img');
  const char1Node = canvas.nodes.find((n) => n.id === 'adapt-char-1');
  const scene1Node = canvas.nodes.find((n) => n.id === 'adapt-scene-1');
  const shot1Img = canvas.nodes.find((n) => n.id === 'adapt-shot-1-img');
  assert.equal(char1Node?.data.providerId, 'prov-custom');
  assert.equal(scene1Node?.data.providerId, 'prov-custom');
  assert.equal(shot1Img?.data.providerId, 'prov-custom');
  assert.equal(readProduction(canvas.nodes).imageProviderId, 'prov-custom');

  const vid1 = canvas.nodes.find((n) => n.id === 'adapt-shot-1-vid')!;
  assert.equal(vid1.data.mode, 'image-to-video');
  configureProduction(canvas, wf, { ...readProduction(canvas.nodes), directVideo: true }, video);
  assert.equal(vid1.data.mode, 'text-to-video');
  configureProduction(canvas, wf, { ...readProduction(canvas.nodes), directVideo: false }, video);
  assert.equal(vid1.data.mode, 'image-to-video');

  // Explicit imageModel without imageProviderId must clear stale draft.imageProviderId on persisted draft.
  const wf2 = await adapt.buildWorkflow({
    analysisId,
    imageModel: 'other-img',
    videoModel: video.id,
    audioModel: 'opendesign:byteplus-tts-2',
    audioSyncMode: 'tts',
    directVideo: false,
    draft: {
      analysisId, adaptedTitle: '暗线2', logline: '查案', genreTag: '悬疑', visualStyle: '实拍',
      recommendedKind: 'short-drama', recommendedVideoModel: video.id, aspectRatio: '9:16', modelUsed: 'm',
      imageProviderId: 'prov-stale', imageModel: 'shared-img',
      imageChoicePendingSync: true, imageChoiceUpdatedAt: 1000,
      characters: [{ id: 'c1', name: '林侦探', role: '主角', description: '现场行动', visualPrompt: 'trench coat', voiceStyle: '冷峻男声' }],
      scenes: [{ id: 's1', name: '走廊', description: '昏暗走廊', visualPrompt: 'corridor' }],
      shots: [{ index: 1, title: '走廊巡查', sceneId: 's1', characterIds: ['c1'], durationSec: 4, camera: '特写', visualPrompt: '昏暗走廊', motionPrompt: '缓步前行', dialogue: '', speakerName: '林侦探' }],
    },
  });
  assert.equal(wf2.imageProviderId, undefined);
  assert.equal(wf2.imageModel, 'other-img');
  assert.ok((wf2.imageChoiceUpdatedAt ?? 0) > 1000);
  const canvas2 = await store.getCanvas(wf2.projectId, wf2.canvasId);
  assert.equal(readProduction(canvas2.nodes).imageChoiceUpdatedAt, wf2.imageChoiceUpdatedAt);
  const session2 = await adapt.getSession(analysisId, wf2.runId);
  assert.equal(session2.draft?.imageProviderId, undefined);
  assert.equal(session2.draft?.imageModel, 'other-img');
  assert.equal(session2.draft?.imageChoicePendingSync, undefined);
  assert.equal(session2.draft?.imageChoiceUpdatedAt, wf2.imageChoiceUpdatedAt);
});
