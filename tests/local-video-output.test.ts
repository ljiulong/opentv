import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { resolveMediaBinaries } from '../server/media/ffmpeg.ts';
import { localDiagnostics } from '../server/providers/local-diagnostics.ts';
import { readDirectVideoOutputs, readLocalVideoDownload } from '../server/providers/local-video-output.ts';
import { ProviderService } from '../server/providers/store.ts';
import { VALID_MP4_BUFFER, VALID_PNG_BUFFER, VALID_WAV_BUFFER } from './fixtures/media.ts';

test('video batches distinguish local downloads and stop between files on cancellation', async () => {
  const controller = new AbortController();
  const base = 'http://127.0.0.1:8765';
  const calls: string[] = [];
  const download = async (url: string, sameOrigin: boolean) => {
    calls.push(url);
    assert.equal(sameOrigin, new URL(url).origin === base);
    if (!sameOrigin) controller.abort();
    return new Response(new Uint8Array(VALID_MP4_BUFFER));
  };
  const outputs = ['/first.mp4', 'https://media.example/second.mp4', '/third.mp4'];
  await assert.rejects(readDirectVideoOutputs({ outputs }, 'Tela', base, controller.signal, download),
    error => error === controller.signal.reason);
  assert.deepEqual(calls, [base + '/first.mp4', outputs[1]]);
});

test('a 206 video download must account for the entire file and match the received bytes', async () => {
  const size = VALID_MP4_BUFFER.length;
  for (const range of [undefined, 'bytes 0-31/*', 'bytes 1-32/33', 'bytes 0-31/100', `bytes 0-${size - 1}/${size}`]) {
    const headers = new Headers();
    if (range) headers.set('Content-Range', range);
    const response = new Response(new Uint8Array(VALID_MP4_BUFFER.subarray(0, 32)), { status: 206, headers });
    await assert.rejects(readLocalVideoDownload(response, 'clip.mp4'), { code: 'LOCAL_OUTPUT_INVALID' });
  }
});

