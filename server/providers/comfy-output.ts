import path from 'node:path';
import { classifyDroppedFile } from '../../shared/asset-drop.ts';
import errors from '../../shared/local-image-errors.json' with { type: 'json' };
import { localImageMime } from './local-image-format.ts';
import { localFailure, localResponseError } from './local-diagnostics.ts';
import { isVideoErrorDocument } from './local-video-output.ts';
import { invalidLocalImage } from './local-image-output.ts';

// Both validation details and execution tracebacks can contain inputs. The canvas saves this message.
function numericNodeId(id: unknown): id is string | number {
  return (typeof id === 'string' || typeof id === 'number') && /^\d{1,9}$/.test(String(id));
}

export interface ComfyPromptResponse {
  prompt_id?: string;
  error?: { extra_info?: { node_id?: unknown } };
  node_errors?: Record<string, unknown>;
}

async function readComfyJson(response: Response) {
  return response.json().catch(error => {
    // A gateway can return HTML with HTTP 200. Keep parser excerpts out of canvas errors.
    if (error instanceof SyntaxError) return null;
    throw error;
  });
}

function isRelativeUploadPath(value: unknown): value is string {
  // Check both absolute path styles on every host. A colon alone is valid in a POSIX filename.
  return typeof value === 'string' && value.isWellFormed() && !value.includes('\0')
    && !path.win32.isAbsolute(value) && !value.split(/[\\/]/).includes('..');
}

export async function readComfyUploadName(response: Response) {
  if (!response.ok) {
    await response.body?.cancel();
    throw localResponseError(response.status, `ComfyUI /upload/image failed (HTTP ${response.status})`, 'input');
  }
  const upload = await readComfyJson(response);
  const name: unknown = upload?.name;
  const folder: unknown = upload?.subfolder;
  // Validate without trimming the server-assigned name. A queued graph must use it verbatim.
  if (!isRelativeUploadPath(name) || (folder != null && !isRelativeUploadPath(folder))) return;
  const leaf = name.split(/[\\/]/).at(-1);
  if (!leaf?.trim() || leaf === '.') return;
  return folder ? `${folder}/${name}` : name;
}

export async function readComfyPromptResponse(response: Response): Promise<ComfyPromptResponse> {
  const body = await readComfyJson(response);
  // Keep positive numeric IDs compatible. History needs an encodable, non-empty path segment.
  const id: unknown = body?.prompt_id;
  const value = typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? String(id) : id;
  const prompt_id = typeof value === 'string' && value.trim() && value !== '.' && value !== '..' && value.isWellFormed()
    ? value : undefined;
  return { prompt_id, error: body?.error, node_errors: body?.node_errors };
}

export function comfyPromptNodeLabel(result: ComfyPromptResponse | null) {
  const id = result?.error?.extra_info?.node_id;
  if (numericNodeId(id)) return '#' + id;
  const nodes = result?.node_errors;
  if (!nodes || typeof nodes !== 'object' || Array.isArray(nodes)) return;
  const fallback = Object.keys(nodes).find(numericNodeId);
  if (fallback) return '#' + fallback;
}

export async function readComfyHistoryEntry(response: Response, promptId: string) {
  if (!response.ok) {
    await response.body?.cancel();
    // The polling loop reuses the same credentials for the life of the job.
    if (response.status === 401 || response.status === 403) {
      throw localResponseError(response.status, `Local ComfyUI/FreeVideo /history failed (HTTP ${response.status})`);
    }
    return null;
  }

  // fail-open: retry an incomplete history response on the next poll of the same job.
  const history = (await response.json().catch(() => null)) as Record<string, Record<string, unknown>> | null;
  const entry = history?.[promptId];
  if (!entry || typeof entry !== 'object') return null;

  const status = entry.status as { status_str?: string; completed?: boolean; messages?: unknown[] } | undefined;
  const state = status?.status_str?.toLowerCase();
  if (state === 'error' || state === 'failed') {
    const messages = Array.isArray(status?.messages) ? status.messages : [];
    const event = messages.find(item => Array.isArray(item) && item[0] === 'execution_error');
    const id = Array.isArray(event) ? event[1]?.node_id : undefined;
    const hint = errors.backend_response['en-US'];
    const error = new Error(numericNodeId(id) ? '#' + id + ' · ' + hint : hint);
    throw localFailure(Object.assign(error, { code: 'comfy_execution_failed' }), 'backend_response');
  }
  return { entry, completed: status?.completed === true || state === 'success' };
}

