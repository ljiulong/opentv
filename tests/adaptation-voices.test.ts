import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { ProjectStore } from '../server/projects/store.ts';
import { AdaptService } from '../server/remake/adapt.ts';
import type { RemakeService } from '../server/remake/service.ts';
import { generateOpenDesignAudio } from '../server/providers/opendesign.ts';
import type { ProviderService } from '../server/providers/store.ts';
import { WorkflowExecutor, type ProviderGatewayLike } from '../server/workflows/executor.ts';
import { audioModeLocked, configureProduction } from '../shared/adapt-production.ts';
import { castVoices, compatibleVoice, speechVoices } from '../shared/speech-voices.ts';
import type { CanvasNode } from '../shared/types.ts';

const model = 'opendesign:byteplus-tts-2';

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-voices-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return new ProjectStore(root);
}

test('voices are model-specific, preserve custom selections and exclude music', () => {
  const voices = castVoices(model, [{ name: '甲' }, { name: '乙' }, { name: '甲' }]);
  assert.equal(voices.size, 2);
  assert.notEqual(voices.get('甲'), voices.get('乙'));
  assert.equal(compatibleVoice(model, 'Zephyr'), undefined);
  assert.equal(compatibleVoice(model, '  '), undefined);
  assert.equal(compatibleVoice('elevenlabs-v3', 'custom-id'), 'custom-id');
  assert.equal(compatibleVoice('gemini-tts', voices.get('甲')), undefined);
  assert.equal(speechVoices('opendesign:minimax/music-3.0').length, 0);
  assert.equal(speechVoices('opendesign:elevenlabs-v3')[0].label, 'Rachel');
});

test('speech preflight rejects missing fields before authentication or submission', async () => {
  await assert.rejects(generateOpenDesignAudio({ model, prompt: '  ' }), /填写配音台词/);
});

test('new adaptations persist one model voice per named speaker across shots', async t => {
  const store = await fixture(t);
  const service = new AdaptService(store, {} as ProviderService,
    { capabilities: async () => ({ audioModel: model }) } as RemakeService);
  const analysisId = path.basename(store.projectsRoot);
  service.getAnalysis = async () => ({
    id: analysisId, sourceKind: 'story', sourceTitle: 'test', aspectRatio: '16:9',
    modelUsed: 'mock', logline: '', characters: [], relationships: [], beats: [], suggestions: [],
    viralFormula: { openingHook: '', coreConflict: '', turningPoint: '', pacingNote: '' }, createdAt: '',
  });
  const { projectId, canvasId } = await service.buildWorkflow({ analysisId, draft: {
    analysisId, adaptedTitle: 'test', logline: 'test', modelUsed: 'mock', aspectRatio: '16:9',
    visualStyle: '', genreTag: '', recommendedKind: 'short-drama', recommendedVideoModel: 'mock',
    characters: ['甲', '乙'].map((name, i) => ({
      id: name, name, role: '主角', description: '', visualPrompt: '', voiceStyle: i ? '男声' : '女声',
    })),
    scenes: [{ id: 's', name: '室内', description: '', visualPrompt: '' }],
    shots: ['乙', '甲', '乙', ''].map((speakerName, index) => ({
      index, speakerName, dialogue: speakerName ? '你好' : '', characterIds: ['甲', '乙'],
      sceneId: 's', title: '', durationSec: 5, camera: '', visualPrompt: '', motionPrompt: '',
    })),
  } });
  const audio = (await store.getCanvas(projectId, canvasId)).nodes.filter(n => n.type === 'audio');
  const entities = (await store.getProject(projectId)).entities!;
  assert.equal(audio.length, 3);
  assert.match(audio[0].data.voiceId!, /^zh_male_/);
  assert.match(audio[1].data.voiceId!, /^zh_female_/);
  assert.equal(audio[0].data.voiceId, audio[2].data.voiceId);
  assert.equal(audio[0].data.voiceId, entities.find(e => e.name === '乙')?.voiceId);
});

