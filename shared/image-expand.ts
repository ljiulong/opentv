import { maskPixelLimit } from './image-mask.ts';

export interface Rect { x: number; y: number; width: number; height: number }
export interface Size { width: number; height: number }
export type Edge = 'left' | 'right' | 'top' | 'bottom';

/** Marks a node whose first input is an original picture padded with an empty border. */
export interface ImageExpand {
  source: string;
  picture: Rect;
  crop?: Rect;
}

export interface RatioChoice { aspectRatio: string; value: number }

// Keep the padded PNG well inside the upload limits of edit endpoints.
const maxCanvasPixels = Math.min(8_294_400, maskPixelLimit);
const maxCanvasEdge = 4096;
const maxGrowth = 4;

export function ratioValue(ratio: string) {
  const [width, height] = ratio.split(/[:x]/).map(Number);
  return width > 0 && height > 0 ? width / height : undefined;
}

/** The smallest frame with this ratio that holds the frame, centred on it. */
export function fitRatio(frame: Rect, ratio: number): Rect {
  const width = Math.max(frame.width, frame.height * ratio);
  const height = width / ratio;
  return { x: frame.x + (frame.width - width) / 2, y: frame.y + (frame.height - height) / 2, width, height };
}

/** Moves the chosen edges outwards or back. The picture itself, at 0,0, always stays inside. */
export function dragFrame(frame: Rect, picture: Size, edges: readonly Edge[], dx: number, dy: number): Rect {
  const reach = Math.max(picture.width, picture.height) * maxGrowth;
  let left = frame.x;
  let top = frame.y;
  let right = frame.x + frame.width;
  let bottom = frame.y + frame.height;
  if (edges.includes('left')) left = Math.min(0, Math.max(-reach, left + dx));
  if (edges.includes('top')) top = Math.min(0, Math.max(-reach, top + dy));
  if (edges.includes('right')) right = Math.max(picture.width, Math.min(picture.width + reach, right + dx));
  if (edges.includes('bottom')) bottom = Math.max(picture.height, Math.min(picture.height + reach, bottom + dy));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * Models only return certain ratios. Pad to the closest one that holds the chosen frame,
 * and cut the finished picture back to the frame afterwards.
 */
export function planExpansion(picture: Size, frame: Rect, choices: readonly RatioChoice[]) {
  let best = { aspectRatio: 'auto', area: frame };
  let smallest = Infinity;
  for (const { aspectRatio, value } of choices) {
    const area = fitRatio(frame, value);
    const pixels = area.width * area.height;
    if (pixels < smallest) {
      smallest = pixels;
      best = { aspectRatio, area };
    }
  }
  const { aspectRatio, area } = best;
  const scale = Math.min(1, Math.sqrt(maxCanvasPixels / (area.width * area.height)),
    maxCanvasEdge / Math.max(area.width, area.height));
  const canvas = { width: Math.floor(area.width * scale), height: Math.floor(area.height * scale) };
  const place = (rect: Rect): Rect => {
    // A very thin picture still needs one pixel, or the server could not place it back.
    const x = Math.min(canvas.width - 1, Math.max(0, Math.round((rect.x - area.x) * scale)));
    const y = Math.min(canvas.height - 1, Math.max(0, Math.round((rect.y - area.y) * scale)));
    return {
      x, y,
      width: Math.min(canvas.width - x, Math.max(1, Math.round(rect.width * scale))),
      height: Math.min(canvas.height - y, Math.max(1, Math.round(rect.height * scale))),
    };
  };
  const cut = place(frame);
  const whole = canvas.width - cut.width <= 2 && canvas.height - cut.height <= 2;
  return { aspectRatio, canvas, picture: place({ x: 0, y: 0, width: picture.width, height: picture.height }), crop: whole ? undefined : cut };
}

/** Width of the band where the original fades into the new area. */
export function blendWidth(picture: Size) {
  return Math.max(2, Math.min(24, Math.round(Math.min(picture.width, picture.height) * 0.015)));
}

export function insideCanvas(rect: Rect | undefined, canvas: Size): rect is Rect {
  return !!rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isInteger) && rect.x >= 0 && rect.y >= 0 &&
    rect.width > 0 && rect.height > 0 && rect.x + rect.width <= canvas.width && rect.y + rect.height <= canvas.height;
}
