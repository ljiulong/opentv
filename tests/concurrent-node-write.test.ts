import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createOpenTvAgentTools, createPiExtraTools } from '../server/agents/pi-tools.ts';
import { computeStructuralCanvasRevision, TurnGuard } from '../server/agents/turn-guard.ts';
import { handleMcpHttp } from '../server/mcp/http.ts';
import { callOpenTvMcpTool } from '../server/mcp/tools.ts';
import { extractProjectEntities } from '../server/projects/entities.ts';
import { CanvasRevisionConflictError, ProjectStore } from '../server/projects/store.ts';
import { WorkflowExecutor, type ProviderGatewayLike } from '../server/workflows/executor.ts';
import { formatAgentToolSummary, formatConsumerAgentError } from '../shared/agent-utils.ts';
import { sanitizeUserErrorMessage } from '../shared/media-limit.ts';
import { VALID_PNG_BUFFER } from './fixtures/media.ts';
import { createServer } from './fixtures/server.ts';

async function setupTwoShotCanvas(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-concurrent-write-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { project, canvas } = await store.createProject({ name: 'Concurrent writes' });
  const ids = [project.id, canvas.id] as const;
  await store.addNode(...ids, { id: 'shot-1', type: 'image', data: { prompt: 'shot 1' } });
  const { canvas: ready } = await store.addNode(...ids, { id: 'shot-2', type: 'image', data: { prompt: 'shot 2' } });
  return { ids, store, revision: ready.revision! };
}

test('concurrent unguarded node runs save both outputs even when canvas.revision advances mid-flight', async t => {
  const { ids, store, revision: initialRevision } = await setupTwoShotCanvas(t);
  const shot1Entered = Promise.withResolvers<void>();
  const shot1Release = Promise.withResolvers<void>();
  const shot2Entered = Promise.withResolvers<void>();
  const shot2Release = Promise.withResolvers<void>();

  const providers: ProviderGatewayLike = {
    async generateText() { throw new Error('unexpected text call'); },
    async generateImage(input) {
      if (input.prompt === 'shot 1') {
        shot1Entered.resolve();
        await shot1Release.promise;
      } else {
        shot2Entered.resolve();
        await shot2Release.promise;
      }
      return {
        model: 'mock-image',
        outputs: [{ buffer: VALID_PNG_BUFFER, mimeType: 'image/png' }],
      };
    },
    async generateVideo() { throw new Error('unexpected video call'); },
    async generateAudio() { throw new Error('unexpected audio call'); },
  };

  const executor = new WorkflowExecutor(store, providers);

  // Start shot-1 from initialRevision; wait until it marks itself running (bumping revision).
  const run1 = executor.runNode(...ids, 'shot-1', { expectedRevision: initialRevision });
  await shot1Entered.promise;
  const revAfterShot1Start = (await store.getCanvas(...ids)).revision!;
  assert.notEqual(revAfterShot1Start, initialRevision);

  // Start shot-2 while shot-1 is still generating, using the latest revision at launch.
  const run2 = executor.runNode(...ids, 'shot-2', { expectedRevision: revAfterShot1Start });
  await shot2Entered.promise;

  // Finish shot-2 first, then shot-1 — neither may throw CanvasRevisionConflictError or drop its asset.
  shot2Release.resolve();
  const res2 = await run2;
  shot1Release.resolve();
  const res1 = await run1;

  assert.equal(res1.node.data.status, 'completed');
  assert.equal(res2.node.data.status, 'completed');
  assert.equal(res1.node.data.outputAssets?.length, 1);
  assert.equal(res2.node.data.outputAssets?.length, 1);

  const finalCanvas = await store.getCanvas(...ids);
  const finalShot1 = finalCanvas.nodes.find((n) => n.id === 'shot-1');
  const finalShot2 = finalCanvas.nodes.find((n) => n.id === 'shot-2');
  assert.equal(finalShot1?.data.status, 'completed');
  assert.equal(finalShot1?.data.outputAssets?.length, 1);
  assert.equal(finalShot2?.data.status, 'completed');
  assert.equal(finalShot2?.data.outputAssets?.length, 1);
});

