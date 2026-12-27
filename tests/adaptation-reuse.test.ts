import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { Hono } from 'hono';
import JSZip from 'jszip';
import { resolveMediaBinaries } from '../server/media/ffmpeg.ts';
import { exportProjectZip } from '../server/projects/archive.ts';
import { ProjectStore, writeJsonAtomic } from '../server/projects/store.ts';
import type { ProviderService } from '../server/providers/store.ts';
import { AdaptService } from '../server/remake/adapt.ts';
import { registerRemakeRoutes } from '../server/remake/routes.ts';
import type { RemakeService } from '../server/remake/service.ts';
import type { AdaptDraft, AdaptSessionDetail, AdaptWorkflowResult } from '../shared/remake-types.ts';

const storyText = '雨停之前，寄出最后一封信。';
const providers = { listModels: async () => [] } as unknown as ProviderService;

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-adapt-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const dir = path.join(root, '.adaptations');
  const clip = path.join(root, 'sample.mp4');
  const remake = {
    capabilities: async () => ({}),
    listSamples: () => [{ id: 'example', title: '示例原片' }],
    resolveSampleMediaPath: () => ({ absPath: clip }),
  } as unknown as RemakeService;
  const calls = { downloads: 0, model: 0 };
  const options = {
    async generate(messages: { content: unknown }[]) {
      calls.model++;
      const parts = messages[1].content;
      const duration = Array.isArray(parts) ? JSON.parse(parts[0].text).durationSec : undefined;
      return { modelUsed: 'mock', data: {
        ...(duration ? { beats: [{ startSec: 0, endSec: duration, summary: '寄信' }] } : {}),
        sourceTitle: '模型标题', adaptedTitle: '改编版' + calls.model,
        suggestions: [1, 2, 3].map(i => ({ id: 'sug_' + i, title: '建议' + calls.model + '-' + i })),
        shots: [{ title: '寄信', dialogue: '寄出去吧。' }],
      } };
    },
    async download(_url: string, scratch: string) {
      calls.downloads++;
      const file = path.join(scratch, 'source.mov');
      await writeFile(file, await readFile(clip));
      return file;
    },
  };
  const service = new AdaptService(store, providers, remake, options);
  const app = new Hono();
  registerRemakeRoutes(app, { store, providers });
  function request(route: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
    const form = body instanceof FormData;
    return app.request('/api/remake/adapt/' + route, {
      method, headers: { host: '127.0.0.1', ...(form ? {} : { 'content-type': 'application/json' }) },
      body: form ? body : JSON.stringify(body),
    });
  }
  return { root, dir, clip, store, service, request, calls, remake, options };
}

test('lookup, analyze and force distinguish the latest analysis from the most recently edited run', async t => {
  const { service, request, calls, dir } = await fixture(t);
  assert.deepEqual(await service.lookupReuse({ storyText }), { match: null });
  const first = await service.analyzeReference({ storyText, title: '原片' });
  assert.equal(first.reused, false);
  assert.equal(first.analysis.sourceTitle, '原片');
  const id = first.analysis.id;
  const state = await service.getSession(id);
  assert.deepEqual([state.draft, state.workflow, state.activeRunId, state.runs], [null, null, null, []]);
  const lookup = await request('lookup', { storyText: '  ' + storyText + '\n' });
  assert.equal(lookup.status, 200);
  assert.equal((await lookup.json()).match.analysisId, id);
  const hit = await request('analyze', { storyText, force: false });
  assert.equal(hit.status, 200);
  assert.deepEqual(await hit.json(), { analysis: first.analysis, reused: true });
  const next = await service.analyzeReference({ storyText, force: true });
  assert.equal(next.reused, false);
  assert.notEqual(next.analysis.id, id);
  assert.equal(calls.model, 2);
  await service.draftScript({ analysisId: id });
  assert.equal((await service.listSessions())[0].analysisId, id);
  assert.equal((await service.lookupReuse({ storyText })).match?.analysisId, next.analysis.id);
  assert.equal((await readdir(dir)).length, 2);
  assert.equal((await request('lookup', { storyText, unknown: 1 })).status, 400);
  assert.equal((await request('lookup', { storyText, sampleId: 'other' })).status, 400);
  assert.equal((await request('lookup', { fileHash: 'invalid' })).status, 400);
  assert.equal((await request(id + '?runId=..%2Fbad')).status, 400);
  assert.equal((await request(id + '?runId=run-missing')).status, 404);
  const other = await fixture(t);
  assert.deepEqual(await other.service.listSessions(), []);
  await assert.rejects(other.service.getAnalysis(id), /not found/);
});

