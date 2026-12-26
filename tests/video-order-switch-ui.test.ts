import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTestViteModuleLoader } from './helpers/vite-loader.ts';
import type { CanvasDocument, CanvasNode, ProjectMetadata, VideoOrder } from '../shared/types.ts';
import { videoOrderInputKey } from '../shared/video-order-inputs.ts';

const film = (model: string, extra: Partial<CanvasNode['data']> = {}): CanvasNode => ({
  id: 'film', type: 'video', position: { x: 0, y: 0 },
  data: {
    label: 'Film', nodeType: 'video', status: 'waiting', model, providerId: 'opendesign-account', mode: 'text-to-video',
    prompt: 'neon rain', aspectRatio: '9:16', resolution: '720p', durationSec: 5, lastJobId: 'job-later', ...extra,
  },
});
const canvasOf = (node: CanvasNode): CanvasDocument => ({ id: 'c', projectId: 'p', name: 'Canvas', nodes: [node], edges: [], revision: 'r1' } as unknown as CanvasDocument);
const project = { aspectRatio: '9:16', entities: [] } as unknown as ProjectMetadata;
const order = (extra: Partial<VideoOrder> = {}): VideoOrder => ({
  id: 'job-old', jobId: 'job-old', taskId: 'vwt_old', accountHash: '', canvasId: 'c', nodeId: 'film', status: 'pending',
  waitTimedOut: 'needs_reconciliation', inputKey: videoOrderInputKey(project, canvasOf(film('opendesign:seedance-2-5-flash')), film('opendesign:seedance-2-5-flash')),
  take: { id: 't', createdAt: '', prompt: 'neon rain', modelId: 'opendesign:seedance-2-5-flash' }, ...extra,
});

async function loadUi(t: TestContext) {
  const vite = await createTestViteModuleLoader(t);
  Object.assign(globalThis, {
    document: { documentElement: { setAttribute() {}, style: {} } },
    window: { matchMedia: () => ({ matches: false }), setTimeout, clearTimeout },
  });
  const { useAppStore: store, initializeStore } = await vite.ssrLoadModule('/src/store/useAppStore.ts');
  const mount = initializeStore({ get: () => null, set() {} });
  t.after(async () => {
    await mount.dispose();
    Reflect.deleteProperty(globalThis, 'document');
    Reflect.deleteProperty(globalThis, 'window');
  });
  const { api } = await vite.ssrLoadModule('/src/api/client.ts');
  return { store, api, vite };
}

test('adaptation shots offer both choices for the order the server checks, after another job ran', async (t) => {
  const { vite } = await loadUi(t);
  const { shotRecoveries, switchedShotOrder, ShotOrderChoice } = await vite.ssrLoadModule('/src/components/remake/ShotOrderChoice.tsx');
  const node = film('opendesign:magi-2');
  const canvas = canvasOf(node);
  const withOrders = (videoOrders: VideoOrder[]) => ({ ...project, videoOrders });
  // lastJobId moved on to a job that failed before a receipt, or to a workflow child.
  const [recovery] = shotRecoveries(withOrders([order()]), 'c', [node]);
  assert.equal(recovery?.id, 'job-old');
  assert.equal(recovery.nodeId, 'film');
  assert.ok(switchedShotOrder(recovery, node, canvas, undefined), 'the shot offers both choices');
  assert.deepEqual(shotRecoveries(withOrders([order({ supersededBy: 'job-new' })]), 'c', [node]), [], 'a superseded order is not offered');
  const html = renderToStaticMarkup(React.createElement(ShotOrderChoice, {
    number: 1, order: order(), busy: false, onCheck() {}, onConfirmNew() {},
  }));
  assert.match(html, /vwt_old/);
  assert.match(html, /data-testid="adapt-check-original-1"/);
  assert.match(html, /data-testid="adapt-confirm-new-1"/);
});

