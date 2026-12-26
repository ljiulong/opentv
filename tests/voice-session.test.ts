import { receiveVisionSession, visionSession } from '../server/voice-services.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { voiceCompanionRoutes } from '../server/voice-companion.ts';

test('voice never probes implicit transcription, inference or EOU ports, even for audio and screen input', async t => {
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(url);
    return Response.json({});
  });
  const routes = voiceCompanionRoutes();
  const status = await (await routes.request('/status')).json() as { streamingAsrWsUrl?: string };
  await routes.request('/local-models');
  await routes.request('/transcribe', { method: 'POST', body: new Uint8Array(256) });
  assert.ok(!calls.some(url => /:808[0-6]\b/.test(url)));
  assert.ok(!status.streamingAsrWsUrl);
});

test('the Python vision listener binds port zero and authenticates before processing a request', {
  skip: process.platform === 'win32',
}, async t => {
  // Exercise the real HTTP handler without Apple hardware, model weights or downloads.
  const script = `
import runpy, sys, types
for name in ['mlx_vlm', 'mlx_vlm.prompt_utils', 'mlx_vlm.utils']:
    sys.modules[name] = types.SimpleNamespace(generate=None, load=lambda _: (1, 1), stream_generate=None,
        apply_chat_template=None, load_config=lambda _: {})
sys.argv = ['server/scripts/mlx_vlm_server.py', '--model', '.']
runpy.run_path(sys.argv[0], run_name='__main__')
`;
  const proc = spawn('python3', ['-c', script], { stdio: ['ignore', 'ignore', 'pipe', 'pipe'], timeout: 15000 });
  t.after(() => { proc.kill(); });
  const channel = proc.stdio[3]!;
  receiveVisionSession(proc);
  await Promise.race([once(channel, 'end'), once(proc, 'exit')]);
  const session = visionSession(proc);
  assert.ok(session, 'missing private readiness message');
  const { origin, headers } = session;
  assert.ok(new URL(origin).port && new URL(origin).port !== '8086');
  assert.equal((await fetch(origin + '/v1/models')).status, 401);
  assert.equal((await fetch(origin + '/v1/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer invalid' } })).status, 401);
  assert.equal((await fetch(origin + '/v1/models', { headers })).status, 200);
});

test('streaming speech is offered only for WebSocket origins allowed by Studio CSP', async t => {
  const { Hono } = await import('hono');
  const { mountLazyVoice } = await import('../server/lazy-voice.ts');
  const { rendererPolicy } = await import('../server/renderer-policy.ts');
  const { voiceServices } = await import('../server/voice-services.ts');
  const service = (url: string) => voiceServices({ OPENTV_VOICE_STREAMING_ASR_URL: url }).streaming;
  for (const url of ['http://localhost:9080/asr', 'http://127.0.0.1:8082', 'http://[::1]:8082', 'http://[::1]:8082/asr']) {
    assert.equal(service(url), url);
  }
  for (const url of [
    'https://example.org/asr',
    'https://[::1]:8082',
    'http://example.org',
    'http://localhost.example:8082',
    'http://user@[::1]:8082',
    'http://user:pass@127.0.0.1:8082',
    'ws://[::1]:8082',
    'http://[::1]:8082#fragment',
  ]) {
    assert.equal(service(url), undefined);
  }
  const probed: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string | URL) => {
    probed.push(String(url));
    return new Response(null, { status: 426 });
  });
  const app = new Hono();
  const { asrWsUrl } = mountLazyVoice(app, {} as Parameters<typeof mountLazyVoice>[1], {
    OPENTV_VOICE_STREAMING_ASR_URL: 'http://[::1]:8082',
  });
  assert.equal(asrWsUrl, 'ws://[::1]:8082');
  const basePolicy = rendererPolicy('');
  assert.equal(
    rendererPolicy('', undefined, false, asrWsUrl),
    basePolicy.replace(/connect-src [^;]+/, '$& ws://[::1]:8082'),
  );
  const status = await (await app.request('/api/voice-companion/status?speech=1')).json() as {
    streamingAsrReady: boolean;
    streamingAsrWsUrl?: string;
  };
  assert.equal(status.streamingAsrReady, true);
  assert.equal(status.streamingAsrWsUrl, 'ws://[::1]:8082');
  assert.deepEqual(probed, ['http://[::1]:8082/']);
});

