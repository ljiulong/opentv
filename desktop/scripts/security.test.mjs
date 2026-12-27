import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createPackage } from '@electron/asar';
import { flipFuses, FuseV1Options, FuseVersion, getCurrentFuseWire } from '@electron/fuses';
import { NtExecutable, NtExecutableResource } from 'resedit';
import { readAsarHeader } from 'app-builder-lib/out/asar/asar.js';
import { parsePlistFile, savePlistFile } from 'app-builder-lib/out/util/plist.js';
import { rendererPolicy } from '../../server/renderer-policy.ts';
import { guardNavigation, secureWindow } from '../src/window-security.ts';
import { attachSecretBridge } from '../src/secret-bridge.ts';
import { closePackagedApp } from '../e2e/close.mjs';
import security from './security.cjs';

test('pre-sign fuses keep RunAsNode, leave newer options untouched and detect drift', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'opentv-fuses-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const binary = join(dir, 'opentv');
  await writeFile(binary, 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX\x01\x09101100011');
  await security.harden(binary, 'linux');
  const wire = await getCurrentFuseWire(binary);
  assert.equal(Object.values(wire).slice(0, 9).map(n => String.fromCharCode(n)).join(''), '100011001');
  await flipFuses(binary, { version: FuseVersion.V1, [FuseV1Options.EnableNodeCliInspectArguments]: true });
  await assert.rejects(security.verify(binary, 'linux'), /EnableNodeCliInspectArguments/);
});

const sentinel = 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX\x01\x09101100011';

// A minimal unsigned-or-signed app bundle with the Electron framework layout.
async function macFixture(dir, writeBinary) {
  const app = join(dir, 'Test.app');
  const resources = join(app, 'Contents', 'Resources');
  const input = join(dir, 'input');
  const framework = join(app, 'Contents', 'Frameworks', 'Electron Framework.framework');
  const version = join(framework, 'Versions', 'A');
  await mkdir(resources, { recursive: true });
  await mkdir(input, { recursive: true });
  await mkdir(join(version, 'Helpers'), { recursive: true });
  await mkdir(join(version, 'Resources'));
  await writeFile(join(input, 'main.js'), 'main');
  await createPackage(input, join(resources, 'app.asar'));
  const { header } = await readAsarHeader(join(resources, 'app.asar'));
  const hash = createHash('sha256').update(header).digest('hex');
  await savePlistFile(join(app, 'Contents', 'Info.plist'), {
    NSCameraUsageDescription: 'unused', NSAppleEventsUsageDescription: 'unused', NSMicrophoneUsageDescription: 'voice', NSScreenCaptureUsageDescription: 'screen',
    ElectronAsarIntegrity: { 'Resources/app.asar': { algorithm: 'SHA256', hash } },
  });
  await savePlistFile(join(version, 'Resources', 'Info.plist'), {
    CFBundleIdentifier: 'com.github.Electron.framework', CFBundleExecutable: 'Electron Framework', CFBundlePackageType: 'FMWK',
  });
  await writeBinary(join(version, 'Electron Framework'), join(version, 'Helpers', 'chrome_crashpad_handler'));
  await symlink('A', join(framework, 'Versions', 'Current'));
  for (const name of ['Electron Framework', 'Helpers', 'Resources']) {
    await symlink(join('Versions', 'Current', name), join(framework, name));
  }
  return { app, framework };
}

test('macOS hardening only repairs an ad-hoc framework signature that already existed', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'opentv-adhoc-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const signed of [false, true]) {
    const { app, framework } = await macFixture(join(dir, String(signed)),
      (binary, helper) => Promise.all([writeFile(binary, sentinel), writeFile(helper, 'helper')]));
    const calls = [];
    await security.harden(app, 'darwin', (command, args) => {
      calls.push([command, ...args]);
      if (args[0] === '--display' && !signed) throw new Error('code object is not signed at all');
    });
    assert.deepEqual(calls, [['codesign', '--display', framework],
      ...signed ? [['codesign', '--force', '--sign', '-', framework]] : []]);
    await security.verify(app, 'darwin');
    const plist = await parsePlistFile(join(app, 'Contents', 'Info.plist'));
    for (const key of ['NSCameraUsageDescription', 'NSAppleEventsUsageDescription']) assert.equal(key in plist, false, key);
    assert.equal(plist.NSMicrophoneUsageDescription, 'voice');
    assert.equal(plist.NSScreenCaptureUsageDescription, 'screen');
  }
});

