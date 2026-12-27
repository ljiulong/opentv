function pageEnd(buf: Buffer, start: number): number {
  if (start < 0 || start + 27 > buf.length) return -1;
  const payload = start + 27 + buf[start + 26]!;
  if (payload > buf.length) return -1;
  let end = payload;
  for (let i = start + 27; i < payload; i++) end += buf[i]!;
  return end <= buf.length ? end : -1;
}

export function completeOggPage(tail: Buffer): boolean {
  const last = tail.lastIndexOf('OggS');
  return pageEnd(tail, last) === tail.length && Boolean(tail[last + 5]! & 4);
}

// Each logical stream has its own end marker. An audio page can finish
// while the video still has frames outstanding, even in a playable file.
export function truncatedOggStreams(buf: Buffer): boolean {
  if (buf.toString('latin1', 0, 4) !== 'OggS') return false;
  const nextPage = new Map<number, number>();
  for (let start = 0; start < buf.length;) {
    if (buf.toString('latin1', start, start + 4) !== 'OggS' || buf[start + 4] !== 0) return true;
    const end = pageEnd(buf, start);
    if (end < 0) return true;
    const serial = buf.readUInt32LE(start + 14);
    const sequence = buf.readUInt32LE(start + 18);
    const expected = nextPage.get(serial);
    if (expected !== undefined && sequence !== expected) return true;
    // Page numbers wrap at 2^32 independently for each interleaved stream.
    if (buf[start + 5]! & 4) nextPage.delete(serial);
    else nextPage.set(serial, (sequence + 1) >>> 0);
    start = end;
  }
  return nextPage.size !== 0;
}
