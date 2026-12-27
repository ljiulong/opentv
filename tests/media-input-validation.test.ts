// Run the local thumbnail API cases in the cross-platform media suite.
import './media-thumbnail-cases.ts';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, it, type TestContext } from 'node:test';
import { createServer } from './fixtures/server.ts';
import { callOpenTvMcpTool } from '../server/mcp/tools.ts';
import { convertRemakePortrait, probeMedia, probeRemakeInput, remakeFormats, resolveMediaBinaries, stillImageDemuxer, videoEncoderArgs } from '../server/media/ffmpeg.ts';
import { validateMediaFile, validateProviderMediaInput } from '../server/media/validate-media.ts';
import {
  clearAtlasCloudCaches,
  generateAtlasImage,
  generateAtlasVideo,
} from '../server/providers/atlascloud.ts';
import { generateCompatibleImage } from '../server/providers/compatible.ts';
import { NodeValidationError } from '../server/workflows/executor.ts';
import {
  collectCanvasMediaRefs,
  mediaHealthKey,
  validateCanvasNodeInputs,
  validateCanvasNodeMediaHealth,
  validateCanvasWorkflowInputs,
  type MediaHealthMap,
} from '../shared/node-validation.ts';
import type { CanvasDocument, CanvasNode } from '../shared/types.ts';
import { makeValidJpeg, makeValidPng, VALID_MP3_BUFFER, VALID_MP4_BUFFER, VALID_WAV_BUFFER } from './fixtures/media.ts';

const execFileAsync = promisify(execFile);

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function decodeDataUrlSha256(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const match = /^data:[^;]+;base64,(.*)$/is.exec(value);
  if (!match) return undefined;
  return sha256(Buffer.from(match[1], 'base64'));
}

async function remuxMp3Fixture(
  ffmpeg: string,
  dir: string,
  name: string,
  options: { loops?: number; unindexed?: boolean; stripId3?: boolean } = {},
): Promise<string> {
  const basePath = path.join(dir, 'valid-base.mp3');
  await writeFile(basePath, VALID_MP3_BUFFER);
  const outputPath = path.join(dir, name);
  const args = [
    '-y', '-stream_loop', String(options.loops ?? 38), '-i', basePath,
    '-map_metadata', '-1', '-c', 'copy',
  ];
  if (options.unindexed) args.push('-write_xing', '0');
  if (options.stripId3) args.push('-id3v2_version', '0');
  args.push(outputPath);
  await execFileAsync(ffmpeg, args);
  return outputPath;
}

async function createRealMediaFixtures(dir: string) {
  const { ffmpeg } = await resolveMediaBinaries();
  assert.ok(ffmpeg, 'ffmpeg binary must be available for media validation tests');

  const pngPath = path.join(dir, 'grid.png');
  const mp4Path = path.join(dir, 'ball-video.mp4');
  const mp3Path = path.join(dir, 'TV98-PR112.mp3');

  await execFileAsync(ffmpeg, [
    '-y', '-f', 'lavfi', '-i', 'color=c=#224466:s=64x64:d=0.1', '-frames:v', '1', pngPath,
  ]);
  await execFileAsync(ffmpeg, [
    '-y', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:d=4:r=24',
    ...(await videoEncoderArgs(ffmpeg, 160, 90, 24)),
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4Path,
  ]);
  await writeFile(mp3Path, VALID_MP3_BUFFER);

  const pngBytes = await readFile(pngPath);
  const mp4Bytes = await readFile(mp4Path);
  const mp3Bytes = await readFile(mp3Path);

  return {
    pngPath,
    mp4Path,
    mp3Path,
    pngBytes,
    mp4Bytes,
    mp3Bytes,
    pngSha: sha256(pngBytes),
    mp4Sha: sha256(mp4Bytes),
    mp3Sha: sha256(mp3Bytes),
  };
}