test('an unrelated canvas edit during an unguarded node run does not drop the finished output, while stale launch revision still rejects', async t => {
  const { ids, store, revision: initialRevision } = await setupTwoShotCanvas(t);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();

  const providers: ProviderGatewayLike = {
    async generateText() { throw new Error('unexpected text call'); },
    async generateImage() {
      entered.resolve();
      await release.promise;
      return {
        model: 'mock-image',
        outputs: [{ buffer: VALID_PNG_BUFFER, mimeType: 'image/png' }],
      };
    },
    async generateVideo() { throw new Error('unexpected video call'); },
    async generateAudio() { throw new Error('unexpected audio call'); },
  };

  const executor = new WorkflowExecutor(store, providers);

  // Stale expectedRevision at launch must still fail immediately before dispatch.
  await assert.rejects(
    executor.runNode(...ids, 'shot-1', { expectedRevision: 'stale-revision-sha' }),
    CanvasRevisionConflictError,
  );

  // Launch with current revision, then apply an unrelated canvas edit while running.
  const run = executor.runNode(...ids, 'shot-1', { expectedRevision: initialRevision });
  await entered.promise;
  await store.updateNode(...ids, 'shot-2', { data: { prompt: 'edited while shot-1 runs' } });
  release.resolve();

  const res = await run;
  assert.equal(res.node.data.status, 'completed');
  assert.equal(res.node.data.outputAssets?.length, 1);

  const finalCanvas = await store.getCanvas(...ids);
  assert.equal(finalCanvas.nodes.find((n) => n.id === 'shot-1')?.data.outputAssets?.length, 1);
  assert.equal(finalCanvas.nodes.find((n) => n.id === 'shot-2')?.data.prompt, 'edited while shot-1 runs');
});

test('sanitizeUserErrorMessage replaces raw Canvas revision conflict SHA copy with friendly localized messages', () => {
  const raw =
    'Canvas revision conflict: expected 57f5d3a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9, ' +
    'but current canvas revision is 99887766554433221100aabbccddeeff99887766554433221100aabbccddeeff. Re-read the canvas before writing.';

  const zh = sanitizeUserErrorMessage(raw, true);
  const en = sanitizeUserErrorMessage(raw, false);

  assert.ok(zh && !/[0-9a-f]{16,}/i.test(zh) && !zh.includes('Canvas revision conflict'));
  assert.ok(en && !/[0-9a-f]{16,}/i.test(en) && !en.includes('57f5d3'));
  assert.equal(sanitizeUserErrorMessage('Network timeout', false), 'Network timeout');
  assert.equal(sanitizeUserErrorMessage(undefined, true), undefined);

  const timelineZh = formatAgentToolSummary({ tool: 'opentv_update_canvas_node', summary: raw }, true);
  const timelineEn = formatAgentToolSummary({ tool: 'opentv_update_canvas_node', summary: raw }, false);
  const consumerZh = formatConsumerAgentError(raw, true);
  assert.ok(timelineZh && !/[0-9a-f]{16,}/i.test(timelineZh) && !timelineZh.includes('Canvas revision conflict'));
  assert.ok(timelineEn && !/[0-9a-f]{16,}/i.test(timelineEn) && !timelineEn.includes('57f5d3'));
  assert.ok(!/[0-9a-f]{16,}/i.test(consumerZh.summary) && !consumerZh.summary.includes('Canvas revision conflict'));
  assert.equal(formatAgentToolSummary({ tool: 'opentv_update_canvas_node', summary: 'Plain error' }, true), 'Plain error');

  const lockedRaw = new CanvasRevisionConflictError('57f5d3'.padEnd(64, '0'), '998877'.padEnd(64, '0'), { turnLocked: true }).message;
  const lockedZh = formatAgentToolSummary({ tool: 'opentv_update_node', summary: lockedRaw }, true)!;
  const lockedEn = formatAgentToolSummary({ tool: 'opentv_update_node', summary: lockedRaw }, false)!;
  assert.match(lockedZh, /新消息/);
  assert.doesNotMatch(lockedZh, /已为你更新到最新画布/);
  assert.match(lockedEn, /Send a new message/i);
  assert.doesNotMatch(lockedEn, /Updated to the latest canvas/i);
  assert.match(sanitizeUserErrorMessage(lockedRaw, false) ?? '', /Send a new message/i);
});

