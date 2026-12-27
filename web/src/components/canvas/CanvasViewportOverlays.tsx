import React, { useCallback, useEffect, useMemo } from 'react';
import { useReactFlow, useStore, useViewport, type Node, type ReactFlowState } from '@xyflow/react';
import { getDefaultNodeDimensions } from '@shared/canvas-graph';
import type { CanvasNode } from '@shared/types';
import type { CanvasScrollbarMode } from '@/utils/canvasInput';
import { CanvasBottomBar } from './CanvasBottomBar';
import { CanvasScrollbars } from './CanvasScrollbars';
import { MultiSelectBar, type MultiSelectBarProps } from './MultiSelectBar';
import { NodeParamDock } from './NodeParamDock';
import { computeDockAnchor } from './dockAnchor';
import { groupToolbarPosition } from './groupFocusViewport';

// Isolates per-frame viewport subscriptions so panning and zooming never re-render CanvasInner.

interface StageSize {
  w: number;
  h: number;
  barTop: number;
}

export function CanvasSelectionBar({
  stageWidth, stageHeight, ...props
}: MultiSelectBarProps & { stageWidth: number; stageHeight: number }) {
  const { grouping } = props;
  const frame = grouping?.multiBounds ?? grouping?.frames.find(f => f.group === grouping.selected);
  // The regular multi-select bar stays fixed while the canvas moves.
  const transform = useStore(s => frame ? s.transform : null);
  if (!transform) return <MultiSelectBar {...props} />;
  const [x, y, zoom] = transform;
  const style = groupToolbarPosition(frame, { x, y, zoom }, stageWidth, stageHeight, !!grouping?.multiBounds);
  return style === null ? null : <MultiSelectBar {...props} style={style} />;
}

interface SelectedNodeDockOverlayProps {
  node: CanvasNode;
  measuredWidth?: number;
  measuredHeight?: number;
  stageRef: React.RefObject<HTMLDivElement | null>;
  noticeRef: React.RefObject<HTMLDivElement | null>;
  stageSize: StageSize;
  fitRevision: number;
  focusNodeId: string | null;
  minimapVisible: boolean;
  invalidNodeId?: string;
}

export const SelectedNodeDockOverlay = React.memo(function SelectedNodeDockOverlay({
  node,
  measuredWidth,
  measuredHeight,
  stageRef,
  noticeRef,
  stageSize,
  fitRevision,
  focusNodeId,
  minimapVisible,
  invalidNodeId,
}: SelectedNodeDockOverlayProps) {
  const reactFlow = useReactFlow();
  const viewport = useViewport();
  const fallback = getDefaultNodeDimensions(node.type, node.data.aspectRatio);
  const width = measuredWidth ?? fallback.width;
  const height = measuredHeight ?? fallback.height;

  const { type, position: { x, y } } = node;
  const { barTop } = stageSize;
  const stage = stageRef.current;
  const rect = stage && !(stageSize.w && stageSize.h) ? stage.getBoundingClientRect() : null;
  const stageW = stage ? stageSize.w || rect?.width || 0 : 0;
  const stageH = stage ? stageSize.h || rect?.height || 0 : 0;
  const dockAnchor = useMemo(
    () => computeDockAnchor({ type, x, y, width, height, viewport, stageW, stageH, barTop }),
    [type, x, y, width, height, viewport, stageW, stageH, barTop],
  );

  React.useLayoutEffect(() => {
    const stageEl = stageRef.current;
    if (!minimapVisible || !stageEl) return;
    const map = stageEl.querySelector<HTMLElement>('.otv-minimap');
    const dock = stageEl.querySelector('.otv-param-dock-wrap');
    const bar = stageEl.querySelector('.otv-canvas-bottom-bar');
    if (!map || !dock || !bar) return;
    const place = () => {
      const frame = stageEl.getBoundingClientRect();
      const panel = dock.getBoundingClientRect();
      const bottom = bar.getBoundingClientRect().top - 16;
      const blocked = panel.right + 8 > frame.right - 16 - map.offsetWidth && panel.bottom + 8 > bottom - map.offsetHeight;
      const quick = stageEl.parentElement?.querySelector('.otv-quick-edit');
      const top = Math.max(
        frame.top + 12,
        noticeRef.current?.getBoundingClientRect().bottom ?? 0,
        (quick?.getBoundingClientRect().bottom ?? 0) + 8,
      );
      const leftFree = panel.left - frame.left >= map.offsetWidth + 24;
      map.style.inset = !blocked
        ? ''
        : leftFree
          ? `auto auto ${frame.bottom - bottom}px 16px`
          : `${top - frame.top}px 16px auto auto`;
    };
    place();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    observer?.observe(dock);
    return () => {
      observer?.disconnect();
      map.style.removeProperty('inset');
    };
  }, [minimapVisible, dockAnchor, invalidNodeId, stageRef, noticeRef]);

  const makeDockRoom = React.useEffectEvent(() => {
    if (focusNodeId) return;
    const current = reactFlow.getViewport();
    const anchor = computeDockAnchor({ type, x, y, width, height, viewport: current, stageW, stageH, barTop });
    if (anchor.fitBottom) {
      void reactFlow.fitView({
        nodes: [{ id: node.id }],
        maxZoom: current.zoom,
        padding: { top: '44px', bottom: `${anchor.fitBottom}px`, x: '24px' },
      });
      return;
    }
    const shift = anchor.panUp ?? 0;
    if (shift > 0) void reactFlow.setViewport({ ...current, y: current.y - shift });
  });

  React.useLayoutEffect(() => {
    if (measuredHeight) makeDockRoom();
  }, [node.id, measuredHeight, stageSize, fitRevision]);

  useEffect(() => {
    if (!dockAnchor.needsRoom || !measuredHeight) return;
    const timer = window.setTimeout(() => makeDockRoom(), 120);
    return () => window.clearTimeout(timer);
  }, [dockAnchor.needsRoom, measuredHeight, viewport]);

  return (
    <NodeParamDock
      key={node.id}
      node={node}
      anchorStyle={dockAnchor.style}
      placement={dockAnchor.placement}
      popoverDirection={dockAnchor.popoverDirection}
    />
  );
});

