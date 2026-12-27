import type { AdaptDraft, AdaptProductionConfig, AdaptWorkflowResult } from '../../../../shared/remake-types.ts';
import type { CanvasDocument, ModelDescriptor } from '../../../../shared/types.ts';
import { configureProduction, readProduction } from '../../../../shared/adapt-production.ts';
import { draftScopeKey } from './cast-portraits.ts';

export interface ImageModelChoice {
  imageModel: string;
  imageProviderId?: string;
  imageChoiceUpdatedAt?: number;
}

export const STAGE_NON_IMAGE_FIELDS = [
  'videoModel',
  'videoModelMode',
  'audioModel',
  'audioSyncMode',
  'burnSubtitles',
  'directVideo',
  'autoFilmReview',
  'autoRetake',
] as const;

export type StageNonImageField = (typeof STAGE_NON_IMAGE_FIELDS)[number];
export type StageFieldVersions = Partial<Record<StageNonImageField, number>>;

export interface StageSettingsVersionTracker {
  snapshot: (scope: string | null) => StageFieldVersions;
  markEdited: (scope: string | null, prev: AdaptProductionConfig | null, next: AdaptProductionConfig) => void;
  reset: (scope: string | null) => void;
}

const sameNonImageField = (
  field: StageNonImageField,
  a: Partial<AdaptProductionConfig>,
  b: Partial<AdaptProductionConfig>,
): boolean => {
  if (field === 'directVideo' || field === 'autoFilmReview' || field === 'autoRetake' || field === 'burnSubtitles') {
    return Boolean(a[field]) === Boolean(b[field]);
  }
  return a[field] === b[field];
};

const NON_IMAGE_FIELD_GROUPS: ReadonlyArray<readonly StageNonImageField[]> = [
  ['videoModel', 'videoModelMode', 'audioSyncMode', 'directVideo'],
  ['autoFilmReview', 'autoRetake'],
  ['audioModel'],
  ['burnSubtitles'],
];

export function createStageSettingsVersionTracker(): StageSettingsVersionTracker {
  const scopes = new Map<string, StageFieldVersions>();
  return {
    snapshot(scope) {
      if (!scope) return {};
      return { ...scopes.get(scope) };
    },
    markEdited(scope, prev, next) {
      if (!scope) return;
      const current = scopes.get(scope) ?? {};
      let touched = false;
      for (const group of NON_IMAGE_FIELD_GROUPS) {
        if (!group.some((field) => !prev || !sameNonImageField(field, prev, next))) continue;
        for (const field of group) current[field] = (current[field] ?? 0) + 1;
        touched = true;
      }
      if (touched) scopes.set(scope, current);
    },
    reset(scope) {
      if (scope) scopes.delete(scope);
    },
  };
}

export function nextImageChoiceTimestamp(...timestamps: Array<number | undefined>): number {
  let next = Date.now();
  for (const ts of timestamps) {
    if (typeof ts === 'number' && Number.isFinite(ts) && ts >= next) {
      next = Math.floor(ts) + 1;
    }
  }
  return next;
}

export function pendingDraftImageChoice(
  draft?: Pick<AdaptDraft, 'imageModel' | 'imageProviderId' | 'imageChoicePendingSync' | 'imageChoiceUpdatedAt'> | null,
  canvasProd?: { imageChoiceUpdatedAt?: number } | null,
): ImageModelChoice | null {
  if (!draft?.imageModel || draft.imageChoicePendingSync !== true) return null;
  if (
    canvasProd?.imageChoiceUpdatedAt !== undefined &&
    canvasProd.imageChoiceUpdatedAt >= (draft.imageChoiceUpdatedAt ?? 0)
  ) {
    return null;
  }
  return {
    imageModel: draft.imageModel,
    imageProviderId: draft.imageProviderId,
    ...(draft.imageChoiceUpdatedAt !== undefined ? { imageChoiceUpdatedAt: draft.imageChoiceUpdatedAt } : {}),
  };
}

