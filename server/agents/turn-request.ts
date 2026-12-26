import { parseUiLocale } from '../../shared/ui-preferences.ts';
import { storedAsset } from '../projects/asset-paths.ts';
import type { SendAgentMessageInput } from './runtime.ts';

// The new asynchronous composer, queued follow-ups and the blocking API
// share one contract. The client cannot supply a transport URL or signal.
export function readAgentInput(raw: unknown, projectId: string): SendAgentMessageInput | undefined {
  const body = raw as SendAgentMessageInput;
  if (!body || typeof body.content !== 'string'
    || (body.singleReference !== undefined && (typeof body.singleReference !== 'string' || body.singleReference.length > 8000))
    || (body.mode !== undefined && !['auto', 'canvas-only', 'plan'].includes(body.mode))
    || (body.permissionMode !== undefined && !['auto', 'on-request'].includes(body.permissionMode))
    || (body.followUpMode !== undefined && !['queue', 'steer'].includes(body.followUpMode))
    || (body.canvasId !== undefined && (typeof body.canvasId !== 'string' || !body.canvasId.trim()))
    || (body.expectedRevision !== undefined && typeof body.expectedRevision !== 'string')
    || (body.requestId !== undefined && (typeof body.requestId !== 'string' || body.requestId.length > 128 || !body.requestId.trim()))
    || (body.attachments !== undefined && !Array.isArray(body.attachments))
    || (body.mentions !== undefined && !Array.isArray(body.mentions))
    || (body.skillIds !== undefined && (!Array.isArray(body.skillIds)
      || body.skillIds.length > 16
      || body.skillIds.some(id => typeof id !== 'string' || !id.trim())))
    || (body.selectedNodeIds !== undefined && (!Array.isArray(body.selectedNodeIds)
      || body.selectedNodeIds.some(id => typeof id !== 'string' || !id.trim())))) return;
  const { content, agentId, modelId, reasoning, mode, permissionMode, followUpMode, mentions, skillIds,
    selectedNodeIds, expectedRevision, explicitSettings, choiceCardResponse, canvasId } = body;
  const normalizedRequestId = body.requestId?.trim();
  return {
    content, locale: parseUiLocale(body.locale), singleReference: body.singleReference, agentId, modelId, reasoning, mode, permissionMode, followUpMode, mentions,
    ...(skillIds?.length ? { skillIds: skillIds.map(id => id.trim()) } : {}),
    selectedNodeIds, expectedRevision, explicitSettings, choiceCardResponse, canvasId,
    ...(normalizedRequestId ? { requestId: normalizedRequestId } : {}),
    attachments: body.attachments?.map(asset => storedAsset(asset, projectId)),
  };
}

export type ParsedStopRequest = { ok: true; requestId?: string } | { ok: false };

export async function readStopRequest(readText: () => Promise<string>): Promise<ParsedStopRequest> {
  const text = await readText();
  if (text.length === 0) return { ok: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false };
  const record = parsed as Record<string, unknown>;
  if (!('requestId' in record) || record.requestId === undefined) return { ok: true };
  if (typeof record.requestId !== 'string' || record.requestId.length > 128) return { ok: false };
  const trimmed = record.requestId.trim();
  if (!trimmed) return { ok: false };
  return { ok: true, requestId: trimmed };
}

export function isRequestAbort(signal: AbortSignal, error: unknown): boolean {
  return signal.aborted && (error === signal.reason || (error instanceof Error && error.name === 'AbortError'));
}
