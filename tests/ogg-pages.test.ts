import assert from 'node:assert/strict';
import { test } from 'node:test';
import { truncatedOggStreams } from '../server/media/ogg-pages.ts';

function page(serial: number, sequence: number, flags = 0): Buffer {
  const header = Buffer.alloc(27);
  header.write('OggS');
  header[5] = flags;
  header.writeUInt32LE(serial, 14);
  header.writeUInt32LE(sequence, 18);
  return header;
}

test('Ogg page numbers advance independently and wrap as unsigned 32-bit values', () => {
  const start = [page(1, 0xffffffff, 2), page(2, 0, 2)];
  const end = page(2, 1, 4);
  assert.equal(truncatedOggStreams(Buffer.concat([...start, page(1, 0, 4), end])), false);
  for (const sequence of [1, 0xffffffff, 0xfffffffe]) {
    assert.equal(truncatedOggStreams(Buffer.concat([...start, page(1, sequence, 4), end])), true);
  }
  assert.equal(truncatedOggStreams(Buffer.concat([...start, page(1, 0, 4), page(2, 2, 4)])), true);
});
