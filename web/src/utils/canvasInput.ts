import { getHost, type ClientPlatform } from '../host.ts';
export type { ClientPlatform } from '../host.ts';
export type CanvasInputMode = 'auto' | 'trackpad' | 'mouse';
export type CanvasScrollbarMode = 'auto' | 'always' | 'hidden';
export type WheelAction = 'pan' | 'horizontal-pan' | 'zoom';

export function detectClientPlatform(): ClientPlatform {
  return getHost().platform;
}

export function getModKeyLabel(platform: ClientPlatform = detectClientPlatform()): string {
  return platform === 'darwin' ? '⌘' : 'Ctrl';
}

export function getAltKeyLabel(platform: ClientPlatform = detectClientPlatform()): string {
  return platform === 'darwin' ? '⌥' : 'Alt';
}

export function normalizeWheelDeltas(
  e: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode'>,
): { dx: number; dy: number } {
  const factor = e.deltaMode === 1 ? 24 : e.deltaMode === 2 ? 320 : 1;
  return {
    dx: (Number.isFinite(e.deltaX) ? e.deltaX : 0) * factor,
    dy: (Number.isFinite(e.deltaY) ? e.deltaY : 0) * factor,
  };
}

export function createWheelClassifier() {
  const GESTURE_LOCK_MS = 450;
  let lastKind: 'trackpad' | 'mouse' | null = null;
  let lastTimestamp = 0;

  return (
    e: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'timeStamp'>,
    mode: CanvasInputMode,
    platform: ClientPlatform,
  ): WheelAction => {
    if (e.ctrlKey || e.metaKey) return 'zoom';
    if (e.shiftKey && Math.abs(e.deltaY) > 0 && Math.abs(e.deltaX) < 1) {
      return 'horizontal-pan';
    }
    if (mode === 'trackpad') return 'pan';
    if (mode === 'mouse') return 'zoom';

    const now = typeof e.timeStamp === 'number' && e.timeStamp > 0 ? e.timeStamp : Date.now();
    const elapsed = now - lastTimestamp;
    const withinBurst = lastKind !== null && elapsed >= 0 && elapsed < GESTURE_LOCK_MS;
    const absY = Math.abs(e.deltaY);
    const absX = Math.abs(e.deltaX);
    const isPixelMode = e.deltaMode === 0;

    if (absX === 0 && absY === 0) {
      return lastKind === 'mouse' ? 'zoom' : 'pan';
    }

    if (withinBurst && lastKind) {
      if (lastKind === 'mouse') {
        if (isPixelMode && (absX >= 2 || (absX > 0 && absY > 0) || (absY > 0 && !Number.isInteger(e.deltaY)))) {
          lastKind = 'trackpad';
          lastTimestamp = now;
          return 'pan';
        }
        lastTimestamp = now;
        return 'zoom';
      }

      const discreteMouseTick =
        !isPixelMode ||
        (absX === 0 &&
          elapsed >= 120 &&
          (absY === 100 || absY === 120 || absY === 53 || absY === 106));
      if (discreteMouseTick) {
        lastKind = 'mouse';
        lastTimestamp = now;
        return 'zoom';
      }
      lastTimestamp = now;
      return 'pan';
    }

    const strongTrackpad =
      isPixelMode &&
      (absX >= 0.5 || (absY > 0 && (!Number.isInteger(e.deltaY) || absY < 40)));

    const strongMouse =
      !isPixelMode ||
      (absX === 0 &&
        absY >= 40 &&
        (absY % 100 === 0 ||
          absY % 120 === 0 ||
          absY === 53 ||
          absY === 106 ||
          (platform !== 'darwin' && Number.isInteger(e.deltaY) && absY >= 48)));

    if (strongTrackpad) {
      lastKind = 'trackpad';
      lastTimestamp = now;
      return 'pan';
    }

    if (strongMouse) {
      lastKind = 'mouse';
      lastTimestamp = now;
      return 'zoom';
    }

    lastTimestamp = now;
    const fallbackKind = platform === 'darwin' ? 'trackpad' : 'mouse';
    lastKind = fallbackKind;
    return fallbackKind === 'trackpad' ? 'pan' : 'zoom';
  };
}

