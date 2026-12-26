import type { AdaptDraft, AdaptProductionConfig, AdaptWorkflowResult, AdaptedCharacterSpec } from '../../../../shared/remake-types.ts';
import type { CanvasDocument, ModelDescriptor } from '../../../../shared/types.ts';
import { configureProduction, readProduction } from '../../../../shared/adapt-production.ts';
import { ApiError } from '../../api/job-poll.ts';

export function portraitError(error: unknown): string {
  if (error instanceof TypeError || (error instanceof ApiError && error.status === 0)) {
    return '网络中断，结果暂时未知。请先查看角色库，避免重复生成。';
  }
  if (error instanceof ApiError) {
    const code = (error.body as { code?: string } | null)?.code ?? '';
    const message = error.message.trim();
    // Only display the portrait route's localized errors. Older servers and
    // gateways can return English diagnostics, upstream bodies or credentials.
    if (/^PORTRAIT_[A-Z_]+$/.test(code) && message.length <= 240 && /\p{Script=Han}/u.test(message) &&
        !/[\r\n{}<>]|https?:|Bearer\s|sk-|api[_ -]?key|HTTP\b|provider_error|request_id/i.test(message)) {
      return message;
    }
    if (code === 'INVALID_MEDIA') return '返回的图片无法读取，请换个模型或上传参考图。';
    if (error.status === 429) return '生图请求过于频繁，请稍后重试。';
    if (error.status === 401) return '登录已失效，请重新登录后重试。';
  }
  return '未收到可用的定妆照，请检查生图模型或上传参考图。';
}

export const DEFAULT_PORTRAIT_CONCURRENCY = 3;

interface PortraitScopeState {
  controller: AbortController;
  inFlight: Set<string>;
  limit: number;
  activeCount: number;
  waiters: Array<(acquired: boolean) => void>;
}

export interface PortraitQueueScope {
  current: AbortController | null;
  inFlight?: Set<string>;
  state?: PortraitScopeState | null;
}

export interface PortraitFailure<T> {
  item: T;
  error: unknown;
}

export interface PortraitQueueResult<T> {
  aborted: boolean;
  attempted: number;
  succeeded: T[];
  failures: PortraitFailure<T>[];
}

export function abortPortraitQueue(scope: PortraitQueueScope) {
  const prev = scope.state;
  scope.current?.abort();
  scope.current = null;
  scope.inFlight = undefined;
  scope.state = null;
  if (prev) {
    for (const wake of prev.waiters.splice(0)) wake(false);
  }
}

const acquirePortraitSlot = (state: PortraitScopeState, limit: number): Promise<boolean> => {
  if (state.controller.signal.aborted) return Promise.resolve(false);
  if (state.activeCount < limit) {
    state.activeCount += 1;
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    state.waiters.push(resolve);
  });
};

const releasePortraitSlot = (state: PortraitScopeState) => {
  while (state.waiters.length > 0) {
    const next = state.waiters.shift()!;
    if (state.controller.signal.aborted) {
      next(false);
    } else {
      next(true);
      return;
    }
  }
  state.activeCount = Math.max(0, state.activeCount - 1);
};

