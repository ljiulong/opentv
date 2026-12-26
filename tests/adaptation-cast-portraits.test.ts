import assert from 'node:assert/strict';
import test from 'node:test';
import type { AdaptDraft, AdaptWorkflowResult } from '../shared/remake-types.ts';
import { ApiError } from '../web/src/api/job-poll.ts';
import {
  abortPortraitQueue, createDraftSaveQueue, mergeStageSettingsToWorkflow, portraitError,
  resolveSessionPreferences, runPortraitQueue, shouldEnableModelRecast, syncDraftAfterBuild,
  type PortraitQueueScope,
} from '../web/src/components/remake/cast-portraits.ts';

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
  // Card 2 fails independently, slot immediately dispatches card 3, and card 2 can be retried while siblings run.
  assert.deepEqual(cardErrors, [2]);
  assert.deepEqual(settled, [2]);
  assert.deepEqual(started, [1, 2, 3]);
  const retry = await runPortraitQueue(scope, [2], async (id) => id, (_, id) => saved.push(id), { getId: (id) => `c${id}` });
  assert.deepEqual(retry.succeeded, [2]);
  assert.deepEqual(saved, [2]);

  gates.get(3)!.resolve(3);
  await Promise.resolve();
  await Promise.resolve();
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
    imageProviderId: 'prov-b', imageModel: 'img-1',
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
