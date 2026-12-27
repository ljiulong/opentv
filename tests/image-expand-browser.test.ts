import { answerAppConfirmation } from './helpers/app-confirmation.ts';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PNG } from 'pngjs';
import { createServer } from '../server/index.ts';
import { browserTestConfig } from './helpers/browser.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

const mix = (a: number[], b: number[], t: number) => a.map((v, i) => v + (b[i] - v) * Math.min(1, Math.max(0, t)));

// One wide sunset. The picture on the canvas is the middle of it; the stand-in model returns all of it.
function scenery(u: number, v: number) {
  const ridge = 0.6 - 0.07 * Math.sin(u * 5 + 1) - 0.03 * Math.sin(u * 17) - 0.012 * Math.sin(u * 43);
  const hill = 0.74 - 0.05 * Math.sin(u * 3 + 3) - 0.02 * Math.sin(u * 13 + 2);
  const sun = Math.hypot((u - 0.5) * 16 / 9, v - 0.42);
  if (v > hill) return mix([38, 48, 70], [14, 18, 32], (v - hill) * 4);
  if (v > ridge) return mix([118, 78, 104], [70, 58, 92], (v - ridge) * 6);
  const sky = mix(mix([62, 70, 122], [226, 122, 104], v * 1.9), [255, 196, 128], (v - 0.32) * 3.2);
  return sun < 0.075 ? [255, 240, 206] : mix([255, 222, 160], sky, sun * 2.6 + 0.12);
}

function render(width: number, height: number, color: (x: number, y: number) => number[]) {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) png.data.set([...color(x, y).map(Math.round), 255], (y * width + x) * 4);
  }
  return PNG.sync.write(png);
}

const side = 720;
const wide = 1280;
const original = render(side, side, (x, y) => scenery((x + (wide - side) / 2) / wide, y / side));
// Edit models redraw everything, so the answer is a little darker in the middle too.
const answer = render(wide, side, (x, y) => scenery(x / wide, y / side).map(value => value * 0.94));

