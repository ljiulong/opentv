import { videoUpscaleProtocol } from './video-upscale.ts';
import { collectConsumedNodeMediaRefs } from './node-validation.ts';
import type { CanvasDocument, CanvasNode, ProjectMetadata, VideoOrder } from './types.ts';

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

type OrderInputs = Pick<VideoOrder, 'compatible' | 'inputKey'> & Partial<Pick<VideoOrder, 'taskId' | 'waitTimedOut'>> & { take: Pick<VideoOrder['take'], 'modelId' | 'mode'> };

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

/**
 * Request settings that change what a video order generates: model, mode,
 * duration, resolution, aspect ratio, native audio and the consumed frames or reference media.
 * The prompt is excluded, so a rerun with an edited prompt still only checks the
 * original order. The key is stored on the order and compared on the next run.
 */
export function videoOrderInputKey(project: ProjectInputs, canvas: CanvasDocument | undefined, node: CanvasNode, edit = false): string {
  // A receipt identifies the original operation even if the catalog is now unavailable.
  if (edit && !node.data.mode?.trim()) node = { ...node, data: { ...node.data, mode: 'video-to-video' } };
  const { model, mode, durationSec, resolution, aspectRatio, generateAudio } = node.data;
  const media = collectConsumedNodeMediaRefs(canvas, node, { entities: edit ? undefined : project.entities })
    .map(ref => [ref.sourceProjectId ?? '', ref.kind, ref.relativePath]);
  const protocol = videoUpscaleProtocol(model);
  if (protocol) {
    // Keep signed URLs out of receipts. The server separately binds the full URL to confirmation.
    let link = 0;
    const url = protocol === 'openrouter-video-upscale' && typeof node.data.videoUpscaleUrl === 'string' ? node.data.videoUpscaleUrl : '';
    for (const char of url) link = Math.imul(link ^ char.charCodeAt(0), 16777619) >>> 0;
    return JSON.stringify([node.data.providerId, protocol, model, mode, resolution, node.data.outscale, 'source', media, link]);
  }
  // Record the role and order without retaining signed links on the receipt.
  const links = Array.isArray(node.data.referenceLinks) ? node.data.referenceLinks.map((link, index) => {
    let hash = 2166136261;
    for (const c of String(link?.url)) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
    return [index, link?.kind, hash];
  }) : [];
  return JSON.stringify([
    modelKey(model) ?? '', mode?.trim().toLowerCase() ?? '', durationSec ?? 5, resolution?.trim().toLowerCase() ?? '',
    aspectRatio ?? project.aspectRatio ?? '9:16', media, generateAudio ?? false, ...(links.length ? [links] : []),
  ]);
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
): boolean {
  // The client receives a reconciliation hint instead of the private batch.
  if (order.taskId === '' && order.waitTimedOut === 'needs_reconciliation') return true;
  if (order.compatible && node.data.providerId && node.data.providerId !== order.compatible.providerId) return true;
  if (order.inputKey) return order.inputKey !== videoOrderInputKey(project, canvas, node, isVideoEditOrder(order));
  const current = modelKey(node.data.model);
  return Boolean(current && current !== modelKey(order.take?.modelId));
}