test('suggestion batches preserve immutable analysis, older ids and independent revisions', async t => {
  const { service, dir, store, remake, options } = await fixture(t);
  const { analysis } = await service.analyzeReference({ storyText });
  const analysisId = analysis.id;
  const file = path.join(dir, analysisId, 'analysis.json');
  const initial = await readFile(file, 'utf8');
  const first = await service.draftScript({ analysisId, suggestionId: 'sug_2' });
  const batch = await service.regenerateSuggestions(analysisId);
  const latest = await service.regenerateSuggestions(analysisId);
  const reopened = new AdaptService(store, providers, remake, options);
  assert.deepEqual((await reopened.getAnalysis(analysisId)).suggestions, latest.suggestions);
  const second = await reopened.draftScript({ analysisId, runId: first.runId, suggestionId: batch.suggestions[0].id });
  const third = await reopened.draftScript({ analysisId, suggestionId: 'sug_2' });
  assert.equal(new Set([first.runId, second.runId, third.runId]).size, 3);
  assert.deepEqual(third.suggestionSnapshot, analysis.suggestions[1]);
  assert.deepEqual(second.suggestionSnapshot, batch.suggestions[0]);
  assert.equal(first.revision, 1);
  assert.ok(first.createdAt && first.updatedAt);
  const edits = await Promise.all([1, 2].map(n => reopened.saveDraft(analysisId, {
    ...second, revision: 500, adaptedTitle: '编辑' + n,
  })));
  assert.deepEqual(edits.map(d => d.revision).sort(), [2, 3]);
  assert.equal(edits[1].createdAt, second.createdAt);
  assert.ok(edits[1].updatedAt! > second.updatedAt!);
  const old = await reopened.saveDraft(analysisId, { ...first, runId: undefined });
  assert.equal(old.runId, 'run-default');
  assert.equal((await reopened.saveDraft(analysisId, { ...first, runId: undefined })).revision, 2);
  assert.deepEqual((await reopened.getSession(analysisId, first.runId)).draft, first);
  assert.equal(await readFile(file, 'utf8'), initial);
  assert.equal((await reopened.listSessions())[0].runCount, 4);
});

