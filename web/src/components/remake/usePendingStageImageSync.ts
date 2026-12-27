import { useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react';
import type { AdaptProductionConfig, AdaptWorkflowResult } from '@shared/remake-types';
import type { CanvasDocument, ModelDescriptor } from '@shared/types';
import { api } from '../../api/client';
import {
  hasPendingImageModelChange, pendingImageSyncKey, resolveDisplayedStageSettings,
  syncPendingImageChoiceToCanvas, type ImageModelChoice,
} from './stage-settings-sync';

interface UsePendingStageImageSyncParams {
  canvas: CanvasDocument | null;
  settings: AdaptProductionConfig;
  busy: boolean;
  cancelling: boolean;
  workflow: AdaptWorkflowResult;
  pendingImageChoice?: ImageModelChoice | null;
  videoModels: ModelDescriptor[];
  voiceoverLabel: string;
  mountedRef: RefObject<boolean>;
  onSyncStart: () => void;
  onSyncEnd: () => void;
  onCanvasUpdated: (doc: CanvasDocument) => void;
  onSynced: (prod: AdaptProductionConfig) => void;
  onBusyDetected: () => void;
  onError: (err: unknown) => void;
}

export function usePendingStageImageSync({
  canvas, settings, busy, cancelling, workflow, pendingImageChoice,
  videoModels, voiceoverLabel, mountedRef,
  onSyncStart, onSyncEnd, onCanvasUpdated, onSynced, onBusyDetected, onError,
}: UsePendingStageImageSyncParams): AdaptProductionConfig {
  const attemptedKeyRef = useRef<string | null>(null);
  const generationRef = useRef(0);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const pendingModel = pendingImageChoice?.imageModel;
  const pendingProvider = pendingImageChoice?.imageProviderId;
  const pendingUpdatedAt = pendingImageChoice?.imageChoiceUpdatedAt;
  const syncKey = pendingImageSyncKey(workflow, pendingImageChoice);
  const hasPending = Boolean(canvas && hasPendingImageModelChange(settings, pendingImageChoice));

  useEffect(() => {
    generationRef.current += 1;
    if (attemptedKeyRef.current !== syncKey) attemptedKeyRef.current = null;
    setFailedKey(null);
    return () => {
      generationRef.current += 1;
    };
  }, [syncKey]);

  const applyPending = useEffectEvent(async (choice: ImageModelChoice, key: string, gen: number) => {
    const isStillCurrent = () => Boolean(mountedRef.current && generationRef.current === gen);
    onSyncStart();
    try {
      const res = await syncPendingImageChoiceToCanvas(choice, workflow, videoModels, voiceoverLabel, {
        getCanvas: () => api.getCanvas(workflow.projectId, workflow.canvasId),
        listJobs: () => api.listJobs(workflow.projectId),
        saveCanvas: (doc) => api.saveCanvas(workflow.projectId, doc),
        isStillCurrent,
      });
      if (!isStillCurrent() || res.status === 'stale' || res.status === 'skipped') return;
      if (res.status === 'busy') {
        if (attemptedKeyRef.current === key) attemptedKeyRef.current = null;
        onBusyDetected();
        return;
      }
      setFailedKey(null);
      onCanvasUpdated(res.canvas);
      if (res.status === 'synced' || res.status === 'unchanged') onSynced(res.production);
    } catch (err) {
      if (isStillCurrent()) {
        setFailedKey(key);
        onError(err);
      }
    } finally {
      onSyncEnd();
    }
  });

  useEffect(() => {
    if (!canvas || busy || cancelling || !hasPending || !pendingModel || !syncKey) return;
    if (attemptedKeyRef.current === syncKey) return;
    attemptedKeyRef.current = syncKey;
    const gen = generationRef.current;
    void applyPending(
      {
        imageModel: pendingModel,
        imageProviderId: pendingProvider,
        ...(pendingUpdatedAt !== undefined ? { imageChoiceUpdatedAt: pendingUpdatedAt } : {}),
      },
      syncKey,
      gen,
    );
  }, [canvas, busy, cancelling, hasPending, pendingModel, pendingProvider, pendingUpdatedAt, syncKey]);

  return resolveDisplayedStageSettings({
    canvasSettings: settings,
    hasCanvas: Boolean(canvas),
    pending: pendingImageChoice,
    syncKey,
    failedKey,
  });
}
