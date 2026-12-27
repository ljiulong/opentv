import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { computeCanvasRevision, ProjectStore } from '../server/projects/store.ts';
import { parseProjectFile } from '../server/projects/schema.ts';
import type { CanvasDocument, CanvasGroup } from '../shared/types.ts';
import { makeValidPng } from './fixtures/media.ts';
import { WorkflowExecutor } from '../server/workflows/executor.ts';
import { loadCanvasStore } from './helpers/canvas-store.ts';
import { groupFocusViewport, groupToolbarPosition } from '../web/src/components/canvas/groupFocusViewport.ts';
import { normalizeGroups, wrapSelection, remapGroups } from '../shared/canvas-groups.ts';
import { computeCompactAutoLayout } from '../shared/canvas-graph.ts';
import { layoutCanvasGroups, arrangeGroup, arrangeMembers, groupFrames, droppedGroups, resizePadding, selectionBounds } from '../shared/group-layout.ts';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TemplateStore } from '../server/projects/templates.ts';
import { exportProjectZip, importProjectZip, importCanvasFromZip } from '../server/projects/archive.ts';

const nodes: CanvasDocument['nodes'] = Array.from({ length: 13 }, (_, i) => ({
  id: String(i), type: 'image', position: { x: i * 450, y: 0 },
  data: { nodeType: 'image', label: String(i), status: 'idle' },
}));
const group: CanvasGroup = { id: 'a', name: 'A', color: '#648afa', nodeIds: nodes.slice(0, 12).map(n => n.id) };
const doc: CanvasDocument = {
  id: 'a', projectId: 'p', name: 'Scene', createdAt: '', updatedAt: '', nodes,
  edges: nodes.slice(1).map((n, i) => ({ id: 'e' + i, source: String(i), target: n.id, sourceHandle: 'out', targetHandle: 'in' })),
};

test('group edits invalidate revisions while empty groups preserve legacy revisions', () => {
  const withGroups = { ...doc, groups: [group] };
  assert.notEqual(computeCanvasRevision(doc), computeCanvasRevision(withGroups));
  assert.equal(computeCanvasRevision(doc), computeCanvasRevision({ ...doc, groups: [] }));
});

test('group members survive movement, saves, history, and a concurrent output', async t => {
  const { useAppStore, api, canvasSaves, server } = await loadCanvasStore(t);
  let disk = doc;
  api.saveCanvas = async (_: string, canvas: CanvasDocument) => (disk = structuredClone(canvas));
  useAppStore.setState({ activeProjectId: 'p', activeCanvasId: 'a', canvases: { 'p:a': doc } });
  const state = useAppStore.getState();
  state.editGroups([group]);
  const moved = nodes.map(n => n.id === '12' ? { ...n, position: { x: 50, y: 800 } } : n);
  state.editGroups([group], moved);
  await canvasSaves.flushAll();
  assert.deepEqual(disk.nodes, moved);
  assert.deepEqual(disk.edges, doc.edges);
  assert.deepEqual(disk.groups, [group]);
  state.undo();
  assert.deepEqual(state.getActiveCanvas().nodes, nodes);
  state.undo();
  assert.deepEqual(state.getActiveCanvas().groups, []);
  state.redo();
  const remote = structuredClone(doc);
  remote.nodes[0].data.status = 'completed';
  const { reconcileCanvas } = await server.ssrLoadModule('/src/store/reconcileCanvas.ts');
  const merged = reconcileCanvas(state.getActiveCanvas(), remote, doc);
  assert.equal(merged.nodes[0].data.status, 'completed');
  assert.deepEqual(merged.groups, [group]);
  await canvasSaves.flushAll();
});

const left = { ...group, id: 'left', nodeIds: ['0', '1'] };
const right = { ...group, id: 'right', nodeIds: ['2', '3'] };

test('mixed selections expose Run Selected and preserve its disabled reason', async t => {
  const { server } = await loadCanvasStore(t);
  const { MultiSelectBar } = await server.ssrLoadModule('/src/components/canvas/MultiSelectBar.tsx');
  const multiBounds = selectionBounds(groupFrames([left], nodes, {}), nodes.slice(0, 3), {});
  const render = (runDisabledReason?: string) => renderToStaticMarkup(createElement(MultiSelectBar, {
    grouping: { multiBounds }, selectedCount: 3, runDisabledReason,
  }));
  const enabled = render();
  assert.match(enabled, /Run Selected|批量运行/);
  assert.doesNotMatch(enabled, /disabled=""/);
  assert.match(render('Unavailable'), /<button(?=[^>]*disabled="")(?=[^>]*title="Unavailable")/);
});

test('remote group changes reconcile only the active selection and keep single card intent', async t => {
  const { useAppStore: store } = await loadCanvasStore(t);
  store.setState({ activeProjectId: 'p', activeCanvasId: 'a', canvases: { 'p:a': doc }, refreshCanvasMediaHealth: async () => {} });
  const state = store.getState();
  function receive(canvas: CanvasDocument) {
    state.handleAppEvent({ type: 'canvas:updated', projectId: 'p', canvasId: canvas.id, payload: { canvas } });
  }
  state.setSelectedNodeIds(left.nodeIds);
  receive({ ...doc, groups: [left] });
  assert.equal(store.getState().groupSelection, true);
  assert.equal(store.getState().selectedNodeId, null);
  receive({ ...doc, id: 'background', nodes: [] });
  assert.deepEqual(store.getState().selectedNodeIds, left.nodeIds);
  assert.equal(store.getState().groupSelection, true);
  receive({ ...doc, groups: [] });
  assert.equal(store.getState().groupSelection, false);
  assert.equal(store.getState().selectedNodeId, '0');
  receive({ ...doc, groups: [left] });
  receive({ ...doc, groups: [group] });
  assert.equal(store.getState().groupSelection, false);
  receive({ ...doc, nodes: nodes.slice(1), groups: [] });
  assert.deepEqual(store.getState().selectedNodeIds, ['1']);
  const single = { ...doc, groups: [{ ...left, nodeIds: ['1'] }] };
  receive(single);
  assert.equal(store.getState().selectedNodeId, '1');
  state.setSelectedNodeIds(['1'], 'group');
  receive(single);
  assert.equal(store.getState().groupSelection, true);
});

test('draft recovery sanitizes groups in edits, bases and history before conflict replay', async t => {
  const { server } = await loadCanvasStore(t);
  const { decodeDraft, recoverDraft } = await server.ssrLoadModule('/src/store/canvasDrafts.ts');
  const base = { ...doc, revision: 'one', groups: 5 };
  const canvas = { ...base, groups: [null, left], name: 'Recovered' };
  const draft = decodeDraft(['local', '/test', 'p', 'a', 'writer'], JSON.stringify({
    canvas, base, past: [base], future: [canvas],
  }));
  const restored = recoverDraft(draft, { ...doc, revision: 'two', groups: [right] });
  assert.equal(restored.canvas.name, 'Recovered');
  assert.deepEqual(restored.canvas.groups, [left, right]);
  const sameRevision = recoverDraft(draft, { ...doc, revision: 'one' });
  assert.deepEqual(sameRevision.canvas.groups, [left]);
  assert.deepEqual(sameRevision.base.groups, []);
  assert.deepEqual(sameRevision.past[0].groups, []);
  assert.deepEqual(sameRevision.future[0].groups, [left]);
});