// Dispatches cast portraits with bounded per-scope concurrency so concurrent calls
// (e.g., single-card retries during a batch) share slots and leaving aborts late writes.
export async function runPortraitQueue<T, R>(
  scope: PortraitQueueScope,
  items: T[],
  generate: (item: T, signal: AbortSignal) => Promise<R>,
  accept: (item: T, result: R) => void,
  options?: {
    concurrency?: number;
    getId?: (item: T, index: number) => string;
    onItemQueue?: (item: T) => void;
    onItemStart?: (item: T) => void;
    onItemError?: (item: T, error: unknown) => void;
    onItemFinally?: (item: T) => void;
  },
): Promise<PortraitQueueResult<T>> {
  if (!items.length) return { aborted: false, attempted: 0, succeeded: [], failures: [] };
  const requestedLimit = options?.concurrency !== undefined
    ? Math.max(1, Math.floor(options.concurrency))
    : undefined;
  let state = scope.state;
  if (!state || scope.current !== state.controller || state.controller.signal.aborted) {
    const controller = new AbortController();
    const inFlight = new Set<string>();
    state = {
      controller,
      inFlight,
      limit: requestedLimit ?? DEFAULT_PORTRAIT_CONCURRENCY,
      activeCount: 0,
      waiters: [],
    };
    scope.current = controller;
    scope.inFlight = inFlight;
    scope.state = state;
  } else if (requestedLimit !== undefined && requestedLimit < state.limit) {
    state.limit = requestedLimit;
  }
  const activeState = state;
  const { controller, inFlight } = activeState;
  const { signal } = controller;
  const resolveId = options?.getId ?? ((item: T, index: number) => {
    if (item && typeof item === 'object' && 'id' in item && typeof (item as { id?: unknown }).id === 'string') {
      return (item as { id: string }).id;
    }
    return `${typeof item}:${String(item)}:${index}`;
  });
  const pending: Array<{ item: T; key: string }> = [];
  for (const [index, item] of items.entries()) {
    const key = resolveId(item, index);
    if (inFlight.has(key)) continue;
    inFlight.add(key);
    pending.push({ item, key });
  }
  if (!pending.length) return { aborted: false, attempted: 0, succeeded: [], failures: [] };
  for (const { item } of pending) options?.onItemQueue?.(item);

  const workerCount = Math.min(activeState.limit, pending.length);
  const succeeded: T[] = [];
  const failures: PortraitFailure<T>[] = [];
  let cursor = 0;

  const worker = async () => {
    while (!signal.aborted) {
      const next = pending[cursor++];
      if (!next) break;
      const { item, key } = next;
      const acquired = activeState.activeCount < activeState.limit
        ? ((activeState.activeCount += 1), true)
        : await acquirePortraitSlot(activeState, activeState.limit);
      if (!acquired || signal.aborted) {
        if (acquired) releasePortraitSlot(activeState);
        inFlight.delete(key);
        break;
      }
      options?.onItemStart?.(item);
      try {
        const result = await generate(item, signal);
        if (!signal.aborted) {
          accept(item, result);
          succeeded.push(item);
        }
      } catch (error) {
        if (!signal.aborted) {
          options?.onItemError?.(item, error);
          failures.push({ item, error });
        }
      } finally {
        releasePortraitSlot(activeState);
        inFlight.delete(key);
        if (!signal.aborted) options?.onItemFinally?.(item);
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    if (signal.aborted) return { aborted: true, attempted: pending.length, succeeded: [], failures: [] };
    return { aborted: false, attempted: pending.length, succeeded, failures };
  } finally {
    if (signal.aborted) {
      for (const { key } of pending) inFlight.delete(key);
    }
    if (inFlight.size === 0 && scope.state === activeState) {
      scope.current = null;
      scope.inFlight = undefined;
      scope.state = null;
    }
  }
}

export interface DraftIdentifiable {
  analysisId: string;
  runId?: string;
}

export interface DraftSaveQueueOptions<TDraft extends DraftIdentifiable> {
  debounceMs?: number;
  save: (analysisId: string, draft: TDraft) => Promise<TDraft>;
  onSaved?: (savedDraft: TDraft, sentSnapshot: TDraft) => void;
  onError?: (error: unknown, failedSnapshot: TDraft) => void;
}

export function draftScopeKey(draft: DraftIdentifiable | null | undefined): string | null {
  if (!draft?.analysisId) return null;
  return `${draft.analysisId}::${draft.runId ?? 'run-default'}`;
}

export function isDraftValidationError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 400 || error.status === 422);
}

type DrainOutcome = { ok: true; wrote: boolean } | { ok: false; error: unknown };

interface ScopeBucket<TDraft> {
  scope: string;
  generation: number;
  saved: TDraft | null;
  latest: TDraft | null;
  rejectedSnapshot: TDraft | null;
  rejectedError: unknown;
  timer: ReturnType<typeof setTimeout> | null;
  drain: Promise<DrainOutcome> | null;
  drainGen: number;
}

export interface AdoptedDraftResult<TDraft> {
  draft: TDraft | null;
  rejectedError?: unknown;
}

export interface FlushDraftSaveOptions {
  all?: boolean;
  analysisId?: string;
  runId?: string;
  scope?: string | null;
  ignoreValidationErrors?: boolean;
}

