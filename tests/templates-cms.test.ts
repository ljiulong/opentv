import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import { parseLink } from '../desktop/src/activation.ts';
import {
  allowedTemplateMediaOrigins,
  DEFAULT_PRISM_OPENTV_RESOURCE_ID,
  mapPrismPublicationToTemplates,
  MAX_TEMPLATE_CREATION_PROMPT_CHARS,
  OPENTV_PRISM_PAGE_ID,
  sanitizeExternalHttpUrl,
} from '../shared/prism-templates.ts';
import { resolveTrackingWorkIdFromPath, toTrackingWorkId } from '../shared/tracking-config.ts';
import { WORKFLOW_TEMPLATE_CATEGORIES } from '../shared/types.ts';
import { NATIVE_AGENT_TOOLS } from '../server/agents/runtime.ts';
import { OPENTV_MCP_TOOLS } from '../server/mcp/tools.ts';
import {
  filterVisibleCategories,
  formatModelLabel,
  normalizeCreationPrompt,
  resolveTemplateMode,
  shouldShowWorkflowNodes,
} from '../web/src/components/home/templateHelpers.ts';
import { checkRepositoryStorage } from '../scripts/check-repository-storage.ts';
import {
  buildDeterministicZip,
  checkTemplateIndex,
  stageTemplatesCatalog,
} from '../scripts/template-publication.ts';
import { exportProjectZip, importProjectZip } from '../server/projects/archive.ts';
import { loadRepositoryTemplates, PrismTemplateCatalog } from '../server/projects/prism-templates.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { TemplateStore } from '../server/projects/templates.ts';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

