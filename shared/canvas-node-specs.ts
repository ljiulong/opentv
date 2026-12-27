import { atlasUpscaler } from './atlas-upscaler.ts';
import { compatibleVideoResolution } from './compatible-provider.ts';
import { imageAspectRatio } from './image-ratios.ts';
import { compatibleVideoModel } from './media-model.ts';
import { getOrderedIncomingEntries } from './media-refs.ts';
import {
  findResolutionMatch,
  getActiveImageProfiles,
  getAllowedAspectRatios,
  getAllowedDurations,
  getAllowedResolutions,
  isModelAvailable,
  matchOpenDesignModel,
  normalizeImageResolution,
  pickClosestDuration,
} from './model-capabilities.ts';
import { atlasUpscalerForNode, findCuratedModel, resolveModelAlias } from './model-presets.ts';
import {
  canvasMediaInputs,
  normalizeAudioMode,
  normalizeImageMode,
  resolveCanvasVideoMode,
  type NormalizedImageMode,
} from './node-validation.ts';
import type {
  AspectRatio,
  CanvasDocument,
  CanvasNode,
  CanvasNodeData,
  ModelDescriptor,
  StoryEntity,
} from './types.ts';
import { videoUpscaleProtocol } from './video-upscale.ts';

export function findModelDescriptorForNode(
  modality: 'image' | 'video' | 'audio',
  nodeData: Pick<CanvasNodeData, 'model' | 'providerId' | 'mode' | 'audioTrackKind'>,
  resolved?: ModelDescriptor,
  catalog?: readonly ModelDescriptor[],
): ModelDescriptor | undefined {
  if (resolved && resolved.modality === modality) return resolved;
  const rawModel = nodeData.model?.trim() ?? '';
  if (!rawModel) {
    return nodeData.providerId && catalog?.length
      ? catalog.find((m) => m.modality === modality && m.providerId === nodeData.providerId && m.compatible?.providerDefault)
      : undefined;
  }
  const resolvedId = resolveModelAlias(rawModel);
  const lowerRaw = rawModel.toLowerCase();
  const lowerResolved = resolvedId.toLowerCase();
  const matchesId = (m: ModelDescriptor) =>
    m.id === rawModel ||
    m.id === resolvedId ||
    m.id.toLowerCase() === lowerRaw ||
    m.id.toLowerCase() === lowerResolved ||
    Boolean(m.aliases?.some((a) => a.toLowerCase() === lowerRaw || a.toLowerCase() === lowerResolved));
  if (catalog?.length) {
    const pool = catalog.filter((m) => m.modality === modality);
    const direct = nodeData.providerId
      ? pool.find((m) => m.providerId === nodeData.providerId && matchesId(m))
      : pool.find((m) => isModelAvailable(m) && matchesId(m)) ?? pool.find(matchesId);
    if (direct) return direct;
    if (!nodeData.providerId || nodeData.providerId === 'atlascloud' || nodeData.providerId === 'opendesign-account') {
      const mapped = matchOpenDesignModel(
        rawModel,
        resolvedId,
        modality,
        pool.filter((m) => m.providerKind === 'opendesign-account'),
        { mode: nodeData.mode, audioTrackKind: nodeData.audioTrackKind },
      );
      if (mapped) return mapped;
    }
  }
  const curated = findCuratedModel(resolvedId) ?? findCuratedModel(rawModel);
  return curated?.modality === modality ? curated : undefined;
}

export interface ResolveEffectiveNodeSpecsOptions {
  canvas?: CanvasDocument;
  model?: ModelDescriptor;
  catalog?: readonly ModelDescriptor[];
  entities?: readonly StoryEntity[];
  projectAspectRatio?: AspectRatio;
  plannedUpstreamNodeIds?: ReadonlySet<string>;
  preserveInvalidSaved?: boolean;
}

export interface EffectiveNodeSpecs {
  mode?: string;
  aspectRatio?: AspectRatio;
  resolution?: string;
  durationSec?: number;
}