const DOUBLE_CLICK_EXCLUDED_SELECTOR = [
  '.react-flow__node',
  '.react-flow__edge',
  '.react-flow__edge-interaction',
  '.react-flow__nodesselection-rect',
  '.react-flow__minimap',
  '.otv-minimap',
  '.otv-canvas-sb-track-x',
  '.otv-canvas-sb-track-y',
  '.otv-param-dock-wrap',
  '.otv-dock-popover',
  '.otv-dock-expanded-backdrop',
  '.otv-canvas-bottom-bar',
  '.otv-multiselect-bar',
  '.otv-quick-connect-menu',
  '.otv-ctx-menu',
  '.otv-spawn-picker',
  '.otv-empty-canvas-box',
  '.otv-toast-stack',
  '.otv-node-actions',
  '[role="dialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  'button',
  'input',
  'textarea',
  'select',
  '[contenteditable="true"]',
].join(', ');

export function isBlankPaneDoubleClickTarget(
  target: EventTarget | null,
  clientX: number,
  clientY: number,
  lastDown: { x: number; y: number; time: number } | null,
): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.closest('.react-flow__pane') || el.closest(DOUBLE_CLICK_EXCLUDED_SELECTOR)) {
    return false;
  }
  if (lastDown && Date.now() - lastDown.time < 700 && Math.hypot(clientX - lastDown.x, clientY - lastDown.y) > 8) {
    return false;
  }
  return true;
}

export function shouldYieldWheelToTarget(
  target: HTMLElement | null,
  e: WheelEvent,
  stageEl: HTMLElement,
): boolean {
  if (!target) return false;
  const nowheelEl = target.closest('.nowheel');
  const nodeEl = target.closest('.react-flow__node');
  if (e.ctrlKey || e.metaKey) return Boolean(nowheelEl && !nodeEl);
  if (nowheelEl) return true;
  if (nodeEl) {
    const wantsY = !e.shiftKey && Math.abs(e.deltaY) > 0 && Math.abs(e.deltaY) >= Math.abs(e.deltaX);
    const wantsX = Math.abs(e.deltaX) > 0 || (e.shiftKey && Math.abs(e.deltaY) > 0);
    let cur: HTMLElement | null = target;
    while (cur && cur !== stageEl) {
      const canScrollY = cur.scrollHeight > cur.clientHeight + 1;
      const canScrollX = cur.scrollWidth > cur.clientWidth + 1;
      if (canScrollY || canScrollX) {
        if (cur.tagName === 'TEXTAREA') {
          if ((wantsY && canScrollY) || (wantsX && canScrollX)) return true;
        } else {
          const style = window.getComputedStyle(cur);
          const scrollYAllowed =
            wantsY && canScrollY && (style.overflowY === 'auto' || style.overflowY === 'scroll' || style.overflowY === 'overlay');
          const scrollXAllowed =
            wantsX && canScrollX && (style.overflowX === 'auto' || style.overflowX === 'scroll' || style.overflowX === 'overlay');
          if (scrollYAllowed || scrollXAllowed) return true;
        }
      }
      if (cur === nodeEl) break;
      cur = cur.parentElement;
    }
  }
  return false;
}