// Serializes draft saves per (analysisId, runId), coalescing concurrent updates,
// chaining across generations on adopt(), and keeping 4xx validation rejections
// scoped to their own run so other runs remain accessible and rejected drafts can be fixed.
export function createDraftSaveQueue<TDraft extends DraftIdentifiable>(
  options: DraftSaveQueueOptions<TDraft>,
) {
  const debounceMs = options.debounceMs ?? 800;
  const buckets = new Map<string, ScopeBucket<TDraft>>();
  let activeScope: string | null = null;
  let disposed = false;

  const getBucket = (scope: string): ScopeBucket<TDraft> => {
    let bucket = buckets.get(scope);
    if (!bucket) {
      bucket = {
        scope, generation: 0, saved: null, latest: null,
        rejectedSnapshot: null, rejectedError: undefined,
        timer: null, drain: null, drainGen: -1,
      };
      buckets.set(scope, bucket);
    }
    return bucket;
  };

  const clearBucketTimer = (bucket: ScopeBucket<TDraft>) => {
    if (bucket.timer !== null) {
      clearTimeout(bucket.timer);
      bucket.timer = null;
    }
  };

  const runBucketDrain = (bucket: ScopeBucket<TDraft>, targetGen: number): Promise<DrainOutcome> => {
    if (bucket.drain && bucket.drainGen === targetGen) return bucket.drain;
    const prior = bucket.drain;
    const task = (async (): Promise<DrainOutcome> => {
      if (prior) await prior;
      let wrote = false;
      while (!disposed && bucket.generation === targetGen && bucket.latest && bucket.latest !== bucket.saved) {
        const snapshot = bucket.latest;
        if (draftScopeKey(snapshot) !== bucket.scope) break;
        if (snapshot === bucket.rejectedSnapshot) return { ok: false, error: bucket.rejectedError };
        try {
          const persisted = await options.save(snapshot.analysisId, snapshot);
          if (disposed || bucket.generation !== targetGen) return { ok: true, wrote: false };
          bucket.saved = snapshot;
          bucket.rejectedSnapshot = null;
          bucket.rejectedError = undefined;
          wrote = true;
          if (activeScope === bucket.scope) {
            options.onSaved?.(persisted, snapshot);
          }
        } catch (error) {
          if (disposed || bucket.generation !== targetGen) return { ok: true, wrote: false };
          if (bucket.latest && bucket.latest !== snapshot) continue;
          if (isDraftValidationError(error)) {
            bucket.rejectedSnapshot = snapshot;
            bucket.rejectedError = error;
          }
          if (activeScope === bucket.scope) {
            options.onError?.(error, snapshot);
          }
          return { ok: false, error };
        }
      }
      return { ok: true, wrote };
    })();
    const tracked = task.finally(() => {
      if (bucket.drain === tracked) {
        bucket.drain = null;
        bucket.drainGen = -1;
      }
    });
    bucket.drain = tracked;
    bucket.drainGen = targetGen;
    return tracked;
  };

  const flushBucket = async (bucket: ScopeBucket<TDraft>, ignoreValidationErrors: boolean): Promise<boolean> => {
    clearBucketTimer(bucket);
    const targetGen = bucket.generation;
    let wrote = false;
    if (bucket.drain) {
      const priorGen = bucket.drainGen;
      const res = await bucket.drain;
      if (priorGen === targetGen) {
        if (!res.ok) {
          if (ignoreValidationErrors && isDraftValidationError(res.error)) return false;
          throw res.error;
        }
        wrote = res.wrote;
      }
    }
    if (!bucket.latest || bucket.generation !== targetGen || bucket.latest === bucket.saved) return wrote;
    if (bucket.latest === bucket.rejectedSnapshot) {
      if (ignoreValidationErrors) return wrote;
      throw bucket.rejectedError;
    }
    const res = await runBucketDrain(bucket, targetGen);
    if (!res.ok) {
      if (ignoreValidationErrors && isDraftValidationError(res.error)) return wrote;
      throw res.error;
    }
    return res.wrote || wrote;
  };

  return {
    adopt(next: TDraft | null, opts?: { preserveRejected?: boolean }): AdoptedDraftResult<TDraft> {
      const prevScope = activeScope;
      const nextScope = draftScopeKey(next);
      if (prevScope && prevScope !== nextScope) {
        const prevBucket = buckets.get(prevScope);
        if (prevBucket) {
          clearBucketTimer(prevBucket);
          if (prevBucket.latest && prevBucket.latest !== prevBucket.saved &&
              prevBucket.latest !== prevBucket.rejectedSnapshot) {
            void runBucketDrain(prevBucket, prevBucket.generation);
          }
        }
      }
      activeScope = nextScope;
      if (!nextScope || !next) return { draft: next };
      const bucket = getBucket(nextScope);
      clearBucketTimer(bucket);
      bucket.generation += 1;
      bucket.saved = next;
      if (opts?.preserveRejected && bucket.rejectedSnapshot && bucket.latest === bucket.rejectedSnapshot) {
        return { draft: bucket.latest, rejectedError: bucket.rejectedError };
      }
      bucket.latest = next;
      bucket.rejectedSnapshot = null;
      bucket.rejectedError = undefined;
      return { draft: next };
    },
    current(scope?: string | null): TDraft | null {
      const key = scope === undefined ? activeScope : scope;
      return key ? (buckets.get(key)?.latest ?? null) : null;
    },
    getRejected(scope?: string | null): { draft: TDraft; error: unknown } | null {
      const key = scope === undefined ? activeScope : scope;
      if (!key) return null;
      const bucket = buckets.get(key);
      if (!bucket?.rejectedSnapshot || bucket.latest !== bucket.rejectedSnapshot) return null;
      return { draft: bucket.rejectedSnapshot, error: bucket.rejectedError };
    },
    isDirty(scope?: string | null): boolean {
      const key = scope === undefined ? activeScope : scope;
      if (!key) return false;
      const bucket = buckets.get(key);
      return Boolean(bucket?.latest && bucket.latest !== bucket.saved);
    },
    enqueueDraftSave(next: TDraft, opts?: { immediate?: boolean; background?: boolean }) {
      const scope = draftScopeKey(next);
      if (!scope || disposed) return;
      if (!opts?.background) activeScope = scope;
      const bucket = getBucket(scope);
      bucket.latest = next;
      if (next !== bucket.rejectedSnapshot) {
        bucket.rejectedSnapshot = null;
        bucket.rejectedError = undefined;
      }
      clearBucketTimer(bucket);
      if (bucket.latest === bucket.saved) return;
      const capturedGen = bucket.generation;
      if (opts?.immediate) {
        void runBucketDrain(bucket, capturedGen);
        return;
      }
      bucket.timer = setTimeout(() => {
        bucket.timer = null;
        if (disposed || bucket.generation !== capturedGen) return;
        void runBucketDrain(bucket, capturedGen);
      }, debounceMs);
    },
    async flushDraftSave(opts?: FlushDraftSaveOptions): Promise<boolean> {
      const explicitScope = opts?.scope ?? (opts?.analysisId && opts?.runId
        ? draftScopeKey({ analysisId: opts.analysisId, runId: opts.runId })
        : null);
      const targetAnalysis = explicitScope ? undefined : opts?.analysisId;
      const ignoreValidationErrors = Boolean(opts?.ignoreValidationErrors);
      const matchesTarget = (b: ScopeBucket<TDraft>) => Boolean(
        (explicitScope && b.scope === explicitScope) ||
        (targetAnalysis && b.scope.startsWith(`${targetAnalysis}::`)),
      );
      const shouldAwait = (b: ScopeBucket<TDraft>) => {
        if (opts?.all) return true;
        if (explicitScope || targetAnalysis) return matchesTarget(b);
        return b.scope === activeScope || activeScope === null;
      };
      const awaited: ScopeBucket<TDraft>[] = [];
      for (const b of buckets.values()) {
        const dirty = b.latest !== null && b.latest !== b.saved;
        if (!b.timer && !b.drain && !dirty) continue;
        if (shouldAwait(b)) {
          awaited.push(b);
        } else if (dirty && !b.drain && b.latest !== b.rejectedSnapshot) {
          clearBucketTimer(b);
          void runBucketDrain(b, b.generation);
        }
      }
      if (!awaited.length) return false;
      const results = await Promise.allSettled(awaited.map((b) => flushBucket(b, ignoreValidationErrors)));
      let wrote = false;
      let firstError: unknown;
      let failed = false;
      for (const res of results) {
        if (res.status === 'fulfilled') {
          if (res.value) wrote = true;
        } else if (!failed) {
          failed = true;
          firstError = res.reason;
        }
      }
      if (failed) throw firstError;
      return wrote;
    },
    dispose() {
      disposed = true;
      for (const bucket of buckets.values()) clearBucketTimer(bucket);
      buckets.clear();
      activeScope = null;
    },
  };
}

