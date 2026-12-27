import { mkdtemp, rm, writeFile } from '../projects/project-files.ts';
import os from 'node:os';
import path from 'node:path';
import type { MediaInputKind } from '../../shared/node-validation.ts';

// Both input and output validation need a seekable file for the media tools.
export async function withMediaBuffer<T>(buffer: Buffer, kind: MediaInputKind, check: (file: string) => Promise<T>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-media-check-'));
  try {
    const ext = kind === 'image' ? '.bin' : kind === 'video' ? '.mp4' : '.audio';
    const tmpFile = path.join(dir, `input${ext}`);
    await writeFile(tmpFile, buffer);
    return await check(tmpFile);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {
      console.warn('Could not remove a temporary media validation directory.');
    });
  }
}
