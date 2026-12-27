import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createServer } from '../server/index.ts';
import { toAssetRef } from '../server/projects/asset-paths.ts';
import { inputImageMessage } from '../shared/content-policy.ts';
import { inputImageNotice } from '../web/src/i18n/content-policy.ts';
import { imageInputKey } from '../shared/rejected-image.ts';
import type { CanvasNode } from '../shared/types.ts';
import { makeValidPng, VALID_PNG_BUFFER } from './fixtures/media.ts';
import { launchBrowser, resolveChromeBinary } from './helpers/browser.ts';

test('adaptation handles rejected connected first frames', async t => {
  const executablePath = resolveChromeBinary();
  if (!executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires web build and Chrome');
  const root = await mkdtemp(path.join(tmpdir(), 'opentv-adapt-retry-'));
  const studio = await createServer({
    projectsDir: path.join(root, 'projects'), configPath: path.join(root, 'config.json'),
    templatesPath: path.join(root, 'templates.json'), webDistDir: path.resolve('web/dist'), enableWatcher: false,
  });
  t.after(async () => {
    await studio.close();
    await rm(root, { recursive: true, force: true });
  });
  t.mock.method(studio.providers, 'getAccountStatus', async () => ({ signedIn: true, installed: true, accountScope: 'test' }));
  t.mock.method(studio.providers, 'listModelsWithWarnings', async () => ({
    models: [{ id: 'opendesign:happywan', name: 'HappyWan', modality: 'video', providerKind: 'opendesign-account',
      providerId: 'opendesign-account', supportedModes: ['image-to-video'], available: true }], warnings: [],
  }));
  const { project, canvas } = await studio.store.createProject({ name: 'Adaptation' });
  const asset = await studio.store.saveAssetBuffer(project.id, {
    filename: 'frame.png', kind: 'image', buffer: VALID_PNG_BUFFER,
  });
  const frame: CanvasNode = {
    id: 'adapt-shot-1-img', type: 'image', position: { x: 0, y: 0 },
    data: { label: 'Frame', nodeType: 'image', status: 'completed', outputAssets: [toAssetRef(asset)] },
  };
  const node: CanvasNode = {
    id: 'adapt-shot-1-vid', type: 'video', position: { x: 500, y: 0 },
    data: { label: 'Shot', nodeType: 'video', mode: 'image-to-video', status: 'error', model: 'opendesign:magi-2',
      errorMessage: inputImageMessage, errorCode: 'input_image_rejected' },
  };
  const script: CanvasNode = {
    id: 'adapt-script', type: 'script', position: { x: -500, y: 0 },
    data: { label: 'Script', nodeType: 'script', status: 'completed', scriptShots: [{
      id: 'one', index: 1, title: 'Test shot', scene: 'Forest', visualPrompt: 'Forest', dialogue: '', durationSec: 5,
      imageNodeId: frame.id, videoNodeId: node.id,
    }] },
  };
  const graph = { nodes: [script, frame, node], edges: [{ id: 'first', source: frame.id, target: node.id, targetHandle: 'first_frame' }] };
  const key = imageInputKey({ ...canvas, ...graph }, node);
  assert.notEqual(key, '[]');
  node.data.rejectedImage = { key };
  const rejectedGraph = structuredClone(graph);
  const { url } = await studio.listen(0, '127.0.0.1');
  const browser = await launchBrowser(t, { executablePath, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 960 });
    await page.setRequestInterception(true);
    page.on('request', req => {
      if (req.url().endsWith('/video-orders/order/recover')) {
        return void req.respond({ status: 200, contentType: 'application/json',
          body: JSON.stringify({ status: 'failed', code: 'input_image_rejected' }) });
      }
      if (node.data.lastJobId && req.url().endsWith('/api/projects/' + project.id)) {
        return void req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({
          project: { ...project, videoOrders: [{ id: 'order', canvasId: canvas.id, nodeId: node.id,
            status: 'pending', take: { modelId: node.data.model } }] },
        }) });
      }
      if (!req.url().includes('/api/remake/adapt/review?')) return void req.continue();
      void req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({
        analysis: { id: 'review', title: 'Review', characters: [], suggestions: [], shots: [] },
        activeRunId: 'run', workflow: { runId: 'run', projectId: project.id, canvasId: canvas.id, adaptedTitle: 'Test shot',
          shots: [{ title: 'Test shot', dialogue: '', durationSec: 5, characterIds: [] }] },
      }) });
    });
    async function open(ready = '.adp-prod-shot-err') {
      await studio.store.updateCanvas(project.id, canvas.id, graph);
      await page.goto(url + '/remake?session=review&run=run');
      await page.waitForSelector(ready);
    }
    const inspect = '.adp-prod-error-bar button';
    const notice = inputImageNotice['zh-CN'];
    await t.test('an image rejection offers the canvas and never opens prompt revision', async () => {
      await open();
      assert.equal(await page.$eval('.adp-prod-shot-err', el => el.textContent), notice);
      const actions = await page.$eval('.adp-prod-shot-actions', el => (el as HTMLElement).innerText);
      await page.click(inspect);
      const editor = Boolean(await page.$('.adp-shot-revision'));
      assert.deepEqual({ actions, editor }, { actions: '去画布调整内容', editor: false });
    });
    await t.test('prompt rejections still offer director adjustment', async () => {
      node.data.errorMessage = 'input_policy';
      delete node.data.errorCode;
      delete node.data.rejectedImage;
      await open();
      assert.match(await page.$eval('.adp-prod-shot-actions', el => (el as HTMLElement).innerText), /导演调整这一镜/);
      await page.click(inspect);
      await page.waitForSelector('.adp-shot-revision');
    });
    await t.test('a recovered image rejection asks for a replacement instead of a reshoot', async () => {
      node.data.lastJobId = 'order';
      node.data.errorMessage = 'Video order still pending confirmation';
      // The pending order replaces the transient shot error as soon as the project loads.
      const recover = '[data-testid="adapt-recover-video"]';
      await open(recover);
      assert.equal(await page.$('.adp-prod-shot-err'), null);
      await page.locator(recover).click();
      await page.waitForFunction(text => document.body.innerText.includes(text) || document.body.innerText.includes('可重新拍摄'), {}, notice);
      const body = await page.evaluate(() => document.body.innerText);
      assert.deepEqual({ replace: body.includes(notice), reshoot: body.includes('可重新拍摄') }, { replace: true, reshoot: false });
    });
    await t.test('a later error cannot enable retry or model switching with the same frame', async () => {
      delete node.data.lastJobId;
      node.data.errorMessage = 'Video task failed.';
      node.data.rejectedImage = { key };
      async function retryStates() {
        await open();
        await page.waitForFunction(() => document.body.innerText.includes('HappyWan 重拍'));
        return page.$$eval('button', buttons => buttons
          .filter(button => /重试这一镜|HappyWan 重拍/.test(button.innerText)).map(button => button.disabled));
      }
      assert.deepEqual(await retryStates(), [true, true]);
      const replacement = await studio.store.saveAssetBuffer(project.id, {
        filename: 'new.png', kind: 'image', buffer: makeValidPng(50),
      });
      frame.data.outputAssets = [toAssetRef(replacement)];
      assert.deepEqual(await retryStates(), [false, false]);
    });
    await t.test('a locked character reference is part of the rejected input', async () => {
      const actor = await studio.store.saveAssetBuffer(project.id, {
        filename: 'actor.png', kind: 'image', buffer: makeValidPng(70),
      });
      const entities = [{ id: 'actor', name: 'Actor', kind: 'character' as const, description: '', visualPrompt: '',
        refAssetPath: actor.relativePath }];
      const consistencyLock = { locked: true, characterIds: ['actor'] };
      const shot = rejectedGraph.nodes.find(n => n.id === node.id)!;
      const locked = { ...rejectedGraph, consistencyLock };
      shot.data.rejectedImage = { key: imageInputKey({ ...canvas, ...locked }, shot, entities) };
      assert.notEqual(shot.data.rejectedImage.key, imageInputKey({ ...canvas, ...locked }, shot));
      await studio.store.updateCanvas(project.id, canvas.id, locked);
      async function actions() {
        await studio.store.updateProject(project.id, { entities });
        await page.goto(url + '/remake?session=review&run=run');
        await page.waitForSelector('.adp-prod-shot-actions button');
        return page.$eval('.adp-prod-shot-actions', el => el.textContent);
      }
      assert.equal(await actions(), '去画布调整内容');
      entities[0]!.refAssetPath = asset.relativePath;
      assert.match(await actions(), /重试这一镜/);
    });
  } finally {
    await browser.close();
  }
});
