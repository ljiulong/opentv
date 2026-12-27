import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './helpers/browser.ts';
import { createServer } from '../server/index.ts';
import { missingAccountRequirement } from '../shared/account-models.ts';
import {
  computeQuickSpawnPosition,
  getDefaultNodeDimensions,
} from '../shared/canvas-graph.ts';
import { canConnectPorts, getQuickSpawnOptions } from '../shared/canvas-ports.ts';
import {
  modelMatchesMediaMode,
  selectMediaModel,
} from '../shared/model-capabilities.ts';
import { CURATED_MODELS } from '../shared/model-presets.ts';
import type { CanvasNode, ModelDescriptor, NodeType, ProviderConfig } from '../shared/types.ts';
import {
  computeQuickConnectPosition,
  computeSpawnPickerPosition,
} from '../web/src/components/canvas/quickConnectPosition.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_DIST_DIR = path.join(REPO_ROOT, 'web', 'dist');

function resolveChromePath(): string | null {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter((p): p is string => Boolean(p));
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function makeNode(
  id: string,
  type: NodeType,
  x: number,
  y: number,
  label = id,
): CanvasNode {
  return {
    id,
    type,
    position: { x, y },
    data: {
      label,
      nodeType: type,
      status: 'idle',
    },
  };
}

describe('OPEND-7072 Quick-Connect positioning, clamping & provider-safe model routing', () => {
  it('computes collision-free downstream and upstream spawn positions across siblings, tall cards & stage3d', () => {
    const anchor = makeNode('txt-1', 'text', 400, 240);
    const measured: Record<string, { width?: number; height?: number }> = {
      'txt-1': { width: 292, height: 122 },
    };

    // 1. First downstream sibling lands cleanly to the right of anchor
    const pos1 = computeQuickSpawnPosition([anchor], anchor, 'downstream', 'image', measured);
    assert.deepEqual(pos1, { x: 400 + 292 + 110, y: 240 });

    // 2. Second downstream sibling avoids overlapping the 1st sibling (height 198 + 48px gap)
    const child1 = makeNode('img-1', 'image', pos1.x, pos1.y);
    measured['img-1'] = { width: 236, height: 198 };
    const pos2 = computeQuickSpawnPosition([anchor, child1], anchor, 'downstream', 'video', measured);
    assert.equal(pos2.x, pos1.x);
    assert.equal(pos2.y, 240 + 198 + 48);
    assert.ok(pos2.y >= pos1.y + 198 + 48);

    // 3. Unrelated tall node sitting in the target column is also dodged
    const child2 = makeNode('vid-1', 'video', pos2.x, pos2.y);
    measured['vid-1'] = { width: 236, height: 420 };
    const pos3 = computeQuickSpawnPosition(
      [anchor, child1, child2],
      anchor,
      'downstream',
      'audio',
      measured,
    );
    assert.equal(pos3.x, pos1.x);
    assert.equal(pos3.y, pos2.y + 420 + 48);

    // 4. Unmeasured stage3d anchor uses 424px fallback width (never 280px)
    const stageAnchor = makeNode('s3d-1', 'stage3d', 100, 100);
    assert.equal(getDefaultNodeDimensions('stage3d').width, 424);
    const stageDown = computeQuickSpawnPosition([stageAnchor], stageAnchor, 'downstream', 'image', {});
    assert.deepEqual(stageDown, { x: 100 + 424 + 110, y: 100 });

    // 5. Upstream spawn accounts for targetType width (stage3d 424px vs text 280px) and avoids collisions
    const upStage = computeQuickSpawnPosition([anchor], anchor, 'upstream', 'stage3d', measured);
    assert.deepEqual(upStage, { x: 400 - 424 - 110, y: 240 });

    const textW = getDefaultNodeDimensions('text').width;
    const upObstacle = makeNode('up-1', 'text', 400 - textW - 110, 240);
    const upText = computeQuickSpawnPosition(
      [anchor, upObstacle],
      anchor,
      'upstream',
      'text',
      { ...measured, 'up-1': { width: textW, height: 160 } },
    );
    assert.equal(upText.x, 400 - textW - 110);
    assert.equal(upText.y, 240 + 160 + 48);

    // 6. Tall 9:16 target media node (~468px tall) above an existing lower node at y=620 avoids overlap
    const lowerNode = makeNode('low-1', 'image', pos1.x, 620);
    const tallTargetPos = computeQuickSpawnPosition(
      [anchor, lowerNode],
      anchor,
      'downstream',
      'image',
      { ...measured, 'low-1': { width: 236, height: 220 } },
      '9:16',
    );
    assert.equal(tallTargetPos.x, pos1.x);
    assert.equal(tallTargetPos.y, 620 + 220 + 48);
  });

  it('clamps QuickConnectMenu & SpawnPicker inside short/narrow viewports and flips horizontally near right/left edges', () => {
    // 1. Center downstream port -> opens cleanly right of port
    const normal = computeQuickConnectPosition({
      anchorScreenX: 400,
      anchorScreenY: 300,
      stageWidth: 1000,
      stageHeight: 760,
      direction: 'downstream',
      origin: 'port-click',
      menuWidth: 256,
      menuHeight: 280,
    });
    assert.equal(normal.flippedHorizontal, false);
    assert.equal(normal.left, 414);
    assert.equal(normal.top, 276);
    assert.equal(normal.maxHeight, 328);

    // 2. Downstream port near right edge -> flips cleanly to left of port without covering '+'
    const rightEdge = computeQuickConnectPosition({
      anchorScreenX: 940,
      anchorScreenY: 300,
      stageWidth: 974,
      stageHeight: 760,
      direction: 'downstream',
      origin: 'port-click',
      menuWidth: 256,
      menuHeight: 280,
    });
    assert.equal(rightEdge.flippedHorizontal, true);
    assert.equal(rightEdge.left, 940 - 14 - 256);
    assert.ok(rightEdge.left + 256 <= 940 - 14);

    // 3. Upstream port near left edge -> flips cleanly to right of port
    const leftEdge = computeQuickConnectPosition({
      anchorScreenX: 40,
      anchorScreenY: 300,
      stageWidth: 974,
      stageHeight: 760,
      direction: 'upstream',
      origin: 'port-click',
      menuWidth: 256,
      menuHeight: 240,
    });
    assert.equal(leftEdge.flippedHorizontal, true);
    assert.equal(leftEdge.left, 54);

    // 4. Short viewport (960x420 -> stageHeight=286): maxHeight shrinks so bottom NEVER clips
    const shortVp = computeQuickConnectPosition({
      anchorScreenX: 400,
      anchorScreenY: 220,
      stageWidth: 878,
      stageHeight: 286,
      direction: 'downstream',
      origin: 'port-click',
      menuWidth: 256,
      menuHeight: 282,
    });
    assert.equal(shortVp.maxHeight, 286 - 24);
    assert.equal(shortVp.top, 12);
    assert.ok(shortVp.top + shortVp.maxHeight <= 286 - 12);

    // 5. Short 2-item menu near lower half stays anchored beside port (does not jump 200px up)
    const shortMenu = computeQuickConnectPosition({
      anchorScreenX: 400,
      anchorScreenY: 560,
      stageWidth: 1000,
      stageHeight: 762,
      direction: 'downstream',
      origin: 'port-click',
      menuWidth: 256,
      menuHeight: 139,
    });
    assert.equal(shortMenu.top, 536);

    // 6. Narrow stage clamps maxWidth inside margins
    const narrow = computeQuickConnectPosition({
      anchorScreenX: 160,
      anchorScreenY: 200,
      stageWidth: 220,
      stageHeight: 500,
      direction: 'downstream',
      origin: 'port-click',
      menuWidth: 256,
      menuHeight: 240,
    });
    assert.equal(narrow.maxWidth, 220 - 24);
    assert.equal(narrow.left, 12);

    // 7. SpawnPicker clamps right/bottom and shrinks maxHeight on short viewports
    const pickerShort = computeSpawnPickerPosition({
      anchorScreenX: 850,
      anchorScreenY: 260,
      stageWidth: 878,
      stageHeight: 286,
      menuWidth: 220,
      menuHeight: 340,
    });
    assert.equal(pickerShort.maxHeight, 286 - 24);
    assert.equal(pickerShort.top, 12);
    assert.equal(pickerShort.left, 878 - 12 - 220);
  });

  it('includes valid text and stage3d quick-spawn options in frequency order while keeping all options port-compatible', () => {
    const scriptDown = getQuickSpawnOptions('script', 'downstream');
    assert.deepEqual(
      scriptDown.map((o) => o.nodeType),
      ['image', 'video', 'script', 'director', 'audio', 'text', 'stage3d'],
    );
    const directorDown = getQuickSpawnOptions('director', 'downstream');
    assert.deepEqual(
      directorDown.map((o) => o.nodeType),
      ['image', 'video', 'script', 'audio', 'text', 'stage3d'],
    );
    const imageDown = getQuickSpawnOptions('image', 'downstream');
    assert.equal(imageDown[imageDown.length - 1]?.nodeType, 'stage3d');
    assert.equal(imageDown[imageDown.length - 1]?.targetHandle, 'ref_image');

    for (const anchorType of ['text', 'script', 'director', 'image', 'video', 'audio', 'editor', 'stage3d'] as NodeType[]) {
      for (const opt of getQuickSpawnOptions(anchorType, 'downstream')) {
        const check = canConnectPorts(anchorType, opt.sourceHandle, opt.nodeType, opt.targetHandle, opt.mode);
        assert.equal(check.valid, true, `${anchorType} -> ${opt.id} should be valid`);
      }
    }
  });

  it('selects provider-safe models across every quick-spawn mode for signed-in OpenDesign and AtlasCloud accounts', () => {
    const odModels: ModelDescriptor[] = [
      {
        id: 'opendesign:nano-banana-3',
        name: 'Nano Banana 3',
        displayName: 'Nano Banana 3',
        providerId: 'opendesign-account',
        providerKind: 'opendesign-account',
        modality: 'image',
        costTier: 'standard',
        categories: ['TEXT-TO-IMAGE'],
        supportedModes: ['text-to-image', 'image-to-image'],
        supportsReferenceImages: true,
        isDefault: true,
      },
      {
        id: 'opendesign:happywan',
        name: 'HappyWan',
        displayName: 'HappyWan',
        providerId: 'opendesign-account',
        providerKind: 'opendesign-account',
        modality: 'video',
        costTier: 'standard',
        categories: ['IMAGE-TO-VIDEO', 'TEXT-TO-VIDEO'],
        supportedModes: ['text-to-video', 'image-to-video', 'first-last-frame-to-video', 'video-to-video', 'reference-to-video'],
        supportsReferenceImages: true,
        supportsFirstLastFrame: true,
      },
      {
        id: 'opendesign:magi-2',
        name: 'Magi 2',
        displayName: 'Magi 2',
        providerId: 'opendesign-account',
        providerKind: 'opendesign-account',
        modality: 'video',
        costTier: 'standard',
        categories: ['IMAGE-TO-VIDEO', 'TEXT-TO-VIDEO'],
        supportedModes: ['text-to-video', 'image-to-video'],
        supportsReferenceImages: true,
      },
      {
        id: 'opendesign:elevenlabs-tts',
        name: 'ElevenLabs TTS',
        displayName: 'ElevenLabs TTS',
        providerId: 'opendesign-account',
        providerKind: 'opendesign-account',
        modality: 'audio',
        costTier: 'standard',
        categories: ['TEXT-TO-SPEECH'],
        supportedModes: ['text-to-speech'],
      },
      {
        id: 'opendesign:minimax-music',
        name: 'MiniMax Music',
        displayName: 'MiniMax Music',
        providerId: 'opendesign-account',
        providerKind: 'opendesign-account',
        modality: 'audio',
        costTier: 'standard',
        categories: ['TEXT-TO-MUSIC'],
        supportedModes: ['text-to-music'],
      },
      {
        id: 'opendesign:elevenlabs-sfx',
        name: 'ElevenLabs SFX',
        displayName: 'ElevenLabs SFX',
        providerId: 'opendesign-account',
        providerKind: 'opendesign-account',
        modality: 'audio',
        costTier: 'standard',
        categories: ['TEXT-TO-SFX'],
        supportedModes: ['text-to-sound-effects'],
      },
    ];

    const combinedCatalog = [...odModels, ...CURATED_MODELS];
    const noAtlasKeyProviders: ProviderConfig[] = [
      { id: 'atlascloud', kind: 'atlascloud', name: 'AtlasCloud', enabled: true, hasApiKey: false },
    ];
    const atlasKeyProviders: ProviderConfig[] = [
      { id: 'atlascloud', kind: 'atlascloud', name: 'AtlasCloud', enabled: true, hasApiKey: true },
    ];

    // Signed-in OpenDesign without AtlasCloud key MUST stay inside OpenDesign scope for supported modes
    const odModes: Array<['image' | 'video' | 'audio', string, string]> = [
      ['image', 'text-to-image', 'opendesign:nano-banana-3'],
      ['image', 'image-to-image', 'opendesign:nano-banana-3'],
      ['video', 'text-to-video', 'opendesign:happywan'],
      ['video', 'image-to-video', 'opendesign:happywan'],
      ['video', 'first-last-frame', 'opendesign:happywan'],
      ['video', 'reference-to-video', 'opendesign:happywan'],
      ['audio', 'text-to-speech', 'opendesign:elevenlabs-tts'],
      ['audio', 'text-to-music', 'opendesign:minimax-music'],
      ['audio', 'text-to-sfx', 'opendesign:elevenlabs-sfx'],
    ];

    for (const [modality, mode, expectedId] of odModes) {
      const picked = selectMediaModel(
        combinedCatalog,
        noAtlasKeyProviders,
        true,
        modality,
        undefined,
        mode,
      );
      assert.ok(picked, `Expected OpenDesign model for ${modality}/${mode}`);
      assert.equal(picked.providerKind, 'opendesign-account', `Must stay in OpenDesign scope for ${modality}/${mode}`);
      assert.equal(picked.id, expectedId, `Expected ${expectedId} for ${modality}/${mode}`);
    }

    // Specialized modes (lipsync/video-extend/upscale) with NO matching OpenDesign model preserve
    // their specialized curated preset (providerId: 'atlascloud', never falsely bound to a general
    // opendesign model) so #97's missingAccountRequirement cleanly reports 'specialized'.
    const catalogWithoutHappywan = [
      ...odModels.filter((m) => m.id !== 'opendesign:happywan'),
      ...CURATED_MODELS,
    ];
    const unmatchedSpecialized: Array<['image' | 'video', string, string]> = [
      ['image', 'upscale', 'atlascloud/image-upscaler'],
      ['video', 'lipsync', 'veed/lipsync'],
      ['video', 'video-extend', 'alibaba/happywan/video-extend'],
      ['video', 'upscale', 'atlascloud/video-upscaler'],
    ];
    for (const [modality, mode, expectedId] of unmatchedSpecialized) {
      const picked = selectMediaModel(
        catalogWithoutHappywan,
        noAtlasKeyProviders,
        true,
        modality,
        undefined,
        mode,
      );
      assert.ok(picked, `Expected specialized preset for ${modality}/${mode}`);
      assert.equal(picked.id, expectedId);
      assert.equal(picked.providerId, 'atlascloud');
      assert.equal(
        missingAccountRequirement(
          modality,
          { mode, model: picked.id, providerId: picked.providerId },
          catalogWithoutHappywan,
          noAtlasKeyProviders,
        ),
        'specialized',
      );
    }

    // AtlasCloud / signed-out picks mode-compatible curated models and honors user defaults for generic modes
    const preferredImg = 'bytedance/seedream-v5.0-flash/text-to-image';
    const t2iWithPref = selectMediaModel(
      CURATED_MODELS,
      atlasKeyProviders,
      false,
      'image',
      preferredImg,
      'text-to-image',
    );
    assert.equal(t2iWithPref?.id, preferredImg);

    const i2iWithT2iPref = selectMediaModel(
      CURATED_MODELS,
      atlasKeyProviders,
      false,
      'image',
      preferredImg,
      'image-to-image',
    );
    assert.equal(i2iWithT2iPref?.id, 'google/nano-banana-3/edit');

    assert.equal(
      selectMediaModel(CURATED_MODELS, atlasKeyProviders, false, 'video', undefined, 'text-to-video')?.id,
      'minimax/h3-developer/text-to-video',
    );
    assert.equal(
      selectMediaModel(CURATED_MODELS, atlasKeyProviders, false, 'video', undefined, 'lipsync')?.id,
      'veed/lipsync',
    );
    assert.equal(
      selectMediaModel(CURATED_MODELS, atlasKeyProviders, false, 'video', undefined, 'video-extend')?.id,
      'alibaba/happywan/video-extend',
    );
    assert.equal(
      selectMediaModel(CURATED_MODELS, atlasKeyProviders, false, 'video', undefined, 'reference-to-video')?.id,
      'minimax/h3-fast/reference-to-video',
    );
    assert.equal(
      selectMediaModel(CURATED_MODELS, atlasKeyProviders, false, 'image', undefined, 'upscale')?.id,
      'atlascloud/image-upscaler',
    );
    assert.equal(
      selectMediaModel(CURATED_MODELS, atlasKeyProviders, false, 'video', undefined, 'upscale')?.id,
      'atlascloud/video-upscaler',
    );
    assert.equal(
      selectMediaModel(CURATED_MODELS, atlasKeyProviders, false, 'audio', undefined, 'text-to-sfx')?.id,
      'elevenlabs/sfx-v3/text-to-sound-effects',
    );
    assert.equal(
      modelMatchesMediaMode(odModels[1], 'video', 'first-last-frame'),
      true,
    );
    assert.equal(
      modelMatchesMediaMode(odModels[5], 'audio', 'text-to-sfx'),
      true,
    );

    // 7. OpenDesign underscore capability tokens (VIDEO_UPSCALE / LIP_SYNC) match normalized modes
    const odUpscaler: ModelDescriptor = {
      id: 'opendesign:video-upscaler',
      name: 'OD Video Upscaler',
      displayName: 'OD Video Upscaler',
      providerId: 'opendesign-account',
      providerKind: 'opendesign-account',
      modality: 'video',
      costTier: 'standard',
      categories: ['VIDEO_UPSCALE'],
    };
    assert.equal(modelMatchesMediaMode(odUpscaler, 'video', 'upscale'), true);
    assert.equal(
      selectMediaModel([odModels[1], odUpscaler], noAtlasKeyProviders, true, 'video', undefined, 'upscale')?.id,
      'opendesign:video-upscaler',
    );

    // 8. OpenDesign-only pool (AtlasCloud disabled) NEVER falls back to a plain model on specialized modes
    assert.equal(
      selectMediaModel([odModels[1]], noAtlasKeyProviders, true, 'video', 'opendesign:happywan', 'lipsync'),
      undefined,
    );

    // 9. Signed-in OpenDesign user without AtlasCloud key and empty odModels MUST NOT fall back to keyless AtlasCloud
    assert.equal(
      selectMediaModel(CURATED_MODELS, noAtlasKeyProviders, true, 'image', undefined, 'text-to-image'),
      undefined,
    );
    // ...unless another credentialed provider (e.g. keyed fal) is enabled
    const falModel: ModelDescriptor = {
      id: 'fal:flux-dev',
      name: 'Flux Dev',
      displayName: 'Flux Dev',
      providerId: 'fal',
      providerKind: 'fal',
      modality: 'image',
      costTier: 'standard',
      categories: ['TEXT-TO-IMAGE'],
      supportedModes: ['text-to-image'],
    };
    assert.equal(
      selectMediaModel(
        [...CURATED_MODELS, falModel],
        [
          ...noAtlasKeyProviders,
          { id: 'fal', kind: 'fal', name: 'fal', enabled: true, hasApiKey: true },
        ],
        true,
        'image',
        undefined,
        'text-to-image',
      )?.id,
      'fal:flux-dev',
    );
  });
});

describe('OPEND-7072 Headless Chrome E2E', () => {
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

  it('verifies click-to-spawn across all 8 node types, zero-overlap siblings, toggle, drag-connect, right-edge flip, short-viewport clamping & spawnPicker Esc', async (t) => {
    const indexPath = path.join(WEB_DIST_DIR, 'index.html');
    const chromePath = resolveChromePath();
    if (!existsSync(indexPath) || !chromePath) {
      t.skip('Requires built web/dist and local Chrome binary');
      return;
    }

    const tmpRoot = await makeTempDir('opentv-7072-e2e-');
    const handle = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir: path.join(tmpRoot, 'projects'),
      configPath: path.join(tmpRoot, 'config.json'),
      templatesPath: path.join(tmpRoot, 'templates.json'),
      webDistDir: WEB_DIST_DIR,
      enableWatcher: false,
      tracking: { spmA: null },
    });

    const { store } = handle;
    const { project, canvas: allNodesCanvas } = await store.createProject({ name: 'OPEND-7072 E2E' });

    const allTypes: NodeType[] = ['text', 'script', 'director', 'image', 'video', 'audio', 'editor', 'stage3d'];
    for (let i = 0; i < allTypes.length; i += 1) {
      const nodeType = allTypes[i];
      await store.addNode(project.id, allNodesCanvas.id, {
        id: `n-${nodeType}`,
        type: nodeType,
        position: { x: 100 + (i % 4) * 520, y: 100 + Math.floor(i / 4) * 480 },
        data: { label: `Node ${nodeType}` },
      });
    }

    const soloCanvas = await store.createCanvas(project.id, { name: '画布 2' });
    await store.addNode(project.id, soloCanvas.id, {
      id: 'n-solo-text',
      type: 'text',
      position: { x: 400, y: 240 },
      data: { label: '文本节点', prompt: 'cyberpunk rainy neon alley' },
    });

    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await launchBrowser(t, {
      executablePath: chromePath,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });

    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];

    t.after(() => handle.close());
    {
      const page = await browser.newPage();
      await page.setViewport({ width: 1440, height: 900 });
      page.on('pageerror', (err) => pageErrors.push(err instanceof Error ? err.message : String(err)));
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          const text = msg.text();
          // Headless CI containers without GPU/WebGL may log Three.js WebGL context init failure on Stage3DNode
          if (text.includes('THREE.WebGLRenderer')) return;
          consoleErrors.push(text);
        }
      });

      // 1. All 8 node types open QuickConnectMenu with valid options & polished zh tooltip
      await page.goto(`${url}/projects/${project.id}/canvas/${allNodesCanvas.id}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('.react-flow__node[data-id="n-stage3d"]', { timeout: 10000 });
      await new Promise((r) => setTimeout(r, 600));

      for (const nodeType of allTypes) {
        const hInfo = await page.evaluate((nid) => {
          const el = document.querySelector(`.react-flow__node[data-id="${nid}"] .otv-handle-right`) as HTMLElement | null;
          return el ? { rect: el.getBoundingClientRect().toJSON(), title: el.getAttribute('title') } : null;
        }, `n-${nodeType}`);
        assert.ok(hInfo, `Right '+' handle should exist on ${nodeType}`);
        assert.ok(hInfo.title?.includes('点击添加下游节点'), `Polished zh tooltip expected on ${nodeType}`);

        await page.mouse.click(hInfo.rect.x + hInfo.rect.width / 2, hInfo.rect.y + hInfo.rect.height / 2);
        await new Promise((r) => setTimeout(r, 150));

        const menuState = await page.evaluate(() => {
          const menu = document.querySelector('[data-testid="quick-connect-menu"]') as HTMLElement | null;
          const stage = document.querySelector('.otv-flow-wrap')!.getBoundingClientRect();
          const mRect = menu?.getBoundingClientRect();
          const labels = Array.from(menu?.querySelectorAll('.otv-quick-connect-label') ?? []).map(
            (e) => e.textContent?.trim() ?? '',
          );
          return {
            open: Boolean(menu),
            labels,
            insideStage: Boolean(
              mRect &&
                mRect.left >= stage.left - 1 &&
                mRect.top >= stage.top - 1 &&
                mRect.right <= stage.right + 1 &&
                mRect.bottom <= stage.bottom + 1,
            ),
          };
        });
        assert.equal(menuState.open, true, `QuickConnectMenu should open on ${nodeType}`);
        assert.ok(menuState.labels.length > 0, `Options expected for ${nodeType}`);
        assert.equal(menuState.insideStage, true, `Menu must stay inside stage for ${nodeType}`);
        if (nodeType === 'script' || nodeType === 'text') {
          assert.ok(menuState.labels.includes('文本'), `${nodeType} should offer 文本`);
          assert.ok(menuState.labels.includes('3D 导演台'), `${nodeType} should offer 3D 导演台`);
        }
        if (nodeType === 'image') {
          assert.ok(menuState.labels.includes('3D 导演台'), 'image should offer 3D 导演台');
        }

        await page.keyboard.press('Escape');
        await new Promise((r) => setTimeout(r, 100));
      }

      // 2. Solo text canvas: toggle same handle, Escape/outside cancel, sequential zero-overlap creation & persistence
      const soloUrl = `${url}/projects/${project.id}/canvas/${soloCanvas.id}`;
      await page.goto(soloUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.react-flow__node[data-id="n-solo-text"]', { timeout: 10000 });
      await new Promise((r) => setTimeout(r, 500));

      const getSoloHandle = () =>
        page.evaluate(() => {
          const el = document.querySelector('.react-flow__node[data-id="n-solo-text"] .otv-handle-right') as HTMLElement;
          return el.getBoundingClientRect().toJSON();
        });

      const h1 = await getSoloHandle();
      // Click once -> open
      await page.mouse.click(h1.x + h1.width / 2, h1.y + h1.height / 2);
      await new Promise((r) => setTimeout(r, 160));
      assert.equal(
        await page.evaluate(() => Boolean(document.querySelector('[data-testid="quick-connect-menu"]'))),
        true,
      );

      // Click SAME '+' handle again -> toggles closed with 0 nodes created
      await page.mouse.click(h1.x + h1.width / 2, h1.y + h1.height / 2);
      await new Promise((r) => setTimeout(r, 160));
      assert.deepEqual(
        await page.evaluate(() => ({
          open: Boolean(document.querySelector('[data-testid="quick-connect-menu"]')),
          nodes: document.querySelectorAll('.react-flow__node').length,
          edges: document.querySelectorAll('.react-flow__edge').length,
        })),
        { open: false, nodes: 1, edges: 0 },
      );

      // Re-open, navigate with ArrowDown (moves DOM focus in sync) + Enter to create 1st downstream node ('文生视频')
      await page.mouse.click(h1.x + h1.width / 2, h1.y + h1.height / 2);
      await new Promise((r) => setTimeout(r, 160));
      await page.keyboard.press('ArrowDown');
      const focusAfterArrow = await page.evaluate(() => {
        const items = Array.from(document.querySelectorAll('[data-testid="quick-connect-menu"] [role="menuitem"]'));
        return items.indexOf(document.activeElement as Element);
      });
      assert.equal(focusAfterArrow, 1, 'ArrowDown must move DOM focus to the second menuitem');

      // Focusing an external editable textarea while menu is open must NOT let ArrowDown/Enter hijack typing
      await page.evaluate(() => {
        const ta = document.createElement('textarea');
        ta.id = 'test-external-ta';
        document.body.appendChild(ta);
        ta.focus();
      });
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      const externalTaCheck = await page.evaluate(() => {
        const ta = document.getElementById('test-external-ta') as HTMLTextAreaElement | null;
        const val = ta?.value ?? '';
        ta?.remove();
        return {
          val,
          open: Boolean(document.querySelector('[data-testid="quick-connect-menu"]')),
          nodes: document.querySelectorAll('.react-flow__node').length,
        };
      });
      assert.equal(externalTaCheck.val, '\n', 'Enter inside external textarea must insert newline');
      assert.equal(externalTaCheck.open, true, 'Menu must not spawn from external textarea Enter');
      assert.equal(externalTaCheck.nodes, 1);

      // Move focus back into menu item 1 and confirm Enter creates the highlighted item
      await page.evaluate(() => {
        const items = document.querySelectorAll<HTMLButtonElement>('[data-testid="quick-connect-menu"] [role="menuitem"]');
        items[1]?.focus();
      });
      await page.keyboard.press('Enter');
      await new Promise((r) => setTimeout(r, 260));

      const afterFirst = await page.evaluate(() => {
        const nodes = Array.from(document.querySelectorAll('.react-flow__node')).map((el) => ({
          id: el.getAttribute('data-id'),
          selected: el.classList.contains('selected'),
          rect: el.getBoundingClientRect().toJSON(),
        }));
        return {
          open: Boolean(document.querySelector('[data-testid="quick-connect-menu"]')),
          nodes,
          edges: document.querySelectorAll('.react-flow__edge').length,
        };
      });
      assert.equal(afterFirst.open, false);
      assert.equal(afterFirst.nodes.length, 2);
      assert.equal(afterFirst.edges, 1);
      assert.equal(afterFirst.nodes[1].selected, true, 'Newly created downstream node must be selected');
      assert.ok(afterFirst.nodes[1].rect.left > afterFirst.nodes[0].rect.right, 'Downstream node must be placed to the right');

      // Click original text node '+' a 2nd time -> create 2nd downstream sibling ('文生图') -> ZERO OVERLAP
      const h2 = await getSoloHandle();
      await page.mouse.click(h2.x + h2.width / 2, h2.y + h2.height / 2);
      await new Promise((r) => setTimeout(r, 180));
      await page.click('[data-testid="quick-connect-menu"] .otv-quick-connect-item:first-child');
      await new Promise((r) => setTimeout(r, 280));

      const afterSecond = await page.evaluate(() => {
        const nodes = Array.from(document.querySelectorAll('.react-flow__node')).map((el) => ({
          id: el.getAttribute('data-id'),
          rect: el.getBoundingClientRect().toJSON(),
        }));
        return { nodes, edges: document.querySelectorAll('.react-flow__edge').length };
      });
      assert.equal(afterSecond.nodes.length, 3);
      assert.equal(afterSecond.edges, 2);
      const sib1 = afterSecond.nodes[1].rect;
      const sib2 = afterSecond.nodes[2].rect;
      const overlapY = Math.max(0, Math.min(sib1.bottom, sib2.bottom) - Math.max(sib1.top, sib2.top));
      assert.equal(overlapY, 0, `2nd sibling must NOT overlap 1st sibling (got overlapY=${overlapY})`);

      // Wait for debounced save and verify persistence on disk
      await new Promise((r) => setTimeout(r, 700));
      const persisted = await store.getCanvas(project.id, soloCanvas.id);
      assert.equal(persisted.nodes.length, 3);
      assert.equal(persisted.edges.length, 2);
      assert.ok(persisted.edges.every((e) => e.source === 'n-solo-text' && e.sourceHandle === 'out_text' && e.targetHandle === 'prompt'));

      // 3. Drag-connect to existing node -> connects WITHOUT opening QuickConnectMenu or creating a node
      await store.addNode(project.id, soloCanvas.id, {
        id: 'n-target-script',
        type: 'script',
        position: { x: 960, y: 80 },
        data: { label: 'Target Script' },
      });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.react-flow__node[data-id="n-target-script"]', { timeout: 10000 });
      await new Promise((r) => setTimeout(r, 500));

      const dragBoxes = await page.evaluate(() => {
        const src = document.querySelector('.react-flow__node[data-id="n-solo-text"] .otv-handle-right') as HTMLElement;
        const tgt = document.querySelector('.react-flow__node[data-id="n-target-script"] .otv-handle-left') as HTMLElement;
        return { src: src.getBoundingClientRect().toJSON(), tgt: tgt.getBoundingClientRect().toJSON() };
      });
      await page.mouse.move(dragBoxes.src.x + dragBoxes.src.width / 2, dragBoxes.src.y + dragBoxes.src.height / 2);
      await page.mouse.down();
      await page.mouse.move(dragBoxes.tgt.x + dragBoxes.tgt.width / 2, dragBoxes.tgt.y + dragBoxes.tgt.height / 2, { steps: 12 });
      await page.mouse.up();
      await new Promise((r) => setTimeout(r, 250));
      assert.deepEqual(
        await page.evaluate(() => ({
          open: Boolean(document.querySelector('[data-testid="quick-connect-menu"]')),
          nodes: document.querySelectorAll('.react-flow__node').length,
          edges: document.querySelectorAll('.react-flow__edge').length,
        })),
        { open: false, nodes: 4, edges: 3 },
      );

      // 4. Double-click blank canvas opens spawnPicker AND Escape closes it cleanly
      const blankCorner = await page.evaluate(() => {
        const stage = document.querySelector('.otv-flow-wrap')!.getBoundingClientRect();
        return { x: stage.right - 20, y: stage.bottom - 20 };
      });
      await page.mouse.click(blankCorner.x, blankCorner.y, { count: 2 });
      await new Promise((r) => setTimeout(r, 200));
      const pickerCheck = await page.evaluate(() => {
        const picker = document.querySelector('[data-testid="canvas-spawn-picker"]') as HTMLElement | null;
        const stage = document.querySelector('.otv-flow-wrap')!.getBoundingClientRect();
        const pRect = picker?.getBoundingClientRect();
        return {
          open: Boolean(picker),
          insideStage: Boolean(
            pRect &&
              pRect.left >= stage.left - 1 &&
              pRect.top >= stage.top - 1 &&
              pRect.right <= stage.right + 1 &&
              pRect.bottom <= stage.bottom + 1,
          ),
        };
      });
      assert.equal(pickerCheck.open, true);
      assert.equal(pickerCheck.insideStage, true, 'spawnPicker near bottom-right corner must stay inside stage');

      await page.keyboard.press('Escape');
      await new Promise((r) => setTimeout(r, 140));
      assert.equal(
        await page.evaluate(() => Boolean(document.querySelector('[data-testid="canvas-spawn-picker"]'))),
        false,
        'Escape must dismiss double-click spawnPicker',
      );

      // 5. Right-edge flip: place handle near right edge by panning viewport right -> menu flips left of '+' without covering it
      const rightEdgeCanvas = await store.createCanvas(project.id, { name: 'Edge Canvas' });
      await store.addNode(project.id, rightEdgeCanvas.id, {
        id: 'n-edge-text',
        type: 'text',
        position: { x: 400, y: 240 },
        data: { label: 'Edge Text' },
      });
      await page.goto(`${url}/projects/${project.id}/canvas/${rightEdgeCanvas.id}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('.react-flow__node[data-id="n-edge-text"]', { timeout: 10000 });
      await new Promise((r) => setTimeout(r, 500));

      // Pan the node toward the right edge of the canvas stage using pan mode (H)
      await page.keyboard.press('h');
      const panStart = await page.evaluate(() => {
        const stage = document.querySelector('.otv-flow-wrap')!.getBoundingClientRect();
        const handle = document.querySelector('.react-flow__node[data-id="n-edge-text"] .otv-handle-right')!.getBoundingClientRect();
        const deltaNeeded = stage.right - 36 - (handle.x + handle.width / 2);
        return { startX: stage.left + 80, startY: stage.top + 80, deltaNeeded };
      });
      await page.mouse.move(panStart.startX, panStart.startY);
      await page.mouse.down();
      await page.mouse.move(panStart.startX + panStart.deltaNeeded, panStart.startY, { steps: 10 });
      await page.mouse.up();
      await page.keyboard.press('v');
      await new Promise((r) => setTimeout(r, 200));

      const edgeHandle = await page.evaluate(() => {
        const el = document.querySelector('.react-flow__node[data-id="n-edge-text"] .otv-handle-right') as HTMLElement;
        return el.getBoundingClientRect().toJSON();
      });
      await page.mouse.click(edgeHandle.x + edgeHandle.width / 2, edgeHandle.y + edgeHandle.height / 2);
      await new Promise((r) => setTimeout(r, 200));
      const rightEdgeMenu = await page.evaluate(() => {
        const menu = document.querySelector('[data-testid="quick-connect-menu"]') as HTMLElement | null;
        const stage = document.querySelector('.otv-flow-wrap')!.getBoundingClientRect();
        const handle = document.querySelector('.react-flow__node[data-id="n-edge-text"] .otv-handle-right')!.getBoundingClientRect();
        const mRect = menu?.getBoundingClientRect();
        return {
          open: Boolean(menu),
          flippedX: menu?.getAttribute('data-flipped-x') === 'true',
          rightInside: Boolean(mRect && mRect.right <= stage.right + 1),
          doesNotCoverHandle: Boolean(mRect && mRect.right <= handle.left + 4),
        };
      });
      assert.equal(rightEdgeMenu.open, true);
      assert.equal(rightEdgeMenu.flippedX, true, 'Menu near right edge must flip horizontally');
      assert.equal(rightEdgeMenu.rightInside, true, 'Menu near right edge must stay inside stage');
      assert.equal(rightEdgeMenu.doesNotCoverHandle, true, 'Flipped menu must not cover the + handle');

      // 6. Wheel pan/zoom while QuickConnectMenu is open dismisses it (no stale floating menu)
      const stageMid = await page.evaluate(() => {
        const s = document.querySelector('.otv-flow-wrap')!.getBoundingClientRect();
        return { x: s.left + 80, y: s.top + 80 };
      });
      await page.mouse.move(stageMid.x, stageMid.y);
      await page.mouse.wheel({ deltaX: 0, deltaY: 100 });
      await new Promise((r) => setTimeout(r, 180));
      assert.equal(
        await page.evaluate(() => Boolean(document.querySelector('[data-testid="quick-connect-menu"]'))),
        false,
        'Wheel zoom/pan must dismiss QuickConnectMenu instead of leaving it floating detached',
      );

      // 7. Short viewport (960x420): collapse floating Agent overlay so canvas is unobstructed,
      // then verify QuickConnectMenu shrinks maxHeight and NEVER clips bottom
      await page.setViewport({ width: 960, height: 420 });
      await page.goto(`${url}/projects/${project.id}/canvas/${rightEdgeCanvas.id}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('.react-flow__node[data-id="n-edge-text"]', { timeout: 10000 });
      await new Promise((r) => setTimeout(r, 500));
      const collapseBtn = await page.$('button[title="收起面板"], button[title="Collapse"]');
      if (collapseBtn) {
        await collapseBtn.click();
        await new Promise((r) => setTimeout(r, 200));
      }

      const shortHandle = await page.evaluate(() => {
        const el = document.querySelector('.react-flow__node[data-id="n-edge-text"] .otv-handle-right') as HTMLElement;
        return el.getBoundingClientRect().toJSON();
      });
      await page.mouse.click(shortHandle.x + shortHandle.width / 2, shortHandle.y + shortHandle.height / 2);
      await new Promise((r) => setTimeout(r, 200));
      const shortMenuCheck = await page.evaluate(() => {
        const menu = document.querySelector('[data-testid="quick-connect-menu"]') as HTMLElement | null;
        const stage = document.querySelector('.otv-flow-wrap')!.getBoundingClientRect();
        const mRect = menu?.getBoundingClientRect();
        return {
          open: Boolean(menu),
          stageH: Math.round(stage.height),
          menuH: mRect ? Math.round(mRect.height) : 0,
          clippedBottom: Boolean(mRect && mRect.bottom > stage.bottom + 1),
          clippedTop: Boolean(mRect && mRect.top < stage.top - 1),
          clippedRight: Boolean(mRect && mRect.right > stage.right + 1),
        };
      });
      assert.equal(shortMenuCheck.open, true);
      assert.equal(shortMenuCheck.clippedBottom, false, 'Short viewport menu must NEVER clip bottom');
      assert.equal(shortMenuCheck.clippedTop, false);
      assert.equal(shortMenuCheck.clippedRight, false);
      assert.ok(shortMenuCheck.menuH <= shortMenuCheck.stageH - 20);

      // 8. Zoomed canvas (zoom out via Cmd/Ctrl+- and click '+') + English locale labels
      await page.setViewport({ width: 1440, height: 900 });
      await page.evaluate(() => {
        localStorage.setItem('opentv.locale', 'en-US');
      });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.react-flow__node[data-id="n-edge-text"]', { timeout: 10000 });
      await new Promise((r) => setTimeout(r, 500));

      // Zoom out twice via Cmd/Ctrl+- and verify QuickConnectMenu opens cleanly in English
      await page.keyboard.down('Meta');
      await page.keyboard.press('-');
      await page.keyboard.press('-');
      await page.keyboard.up('Meta');
      await new Promise((r) => setTimeout(r, 300));

      const zoomedHandle = await page.evaluate(() => {
        const el = document.querySelector('.react-flow__node[data-id="n-edge-text"] .otv-handle-right') as HTMLElement;
        return el.getBoundingClientRect().toJSON();
      });
      await page.mouse.click(zoomedHandle.x + zoomedHandle.width / 2, zoomedHandle.y + zoomedHandle.height / 2);
      await new Promise((r) => setTimeout(r, 200));
      const enZoomedMenu = await page.evaluate(() => {
        const menu = document.querySelector('[data-testid="quick-connect-menu"]') as HTMLElement | null;
        const stage = document.querySelector('.otv-flow-wrap')!.getBoundingClientRect();
        const mRect = menu?.getBoundingClientRect();
        const title = menu?.querySelector('.otv-quick-connect-title-text')?.textContent?.trim() ?? '';
        const labels = Array.from(menu?.querySelectorAll('.otv-quick-connect-label') ?? []).map(
          (e) => e.textContent?.trim() ?? '',
        );
        return {
          open: Boolean(menu),
          title,
          labels,
          insideStage: Boolean(
            mRect &&
              mRect.left >= stage.left - 1 &&
              mRect.top >= stage.top - 1 &&
              mRect.right <= stage.right + 1 &&
              mRect.bottom <= stage.bottom + 1,
          ),
        };
      });
      assert.equal(enZoomedMenu.open, true);
      assert.equal(enZoomedMenu.insideStage, true);
      assert.equal(enZoomedMenu.title, 'Generate with this node', `Expected EN title, got: ${enZoomedMenu.title}`);
      assert.ok(enZoomedMenu.labels.includes('Text'));
      assert.ok(enZoomedMenu.labels.includes('3D Director Stage'));

      // 9. Caller-level 9:16 tall-target collision test: spawning a 9:16 image node above an
      // existing node at y=620 in the target column must dodge the lower node cleanly.
      const tallCollisionCanvas = await store.createCanvas(project.id, { name: 'Tall Target Canvas' });
      await store.addNode(project.id, tallCollisionCanvas.id, {
        id: 'n-tall-anchor',
        type: 'text',
        position: { x: 100, y: 240 },
        data: { label: 'Anchor' },
      });
      await store.addNode(project.id, tallCollisionCanvas.id, {
        id: 'n-tall-lower',
        type: 'text',
        position: { x: 500, y: 620 },
        data: { label: 'Lower Obstacle' },
      });
      await page.goto(`${url}/projects/${project.id}/canvas/${tallCollisionCanvas.id}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('.react-flow__node[data-id="n-tall-lower"]', { timeout: 10000 });
      await new Promise((r) => setTimeout(r, 500));
      const tallHandle = await page.evaluate(() => {
        const el = document.querySelector('.react-flow__node[data-id="n-tall-anchor"] .otv-handle-right') as HTMLElement;
        return el.getBoundingClientRect().toJSON();
      });
      await page.mouse.click(tallHandle.x + tallHandle.width / 2, tallHandle.y + tallHandle.height / 2);
      await new Promise((r) => setTimeout(r, 180));
      await page.click('[data-testid="quick-connect-menu"] .otv-quick-connect-item:nth-child(2)');
      await new Promise((r) => setTimeout(r, 320));
      const tallOverlap = await page.evaluate(() => {
        const lower = document.querySelector('.react-flow__node[data-id="n-tall-lower"]')!.getBoundingClientRect();
        const spawned = Array.from(document.querySelectorAll('.react-flow__node')).find(
          (el) => !['n-tall-anchor', 'n-tall-lower'].includes(el.getAttribute('data-id') ?? ''),
        );
        const sRect = spawned?.getBoundingClientRect();
        if (!sRect) return { found: false, overlapY: -1 };
        const overlapY = Math.max(0, Math.min(lower.bottom, sRect.bottom) - Math.max(lower.top, sRect.top));
        return { found: true, overlapY };
      });
      assert.equal(tallOverlap.found, true);
      assert.equal(tallOverlap.overlapY, 0, `Tall 9:16 spawned node must not overlap lower node (overlapY=${tallOverlap.overlapY})`);

      // 10. Drag-to-blank-canvas keeps the pending draft wire & anchor handle visible while QuickConnectMenu is open
      const dragBlankCanvas = await store.createCanvas(project.id, { name: 'Drag Blank Canvas' });
      await store.addNode(project.id, dragBlankCanvas.id, {
        id: 'n-drag-video',
        type: 'video',
        position: { x: 140, y: 240 },
        data: { label: 'Drag Video' },
      });
      await page.goto(`${url}/projects/${project.id}/canvas/${dragBlankCanvas.id}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('.react-flow__node[data-id="n-drag-video"]', { timeout: 10000 });
      await new Promise((r) => setTimeout(r, 500));

      const dragBlankGeom = await page.evaluate(() => {
        const node = document.querySelector('.react-flow__node[data-id="n-drag-video"]') as HTMLElement;
        const handle = node.querySelector('.otv-handle-right') as HTMLElement;
        const hRect = handle.getBoundingClientRect().toJSON();
        return {
          selected: node.classList.contains('selected'),
          hx: hRect.x + hRect.width / 2,
          hy: hRect.y + hRect.height / 2,
          dropX: hRect.x + hRect.width / 2 + 180,
          dropY: hRect.y + hRect.height / 2 - 48,
        };
      });
      assert.equal(dragBlankGeom.selected, false, 'Anchor node should start unselected');

      await page.mouse.move(dragBlankGeom.hx, dragBlankGeom.hy);
      await page.mouse.down();
      await page.mouse.move(dragBlankGeom.dropX, dragBlankGeom.dropY, { steps: 12 });
      await page.mouse.up();
      await new Promise((r) => setTimeout(r, 180));

      const draftWhileMenuOpen = await page.evaluate(() => {
        const menu = document.querySelector('[data-testid="quick-connect-menu"]');
        const svg = document.querySelector('[data-testid="quick-connect-draft-line"]');
        const flowWrap = document.querySelector('.otv-flow-wrap');
        const pathEl = svg?.querySelector('path.otv-pending-connection-path') as SVGPathElement | null;
        const handleEl = document.querySelector('.react-flow__node[data-id="n-drag-video"] .otv-handle-right') as HTMLElement | null;
        const pRect = pathEl?.getBoundingClientRect();
        return {
          menuOpen: Boolean(menu),
          svgMounted: Boolean(svg),
          draftConnectingAttr: flowWrap?.getAttribute('data-draft-connecting'),
          channel: svg?.getAttribute('data-channel'),
          d: pathEl?.getAttribute('d') ?? '',
          pathWidth: pRect ? Math.round(pRect.width) : 0,
          pathHeight: pRect ? Math.round(pRect.height) : 0,
          handlePending: Boolean(handleEl?.classList.contains('otv-handle-pending')),
          handleOpacity: handleEl ? getComputedStyle(handleEl).opacity : '',
        };
      });
      assert.equal(draftWhileMenuOpen.menuOpen, true, 'QuickConnectMenu should open after dragging to blank canvas');
      assert.equal(draftWhileMenuOpen.svgMounted, true, 'Pending draft wire SVG must stay mounted while QuickConnectMenu is open');
      assert.equal(draftWhileMenuOpen.draftConnectingAttr, 'true', 'Flow wrap should expose data-draft-connecting="true" during drag-blank menu');
      assert.equal(draftWhileMenuOpen.channel, 'video');
      assert.ok(
        draftWhileMenuOpen.d.startsWith('M') && draftWhileMenuOpen.d.includes('C'),
        `Expected cubic bezier draft path, got: ${draftWhileMenuOpen.d}`,
      );
      assert.ok(draftWhileMenuOpen.pathWidth > 80, `Expected non-zero draft path width, got ${draftWhileMenuOpen.pathWidth}`);
      assert.ok(draftWhileMenuOpen.pathHeight > 10, `Expected non-zero draft path height, got ${draftWhileMenuOpen.pathHeight}`);
      assert.equal(draftWhileMenuOpen.handlePending, false, 'Dragged + handle should stay hidden without pending ring after wire drag-out');
      assert.equal(draftWhileMenuOpen.handleOpacity, '0', 'Anchor + handle must stay hidden (opacity: 0) while drag-blank wire is pending');

      await page.keyboard.press('Escape');
      await new Promise((r) => setTimeout(r, 150));
      assert.deepEqual(
        await page.evaluate(() => ({
          menuOpen: Boolean(document.querySelector('[data-testid="quick-connect-menu"]')),
          svgMounted: Boolean(document.querySelector('[data-testid="quick-connect-draft-line"]')),
          handlePending: Boolean(
            document.querySelector('.react-flow__node[data-id="n-drag-video"] .otv-handle-right.otv-handle-pending'),
          ),
        })),
        { menuOpen: false, svgMounted: false, handlePending: false },
        'Escape must dismiss QuickConnectMenu, remove pending draft wire, and clear pending handle state',
      );

      // Drag to blank again and pick a target node -> draft wire disappears and real edge + node are created
      await page.mouse.move(dragBlankGeom.hx, dragBlankGeom.hy);
      await page.mouse.down();
      await page.mouse.move(dragBlankGeom.dropX, dragBlankGeom.dropY, { steps: 12 });
      await page.mouse.up();
      await new Promise((r) => setTimeout(r, 180));
      await page.click('[data-testid="quick-connect-menu"] .otv-quick-connect-item:first-child');
      await new Promise((r) => setTimeout(r, 260));
      assert.deepEqual(
        await page.evaluate(() => ({
          menuOpen: Boolean(document.querySelector('[data-testid="quick-connect-menu"]')),
          svgMounted: Boolean(document.querySelector('[data-testid="quick-connect-draft-line"]')),
          nodes: document.querySelectorAll('.react-flow__node').length,
          edges: document.querySelectorAll('.react-flow__edge').length,
        })),
        { menuOpen: false, svgMounted: false, nodes: 2, edges: 1 },
        'Selecting a node from drag-blank QuickConnectMenu must replace draft wire with real node and edge',
      );

      // 11. Single handles, magnetic proximity tracking, universal disabled menu items, flowing edges,
      // immediate ref-chip injection & centered expandable composer
      const unifiedUxCanvas = await store.createCanvas(project.id, { name: 'Unified UX Canvas' });
      await store.addNode(project.id, unifiedUxCanvas.id, {
        id: 'n-empty-audio',
        type: 'audio',
        position: { x: 160, y: 240 },
        data: { label: 'Empty Audio' },
      });
      await store.addNode(project.id, unifiedUxCanvas.id, {
        id: 'n-check-editor',
        type: 'editor',
        position: { x: 760, y: 240 },
        data: { label: 'Check Editor' },
      });
      await page.goto(`${url}/projects/${project.id}/canvas/${unifiedUxCanvas.id}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('.react-flow__node[data-id="n-check-editor"]', { timeout: 10000 });
      await new Promise((r) => setTimeout(r, 500));

      const singleHandleCounts = await page.evaluate(() => ({
        audioIn: document.querySelectorAll('.react-flow__node[data-id="n-empty-audio"] .otv-handle-left').length,
        audioOut: document.querySelectorAll('.react-flow__node[data-id="n-empty-audio"] .otv-handle-right').length,
        editorIn: document.querySelectorAll('.react-flow__node[data-id="n-check-editor"] .otv-handle-left').length,
        editorOut: document.querySelectorAll('.react-flow__node[data-id="n-check-editor"] .otv-handle-right').length,
      }));
      assert.deepEqual(
        singleHandleCounts,
        { audioIn: 1, audioOut: 1, editorIn: 1, editorOut: 1 },
        'Every node must expose exactly one left input handle and one right output handle',
      );

      // Magnetic proximity tracking inside .otv-handle-zone-right
      const audioZoneGeom = await page.evaluate(() => {
        const zone = document.querySelector('.react-flow__node[data-id="n-empty-audio"] .otv-handle-zone-right') as HTMLElement;
        const zRect = zone.getBoundingClientRect();
        const handle = document.querySelector('.react-flow__node[data-id="n-empty-audio"] .otv-handle-right') as HTMLElement;
        const hRect = handle.getBoundingClientRect();
        return {
          zoneX: zRect.left + zRect.width * 0.65,
          zoneY: zRect.top + zRect.height * 0.72,
          handleX: hRect.x + hRect.width / 2,
          handleY: hRect.y + hRect.height / 2,
        };
      });
      await page.mouse.move(audioZoneGeom.zoneX, audioZoneGeom.zoneY);
      await new Promise((r) => setTimeout(r, 80));
      const magActive = await page.evaluate(() => {
        const handle = document.querySelector('.react-flow__node[data-id="n-empty-audio"] .otv-handle-right') as HTMLElement;
        return {
          magnetic: handle.getAttribute('data-magnetic'),
          magX: handle.style.getPropertyValue('--otv-mag-x'),
          magY: handle.style.getPropertyValue('--otv-mag-y'),
        };
      });
      assert.equal(magActive.magnetic, 'true', 'Right handle must activate magnetic tracking inside flanking zone');
      assert.ok(magActive.magX !== '' && magActive.magX !== '0px', `Expected non-zero --otv-mag-x, got: ${magActive.magX}`);
      assert.ok(magActive.magY !== '' && magActive.magY !== '0px', `Expected non-zero --otv-mag-y, got: ${magActive.magY}`);

      await page.mouse.move(10, 10);
      await new Promise((r) => setTimeout(r, 300));
      const magReset = await page.evaluate(() => {
        const handle = document.querySelector('.react-flow__node[data-id="n-empty-audio"] .otv-handle-right') as HTMLElement;
        return handle.getAttribute('data-magnetic');
      });
      assert.equal(magReset, null, 'Magnetic tracking must reset on pointer leave');

      // React sets onMouseLeave's relatedTarget to window when the pointer exits the viewport.
      const audioNode = '.react-flow__node[data-id="n-empty-audio"]';
      for (const side of ['left', 'right']) {
        const port = `${audioNode} .otv-handle-${side}`;
        const isMagnetic = () => page.$eval(port, (el) => el.hasAttribute('data-magnetic'));
        await page.hover(`${audioNode} .otv-handle-zone-${side}`);
        assert.ok(await isMagnetic(), `${side} handle must be tracking before leaving the window`);
        await page.mouse.move(-1, -1);
        assert.equal(await isMagnetic(), false, `${side} handle must reset on window exit`);
      }

      // Drag from empty audio node to blank canvas -> universal menu has disabled items + enabled 视频 -> creates flowing edge & immediate ref chip
      await page.mouse.move(audioZoneGeom.handleX, audioZoneGeom.handleY);
      await page.mouse.down();
      await page.mouse.move(audioZoneGeom.handleX + 180, audioZoneGeom.handleY - 40, { steps: 12 });
      await page.mouse.up();
      await new Promise((r) => setTimeout(r, 180));

      const audioMenuItems = await page.evaluate(() => {
        const items = Array.from(document.querySelectorAll('[data-testid="quick-connect-menu"] .otv-quick-connect-item'));
        return items.map((el) => ({
          label: el.querySelector('.otv-quick-connect-label')?.textContent?.trim() ?? '',
          disabled: el.getAttribute('data-disabled') === 'true',
        }));
      });
      const disabledMap = new Map(audioMenuItems.map((i) => [i.label, i.disabled]));
      assert.equal(disabledMap.get('Text'), true, `Audio -> Text should be dimmed/disabled; items=${JSON.stringify(audioMenuItems)}`);
      assert.equal(disabledMap.get('Image'), true, 'Audio -> Image should be dimmed/disabled');
      assert.equal(disabledMap.get('3D Director Stage'), true, 'Audio -> Stage3D should be dimmed/disabled');
      assert.equal(disabledMap.get('Script'), true, 'Audio -> Script should be dimmed/disabled');
      assert.equal(disabledMap.get('Video'), false, 'Audio -> Video should be enabled');

      await page.evaluate(() => {
        const items = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="quick-connect-menu"] .otv-quick-connect-item'));
        const videoBtn = items.find((b) => b.querySelector('.otv-quick-connect-label')?.textContent?.trim() === 'Video');
        videoBtn?.click();
      });
      await new Promise((r) => setTimeout(r, 320));

      const afterAudioSpawn = await page.evaluate(() => ({
        nodes: document.querySelectorAll('.react-flow__node').length,
        edges: document.querySelectorAll('.react-flow__edge').length,
        flowingPaths: document.querySelectorAll('.react-flow__edge .otv-edge-flow-overlay').length,
        audioRefChips: document.querySelectorAll('.otv-dock-ref-thumb[data-ref-kind="audio"]').length,
        expandBtn: Boolean(document.querySelector('[data-testid="dock-expand-prompt-btn"]')),
      }));
      assert.equal(afterAudioSpawn.nodes, 3);
      assert.equal(afterAudioSpawn.edges, 1);
      assert.equal(afterAudioSpawn.flowingPaths, 1, 'Newly spawned connected edge must render flowing overlay');
      assert.equal(afterAudioSpawn.audioRefChips, 1, 'Connected upstream audio node must immediately inject a dock reference chip');
      assert.equal(afterAudioSpawn.expandBtn, true);

      // Expand prompt composer into centered modal overlay, then collapse with Escape
      await page.click('[data-testid="dock-expand-prompt-btn"]');
      await new Promise((r) => setTimeout(r, 150));
      const expandedState = await page.evaluate(() => {
        const backdrop = document.querySelector('[data-testid="dock-expanded-backdrop"]');
        const wrap = document.querySelector('.otv-param-dock-wrap[data-expanded="true"]');
        const rect = wrap?.getBoundingClientRect();
        return {
          backdropOpen: Boolean(backdrop),
          wrapExpanded: Boolean(wrap),
          height: rect ? Math.round(rect.height) : 0,
        };
      });
      assert.equal(expandedState.backdropOpen, true, 'Expanding prompt must render centered backdrop');
      assert.equal(expandedState.wrapExpanded, true, 'Expanded dock wrap must have data-expanded="true"');
      assert.ok(expandedState.height >= 420, `Expanded dock should be tall & spacious, got ${expandedState.height}px`);

      await page.keyboard.press('Escape');
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(
        await page.evaluate(() => Boolean(document.querySelector('[data-testid="dock-expanded-backdrop"]'))),
        false,
        'Escape must collapse expanded prompt composer overlay',
      );

      // 12. Video -> Video whitelist connection + reverse locate + erase chip deletes edge
      const videoWhitelistCanvas = await store.createCanvas(project.id, { name: 'Video Whitelist Canvas' });
      await store.addNode(project.id, videoWhitelistCanvas.id, {
        id: 'n-src-video',
        type: 'video',
        position: { x: 140, y: 240 },
        data: { label: 'Source Video' },
      });
      await store.addNode(project.id, videoWhitelistCanvas.id, {
        id: 'n-tgt-video',
        type: 'video',
        position: { x: 640, y: 240 },
        data: { label: 'Target Video' },
      });
      await page.goto(`${url}/projects/${project.id}/canvas/${videoWhitelistCanvas.id}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('.react-flow__node[data-id="n-tgt-video"]', { timeout: 10000 });
      await new Promise((r) => setTimeout(r, 500));

      const v2vBoxes = await page.evaluate(() => {
        const src = document.querySelector('.react-flow__node[data-id="n-src-video"] .otv-handle-right') as HTMLElement;
        const tgt = document.querySelector('.react-flow__node[data-id="n-tgt-video"] .otv-handle-left') as HTMLElement;
        const tgtSurface = document.querySelector('.react-flow__node[data-id="n-tgt-video"] .otv-node-surface') as HTMLElement;
        return {
          src: src.getBoundingClientRect().toJSON(),
          tgt: tgt.getBoundingClientRect().toJSON(),
          tgtSurface: tgtSurface.getBoundingClientRect().toJSON(),
        };
      });
      await page.mouse.move(v2vBoxes.src.x + v2vBoxes.src.width / 2, v2vBoxes.src.y + v2vBoxes.src.height / 2);
      await page.mouse.down();
      await page.mouse.move(
        v2vBoxes.tgtSurface.x + 28,
        v2vBoxes.tgtSurface.y + v2vBoxes.tgtSurface.height / 2,
        { steps: 12 },
      );
      await new Promise((r) => setTimeout(r, 90));

      const duringDragVisuals = await page.evaluate(() => {
        const wrap = document.querySelector('.otv-flow-wrap');
        const srcHandle = document.querySelector('.react-flow__node[data-id="n-src-video"] .otv-handle-right') as HTMLElement | null;
        const tgtHandle = document.querySelector('.react-flow__node[data-id="n-tgt-video"] .otv-handle-left') as HTMLElement | null;
        const tgtNode = document.querySelector('.react-flow__node[data-id="n-tgt-video"] .otv-node') as HTMLElement | null;
        const tgtSurface = document.querySelector('.react-flow__node[data-id="n-tgt-video"] .otv-node-surface') as HTMLElement | null;
        const tgtActions = document.querySelector('.react-flow__node[data-id="n-tgt-video"] .otv-node-actions');
        return {
          connectingAttr: wrap?.getAttribute('data-connecting'),
          srcHandleOpacity: srcHandle ? getComputedStyle(srcHandle).opacity : '',
          tgtHandleOpacity: tgtHandle ? getComputedStyle(tgtHandle).opacity : '',
          tgtConnectTarget: tgtNode?.getAttribute('data-connect-target'),
          tgtConnectSide: tgtNode?.getAttribute('data-connect-side'),
          tgtTransform: tgtSurface ? getComputedStyle(tgtSurface).transform : '',
          tgtActionsVisible: Boolean(tgtActions),
        };
      });
      assert.equal(duringDragVisuals.connectingAttr, 'true', 'Flow wrap must expose data-connecting="true" while dragging wire');
      assert.equal(duringDragVisuals.srcHandleOpacity, '0', 'Source + handle must hide during wire drag');
      assert.equal(duringDragVisuals.tgtHandleOpacity, '0', 'Target + handle must hide during wire drag');
      assert.equal(duringDragVisuals.tgtConnectTarget, 'true', 'Hovered compatible target card must enter connect-target state');
      assert.equal(duringDragVisuals.tgtConnectSide, 'left', 'Downstream target card must report left connect side');
      assert.ok(
        duringDragVisuals.tgtTransform !== '' && duringDragVisuals.tgtTransform !== 'none',
        `Target card surface must tilt during drag hover (got transform=${duringDragVisuals.tgtTransform})`,
      );
      assert.equal(duringDragVisuals.tgtActionsVisible, false, 'Target floating toolbar must stay hidden during wire drag');

      await page.mouse.move(v2vBoxes.tgt.x + v2vBoxes.tgt.width / 2, v2vBoxes.tgt.y + v2vBoxes.tgt.height / 2, { steps: 4 });
      await page.mouse.up();
      await new Promise((r) => setTimeout(r, 260));

      assert.deepEqual(
        await page.evaluate(() => ({
          edges: document.querySelectorAll('.react-flow__edge').length,
          connectingAttr: document.querySelector('.otv-flow-wrap')?.getAttribute('data-connecting') ?? null,
          tgtConnectTarget:
            document.querySelector('.react-flow__node[data-id="n-tgt-video"] .otv-node')?.getAttribute('data-connect-target') ?? null,
        })),
        { edges: 1, connectingAttr: null, tgtConnectTarget: null },
        'Video -> Video drag-connect must succeed cleanly and clear drag states on release',
      );

      // Select target video -> video ref chip appears -> hover -> locate upstream video node
      await page.click('.react-flow__node[data-id="n-tgt-video"]');
      await page.waitForSelector('.otv-dock-ref-thumb[data-ref-kind="video"]', { timeout: 5000 });
      const chipBox = await page.$eval('.otv-dock-ref-thumb[data-ref-kind="video"]', (el) =>
        el.getBoundingClientRect().toJSON(),
      );
      await page.mouse.move(chipBox.x + chipBox.width / 2, chipBox.y + chipBox.height / 2);
      await page.waitForSelector('[data-testid="dock-ref-hovercard-locate"]', { timeout: 5000 });
      await page.click('[data-testid="dock-ref-hovercard-locate"]');
      await page.waitForSelector('.react-flow__node[data-id="n-src-video"].selected', { timeout: 5000 });
      assert.equal(
        await page.evaluate(() =>
          document.querySelector('.react-flow__node[data-id="n-src-video"]')?.classList.contains('selected'),
        ),
        true,
        'Clicking Locate on reference chip hovercard must select the upstream node',
      );

      // Locate can pan the target's center behind the chat pane. Fit both
      // nodes before clicking and wait for a stable, unobstructed target.
      await page.keyboard.down('Control');
      await page.keyboard.press('0');
      await page.keyboard.up('Control');
      await page.locator('.react-flow__node[data-id="n-tgt-video"]').filter(node => {
        const box = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }).setTimeout(5000).click();
      await page.waitForSelector('.otv-dock-ref-thumb[data-ref-kind="video"] [data-testid="dock-ref-remove-btn"]', {
        timeout: 5000,
      });
      await page.$eval('.otv-dock-ref-thumb[data-ref-kind="video"] [data-testid="dock-ref-remove-btn"]', (el) => {
        (el as HTMLElement).click();
      });
      await new Promise((r) => setTimeout(r, 240));
      assert.deepEqual(
        await page.evaluate(() => ({
          chips: document.querySelectorAll('.otv-dock-ref-thumb[data-ref-kind="video"]').length,
          edges: document.querySelectorAll('.react-flow__edge').length,
        })),
        { chips: 0, edges: 0 },
        'Erasing connected upstream reference chip must also remove the canvas edge',
      );

      assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
      assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`);
    }
  });
});
