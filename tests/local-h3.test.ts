import { BRAND } from '../shared/brand.ts';
import { createServer } from './fixtures/server.ts';
import { VALID_MP4_BUFFER } from './fixtures/media.ts';
import { reserveH3 } from '../server/storage-maintenance.ts';
import { createHash } from 'node:crypto';
import { cancelLocalH3, getLocalH3LaunchStatus, startLocalH3 } from '../server/providers/h3-install.ts';
import { downloadH3Artifact } from '../server/providers/h3-download.ts';
import { checkAuthenticode, freeVideo, verifyFreeVideo } from '../server/providers/h3-freevideo.ts';
import { prepareWeights } from '../server/providers/h3-weights.ts';
import { prepareH3NcnnWeights } from '../server/providers/h3-ncnn-install.ts';
import h3NcnnManifest from '../scripts/local-h3/h3-ncnn.json' with { type: 'json' };
import { bundledH3, verifyBundledH3 } from '../server/providers/h3-runtime.ts';
import { localDiagnostics } from '../server/providers/local-diagnostics.ts';
import { ProviderService } from '../server/providers/store.ts';
import manifest from '../scripts/local-h3/fl2va.json' with { type: 'json' };
import { fingerprint, verifiedWeights } from '../scripts/local-h3/weights.mjs';
import assert from 'node:assert/strict';
import childProcess, { ChildProcess, execFile } from 'node:child_process';
import { PassThrough } from 'node:stream';
import syncFs from 'node:fs';
import fs, { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { LocalH3DoctorReport, ProviderConfig } from '../shared/types.ts';
import {
  buildH3NcnnArgs,
  clearLocalH3DoctorCache,
  computeH3NcnnDimensions,
  detectLocalVideoEngine,
  generateLocalVideo,
  hasH3NcnnWeights,
  listLocalVideoModels,
  runLocalH3Doctor,
  verifyLocalH3Engine,
  testLocalVideoConnection,
} from '../server/providers/local-video.ts';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const SYNTHETIC_MP4 = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, // ....ftyp
  0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00, // isom....
  0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31, // isommp41
]);

const SYNTHETIC_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

