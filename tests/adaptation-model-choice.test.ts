import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasEdge, CanvasNode, ModelDescriptor } from '../shared/types.ts';
import {
  configureProduction, decodeImageModelChoice, editedPortraitRisk, encodeImageModelChoice,
  findImageModel, readProduction, recommendProductionVideo, recommendScriptVideo,
} from '../shared/adapt-production.ts';

function video(id: string, durations: number[], options: Partial<ModelDescriptor> = {}) {
  return { id, modality: 'video', supportsAudioOutput: true,
    supportedModes: ['image-to-video', 'text-to-video'], capabilities: { durations },
    ...options } as ModelDescriptor;
}
const long = video('opendesign:wan-2.7', [5, 14, 15]);
const other = video('opendesign:other', [5, 14]);
const short = video('opendesign:short', [4, 5]);
const direct = video('opendesign:direct', [5, 15], { supportedModes: ['text-to-video'] });

test('auto chooses a single eligible model before dispatch and respects previous choice', () => {
  assert.equal(recommendProductionVideo([short, other, long])?.id, long.id);
  assert.equal(recommendProductionVideo([short, other, long], { preferredId: other.id })?.id, other.id);
  assert.equal(recommendProductionVideo([{ ...long, available: false }, other])?.id, other.id);
  assert.equal(recommendProductionVideo([short, other, long], { excluded: [long.id], durations: [14, 5] })?.id, other.id);
  assert.equal(recommendProductionVideo([short, long], { excluded: [long.id], durations: [14] }), undefined);
});

test('recommendations protect locked portraits, sound, and the whole duration list', () => {
  assert.equal(recommendProductionVideo([direct], { requireFrames: true }), undefined);
  assert.equal(recommendProductionVideo([direct, short], { durations: [15], direct: true })?.id, direct.id);
  assert.equal(recommendProductionVideo([direct, short], { durations: [5] })?.id, short.id);
  assert.equal(recommendProductionVideo([direct, short], { preferredId: direct.id })?.id, direct.id);
  assert.equal(recommendProductionVideo([direct, short], { preferredId: direct.id, requireFrames: true })?.id, short.id);
  assert.equal(recommendProductionVideo([{ ...long, supportsAudioOutput: false }], { requireAudio: true }), undefined);
  assert.equal(recommendProductionVideo([direct, other], { durations: [14, 15] }), undefined);
});

test('live-action preflight keeps the whole edited-frame plan compatible, including a previous recommendation', () => {
  const seedance = video('opendesign:doubao-seedance-2-5-260628', [4, 5, 14, 30]);
  const refOnly = video('reference-only', [14], { supportedModes: ['reference-to-video'], supportsReferenceImages: true });
  const options = { preferredId: seedance.id, requireFrames: true, liveCast: true };
  assert.equal(recommendScriptVideo([seedance, other], true, seedance.id), other);
  assert.equal(recommendScriptVideo([seedance, other], false, seedance.id), seedance);
  assert.equal(recommendProductionVideo([seedance, other, refOnly], { ...options, durations: [14] }), other);
  assert.equal(recommendProductionVideo([seedance, refOnly, direct, short], { ...options, durations: [14] }), undefined);
  assert.equal(recommendProductionVideo([seedance, other], { ...options, durations: [30] }), undefined);
  assert.equal(recommendProductionVideo([seedance, other], { ...options, excluded: [other.id] }), undefined);
  assert.equal(recommendProductionVideo([seedance, { ...other, supportsAudioOutput: false }],
    { ...options, requireAudio: true }), undefined);
  assert.equal(recommendProductionVideo([seedance], { liveCast: true, direct: true }), seedance);
  assert.equal(editedPortraitRisk(seedance, true, true), false);
  assert.equal(editedPortraitRisk(seedance.id, true, false), true);
  assert.equal(editedPortraitRisk(seedance.id, false, false), false);
});

