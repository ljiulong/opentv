import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveMediaBinaries } from '../server/media/ffmpeg.ts';
import { createServer } from './fixtures/server.ts';
import { resolveChromeBinary } from './helpers/browser.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

test('review a finished MP4 and download individual source versions', async t => {
  const executablePath = resolveChromeBinary();
  if (!executablePath) return t.skip('Requires Chrome');
  const home = await mkdtemp(path.join(os.tmpdir(), 'opentv-review-'));
  const fixture = manageOpenDesignFixture(t, home);
  const binaries = await resolveMediaBinaries();
  assert.ok(binaries.ffmpeg);
  const ffmpeg = binaries.ffmpeg;
  fixture.setEnvironment({ HOME: home, TMPDIR: home, PATH: path.dirname(ffmpeg), OPENTV_TELEMETRY: '0' });
  const studio = await createServer({
    projectsDir: path.join(home, 'projects'), configPath: path.join(home, 'config.json'),
    templatesPath: path.join(home, 'templates.json'), enableWatcher: false, writeRuntimeState: false,
  });
  fixture.trackStudio(studio);
  const { project, canvas } = await studio.store.createProject({ name: 'Review' });
  const lines = ['你是谁？', '巷道', '原来如此。'];
  const srt = path.join(home, 'dialogue.srt');
  await writeFile(srt, lines.map((line, i) =>
    `${i + 1}\n00:00:0${2 * i},000 --> 00:00:0${2 * i + 2},000\n${line}\n`).join('\n'));

  async function clip(color: string, final = false) {
    const file = path.join(home, color + '.mp4');
    execFileSync(ffmpeg, [
      '-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:d=6:s=180x320:r=24`,
      ...(final ? ['-i', srt, '-c:s', 'mov_text'] : []), '-c:v', 'libx264', file,
    ]);
    return studio.store.saveAssetBuffer(project.id, {
      filename: final ? 'initial.mp4' : 'shot.mp4', buffer: await readFile(file),
      category: final ? 'final' : 'video', kind: 'video', width: 180, height: 320,
    });
  }
  const final = await clip('red', true);
  const older = await clip('green');
  const latest = await clip('yellow');
  await studio.store.updateCanvas(project.id, canvas.id, {
    nodes: [
      { id: 'shot', type: 'video', position: { x: 80, y: 100 },
        data: { nodeType: 'video', label: 'Shot', status: 'completed', outputAssets: [latest] } },
      { id: 'edit', type: 'editor', position: { x: 490, y: 100 },
        data: { nodeType: 'editor', label: 'Edit', status: 'completed', outputAssets: [final] } },
    ], edges: [],
  });
  const { url } = await studio.listen(0, '127.0.0.1');
  const browser = await fixture.launchBrowser({ executablePath, args: ['--no-sandbox'] });

  await t.test('OPEND-7214: a video without subtitles produces no cues and unsafe paths are rejected', async () => {
    const endpoint = `/api/projects/${project.id}/assets/captions.vtt?path=`;
    const response = await studio.app.request(endpoint + encodeURIComponent(older.relativePath));
    assert.match(response.headers.get('content-type') ?? '', /^text\/vtt/);
    assert.equal((await response.text()).trim(), 'WEBVTT');
    for (const invalid of ['assets/../secret.mp4', 'assets/clip.m3u8', 'other/movie.mp4']) {
      assert.equal((await studio.app.request(endpoint + encodeURIComponent(invalid))).status, 400);
    }
  });

  await t.test('OPEND-7214: paused card and reopened lightbox follow the embedded cues after seeking', async () => {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 940 });
    await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}?lang=en`);
    const stage = '[data-id="edit"] .otv-video-stage';
    await page.waitForSelector(stage);
    await page.hover(stage);
    await page.locator(stage + ' .otv-video-hud > button').click();
    async function check(selector: string, times: number[]) {
      await page.waitForSelector(selector);
      assert.equal(await page.$eval(selector, el => (el as HTMLVideoElement).textTracks.length), 1);
      for (const time of times) {
        await page.$eval(selector, (el, seconds) => {
          const video = el as HTMLVideoElement;
          video.pause();
          video.currentTime = seconds;
        }, time);
        await page.waitForFunction((sel, text) => {
          const video = document.querySelector<HTMLVideoElement>(sel)!;
          const track = video.textTracks[0];
          return video.paused && !video.seeking && track.mode === 'showing' &&
            (track.activeCues?.[0] as VTTCue | undefined)?.text === text;
        }, { timeout: 10_000 }, selector, lines[(time - 1) / 2]);
        if (selector.startsWith(stage)) {
          const line = await page.$eval(selector, el =>
            ((el as HTMLVideoElement).textTracks[0].activeCues![0] as VTTCue).line);
          assert.ok(typeof line === 'number' && line <= -3, 'Keep captions above the playback bar');
        }
      }
    }
    await check(stage + ' video', [1, 3, 5]);
    for (const times of [[1, 5, 3], [3]]) {
      await page.hover(stage);
      await page.locator('[aria-label="Expand preview"]').click();
      await check('video.otv-lightbox-media', times);
      await page.keyboard.press('Escape');
      await page.waitForSelector('.otv-lightbox-media', { hidden: true });
    }
    assert.deepEqual(await readFile(path.join(project.rootDir, final.relativePath)), await readFile(path.join(home, 'red.mp4')));
  });

  await t.test('OPEND-7189: duplicate source names have distinct visible, accessible and download names', async () => {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 940 });
    await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}?lang=en`);
    await page.locator('[data-testid="export-settings-btn"]').click();
    await page.locator('[data-testid="export-project-videos"]').click();
    const selector = '.otv-export-files .otv-form-row a';
    await page.waitForSelector(selector);
    const rows = await page.$$eval(selector, links => links.map(link => ({
      text: link.parentElement?.textContent, label: link.getAttribute('aria-label'),
      name: link.getAttribute('download'), path: new URL((link as HTMLAnchorElement).href).searchParams.get('path'),
    })));
    assert.deepEqual(rows.map(row => row.path), [final.relativePath, latest.relativePath, older.relativePath]);
    assert.equal(rows[0].name, 'initial.mp4');
    for (const key of ['text', 'label', 'name'] as const) assert.notEqual(rows[1][key], rows[2][key], key);
    assert.deepEqual(rows.slice(1).map(row => row.name), ['shot-v2.mp4', 'shot-v1.mp4']);
  });
});