describe('Local MiniMax H3 Deployment & Provider Suite', () => {
  const tempDirs: string[] = [];
  const servers: http.Server[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  async function addWeightFixture(root: string) {
    for (const file of ['tokenizer/tokenizer.json', 'transformer/config.json', 'transformer/model.safetensors',
      'text_encoder/model.safetensors', 'video_vae/source/model.safetensors', 'audio_vae/model.safetensors']) {
      const target = path.join(root, 'FL2VA', file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, '{}');
    }
  }

  async function startMockServer(
    handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
  ): Promise<{ server: http.Server; baseUrl: string }> {
    const server = http.createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
  }

  after(async () => {
    for (const s of servers) {
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    for (const dir of tempDirs) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  const bytes = Buffer.from('0123456789');
  const artifact = {
    url: 'https://github.com/test/model', size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };

  it('resumes a cancelled download with Range and rechecks cached executables before every launch', async t => {
    const file = path.join(await makeTempDir('h3 space-'), 'FreeVideo.exe');
    const abort = new AbortController();
    const signal = new AbortController().signal;
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
      const headers = new Headers(init.headers);
      assert.equal(init.redirect, 'manual');
      if (++calls === 1) return new Response(bytes.subarray(0, 4));
      assert.equal(headers.get('Range'), 'bytes=4-');
      return new Response(bytes.subarray(4), { status: 206, headers: { 'Content-Range': 'bytes 4-9/10' } });
    });
    const verified: string[] = [];
    const verify = async (name: string) => { verified.push(name); };
    await assert.rejects(downloadH3Artifact(file, artifact, abort.signal, () => abort.abort(), verify));
    assert.deepEqual(await readFile(file + '.part.exe'), bytes.subarray(0, 4));
    assert.deepEqual(verified, []);
    await downloadH3Artifact(file, artifact, signal, () => {}, verify);
    await downloadH3Artifact(file, artifact, signal, () => {}, verify);
    assert.deepEqual(verified, [file + '.part.exe', file]);
    assert.deepEqual(await readFile(file), bytes);
    assert.equal(calls, 2);
  });

  it('restarts on 200, rejects wrong ranges, hashes, signatures and untrusted redirects before promotion', async t => {
    const file = path.join(await makeTempDir('h3-invalid-'), 'FreeVideo.exe');
    const partial = file + '.part.exe';
    await writeFile(file, 'old');
    await writeFile(partial, 'bad');
    let response = new Response(bytes.subarray(3), { status: 206, headers: { 'Content-Range': 'bytes 4-9/10' } });
    t.mock.method(globalThis, 'fetch', async () => response);
    const run = (signature = true) => downloadH3Artifact(file, artifact, new AbortController().signal,
      () => {}, async () => checkAuthenticode('Valid', signature ? freeVideo.signer : 'other'));
    await assert.rejects(run(), /response/);
    assert.equal(await readFile(partial, 'utf8'), 'bad');
    response = Response.redirect('https://github.com.untrusted.invalid/file');
    await assert.rejects(run(), /origin/);
    response = new Response('01234567890');
    await assert.rejects(run(), /Oversized/);
    await assert.rejects(readFile(partial), { code: 'ENOENT' });
    response = new Response('XXXXXXXXXX');
    await assert.rejects(run(), /SHA-256/);
    await assert.rejects(readFile(partial), { code: 'ENOENT' });
    response = new Response(bytes);
    await assert.rejects(run(false), /Authenticode/);
    assert.equal(await readFile(file, 'utf8'), 'old');
    assert.throws(() => checkAuthenticode('NotSigned', freeVideo.signer), /Authenticode/);
    await run();
    assert.deepEqual(await readFile(file), bytes);
  });

  it('accepts only exact China mirror CDNs and keeps executable redirects isolated', async t => {
    const dir = await makeTempDir('h3-cdn-');
    const signal = new AbortController().signal;
    const mirror = { ...artifact, url: 'https://hf-mirror.com/test/model' };
    let host = '';
    t.mock.method(globalThis, 'fetch', async (url: URL) =>
      url.hostname === host ? new Response(bytes) : Response.redirect('https://' + host + '/weights'));
    for (host of ['cdn-lfs-us-1.hf-mirror.com', 'cdn-lfs.hf-mirror.com', 'cas-bridge.xethub.hf-mirror.com', 'hf-cdn.sufy.com']) {
      await downloadH3Artifact(path.join(dir, host), mirror, signal, () => {});
      await assert.rejects(downloadH3Artifact(path.join(dir, 'exe'), artifact, signal, () => {}), /origin/);
    }
    host = 'cdn-lfs.hf-mirror.com.invalid';
    await assert.rejects(downloadH3Artifact(path.join(dir, 'file'), mirror, signal, () => {}), /origin/);
  });

  it('logs network fallback but never retries integrity or filesystem errors through the Hub', async t => {
    const dir = await makeTempDir('h3-fallback-');
    const name = 'FL2VA/transformer/model.safetensors';
    t.mock.property(manifest, 'files', [{ path: name, size: bytes.length, sha256: artifact.sha256 }]);
    // A small CI disk can fit the fixture and the safety margin, but not the full model.
    let available = 1024 ** 3 + bytes.length - 1;
    const disk = t.mock.method(fs, 'statfs', async () => ({ bavail: available, bsize: 1 }));
    syncBuiltinESMExports();
    t.after(() => { disk.mock.restore(); syncBuiltinESMExports(); });
    const requests: string[] = [];
    const logs: string[] = [];
    let mode = 'http';
    t.mock.method(globalThis, 'fetch', async (url: URL) => {
      requests.push(url.hostname);
      if (url.hostname === 'hf-mirror.com') {
        if (mode === 'http') return new Response(null, { status: 503 });
        if (mode === 'network') throw new TypeError('offline');
        if (mode === 'redirect') return Response.redirect('https://untrusted.invalid/path');
        if (mode === 'damage') return new Response('012345678X');
      }
      return new Response(bytes);
    });
    const file = path.join(dir, name);
    const run = () => prepareWeights(dir, dir, true, new AbortController().signal, () => {}, false, line => logs.push(line));
    await assert.rejects(run(), { code: 'ENOSPC' });
    assert.deepEqual(requests, []);
    available++;
    for (mode of ['http', 'network', 'redirect']) {
      await run();
      assert.deepEqual(requests.splice(0), ['hf-mirror.com', 'huggingface.co']);
      assert.match(logs.shift()!, /Retrying .* from huggingface.co/);
      await rm(file);
    }
    mode = 'damage';
    await assert.rejects(run(), /SHA-256/);
    assert.deepEqual(requests.splice(0), ['hf-mirror.com']);
    mode = 'disk';
    for (const code of ['ENOSPC', 'EACCES']) {
      const rename = t.mock.method(fs, 'rename', async () => { throw Object.assign(new Error(code), { code }); });
      await assert.rejects(run(), { code });
      rename.mock.restore();
      assert.deepEqual(requests.splice(0), ['hf-mirror.com']);
      await rm(file + '.part');
    }
    assert.deepEqual(logs, []);
  });

  it('identifies AMD and Intel displays without claiming CUDA readiness or leaking Electron flags', async () => {
    const root = await makeTempDir('h3-gpu-');
    const preload = path.join(root, 'gpu.mjs');
    await writeFile(preload, `
      import os from 'node:os';
      import child from 'node:child_process';
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const exists = fs.existsSync;
      fs.existsSync = file => file !== '/sys/class/drm' && exists(file);
      os.platform = () => process.env.TEST_PLATFORM;
      os.arch = () => 'x64';
      child.execFileSync = (cmd, args, opts) => {
        if (!opts.windowsHide || !opts.env || opts.env.ELECTRON_RUN_AS_NODE || !opts.timeout) return '';
        if (cmd === 'nvidia-smi') return process.env.TEST_NVIDIA || '';
        if (cmd === process.env.TEST_COMMAND) return process.env.TEST_DISPLAY;
        return '';
      };
      syncBuiltinESMExports();
      globalThis.fetch = async () => ({ ok: false });
    `);
    for (const [platform, command, display, vendor, name, nvidia] of [
      ['linux', 'lspci', '00:02.0 VGA compatible controller: Intel Corporation UHD Graphics\n03:00.0 Display controller: AMD Radeon RX 7900', 'amd', 'RX 7900'],
      ['win32', 'powershell', '{"Name":"Intel(R) Arc(TM) A770 Graphics"}', 'intel', 'A770'],
      ['win32', 'powershell', '{"Name":"Intel Arc A750","AdapterRAM":8589934592}', 'intel', 'A750'],
      ['darwin', 'system_profiler', '  Chipset Model: AMD Radeon Pro 5500M', 'amd', '5500M'],
      ['linux', 'lspci', '00:01.0 Audio device: Intel Corporation\n01:02.0 Host bridge: AMD', 'unknown', ''],
      ['win32', 'powershell', '{"Name":"AMD Radeon Graphics"}', 'nvidia', 'RTX 4090', 'RTX 4090, 24576, 8.9'],
    ]) {
      const { stdout } = await execFileAsync(process.execPath, [
        '--import', pathToFileURL(preload).href, path.join(REPO_ROOT, 'scripts/local-h3/doctor-h3.mjs'), '--json', '--install-dir', root,
      ], { env: { TEST_PLATFORM: platform, TEST_COMMAND: command, TEST_DISPLAY: display,
        ELECTRON_RUN_AS_NODE: '1', TEST_NVIDIA: nvidia || '' } });
      const report = JSON.parse(stdout) as LocalH3DoctorReport;
      assert.equal(report.hardware.gpuVendor, vendor);
      assert.ok((report.hardware.gpuName ?? '').includes(name));
      if (name === 'A750') {
        assert.equal(report.hardware.vramGb, 8);
        assert.equal(report.recommendedEngine, 'h3-ncnn');
        assert.equal(report.canRunLocally, true);
      } else assert.equal(report.canRunLocally, vendor === 'nvidia');
      if (vendor === 'amd' || vendor === 'intel') assert.ok(report.summary.includes(name));
    }
  });

  it('only recommends a bundled H3 on macOS 15+ Apple Silicon with at least 24 GB', async () => {
    const root = await makeTempDir('h3-mac-');
    const scripts = path.join(root, 'scripts', 'local-h3');
    await mkdir(scripts, { recursive: true });
    for (const file of ['doctor-h3.mjs', 'display.mjs', 'tela-probe.mjs', 'weights.mjs', 'fl2va.json']) {
      await copyFile(path.join(REPO_ROOT, 'scripts', 'local-h3', file), path.join(scripts, file));
    }
    await mkdir(path.join(root, 'h3'));
    await writeFile(path.join(root, 'h3', 'h3'), 'fixture');
    const preload = path.join(root, 'mac.mjs');
    await writeFile(preload, `
      import os from 'node:os';
      import child from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      os.platform = () => 'darwin';
      os.arch = () => process.env.TEST_ARCH;
      os.release = () => process.env.TEST_RELEASE;
      os.totalmem = () => Number(process.env.TEST_RAM) * 1024 ** 3;
      child.execFileSync = () => '';
      syncBuiltinESMExports();
      globalThis.fetch = async () => ({ ok: false });
    `);
    for (const [arch, release, ram, eligible] of [
      ['x64', '24.2', '32', false], ['arm64', '24.2', '16', false],
      ['arm64', '23.6', '32', false], ['arm64', '24.0', '24', true],
    ] as const) {
      const { stdout } = await execFileAsync(process.execPath, [
        '--import', pathToFileURL(preload).href, path.join(scripts, 'doctor-h3.mjs'), '--json', '--install-dir', root,
      ], { env: { ...process.env, OPENTV_DOCTOR_DISPLAY_NAME: BRAND.displayName, TEST_ARCH: arch, TEST_RELEASE: release, TEST_RAM: ram } });
      const report = JSON.parse(stdout) as LocalH3DoctorReport;
      assert.equal(report.services.find(service => service.engine === 'h3c')?.installed, eligible);
      assert.equal(report.canRunLocally, eligible);
      assert.equal(report.recommendedEngine, eligible ? 'h3c' : 'cloud-fallback');
      if (release === '23.6') assert.equal(report.recommendationCode, 'apple_h3c_os_unsupported');
    }
  });

  it('returns a failed connection check if the bundled signature probe fails', async () => {
    const report = { services: [{ engine: 'h3c', running: true, binaryPath: bundledH3, endpoint: 'h3c://models' }] } as LocalH3DoctorReport;
    await assert.rejects(verifyBundledH3());
    assert.equal(await verifyLocalH3Engine(report), false);
  });

  it('checks --info from the helper directory so Metal resources resolve', {
    skip: process.platform === 'win32',
  }, async () => {
    const dir = await makeTempDir('h3-cwd-');
    const binaryPath = path.join(dir, 'h3');
    await writeFile(binaryPath, '#!/bin/sh\ntest "$1" = --info && test -f h3_shaders.metal\n', { mode: 0o755 });
    await writeFile(path.join(dir, 'h3_shaders.metal'), 'fixture');
    const report = { services: [{ engine: 'h3c', running: true, binaryPath, endpoint: 'h3c://models' }] } as LocalH3DoctorReport;
    assert.equal(await verifyLocalH3Engine(report), true);
  });

  it('recovers stale locks and never replaces corrupt configuration during registration', async () => {
    const dir = await makeTempDir('h3-stale-');
    const file = path.join(dir, 'config.json');
    await mkdir(file + '.lock');
    await fs.utimes(file + '.lock', 1, 1);
    await writeFile(file, '{invalid');
    const service = new ProviderService(file);
    const provider = { id: 'local-minimax-h3', kind: 'local-video' as const, name: 'Local H3', enabled: true };
    await assert.rejects(service.upsertProvider(provider), /unreadable/);
    assert.equal(await readFile(file, 'utf8'), '{invalid');
    await assert.rejects(fs.stat(file + '.lock'), { code: 'ENOENT' });
    await writeFile(file, '{}');
    assert.equal((await service.upsertProvider(provider)).id, provider.id);
  });

  it('rejects an unsigned executable through Windows trust without running it', {
    skip: process.platform !== 'win32',
  }, async () => {
    const file = path.join(await makeTempDir("h3 untrusted ' file-"), 'unsigned.exe');
    await writeFile(file, bytes);
    await assert.rejects(verifyFreeVideo(file, new AbortController().signal));
  });

  it('validates the pinned shard inventory and invalidates fingerprints after same-size changes', async () => {
    assert.equal(manifest.files.filter((item) => item.path.endsWith('.safetensors')).length, 29);
    const dir = await makeTempDir('h3-weights-');
    const target = path.join(dir, 'model.safetensors');
    await writeFile(target, bytes);
    const stamp = fingerprint(target, artifact);
    await delay(20);
    await writeFile(target, 'abcdefghij');
    assert.notEqual(fingerprint(target, artifact), stamp);
    await writeFile(target, 'short');
    assert.throws(() => fingerprint(target, artifact), /size/);
    await assert.rejects(prepareWeights(dir, dir, false, new AbortController().signal, () => {}, true));
  });

  it('verifies a full miniature manifest on external storage and rejects a stale receipt or extra shard', async t => {
    const dir = await makeTempDir('h3-receipt-');
    const model = await makeTempDir('h3-external-');
    const name = 'FL2VA/transformer/model.safetensors';
    t.mock.property(manifest, 'files', [{ path: name, size: bytes.length, sha256: artifact.sha256 }]);
    const file = path.join(model, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes);
    const signal = new AbortController().signal;
    await prepareWeights(dir, model, false, signal, () => {}, true);
    assert.equal(verifiedWeights(dir, model), true);
    const extra = path.join(model, 'FL2VA/transformer/old.safetensors');
    await writeFile(extra, bytes);
    assert.equal(verifiedWeights(dir, model), false);
    await rm(extra);
    await delay(30);
    await writeFile(file, 'abcdefghij');
    assert.equal(verifiedWeights(dir, model), false);
    await assert.rejects(prepareWeights(dir, model, false, signal, () => {}, true), /Invalid offline weight/);
    assert.equal(verifiedWeights(dir, model), false);
  });

  it('verifies v0.1.2 external model roots and linked cache files without downloading or writing through links', {
    skip: process.platform === 'win32',
  }, async t => {
    const install = await makeTempDir('h3-legacy-');
    const model = await fs.realpath(await makeTempDir('h3-ssd-'));
    const alias = path.join(install, 'models', 'MiniMax-H3');
    await mkdir(path.dirname(alias));
    await fs.symlink(model, alias);
    const name = 'FL2VA/transformer/model.safetensors';
    t.mock.property(manifest, 'files', [{ path: name, size: bytes.length, sha256: artifact.sha256 }]);
    const file = path.join(model, name);
    const blob = path.join(model, 'blob');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(blob, bytes);
    const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected download'); });
    const run = (offline = false) => prepareWeights(install, undefined, false, new AbortController().signal, () => {}, offline);
    await fs.link(blob, file);
    assert.equal(await run(), model);
    assert.equal(verifiedWeights(install, model), true);
    assert.equal(verifiedWeights(install, alias), true);
    await rm(file);
    await fs.symlink(blob, file);
    assert.equal(await run(true), model);
    assert.equal(verifiedWeights(install, model), true);
    await delay(20);
    await writeFile(blob, 'abcdefghij');
    assert.equal(verifiedWeights(install, model), false);
    await assert.rejects(run(), /Invalid/);
    assert.equal(await readFile(blob, 'utf8'), 'abcdefghij');
    await rm(file);
    await fs.link(blob, file);
    await assert.rejects(run(), /Invalid/);
    await rm(file);
    const outside = path.join(install, 'outside');
    await writeFile(outside, bytes);
    await fs.symlink(outside, file);
    await assert.rejects(run(), /Unsafe/);
    await rm(file);
    await fs.link(outside, file + '.part');
    await assert.rejects(run(), /Unsafe/);
    await rm(file + '.part');
    await fs.symlink(outside, file + '.part');
    await assert.rejects(run(), /Unsafe/);
    assert.deepEqual(await readFile(outside), bytes);
    assert.equal(fetch.mock.callCount(), 0);
  });

  it('does not recreate a missing offline mount or follow nested directory links', {
    skip: process.platform === 'win32',
  }, async () => {
    const install = await makeTempDir('h3-missing-');
    const model = path.join(install, 'missing');
    const alias = path.join(install, 'models', 'MiniMax-H3');
    await mkdir(path.dirname(alias));
    await fs.symlink(model, alias);
    const run = () => prepareWeights(install, undefined, false, new AbortController().signal, () => {});
    await assert.rejects(run());
    await assert.rejects(fs.stat(model), { code: 'ENOENT' });
    await mkdir(model);
    await assert.rejects(run(), { code: 'ENOENT' });
    assert.deepEqual(await fs.readdir(model), []);
    await fs.symlink(install, path.join(model, 'FL2VA'));
    await assert.rejects(run(), /Unsafe FL2VA directory/);
  });

  it('serializes setup requests, cancels without registration and uses the active provider store', async t => {
    const home = await makeTempDir('h3 lifecycle-');
    t.mock.method(os, 'homedir', () => home);
    const cfg = path.join(home, 'candidate', 'config.json');
    const providers = new ProviderService(cfg);
    const waitForExit = async () => {
      for (let i = 0; i < 200 && getLocalH3LaunchStatus().running; i++) await delay(25);
      assert.equal(getLocalH3LaunchStatus().running, false);
      return getLocalH3LaunchStatus();
    };
    const { baseUrl } = await startMockServer((_req, res) => res.end('{"devices":[]}'));
    const opts = { port: Number(new URL(baseUrl).port), engine: 'comfyui' as const };
    assert.throws(() => startLocalH3(providers, { port: -1 }), /Invalid/);
    assert.equal(startLocalH3(providers, opts).started, true);
    assert.equal(startLocalH3(providers, opts).alreadyRunning, true);
    assert.equal(cancelLocalH3(), true);
    assert.equal((await waitForExit()).failureReason, 'cancelled');
    await assert.rejects(readFile(cfg), { code: 'ENOENT' });
    const release = await reserveH3('clean', home);
    try {
      startLocalH3(providers, opts);
      assert.match((await waitForExit()).lines.join(' '), /Local H3 is busy/);
      await assert.rejects(readFile(cfg), { code: 'ENOENT' });
    } finally {
      await release();
    }
    const log = getLocalH3LaunchStatus().logPath;
    await fs.truncate(log, 8 * 1024 ** 2);
    startLocalH3(providers, opts);
    const status = await waitForExit();
    assert.equal((await fs.stat(log + '.1')).size, 8 * 1024 ** 2);
    assert.deepEqual(await fs.readdir(path.join(home, '.opentv', 'h3-activity')), []);
    assert.equal(status.exitCode, 0, status.lines.join('\n'));
    assert.equal(status.managed, false);
    const saved = JSON.parse(await readFile(cfg, 'utf8'));
    assert.ok(saved.providers.some((p: ProviderConfig) => p.id === 'local-minimax-h3' && p.baseUrl === baseUrl));
    assert.equal(cancelLocalH3(), false);
  });

  it('tracks only verified FreeVideo launches across setup, explicit stop and sidecar shutdown', async t => {
    const home = await makeTempDir('h3-owned-');
    t.mock.method(os, 'homedir', () => home);
    const handle = await createServer({
      projectsDir: path.join(home, 'projects'), configPath: path.join(home, 'config.json'),
      templatesPath: path.join(home, 'templates.json'), enableWatcher: false, tracking: { spmA: null },
    });
    const dir = path.join(home, '.opentv', 'local-h3');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'FreeVideo.exe'), bytes);
    t.mock.property(freeVideo, 'size', bytes.length);
    t.mock.property(freeVideo, 'sha256', artifact.sha256);
    t.mock.property(process, 'platform', 'win32');
    t.mock.property(process, 'arch', 'x64');
    const network = {
      HTTP_PROXY: 'http://proxy.invalid', https_proxy: 'http://proxy.invalid', ALL_PROXY: 'socks5://proxy.invalid',
      no_proxy: 'localhost', SSL_CERT_FILE: 'company.pem', requests_ca_bundle: 'company.pem',
    };
    t.mock.property(process, 'env', {
      ...process.env, ...network, OPENTV_TOKEN: 'private', NODE_OPTIONS: 'private', ELECTRON_RUN_AS_NODE: '1',
    });
    let engine: ChildProcess | undefined;
    let launches = 0;
    let verified = 0;
    t.mock.method(globalThis, 'fetch', async () => engine ? Response.json({ devices: [] }) : new Response(null, { status: 503 }));
    const spawn = t.mock.method(childProcess, 'spawn', (file: string, _args: string[], options: childProcess.SpawnOptions) => {
      const child = Object.assign(new ChildProcess(), { pid: 100 + launches, stdout: new PassThrough(), stderr: new PassThrough() });
      if (file.endsWith('powershell.exe')) {
        assert.equal(options.windowsHide, true);
        verified++;
        queueMicrotask(() => {
          child.stdout.end(JSON.stringify({ status: 'Valid', certificate: freeVideo.signer }));
          child.emit('exit', 0, null);
          child.emit('close', 0, null);
        });
      } else {
        assert.equal(file, path.join(dir, 'FreeVideo.exe'));
        assert.equal(options.windowsHide, false);
        for (const [key, value] of Object.entries(network)) assert.equal(options.env?.[key], value);
        for (const key of ['OPENTV_TOKEN', 'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE']) assert.equal(options.env?.[key], undefined);
        assert.equal(++launches, verified);
        engine = child;
        queueMicrotask(() => child.emit('spawn'));
      }
      return child;
    });
    const kill = t.mock.method(childProcess, 'execFile', (
      file: string, args: string[], _options: unknown, done: (error: Error | null) => void,
    ) => {
      assert.equal(file, 'taskkill');
      assert.deepEqual(args, ['/pid', String(engine!.pid), '/T', '/F']);
      engine!.emit('exit', 0, null);
      engine = undefined;
      done(null);
    });
    syncBuiltinESMExports();
    const post = (action: string) => handle.app.request('/api/local-h3/' + action, action === 'start'
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"engine":"freevideo"}' }
      : { method: 'POST' });
    try {
      for (const action of ['stop', 'close']) {
        assert.equal((await post('start')).status, 200);
        for (let i = 0; i < 200 && getLocalH3LaunchStatus().running; i++) await delay(25);
        const status = await (await handle.app.request('/api/local-h3/logs')).json();
        assert.equal(status.exitCode, 0, status.lines.join('\n'));
        assert.equal(status.managed, true);
        assert.equal((await (await post('start')).json()).alreadyRunning, true);
        if (action === 'stop') {
          assert.deepEqual(await (await post('stop')).json(), { stopped: true });
          assert.deepEqual(await (await post('stop')).json(), { stopped: false });
        }
      }
    } finally {
      await handle.close();
      spawn.mock.restore();
      kill.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(launches, 2);
    assert.equal(engine, undefined);
    assert.equal(getLocalH3LaunchStatus().managed, false);
  });

  it('accepts empty JSON setup, rejects non-object bodies and guards H3 writes before setup', async t => {
    const root = await makeTempDir('h3-http-');
    t.mock.method(os, 'homedir', () => root);
    const handle = await createServer({
      projectsDir: path.join(root, 'projects'), configPath: path.join(root, 'config.json'),
      templatesPath: path.join(root, 'templates.json'), enableWatcher: false, tracking: { spmA: null },
    });
    const post = (action: string, body: string, headers: Record<string, string> = {}) =>
      handle.app.request('/api/local-h3/' + action, {
        method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body,
      });
    try {
      for (const action of ['start', 'cancel', 'connect']) {
        assert.equal((await post(action, '{}', { origin: 'https://other.example' })).status, 403);
        assert.equal((await post(action, '{}', { 'content-type': 'text/plain' })).status, 415);
      }
      for (const body of ['null', 'false', '[]', '1', '"x"', '{']) {
        assert.equal((await post('start', body)).status, 400);
      }
      // No outbound traffic or real installer, even if the probe wins the race with cancel.
      t.mock.method(globalThis, 'fetch', async () => Response.json({ devices: [] }));
      assert.equal((await post('start', '')).status, 200);
      assert.equal((await post('cancel', '{}')).status, 200);
      for (let i = 0; i < 200 && getLocalH3LaunchStatus().running; i++) await delay(25);
      assert.equal(getLocalH3LaunchStatus().running, false);
    } finally {
      await handle.close();
    }
  });

  it('registers in the test profile and waits for the provider file lock', async () => {
    const home = await makeTempDir('opentv-h3-test-profile-');
    const cfg = path.join(home, '.opentv', 'test', 'config.json');
    await mkdir(cfg + '.lock', { recursive: true });
    const registration = execFileAsync(process.execPath, ['scripts/local-h3/register-h3.mjs'], {
      cwd: REPO_ROOT, env: { ...process.env, HOME: home, USERPROFILE: home, OPENTV_CONFIG_PATH: '', OPENTV_API_ENV: 'test' },
    });
    await delay(400);
    await writeFile(cfg, JSON.stringify({ providers: [{ id: 'other', apiKey: 'preserved' }] }));
    // The registrar is actively probing this directory. A Windows handle can block rmdir.
    await rm(cfg + '.lock', { recursive: true, maxRetries: 5 });
    await registration;
    const { providers } = JSON.parse(await readFile(cfg, 'utf8'));
    assert.equal(providers[0].apiKey, 'preserved');
    assert.equal(providers[1]?.id, 'local-minimax-h3');
    await assert.rejects(readFile(path.join(home, '.opentv', 'config.json')), { code: 'ENOENT' });
  });

  it('OPEND-7356 stops before git, make or registration on low disk or an unusable SDK', {
    skip: process.platform === 'win32' && 'Uses POSIX executable fixtures',
  }, async () => {
    const home = await makeTempDir('opentv-h3-preflight-');
    const preload = path.join(home, 'disk.mjs');
    await writeFile(preload, `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      fs.statfsSync = () => ({ bavail: Number(process.env.FREE_GB), bsize: 1024 ** 3 });
      syncBuiltinESMExports();
      globalThis.fetch = async () => ({ ok: false });
    `);
    for (const [name, body] of Object.entries({
      uname: 'echo Darwin',
      clang: 'exit 1',
      du: 'echo 83886080',
      git: 'touch "$HOME/unexpected"; exit 1',
      make: 'touch "$HOME/unexpected"; exit 1',
      curl: 'exit 1',
    })) {
      await writeFile(path.join(home, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    }
    const run = (freeGb: number, ...args: string[]) =>
      execFileAsync('bash', ['scripts/local-h3/start-h3.sh', '--engine', 'h3c', ...args], {
        cwd: REPO_ROOT, timeout: 10_000,
        env: {
          ...process.env, HOME: home, PATH: `${home}:${process.env.PATH}`, FREE_GB: String(freeGb),
          OPENTV_CONFIG_PATH: path.join(home, 'config.json'), NODE_OPTIONS: `--import="${preload}"`,
        },
      });
    await assert.rejects(run(69.2), { code: 20, stdout: /磁盘空间不足.*69\.2.*135 GB.*--offline-dir/s });
    await assert.rejects(run(150), { code: 21, stdout: /SDK.*Command Line Tools/s });
    const weights = path.join(home, '.opentv', 'local-h3', 'models', 'MiniMax-H3');
    await mkdir(weights, { recursive: true });
    await writeFile(path.join(weights, '.fl2va-complete'), 'ok');
    await writeFile(path.join(weights, 'unrelated.bin'), 'unrelated');
    await assert.rejects(run(65), { code: 20 });
    await addWeightFixture(weights);
    await assert.rejects(run(5), { code: 20 });
    await assert.rejects(readFile(path.join(home, 'unexpected')), { code: 'ENOENT' });
    await assert.rejects(readFile(path.join(home, 'config.json')), { code: 'ENOENT' });
  });

  it('OPEND-7356 retries a checkout at the pinned revision and reports a failed rebuild', {
    skip: process.platform === 'win32' && 'Uses POSIX executable fixtures',
  }, async () => {
    const home = await makeTempDir('opentv-h3-retry-');
    await mkdir(path.join(home, 'h3.c', '.git'), { recursive: true });
    for (const [name, body] of Object.entries({
      clang: 'exit 0',
      git: 'echo "$*" >> "$HOME/calls"; test "$3" != cat-file',
      make: 'echo "$*" >> "$HOME/calls"; exit 2',
    })) {
      await writeFile(path.join(home, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    }
    const setup = ['scripts/local-h3/setup-h3.sh', '--install-dir', home, '--build-only'];
    await assert.rejects(execFileAsync('bash', setup, {
      cwd: REPO_ROOT, timeout: 10_000,
      env: { ...process.env, HOME: home, PATH: `${home}:${process.env.PATH}`, OPENTV_CONFIG_PATH: path.join(home, 'config.json') },
    }), { code: 22, stdout: /编译或启动检查失败/ });
    const calls = await readFile(path.join(home, 'calls'), 'utf8');
    const revision = calls.match(/fetch --depth 1 https:\/\/github\.com\/antirez\/h3\.c\.git ([a-f0-9]{40})\n/)?.[1];
    assert.ok(revision && calls.includes(`checkout --detach ${revision}`));
    assert.match(calls, /-B .* -include h3-compat\.h/);
    assert.doesNotMatch(calls, /pull/);
    await assert.rejects(readFile(path.join(home, 'config.json')), { code: 'ENOENT' });
  });

  it('doctor-h3.mjs --json returns a valid LocalH3DoctorReport', async () => {
    const doctorPath = path.join(REPO_ROOT, 'scripts', 'local-h3', 'doctor-h3.mjs');
    const { stdout } = await execFileAsync(process.execPath, [doctorPath, '--json'], {
      cwd: REPO_ROOT,
      timeout: 10_000,
    });

    const report = JSON.parse(stdout) as LocalH3DoctorReport;
    assert.ok(typeof report.checkedAt === 'string' && report.checkedAt.includes('T'));
    assert.ok(['darwin', 'win32', 'linux'].includes(report.hardware.platform));
    assert.ok(typeof report.hardware.arch === 'string' && report.hardware.arch.length > 0);
    assert.ok(typeof report.hardware.totalRamGb === 'number' && report.hardware.totalRamGb > 0);
    assert.ok(typeof report.hardware.freeDiskGb === 'number' && report.hardware.freeDiskGb >= 0);
    assert.ok(['nvidia', 'apple', 'amd', 'intel', 'unknown'].includes(report.hardware.gpuVendor));
    assert.equal(typeof report.hardware.appleSilicon, 'boolean');

    assert.ok(Array.isArray(report.services) && report.services.length === 6);
    const engines = report.services.map((s) => s.engine).sort();
    assert.deepEqual(engines, ['comfyui', 'freevideo', 'h3-ncnn', 'h3c', 'sglang', 'tela']);

    assert.ok(
      ['freevideo', 'comfyui', 'sglang', 'tela', 'h3c', 'h3-ncnn', 'cloud-fallback'].includes(report.recommendedEngine),
    );
    assert.ok(
      typeof report.recommendationCode === 'string' && report.recommendationCode.length > 0,
      'Expected doctor-h3.mjs to emit structured recommendationCode',
    );
    assert.equal(typeof report.canRunLocally, 'boolean');
    assert.ok(report.summary.length > 10);
    assert.ok(report.setupCommand.includes('opentv_local_h3_status'));
    assert.ok(report.cnSetupCommand.includes('cn'));
    assert.ok(report.startCommand.includes('opentv_local_h3_status'));

    // Also verify runLocalH3Doctor wrapper
    clearLocalH3DoctorCache();
    const viaModule = await runLocalH3Doctor(REPO_ROOT, { refresh: true });
    assert.equal(viaModule.hardware.platform, report.hardware.platform);
    assert.equal(viaModule.services.length, 6);
  });

  it('doctor-h3.mjs does not report h3c as running while transformer shards are still downloading', async () => {
    const fakeInstallDir = await makeTempDir('opentv-h3c-partial-');
    const h3BinDir = path.join(fakeInstallDir, 'h3.c');
    const transformerDir = path.join(fakeInstallDir, 'models', 'MiniMax-H3', 'FL2VA', 'transformer');
    await mkdir(h3BinDir, { recursive: true });
    await mkdir(transformerDir, { recursive: true });

    const fakeH3Bin = path.join(h3BinDir, process.platform === 'win32' ? 'h3.exe' : 'h3');
    await writeFile(fakeH3Bin, '#!/bin/sh\nexit 0\n', 'utf8');
    await chmod(fakeH3Bin, 0o755);
    await writeFile(path.join(transformerDir, 'config.json'), '{}', 'utf8');
    await writeFile(path.join(transformerDir, 'model-00001-of-00013.safetensors'), 'partial-1', 'utf8');
    await writeFile(path.join(transformerDir, 'model-00002-of-00013.safetensors.incomplete'), 'wip', 'utf8');

    const doctorPath = path.join(REPO_ROOT, 'scripts', 'local-h3', 'doctor-h3.mjs');
    const partialOut = await execFileAsync(
      process.execPath,
      [doctorPath, '--json', '--install-dir', fakeInstallDir],
      { cwd: REPO_ROOT, timeout: 10_000 },
    );
    const partialReport = JSON.parse(partialOut.stdout) as LocalH3DoctorReport;
    const partialH3c = partialReport.services.find((s) => s.engine === 'h3c');
    assert.equal(partialH3c?.installed, true);
    assert.equal(partialH3c?.running, false, 'partial sharded download must NOT report h3c as running');

    await rm(path.join(transformerDir, 'model-00002-of-00013.safetensors.incomplete'));
    await writeFile(path.join(fakeInstallDir, 'models', 'MiniMax-H3', '.fl2va-complete'), 'ok\n', 'utf8');
    const stale = await execFileAsync(process.execPath, [doctorPath, '--json', '--install-dir', fakeInstallDir]);
    assert.equal(JSON.parse(stale.stdout).services.find((service: { engine: string }) => service.engine === 'h3c').running, false);
    await rm(path.join(transformerDir, 'model-00001-of-00013.safetensors'));
    await addWeightFixture(path.join(fakeInstallDir, 'models', 'MiniMax-H3'));
    const readyOut = await execFileAsync(
      process.execPath,
      [doctorPath, '--json', '--install-dir', fakeInstallDir],
      { cwd: REPO_ROOT, timeout: 10_000 },
    );
    const readyReport = JSON.parse(readyOut.stdout) as LocalH3DoctorReport;
    const readyH3c = readyReport.services.find((s) => s.engine === 'h3c');
    assert.equal(readyH3c?.running, false, 'non-empty but truncated single files are not verified weights');
  });

  it('register-h3.mjs upserts local-minimax-h3 while preserving existing providers, API keys, and customAgents', async () => {
    const tmp = await makeTempDir('opentv-reg-h3-');
    const cfgPath = path.join(tmp, 'config.json');
    const registerPath = path.join(REPO_ROOT, 'scripts', 'local-h3', 'register-h3.mjs');

    const initialConfig = {
      providers: [
        {
          id: 'atlascloud',
          kind: 'atlascloud',
          name: 'AtlasCloud',
          enabled: true,
          baseUrl: 'https://api.atlascloud.ai',
          apiKey: 'secret-atlas-key-123',
        },
        {
          id: 'fal',
          kind: 'fal',
          name: 'fal.ai',
          enabled: true,
          apiKey: 'secret-fal-key-456',
        },
      ],
      customAgents: [
        {
          id: 'my-agent',
          label: 'My Custom Agent',
          bin: '/usr/local/bin/my-agent',
        },
      ],
      extraFlag: 'preserve-me',
    };
    await writeFile(cfgPath, JSON.stringify(initialConfig, null, 2), 'utf8');

    // First registration (freevideo)
    await execFileAsync(process.execPath, [
      registerPath,
      '--config',
      cfgPath,
      '--base-url',
      'http://127.0.0.1:8188',
      '--engine',
      'freevideo',
    ]);

    const afterFirst = JSON.parse(await readFile(cfgPath, 'utf8')) as {
      providers: ProviderConfig[];
      customAgents: Array<{ id: string; bin: string }>;
      extraFlag: string;
    };

    assert.equal(afterFirst.extraFlag, 'preserve-me');
    assert.equal(afterFirst.customAgents.length, 1);
    assert.equal(afterFirst.customAgents[0].id, 'my-agent');
    assert.equal(afterFirst.providers.length, 3);

    const atlas = afterFirst.providers.find((p) => p.id === 'atlascloud');
    const fal = afterFirst.providers.find((p) => p.id === 'fal');
    const localH3 = afterFirst.providers.find((p) => p.id === 'local-minimax-h3');

    assert.equal(atlas?.apiKey, 'secret-atlas-key-123');
    assert.equal(fal?.apiKey, 'secret-fal-key-456');
    assert.ok(localH3);
    assert.equal(localH3.kind, 'local-video');
    assert.equal(localH3.name, 'Local MiniMax H3 (Free)');
    assert.equal(localH3.enabled, true);
    assert.equal(localH3.baseUrl, 'http://127.0.0.1:8188');
    assert.equal(localH3.notes, 'engine=freevideo');

    // Second registration (idempotent upsert switching to h3c with extra flags)
    await execFileAsync(process.execPath, [
      registerPath,
      '--config',
      cfgPath,
      '--base-url',
      'h3c:///tmp/models/MiniMax-H3',
      '--engine',
      'h3c',
      '--h3c-bin',
      '/tmp/h3.c/h3',
      '--h3c-model-dir',
      '/tmp/models/MiniMax-H3',
    ]);

    const afterSecond = JSON.parse(await readFile(cfgPath, 'utf8')) as {
      providers: ProviderConfig[];
    };
    assert.equal(afterSecond.providers.length, 3);
    const updated = afterSecond.providers.find((p) => p.id === 'local-minimax-h3');
    assert.equal(updated?.baseUrl, 'h3c:///tmp/models/MiniMax-H3');
    assert.equal(updated?.defaultImageModel, undefined);
    assert.ok(updated?.notes?.includes('engine=h3c'));
    assert.ok(updated?.notes?.includes('h3cBin=/tmp/h3.c/h3'));
    assert.ok(updated?.notes?.includes('h3cModelDir=/tmp/models/MiniMax-H3'));
  });

  it('listLocalVideoModels returns $0 local MiniMax H3 models and detectLocalVideoEngine classifies engines', () => {
    const provider: ProviderConfig = {
      id: 'local-minimax-h3',
      kind: 'local-video',
      name: 'Local MiniMax H3 (Free)',
      enabled: true,
      baseUrl: 'http://127.0.0.1:8188',
      notes: 'engine=freevideo',
    };

    const models = listLocalVideoModels(provider);
    assert.equal(models.length, 3);
    for (const m of models) {
      assert.equal(m.priceUsd, 0);
      assert.equal(m.priceLabel, 'Local · Free');
      assert.equal(m.costTier, 'budget-10x');
      assert.equal(m.providerKind, 'local-video');
    }

    const fl2va = models.find((m) => m.id === 'local/minimax-h3-fl2va');
    const ref2va = models.find((m) => m.id === 'local/minimax-h3-ref2va');
    const img = models.find((m) => m.id === 'local/minimax-h3-image');
    assert.ok(fl2va?.supportsAudioOutput && fl2va?.supportsFirstLastFrame);
    assert.ok(fl2va?.aliases?.includes('local-h3'));
    assert.ok(ref2va?.supportsReferenceImages && ref2va?.supportsAudioOutput);
    assert.equal(img?.modality, 'image');

    assert.equal(detectLocalVideoEngine({ baseUrl: 'http://127.0.0.1:8188', notes: 'engine=freevideo' }), 'freevideo');
    assert.equal(detectLocalVideoEngine({ baseUrl: 'http://127.0.0.1:8188', notes: 'engine=comfyui' }), 'comfyui');
    assert.equal(detectLocalVideoEngine({ baseUrl: 'http://127.0.0.1:30000' }), 'sglang');
    assert.equal(detectLocalVideoEngine({ baseUrl: 'h3c:///models/h3' }), 'h3c');
  });

  it('Completes ComfyUI/FreeVideo full round-trip (/system_stats + /upload/image + /prompt + /history + /view)', async () => {
    let uploadCount = 0;
    let historyCalls = 0;
    let submittedWorkflow: Record<string, unknown> | null = null;

    const { baseUrl } = await startMockServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');

      if (req.method === 'GET' && url.pathname === '/system_stats') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            system: { comfyui_version: '0.3.20-freevideo' },
            devices: [{ name: 'Mock NVIDIA RTX 4090' }],
          }),
        );
        return;
      }

      if (req.method === 'GET' && url.pathname === '/object_info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            LoadImage: { input: { required: {} } },
            FreeVideoMiniMaxH3: { input: { required: {} } },
            SaveVideo: { input: { required: {} } },
          }),
        );
        return;
      }

      if (req.method === 'POST' && url.pathname === '/upload/image') {
        uploadCount++;
        req.resume();
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ name: `uploaded_${uploadCount}.png`, subfolder: '' }));
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/prompt') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            prompt: Record<string, unknown>;
          };
          submittedWorkflow = parsed.prompt;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ prompt_id: 'mock-prompt-42' }));
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/history/mock-prompt-42') {
        historyCalls++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (historyCalls === 1) {
          res.end(JSON.stringify({}));
          return;
        }
        res.end(
          JSON.stringify({
            'mock-prompt-42': {
              status: { status_str: 'success', completed: true },
              outputs: {
                '4': {
                  gifs: [
                    {
                      filename: 'opentv_h3_0001.mp4',
                      subfolder: '',
                      type: 'output',
                      format: 'video/h264-mp4',
                    },
                  ],
                },
              },
            },
          }),
        );
        return;
      }

      if (req.method === 'GET' && url.pathname === '/view') {
        assert.equal(url.searchParams.get('filename'), 'opentv_h3_0001.mp4');
        res.writeHead(200, { 'Content-Type': 'video/mp4' });
        res.end(SYNTHETIC_MP4);
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    const provider: ProviderConfig = {
      id: 'local-minimax-h3',
      kind: 'local-video',
      name: 'Local MiniMax H3 (Free)',
      enabled: true,
      baseUrl,
      notes: 'engine=freevideo',
    };

    const testRes = await testLocalVideoConnection(provider);
    assert.equal(testRes.ok, true);
    assert.ok(testRes.message.includes('FreeVideo'));
    assert.equal(testRes.modelCount, 3);

    const progressMsgs: string[] = [];
    const genRes = await generateLocalVideo({
      baseUrl,
      notes: 'engine=freevideo',
      model: 'local/minimax-h3-fl2va',
      prompt: 'Neon rain alley, heroine turns toward camera',
      image: SYNTHETIC_PNG,
      lastImage: SYNTHETIC_PNG,
      duration: 5,
      aspectRatio: '16:9',
      resolution: '720p',
      seed: 12345,
      onProgress: (msg) => {
        progressMsgs.push(msg);
      },
    });

    assert.equal(uploadCount, 2);
    assert.ok(historyCalls >= 2);
    assert.ok(submittedWorkflow !== null);
    assert.equal(genRes.predictionId, 'mock-prompt-42');
    assert.equal(genRes.outputs.length, 1);
    assert.equal(genRes.outputs[0].mimeType, 'video/mp4');
    assert.deepEqual(genRes.outputs[0].buffer, SYNTHETIC_MP4);
    assert.ok(progressMsgs.length >= 2);
  });

  it('Completes SGLang /v1/videos async polling round-trip', async () => {
    let pollCount = 0;

    const { baseUrl } = await startMockServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');

      if (req.method === 'GET' && url.pathname === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'minimax-h3' }] }));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/v1/videos') {
        req.resume();
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 'sgl-job-99', status: 'queued' }));
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/v1/videos/sgl-job-99') {
        pollCount++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (pollCount < 2) {
          res.end(JSON.stringify({ id: 'sgl-job-99', status: 'in_progress' }));
        } else {
          res.end(
            JSON.stringify({
              id: 'sgl-job-99',
              status: 'completed',
              video_url: '/files/sgl-job-99.mp4',
            }),
          );
        }
        return;
      }

      if (req.method === 'GET' && url.pathname === '/files/sgl-job-99.mp4') {
        res.writeHead(200, { 'Content-Type': 'video/mp4' });
        res.end(VALID_MP4_BUFFER);
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    const provider: ProviderConfig = {
      id: 'local-minimax-h3',
      kind: 'local-video',
      name: 'Local MiniMax H3 (SGLang)',
      enabled: true,
      baseUrl,
      notes: 'engine=sglang',
    };

    const testRes = await testLocalVideoConnection(provider);
    assert.equal(testRes.ok, true);
    assert.ok(testRes.message.includes('SGLang'));

    const genRes = await generateLocalVideo({
      baseUrl,
      notes: 'engine=sglang',
      model: 'local/minimax-h3-fl2va',
      prompt: 'Drone shot over misty mountains at sunrise',
      duration: 4,
      resolution: '720p',
      aspectRatio: '16:9',
    });

    assert.ok(pollCount >= 2);
    assert.equal(genRes.predictionId, 'sgl-job-99');
    assert.equal(genRes.outputs.length, 1);
    assert.equal(genRes.outputs[0].mimeType, 'video/mp4');
    assert.deepEqual(genRes.outputs[0].buffer, VALID_MP4_BUFFER);
  });

  it('only trusts an intact v0.1.2 custom --install-dir when the bundled helper is present', {
    skip: !process.getuid,
  }, async t => {
    const root = await makeTempDir('h3 custom-');
    const cli = path.join(root, 'h3.c');
    const bin = path.join(cli, 'h3');
    await mkdir(cli);
    await mkdir(path.join(root, 'models', 'MiniMax-H3'), { recursive: true });
    await writeFile(path.join(root, 'models', 'MiniMax-H3', 'fixture.safetensors'), 'weights');
    await writeFile(bin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    t.mock.property(process, 'platform', 'darwin');
    const exists = syncFs.existsSync;
    const probe = t.mock.method(syncFs, 'existsSync', (file: string) => file === bundledH3 || exists(file));
    syncBuiltinESMExports();
    t.after(() => { probe.mock.restore(); syncBuiltinESMExports(); });

    const connects = async (install = root) => {
      const model = path.join(install, 'models', 'MiniMax-H3');
      return (await testLocalVideoConnection({
        id: 'local-minimax-h3', kind: 'local-video', name: 'H3', enabled: true, baseUrl: 'h3c://' + model,
        notes: `engine=h3c; h3cBin=${path.join(install, 'h3.c', 'h3')}; h3cModelDir=${model}`,
      })).ok;
    };
    assert.equal(await connects(), true);
    await t.test('rejects a symlinked install root', async () => {
      const alias = path.join(await makeTempDir('h3-alias-'), 'install');
      await fs.symlink(root, alias);
      assert.equal(await connects(alias), false);
    });
    for (const [name, file] of Object.entries({ root, cli, bin })) {
      await t.test('rejects world-writable ' + name, async sub => {
        const { mode } = await fs.lstat(file);
        await chmod(file, mode | 0o002);
        sub.after(() => chmod(file, mode));
        assert.equal(await connects(), false);
      });
      await t.test('rejects foreign-owned ' + name, async sub => {
        const original = syncFs.lstatSync;
        const stat = sub.mock.method(syncFs, 'lstatSync', (target: string, options: syncFs.StatSyncOptions) => {
          const info = original(target, options);
          if (target === file && info) info.uid = process.getuid!() + 1;
          return info;
        });
        syncBuiltinESMExports();
        sub.after(() => { stat.mock.restore(); syncBuiltinESMExports(); });
        assert.equal(await connects(), false);
      });
    }
    assert.equal(await connects(), true);
    await t.test('rejects a dangling receipt symlink', async () => {
      await fs.symlink('missing', path.join(root, 'verified-fl2va.json'));
      assert.equal(await connects(), false);
    });
  });

  it('Completes h3.c CLI adapter round-trip using a mock executable', {
    skip: process.platform === 'win32' && 'Uses POSIX executable fixtures',
  }, async t => {
    const tmp = await makeTempDir('opentv-h3c-mock-');
    t.mock.method(os, 'homedir', () => tmp);
    const install = path.join(tmp, '.opentv', 'local-h3');
    const mockModelDir = path.join(install, 'models', 'MiniMax-H3');
    const mockBin = path.join(install, 'h3.c', 'h3');
    await mkdir(mockModelDir, { recursive: true });
    await mkdir(path.dirname(mockBin));
    // A signed desktop bundle is now present alongside a registered v0.1.2 install.
    t.mock.property(process, 'platform', 'darwin');
    const exists = syncFs.existsSync;
    const probe = t.mock.method(syncFs, 'existsSync', (file: string) => file === bundledH3 || exists(file));
    syncBuiltinESMExports();
    t.after(() => { probe.mock.restore(); syncBuiltinESMExports(); });

    await writeFile(
      mockBin,
      [
        '#!/usr/bin/env node',
        'import { writeFileSync, realpathSync } from "node:fs";',
        'import path from "node:path";',
        'const args = process.argv.slice(2);',
        'if (args.includes("--help")) { console.log("mock h3.c usage"); process.exit(0); }',
        'if (realpathSync(process.cwd()) !== realpathSync(path.dirname(process.argv[1]))) {',
        '  console.error("wrong cwd:", process.cwd());',
        '  process.exit(3);',
        '}',
        'if (args.includes("--info")) process.exit(args.includes("-d") ? 0 : 1);',
        'const w = Number(args[args.indexOf("--width") + 1]);',
        'const h = Number(args[args.indexOf("--height") + 1]);',
        'if (!Number.isFinite(w) || !Number.isFinite(h) || w % 32 !== 0 || h % 32 !== 0 || w * h > 768 * 1344) {',
        '  console.error("invalid h3.c dimensions:", w, h);',
        '  process.exit(4);',
        '}',
        'const outIdx = args.indexOf("-o");',
        'if (outIdx < 0 || !args[outIdx + 1]) process.exit(2);',
        `writeFileSync(args[outIdx + 1], Buffer.from(${JSON.stringify([...SYNTHETIC_MP4])}));`,
        'console.error("step 1/1 done");',
      ].join('\n'),
      'utf8',
    );
    await chmod(mockBin, 0o755);

    const provider: ProviderConfig = {
      id: 'local-minimax-h3',
      kind: 'local-video',
      name: 'Local MiniMax H3 (h3.c)',
      enabled: true,
      baseUrl: `h3c://${mockModelDir}`,
      notes: `engine=h3c; h3cBin=${mockBin}; h3cModelDir=${mockModelDir}`,
    };

    assert.equal((await testLocalVideoConnection({ ...provider, notes: 'engine=h3c' })).ok, false);
    assert.equal((await testLocalVideoConnection(provider)).ok, false, 'empty weights directory');
    await writeFile(path.join(mockModelDir, 'fixture.safetensors'), 'weights');
    const connRes = await testLocalVideoConnection(provider);
    assert.equal(connRes.ok, true);
    assert.ok(connRes.message.includes('h3.c'));

    for (const resolution of ['480p', '720p', '1080p']) {
      const genRes = await generateLocalVideo({
        baseUrl: provider.baseUrl,
        notes: provider.notes,
        model: 'local/minimax-h3-fl2va',
        prompt: 'A glowing paper lantern drifting over a quiet lake',
        image: SYNTHETIC_PNG,
        duration: 2,
        aspectRatio: '16:9',
        resolution,
      });

      assert.equal(genRes.outputs.length, 1);
      assert.equal(genRes.outputs[0].mimeType, 'video/mp4');
      assert.deepEqual(genRes.outputs[0].buffer, SYNTHETIC_MP4);
    }
    await writeFile(mockBin, [
      '#!/usr/bin/env node',
      'const fs = require("node:fs");',
      'const args = process.argv.slice(2);',
      'if (args.includes("--info")) process.exit(0);',
      'const outIdx = args.indexOf("-o");',
      'if (outIdx >= 0 && args[outIdx + 1]) fs.writeFileSync(args[outIdx + 1], "");',
    ].join('\n'));
    await assert.rejects(
      generateLocalVideo({ ...provider, model: 'local/minimax-h3-fl2va', prompt: 'empty' }),
      error => error instanceof Error && (error as Error & { code?: string }).code === 'LOCAL_OUTPUT_INVALID' &&
        localDiagnostics('h3c', error, true).local_failure_source === 'output',
    );
    await writeFile(path.join(install, 'verified-fl2va.json'), '{}');
    assert.equal((await testLocalVideoConnection(provider)).ok, false, 'a stale receipt must not enable legacy fallback');
  });

  it('detects, recommends, validates, and generates video via h3-ncnn-vulkan CLI (low-VRAM BF16 Vulkan)', {
    skip: process.platform === 'win32',
  }, async t => {
    // 1. Engine detection & dimension / CLI arg builders
    assert.equal(detectLocalVideoEngine({ baseUrl: 'h3ncnn:///tmp/models/h3' }), 'h3-ncnn');
    assert.equal(detectLocalVideoEngine({ notes: 'engine=h3-ncnn; h3ncnnBin=/usr/local/bin/h3-ncnn-vulkan' }), 'h3-ncnn');
    assert.deepEqual(computeH3NcnnDimensions('16:9', '480p'), { width: 864, height: 480 });
    assert.deepEqual(computeH3NcnnDimensions('9:16', '480p'), { width: 480, height: 864 });
    assert.deepEqual(computeH3NcnnDimensions('16:9', '360p'), { width: 640, height: 352 });
    assert.deepEqual(computeH3NcnnDimensions('16:9', '720p'), { width: 1312, height: 736 });

    const fl2vaArgs = buildH3NcnnArgs({
      modelDir: '/models/h3',
      workflow: 'fl2va',
      prompt: 'rainy street',
      width: 832,
      height: 480,
      frames: 124,
      outputPath: '/tmp/out.webm',
      firstImagePath: '/tmp/first.png',
      lastImagePath: '/tmp/last.png',
      loras: ['/models/pi_h3_4step.safetensors'],
      roughMode: 2,
      steps: 4,
      ramBudgetMib: 4096,
      vramBudgetMib: 6144,
    });
    assert.ok(fl2vaArgs.includes('-t') && fl2vaArgs[fl2vaArgs.indexOf('-t') + 1] === 'fl2va');
    assert.ok(fl2vaArgs.includes('-i') && fl2vaArgs[fl2vaArgs.indexOf('-i') + 1] === '/tmp/first.png');
    assert.ok(fl2vaArgs.includes('--last-image') && fl2vaArgs[fl2vaArgs.indexOf('--last-image') + 1] === '/tmp/last.png');
    assert.ok(fl2vaArgs.includes('--lora') && fl2vaArgs[fl2vaArgs.indexOf('--lora') + 1] === '/models/pi_h3_4step.safetensors');
    assert.ok(fl2vaArgs.includes('--rough-mode') && fl2vaArgs[fl2vaArgs.indexOf('--rough-mode') + 1] === '2');
    assert.ok(fl2vaArgs.includes('-l') && fl2vaArgs[fl2vaArgs.indexOf('-l') + 1] === '4');
    assert.ok(fl2vaArgs.includes('--ram-budget') && fl2vaArgs[fl2vaArgs.indexOf('--ram-budget') + 1] === '4096');
    assert.ok(fl2vaArgs.includes('--vram-budget') && fl2vaArgs[fl2vaArgs.indexOf('--vram-budget') + 1] === '6144');

    // 2. Mock h3-ncnn-vulkan binary + model folder fixture
    const dir = await makeTempDir('h3-ncnn-mock-');
    t.mock.method(os, 'homedir', () => dir);
    const mockBin = path.join(dir, 'h3-ncnn', 'h3-ncnn-vulkan');
    const mockModelDir = path.join(dir, 'models', 'h3-ncnn', 'h3');
    await mkdir(path.dirname(mockBin), { recursive: true });
    for (const rel of [
      'processor/vocab.txt',
      'vae/decoder.ncnn.param',
      'vae/decoder.ncnn.bin',
      'audio_vae/decoder.ncnn.param',
      'audio_vae/decoder.ncnn.bin',
      'transformer/fl2va/transformer-core.ncnn.param',
      'transformer/fl2va/transformer-core.ncnn.bin',
    ]) {
      const full = path.join(mockModelDir, rel);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, 'fixture');
    }
    assert.equal(hasH3NcnnWeights(mockModelDir), true);

    const SYNTHETIC_WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]);
    await writeFile(
      mockBin,
      [
        '#!/usr/bin/env node',
        'import { writeFileSync } from "node:fs";',
        'const args = process.argv.slice(2);',
        'if (args.includes("-h")) { console.error("Usage: h3-ncnn-vulkan [options]"); process.exit(0); }',
        'const outIdx = args.indexOf("-o");',
        'const sizeVal = args[args.indexOf("-s") + 1] || "";',
        'const [w, h] = sizeVal.split(",").map(Number);',
        'if (!Number.isFinite(w) || !Number.isFinite(h) || w % 32 !== 0 || h % 32 !== 0) process.exit(4);',
        'if (!process.env.H3_WEIGHT_TMPDIR) process.exit(5);',
        'if (outIdx < 0 || !args[outIdx + 1]) process.exit(2);',
        `writeFileSync(args[outIdx + 1], Buffer.from(${JSON.stringify([...SYNTHETIC_WEBM])}));`,
        'console.error("[mvk-info] noisy startup line");',
        'console.error("dit step 1/4");',
      ].join('\n'),
      'utf8',
    );
    await chmod(mockBin, 0o755);

    const provider: ProviderConfig = {
      id: 'local-minimax-h3',
      kind: 'local-video',
      name: 'Local MiniMax H3 (Vulkan)',
      enabled: true,
      baseUrl: `h3ncnn://${mockModelDir}`,
      notes: `engine=h3-ncnn; h3ncnnBin=${mockBin}; h3ncnnModelDir=${mockModelDir}; h3ncnnRoughMode=2; h3ncnnSteps=4`,
    };

    const models = listLocalVideoModels(provider);
    assert.equal(models[0].defaultParams?.resolution, '480p');
    assert.ok(models[0].description?.includes('h3-ncnn-vulkan'));
    const vocab = path.join(mockModelDir, 'processor/vocab.txt');
    await writeFile(vocab, '');
    assert.equal((await testLocalVideoConnection(provider)).ok, false, 'zero-byte required file');
    await writeFile(vocab, 'fixture');

    const connRes = await testLocalVideoConnection(provider);
    assert.equal(connRes.ok, true);
    assert.deepEqual(models.map(m => m.id), ['local/minimax-h3-fl2va', 'local/minimax-h3-ref2va']);
    assert.equal(connRes.modelCount, 2);

    const progressLines: string[] = [];
    const genRes = await generateLocalVideo({
      baseUrl: provider.baseUrl,
      notes: provider.notes,
      model: 'local/minimax-h3-fl2va',
      prompt: 'A ceramic teapot rotating slowly on a wooden table',
      image: SYNTHETIC_PNG,
      lastImage: SYNTHETIC_PNG,
      duration: 3,
      aspectRatio: '16:9',
      resolution: '480p',
      onProgress: (msg) => {
        progressLines.push(msg);
      },
    });
    assert.equal(genRes.outputs.length, 1);
    assert.equal(genRes.outputs[0].mimeType, 'video/webm');
    assert.deepEqual(genRes.outputs[0].buffer, SYNTHETIC_WEBM);
    assert.ok(progressLines.some((line) => line.includes('dit step 1/4')));
    assert.ok(!progressLines.some((line) => line.includes('[mvk-info]')));

    const mockReport = {
      services: [{ engine: 'h3-ncnn', running: true, installed: true, binaryPath: mockBin, endpoint: `h3ncnn://${mockModelDir}` }],
    } as LocalH3DoctorReport;
    assert.equal(await verifyLocalH3Engine(mockReport, 'h3-ncnn'), true);

    // 3. Doctor recommends h3-ncnn on low-VRAM NVIDIA (RTX 2060 6GB SM 7.5) and detects installed h3-ncnn
    const preload = path.join(dir, 'lowvram.mjs');
    await writeFile(
      preload,
      `
        import os from 'node:os';
        import child from 'node:child_process';
        import { syncBuiltinESMExports } from 'node:module';
        os.platform = () => 'linux';
        os.arch = () => 'x64';
        os.totalmem = () => 8 * 1024 ** 3;
        child.execFileSync = (cmd) => cmd === 'nvidia-smi' ? 'NVIDIA GeForce RTX 2060, 6144, 7.5\\n' : '';
        syncBuiltinESMExports();
        globalThis.fetch = async () => ({ ok: false });
      `,
    );
    const { stdout } = await execFileAsync(
      process.execPath,
      ['--import', pathToFileURL(preload).href, path.join(REPO_ROOT, 'scripts/local-h3/doctor-h3.mjs'), '--json', '--install-dir', dir],
    );
    const doctorReport = JSON.parse(stdout) as LocalH3DoctorReport;
    assert.equal(doctorReport.canRunLocally, true);
    assert.equal(doctorReport.recommendedEngine, 'h3-ncnn');
    assert.equal(doctorReport.recommendationCode, 'vulkan_h3ncnn_ready');
    assert.equal(doctorReport.activeEngine, 'h3-ncnn');
    assert.equal(doctorReport.activeEndpoint, `h3ncnn://${mockModelDir}`);
  });

  it('downloads and verifies h3-ncnn-vulkan BF16 weights with mirror fallback and disk space preflight', async t => {
    assert.equal(h3NcnnManifest.files.length, 23);
    const dir = await makeTempDir('h3-ncnn-dl-');
    const name = 'h3/processor/vocab.txt';
    t.mock.property(h3NcnnManifest, 'files', [{ path: name, size: bytes.length, sha256: artifact.sha256 }]);
    let available = 1024 ** 3 + bytes.length - 1;
    const disk = t.mock.method(fs, 'statfs', async () => ({ bavail: available, bsize: 1 }));
    syncBuiltinESMExports();
    t.after(() => { disk.mock.restore(); syncBuiltinESMExports(); });

    const hostsHit: string[] = [];
    const progressValues: number[] = [];
    t.mock.method(globalThis, 'fetch', async (url: URL) => {
      hostsHit.push(url.hostname);
      if (url.hostname === 'hf-mirror.com') return new Response(null, { status: 503 });
      return new Response(bytes);
    });

    const run = () => prepareH3NcnnWeights(dir, dir, true, new AbortController().signal, (n) => progressValues.push(n));
    await assert.rejects(run(), { code: 'ENOSPC' });
    assert.deepEqual(hostsHit, []);

    available++;
    const modelDir = await run();
    assert.equal(path.basename(modelDir), 'h3');
    assert.deepEqual(hostsHit, ['hf-mirror.com', 'huggingface.co']);
    assert.deepEqual(await readFile(path.join(dir, name)), bytes);
    assert.ok(progressValues.at(-1) === bytes.length);
  });
});