test('TurnGuard preserves dragged layout on same-node MCP updates, serializes concurrent edits, and locks on real conflicts', async t => {
  const { ids, store } = await setupTwoShotCanvas(t);
  await store.updateNode(...ids, 'shot-1', { position: { x: 440, y: 100 } });
  const initial = await store.getCanvas(...ids);
  const makeGuard = (canvas: typeof initial) => new TurnGuard(
    {
      projectId: ids[0], canvasId: ids[1], revision: canvas.revision!,
      structuralRevision: computeStructuralCanvasRevision(canvas),
      nonTransientRevision: computeStructuralCanvasRevision(canvas, { ignoreLayout: false }),
      mode: 'auto', selectedNodeIds: [], initialNodeIds: ['shot-1', 'shot-2'], requiredProviderIds: {},
    },
    'update shot',
  );

  // Same-node drag: MCP update carrying a stale position must NOT move shot-1 back to (440, 100).
  const stalePosGuard = makeGuard(initial);
  const dragged = await store.updateNode(...ids, 'shot-1', { position: { x: 420, y: 260 } });
  const fakeProviders = {
    getAccountStatus: async () => ({ signedIn: false }),
    listModels: async () => [],
  } as unknown as Parameters<typeof callOpenTvMcpTool>[2]['providers'];
  const stalePosRes = await callOpenTvMcpTool(
    'opentv_update_node',
    { projectId: ids[0], canvasId: ids[1], nodeId: 'shot-1', expectedRevision: initial.revision, position: { x: 440, y: 100 }, prompt: 'stale pos' },
    { projectStore: store, providers: fakeProviders, executor: {} as never, templateStore: {} as never, turn: stalePosGuard },
  );
  assert.equal(stalePosRes.isError, true);
  assert.equal(stalePosGuard.revisionConflict, true);
  const afterRejected = (await store.getCanvas(...ids)).nodes.find((n) => n.id === 'shot-1')!;
  assert.deepEqual(afterRejected.position, { x: 420, y: 260 });
  assert.equal(afterRejected.data.prompt, 'shot 1');

  // Same-node data-only MCP update after drag succeeds and preserves the dragged position (420, 260).
  const guard = makeGuard(initial);
  const dataOnlyRes = await callOpenTvMcpTool(
    'opentv_update_node',
    { projectId: ids[0], canvasId: ids[1], nodeId: 'shot-1', expectedRevision: initial.revision, prompt: 'updated after drag' },
    { projectStore: store, providers: fakeProviders, executor: {} as never, templateStore: {} as never, turn: guard },
  );
  assert.notEqual(dataOnlyRes.isError, true);
  const afterDataOnly = (await store.getCanvas(...ids)).nodes.find((n) => n.id === 'shot-1')!;
  assert.equal(afterDataOnly.data.prompt, 'updated after drag');
  assert.deepEqual(afterDataOnly.position, { x: 420, y: 260 });
  assert.notEqual(dragged.canvas.revision, initial.revision);

  // After a structural commit clears transient drift aliases, a sequential stale pre-drift revision is rejected.
  await assert.rejects(
    guard.invoke(store, 'delete_node', { nodeId: 'shot-2', expectedRevision: initial.revision }, async () => ({ ok: true })),
    CanvasRevisionConflictError,
  );

  // Concurrent graph edits sharing the same base serialize; a later sequential call with that stale revision is rejected.
  const batchBase = guard.binding.revision;
  await Promise.all([
    guard.invoke(store, 'update_node', { nodeId: 'shot-1', expectedRevision: batchBase }, async () => {
      const res = await store.updateNode(...ids, 'shot-1', { data: { label: 'S1' } }, { expectedRevision: guard.binding.revision });
      return { node: res.node, canvasRevision: res.canvas.revision, canvas: res.canvas };
    }),
    guard.invoke(store, 'update_node', { nodeId: 'shot-2', expectedRevision: batchBase }, async () => {
      const res = await store.updateNode(...ids, 'shot-2', { data: { label: 'S2' } }, { expectedRevision: guard.binding.revision });
      return { node: res.node, canvasRevision: res.canvas.revision, canvas: res.canvas };
    }),
  ]);
  const afterBatch = await store.getCanvas(...ids);
  assert.equal(afterBatch.nodes.find((n) => n.id === 'shot-1')?.data.label, 'S1');
  assert.equal(afterBatch.nodes.find((n) => n.id === 'shot-2')?.data.label, 'S2');
  await assert.rejects(
    guard.invoke(store, 'delete_node', { nodeId: 'shot-2', expectedRevision: batchBase }, async () => ({ ok: true })),
    CanvasRevisionConflictError,
  );

  // Store-layer layout-only drag mid-write must NOT lock the turn, whereas a structural edit mid-write MUST lock it.
  let layoutRaceErr: unknown;
  try {
    await guard.invoke(store, 'update_node', { nodeId: 'shot-1' }, async () => {
      await store.updateNode(...ids, 'shot-2', { position: { x: 520, y: 180 } });
      await store.updateNode(...ids, 'shot-1', { data: { label: 'S1b' } }, { expectedRevision: guard.binding.revision });
      return {};
    });
  } catch (err) {
    layoutRaceErr = err;
  }
  assert.ok(layoutRaceErr instanceof CanvasRevisionConflictError && !layoutRaceErr.turnLocked);
  assert.equal(guard.revisionConflict, false);

  // Manual take/output switch must lock the turn without a retry-loop hint.
  await store.updateNode(...ids, 'shot-2', { data: { activeTakeIndex: 1 } });
  let caught: unknown;
  try {
    await guard.invoke(store, 'update_node', { nodeId: 'shot-1' }, async () => ({ ok: true }));
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof CanvasRevisionConflictError);
  assert.equal(caught.turnLocked, true);
  assert.equal(guard.revisionConflict, true);
  assert.equal(guard.writesClosed, true);
  const piUpdateTool = createOpenTvAgentTools({
    projectStore: store, providers: fakeProviders, executor: {} as never, templateStore: {} as never, turn: guard,
  }).find((tool) => tool.name === 'opentv_update_node')!;
  const lockedMcpRes = await piUpdateTool.execute(
    { nodeId: 'shot-1', prompt: 'blocked after lock' },
    { projectId: ids[0], canvasId: ids[1], mode: 'auto', confirm: async () => false },
  );
  assert.equal(lockedMcpRes.isError, true);
  const lockedMcpText = lockedMcpRes.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n');
  assert.match(lockedMcpText, /CANVAS_REVISION_CONFLICT/);
  assert.doesNotMatch(lockedMcpText, /opentv_get_canvas|Re-read the canvas before writing/);

  // Store-layer structural race inside run() locks a fresh guard.
  const raceGuard = makeGuard(await store.getCanvas(...ids));
  let structRaceErr: unknown;
  try {
    await raceGuard.invoke(store, 'update_node', { nodeId: 'shot-1' }, async () => {
      await store.updateNode(...ids, 'shot-2', { data: { prompt: 'concurrent outside edit' } });
      await store.updateNode(...ids, 'shot-1', { data: { label: 'L' } }, { expectedRevision: raceGuard.binding.revision });
      return {};
    });
  } catch (err) {
    structRaceErr = err;
  }
  assert.ok(structRaceErr instanceof CanvasRevisionConflictError && structRaceErr.turnLocked);
  assert.equal(raceGuard.revisionConflict, true);

  let extraErr: unknown = caught;
  const [updateCanvasTool] = await createPiExtraTools({
    specs: [{ function: { name: 'update_canvas_node', description: 'update', parameters: { type: 'object', properties: {} } } }],
    projectId: ids[0], projectDir: (await store.getProject(ids[0])).rootDir,
    signal: new AbortController().signal, guard,
    executeNative: async () => { throw extraErr; },
    onPlanUpdate: () => {}, onFileOp: () => {},
  });
  const extraRes = await updateCanvasTool.execute({ nodeId: 'shot-1' }, {
    projectId: ids[0], canvasId: ids[1], mode: 'auto', confirm: async () => false,
  });
  assert.equal(extraRes.isError, true);
  const extraText = extraRes.content[0].type === 'text' ? extraRes.content[0].text : '';
  assert.match(extraText, /CANVAS_REVISION_CONFLICT/);
  assert.doesNotMatch(extraText, /opentv_get_canvas|Re-read the canvas before writing/);
  extraErr = new CanvasRevisionConflictError(initial.revision!, dragged.canvas.revision!);
  const unlockedRes = await updateCanvasTool.execute({ nodeId: 'shot-1' }, {
    projectId: ids[0], canvasId: ids[1], mode: 'auto', confirm: async () => false,
  });
  assert.equal(unlockedRes.isError, true);
  assert.match(unlockedRes.content[0].type === 'text' ? unlockedRes.content[0].text : '', /opentv_get_canvas/);

  // After layout drift is accepted, a stale layout patch with an explicit expectedRevision returns a refreshable conflict.
  const driftBase = await store.getCanvas(...ids);
  const driftGuard = makeGuard(driftBase);
  await store.updateNode(...ids, 'shot-2', { position: { x: 640, y: 310 } });
  const nonLayoutRes = await callOpenTvMcpTool(
    'opentv_update_node',
    { projectId: ids[0], canvasId: ids[1], nodeId: 'shot-1', expectedRevision: driftBase.revision, prompt: 'refresh prompt' },
    { projectStore: store, providers: fakeProviders, executor: {} as never, templateStore: {} as never, turn: driftGuard },
  );
  assert.notEqual(nonLayoutRes.isError, true);
  await assert.rejects(
    driftGuard.invoke(store, 'update_node', { nodeId: 'shot-2', expectedRevision: driftBase.revision, position: { x: 10, y: 10 } }, async () => ({ ok: true })),
    (err: unknown) => err instanceof CanvasRevisionConflictError && !err.turnLocked,
  );
  assert.equal(driftGuard.revisionConflict, false);
});

