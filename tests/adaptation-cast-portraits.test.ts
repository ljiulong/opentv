import assert from 'node:assert/strict';
import test from 'node:test';
import type { AdaptDraft, AdaptProductionConfig, AdaptWorkflowResult } from '../shared/remake-types.ts';
import type { CanvasDocument, ModelDescriptor } from '../shared/types.ts';
import { findImageModel, readProduction } from '../shared/adapt-production.ts';
import { ApiError } from '../web/src/api/job-poll.ts';
import {
  abortPortraitQueue, createDraftSaveQueue, draftScopeKey, modelRecastTargets,
  portraitError, runPortraitQueue, runScopedDraftAction, shouldEnableModelRecast,
  type PortraitQueueScope,
} from '../web/src/components/remake/cast-portraits.ts';
import {
  applyCastingImageChoice, applyStageSettingsUpdate, buildCastPortraitRequest, buildWorkflowRequest,
  createStageSettingsVersionTracker, hasPendingImageModelChange, mergeStageSettingsToWorkflow,
  nextImageChoiceTimestamp, pendingDraftImageChoice, pendingImageSyncKey, reconcileStageSettings,
  resolveDisplayedStageSettings, resolveSessionPreferences, saveStageProductionSettings, syncDraftAfterBuild,
  syncPendingImageChoiceToCanvas,
} from '../web/src/components/remake/stage-settings-sync.ts';

const makeScope = (): PortraitQueueScope => ({ current: null });

