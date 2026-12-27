import type { StoreApi } from 'zustand';
import type { CanvasDocument } from '@shared/types';
import type { AppState } from './useAppStore';
import type { canvasUpdate } from './canvasBase';
import { sameJson } from './sameJson';
import { api, ApiError } from '../api/client';

export type UnconfirmedWrite = { canvas: CanvasDocument; groupsChanged: boolean };

interface WriteContext {
  canvasUpdate: typeof canvasUpdate;
  activeProjectId: string;
  get: StoreApi<AppState>['getState'];
  set: StoreApi<AppState>['setState'];
  key: string;
  clientSaveId: string;
  queued: Map<string, CanvasDocument>;
  originals: WeakMap<CanvasDocument, CanvasDocument>;
  unacknowledged: Map<string, UnconfirmedWrite[]>;
  acknowledge: (key: string, sent: CanvasDocument, saved: CanvasDocument) => boolean;
  rebase: (current: CanvasDocument, next: CanvasDocument) => void;
}

export async function finishCanvasWrite(
  context: WriteContext, sent: CanvasDocument, response?: { saved: CanvasDocument } | { error: unknown },
) {
  const { activeProjectId, key, clientSaveId, unacknowledged, acknowledge } = context;
  function recordFailure(error: unknown) {
    const attempts = unacknowledged.get(key)!;
    // A client error rejected this attempt. A transport failure may hide a commit.
    if (error instanceof ApiError && error.status < 500) {
      if (!attempts.length) unacknowledged.delete(key);
    } else if (sent.revision && attempts.at(-1)?.canvas !== sent) {
      // Normalizing after node deletion can rebuild an unchanged group array.
      const before = context.originals.get(sent)?.groups;
      const groupsChanged = !sameJson(before ?? [], sent.groups ?? []);
      attempts.push({ canvas: sent, groupsChanged });
    }
  }
  let saved: CanvasDocument;
  if (response && 'saved' in response) {
    saved = response.saved;
  } else {
    if (response) {
      const { error } = response;
      recordFailure(error);
      if (!(error instanceof ApiError) || error.status !== 409 || !sent.revision) throw error;
    }
    // Read disk before another PUT would evict evidence of a lost ACK.
    const { rebaseConflict } = await import('./reconcileCanvas');
    const { confirmAmbiguousSave } = await import('./discardCanvas');
    const merged = await rebaseConflict(context, sent, confirmAmbiguousSave, api.getCanvas);
    if (!merged) return;
    sent = merged;
    unacknowledged.set(key, []);
    try {
      saved = await api.saveCanvas(activeProjectId, sent, clientSaveId);
    } catch (error) {
      recordFailure(error);
      throw error;
    }
  }
  if (!acknowledge(key, sent, saved) && saved !== sent) {
    const { rebasePending } = await import('./reconcileCanvas');
    rebasePending(context, saved, sent);
  }
}