test('API saves, builds, duplicates and re-shoots without mixing projects, shots or titles', async t => {
  const { store, service, request, dir } = await fixture(t);
  const { analysis } = await service.analyzeReference({ storyText, title: '原片名' });
  const analysisId = analysis.id;
  const first = await service.draftScript({ analysisId });
  first.characters[0].photoUrl = `/api/remake/adapt/${analysisId}/media/cast.png`;
  await writeFile(path.join(dir, analysisId, 'cast.png'), 'portrait');
  const save = await request(analysisId + '/draft', first, 'PATCH');
  assert.equal(save.status, 200);
  const { draft } = await save.json() as { draft: AdaptDraft };
  assert.equal(draft.revision, 2);
  assert.deepEqual(draft.suggestionSnapshot, first.suggestionSnapshot);
  const build = await request('build-workflow', { analysisId, runId: first.runId, draft });
  assert.equal(build.status, 201);
  const { workflow } = await build.json() as { workflow: AdaptWorkflowResult };
  assert.equal(workflow.runId, first.runId);
  const project = await store.getProject(workflow.projectId);
  assert.deepEqual(project.adaptationMeta, {
    runId: first.runId, sourceTitle: '原片名', sourceAnalysisId: analysisId, canvasId: workflow.canvasId,
  });
  // Only the project snapshot is portable. Adjacent files and both chat stores stay private.
  for (const rel of ['sessions/adapt/private.json', 'sessions/chat.json', 'agent/sessions/chat.json']) {
    const file = path.join(project.rootDir, rel);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ id: 'chat', messages: [{ content: 'private' }] }));
  }
  // A chat embedded in an otherwise matching record must also be excluded.
  await writeJsonAtomic(path.join(project.rootDir, 'sessions/remake/remake.json'), {
    schemaVersion: 2, projectId: project.id, canvasId: workflow.canvasId,
    shots: [{ messages: [{ content: 'private' }] }], cast: [],
  });
  const zip = await JSZip.loadAsync((await exportProjectZip(store, project.id)).buffer);
  assert.deepEqual(zip.file(/\/sessions\//).map(file => file.name.split('/sessions/')[1]), ['adapt/snapshot.json']);
  const snapshot = await zip.file(/\/sessions\/adapt\/snapshot.json$/)[0].async('string');
  assert.doesNotMatch(snapshot, /\/api\/remake|\.adaptations|workspacePath|libraryItemId/);
  const parsed = JSON.parse(snapshot);
  assert.equal(parsed.draft.runId, first.runId);
  assert.equal(parsed.draft.shots[0].dialogue, '寄出去吧。');
  const portrait = parsed.draft.characters[0].photoUrl;
  assert.ok(portrait.startsWith('assets/'));
  assert.equal(await readFile(path.join(project.rootDir, portrait), 'utf8'), 'portrait');
  const duplicate = await request(`${analysisId}/runs/${first.runId}/duplicate`, {});
  assert.equal(duplicate.status, 201);
  const { draft: copy } = await duplicate.json() as { draft: AdaptDraft };
  assert.notEqual(copy.runId, first.runId);
  assert.equal(copy.revision, 1);
  assert.deepEqual(copy.characters, draft.characters);
  assert.deepEqual(copy.shots, draft.shots);
  await service.saveDraft(analysisId, { ...copy, adaptedTitle: '副本', shots: [...copy.shots, ...copy.shots] });
  const [latest] = await service.listSessions();
  assert.deepEqual([latest.runCount, latest.sourceTitle, latest.latestRunId, latest.adaptedTitle, latest.shotCount,
    latest.stage, latest.projectId, latest.canvasId], [2, '原片名', copy.runId, '副本', 2, 'drafted', undefined, undefined]);
  assert.equal((await service.getSession(analysisId)).workflow, null);
  const read = async () => (await request(analysisId + '?runId=' + first.runId)).json() as Promise<AdaptSessionDetail>;
  const original = await read();
  assert.equal(original.activeRunId, first.runId);
  assert.equal(original.workflow?.projectId, project.id);
  const reshoot = await service.buildWorkflow({ analysisId, draft: { ...draft, adaptedTitle: '重新开拍' } });
  assert.notEqual(reshoot.runId, first.runId);
  assert.notEqual(reshoot.projectId, project.id);
  assert.deepEqual((await read()).draft, original.draft);
  assert.deepEqual((await read()).workflow, workflow);
  const [ready] = await service.listSessions();
  assert.deepEqual([ready.runCount, ready.latestRunId, ready.adaptedTitle, ready.projectId, ready.canvasId, ready.stage],
    [3, reshoot.runId, '重新开拍', reshoot.projectId, reshoot.canvasId, 'ready']);
  await store.deleteProject(reshoot.projectId);
  const deleted = await service.getSession(analysisId);
  assert.equal(deleted.workflow, null);
  assert.equal(deleted.runs[0].stage, 'drafted');
  assert.equal(deleted.runs[0].projectId, undefined);
  assert.equal(deleted.runs[0].canvasId, undefined);
  assert.equal((await service.listSessions())[0].stage, 'drafted');
  assert.equal((await service.buildWorkflow({ analysisId, runId: reshoot.runId })).runId, reshoot.runId);
});


