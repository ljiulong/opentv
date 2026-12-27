import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { brandEdits } from '../scripts/brand/sync-brand.ts';
import {
  BRAND, CURRENT_MAC_HELPER, LEGACY_MAC_HELPERS, LEGACY_STORAGE_PREFIXES, brandViteDefine, resolveGitHubRepository,
} from '../shared/brand.ts';

const root = fileURLToPath(new URL('../', import.meta.url));

test('committed manifests, NSIS include and Quick Start downloads match shared/brand.json', () => {
  const edits = brandEdits(root);
  assert.deepEqual([...edits.keys()], [], 'Run node --experimental-strip-types scripts/brand/sync-brand.ts and commit the changes');
  assert.equal(JSON.parse(readFileSync(join(root, 'desktop/package.json'), 'utf8')).productName, BRAND.internal.macBundleBaseName);
});

test('a rename updates only managed fields and can be round-tripped without reformatting', t => {
  const dir = mkdtempSync(join(tmpdir(), 'opentv-brand-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  };
  const read = (file: string) => readFileSync(join(root, file), 'utf8');
  const files = [
    'package.json', 'desktop/package.json', 'desktop/build/brand.nsh', 'web/public/site.webmanifest',
    'web/public/robots.txt', 'web/public/sitemap.xml',
    '.claude-plugin/plugin.json', '.claude-plugin/marketplace.json', '.cursor-plugin/plugin.json', '.codex-plugin/plugin.json',
    'packages/opentv/open-design.json', '.github/ISSUE_TEMPLATE/config.yml',
    'README.md', 'README.zh-CN.md', 'README.zh-TW.md', 'README.ja.md', 'README.ko.md', 'README.id.md', 'README.th.md', 'README.tr.md', 'README.es.md', 'README.de.md', 'README.pt-BR.md', 'skills/opentv-cli/SKILL.md',
  ];
  for (const file of files) if (!file.endsWith('.nsh')) write(file, read(file));
  const config = JSON.parse(read('shared/brand.json'));
  Object.assign(config.brand, {
    displayName: 'Example Studio', shortName: 'Studio', artifactPrefix: 'Example-Studio', websiteUrl: 'https://studio.example',
  });
  config.repository.defaultSlug = 'org/example';
  config.internal.macBundleBaseName = 'Separate Bundle';
  write('shared/brand.json', JSON.stringify(config));
  const edits = brandEdits(dir);
  assert.ok(edits.get('web/public/robots.txt')?.includes('Sitemap: https://studio.example/sitemap.xml'));
  const sitemap = edits.get('web/public/sitemap.xml')!;
  assert.deepEqual(Array.from(sitemap.matchAll(/(?:<loc>|href=")([^"<]+)/g), m => m[1]), [
    'https://studio.example/', 'https://studio.example/?lang=zh', 'https://studio.example/?lang=en', 'https://studio.example/',
  ]);
  assert.deepEqual([...edits.keys()].sort(), files.sort());
  assert.equal(JSON.parse(edits.get('desktop/package.json')!).productName, 'Separate Bundle');
  assert.match(edits.get('desktop/build/brand.nsh')!, /!define BRAND_DISPLAY_NAME "Example Studio"/);
  assert.match(edits.get('README.md')!, /stable\/latest\/Example-Studio-win-x64-setup\.exe/);
  const cli = edits.get('skills/opentv-cli/SKILL.md')!;
  for (const suffix of ['mac-arm64.dmg', 'mac-x64.dmg', 'win-x64-setup.exe']) {
    assert.ok(cli.includes('https://releases.open-design.ai/opentv/desktop/stable/latest/Example-Studio-' + suffix));
  }
  for (const [file, text] of edits) write(file, text);
  assert.equal(brandEdits(dir).size, 0);
  write('shared/brand.json', read('shared/brand.json'));
  const restored = brandEdits(dir);
  for (const file of files) assert.equal(restored.get(file), read(file), file);
});

test('storage migrations retain every historical prefix and helper copies exclude the active helper', () => {
  for (const prefix of [
    'opentv.', 'opentv_', 'opendesign.', 'opendesign_', 'opendesign-tv.', 'opendesign-tv_',
    'od.opendesign.v1.', 'od.opendesign-tv.v1.',
  ]) assert.ok(LEGACY_STORAGE_PREFIXES.includes(prefix), prefix);
  assert.equal(CURRENT_MAC_HELPER, BRAND.internal.macBundleBaseName + ' Helper');
  assert.ok(!LEGACY_MAC_HELPERS.includes(CURRENT_MAC_HELPER));
  for (const name of ['OpenTV Helper', 'OpenDesign TV Helper']) {
    assert.ok([CURRENT_MAC_HELPER, ...LEGACY_MAC_HELPERS].includes(name), name);
  }
});

test('brand sync rejects invalid default slugs before opening any managed file', t => {
  const dir = mkdtempSync(join(tmpdir(), 'opentv-brand-slug-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'shared'));
  const config = JSON.parse(readFileSync(join(root, 'shared/brand.json'), 'utf8'));
  for (const slug of [null, '', 'repo', './repo', '../repo', 'org/.', 'org/..', 'org/repo/path', 'org/repo?query', 'org/repo\nkey: value']) {
    config.repository.defaultSlug = slug;
    writeFileSync(join(dir, 'shared/brand.json'), JSON.stringify(config));
    assert.throws(() => brandEdits(dir), /Invalid repository\.defaultSlug/);
  }
});

test('repository resolution accepts a renamed repository and falls back on invalid paths', () => {
  assert.deepEqual(brandViteDefine({ GITHUB_REPOSITORY: 'org/renamed' }), { __OPENTV_REPO_SLUG__: '"org/renamed"' });
  for (const GITHUB_REPOSITORY of [undefined, '', 'repo', '../repo', 'org/.', 'org/repo/path', 'org/repo?query']) {
    assert.equal(resolveGitHubRepository({ GITHUB_REPOSITORY }), BRAND.repositorySlug);
  }
});

test('brand code and configuration require the release maintainers as code owners', () => {
  const lines = readFileSync(join(root, '.github/CODEOWNERS'), 'utf8').split(/\r?\n/);
  const owners = (path: string) => lines.findLast(line => line.startsWith(path + ' '))?.split(/\s+/).slice(1);
  const release = owners('/scripts/release/');
  assert.ok(release?.length);
  for (const path of ['/shared/brand.ts', '/shared/brand.json']) assert.deepEqual(owners(path), release, path);
});
