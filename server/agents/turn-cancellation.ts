import type { AgentQueuedMessage, AgentSession } from '../../shared/types.ts';
import { sanitizeId } from '../projects/store.ts';
import type { DirectorFunding, FundingQueueReconciliation } from './director-funding.ts';
import { SessionProviderMismatchError } from './session-provider.ts';
import { AgentSettingsConflict } from './turn-decisions.ts';

interface PendingStartEntry {
  requestId?: string;
  controller: AbortController;
  done: Promise<void>;
}

async function raceWithAbortSignals(
  gate: Promise<void>,
  signals: Array<AbortSignal | undefined>,
): Promise<void> {
  const active = signals.filter((signal): signal is AbortSignal => Boolean(signal));
  if (active.some(signal => signal.aborted)) return;
  if (!active.length) {
    await gate;
    return;
  }
  const wake = Promise.withResolvers<void>();
  const onAbort = () => wake.resolve();
  for (const signal of active) signal.addEventListener('abort', onAbort, { once: true });
  try {
    await Promise.race([gate, wake.promise]);
  } finally {
    for (const signal of active) signal.removeEventListener('abort', onAbort);
  }
}

export class PendingTurnStarts {
  private readonly waiting = new Map<string, Set<PendingStartEntry>>();

  async runWithGate<T>(
    runKey: (projectId: string, sessionId: string) => string,
    projectId: string,
    sessionId: string,
    startingKey: string,
    starting: Map<string, Promise<void>>,
    funding: DirectorFunding,
    input: { requestId?: string; signal?: AbortSignal; fundingPreview?: { signal?: AbortSignal } },
    onStoppedError: () => Error,
    beforeAcquire: () => void,
    run: () => Promise<T>,
  ): Promise<T> {
    input.signal?.throwIfAborted();
    input.fundingPreview?.signal?.throwIfAborted();
    let gate: PromiseWithResolvers<void>;
    if (starting.has(startingKey)) {
      let waitKey = startingKey;
      try {
        waitKey = runKey(projectId, sanitizeId(sessionId));
      } catch {
        // fail-open: invalid session IDs keep raw key so downstream validation reports the canonical error.
      }
      const requestId = input.requestId?.trim() || undefined;
      if (requestId && (funding.consumeCancelHold(waitKey, requestId)
        || (startingKey !== waitKey && funding.consumeCancelHold(startingKey, requestId)))) {
        throw onStoppedError();
      }
      const controller = new AbortController();
      const done = Promise.withResolvers<void>();
      const entry: PendingStartEntry = { requestId, controller, done: done.promise };
      let set = this.waiting.get(waitKey);
      if (!set) {
        set = new Set();
        this.waiting.set(waitKey, set);
      }
      set.add(entry);
      try {
        while (starting.has(startingKey)) {
          const activeGate = starting.get(startingKey);
          if (!activeGate) break;
          await raceWithAbortSignals(activeGate, [controller.signal, input.signal, input.fundingPreview?.signal]);
          input.signal?.throwIfAborted();
          input.fundingPreview?.signal?.throwIfAborted();
          if (controller.signal.aborted) throw onStoppedError();
        }
        input.signal?.throwIfAborted();
        input.fundingPreview?.signal?.throwIfAborted();
        if (controller.signal.aborted) throw onStoppedError();
        beforeAcquire();
        gate = Promise.withResolvers<void>();
        starting.set(startingKey, gate.promise);
      } finally {
        set.delete(entry);
        if (set.size === 0 && this.waiting.get(waitKey) === set) this.waiting.delete(waitKey);
        done.resolve();
      }
    } else {
      beforeAcquire();
      gate = Promise.withResolvers<void>();
      starting.set(startingKey, gate.promise);
    }
    try {
      return await run();
    } finally {
      if (starting.get(startingKey) === gate.promise) starting.delete(startingKey);
      gate.resolve();
    }
  }

  cancel(key: string, expectedRequestId?: string): Promise<void> | undefined {
    const set = this.waiting.get(key);
    if (!set?.size) return undefined;
    const matched: PendingStartEntry[] = [];
    for (const entry of set) {
      if (expectedRequestId !== undefined && entry.requestId !== expectedRequestId) continue;
      matched.push(entry);
    }
    if (!matched.length) return undefined;
    for (const entry of matched) entry.controller.abort();
    return Promise.all(matched.map(entry => entry.done)).then(() => undefined);
  }
}

