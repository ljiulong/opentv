import { existsSync, readdirSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, type TestContext } from 'node:test';
import puppeteer, { type Browser, type BrowserContext, type LaunchOptions, type Page } from 'puppeteer-core';
import { OPENTV_PRISM_PUBLIC_ORIGIN } from '../../shared/prism-templates.ts';

// node:test runs each file in a fresh process. Keep the browser's home and
// profile alive across fixture teardown, including after an unexpected disconnect.
const baseEnv = { ...process.env };
export const browserTestConfig = { executablePath: baseEnv.CHROME_PATH, screenshots: baseEnv.OPENTV_SCREENSHOTS, path: baseEnv.PATH };
const homes = new Set<string>();
const artifacts = process.env.OPENTV_TEST_ARTIFACTS;
const captureAll = process.env.OPENTV_TEST_SCREENSHOTS === '1';
const temp = tmpdir();
let sequence = 0;
let worker: Promise<{ browser: Browser; controller: AbortController; options: LaunchOptions }> | undefined;

async function start(options: LaunchOptions) {
  const controller = new AbortController();
  try {
    const home = await mkdtemp(join(temp, 'opentv-chrome-'));
    homes.add(home);
    const browser = await puppeteer.launch({
      ...options,
      // Puppeteer otherwise resolves the profile in the parent's current TMPDIR.
      userDataDir: join(home, 'profile'),
      env: {
        ...(options.env ?? baseEnv),
        HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
        XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, XDG_DATA_HOME: home,
        TMPDIR: temp, TEMP: temp, TMP: temp,
      },
      signal: controller.signal,
    });
    browser.once('disconnected', () => {
      if (worker) {
        worker = undefined;
        controller.abort();
      }
    });
    return { browser, controller, options };
  } catch (error) {
    controller.abort();
    worker = undefined;
    throw error;
  }
}

async function stopBrowser() {
  if (!worker) return;
  const { browser, controller } = await worker;
  worker = undefined;
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    await browser.close();
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

after(async () => {
  try {
    await stopBrowser();
  } finally {
    await Promise.all([...homes].map(home =>
      rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })));
  }
});

function observe(page: Page, errors: string[]) {
  function record(message: string) {
    errors.push(message.slice(0, 300));
    if (errors.length > 20) errors.shift();
  }
  page.on('console', message => {
    if (message.type() === 'error') record(message.text());
  });
  page.on('response', response => {
    if (!response.ok()) record(`${response.status()} ${response.url().split(/[?#]/)[0]}`);
  });
  page.on('requestfailed', request => record(`${request.failure()?.errorText} ${request.url().split(/[?#]/)[0]}`));
}

export function resolveChromeBinary(configuredPath = baseEnv.CHROME_PATH): string | null {
  const platform = process.platform;
  const executableNames = platform === 'win32'
    ? ['chrome.exe']
    : platform === 'darwin'
      ? ['Google Chrome for Testing', 'Google Chrome', 'Chromium']
      : ['chrome', 'google-chrome', 'chromium', 'chromium-browser'];
  const candidates = [
    configuredPath,
    ...(platform === 'darwin'
      ? [
          '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
        ]
      : platform === 'win32'
        ? [
            join(baseEnv.PROGRAMFILES ?? 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
            join(baseEnv['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
          ]
        : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']),
  ].filter((v): v is string => Boolean(v));
  const findInDirectory = (directory: string): string | undefined => {
    try {
      const entries = readdirSync(directory, { recursive: true, withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !executableNames.includes(entry.name)) continue;
        const parent = 'parentPath' in entry && typeof entry.parentPath === 'string' ? entry.parentPath : directory;
        return join(parent, entry.name);
      }
    } catch {
      // fail-open: a missing or unreadable browser candidate should not block fallback discovery.
    }
    return undefined;
  };
  for (const candidate of candidates) {
    try {
      if (!existsSync(candidate)) continue;
      const stats = statSync(candidate);
      if (stats.isFile()) {
        // Only an explicit file may be a custom launcher. Directory discovery
        // still requires a recognized browser name.
        const launcher = platform === 'win32' ? /\.exe$/i.test(candidate) : (stats.mode & 0o111) !== 0;
        if (candidate === configuredPath && launcher) return candidate;
        if (executableNames.includes(candidate.split(/[\\/]/).pop() ?? '')) return candidate;
      }
      if (!stats.isDirectory()) continue;
      const binary = findInDirectory(candidate);
      if (binary) return binary;
    } catch {
      // fail-open: a candidate can disappear during lookup, so continue with fallback paths.
    }
  }
  return null;
}

export type TestBrowser = Awaited<ReturnType<typeof launchBrowser>>;

export async function launchBrowser(t: TestContext, options: LaunchOptions) {
  const { browser, controller, options: initial } = await (worker ??= start(options));
  if (initial.executablePath !== options.executablePath || JSON.stringify(initial.args) !== JSON.stringify(options.args)) {
    throw new Error('Use the same Chrome executable and flags throughout a test file');
  }
  const contexts: BrowserContext[] = [];
  const errors: string[] = [];
  async function createBrowserContext() {
    const context = await browser.createBrowserContext();
    contexts.push(context);
    // Home fetches live campaigns directly, bypassing the offline server fixture.
    // Puppeteer's launch blocklist conflicts with page.setOfflineMode().
    const newPage = context.newPage.bind(context);
    context.newPage = async () => {
      const page = await newPage();
      const session = await page.createCDPSession();
      await session.send('Network.enable');
      await session.send('Network.setBlockedURLs', {
        urlPatterns: [{ urlPattern: `${OPENTV_PRISM_PUBLIC_ORIGIN}/resources/*/channels/default/*`, block: true }],
      });
      return page;
    };
    if (artifacts) context.on('targetcreated', target => {
      void target.page().then(page => { if (page) observe(page, errors); }).catch(() => {});
    });
    return context;
  }

  async function capture() {
    if (!artifacts || (!captureAll && !('error' in t && t.error))) return;
    const name = t.fullName.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 90);
    const prefix = join(artifacts, `${name}-${process.pid}-${++sequence}`);
    await mkdir(artifacts, { recursive: true });
    await writeFile(prefix + '.json', JSON.stringify({ test: t.fullName, errors }, null, 2));
    let index = 0;
    for (const context of contexts) {
      if (context.closed) continue;
      for (const page of await context.pages()) {
        if (page.url() === 'about:blank') continue;
        try {
          await page.screenshot({ path: `${prefix}-${++index}.png` });
        } catch (error) {
          console.warn('Unable to capture browser page', index, error);
        }
      }
    }
  }

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      await capture().catch(error => console.warn('Unable to capture browser state', error));
      for (const context of contexts) {
        if (!context.closed && browser.connected) await context.close();
      }
    } finally {
      clearTimeout(timer);
    }
  }

  // Fixtures can close earlier in their own after hooks, before draining SSE.
  t.after(close);
  const context = await createBrowserContext();
  return { newPage: () => context.newPage(), createBrowserContext, close };
}
