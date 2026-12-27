import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { blendWidth, insideCanvas, type ImageExpand, type Rect } from '../../shared/image-expand.ts';
import type { AssetRef, CanvasNode } from '../../shared/types.ts';
import { resolveInputAsset, type ProjectAccess } from '../projects/source-access.ts';
import type { ProjectStore } from '../projects/store.ts';
import type { ImageEditInputs } from '../workflows/image-inputs.ts';
import { runCommand as run } from '../child-processes.ts';
import { mkdtemp, rm, writeFile } from '../projects/project-files.ts';
import { resolveMediaBinaries, stillImageDemuxer } from './ffmpeg.ts';
import { probeImageBufferDimensions } from './image-dimensions.ts';

// Models round their output to whole blocks. Beyond this, the picture was composed again.
const shapeTolerance = 0.03;
// A small overall shift is the model's tone. Anything larger means it painted something else.
const toneRange = { min: 0.8, max: 1.25 };

function cropFilter({ width, height, x, y }: Rect) {
  return `crop=${width}:${height}:${x}:${y}`;
}

async function averageColor(ffmpeg: string, input: string[], filter: string, signal?: AbortSignal) {
  const { stdout } = await run(ffmpeg, ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file,pipe', ...input,
    '-vf', `${filter},format=gbrap16le,scale=1:1:flags=area,format=rgba64le`, '-frames:v', '1', '-f', 'rawvideo', 'pipe:1',
  ], { encoding: 'buffer', timeout: 60_000, signal });
  return [0, 2, 4, 6].map(offset => stdout.readUInt16LE(offset));
}

/** The model repainted the original too, so both versions show how far its colours drifted. */
function toneFilter([...original]: number[], repainted: number[]) {
  // Transparent pixels have no colour to compare.
  if (original.pop()! < 0xfe00) return '';
  const gains = original.map((value, channel) => value / Math.max(1, repainted[channel]));
  if (gains.some(gain => gain < toneRange.min || gain > toneRange.max)) return '';
  const [red, green, blue] = gains.map(gain => gain.toFixed(4));
  return `,colorchannelmixer=rr=${red}:gg=${green}:bb=${blue}`;
}

/**
 * Edit models redraw the whole picture, even outside the mask. Match the new area to the original
 * colours, place the original pixels back, fade the seam, then cut to the frame the user chose.
 * Returns undefined when the result has another shape and the original would not line up.
 */
export async function restoreOriginal(output: Buffer, paddedPath: string, expand: ImageExpand, signal?: AbortSignal) {
  const padded = await readFile(paddedPath);
  const canvas = probeImageBufferDimensions(padded);
  const result = probeImageBufferDimensions(output);
  const { picture, crop } = expand;
  if (!canvas || !result || !insideCanvas(picture, canvas) || (crop && !insideCanvas(crop, canvas))) return;
  const shape = (result.width / result.height) / (canvas.width / canvas.height);
  if (Math.abs(shape - 1) > shapeTolerance) return;
  const { ffmpeg } = await resolveMediaBinaries();
  if (!ffmpeg) return;

  const band = blendWidth(picture);
  const visible = crop ?? { x: 0, y: 0, ...canvas };
  // Only edges that meet the new area fade. An edge on the border of the finished picture stays solid.
  const fades = [
    picture.x > visible.x && 'X+1',
    picture.y > visible.y && 'Y+1',
    picture.x + picture.width < visible.x + visible.width && 'W-X',
    picture.y + picture.height < visible.y + visible.height && 'H-Y',
  ].filter(Boolean).map(distance => `(${distance})/${band}`);
  const alpha = fades.reduce((all, fade) => `min(${all},${fade})`, '1');
  const resize = `scale=${canvas.width}:${canvas.height}:flags=lanczos`;

  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-expand-'));
  try {
    const input = path.join(dir, 'result');
    const target = path.join(dir, 'expanded.png');
    await writeFile(input, output);
    const [demuxer, paddedDemuxer] = await Promise.all([input, paddedPath].map(stillImageDemuxer));
    if (!demuxer || !paddedDemuxer) return;
    const repainted = ['-f', demuxer, '-i', input];
    const original = ['-f', paddedDemuxer, '-i', paddedPath];
    const tone = toneFilter(await averageColor(ffmpeg, original, cropFilter(picture), signal),
      await averageColor(ffmpeg, repainted, `${resize},${cropFilter(picture)}`, signal));
    const filter = [
      `[0:v]${resize},format=gbrp${tone}[new]`,
      `[1:v]format=gbrap,${cropFilter(picture)},geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*${alpha}':i=nearest[old]`,
      `[new][old]overlay=${picture.x}:${picture.y}:format=gbrp${crop ? `,${cropFilter(crop)}` : ''},format=rgb24[out]`,
    ].join(';');
    await run(ffmpeg, ['-v', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file', ...repainted, ...original,
      '-filter_complex', filter, '-map', '[out]', '-frames:v', '1', '-update', '1', target,
    ], { timeout: 60_000, maxBuffer: 2 * 1024 * 1024, signal });
    return await readFile(target);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

type ExpandedImage<T> = T & { originalMissing?: true };

/** The model was already paid for, so a picture that cannot be restored is kept as it came back. */
export async function restoreExpanded<T extends { buffer: Buffer; mimeType?: string; filename?: string }>(
  images: T[], input: ImageEditInputs['expandInput'], signal?: AbortSignal,
): Promise<{ images: ExpandedImage<T>[]; missed?: true }> {
  if (!input) return { images };
  let missed: true | undefined;
  const restored: ExpandedImage<T>[] = [];
  for (const image of images) {
    const buffer = await restoreOriginal(image.buffer, input.path, input.expand, signal).catch((error: unknown) => {
      // The message of a failed command holds local paths.
      const code = (error as NodeJS.ErrnoException)?.code ?? 'unknown';
      if (!signal?.aborted) console.warn(`Could not place the original picture back (code ${code}).`);
      return undefined;
    });
    if (!buffer) missed = true;
    restored.push(buffer ? { ...image, buffer, mimeType: 'image/png', filename: undefined } : { ...image, originalMissing: true });
  }
  return { images: restored, missed };
}

/** The geometry a recovered order was submitted with. A lost source leaves the result as it came back. */
export async function submittedExpand(store: ProjectStore, projectId: string, expand: ImageExpand | undefined,
  canAccessProject?: ProjectAccess): Promise<ImageEditInputs['expandInput']> {
  if (!expand) return;
  const file = await resolveInputAsset(store, projectId, expand.source, canAccessProject).catch(() => ''); // fail-open: the paid picture is saved and marked as not restored.
  return { path: file, expand };
}

/** Whether earlier results that a continued batch keeps already lack the original pixels. */
export function missesOriginal(node: CanvasNode, kept: AssetRef[]) {
  return node.data.takeHistory?.some(take => take.originalMissing &&
    take.outputAssets?.some(asset => kept.some(({ id }) => id === asset.id))) || undefined;
}
