import path from 'node:path';

// Local jobs can receive cached images whose saved extension or HTTP label is stale.
export function localImageMime(buffer: Buffer) {
  if (buffer.toString('hex', 0, 8) === '89504e470d0a1a0a') return 'image/png';
  if (buffer.toString('hex', 0, 3) === 'ffd8ff') return 'image/jpeg';
  if (/^GIF8[79]a$/.test(buffer.toString('latin1', 0, 6))) return 'image/gif';
  if (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
}

const imageTypes = new Map([
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.png', 'image/png'], ['.webp', 'image/webp'], ['.gif', 'image/gif'],
]);

function correctedUploadName(stem: string, extension: string) {
  // ComfyUI adds " (n)" before the extension on collisions. Leave 15 of 255 bytes for it.
  let remaining = 240 - Buffer.byteLength(extension);
  let prefix = '';
  for (const char of stem) {
    remaining -= Buffer.byteLength(char);
    if (remaining < 0) break;
    prefix += char;
  }
  return prefix + extension;
}

export function localImageInput(buffer: Buffer, filename: string, declared?: string) {
  const { name, ext } = path.parse(filename);
  const fromName = imageTypes.get(ext.toLowerCase());
  const hint = declared?.toLowerCase();
  const mimeType = localImageMime(buffer) ?? (hint === 'image/jpg' ? 'image/jpeg' : hint || fromName);
  if (mimeType && mimeType !== fromName) {
    const extension = [...imageTypes].find(([, type]) => type === mimeType)?.[0];
    if (extension) filename = correctedUploadName(name, extension);
  }
  return { buffer, filename, mimeType: mimeType ?? 'image/png' };
}
