import type { CSSProperties } from 'react';
import type { NodeType } from '../../../../shared/types.ts';

export function estimateDockHeight(type: NodeType) {
  switch (type) {
    case 'image':
    case 'video':
      return 224;
    case 'audio':
      return 240;
    case 'stage3d':
      return 124;
    case 'editor':
      return 84;
    default:
      return 184;
  }
}

export interface DockAnchor {
  style?: CSSProperties;
  panUp?: number;
  fitBottom?: number;
  needsRoom?: boolean;
  placement: 'bottom' | 'top';
  popoverDirection: 'up' | 'down';
}

export interface DockAnchorInput {
  type: NodeType;
  x: number;
  y: number;
  width: number;
  height: number;
  viewport: { x: number; y: number; zoom: number };
  stageW: number;
  stageH: number;
  barTop: number;
}

const DEFAULT_ANCHOR: DockAnchor = { style: undefined, placement: 'bottom', popoverDirection: 'up' };

export function computeDockAnchor(input: DockAnchorInput): DockAnchor {
  const { type, viewport, stageW, stageH } = input;
  if (!stageW || !stageH) return DEFAULT_ANCHOR;
  const nodeWidth = input.width;
  const nodeCenterX = input.x * viewport.zoom + viewport.x + (nodeWidth / 2) * viewport.zoom;
  const nodeTopY = input.y * viewport.zoom + viewport.y;
  const nodeBottomY = nodeTopY + input.height * viewport.zoom;

  const dockHalfW = Math.min(370, (stageW - 32) / 2);
  const clampedLeft = Math.min(Math.max(nodeCenterX, dockHalfW + 16), stageW - dockHalfW - 16);

  const visualDock = type === 'image' || type === 'video';
  const isStage3D = type === 'stage3d';
  const bottomSafeEdge = Math.floor(Math.min(stageH - 60, (input.barTop || stageH) - 12));
  const estimatedDockH = Math.min(estimateDockHeight(type), Math.max(40, bottomSafeEdge - 100));
  const gap = 8;
  // Clear the floating eyebrow title (~30px*zoom) and 36px NodeActions toolbar above the card.
  const topClearance = Math.round(30 * viewport.zoom) + 56;
  const belowTop = Math.max(16, Math.ceil(nodeBottomY + gap));
  const roomBelow = bottomSafeEdge - belowTop;
  const spaceAbove = nodeTopY - topClearance - 12;
  const compactHeight = Math.min(isStage3D ? 96 : 200, estimatedDockH);
  const panUp = Math.min(Math.max(0, estimatedDockH - roomBelow), Math.max(0, nodeTopY - 44));
  const fitBottom = stageH - bottomSafeEdge + estimatedDockH + gap;
  const flipAbove = spaceAbove >= estimatedDockH && roomBelow < estimatedDockH;
  if (flipAbove || (roomBelow < compactHeight && spaceAbove >= compactHeight)) {
    const clampedTop = Math.min(nodeTopY - topClearance, bottomSafeEdge);
    const dockTopEdge = clampedTop - estimatedDockH;
    const spaceBelowDock = stageH - clampedTop - 16;
    const spaceAboveDock = dockTopEdge - 12;
    const popoverDirection: 'up' | 'down' =
      spaceBelowDock >= 240 || spaceBelowDock >= spaceAboveDock ? 'down' : 'up';
    const availablePopoverSpace = popoverDirection === 'down' ? spaceBelowDock : spaceAboveDock;
    const popoverMaxHeight = Math.max(148, Math.min(280, Math.floor(availablePopoverSpace - 14)));
    return {
      placement: 'top',
      panUp: !flipAbove && roomBelow + panUp > spaceAbove ? panUp : 0,
      fitBottom: !flipAbove && roomBelow + panUp < estimatedDockH ? fitBottom : undefined,
      popoverDirection,
      style: {
        left: `${Math.round(clampedLeft)}px`,
        top: `${Math.round(clampedTop)}px`,
        bottom: 'auto',
        transform: 'translate(-50%, -100%)',
        '--otv-dock-max-h': `${Math.floor(clampedTop - 8)}px`,
        '--otv-dock-popover-max-h': `${popoverMaxHeight}px`,
      } as CSSProperties,
    };
  }

  // Reserve 24px for connection handles and 12px at the canvas edge when docking beside the card.
  if (roomBelow < compactHeight) {
    const right = nodeCenterX <= stageW / 2;
    const halfCard = (nodeWidth * viewport.zoom) / 2;
    const sideSpace = (right ? stageW - nodeCenterX : nodeCenterX) - halfCard;
    const width = Math.min(540, stageW - 24, Math.floor(sideSpace - 36));
    if (width >= (isStage3D ? 156 : 220)) {
      return {
        placement: 'bottom',
        panUp: roomBelow + panUp >= estimatedDockH ? panUp : Math.min(panUp, Math.max(0, -roomBelow)),
        fitBottom: visualDock && width < 330 ? fitBottom : undefined,
        popoverDirection: 'down',
        style: {
          left: right ? stageW - width - 12 : 12,
          top: 16,
          bottom: 'auto',
          width,
          transform: 'none',
          '--otv-dock-max-h': `${bottomSafeEdge - 16}px`,
        } as CSSProperties,
      };
    }
  }
  const clampedTop = belowTop + Math.min(6, Math.max(0, roomBelow - estimatedDockH));
  const spaceAboveDock = clampedTop - 12;
  const spaceBelowDock = stageH - (clampedTop + estimatedDockH) - 16;
  const popoverDirection: 'up' | 'down' =
    spaceAboveDock >= 240 || spaceAboveDock >= spaceBelowDock ? 'up' : 'down';
  const availablePopoverSpace = popoverDirection === 'up' ? spaceAboveDock : spaceBelowDock;
  const popoverMaxHeight = Math.max(148, Math.min(280, Math.floor(availablePopoverSpace - 14)));
  return {
    placement: 'bottom',
    panUp,
    fitBottom: roomBelow + panUp < estimatedDockH ? fitBottom : undefined,
    needsRoom: roomBelow < compactHeight && (panUp > 0 || viewport.zoom > 0.08),
    popoverDirection,
    style: {
      left: `${Math.round(clampedLeft)}px`,
      top: `${Math.round(clampedTop)}px`,
      bottom: 'auto',
      transform: 'translateX(-50%)',
      '--otv-dock-max-h': `${Math.max(0, bottomSafeEdge - clampedTop)}px`,
      '--otv-dock-popover-max-h': `${popoverMaxHeight}px`,
    } as CSSProperties,
  };
}