export interface ScopedSessionGuard<TDraft extends DraftIdentifiable> {
  getEpoch: () => number;
  getAnalysisId: () => string | null;
  getDraft: () => TDraft | null;
  flushScope: (scope: string) => Promise<void>;
}

export interface ScopedActionResult<T> {
  status: 'completed' | 'aborted' | 'flush_failed' | 'failed';
  value?: T;
  error?: unknown;
  stale: boolean;
}

// Keeps build, replan, duplicate, and stage-sync bound to the originating session
// across both the initial draft flush and the async RPC response.
export async function runScopedDraftAction<TDraft extends DraftIdentifiable, T>(
  guard: ScopedSessionGuard<TDraft>,
  origin: { analysisId: string; draft: TDraft },
  run: (latestDraft: TDraft, originAnalysisId: string, isStillCurrent: () => boolean) => Promise<T>,
  onAfterRun?: (value: T, latestDraft: TDraft, originAnalysisId: string) => void,
): Promise<ScopedActionResult<T>> {
  const expectedScope = draftScopeKey(origin.draft);
  if (!expectedScope) return { status: 'aborted', stale: true };
  const reqEpoch = guard.getEpoch();
  const isOriginActive = () =>
    guard.getEpoch() === reqEpoch &&
    guard.getAnalysisId() === origin.analysisId &&
    draftScopeKey(guard.getDraft()) === expectedScope;
  try {
    await guard.flushScope(expectedScope);
  } catch (error) {
    return { status: 'flush_failed', error, stale: !isOriginActive() };
  }
  if (!isOriginActive()) return { status: 'aborted', stale: true };
  const latestDraft = guard.getDraft();
  if (!latestDraft || draftScopeKey(latestDraft) !== expectedScope) {
    return { status: 'aborted', stale: true };
  }
  try {
    const value = await run(latestDraft, origin.analysisId, isOriginActive);
    onAfterRun?.(value, latestDraft, origin.analysisId);
    if (!isOriginActive()) return { status: 'aborted', value, stale: true };
    return { status: 'completed', value, stale: false };
  } catch (error) {
    return { status: 'failed', error, stale: !isOriginActive() };
  }
}

