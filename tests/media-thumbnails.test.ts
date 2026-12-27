import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { copyFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { launchBrowser, resolveChromeBinary } from './helpers/browser.ts';
import { VALID_MP4_BUFFER } from './fixtures/media.ts';
import { thumbnailServer } from './fixtures/thumbnail-server.ts';

const executablePath = resolveChromeBinary();

test('a large gallery and canvas allocate players only on demand and cull offscreen nodes', async t => {
  if (!executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires npm run build and CHROME_PATH');
  const { store, project, canvas, listen } = await thumbnailServer(t);
  const assets = await Promise.all(Array.from({ length: 30 }, async (_, i) => {
    const relativePath = 'assets/videos/shot-' + i + '.mp4';
    const file = path.join(project.rootDir, relativePath);
    if (i === 14) {
      // Exercise playback with a multi-frame clip. The other cards only need posters.
      await copyFile('examples/comic-drama-cyber-changan/assets/videos/changan-vid-1-1-246b88.mp4', file);
    } else {
      await writeFile(file, VALID_MP4_BUFFER);
    }
    return { id: 'a' + i, name: 'Shot ' + i, relativePath, createdAt: '', kind: 'video' as const };
  }));
  await store.updateCanvas(project.id, canvas.id, {
    nodes: assets.map((asset, i) => ({
      id: 'n' + i, type: 'video', position: { x: (i % 6) * 480, y: Math.floor(i / 6) * 440 },
      data: { nodeType: 'video', status: 'completed', label: asset.name, outputAssets: [asset] },
    })),
  });
  const { url } = await listen(0, '127.0.0.1');
  const browser = await launchBrowser(t, { executablePath, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  page.setDefaultTimeout(12_000);
  await page.setViewport({ width: 1400, height: 900 });
  await page.goto(url + '/assets');
  await page.waitForSelector('.otv-asset-preview img');
  assert.equal(await page.$$eval('.otv-asset-card', items => items.length), 24);
  assert.equal(await page.$('video'), null);
  await page.click('[data-testid="assets-view"] [aria-live="polite"] + button');
  await page.waitForFunction(() => document.querySelectorAll('.otv-asset-card').length === 6);
  await page.click('.otv-asset-preview');
  await page.waitForSelector('[role="dialog"] video');
  await page.keyboard.press('Escape');
  await page.waitForSelector('video', { hidden: true });

  await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id);
  // Wait for the initial fit. During measurement all nodes mount briefly at 100%.
  await page.waitForFunction(() => {
    const viewport = document.querySelector('.react-flow__viewport');
    return viewport && new DOMMatrixReadOnly(getComputedStyle(viewport).transform).a < 0.5
      && document.querySelectorAll('.otv-video-stage img').length === 30;
  });
  assert.equal(await page.$('.otv-video-stage video'), null);
  await page.keyboard.down('Control');
  await page.keyboard.press('1');
  await page.keyboard.up('Control');
  await page.waitForFunction(() => {
    const count = document.querySelectorAll('.react-flow__node').length;
    const viewport = document.querySelector('.react-flow__viewport');
    return viewport && new DOMMatrixReadOnly(getComputedStyle(viewport).transform).a === 1
      && count > 0 && count < 30;
  });
  // A node visible halfway through the zoom can be culled before playback starts.
  const stage = '[data-id="n14"] .otv-original-preview:not([inert]) .otv-video-stage';
  await page.waitForSelector(stage + ' img', { visible: true });
  await page.hover(stage);
  await page.locator(stage + ' .otv-video-hud-btn').click();
  await page.waitForSelector(stage + ' video');
  await page.waitForFunction(() => {
    const video = document.querySelector<HTMLVideoElement>('.otv-video-stage video');
    return video && !video.paused && video.readyState >= 2;
  });
  assert.equal(await page.$$eval('video', items => items.length), 1);
  await page.$eval('.otv-video-stage video', video => (video as HTMLVideoElement).pause());
  await page.waitForFunction(() => !document.querySelector('.otv-video-stage video'), { timeout: 20_000 });
});

test('storyboard shows HTTPS and blob frames lazily, and canvas detects broken video before play', async t => {
  if (!executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires npm run build and CHROME_PATH');
  const { store, project, canvas, listen } = await thumbnailServer(t);
  const { url } = await listen(0, '127.0.0.1');
  const browser = await launchBrowser(t, { executablePath, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  page.setDefaultTimeout(12_000);
  await page.setViewport({ width: 1440, height: 900 });
  const origin = 'https://media.example.test';
  const requested = new Set<string>();
  await page.setRequestInterception(true);
  page.on('request', request => {
    const target = new URL(request.url());
    if (target.origin !== origin) return void request.continue();
    requested.add(target.pathname);
    void request.respond(target.pathname === '/broken.mp4' ? { status: 404 } :
      { contentType: 'video/mp4', body: VALID_MP4_BUFFER });
  });
  const asset = (name: string, src = origin + '/' + name) => ({
    id: name, name, relativePath: name, url: src, projectId: project.id,
    kind: 'video' as const, source: 'uploaded' as const, createdAt: '',
  });
  const gallery = t.mock.method(store, 'listAssets', async () => {
    const blob = await page.evaluate(base64 => URL.createObjectURL(new Blob([
      Uint8Array.from(atob(base64), c => c.charCodeAt(0)),
    ], { type: 'video/mp4' })), VALID_MP4_BUFFER.toString('base64'));
    return [asset('template.mp4'), asset('upload.mp4', blob),
      ...Array.from({ length: 60 }, (_, i) => asset('clip-' + i + '.mp4'))];
  });
  const projectUrl = url + '/projects/' + project.id;
  await page.goto(projectUrl + '/storyboard/' + canvas.id);
  const tile = '.otv-sb-video-thumb-box';
  await page.waitForFunction(sel => {
    const videos = document.querySelectorAll<HTMLVideoElement>(sel + ' video');
    return ['https:', 'blob:'].every((protocol, i) => {
      const video = videos[i];
      return video?.currentSrc.startsWith(protocol) && video.readyState >= 2 && video.videoWidth > 0
        && video.paused && video.muted && !video.controls;
    });
  }, {}, tile);
  assert.ok(!requested.has('/clip-59.mp4'));
  await page.$$eval(tile, tiles => tiles.at(-1)?.scrollIntoView());
  await page.waitForFunction(sel => {
    const last = [...document.querySelectorAll<HTMLVideoElement>(sel + ' video')].at(-1);
    return last?.currentSrc.endsWith('/clip-59.mp4') && last.readyState >= 2;
  }, {}, tile);
  await page.click(tile);
  const detail = '.otv-sb-visual-stage';
  await page.waitForSelector(detail + ' video');
  assert.equal(await page.$$eval(detail + ' button svg', icons => icons.length), 1);
  assert.equal(await page.$(detail + ' img'), null);
  gallery.mock.restore();

  await store.updateCanvas(project.id, canvas.id, {
    nodes: ['template', 'broken'].map((id, i) => ({
      id, type: 'video', position: { x: i * 500, y: 0 },
      data: { nodeType: 'video', status: 'completed', label: id, outputAssets: [asset(id + '.mp4')] },
    })),
  });
  await page.goto(projectUrl + '/canvas/' + canvas.id);
  await page.waitForSelector('[data-id="broken"] .otv-asset-recovery button');
  await page.waitForFunction(() => document.querySelector('[data-id="template"] .otv-video-hud-time:last-of-type')?.textContent === '0:01');
});

test('OPEND-7216: drawer previews the original and keeps browser download and insertion separate', async t => {
  if (!executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires npm run build and CHROME_PATH');
  const { project, canvas, listen } = await thumbnailServer(t);
  const browser = await launchBrowser(t, { executablePath, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  const jpg = await page.evaluate(() => {
    const image = document.createElement('canvas');
    image.width = 720;
    image.height = 1280;
    return image.toDataURL('image/jpeg').split(',')[1];
  });
  await writeFile(path.join(project.rootDir, 'assets/portrait.JPG'), Buffer.from(jpg, 'base64'));
  const { url } = await listen(0, '127.0.0.1');
  await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id);
  await page.locator('.otv-rail-btn:is([aria-label="Assets"],[aria-label="资产库"])').click();
  await page.locator('.otv-asset-tile').click();
  await page.waitForFunction(() => document.querySelector<HTMLImageElement>('.otv-lightbox-media')?.naturalHeight === 1280);
  const link = await page.$eval('.otv-lightbox-bar a[download]', el => ({
    href: el.getAttribute('href'), filename: el.getAttribute('download'), format: el.textContent?.trim(),
  }));
  assert.match(link.href ?? '', /\/assets\/file\?path=assets%2Fportrait\.JPG/);
  assert.equal(link.filename, 'portrait.JPG');
  assert.equal(link.format, 'JPG');
  assert.equal(await page.$('.react-flow__node'), null);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.otv-lightbox-backdrop', { hidden: true });
  await page.locator('.otv-asset-add').click();
  await page.waitForSelector('.react-flow__node');
  assert.equal(await page.$$eval('.react-flow__node', nodes => nodes.length), 1);
});
