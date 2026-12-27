import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useReactFlow, type NodeChange } from '@xyflow/react';
import { createGroupId, defaultGroupColor, normalizeGroups, wrapSelection } from '@shared/canvas-groups';
import { groupFocusViewport } from './groupFocusViewport';
import { arrangeGroup, type GroupLayout, droppedGroups, groupFrames, selectionBounds, type Measurements } from '@shared/group-layout';
import type { CanvasDocument, CanvasGroup, CanvasNode } from '@shared/types';
import { useAppStore } from '@/store/useAppStore';
import { groupHistory } from '@/store/canvasHistory';
import { useI18n } from '@/store/useI18n';

export function applyCanvasSelection(changes: NodeChange[], nodes: CanvasNode[]) {
  const selection = changes.filter(change => change.type === 'select');
  if (!selection.length) return;
  const state = useAppStore.getState();
  const valid = new Set(nodes.map(n => n.id));
  const ids = new Set(state.selectedNodeIds.filter(id => valid.has(id)));
  for (const change of selection) {
    if (change.selected && valid.has(change.id)) ids.add(change.id);
    else ids.delete(change.id);
  }
  state.setSelectedNodeIds([...ids]);
}

export function useCanvasGroups(canvas: CanvasDocument | undefined, selection: string[], measured: Measurements, tick: number, stage: { w: number; h: number; barTop: number }) {
  const { canvasGroup: t } = useI18n();
  const edit = useAppStore(s => s.editGroups);
  // Node toolbars and the list use the same live card sizes as keyboard duplication.
  useLayoutEffect(() => {
    useAppStore.setState({ canvasMeasurements: measured });
    return () => useAppStore.setState({ canvasMeasurements: undefined });
  }, [measured]);
  const origin = useRef<CanvasDocument | undefined>(undefined);
  const [pinned, setPinned] = useState<ReturnType<typeof groupFrames>>([]);
  const nodes = canvas?.nodes;
  const groups = useMemo(() => normalizeGroups(canvas?.groups, nodes ?? []), [canvas?.groups, nodes]);
  const frames = useMemo(() => {
    void tick;
    if (!nodes || !groups.length) return [];
    const current = groupFrames(groups, nodes, measured);
    if (!pinned.length) return current;
    const previous = new Map(pinned.map(f => [f.group.id, f]));
    return current.map(f => {
      const old = previous.get(f.group.id);
      return old ? { ...old, group: f.group } : f;
    });
  }, [groups, nodes, measured, tick, pinned]);
  const memberIds = useMemo(() => new Set(groups.flatMap(g => g.nodeIds)), [groups]);
  const ids = new Set(selection);
  const groupSelection = useAppStore(s => s.groupSelection);
  const exact = groups.find(g => g.nodeIds.length === ids.size && g.nodeIds.every(id => ids.has(id)));
  const selected = groupSelection ? exact : undefined;
  const multiBounds = groupSelection && !selected && nodes ? selectionBounds(
    frames.filter(f => f.group.nodeIds.every(id => ids.has(id))), nodes.filter(n => ids.has(n.id)), measured,
  ) : undefined;
  const { getViewport, setViewport, fitBounds } = useReactFlow();
  const pendingCopy = useRef<string | undefined>(undefined);
  const { w, h, barTop } = stage;
  const safeHeight = Math.max(0, (barTop || h) - 12);
  function insert(source: 'duplicate' | 'clipboard', anchor?: { x: number; y: number }) {
    const state = useAppStore.getState();
    const placement = { measured, view: { ...getViewport(), w, h: safeHeight } };
    const pasted = source === 'duplicate' ? state.duplicateSelectedNodes(undefined, placement)
      : state.pasteClipboardNodes(anchor, placement);
    pendingCopy.current = useAppStore.getState().groupSelection ? pasted[0]?.id : undefined;
  }

  // Only zoom out when the complete copy cannot fit at the current scale.
  useLayoutEffect(() => {
    const id = pendingCopy.current;
    if (!id) return;
    pendingCopy.current = undefined;
    const rect = multiBounds ?? frames.find(f => f.group === selected);
    if (!rect || !selection.includes(id)) return;
    const { x, y, zoom } = getViewport();
    if (rect.width * zoom > w - 20 || rect.height * zoom > safeHeight - 80) {
      void fitBounds(rect, { padding: 0.3, duration: 180 });
      return;
    }
    const left = rect.x * zoom + x, top = rect.y * zoom + y;
    const dx = Math.max(10 - left, Math.min(0, w - 10 - left - rect.width * zoom));
    const dy = Math.max(80 - top, Math.min(0, safeHeight - top - rect.height * zoom));
    if (dx || dy) void setViewport({ x: x + dx, y: y + dy, zoom }, { duration: 180 });
  }, [fitBounds, frames, getViewport, multiBounds, safeHeight, selected, selection, setViewport, w]);

  const create = selection.length > 1 && !exact ? () => {
    let i = 1;
    const names = new Set(groups.map(g => g.name));
    while (names.has(t.title + ' ' + i)) i++;
    edit(wrapSelection(groups, {
      id: createGroupId(), name: t.title + ' ' + i,
      color: defaultGroupColor, nodeIds: selection,
    }));
    useAppStore.getState().setSelectedNodeIds(selection, 'group');
  } : undefined;
  const ungroup = selected ? () => {
    edit(groups.filter(g => g !== selected));
    useAppStore.getState().selectNode(null);
  } : undefined;
  function arrange(layout: GroupLayout) {
    if (!nodes || !selected) return;
    const next = arrangeGroup(selected, groups, nodes, measured, layout, { ...getViewport(), w, h });
    if (next.groups !== groups || next.nodes.some((n, i) => n.position.x !== nodes[i].position.x || n.position.y !== nodes[i].position.y)) {
      edit(next.groups, next.nodes);
    }
  }
  function change(group: CanvasGroup, patch: Partial<Pick<CanvasGroup, 'color' | 'name' | 'padding'>>) {
    edit(groups.map(g => g.id === group.id ? { ...g, ...patch } : g));
  }
  function onPointerDownCapture(e: React.PointerEvent) {
    if (!groupSelection || e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey) return;
    const id = (e.target as Element).closest<HTMLElement>('.react-flow__node')?.dataset.id;
    if (id) useAppStore.getState().selectNode(id);
  }
  function focusGroup(id: string, stage: HTMLElement | null) {
    const frame = frames.find(f => f.group.id === id);
    if (!frame || !stage) return false;
    const area = stage.getBoundingClientRect();
    const drawer = stage.closest('.otv-workspace')?.querySelector('.otv-drawer')?.getBoundingClientRect();
    let inset = drawer ? Math.max(0, drawer.right - area.left) : 0;
    // A pinned drawer in the normal layout already sits outside the stage.
    if (inset && area.width - inset < 380) {
      useAppStore.getState().setActiveDrawer(null);
      inset = 0;
    }
    const viewport = groupFocusViewport(frame, area.width, safeHeight || area.height, inset);
    void setViewport(viewport, { duration: 260 });
    return true;
  }
  function menuFor(nodeIds: string[], screenX: number, screenY: number, name: string) {
    const state = useAppStore.getState();
    const keep = state.groupSelection && nodeIds.every(id => ids.has(id));
    const targetIds = keep ? state.selectedNodeIds : nodeIds;
    state.setSelectedEdgeIds([]);
    if (!keep) state.setSelectedNodeIds(targetIds, 'group');
    const title = keep ? selected?.name : name;
    return { kind: 'group' as const, screenX, screenY, nodeIds: targetIds, name: title ?? t.selection(targetIds.length) };
  }
  function finishBoxSelection() {
    const state = useAppStore.getState();
    // A single click still edits the card, even when it is the last member.
    if (state.selectedNodeIds.length === 1 && memberIds.has(state.selectedNodeIds[0])) {
      state.setSelectedNodeIds(state.selectedNodeIds, 'group');
    }
  }
  function start() {
    origin.current = useAppStore.getState().getActiveCanvas();
  }
  function startMembers() {
    start();
    const moving = new Set(useAppStore.getState().selectedNodeIds);
    setPinned(frames.filter(f => f.group.padding && !f.group.nodeIds.every(id => moving.has(id))));
  }
  function stop(wholeGroup = false) {
    if (!wholeGroup) setPinned([]);
    const before = origin.current;
    origin.current = undefined;
    const state = useAppStore.getState();
    const active = state.getActiveCanvas();
    if (!before || !active || before.id !== active.id || before.projectId !== active.projectId) return;
    const positions = new Map(before.nodes.map(n => [n.id, n.position]));
    const moved = active.nodes.filter(n => {
      const pos = positions.get(n.id);
      return pos && (n.position.x !== pos.x || n.position.y !== pos.y);
    });
    if (!moved.length) return;
    const next = !wholeGroup && groups.length ? droppedGroups(groups, before.nodes, active.nodes, measured) : groups;
    state.pushHistorySnapshot(wholeGroup || next !== groups || moved.some(n => memberIds.has(n.id))
      ? groupHistory(before, { ...active, groups: next })
      : { nodes: before.nodes, edges: before.edges, groups: before.groups });
    if (wholeGroup) void state.saveActiveCanvas();
    else if (next !== groups) edit(next, undefined, false);
  }
  return {
    frames, memberIds, selected, multiBounds, groupSelection,
    paste: (anchor?: { x: number; y: number }) => insert('clipboard', anchor),
    duplicate: () => insert('duplicate'), onPointerDownCapture, finishBoxSelection,
    create, ungroup, menuFor, focusGroup, arrange, start, startMembers, stop: () => stop(), finishGroup: () => stop(true),
    resize: (group: CanvasGroup, padding: CanvasGroup['padding']) => change(group, { padding }),
    rename: (group: CanvasGroup, name: string) => change(group, { name }),
    color: (color: string) => { if (selected && selected.color !== color) change(selected, { color }); },
  };
}