export function isPortraitModelDrifted(
  character: Pick<AdaptedCharacterSpec, 'photoUrl' | 'libraryItemId' | 'portraitModel' | 'portraitProviderId'>,
  selectedModel?: { id: string; providerId?: string } | null,
): boolean {
  if (!selectedModel || (!character.photoUrl && !character.libraryItemId)) return false;
  // Manually uploaded and library-bound portraits intentionally clear portraitModel.
  if (!character.portraitModel) return false;
  return character.portraitModel !== selectedModel.id ||
    (Boolean(character.portraitProviderId || selectedModel.providerId) &&
      character.portraitProviderId !== selectedModel.providerId);
}

export function modelRecastTargets(
  characters: AdaptedCharacterSpec[],
  selectedModel?: { id: string; providerId?: string } | null,
): AdaptedCharacterSpec[] {
  if (!selectedModel || !characters.length) return [];
  if (characters.some((c) => !c.photoUrl && !c.libraryItemId)) return [];
  return characters.filter((c) => isPortraitModelDrifted(c, selectedModel));
}

export function shouldEnableModelRecast(
  characters: AdaptedCharacterSpec[],
  selectedModel?: { id: string; providerId?: string } | null,
): boolean {
  return modelRecastTargets(characters, selectedModel).length > 0;
}

export interface ImageModelChoice {
  imageModel: string;
  imageProviderId?: string;
}

export function hasPendingImageModelChange(
  canvasProd: Pick<AdaptProductionConfig, 'imageModel' | 'imageProviderId'>,
  pending?: { imageModel?: string; imageProviderId?: string } | null,
): boolean {
  if (!pending?.imageModel) return false;
  return canvasProd.imageModel !== pending.imageModel ||
    (pending.imageProviderId !== undefined && canvasProd.imageProviderId !== pending.imageProviderId);
}

export function reconcileStageSettings(
  incoming: AdaptProductionConfig,
  source: 'init' | 'user' | 'sync' | undefined,
  draft?: Pick<AdaptDraft, 'imageModel' | 'imageProviderId'> | null,
): AdaptProductionConfig {
  if (source !== 'init' || !draft?.imageModel) return incoming;
  if (!hasPendingImageModelChange(incoming, draft)) return incoming;
  return {
    ...incoming,
    imageModel: draft.imageModel,
    imageProviderId: draft.imageProviderId !== undefined
      ? draft.imageProviderId
      : (incoming.imageModel === draft.imageModel ? incoming.imageProviderId : undefined),
  };
}