export function reconcileFundingQueueRemovals(
  session: AgentSession,
  rollbackSnapshot: AgentSession | undefined,
  reconciliation?: FundingQueueReconciliation,
): void {
  if (!reconciliation?.removedIds.size) return;
  const apply = (target: AgentSession) => {
    if (!target.queuedMessages?.length) return;
    target.queuedMessages = target.queuedMessages.filter(q => !reconciliation.removedIds.has(q.id));
    if (reconciliation.clearedQueueBlocked && !target.queuedMessages.length && target.errorCode === 'QUEUE_BLOCKED') {
      target.state = 'idle';
      target.error = undefined;
      target.errorCode = undefined;
    }
  };
  apply(session);
  if (rollbackSnapshot) apply(rollbackSnapshot);
}

export interface StoppableRunEntry {
  language: { copy: { stopped: string } };
  sessionId: string;
  projectId: string;
  requestId?: string;
  session: AgentSession;
  abortController: AbortController;
  pendingApprovals: Map<string, (approved: boolean, remember?: boolean) => void>;
  promise: Promise<unknown>;
  stopped: boolean;
  guard: { advanceQueue: (session: AgentSession) => void };
  stopChecks?: Set<Promise<AgentSession | null>>;
}

export interface StopSessionHost {
  funding: DirectorFunding;
  waitingStarts: PendingTurnStarts;
  starting: Map<string, Promise<void>>;
  preparing: Map<string, Promise<void>>;
  selecting?: Map<string, Promise<void>>;
  activeRuns: Map<string, StoppableRunEntry>;
  queuedReports: Map<string, Map<string, unknown>>;
  runKey: (projectId: string, sessionId: string) => string;
  withSessionEdit: <T>(projectId: string, sessionId: string, edit: (id: string) => Promise<T>) => Promise<T>;
  getMutableSession: (projectId: string, sessionId: string) => Promise<AgentSession | null>;
  saveSession: (session: AgentSession) => Promise<unknown>;
  emitSessionSnapshot: (session: AgentSession, force?: boolean) => void;
  resolveStoppedLabel: () => Promise<string>;
}

export function isTurnAbortError(
  input: { signal?: AbortSignal; fundingPreview?: { signal?: AbortSignal } },
): boolean {
  return Boolean(input.signal?.aborted || input.fundingPreview?.signal?.aborted);
}

export function combineAdmissionSignal(base: AbortSignal, admission?: AbortSignal): AbortSignal {
  return admission ? AbortSignal.any([base, admission]) : base;
}

export async function rollbackAbortedTurn(
  session: AgentSession,
  snapshot: AgentSession,
  saveSession: (session: AgentSession) => Promise<unknown>,
  emitSessionSnapshot: (session: AgentSession, force?: boolean) => void,
): Promise<void> {
  const restored: AgentSession = { ...snapshot, updatedAt: new Date().toISOString() };
  await saveSession(restored);
  for (const key of Object.keys(session)) {
    if (!(key in restored)) Reflect.deleteProperty(session, key);
  }
  Object.assign(session, restored);
  emitSessionSnapshot(session, true);
}

export async function rollbackAbortedQueuedTurn(
  session: AgentSession,
  item: AgentQueuedMessage,
  saveSession: (session: AgentSession) => Promise<unknown>,
  emitSessionSnapshot: (session: AgentSession, force?: boolean) => void,
): Promise<void> {
  const previousQueue = session.queuedMessages;
  const previousUpdatedAt = session.updatedAt;
  session.queuedMessages = (session.queuedMessages ?? []).filter(q => q !== item);
  session.updatedAt = new Date().toISOString();
  try {
    await saveSession(session);
  } catch (err) {
    session.queuedMessages = previousQueue;
    session.updatedAt = previousUpdatedAt;
    throw err;
  }
  emitSessionSnapshot(session, true);
}