test('lazy migration preserves originals, splits mismatched versions and prefers durable media', async t => {
  const source = await fixture(t);
  const { service, dir, store, remake, options } = await fixture(t);
  const { analysis } = await source.service.analyzeReference({ storyText });
  const draft = await source.service.draftScript({ analysisId: analysis.id });
  const workflow = await source.service.buildWorkflow({ analysisId: analysis.id, draft });
  const { project } = await store.createProject({ name: '旧项目' });
  const legacy = path.join(source.root, 'legacy');
  for (const id of ['adapt-match', 'adapt-split', 'adapt-only']) {
    const folder = path.join(legacy, id);
    await writeJsonAtomic(path.join(folder, 'analysis.json'), { ...analysis, id });
    await writeFile(path.join(folder, 'tile-01.jpg'), 'original');
    await writeFile(path.join(folder, 'source.mp4'), 'old video');
    if (id !== 'adapt-only') {
      await writeJsonAtomic(path.join(folder, 'draft.json'), {
        ...draft, analysisId: id, adaptedTitle: id === 'adapt-split' ? '另一版' : draft.adaptedTitle,
      });
    }
    await writeJsonAtomic(path.join(folder, 'workflow.json'), { ...workflow, projectId: project.id });
  }
  assert.deepEqual(await service.listSessions(), []);
  await assert.rejects(service.resolveMediaFile('adapt-match', 'tile-01.jpg'), /not found/);
  const migrated = () => new AdaptService(store, providers, remake, { ...options, legacyRoot: legacy });
  const session = migrated();
  assert.equal((await session.listSessions()).length, 3);
  const matched = await session.getSession('adapt-match');
  assert.equal(matched.runs.length, 1);
  assert.equal(matched.activeRunId, 'run-legacy');
  assert.equal(matched.workflow?.projectId, project.id);
  assert.equal((await session.getSession('adapt-only')).draft?.adaptedTitle, workflow.adaptedTitle);
  const split = await session.getSession('adapt-split', 'run-legacy');
  assert.equal(split.runs.length, 2);
  assert.equal(split.draft?.adaptedTitle, '另一版');
  assert.equal(split.workflow, null);
  const linked = await session.getSession('adapt-split', 'run-legacy-workflow');
  assert.equal(linked.draft?.adaptedTitle, workflow.adaptedTitle);
  assert.equal(linked.workflow?.projectId, project.id);
  const old = path.join(legacy, 'adapt-match');
  const dest = path.join(dir, 'adapt-match');
  assert.deepEqual(await readFile(path.join(dest, 'analysis.json')), await readFile(path.join(old, 'analysis.json')));
  assert.equal(await readFile(path.join(old, 'source.mp4'), 'utf8'), 'old video');
  assert.equal(await readFile(path.join(dest, 'source.mp4'), 'utf8'), 'old video');
  await writeFile(path.join(old, 'tile-01.jpg'), 'changed');
  await writeFile(path.join(old, 'cast.png'), 'late');
  const reopened = migrated();
  await reopened.listSessions();
  assert.equal(await readFile((await reopened.resolveMediaFile('adapt-match', 'tile-01.jpg')).absPath, 'utf8'), 'original');
  assert.equal((await reopened.resolveMediaFile('adapt-match', 'cast.png')).absPath, path.join(old, 'cast.png'));
  await assert.rejects(reopened.resolveMediaFile('adapt-match', 'analysis.json'), /not found/);
});