test('explicit transcription servers can omit GET / while still accepting audio', async () => {
  const script = `
    import { voiceCompanionRoutes } from './server/voice-companion.ts';
    globalThis.fetch = async (url, init) => init?.method === 'POST'
      ? Response.json({ text: 'hello' }) : new Response(null, { status: 404 });
    const routes = voiceCompanionRoutes();
    const status = await (await routes.request('/status')).json();
    const result = await (await routes.request('/transcribe', { method: 'POST', body: new Uint8Array(256) })).json();
    if (!status.whisperReady || result.text !== 'hello') process.exitCode = 1;
    globalThis.fetch = async (url, init) => new Response(null, {
      status: new URL(url).pathname === '/v1/audio/transcriptions' && init?.method === 'HEAD' ? 405 : 401,
      headers: { Allow: 'OPTIONS, POST' },
    });
    if (!(await (await routes.request('/status?speech=1')).json()).whisperReady) process.exitCode = 1;
    for (const code of [404, 405, 501]) {
      globalThis.fetch = async (url, init) => new Response(null, { status: init?.method === 'HEAD' ? code : 404 });
      if ((await (await routes.request('/status?speech=1')).json()).whisperReady) process.exitCode = 1;
    }
  `;
  for (const origin of ['http://localhost:9012', 'https://speech.example.org']) {
    const child = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', script], {
      env: { OPENTV_VOICE_WHISPER_URL: origin + '/v1/audio/transcriptions' }, stdio: 'inherit',
    });
    assert.deepEqual(await once(child, 'exit'), [0, null], origin);
  }
});

test('speech readiness does not wait on the vision inventory', async () => {
  const routes = voiceCompanionRoutes();
  const status = await (await routes.request('/status?speech=1')).json();
  assert.deepEqual(Object.keys(status).sort(), ['sensevoiceReady', 'streamingAsrReady', 'whisperReady']);
});

test('explicit POST and streaming targets retain trailing slashes, while service bases accept suffixes', async () => {
  const { voiceServices } = await import('../server/voice-services.ts');
  const route = 'http://localhost:9012/speech/';
  const services = voiceServices({
    OPENTV_VOICE_WHISPER_URL: route, OPENTV_VOICE_SENSEVOICE_URL: route,
    OPENTV_VOICE_STREAMING_ASR_URL: route, OPENTV_VOICE_LOCAL_MLX_URL: route,
    OPENTV_VOICE_LIVEKIT_EOU_URL: route, OPENTV_VOICE_DEXTER_URL: route,
  });
  for (const url of [services.whisper, services.sensevoice, services.streaming, services.mlx]) assert.equal(url, route);
  for (const base of [services.livekit, services.dexter]) assert.equal(base, route.slice(0, -1));
});

