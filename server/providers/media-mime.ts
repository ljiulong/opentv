import path from 'node:path';

const KNOWN_PATH_MIMES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.heic': 'image/heic',
  '.heif': 'image/heic',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.flv': 'video/x-flv',
  '.ts': 'video/mp2t',
  '.mts': 'video/mp2t',
  '.m2ts': 'video/mp2t',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.flac': 'audio/flac',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff',
  '.wma': 'audio/x-ms-wma',
};

export function knownMimeTypeFromPath(filePath: string): string | undefined {
  return KNOWN_PATH_MIMES[path.extname(filePath).toLowerCase()];
}

function readEbmlVint(bytes: Buffer, offset: number, maskMarker: boolean): { value: number; length: number } | undefined {
  if (offset >= bytes.byteLength) return undefined;
  const first = bytes[offset];
  if (first === 0) return undefined;
  const maxLength = maskMarker ? 8 : 4;
  let length = 1;
  let mask = 0x80;
  while (length <= maxLength && (first & mask) === 0) {
    length += 1;
    mask >>= 1;
  }
  if (length > maxLength || offset + length > bytes.byteLength) return undefined;
  let value = maskMarker ? first & (mask - 1) : first;
  for (let i = 1; i < length; i++) value = (value * 256) + bytes[offset + i];
  if (maskMarker && !Number.isSafeInteger(value)) return undefined;
  return { value, length };
}

function sniffEbmlVideoMimeType(bytes: Buffer): 'video/x-matroska' | 'video/webm' {
  const headerSize = readEbmlVint(bytes, 4, true);
  if (headerSize) {
    let offset = 4 + headerSize.length;
    const end = Math.min(bytes.byteLength, offset + headerSize.value);
    while (offset < end) {
      const id = readEbmlVint(bytes, offset, false);
      if (!id) break;
      const size = readEbmlVint(bytes, offset + id.length, true);
      if (!size) break;
      const dataStart = offset + id.length + size.length;
      const dataEnd = dataStart + size.value;
      if (dataEnd > end) break;
      if (id.value === 0x4282) {
        const docType = bytes.subarray(dataStart, dataEnd).toString('ascii').replace(/\0+$/, '').toLowerCase();
        if (docType === 'matroska') return 'video/x-matroska';
        if (docType === 'webm') return 'video/webm';
      }
      offset = dataEnd;
    }
  }
  const fallback = bytes.subarray(0, Math.min(bytes.byteLength, 4096));
  return fallback.includes(Buffer.from('matroska')) ? 'video/x-matroska' : 'video/webm';
}

function parseId3v2TagEnd(bytes: Buffer, offset: number): number | undefined {
  if (offset + 10 > bytes.byteLength) return undefined;
  if (bytes[offset] !== 0x49 || bytes[offset + 1] !== 0x44 || bytes[offset + 2] !== 0x33) return undefined;
  if (bytes[offset + 3] === 0xff || bytes[offset + 4] === 0xff) return undefined;
  for (let i = 6; i < 10; i += 1) {
    if ((bytes[offset + i] & 0x80) !== 0) return undefined;
  }
  const tagSize =
    ((bytes[offset + 6] & 0x7f) << 21) |
    ((bytes[offset + 7] & 0x7f) << 14) |
    ((bytes[offset + 8] & 0x7f) << 7) |
    (bytes[offset + 9] & 0x7f);
  const footerSize = bytes[offset + 3] >= 4 && (bytes[offset + 5] & 0x10) !== 0 ? 10 : 0;
  return offset + 10 + tagSize + footerSize;
}

function isMpegAudioFrameSync(b0: number, b1: number): boolean {
  return b0 === 0xff && (b1 & 0xe0) === 0xe0 && (b1 & 0x06) !== 0x00 && ((b1 >> 3) & 0x03) !== 0x01;
}