function seed(store: { setState: (s: object) => void; getState: () => Record<string, unknown> }, node: CanvasNode, calls: string[]) {
  const canvas = canvasOf(node);
  store.setState({
    activeProjectId: 'p', activeCanvasId: 'c', canvases: { 'p:c': canvas }, bootstrapped: true,
    projects: [{ ...project, id: 'p', name: 'P', activeCanvasId: 'c', canvases: [{ id: 'c', name: 'Canvas' }], videoOrders: [order()] }],
    pushToast: (message: string) => { calls.push('toast:' + message); },
    requestConfirmation: async (message: string) => { calls.push('confirm:' + message); return true; },
    saveActiveCanvas: async () => {}, refreshProjects: async () => {}, refreshProjectAssets: async () => {},
    modelsLoaded: true, modelsStatus: 'ready', modelWarnings: [],
    accountStatus: { mode: 'opendesign', signedIn: true, connectorInstalled: true, accountScope: 'acct' },
    models: ['magi-2', 'seedance-2-5-flash'].map(id => ({
      ...(store.getState().models as object[])[0],
      id: 'opendesign:' + id, displayName: id, providerId: 'opendesign-account', providerKind: 'opendesign-account',
      modality: 'video', available: true, supportedModes: ['text-to-video'],
    })),
  });
}

test('confirming one new order validates the node before asking, and a plain run asks nothing', async (t) => {
  const { store, api } = await loadUi(t);
  const calls: string[] = [];
  const runs: unknown[][] = [];
  api.runNode = async (...args: unknown[]) => { runs.push(args); throw new Error('stop'); };

  // An invalid new request is reported without the charge confirmation.
  seed(store, film('opendesign:magi-2', { prompt: '' }), calls);
  await store.getState().runNode('film', undefined, 'job-old');
  assert.ok(calls.some(call => call.startsWith('toast:')), calls.join('\n'));
  assert.ok(!calls.some(call => call.startsWith('confirm:')), calls.join('\n'));
  assert.equal(runs.length, 0);

  // A plain run with switched settings only checks the original order on the server.
  calls.length = 0;
  seed(store, film('opendesign:magi-2'), calls);
  await store.getState().runNode('film');
  assert.ok(!calls.some(call => call.startsWith('confirm:')), calls.join('\n'));
  assert.equal(runs.length, 1, calls.join('\n'));
  assert.equal(runs[0][8], undefined, 'no new order is confirmed');

  // A valid confirmed choice asks once and names the original order.
  calls.length = 0;
  seed(store, film('opendesign:magi-2'), calls);
  await store.getState().runNode('film', undefined, 'job-old');
  assert.equal(calls.filter(call => call.startsWith('confirm:')).length, 1, calls.join('\n'));
  assert.equal(runs.length, 2);
  assert.equal(runs[1][8], 'job-old');

  // The original order settled while the dialog was open: nothing is submitted.
  calls.length = 0;
  seed(store, film('opendesign:magi-2'), calls);
  store.setState({
    requestConfirmation: async () => {
      const [current] = store.getState().projects as ProjectMetadata[];
      store.setState({ projects: [{ ...current, videoOrders: [order({ status: 'saved' })] }] });
      return true;
    },
  });
  await store.getState().runNode('film', undefined, 'job-old');
  assert.equal(runs.length, 2, 'no order after the original settled');
  assert.ok(calls.some(call => call.startsWith('toast:')), calls.join('\n'));
});

test('a superseded original order no longer gates ordinary runs on the canvas', async (t) => {
  const { store, api } = await loadUi(t);
  const calls: string[] = [];
  const runs: unknown[][] = [];
  const recovered: string[] = [];
  api.runNode = async (...args: unknown[]) => { runs.push(args); throw new Error('stop'); };
  for (const [model, status] of [['opendesign:magi-2', 'pending'], ['opendesign:seedance-2-5-flash', 'pending'],
    ['opendesign:magi-2', 'saved']] as const) {
    seed(store, film(model), calls);
    const [current] = store.getState().projects as ProjectMetadata[];
    store.setState({
      projects: [{ ...current, videoOrders: [order({ status, supersededBy: 'job-byok' })] }],
      recoverVideoOrder: async (id: string) => { recovered.push(id); },
    });
    await store.getState().runNode('film');
  }
  assert.deepEqual(recovered, [], 'no recover-only shortcut for a superseded order');
  assert.ok(!calls.some(call => call.startsWith('confirm:')), calls.join('\n'));
  assert.equal(runs.length, 3);
  assert.ok(runs.every(args => args[8] === undefined), 'no confirmation for the superseded order');
});

