import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';
import { PNG } from 'pngjs';
import { resolveMediaBinaries } from '../server/media/ffmpeg.ts';
import { WorkflowExecutor } from '../server/workflows/executor.ts';
import { mediaOwner } from '../server/workflows/media-retry.ts';
import { captureRunInputs, fingerprint } from '../server/workflows/run-review.ts';
import { activeVisualTake, unrestoredImageNumbers } from '../web/src/utils/takeSpecs.ts';
import { mediaAction } from './fixtures/media-actions.ts';
import { createQuotaFixture } from './fixtures/opendesign-quota.ts';

function solid(width: number, height: number, color: number[]) {
  const png = new PNG({ width, height });
  for (let at = 0; at < png.data.length; at += 4) png.data.set(color, at);
  return PNG.sync.write(png);
}

const matching = solid(240, 120, [200, 40, 40, 255]);
const reshaped = solid(120, 120, [200, 40, 40, 255]);
const picture = { x: 60, y: 0, width: 120, height: 120 };

/** Answers are used one after the other. An error is thrown after the order was accepted. */
async function setup(t: TestContext, answers: (Buffer | Buffer[] | Error)[], batchCount = 1) {
  // The quota fixture clears PATH. Keep the FFmpeg selected for the test run.
  const { ffmpeg } = await resolveMediaBinaries();
  assert.ok(ffmpeg);
  const { studio: { store } } = await createQuotaFixture(t, { mediaBatches: true, ffmpegPath: ffmpeg });
  const member = await mediaOwner();
  assert.ok(member?.accountHash);
  const { project, canvas } = await store.createProject({ name: 'expand' });
  const source = await store.saveAssetBuffer(project.id, { filename: 'padded.png', kind: 'image', buffer: solid(240, 120, [20, 60, 220, 255]) });
  const args = [project.id, canvas.id, 'expanded'] as const;
  await store.addNode(project.id, canvas.id, { id: 'expanded', type: 'image', data: {
    label: 'expanded', prompt: 'extend', model: 'fixture', providerId: 'opendesign-account', mode: 'image-to-image', batchCount,
    inputAssets: [source], imageExpand: { source: source.relativePath, picture, crop: { x: 20, y: 0, width: 200, height: 120 } },
  } });
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected provider'); };
  const executor = new WorkflowExecutor(store, {
    checksDispatch: true, generateText: unexpected, generateVideo: unexpected, generateAudio: unexpected,
    async generateImage({ batchItem, beforeDispatch, prompt }) {
      batchItem!.prepare({ accountHash: member.accountHash!, workspaceId: member.workspaceId }, 'fixture');
      await beforeDispatch?.();
      if (!batchItem!.taskId) {
        batchItem!.dispatch('generate', JSON.stringify({ prompt }), []);
        batchItem!.accepted('task-' + answers.length);
      }
      const answer = answers.shift()!;
      if (answer instanceof Error) throw answer;
      const outputs = (Array.isArray(answer) ? answer : [answer]).map(buffer => ({ buffer, mimeType: 'image/png' }));
      return { model: 'fixture', costUsd: 0.25, outputs };
    },
  });
  const read = async () => (await store.getCanvas(project.id, canvas.id)).nodes.find(n => n.id === 'expanded')!.data;
  const width = async (index: number) => {
    const asset = (await read()).takeHistory![index].outputAssets![0];
    return PNG.sync.read(await readFile(await store.resolveAssetAbsolutePath(project.id, asset.relativePath))).width;
  };
  return { store, project, canvas, args, executor, read, width };
}

test('a finished expansion leaves its inputs as they were, so it is reused', async t => {
  const { store, project, canvas, args, executor, read } = await setup(t, [matching]);
  const inputs = async () => {
    const current = await store.getCanvas(project.id, canvas.id);
    return fingerprint(await captureRunInputs(store, await store.getProject(project.id), current, current.nodes[0], undefined));
  };
  const before = await read();
  const planned = await inputs();
  await executor.runNode(...args);
  assert.deepEqual((await read()).imageExpand, before.imageExpand);
  assert.equal(await inputs(), planned);
});

