import { videoUpscaleProtocol } from './video-upscale.ts';
import { compatibleVideoModel } from './media-model.ts';
import { collectConsumedNodeMediaRefs } from './node-validation.ts';
import { findModelDescriptorForNode, resolveEffectiveNodeSpecs } from './canvas-node-specs.ts';
import type { CanvasDocument, CanvasNode, ModelDescriptor, ProjectMetadata, VideoOrder } from './types.ts';

type ProjectInputs = Pick<ProjectMetadata, 'aspectRatio' | 'entities'>;

declare module './types.ts' {
  interface CanvasNodeData {
    videoOrderCheck?: { orderId: string; jobId: string };
  }

  interface VideoOrder {
    /** Request settings at submission. See `videoOrderInputKey`. */
    inputKey?: string;
    /** Job ID of a new order the user confirmed while this one was still unconfirmed.
     * This order stays recoverable, but runs no longer check it and its video
     * does not replace the newer result. */
    supersededBy?: string;
    batch?: {
      id: string;
      index: number;
      total: number;
      attempt: number;
      key: string;
      inputFingerprint: string;
      requestFingerprint: string;
      firstSubmittedAt: number;
      requestBody?: string;
      replaces?: string;
      awaitingDelivery?: boolean;
    };
    replacementAttempts?: Record<string, string>;
  }
}

export const VIDEO_REPLAY_WINDOW_MS = 86_400_000;

export function expiredVideoSubmission(order: VideoOrder) {
  return Boolean(order.batch && !order.taskId && order.status === 'pending' &&
    Date.now() - order.batch.firstSubmittedAt >= VIDEO_REPLAY_WINDOW_MS);
}

// The order a run checks for this node. A superseded order stays recoverable
// from Jobs, but runs no longer check it.
export function outstandingVideoOrder(project: Pick<ProjectMetadata, 'videoOrders'>, canvasId: string, nodeId: string) {
  return project.videoOrders?.findLast(order => order.canvasId === canvasId && order.nodeId === nodeId &&
    !order.supersededBy && (order.status === 'pending' || order.status === 'succeeded'));
}

// A workflow can wait on an earlier receipt after the checking job has expired.
export function videoOrderOwner(order: VideoOrder, data: CanvasNode['data']) {
  const check = data.videoOrderCheck;
  return check?.orderId === order.id ? check.jobId : order.jobId ?? order.id;
}

type OrderInputs = Pick<VideoOrder, 'compatible' | 'inputKey'> &
  Partial<Pick<VideoOrder, 'taskId' | 'waitTimedOut'>> & {
    take: Pick<VideoOrder['take'], 'modelId' | 'mode' | 'durationSec' | 'resolution' | 'aspectRatio'>;
  };

export function isVideoEditOrder(order?: OrderInputs) {
  return order?.compatible?.protocol === 'openai-videos' && order.take?.mode === 'video-to-video';
}

// The saved edit supplies the planned output. Keep it in the execution scope and
// bind any sibling's review to that receipt, without preflighting the new draft.
export function workflowEditOrders(project: Pick<ProjectMetadata, 'videoOrders'> | undefined,
  canvasId: string, nodes: readonly CanvasNode[]) {
  const orders = new Map<string, string>();
  if (!project?.videoOrders?.length) return orders;
  for (const node of nodes) {
    if (node.type !== 'video') continue;
    const order = outstandingVideoOrder(project, canvasId, node.id);
    if (order && isVideoEditOrder(order)) orders.set(node.id, order.id);
  }
  return orders;
}

function modelKey(model?: string) {
  return model?.trim().replace(/^opendesign:/i, '').toLowerCase() || undefined;
}

function hashReferenceLinks(links: CanvasNode['data']['referenceLinks']) {
  return Array.isArray(links) ? links.map((link, index) => {
    let hash = 2166136261;
    for (const c of String(link?.url)) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
    return [index, link?.kind, hash];
  }) : [];
}

