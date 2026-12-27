import { stageMacLocalizations } from './mac-localizations.mjs';
import { BRAND, CURRENT_MAC_HELPER, LEGACY_MAC_HELPERS } from '../../shared/brand.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { mainBrand } from './main-brand.mjs';
import { Arch, MacPackager, Packager, WinPackager } from 'electron-builder';
import { getWindowsInstallationDirName } from 'app-builder-lib/out/targets/targetUtil.js';
import { stageH3, useBundledEncoder } from './build-h3.mjs';
import { generateLicenses } from './licenses.mjs';

test('storage, native confirmations and MCP deep links stay out of the startup import graph', async () => {
  const { metafile } = await build({
    absWorkingDir: path.resolve(import.meta.dirname, '..'),
    entryPoints: ['src/main.ts'], outdir: 'dist', platform: 'node', format: 'esm',
    bundle: true, splitting: true, write: false, metafile: true, external: ['electron', 'electron-updater'],
  });
  const eager = new Set(['src/main.ts']);
  for (const file of eager) {
    for (const dep of metafile.inputs[file].imports) {
      if (!dep.external && dep.kind !== 'dynamic-import') eager.add(dep.path);
    }
  }
  const copy = metafile.inputs['src/storage.ts'].imports.find(dep => dep.path === '../shared/storage.ts');
  assert.equal(copy?.kind, 'dynamic-import', 'a scan must not load confirmation strings');
  assert.ok(eager.has('../shared/web-external-url.ts'), 'keep the web popup guard available at startup');
  for (const file of ['src/storage.ts', '../shared/storage.ts', '../shared/update-cache-text.json', '../shared/external-urls.ts']) {
    assert.ok(metafile.inputs[file], file + ' should be bundled');
    assert.ok(!eager.has(file), file + ' should load on demand');
  }
});

test('desktop tracking bundles without server event builders or login allowlists', async () => {
  const { outputFiles } = await build({
    entryPoints: [path.resolve(import.meta.dirname, '../src/desktopTracking.ts')],
    platform: 'node', format: 'esm', bundle: true, write: false,
  });
  const bundle = outputFiles[0].text;
  assert.match(bundle, /createDesktopTracker/);
  assert.doesNotMatch(bundle, /account_sign_in_result|credential_persist_result|vela_binary_missing/);
});

test('main keeps native and shared brand constants without shipping packaging metadata', async () => {
  const { outputFiles } = await build({
    plugins: [mainBrand],
    stdin: { resolveDir: import.meta.dirname, contents: `
      import { BRAND, LEGACY_STORAGE_PREFIXES } from '../../shared/brand.ts';
      import { macHelperNames } from '../../shared/mac-helpers.ts';
      import { LEGACY_STORAGE_PREFIXES as preferences } from '../../shared/ui-preferences.ts';
      import '../../shared/external-urls.ts';
      export default [BRAND.displayName, BRAND.artifactPrefix, BRAND.internal.sentryReleasePrefix,
        BRAND.internal.winExecutableName, BRAND.internal.linuxExecutableName, BRAND.internal.macBundleBaseName,
        BRAND.legacy.displayNames, BRAND.legacy.macBundleNames,
        macHelperNames(BRAND.internal.macExecutableName), LEGACY_STORAGE_PREFIXES, preferences];
    ` },
    platform: 'node', format: 'esm', bundle: true, write: false,
  });
  const bundle = outputFiles[0].text;
  for (const unused of [BRAND.maintainer, BRAND.copyright, BRAND.internal.winCandidateInstallDirName]) {
    assert.ok(!bundle.includes(unused), `main bundle includes ${unused}`);
  }
  const result = await import('data:text/javascript,' + encodeURIComponent(bundle));
  assert.deepEqual(result.default, [BRAND.displayName, BRAND.artifactPrefix, BRAND.internal.sentryReleasePrefix,
    BRAND.internal.winExecutableName, BRAND.internal.linuxExecutableName, BRAND.internal.macBundleBaseName,
    BRAND.legacy.displayNames, BRAND.legacy.macBundleNames,
    [CURRENT_MAC_HELPER, ...LEGACY_MAC_HELPERS, 'Electron Helper'], BRAND.legacy.storagePrefixes, BRAND.legacy.storagePrefixes]);
});

test('desktop update prompts exclude the web registries and memory sampling stays outside startup', async () => {
  const { outputFiles } = await build({
    entryPoints: ['updateTracking', 'memory-sampler'].map(name => path.resolve(import.meta.dirname, '../src/' + name + '.ts')),
    platform: 'node', format: 'esm', bundle: true, splitting: true, write: false, outdir: 'out',
  });
  const chunk = outputFiles.find(file => file.text.includes('desktop_memory_sample'));
  assert.ok(chunk);
  const startup = outputFiles.filter(file => file !== chunk).map(file => file.text).join('\n');
  assert.doesNotMatch(startup, /UI_CLICK_REGISTRY|UI_VIEW_REGISTRY|renderer_rss_bytes/);
  assert.match(startup, /import\(.*memory-sample-/);
  assert.match(startup, /element_clicked/);
  assert.match(startup, /element_viewed/);
});

test('main smoke checks the first app call and evaluates the whole split entry', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-main-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const dist = path.join(root, 'dist');
  const smoke = path.join(root, 'scripts', 'smoke-main.mjs');
  await mkdir(path.dirname(smoke));
  await mkdir(dist);
  await copyFile(new URL('./smoke-main.mjs', import.meta.url), smoke);
  const run = () => spawnSync(process.execPath, [smoke], { encoding: 'utf8', timeout: 10_000 });
  const entry = path.join(dist, 'main.mjs');
  const chunk = path.join(dist, 'main-TEST.mjs');
  const bootstrap = `import { app } from 'electron'; app.getPath('appData');`;
  const main = `import { app } from 'electron'; app.on('before-quit', () => {}); void app.whenReady();`;
  await writeFile(entry, bootstrap + `await import('./main-TEST.mjs');`);
  // A failure even after lifecycle registration must escape the dynamic import.
  await writeFile(chunk, main + `await Promise.resolve(); throw new Error('Dynamic require of "process" is not supported');`);
  const broken = run();
  assert.equal(broken.status, 1, broken.stderr);
  assert.match(broken.stderr, /Error: Dynamic require of "process" is not supported/);
  await writeFile(chunk, main);
  assert.equal(run().status, 1, 'main leaked the CA setting to future renderers');
  await writeFile(chunk, 'delete process.env.OPENTV_EXTRA_CA_CERTS;' + main);
  const healthy = run();
  assert.equal(healthy.status, 0, healthy.stderr);
  await writeFile(entry, bootstrap);
  assert.equal(run().status, 1, 'missing main implementation');
  await writeFile(entry, `import { app } from 'electron'; app.getVersion(); app.getPath('appData'); await import('./main-TEST.mjs');`);
  assert.equal(run().status, 1, 'wrong first app call');
});

test('builder keeps the NSIS install identity and expands the renamed artifacts', async () => {
  const packager = new Packager({ projectDir: path.resolve(import.meta.dirname, '..') });
  await packager.validateConfig();
  const { nsis, portable } = packager.config;
  const win = new WinPackager(packager);
  const mac = new MacPackager(packager);
  const prefix = BRAND.artifactPrefix + '-' + mac.appInfo.version;
  assert.equal(packager.metadata.productName, BRAND.internal.macBundleBaseName);
  assert.equal(mac.appInfo.productFilename, BRAND.internal.macBundleBaseName);
  assert.equal(win.appInfo.productName, BRAND.internal.macBundleBaseName);
  assert.equal(packager.config.copyright, BRAND.copyright);
  assert.equal(packager.config.linux.maintainer, BRAND.maintainer);
  assert.ok(packager.config.fileAssociations.every(item => item.description === BRAND.displayName + ' Project'));
  assert.equal(packager.config.win.verifyUpdateCodeSignature, true);
  assert.deepEqual(packager.config.win.signtoolOptions.publisherName, [win.appInfo.companyName]);
  assert.equal(win.appInfo.id, 'io.opentv.desktop');
  assert.equal(win.appInfo.productFilename, 'OpenTV');
  assert.equal(getWindowsInstallationDirName(win.appInfo, true), 'OpenTV');
  assert.equal(nsis.shortcutName, BRAND.displayName);
  assert.equal(nsis.uninstallDisplayName, BRAND.displayName);
  assert.equal(win.expandArtifactNamePattern(nsis, 'exe', Arch.x64), prefix + '-win-x64-setup.exe');
  assert.equal(win.expandArtifactNamePattern(portable, 'exe', Arch.x64), prefix + '-win-x64-portable.exe');
  for (const arch of ['arm64', 'x64']) {
    for (const ext of ['dmg', 'zip']) {
      assert.equal(mac.expandArtifactNamePattern({}, ext, Arch[arch]), prefix + '-mac-' + arch + '.' + ext);
    }
  }
});

