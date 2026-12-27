import { inputImageCode, inputImageMessage } from '../../shared/content-policy.ts';
import { validationMessage } from '../../shared/node-validation.ts';
import { mediaLimitMessage } from '../../shared/media-limit.ts';
import { OpenDesignMediaError } from '../providers/opendesign.ts';
import { redactSecrets } from './doctor.ts';
import { ModelUnavailableError } from '../providers/store.ts';
import { CANVAS_REVISION_PATTERN, CanvasRevisionConflictError } from '../projects/store.ts';
import { NodeValidationError } from '../workflows/executor.ts';
import type { McpToolResultPayload } from './tools.ts';
import type { McpRetryAction } from '../tracking-inputs.ts';
import { MediaNodeBusyError, MissingProviderCredentialsError } from '../providers/errors.ts';

const checkJob = 'Check the job and provider status before submitting again. Do not retry automatically.';
const cancelled = 'Stopped locally. Charges may still apply. ' + checkJob;

const failedJob = 'The operation failed. ' + checkJob;

function missingWeights(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'H3_WEIGHTS_MISSING';
}

export function diagnosticMessage(error: unknown, agentTurn: boolean): string {
  // A download HTTP 402 has no billing code and must retain its recovery details.
  if (agentTurn && error instanceof OpenDesignMediaError && error.billing?.code === 'insufficient_balance') {
    return mediaLimitMessage(error.billing.code, false)!;
  }
  return redactSecrets(error instanceof Error ? error.message : String(error));
}

export function rejectedInputImage(error: unknown) {
  return error instanceof OpenDesignMediaError && error.code === inputImageCode;
}

export function mutationMessage(error: unknown, action: McpRetryAction, importing: boolean): string {
  if (error instanceof MediaNodeBusyError && error.needsChoice) return error.message;
  if (error instanceof CanvasRevisionConflictError && error.turnLocked) {
    return 'Canvas revision conflict: the canvas changed outside this turn, so writes are closed for this turn. Stop and wait for a new message from the user.';
  }
  if (action === 'cancelled') return importing ? 'Import stopped. Check project assets before importing again.' : cancelled;
  if (rejectedInputImage(error)) return inputImageMessage;
  if (action === 'fix_input') return 'Invalid arguments. Check the tool input schema.';
  if (action === 'refresh_canvas') return 'Canvas revision conflict. Refresh the canvas before making changes.';
  if (action === 'retry_later') return 'Project busy. No operation started. Try again later.';
  const raw = error instanceof Error ? error.message : '';
  if (error instanceof MissingProviderCredentialsError) {
    const provider = /^(fal|AtlasCloud|WaveSpeed) API key is missing\b/.exec(raw)?.[1];
    return (provider ? provider + ' API key is missing.' : 'Provider credentials are missing.') + ' Check Model Providers.';
  }
  if (error instanceof ModelUnavailableError) {
    const models = ['opendesign:happywan-lite', 'opendesign:nano-banana-3-lite', 'opendesign:nano-banana-2-lite']
      .filter(id => error.alternatives.includes(id));
    return 'Select an available model or switch workspaces.' + (models.length ? ' Available: ' + models.join(', ') : '');
  }
  if (error instanceof NodeValidationError && error.code) {
    return validationMessage(error.code, 'zh-CN') + ' ' + validationMessage(error.code, 'en-US');
  }
  if (error instanceof NodeValidationError) return 'Invalid node configuration. Check the node inputs and model settings.';
  if (importing) return 'Import failed. Check project assets, file access, format and attachment target before importing again.';
  if (missingWeights(error)) return 'Local H3 weights are missing. Install or repair the weights in Model Providers. ' + checkJob;
  if (error instanceof Error && error.name === 'TimeoutError') return 'The request timed out. ' + checkJob;
  return failedJob;
}

// Job and node reads can repeat a provider failure long after the original
// request. Project only diagnostic fields, without modifying the stored job.
export function publicSnapshot(key: string, value: unknown): unknown {
  if (key === 'rejectedImage') return undefined;
  if (key === 'errorMessage' && value === inputImageMessage) return value;
  if (key === 'errorMessage' && typeof value === 'string' && value) return failedJob;
  if (!value || typeof value !== 'object' || !('status' in value) || !('kind' in value) || !('projectId' in value)) return value;
  if (value.status !== 'error' && value.status !== 'cancelled' && value.status !== 'waiting') return value;
  if (value.status === 'error' && 'error' in value && value.error === inputImageMessage) {
    return { ...value, message: inputImageMessage, errorCode: inputImageCode, retryable: false };
  }
  const reason = value.status === 'cancelled' ? cancelled : value.status === 'waiting' ? checkJob : failedJob;
  return { ...value, ...('message' in value ? { message: reason } : {}), ...('error' in value ? { error: reason } : {}) };
}

export function toolFailure(error: unknown, message: string, retry: Record<string, unknown>): McpToolResultPayload {
  if (rejectedInputImage(error)) {
    return { isError: true, content: [{ type: 'text', text: inputImageMessage }],
      structuredContent: { code: inputImageCode, error: inputImageMessage, retryable: false, retryAction: 'fix_input' } };
  }
  if (error instanceof NodeValidationError) {
    const payload = {
      ...retry,
      error: message,
      code: 'node_validation_error',
      ...(error.code ? { reason: error.code } : {}),
    };
    return {
      isError: true,
      content: [{ type: 'text', text: message }],
      structuredContent: payload,
    };
  }
  if (error instanceof CanvasRevisionConflictError) {
    if (error.turnLocked) {
      const restRetry = { ...retry };
      delete restRetry.retryAction;
      const payload = {
        ...restRetry,
        retryable: false,
        error: message,
        code: error.code,
        ...(CANVAS_REVISION_PATTERN.test(error.expectedRevision) ? { expectedRevision: error.expectedRevision } : {}),
        ...(CANVAS_REVISION_PATTERN.test(error.currentRevision) ? { currentRevision: error.currentRevision } : {}),
        hint: 'The canvas changed outside this turn, so writes are closed for this turn. Do not refresh or retry writes; stop and wait for a new message from the user.',
      };
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        structuredContent: payload,
      };
    }
    const payload = {
      ...retry,
      error: message,
      code: error.code,
      ...(CANVAS_REVISION_PATTERN.test(error.expectedRevision) ? { expectedRevision: error.expectedRevision } : {}),
      ...(CANVAS_REVISION_PATTERN.test(error.currentRevision) ? { currentRevision: error.currentRevision } : {}),
      hint: 'Re-read the canvas with opentv_get_canvas to obtain the latest canvasRevision before retrying.',
    };
    return {
      isError: true,
      content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      structuredContent: payload,
    };
  }
  return {
    isError: true,
    content: [{ type: 'text', text: message }],
    structuredContent: { ...retry, ...(missingWeights(error) ? { code: 'H3_WEIGHTS_MISSING' } : {}), error: message },
  };
}