test('TurnGuard treats group padding as layout and locks when membership changes', async t => {
  const { ids, store } = await setupTwoShotCanvas(t);
  const group = { id: 'group-1', name: 'Shots', color: '#3b82f6', nodeIds: ['shot-1'] };
  const initial = await store.updateCanvas(...ids, { groups: [group] });
  const guard = new TurnGuard({
    projectId: ids[0], canvasId: ids[1], revision: initial.revision!,
    structuralRevision: computeStructuralCanvasRevision(initial),
    nonTransientRevision: computeStructuralCanvasRevision(initial, { ignoreLayout: false }),
    mode: 'auto', selectedNodeIds: [], initialNodeIds: ['shot-1', 'shot-2'], requiredProviderIds: {},
  }, 'update shot');
  const edit = (prompt: string) => guard.invoke(store, 'update_node', { nodeId: 'shot-1' }, async () => {
    const { canvas } = await store.updateNode(...ids, 'shot-1', { data: { prompt } }, { expectedRevision: guard.binding.revision });
    return { canvas, canvasRevision: canvas.revision };
  });
  const padding = { left: 80, top: 40, right: 40, bottom: 40 };
  await store.updateCanvas(...ids, { groups: [{ ...group, padding }] });
  await edit('after resize');
  assert.deepEqual((await store.getCanvas(...ids)).groups?.[0].padding, padding);

  await store.updateCanvas(...ids, { groups: [{ ...group, padding, nodeIds: ['shot-1', 'shot-2'] }] });
  await assert.rejects(edit('after regroup'), CanvasRevisionConflictError);
  const saved = await store.getCanvas(...ids);
  assert.deepEqual(saved.groups?.[0].nodeIds, ['shot-1', 'shot-2']);
  assert.equal(saved.nodes.find(n => n.id === 'shot-1')?.data.prompt, 'after resize');
});

