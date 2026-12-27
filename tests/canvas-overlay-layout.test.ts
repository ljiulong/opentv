import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { launchBrowser } from './helpers/browser.ts';
import { type Page } from 'puppeteer-core';
import { createServer } from '../server/index.ts';
import { storagePrefix } from '../web/src/store/preferences.ts';
import { AGENT_WIDTH_STORAGE_KEY } from '../web/src/utils/workspaceLayoutPrefs.ts';
import { computeDockAnchor } from '../web/src/components/canvas/dockAnchor.ts';
import { createWheelClassifier } from '../web/src/utils/canvasInput.ts';

async function checkMinimapNavigation(page: Page, theme: string) {
  await page.click('[aria-label="收起对话面板"]');
  await page.waitForSelector('.otv-agent-sidebar', { hidden: true });
  const launcher = '[data-testid="reopen-agent-btn"]';
  await page.waitForSelector(launcher, { visible: true });
  const map = await page.$eval('.react-flow__minimap-svg', (element) => {
    const svg = element as SVGSVGElement;
    const box = svg.getBoundingClientRect();
    const point = new DOMPoint(Math.round(box.left + box.width * 0.65), Math.round(box.top + box.height * 0.55));
    const target = point.matrixTransform(svg.getScreenCTM()!.inverse());
    const background = getComputedStyle(svg.parentElement!).backgroundColor;
    const node = getComputedStyle(svg.querySelector('.react-flow__minimap-node')!).fill;
    const mask = getComputedStyle(svg.querySelector('.react-flow__minimap-mask')!);
    const context = document.createElement('canvas').getContext('2d')!;
    const luminance = (...layers: string[]) => {
      for (const color of layers) {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
      }
      const channels = context.getImageData(0, 0, 1, 1).data.slice(0, 3);
      return channels.reduce((sum, value, index) => {
        const level = value / 255;
        const linear = level <= 0.04045 ? level / 12.92 : ((level + 0.055) / 1.055) ** 2.4;
        return sum + linear * [0.2126, 0.7152, 0.0722][index];
      }, 0);
    };
    const contrast = (first: number, second: number) => (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
    const ratios = [[], [mask.fill]].flatMap(layers => {
      const surface = luminance(background, ...layers);
      return [
        contrast(surface, luminance(background, node, ...layers)),
        contrast(surface, luminance(background, ...layers, mask.stroke)),
      ];
    });
    const bar = document.querySelector('.otv-canvas-bottom-bar')!.getBoundingClientRect();
    const button = document.querySelector('[data-testid="reopen-agent-btn"]')!.getBoundingClientRect();
    return {
      x: point.x, y: point.y, targetX: target.x, targetY: target.y, ratios,
      clear: box.bottom < Math.min(bar.top, button.top) && bar.right < button.left,
      cursor: getComputedStyle(svg).cursor, label: svg.querySelector('title')?.textContent,
    };
  });
  const viewport = () => page.$eval('.react-flow__viewport', element => {
    const matrix = new DOMMatrix(getComputedStyle(element).transform);
    const flow = element.closest('.react-flow')!.getBoundingClientRect();
    return { x: matrix.e, y: matrix.f, zoom: matrix.a, centerX: flow.width / 2, centerY: flow.height / 2 };
  });
  const start = await viewport();
  await page.mouse.click(map.x, map.y);
  const jump = await viewport();
  assert.equal(jump.zoom, start.zoom);
  assert.ok(Math.abs(map.targetX * jump.zoom + jump.x - jump.centerX) < 1, `${theme} click centers horizontally`);
  assert.ok(Math.abs(map.targetY * jump.zoom + jump.y - jump.centerY) < 1, `${theme} click centers vertically`);
  await page.mouse.down();
  await page.mouse.move(map.x - 12, map.y - 8, { steps: 4 });
  const cursor = await page.$eval('.react-flow__minimap-svg', svg => getComputedStyle(svg).cursor);
  const dragged = await viewport();
  await page.mouse.up();
  assert.ok(dragged.x > jump.x && dragged.y > jump.y && dragged.zoom === jump.zoom);
  assert.deepEqual(await viewport(), dragged, 'releasing a drag must not jump again');
  assert.equal(cursor, 'grabbing');
  assert.equal(map.cursor, 'grab');
  assert.match(map.label ?? '', /点击.*拖动/);
  assert.ok(map.ratios.every(ratio => ratio >= 3), `${theme} node and viewport contrast: ${map.ratios}`);
  assert.ok(map.clear, `${theme} minimap, toolbar and Agent are separate`);
  assert.equal(await page.$eval(launcher, button => (button as HTMLElement).innerText), '展开 Agent');
  await page.click(launcher);
  await page.waitForSelector('.otv-agent-sidebar:not([inert])', { visible: true });
  assert.equal(await page.$(launcher), null);
}

// Counts function-component renders via React's DevTools hook (bailed-out fibers keep memoizedState).
function installRenderProbe() {
  type Fiber = { tag: number; return: Fiber | null; alternate: Fiber | null; memoizedState: object | null };
  const seen = new WeakSet<object>();
  const renders: Record<string, number> = {};
  const track = (name: string, selector: string) => {
    const element = document.querySelector(selector) as (Element & Record<string, Fiber>) | null;
    const key = element && Object.keys(element).find(prop => prop.startsWith('__reactFiber$'));
    let fiber = key ? element[key] : null;
    while (fiber && fiber.tag !== 0) fiber = fiber.return;
    for (const state of [fiber?.memoizedState, fiber?.alternate?.memoizedState]) {
      if (state && !seen.has(state)) {
        seen.add(state);
        renders[name] = (renders[name] ?? 0) + 1;
      }
    }
  };
  Object.assign(window, {
    __renderCounts: renders,
    __REACT_DEVTOOLS_GLOBAL_HOOK__: {
      supportsFiber: true, renderers: new Map(), inject: () => 1, checkDCE() {},
      onScheduleFiberRoot() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
      onCommitFiberRoot() {
        track('canvas', '.otv-flow-wrap');
        track('toolbar', '.otv-canvas-bottom-bar');
      },
    },
  });
}

test('canvas errors, notifications and navigation leave adjacent controls clear', async (context) => {
  const executablePath = [
    process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ].find((candidate) => candidate && existsSync(candidate));
  if (!executablePath || !existsSync('web/dist/index.html')) {
    context.skip('Requires local Chrome and npm run build');
    return;
  }

  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-overlays-'));
  const server = await createServer({
    port: 0, host: '127.0.0.1', projectsDir: path.join(root, 'projects'),
    configPath: path.join(root, 'config.json'), templatesPath: path.join(root, 'templates.json'),
    prismCatalog: { env: 'off' }, enableWatcher: false, writeRuntimeState: false, tracking: { spmA: null },
  });
  context.after(async () => {
    if ('closeAllConnections' in server.server) server.server.closeAllConnections();
    await server.close();
    await rm(root, { recursive: true, force: true });
  });
  const { url } = await server.listen(0, '127.0.0.1');
  const browser = await launchBrowser(context, { executablePath, headless: true, args: ['--no-sandbox'] });
  const failures: string[] = [];
  const noAnchors = '.otv-row2,.otv-drawer-header,.otv-quick-edit{anchor-name:none!important}';
  for (const theme of ['dark', 'light']) {
    const { project, canvas } = await server.templateStore.instantiateProject(server.store, 'tpl-comic-changan-16x9');
    const message = '生成失败，服务暂时不可用。'.repeat(12);
    const pairs = [];
    for (const type of ['image', 'video']) {
      const [upper, lower] = canvas.nodes.filter(node => node.type === type).sort((first, second) => first.position.y - second.position.y);
      const errorCode = type === 'video' ? 'insufficient_balance' : theme === 'light' ? 'auth_expired' : undefined;
      await server.store.updateNode(project.id, canvas.id, upper.id, {
        data: { status: 'error', errorMessage: message, errorCode },
      });
      pairs.push({
        upper: upper.id,
        lower: lower.id,
        title: type === 'image' ? message : '当前工作区额度不足，本次未扣费。',
        summary: errorCode === 'auth_expired' ? 'OpenDesign 登录已过期，提示词已保留' : undefined,
      });
    }

    const session = await browser.createBrowserContext();
    const newPage = async () => {
      const tab = await session.newPage();
      tab.setDefaultTimeout(10_000);
      await tab.setViewport({ width: 1280, height: 800 });
      return tab;
    };
    const page = await newPage();
    await page.evaluateOnNewDocument((mode, widthKey, prefix) => {
      localStorage.setItem(prefix + 'theme', mode);
      localStorage.setItem(prefix + 'locale', 'zh-CN');
      localStorage.setItem(prefix + 'canvasMinimapVisible', '1');
      localStorage.setItem(prefix + 'canvasScrollbarMode', mode === 'dark' ? 'always' : 'auto');
      localStorage.setItem(widthKey, '720');
    }, theme, AGENT_WIDTH_STORAGE_KEY, storagePrefix);
    if (theme === 'light') await page.evaluateOnNewDocument(installRenderProbe);
    await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}`, { waitUntil: 'networkidle2' });
    await page.waitForSelector('.otv-minimap', { visible: true });
    await page.waitForSelector('.otv-agent-sidebar', { visible: true });
    await page.waitForSelector('[data-testid="node-error-cta-insufficient_balance"]', { visible: true });
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
    await page.waitForFunction(() => {
      const stage = document.querySelector('.otv-flow-wrap')!.getBoundingClientRect();
      return [...document.querySelectorAll('.react-flow__node')].every(node => {
        const bounds = node.getBoundingClientRect();
        return bounds.left >= stage.left && bounds.right <= stage.right;
      });
    });
    if (theme === 'light') {
      const renderCounts = () => page.evaluate(() => ({ ...(window as unknown as { __renderCounts: Record<string, number> }).__renderCounts }));
      await page.waitForFunction(() => new Promise<boolean>(resolve => {
        const counts = () => JSON.stringify((window as unknown as { __renderCounts: object }).__renderCounts);
        const before = counts();
        setTimeout(() => resolve(counts() === before), 500);
      }), { timeout: 15_000 });
      const readVp = () => page.$eval('.react-flow__viewport', el => {
        const m = new DOMMatrix(getComputedStyle(el).transform);
        return { x: m.e, y: m.f, zoom: m.a };
      });
      const beforeVp = await readVp();
      const beforeRenders = await renderCounts();
      await page.mouse.move(100, 200);
      await page.mouse.wheel({ deltaX: 1 });
      await page.waitForFunction(
        prevX => {
          const el = document.querySelector('.react-flow__viewport');
          return Boolean(el && new DOMMatrix(getComputedStyle(el).transform).e !== prevX);
        },
        {},
        beforeVp.x,
      );
      await page.waitForSelector('[data-testid="canvas-scrollbar-y"].visible');
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const afterVp = await readVp();
      assert.notEqual(afterVp.x, beforeVp.x);
      assert.equal(afterVp.zoom, beforeVp.zoom);
      assert.ok(beforeRenders.canvas! > 1 && beforeRenders.toolbar! > 0, JSON.stringify(beforeRenders));
      assert.deepEqual(await renderCounts(), beforeRenders);
    }
    const layout = await page.evaluate((rows, alwaysShow) => {
      const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const bar = rect('.otv-canvas-bottom-bar');
      const map = rect('.otv-minimap');
      const stage = rect('.otv-flow-wrap');
      const track = document.querySelector('[data-testid="canvas-scrollbar-x"]')!;
      const actions = document.querySelectorAll('[data-testid="node-error-cta-insufficient_balance"] :is(a, button)');
      return {
        actionsReachable: actions.length === 2 && [...actions].every(action => {
          const bounds = action.getBoundingClientRect();
          return action.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
        }),
        fullErrors: rows.every(({ upper, title }) =>
          document.querySelector(`[data-id="${upper}"] .otv-node-error-strip`)!.getAttribute('title') === title),
        authSummary: rows.every(({ upper, summary }) =>
          summary === undefined ||
          document.querySelector(`[data-id="${upper}"] .otv-node-error-summary`)!.textContent === summary),
        errorsClear: rows.every(({ upper, lower }) => {
          const selector = `[data-id="${upper}"] .otv-node-error-strip`;
          return rect(selector).bottom <= rect(`[data-id="${lower}"] .otv-node-eyebrow`).top &&
            rect(selector).bottom <= rect(`[data-id="${upper}"] .otv-empty-try-section`).top;
        }),
        mapClear: map.top >= stage.top && map.left >= stage.left && map.right <= stage.right && map.bottom + 8 <= bar.top,
        trackClear: bar.bottom + 6 <= track.getBoundingClientRect().top,
        trackVisibility: track.classList.contains('visible') === alwaysShow,
        toolsFit: ['.otv-canvas-bottom-bar', '.otv-canvas-bottom-bar-track'].every(selector => {
          const element = document.querySelector(selector)!;
          return element.scrollWidth <= element.clientWidth;
        }) && [...document.querySelectorAll('.otv-canvas-bottom-bar-track button')].every(button => {
          const bounds = button.getBoundingClientRect();
          return bounds.width > 0 && bounds.left >= bar.left && bounds.right <= bar.right;
        }),
      };
    }, pairs, theme === 'dark');
    if (theme === 'light') {
      await page.mouse.wheel({ deltaX: 200 });
      await page.waitForSelector('[data-testid="canvas-scrollbar-x"].visible', { timeout: 3000 });
    }
    await page.click('[aria-label="全部功能"]');
    await page.click('[data-testid="drawer-expand-btn"]');
    // The close button moves across the pin button while the drawer widens.
    await page.waitForFunction(() => {
      const drawer = document.querySelector('.otv-drawer-expanded');
      return drawer && drawer.getAnimations().length === 0;
    });
    await page.click('[data-testid="rail-sculta-3d-btn"]');
    await page.waitForSelector('.otv-toast-stack > *', { visible: true });
    const toastClear = await page.evaluate(() => {
      const toast = document.querySelector('.otv-toast')!.getBoundingClientRect();
      const subbar = document.querySelector('.otv-row2')!.getBoundingClientRect();
      const close = document.querySelector('[aria-label="关闭抽屉"]')!;
      const bounds = close.getBoundingClientRect();
      return toast.top >= Math.max(bounds.bottom, subbar.bottom) + 8 && toast.bottom <= innerHeight &&
        close.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
    });
    const toastGap = (target: typeof page, selector = '.otv-row2') => target.evaluate(origin =>
      document.querySelector('.otv-toast')!.getBoundingClientRect().top -
      document.querySelector(origin)!.getBoundingClientRect().bottom, selector);
    await page.addStyleTag({ content: noAnchors });
    assert.equal(await toastGap(page, '.otv-drawer-header'), 12, `${theme} drawer fallback`);
    await page.click('[aria-label="关闭抽屉"]');
    await page.waitForFunction(() => !document.querySelector('.otv-drawer'));
    assert.equal(await toastGap(page), 12, `${theme} subbar fallback`);
    await page.click('[data-testid="dismiss-banner"]');
    await page.waitForFunction(() => !document.querySelector('.otv-announcement'));
    assert.equal(await toastGap(page), 12, `${theme} no announcement`);
    for (const [check, passed] of Object.entries({ ...layout, toastClear })) {
      if (!passed) failures.push(`${theme} ${check}`);
    }
    await checkMinimapNavigation(page, theme);
    const blank = await server.store.createProject({ name: '小地图与图片参数' });
    const editor = await newPage();
    await editor.goto(`${url}/projects/${blank.project.id}/canvas/${blank.canvas.id}`, { waitUntil: 'domcontentloaded' });
    await editor.locator('.otv-empty-card:nth-child(2)').click();
    await editor.waitForFunction(() => {
      const card = document.querySelector('.react-flow__node.selected')?.getBoundingClientRect();
      const stage = document.querySelector('.otv-flow-wrap')!.getBoundingClientRect();
      return card && document.querySelector('.otv-node-actions') && Math.abs(card.left + card.right - stage.left - stage.right) < 1;
    });
    const usable = await editor.$eval('.otv-minimap', map => {
      const box = map.getBoundingClientRect();
      const stage = document.querySelector('.otv-flow-wrap')!.getBoundingClientRect();
      return box.top >= stage.top && box.right <= stage.right &&
        map.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)) &&
        ['.otv-param-dock', '.otv-node-actions', '.otv-canvas-bottom-bar'].every(selector => {
          const other = document.querySelector(selector)!.getBoundingClientRect();
          return box.right <= other.left || box.left >= other.right || box.bottom <= other.top || box.top >= other.bottom;
        });
    });
    assert.ok(usable, `${theme} minimap reachable with image dock`);
    await editor.click('.react-flow__pane', { offset: { x: 24, y: 24 } });
    await editor.waitForSelector('.otv-param-dock', { hidden: true });
    assert.equal(await editor.$eval('.otv-minimap', map =>
      document.querySelector('.otv-canvas-bottom-bar')!.getBoundingClientRect().top - map.getBoundingClientRect().bottom), 16);
    await editor.close();
    if (theme === 'dark') {
      const host = await newPage();
      await host.goto(`${url}/projects/${project.id}/canvas/${canvas.id}?hostChrome=1`, { waitUntil: 'networkidle2' });
      await host.waitForSelector('.otv-workspace');
      await host.click('[data-testid="rail-sculta-3d-btn"]');
      await host.waitForSelector('.otv-toast-stack > *', { visible: true });
      await host.addStyleTag({ content: noAnchors });
      assert.equal(await host.$('.otv-row1, .otv-announcement'), null);
      assert.equal(await toastGap(host), 12, 'host chrome fallback');
      await host.close();

      const quick = await newPage();
      await quick.goto(`${url}/featured`, { waitUntil: 'networkidle2' });
      // The lazy featured route may still be loading at networkidle2.
      const remix = '[data-testid="remix-template-tpl-comic-changan-16x9"]';
      await quick.waitForSelector(remix, { visible: true });
      await quick.click(remix);
      await quick.waitForSelector('.otv-quick-edit', { visible: true });
      await quick.click('[data-testid="rail-sculta-3d-btn"]');
      await quick.waitForSelector('.otv-toast-stack > *', { visible: true });
      assert.ok(await toastGap(quick, '.otv-quick-edit') >= 8, 'quick edit');
      await quick.addStyleTag({ content: noAnchors });
      assert.ok(await toastGap(quick, '.otv-quick-edit') >= 8, 'quick edit fallback');
      await quick.close();
    }
    await session.close();
  }
  assert.deepEqual(failures, []);
});

test('dock anchor only refits when panning cannot make room', () => {
  const base = {
    type: 'image' as const, x: 140, y: 100, width: 1000, height: 180,
    viewport: { x: 0, y: 0, zoom: 1 }, stageW: 1280, stageH: 800, barTop: 740,
  };
  const pick = ({ placement, panUp, fitBottom, style }: ReturnType<typeof computeDockAnchor>) =>
    ({ placement, panUp, fitBottom, top: style?.top });
  assert.deepEqual(computeDockAnchor({ ...base, stageW: 0 }), { style: undefined, placement: 'bottom', popoverDirection: 'up' });
  assert.deepEqual(pick(computeDockAnchor(base)), { placement: 'bottom', panUp: 0, fitBottom: undefined, top: '294px' });
  assert.deepEqual(pick(computeDockAnchor({ ...base, y: 200, height: 400 })),
    { placement: 'bottom', panUp: 104, fitBottom: undefined, top: '608px' });
  assert.deepEqual(pick(computeDockAnchor({ ...base, height: 560 })),
    { placement: 'bottom', panUp: 56, fitBottom: 304, top: '668px' });
  assert.deepEqual(pick(computeDockAnchor({ ...base, x: 480, width: 320, y: 500 })),
    { placement: 'top', panUp: 0, fitBottom: undefined, top: '414px' });
});

test('wheel classifier transitions between mouse zoom and trackpad pan', () => {
  const wheel = (over: Partial<WheelEvent>) => ({
    deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, timeStamp: 1000, ...over,
  });
  for (const platform of ['darwin', 'win32'] as const) {
    const classify = createWheelClassifier();
    assert.equal(classify(wheel({ deltaY: 100, timeStamp: 1000 }), 'auto', platform), 'zoom');
    assert.deepEqual(
      [2, 4, 6, 8].map((deltaY, i) => classify(wheel({ deltaY, timeStamp: 1316 + i * 16 }), 'auto', platform)),
      ['pan', 'pan', 'pan', 'pan'],
    );
  }
  const classify = createWheelClassifier();
  assert.equal(classify(wheel({ deltaY: 100, timeStamp: 1000 }), 'auto', 'darwin'), 'zoom');
  assert.deepEqual(
    [1050, 1100, 1150].map(timeStamp => classify(wheel({ deltaX: 1, deltaY: 0, timeStamp }), 'auto', 'darwin')),
    ['pan', 'pan', 'pan'],
  );
  assert.equal(classify(wheel({ deltaY: 100, timeStamp: 1300 }), 'auto', 'darwin'), 'zoom');
  assert.equal(classify(wheel({ deltaY: 1.5, timeStamp: 1350 }), 'auto', 'darwin'), 'pan');
  assert.equal(classify(wheel({ deltaY: 1.5, timeStamp: 1400 }), 'mouse', 'darwin'), 'zoom');
  assert.equal(classify(wheel({ deltaY: 100, timeStamp: 1450 }), 'trackpad', 'darwin'), 'pan');
});
