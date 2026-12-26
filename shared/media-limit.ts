import h3Copy from './local-h3-copy.json' with { type: 'json' };
import dshTextErrors from './dsh-text-errors.json' with { type: 'json' };
import canvasConflictCopy from './canvas-conflict-copy.json' with { type: 'json' };

export type MediaLimit = 'video_concurrency_limit_exceeded' | 'tier_limit_exceeded' | 'rate_limited';

// Keep credit parsing out of the mounted app's initial toast handling code.
export { extractRequiredCredits, requiredCreditsLabel } from './required-credits.ts';

export function mediaLimitMessage(code: string | undefined, zh: boolean) {
  switch (code) {
    case 'video_concurrency_limit_exceeded':
      return zh ? '当前工作区视频并发已满，本次未扣费。请等运行中的视频完成后重试。'
        : 'Workspace video limit reached. Wait for a running video to finish, then retry. No charge.';
    case 'insufficient_balance':
      return zh ? '当前工作区额度不足，本次未扣费。' : 'Insufficient workspace credits. No charge.';
    case 'tier_limit_exceeded':
      return zh ? '当前工作区套餐不含此模型，本次未扣费。' : 'This workspace plan does not include this model. No charge.';
    case 'rate_limited':
      return zh ? '请求过于频繁，请稍后重试。' : 'Too many requests. Try again later.';
    case 'CANVAS_REVISION_CONFLICT':
      return zh ? '画布刚才有新变化，本次操作未生效。已为你更新到最新画布，请再试一次。'
        : 'The canvas just changed, so this action was not applied. Updated to the latest canvas — please try again.';
    case 'CANVAS_REVISION_CONFLICT_LOCKED':
      return zh ? canvasConflictCopy.locked.zh : canvasConflictCopy.locked.en;
  }
}

export const TURN_LOCKED_CONFLICT_RE = /writes are closed for this turn/i;
export const CANVAS_REVISION_CONFLICT_RE = /\b(?:CANVAS_REVISION_CONFLICT|Canvas revision conflict)\b/i;

// Raw Envoy / gateway proxy diagnostics must never reach the UI verbatim.
export const UPSTREAM_PROXY_RESET_RE =
  /upstream\s+connect\s+error|disconnect\/reset\s+before\s+headers|reset\s+reason\s*:|connection\s+termination|delayed_connect_error|no\s+healthy\s+upstream|upstream\s+request\s+timeout/i;

export function isTechnicalTransportDetail(text: string | undefined): boolean {
  return Boolean(text) && (
    UPSTREAM_PROXY_RESET_RE.test(text!) ||
    /\b(?:ECONN\w+|ETIMEDOUT|ENOTFOUND|EPIPE|UND_ERR_\w+)\b|\b(?:GET|POST|PUT|DELETE|PATCH|HEAD)\s+https?:\/\/|https?:\/\/[^\s]*[?@#]|^[ \t]*at[ \t]+/m.test(text!)
  );
}

// Older canvases contain a machine-specific directory and developer script.
export function localH3WeightMessage(message: string, zh: boolean) {
  const engine = /h3-ncnn-vulkan (?:weights not found|binary connected, but model weights)/i.test(message)
    ? 'Vulkan'
    : /Verify FL2VA weights in Local H3 settings|h3\.c binary connected, but model weights/i.test(message)
      ? 'Metal' : undefined;
  if (!engine) return;
  return h3Copy.weights[zh ? 'zh' : 'en'].replace('{engine}', engine);
}

export function sanitizeUserErrorMessage(message: string | undefined, zh: boolean): string | undefined {
  if (!message) return message;
  const weights = localH3WeightMessage(message, zh);
  if (weights) return weights;
  // Canvas workflows persist the message without the agent error code.
  if (zh) {
    for (const copy of Object.values(dshTextErrors)) {
      if (message === copy['en-US']) return copy['zh-CN'];
    }
  }
  if (TURN_LOCKED_CONFLICT_RE.test(message)) {
    return mediaLimitMessage('CANVAS_REVISION_CONFLICT_LOCKED', zh);
  }
  if (CANVAS_REVISION_CONFLICT_RE.test(message)) {
    return mediaLimitMessage('CANVAS_REVISION_CONFLICT', zh);
  }
  return message;
}