for (const engine of ['tela', 'sglang'] as const) {
  test(engine + ' validates the complete video batch before saving files or cleaning up the job', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'local-video-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const target = join(dir, 'take.mp4');
    const second = join(dir, 'take-2.mp4');
    await writeFile(target, 'first take');
    await writeFile(second, 'second take');
    const valid = VALID_MP4_BUFFER.toString('base64');
    const tools = await resolveMediaBinaries();
    const { ffmpeg, ffprobe } = tools;
    assert.ok(ffmpeg && ffprobe);
    const encode = async (format: string, codec: string, options: string[] = []) => {
      const file = join(dir, 'sample.' + format);
      const audio = codec === 'aac' || codec === 'flac';
      const input = audio ? 'anullsrc=r=8000:cl=mono' : 'testsrc2=size=64x64:rate=24';
      execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', input, ...options, '-t', '2',
        audio ? '-c:a' : '-c:v', codec, '-f', format, file]);
      return readFile(file);
    };
    const damaged = Buffer.from(VALID_MP4_BUFFER);
    const mdat = damaged.indexOf('mdat');
    assert.ok(mdat > 0);
    damaged.fill(0, mdat + 4);
    const audioOnly = await encode('mp4', 'aac');
    let sample: Buffer = damaged;
    // An empty MP4 free box distinguishes the two clips without changing the frames.
    const alternate = Buffer.concat([VALID_MP4_BUFFER, Buffer.from('0000000866726565', 'hex')]);
    const invalidDownloads = new Map([
      ['/truncated', VALID_MP4_BUFFER.subarray(0, 32)],
      ['/wav', VALID_WAV_BUFFER],
      ['/audio.ogg', await encode('ogg', 'flac')],
      ['/utf16', Buffer.from('{"error":"private-detail"}', 'utf16le')],
      ['/ansi', Buffer.from('\x1b[31mrender failed\x1b[0m')],
    ]);
    let result: object = {};
    let polled: object = { data: [{ b64_json: '' }] };
    let content: 'empty' | 'html' | 'video' = 'empty';
    const calls: string[] = [];
    const server = createServer((req, res) => {
      req.resume();
      const route = req.method + ' ' + req.url;
      const json = (value: object) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
      if (route === 'GET /v1/models') return json({ data: [] });
      calls.push(route);
      if (route === 'POST /v1/videos') return json({ id: 'job', status: 'completed', ...result });
      if (route === 'GET /v1/videos/job') return json({ status: 'completed', ...polled });
      if (route === 'GET /valid.mp4' || (route === 'GET /v1/videos/job/content' && content === 'video')) {
        return res.writeHead(200, { 'Content-Type': 'video/mp4; charset=binary' }).end(VALID_MP4_BUFFER);
      }
      if (route === 'GET /other.mp4') return res.writeHead(200, { 'Content-Type': 'video/mp4' }).end(alternate);
      if (route === 'GET /sample') return res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(sample);
      if (route === 'GET /download') return res.writeHead(200, { 'Content-Type': 'application/download' }).end(VALID_MP4_BUFFER);
      const invalid = invalidDownloads.get(req.url ?? '');
      if (invalid) return res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(invalid);
      if (route === 'GET /text.mp4') return res.writeHead(200, { 'Content-Type': 'Text/Plain; charset=utf-8' }).end('render failed');
      if (route === 'GET /json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('"render failed"');
      if (route === 'GET /unlabelled') return res.end('render failed');
      if (route === 'GET /binary-error') return res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end('渲染失败');
      if (route === 'GET /quoted') return res.writeHead(200, { 'Content-Type': 'video/mp4' }).end('"render failed"');
      if (route === 'GET /audio') return res.writeHead(200, { 'Content-Type': 'audio/mpeg' }).end(Buffer.from([255, 251, 0, 1]));
      if (route === 'GET /no-type') return res.end(VALID_MP4_BUFFER);
      if (route === 'GET /poster') return res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(VALID_PNG_BUFFER);
      if (route === 'GET /partial.mp4' || route === 'GET /full.mp4') {
        const bytes = route === 'GET /partial.mp4' ? VALID_MP4_BUFFER.subarray(0, 32) : VALID_MP4_BUFFER;
        return res.writeHead(206, {
          'Content-Type': 'application/octet-stream',
          'Content-Range': `bytes 0-${bytes.length - 1}/${VALID_MP4_BUFFER.length}`,
        }).end(bytes);
      }
      if (route === 'GET /empty.mp4') return res.writeHead(200, { 'Content-Type': 'video/mp4' }).end();
      if (route === 'GET /error.mp4') return res.writeHead(200, { 'Content-Type': 'video/mp4' }).end(' \n{"error":"private-detail"}');
      if (route === 'GET /fallback') return res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(VALID_MP4_BUFFER);
      if (route === 'GET /v1/videos/job/content' && content === 'html') {
        return res.writeHead(200, { 'Content-Type': 'text/html' }).end('\uFEFF\n<!DOCTYPE html><html>private-detail</html>');
      }
      if (route === 'GET /v1/videos/job/content') return res.writeHead(204).end();
      if (route === 'DELETE /v1/videos/job') return res.writeHead(204).end();
      return res.writeHead(404).end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.close(); server.closeAllConnections(); });
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const providerId = 'local-minimax-h3';
    const config = join(dir, 'config.json');
    await writeFile(config, JSON.stringify({ providers: [{
      id: providerId, name: 'Local', kind: 'local-video', enabled: true,
      notes: 'engine=' + engine, baseUrl: 'http://127.0.0.1:' + address.port,
    }] }));
    const service = new ProviderService(config);
    const run = () => service.generateVideo({
      providerId, requiredProviderId: providerId, model: 'local-h3', prompt: 'rain', saveToPath: target,
    });

    // Simulate partial installations using the resolver's process-local cache.
    try {
      for (const probe of [ffprobe, undefined]) {
        Object.assign(tools, { ffmpeg: undefined, ffprobe: probe });
        sample = probe ? damaged : audioOnly;
        result = { outputs: ['/valid.mp4', '/sample'] };
        calls.length = 0;
        await assert.rejects(run(), { code: 'FFMPEG_UNAVAILABLE', message: /Install FFmpeg/ });
        assert.deepEqual(calls, ['POST /v1/videos', 'GET /valid.mp4']);
        assert.equal(await readFile(target, 'utf8'), 'first take');
        assert.equal(await readFile(second, 'utf8'), 'second take');
      }
    } finally {
      Object.assign(tools, { ffmpeg, ffprobe });
    }
    sample = damaged;
    for (const [body, downloads, contentType] of [
      [{ outputs: ['/valid.mp4', '/sample'] }, ['GET /valid.mp4', 'GET /sample']],
      [{}, ['GET /v1/videos/job/content'], 'html'],
      [{ video_url: '/error.mp4' }, ['GET /error.mp4']],
      [{ outputs: ['/valid.mp4', '/error.mp4'] }, ['GET /valid.mp4', 'GET /error.mp4']],
      [{ outputs: ['/valid.mp4', '/text.mp4'] }, ['GET /valid.mp4', 'GET /text.mp4']],
      ...['/json', '/unlabelled', '/binary-error', '/quoted', '/audio', '/poster', ...invalidDownloads.keys()].map(path =>
        [{ outputs: ['/valid.mp4', path] }, ['GET /valid.mp4', 'GET ' + path]] as const),
      [{ data: [{ b64_json: valid }, { b64_json: VALID_WAV_BUFFER.toString('base64') }] }, []],
      [{ data: [{ b64_json: valid }, { b64_json: Buffer.from('render failed').toString('base64') }] }, []],
      [{ outputs: ['/valid.mp4', '/partial.mp4'] }, ['GET /valid.mp4', 'GET /partial.mp4']],
      [{ outputs: ['/valid.mp4', ' ', '/other.mp4'] }, []],
      [{ outputs: [null, '/other.mp4'] }, []],
      [{ outputs: ['/valid.mp4', { url: '/other.mp4' }] }, []],
      [{ video_url: { url: '/valid.mp4' } }, []],
      [{ data: [{ b64_json: valid }, { url: '/error.mp4' }] }, ['GET /error.mp4']],
      [{ data: [{ b64_json: Buffer.from('<html>private-detail</html>').toString('base64') }] }, []],
      [{ data: [{ b64_json: Buffer.from('[{"error":"private-detail"}]').toString('base64') }] }, []],
      [{ video_url: '/empty.mp4' }, ['GET /empty.mp4']],
      [{ data: [{ b64_json: valid }, { url: '/empty.mp4' }] }, ['GET /empty.mp4']],
      [{ data: [{ b64_json: '  ' }] }, []],
      [{ data: [{ b64_json: valid }, { b64_json: '' }] }, []],
      [{ data: [{}, { b64_json: valid }] }, []],
      [{ data: [{ b64_json: valid }, { url: '' }] }, []],
      [{ data: [null, { b64_json: valid }] }, []],
      [{ data: [{ url: '  ' }, { b64_json: valid }] }, []],
      [{ data: [{ url: '/valid.mp4' }, {}] }, []],
      [{}, ['GET /v1/videos/job/content']],
      [{ data: [{ b64_json: '' }] }, ['GET /v1/videos/job/content']],
    ] as const) {
      result = body;
      content = contentType ?? 'empty';
      calls.length = 0;
      await assert.rejects(run(), error => {
        assert.equal((error as NodeJS.ErrnoException).code, 'LOCAL_OUTPUT_INVALID');
        assert.doesNotMatch(String(error), /private-detail|render failed|渲染失败/);
        assert.equal(localDiagnostics(engine, error, true).local_failure_source, 'output');
        return true;
      });
      assert.deepEqual(calls, ['POST /v1/videos', ...downloads]);
      assert.equal(await readFile(target, 'utf8'), 'first take');
      assert.equal(await readFile(second, 'utf8'), 'second take');
    }

    const audioFirst = await encode('ogg', 'libvpx', [
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=1.5', '-map', '1:a', '-map', '0:v', '-c:a', 'flac',
    ]);
    const firstPacket = 27 + audioFirst[26];
    assert.equal(audioFirst.toString('latin1', firstPacket, firstPacket + 5), '\x7fFLAC');
    // Drop the last video page. Audio has ended, but only part of the video can play.
    const prefix = audioFirst.subarray(0, audioFirst.lastIndexOf('OggS'));
    const lastPage = prefix.lastIndexOf('OggS');
    assert.ok(prefix[lastPage + 5] & 4);
    assert.equal(prefix.readUInt32LE(lastPage + 14), audioFirst.readUInt32LE(14));
    const frames = Number(execFileSync(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-count_frames',
      '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', 'pipe:0'], { input: prefix }));
    assert.ok(frames > 0 && frames < 48);
    // Remove the last interior video page, keeping both end markers and the first keyframe.
    const videoSerial = audioFirst.readUInt32LE(prefix.length + 14);
    let next = prefix.length;
    let page = lastPage;
    while (prefix.readUInt32LE(page + 14) !== videoSerial) {
      next = page;
      page = prefix.lastIndexOf('OggS', page - 1);
      assert.ok(page > 0);
    }
    assert.ok(prefix.readUInt32LE(page + 18) > 2);
    const missingPage = Buffer.concat([prefix.subarray(0, page), audioFirst.subarray(next)]);
    const rejectSecondClip = async (incomplete: Buffer) => {
      sample = incomplete;
      result = { outputs: ['/valid.mp4', '/sample'] };
      calls.length = 0;
      await assert.rejects(run(), { code: 'LOCAL_OUTPUT_INVALID' });
      assert.deepEqual(calls, ['POST /v1/videos', 'GET /valid.mp4', 'GET /sample']);
      assert.equal(await readFile(target, 'utf8'), 'first take');
      assert.equal(await readFile(second, 'utf8'), 'second take');
    };
    try {
      for (const probe of [ffprobe, undefined]) {
        Object.assign(tools, { ffprobe: probe });
        await rejectSecondClip(prefix);
        await rejectSecondClip(missingPage);
      }
    } finally {
      Object.assign(tools, { ffprobe });
    }
    const m2ts = await encode('mpegts', 'mpeg2video', ['-mpegts_m2ts_mode', '1']);
    const program = await encode('mpeg', 'mpeg2video');
    const annexB = await encode('h264', 'libx264');
    for (const incomplete of [audioFirst.subarray(0, -1), m2ts.subarray(0, -1), program.subarray(0, -1), annexB.subarray(0, 32)]) {
      await rejectSecondClip(incomplete);
    }

    for (const clip of [audioFirst, m2ts, program, annexB,
      await encode('ogg', 'libvpx'), await encode('avi', 'mpeg4'), await encode('mpegts', 'mpeg2video')]) {
      sample = clip;
      result = { video_url: '/sample' };
      calls.length = 0;
      await run();
      assert.deepEqual(await readFile(target), sample);
      assert.deepEqual(calls, ['POST /v1/videos', 'GET /sample', ...(engine === 'tela' ? ['DELETE /v1/videos/job'] : [])]);
    }

    // A single empty inline field can be a placeholder for a separate download.
    content = 'video';
    const data = [{ b64_json: '' }];
    for (const [body, downloads] of [
      [{ data, video_url: '/valid.mp4' }, ['GET /valid.mp4']],
      [{ data, outputs: ['/valid.mp4'] }, ['GET /valid.mp4']],
      [{ video_url: '/valid.mp4', outputs: ['/error.mp4'] }, ['GET /valid.mp4']],
      [{ data: [{ b64_json: valid }], outputs: ['/error.mp4'] }, []],
      [{ video_url: '/fallback' }, ['GET /fallback']],
      [{ video_url: '/download' }, ['GET /download']],
      [{ outputs: ['/no-type'] }, ['GET /no-type']],
      [{ outputs: ['/full.mp4'] }, ['GET /full.mp4']],
      [{ data: [{}], video_url: '/valid.mp4' }, ['GET /valid.mp4']],
      [{ data }, ['GET /v1/videos/job/content']],
      [{ outputs: [] }, ['GET /v1/videos/job/content']],
      [{ outputs: [''] }, ['GET /v1/videos/job/content']],
      [{ data, status: 'queued' }, ['GET /v1/videos/job', 'GET /v1/videos/job/content']],
    ] as const) {
      result = body;
      calls.length = 0;
      await writeFile(target, 'first take');
      const { outputs } = await run();
      assert.equal(outputs.length, 1);
      assert.deepEqual(await readFile(target), VALID_MP4_BUFFER);
      assert.equal(await readFile(second, 'utf8'), 'second take');
      assert.deepEqual(calls, ['POST /v1/videos', ...downloads, ...(engine === 'tela' ? ['DELETE /v1/videos/job'] : [])]);
    }

    // Empty slots on submission can still resolve to a complete batch on the next poll.
    result = { data: [{}, {}], status: 'queued' };
    polled = { data: [{ b64_json: valid }, { b64_json: '', url: '/valid.mp4' }] };
    calls.length = 0;
    const { outputs } = await run();
    assert.deepEqual(outputs.map(output => output.mimeType), ['video/mp4', 'video/mp4']);
    assert.deepEqual(outputs.map(output => output.sourceUrl && new URL(output.sourceUrl).pathname), [undefined, '/valid.mp4']);
    assert.deepEqual(await readFile(target), VALID_MP4_BUFFER);
    assert.deepEqual(await readFile(second), VALID_MP4_BUFFER);
    assert.deepEqual(calls, ['POST /v1/videos', 'GET /v1/videos/job', 'GET /valid.mp4', ...(engine === 'tela' ? ['DELETE /v1/videos/job'] : [])]);

    for (const queued of [false, true]) {
      polled = { outputs: ['other.mp4', '/valid.mp4'] };
      result = queued ? { status: 'queued', outputs: ['/preview.mp4'] } : polled;
      calls.length = 0;
      const batch = await run();
      assert.deepEqual(batch.outputs.map(output => output.savedPath), [target, second]);
      assert.deepEqual(await readFile(target), alternate);
      assert.deepEqual(await readFile(second), VALID_MP4_BUFFER);
      assert.deepEqual(calls, [
        'POST /v1/videos', ...(queued ? ['GET /v1/videos/job'] : []), 'GET /other.mp4', 'GET /valid.mp4',
        ...(engine === 'tela' ? ['DELETE /v1/videos/job'] : []),
      ]);
    }

    polled = { outputs: ['/valid.mp4', '/missing.mp4'] };
    calls.length = 0;
    await assert.rejects(run(), /404/);
    assert.deepEqual(calls, ['POST /v1/videos', 'GET /v1/videos/job', 'GET /valid.mp4', 'GET /missing.mp4']);
    assert.deepEqual(await readFile(target), alternate);
    assert.deepEqual(await readFile(second), VALID_MP4_BUFFER);
  });
}