test('loaded local settings and the model inventory agree on POST-only SenseVoice paths', async t => {
  const { mkdir, mkdtemp, rm, truncate, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const home = await mkdtemp(join(tmpdir(), 'voice settings '));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { default: pins } = await import('../shared/local-models.json', { with: { type: 'json' } });
  const weights = join(home, pins.sensevoice.folder);
  await mkdir(weights, { recursive: true });
  for (const file of pins.sensevoice.files) {
    await writeFile(join(weights, file.path), '');
    await truncate(join(weights, file.path), file.size);
  }
  await writeFile(join(home, '.env.local'), [
    'OPENTV_VOICE_SENSEVOICE_URL=http://localhost:9234/transcribe',
    'OPENTV_VOICE_STREAMING_ASR_URL=http://localhost:9235/asr',
  ].join('\n'));
  const script = `
    import assert from 'node:assert/strict';
    import { voiceCompanionRoutes } from './server/voice-companion.ts';
    import { loadLocalEnvOnce } from './server/providers/store.ts';
    loadLocalEnvOnce(process.argv[1]);
    const routes = voiceCompanionRoutes();
    for (const ready of [true, false]) {
      globalThis.fetch = async (url, init) => {
        const route = new URL(url).pathname === '/transcribe';
        return new Response(null, { status: route ? (ready && init?.method === 'POST' ? 200 : 404) : (ready ? 404 : 200) });
      };
      const status = await (await routes.request('/status?speech=1')).json();
      assert.equal(status.streamingAsrWsUrl, 'ws://localhost:9235/asr');
      assert.equal(status.sensevoiceReady, ready);
      assert.equal(status.transcriptionConfigured, true);
      const { models } = await (await routes.request('/local-models')).json();
      assert.equal(models.find(m => m.id === 'sensevoice').running, ready);
    }
  `;
  const child = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', script, home], {
    env: { OPENTV_OPENSKYDIVE_HOME: home, HOME: home, USERPROFILE: home }, stdio: 'inherit',
  });
  assert.deepEqual(await once(child, 'exit'), [0, null]);
});

test('voice base health probes retain the configured proxy path', async t => {
  const { voiceReady } = await import('../server/local-models.ts');
  const observed: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string | URL) => {
    observed.push(String(url));
    return new Response(null, { status: new URL(url).pathname === '/speech/' ? 200 : 404 });
  });
  assert.equal(await voiceReady('http://localhost:9012/speech'), true);
  assert.equal(await voiceReady('https://proxy.example.test/speech/'), true);
  assert.deepEqual(observed, ['http://localhost:9012/speech/', 'https://proxy.example.test/speech/']);
});

test('only an explicit duplex preference enables the shared AmphionLive health, socket and worker policy', async t => {
  const { amphionEndpoint, amphionWorker } = await import('../server/amphion-live.ts');
  const { rendererPolicy } = await import('../server/renderer-policy.ts');
  const http = await import('node:http');
  assert.equal(amphionEndpoint(false, {}), undefined);
  assert.deepEqual(amphionEndpoint(true, {}), {
    health: 'http://127.0.0.1:8769/healthz', ws: 'ws://127.0.0.1:8769/ws/amphionlive',
  });
  assert.doesNotMatch(rendererPolicy(''), /8769/);
  assert.equal(amphionWorker(undefined).status, 403);
  const warnings = t.mock.method(console, 'warn', () => {});
  for (const url of ['https://localhost', 'http://example.org', 'http://secret@127.0.0.1', 'http://localhost/?secret']) {
    assert.equal(amphionEndpoint(true, { OPENTV_VOICE_AMPHION_URL: url }), undefined);
  }
  assert.equal(warnings.mock.callCount(), 4);
  assert.doesNotMatch(JSON.stringify(warnings.mock.calls.map(call => call.arguments)), /secret|example.org/);
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url!);
    res.end('{"ok":true}');
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = '127.0.0.1:' + address.port;
  const routes = voiceCompanionRoutes(undefined, { OPENTV_VOICE_AMPHION_URL: 'http://' + origin + '/custom/' });
  const headers = { 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'worker' };
  const status = async (query = '') => (await routes.request('/status' + query)).json() as Promise<{
    amphionLiveReady: boolean; amphionLiveWsUrl?: string;
  }>;
  assert.equal((await status()).amphionLiveWsUrl, undefined);
  await routes.request('/local-models');
  assert.equal((await routes.request('/amphion-worker.js', { headers })).status, 403);
  assert.deepEqual(hits, []);
  const enabled = await status('?speech=1&duplex=1');
  assert.equal(enabled.amphionLiveReady, true);
  assert.equal(enabled.amphionLiveWsUrl, 'ws://' + origin + '/custom/ws/amphionlive');
  const worker = await routes.request('/amphion-worker.js?duplex=1', { headers });
  assert.equal(worker.headers.get('content-security-policy'), "default-src 'none'; connect-src ws://" + origin);
  assert.ok((await worker.text()).includes(JSON.stringify(enabled.amphionLiveWsUrl)));
  assert.equal((await status()).amphionLiveReady, false);
  assert.deepEqual(hits, ['/custom/healthz']);
});