interface CanvasOverlayScrollbarsProps {
  stageRef: React.RefObject<HTMLDivElement | null>;
  nodes: Pick<Node, 'position' | 'measured'>[];
  mode: CanvasScrollbarMode;
}

const CanvasOverlayScrollbarsSubscriber = React.memo(function CanvasOverlayScrollbarsSubscriber({
  stageRef,
  nodes,
  mode,
}: CanvasOverlayScrollbarsProps) {
  const reactFlow = useReactFlow();
  const viewport = useViewport();
  const onSetViewport = useCallback(
    (next: { x: number; y: number; zoom: number }) => void reactFlow.setViewport(next),
    [reactFlow],
  );
  return (
    <CanvasScrollbars
      stageRef={stageRef}
      nodes={nodes}
      viewport={viewport}
      mode={mode}
      onSetViewport={onSetViewport}
    />
  );
});

export const CanvasOverlayScrollbars = React.memo(function CanvasOverlayScrollbars(
  props: CanvasOverlayScrollbarsProps,
) {
  if (props.mode === 'hidden' || props.nodes.length === 0) return null;
  return <CanvasOverlayScrollbarsSubscriber {...props} />;
});

type CanvasZoomBottomBarProps = Omit<
  React.ComponentProps<typeof CanvasBottomBar>,
  'zoomPercent' | 'onSetZoom' | 'onFitView'
>;

const selectZoomPercent = (s: ReactFlowState) => Math.round(s.transform[2] * 100);

export const CanvasZoomBottomBar = React.memo(function CanvasZoomBottomBar(props: CanvasZoomBottomBarProps) {
  const reactFlow = useReactFlow();
  const zoomPercent = useStore(selectZoomPercent);
  const onSetZoom = useCallback(
    (zoom: number, immediate?: boolean) => void reactFlow.zoomTo(zoom, { duration: immediate ? 0 : 200 }),
    [reactFlow],
  );
  const onFitView = useCallback(() => void reactFlow.fitView({ padding: 0.2, duration: 250 }), [reactFlow]);
  return <CanvasBottomBar {...props} zoomPercent={zoomPercent} onSetZoom={onSetZoom} onFitView={onFitView} />;
});
