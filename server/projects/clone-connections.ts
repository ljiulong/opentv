import { randomUUID } from 'node:crypto';
import { remapGroups, type CanvasGraph } from '../../shared/canvas-groups.ts';

export function cloneConnections(source: CanvasGraph, idMap: Map<string, string>) {
  const edges = source.edges
    .filter((edge) => idMap.has(edge.source) && idMap.has(edge.target))
    .map((edge) => ({
      ...structuredClone(edge),
      id: `edge-${randomUUID().slice(0, 8)}`,
      source: idMap.get(edge.source)!,
      target: idMap.get(edge.target)!,
      animated: false,
    }));

  return { edges, groups: remapGroups(source.groups, idMap) };
}
