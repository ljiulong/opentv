import { getNodeDimensions } from './canvas-graph.ts';
import type { CanvasGroup, CanvasNode } from './types.ts';

export type Measurements = Record<string, { width?: number; height?: number }>;

export const defaultPadding = { top: 76, left: 72, right: 72, bottom: 48 };

export function clampPadding(value: number, min = 12) {
  return Math.min(100000, Math.max(min, value));
}

export function groupFrames(groups: CanvasGroup[], nodes: CanvasNode[], measured: Measurements) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  return groups.flatMap(group => {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const id of group.nodeIds) {
      const n = byId.get(id);
      if (!n) continue;
      const { width, height } = getNodeDimensions(n, measured);
      left = Math.min(left, n.position.x);
      top = Math.min(top, n.position.y);
      right = Math.max(right, n.position.x + width);
      bottom = Math.max(bottom, n.position.y + height);
    }
    const pad = group.padding ?? defaultPadding;
    return Number.isFinite(left) ? [{
      group, x: left - pad.left, y: top - pad.top,
      width: right - left + pad.left + pad.right, height: bottom - top + pad.top + pad.bottom,
    }] : [];
  });
}

type Rect = { x: number; y: number; width: number; height: number };
export type GroupView = { x: number; y: number; zoom: number; w: number; h: number };

// A manually resized frame owns its empty space. Consume that space before
// expanding an edge, and keep the opposite edge anchored when a node leaves.
export function preserveFrames(
  previous: ReturnType<typeof groupFrames>, groups: CanvasGroup[], nodes: CanvasNode[],
  measured: Measurements, translated?: Set<string>,
) {
  const fixed = groups.filter(g => g.padding && !translated?.has(g.id));
  if (!fixed.length) return groups;
  const old = new Map(previous.map(f => [f.group.id, f]));
  const updates = new Map<string, CanvasGroup>();
  for (const frame of groupFrames(fixed, nodes, measured)) {
    const before = old.get(frame.group.id);
    const pad = frame.group.padding;
    if (!before || !pad) continue;
    const padding = {
      left: clampPadding(pad.left + (frame.x - before.x)),
      top: clampPadding(pad.top + (frame.y - before.y), 36),
      right: clampPadding(pad.right + (before.x + before.width - frame.x - frame.width)),
      bottom: clampPadding(pad.bottom + (before.y + before.height - frame.y - frame.height)),
    };
    if (Math.abs(pad.left - padding.left) + Math.abs(pad.top - padding.top) +
        Math.abs(pad.right - padding.right) + Math.abs(pad.bottom - padding.bottom) > 0.001) {
      updates.set(frame.group.id, { ...frame.group, padding });
    }
  }
  return updates.size ? groups.map(g => updates.get(g.id) ?? g) : groups;
}

export type GroupPlacement = { measured: Measurements; view: GroupView };

export function occupied(frames: ReturnType<typeof groupFrames>, nodes: CanvasNode[], measured: Measurements) {
  const owned = new Set(frames.flatMap(f => f.group.nodeIds));
  const rects: Rect[] = [...frames];
  for (const node of nodes) {
    if (!owned.has(node.id)) rects.push({ ...node.position, ...getNodeDimensions(node, measured) });
  }
  return rects;
}

// A mixed selection includes whole frames and any independent cards between them.
export function selectionBounds(frames: ReturnType<typeof groupFrames>, nodes: CanvasNode[], measured: Measurements) {
  const rects = occupied(frames, nodes, measured);
  if (!rects.length) return;
  const x = Math.min(...rects.map(r => r.x)), y = Math.min(...rects.map(r => r.y));
  return {
    x, y,
    width: Math.max(...rects.map(r => r.x + r.width)) - x,
    height: Math.max(...rects.map(r => r.y + r.height)) - y,
  };
}

export function groupPasteOffset(
  current: { groups?: CanvasGroup[]; nodes: CanvasNode[] },
  copied: { groups?: CanvasGroup[]; nodes: CanvasNode[] },
  placement?: GroupPlacement,
  offset = { x: 0, y: 0 },
) {
  if (!copied.groups?.length) return;
  const measured = placement?.measured ?? {};
  const bounds = selectionBounds(groupFrames(copied.groups, copied.nodes, measured), copied.nodes, measured);
  if (!bounds) return;
  const obstacles = occupied(groupFrames(current.groups ?? [], current.nodes, measured), current.nodes, measured);
  // Start at the requested paste point and move the entire selection only if blocked.
  bounds.x += offset.x;
  bounds.y += offset.y;
  const shift = clearOffset(bounds, obstacles, placement?.view);
  return { x: offset.x + shift.x, y: offset.y + shift.y };
}

