import { normalizeGroups } from '../../../shared/canvas-groups.ts';
import { groupOwners } from './canvasHistory';
import type { canvasUpdate } from './canvasBase';
import type { UnconfirmedWrite } from './writeCanvas';
import type { StoreApi } from 'zustand';
import type { AppState } from './useAppStore';
import type { CanvasDocument, CanvasGroup } from '@shared/types';

function equal(a: unknown, b: unknown) {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

// Replay only locally changed fields. A prompt edit, for example, must not
// restore a previous take or remove output assets written by a job.
function mergeFields<T extends object>(base: T, local: T, remote: T, prior: T[]): T {
  const merged = { ...remote };
  for (const key of new Set([...Object.keys(base), ...Object.keys(local), ...prior.flatMap(item => Object.keys(item))] as (keyof T)[])) {
    const before = prior.find(item => equal(item[key], remote[key])) ?? base;
    if (equal(before[key], local[key])) continue;
    if (Object.hasOwn(local, key)) merged[key] = local[key];
    else delete merged[key];
  }
  return merged;
}

function mergeItems<T extends { id: string }>(
  base: T[], local: T[], remote: T[], prior: T[][], merge: (before: T, edit: T, latest: T, sent: T[]) => T,
) {
  const before = new Map(base.map(item => [item.id, item]));
  const attempted = prior.map(items => new Map(items.map(item => [item.id, item])));
  const latest = new Map(remote.map(item => [item.id, item]));
  const result: T[] = [];
  for (const item of local) {
    const sent = attempted.map(items => items.get(item.id)).filter((value): value is T => !!value);
    const server = latest.get(item.id);
    // An attempted addition is a merge base only if it reached disk.
    const original = before.get(item.id) ?? (server && sent.at(-1));
    latest.delete(item.id);
    // With no shared ancestor for this ID, the disk alternative must keep
    // the server item, including outputs appended since a possible commit.
    if (server) result.push(original ? merge(original, item, server, sent) : server);
    else if (!original || !equal(original, item) || sent.length < attempted.length) result.push(item);
  }
  for (const item of latest.values()) {
    if (!before.has(item.id) && !attempted.some(items => items.has(item.id))) result.push(item);
  }
  return result;
}

function groupMap(doc: CanvasDocument) {
  return new Map(doc.groups?.map(group => [group.id, group]));
}

// An empty frame isn't stored. Ungroup leaves every original member in
// place and unassigned. A deleted, dragged or reassigned member does not.
function ungroupedFrames(base: CanvasDocument, local: CanvasDocument, edits: Map<string, CanvasGroup>, owners: Map<string, string>) {
  const missing = base.groups?.filter(group => !edits.has(group.id));
  if (!missing?.length) return;
  const positions = new Map(base.nodes.map(n => [n.id, n.position]));
  const stationary = new Set<string>();
  for (const { id, position } of local.nodes) {
    const start = positions.get(id);
    if (!owners.has(id) && start?.x === position.x && start.y === position.y) stationary.add(id);
  }
  return new Set(missing.filter(g => g.nodeIds.every(id => stationary.has(id))).map(g => g.id));
}

function mergeGroups(base: CanvasDocument, local: CanvasDocument, remote: CanvasDocument, prior: CanvasDocument[], ids: Set<string>) {
  const before = groupOwners(base.groups);
  const edited = groupOwners(local.groups);
  const latest = groupOwners(remote.groups);
  const attempted = prior.map(doc => groupOwners(doc.groups));
  const owners = new Map(latest);
  let conflict = false;
  // Resolve a node once, even if either side dropped its old frame. Otherwise
  // normalizing two competing claims makes array order decide the winner.
  for (const id of ids) {
    const original = before.get(id), target = edited.get(id), saved = latest.get(id);
    if (target === saved) continue;
    if (target !== original) {
      // A previous PUT may have succeeded and then been reversed on disk.
      if (saved !== original || attempted.some(map => map.get(id) === target)) conflict = true;
    } else if (!attempted.some(map => map.get(id) === saved)) continue;
    if (target === undefined) owners.delete(id);
    else owners.set(id, target);
  }

  const originals = groupMap(base), edits = groupMap(local), disk = groupMap(remote);
  const sent = prior.map(groupMap);
  const ungrouped = ungroupedFrames(base, local, edits, edited);
  const frames: CanvasGroup[] = [];
  for (const id of new Set([...edits.keys(), ...disk.keys()])) {
    const original = originals.get(id), edit = edits.get(id), saved = disk.get(id);
    if (ungrouped?.has(id)) {
      // Removing the frame would also discard a new member. Ask before writing.
      if (saved?.nodeIds.some(node => owners.get(node) === id && ids.has(node))) conflict = true;
      continue;
    }
    const previous = sent.map(map => map.get(id)).filter((g): g is CanvasGroup => !!g);
    const ancestor = original ?? previous.at(-1);
    // A lost response may hide a rename (or style edit) that another editor
    // has since reverted. Compare each field independently of membership.
    if (edit && saved && ancestor) {
      for (const field of ['name', 'color', 'padding'] as const) {
        if (equal(edit[field], saved[field]) || equal(edit[field], ancestor[field])) continue;
        if (!equal(saved[field], ancestor[field]) || previous.some(g => equal(g[field], edit[field]))) conflict = true;
      }
    }
    const frame = edit && saved && ancestor ? mergeFields(ancestor, edit, saved, previous) : saved ?? edit!;
    const members = edit && equal(original?.nodeIds, saved?.nodeIds) ? edit.nodeIds :
      [...new Set([...(saved?.nodeIds ?? []), ...(edit?.nodeIds ?? [])])];
    frames.push({ ...frame, nodeIds: members.filter(node => owners.get(node) === id) });
  }
  return { frames, conflict };
}

export function reconcileCanvas(local: CanvasDocument, remote: CanvasDocument, base: CanvasDocument | undefined, ...prior: CanvasDocument[]) {
  return reconcileWithConflicts(local, remote, base, prior).canvas;
}

export function reconcileWithConflicts(local: CanvasDocument, remote: CanvasDocument, base: CanvasDocument | undefined, prior: CanvasDocument[] = []) {
  if (!base) throw new Error('Missing original canvas for revision conflict');
  const nodes = mergeItems(base.nodes, local.nodes, remote.nodes, prior.map(doc => doc.nodes), (before, edit, latest, sent) => ({
    ...mergeFields(before, edit, latest, sent),
    data: mergeFields(before.data, edit.data, latest.data, sent.map(node => node.data)),
  }));
  const ids = new Set(nodes.map(node => node.id));
  const edges = mergeItems(base.edges, local.edges, remote.edges, prior.map(doc => doc.edges), mergeFields)
    .filter(edge => ids.has(edge.source) && ids.has(edge.target));
  function fields({ name, viewport, consistencyLock }: CanvasDocument) {
    return { name, viewport, consistencyLock };
  }
  const groups = (base.groups || local.groups || remote.groups) && mergeGroups(base, local, remote, prior, ids);
  const canvas = {
    ...remote, nodes, edges,
    ...(groups && { groups: normalizeGroups(groups.frames, nodes) }),
    ...mergeFields(fields(base), fields(local), fields(remote), prior.map(fields)),
  };
  return { canvas, groupConflict: groups?.conflict };
}

interface RebaseContext {
  canvasUpdate: typeof canvasUpdate;
  get: StoreApi<AppState>['getState'];
  set: StoreApi<AppState>['setState'];
  key: string;
  queued: Map<string, CanvasDocument>;
  originals: WeakMap<CanvasDocument, CanvasDocument>;
  unacknowledged: Map<string, UnconfirmedWrite[]>;
  rebase: (current: CanvasDocument, next: CanvasDocument) => void;
}

// The queue owns the persistent snapshot. Progress updates can replace the
// visible snapshot without scheduling another save. Replay them only in UI.
function visibleAfterRebase(context: RebaseContext, edit: CanvasDocument, next: CanvasDocument, base: CanvasDocument) {
  const { get, key, originals } = context;
  const visible = get().canvases[key];
  if (visible === edit) return next;
  if (!visible || !originals.has(edit) || originals.get(visible) !== originals.get(edit)) {
    throw new Error('Canvas replaced during save');
  }
  const result = reconcileCanvas(visible, next, edit);
  originals.set(result, base);
  return result;
}

export function rebasePending(context: RebaseContext, saved: CanvasDocument, sent: CanvasDocument) {
  const { set, key, queued, unacknowledged, rebase, originals } = context;
  const current = queued.get(key)!;
  const next = current === sent ? saved : reconcileCanvas(current, saved, sent);
  const visible = visibleAfterRebase(context, current, next, saved);
  originals.set(next, saved);
  unacknowledged.delete(key);
  if (current !== sent) rebase(current, next);
  set(state => context.canvasUpdate(state, key, visible));
}

export async function rebaseConflict(
  context: RebaseContext, sent: CanvasDocument, confirmAmbiguousSave: (locale: AppState['locale'], groupConflict?: boolean) => boolean,
  read: (projectId: string, id: string, signal: AbortSignal) => Promise<CanvasDocument>,
) {
  const { get, set, key, unacknowledged, rebase, originals } = context;
  const latest = await read(sent.projectId, sent.id, AbortSignal.timeout(6000));
  const current = context.queued.get(key);
  // A newer queued write owns any edits made while reading the conflict.
  if (current !== sent) throw new Error('Canvas changed during conflict resolution');
  const attempts = unacknowledged.get(key)?.filter(edit => edit.canvas.revision === current.revision) ?? [];
  const base = originals.get(current);
  // A remote reversal can restore the original content revision, but a
  // failed write leaves the server's update timestamp unchanged too.
  const sameRevision = latest.revision === current.revision;
  if (sameRevision && (latest.updatedAt === base?.updatedAt || !attempts.some(edit => edit.groupsChanged))) {
    unacknowledged.delete(key);
    return current;
  }
  // A lost response may be followed by independent job output. Use the
  // attempted write only where its individual effects are visible on disk.
  const prior = attempts.map(edit => edit.canvas);
  // Even an exact match could be another writer making the same edit.
  // Ask only when assuming a lost response changes the actual merge.
  const { name, viewport, consistencyLock, nodes, edges } = latest;
  const committed = prior.find(doc => doc.name === name && equal(doc.viewport, viewport) &&
    equal(doc.consistencyLock, consistencyLock) && equal(doc.nodes, nodes) && equal(doc.edges, edges) && equal(doc.groups ?? [], latest.groups ?? []));
  const independent = reconcileWithConflicts(current, latest, base);
  const retry = prior.length ? reconcileWithConflicts(current, latest, committed ?? base, committed ? [] : prior) : independent;
  const ambiguous = retry.groupConflict || !equal(retry.canvas, independent.canvas);
  // Cancel keeps the disk version without another PUT, with local work available via Undo.
  const useDisk = ambiguous && !confirmAmbiguousSave(get().locale, retry.groupConflict);
  const merged = useDisk ? latest : retry.canvas;
  const keepHistory = !useDisk && (sameRevision || Boolean(committed));
  const visible = visibleAfterRebase(context, current, merged, latest);
  originals.set(merged, latest);
  const previous = useDisk ? current : latest;
  unacknowledged.delete(key);
  set(state => ({
    ...context.canvasUpdate(state, key, visible),
    ...(!keepHistory && {
      historyPast: { ...state.historyPast, [key]: [{
        nodes: previous.nodes, edges: previous.edges, ...(previous.groups && { groups: previous.groups }),
        fields: { name: previous.name, viewport: previous.viewport, consistencyLock: previous.consistencyLock },
      }] },
      historyFuture: { ...state.historyFuture, [key]: [] },
      ...(state.getActiveCanvas() === state.canvases[key] && { canUndo: true, canRedo: false }),
    }),
  }));
  if (useDisk) return;
  rebase(current, merged);
  return merged;
}
