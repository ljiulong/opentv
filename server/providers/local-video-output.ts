import { resolveMediaBinaries } from '../media/ffmpeg.ts';
import { inspectLocalVideoOutput } from '../media/validate-media.ts';
import { localFailure, localResponseError } from './local-diagnostics.ts';
import type { LocalMediaOutput } from './local-video.ts';

function invalidVideoError(message = 'Local H3 returned an empty video file.') {
  const error = Object.assign(new Error(message), { code: 'LOCAL_OUTPUT_INVALID' });
  return localFailure(error, 'output');
}

export function requireVideoBytes(buffer: Buffer) {
  if (!buffer.length) throw invalidVideoError();
  return buffer;
}

export function isVideoErrorDocument(buffer: Buffer) {
  // A proxy can return a document with HTTP 200 and even a video MIME type.
  // Check only the prefix, without decoding the clip or restricting its container.
  const prefix = buffer.toString('utf8', 0, 512).trimStart();
  return !prefix.includes('\0') && /^(?:\{|\[|<[a-z!?])/i.test(prefix);
}

async function validateVideo(buffer: Buffer, signal?: AbortSignal) {
  signal?.throwIfAborted();
  requireVideoBytes(buffer);
  // Metadata alone cannot prove that a clip contains decodable frames.
  const { ffmpeg, ffprobe } = await resolveMediaBinaries();
  signal?.throwIfAborted();
  if (!ffmpeg) {
    throw localFailure(Object.assign(new Error('Install FFmpeg or set FFMPEG_PATH to verify local video downloads.'), {
      code: 'FFMPEG_UNAVAILABLE',
    }), 'output');
  }
  let check;
  try {
    check = await inspectLocalVideoOutput(buffer, { ffmpeg, ffprobe }, signal);
  } catch {
    signal?.throwIfAborted();
    throw invalidVideoError('Could not check the downloaded video. Check temporary storage and retry.');
  }
  signal?.throwIfAborted();
  if (!check.ok) throw invalidVideoError('Cannot decode local video. Check the output and FFmpeg codec support.');
}

export interface LocalVideoJob {
  id?: string;
  status?: unknown;
  url?: string;
  video_url?: string;
  output_url?: string;
  outputs?: string[];
  data?: Array<{ b64_json?: string; url?: string } | null>;
  error?: unknown;
}

function readVideoItems(job: LocalVideoJob) {
  const items: Array<string | { buffer: Buffer; mimeType: string }> = [];
  const data = Array.isArray(job.data) ? job.data : [];
  for (const item of data) {
    if (typeof item?.b64_json === 'string' && item.b64_json) {
      items.push({ buffer: Buffer.from(item.b64_json, 'base64'), mimeType: 'video/mp4' });
    } else if (typeof item?.url === 'string' && item.url.trim()) {
      items.push(item.url);
    }
  }
  // All placeholders can still be waiting for polling or a separate download.
  // Once a result is present, skipping any slot would shift later files.
  if (items.length) {
    if (items.length !== data.length) throw invalidVideoError();
    return items;
  }

  // Keep the existing precedence for jobs that expose more than one result shape.
  const single = job.url || job.video_url || job.output_url;
  const urls = single ? [single] : job.outputs;
  if (!Array.isArray(urls) || urls.every(url => url == null || url === '')) return [];
  if (urls.some(url => typeof url !== 'string' || !url.trim())) {
    throw invalidVideoError('Local H3 returned an incomplete video URL list.');
  }
  return urls;
}

export async function readDirectVideoOutputs(
  job: LocalVideoJob, engine: 'SGLang' | 'Tela', baseUrl: string, signal: AbortSignal | undefined,
  download: (url: string, sameOrigin: boolean) => Promise<Response>,
) {
  const videos = readVideoItems(job);
  if (!videos.length) return null;
  const base = new URL(baseUrl + '/');
  const outputs: LocalMediaOutput[] = [];
  for (const video of videos) {
    signal?.throwIfAborted();
    if (typeof video !== 'string') {
      await validateVideo(video.buffer, signal);
      outputs.push(video);
      continue;
    }
    const url = new URL(video, base);
    const response = await download(url.href, url.origin === base.origin);
    if (!response.ok) {
      await response.body?.cancel();
      throw localResponseError(response.status, `Failed to download ${engine} video (${response.status})`, 'output');
    }
    outputs.push(await readLocalVideoDownload(response, url.href, signal));
  }
  signal?.throwIfAborted();
  return outputs;
}

const binaryVideoTypes = new Set([
  'application/octet-stream', 'application/x-octet-stream', 'binary/octet-stream', 'application/binary',
  'application/x-binary', 'application/mp4', 'application/ogg', 'application/x-matroska',
  'application/download', 'application/x-download', 'application/force-download',
]);

export async function readLocalVideoDownload(response: Response, sourceUrl: string, signal?: AbortSignal) {
  const mimeType = response.headers.get('content-type')?.split(';')[0].trim() || 'video/mp4';
  if (!/^video\//i.test(mimeType) && !binaryVideoTypes.has(mimeType.toLowerCase())) {
    await response.body?.cancel();
    throw invalidVideoError('Local H3 returned an incompatible video content type.');
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  // These requests fetch whole files. A 206 is usable only if it covers every byte.
  if (response.status === 206) {
    const range = /^bytes 0-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range') ?? '');
    if (!range || Number(range[1]) !== buffer.length - 1 || Number(range[2]) !== buffer.length) {
      throw invalidVideoError('Local H3 returned an incomplete video download.');
    }
  }
  await validateVideo(buffer, signal);
  return { buffer, mimeType, sourceUrl };
}