function legacyVideoOrderInputKey(project: ProjectInputs, canvas: CanvasDocument | undefined, node: CanvasNode, edit = false): string {
  if (edit && !node.data.mode?.trim()) node = { ...node, data: { ...node.data, mode: 'video-to-video' } };
  const { model, mode, durationSec, resolution, aspectRatio, generateAudio } = node.data;
  const media = collectConsumedNodeMediaRefs(canvas, node, { entities: edit ? undefined : project.entities })
    .map(ref => [ref.sourceProjectId ?? '', ref.kind, ref.relativePath]);
  const links = hashReferenceLinks(node.data.referenceLinks);
  return JSON.stringify([
    modelKey(model) ?? '', mode?.trim().toLowerCase() ?? '', durationSec ?? 5, resolution?.trim().toLowerCase() ?? '',
    aspectRatio ?? project.aspectRatio ?? '9:16', media, generateAudio ?? false, ...(links.length ? [links] : []),
  ]);
}

/**
 * Request settings that change what a video order generates: model, mode,
 * duration, resolution, aspect ratio, native audio and the consumed frames or reference media.
 * The prompt is excluded, so a rerun with an edited prompt still only checks the
 * original order. The key is stored on the order and compared on the next run.
 */
export function videoOrderInputKey(
  project: ProjectInputs,
  canvas: CanvasDocument | undefined,
  node: CanvasNode,
  edit = false,
  models?: readonly ModelDescriptor[],
  fallbackTake?: OrderInputs['take'],
  resolvedModel?: ModelDescriptor,
): string {
  // A receipt identifies the original operation even if the catalog is now unavailable.
  if (edit) return legacyVideoOrderInputKey(project, canvas, node, true);
  const { model, mode, durationSec, resolution, aspectRatio, generateAudio } = node.data;
  const sameTakeModel = Boolean(fallbackTake && (!model?.trim() || modelKey(model) === modelKey(fallbackTake.modelId)));
  const lookupModelId = !model?.trim() ? (fallbackTake?.modelId ?? resolvedModel?.id) : model;
  const lookupData = lookupModelId !== model ? { ...node.data, model: lookupModelId } : node.data;
  const lookupNode = lookupData !== node.data ? { ...node, data: lookupData } : node;
  const descriptor = findModelDescriptorForNode('video', lookupData, resolvedModel, models);
  const compatModel =
    compatibleVideoModel(models, lookupData.model, lookupData.providerId) ??
    (resolvedModel?.compatible ? resolvedModel : undefined);
  const priorTake = !descriptor && sameTakeModel ? fallbackTake : undefined;
  const specs = resolveEffectiveNodeSpecs(lookupNode, {
    canvas,
    model: descriptor,
    catalog: models,
    entities: project.entities,
    projectAspectRatio: project.aspectRatio,
    preserveInvalidSaved: true,
  });
  const media = collectConsumedNodeMediaRefs(canvas, lookupNode, {
    entities: project.entities,
    model: compatModel,
    catalog: models,
  }).map(ref => [ref.sourceProjectId ?? '', ref.kind, ref.relativePath]);
  const protocol = videoUpscaleProtocol(model);
  if (protocol) {
    // Keep signed URLs out of receipts. The server separately binds the full URL to confirmation.
    let link = 0;
    const url = protocol === 'openrouter-video-upscale' && typeof node.data.videoUpscaleUrl === 'string' ? node.data.videoUpscaleUrl : '';
    for (const char of url) link = Math.imul(link ^ char.charCodeAt(0), 16777619) >>> 0;
    return JSON.stringify([node.data.providerId, protocol, model, mode, resolution, node.data.outscale, 'source', media, link]);
  }
  const links = hashReferenceLinks(node.data.referenceLinks);
  const effectiveMode = (mode?.trim() || (specs.mode ?? priorTake?.mode) || '').toLowerCase();
  const effectiveDuration = durationSec ?? (descriptor ? specs.durationSec : priorTake?.durationSec) ?? 5;
  const effectiveResolution = (resolution?.trim() || (descriptor ? specs.resolution : priorTake?.resolution) || '').toLowerCase();
  const effectiveAspect = aspectRatio ?? (descriptor ? specs.aspectRatio : priorTake?.aspectRatio) ?? project.aspectRatio ?? '9:16';
  return JSON.stringify([
    modelKey(model) ?? '', effectiveMode, effectiveDuration, effectiveResolution,
    effectiveAspect, media, generateAudio ?? false, ...(links.length ? [links] : []),
  ]);
}