export interface ComfyHistoryOutputItem {
  filename: string;
  subfolder?: string;
  type?: string;
  format?: string;
}

export function extractComfyOutputs(
  historyEntry: Record<string, unknown>,
  preferImages = false,
): ComfyHistoryOutputItem[] {
  const outputsObj = historyEntry.outputs as Record<string, Record<string, unknown>> | undefined;
  if (!outputsObj || typeof outputsObj !== 'object') return [];

  const keys = preferImages
    ? ['images', 'files', 'gifs', 'videos', 'video']
    : ['videos', 'video', 'gifs', 'files', 'images'];

  const found: ComfyHistoryOutputItem[] = [];
  const seen = new Set<string>();
  for (const nodeOut of Object.values(outputsObj)) {
    if (!nodeOut || typeof nodeOut !== 'object') continue;
    for (const k of keys) {
      const list = nodeOut[k];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (!item || typeof item.filename !== 'string') continue;
        const key = `${item.type || 'output'}\0${item.subfolder || ''}\0${item.filename}`;
        if (seen.has(key)) continue;
        seen.add(key);
        found.push(item);
      }
    }
  }
  return found;
}

function inferMimeTypeFromFilename(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return '';
}

// Custom nodes can return previews under video keys and MP4 files under gifs.
// Prefer recognizable signatures over labels, without requiring a particular codec.
function comfyOutputMime(buffer: Buffer, header: string | null, filename: string): string {
  if (!buffer.length) return '';
  const image = localImageMime(buffer);
  if (image) return image;
  const mime = header?.split(';')[0].trim().toLowerCase();
  const label = mime && mime !== 'application/octet-stream' ? mime : inferMimeTypeFromFilename(filename);
  // ISO BMFF also carries AVIF and HEIF. Only treat known movie brands as video.
  if (buffer.toString('latin1', 4, 8) === 'ftyp') {
    const brand = buffer.toString('latin1', 8, 12);
    if (brand === 'qt  ') return 'video/quicktime';
    if (/^(isom|iso[2-9]|mp4[12]|avc1|M4V )$/.test(brand)) return label === 'video/quicktime' ? label : 'video/mp4';
  }
  if (buffer.toString('hex', 0, 4) === '1a45dfa3' && buffer.subarray(0, 128).includes('webm')) return 'video/webm';
  return label;
}

function matchingComfyMime(buffer: Buffer, header: string | null, filename: string, image = false) {
  if (image ? invalidLocalImage(buffer) : isVideoErrorDocument(buffer)) return;
  const mime = comfyOutputMime(buffer, header, filename);
  // Animated GIF is also a video output format in ComfyUI.
  if (mime === 'image/gif') return mime;
  return mime.startsWith(image ? 'image/' : 'video/') ? mime : undefined;
}

const extraSidecars = new Set(['.jsonl', '.xml', '.yaml', '.yml', '.log']);

// ComfyUI can list different media under the same key. Use the history metadata even when /view fails.
function couldBeImage({ filename, format }: ComfyHistoryOutputItem) {
  const kind = classifyDroppedFile(filename, typeof format === 'string' ? format : undefined)?.assetKind;
  if (kind) return kind === 'image';
  // Keep unlabelled candidates in the batch so a failed download cannot shift later frames.
  return !extraSidecars.has(path.extname(filename).toLowerCase());
}