function resolveAspectFallback(
  saved: AspectRatio | undefined,
  allowedRatios: string[],
  rawDefRatio: string | undefined,
  projectAspectRatio: AspectRatio | undefined,
  preserveInvalidSaved: boolean,
): AspectRatio {
  if (saved === '2.39:1') return '2.39:1';
  const defRatio = rawDefRatio === 'adaptive' ? 'auto' : rawDefRatio;
  if (saved !== undefined && (!allowedRatios.length || allowedRatios.includes(saved) || preserveInvalidSaved)) {
    return saved;
  }
  const baseRatio = projectAspectRatio ?? '9:16';
  if (saved === undefined && (!allowedRatios.length || allowedRatios.includes(baseRatio))) {
    return baseRatio;
  }
  if (defRatio && (!allowedRatios.length || allowedRatios.includes(defRatio))) {
    return defRatio as AspectRatio;
  }
  if (projectAspectRatio && (!allowedRatios.length || allowedRatios.includes(projectAspectRatio))) {
    return projectAspectRatio;
  }
  return (allowedRatios[0] as AspectRatio | undefined) ?? baseRatio;
}

export function resolveEffectiveNodeSpecs(
  node: CanvasNode,
  options: ResolveEffectiveNodeSpecsOptions = {},
): EffectiveNodeSpecs {
  const { canvas, catalog, projectAspectRatio, plannedUpstreamNodeIds, preserveInvalidSaved = false } = options;

  if (node.type === 'audio') {
    const model = findModelDescriptorForNode('audio', node.data, options.model, catalog);
    const mode = normalizeAudioMode(node.data.mode, node.data.audioTrackKind, node.data.model);
    const durationSec = node.data.durationSec ?? model?.capabilities?.defaultDuration;
    return durationSec !== undefined ? { mode, durationSec } : { mode };
  }

  if (node.type === 'image') {
    const model = findModelDescriptorForNode('image', node.data, options.model, catalog);
    const caps = model?.capabilities;
    const upscaler = atlasUpscalerForNode('image', node.data, catalog) ?? atlasUpscaler(model);
    const strict = Boolean(caps?.strictImageSize);
    const incoming = getOrderedIncomingEntries(canvas, node.id);
    const media = canvasMediaInputs(node, incoming, plannedUpstreamNodeIds);
    const baseMode = normalizeImageMode(node.data.mode, model?.id ?? node.data.model);
    const mode: NormalizedImageMode =
      strict && baseMode === 'text-to-image' && media.imageEntries.length > 0 ? 'image-to-image' : baseMode;

    const allowedRatios = getAllowedAspectRatios('image', model, mode);
    const { defaultProfile } = getActiveImageProfiles(model, mode);
    const rawDefRatio = defaultProfile?.aspectRatio ?? caps?.defaultAspectRatio;

    let aspectRatio: AspectRatio;
    if (node.data.aspectRatio === '2.39:1') {
      aspectRatio = '2.39:1';
    } else if (strict) {
      const candidate = imageAspectRatio(node.data.aspectRatio, projectAspectRatio);
      const defRatio = rawDefRatio === 'adaptive' ? 'auto' : rawDefRatio;
      const fixed = allowedRatios.find((r) => r !== 'auto');
      aspectRatio =
        !allowedRatios.length || allowedRatios.includes(candidate) || (preserveInvalidSaved && node.data.aspectRatio !== undefined)
          ? candidate
          : (((defRatio && allowedRatios.includes(defRatio) ? defRatio : fixed || allowedRatios[0]) ?? candidate) as AspectRatio);
    } else {
      aspectRatio = resolveAspectFallback(
        node.data.aspectRatio,
        allowedRatios,
        rawDefRatio,
        projectAspectRatio,
        preserveInvalidSaved,
      );
    }

    if (upscaler || mode === 'upscale' || model?.providerKind === 'runway') {
      const resolution = node.data.resolution ?? (upscaler?.capabilities?.outscales?.length ? undefined : caps?.defaultResolution);
      return resolution ? { mode, aspectRatio, resolution } : { mode, aspectRatio };
    }
    if (strict && caps?.omitSizeOnAuto && aspectRatio === 'auto') {
      return { mode, aspectRatio };
    }

    const allowedRes = getAllowedResolutions('image', model, aspectRatio, mode);
    let resolution: string | undefined;
    if (node.data.resolution !== undefined) {
      const matched = findResolutionMatch(allowedRes, normalizeImageResolution(node.data.resolution));
      if (matched) resolution = matched;
      else if (!model || preserveInvalidSaved) resolution = node.data.resolution;
    }
    if (resolution === undefined) {
      const profileMatches = !strict || defaultProfile?.aspectRatio === aspectRatio;
      resolution =
        findResolutionMatch(allowedRes, profileMatches ? defaultProfile?.resolution : undefined) ??
        findResolutionMatch(allowedRes, caps?.defaultResolution) ??
        caps?.defaultResolution ??
        allowedRes[0] ??
        '2K';
    }
    return { mode, aspectRatio, ...(resolution ? { resolution } : {}) };
  }

  if (node.type === 'video') {
    const model = findModelDescriptorForNode('video', node.data, options.model, catalog);
    const compatModel =
      compatibleVideoModel(catalog, node.data.model, node.data.providerId) ??
      (model?.compatible ? model : undefined);
    const caps = model?.capabilities;
    const incoming = getOrderedIncomingEntries(canvas, node.id);
    const media = canvasMediaInputs(node, incoming, plannedUpstreamNodeIds);
    const hasDirectOrConnectedImage =
      media.imageEntries.length > 0 ||
      incoming.some(({ source }) => source.type === 'image' || source.type === 'stage3d');
    const hasDirectOrConnectedVideo =
      media.directVideoCount > 0 ||
      incoming.some(({ source }) => source.type === 'video' || source.type === 'editor');
    const mode = resolveCanvasVideoMode(
      canvas,
      node,
      hasDirectOrConnectedImage,
      compatModel,
      hasDirectOrConnectedVideo,
      catalog,
    );
    const upscaler =
      atlasUpscalerForNode('video', node.data, catalog) ??
      atlasUpscaler(model) ??
      (videoUpscaleProtocol(model?.id ?? node.data.model) ? model : undefined);

    const allowedRatios = getAllowedAspectRatios('video', model, mode);
    const aspectRatio = resolveAspectFallback(
      node.data.aspectRatio,
      allowedRatios,
      caps?.defaultAspectRatio,
      projectAspectRatio,
      preserveInvalidSaved,
    );

    if (upscaler || mode === 'upscale') {
      const resolution =
        node.data.resolution ??
        (upscaler?.capabilities?.outscales?.length
          ? undefined
          : (upscaler?.capabilities?.defaultResolution ?? caps?.defaultResolution));
      return resolution ? { mode, aspectRatio, resolution } : { mode, aspectRatio };
    }

    const allowedRes = getAllowedResolutions('video', model, aspectRatio, mode);
    let resolution: string | undefined;
    if (node.data.resolution !== undefined) {
      const matched = findResolutionMatch(allowedRes, node.data.resolution);
      if (matched) resolution = matched;
      else if (!model || preserveInvalidSaved) resolution = node.data.resolution;
    }
    if (resolution === undefined) {
      const compatRes = model?.providerKind === 'openai-compatible' ? compatibleVideoResolution(model) : undefined;
      resolution =
        compatRes ??
        (allowedRes.length ? findResolutionMatch(allowedRes, '720p') : '720p') ??
        findResolutionMatch(allowedRes, caps?.defaultResolution) ??
        caps?.defaultResolution ??
        allowedRes[0] ??
        '720p';
    }

    const hasModelDurations = Boolean(caps?.durations?.length);
    const allowedDurations = getAllowedDurations(model);
    let durationSec: number;
    if (node.data.durationSec !== undefined) {
      if (
        !hasModelDurations ||
        allowedDurations.includes(node.data.durationSec) ||
        preserveInvalidSaved
      ) {
        durationSec = node.data.durationSec;
      } else {
        durationSec = pickClosestDuration(allowedDurations, node.data.durationSec, caps?.defaultDuration);
      }
    } else if (model?.compatible?.protocol === 'runway-video' && caps?.defaultDuration !== undefined) {
      durationSec = caps.defaultDuration;
    } else if (!hasModelDurations || allowedDurations.includes(5)) {
      durationSec = 5;
    } else {
      durationSec = pickClosestDuration(allowedDurations, 5, caps?.defaultDuration);
    }

    return { mode, aspectRatio, resolution, durationSec };
  }

  return node.data.mode ? { mode: node.data.mode } : {};
}