test('real x64 and arm64 Electron framework layouts harden with codesign', {
  skip: process.platform !== 'darwin' && 'requires macOS codesign',
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'opentv-codesign-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, 'fuse.c');
  await writeFile(source, `__attribute__((used)) const char fuses[] = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX\\001\\011" "101100011";\nint main(void) { return 0; }\n`);
  // Official Electron x64 builds ship unsigned; arm64 builds are linker-signed ad-hoc.
  for (const arch of ['x86_64', 'arm64']) {
    const { app, framework } = await macFixture(join(dir, arch), async (binary, helper) => {
      const cc = (...args) => execFileSync('cc', ['-arch', arch, '-Wl,-no_adhoc_codesign', source, ...args]);
      cc('-dynamiclib', '-o', binary);
      cc('-o', helper);
      if (arch === 'arm64') for (const file of [helper, binary]) execFileSync('codesign', ['--sign', '-', file]);
    });
    await security.harden(app, 'darwin');
    const display = () => execFileSync('codesign', ['--display', framework], { stdio: 'pipe' });
    if (arch === 'arm64') {
      display();
      execFileSync('codesign', ['--verify', '--strict', framework]);
    } else {
      assert.throws(display, /not signed at all/);
    }
  }
});

test('Windows requires a matching WER helper when Electron ships it', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'Open TV-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const binary = join(dir, 'OpenTV.exe');
  await security.checkWindowsWer(binary, '43.9.2');
  await writeFile(join(dir, 'electron_wer.dll'), 'unpaired');
  await assert.rejects(security.checkWindowsWer(binary, '45.7.0'), /OpenTV_wer.dll/);
  await writeFile(join(dir, 'OpenTV_wer.dll'), 'paired');
  await security.checkWindowsWer(binary, '45.7.0');
  await assert.rejects(security.checkWindowsWer(join(dir, 'OpenTV_wer.dll'), '45.7.0'), /exe/);
});