describe('OPEND-7239: media input preflight blocks empty and corrupt files before outbound model calls', () => {
  it('blocks empty, corrupt and half-truncated faststart inputs for upscale and lipsync across HTTP and MCP, and resumes after restore', async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-7239-'));
    const fixtureDir = path.join(root, 'fixtures');
    await mkdir(fixtureDir, { recursive: true });

    const fixtures = await createRealMediaFixtures(fixtureDir);
    const broken16 = Buffer.from('0123456789abcdef', 'utf8');

    const capturedPosts: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockAtlas = createHttpServer(async (req, res) => {
      const url = req.url ?? '/';
      if (req.method === 'GET' && url === '/api/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          data: [
            { model: 'atlascloud/image-upscaler', type: 'image' },
            { model: 'atlascloud/video-upscaler', type: 'video' },
            { model: 'veed/lipsync', type: 'video', categories: ['LIPSYNC'] },
          ],
        }));
        return;
      }
      if (req.method === 'POST') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        capturedPosts.push({ url, body });
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'QA_LOCAL_STOP' }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockAtlas.listen(0, '127.0.0.1', resolve));
    const atlasAddr = mockAtlas.address();
    assert.ok(atlasAddr && typeof atlasAddr === 'object');
    const atlasBaseUrl = `http://127.0.0.1:${atlasAddr.port}`;

    const handle = await createServer({
      projectsDir: path.join(root, 'projects'),
      configPath: path.join(root, 'config.json'),
      templatesPath: path.join(root, 'templates.json'),
      enableWatcher: false,
    });

    t.after(async () => {
      clearAtlasCloudCaches();
      await handle.close();
      await new Promise<void>((resolve) => mockAtlas.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    });

    await handle.providers.upsertProvider({ id: 'opendesign-account', enabled: false });
    await handle.providers.upsertProvider({
      id: 'atlascloud',
      enabled: true,
      baseUrl: atlasBaseUrl,
      apiKey: 'local-qa-key',
    });

    const { project, canvas } = await handle.store.createProject({ name: 'OPEND-7239 Matrix' });
    const imgAsset = await handle.store.saveAssetBuffer(project.id, {
      filename: 'grid.png',
      buffer: fixtures.pngBytes,
      kind: 'image',
      category: 'image',
    });
    const vidAsset = await handle.store.saveAssetBuffer(project.id, {
      filename: 'ball-video.mp4',
      buffer: fixtures.mp4Bytes,
      kind: 'video',
      category: 'video',
    });
    const audAsset = await handle.store.saveAssetBuffer(project.id, {
      filename: 'TV98-PR112.mp3',
      buffer: fixtures.mp3Bytes,
      kind: 'audio',
      category: 'audio',
      role: 'voiceover',
    });

    const imgDiskPath = await handle.store.resolveAssetAbsolutePath(project.id, imgAsset.relativePath);
    const vidDiskPath = await handle.store.resolveAssetAbsolutePath(project.id, vidAsset.relativePath);
    const audDiskPath = await handle.store.resolveAssetAbsolutePath(project.id, audAsset.relativePath);

    const nodes: CanvasNode[] = [
      {
        id: 'src-img',
        type: 'image',
        position: { x: 0, y: 0 },
        data: { label: 'grid.png', nodeType: 'image', status: 'completed', outputAssets: [imgAsset] },
      },
      {
        id: 'src-vid',
        type: 'video',
        position: { x: 0, y: 200 },
        data: { label: 'ball-video.mp4', nodeType: 'video', status: 'completed', outputAssets: [vidAsset] },
      },
      {
        id: 'src-aud',
        type: 'audio',
        position: { x: 0, y: 400 },
        data: { label: 'TV98-PR112.mp3', nodeType: 'audio', status: 'completed', outputAssets: [audAsset] },
      },
      {
        id: 'tv49-img-upscale',
        type: 'image',
        position: { x: 320, y: 0 },
        data: {
          label: '图片放大',
          nodeType: 'image',
          status: 'idle',
          mode: 'upscale',
          model: 'atlascloud/image-upscaler',
          providerId: 'atlascloud',
          outscale: 2,
        },
      },
      {
        id: 'tv55-vid-upscale',
        type: 'video',
        position: { x: 320, y: 200 },
        data: {
          label: '视频放大',
          nodeType: 'video',
          status: 'idle',
          mode: 'upscale',
          model: 'atlascloud/video-upscaler',
          providerId: 'atlascloud',
          resolution: '1080p',
        },
      },
      {
        id: 'tv56-lipsync',
        type: 'video',
        position: { x: 320, y: 400 },
        data: {
          label: 'VEED 唇形同步',
          nodeType: 'video',
          status: 'idle',
          mode: 'lipsync',
          model: 'veed/lipsync',
          providerId: 'atlascloud',
        },
      },
    ];

    const edges = [
      { id: 'e-img-up', source: 'src-img', target: 'tv49-img-upscale' },
      { id: 'e-vid-up', source: 'src-vid', target: 'tv55-vid-upscale' },
      { id: 'e-vid-lip', source: 'src-vid', target: 'tv56-lipsync', targetHandle: 'video' },
      { id: 'e-aud-lip', source: 'src-aud', target: 'tv56-lipsync', targetHandle: 'audio' },
    ];

    await handle.store.updateCanvas(project.id, canvas.id, { nodes, edges });

    const mcpDeps = {
      projectStore: handle.store,
      providers: handle.providers,
      executor: handle.executor,
      templateStore: handle.templateStore,
      transport: 'http' as const,
    };

    const scenarios = [
      {
        id: 'TV49-0',
        nodeId: 'tv49-img-upscale',
        diskPath: imgDiskPath,
        validBytes: fixtures.pngBytes,
        expectedFileHint: 'grid.png',
        field: 'image',
        expectedSha: fixtures.pngSha,
      },
      {
        id: 'TV55-1',
        nodeId: 'tv55-vid-upscale',
        diskPath: vidDiskPath,
        validBytes: fixtures.mp4Bytes,
        expectedFileHint: 'ball-video.mp4',
        field: 'video',
        expectedSha: fixtures.mp4Sha,
      },
      {
        id: 'TV56-1',
        nodeId: 'tv56-lipsync',
        diskPath: vidDiskPath,
        validBytes: fixtures.mp4Bytes,
        expectedFileHint: 'ball-video.mp4',
        field: 'video_url',
        expectedSha: fixtures.mp4Sha,
      },
      {
        id: 'TV56-2',
        nodeId: 'tv56-lipsync',
        diskPath: audDiskPath,
        validBytes: fixtures.mp3Bytes,
        expectedFileHint: 'TV98-PR112.mp3',
        field: 'audio_url',
        expectedSha: fixtures.mp3Sha,
      },
    ] as const;

    for (const sc of scenarios) {
      // 1. 0-byte empty file -> blocked across HTTP runNode, HTTP runWorkflow, MCP runNode, MCP runWorkflow
      await writeFile(sc.diskPath, Buffer.alloc(0));
      const beforeEmpty = capturedPosts.length;

      const emptyHttp = await handle.app.request(
        `/api/projects/${project.id}/canvases/${canvas.id}/nodes/${sc.nodeId}/run?wait=1`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      );
      assert.equal(emptyHttp.status, 400, `${sc.id} 0-byte HTTP runNode must return 400`);
      const emptyHttpBody = (await emptyHttp.json()) as { code?: string; reason?: string; error?: string };
      assert.equal(emptyHttpBody.code, 'node_validation_error', `${sc.id} 0-byte code`);
      assert.equal(emptyHttpBody.reason, 'media_input_empty', `${sc.id} 0-byte reason`);
      assert.ok(emptyHttpBody.error?.includes(sc.expectedFileHint), `${sc.id} 0-byte error must name ${sc.expectedFileHint}, got: ${emptyHttpBody.error}`);

      const emptyWf = await handle.app.request(
        `/api/projects/${project.id}/canvases/${canvas.id}/run?wait=1`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nodeIds: [sc.nodeId] }) },
      );
      assert.equal(emptyWf.status, 400, `${sc.id} 0-byte HTTP runWorkflow must return 400`);

      const emptyMcp = await callOpenTvMcpTool('opentv_run_node', {
        projectId: project.id,
        canvasId: canvas.id,
        nodeId: sc.nodeId,
      }, mcpDeps);
      assert.equal(emptyMcp.isError, true, `${sc.id} 0-byte MCP must fail`);
      assert.equal(emptyMcp.structuredContent?.code, 'node_validation_error');
      assert.equal(emptyMcp.structuredContent?.reason, 'media_input_empty');

      assert.equal(capturedPosts.length, beforeEmpty, `${sc.id} 0-byte must produce 0 outbound POSTs`);

      // 2. 16-byte corrupt content -> blocked with 0 outbound POSTs
      await writeFile(sc.diskPath, broken16);
      const beforeCorrupt = capturedPosts.length;

      const corruptHttp = await handle.app.request(
        `/api/projects/${project.id}/canvases/${canvas.id}/nodes/${sc.nodeId}/run?wait=1`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      );
      assert.equal(corruptHttp.status, 400, `${sc.id} 16-byte HTTP runNode must return 400`);
      const corruptHttpBody = (await corruptHttp.json()) as { code?: string; reason?: string; error?: string };
      assert.equal(corruptHttpBody.code, 'node_validation_error', `${sc.id} 16-byte code`);
      assert.equal(corruptHttpBody.reason, 'media_input_corrupt', `${sc.id} 16-byte reason`);
      assert.ok(corruptHttpBody.error?.includes(sc.expectedFileHint), `${sc.id} 16-byte error must name ${sc.expectedFileHint}, got: ${corruptHttpBody.error}`);

      const corruptMcp = await callOpenTvMcpTool('opentv_run_workflow', {
        projectId: project.id,
        canvasId: canvas.id,
        nodeIds: [sc.nodeId],
      }, mcpDeps);
      assert.equal(corruptMcp.isError, true, `${sc.id} 16-byte MCP workflow must fail`);
      assert.equal(corruptMcp.structuredContent?.reason, 'media_input_corrupt');

      assert.equal(capturedPosts.length, beforeCorrupt, `${sc.id} 16-byte must produce 0 outbound POSTs`);

      if (sc.diskPath === vidDiskPath) {
        const base = `/api/projects/${project.id}/canvases/${canvas.id}`;
        const half = fixtures.mp4Bytes.subarray(0, Math.floor(fixtures.mp4Bytes.length / 2));
        assert.ok(half.indexOf('moov') > 0 && half.indexOf('mdat') > half.indexOf('moov'));
        await writeFile(vidDiskPath, half);
        const health = await handle.app.request(`${base}/media-health`);
        const { mediaHealth } = await health.json() as { mediaHealth: MediaHealthMap };
        assert.equal(mediaHealth[mediaHealthKey('video', vidAsset.relativePath)]?.reason, 'corrupt');
        const response = await handle.app.request(`${base}/nodes/${sc.nodeId}/run?wait=1`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        assert.equal(response.status, 400);
        const problem = await response.json() as { reason: string; error: string };
        assert.equal(problem.reason, 'media_input_corrupt');
        assert.ok(problem.error.includes(sc.expectedFileHint));
        await assert.rejects(validateProviderMediaInput(half, 'video'),
          (error) => error instanceof NodeValidationError && error.code === 'media_input_corrupt');
        assert.equal(capturedPosts.length, beforeCorrupt, `${sc.id} half MP4 must produce 0 outbound POSTs`);
      }

      // 3. Removed file -> blocked with 0 outbound POSTs
      await unlink(sc.diskPath);
      const beforeMissing = capturedPosts.length;
      const missingHttp = await handle.app.request(
        `/api/projects/${project.id}/canvases/${canvas.id}/nodes/${sc.nodeId}/run?wait=1`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      );
      assert.equal(missingHttp.status, 400, `${sc.id} missing file must return 400`);
      const missingHttpBody = (await missingHttp.json()) as { code?: string; reason?: string; error?: string };
      assert.equal(missingHttpBody.code, 'node_validation_error', `${sc.id} missing file code`);
      assert.equal(missingHttpBody.reason, 'media_input_missing', `${sc.id} missing file reason`);
      assert.ok(missingHttpBody.error?.includes(sc.expectedFileHint), `${sc.id} missing file error must name ${sc.expectedFileHint}, got: ${missingHttpBody.error}`);
      await assert.rejects(
        handle.executor.runNode(project.id, canvas.id, sc.nodeId),
        (err) =>
          err instanceof NodeValidationError &&
          err.code === 'media_input_missing' &&
          err.message.includes(sc.expectedFileHint),
        `${sc.id} missing file must reject with media_input_missing naming ${sc.expectedFileHint}`,
      );
      assert.equal(capturedPosts.length, beforeMissing, `${sc.id} missing file must produce 0 outbound POSTs`);

      // 4. Restore valid file -> passes preflight and submits valid payload SHA-256 to local mock
      await writeFile(sc.diskPath, sc.validBytes);
      const beforeRestore = capturedPosts.length;
      const restoredHttp = await handle.app.request(
        `/api/projects/${project.id}/canvases/${canvas.id}/nodes/${sc.nodeId}/run?wait=1`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      );
      assert.equal(restoredHttp.status, 500, `${sc.id} restored file should reach mock QA_LOCAL_STOP`);
      assert.equal(capturedPosts.length, beforeRestore + 1, `${sc.id} restored file must submit 1 outbound POST`);
      const lastPost = capturedPosts.at(-1)!;
      assert.equal(
        decodeDataUrlSha256(lastPost.body[sc.field]),
        sc.expectedSha,
        `${sc.id} restored payload ${sc.field} SHA-256 must match valid asset`,
      );
    }
  });

  it('checks every ISO box, including large, final, and out-of-header boxes without FFmpeg', async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-7239-boxes-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'boxes.mov');
    const check = async (data: Buffer, expected: boolean) => {
      await writeFile(file, data);
      const result = await validateMediaFile(file, 'video', { binaries: {} });
      assert.equal(result.ok, expected, JSON.stringify(result));
      if (!expected) assert.equal(result.reason, 'corrupt');
    };
    const large = Buffer.alloc(16);
    large.writeUInt32BE(1);
    large.write('free', 4);
    large.writeBigUInt64BE(16n, 8);
    const padding = Buffer.alloc(72 * 1024);
    padding.writeUInt32BE(padding.length);
    padding.write('free', 4);
    const prefix = Buffer.concat([VALID_MP4_BUFFER, padding]);
    await check(Buffer.concat([prefix, large]), true);
    await check(Buffer.concat([prefix, large.subarray(0, 12)]), false);
    for (const length of [8n, 17n, 2n ** 53n + 1n]) {
      large.writeBigUInt64BE(length, 8);
      await check(Buffer.concat([prefix, large]), false);
    }
    await check(Buffer.concat([prefix, Buffer.from('0000000066726565aa', 'hex')]), true);
    await check(Buffer.concat([prefix, Buffer.from('000000106d6f6f76', 'hex')]), false);
    await check(prefix.subarray(0, -1), false);
    await check(VALID_MP4_BUFFER.subarray(0, -1), false);
  });

  async function setupMediaTest(t: TestContext) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-7239-tail-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const { ffmpeg, ffprobe } = await resolveMediaBinaries();
    assert.ok(ffmpeg);
    return { dir, ffmpeg, ffprobe };
  }

  it('rejects late damage even when the first frame and the container lengths look valid', async (t) => {
    const { dir, ffmpeg } = await setupMediaTest(t);
    const { mp4Path, mp4Bytes } = await createRealMediaFixtures(dir);
    const mdat = mp4Bytes.indexOf('mdat') - 4;
    assert.ok(mdat > 0 && mdat + mp4Bytes.readUInt32BE(mdat) === mp4Bytes.length);
    const half = mp4Bytes.subarray(0, Math.floor(mp4Bytes.length / 2));
    await writeFile(mp4Path, half);
    await execFileAsync(ffmpeg, ['-i', mp4Path, '-frames:v', '1', '-abort_on', 'empty_output', '-f', 'null', '-']);
    for (const binaries of [undefined, {}, { ffmpeg }]) {
      assert.equal((await validateMediaFile(mp4Path, 'video', { binaries })).reason, 'corrupt');
    }
    mp4Bytes.writeUInt32BE(0, mdat);
    await writeFile(mp4Path, mp4Bytes);
    assert.equal((await validateMediaFile(mp4Path, 'video')).ok, true);
    await writeFile(mp4Path, half);
    assert.equal((await validateMediaFile(mp4Path, 'video')).reason, 'corrupt');
    mp4Bytes.fill(0xff, Math.floor(mp4Bytes.length * 0.6), Math.floor(mp4Bytes.length * 0.8));
    await writeFile(mp4Path, mp4Bytes);
    assert.equal((await validateMediaFile(mp4Path, 'video')).reason, 'corrupt');
  });

  it('checks declared samples and final pages when EOF lands on an intact packet', async (t) => {
    const { dir, ffmpeg, ffprobe } = await setupMediaTest(t);
    assert.ok(ffprobe);
    const { mp4Path, mp4Bytes } = await createRealMediaFixtures(dir);
    mp4Bytes.writeUInt32BE(0, mp4Bytes.indexOf('mdat') - 4);
    await writeFile(mp4Path, mp4Bytes);
    for (const ext of ['mp4', 'flac', 'ogg']) {
      const file = ext === 'mp4' ? mp4Path : path.join(dir, `voice.${ext}`);
      const kind = ext === 'mp4' ? 'video' : 'audio';
      if (kind === 'audio') {
        await execFileAsync(ffmpeg, [
          '-f', 'lavfi', '-i', 'sine=duration=4',
          ...(ext === 'ogg' ? ['-c:a', 'opus', '-strict', '-2'] : ['-c:a', 'flac']),
          file,
        ]);
      }
      const { stdout } = await execFileAsync(ffprobe, ['-v', 'error', '-show_entries', 'packet=pos', '-of', 'json', file]);
      const { packets } = JSON.parse(stdout) as { packets: Array<{ pos: string }> };
      const cut = Number(packets[Math.floor(packets.length / 2)]!.pos);
      const bytes = await readFile(file);
      assert.ok(cut > 0 && cut < bytes.length);
      assert.equal((await validateMediaFile(file, kind)).ok, true, ext);
      await writeFile(file, bytes.subarray(0, cut));
      assert.equal((await validateMediaFile(file, kind)).reason, 'corrupt', ext);
      if (ext === 'mp4') {
        for (const binaries of [{}, { ffmpeg }]) {
          assert.equal((await validateMediaFile(file, kind, { binaries })).reason, 'corrupt');
        }
        bytes.writeUInt32BE(cut - bytes.indexOf('mdat') + 4, bytes.indexOf('mdat') - 4);
        await writeFile(file, bytes.subarray(0, cut));
        assert.equal((await validateMediaFile(file, kind)).reason, 'corrupt');
      }
    }
  });

  it('preserves closely spaced VFR presentation timestamps during decode', async (t) => {
    const { dir, ffmpeg } = await setupMediaTest(t);
    const file = path.join(dir, 'variable.mp4');
    await execFileAsync(ffmpeg, [
      '-f', 'lavfi', '-i', 'testsrc2=s=160x90:d=4:r=30',
      '-vf', 'settb=1/1000,setpts=PTS+if(eq(N\\,15)\\,23\\,0)', '-enc_time_base:v', '1/1000',
      '-fps_mode', 'passthrough', ...(await videoEncoderArgs(ffmpeg, 160, 90, 30)), file,
    ]);
    assert.equal((await validateMediaFile(file, 'video')).ok, true);
  });

  it('counts all samples in complete 16 kHz FLAC audio', async (t) => {
    const { dir, ffmpeg } = await setupMediaTest(t);
    const file = path.join(dir, 'speech.flac');
    await execFileAsync(ffmpeg, ['-f', 'lavfi', '-i', 'sine=sample_rate=16000:duration=2.8', '-frame_size', '1024', file]);
    assert.equal((await validateMediaFile(file, 'audio')).ok, true);
  });

  it('counts rear-channel FLAC samples without requiring a mono downmix', async (t) => {
    const { dir, ffmpeg, ffprobe } = await setupMediaTest(t);
    assert.ok(ffprobe);
    const file = path.join(dir, 'rear.flac');
    await execFileAsync(ffmpeg, ['-f', 'lavfi', '-i', 'anullsrc=cl=BL+BR:r=48000:d=0.5', file]);
    assert.equal((await validateMediaFile(file, 'audio')).ok, true);
    const { stdout } = await execFileAsync(ffprobe, ['-v', 'error', '-show_entries', 'packet=pos', '-of', 'json', file]);
    const { packets } = JSON.parse(stdout) as { packets: Array<{ pos: string }> };
    const startOfLastFrame = Number(packets.at(-1)?.pos);
    const bytes = await readFile(file);
    assert.ok(startOfLastFrame > 0 && startOfLastFrame < bytes.length);
    await writeFile(file, bytes.subarray(0, startOfLastFrame));
    assert.equal((await validateMediaFile(file, 'audio')).reason, 'corrupt');
  });

  it('recognizes JPEG-LS stuffed bits while still requiring the outer EOI', async (t) => {
    const { dir, ffmpeg } = await setupMediaTest(t);
    const file = path.join(dir, 'lossless.jpg');
    await execFileAsync(ffmpeg, ['-f', 'lavfi', '-i', 'testsrc2=s=160x90', '-c:v', 'jpegls', '-frames:v', '1', file]);
    assert.equal((await validateMediaFile(file, 'image')).ok, true);
    const bytes = await readFile(file);
    assert.equal(bytes.readUInt16BE(bytes.length - 2), 0xffd9);
    await writeFile(file, bytes.subarray(0, -2));
    assert.equal((await validateMediaFile(file, 'image')).reason, 'corrupt');
  });

  it('reads the MP3 length after ID3 metadata larger than the header window', async (t) => {
    const { dir, ffmpeg } = await setupMediaTest(t);
    const file = path.join(dir, 'cover.mp3');
    const source = await remuxMp3Fixture(ffmpeg, dir, 'source-indexed.mp3', { stripId3: true });
    const bytes = Buffer.concat([Buffer.from('49443304000000040000', 'hex'), Buffer.alloc(65536), await readFile(source)]);
    await writeFile(file, bytes);
    assert.equal((await validateMediaFile(file, 'audio')).ok, true);
    await writeFile(file, bytes.subarray(0, -1500));
    assert.equal((await validateMediaFile(file, 'audio')).reason, 'corrupt');
  });

  for (const [ext, kind] of [
    ['webm', 'video'], ['gif', 'image'], ['jpg', 'image'], ['png', 'image'],
    ['wav', 'audio'], ['mp3', 'audio'], ['unindexed.mp3', 'audio'], ['m4a', 'audio'], ['ogg', 'audio'],
  ] as const) {
    it(`rejects a truncated ${ext} and accepts the restored original`, async (t) => {
      const { dir, ffmpeg } = await setupMediaTest(t);
      const file = path.join(dir, `original.${ext}`);
      if (ext === 'webm') {
        const vp8 = path.join(dir, 'black-16x16.ivf');
        await writeFile(vp8, Buffer.from(
          'REtJRgAAIABWUDgwEAAQAAwAAAABAAAA/////wAAAAAfAAAAAAAAAAAAAAAQAgCdASoQABAAAEcIhYWIhYSIAgIADA1gAP7/q1CA',
          'base64',
        ));
        await execFileAsync(ffmpeg, ['-stream_loop', '23', '-i', vp8, '-c:v', 'copy', file]);
      } else if (ext === 'mp3' || ext === 'unindexed.mp3') {
        await remuxMp3Fixture(ffmpeg, dir, `original.${ext}`, {
          unindexed: ext === 'unindexed.mp3',
          stripId3: ext === 'unindexed.mp3',
        });
      } else {
        const source = kind === 'audio' ? 'sine=frequency=440:duration=4' : 'testsrc2=s=160x90:d=2:r=12';
        const options = ext === 'm4a' ? ['-movflags', '+faststart']
          : ext === 'ogg' ? ['-c:a', 'opus', '-strict', '-2']
          : ext === 'jpg' || ext === 'png' ? ['-frames:v', '1'] : [];
        await execFileAsync(ffmpeg, ['-f', 'lavfi', '-i', source, ...options, file]);
      }
      const bytes = await readFile(file);
      for (const cut of [Math.floor(bytes.length / 2), bytes.length - 1]) {
        await writeFile(file, bytes.subarray(0, cut));
        assert.equal((await validateMediaFile(file, kind)).reason, 'corrupt', `${ext} cut at ${cut}/${bytes.length}`);
        assert.equal((await validateMediaFile(file, kind, { binaries: {} })).reason, 'corrupt', `${ext} without binaries`);
      }
      await writeFile(file, bytes);
      assert.equal((await validateMediaFile(file, kind)).ok, true);
    });
  }

  it('exposes GET/POST canvas media-health endpoint for empty, corrupt, missing, restored, and rejects path traversal', async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-7239-health-'));
    const handle = await createServer({
      projectsDir: path.join(root, 'projects'),
      configPath: path.join(root, 'config.json'),
      templatesPath: path.join(root, 'templates.json'),
      enableWatcher: false,
    });
    t.after(async () => {
      await handle.close();
      await rm(root, { recursive: true, force: true });
    });

    const { project, canvas } = await handle.store.createProject({ name: 'Health Endpoint Test' });
    const imgAsset = await handle.store.saveAssetBuffer(project.id, {
      filename: 'grid.png',
      buffer: makeValidPng(10, 20, 30),
      kind: 'image',
      category: 'image',
    });
    const vidAsset = await handle.store.saveAssetBuffer(project.id, {
      filename: 'ball-video.mp4',
      buffer: VALID_MP4_BUFFER,
      kind: 'video',
      category: 'video',
    });
    const audAsset = await handle.store.saveAssetBuffer(project.id, {
      filename: 'TV98-PR112.mp3',
      buffer: VALID_MP3_BUFFER,
      kind: 'audio',
      category: 'audio',
    });

    await handle.store.updateCanvas(project.id, canvas.id, {
      nodes: [
        { id: 'n-img', type: 'image', position: { x: 0, y: 0 }, data: { label: 'Img', nodeType: 'image', status: 'completed', outputAssets: [imgAsset] } },
        { id: 'n-vid', type: 'video', position: { x: 0, y: 200 }, data: { label: 'Vid', nodeType: 'video', status: 'completed', outputAssets: [vidAsset] } },
        { id: 'n-aud', type: 'audio', position: { x: 0, y: 400 }, data: { label: 'Aud', nodeType: 'audio', status: 'completed', outputAssets: [audAsset] } },
      ],
      edges: [],
    });

    const fetchHealth = async (body?: unknown) => {
      const res = await handle.app.request(
        `/api/projects/${project.id}/canvases/${canvas.id}/media-health`,
        body === undefined
          ? { method: 'GET' }
          : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
      );
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      return ((await res.json()) as { mediaHealth: MediaHealthMap }).mediaHealth;
    };

    assert.deepEqual(await fetchHealth(), {});

    const imgPath = await handle.store.resolveAssetAbsolutePath(project.id, imgAsset.relativePath);
    const vidPath = await handle.store.resolveAssetAbsolutePath(project.id, vidAsset.relativePath);
    const audPath = await handle.store.resolveAssetAbsolutePath(project.id, audAsset.relativePath);

    await writeFile(imgPath, Buffer.alloc(0));
    await writeFile(vidPath, Buffer.from('0123456789abcdef', 'utf8'));
    await unlink(audPath);

    const brokenHealth = await fetchHealth();
    assert.equal(brokenHealth[mediaHealthKey('image', imgAsset.relativePath)]?.reason, 'empty');
    assert.equal(brokenHealth[mediaHealthKey('video', vidAsset.relativePath)]?.reason, 'corrupt');
    assert.equal(brokenHealth[mediaHealthKey('audio', audAsset.relativePath)]?.reason, 'missing');

    // Path traversal attempt via POST must be safely blocked (marked unreadable) without leaking files.
    const traversalHealth = await fetchHealth({
      assets: [{ kind: 'image', relativePath: '../../etc/passwd', label: 'passwd' }],
    });
    assert.equal(traversalHealth[mediaHealthKey('image', '../../etc/passwd')]?.reason, 'unreadable');

    // Explicit empty assets list must not fall back to scanning the whole canvas
    assert.deepEqual(await fetchHealth({ assets: [] }), {});

    // Restore valid assets -> health clears back to empty map.
    await writeFile(imgPath, makeValidPng(10, 20, 30));
    await writeFile(vidPath, VALID_MP4_BUFFER);
    await writeFile(audPath, VALID_MP3_BUFFER);
    assert.deepEqual(await fetchHealth(), {});
  });

  it('validates real media decodability accurately (no false positives on valid formats, blocks disguised/truncated/wrong-kind inputs)', async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-7239-probe-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const { ffmpeg } = await resolveMediaBinaries();
    assert.ok(ffmpeg, 'ffmpeg must be available');

    // 1. Valid formats: PNG, JPEG, lossless WebP, GIF, BMP, MP4, MP3, WAV
    const validPngPath = path.join(dir, 'ok.png');
    const validJpgPath = path.join(dir, 'ok.jpg');
    const validWebpPath = path.join(dir, 'ok.webp');
    const validGifPath = path.join(dir, 'ok.gif');
    const validBmpPath = path.join(dir, 'ok.bmp');
    const validMp4Path = path.join(dir, 'ok.mp4');
    const validMp3Path = path.join(dir, 'ok.mp3');
    const validWavPath = path.join(dir, 'ok.wav');

    const pngBuf = makeValidPng(240, 120, 60);
    await writeFile(validPngPath, pngBuf);
    await writeFile(validJpgPath, makeValidJpeg(7));
    // Valid 1x1 lossless WebP (RIFF...WEBPVP8L)
    await writeFile(
      validWebpPath,
      Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=', 'base64'),
    );
    await execFileAsync(ffmpeg, ['-y', '-i', validPngPath, validGifPath]);
    await execFileAsync(ffmpeg, ['-y', '-i', validPngPath, validBmpPath]);
    await writeFile(validMp4Path, VALID_MP4_BUFFER);
    await writeFile(validMp3Path, VALID_MP3_BUFFER);
    await execFileAsync(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.08', validWavPath]);

    for (const p of [validPngPath, validJpgPath, validWebpPath, validGifPath, validBmpPath]) {
      const res = await validateMediaFile(p, 'image');
      assert.equal(res.ok, true, `valid image must pass: ${path.basename(p)}, got: ${JSON.stringify(res)}`);
    }
    assert.equal((await validateMediaFile(validMp4Path, 'video')).ok, true, 'valid MP4 must pass');
    assert.equal((await validateMediaFile(validMp3Path, 'audio')).ok, true, 'valid MP3 must pass');
    assert.equal((await validateMediaFile(validWavPath, 'audio')).ok, true, 'valid short WAV must pass');

    // 2. Truncated PNG (header intact, body truncated) must fail decode
    const truncatedPngPath = path.join(dir, 'truncated.png');
    await writeFile(truncatedPngPath, pngBuf.subarray(0, 30));
    const truncRes = await validateMediaFile(truncatedPngPath, 'image');
    assert.equal(truncRes.ok, false);
    if (!truncRes.ok) assert.equal(truncRes.reason, 'corrupt');

    // 3. PNG renamed to .mp4 validated as video must fail (wrong_kind or corrupt)
    const pngAsMp4Path = path.join(dir, 'disguised.mp4');
    await writeFile(pngAsMp4Path, pngBuf);
    const pngAsVidDiag = await validateMediaFile(pngAsMp4Path, 'video');
    assert.equal(pngAsVidDiag.ok, false);
    if (!pngAsVidDiag.ok) assert.ok(pngAsVidDiag.reason === 'wrong_kind' || pngAsVidDiag.reason === 'corrupt');

    // 4. MP3 with embedded album cover (attached_pic) must pass as audio, but FAIL as video!
    const coverMp3Path = path.join(dir, 'cover.mp3');
    await execFileAsync(ffmpeg, [
      '-y', '-i', validMp3Path, '-i', validPngPath,
      '-map', '0:a:0', '-map', '1:v:0',
      '-c:a', 'copy', '-c:v', 'png', '-disposition:v:0', 'attached_pic',
      coverMp3Path,
    ]);
    assert.equal((await validateMediaFile(coverMp3Path, 'audio')).ok, true, 'MP3 with cover art must pass as audio');
    const coverAsVidDiag = await validateMediaFile(coverMp3Path, 'video');
    assert.equal(coverAsVidDiag.ok, false, 'MP3 with cover art must NOT pass as video');

    // 5. Silent MP4 (video-only) must FAIL as audio
    const silentAsAudDiag = await validateMediaFile(validMp4Path, 'audio');
    assert.equal(silentAsAudDiag.ok, false);
    if (!silentAsAudDiag.ok) assert.equal(silentAsAudDiag.reason, 'wrong_kind');

    // 6. validateProviderMediaInput: valid Buffers/data URLs & remote URL pass; 0-byte & corrupt fail
    await validateProviderMediaInput('https://example.org/valid.mp4', 'video');
    await validateProviderMediaInput(pngBuf, 'image');
    await validateProviderMediaInput(`data:image/png;base64,${pngBuf.toString('base64')}`, 'image');
    await validateProviderMediaInput(makeValidJpeg(9), 'image');
    await validateProviderMediaInput(VALID_MP3_BUFFER, 'audio');
    await validateProviderMediaInput(VALID_MP4_BUFFER, 'video');
    await assert.rejects(
      validateProviderMediaInput(Buffer.alloc(0), 'image'),
      (err) => err instanceof NodeValidationError && err.code === 'media_input_empty',
    );
    await assert.rejects(
      validateProviderMediaInput('data:image/png;base64,', 'image'),
      (err) => err instanceof NodeValidationError && err.code === 'media_input_empty',
    );
    await assert.rejects(
      validateProviderMediaInput(`data:video/mp4;base64,${Buffer.from('0123456789abcdef').toString('base64')}`, 'video'),
      (err) => err instanceof NodeValidationError && err.code === 'media_input_corrupt',
    );

    // 7. Large-EXIF JPEG (>64 KiB APP1 segment before SOF) must pass validation cleanly
    const baseJpg = makeValidJpeg(1);
    const largeExifPayload = Buffer.alloc(65_500, 0x41);
    const app1Marker = Buffer.alloc(4 + largeExifPayload.length);
    app1Marker[0] = 0xff;
    app1Marker[1] = 0xe1;
    app1Marker.writeUInt16BE(2 + largeExifPayload.length, 2);
    largeExifPayload.copy(app1Marker, 4);
    const largeExifJpg = Buffer.concat([
      baseJpg.subarray(0, 2),
      app1Marker,
      app1Marker, // >130 KiB before SOF
      baseJpg.subarray(2),
    ]);
    const largeExifPath = path.join(dir, 'large-exif.jpg');
    await writeFile(largeExifPath, largeExifJpg);
    assert.equal((await validateMediaFile(largeExifPath, 'image')).ok, true, 'valid large-EXIF JPEG must pass');
    assert.equal((await validateMediaFile(largeExifPath, 'image', { selfContained: true })).ok, true);
    await validateProviderMediaInput(largeExifJpg, 'image', { selfContained: true });
  });

  it('requires an outer JPEG EOI instead of accepting FF D9 inside metadata segments', async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-7239-jpeg-eoi-'));
    t.after(() => rm(dir, { recursive: true, force: true }));

    const base = makeValidJpeg(1);
    const thumbnail = makeValidJpeg(2);
    const tiff = Buffer.alloc(38);
    tiff.write('II', 0, 'latin1');
    tiff.writeUInt16LE(42, 2);
    tiff.writeUInt32LE(8, 4);
    tiff.writeUInt16LE(2, 8);
    tiff.writeUInt16LE(0x0201, 10);
    tiff.writeUInt16LE(4, 12);
    tiff.writeUInt32LE(1, 14);
    tiff.writeUInt32LE(38, 18);
    tiff.writeUInt16LE(0x0202, 22);
    tiff.writeUInt16LE(4, 24);
    tiff.writeUInt32LE(1, 26);
    tiff.writeUInt32LE(thumbnail.length, 30);
    tiff.writeUInt32LE(0, 34);
    const exifPayload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff, thumbnail]);
    const app1 = Buffer.alloc(4 + exifPayload.length);
    app1[0] = 0xff;
    app1[1] = 0xe1;
    app1.writeUInt16BE(2 + exifPayload.length, 2);
    exifPayload.copy(app1, 4);
    const comPayload = Buffer.from([0x41, 0x41, 0xff, 0xd9, 0x41, 0x41]);
    const com = Buffer.alloc(4 + comPayload.length);
    com[0] = 0xff;
    com[1] = 0xfe;
    com.writeUInt16BE(2 + comPayload.length, 2);
    comPayload.copy(com, 4);
    const withMetadata = Buffer.concat([base.subarray(0, 2), app1, base.subarray(2, base.length - 2), com, base.subarray(base.length - 2)]);

    const validPath = path.join(dir, 'valid-with-ffd9-metadata.jpg');
    await writeFile(validPath, withMetadata);
    assert.equal((await validateMediaFile(validPath, 'image')).ok, true, 'valid JPEG with FF D9 in metadata must pass');
    assert.equal((await validateMediaFile(validPath, 'image', { binaries: {} })).ok, true, 'valid JPEG must pass without binaries');

    const truncatedPath = path.join(dir, 'truncated-final-eoi.jpg');
    await writeFile(truncatedPath, withMetadata.subarray(0, withMetadata.length - 2));
    const decoded = await validateMediaFile(truncatedPath, 'image');
    assert.equal(decoded.ok, false, 'missing outer EOI must be rejected');
    if (!decoded.ok) assert.equal(decoded.reason, 'corrupt');
    const fallback = await validateMediaFile(truncatedPath, 'image', { binaries: {} });
    assert.equal(fallback.ok, false, 'missing outer EOI must be rejected without binaries');
    if (!fallback.ok) assert.equal(fallback.reason, 'corrupt');

    const trailingPath = path.join(dir, 'valid-trailing-data.jpg');
    await writeFile(trailingPath, Buffer.concat([withMetadata, Buffer.from('trailing-data')]));
    assert.equal((await validateMediaFile(trailingPath, 'image')).ok, true, 'legal trailing data after EOI must pass');
    assert.equal((await validateMediaFile(trailingPath, 'image', { binaries: {} })).ok, true, 'legal trailing data must pass without binaries');

    // Multi-scan / progressive-shaped structure: an extra SOS scan before the outer EOI must pass fallback parsing.
    let sosStart = -1;
    for (let i = 2; i + 3 < base.length; i += 1) {
      if (base[i] === 0xff && base[i + 1] === 0xda) {
        sosStart = i;
        break;
      }
      if (base[i] === 0xff && base[i + 1] !== 0xff && base[i + 1] !== 0x00) {
        const segLen = base.readUInt16BE(i + 2);
        i += 1 + segLen;
      }
    }
    assert.ok(sosStart > 0, 'SOS marker must exist in fixture');
    const eoi = base.length - 2;
    const multiScan = Buffer.concat([base.subarray(0, eoi), base.subarray(sosStart, eoi), base.subarray(eoi)]);
    const multiScanPath = path.join(dir, 'multi-scan.jpg');
    await writeFile(multiScanPath, multiScan);
    assert.equal((await validateMediaFile(multiScanPath, 'image', { binaries: {} })).ok, true, 'multi-scan JPEG must pass without binaries');
  });

  it('protects other media-input modes, stitch routes, and direct provider calls without blocking text-to-video or planned upstream regeneration', async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-7239-modes-'));
    const handle = await createServer({
      projectsDir: path.join(root, 'projects'),
      configPath: path.join(root, 'config.json'),
      templatesPath: path.join(root, 'templates.json'),
      enableWatcher: false,
    });
    let outboundCalls = 0;
    const mockServer = createHttpServer((_req, res) => {
      outboundCalls += 1;
      res.writeHead(500);
      res.end('should not be called');
    });
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const addr = mockServer.address();
    assert.ok(addr && typeof addr === 'object');
    const mockBaseUrl = `http://127.0.0.1:${addr.port}`;

    t.after(async () => {
      clearAtlasCloudCaches();
      await handle.close();
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    });

    await handle.providers.upsertProvider({ id: 'opendesign-account', enabled: false });
    await handle.providers.upsertProvider({ id: 'atlascloud', enabled: true, baseUrl: mockBaseUrl, apiKey: 'test-key' });

    const { project, canvas } = await handle.store.createProject({ name: 'Other Modes Guard' });
    const badImg = await handle.store.saveAssetBuffer(project.id, {
      filename: 'bad.png',
      buffer: Buffer.from('0123456789abcdef'),
      kind: 'image',
      category: 'image',
    });
    const emptyVid = await handle.store.saveAssetBuffer(project.id, {
      filename: 'empty.mp4',
      buffer: Buffer.alloc(0),
      kind: 'video',
      category: 'video',
    });
    const badImgAbs = await handle.store.resolveAssetAbsolutePath(project.id, badImg.relativePath);
    const emptyVidAbs = await handle.store.resolveAssetAbsolutePath(project.id, emptyVid.relativePath);

    // Direct AtlasCloud helper calls must fail before any HTTP request
    await assert.rejects(
      generateAtlasImage({
        apiKey: 'test-key',
        baseUrl: mockBaseUrl,
        model: 'atlascloud/image-upscaler',
        prompt: '',
        referenceImages: [badImgAbs],
      }),
      (err) => err instanceof NodeValidationError && err.code === 'media_input_corrupt',
    );
    await assert.rejects(
      generateAtlasVideo({
        apiKey: 'test-key',
        baseUrl: mockBaseUrl,
        model: 'atlascloud/video-upscaler',
        prompt: '',
        video: emptyVidAbs,
      }),
      (err) => err instanceof NodeValidationError && err.code === 'media_input_empty',
    );
    assert.equal(outboundCalls, 0);

    // Image-to-image, image-to-video, video-extend, and editor/stitch all reject broken inputs with 0 provider calls
    await handle.store.updateCanvas(project.id, canvas.id, {
      nodes: [
        { id: 'up-img', type: 'image', position: { x: 0, y: 0 }, data: { label: 'UpImg', nodeType: 'image', status: 'completed', prompt: 'src', outputAssets: [badImg] } },
        { id: 'up-vid', type: 'video', position: { x: 0, y: 200 }, data: { label: 'UpVid', nodeType: 'video', status: 'completed', outputAssets: [emptyVid] } },
        { id: 'i2i', type: 'image', position: { x: 300, y: 0 }, data: { label: 'I2I', nodeType: 'image', status: 'idle', mode: 'image-to-image', prompt: 'edit', providerId: 'atlascloud' } },
        { id: 'i2v', type: 'video', position: { x: 300, y: 120 }, data: { label: 'I2V', nodeType: 'video', status: 'idle', mode: 'image-to-video', prompt: 'animate', providerId: 'atlascloud' } },
        { id: 'vext', type: 'video', position: { x: 300, y: 240 }, data: { label: 'VExt', nodeType: 'video', status: 'idle', mode: 'video-extend', prompt: 'continue', providerId: 'atlascloud' } },
        { id: 't2v', type: 'video', position: { x: 300, y: 360 }, data: { label: 'T2V', nodeType: 'video', status: 'idle', mode: 'text-to-video', prompt: 'rainy city', providerId: 'atlascloud' } },
        { id: 'ed', type: 'editor', position: { x: 600, y: 200 }, data: { label: 'Editor', nodeType: 'editor', status: 'idle' } },
      ],
      edges: [
        { id: 'e1', source: 'up-img', target: 'i2i' },
        { id: 'e2', source: 'up-img', target: 'i2v', targetHandle: 'first_frame' },
        { id: 'e3', source: 'up-vid', target: 'vext', targetHandle: 'video' },
        { id: 'e4', source: 'up-img', target: 't2v' },
        { id: 'e5', source: 'up-vid', target: 'ed' },
      ],
    });

    for (const [nodeId, expectedCode] of [
      ['i2i', 'media_input_corrupt'],
      ['i2v', 'media_input_corrupt'],
      ['vext', 'media_input_empty'],
      ['ed', 'media_input_empty'],
    ] as const) {
      await assert.rejects(
        handle.executor.runNode(project.id, canvas.id, nodeId),
        (err) => err instanceof NodeValidationError && err.code === expectedCode,
        `${nodeId} must reject with ${expectedCode}`,
      );
    }

    // HTTP /stitch and MCP opentv_stitch_video also reject 0-byte clips
    const stitchRes = await handle.app.request(
      `/api/projects/${project.id}/canvases/${canvas.id}/stitch?wait=1`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clipPaths: [emptyVid.relativePath] }) },
    );
    assert.equal(stitchRes.status, 400);
    const mcpStitch = await callOpenTvMcpTool('opentv_stitch_video', {
      projectId: project.id,
      canvasId: canvas.id,
      clipPaths: [emptyVid.relativePath],
    }, {
      projectStore: handle.store,
      providers: handle.providers,
      executor: handle.executor,
      templateStore: handle.templateStore,
      transport: 'http',
    });
    assert.equal(mcpStitch.isError, true);
    assert.equal(outboundCalls, 0);

    // Shared frontend validation helpers (zh-CN & en-US) and non-blocking rules
    const loadedCanvas: CanvasDocument = await handle.store.getCanvas(project.id, canvas.id);
    const refs = collectCanvasMediaRefs(loadedCanvas);
    assert.equal(refs.length, 2);

    const health: MediaHealthMap = {
      [mediaHealthKey('image', badImg.relativePath)]: {
        kind: 'image',
        relativePath: badImg.relativePath,
        name: 'bad.png',
        reason: 'corrupt',
      },
      [mediaHealthKey('video', emptyVid.relativePath)]: {
        kind: 'video',
        relativePath: emptyVid.relativePath,
        name: 'empty.mp4',
        reason: 'empty',
      },
    };

    const i2iNode = loadedCanvas.nodes.find((n) => n.id === 'i2i')!;
    const t2vNode = loadedCanvas.nodes.find((n) => n.id === 't2v')!;
    const zhIssue = validateCanvasNodeMediaHealth(loadedCanvas, i2iNode, { locale: 'zh-CN', mediaHealth: health });
    const enIssue = validateCanvasNodeMediaHealth(loadedCanvas, i2iNode, { locale: 'en-US', mediaHealth: health });
    assert.equal(zhIssue?.code, 'media_input_corrupt');
    assert.ok(zhIssue?.message.includes('bad.png'));
    assert.equal(enIssue?.code, 'media_input_corrupt');
    assert.ok(enIssue?.message.includes('bad.png'));

    // text-to-video does NOT consume image media -> must NOT be blocked
    assert.equal(validateCanvasNodeInputs(loadedCanvas, t2vNode, { locale: 'zh-CN', mediaHealth: health }), null);

    // When upstream node is in plannedUpstreamNodeIds (regenerated in same workflow), downstream is NOT blocked by stale bad output
    assert.equal(
      validateCanvasNodeInputs(loadedCanvas, i2iNode, {
        locale: 'zh-CN',
        mediaHealth: health,
        plannedUpstreamNodeIds: new Set(['up-img']),
      }),
      null,
    );
    assert.equal(
      validateCanvasWorkflowInputs(loadedCanvas, ['up-img', 'i2i'], 'zh-CN', [], undefined, health),
      null,
    );
    assert.equal(
      validateCanvasWorkflowInputs(loadedCanvas, ['i2i'], 'zh-CN', [], undefined, health)?.code,
      'media_input_corrupt',
    );

    // P0-1 regression: openai-compatible / Ark rejects 4-byte/16-byte truncated JPEG/PNG before HTTP POST
    const truncatedJpgPath = path.join(root, 'trunc.jpg');
    const truncatedPngPath = path.join(root, 'trunc.png');
    await writeFile(truncatedJpgPath, Buffer.from([0xff, 0xd8, 0xff, 0x01]));
    await writeFile(truncatedPngPath, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8, 0x00)]));
    for (const truncPath of [truncatedJpgPath, truncatedPngPath]) {
      await assert.rejects(
        generateCompatibleImage({
          baseUrl: `${mockBaseUrl}/api/v3`,
          apiKey: 'test-key',
          providerId: 'volcengine-ark',
          model: 'doubao-seedream-5-0-flash-260915',
          mode: 'image-to-image',
          prompt: 'edit',
          referenceImages: [truncPath],
        }),
        (err) => err instanceof NodeValidationError && err.code === 'media_input_corrupt',
      );
    }
    assert.equal(outboundCalls, 0, 'openai-compatible must not POST truncated JPEG/PNG');

    // Compatible image inputs must be validated before Ark header parsing / encoding
    const missingCompatiblePath = path.join(root, 'missing-compatible.png');
    const emptyCompatiblePath = path.join(root, 'empty-compatible.png');
    const corruptCompatiblePath = path.join(root, 'corrupt-compatible.png');
    await writeFile(emptyCompatiblePath, Buffer.alloc(0));
    await writeFile(corruptCompatiblePath, Buffer.from('0123456789abcdef'));
    const compatibleCases: Array<{ label: string; input: string | Buffer; expectedCode: string }> = [
      { label: 'missing file', input: missingCompatiblePath, expectedCode: 'media_input_missing' },
      { label: '0-byte file', input: emptyCompatiblePath, expectedCode: 'media_input_empty' },
      { label: '16-byte corrupt file', input: corruptCompatiblePath, expectedCode: 'media_input_corrupt' },
      { label: 'empty Buffer', input: Buffer.alloc(0), expectedCode: 'media_input_empty' },
      { label: 'corrupt Buffer', input: Buffer.from('0123456789abcdef'), expectedCode: 'media_input_corrupt' },
    ];
    for (const testCase of compatibleCases) {
      await assert.rejects(
        generateCompatibleImage({
          baseUrl: `${mockBaseUrl}/api/v3`,
          apiKey: 'test-key',
          providerId: 'volcengine-ark',
          model: 'doubao-seedream-5-0-flash-260915',
          mode: 'image-to-image',
          prompt: 'edit',
          referenceImages: [testCase.input],
        }),
        (err) => err instanceof NodeValidationError && err.code === testCase.expectedCode,
        `generateCompatibleImage ${testCase.label} must reject with ${testCase.expectedCode}`,
      );
    }
    assert.equal(outboundCalls, 0, 'openai-compatible must not POST missing/empty/corrupt images');

    // P0-2 regression: mixed [valid, missing] inputs on image-to-image, video upscale, and editor are blocked instead of silently dropped
    const validImg = await handle.store.saveAssetBuffer(project.id, {
      filename: 'ok.png',
      buffer: makeValidPng(5, 10, 15),
      kind: 'image',
      category: 'image',
    });
    const validVid = await handle.store.saveAssetBuffer(project.id, {
      filename: 'ok.mp4',
      buffer: VALID_MP4_BUFFER,
      kind: 'video',
      category: 'video',
    });
    const missingImg = { ...validImg, id: 'miss-img', name: 'gone.png', relativePath: 'assets/images/gone.png' };
    const missingVid = { ...validVid, id: 'miss-vid', name: 'gone.mp4', relativePath: 'assets/videos/gone.mp4' };
    const missingAud = {
      id: 'miss-aud',
      kind: 'audio' as const,
      name: 'gone.mp3',
      relativePath: 'assets/audio/gone.mp3',
      category: 'audio' as const,
      role: 'voiceover' as const,
      createdAt: new Date().toISOString(),
    };

    await handle.store.updateCanvas(project.id, canvas.id, {
      nodes: [
        { id: 'mix-i2i', type: 'image', position: { x: 0, y: 0 }, data: { label: 'MixI2I', nodeType: 'image', status: 'idle', mode: 'image-to-image', prompt: 'edit', providerId: 'atlascloud', inputAssets: [validImg, missingImg] } },
        { id: 'mix-vup', type: 'video', position: { x: 0, y: 120 }, data: { label: 'MixVUp', nodeType: 'video', status: 'idle', mode: 'upscale', model: 'atlascloud/video-upscaler', providerId: 'atlascloud', inputAssets: [missingVid, validVid] } },
        { id: 'mix-ed', type: 'editor', position: { x: 0, y: 240 }, data: { label: 'MixEd', nodeType: 'editor', status: 'idle', inputAssets: [validVid, missingAud] } },
      ],
      edges: [],
    });

    for (const [nodeId, missingName] of [
      ['mix-i2i', 'gone.png'],
      ['mix-vup', 'gone.mp4'],
      ['mix-ed', 'gone.mp3'],
    ] as const) {
      await assert.rejects(
        handle.executor.runNode(project.id, canvas.id, nodeId),
        (err) => err instanceof NodeValidationError && err.code === 'media_input_missing' && err.message.includes(missingName),
        `${nodeId} with mixed [valid, missing] must reject with media_input_missing naming ${missingName}`,
      );
    }
    assert.equal(outboundCalls, 0);
  });

  it('rejects video containers with audio streams during audio validation', async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-7239-video-audio-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const { ffmpeg } = await resolveMediaBinaries();
    assert.ok(ffmpeg, 'ffmpeg must be available');

    const mp4Path = path.join(dir, 'video-with-audio.mp4');
    await execFileAsync(ffmpeg, [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=#224466:s=32x32:d=0.3:r=10',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.3',
      ...(await videoEncoderArgs(ffmpeg, 32, 32, 10)),
      '-c:a', 'aac',
      '-shortest',
      '-pix_fmt', 'yuv420p',
      mp4Path,
    ]);
    const bytes = await readFile(mp4Path);
    const renamedPath = path.join(dir, 'video-with-audio.mp3');
    await writeFile(renamedPath, bytes);

    const asVideo = await validateMediaFile(mp4Path, 'video');
    assert.equal(asVideo.ok, true, `video-with-audio must pass as video: ${JSON.stringify(asVideo)}`);
    for (const candidate of [mp4Path, renamedPath]) {
      const asAudio = await validateMediaFile(candidate, 'audio');
      assert.equal(asAudio.ok, false, `${path.basename(candidate)} must not pass as audio`);
      if (!asAudio.ok) assert.equal(asAudio.reason, 'wrong_kind', `${path.basename(candidate)} reason`);
    }
  });

  it('no-binary fallback validates header-only and wrong-kind media fixtures deterministically', async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-7239-fallback-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const { ffmpeg } = await resolveMediaBinaries();
    assert.ok(ffmpeg, 'ffmpeg must be available to generate media fixtures');

    const writeFixture = async (name: string, data: Buffer) => {
      const filePath = path.join(dir, name);
      await writeFile(filePath, data);
      return filePath;
    };
    const noBinaries = { binaries: { ffmpeg: null, ffprobe: null } } as const;
    const expectCheck = async (
      label: string,
      filePath: string,
      kind: 'image' | 'video' | 'audio',
      expected: 'ok' | 'empty' | 'corrupt' | 'wrong_kind',
    ) => {
      const res = await validateMediaFile(filePath, kind, noBinaries);
      if (expected === 'ok') {
        assert.equal(res.ok, true, `${label}: expected ok, got ${JSON.stringify(res)}`);
        return;
      }
      assert.equal(res.ok, false, `${label}: expected ${expected}, but passed`);
      if (!res.ok) assert.equal(res.reason, expected, `${label}: expected ${expected}, got ${JSON.stringify(res)}`);
    };

    // Valid fixtures across all modalities
    const pngPath = await writeFixture('valid.png', makeValidPng(20, 30, 40));
    const jpegPath = await writeFixture('valid.jpg', makeValidJpeg());
    const mp4Path = await writeFixture('valid.mp4', VALID_MP4_BUFFER);
    const mp3Path = await writeFixture('valid.mp3', VALID_MP3_BUFFER);
    const wavPath = await writeFixture('valid.wav', VALID_WAV_BUFFER);
    const m4aPath = path.join(dir, 'valid.m4a');
    await execFileAsync(ffmpeg, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.2', '-c:a', 'aac', m4aPath,
    ]);
    const opusPath = path.join(dir, 'valid.opus');
    await execFileAsync(ffmpeg, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.2', '-c:a', 'opus', '-strict', '-2', opusPath,
    ]);
    const vorbisPath = path.join(dir, 'valid-vorbis.ogg');
    await execFileAsync(ffmpeg, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.2',
      '-ac', '2', '-c:a', 'vorbis', '-strict', '-2', vorbisPath,
    ]);
    const flacPath = path.join(dir, 'valid.flac');
    await execFileAsync(ffmpeg, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.2', flacPath,
    ]);

    await expectCheck('valid PNG', pngPath, 'image', 'ok');
    await expectCheck('valid JPEG', jpegPath, 'image', 'ok');
    await expectCheck('valid MP4', mp4Path, 'video', 'ok');
    await expectCheck('valid MP3', mp3Path, 'audio', 'ok');
    await expectCheck('valid WAV', wavPath, 'audio', 'ok');
    await expectCheck('valid M4A', m4aPath, 'audio', 'ok');
    await expectCheck('valid Ogg Opus', opusPath, 'audio', 'ok');
    await expectCheck('valid Ogg Vorbis', vorbisPath, 'audio', 'ok');
    await expectCheck('valid FLAC', flacPath, 'audio', 'ok');

    // Empty and corrupt headers
    const emptyPath = await writeFixture('empty.bin', Buffer.alloc(0));
    await expectCheck('empty image', emptyPath, 'image', 'empty');
    await expectCheck('empty video', emptyPath, 'video', 'empty');
    await expectCheck('empty audio', emptyPath, 'audio', 'empty');

    const garbagePath = await writeFixture('garbage.bin', Buffer.from('0123456789abcdef'));
    await expectCheck('16-byte garbage image', garbagePath, 'image', 'corrupt');
    await expectCheck('16-byte garbage video', garbagePath, 'video', 'corrupt');
    await expectCheck('16-byte garbage audio', garbagePath, 'audio', 'corrupt');

    const ftypAvifHeaderPath = await writeFixture(
      'header-only.avif',
      Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.from('ftypavif', 'latin1')]),
    );
    await expectCheck('12-byte ftypavif header-only as image', ftypAvifHeaderPath, 'image', 'corrupt');

    const tiffPrefixPath = await writeFixture('header-only.tiff', Buffer.from('49492a000800000000000000', 'hex'));
    await expectCheck('12-byte TIFF prefix as image', tiffPrefixPath, 'image', 'corrupt');

    const bareOggPath = await writeFixture('header-only.ogg', (() => {
      const buf = Buffer.alloc(28);
      buf.write('OggS', 0, 'latin1');
      return buf;
    })());
    await expectCheck('bare OggS header-only as video', bareOggPath, 'video', 'corrupt');
    await expectCheck('bare OggS header-only as audio', bareOggPath, 'audio', 'corrupt');

    const makeOggBos = (payload: Buffer, totalLength = 128) => {
      const buf = Buffer.alloc(Math.max(totalLength, 28 + payload.length));
      buf.write('OggS', 0, 'latin1');
      buf[4] = 0;
      buf[5] = 0x02;
      buf[26] = 1;
      payload.copy(buf, 28);
      return buf;
    };
    const theoraPath = await writeFixture(
      'theora-bos.ogv',
      makeOggBos(Buffer.concat([Buffer.from([0x80]), Buffer.from('theora', 'latin1')])),
    );
    await expectCheck('Ogg Theora as audio', theoraPath, 'audio', 'wrong_kind');
    await expectCheck('Ogg Vorbis as video', vorbisPath, 'video', 'wrong_kind');
    await expectCheck('Ogg Opus as video', opusPath, 'video', 'wrong_kind');
    await expectCheck('MP4 video as audio', mp4Path, 'audio', 'wrong_kind');
    await expectCheck('valid PNG as video', pngPath, 'video', 'wrong_kind');
    await expectCheck('valid PNG as audio', pngPath, 'audio', 'wrong_kind');

    const mp4HeaderOnlyPath = await writeFixture(
      'header-only.mp4',
      VALID_MP4_BUFFER.subarray(0, 24),
    );
    await expectCheck('24-byte ftypisom header-only as video', mp4HeaderOnlyPath, 'video', 'corrupt');

    const wavHeaderOnlyPath = await writeFixture('header-only.wav', (() => {
      const buf = Buffer.alloc(44);
      buf.write('RIFF', 0, 'latin1');
      buf.writeUInt32LE(36, 4);
      buf.write('WAVE', 8, 'latin1');
      return buf;
    })());
    await expectCheck('header-only RIFF WAVE as audio', wavHeaderOnlyPath, 'audio', 'corrupt');
  });

  it('probes mismatched-extension and extensionless still images via magic-byte -f demuxer and rejects non-whitelisted or truncated media', async (t) => {
    const { ffmpeg, ffprobe } = await resolveMediaBinaries();
    assert.ok(ffmpeg && ffprobe, 'ffmpeg and ffprobe must be available');
    const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-still-probe-'));
    t.after(() => rm(dir, { recursive: true, force: true }));

    // Build a real 640x480 JPEG + multi-KB APP1/EXIF segment that auto-probes as image2 without -f jpeg_pipe.
    const fullJpgPath = path.join(dir, 'source-640x480.jpg');
    await execFileAsync(ffmpeg, [
      '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x480:duration=1', '-frames:v', '1', '-q:v', '5', fullJpgPath,
    ]);
    const fullJpgBytes = await readFile(fullJpgPath);
    const exifPayload = Buffer.alloc(12_000, 0x41);
    const app1 = Buffer.alloc(4 + exifPayload.length);
    app1[0] = 0xff;
    app1[1] = 0xe1;
    app1.writeUInt16BE(2 + exifPayload.length, 2);
    exifPayload.copy(app1, 4);
    const exifJpgBytes = Buffer.concat([fullJpgBytes.subarray(0, 2), app1, fullJpgBytes.subarray(2)]);

    const webp1x1 = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=', 'base64');
    const cases = [
      { name: 'exif-jpeg-in-png.png', bytes: exifJpgBytes, demuxer: 'jpeg_pipe', needsOverride: true, width: 640, height: 480 },
      { name: 'frame%02d.png', bytes: exifJpgBytes, demuxer: 'jpeg_pipe', needsOverride: true, width: 640, height: 480 },
      { name: 'png-in-jpg.jpg', bytes: makeValidPng(12, 34, 56), demuxer: 'png_pipe', needsOverride: false },
      { name: 'webp-in-png.png', bytes: webp1x1, demuxer: 'webp_pipe', needsOverride: false },
      { name: 'extensionless-jpeg', bytes: fullJpgBytes, demuxer: 'jpeg_pipe', needsOverride: false, width: 640, height: 480 },
    ] as const;
    for (const item of cases) {
      const file = path.join(dir, item.name);
      await writeFile(file, item.bytes);
      assert.equal(await stillImageDemuxer(file), item.demuxer);
      if (item.needsOverride) {
        // Prove the fixture fails raw ffprobe without -f jpeg_pipe so the override test cannot pass vacuously.
        await assert.rejects(execFileAsync(ffprobe, [
          '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams',
          '-protocol_whitelist', 'file', '-format_whitelist', remakeFormats.image, file,
        ]));
      }
      const probed = await probeRemakeInput(file, 'image');
      assert.equal(probed.hasVideo, true, item.name);
      assert.equal(probed.durationSec, 0, item.name);
      if ('width' in item) {
        assert.equal(probed.width, item.width, item.name);
        assert.equal(probed.height, item.height, item.name);
      } else {
        assert.ok(probed.width > 0 && probed.height > 0, item.name);
      }
      const portraitOut = path.join(dir, `${item.name.replace(/%/g, '_')}.portrait.png`);
      await convertRemakePortrait(file, portraitOut);
      assert.equal(existsSync(portraitOut), true, item.name);
    }

    // Truncated 640x480 JPEG (~10% bytes) must be rejected under .jpg, .png, and extensionless names.
    const truncatedJpgBytes = fullJpgBytes.subarray(0, Math.floor(fullJpgBytes.length * 0.1));
    for (const name of ['truncated-jpeg.jpg', 'truncated-jpeg.png', 'truncated-jpeg']) {
      const file = path.join(dir, name);
      const outPng = path.join(dir, `${name}.out.png`);
      await writeFile(file, truncatedJpgBytes);
      assert.equal(await stillImageDemuxer(file), 'jpeg_pipe');
      await assert.rejects(probeMedia(file, undefined, remakeFormats.image), /Incomplete or truncated/i, name);
      await assert.rejects(probeRemakeInput(file, 'image'), /Incomplete or truncated/i, name);
      await assert.rejects(convertRemakePortrait(file, outPng), /Incomplete or truncated/i, name);
      assert.equal(existsSync(outPng), false, `${name} must not produce a damaged portrait PNG`);
    }

    // Truncated PNG (missing IEND) must likewise be rejected under .png and .jpg names.
    const fullPngPath = path.join(dir, 'source-640x480.png');
    await execFileAsync(ffmpeg, [
      '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x480:duration=1', '-frames:v', '1', fullPngPath,
    ]);
    const fullPngBytes = await readFile(fullPngPath);
    const truncatedPngBytes = fullPngBytes.subarray(0, Math.floor(fullPngBytes.length * 0.9));
    for (const name of ['truncated-png.png', 'truncated-png.jpg']) {
      const file = path.join(dir, name);
      const outPng = path.join(dir, `${name}.out.png`);
      await writeFile(file, truncatedPngBytes);
      await assert.rejects(probeRemakeInput(file, 'image'), /Incomplete or truncated/i, name);
      await assert.rejects(convertRemakePortrait(file, outPng), /Incomplete or truncated/i, name);
      assert.equal(existsSync(outPng), false, name);
    }

    const gifInPng = path.join(dir, 'gif-in-png.png');
    await writeFile(gifInPng, Buffer.from('47494638396101000100800000000000ffffff21f90401000000002c00000000010001000002024401003b', 'hex'));
    assert.equal(await stillImageDemuxer(gifInPng), 'gif');
    await assert.rejects(probeRemakeInput(gifInPng, 'image'));
    const mp4InPng = path.join(dir, 'mp4-in-png.png');
    await writeFile(mp4InPng, VALID_MP4_BUFFER);
    assert.equal(await stillImageDemuxer(mp4InPng), undefined);
    await assert.rejects(probeRemakeInput(mp4InPng, 'image'));
    const tiny = path.join(dir, 'tiny.bin');
    await writeFile(tiny, Buffer.from([0x42]));
    assert.equal(await stillImageDemuxer(tiny), undefined);
  });
});