test('URL and upload share verified content, keep the clip range, and remove even failed video downloads', async t => {
  const { service, dir, clip, calls, request } = await fixture(t);
  const { ffmpeg, ffprobe } = await resolveMediaBinaries();
  if (!ffmpeg || !ffprobe) return t.skip('requires ffmpeg and ffprobe');
  await promisify(execFile)(ffmpeg, [
    '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=320x180:r=24:d=3', '-c:v', 'mpeg4', clip,
  ]);
  const buffer = await readFile(clip);
  const fileHash = createHash('sha256').update(buffer).digest('hex');
  const range = { startSec: 0.25, endSec: 2.5 };
  const videoFile = { filename: '原片.mp4', buffer };
  const videoUrl = 'https://EXAMPLE.org/watch?v=id&p=2&utm_source=s&spm_id_from=b&vd_source=x&share_id=1&buvid=y&is_story_h5=1#ref';
  const url = 'https://example.org/watch?p=2&v=id';
  const { analysis } = await service.analyzeReference({ videoUrl, ...range });
  assert.equal(analysis.sourceUrl, url);
  assert.equal(analysis.sourceFingerprint, 'url:' + url + '#0.25-2.5');
  const files = await readdir(path.join(dir, analysis.id));
  assert.ok(files.includes('contact-sheet.jpg') && files.includes('frame-01.jpg'));
  assert.ok(!files.some(name => name === 'video' || /\.(mp4|mov)$/.test(name)));
  assert.equal((await service.lookupReuse({ videoUrl: url, ...range })).match?.analysisId, analysis.id);
  for (const other of [url.replace('p=2', 'p=3'), url.replace('v=id', 'v=other')]) {
    assert.equal((await service.lookupReuse({ videoUrl: other, ...range })).match, null);
  }
  assert.equal((await service.lookupReuse({ videoUrl: url, ...range, endSec: 2 })).match, null);
  assert.equal((await service.lookupReuse({ fileHash, ...range })).match?.analysisId, analysis.id);
  assert.equal((await service.lookupReuse({ fileHash })).match, null);
  const differentUrl = 'https://example.org/other.mp4';
  const second = await service.analyzeReference({ videoUrl: differentUrl, ...range });
  assert.equal(second.analysis.id, analysis.id);
  assert.equal(second.reused, true);
  assert.equal((await service.analyzeReference({ videoUrl: differentUrl, ...range })).reused, true);
  assert.equal((await service.analyzeReference({ videoFile, ...range })).reused, true);
  assert.deepEqual(calls, { model: 1, downloads: 2 });
  assert.deepEqual(await readdir(dir), [analysis.id]);
  const form = new FormData();
  form.append('video', new Blob([new Uint8Array(buffer)]), 'clip.mp4');
  form.append('fileHash', fileHash);
  form.append('force', 'false');
  form.append('startSec', '0.25');
  form.append('endSec', '2.5');
  const reused = await request('analyze', form);
  assert.equal(reused.status, 200);
  assert.equal((await reused.json()).reused, true);
  form.set('fileHash', '0'.repeat(64));
  assert.equal((await request('analyze', form)).status, 400);
  const upload = await service.analyzeReference({ videoFile, fileHash, ...range, force: true });
  assert.notEqual(upload.analysis.id, analysis.id);
  assert.equal(upload.analysis.sourceTitle, '原片');
  assert.equal(upload.analysis.sourceFingerprint, 'sha256:' + fileHash + '#0.25-2.5');
  assert.equal((await service.lookupReuse({ fileHash, ...range })).match?.analysisId, upload.analysis.id);
  const sample = await service.analyzeReference({ sampleId: 'example' });
  assert.equal(sample.analysis.sourceTitle, '示例原片');
  assert.equal((await service.lookupReuse({ sampleId: 'example', startSec: 0 })).match?.analysisId, sample.analysis.id);
  assert.equal((await service.lookupReuse({ sampleId: 'example', startSec: 1 })).match, null);
  assert.deepEqual(await readFile(clip), buffer);
  await writeFile(clip, 'broken');
  await assert.rejects(service.analyzeReference({ videoUrl: 'https://example.org/broken.mp4' }), /无法读取/);
  assert.equal((await readdir(dir)).length, 3);
});