describe('OpenDesign TV Template CMS + Storage Guardrails', () => {
  const tempDirs: string[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  after(async () => {
    await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('passes storage check and template index validation on the repository', async () => {
    const storage = checkRepositoryStorage(REPO_ROOT);
    assert.deepEqual(storage.errors, []);
    assert.ok(storage.gitBytes > 0);
    const templates = await checkTemplateIndex(REPO_ROOT);
    assert.ok(templates.total >= 4, `Expected >= 4 starter templates, got ${templates.total}`);
  });

  it('checks staged LFS rules against unchanged blobs in both directions, regardless of size', async () => {
    const repo = await makeTempDir('opentv-lfs-');
    const git = (...args: string[]) => execFileAsync('git', args, { cwd: repo });
    await git('init', '-b', 'main');
    const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${sha256(Buffer.from('abc'))}\nsize 3\n`;
    await writeFile(path.join(repo, 'small.glb'), 'abc');
    await writeFile(path.join(repo, 'media.mp4'), pointer);
    await git('add', 'small.glb', 'media.mp4');
    await git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'add fixtures');

    const attrs = path.join(repo, '.gitattributes');
    await writeFile(attrs, '*.glb filter=lfs -text\n');
    await git('add', '.gitattributes');
    await writeFile(attrs, '*.mp4 filter=lfs -text\n');
    const { errors } = checkRepositoryStorage(repo);
    assert.equal(errors.length, 2);
    assert.ok(errors.some(error => /small\.glb: .*raw Git blob/.test(error)));
    assert.ok(errors.some(error => /media\.mp4: LFS pointer missing filter=lfs/.test(error)));

    await git('add', '.gitattributes');
    const fixed = checkRepositoryStorage(repo);
    assert.deepEqual(fixed.errors, []);
    assert.equal(fixed.lfsFiles, 1);
  });

  it('rejects >1 MiB ordinary Git blobs in checkRepositoryStorage', async () => {
    const repo = await makeTempDir('opentv-storage-guard-');
    await execFileAsync('git', ['init', '-b', 'main'], { cwd: repo });
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: repo });
    await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
    await writeFile(path.join(repo, 'README.md'), 'init\n');
    await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
    await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repo });
    const baseSha = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim();

    await writeFile(path.join(repo, 'oversized.bin'), Buffer.alloc(1024 * 1024 + 32, 0x61));
    await execFileAsync('git', ['add', 'oversized.bin'], { cwd: repo });
    await execFileAsync('git', ['commit', '-m', 'add huge file'], { cwd: repo });

    const res = checkRepositoryStorage(repo, baseSha);
    assert.ok(
      res.errors.some((e) => /1 MiB|1048576|oversized\.bin/i.test(e)),
      `Expected >1 MiB storage error, got: ${JSON.stringify(res.errors)}`,
    );

    // Also verify the CLI entrypoint observes BASE_SHA env var as wired in the ci.yml storage step
    await assert.rejects(
      () =>
        execFileAsync(
          process.execPath,
          ['--experimental-strip-types', path.join(REPO_ROOT, 'scripts', 'check-repository-storage.ts')],
          { cwd: repo, env: { ...process.env, BASE_SHA: baseSha } },
        ),
      (err: { stdout?: string }) => {
        const parsed = JSON.parse(err.stdout || '{}') as { baseSha?: string; errors?: string[] };
        return parsed.baseSha === baseSha && Array.isArray(parsed.errors) && parsed.errors.length > 0;
      },
    );
  });

  it('rejects tracked node_modules and absolute-path symlinks in checkRepositoryStorage', async () => {
    const repo = await makeTempDir('opentv-symlink-guard-');
    await execFileAsync('git', ['init', '-b', 'main'], { cwd: repo });
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: repo });
    await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
    await writeFile(path.join(repo, 'README.md'), 'init\n');
    await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
    await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repo });

    await symlink('/Users/someone/project/node_modules', path.join(repo, 'node_modules'));
    await execFileAsync('git', ['add', '-f', 'node_modules'], { cwd: repo });
    await execFileAsync('git', ['commit', '-m', 'accidentally commit symlink'], { cwd: repo });

    const res = checkRepositoryStorage(repo);
    assert.ok(
      res.errors.some((e) => /node_modules/i.test(e)),
      `Expected tracked node_modules error, got: ${JSON.stringify(res.errors)}`,
    );
    assert.ok(
      res.errors.some((e) => /absolute path/i.test(e)),
      `Expected absolute symlink target error, got: ${JSON.stringify(res.errors)}`,
    );
  });

  it('builds deterministic .opentv.zip bundles and stages manifest', async () => {
    const repo = await makeTempDir('opentv-stage-');
    await execFileAsync('git', ['init', '-b', 'main'], { cwd: repo });
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: repo });
    await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });

    const bundleDir = path.join(repo, 'templates', 'workflows', 'tpl-demo-bundle', 'bundle');
    await mkdir(path.join(bundleDir, 'canvases'), { recursive: true });
    await writeFile(
      path.join(repo, 'templates', 'workflow-downloads.json'),
      JSON.stringify({ schemaVersion: 1, templates: {} }, null, 2),
    );
    await writeFile(
      path.join(repo, 'templates', 'workflows', 'tpl-demo-bundle', 'template.json'),
      JSON.stringify(
        {
          id: 'tpl-demo-bundle',
          name: 'Demo Bundle Template',
          description: 'Template with bundled assets',
          category: 'short-drama',
          aspectRatio: '9:16',
          tags: ['demo'],
          nodes: [],
          edges: [],
        },
        null,
        2,
      ),
    );
    await writeFile(
      path.join(bundleDir, 'project.json'),
      JSON.stringify({ schemaVersion: 1, id: 'proj-demo', name: 'Demo', canvases: [] }),
    );
    await writeFile(path.join(bundleDir, 'canvases', 'canvas-1.canvas.json'), JSON.stringify({ id: 'canvas-1', nodes: [], edges: [] }));
    await execFileAsync('git', ['add', '.'], { cwd: repo });
    await execFileAsync('git', ['commit', '-m', 'seed template'], { cwd: repo });

    const zip1 = await buildDeterministicZip(bundleDir);
    const archive = await JSZip.loadAsync(zip1);
    assert.equal(archive.files['canvases/'].date.toISOString(), '2026-01-01T00:00:00.000Z');
    const zip2 = await buildDeterministicZip(bundleDir);
    assert.equal(sha256(zip1), sha256(zip2), 'Deterministic zip output must be byte-identical');

    const outDir = await makeTempDir('opentv-stage-out-');
    const { manifest } = await stageTemplatesCatalog(repo, outDir, {
      uploadToR2: false,
      cleanupBundles: false,
    });
    assert.equal(manifest.templates.length, 1);
    assert.equal(manifest.templates[0].id, 'tpl-demo-bundle');
    assert.equal(manifest.templates[0].bundle?.sha256, sha256(zip1));
    assert.equal(manifest.templates[0].bundle?.bytes, zip1.length);
  });

  it('syncs Prism CMS catalog, falls back to disk snapshot, and instantiates verified remote .opentv.zip bundles', async () => {
    // 1. Export a real .opentv.zip project bundle using ProjectStore + exportProjectZip
    const srcProjectsDir = await makeTempDir('opentv-src-proj-');
    const srcStore = new ProjectStore(srcProjectsDir);
    await srcStore.ensureRoot();
    const { project: seedProject } = await srcStore.createProject({
      id: 'published-template-project',
      name: 'Prism Multi-Shot Case',
      kind: 'short-drama',
      aspectRatio: '9:16',
      initialCanvasName: '分镜主画布',
      initialNodes: [
        {
          id: 'node-seed-1',
          type: 'text',
          position: { x: 40, y: 80 },
          data: {
            label: '开场剧情',
            nodeType: 'text',
            status: 'idle',
            prompt: '雨夜悬疑开场',
          },
        },
      ],
      initialEdges: [],
    });
    const { buffer: zipBuffer } = await exportProjectZip(srcStore, seedProject.id);
    const zipHash = sha256(zipBuffer);

    // 2. Stand up a local mock Prism CDN + R2 bundle server
    let failMode = false;
    let tamperBundle = false;
    const server = http.createServer((req, res) => {
      if (failMode) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'upstream unavailable' }));
        return;
      }
      if (req.url === '/manifest.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            manifestVersion: '2',
            resourceId: DEFAULT_PRISM_OPENTV_RESOURCE_ID,
            environment: 'prod',
            channel: 'default',
            publicationId: 'pub-test-001',
            version: '1.0.0',
            defaultLocale: 'zh-CN',
            mainUrl: '/main.json',
          }),
        );
        return;
      }
      if (req.url === '/main.json') {
        const addr = server.address() as AddressInfo;
        const origin = `http://127.0.0.1:${addr.port}`;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            mainVersion: '2',
            resourceId: DEFAULT_PRISM_OPENTV_RESOURCE_ID,
            environment: 'prod',
            channel: 'default',
            publicationId: 'pub-test-001',
            version: '1.0.0',
            defaultLocale: 'zh-CN',
            content: {
              'zh-CN': {
                pageId: OPENTV_PRISM_PAGE_ID,
                templates: [
                  {
                    id: 'tpl-prism-bundle-case',
                    isVisible: true,
                    name: 'Prism 首发短剧包',
                    summary: '通过 R2 分发的完整多画布模板包',
                    badge: '12/16 首发',
                    category: 'short-drama',
                    kind: 'short-drama',
                    aspectRatio: '9:16',
                    estCost: '~$0.45',
                    nodeCount: 1,
                    canvasCount: 1,
                    tags: ['首发', '短剧'],
                    coverImageUrl: `${origin}/covers/demo.png`,
                    bundleUrl: `${origin}/objects/${zipHash}.zip`,
                    bundleSha256: zipHash,
                    bundleBytes: zipBuffer.length,
                  },
                  {
                    id: 'tpl-prism-hidden-draft',
                    isVisible: false,
                    name: 'Hidden Draft',
                    summary: 'Should never appear to end users',
                    category: 'short-drama',
                    aspectRatio: '9:16',
                  },
                ],
              },
            },
          }),
        );
        return;
      }
      if (req.url === `/objects/${zipHash}.zip`) {
        res.writeHead(200, { 'Content-Type': 'application/zip' });
        res.end(tamperBundle ? Buffer.from('corrupted-zip-bytes') : zipBuffer);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      const cacheDir = await makeTempDir('opentv-prism-cache-');
      const customTemplatesPath = path.join(await makeTempDir('opentv-tpl-custom-'), 'templates.json');

      const catalog = new PrismTemplateCatalog({
        repoRoot: REPO_ROOT,
        cacheDir,
        env: 'prod',
        channelBaseUrlOverride: baseUrl,
        extraAllowedOrigins: [baseUrl],
      });
      const templateStore = new TemplateStore(customTemplatesPath, catalog);

      // List templates: Prism visible card present, hidden draft filtered out, legacy starters omitted online
      const templates = await templateStore.listTemplates(undefined, { locale: 'zh-CN', refresh: true });
      const prismCard = templates.find((t) => t.id === 'tpl-prism-bundle-case');
      assert.ok(prismCard, 'Visible Prism template should be listed');
      assert.equal(prismCard.source, 'prism');
      assert.equal(prismCard.coverImageUrl, `${baseUrl}/covers/demo.png`);
      assert.equal(prismCard.bundleSha256, zipHash);
      assert.equal(templates.some((t) => t.id === 'tpl-prism-hidden-draft'), false);
      assert.equal(
        templates.some((t) => t.source === 'repository' || t.source === 'builtin'),
        false,
        'Repository/built-in starters must not be merged when Prism catalog is populated',
      );
      assert.equal(
        (await templateStore.listTemplates('mv', { locale: 'zh-CN' })).length,
        0,
        'Empty category filter must not leak fallback starters when Prism catalog is populated',
      );
      // Direct ID lookup remains backward-compatible for legacy starters
      const legacyById = await templateStore.getTemplate('tpl-short-drama-9x16', { locale: 'en-US' });
      assert.ok(legacyById?.name.includes('Neon Rain'), 'Legacy starter should still resolve via getTemplate');

      // Instantiate remote bundle template into a fresh ProjectStore
      const destProjectsDir = await makeTempDir('opentv-dest-proj-');
      const destStore = new ProjectStore(destProjectsDir);
      await destStore.ensureRoot();
      const instantiated = await templateStore.instantiateProject(
        destStore,
        'tpl-prism-bundle-case',
        { name: '我的首发短剧实例' },
      );
      assert.equal(instantiated.project.name, '我的首发短剧实例');
      assert.equal((await destStore.getProject(instantiated.project.id)).sourceTemplateId, 'tpl-prism-bundle-case');
      assert.equal(instantiated.canvas.nodes.length, 1);
      assert.equal(instantiated.canvas.nodes[0].data.label, '开场剧情');

      // Two first-time users have no local ID conflict to force a rename.
      const otherStore = new ProjectStore(await makeTempDir('opentv-other-user-'));
      const other = await templateStore.instantiateProject(otherStore, prismCard.id);
      assert.notEqual(toTrackingWorkId(instantiated.project.id), toTrackingWorkId(other.project.id));
      for (const { project, canvas } of [instantiated, other]) {
        assert.notEqual(project.id, seedProject.id);
        assert.equal(project.sourceTemplateId, prismCard.id);
        assert.equal(canvas.projectId, project.id);
        const workId = toTrackingWorkId(project.id);
        assert.ok(workId);
        assert.match(workId, /^work_[0-9a-f]{16}$/);
        const link = parseLink(`opendesign-tv://open?project=${project.id}`, false);
        assert.ok(link && 'route' in link);
        assert.equal(resolveTrackingWorkIdFromPath(link.route), workId);
      }
      // A regular import can still restore the original ID and both links stay usable.
      const restored = await importProjectZip(destStore, zipBuffer);
      assert.equal(restored.project.id, seedProject.id);
      assert.equal((await destStore.getCanvas(seedProject.id, restored.canvas.id)).projectId, seedProject.id);
      assert.equal((await destStore.getProject(instantiated.project.id)).id, instantiated.project.id);

      // Also instantiate the SAME remote bundle template as a new canvas inside an existing project
      const { project: existingProj } = await destStore.createProject({ name: 'Existing Studio' });
      const canvasResult = await templateStore.instantiateCanvas(
        destStore,
        existingProj.id,
        'tpl-prism-bundle-case',
        { name: '导入的远程画布' },
      );
      assert.equal(canvasResult.canvas.name, '导入的远程画布');
      assert.equal(canvasResult.canvas.nodes.length, 1);
      assert.equal(canvasResult.canvas.nodes[0].data.label, '开场剧情');

      // Snapshot fallback when remote CDN is down (503)
      failMode = true;
      const coldCatalog = new PrismTemplateCatalog({
        repoRoot: REPO_ROOT,
        cacheDir,
        env: 'prod',
        channelBaseUrlOverride: baseUrl,
        extraAllowedOrigins: [baseUrl],
      });
      const fallbackTemplates = await coldCatalog.listPrismTemplates('zh-CN', true);
      assert.equal(fallbackTemplates.length, 1);
      assert.equal(fallbackTemplates[0].id, 'tpl-prism-bundle-case');
      assert.equal((await coldCatalog.getStatus()).usingSnapshot, true);

      // Tampered bundle rejected on fresh cache
      failMode = false;
      tamperBundle = true;
      const freshCache = await makeTempDir('opentv-tamper-cache-');
      const tamperCatalog = new PrismTemplateCatalog({
        repoRoot: REPO_ROOT,
        cacheDir: freshCache,
        env: 'prod',
        channelBaseUrlOverride: baseUrl,
        extraAllowedOrigins: [baseUrl],
      });
      await assert.rejects(
        () => tamperCatalog.downloadVerifiedBundle(prismCard),
        /size mismatch|SHA-256 verification failed/i,
      );

      // Off mode works with zero network
      const offCatalog = new PrismTemplateCatalog({
        repoRoot: REPO_ROOT,
        cacheDir: freshCache,
        env: 'off',
      });
      assert.deepEqual(await offCatalog.listPrismTemplates('en-US', true), []);
      const offStore = new TemplateStore(customTemplatesPath, offCatalog);
      const enTemplates = await offStore.listTemplates(undefined, { locale: 'en-US' });
      const localized = enTemplates.find((t) => t.id === 'tpl-short-drama-9x16');
      assert.ok(localized?.name.includes('Neon Rain'), `Expected localized EN name, got: ${localized?.name}`);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('requires an explicit HTTPS preview origin and keeps production on the public CDN', async () => {
    const cacheDir = await makeTempDir('opentv-preview-');
    const previous = process.env.OPENTV_PRISM_DEV_ORIGIN;
    const requests: string[] = [];
    const fetcher: typeof fetch = async (url) => {
      requests.push(String(url));
      return new Response(null, { status: 404 });
    };
    const options = { cacheDir, resourceId: 'res-1', fetcher };
    try {
      for (const origin of ['', 'http://preview.example.invalid', 'https://preview.example.invalid/path']) {
        process.env.OPENTV_PRISM_DEV_ORIGIN = origin;
        const catalog = new PrismTemplateCatalog({ ...options, env: 'dev' });
        await catalog.sync();
        assert.match((await catalog.getStatus()).lastError ?? '', /OPENTV_PRISM_DEV_ORIGIN/);
        assert.equal(requests.length, 0);
      }
      process.env.OPENTV_PRISM_DEV_ORIGIN = 'https://preview.example.invalid/';
      const preview = new PrismTemplateCatalog({ ...options, env: 'dev' });
      const prod = new PrismTemplateCatalog({ ...options, env: 'prod' });
      await preview.sync();
      await prod.sync();
      assert.deepEqual(requests, [
        'https://preview.example.invalid/resources/res-1/channels/default/manifest.json',
        'https://preview.example.invalid/resources/res-1/channels/default/main.json',
        'https://r.open-design.ai/resources/res-1/channels/default/manifest.json',
        'https://r.open-design.ai/resources/res-1/channels/default/main.json',
      ]);
      await assert.rejects(prod.downloadVerifiedBundle({
        id: 'preview', bundleUrl: 'https://preview.example.invalid/test.zip', bundleSha256: 'a'.repeat(64),
      }), /untrusted/);
    } finally {
      if (previous === undefined) delete process.env.OPENTV_PRISM_DEV_ORIGIN;
      else process.env.OPENTV_PRISM_DEV_ORIGIN = previous;
    }
  });

  it('python Warp deploy scripts compile and preserve editorial order & CMS-only cards', async () => {
    const pythonOptions = {
      cwd: REPO_ROOT,
      env: { ...process.env, PYTHONPYCACHEPREFIX: await makeTempDir('opentv-warp-'), PYTHONOPTIMIZE: '0' },
    };
    const scripts = ['scripts/prism_dev_warp.py', 'scripts/deploy-templates-dev.py'];
    await execFileAsync('python3', ['-m', 'py_compile', ...scripts], pythonOptions);
    await execFileAsync('python3', ['tests/fixtures/prism_preview.py'], pythonOptions);

    const pyTest = `
import sys
from importlib.util import module_from_spec, spec_from_file_location

sys.path.insert(0, "scripts")
spec = spec_from_file_location("deploy_templates_dev", "scripts/deploy-templates-dev.py")
if spec is None or spec.loader is None:
    raise ImportError("Cannot load scripts/deploy-templates-dev.py")
mod = module_from_spec(spec)
sys.modules[spec.name] = mod
spec.loader.exec_module(mod)

current = {
  "zh-CN": {
    "pageId": "templates.opentv",
    "templates": [
      {"id": "cms-only-banner", "isVisible": True, "name": "CMS Banner", "summary": "Editorial card"},
      {"id": "tpl-a", "source": "git", "isVisible": True, "name": "Edited Title", "summary": "Edited", "coverImageUrl": "https://r.open-design.ai/files/custom.png"}
    ]
  }
}
manifest = {
  "commit": "abc12345",
  "withdrawn": [],
  "templates": [
    {"id": "tpl-a", "card": {"id": "tpl-a", "name": "Git Title", "description": "Git Desc", "category": "short-drama", "aspectRatio": "9:16", "nodes": [{"id": "n1"}], "edges": []}},
    {"id": "tpl-b", "card": {"id": "tpl-b", "name": "Brand New", "description": "New Desc", "category": "comic-drama", "aspectRatio": "16:9", "creationPrompt": 12345, "durationLabel": "01:30", "episodesLabel": "EP01", "sourceUrl": "https://example.com/tpl-b", "models": ["Nano Banana 3", " "], "beats": [{"time": "00:00", "title": "Hook", "description": "Open"}], "workflowMode": "agent-remix", "featured": True, "nodes": [], "edges": []}}
  ]
}
merged, summary = mod.merge_editorial_content(current, manifest)
zh = merged["zh-CN"]["templates"]
assert [c["id"] for c in zh] == ["cms-only-banner", "tpl-a", "tpl-b"]
assert zh[0] == current["zh-CN"]["templates"][0]
assert summary["locales"]["zh-CN"]["preservedCmsOnly"] == ["cms-only-banner"]
assert zh[1]["isVisible"] is True
assert zh[1]["name"] == "Edited Title"
assert zh[1]["coverImageUrl"] == "https://r.open-design.ai/files/custom.png"
assert zh[1]["nodeCount"] == 1
assert zh[2]["isVisible"] is False
assert "creationPrompt" not in zh[2]
assert zh[2]["durationLabel"] == "01:30"
assert zh[2]["episodesLabel"] == "EP01"
assert zh[2]["sourceUrl"] == "https://example.com/tpl-b"
assert zh[2]["models"] == ["Nano Banana 3"]
assert zh[2]["beats"] == [{"time": "00:00", "title": "Hook", "description": "Open"}]
assert zh[2]["workflowMode"] == "agent-remix"
assert zh[2]["featured"] is True

# Verify required configuration, fail-closed whoami scopes, and readback verification
import os
import prism_dev_warp as pw
old_env = dict(os.environ)
try:
    os.environ.update({
        "PRISM_TOKEN": "prm_test",
        "OPENTV_PRISM_WORKSPACE": "ws-1",
        "OPENTV_PRISM_RESOURCE_ID": "res-1",
        "OPENTV_PRISM_MACHINE_WARP_URL": "https://gateway.example.invalid/api",
        "OPENTV_PRISM_MACHINE_WARP_TOKEN": "wrp_m",
        "OPENTV_PRISM_CHANNELS_WARP_URL": "https://gateway.example.invalid/channels",
        "OPENTV_PRISM_CHANNELS_WARP_TOKEN": "wrp_c",
        "OPENTV_PRISM_DEV_CHANNEL_URL": "https://preview.example.invalid/catalog/main.json",
    })
    cfg = pw.PrismWarpConfig.from_env()
    client = pw.PrismDevWarpClient(cfg)
    client._request_json = lambda url, **kw: url
    assert client.get_dev_channel_main() == "https://gateway.example.invalid/channels/catalog/main.json"
    for name in ("OPENTV_PRISM_MACHINE_WARP_URL", "OPENTV_PRISM_CHANNELS_WARP_URL", "OPENTV_PRISM_DEV_CHANNEL_URL"):
        original = os.environ[name]
        for invalid in (" ", "http://example.invalid"):
            os.environ[name] = invalid
            try:
                pw.PrismWarpConfig.from_env()
                raise AssertionError(f"should reject invalid {name}")
            except pw.PrismWarpError as exc:
                assert name in str(exc)
        os.environ[name] = original
finally:
    os.environ.clear()
    os.environ.update(old_env)

# Fail closed when whoami omits scopes
client = pw.PrismDevWarpClient(cfg)
client._request_json = lambda *a, **kw: {"id": "tok-1"}
try:
    client.whoami()
    raise AssertionError("whoami should fail closed when scopes are missing")
except pw.PrismWarpError:
    pass

# Readback verifier rejects missing publicationId and missing cards, accepts valid readback
try:
    mod.verify_dev_channel_readback({"content": merged}, manifest, resource_id="res-1")
    raise AssertionError("should reject missing publicationId")
except pw.PrismWarpError:
    pass
pub_id = mod.verify_dev_channel_readback(
    {"publicationId": "pub-99", "resourceId": "res-1", "content": merged},
    manifest,
    resource_id="res-1",
    expected_publication_id="pub-99",
)
assert pub_id == "pub-99"
print("OK")
`;
    const { stdout } = await execFileAsync('python3', ['-W', 'error::DeprecationWarning', '-c', pyTest], pythonOptions);
    assert.equal(stdout.trim(), 'OK');
  });

  it('maps extended categories and detail metadata while sanitizing sourceUrl', () => {
    assert.equal(sanitizeExternalHttpUrl('https://example.com/watch?v=1'), 'https://example.com/watch?v=1');
    assert.equal(sanitizeExternalHttpUrl('http://example.com/a'), 'http://example.com/a');
    assert.equal(sanitizeExternalHttpUrl('javascript:alert(1)'), undefined);
    assert.equal(sanitizeExternalHttpUrl('data:text/html,hi'), undefined);
    assert.equal(sanitizeExternalHttpUrl('https://user:pass@example.com/x'), undefined);
    assert.equal(sanitizeExternalHttpUrl('not-a-url'), undefined);

    const mapped = mapPrismPublicationToTemplates(
      {
        resourceId: DEFAULT_PRISM_OPENTV_RESOURCE_ID,
        environment: 'dev',
        channel: 'default',
        publicationId: 'pub-meta-1',
        defaultLocale: 'zh-CN',
        content: {
          'zh-CN': {
            pageId: OPENTV_PRISM_PAGE_ID,
            templates: [
              {
                id: 'tpl-pet-demo',
                name: '萌宠日更',
                summary: '固定动物 IP 示例',
                category: 'pet-ip',
                aspectRatio: '9:16',
                durationLabel: '00:45',
                episodesLabel: 'EP01',
                sourceUrl: 'https://example.com/series/pet-demo',
                previewVideoUrl: 'http://127.0.0.1:41735/sample.mp4',
                models: ['Nano Banana 3', 'MiniMax H3', 'Nano Banana 3'],
                beats: [
                  { time: '00:00', title: '开场', description: '正脸特写' },
                  { title: '', description: '无效节点应被过滤' },
                ],
                workflowMode: 'agent-remix',
                featured: true,
              },
              {
                id: 'tpl-game-xss',
                name: '游戏买量',
                summary: '非法链接应被丢弃',
                category: 'game-ad',
                aspectRatio: '16:9',
                sourceUrl: 'javascript:alert(1)',
                previewVideoUrl: 'https://untrusted.example.invalid/video.mp4',
                workflowMode: 'canvas',
                nodeCount: 12,
              },
            ],
          },
        },
      },
      'zh-CN',
      ['http://127.0.0.1:41735'],
    );

    assert.equal(mapped.length, 2);
    assert.equal(mapped[0].category, 'pet-ip');
    assert.equal(mapped[0].durationLabel, '00:45');
    assert.equal(mapped[0].episodesLabel, 'EP01');
    assert.equal(mapped[0].sourceUrl, 'https://example.com/series/pet-demo');
    assert.equal(mapped[0].previewVideoUrl, 'http://127.0.0.1:41735/sample.mp4');
    assert.deepEqual(mapped[0].models, ['Nano Banana 3', 'MiniMax H3']);
    assert.deepEqual(mapped[0].beats, [{ time: '00:00', title: '开场', description: '正脸特写' }]);
    assert.equal(mapped[0].workflowMode, 'agent-remix');
    assert.equal(mapped[0].featured, true);

    assert.equal(mapped[1].category, 'game-ad');
    assert.equal(mapped[1].sourceUrl, undefined);
    assert.equal(mapped[1].previewVideoUrl, undefined);
    assert.equal(mapped[1].workflowMode, 'canvas');
    assert.equal(mapped[1].nodeCount, 12);
    assert.equal(mapped[1].featured, undefined);
  });

  it('sanitizes previewVideoUrl, coverImageUrl, and beats when loading repository templates', async () => {
    const repo = await makeTempDir('opentv-repo-sanitize-');
    const tplDir = path.join(repo, 'templates', 'workflows', 'tpl-sanitize-case');
    await mkdir(tplDir, { recursive: true });
    await writeFile(
      path.join(tplDir, 'template.json'),
      JSON.stringify({
        id: 'tpl-sanitize-case',
        name: 'Sanitize Case',
        description: 'Repository metadata check',
        category: 'short-drama',
        aspectRatio: '9:16',
        coverImageUrl: '/covers/neon-rain.jpg',
        previewVideoUrl: 'https://untrusted.example.invalid/evil.mp4',
        creationPrompt: { bad: true },
        sourceUrl: 'javascript:alert(1)',
        models: ['Nano Banana 3', '', 'Nano Banana 3'],
        beats: [null, { title: '', description: 'bad' }, { time: '00:00', title: 'Hook', description: 'Valid beat' }],
        nodes: [],
        edges: [],
      }),
    );
    const loaded = await loadRepositoryTemplates(repo);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].coverImageUrl, '/covers/neon-rain.jpg');
    assert.equal(loaded[0].previewVideoUrl, undefined);
    assert.equal(loaded[0].creationPrompt, undefined);
    assert.equal(loaded[0].sourceUrl, undefined);
    assert.deepEqual(loaded[0].models, ['Nano Banana 3']);
    assert.deepEqual(loaded[0].beats, [{ time: '00:00', title: 'Hook', description: 'Valid beat' }]);
  });

  it('bounds and sanitizes creationPrompt, resolves template modes, formats edge model labels, and accepts all categories in MCP/agent schemas', () => {
    const oversized = '  ' + 'a'.repeat(MAX_TEMPLATE_CREATION_PROMPT_CHARS + 500) + '  ';
    const mapped = mapPrismPublicationToTemplates({
      resourceId: DEFAULT_PRISM_OPENTV_RESOURCE_ID,
      environment: 'dev',
      channel: 'default',
      publicationId: 'pub-prompt-1',
      defaultLocale: 'zh-CN',
      content: {
        'zh-CN': {
          pageId: OPENTV_PRISM_PAGE_ID,
          templates: [
            { id: 'tpl-bad-prompt', name: 'Bad', summary: 'Bad', category: 'short-drama', aspectRatio: '9:16', creationPrompt: 999 as unknown as string },
            { id: 'tpl-long-prompt', name: 'Long', summary: 'Long', category: 'short-drama', aspectRatio: '9:16', creationPrompt: oversized },
          ],
        },
      },
    });
    assert.equal(mapped[0].creationPrompt, undefined);
    assert.equal(mapped[1].creationPrompt?.length, MAX_TEMPLATE_CREATION_PROMPT_CHARS);
    assert.equal(normalizeCreationPrompt({ bad: 1 }), undefined);
    assert.equal(normalizeCreationPrompt('  hello  '), 'hello');

    // Explicit agent-remix overrides nodeCount heuristic; empty previewNodes falls back to beats
    assert.equal(resolveTemplateMode({ workflowMode: 'agent-remix', nodeCount: 18 }), 'agent-remix');
    assert.equal(resolveTemplateMode({ workflowMode: 'canvas', nodeCount: 0 }), 'reference');
    assert.equal(resolveTemplateMode({ nodeCount: 12 }), 'reference');
    assert.equal(resolveTemplateMode({ hasBundle: true, workflowMode: 'agent-remix', nodeCount: 12 }), 'canvas');
    assert.equal(shouldShowWorkflowNodes(0), false);
    assert.equal(shouldShowWorkflowNodes(3), true);

    assert.equal(formatModelLabel('/'), '');
    assert.equal(formatModelLabel('///'), '');
    assert.equal(formatModelLabel('google/nano-banana-3/text-to-image'), 'Nano Banana 3');

    const sampleCats = [
      { id: 'recommended' },
      { id: 'short-drama' },
      { id: 'pet-ip' },
      { id: 'game-ad' },
      { id: 'workflow' },
    ];
    assert.deepEqual(
      filterVisibleCategories(sampleCats, [{ category: 'short-drama' }, { category: 'workflow' }], 'recommended').map((c) => c.id),
      ['recommended', 'short-drama', 'workflow'],
    );
    assert.deepEqual(
      filterVisibleCategories(sampleCats, [{ category: 'short-drama' }], 'pet-ip').map((c) => c.id),
      ['recommended', 'short-drama', 'pet-ip'],
    );
    assert.deepEqual(
      filterVisibleCategories(sampleCats, [{ category: 'game-ad' }, { category: 'pet-ip' }], 'recommended').map((c) => c.id),
      ['recommended', 'pet-ip', 'game-ad'],
    );

    const mcpTool = OPENTV_MCP_TOOLS.find((t) => t.name === 'opentv_list_templates');
    assert.ok(mcpTool?.inputShape?.category, 'opentv_list_templates category schema missing');
    for (const cat of WORKFLOW_TEMPLATE_CATEGORIES) {
      assert.equal(mcpTool.inputShape.category.parse(cat), cat);
    }

    const agentTool = NATIVE_AGENT_TOOLS.find((t) => t.function.name === 'list_templates');
    const agentEnum = (agentTool?.function.parameters as { properties?: { category?: { enum?: string[] } } } | undefined)
      ?.properties?.category?.enum;
    assert.deepEqual(agentEnum, [...WORKFLOW_TEMPLATE_CATEGORIES]);
  });

  it('allows IPv6 loopback and credential-free HTTPS template media origins only', () => {
    const origins = allowedTemplateMediaOrigins([
      'http://[::1]:18789/media/cover.png',
      'http://127.0.0.1:18789/media/cover.png',
      'http://localhost:18789/media/cover.png',
      'https://cdn.example/media/cover.png',
      'http://evil.invalid/media/cover.png',
      'http://user:pass@[::1]:9999/media/cover.png',
      'http://user:pass@127.0.0.1:9998/media/cover.png',
      'https://user:pass@blocked.example.com/media/cover.png',
      'not-a-url',
    ]);
    assert.equal(origins.has('http://[::1]:18789'), true);
    assert.equal(origins.has('http://127.0.0.1:18789'), true);
    assert.equal(origins.has('http://localhost:18789'), true);
    assert.equal(origins.has('https://cdn.example'), true);
    assert.equal(origins.has('http://evil.invalid'), false);
    assert.equal(origins.has('http://[::1]:9999'), false);
    assert.equal(origins.has('http://127.0.0.1:9998'), false);
    assert.equal(origins.has('https://blocked.example.com'), false);
  });
});
