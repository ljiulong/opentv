import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import {
  HOME_IMPORT_ACCEPT,
  buildTextNodeDataFromContent,
  classifyDroppedFile,
  computeDropPositions,
  deriveImportProjectName,
  inferAspectRatioFromDimensions,
  isNodeAssetUploading,
  isZipArchiveFile,
  partitionHomeImportFiles,
} from '../shared/asset-drop.ts';
import {
  canConnectPorts,
  getQuickSpawnOptions,
} from '../shared/canvas-ports.ts';
import { getDefaultNodeDimensions } from '../shared/canvas-graph.ts';
import { validateCanvasNodeInputs } from '../shared/node-validation.ts';
import type { CanvasNode, NodeType } from '../shared/types.ts';
import { inferAssetKindFromFilename, ProjectStore } from '../server/projects/store.ts';
import {
  type ProviderGatewayLike,
  WorkflowExecutor,
} from '../server/workflows/executor.ts';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(async () => {
  await Promise.all(tempDirs.map((d) => rm(d, { recursive: true, force: true })));
});

describe('shared/asset-drop', () => {
  it('classifies all supported image, video, audio, script, text, and 3D model files', () => {
    assert.deepEqual(classifyDroppedFile('hero.png', 'image/png'), {
      nodeType: 'image',
      assetKind: 'image',
      label: 'hero',
    });
    assert.deepEqual(classifyDroppedFile('still.bmp'), {
      nodeType: 'image',
      assetKind: 'image',
      label: 'still',
    });
    assert.deepEqual(classifyDroppedFile('shot.mp4', 'video/mp4'), {
      nodeType: 'video',
      assetKind: 'video',
      label: 'shot',
    });
    assert.deepEqual(classifyDroppedFile('clip.avi'), {
      nodeType: 'video',
      assetKind: 'video',
      label: 'clip',
    });
    assert.deepEqual(classifyDroppedFile('voice.wav', 'audio/wav'), {
      nodeType: 'audio',
      assetKind: 'audio',
      label: 'voice',
    });
    assert.deepEqual(classifyDroppedFile('bgm.flac'), {
      nodeType: 'audio',
      assetKind: 'audio',
      label: 'bgm',
    });
    assert.deepEqual(classifyDroppedFile('brief.txt', 'text/plain'), {
      nodeType: 'text',
      assetKind: 'script',
      label: 'brief',
      isTextContent: true,
    });
    assert.deepEqual(classifyDroppedFile('notes.markdown'), {
      nodeType: 'text',
      assetKind: 'script',
      label: 'notes',
      isTextContent: true,
    });
    assert.deepEqual(classifyDroppedFile('captions.srt'), {
      nodeType: 'script',
      assetKind: 'script',
      label: 'captions',
      isTextContent: true,
      isStructuredScript: true,
    });
    assert.deepEqual(classifyDroppedFile('scene.fountain'), {
      nodeType: 'script',
      assetKind: 'script',
      label: 'scene',
      isTextContent: true,
      isStructuredScript: true,
    });
    assert.deepEqual(classifyDroppedFile('stage.glb', 'model/gltf-binary'), {
      nodeType: 'stage3d',
      assetKind: 'model3d',
      label: 'stage',
      isLiveGlb: true,
    });
    assert.deepEqual(classifyDroppedFile('prop.obj'), {
      nodeType: 'stage3d',
      assetKind: 'model3d',
      label: 'prop',
      isLiveGlb: false,
    });

    assert.equal(classifyDroppedFile('archive.zip', 'application/zip'), null);
    assert.equal(classifyDroppedFile('document.pdf', 'application/pdf'), null);
    assert.equal(classifyDroppedFile('installer.exe'), null);
  });

  it('partitions home import files for zip bundles, mixed assets, and unsupported files', () => {
    assert.ok(HOME_IMPORT_ACCEPT.includes('.opendesign-tv.zip'));
    assert.ok(HOME_IMPORT_ACCEPT.includes('.opentv.zip'));
    assert.equal(isZipArchiveFile('demo.opendesign-tv.zip'), true);
    assert.equal(isZipArchiveFile('demo.opentv.zip'), true);
    assert.ok(HOME_IMPORT_ACCEPT.includes('.odtv'));
    assert.equal(isZipArchiveFile('demo.ODTV'), true);
    assert.equal(isZipArchiveFile('bundle.zip'), true);
    assert.equal(isZipArchiveFile('hero.png'), false);

    const zipOnly = partitionHomeImportFiles([
      { name: 'story.opendesign-tv.zip', type: 'application/zip' },
    ]);
    assert.equal(zipOnly.zipFile?.name, 'story.opendesign-tv.zip');
    assert.equal(zipOnly.validEntries.length, 0);
    assert.equal(zipOnly.unsupportedNames.length, 0);

    const mixed = partitionHomeImportFiles([
      { name: 'scene-1.png', type: 'image/png' },
      { name: 'script.txt', type: 'text/plain' },
      { name: 'prop.glb', type: 'model/gltf-binary' },
      { name: 'archive.zip', type: 'application/zip' },
      { name: 'manual.pdf', type: 'application/pdf' },
    ]);
    assert.equal(mixed.zipFile, null);
    assert.deepEqual(
      mixed.validEntries.map((e) => e.cls.nodeType),
      ['image', 'text', 'stage3d'],
    );
    assert.deepEqual(mixed.unsupportedNames, ['archive.zip', 'manual.pdf']);

    const unsupportedOnly = partitionHomeImportFiles([
      { name: 'readme.pdf', type: 'application/pdf' },
    ]);
    assert.equal(unsupportedOnly.zipFile, null);
    assert.equal(unsupportedOnly.validEntries.length, 0);
    assert.deepEqual(unsupportedOnly.unsupportedNames, ['readme.pdf']);

    assert.equal(deriveImportProjectName([], 'zh-CN'), '导入画布');
    assert.equal(deriveImportProjectName([], 'en-US'), 'Imported Canvas');
    assert.equal(deriveImportProjectName(mixed.validEntries.slice(0, 1), 'zh-CN'), 'scene-1');
    assert.equal(deriveImportProjectName(mixed.validEntries, 'zh-CN'), 'scene-1 等 3 个素材');
    assert.equal(deriveImportProjectName(mixed.validEntries, 'en-US'), 'scene-1 (+2)');
  });

  it('infers nearest aspect ratio from media dimensions', () => {
    assert.equal(inferAspectRatioFromDimensions(1920, 1080), '16:9');
    assert.equal(inferAspectRatioFromDimensions(1080, 1920), '9:16');
    assert.equal(inferAspectRatioFromDimensions(1024, 1024), '1:1');
    assert.equal(inferAspectRatioFromDimensions(1440, 1080), '4:3');
    assert.equal(inferAspectRatioFromDimensions(1080, 1440), '3:4');
    assert.equal(inferAspectRatioFromDimensions(0, 1080), undefined);
    assert.equal(inferAspectRatioFromDimensions(undefined, undefined), undefined);
  });

  it('computes non-overlapping grid drop positions for single and multiple files', () => {
    const single = computeDropPositions({ x: 500, y: 400 }, 1);
    assert.deepEqual(single, [{ x: 360, y: 310 }]);

    const multi = computeDropPositions({ x: 500, y: 400 }, 5);
    assert.equal(multi.length, 5);
    const uniqueKeys = new Set(multi.map((p) => `${p.x},${p.y}`));
    assert.equal(uniqueKeys.size, 5);
    assert.ok(multi[1].x > multi[0].x);
    assert.ok(multi[3].y > multi[0].y);
  });

  it('parses text, structured script, and shotlist JSON into node payloads', () => {
    const plain = buildTextNodeDataFromContent('\uFEFF第一行故事梗概\n第二行补充细节');
    assert.equal(plain.nodeType, 'text');
    assert.equal(plain.label, '第一行故事梗概');
    assert.ok(plain.prompt.includes('第二行补充细节'));
    assert.equal(plain.outputText, plain.prompt);

    const srt = buildTextNodeDataFromContent('1\n00:00:00,000 --> 00:00:02,000\n雨夜街头', 'ep01.srt');
    assert.equal(srt.nodeType, 'script');
    assert.equal(srt.label, 'ep01');

    for (const [locale, title] of [['en-US', 'Shot 1'], ['zh-CN', '镜头 1']] as const) {
      const imported = buildTextNodeDataFromContent('[{"scene":"街道"},{"title":"原文"}]', 'shots.json', locale);
      assert.deepEqual(imported.scriptShots?.map(s => s.title), [title, '原文']);
    }
    const jsonShots = buildTextNodeDataFromContent(
      JSON.stringify({
        shots: [
          {
            title: '开场远景',
            scene: '赛博雨夜高架桥',
            visualPrompt: 'cyberpunk rainy overpass wide shot',
            dialogue: '开始了',
            durationSec: 4,
          },
        ],
      }),
      'storyboard.json',
    );
    assert.equal(jsonShots.nodeType, 'script');
    assert.equal(jsonShots.scriptShots?.length, 1);
    assert.equal(jsonShots.scriptShots?.[0].title, '开场远景');
    assert.equal(jsonShots.scriptShots?.[0].durationSec, 4);
  });

  it('tracks uploading state independently from node workflow status', () => {
    const uploadingNode: Pick<CanvasNode, 'data'> = {
      data: { label: 'clip', nodeType: 'video', status: 'idle', uploadState: 'uploading' },
    };
    const readyNode: Pick<CanvasNode, 'data'> = {
      data: { label: 'clip', nodeType: 'video', status: 'completed' },
    };
    assert.equal(isNodeAssetUploading(uploadingNode), true);
    assert.equal(isNodeAssetUploading(readyNode), false);
    assert.equal(isNodeAssetUploading(undefined), false);
  });
});

