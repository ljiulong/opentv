import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { createServer as createHttpServer, type IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import { createServer } from '../server/index.ts';
import { streamingAsrPath } from '../shared/streaming-asr.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

async function setup(t: TestContext, mode: 'desktop' | 'public' | 'hosted' | 'redirect') {
  const home = await mkdtemp(join(tmpdir(), 'ipv6-voice-'));
  const fixture = manageOpenDesignFixture(t, home);
  const visits: string[] = [];
  const upstream = createHttpServer((request, response) => {
    visits.push(request.url!);
    response.writeHead(302, { location: '/elsewhere' }).end();
  });
  upstream.listen(0, '::1');
  try {
    await once(upstream, 'listening');
  } catch (error) {
    if (['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      t.skip('IPv6 loopback unavailable');
      return;
    }
    throw error;
  }
  const address = upstream.address();
  assert.ok(address && typeof address !== 'string');
  fixture.trackUpstream(upstream);
  const endpoint = 'http://[::1]:' + address.port + '/configured';
  const handshakes: IncomingHttpHeaders[] = [];
  if (mode !== 'redirect') {
    const asr = new WebSocketServer({ server: upstream });
    asr.on('connection', (socket, request) => {
      handshakes.push(request.headers);
      socket.on('message', (data, binary) => socket.send(data, { binary }));
    });
  }
  fixture.setEnvironment({
    HOME: home, USERPROFILE: home, OPENTV_VOICE_STREAMING_ASR_URL: endpoint,
    OPENTV_DESKTOP_APP: mode === 'desktop' ? '1' : undefined,
    OPENTV_PUBLIC_ORIGIN: mode === 'public' ? 'https://studio.example.org' : undefined,
  });
  const studio = await createServer({
    projectsDir: join(home, 'projects'), configPath: join(home, 'config.json'),
    templatesPath: join(home, 'templates.json'), enableWatcher: false, writeRuntimeState: false,
    ...(mode === 'hosted' ? { canAccessProject: () => true } : {}),
  });
  fixture.trackStudio(studio);
  const { url } = await studio.listen(0, '127.0.0.1');
  const connect = (headers: Record<string, string>, query = '') =>
    new WebSocket(url.replace(/^http/, 'ws') + streamingAsrPath + query, { headers, handshakeTimeout: 3000 });
  return { url, studio, connect, handshakes, visits };
}

test('the IPv6 ASR route requires a local Studio origin and session, and keeps private headers local', async t => {
  const result = await setup(t, 'desktop');
  if (!result) return;
  const { studio, connect, url, handshakes } = result;
  assert.ok(studio.apiToken);
  const auth = { 'X-OpenTV-Token': studio.apiToken };
  const headers = { ...auth, origin: url };
  for (const denied of [
    { origin: url }, auth, { ...auth, origin: 'https://example.org' },
    { ...auth, origin: 'http://localhost:1' }, { ...headers, 'X-Forwarded-Host': 'example.org' },
  ]) {
    await assert.rejects(once(connect(denied), 'open'), /Unexpected server response: 40[13]/);
  }
  await assert.rejects(once(connect(headers, '?port=1234'), 'open'), /Unexpected server response: 403/);
  assert.equal(handshakes.length, 0);

  const client = connect({ ...headers, cookie: 'example=private' });
  await once(client, 'open');
  assert.equal(handshakes.length, 1);
  assert.equal(handshakes[0].origin, url);
  assert.equal(handshakes[0].cookie, undefined);
  assert.equal(handshakes[0]['x-opentv-token'], undefined);
  const echoed = once(client, 'message');
  client.send('reset');
  const [text, binary] = await echoed;
  assert.equal(text.toString(), 'reset');
  assert.equal(binary, false);
  const closed = once(client, 'close');
  await studio.close();
  await closed;
});

for (const mode of ['hosted', 'public', 'redirect'] as const) {
  test('IPv6 ASR refuses ' + mode + ' connections', async t => {
    const result = await setup(t, mode);
    if (!result) return;
    const { url, connect, visits, handshakes } = result;
    await assert.rejects(once(connect({ origin: url }), 'open'),
      mode === 'redirect' ? /Unexpected server response: 502/ : /Unexpected server response: (400|403|404)/);
    assert.deepEqual(visits, mode === 'redirect' ? ['/configured'] : []);
    assert.equal(handshakes.length, 0);
  });
}
