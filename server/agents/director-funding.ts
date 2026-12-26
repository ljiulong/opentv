import { agentModelRequest } from '../../shared/agent-model-id.ts';
import { DEFAULT_MODEL_BY_MODALITY } from '../../shared/model-defaults.ts';
import { fetchOpenDesignJson, getOpenDesignBearer, cachedFundingSnapshot, loadOpenDesignCatalog, OPENDESIGN_WORKSPACES_PATH } from '../providers/opendesign.ts';
import type { AgentModelInfo, AgentModelSource } from './pi-contract.ts';
import type { ProviderService } from '../providers/store.ts';

const depleted = new WeakSet<object>();

export function onCloudShortfall() {
  const snapshot = cachedFundingSnapshot();
  return () => { if (snapshot) depleted.add(snapshot); };
}

const deadlineMs = 800;
const firstTurnDeadlineMs = 3000;

export type PiSelection = { source: AgentModelSource; model: AgentModelInfo };
type Preview = { blocked: boolean; selection?: PiSelection };
type Route = { modelId: string; workspaceId?: string; selection?: PiSelection };

export function confirmedShortfall(data: unknown, workspaceId: string, modelId: string) {
  if (!data || typeof data !== 'object') return false;
  const row = data as Record<string, unknown>;
  const snapshot = row.fundingSnapshot as { validUntil?: string } | undefined;
  return row.schemaVersion === 1 && row.workspaceId === workspaceId && row.modelId === modelId &&
    typeof row.workspaceMemberId === 'string' && Boolean(row.workspaceMemberId.trim()) &&
    row.fundingCheck === 'insufficient' && row.taskCheck === 'insufficient' && row.funding === 'gateway' &&
    (snapshot === undefined || Date.parse(snapshot?.validUntil ?? '') > Date.now()) &&
    typeof row.balanceUsd === 'string' && /^-?\d+(\.\d+)?$/.test(row.balanceUsd) &&
    Number.isFinite(Number(row.balanceUsd)) && Number(row.balanceUsd) <= 0;
}

async function resolvePlatform(providers: ProviderService, requested: string, pi: boolean, signal: AbortSignal): Promise<Route | undefined> {
  if (requested === 'default') requested = '';
  const request = agentModelRequest(requested);
  if (request.providerId) return;
  // The picker already names the exact Link route. Admission needs only its
  // ID. Dispatch still resolves the live catalog and checks availability.
  if (pi && requested.startsWith('opendesign:')) {
    const profile = await providers.getAgentLinkProfile('turn');
    if (!profile?.runtimeKey) return;
    return { modelId: requested.slice('opendesign:'.length), workspaceId: profile.workspaceId };
  }
  if (pi) {
    if (requested && requested !== DEFAULT_MODEL_BY_MODALITY.text) return;
    const { createVelaModelSource, selectAgentModel } = await import('./pi-models.ts');
    signal.throwIfAborted();
    // Automatic routing needs the picker's scoped catalog to select the same default.
    const account = createVelaModelSource(providers.getAgentLinkProfile('turn'), loadOpenDesignCatalog);
    const { source, model } = await selectAgentModel(providers, requested, signal, account);
    if (source.id !== 'opentv-vela') return;
    return { modelId: model.id, workspaceId: await source.workspaceId?.(), selection: { source, model } };
  }
  const requestedModel = request.model || (await providers.getUserSettings()).defaultModels?.text;
  const { model, provider } = await providers.resolveModel(requestedModel, 'text', undefined, signal, {
    requireTextModel: Boolean(request.model && request.model !== DEFAULT_MODEL_BY_MODALITY.text),
  });
  if (provider.kind !== 'opendesign-account') return;
  return { modelId: model.id.replace(/^opendesign:/, ''), workspaceId: (await providers.getAgentLinkProfile('turn'))?.workspaceId };
}

