import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Hono } from 'hono';
import { PNG } from 'pngjs';
import type { AdaptDraft } from '../shared/remake-types.ts';
import type { ModelDescriptor } from '../shared/types.ts';
import {
  hasImageMetaFields, preferredAdaptImageChoice, preferredAdaptImageModel,
  stripImageMetaFields, stripImageSyncMetaFields, withLegacyDraftFallback, type LegacyDraftSendMode,
} from '../shared/adapt-production.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { resolveMediaBinaries } from '../server/media/ffmpeg.ts';
import { OpenDesignMediaError } from '../server/providers/opendesign.ts';
import type { ImageGenerationRequest, ProviderService } from '../server/providers/store.ts';
import { portraitError } from '../server/remake/portrait-error.ts';
import { registerRemakeRoutes } from '../server/remake/routes.ts';

test('cast selection excludes disabled, edit-only and incompatible output profiles and preserves providerId', () => {
  const models = [
    { id: 'opendesign:nano-banana-3', providerId: 'opendesign-account', available: false },
    { id: 'opendesign:gpt-image-2.6-flare', providerId: 'opendesign-account', supportedModes: ['image-to-image'] },
    { id: 'only-square', providerId: 'prov-sq', capabilities: { imageProfiles: [{ aspectRatio: '1:1', resolution: '1K' }] } },
    { id: 'can-pose', providerId: 'prov-pose', supportedModes: ['t2i'] },
  ] as ModelDescriptor[];
  assert.equal(preferredAdaptImageModel(models, '3:4'), 'can-pose');
  assert.deepEqual(preferredAdaptImageChoice(models, '3:4'), { imageProviderId: 'prov-pose', imageModel: 'can-pose' });
  assert.equal(preferredAdaptImageModel(models.slice(0, 3), '3:4'), '');
  assert.equal(preferredAdaptImageModel(models, '1:1'), 'only-square');
});

test('cast failures are localized without exposing provider response bodies', () => {
  const cases: [Error, string][] = [
    [new OpenDesignMediaError('image', 400, 'unknown or unavailable model'), 'MODEL'],
    [new OpenDesignMediaError('image', 400, 'unpublished output profile for model'), 'PROFILE'],
    [new OpenDesignMediaError('image', 400, 'invalid_request'), 'INPUT'],
    [new OpenDesignMediaError('image', 401, 'expired'), 'AUTH'],
    [new OpenDesignMediaError('image', 402, 'insufficient_balance'), 'BALANCE'],
    [new OpenDesignMediaError('image', 403, 'tier_model_not_entitled'), 'ACCESS'],
    [new OpenDesignMediaError('image', 403, 'content_policy_violation'), 'CONTENT'],
    [new OpenDesignMediaError('image', 429, 'concurrency_limit'), 'BUSY'],
    [new OpenDesignMediaError('image', 503, 'not available'), 'PROVIDER'],
    [new Error('OpenDesign task failed: {"code":"provider_error"} (task_id=test1234)'), 'TASK'],
    [new Error('OpenDesign media generation timed out'), 'TIMEOUT'],
    [new Error('Failed to download generated media (403)'), 'DOWNLOAD'],
    [new Error('fetch failed'), 'NETWORK'],
    [new Error('unexpected'), 'FAILED'],
  ];
  for (const [cause, category] of cases) {
    cause.message += ' https://example.invalid/private Bearer sk-SECRET';
    const result = portraitError(cause);
    assert.equal(result.code, 'PORTRAIT_' + category);
    assert.match(result.message, /\p{Script=Han}/u);
    assert.doesNotMatch(result.message, /private|sk-|task_id|Bearer|https:|HTTP|provider_error/);
  }
});

test('cast API submits once with explicit (imageProviderId, imageModel) and keeps failure categories', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-cast-svc-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const requests: ImageGenerationRequest[] = [];
  const providers = {
    async generateImage(req: ImageGenerationRequest) {
      requests.push(req);
      throw new Error('OpenDesign task failed: {"code":"provider_error","private":"SECRET"} (task_id=sample123)');
    },
    async listModels() { return []; },
  } as unknown as ProviderService;
  const app = new Hono();
  registerRemakeRoutes(app, { providers, store: new ProjectStore(root) });
  const post = (imageModel?: string, imageProviderId?: string) => app.request('/api/remake/cast/generate', {
    method: 'POST', headers: { host: 'localhost:3000', 'content-type': 'application/json' },
    body: JSON.stringify({ name: '测试', description: '一位青年画家', aspectRatio: '3:4', imageProviderId, imageModel }),
  });
  const unavailable = await post();
  assert.equal(unavailable.status, 422);
  assert.equal((await unavailable.json()).code, 'PORTRAIT_MODEL');
  assert.equal(requests.length, 0);

  const response = await post('opendesign:gpt-image-2', 'provider-alpha');
  assert.equal(response.status, 502);
  const data = await response.json();
  assert.equal(data.code, 'PORTRAIT_TASK');
  assert.match(data.error, /重试/);
  assert.doesNotMatch(JSON.stringify(data), /SECRET|task_id/);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, 'opendesign:gpt-image-2');
  assert.equal(requests[0].providerId, 'provider-alpha');
  assert.equal(requests[0].requiredProviderId, 'provider-alpha');
  assert.equal(requests[0].mode, 'text-to-image');
  assert.equal(requests[0].aspectRatio, '3:4');
});

