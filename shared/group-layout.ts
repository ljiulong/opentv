import { computeCompactAutoLayout, getNodeDimensions } from './canvas-graph.ts';
import { assignMembers } from './canvas-groups.ts';
import type { CanvasEdge, CanvasGroup, CanvasNode } from './types.ts';
import {
  clampPadding, clearOffset, defaultPadding, groupFrames, occupied, preserveFrames, selectionBounds,
  type GroupView, type Measurements,
} from './group-placement.ts';

export { groupFrames, groupPasteOffset, selectionBounds, type GroupPlacement, type GroupView, type Measurements } from './group-placement.ts';

export type GroupCorner = 'nw' | 'ne' | 'sw' | 'se';
export type GroupLayout = 'grid' | 'horizontal' | 'vertical';

export function resizePadding(group: CanvasGroup, corner: GroupCorner, dx: number, dy: number) {
  const pad = { ...(group.padding ?? defaultPadding) };
  if (corner.includes('w')) pad.left = clampPadding(pad.left - dx);
  else pad.right = clampPadding(pad.right + dx);
  if (corner.includes('n')) pad.top = clampPadding(pad.top - dy, 36);
  else pad.bottom = clampPadding(pad.bottom + dy);
  return pad;
}

export function arrangeMembers(group: CanvasGroup, nodes: CanvasNode[], measured: Measurements, layout: GroupLayout) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const members = group.nodeIds.flatMap(id => byId.get(id) ?? []);
  if (members.length < 2) return nodes;
  const columns = layout === 'vertical' ? 1 : layout === 'horizontal' ? members.length : Math.ceil(Math.sqrt(members.length));
  const widths: number[] = [], heights: number[] = [];
  let left = Infinity, top = Infinity;
  members.forEach((node, i) => {
    const col = i % columns, row = Math.floor(i / columns);
    const size = getNodeDimensions(node, measured);
    widths[col] = Math.max(widths[col] ?? 0, size.width);
    heights[row] = Math.max(heights[row] ?? 0, size.height);
    left = Math.min(left, node.position.x);
    top = Math.min(top, node.position.y);
  });
  function offsets(start: number, sizes: number[], gap: number) {
    return sizes.map(size => {
      const at = start;
      start += size + gap;
      return at;
    });
  }
  const xs = offsets(left, widths, 64), ys = offsets(top, heights, 88);
  const positions = new Map(members.map((n, i) => [n.id, { x: xs[i % columns], y: ys[Math.floor(i / columns)] }]));
  return nodes.map(n => {
    const position = positions.get(n.id);
    return position ? { ...n, position } : n;
  });
}

// Pack whole frames and independent cards using the original graph layout.
// The temporary IDs and projected edges never enter the canvas document.
export function layoutCanvasGroups(
  nodes: CanvasNode[], edges: CanvasEdge[], frames: ReturnType<typeof groupFrames>,
  measured: Measurements, stage: { w: number; h: number },
) {
  if (!frames.length) return { nodes: computeCompactAutoLayout(nodes, edges, measured) };
  const owners = new Map(frames.flatMap(f => f.group.nodeIds.map(id => [id, f] as const)));
  const items = nodes.flatMap(n => {
    const f = owners.get(n.id);
    if (!f) return [n];
    return n.id === f.group.nodeIds[0] ? [{ ...n, id: f.group.id, position: { x: f.x, y: f.y } }] : [];
  });
  const links = edges.flatMap(e => {
    const source = owners.get(e.source)?.group.id ?? e.source;
    const target = owners.get(e.target)?.group.id ?? e.target;
    return source === target ? [] : [{ ...e, source, target }];
  });
  const sizes = { ...measured };
  function pack(zoom: number) {
    // Titles have a constant screen height, including after fit-to-view.
    const header = Math.ceil(32 / zoom);
    for (const f of frames) sizes[f.group.id] = { width: Math.max(f.width, 84 / zoom), height: f.height + header };
    const placed = computeCompactAutoLayout(items, links, sizes);
    const bounds = selectionBounds([], placed, sizes)!;
    return { placed, bounds, header };
  }
  let zoom = 1;
  let layout = pack(zoom);
  for (let i = 0; i < 4; i++) {
    const { width, height } = layout.bounds;
    const fit = Math.max(0.08, Math.min(stage.w / width, stage.h / height) / 1.2);
    if (fit >= zoom - 0.001) break;
    zoom = fit;
    layout = pack(zoom);
  }
  const positions = new Map(layout.placed.map(n => [n.id, n.position]));
  const arranged = nodes.map(n => {
    const frame = owners.get(n.id);
    if (!frame) return { ...n, position: positions.get(n.id)! };
    const pos = positions.get(frame.group.id)!;
    return { ...n, position: {
      x: n.position.x + (pos.x - frame.x),
      y: n.position.y + (pos.y + layout.header - frame.y),
    } };
  });
  return { nodes: arranged, bounds: layout.bounds };
}

// Hit-test against the pre-drag rectangles so a member can leave its group.
// Moving all members together translates their frame without regrouping.
export function droppedGroups(groups: CanvasGroup[], before: CanvasNode[], after: CanvasNode[], measured: Measurements) {
  const frames = groupFrames(groups, before, measured);
  const origins = new Map(before.map(n => [n.id, n.position]));
  const moved = after.filter(n => {
    const p = origins.get(n.id);
    return p && (n.position.x !== p.x || n.position.y !== p.y);
  });
  const ids = new Set(moved.map(n => n.id));
  const owners = new Map<string, string>();
  const whole = new Set<string>();
  for (const g of groups) {
    for (const id of g.nodeIds) owners.set(id, g.id);
    if (g.nodeIds.length > 1 && g.nodeIds.every(id => ids.has(id))) whole.add(g.id);
  }
  const targets = new Map<string, string | undefined>();
  for (const n of moved) {
    const owner = owners.get(n.id);
    if (owner && whole.has(owner)) continue;
    const size = getNodeDimensions(n, measured);
    const x = n.position.x + size.width / 2, y = n.position.y + size.height / 2;
    const target = frames.findLast(f => !whole.has(f.group.id) && x >= f.x && x <= f.x + f.width && y >= f.y && y <= f.y + f.height);
    if (target?.group.id !== owner) targets.set(n.id, target?.group.id);
  }
  const next = targets.size ? assignMembers(groups, targets) : groups;
  return preserveFrames(frames, next, after, measured, whole);
}

export function arrangeGroup(
  group: CanvasGroup, groups: CanvasGroup[], nodes: CanvasNode[], measured: Measurements,
  layout: GroupLayout, view: GroupView,
) {
  const arranged = arrangeMembers(group, nodes, measured, layout);
  if (arranged === nodes) return { nodes, groups };
  const frames = groupFrames(groups, nodes, measured);
  const [updated] = preserveFrames(frames, [group], arranged, measured);
  const [frame] = groupFrames([updated], arranged, measured);
  const ids = new Set(group.nodeIds);
  const obstacles = occupied(frames.filter(f => f.group.id !== group.id), nodes.filter(n => !ids.has(n.id)), measured);
  const offset = clearOffset(frame, obstacles, view);
  return {
    groups: updated === group ? groups : groups.map(g => g.id === updated.id ? updated : g),
    nodes: arranged.map(n => ids.has(n.id) ? {
      ...n, position: { x: n.position.x + offset.x, y: n.position.y + offset.y },
    } : n),
  };
}