test('Windows toast registration and NSIS use the same channel-specific Start Menu name', async () => {
  // check-media requires native builds. Exercise the Windows config on every host.
  const channel = require('./channel.cjs');
  for (const [api, feed, name] of [
    ['prod', 'stable', BRAND.displayName],
    ['prod', 'test', BRAND.candidateDisplayName],
    ['test', 'none', BRAND.candidateDisplayName],
  ]) {
    const config = channel({ platform: 'win32', env: { OPENTV_API_ENV: api, OPENTV_UPDATE_CHANNEL: feed } });
    const builder = new Packager({ projectDir: path.resolve(import.meta.dirname, '..'), config });
    await builder.validateConfig();
    const win = new WinPackager(builder);
    assert.equal(win.appInfo.productName, name);
    assert.equal(win.appInfo.description, name, 'NSIS APP_DESCRIPTION follows the channel');
    assert.equal(builder.config.nsis.shortcutName, name);
    assert.equal(win.appInfo.productFilename, BRAND.internal.winExecutableName);
  }
});

test('a prod API build on the test feed also uses candidate handlers and the matching NSIS identity', t => {
  const { UUID } = require('builder-util-runtime');
  const old = { OPENTV_API_ENV: process.env.OPENTV_API_ENV, OPENTV_UPDATE_CHANNEL: process.env.OPENTV_UPDATE_CHANNEL };
  t.after(() => {
    for (const key of Object.keys(old)) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
  });
  process.env.OPENTV_API_ENV = 'prod';
  process.env.OPENTV_UPDATE_CHANNEL = 'test';
  const config = require('./channel.cjs')();
  assert.deepEqual(config.fileAssociations, []);
  assert.deepEqual(config.protocols[0].schemes, ['opendesign-tv-candidate']);
  const namespace = UUID.parse('50e065bc-3134-11e6-9bab-38c9862bdaf3');
  assert.equal(UUID.v5(config.appId, namespace), '2ab22c32-2d01-5c91-b44c-95da1bdf6c17');
});

test('candidate keeps separate OS handlers and leaves stable project associations alone', async t => {
  const old = process.env.OPENTV_API_ENV;
  t.after(() => {
    if (old === undefined) delete process.env.OPENTV_API_ENV;
    else process.env.OPENTV_API_ENV = old;
  });
  process.env.OPENTV_API_ENV = 'test';
  const packager = new Packager({ projectDir: path.resolve(import.meta.dirname, '..') });
  await packager.validateConfig();
  assert.equal(new WinPackager(packager).appInfo.id, 'io.opentv.desktop.candidate');
  assert.equal(packager.config.nsis.shortcutName, BRAND.candidateDisplayName);
  assert.deepEqual(packager.config.fileAssociations, []);
  assert.deepEqual(packager.config.protocols[0].schemes, ['opendesign-tv-candidate']);
});

test('desktop keeps the supported locales and excludes site metadata from the web bundle', async () => {
  const packager = new Packager({ projectDir: path.resolve(import.meta.dirname, '..') });
  await packager.validateConfig();
  const { electronLanguages, extraResources, mac, linux, win } = packager.config;
  assert.deepEqual(electronLanguages, ['en', 'zh_CN', 'ja', 'ko']);
  assert.deepEqual(mac.extendInfo.CFBundleLocalizations, electronLanguages);
  assert.deepEqual(win.electronLanguages, ['en-US', 'zh_CN', 'ja', 'ko']);
  assert.deepEqual(linux.electronLanguages, win.electronLanguages);
  const web = extraResources.find(entry => entry.to === 'app-server/web/dist');
  assert.ok(web.filter.includes('!og-image*.png'));
});

test('macOS ships both privacy descriptions in every declared localization', async t => {
  await stageMacLocalizations();
  const { copyFiles } = require('app-builder-lib/out/fileMatcher.js');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-localizations-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const builder = new Packager({ projectDir: path.resolve(import.meta.dirname, '..') });
  await builder.validateConfig();
  const mac = new MacPackager(builder);
  const resources = mac.getResourcesDir(dir);
  const options = mac.createGetFileMatchersOptions(dir, Arch.arm64, builder.config.mac);
  const matchers = mac.getExtraFileMatchers(true, dir, options);
  assert.ok(matchers.some(m => m.to === path.join(resources, 'app-server', 'web', 'dist')));
  await copyFiles(matchers.filter(m => m.to === resources));
  const { extendInfo } = builder.config.mac;
  const keys = ['NSMicrophoneUsageDescription', 'NSScreenCaptureUsageDescription'];
  const scripts = { en: /[a-z]/, zh_CN: /\p{Script=Han}/u, ja: /\p{Script=Hiragana}/u, ko: /\p{Script=Hangul}/u };
  for (const locale of extendInfo.CFBundleLocalizations) {
    const file = path.join(resources, locale + '.lproj', 'InfoPlist.strings');
    const entries = (await readFile(file, 'utf8')).trim().split(/\r?\n/).map(line => {
      const match = /^"(\w+)" = "([^"\\]+)";$/.exec(line);
      assert.ok(match, file);
      return match.slice(1);
    });
    assert.deepEqual(entries.map(([key]) => key).sort(), keys, file);
    for (const [key, value] of entries) {
      assert.match(value, scripts[locale], file);
      assert.ok(value.startsWith(BRAND.displayName), file);
      if (locale === 'en') assert.equal(value, extendInfo[key]);
    }
  }
});

test('Electron keeps en.lproj and drops en_GB.lproj from both macOS resource directories', async t => {
  const { removeUnusedLanguagesIfNeeded } = require('app-builder-lib/out/electron/ElectronFramework.js');
  const appOutDir = await mkdtemp(path.join(os.tmpdir(), 'opentv-locales-'));
  t.after(() => rm(appOutDir, { recursive: true, force: true }));
  const builder = new Packager({ projectDir: path.resolve(import.meta.dirname, '..') });
  await builder.validateConfig();
  Object.defineProperty(builder, 'framework', { value: { distMacOsAppName: 'Electron.app' } });
  const packager = new MacPackager(builder);
  const dirs = [packager.getResourcesDir(appOutDir), packager.getMacOsElectronFrameworkResourcesDir(appOutDir)];
  const keep = ['en.lproj', 'ja.lproj', 'ko.lproj', 'zh_CN.lproj'];
  for (const dir of dirs) {
    for (const file of [...keep, 'en_GB.lproj', 'zh_TW.lproj', 'fr.lproj']) {
      await mkdir(path.join(dir, file), { recursive: true });
    }
  }
  await removeUnusedLanguagesIfNeeded({ packager, appOutDir });
  for (const dir of dirs) assert.deepEqual((await readdir(dir)).sort(), keep);
});