test('cast API converts generated portrait and returns effective (providerId, model)', async (t) => {
  const { ffmpeg } = await resolveMediaBinaries();
  if (!ffmpeg) return t.skip('requires FFmpeg');
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-cast-svc-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const png = new PNG({ width: 8, height: 8 });
  const pngBuf = PNG.sync.write(png);
  const requests: ImageGenerationRequest[] = [];
  const providers = {
    async generateImage(req: ImageGenerationRequest) {
      requests.push(req);
      return {
        providerId: req.providerId ?? 'resolved-provider',
        modelId: req.model ?? 'resolved-model',
        outputs: [{ buffer: pngBuf, mimeType: 'image/png', ext: 'png' }],
      };
    },
    async listModels() { return []; },
  } as unknown as ProviderService;
  const app = new Hono();
  registerRemakeRoutes(app, { providers, store: new ProjectStore(root) });
  const ok = await app.request('/api/remake/cast/generate', {
    method: 'POST', headers: { host: 'localhost:3000', 'content-type': 'application/json' },
    body: JSON.stringify({ name: '测试', description: '一位青年画家', aspectRatio: '3:4', imageProviderId: 'provider-beta', imageModel: 'shared-nano' }),
  });
  assert.equal(ok.status, 201);
  const okBody = await ok.json();
  assert.equal(okBody.providerId, 'provider-beta');
  assert.equal(okBody.model, 'shared-nano');
  assert.equal(okBody.modelUsed, 'shared-nano');
  assert.equal(requests[0].providerId, 'provider-beta');
  assert.equal(requests[0].requiredProviderId, 'provider-beta');
});