async function removeQueuedRequest(
  host: StopSessionHost,
  projectId: string,
  id: string,
  key: string,
  normalizedRequestId: string,
): Promise<{ session: AgentSession; removedIds: string[]; clearedQueueBlocked: boolean } | null> {
  const mutable = await host.getMutableSession(projectId, id);
  if (!mutable?.queuedMessages?.length) return null;
  const removed = mutable.queuedMessages.filter(q => q.requestId === normalizedRequestId);
  if (!removed.length) return null;
  const previousQueue = mutable.queuedMessages;
  const previousState = mutable.state;
  const previousError = mutable.error;
  const previousErrorCode = mutable.errorCode;
  const previousUpdatedAt = mutable.updatedAt;
  let clearedQueueBlocked = false;
  mutable.queuedMessages = mutable.queuedMessages.filter(q => q.requestId !== normalizedRequestId);
  if (!mutable.queuedMessages.length && mutable.errorCode === 'QUEUE_BLOCKED') {
    mutable.state = 'idle';
    mutable.error = undefined;
    mutable.errorCode = undefined;
    clearedQueueBlocked = true;
  }
  mutable.updatedAt = new Date().toISOString();
  try {
    await host.saveSession(mutable);
  } catch (err) {
    mutable.queuedMessages = previousQueue;
    mutable.state = previousState;
    mutable.error = previousError;
    mutable.errorCode = previousErrorCode;
    mutable.updatedAt = previousUpdatedAt;
    throw err;
  }
  const pendingReports = host.queuedReports.get(key);
  if (pendingReports) {
    for (const q of removed) pendingReports.delete(q.id);
  }
  host.emitSessionSnapshot(mutable, true);
  return { session: mutable, removedIds: removed.map(q => q.id), clearedQueueBlocked };
}