test('duplicating a run preserves the latest saved image choice without editing the source', async t => {
  const { service, store, request, dir } = await fixture(t);
  const { analysis } = await service.analyzeReference({ storyText });
  const analysisId = analysis.id;
  const first = await service.draftScript({ analysisId });
  first.characters[0].photoUrl = `/api/remake/adapt/${analysisId}/media/cast.png`;
  await writeFile(path.join(dir, analysisId, 'cast.png'), 'original portrait');
  const source = await service.buildWorkflow({ analysisId, draft: first, imageModel: 'image-a', imageProviderId: 'provider-a' });
  const { projectId, canvasId } = source;
  const runId = source.runId!;
  let draft = (await service.getSession(analysisId, runId)).draft!;
  const canvas = await store.getCanvas(projectId, canvasId);
  const editor = canvas.nodes.find(n => n.id === 'adapt-editor')!;
  const portrait = canvas.nodes.find(n => n.type === 'image' && n.data.outputAssets?.length)?.data.outputAssets?.[0];
  assert.ok(portrait);
  const asset = path.join((await store.getProject(projectId)).rootDir, portrait.relativePath);
  let updatedAt = source.imageChoiceUpdatedAt!;
  for (const [imageModel, imageProviderId] of [
    ['image-a', 'provider-b'], ['image-b', 'provider-c'], ['image-c', undefined],
  ] as const) {
    const choice = { imageModel, imageProviderId, imageChoiceUpdatedAt: ++updatedAt };
    editor.data.adaptProduction = { ...editor.data.adaptProduction!, ...choice };
    await store.updateCanvas(projectId, canvasId, { nodes: canvas.nodes });
    const before = await store.getCanvas(projectId, canvasId);
    const original = await service.getSession(analysisId, runId);
    assert.equal(original.workflow?.imageModel, imageModel);
    assert.equal(original.workflow?.imageProviderId, imageProviderId);
    // Duplicate once while the draft is stale, then again after a successful PATCH.
    const checkCopy = async (expectedDraft: AdaptDraft) => {
      const copy = await service.duplicateRun(analysisId, runId);
      assert.equal(copy.imageChoiceUpdatedAt, choice.imageChoiceUpdatedAt);
      assert.equal(copy.imageModel, imageModel);
      assert.equal(copy.imageProviderId, imageProviderId);
      const built = await service.buildWorkflow({ analysisId, runId: copy.runId });
      assert.notEqual(built.projectId, projectId);
      assert.equal(built.imageModel, imageModel);
      assert.equal(built.imageProviderId, imageProviderId);
      assert.deepEqual(await store.getCanvas(projectId, canvasId), before);
      const after = await service.getSession(analysisId, runId);
      assert.deepEqual(after.draft, expectedDraft);
      assert.deepEqual(after.workflow, original.workflow);
      assert.equal(await readFile(asset, 'utf8'), 'original portrait');
    };
    await checkCopy(draft);
    const saved = await request(analysisId + '/draft', { ...draft, ...choice }, 'PATCH');
    assert.equal(saved.status, 200);
    draft = (await saved.json() as { draft: AdaptDraft }).draft;
    assert.equal(draft.imageChoiceUpdatedAt, choice.imageChoiceUpdatedAt);
    assert.equal(draft.imageModel, imageModel);
    assert.equal(draft.imageProviderId, imageProviderId);
    await checkCopy(draft);
  }
  await service.saveDraft(analysisId, {
    ...draft, imageModel: 'image-d', imageProviderId: 'provider-d',
    imageChoiceUpdatedAt: updatedAt + 1, imageChoicePendingSync: true,
  });
  const newer = await service.duplicateRun(analysisId, runId);
  assert.equal(newer.imageModel, 'image-d');
  assert.equal(newer.imageProviderId, 'provider-d');
  assert.equal(newer.imageChoicePendingSync, undefined);
  await service.saveDraft(analysisId, {
    ...draft, imageModel: 'pending', imageChoiceUpdatedAt: undefined, imageChoicePendingSync: true,
  });
  assert.equal((await service.duplicateRun(analysisId, runId)).imageModel, 'pending');
});

test('duplicates remain editable and buildable after a canvas choice fails draft validation', async t => {
  const { service, store, request } = await fixture(t);
  const { analysis: { id: analysisId } } = await service.analyzeReference({ storyText });
  const source = await service.buildWorkflow({ analysisId, imageModel: 'image-a', imageProviderId: 'provider-a' });
  const { projectId, canvasId, runId } = source;
  const draft = (await service.getSession(analysisId, runId)).draft!;
  const canvas = await store.getCanvas(projectId, canvasId);
  const editor = canvas.nodes.find(n => n.id === 'adapt-editor')!;
  for (const [imageModel, imageProviderId] of [
    ['Custom Model', 'provider-b'], ['test+v2', 'provider-b'], ['image-b', 'x'.repeat(257)],
  ]) {
    const choice = { imageModel, imageProviderId, imageChoiceUpdatedAt: source.imageChoiceUpdatedAt! + 1 };
    editor.data.adaptProduction = { ...editor.data.adaptProduction!, ...choice };
    await store.updateCanvas(projectId, canvasId, { nodes: canvas.nodes });
    assert.equal((await request(analysisId + '/draft', { ...draft, ...choice }, 'PATCH')).status, 400);
    const duplicate = await request(`${analysisId}/runs/${runId}/duplicate`, {});
    assert.equal(duplicate.status, 201);
    const { draft: copy } = await duplicate.json() as { draft: AdaptDraft };
    const edit = await request(analysisId + '/draft', { ...copy, adaptedTitle: 'Edited' }, 'PATCH');
    assert.equal(edit.status, 200);
    const { draft: edited } = await edit.json() as { draft: AdaptDraft };
    assert.equal(edited.imageModel, draft.imageModel);
    assert.equal(edited.imageProviderId, draft.imageProviderId);
    assert.equal(edited.imageChoiceUpdatedAt, draft.imageChoiceUpdatedAt);
    const build = await request('build-workflow', { analysisId, runId: copy.runId, draft: edited });
    assert.equal(build.status, 201);
  }
});