test('Mac DMG and updater preserve both installed paths and the pre-launch MCP command', async t => {
  const { createMacApp } = require('app-builder-lib/out/electron/electronMac.js');
  const { parsePlistFile, savePlistFile } = require('app-builder-lib/out/util/plist.js');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-mac-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const packager = new Packager({ projectDir: path.resolve(import.meta.dirname, '..') });
  await packager.validateConfig();
  Object.defineProperty(packager, 'framework', { value: { distMacOsAppName: 'Electron.app' } });
  const mac = new MacPackager(packager);
  const input = path.join(dir, 'Electron.app', 'Contents');
  await mkdir(path.join(input, 'Resources'), { recursive: true });
  for (const [folder, binary] of [[input, 'Electron'], [path.join(input, 'Frameworks', 'Electron Helper.app', 'Contents'), 'Electron Helper']]) {
    await mkdir(path.join(folder, 'MacOS'), { recursive: true });
    await writeFile(path.join(folder, 'MacOS', binary), binary, { mode: 0o755 });
    await savePlistFile(path.join(folder, 'Info.plist'), { CFBundleExecutable: binary });
  }
  await createMacApp(mac, dir, null, false);
  const app = path.join(dir, BRAND.internal.macBundleBaseName + '.app');
  await require('./mac-helpers.cjs')(app, mac.appInfo.productName);
  const contents = path.join(app, 'Contents');
  const info = await parsePlistFile(path.join(contents, 'Info.plist'));
  assert.equal(info.CFBundleName, BRAND.internal.macBundleBaseName);
  assert.equal(info.CFBundleDisplayName, BRAND.displayName);
  assert.ok(info.NSMicrophoneUsageDescription.startsWith(BRAND.displayName));
  assert.ok(info.NSScreenCaptureUsageDescription.startsWith(BRAND.displayName));
  assert.equal(info.CFBundleExecutable, 'OpenTV');
  assert.deepEqual(info.CFBundleLocalizations, ['en', 'zh_CN', 'ja', 'ko']);
  assert.deepEqual(info.CFBundleURLTypes.flatMap(type => type.CFBundleURLSchemes), ['opendesign-tv']);
  assert.deepEqual(info.CFBundleDocumentTypes.flatMap(type => type.CFBundleTypeExtensions),
    ['odtv', 'opendesign-tv.zip', 'opentv.zip']);
  assert.equal(await readFile(path.join(contents, 'MacOS', 'OpenTV'), 'utf8'), 'Electron');

  // SQRLUpdater only permits renaming when the installed filename matches its
  // executable. SQRLInstaller then uses the incoming executable for the target.
  for (const installed of [...BRAND.legacy.macBundleNames.map(name => name.slice(0, -4)), 'Renamed']) {
    const previous = installed === 'OpenTV' ? 'OpenTV' : info.CFBundleExecutable;
    const target = installed === previous ? info.CFBundleExecutable : installed;
    assert.equal(target, installed);
  }
  for (const name of [CURRENT_MAC_HELPER, ...LEGACY_MAC_HELPERS]) {
    const helper = path.join(contents, 'Frameworks', name + '.app', 'Contents');
    const plist = await parsePlistFile(path.join(helper, 'Info.plist'));
    assert.equal(plist.CFBundleExecutable, name);
    assert.equal(plist.CFBundleIdentifier, 'io.opentv.desktop.helper' + (name !== CURRENT_MAC_HELPER ? '.legacy' : ''));
    assert.equal(await readFile(path.join(helper, 'MacOS', name), 'utf8'), 'Electron Helper');
  }
});

test('switching the bundle back to OpenTV preserves the primary Helper and reverses MCP compatibility', async t => {
  const { parsePlistFile, savePlistFile } = require('app-builder-lib/out/util/plist.js');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-helper-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const scripts = path.join(dir, 'desktop/scripts');
  const shared = path.join(dir, 'shared');
  await mkdir(scripts, { recursive: true });
  await mkdir(shared);
  await symlink(path.resolve(import.meta.dirname, '../node_modules'), path.join(dir, 'desktop/node_modules'), 'junction');
  for (const file of ['brand.ts', 'mac-helpers.ts']) {
    await copyFile(path.join(import.meta.dirname, '../../shared', file), path.join(shared, file));
  }
  for (const file of ['channel.cjs', 'mac-helpers.cjs']) {
    await copyFile(path.join(import.meta.dirname, file), path.join(scripts, file));
  }
  const config = structuredClone(require('../../shared/brand.json'));
  config.internal.macBundleBaseName = config.brand.displayName = 'OpenTV';
  await writeFile(path.join(shared, 'brand.json'), JSON.stringify(config));
  const { productName } = require(path.join(scripts, 'channel.cjs'))();
  const { macHelperNames, isLegacyMacHelper } = require(path.join(shared, 'mac-helpers.ts'));
  const current = 'OpenTV Helper';
  const legacy = 'OpenDesign TV Helper'; // brand-compat
  assert.equal(productName, 'OpenTV');
  assert.deepEqual(macHelperNames('OpenTV'), [current, legacy, 'Electron Helper']);
  const app = path.join(dir, productName + '.app');
  const frameworks = path.join(app, 'Contents/Frameworks');
  const contents = name => path.join(frameworks, name + '.app', 'Contents');
  const binary = name => path.join(contents(name), 'MacOS', name);
  const plist = name => path.join(contents(name), 'Info.plist');
  const original = { CFBundleExecutable: current, CFBundleIdentifier: 'io.opentv.desktop.helper' };
  await mkdir(path.dirname(binary(current)), { recursive: true });
  await writeFile(binary(current), 'primary');
  await savePlistFile(plist(current), original);
  const addHelpers = require(path.join(scripts, 'mac-helpers.cjs'));
  await assert.rejects(addHelpers(app, 'Mismatched'), /Unexpected macOS Helper/);
  await addHelpers(app, productName);
  assert.deepEqual((await readdir(frameworks)).sort(), [legacy + '.app', current + '.app']);
  assert.deepEqual(await parsePlistFile(plist(current)), original);
  assert.deepEqual(await parsePlistFile(plist(legacy)), {
    CFBundleExecutable: legacy, CFBundleIdentifier: original.CFBundleIdentifier + '.legacy',
  });
  for (const name of [current, legacy]) {
    assert.equal(await readFile(binary(name), 'utf8'), 'primary');
    assert.equal(isLegacyMacHelper(binary(name).split(path.sep).join('/')), name === legacy);
  }
});

test('local signing reuses the original certificate after a rename and never replaces a missing identity',
  { skip: process.platform === 'win32' }, async t => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'opentv-local-sign-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    const script = path.join(home, 'desktop/scripts/local-sign.sh');
    const keychain = path.join(home, 'Library/Keychains/opentv-local-signing.keychain-db');
    const passfile = path.join(home, 'Library/Application Support/OpenTV/local-signing.pass');
    const config = path.join(home, 'shared/brand.json');
    for (const file of [script, keychain, passfile, config]) await mkdir(path.dirname(file), { recursive: true });
    await copyFile(path.join(import.meta.dirname, 'local-sign.sh'), script);
    await writeFile(config, JSON.stringify({ brand: { displayName: 'OpenTV' }, internal: { macBundleBaseName: 'OpenTV' } }));
    await writeFile(keychain, 'original');
    await writeFile(passfile, 'fixture');
    const run = found => spawnSync('bash', ['--noprofile', '--norc', '-c', `
      security() {
        case "$1" in
          find-certificate)
            [[ "$3" == 'OpenDesign TV Local Signing' && "$FOUND" == yes ]] || return 1 # brand-compat
            echo "SHA-1 hash: ORIGINAL" ;;
          unlock-keychain|list-keychains) ;;
          *) return 42 ;;
        esac
      }
      openssl() { echo unexpected-generation; return 42; }
      codesign() { echo "$*"; }
      source "$0" OpenTV.app entitlements.plist
    `, script], { encoding: 'utf8', env: { HOME: home, PATH: process.env.PATH, TMPDIR: home, FOUND: found } });
    const reused = run('yes');
    assert.equal(reused.status, 0, reused.stderr);
    assert.match(reused.stdout, /--sign ORIGINAL /);
    const missing = run('no');
    assert.notEqual(missing.status, 0);
    assert.doesNotMatch(missing.stdout, /unexpected-generation/);
    assert.equal(await readFile(keychain, 'utf8'), 'original');
    assert.equal(await readFile(passfile, 'utf8'), 'fixture');
    await rm(passfile);
    assert.match(run('yes').stderr, /password is missing/);
    assert.equal(await readFile(keychain, 'utf8'), 'original');
  });

