import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { VALID_MP3_BUFFER } from './fixtures/media.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { openDesignModelSupportsRequest } from '../shared/model-capabilities.ts';
import {
  buildModeSwitchAutoModelToast,
  countNodeMediaInputs,
  isStrictVideoTaskMode,
  resolveNodeModeSwitchPatch,
  resolveVideoModelSelectionPlan,
} from '../web/src/components/canvas/nodeModeSelection.ts';
import {
  buildOpenDesignImagePayload,
  buildOpenDesignVideoPayload,
  dedupeOpenDesignVideoReferenceImages,
  deriveOpenDesignUploadKeys,
  normalizeOpenDesignRow,
  OpenDesignMediaError,
  uploadOpenDesignReference,
} from '../server/providers/opendesign.ts';
import { detectBufferMimeType, knownMimeTypeFromPath, sniffBufferMimeType } from '../server/providers/media-mime.ts';
import { isTechnicalTransportDetail } from '../shared/media-limit.ts';
import {
  WorkflowExecutor,
  type ProviderGatewayLike,
} from '../server/workflows/executor.ts';

const SEEDANCE_FLASH_ROW = {
  model: 'doubao-seedance-2-5-flash-261115',
  kind: 'video',
  display_name: 'Seedance 2.5 Flash',
  description: 'Fast 480p/720p text-to-video and image-to-video',
  recommended_capabilities: ['text_to_video', 'image_to_video', 'fast'],
  capabilities: {
    max_input_images: 1,
    durations: { values: [5, 4, 6, 7, 8, 9, 10], default: 5 },
    resolutions: { values: ['720p', '480p'], default: '720p' },
    ratios: { values: ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9', 'adaptive'], default: '16:9' },
  },
};

const WAN_27_ROW = {
  model: 'wan-2.7',
  kind: 'video',
  display_name: 'Wan 2.7',
  capabilities: {
    max_input_images: 1,
    durations: { values: [5, 4, 6, 8, 10], default: 5 },
    resolutions: { values: ['720p', '1080p'], default: '720p' },
    ratios: { values: ['16:9', '9:16', '1:1', '4:3', '3:4', 'adaptive'], default: '16:9' },
  },
};

const MAGI_2_ROW = {
  model: 'magi-2',
  kind: 'video',
  display_name: 'MAGI-2',
  capabilities: {
    max_input_images: 10,
    durations: { values: [5, 10], default: 5 },
    resolutions: { values: ['1080p'], default: '1080p' },
    ratios: { values: ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'], default: '16:9' },
  },
};

const NANO_BANANA_3_ROW = {
  model: 'nano-banana-3',
  kind: 'image',
  display_name: 'Nano Banana 3',
  capabilities: {
    edits: true,
    max_input_images: 14,
    sizes: { values: ['1K', '2K', '4K'], default: '1K' },
    profiles: {
      generations: {
        profiles: [
          { aspect_ratio: '16:9', resolution: '1K' },
          { aspect_ratio: '16:9', resolution: '2K' },
          { aspect_ratio: '9:16', resolution: '1K' },
        ],
        default: { aspect_ratio: '16:9', resolution: '1K' },
      },
    },
  },
};

const SEEDREAM_FLASH_ROW = {
  model: 'seedream-5.0-flash',
  kind: 'image',
  display_name: 'Seedream 5.0 Flash',
  capabilities: {
    edits: true,
    max_input_images: 10,
    sizes: { values: ['1K', '1.5K', '2K'], default: '1K' },
  },
};

describe('OpenDesign AMR media model contracts & wire parameter mapping', () => {
  it('distinguishes multi-reference support from permission to mix frames and references', () => {
    const model = normalizeOpenDesignRow({ ...MAGI_2_ROW, recommended_capabilities: ['MULTI_REFERENCE'] });
    assert.ok(model);
    assert.ok(model.supportedModes?.includes('reference-to-video'));
    assert.ok(!model.supportedModes?.includes('video-to-video'));
    const references = [{ asset_id: 'a', role: 'reference' }, { asset_id: 'b', role: 'reference' }];
    const input = { modelId: 'magi-2', prompt: 'walk', images: references };
    assert.deepEqual(buildOpenDesignVideoPayload(input, model).images, references);
    assert.throws(() => buildOpenDesignVideoPayload({
      ...input, images: [{ asset_id: 'frame', role: 'first_frame' }, ...references],
    }, model), /Magi-2.*首帧.*参考图/);
  });

  it('populates supportedModes, defaultParams, paramSpecs, and capabilities for Seedance 2.5 Flash', () => {
    const desc = normalizeOpenDesignRow(SEEDANCE_FLASH_ROW);
    assert.ok(desc);
    assert.equal(desc.id, 'opendesign:doubao-seedance-2-5-flash-261115');
    assert.deepEqual(desc.supportedModes, ['text-to-video', 'image-to-video']);
    assert.equal(desc.supportsReferenceImages, true);
    assert.equal(desc.supportsFirstLastFrame, false);
    assert.equal(desc.supportsAudioOutput, true);
    assert.equal(openDesignModelSupportsRequest(desc, 'video', { mode: 'image-to-video' }), true);
    assert.equal(openDesignModelSupportsRequest(desc, 'video', { mode: 'reference-to-video' }), false);
    assert.throws(
      () =>
        buildOpenDesignVideoPayload(
          {
            modelId: 'doubao-seedance-2-5-flash-261115',
            mode: 'reference-to-video',
            prompt: 'dance',
            images: [{ asset_id: 'img-1', role: 'reference' }],
          },
          desc,
        ),
      /不支持「全能参考/,
    );
    assert.equal(desc.defaultParams?.aspectRatio, '16:9');
    assert.equal(desc.defaultParams?.resolution, '720p');
    assert.equal(desc.defaultParams?.durationSec, 5);

    const ratioSpec = desc.paramSpecs?.find((s) => s.key === 'aspectRatio');
    assert.ok(ratioSpec, 'Expected aspectRatio paramSpec');
    assert.ok(ratioSpec.options?.includes('16:9'));
    assert.ok(ratioSpec.options?.includes('auto'));
    assert.ok(ratioSpec.description?.includes('adaptive'));

    const resSpec = desc.paramSpecs?.find((s) => s.key === 'resolution');
    assert.deepEqual(resSpec?.options, ['720p', '480p']);

    const durSpec = desc.paramSpecs?.find((s) => s.key === 'durationSec');
    assert.equal(durSpec?.type, 'number');
    assert.equal(durSpec?.min, 4);
    assert.equal(durSpec?.max, 10);

    const audioSpec = desc.paramSpecs?.find((s) => s.key === 'generateAudio');
    assert.equal(audioSpec?.type, 'boolean');
  });

  it('sends AMR `ratio` (never `aspect_ratio`) for text-to-video requests', () => {
    const desc = normalizeOpenDesignRow(SEEDANCE_FLASH_ROW)!;
    const payload = buildOpenDesignVideoPayload(
      {
        modelId: 'doubao-seedance-2-5-flash-261115',
        prompt: 'Wide 16:9 tracking shot over neon harbor',
        aspectRatio: '16:9',
        resolution: '720p',
        duration: 5,
        generateAudio: true,
      },
      desc,
    );

    assert.equal(payload.ratio, '16:9');
    assert.equal('aspect_ratio' in payload, false, 'Must not send unsupported aspect_ratio key');
    assert.equal(payload.resolution, '720p');
    assert.equal(payload.duration, 5);
    assert.equal(payload.generate_audio, true);
  });

  it('uses ratio="adaptive" when first_frame is attached on first-frame-ratio video models', () => {
    const seedance = normalizeOpenDesignRow(SEEDANCE_FLASH_ROW)!;
    const payload = buildOpenDesignVideoPayload(
      {
        modelId: 'doubao-seedance-2-5-flash-261115',
        prompt: 'Slow dolly push-in',
        images: [{ asset_id: 'asset-123', role: 'first_frame' }],
        aspectRatio: '16:9',
        resolution: '720p',
        duration: 5,
      },
      seedance,
    );
    assert.equal(payload.ratio, 'adaptive');
    assert.equal('aspect_ratio' in payload, false);

    // Reference-only images (not first_frame/last_frame) keep the requested fixed ratio
    // on models that advertise reference-to-video support.
    const multiRefSeedance = normalizeOpenDesignRow({
      ...SEEDANCE_FLASH_ROW,
      recommended_capabilities: ['MULTI_REFERENCE'],
    })!;
    const refPayload = buildOpenDesignVideoPayload(
      {
        modelId: 'doubao-seedance-2-5-flash-261115',
        prompt: 'Character walking across bridge',
        images: [{ asset_id: 'asset-ref', role: 'reference' }],
        aspectRatio: '16:9',
      },
      multiRefSeedance,
    );
    assert.equal(refPayload.ratio, '16:9');
  });

  it('switches away from Seedance 2.5 Flash to a reference-capable model when selecting reference-to-video', () => {
    const seedance = normalizeOpenDesignRow(SEEDANCE_FLASH_ROW)!;
    const happywan = normalizeOpenDesignRow({
      model: 'happywan',
      kind: 'video',
      display_name: 'HappyWan',
      recommended_capabilities: ['MULTI_REFERENCE'],
      capabilities: {
        max_input_images: 50,
        max_input_videos: 10,
        durations: { values: [2, 3, 4, 5], default: 5 },
        resolutions: { values: ['480p', '720p'], default: '720p' },
        ratios: { values: ['adaptive', '9:16', '16:9'], default: '16:9' },
      },
    })!;
    const patch = resolveNodeModeSwitchPatch({
      nodeType: 'video',
      nodeData: {
        nodeType: 'video',
        label: '视频节点',
        status: 'idle',
        mode: 'image-to-video',
        model: seedance.id,
        providerId: 'opendesign-account',
      },
      modeId: 'reference-to-video',
      models: [seedance, happywan],
      providers: [{ id: 'opendesign-account', kind: 'opendesign-account', name: 'OpenDesign', enabled: true }],
      accountStatus: { mode: 'opendesign', signedIn: true, connectorInstalled: true, checkedAt: '2026-12-17T00:00:00Z' },
    });
    assert.equal(patch.mode, 'reference-to-video');
    assert.equal(patch.model, happywan.id);
    assert.equal(patch.providerId, 'opendesign-account');

    const toast = buildModeSwitchAutoModelToast({
      nodeType: 'video',
      modeId: patch.mode!,
      previousModelId: seedance.id,
      previousModel: seedance,
      nextModelId: patch.model,
      nextProviderId: patch.providerId,
      models: [seedance, happywan],
      isZh: true,
    });
    assert.match(toast ?? '', /Seedance 2\.5 Flash/);
    assert.match(toast ?? '', /全能参考/);
    assert.match(toast ?? '', /HappyWan/);

    // No toast when model does not change
    assert.equal(
      buildModeSwitchAutoModelToast({
        nodeType: 'video',
        modeId: 'image-to-video',
        previousModelId: seedance.id,
        previousModel: seedance,
        nextModelId: undefined,
        models: [seedance, happywan],
        isZh: true,
      }),
      undefined,
    );
  });

  it('plans explicit mode-preserving or media-aware cross-mode switches when picking video models', () => {
    const seedanceSingle = normalizeOpenDesignRow(SEEDANCE_FLASH_ROW)!;
    const seedanceFlf = normalizeOpenDesignRow({
      ...SEEDANCE_FLASH_ROW,
      model: 'doubao-seedance-2-5-flf',
      display_name: 'Seedance 2.5 FLF',
      capabilities: { ...SEEDANCE_FLASH_ROW.capabilities, max_input_images: 2 },
    })!;
    const happywan = normalizeOpenDesignRow({
      model: 'happywan',
      kind: 'video',
      display_name: 'HappyWan',
      recommended_capabilities: ['MULTI_REFERENCE'],
      capabilities: {
        max_input_images: 50,
        max_input_videos: 10,
        durations: { values: [2, 3, 4, 5], default: 5 },
        resolutions: { values: ['480p', '720p'], default: '720p' },
        ratios: { values: ['adaptive', '9:16', '16:9'], default: '16:9' },
      },
    })!;
    const t2vOnly = {
      id: 'minimax/h3-developer/text-to-video',
      name: 'MiniMax H3 T2V',
      displayName: 'MiniMax H3 T2V',
      providerId: 'atlascloud',
      providerKind: 'atlascloud' as const,
      modality: 'video' as const,
      costTier: 'standard' as const,
      categories: ['TEXT-TO-VIDEO'],
      supportedModes: ['text-to-video'],
    };

    // 1. Compatible model keeps reference-to-video unchanged
    const happyPlan = resolveVideoModelSelectionPlan({
      model: happywan,
      currentMode: 'reference-to-video',
      media: { imageCount: 1, videoCount: 0, audioCount: 0 },
      isZh: true,
    });
    assert.equal(happyPlan.compatible, true);
    assert.equal(happyPlan.targetMode, 'reference-to-video');
    assert.equal(happyPlan.modeChanged, false);

    // 2. Incompatible Flash with 1 image offers image-to-video (never silently text-to-video)
    const flashOneImg = resolveVideoModelSelectionPlan({
      model: seedanceSingle,
      currentMode: 'reference-to-video',
      media: { imageCount: 1, videoCount: 0, audioCount: 0 },
      isZh: true,
    });
    assert.equal(flashOneImg.compatible, false);
    assert.equal(flashOneImg.targetMode, 'image-to-video');
    assert.equal(flashOneImg.modeChanged, true);
    assert.equal(flashOneImg.switchActionLabel, '切为首帧生视频');
    assert.match(flashOneImg.incompatibilityNote ?? '', /用作首帧/);
    assert.match(flashOneImg.toastMessage ?? '', /首帧生视频/);

    // 3. Incompatible 2-frame model with 2 images recommends first-last-frame
    const flfTwoImgs = resolveVideoModelSelectionPlan({
      model: seedanceFlf,
      currentMode: 'reference-to-video',
      media: { imageCount: 2, videoCount: 0, audioCount: 0 },
      isZh: true,
    });
    assert.equal(flfTwoImgs.compatible, false);
    assert.equal(flfTwoImgs.targetMode, 'first-last-frame');
    assert.equal(flfTwoImgs.switchActionLabel, '切为首尾帧');

    // 4. Incompatible single-frame model with 2 images falls back to image-to-video and warns clearly
    const singleTwoImgs = resolveVideoModelSelectionPlan({
      model: seedanceSingle,
      currentMode: 'reference-to-video',
      media: { imageCount: 2, videoCount: 0, audioCount: 0 },
      isZh: true,
    });
    assert.equal(singleTwoImgs.targetMode, 'image-to-video');
    assert.match(singleTwoImgs.incompatibilityNote ?? '', /仅支持单张首帧/);

    // 5. Even with 0 connected images, picking Flash from reference-to-video prefers image-to-video over text-to-video
    const flashZeroImgs = resolveVideoModelSelectionPlan({
      model: seedanceSingle,
      currentMode: 'reference-to-video',
      media: { imageCount: 0, videoCount: 0, audioCount: 0 },
      isZh: true,
    });
    assert.equal(flashZeroImgs.targetMode, 'image-to-video');

    // 6. Pure text-to-video model with connected image explicitly warns media will be ignored
    const t2vWithImg = resolveVideoModelSelectionPlan({
      model: t2vOnly,
      currentMode: 'reference-to-video',
      media: { imageCount: 1, videoCount: 0, audioCount: 0 },
      isZh: true,
    });
    assert.equal(t2vWithImg.targetMode, 'text-to-video');
    assert.match(t2vWithImg.incompatibilityNote ?? '', /不使用当前素材/);

    // 7. Strict standalone video task modes and media input counting
    assert.equal(isStrictVideoTaskMode('video-extend'), true);
    assert.equal(isStrictVideoTaskMode('lipsync'), true);
    assert.equal(isStrictVideoTaskMode('upscale'), true);
    assert.equal(isStrictVideoTaskMode('reference-to-video'), false);
    assert.equal(isStrictVideoTaskMode('image-to-video'), false);

    const videoNode = {
      id: 'v1',
      type: 'video' as const,
      position: { x: 400, y: 0 },
      data: {
        nodeType: 'video' as const,
        label: 'Video',
        status: 'idle' as const,
        inputAssets: [{ id: 'a1', kind: 'image' as const, name: 'local.png', relativePath: 'assets/local.png', createdAt: '' }],
      },
    };
    const counts = countNodeMediaInputs(
      {
        id: 'c1',
        projectId: 'p1',
        name: 'Canvas',
        nodes: [
          { id: 'img1', type: 'image', position: { x: 0, y: 0 }, data: { nodeType: 'image', label: 'Img', status: 'completed' } },
          { id: 'vid0', type: 'video', position: { x: 0, y: 100 }, data: { nodeType: 'video', label: 'Vid', status: 'completed' } },
          videoNode,
        ],
        edges: [
          { id: 'e1', source: 'img1', target: 'v1', targetHandle: 'ref_image' },
          { id: 'e2', source: 'vid0', target: 'v1', targetHandle: 'video' },
        ],
        createdAt: '2026-12-17T00:00:00Z',
        updatedAt: '2026-12-17T00:00:00Z',
      },
      videoNode,
    );
    assert.deepEqual(counts, { imageCount: 2, videoCount: 1, audioCount: 0 });
  });

  it('respects per-model generate_audio constraints for wan-2.7 and magi-2', () => {
    const wan = normalizeOpenDesignRow(WAN_27_ROW)!;
    const wanPayload = buildOpenDesignVideoPayload(
      {
        modelId: 'wan-2.7',
        prompt: 'Ocean waves at dawn',
        aspectRatio: '16:9',
        resolution: '1080p',
        duration: 5,
        generateAudio: false,
      },
      wan,
    );
    assert.equal(wanPayload.ratio, '16:9');
    assert.equal('generate_audio' in wanPayload, false, 'wan-2.7 does not accept generate_audio');

    const magi = normalizeOpenDesignRow(MAGI_2_ROW)!;
    const magiFalsePayload = buildOpenDesignVideoPayload(
      {
        modelId: 'magi-2',
        prompt: 'Sword duel in rain',
        aspectRatio: '16:9',
        resolution: '720p',
        duration: 5,
        generateAudio: false,
      },
      magi,
    );
    assert.equal(magiFalsePayload.ratio, '16:9');
    assert.equal(magiFalsePayload.resolution, '1080p');
    assert.equal('generate_audio' in magiFalsePayload, false, 'magi-2 rejects generate_audio=false');

    const magiTruePayload = buildOpenDesignVideoPayload(
      {
        modelId: 'magi-2',
        prompt: 'Sword duel in rain',
        aspectRatio: '16:9',
        generateAudio: true,
      },
      magi,
    );
    assert.equal(magiTruePayload.generate_audio, true);
  });

  it('maps image output profiles and size fallback with uppercase resolution normalization', () => {
    const nb3 = normalizeOpenDesignRow(NANO_BANANA_3_ROW)!;
    assert.deepEqual(nb3.supportedModes, ['text-to-image', 'image-to-image']);
    const nbPayload = buildOpenDesignImagePayload(
      {
        modelId: 'nano-banana-3',
        prompt: 'Cinematic cyberpunk alley',
        aspectRatio: '16:9',
        resolution: '2k',
      },
      nb3,
    );
    assert.deepEqual(nbPayload.output, { aspect_ratio: '16:9', resolution: '2K' });

    const seedream = normalizeOpenDesignRow(SEEDREAM_FLASH_ROW)!;
    const sizeOnlyPayload = buildOpenDesignImagePayload(
      {
        modelId: 'seedream-5.0-flash',
        prompt: 'Minimalist studio portrait',
        resolution: '1.5k',
      },
      seedream,
    );
    assert.equal(sizeOnlyPayload.size, '1.5K');
    assert.equal('output' in sizeOnlyPayload, false);

    // Unsupported resolution on a sizes-only model clamps to defaultResolution instead of echoing invalid size.
    const clampedSizePayload = buildOpenDesignImagePayload(
      {
        modelId: 'seedream-5.0-flash',
        prompt: 'Minimalist studio portrait',
        resolution: '4K',
      },
      seedream,
    );
    assert.equal(clampedSizePayload.size, '1K');

    // Models publishing no image sizes omit `size` rather than forwarding an unvalidated value.
    const noSizesModel = normalizeOpenDesignRow({
      model: 'custom-image',
      kind: 'image',
      capabilities: {},
    })!;
    const noSizePayload = buildOpenDesignImagePayload(
      {
        modelId: 'custom-image',
        prompt: 'Studio product shot',
        resolution: '4K',
      },
      noSizesModel,
    );
    assert.equal('size' in noSizePayload, false);
  });

  it('derives deterministic upload init/commit keys and preserves caller idempotencyKey across retries', async () => {
    const firstAttemptUpload = deriveOpenDesignUploadKeys('req-retry-001', 'first-frame');
    const secondAttemptUpload = deriveOpenDesignUploadKeys('req-retry-001', 'first-frame');
    const lastFrameUpload = deriveOpenDesignUploadKeys('req-retry-001', 'last-frame');
    assert.deepEqual(firstAttemptUpload, secondAttemptUpload);
    assert.deepEqual(firstAttemptUpload, {
      initKey: 'req-retry-001-first-frame-init',
      commitKey: 'req-retry-001-first-frame-commit',
    });
    assert.notEqual(firstAttemptUpload.initKey, lastFrameUpload.initKey);

    const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-idempotency-test-'));
    try {
      const store = new ProjectStore(root);
      const { project, canvas } = await store.createProject({
        name: 'Idempotency Retry Test',
        kind: 'short-drama',
        aspectRatio: '16:9',
      });
      const { node: imgNode } = await store.addNode(project.id, canvas.id, {
        type: 'image',
        position: { x: 100, y: 100 },
        data: {
          label: 'Keyframe',
          prompt: 'Neon rain rooftop',
          model: 'opendesign:nano-banana-3',
          aspectRatio: '16:9',
        },
      });
      const { node: vidNode } = await store.addNode(project.id, canvas.id, {
        type: 'video',
        position: { x: 420, y: 100 },
        data: {
          label: 'Shot 1',
          prompt: 'Slow pan across neon harbor',
          model: 'opendesign:doubao-seedance-2-5-flash-261115',
          aspectRatio: '16:9',
          resolution: '480p',
          durationSec: 4,
        },
      });

      const seenImageKeys: Array<string | undefined> = [];
      const seenVideoKeys: Array<string | undefined> = [];
      let failFirstVideoAttempt = true;

      const stubGateway: ProviderGatewayLike = {
        async generateText() {
          return { text: 'ok', model: 'stub-text' };
        },
        async generateImage(input) {
          seenImageKeys.push(input.idempotencyKey);
          return {
            outputs: [{ buffer: Buffer.from('fake-png'), mimeType: 'image/png' }],
            model: input.model || 'opendesign:nano-banana-3',
          };
        },
        async generateVideo(input) {
          seenVideoKeys.push(input.idempotencyKey);
          if (failFirstVideoAttempt) {
            failFirstVideoAttempt = false;
            throw new Error('Simulated upstream timeout');
          }
          return {
            outputs: [{ buffer: Buffer.from('fake-mp4'), mimeType: 'video/mp4' }],
            model: input.model || 'opendesign:doubao-seedance-2-5-flash-261115',
          };
        },
        async generateAudio() {
          return {
            outputs: [{ buffer: Buffer.from('fake-mp3'), mimeType: 'audio/mpeg' }],
            model: 'stub-audio',
          };
        },
      };

      const executor = new WorkflowExecutor(store, stubGateway);

      // Retrying the same logical runNode call with the same caller-supplied key
      // must send the identical Idempotency-Key to the provider on both attempts.
      await assert.rejects(
        () =>
          executor.runNode(project.id, canvas.id, vidNode.id, {
            idempotencyKey: 'req-retry-001',
          }),
        /Simulated upstream timeout/,
      );

      const secondRun = await executor.runNode(project.id, canvas.id, vidNode.id, {
        idempotencyKey: 'req-retry-001',
      });
      assert.equal(secondRun.node.data.status, 'completed');
      assert.deepEqual(seenVideoKeys, ['req-retry-001', 'req-retry-001']);

      // Retrying runWorkflow with the same caller-supplied workflow key must derive
      // identical per-node keys across both workflow attempts.
      seenImageKeys.length = 0;
      seenVideoKeys.length = 0;

      const wf1 = await executor.runWorkflow(project.id, canvas.id, {
        idempotencyKey: 'wf-retry-001',
        nodeIds: [imgNode.id, vidNode.id],
      });
      assert.equal(wf1.job.status, 'completed');

      const wf2 = await executor.runWorkflow(project.id, canvas.id, {
        idempotencyKey: 'wf-retry-001',
        nodeIds: [imgNode.id, vidNode.id],
      });
      assert.equal(wf2.job.status, 'completed');

      assert.deepEqual(seenImageKeys, [
        `wf-retry-001:${imgNode.id}`,
        `wf-retry-001:${imgNode.id}`,
      ]);
      assert.deepEqual(seenVideoKeys, [
        `wf-retry-001:${vidNode.id}`,
        `wf-retry-001:${vidNode.id}`,
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('deduplicates first_frame and last_frame out of referenceImages to avoid exceeding max_input_images', () => {
    const bufA = Buffer.from([1, 2, 3]);
    const bufB = Buffer.from([4, 5, 6]);
    const bufExtra = Buffer.from([7, 8, 9]);

    assert.deepEqual(
      dedupeOpenDesignVideoReferenceImages({
        image: '/tmp/frame-a.png',
        lastImage: '/tmp/frame-b.png',
        referenceImages: ['/tmp/frame-a.png', '/tmp/frame-b.png'],
      }),
      [],
    );

    assert.deepEqual(
      dedupeOpenDesignVideoReferenceImages({
        image: bufA,
        lastImage: bufB,
        referenceImages: [Buffer.from([1, 2, 3]), bufExtra, Buffer.from([7, 8, 9]), Buffer.from([4, 5, 6])],
      }),
      [bufExtra],
    );
  });

  it('omits generate_audio for video models without audio controls (e.g. kling-4.5-preview)', () => {
    const klingDesc = normalizeOpenDesignRow({
      model: 'kling-4.5-preview',
      kind: 'video',
      display_name: 'Kling 4.5 Preview',
      capabilities: {
        max_input_images: 2,
        durations: { values: [5, 10], default: 10 },
        resolutions: { values: ['1080p', '480p'], default: '1080p' },
        ratios: { values: ['16:9', 'adaptive'], default: '16:9' },
      },
    })!;
    assert.equal(klingDesc.supportsAudioOutput, undefined);
    const klingPayload = buildOpenDesignVideoPayload(
      {
        modelId: 'kling-4.5-preview',
        prompt: 'Smooth 3D dolly push-in',
        images: [
          { asset_id: 'a1', role: 'first_frame' },
          { asset_id: 'a2', role: 'last_frame' },
        ],
        duration: 5,
        aspectRatio: '16:9',
        generateAudio: false,
      },
      klingDesc,
    );
    assert.equal('generate_audio' in klingPayload, false);
    assert.equal(klingPayload.ratio, 'adaptive');
  });

  it('OPEND-7190: gates extend on the task type enum, independently of the video model name', () => {
    const request = {
      modelId: 'video-input', prompt: 'train', mode: 'video-extend', aspectRatio: '9:16',
      videos: [{ asset_id: 'source', role: 'reference' }],
    };
    const descriptor = (taskType?: unknown) => normalizeOpenDesignRow({
      model: request.modelId, kind: 'video', capabilities: { max_input_videos: 1 },
      input_schema: { properties: taskType ? { omni_reference_task_type: taskType } : {} },
    })!;
    for (const model of [undefined, descriptor(), descriptor({ type: 'string' }), descriptor({ enum: ['auto', 'edit'] })]) {
      const payload = buildOpenDesignVideoPayload(request, model);
      assert.ok(!model?.supportedModes?.includes('video-extend'));
      assert.equal('omni_reference_task_type' in payload, false);
      assert.equal(payload.ratio, '9:16');
    }
    const supported = descriptor({ enum: ['extend'] });
    assert.ok(supported.supportedModes?.includes('video-extend'));
    const extension = buildOpenDesignVideoPayload(request, supported);
    assert.equal(extension.omni_reference_task_type, 'extend');
    assert.equal('ratio' in extension, false);
    assert.equal('omni_reference_task_type' in buildOpenDesignVideoPayload({ ...request, mode: undefined }, supported), false);
  });

  it('OPEND-7190: extension follows the source even when the catalog has a fixed default', () => {
    const request = {
      modelId: 'happywan', prompt: 'train', mode: 'extend', aspectRatio: '16:9',
      videos: [{ asset_id: 'source', role: 'reference' }],
    };
    for (const values of [['16:9', '9:16', 'adaptive'], ['16:9', '9:16']]) {
      const model = normalizeOpenDesignRow({
        model: request.modelId, kind: 'video',
        capabilities: { max_input_videos: 1, ratios: { values, default: '16:9' } },
        input_schema: { properties: { omni_reference_task_type: { enum: ['extend'] } } },
      })!;
      const ratioSpec = model.paramSpecs?.find(spec => spec.key === 'aspectRatio');
      assert.match(ratioSpec?.description ?? '', /source video/);
      const extension = buildOpenDesignVideoPayload(request, model);
      assert.equal(extension.omni_reference_task_type, 'extend');
      if (values.includes('adaptive')) assert.equal(extension.ratio, 'adaptive');
      else assert.equal('ratio' in extension, false);
      for (const mode of ['video-to-video', 'text-to-video']) {
        const videos = mode === 'video-to-video' ? request.videos : undefined;
        const regular = buildOpenDesignVideoPayload({ ...request, mode, videos }, model);
        assert.equal('omni_reference_task_type' in regular, false);
        assert.equal(regular.ratio, '16:9');
      }
    }
  });

  it('exposes video-to-video mode and forwards videos array for AMR video-input models (e.g. happywan)', () => {
    const happywanDesc = normalizeOpenDesignRow({
      model: 'happywan',
      kind: 'video',
      display_name: 'HappyWan',
      capabilities: {
        max_input_images: 50,
        max_input_videos: 10,
        durations: { values: [2, 3, 4, 5], default: 5 },
        resolutions: { values: ['480p', '720p', '1080p'], default: '480p' },
        ratios: { values: ['adaptive', '16:9'], default: 'adaptive' },
      },
    })!;
    assert.ok(happywanDesc.supportedModes?.includes('video-to-video'));
    assert.ok(happywanDesc.supportedModes?.includes('reference-to-video'));

    const payload = buildOpenDesignVideoPayload(
      {
        modelId: 'happywan',
        prompt: 'Restyle 3D whitebox push-in into rainy cyberpunk cinema',
        images: [{ asset_id: 'img-style-1', role: 'reference' }],
        videos: [{ asset_id: 'vid-block-1', role: 'reference' }],
        duration: 5,
        resolution: '720p',
        aspectRatio: '16:9',
      },
      happywanDesc,
    );
    assert.deepEqual(payload.videos, [{ asset_id: 'vid-block-1', role: 'reference' }]);
    assert.deepEqual(payload.images, [{ asset_id: 'img-style-1', role: 'reference' }]);
  });

  it('sanitizes plain-text Envoy 502/503/504 errors and sniffs magic-byte media MIME types', () => {
    assert.equal(new OpenDesignMediaError('video', 503, 'upstream connect error or disconnect/reset before headers. reset reason: connection termination').message, 'OpenDesign video submit HTTP 503: service_busy');
    assert.equal(new OpenDesignMediaError('image', 503, 'no healthy upstream').message, 'OpenDesign image submit HTTP 503: service_busy');
    assert.equal(new OpenDesignMediaError('video', 504, 'upstream request timeout').message, 'OpenDesign video submit HTTP 504: service_busy');
    assert.equal(knownMimeTypeFromPath('/tmp/noext'), undefined);
    assert.equal(knownMimeTypeFromPath('/tmp/clip.MOV'), 'video/quicktime');
    assert.equal(detectBufferMimeType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]), 'image'), 'image/jpeg');
    assert.equal(detectBufferMimeType(Buffer.from('RIFF\x00\x00\x00\x00WAVE', 'latin1'), 'audio'), 'audio/wav');
    assert.equal(detectBufferMimeType(Buffer.from('OggS\x00\x00\x00\x00\x00\x00\x00\x00', 'latin1'), 'video'), 'video/ogg');
    assert.equal(detectBufferMimeType(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]), Buffer.from('matroska')]), 'video'), 'video/x-matroska');
    assert.equal(detectBufferMimeType(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(128), Buffer.from('matroska')]), 'video'), 'video/x-matroska');
    assert.equal(
      detectBufferMimeType(Buffer.from('1a45dfa3a94286810142f7810142f2810442f38108ec847765626d4282886d6174726f736b614287810442858102', 'hex'), 'video'),
      'video/x-matroska',
    );
    assert.equal(
      detectBufferMimeType(Buffer.from('1a45dfa301000000000000294286810142f7810142f2810442f381084282847765626d4287810442858102ec886d6174726f736b61', 'hex'), 'video'),
      'video/webm',
    );
    assert.equal(detectBufferMimeType(Buffer.from('\x00\x00\x00\x18ftypisom\x00\x00\x00\x00', 'latin1'), 'video'), 'video/mp4');
    assert.equal(sniffBufferMimeType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]), 'image'), 'image/png');
    assert.equal(sniffBufferMimeType(Buffer.from([0xff, 0xf1, 0x50, 0x80, 0, 0, 0, 0, 0, 0, 0, 0]), 'audio'), 'audio/aac');
    // FFmpeg-generated ID3v2.4-tagged ADTS AAC (0.05s mono silence)
    const id3TaggedAac = Buffer.from(
      'SUQzBAAAAAAAMFRJVDIAAAADAAADdABUU1NFAAAADwAAA0xhdmY2My4xNi4xMDAAAAAAAAAAAAAAAP/xbEADn/zeAgBMYXZjNjMuMjQuMTAwAAAAQA7/8WxAAX/8AAAgBw==',
      'base64',
    );
    assert.equal(sniffBufferMimeType(id3TaggedAac, 'audio'), 'audio/aac');
    assert.equal(detectBufferMimeType(id3TaggedAac, 'audio'), 'audio/aac');
    assert.equal(sniffBufferMimeType(VALID_MP3_BUFFER, 'audio'), 'audio/mpeg');
    // ID3v2.4 with footer flag (0x10) and zero padding before ADTS frame
    const id3FooterAac = Buffer.concat([
      Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x10, 0x00, 0x00, 0x00, 0x04]),
      Buffer.alloc(14),
      Buffer.from([0x00, 0x00, 0xff, 0xf9, 0x50, 0x80]),
    ]);
    assert.equal(sniffBufferMimeType(id3FooterAac, 'audio'), 'audio/aac');
    // Truncated ID3v2 header returns undefined so callers fall back to file extension instead of forcing audio/mpeg
    const truncatedId3 = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00]);
    assert.equal(sniffBufferMimeType(truncatedId3, 'audio'), undefined);
    assert.equal(detectBufferMimeType(truncatedId3, 'audio'), 'audio/mpeg');
    assert.equal(sniffBufferMimeType(Buffer.from('plain text payload'), 'image'), undefined);
    assert.equal(isTechnicalTransportDetail('\n'.repeat(20_000)), false);
    assert.equal(isTechnicalTransportDetail('Model temporarily unavailable; see https://status.example.com'), false);
    assert.equal(isTechnicalTransportDetail('GET https://cdn.example/a?X-Amz-Signature=secret failed'), true);
    assert.equal(isTechnicalTransportDetail('Failed to fetch https://cdn.example/video#access_token=secret'), true);
    assert.equal(
      new OpenDesignMediaError('video', 503, 'GET https://cdn.example/a?X-Amz-Signature=secret failed').message,
      'OpenDesign video submit HTTP 503: service_busy',
    );
    assert.equal(
      new OpenDesignMediaError('video', 503, 'Model temporarily unavailable; see https://status.example.com').message,
      'OpenDesign video submit HTTP 503: Model temporarily unavailable; see https://status.example.com',
    );
  });

  it('preserves audio/aac at both upload init and storage PUT for ID3-tagged AAC files', async () => {
    const id3TaggedAac = Buffer.from(
      'SUQzBAAAAAAAMFRJVDIAAAADAAADdABUU1NFAAAADwAAA0xhdmY2My4xNi4xMDAAAAAAAAAAAAAAAP/xbEADn/zeAgBMYXZjNjMuMjQuMTAwAAAAQA7/8WxAAX/8AAAgBw==',
      'base64',
    );
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'opentv-id3-aac-upload-'));
    const aacPath = path.join(tmp, 'tagged.aac');
    const mp3Path = path.join(tmp, 'tagged.mp3');
    await writeFile(aacPath, id3TaggedAac);
    await writeFile(mp3Path, VALID_MP3_BUFFER);

    const seen: Array<{ stage: 'init' | 'put'; mimeType?: string }> = [];
    const server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks);
      if (req.method === 'POST' && req.url === '/api/v1/media/uploads') {
        const parsed = JSON.parse(body.toString('utf8')) as { mime_type?: string };
        seen.push({ stage: 'init', mimeType: parsed.mime_type });
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ asset_id: 'asset-audio-1', upload_url: `http://127.0.0.1:${port}/storage/put` }));
        return;
      }
      if (req.method === 'PUT' && req.url === '/storage/put') {
        seen.push({ stage: 'put', mimeType: req.headers['content-type'] });
        res.writeHead(200);
        res.end();
        return;
      }
      if (req.method === 'POST' && req.url === '/api/v1/media/uploads/asset-audio-1/commit') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
        return;
      }
      res.writeHead(404).end();
    });

    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const apiBase = `http://127.0.0.1:${port}`;

      const aacAssetId = await uploadOpenDesignReference(apiBase, 'test-token', aacPath, undefined, 'task-aac', 'audio-0', undefined, 'audio');
      assert.equal(aacAssetId, 'asset-audio-1');
      assert.deepEqual(seen, [
        { stage: 'init', mimeType: 'audio/aac' },
        { stage: 'put', mimeType: 'audio/aac' },
      ]);

      seen.length = 0;
      const mp3AssetId = await uploadOpenDesignReference(apiBase, 'test-token', mp3Path, undefined, 'task-mp3', 'audio-0', undefined, 'audio');
      assert.equal(mp3AssetId, 'asset-audio-1');
      assert.deepEqual(seen, [
        { stage: 'init', mimeType: 'audio/mpeg' },
        { stage: 'put', mimeType: 'audio/mpeg' },
      ]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
