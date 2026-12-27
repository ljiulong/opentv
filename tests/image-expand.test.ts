import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PNG } from 'pngjs';
import { restoreExpanded, restoreOriginal } from '../server/media/expand-image.ts';
import { blendWidth, dragFrame, fitRatio, insideCanvas, planExpansion } from '../shared/image-expand.ts';

const picture = { width: 400, height: 300 };
const start = { x: 0, y: 0, ...picture };
const ratios = [['1:1', 1], ['16:9', 16 / 9], ['9:16', 9 / 16], ['4:3', 4 / 3], ['2:1', 2]]
  .map(([aspectRatio, value]) => ({ aspectRatio: String(aspectRatio), value: Number(value) }));

test('a ratio grows the frame around the picture and never cuts into it', () => {
  assert.deepEqual(fitRatio(start, 2), { x: -100, y: 0, width: 600, height: 300 });
  assert.deepEqual(fitRatio(start, 1), { x: 0, y: -50, width: 400, height: 400 });
});

test('dragged edges move alone, stop at the picture and stop at the limit', () => {
  const right = dragFrame(start, picture, ['right'], 120, 999);
  assert.deepEqual(right, { x: 0, y: 0, width: 520, height: 300 });
  assert.deepEqual(dragFrame(right, picture, ['right'], -9999, 0), start);
  assert.deepEqual(dragFrame(start, picture, ['left', 'top'], -50, -20), { x: -50, y: -20, width: 450, height: 320 });
  assert.equal(dragFrame(start, picture, ['right'], 1e9, 0).width, 400 + 1600);
});

test('a chosen ratio needs no cut, a free frame is padded to the closest ratio and cut back', () => {
  const chosen = planExpansion(picture, fitRatio(start, 2), ratios);
  assert.deepEqual(chosen, { aspectRatio: '2:1', canvas: { width: 600, height: 300 },
    picture: { x: 100, y: 0, width: 400, height: 300 }, crop: undefined });
  const free = planExpansion(picture, dragFrame(start, picture, ['right'], 160, 0), ratios);
  assert.deepEqual(free, { aspectRatio: '16:9', canvas: { width: 560, height: 315 },
    picture: { x: 0, y: 8, width: 400, height: 300 }, crop: { x: 0, y: 8, width: 560, height: 300 } });
});

test('a very thin picture keeps at least one pixel on the canvas', () => {
  const thin = { width: 1, height: 4096 };
  const plan = planExpansion(thin, fitRatio({ x: 0, y: 0, ...thin }, 2), ratios);
  assert.equal(plan.picture.width, 1);
  assert.ok(insideCanvas(plan.picture, plan.canvas));
});

test('large pictures are scaled to a size edit endpoints accept', () => {
  const large = { width: 8000, height: 6000 };
  const plan = planExpansion(large, fitRatio({ x: 0, y: 0, ...large }, 16 / 9), ratios);
  assert.ok(plan.canvas.width <= 4096 && plan.canvas.width * plan.canvas.height <= 8_294_400);
  assert.ok(plan.picture.x + plan.picture.width <= plan.canvas.width);
  assert.ok(Math.abs(plan.picture.width / plan.picture.height - 4 / 3) < 0.01);
});

function paint(width: number, height: number, color: (x: number, y: number) => number[]) {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) png.data.set(color(x, y), (y * width + x) * 4);
  return PNG.sync.write(png);
}

const inside = (x: number) => x >= 100 && x < 500;
const original = (x: number, y: number) => [x % 256, y % 256, (x * y) % 256, 255];
const expand = { source: 'assets/padded.png', picture: { x: 100, y: 0, width: 400, height: 300 } };

async function padded(t: test.TestContext) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'expand-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'padded.png');
  await writeFile(file, paint(600, 300, (x, y) => inside(x) ? original(x, y) : [0, 0, 0, 0]));
  return file;
}