test('desktop notices cover both production locks and embedded license texts', () => {
  const text = generateLicenses(path.resolve(import.meta.dirname, '..'));
  assert.ok(text.startsWith(BRAND.displayName + ' desktop — third-party npm licenses'));
  for (const name of ['react', '@modelcontextprotocol/sdk', 'electron-updater', 'lazy-val']) {
    assert.ok(text.includes(`\n${name}@`), name);
  }
  assert.ok(text.includes('Copyright (c) 2026 Earendil Inc.'));
  assert.ok(text.includes('@earendil-works/pi-coding-agent@1.10.0'));
  assert.match(text, /lightningcss-wasm@1\.33\.0 \(MPL-2\.0\)\s+Mozilla Public License Version 2\.0/);
  assert.match(text, /napi-wasm@1\.1\.3 \(MIT\)\s+MIT License\s+Copyright \(c\) Devon Govett/);
  assert.ok(text.includes('Copyright (c) Vladimir Krivosheev'));
  assert.ok(text.includes('Copyright (c) 2013 Julian Gruber'));
  assert.ok(text.includes('Jean-loup Gailly and Mark Adler'));
  assert.ok(text.includes('remix-icon-LICENSE.txt\n\n'));
  assert.ok(text.includes('dist/fonts/Albert-Sans-OFL.txt\n\n'));
  assert.ok(text.includes('dist/fonts/IBM-Plex-Mono-OFL.txt\n\n'));
  assert.ok(text.includes('专有，经授权再分发'));
  assert.ok(text.includes(`@powerformer/vela-cli-${process.platform}-${process.arch}@`));
  assert.ok(text.includes('@powerformer/prism-client@1.0.1 (UNLICENSED)\n\nProprietary.'));
  assert.ok(!text.includes('\nelectron-builder@'));
});

const require = createRequire(import.meta.url);