test('an unchanged Sync order is checked before preflight without another send confirmation', async t => {
  const { store, api } = await loadUi(t);
  const node = film('sync-3', { mode: 'lipsync', providerId: 'studio' });
  const calls: string[] = [];
  seed(store, node, calls);
  api.runNode = async () => { throw new Error('Unexpected generation'); };
  for (const status of ['pending', 'succeeded'] as const) {
    const prior = order({ status, waitTimedOut: undefined, inputKey: videoOrderInputKey(project, canvasOf(node), node),
      compatible: { protocol: 'sync-lipsync', providerId: 'studio' } });
    const [current] = store.getState().projects as ProjectMetadata[];
    store.setState({ projects: [{ ...current, videoOrders: [prior] }],
      recoverVideoOrder: async (id: string) => { calls.push(id); } });
    await store.getState().runNode('film');
    assert.deepEqual(calls.splice(0), [prior.id]);
  }
});

test('unchanged reference orders recover before validation without a timeout flag', async t => {
  const { store, api } = await loadUi(t);
  const calls: string[] = [];
  api.runNode = async () => { calls.push('submitted'); throw new Error('unexpected submission'); };
  for (const protocol of ['openrouter-reference', 'runway-reference'] as const) {
    for (const status of ['pending', 'succeeded'] as const) {
      const model = protocol === 'openrouter-reference' ? 'bytedance/seedance-2.0' : 'seedance2';
      const node = film(model, { providerId: 'studio', mode: 'reference-to-video', prompt: '',
        referenceLinks: [{ kind: 'video', url: 'https://cdn.example/clip.mp4' }] });
      seed(store, node, calls);
      const id = protocol + '-' + status;
      const latest = order({ id, status, compatible: { providerId: 'studio', protocol }, waitTimedOut: undefined,
        inputKey: videoOrderInputKey(project, canvasOf(node), node) });
      store.setState({
        projects: [{ ...store.getState().projects[0], videoOrders: [latest] }],
        recoverVideoOrder: async (key: string) => { calls.push(key); },
      });
      await store.getState().runNode(node.id);
      assert.deepEqual(calls.splice(0), [id]);
      store.getState().updateNode(node.id, { referenceLinks: [] }, false);
      await store.getState().runNode(node.id);
      assert.ok(!calls.includes(id) && !calls.includes('submitted'));
      calls.length = 0;
    }
  }
});

test('reference link edits invalidate the completed node and its descendants only when the links change', async t => {
  const { store } = await loadUi(t);
  const links = [{ kind: 'video' as const, url: 'https://cdn.example/clip.mp4' }];
  const node = film('seedance2', { status: 'completed', mode: 'reference-to-video', referenceLinks: links,
    outputAssets: [{ id: 'asset', kind: 'video', name: 'out', relativePath: 'out.mp4', createdAt: '' }] });
  seed(store, node, []);
  const canvas = canvasOf(node);
  canvas.nodes.push({ ...film('next', { status: 'completed' }), id: 'next' });
  canvas.edges = [{ id: 'edge', source: node.id, target: 'next' }];
  store.setState({ canvases: { 'p:c': canvas } });
  const stale = () => store.getState().canvases['p:c'].nodes.map((n: CanvasNode) => Boolean(n.data.stale));
  store.getState().updateNode(node.id, { referenceLinks: structuredClone(links) });
  assert.deepEqual(stale(), [false, false]);
  store.getState().updateNode(node.id, { referenceLinks: [] });
  assert.deepEqual(stale(), [true, true]);
});

test('an unresolved compatible edit precedes invalid draft checks in a node run', async t => {
  const { store } = await loadUi(t);
  const calls: string[] = [];
  seed(store, film('removed', { prompt: '', providerId: 'studio', mode: 'image-to-video' }), calls);
  for (const status of ['pending', 'succeeded'] as const) {
    const prior = order({ status, waitTimedOut: undefined, compatible: { protocol: 'openai-videos', providerId: 'studio' },
      take: { ...order().take, mode: 'video-to-video' } });
    store.setState({ projects: [{ ...store.getState().projects[0], videoOrders: [prior] }],
      recoverVideoOrder: async (id: string) => { calls.push(id); } });
    await store.getState().runNode('film');
    assert.deepEqual(calls.splice(0), [prior.id]);
  }
});

