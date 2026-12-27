import { groupPasteOffset, placeMemberCopy, type GroupPlacement, type Measurements } from '@shared/group-placement';
import { remapGroups, type CanvasGraph } from '@shared/canvas-groups';
import type { CanvasDocument, CanvasEdge } from '@shared/types';
import { groupHistory } from './canvasHistory';

export function pasteCanvas(
  current: CanvasDocument, clipboard: CanvasGraph, suffix: string,
  anchorFlowPos?: { x: number; y: number }, placement?: GroupPlacement, duplicateSizes?: Measurements,
) {
  const minX = Math.min(...clipboard.nodes.map((n) => n.position.x));
  const minY = Math.min(...clipboard.nodes.map((n) => n.position.y));
  const anchor = anchorFlowPos && { x: anchorFlowPos.x - minX, y: anchorFlowPos.y - minY };
  const offset = groupPasteOffset(current, clipboard, placement, anchor) ?? anchor ?? { x: 48, y: 48 };
  const idMap = new Map<string, string>();
  const pastedNodes = clipboard.nodes.map((src, idx) => {
    const node = structuredClone(src);
    node.id = `node-${src.type}-${Date.now().toString(36)}-${idx}-${Math.random().toString(36).slice(2, 5)}`;
    idMap.set(src.id, node.id);
    node.position = { x: Math.round(src.position.x + offset.x), y: Math.round(src.position.y + offset.y) };
    node.data.label += suffix;
    node.data.status = 'idle';
    node.data.stale = false;
    node.data.staleReason = undefined;
    node.data.staleSince = undefined;
    node.data.errorMessage = undefined;
    return node;
  });

  for (const { data } of pastedNodes) {
    for (const shot of data.scriptShots ?? []) {
      const hadVisual = shot.imageNodeId || shot.videoNodeId;
      if (shot.imageNodeId) shot.imageNodeId = idMap.get(shot.imageNodeId);
      if (shot.videoNodeId) shot.videoNodeId = idMap.get(shot.videoNodeId);
      if (hadVisual && !shot.imageNodeId && !shot.videoNodeId) shot.visualBindingDetached = true;
      if (shot.audioNodeId) shot.audioNodeId = idMap.get(shot.audioNodeId);
    }
  }
  const pastedEdges: CanvasEdge[] = clipboard.edges
    .map((e, idx) => {
      const s = idMap.get(e.source);
      const t = idMap.get(e.target);
      if (!s || !t) return null;
      return {
        ...structuredClone(e),
        id: `edge-${s}-${t}-${idx}-${Date.now().toString(36)}`,
        source: s,
        target: t,
      };
    })
    .filter((e): e is CanvasEdge => e !== null);

  // Only direct single-card duplication inherits membership. Clipboard paste is independent.
  let groups = current.groups;
  let history;
  if (clipboard.groups?.length) {
    groups = [...(groups ?? []), ...remapGroups(clipboard.groups, idMap)];
  } else if (duplicateSizes && pastedNodes.length === 1) {
    const [source] = clipboard.nodes;
    const owner = groups?.find(g => g.nodeIds.includes(source.id));
    if (owner) {
      groups = placeMemberCopy(current, owner, source, pastedNodes[0], duplicateSizes);
      if (owner.padding) history = groupHistory(current, { ...current, groups }, true);
    }
  }
  const nextCanvasDoc: CanvasDocument = {
    ...current,
    nodes: [...current.nodes, ...pastedNodes],
    edges: [...current.edges, ...pastedEdges],
    ...(groups && { groups }),
    updatedAt: new Date().toISOString(),
  };
  return { nextCanvasDoc, pastedNodes, history };
}