function matchesLegacyUnfilledOrderKey(
  order: OrderInputs,
  project: ProjectInputs,
  canvas: CanvasDocument | undefined,
  node: CanvasNode,
  edit: boolean,
  currentKey: string,
): boolean {
  if (!order.inputKey || videoUpscaleProtocol(node.data.model)) return false;
  let parsed: unknown;
  let currentParsed: unknown;
  try {
    parsed = JSON.parse(order.inputKey);
    currentParsed = JSON.parse(currentKey);
  } catch {
    // fail-open: malformed legacy inputKey cannot match pre-upgrade tuple
    return false;
  }
  if (!Array.isArray(parsed) || parsed.length < 7 || !Array.isArray(currentParsed) || currentParsed.length < 7) return false;
  const isLegacyUnfilled =
    parsed[1] === '' ||
    (parsed[3] === '' && (Boolean(order.take?.resolution) || Boolean(currentParsed[3]))) ||
    (parsed[2] === 5 && order.take?.durationSec !== undefined && order.take.durationSec !== 5) ||
    (!node.data.aspectRatio && parsed[4] !== currentParsed[4] && Boolean(order.take?.aspectRatio && currentParsed[4] === order.take.aspectRatio));
  if (!isLegacyUnfilled) return false;
  if (JSON.stringify(currentParsed[5]) !== JSON.stringify(parsed[5])) return false;
  if (order.take?.mode && typeof currentParsed[1] === 'string' && currentParsed[1] !== order.take.mode.trim().toLowerCase()) return false;
  if (order.take?.aspectRatio && typeof currentParsed[4] === 'string' && currentParsed[4] !== order.take.aspectRatio) return false;
  const { mode, durationSec, resolution, aspectRatio } = node.data;
  if (mode?.trim() && order.take?.mode && mode.trim().toLowerCase() !== order.take.mode.trim().toLowerCase()) return false;
  if (durationSec !== undefined && order.take?.durationSec !== undefined && durationSec !== order.take.durationSec) return false;
  if (resolution?.trim() && order.take?.resolution?.trim() && resolution.trim().toLowerCase() !== order.take.resolution.trim().toLowerCase()) return false;
  if (aspectRatio !== undefined && order.take?.aspectRatio !== undefined && aspectRatio !== order.take.aspectRatio) return false;
  return (
    order.inputKey === legacyVideoOrderInputKey(project, canvas, node, edit) ||
    order.inputKey === videoOrderInputKey(project, canvas, node, edit)
  );
}

/**
 * Whether the node now requests something other than the order. Orders created
 * before the key was stored only compare an explicitly selected model.
 */
export function videoOrderInputsChanged(
  order: OrderInputs,
  project: ProjectInputs,
  canvas: CanvasDocument | undefined,
  node: CanvasNode,
  models?: readonly ModelDescriptor[],
  resolvedModel?: ModelDescriptor,
): boolean {
  // The client receives a reconciliation hint instead of the private batch.
  if (order.taskId === '' && order.waitTimedOut === 'needs_reconciliation') return true;
  if (order.compatible && node.data.providerId && node.data.providerId !== order.compatible.providerId) return true;
  if (order.inputKey) {
    const edit = isVideoEditOrder(order);
    const currentKey = videoOrderInputKey(project, canvas, node, edit, models, order.take, resolvedModel);
    if (order.inputKey === currentKey) return false;
    return !matchesLegacyUnfilledOrderKey(order, project, canvas, node, edit, currentKey);
  }
  const current = modelKey(node.data.model);
  return Boolean(current && current !== modelKey(order.take?.modelId));
}