async function fixture(t, file) {
  const root = await mkdtemp(path.join(import.meta.dirname, '../.opentv-test-tmp-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'scripts'));
  await copyFile(path.join(import.meta.dirname, file), path.join(root, 'scripts', file));
  return root;
}

test('desktop notices reject unreviewed private package versions', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-license-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const name = '@powerformer/prism-client';
  const dir = `node_modules/${name}`;
  const version = '99.0.0';
  await mkdir(path.join(root, dir), { recursive: true });
  await writeFile(path.join(root, dir, 'package.json'), JSON.stringify({ name, version, license: 'UNLICENSED' }));
  await writeFile(path.join(root, 'package-lock.json'), JSON.stringify({ packages: { [dir]: { version } } }));
  assert.throws(() => generateLicenses(path.join(root, 'desktop')), /Unrecognized private dependency: @powerformer\/prism-client@99\.0\.0/);
});

test('package preflight checks platform and requires nonempty third-party licenses', async t => {
  const root = await fixture(t, 'check-media.cjs');
  const check = require(path.join(root, 'scripts', 'check-media.cjs'));
  const target = { electronPlatformName: 'linux', arch: require('electron-builder').Arch.x64 };
  await assert.rejects(check(target), /Missing desktop media tools.*npm --prefix desktop run media/);
  await mkdir(path.join(root, '.media'));
  const marker = path.join(root, '.media', 'platform');
  await writeFile(marker, 'darwin-arm64');
  await assert.rejects(check(target), /darwin-arm64.*linux-x64/);
  await writeFile(marker, 'linux-x64\n');
  await assert.rejects(check(target), /THIRD_PARTY_LICENSES/);
  await mkdir(path.join(root, '.stage'));
  const licenses = path.join(root, '.stage', 'THIRD_PARTY_LICENSES');
  await writeFile(licenses, '  ');
  await assert.rejects(check(target), /Empty THIRD_PARTY_LICENSES/);
  await writeFile(licenses, 'MIT License');
  await writeFile(path.join(root, 'scripts', 'stage-resolver.mjs'),
    "export function stageResolver(platform, arch) { if (platform !== 'linux' || arch !== 'x64') throw new Error('Wrong target'); }");
  await check(target);
});

test('a corrupt download never reaches the cache and the next run retries',
  { skip: process.platform === 'win32' }, async t => {
    const root = await fixture(t, 'media.sh');
    await writeFile(path.join(root, 'curl'), `#!/bin/sh
while [ "$1" != "--output" ]; do shift; done
echo "$3" >> "$PWD/requests"
echo corrupt > "$2"
`, { mode: 0o755 });
    const expectedRequests = [
      'https://ffmpeg.org/releases/ffmpeg-8.1.4.tar.xz',
      'https://distfiles.macports.org/ffmpeg/ffmpeg-8.1.4.tar.xz',
    ];
    for (let i = 0; i < 2; i++) {
      const result = spawnSync('bash', ['scripts/media.sh'], {
        cwd: root, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', PATH: root + ':' + process.env.PATH },
      });
      assert.notEqual(result.status, 0);
      assert.match(result.stdout + result.stderr, /FAILED/);
      assert.equal(existsSync(path.join(root, '.media-src', 'ffmpeg-8.1.4.tar.xz')), false);
      const requests = await readFile(path.join(root, 'requests'), 'utf8');
      assert.equal(requests, (expectedRequests.join('\n') + '\n').repeat(i + 1));
    }
  });

test('signed app smoke prefers the Helper and calls runPiSmoke from a relocated sidecar',
  { skip: process.platform === 'win32' }, async t => {
    const root = await fixture(t, 'smoke-pi.cjs');
    await copyFile(path.join(import.meta.dirname, '../package.json'), path.join(root, 'package.json'));
    const app = path.join(root, BRAND.internal.macBundleBaseName + '.app');
    const contents = path.join(app, 'Contents');
    const helper = path.join(contents, 'Frameworks', CURRENT_MAC_HELPER + '.app', 'Contents', 'MacOS');
    await mkdir(helper, { recursive: true });
    await symlink(process.execPath, path.join(helper, CURRENT_MAC_HELPER));
    const server = path.join(contents, 'Resources', 'app-server');
    await mkdir(path.join(server, 'server', 'agents'), { recursive: true });
    await mkdir(path.join(server, 'mcp'));
    for (const entry of ['server', 'mcp']) {
      await writeFile(path.join(server, entry, 'index.mjs'), `console.log('${entry} imported')`);
    }
    await writeFile(path.join(server, 'server', 'agents', 'pi-smoke.mjs'), `
      import assert from 'node:assert/strict';
      import { resolve } from 'node:path';
      export function runPiSmoke() {
        assert.equal(process.env.PATH, '');
        assert.equal(process.env.ELECTRON_RUN_AS_NODE, '1');
        assert.equal(resolve(import.meta.dirname, '../..'), resolve('app-server'));
        console.log('probe called');
      }
    `);
    const result = spawnSync(process.execPath, [path.join(root, 'scripts', 'smoke-pi.cjs'), app], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /server imported.*mcp imported.*probe called/s);
  });

test('external source maps and deterministic Debug IDs stay separate from installer inputs', async t => {
  const { collectSymbols, debugId } = await import('./symbols.mjs');
  const { parse } = await import('yaml');
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-symbols-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dist = path.join(root, 'dist');
  const symbols = path.join(root, 'symbols');
  await mkdir(dist);
  const bundle = path.join(dist, 'main.mjs');
  await writeFile(bundle, 'const n=1;');
  await writeFile(bundle + '.map', '{}');
  for (const entry of ['cli', 'mcp', 'server']) {
    await mkdir(path.join(dist, entry));
    await writeFile(path.join(dist, entry, 'index.mjs'), entry);
    await writeFile(path.join(dist, entry, 'index.mjs.map'), '{}');
  }
  const ids = await collectSymbols([dist], symbols);
  assert.equal(ids['index.mjs'], debugId('index.mjs\0server'));
  for (const entry of ['cli', 'mcp', 'server']) {
    assert.equal(existsSync(path.join(dist, entry, 'index.mjs.map')), false);
  }
  const id = ids['main.mjs'];
  assert.equal(id, debugId('main.mjs\0const n=1;'));
  assert.match(id, /^[a-f0-9-]{14}4[a-f0-9-]{3}-[89ab]/);
  assert.equal(JSON.parse(await readFile(path.join(symbols, 'main.mjs.map'))).debug_id, id);
  assert.ok((await readFile(bundle, 'utf8')).endsWith('//# debugId=' + id + '\n'));
  assert.equal(existsSync(bundle + '.map'), false);
  const config = parse(await readFile(new URL('../electron-builder.yml', import.meta.url), 'utf8'));
  assert.ok(config.files.includes('!**/*.map'));
  for (const from of ['.stage', '../web/dist']) {
    assert.ok(config.extraResources.find(entry => entry.from === from).filter.includes('!**/*.map'));
  }
});

test('NSIS refreshes only retained shortcuts owned by this installation', async () => {
  const hook = await readFile(new URL('../build/installer.nsh', import.meta.url), 'utf8');
  const install = hook.split('!macro customInstall')[1].split('!macroend')[0];
  assert.match(install, /\$\{If\} \$keepShortcuts == "true"\s+!insertmacro refreshShortcut "\$newStartMenuLink"\s+!insertmacro refreshShortcut "\$newDesktopLink"/);
  const refresh = hook.split('!macro refreshShortcut link')[1].split('!macroend')[0];
  assert.match(refresh, /IShellLink::GetPath[\s\S]*== "\$appExe"[\s\S]*IShellLink::GetDescription/);
  assert.match(refresh, /IShellLink::SetDescription.*\$\{APP_DESCRIPTION\}[\s\S]*IPersistFile::Save/);
  assert.doesNotMatch(refresh, /CreateShortCut|Delete |SetPath|SetArguments/);
});

test('NSIS preflights the selected directory and silent upgrades before the old uninstaller runs', async () => {
  const hook = await readFile(new URL('../build/installer.nsh', import.meta.url), 'utf8');
  const page = hook.split('Function preserveInstallLocation')[1].split('FunctionEnd')[0];
  assert.match(page, /Call instFilesPre[\s\S]*Call checkInstallSpace/);
  const init = hook.split('!macro customInit')[1].split('!macroend')[0];
  assert.match(init, /\$\{If\} \$\{Silent\}[\s\S]*Call checkInstallSpace/);
  assert.match(hook, /GetDiskFreeSpaceExW/);
  assert.match(hook, /APP_64_UNPACKED_SIZE/);
  assert.match(hook, /SetErrorLevel 112\s+Quit/);
});

test('silent machine upgrades check the quota of the installing administrator only', async () => {
  const hook = await readFile(new URL('../build/installer.nsh', import.meta.url), 'utf8');
  const init = hook.split('!macro customInit')[1].split('!macroend')[0];
  assert.match(init, /\$hasPerMachineInstallation != "1"\s+Call checkInstallSpace\s+\$\{ElseIf\} \$\{UAC_IsAdmin\}\s+!insertmacro setInstallModePerAllUsers\s+Call checkInstallSpace\s+\$\{EndIf\}/);
  assert.equal(init.match(/Call checkInstallSpace/g)?.length, 2);
});

test('NSIS groups drive letters and folder mount points by volume GUID, retaining paths for quota queries', async () => {
  const hook = await readFile(new URL('../build/installer.nsh', import.meta.url), 'utf8');
  assert.match(hook, /GetVolumePathNameW[\s\S]*GetVolumeNameForVolumeMountPointW/);
  for (const [index, dir] of ['$INSTDIR', '$TEMP', '$LOCALAPPDATA\\${APP_INSTALLER_STORE_FILE}'].entries()) {
    assert.ok(hook.includes(`!insertmacro resolveVolume "${dir}" $${index} $R${index}`));
  }
  assert.ok(hook.includes('$R2 == $R0'));
  assert.ok(hook.includes('$R2 == $R1'));
  assert.ok(hook.includes('$R1 == $R0'));
  assert.ok(hook.includes('GetDiskFreeSpaceExW(w "${root}"'));
});

test('NSIS discounts only an in-place replacement and the existing cached setup before grouping volumes', async () => {
  const hook = await readFile(new URL('../build/installer.nsh', import.meta.url), 'utf8');
  const body = hook.split('Function checkInstallSpace')[1].split('FunctionEnd')[0];
  assert.match(body, /ReadRegStr .* InstallLocation[\s\S]*== \$INSTDIR[\s\S]*UninstallString[\s\S]*ReadRegDWORD .* EstimatedSize/);
  assert.match(body, /IntOp \$5 \$4 \+ \$3[\s\S]*IntOp \$4 \$4 - \$[0-9][\s\S]*\$R2 == \$R0/);
  assert.match(body, /allocatedFileKiB "\$LOCALAPPDATA\\\$\{APP_INSTALLER_STORE_FILE\}"[\s\S]*IntOp \$3 \$3 - \$[0-9][\s\S]*\$R2 == \$R0/);
});

test('the cache credit excludes links and uses allocation for sparse or compressed setup files', async () => {
  const hook = await readFile(new URL('../build/installer.nsh', import.meta.url), 'utf8');
  const credit = hook.split('!macro allocatedFileKiB')[1]?.split('!macroend')[0] ?? '';
  assert.match(credit, /GetFileAttributesW[\s\S]*0x410[\s\S]*GetCompressedFileSizeW/);
  assert.ok(hook.includes('!insertmacro allocatedFileKiB "$LOCALAPPDATA\\${APP_INSTALLER_STORE_FILE}" $6'));
});

test('hard links get no credit in either the old install or its cached setup', async () => {
  const hook = await readFile(new URL('../build/installer.nsh', import.meta.url), 'utf8');
  const credit = hook.split('!macro allocatedFileKiB')[1].split('!macroend')[0];
  assert.match(credit, /CreateFileW[\s\S]*GetFileInformationByHandleEx[\s\S]*\(l,l,i .R8\)[\s\S]*\$R8 == 1[\s\S]*GetCompressedFileSizeW/);
  assert.match(credit, /System::Free[\s\S]*CloseHandle/);
  assert.match(hook, /Function measureInstalledFiles[\s\S]*!insertmacro allocatedFileKiB "\$9"/);
});

test('a binding NTFS quota only credits files owned by the installing account', async () => {
  const hook = await readFile(new URL('../build/installer.nsh', import.meta.url), 'utf8');
  const quota = hook.split('!macro detectQuota')[1]?.split('!macroend')[0] ?? '';
  assert.match(quota, /GetDiskFreeSpaceExW.*\*l .r7, p 0, \*l .r8[\s\S]*Int64Op \$7 < \$8/);
  assert.match(hook, /detectQuota \$2\s+!insertmacro allocatedFileKiB/);
  assert.match(hook, /detectQuota \$0\s+Call measureInstalledFiles/);
  assert.match(hook, /GetTokenInformation[\s\S]*GetSecurityInfo[\s\S]*EqualSid[\s\S]*LocalFree/);
  assert.match(hook, /\$R3 != 0\s+Call checkQuotaOwner[\s\S]*\$R8 == 1[\s\S]*GetCompressedFileSizeW/);
});

test('equal free space does not hide a quota that would bind after uninstall', async () => {
  const hook = await readFile(new URL('../build/installer.nsh', import.meta.url), 'utf8');
  const quota = hook.split('!macro detectQuota')[1].split('!macroend')[0];
  assert.match(quota, /GetDiskSpaceInformationW[\s\S]*\(l .r8,l,l,l .r7\)[\s\S]*Int64Op \$7 < \$8/);
  assert.match(quota, /System::Free[\s\S]*GetDiskFreeSpaceExW/);
});

test('damaged installations cannot claim the full registered size or follow directory links', async () => {
  const hook = await readFile(new URL('../build/installer.nsh', import.meta.url), 'utf8');
  const measure = hook.split('Function measureInstalledFiles')[1]?.split('FunctionEnd')[0] ?? '';
  assert.match(measure, /GetFileAttributesW[\s\S]*0x400[\s\S]*!insertmacro allocatedFileKiB/);
  assert.match(hook, /EstimatedSize[\s\S]*Call measureInstalledFiles\s+\$\{If\} \$R4 < \$6\s+StrCpy \$6 \$R4/);
});

test('NSIS explains failed restart installs and propagates disk-full to the silent UAC parent', async () => {
  const hook = await readFile(new URL('../build/installer.nsh', import.meta.url), 'utf8');
  const fail = hook.split('!macro checkVolume')[1].split('!macroend')[0];
  assert.match(fail, /\$\{IfNot\} \$\{Silent\}\s+\$\{OrIf\} \$\{isForceRun\}\s+MessageBox .*SpaceRequired.*SpaceAvailable/);
  assert.doesNotMatch(fail, /\/SD/);
  assert.match(fail, /\$\{UAC_IsInnerInstance\}\s+!insertmacro UAC_AsUser_Call Function diskFullExit 0/);
  assert.match(hook, /Function diskFullExit\s+SetErrorLevel 112\s+FunctionEnd/);
});

test('NSIS compiles the x64 space check for paths with spaces and a separate staging volume', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv nsis-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const result = spawnSync('makensis', ['-V2', '-WX', '-'], {
    cwd: path.join(import.meta.dirname, '../build'), encoding: 'utf8',
    input: `
      Unicode true
      OutFile "${dir}/space-probe.exe"
      !define APP_DESCRIPTION "${BRAND.displayName}"
      Var appExe
      !define APP_ID io.opentv.desktop
      !define APP_FILENAME OpenTV
      !define INSTALL_REGISTRY_KEY "Software\\Test"
      !define APP_EXECUTABLE_FILENAME OpenTV.exe
      !define UNINSTALL_REGISTRY_KEY "Software\\Uninstall\\Test"
      !define isForceRun '\${Silent}'
      !define UAC_IsInnerInstance '\${Silent}'
      !macro UAC_AsUser_Call type name flags
        Call \${name}
      !macroend
      !define APP_64_UNPACKED_SIZE 1200000
      !define APP_INSTALLER_STORE_FILE "@opentvdesktop-updater\\installer.exe"
      !define UAC_IsAdmin '\${Silent}'
      !include "installer.nsh"
      Var installMode
      Var hasPerMachineInstallation
      !macro setInstallModePerAllUsers
        StrCpy $installMode all
      !macroend
      Function instFilesPre
        StrCpy $INSTDIR "D:\\应用 文件\\OpenTV"
      FunctionEnd
      !insertmacro customPageAfterChangeDir
      Function .onInit
        StrCpy $installMode CurrentUser
        StrCpy $hasPerMachineInstallation 0
        !insertmacro customInit
      FunctionEnd
      Section
        StrCpy $appExe "$INSTDIR\\OpenTV.exe"
        !insertmacro refreshShortcut "$DESKTOP\\OpenTV.lnk"
        Call preserveInstallLocation
        Call checkInstallSpace
        DetailPrint "$previousUserInstall"
      SectionEnd
    `,
  });
  if (result.error?.code === 'ENOENT') return t.skip('makensis unavailable');
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('NSIS removes only the previous owner’s full command on a scope switch or uninstall', async () => {
  const hook = await readFile(new URL('../build/installer.nsh', import.meta.url), 'utf8');
  const cleanup = hook.split('!macro removeOwnedProtocol hive key directory')[1].split('!macroend')[0];
  assert.ok(cleanup.includes(`ReadRegStr $0 \${hive} "\${key}\\shell\\open\\command" ""
  \${If} $0 == '"\${directory}\\\${APP_EXECUTABLE_FILENAME}" -- "%1"'
    DeleteRegKey \${hive} "\${key}"
  \${EndIf}`));
  assert.ok(hook.includes('ReadRegStr $previousUserInstall HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation'));
  const install = hook.split('!macro customInstall')[1].split('!macroend')[0];
  const migration = install.split('${If} $installMode == "all"')[1].split('${EndIf}')[0];
  assert.match(migration, /^\s*\$\{AndIf\} \$previousUserInstall != ""/);
  const uninstall = hook.split('!macro customUnInstall')[1].split('!macroend')[0];
  const [beforeGuard, realUninstall] = uninstall.split('${IfNot} ${isUpdated}');
  assert.doesNotMatch(beforeGuard, /removeOwnedProtocol|DeleteRegKey/);
  const cleanupBlock = realUninstall.split('${EndIf}')[0];
  for (const key of ['${DEEP_LINK_PROTOCOL_KEY}', '${UPDATE_PROTOCOL_KEY}']) {
    assert.ok(migration.includes(`!insertmacro removeOwnedProtocol HKCU "${key}" "$previousUserInstall"`));
    assert.ok(cleanupBlock.includes(`!insertmacro removeOwnedProtocol SHELL_CONTEXT "${key}" "$INSTDIR"`));
    assert.ok(install.includes(`WriteRegStr SHELL_CONTEXT "${key}\\shell\\open\\command" "" '"$appExe" -- "%1"'`));
  }
});

test('NSIS expands matching install and uninstall commands for each channel', t => {
  for (const suffix of ['', '-candidate']) {
    const id = suffix ? 'io.opentv.desktop.candidate' : 'io.opentv.desktop';
    const result = spawnSync('makensis', ['-PPO', '-'], {
      cwd: path.join(import.meta.dirname, '../build'), encoding: 'utf8',
      input: `
        !define APP_ID "${id}"
        !define APP_DESCRIPTION "${suffix ? BRAND.candidateDisplayName : BRAND.displayName}"
        !define APP_FILENAME OpenTV
        !define APP_EXECUTABLE_FILENAME OpenTV.exe
        !define isUpdated '\${Silent}'
        !include "installer.nsh"
        SetOutPath "$PROGRAMFILES\\\${APP_FILENAME}"
        !insertmacro customInstall
        !insertmacro customUnInstall
      `,
    });
    if (result.error?.code === 'ENOENT') return t.skip('makensis unavailable');
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const folder = suffix ? BRAND.internal.winCandidateInstallDirName : BRAND.internal.winExecutableName;
    assert.ok(result.stdout.includes(`SetOutPath "$PROGRAMFILES\\${folder}"`));
    assert.ok(result.stdout.includes(`"URL:${BRAND.displayName}"`));
    assert.ok(result.stdout.includes(`"URL:${BRAND.displayName} Update"`));
    const deletes = result.stdout.match(/^DeleteRegKey .+$/gm);
    const keys = ['opendesign-tv', 'opentv-update'].map(name => `Software\\Classes\\${name}${suffix}`);
    assert.deepEqual(deletes, ['HKCU', 'SHELL_CONTEXT'].flatMap(hive =>
      keys.map(key => `DeleteRegKey ${hive} "${key}"`)));
    for (const directory of ['$previousUserInstall', '$INSTDIR']) {
      const command = `"${directory}\\OpenTV.exe" -- "%1"`;
      assert.equal(result.stdout.split(command).length - 1, 2);
    }
  }
});

test('NSIS cleanup targets the packaged entry only for actual uninstalls and has a deadline', async () => {
  const hook = await readFile(new URL('../build/installer.nsh', import.meta.url), 'utf8');
  assert.equal(hook.split('!macro customInstall').length, 2, 'NSIS requires a single install hook');
  const uninstall = hook.split('!macro customUnInstall');
  assert.equal(uninstall.length, 2, 'NSIS requires a single uninstall hook');
  const macro = uninstall[1].split('!macroend')[0];
  const stable = macro.split('!if "${APP_ID}" == "io.opentv.desktop"')[1]?.split('!endif')[0];
  assert.ok(stable?.includes('cleanup-cli.mjs'), 'only stable may undo automatic MCP setup');
  assert.match(macro, /\$\{IfNot\} \$\{isUpdated\}[\s\S]+nsExec::Exec \/TIMEOUT=30000/);
  assert.ok(macro.includes('ELECTRON_RUN_AS_NODE'));
  assert.ok(macro.includes('resources\\app-server\\server\\mcp\\cleanup-cli.mjs'));
  const build = await readFile(new URL('build.mjs', import.meta.url), 'utf8');
  assert.ok(build.includes('../server/mcp/cleanup-cli.ts'));
});

test('H3 uses the packaged OpenH264 encoder for both video and audiovisual output', () => {
  const patched = useBundledEncoder('"libx264", "-preset", "fast", "-crf", "18",\n"libx264",\n "-preset", "fast", "-crf", "18"');
  assert.equal(patched.match(/libopenh264/g)?.length, 2);
  assert.doesNotMatch(patched, /libx264|-preset|-crf/);
  assert.throws(() => useBundledEncoder('"libx264", "-new-option"'), /Unexpected/);
});

test('H3 packaging checks the native architecture and macOS 15 target on fresh builds and cache hits', async t => {
  const desktop = await mkdtemp(path.join(os.tmpdir(), 'opentv-h3-stage-'));
  t.after(() => rm(desktop, { recursive: true, force: true }));
  const sourceDigest = createHash('sha256').update('archive').digest('hex');
  const calls = [];
  let minOS = '15.0';
  let payload = 'damaged';
  const run = (bin, args, opts) => {
    calls.push(bin);
    switch (bin) {
      case '/usr/bin/curl':
        return writeFileSync(args[args.indexOf('-o') + 1], payload);
      case '/usr/bin/tar':
        return writeFileSync(path.join(opts.cwd, 'h3_ffmpeg.c'), '"libx264", "-preset", "fast", "-crf", "18"');
      case '/usr/bin/make':
        assert.equal(opts.env.MACOSX_DEPLOYMENT_TARGET, '15.0');
        for (const name of ['h3', 'h3_shaders.metal', 'LICENSE', 'THIRD_PARTY_NOTICES.md']) {
          writeFileSync(path.join(opts.cwd, name), name);
        }
        return;
      case '/usr/bin/lipo':
        assert.deepEqual(args, ['./h3', '-verify_arch', process.arch === 'x64' ? 'x86_64' : 'arm64']);
        return;
      case '/usr/bin/xcrun':
        assert.deepEqual(args, ['vtool', '-show-build', './h3']);
        return ' platform MACOS\n    minos ' + minOS + '\n      sdk 27.3\n';
      case './h3':
        assert.deepEqual(args, ['--help']);
        return;
      default: assert.fail(bin);
    }
  };
  const build = (arch = process.arch) => stageH3(arch, { desktop, run, sourceDigest });
  await assert.rejects(build(process.arch === 'x64' ? 'arm64' : 'x64'), /native Mac/);
  assert.deepEqual(calls, []);
  await assert.rejects(build(), /digest mismatch/);
  assert.deepEqual(calls, ['/usr/bin/curl']);
  payload = 'archive';
  await build();
  assert.equal(await readFile(path.join(desktop, '.stage', 'h3', 'h3'), 'utf8'), 'h3');
  calls.length = 0;
  await rm(path.join(desktop, '.stage'), { recursive: true });
  await build();
  assert.deepEqual(calls, ['/usr/bin/lipo', '/usr/bin/xcrun']);
  minOS = '27.2';
  await assert.rejects(build(), /deployment target/);
  // A changed binary forces a rebuild from the verified local source archive.
  const cache = path.join(desktop, '.h3-cache');
  const { readdir } = await import('node:fs/promises');
  const dir = (await readdir(cache)).find(name => name.includes('-15.0-'));
  await writeFile(path.join(cache, dir, 'h3'), 'bad');
  await assert.rejects(build(), /deployment target/);
  assert.ok(calls.includes('/usr/bin/make'));
  assert.ok(!calls.includes('/usr/bin/curl'));
  assert.ok(!calls.includes('./h3'));
});

test('packaged storage initializes the layout without loading the inventory scanner', async t => {
  const { pathToFileURL } = await import('node:url');
  const home = await mkdtemp(path.join(os.tmpdir(), 'opentv storage-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const outdir = path.join(home, 'dist');
  await build({
    entryPoints: ['storage.ts', 'storageLayout.ts'].map(file => path.resolve(import.meta.dirname, '../src', file)),
    platform: 'node', format: 'esm', bundle: true, splitting: true, outdir, outExtension: { '.js': '.mjs' },
  });
  const scanner = (await readdir(outdir)).find(name => name.startsWith('storage-inspect-'));
  assert.ok(scanner, 'storage inspection must be a separate chunk');
  await rm(path.join(outdir, scanner));
  const { createInventory } = await import(pathToFileURL(path.join(outdir, 'storage.mjs')).href);
  const { initializeStorage } = await import(pathToFileURL(path.join(outdir, 'storageLayout.mjs')).href);
  const inventory = createInventory(initializeStorage({ home, temp: home, profile: home, projects: home, logs: home, cache: home, runtime: home }));
  assert.ok(existsSync(path.join(home, 'layout.json')));
  assert.equal(await inventory.folder('projects'), home);
  await assert.rejects(inventory.scan(), /Cannot load storage inspection/);
  await assert.rejects(inventory.folder('models'), /Cannot load storage inspection/);
  await assert.rejects(inventory.clean('models', () => assert.fail('must not confirm')), /Cannot load storage inspection/);
});

test('preferred ports, project upload and authenticated update probes load outside desktop startup', async () => {
  const { metafile } = await build({
    absWorkingDir: path.resolve(import.meta.dirname, '..'),
    entryPoints: ['src/main.ts'], outdir: 'dist', write: false, metafile: true,
    platform: 'node', format: 'esm', bundle: true, splitting: true, packages: 'external',
  });
  const outputs = Object.values(metafile.outputs);
  for (const file of ['src/import-bundle.ts', '../server/loopback-fetch.ts', 'src/sidecar-ports.ts', 'src/windowsUpdateToast.ts', 'src/updatePolicy.ts']) {
    assert.ok(outputs.some(output => output.entryPoint === file), file + ' must be a lazy entry');
  }
});

test('a missing authenticated update chunk cannot fall back to an anonymous probe', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'desktop update '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { outputFiles } = await build({
    entryPoints: [path.resolve(import.meta.dirname, '../src/updatePolicy.ts')],
    outdir: dir, outExtension: { '.js': '.mjs' }, platform: 'node', format: 'esm',
    bundle: true, splitting: true, write: false,
  });
  const entry = outputFiles.find(file => file.path.endsWith('updatePolicy.mjs'));
  assert.ok(outputFiles.length > 1 && entry);
  await writeFile(entry.path, entry.contents);
  const { updateReadiness } = await import(pathToFileURL(entry.path).href);
  const probe = t.mock.method(globalThis, 'fetch', async () => Response.json({ idle: true }));
  assert.equal(await updateReadiness('http://127.0.0.1:1', 'fixture'), 'unavailable');
  assert.equal(probe.mock.callCount(), 0);
});

test('missing activation probes cannot authorize a protocol or infer idle status', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'desktop activation '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { outputFiles } = await build({
    entryPoints: [path.resolve(import.meta.dirname, '../src/updateActivation.ts')],
    outdir: dir, outExtension: { '.js': '.mjs' }, platform: 'node', format: 'esm',
    bundle: true, splitting: true, write: false,
  });
  const entry = outputFiles.find(file => file.path.endsWith('updateActivation.mjs'));
  assert.ok(entry && outputFiles.length > 2);
  await writeFile(entry.path, entry.contents);
  const probes = await import(pathToFileURL(entry.path).href);
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ idle: true }));
  assert.equal(await probes.updateReadiness({ origin: 'http://127.0.0.1:1', apiToken: 'fixture' }), 'unavailable');
  assert.equal(fetch.mock.callCount(), 0);
  const handler = { getApplicationInfoForProtocol: async () => ({ path: 'app' }), isDefaultProtocolClient: () => true };
  assert.equal(await probes.ownsUpdateProtocol(handler, 'app', 'opentv-update'), false);
});

