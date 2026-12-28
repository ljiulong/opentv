import assert from 'node:assert/strict';
import childProcess, { execFile, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { constants, existsSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import fs, { copyFile, lstat, mkdir, mkdtemp, readFile, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { after, before, test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { resolveMediaBinaries, stitchClips, videoEncoderArgs, type StitchOptions } from '../server/media/ffmpeg.ts';
import { publishStitch, sidecarMetadata, SubtitleRestoreError } from '../server/media/stitch-output.ts';

const exec = promisify(execFile);
const tools = await resolveMediaBinaries();
const ffmpeg = tools.ffmpeg!;
const ffprobe = tools.ffprobe!;
const missingTools = !ffmpeg || !ffprobe;
const canBurn = !missingTools && (process.platform === 'darwin' ||
  /\bsubtitles\s+V->V/.test((await exec(ffmpeg, ['-hide_banner', '-filters'])).stdout));
const dir = await mkdtemp(path.join(os.tmpdir(), "opentv 字幕 'test-"));
const clip = path.join(dir, 'gray.mp4');
const voice = path.join(dir, 'voice.wav');
const width = 360;
const height = 640;
const fps = 24;
const cues = [
  { startSec: 0.25, endSec: 1, text: '雨停了我们走吧' },
  { startSec: 1.5, endSec: 2.25, text: '你听见了吗\n有人在敲门' },
];

before(async () => {
  if (missingTools) return;
  await exec(ffmpeg, [
    '-f', 'lavfi', '-i', `color=c=gray:s=${width}x${height}:r=${fps}:d=2.75`,
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2.75',
    ...await videoEncoderArgs(ffmpeg, width, height, fps), '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip,
  ]);
  await exec(ffmpeg, ['-f', 'lavfi', '-i', 'sine=frequency=880:duration=1', voice]);
});
after(async () => { await rm(dir, { force: true, recursive: true }); });

async function render(name: string, options: Partial<StitchOptions>) {
  const outputPath = path.join(dir, name + '.mp4');
  const result = await stitchClips({
    clips: [{ path: clip }], audioTracks: [{ path: voice, startSec: 0.8, role: 'voiceover' }],
    width, height, fps, outputPath, ...options,
  });
  assert.equal(result.hasAudio, true);
  assert.ok(Math.abs(result.durationSec - 2.75) < 0.1);
  const { stdout } = await exec(ffprobe, [
    '-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', outputPath,
  ]);
  assert.match(stdout, /h264/);
  assert.match(stdout, /aac/);
  if (options.burnSubtitles) assert.doesNotMatch(stdout, /mov_text/);
  else assert.match(stdout, /mov_text/);
  assert.equal(result.srtPath, path.join(dir, name + '.srt'));
  assert.match(await readFile(result.srtPath!, 'utf8'), /有人在敲门/);
  return outputPath;
}

async function audioHash(file: string) {
  const { stdout } = await exec(ffmpeg, [
    '-v', 'error', '-i', file, '-map', '0:a:0', '-c:a', 'copy', '-f', 'hash', '-hash', 'sha256', '-',
  ]);
  return stdout.trim();
}

// Decode the video stream alone. A selectable track cannot satisfy the pixel checks.
async function textPixels(file: string, time: number) {
  const { stdout } = await exec(ffmpeg, [
    '-v', 'error', '-ss', String(time), '-i', file, '-map', '0:v:0', '-frames:v', '1',
    '-pix_fmt', 'gray', '-f', 'rawvideo', '-',
  ], { encoding: 'buffer' });
  assert.equal(stdout.length, width * height);
  let white = 0, black = 0, left = width, right = 0, top = height, bottom = 0;
  for (const [i, value] of stdout.entries()) {
    if (value > 210) white++;
    else if (value < 55) black++;
    else continue;
    left = Math.min(left, i % width);
    right = Math.max(right, i % width);
    top = Math.min(top, Math.floor(i / width));
    bottom = Math.max(bottom, Math.floor(i / width));
  }
  return { white, black, left, right, top, bottom };
}

test('stitch burns timed Chinese cues with a white fill and black outline, preserving the mixed AAC packets',
  { skip: !canBurn }, async () => {
    const hard = await render('hard', { burnSubtitles: true, subtitles: cues });
    const soft = await render('soft', { burnSubtitles: false, subtitles: cues });
    assert.equal(await audioHash(hard), await audioHash(soft));
    assert.equal((await textPixels(soft, 0.6)).white, 0);
    for (const time of [0.1, 1.25, 2.55]) {
      const { white, black } = await textPixels(hard, time);
      assert.equal(white + black, 0, 'caption visible outside its cue at ' + time);
    }
    const single = await textPixels(hard, 0.6);
    const multi = await textPixels(hard, 1.8);
    for (const pixels of [single, multi]) {
      assert.ok(pixels.white > 50 && pixels.black > 30, JSON.stringify(pixels));
      assert.ok(Math.abs((pixels.left + pixels.right) / 2 - width / 2) < width * 0.05);
      assert.ok(pixels.top > height * 0.7 && pixels.bottom < height * 0.97);
    }
    assert.ok(multi.bottom - multi.top > 1.5 * (single.bottom - single.top));
  });

test('an incoming fade starts at the cut and leaves the final caption in the movie and sidecar',
  { skip: !canBurn }, async () => {
    const outputPath = path.join(dir, 'fade.mp4');
    const result = await stitchClips({
      width, height, fps, outputPath, burnSubtitles: true,
      clips: [{ path: clip }, { path: clip, transitionIn: 'fade', transitionDurationSec: 1 }],
      subtitles: [{ startSec: 5, endSec: 5.5, text: 'Final' }],
    });
    assert.ok(Math.abs(result.durationSec - 5.5) < 1 / fps);
    assert.match(await readFile(result.srtPath!, 'utf8'), /00:00:05,000 --> 00:00:05,500\nFinal/);
    assert.equal((await textPixels(outputPath, 2.25)).black, 0);
    assert.ok((await textPixels(outputPath, 3.25)).black > width * height * 0.9);
    assert.ok((await textPixels(outputPath, 5.25)).white > 50);
  });

test('burn uses the supplied SRT in preference to cues and handles CRLF, BOM and adjacent subtitles',
  { skip: !canBurn }, async () => {
    const subtitlesSrt = '\uFEFF1\r\n00:00:00,000 --> 00:00:00,750\r\n有人在敲门\r\n\r\n' +
      '2\r\n00:00:00,750 --> 00:00:01,500\r\n门外是谁';
    const hard = await render('srt', { subtitlesSrt, subtitles: cues, burnSubtitles: true });
    assert.ok((await textPixels(hard, 0.1)).white > 50);
    assert.ok((await textPixels(hard, 1.2)).white > 50);
    assert.equal((await textPixels(hard, 1.8)).white, 0);
  });

test('stitch without burnSubtitles preserves the selectable track and clean video pixels',
  { skip: missingTools }, async () => {
    const soft = await render('default', { subtitles: cues });
    const { white, black } = await textPixels(soft, 0.6);
    assert.equal(white + black, 0);
  });

test('long Chinese dialogue wraps inside the frame without modifying the sidecar text',
  { skip: !canBurn }, async () => {
    const text = '暴雨倾盆的霓虹巷道，记忆芯片在积水中闪烁微光。';
    const hard = await render('long', {
      subtitles: [{ ...cues[0], text }, cues[1]], burnSubtitles: true,
    });
    assert.ok((await readFile(path.join(dir, 'long.srt'), 'utf8')).includes(text));
    const pixels = await textPixels(hard, 0.5);
    assert.ok(pixels.left > width * 0.04 && pixels.right < width * 0.96);
    assert.ok(pixels.bottom - pixels.top > 30);
  });

for (const [name, newline] of [['LF', '\n'], ['CRLF', '\r\n']]) {
  test(`selectable subtitles respect the cut across multiple ${name} blank lines`, { skip: missingTools }, async () => {
    const subtitlesSrt = [
      '1', '00:00:00,000 --> 00:00:01,000', '有人在敲门', '', '',
      '2', '00:00:02,000 --> 00:00:08,000', '<i>At the end</i>', '', '  ', '',
      '3', '00:00:09,000 --> 00:00:10,000', 'Past the end',
    ].join(newline);
    const movie = await render(name, { subtitlesSrt });
    const srt = await readFile(path.join(dir, name + '.srt'), 'utf8');
    assert.match(srt, /00:00:02,000 --> 00:00:02,750\r?\n<i>At the end<\/i>/);
    assert.doesNotMatch(srt, /Past the end/);
    const { stdout } = await exec(ffprobe, [
      '-v', 'error', '-select_streams', 's', '-show_entries', 'stream=duration', '-of', 'csv=p=0', movie,
    ]);
    assert.equal(Number(stdout.trim()), 2.75);
  });
}

test('editor styles burn independently as yellow, white bar and transparent cinema', { skip: !canBurn }, async () => {
  const movie = await render('styles', { burnSubtitles: true, subtitles: [
    { startSec: 0, endSec: 0.8, text: '有人在敲门', style: 'vivid' },
    { startSec: 0.8, endSec: 1.6, text: '有人在敲门', style: 'classic' },
    { startSec: 1.6, endSec: 2.4, text: '有人在敲门', style: 'cinema' },
  ] });
  const counts = [];
  for (const t of ['0.4', '1.2', '2.0']) {
    const { stdout } = await exec(ffmpeg, ['-v', 'error', '-ss', t, '-i', movie, '-frames:v', '1',
      '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], { encoding: 'buffer' });
    let yellow = 0, white = 0, black = 0;
    for (let i = 0; i < stdout.length; i += 3) {
      const r = stdout[i], g = stdout[i + 1], b = stdout[i + 2];
      if (r > 180 && g > 150 && b < 130) yellow++;
      if (Math.min(r, g, b) > 200) white++;
      if (Math.max(r, g, b) < 75) black++;
      if (r > 180 || r < 75) assert.ok(i / 3 / width > height * 0.75 && i / 3 / width < height * 0.96);
    }
    counts.push({ yellow, white, black });
  }
  const [vivid, classic, cinema] = counts;
  assert.ok(vivid.yellow > 40 && vivid.black > 300, JSON.stringify(counts));
  assert.ok(classic.white > 50 && cinema.white > 50 && !classic.yellow && !cinema.yellow, JSON.stringify(counts));
  assert.ok(classic.black > cinema.black + 300, JSON.stringify(counts));
});

const replace = (name: string, options: Partial<StitchOptions> = {}) => stitchClips({
  clips: [{ path: clip }], width, height, fps, outputPath: path.join(dir, name + '.mp4'), ...options,
});

for (const [name, subtitles] of [
  ['cleared', []], ['trimmed', [{ startSec: 6, endSec: 7, text: 'Too late' }]],
] as const) {
  test('reusing an export name retires ' + name + ' subtitles', { skip: missingTools }, async () => {
    const first = await replace(name, { subtitles: cues, burnSubtitles: canBurn && name === 'cleared' });
    assert.ok(first.srtPath && existsSync(first.srtPath));
    const result = await replace(name, { subtitles: [...subtitles] });
    assert.equal(result.srtPath, undefined);
    assert.equal(existsSync(first.srtPath), false);
    const { stdout } = await exec(ffprobe, [
      '-v', 'error', '-select_streams', 's', '-show_entries', 'stream=index', '-of', 'csv=p=0', result.outputPath,
    ]);
    assert.equal(stdout.trim(), '');
  });
}

test('a captionless replacement leaves external, edited and substituted sidecars alone', { skip: missingTools }, async () => {
  for (const name of ['external', 'edited', 'substituted']) {
    const srt = path.join(dir, name + '.srt');
    await replace(name, { subtitles: name === 'external' ? [] : cues });
    if (name === 'substituted') {
      await rename(srt, srt + '.old');
      await copyFile(srt + '.old', srt);
    } else {
      await writeFile(srt, '1\n00:00:00,000 --> 00:00:01,000\nMy translation\n');
    }
    const original = await readFile(srt);
    const result = await replace(name);
    assert.equal(result.srtPath, undefined);
    assert.deepEqual(await readFile(srt), original);
  }
});

test('cancellation and failed movie replacement restore the original pair and permit retry', { skip: missingTools }, async t => {
  const name = 'interrupted';
  const { outputPath, srtPath } = await replace(name, { subtitles: cues });
  assert.ok(srtPath);
  const movie = await readFile(outputPath);
  const srt = await readFile(srtPath);
  const controller = new AbortController();
  const { signal } = controller;
  const check = signal.throwIfAborted.bind(signal);
  t.mock.method(signal, 'throwIfAborted', () => {
    if (!existsSync(srtPath)) controller.abort();
    check();
  });
  await assert.rejects(replace(name, { signal }), { name: 'AbortError' });
  const assertOriginal = async () => {
    assert.deepEqual(await readFile(outputPath), movie);
    assert.deepEqual(await readFile(srtPath), srt);
  };
  await assertOriginal();
  const staging = await mkdtemp(path.join(dir, 'failed-'));
  await assert.rejects(publishStitch(path.join(staging, 'missing.mp4'), outputPath, undefined, ffprobe), { code: 'ENOENT' });
  await assertOriginal();
  await replace(name);
  assert.equal(existsSync(srtPath), false);
});

for (const failure of ['cancel', 'missing movie']) {
  test('rollback preserves a concurrent translation on ' + failure, { skip: missingTools }, async t => {
    const { outputPath, srtPath } = await replace(failure, { subtitles: cues });
    assert.ok(srtPath);
    const movie = await readFile(outputPath);
    const original = await readFile(srtPath);
    const controller = new AbortController();
    const { signal } = controller;
    const check = signal.throwIfAborted.bind(signal);
    let backup = '';
    t.mock.method(signal, 'throwIfAborted', () => {
      if (!existsSync(srtPath)) {
        const staging = readdirSync(dir).find(entry => entry.startsWith('.opentv-stitch-'));
        assert.ok(staging);
        backup = path.join(dir, staging, 'previous.srt');
        writeFileSync(srtPath, 'My translation');
        if (failure === 'cancel') controller.abort();
        else unlinkSync(path.join(dir, staging, 'final.mp4'));
      }
      check();
    });
    await assert.rejects(replace(failure, { signal }), SubtitleRestoreError);
    assert.equal(await readFile(srtPath, 'utf8'), 'My translation');
    assert.deepEqual(await readFile(backup), original);
    assert.deepEqual(await readFile(outputPath), movie);
    await rm(path.dirname(backup), { recursive: true });
  });
}

async function createSubtitleLink(t: TestContext, target: string, srt: string) {
  try {
    await symlink(path.basename(target), srt);
    return true;
  } catch (error) {
    if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
    t.skip('Windows symlink privilege unavailable');
    return false;
  }
}

test('captionless exports keep subtitle symlinks and explicit captions replace only the link', { skip: missingTools }, async t => {
  const { srtPath } = await replace('linked', { subtitles: cues });
  assert.ok(srtPath);
  const target = srtPath + '.target';
  await rename(srtPath, target);
  const original = await readFile(target);
  if (!await createSubtitleLink(t, target, srtPath)) return;
  await replace('linked');
  assert.equal(await readlink(srtPath), path.basename(target));
  await replace('linked', { subtitles: [{ ...cues[0], text: 'New captions' }] });
  assert.ok((await lstat(srtPath)).isFile());
  assert.match(await readFile(srtPath, 'utf8'), /New captions/);
  assert.deepEqual(await readFile(target), original);
});

for (const existing of [true, false]) {
  test('failed captioned publication keeps a concurrent edit, existing subtitle ' + existing, async t => {
    const staging = await mkdtemp(path.join(dir, 'edited-'));
    const staged = path.join(staging, 'subtitles.srt');
    const output = path.join(dir, 'edited-' + existing);
    const srt = output + '.srt';
    if (existing) await writeFile(srt, 'Original');
    await writeFile(staged, 'New captions');
    const { signal } = new AbortController();
    t.mock.method(signal, 'throwIfAborted', () => {
      if (!existsSync(staged)) writeFileSync(srt, 'My translation');
    });
    const publication = publishStitch(path.join(staging, 'missing.mp4'), output + '.mp4', staged, undefined, signal);
    if (existing) {
      await assert.rejects(publication, SubtitleRestoreError);
      assert.equal(await readFile(path.join(staging, 'previous.srt'), 'utf8'), 'Original');
    } else await assert.rejects(publication, { code: 'ENOENT' });
    assert.equal(await readFile(srt, 'utf8'), 'My translation');
  });
}

test('failed captioned publication restores the subtitle symlink', async t => {
  const staging = await mkdtemp(path.join(dir, 'linked-'));
  const staged = path.join(staging, 'subtitles.srt');
  const srt = path.join(dir, 'rollback.srt');
  const target = srt + '.target';
  await writeFile(target, 'Translation');
  if (!await createSubtitleLink(t, target, srt)) return;
  await writeFile(staged, 'New captions');
  await assert.rejects(publishStitch(path.join(staging, 'missing.mp4'), path.join(dir, 'rollback.mp4'), staged),
    { code: 'ENOENT' });
  assert.equal(await readlink(srt), path.basename(target));
  assert.equal(await readFile(target, 'utf8'), 'Translation');
});

for (const occupied of [false, true]) {
  test('late subtitle writes survive captionless publication, occupied destination ' + occupied, { skip: missingTools }, async t => {
    const name = 'late-' + occupied;
    const { outputPath, srtPath } = await replace(name, { subtitles: cues });
    assert.ok(srtPath);
    const editor = await fs.open(srtPath, 'r+');
    t.after(() => editor.close());
    const before = new Set(readdirSync(dir));
    const move = fs.rename;
    const mock = t.mock.method(fs, 'rename', async (from: string, to: string) => {
      await move(from, to);
      if (to === outputPath) {
        await editor.truncate();
        await editor.write('Late translation', 0);
        await editor.sync();
        if (occupied) await writeFile(srtPath, 'Another save');
      }
    });
    syncBuiltinESMExports();
    t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
    const result = await replace(name);
    assert.equal(result.srtPath, undefined);
    if (occupied) {
      assert.equal(await readFile(srtPath, 'utf8'), 'Another save');
      const recovery = readdirSync(dir).find(entry => !before.has(entry) && entry.startsWith('.opentv-recovery-'));
      assert.ok(recovery);
      assert.equal(await readFile(path.join(dir, recovery, 'previous.srt'), 'utf8'), 'Late translation');
    } else assert.equal(await readFile(srtPath, 'utf8'), 'Late translation');
  });

  test('rollback without hard links, occupied destination ' + occupied, async t => {
    const staging = await mkdtemp(path.join(dir, 'unsupported-'));
    const staged = path.join(staging, 'subtitles.srt');
    const output = path.join(dir, 'unsupported-' + occupied);
    const srt = output + '.srt';
    await writeFile(srt, 'Original');
    await writeFile(staged, 'New captions');
    const mock = t.mock.method(fs, 'link', async () => {
      if (occupied) await writeFile(srt, 'Another save');
      throw Object.assign(new Error('No hard links'), { code: 'ENOTSUP' });
    });
    syncBuiltinESMExports();
    t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
    const publication = publishStitch(path.join(staging, 'missing.mp4'), output + '.mp4', staged);
    if (occupied) {
      await assert.rejects(publication, SubtitleRestoreError);
      assert.equal(await readFile(path.join(staging, 'previous.srt'), 'utf8'), 'Original');
      assert.equal(await readFile(srt, 'utf8'), 'Another save');
    } else {
      await assert.rejects(publication, { code: 'ENOENT' });
      assert.equal(await readFile(srt, 'utf8'), 'Original');
    }
  });
}

test('a save at staging cleanup still reaches the retired file', { skip: missingTools }, async t => {
  const name = 'cleanup';
  const { srtPath } = await replace(name, { subtitles: cues });
  assert.ok(srtPath);
  const editor = await fs.open(srtPath, 'r+');
  t.after(() => editor.close());
  const before = new Set(readdirSync(dir));
  const remove = fs.rm;
  const mock = t.mock.method(fs, 'rm', async (file: string, options: Parameters<typeof fs.rm>[1]) => {
    if (path.basename(file).startsWith('.opentv-stitch-')) {
      await editor.truncate();
      await editor.write('Saved during cleanup', 0);
      await editor.sync();
    }
    await remove(file, options);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  await replace(name);
  assert.equal(existsSync(srtPath), false);
  const recovery = readdirSync(dir).find(entry => !before.has(entry) && entry.startsWith('.opentv-recovery-'));
  assert.ok(recovery);
  assert.equal(await readFile(path.join(dir, recovery, 'previous.srt'), 'utf8'), 'Saved during cleanup');
});

function mockFfprobeTag(t: TestContext, probeBin: string, tag: string) {
  const realSpawn = childProcess.spawn;
  const mock = t.mock.method(childProcess, 'spawn', ((file: string, ...rest: unknown[]) => {
    if (file !== probeBin) return (realSpawn as (...args: unknown[]) => ChildProcess)(file, ...rest);
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const child = Object.assign(new EventEmitter(), {
      stdout,
      stderr,
      pid: undefined,
      exitCode: null,
      signalCode: null,
      kill: () => true,
    }) as unknown as ChildProcess;
    queueMicrotask(() => {
      stdout.end(JSON.stringify({ format: { tags: { opentv_srt_v1: tag } } }));
      stderr.end();
      child.emit('close', 0);
    });
    return child;
  }) as typeof childProcess.spawn);
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
}

test('captionless publication removes unrelated staged files when recovery dir hits ENOSPC', async t => {
  const workDir = await mkdtemp(path.join(dir, 'enospc-unit-'));
  const outputPath = path.join(workDir, 'scene.mp4');
  const srtPath = path.join(workDir, 'scene.srt');
  await writeFile(outputPath, 'old-movie');
  await writeFile(srtPath, '1\n00:00:00,000 --> 00:00:01,000\nOriginal caption\n');
  const metaArgs = await sidecarMetadata(srtPath);
  const tag = metaArgs.at(-1)?.replace(/^opentv_srt_v1=/, '');
  assert.ok(tag);

  const staging = await mkdtemp(path.join(workDir, '.opentv-stitch-'));
  const stagedMovie = path.join(staging, 'final.mp4');
  await writeFile(stagedMovie, 'new-movie-bytes');
  await writeFile(path.join(staging, 'seg-000.mp4'), 'segment-media');
  await writeFile(path.join(staging, 'concat.txt'), "file 'seg-000.mp4'\n");
  await writeFile(path.join(staging, 'stitched-video.mp4'), 'stitched-media');
  await mkdir(path.join(staging, 'frames'));
  await writeFile(path.join(staging, 'frames', '001.png'), 'frame-bytes');

  const editor = await fs.open(srtPath, 'r+');
  t.after(() => editor.close());

  const fakeProbe = 'fake-ffprobe-enospc';
  mockFfprobeTag(t, fakeProbe, tag);

  const realMkdtemp = fs.mkdtemp;
  const mkdtempMock = t.mock.method(fs, 'mkdtemp', async (prefix: string, options?: Parameters<typeof fs.mkdtemp>[1]) => {
    if (path.basename(prefix).startsWith('.opentv-recovery-')) {
      throw Object.assign(new Error('No space left on device'), { code: 'ENOSPC' });
    }
    return realMkdtemp(prefix, options);
  });
  syncBuiltinESMExports();
  t.after(() => { mkdtempMock.mock.restore(); syncBuiltinESMExports(); });

  const publication = await publishStitch(stagedMovie, outputPath, undefined, fakeProbe);
  assert.equal(publication, 'keep-staging');
  assert.equal(await readFile(outputPath, 'utf8'), 'new-movie-bytes');
  assert.equal(existsSync(srtPath), false);
  assert.deepEqual(readdirSync(staging), ['previous.srt']);
  assert.equal(readdirSync(workDir).some(entry => entry.startsWith('.opentv-recovery-')), false);

  await editor.truncate();
  await editor.write('Translation saved through open editor', 0);
  await editor.sync();
  assert.equal(await readFile(path.join(staging, 'previous.srt'), 'utf8'), 'Translation saved through open editor');
});

test('failed rollback cleans unrelated staged media while preserving uncertain subtitles', async t => {
  const workDir = await mkdtemp(path.join(dir, 'rollback-prune-'));
  const staging = await mkdtemp(path.join(workDir, '.opentv-stitch-'));
  const staged = path.join(staging, 'subtitles.srt');
  const outputPath = path.join(workDir, 'scene.mp4');
  const srt = path.join(workDir, 'scene.srt');
  await writeFile(srt, 'Original');
  await writeFile(staged, 'New captions');
  await writeFile(path.join(staging, 'seg-000.mp4'), 'segment-media');
  await writeFile(path.join(staging, 'stitched-video.mp4'), 'stitched-media');
  await writeFile(path.join(staging, 'concat.txt'), "file 'seg-000.mp4'\n");

  const { signal } = new AbortController();
  t.mock.method(signal, 'throwIfAborted', () => {
    if (!existsSync(staged)) writeFileSync(srt, 'My translation');
  });

  await assert.rejects(
    publishStitch(path.join(staging, 'missing.mp4'), outputPath, staged, undefined, signal),
    SubtitleRestoreError,
  );
  assert.equal(await readFile(srt, 'utf8'), 'My translation');
  assert.equal(await readFile(path.join(staging, 'previous.srt'), 'utf8'), 'Original');
  assert.deepEqual(readdirSync(staging), ['previous.srt']);
});

test('failed recovery rename removes empty recovery dir and unrelated staged files', async t => {
  const workDir = await mkdtemp(path.join(dir, 'enospc-rename-'));
  const outputPath = path.join(workDir, 'scene.mp4');
  const srtPath = path.join(workDir, 'scene.srt');
  await writeFile(outputPath, 'old-movie');
  await writeFile(srtPath, '1\n00:00:00,000 --> 00:00:01,000\nOriginal caption\n');
  const tag = (await sidecarMetadata(srtPath)).at(-1)?.replace(/^opentv_srt_v1=/, '');
  assert.ok(tag);

  const staging = await mkdtemp(path.join(workDir, '.opentv-stitch-'));
  const stagedMovie = path.join(staging, 'final.mp4');
  await writeFile(stagedMovie, 'new-movie-bytes');
  await writeFile(path.join(staging, 'seg-000.mp4'), 'segment-media');
  await writeFile(path.join(staging, 'stitched-video.mp4'), 'stitched-media');

  const editor = await fs.open(srtPath, 'r+');
  t.after(() => editor.close());

  const fakeProbe = 'fake-ffprobe-rename-fail';
  mockFfprobeTag(t, fakeProbe, tag);

  const realRename = fs.rename;
  const renameMock = t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (path.basename(path.dirname(to)).startsWith('.opentv-recovery-')) {
      throw Object.assign(new Error('No space left on device'), { code: 'ENOSPC' });
    }
    return realRename(from, to);
  });
  syncBuiltinESMExports();
  t.after(() => { renameMock.mock.restore(); syncBuiltinESMExports(); });

  const publication = await publishStitch(stagedMovie, outputPath, undefined, fakeProbe);
  assert.equal(publication, 'keep-staging');
  assert.equal(await readFile(outputPath, 'utf8'), 'new-movie-bytes');
  assert.deepEqual(readdirSync(staging), ['previous.srt']);
  assert.equal(readdirSync(workDir).some(entry => entry.startsWith('.opentv-recovery-')), false);

  await editor.truncate();
  await editor.write('Saved after recovery rename failure', 0);
  await editor.sync();
  assert.equal(await readFile(path.join(staging, 'previous.srt'), 'utf8'), 'Saved after recovery rename failure');
});

test('failed rollback keeps both previous and uncertain withdrawn subtitles while pruning media', async t => {
  const workDir = await mkdtemp(path.join(dir, 'rollback-both-'));
  const staging = await mkdtemp(path.join(workDir, '.opentv-stitch-'));
  const staged = path.join(staging, 'subtitles.srt');
  const withdrawn = path.join(staging, 'withdrawn.srt');
  const outputPath = path.join(workDir, 'scene.mp4');
  const srt = path.join(workDir, 'scene.srt');
  await writeFile(srt, 'Original');
  await writeFile(staged, 'New captions');
  await writeFile(path.join(staging, 'seg-000.mp4'), 'segment-media');
  await writeFile(path.join(staging, 'concat.txt'), "file 'seg-000.mp4'\n");

  const { signal } = new AbortController();
  t.mock.method(signal, 'throwIfAborted', () => {
    if (!existsSync(staged)) writeFileSync(srt, 'Edited while installed');
  });
  const realLink = fs.link;
  const linkMock = t.mock.method(fs, 'link', async (from: string, to: string) => {
    if (from === staged) return realLink(from, to);
    throw Object.assign(new Error('Destination occupied'), { code: 'EEXIST' });
  });
  syncBuiltinESMExports();
  t.after(() => { linkMock.mock.restore(); syncBuiltinESMExports(); });

  await assert.rejects(
    publishStitch(path.join(staging, 'missing.mp4'), outputPath, staged, undefined, signal),
    SubtitleRestoreError,
  );
  assert.equal(await readFile(path.join(staging, 'previous.srt'), 'utf8'), 'Original');
  assert.equal(await readFile(withdrawn, 'utf8'), 'Edited while installed');
  assert.deepEqual(readdirSync(staging).sort(), ['previous.srt', 'withdrawn.srt']);
});

for (const existing of [true, false]) {
  test('captioned publication aborts without clobbering a subtitle created before install, existing ' + existing, async t => {
    const staging = await mkdtemp(path.join(dir, 'preinstall-race-'));
    const stagedMovie = path.join(staging, 'final.mp4');
    const stagedSrt = path.join(staging, 'subtitles.srt');
    const output = path.join(dir, 'preinstall-race-' + existing + '.mp4');
    const srt = output.replace(/\.mp4$/, '.srt');
    await writeFile(stagedMovie, 'new-movie');
    await writeFile(stagedSrt, 'New captions');
    if (existing) await writeFile(srt, 'Original');
    const origLink = fs.link;
    let raced = false;
    const mock = t.mock.method(fs, 'link', async (from: string, to: string) => {
      if (!raced && from === stagedSrt && to === srt) {
        raced = true;
        await writeFile(srt, 'Concurrent save');
      }
      return origLink(from, to);
    });
    syncBuiltinESMExports();
    t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
    const publication = publishStitch(stagedMovie, output, stagedSrt);
    if (existing) {
      await assert.rejects(publication, SubtitleRestoreError);
      assert.equal(await readFile(path.join(staging, 'previous.srt'), 'utf8'), 'Original');
    } else {
      await assert.rejects(publication, { code: 'EEXIST' });
    }
    assert.equal(await readFile(srt, 'utf8'), 'Concurrent save');
    assert.equal(existsSync(output), false);
    assert.equal(await readFile(stagedSrt, 'utf8'), 'New captions');
  });
}

test('failed captioned publication restores subtitle symlink without hard links', async t => {
  const staging = await mkdtemp(path.join(dir, 'linked-no-hardlink-'));
  const staged = path.join(staging, 'subtitles.srt');
  const srt = path.join(dir, 'rollback-no-hardlink.srt');
  const target = srt + '.target';
  await writeFile(target, 'Translation');
  if (!await createSubtitleLink(t, target, srt)) return;
  await writeFile(staged, 'New captions');
  const mock = t.mock.method(fs, 'link', async () => {
    throw Object.assign(new Error('No hard links'), { code: 'ENOTSUP' });
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  await assert.rejects(
    publishStitch(path.join(staging, 'missing.mp4'), path.join(dir, 'rollback-no-hardlink.mp4'), staged),
    { code: 'ENOENT' },
  );
  assert.equal(await readlink(srt), path.basename(target));
  assert.equal(await readFile(target, 'utf8'), 'Translation');
});

test('rollback keeps concurrent subtitle replacement on link unlink failure and copy-fallback same-bytes replacement', async t => {
  for (const mode of ['link-unlink-fail', 'copy-same-bytes'] as const) {
    const staging = await mkdtemp(path.join(dir, mode + '-'));
    const stagedSrt = path.join(staging, 'subtitles.srt');
    const output = path.join(dir, mode + '.mp4');
    const srt = output.replace(/\.mp4$/, '.srt');
    await writeFile(srt, 'Original');
    await writeFile(stagedSrt, 'New captions');
    const origUnlink = fs.unlink;
    let replacedIno: bigint | undefined;
    const replaceSrt = async (text: string) => {
      const tmp = srt + '.editor';
      await writeFile(tmp, text);
      await rename(tmp, srt);
      replacedIno = (await lstat(srt, { bigint: true })).ino;
    };
    const before = new Set(readdirSync(dir));
    const mocks: Array<{ mock: { restore(): void } }> = [
      mode === 'link-unlink-fail'
        ? t.mock.method(fs, 'unlink', async (target: string) => {
            if (target === stagedSrt) {
              await replaceSrt('Concurrent edit');
              throw Object.assign(new Error('No unlink'), { code: 'EPERM' });
            }
            return origUnlink(target);
          })
        : t.mock.method(fs, 'link', async () => {
            throw Object.assign(new Error('No hard links'), { code: 'ENOTSUP' });
          }),
    ];
    if (mode === 'copy-same-bytes') {
      if (process.platform === 'win32') {
        mocks.push(t.mock.method(fs, 'unlink', async (target: string) => {
          if (target === stagedSrt && replacedIno === undefined) await replaceSrt('New captions');
          return origUnlink(target);
        }));
      } else {
        const origOpen = fs.open;
        mocks.push(t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
          const handle = await origOpen(...args);
          if (args[0] === srt) {
            const origStat = handle.stat.bind(handle);
            handle.stat = (async (...statArgs: Parameters<typeof handle.stat>) => {
              if (replacedIno === undefined) await replaceSrt('New captions');
              return origStat(...statArgs);
            }) as typeof handle.stat;
          }
          return handle;
        }));
      }
    }
    syncBuiltinESMExports();
    try {
      await assert.rejects(publishStitch(path.join(staging, 'missing.mp4'), output, stagedSrt), SubtitleRestoreError);
      if (mode === 'link-unlink-fail') {
        assert.equal((await lstat(srt, { bigint: true })).ino, replacedIno);
      } else {
        const recovery = readdirSync(dir).find(entry => !before.has(entry) && entry.startsWith('.opentv-recovery-'));
        assert.ok(recovery);
        assert.equal((await lstat(path.join(dir, recovery, 'withdrawn.srt'), { bigint: true })).ino, replacedIno);
      }
      assert.equal(await readFile(srt, 'utf8'), mode === 'link-unlink-fail' ? 'Concurrent edit' : 'New captions');
      assert.equal(await readFile(path.join(staging, 'previous.srt'), 'utf8'), 'Original');
    } finally {
      for (const m of mocks) m.mock.restore();
      syncBuiltinESMExports();
    }
  }
});

test('rollback restores original on link unlink failure and preserves fallback write-error concurrent edits', async t => {
  const staging1 = await mkdtemp(path.join(dir, 'unlink-restore-'));
  const staged1 = path.join(staging1, 'subtitles.srt');
  const out1 = path.join(dir, 'unlink-restore.mp4');
  const srt1 = out1.replace(/\.mp4$/, '.srt');
  await writeFile(srt1, 'Original');
  await writeFile(staged1, 'Generated');
  const before1 = new Set(readdirSync(dir));
  const origUnlink = fs.unlink;
  const mock1 = t.mock.method(fs, 'unlink', async (target: string) => {
    if (target === staged1) {
      throw Object.assign(new Error('No unlink'), { code: 'EPERM' });
    }
    return origUnlink(target);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(publishStitch(path.join(staging1, 'missing.mp4'), out1, staged1), { code: 'EPERM' });
    assert.equal(await readFile(srt1, 'utf8'), 'Original');
    assert.equal(readdirSync(dir).some(entry => !before1.has(entry) && entry.startsWith('.opentv-recovery-')), false);
  } finally {
    mock1.mock.restore();
    syncBuiltinESMExports();
  }

  const staging2 = await mkdtemp(path.join(dir, 'write-err-'));
  const staged2 = path.join(staging2, 'subtitles.srt');
  const out2 = path.join(dir, 'write-err.mp4');
  const srt2 = out2.replace(/\.mp4$/, '.srt');
  await writeFile(staged2, 'Generated');
  const before2 = new Set(readdirSync(dir));
  let concurrentIno: bigint | undefined;
  const origOpen = fs.open;
  const mockLink = t.mock.method(fs, 'link', async () => {
    throw Object.assign(new Error('No hard links'), { code: 'ENOTSUP' });
  });
  const mockOpen = t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    const handle = await origOpen(...args);
    if (args[0] === srt2) {
      handle.writeFile = (async () => {
        await writeFile(srt2, 'Concurrent write during failure');
        concurrentIno = (await lstat(srt2, { bigint: true })).ino;
        throw Object.assign(new Error('Disk error'), { code: 'EIO' });
      }) as typeof handle.writeFile;
    }
    return handle;
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(publishStitch(path.join(staging2, 'missing.mp4'), out2, staged2), { code: 'EIO' });
    assert.equal(await readFile(srt2, 'utf8'), 'Concurrent write during failure');
    assert.equal((await lstat(srt2, { bigint: true })).ino, concurrentIno);
    assert.equal(readdirSync(dir).some(entry => !before2.has(entry) && entry.startsWith('.opentv-recovery-')), false);
  } finally {
    mockLink.mock.restore();
    mockOpen.mock.restore();
    syncBuiltinESMExports();
  }
});

test('captionless export under ENOSPC cleans temporary media while keeping open-editor subtitles recoverable',
  { skip: missingTools }, async t => {
    const name = 'enospc';
    const { outputPath, srtPath } = await replace(name, { subtitles: cues });
    assert.ok(srtPath);
    const editor = await fs.open(srtPath, 'r+');
    t.after(() => editor.close());
    const before = new Set(readdirSync(dir));

    const realMkdtemp = fs.mkdtemp;
    const mkdtempMock = t.mock.method(fs, 'mkdtemp', async (prefix: string, options?: Parameters<typeof fs.mkdtemp>[1]) => {
      if (path.basename(prefix).startsWith('.opentv-recovery-')) {
        throw Object.assign(new Error('No space left on device'), { code: 'ENOSPC' });
      }
      return realMkdtemp(prefix, options);
    });
    syncBuiltinESMExports();
    t.after(() => { mkdtempMock.mock.restore(); syncBuiltinESMExports(); });

    const result = await replace(name);
    assert.equal(result.srtPath, undefined);
    assert.ok(Math.abs(result.durationSec - 2.75) < 0.1);
    assert.equal(existsSync(srtPath), false);
    const { stdout } = await exec(ffprobe, [
      '-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', outputPath,
    ]);
    assert.match(stdout, /\bvideo\b/);
    assert.doesNotMatch(stdout, /\bsubtitle\b/);

    const staging = readdirSync(dir).find(entry => !before.has(entry) && entry.startsWith('.opentv-stitch-'));
    assert.ok(staging);
    assert.deepEqual(readdirSync(path.join(dir, staging)), ['previous.srt']);
    assert.equal(readdirSync(dir).some(entry => !before.has(entry) && entry.startsWith('.opentv-recovery-')), false);

    await editor.truncate();
    await editor.write('Saved under ENOSPC', 0);
    await editor.sync();
    assert.equal(await readFile(path.join(dir, staging, 'previous.srt'), 'utf8'), 'Saved under ENOSPC');
  });

test('clearing captions retires old subtitles without hard links while preserving separately edited sidecars',
  { skip: missingTools }, async t => {
    const linkMock = t.mock.method(fs, 'link', async () => {
      throw Object.assign(new Error('No hard links'), { code: 'ENOTSUP' });
    });
    syncBuiltinESMExports();
    t.after(() => { linkMock.mock.restore(); syncBuiltinESMExports(); });

    const first = await replace('no-hardlink-retire', { subtitles: cues });
    assert.ok(first.srtPath);
    assert.equal(first.sizeBytes, (await lstat(first.outputPath)).size);
    assert.match(await readFile(first.srtPath, 'utf8'), /雨停了我们走吧/);
    const second = await replace('no-hardlink-retire');
    assert.equal(second.srtPath, undefined);
    assert.equal(second.sizeBytes, (await lstat(second.outputPath)).size);
    assert.equal(existsSync(first.srtPath), false);

    const edited = await replace('no-hardlink-edited', { subtitles: cues });
    assert.ok(edited.srtPath);
    await writeFile(edited.srtPath, 'Separately edited subtitle');
    const third = await replace('no-hardlink-edited');
    assert.equal(third.srtPath, undefined);
    assert.equal(await readFile(edited.srtPath, 'utf8'), 'Separately edited subtitle');
  });

for (const scenario of [
  { name: 'empty-with-prev', existing: true, partialBytes: 0 },
  { name: 'partial-with-prev', existing: true, partialBytes: 5 },
  { name: 'partial-no-prev', existing: false, partialBytes: 5 },
]) {
  test('fallback ENOSPC removes incomplete SRT and restores original, ' + scenario.name, async t => {
    const staging = await mkdtemp(path.join(dir, 'enospc-fb-' + scenario.name + '-'));
    const staged = path.join(staging, 'subtitles.srt');
    const out = path.join(dir, 'enospc-fb-' + scenario.name + '.mp4');
    const srt = out.replace(/\.mp4$/, '.srt');
    if (scenario.existing) await writeFile(srt, 'Original');
    await writeFile(staged, 'Generated captions');

    const origOpen = fs.open;
    const mockLink = t.mock.method(fs, 'link', async () => {
      throw Object.assign(new Error('No hard links'), { code: 'ENOTSUP' });
    });
    const mockOpen = t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
      const handle = await origOpen(...args);
      if (args[0] === srt) {
        handle.writeFile = (async (data: unknown) => {
          if (scenario.partialBytes > 0) {
            const buf = Buffer.from(data as Uint8Array).subarray(0, scenario.partialBytes);
            await handle.write(buf, 0, buf.length, 0);
          }
          throw Object.assign(new Error('No space left on device'), { code: 'ENOSPC' });
        }) as typeof handle.writeFile;
      }
      return handle;
    });
    syncBuiltinESMExports();
    t.after(() => {
      mockLink.mock.restore();
      mockOpen.mock.restore();
      syncBuiltinESMExports();
    });

    await assert.rejects(publishStitch(path.join(staging, 'missing.mp4'), out, staged), { code: 'ENOSPC' });
    if (scenario.existing) {
      assert.equal(await readFile(srt, 'utf8'), 'Original');
    } else {
      assert.equal(existsSync(srt), false);
    }
  });
}

for (const code of ['ENOSPC', 'EIO'] as const) {
  test(`recovery ${code} during failed publication restores original and keeps withdrawn edits recoverable`, async t => {
    // 1) Untouched generated subtitle: recovery error never blocks restoring original beside the movie.
    const workDir1 = await mkdtemp(path.join(dir, `rec-clean-${code}-`));
    const staging1 = await mkdtemp(path.join(workDir1, '.opentv-stitch-'));
    const staged1 = path.join(staging1, 'subtitles.srt');
    const out1 = path.join(workDir1, 'scene.mp4');
    const srt1 = path.join(workDir1, 'scene.srt');
    await writeFile(srt1, 'Original');
    await writeFile(staged1, 'New captions');

    const origMkdtemp = fs.mkdtemp;
    const mkdtempMock = t.mock.method(fs, 'mkdtemp', async (prefix: string, options?: Parameters<typeof fs.mkdtemp>[1]) => {
      if (path.basename(prefix).startsWith('.opentv-recovery-')) {
        throw Object.assign(new Error('Recovery failed'), { code });
      }
      return origMkdtemp(prefix, options);
    });
    syncBuiltinESMExports();
    t.after(() => { mkdtempMock.mock.restore(); syncBuiltinESMExports(); });

    await assert.rejects(publishStitch(path.join(staging1, 'missing.mp4'), out1, staged1), { code: 'ENOENT' });
    assert.equal(await readFile(srt1, 'utf8'), 'Original');

    // 2) Concurrent edit on no-hardlink filesystem: recovery failure on withdrawn edit still preserves
    // both previous.srt and withdrawn.srt in staging without replacing the concurrent edit.
    const workDir2 = await mkdtemp(path.join(dir, `rec-edit-${code}-`));
    const staging2 = await mkdtemp(path.join(workDir2, '.opentv-stitch-'));
    const staged2 = path.join(staging2, 'subtitles.srt');
    const missingMovie2 = path.join(staging2, 'missing.mp4');
    const out2 = path.join(workDir2, 'scene.mp4');
    const srt2 = path.join(workDir2, 'scene.srt');
    await writeFile(srt2, 'Original');
    await writeFile(staged2, 'New captions');
    await writeFile(path.join(staging2, 'seg-000.mp4'), 'segment-media');

    let editor: Awaited<ReturnType<typeof fs.open>> | undefined;
    t.after(() => editor?.close());
    const origRename = fs.rename;
    const linkMock = t.mock.method(fs, 'link', async () => {
      throw Object.assign(new Error('No hard links'), { code: 'ENOTSUP' });
    });
    const renameMock = t.mock.method(fs, 'rename', async (from: string, to: string) => {
      if (from === missingMovie2 && to === out2) {
        editor = await fs.open(srt2, 'r+');
        await editor.truncate();
        await editor.write('Concurrent edit', 0);
        await editor.sync();
      }
      return origRename(from, to);
    });
    syncBuiltinESMExports();
    t.after(() => {
      linkMock.mock.restore();
      renameMock.mock.restore();
      syncBuiltinESMExports();
    });

    await assert.rejects(publishStitch(missingMovie2, out2, staged2), SubtitleRestoreError);
    assert.ok(editor);
    assert.equal(await readFile(srt2, 'utf8'), 'Concurrent edit');
    assert.equal(await readFile(path.join(staging2, 'previous.srt'), 'utf8'), 'Original');
    assert.deepEqual(readdirSync(staging2).sort(), ['previous.srt', 'withdrawn.srt']);
    await editor.truncate();
    await editor.write('Late edit after recovery error', 0);
    await editor.sync();
    assert.equal(await readFile(path.join(staging2, 'withdrawn.srt'), 'utf8'), 'Late edit after recovery error');
  });
}

test('failed captioned publication preserves raw non-UTF-8 POSIX symlink target bytes', async t => {
  if (process.platform === 'win32' || process.platform === 'darwin') {
    return t.skip('Requires POSIX raw byte filenames');
  }
  const workDir = await mkdtemp(path.join(dir, 'raw-symlink-'));
  const rawName = Buffer.from([0x61, 0xff, 0x62]);
  const targetPath = Buffer.concat([Buffer.from(workDir + '/'), rawName]);
  try {
    await writeFile(targetPath, 'Raw bytes subtitle');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EINVAL' || code === 'EILSEQ') return t.skip('Filesystem rejects non-UTF-8 filenames');
    throw error;
  }
  const srt = path.join(workDir, 'scene.srt');
  await symlink(rawName, srt);
  const staging = await mkdtemp(path.join(workDir, '.opentv-stitch-'));
  const staged = path.join(staging, 'subtitles.srt');
  await writeFile(staged, 'New captions');

  await assert.rejects(
    publishStitch(path.join(staging, 'missing.mp4'), path.join(workDir, 'scene.mp4'), staged),
    { code: 'ENOENT' },
  );
  assert.deepEqual(await readlink(srt, 'buffer'), rawName);
  assert.equal(await readFile(srt, 'utf8'), 'Raw bytes subtitle');
});

test('fallback partial write keeps concurrent prefix-matching save in recovery while restoring original', async t => {
  const workDir = await mkdtemp(path.join(dir, 'prefix-save-'));
  const staging = await mkdtemp(path.join(workDir, '.opentv-stitch-'));
  const staged = path.join(staging, 'subtitles.srt');
  const out = path.join(workDir, 'scene.mp4');
  const srt = path.join(workDir, 'scene.srt');
  const oneCue = '1\n00:00:00,250 --> 00:00:01,000\nFirst cue\n';
  const twoCues = oneCue + '\n2\n00:00:01,500 --> 00:00:02,250\nSecond cue\n';
  await writeFile(srt, 'Original subtitle');
  await writeFile(staged, twoCues);

  const origOpen = fs.open;
  const mockLink = t.mock.method(fs, 'link', async () => {
    throw Object.assign(new Error('No hard links'), { code: 'ENOTSUP' });
  });
  const mockOpen = t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    const handle = await origOpen(...args);
    if (args[0] === srt && typeof args[1] === 'number' && (args[1] & constants.O_CREAT)) {
      handle.writeFile = (async (data: unknown) => {
        const firstByte = Buffer.from(data as Uint8Array).subarray(0, 1);
        await handle.write(firstByte, 0, 1, 0);
        await writeFile(srt, oneCue);
        throw Object.assign(new Error('No space left on device'), { code: 'ENOSPC' });
      }) as typeof handle.writeFile;
    }
    return handle;
  });
  syncBuiltinESMExports();
  t.after(() => {
    mockLink.mock.restore();
    mockOpen.mock.restore();
    syncBuiltinESMExports();
  });

  await assert.rejects(publishStitch(path.join(staging, 'missing.mp4'), out, staged), { code: 'ENOSPC' });
  await rm(staging, { recursive: true, force: true });
  assert.equal(await readFile(srt, 'utf8'), 'Original subtitle');
  const recoveries = readdirSync(workDir).filter(entry => entry.startsWith('.opentv-recovery-'));
  const saved = await Promise.all(recoveries.map(async entry => {
    const candidate = path.join(workDir, entry, 'withdrawn.srt');
    return existsSync(candidate) ? readFile(candidate, 'utf8') : undefined;
  }));
  assert.ok(saved.includes(oneCue), 'Concurrent one-cue save must remain recoverable after cleanup');
});

test('low-storage remux failure releases temporary movie files before rollback copies', async t => {
  const workDir = await mkdtemp(path.join(dir, 'low-space-remux-'));
  const staging = await mkdtemp(path.join(workDir, '.opentv-stitch-'));
  const stagedMovie = path.join(staging, 'final.mp4');
  const retagged = path.join(staging, 'retagged.mp4');
  const seg = path.join(staging, 'seg-000.mp4');
  const staged = path.join(staging, 'subtitles.srt');
  const out = path.join(workDir, 'scene.mp4');
  const srt = path.join(workDir, 'scene.srt');
  await writeFile(srt, 'Original subtitle');
  await writeFile(staged, 'New captions');
  await writeFile(stagedMovie, 'staged-movie-bytes');
  await writeFile(seg, 'segment-bytes');

  const fakeFfmpeg = 'fake-ffmpeg-enospc';
  const realSpawn = childProcess.spawn;
  const origCopyFile = fs.copyFile;
  const mockLink = t.mock.method(fs, 'link', async () => {
    throw Object.assign(new Error('No hard links'), { code: 'ENOTSUP' });
  });
  const mockSpawn = t.mock.method(childProcess, 'spawn', ((file: string, args?: readonly string[], ...rest: unknown[]) => {
    if (file !== fakeFfmpeg) return (realSpawn as (...a: unknown[]) => ChildProcess)(file, args, ...rest);
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const child = Object.assign(new EventEmitter(), {
      stdout, stderr, pid: undefined, exitCode: null, signalCode: null, kill: () => true,
    }) as unknown as ChildProcess;
    queueMicrotask(() => {
      writeFileSync(retagged, 'partial-remux');
      stderr.end('No space left on device');
      stdout.end();
      child.emit('close', 1);
    });
    return child;
  }) as typeof childProcess.spawn);
  const mockCopy = t.mock.method(fs, 'copyFile', async (src: string, dest: string, mode?: number) => {
    if (dest === srt && (existsSync(stagedMovie) || existsSync(retagged) || existsSync(seg))) {
      throw Object.assign(new Error('No space left on device'), { code: 'ENOSPC' });
    }
    return origCopyFile(src, dest, mode);
  });
  syncBuiltinESMExports();
  t.after(() => {
    mockLink.mock.restore();
    mockSpawn.mock.restore();
    mockCopy.mock.restore();
    syncBuiltinESMExports();
  });

  let caught: unknown;
  try {
    await publishStitch(stagedMovie, out, staged, undefined, undefined, fakeFfmpeg);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error);
  assert.equal(caught instanceof SubtitleRestoreError, false);
  assert.equal(await readFile(srt, 'utf8'), 'Original subtitle');
  assert.equal(existsSync(stagedMovie), false);
  assert.equal(existsSync(retagged), false);
  assert.equal(existsSync(seg), false);
});

test('deferred close timestamps still retire cleared subtitles without hard links',
  { skip: missingTools }, async t => {
    const origOpen = fs.open;
    const linkMock = t.mock.method(fs, 'link', async () => {
      throw Object.assign(new Error('No hard links'), { code: 'ENOTSUP' });
    });
    const openMock = t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
      const handle = await origOpen(...args);
      if (typeof args[0] === 'string' && args[0].endsWith('.srt') && typeof args[1] === 'number' && (args[1] & constants.O_CREAT)) {
        const target = args[0];
        const origClose = handle.close.bind(handle);
        handle.close = (async () => {
          await origClose();
          const bumped = new Date(Date.now() + 2_000);
          await fs.utimes(target, bumped, bumped);
        }) as typeof handle.close;
      }
      return handle;
    });
    syncBuiltinESMExports();
    t.after(() => {
      linkMock.mock.restore();
      openMock.mock.restore();
      syncBuiltinESMExports();
    });

    const first = await replace('deferred-mtime', { subtitles: cues });
    assert.ok(first.srtPath);
    assert.equal(first.sizeBytes, (await lstat(first.outputPath)).size);
    const second = await replace('deferred-mtime');
    assert.equal(second.srtPath, undefined);
    assert.equal(second.sizeBytes, (await lstat(second.outputPath)).size);
    assert.equal(existsSync(first.srtPath), false);
  });