test('draft history distinguishes ungrouped snapshots from legacy snapshots', async t => {
  const { server } = await loadCanvasStore(t);
  const { encodeDraft, decodeDraft, recoverDraft } = await server.ssrLoadModule('/src/store/canvasDrafts.ts');
  const disk = { ...doc, groups: [left] };
  const snapshot = { nodes, edges: doc.edges, groups: undefined };
  const key = ['local', '/test', 'p', 'a', 'writer'];
  const recover = (payload: string) => recoverDraft(decodeDraft(key, payload), disk);
  const fresh = recover(encodeDraft(disk, [snapshot], [snapshot]));
  assert.deepEqual(fresh.past[0].groups, []);
  assert.deepEqual(fresh.future[0].groups, []);
  const legacy = recover(JSON.stringify({ canvas: disk, past: [snapshot], future: [] }));
  assert.deepEqual(legacy.past[0].groups, [left]);
});

test('group copy actions read the latest pan and zoom without a workspace render', async t => {
  const { useAppStore: store, server } = await loadCanvasStore(t);
  const { ReactFlowProvider, useStoreApi } = await import('@xyflow/react');
  const { useCanvasGroups } = await server.ssrLoadModule('/src/components/canvas/useCanvasGroups.ts');
  const views: unknown[] = [];
  const capture = (_: unknown, placement: { view: unknown }) => {
    views.push(placement.view);
    return [];
  };
  store.setState({ duplicateSelectedNodes: capture, pasteClipboardNodes: capture });
  let copy: () => void;
  function Probe() {
    const flow = useStoreApi();
    const groups = useCanvasGroups(doc, left.nodeIds, {}, 0, { w: 800, h: 600, barTop: 550 });
    copy = () => {
      flow.setState({ transform: [20, -10, 0.5] });
      groups.duplicate();
      flow.setState({ transform: [-50, 30, 2] });
      groups.paste();
    };
    return null;
  }
  renderToStaticMarkup(createElement(ReactFlowProvider, null, createElement(Probe)));
  copy!();
  assert.deepEqual(views, [
    { x: 20, y: -10, zoom: 0.5, w: 800, h: 538 },
    { x: -50, y: 30, zoom: 2, w: 800, h: 538 },
  ]);
});

test('creating and duplicating groups works without crypto.randomUUID', async t => {
  const { useAppStore: store, server, api, canvasSaves } = await loadCanvasStore(t);
  api.saveCanvas = async (_: string, canvas: CanvasDocument) => canvas;
  store.setState({ activeProjectId: 'p', activeCanvasId: 'a', canvases: { 'p:a': doc } });
  const { ReactFlowProvider } = await import('@xyflow/react');
  const { useCanvasGroups } = await server.ssrLoadModule('/src/components/canvas/useCanvasGroups.ts');
  let createGroup: () => void;
  function Probe() {
    createGroup = useCanvasGroups(doc, left.nodeIds, {}, 0, { w: 800, h: 600, barTop: 0 }).create;
    return null;
  }
  renderToStaticMarkup(createElement(ReactFlowProvider, null, createElement(Probe)));
  Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: undefined });
  t.after(() => { Reflect.deleteProperty(crypto, 'randomUUID'); });
  createGroup!();
  const state = store.getState();
  state.duplicateSelectedNodes();
  const ids = state.getActiveCanvas().groups.map((g: CanvasGroup) => g.id);
  assert.equal(new Set(ids).size, 2);
  for (const id of ids) assert.match(id, /^group-.+/);
  await canvasSaves.flushAll();
});

