import { answerAppConfirmation, dismissUnload } from './helpers/app-confirmation.ts';
import { BRAND, resolveGitHubRepository } from '../shared/brand.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launchBrowser, resolveChromeBinary } from './helpers/browser.ts';
import { ApiError, abortJobRequests, pollJob } from '../web/src/api/job-poll.ts';
import { projectShortcut } from '../web/src/utils/projectShortcuts.ts';
import { createServer } from './fixtures/server.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';
import { standaloneApiPrefix } from '../shared/api-prefix.ts';
import {
  buildProjectPath,
  buildWorkspacePath,
  HOME_TAB_PATHS,
  homeTabToPath,
  normalizePathname,
  parseWorkspacePath,
  pathToHomeTab,
  type HomeTab,
} from '../web/src/router/paths.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_DIST_DIR = path.join(REPO_ROOT, 'web', 'dist');

const CHROME_PATH = resolveChromeBinary();

describe('Desktop project shortcuts', () => {
  const ctrl = {
    ctrlKey: true, altKey: false, metaKey: false, shiftKey: false,
    repeat: false, isComposing: false, defaultPrevented: false,
  };
  const body = { tagName: 'BODY', isContentEditable: false };

  const idle = { modal: null, filePreview: null };
  const empty = { querySelectorAll: () => [] };

  it('maps Ctrl+N and Ctrl+O to the existing project menu actions', () => {
    assert.equal(projectShortcut({ ...ctrl, key: 'n' }, body, idle, empty), 'new-project');
    assert.equal(projectShortcut({ ...ctrl, key: 'O' }, body, idle, empty), 'link-folder');
    assert.equal(projectShortcut({ ...ctrl, key: 's' }, body, idle, empty), null);
  });

  it('ignores both shortcuts during file preview or while a menu or popover is visible', () => {
    const preview = { ...idle, filePreview: { projectId: 'p', path: 'notes.txt' } };
    for (const key of ['n', 'o']) {
      const event = { ...ctrl, key };
      assert.equal(projectShortcut(event, body, preview, empty), null);
      for (const selector of ['[role="menu"]', '[role="listbox"]', '.otv-od-positioner',
        '.otv-picker-popover', '.otv-dock-popover', '.otv-mention-popover', '.otv-spawn-picker']) {
        let visible = true;
        const root = {
          querySelectorAll: (query: string) =>
            query.split(', ').includes(selector) ? [{ checkVisibility: () => visible }] : [],
        };
        assert.equal(projectShortcut(event, body, idle, root), null, selector);
        visible = false;
        assert.equal(projectShortcut(event, body, idle, root), key === 'n' ? 'new-project' : 'link-folder');
      }
    }
  });

  it('leaves editing, dialogs, repeated keys and other shortcuts alone', () => {
    for (const key of ['n', 'o']) {
      const event = { ...ctrl, key };
      for (const tagName of ['INPUT', 'SELECT', 'TEXTAREA']) {
        assert.equal(projectShortcut(event, { ...body, tagName }, idle, empty), null);
      }
      assert.equal(projectShortcut(event, { ...body, isContentEditable: true }, idle, empty), null);
      assert.equal(projectShortcut(event, body, { ...idle, modal: { kind: 'help' } }, empty), null);
      for (const change of [
        { ctrlKey: false }, { altKey: true }, { metaKey: true }, { shiftKey: true },
        { repeat: true }, { isComposing: true }, { defaultPrevented: true },
      ]) {
        assert.equal(projectShortcut({ ...event, ...change }, body, idle, empty), null);
      }
    }
  });
});