function sniffId3AudioMimeType(bytes: Buffer, modality: 'image' | 'video' | 'audio'): string | undefined {
  let offset = 0;
  for (let tags = 0; tags < 4; tags += 1) {
    const next = parseId3v2TagEnd(bytes, offset);
    if (next === undefined) break;
    offset = next;
  }
  if (offset === 0 || offset >= bytes.byteLength) return undefined;
  if (offset + 12 <= bytes.byteLength && bytes.subarray(offset + 4, offset + 8).toString('ascii') === 'ftyp') {
    return 'audio/mp4';
  }
  const padEnd = Math.min(bytes.byteLength, offset + 4096);
  while (offset < padEnd && bytes[offset] === 0x00) offset += 1;
  if (offset + 2 > bytes.byteLength) return undefined;
  const slice = bytes.subarray(offset);
  if (slice[0] === 0xff && (slice[1] & 0xf6) === 0xf0) return 'audio/aac';
  if (isMpegAudioFrameSync(slice[0], slice[1])) return 'audio/mpeg';
  if (slice.byteLength >= 4) {
    const head4 = slice.subarray(0, 4).toString('ascii');
    if (head4 === 'fLaC') return 'audio/flac';
    if (head4 === 'OggS') return modality === 'video' ? 'video/ogg' : 'audio/ogg';
    if (slice.byteLength >= 12) {
      const riffType = slice.subarray(8, 12).toString('ascii');
      if (head4 === 'RIFF' && riffType === 'WAVE') return 'audio/wav';
      if (head4 === 'FORM' && (riffType === 'AIFF' || riffType === 'AIFC')) return 'audio/aiff';
    }
  }
  return undefined;
}

export function sniffBufferMimeType(bytes: Buffer, modality: 'image' | 'video' | 'audio'): string | undefined {
  if (bytes.byteLength < 12) return undefined;
  const head4 = bytes.subarray(0, 4).toString('ascii');
  const mid4 = bytes.subarray(4, 8).toString('ascii');
  const riffType = bytes.subarray(8, 12).toString('ascii');
  if (head4 === 'RIFF' && riffType === 'WAVE') return 'audio/wav';
  if (head4 === 'RIFF' && riffType === 'WEBP') return 'image/webp';
  if (head4 === 'RIFF' && riffType === 'AVI ') return 'video/x-msvideo';
  if (head4 === 'FORM' && (riffType === 'AIFF' || riffType === 'AIFC')) return 'audio/aiff';
  if (head4 === 'OggS') return modality === 'video' ? 'video/ogg' : 'audio/ogg';
  if (head4 === 'fLaC') return 'audio/flac';
  if (bytes.subarray(0, 3).toString('ascii') === 'ID3') return sniffId3AudioMimeType(bytes, modality);
  if (bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0) return 'audio/aac';
  if (isMpegAudioFrameSync(bytes[0], bytes[1])) return 'audio/mpeg';
  if (bytes[0] === 0x46 && bytes[1] === 0x4c && bytes[2] === 0x56 && bytes[3] === 0x01) return 'video/x-flv';
  if (mid4 === 'ftyp') {
    const brand = bytes.subarray(8, 12).toString('ascii').trim();
    if (/^(?:avif|avis)$/i.test(brand)) return 'image/avif';
    if (/^(?:heic|heix|hevc|hevx|mif1|msf1|heif)$/i.test(brand)) {
      const boxEnd = Math.min(bytes.readUInt32BE(0), bytes.byteLength);
      const compat = boxEnd > 16 ? bytes.subarray(16, boxEnd).toString('ascii') : '';
      return /(?:avif|avis)/i.test(compat) ? 'image/avif' : 'image/heic';
    }
    if (modality === 'image') return 'image/heic';
    if (modality === 'audio' || /^(M4A|M4B|M4P|mp4a|3ga)$/i.test(brand)) return 'audio/mp4';
    if (/^qt$/i.test(brand)) return 'video/quicktime';
    return 'video/mp4';
  }
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return sniffEbmlVideoMimeType(bytes);
  }
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (head4 === 'GIF8') return 'image/gif';
  return undefined;
}

export function detectBufferMimeType(bytes: Buffer, modality: 'image' | 'video' | 'audio'): string {
  return sniffBufferMimeType(bytes, modality)
    ?? (modality === 'audio' ? 'audio/mpeg' : modality === 'video' ? 'video/mp4' : 'image/png');
}