describe('downstream quick-spawn & validation for dropped asset nodes', () => {
  it('exposes director, stage3d, editor, and video-to-video options and passes port validation', () => {
    const imgDown = getQuickSpawnOptions('image', 'downstream');
    assert.ok(imgDown.some((o) => o.nodeType === 'director' && o.targetHandle === 'ref_image'));
    assert.ok(imgDown.some((o) => o.nodeType === 'stage3d' && o.targetHandle === 'ref_image'));
    assert.ok(imgDown.some((o) => o.nodeType === 'editor' && o.targetHandle === 'ref_image'));

    const textDown = getQuickSpawnOptions('text', 'downstream');
    assert.ok(textDown.some((o) => o.nodeType === 'stage3d' && o.targetHandle === 'prompt'));
    assert.ok(textDown.some((o) => o.nodeType === 'director' && o.targetHandle === 'prompt'));

    const vidDown = getQuickSpawnOptions('video', 'downstream');
    assert.ok(vidDown.some((o) => o.nodeType === 'video' && o.mode === 'video-to-video'));
    assert.ok(vidDown.some((o) => o.nodeType === 'editor' && o.targetHandle === 'video'));

    const allTypes: NodeType[] = ['text', 'script', 'director', 'image', 'video', 'audio', 'editor', 'stage3d'];
    for (const anchorType of allTypes) {
      for (const opt of getQuickSpawnOptions(anchorType, 'downstream')) {
        const check = canConnectPorts(
          anchorType,
          opt.sourceHandle,
          opt.nodeType,
          opt.targetHandle,
          opt.mode,
        );
        assert.equal(check.valid, true, `${anchorType} -> ${opt.id} should be port-compatible`);
      }
    }
  });

  it('validates stage3d captured images connected to downstream video/editor nodes', async () => {
    const root = await makeTempDir('opentv-stage3d-val-');
    const store = new ProjectStore(root);
    const { project, canvas } = await store.createProject({ name: 'Stage3D Test', kind: 'video' });
    const saved = await store.saveAssetBuffer(project.id, {
      buffer: Buffer.from('fake-png'),
      filename: 'cam-1.png',
      kind: 'image',
      source: 'uploaded',
    });

    const { node: stageNode } = await store.addNode(project.id, canvas.id, {
      id: 'stage-1',
      type: 'stage3d',
      position: { x: 80, y: 80 },
      data: {
        label: '3D 片场',
        status: 'completed',
        outputAssets: [
          {
            id: saved.id,
            relativePath: saved.relativePath,
            kind: 'image',
            name: saved.name,
            createdAt: saved.createdAt,
          },
        ],
      },
    });
    const { node: editorNode } = await store.addNode(project.id, canvas.id, {
      id: 'editor-1',
      type: 'editor',
      position: { x: 500, y: 80 },
      data: { label: '剪辑台' },
    });
    const { canvas: updated } = await store.connectNodes(project.id, canvas.id, {
      source: stageNode.id,
      target: editorNode.id,
      sourceHandle: 'out_image',
      targetHandle: 'ref_image',
    });

    const issue = validateCanvasNodeInputs(updated, editorNode);
    assert.equal(issue, null);
  });
});