test('original pixels come back exactly, the new area is kept and the seam fades', async t => {
  const file = await padded(t);
  // The model answers at its own size, with everything repainted.
  const bytes = await restoreOriginal(paint(1200, 600, () => [10, 200, 30, 255]), file, expand);
  const result = PNG.sync.read(bytes!);
  assert.deepEqual([result.width, result.height], [600, 300]);
  const at = (x: number, y: number) => [...result.data.subarray((y * 600 + x) * 4, (y * 600 + x) * 4 + 3)];
  const band = blendWidth(expand.picture);
  const changed: string[] = [];
  for (let y = 0; y < 300; y++) for (let x = 100 + band; x < 500 - band; x++) {
    if (at(x, y).join() !== original(x, y).slice(0, 3).join() && changed.length < 5) {
      changed.push(`${x},${y}: ${at(x, y).join()}`);
    }
  }
  assert.deepEqual(changed, []);
  assert.deepEqual(at(20, 150), [10, 200, 30]);
  assert.deepEqual(at(580, 150), [10, 200, 30]);
  const [red] = at(101, 0);
  assert.ok(red > 10 && red < 101, `seam is blended, got ${red}`);
});

test('the result is cut to a free frame', async t => {
  const file = await padded(t);
  // The right edge of the frame is the right edge of the picture, so it must not fade.
  const crop = { x: 0, y: 0, width: 500, height: 300 };
  const bytes = await restoreOriginal(paint(600, 300, () => [10, 200, 30, 255]), file, { ...expand, crop });
  const result = PNG.sync.read(bytes!);
  assert.deepEqual([result.width, result.height], [500, 300]);
  const offset = (150 * 500 + 499) * 4;
  assert.deepEqual([...result.data.subarray(offset, offset + 3)], original(499, 150).slice(0, 3));
});

test('a result with another shape or a rectangle off the canvas is left alone', async t => {
  const file = await padded(t);
  assert.equal(await restoreOriginal(paint(600, 600, () => [1, 2, 3, 255]), file, expand), undefined);
  assert.equal(await restoreOriginal(paint(600, 300, () => [1, 2, 3, 255]), file,
    { ...expand, picture: { x: 300, y: 0, width: 400, height: 300 } }), undefined);
});

test('the new area follows the original colours when the model shifts the tone', async t => {
  const file = await padded(t);
  const shifted = paint(600, 300, (x, y) => [...(inside(x) ? original(x, y) : [120, 100, 80]).slice(0, 3)
    .map((value, channel) => Math.round(value * [0.9, 0.95, 0.85][channel])), 255]);
  const result = PNG.sync.read((await restoreOriginal(shifted, file, expand))!);
  const offset = (150 * 600 + 20) * 4;
  [120, 100, 80].forEach((value, channel) => {
    const got = result.data[offset + channel];
    assert.ok(Math.abs(got - value) <= 2, `channel ${channel}: ${got} instead of ${value}`);
  });
});

test('see-through parts of the original show the new picture', async t => {
  const file = await padded(t);
  await writeFile(file, paint(600, 300, (x, y) => inside(x) && x < 300 ? original(x, y) : [0, 0, 0, 0]));
  const result = PNG.sync.read((await restoreOriginal(paint(600, 300, () => [10, 200, 30, 255]), file, expand))!);
  const at = (x: number) => [...result.data.subarray((150 * 600 + x) * 4, (150 * 600 + x) * 4 + 3)];
  assert.deepEqual(at(400), [10, 200, 30]);
  assert.deepEqual(at(200), original(200, 150).slice(0, 3));
});

test('a picture that cannot be restored is kept, without paths in the log', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const image = { buffer: paint(600, 300, () => [1, 2, 3, 255]) };
  const lost = path.join(os.tmpdir(), 'private-folder', 'gone.png');
  assert.deepEqual(await restoreExpanded([image], { path: lost, expand }), { images: [{ ...image, originalMissing: true }], missed: true });
  assert.equal(warn.mock.callCount(), 1);
  assert.doesNotMatch(warn.mock.calls[0].arguments.map(String).join(' '), /private-folder/);
});

test('cancelling stops the restoration and keeps the paid picture', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const file = await padded(t);
  const image = { buffer: paint(600, 300, () => [1, 2, 3, 255]) };
  const result = await restoreExpanded([image], { path: file, expand }, AbortSignal.abort());
  assert.deepEqual(result, { images: [{ ...image, originalMissing: true }], missed: true });
  assert.equal(warn.mock.callCount(), 0);
});