test('the replacement warning promises a separate version only for recognizable recoverable receipts', async t => {
  const { store } = await loadUi(t);
  const protocols = ['openai-videos', 'ark-video', 'agnes-video', 'sync-lipsync', 'runway-video', 'runway-reference',
    'openrouter-reference', 'runway-video-upscale', 'openrouter-video-upscale'] as const;
  const cases = [order(), ...protocols.map(protocol => order({ compatible: { providerId: 'studio', protocol } }))];
  const invalid = [
    order({ compatible: { providerId: 'studio', protocol: 'unknown' } as unknown as VideoOrder['compatible'] }),
    order({ compatible: { providerId: 'studio', protocol: 'openai-videos' }, take: { ...order().take, modelId: undefined } }),
    order({ compatible: { providerId: '', protocol: 'sync-lipsync' } }),
  ];
  for (const original of [...cases, ...invalid]) {
    seed(store, film('opendesign:magi-2'), []);
    const [current] = store.getState().projects as ProjectMetadata[];
    let warning = '';
    store.setState({
      locale: 'en-US', projects: [{ ...current, videoOrders: [original] }],
      requestConfirmation: async (message: string) => { warning = message; return false; },
    });
    await store.getState().runNode('film', undefined, original.id);
    assert.match(warning, /vwt_old/);
    assert.equal(/version/i.test(warning), cases.includes(original), String(original.compatible?.protocol));
  }
});

for (const both of [true, false]) {
  test('workflow retains ' + (both ? 'two pending edits' : 'a pending edit and a runnable sibling'), async t => {
    const { store, api } = await loadUi(t);
    const calls: string[] = [];
    const draft = film('removed', { prompt: '', providerId: 'studio', mode: 'image-to-video' });
    seed(store, draft, calls);
    const canvas = canvasOf(draft);
    canvas.nodes.push({ ...(both ? draft : film('opendesign:magi-2')), id: 'other' });
    const videoOrders = (both ? canvas.nodes : [draft]).map((node, i) => order({
      id: 'order-' + i, nodeId: node.id, status: 'pending', waitTimedOut: undefined,
      compatible: { protocol: 'openai-videos', providerId: 'studio' }, take: { ...order().take, mode: 'video-to-video' },
    }));
    store.setState({ projects: [{ ...store.getState().projects[0], videoOrders }], canvases: { 'p:c': canvas },
      recoverVideoOrder: async (id: string) => { calls.push(id); } });
    const submitted: unknown[] = [];
    api.runWorkflow = async (_p: string, _c: string, scope: unknown) => { submitted.push(scope); return {}; };
    const scope = both ? { all: true } : { nodeIds: ['film', 'other'] };
    await store.getState().runWorkflow(scope);
    assert.deepEqual(submitted, [scope], JSON.stringify({ submitted, calls }));
    assert.ok(!calls.some(c => c.startsWith('order-')));
  });
}

test('runNode keeps video settings downgrade confirmation for stale pending receipts and blocks submission when declined', async t => {
  const { store, api } = await loadUi(t);
  const calls: string[] = [];
  const happywanLite = {
    id: 'opendesign:happywan-lite', name: 'happywan-lite', displayName: 'HappyWan Lite',
    providerId: 'opendesign-account', providerKind: 'opendesign-account', modality: 'video',
    available: true, categories: ['TEXT-TO-VIDEO'], costTier: 'standard', supportedModes: ['text-to-video'],
    capabilities: { durations: [4], defaultDuration: 4, resolutions: ['480p'], defaultResolution: '480p', aspectRatios: ['9:16'], defaultAspectRatio: '9:16' },
  };
  const downgradeNode = film(happywanLite.id, { mode: 'text-to-video', durationSec: 8, resolution: '1080p', aspectRatio: '9:16' });
  seed(store, downgradeNode, calls);
  let dispatchedArgs: unknown[] | undefined;
  let runCalls = 0;
  api.runNode = async (...args: unknown[]) => {
    runCalls += 1;
    dispatchedArgs = args;
    return { canvas: canvasOf(downgradeNode) };
  };
  const [current] = store.getState().projects as ProjectMetadata[];
  // Studio still holds a pending receipt (serialized without take specs) that the server may have already marked failed.
  const staleReceipt = order({
    id: 'ord-stale-hw',
    waitTimedOut: undefined,
    inputKey: videoOrderInputKey(project, canvasOf(downgradeNode), downgradeNode),
    take: { id: 't0', createdAt: '', prompt: 'neon rain', modelId: happywanLite.id },
  });
  store.setState({
    locale: 'en-US',
    models: [happywanLite],
    providers: [{ id: 'opendesign-account', kind: 'opendesign-account', name: 'OpenDesign', enabled: true, hasApiKey: true }],
    projects: [{ ...current, videoOrders: [staleReceipt] }],
    requestConfirmation: async (message: string) => {
      calls.push('confirm:' + message);
      return false;
    },
  });

  // Declining the downgrade confirmation prevents submission even with the stale pending receipt.
  await store.getState().runNode('film');
  assert.equal(runCalls, 0);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /video settings/i);
  assert.match(calls[0], /8s 1080p → 4s 480p/);

  // Accepting the downgrade confirmation followed by the generic charge warning submits with resolved specs.
  calls.length = 0;
  store.setState({
    requestConfirmation: async (message: string) => {
      calls.push('confirm:' + message);
      return true;
    },
  });
  await store.getState().runNode('film');
  assert.equal(runCalls, 1);
  assert.equal(calls.length, 2, calls.join('\n'));
  assert.match(calls[0], /8s 1080p → 4s 480p/);
  assert.deepEqual({ ...(dispatchedArgs?.[6] as Record<string, unknown>) }, { film: { durationSec: 4, resolution: '480p' } });

  // Guaranteed recovery-only orders (e.g. waitTimedOut unchanged receipt) still recover directly without prompting.
  calls.length = 0;
  const recovered: string[] = [];
  store.setState({
    projects: [{ ...current, videoOrders: [{ ...staleReceipt, id: 'ord-recover-only', waitTimedOut: 'needs_reconciliation' }] }],
    recoverVideoOrder: async (id: string) => { recovered.push(id); },
  });
  await store.getState().runNode('film');
  assert.deepEqual(recovered, ['ord-recover-only']);
  assert.equal(runCalls, 1);
  assert.deepEqual(calls, []);
});

