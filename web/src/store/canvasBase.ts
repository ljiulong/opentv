import type { CanvasDocument } from '@shared/types';
import { includesWholeGroup } from '../../../shared/canvas-groups.ts';
import type { AppState } from './useAppStore';

export function nodeSelectionChange(state: AppState, canvas: CanvasDocument | undefined, ids: string[], fromGroup: boolean) {
  const valid = canvas && new Set(canvas.nodes.map(n => n.id));
  const selectedNodeIds = valid ? ids.filter(id => valid.has(id)) : ids;
  const groupSelection = (fromGroup || selectedNodeIds.length > 1) &&
    includesWholeGroup(canvas?.groups, new Set(selectedNodeIds));
  const selectedNodeId = groupSelection ? null : selectedNodeIds[0] ?? null;
  if (state.groupSelection === groupSelection && state.selectedNodeId === selectedNodeId &&
      selectedNodeIds.length === state.selectedNodeIds.length &&
      selectedNodeIds.every((id, i) => id === state.selectedNodeIds[i])) return;
  return { groupSelection, selectedNodeIds, selectedNodeId };
}

// Publish the graph and its selection together, including conflict retries.
export function canvasUpdate(state: AppState, key: string, canvas: CanvasDocument) {
  const active = state.activeProjectId === canvas.projectId && state.activeCanvasId === canvas.id;
  return {
    canvases: { ...state.canvases, [key]: canvas },
    ...(active && state.selectedNodeIds.length && nodeSelectionChange(state, canvas, state.selectedNodeIds, state.groupSelection)),
  };
}

// Local snapshots are immutable copies carrying the last server revision.
// Keep the matching original without retaining evicted canvases.
export const originals = new WeakMap<CanvasDocument, CanvasDocument>();

export function rememberCanvasBase(previous: CanvasDocument | undefined, current: CanvasDocument) {
  if (!current.revision || originals.has(current)) return;
  const base = previous?.revision === current.revision ? originals.get(previous) ?? previous : current;
  originals.set(current, base);
}

export function canvasBase(canvas: CanvasDocument) {
  return originals.get(canvas);
}
