import { isSafeRelativeAssetPath } from '../../shared/asset-urls.ts';
import type { ImageExpand } from '../../shared/image-expand.ts';
import { NodeValidationError, normalizeImageMode } from '../../shared/node-validation.ts';
import type { AspectRatio, AssetRef, CanvasNode } from '../../shared/types.ts';
import type { explicitFrameIssue } from '../../shared/video-frames.ts';
import { resolveInputAsset, type ProjectAccess } from '../projects/source-access.ts';
import type { ProjectStore } from '../projects/store.ts';

export { plannedInputPaths } from '../../shared/video-frames.ts';

export interface ImageEditInputs {
  resolvedMask?: { path: string; route: string };
  expandInput?: { path: string; expand: ImageExpand };
}

export interface NodeModelValidationContext extends ImageEditInputs {
  videoInputs?: { image?: string; lastImage?: string; referenceImages: string[]; video?: string; references?: import('../../shared/video-references.ts').VideoReferences };
  referenceReview?: import('../../shared/video-references.ts').ReferenceReview;
  requireProvider?: boolean;
  imagePaths?: string[];
  consistencyImagePaths?: string[];
  missingImageInput?: boolean;
  aspectRatio?: AspectRatio;
  mode?: string;
  audioTrackKind?: 'voiceover' | 'bgm' | 'sfx';
  frameIssue?: ReturnType<typeof explicitFrameIssue>;
  hasFirstFrame?: boolean;
  hasLastFrame?: boolean;
  hasReferenceImages?: boolean;
  hasVideoInput?: boolean;
  hasAudioInput?: boolean;
}

/** How a generated picture came about, as recorded in the asset index. */
export function imageOrigin(model: string | undefined, result: { providerId?: string; imageEdited?: boolean },
  imageMode: string, inputs: NodeModelValidationContext) {
  if (!model) return;
  const edited = result.imageEdited ?? (imageMode === 'image-to-image' || !!inputs.imagePaths?.length ||
    !!inputs.consistencyImagePaths?.length);
  const mode = model === 'local:previous-frame' ? 'extracted-frame' as const
    : imageMode === 'upscale' ? 'upscale' as const
    : edited ? 'image-to-image' as const : 'text-to-image' as const;
  return { model, providerId: result.providerId, mode };
}

interface DirectImage { path: string; ref: AssetRef }

async function resolveImageMask(store: ProjectStore, projectId: string, node: CanvasNode,
  first: AssetRef | undefined, paths: ReadonlySet<string>, canAccessProject?: ProjectAccess) {
  const mask = node.data.imageMask;
  if (node.type !== 'image' || mask === undefined) return;
  if (!mask || !isSafeRelativeAssetPath(mask.relativePath) || !mask.relativePath.startsWith('assets/') ||
      !mask.route || !first || mask.source !== first.relativePath || mask.sourceProjectId !== first.sourceProjectId ||
      mask.imageCount !== paths.size || [...paths].some(path => path.startsWith('__planned_image__:')) ||
      !node.data.providerId || !node.data.model ||
      normalizeImageMode(node.data.mode) !== 'image-to-image') {
    throw new NodeValidationError('Check the source and reattach the PNG mask.');
  }
  return { path: await resolveInputAsset(store, projectId, mask.relativePath, canAccessProject), route: mask.route };
}

/** The padded original, while it is still the first input. Replacing that input ends the expansion. */
function resolveExpandInput(node: CanvasNode, first?: DirectImage) {
  const expand = node.data.imageExpand;
  if (!expand || !first || first.ref.sourceProjectId || first.ref.relativePath !== expand.source ||
      normalizeImageMode(node.data.mode) !== 'image-to-image') return;
  return { path: first.path, expand };
}

export async function resolveEditInputs(store: ProjectStore, projectId: string, node: CanvasNode,
  first: DirectImage | undefined, paths: ReadonlySet<string>, canAccessProject?: ProjectAccess): Promise<ImageEditInputs> {
  return {
    resolvedMask: await resolveImageMask(store, projectId, node, first?.ref, paths, canAccessProject),
    expandInput: resolveExpandInput(node, first),
  };
}