describe('server store & workflow executor integration for dropped assets', () => {
  it('recognizes extended file kinds and sets model3d category on saveAssetBuffer', async () => {
    assert.equal(inferAssetKindFromFilename('frame.bmp'), 'image');
    assert.equal(inferAssetKindFromFilename('clip.avi'), 'video');
    assert.equal(inferAssetKindFromFilename('notes.markdown'), 'script');
    assert.equal(inferAssetKindFromFilename('lines.csv'), 'script');
    assert.equal(inferAssetKindFromFilename('pilot.fountain'), 'script');

    const root = await makeTempDir('opentv-store-drop-');
    const store = new ProjectStore(root);
    const { project } = await store.createProject({ name: 'Store Drop', kind: 'video' });
    const glbAsset = await store.saveAssetBuffer(project.id, {
      buffer: Buffer.from('glTF-binary'),
      filename: 'alley.glb',
      kind: 'model3d',
      source: 'uploaded',
    });
    assert.equal(glbAsset.kind, 'model3d');
    assert.equal(glbAsset.category, 'model3d');
  });

  it('wires upstream image references into director auto-wired shot image nodes', async () => {
    const root = await makeTempDir('opentv-dir-ref-');
    const store = new ProjectStore(root);
    const { project, canvas } = await store.createProject({ name: 'Director Ref', kind: 'video' });
    const imgAsset = await store.saveAssetBuffer(project.id, {
      buffer: Buffer.from('fake-image'),
      filename: 'ref-hero.png',
      kind: 'image',
      source: 'uploaded',
    });

    const { node: imgNode } = await store.addNode(project.id, canvas.id, {
      id: 'drop-img-1',
      type: 'image',
      position: { x: 80, y: 80 },
      data: {
        label: '主角参考图',
        status: 'completed',
        outputAssets: [
          {
            id: imgAsset.id,
            relativePath: imgAsset.relativePath,
            kind: 'image',
            name: imgAsset.name,
            createdAt: imgAsset.createdAt,
          },
        ],
      },
    });
    const { node: dirNode } = await store.addNode(project.id, canvas.id, {
      id: 'dir-1',
      type: 'director',
      position: { x: 420, y: 80 },
      data: {
        label: 'AI 导演台',
        prompt: '赛博雨夜追逐',
        autoCreateWorkflow: true,
      },
    });

    await store.connectNodes(project.id, canvas.id, {
      source: imgNode.id,
      target: dirNode.id,
      sourceHandle: 'out_image',
      targetHandle: 'ref_image',
    });

    const textPrompts: string[] = [];
    const mockProviders: ProviderGatewayLike = {
      async generateText(input) {
        textPrompts.push(input.prompt);
        return {
          text: JSON.stringify({
            title: '雨夜追逐',
            shots: [
              {
                index: 1,
                title: '街头亮相',
                scene: '霓虹街道',
                visualPrompt: 'neon cyberpunk street hero',
                motionPrompt: 'push in slowly',
                dialogue: '站住',
                durationSec: 4,
              },
            ],
          }),
          model: 'mock-text',
        };
      },
      async generateImage() {
        return { outputs: [], model: 'mock-img' };
      },
      async generateVideo() {
        return { outputs: [], model: 'mock-vid' };
      },
      async generateAudio() {
        return { outputs: [], model: 'mock-aud' };
      },
    };

    const executor = new WorkflowExecutor(store, mockProviders);
    const res = await executor.runNode(project.id, canvas.id, dirNode.id, { locale: 'en-US' });

    assert.equal(textPrompts.length, 1);
    assert.ok(textPrompts[0].includes('主角参考图'));
    const shotImgNodes = res.canvas.nodes.filter((n) => n.id.startsWith('shot-img-'));
    assert.equal(shotImgNodes.length, 1);
    assert.equal(shotImgNodes[0].data.label, 'Shot 1 Image · 街头亮相');
    for (const title of ['Shot 1 Video', 'Shot 1 Voiceover', 'Final Edit']) {
      assert.ok(res.canvas.nodes.some(node => node.data.label === title));
    }
    const refEdge = res.canvas.edges.find(
      (e) =>
        e.source === imgNode.id &&
        e.target === shotImgNodes[0].id &&
        e.targetHandle === 'ref_image',
    );
    assert.ok(refEdge, 'Director auto-wire should connect upstream image ref to generated shot image node');
  });

  for (const aspectRatio of ['9:16', '3:4', '16:9'] as const) {
    it(`keeps ${aspectRatio} director previews clear across repeated auto-wiring`, async () => {
      const store = new ProjectStore(await makeTempDir('opentv-dir-layout-'));
      const { project, canvas } = await store.createProject({ name: 'Shots', kind: 'video', aspectRatio });
      const { node } = await store.addNode(project.id, canvas.id, {
        type: 'director',
        position: { x: 120, y: 80 },
        data: { label: 'Director', prompt: 'Chase', aspectRatio, autoCreateWorkflow: true },
      });
      const shots = ['Stop!', '', 'Go!'].map((dialogue, i) => ({
        visualPrompt: `Scene ${i + 1}`, dialogue,
      }));
      const executor = new WorkflowExecutor(store, {
        async generateText() { return { text: JSON.stringify({ shots }), model: 'mock' }; },
        async generateImage() { throw new Error('Unexpected image generation'); },
        async generateVideo() { throw new Error('Unexpected video generation'); },
        async generateAudio() { throw new Error('Unexpected audio generation'); },
      });

      const first = await executor.runNode(project.id, canvas.id, node.id);
      const second = await executor.runNode(project.id, canvas.id, node.id);
      const nodes = second.canvas.nodes;
      assert.equal(first.canvas.nodes.length, 10);
      assert.equal(nodes.length, 19);
      assert.equal(nodes.filter(n => n.type === 'audio').length, 4);
      for (const old of first.canvas.nodes) {
        assert.deepEqual(nodes.find(n => n.id === old.id)?.position, old.position);
      }

      const bounds = nodes.map(n => {
        const { width, height } = getDefaultNodeDimensions(n.type, n.data.aspectRatio);
        const { x, y } = n.position;
        return { id: n.id, x, y, right: x + width, bottom: y + height };
      });
      const overlaps: string[] = [];
      for (const [i, a] of bounds.entries()) {
        for (const b of bounds.slice(i + 1)) {
          if (a.right > b.x && b.right > a.x && a.bottom > b.y && b.bottom > a.y) {
            overlaps.push(`${a.id} overlaps ${b.id}`);
          }
        }
      }
      assert.deepEqual(overlaps, []);
    });
  }

  it('collects mixed video, image, and audio assets in spatial order for editor nodes', async () => {
    const root = await makeTempDir('opentv-editor-mix-');
    const store = new ProjectStore(root);
    const { project, canvas } = await store.createProject({ name: 'Editor Mix', kind: 'video' });
    const imgAsset = await store.saveAssetBuffer(project.id, {
      buffer: Buffer.from('img-bytes'),
      filename: 'title-card.png',
      kind: 'image',
      source: 'uploaded',
    });
    const vidAsset = await store.saveAssetBuffer(project.id, {
      buffer: Buffer.from('vid-bytes'),
      filename: 'scene-01.mp4',
      kind: 'video',
      durationSec: 5,
      source: 'uploaded',
    });
    const audAsset = await store.saveAssetBuffer(project.id, {
      buffer: Buffer.from('aud-bytes'),
      filename: 'bgm.mp3',
      kind: 'audio',
      source: 'uploaded',
    });

    const { node: imgNode } = await store.addNode(project.id, canvas.id, {
      id: 'img-top',
      type: 'image',
      position: { x: 80, y: 60 },
      data: {
        label: '片头图',
        status: 'completed',
        outputAssets: [
          {
            id: imgAsset.id,
            relativePath: imgAsset.relativePath,
            kind: 'image',
            name: imgAsset.name,
            createdAt: imgAsset.createdAt,
          },
        ],
      },
    });
    const { node: vidNode } = await store.addNode(project.id, canvas.id, {
      id: 'vid-mid',
      type: 'video',
      position: { x: 80, y: 260 },
      data: {
        label: '正片片段',
        status: 'completed',
        durationSec: 5,
        outputAssets: [
          {
            id: vidAsset.id,
            relativePath: vidAsset.relativePath,
            kind: 'video',
            name: vidAsset.name,
            durationSec: 5,
            createdAt: vidAsset.createdAt,
          },
        ],
      },
    });
    const { node: audNode } = await store.addNode(project.id, canvas.id, {
      id: 'aud-bot',
      type: 'audio',
      position: { x: 80, y: 460 },
      data: {
        label: '背景配乐',
        status: 'completed',
        audioTrackKind: 'bgm',
        outputAssets: [
          {
            id: audAsset.id,
            relativePath: audAsset.relativePath,
            kind: 'audio',
            name: audAsset.name,
            createdAt: audAsset.createdAt,
          },
        ],
      },
    });
    const { node: editorNode } = await store.addNode(project.id, canvas.id, {
      id: 'editor-1',
      type: 'editor',
      position: { x: 460, y: 200 },
      data: { label: '导演剪辑台' },
    });

    await store.connectNodes(project.id, canvas.id, { source: imgNode.id, target: editorNode.id });
    await store.connectNodes(project.id, canvas.id, { source: vidNode.id, target: editorNode.id });
    await store.connectNodes(project.id, canvas.id, { source: audNode.id, target: editorNode.id });

    const mockProviders: ProviderGatewayLike = {
      async generateText(input) { return { text: input.prompt, model: 'mock' }; },
      async generateImage() { return { outputs: [], model: 'mock' }; },
      async generateVideo() { return { outputs: [], model: 'mock' }; },
      async generateAudio() { return { outputs: [], model: 'mock' }; },
    };

    const executor = new WorkflowExecutor(store, mockProviders);
    const latestCanvas = await store.getCanvas(project.id, canvas.id);
    const collector = executor as unknown as {
      collectUpstreamInputs(
        p: typeof project,
        c: typeof latestCanvas,
        n: CanvasNode,
      ): Promise<{
        visualClips: Array<{ path: string; durationSec?: number }>;
        audioTracks: Array<{ path: string; role?: string }>;
      }>;
    };
    const collected = await collector.collectUpstreamInputs(project, latestCanvas, editorNode);

    assert.equal(collected.visualClips.length, 2);
    assert.ok(collected.visualClips[0].path.endsWith(path.basename(imgAsset.relativePath)));
    assert.ok(collected.visualClips[1].path.endsWith(path.basename(vidAsset.relativePath)));
    assert.equal(collected.audioTracks.length, 1);
    assert.ok(collected.audioTracks[0].path.endsWith(path.basename(audAsset.relativePath)));
  });
});
