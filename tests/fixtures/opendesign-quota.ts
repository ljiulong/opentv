import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { createServer as createStudio } from './server.ts';
import { clearOpenDesignCaches } from '../../server/providers/opendesign.ts';
import type { CanvasNode } from '../../shared/types.ts';
import { VALID_MP4_BUFFER, VALID_PNG_BUFFER } from './media.ts';
import { manageOpenDesignFixture } from '../opendesign-fixture.ts';

// A mock AMR gateway with a workspace video quota, shared by the OpenDesign video queue tests.
interface MockVideoAttempt {
  model: string;
  prompt: string;
  workspaceId?: string;
  idempotencyKey?: string;
  status: number;
  taskId?: string;
  images?: Array<{ asset_id: string; role: string }>;
}

interface QuotaFixtureOptions {
  ffmpegPath?: string;
  mediaBatches?: boolean;
  videoQuota?: number;
  missingAssets?: boolean;
  noIdentity?: boolean;
  unpricedDownloadFailure?: boolean;
  /** Additional video models in the catalog, with the Magi-2 capabilities. */
  extraVideoModels?: string[];
  downloadFailureStatus?: 401 | 402 | 429;
  downloadFailureCode?: string;
}

export async function createQuotaFixture(t: TestContext, opts: QuotaFixtureOptions = {}) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'opentv-od-queue-'));
  const runtime = manageOpenDesignFixture(t, home);
  const amr = path.join(home, 'amr');
  await mkdir(amr, { recursive: true });

  let controlKey = 'ctrl-' + randomUUID();
  let runtimeKey = 'rt-' + randomUUID();
  let uploadSeq = 0;
  let taskSeq = 0;

  const state = {
    workspace: 'ws_team',
    videoQuota: opts.videoQuota ?? 1,
    activeVideoTasks: new Set<string>(),
    completedVideoTasks: new Set<string>(),
    /** Optional task gate: while present, active video tasks stay 'running' until resolved. */
    holdVideoCompletion: undefined as Promise<void> | undefined,
    /** Optional per-prompt fault override returning HTTP status + JSON body once or permanently. */
    faultHandler: undefined as
      | ((attempt: {
          prompt: string;
          idempotencyKey?: string;
          workspaceId?: string;
          activeCount: number;
        }) =>
          | Promise<{ status: number; body: unknown; headers?: Record<string, string> } | undefined>
          | { status: number; body: unknown; headers?: Record<string, string> }
          | undefined)
      | undefined,
    /** Optional per-task poll override (e.g. `phase: needs_reconciliation`). */
    pollFailure: undefined as { status: number; body: unknown } | undefined,
    pollHandler: undefined as ((taskId: string) => Record<string, unknown> | undefined) | undefined,
    /** Optional image gate for multi-level tests. */
    holdImageCompletion: undefined as Promise<void> | undefined,
    videoAttempts: [] as MockVideoAttempt[],
    uploadInits: [] as Array<{ idempotencyKey?: string; assetId: string }>,
    uploadPuts: 0,
    uploadCommits: 0,
    requests: [] as { url: string; method: string; body: string; key?: string; workspace?: string; contentType?: string }[],
    imageFault: undefined as { status: number; body: unknown } | undefined,
    imageTasks: 0,
    imagePollUnauthorized: false,
    imageLookups: [] as string[],
    imageFailureCost: undefined as number | undefined,
    imageTerminal: undefined as 'failed' | 'expired' | undefined,
    onImagePoll: undefined as (() => void) | undefined,
    onVideoAccepted: undefined as ((taskId: string, prompt: string) => void) | undefined,
    onImageSubmitted: undefined as (() => void) | undefined,
    logout: async () => {
      await rm(path.join(amr, 'config.json'), { force: true });
      clearOpenDesignCaches();
    },
    switchAccount: async () => {
      controlKey = 'ctrl-' + randomUUID();
      runtimeKey = 'rt-' + randomUUID();
      await writeFile(
        path.join(amr, 'config.json'),
        JSON.stringify({
          profiles: {
            prod: {
              apiUrl,
              linkUrl: apiUrl + '/link',
              controlKey,
              runtimeKey,
              user: { id: 'user-switched', email: 'switched@test.local' },
            },
          },
        }),
      );
      clearOpenDesignCaches();
    },
  };

  let apiUrl = '';
  const upstream = createHttpServer(async (req, res) => {
    const url = req.url || '/';
    const auth = req.headers.authorization;
    const wsHeader =
      typeof req.headers['x-vela-workspace-id'] === 'string'
        ? req.headers['x-vela-workspace-id']
        : undefined;
    const idempotencyKey =
      typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined;

    const json = (body: unknown, status = 200, extraHeaders: Record<string, string> = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...extraHeaders });
      res.end(JSON.stringify(body));
    };

    if (url === '/api/v1/workspaces') {
      if (auth !== `Bearer ${controlKey}`) return json({ error: 'unauthorized' }, 401);
      return json({
        items: [
          {
            workspaceId: state.workspace,
            workspaceName: 'Nexu Studio',
            workspaceType: 'team',
            role: 'owner',
            isDefault: true,
            memberCount: 3,
            lifecycleState: 'active',
            memberStatus: 'active',
          },
        ],
      });
    }

    if (url === '/api/v1/workspaces/' + state.workspace + '/billing/snapshot') {
      if (auth !== `Bearer ${controlKey}`) return json({ error: 'unauthorized' }, 401);
      return json({
        schemaVersion: 1,
        billingMode: 'shared',
        workspaceId: state.workspace,
        billing: { billingState: 'active', planId: 'plus' },
        plan: { tier: 'plus', interval: 'monthly', status: 'active' },
        wallet: { balanceUsd: '371.04' },
      });
    }

    if (url === '/api/v1/media/models?include_audio=true&expand=schema') {
      if (auth !== `Bearer ${controlKey}`) return json({ error: 'unauthorized' }, 401);
      return json({
        models: [
          {
            model: 'magi-2',
            kind: 'video',
            display_name: 'Magi-2',
            enabled: true,
            capabilities: {
              durations: { values: [4, 5, 10], default: 5 },
              resolutions: { values: ['720p', '1080p'], default: '720p' },
              aspect_ratios: ['9:16', '16:9', '1:1'],
              max_input_images: 2,
            },
          },
          ...(opts.extraVideoModels ?? []).map((model) => ({
            model,
            kind: 'video',
            display_name: model,
            enabled: true,
            capabilities: {
              durations: { values: [4, 5, 10], default: 5 },
              resolutions: { values: ['720p', '1080p'], default: '720p' },
              aspect_ratios: ['9:16', '16:9', '1:1'],
              max_input_images: 2,
            },
          })),
          {
            model: 'nano-banana-3',
            kind: 'image',
            display_name: 'Nano Banana 3',
            enabled: true,
          },
        ],
      });
    }

    if (req.method === 'POST' && url === '/api/v1/media/uploads') {
      if (auth !== `Bearer ${controlKey}`) return json({ error: 'unauthorized' }, 401);
      for await (const _chunk of req) { /* drain */ }
      const assetId = `asset_${++uploadSeq}`;
      state.uploadInits.push({ idempotencyKey, assetId });
      return json({ asset_id: assetId, upload_url: `${apiUrl}/upload-blob/${assetId}` });
    }

    if (req.method === 'PUT' && url.startsWith('/upload-blob/')) {
      for await (const _chunk of req) { /* drain */ }
      state.uploadPuts += 1;
      res.writeHead(200);
      res.end();
      return;
    }

    if (req.method === 'POST' && /^\/api\/v1\/media\/uploads\/[^/]+\/commit$/.test(url)) {
      for await (const _chunk of req) { /* drain */ }
      state.uploadCommits += 1;
      return json({ ok: true });
    }

    if (opts.unpricedDownloadFailure) {
      if (url === '/api/v1/media/audio/sound-effects') return json({ task_id: 'sound-1' });
      if (url === '/api/v1/media/audio/tasks/sound-1' || url.startsWith('/api/v1/media/images/tasks/')) {
        return json({ status: 'succeeded', assets: [{ url: `${apiUrl}/unavailable` }] });
      }
      if (url === '/unavailable') return json({ error: 'missing' }, 404);
    }
    if (opts.missingAssets && url === '/api/v1/media/audio/sound-effects') return json({ task_id: 'sound-1' });
    if (opts.missingAssets && url === '/api/v1/media/audio/tasks/sound-1') return json({ status: 'succeeded', actual_cost_usd: 0.03 });
    if (req.method === 'POST' && url === '/api/v1/media/images/generations') {
      if (auth !== `Bearer ${controlKey}`) return json({ error: 'unauthorized' }, 401);
      let body = '';
      for await (const chunk of req) body += chunk;
      state.requests.push({ url, method: req.method, body, key: idempotencyKey, workspace: wsHeader, contentType: req.headers['content-type'] });
      if (state.imageFault) return json(state.imageFault.body, state.imageFault.status);
      const id = `img-${++state.imageTasks}`;
      state.onImageSubmitted?.();
      return json({ task_id: id });
    }

    if (req.method === 'GET' && /^\/api\/v1\/media\/images\/tasks\/[^/]+$/.test(url)) {
      state.imageLookups.push(url.split('/').at(-1)!);
      state.onImagePoll?.();
      if (state.imageTerminal) return json({ status: state.imageTerminal, actual_cost_usd: state.imageFailureCost });
      if (state.imagePollUnauthorized) return json({}, 401);
      if (state.holdImageCompletion) {
        return json({ status: 'running' });
      }
      return json({
        status: 'succeeded',
        actual_cost_usd: 0.02,
        assets: opts.missingAssets ? [] : [{ url: `${apiUrl}/image-content.png` }],
      });
    }

    if (req.method === 'GET' && url === '/image-content.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(VALID_PNG_BUFFER);
      return;
    }

    if (req.method === 'POST' && url === '/api/v1/media/videos/tasks') {
      if (auth !== `Bearer ${controlKey}`) return json({ error: 'unauthorized' }, 401);
      let raw = '';
      for await (const chunk of req) raw += chunk;
      state.requests.push({ method: req.method, url, body: raw, key: idempotencyKey, workspace: wsHeader, contentType: req.headers['content-type'] });
      const body = JSON.parse(raw) as {
        model?: string;
        prompt?: string;
        images?: Array<{ asset_id: string; role: string }>;
      };
      const prompt = String(body.prompt ?? '');

      const customFault = await state.faultHandler?.({
        prompt,
        idempotencyKey,
        workspaceId: wsHeader,
        activeCount: state.activeVideoTasks.size,
      });
      if (customFault) {
        state.videoAttempts.push({
          model: String(body.model ?? ''),
          prompt,
          workspaceId: wsHeader,
          idempotencyKey,
          status: customFault.status,
          images: body.images,
        });
        if (customFault.status === 0) return res.destroy();
        if (customFault.body === undefined) {
          res.writeHead(customFault.status);
          return res.end('not-json');
        }
        return json(customFault.body, customFault.status, customFault.headers);
      }

      if (state.activeVideoTasks.size >= state.videoQuota) {
        state.videoAttempts.push({
          model: String(body.model ?? ''),
          prompt,
          workspaceId: wsHeader,
          idempotencyKey,
          status: 429,
          images: body.images,
        });
        return json({ error: 'video_concurrency_limit_exceeded' }, 429);
      }

      const taskId = `vwt_${++taskSeq}`;
      state.activeVideoTasks.add(taskId);
      state.videoAttempts.push({
        model: String(body.model ?? ''),
        prompt,
        workspaceId: wsHeader,
        idempotencyKey,
        status: 200,
        taskId,
        images: body.images,
      });
      state.onVideoAccepted?.(taskId, prompt);
      return json({ task_id: taskId });
    }

    const pollMatch = /^\/api\/v1\/media\/videos\/tasks\/([^/]+)$/.exec(url);
    if (req.method === 'GET' && pollMatch) {
      const taskId = decodeURIComponent(pollMatch[1]);
      if (state.pollFailure) return json(state.pollFailure.body, state.pollFailure.status);
      const override = state.pollHandler?.(taskId);
      if (override) return json(override);
      if (state.holdVideoCompletion && !state.completedVideoTasks.has(taskId)) {
        return json({ status: 'running' });
      }
      state.activeVideoTasks.delete(taskId);
      state.completedVideoTasks.add(taskId);
      if (opts.unpricedDownloadFailure) return json({ status: 'succeeded' });
      return json({ status: 'succeeded', actual_cost_usd: 0.24 });
    }

    if (req.method === 'GET' && /^\/api\/v1\/media\/videos\/tasks\/[^/]+\/content$/.test(url)) {
      if (opts.unpricedDownloadFailure) return json({ error: 'missing' }, 404);
      if (opts.downloadFailureStatus) return json({ error: opts.downloadFailureCode ?? 'download_failed' }, opts.downloadFailureStatus);
      res.writeHead(200, { 'Content-Type': 'video/mp4' });
      res.end(VALID_MP4_BUFFER);
      return;
    }

    return json({ error: 'not_found' }, 404);
  });

  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  runtime.trackUpstream(upstream);
  const addr = upstream.address();
  assert.ok(addr && typeof addr !== 'string');
  apiUrl = `http://127.0.0.1:${addr.port}`;

  await writeFile(
    path.join(amr, 'config.json'),
    JSON.stringify({
      profiles: {
        prod: {
          apiUrl,
          linkUrl: apiUrl + '/link',
          controlKey,
          runtimeKey,
          user: opts.noIdentity ? undefined : { id: 'user-a', email: 'creator@test.local' },
        },
      },
    }),
  );

  const enabled = opts.mediaBatches ?? runtime.mediaBatches;
  runtime.setEnvironment({
    ...(enabled && { OPENTV_MEDIA_BATCHES: '1' }),
    HOME: home,
    TEMP: home,
    TMP: home,
    ...(opts.ffmpegPath && { FFMPEG_PATH: opts.ffmpegPath }),
    PATH: '',
    AMR_HOME: amr,
    OPENTV_VELA_BIN: path.join(home, 'missing-vela'),
    OPENTV_PROJECTS_DIR: path.join(home, 'projects'),
  });
  clearOpenDesignCaches();

  const studio = await createStudio({
    projectsDir: path.join(home, 'projects'),
    configPath: path.join(home, 'config.json'),
    enableWatcher: false,
  });
  runtime.trackStudio(studio);
  assert.equal(studio.store.mediaBatches, enabled);
  await studio.providers.getAccountStatus(true);

  const createVideoNode = (
    id: string,
    label: string,
    prompt: string,
    extraData: Partial<CanvasNode['data']> = {},
  ): CanvasNode => ({
    id,
    type: 'video',
    position: { x: 0, y: 0 },
    data: {
      label,
      nodeType: 'video',
      status: 'idle',
      mode: 'text-to-video',
      model: 'opendesign:magi-2',
      providerId: 'opendesign-account',
      prompt,
      aspectRatio: '9:16',
      resolution: '1080p',
      durationSec: 5,
      ...extraData,
    },
  });

  return { studio, state, apiUrl, createVideoNode };
}

