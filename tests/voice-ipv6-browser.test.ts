import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { WebSocketServer } from 'ws';
import { createServer } from '../server/index.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';
import { resolveChromeBinary } from './helpers/browser.ts';

test('Voice Companion streams synthetic audio to the configured IPv6 recognizer under the Studio CSP', {
  timeout: 45_000,
}, async t => {
  const executablePath = resolveChromeBinary();
  const webDistDir = resolve('web/dist');
  if (!executablePath || !existsSync(join(webDistDir, 'index.html'))) return t.skip('Requires web build and Chrome');

  let accepting = false;
  const asr = new WebSocketServer({ host: '::1', port: 0, verifyClient: () => accepting });
  t.after(() => {
    for (const client of asr.clients) client.terminate();
    asr.close();
  });
  try {
    await once(asr, 'listening');
  } catch (error) {
    if (['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      return t.skip('IPv6 loopback unavailable');
    }
    throw error;
  }
  const address = asr.address();
  assert.ok(address && typeof address !== 'string');
  const endpoint = 'http://[::1]:' + address.port + '/stream?locale=en';
  const requests: string[] = [];
  let received = false;
  const disconnected = Promise.withResolvers<number>();
  asr.on('connection', (socket, request) => {
    requests.push(request.url!);
    socket.once('close', code => disconnected.resolve(code));
    socket.on('message', (data, binary) => {
      if (!binary || received) return;
      received = Buffer.isBuffer(data) && data.length > 0;
      socket.send(JSON.stringify({ type: 'partial', text: 'Take six' }));
    });
  });

  const home = await mkdtemp(join(tmpdir(), 'voice-studio-'));
  const fixture = manageOpenDesignFixture(t, home);
  fixture.setEnvironment({ HOME: home, USERPROFILE: home, OPENTV_VOICE_STREAMING_ASR_URL: endpoint });
  const studio = await createServer({
    projectsDir: join(home, 'projects'), configPath: join(home, 'config.json'),
    templatesPath: join(home, 'templates.json'), webDistDir, enableWatcher: false, writeRuntimeState: false,
  });
  fixture.trackStudio(studio);
  const { url } = await studio.listen(0, '127.0.0.1');
  const browser = await fixture.launchBrowser({ executablePath, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const response = await page.goto(url + '/skills?lang=en', { waitUntil: 'domcontentloaded' });
  const policy = response!.headers()['content-security-policy'];
  assert.match(policy, /connect-src 'self'/);
  assert.doesNotMatch(policy, /ws:\/\/|(?:^|\s)ws:(?:\s|;)/);
  const status = await page.evaluate(async () =>
    (await fetch('/api/voice-companion/status?speech=1')).json());
  assert.equal(status.streamingAsrWsUrl, endpoint.replace(/^http/, 'ws'));
  assert.equal(status.streamingAsrReady, true);
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      document.body.dataset.captured = 'yes';
      const context = new AudioContext();
      const destination = context.createMediaStreamDestination();
      const source = context.createOscillator();
      source.connect(destination);
      source.start();
      return destination.stream;
    };
  });
  await page.locator('.otv-sk-mini-orb').click();
  await page.locator('.otv-sk-circle-btn.is-mic').click();
  await page.waitForSelector('.otv-sk-meta[role="status"]');
  assert.equal(await page.evaluate(() => document.body.dataset.captured), undefined);
  assert.equal(requests.length, 0);

  accepting = true;
  await page.locator('.otv-sk-circle-btn.is-mic').click();
  await page.waitForSelector('.otv-sk-pill.is-listening');
  await page.waitForFunction(() => document.body.innerText.includes('Take six'));
  assert.ok(received);
  assert.deepEqual(requests, ['/stream?locale=en']);
  await page.locator('.otv-sk-circle-btn.is-stop').click();
  assert.equal(await disconnected.promise, 1000);
});