export function applyCastingImageChoice(
  prev: AdaptDraft,
  choice: ImageModelChoice,
  hasWorkflow: boolean,
): AdaptDraft {
  const sameChoice = prev.imageModel === choice.imageModel &&
    prev.imageProviderId === choice.imageProviderId &&
    (!hasWorkflow || (
      prev.imageChoicePendingSync === true &&
      (choice.imageChoiceUpdatedAt === undefined || prev.imageChoiceUpdatedAt === choice.imageChoiceUpdatedAt)
    ));
  if (sameChoice) return prev;
  const imageChoiceUpdatedAt = choice.imageChoiceUpdatedAt ?? nextImageChoiceTimestamp(prev.imageChoiceUpdatedAt);
  const { imageChoicePendingSync: _prevPending, ...rest } = prev;
  return {
    ...rest,
    imageModel: choice.imageModel,
    imageProviderId: choice.imageProviderId,
    imageChoiceUpdatedAt,
    ...(hasWorkflow ? { imageChoicePendingSync: true } : {}),
  };
}

export function clearSyncedPendingImageChoice(
  prev: AdaptDraft,
  synced: Pick<AdaptProductionConfig, 'imageModel' | 'imageProviderId' | 'imageChoiceUpdatedAt'>,
): AdaptDraft {
  if (prev.imageChoicePendingSync !== true) return prev;
  if (prev.imageModel !== synced.imageModel || prev.imageProviderId !== synced.imageProviderId) return prev;
  const { imageChoicePendingSync: _cleared, ...rest } = prev;
  return synced.imageChoiceUpdatedAt !== undefined
    ? { ...rest, imageChoiceUpdatedAt: synced.imageChoiceUpdatedAt }
    : rest;
}

export function applyStageImageToDraft(
  prev: AdaptDraft,
  next: Pick<AdaptProductionConfig, 'imageModel' | 'imageProviderId' | 'imageChoiceUpdatedAt'>,
): AdaptDraft {
  const sameChoice = prev.imageModel === next.imageModel &&
    prev.imageProviderId === next.imageProviderId &&
    prev.imageChoicePendingSync !== true &&
    (next.imageChoiceUpdatedAt === undefined || prev.imageChoiceUpdatedAt === next.imageChoiceUpdatedAt);
  if (sameChoice) return prev;
  const { imageChoicePendingSync: _cleared, ...rest } = prev;
  return {
    ...rest,
    imageModel: next.imageModel,
    imageProviderId: next.imageProviderId,
    ...(next.imageChoiceUpdatedAt !== undefined ? { imageChoiceUpdatedAt: next.imageChoiceUpdatedAt } : {}),
  };
}

export interface StageSettingsUpdateMeta {
  imageChanged?: boolean;
  imageVersion?: number;
  mounted?: boolean;
  previous?: AdaptProductionConfig;
  settingsVersions?: StageFieldVersions;
}

export function hasPendingImageModelChange(
  canvasProd: Pick<AdaptProductionConfig, 'imageModel' | 'imageProviderId' | 'imageChoiceUpdatedAt'>,
  pending?: { imageModel?: string; imageProviderId?: string; imageChoiceUpdatedAt?: number } | null,
): boolean {
  if (!pending?.imageModel) return false;
  if (
    canvasProd.imageChoiceUpdatedAt !== undefined &&
    canvasProd.imageChoiceUpdatedAt >= (pending.imageChoiceUpdatedAt ?? 0)
  ) {
    return false;
  }
  return canvasProd.imageModel !== pending.imageModel ||
    (pending.imageProviderId !== undefined && canvasProd.imageProviderId !== pending.imageProviderId);
}