test('Windows sidecar job reaps detached descendants even when the owner is hard-killed', {
  skip: process.platform !== 'win32',
}, async t => {
  const { buildWindowsTools } = await import('./windows-tools.mjs');
  const root = await mkdtemp(path.join(os.tmpdir(), 'sidecar tools '));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  // Finish cold MinGW compilation and import checks before starting the
  // process budget. A build error still fails the parent test.
  buildWindowsTools(root);
  await t.test('bind, spawn and reap the detached process tree', { timeout: 30_000 },
    childTest => verifySidecarJob(childTest, root));
});

async function verifySidecarJob(t, root) {
  const { once } = await import('node:events');
  const { spawn } = await import('node:child_process');
  const grandchild = 'console.log(process.pid); setTimeout(() => {}, 15000)';
  const wrapper = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}],
    { detached: true, windowsHide: true, stdio: 'inherit' }); setTimeout(() => {}, 15000)`;
  const child = spawn(process.execPath, ['-e', `
    const binding = { exports: {} };
    process.dlopen(binding, process.argv[1]);
    if (binding.exports.jobBound !== true) throw new Error('Missing sidecar job');
    if (!binding.exports.registryPath().length) throw new Error('Missing registry PATH');
    require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(wrapper)}],
      { windowsHide: true, stdio: 'inherit' });
    setTimeout(() => {}, 15000);
  `, path.join(root, 'desktop-tools.dll')], {
    env: { SystemRoot: process.env.SystemRoot, PATH: '' }, cwd: root,
    windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(() => { child.kill(); });
  const closed = once(child, 'close');
  const [data] = await Promise.race([once(child.stdout, 'data'), closed.then(() => assert.fail('job binding failed'))]);
  const pid = Number(data);
  assert.ok(pid > 1);
  process.kill(pid, 0);
  child.kill('SIGKILL');
  await Promise.race([closed, new Promise((_, reject) => setTimeout(() => reject(Error('grandchild survived')), 5000).unref())]);
  assert.throws(() => process.kill(pid, 0));
}

test('desktop tools reject MinGW runtime dependencies and unreadable import tables', async () => {
  const { checkWindowsImports } = await import('./windows-tools.mjs');
  const system = ['KERNEL32.dll', 'advapi32.dll', 'msvcrt.dll', 'api-ms-win-crt-heap-l1-1-0.dll']
    .map(name => '\tDLL Name: ' + name).join('\r\n');
  checkWindowsImports(system);
  for (const name of ['libwinpthread-1.dll', 'libgcc_s_seh-1.dll', 'api-ms-win-crt-fake.dll']) {
    assert.throws(() => checkWindowsImports(system + '\n DLL Name: ' + name), /unexpected DLL/i);
  }
  assert.throws(() => checkWindowsImports(''), /imports/i);
});

test('the native registry reader stays available when Windows refuses job assignment', {
  skip: process.platform !== 'win32', timeout: 30_000,
}, async t => {
  const { buildWindowsTools } = await import('./windows-tools.mjs');
  const root = await mkdtemp(path.join(os.tmpdir(), 'restricted job '));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const source = path.join(root, 'restricted.c');
  const original = path.resolve(import.meta.dirname, '../native/windows-tools.c').replaceAll('\\', '/');
  await writeFile(source, `#include <windows.h>