test('canvas writes reject invalid groups, preserve omitted groups and allow explicit clearing', async t => {
  const root = await mkdtemp(join(tmpdir(), 'opentv-group-patch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { project, canvas } = await store.createProject({ name: 'Scene', initialNodes: nodes, initialGroups: [left] });
  const patch = (groups?: unknown) => store.updateCanvas(project.id, canvas.id,
    groups === undefined ? {} : { groups: groups as CanvasGroup[] });
  assert.deepEqual((await patch()).groups, [left]);
  await assert.rejects(store.addNode(project.id, canvas.id, { id: left.id, type: 'text' }), /group/i);
  const unchanged = await store.getCanvas(project.id, canvas.id);
  assert.deepEqual(unchanged.groups, [left]);
  assert.deepEqual(unchanged.nodes, nodes);
  for (const value of [false, 0, '', null, 5, [null], [{ id: 'broken' }]]) {
    await assert.rejects(patch(value), /groups/);
    const raw = await readFile(join(project.rootDir, project.canvases[0].file), 'utf8');
    assert.deepEqual(JSON.parse(raw).groups, [left]);
  }
  assert.deepEqual((await patch([])).groups, []);
  assert.deepEqual((await store.getCanvas(project.id, canvas.id)).groups, []);
});

test('group undo and redo preserve remote nodes, outputs, edges and independent group edits', async t => {
  const { useAppStore: store, api, canvasSaves } = await loadCanvasStore(t);
  let disk: CanvasDocument = { ...doc, groups: [left] };
  api.saveCanvas = async (_: string, canvas: CanvasDocument) => (disk = structuredClone(canvas));
  store.setState({ activeProjectId: 'p', activeCanvasId: 'a', canvases: { 'p:a': disk }, refreshCanvasMediaHealth: async () => {} });
  const state = store.getState();
  state.editGroups([{ ...left, name: 'Local' }]);
  const moved = nodes.map(n => n.id === '0' ? { ...n, position: { x: 300, y: 900 } } : n);
  state.editGroups(state.getActiveCanvas().groups, moved);
  assert.ok(await canvasSaves.flushAll());
  const remote = structuredClone(disk);
  remote.updatedAt = '2099-01-01';
  remote.nodes[0].data.outputText = 'Generated';
  remote.nodes[1].position.x += 123;
  remote.nodes.push({ ...nodes[2], id: 'new' });
  remote.edges.push({ id: 'new-link', source: 'new', target: '0' });
  const updated = { ...left, name: 'Local', color: '#abcdef' };
  remote.groups = [updated, right];
  state.handleAppEvent({ type: 'canvas:updated', projectId: 'p', canvasId: 'a', payload: { canvas: remote } });
  const check = async (name: string, position: CanvasDocument['nodes'][number]['position']) => {
    assert.ok(await canvasSaves.flushAll());
    assert.deepEqual(disk.nodes, remote.nodes.map(n => n.id === '0' ? { ...n, position } : n));
    assert.deepEqual(disk.edges, remote.edges);
    assert.deepEqual(disk.groups, [{ ...updated, name }, right]);
  };
  state.undo();
  await check('Local', nodes[0].position);
  state.undo();
  await check(left.name, nodes[0].position);
  state.redo();
  await check('Local', nodes[0].position);
  state.redo();
  await check('Local', moved[0].position);
  const renamed = { ...remote, updatedAt: '2100-01-01', groups: [{ ...updated, name: 'Remote' }, right] };
  state.handleAppEvent({ type: 'canvas:updated', projectId: 'p', canvasId: 'a', payload: { canvas: renamed } });
  state.undo();
  state.undo();
  await check('Remote', nodes[0].position);
});

test('group undo and redo preserve concurrent additions and transfers between groups', async t => {
  const { server } = await loadCanvasStore(t);
  const { groupHistory, restoreGroupEdit } = await server.ssrLoadModule('/src/store/canvasHistory.ts');
  const scene = (...nodeIds: string[]) => ({ ...doc, groups: [{ ...left, nodeIds }] });
  const removal = groupHistory(scene('0', '1'), scene('0'));
  const live = scene('0', '2');
  const undone = restoreGroupEdit(live, removal);
  assert.deepEqual(undone.groups, scene('0', '1', '2').groups);
  assert.deepEqual(restoreGroupEdit(undone, groupHistory(live, undone)).groups, live.groups);
  const addition = groupHistory(scene('0'), scene('0', '1'));
  assert.deepEqual(restoreGroupEdit(scene('0', '1', '2'), addition).groups, live.groups);
  const transferred = { ...doc, groups: [{ ...left, nodeIds: ['0'] }, { ...right, nodeIds: ['2', '3', '1'] }] };
  assert.deepEqual(restoreGroupEdit(transferred, removal).groups, transferred.groups);
  const rename = groupHistory(scene('0', '1'), { ...doc, groups: [{ ...left, name: 'Local' }] });
  const reordered = { ...doc, groups: [{ ...left, name: 'Local', nodeIds: ['1', '0'] }] };
  assert.deepEqual(restoreGroupEdit(reordered, rename).groups, scene('1', '0').groups);
});

test('undoing ungroup restores members without overwriting a remotely restored group', async t => {
  const { server } = await loadCanvasStore(t);
  const { groupHistory, restoreGroupEdit } = await server.ssrLoadModule('/src/store/canvasHistory.ts');
  const ungroup = groupHistory({ ...doc, groups: [left] }, { ...doc, groups: [] });
  const remote = { ...left, name: 'Remote', nodeIds: ['2'] };
  const live = { ...doc, groups: [remote] };
  const undone = restoreGroupEdit(live, ungroup);
  assert.deepEqual(undone.groups, [{ ...remote, nodeIds: ['0', '1', '2'] }]);
  assert.deepEqual(restoreGroupEdit(undone, groupHistory(live, undone)).groups, live.groups);

  const other = { ...right, nodeIds: ['1', '3'] };
  const transferred = restoreGroupEdit({ ...doc, groups: [remote, other] }, ungroup);
  assert.deepEqual(transferred.groups, [{ ...remote, nodeIds: ['0', '2'] }, other]);
});

test('damaged draft groups cannot silently clear saved groups on recovery', async t => {
  const { server } = await loadCanvasStore(t);
  const { decodeDraft, recoverDraft } = await server.ssrLoadModule('/src/store/canvasDrafts.ts');
  const original = { ...doc, revision: 'one', groups: [left] };
  const remote = { ...original, revision: 'two', nodes: [...nodes, { ...nodes[0], id: 'new' }],
    groups: [{ ...left, nodeIds: ['new'] }] };
  const damaged = { canvas: { ...original, groups: [null] }, base: original, past: [], future: [] };
  assert.deepEqual(recoverDraft(damaged, remote).canvas.groups, remote.groups);
  for (const revision of ['one', 'two']) {
    for (const base of [original, undefined]) {
      for (const groups of [5, null, [null], [], [null, right]]) {
        const canvas = { ...original, groups, name: 'Recovered' };
        const draft = decodeDraft(['local', '/test', 'p', 'a', 'writer'], JSON.stringify({
          canvas, base, past: [canvas], future: [canvas],
        }));
        const restored = recoverDraft(draft, { ...original, revision });
        const expected = !Array.isArray(groups) || groups.length === 1 ? [left] : groups.length ? [right, left] : [];
        assert.equal(restored.canvas.name, 'Recovered');
        assert.deepEqual(restored.canvas.groups, expected);
        if (revision === 'one') {
          assert.deepEqual(restored.past[0].groups, expected);
          assert.deepEqual(restored.future[0].groups, expected);
        }
      }
    }
  }
});

test('409 retry reconciles selection after a remote ungroup and node deletion', async t => {
  const { useAppStore: store, api, canvasSaves, ApiError } = await loadCanvasStore(t);
  const base = { ...doc, revision: 'one', groups: [left] };
  const remote = { ...doc, revision: 'two', nodes: nodes.slice(1), edges: doc.edges.slice(1), groups: [] };
  store.setState({ activeProjectId: 'p', activeCanvasId: 'a', canvases: { 'p:a': base } });
  api.getCanvas = async () => remote;
  api.saveCanvas = async (_: string, canvas: CanvasDocument) => {
    if (canvas.revision === 'one') throw new ApiError('conflict', 409);
    return canvas;
  };
  const state = store.getState();
  state.setSelectedNodeIds(left.nodeIds);
  state.setNodes(nodes.map(n => n.id === '2' ? { ...n, position: { x: 50, y: 30 } } : n));
  assert.ok(await canvasSaves.flushAll());
  assert.deepEqual(state.getActiveCanvas().groups, []);
  assert.deepEqual(store.getState().selectedNodeIds, ['1']);
  assert.equal(store.getState().selectedNodeId, '1');
  assert.equal(store.getState().groupSelection, false);
});

test('409 retry keeps independent additions to the same group', async t => {
  const { useAppStore, api, canvasSaves, ApiError } = await loadCanvasStore(t);
  const base = { ...doc, revision: 'one', groups: [left] };
  const remote = { ...base, revision: 'two', groups: [{ ...left, name: 'Remote', nodeIds: ['0', '1', '3'] }] };
  useAppStore.setState({ activeProjectId: 'p', activeCanvasId: 'a', canvases: { 'p:a': base } });
  api.getCanvas = async () => remote;
  let saved: CanvasDocument | undefined;
  api.saveCanvas = async (_: string, canvas: CanvasDocument) => {
    if (canvas.revision === base.revision) throw new ApiError('conflict', 409);
    saved = canvas;
    return canvas;
  };
  useAppStore.getState().editGroups([{ ...left, nodeIds: ['0', '1', '2'] }]);
  assert.ok(await canvasSaves.flushAll());
  assert.deepEqual(saved?.groups, [{ ...left, name: 'Remote', nodeIds: ['0', '1', '3', '2'] }]);
});

test('409 retry keeps remote members when regrouping empties the original group', async t => {
  const { useAppStore, api, canvasSaves, ApiError, server } = await loadCanvasStore(t);
  const base = { ...doc, revision: 'one', groups: [left] };
  const updated = { ...left, name: 'Remote', nodeIds: ['0', '1', '2'] };
  const remote = { ...base, revision: 'two', groups: [updated] };
  const replacement = { ...right, nodeIds: ['0', '1', '3'] };
  const local = wrapSelection(base.groups, replacement);
  useAppStore.setState({ activeProjectId: 'p', activeCanvasId: 'a', canvases: { 'p:a': base } });
  api.getCanvas = async () => remote;
  let saved: CanvasDocument | undefined;
  api.saveCanvas = async (_: string, canvas: CanvasDocument) => {
    if (canvas.revision === base.revision) throw new ApiError('conflict', 409);
    saved = canvas;
    return canvas;
  };
  useAppStore.getState().editGroups(local);
  assert.ok(await canvasSaves.flushAll());
  assert.deepEqual(saved?.groups, [replacement, { ...updated, nodeIds: ['2'] }]);

  const { reconcileCanvas } = await server.ssrLoadModule('/src/store/reconcileCanvas.ts');
  assert.deepEqual(reconcileCanvas({ ...base, groups: local }, base, base).groups, [replacement]);
  assert.deepEqual(reconcileCanvas({ ...base, groups: [] }, remote, base).groups, []);
});

test('concurrent removals do not restore members, including after a lost save response', async t => {
  const { server } = await loadCanvasStore(t);
  const { reconcileCanvas } = await server.ssrLoadModule('/src/store/reconcileCanvas.ts');
  const scene = (...nodeIds: string[]) => ({ ...doc, groups: [{ ...left, nodeIds }] });
  const base = scene('0', '1');
  assert.deepEqual(reconcileCanvas(scene('0'), scene('1'), base).groups, []);
  assert.deepEqual(reconcileCanvas(base, scene('0', '1', '2', '3'), base, scene('0', '1', '2')).groups,
    scene('0', '1', '3').groups);
});

test('malformed group entries do not break selection or import of valid groups', async t => {
  const { useAppStore } = await loadCanvasStore(t);
  const raw = JSON.stringify({ ...doc, groups: [{ id: 'broken' }, null, left] });
  const canvas = parseProjectFile('canvas', raw);
  useAppStore.setState({ activeProjectId: 'p', activeCanvasId: 'a', canvases: { 'p:a': canvas } });
  useAppStore.getState().setSelectedNodeIds(['0', '1']);
  assert.equal(useAppStore.getState().groupSelection, true);
  assert.deepEqual(canvas.groups, [left]);
  const ids = new Map([['0', 'a'], ['1', 'b']]);
  assert.deepEqual(remapGroups(JSON.parse(raw).groups, ids)[0].nodeIds, ['a', 'b']);
});

test('grouping merges complete groups and removes only selected members of partial groups', () => {
  const merged = { ...group, nodeIds: ['0', '1', '2', '3'] };
  assert.deepEqual(wrapSelection([left, right], merged), [merged]);
  const partial = { ...group, nodeIds: ['0', '1', '2'] };
  assert.deepEqual(wrapSelection([left, right], partial), [{ ...right, nodeIds: ['3'] }, partial]);
  assert.deepEqual(remapGroups([left, right], new Map([['0', 'copy']])), []);
});

test('old nested groups keep direct members once and discard empty frames and display state', () => {
  const old = [
    { ...group, nodeIds: [], collapsed: true },
    { ...left, parentId: group.id, compact: true },
    { ...right, nodeIds: ['1', '2', '3', 'missing'], coverNodeId: '2' },
  ];
  assert.deepEqual(normalizeGroups(old, nodes), [left, right]);
});

test('frames enclose native cards without moving them and drop uses original membership bounds', () => {
  const before = structuredClone(nodes);
  const groups = [left, right];
  const frames = groupFrames(groups, nodes, {});
  assert.equal(frames.length, 2);
  assert.deepEqual(nodes, before);
  const move = (id: string, x: number) => nodes.map(n => n.id === id ? { ...n, position: { x, y: 0 } } : n);
  const moved = droppedGroups(groups, before, move('0', 900), {});
  assert.deepEqual(moved.map(g => g.nodeIds), [['1'], ['2', '3', '0']]);
  assert.deepEqual(droppedGroups(groups, before, move('1', -900), {})[0].nodeIds, ['0']);
  assert.deepEqual(droppedGroups(groups, before, move('5', 120), {})[0].nodeIds, ['0', '1', '5']);
  assert.equal(droppedGroups(groups, before, nodes.map(n => ({ ...n, position: { x: 2000, y: 20 } })), {}), groups);
});

test('corner resizing keeps the opposite corner fixed, honors zoom-independent minimums and survives copying', () => {
  const [before] = groupFrames([left], nodes, {});
  for (const corner of ['nw', 'ne', 'sw', 'se'] as const) {
    const west = corner.endsWith('w'), north = corner.startsWith('n');
    const padding = resizePadding(left, corner, west ? -54 : 54, north ? -37 : 37);
    const [resized] = normalizeGroups([{ ...left, padding }], nodes);
    const [frame] = groupFrames([resized], nodes, {});
    assert.equal(frame.width, before.width + 54);
    assert.equal(frame.height, before.height + 37);
    assert.equal(frame.x, before.x - (west ? 54 : 0));
    assert.equal(frame.y, before.y - (north ? 37 : 0));
    assert.deepEqual(remapGroups([resized], new Map([['0', 'x'], ['1', 'y']]))[0].padding, padding);
  }
  assert.deepEqual(resizePadding(left, 'nw', 5000, 5000), { left: 12, top: 36, right: 72, bottom: 48 });
  const corrupt = { ...left, padding: { left: Infinity, top: 2, right: 0, bottom: 0 } };
  assert.deepEqual(normalizeGroups([corrupt], nodes), [left]);
});

test('all three arrangements use measured sizes and leave non-members and the source document untouched', () => {
  const before = structuredClone(nodes);
  const measured = Object.fromEntries(nodes.map((n, i) => [n.id, { width: 120 + i * 22, height: 90 + i * 35 }]));
  for (const layout of ['grid', 'horizontal', 'vertical'] as const) {
    const arranged = arrangeMembers(group, nodes, measured, layout);
    assert.equal(arranged[12], nodes[12]);
    const members = arranged.slice(0, 12);
    assert.equal(new Set(members.map(n => n.position.x)).size, layout === 'grid' ? 4 : layout === 'horizontal' ? 12 : 1);
    assert.equal(new Set(members.map(n => n.position.y)).size, layout === 'grid' ? 3 : layout === 'vertical' ? 12 : 1);
    for (const [i, a] of members.entries()) {
      for (const b of members.slice(i + 1)) {
        assert.ok(b.position.x >= a.position.x + measured[a.id].width || b.position.y >= a.position.y + measured[a.id].height);
      }
    }
    assert.deepEqual(arrangeMembers(group, arranged, measured, layout), arranged);
  }
  assert.deepEqual(nodes, before);
});

test('group toolbar follows partial visibility, including the title, at different scales', () => {
  const frame = { x: 20, y: 40, width: 200, height: 100 };
  const position = (x: number, y: number, zoom = 0.5, multi = false) =>
    groupToolbarPosition(frame, { x, y, zoom }, 800, 600, multi);
  assert.equal(position(-110, 0), null);
  assert.equal(position(790, 0), null);
  assert.equal(position(0, -70), null);
  assert.equal(position(0, 608), null);
  assert.ok(position(-109, 0));
  assert.ok(position(789, 0));
  assert.ok(position(0, -69));
  assert.ok(position(0, 607));
  assert.equal(position(0, -280, 2, true), null);
  assert.ok(position(0, -279, 2, true));
  assert.equal(groupToolbarPosition(undefined, { x: 0, y: 0, zoom: 1 }, 800, 600, false), undefined);
});

test('deleting a card preserves a selected frame until its last member is gone', async t => {
  const { useAppStore, api, canvasSaves } = await loadCanvasStore(t);
  const canvas = { ...doc, groups: [{ ...left, nodeIds: ['0', '1'] }] };
  api.saveCanvas = async (_: string, value: CanvasDocument) => value;
  useAppStore.setState({ activeProjectId: 'p', activeCanvasId: 'a', canvases: { 'p:a': canvas } });
  const state = useAppStore.getState();
  state.setSelectedNodeIds(['0', '1'], 'group');
  state.deleteNode('2');
  assert.equal(useAppStore.getState().groupSelection, true);
  assert.deepEqual(useAppStore.getState().selectedNodeIds, ['0', '1']);
  state.deleteNode('0');
  assert.equal(useAppStore.getState().groupSelection, true);
  assert.equal(useAppStore.getState().selectedNodeId, null);
  assert.deepEqual(useAppStore.getState().selectedNodeIds, ['1']);
  state.deleteNode('1');
  assert.equal(useAppStore.getState().groupSelection, false);
  assert.deepEqual(useAppStore.getState().selectedNodeIds, []);
  await canvasSaves.flushAll();
});

test('single-member frames and ordinary selections with identical IDs have separate actions', async t => {
  const { useAppStore, api, canvasSaves } = await loadCanvasStore(t);
  const single = { ...left, nodeIds: ['0'] };
  const canvas = { ...doc, groups: [single, right] };
  api.saveCanvas = async (_: string, value: CanvasDocument) => value;
  useAppStore.setState({ activeProjectId: 'p', activeCanvasId: 'a', canvases: { 'p:a': canvas } });
  const state = useAppStore.getState();
  state.setSelectedNodeIds(['0'], 'group');
  assert.equal(useAppStore.getState().groupSelection, true);
  assert.equal(useAppStore.getState().selectedNodeId, null);
  state.setNodes(nodes, false);
  assert.equal(useAppStore.getState().selectedNodeId, null);
  state.copySelectedNodes();
  assert.deepEqual(useAppStore.getState().clipboard.groups, [single]);
  // A node context menu targets just the card, even while the frame is selected.
  state.copySelectedNodes(['0']);
  assert.equal(useAppStore.getState().clipboard.groups?.length ?? 0, 0);
  assert.equal(useAppStore.getState().groupSelection, true);
  state.copySelectedNodes();
  assert.deepEqual(useAppStore.getState().clipboard.groups, [single]);
  state.selectNode('0');
  state.copySelectedNodes(['0']);
  assert.equal(useAppStore.getState().clipboard.groups?.length ?? 0, 0);
  assert.equal(useAppStore.getState().groupSelection, false);
  assert.equal(useAppStore.getState().selectedNodeId, '0');
  state.setSelectedNodeIds(right.nodeIds, 'group');
  assert.equal(state.copySelectedNodes(), 2);
  assert.deepEqual(useAppStore.getState().clipboard.groups, [right]);
  state.setSelectedNodeIds(right.nodeIds);
  assert.equal(useAppStore.getState().groupSelection, true);
  assert.equal(useAppStore.getState().selectedNodeId, null);
  state.setSelectedNodeIds(['2', '5']);
  assert.equal(useAppStore.getState().groupSelection, false);
  assert.equal(useAppStore.getState().selectedNodeId, '2');
  await canvasSaves.flushAll();
});

test('manual padding is consumed on entry and restored on exit without moving the frame', () => {
  const measured = Object.fromEntries(nodes.map(n => [n.id, { width: 300, height: 160 }]));
  const resized = { ...left, padding: resizePadding(left, 'se', 520, 100) };
  const [initial] = groupFrames([resized], nodes, measured);
  const rect = (g: CanvasGroup[], ns: typeof nodes) => {
    const { x, y, width, height } = groupFrames(g, ns, measured)[0];
    return [x, y, width, height];
  };
  const move = (x: number) => nodes.map(n => n.id === '4' ? { ...n, position: { x, y: 30 } } : n);
  const inside = move(900);
  const entered = droppedGroups([resized], nodes, inside, measured);
  assert.deepEqual(entered[0].nodeIds, ['0', '1', '4']);
  assert.deepEqual(rect(entered, inside), rect([resized], nodes));
  assert.deepEqual(droppedGroups(entered, inside, nodes, measured), [resized]);
  const out = move(1100);
  const grown = droppedGroups([resized], nodes, out, measured);
  assert.deepEqual(rect(grown, out), [initial.x, initial.y, 1412 - initial.x, initial.height]);
  const moved = nodes.map(n => ({ ...n, position: { x: n.position.x + 50, y: n.position.y + 35 } }));
  assert.deepEqual(droppedGroups([resized], nodes, moved, measured), [resized]);
});

test('rearranging a group caps overflowing padding without losing the other margins', () => {
  const members = nodes.slice(0, 2);
  const measured = { '0': { width: 300, height: 160 }, '1': { width: 300, height: 160 } };
  const resized = { ...left, padding: { left: 90, top: 80, right: 99900, bottom: 48 } };
  const view = { x: 0, y: 0, zoom: 1, w: 1200, h: 800 };
  const result = arrangeGroup(resized, [resized], members, measured, 'vertical', view);
  assert.deepEqual(result.groups[0].padding, { left: 90, top: 80, right: 100000, bottom: 12 });
  assert.deepEqual(normalizeGroups(result.groups, result.nodes), result.groups);
});

test('rearranging a group clears nearby groups and loose nodes, keeping the title visible if space permits', () => {
  const members = { ...left, nodeIds: ['0', '1', '2'] };
  const neighbor = { ...right, nodeIds: ['3', '4', '5'] };
  const scene = nodes.slice(0, 7).map((n, i) => ({ ...n, position: {
    x: i === 6 ? 1500 : i % 3 * 486, y: i < 3 ? 0 : 410,
  } }));
  const measured = Object.fromEntries(scene.map(n => [n.id, { width: 380, height: 138 }]));
  const view = { x: 90, y: 145, zoom: 0.33, w: 1320, h: 875 };
  const groups = [members, neighbor];
  const result = arrangeGroup(members, groups, scene, measured, 'vertical', view);
  const [a, b] = groupFrames(groups, result.nodes, measured);
  assert.ok(a.x >= b.x + b.width || a.y >= b.y + b.height || a.x + a.width <= b.x || a.y + a.height <= b.y);
  assert.ok(a.y * view.zoom + view.y >= 28);
  assert.ok(a.x >= 1880 || a.x + a.width <= 1500 || a.y + a.height <= 410 || a.y >= 548);
  assert.deepEqual(result.nodes.slice(3), scene.slice(3));
  assert.deepEqual(arrangeGroup(members, groups, result.nodes, measured, 'vertical', view), result);
});

test('deleting one original edge in a grouped canvas is undoable', async t => {
  const { useAppStore, api, canvasSaves } = await loadCanvasStore(t);
  const groups = [left, right];
  const edges = Array.from({ length: 7 }, (_, i) => ({ id: 'wire' + i, source: '0', target: '2', targetHandle: 'input' + i }));
  let disk = { ...doc, groups, edges } as CanvasDocument;
  api.saveCanvas = async (_: string, canvas: CanvasDocument) => (disk = structuredClone(canvas));
  useAppStore.setState({ activeProjectId: 'p', activeCanvasId: 'a', canvases: { 'p:a': disk } });
  const state = useAppStore.getState();
  state.deleteEdges(['wire2']);
  await canvasSaves.flushAll();
  assert.deepEqual(disk.edges, edges.filter(e => e.id !== 'wire2'));
  state.undo();
  assert.deepEqual(state.getActiveCanvas().edges, edges);
  await canvasSaves.flushAll();
});

test('multi-group selection includes frame padding and never aligns the cards inside', async t => {
  const { useAppStore } = await loadCanvasStore(t);
  const frames = groupFrames([left, right], nodes, {});
  const [a, b] = frames;
  const bounds = selectionBounds(frames, nodes.slice(0, 4), {});
  assert.deepEqual(bounds, { x: a.x, y: a.y, width: b.x + b.width - a.x, height: a.height });
  const mixed = selectionBounds(frames, nodes.slice(0, 5), { '4': { width: 620 } });
  assert.equal(mixed!.width, nodes[4].position.x + 620 - a.x);
  const canvas = { ...doc, groups: [left, right] };
  useAppStore.setState({ activeProjectId: 'p', activeCanvasId: 'a', canvases: { 'p:a': canvas } });
  const state = useAppStore.getState();
  state.setSelectedNodeIds([...left.nodeIds, ...right.nodeIds], 'group');
  state.alignSelectedNodes('left', {});
  assert.deepEqual(state.getActiveCanvas().nodes, nodes);
});

test('duplicating a member fills a free slot in its group and leaves ordinary paste alone', async t => {
  const { useAppStore, api, canvasSaves } = await loadCanvasStore(t);
  const owner = { ...left, nodeIds: ['0', '2'] };
  const scene = { ...doc, nodes: [nodes[0], nodes[2]], edges: [], groups: [owner] };
  let disk: CanvasDocument = scene;
  api.saveCanvas = async (_: string, canvas: CanvasDocument) => (disk = structuredClone(canvas));
  useAppStore.setState({ activeProjectId: 'p', activeCanvasId: 'a', canvases: { 'p:a': scene } });
  const state = useAppStore.getState();
  const measured = { '0': { width: 370, height: 210 }, '2': { width: 370, height: 210 } };
  state.selectNode('0');
  const [copy] = state.duplicateSelectedNodes(undefined, { measured, view: { x: 0, y: 0, w: 1400, h: 600, zoom: 1 } });
  assert.ok(copy.position.x >= 370 && copy.position.x + 370 <= 900);
  assert.equal(copy.position.y, 0);
  assert.equal(useAppStore.getState().selectedNodeId, copy.id);
  assert.equal(useAppStore.getState().groupSelection, false);
  await canvasSaves.flushAll();
  assert.deepEqual(disk.groups, [{ ...owner, nodeIds: [...owner.nodeIds, copy.id] }]);
  assert.deepEqual(disk.nodes.slice(0, 2), scene.nodes);
  state.undo();
  assert.deepEqual(state.getActiveCanvas().groups, scene.groups);
  assert.deepEqual(state.getActiveCanvas().nodes, scene.nodes);
  state.redo();
  assert.deepEqual(state.getActiveCanvas().groups, disk.groups);
  const [loose] = state.pasteClipboardNodes({ x: 1800, y: 150 });
  assert.deepEqual(loose.position, { x: 1800, y: 150 });
  assert.deepEqual(state.getActiveCanvas().groups, disk.groups);
  await canvasSaves.flushAll();
});

test('repeated single-card duplicates grow the original frame without covering its neighbors', async t => {
  const { useAppStore, api, canvasSaves } = await loadCanvasStore(t);
  api.saveCanvas = async (_: string, canvas: CanvasDocument) => canvas;
  const owner = { ...left, nodeIds: ['0'], padding: resizePadding(left, 'se', 600, 0) };
  const scene = { ...doc, groups: [owner, right], nodes: [nodes[0], ...nodes.slice(2, 4).map((n, i) => ({ ...n, position: { x: 1500 + i * 600, y: 0 } }))], edges: [] };
  useAppStore.setState({ activeProjectId: 'p', activeCanvasId: 'a', canvases: { 'p:a': scene } });
  const state = useAppStore.getState();
  state.setSelectedNodeIds(['0'], 'group');
  for (let i = 1; i <= 3; i++) {
    const copy = state.duplicateNode('0');
    const current: CanvasDocument = state.getActiveCanvas();
    assert.equal(current.groups!.length, 2);
    assert.deepEqual(current.groups![1], right);
    assert.equal(current.groups![0].nodeIds.length, i + 1);
    assert.ok(current.groups![0].nodeIds.includes(copy.id));
    assert.deepEqual(current.nodes.slice(0, 3), scene.nodes);
    for (const n of current.nodes.slice(0, -1)) {
      assert.ok(Math.abs(n.position.x - copy.position.x) >= 500 || Math.abs(n.position.y - copy.position.y) >= 282);
    }
    const [frame, other] = groupFrames(current.groups!, current.nodes, {});
    if (i === 1) assert.equal(frame.width, groupFrames([owner], scene.nodes, {})[0].width);
    assert.ok(frame.x + frame.width <= other.x);
  }
  await canvasSaves.flushAll();
});

test('the node menu duplicates into the source group using live measurements, regardless of selection', async t => {
  const { useAppStore, api, canvasSaves } = await loadCanvasStore(t);
  api.saveCanvas = async (_: string, canvas: CanvasDocument) => canvas;
  const scene = { ...doc, groups: [left, right], nodes: nodes.slice(0, 5), edges: doc.edges.slice(0, 4) };
  const canvasMeasurements = Object.fromEntries(scene.nodes.map(n => [n.id, { width: 380, height: 740 }]));
  useAppStore.setState({ activeProjectId: 'p', activeCanvasId: 'a', canvases: { 'p:a': scene }, canvasMeasurements });
  const state = useAppStore.getState();
  state.setSelectedNodeIds(right.nodeIds, 'group');
  const copy = state.duplicateNode('0');
  assert.deepEqual(state.getActiveCanvas().groups, [{ ...left, nodeIds: ['0', '1', copy.id] }, right]);
  assert.deepEqual(state.getActiveCanvas().edges, scene.edges);
  for (const n of scene.nodes) {
    assert.ok(Math.abs(n.position.x - copy.position.x) >= 380 || Math.abs(n.position.y - copy.position.y) >= 740);
  }
  state.undo();
  const loose = state.duplicateNode('4');
  assert.deepEqual(loose.position, { x: nodes[4].position.x + 48, y: 48 });
  assert.deepEqual(state.getActiveCanvas().groups, scene.groups);
  await canvasSaves.flushAll();
});

test('repeated full-group duplication finds a free frame, preserves geometry and selects the copy', async t => {
  const { useAppStore, api, canvasSaves } = await loadCanvasStore(t);
  api.saveCanvas = async (_: string, canvas: CanvasDocument) => canvas;
  const resized = { ...left, padding: resizePadding(left, 'ne', 135, -18) };
  const scene = { ...doc, nodes: nodes.slice(0, 5), edges: doc.edges.slice(0, 4), groups: [resized, right] };
  useAppStore.setState({ activeProjectId: 'p', activeCanvasId: 'a', canvases: { 'p:a': scene } });
  const state = useAppStore.getState();
  const view = { x: 90, y: 120, w: 1500, h: 880, zoom: 0.5 };
  const measured: Record<string, { width: number; height: number }> = {};
  state.setSelectedNodeIds(left.nodeIds, 'group');
  for (let i = 0; i < 2; i++) {
    const pasted = state.duplicateSelectedNodes(undefined, { view, measured });
    const current: CanvasDocument = state.getActiveCanvas();
    assert.equal(useAppStore.getState().groupSelection, true);
    assert.equal(useAppStore.getState().selectedNodeId, null);
    assert.deepEqual(useAppStore.getState().selectedNodeIds, current.groups!.at(-1)!.nodeIds);
    assert.equal(pasted[1].position.x - pasted[0].position.x, 450);
    assert.deepEqual(current.groups!.at(-1)!.padding, resized.padding);
    const frames = groupFrames(current.groups!, current.nodes, measured);
    const copy = frames.pop()!;
    for (const f of frames) {
      assert.ok(copy.x >= f.x + f.width || copy.x + copy.width <= f.x ||
        copy.y >= f.y + f.height || copy.y + copy.height <= f.y);
    }
    assert.deepEqual(current.nodes.slice(0, 5), scene.nodes);
  }
  state.undo();
  state.undo();
  assert.deepEqual(state.getActiveCanvas().groups, scene.groups);
  assert.deepEqual(state.getActiveCanvas().edges, scene.edges);
  await canvasSaves.flushAll();
});

test('anchored paste keeps a free point and clears occupied frames and loose cards', async t => {
  const { useAppStore, api, canvasSaves } = await loadCanvasStore(t);
  api.saveCanvas = async (_: string, canvas: CanvasDocument) => canvas;
  const scene = { ...doc, nodes: nodes.slice(0, 5), edges: doc.edges.slice(0, 4), groups: [left, right] };
  useAppStore.setState({ activeProjectId: 'p', activeCanvasId: 'a', canvases: { 'p:a': scene } });
  const state = useAppStore.getState();
  const size = { width: 300, height: 160 };
  const measured = Object.fromEntries(scene.nodes.map(n => [n.id, size]));
  const placement = { view: { x: 80, y: 120, w: 1450, h: 780, zoom: 0.5 }, measured };
  state.copySelectedNodes(left.nodeIds);
  const point = { x: 805, y: 570 };
  const pasted: CanvasDocument['nodes'] = state.pasteClipboardNodes(point, placement);
  assert.deepEqual(pasted[0].position, point);
  const current: CanvasDocument = state.getActiveCanvas();
  for (const node of pasted) measured[node.id] = size;
  const obstacles = [
    ...groupFrames(current.groups!, current.nodes, measured),
    { ...scene.nodes[4].position, ...size },
  ];
  // The anchor is in a gap but the copy would cover the second group and the loose card.
  const blocked = { x: 1730, y: 10 };
  const moved: CanvasDocument['nodes'] = state.pasteClipboardNodes(blocked, placement);
  assert.notDeepEqual(moved[0].position, blocked);
  assert.equal(moved[1].position.x - moved[0].position.x, 450);
  for (const node of moved) measured[node.id] = size;
  const [copy] = groupFrames([state.getActiveCanvas().groups.at(-1)], moved, measured);
  for (const f of obstacles) {
    assert.ok(copy.x >= f.x + f.width || copy.x + copy.width <= f.x ||
      copy.y >= f.y + f.height || copy.y + copy.height <= f.y);
  }
  state.undo();
  state.undo();
  assert.deepEqual(state.getActiveCanvas().groups, scene.groups);
  state.copySelectedNodes(['0']);
  assert.deepEqual(state.pasteClipboardNodes(blocked, placement)[0].position, blocked);
  await canvasSaves.flushAll();
});

test('group focus fits the frame, title and toolbar beside an overlay or pinned list', () => {
  for (const inset of [0, 324]) {
    for (const frame of [
      { x: -428, y: 327, width: 1510, height: 265 },
      { x: 217, y: -310, width: 510, height: 1780 },
    ]) {
      const { x, y, zoom } = groupFocusViewport(frame, 1318, 800, inset);
      assert.ok(x + frame.x * zoom >= inset + 19);
      assert.ok(x + (frame.x + frame.width) * zoom <= 1299);
      assert.ok(y + frame.y * zoom >= 87);
      assert.ok(y + (frame.y + frame.height) * zoom <= 785);
      assert.ok(Math.abs(x + (frame.x + frame.width / 2) * zoom - (1318 + inset) / 2) < 0.01);
    }
  }
});

test('auto layout packs group frames while preserving manual margins, member offsets and edges', () => {
  const groups = [{ ...left, padding: resizePadding(left, 'se', 350, 170) }, right];
  const scene = nodes.slice(0, 5);
  const measured = Object.fromEntries(scene.map(n => [n.id, { width: 350, height: 260 }]));
  const view = { w: 1000, h: 690 };
  const links = [...doc.edges.slice(0, 4), { ...doc.edges[0], id: 'back', source: '3', target: '0' }];
  const before = structuredClone({ scene, links, groups });
  const original = groupFrames(groups, scene, measured);
  const run = (ns: typeof scene) => layoutCanvasGroups(ns, links, groupFrames(groups, ns, measured), measured, view);
  const result = run(scene);
  assert.deepEqual({ scene, links, groups }, before);
  const frames = groupFrames(groups, result.nodes, measured);
  const boxes = [...frames, { ...result.nodes[4].position, ...measured['4'] }];
  for (const [i, a] of frames.entries()) {
    assert.equal(a.width, original[i].width);
    assert.equal(a.height, original[i].height);
    for (const id of a.group.nodeIds) {
      const index = Number(id);
      assert.equal(result.nodes[index].position.x - a.x, scene[index].position.x - original[i].x);
      assert.equal(result.nodes[index].position.y - a.y, scene[index].position.y - original[i].y);
    }
    for (const b of boxes.slice(i + 1)) {
      assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y);
    }
  }
  assert.deepEqual(run(result.nodes), result);
  assert.deepEqual(layoutCanvasGroups(scene, links, [], measured, view).nodes, computeCompactAutoLayout(scene, links, measured));
});

test('box and mixed selection protect complete groups regardless of the order of selection', async t => {
  const { useAppStore } = await loadCanvasStore(t);
  const canvas = { ...doc, groups: [left, right] };
  useAppStore.setState({ activeProjectId: 'p', activeCanvasId: 'a', canvases: { 'p:a': canvas } });
  const state = useAppStore.getState();
  for (const ids of [['0', '1'], ['2', '0', '1'], ['0', '1', '2'], ['3', '0', '1', '2']]) {
    state.setSelectedNodeIds(ids);
    assert.equal(useAppStore.getState().groupSelection, true);
    assert.equal(useAppStore.getState().selectedNodeId, null);
    state.alignSelectedNodes('left', {});
    assert.deepEqual(state.getActiveCanvas().nodes, nodes);
  }
  state.setSelectedNodeIds(['0', '2']);
  assert.equal(useAppStore.getState().groupSelection, false);
});

test('partial selection keeps only complete groups, paste remaps edges and owners', async t => {
  const { useAppStore, api, canvasSaves } = await loadCanvasStore(t);
  api.saveCanvas = async (_: string, canvas: CanvasDocument) => canvas;
  useAppStore.setState({ activeProjectId: 'p', activeCanvasId: 'a', canvases: { 'p:a': { ...doc, groups: [right, left] } } });
  const state = useAppStore.getState();
  state.copySelectedNodes(['0', '1', '2']);
  const pasted = state.pasteClipboardNodes({ x: 33, y: 60 });
  const canvas: CanvasDocument = state.getActiveCanvas();
  assert.equal(canvas.groups?.length, 3);
  assert.equal(useAppStore.getState().groupSelection, true);
  assert.equal(useAppStore.getState().selectedNodeId, null);
  const copy = canvas.groups![2];
  assert.notEqual(copy.id, left.id);
  assert.deepEqual(copy.nodeIds, [pasted[0].id, pasted[1].id]);
  assert.equal(canvas.edges.length, doc.edges.length + 2);
  assert.equal(canvas.edges.at(-1)?.target, pasted[2].id);
  assert.equal(pasted[1].position.x, 483);
  await canvasSaves.flushAll();
  state.copySelectedNodes(['0','1','2','3']);
  useAppStore.setState({ activeCanvasId: 'c', canvases: { 'p:c': { ...doc, id: 'c', nodes: [], edges: [] } } });
  state.pasteClipboardNodes();
  const pastedGroups = state.getActiveCanvas().groups;
  assert.equal(pastedGroups.length, 2);
  assert.equal(useAppStore.getState().groupSelection, true);
  assert.notEqual(pastedGroups[0].id, pastedGroups[1].id);
  await canvasSaves.flushAll();
});

test('disk reopen, duplicate, both archives and template entry points keep complete groups', async t => {
  const root = await mkdtemp(join(tmpdir(), 'opentv-groups-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(join(root, 'projects'));
  const templates = new TemplateStore(join(root, 'templates.json'), { env: 'off' });
  const { project, canvas } = await store.createProject({ name: 'Scene', initialNodes: nodes, initialEdges: doc.edges });
  const groups = [{ ...right, padding: resizePadding(right, 'se', 50, 70) }, left];
  const bytes = makeValidPng(52, 92, 170);
  const asset = await store.saveAssetBuffer(project.id, { filename: 'group.png', kind: 'image', buffer: bytes });
  const stored = structuredClone(nodes);
  stored[0].data.outputAssets = [asset];
  await store.updateCanvas(project.id, canvas.id, { groups, nodes: stored });
  assert.deepEqual((await store.getCanvas(project.id, canvas.id)).groups, groups);
  assert.deepEqual((await store.duplicateCanvas(project.id, canvas.id)).groups, groups);
  const template = await templates.saveTemplate({ name: 'Scene', nodes, edges: doc.edges, groups });
  const check = (copy: CanvasDocument) => {
    const [first, second] = copy.groups!;
    assert.notEqual(first.id, right.id);
    assert.deepEqual(first.padding, groups[0].padding);
    assert.deepEqual(first.nodeIds, copy.nodes.slice(2, 4).map(n => n.id));
    assert.deepEqual(second.nodeIds, copy.nodes.slice(0, 2).map(n => n.id));
    assert.deepEqual(copy.nodes.map(n => n.position), nodes.map(n => n.position));
    assert.equal(copy.edges[0].source, copy.nodes[0].id);
    assert.equal(copy.edges[0].targetHandle, 'in');
  };
  check((await templates.instantiateProject(store, template.id)).canvas);
  check((await templates.instantiateCanvas(store, project.id, template.id)).canvas);
  await store.updateProject(project.id, { activeCanvasId: canvas.id });
  for (const mode of ['full','lightweight'] as const) {
    const { buffer } = await exportProjectZip(store, project.id, { mode });
    const imported = await importProjectZip(store, buffer);
    assert.deepEqual((await store.getCanvas(imported.project.id, canvas.id)).groups, groups);
    const importedDoc = await store.getCanvas(imported.project.id, canvas.id);
    const file = importedDoc.nodes[0].data.outputAssets![0];
    assert.deepEqual(await readFile(join(imported.project.rootDir, file.relativePath)), bytes);
    const target = await store.createProject({ name: 'New destination' });
    const copy = await importCanvasFromZip(store, target.project.id, buffer);
    check(copy);
    assert.deepEqual(await readFile(join(target.project.rootDir, copy.nodes[0].data.outputAssets![0].relativePath)), bytes);
  }
});

test('draft restores a group rename on top of a newer generated asset, undo returns to disk', async t => {
  const { server } = await loadCanvasStore(t);
  const { encodeDraft, decodeDraft, recoverDraft } = await server.ssrLoadModule('/src/store/canvasDrafts.ts');
  const original = { ...doc, revision: 'one', groups: [{ ...group, name: 'Before' }] };
  const local = { ...original, groups: [group] };
  const live = structuredClone(original);
  live.revision = 'two';
  live.nodes[1].data.outputAssets = [{ id: 'frame', relativePath: 'assets/frame.png', name: 'frame', kind: 'image', createdAt: '' }];
  const draft = decodeDraft(['local', '/test', 'p', 'a', 'writer'], encodeDraft(local, [original], [], original));
  assert.deepEqual(draft.past[0].groups, original.groups);
  const restored = recoverDraft(draft, live);
  assert.deepEqual(restored.canvas.groups, [group]);
  assert.deepEqual(restored.canvas.nodes, live.nodes);
  assert.deepEqual(restored.past[0].groups, original.groups);
  assert.deepEqual(restored.past[0].nodes, live.nodes);
});

test('a real executor preserves inputs, output and port bindings across grouping and ungrouping', async t => {
  const root = await mkdtemp(join(tmpdir(), 'opentv-group-run-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { project, canvas } = await store.createProject({ name: 'Offline shot' });
  const { node: script } = await store.addNode(project.id, canvas.id, {
    type: 'text', data: { label: 'Light', prompt: 'amber sunrise' },
  });
  const { node: shot } = await store.addNode(project.id, canvas.id, {
    type: 'image', data: { label: 'Frame', prompt: 'railway' },
  });
  await store.connectNodes(project.id, canvas.id, { source: script.id, target: shot.id });
  const links = (await store.getCanvas(project.id, canvas.id)).edges;
  const prompts: string[] = [];
  const executor = new WorkflowExecutor(store, {
    async generateText() { throw Error('unexpected text'); },
    async generateVideo() { throw Error('unexpected video'); },
    async generateAudio() { throw Error('unexpected audio'); },
    async generateImage(input) {
      prompts.push(input.prompt);
      return { model: 'mock-image', costUsd: 0, outputs: [
        { buffer: makeValidPng(), filename: 'shot.png', mimeType: 'image/png' },
      ] };
    },
  });
  for (const groups of [[{ ...group, nodeIds: [script.id, shot.id] }], []]) {
    await store.updateCanvas(project.id, canvas.id, { groups });
    await executor.runNode(project.id, canvas.id, shot.id);
    const persisted = await store.getCanvas(project.id, canvas.id);
    assert.deepEqual(persisted.groups, groups);
    assert.deepEqual(persisted.edges, links);
    assert.equal(persisted.nodes.find(n => n.id === shot.id)?.data.outputAssets?.length, 1);
  }
  assert.match(prompts[0], /amber sunrise/);
  assert.equal(prompts[1], prompts[0]);
});