export function isActiveCanvasJob(
  job: { projectId: string; canvasId?: string; status: string },
  projectId: string,
  canvasId: string,
): boolean {
  return job.projectId === projectId &&
    (!job.canvasId || job.canvasId === canvasId) &&
    (job.status === 'running' || job.status === 'queued');
}

export type SyncPendingImageResult =
  | { status: 'stale' }
  | { status: 'unchanged' | 'busy' | 'synced'; canvas: CanvasDocument; production: AdaptProductionConfig };

export function pendingImageSyncKey(
  workflow: Pick<AdaptWorkflowResult, 'projectId' | 'canvasId'>,
  pending?: { imageModel?: string; imageProviderId?: string } | null,
): string | null {
  if (!pending?.imageModel) return null;
  return `${workflow.projectId}:${workflow.canvasId}:${pending.imageProviderId ?? ''}::${pending.imageModel}`;
}

export function resolveDisplayedStageSettings(params: {
  canvasSettings: AdaptProductionConfig;
  hasCanvas: boolean;
  pending?: { imageModel?: string; imageProviderId?: string } | null;
  syncKey: string | null;
  failedKey: string | null;
}): AdaptProductionConfig {
  const { canvasSettings, hasCanvas, pending, syncKey, failedKey } = params;
  if (!hasCanvas || !pending?.imageModel || !syncKey || failedKey === syncKey) return canvasSettings;
  if (!hasPendingImageModelChange(canvasSettings, pending)) return canvasSettings;
  return { ...canvasSettings, imageModel: pending.imageModel, imageProviderId: pending.imageProviderId };
}

export async function syncPendingImageChoiceToCanvas(
  pending: { imageModel?: string; imageProviderId?: string } | null | undefined,
  workflow: AdaptWorkflowResult,
  videoModels: ModelDescriptor[],
  voiceoverLabel: string,
  deps: {
    getCanvas: () => Promise<CanvasDocument>;
    listJobs: () => Promise<Array<{ projectId: string; canvasId?: string; status: string }>>;
    saveCanvas: (doc: CanvasDocument) => Promise<CanvasDocument>;
    isStillCurrent?: () => boolean;
  },
): Promise<SyncPendingImageResult> {
  if (deps.isStillCurrent && !deps.isStillCurrent()) return { status: 'stale' };
  const [latest, jobs] = await Promise.all([deps.getCanvas(), deps.listJobs()]);
  if (deps.isStillCurrent && !deps.isStillCurrent()) return { status: 'stale' };
  const prev = readProduction(latest.nodes);
  if (!hasPendingImageModelChange(prev, pending)) {
    return { status: 'unchanged', canvas: latest, production: prev };
  }
  const hasRunningNode = latest.nodes.some((n) => n.data.status === 'running' || n.data.status === 'queued');
  const hasActiveJob = jobs.some((j) => isActiveCanvasJob(j, workflow.projectId, workflow.canvasId));
  if (hasRunningNode || hasActiveJob) {
    return { status: 'busy', canvas: latest, production: prev };
  }
  const merged: AdaptProductionConfig = {
    ...prev,
    imageModel: pending!.imageModel!,
    imageProviderId: pending!.imageProviderId,
  };
  configureProduction(
    latest,
    workflow,
    merged,
    videoModels.find((m) => m.id === prev.videoModel),
    voiceoverLabel,
  );
  if (deps.isStillCurrent && !deps.isStillCurrent()) return { status: 'stale' };
  const saved = await deps.saveCanvas(latest);
  if (deps.isStillCurrent && !deps.isStillCurrent()) return { status: 'stale' };
  return { status: 'synced', canvas: saved, production: merged };
}

export function resolveSessionPreferences(
  draft: AdaptDraft | null,
  wf: AdaptWorkflowResult | null,
): AdaptProductionConfig | null {
  const latestImgModel = draft?.imageModel || wf?.imageModel;
  const latestImgProvider = draft?.imageModel ? draft.imageProviderId : (wf?.imageProviderId ?? draft?.imageProviderId);
  if (!wf?.videoModel || !latestImgModel || !wf.audioModel) return null;
  return {
    videoModelMode: wf.videoModelMode,
    ...(latestImgProvider ? { imageProviderId: latestImgProvider } : {}),
    imageModel: latestImgModel,
    videoModel: wf.videoModel,
    audioModel: wf.audioModel,
    audioSyncMode: wf.audioSyncMode ?? 'tts',
    burnSubtitles: wf.burnSubtitles ?? false,
    directVideo: wf.directVideo,
    autoFilmReview: wf.autoFilmReview,
    autoRetake: wf.autoRetake,
  };
}

