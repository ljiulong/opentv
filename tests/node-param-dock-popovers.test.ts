import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launchBrowser, type TestBrowser } from './helpers/browser.ts';
import { CURATED_MODELS } from '../shared/model-presets.ts';
import { OFFICIAL_MATERIAL_PRESETS } from '../shared/material-presets.ts';
import { createServer } from '../server/index.ts';
import { VALID_PNG_BUFFER } from './fixtures/media.ts';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadCanvasStore } from './helpers/canvas-store.ts';
import { computeDockPopoverLayout } from '../web/src/components/canvas/dockPopoverPosition.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_DIST_DIR = path.join(REPO_ROOT, 'web', 'dist');

// Two dock scenarios exercise WebGL. Keep the same process flags for the whole file.
function launchDockBrowser(t: TestContext, executablePath: string) {
  return launchBrowser(t, { executablePath, args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
}

// Close live pages before waiting for the HTTP server to drain their connections.
// Register before launch so a failed browser setup still releases the server.
function dockCleanup(t: TestContext, handle: Awaited<ReturnType<typeof createServer>>) {
  let browser: TestBrowser | undefined;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      await handle.close();
    }
  });
  return (instance: TestBrowser) => { browser = instance; };
}

function resolveChromePath(): string | null {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter((p): p is string => Boolean(p));
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

describe('NodeParamDock popover positioning & dismissal regressions (OPEND-7065, OPEND-7061)', () => {
  const tempDirs: string[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  const createDockServer = (root: string, extra: Partial<Parameters<typeof createServer>[0]> = {}) =>
    createServer({
      port: 0, host: '127.0.0.1', webDistDir: WEB_DIST_DIR, enableWatcher: false,
      projectsDir: path.join(root, 'projects'), configPath: path.join(root, 'config.json'),
      templatesPath: path.join(root, 'templates.json'), ...extra,
    });

  after(async () => {
    for (const dir of tempDirs) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('computes unclipped viewport placement with auto-flip and horizontal clamping', () => {
    // 1. Ample space above -> opens upward above trigger
    const upward = computeDockPopoverLayout({
      triggerRect: { top: 520, bottom: 548, left: 300, right: 420, width: 120, height: 28 },
      popoverSize: { width: 320, height: 260 },
      viewport: { width: 1440, height: 900 },
      align: 'end',
    });
    assert.equal(upward.placement, 'top');
    assert.equal(upward.left, 100);
    assert.equal(upward.bottom, 900 - (520 - 8));
    assert.equal(upward.top, undefined);
    assert.ok(upward.maxHeight >= 260);

    // 2. Trigger near top edge -> flips downward so nothing clips above viewport
    const flipped = computeDockPopoverLayout({
      triggerRect: { top: 148, bottom: 174, left: 480, right: 560, width: 80, height: 26 },
      popoverSize: { width: 320, height: 278 },
      viewport: { width: 1440, height: 900 },
      align: 'end',
    });
    assert.equal(flipped.placement, 'bottom');
    assert.equal(flipped.top, 182);
    assert.equal(flipped.bottom, undefined);
    assert.ok(flipped.top + flipped.maxHeight <= 900 - 12);

    // 3. Narrow viewport right-aligned trigger near left edge -> clamps left >= margin
    const clampLeft = computeDockPopoverLayout({
      triggerRect: { top: 480, bottom: 508, left: 30, right: 140, width: 110, height: 28 },
      popoverSize: { width: 280, height: 220 },
      viewport: { width: 480, height: 640 },
      align: 'end',
    });
    assert.equal(clampLeft.left, 12);
    assert.ok(clampLeft.left + 280 <= 480 - 12);

    // 4. Narrow viewport left-aligned trigger near right edge -> clamps right <= viewport - margin
    const clampRight = computeDockPopoverLayout({
      triggerRect: { top: 480, bottom: 508, left: 320, right: 420, width: 100, height: 28 },
      popoverSize: { width: 332, height: 280 },
      viewport: { width: 480, height: 640 },
      align: 'start',
    });
    assert.equal(clampRight.left, 480 - 12 - 332);
    assert.ok(clampRight.left >= 12);

    // 5. Ultra-narrow viewport shrinks maxWidth to fit inside margins
    const ultraNarrow = computeDockPopoverLayout({
      triggerRect: { top: 360, bottom: 388, left: 40, right: 160, width: 120, height: 28 },
      popoverSize: { width: 332, height: 280 },
      viewport: { width: 320, height: 500 },
      align: 'start',
    });
    assert.equal(ultraNarrow.maxWidth, 320 - 24);
    assert.equal(ultraNarrow.left, 12);

    // 6. Sticky bottom placement avoids vertical jumping while filtering list shrinks height
    const stickyBottom = computeDockPopoverLayout({
      triggerRect: { top: 200, bottom: 228, left: 120, right: 240, width: 120, height: 28 },
      popoverSize: { width: 332, height: 110 },
      viewport: { width: 1440, height: 900 },
      align: 'start',
      preferredPlacement: 'bottom',
    });
    assert.equal(stickyBottom.placement, 'bottom');
    assert.equal(stickyBottom.top, 236);
  });

  it('fits dock menus between canvas chrome and node actions (OPEND-7327)', () => {
    const input = {
      triggerRect: { top: 365, bottom: 571, left: 631, right: 712, width: 81, height: 206 },
      popoverSize: { width: 348, height: 282 },
      viewport: { width: 1280, height: 800 },
      bounds: { top: 115, bottom: 751, left: 57, right: 925 },
      align: 'end' as const,
    };
    const above = computeDockPopoverLayout(input);
    assert.equal(above.placement, 'top');
    assert.equal(800 - above.bottom! - above.maxHeight, 127);

    const nodeActions = { left: 406, right: 576, top: 186.4, bottom: 224.4 };
    const below = computeDockPopoverLayout({ ...input, nodeActions });
    assert.equal(below.placement, 'bottom');
    assert.equal(below.top, 579);
    assert.equal(below.top + below.maxHeight, 739);

    const narrow = computeDockPopoverLayout({
      ...input, nodeActions,
      bounds: { ...input.bounds, right: 385, bottom: 605 },
    });
    assert.equal(narrow.placement, 'top');
    assert.equal(narrow.left, 69);
    assert.equal(narrow.maxWidth, 304);
    assert.equal(800 - narrow.bottom! - narrow.maxHeight, 127);

    const flippedDock = computeDockPopoverLayout({
      ...input,
      triggerRect: { ...input.triggerRect, top: 180, bottom: 386 },
      nodeActions: { ...nodeActions, top: 400, bottom: 438 },
    });
    assert.equal(flippedDock.placement, 'bottom');
    assert.equal(flippedDock.top, 446);
    assert.equal(flippedDock.top + flippedDock.maxHeight, 739);

    const cramped = computeDockPopoverLayout({
      ...input,
      triggerRect: { ...input.triggerRect, top: 165, bottom: 415 },
      bounds: { ...input.bounds, bottom: 450 },
    });
    assert.equal(cramped.maxHeight, 60);
    assert.equal(800 - cramped.bottom! - cramped.maxHeight, 127);
  });

  it('undoes and redoes a style independently of adding a video node (OPEND-7135)', async (t) => {
    const chromePath = resolveChromePath();
    if (!existsSync(path.join(WEB_DIST_DIR, 'index.html')) || !chromePath) {
      t.skip('Requires built web/dist and local Chrome binary');
      return;
    }

    const root = await makeTempDir('opentv-style-history-');
    const handle = await createDockServer(root);
    const { url } = await handle.listen(0, '127.0.0.1');
    const registerBrowser = dockCleanup(t, handle);
    const browser = await launchDockBrowser(t, chromePath);
    registerBrowser(browser);
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    const { project, canvas } = await handle.store.createProject({ name: 'Style history' });
    await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}`);
    await page.locator('.otv-empty-card:nth-child(3)').click();
    const input = '.otv-dock-prompt-input';
    await page.waitForSelector(input);
    const prompt = '蓝色小球在白色桌面滚动。';
    await page.type(input, prompt);
    const readNode = () => page.evaluate(() => ({
      id: document.querySelector('.react-flow__node')?.getAttribute('data-id'),
      prompt: document.querySelector<HTMLElement>('.otv-dock-prompt-input')?.dataset.promptValue,
      styled: document.querySelector('.otv-dock-visual-card')?.getAttribute('data-active'),
    }));
    const original = await readNode();
    assert.ok(original.id);
    assert.equal(original.prompt, prompt);
    assert.equal(original.styled, 'false');
    const previews = '.otv-dock-visual-strip .otv-material-visual-preview';
    assert.equal(await page.$(previews), null);
    assert.deepEqual(await page.$$eval('.otv-dock-visual-card', buttons =>
      buttons.map(button => button.getBoundingClientRect().height)), [28, 28, 28]);

    const style = OFFICIAL_MATERIAL_PRESETS.find(p => p.id === 'style-guofeng-cyber-comic')!;
    await page.locator('.otv-dock-visual-card').click();
    await page.waitForSelector('[data-testid="dock-presets-popover"] .otv-mention-item');
    await page.$$eval('[data-testid="dock-presets-popover"] .otv-mention-item', (items, names) => {
      const item = items.find(el => names.some(name => el.textContent?.includes(name)));
      if (!(item instanceof HTMLElement)) throw new Error('Style preset missing');
      item.click();
    }, [style.name, style.nameEn]);
    const styled = { ...original, prompt: `${prompt}, ${style.promptSnippet}`, styled: 'true' };
    assert.deepEqual(await readNode(), styled);
    assert.equal(await page.$$eval(previews, items => items.length), 1);
    await page.locator('[data-testid="undo-btn"]').click();
    assert.deepEqual(await readNode(), original);
    assert.equal(await page.$(previews), null);
    await page.locator('[data-testid="redo-btn"]').click();
    assert.deepEqual(await readNode(), styled);

    // The material drawer also applies presets directly to the selected node.
    await page.locator('[data-testid="undo-btn"]').click();
    const materials = '.otv-rail-btn:is([aria-label="素材广场"],[aria-label="Materials"])';
    await page.locator(materials).click();
    await page.waitForSelector('[role="tab"]');
    await page.$$eval('[role="tab"]', tabs => {
      const tab = tabs.find(el => /^(风格|Styles)$/.test(el.textContent?.trim() ?? ''));
      if (!(tab instanceof HTMLElement)) throw new Error('Missing style tab');
      tab.click();
    });
    await page.waitForFunction(
      names => Array.from(document.querySelectorAll('.otv-material-card'))
        .some(item => names.some(name => item.textContent?.includes(name))),
      {}, [style.name, style.nameEn],
    );
    await page.$$eval('.otv-material-card', (items, names) => {
      const card = items.find(item => names.some(name => item.textContent?.includes(name)));
      if (!(card instanceof HTMLElement)) throw new Error('Missing material card');
      card.click();
    }, [style.name, style.nameEn]);
    await page.locator(materials).click();
    assert.deepEqual(await readNode(), styled);
    await page.locator('[data-testid="undo-btn"]').click();
    assert.deepEqual(await readNode(), original);
    await page.locator('[data-testid="redo-btn"]').click();
    assert.deepEqual(await readNode(), styled);
  });

  it('uses the same compact frame across every canvas node type', async (t) => {
    const chromePath = resolveChromePath();
    if (!existsSync(path.join(WEB_DIST_DIR, 'index.html')) || !chromePath) {
      t.skip('Requires built web/dist and local Chrome binary');
      return;
    }

    const root = await makeTempDir('opentv-dock-frame-');
    const handle = await createDockServer(root);
    const { url } = await handle.listen(0, '127.0.0.1');
    const registerBrowser = dockCleanup(t, handle);
    const browser = await launchDockBrowser(t, chromePath);
    registerBrowser(browser);
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    const types = ['text', 'script', 'director', 'image', 'video', 'audio', 'stage3d', 'editor'] as const;
    const { project, canvas } = await handle.store.createProject({ name: 'Dock frames' });
    const seeded = await handle.store.updateCanvas(project.id, canvas.id, {
      nodes: types.map((type, i) => ({
        id: type, type, position: { x: (i % 4) * 640, y: Math.floor(i / 4) * 760 },
        data: { label: type, nodeType: type, status: 'idle', prompt: 'A rainy street', ...(type === 'video' ? { model: 'bytedance/seedance-2.5/image-to-video' } : {}) },
      })),
      edges: [],
    });
    const canvasPuts: string[] = [];
    page.on('request', req => { if (req.method() === 'PUT' && req.url().includes('/canvases/')) canvasPuts.push(req.url()); });
    await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}`);
    for (const type of types) {
      const selector = `.react-flow__node[data-id="${type}"]`;
      await page.waitForSelector(selector);
      await page.$eval(selector, el => (el as HTMLElement).click());
      await page.waitForSelector(selector + '.selected', { timeout: 5000 });
      await page.waitForSelector('.otv-param-dock');
      const frame = await page.$eval('.otv-param-dock', el => {
        const style = getComputedStyle(el);
        const composer = el.querySelector('.otv-dock-composer-box');
        return {
          border: style.borderWidth,
          padding: style.padding,
          innerBackground: composer && getComputedStyle(composer).backgroundColor,
        };
      });
      assert.equal(frame.border, '4px', type);
      assert.equal(frame.padding, '10px 10px 8px', type);
      if (type !== 'stage3d' && type !== 'editor') {
        assert.equal(frame.innerBackground, 'rgba(0, 0, 0, 0)', type);
      }
    }
    await new Promise(r => setTimeout(r, 900));
    const afterSelect = await handle.store.getCanvas(project.id, canvas.id);
    assert.deepEqual([canvasPuts, afterSelect.revision, await page.$eval('[data-testid="undo-btn"]', el => (el as HTMLButtonElement).disabled)], [[], seeded.revision, true]);
  });

  function useLocalTestAccount(t: TestContext, home: string) {
    const env = t.mock.property(process, 'env');
    env.env = {
      PATH: env.env.PATH, SystemRoot: env.env.SystemRoot, NODE_TEST_CONTEXT: env.env.NODE_TEST_CONTEXT,
      HOME: home, USERPROFILE: home, AMR_HOME: path.join(home, '.amr'),
      OPENTV_HOME: home, OPENTV_TELEMETRY: '0', OPENTV_PRISM_ENV: 'off',
    };
  }

  it('unchanged regeneration clears the node badge and shows feedback for plain text', async t => {
    const chromePath = resolveChromePath();
    if (!existsSync(path.join(WEB_DIST_DIR, 'index.html')) || !chromePath) {
      t.skip('Requires built web/dist and local Chrome binary');
      return;
    }
    const root = await makeTempDir('opentv-regenerate-');
    useLocalTestAccount(t, root);
    const handle = await createDockServer(root, { writeRuntimeState: false, prismCatalog: { env: 'off' }, tracking: { spmA: null } });
    const { url } = await handle.listen(0, '127.0.0.1');
    const { project, canvas } = await handle.store.createProject({ name: 'Regenerate' });
    await handle.store.updateCanvas(project.id, canvas.id, {
      nodes: [{
        id: 'story', type: 'text', position: { x: 0, y: 0 },
        data: { label: 'Story', nodeType: 'text', status: 'completed', stale: true, prompt: 'Rain', outputText: 'Rain' },
      }],
      edges: [],
    });
    const browser = await launchDockBrowser(t, chromePath);
    t.after(async () => { await browser.close(); await handle.close(); });
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    page.setDefaultTimeout(10000);
    await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}`, { waitUntil: 'networkidle2' });
    const button = '[data-id="story"] .otv-node-stale-pill';
    await page.waitForSelector(button, { visible: true });
    await page.locator(button).click();
    await page.waitForFunction(() => /已重新生成，内容无变化|Regenerated. The content is unchanged/.test(document.body.innerText));
    assert.equal(await page.$(button), null);
    const saved = await handle.store.getCanvas(project.id, canvas.id);
    assert.equal(saved.nodes[0].data.outputText, 'Rain');
    assert.equal(saved.nodes[0].data.stale, false);
    assert.equal(saved.nodes[0].data.lastCostUsd, 0);
  });

  it('OPEND-7349: locates each invalid image without covering the node actions or dock', async t => {
    const chromePath = resolveChromePath();
    if (!existsSync(path.join(WEB_DIST_DIR, 'index.html')) || !chromePath) {
      return t.skip('Requires built web/dist and local Chrome binary');
    }
    const root = await makeTempDir('opentv-workflow-errors-');
    useLocalTestAccount(t, root);
    const handle = await createDockServer(root, { writeRuntimeState: false, prismCatalog: { env: 'off' }, tracking: { spmA: null } });
    const { url } = await handle.listen(0, '127.0.0.1');
    const { project, canvas } = await handle.store.createProject({ name: 'Workflow errors' });
    await handle.store.updateCanvas(project.id, canvas.id, {
      nodes: ['first', 'second', 'valid'].map((id, index) => ({
        id, type: 'image', position: { x: index === 2 ? 750 : index * 1500, y: 0 },
        data: {
          label: 'image', nodeType: 'image', status: 'completed', stale: id !== 'first',
          aspectRatio: '16:9', prompt: id === 'valid' ? 'A rainy street' : '',
        },
      })),
      edges: [],
    });
    const browser = await launchDockBrowser(t, chromePath);
    t.after(async () => { await browser.close(); await handle.close(); });
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    page.setDefaultTimeout(6000);
    const submissions: string[] = [];
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().endsWith('/run')) submissions.push(request.url());
    });
    await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}`, { waitUntil: 'networkidle2' });
    const action = '.otv-workflow-errors [data-slot="alert-action"] button';
    const check = async (id: string, number: number) => {
      await page.waitForFunction(target => {
        const card = document.querySelector(`.react-flow__node.selected[data-id="${target}"] .preflight-error`)?.getBoundingClientRect();
        const stage = document.querySelector('.otv-flow-wrap')?.getBoundingClientRect();
        return card && stage && Math.abs(card.left + card.right - stage.left - stage.right) < 1;
      }, {}, id);
      const layout = await page.evaluate(() => {
        const selectors = ['[data-testid="canvas-sub-bar"]', '.otv-workflow-errors .otv-toast',
          '.otv-node-actions', '.react-flow__node.selected .otv-node-surface', '.otv-param-dock', '.otv-canvas-bottom-bar'];
        const boxes = selectors.map(selector => document.querySelector(selector)!.getBoundingClientRect());
        return {
          clear: boxes.every((box, index) => !index || boxes[index - 1].bottom < box.top),
          label: document.querySelector('.otv-workflow-errors strong')?.textContent,
          title: document.querySelector('.react-flow__node.selected .otv-node-eyebrow-title')?.textContent,
        };
      });
      assert.deepEqual(layout, { clear: true, label: `#${number} image`, title: `#${number} image` });
      await page.waitForSelector('[data-run-input="prompt"] .otv-dock-prompt-input:focus');
    };
    await page.locator('.otv-bar-run-btn:enabled').click();
    await check('first', 1);
    await page.click(`${action}:nth-child(2)`);
    await check('second', 2);
    assert.equal(await page.$('.otv-canvas-bottom-bar .otv-badge-stale'), null);
    assert.equal(await page.$('[data-id="first"] .otv-node-stale-pill'), null);
    await page.$eval('.react-flow__pane', pane => pane.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: 400, clientY: 320,
    })));
    const batch = '.otv-ctx-menu .otv-ctx-item.warning';
    await page.waitForSelector(batch, { visible: true });
    assert.match(await page.$eval(batch, el => el.textContent ?? ''), /重新生成 2 个节点|Regenerate 2 Nodes/);
    await page.click(batch);
    await page.waitForSelector(`${action}:only-child`);
    await check('second', 2);
    assert.equal(await page.$$eval('.preflight-error', nodes => nodes.length), 1);
    await page.click('.react-flow__node.selected .otv-node-eyebrow-title');
    await page.keyboard.down('Control');
    await page.keyboard.press('c');
    await page.keyboard.up('Control');
    await page.waitForSelector('.otv-app > .otv-toast-stack .otv-toast', { visible: true });
    const gap = (selector: string) => page.evaluate(origin =>
      document.querySelector('.otv-app > .otv-toast-stack .otv-toast')!.getBoundingClientRect().top -
      document.querySelector(origin)!.getBoundingClientRect().bottom, selector);
    assert.ok(await gap('.otv-workflow-errors .otv-toast') >= 8, 'workflow notice');
    await page.addStyleTag({ content: '.otv-row2,.otv-workflow-errors{anchor-name:none!important}' });
    assert.ok(await gap('.otv-workflow-errors .otv-toast') >= 8, 'workflow notice without anchors');
    await page.click('.otv-workflow-errors [data-slot="alert-close"]');
    await page.waitForSelector('.otv-workflow-errors', { hidden: true });
    assert.equal(await gap('.otv-row2'), 12, 'released space after dismissal');
    assert.deepEqual(submissions, []);
  });

  it('keeps a newly selected card and its controls clear of the dock on laptop screens', async (t) => {
    const chromePath = resolveChromePath();
    if (!existsSync(path.join(WEB_DIST_DIR, 'index.html')) || !chromePath) {
      t.skip('Requires built web/dist and local Chrome binary');
      return;
    }

    const root = await makeTempDir('opentv-dock-placement-');
    const handle = await createDockServer(root);
    const { url } = await handle.listen(0, '127.0.0.1');
    const registerBrowser = dockCleanup(t, handle);
    const browser = await launchDockBrowser(t, chromePath);
    registerBrowser(browser);
    for (const [width, height] of [[1280, 800], [1366, 768], [1440, 900]]) {
      for (const type of ['image', 'video', 'stage3d']) {
        const page = await browser.newPage();
        await page.setViewport({ width, height });
        const label = `${type} at ${width}x${height}`;
        const { project, canvas } = await handle.store.createProject({ name: label });
        await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}`);
        const add = type === 'stage3d'
          ? '[data-testid="rail-sculta-3d-btn"]'
          : `.otv-empty-card:nth-child(${type === 'image' ? 2 : 3})`;
        await page.locator(add).click();
        const target = '.otv-node-actions button:nth-last-child(2)'; // Duplicate
        await page.waitForSelector(target);
        await page.waitForSelector('.otv-param-dock');
        // A centered node can still be zooming vertically during the first fit.
        await page.waitForFunction(async () => {
          const viewport = document.querySelector<HTMLElement>('.react-flow__viewport');
          if (!viewport) return false;
          const transform = viewport.style.transform;
          await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
          if (viewport.style.transform !== transform) return false;
          const card = document.querySelector('.react-flow__node.selected')?.getBoundingClientRect();
          const stage = document.querySelector('.react-flow')?.getBoundingClientRect();
          const dock = document.querySelector('.otv-param-dock')?.getBoundingClientRect();
          return card && stage && dock && card.bottom <= dock.top &&
            Math.abs(card.left + card.right - stage.left - stage.right) < 0.001;
        }, { timeout: 5000 });
        const geometry = await page.evaluate(async selector => {
          // React Flow resolves fitView on the final frame. Allow React to commit the dock adjustment.
          await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
          const card = document.querySelector('.react-flow__node.selected')!.getBoundingClientRect();
          const dock = document.querySelector('.otv-param-dock')!.getBoundingClientRect();
          const button = document.querySelector(selector)!;
          const rect = button.getBoundingClientRect();
          const x = rect.left + rect.width / 2;
          const y = rect.top + rect.height / 2;
          return {
            hit: button.contains(document.elementFromPoint(x, y)),
            cardBottom: card.bottom,
            dockTop: dock.top,
            dockBottom: dock.bottom,
          };
        }, target);
        assert.ok(geometry.cardBottom <= geometry.dockTop && geometry.dockBottom <= height,
          `${label}: ${JSON.stringify(geometry)}`);
        assert.ok(geometry.hit, label);
        if (type === 'video' || type === 'image') {
          // The card can be centered horizontally while the vertical fit is still animating.
          await page.waitForFunction(() => document.querySelector<HTMLElement>('.otv-visual-dock')?.offsetHeight === 224,
            { timeout: 5000 });
          const count = '.otv-dock-char-count';
          assert.equal(await page.$eval(count, el => el.textContent), '0');
          await page.focus('.otv-dock-prompt-input');
          await page.keyboard.sendCharacter('A slow dolly through the rain. '.repeat(20).slice(0, 588));
          await page.waitForFunction(sel => document.querySelector(sel)?.textContent === '588', {}, count);
          await page.$eval('.otv-dock-prompt-input', editor => {
            const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
            const text = walker.nextNode() ?? editor.firstChild!;
            window.getSelection()!.setBaseAndExtent(text, 0, text, 80);
          });
          await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
          assert.equal(await page.evaluate(() => window.getSelection()?.toString().length), 80);
          assert.equal(await page.$eval(count, el => el.textContent), '588');
          const layout = await page.evaluate(() => {
            const dock = document.querySelector<HTMLElement>('.otv-param-dock')!;
            const editor = dock.querySelector<HTMLElement>('.otv-dock-prompt-input')!;
            const footer = dock.querySelector('.otv-dock-footer-bar')!.getBoundingClientRect();
            const counter = dock.querySelector('.otv-dock-char-count')!.getBoundingClientRect();
            return {
              height: dock.offsetHeight,
              footerHeight: footer.height,
              dockScrolls: dock.scrollHeight > dock.clientHeight,
              editorScrolls: editor.scrollHeight > editor.clientHeight,
              countClear: editor.getBoundingClientRect().bottom <= counter.top && counter.bottom <= footer.top,
              footerVisible: footer.bottom <= dock.getBoundingClientRect().bottom,
            };
          });
          assert.deepEqual(layout, {
            height: 224, footerHeight: 36, dockScrolls: false, editorScrolls: true, countClear: true, footerVisible: true,
          }, label);
          await page.keyboard.press('ArrowRight');
          assert.equal(await page.$eval(count, el => el.textContent), '588');
        }
        await page.locator(target).click();
        await page.waitForFunction(() => document.querySelectorAll('.react-flow__node').length === 2, {
          timeout: 5000,
        });
        await page.close();
      }
    }

    // Reproduce a narrow canvas with the card panned down. Both the prompt
    // and the last control must remain reachable without changing selection.
    const page = await browser.newPage();
    await page.setViewport({ width: 900, height: 734 });
    const { project, canvas } = await handle.store.createProject({ name: 'Manual pan' });
    await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}`);
    await page.locator('.otv-rail-btn[aria-label="全部功能"], .otv-rail-btn[aria-label="Tools"]').click();
    await page.waitForSelector('.otv-drawer-header');
    await page.locator('[data-testid="rail-sculta-3d-btn"]').click();
    await page.waitForSelector('.otv-toast');
    const notification = await page.$eval('.otv-toast', el => {
      const rect = el.getBoundingClientRect();
      const header = document.querySelector('.otv-drawer-header')!.getBoundingClientRect();
      const close = document.querySelector('.otv-drawer-header-actions button:last-child')!;
      const button = close.getBoundingClientRect();
      return {
        clear: rect.top >= header.bottom && rect.top < innerHeight / 2,
        drawerClickable: close.contains(document.elementFromPoint(button.x + button.width / 2, button.y + button.height / 2)),
        compact: rect.height <= 40 && rect.right <= innerWidth,
      };
    });
    assert.deepEqual(notification, { clear: true, drawerClickable: true, compact: true });
    await page.click('.otv-toast [data-slot="alert-close"]');
    await page.waitForSelector('.otv-toast', { hidden: true });
    await page.waitForSelector('[data-testid="open-director-3d-btn"]');
    await page.waitForFunction(() => {
      const card = document.querySelector('.react-flow__node.selected')!.getBoundingClientRect();
      const stage = document.querySelector('.react-flow')!.getBoundingClientRect();
      return Math.abs(card.left + card.right - stage.left - stage.right) < 0.001 && card.top < stage.top + 80;
    });
    const stage = await page.$eval('.react-flow', el => {
      const { left, top } = el.getBoundingClientRect();
      return { left, top };
    });
    const top = await page.$eval('.react-flow__node.selected', el => el.getBoundingClientRect().top);
    const startY = stage.top + 140;
    const deltaY = 200 - (top - stage.top);
    await page.mouse.move(stage.left + 12, startY);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(stage.left + 12, startY + deltaY, { steps: 8 });
    await page.mouse.up({ button: 'middle' });
    await page.waitForSelector('.otv-param-dock-wrap[data-placement="top"]', { timeout: 5000 });
    await page.locator('[data-testid="stage3d-ai-prompt-input"]').fill('test');
    const checkAction = () => page.$eval('[data-testid="stage3d-ai-build-btn"]', button => {
      const rect = button.getBoundingClientRect();
      const card = document.querySelector('.react-flow__node.selected')!.getBoundingClientRect();
      const dock = document.querySelector('.otv-param-dock')!.getBoundingClientRect();
      const stage = document.querySelector('.react-flow')!.getBoundingClientRect();
      const prompt = document.querySelector('[data-testid="stage3d-ai-prompt-input"]')!.getBoundingClientRect();
      return {
        visible: prompt.height >= 20 && prompt.top >= dock.top && prompt.bottom <= rect.top && rect.bottom <= dock.bottom,
        hit: button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)),
        clear: dock.top >= stage.top && (dock.bottom < card.top || dock.top > card.bottom),
        offset: card.top - stage.top,
      };
    });
    const reachable = await checkAction();
    assert.ok(reachable.hit && reachable.visible && reachable.clear && Math.abs(reachable.offset - 200) < 2, JSON.stringify(reachable));
    await page.mouse.move(stage.left + 12, startY);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(stage.left + 12, startY - 38, { steps: 4 });
    await page.mouse.up({ button: 'middle' });
    await page.waitForFunction(() => {
      const dock = document.querySelector('.otv-param-dock')!.getBoundingClientRect();
      const card = document.querySelector('.react-flow__node.selected')!.getBoundingClientRect();
      return dock.top > card.bottom && dock.height >= 96;
    }, { timeout: 5000 });
    const adjusted = await checkAction();
    assert.ok(adjusted.hit && adjusted.visible && adjusted.clear, JSON.stringify(adjusted));
  });

  it('keeps errors, prompts and actions clear after pan and resize (OPEND-7281, OPEND-7293, OPEND-7309)', async (t) => {
    const chromePath = resolveChromePath();
    if (!existsSync(path.join(WEB_DIST_DIR, 'index.html')) || !chromePath) {
      t.skip('Requires built web/dist and local Chrome binary');
      return;
    }
    const root = await makeTempDir('opentv-dock-clearance-');
    const handle = await createDockServer(root);
    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await launchDockBrowser(t, chromePath);
    t.after(() => handle.close());
    const failures: string[] = [];
    for (const type of ['image', 'video', 'script', 'audio'] as const) {
      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 800 });
      const { project, canvas } = await handle.store.createProject({ name: type });
      const prompt = '月光透过薄云，远处山脊与水面相接，灯光渐亮。'.repeat(30).slice(0, 588);
      const errorMessage = '图片生成失败，当前输出尺寸与所选模型不匹配。请修改画幅或调整分辨率后重试。';
      await handle.store.updateCanvas(project.id, canvas.id, {
        nodes: [{
          id: 'card', type, position: { x: 260, y: 160 },
          data: {
            label: type, nodeType: type, prompt,
            status: type === 'image' ? 'error' : 'idle',
            ...(type === 'image' && { errorMessage, aspectRatio: '9:16' as const }),
          },
        }],
      });
      await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}`);
      await page.locator('.react-flow__node').click({ offset: { x: 50, y: 22 } });
      // The counter can mount before the rich text editor restores the saved prompt.
      await page.waitForFunction(() => {
        const input = document.querySelector('.otv-dock-prompt-input');
        return document.querySelector('.otv-dock-char-count') && input && input.scrollHeight > input.clientHeight;
      }, { timeout: 5000 });
      const inspect = async (label: string) => {
        const issues = await page.evaluate(async () => {
          const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
          await nextFrame();
          await nextFrame();
          const element = (selector: string) => document.querySelector<HTMLElement>(selector)!;
          const rect = (selector: string) => element(selector).getBoundingClientRect();
          const card = rect('.react-flow__node.selected');
          const dock = rect('.otv-param-dock');
          const stage = rect('.otv-flow-wrap');
          const issues: string[] = [];
          const clearance = Math.max(dock.left - card.right, card.left - dock.right, dock.top - card.bottom, card.top - dock.bottom);
          if (clearance < 7) issues.push('card');
          if (dock.bottom > rect('.otv-canvas-bottom-bar').top - 8 || dock.top < stage.top ||
            dock.left < stage.left || dock.right > stage.right) issues.push('toolbar or stage');
          for (const action of ['models', 'run']) {
            const button = element(`[data-testid="dock-${action}-btn"]`);
            const box = button.getBoundingClientRect();
            const target = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            if (box.top < dock.top || box.bottom > dock.bottom || !button.contains(target)) {
              issues.push(action);
            }
          }
          const input = element('.otv-dock-prompt-input');
          input.scrollTop = input.scrollHeight;
          const counter = rect('.otv-dock-char-count');
          const body = rect('.otv-dock-body');
          const footer = rect('.otv-dock-footer-bar');
          if (!input.scrollTop || input.getBoundingClientRect().bottom > counter.top ||
            counter.bottom > Math.min(body.bottom || footer.top, footer.top, dock.bottom)) issues.push('counter');
          return issues;
        });
        if (issues.length) failures.push(`${type} ${label}: ${issues.join(', ')}`);
      };
      await inspect('selected');
      if (type === 'image') {
        const before = await page.$eval('.otv-node-error-strip', strip => strip.clientHeight);
        await page.$eval('.otv-node-error-summary', span => { span.textContent = span.textContent!.repeat(3); });
        assert.ok(await page.$eval('.otv-node-error-summary', span => span.scrollWidth > span.clientWidth));
        assert.equal(await page.$eval('.otv-node-error-strip', strip => strip.clientHeight), before);
        await page.$eval('.otv-node-error-strip', strip => { (strip as HTMLElement).style.minHeight = '72px'; });
        await page.waitForFunction(height => document.querySelector('.otv-node-error-strip')!.clientHeight > height, {}, before);
        await inspect('expanded error');
        await page.locator('.otv-bar-zoom-btn').click();
        await page.locator('.otv-canvas-bottom-bar ::-p-text(75%)').click();
        await page.waitForFunction(() => document.querySelector('.otv-bar-zoom-btn')?.textContent === '75%');
        const stage = (await page.$('.otv-flow-wrap'))!;
        const frame = (await stage.boundingBox())!;
        const bottom = await page.$eval('.react-flow__node.selected', node => node.getBoundingClientRect().bottom);
        const start = frame.y + frame.height / 2;
        await page.mouse.move(frame.x + 8, start);
        await page.mouse.down({ button: 'middle' });
        await page.mouse.move(frame.x + 8, start + frame.y + frame.height - 192 - bottom, { steps: 8 });
        await page.mouse.up({ button: 'middle' });
        await inspect('manual pan');
        await page.setViewport({ width: 960, height: 730 });
        await inspect('narrow stage');
        const narrow = (await stage.boundingBox())!;
        const center = await page.$eval('.react-flow__node.selected', node => {
          const box = node.getBoundingClientRect();
          return box.left + box.width / 2;
        });
        await page.mouse.move(narrow.x + narrow.width - 16, start);
        await page.mouse.down({ button: 'middle' });
        await page.mouse.move(narrow.x + narrow.width - 16 + narrow.x + narrow.width / 2 - center, start, { steps: 8 });
        await page.mouse.up({ button: 'middle' });
        await page.waitForFunction(() => {
          const error = document.querySelector('.otv-node-error-strip')!.getBoundingClientRect();
          const dock = document.querySelector('.otv-param-dock')!.getBoundingClientRect();
          return dock.height >= 200 && dock.top >= error.bottom;
        }, { timeout: 5000 });
        await inspect('no side space');
      }
      if (type === 'video') {
        await page.$eval('.otv-canvas-bottom-bar', bar => { (bar as HTMLElement).style.paddingBottom = '48px'; });
        await inspect('taller toolbar');
      }
      await page.close();
    }
    assert.deepEqual(failures, []);
  });

  it('verifies OPEND-7065 unclipped popovers/empty states and OPEND-7061 generate/outside dismissal in headless Chrome', async (t) => {
    const indexPath = path.join(WEB_DIST_DIR, 'index.html');
    const chromePath = resolveChromePath();
    if (!existsSync(indexPath) || !chromePath) {
      t.skip('Requires built web/dist and local Chrome binary');
      return;
    }

    const tmpRoot = await makeTempDir('opentv-dock-popovers-');
    const handle = await createDockServer(tmpRoot);

    // Exercise the configured Generate path. The run request is intercepted below.
    t.mock.method(handle.providers, 'listProviders', async () => [
      { id: 'atlascloud', kind: 'atlascloud', name: 'AtlasCloud', enabled: true, hasApiKey: true },
    ]);

    t.mock.method(handle.providers, 'listModelsWithWarnings', async () => ({
      models: CURATED_MODELS.map(model => model.modality === 'video'
        ? { ...model, capabilities: { ...model.capabilities, maxTextLength: 2000 } }
        : model),
      warnings: [],
    }));

    const { project, canvas } = await handle.store.createProject({ name: 'Dock Popover Regression' });
    await handle.store.updateCanvas(project.id, canvas.id, {
      nodes: [
        {
          id: 'node-video-1',
          type: 'video',
          position: { x: 100, y: 20 },
          data: {
            label: 'Video Shot 1',
            nodeType: 'video',
            status: 'idle',
            model: 'minimax/h3-developer/text-to-video',
            mode: 'text-to-video',
            prompt: 'rainy neon street',
            aspectRatio: '9:16',
            resolution: '720p',
            durationSec: 5,
          },
        },
        {
          id: 'node-image-1',
          type: 'image',
          position: { x: 480, y: 200 },
          data: {
            label: 'Image Keyframe 1',
            nodeType: 'image',
            status: 'idle',
            model: 'google/nano-banana-3/text-to-image',
            mode: 'text-to-image',
            prompt: 'neon detective in rain',
            aspectRatio: '9:16',
            resolution: '720p',
          },
        },
      ],
      edges: [],
    });

    // Also create a single-node canvas to assert empty-state hints cleanly
    const singleCanvas = await handle.store.createCanvas(project.id, { name: 'Single Node Canvas' });
    await handle.store.updateCanvas(project.id, singleCanvas.id, {
      nodes: [
        {
          id: 'node-solo-video',
          type: 'video',
          position: { x: 140, y: 120 },
          data: {
            label: 'Solo Video',
            nodeType: 'video',
            status: 'idle',
            model: 'minimax/h3-developer/text-to-video',
            mode: 'text-to-video',
            prompt: '',
            aspectRatio: '9:16',
            resolution: '720p',
            durationSec: 5,
          },
        },
      ],
      edges: [],
    });

    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await launchDockBrowser(t, chromePath);

    const pageErrors: string[] = [];
    let runRequestCount = 0;
    const runControl: { release: (() => void) | null } = { release: null };

    t.after(() => handle.close());
    {
      const page = await browser.newPage();
      await page.setViewport({ width: 1440, height: 900 });
      page.on('pageerror', (err) => {
        pageErrors.push(err instanceof Error ? err.message : String(err));
      });

      await page.setRequestInterception(true);
      page.on('request', (req) => {
        if (req.url().includes('/run') && req.method() === 'POST') {
          runRequestCount += 1;
          runControl.release = () => {
            void req
              .respond({
                status: 500,
                contentType: 'application/json',
                body: JSON.stringify({ error: 'simulated run response' }),
              })
              .catch(() => undefined);
          };
          return;
        }
        void req.continue();
      });

      await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('[data-id="node-video-1"]');
      await new Promise((r) => setTimeout(r, 350));

      const waitPopoverOpen = (kind?: string) =>
        page.waitForFunction(
          (expectedKind) => {
            const pop = document.querySelector<HTMLElement>('.otv-dock-popover');
            if (!pop) return false;
            if (window.getComputedStyle(pop).visibility === 'hidden') return false;
            return expectedKind ? pop.dataset.popoverKind === expectedKind : true;
          },
          { timeout: 5_000 },
          kind ?? null,
        );

      const waitPopoverClosed = () =>
        page.waitForFunction(() => !document.querySelector('.otv-dock-popover'), {
          timeout: 5_000,
        });

      const inspectActivePopover = () =>
        page.evaluate(() => {
          const pop = document.querySelector<HTMLElement>('.otv-dock-popover');
          if (!pop) return null;
          const rect = pop.getBoundingClientRect();
          const style = window.getComputedStyle(pop);
          const stage = document.querySelector('.otv-flow-wrap')!.getBoundingClientRect();
          const bar = document.querySelector('.otv-canvas-bottom-bar')!.getBoundingClientRect();
          const actions = document.querySelector('.otv-node-actions')?.getBoundingClientRect();
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          const points: Array<[number, number]> = [
            [rect.left + rect.width / 2, rect.top + 8],
            [rect.left + rect.width / 2, rect.top + rect.height / 2],
            [rect.left + rect.width / 2, rect.bottom - 8],
          ];
          const hits = points.map(([x, y]) => {
            const el = document.elementFromPoint(x, y);
            return Boolean(el && (el === pop || pop.contains(el)));
          });
          const tabs = Array.from(pop.querySelectorAll<HTMLButtonElement>('[data-testid^="dock-preset-tab-"]'));
          const tabVisibility = tabs.map((btn) => {
            const br = btn.getBoundingClientRect();
            const el = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
            return {
              id: btn.dataset.testid,
              inPop: br.left >= rect.left - 1 && br.right <= rect.right + 1 && br.top >= rect.top - 1 && br.bottom <= rect.bottom + 1,
              hittable: Boolean(el && (el === btn || btn.contains(el))),
            };
          });
          return {
            kind: pop.dataset.popoverKind ?? null,
            placement: pop.dataset.popoverPlacement ?? null,
            zIndex: style.zIndex,
            inBodyPortal: pop.parentElement === document.body,
            inCanvas: rect.top >= stage.top + 11 && rect.bottom <= bar.top - 11 &&
              rect.left >= stage.left + 11 && rect.right <= stage.right - 11,
            clearOfActions: !actions || rect.top >= actions.bottom || rect.bottom <= actions.top ||
              rect.left >= actions.right || rect.right <= actions.left,
            inViewport:
              rect.left >= 0 &&
              rect.top >= 0 &&
              rect.right <= vw + 0.5 &&
              rect.bottom <= vh + 0.5,
            hits,
            tabVisibility,
          };
        });

      const clickTrigger = async (testId: string, expectedKind?: string) => {
        const sel = `[data-testid="${testId}"]`;
        await page.waitForSelector(sel);
        await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
        const box = await page.$eval(sel, (el) => {
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        await page.mouse.click(box.x, box.y);
        if (expectedKind) {
          await waitPopoverOpen(expectedKind);
        } else {
          await new Promise((r) => setTimeout(r, 80));
        }
      };

      const findUncoveredDockPoint = () =>
        page.evaluate(() => {
          const dock = document.querySelector('.otv-param-dock')?.getBoundingClientRect();
          const pop = document.querySelector('.otv-dock-popover')?.getBoundingClientRect();
          if (!dock) return null;
          const candidates: Array<[number, number]> = [
            [dock.right - 8, dock.bottom - 10],
            [dock.left + 8, dock.bottom - 10],
            [dock.left + dock.width / 2, dock.top + 14],
            [dock.right - 12, dock.top + 14],
          ];
          for (const [x, y] of candidates) {
            const insidePop =
              pop && x >= pop.left - 2 && x <= pop.right + 2 && y >= pop.top - 2 && y <= pop.bottom + 2;
            if (!insidePop) return { x, y };
          }
          return { x: dock.right - 6, y: dock.bottom - 6 };
        });

      const checkQuickModeIcons = async (nodeId: string, expected: string[]) => {
        const readIcons = (selector: string) => page.$$eval(selector, rows =>
          rows.map(row => row.querySelector('svg')?.getAttribute('data-odui-icon')),
        );
        const quickIcons = await readIcons(`[data-id="${nodeId}"] .otv-empty-try-row`);
        const menuIcons = await readIcons('[data-testid="dock-modes-popover"] .otv-mention-item');
        for (const icon of expected) {
          assert.ok(quickIcons.includes(icon) && menuIcons.includes(icon), `${nodeId} must share ${icon} with its mode menu`);
        }
      };

      // ---- OPEND-7065: Video node popovers + Escape + preset selection ----
      await page.click('[data-id="node-video-1"]');
      await page.waitForSelector('.otv-param-dock');
      await page.waitForFunction(() => document.querySelector('.otv-dock-char-count')?.textContent === '17/2000',
        { timeout: 5000 });

      const allTriggers: Array<[string, string]> = [
        ['dock-add-ref-btn', 'add-ref'],
        ['dock-presets-btn', 'presets'],
        ['dock-at-ref-btn', 'at-ref'],
        ['dock-more-btn', 'more'],
        ['dock-models-btn', 'models'],
        ['dock-modes-btn', 'modes'],
        ['dock-params-btn', 'params'],
      ];

      for (const [triggerId, kind] of allTriggers) {
        await clickTrigger(triggerId, kind);
        const info = await inspectActivePopover();
        assert.ok(info, `Popover should open for ${triggerId}`);
        assert.equal(info.inBodyPortal, true, `${triggerId} popover must portal to document.body`);
        assert.equal(info.zIndex, '90', `${triggerId} popover must render above floating agent panel (z-index: 90)`);
        assert.equal(info.inViewport, true, `${triggerId} popover must stay inside viewport`);
        assert.ok(info.inCanvas && info.clearOfActions, `${kind} must clear canvas and node controls (OPEND-7327)`);
        assert.deepEqual(info.hits, [true, true, true], `${triggerId} popover must be 100% hittable`);

        if (kind === 'modes') {
          await checkQuickModeIcons('node-video-1', ['image-line', 'film-line', 'sparkling-2-line']);
        }
        if (kind === 'at-ref') {
          const menu = '[data-testid="dock-at-ref-popover"]';
          assert.ok(await page.$(menu + ' .otv-mention-item'), 'The single node group must remain selectable');
          assert.equal(await page.$(menu + ' .otv-mention-section-label'), null, 'Hide the only group heading');
        }

        if (triggerId === 'dock-more-btn') {
          const offset = await page.$eval('[data-testid="dock-more-popover"]', popover => {
            const checkbox = popover.querySelector('input[type="checkbox"]')!;
            const seed = popover.querySelector('.otv-form-row span')!;
            return checkbox.getBoundingClientRect().left - seed.getBoundingClientRect().left;
          });
          assert.equal(offset, 0, 'Negative prompt checkbox and seed label must share a left edge');
        }

        if (triggerId === 'dock-presets-btn') {
          assert.equal(info.tabVisibility.length, 7, 'All 7 preset tabs (including quick prompts) must exist');
          for (const tab of info.tabVisibility) {
            assert.equal(tab.inPop, true, `Preset tab ${tab.id} must not overflow popover`);
            assert.equal(tab.hittable, true, `Preset tab ${tab.id} must be clickable`);
          }
        }

        // Pressing Escape must close ONLY the popover and keep NodeParamDock mounted
        await page.keyboard.press('Escape');
        await waitPopoverClosed();
        const dockStillOpen = await page.evaluate(() => Boolean(document.querySelector('.otv-param-dock')));
        assert.equal(dockStillOpen, true, `Escape from ${triggerId} popover must NOT deselect node or unmount dock`);
      }

      // Select a style preset -> fills prompt, sets active preset count, closes popover, shows checkmark when reopened
      await clickTrigger('dock-presets-btn', 'presets');
      await page.click('[data-testid="dock-presets-popover"] .otv-mention-item');
      await waitPopoverClosed();
      const afterStyle = await page.evaluate(() => ({
        prompt: document.querySelector<HTMLElement>('.otv-dock-prompt-input')?.dataset.promptValue ?? '',
        badge: document.querySelector('.otv-dock-count-dot')?.textContent?.trim() ?? '',
      }));
      assert.ok(afterStyle.prompt.includes('rainy neon street') && afterStyle.prompt.length > 25);
      assert.equal(afterStyle.badge, '1');

      // Reopen presets -> selected style has .active, and clicking quick prompt tab updates prompt
      await clickTrigger('dock-presets-btn', 'presets');
      const hasActiveStyle = await page.evaluate(() =>
        Boolean(document.querySelector('[data-testid="dock-presets-popover"] .otv-mention-item.active')),
      );
      assert.equal(hasActiveStyle, true, 'Previously chosen style preset should show active state');
      await page.click('[data-testid="dock-preset-tab-quick"]');
      await page.waitForSelector('[data-testid="dock-preset-tab-quick"].active');
      await page.click('[data-testid="dock-presets-popover"] .otv-mention-item');
      await waitPopoverClosed();

      // ---- OPEND-7065: Near-top dock, narrow viewport (900x600), and canvas zoom ----
      await page.evaluate(() => {
        const dock = document.querySelector<HTMLElement>('.otv-param-dock-wrap');
        if (dock) dock.style.top = '12px';
      });
      for (const [triggerId, kind] of [
        ['dock-presets-btn', 'presets'],
        ['dock-models-btn', 'models'],
        ['dock-params-btn', 'params'],
        ['dock-add-ref-btn', 'add-ref'],
      ] as const) {
        await clickTrigger(triggerId, kind);
        const info = await inspectActivePopover();
        assert.ok(info, `${triggerId} near top must open`);
        assert.equal(info.inViewport, true, `${triggerId} near top must stay within viewport`);
        assert.deepEqual(info.hits, [true, true, true], `${triggerId} near top must remain 100% hittable`);
        await page.keyboard.press('Escape');
        await waitPopoverClosed();
      }

      // Reset inline top and verify narrow viewport (900x600) where old stage overflow sliced presets tabs
      await page.evaluate(() => {
        const dock = document.querySelector<HTMLElement>('.otv-param-dock-wrap');
        if (dock) dock.style.top = '';
      });
      for (const [width, height] of [[960, 620], [900, 600]]) {
        await page.setViewport({ width, height });
        await page.waitForFunction(() => {
          const sidebar = document.querySelector('.otv-agent-sidebar');
          const run = document.querySelector('[data-testid="dock-run-btn"]');
          const workflow = document.querySelector('.otv-bar-run-label')?.closest('button');
          if (!sidebar || !run || !workflow) return false;
          return [run, workflow].every((button) => {
            const rect = button.getBoundingClientRect();
            return rect.width > 0 && [0.1, 0.5, 0.9].every((x) =>
              button.contains(document.elementFromPoint(rect.left + rect.width * x, rect.top + rect.height / 2)),
            );
          });
        }, { timeout: 5_000 });
      }
      for (const [triggerId, kind] of [
        ['dock-presets-btn', 'presets'],
        ['dock-add-ref-btn', 'add-ref'],
        ['dock-at-ref-btn', 'at-ref'],
        ['dock-models-btn', 'models'],
        ['dock-modes-btn', 'modes'],
        ['dock-params-btn', 'params'],
      ] as const) {
        await clickTrigger(triggerId, kind);
        const info = await inspectActivePopover();
        assert.ok(info, `${triggerId} in 900x600 must open`);
        assert.equal(info.inViewport, true, `${triggerId} in 900x600 must stay in viewport`);
        assert.ok(info.inCanvas && info.clearOfActions, `${kind} must clear controls at 900x600 (OPEND-7327)`);
        assert.deepEqual(info.hits, [true, true, true], `${triggerId} in 900x600 must be 100% hittable`);
        if (triggerId === 'dock-presets-btn') {
          for (const tab of info.tabVisibility) {
            assert.equal(tab.hittable, true, `Preset tab ${tab.id} must remain hittable in 900x600`);
          }
        }
        await page.keyboard.press('Escape');
        await waitPopoverClosed();
      }

      // Restore desktop viewport and test zoom changes while keeping popovers unclipped
      await page.setViewport({ width: 1440, height: 900 });
      await new Promise((r) => setTimeout(r, 300));
      await page.keyboard.down('Control');
      await page.keyboard.press('=');
      await page.keyboard.press('=');
      await page.keyboard.up('Control');
      await new Promise((r) => setTimeout(r, 250));
      await clickTrigger('dock-presets-btn', 'presets');
      const zoomedInfo = await inspectActivePopover();
      assert.ok(zoomedInfo && zoomedInfo.inViewport && zoomedInfo.hits.every(Boolean));
      await page.keyboard.press('Escape');
      await waitPopoverClosed();

      // ---- OPEND-7061: Image node Generate + outside clicks + menu switch + running state ----
      await page.keyboard.down('Control');
      await page.keyboard.press('0');
      await page.keyboard.up('Control');
      await new Promise((r) => setTimeout(r, 300));
      await page.click('[data-id="node-image-1"]');
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLElement>('.otv-dock-prompt-input')?.dataset.promptValue ===
          'neon detective in rain',
        { timeout: 5_000 },
      );

      // 1. Model search works, empty search shows explicit empty state, and double-clicking inside popover never spawns canvas node menu
      const initialPrompt = await page.$eval(
        '.otv-dock-prompt-input',
        (el) => (el as HTMLElement).dataset.promptValue ?? '',
      );
      assert.equal(initialPrompt, 'neon detective in rain');
      await clickTrigger('dock-models-btn', 'models');
      await page.type('[data-testid="dock-models-popover"] .otv-search-wrap input', 'ZZZZ_NO_MATCH');
      await page.waitForSelector('[data-testid="dock-models-popover"] .otv-dock-popover-empty');
      const emptySearchMsg = await page.$eval(
        '[data-testid="dock-models-popover"] .otv-dock-popover-empty',
        (el) => el.textContent?.trim() ?? '',
      );
      assert.ok(emptySearchMsg.length > 0, 'Empty model search must show explicit hint');

      const searchInputBox = await page.$eval('[data-testid="dock-models-popover"] .otv-search-wrap input', (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await page.mouse.click(searchInputBox.x, searchInputBox.y, { count: 2 });
      const spawnPickerCount = await page.$$eval('.otv-flow-wrap > .otv-popover', (els) => els.length);
      assert.equal(spawnPickerCount, 0, 'Double-clicking inside portaled popover must not trigger canvas spawnPicker');

      // 2. Direct menu switching: from models -> single click modes -> single click params
      await clickTrigger('dock-modes-btn', 'modes');
      await checkQuickModeIcons('node-image-1', ['image-edit-line', 'hd-line']);
      assert.equal(await page.$$eval('.otv-dock-popover', (els) => els.length), 1);
      await clickTrigger('dock-params-btn', 'params');
      assert.equal(await page.$$eval('.otv-dock-popover', (els) => els.length), 1);

      // Toggle param (16:9) inside params popover — popover stays open during param adjustments
      await page.evaluate(() => {
        const btn = Array.from(document.querySelectorAll('[data-testid="dock-params-popover"] button')).find((b) =>
          (b.textContent ?? '').includes('16:9'),
        ) as HTMLButtonElement | undefined;
        btn?.click();
      });
      await page.waitForFunction(
        () => document.querySelector('[data-testid="dock-params-btn"]')?.textContent?.includes('16:9') ?? false,
        { timeout: 5_000 },
      );
      assert.equal((await inspectActivePopover())?.kind, 'params', 'Adjusting params keeps popover open');

      // 3. Click prompt textarea while popover is open -> closes popover AND focuses textarea on first click
      await clickTrigger('dock-presets-btn', 'presets');
      const taCenter = await page.$eval('.otv-dock-prompt-input', (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await page.mouse.click(taCenter.x, taCenter.y);
      await waitPopoverClosed();
      assert.equal(
        await page.evaluate(() => document.activeElement?.classList.contains('otv-dock-prompt-input')),
        true,
        'Prompt textarea must receive focus on first click',
      );

      // 4. Click uncovered dock whitespace, selected node card, and disabled button in another anchor -> all close popover
      await clickTrigger('dock-modes-btn', 'modes');
      const uncoveredOutsideModes = await findUncoveredDockPoint();
      assert.ok(uncoveredOutsideModes, 'Should locate uncovered outside point on dock');
      await page.mouse.click(uncoveredOutsideModes.x, uncoveredOutsideModes.y);
      await waitPopoverClosed();

      await clickTrigger('dock-modes-btn', 'modes');
      const nodeCardMid = await page.$eval('[data-id="node-image-1"]', (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await page.mouse.click(nodeCardMid.x, nodeCardMid.y);
      await waitPopoverClosed();

      await clickTrigger('dock-modes-btn', 'modes');
      await page.evaluate(() => {
        document.querySelector('[data-testid="dock-params-btn"]')?.setAttribute('disabled', 'true');
      });
      const paramsMid = await page.$eval('[data-testid="dock-params-btn"]', (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await page.mouse.click(paramsMid.x, paramsMid.y);
      await waitPopoverClosed();
      await page.evaluate(() => {
        document.querySelector('[data-testid="dock-params-btn"]')?.removeAttribute('disabled');
      });

      // 5. Open models popover -> click Generate directly -> closes immediately, submits EXACTLY ONCE, preserves prompt & 16:9
      await clickTrigger('dock-models-btn', 'models');
      const runBtnBox = await page.$eval('[data-testid="dock-run-btn"]', (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      // The renderer can paint the optimistic status before Chrome delivers
      // the request interception event to this process under parallel CI load.
      const submitted = page.waitForRequest(
        req => req.method() === 'POST' && req.url().endsWith('/run'), { timeout: 5_000 },
      );
      await page.mouse.click(runBtnBox.x, runBtnBox.y);
      await waitPopoverClosed();
      await page.waitForFunction(
        () => Boolean(document.querySelector('[data-id="node-image-1"] .otv-node.running')),
        { timeout: 5_000 },
      );
      const request = await submitted;
      assert.match(JSON.parse(request.postData()!).expectedRevision, /^[a-f0-9]{64}$/);
      assert.equal(runRequestCount, 1, 'Clicking Generate with open popover must submit exactly once');
      const runningState = await page.evaluate(() => ({
        running: Boolean(document.querySelector('[data-id="node-image-1"] .otv-node.running')),
        prompt: document.querySelector<HTMLElement>('.otv-dock-prompt-input')?.dataset.promptValue ?? '',
        paramsLabel: document.querySelector('[data-testid="dock-params-btn"]')?.textContent ?? '',
      }));
      assert.equal(runningState.running, true, 'Node must enter running state immediately');
      assert.equal(runningState.prompt, initialPrompt, 'Closing popover must not clear prompt');
      assert.ok(runningState.paramsLabel.includes('16:9'), 'Closing popover must preserve chosen aspect ratio');

      // 6. While generating: open modes popover -> clicking disabled Generate button OR outside closes popover cleanly
      await clickTrigger('dock-modes-btn', 'modes');
      await page.mouse.click(runBtnBox.x, runBtnBox.y);
      await waitPopoverClosed();
      assert.equal(runRequestCount, 1, 'Clicking disabled Generate button must not submit a duplicate run');

      await clickTrigger('dock-params-btn', 'params');
      const uncoveredDockPoint = await findUncoveredDockPoint();
      assert.ok(uncoveredDockPoint, 'Should locate uncovered outside point on dock');
      await page.mouse.click(uncoveredDockPoint.x, uncoveredDockPoint.y);
      await waitPopoverClosed();

      runControl.release?.();
      await page.waitForFunction(
        () => !document.querySelector('[data-id="node-image-1"] .otv-node.running'),
        { timeout: 5_000 },
      );

      // 7. Clicking canvas blank area closes popover immediately
      await clickTrigger('dock-models-btn', 'models');
      const stageCorner = await page.$eval('.otv-canvas-stage', (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + 24, y: r.bottom - 90 };
      });
      await page.mouse.click(stageCorner.x, stageCorner.y);
      await waitPopoverClosed();

      // ---- Single-node canvas empty-state checks for add-ref and at-ref ----
      await page.goto(`${url}/projects/${project.id}/canvas/${singleCanvas.id}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('[data-id="node-solo-video"]');
      await new Promise((r) => setTimeout(r, 300));
      await page.click('[data-id="node-solo-video"]');
      await page.waitForSelector('.otv-param-dock');
      await page.waitForFunction(() => document.querySelector('.otv-dock-char-count')?.textContent === '0/2000',
        { timeout: 5000 });

      await clickTrigger('dock-add-ref-btn', 'add-ref');
      const addRefEmpty = await page.$eval(
        '[data-testid="dock-add-ref-popover"] .otv-dock-popover-empty',
        (el) => el.textContent?.trim() ?? '',
      );
      assert.ok(addRefEmpty.length > 0, 'add-ref must show clear empty hint when canvas has no other nodes');
      await page.keyboard.press('Escape');
      await waitPopoverClosed();

      await clickTrigger('dock-at-ref-btn', 'at-ref');
      const atRefEmpty = await page.$eval(
        '[data-testid="dock-at-ref-popover"] .otv-dock-popover-empty',
        (el) => el.textContent?.trim() ?? '',
      );
      assert.ok(atRefEmpty.length > 0, 'at-ref must show clear empty hint when no nodes or assets exist');
      await page.keyboard.press('Escape');
      await waitPopoverClosed();

      // With project assets and nodes, only show group headings while both match.
      await handle.store.saveAssetBuffer(project.id, { filename: 'harbor.png', buffer: VALID_PNG_BUFFER });
      await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}`, { waitUntil: 'domcontentloaded' });
      await page.locator('[data-id="node-video-1"]').click();
      await page.locator('.otv-dock-prompt-input').click();
      await page.keyboard.press('End');
      await page.keyboard.type(' @');
      await waitPopoverOpen('at-ref');
      const headings = '[data-testid="dock-at-ref-popover"] .otv-mention-section-label';
      await page.waitForFunction(sel => document.querySelectorAll(sel).length === 2, { timeout: 5000 }, headings);
      await page.keyboard.type('harbor');
      await page.waitForFunction(() => {
        const items = document.querySelectorAll('[data-testid="dock-at-ref-popover"] .otv-mention-item');
        return items.length === 1 && items[0].textContent?.includes('harbor');
      }, { timeout: 5000 });
      assert.equal(await page.$(headings), null, 'Hide the heading when filtering leaves only assets');

      assert.deepEqual(pageErrors, [], `Expected zero page errors, got: ${pageErrors.join('; ')}`);
    }
  });

  it('syncs style preset badge count, per-tab indicators, clear, undo/redo, and reload (OPEND-7292)', async (t) => {
    const chromePath = resolveChromePath();
    if (!existsSync(path.join(WEB_DIST_DIR, 'index.html')) || !chromePath) {
      t.skip('Requires built web/dist and local Chrome binary');
      return;
    }

    const root = await makeTempDir('opentv-style-preset-sync-');
    useLocalTestAccount(t, root);
    const handle = await createDockServer(root, { writeRuntimeState: false });
    const { url } = await handle.listen(0, '127.0.0.1');
    const registerBrowser = dockCleanup(t, handle);

    const { project, canvas } = await handle.store.createProject({ name: 'OPEND-7292 Preset Sync' });
    await handle.store.updateCanvas(project.id, canvas.id, {
      nodes: [
        {
          id: 'node-script-1',
          type: 'script',
          position: { x: 260, y: 180 },
          data: {
            label: '剧本分镜',
            nodeType: 'script',
            status: 'idle',
            prompt: '雨夜天台对峙开场',
          },
        },
      ],
    });

    const browser = await launchDockBrowser(t, chromePath);
    registerBrowser(browser);
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err instanceof Error ? err.message : String(err)));

    await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-id="node-script-1"]');
    await page.click('[data-id="node-script-1"]');
    await page.waitForSelector('[data-testid="dock-presets-btn"]');

    const waitPopoverOpen = () => page.waitForSelector('[data-testid="dock-presets-popover"]');
    const waitPopoverClosed = () =>
      page.waitForFunction(() => !document.querySelector('[data-testid="dock-presets-popover"]'), { timeout: 5_000 });

    const waitForStablePresetsButton = () =>
      page.evaluate(async () => {
        const selector = '[data-testid="dock-presets-btn"]';
        const nextFrame = () =>
          new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        const read = () => {
          const el = document.querySelector<HTMLElement>(selector);
          if (!el) return null;
          const rect = el.getBoundingClientRect();
          const x = rect.left + rect.width / 2;
          const y = rect.top + rect.height / 2;
          const hit = el.contains(document.elementFromPoint(x, y));
          return { left: rect.left, top: rect.top, width: rect.width, height: rect.height, hit };
        };
        const started = performance.now();
        let prev = read();
        let stableFrames = 0;
        while (performance.now() - started < 5_000) {
          await nextFrame();
          const cur = read();
          if (!cur || !cur.hit || cur.width <= 0 || cur.height <= 0) {
            prev = cur;
            stableFrames = 0;
            continue;
          }
          if (
            prev &&
            Math.abs(cur.left - prev.left) < 0.01 &&
            Math.abs(cur.top - prev.top) < 0.01 &&
            Math.abs(cur.width - prev.width) < 0.01 &&
            Math.abs(cur.height - prev.height) < 0.01
          ) {
            stableFrames += 1;
            if (stableFrames >= 4) return cur;
          } else {
            stableFrames = 0;
          }
          prev = cur;
        }
        throw new Error('dock-presets-btn did not stabilize');
      });

    const openPresets = async () => {
      const box = await waitForStablePresetsButton();
      await page.mouse.click(box.left + box.width / 2, box.top + box.height / 2);
      await waitPopoverOpen();
    };

    const clickPresetByNames = async (names: string[]) => {
      await page.$$eval(
        '[data-testid="dock-presets-popover"] .otv-mention-item',
        (items, targetNames) => {
          const item = items.find((el) => targetNames.some((n) => el.textContent?.includes(n)));
          if (!(item instanceof HTMLElement)) {
            throw new Error(`Preset item not found for ${targetNames.join(' / ')}`);
          }
          item.click();
        },
        names,
      );
      await waitPopoverClosed();
    };

    const readBadge = () =>
      page.evaluate(() => document.querySelector('[data-testid="dock-presets-btn"] .otv-dock-count-dot')?.textContent?.trim() ?? '');

    const readPrompt = () =>
      page.evaluate(() => document.querySelector<HTMLElement>('.otv-dock-prompt-input')?.dataset.promptValue ?? '');

    const styleA = OFFICIAL_MATERIAL_PRESETS.find((p) => p.id === 'style-cinematic-neon')!;
    const styleB = OFFICIAL_MATERIAL_PRESETS.find((p) => p.id === 'style-urban-glossy')!;
    const charA = OFFICIAL_MATERIAL_PRESETS.find((p) => p.id === 'char-linye-detective')!;
    const rhythmA = OFFICIAL_MATERIAL_PRESETS.find((p) => p.id === 'rhythm-hook-3s')!;

    // 1. Same-category multi-select in Style tab: 1 -> 2
    assert.equal(await readBadge(), '');
    await openPresets();
    const tabs = await page.$$eval('[data-testid^="dock-preset-tab-"]', buttons =>
      buttons.map(button => ({ label: button.textContent?.trim(), icon: !!button.querySelector('svg') })));
    assert.equal(tabs.length, 7);
    assert.ok(tabs.every(tab => tab.label && !tab.icon), 'Preset tabs should show text without icons');
    await clickPresetByNames([styleA.name, styleA.nameEn]);
    assert.equal(await readBadge(), '1');

    await openPresets();
    await clickPresetByNames([styleB.name, styleB.nameEn]);
    assert.equal(await readBadge(), '2', 'Selecting two presets in the same category must sync badge count to 2');

    // 2. Cross-category selections (Character + Rhythm): 2 -> 3 -> 4
    await openPresets();
    await page.click('[data-testid="dock-preset-tab-character"]');
    await clickPresetByNames([charA.name, charA.nameEn]);
    assert.equal(await readBadge(), '3');

    await openPresets();
    await page.click('[data-testid="dock-preset-tab-rhythm"]');
    await clickPresetByNames([rhythmA.name, rhythmA.nameEn]);
    assert.equal(await readBadge(), '4');

    // 3. Reopen popover: verify per-tab count indicators, multi-select active items, and non-wrapping tab geometry
    await openPresets();
    const tabInspection = await page.evaluate(() => {
      const pop = document.querySelector<HTMLElement>('[data-testid="dock-presets-popover"]');
      const popRect = pop?.getBoundingClientRect();
      const readCount = (id: string) =>
        document.querySelector(`[data-testid="dock-preset-count-${id}"]`)?.textContent?.trim() ?? '';
      const activeItems = document.querySelectorAll('[data-testid="dock-presets-popover"] .otv-mention-item.active').length;
      const tabs = Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="dock-preset-tab-"]')).map((el) => {
        const r = el.getBoundingClientRect();
        return {
          id: el.dataset.testid ?? '',
          hasSelection: el.dataset.hasSelection ?? 'false',
          height: r.height,
          inPop: Boolean(popRect && r.left >= popRect.left - 1 && r.right <= popRect.right + 1),
        };
      });
      return {
        counts: {
          character: readCount('character'),
          style: readCount('style'),
          palette: readCount('palette'),
          composition: readCount('composition'),
          rhythm: readCount('rhythm'),
          camera: readCount('camera'),
        },
        activeItems,
        tabs,
      };
    });
    assert.deepEqual(tabInspection.counts, {
      character: '1',
      style: '2',
      palette: '',
      composition: '',
      rhythm: '1',
      camera: '',
    });
    assert.equal(tabInspection.activeItems, 2, 'Both selected style presets must show active checkmarks');
    assert.equal(tabInspection.tabs.length, 7);
    for (const tab of tabInspection.tabs) {
      assert.equal(tab.inPop, true, `${tab.id} must remain inside popover bounds`);
      assert.ok(tab.height <= 28, `${tab.id} must remain single-line without wrapping (${tab.height}px)`);
    }

    // 4. Deselect one style preset in Style tab: 4 -> 3 and remove its prompt snippet cleanly
    await clickPresetByNames([styleA.name, styleA.nameEn]);
    assert.equal(await readBadge(), '3');
    const promptAfterDeselect = await readPrompt();
    assert.equal(promptAfterDeselect.includes(styleA.promptSnippet), false, 'Deselected style snippet must be removed');
    assert.equal(promptAfterDeselect.includes(styleB.promptSnippet), true, 'Remaining style snippet must stay');
    assert.equal(promptAfterDeselect.includes(charA.promptSnippet), true, 'Character snippet must stay');
    assert.equal(promptAfterDeselect.includes(rhythmA.promptSnippet), true, 'Rhythm snippet must stay');

    // 5. Quick prompt tab shows selected dot indicator without inflating NodeStylePresets badge count
    await openPresets();
    await page.click('[data-testid="dock-preset-tab-quick"]');
    await page.click('[data-testid="dock-presets-popover"] .otv-mention-item');
    await waitPopoverClosed();
    assert.equal(await readBadge(), '3');
    await openPresets();
    const quickSelected = await page.evaluate(() => ({
      hasDot: Boolean(document.querySelector('[data-testid="dock-preset-dot-quick"]')),
      hasAttr: document.querySelector<HTMLElement>('[data-testid="dock-preset-tab-quick"]')?.dataset.hasSelection,
    }));
    assert.deepEqual(quickSelected, { hasDot: true, hasAttr: 'true' });
    await page.keyboard.press('Escape');
    await waitPopoverClosed();

    // Undo quick prompt so reload checks persisted 3 presets + snippets
    await page.click('[data-testid="undo-btn"]');
    await page.waitForFunction(
      (snippet) => (document.querySelector<HTMLElement>('.otv-dock-prompt-input')?.dataset.promptValue ?? '').includes(snippet),
      { timeout: 5_000 },
      styleB.promptSnippet,
    );

    // 6. Wait for debounced canvas save, reload page, and confirm strict consistency after reload
    await new Promise((r) => setTimeout(r, 900));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-id="node-script-1"]');
    await page.click('[data-id="node-script-1"]');
    await page.waitForSelector('[data-testid="dock-presets-btn"]');
    await waitForStablePresetsButton();
    assert.equal(await readBadge(), '3', 'Badge count must persist identically across reload');

    // 7. Clear current tab ("style") then clear all, then verify Undo & Redo
    await openPresets();
    await page.click('[data-testid="dock-presets-clear-tab-btn"]');
    await page.waitForFunction(
      () => document.querySelector('[data-testid="dock-presets-btn"] .otv-dock-count-dot')?.textContent?.trim() === '2',
      { timeout: 5_000 },
    );
    assert.equal(await page.$('[data-testid="dock-preset-count-style"]'), null);

    await page.click('[data-testid="dock-presets-clear-all-btn"]');
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="dock-presets-btn"] .otv-dock-count-dot'),
      { timeout: 5_000 },
    );
    await page.keyboard.press('Escape');
    await waitPopoverClosed();

    await page.click('[data-testid="undo-btn"]');
    await page.waitForFunction(
      () => document.querySelector('[data-testid="dock-presets-btn"] .otv-dock-count-dot')?.textContent?.trim() === '2',
      { timeout: 5_000 },
    );
    await page.click('[data-testid="redo-btn"]');
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="dock-presets-btn"] .otv-dock-count-dot'),
      { timeout: 5_000 },
    );

    assert.deepEqual(pageErrors, [], `Expected zero page errors, got: ${pageErrors.join('; ')}`);
  });

  it('guards unhydrated agent sessions and infers video/audio dock modes and presets', async (t) => {
    const { useAppStore, server } = await loadCanvasStore(t);
    t.mock.method(React, 'useSyncExternalStore', (_sub: unknown, read: () => unknown) => read());
    const { NodeParamDock } = await server.ssrLoadModule('/src/components/canvas/NodeParamDock.tsx');
    const { DockAudioSpecSection, hasActiveCanvasAgentTurn } = await server.ssrLoadModule('/src/components/canvas/DockAudioSpecSection.tsx');
    const klingModel = { id: 'opendesign:kling-video-v4', name: 'kling-video-v4', displayName: 'Kling V4', providerId: 'opendesign-account', providerKind: 'opendesign-account', modality: 'video', available: true, categories: ['TEXT-TO-VIDEO', 'IMAGE-TO-VIDEO'], costTier: 'standard', supportedModes: ['text-to-video', 'image-to-video'], capabilities: { durations: [8, 10], defaultDuration: 10, resolutions: ['1080p'], defaultResolution: '1080p', defaultAspectRatio: '16:9', aspectRatios: ['16:9'] } };
    const musicModel = { id: 'opendesign:music-studio', name: 'music-studio', displayName: 'Music Studio', providerId: 'opendesign-account', providerKind: 'opendesign-account', modality: 'audio', available: true, categories: ['TEXT-TO-MUSIC'], costTier: 'standard', supportedModes: ['text-to-music'] };
    const imgNode = { id: 'img1', type: 'image' as const, position: { x: 0, y: 0 }, data: { label: 'Frame', nodeType: 'image' as const, status: 'completed' as const, outputAssets: [{ id: 'a1', kind: 'image' as const, name: 'f.png', relativePath: 'assets/f.png', createdAt: '' }] } };
    const videoNode = { id: 'v1', type: 'video' as const, position: { x: 200, y: 0 }, data: { label: 'Shot', nodeType: 'video' as const, status: 'idle' as const, model: klingModel.id, providerId: 'opendesign-account', prompt: 'Dawn' } };
    const i2vNode = { id: 'v2', type: 'video' as const, position: { x: 200, y: 80 }, data: { label: 'Shot2', nodeType: 'video' as const, status: 'idle' as const, model: klingModel.id, providerId: 'opendesign-account', prompt: 'Dusk' } };
    const bgmNode = { id: 'm1', type: 'audio' as const, position: { x: 0, y: 120 }, data: { label: 'Score', nodeType: 'audio' as const, status: 'idle' as const, model: musicModel.id, providerId: 'opendesign-account', audioTrackKind: 'bgm' as const, prompt: 'Strings' } };
    const doc = { id: 'c1', projectId: 'p1', name: 'Main', revision: 'rev-1', nodes: [imgNode, videoNode, i2vNode, bgmNode], edges: [{ id: 'e1', source: 'img1', target: 'v2' }] };
    useAppStore.setState({
      locale: 'zh-CN', bootstrapped: true, modelsLoaded: true, modelsStatus: 'ready', modelWarnings: [],
      accountStatus: { mode: 'opendesign', signedIn: true, accountScope: 'ws-1', connectorInstalled: false, checkedAt: '' },
      providers: [{ id: 'opendesign-account', kind: 'opendesign-account', name: 'OpenDesign', enabled: true, hasApiKey: true }], models: [klingModel, musicModel],
      projects: [{ id: 'p1', name: 'P1', rootDir: '/tmp/p1', aspectRatio: '9:16', createdAt: '', updatedAt: '', canvases: [{ id: 'c1', name: 'Main' }] }],
      activeProjectId: 'p1', activeCanvasId: 'c1', canvases: { 'p1:c1': doc }, refreshProjectAssets: async () => {}, refreshProjects: async () => {},
    });
    assert.deepEqual([hasActiveCanvasAgentTurn({ sessions: {}, agentTasks: [], jobs: [] }, 'p1', 'c1'), hasActiveCanvasAgentTurn({ sessions: { p1: [{ id: 's1', state: 'running', canvasId: 'c1', messages: [] }] }, agentTasks: [], jobs: [] }, 'p1', 'c1'), hasActiveCanvasAgentTurn({ sessions: { p1: [{ id: 's1', state: 'idle', textOnly: true, messages: [] }] }, agentTasks: [], jobs: [] }, 'p1', 'c1')], [true, true, false]);
    assert.match(renderToStaticMarkup(React.createElement(NodeParamDock, { node: videoNode, embedded: true })), /16:9 · 1080P · 10s/);
    const i2vHtml = renderToStaticMarkup(React.createElement(NodeParamDock, { node: i2vNode, embedded: true }));
    assert.ok(/(?:首帧生视频|图生视频)/.test(i2vHtml) && !/>文生视频</.test(i2vHtml));
    const bgmDockHtml = renderToStaticMarkup(React.createElement(NodeParamDock, { node: bgmNode, embedded: true }));
    assert.ok(/背景音乐/.test(bgmDockHtml) && !/>语音配音</.test(bgmDockHtml));
    const renderAudioSpec = (audioMode: 'text-to-music' | 'text-to-sfx') => renderToStaticMarkup(React.createElement(DockAudioSpecSection, { node: bgmNode, audioMode, supportsTtsVoice: false, effectiveModel: musicModel, onUpdateNode() {} }));
    for (const sec of [15, 30, 60, 90, 120]) assert.match(renderAudioSpec('text-to-music'), new RegExp(`data-testid="dock-music-duration-${sec}"`));
    for (const sec of [3, 5, 10, 15]) assert.match(renderAudioSpec('text-to-sfx'), new RegExp(`>${sec}s<`));
  });
});