test('extract_entities preserves result on mid-flight node drag and locks on structural conflict with exactly one provider call', async t => {
  const { ids, store } = await setupTwoShotCanvas(t);
  await store.updateNode(...ids, 'shot-1', { position: { x: 120, y: 80 }, data: { prompt: 'Detective Lin investigates the rainy alley.' } });
  const initial = await store.getCanvas(...ids);
  const makeGuard = (canvas: typeof initial) => new TurnGuard(
    {
      projectId: ids[0], canvasId: ids[1], revision: canvas.revision!,
      structuralRevision: computeStructuralCanvasRevision(canvas),
      nonTransientRevision: computeStructuralCanvasRevision(canvas, { ignoreLayout: false }),
      mode: 'auto', selectedNodeIds: [], initialNodeIds: ['shot-1', 'shot-2'], requiredProviderIds: {},
    },
    'extract entities',
  );

  // Case 1: dragging a node while generateText is in flight saves the extracted character node while keeping the dragged position and calling generateText once.
  let dragCalls = 0;
  const dragGuard = makeGuard(initial);
  const dragProviders: ProviderGatewayLike = {
    async generateText() {
      dragCalls += 1;
      await store.updateNode(...ids, 'shot-1', { position: { x: 580, y: 340 } });
      return {
        model: 'mock-text',
        text: JSON.stringify({
          entities: [{ name: 'Lin Ye', kind: 'character', description: 'Detective', visualPrompt: 'rainy trench coat', voiceId: 'Fenrir' }],
        }),
      };
    },
    async generateImage() { throw new Error('unexpected image call'); },
    async generateVideo() { throw new Error('unexpected video call'); },
    async generateAudio() { throw new Error('unexpected audio call'); },
  };
  const dragResult = await dragGuard.invoke(store, 'extract_entities', { expectedRevision: initial.revision }, async () => {
    const out = await extractProjectEntities(store, dragProviders, ids[0], {
      canvasId: ids[1],
      expectedRevision: dragGuard.binding.revision,
      createCharacterNodes: true,
      createMaterialPresets: false,
      text: 'Detective Lin investigates the rainy alley.',
    });
    return { entities: out.entities, canvasRevision: out.canvas?.revision, canvas: out.canvas, createdNodes: out.createdNodes };
  });
  assert.equal(dragCalls, 1);
  assert.equal(dragResult.entities.length, 1);
  assert.equal(dragResult.createdNodes.length, 1);
  const canvasAfterDrag = await store.getCanvas(...ids);
  assert.deepEqual(canvasAfterDrag.nodes.find((n) => n.id === 'shot-1')?.position, { x: 580, y: 340 });
  assert.equal(canvasAfterDrag.nodes.some((n) => n.id === dragResult.createdNodes[0].id), true);
  assert.equal(dragGuard.binding.revision, canvasAfterDrag.revision);

  // Case 2: structural canvas edit while generateText is in flight locks the turn instead of recommending a retry that would charge again.
  const structStart = await store.getCanvas(...ids);
  const structGuard = makeGuard(structStart);
  let structCalls = 0;
  const structProviders: ProviderGatewayLike = {
    async generateText() {
      structCalls += 1;
      await store.updateNode(...ids, 'shot-2', { data: { prompt: 'edited structurally mid-extraction' } });
      return {
        model: 'mock-text',
        text: JSON.stringify({
          entities: [{ name: 'Mina', kind: 'character', description: 'Witness', visualPrompt: 'red umbrella', voiceId: 'Kore' }],
        }),
      };
    },
    async generateImage() { throw new Error('unexpected image call'); },
    async generateVideo() { throw new Error('unexpected video call'); },
    async generateAudio() { throw new Error('unexpected audio call'); },
  };
  await assert.rejects(
    structGuard.invoke(store, 'extract_entities', { expectedRevision: structStart.revision }, async () => {
      const out = await extractProjectEntities(store, structProviders, ids[0], {
        canvasId: ids[1],
        expectedRevision: structGuard.binding.revision,
        createCharacterNodes: true,
        createMaterialPresets: false,
        text: 'Witness Mina holds a red umbrella.',
      });
      return { entities: out.entities, canvasRevision: out.canvas?.revision, canvas: out.canvas };
    }),
    (err: unknown) => err instanceof CanvasRevisionConflictError && err.turnLocked,
  );
  assert.equal(structCalls, 1);
  assert.equal(structGuard.revisionConflict, true);
  assert.equal(structGuard.writesClosed, true);
});