for (const locale of ['zh-CN', 'en-US'] as const) test('expand a picture into a new node in ' + locale, async t => {
  const { executablePath, screenshots } = browserTestConfig;
  if (!executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires web build and Chrome');
  const home = await mkdtemp(path.join(os.tmpdir(), 'expand-dialog-'));
  const fixture = manageOpenDesignFixture(t, home);
  fixture.setEnvironment({
    HOME: home, PATH: browserTestConfig.path, OPENTV_TELEMETRY: '0', TMPDIR: home, TEMP: home, TMP: home,
  });
  const studio = await createServer({
    projectsDir: path.join(home, 'projects'), configPath: path.join(home, 'config.json'),
    templatesPath: path.join(home, 'templates.json'), enableWatcher: false, tracking: { spmA: null },
  });
  fixture.trackStudio(studio);
  await studio.providers.updateUserSettings({ locale });
  // Exercise both a mixed batch and a fully restored one in the existing browser runs.
  const mixed = locale === 'en-US';
  const model = 'gpt-image-2';
  const providerId = 'studio';
  await studio.providers.upsertProvider({ id: 'opendesign-account', enabled: false });
  await studio.providers.upsertProvider({ id: providerId, name: 'Studio', baseUrl: 'https://studio.invalid/v1', apiKey: 'fixture' });
  const edits: FormData[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL | string, init?: RequestInit) => {
    if (!String(url).endsWith('/images/edits')) return Response.json({ data: [{ id: model }] });
    assert.ok(init?.body instanceof FormData);
    edits.push(init.body);
    const data = [answer, mixed ? original : answer].map(image => ({ b64_json: image.toString('base64') }));
    return Response.json({ data });
  });
  const { store } = studio;
  const { project, canvas } = await store.createProject({ name: 'Sunset' });
  const asset = await store.saveAssetBuffer(project.id, { filename: 'sunset.png', buffer: original, kind: 'image' });
  const { node } = await store.addNode(project.id, canvas.id, {
    type: 'image', position: { x: 120, y: 120 }, data: { label: 'Sunset', model, providerId, outputAssets: [asset] },
  });
  const { url } = await studio.listen(0, '127.0.0.1');
  const browser = await fixture.launchBrowser({ executablePath, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  page.setDefaultTimeout(20_000);
  await page.setViewport({ width: 1280, height: 860 });
  const shoot = async (name: string) => {
    if (screenshots) await page.screenshot({ path: path.join(screenshots, `${locale}-${name}.png`) });
  };
  await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id, { waitUntil: 'networkidle2' });
  const selector = '.react-flow__node[data-id="' + node.id + '"]';
  await page.waitForSelector(selector + ' img');
  await page.$eval(selector, el => (el as HTMLElement).click());
  const action = { 'zh-CN': 'AI 扩图', 'en-US': 'AI expand' }[locale];
  const open = `.otv-node-actions [aria-label="${action}"]`;
  await page.waitForSelector(open);
  await shoot('toolbar');
  await page.click(open);
  const size = () => page.$eval('[data-testid=expand-size]', el => el.textContent);
  await page.waitForSelector('[data-testid=expand-frame]');
  assert.equal(await page.$eval('[data-testid=expand-run]', el => (el as HTMLButtonElement).disabled), true);

  const handle = await page.waitForSelector('.otv-expand-handle[data-edge=right]');
  const box = await handle!.boundingBox();
  const [x, y] = [box!.x + box!.width / 2, box!.y + box!.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 70, y + 40, { steps: 4 });
  await shoot('drag');
  await page.mouse.up();
  const [freeWidth, freeHeight] = (await size())!.split(' × ').map(Number);
  assert.ok(freeWidth > side && Math.abs(freeHeight - side) <= 1, `dragging one edge changes the width only: ${await size()}`);
  await handle!.focus();
  await page.keyboard.press('ArrowLeft');
  assert.ok(Number((await size())!.split(' × ')[0]) < freeWidth);

  await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.otv-expand-ratios button')]
    .find(button => button.textContent === '16:9')!.click());
  await page.waitForFunction(() => document.querySelector('[data-testid=expand-size]')?.textContent === '1280 × 720');
  await shoot('ratio');
  const wideStage = await page.$eval('.otv-expand', el => el.scrollWidth <= el.clientWidth + 1);
  assert.ok(wideStage);
  await page.setViewport({ width: 420, height: 800 });
  assert.ok(await page.$eval('.otv-expand-body', el => el.scrollWidth <= el.clientWidth + 1));
  await shoot('narrow');
  await page.setViewport({ width: 1280, height: 860 });
  await page.click('[data-testid=expand-run]');
  await page.waitForSelector('[data-testid="app-confirmation"]');
  assert.match(await answerAppConfirmation(page, 'confirm'), /studio.invalid/);

  const read = async () => (await store.getCanvas(project.id, canvas.id)).nodes;
  let expanded = (await read()).find(item => item.id !== node.id);
  for (let tries = 0; tries < 100 && !expanded?.data.outputAssets?.length; tries++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    expanded = (await read()).find(item => item.id !== node.id);
  }
  await page.waitForSelector(`.react-flow__node[data-id="${expanded!.id}"] .otv-media-stage img`);
  await page.waitForNetworkIdle();
  assert.equal(expanded?.data.outputAssets?.length, 2);
  await page.$eval(`.react-flow__node[data-id="${expanded!.id}"]`, el => (el as HTMLElement).click());
  await page.waitForSelector('.otv-image-mask');
  const warnings = await page.$$eval('.otv-image-mask [role="status"]', items => items.map(item => item.textContent));
  if (mixed) {
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /image 2\b/);
  } else {
    assert.deepEqual(warnings, []);
  }
  await shoot('result');

  assert.equal(edits.length, 1);
  const mask = PNG.sync.read(Buffer.from(await (edits[0].get('mask') as Blob).arrayBuffer()));
  assert.deepEqual([mask.width, mask.height], [wide, side]);
  const alpha = (column: number) => mask.data[(300 * wide + column) * 4 + 3];
  assert.deepEqual([alpha(10), alpha(wide / 2), alpha(wide - 10)], [0, 255, 0]);
  assert.equal(edits[0].get('size'), '1280x720');
  const result = expanded?.data.outputAssets?.[0];
  assert.equal(expanded?.data.takeHistory?.at(-1)?.originalMissing, mixed ? true : undefined);
  const file = PNG.sync.read(await readFile(await store.resolveAssetAbsolutePath(project.id, result!.relativePath)));
  const before = PNG.sync.read(original);
  const pixel = (png: PNG, column: number) => [...png.data.subarray((300 * png.width + column) * 4, (300 * png.width + column) * 4 + 3)];
  assert.deepEqual(pixel(file, wide / 2), pixel(before, side / 2), 'original pixels are kept');
  const expected = scenery(10 / wide, 300 / side);
  assert.ok(pixel(file, 10).every((value, channel) => Math.abs(value - expected[channel]) <= 3),
    'the new area comes from the model, in the tone of the original');
  const source = (await read()).find(item => item.id === node.id);
  assert.equal(source?.data.outputAssets?.[0].relativePath, asset.relativePath);
});