async function check(
  providers: ProviderService, route: Route | undefined, scope: string | undefined, signal: AbortSignal,
  extendDeadline?: () => void,
) {
  if (!route?.workspaceId || !route.modelId || signal.aborted) return false;
  const { workspaceId, modelId } = route;
  const account = () => providers.getOpenDesignScopeOptions().then(options => getOpenDesignBearer(options, scope));
  const before = await account();
  if (before?.workspaceId !== workspaceId || signal.aborted) return false;
  const snapshot = cachedFundingSnapshot(before.token, workspaceId);
  if (!snapshot || snapshot.balanceUsd <= 0 || depleted.has(snapshot)) extendDeadline?.();
  const url = before.apiUrl + OPENDESIGN_WORKSPACES_PATH + '/' + encodeURIComponent(workspaceId) +
    '/billing/funding-check?modelId=' + encodeURIComponent(modelId);
  const result = await fetchOpenDesignJson(url, before.token, { workspaceId, signal });
  if (!result.ok || signal.aborted || !confirmedShortfall(result.data, workspaceId, modelId)) return false;
  const after = await account();
  return after?.workspaceId === workspaceId && after.token === before.token && !signal.aborted;
}

export async function previewDirectorFunding(
  providers: ProviderService, native: boolean, requested: string, pi: boolean, scope?: string, signal?: AbortSignal,
): Promise<Preview> {
  signal?.throwIfAborted();
  if (!native) return { blocked: false };
  const controller = new AbortController();
  const deadline = Promise.withResolvers<Preview>();
  const preview: Preview = { blocked: false };
  const expire = () => { controller.abort(); deadline.resolve(preview); };
  const cancel = () => { controller.abort(); deadline.reject(signal?.reason); };
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(expire, deadlineMs);
  // Both budgets start at admission. Only an explicit funding request can retire the shorter one.
  const limit = requested.startsWith('opendesign:') ? setTimeout(expire, firstTurnDeadlineMs) : undefined;
  const extendDeadline = limit ? () => clearTimeout(timer) : undefined;
  const read = async () => {
    const route = await resolvePlatform(providers, requested, pi, controller.signal);
    if (controller.signal.aborted) return preview;
    preview.selection = route?.selection;
    return { ...preview, blocked: await check(providers, route, scope, controller.signal, extendDeadline) };
  };
  try {
    const result = await Promise.race([read(), deadline.promise]);
    signal?.throwIfAborted();
    return result;
  } catch {
    signal?.throwIfAborted();
    // fail-open: only a confirmed model-specific shortfall can block sending.
    return preview;
  } finally {
    signal?.removeEventListener('abort', cancel);
    clearTimeout(limit);
    clearTimeout(timer);
  }
}

// Creation and dispatch are separate requests. Hand the route to the matching
// first turn once, without persisting credentials or caching a denial.
export type FirstTurn = { requested: string; scope?: string; pi: boolean; selection?: PiSelection };

export async function prepareFirstTurn(
  pending: Map<string, FirstTurn>, id: string, providers: ProviderService, pi: boolean,
  scope: string | undefined, requested: string, signal?: AbortSignal,
) {
  const preview = await previewDirectorFunding(providers, true, requested, pi, scope, signal);
  signal?.throwIfAborted();
  if (preview.blocked) return true;
  const entry = { requested, scope, pi, selection: preview.selection };
  pending.set(id, entry);
  setTimeout(() => { if (pending.get(id) === entry) pending.delete(id); }, 10_000).unref();
  return false;
}

export async function consumeFirstTurn(
  pending: Map<string, FirstTurn>, id: string, providers: ProviderService, requested: string, pi: boolean, scope?: string, signal?: AbortSignal,
): Promise<Preview> {
  signal?.throwIfAborted();
  const entry = pending.get(id);
  pending.delete(id);
  if (entry && entry.requested === requested && entry.scope === scope && entry.pi === pi) {
    return { blocked: false, selection: entry.selection };
  }
  return previewDirectorFunding(providers, true, requested, pi, scope, signal);
}

export type FundingQueueReconciliation = {
  removedIds: Set<string>;
  clearedQueueBlocked: boolean;
};

type PendingFundingCheck = {
  controller: AbortController;
  requestId?: string;
  settling: boolean;
  edits: Promise<void>;
  reconciliation: FundingQueueReconciliation;
};
type PendingCancelWaiter = { requestId: string; onCancel: (autoDrain?: boolean) => void };

