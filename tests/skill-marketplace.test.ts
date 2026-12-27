import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './helpers/browser.ts';
import { type Page } from 'puppeteer-core';
import { publishSkillCatalogToR2 } from '../scripts/publish-skills-r2.ts';
import {
  DEFAULT_SKILLS_DIR,
  distributionManifest,
  validateRepositorySkillCatalog,
} from '../scripts/skills-catalog.ts';
import { buildTurnContext } from '../server/agents/turn-context.ts';
import { createServer } from '../server/index.ts';
import { hostedApiPrefix } from '../shared/api-prefix.ts';
import { SkillStore, SkillStoreError } from '../server/skills/store.ts';
import {
  isSafeSkillRelativePath,
  SKILL_CATEGORIES,
  validateSkillCatalogManifest,
  type SkillCatalogManifest,
} from '../shared/skill-catalog.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_DIST_DIR = path.join(REPO_ROOT, 'web', 'dist');
const CHROME_PATH =
  process.env.CHROME_PATH ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

describe('OpenDesign TV Skill Marketplace MVP Tests', () => {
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

  it('validates repository skills/catalog.json schema, SHA-256 integrity, 7 tracks, MCP tools, and curated models', async () => {
    const result = await validateRepositorySkillCatalog(DEFAULT_SKILLS_DIR);
    assert.equal(result.ok, true, result.ok ? '' : result.errors.join('\n'));
    if (!result.ok) return;

    // The automatic distribution excludes community guides that users install individually.
    const distributed = distributionManifest(result.manifest).skills;
    assert.ok(distributed.length >= 12 && distributed.length <= 20, `Expected 12-20 official skills, got ${distributed.length}`);
    assert.deepEqual(distributed.map(s => s.id), result.manifest.skills.filter(s => s.author?.official).map(s => s.id));
    assert.ok(result.fileCount > result.skillCount, 'Expected multi-file skill packages with references/');

    const presentCategories = new Set(result.manifest.skills.map((s) => s.category));
    for (const cat of SKILL_CATEGORIES) {
      assert.ok(presentCategories.has(cat), `Expected at least one skill in category "${cat}"`);
    }

    // Every official skill ships with a 16:9 WebP cover tracked in files[]
    for (const skill of result.manifest.skills) {
      assert.equal(skill.coverImage, 'assets/cover.webp', `Skill "${skill.id}" should declare assets/cover.webp`);
      const coverEntry = skill.files.find((f) => f.path === 'assets/cover.webp');
      assert.ok(coverEntry && coverEntry.mediaType === 'image/webp', `Skill "${skill.id}" missing image/webp cover entry`);
    }

    // Legacy slugs preserved for backward compatibility
    const slugs = new Set(result.manifest.skills.map((s) => s.resourceSlug));
    assert.ok(slugs.has('director'));
    assert.ok(slugs.has('short-drama'));
    assert.ok(slugs.has('comic-drama'));

    // Path safety checks
    assert.equal(isSafeSkillRelativePath('SKILL.md'), true);
    assert.equal(isSafeSkillRelativePath('references/camera-grammar.md'), true);
    assert.equal(isSafeSkillRelativePath('../package.json'), false);
    assert.equal(isSafeSkillRelativePath('.env'), false);
    assert.equal(isSafeSkillRelativePath('references/.secret.md'), false);
    assert.equal(isSafeSkillRelativePath('script.sh'), false);
    assert.equal(isSafeSkillRelativePath('/etc/passwd'), false);
    assert.equal(isSafeSkillRelativePath('a\\b.md'), false);

    // Schema rejects duplicate ids & malformed manifests
    const badCheck = validateSkillCatalogManifest({ schemaVersion: 2 });
    assert.equal(badCheck.ok, false);
  });

  it('mounts the complete Stage 3D blocking guide alongside choreography only after installation', async () => {
    const root = await makeTempDir('opentv-blocking-');
    const userHome = path.join(root, 'user');
    const store = new SkillStore({
      repoSkillsDir: DEFAULT_SKILLS_DIR,
      homeDir: path.join(root, 'state'),
      sourceMode: 'repository',
      env: { HOME: userHome, USERPROFILE: userHome },
    });
    const id = 'stage3d-action-blocking';
    const request = '/stage-blocking Rehearse a near miss.';
    assert.deepEqual((await store.buildMountedSkillsContext([], request)).skills, []);
    await store.installSkillsToHost({ skillIds: [id] });
    const mounted = await store.buildMountedSkillsContext(['action-choreography-director'], request);
    assert.equal(mounted.skills.find(skill => skill.id === id)?.executionBoundary, 'canvas-confirm');
    const guide = await readFile(path.join(DEFAULT_SKILLS_DIR, id, 'SKILL.md'), 'utf8');
    assert.ok(mounted.promptBlock.includes(guide.trim()));
  });

  it('supports hosted R2/CDN catalog fetch, SHA-256 tamper rejection, offline disk cache, and cold bundled fallback', async () => {
    const repoCheck = await validateRepositorySkillCatalog(DEFAULT_SKILLS_DIR);
    assert.equal(repoCheck.ok, true);
    if (!repoCheck.ok) return;

    const hostedObjects = new Map<string, Buffer>();
    for (const skill of repoCheck.manifest.skills) {
      for (const file of skill.files) {
        const bytes = await readFile(path.join(DEFAULT_SKILLS_DIR, skill.id, file.path));
        hostedObjects.set(file.sha256, bytes);
      }
    }

    let tamperNextBlob = false;
    let hostedManifest: SkillCatalogManifest;

    const server: Server = createHttpServer((req, res) => {
      const reqPath = new URL(req.url || '/', 'http://127.0.0.1').pathname;
      if (reqPath === '/open-tv/skills/main/catalog.json') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(hostedManifest));
        return;
      }
      if (reqPath.startsWith('/open-tv/skills/objects/')) {
        const hash = reqPath.slice('/open-tv/skills/objects/'.length);
        const bytes = hostedObjects.get(hash);
        if (!bytes) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
        res.end(tamperNextBlob ? Buffer.from('TAMPERED CONTENT') : bytes);
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as AddressInfo;
    const origin = `http://127.0.0.1:${addr.port}`;
    hostedManifest = {
      ...repoCheck.manifest,
      hostedBaseUrl: `${origin}/open-tv/skills`,
    };
    const catalogUrl = `${origin}/open-tv/skills/main/catalog.json`;
    const homeDir = await makeTempDir('opentv-hosted-home-');
    const emptyRepoDir = await makeTempDir('opentv-empty-repo-');

    try {
      const store = new SkillStore({
        repoSkillsDir: emptyRepoDir,
        homeDir,
        sourceMode: 'hosted',
        hostedCatalogUrl: catalogUrl,
      });

      const listed = await store.listCatalog();
      assert.equal(listed.source.mode, 'hosted');
      assert.equal(listed.source.stale, false);
      assert.equal(listed.skills.length, repoCheck.manifest.skills.filter(s => s.author?.official === true).length);

      // Tampered remote blob MUST fail SHA-256 integrity verification
      tamperNextBlob = true;
      await assert.rejects(
        () => store.readSkillFileBytes('cinematic-shot-designer', 'SKILL.md'),
        /SHA-256 verification failed/i,
      );
      tamperNextBlob = false;

      // Valid fetch caches blob to disk
      const detail = await store.getSkillDetail('cinematic-shot-designer', 'references/camera-grammar.md');
      assert.equal(detail.origin, 'hosted');
      assert.ok(detail.markdown.includes('Cinematic Shot Designer'));
      assert.ok(
        (detail.fileContents?.['references/camera-grammar.md'] ?? '').includes('Shot Scale & Lens Pairing'),
      );

      // Cross-origin hostedBaseUrl pivot MUST be rejected (prevents SSRF to loopback/foreign hosts)
      const ssrfHome = await makeTempDir('opentv-ssrf-home-');
      const ssrfStore = new SkillStore({
        repoSkillsDir: emptyRepoDir,
        homeDir: ssrfHome,
        sourceMode: 'hosted',
        hostedCatalogUrl: 'https://releases.open-design.ai/open-tv/skills/main/catalog.json',
        fetcher: (async (input: string | URL) => {
          const url = String(input);
          if (url.endsWith('/catalog.json')) {
            return new Response(
              JSON.stringify({
                ...repoCheck.manifest,
                hostedBaseUrl: 'http://127.0.0.1:41730/secret',
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          throw new Error(`Unexpected SSRF fetch to ${url}`);
        }) as typeof fetch,
      });
      await ssrfStore.listCatalog({ refresh: true });
      await assert.rejects(
        () => ssrfStore.readSkillFileBytes('cinematic-shot-designer', 'SKILL.md'),
        /does not match catalog origin/i,
      );
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }

    // Now server is offline: a fresh SkillStore with same homeDir serves offline disk cache
    const offlineStore = new SkillStore({
      repoSkillsDir: emptyRepoDir,
      homeDir,
      sourceMode: 'hosted',
      hostedCatalogUrl: catalogUrl,
    });
    const offlineList = await offlineStore.listCatalog({ refresh: true });
    assert.equal(offlineList.source.mode, 'cached');
    assert.equal(offlineList.source.stale, true);
    assert.ok(offlineList.source.warning?.includes('offline disk cache'));
    assert.equal(offlineList.skills.length, repoCheck.manifest.skills.filter(s => s.author?.official === true).length);

    const cachedFile = await offlineStore.readSkillFileBytes('cinematic-shot-designer', 'SKILL.md');
    assert.ok(cachedFile.bytes.toString('utf8').includes('Cinematic Shot Designer'));

    // Cold offline start with NO cache falls back gracefully to bundled repository skills
    const coldHome = await makeTempDir('opentv-cold-home-');
    const coldStore = new SkillStore({
      repoSkillsDir: DEFAULT_SKILLS_DIR,
      homeDir: coldHome,
      sourceMode: 'hosted',
      hostedCatalogUrl: catalogUrl,
    });
    const coldList = await coldStore.listCatalog({ refresh: true });
    assert.equal(coldList.source.mode, 'bundled-fallback');
    assert.equal(coldList.source.stale, true);
    assert.equal(coldList.skills.length, repoCheck.manifest.skills.length);
  });

  it('publishes immutable blobs, snapshot, and moving pointer in scripts/publish-skills-r2.ts with readback verification', async () => {
    const commit = 'abcdef1234567890abcdef1234567890abcdef12';

    // 1. Dry-run succeeds with no credentials or network
    const dryRes = await publishSkillCatalogToR2({
      skillsDir: DEFAULT_SKILLS_DIR,
      commit,
      endpoint: '',
      bucket: '',
      dryRun: true,
    });
    assert.equal(dryRes.ok, true);
    assert.equal(dryRes.dryRun, true);
    assert.ok(dryRes.uploadedObjects.length >= 18);
    assert.ok(dryRes.snapshotUrl.includes(`/snapshots/${commit}/catalog.json`));
    assert.ok(dryRes.pointerUrl?.endsWith('/main/catalog.json'));

    // 2. Full mocked R2 publish + public HTTP readback check + HTTP 412 idempotency
    const bucketStore = new Map<string, { body: Buffer; contentType: string; cacheControl: string; ifNoneMatch: boolean }>();
    const awsCalls: string[][] = [];

    const mockOrigin = 'https://releases.open-design.ai';
    const fakeExecute = async (cmd: string, args: string[]) => {
      assert.equal(cmd, 'aws');
      awsCalls.push(args);
      const key = args[args.indexOf('--key') + 1]!;
      const bodyPath = args[args.indexOf('--body') + 1]!;
      const cacheControl = args[args.indexOf('--cache-control') + 1]!;
      const ifNoneMatch = args.includes('--if-none-match');
      if (ifNoneMatch && bucketStore.has(key)) {
        throw new Error('An error occurred (PreconditionFailed) when calling PutObject (412)');
      }
      bucketStore.set(key, {
        body: await readFile(bodyPath),
        contentType: args[args.indexOf('--content-type') + 1]!,
        cacheControl,
        ifNoneMatch,
      });
      return '{"ETag":"mock"}';
    };

    const fakeFetcher = (async (input: string | URL) => {
      const url = new URL(String(input));
      const key = url.pathname.replace(/^\/+/, '');
      const stored = bucketStore.get(key);
      if (!stored) return new Response('Not Found', { status: 404 });
      return new Response(new Uint8Array(stored.body), { headers: { 'Content-Type': stored.contentType } });
    }) as typeof fetch;

    const liveRes = await publishSkillCatalogToR2(
      {
        skillsDir: DEFAULT_SKILLS_DIR,
        commit,
        endpoint: 'https://demoaccount.r2.cloudflarestorage.com/',
        bucket: 'opentv-public-releases',
        publicOrigin: mockOrigin,
        prefix: 'open-tv/skills',
        channel: 'main',
        promote: true,
        dryRun: false,
      },
      {
        execute: fakeExecute,
        fetcher: fakeFetcher,
        currentMainCommit: async () => commit,
      },
    );
    assert.equal(liveRes.ok, true);
    assert.equal(liveRes.dryRun, false);
    assert.ok(bucketStore.has('open-tv/skills/main/catalog.json'));
    assert.equal(
      bucketStore.get('open-tv/skills/main/catalog.json')?.cacheControl,
      'no-cache, max-age=0, must-revalidate',
    );
    assert.equal(
      bucketStore.get(`open-tv/skills/snapshots/${commit}/catalog.json`)?.cacheControl,
      'public, max-age=31536000, immutable',
    );

    // Re-running same commit reuses immutable objects via HTTP 412 without throwing
    const replayRes = await publishSkillCatalogToR2(
      {
        skillsDir: DEFAULT_SKILLS_DIR,
        commit,
        endpoint: 'https://demoaccount.r2.cloudflarestorage.com/',
        bucket: 'opentv-public-releases',
        publicOrigin: mockOrigin,
        prefix: 'open-tv/skills',
        channel: 'main',
        promote: true,
        dryRun: false,
      },
      {
        execute: fakeExecute,
        fetcher: fakeFetcher,
        currentMainCommit: async () => commit,
      },
    );
    assert.equal(replayRes.ok, true);

    // Promoting a stale commit to main must be rejected
    await assert.rejects(
      () =>
        publishSkillCatalogToR2(
          {
            skillsDir: DEFAULT_SKILLS_DIR,
            commit,
            endpoint: 'https://demoaccount.r2.cloudflarestorage.com/',
            bucket: 'opentv-public-releases',
            publicOrigin: mockOrigin,
            prefix: 'open-tv/skills',
            channel: 'main',
            promote: true,
            dryRun: false,
          },
          {
            execute: fakeExecute,
            fetcher: fakeFetcher,
            currentMainCommit: async () => '9999999999999999999999999999999999999999',
          },
        ),
      /stale commit/i,
    );
  });

  it('enforces path security on custom import, ownership protection on host install, dynamic MCP resources, and Agent mounting', async () => {
    const tmpRoot = await makeTempDir('opentv-skill-api-');
    const projectsDir = path.join(tmpRoot, 'projects');
    const cfgDir = path.join(tmpRoot, 'cfg');
    const skillHome = path.join(tmpRoot, 'opentv-home');
    const fakeUserHome = path.join(tmpRoot, 'user-home');
    await mkdir(fakeUserHome, { recursive: true });

    const isolatedEnv: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: fakeUserHome,
      USERPROFILE: fakeUserHome,
      CLAUDE_CONFIG_DIR: path.join(fakeUserHome, '.claude'),
    };

    const skillStore = new SkillStore({
      repoSkillsDir: DEFAULT_SKILLS_DIR,
      homeDir: skillHome,
      sourceMode: 'repository',
      env: isolatedEnv,
    });

    const handle = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir,
      configPath: path.join(cfgDir, 'config.json'),
      templatesPath: path.join(cfgDir, 'templates.json'),
      skillStore,
      enableWatcher: false,
    });

    try {
      const { url } = await handle.listen(0, '127.0.0.1');

      // 1. GET /api/skills with search & category filtering
      const listRes = await fetch(`${url}/api/skills`);
      assert.equal(listRes.status, 200);
      const listData = (await listRes.json()) as {
        skills: Array<{ id: string; category: string; slashCommand: string; files: Array<{ path: string; sha256: string }> }>;
        source: { mode: string };
      };
      assert.equal(listData.source.mode, 'repository');
      assert.ok(listData.skills.length >= 16);

      const filmRes = await fetch(`${url}/api/skills?category=film-directing&q=camera`);
      assert.equal(filmRes.status, 200);
      const filmData = (await filmRes.json()) as { skills: Array<{ id: string }> };
      assert.ok(filmData.skills.some((s) => s.id === 'cinematic-shot-designer'));

      // 2. Detail + multi-file read + path traversal rejection
      const detailRes = await fetch(`${url}/api/skills/cinematic-shot-designer`);
      assert.equal(detailRes.status, 200);
      const detailJson = (await detailRes.json()) as { skill: { markdown: string; files: Array<{ path: string }> } };
      assert.ok(detailJson.skill.markdown.includes('Cinematic Shot Designer'));
      assert.ok(detailJson.skill.files.some((f) => f.path === 'references/camera-grammar.md'));

      const refFileRes = await fetch(
        `${url}/api/skills/cinematic-shot-designer/files?path=${encodeURIComponent('references/camera-grammar.md')}`,
      );
      assert.equal(refFileRes.status, 200);
      const refFileJson = (await refFileRes.json()) as { content: string };
      assert.ok(refFileJson.content.includes('Shot Scale & Lens Pairing'));

      const traversalRes = await fetch(
        `${url}/api/skills/cinematic-shot-designer/files?path=${encodeURIComponent('../package.json')}`,
      );
      assert.equal(traversalRes.status, 400);

      // 2a. Skill 16:9 cover image asset endpoint (ETag/304 + strict raster-only guard)
      const firstWithCover = listData.skills.find((s) => s.id === 'cinematic-shot-designer') as
        | { coverImage?: string; coverUrl?: string }
        | undefined;
      assert.equal(firstWithCover?.coverImage, 'assets/cover.webp');
      assert.ok(firstWithCover?.coverUrl?.startsWith('/api/skills/cinematic-shot-designer/asset?'));
      const coverRes = await fetch(`${url}${firstWithCover!.coverUrl}`);
      assert.equal(coverRes.status, 200);
      assert.equal(coverRes.headers.get('content-type'), 'image/webp');
      assert.equal(coverRes.headers.get('x-content-type-options'), 'nosniff');
      const etag = coverRes.headers.get('etag');
      assert.ok(etag && etag.startsWith('"'));
      const coverBytes = Buffer.from(await coverRes.arrayBuffer());
      assert.equal(coverBytes.subarray(0, 4).toString('ascii'), 'RIFF');
      assert.equal(coverBytes.subarray(8, 12).toString('ascii'), 'WEBP');

      const notModifiedRes = await fetch(`${url}${firstWithCover!.coverUrl}`, {
        headers: { 'If-None-Match': etag! },
      });
      assert.equal(notModifiedRes.status, 304);

      const nonImageAssetRes = await fetch(
        `${url}/api/skills/cinematic-shot-designer/asset?path=${encodeURIComponent('SKILL.md')}`,
      );
      assert.equal(nonImageAssetRes.status, 400);

      const svgAssetRes = await fetch(
        `${url}/api/skills/cinematic-shot-designer/asset?path=${encodeURIComponent('assets/xss.svg')}`,
      );
      assert.equal(svgAssetRes.status, 400);

      // 2b. CSRF / Content-Type & cross-origin Origin rejection on mutating endpoints
      const textPlainCsrf = await fetch(`${url}/api/skills/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: '{}',
      });
      assert.equal(textPlainCsrf.status, 415);

      const crossOriginCsrf = await fetch(`${url}/api/skills/install`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example.com',
        },
        body: JSON.stringify({ host: 'agents' }),
      });
      assert.equal(crossOriginCsrf.status, 403);

      // 2c. HTTP MCP resources/templates/list parity with Stdio MCP
      const mcpTplRes = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'resources/templates/list', params: {} }),
      });
      const mcpTplJson = (await mcpTplRes.json()) as { result?: { resourceTemplates?: Array<{ uriTemplate: string }> } };
      assert.ok(
        mcpTplJson.result?.resourceTemplates?.some((t) => t.uriTemplate === 'opentv://skills/{slug}'),
        'Expected HTTP MCP to expose opentv://skills/{slug} resource template',
      );

      // 3. Custom skill import security guards
      const badHiddenDir = path.join(tmpRoot, 'bad-hidden');
      await mkdir(badHiddenDir, { recursive: true });
      await writeFile(path.join(badHiddenDir, 'SKILL.md'), '---\nname: bad-hidden\ndescription: test\n---\n# Bad', 'utf8');
      await writeFile(path.join(badHiddenDir, '.env'), 'SECRET=1', 'utf8');
      const hiddenRes = await fetch(`${url}/api/skills/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceDir: badHiddenDir }),
      });
      assert.equal(hiddenRes.status, 400);

      const badSymlinkDir = path.join(tmpRoot, 'bad-symlink');
      await mkdir(badSymlinkDir, { recursive: true });
      await writeFile(path.join(badSymlinkDir, 'SKILL.md'), '---\nname: bad-symlink\ndescription: test\n---\n# Bad', 'utf8');
      await symlink(path.join(REPO_ROOT, 'package.json'), path.join(badSymlinkDir, 'leak.json'));
      const symRes = await fetch(`${url}/api/skills/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceDir: badSymlinkDir }),
      });
      assert.equal(symRes.status, 400);

      // 4. Valid custom multi-file skill import -> dynamically exposed in MCP resources & Agent runtime
      const customSrc = path.join(tmpRoot, 'my-custom-noir');
      await mkdir(path.join(customSrc, 'references'), { recursive: true });
      await writeFile(
        path.join(customSrc, 'SKILL.md'),
        [
          '---',
          'name: custom-noir-lighting',
          'description: Original custom film-noir chiaroscuro lighting playbook for OpenDesign TV.',
          '---',
          '',
          '# Custom Noir Lighting',
          'Use opentv_get_canvas and opentv_update_node. Never spend credits before user approval.',
        ].join('\n'),
        'utf8',
      );
      await writeFile(
        path.join(customSrc, 'references', 'shadows.md'),
        '# Shadow Ratios\nUse 8:1 key-to-fill Venetian blind patterns.\n',
        'utf8',
      );
      await writeFile(
        path.join(customSrc, 'cover.webp'),
        await readFile(path.join(DEFAULT_SKILLS_DIR, 'cinematic-shot-designer', 'assets', 'cover.webp')),
      );

      const importRes = await fetch(`${url}/api/skills/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceDir: customSrc, category: 'film-directing' }),
      });
      assert.equal(importRes.status, 201);
      const imported = (await importRes.json()) as {
        skill: { id: string; resourceUri: string; coverImage?: string; coverUrl?: string; files: unknown[] };
      };
      assert.equal(imported.skill.id, 'custom-noir-lighting');
      assert.equal(imported.skill.resourceUri, 'opentv://skills/custom-noir-lighting');
      assert.equal(imported.skill.coverImage, 'cover.webp');
      assert.ok(imported.skill.coverUrl?.startsWith('/api/skills/custom-noir-lighting/asset?'));
      assert.equal(imported.skill.files.length, 3);
      const customCoverRes = await fetch(`${url}${imported.skill.coverUrl}`);
      assert.equal(customCoverRes.status, 200);
      assert.equal(customCoverRes.headers.get('content-type'), 'image/webp');

      // Custom skill import rejects invalid executionBoundary and official slashCommand collisions
      const badBoundaryRes = await fetch(`${url}/api/skills/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceDir: customSrc, id: 'valid-custom-two', executionBoundary: 'invalid-mode' }),
      });
      assert.equal(badBoundaryRes.status, 400);

      const slashCollideRes = await fetch(`${url}/api/skills/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceDir: customSrc, id: 'shot-designer' }),
      });
      assert.equal(slashCollideRes.status, 409);

      // Dynamic MCP resources/list & resources/read include the imported custom skill
      const mcpListRes = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'resources/list', params: {} }),
      });
      const mcpListJson = (await mcpListRes.json()) as { result: { resources: Array<{ uri: string }> } };
      assert.ok(
        mcpListJson.result.resources.some((r) => r.uri === 'opentv://skills/custom-noir-lighting'),
        'Expected custom imported skill to appear dynamically in MCP resources/list',
      );

      const mcpReadRes = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'resources/read',
          params: { uri: 'opentv://skills/custom-noir-lighting' },
        }),
      });
      const mcpReadJson = (await mcpReadRes.json()) as { result?: { contents: Array<{ text: string }> } };
      assert.ok(mcpReadJson.result?.contents[0]?.text.includes('Custom Noir Lighting'));

      // 5. Disable skill via PATCH -> removed from MCP resources/list and rejected on resources/read
      const disableRes = await fetch(`${url}/api/skills/custom-noir-lighting`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      });
      assert.equal(disableRes.status, 200);

      const mcpAfterDisable = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'resources/list', params: {} }),
      });
      const mcpAfterDisableJson = (await mcpAfterDisable.json()) as { result: { resources: Array<{ uri: string }> } };
      assert.equal(
        mcpAfterDisableJson.result.resources.some((r) => r.uri === 'opentv://skills/custom-noir-lighting'),
        false,
      );

      // Re-enable before install & Agent mounting check
      await fetch(`${url}/api/skills/custom-noir-lighting`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      });

      // 6. Install to local Agent dir + ownership conflict protection
      const installRes = await fetch(`${url}/api/skills/cinematic-shot-designer/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host: 'agents' }),
      });
      assert.equal(installRes.status, 200);
      const installJson = (await installRes.json()) as { ok: boolean; skillsDirectory: string; installedSkills: string[] };
      assert.equal(installJson.ok, true);
      assert.deepEqual(installJson.installedSkills, ['cinematic-shot-designer']);
      const installedRefPath = path.join(
        installJson.skillsDirectory,
        'cinematic-shot-designer',
        'references',
        'camera-grammar.md',
      );
      assert.equal(existsSync(installedRefPath), true);
      assert.equal(
        existsSync(path.join(installJson.skillsDirectory, 'cinematic-shot-designer', 'opentv-install.json')),
        true,
      );

      // Foreign non-OpenTV skill folder must reject with 409 unless force=true
      const foreignDir = path.join(fakeUserHome, '.claude', 'skills', 'opentv-director');
      await mkdir(foreignDir, { recursive: true });
      await writeFile(path.join(foreignDir, 'SKILL.md'), '# Foreign user skill', 'utf8');
      const conflictRes = await fetch(`${url}/api/skills/opentv-director/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host: 'claude' }),
      });
      assert.equal(conflictRes.status, 409);

      // 7. SkillStore + buildTurnContext mount explicit skillIds & inline /slash commands, ignore Unix paths, and enforce plan-only
      const { project, canvas } = await handle.store.createProject({ name: 'Skill Mount Test' });
      const mounted = await handle.agentRuntime.skillStore.buildMountedSkillsContext(
        ['custom-noir-lighting'],
        '/shot-designer 雨夜地铁站台分别戏',
      );
      assert.ok(mounted.promptBlock.includes('cinematic-shot-designer'));
      assert.ok(mounted.promptBlock.includes('custom-noir-lighting'));
      assert.ok(mounted.promptBlock.includes('boundary="plan-only"'));
      assert.equal(mounted.enforcePlanOnly, false);

      const turnXml = buildTurnContext({
        project,
        canvas,
        mode: mounted.enforcePlanOnly ? 'plan' : 'auto',
        skills: mounted.promptBlock,
        references: [],
        query: '/shot-designer 雨夜地铁站台分别戏',
      });
      assert.ok(turnXml.includes('<mounted_skills>'));
      assert.ok(turnXml.includes('&lt;opentv_skill '));
      assert.ok(turnXml.includes('cinematic-shot-designer'));

      // Pure plan-only mounted skill enforces read-only plan mode; Unix path /director/notes.md does NOT falsely mount /director
      const planOnlyMounted = await handle.agentRuntime.skillStore.buildMountedSkillsContext(
        ['cinematic-shot-designer'],
        '请参考 /director/notes.md 里的草稿',
      );
      assert.equal(planOnlyMounted.enforcePlanOnly, true);
      assert.equal(planOnlyMounted.promptBlock.includes('id="opentv-director"'), false);

      // Hosted API prefix mirrors standalone /api/skills read endpoints
      const hostedPrefixRes = await fetch(`${url}${hostedApiPrefix}/skills`);
      assert.equal(hostedPrefixRes.status, 200);
      const hostedPrefixJson = (await hostedPrefixRes.json()) as { skills: unknown[] };
      assert.ok(hostedPrefixJson.skills.length >= 16);

      // Hosted mode (canAccessProject provided) hides host-local custom skills/hosts and blocks mutations with 403
      const hostedHandle = await createServer({
        port: 0,
        host: '127.0.0.1',
        projectsDir: path.join(tmpRoot, 'hosted-projects'),
        configPath: path.join(tmpRoot, 'hosted-config.json'),
        templatesPath: path.join(tmpRoot, 'hosted-templates.json'),
        skills: { repoSkillsDir: DEFAULT_SKILLS_DIR, homeDir: skillStore.homeDir, sourceMode: 'repository' },
        enableWatcher: false,
        canAccessProject: () => true,
      });
      try {
        const hostedServer = await hostedHandle.listen(0, '127.0.0.1');
        const hostedListRes = await fetch(`${hostedServer.url}${hostedApiPrefix}/skills`);
        assert.equal(hostedListRes.status, 200);
        const hostedListJson = (await hostedListRes.json()) as {
          skills: Array<{ id: string; origin: string }>;
          hosts: unknown[];
        };
        assert.equal(hostedListJson.skills.some((s) => s.id === 'custom-noir-lighting'), false);
        assert.deepEqual(hostedListJson.hosts, []);
        const hostedCustomDetail = await fetch(`${hostedServer.url}${hostedApiPrefix}/skills/custom-noir-lighting`);
        assert.equal(hostedCustomDetail.status, 404);
        const hostedImportRes = await fetch(`${hostedServer.url}${hostedApiPrefix}/skills/import`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sourceDir: customSrc }),
        });
        assert.equal(hostedImportRes.status, 403);
        const hostedInstallRes = await fetch(`${hostedServer.url}${hostedApiPrefix}/skills/install`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ host: 'agents' }),
        });
        assert.equal(hostedInstallRes.status, 403);
      } finally {
        await hostedHandle.close();
      }

      // Direct fetch without a loopback peer socket fails closed with 403
      const noPeerRes = await handle.app.fetch(
        new Request('http://127.0.0.1/api/skills/install', {
          method: 'POST',
          headers: { Host: '127.0.0.1:41730', 'Content-Type': 'application/json' },
          body: JSON.stringify({ host: 'agents' }),
        }),
      );
      assert.equal(noPeerRes.status, 403);

      // Batch install rejects invalid JSON/types with 400 and treats explicit [] as a no-op (never install-all)
      const badJsonInstall = await fetch(`${url}/api/skills/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{bad',
      });
      assert.equal(badJsonInstall.status, 400);
      const badTypeInstall = await fetch(`${url}/api/skills/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skillIds: 'opentv-director' }),
      });
      assert.equal(badTypeInstall.status, 400);
      const emptyInstall = await fetch(`${url}/api/skills/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skillIds: [], host: 'agents' }),
      });
      assert.equal(emptyInstall.status, 200);
      const emptyInstallJson = (await emptyInstall.json()) as { installedSkills: string[] };
      assert.deepEqual(emptyInstallJson.installedSkills, []);

      // Ordinary text without explicit skillIds or /slash does not touch hosted catalog; unreadable explicit skill fails closed
      let fetchCalls = 0;
      const offlineStore = new SkillStore({
        repoSkillsDir: path.join(tmpRoot, 'no-repo-skills'),
        homeDir: path.join(tmpRoot, 'offline-home'),
        sourceMode: 'hosted',
        hostedCatalogUrl: 'https://releases.open-design.ai/open-tv/skills/main/catalog.json',
        fetcher: async () => {
          fetchCalls += 1;
          throw new Error('offline');
        },
      });
      const plainMounted = await offlineStore.buildMountedSkillsContext([], '帮我把分镜切得更紧凑');
      assert.equal(fetchCalls, 0);
      assert.equal(plainMounted.promptBlock, '');
      await assert.rejects(
        () => skillStore.buildMountedSkillsContext(['nonexistent-plan-skill'], 'hello'),
        SkillStoreError,
      );

      // Arbitrary skillsDirectory passed via HTTP is ignored (never writes outside host dir)
      const victimDir = path.join(tmpRoot, 'victim-dir');
      await mkdir(path.join(victimDir, 'cinematic-shot-designer'), { recursive: true });
      await writeFile(path.join(victimDir, 'cinematic-shot-designer', 'keep.txt'), 'safe', 'utf8');
      await fetch(`${url}/api/skills/cinematic-shot-designer/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host: 'agents', skillsDirectory: victimDir, force: true }),
      });
      assert.equal(await readFile(path.join(victimDir, 'cinematic-shot-designer', 'keep.txt'), 'utf8'), 'safe');

      // 8. Delete custom skill works; deleting official skill is rejected
      const delCustom = await fetch(`${url}/api/skills/custom-noir-lighting`, { method: 'DELETE' });
      assert.equal(delCustom.status, 200);
      const delOfficial = await fetch(`${url}/api/skills/opentv-director`, { method: 'DELETE' });
      assert.equal(delOfficial.status, 404);
    } finally {
      await handle.close();
    }
  });

  async function refreshFromMarket(page: Page) {
    await page.click('[data-testid="skills-more-menu"]');
    await page.waitForSelector('[role="menuitem"]');
    await page.evaluate(() => {
      const refresh = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
        .find(item => /Refresh catalog|刷新技能目录/.test(item.textContent ?? ''));
      refresh!.click();
    });
  }

  it('shows the live catalog when a manual refresh overlaps the initial marketplace read in either order', { timeout: 30_000 }, async t => {
    if (!existsSync(path.join(WEB_DIST_DIR, 'index.html')) || !existsSync(CHROME_PATH)) {
      t.skip('Requires built web/dist and local Chrome binary');
      return;
    }
    const catalog: SkillCatalogManifest = JSON.parse(await readFile(path.join(DEFAULT_SKILLS_DIR, 'catalog.json'), 'utf8'));
    catalog.generatedAt = new Date(Date.parse(catalog.generatedAt) + 1000).toISOString();
    catalog.catalogVersion = 'online-revision';
    const first = catalog.skills[0]!;
    first.titleZh = first.titleEn = 'Online revision';
    const browser = await launchBrowser(t, { executablePath: CHROME_PATH, args: ['--no-sandbox', '--disable-gpu'] });
    for (const scenario of ['manual-fallback', 'manual-success', 'automatic-fallback']) {
      const root = await makeTempDir('opentv-skills-overlap-');
      const initial = Promise.withResolvers<Response>();
      const manual = Promise.withResolvers<Response>();
      const bothStarted = Promise.withResolvers<void>();
      let calls = 0;
      const skillStore = new SkillStore({
        homeDir: path.join(root, 'home'),
        env: { HOME: root, OPENTV_DESKTOP_APP: '1', OPENTV_DESKTOP_PACKAGED: '1' },
        fetcher: async () => {
          if (++calls === 1) return initial.promise;
          bothStarted.resolve();
          return manual.promise;
        },
      });
      const server = await createServer({
        port: 0, projectsDir: path.join(root, 'projects'), configPath: path.join(root, 'config.json'),
        templatesPath: path.join(root, 'templates.json'), webDistDir: WEB_DIST_DIR, skillStore, enableWatcher: false,
      });
      const { url } = await server.listen(0, '127.0.0.1');
      const page = await browser.newPage();
      try {
        page.setDefaultTimeout(5000);
        await page.goto(url + '/skills', { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('[data-testid="skills-more-menu"]');
        const loaded = page.waitForResponse(r => r.url() === url + '/api/skills');
        const synced = page.waitForResponse(r => r.url() === url + '/api/skills/sync');
        await refreshFromMarket(page);
        await bothStarted.promise;
        const offline = new Response(null, { status: 503 });
        if (scenario === 'automatic-fallback') {
          initial.resolve(offline);
          assert.equal((await (await loaded).json()).source.mode, 'bundled-fallback');
          await page.waitForSelector('[data-testid="skill-card-' + first.id + '"]');
          manual.resolve(Response.json(catalog));
        } else {
          manual.resolve(scenario === 'manual-success' ? Response.json(catalog) : offline);
          await page.waitForFunction(success => success
            ? /Skills catalog synced|技能目录已同步/.test(document.body.innerText)
            : /Showing bundled skills|已显示内置技能/.test(document.body.innerText), {}, scenario === 'manual-success');
          initial.resolve(scenario === 'manual-success' ? offline : Response.json(catalog));
          assert.equal((await (await loaded).json()).source.mode, 'hosted');
        }
        const syncResult = await (await synced).json();
        assert.equal(syncResult.source.mode, scenario === 'manual-fallback' ? 'bundled-fallback' : 'hosted');
        const selected = await skillStore.listCatalog();
        assert.equal(selected.source.mode, 'hosted');
        await page.waitForFunction((id, title) =>
          document.querySelector('[data-testid="skill-card-' + id + '"]')?.textContent?.includes(title) &&
          !/Showing bundled skills|已显示内置技能/.test(document.body.innerText), { timeout: 2000 }, first.id, selected.skills[0]!.titleEn);
        assert.equal(calls, 2);
      } finally {
        initial.resolve(new Response(null, { status: 503 }));
        manual.resolve(new Response(null, { status: 503 }));
        await page.close();
        await server.close();
      }
    }
  });

  it('renders /skills Marketplace UI, filters, previews multi-file source, and mounts / skills in Home Composer in headless Chrome', async (t) => {
    const indexPath = path.join(WEB_DIST_DIR, 'index.html');
    if (!existsSync(indexPath) || !existsSync(CHROME_PATH)) {
      t.skip('Requires built web/dist and local Chrome binary');
      return;
    }

    const tmpRoot = await makeTempDir('opentv-skills-ui-');
    const skillStore = new SkillStore({
      repoSkillsDir: DEFAULT_SKILLS_DIR,
      homeDir: path.join(tmpRoot, 'opentv-home'),
      sourceMode: 'hosted',
      fetcher: async () => { throw new Error('offline'); },
      env: {
        ...process.env,
        HOME: path.join(tmpRoot, 'user-home'),
        USERPROFILE: path.join(tmpRoot, 'user-home'),
      },
    });

    const handle = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir: path.join(tmpRoot, 'projects'),
      configPath: path.join(tmpRoot, 'config.json'),
      templatesPath: path.join(tmpRoot, 'templates.json'),
      webDistDir: WEB_DIST_DIR,
      skillStore,
      enableWatcher: false,
    });

    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await launchBrowser(t, {
      executablePath: CHROME_PATH,
      headless: true,
      args: ['--no-sandbox', '--disable-gpu'],
    });

    const pageErrors: string[] = [];
    const http500s: string[] = [];

    t.after(() => handle.close());
    {
      const page = await browser.newPage();
      await page.setViewport({ width: 1366, height: 860 });
      page.on('pageerror', (err) => pageErrors.push(err instanceof Error ? err.message : String(err)));
      page.on('response', (res) => {
        if (res.status() >= 500) http500s.push(`${res.status()} ${res.url()}`);
      });

      // 1. Open /skills directly and verify cards & 16:9 covers render cleanly
      await page.goto(`${url}/skills`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="skills-grid"]', { timeout: 10_000 });
      const cardCount = await page.$$eval('[data-testid^="skill-card-"]', (els) => els.length);
      assert.ok(cardCount >= 16, `Expected >= 16 skill cards, rendered ${cardCount}`);
      await page.waitForFunction(
        () => {
          const imgs = Array.from(document.querySelectorAll('[data-testid^="skill-cover-"] img'));
          return imgs.length >= 16 && imgs.every((img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0);
        },
        { timeout: 10_000 },
      );

      const community = 'romance-reaction-pacing';
      const installed = path.join(tmpRoot, 'user-home', '.agents', 'skills', community, 'SKILL.md');
      const credit = /(?:社区投稿|Community) · YichengQiao/;
      assert.match(await page.$eval(`[data-testid="skill-card-${community}"]`, el => el.textContent ?? ''), credit);
      await page.click(`[data-testid="skill-detail-btn-${community}"]`);
      await page.waitForSelector('[data-testid="skill-guide"]');
      assert.match(await page.$eval('[data-testid="skill-guide"]', el => el.textContent ?? ''), credit);
      await page.click('[data-testid="skill-source-details"] summary');
      await page.click('[data-testid="skill-view-mode-raw"]');
      const source = await page.$eval('[data-testid="skill-source-code"]', el => el.textContent);
      assert.equal(source, await readFile(path.join(DEFAULT_SKILLS_DIR, community, 'SKILL.md'), 'utf8'));
      assert.ok(!existsSync(installed));
      await page.click('[data-testid="skill-install"]');
      await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('[data-testid="skill-detail-use-btn"]')?.disabled);
      assert.equal(await readFile(installed, 'utf8'), source);
      await page.keyboard.press('Escape');

      await page.click(`[data-testid="skill-detail-btn-${community}"]`);
      await page.waitForSelector('[data-testid="skill-install"]');
      // An external edit after opening the detail must lead from 409 to confirmation.
      await writeFile(installed, 'my local guide');
      const conflict = page.waitForResponse(res => res.url().endsWith('/install') && res.status() === 409);
      await page.click('[data-testid="skill-install"]');
      await conflict;
      await page.waitForSelector('[data-testid="skill-overwrite-dialog"][open]', { timeout: 5000 });
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'skill-keep');
      await page.click('[data-testid="skill-keep"]');
      assert.equal(await readFile(installed, 'utf8'), 'my local guide');
      assert.match(await page.$eval('[data-testid="skill-install"]', el => el.textContent ?? ''), /覆盖并更新|Overwrite and update/);
      await page.click('[data-testid="skill-install"]');
      await page.waitForSelector('[data-testid="skill-overwrite-dialog"][open]');
      await page.click('[data-testid="skill-replace"]');
      await page.waitForFunction(() => /重新同步|Re-sync/.test(document.querySelector('[data-testid="skill-install"]')?.textContent ?? ''));
      assert.equal(await readFile(installed, 'utf8'), source);
      await page.keyboard.press('Escape');

      // A successful HTTP response can still mean that the live refresh failed.
      await refreshFromMarket(page);
      await page.waitForFunction(() => /Showing bundled skills|已显示内置技能/.test(document.body.innerText), { timeout: 3000 });

      // 2. Filter by category & search
      await page.click('[data-testid="skills-cat-film"]');
      const filmCount = await page.$$eval('[data-testid^="skill-card-"]', (els) => els.length);
      assert.ok(filmCount >= 3 && filmCount < cardCount);

      await page.type('[data-testid="skills-search-input"]', 'shot-designer');
      await page.waitForSelector('[data-testid="skill-card-cinematic-shot-designer"]', { timeout: 5_000 });

      // 3. Open Detail Modal, verify hero cover & plain-language guide, then expand source files & verify rendered Markdown
      await page.click('[data-testid="skill-detail-btn-cinematic-shot-designer"]');
      await page.waitForSelector('[data-testid="skill-detail-modal"]', { timeout: 10_000 });
      await page.waitForSelector('[data-testid="skill-detail-cover"] img', { timeout: 5_000 });
      await page.waitForSelector('[data-testid="skill-guide"]', { timeout: 5_000 });
      const sourceOpenByDefault = await page.$eval(
        '[data-testid="skill-source-details"]',
        (el) => (el as HTMLDetailsElement).open,
      );
      assert.equal(sourceOpenByDefault, false, 'Raw prompt/source files should start collapsed by default');
      await page.click('[data-testid="skill-source-details"] summary');
      const coverTabCount = await page.$$eval('[data-testid="skill-file-tab-assets/cover.webp"]', (els) => els.length);
      assert.equal(coverTabCount, 0, 'Binary cover image should not appear in text source file tabs');
      const mdCheck = await page.evaluate(() => {
        const preview = document.querySelector('[data-testid="skill-source-preview"]');
        return {
          hasFrontmatter: Boolean(preview?.querySelector('[data-testid="skill-md-frontmatter"]')),
          h1Count: preview?.querySelectorAll('h1').length ?? 0,
          h2Count: preview?.querySelectorAll('h2').length ?? 0,
          listCount: preview?.querySelectorAll('ul, ol').length ?? 0,
          hasRawHashPrefix: (preview?.textContent || '').includes('## 1.'),
        };
      });
      assert.equal(mdCheck.hasFrontmatter, true, 'Expected structured YAML frontmatter card in preview mode');
      assert.ok(mdCheck.h1Count >= 1 && mdCheck.h2Count >= 2, `Expected rendered headings, got ${JSON.stringify(mdCheck)}`);
      assert.ok(mdCheck.listCount >= 1, 'Expected rendered Markdown lists');
      assert.equal(mdCheck.hasRawHashPrefix, false, 'Rendered Markdown should not show raw ## heading tokens');

      await page.waitForSelector('[data-testid="skill-file-tab-references/camera-grammar.md"]', { timeout: 5_000 });
      await page.click('[data-testid="skill-file-tab-references/camera-grammar.md"]');
      await page.waitForFunction(
        () =>
          (document.querySelector('[data-testid="skill-source-preview"]')?.textContent || '').includes('Shot Scale') &&
          (document.querySelectorAll('[data-testid="skill-source-preview"] table').length ?? 0) >= 1,
        { timeout: 5_000 },
      );

      // Verify toggling to Raw mode displays verbatim Markdown source
      await page.click('[data-testid="skill-view-mode-raw"]');
      await page.waitForSelector('[data-testid="skill-source-code"]', { timeout: 5_000 });
      const rawText = await page.$eval('[data-testid="skill-source-code"]', (el) => el.textContent || '');
      assert.ok(rawText.includes('# '), 'Raw view should preserve literal Markdown source');

      // 4. Click "Mount in Studio Chat" -> navigates to Home with mounted skill chip!
      await page.click('[data-testid="skill-detail-use-btn"]');
      await page.waitForSelector('[data-testid="home-view"]', { timeout: 10_000 });
      await page.waitForSelector('[data-testid="home-mounted-skill-cinematic-shot-designer"]', { timeout: 5_000 });

      // 5. Open / slash picker in Home Composer and mount a second skill
      await page.click('[data-testid="home-slash-btn"]');
      await page.waitForSelector('[data-testid="home-slash-popover"]', { timeout: 5_000 });
      await page.click('[data-testid="home-slash-skill-canvas-asset-wiring-auditor"]');
      await page.waitForSelector('[data-testid="home-mounted-skill-canvas-asset-wiring-auditor"]', { timeout: 5_000 });

      assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
      assert.deepEqual(http500s, [], `Unexpected HTTP 500s: ${http500s.join('; ')}`);
    }
  });
});
