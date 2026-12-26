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
  if (bytes.subarray(0, 3).toString('ascii') === 'ID3') return 'audio/mpeg';
  if (bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0) return 'audio/aac';
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return 'audio/mpeg';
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
    const header = bytes.subarray(0, Math.min(bytes.byteLength, 64));
    return header.includes(Buffer.from('matroska')) ? 'video/x-matroska' : 'video/webm';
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