test('transient loadSessions failures release unhydrated auto-rebind guard without clearing hydrated sessions or dropping concurrent SSE loads', async t => {
  const { store, api, vite } = await loadUi(t);
  const { hasActiveCanvasAgentTurn } = await vite.ssrLoadModule('/src/components/canvas/DockAudioSpecSection.tsx');
  assert.equal(hasActiveCanvasAgentTurn(store.getState(), 'p-fail', 'c1'), true);
  t.mock.method(api, 'listAgentSessions', async () => { throw new Error('transient offline'); });
  await store.getState().loadSessions('p-fail', 'c1');
  assert.deepEqual(store.getState().sessions['p-fail'], []);
  assert.equal(hasActiveCanvasAgentTurn(store.getState(), 'p-fail', 'c1'), false);

  await store.getState().loadSessions('p-fail-proj');
  assert.deepEqual(store.getState().sessions['p-fail-proj'], []);
  assert.equal(hasActiveCanvasAgentTurn(store.getState(), 'p-fail-proj', 'c1'), false);

  const existing = [{ id: 's1', projectId: 'p-fail', canvasId: 'c1', state: 'idle', messages: [], createdAt: '', updatedAt: '' }];
  store.setState({ sessions: { ...store.getState().sessions, 'p-fail': existing } });
  await store.getState().loadSessions('p-fail', 'c1');
  assert.deepEqual(store.getState().sessions['p-fail'], existing);

  // Project-level loadSessions must merge (not drop) the full list when a single-session SSE event arrives mid-flight.
  let resolveLoad!: (list: unknown[]) => void;
  api.listAgentSessions = () => new Promise(resolve => { resolveLoad = resolve; });
  const inFlight = store.getState().loadSessions('p-concurrent');
  const sseSession = { id: 's-sse', projectId: 'p-concurrent', canvasId: 'c1', agentId: 'custom', state: 'running', messages: [], createdAt: '2026-01-01T00:00:02Z', updatedAt: '2026-01-01T00:00:02Z' };
  store.getState().handleAppEvent({ type: 'agent:session', projectId: 'p-concurrent', canvasId: 'c1', payload: { session: sseSession } });
  resolveLoad([
    { id: 's-old-1', projectId: 'p-concurrent', canvasId: 'c1', agentId: 'custom', state: 'idle', messages: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
    { id: 's-old-2', projectId: 'p-concurrent', canvasId: 'c2', agentId: 'custom', state: 'idle', messages: [], createdAt: '2026-01-01T00:00:01Z', updatedAt: '2026-01-01T00:00:01Z' },
  ]);
  await inFlight;
  const mergedIds = (store.getState().sessions['p-concurrent'] as Array<{ id: string }>).map(s => s.id).sort();
  assert.deepEqual(mergedIds, ['s-old-1', 's-old-2', 's-sse']);
});