test('legacy adaptation retries only failed branches and blocks dependent jobs transitively', async t => {
  const store = await fixture(t);
  const { project, canvas } = await store.createProject({
    name: 'test', kind: 'short-drama', aspectRatio: '16:9', tags: ['adaptation'],
  });
  const nodes: CanvasNode[] = ['a', 'b', 'c', 'd'].map(id => ({
    id, type: 'audio', position: { x: 0, y: 0 },
    data: { label: 'S01 配音 · 甲', nodeType: 'audio', status: 'idle', dialogueText: id, model },
  }));
  await store.updateCanvas(project.id, canvas.id, { nodes, edges: [
    { id: 'ac', source: 'a', target: 'c' }, { id: 'cd', source: 'c', target: 'd' },
  ] });
  const calls: string[] = [];
  let fail = true;
  const gateway: ProviderGatewayLike = {
    async generateAudio({ text, voiceId }) {
      assert.match(voiceId!, /^zh_/);
      calls.push(text!);
      if (fail && text === 'a') throw new Error('voice failed');
      return { model, outputs: [{ buffer: Buffer.from('mock'), mimeType: 'audio/mpeg' }] };
    },
    async generateImage() { throw new Error('unexpected'); },
    async generateVideo() { throw new Error('unexpected'); },
    async generateText() { throw new Error('unexpected'); },
  };
  const executor = new WorkflowExecutor(store, gateway);
  const run = (stopOnError?: boolean) => executor.runWorkflow(project.id, canvas.id, { all: true, concurrency: 1, stopOnError });
  await assert.rejects(run(true), /voice failed/);
  assert.deepEqual(calls.splice(0), ['a']);
  const first = await run();
  assert.equal(first.job.status, 'error');
  assert.equal(first.job.progress, 25);
  assert.match(first.job.error!, /跳过 2 个/);
  assert.deepEqual(calls.splice(0), ['a', 'b']);
  assert.match(first.canvas.nodes.find(n => n.id === 'b')!.data.voiceId!, /^zh_/);
  fail = false;
  const retry = await run();
  assert.deepEqual(calls, ['a', 'c', 'd']);
  assert.equal(retry.job.status, 'completed');
  assert.equal(retry.job.progress, 100);
});