test('PATCH /api/remake/adapt/:id/draft accepts causal image sync metadata and legacy fallback strips them', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-draft-schema-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const analysisId = 'adapt-draft-meta-test';
  const dir = path.join(root, '.adaptations', analysisId);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'analysis.json'), JSON.stringify({
    id: analysisId, sourceKind: 'story', sourceTitle: '雨夜来电', aspectRatio: '9:16', modelUsed: 'm',
    logline: '测试', viralFormula: { openingHook: '', coreConflict: '', turningPoint: '', pacingNote: '' },
    characters: [], relationships: [], beats: [], suggestions: [], createdAt: '2026-01-01T00:00:00.000Z',
  }));
  const providers = { async listModels() { return []; } } as unknown as ProviderService;
  const app = new Hono();
  registerRemakeRoutes(app, { providers, store: new ProjectStore(root) });

  const draft: AdaptDraft = {
    analysisId, runId: 'run-meta-1', adaptedTitle: '测试版', logline: 'L', genreTag: '悬疑', visualStyle: '真人',
    recommendedKind: 'short-drama', recommendedVideoModel: 'v1', aspectRatio: '9:16', modelUsed: 'm',
    imageProviderId: 'prov-b', imageModel: 'flux-pro',
    imageChoiceUpdatedAt: 1_700_000_000_123, imageChoicePendingSync: true,
    characters: [{ id: 'c1', name: '甲', role: '主角', description: 'd', visualPrompt: 'v', voiceStyle: '低沉', portraitProviderId: 'prov-b', portraitModel: 'flux-pro' }],
    scenes: [{ id: 's1', name: '天台', description: 'd', visualPrompt: 'v' }],
    shots: [{ index: 1, title: 'S1', sceneId: 's1', characterIds: ['c1'], durationSec: 5, camera: '中景', visualPrompt: 'v', motionPrompt: 'm', dialogue: '' }],
  };

  const res = await app.request(`/api/remake/adapt/${analysisId}/draft`, {
    method: 'PATCH',
    headers: { host: 'localhost:3000', 'content-type': 'application/json' },
    body: JSON.stringify(draft),
  });
  assert.equal(res.status, 200);
  const body = await res.json() as { draft: AdaptDraft };
  assert.equal(body.draft.imageChoiceUpdatedAt, 1_700_000_000_123);
  assert.equal(body.draft.imageChoicePendingSync, true);

  const strippedSync = stripImageSyncMetaFields(draft);
  assert.equal(strippedSync.imageProviderId, 'prov-b');
  assert.equal(strippedSync.imageModel, 'flux-pro');
  assert.equal(strippedSync.imageChoiceUpdatedAt, undefined);
  assert.equal(strippedSync.imageChoicePendingSync, undefined);

  // Progressive legacy fallback: intermediate servers (supporting imageProviderId, rejecting sync meta)
  // retry with without-sync-meta and KEEP imageProviderId; older servers fall back further to without-image-meta.
  const strictErr = Object.assign(new Error('Strict schema rejected field'), { code: 'INVALID_INPUT' as const });
  const isStrict = (err: unknown) => typeof err === 'object' && err !== null && (err as { code?: string }).code === 'INVALID_INPUT';
  const intermediateModes: LegacyDraftSendMode[] = [];
  const intermediateRes = await withLegacyDraftFallback(draft, isStrict, async (mode) => {
    intermediateModes.push(mode);
    if (mode === 'full') throw strictErr;
    return mode === 'without-sync-meta' ? stripImageSyncMetaFields(draft) : stripImageMetaFields(draft);
  }, true);
  assert.deepEqual(intermediateModes, ['full', 'without-sync-meta']);
  assert.equal(intermediateRes.imageProviderId, 'prov-b');

  const legacyModes: LegacyDraftSendMode[] = [];
  const legacyRes = await withLegacyDraftFallback(draft, isStrict, async (mode) => {
    legacyModes.push(mode);
    if (mode !== 'without-image-meta') throw strictErr;
    return stripImageMetaFields(draft);
  }, true);
  assert.deepEqual(legacyModes, ['full', 'without-sync-meta', 'without-image-meta']);
  assert.equal(legacyRes.imageProviderId, undefined);

  assert.equal(hasImageMetaFields({ ...draft, imageProviderId: undefined, imageModel: undefined, characters: [{ ...draft.characters[0], portraitProviderId: undefined, portraitModel: undefined }] }), true);
  const stripped = stripImageMetaFields(draft);
  assert.equal(stripped.imageProviderId, undefined);
  assert.equal(stripped.imageModel, undefined);
  assert.equal(stripped.imageChoiceUpdatedAt, undefined);
  assert.equal(stripped.imageChoicePendingSync, undefined);
  assert.equal(hasImageMetaFields(stripped), false);
});