describe('OpenDesign TV History Router & SPA Fallback Tests', () => {
  const tempDirs: string[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  after(async () => {
    for (const dir of tempDirs) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('retries only transient job reads, stops on abort and removes expired jobs', async () => {
    const job = {
      id: 'jid', projectId: 'project name', canvasId: 'canvas', kind: 'node',
      status: 'running', progress: 10, startedAt: new Date().toISOString(),
    };
    const ticket = { jobId: job.id, job };
    const calls: string[] = [];
    const send = async <T>(url: string): Promise<T> => {
      calls.push(url);
      if (calls.length === 1) return ticket as T;
      if (calls.length === 2) throw new ApiError('Transient', 503);
      return { job: { ...job, status: 'completed' }, result: 'ok' } as T;
    };
    assert.equal(await pollJob(send, '/submit'), 'ok');
    const path = '/jobs/jid?projectId=project%20name';
    assert.deepEqual(calls, ['/submit', path, path]);
    for (const error of [new DOMException('Account changed', 'AbortError'), new ApiError('Gone', 404)]) {
      let reads = 0;
      let removed = false;
      await assert.rejects(pollJob(async <T>(url: string) => {
        if (url === '/submit') return ticket as T;
        reads++;
        throw error;
      }, '/submit', {}, (_, expired) => { removed = !!expired; }), error);
      assert.equal(reads, 1);
      assert.equal(removed, error instanceof ApiError);
    }
    const controller = new AbortController();
    for (const abort of [() => abortJobRequests(), () => controller.abort()]) {
      const pending = pollJob(async <T>(url: string) => {
        assert.equal(url, '/submit');
        return ticket as T;
      }, '/submit', { signal: controller.signal }, () => queueMicrotask(abort));
      await assert.rejects(pending, { name: 'AbortError' });
    }
    await assert.rejects(pollJob(async <T>() => ticket as T, '/submit', {}, undefined, 5), { name: 'TimeoutError' });
  });

  it('maps home tabs and workspace paths cleanly using History API paths without hash', () => {
    const tabs = Object.keys(HOME_TAB_PATHS) as HomeTab[];
    for (const tab of tabs) {
      const p = homeTabToPath(tab);
      assert.ok(p.startsWith('/'), `Expected leading slash for ${tab}`);
      assert.ok(!p.includes('#'), `Hash routing is forbidden: ${p}`);
      assert.equal(pathToHomeTab(p), tab);
      if (p !== '/') {
        assert.equal(pathToHomeTab(`${p}/`), tab);
      }
    }

    assert.equal(normalizePathname(''), '/');
    assert.equal(normalizePathname('/plugins///'), '/plugins');
    assert.equal(pathToHomeTab('/projects/demo-1/canvas/c1'), null);
    assert.equal(pathToHomeTab('/unknown-page'), null);

    assert.equal(buildProjectPath('my project'), '/projects/my%20project');
    assert.equal(buildWorkspacePath('proj-1', 'canvas'), '/projects/proj-1/canvas');
    assert.equal(
      buildWorkspacePath('proj-1', 'canvas', 'canvas-2'),
      '/projects/proj-1/canvas/canvas-2',
    );
    assert.equal(
      buildWorkspacePath('proj-1', 'storyboard', 'canvas-2'),
      '/projects/proj-1/storyboard/canvas-2',
    );

    assert.deepEqual(parseWorkspacePath('/projects/proj-1'), {
      projectId: 'proj-1',
      viewMode: null,
    });
    assert.deepEqual(parseWorkspacePath('/projects/proj-1/canvas'), {
      projectId: 'proj-1',
      viewMode: 'canvas',
    });
    assert.deepEqual(parseWorkspacePath('/projects/proj-1/canvas/canvas-1/'), {
      projectId: 'proj-1',
      viewMode: 'canvas',
      canvasId: 'canvas-1',
    });
    assert.deepEqual(parseWorkspacePath('/projects/my%20proj/storyboard/ep%202'), {
      projectId: 'my proj',
      viewMode: 'storyboard',
      canvasId: 'ep 2',
    });
    assert.equal(parseWorkspacePath('/projects'), null);
    assert.equal(parseWorkspacePath('/projects/proj-1/invalid'), null);
    assert.equal(parseWorkspacePath('/projects/%E0%A4%A/canvas'), null);
  });

  function isolateDshEnv(t: TestContext) {
    for (const key of ['OPENTV_DSH_PORT', 'OPENTV_HOST']) {
      const previous = process.env[key];
      t.after(() => {
        if (previous === undefined) delete process.env[key];
        else process.env[key] = previous;
      });
      delete process.env[key];
    }
  }

  it('serves index.html for SPA routes and returns 404 for missing /assets/* files', async t => {
    isolateDshEnv(t);
    const projectsRoot = await makeTempDir('opentv-spa-proj-');
    const cfgDir = await makeTempDir('opentv-spa-cfg-');
    const fakeDist = await makeTempDir('opentv-spa-dist-');
    await mkdir(path.join(fakeDist, 'assets'), { recursive: true });
    await writeFile(
      path.join(fakeDist, 'index.html'),
      '<!doctype html><html><body><div id="root">SPA</div></body></html>',
      'utf8',
    );
    await writeFile(
      path.join(fakeDist, 'assets', 'index-abc123.js'),
      'console.log("ok");',
      'utf8',
    );
    await writeFile(
      path.join(fakeDist, 'assets', 'style-abc123.css'),
      'body{color:#fff}',
      'utf8',
    );

    const handle = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir: projectsRoot,
      configPath: path.join(cfgDir, 'config.json'),
      templatesPath: path.join(cfgDir, 'templates.json'),
      webDistDir: `${fakeDist}${path.sep}`,
      enableWatcher: false,
    });

    try {
      const { url } = await handle.listen(0, '127.0.0.1');

      // All valid frontend routes (including /assets and deep workspace routes) must serve index.html
      const spaRoutes = [
        '/',
        '/index.html',
        '/projects',
        '/assets',
        '/assets/',
        '/mcp-hub',
        '/plugins',
        '/skills',
        '/usage',
        '/pricing',
        '/academy',
        '/featured',
        '/challenge',
        '/projects/demo-proj',
        '/projects/demo-proj/canvas',
        '/projects/demo-proj/canvas/canvas-1',
        '/projects/demo-proj/storyboard/canvas-2',
        '/some/unknown/route',
      ];

      for (const route of spaRoutes) {
        const res = await fetch(`${url}${route}`);
        const body = await res.text();
        assert.equal(res.status, 200, `Expected 200 for SPA route ${route}`);
        assert.match(
          res.headers.get('content-type') || '',
          /text\/html/,
          `Expected text/html for SPA route ${route}`,
        );
        assert.equal(
          res.headers.get('cache-control'),
          'no-store, no-cache, must-revalidate',
          `Expected no-store Cache-Control for SPA route ${route}`,
        );
        const csp = res.headers.get('content-security-policy') || '';
        assert.doesNotMatch(csp, /connect-src [^;]* ws:\/\/127\.0\.0\.1:8082/);
        assert.match(csp, /script-src 'self';/);
        assert.match(csp, /frame-ancestors 'none'/);
        assert.doesNotMatch(csp, /script-src [^;]*unsafe/);
        assert.ok(body.includes('<div id="root">SPA</div>'), `Expected index.html for ${route}`);
      }

      const embed = await fetch(url + '/?hostChrome=1&theme=light', {
        headers: { referer: 'https://outside.invalid/', origin: 'https://outside.invalid' },
      });
      const policy = embed.headers.get('content-security-policy') ?? '';
      assert.match(policy, /frame-ancestors http:\/\/127\.0\.0\.1:3085 http:\/\/localhost:3085;/);
      assert.match(policy, /frame-src 'none';/);
      assert.equal(embed.headers.get('x-frame-options'), null);
      const remote = await handle.app.request('https://studio.invalid/?hostChrome=1');
      assert.doesNotMatch(remote.headers.get('content-security-policy') ?? '', /\bwss?:/);
      assert.match(remote.headers.get('content-security-policy') ?? '', /frame-ancestors 'none';/);
      process.env.OPENTV_DSH_PORT = '3085 https://outside.invalid';
      const invalid = await fetch(url + '/?hostChrome=1');
      assert.match(invalid.headers.get('content-security-policy') ?? '', /frame-ancestors 'none';/);

      // Existing hashed static assets under /assets/* return 200 with immutable cache
      const jsRes = await fetch(`${url}/assets/index-abc123.js`);
      assert.equal(jsRes.status, 200);
      assert.match(jsRes.headers.get('content-type') || '', /javascript/);
      assert.match(jsRes.headers.get('cache-control') || '', /immutable/);
      assert.equal(await jsRes.text(), 'console.log("ok");');

      const cssRes = await fetch(`${url}/assets/style-abc123.css`);
      assert.equal(cssRes.status, 200);
      assert.match(cssRes.headers.get('content-type') || '', /text\/css/);

      // Missing /assets/* static files MUST return 404 (not index.html)
      for (const missingAsset of [
        '/assets/missing-chunk-xyz.js',
        '//assets/missing-chunk-xyz.js',
        '/assets/missing-style.css',
        '/assets/nested/missing.js',
        '/assets/..%5cindex.html',
      ]) {
        const res = await fetch(`${url}${missingAsset}`);
        const body = await res.text();
        assert.equal(res.status, 404, `Expected 404 for missing static asset ${missingAsset}`);
        assert.ok(
          !(res.headers.get('content-type') || '').includes('text/html'),
          `Missing asset ${missingAsset} must not return text/html`,
        );
        assert.ok(
          !body.includes('<!doctype html>'),
          `Missing asset ${missingAsset} must not return index.html`,
        );
      }

      // Encoded path traversal under /assets/* returns 404 without serving HTML or escaping webDistDir
      const traversalRes = await fetch(`${url}/assets/..%2fpackage.json`);
      assert.equal(traversalRes.status, 404);
      assert.ok(!(await traversalRes.text()).includes('"name"'));

      // Missing API / MCP routes return JSON 404
      for (const apiPath of ['/api', '/api/does-not-exist', '/mcp/unknown']) {
        const res = await fetch(`${url}${apiPath}`);
        assert.equal(res.status, 404, `Expected 404 for ${apiPath}`);
        assert.match(res.headers.get('content-type') || '', /application\/json/);
      }
    } finally {
      await handle.close();
    }
  });

  it('produces split Vite chunks under 500 kB with absolute base "/" paths', async (t) => {
    const indexPath = path.join(WEB_DIST_DIR, 'index.html');
    const assetsDir = path.join(WEB_DIST_DIR, 'assets');
    if (!existsSync(indexPath) || !existsSync(assetsDir)) {
      t.skip('web/dist not built yet');
      return;
    }

    const html = await readFile(indexPath, 'utf8');
    assert.match(html, /src="\/assets\/index-[^"]+\.js"/, 'Expected absolute /assets/ entry script');
    assert.ok(
      !html.includes('vendor-xyflow'),
      'index.html must not eagerly preload vendor-xyflow on initial entry',
    );

    const files = await readdir(assetsDir);
    const jsFiles = files.filter((f) => f.endsWith('.js'));
    assert.ok(jsFiles.length >= 10, `Expected split lazy JS chunks, found ${jsFiles.length}`);
    assert.ok(
      jsFiles.some((f) => f.startsWith('vendor-xyflow-')),
      'Expected dedicated vendor-xyflow chunk',
    );
    assert.ok(
      jsFiles.some((f) => f.startsWith('CanvasPage-')),
      'Expected lazy CanvasPage chunk',
    );
    assert.ok(
      jsFiles.some((f) => f.startsWith('StoryboardPage-')),
      'Expected lazy StoryboardPage chunk',
    );
    assert.ok(
      jsFiles.some((f) => f.startsWith('SettingsCenter-')),
      'Expected lazy SettingsCenter chunk',
    );
    assert.ok(
      jsFiles.some((f) => f.startsWith('HelpModal-')),
      'Expected lazy HelpModal chunk',
    );
    assert.ok(
      jsFiles.some((f) => f.startsWith('PricingModal-')),
      'Expected lazy PricingModal chunk',
    );
    assert.ok(
      jsFiles.some((f) => f.startsWith('PricingPage-')),
      'Expected lazy PricingPage chunk',
    );

    for (const file of jsFiles) {
      const info = await stat(path.join(assetsDir, file));
      assert.ok(
        info.size < 500 * 1024,
        `Chunk ${file} is ${(info.size / 1024).toFixed(1)} kB (exceeds 500 kB limit)`,
      );
    }
  });

  it('renders external HTTPS image and video nodes under the Studio CSP (OPEND-7498)', async t => {
    const chrome = resolveChromeBinary();
    if (!chrome || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
      return t.skip('Requires built web/dist and local Chrome binary');
    }
    const dir = await makeTempDir('opentv-csp-');
    const handle = await createServer({
      projectsDir: path.join(dir, 'projects'), configPath: path.join(dir, 'config.json'),
      templatesPath: path.join(dir, 'templates.json'), webDistDir: WEB_DIST_DIR,
      prismCatalog: { env: 'off' }, enableWatcher: false, writeRuntimeState: false,
    });
    const browser = await launchBrowser(t, { executablePath: chrome, args: ['--no-sandbox'] });
    t.after(() => handle.close());
    const { project, canvas } = await handle.store.createProject({ name: 'Neon Rain' });
    const imageUrl = 'https://libtv-res.liblib.art/still.webp';
    const videoUrl = 'https://files.tapnow.media/scene.webm';
    for (const [kind, src, x] of [['image', imageUrl, 180], ['video', videoUrl, 610]] as const) {
      await handle.store.addNode(project.id, canvas.id, {
        type: kind, position: { x, y: 160 },
        data: {
          label: kind === 'image' ? 'Neon Rain · Still' : 'Neon Rain · Scene', status: 'completed',
          outputAssets: [{ id: kind, kind, name: kind, url: src, relativePath: '', createdAt: project.createdAt }],
        },
      });
    }
    // Use local stills and VP8 so the test needs neither Git LFS nor proprietary browser codecs.
    const example = path.join(REPO_ROOT, 'examples/short-drama-neon-rain');
    const image = await readFile(path.join(example, 'thumb-1.webp'));
    const clip = path.join(dir, 'scene.webm');
    execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', [
      '-v', 'error', '-loop', '1', '-framerate', '4', '-i', path.join(example, 'thumb-2.webp'),
      '-t', '2', '-vf', 'scale=360:-2', '-c:v', 'libvpx', clip,
    ]);
    const video = await readFile(clip);
    const { url } = await handle.listen(0, '127.0.0.1');
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    const violations: string[] = [];
    page.on('console', msg => {
      if (/content security policy/i.test(msg.text())) violations.push(msg.text());
    });
    await page.setRequestInterception(true);
    page.on('request', request => {
      // Deliberately omit CORS headers. Ordinary image and video display must still work.
      if (request.url() === imageUrl) return void request.respond({ contentType: 'image/webp', body: image });
      if (request.url() === videoUrl) return void request.respond({ contentType: 'video/webm', body: video });
      if (request.url().startsWith('https:')) return void request.abort();
      void request.continue();
    });
    const response = await page.goto(url + buildWorkspacePath(project.id, 'canvas', canvas.id));
    assert.ok(response?.headers()['content-security-policy']);
    await page.waitForFunction((still, scene) => {
      const image = document.querySelector<HTMLImageElement>('.otv-original-preview img');
      const video = document.querySelector<HTMLVideoElement>('.otv-video-stage video');
      return image?.currentSrc === still && image.naturalWidth > 0 &&
        video?.currentSrc === scene && video.videoWidth > 0 && video.readyState >= 2 && video.paused;
    }, { timeout: 7000 }, imageUrl, videoUrl);
    await page.locator('.otv-original-preview:not([inert]) .otv-video-stage video').click();
    await page.waitForFunction(() => document.querySelector<HTMLVideoElement>('.otv-video-stage video')?.paused === false);
    assert.deepEqual(violations, []);
  });

  it('loads Studio inside DSH but refuses other frame ancestors', async t => {
    const chrome = resolveChromeBinary();
    if (!chrome || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
      return t.skip('Requires built web/dist and local Chrome binary');
    }
    const dir = await makeTempDir('opentv-dsh-frame-');
    const handle = await createServer({
      projectsDir: path.join(dir, 'projects'), configPath: path.join(dir, 'config.json'),
      templatesPath: path.join(dir, 'templates.json'), webDistDir: WEB_DIST_DIR,
      prismCatalog: { env: 'off' }, enableWatcher: false, writeRuntimeState: false,
    });
    const browser = await launchBrowser(t, { executablePath: chrome, args: ['--no-sandbox'] });
    t.after(() => handle.close());
    const { url } = await handle.listen(0, '127.0.0.1');
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    const parent = createHttpServer((_request, response) => {
      response.setHeader('Content-Type', 'text/html');
      response.end(`
        <script>onmessage = e => {
          if (e.origin === '${url}' && e.data?.type === 'opentv:state') document.title = e.data.view;
        }</script>
        <iframe src="${url}/?hostChrome=1&theme=dark&view=projects"></iframe>`);
    });
    await new Promise<void>(resolve => parent.listen(0, '127.0.0.1', resolve));
    t.after(() => { parent.close(); });
    const address = parent.address();
    assert.ok(address && typeof address === 'object');
    isolateDshEnv(t);
    process.env.OPENTV_DSH_PORT = String(address.port);
    const host = `http://127.0.0.1:${address.port}/`;
    await page.goto(host);
    await page.waitForFunction(() => document.title === 'projects');
    async function expectBlocked(origin: string) {
      const violations: string[] = [];
      const listen = (message: { text(): string }) => violations.push(message.text());
      page.on('console', listen);
      await page.goto(origin);
      page.off('console', listen);
      assert.match(violations.join('\n'), /frame-ancestors/, origin);
      assert.equal(await page.title(), '');
    }
    // A distinct site that resolves locally keeps the check offline and avoids
    // Chrome's public-to-local network prompt masking the CSP decision.
    await expectBlocked(`http://outside.localhost:${address.port}/`);
    process.env.OPENTV_DSH_PORT = String(address.port - 1);
    await expectBlocked(host);
  });

  it('stages video attachments together and submits only the checked adaptation source', async t => {
    const chrome = resolveChromeBinary();
    if (!chrome || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
      return t.skip('Requires built web/dist and local Chrome binary');
    }
    const dir = await makeTempDir('opentv-adapt-files-');
    const handle = await createServer({
      projectsDir: path.join(dir, 'projects'), configPath: path.join(dir, 'config.json'),
      templatesPath: path.join(dir, 'templates.json'), webDistDir: WEB_DIST_DIR,
      prismCatalog: { env: 'off' }, enableWatcher: false, writeRuntimeState: false,
    });
    t.after(() => handle.close());
    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await launchBrowser(t, { executablePath: chrome, args: ['--no-sandbox'] });
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    await page.goto(url + '/remake?lang=zh');
    await page.locator('::-p-aria(本地视频[role="tab"])').click();
    await page.waitForSelector('.adp-drop-wrap');
    const drop = (...names: string[]) => page.$eval('.adp-drop-wrap', (el, files) => {
      const transfer = new DataTransfer();
      for (const file of files) transfer.items.add(new File([file], file, { type: 'video/mp4' }));
      el.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: transfer }));
    }, names);
    const selected = () => page.$$eval('.otv-att-chip-main', chips => chips.map(chip => chip.ariaPressed));
    await drop('one.mp4');
    assert.deepEqual(await selected(), ['true']);
    await page.click('.otv-att-chip-remove');
    await drop('one.mp4', 'two.mp4');
    assert.deepEqual(await selected(), ['true', 'false']);
    await page.click('.otv-att-chip-main[aria-label="two.mp4"]');
    assert.deepEqual(await selected(), ['false', 'true']);

    // Capture the actual multipart payload without sending a video to a provider.
    await page.evaluate(() => {
      const send = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.send = function (body) {
        if (!(body instanceof FormData) || !body.has('video')) return send.call(this, body);
        const names = body.getAll('video').map(value => (value as File).name);
        document.body.dataset.uploads = JSON.stringify(names);
        this.dispatchEvent(new Event('abort'));
      };
    });
    await page.click('[data-testid="adapt-analyze-btn"]');
    assert.equal(await page.evaluate(() => document.body.dataset.uploads), '["two.mp4"]');
    await page.click('.otv-att-chip:nth-child(2) .otv-att-chip-remove');
    assert.deepEqual(await selected(), ['true']);
  });

  it('shows covers for templates and projects, including empty projects and missing images', async (t) => {
    if (!existsSync(path.join(WEB_DIST_DIR, 'index.html')) || !CHROME_PATH) {
      t.skip('Requires built web/dist and local Chrome binary');
      return;
    }
    const dir = await makeTempDir('opentv-covers-');
    const handle = await createServer({
      projectsDir: path.join(dir, 'projects'),
      configPath: path.join(dir, 'config.json'),
      templatesPath: path.join(dir, 'templates.json'),
      prismCatalog: { env: 'off' },
      webDistDir: WEB_DIST_DIR,
      enableWatcher: false,
      writeRuntimeState: false,
    });
    const browser = await launchBrowser(t, { executablePath: CHROME_PATH, args: ['--no-sandbox'] });
    t.after(() => handle.close());
    {
      for (const id of ['empty', 'missing', 'original']) {
        await handle.store.createProject({ id, name: id === 'original' ? id : 'Same title' });
      }
      await handle.store.updateProject('missing', { coverAssetPath: 'assets/images/missing.jpg' });
      await handle.store.saveAssetBuffer('original', {
        buffer: await readFile(path.join(WEB_DIST_DIR, 'stills', 'neon-rain.webp')),
        filename: 'original.webp',
        kind: 'image',
      });
      const generated = await handle.store.saveAssetBuffer('original', {
        buffer: await readFile(path.join(WEB_DIST_DIR, 'stills', 'project-film.webp')),
        filename: 'generated.webp',
        kind: 'image',
        source: 'generated',
      });
      const saved = await handle.templateStore.saveTemplate({ id: 'saved', name: 'My template', nodes: [], edges: [] });
      const prism = { ...saved, source: 'prism', category: 'short-drama' };
      t.mock.method(handle.templateStore, 'listTemplates', async () => [
        saved,
        { ...prism, id: 'repeat', name: 'Second cut', coverImageUrl: '/covers/neon-rain.jpg' },
        { ...prism, id: 'repeat-title', name: 'Second cut', coverImageUrl: '/stills/neon-rain.webp' },
        { ...prism, id: 'other-cat', name: 'Other scene', category: 'mv', coverImageUrl: '/stills/cyber-changan.webp' },
        { ...prism, id: 'tpl-short-drama-9x16', name: '都市悬疑短剧' },
      ]);
      const { url } = await handle.listen(0, '127.0.0.1');
      const page = await browser.newPage();
      await page.evaluateOnNewDocument(() => localStorage.setItem('opentv.locale', 'en-US'));
      await page.setViewport({ width: 1440, height: 1550 });
      const waitForGenerated = () => page.waitForFunction(src =>
        document.querySelector('[data-testid="project-card-original"] img')?.getAttribute('src') === src,
      {}, generated.url);
      const covers = async (selector: string, count: number) => {
        await page.waitForFunction((query, expected) => {
          const images = [...document.querySelectorAll<HTMLImageElement>(query)];
          return images.length === expected && images.every((img) => img.complete && img.naturalWidth > 0);
        }, { timeout: 8000 }, selector, count);
        return page.$$eval(selector, (images) => images.map((img) => img.getAttribute('src')!).sort());
      };
      await page.goto(url);
      await page.waitForSelector('[data-testid="nav-projects"]');
      await page.click('[data-testid="nav-projects"]');
      await waitForGenerated();
      const projects = await covers('.otv-media-stage img', 3);
      assert.ok(projects.includes(generated.url!));
      assert.equal(await page.$('.otv-project-open :is(button, a)'), null);
      assert.equal(await page.$$eval('.otv-project-open time[datetime][title]', times => times.length), 3);
      await page.focus('.otv-project-open');
      for (const selector of ['button[aria-label^="Export project "]', 'button[aria-label^="Delete "]']) {
        await page.keyboard.press('Tab');
        assert.ok(await page.evaluate(s => document.activeElement?.matches('.otv-project-actions ' + s), selector));
      }
      assert.equal(projects.filter((src) => src.startsWith('/stills/project-')).length, 2);
      await page.click('[data-testid="nav-home"]');
      await page.waitForFunction(src =>
        document.querySelector('.otv-recent-project[href*="/original/"] img')?.getAttribute('src') === src,
      {}, generated.url);
      assert.deepEqual(await covers('.otv-recent-project img', 3), projects);
      const dates = await page.$$eval('.otv-recent-project time', times => times.map(time => time.dateTime));
      assert.deepEqual(dates, [...dates].sort().reverse());
      const hero = async () => page.evaluate(() => {
        const [create, upload] = [...document.querySelectorAll('.otv-hero-card')].map(el => el.getBoundingClientRect());
        const track = document.querySelector('.otv-recent-track')!;
        const [first, second] = [...track.children].map(el => el.getBoundingClientRect());
        return {
          fixed: [create.x, upload.x], create: create.width, upload: upload.width, project: first.width,
          height: [create.height, upload.height, first.height],
          visible: (track.clientWidth - 2 * (second.left - first.right)) / first.width,
        };
      });
      const wide = await hero();
      assert.ok(wide.create > wide.upload && wide.create > wide.project);
      assert.ok(Math.abs(wide.visible - 2.5) < 0.01);
      assert.equal(new Set(wide.height).size, 1);
      await page.locator('.otv-recent-arrow.is-right').click();
      await page.waitForSelector('.otv-recent-track:not([data-fade-right])');
      assert.deepEqual((await hero()).fixed, wide.fixed);
      await page.setViewport({ width: 820, height: 900 });
      const narrow = await hero();
      assert.ok(narrow.create > narrow.upload && narrow.create > narrow.project);
      assert.equal(new Set(narrow.height).size, 1);
      await page.setViewport({ width: 1440, height: 1550 });
      const featured = await covers('.otv-featured-card img:not(.otv-cover-blur)', 4);
      assert.equal(await page.$('[data-testid="featured-case-case-xianxia-sword"]'), null);
      assert.equal(await page.$('[data-testid="featured-case-case-cyber-changan"]'), null);
      assert.equal(new Set(featured).size, featured.length - 1);
      const sources = await page.$$eval('.otv-featured-card img:not(.otv-cover-blur)', (imgs) =>
        imgs.map((img) => img.getAttribute('src')),
      );
      assert.ok(sources.every((src, i) => i === 0 || src !== sources[i - 1]));
      assert.ok(featured.every((src) => !src.startsWith('/stills/project-')));
      const captions = await page.$$eval('.otv-featured-card', (cards) =>
        cards.map((card) => ({
          mode: card.getAttribute('data-mode'),
          title: card.querySelector('.otv-featured-copy h3')?.textContent,
          details: card.querySelector('.otv-featured-meta-text')?.textContent,
        })),
      );
      assert.equal(captions.length, featured.length);
      const neonTitle = await page.$eval(
        '[data-testid="featured-case-case-neon-rain"]',
        (el) => el.closest('article')?.querySelector('.otv-featured-copy h3')?.textContent,
      );
      assert.match(neonTitle ?? '', /^Neon Rain/);
      assert.equal(captions.some((card) => card.title === '都市悬疑短剧'), false);
      assert.equal(captions.filter((card) => card.title === 'Second cut').length, 2);
      assert.ok(captions.every((card, i) => i === 0 || card.title !== captions[i - 1].title));
      for (const { mode, title, details } of captions) {
        assert.ok(title?.trim());
        if (mode === 'agent-remix') {
          assert.match(details ?? '', /^(AI 复刻|AI Remix) · .+ · .+/);
        } else {
          assert.match(details ?? '', /^(含画布|Canvas) · \d+ (节点|nodes) · .+/);
        }
      }
      await page.click('.otv-featured-tab:last-child');
      assert.equal((await covers('.otv-featured-card img:not(.otv-cover-blur)', 1)).length, 1);
      await page.click('.otv-featured-header > button');
      await page.waitForSelector('[data-testid="remix-template-saved"]');
      const library = await covers('.otv-featured-card img:not(.otv-cover-blur)', featured.length);
      assert.deepEqual(library, featured);
      await page.goto(`${url}/projects`);
      await waitForGenerated();
      assert.deepEqual(await covers('.otv-media-stage img', 3), projects);
    }
  });

  it('filters sibling subtitles and opens only the chosen asset preview (OPEND-7326)', async context => {
    const chrome = resolveChromeBinary();
    if (!chrome || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
      return context.skip('Requires built web/dist and local Chrome binary');
    }
    const dir = await makeTempDir('opentv-asset-browser-');
    const handle = await createServer({
      projectsDir: path.join(dir, 'projects'), configPath: path.join(dir, 'config.json'),
      templatesPath: path.join(dir, 'templates.json'), webDistDir: WEB_DIST_DIR,
      enableWatcher: false, writeRuntimeState: false, prismCatalog: { env: 'off' },
    });
    context.after(() => handle.close());
    const { project } = await handle.store.createProject({ name: 'Gallery' });
    const assets = path.join(project.rootDir, 'assets');
    await writeFile(path.join(assets, 'images/zoom.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"/>');
    const image = await handle.store.registerExistingAsset(project.id, 'assets/images/zoom.svg', {
      createdAt: '2020-01-01T00:00:00Z', width: 40, height: 30,
    });
    for (const name of ['final-01.srt', 'final-02.srt']) {
      await writeFile(path.join(assets, 'videos', name), name);
      await handle.store.registerExistingAsset(project.id, `assets/videos/${name}`, {
        id: 'legacy-shared-id',
      });
    }
    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await launchBrowser(context, { executablePath: chrome, args: ['--no-sandbox'] });
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    await page.setViewport({ width: 1280, height: 800 });
    await page.goto(url + '/assets');
    const view = '[data-testid="assets-view"]';
    const search = `${view} input`;
    const names = () => page.$$eval(`${view} .otv-asset-body > [title]`, elements =>
      elements.map(element => element.getAttribute('title')));
    await page.waitForSelector(`${view} img`);
    await page.type(search, 'zzznonexistent999');
    await page.waitForSelector(`${view} .otv-card-pad`);
    assert.deepEqual(await names(), []);
    await page.$eval(search, element => (element as HTMLInputElement).select());
    await page.keyboard.press('Backspace');
    await page.$$eval(`${view} [role="tab"]`, tabs => {
      const images = tabs.find(tab => tab.textContent?.includes('图片'));
      if (!(images instanceof HTMLElement)) throw new Error('Missing Images tab');
      images.click();
    });
    await page.waitForSelector(`${view} img`);
    assert.deepEqual(await names(), [image.name]);
    await page.click(`${view} img`);
    await page.waitForFunction(() => document.querySelector<HTMLImageElement>('[role="dialog"] img')?.naturalWidth === 40);
    await page.keyboard.press('Escape');
    await page.waitForSelector('[role="dialog"]', { hidden: true });
    assert.deepEqual(await names(), [image.name]);
  });

  it('renames only the chosen canvas and requires a fresh choice after each conflict (OPEND-7145)', async t => {
    const chrome = resolveChromeBinary();
    if (!chrome || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
      return t.skip('Requires built web/dist and local Chrome binary');
    }
    const dir = await makeTempDir('opentv-rename-');
    const handle = await createServer({
      port: 0, host: '127.0.0.1', enableWatcher: false, webDistDir: WEB_DIST_DIR,
      projectsDir: path.join(dir, 'projects'), configPath: path.join(dir, 'config.json'),
      templatesPath: path.join(dir, 'templates.json'),
    });
    const { project, canvas } = await handle.store.createProject({ name: 'First project' });
    const other = await handle.store.createCanvas(project.id, { name: 'Second' });
    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await launchBrowser(t, { executablePath: chrome, args: ['--no-sandbox'] });
    t.after(async () => {
      await browser.close();
      await handle.close();
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    await page.setViewport({ width: 1400, height: 900 });
    await page.goto(url + buildWorkspacePath(project.id, 'canvas', canvas.id));
    const input = '[data-testid="canvas-name-input"]';
    const save = '[data-testid="rename-save"]';
    const open = async (name: string) => {
      await page.locator('[data-testid="canvas-switcher-btn"]').click();
      await page.locator(`[data-testid="rename-canvas-btn-${other.id}"]`).click();
      await page.waitForFunction((sel, expected) =>
        document.querySelector<HTMLInputElement>(sel)?.value === expected, {}, input, name);
    };
    const fill = async (value: string) => {
      await page.$eval(input, el => (el as HTMLInputElement).select());
      await page.keyboard.type(value);
    };
    const closed = () => page.waitForSelector(input, { hidden: true });
    const conflict = async (name: string) => {
      await handle.store.updateCanvas(project.id, other.id, { name });
      await page.locator(save).click();
      await page.waitForFunction(current =>
        document.querySelector('[data-testid="rename-canvas"]')?.textContent?.includes(current), {}, name);
      assert.equal(await page.$eval(input, el => (el as HTMLInputElement).value), 'Mine');
    };
    await open('Second');
    await fill('   ');
    assert.equal(await page.$eval(save, el => (el as HTMLButtonElement).disabled), true);
    await page.keyboard.press('Escape');
    await closed();
    await open('Second');
    await fill('Mine');
    await conflict('Other');
    await page.locator('[data-testid="rename-cancel"]').click();
    await closed();
    await open('Other');
    await fill('Mine');
    await conflict('Newer');
    await conflict('Latest');
    await page.focus(input);
    await page.keyboard.press('Enter');
    await closed();
    assert.equal((await handle.store.getProject(project.id)).name, project.name);
    assert.equal((await handle.store.getCanvas(project.id, canvas.id)).name, canvas.name);
    assert.equal((await handle.store.getCanvas(project.id, other.id)).name, 'Mine');
    await page.reload();
    await open('Mine');
  });

  it('protects a failed canvas edit on switch, reload and close until retry succeeds', async t => {
    const chrome = resolveChromeBinary();
    if (!chrome || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
      return t.skip('Requires built web/dist and local Chrome binary');
    }
    const dir = await makeTempDir('opentv-save-');
    const handle = await createServer({
      port: 0, host: '127.0.0.1',
      projectsDir: path.join(dir, 'projects'),
      configPath: path.join(dir, 'config.json'),
      templatesPath: path.join(dir, 'templates.json'),
      webDistDir: WEB_DIST_DIR,
      enableWatcher: false,
    });
    const { project, canvas } = await handle.store.createProject({ name: 'Save test' });
    await handle.store.addNode(project.id, canvas.id, {
      type: 'text', position: { x: 240, y: 175 }, data: { label: 'Text', prompt: 'Local test' },
    });
    const other = await handle.store.createCanvas(project.id, { name: 'Second' });
    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await launchBrowser(t, { executablePath: chrome, args: ['--no-sandbox'] });
    t.after(() => handle.close());
    {
      const page = await browser.newPage();
      await page.setViewport({ width: 1520, height: 900 });
      const path = buildWorkspacePath(project.id, 'canvas', canvas.id);
      const endpoint = `${standaloneApiPrefix}/projects/${project.id}/canvases/${canvas.id}`;
      await page.evaluateOnNewDocument(() => {
        Object.assign(window, {
          __OPENTV_DESKTOP__: {
            subscribeMenuActions(callback: (action: string) => void) {
              const listener = (event: Event) => callback((event as CustomEvent).detail);
              window.addEventListener('test-menu', listener);
              return () => window.removeEventListener('test-menu', listener);
            },
          },
        });
      });
      const menu = (detail: string) => page.evaluate(action => {
        window.dispatchEvent(new CustomEvent('test-menu', { detail: action }));
      }, detail);
      let failRead = false;
      let failCreate = false;
      let offline = true;
      await page.setRequestInterception(true);
      page.on('request', request => {
        if (failRead && request.method() === 'GET' && request.url().endsWith(endpoint)) {
          return void request.respond({ status: 503, body: '{}' });
        }
        if (failCreate && request.method() === 'POST' && request.url().endsWith(`${standaloneApiPrefix}/projects`)) {
          return void request.respond({ status: 503, body: '{}' });
        }
        if (offline && request.method() === 'PUT' && request.url().endsWith(endpoint)) {
          void request.respond({ status: 503, body: '{}' });
        } else void request.continue();
      });
      const prompts: string[] = [];
      const expectUnload = async (action: () => Promise<unknown>) => prompts.push(await dismissUnload(page, action));
      const answerPrompt = async (answer: 'confirm' | 'cancel') => {
        await answerAppConfirmation(page, answer);
        prompts.push('confirm');
      };
      const expectPrompt = async (action: () => Promise<unknown>) => {
        await action();
        await answerPrompt('cancel');
      };
      const input = '.otv-node-clean-textarea';
      const retry = '[data-testid="retry-canvas-save"]';
      const switchTab = async () => {
        await page.locator('[data-testid="canvas-switcher-btn"]').click();
        await page.locator('.otv-canvas-switcher-item:not([aria-current])').click();
      };
      await page.goto(url + path);
      await page.waitForSelector(input);
      await page.click(input);
      await page.$eval(input, e => (e as HTMLTextAreaElement).select());
      await page.keyboard.type('QA CHANGED');
      await page.waitForSelector(retry);
      // Cancelling the save prompt after confirming deletion must leave
      // the active canvas and its pending edit intact.
      await page.click('[data-testid="canvas-switcher-btn"]');
      const deleteButton = `[data-testid="delete-canvas-btn-${canvas.id}"]`;
      await page.waitForSelector(deleteButton);
      await page.click(deleteButton);
      const confirmDelete = '[data-testid="delete-canvas-confirm-dialog-confirm"]';
      await page.waitForSelector(confirmDelete);
      await expectPrompt(() => page.click(confirmDelete));
      await page.waitForSelector(confirmDelete, { hidden: true });
      assert.equal(await page.$eval(input, e => (e as HTMLTextAreaElement).value), 'QA CHANGED');
      assert.equal((await handle.store.getCanvas(project.id, canvas.id)).id, canvas.id);
      await expectPrompt(switchTab);
      await expectPrompt(async () => {
        await page.keyboard.down('Control');
        await page.keyboard.press(',');
        await page.keyboard.up('Control');
      });
      await expectPrompt(() => menu('open-settings'));
      await expectPrompt(() => menu('new-project'));
      await menu('link-folder');
      await page.waitForSelector('[data-testid="link-folder-modal"]');
      await page.keyboard.press('Escape');
      await page.waitForSelector('[data-testid="link-folder-modal"]', { hidden: true });
      assert.equal(new URL(page.url()).pathname, path);
      await expectPrompt(() => page.click('.otv-tab-pill.active .otv-tab-close'));
      await expectUnload(() => page.evaluate(() => location.reload()));
      await expectUnload(() => page.close({ runBeforeUnload: true }));
      assert.deepEqual(prompts, [...Array(6).fill('confirm'), 'beforeunload', 'beforeunload']);
      assert.equal(await page.$eval(input, e => (e as HTMLTextAreaElement).value), 'QA CHANGED');
      offline = false;
      await page.click(retry);
      await page.waitForSelector(retry, { hidden: true });
      await switchTab();
      await page.waitForFunction(id => location.pathname.endsWith('/' + id), {}, other.id);
      await page.waitForSelector(input, { hidden: true });
      await switchTab();
      await page.waitForSelector(input);
      assert.equal(await page.$eval(input, e => (e as HTMLTextAreaElement).value), 'QA CHANGED');
      // A healthy navigation must flush immediately, even before debounce.
      await page.click(input);
      await page.$eval(input, e => (e as HTMLTextAreaElement).select());
      await page.keyboard.type('final');
      await switchTab();
      await page.waitForSelector(input, { hidden: true });
      const persisted = await handle.store.getCanvas(project.id, canvas.id);
      assert.equal(persisted.nodes[0].data.prompt, 'final');
      assert.equal(prompts.length, 8);

      // Closing the newly created project reactivates the old tab from cache.
      await switchTab();
      await page.waitForSelector(input);
      await page.click(input);
      offline = true;
      await page.keyboard.type('discard me');
      await page.waitForSelector(retry);

      failCreate = true;
      const failed = page.waitForResponse(r => r.url().endsWith(`${standaloneApiPrefix}/projects`) && r.status() === 503);
      await menu('new-project');
      await answerPrompt('confirm');
      await failed;
      await page.waitForFunction(() =>
        document.querySelector<HTMLTextAreaElement>('.otv-node-clean-textarea')?.value === 'final');
      assert.equal(new URL(page.url()).pathname, path);
      failCreate = false;
      await page.click(input);
      await page.keyboard.type('discard again');
      await page.waitForSelector(retry);
      const creating = page.waitForResponse(r => r.url().endsWith(`${standaloneApiPrefix}/projects`)
        && r.request().method() === 'POST' && r.ok());
      await page.click('[data-testid="tab-switcher-btn"]');
      await page.locator('[data-testid="tab-add-project-btn"]').click();
      await answerPrompt('confirm');
      const { project: created } = await (await creating).json();
      await page.waitForFunction(({ id, name }) => location.pathname.includes('/' + id + '/')
        && document.querySelector('.otv-tab-pill.active')?.getAttribute('title') === name,
      {}, { id: created.id, name: created.name });
      await page.waitForSelector('.otv-tab-pill:not(.active)');
      await page.waitForSelector(input, { hidden: true });
      await page.waitForFunction(id => !location.pathname.includes('/' + id + '/'), {}, project.id);
      await page.click('.otv-tab-pill.active .otv-tab-close');
      await page.waitForFunction(id => location.pathname.includes('/' + id + '/'), {}, project.id);
      await page.waitForSelector(input);
      assert.equal(await page.$eval(input, e => (e as HTMLTextAreaElement).value), 'final');
      assert.deepEqual(prompts.slice(8), ['confirm', 'confirm']);

      // Settings keeps the same active ids. A failed discard GET must not
      // resurrect the rejected edit on back navigation.
      await page.click(input);
      await page.keyboard.type('discard settings');
      await page.waitForSelector(retry);
      failRead = true;
      const rejected = page.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === 'GET' && r.status() === 503);
      await menu('open-settings');
      await answerPrompt('confirm');
      await rejected;
      await page.waitForFunction(() => location.pathname.startsWith('/settings'));
      await page.waitForSelector(input, { hidden: true });
      failRead = false;
      await page.goBack();
      await page.waitForSelector(input);
      assert.equal(await page.$eval(input, e => (e as HTMLTextAreaElement).value), 'final');
    }
  });

  it('serializes overlapping edits, automatically recovers after 1/2/4 s and closes silently', async t => {
    const chrome = resolveChromeBinary();
    if (!chrome || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
      return t.skip('Requires built web/dist and local Chrome binary');
    }
    const dir = await makeTempDir('opentv-interleave-');
    const handle = await createServer({
      port: 0, host: '127.0.0.1', projectsDir: path.join(dir, 'projects'),
      configPath: path.join(dir, 'config.json'), templatesPath: path.join(dir, 'templates.json'),
      webDistDir: WEB_DIST_DIR, enableWatcher: false,
    });
    const { project, canvas } = await handle.store.createProject({ name: 'Interleaved edits' });
    await handle.store.addNode(project.id, canvas.id, {
      type: 'text', position: { x: 240, y: 175 }, data: { label: 'Text', prompt: 'old' },
    });
    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await launchBrowser(t, { executablePath: chrome, args: ['--no-sandbox'] });
    const release = Promise.withResolvers<void>();
    t.after(async () => {
      release.resolve();
      await handle.close();
    });
    {
      const page = await browser.newPage();
      await page.setViewport({ width: 1520, height: 900 });
      const endpoint = `${standaloneApiPrefix}/projects/${project.id}/canvases/${canvas.id}`;
      const attempts: string[] = [];
      const timestamps: number[] = [];
      const dialogs: string[] = [];
      page.on('dialog', dialog => {
        dialogs.push(dialog.type());
        void dialog.accept();
      });
      await page.setRequestInterception(true);
      page.on('request', async request => {
        if (request.method() !== 'PUT' || !request.url().endsWith(endpoint)) {
          return void request.continue();
        }
        const attempt = attempts.push(JSON.parse(request.postData()!).nodes[0].data.prompt);
        timestamps.push(Date.now());
        if (attempt === 1) return void release.promise.then(() => request.continue());
        if (attempt > 1 && attempt < 5) await request.respond({ status: 503, body: '{}' });
        else await request.continue();
      });
      await page.goto(url + buildWorkspacePath(project.id, 'canvas', canvas.id));
      const input = '.otv-node-clean-textarea';
      await page.waitForSelector(input);
      await page.click(input);
      const edit = async (value: string) => {
        await page.$eval(input, el => (el as HTMLTextAreaElement).select());
        await page.keyboard.type(value);
      };
      const first = page.waitForRequest(r => r.method() === 'PUT' && r.url().endsWith(endpoint));
      await edit('first');
      await first;
      await edit('intermediate');
      await new Promise(resolve => setTimeout(resolve, 350));
      await edit('latest');
      assert.deepEqual(attempts, ['first']);
      release.resolve();
      const retry = '[data-testid="retry-canvas-save"]';
      await page.waitForSelector(retry);
      await page.waitForSelector(retry, { hidden: true });
      assert.deepEqual(attempts, ['first', 'latest', 'latest', 'latest', 'latest']);
      for (const [i, delay] of [1000, 2000, 4000].entries()) {
        assert.ok(timestamps[i + 2] - timestamps[i + 1] >= delay - 100);
      }
      assert.equal(await page.$eval(input, el => (el as HTMLTextAreaElement).value), 'latest');
      const persisted = await handle.store.getCanvas(project.id, canvas.id);
      assert.equal(persisted.nodes[0].data.prompt, 'latest');

      // The server advances independently of SSE before the next PUT. The
      // existing revision check must preserve both local text and job output.
      const base = persisted.nodes[0];
      await handle.store.updateCanvas(project.id, canvas.id, { nodes: [
        { ...base, data: { ...base.data, outputText: 'job output' } },
        { ...base, id: 'agent-added', position: { x: 720, y: 175 } },
      ] });
      const conflict = page.waitForResponse(r => r.url().endsWith(endpoint) && r.status() === 409);
      const recovered = page.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === 'PUT' && r.ok());
      await edit('local text');
      await conflict;
      await recovered;
      await page.waitForFunction(() => document.querySelectorAll('.otv-node-clean-textarea').length === 2);
      const merged = await handle.store.getCanvas(project.id, canvas.id);
      assert.equal(merged.nodes[0].data.prompt, 'local text');
      assert.equal(merged.nodes[0].data.outputText, 'job output');
      assert.equal(merged.nodes[1].id, 'agent-added');
      const closed = new Promise<void>(resolve => page.once('close', () => resolve()));
      await page.close({ runBeforeUnload: true });
      await closed;
      assert.deepEqual(dialogs, []);
    }
  });

  it('aligns the sidebar, resets section scroll and exposes project import help without motion', async (t) => {
    const executablePath = resolveChromeBinary();
    if (!executablePath || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
      return t.skip('Requires built web/dist and local Chrome binary');
    }
    const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-home-navigation-'));
    const handle = await createServer({
      projectsDir: path.join(dir, 'projects'),
      configPath: path.join(dir, 'config.json'),
      templatesPath: path.join(dir, 'templates.json'),
      prismCatalog: { env: 'off' },
      webDistDir: WEB_DIST_DIR, enableWatcher: false, writeRuntimeState: false,
    });
    const fixture = manageOpenDesignFixture(t, dir);
    fixture.trackStudio(handle);
    for (let i = 0; i < 6; i++) await handle.store.createProject({ name: 'Example ' + i });
    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await fixture.launchBrowser({ executablePath, args: ['--no-sandbox'] });
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.setViewport({ width: 928, height: 500 });
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await page.evaluateOnNewDocument(() => localStorage.setItem('opentv.locale', 'en-US'));
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.otv-recent-project');
    const layout = await page.evaluate(() => {
      const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      return {
        divider: rect('.otv-row1-start').right === rect('.otv-home-sidebar').right,
        logo: rect('.otv-brand-lockup-mark').left === rect('[data-testid="nav-home"] svg').left,
        animation: getComputedStyle(document.querySelector('.otv-home-hero-grid')!).animationName,
      };
    });
    assert.deepEqual(layout, { divider: true, logo: true, animation: 'none' });
    const rail = '.otv-composer-rail-track';
    await page.waitForSelector(rail + '[data-fade-right]');
    assert.equal(await page.$('[data-testid^="home-query-rail-"]'), null);
    await page.hover(rail);
    await page.mouse.wheel({ deltaY: 240 });
    await page.waitForSelector(rail + '[data-fade-left]');
    assert.ok(await page.$eval(rail, el => el.scrollLeft > 0));
    await page.mouse.wheel({ deltaX: -480 });
    await page.waitForFunction(selector => document.querySelector(selector)?.scrollLeft === 0, {}, rail);
    await page.$eval('.otv-home-main', el => { el.scrollTop = 180; });
    assert.ok(await page.$eval('.otv-home-main', el => el.scrollTop > 0));
    await page.click('[data-testid="nav-projects"]');
    await page.waitForSelector('.otv-project-open');
    assert.equal(await page.$eval('.otv-home-main', el => el.scrollTop), 0);

    const tip = '.otv-icon-tooltip:popover-open';
    await page.focus('[data-testid="projects-new-btn"]');
    await page.keyboard.down('Shift');
    await page.keyboard.press('Tab');
    await page.keyboard.up('Shift');
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent?.includes('.opendesign-tv.zip'), {}, tip);
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), 'Import');
    await page.keyboard.press('Escape');
    assert.equal(await page.$(tip), null);

    // The sidebar uses a filled link, while the project filter slides an indicator behind its tab.
    const fill = (selector: string) => page.$eval(selector, async el => {
      await Promise.all(el.getAnimations().map(animation => animation.finished));
      return getComputedStyle(el).backgroundColor;
    });
    for (const theme of ['dark', 'light']) {
      await page.goto(`${url}/projects?theme=${theme}`, { waitUntil: 'domcontentloaded' });
      const indicator = '[data-testid="projects-view"] [data-slot="tabs-indicator"]';
      await page.waitForSelector(`html[data-theme="${theme}"] ${indicator}`, { visible: true });
      const current = '[data-testid="nav-projects"]';
      const other = '[data-testid="nav-home"]';
      await page.hover(other);
      const selected = await fill(current);
      const hover = await fill(other);
      assert.notEqual(hover, selected, `${theme}: hover must be distinct from selection`);
      await page.hover(current);
      assert.equal(await fill(current), selected, `${theme}: hover must preserve selection`);
      const filter = '[data-testid="projects-view"] [role="tab"][aria-selected="false"]';
      await page.hover(filter);
      assert.equal(await fill(filter), hover, `${theme}: filter and navigation hover must match`);
      assert.equal(await fill(indicator), selected, `${theme}: filter and navigation selection must match`);
    }
  });

  it('keeps GitHub stars legible and the reused tooltip clear of the announcement', async (t) => {
    const executablePath = resolveChromeBinary();
    if (!executablePath || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
      return t.skip('Requires built web/dist and local Chrome binary');
    }
    const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-star-tooltip-'));
    const handle = await createServer({
      projectsDir: path.join(dir, 'projects'),
      configPath: path.join(dir, 'config.json'),
      templatesPath: path.join(dir, 'templates.json'),
      prismCatalog: { env: 'off' },
      webDistDir: WEB_DIST_DIR, enableWatcher: false, writeRuntimeState: false,
    });
    const fixture = manageOpenDesignFixture(t, dir);
    fixture.trackStudio(handle);
    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await fixture.launchBrowser({ executablePath, args: ['--no-sandbox'] });
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.setViewport({ width: 1280, height: 800 });
    const repo = resolveGitHubRepository(process.env);
    const cacheKey = repo === BRAND.repositorySlug ? 'opentv.github-stars' : `opentv.github-stars.${repo}`;
    await page.evaluateOnNewDocument(key => {
      localStorage.setItem('opentv.locale', 'zh-CN');
      localStorage.setItem('opentv.theme', 'light');
      localStorage.setItem(key, JSON.stringify({ count: 12345, at: Date.now() }));
    }, cacheKey);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const stars = '[data-testid="github-stars-link"]';
    const tip = '.otv-icon-tooltip:popover-open';
    await page.waitForSelector(stars, { visible: true });
    assert.equal(await page.$eval(stars, link => link.getAttribute('href')), `https://github.com/${repo}`);
    const colors = await page.$eval(stars, link => ({
      primary: getComputedStyle(document.body).color,
      count: getComputedStyle(link.querySelector('.otv-github-stars-count')!).color,
      icon: getComputedStyle(link.querySelector('svg')!).fill,
    }));
    await page.hover('[data-testid="dismiss-banner"]');
    await page.waitForSelector(tip);
    await page.hover(stars);
    await page.waitForSelector(tip);
    const layout = await page.$eval(tip, (element, selector) => {
      const link = document.querySelector(selector)!;
      const rect = element.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(element);
      return {
        fullLabel: element.textContent === link.getAttribute('aria-label') && element.textContent.includes('12,345'),
        lines: text.getClientRects().length,
        below: rect.top > link.getBoundingClientRect().bottom,
        rightGap: window.innerWidth - rect.right,
        clipped: element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight,
      };
    }, stars);
    assert.deepEqual(
      { fullLabel: layout.fullLabel, lines: layout.lines, below: layout.below, clipped: layout.clipped },
      { fullLabel: true, lines: 1, below: true, clipped: false },
    );
    assert.ok(layout.rightGap >= 6, `Expected tooltip rightGap >= 6, got ${layout.rightGap}`);
    assert.equal(colors.count, colors.primary);
    assert.equal(colors.icon, colors.primary);

    await page.mouse.move(100, 100);
    await page.setViewport({ width: 320, height: 800 });
    await page.$eval(stars, link => link.setAttribute('data-icon-tooltip', 'OpenDesign'.repeat(12)));
    await page.hover(stars);
    await page.waitForSelector(tip);
    assert.ok(await page.$eval(tip, element => {
      const rect = element.getBoundingClientRect();
      return rect.left >= 6 && rect.right <= window.innerWidth - 6 && element.scrollWidth <= element.clientWidth;
    }));
  });

  it('shows canvas tooltips for collapsed labels and hides them when labels return', async (t) => {
    const executablePath = resolveChromeBinary();
    if (!executablePath || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
      return t.skip('Requires built web/dist and local Chrome binary');
    }
    const dir = await makeTempDir('opentv-tooltips-');
    const handle = await createServer({
      projectsDir: path.join(dir, 'projects'),
      configPath: path.join(dir, 'config.json'),
      templatesPath: path.join(dir, 'templates.json'),
      webDistDir: WEB_DIST_DIR, enableWatcher: false, writeRuntimeState: false,
    });
    const { project, canvas } = await handle.store.createProject({ name: 'Tooltips' });
    await handle.store.addNode(project.id, canvas.id, { type: 'text', data: { label: 'Draft' } });
    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await launchBrowser(t, { executablePath, args: ['--no-sandbox'] });
    t.after(async () => {
      await browser.close();
      await handle.close();
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.setViewport({ width: 1320, height: 800 });
    await page.evaluateOnNewDocument(() => localStorage.setItem('opentv.locale', 'en-US'));
    await page.goto(url + buildWorkspacePath(project.id, 'canvas', canvas.id), { waitUntil: 'domcontentloaded' });
    const jobs = '.otv-subbar-jobs-pill';
    const moreBtn = '[data-testid="canvas-subbar-more-btn"]';
    const tip = '.otv-icon-tooltip:popover-open';
    await page.waitForSelector(jobs, { visible: true });
    for (const [selector, label] of [
      ['.otv-row1-right [data-odui-component="icon-button"]', 'Feedback'],
      ['.otv-subbar-sync-pill', 'Synced'],
      [jobs, 'Activity'],
      ['.otv-row1-right [data-odui-component="avatar"]', 'Account menu'],
    ]) {
      await page.hover(selector);
      await page.waitForSelector(tip);
      assert.equal(await page.$eval(tip, el => el.textContent), label);
    }
    await page.mouse.move(0, 0);
    // Export immediately precedes More in the standalone canvas toolbar.
    await page.focus('[data-testid="export-settings-btn"]');
    await page.keyboard.press('Tab');
    assert.equal(await page.$eval(moreBtn, el => el === document.activeElement), true);
    await page.waitForSelector(tip);
    assert.equal(await page.$eval(tip, el => el.textContent), 'More actions');
    await page.keyboard.press('Escape');
    assert.equal(await page.$(tip), null);
    assert.ok(await page.$(moreBtn));

    await page.setViewport({ width: 1321, height: 800 });
    await page.hover(jobs);
    assert.equal(await page.$eval(jobs, el => (el as HTMLElement).innerText), 'Activity');
    // Native titles are suppressed immediately while a delegated tooltip is pending.
    assert.equal(await page.$eval(jobs, el => el.getAttribute('title')), 'Activity');
    assert.equal(await page.$(tip), null);
  });

  it('supports deep-link reload, browser back/forward, lazy chunk loading, and 404 in headless Chrome', async (t) => {
    const indexPath = path.join(WEB_DIST_DIR, 'index.html');
    if (!existsSync(indexPath) || !CHROME_PATH) {
      t.skip('Requires built web/dist and local Chrome binary');
      return;
    }

    const projectsRoot = await makeTempDir('opentv-router-e2e-proj-');
    const cfgDir = await makeTempDir('opentv-router-e2e-cfg-');

    const handle = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir: projectsRoot,
      configPath: path.join(cfgDir, 'config.json'),
      templatesPath: path.join(cfgDir, 'templates.json'),
      webDistDir: WEB_DIST_DIR,
      enableWatcher: false,
    });

    const { project, canvas: canvas1 } = await handle.store.createProject({
      name: 'Router Test Drama',
      kind: 'short-drama',
      aspectRatio: '9:16',
    });
    await handle.store.addNode(project.id, canvas1.id, {
      type: 'text',
      position: { x: 120, y: 120 },
      data: { label: '开场剧本', prompt: '测试深度链接与路由刷新' },
    });
    const canvas2 = await handle.store.createCanvas(project.id, { name: '画布 2' });
    await handle.store.addNode(project.id, canvas2.id, {
      type: 'image',
      position: { x: 160, y: 140 },
      data: { label: '画布2图片', prompt: 'Second canvas image node' },
    });

    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await launchBrowser(t, { executablePath: CHROME_PATH, args: ['--no-sandbox'] });

    const pageErrors: string[] = [];
    const http500s: string[] = [];
    const requestedAssets: string[] = [];

    t.after(() => handle.close());
    {
      const page = await browser.newPage();
      await page.setViewport({ width: 1366, height: 860 });

      page.on('pageerror', (err) => {
        pageErrors.push(err instanceof Error ? err.message : String(err));
      });
      page.on('response', (res) => {
        if (res.status() >= 500) {
          http500s.push(`${res.status()} ${res.url()}`);
        }
        const parsedUrl = new URL(res.url());
        if (parsedUrl.pathname.startsWith('/assets/')) {
          requestedAssets.push(parsedUrl.pathname);
        }
      });

      // 1. Load Home `/` and assert History URL (no `#`) and xyflow is NOT loaded yet
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="home-view"]', { timeout: 10_000 });
      const initialLoc = await page.evaluate(() => ({
        pathname: window.location.pathname,
        hash: window.location.hash,
      }));
      assert.equal(initialLoc.pathname, '/');
      assert.equal(initialLoc.hash, '');
      assert.ok(
        !requestedAssets.some((p) => p.includes('vendor-xyflow') || p.includes('CanvasPage')),
        `Expected Home route not to load xyflow/CanvasPage, saw: ${requestedAssets.join(', ')}`,
      );

      // 2. Navigate via sidebar NavLinks -> URLs update cleanly without `#`
      await page.click('[data-testid="nav-mcp"]');
      await page.waitForSelector('[data-testid="mcp-hub-view"]', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), '/mcp-hub');
      assert.equal(await page.evaluate(() => window.location.hash), '');

      // Reload directly on `/mcp-hub` (critical check: must not clash with backend `/mcp` protocol endpoint)
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="mcp-hub-view"]', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), '/mcp-hub');

      await page.click('[data-testid="nav-plugins"]');
      await page.waitForSelector('[data-testid="plugins-view"]', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), '/plugins');
      assert.equal(await page.evaluate(() => window.location.hash), '');

      // Reload directly on `/plugins`
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="plugins-view"]', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), '/plugins');

      // Reload directly on `/assets` (critical check: must not clash with `/assets/*` static files)
      await page.goto(`${url}/assets`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="assets-view"]', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), '/assets');

      // 3. Direct deep-link visit to `/projects/:projectId` redirects to `/projects/:projectId/canvas/:canvasId`
      await page.goto(`${url}/projects/${encodeURIComponent(project.id)}`, {
        waitUntil: 'domcontentloaded',
        timeout: 20_000,
      });
      await page.waitForSelector('.react-flow__node', { timeout: 15_000 });
      const redirectedPath = await page.evaluate(() => window.location.pathname);
      assert.match(
        redirectedPath,
        new RegExp(`^/projects/${project.id}/canvas/[^/]+$`),
        `Expected redirect to concrete canvas path, got ${redirectedPath}`,
      );
      assert.ok(
        requestedAssets.some((p) => p.includes('vendor-xyflow')),
        'Expected vendor-xyflow chunk to load lazily when entering canvas workspace',
      );

      // 4. Deep-link visit + reload on `/projects/:id/canvas/:canvas2`
      const canvas2Path = `/projects/${project.id}/canvas/${canvas2.id}`;
      await page.goto(`${url}${canvas2Path}`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('.react-flow__node', { timeout: 15_000 });
      await page.waitForFunction(
        () => (document.querySelector('.react-flow__node')?.textContent || '').includes('画布2图片'),
        { timeout: 10_000 },
      );

      // Reload on deep canvas route
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('.react-flow__node', { timeout: 15_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), canvas2Path);
      const titleSelector = '.otv-tab-pill.active [data-testid="project-title-input"]';
      assert.ok(await page.$('.otv-row1-tabs + [data-testid="tab-switcher-btn"]'));
      assert.ok(await page.$('.otv-current-canvas + [data-testid="add-canvas-btn"] + [data-testid="canvas-switcher-btn"]'));
      assert.equal(await page.$('[data-testid="tab-add-project-btn"]'), null);
      assert.equal(await page.$$eval('[data-testid="project-title-input"]', items => items.length), 1);
      await page.type(titleSelector, ' draft');
      await page.keyboard.press('Escape');
      const titleVal = await page.$eval(
        titleSelector,
        (el) => (el as HTMLInputElement).value,
      );
      assert.equal(titleVal, 'Router Test Drama');

      // Verify the standalone UI follows 202 -> polling -> attachment, without navigation.
      const downloadPath = await makeTempDir('opentv-download-');
      const client = await page.createCDPSession();
      await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath, browserContextId: page.browserContext().id });
      await page.click('[data-testid="export-settings-btn"]');
      await page.waitForSelector('[data-testid="export-tab-bundle"]');
      await page.click('[data-testid="export-tab-bundle"]');
      await page.waitForSelector('[data-testid="export-bundle-download"]');
      const polled = page.waitForResponse(r => r.url().startsWith(url + '/api/jobs/') && r.status() === 200);
      const exported = page.waitForResponse(r => r.url().endsWith('/export') && r.status() === 202);
      await page.click('[data-testid="export-bundle-download"]');
      const { jobId } = await (await exported).json() as { jobId: string };
      assert.equal((await polled).url(), `${url}/api/jobs/${jobId}?projectId=${project.id}`);
      const zipPath = path.join(downloadPath, 'router-test-drama.opendesign-tv.zip');
      for (let i = 0; i < 100 && !existsSync(zipPath); i++) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.equal((await readFile(zipPath)).subarray(0, 2).toString(), 'PK');
      assert.equal(await page.evaluate(() => window.location.pathname), canvas2Path);
      await page.click('[data-testid="export-modal"] .otv-modal-header button');

      // 5. Switch to Storyboard via CanvasBottomBar -> URL updates, reload works, Back/Forward syncs!
      await page.click('.otv-canvas-bottom-bar button:has(.otv-bar-view-label)');
      const otherView = '.otv-canvas-bottom-bar .otv-popover button.otv-mention-item:not(.active)';
      await page.waitForSelector(otherView, { visible: true, timeout: 5_000 });
      await page.click(otherView);
      await page.waitForSelector('.otv-storyboard', { timeout: 10_000 });
      const storyboardPath = `/projects/${project.id}/storyboard/${canvas2.id}`;
      assert.equal(await page.evaluate(() => window.location.pathname), storyboardPath);

      // Reload directly on Storyboard deep link
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('.otv-storyboard', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), storyboardPath);

      // The back button must stay outside both scroll regions as the layout stacks.
      await page.waitForSelector('.otv-sb-back-pill');
      for (const width of [680, 1366]) {
        await page.setViewport({ width, height: 860 });
        const layout = await page.evaluate(() => {
          const back = document.querySelector('.otv-sb-back-pill')!;
          const button = back.getBoundingClientRect();
          const regions = document.querySelectorAll('.otv-sb-overview-audio, .otv-sb-overview-media');
          return {
            clear: [...regions].every(region => {
              const rect = region.getBoundingClientRect();
              return rect.bottom <= button.top || rect.left >= button.right;
            }),
            centered: [...back.children].every(child => {
              const rect = child.getBoundingClientRect();
              return Math.abs(rect.top + rect.height / 2 - button.top - button.height / 2) < 1;
            }),
          };
        });
        assert.ok(layout.clear, `Back button overlaps storyboard content at ${width}px`);
        assert.ok(layout.centered, `Back button icon and label misaligned at ${width}px`);
      }

      // Navigate back to Canvas via browser History back -> store & view sync cleanly
      await page.evaluate(() => window.history.back());
      await page.waitForSelector('.react-flow__node', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), canvas2Path);

      // Switch via the canvas list, then verify Back/Forward restores both canvases.
      await page.locator('[data-testid="canvas-switcher-btn"]').click();
      await page.locator(`[data-testid="canvas-menu-item-${canvas1.id}"]`).click();
      await page.waitForFunction(
        (expected) => window.location.pathname === expected,
        { timeout: 10_000 },
        `/projects/${project.id}/canvas/${canvas1.id}`,
      );
      await page.waitForFunction(
        () => (document.querySelector('.react-flow__node')?.textContent || '').includes('开场剧本'),
        { timeout: 10_000 },
      );

      await page.evaluate(() => window.history.back());
      await page.waitForFunction(
        (expected) => window.location.pathname === expected,
        { timeout: 10_000 },
        canvas2Path,
      );
      await page.waitForFunction(
        () => (document.querySelector('.react-flow__node')?.textContent || '').includes('画布2图片'),
        { timeout: 10_000 },
      );

      await page.evaluate(() => window.history.forward());
      await page.waitForFunction(
        (expected) => window.location.pathname === expected,
        { timeout: 10_000 },
        `/projects/${project.id}/canvas/${canvas1.id}`,
      );
      await page.waitForFunction(
        () => (document.querySelector('.react-flow__node')?.textContent || '').includes('开场剧本'),
        { timeout: 10_000 },
      );

      // 6. Lazy-loaded Settings Center route (`/settings/general` -> `/settings/providers`) opens on demand, survives reload, and returns cleanly
      await page.click('[data-testid="rail-settings-btn"]');
      await page.waitForSelector('[data-testid="settings-modal"]', { timeout: 10_000 });
      await page.click('[data-testid="settings-nav-models"]');
      assert.equal(await page.evaluate(() => window.location.pathname), '/settings/providers');
      assert.ok(
        requestedAssets.some((p) => p.includes('SettingsCenter') || p.includes('SettingsPage')),
        'Expected SettingsCenter chunk to load lazily when opened',
      );
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="settings-modal"]', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), '/settings/providers');
      await page.click('[data-testid="settings-go-back"]');
      await page.waitForSelector('[data-testid="home-view"]', { timeout: 10_000 });

      // Also verify lazy overlay modal (HelpModal) loads on demand
      await page.click('[data-testid="nav-home"]');
      await page.waitForSelector('[data-testid="home-view"]', { timeout: 10_000 });
      await page.click('.otv-home-help-fab');
      await page.waitForSelector('.otv-modal', { timeout: 10_000 });
      assert.ok(
        requestedAssets.some((p) => p.includes('HelpModal')),
        'Expected HelpModal chunk to load lazily when opened',
      );
      await page.keyboard.press('Escape');

      // 7. Unknown route renders friendly 404 page and links back to `/`
      await page.goto(`${url}/does/not/exist/route`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="not-found-page"]', { timeout: 10_000 });
      await page.click('[data-testid="not-found-home-link"]');
      await page.waitForSelector('[data-testid="home-view"]', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), '/');

      // 8. Invalid project deep link and malformed encoding show graceful workspace error state (no crash)
      await page.goto(`${url}/projects/nonexistent-project-404/canvas/canvas-1`, {
        waitUntil: 'domcontentloaded',
        timeout: 20_000,
      });
      await page.waitForSelector('[data-testid="workspace-not-found"]', { timeout: 10_000 });

      await page.goto(`${url}/projects/%E0%A4%A/canvas`, {
        waitUntil: 'domcontentloaded',
        timeout: 20_000,
      });
      await page.waitForSelector('[data-testid="workspace-not-found"]', { timeout: 10_000 });

      // 9. Closing the only open project tab returns cleanly to `/`
      await page.goto(`${url}${canvas2Path}`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('.react-flow__node', { timeout: 15_000 });
      await page.locator(titleSelector).fill('Renamed project');
      await page.keyboard.press('Enter');
      await page.waitForSelector('.otv-tab-pill.active[title="Renamed project"]');
      await page.click('.otv-row1-tabs [role="tab"] .otv-tab-close');
      await page.waitForSelector('[data-testid="home-view"]', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), '/');

      assert.equal(pageErrors.length, 0, `Uncaught page errors: ${pageErrors.join('\n')}`);
      assert.equal(http500s.length, 0, `Unexpected HTTP 500s: ${http500s.join('\n')}`);
    }
  });

  it('loads standalone pricing lazily with a localized offline catalog and keeps the host route private', async (t) => {
    const chromeBinary = resolveChromeBinary();
    if (!existsSync(path.join(WEB_DIST_DIR, 'index.html')) || !chromeBinary) {
      return t.skip('Requires built web/dist and local Chrome/Chromium binary');
    }
    // Keep wallet offers and remote CMS updates from moving the hovered card mid-test.
    const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-pricing-'));
    manageOpenDesignFixture(t, dir).setEnvironment({
      HOME: dir, USERPROFILE: dir, AMR_HOME: dir, LOCALAPPDATA: dir, XDG_DATA_HOME: dir,
      OPENTV_VELA_BIN: path.join(dir, 'no-vela'), OPENTV_TELEMETRY: '0', PATH: process.env.PATH,
    });
    const handle = await createServer({
      port: 0, host: '127.0.0.1', projectsDir: path.join(dir, 'projects'),
      configPath: path.join(dir, 'config.json'), webDistDir: WEB_DIST_DIR, enableWatcher: false,
    });
    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await launchBrowser(t, { executablePath: chromeBinary, args: ['--no-sandbox'] });
    t.after(() => handle.close());
    {
      const page = await browser.newPage();
      const requestedAssets: string[] = [];
      page.on('request', req => requestedAssets.push(req.url()));
      await page.goto(`${url}/pricing?hostChrome=1`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="not-found-page"]');
      assert.ok(!requestedAssets.some(p => p.includes('PricingPage') || p.includes('/api/pricing/go')));

      // Test the bundled fallback without depending on the public catalog or CDN.
      await page.setRequestInterception(true);
      page.on('request', req => {
        const target = new URL(req.url());
        if (target.pathname === '/api/pricing/go') {
          void req.respond({ contentType: 'application/json', body: '[]' });
        } else if (target.hostname === 'go.open-design.ai' || target.hostname === 'r.open-design.ai') {
          void req.abort();
        } else {
          void req.continue();
        }
      });
      await page.goto(`${url}/pricing?lang=ja`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.tv-estimates b', { visible: true });
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.evaluate(() => location.pathname), '/pricing');
      assert.equal(await page.title(), `料金 · ${BRAND.displayName}`);
      assert.ok(requestedAssets.some(p => p.includes('PricingPage')));
      assert.equal(await page.$$eval('.tv-packs article', cards => cards.length), 5);
      assert.equal(await page.$$eval('.tv-estimates b', nodes => nodes.length), 40);
      assert.equal(await page.$eval('#tv-amount', input => (input as HTMLInputElement).value), '10');
      assert.equal(await page.$$eval('.tv-rates th', cells => cells.length), 2);
      const tip = '.otv-icon-tooltip:popover-open';
      for (const area of ['.tv-packs article:first-child', '.tv-packs article:last-child', '.tv-rates']) {
        const info = area + ' .tv-info[aria-label^="MAGI-2"]';
        await page.mouse.move(0, 0);
        await page.$eval(info, async el => {
          el.scrollIntoView({ block: 'center', behavior: 'instant' });
          await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        });
        await page.hover(info);
        await page.waitForSelector(tip, { visible: true, timeout: 3000 }).catch(err => {
          throw new Error('Missing pricing tooltip in ' + area, { cause: err });
        });
        assert.match(await page.$eval(tip, el => el.textContent ?? ''), /1080p.*\$0\.048.*\$0\.24/);
        assert.ok(await page.$eval(tip, el => {
          const rect = el.getBoundingClientRect();
          return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight;
        }));
        await page.keyboard.press('Escape');
        assert.equal(await page.$(tip), null);
      }
      const tabs = await page.$$('.tv-categories [role="tab"]');
      assert.equal(tabs.length, 5);
      for (const [button, count] of [[2, 8], [3, 10], [4, 4], [5, 2], [1, 24]]) {
        await tabs[button - 1].click();
        assert.equal(await tabs[button - 1].evaluate(el => el.getAttribute('aria-selected')), 'true');
        await page.waitForFunction(n => document.querySelectorAll('.tv-rates tbody tr').length === n, {}, count);
      }
      const names = await page.$$eval('.tv-rates .tv-model-name', rows => rows.map(row => row.textContent));
      assert.ok(names.includes('Kling 4.5'));
      assert.equal(await page.$('.tv-rates a, .tv-caption, .tv-rate-heading a'), null);
      assert.deepEqual(names.slice(11, 13), ['GPT Image 2.6', 'GPT Image 2.6 Sunburst']);
      assert.deepEqual(names.slice(8, 11), ['Nano Banana 3', 'Nano Banana 2', 'Nano Banana 2 Lite']);
      assert.ok(names.slice(11, 14).every(name => name?.startsWith('GPT Image')));
      assert.ok(names.slice(14, 18).every(name => name?.startsWith('Seedream')));
    }
  });

  it('keeps HelpModal cards unclipped in short viewports and verifies restored community & pricing entries', async (t) => {
    const indexPath = path.join(WEB_DIST_DIR, 'index.html');
    const chromeBinary = resolveChromeBinary();
    if (!existsSync(indexPath) || !chromeBinary) {
      t.skip('Requires built web/dist and local Chrome/Chromium binary');
      return;
    }

    const projectsRoot = await makeTempDir('opentv-help-modal-proj-');
    const cfgDir = await makeTempDir('opentv-help-modal-cfg-');

    const handle = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir: projectsRoot,
      configPath: path.join(cfgDir, 'config.json'),
      templatesPath: path.join(cfgDir, 'templates.json'),
      webDistDir: WEB_DIST_DIR,
      enableWatcher: false,
    });
    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await launchBrowser(t, { executablePath: chromeBinary, args: ['--no-sandbox'] });

    t.after(() => handle.close());
    {
      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 760 });
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="home-view"]', { timeout: 10_000 });

      // Usage remains directly routable, but only Pricing belongs in the billing navigation.
      assert.equal(await page.$('.otv-sidebar-footer a[href="/usage"]'), null);
      for (const restoredTestId of [
        'nav-academy',
        'nav-challenge',
        'nav-pricing',
      ]) {
        assert.ok(
          await page.$(`[data-testid="${restoredTestId}"]`),
          `Expected ${restoredTestId} to be present`,
        );
      }
      await page.click('[data-testid="sidebar-user-btn"]');
      await page.waitForSelector('[data-testid="sidebar-settings-btn"]', { timeout: 10_000 });
      assert.ok(
        await page.$('[data-testid="sidebar-membership-btn"]'),
        'Expected sidebar-membership-btn to be present in user popover',
      );
      await page.keyboard.press('Escape');

      await page.click('[data-testid="nav-pricing"]');
      await page.waitForSelector('.tv-pricing', { timeout: 10_000 });
      assert.equal(new URL(page.url()).pathname, '/pricing');

      // Direct navigation to restored routes renders their views cleanly
      for (const [restoredRoute, expectedSelector] of [
        ['/academy', 'main h1.otv-page-title'],
        ['/challenge', 'main h1.otv-page-title'],
        ['/usage', '[data-testid="usage-view"]'],
      ] as const) {
        await page.goto(`${url}${restoredRoute}`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
        await page.waitForSelector(expectedSelector, { timeout: 10_000 });
        assert.equal(await page.$('[data-testid="not-found-page"]'), null);
      }

      // Also verify modal cards (HelpModal) do not get vertically crushed in short viewports.
      // At 420px the help cards can fit without scrolling when CJK fonts are absent; force overflow at 320px.
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="home-view"]', { timeout: 10_000 });
      await page.setViewport({ width: 1280, height: 320 });
      await page.click('.otv-home-help-fab');
      await page.waitForSelector('.otv-modal .otv-modal-body .otv-card', { timeout: 10_000 });
      const helpState = await page.evaluate(() => {
        const body = document.querySelector('.otv-modal .otv-modal-body') as HTMLElement;
        const cards = [...body.querySelectorAll(':scope > .otv-card')].map((el) => ({
          clientH: (el as HTMLElement).clientHeight,
          scrollH: (el as HTMLElement).scrollHeight,
        }));
        body.scrollTop = body.scrollHeight;
        return {
          scrolledTop: body.scrollTop,
          bodyClientH: body.clientHeight,
          bodyScrollH: body.scrollHeight,
          cards,
        };
      });
      assert.equal(helpState.cards.length, 3);
      for (const card of helpState.cards) {
        assert.ok(
          card.clientH >= card.scrollH - 1,
          `HelpModal card clipped at 320px viewport: clientH=${card.clientH}, scrollH=${card.scrollH}`,
        );
      }
      assert.ok(
        helpState.bodyScrollH > helpState.bodyClientH && helpState.scrolledTop > 0,
        `Expected HelpModal body to scroll at 320px viewport: scrollH=${helpState.bodyScrollH}, clientH=${helpState.bodyClientH}, scrolledTop=${helpState.scrolledTop}`,
      );
    }
  });
});
