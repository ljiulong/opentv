import { useRef, useState, type MutableRefObject } from 'react';
import type { AdaptDraft, AdaptProductionConfig } from '@shared/remake-types';
import { formatCopy, remakeApi, remakeErrorMessage } from '../../api/remake';
import { createDraftSaveQueue, draftScopeKey } from './cast-portraits';
import { createStageSettingsVersionTracker, type StageFieldVersions } from './stage-settings-sync';

interface UseAdaptDraftSyncParams {
  draftRef: MutableRefObject<AdaptDraft | null>;
  setDraft: (next: AdaptDraft | null) => void;
  openFailedText: string;
  draftSyncFailedText: string;
  draftSaveFailedText: string;
  draftSyncRetriedText: string;
  onSavedSuccess: () => void;
  pushToast: (message: string, kind?: 'info' | 'success' | 'warning' | 'error') => void;
}

export function useAdaptDraftSync(params: UseAdaptDraftSyncParams) {
  const [draftSyncError, setDraftSyncError] = useState<string | null>(null);
  const [retryingDraftSync, setRetryingDraftSync] = useState(false);
  const lastFromStageRef = useRef(false);
  const settingsVersionsRef = useRef(createStageSettingsVersionTracker());
  const latestParamsRef = useRef(params);
  latestParamsRef.current = params;

  const formatError = (err: unknown): string => {
    const p = latestParamsRef.current;
    const detail = remakeErrorMessage(err, p.openFailedText);
    const template = lastFromStageRef.current ? p.draftSyncFailedText : p.draftSaveFailedText;
    return formatCopy(template, { error: detail });
  };

  const saveQueueRef = useRef<ReturnType<typeof createDraftSaveQueue<AdaptDraft>> | null>(null);
  saveQueueRef.current ??= createDraftSaveQueue<AdaptDraft>({
    save: (aid, payload) => remakeApi.saveAdaptDraft(aid, payload),
    onSaved: () => {
      setDraftSyncError(null);
      latestParamsRef.current.onSavedSuccess();
    },
    onError: (err) => {
      const msg = formatError(err);
      setDraftSyncError(msg);
      latestParamsRef.current.pushToast(msg, 'warning');
    },
  });

  const adopt = (next: AdaptDraft | null, opts?: { preserveRejected?: boolean }) => {
    lastFromStageRef.current = false;
    settingsVersionsRef.current.reset(draftScopeKey(next));
    const adopted = saveQueueRef.current!.adopt(next, opts);
    setDraftSyncError(adopted.rejectedError ? formatError(adopted.rejectedError) : null);
    return adopted;
  };

  const enqueue = (next: AdaptDraft, opts?: { immediate?: boolean; background?: boolean; fromStage?: boolean }) => {
    if (!opts?.background) lastFromStageRef.current = Boolean(opts?.fromStage);
    saveQueueRef.current!.enqueueDraftSave(next, opts);
  };

  const mutateDraft = (updater: (prev: AdaptDraft) => AdaptDraft, opts?: { immediate?: boolean; fromStage?: boolean }) => {
    const p = latestParamsRef.current;
    const current = p.draftRef.current;
    if (!current) return;
    const next = updater(current);
    if (next === current) return;
    p.draftRef.current = next;
    p.setDraft(next);
    enqueue(next, opts);
  };

  const flushPendingSave = async (): Promise<boolean> => {
    try { return await saveQueueRef.current!.flushDraftSave(); }
    catch (err) {
      const p = latestParamsRef.current;
      p.pushToast(remakeErrorMessage(err, p.openFailedText), 'error');
      return false;
    }
  };

  const retryDraftSync = async () => {
    const scope = draftScopeKey(latestParamsRef.current.draftRef.current);
    if (!scope || retryingDraftSync) return;
    setRetryingDraftSync(true);
    try {
      const wrote = await saveQueueRef.current!.flushDraftSave({ scope, retry: true });
      if (draftScopeKey(latestParamsRef.current.draftRef.current) !== scope) return;
      setDraftSyncError(null);
      if (wrote) latestParamsRef.current.pushToast(latestParamsRef.current.draftSyncRetriedText, 'success');
    } catch (err) {
      if (draftScopeKey(latestParamsRef.current.draftRef.current) === scope) {
        setDraftSyncError(formatError(err));
      }
    } finally {
      setRetryingDraftSync(false);
    }
  };

  return {
    queue: saveQueueRef.current,
    draftSyncError,
    retryingDraftSync,
    adopt,
    enqueue,
    mutateDraft,
    flushPendingSave,
    retryDraftSync,
    markSettingsEdited: (scope: string | null, prev: AdaptProductionConfig | null, next: AdaptProductionConfig) => {
      settingsVersionsRef.current.markEdited(scope, prev, next);
    },
    getSettingsVersions: (scope: string | null): StageFieldVersions =>
      settingsVersionsRef.current.snapshot(scope),
  };
}
