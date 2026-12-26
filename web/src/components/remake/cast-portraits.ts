import type { AdaptDraft, AdaptProductionConfig, AdaptWorkflowResult, AdaptedCharacterSpec } from '../../../../shared/remake-types.ts';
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

export interface PortraitQueueScope {
  current: AbortController | null;
  inFlight?: Set<string>;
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
  scope.current?.abort();
  scope.current = null;
  scope.inFlight = undefined;
}

// Dispatches cast portraits with bounded concurrency so cards settle independently
// without bursting rate limits; leaving the draft aborts queued work and late writes.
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
  if (!scope.current || scope.current.signal.aborted) {
    scope.current = new AbortController();
    scope.inFlight = new Set<string>();
  }
  const controller = scope.current;
  const { signal } = controller;
  const inFlight = (scope.inFlight ??= new Set<string>());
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

  const limit = Math.max(1, Math.floor(options?.concurrency ?? DEFAULT_PORTRAIT_CONCURRENCY));
  const workerCount = Math.min(limit, pending.length);
  const succeeded: T[] = [];
  const failures: PortraitFailure<T>[] = [];
  let cursor = 0;

  const worker = async () => {
    while (!signal.aborted) {
      const next = pending[cursor++];
      if (!next) break;
      const { item, key } = next;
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
    if (inFlight.size === 0 && scope.current === controller) {
      scope.current = null;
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

type DrainOutcome = { ok: true; wrote: boolean } | { ok: false; error: unknown };

interface ScopeBucket<TDraft> {
  scope: string;
  generation: number;
  saved: TDraft | null;
  latest: TDraft | null;
  timer: ReturnType<typeof setTimeout> | null;
  drain: Promise<DrainOutcome> | null;
  drainGen: number;
}

// Serializes draft saves per (analysisId, runId), coalescing concurrent portrait and model updates
// onto the latest in-memory draft and marking clean only after HTTP persistence succeeds.
// Switching away or adopting null drains queued dirty snapshots of the previous scope in background.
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
      bucket = { scope, generation: 0, saved: null, latest: null, timer: null, drain: null, drainGen: -1 };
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
    const task = (async (): Promise<DrainOutcome> => {
      let wrote = false;
      while (!disposed && bucket.generation === targetGen && bucket.latest && bucket.latest !== bucket.saved) {
        const snapshot = bucket.latest;
        if (draftScopeKey(snapshot) !== bucket.scope) break;
        try {
          const persisted = await options.save(snapshot.analysisId, snapshot);
          if (disposed || bucket.generation !== targetGen) return { ok: true, wrote: false };
          bucket.saved = snapshot;
          wrote = true;
          if (activeScope === bucket.scope) {
            options.onSaved?.(persisted, snapshot);
          }
        } catch (error) {
          if (!disposed && bucket.generation === targetGen && activeScope === bucket.scope) {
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

  const flushBucket = async (bucket: ScopeBucket<TDraft>): Promise<boolean> => {
    clearBucketTimer(bucket);
    if (!bucket.latest) return false;
    const targetGen = bucket.generation;
    let wrote = false;
    if (bucket.drain && bucket.drainGen === targetGen) {
      const res = await bucket.drain;
      if (!res.ok) throw res.error;
      wrote = res.wrote;
    }
    if (bucket.generation === targetGen && bucket.latest && bucket.latest !== bucket.saved) {
      const res = await runBucketDrain(bucket, targetGen);
      if (!res.ok) throw res.error;
      wrote = res.wrote || wrote;
    }
    return wrote;
  };

  return {
    adopt(next: TDraft | null) {
      const prevScope = activeScope;
      const nextScope = draftScopeKey(next);
      if (prevScope && prevScope !== nextScope) {
        const prevBucket = buckets.get(prevScope);
        if (prevBucket) {
          clearBucketTimer(prevBucket);
          if (prevBucket.latest && prevBucket.latest !== prevBucket.saved) {
            void runBucketDrain(prevBucket, prevBucket.generation);
          }
        }
      }
      activeScope = nextScope;
      if (!nextScope) return;
      const bucket = getBucket(nextScope);
      clearBucketTimer(bucket);
      bucket.generation += 1;
      bucket.saved = next;
      bucket.latest = next;
    },
    current(scope?: string | null): TDraft | null {
      const key = scope === undefined ? activeScope : scope;
      return key ? (buckets.get(key)?.latest ?? null) : null;
    },
    isDirty(): boolean {
      if (!activeScope) return false;
      const bucket = buckets.get(activeScope);
      return Boolean(bucket?.latest && bucket.latest !== bucket.saved);
    },
    enqueueDraftSave(next: TDraft, opts?: { immediate?: boolean; background?: boolean }) {
      const scope = draftScopeKey(next);
      if (!scope || disposed) return;
      if (!opts?.background) activeScope = scope;
      const bucket = getBucket(scope);
      bucket.latest = next;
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
    async flushDraftSave(opts?: { all?: boolean; analysisId?: string }): Promise<boolean> {
      const targetAnalysis = opts?.analysisId;
      const matchesTarget = (b: ScopeBucket<TDraft>) => Boolean(targetAnalysis && b.scope.startsWith(`${targetAnalysis}::`));
      const shouldAwait = (b: ScopeBucket<TDraft>) =>
        Boolean(opts?.all) || b.scope === activeScope || matchesTarget(b) || (activeScope === null && !targetAnalysis);
      const awaited: ScopeBucket<TDraft>[] = [];
      for (const b of buckets.values()) {
        const dirty = b.latest !== null && b.latest !== b.saved;
        if (!b.timer && !b.drain && !dirty) continue;
        if (shouldAwait(b)) {
          awaited.push(b);
        } else if (dirty && !b.drain) {
          clearBucketTimer(b);
          void runBucketDrain(b, b.generation);
        }
      }
      if (!awaited.length) return false;
      const results = await Promise.allSettled(awaited.map((b) => flushBucket(b)));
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

export function shouldEnableModelRecast(
  characters: AdaptedCharacterSpec[],
  selectedModel?: { id: string; providerId?: string } | null,
): boolean {
  if (!selectedModel || !characters.length) return false;
  if (characters.some((c) => !c.photoUrl && !c.libraryItemId)) return false;
  return characters.some((c) =>
    c.portraitModel !== selectedModel.id ||
    (Boolean(c.portraitProviderId || selectedModel.providerId) && c.portraitProviderId !== selectedModel.providerId),
  );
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
