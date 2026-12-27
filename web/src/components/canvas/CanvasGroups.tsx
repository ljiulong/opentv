import React, { useRef, useState } from 'react';
import { useStore } from '@xyflow/react';
import type { CanvasGroup } from '@shared/types';
import { resizePadding, type GroupCorner } from '@shared/group-layout';
import { useAppStore } from '@/store/useAppStore';
import { useI18n } from '@/store/useI18n';
import type { CanvasContextMenuTarget } from './CanvasContextMenu';
import type { useCanvasGroups } from './useCanvasGroups';

type Props = {
  groups: ReturnType<typeof useCanvasGroups>;
  disabled: boolean;
  onMenu: (target: Extract<CanvasContextMenuTarget, { kind: 'group' }>) => void;
};
type Drag = { x: number; y: number } & (
  | { kind: 'resize'; group: CanvasGroup; corner: GroupCorner }
  | { kind: 'move'; clickGroup?: CanvasGroup; positions: Map<string, { x: number; y: number }> }
);

export function CanvasGroups({ groups, disabled, onMenu }: Props) {
  const zoom = useStore(s => s.transform[2]);
  const { canvasGroup: t } = useI18n();
  const [editing, setEditing] = useState<string>();
  const [preview, setPreview] = useState<{ id: string; corner: GroupCorner; dx: number; dy: number }>();
  const drag = useRef<Drag | null>(null);

  function begin(e: React.PointerEvent, group: CanvasGroup, corner?: GroupCorner) {
    if (disabled || e.button !== 0 || !e.isPrimary || e.target instanceof HTMLInputElement) return;
    e.stopPropagation();
    const state = useAppStore.getState();
    const canvas = state.getActiveCanvas();
    if (!canvas) return;
    const at = { x: e.clientX, y: e.clientY };
    if (corner) {
      drag.current = { ...at, kind: 'resize', group, corner };
    } else {
      const ids = new Set(group.nodeIds);
      const alreadySelected = state.groupSelection && group.nodeIds.every(id => state.selectedNodeIds.includes(id));
      const extend = e.shiftKey || e.metaKey || e.ctrlKey;
      if (alreadySelected || extend) {
        for (const id of state.selectedNodeIds) ids.add(id);
      }
      state.setSelectedEdgeIds([]);
      state.setSelectedNodeIds([...ids], 'group');
      groups.start();
      drag.current = {
        ...at, kind: 'move', clickGroup: alreadySelected && !extend && groups.multiBounds ? group : undefined,
        positions: new Map(canvas.nodes.filter(n => ids.has(n.id)).map(n => [n.id, n.position])),
      };
    }
    (e.target as Element).setPointerCapture(e.pointerId);
  }

  function move(e: React.PointerEvent) {
    const from = drag.current;
    if (!from || !e.isPrimary) return;
    const dx = (e.clientX - from.x) / zoom, dy = (e.clientY - from.y) / zoom;
    if (from.kind === 'resize') {
      setPreview({ id: from.group.id, corner: from.corner, dx, dy });
      return;
    }
    if (from.clickGroup && Math.hypot(dx, dy) * zoom < 3) return;
    from.clickGroup = undefined;
    const state = useAppStore.getState();
    const canvas = state.getActiveCanvas();
    if (!canvas) return;
    state.setNodes(canvas.nodes.map(n => {
      const p = from.positions.get(n.id);
      return p ? { ...n, position: { x: p.x + dx, y: p.y + dy } } : n;
    }), false);
  }

  function finish(e: React.PointerEvent) {
    const from = drag.current;
    if (!from || !e.isPrimary) return;
    drag.current = null;
    if (from.kind === 'move') {
      if (from.clickGroup && e.type === 'pointerup') {
        useAppStore.getState().setSelectedNodeIds(from.clickGroup.nodeIds, 'group');
      }
      return groups.finishGroup();
    }
    setPreview(undefined);
    const dx = (e.clientX - from.x) / zoom, dy = (e.clientY - from.y) / zoom;
    if (e.type === 'pointerup' && (dx || dy)) {
      groups.resize(from.group, resizePadding(from.group, from.corner, dx, dy));
    }
  }

  const surfaces = groups.frames.map(({ group, x, y, width, height }) => {
    const selected = groups.selected === group;
    if (preview?.id === group.id) {
      const { corner, dx, dy } = preview;
      const before = resizePadding(group, corner, 0, 0);
      const after = resizePadding(group, corner, dx, dy);
      x -= after.left - before.left;
      y -= after.top - before.top;
      width += after.left + after.right - before.left - before.right;
      height += after.top + after.bottom - before.top - before.bottom;
    }
    return (
      <div key={group.id} className="otv-group nopan nodrag" data-selected={selected || undefined}
        style={{ left: x, top: y, width, height, '--group-color': group.color, '--group-scale': 1 / zoom,
          '--group-events': disabled ? 'none' : 'auto' } as React.CSSProperties}
        onPointerDown={e => begin(e, group)} onPointerMove={move} onPointerUp={finish} onLostPointerCapture={finish}
        onContextMenu={e => {
          if (disabled || e.target instanceof HTMLInputElement) return;
          e.preventDefault();
          e.stopPropagation();
          const rect = e.currentTarget.closest('.otv-flow-wrap')?.getBoundingClientRect();
          if (!rect) return;
          onMenu(groups.menuFor(group.nodeIds, e.clientX - rect.left, e.clientY - rect.top, group.name));
        }}>
        <div className="otv-group-title" title={group.name}
          onDoubleClick={e => { e.stopPropagation(); if (!disabled) setEditing(group.id); }}>
          {editing === group.id ? (
            <input autoFocus aria-label={t.rename} defaultValue={group.name} onFocus={e => e.target.select()}
              onKeyDown={e => {
                e.stopPropagation();
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur();
                if (e.key === 'Escape') { e.currentTarget.value = group.name; e.currentTarget.blur(); }
              }}
              onBlur={e => {
                setEditing(undefined);
                const name = e.target.value.trim();
                if (name && name !== group.name) groups.rename(group, name);
              }} />
          ) : group.name}
        </div>
        {selected && (['nw', 'ne', 'sw', 'se'] as const).map(corner => (
          <span key={corner} className="otv-group-corner" data-corner={corner}
            onPointerDown={e => begin(e, group, corner)} />
        ))}
      </div>
    );
  });
  const bounds = groups.multiBounds;
  if (!bounds) return surfaces;
  const pad = 6 / zoom;
  return <>
    {surfaces}
    <div className="otv-groups-selection" aria-hidden="true" style={{
      left: bounds.x - pad, top: bounds.y - pad, width: bounds.width + 2 * pad, height: bounds.height + 2 * pad,
      borderRadius: 8 / zoom, outlineWidth: 1 / zoom,
    }} />
  </>;
}