test('GET /api/remake/adapt/:id hydrates active workflow from live canvas so direct casting preserves Step 3 model/provider even after failed draft PATCH', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-adapt-reopen-canvas-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { findImageModel } = await import('../shared/adapt-production.ts');
  const { buildCastPortraitRequest, buildWorkflowRequest, pendingDraftImageChoice, resolveSessionPreferences } =
    await import('../web/src/components/remake/stage-settings-sync.ts');
  const providers = { async listModels() { return []; } } as unknown as ProviderService;
  const app = new Hono();
  registerRemakeRoutes(app, { providers, store });

  const castModels = [
    { id: 'flux-pro', providerId: 'prov-a', displayName: 'Flux A', modality: 'image' },
    { id: 'flux-pro', providerId: 'prov-b', displayName: 'Flux B', modality: 'image' },
    { id: 'img-new', providerId: 'prov-new', displayName: 'New', modality: 'image' },
  ] as unknown as Parameters<typeof findImageModel>[0];

  for (const tc of [
    { label: 'model+provider', analysisId: 'adapt-reopen-m1', oldProvider: 'prov-a', oldModel: 'flux-pro', newProvider: 'prov-new', newModel: 'img-new' },
    { label: 'provider-only', analysisId: 'adapt-reopen-p1', oldProvider: 'prov-a', oldModel: 'flux-pro', newProvider: 'prov-b', newModel: 'flux-pro' },
  ] as const) {
    const t0 = 1_700_000_000_000;
    const t1 = t0 + 10_000;
    const { project, canvas } = await store.createProject({ name: tc.label });
    await store.updateCanvas(project.id, canvas.id, {
      nodes: [{
        id: 'adapt-editor', type: 'editor', position: { x: 0, y: 0 },
        data: {
          label: 'Editor', nodeType: 'editor', status: 'idle',
          adaptProduction: {
            imageProviderId: tc.newProvider, imageModel: tc.newModel, imageChoiceUpdatedAt: t1,
            videoModel: 'opendesign:wan-2.7', audioModel: 'opendesign:byteplus-tts-2',
            audioSyncMode: 'tts', burnSubtitles: false,
          } as unknown as import('../shared/types.ts').AdaptProductionSettings,
        },
      }],
      edges: [],
    });

    const baseDir = path.join(root, '.adaptations', tc.analysisId);
    const run1Dir = path.join(baseDir, 'runs', 'run-1');
    const run2Dir = path.join(baseDir, 'runs', 'run-2');
    await mkdir(run1Dir, { recursive: true });
    await mkdir(run2Dir, { recursive: true });
    await writeFile(path.join(baseDir, 'analysis.json'), JSON.stringify({
      id: tc.analysisId, sourceKind: 'story', sourceTitle: '雨夜来电', aspectRatio: '9:16', modelUsed: 'm',
      logline: '测试', viralFormula: { openingHook: '', coreConflict: '', turningPoint: '', pacingNote: '' },
      characters: [], relationships: [], beats: [], suggestions: [], createdAt: '2026-01-01T00:00:00.000Z',
    }));
    const staleDraft: AdaptDraft = {
      analysisId: tc.analysisId, runId: 'run-2', adaptedTitle: '第二版', logline: 'L', genreTag: '悬疑', visualStyle: '真人',
      recommendedKind: 'short-drama', recommendedVideoModel: 'opendesign:wan-2.7', aspectRatio: '9:16', modelUsed: 'm',
      imageProviderId: tc.oldProvider, imageModel: tc.oldModel, imageChoiceUpdatedAt: t0,
      createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
      characters: [{ id: 'c1', name: '甲', role: '主角', description: 'd', visualPrompt: 'v', voiceStyle: '低沉' }],
      scenes: [{ id: 's1', name: '天台', description: 'd', visualPrompt: 'v' }],
      shots: [{ index: 1, title: 'S1', sceneId: 's1', characterIds: ['c1'], durationSec: 5, camera: '中景', visualPrompt: 'v', motionPrompt: 'm', dialogue: '' }],
    };
    await writeFile(path.join(run1Dir, 'draft.json'), JSON.stringify({ ...staleDraft, runId: 'run-1', adaptedTitle: '第一版', updatedAt: '2026-01-01T00:00:00.000Z' }));
    await writeFile(path.join(run2Dir, 'draft.json'), JSON.stringify(staleDraft));
    await writeFile(path.join(run2Dir, 'workflow.json'), JSON.stringify({
      projectId: project.id, canvasId: canvas.id, workspacePath: `/p/${project.id}`, storyboardPath: `/s/${project.id}`, runId: 'run-2',
      adaptedTitle: staleDraft.adaptedTitle, logline: staleDraft.logline, modelUsed: 'm', nodeCount: 1, edgeCount: 0, lockedCastCount: 0,
      imageProviderId: tc.oldProvider, imageModel: tc.oldModel, imageChoiceUpdatedAt: t0,
      videoModel: 'opendesign:wan-2.7', audioModel: 'opendesign:byteplus-tts-2', audioSyncMode: 'tts', burnSubtitles: false,
      characters: staleDraft.characters, scenes: staleDraft.scenes, shots: staleDraft.shots, agentBrief: '',
    }));

    const res = await app.request(`/api/remake/adapt/${tc.analysisId}`, { headers: { host: 'localhost:3000' } });
    assert.equal(res.status, 200, tc.label);
    const session = await res.json() as { runs: unknown[]; draft: AdaptDraft; workflow: { imageProviderId?: string; imageModel?: string; imageChoiceUpdatedAt?: number } };
    assert.equal(session.runs.length, 2, tc.label);
    assert.equal(session.workflow.imageProviderId, tc.newProvider, tc.label);
    assert.equal(session.workflow.imageModel, tc.newModel, tc.label);

    const prefs = resolveSessionPreferences(session.draft, session.workflow as never)!;
    const castModel = findImageModel(castModels, prefs.imageModel, prefs.imageProviderId)!;
    const portraitReq = buildCastPortraitRequest({ char: session.draft.characters[0], styleHint: session.draft.visualStyle, castModel });
    const buildReq = buildWorkflowRequest({ analysisId: tc.analysisId, locale: 'zh-CN', draft: session.draft, production: prefs });
    assert.equal(portraitReq.imageProviderId, tc.newProvider, tc.label);
    assert.equal(portraitReq.imageModel, tc.newModel, tc.label);
    assert.equal(buildReq.imageProviderId, tc.newProvider, tc.label);
    assert.equal(buildReq.imageModel, tc.newModel, tc.label);
    assert.equal(pendingDraftImageChoice(session.draft, prefs), null, tc.label);
  }
});