test('native audio mode embeds Chinese lip-sync dialogue in video prompts and enables hard subtitles', async t => {
  const store = await fixture(t);
  const providers = {
    listModels: async () => [
      { id: 'opendesign:magi-2', modality: 'video', supportsAudioOutput: true, available: true },
      { id: 'opendesign:kling-4.5-preview', modality: 'video', available: true },
    ],
  } as unknown as ProviderService;
  const service = new AdaptService(store, providers,
    { capabilities: async () => ({ imageModel: 'opendesign:nano-banana-3', videoModel: 'opendesign:magi-2', audioModel: model }) } as RemakeService);
  const analysisId = path.basename(store.projectsRoot);
  service.getAnalysis = async () => ({
    id: analysisId, sourceKind: 'story', sourceTitle: 'test', aspectRatio: '9:16',
    modelUsed: 'mock', logline: '', characters: [], relationships: [], beats: [], suggestions: [],
    viralFormula: { openingHook: '', coreConflict: '', turningPoint: '', pacingNote: '' }, createdAt: '',
  });
  const baseDraft = {
    analysisId, adaptedTitle: '原生口型测试', logline: 'test', modelUsed: 'mock', aspectRatio: '9:16' as const,
    visualStyle: '', genreTag: '', recommendedKind: 'short-drama' as const, recommendedVideoModel: 'opendesign:magi-2',
    characters: [
      { id: 'c1', name: '林晚', role: '女主', description: '', visualPrompt: '', voiceStyle: '清冷克制女声' },
    ],
    scenes: [{ id: 's1', name: '雨夜走廊', description: '', visualPrompt: '' }],
    shots: [
      { index: 1, speakerName: '林晚', dialogue: '这份合同，你签还是不签？', characterIds: ['c1'], sceneId: 's1', title: '对峙', durationSec: 5, camera: '中景', visualPrompt: '', motionPrompt: '镜头缓推' },
      { index: 2, speakerName: '', dialogue: '', characterIds: ['c1'], sceneId: 's1', title: '空镜', durationSec: 4, camera: '特写', visualPrompt: '', motionPrompt: '雨水滑落' },
    ],
  };

  // 1) Native audio model defaults to native lip-sync + hard subtitles
  const nativeWf = await service.buildWorkflow({
    analysisId,
    videoModel: 'opendesign:magi-2',
    draft: baseDraft,
  });
  assert.equal(nativeWf.audioSyncMode, 'native');
  assert.equal(nativeWf.burnSubtitles, true);
  assert.equal(nativeWf.videoModel, 'opendesign:magi-2');
  const nativeCanvas = await store.getCanvas(nativeWf.projectId, nativeWf.canvasId);
  assert.equal(nativeCanvas.nodes.filter(n => n.type === 'audio').length, 0);
  const vid1 = nativeCanvas.nodes.find(n => n.id === 'adapt-shot-1-vid')!;
  const vid2 = nativeCanvas.nodes.find(n => n.id === 'adapt-shot-2-vid')!;
  const editor = nativeCanvas.nodes.find(n => n.id === 'adapt-editor')!;
  assert.equal(vid1.data.generateAudio, true);
  assert.equal(vid1.data.mode, 'image-to-video');
  assert.match(vid1.data.prompt!, /口型与语音同步/);
  assert.match(vid1.data.prompt!, /这份合同，你签还是不签？/);
  assert.equal(vid2.data.generateAudio, true);
  assert.match(vid2.data.prompt!, /只保留环境声/);
  assert.equal(editor.data.keepClipAudio, true);
  assert.equal(editor.data.burnSubtitles, true);

  // 2) Switching mode before any takes succeeds; once a video take exists, mode is locked
  configureProduction(nativeCanvas, { characters: baseDraft.characters, shots: baseDraft.shots }, {
    imageModel: nativeWf.imageModel!, videoModel: 'opendesign:kling-4.5-preview',
    audioModel: model, audioSyncMode: 'tts', burnSubtitles: false,
  });
  assert.equal(nativeCanvas.nodes.filter(n => n.type === 'audio').length, 1);
  assert.equal(nativeCanvas.nodes.find(n => n.id === 'adapt-editor')!.data.keepClipAudio, false);
  assert.equal(nativeCanvas.nodes.find(n => n.id === 'adapt-editor')!.data.burnSubtitles, false);
  assert.equal(audioModeLocked(nativeCanvas.nodes), false);
  vid1.data.outputAssets = [{ id: 'a1', name: 'v1.mp4', relativePath: 'assets/v1.mp4', kind: 'video', mimeType: 'video/mp4', createdAt: '' }];
  assert.equal(audioModeLocked(nativeCanvas.nodes), true);
  assert.throws(() => configureProduction(nativeCanvas, { characters: baseDraft.characters, shots: baseDraft.shots }, {
    imageModel: nativeWf.imageModel!, videoModel: 'opendesign:magi-2',
    audioModel: model, audioSyncMode: 'native', burnSubtitles: true,
  }), /重新开拍/);

  // 3) Non-audio model falls back to tts by default, and rejects explicit native mode
  const ttsWf = await service.buildWorkflow({
    analysisId,
    videoModel: 'opendesign:kling-4.5-preview',
    burnSubtitles: false,
    draft: baseDraft,
  });
  assert.equal(ttsWf.audioSyncMode, 'tts');
  assert.equal(ttsWf.burnSubtitles, false);
  const ttsCanvas = await store.getCanvas(ttsWf.projectId, ttsWf.canvasId);
  assert.equal(ttsCanvas.nodes.filter(n => n.type === 'audio').length, 1);
  assert.equal(ttsCanvas.nodes.find(n => n.id === 'adapt-shot-1-vid')!.data.generateAudio, false);
  assert.equal(ttsCanvas.nodes.find(n => n.id === 'adapt-editor')!.data.keepClipAudio, false);
  assert.equal(ttsCanvas.nodes.find(n => n.id === 'adapt-editor')!.data.burnSubtitles, false);

  await assert.rejects(
    service.buildWorkflow({
      analysisId,
      videoModel: 'opendesign:kling-4.5-preview',
      audioSyncMode: 'native',
      draft: baseDraft,
    }),
    /未声明支持原声/,
  );
});