test('composite (imageProviderId, imageModel) selection disambiguates same-named models and preserves completed image nodes on sync', () => {
  const alpha = { id: 'nano-banana-3', providerId: 'prov-alpha', modality: 'image' } as ModelDescriptor;
  const beta = { id: 'nano-banana-3', providerId: 'prov-beta', modality: 'image' } as ModelDescriptor;
  const encodedBeta = encodeImageModelChoice(beta);
  assert.equal(encodedBeta, 'prov-beta::nano-banana-3');
  assert.deepEqual(decodeImageModelChoice(encodedBeta), { imageProviderId: 'prov-beta', imageModel: 'nano-banana-3' });
  assert.equal(findImageModel([alpha, beta], 'nano-banana-3', 'prov-beta'), beta);
  assert.equal(findImageModel([alpha, beta], 'nano-banana-3', 'prov-missing'), undefined);

  const nodes: CanvasNode[] = [
    {
      id: 'adapt-script', type: 'script', position: { x: 0, y: 0 },
      data: { label: 'script', nodeType: 'script', status: 'completed', scriptShots: [{
        id: 'shot-1', index: 1, title: 'S1', scene: '街', camera: '中景', characters: ['甲'],
        visualPrompt: 'open', motionPrompt: 'move', dialogue: '', durationSec: 5,
        imageNodeId: 'adapt-shot-1-img', videoNodeId: 'adapt-shot-1-vid',
      }] },
    },
    {
      id: 'adapt-char-1', type: 'image', position: { x: 0, y: 0 },
      data: {
        label: 'char1', nodeType: 'image', status: 'completed', providerId: 'prov-alpha', model: 'nano-banana-3',
        outputAssets: [{ id: 'a1', kind: 'image', name: 'c1.png', relativePath: 'c1.png', createdAt: '2026-01-01T00:00:00.000Z' }],
      },
    },
    {
      id: 'adapt-scene-1', type: 'image', position: { x: 0, y: 0 },
      data: { label: 'scene1', nodeType: 'image', status: 'idle', providerId: 'prov-alpha', model: 'nano-banana-3' },
    },
    {
      id: 'adapt-shot-1-img', type: 'image', position: { x: 0, y: 0 },
      data: { label: 'frame1', nodeType: 'image', status: 'idle', providerId: 'prov-alpha', model: 'nano-banana-3' },
    },
    {
      id: 'adapt-shot-1-vid', type: 'video', position: { x: 0, y: 0 },
      data: { label: 'vid1', nodeType: 'video', status: 'idle', model: long.id, mode: 'image-to-video' },
    },
    {
      id: 'adapt-editor', type: 'editor', position: { x: 0, y: 0 },
      data: { label: 'editor', nodeType: 'editor', status: 'idle' },
    },
  ];
  const edges: CanvasEdge[] = [{ id: 'e1', source: 'adapt-shot-1-img', target: 'adapt-shot-1-vid' }];
  const story = {
    characters: [{ id: 'c1', name: '甲', role: '', description: '', visualPrompt: 'coat', voiceStyle: 'calm' }],
    scenes: [{ id: 's1', name: '街', description: '', visualPrompt: 'street' }],
    shots: [{ index: 1, title: 'S1', sceneId: 's1', characterIds: ['c1'], durationSec: 5, camera: '中景', visualPrompt: 'open', motionPrompt: 'move', dialogue: '' }],
  };

  configureProduction({ nodes, edges }, story, {
    imageProviderId: 'prov-beta', imageModel: 'nano-banana-3',
    videoModel: long.id, audioModel: 'opendesign:byteplus-tts-2', audioSyncMode: 'native', burnSubtitles: true,
  }, long);

  assert.equal(nodes[1].data.providerId, 'prov-alpha');
  assert.equal(nodes[1].data.model, 'nano-banana-3');
  assert.equal(nodes[2].data.providerId, 'prov-beta');
  assert.equal(nodes[2].data.model, 'nano-banana-3');
  assert.equal(nodes[3].data.providerId, 'prov-beta');
  assert.equal(nodes[3].data.model, 'nano-banana-3');
  assert.equal(readProduction(nodes).imageProviderId, 'prov-beta');
});
