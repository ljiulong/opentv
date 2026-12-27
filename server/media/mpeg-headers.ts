export function hasValidMpegTsHeader(buf: Buffer, totalSize: number): boolean {
  if (totalSize < 376 || buf.length < 189) return false;
  if (buf[0] !== 0x47 || buf[188] !== 0x47) return false;
  if (buf.length >= 377) return buf[376] === 0x47;
  return true;
}

// A decoder can finish the last picture even if the following packet is incomplete.
// Walk declared lengths only. Leave unbounded packets and unfamiliar layouts to FFmpeg.
export function truncatedProgramPacket(buf: Buffer): boolean {
  if (buf.length < 4 || buf.readUInt32BE(0) !== 0x000001ba) return false;
  let pos = 0;
  while (pos + 4 <= buf.length && buf.readUIntBE(pos, 3) === 1) {
    const id = buf[pos + 3];
    if (id === 0xba) {
      if (pos + 12 > buf.length) return true;
      if ((buf[pos + 4] & 0xc0) === 0x40) {
        if (pos + 14 > buf.length) return true;
        pos += 14 + (buf[pos + 13] & 7);
      } else pos += 12;
    } else {
      if (id < 0xbb) break;
      if (pos + 6 > buf.length) return true;
      const length = buf.readUInt16BE(pos + 4);
      if (!length) break;
      pos += 6 + length;
    }
  }
  return pos > buf.length;
}

// These are candidates for restricted probing and decoding, never proof of playable video.
export function hasLocalMpegHeader(buf: Buffer, totalSize: number): boolean {
  // M2TS has a four-byte timestamp before each 188-byte transport packet.
  if (totalSize >= 3 * 192 && totalSize % 192 === 0 &&
      buf[4] === 0x47 && buf[196] === 0x47 && buf[388] === 0x47) return true;
  // MPEG-1/2 program stream pack start code.
  if (buf.length >= 12 && buf.readUInt32BE(0) === 0x000001ba) return true;
  // Annex B may start with an access unit delimiter or SEI before the SPS.
  let i = 0;
  while (buf[i] === 0) i++;
  if (i < 2 || buf[i] !== 1 || i + 1 >= buf.length) return false;
  const nal = buf[i + 1];
  return !(nal & 0x80) && [6, 7, 8, 9].includes(nal & 0x1f);
}
