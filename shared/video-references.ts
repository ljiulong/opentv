import type { CanvasNodeData, ModelDescriptor } from './types.ts';

export type ReferenceProtocol = 'runway-reference' | 'openrouter-reference';
export type ReferenceLink = { kind: 'video' | 'audio'; url: string };
declare module './types.ts' {
  interface CanvasNodeData {
    referenceLinks?: ReferenceLink[];
  }
}
export interface VideoReferences {
  videos: string[];
  audio: string[];
  links: ReferenceLink[];
}
export interface ReferenceReview {
  protocol: ReferenceProtocol;
  channel: string;
  host: string;
  binding: string;
  images: number;
  videos: number;
  audio: number;
}

export function referenceProtocol(value?: string): value is ReferenceProtocol {
  return value === 'runway-reference' || value === 'openrouter-reference';
}

export function singleReferenceProvider(kind?: string) {
  return kind === 'fal' || kind === 'wavespeed';
}

export function referenceImageIssue(data: CanvasNodeData, model: ModelDescriptor | undefined, images: number) {
  if (images < 1) return 'video_ref_missing_image';
  const kind = model?.providerKind ?? data.providerId ?? data.model?.trim().match(/^(fal|wavespeed):/)?.[1];
  const limit = singleReferenceProvider(kind) ? 1 : model?.capabilities?.maxInputImages;
  if (limit !== undefined && images > limit) return limit === 1 ? 'video_ref_single_image' : 'video_ref_unsupported';
}

export function hasReferenceMedia(refs?: VideoReferences) {
  return Boolean(refs && (refs.links.length || refs.videos.length || refs.audio.length));
}

export function unsupportedReferenceOptions(data: Pick<CanvasNodeData, 'negativePrompt' | 'seed'>) {
  return Boolean(data.negativePrompt) || data.seed !== undefined;
}

export function referenceBase(raw: string, protocol: ReferenceProtocol) {
  const url = URL.parse(raw);
  if (!url || url.protocol !== 'https:' || url.username || url.password || /[?#]/.test(url.href)) return;
  const path = url.pathname.replace(/\/+$/, '');
  if (/\/v\d+$/i.test(path) && !path.endsWith('/v1')) return;
  const segments = path.split('/');
  if (segments.at(-1) !== 'v1') {
    if (protocol === 'openrouter-reference' && segments.at(-1) !== 'api') segments.push('api');
    segments.push('v1');
  }
  url.pathname = segments.join('/');
  return url.href;
}

// Direct services have a fixed API root. Never rewrite relay paths or saved credential bindings.
export function compatibleApiBase(raw: string) {
  const host = URL.parse(raw)?.hostname;
  const protocol = host === 'api.dev.runwayml.com' ? 'runway-reference'
    : host === 'openrouter.ai' ? 'openrouter-reference' : undefined;
  if (!protocol) return raw;
  const root = referenceBase(raw, protocol);
  return root === 'https://api.dev.runwayml.com/v1' || root === 'https://openrouter.ai/api/v1' ? root : raw;
}

export function referenceLimits(model: ModelDescriptor) {
  const caps = model.capabilities;
  return {
    images: Math.min(caps?.maxInputImages ?? 0, 9),
    videos: Math.min(caps?.maxInputVideos ?? 0, 3),
    audio: Math.min(caps?.maxInputAudio ?? 0, 3),
  };
}

export function referenceCounts(images: number, refs: VideoReferences) {
  return {
    images,
    videos: refs.videos.length + refs.links.filter(link => link.kind === 'video').length,
    audio: refs.audio.length + refs.links.filter(link => link.kind === 'audio').length,
  };
}

export function validReferenceLinks(links: ReferenceLink[]) {
  return Array.isArray(links) && links.every(link => {
    if (!link || !['video', 'audio'].includes(link.kind) || typeof link.url !== 'string' ||
        link.url.length > 2048 || !/^https:\/\//i.test(link.url) || /[\s#\\]/.test(link.url)) return false;
    const url = URL.parse(link.url);
    return url && !url.username && !url.password && !url.port;
  });
}

export function referenceLinkIssue(model?: ModelDescriptor) {
  switch (model?.compatible?.protocol) {
    case 'openrouter-reference': return 'video_ref_https';
    case 'runway-reference': return 'video_ref_local';
    default: return 'video_ref_unsupported';
  }
}

export function referenceIssue(model: ModelDescriptor | undefined, images: number, refs: VideoReferences) {
  if (!validReferenceLinks(refs.links)) return referenceLinkIssue(model);
  const counts = referenceCounts(images, refs);
  if (!model || !referenceProtocol(model.compatible?.protocol) || model.available === false ||
      !model.supportedModes?.includes('reference-to-video')) return 'video_ref_unsupported';
  if (model.compatible.protocol === 'openrouter-reference' && (refs.videos.length || refs.audio.length)) return 'video_ref_https';
  const limits = referenceLimits(model);
  if (images > limits.images || counts.videos > limits.videos || counts.audio > limits.audio ||
      !(images || counts.videos || counts.audio)) return 'video_ref_unsupported';
}