export class DirectorFunding {
  readonly pending = new Map<string, FirstTurn>();
  private readonly checks = new Map<string, PendingFundingCheck>();
  private readonly cancelWaiters = new Map<string, Set<PendingCancelWaiter>>();
  private lifetime = new AbortController();

  get signal() { return this.lifetime.signal; }

  cancel(key: string, expectedRequestId?: string) {
    const check = this.checks.get(key);
    if (expectedRequestId !== undefined) {
      if (!check || check.requestId !== expectedRequestId) return false;
      this.pending.delete(key);
      check.controller.abort();
      return true;
    }
    this.pending.delete(key);
    check?.controller.abort();
    return Boolean(check);
  }

  hasOtherPending(key: string, expectedRequestId: string) {
    const check = this.checks.get(key);
    return Boolean(check && !check.settling && check.requestId !== expectedRequestId);
  }

  consumeCancelHold(key: string, requestId?: string, autoDrain?: boolean): boolean {
    const normalized = requestId?.trim();
    if (!normalized) return false;
    const waiters = this.cancelWaiters.get(key);
    if (!waiters) return false;
    let cancelled = false;
    for (const waiter of waiters) {
      if (waiter.requestId !== normalized) continue;
      cancelled = true;
      waiter.onCancel(autoDrain);
    }
    return cancelled;
  }

  async runWhileOtherPending<T>(
    key: string,
    expectedRequestId: string,
    edit: (record: (removedIds: string[], clearedQueueBlocked: boolean) => void) => Promise<T>,
  ): Promise<{ ran: true; value: T } | { ran: false }> {
    const check = this.checks.get(key);
    if (!check || check.settling || check.requestId === expectedRequestId) return { ran: false };
    const record = (removedIds: string[], clearedQueueBlocked: boolean) => {
      for (const id of removedIds) check.reconciliation.removedIds.add(id);
      if (clearedQueueBlocked) check.reconciliation.clearedQueueBlocked = true;
    };
    const run = () => edit(record);
    const next = check.edits.then(run, run);
    check.edits = next.then(
      () => undefined,
      () => {
        // fail-open: callers receive the rejection from `next`; keep the queue-edit barrier settled for turn A.
      },
    );
    return { ran: true, value: await next };
  }

  holdCancel(key: string, requestId: string, onCancel: (autoDrain?: boolean) => void) {
    let waiters = this.cancelWaiters.get(key);
    if (!waiters) {
      waiters = new Set();
      this.cancelWaiters.set(key, waiters);
    }
    const waiter: PendingCancelWaiter = { requestId, onCancel };
    waiters.add(waiter);
    return () => {
      waiters.delete(waiter);
      if (waiters.size === 0 && this.cancelWaiters.get(key) === waiters) this.cancelWaiters.delete(key);
    };
  }

  reset(reason: Error) {
    this.pending.clear();
    this.lifetime.abort(reason);
    this.lifetime = new AbortController();
  }

  async consume(key: string, providers: ProviderService, requested: string, pi: boolean, scope: string | undefined,
    turn?: AbortSignal, connection?: AbortSignal, requestId?: string) {
    const controller = new AbortController();
    const normalizedRequestId = requestId?.trim() || undefined;
    if (this.consumeCancelHold(key, normalizedRequestId)) {
      this.pending.delete(key);
      controller.abort();
      controller.signal.throwIfAborted();
    }
    const entry: PendingFundingCheck = {
      controller,
      requestId: normalizedRequestId,
      settling: false,
      edits: Promise.resolve(),
      reconciliation: { removedIds: new Set(), clearedQueueBlocked: false },
    };
    this.checks.set(key, entry);
    const signals = [this.signal, controller.signal];
    if (turn) signals.push(turn);
    if (connection) signals.push(connection);
    const signal = AbortSignal.any(signals);
    let preview: Preview;
    try {
      preview = await consumeFirstTurn(this.pending, key, providers, requested, pi, scope, signal);
      signal.throwIfAborted();
    } finally {
      entry.settling = true;
      try {
        await entry.edits;
      } finally {
        if (this.checks.get(key) === entry) this.checks.delete(key);
      }
    }
    signal.throwIfAborted();
    return { ...preview, queueReconciliation: entry.reconciliation };
  }
}
