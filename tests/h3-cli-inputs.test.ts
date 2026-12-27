import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { generateLocalVideo } from '../server/providers/local-video.ts';
import { makeValidJpeg, makeValidPng, VALID_MP4_BUFFER } from './fixtures/media.ts';

async function fixture(t: TestContext, engine: 'h3c' | 'h3-ncnn', refs: boolean) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'h3 frames-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  t.mock.method(os, 'homedir', () => root);
  const bin = path.join(root, 'mock-h3');
  const weights = path.join(root, 'weights');
  await writeFile(bin, 'fixture');
  for (const name of ['processor/vocab.txt', 'vae/decoder', 'audio_vae/decoder', 'transformer/fl2va/transformer-core']) {
    const file = path.join(weights, name);
    await mkdir(path.dirname(file), { recursive: true });
    for (const suffix of name.endsWith('.txt') ? [''] : ['.ncnn.param', '.ncnn.bin']) await writeFile(file + suffix, 'fixture');
  }

  const inputs: Array<{ flag: string; file: string; bytes: Buffer }> = [];
  const sizes: string[] = [];
  const spawn = childProcess.spawn;
  const mock = t.mock.method(childProcess, 'spawn', (file: string, args: string[], opts: childProcess.SpawnOptions) => {
    if (file !== bin) return spawn(file, args, opts);
    if (args.includes('--info')) return spawn(process.execPath, ['-e', 'process.exit(0)'], opts);
    const value = (flag: string) => args[args.indexOf(flag) + 1];
    sizes.push(engine === 'h3c' ? value('--width') + ',' + value('--height') : value('-s'));
    // Read the arguments only after the adapter has finished writing every input.
    for (const [i, flag] of args.entries()) {
      if (['--first-frame', '--last-frame', '--ref-image', '-i', '--last-image'].includes(flag)) {
        inputs.push({ flag, file: args[i + 1], bytes: readFileSync(args[i + 1]) });
      }
    }
    const script = 'require("node:fs").writeFileSync(process.argv[1], Buffer.from(process.argv[2], "base64"))';
    return spawn(process.execPath, ['-e', script, args[args.indexOf('-o') + 1], VALID_MP4_BUFFER.toString('base64')], opts);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });

  const images = refs ? [makeValidJpeg(1), makeValidJpeg(2)] : [makeValidPng(255, 0, 0), makeValidPng(0, 0, 255)];
  const paths = ['start', 'end'].map(dir => path.join(root, dir, refs ? 'frame.jpg' : 'frame.png'));
  for (const [i, file] of paths.entries()) {
    await mkdir(path.dirname(file));
    await writeFile(file, images[i]);
  }
  const key = engine === 'h3c' ? 'h3c' : 'h3ncnn';
  const notes = 'engine=' + engine + ';' + key + 'Bin=' + bin + ';' + key + 'ModelDir=' + weights;
  return { paths, inputs, images, notes, sizes };
}

for (const engine of ['h3c', 'h3-ncnn'] as const) {
  test(engine + ' passes fixed canvas ratios to the CLI within its size limits', async t => {
    const { notes, sizes } = await fixture(t, engine, false);
    for (const aspectRatio of ['2:3', '21:9', '2.39:1', '1:1', 'auto']) {
      await generateLocalVideo({ notes, model: 'local/minimax-h3-fl2va', prompt: 'shot', aspectRatio, resolution: '720p' });
    }
    // h3.c caps the pixel count. Recompute the long edge when the short edge must shrink.
    assert.deepEqual(sizes, engine === 'h3c'
      ? ['704,1056', '1504,640', '1536,640', '768,768', '1248,704']
      : ['736,1120', '1728,736', '1760,736', '768,768', '1312,736']);
  });

  for (const refs of [false, true]) {
    test(engine + ' keeps same-named ' + (refs ? 'references' : 'first and last frames') + ' distinct', async t => {
      const { paths, inputs, images, notes } = await fixture(t, engine, refs);
      await generateLocalVideo({
        notes, prompt: 'test', model: refs ? 'local/minimax-h3-ref2va' : 'local/minimax-h3-fl2va',
        ...(refs ? { referenceImages: paths } : { image: paths[0], lastImage: paths[1] }),
      });
      const flags = engine === 'h3c'
        ? (refs ? ['--ref-image', '--ref-image'] : ['--first-frame', '--last-frame'])
        : (refs ? ['-i', '-i'] : ['-i', '--last-image']);
      assert.deepEqual(inputs.map(input => input.flag), flags);
      assert.deepEqual(inputs.map(input => input.bytes), images);
      assert.notEqual(inputs[0].file, inputs[1].file);
      assert.deepEqual(inputs.map(input => path.extname(input.file)), paths.map(file => path.extname(file)));
      assert.ok(inputs.every(input => !existsSync(input.file)));
      assert.deepEqual(paths.map(file => readFileSync(file)), images);
    });
  }

  test(engine + ' passes each Ref2VA image once when the canvas also supplies a first frame', async t => {
    const { paths, inputs, images, notes } = await fixture(t, engine, true);
    const flag = engine === 'h3c' ? '--ref-image' : '-i';
    for (const [referenceImages, expected] of [
      [[], [0]],
      [paths, [0, 1]],
      [[paths[1]], [0, 1]],
      [[paths[1], paths[0]], [1, 0]],
    ] as const) {
      inputs.length = 0;
      await generateLocalVideo({
        notes, prompt: 'test', model: 'local/minimax-h3-ref2va',
        image: paths[0], referenceImages: [...referenceImages],
      });
      assert.deepEqual(inputs.map(input => input.flag), expected.map(() => flag));
      assert.deepEqual(inputs.map(input => input.bytes), expected.map(i => images[i]));
    }
  });
}