test('verify macOS plist and Windows PE integrity against the actual ASAR header', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'opentv-asar-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const resources = join(dir, 'resources');
  const input = join(dir, 'input');
  const mac = join(dir, 'Test.app');
  const macRes = join(mac, 'Contents', 'Resources');
  await mkdir(macRes, { recursive: true });
  await mkdir(resources);
  await mkdir(input);
  await writeFile(join(input, 'main.js'), 'original');
  const archive = join(resources, 'app.asar');
  await createPackage(input, archive);
  const { header } = await readAsarHeader(archive);
  const hash = createHash('sha256').update(header).digest('hex');
  await writeFile(join(macRes, 'app.asar'), await readFile(archive));
  const plist = join(mac, 'Contents', 'Info.plist');
  const metadata = {
    NSAppTransportSecurity: { NSAllowsArbitraryLoads: false, NSAllowsLocalNetworking: true },
    NSMicrophoneUsageDescription: 'voice', NSScreenCaptureUsageDescription: 'screen',
    ElectronAsarIntegrity: { 'Resources/app.asar': { algorithm: 'SHA256', hash } },
  };
  await savePlistFile(plist, metadata);
  const binary = join(dir, 'OpenTV.exe');
  const exe = NtExecutable.createEmpty(false, false);
  const resource = NtExecutableResource.from(exe);
  resource.entries.push({
    type: 'INTEGRITY', id: 'ELECTRONASAR', lang: 1033, codepage: 0,
    bin: Buffer.from(JSON.stringify([{ file: 'resources\\app.asar', alg: 'SHA256', value: hash }])),
  });
  const manifest = '<assembly><asmv3:application xmlns:asmv3="urn:schemas-microsoft-com:asm.v3">' +
    '<asmv3:windowsSettings><dpiAware>true/pm</dpiAware></asmv3:windowsSettings></asmv3:application>' +
    '<trustInfo><requestedExecutionLevel level="asInvoker"/></trustInfo></assembly>';
  resource.entries.push(
    { type: 24, id: 1, lang: 1033, codepage: 0, bin: Buffer.from(manifest) },
    { type: 10, id: 1, lang: 1033, codepage: 0, bin: Buffer.from(sentinel) },
  );
  resource.outputResource(exe);
  await writeFile(binary, Buffer.from(exe.generate()));
  await security.checkIntegrity(mac, true);
  await savePlistFile(plist, { ...metadata, NSCameraUsageDescription: 'unused' });
  await assert.rejects(security.checkIntegrity(mac, true), /NSCameraUsageDescription/);
  await savePlistFile(plist, { ...metadata, NSAppleEventsUsageDescription: 'unused' });
  await assert.rejects(security.checkIntegrity(mac, true), /NSAppleEventsUsageDescription/);
  // Voice control and screen capture terminate the app without their descriptions.
  for (const key of ['NSMicrophoneUsageDescription', 'NSScreenCaptureUsageDescription']) {
    const { [key]: _, ...missing } = metadata;
    await savePlistFile(plist, missing);
    await assert.rejects(security.checkIntegrity(mac, true), new RegExp(key));
    await savePlistFile(plist, { ...metadata, [key]: ' ' });
    await assert.rejects(security.checkIntegrity(mac, true), new RegExp(key));
  }
  await savePlistFile(plist, { ...metadata, NSAppTransportSecurity: { NSAllowsArbitraryLoads: true } });
  await assert.rejects(security.checkIntegrity(mac, true));
  for (let pass = 0; pass < 2; pass++) {
    await security.harden(binary, 'win32');
    const resources = NtExecutableResource.from(NtExecutable.from(await readFile(binary)));
    const xml = Buffer.from(resources.entries.find(entry => entry.type === 24).bin).toString();
    const setting = '<longPathAware xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">true</longPathAware>';
    assert.ok(xml.includes(setting));
    assert.equal(xml.replace(setting, ''), manifest);
  }
  await security.checkIntegrity(binary, false);
  await writeFile(join(input, 'main.js'), 'modified-content');
  await createPackage(input, archive);
  await assert.rejects(security.checkIntegrity(binary, false));
});

test('only the bootstrap script receives a hash, with narrowly scoped connections', () => {
  const html = '<script data-otv-theme-boot>theme()\r\n</script><script>other()</script>';
  const policy = rendererPolicy(html, 'https://collector.invalid/events');
  const hash = createHash('sha256').update('theme()\n').digest('base64');
  assert.ok(policy.includes("script-src 'self' 'sha256-" + hash + "';"));
  assert.match(policy, /connect-src [^;]*https:\/\/collector.invalid;/);
  assert.doesNotMatch(rendererPolicy(html, 'http://unsafe.invalid'), /unsafe.invalid/);
  assert.match(policy, /base-uri 'none'/);
  assert.match(policy, /object-src 'none'/);
});

