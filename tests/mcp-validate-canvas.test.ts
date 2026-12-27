import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { TurnGuard } from '../server/agents/turn-guard.ts';
import { validateCanvasWorkflow } from '../server/mcp/canvas-validate.ts';
import { callOpenTvMcpTool, createDefaultMcpDeps } from '../server/mcp/tools.ts';
import { classifyAgentTool } from '../shared/agent-utils.ts';
import { alternativeInputs } from '../shared/alternative-inputs.ts';
import { NodeValidationError } from '../shared/node-validation.ts';
import type { CanvasDocument, ModelDescriptor } from '../shared/types.ts';
import type { VideoGenerationRequest } from '../server/providers/store.ts';
import { makeValidPng, VALID_MP4_BUFFER } from './fixtures/media.ts';

export const validateCanvasTools = {
  opentv_validate_canvas: ['projectId'],
};

function makeCanvas(overrides: Partial<CanvasDocument> = {}): CanvasDocument {
  return {
    id: 'canvas-1',
    projectId: 'proj-1',
    name: 'Episode 1',
    nodes: [],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

if (import.meta.main) describe('opentv_validate_canvas', () => {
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

  it('validates a clean DAG and returns topological execution levels', async () => {
    const canvas = makeCanvas({
      nodes: [
        {
          id: 'n-text',
          type: 'text',
          position: { x: 0, y: 0 },
          data: { nodeType: 'text', label: 'Beat 1', status: 'idle', prompt: 'Rainy rooftop confrontation at night.' },
        },
        {
          id: 'n-img',
          type: 'image',
          position: { x: 300, y: 0 },
          data: { nodeType: 'image', label: 'Keyframe 1', status: 'idle', mode: 'text-to-image' },
        },
        {
          id: 'n-vid',
          type: 'video',
          position: { x: 600, y: 0 },
          data: { nodeType: 'video', label: 'Shot 1', status: 'idle', mode: 'image-to-video', prompt: 'Slow push-in.' },
        },
      ],
      edges: [
        { id: 'e-1', source: 'n-text', target: 'n-img' },
        { id: 'e-2', source: 'n-img', target: 'n-vid', targetHandle: 'first_frame' },
      ],
    });

    const report = await validateCanvasWorkflow({ canvas, locale: 'en-US' });
    assert.equal(report.valid, true);
    assert.equal(report.summary.errorCount, 0);
    assert.equal(report.summary.executableNodes, 3);
    assert.deepEqual(report.executionLevels, [['n-text'], ['n-img'], ['n-vid']]);
  });

  it('detects dependency cycles (excluding downstream nodes), dangling edges, and self-loops', async () => {
    const canvas = makeCanvas({
      nodes: [
        {
          id: 'n-a',
          type: 'text',
          position: { x: 0, y: 0 },
          data: { nodeType: 'text', label: 'A', status: 'idle', prompt: 'Prompt A' },
        },
        {
          id: 'n-b',
          type: 'text',
          position: { x: 200, y: 0 },
          data: { nodeType: 'text', label: 'B', status: 'idle', prompt: 'Prompt B' },
        },
        {
          id: 'n-downstream',
          type: 'text',
          position: { x: 400, y: 0 },
          data: { nodeType: 'text', label: 'Downstream', status: 'idle', prompt: 'Prompt C' },
        },
      ],
      edges: [
        { id: 'e-ab', source: 'n-a', target: 'n-b' },
        { id: 'e-ba', source: 'n-b', target: 'n-a' },
        { id: 'e-bc', source: 'n-b', target: 'n-downstream' },
        { id: 'e-self', source: 'n-a', target: 'n-a' },
        { id: 'e-dangling', source: 'n-a', target: 'n-missing' },
      ],
    });

    const report = await validateCanvasWorkflow({ canvas, locale: 'en-US' });
    assert.equal(report.valid, false);
    const codes = new Set(report.issues.map((item) => item.code));
    assert.equal(codes.has('workflow_cycle'), true);
    assert.equal(codes.has('self_loop_edge'), true);
    assert.equal(codes.has('dangling_edge'), true);
    const cycleIssue = report.issues.find((item) => item.code === 'workflow_cycle');
    assert.deepEqual(cycleIssue?.nodeIds, ['n-a', 'n-b']);
    assert.deepEqual(report.executionLevels, []);
  });

  it('reports catalog load failures as warnings instead of model_not_found and respects modality matching', async () => {
    const canvas = makeCanvas({
      nodes: [
        {
          id: 'n-img',
          type: 'image',
          position: { x: 0, y: 0 },
          data: {
            nodeType: 'image',
            label: 'Image Shot',
            status: 'idle',
            mode: 'text-to-image',
            prompt: 'A neon alley',
            model: 'provider/shared-name',
          },
        },
      ],
    });

    const wrongModalityOnly: ModelDescriptor[] = [
      {
        id: 'provider/shared-name',
        name: 'Shared Name Video',
        displayName: 'Shared Name Video',
        providerId: 'provider',
        providerKind: 'openai-compatible',
        modality: 'video',
        categories: ['video'],
        costTier: 'standard',
        available: true,
      },
    ];

    const wrongModalityReport = await validateCanvasWorkflow({
      canvas,
      locale: 'en-US',
      models: wrongModalityOnly,
    });
    assert.equal(wrongModalityReport.valid, true);
    assert.ok(wrongModalityReport.warnings.some((w) => w.code === 'model_not_found' && w.nodeId === 'n-img'));

    const catalogFailedReport = await validateCanvasWorkflow({
      canvas,
      locale: 'en-US',
      models: [],
      catalogWarnings: [
        {
          providerId: 'provider',
          modality: 'image',
          code: 'media_catalog_failed',
          message: 'Upstream catalog unreachable',
        },
      ],
    });
    assert.equal(catalogFailedReport.valid, true);
    assert.ok(catalogFailedReport.warnings.some((w) => w.code === 'media_catalog_failed'));
    assert.equal(catalogFailedReport.warnings.some((w) => w.code === 'model_not_found'), false);
  });

  it('treats remote template media and old outputs waiting to be regenerated as valid', async (t) => {
    const tmpRoot = await makeTempDir('opentv-validate-tpl-');
    const deps = createDefaultMcpDeps({
      projectsRoot: path.join(tmpRoot, 'projects'),
      configPath: path.join(tmpRoot, 'config.json'),
    });
    deps.skipToolCallTracking = true;
    t.mock.method(deps.providers, 'listModelsWithWarnings', async () => ({ models: [], warnings: [] }));

    // 1. Canvas with remote template media placeholder on an upstream source image node
    const tplProj = await deps.projectStore.createProject({ name: 'Template Media', kind: 'short-drama' });
    const tplImg = await deps.projectStore.addNode(tplProj.project.id, tplProj.canvas.id, {
      type: 'image',
      position: { x: 100, y: 100 },
      data: {
        label: 'Template Keyframe',
        status: 'completed',
        outputAssets: [
          {
            id: 'tpl-ref-1',
            kind: 'image',
            name: 'frame.png',
            relativePath: 'remote/frame-01.png',
            url: 'https://files.tapnow.art/sample/frame-01.png',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      },
    });
    const tplVid = await deps.projectStore.addNode(tplProj.project.id, tplProj.canvas.id, {
      type: 'video',
      position: { x: 400, y: 100 },
      data: {
        label: 'Template Video',
        status: 'idle',
        mode: 'image-to-video',
        prompt: 'Slow pan',
      },
    });
    await deps.projectStore.connectNodes(tplProj.project.id, tplProj.canvas.id, {
      source: tplImg.node.id,
      target: tplVid.node.id,
      targetHandle: 'first_frame',
    });
    const tplRes = await callOpenTvMcpTool(
      'opentv_validate_canvas',
      { projectId: tplProj.project.id, canvasId: tplProj.canvas.id },
      deps,
    );
    assert.equal(tplRes.isError, undefined);
    assert.equal((tplRes.structuredContent as { valid: boolean }).valid, true);

    // 2. Canvas with an executable node whose old output file is missing (will be regenerated)
    const regenProj = await deps.projectStore.createProject({ name: 'Regen Output', kind: 'short-drama' });
    const imgNode = await deps.projectStore.addNode(regenProj.project.id, regenProj.canvas.id, {
      type: 'image',
      position: { x: 100, y: 100 },
      data: {
        label: 'Keyframe To Regenerate',
        status: 'completed',
        mode: 'text-to-image',
        prompt: 'Hero standing in the rain',
        outputAssets: [
          {
            id: 'old-out-1',
            kind: 'image',
            name: 'deleted-old.png',
            relativePath: 'assets/images/deleted-old.png',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      },
    });
    const vidNode = await deps.projectStore.addNode(regenProj.project.id, regenProj.canvas.id, {
      type: 'video',
      position: { x: 400, y: 100 },
      data: {
        label: 'Downstream Video',
        status: 'idle',
        mode: 'image-to-video',
        prompt: 'Zoom in slowly',
      },
    });
    await deps.projectStore.connectNodes(regenProj.project.id, regenProj.canvas.id, {
      source: imgNode.node.id,
      target: vidNode.node.id,
      targetHandle: 'first_frame',
    });

    const regenRes = await callOpenTvMcpTool(
      'opentv_validate_canvas',
      { projectId: regenProj.project.id, canvasId: regenProj.canvas.id },
      deps,
    );
    assert.equal(regenRes.isError, undefined);
    assert.equal((regenRes.structuredContent as { valid: boolean }).valid, true);

    // 3. Running ONLY the downstream video node (outside nodeIds) MUST detect the missing upstream file
    const partialRes = await callOpenTvMcpTool(
      'opentv_validate_canvas',
      { projectId: regenProj.project.id, canvasId: regenProj.canvas.id, nodeIds: [vidNode.node.id] },
      deps,
    );
    assert.equal(partialRes.isError, undefined);
    const partialReport = partialRes.structuredContent as { valid: boolean; issues: Array<{ code: string }> };
    assert.equal(partialReport.valid, false);
    assert.equal(partialReport.issues[0]?.code, 'media_input_missing');
  });

  it('checks planned character sheet batches before generating any images', async t => {
    const root = await makeTempDir('opentv-sheet-');
    const deps = createDefaultMcpDeps({ projectsRoot: path.join(root, 'projects'), configPath: path.join(root, 'config.json') });
    deps.skipToolCallTracking = true;
    const { projectStore: store, providers } = deps;
    const single: ModelDescriptor = {
      id: 'fal:shot', providerId: 'fal', providerKind: 'fal', modality: 'video',
      name: 'Shot', displayName: 'Shot', categories: [], costTier: 'standard', supportedModes: ['reference-to-video'],
    };
    const multi: ModelDescriptor = { ...single, id: 'multi', providerId: 'atlascloud', providerKind: 'atlascloud',
      capabilities: { maxInputImages: 4 } };
    t.mock.method(providers, 'listModelsWithWarnings', async () => ({ models: [single, multi], warnings: [] }));
    t.mock.method(providers, 'resolveModel', async () => ({ model: single, provider: { kind: 'fal', id: 'fal' } }));
    const generate = t.mock.method(providers, 'generateImage', async () => assert.fail('unexpected generation'));
    const { project, canvas } = await store.createProject({ name: 'Sheet' });
    const ids = [project.id, canvas.id] as const;
    const { node: sheet } = await store.addNode(...ids, { type: 'image', data: { mode: 'text-to-image', prompt: 'Hero' } });
    const { node: shot } = await store.addNode(...ids, { type: 'video', data: { mode: 'reference-to-video', prompt: 'Walk' } });
    const entities = [{ id: 'hero', name: 'Hero', kind: 'character' as const, description: '', visualPrompt: '', refNodeId: sheet.id }];
    await store.updateProject(project.id, { entities });
    for (const [locked, wired] of [[true, false], [true, true], [false, true]] as const) {
      for (const batchCount of [1, 2, 4]) {
        for (const model of [single, multi]) {
          sheet.data.batchCount = batchCount;
          shot.data.model = model.id;
          shot.data.providerId = model.providerId;
          await store.updateCanvas(...ids, {
            nodes: [sheet, shot], consistencyLock: { locked, characterIds: ['hero'] },
            edges: wired ? [{ id: 'wire', source: sheet.id, target: shot.id, targetHandle: 'ref_image' }] : [],
          });
          const result = await callOpenTvMcpTool('opentv_validate_canvas', { projectId: project.id, canvasId: canvas.id }, deps);
          const report = result.structuredContent as { valid: boolean; issues: Array<{ code: string; nodeId: string }> };
          const invalid = model === single && batchCount > 1;
          assert.equal(report.valid, !invalid, JSON.stringify({ locked, wired, batchCount, model: model.id, report }));
          if (invalid) {
            assert.equal(report.issues[0].nodeId, shot.id);
            assert.equal(report.issues[0].code, 'video_ref_single_image');
            await assert.rejects(deps.executor.runWorkflow(...ids, { all: true }), { code: 'video_ref_single_image' });
          }
          assert.equal(generate.mock.callCount(), 0);
          assert.equal(alternativeInputs(shot, await store.getCanvas(...ids), undefined, entities).images, batchCount);
        }
      }
    }
  });

  it('checks the resolved OpenDesign reference limit before generating a locked and wired sheet', async t => {
    const root = await makeTempDir('opentv-sheet-limit-');
    const deps = createDefaultMcpDeps({ projectsRoot: path.join(root, 'projects'), configPath: path.join(root, 'config.json') });
    deps.skipToolCallTracking = true;
    const { projectStore: store, providers } = deps;
    const providerId = 'opendesign-account';
    const model: ModelDescriptor = {
      id: 'opendesign:shot', providerId, providerKind: providerId, modality: 'video',
      name: 'Shot', displayName: 'Shot', categories: [], costTier: 'standard', supportedModes: ['reference-to-video'],
      capabilities: { maxInputImages: 2 },
    };
    t.mock.method(providers, 'listModelsWithWarnings', async () => ({ models: [model], warnings: [] }));
    t.mock.method(providers, 'resolveModel', async () => ({ model, provider: { kind: providerId, id: providerId } }));
    let images = 0;
    t.mock.method(providers, 'generateImage', async () => ({
      modelId: 'sheet', providerId, estimatedCostUsd: 0,
      outputs: [{ buffer: makeValidPng(20, 40, ++images), mimeType: 'image/png' }],
    }));
    const video = t.mock.method(providers, 'generateVideo', async (request: VideoGenerationRequest) => {
      assert.equal(request.referenceImages?.length, 2);
      return {
        modelId: model.id, providerId, estimatedCostUsd: 0,
        outputs: [{ buffer: VALID_MP4_BUFFER, mimeType: 'video/mp4' }],
      };
    });
    const { project, canvas } = await store.createProject({ name: 'Sheet limit' });
    const ids = [project.id, canvas.id] as const;
    const { node: sheet } = await store.addNode(...ids, { type: 'image', data: { mode: 'text-to-image', prompt: 'Hero', batchCount: 4 } });
    const { node: shot } = await store.addNode(...ids, { type: 'video', data: {
      mode: 'reference-to-video', prompt: 'Walk', model: model.id, providerId,
    } });
    await store.updateProject(project.id, { entities: [
      { id: 'hero', name: 'Hero', kind: 'character', description: '', visualPrompt: '', refNodeId: sheet.id },
    ] });
    await store.updateCanvas(...ids, {
      consistencyLock: { locked: true, characterIds: ['hero'] },
      edges: [{ id: 'wire', source: sheet.id, target: shot.id, targetHandle: 'ref_image' }],
    });
    const validate = async () => (await callOpenTvMcpTool('opentv_validate_canvas',
      { projectId: project.id, canvasId: canvas.id }, deps)).structuredContent as {
        valid: boolean; issues: Array<{ code: string; nodeId: string }>;
      };
    const report = await validate();
    assert.equal(report.valid, false);
    assert.equal(report.issues[0].nodeId, shot.id);
    assert.equal(report.issues[0].code, 'video_ref_unsupported');
    assert.equal(images, 0);
    await assert.rejects(deps.executor.runWorkflow(...ids, { all: true }), {
      code: 'video_ref_unsupported', message: /Shot 最多支持 2 张输入图片/,
    });
    assert.equal(images, 0);
    assert.equal(video.mock.callCount(), 0);

    sheet.data.batchCount = 2;
    await store.updateCanvas(...ids, { nodes: [sheet, shot] });
    assert.equal((await validate()).valid, true);
    const { job } = await deps.executor.runWorkflow(...ids, { all: true });
    assert.equal(job.status, 'completed', job.error);
    assert.equal(images, 2);
    assert.equal(video.mock.callCount(), 1);
  });

  it('matches the real WorkflowExecutor failure reason on an invalid canvas and rejects empty nodeIds', async (t) => {
    const tmpRoot = await makeTempDir('opentv-validate-parity-');
    const deps = createDefaultMcpDeps({
      projectsRoot: path.join(tmpRoot, 'projects'),
      configPath: path.join(tmpRoot, 'config.json'),
    });
    deps.skipToolCallTracking = true;
    t.mock.method(deps.providers, 'listModelsWithWarnings', async () => ({ models: [], warnings: [] }));

    const { project, canvas } = await deps.projectStore.createProject({ name: 'Parity Check', kind: 'short-drama' });
    const imgNode = await deps.projectStore.addNode(project.id, canvas.id, {
      type: 'image',
      position: { x: 100, y: 100 },
      data: { label: 'Promptless Image', status: 'idle', mode: 'text-to-image' },
    });

    // Empty nodeIds must fail just like parseWorkflowScope in a normal run
    const emptyIdsRes = await callOpenTvMcpTool(
      'opentv_validate_canvas',
      { projectId: project.id, canvasId: canvas.id, nodeIds: [] },
      deps,
    );
    assert.equal(emptyIdsRes.isError, true);

    // Compare real WorkflowExecutor validation error code with opentv_validate_canvas
    let executorErrorCode: string | undefined;
    try {
      await deps.executor.runWorkflow(project.id, canvas.id, { nodeIds: [imgNode.node.id] });
    } catch (error) {
      if (error instanceof NodeValidationError) executorErrorCode = error.code;
    }
    assert.equal(executorErrorCode, 'image_t2i_missing_prompt');

    const validated = await callOpenTvMcpTool(
      'opentv_validate_canvas',
      { projectId: project.id, canvasId: canvas.id, nodeIds: [imgNode.node.id] },
      deps,
    );
    assert.equal(validated.isError, undefined);
    const report = validated.structuredContent as { valid: boolean; issues: Array<{ code: string }> };
    assert.equal(report.valid, false);
    assert.equal(report.issues[0]?.code, executorErrorCode);
  });

  it('never mutates canvas, creates jobs, or invokes generation endpoints, and works in plan mode', async (t) => {
    const tmpRoot = await makeTempDir('opentv-validate-readonly-');
    const deps = createDefaultMcpDeps({
      projectsRoot: path.join(tmpRoot, 'projects'),
      configPath: path.join(tmpRoot, 'config.json'),
    });
    deps.skipToolCallTracking = true;
    t.mock.method(deps.providers, 'listModelsWithWarnings', async () => ({ models: [], warnings: [] }));
    const genText = t.mock.method(deps.providers, 'generateText', async () => {
      throw new Error('generateText must not be called');
    });
    const genImage = t.mock.method(deps.providers, 'generateImage', async () => {
      throw new Error('generateImage must not be called');
    });
    const genVideo = t.mock.method(deps.providers, 'generateVideo', async () => {
      throw new Error('generateVideo must not be called');
    });

    assert.equal(classifyAgentTool('opentv_validate_canvas').readOnly, true);

    const { project, canvas } = await deps.projectStore.createProject({ name: 'Plan Mode Check', kind: 'short-drama' });
    const added = await deps.projectStore.addNode(project.id, canvas.id, {
      type: 'text',
      position: { x: 100, y: 100 },
      data: { label: 'Beat 1', status: 'idle', prompt: 'Opening scene' },
    });
    const revisionBefore = added.canvas.revision!;

    const turn = new TurnGuard({
      projectId: project.id,
      canvasId: canvas.id,
      revision: revisionBefore,
      mode: 'plan',
      selectedNodeIds: [],
      initialNodeIds: [added.node.id],
      requiredProviderIds: {},
    }, 'validate-plan-turn');

    const planResult = await callOpenTvMcpTool(
      'opentv_validate_canvas',
      { projectId: project.id, canvasId: canvas.id },
      { ...deps, turn },
    );
    assert.equal(planResult.isError, undefined);
    assert.equal((planResult.structuredContent as { valid: boolean }).valid, true);

    const canvasAfter = await deps.projectStore.getCanvas(project.id, canvas.id);
    assert.equal(canvasAfter.revision, revisionBefore);
    assert.equal(deps.executor.listJobs(project.id).length, 0);
    assert.equal(genText.mock.callCount(), 0);
    assert.equal(genImage.mock.callCount(), 0);
    assert.equal(genVideo.mock.callCount(), 0);
  });
});