test('legacy desktop voice probes send no user data and require per-service confirmation', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { legacyVoice } = await import('../server/legacy-voice.ts');
  const dir = await mkdtemp(join(tmpdir(), 'legacy-voice-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'config.json');
  let running = true;
  const probes: string[] = [];
  const probe = async (url: string, init?: RequestInit) => {
    assert.equal(init?.method, 'HEAD');
    assert.ok(!init?.body && !init?.headers);
    probes.push(url);
    if (!running || new URL(url).port !== '8081') throw new Error('offline');
    return new Response(null, { status: 405 });
  };
  const load = () => legacyVoice(file, {}, probe);
  const service = await load();
  assert.equal(probes.length, 0);
  assert.equal(service.env.OPENTV_VOICE_SENSEVOICE_URL, undefined);
  const check = await service.update({ action: 'check' });
  assert.equal(probes.length, 6);
  assert.ok(probes.every(url => /^http:\/\/127\.0\.0\.1:808[0-5]\//.test(url)));
  assert.deepEqual(check?.map(s => s.id), ['sensevoice']);
  assert.equal((await load()).env.OPENTV_VOICE_SENSEVOICE_URL, undefined);
  assert.equal(await service.update({ action: 'enable', id: 'http://other.invalid' }), null);
  assert.equal(await service.update({ action: 'enable', id: 'whisper' }), null);
  await service.update({ action: 'enable', id: 'sensevoice' });
  const confirmed = await load();
  assert.equal(confirmed.env.OPENTV_VOICE_SENSEVOICE_URL, 'http://127.0.0.1:8081/v1/audio/transcriptions');
  assert.equal(confirmed.env.OPENTV_VOICE_WHISPER_URL, undefined);
  const override = { OPENTV_VOICE_SENSEVOICE_URL: 'https://example.invalid' };
  assert.equal((await legacyVoice(file, override, probe)).env.OPENTV_VOICE_SENSEVOICE_URL, override.OPENTV_VOICE_SENSEVOICE_URL);
  running = false;
  const offline = await confirmed.update({ action: 'check' });
  assert.equal(offline?.[0].online, false);
  assert.equal(offline?.[0].enabled, true);
  await confirmed.update({ action: 'disable', id: 'sensevoice' });
  assert.equal((await load()).env.OPENTV_VOICE_SENSEVOICE_URL, undefined);
  assert.deepEqual(await confirmed.update({ action: 'check' }), []);
});

test('legacy service write errors never expose private paths to clients or global diagnostics', async t => {
  const { Hono } = await import('hono');
  const { mountLazyVoice } = await import('../server/lazy-voice.ts');
  const app = new Hono();
  const diagnostics = t.mock.fn((err: Error) => Response.json({ error: err.message }, { status: 500 }));
  app.onError(diagnostics);
  const warn = t.mock.method(console, 'warn', () => {});
  const update = async () => { throw new Error('EACCES at /private/example/config.json.voice.json'); };
  mountLazyVoice(app, {} as Parameters<typeof mountLazyVoice>[1], {}, { env: {}, update });
  const response = await app.request('/api/voice-companion/legacy-services', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'enable', id: 'whisper' }),
  });
  assert.equal(response.status, 500);
  assert.equal(diagnostics.mock.callCount(), 0);
  assert.deepEqual(await response.json(), { error: 'Could not save local voice setting' });
  assert.doesNotMatch(JSON.stringify(warn.mock.calls.map(call => call.arguments)), /private|EACCES|voice\.json/);
});
