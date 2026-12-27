import { open, type FileHandle } from 'node:fs/promises';

export const MEDIA_WINDOW_BYTES = 64 * 1024;

export type StillImageDemuxer = 'jpeg_pipe' | 'png_pipe' | 'bmp_pipe' | 'gif' | 'webp_pipe';

export async function readMediaWindow(handle: FileHandle, size: number, position: number): Promise<Buffer> {
  const len = Math.min(size - position, MEDIA_WINDOW_BYTES);
  const buf = Buffer.allocUnsafe(len);
  let offset = 0;
  while (offset < len) {
    const { bytesRead } = await handle.read(buf, offset, len - offset, position + offset);
    if (bytesRead <= 0) break;
    offset += bytesRead;
  }
  return buf.subarray(0, offset);
}

export async function hasCompleteJpeg(
  readAt: (position: number) => Promise<Buffer>,
  size: number,
  signal?: AbortSignal,
): Promise<boolean> {
  if (size < 4) return false;
  let cacheStart = -1;
  let cache: Buffer = Buffer.alloc(0);
  const load = async (position: number): Promise<Buffer> => {
    if (position >= cacheStart && position < cacheStart + cache.length) {
      return cache.subarray(position - cacheStart);
    }
    signal?.throwIfAborted();
    cacheStart = position;
    cache = await readAt(position);
    return cache;
  };
  const byteAt = async (position: number): Promise<number | undefined> => {
    if (position < 0 || position >= size) return undefined;
    const slice = await load(position);
    return slice.length > 0 ? slice[0] : undefined;
  };
  let jpegLs = false;
  const scanEntropy = async (start: number): Promise<number | undefined> => {
    let position = start;
    while (position < size) {
      const slice = await load(position);
      if (slice.length === 0) return undefined;
      const ff = slice.indexOf(0xff);
      if (ff < 0) {
        position += slice.length;
        continue;
      }
      const markerStart = position + ff;
      let after = markerStart + 1;
      while (true) {
        const next = await byteAt(after);
        if (next === undefined) return undefined;
        if (next !== 0xff) {
          const stuffed = jpegLs ? next < 0x80 : next === 0x00;
          if (stuffed || next === 0x01 || (next >= 0xd0 && next <= 0xd7)) {
            position = after + 1;
            break;
          }
          return markerStart;
        }
        after += 1;
      }
    }
    return undefined;
  };

  let position = 2;
  let sawSos = false;
  while (position < size) {
    if (await byteAt(position) !== 0xff) return false;
    let codePosition = position + 1;
    let code = await byteAt(codePosition);
    while (code === 0xff) {
      codePosition += 1;
      code = await byteAt(codePosition);
    }
    if (code === undefined || code === 0x00 || code === 0xd8) return false;
    position = codePosition + 1;
    if (code === 0xd9) return sawSos;
    if (code === 0x01 || (code >= 0xd0 && code <= 0xd7)) continue;
    const hi = await byteAt(position);
    const lo = await byteAt(position + 1);
    if (hi === undefined || lo === undefined) return false;
    const segmentLength = (hi << 8) | lo;
    if (segmentLength < 2 || position + segmentLength > size) return false;
    if (code === 0xf7) jpegLs = true;
    if (code === 0xda) {
      sawSos = true;
      position += segmentLength;
      const markerPosition = await scanEntropy(position);
      if (markerPosition === undefined) return false;
      position = markerPosition;
      continue;
    }
    position += segmentLength;
  }
  return false;
}

export async function hasCompleteStillImage(
  filePath: string,
  demuxer: StillImageDemuxer,
  size: number,
  signal?: AbortSignal,
): Promise<boolean> {
  if (size <= 0) return false;
  if (demuxer === 'bmp_pipe') return true;
  signal?.throwIfAborted();
  const handle = await open(filePath, 'r');
  try {
    const readAt = (position: number) => readMediaWindow(handle, size, position);
    if (demuxer === 'jpeg_pipe') {
      return await hasCompleteJpeg(readAt, size, signal);
    }
    if (demuxer === 'webp_pipe') {
      const header = await readAt(0);
      if (header.length < 12) return false;
      const length = header.readUInt32LE(4);
      return length === 0xffffffff || (length >= 4 && length <= size - 8);
    }
    const tail = await readAt(Math.max(0, size - MEDIA_WINDOW_BYTES));
    if (demuxer === 'png_pipe') {
      return tail.includes('IEND\xaeB\x60\x82', 0, 'latin1');
    }
    return tail.at(-1) === 0x3b;
  } finally {
    await handle.close();
  }
}