test('duplicating an intact draft tolerates damaged workflow or project metadata', async t => {
  const { service, store, dir } = await fixture(t);
  const { analysis: { id: analysisId } } = await service.analyzeReference({ storyText });
  const source = await service.buildWorkflow({ analysisId, imageModel: 'image-a', imageProviderId: 'provider-a' });
  const runId = source.runId!;
  const draft = (await service.getSession(analysisId, runId)).draft!;
  const project = await store.getProject(source.projectId);
  const workflowFile = path.join(dir, analysisId, 'runs', runId, 'workflow.json');
  const projectFile = path.join(project.rootDir, 'project.json');
  for (const [file, contents] of [[workflowFile, '{'], [projectFile, '{'], [projectFile, '{}']]) {
    const original = await readFile(file);
    await writeFile(file, contents);
    const copy = await service.duplicateRun(analysisId, runId);
    assert.equal(copy.imageModel, draft.imageModel);
    assert.equal(copy.imageProviderId, draft.imageProviderId);
    assert.equal(await readFile(file, 'utf8'), contents);
    await writeFile(file, original);
  }
});

test('concurrent builds fork a bound run and snapshot failures propagate', async t => {
  const { service, store, dir } = await fixture(t);
  const { analysis } = await service.analyzeReference({ storyText });
  const analysisId = analysis.id;
  const draft = await service.draftScript({ analysisId });
  const [a, b] = await Promise.all([1, 2].map(() => service.buildWorkflow({ analysisId, draft })));
  assert.notEqual(a.runId, b.runId);
  assert.equal((await service.getSession(analysisId, a.runId)).workflow?.projectId, a.projectId);
  assert.equal((await service.getSession(analysisId, b.runId)).workflow?.projectId, b.projectId);
  const create = store.createProject.bind(store);
  store.createProject = async input => {
    const result = await create(input);
    await writeFile(path.join(result.project.rootDir, 'sessions', 'adapt'), 'block snapshot directory');
    return result;
  };
  await assert.rejects(service.buildWorkflow({ analysisId, draft }), { code: 'EEXIST' });
  assert.equal((await store.listProjects()).length, 2);
  const retry = await service.duplicateRun(analysisId, a.runId!);
  const workflowFile = path.join(dir, analysisId, 'runs', retry.runId!, 'workflow.json');
  const marker = path.join(workflowFile, 'keep.txt');
  store.createProject = async input => {
    const result = await create(input);
    await mkdir(workflowFile);
    await writeFile(marker, 'existing data');
    return result;
  };
  await assert.rejects(service.buildWorkflow({ analysisId, runId: retry.runId }), {
    code: process.platform === 'win32' ? 'EPERM' : 'EISDIR',
    syscall: 'rename',
    dest: workflowFile,
  });
  assert.equal(await readFile(marker, 'utf8'), 'existing data');
  assert.deepEqual((await store.listProjects()).map(p => p.id).sort(), [a.projectId, b.projectId].sort());
});

test('list caps at 100 while exact reuse can still find an older source', async t => {
  const { dir, service } = await fixture(t);
  const { analysis } = await service.analyzeReference({ storyText });
  await mkdir(path.join(dir, 'adapt-incomplete'));
  for (let i = 1; i <= 100; i++) {
    const id = 'adapt-' + i;
    await writeJsonAtomic(path.join(dir, id, 'analysis.json'), {
      ...analysis, id, sourceFingerprint: 'sample:' + i + '#0-', createdAt: new Date(Date.now() + i * 1000).toISOString(),
    });
  }
  const list = await service.listSessions();
  assert.equal(list.length, 100);
  assert.equal(list[0].analysisId, 'adapt-100');
  assert.equal(list[99].analysisId, 'adapt-1');
  assert.equal(list[99].stage, 'analyzed');
  assert.equal((await service.lookupReuse({ storyText })).match?.analysisId, analysis.id);
});
