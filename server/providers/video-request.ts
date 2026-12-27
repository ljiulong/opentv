import { generationStep } from '../generation-tracking.ts';
import { hasReferenceMedia, referenceImageIssue, referenceProtocol, singleReferenceProvider } from '../../shared/video-references.ts';
import { NodeValidationError, validationMessage } from '../../shared/node-validation.ts';
import { detectLocalVideoEngine } from '../../shared/local-video-engine.ts';
import { localH3Model } from './local-video-models.ts';
import type { CanvasNodeData, ModelDescriptor, ProviderConfig } from '../../shared/types.ts';
import { validateProviderMediaInput } from '../media/validate-media.ts';
import type { VideoEditInputs } from '../workflows/execution-provider.ts';
import type { explicitFrameIssue } from '../../shared/video-frames.ts';
import { videoImageLimitError, type BeforeVideoDispatch, type VideoQueueStateEvent } from './opendesign.ts';
import type { VideoReceipt } from './media-recovery.ts';

export interface VideoGenerationRequest {
  videoReview?: import('../../shared/video-upscale.ts').VideoUpscaleReview;
  outscale?: number;
  syncBinding?: string;
  references?: import('../../shared/video-references.ts').VideoReferences;
  referenceReview?: import('../../shared/video-references.ts').ReferenceReview;
  useModelResolution?: boolean;
  useModelDuration?: boolean;
  beforeDispatch?: BeforeVideoDispatch;
  editReplacement?: ReturnType<typeof import('../workflows/video-orders.ts').editReplacement>;
  onDispatchRejected?: () => void;
  onTerminalError?: (error: unknown) => void;
  onQueueState?: (state: VideoQueueStateEvent) => Promise<void> | void;
  requiredProviderId?: string;
  videoBatch?: import('../workflows/video-batch.ts').VideoBatchItem;
  onReceipt?: (receipt: VideoReceipt) => Promise<void>;
  model?: string;
  mode?: string;
  nodeMode?: string;
  videoEditInputs?: VideoEditInputs;
  providerId?: string;
  prompt: string;
  image?: string | Buffer;
  frameIssue?: ReturnType<typeof explicitFrameIssue>;
  lastImage?: string | Buffer;
  referenceImages?: Array<string | Buffer>;
  video?: string | Buffer;
  audio?: string | Buffer;
  duration?: number;
  resolution?: string;
  aspectRatio?: string;
  generateAudio?: boolean;
  extraParams?: Record<string, unknown>;
  saveToPath?: string;
  idempotencyKey?: string;
  queueTicket?: number;
  queueMaxConcurrency?: number;
  queueAbortSignal?: AbortSignal;
  onQueueEntered?: () => void;
  onProgress?: (status: string) => void | Promise<void>;
  onProgressUpdate?: (progress: number, message?: string) => void;
  signal?: AbortSignal;
}

export function assertVideoReferenceCount(provider: ProviderConfig, mode: string | undefined, count: number) {
  if (mode !== 'reference-to-video' || count <= 1) return;
  const engine = provider.kind === 'local-video' ? detectLocalVideoEngine(provider) : undefined;
  if (singleReferenceProvider(provider.kind) || engine === 'sglang') {
    throw new NodeValidationError(validationMessage('video_ref_single_image', 'en-US'), 'video_ref_single_image');
  }
}

export function shouldCheckVideoReferences(providers: ProviderConfig[], model: string, providerId: string | undefined, count: number) {
  if (count !== 1) return count > 1;
  // A local graph can require multiple inputs even when the canvas supplies only one.
  return localH3Model(model)?.modality === 'video' || model.startsWith('local/') ||
    providers.some(provider => provider.id === providerId && provider.kind === 'local-video' && provider.enabled);
}

export async function preflightVideoReferenceCount(model: ModelDescriptor, provider: ProviderConfig, data: CanvasNodeData, count: number) {
  if (provider.kind === 'opendesign-account') {
    const issue = referenceImageIssue(data, model, count);
    if (issue) {
      const message = videoImageLimitError(model.id, count, model) ?? validationMessage(issue, 'en-US');
      throw new NodeValidationError(message, issue);
    }
  }
  const engine = provider.kind === 'local-video' ? detectLocalVideoEngine(provider) : undefined;
  if (engine === 'comfyui' || engine === 'freevideo') {
    // Dispatch checks the graph it actually uses in case the file changes after preflight.
    const { prepareLocalVideoWorkflow } = await import('./local-video.ts');
    await prepareLocalVideoWorkflow(count);
  } else {
    assertVideoReferenceCount(provider, 'reference-to-video', count);
  }
}

export async function validateVideoRequest(model: ModelDescriptor, provider: ProviderConfig, req: VideoGenerationRequest,
  edit: boolean, currentKey: () => Promise<string | undefined>): Promise<BeforeVideoDispatch | undefined> {
  const selfContained = referenceProtocol(model.compatible?.protocol);
  if (selfContained || req.referenceReview || hasReferenceMedia(req.references)) {
    const { checkReferenceReview } = await import('./reference-inputs.ts');
    checkReferenceReview(model, provider, req.referenceImages?.length ?? 0, req.references, req.referenceReview);
  }
  if (!edit) await generationStep('read', async () => {
    if (req.image) await validateProviderMediaInput(req.image, 'image', { signal: req.signal });
    if (req.lastImage) await validateProviderMediaInput(req.lastImage, 'image', { signal: req.signal });
    for (const ref of req.referenceImages ?? []) await validateProviderMediaInput(ref, 'image', { signal: req.signal, selfContained });
    if (req.video) await validateProviderMediaInput(req.video, 'video', { signal: req.signal });
    if (req.audio) await validateProviderMediaInput(req.audio, 'audio', { signal: req.signal });
  });

  if (!req.referenceReview) return req.beforeDispatch;
  return async (submission, spec) => {
    if (await currentKey() !== provider.apiKey?.trim()) throw new NodeValidationError('Review the destination again.');
    await req.beforeDispatch?.(submission, spec);
  };
}
