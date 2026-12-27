// Leave screen-space room for the group title, handles and toolbar, even at low zoom.
export function groupFocusViewport(
  frame: { x: number; y: number; width: number; height: number },
  width: number, height: number, leftInset: number,
) {
  const top = 88, bottom = 16;
  const zoom = Math.max(0.08, Math.min(1,
    (width - leftInset - 40) / frame.width,
    (height - top - bottom) / frame.height,
  ));
  return {
    zoom,
    x: (width + leftInset) / 2 - (frame.x + frame.width / 2) * zoom,
    y: (height + top - bottom) / 2 - (frame.y + frame.height / 2) * zoom,
  };
}

// A plain node selection uses the default toolbar. An offscreen group has no toolbar.
export function groupToolbarPosition(
  frame: { x: number; y: number; width: number; height: number } | undefined,
  viewport: { x: number; y: number; zoom: number },
  width: number, height: number, multi: boolean,
) {
  if (!frame) return;
  const left = frame.x * viewport.zoom + viewport.x;
  const right = left + frame.width * viewport.zoom;
  const top = frame.y * viewport.zoom + viewport.y;
  const bottom = top + frame.height * viewport.zoom;
  // The title extends 28 screen pixels above the frame regardless of zoom.
  if (right <= 0 || left >= width || bottom <= 0 || top - 28 >= height) return null;
  const center = (left + right) / 2;
  const inset = Math.min(width / 2, multi ? 180 : 175);
  return {
    left: Math.max(inset, Math.min(width - inset, center)),
    top: top >= 78 ? Math.min(height - 50, top - 76) : bottom + 56 < height ? Math.max(8, bottom + 8) : 8,
  };
}
