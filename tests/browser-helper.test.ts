import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { after, test } from 'node:test';
import { resolveChromeBinary } from './helpers/browser.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

const profiles = new Set<string>();
after(() => {
  for (const profile of profiles) assert.equal(existsSync(profile), false);
});

test('an explicit executable Chrome launcher may have a custom filename', t => {
  const dir = mkdtempSync(join(tmpdir(), 'chrome launcher-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const launcher = join(dir, process.platform === 'win32' ? 'custom-browser.exe' : 'custom-browser');
  writeFileSync(launcher, '', { mode: 0o755 });
  assert.equal(resolveChromeBinary(launcher), launcher);
});

test('Linux browser discovery accepts Chrome for Testing and system launcher names', {
  skip: process.platform !== 'linux',
}, t => {
  const dir = mkdtempSync(join(tmpdir(), 'browser discovery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ['chrome', 'google-chrome', 'chromium', 'chromium-browser']) {
    const launcher = join(dir, name);
    writeFileSync(launcher, '', { mode: 0o755 });
    assert.equal(resolveChromeBinary(launcher), launcher);
  }
});

test('a file shares Chromium while each test gets fresh cookies, localStorage and IndexedDB', async t => {
  const executablePath = process.env.CHROME_PATH;
  if (!executablePath) return t.skip('Requires CHROME_PATH');
  const options = { executablePath, args: ['--no-sandbox'] };
  let previousHome: string | undefined;
  let previousProfile: string | undefined;
  let previous: import('puppeteer-core').BrowserContext | undefined;
  for (const phase of ['seed', 'verify']) {
    await t.test(phase, async child => {
      const home = mkdtempSync(join(tmpdir(), 'browser-fixture-'));
      const fixture = manageOpenDesignFixture(child, home);
      fixture.setEnvironment({
        HOME: home, USERPROFILE: home, LOCALAPPDATA: home, XDG_DATA_HOME: home,
        TEMP: home, TMP: home, TMPDIR: home, PATH: process.env.PATH,
      });
      const browser = await fixture.launchBrowser(options);
      const page = await browser.newPage();
      const profile = page.browser().process()?.spawnargs.find(arg => arg.startsWith('--user-data-dir='))
        ?.slice('--user-data-dir='.length);
      assert.ok(profile && existsSync(profile));
      assert.ok(!profile.startsWith(home + sep), 'Chromium must outlive the fixture home');
      if (previousHome) {
        assert.equal(existsSync(previousHome), false);
        assert.equal(profile, previousProfile);
      }
      previousHome = home;
      previousProfile = profile;
      profiles.add(profile);
      if (previous) {
        assert.equal(previous.closed, true);
        assert.equal(previous.browser(), page.browser());
        assert.notEqual(previous.id, page.browserContext().id);
      }
      previous = page.browserContext();
      await page.setRequestInterception(true);
      page.on('request', request => request.respond({ contentType: 'text/html', body: '<p>offline</p>' }));
      await page.goto('http://127.0.0.1/');
      const state = await page.evaluate(async seed => {
        if (seed) {
          document.cookie = 'fixture=seed';
          localStorage.setItem('fixture', 'seed');
          await new Promise<void>((resolve, reject) => {
            const db = indexedDB.open('fixture');
            db.onsuccess = () => { db.result.close(); resolve(); };
            db.onerror = () => reject(db.error);
          });
        }
        return [document.cookie, localStorage.getItem('fixture'), (await indexedDB.databases()).length];
      }, phase === 'seed');
      assert.deepEqual(state, phase === 'seed' ? ['fixture=seed', 'seed', 1] : ['', null, 0]);
    });
  }
});