test('runPortraitQueue bounds concurrency, isolates per-card failures, deduplicates queued items, and returns summary', async () => {
  const scope = makeScope();
  const gates = new Map<number, PromiseWithResolvers<number>>(
    [1, 2, 3, 4].map((id) => [id, Promise.withResolvers<number>()]),
  );
  const queued: number[] = [];
  const started: number[] = [];
  const saved: number[] = [];
  const cardErrors: number[] = [];
  const settled: number[] = [];
  let activeCount = 0;
  let peakActive = 0;
  const error = new ApiError('当前生图模型不可用，请更换模型。', 502, { code: 'PORTRAIT_FAILED' });

  const batch = runPortraitQueue(
    scope,
    [1, 2, 3, 4],
    async (id) => {
      activeCount += 1;
      peakActive = Math.max(peakActive, activeCount);
      try {
        return await gates.get(id)!.promise;
      } finally {
        activeCount -= 1;
      }
    },
    (_, id) => saved.push(id),
    {
      concurrency: 2,
      getId: (id) => `c${id}`,
      onItemQueue: (id) => queued.push(id),
      onItemStart: (id) => started.push(id),
      onItemError: (id) => cardErrors.push(id),
      onItemFinally: (id) => settled.push(id),
    },
  );

  // All 4 items are queued synchronously, but only 2 workers dispatch concurrently.
  assert.deepEqual(queued, [1, 2, 3, 4]);
  assert.deepEqual(started, [1, 2]);
  assert.equal(peakActive, 2);
  // Re-clicking an in-flight or queued card is deduplicated cleanly.
  const dup = await runPortraitQueue(scope, [2, 4], async () => 99, () => {}, { getId: (id) => `c${id}` });
  assert.equal(dup.attempted, 0);

  gates.get(2)!.reject(error);
  await Promise.resolve();
  await Promise.resolve();
  // Card 2 fails independently, slot immediately dispatches card 3, and retrying card 2 respects the shared scope cap.
  assert.deepEqual(cardErrors, [2]);
  assert.deepEqual(settled, [2]);
  assert.deepEqual(started, [1, 2, 3]);
  const retryGate = Promise.withResolvers<number>();
  const retryStarted: number[] = [];
  const retryPromise = runPortraitQueue(
    scope,
    [2],
    async (id) => {
      activeCount += 1;
      peakActive = Math.max(peakActive, activeCount);
      retryStarted.push(id);
      try {
        return await retryGate.promise;
      } finally {
        activeCount -= 1;
      }
    },
    (_, id) => saved.push(id),
    { getId: (id) => `c${id}` },
  );
  // Both slots (cards 1 and 3) are active, so single-card retry queues without exceeding cap 2.
  assert.deepEqual(retryStarted, []);
  assert.equal(peakActive, 2);

  gates.get(3)!.resolve(3);
  await new Promise<void>((resolve) => setImmediate(resolve));
  // Freeing card 3 hands its slot FIFO to the queued retry while card 4 waits.
  assert.deepEqual(retryStarted, [2]);
  assert.equal(peakActive, 2);

  retryGate.resolve(2);
  const retry = await retryPromise;
  assert.deepEqual(retry.succeeded, [2]);
  assert.deepEqual(saved, [3, 2]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(started, [1, 2, 3, 4]);
  assert.equal(peakActive, 2);

  gates.get(1)!.resolve(1);
  gates.get(4)!.resolve(4);
  const summary = await batch;
  assert.equal(summary.aborted, false);
  assert.equal(summary.attempted, 4);
  assert.deepEqual(summary.succeeded.sort(), [1, 3, 4]);
  assert.equal(summary.failures.length, 1);
  assert.equal(summary.failures[0].item, 2);
  assert.equal(summary.failures[0].error, error);
  assert.deepEqual(saved.sort(), [1, 2, 3, 4]);
  assert.equal(scope.current, null);
});

test('per-scope concurrency cap bounds overlapping single-card retry during a 3-worker batch and aborts waiters cleanly', async () => {
  const scope = makeScope();
  const gates = new Map([1, 2, 3, 4, 5].map((id) => [id, Promise.withResolvers<number>()]));
  let active = 0;
  let peak = 0;
  const started: number[] = [];
  const runGen = async (id: number) => {
    active += 1;
    peak = Math.max(peak, active);
    started.push(id);
    try { return await gates.get(id)!.promise; }
    finally { active -= 1; }
  };
  const batch = runPortraitQueue(scope, [1, 2, 3, 4], runGen, () => {}, { concurrency: 3, getId: (id) => `c${id}` });
  const extra = runPortraitQueue(scope, [5], runGen, () => {}, { concurrency: 3, getId: (id) => `c${id}` });
  assert.deepEqual(started, [1, 2, 3]);
  assert.equal(peak, 3);
  // Aborting wakes queued waiters (cards 4 and 5) without hanging.
  abortPortraitQueue(scope);
  for (const id of [1, 2, 3]) gates.get(id)!.resolve(id);
  const [bRes, eRes] = await Promise.all([batch, extra]);
  assert.equal(bRes.aborted, true);
  assert.equal(eRes.aborted, true);
  assert.equal(peak, 3);
  assert.equal(scope.current, null);
});

test('leaving a draft aborts queued and late portrait callbacks without corrupting the next run scope', async () => {
  const scope = makeScope();
  const gateA = Promise.withResolvers<string>();
  const gateB = Promise.withResolvers<string>();
  const started: string[] = [];
  const accepted: string[] = [];
  const errored: string[] = [];
  const active = runPortraitQueue(
    scope,
    ['c1', 'c2', 'c3'],
    (id) => {
      started.push(id);
      return id === 'c1' ? gateA.promise : gateB.promise;
    },
    (_, id) => accepted.push(id),
    { concurrency: 2, getId: (id) => id, onItemError: (id) => errored.push(id) },
  );
  assert.deepEqual(started, ['c1', 'c2']);
  abortPortraitQueue(scope);

  // Next run reuses character id 'c1' before the old run's HTTP request settles.
  const nextGate = Promise.withResolvers<string>();
  const nextAccepted: string[] = [];
  const nextRun = runPortraitQueue(scope, ['c1'], () => nextGate.promise, (_, id) => nextAccepted.push(id), { getId: (id) => id });

  gateA.resolve('old-c1');
  gateB.reject(new Error('late failure'));
  const oldResult = await active;
  assert.equal(oldResult.aborted, true);
  assert.deepEqual(started, ['c1', 'c2']);
  assert.deepEqual(accepted, []);
  assert.deepEqual(errored, []);

  // Old run settling must NOT remove 'c1' from the new run's inFlight guard.
  const dupNext = await runPortraitQueue(scope, ['c1'], async () => 'dup', () => {}, { getId: (id) => id });
  assert.equal(dupNext.attempted, 0);

  nextGate.resolve('new-c1');
  const nextResult = await nextRun;
  assert.equal(nextResult.aborted, false);
  assert.deepEqual(nextAccepted, ['new-c1']);
  assert.equal(scope.current, null);
});

test('serial draft save queue coalesces concurrent updates, drains detached buckets, and isolates background writes', async () => {
  const calls: Array<{ analysisId: string; runId?: string; rev: number }> = [];
  let inFlight = 0;
  let maxConcurrentSaves = 0;
  let nextGate: PromiseWithResolvers<void> | null = null;
  let shouldFail = false;

  const base = (analysisId: string, runId: string, rev: number): AdaptDraft => ({
    analysisId, runId, adaptedTitle: `T-${rev}`, logline: 'L', genreTag: 'G', visualStyle: 'S',
    recommendedKind: 'short-drama', recommendedVideoModel: 'v', aspectRatio: '9:16', modelUsed: 'm',
    characters: [], scenes: [], shots: [], revision: rev,
  });

  const savedEvents: number[] = [];
  const queue = createDraftSaveQueue<AdaptDraft>({
    debounceMs: 5,
    async save(analysisId, draft) {
      inFlight += 1;
      maxConcurrentSaves = Math.max(maxConcurrentSaves, inFlight);
      calls.push({ analysisId, runId: draft.runId, rev: draft.revision ?? 0 });
      try {
        if (nextGate) await nextGate.promise;
        if (shouldFail) throw new ApiError('Disk full', 500);
        return draft;
      } finally {
        inFlight -= 1;
      }
    },
    onSaved: (d) => savedEvents.push(d.revision ?? 0),
  });

  queue.adopt(base('a1', 'r1', 1));
  nextGate = Promise.withResolvers<void>();
  queue.enqueueDraftSave(base('a1', 'r1', 2), { immediate: true });
  queue.enqueueDraftSave(base('a1', 'r1', 3), { immediate: true });
  queue.enqueueDraftSave(base('a1', 'r1', 4), { immediate: true });
  assert.equal(calls.length, 1);

  const flushing = queue.flushDraftSave();
  nextGate.resolve();
  nextGate = null;
  assert.equal(await flushing, true);
  assert.equal(maxConcurrentSaves, 1);
  assert.deepEqual(calls.map((c) => c.rev), [2, 4]);
  assert.equal(queue.isDirty(), false);

  // Failure must NOT mark draft as saved, and flushDraftSave must reject to block navigation.
  shouldFail = true;
  queue.enqueueDraftSave(base('a1', 'r1', 5));
  await assert.rejects(() => queue.flushDraftSave(), /Disk full/);
  assert.equal(queue.isDirty(), true);
  shouldFail = false;
  assert.equal(await queue.flushDraftSave(), true);
  assert.equal(queue.isDirty(), false);

  // Navigating back to hub (adopt(null)) and immediately reopening flushes draining background buckets.
  nextGate = Promise.withResolvers<void>();
  const oldRunGate = nextGate;
  queue.enqueueDraftSave(base('a1', 'r1', 6), { immediate: true });
  queue.enqueueDraftSave(base('a1', 'r1', 7), { immediate: true });
  queue.adopt(null);
  const reopenFlush = queue.flushDraftSave();
  let reopenDone = false;
  void reopenFlush.then(() => { reopenDone = true; });
  await Promise.resolve();
  assert.equal(reopenDone, false);
  oldRunGate.resolve();
  nextGate = null;
  assert.equal(await reopenFlush, true);
  assert.deepEqual(calls.slice(-2).map((c) => c.rev), [6, 7]);
  assert.ok(!savedEvents.includes(6) && !savedEvents.includes(7));

  // Late background write for detached scope a1::r1 persists without stealing activeScope from a2::r2.
  queue.adopt(base('a2', 'r2', 10));
  assert.equal(queue.current()?.analysisId, 'a2');
  queue.enqueueDraftSave(base('a1', 'r1', 8), { immediate: true, background: true });
  assert.equal(queue.current()?.analysisId, 'a2');
  assert.equal(await queue.flushDraftSave({ analysisId: 'a1' }), true);
  assert.equal(calls.at(-1)?.analysisId, 'a1');
  assert.equal(calls.at(-1)?.rev, 8);
  assert.equal(queue.current()?.analysisId, 'a2');

  // A transient failure after adopt(null) keeps the detached bucket dirty so reopening retries and persists it.
  shouldFail = true;
  queue.enqueueDraftSave(base('a2', 'r2', 11), { immediate: true });
  queue.adopt(null);
  await Promise.resolve();
  await Promise.resolve();
  shouldFail = false;
  assert.equal(await queue.flushDraftSave(), true);
  assert.equal(calls.at(-1)?.analysisId, 'a2');
  assert.equal(calls.at(-1)?.rev, 11);

  // A hung detached bucket retry must NOT block flushing an unrelated active scope or opening another session from hub.
  const hungA1 = Promise.withResolvers<void>();
  let gatedA1 = true;
  const slowQueue = createDraftSaveQueue<AdaptDraft>({
    debounceMs: 5,
    async save(analysisId, draft) {
      calls.push({ analysisId, runId: draft.runId, rev: draft.revision ?? 0 });
      if (analysisId === 'a1') {
        if (shouldFail) throw new ApiError('Temp fail', 500);
        if (gatedA1) await hungA1.promise;
      }
      return draft;
    },
  });
  shouldFail = true;
  slowQueue.adopt(base('a1', 'r1', 1));
  slowQueue.enqueueDraftSave(base('a1', 'r1', 2), { immediate: true });
  slowQueue.adopt(null);
  await Promise.resolve();
  await Promise.resolve();
  // Reopening a1 while a1 still fails MUST reject so caller does not overwrite unsaved edits with stale server data.
  await assert.rejects(() => slowQueue.flushDraftSave({ analysisId: 'a1' }), /Temp fail/);
  // Opening unrelated a2 from hub (activeScope === null) must NOT wait on hung a1.
  shouldFail = false;
  assert.equal(await slowQueue.flushDraftSave({ analysisId: 'a2' }), false);
  slowQueue.adopt(base('a2', 'r2', 1));
  slowQueue.enqueueDraftSave(base('a2', 'r2', 2));
  assert.equal(await slowQueue.flushDraftSave(), true);
  assert.equal(slowQueue.isDirty(), false);
  gatedA1 = false;
  hungA1.resolve();
  assert.equal(await slowQueue.flushDraftSave({ all: true }), true);
  slowQueue.dispose();
  queue.dispose();
});

test('model recast detects provider or model drift and session helpers keep image model/runId synced', () => {
  const sample: AdaptDraft = {
    analysisId: 'a1', runId: 'r1', adaptedTitle: '夜电', logline: 'L', genreTag: '悬疑', visualStyle: '真人',
    recommendedKind: 'short-drama', recommendedVideoModel: 'v', aspectRatio: '9:16', modelUsed: 'm',
    imageProviderId: 'prov-b', imageModel: 'img-1', imageChoicePendingSync: true, imageChoiceUpdatedAt: 2000,
    characters: [
      { id: 'c1', name: '甲', role: '主角', description: '', visualPrompt: '', voiceStyle: '低沉', photoUrl: '/p1.png', portraitProviderId: 'prov-a', portraitModel: 'img-1' },
      { id: 'c2', name: '乙', role: '配角', description: '', visualPrompt: '', voiceStyle: '冷峻', photoUrl: '/p2.png', portraitProviderId: 'prov-a', portraitModel: 'img-1' },
    ],
    scenes: [{ id: 's1', name: '天台', description: '', visualPrompt: '' }],
    shots: [],
  };

  assert.equal(shouldEnableModelRecast(sample.characters, { id: 'img-1', providerId: 'prov-a' }), false);
  assert.equal(shouldEnableModelRecast(sample.characters, { id: 'img-1', providerId: 'prov-b' }), true);
  assert.equal(shouldEnableModelRecast(sample.characters, { id: 'img-2', providerId: 'prov-a' }), true);
  assert.equal(shouldEnableModelRecast([{ ...sample.characters[0], photoUrl: undefined }], { id: 'img-2', providerId: 'prov-a' }), false);

  // Uploaded and library-bound portraits clear portraitModel and must NOT be flagged as drifted or recast.
  const uploaded = { ...sample.characters[0], id: 'c-up', photoUrl: '/u.png', portraitModel: undefined, portraitProviderId: undefined };
  const fromLibrary = { ...sample.characters[1], id: 'c-lib', libraryItemId: 'lib-1', photoUrl: '/lib.png', portraitModel: undefined, portraitProviderId: undefined };
  assert.equal(shouldEnableModelRecast([uploaded, fromLibrary], { id: 'img-2', providerId: 'prov-a' }), false);
  assert.deepEqual(modelRecastTargets([uploaded, fromLibrary], { id: 'img-2', providerId: 'prov-a' }), []);
  assert.deepEqual(
    modelRecastTargets([uploaded, sample.characters[0], fromLibrary], { id: 'img-2', providerId: 'prov-a' }).map((c) => c.id),
    ['c1'],
  );
  assert.equal(
    shouldEnableModelRecast([uploaded, sample.characters[0]], { id: 'img-1', providerId: 'prov-a' }),
    false,
  );

  const wf = {
    projectId: 'p1', canvasId: 'cv1', workspacePath: '/p1', storyboardPath: '/s1', runId: 'r2',
    adaptedTitle: '夜电2', logline: 'L', modelUsed: 'm', nodeCount: 5, edgeCount: 4, lockedCastCount: 2,
    imageProviderId: 'prov-a', imageModel: 'img-1', videoModel: 'v1', audioModel: 'a1',
    audioSyncMode: 'native', burnSubtitles: true, characters: sample.characters, scenes: sample.scenes, shots: [], agentBrief: '',
  } as AdaptWorkflowResult;
  const prefs = resolveSessionPreferences(sample, wf);
  assert.equal(prefs?.imageProviderId, 'prov-b');
  assert.equal(prefs?.imageModel, 'img-1');

  const synced = syncDraftAfterBuild(sample, wf);
  assert.equal(synced.runId, 'r2');
  assert.equal(synced.imageProviderId, 'prov-a');
  assert.equal(synced.imageChoicePendingSync, undefined);
  const merged = mergeStageSettingsToWorkflow(wf, { ...prefs!, imageProviderId: 'prov-c', imageModel: 'img-2' });
  assert.equal(merged.imageProviderId, 'prov-c');
  assert.equal(merged.imageModel, 'img-2');
});

test('show localized portrait errors without leaking provider diagnostics', () => {
  const localized = '当前生图模型不可用，请更换模型。';
  assert.equal(portraitError(new ApiError(localized, 502, { code: 'PORTRAIT_FAILED' })), localized);
  assert.equal(portraitError(new ApiError(localized, 429, { code: 'PORTRAIT_BUSY' })), localized);
  for (const message of ['Could not generate the cast portrait. Check the image provider.',
    '请求失败 HTTP 400: provider_error', '调用失败 Bearer secret', '失败 {"data":"private"}', '请访问 https://example.org']) {
    assert.notEqual(portraitError(new ApiError(message, 502, { code: 'PORTRAIT_FAILED' })), message);
  }
  assert.notEqual(portraitError(new ApiError(localized, 500, { code: 'OTHER' })), localized);
  assert.match(portraitError(new TypeError('fetch failed')), /角色库/);
});

const makeDraft = (analysisId: string, runId: string, overrides: Partial<AdaptDraft> = {}): AdaptDraft => ({
  analysisId, runId, adaptedTitle: `Title-${analysisId}-${runId}`, logline: 'L', genreTag: '悬疑', visualStyle: '真人',
  recommendedKind: 'short-drama', recommendedVideoModel: 'opendesign:wan-2.7', aspectRatio: '9:16', modelUsed: 'm',
  characters: [{ id: 'c1', name: '甲', role: '主角', description: '', visualPrompt: '', voiceStyle: '低沉' }],
  scenes: [{ id: 's1', name: '天台', description: '', visualPrompt: '' }],
  shots: [{ index: 1, title: 'S1', sceneId: 's1', characterIds: ['c1'], durationSec: 5, camera: '中景', visualPrompt: 'p', motionPrompt: 'm', dialogue: '' }],
  ...overrides,
});

test('switching sessions during pending flush or RPC keeps build, replan, and duplicate tied to the originating session', async () => {
  const flushGate = Promise.withResolvers<void>();
  const flushedScopes: string[] = [];
  const draftA = makeDraft('a1', 'r1', { adaptedTitle: 'Draft A' });
  const draftB = makeDraft('a2', 'r2', { adaptedTitle: 'Draft B' });

  let epoch = 1;
  let currentAnalysisId: string | null = 'a1';
  let currentDraft: AdaptDraft | null = draftA;
  const guard = {
    getEpoch: () => epoch,
    getAnalysisId: () => currentAnalysisId,
    getDraft: () => currentDraft,
    flushScope: async (scope: string) => {
      flushedScopes.push(scope);
      await flushGate.promise;
    },
  };

  let submittedBuild = false;
  const buildPromise = runScopedDraftAction(
    guard,
    { analysisId: 'a1', draft: draftA },
    async () => { submittedBuild = true; return 'wf-a'; },
  );
  // While A's initial save is still pending, user switches to session B.
  epoch += 1;
  currentAnalysisId = 'a2';
  currentDraft = draftB;
  flushGate.resolve();

  const buildRes = await buildPromise;
  assert.equal(buildRes.status, 'aborted');
  assert.equal(buildRes.stale, true);
  assert.equal(submittedBuild, false);
  assert.deepEqual(flushedScopes, ['a1::r1']);

  // Switching during replan or duplicate RPC ignores late responses and errors from A.
  const replanGate = Promise.withResolvers<AdaptDraft>();
  const dupGate = Promise.withResolvers<AdaptDraft>();
  const instantGuard = { ...guard, flushScope: async () => {} };

  currentAnalysisId = 'a1';
  currentDraft = draftA;
  const replanPromise = runScopedDraftAction(
    instantGuard,
    { analysisId: 'a1', draft: draftA },
    async (latest, aid) => {
      assert.equal(aid, 'a1');
      assert.equal(latest.adaptedTitle, 'Draft A');
      return replanGate.promise;
    },
  );
  const dupPromise = runScopedDraftAction(
    instantGuard,
    { analysisId: 'a1', draft: draftA },
    async () => dupGate.promise,
  );
  await Promise.resolve();
  epoch += 1;
  currentAnalysisId = 'a2';
  currentDraft = draftB;
  replanGate.resolve(makeDraft('a1', 'r1-replan'));
  dupGate.reject(new ApiError('duplicate failed', 500));

  const replanRes = await replanPromise;
  assert.equal(replanRes.status, 'aborted');
  assert.equal(replanRes.stale, true);
  const dupRes = await dupPromise;
  assert.equal(dupRes.status, 'failed');
  assert.equal(dupRes.stale, true);

  // Flush error arriving after switching A -> B is flagged stale so B's UI is untouched.
  const failFlushGate = Promise.withResolvers<void>();
  const failingGuard = { ...guard, flushScope: async () => { await failFlushGate.promise; throw new ApiError('bad', 400); } };
  currentAnalysisId = 'a1';
  currentDraft = draftA;
  const staleFlush = runScopedDraftAction(failingGuard, { analysisId: 'a1', draft: draftA }, async () => 'never');
  epoch += 1;
  currentAnalysisId = 'a2';
  currentDraft = draftB;
  failFlushGate.resolve();
  const staleFlushRes = await staleFlush;
  assert.equal(staleFlushRes.status, 'flush_failed');
  assert.equal(staleFlushRes.stale, true);
});

test('rejected invalid draft stays recoverable without blocking other runs of the same source, and adopt serializes in-flight PATCHes', async () => {
  const serverStore = new Map<string, AdaptDraft>([
    ['a1::r1', makeDraft('a1', 'r1', { adaptedTitle: 'Valid R1' })],
    ['a1::r2', makeDraft('a1', 'r2', { adaptedTitle: 'Valid R2' })],
  ]);
  const saveLog: Array<{ scope: string; title: string }> = [];
  const queue = createDraftSaveQueue<AdaptDraft>({
    debounceMs: 5,
    async save(_aid, draft) {
      const scope = draftScopeKey(draft)!;
      saveLog.push({ scope, title: draft.adaptedTitle });
      if (!draft.adaptedTitle.trim() || draft.characters.some((c) => !c.name.trim())) {
        throw new ApiError('Invalid request fields or JSON.', 400, { code: 'INVALID_INPUT' });
      }
      serverStore.set(scope, draft);
      return draft;
    },
  });

  // User clears title in r1, returns to hub -> validation 400 is recorded on a1::r1.
  queue.adopt(serverStore.get('a1::r1')!);
  const blankTitleR1 = makeDraft('a1', 'r1', { adaptedTitle: '' });
  queue.enqueueDraftSave(blankTitleR1, { immediate: true });
  queue.adopt(null);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(queue.getRejected('a1::r1')?.draft, blankTitleR1);

  // Opening another run (r2) of the SAME source a1 is NOT blocked by r1's rejected draft.
  assert.equal(await queue.flushDraftSave({ analysisId: 'a1', runId: 'r2', ignoreValidationErrors: true }), false);
  const adoptedR2 = queue.adopt(serverStore.get('a1::r2')!, { preserveRejected: true });
  assert.equal(adoptedR2.draft?.adaptedTitle, 'Valid R2');
  assert.equal(adoptedR2.rejectedError, undefined);

  // Reopening the source overview (no runId) is NOT blocked either.
  queue.adopt(null);
  assert.equal(await queue.flushDraftSave({ analysisId: 'a1', ignoreValidationErrors: true }), false);

  // Reopening r1 restores the rejected draft with its validation error for correction (not stale server data).
  assert.equal(await queue.flushDraftSave({ analysisId: 'a1', runId: 'r1', ignoreValidationErrors: true }), false);
  const restoredR1 = queue.adopt(serverStore.get('a1::r1')!, { preserveRejected: true });
  assert.equal(restoredR1.draft, blankTitleR1);
  assert.ok(restoredR1.rejectedError instanceof ApiError);
  assert.equal(queue.isDirty('a1::r1'), true);
  // Attempting build/replan flush (without ignoreValidationErrors) still rejects until fixed.
  await assert.rejects(() => queue.flushDraftSave({ scope: 'a1::r1' }), /Invalid request/);

  // User fixes the title -> rejection clears and saves cleanly.
  const fixedR1 = makeDraft('a1', 'r1', { adaptedTitle: 'Fixed R1' });
  queue.enqueueDraftSave(fixedR1);
  assert.equal(queue.getRejected('a1::r1'), null);
  assert.equal(await queue.flushDraftSave({ scope: 'a1::r1' }), true);
  assert.equal(serverStore.get('a1::r1')?.adaptedTitle, 'Fixed R1');
  assert.equal(queue.isDirty('a1::r1'), false);

  // Clearing a character name (422) follows the same non-blocking recovery flow.
  const blankChar = makeDraft('a1', 'r1', {
    characters: [{ id: 'c1', name: '   ', role: '主角', description: '', visualPrompt: '', voiceStyle: '低沉' }],
  });
  queue.enqueueDraftSave(blankChar);
  queue.adopt(null);
  await Promise.resolve();
  assert.equal(await queue.flushDraftSave({ analysisId: 'a1', runId: 'r1', ignoreValidationErrors: true }), false);
  const restoredChar = queue.adopt(serverStore.get('a1::r1')!, { preserveRejected: true });
  assert.equal(restoredChar.draft, blankChar);
  assert.ok(restoredChar.rejectedError instanceof ApiError);
  queue.dispose();

  // adopt() chains/quiesces detached in-flight PATCHes so gen-2 saves never overlap gen-1.
  let activePatches = 0;
  let maxConcurrent = 0;
  const order: number[] = [];
  const gen1Gate = Promise.withResolvers<void>();
  const serialQueue = createDraftSaveQueue<AdaptDraft>({
    debounceMs: 5,
    async save(_aid, draft) {
      activePatches += 1;
      maxConcurrent = Math.max(maxConcurrent, activePatches);
      order.push(draft.revision ?? 0);
      try {
        if (draft.revision === 1) await gen1Gate.promise;
        return draft;
      } finally {
        activePatches -= 1;
      }
    },
  });
  serialQueue.adopt(makeDraft('a1', 'r1', { revision: 0 }));
  serialQueue.enqueueDraftSave(makeDraft('a1', 'r1', { revision: 1 }), { immediate: true });
  // Adopt a fresh server snapshot while gen-1 PATCH is still in-flight, then enqueue gen-2 edit.
  const snap = makeDraft('a1', 'r1', { revision: 10 });
  serialQueue.adopt(snap);
  serialQueue.enqueueDraftSave(makeDraft('a1', 'r1', { revision: 11 }), { immediate: true });
  await Promise.resolve();
  assert.deepEqual(order, [1]);
  assert.equal(maxConcurrent, 1);
  // Flushing waits for gen-1 to finish before dispatching gen-2.
  const flushed = serialQueue.flushDraftSave({ scope: 'a1::r1' });
  gen1Gate.resolve();
  assert.equal(await flushed, true);
  assert.deepEqual(order, [1, 11]);
  assert.equal(maxConcurrent, 1);
  assert.equal(serialQueue.isDirty('a1::r1'), false);
  serialQueue.dispose();
});

test('pending casting image model survives Step 3 init during production and applies once idle (including on reopen)', async () => {
  const videoModel: ModelDescriptor = {
    id: 'opendesign:wan-2.7', providerId: 'opendesign-account', displayName: 'Wan', modality: 'video',
    supportsAudioOutput: true, supportedModes: ['image-to-video'], capabilities: { durations: [5] },
  } as ModelDescriptor;

  const makeCanvas = (imgStatus: 'running' | 'idle'): CanvasDocument => ({
    id: 'cv1',
    name: 'Canvas',
    nodes: [
      {
        id: 'adapt-script', type: 'script', position: { x: 0, y: 0 },
        data: {
          label: 'script', nodeType: 'script', status: 'completed',
          adaptProduction: {
            imageProviderId: 'prov-old', imageModel: 'img-old',
            videoModel: videoModel.id, audioModel: 'opendesign:byteplus-tts-2',
            audioSyncMode: 'native', burnSubtitles: true,
          },
          scriptShots: [{
            id: 'shot-1', index: 1, title: 'S1', scene: '天台', camera: '中景', characters: ['甲'],
            visualPrompt: 'p', motionPrompt: 'm', dialogue: '', durationSec: 5,
            imageNodeId: 'adapt-shot-1-img', videoNodeId: 'adapt-shot-1-vid',
          }],
        },
      },
      {
        id: 'adapt-char-1', type: 'image', position: { x: 0, y: 0 },
        data: {
          label: 'c1', nodeType: 'image', status: 'completed', providerId: 'prov-old', model: 'img-old',
          outputAssets: [{ id: 'a1', kind: 'image', name: 'c1.png', relativePath: 'c1.png', createdAt: '2026-01-01T00:00:00.000Z' }],
        },
      },
      {
        id: 'adapt-shot-1-img', type: 'image', position: { x: 0, y: 0 },
        data: { label: 's1', nodeType: 'image', status: imgStatus, providerId: 'prov-old', model: 'img-old' },
      },
      {
        id: 'adapt-shot-1-vid', type: 'video', position: { x: 0, y: 0 },
        data: { label: 'v1', nodeType: 'video', status: 'idle', model: videoModel.id, mode: 'image-to-video' },
      },
      { id: 'adapt-editor', type: 'editor', position: { x: 0, y: 0 }, data: { label: 'ed', nodeType: 'editor', status: 'idle' } },
    ],
    edges: [{ id: 'e1', source: 'adapt-shot-1-img', target: 'adapt-shot-1-vid' }],
  } as unknown as CanvasDocument);

  const draft = applyCastingImageChoice(
    makeDraft('a1', 'r1', { imageProviderId: 'prov-old', imageModel: 'img-old', imageChoiceUpdatedAt: 1000 }),
    { imageProviderId: 'prov-new', imageModel: 'img-new', imageChoiceUpdatedAt: 2000 },
    true,
  );
  const wf: AdaptWorkflowResult = {
    projectId: 'p1', canvasId: 'cv1', workspacePath: '/p1', storyboardPath: '/s1', runId: 'r1',
    adaptedTitle: draft.adaptedTitle, logline: draft.logline, modelUsed: 'm', nodeCount: 5, edgeCount: 1, lockedCastCount: 1,
    imageProviderId: 'prov-old', imageModel: 'img-old', imageChoiceUpdatedAt: 1000, videoModel: videoModel.id, audioModel: 'opendesign:byteplus-tts-2',
    audioSyncMode: 'native', burnSubtitles: true, characters: draft.characters, scenes: draft.scenes, shots: draft.shots, agentBrief: '',
  };

  // Reopening a saved session directly onto Step 3 resolves draft's pending image model.
  let prefs = resolveSessionPreferences(draft, wf)!;
  assert.equal(prefs.imageProviderId, 'prov-new');
  assert.equal(prefs.imageModel, 'img-new');
  assert.deepEqual(pendingDraftImageChoice(draft, wf), {
    imageProviderId: 'prov-new', imageModel: 'img-new', imageChoiceUpdatedAt: 2000,
  });

  // Entering Step 3 while production is running: canvas 'init' MUST preserve pending ('prov-new', 'img-new').
  const canvasBusy = makeCanvas('running');
  let liveWf: AdaptWorkflowResult | null = wf;
  let draftMutated = false;
  applyStageSettingsUpdate({
    stageScope: 'a1::r1', liveScope: 'a1::r1', stageDraft: draft, liveDraft: draft,
    next: { ...readProduction(canvasBusy.nodes), burnSubtitles: false },
    source: 'init',
    currentSaved: () => draft,
    enqueueBackground: () => { throw new Error('unexpected background save'); },
    setPreferences: (p) => { prefs = typeof p === 'function' ? (p(prefs) ?? prefs) : p; },
    updateWorkflow: (u) => { liveWf = u(liveWf); },
    mutateDraft: () => { draftMutated = true; },
  });
  assert.equal(prefs.imageProviderId, 'prov-new');
  assert.equal(prefs.imageModel, 'img-new');
  assert.equal(prefs.burnSubtitles, false);
  assert.equal(draftMutated, false);

  // While busy (either running node or active queued job), canvas sync defers without saving.
  let saveCalls = 0;
  let storedCanvas = canvasBusy;
  const busyRes = await syncPendingImageChoiceToCanvas(
    { imageProviderId: draft.imageProviderId, imageModel: draft.imageModel },
    wf, [videoModel], '配音',
    {
      getCanvas: async () => storedCanvas,
      listJobs: async () => [{ projectId: 'p1', canvasId: 'cv1', status: 'running' }],
      saveCanvas: async (doc) => { saveCalls += 1; storedCanvas = doc; return doc; },
    },
  );
  assert.equal(busyRes.status, 'busy');
  assert.equal(saveCalls, 0);

  // Once production becomes idle, pending image choice reconciles onto canvas while keeping completed nodes intact.
  storedCanvas = makeCanvas('idle');
  const idleRes = await syncPendingImageChoiceToCanvas(
    { imageProviderId: draft.imageProviderId, imageModel: draft.imageModel },
    wf, [videoModel], '配音',
    {
      getCanvas: async () => storedCanvas,
      listJobs: async () => [],
      saveCanvas: async (doc) => { saveCalls += 1; storedCanvas = doc; return doc; },
    },
  );
  assert.equal(idleRes.status, 'synced');
  assert.equal(saveCalls, 1);
  assert.equal(readProduction(idleRes.canvas.nodes).imageProviderId, 'prov-new');
  assert.equal(readProduction(idleRes.canvas.nodes).imageModel, 'img-new');
  // Completed character portrait node keeps its original model, idle shot node adopts the new pair.
  assert.equal(idleRes.canvas.nodes[1].data.model, 'img-old');
  assert.equal(idleRes.canvas.nodes[2].data.providerId, 'prov-new');
  assert.equal(idleRes.canvas.nodes[2].data.model, 'img-new');

  // 'sync' updates preferences and workflow and clears draft.imageChoicePendingSync once synced.
  let liveDraft: AdaptDraft = draft;
  applyStageSettingsUpdate({
    stageScope: 'a1::r1', liveScope: 'a1::r1', stageDraft: draft, liveDraft,
    next: idleRes.production, source: 'sync',
    currentSaved: () => liveDraft,
    enqueueBackground: () => { throw new Error('unexpected background save'); },
    setPreferences: (p) => { prefs = typeof p === 'function' ? (p(prefs) ?? prefs) : p; },
    updateWorkflow: (u) => { liveWf = u(liveWf); },
    mutateDraft: (u) => { draftMutated = true; liveDraft = u(liveDraft); },
  });
  assert.equal(liveWf?.imageProviderId, 'prov-new');
  assert.equal(liveWf?.imageModel, 'img-new');
  assert.equal(draftMutated, true);
  assert.equal(liveDraft.imageChoicePendingSync, undefined);
  assert.equal(liveDraft.imageChoiceUpdatedAt, idleRes.production.imageChoiceUpdatedAt);

  // Older session with no draft.imageModel still accepts canvas 'init' model cleanly.
  const legacyInit: AdaptProductionConfig = readProduction(canvasBusy.nodes);
  assert.equal(reconcileStageSettings(legacyInit, 'init', makeDraft('a1', 'r1')).imageModel, 'img-old');

  // Stale in-flight syncPendingImageChoiceToCanvas MUST abort BEFORE saveCanvas if session/choice became stale.
  const getCanvasGate = Promise.withResolvers<CanvasDocument>();
  let stillCurrent = true;
  let staleSaveCalls = 0;
  const staleSyncPromise = syncPendingImageChoiceToCanvas(
    { imageProviderId: 'prov-old-a', imageModel: 'img-model-a' },
    wf, [videoModel], '配音',
    {
      getCanvas: () => getCanvasGate.promise,
      listJobs: async () => [],
      saveCanvas: async (doc) => { staleSaveCalls += 1; return doc; },
      isStillCurrent: () => stillCurrent,
    },
  );
  // Before getCanvas settles, user switches away / reopens run and selects model B.
  stillCurrent = false;
  getCanvasGate.resolve(makeCanvas('idle'));
  const staleSyncRes = await staleSyncPromise;
  assert.equal(staleSyncRes.status, 'stale');
  assert.equal(staleSaveCalls, 0);

  // When sync fails for a pending key, displayed settings truthfully show the actual canvas model (not unsaved pending).
  const canvasActual = readProduction(makeCanvas('idle').nodes);
  const pendingChoice = { imageProviderId: 'prov-new', imageModel: 'img-new' };
  const key = pendingImageSyncKey(wf, pendingChoice);
  assert.equal(
    resolveDisplayedStageSettings({ canvasSettings: canvasActual, hasCanvas: true, pending: pendingChoice, syncKey: key, failedKey: null }).imageModel,
    'img-new',
  );
  const afterFailure = resolveDisplayedStageSettings({
    canvasSettings: canvasActual, hasCanvas: true, pending: pendingChoice, syncKey: key, failedKey: key,
  });
  assert.equal(afterFailure.imageModel, 'img-old');
  assert.equal(afterFailure.imageProviderId, 'prov-old');
  // Switching to a new choice clears the failedKey match and displays the newly selected pending model.
  const newerChoice = { imageProviderId: 'prov-c', imageModel: 'img-c' };
  const newerKey = pendingImageSyncKey(wf, newerChoice);
  assert.equal(
    resolveDisplayedStageSettings({ canvasSettings: canvasActual, hasCanvas: true, pending: newerChoice, syncKey: newerKey, failedKey: key }).imageModel,
    'img-c',
  );
});

const STAGE_VIDEO_MODEL: ModelDescriptor = {
  id: 'opendesign:wan-2.7', providerId: 'opendesign-account', displayName: 'Wan', modality: 'video',
  supportsAudioOutput: true, supportedModes: ['image-to-video'], capabilities: { durations: [5] },
} as ModelDescriptor;

function makeStageCanvas(opts: {
  id?: string;
  imageProviderId?: string;
  imageModel?: string;
  imageChoiceUpdatedAt?: number;
  burnSubtitles?: boolean;
  imgStatus?: 'running' | 'idle';
  includeCharNode?: boolean;
}): CanvasDocument {
  const imageProviderId = opts.imageProviderId ?? 'prov-old';
  const imageModel = opts.imageModel ?? 'img-old';
  const burnSubtitles = opts.burnSubtitles ?? true;
  const imgStatus = opts.imgStatus ?? 'idle';
  return {
    id: opts.id ?? 'cv1',
    name: 'Canvas',
    nodes: [
      {
        id: 'adapt-script', type: 'script', position: { x: 0, y: 0 },
        data: {
          label: 'script', nodeType: 'script', status: 'completed',
          scriptShots: [{
            id: 'shot-1', index: 1, title: 'S1', scene: '天台', camera: '中景', characters: ['甲'],
            visualPrompt: 'p', motionPrompt: 'm', dialogue: '', durationSec: 5,
            imageNodeId: 'adapt-shot-1-img', videoNodeId: 'adapt-shot-1-vid',
          }],
        },
      },
      ...(opts.includeCharNode ? [{
        id: 'adapt-char-1', type: 'image', position: { x: 0, y: 0 },
        data: {
          label: 'c1', nodeType: 'image', status: 'completed', providerId: imageProviderId, model: imageModel,
          outputAssets: [{ id: 'a1', kind: 'image', name: 'c1.png', relativePath: 'c1.png', createdAt: '2026-01-01T00:00:00.000Z' }],
        },
      }] : []),
      {
        id: 'adapt-shot-1-img', type: 'image', position: { x: 0, y: 0 },
        data: { label: 's1', nodeType: 'image', status: imgStatus, providerId: imageProviderId, model: imageModel },
      },
      {
        id: 'adapt-shot-1-vid', type: 'video', position: { x: 0, y: 0 },
        data: { label: 'v1', nodeType: 'video', status: 'idle', model: STAGE_VIDEO_MODEL.id, mode: 'image-to-video' },
      },
      {
        id: 'adapt-editor', type: 'editor', position: { x: 0, y: 0 },
        data: {
          label: 'ed', nodeType: 'editor', status: 'idle',
          adaptProduction: {
            imageProviderId, imageModel,
            ...(opts.imageChoiceUpdatedAt !== undefined ? { imageChoiceUpdatedAt: opts.imageChoiceUpdatedAt } : {}),
            videoModel: STAGE_VIDEO_MODEL.id,
            audioModel: 'opendesign:byteplus-tts-2', audioSyncMode: 'native', burnSubtitles,
          },
        },
      },
    ],
    edges: [{ id: 'e1', source: 'adapt-shot-1-img', target: 'adapt-shot-1-vid' }],
  } as unknown as CanvasDocument;
}

function makeStageWorkflow(draft: AdaptDraft, extra?: Partial<AdaptWorkflowResult>): AdaptWorkflowResult {
  return {
    projectId: 'p1', canvasId: 'cv1', workspacePath: '/p1', storyboardPath: '/s1', runId: draft.runId ?? 'r1',
    adaptedTitle: draft.adaptedTitle, logline: draft.logline, modelUsed: 'm', nodeCount: 4, edgeCount: 1, lockedCastCount: 0,
    imageProviderId: 'prov-old', imageModel: 'img-old', videoModel: STAGE_VIDEO_MODEL.id, audioModel: 'opendesign:byteplus-tts-2',
    audioSyncMode: 'native', burnSubtitles: true, characters: draft.characters, scenes: draft.scenes, shots: draft.shots, agentBrief: '',
    ...extra,
  };
}

test('opening an older run without explicit draft.imageModel preserves saved canvas model and unfinished image nodes', async () => {
  const savedCanvas = makeStageCanvas({ id: 'cv-old', imageProviderId: 'prov-canvas', imageModel: 'img-canvas' });
  const olderDraft = makeDraft('a1', 'r-older');
  const origWf = makeStageWorkflow(olderDraft, {
    projectId: 'p-old', canvasId: 'cv-old', imageProviderId: 'prov-orig', imageModel: 'img-orig',
  });

  let prefs = resolveSessionPreferences(olderDraft, origWf)!;
  assert.equal(prefs.imageProviderId, 'prov-orig');
  assert.equal(prefs.imageModel, 'img-orig');

  const pending = pendingDraftImageChoice(olderDraft);
  assert.equal(pending, null);

  let getCanvasCalls = 0;
  let saveCanvasCalls = 0;
  const syncRes = await syncPendingImageChoiceToCanvas(pending, origWf, [STAGE_VIDEO_MODEL], '配音', {
    getCanvas: async () => { getCanvasCalls += 1; return savedCanvas; },
    listJobs: async () => [],
    saveCanvas: async (doc) => { saveCanvasCalls += 1; return doc; },
  });
  assert.equal(syncRes.status, 'skipped');
  assert.equal(getCanvasCalls, 0);
  assert.equal(saveCanvasCalls, 0);
  assert.equal(readProduction(savedCanvas.nodes).imageProviderId, 'prov-canvas');
  assert.equal(readProduction(savedCanvas.nodes).imageModel, 'img-canvas');
  const unfinishedImg = savedCanvas.nodes.find((n) => n.id === 'adapt-shot-1-img')!;
  assert.equal(unfinishedImg.data.providerId, 'prov-canvas');
  assert.equal(unfinishedImg.data.model, 'img-canvas');

  let liveWf: AdaptWorkflowResult | null = origWf;
  let mutated = false;
  applyStageSettingsUpdate({
    stageScope: 'a1::r-older', liveScope: 'a1::r-older', stageDraft: olderDraft, liveDraft: olderDraft,
    next: readProduction(savedCanvas.nodes), source: 'init',
    currentSaved: () => olderDraft,
    enqueueBackground: () => { throw new Error('unexpected background save'); },
    setPreferences: (p) => { prefs = typeof p === 'function' ? (p(prefs) ?? prefs) : p; },
    updateWorkflow: (u) => { liveWf = u(liveWf); },
    mutateDraft: () => { mutated = true; },
  });
  assert.equal(prefs.imageProviderId, 'prov-canvas');
  assert.equal(prefs.imageModel, 'img-canvas');
  assert.equal(mutated, false);
});

test('delayed Step 3 settings saves cannot overwrite a newer casting image choice in foreground or background', async () => {
  const savedDrafts: AdaptDraft[] = [];
  const queue = createDraftSaveQueue<AdaptDraft>({
    debounceMs: 10,
    save: async (_aid, d) => { savedDrafts.push(d); return d; },
  });
  const stageDraft = makeDraft('a1', 'r1', { imageProviderId: 'prov-old', imageModel: 'img-old' });
  queue.adopt(stageDraft);
  const wf = makeStageWorkflow(stageDraft, { canvasId: 'cv-s3', burnSubtitles: false });

  // (a) Subtitle-only save in Step 3 -> return to casting -> pick newer model -> delayed response finishes (foreground).
  const displayed = readProduction(makeStageCanvas({ id: 'cv-s3', burnSubtitles: false }).nodes);
  const subtitleSaveGate = Promise.withResolvers<CanvasDocument>();
  const subtitleSavePromise = saveStageProductionSettings({
    next: { ...displayed, burnSubtitles: true }, displayed, workflow: wf,
    videoModels: [STAGE_VIDEO_MODEL], voiceoverLabel: '配音',
    getImageVersion: () => queue.imageVersion('a1::r1'),
    getCanvas: async () => makeStageCanvas({ id: 'cv-s3', burnSubtitles: false }),
    saveCanvas: () => subtitleSaveGate.promise,
  });
  let liveDraft: AdaptDraft = { ...stageDraft, imageProviderId: 'prov-new', imageModel: 'img-new' };
  queue.enqueueDraftSave(liveDraft);
  assert.equal(queue.imageVersion('a1::r1'), 1);

  subtitleSaveGate.resolve(makeStageCanvas({ id: 'cv-s3', burnSubtitles: true }));
  const subtitleRes = await subtitleSavePromise;
  assert.ok(subtitleRes);
  assert.equal(subtitleRes.meta.imageChanged, false);
  assert.equal(subtitleRes.meta.imageVersion, 0);

  let prefs: AdaptProductionConfig = { ...displayed, imageProviderId: 'prov-new', imageModel: 'img-new' };
  let liveWf: AdaptWorkflowResult | null = wf;
  let draftMutated = false;
  applyStageSettingsUpdate({
    stageScope: 'a1::r1', liveScope: 'a1::r1', stageDraft, liveDraft,
    next: subtitleRes.applied, source: 'user', meta: subtitleRes.meta,
    currentSaved: (scope) => queue.current(scope), currentImageVersion: (scope) => queue.imageVersion(scope),
    enqueueBackground: () => { throw new Error('unexpected background save'); },
    setPreferences: (p) => { prefs = typeof p === 'function' ? (p(prefs) ?? prefs) : p; }, updateWorkflow: (u) => { liveWf = u(liveWf); },
    mutateDraft: () => { draftMutated = true; },
  });
  assert.equal(prefs.imageProviderId, 'prov-new');
  assert.equal(prefs.imageModel, 'img-new');
  assert.equal(prefs.burnSubtitles, true);
  assert.equal(liveWf?.imageProviderId, 'prov-new');
  assert.equal(liveWf?.imageModel, 'img-new');
  assert.equal(liveWf?.burnSubtitles, true);
  assert.equal(draftMutated, false);
  assert.equal(queue.current('a1::r1')?.imageModel, 'img-new');

  // (b) Same delayed subtitle-only response arriving after switching to another run (background).
  queue.adopt(makeDraft('a1', 'r2', { imageProviderId: 'prov-r2', imageModel: 'img-r2' }));
  let bgEnqueued = 0;
  applyStageSettingsUpdate({
    stageScope: 'a1::r1', liveScope: 'a1::r2', stageDraft, liveDraft: queue.current('a1::r2'),
    next: subtitleRes.applied, source: 'user', meta: subtitleRes.meta,
    currentSaved: (scope) => queue.current(scope), currentImageVersion: (scope) => queue.imageVersion(scope),
    enqueueBackground: (d) => { bgEnqueued += 1; queue.enqueueDraftSave(d, { immediate: true, background: true }); },
    setPreferences: () => { throw new Error('unexpected foreground prefs'); },
    updateWorkflow: () => { throw new Error('unexpected foreground workflow'); },
    mutateDraft: () => { throw new Error('unexpected foreground draft'); },
  });
  assert.equal(bgEnqueued, 0);
  assert.equal(queue.current('a1::r1')?.imageProviderId, 'prov-new');
  assert.equal(queue.current('a1::r1')?.imageModel, 'img-new');

  // (c) Subtitle-only save racing with a newer canvas image model during getCanvas keeps canvas's newer image model.
  let racingSaveCalls = 0;
  const racingSubRes = await saveStageProductionSettings({
    next: { ...displayed, burnSubtitles: true }, displayed, workflow: wf,
    videoModels: [STAGE_VIDEO_MODEL], voiceoverLabel: '配音',
    getImageVersion: () => queue.imageVersion('a1::r1'),
    getCanvas: async () => makeStageCanvas({ id: 'cv-s3', imageProviderId: 'prov-new', imageModel: 'img-new', burnSubtitles: false }),
    saveCanvas: async (doc) => { racingSaveCalls += 1; return doc; },
  });
  assert.ok(racingSubRes);
  assert.equal(racingSaveCalls, 1);
  assert.equal(readProduction(racingSubRes.saved.nodes).imageProviderId, 'prov-new');
  assert.equal(readProduction(racingSubRes.saved.nodes).imageModel, 'img-new');
  assert.equal(readProduction(racingSubRes.saved.nodes).burnSubtitles, true);

  // (d) Delayed Step 3 image-model change superseded by a newer casting choice aborts before saveCanvas
  //     and is rejected in both foreground and background if saveCanvas was already in flight.
  queue.adopt(liveDraft);
  const getGate = Promise.withResolvers<CanvasDocument>();
  let abortedSaveCalls = 0;
  const abortedStep3 = saveStageProductionSettings({
    next: { ...displayed, imageProviderId: 'prov-step3', imageModel: 'img-step3' },
    displayed: { ...displayed, imageProviderId: 'prov-new', imageModel: 'img-new' },
    workflow: wf, videoModels: [STAGE_VIDEO_MODEL], voiceoverLabel: '配音',
    getImageVersion: () => queue.imageVersion('a1::r1'),
    getCanvas: () => getGate.promise,
    saveCanvas: async (doc) => { abortedSaveCalls += 1; return doc; },
  });
  liveDraft = { ...liveDraft, imageProviderId: 'prov-cast', imageModel: 'img-cast' };
  queue.enqueueDraftSave(liveDraft);
  getGate.resolve(makeStageCanvas({ id: 'cv-s3', imageProviderId: 'prov-new', imageModel: 'img-new' }));
  assert.equal(await abortedStep3, null);
  assert.equal(abortedSaveCalls, 0);

  const inFlightImgGate = Promise.withResolvers<CanvasDocument>();
  const inFlightStep3 = saveStageProductionSettings({
    next: { ...displayed, imageProviderId: 'prov-step3', imageModel: 'img-step3' },
    displayed: { ...displayed, imageProviderId: 'prov-cast', imageModel: 'img-cast' },
    workflow: wf, videoModels: [STAGE_VIDEO_MODEL], voiceoverLabel: '配音',
    getImageVersion: () => queue.imageVersion('a1::r1'),
    getCanvas: async () => makeStageCanvas({ id: 'cv-s3', imageProviderId: 'prov-cast', imageModel: 'img-cast' }),
    saveCanvas: () => inFlightImgGate.promise,
  });
  await Promise.resolve();
  liveDraft = { ...liveDraft, imageProviderId: 'prov-cast-2', imageModel: 'img-cast-2' };
  queue.enqueueDraftSave(liveDraft);
  inFlightImgGate.resolve(makeStageCanvas({ id: 'cv-s3', imageProviderId: 'prov-step3', imageModel: 'img-step3' }));
  const lateImgRes = await inFlightStep3;
  assert.ok(lateImgRes);
  applyStageSettingsUpdate({
    stageScope: 'a1::r1', liveScope: 'a1::r1', stageDraft, liveDraft,
    next: lateImgRes.applied, source: 'user', meta: lateImgRes.meta,
    currentSaved: (scope) => queue.current(scope), currentImageVersion: (scope) => queue.imageVersion(scope),
    enqueueBackground: () => { throw new Error('unexpected background save'); },
    setPreferences: (p) => { prefs = typeof p === 'function' ? (p(prefs) ?? prefs) : p; }, updateWorkflow: (u) => { liveWf = u(liveWf); },
    mutateDraft: () => { draftMutated = true; },
  });
  assert.equal(prefs.imageModel, 'img-cast-2');
  assert.equal(liveWf?.imageModel, 'img-cast-2');
  assert.equal(draftMutated, false);
  applyStageSettingsUpdate({
    stageScope: 'a1::r1', liveScope: 'a1::r2', stageDraft, liveDraft: makeDraft('a1', 'r2'),
    next: lateImgRes.applied, source: 'user', meta: lateImgRes.meta,
    currentSaved: (scope) => queue.current(scope), currentImageVersion: (scope) => queue.imageVersion(scope),
    enqueueBackground: () => { bgEnqueued += 1; },
    setPreferences: () => { throw new Error('unexpected foreground prefs'); },
    updateWorkflow: () => { throw new Error('unexpected foreground workflow'); },
    mutateDraft: () => { throw new Error('unexpected foreground draft'); },
  });
  assert.equal(bgEnqueued, 0);
  assert.equal(queue.current('a1::r1')?.imageModel, 'img-cast-2');

  // (e) Unsuperseded Step 3 image-model change still persists in the background when switching runs.
  const legitGate = Promise.withResolvers<CanvasDocument>();
  const legitStep3 = saveStageProductionSettings({
    next: { ...displayed, imageProviderId: 'prov-final', imageModel: 'img-final' },
    displayed: { ...displayed, imageProviderId: 'prov-cast-2', imageModel: 'img-cast-2' },
    workflow: wf, videoModels: [STAGE_VIDEO_MODEL], voiceoverLabel: '配音',
    getImageVersion: () => queue.imageVersion('a1::r1'),
    getCanvas: async () => makeStageCanvas({ id: 'cv-s3', imageProviderId: 'prov-cast-2', imageModel: 'img-cast-2' }),
    saveCanvas: () => legitGate.promise,
  });
  await Promise.resolve();
  queue.adopt(makeDraft('a1', 'r2', { imageProviderId: 'prov-r2', imageModel: 'img-r2' }));
  legitGate.resolve(makeStageCanvas({ id: 'cv-s3', imageProviderId: 'prov-final', imageModel: 'img-final' }));
  const legitRes = await legitStep3;
  assert.ok(legitRes);
  applyStageSettingsUpdate({
    stageScope: 'a1::r1', liveScope: 'a1::r2', stageDraft, liveDraft: queue.current('a1::r2'),
    next: legitRes.applied, source: 'user', meta: legitRes.meta,
    currentSaved: (scope) => queue.current(scope), currentImageVersion: (scope) => queue.imageVersion(scope),
    enqueueBackground: (d) => { bgEnqueued += 1; queue.enqueueDraftSave(d, { immediate: true, background: true }); },
    setPreferences: () => { throw new Error('unexpected foreground prefs'); },
    updateWorkflow: () => { throw new Error('unexpected foreground workflow'); },
    mutateDraft: () => { throw new Error('unexpected foreground draft'); },
  });
  assert.equal(bgEnqueued, 1);
  assert.equal(queue.current('a1::r1')?.imageProviderId, 'prov-final');
  assert.equal(queue.current('a1::r1')?.imageModel, 'img-final');
  await queue.flushDraftSave({ scope: 'a1::r1' });
  assert.equal(savedDrafts.at(-1)?.imageModel, 'img-final');
  queue.dispose();
});

test('delayed unmounted Step 3 subtitle or image saves preserve newer Step 2 video, audio, and autoRetake build choices', async () => {
  const baseProd: AdaptProductionConfig = {
    imageProviderId: 'prov-old', imageModel: 'img-old',
    videoModel: STAGE_VIDEO_MODEL.id, audioModel: 'opendesign:byteplus-tts-2',
    audioSyncMode: 'tts', burnSubtitles: false, autoFilmReview: true, autoRetake: true,
  };
  const draft = makeDraft('a1', 'r1', { imageProviderId: 'prov-old', imageModel: 'img-old' });
  const wf = makeStageWorkflow(draft, baseProd);

  const runUnmountedSave = async (opts: {
    start: AdaptProductionConfig;
    step3Next: AdaptProductionConfig;
    step2Steps?: AdaptProductionConfig[];
    initialWf?: AdaptWorkflowResult;
    allowDraftMutation?: boolean;
  }) => {
    const tracker = createStageSettingsVersionTracker();
    const queue = createDraftSaveQueue<AdaptDraft>({ debounceMs: 5, save: async (_aid, d) => d });
    queue.adopt(draft);
    const gate = Promise.withResolvers<CanvasDocument>();
    const pending = saveStageProductionSettings({
      next: opts.step3Next, displayed: opts.start, workflow: wf,
      videoModels: [STAGE_VIDEO_MODEL], voiceoverLabel: '配音',
      getImageVersion: () => queue.imageVersion('a1::r1'),
      getSettingsVersions: () => tracker.snapshot('a1::r1'),
      getCanvas: async () => makeStageCanvas({ id: 'cv-s3', ...opts.start }),
      saveCanvas: () => gate.promise,
    });
    await Promise.resolve();
    let prefs: AdaptProductionConfig | null = opts.start;
    for (const nextStep2 of opts.step2Steps ?? []) {
      tracker.markEdited('a1::r1', prefs, nextStep2);
      prefs = nextStep2;
    }
    let liveDraft = draft;
    let liveWf: AdaptWorkflowResult | null = opts.initialWf ?? wf;
    let draftMutated = false;
    gate.resolve(makeStageCanvas({ id: 'cv-s3', ...opts.step3Next }));
    const res = await pending;
    assert.ok(res);
    applyStageSettingsUpdate({
      stageScope: 'a1::r1', liveScope: 'a1::r1', stageDraft: draft, liveDraft,
      next: res.applied, source: 'user', meta: { ...res.meta, mounted: false },
      currentSaved: (scope) => queue.current(scope), currentImageVersion: (scope) => queue.imageVersion(scope),
      currentSettingsVersions: (scope) => tracker.snapshot(scope),
      enqueueBackground: () => { throw new Error('unexpected background save'); },
      setPreferences: (next) => { prefs = typeof next === 'function' ? next(prefs) : next; },
      updateWorkflow: (u) => { liveWf = u(liveWf); },
      mutateDraft: (u) => {
        if (!opts.allowDraftMutation) throw new Error('unexpected draft mutation');
        draftMutated = true;
        liveDraft = u(liveDraft);
      },
    });
    queue.dispose();
    return { prefs: prefs!, liveWf, liveDraft, draftMutated };
  };

  for (const trial of [
    { label: 'videoModel', patch: { videoModel: 'opendesign:kling-3' } },
    { label: 'audioModel', patch: { audioModel: 'opendesign:minimax-tts-2' } },
    { label: 'autoRetake', patch: { autoRetake: false } },
  ] as const) {
    // Delayed Step 3 subtitle save preserves newer Step 2 edits AND keeps unsuperseded burnSubtitles: true.
    const sub = await runUnmountedSave({
      start: baseProd,
      step3Next: { ...baseProd, burnSubtitles: true },
      step2Steps: [{ ...baseProd, ...trial.patch }],
    });
    assert.equal(sub.draftMutated, false, trial.label);
    assert.equal(sub.liveWf?.autoRetake, true, trial.label);
    const subReq = buildWorkflowRequest({ analysisId: 'a1', locale: 'zh-CN', draft, production: sub.prefs });
    assert.equal(subReq.burnSubtitles, true, trial.label);
    assert.equal(sub.liveWf?.burnSubtitles, true, trial.label);
    if (trial.label === 'videoModel') assert.equal(subReq.videoModel, 'opendesign:kling-3');
    if (trial.label === 'audioModel') assert.equal(subReq.audioModel, 'opendesign:minimax-tts-2');
    if (trial.label === 'autoRetake') assert.equal(subReq.autoRetake, false);

    // Unsuperseded unmounted Step 3 non-image edits persist into preferences & workflow.
    const direct = await runUnmountedSave({ start: baseProd, step3Next: { ...baseProd, ...trial.patch } });
    const req = buildWorkflowRequest({ analysisId: 'a1', locale: 'zh-CN', draft, production: direct.prefs });
    if (trial.label === 'videoModel') { assert.equal(req.videoModel, 'opendesign:kling-3'); assert.equal(direct.liveWf?.videoModel, 'opendesign:kling-3'); }
    if (trial.label === 'audioModel') { assert.equal(req.audioModel, 'opendesign:minimax-tts-2'); assert.equal(direct.liveWf?.audioModel, 'opendesign:minimax-tts-2'); }
    if (trial.label === 'autoRetake') { assert.equal(req.autoRetake, false); assert.equal(direct.liveWf?.autoRetake, false); }
  }

  // Step 2 toggling burnSubtitles (false -> true -> false) supersedes a delayed unmounted Step 3 burnSubtitles: true save.
  const toggled = await runUnmountedSave({
    start: baseProd,
    step3Next: { ...baseProd, burnSubtitles: true },
    step2Steps: [{ ...baseProd, burnSubtitles: true }, { ...baseProd, burnSubtitles: false }],
  });
  assert.equal(toggled.prefs.burnSubtitles, false);
  assert.equal(toggled.liveWf?.burnSubtitles, false);

  // Coupled review control: starting from off, Step 3 chooses review+retake (delayed),
  // Step 2 switches to review-only -> delayed Step 3 save must NOT re-enable autoRetake.
  const reviewOff: AdaptProductionConfig = { ...baseProd, autoFilmReview: false, autoRetake: false };
  const reviewRes = await runUnmountedSave({
    start: reviewOff,
    step3Next: { ...reviewOff, autoFilmReview: true, autoRetake: true },
    step2Steps: [{ ...reviewOff, autoFilmReview: true, autoRetake: false }],
    initialWf: { ...wf, autoFilmReview: true, autoRetake: false },
  });
  assert.equal(reviewRes.prefs.autoFilmReview, true);
  assert.equal(reviewRes.prefs.autoRetake, false);
  assert.equal(reviewRes.liveWf?.autoRetake, false);

  // Symmetric video-pipeline coupling: Step 2 changing audioSyncMode or directVideo blocks a delayed Step 3
  // videoModel change so incompatible combinations (e.g. silent videoModel + native audio) cannot be merged.
  for (const step2Patch of [{ audioSyncMode: 'native' as const }, { directVideo: true }]) {
    const startProd: AdaptProductionConfig = { ...baseProd, videoModelMode: 'fixed', audioSyncMode: 'tts', directVideo: false };
    const coupled = await runUnmountedSave({
      start: startProd,
      step3Next: { ...startProd, videoModel: 'opendesign:silent-frames-only', burnSubtitles: true },
      step2Steps: [{ ...startProd, ...step2Patch }],
      initialWf: { ...wf, ...step2Patch },
    });
    assert.equal(coupled.prefs.videoModel, STAGE_VIDEO_MODEL.id);
    assert.equal(coupled.liveWf?.videoModel, STAGE_VIDEO_MODEL.id);
    assert.equal(coupled.prefs.burnSubtitles, true);
  }

  // An unsuperseded unmounted Step 3 image-model save still syncs imageModel/imageProviderId without reverting Step 2 video/audio/autoRetake.
  const imgRes = await runUnmountedSave({
    start: baseProd,
    step3Next: { ...baseProd, imageProviderId: 'prov-s3', imageModel: 'img-s3' },
    step2Steps: [{ ...baseProd, videoModel: 'opendesign:kling-3', audioModel: 'opendesign:minimax-tts-2', autoRetake: false }],
    allowDraftMutation: true,
  });
  const req = buildWorkflowRequest({ analysisId: 'a1', locale: 'zh-CN', draft: imgRes.liveDraft, production: imgRes.prefs });
  assert.equal(req.imageProviderId, 'prov-s3');
  assert.equal(req.imageModel, 'img-s3');
  assert.equal(req.videoModel, 'opendesign:kling-3');
  assert.equal(req.audioModel, 'opendesign:minimax-tts-2');
  assert.equal(req.autoRetake, false);
  assert.equal(imgRes.liveWf?.imageModel, 'img-s3');
});

test('reopening after a Step 3 model or provider-only canvas save preserves canvas when draft PATCH fails, surfaces retryable error, and guards double failures', async () => {
  const cases = [
    {
      label: 'image model change',
      oldProvider: 'prov-old', oldModel: 'img-old',
      newProvider: 'prov-new', newModel: 'img-new',
    },
    {
      label: 'provider-only change',
      oldProvider: 'prov-a', oldModel: 'flux-pro',
      newProvider: 'prov-b', newModel: 'flux-pro',
    },
  ] as const;

  for (const tc of cases) {
    const t1 = 1_700_000_000_000;
    const serverDraft = makeDraft('a1', 'r1', {
      imageProviderId: tc.oldProvider, imageModel: tc.oldModel, imageChoiceUpdatedAt: t1,
    });
    let serverCanvas = makeStageCanvas({
      id: 'cv-reopen', imageProviderId: tc.oldProvider, imageModel: tc.oldModel,
      imageChoiceUpdatedAt: t1, includeCharNode: true,
    });
    const serverWf = makeStageWorkflow(serverDraft, {
      canvasId: 'cv-reopen', imageProviderId: tc.oldProvider, imageModel: tc.oldModel, imageChoiceUpdatedAt: t1,
    });

    let failDraftPatch = true;
    const patchErrors: unknown[] = [];
    const savedSnapshots: AdaptDraft[] = [];
    const queue = createDraftSaveQueue<AdaptDraft>({
      debounceMs: 5,
      save: async (_aid, payload) => {
        if (failDraftPatch) throw new ApiError('Internal draft store error', 500, { code: 'INTERNAL' });
        savedSnapshots.push(payload);
        return payload;
      },
      onError: (err) => { patchErrors.push(err); },
    });
    queue.adopt(serverDraft);

    const displayed = readProduction(serverCanvas.nodes);
    const saveRes = await saveStageProductionSettings({
      next: { ...displayed, imageProviderId: tc.newProvider, imageModel: tc.newModel },
      displayed, workflow: serverWf, videoModels: [STAGE_VIDEO_MODEL], voiceoverLabel: '配音',
      getImageVersion: () => queue.imageVersion('a1::r1'),
      getCanvas: async () => serverCanvas,
      saveCanvas: async (doc) => { serverCanvas = doc; return doc; },
    });
    assert.ok(saveRes, tc.label);
    const savedProd = readProduction(serverCanvas.nodes);
    assert.equal(savedProd.imageProviderId, tc.newProvider, tc.label);
    assert.equal(savedProd.imageModel, tc.newModel, tc.label);
    assert.ok((savedProd.imageChoiceUpdatedAt ?? 0) > t1, tc.label);
    assert.equal(serverCanvas.nodes.find((n) => n.id === 'adapt-shot-1-img')?.data.providerId, tc.newProvider, tc.label);
    assert.equal(serverCanvas.nodes.find((n) => n.id === 'adapt-shot-1-img')?.data.model, tc.newModel, tc.label);
    assert.equal(serverCanvas.nodes.find((n) => n.id === 'adapt-char-1')?.data.providerId, tc.oldProvider, tc.label);

    let liveDraft: AdaptDraft = serverDraft;
    let prefs: AdaptProductionConfig | null = displayed;
    let liveWf: AdaptWorkflowResult | null = serverWf;
    applyStageSettingsUpdate({
      stageScope: 'a1::r1', liveScope: 'a1::r1', stageDraft: serverDraft, liveDraft,
      next: saveRes.applied, source: 'user', meta: saveRes.meta,
      currentSaved: (s) => queue.current(s), currentImageVersion: (s) => queue.imageVersion(s),
      enqueueBackground: () => { throw new Error('unexpected background save'); },
      setPreferences: (p) => { prefs = typeof p === 'function' ? p(prefs) : p; },
      updateWorkflow: (u) => { liveWf = u(liveWf); },
      mutateDraft: (u) => {
        liveDraft = u(liveDraft);
        queue.enqueueDraftSave(liveDraft, { immediate: true });
      },
    });
    await assert.rejects(() => queue.flushDraftSave({ scope: 'a1::r1' }), /Internal draft store error/);
    assert.equal(patchErrors.length, 1, tc.label);
    assert.equal(queue.isDirty('a1::r1'), true, tc.label);
    assert.equal(liveDraft.imageChoicePendingSync, undefined, tc.label);

    // Reopen WITHOUT retrying: disk still has stale serverDraft + saved serverCanvas.
    const reopenedPending = pendingDraftImageChoice(serverDraft, savedProd);
    assert.equal(reopenedPending, null, tc.label);
    let reopenSaveCalls = 0;
    const reopenSync = await syncPendingImageChoiceToCanvas(
      reopenedPending, serverWf, [STAGE_VIDEO_MODEL], '配音',
      {
        getCanvas: async () => serverCanvas,
        listJobs: async () => [],
        saveCanvas: async (doc) => { reopenSaveCalls += 1; return doc; },
      },
    );
    assert.equal(reopenSync.status, 'skipped', tc.label);
    assert.equal(reopenSaveCalls, 0, tc.label);

    let reopenPrefs = resolveSessionPreferences(serverDraft, serverWf);
    let reopenWf: AdaptWorkflowResult | null = serverWf;
    let reopenDraftMutated = false;
    applyStageSettingsUpdate({
      stageScope: 'a1::r1', liveScope: 'a1::r1', stageDraft: serverDraft, liveDraft: serverDraft,
      next: readProduction(serverCanvas.nodes), source: 'init',
      currentSaved: () => serverDraft,
      enqueueBackground: () => { throw new Error('unexpected background save'); },
      setPreferences: (p) => { reopenPrefs = typeof p === 'function' ? p(reopenPrefs) : p; },
      updateWorkflow: (u) => { reopenWf = u(reopenWf); },
      mutateDraft: () => { reopenDraftMutated = true; },
    });
    assert.equal(reopenDraftMutated, false, tc.label);
    assert.equal(reopenPrefs?.imageProviderId, tc.newProvider, tc.label);
    assert.equal(reopenPrefs?.imageModel, tc.newModel, tc.label);
    assert.equal(reopenWf?.imageProviderId, tc.newProvider, tc.label);
    assert.equal(reopenWf?.imageModel, tc.newModel, tc.label);
    assert.equal(serverCanvas.nodes.find((n) => n.id === 'adapt-shot-1-img')?.data.providerId, tc.newProvider, tc.label);
    assert.equal(serverCanvas.nodes.find((n) => n.id === 'adapt-shot-1-img')?.data.model, tc.newModel, tc.label);

    // After reopen, intentionally choosing a new model (even switching back to old) in Step 2 DOES sync to canvas.
    const intentionalTs = nextImageChoiceTimestamp(serverDraft.imageChoiceUpdatedAt, savedProd.imageChoiceUpdatedAt);
    const intentionalDraft = applyCastingImageChoice(
      serverDraft,
      { imageProviderId: tc.oldProvider, imageModel: tc.oldModel, imageChoiceUpdatedAt: intentionalTs },
      true,
    );
    assert.equal(intentionalDraft.imageChoicePendingSync, true, tc.label);
    const intentionalPending = pendingDraftImageChoice(intentionalDraft, savedProd);
    assert.ok(intentionalPending, tc.label);
    let intentionalWrites = 0;
    const intentionalSync = await syncPendingImageChoiceToCanvas(
      intentionalPending, reopenWf!, [STAGE_VIDEO_MODEL], '配音',
      {
        getCanvas: async () => serverCanvas,
        listJobs: async () => [],
        saveCanvas: async (doc) => { intentionalWrites += 1; return doc; },
      },
    );
    assert.equal(intentionalSync.status, 'synced', tc.label);
    assert.equal(intentionalWrites, 1, tc.label);
    assert.equal(readProduction(intentionalSync.canvas.nodes).imageProviderId, tc.oldProvider, tc.label);
    assert.equal(readProduction(intentionalSync.canvas.nodes).imageModel, tc.oldModel, tc.label);

    // Explicit retry on the original failed draft queue succeeds once the server recovers (and works for 4xx too).
    failDraftPatch = false;
    const retried = await queue.flushDraftSave({ scope: 'a1::r1', retry: true });
    assert.equal(retried, true, tc.label);
    assert.equal(queue.isDirty('a1::r1'), false, tc.label);
    assert.equal(savedSnapshots.at(-1)?.imageProviderId, tc.newProvider, tc.label);
    assert.equal(savedSnapshots.at(-1)?.imageModel, tc.newModel, tc.label);
    queue.dispose();
  }

  // Double-failure guard: even if draft still has imageChoicePendingSync: true at T1,
  // a newer Step 3 canvas save at T2 > T1 wins on reopen and triggers zero canvas writes.
  const tOld = 1_700_000_000_000;
  const tNewer = tOld + 500;
  const stalePendingDraft = makeDraft('a1', 'r1', {
    imageProviderId: 'prov-cast', imageModel: 'img-cast',
    imageChoicePendingSync: true, imageChoiceUpdatedAt: tOld,
  });
  const newerCanvas = makeStageCanvas({
    id: 'cv-double', imageProviderId: 'prov-step3', imageModel: 'img-step3', imageChoiceUpdatedAt: tNewer,
  });
  const newerProd = readProduction(newerCanvas.nodes);
  assert.equal(pendingDraftImageChoice(stalePendingDraft, newerProd), null);
  assert.equal(hasPendingImageModelChange(newerProd, {
    imageProviderId: stalePendingDraft.imageProviderId,
    imageModel: stalePendingDraft.imageModel,
    imageChoiceUpdatedAt: stalePendingDraft.imageChoiceUpdatedAt,
  }), false);
  let doubleWrites = 0;
  const doubleSync = await syncPendingImageChoiceToCanvas(
    pendingDraftImageChoice(stalePendingDraft),
    makeStageWorkflow(stalePendingDraft, { canvasId: 'cv-double' }),
    [STAGE_VIDEO_MODEL], '配音',
    {
      getCanvas: async () => newerCanvas,
      listJobs: async () => [],
      saveCanvas: async (doc) => { doubleWrites += 1; return doc; },
    },
  );
  assert.equal(doubleSync.status, 'unchanged');
  assert.equal(doubleWrites, 0);
  assert.equal(reconcileStageSettings(newerProd, 'init', stalePendingDraft).imageModel, 'img-step3');

  // After double failure, intentionally re-selecting the stale pending model/provider in Step 2 bumps the timestamp
  // instead of short-circuiting, so Step 3 syncs the intentional return back to that model/provider.
  const tExplicitReturn = nextImageChoiceTimestamp(stalePendingDraft.imageChoiceUpdatedAt, newerProd.imageChoiceUpdatedAt);
  const returnedDraft = applyCastingImageChoice(
    stalePendingDraft,
    { imageProviderId: 'prov-cast', imageModel: 'img-cast', imageChoiceUpdatedAt: tExplicitReturn },
    true,
  );
  assert.notEqual(returnedDraft, stalePendingDraft);
  assert.equal(returnedDraft.imageChoicePendingSync, true);
  assert.equal(returnedDraft.imageChoiceUpdatedAt, tExplicitReturn);
  const returnedPending = pendingDraftImageChoice(returnedDraft, newerProd);
  assert.ok(returnedPending);
  let returnWrites = 0;
  const returnSync = await syncPendingImageChoiceToCanvas(
    returnedPending,
    makeStageWorkflow(returnedDraft, { canvasId: 'cv-double' }),
    [STAGE_VIDEO_MODEL], '配音',
    {
      getCanvas: async () => newerCanvas,
      listJobs: async () => [],
      saveCanvas: async (doc) => { returnWrites += 1; return doc; },
    },
  );
  assert.equal(returnSync.status, 'synced');
  assert.equal(returnWrites, 1);
  assert.equal(readProduction(returnSync.canvas.nodes).imageProviderId, 'prov-cast');
  assert.equal(readProduction(returnSync.canvas.nodes).imageModel, 'img-cast');
});

test('reopening a multi-run source directly into casting restores Step 3 saved model/provider for portraits and build without auto-writing canvas', async () => {
  const castModels = [
    { id: 'img-old', providerId: 'prov-old', displayName: 'Old', modality: 'image' },
    { id: 'img-new', providerId: 'prov-new', displayName: 'New', modality: 'image' },
    { id: 'flux-pro', providerId: 'prov-a', displayName: 'Flux A', modality: 'image' },
    { id: 'flux-pro', providerId: 'prov-b', displayName: 'Flux B', modality: 'image' },
  ] as ModelDescriptor[];

  for (const tc of [
    { label: 'model+provider', oldProvider: 'prov-old', oldModel: 'img-old', newProvider: 'prov-new', newModel: 'img-new' },
    { label: 'provider-only', oldProvider: 'prov-a', oldModel: 'flux-pro', newProvider: 'prov-b', newModel: 'flux-pro' },
  ] as const) {
    const t0 = 1_700_000_000_000;
    const origDraft = makeDraft('a1', 'r1', { imageProviderId: tc.oldProvider, imageModel: tc.oldModel, imageChoiceUpdatedAt: t0 });
    const origWf = makeStageWorkflow(origDraft, {
      canvasId: 'cv-multi', imageProviderId: tc.oldProvider, imageModel: tc.oldModel, imageChoiceUpdatedAt: t0,
    });
    let serverCanvas = makeStageCanvas({
      id: 'cv-multi', imageProviderId: tc.oldProvider, imageModel: tc.oldModel, imageChoiceUpdatedAt: t0,
    });
    let serverDraft = origDraft;
    const queue = createDraftSaveQueue<AdaptDraft>({
      debounceMs: 5,
      save: async (_aid, payload) => { serverDraft = payload; return payload; },
    });
    queue.adopt(origDraft);

    // Step 3 saves new model/provider to both canvas and draft (both succeed; workflow.json keeps original build metadata).
    const displayed = readProduction(serverCanvas.nodes);
    const savedStep3 = await saveStageProductionSettings({
      next: { ...displayed, imageProviderId: tc.newProvider, imageModel: tc.newModel }, displayed,
      workflow: origWf, videoModels: [STAGE_VIDEO_MODEL], voiceoverLabel: '配音',
      getImageVersion: () => queue.imageVersion('a1::r1'),
      getCanvas: async () => serverCanvas,
      saveCanvas: async (doc) => { serverCanvas = doc; return doc; },
    });
    assert.ok(savedStep3, tc.label);
    let liveDraft = origDraft;
    let liveWf: AdaptWorkflowResult | null = origWf;
    let prefs: AdaptProductionConfig | null = displayed;
    applyStageSettingsUpdate({
      stageScope: 'a1::r1', liveScope: 'a1::r1', stageDraft: origDraft, liveDraft,
      next: savedStep3.applied, source: 'user', meta: { ...savedStep3.meta, mounted: true },
      currentSaved: (scope) => queue.current(scope), currentImageVersion: (scope) => queue.imageVersion(scope),
      enqueueBackground: () => { throw new Error('unexpected background save'); },
      setPreferences: (p) => { prefs = typeof p === 'function' ? p(prefs) : p; },
      updateWorkflow: (u) => { liveWf = u(liveWf); },
      mutateDraft: (u) => { liveDraft = u(liveDraft); queue.enqueueDraftSave(liveDraft, { immediate: true }); },
    });
    assert.equal(await queue.flushDraftSave({ scope: 'a1::r1' }), true, tc.label);
    assert.equal(serverDraft.imageChoicePendingSync, undefined, tc.label);

    // Reopen a 2-run source via Step 1 overview (Step 3 'init' does not run) and enter Step 2 casting directly.
    const reopenedPrefs = resolveSessionPreferences(serverDraft, origWf)!;
    const resolvedCast = findImageModel(castModels, reopenedPrefs.imageModel, reopenedPrefs.imageProviderId)!;
    const portraitReq = buildCastPortraitRequest({
      char: serverDraft.characters[0], styleHint: serverDraft.visualStyle, castModel: resolvedCast,
    });
    assert.equal(portraitReq.imageProviderId, tc.newProvider, tc.label);
    assert.equal(portraitReq.imageModel, tc.newModel, tc.label);

    const buildReq = buildWorkflowRequest({ analysisId: 'a1', locale: 'zh-CN', draft: serverDraft, production: reopenedPrefs });
    assert.equal(buildReq.imageProviderId, tc.newProvider, tc.label);
    assert.equal(buildReq.imageModel, tc.newModel, tc.label);

    // Automatic canvas sync remains restricted to explicit pending casting changes.
    assert.equal(pendingDraftImageChoice(serverDraft, readProduction(serverCanvas.nodes)), null, tc.label);
    let autoWrites = 0;
    const syncRes = await syncPendingImageChoiceToCanvas(
      pendingDraftImageChoice(serverDraft), origWf, [STAGE_VIDEO_MODEL], '配音',
      {
        getCanvas: async () => serverCanvas,
        listJobs: async () => [],
        saveCanvas: async (doc) => { autoWrites += 1; return doc; },
      },
    );
    assert.equal(syncRes.status, 'skipped', tc.label);
    assert.equal(autoWrites, 0, tc.label);
    queue.dispose();
  }
});
