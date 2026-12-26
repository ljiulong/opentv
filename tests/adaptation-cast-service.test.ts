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
