import type { AdaptDraft, AdaptProductionConfig, AdaptWorkflowResult } from '../../../../shared/remake-types.ts';
import type { CanvasDocument, ModelDescriptor } from '../../../../shared/types.ts';
import { configureProduction, readProduction } from '../../../../shared/adapt-production.ts';
import { draftScopeKey } from './cast-portraits.ts';

export interface ImageModelChoice {
  imageModel: string;
  imageProviderId?: string;
}

export function pendingDraftImageChoice(
  draft?: Pick<AdaptDraft, 'imageModel' | 'imageProviderId'> | null,
): ImageModelChoice | null {
  return draft?.imageModel
    ? { imageModel: draft.imageModel, imageProviderId: draft.imageProviderId }
    : null;
}

export interface StageSettingsUpdateMeta {
  imageChanged?: boolean;
  imageVersion?: number;
  mounted?: boolean;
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
  preserveDraftImage = source === 'init',
): AdaptProductionConfig {
  if (!preserveDraftImage || !draft?.imageModel) return incoming;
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
  | { status: 'skipped' }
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
  getCanvas: () => Promise<CanvasDocument>;
  saveCanvas: (doc: CanvasDocument) => Promise<CanvasDocument>;
}): Promise<{ saved: CanvasDocument; applied: AdaptProductionConfig; meta: StageSettingsUpdateMeta } | null> {
  const { next, displayed, workflow, videoModels, voiceoverLabel, getImageVersion, getCanvas, saveCanvas } = params;
  const imageChanged = next.imageModel !== displayed.imageModel || next.imageProviderId !== displayed.imageProviderId;
  const imageVersion = getImageVersion?.();
  const latest = await getCanvas();
  const staleImage = imageVersion !== undefined && getImageVersion?.() !== imageVersion;
  if (imageChanged && staleImage) return null;
  const prev = readProduction(latest.nodes);
  const applied = imageChanged
    ? next
    : { ...next, imageModel: prev.imageModel, imageProviderId: prev.imageProviderId };
  configureProduction(
    latest,
    workflow,
    applied,
    videoModels.find((m) => m.id === applied.videoModel),
    voiceoverLabel,
  );
  const saved = await saveCanvas(latest);
  return { saved, applied, meta: { imageChanged, imageVersion } };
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
  meta?: StageSettingsUpdateMeta;
  currentSaved: (scope: string | null) => AdaptDraft | null;
  currentImageVersion?: (scope: string | null) => number;
  enqueueBackground: (draft: AdaptDraft) => void;
  setPreferences: (
    next: AdaptProductionConfig | ((prev: AdaptProductionConfig | null) => AdaptProductionConfig | null),
  ) => void;
  updateWorkflow: (updater: (prev: AdaptWorkflowResult | null) => AdaptWorkflowResult | null) => void;
  mutateDraft: (updater: (prev: AdaptDraft) => AdaptDraft) => void;
}) {
  const { stageScope, liveScope, stageDraft, liveDraft, next, source, meta } = params;
  const currentVersion = params.currentImageVersion?.(stageScope);
  const allowImageUpdate = source === 'user' &&
    meta?.imageChanged !== false &&
    (meta?.imageVersion === undefined || currentVersion === undefined || meta.imageVersion === currentVersion);
  if (!stageScope || liveScope !== stageScope) {
    const bgBase = params.currentSaved(stageScope) ?? stageDraft;
    if (allowImageUpdate && bgBase && draftScopeKey(bgBase) === stageScope &&
        (bgBase.imageModel !== next.imageModel || bgBase.imageProviderId !== next.imageProviderId)) {
      params.enqueueBackground({ ...bgBase, imageModel: next.imageModel, imageProviderId: next.imageProviderId });
    }
    return;
  }
  if (meta?.mounted === false) {
    if (!allowImageUpdate) return;
    params.setPreferences((prev) => (
      prev ? { ...prev, imageModel: next.imageModel, imageProviderId: next.imageProviderId } : prev
    ));
    params.updateWorkflow((w) => (
      w ? { ...w, imageModel: next.imageModel, imageProviderId: next.imageProviderId } : w
    ));
    params.mutateDraft((prev) => (
      prev.imageModel === next.imageModel && prev.imageProviderId === next.imageProviderId
        ? prev : { ...prev, imageModel: next.imageModel, imageProviderId: next.imageProviderId }
    ));
    return;
  }
  const reconciled = reconcileStageSettings(next, source, liveDraft, !allowImageUpdate);
  params.setPreferences(reconciled);
  if (source === 'sync' || source === 'user') {
    params.updateWorkflow((w) => (w ? mergeStageSettingsToWorkflow(w, reconciled) : w));
  }
  if (!allowImageUpdate) return;
  params.mutateDraft((prev) => (
    prev.imageModel === next.imageModel && prev.imageProviderId === next.imageProviderId
      ? prev : { ...prev, imageModel: next.imageModel, imageProviderId: next.imageProviderId }
  ));
}