#define AssignProcessToJobObject(job, process) FALSE
// Simulate a transient failure in each hive, then two genuinely absent values.
static int snapshot = 0;
static LSTATUS readFixture(HKEY hive, LPCWSTR key, LPCWSTR value, DWORD flags, LPDWORD type, PVOID data, LPDWORD bytes) {
    if (!wcscmp(value, L"TEST_TOOL_ROOT")) {
        if (hive == HKEY_CURRENT_USER) return ERROR_FILE_NOT_FOUND;
        wcscpy(data, L"fixture");
        *bytes = sizeof(L"fixture");
        return ERROR_SUCCESS;
    }
    if (hive == HKEY_LOCAL_MACHINE) ++snapshot;
    if ((snapshot == 2 && hive == HKEY_CURRENT_USER) ||
        (snapshot == 3 && hive == HKEY_LOCAL_MACHINE)) return ERROR_ACCESS_DENIED;
    if (snapshot == 4) return hive == HKEY_LOCAL_MACHINE ? ERROR_FILE_NOT_FOUND : ERROR_PATH_NOT_FOUND;
    return RegGetValueW(hive, key, value, flags, type, data, bytes);
}
#define RegGetValueW readFixture
#include "${original}"
`);
  buildWindowsTools(root, source);
  const result = spawnSync(process.execPath, ['-e', `
    const binding = { exports: {} };
    process.dlopen(binding, process.argv[1]);
    const assert = require('node:assert/strict');
    const { jobBound, registryPath } = binding.exports;
    assert.equal(jobBound, false);
    assert.equal(binding.exports.registryVariable('TEST_TOOL_ROOT'), 'fixture');
    const first = registryPath();
    assert.ok(first.length);
    assert.equal(registryPath(), undefined);
    assert.equal(registryPath(), undefined);
    assert.equal(registryPath(), '');
    assert.equal(registryPath(), first);
  `, path.join(root, 'desktop-tools.dll')], {
    cwd: root, env: { SystemRoot: process.env.SystemRoot, PATH: '' }, windowsHide: true, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
});

test('the Windows sidecar replaces explicit directory grants and rejects reparse points', {
  skip: process.platform !== 'win32',
}, async t => {
  const { buildWindowsTools } = await import('./windows-tools.mjs');
  const root = await mkdtemp(path.join(os.tmpdir(), 'native ACL '));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  buildWindowsTools(root);
  const dir = path.join(root, 'private & 目录');
  await mkdir(dir);
  await symlink(dir, path.join(root, 'link'), 'junction');
  const grant = spawnSync('icacls.exe', [dir, '/grant', '*S-1-1-0:(OI)(CI)R'], { encoding: 'utf8' });
  assert.equal(grant.status, 0, grant.stderr);

  // Binding a job is process-wide. Keep it out of the test runner.
  const result = spawnSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict');
    const binding = { exports: {} };
    process.dlopen(binding, process.argv[1]);
    const { restrictDirectory } = binding.exports;
    assert.equal(restrictDirectory(process.argv[1]), false);
    assert.equal(restrictDirectory(process.argv[2]), false);
    assert.equal(restrictDirectory(process.argv[3] + String.fromCharCode(0) + 'extra'), false);
    assert.equal(restrictDirectory(process.argv[3]), true);
  `, path.join(root, 'desktop-tools.dll'), path.join(root, 'link'), path.toNamespacedPath(dir)],
  { cwd: root, windowsHide: true, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const check = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    $acl = [System.IO.Directory]::GetAccessControl($env:PRIVATE_DIR)
    $rules = $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
    $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    if (!$acl.AreAccessRulesProtected -or $rules.Count -ne 1 -or
        $rules[0].IdentityReference.Value -ne $sid.Value -or $rules[0].IsInherited -or
        $rules[0].AccessControlType -ne 'Allow' -or $rules[0].FileSystemRights -ne 'FullControl' -or
        [int]$rules[0].InheritanceFlags -ne 3) { throw 'Expected a private inheritable grant' }
  `], { env: { ...process.env, PRIVATE_DIR: dir }, encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
});

test('resolver staging retries transient failures and only caches verified bytes', async t => {
  const { resolverFile } = await import('./stage-resolver.mjs');
  const root = await mkdtemp(path.join(os.tmpdir(), 'resolver-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bytes = Buffer.from('asset');
  const pin = { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  const get = download => resolverFile(root, 'https://example.invalid', pin, download);
  await assert.rejects(get(async () => new Response('other')), /digest mismatch/);
  await assert.rejects(get(async () => new Response('too long')), /Oversized/);
  await assert.rejects(get(async () => new Response(null, { status: 404 })), /404/);
  assert.deepEqual(await readdir(root), []);
  let calls = 0;
  const actual = await get(async () => ++calls === 1 ? new Response(null, { status: 503 }) : new Response(bytes));
  assert.equal(calls, 2);
  assert.deepEqual(actual, bytes);
  assert.deepEqual(await readdir(root), [pin.sha256]);
  assert.deepEqual(await get(() => assert.fail('cache miss')), bytes);
});

test('macOS resolver restores only matching Python aliases and signs canonical binaries', {
  skip: process.platform === 'win32',
}, async t => {
  const { restoreFramework, verifyMacResolver } = await import('./mac-resolver.mjs');
  const { darwin, darwinDesktop } = JSON.parse(await readFile(new URL('../../shared/yt-dlp.json', import.meta.url)));
  const root = await mkdtemp(path.join(os.tmpdir(), 'resolver framework '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const internal = path.join(root, '_internal');
  const framework = path.join(internal, 'Python.framework');
  const versions = path.join(framework, 'Versions');
  const version = path.join(versions, darwinDesktop.pythonVersion);
  for (const dir of [version, path.join(versions, 'Current'), framework]) {
    await mkdir(path.join(dir, 'Resources'), { recursive: true });
    await writeFile(path.join(dir, 'Resources/Info.plist'), 'metadata');
    await writeFile(path.join(dir, 'Python'), 'runtime');
  }
  await writeFile(path.join(internal, 'Python'), 'other');
  await assert.rejects(restoreFramework(internal), /Unexpected Python framework copy/);
  assert.equal(await readFile(path.join(internal, 'Python'), 'utf8'), 'other');
  await writeFile(path.join(internal, 'Python'), 'runtime');
  await restoreFramework(internal);
  assert.equal(await readFile(path.join(internal, 'Python'), 'utf8'), 'runtime');
  assert.equal(await readFile(path.join(framework, 'Resources/Info.plist'), 'utf8'), 'metadata');
  await assert.rejects(verifyMacResolver(root, 'test', () => assert.fail()), /library set/);
  const expected = [path.join(root, darwin.name), path.join(version, 'Python')];
  for (let i = 1; i < darwinDesktop.libraryCount; i++) {
    const file = path.join(internal, i === 1 ? 'libssl.dylib' : 'module-' + i + '.so');
    await writeFile(file, 'fixture');
    expected.push(file);
  }
  const signed = [];
  await verifyMacResolver(root, 'test', (program, args) => {
    if (program === '/usr/bin/codesign') {
      assert.deepEqual(args.slice(0, -1), ['--verify', '--strict', '-R=test']);
      signed.push(args.at(-1));
    }
  });
  assert.deepEqual(signed.sort(), expected.sort());
  await assert.rejects(verifyMacResolver(root, 'test', (program, args) => {
    if (program.endsWith('codesign') && args.at(-1).endsWith('libssl.dylib')) throw new Error('wrong team');
  }), /wrong team/);
});