export function reconcileStageSettings(
  incoming: AdaptProductionConfig,
  source: 'init' | 'user' | 'sync' | undefined,
  draft?: Pick<AdaptDraft, 'imageModel' | 'imageProviderId' | 'imageChoicePendingSync' | 'imageChoiceUpdatedAt'> | null,
  preserveDraftImage = source === 'init',
  imageVersionSuperseded = false,
): AdaptProductionConfig {
  if (!preserveDraftImage || !draft?.imageModel) return incoming;
  const pending = pendingDraftImageChoice(draft, incoming);
  const effective = pending ?? (imageVersionSuperseded ? {
    imageModel: draft.imageModel,
    imageProviderId: draft.imageProviderId,
    ...(draft.imageChoiceUpdatedAt !== undefined ? { imageChoiceUpdatedAt: draft.imageChoiceUpdatedAt } : {}),
  } : null);
  if (!effective) return incoming;
  if (!imageVersionSuperseded && !hasPendingImageModelChange(incoming, effective)) return incoming;
  if (
    imageVersionSuperseded &&
    incoming.imageModel === effective.imageModel &&
    (effective.imageProviderId === undefined || incoming.imageProviderId === effective.imageProviderId)
  ) {
    return incoming;
  }
  return {
    ...incoming,
    imageModel: effective.imageModel,
    imageProviderId: effective.imageProviderId !== undefined
      ? effective.imageProviderId
      : (incoming.imageModel === effective.imageModel ? incoming.imageProviderId : undefined),
    ...(effective.imageChoiceUpdatedAt !== undefined ? { imageChoiceUpdatedAt: effective.imageChoiceUpdatedAt } : {}),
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
  | { status: 'skipped' }
  | { status: 'unchanged' | 'busy' | 'synced'; canvas: CanvasDocument; production: AdaptProductionConfig };

export function pendingImageSyncKey(
  workflow: Pick<AdaptWorkflowResult, 'projectId' | 'canvasId'>,
  pending?: { imageModel?: string; imageProviderId?: string; imageChoiceUpdatedAt?: number } | null,
): string | null {
  if (!pending?.imageModel) return null;
  return `${workflow.projectId}:${workflow.canvasId}:${pending.imageProviderId ?? ''}::${pending.imageModel}:${pending.imageChoiceUpdatedAt ?? ''}`;
}

export function resolveDisplayedStageSettings(params: {
  canvasSettings: AdaptProductionConfig;
  hasCanvas: boolean;
  pending?: { imageModel?: string; imageProviderId?: string; imageChoiceUpdatedAt?: number } | null;
  syncKey: string | null;
  failedKey: string | null;
}): AdaptProductionConfig {
  const { canvasSettings, hasCanvas, pending, syncKey, failedKey } = params;
  if (!hasCanvas || !pending?.imageModel || !syncKey || failedKey === syncKey) return canvasSettings;
  if (!hasPendingImageModelChange(canvasSettings, pending)) return canvasSettings;
  return {
    ...canvasSettings,
    imageModel: pending.imageModel,
    imageProviderId: pending.imageProviderId,
    ...(pending.imageChoiceUpdatedAt !== undefined ? { imageChoiceUpdatedAt: pending.imageChoiceUpdatedAt } : {}),
  };
}

export async function syncPendingImageChoiceToCanvas(
  pending: { imageModel?: string; imageProviderId?: string; imageChoiceUpdatedAt?: number } | null | undefined,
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
  if (!pending?.imageModel) return { status: 'skipped' };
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
    imageModel: pending.imageModel,
    imageProviderId: pending.imageProviderId,
    imageChoiceUpdatedAt: nextImageChoiceTimestamp(prev.imageChoiceUpdatedAt, pending.imageChoiceUpdatedAt),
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

export async function saveStageProductionSettings(params: {
  next: AdaptProductionConfig;
  displayed: AdaptProductionConfig;
  workflow: AdaptWorkflowResult;
  videoModels: ModelDescriptor[];
  voiceoverLabel: string;
  getImageVersion?: () => number | undefined;
  getSettingsVersions?: () => StageFieldVersions | undefined;
  getCanvas: () => Promise<CanvasDocument>;
  saveCanvas: (doc: CanvasDocument) => Promise<CanvasDocument>;
}): Promise<{ saved: CanvasDocument; applied: AdaptProductionConfig; meta: StageSettingsUpdateMeta } | null> {
  const {
    next, displayed, workflow, videoModels, voiceoverLabel,
    getImageVersion, getSettingsVersions, getCanvas, saveCanvas,
  } = params;
  const imageChanged = next.imageModel !== displayed.imageModel || next.imageProviderId !== displayed.imageProviderId;
  const imageVersion = getImageVersion?.();
  const settingsVersions = getSettingsVersions?.();
  const latest = await getCanvas();
  const staleImage = imageVersion !== undefined && getImageVersion?.() !== imageVersion;
  if (imageChanged && staleImage) return null;
  const prev = readProduction(latest.nodes);
  const applied: AdaptProductionConfig = imageChanged
    ? {
      ...next,
      imageChoiceUpdatedAt: nextImageChoiceTimestamp(
        prev.imageChoiceUpdatedAt,
        displayed.imageChoiceUpdatedAt,
        next.imageChoiceUpdatedAt,
      ),
    }
    : {
      ...next,
      imageModel: prev.imageModel,
      imageProviderId: prev.imageProviderId,
      ...(prev.imageChoiceUpdatedAt !== undefined ? { imageChoiceUpdatedAt: prev.imageChoiceUpdatedAt } : {}),
    };
  configureProduction(
    latest,
    workflow,
    applied,
    videoModels.find((m) => m.id === applied.videoModel),
    voiceoverLabel,
  );
  const saved = await saveCanvas(latest);
  return { saved, applied, meta: { imageChanged, imageVersion, previous: displayed, settingsVersions } };
}

export function resolveSessionPreferences(
  draft: AdaptDraft | null,
  wf: AdaptWorkflowResult | null,
): AdaptProductionConfig | null {
  const draftAt = draft?.imageChoiceUpdatedAt;
  const wfAt = wf?.imageChoiceUpdatedAt;
  const preferDraftImage = Boolean(
    draft?.imageModel &&
    (draft.imageChoicePendingSync === true
      ? wfAt === undefined || draftAt === undefined || draftAt >= wfAt
      : wfAt === undefined || (draftAt !== undefined && draftAt >= wfAt)),
  );
  const latestImgModel = preferDraftImage ? draft!.imageModel! : (wf?.imageModel || draft?.imageModel);
  const latestImgProvider = preferDraftImage
    ? draft!.imageProviderId
    : wf?.imageModel
      ? wf.imageProviderId
      : draft?.imageProviderId;
  const latestImgUpdatedAt = preferDraftImage
    ? draft!.imageChoiceUpdatedAt
    : wf?.imageModel
      ? wf.imageChoiceUpdatedAt
      : draft?.imageChoiceUpdatedAt;
  if (!wf?.videoModel || !latestImgModel || !wf.audioModel) return null;
  return {
    videoModelMode: wf.videoModelMode,
    ...(latestImgProvider ? { imageProviderId: latestImgProvider } : {}),
    imageModel: latestImgModel,
    ...(latestImgUpdatedAt !== undefined ? { imageChoiceUpdatedAt: latestImgUpdatedAt } : {}),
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
  const { imageProviderId: prevProvider, imageChoicePendingSync: _cleared, ...rest } = latestDraft;
  return {
    ...rest,
    ...(result.runId ? { runId: result.runId } : {}),
    adaptedTitle: result.adaptedTitle,
    ...(result.imageModel ? { imageModel: result.imageModel } : {}),
    ...(result.imageProviderId
      ? { imageProviderId: result.imageProviderId }
      : !result.imageModel && prevProvider
        ? { imageProviderId: prevProvider }
        : {}),
    ...(result.imageChoiceUpdatedAt !== undefined ? { imageChoiceUpdatedAt: result.imageChoiceUpdatedAt } : {}),
    ...(result.videoModelMode ? { videoModelMode: result.videoModelMode } : {}),
    ...(result.videoModel ? { recommendedVideoModel: result.videoModel } : {}),
    characters: result.characters,
  };
}

export function mergeStageSettingsToWorkflow(
  workflow: AdaptWorkflowResult,
  next: AdaptProductionConfig,
): AdaptWorkflowResult {
  if (
    workflow.imageProviderId === next.imageProviderId &&
    workflow.imageModel === next.imageModel &&
    workflow.imageChoiceUpdatedAt === next.imageChoiceUpdatedAt &&
    workflow.videoModel === next.videoModel &&
    workflow.videoModelMode === next.videoModelMode &&
    workflow.audioModel === next.audioModel &&
    workflow.audioSyncMode === next.audioSyncMode &&
    workflow.burnSubtitles === next.burnSubtitles &&
    workflow.directVideo === next.directVideo &&
    workflow.autoFilmReview === next.autoFilmReview &&
    workflow.autoRetake === next.autoRetake
  ) {
    return workflow;
  }
  return {
    ...workflow,
    imageProviderId: next.imageProviderId,
    imageModel: next.imageModel,
    ...(next.imageChoiceUpdatedAt !== undefined ? { imageChoiceUpdatedAt: next.imageChoiceUpdatedAt } : {}),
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

export function buildCastPortraitRequest(params: {
  char: Pick<AdaptDraft['characters'][number], 'name' | 'description' | 'visualPrompt'>;
  styleHint: string;
  castModel: Pick<ModelDescriptor, 'id' | 'providerId'>;
}) {
  return {
    name: params.char.name,
    description: params.char.visualPrompt || params.char.description,
    styleHint: params.styleHint,
    imageProviderId: params.castModel.providerId,
    imageModel: params.castModel.id,
    aspectRatio: '3:4',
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

function mergeUnsupersededNonImageFields<T extends Partial<AdaptProductionConfig>>(
  prev: T,
  next: AdaptProductionConfig,
  previous?: AdaptProductionConfig,
  startVersions?: StageFieldVersions,
  currentVersions?: StageFieldVersions,
): T {
  if (!previous) return prev;
  let merged: T | null = null;
  for (const group of NON_IMAGE_FIELD_GROUPS) {
    const changed = group.filter((field) => !sameNonImageField(field, next, previous));
    if (!changed.length) continue;
    const superseded = group.some((field) =>
      (startVersions && currentVersions && (currentVersions[field] ?? 0) !== (startVersions[field] ?? 0)) ||
      !sameNonImageField(field, prev, previous),
    );
    if (superseded) continue;
    for (const field of changed) {
      merged ??= { ...prev };
      (merged as Record<string, unknown>)[field] = next[field];
    }
  }
  return merged ?? prev;
}

export function applyStageSettingsUpdate(params: {
  stageScope: string | null;
  liveScope: string | null;
  stageDraft: AdaptDraft | null;
  liveDraft: AdaptDraft | null;
  next: AdaptProductionConfig;
  source?: 'init' | 'user' | 'sync';
  meta?: StageSettingsUpdateMeta;
  currentSaved: (scope: string | null) => AdaptDraft | null;
  currentImageVersion?: (scope: string | null) => number;
  currentSettingsVersions?: (scope: string | null) => StageFieldVersions;
  enqueueBackground: (draft: AdaptDraft) => void;
  setPreferences: (
    next: AdaptProductionConfig | ((prev: AdaptProductionConfig | null) => AdaptProductionConfig | null),
  ) => void;
  updateWorkflow: (updater: (prev: AdaptWorkflowResult | null) => AdaptWorkflowResult | null) => void;
  mutateDraft: (updater: (prev: AdaptDraft) => AdaptDraft) => void;
}) {
  const { stageScope, liveScope, stageDraft, liveDraft, next, source, meta } = params;
  const currentVersion = params.currentImageVersion?.(stageScope);
  const imageVersionSuperseded = meta?.imageVersion !== undefined &&
    currentVersion !== undefined && meta.imageVersion !== currentVersion;
  const allowImageUpdate = source === 'user' && meta?.imageChanged !== false && !imageVersionSuperseded;
  if (!stageScope || liveScope !== stageScope) {
    const bgBase = params.currentSaved(stageScope) ?? stageDraft;
    if (allowImageUpdate && bgBase && draftScopeKey(bgBase) === stageScope) {
      const updatedBg = applyStageImageToDraft(bgBase, next);
      if (updatedBg !== bgBase) params.enqueueBackground(updatedBg);
    }
    return;
  }
  if (meta?.mounted === false) {
    const startVersions = meta.settingsVersions;
    const currentVersions = params.currentSettingsVersions?.(stageScope);
    params.setPreferences((prev) => {
      if (!prev) return prev;
      const mergedNonImage = mergeUnsupersededNonImageFields(prev, next, meta.previous, startVersions, currentVersions);
      if (!allowImageUpdate) return mergedNonImage;
      return {
        ...mergedNonImage,
        imageModel: next.imageModel,
        imageProviderId: next.imageProviderId,
        ...(next.imageChoiceUpdatedAt !== undefined ? { imageChoiceUpdatedAt: next.imageChoiceUpdatedAt } : {}),
      };
    });
    params.updateWorkflow((w) => {
      if (!w) return w;
      const mergedNonImage = mergeUnsupersededNonImageFields(w, next, meta.previous, startVersions, currentVersions);
      if (!allowImageUpdate) return mergedNonImage;
      return {
        ...mergedNonImage,
        imageModel: next.imageModel,
        imageProviderId: next.imageProviderId,
        ...(next.imageChoiceUpdatedAt !== undefined ? { imageChoiceUpdatedAt: next.imageChoiceUpdatedAt } : {}),
      };
    });
    if (allowImageUpdate) {
      params.mutateDraft((prev) => applyStageImageToDraft(prev, next));
    }
    return;
  }
  const reconciled = reconcileStageSettings(
    next,
    source,
    liveDraft,
    !allowImageUpdate,
    source === 'user' && imageVersionSuperseded,
  );
  params.setPreferences(reconciled);
  params.updateWorkflow((w) => (w ? mergeStageSettingsToWorkflow(w, reconciled) : w));
  if (source === 'sync') {
    if (liveDraft && clearSyncedPendingImageChoice(liveDraft, next) !== liveDraft) {
      params.mutateDraft((prev) => clearSyncedPendingImageChoice(prev, next));
    }
    return;
  }
  if (!allowImageUpdate) return;
  params.mutateDraft((prev) => applyStageImageToDraft(prev, next));
}
