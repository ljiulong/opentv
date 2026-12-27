import { imageAspectRatio } from './image-ratios.ts';
import { compatibleImageCount } from './compatible-image-inputs.ts';
import { canonicalizeImageMode, canonicalizeVideoMode } from './model-capabilities.ts';
import { canvasMediaInputs, getOrderedIncomingEntries, resolveFirstLastFrameEntries } from './node-validation.ts';
import type { CanvasDocument, CanvasNode, StoryEntity } from './types.ts';

export type AlternativeGraph = Pick<CanvasDocument, 'nodes' | 'edges' | 'consistencyLock'>;

export function alternativeSettings({ type, data }: CanvasNode, projectRatio?: CanvasNode['data']['aspectRatio']) {
  if (type === 'image') return { ...data, aspectRatio: imageAspectRatio(data.aspectRatio, projectRatio) };
  if (type === 'video') return { ...data, aspectRatio: data.aspectRatio ?? projectRatio ?? '9:16' };
  return data;
}

export function pendingMediaNodes(canvas?: AlternativeGraph) {
  return new Set(canvas?.nodes.filter(({ type, data }) =>
    ['image', 'video', 'audio', 'editor'].includes(type) && !data.outputAssets?.length &&
    (!data.inputAssets?.length || data.prompt?.trim() || data.dialogueText?.trim() ||
      (type === 'image' && canonicalizeImageMode(data.mode) === 'upscale') ||
      (type === 'video' && ['upscale', 'lipsync', 'video-extend'].includes(canonicalizeVideoMode(data.mode) ?? ''))),
  ).map(node => node.id));
}

export function alternativeInputs(
  node: CanvasNode, canvas?: AlternativeGraph, planned?: ReadonlySet<string>, entities?: readonly StoryEntity[],
  includeOptionalLocks?: boolean,
) {
  planned ??= pendingMediaNodes(canvas);
  const media = canvasMediaInputs(node, getOrderedIncomingEntries(canvas, node.id), planned);
  const { firstFrame, lastFrame } = resolveFirstLastFrameEntries(media.imageEntries);
  const common = { videos: media.directVideoCount, audio: media.directAudioCount };
  if (node.type === 'image') {
    const directImages = compatibleImageCount(node, canvas, planned);
    const total = canvas?.consistencyLock?.locked ? compatibleImageCount(node, canvas, planned, entities) : directImages;
    const lockedImages = (total ?? 0) - (directImages ?? 0);
    const images = (includeOptionalLocks ?? Boolean(directImages)) ? total : directImages;
    return { ...common, images, directImages, lockedImages };
  }
  let images = media.imageEntries.length;
  if (node.type === 'video' && canonicalizeVideoMode(node.data.mode) === 'reference-to-video') {
    images = compatibleImageCount(node, canvas, planned, entities) ?? images;
  }
  return { ...common, images, firstFrame: Boolean(firstFrame), lastFrame: Boolean(lastFrame) };
}
