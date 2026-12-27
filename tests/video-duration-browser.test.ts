import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CURATED_MODELS } from '../shared/model-presets.ts';
import { VALID_PNG_BUFFER } from './fixtures/media.ts';
import { browserTestConfig, resolveChromeBinary } from './helpers/browser.ts';
import { createTv104Fixture, PLUS_MEDIA_MODELS } from './helpers/opendesign-workspace-fixture.ts';

const WEB_DIST_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'dist');

test('PR-682: AtlasCloud video duration controls follow HappyWan and Seedance descriptors', async t => {
  const executablePath = resolveChromeBinary();
  if (!executablePath || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) return t.skip('Requires build and Chrome');
  const screenshots = browserTestConfig.screenshots?.trim();
  const { runtime, studio, apiUrl, url } = await createTv104Fixture(t);
  await studio.providers.upsertProvider({
    id: 'atlascloud', kind: 'atlascloud', enabled: true, baseUrl: `${apiUrl}/atlas`, apiKey: randomUUID(),
  });
  const browser = await runtime.launchBrowser({ executablePath, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
  const happywan = CURATED_MODELS.find(model => model.id === 'alibaba/happywan/image-to-video')!;
  const seedance = CURATED_MODELS.find(model => model.id === 'bytedance/seedance-2.5/image-to-video')!;
  const happywanMax = Math.max(...(happywan.capabilities?.durations ?? []));
  const seedanceMax = Math.max(...(seedance.capabilities?.durations ?? []));
  const capture = async (page: Awaited<ReturnType<typeof browser.newPage>>, filename: string) => {
    if (!screenshots) return;
    await mkdir(screenshots, { recursive: true });
    await page.screenshot({ path: path.join(screenshots, filename) });
  };
  const openDock = async (model: string, name: string) => {
    const { project, canvas } = await studio.store.createProject({ name });
    await studio.store.addNode(project.id, canvas.id, {
      id: 'video', type: 'video', position: { x: 240, y: 180 },
      data: {
        label: 'Video', nodeType: 'video', status: 'idle', model, providerId: 'atlascloud',
        mode: 'image-to-video', prompt: 'waves', aspectRatio: '9:16', resolution: '720p', durationSec: 5,
      },
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(15_000);
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}`);
    await page.waitForSelector('.react-flow__node[data-id="video"]');
    await page.$eval('.react-flow__node[data-id="video"]', element => (element as HTMLElement).click());
    await page.waitForSelector('[data-testid="dock-models-btn"]');
    return page;
  };
  const expectCost = async (page: Awaited<ReturnType<typeof browser.newPage>>, duration: number) => {
    await page.waitForFunction(expected => {
      const readout = document.querySelector('.otv-spec-readout')?.textContent ?? '';
      return readout.trim() === `${expected}s` && document.querySelector('[data-testid="dock-run-btn"]')?.textContent?.trim() === '生成';
    }, {}, duration);
    return Number((await page.$eval('.otv-dock-cost', element => element.textContent?.trim() ?? '')).replace(/[^0-9.]/g, ''));
  };
  const setDuration = async (page: Awaited<ReturnType<typeof browser.newPage>>, duration: number) => {
    const selector = '[data-testid="dock-params-popover"] input[type="range"]';
    const min = Number(await page.$eval(selector, element => element.getAttribute('min') ?? '0'));
    await page.$eval(selector, element => (element as HTMLElement).focus());
    await page.keyboard.press('Home');
    for (let value = min; value < duration; value++) await page.keyboard.press('ArrowRight');
  };

  const happyPage = await openDock(happywan.id, 'AtlasCloud HappyWan');
  await happyPage.locator('[data-testid="dock-params-btn"]').click();
  await happyPage.waitForSelector('[data-testid="dock-params-popover"] input[type="range"]');
  assert.equal(await happyPage.$eval('[data-testid="dock-params-popover"] input[type="range"]', element => element.getAttribute('max')), '45');
  assert.equal(happywanMax, 45);
  await capture(happyPage, 'happywan-duration-max.png');
  await setDuration(happyPage, 5);
  const happy5 = await expectCost(happyPage, 5);
  await capture(happyPage, 'happywan-5s-quote.png');
  await setDuration(happyPage, 20);
  const happy20 = await expectCost(happyPage, 20);
  await capture(happyPage, 'happywan-20s-quote.png');
  assert.ok(happy5 > 0);
  assert.ok(Math.abs(happy20 / happy5 - 4) < 0.001, `expected 20s quote to be 4x 5s quote, got ${happy5} and ${happy20}`);
  await happyPage.close();

  const seedancePage = await openDock(seedance.id, 'AtlasCloud Seedance 2.5');
  await seedancePage.locator('[data-testid="dock-params-btn"]').click();
  await seedancePage.waitForSelector('[data-testid="dock-params-popover"] input[type="range"]');
  assert.equal(await seedancePage.$eval('[data-testid="dock-params-popover"] input[type="range"]', element => element.getAttribute('max')), '30');
  assert.equal(seedanceMax, 30);
  await capture(seedancePage, 'seedance-duration-max.png');
  await seedancePage.close();
});

test('selecting unconfigured video and BGM nodes renders effective specs and modes without mount-time canvas writes', async t => {
  const executablePath = resolveChromeBinary();
  if (!executablePath || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) return t.skip('Requires build and Chrome');
  const { runtime, studio, state, url } = await createTv104Fixture(t);
  state.plusModels = [
    ...PLUS_MEDIA_MODELS,
    {
      model: 'kling-video-v4',
      kind: 'video',
      display_name: 'Kling V4',
      description: 'Video model with non-5s/720p defaults.',
      enabled: true,
      capabilities: {
        durations: { values: [8, 10], default: 10 },
        resolutions: { values: ['1080p'], default: '1080p' },
        aspect_ratios: ['16:9'],
      },
    },
    {
      model: 'music-studio',
      kind: 'audio_music',
      display_name: 'Music Studio',
      description: 'Music generation model.',
      enabled: true,
    },
  ];
  await studio.providers.setActiveOpenDesignWorkspace('ws_plus');
  const { project, canvas } = await studio.store.createProject({ name: 'No mount writes' });
  const frameAsset = await studio.store.saveAssetBuffer(project.id, { filename: 'frame.png', buffer: VALID_PNG_BUFFER, kind: 'image' });
  const seeded = await studio.store.updateCanvas(project.id, canvas.id, {
    nodes: [
      { id: 'img1', type: 'image', position: { x: 80, y: 160 }, data: { label: 'Frame', nodeType: 'image', status: 'completed', outputAssets: [frameAsset] } },
      { id: 'vid1', type: 'video', position: { x: 420, y: 160 }, data: { label: 'Shot', nodeType: 'video', status: 'idle', model: 'opendesign:kling-video-v4', providerId: 'opendesign-account', prompt: 'Dawn' } },
      { id: 'bgm1', type: 'audio', position: { x: 760, y: 160 }, data: { label: 'Score', nodeType: 'audio', status: 'idle', model: 'opendesign:music-studio', providerId: 'opendesign-account', audioTrackKind: 'bgm', prompt: 'Warm strings' } },
    ],
    edges: [{ id: 'e1', source: 'img1', target: 'vid1' }],
  });

  const browser = await runtime.launchBrowser({ executablePath, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  page.setDefaultTimeout(15_000);
  await page.setViewport({ width: 1440, height: 900 });
  const canvasPuts: string[] = [];
  page.on('request', req => {
    if (req.method() === 'PUT' && req.url().includes(`/canvases/${canvas.id}`)) canvasPuts.push(req.url());
  });
  await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}`);
  await page.waitForSelector('.react-flow__node[data-id="vid1"]');

  // Select the unconfigured video node: Dock renders effective 16:9 · 1080P · 10s and inferred I2V mode without mutating node.data.
  await page.$eval('.react-flow__node[data-id="vid1"]', el => (el as HTMLElement).click());
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="dock-params-btn"]')?.textContent ?? '').includes('16:9 · 1080P · 10s'),
  );
  const videoDockText = await page.$eval('.otv-param-dock', el => el.textContent ?? '');
  assert.match(videoDockText, /首帧生视频|图生视频/);
  assert.doesNotMatch(videoDockText, /文生视频/);

  // Select the BGM node: Dock displays music mode and music duration presets without mutating the canvas.
  await page.$eval('.react-flow__node[data-id="bgm1"]', el => (el as HTMLElement).click());
  await page.waitForFunction(() => (document.querySelector('.otv-param-dock')?.textContent ?? '').includes('背景音乐'));
  await page.locator('[data-testid="dock-params-btn"]').click();
  await page.waitForSelector('[data-testid="dock-music-duration-30"]');

  await new Promise(r => setTimeout(r, 900));
  const saved = await studio.store.getCanvas(project.id, canvas.id);
  const savedVideo = saved.nodes.find(n => n.id === 'vid1')!;
  assert.deepEqual(canvasPuts, [], 'Selecting unconfigured nodes must not trigger debounced canvas PUT saves');
  assert.equal(saved.revision, seeded.revision);
  assert.equal(savedVideo.data.durationSec, undefined);
  assert.equal(savedVideo.data.resolution, undefined);
  assert.equal(await page.$eval('[data-testid="undo-btn"]', el => (el as HTMLButtonElement).disabled), true);
  const selectedDurations = () => page.$$eval('[data-testid^="dock-music-duration-"]', buttons =>
    buttons.map(el => [el.textContent, el.getAttribute('aria-pressed'), el.classList.contains('active')])
      .filter(([, pressed, active]) => pressed !== 'false' || active),
  );
  assert.equal(saved.nodes.find(n => n.id === 'bgm1')!.data.durationSec, undefined);
  assert.deepEqual(await selectedDurations(), []);
  for (const seconds of [30, 90]) {
    const save = page.waitForResponse(res =>
      res.request().method() === 'PUT' && res.url().endsWith('/canvases/' + canvas.id) && res.ok(),
    );
    await page.locator(`[data-testid="dock-music-duration-${seconds}"]`).click();
    await save;
    assert.deepEqual(await selectedDurations(), [[seconds + 's', 'true', true]]);
    const updated = await studio.store.getCanvas(project.id, canvas.id);
    assert.equal(updated.nodes.find(n => n.id === 'bgm1')!.data.durationSec, seconds);
  }
  await page.close();
});