test('both environments allow HTTPS media while restricting scripts, connections and production links', () => {
  for (const environment of ['prod', 'test']) {
    execFileSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { rendererPolicy } from '${new URL('../../server/renderer-policy.ts', import.meta.url)}';
      import { allowPopupTarget } from '${new URL('../src/window-security.ts', import.meta.url)}';
      const policy = rendererPolicy('').split('; ');
      const directive = name => policy.find(value => value.startsWith(name)).split(' ');
      for (const name of ['img-src', 'media-src']) {
        assert.deepEqual(directive(name), [name, "'self'", 'blob:', 'data:', 'https:']);
      }
      assert.deepEqual(directive('script-src'), ['script-src', "'self'"]);
      assert.ok(!directive('connect-src').includes('https:'));
      if (process.env.OPENTV_API_ENV === 'test') {
        assert.ok(!directive('connect-src').includes('https://go.open-design.ai'));
        assert.ok(!directive('connect-src').includes('https://r.open-design.ai'));
      }
      assert.equal(allowPopupTarget('https://auth.open-design.ai/start', 'http://localhost'),
        process.env.OPENTV_API_ENV === 'prod');
    `], { env: { ...process.env, OPENTV_API_ENV: environment } });
  }
});

test('default and candidate sessions reject devices, foreign requests, redirects and embedded windows', () => {
  const origin = 'http://127.0.0.1:45678';
  const session = () => ({
    setPermissionRequestHandler(fn) { this.request = fn; },
    setPermissionCheckHandler(fn) { this.check = fn; },
    setDevicePermissionHandler(fn) { this.device = fn; },
  });
  const standard = session();
  const webContents = Object.assign(new EventEmitter(), {
    session: session(), setWindowOpenHandler(fn) { this.popup = fn; },
  });
  const opened = [];
  let current = origin;
  guardNavigation({ webContents }, () => current);
  secureWindow({ webContents }, () => current, standard, async url => { opened.push(url); });
  for (const ses of [standard, webContents.session]) {
    assert.equal(ses.device({}), false);
    for (const permission of ['media', 'notifications', 'clipboard-read', 'serial', 'hid', 'geolocation', 'unknown']) {
      assert.equal(ses.check(webContents, permission, origin, { isMainFrame: true }), false);
      ses.request(webContents, permission, allowed => assert.equal(allowed, false), { isMainFrame: true, requestingUrl: origin });
    }
    for (const permission of ['clipboard-sanitized-write', 'fullscreen']) {
      assert.equal(ses.check(webContents, permission, origin, { isMainFrame: true }), true);
      assert.equal(ses.check({}, permission, origin, { isMainFrame: true }), false);
      assert.equal(ses.check(webContents, permission, 'https://elsewhere.invalid', { isMainFrame: true }), false);
      for (const isMainFrame of [true, false]) {
        ses.request(webContents, permission, result => assert.equal(result, isMainFrame), { isMainFrame, requestingUrl: origin });
      }
    }
  }
  for (const event of ['will-navigate', 'will-redirect', 'will-attach-webview']) {
    for (const url of [origin, 'broken', 'blob:' + origin + '/id', 'https://elsewhere.invalid', 'file:///home', origin + '0']) {
      let denied = false;
      webContents.emit(event, { url, preventDefault() { denied = true; } });
      assert.equal(denied, event === 'will-attach-webview' || url !== origin);
    }
  }
  const allowed = ['https://www.youtube.com/watch?v=example', 'http://www.bilibili.com/', 'https://platform.openai.com/',
    'https://feature-web.example.invalid/login', 'https://docs.example.org/a#b', origin + '/api/export'];
  for (const url of [...allowed, origin + '/home', 'https://other@github.com/', 'https://bad\n.test', 'javascript:void(0)',
    'file:///home', 'invalid']) {
    assert.deepEqual(webContents.popup({ url }), { action: 'deny' });
  }
  current = null;
  webContents.popup({ url: allowed[0] });
  assert.deepEqual(opened, allowed);
  const check = url => standard.check(webContents, 'fullscreen', url, { isMainFrame: true });
  assert.equal(check(origin), false);
  current = 'http://127.0.0.1:50123/';
  assert.equal(check(origin), false);
  assert.equal(check(current), true);
});

test('secureWindow media options gate media and display-capture strictly to the trusted main frame', () => {
  const origin = 'http://127.0.0.1:45678';
  const session = () => ({
    setPermissionRequestHandler(fn) { this.request = fn; },
    setPermissionCheckHandler(fn) { this.check = fn; },
    setDevicePermissionHandler(fn) { this.device = fn; },
    setDisplayMediaRequestHandler(fn) { this.display = fn; },
  });
  const standard = session();
  const mainFrame = { url: origin + '/home' };
  const webContents = Object.assign(new EventEmitter(), {
    session: session(), mainFrame, setWindowOpenHandler() {},
  });
  const delegated = [];
  let picked = 0;
  secureWindow({ webContents }, () => origin, standard, async () => {}, {
    onPermissionRequest(permission, callback) {
      delegated.push(permission);
      callback(true);
    },
    onDisplayMediaRequest(_req, callback) {
      picked++;
      callback({ video: { id: 'window:1' } });
    },
  });
  const request = (sender, permission, details) => {
    let granted;
    standard.request(sender, permission, ok => { granted = ok; }, details);
    return granted;
  };
  for (const permission of ['media', 'display-capture']) {
    const mediaTypes = permission === 'media' ? ['audio'] : ['video'];
    const mediaType = permission === 'media' ? 'audio' : 'video';
    assert.equal(standard.check(webContents, permission, origin, { isMainFrame: true, mediaType }), true);
    assert.equal(standard.check(webContents, permission, origin, { isMainFrame: false, mediaType }), false);
    assert.equal(standard.check(webContents, permission, 'https://elsewhere.invalid', { isMainFrame: true, mediaType }), false);
    assert.equal(standard.check({}, permission, origin, { isMainFrame: true, mediaType }), false);
    assert.equal(request(webContents, permission, { isMainFrame: true, requestingUrl: origin, mediaTypes }), true);
    assert.equal(request(webContents, permission,
      { isMainFrame: true, requestingUrl: 'https://elsewhere.invalid', mediaTypes }), false);
    assert.equal(request(webContents, permission, { isMainFrame: false, requestingUrl: origin, mediaTypes }), false);
    assert.equal(request({}, permission, { isMainFrame: true, requestingUrl: origin, mediaTypes }), false);
  }
  assert.deepEqual(delegated, ['media', 'display-capture']);
  // The microphone grant never extends to the camera.
  assert.equal(standard.check(webContents, 'media', origin, { isMainFrame: true, mediaType: 'video' }), false);
  for (const mediaTypes of [['video'], ['audio', 'video'], [], undefined]) {
    assert.equal(request(webContents, 'media', { isMainFrame: true, requestingUrl: origin, mediaTypes }), false);
  }
  assert.deepEqual(delegated, ['media', 'display-capture']);

  const display = frame => {
    let result = null;
    standard.display({ frame }, res => { result = res; });
    return result;
  };
  assert.deepEqual(display(mainFrame), { video: { id: 'window:1' } });
  // Foreign origins, same-origin subframes or other windows, and requests
  // without a frame never reach the source picker.
  assert.deepEqual(display({ url: 'https://elsewhere.invalid' }), {});
  assert.deepEqual(display({ url: origin + '/home' }), {});
  assert.deepEqual(display(null), {});
  assert.deepEqual(display(undefined), {});
  mainFrame.url = 'https://elsewhere.invalid/';
  assert.deepEqual(display(mainFrame), {});
  assert.equal(picked, 1);
});

test('without media options the window keeps denying media and display capture', () => {
  const origin = 'http://127.0.0.1:45678';
  const standard = {
    setPermissionRequestHandler(fn) { this.request = fn; },
    setPermissionCheckHandler(fn) { this.check = fn; },
    setDevicePermissionHandler(fn) { this.device = fn; },
    setDisplayMediaRequestHandler(fn) { this.display = fn; },
  };
  const webContents = Object.assign(new EventEmitter(), {
    session: standard, mainFrame: { url: origin }, setWindowOpenHandler() {},
  });
  secureWindow({ webContents }, () => origin, standard, async () => {});
  assert.equal(standard.display, undefined);
  for (const permission of ['media', 'display-capture']) {
    assert.equal(standard.check(webContents, permission, origin, { isMainFrame: true, mediaType: 'audio' }), false);
    let granted = true;
    standard.request(webContents, permission, ok => { granted = ok; },
      { isMainFrame: true, requestingUrl: origin, mediaTypes: ['audio'] });
    assert.equal(granted, false);
  }
});

test('a locked keychain never echoes input or native exceptions to the child', async () => {
  const child = Object.assign(new EventEmitter(), { connected: true, send: message => child.emit('reply', message) });
  attachSecretBridge(child, {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async value => { throw new Error(value); },
  });
  const result = new Promise(resolve => child.once('reply', resolve));
  child.emit('message', { type: 'opentv:secret', id: '1', operation: 'seal', data: 'fixture' });
  assert.deepEqual(await result, { type: 'opentv:secret-result', id: '1', result: undefined });
});

test('packaged smoke waits for native shutdown and only forces an unresponsive window after timeout', async () => {
  for (const stuck of [false, true]) {
    const calls = [];
    const app = Object.assign(new EventEmitter(), {
      pid: 1, exitCode: null, kill(signal) { calls.push(signal); app.emit('exit'); },
    });
    const page = {
      isClosed: () => false,
      async evaluate(fn) {
        assert.match(String(fn), /windowClose/);
        calls.push('close');
        if (!stuck) setImmediate(() => app.emit('exit'));
      },
    };
    await closePackagedApp(app, page, stuck ? 10 : 1000);
    assert.deepEqual(calls, stuck ? ['close', 'SIGKILL'] : ['close']);
  }
});

test('shell limits credentials to the live API origin and strips them on redirects', async () => {
  const { sidecarHeaders } = await import('../src/window-security.ts');
  const origin = 'http://127.0.0.1:42780';
  const headers = sidecarHeaders({}, origin + '/api/opentv/events', origin, 'fixture');
  assert.equal(headers['X-OpenTV-Token'], 'fixture');
  const stream = 'ws://127.0.0.1:42780/api/voice-companion/streaming-asr';
  assert.deepEqual(sidecarHeaders({}, stream, origin, 'fixture'), headers);
  for (const url of [stream + '/other', stream + '?a=b', stream.replace('42780', '42781'),
    stream.replace('127.0.0.1', 'localhost'), 'ws://[::1]:8082/', 'ws://127.0.0.1:42780/api/health']) {
    assert.deepEqual(sidecarHeaders({ ...headers }, url, origin, 'fixture'), {});
  }
  for (const url of [origin + '/mcp', origin + '/', 'http://127.0.0.1:42781/api/p', 'https://outside.invalid/api/p']) {
    assert.deepEqual(sidecarHeaders({ ...headers }, url, origin, 'fixture'), {});
  }
});

test('managed API popups use the authenticated window download path, never the system browser', () => {
  const origin = 'http://127.0.0.1:45678';
  const session = {
    webRequest: { onBeforeSendHeaders() {} },
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {},
  };
  const saved = [];
  const external = [];
  const webContents = Object.assign(new EventEmitter(), {
    session, setWindowOpenHandler(fn) { this.popup = fn; },
    downloadURL(url, opts) { saved.push([url, opts.headers['X-OpenTV-Token']]); },
  });
  let token = 'fixture';
  secureWindow({ webContents }, () => origin, session, async url => external.push(url), { apiToken: () => token });
  const urls = [origin + '/api/projects/p/agent/sessions/s/export', origin + '/api/opentv/media/video.mp4'];
  for (const url of [...urls, 'https://example.org/api/page']) assert.deepEqual(webContents.popup({ url }), { action: 'deny' });
  assert.deepEqual(external, ['https://example.org/api/page']);
  assert.deepEqual(saved, urls.map(url => [url, 'fixture']));
  token = undefined;
  assert.deepEqual(webContents.popup({ url: urls[0] }), { action: 'deny' });
  assert.deepEqual(external, ['https://example.org/api/page']);
  assert.equal(saved.length, 2);
});