test('HTTP MCP locked turn stops without refresh/retry instructions while recoverable conflicts keep refresh guidance', async t => {
  const { ids, store } = await setupTwoShotCanvas(t);
  const initial = await store.getCanvas(...ids);
  const guard = new TurnGuard(
    {
      projectId: ids[0], canvasId: ids[1], revision: initial.revision!,
      structuralRevision: computeStructuralCanvasRevision(initial),
      nonTransientRevision: computeStructuralCanvasRevision(initial, { ignoreLayout: false }),
      mode: 'auto', selectedNodeIds: [], initialNodeIds: ['shot-1', 'shot-2'], requiredProviderIds: {},
    },
    'edit shot 1',
  );
  const fakeProviders = {
    getAccountStatus: async () => ({ signedIn: false }),
    listModels: async () => [],
  } as unknown as Parameters<typeof handleMcpHttp>[1]['providers'];
  const peer = { remoteAddress: '127.0.0.1', localPort: 9876 };
  const turnKey = 'locked-http-turn';
  const sendRpc = async (url: string, body: object, sessionId?: string) => {
    const res = await handleMcpHttp(
      new Request(url, {
        method: 'POST',
        headers: {
          host: '127.0.0.1:9876',
          'content-type': 'application/json',
          ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
        },
        body: JSON.stringify(body),
      }),
      {
        store,
        providers: fakeProviders,
        executor: {} as never,
        peer,
        agentRuntime: { getMcpTurn: (key) => (key === turnKey ? guard : undefined) },
      },
    );
    return {
      status: res.status,
      sessionId: res.headers.get('mcp-session-id') ?? sessionId,
      json: (await res.json()) as { result?: { isError?: boolean; content?: Array<{ text?: string }>; structuredContent?: Record<string, unknown> } },
    };
  };

  const turnUrl = `http://127.0.0.1:9876/mcp?turn=${turnKey}`;
  const initTurn = await sendRpc(turnUrl, {
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'ext-agent', version: '1' } },
  });
  t.after(async () => {
    if (initTurn.sessionId) {
      await handleMcpHttp(new Request(turnUrl, {
        method: 'DELETE',
        headers: { host: '127.0.0.1:9876', 'mcp-session-id': initTurn.sessionId },
      }), { store, providers: fakeProviders, executor: {} as never, peer, agentRuntime: { getMcpTurn: () => guard } });
    }
  });

  // User edits a prompt outside this turn, locking the turn for writes.
  await store.updateNode(...ids, 'shot-2', { data: { prompt: 'edited outside turn' } });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const readRes = await sendRpc(turnUrl, {
      jsonrpc: '2.0', id: 10 + attempt * 2, method: 'tools/call',
      params: { name: 'opentv_get_canvas', arguments: { projectId: ids[0], canvasId: ids[1] } },
    }, initTurn.sessionId);
    const latestRev = String(readRes.json.result?.structuredContent?.canvasRevision ?? '');
    assert.ok(latestRev);

    const writeRes = await sendRpc(turnUrl, {
      jsonrpc: '2.0', id: 11 + attempt * 2, method: 'tools/call',
      params: {
        name: 'opentv_update_node',
        arguments: { projectId: ids[0], canvasId: ids[1], nodeId: 'shot-1', expectedRevision: latestRev, prompt: `attempt ${attempt}` },
      },
    }, initTurn.sessionId);
    const result = writeRes.json.result!;
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent?.code, 'CANVAS_REVISION_CONFLICT');
    assert.equal(result.structuredContent?.retryable, false);
    assert.equal('retryAction' in (result.structuredContent ?? {}), false);
    const text = (result.content ?? []).map((p) => p.text ?? '').join('\n');
    assert.match(text, /stop/i);
    assert.match(text, /new message/i);
    assert.doesNotMatch(text, /opentv_get_canvas|refresh_canvas|Refresh the canvas|before retrying/i);
  }
  assert.equal((await store.getCanvas(...ids)).nodes.find((n) => n.id === 'shot-1')?.data.prompt, 'shot 1');

  // Outside a locked turn, a stale expectedRevision over HTTP MCP keeps refresh guidance.
  const plainUrl = 'http://127.0.0.1:9876/mcp';
  const recoverableRes = await sendRpc(plainUrl, {
    jsonrpc: '2.0', id: 30, method: 'tools/call',
    params: {
      name: 'opentv_update_node',
      arguments: { projectId: ids[0], canvasId: ids[1], nodeId: 'shot-1', expectedRevision: '0'.repeat(64), prompt: 'stale write' },
    },
  });
  const recoverable = recoverableRes.json.result!;
  assert.equal(recoverable.isError, true);
  assert.equal(recoverable.structuredContent?.code, 'CANVAS_REVISION_CONFLICT');
  assert.match(String(recoverable.structuredContent?.hint ?? ''), /opentv_get_canvas/);
});