// An error page can have any label, and even the MIME type of the clip. Every video
// container has control bytes in its header, such as sizes and version numbers. Text
// has none, except for the zero next to each Latin character in UTF-16.
function isText(buffer: Buffer) {
  const prefix = buffer.toString('latin1', 0, 512);
  return /^(?:\xff\xfe|\xfe\xff)/.test(prefix) || /^[^\x00-\x08\x0b\x0e-\x1f\x7f]+$/.test(prefix)
    || /^(?:[\t\n\r -~\xa0-\xff]\0)+$/.test(prefix) || /^(?:\0[\t\n\r -~\xa0-\xff])+$/.test(prefix);
}

// The file name or history format says video, whatever the /view response claims to be.
function declaresVideo({ filename, format }: ComfyHistoryOutputItem) {
  const mime = typeof format === 'string' ? format.split(';')[0].trim().toLowerCase() : undefined;
  // ComfyUI also exports animated GIFs as video.
  return /^(?:video\/|image\/gif$)/.test(mime ?? '') || /\.gif$/i.test(filename)
    || classifyDroppedFile(filename)?.assetKind === 'video';
}

// Preview files can expire independently. Only fall back to them if no saved result succeeded.
export async function collectComfyOutputs(
  items: ComfyHistoryOutputItem[], image: boolean, signal: AbortSignal | undefined,
  download: (item: ComfyHistoryOutputItem) => Promise<{ buffer: Buffer; header: string | null; sourceUrl: string }>,
) {
  const saved = items.filter(item => item.type !== 'input' && item.type !== 'temp');
  const previews = items.filter(item => item.type === 'temp');
  let downloadError: Error | undefined, invalidOutput: Error | undefined, previewError: Error | undefined;
  for (const batch of [saved, previews]) {
    const outputs = [];
    let missingOutput: Error | undefined;
    for (const item of batch) {
      const { filename } = item;
      const checkImageSlot = image && couldBeImage(item);
      let file;
      try {
        file = await download(item);
      } catch (error) {
        signal?.throwIfAborted();
        if (!(error instanceof Error)) throw error;
        if (batch === previews) previewError ??= error;
        else downloadError ??= error;
        if (checkImageSlot) missingOutput ??= error;
        continue;
      }
      const { buffer, header, sourceUrl } = file;
      // An empty file can come from a placeholder node, so it is not a failed clip.
      const failedClip = !image && isText(buffer) && (declaresVideo(item) || /^video\//i.test(header?.trim() ?? ''));
      const mimeType = matchingComfyMime(buffer, header, filename, image);
      if (mimeType && !failedClip) {
        outputs.push({ buffer, mimeType, sourceUrl });
        continue;
      }
      const declared = matchingComfyMime(Buffer.from([0]), null, filename, image)
        || matchingComfyMime(Buffer.from([0]), header, '', image);
      if (!declared && matchingComfyMime(buffer, header, filename, !image)) continue;
      const error = Object.assign(new Error('Local generation completed without usable output'), { code: 'LOCAL_OUTPUT_INVALID' });
      if (batch === saved) invalidOutput ??= error;
      const otherMedia = /^(audio|video)\//i.test(header?.trim() ?? '');
      if (checkImageSlot && (declared || (!otherMedia && invalidLocalImage(buffer)))) missingOutput ??= error;
      if (failedClip) missingOutput ??= error;
    }
    if (outputs.length) {
      // The saver numbers files by position. Dropping a failed output would shift later ones.
      if (missingOutput) throw missingOutput;
      return outputs;
    }
  }
  if (downloadError) throw downloadError;
  if (invalidOutput) throw invalidOutput;
  if (previewError) throw previewError;
  const kind = image ? 'image' : 'video';
  throw Object.assign(new Error(`Local generation completed without usable ${kind} output`), { code: 'LOCAL_OUTPUT_INVALID' });
}