test('each version remembers whether the original is missing', async t => {
  const { args, executor, read, width } = await setup(t, [reshaped, matching]);
  await executor.runNode(...args);
  await executor.runNode(...args);
  const { takeHistory } = await read();
  assert.deepEqual(takeHistory?.map(take => take.originalMissing), [true, undefined]);
  assert.deepEqual([await width(0), await width(1)], [120, 200]);
});

test('the first picture keeps its notice when the second one fails', async t => {
  const { args, executor, read } = await setup(t, [reshaped, new Error('offline')], 2);
  await assert.rejects(executor.runNode(...args));
  assert.deepEqual((await read()).takeHistory?.map(take => take.originalMissing), [true]);
});

test('a recovered order is restored with the frame it was submitted with', async t => {
  const { store, args, executor, read, width } = await setup(t, [new Error('offline'), matching]);
  await assert.rejects(executor.runNode(...args));
  await store.updateNode(...args, { data: { imageExpand: undefined } });
  await executor.runNode(...args);
  assert.equal((await read()).takeHistory?.length, 1);
  assert.equal((await read()).takeHistory?.[0].originalMissing, undefined);
  assert.equal(await width(0), 200);
});

test('only the expanded pictures kept without restoration are marked in a mixed response', async t => {
  const { args, executor, read, store, project } = await setup(t, [[matching, reshaped, matching], [matching, matching]]);
  await executor.runNode(...args);
  const take = (await read()).takeHistory!.at(-1)!;
  assert.equal(take.originalMissing, true);
  assert.deepEqual(take.outputAssets!.map(asset => asset.originalMissing), [undefined, true, undefined]);
  const images = await Promise.all(take.outputAssets!.map(async asset =>
    PNG.sync.read(await readFile(await store.resolveAssetAbsolutePath(project.id, asset.relativePath)))));
  assert.deepEqual(images.map(image => image.width), [200, 120, 200]);
  assert.deepEqual(images.map(image => image.data[(60 * image.width + 100) * 4]), [20, 200, 20]);
  await executor.runNode(...args);
  const next = (await read()).takeHistory!.at(-1)!;
  assert.equal(next.originalMissing, undefined);
  assert.deepEqual(next.outputAssets!.map(asset => asset.originalMissing), [undefined, undefined]);
});

test('a continued batch keeps the notice on the earlier unmodified model output', async t => {
  const { args, executor, read, store } = await setup(t, [reshaped, new Error('offline'), matching], 2);
  await assert.rejects(executor.runNode(...args));
  await executor.runNode(...args, await mediaAction(store, args));
  const take = (await read()).takeHistory!.at(-1)!;
  assert.deepEqual(take.outputAssets!.map(asset => asset.originalMissing), [true, undefined]);
});

for (const legacy of [true, false]) {
  const notice = legacy ? 'keeps a general warning for older results' : 'names both failed images';
  test('resuming a mixed expansion ' + notice, async t => {
    const { args, executor, read, store } = await setup(t, [matching, reshaped, new Error('offline'), reshaped, matching], 4);
    await assert.rejects(executor.runNode(...args), /offline/);
    const history = (await read()).takeHistory!;
    assert.deepEqual(history.map(take => take.originalMissing), [undefined, true]);
    if (legacy) {
      // Earlier releases recorded the failure only on the take.
      for (const take of history) {
        for (const asset of take.outputAssets!) delete asset.originalMissing;
      }
      await store.updateNode(...args, { data: { takeHistory: history, outputAssets: history[1].outputAssets } });
    }
    await executor.runNode(...args, await mediaAction(store, args, 'recover'));
    await executor.runNode(...args, await mediaAction(store, args, 'fill'));
    const resumed = await read();
    const take = activeVisualTake(resumed)!;
    assert.equal(take.originalMissing, true);
    assert.deepEqual(take.outputAssets!.map(asset => asset.originalMissing), [undefined, legacy ? undefined : true, true, undefined]);
    assert.deepEqual(unrestoredImageNumbers(take, resumed.takeHistory), legacy ? [] : [2, 3]);
  });
}
