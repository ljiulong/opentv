import { BRAND } from '../../shared/brand.ts';
import { fixedImageRatios } from '../../shared/image-ratios.ts';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { REPO_ROOT } from '../paths.ts';

export const bundledH3 = path.join(REPO_ROOT, 'h3', 'h3');
export const hasBundledH3 = () => process.platform === 'darwin' && existsSync(bundledH3);

export async function verifyBundledH3(signal?: AbortSignal) {
  const run = promisify(execFile);
  const options = { timeout: 10_000, signal };
  const { stderr } = await run('/usr/bin/codesign', ['-dv', '--verbose=4', process.execPath], options);
  const team = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(stderr)?.[1];
  if (!team) throw new Error(`A signed ${BRAND.displayName} build is required for bundled h3.c`);
  await run('/usr/bin/codesign', ['--verify', '--strict', '-R',
    `=anchor apple generic and certificate leaf[subject.OU] = "${team}"`, bundledH3], options);
}

export function bundledMediaEnv(extra?: Record<string, string>) {
  return {
    ...process.env,
    H3_FFMPEG: path.join(REPO_ROOT, 'media', 'ffmpeg'),
    H3_FFPROBE: path.join(REPO_ROOT, 'media', 'ffprobe'),
    ...extra,
  };
}

const H3C_MAX_PIXELS = 768 * 1344;

export function scaleLocalDimensions(aspectRatio: string | undefined, shortSide: number, multiple: 16 | 32) {
  // Only scale fixed canvas ratios. Auto and unknown values keep the landscape default.
  const ratio = aspectRatio === '2.39:1' ? aspectRatio : fixedImageRatios.find(r => r === aspectRatio) ?? '16:9';
  const [width, height] = ratio.split(':').map(Number);
  const scale = shortSide / Math.min(width, height);
  const round = (n: number) => Math.max(256, Math.round(n / multiple) * multiple);
  return { width: round(width * scale), height: round(height * scale) };
}

export function computeH3cDimensions(
  aspectRatio?: string,
  resolution?: string,
): { width: number; height: number } {
  const isHiRes = resolution === '720p' || resolution === '1080p';
  if (aspectRatio === '1:1') {
    const side = isHiRes ? 768 : 512;
    return { width: side, height: side };
  }

  let shortSide = isHiRes ? 704 : 480;
  let size = scaleLocalDimensions(aspectRatio, shortSide, 32);
  // Keep the requested ratio as we step down to fit h3.c's pixel budget.
  while (size.width * size.height > H3C_MAX_PIXELS && shortSide > 256) {
    shortSide -= 32;
    size = scaleLocalDimensions(aspectRatio, shortSide, 32);
  }
  return size;
}