test('AgentRuntime.stopSession cancels queued HTTP MCP deletions behind an unfinished update', { timeout: 15_000 }, async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'opentv-stop-queued-mcp-'));
  const server = await createServer({
    projectsDir: home,
    configPath: path.join(home, 'config.json'),
    enableWatcher: false,
    writeRuntimeState: false,
    templatesPath: path.join(home, 'templates.json'),
  });
  t.after(async () => {
    await server.close();
    await rm(home, { recursive: true, force: true });
  });

  const { store, providers, executor, agentRuntime: runtime } = server;
  const { project, canvas } = await store.createProject({ name: 'Stop queued MCP writes' });
  const ids = [project.id, canvas.id] as const;
  for (let i = 1; i <= 5; i += 1) {
    await store.addNode(...ids, { id: `node-${i}`, type: 'image', data: { prompt: `shot ${i}` } });
  }

  const turnUrlReady = Promise.withResolvers<string>();
  const runtimeInternal = runtime as unknown as {
    runLocalCliTurn: (...args: unknown[]) => Promise<void>;
  };
  t.mock.method(runtimeInternal, 'runLocalCliTurn', async (...args: unknown[]) => {
    const mcpUrl = String(args[4]);
    const signal = args[6] as AbortSignal;
    turnUrlReady.resolve(mcpUrl);
    await new Promise<void>((_, reject) => {
      const abort = () => reject(signal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    });
  });

  const updateEntered = Promise.withResolvers<void>();
  const releaseUpdate = Promise.withResolvers<void>();
  let pausedFirstUpdate = false;
  const origMutateCanvas = store.mutateCanvas.bind(store);
  t.mock.method(store, 'mutateCanvas', async (...args: Parameters<ProjectStore['mutateCanvas']>) => {
    if (!pausedFirstUpdate) {
      pausedFirstUpdate = true;
      updateEntered.resolve();
      await releaseUpdate.promise;
    }
    return origMutateCanvas(...args);
  });

  const session = await runtime.createSession(project.id, { agentId: 'codex', canvasId: canvas.id });
  await runtime.startTurn(project.id, session.id, { canvasId: canvas.id, content: 'update then delete nodes' });
  const mcpUrl = await turnUrlReady.promise;
  const peer = { remoteAddress: '127.0.0.1', localPort: 41730 };
  const callHttp = async (id: number, name: string, args: Record<string, unknown>) => {
    const res = await handleMcpHttp(
      new Request(mcpUrl, {
        method: 'POST',
        headers: { host: '127.0.0.1:41730', 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
      }),
      { store, providers, executor, peer, agentRuntime: runtime },
    );
    return (await res.json()) as { result?: { isError?: boolean; structuredContent?: Record<string, unknown> } };
  };

  // Start an unfinished update, then queue three HTTP MCP deletions behind it.
  const pendingUpdate = callHttp(1, 'opentv_update_node', {
    projectId: project.id, canvasId: canvas.id, nodeId: 'node-1', prompt: 'updated node 1',
  });
  await updateEntered.promise;
  const queuedDeletes = ['node-2', 'node-3', 'node-4'].map((nodeId, idx) =>
    callHttp(idx + 2, 'opentv_delete_node', { projectId: project.id, canvasId: canvas.id, nodeId }),
  );
  await new Promise((resolve) => setTimeout(resolve, 25));

  // Stop the session while the update is still unfinished and verify cancellation confirms with 5 nodes.
  const stopped = await runtime.stopSession(project.id, session.id);
  assert.equal(stopped?.state, 'cancelled');
  assert.equal((await store.getCanvas(...ids)).nodes.length, 5);

  // Finish the pending update and wait for all queued HTTP calls to drain.
  releaseUpdate.resolve();
  const [updateRes, ...deleteResults] = await Promise.all([pendingUpdate, ...queuedDeletes]);
  assert.notEqual(updateRes.result?.isError, true);
  for (const res of deleteResults) {
    assert.equal(res.result?.isError, true);
  }
  const finalCanvas = await store.getCanvas(...ids);
  assert.equal(finalCanvas.nodes.length, 5);
  assert.deepEqual(finalCanvas.nodes.map((n) => n.id), ['node-1', 'node-2', 'node-3', 'node-4', 'node-5']);
});