export function attachCanvasWheelEngine(options: {
  el: HTMLElement;
  getViewport: () => { x: number; y: number; zoom: number };
  setViewport: (vp: { x: number; y: number; zoom: number }) => void;
  getInputMode: () => CanvasInputMode;
  clientPlatform: ClientPlatform;
  classifyWheel: ReturnType<typeof createWheelClassifier>;
  onInteract: () => void;
}): () => void {
  const { el, getViewport, setViewport, getInputMode, clientPlatform, classifyWheel, onInteract } = options;
  let lastGestureScale = 1;
  let rafId = 0;
  let pendingPanX = 0;
  let pendingPanY = 0;
  let pendingZoomFactor = 1;
  let lastClientX = 0;
  let lastClientY = 0;
  let menusDismissedInBurst = false;

  const flushWheel = () => {
    rafId = 0;
    menusDismissedInBurst = false;
    const vp = getViewport();
    let nextX = vp.x - pendingPanX;
    let nextY = vp.y - pendingPanY;
    let nextZoom = vp.zoom;

    if (pendingZoomFactor !== 1) {
      const rect = el.getBoundingClientRect();
      const cursorX = lastClientX - rect.left;
      const cursorY = lastClientY - rect.top;
      nextZoom = Math.min(3.0, Math.max(0.08, vp.zoom * pendingZoomFactor));
      const scaleRatio = nextZoom / vp.zoom;
      nextX = cursorX - (cursorX - nextX) * scaleRatio;
      nextY = cursorY - (cursorY - nextY) * scaleRatio;
    }

    pendingPanX = 0;
    pendingPanY = 0;
    pendingZoomFactor = 1;

    if (nextX !== vp.x || nextY !== vp.y || nextZoom !== vp.zoom) {
      setViewport({ x: nextX, y: nextY, zoom: nextZoom });
    }
  };

  const onWheel = (e: WheelEvent) => {
    const target = e.target as HTMLElement | null;
    if (shouldYieldWheelToTarget(target, e, el)) {
      if (target?.closest('.react-flow__node')) {
        // Prevent React Flow's d3-zoom preventScrolling handler from blocking native node scrollables.
        e.stopPropagation();
      }
      return;
    }

    e.preventDefault();
    e.stopPropagation();
    if (!menusDismissedInBurst) {
      menusDismissedInBurst = true;
      onInteract();
    }

    const action = classifyWheel(e, getInputMode(), clientPlatform);
    const { dx, dy } = normalizeWheelDeltas(e);

    if (action === 'pan') {
      pendingPanX += dx;
      pendingPanY += dy;
    } else if (action === 'horizontal-pan') {
      const horiz = Math.abs(dx) > Math.abs(dy) ? dx : dy;
      pendingPanX += horiz;
    } else {
      const sensitivity = e.ctrlKey || e.metaKey ? 0.01 : 0.0022;
      pendingZoomFactor *= Math.exp(-dy * sensitivity);
      lastClientX = e.clientX;
      lastClientY = e.clientY;
    }

    if (!rafId) {
      rafId = window.requestAnimationFrame(flushWheel);
    }
  };

  const onGestureStart = (e: Event) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('.nowheel')) return;
    e.preventDefault();
    onInteract();
    lastGestureScale = (e as unknown as { scale?: number }).scale ?? 1;
  };

  const onGestureChange = (e: Event) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('.nowheel')) return;
    e.preventDefault();
    const ge = e as unknown as { scale?: number; clientX?: number; clientY?: number };
    const scale = ge.scale ?? 1;
    const factor = lastGestureScale > 0 ? scale / lastGestureScale : 1;
    lastGestureScale = scale;
    if (!Number.isFinite(factor) || factor === 1) return;

    const vp = getViewport();
    const rect = el.getBoundingClientRect();
    const cursorX = (ge.clientX ?? rect.left + rect.width / 2) - rect.left;
    const cursorY = (ge.clientY ?? rect.top + rect.height / 2) - rect.top;
    const nextZoom = Math.min(3.0, Math.max(0.08, vp.zoom * factor));
    const ratio = nextZoom / vp.zoom;
    setViewport({
      x: cursorX - (cursorX - vp.x) * ratio,
      y: cursorY - (cursorY - vp.y) * ratio,
      zoom: nextZoom,
    });
  };

  el.addEventListener('wheel', onWheel, { passive: false, capture: true });
  el.addEventListener('gesturestart', onGestureStart, { passive: false });
  el.addEventListener('gesturechange', onGestureChange, { passive: false });
  return () => {
    if (rafId) window.cancelAnimationFrame(rafId);
    el.removeEventListener('wheel', onWheel, { capture: true });
    el.removeEventListener('gesturestart', onGestureStart);
    el.removeEventListener('gesturechange', onGestureChange);
  };
}