// Intervals are sorted by top. Touching edges leave a valid placement between them.
function blockedRange(blocked: { left: number; right: number; top: number; bottom: number }[], x: number, y: number) {
  let start = -Infinity, end = -Infinity;
  for (const r of blocked) {
    if (x <= r.left || x >= r.right) continue;
    if (r.top >= end) {
      if (end >= y) break;
      start = r.top;
    }
    end = Math.max(end, r.bottom);
  }
  return start < y && end > y ? { start, end } : undefined;
}

// The closest valid position is either on the original axis or an obstacle edge.
export function clearOffset(frame: Rect, obstacles: Rect[], view: GroupView = { x: 0, y: 0, zoom: 1, w: 0, h: 0 }) {
  const gap = 32 / view.zoom + 12;
  const blocked = obstacles.map(b => ({
    left: b.x - frame.x - frame.width - 40, right: b.x + b.width - frame.x + 40,
    top: b.y - frame.y - frame.height - gap, bottom: b.y + b.height - frame.y + gap,
  })).sort((a, b) => a.top - b.top);
  let best = { x: 0, y: 0 }, cost = Infinity, fits = false;
  function consider(x: number, y: number) {
    const left = frame.x + x + view.x / view.zoom, top = frame.y + y + view.y / view.zoom;
    const overflow = !view.w || !view.h ? 0 : Math.max(0, -left, left + frame.width - view.w / view.zoom) +
      Math.max(0, gap - top, top + frame.height - view.h / view.zoom);
    const score = Math.hypot(x, y) + overflow * 3;
    const visible = overflow <= 0.001;
    if ((visible && !fits) || (visible === fits && score < cost)) {
      best = { x, y };
      cost = score;
      fits = visible;
    }
  }
  const xs = new Set([0, ...blocked.flatMap(b => [b.left, b.right])]);
  for (const x of xs) {
    if (fits && Math.abs(x) >= cost) continue;
    const range = blockedRange(blocked, x, 0);
    if (range) {
      consider(x, range.start);
      consider(x, range.end);
    } else if (x === 0) return best;
    else consider(x, 0);
  }
  return best;
}

// Match the original card's rendered size before the duplicate has mounted.
// Prefer a hole in the group, then the smallest extension clear of nearby frames.
export function placeMemberCopy(
  current: { groups?: CanvasGroup[]; nodes: CanvasNode[] }, owner: CanvasGroup,
  source: CanvasNode, copy: CanvasNode, measured: Measurements,
) {
  const groups = current.groups ?? [];
  const frames = groupFrames(groups, current.nodes, measured);
  const frame = frames.find(f => f.group.id === owner.id)!;
  const members = new Set(owner.nodeIds);
  const cards = current.nodes.filter(n => members.has(n.id));
  const outside = occupied(frames.filter(f => f !== frame), current.nodes.filter(n => !members.has(n.id)), measured);
  const inside = occupied([], cards, measured);
  const { width, height } = getNodeDimensions(source, measured);
  const pad = owner.padding ? { left: 12, top: 36, right: 12, bottom: 12 } : defaultPadding;
  const xs = new Set([source.position.x]);
  const blocked = [...inside, ...outside].map(r => {
    const left = r.x - width - 64, right = r.x + r.width + 64;
    xs.add(right);
    xs.add(left);
    return { left, right, top: r.y - height - 88, bottom: r.y + r.height + 88 };
  }).sort((a, b) => a.top - b.top);

  let bestRank = Infinity, bestCost = Infinity;
  function consider(x: number, y: number) {
    const left = Math.min(frame.x, x - pad.left), top = Math.min(frame.y, y - pad.top);
    const right = Math.max(frame.x + frame.width, x + width + pad.right);
    const bottom = Math.max(frame.y + frame.height, y + height + pad.bottom);
    const growth = (right - left - frame.width) + (bottom - top - frame.height);
    const rank = growth <= 0.001 ? 0 : outside.some(r =>
      left < r.x + r.width && right > r.x && top < r.y + r.height && bottom > r.y,
    ) ? 2 : 1;
    const cost = growth + Math.hypot(x - source.position.x, y - source.position.y);
    if (rank > bestRank || (rank === bestRank && cost >= bestCost)) return;
    bestRank = rank;
    bestCost = cost;
    copy.position = { x, y };
  }

  // At each x, moving farther than the nearest gap on either side can only grow the frame.
  const y = source.position.y;
  for (const x of xs) {
    const range = blockedRange(blocked, x, y);
    if (range) {
      consider(x, range.start);
      consider(x, range.end);
    } else consider(x, y);
  }
  const updated = { ...owner, nodeIds: [...owner.nodeIds, copy.id] };
  const [resized] = preserveFrames([frame], [updated], [...cards, copy], { ...measured, [copy.id]: { width, height } });
  return groups.map(g => g.id === owner.id ? resized : g);
}
