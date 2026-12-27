import type { CanvasEdge, CanvasNode, WorkflowTemplate } from './types.ts';

export interface CanvasGroup {
  id: string;
  name: string;
  color: string;
  nodeIds: string[];
  padding?: { left: number; top: number; right: number; bottom: number };
}

export interface CanvasGraph {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  groups?: CanvasGroup[];
}

export type TemplateInput = CanvasGraph & Pick<WorkflowTemplate, 'name'> &
  Partial<Pick<WorkflowTemplate, 'id' | 'description' | 'category' | 'aspectRatio' | 'tags'>>;

export const defaultGroupColor = '#3b82f6';

export function createGroupId() {
  const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return 'group-' + id;
}

// Keep direct memberships from older nested documents. A container without
// members has no representation in the flat canvas or in the node list.
export function normalizeGroups(input: CanvasGroup[] | undefined, nodes: Pick<CanvasNode, 'id'>[]) {
  if (!Array.isArray(input) || !input.length) return [];
  const available = new Set(nodes.map(n => n.id));
  const reserved = new Set(available);
  const groups: CanvasGroup[] = [];
  for (const g of input) {
    if (!g || typeof g.id !== 'string' || !g.id || reserved.has(g.id) || !Array.isArray(g.nodeIds)) continue;
    const nodeIds = g.nodeIds.filter((id: string) => available.delete(id));
    if (!nodeIds.length) continue;
    reserved.add(g.id);
    const pad = g.padding;
    const validPadding = pad && [pad.left, pad.top, pad.right, pad.bottom].every(v =>
      Number.isFinite(v) && v >= 0 && v <= 100000);
    groups.push({
      id: g.id, name: typeof g.name === 'string' ? g.name : '',
      color: typeof g.color === 'string' && /^#[0-9a-f]{6}$/i.test(g.color) ? g.color : defaultGroupColor,
      nodeIds,
      ...(validPadding && { padding: { left: pad.left, top: pad.top, right: pad.right, bottom: pad.bottom } }),
    });
  }
  return groups;
}

export function assignMembers(groups: CanvasGroup[], targets: ReadonlyMap<string, string | undefined>) {
  const additions = new Map<string, string[]>();
  for (const [node, group] of targets) {
    if (!group) continue;
    const list = additions.get(group) ?? [];
    list.push(node);
    additions.set(group, list);
  }
  return groups.map(g => ({
    ...g, nodeIds: [...g.nodeIds.filter(id => !targets.has(id)), ...(additions.get(g.id) ?? [])],
  })).filter(g => g.nodeIds.length);
}

export function wrapSelection(groups: CanvasGroup[], group: CanvasGroup) {
  const moved = new Map(group.nodeIds.map(id => [id, group.id]));
  return [...assignMembers(groups, moved), group];
}

function isWholeGroup(group: CanvasGroup, ids: Set<string>) {
  return Array.isArray(group?.nodeIds) && group.nodeIds.length > 0 && group.nodeIds.every(id => ids.has(id));
}

export function includesWholeGroup(groups: CanvasGroup[] | undefined, ids: Set<string>) {
  return Array.isArray(groups) && groups.some(g => isWholeGroup(g, ids));
}

export function completeGroups(groups: CanvasGroup[] | undefined, selected: Set<string>) {
  return Array.isArray(groups) ? groups.filter(g => isWholeGroup(g, selected)) : [];
}

export function remapGroups(groups: CanvasGroup[] | undefined, ids: Map<string, string>) {
  const complete = completeGroups(groups, new Set(ids.keys()));
  return normalizeGroups(complete, Array.from(ids.keys(), id => ({ id }))).map(g => ({
    ...g, id: createGroupId(), nodeIds: g.nodeIds.map(id => ids.get(id)!),
  }));
}