export function syncDraftAfterBuild(latestDraft: AdaptDraft, result: AdaptWorkflowResult): AdaptDraft {
  return {
    ...latestDraft,
    ...(result.runId ? { runId: result.runId } : {}),
    adaptedTitle: result.adaptedTitle,
    ...(result.imageModel ? { imageModel: result.imageModel } : {}),
    ...(result.imageProviderId ? { imageProviderId: result.imageProviderId } : {}),
    ...(result.videoModelMode ? { videoModelMode: result.videoModelMode } : {}),
    ...(result.videoModel ? { recommendedVideoModel: result.videoModel } : {}),
    characters: result.characters,
  };
}

export function mergeStageSettingsToWorkflow(
  workflow: AdaptWorkflowResult,
  next: AdaptProductionConfig,
): AdaptWorkflowResult {
  return {
    ...workflow,
    imageProviderId: next.imageProviderId,
    imageModel: next.imageModel,
    videoModel: next.videoModel,
    videoModelMode: next.videoModelMode,
    audioModel: next.audioModel,
    audioSyncMode: next.audioSyncMode,
    burnSubtitles: next.burnSubtitles,
    directVideo: next.directVideo,
    autoFilmReview: next.autoFilmReview,
    autoRetake: next.autoRetake,
  };
}

export function buildWorkflowRequest(params: {
  analysisId: string;
  locale: string;
  draft: AdaptDraft;
  production: AdaptProductionConfig;
  customDirection?: string;
}) {
  const { analysisId, locale, draft, production, customDirection } = params;
  return {
    analysisId,
    locale,
    runId: draft.runId,
    suggestionId: draft.suggestionId,
    customDirection,
    targetStyle: draft.visualStyle,
    shotCount: draft.shots.length,
    aspectRatio: draft.aspectRatio,
    directVideo: production.directVideo,
    autoFilmReview: Boolean(production.autoFilmReview),
    autoRetake: Boolean(production.autoFilmReview && production.autoRetake),
    audioSyncMode: production.audioSyncMode,
    burnSubtitles: production.burnSubtitles,
    imageProviderId: production.imageProviderId,
    imageModel: production.imageModel || undefined,
    audioModel: production.audioModel || undefined,
    videoModel: production.videoModel || undefined,
    videoModelMode: production.videoModelMode,
    draft,
  };
}

export function applyStageSettingsUpdate(params: {
  stageScope: string | null;
  liveScope: string | null;
  stageDraft: AdaptDraft | null;
  liveDraft: AdaptDraft | null;
  next: AdaptProductionConfig;
  source?: 'init' | 'user' | 'sync';
  currentSaved: (scope: string | null) => AdaptDraft | null;
  enqueueBackground: (draft: AdaptDraft) => void;
  setPreferences: (next: AdaptProductionConfig) => void;
  updateWorkflow: (updater: (prev: AdaptWorkflowResult | null) => AdaptWorkflowResult | null) => void;
  mutateDraft: (updater: (prev: AdaptDraft) => AdaptDraft) => void;
}) {
  const { stageScope, liveScope, stageDraft, liveDraft, next, source } = params;
  if (!stageScope || liveScope !== stageScope) {
    const bgBase = params.currentSaved(stageScope) ?? stageDraft;
    if (source === 'user' && bgBase && draftScopeKey(bgBase) === stageScope &&
        (bgBase.imageModel !== next.imageModel || bgBase.imageProviderId !== next.imageProviderId)) {
      params.enqueueBackground({ ...bgBase, imageModel: next.imageModel, imageProviderId: next.imageProviderId });
    }
    return;
  }
  params.setPreferences(reconcileStageSettings(next, source, liveDraft));
  if (source === 'sync' || source === 'user') {
    params.updateWorkflow((w) => (w ? mergeStageSettingsToWorkflow(w, next) : w));
  }
  if (source !== 'user') return;
  params.mutateDraft((prev) => (
    prev.imageModel === next.imageModel && prev.imageProviderId === next.imageProviderId
      ? prev : { ...prev, imageModel: next.imageModel, imageProviderId: next.imageProviderId }
  ));
}