export async function stopAgentSession(
  host: StopSessionHost,
  projectId: string,
  sessionId: string,
  expectedRequestId?: string,
): Promise<AgentSession | null> {
  let id: string;
  try {
    id = sanitizeId(sessionId);
  } catch {
    // fail-open: invalid session IDs cannot match any stored or active session.
    return null;
  }
  const key = host.runKey(projectId, id);
  const rawKey = id === sessionId ? undefined : host.runKey(projectId, sessionId);
  const normalizedRequestId = expectedRequestId?.trim();
  if (expectedRequestId !== undefined) {
    if (!normalizedRequestId) return null;
    let cancelledPending = false;
    let conflictRetries = 0;
    const releaseKey = host.funding.holdCancel(key, normalizedRequestId, () => { cancelledPending = true; });
    const releaseRaw = rawKey ? host.funding.holdCancel(rawKey, normalizedRequestId, () => { cancelledPending = true; }) : undefined;
    try {
      for (;;) {
        let cancelledWaiting = false;
        if (host.funding.cancel(key, normalizedRequestId) || (rawKey && host.funding.cancel(rawKey, normalizedRequestId))) {
          cancelledPending = true;
        } else {
          const waitCancel = host.waitingStarts.cancel(key, normalizedRequestId);
          const rawWaitCancel = rawKey ? host.waitingStarts.cancel(rawKey, normalizedRequestId) : undefined;
          if (waitCancel) {
            await waitCancel;
            cancelledWaiting = true;
          }
          if (rawWaitCancel) {
            await rawWaitCancel;
            cancelledWaiting = true;
          }
          const pendingFundingKey = host.funding.hasOtherPending(key, normalizedRequestId)
            ? key
            : (rawKey && host.funding.hasOtherPending(rawKey, normalizedRequestId) ? rawKey : undefined);
          if (pendingFundingKey) {
            const pendingEdit = await host.funding.runWhileOtherPending(pendingFundingKey, normalizedRequestId, async (record) => {
              const removed = await removeQueuedRequest(host, projectId, id, key, normalizedRequestId);
              if (!removed) return null;
              record(removed.removedIds, removed.clearedQueueBlocked);
              return removed.session;
            });
            if (pendingEdit.ran) {
              return pendingEdit.value ?? ((cancelledWaiting || cancelledPending) ? host.getMutableSession(projectId, id) : null);
            }
            if (cancelledWaiting) return host.getMutableSession(projectId, id);
            continue;
          }
          if (cancelledWaiting) return host.getMutableSession(projectId, id);
        }
        if (rawKey) await host.starting.get(rawKey);
        await host.starting.get(key);
        while (host.preparing.has(key) || host.selecting?.has(key) || (rawKey && host.selecting?.has(rawKey))) {
          if (host.preparing.has(key)) await host.preparing.get(key);
          if (host.selecting?.has(key)) await host.selecting.get(key);
          if (rawKey && host.selecting?.has(rawKey)) await host.selecting.get(rawKey);
        }
        const current = host.activeRuns.get(key);
        if (current?.projectId === projectId && current.requestId === normalizedRequestId) break;
        if (cancelledPending) return host.getMutableSession(projectId, id);
        let removedSession: AgentSession | null = null;
        try {
          removedSession = await host.withSessionEdit(projectId, id, async () => {
            const removed = await removeQueuedRequest(host, projectId, id, key, normalizedRequestId);
            return removed?.session ?? null;
          });
        } catch (error) {
          if ((error instanceof AgentSettingsConflict || error instanceof SessionProviderMismatchError) && conflictRetries++ < 8) {
            continue;
          }
          throw error;
        }
        if (removedSession) return removedSession;
        const promoted = host.activeRuns.get(key);
        if (!promoted || promoted.projectId !== projectId || promoted.requestId !== normalizedRequestId) return null;
        break;
      }
    } finally {
      releaseKey();
      releaseRaw?.();
    }
  } else {
    const cancelledFunding = host.funding.cancel(key) || Boolean(rawKey && host.funding.cancel(rawKey));
    const waitCancel = host.waitingStarts.cancel(key);
    const rawWaitCancel = rawKey ? host.waitingStarts.cancel(rawKey) : undefined;
    if (waitCancel) await waitCancel;
    if (rawWaitCancel) await rawWaitCancel;
    if (cancelledFunding || waitCancel || rawWaitCancel) {
      if (rawKey) await host.starting.get(rawKey);
      await host.starting.get(key);
    }
  }
  const active = host.activeRuns.get(key);
  if (normalizedRequestId !== undefined && (!active || active.projectId !== projectId || active.requestId !== normalizedRequestId)) {
    return null;
  }
  const check = host.getMutableSession(projectId, id);
  if (active) (active.stopChecks ??= new Set()).add(check);
  const session = await check;
  active?.stopChecks?.delete(check);
  if (normalizedRequestId !== undefined && host.activeRuns.get(key) !== active) {
    return null;
  }
  if (!session || session.state === 'failed') return session;
  if (active?.projectId === projectId) {
    active.guard.advanceQueue(active.session);
    active.stopped = true;
    for (const resolve of active.pendingApprovals.values()) resolve(false);
    active.pendingApprovals.clear();
    active.abortController.abort();
    await active.promise.catch(() => {
      // fail-open: executeTurn persists errors on the session before settling.
    });
  }

  session.state = 'cancelled';
  session.error = active?.language.copy.stopped ?? (await host.resolveStoppedLabel());
  session.errorCode = 'ABORTED';
  session.billing = undefined;
  session.turnActivity = undefined;
  session.approvals = undefined;
  session.messages = session.messages.map((m) => {
    if (m.status === 'streaming' || m.streaming) return { ...m, status: 'completed', streaming: false };
    if (m.toolEvent && m.toolEvent.status === 'running') {
      return { ...m, toolEvent: { ...m.toolEvent, status: 'failed', finishedAt: Date.now() } };
    }
    return m;
  });
  session.updatedAt = new Date().toISOString();
  await host.saveSession(session);
  host.emitSessionSnapshot(session, true);
  return session;
}

export async function stopCanvasActiveSessions(
  activeRuns: Map<string, StoppableRunEntry>,
  projectId: string,
  canvasId: string,
  stop: (projectId: string, sessionId: string) => Promise<AgentSession | null>,
): Promise<string[]> {
  const target = canvasId.trim();
  if (!target) return [];
  const matchingIds: string[] = [];
  for (const run of activeRuns.values()) {
    if (run.projectId !== projectId) continue;
    if (run.session.canvasId === target || (!run.session.canvasId && target === 'canvas-1')) {
      matchingIds.push(run.session.id);
    }
  }
  if (matchingIds.length === 0) return [];
  await Promise.allSettled(matchingIds.map((sid) => stop(projectId, sid)));
  return matchingIds;
}
