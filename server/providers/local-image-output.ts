import { localFailure } from './local-diagnostics.ts';
import { localImageMime } from './local-image-format.ts';
import type { LocalMediaOutput } from './local-video.ts';

export function invalidLocalImage(buffer: Buffer) {
  if (!buffer.length) return true;
  // A proxy can serve an error page with HTTP 200 and an image content type.
  // Check the prefix without requiring a specific codec or rejecting SVG markup.
  const prefix = buffer.toString('utf8', 0, 512).trimStart();
  if (prefix.includes('\0')) return false;
  let content = prefix.replace(/^<\?xml[^>]*>\s*/i, '');
  while (content.startsWith('<!--')) {
    const end = content.indexOf('-->', 4);
    if (end < 0) break;
    content = content.slice(end + 3).trimStart();
  }
  return /^(?:\{|\[|<!doctype\s+html\b|<(?:html|head|body|title|h[1-6]|error)\b)/i.test(content);
}

function invalidOutput() {
  return localFailure(Object.assign(new Error('Local generation completed without usable image output'), {
    code: 'LOCAL_OUTPUT_INVALID',
  }), 'output');
}

export async function readLocalImageOutputs(
  response: Response,
  download: (url: string) => Promise<LocalMediaOutput>,
): Promise<LocalMediaOutput[]> {
  const result = await response.json().catch(error => {
    if (error instanceof SyntaxError) throw invalidOutput();
    throw error;
  }) as { data?: Array<{ b64_json?: string; url?: string } | null> } | null;
  if (!Array.isArray(result?.data) || !result.data.length) throw invalidOutput();

  // Skipping a missing slot would shift later images onto the wrong saved paths.
  const outputs: LocalMediaOutput[] = [];
  for (const item of result.data) {
    let output: LocalMediaOutput;
    if (typeof item?.b64_json === 'string' && item.b64_json) {
      output = { buffer: Buffer.from(item.b64_json, 'base64'), mimeType: 'image/png' };
    } else if (typeof item?.url === 'string' && item.url.trim()) {
      output = await download(item.url);
    } else {
      throw invalidOutput();
    }
    if (invalidLocalImage(output.buffer)) throw invalidOutput();
    outputs.push({ ...output, mimeType: localImageMime(output.buffer) ?? output.mimeType });
  }
  return outputs;
}
