import type { AgentQueuedMessage, AgentSession } from '../../shared/types.ts';
import { sanitizeId } from '../projects/store.ts';
import type { DirectorFunding, FundingQueueReconciliation } from './director-funding.ts';
import { SessionProviderMismatchError } from './session-provider.ts';
import { AgentSettingsConflict } from './turn-decisions.ts';

export class TurnRollbackError extends Error {
  constructor(cause: unknown) {
    super('Failed to persist turn rollback.', { cause });
    this.name = 'TurnRollbackError';
  }
}

function findRollbackError(error: unknown): TurnRollbackError | undefined {
  if (error instanceof TurnRollbackError) return error;
  if (error instanceof Error && error.cause instanceof TurnRollbackError) return error.cause;
  return undefined;
}

interface PendingStartEntry {
  requestId?: string;
  autoDrain?: boolean;
  controller: AbortController;
  done: Promise<void>;
  cancelError?: unknown;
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

export async function waitWhileBusy(
  gates: Map<string, Promise<void>>,
  key: string,
  signal: AbortSignal,
): Promise<void> {
  while (gates.has(key) && !signal.aborted) {
    const gate = gates.get(key);
    if (!gate) break;
    await raceWithAbortSignals(gate, [signal]);
  }
}

export async function runAfterPreparing(
  gates: Map<string, Promise<void>>,
  key: string,
  signal: AbortSignal,
  run: () => Promise<void>,
): Promise<void> {
  for (let retries = 0; ; retries++) {
    await waitWhileBusy(gates, key, signal);
    if (signal.aborted) return;
    try {
      await run();
      return;
    } catch (error) {
      if (error instanceof AgentSettingsConflict && !signal.aborted && retries < 16) continue;
      throw error;
    }
  }
}

export interface CancelPendingStartsResult {
  settled: Promise<void>;
  readonly done: Promise<void>;
  cancelledWaiting: boolean;
  cancelledRunning: boolean;
  cancelledAutoDrain: boolean;
}

export class PendingTurnStarts {
  private readonly waiting = new Map<string, Set<PendingStartEntry>>();
  private readonly running = new Map<string, Set<PendingStartEntry>>();
  private readonly unconditionalStops = new Map<string, number>();

  beginUnconditionalStop(key: string): () => void {
    this.unconditionalStops.set(key, (this.unconditionalStops.get(key) ?? 0) + 1);
    return () => {
      const next = (this.unconditionalStops.get(key) ?? 1) - 1;
      if (next <= 0) this.unconditionalStops.delete(key);
      else this.unconditionalStops.set(key, next);
    };
  }

  hasUnconditionalStop(key: string): boolean {
    return (this.unconditionalStops.get(key) ?? 0) > 0;
  }

  private addEntry(store: Map<string, Set<PendingStartEntry>>, key: string, entry: PendingStartEntry): void {
    let set = store.get(key);
    if (!set) {
      set = new Set();
      store.set(key, set);
    }
    set.add(entry);
  }

  private removeEntry(store: Map<string, Set<PendingStartEntry>>, key: string, entry: PendingStartEntry): void {
    const set = store.get(key);
    if (!set) return;
    set.delete(entry);
    if (set.size === 0 && store.get(key) === set) store.delete(key);
  }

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
    run: (startSignal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    input.signal?.throwIfAborted();
    input.fundingPreview?.signal?.throwIfAborted();
    let waitKey = startingKey;
    try {
      waitKey = runKey(projectId, sanitizeId(sessionId));
    } catch {
      // fail-open: invalid session IDs keep raw key so downstream validation reports the canonical error.
    }
    const requestId = input.requestId?.trim() || undefined;
    const controller = new AbortController();
    const done = Promise.withResolvers<void>();
    const entry: PendingStartEntry = { requestId, controller, done: done.promise };
    let gate: PromiseWithResolvers<void> | undefined;
    try {
      const checkCancelHold = () => {
        if (requestId && (funding.consumeCancelHold(waitKey, requestId)
          || (startingKey !== waitKey && funding.consumeCancelHold(startingKey, requestId)))) {
          throw onStoppedError();
        }
      };
      checkCancelHold();
      if (starting.has(startingKey)) {
        this.addEntry(this.waiting, waitKey, entry);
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
        } finally {
          this.removeEntry(this.waiting, waitKey, entry);
        }
        checkCancelHold();
      }
      beforeAcquire();
      gate = Promise.withResolvers<void>();
      starting.set(startingKey, gate.promise);
      this.addEntry(this.running, waitKey, entry);
      if (controller.signal.aborted) throw onStoppedError();
      return await run(controller.signal);
    } catch (error) {
      const rollbackErr = controller.signal.aborted ? findRollbackError(error) : undefined;
      if (rollbackErr) entry.cancelError = rollbackErr;
      throw error;
    } finally {
      this.removeEntry(this.running, waitKey, entry);
      if (gate) {
        if (starting.get(startingKey) === gate.promise) starting.delete(startingKey);
        gate.resolve();
      }
      done.resolve();
    }
  }

  async trackRunning<T>(
    key: string,
    funding: DirectorFunding,
    run: (startSignal: AbortSignal, setRequestId: (id?: string) => boolean) => Promise<T>,
    autoDrain = false,
  ): Promise<T> {
    const controller = new AbortController();
    const done = Promise.withResolvers<void>();
    const entry: PendingStartEntry = { autoDrain, controller, done: done.promise };
    this.addEntry(this.running, key, entry);
    try {
      return await run(controller.signal, id => {
        const normalized = id?.trim() || undefined;
        entry.requestId = normalized;
        if (normalized && funding.consumeCancelHold(key, normalized, autoDrain)) controller.abort();
        return controller.signal.aborted;
      });
    } catch (error) {
      const rollbackErr = controller.signal.aborted ? findRollbackError(error) : undefined;
      if (rollbackErr) entry.cancelError = rollbackErr;
      throw error;
    } finally {
      this.removeEntry(this.running, key, entry);
      done.resolve();
    }
  }

  hasOtherRunning(key: string, expectedRequestId?: string): boolean {
    const set = this.running.get(key);
    if (!set?.size) return false;
    for (const entry of set) {
      if (entry.controller.signal.aborted) continue;
      if (expectedRequestId === undefined || entry.requestId !== expectedRequestId) return true;
    }
    return false;
  }

  hasActive(key: string): boolean {
    const live = (store: Map<string, Set<PendingStartEntry>>) => {
      const set = store.get(key);
      if (!set?.size) return false;
      for (const entry of set) {
        if (!entry.controller.signal.aborted) return true;
      }
      return false;
    };
    return live(this.waiting) || live(this.running);
  }

  cancel(key: string, expectedRequestId?: string, excludeSignal?: AbortSignal): CancelPendingStartsResult | undefined {
    const matched: PendingStartEntry[] = [];
    let cancelledWaiting = false;
    let cancelledRunning = false;
    let cancelledAutoDrain = false;
    const collect = (store: Map<string, Set<PendingStartEntry>>, isRunning: boolean) => {
      const set = store.get(key);
      if (!set?.size) return;
      for (const entry of set) {
        if (excludeSignal && entry.controller.signal === excludeSignal) continue;
        if (expectedRequestId !== undefined && entry.requestId !== expectedRequestId) continue;
        matched.push(entry);
        if (isRunning) cancelledRunning = true;
        else cancelledWaiting = true;
        if (entry.autoDrain) cancelledAutoDrain = true;
      }
    };
    collect(this.waiting, false);
    collect(this.running, true);
    if (!matched.length) return undefined;
    for (const entry of matched) entry.controller.abort();
    const settled = Promise.all(matched.map(entry => entry.done)).then(() => undefined);
    return {
      settled,
      get done() {
        return settled.then(() => {
          const err = matched.find(entry => entry.cancelError !== undefined)?.cancelError;
          if (err !== undefined) throw err;
        });
      },
      cancelledWaiting,
      cancelledRunning,
      cancelledAutoDrain,
    };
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
  scheduleQueueDrain?: (projectId: string, sessionId: string, session: AgentSession) => void;
}

export function isTurnAbortError(
  input: { signal?: AbortSignal; fundingPreview?: { signal?: AbortSignal } },
): boolean {
  return Boolean(input.signal?.aborted || input.fundingPreview?.signal?.aborted);
}

export function combineAdmissionSignal(base: AbortSignal, admission?: AbortSignal): AbortSignal {
  return admission ? AbortSignal.any([base, admission]) : base;
}

export function combineTurnSignals(...signals: Array<AbortSignal | undefined>): AbortSignal | undefined {
  const active = signals.filter((signal): signal is AbortSignal => Boolean(signal));
  if (!active.length) return undefined;
  return active.length === 1 ? active[0] : AbortSignal.any(active);
}

export async function throwIfPrepareAborted(
  signal: AbortSignal | undefined,
  session: AgentSession,
  rollbackSnapshot: AgentSession | undefined,
  saveSession: (session: AgentSession) => Promise<unknown>,
  emitSessionSnapshot: (session: AgentSession, force?: boolean) => void,
  committedStoppedLabel?: string,
): Promise<void> {
  if (!signal?.aborted) return;
  if (committedStoppedLabel !== undefined) {
    session.state = 'cancelled';
    session.error = committedStoppedLabel;
    session.errorCode = 'ABORTED';
    session.billing = undefined;
    session.turnActivity = undefined;
    session.approvals = undefined;
    session.updatedAt = new Date().toISOString();
    try {
      await saveSession(session);
    } catch (err) {
      throw new TurnRollbackError(err);
    }
    emitSessionSnapshot(session, true);
  } else if (rollbackSnapshot) {
    await rollbackAbortedTurn(session, rollbackSnapshot, saveSession, emitSessionSnapshot);
  }
  signal.throwIfAborted();
}

export async function rollbackAbortedTurn(
  session: AgentSession,
  snapshot: AgentSession,
  saveSession: (session: AgentSession) => Promise<unknown>,
  emitSessionSnapshot: (session: AgentSession, force?: boolean) => void,
): Promise<void> {
  const restored: AgentSession = { ...snapshot, updatedAt: new Date().toISOString() };
  try {
    await saveSession(restored);
  } catch (err) {
    throw new TurnRollbackError(err);
  }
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
    throw new TurnRollbackError(err);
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
  excludeStartSignal?: AbortSignal,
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
  const releaseUnconditional = expectedRequestId === undefined ? host.waitingStarts.beginUnconditionalStop(key) : undefined;
  const releaseRawUnconditional = expectedRequestId === undefined && rawKey
    ? host.waitingStarts.beginUnconditionalStop(rawKey)
    : undefined;
  try {
  const drainUnconditionalPending = async () => {
    for (;;) {
      const cancelledFunding = host.funding.cancel(key) || Boolean(rawKey && host.funding.cancel(rawKey));
      const waitCancel = host.waitingStarts.cancel(key, undefined, excludeStartSignal);
      const rawWaitCancel = rawKey ? host.waitingStarts.cancel(rawKey, undefined, excludeStartSignal) : undefined;
      if (waitCancel) await waitCancel.done;
      if (rawWaitCancel) await rawWaitCancel.done;
      const pendingRawStart = rawKey ? host.starting.get(rawKey) : undefined;
      const pendingStart = host.starting.get(key);
      const pendingPrepare = !excludeStartSignal ? host.preparing.get(key) : undefined;
      if (pendingRawStart) await pendingRawStart;
      if (pendingStart) await pendingStart;
      if (pendingPrepare) await pendingPrepare;
      if (!cancelledFunding && !waitCancel && !rawWaitCancel && !pendingRawStart && !pendingStart && !pendingPrepare) break;
    }
  };
  if (expectedRequestId !== undefined) {
    if (!normalizedRequestId) return null;
    let cancelledPending = false;
    let cancelledAutoDrain = false;
    let resumeSnap: AgentSession | null = null;
    let conflictRetries = 0;
    const onHoldCancel = (autoDrain?: boolean) => {
      cancelledPending = true;
      if (autoDrain) cancelledAutoDrain = true;
    };
    const releaseKey = host.funding.holdCancel(key, normalizedRequestId, onHoldCancel);
    const releaseRaw = rawKey ? host.funding.holdCancel(rawKey, normalizedRequestId, onHoldCancel) : undefined;
    try {
      for (;;) {
        let cancelledWaiting = false;
        let cancelledRunning = false;
        const cancelledFunding = host.funding.cancel(key, normalizedRequestId)
          || Boolean(rawKey && host.funding.cancel(rawKey, normalizedRequestId));
        if (cancelledFunding) cancelledPending = true;
        const waitCancel = host.waitingStarts.cancel(key, normalizedRequestId);
        const rawWaitCancel = rawKey ? host.waitingStarts.cancel(rawKey, normalizedRequestId) : undefined;
        if (waitCancel) {
          await waitCancel.done;
          cancelledWaiting ||= waitCancel.cancelledWaiting;
          cancelledRunning ||= waitCancel.cancelledRunning;
          cancelledAutoDrain ||= waitCancel.cancelledAutoDrain;
        }
        if (rawWaitCancel) {
          await rawWaitCancel.done;
          cancelledWaiting ||= rawWaitCancel.cancelledWaiting;
          cancelledRunning ||= rawWaitCancel.cancelledRunning;
          cancelledAutoDrain ||= rawWaitCancel.cancelledAutoDrain;
        }
        if (cancelledRunning) cancelledPending = true;
        if (!cancelledFunding && !cancelledRunning) {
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
        const candidate = await host.getMutableSession(projectId, id);
        if (!candidate?.queuedMessages?.some(q => q.requestId === normalizedRequestId)) {
          if (cancelledPending) {
            resumeSnap = candidate;
            return candidate;
          }
          const promoted = host.activeRuns.get(key);
          if (!promoted || promoted.projectId !== projectId || promoted.requestId !== normalizedRequestId) return null;
          break;
        }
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
        if (removedSession) {
          resumeSnap = removedSession;
          return removedSession;
        }
        if (cancelledPending) {
          resumeSnap = await host.getMutableSession(projectId, id);
          return resumeSnap;
        }
        const promoted = host.activeRuns.get(key);
        if (!promoted || promoted.projectId !== projectId || promoted.requestId !== normalizedRequestId) return null;
        break;
      }
    } finally {
      releaseKey();
      releaseRaw?.();
      if (cancelledAutoDrain && resumeSnap?.state === 'idle' && resumeSnap.queuedMessages?.length
        && !host.activeRuns.has(key) && !host.starting.has(key)
        && !host.waitingStarts.hasActive(key) && !host.waitingStarts.hasUnconditionalStop(key)
        && !(rawKey && (host.starting.has(rawKey) || host.waitingStarts.hasActive(rawKey) || host.waitingStarts.hasUnconditionalStop(rawKey)))) {
        host.scheduleQueueDrain?.(projectId, id, resumeSnap);
      }
    }
  } else {
    await drainUnconditionalPending();
  }
  const active = host.activeRuns.get(key);
  if (normalizedRequestId !== undefined && (!active || active.projectId !== projectId || active.requestId !== normalizedRequestId)) {
    return null;
  }
  const check = host.getMutableSession(projectId, id);
  if (active) (active.stopChecks ??= new Set()).add(check);
  const session = await check;
  active?.stopChecks?.delete(check);
  if (normalizedRequestId !== undefined && (host.activeRuns.get(key) !== active || active?.session.state === 'idle')) {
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
  const hasOtherTurn = () => {
    const live = host.activeRuns.get(key);
    if (live && live !== active) return true;
    if (host.starting.has(key) || (rawKey && host.starting.has(rawKey))) return true;
    return host.waitingStarts.hasOtherRunning(key, normalizedRequestId)
      || Boolean(rawKey && host.waitingStarts.hasOtherRunning(rawKey, normalizedRequestId));
  };
  if (normalizedRequestId !== undefined && active) {
    if (active.session.state === 'idle') return null;
    if (hasOtherTurn()) return active.session.state === 'cancelled' ? active.session : null;
  }

  let stoppedLabel = active?.language.copy.stopped;
  if (expectedRequestId === undefined) {
    if (stoppedLabel === undefined) stoppedLabel = await host.resolveStoppedLabel();
    for (;;) {
      await drainUnconditionalPending();
      const late = host.activeRuns.get(key);
      if (!late || late.projectId !== projectId) break;
      late.guard.advanceQueue(late.session);
      late.stopped = true;
      for (const resolve of late.pendingApprovals.values()) resolve(false);
      late.pendingApprovals.clear();
      late.abortController.abort();
      await late.promise.catch(() => {
        // fail-open: executeTurn persists errors on the session before settling.
      });
    }
  } else if (stoppedLabel === undefined) {
    stoppedLabel = await host.resolveStoppedLabel();
  }
  let saveGate: PromiseWithResolvers<void> | undefined;
  if (!excludeStartSignal) {
    while (host.preparing.has(key)) await host.preparing.get(key);
    saveGate = Promise.withResolvers<void>();
    host.preparing.set(key, saveGate.promise);
  }
  try {
    const target = (await host.getMutableSession(projectId, id)) ?? session;
    if (normalizedRequestId !== undefined && active) {
      if (active.session.state === 'idle') return null;
      if (hasOtherTurn() || (active.session.state === 'cancelled' && target.state !== 'cancelled')) {
        return active.session.state === 'cancelled' ? active.session : null;
      }
    }
    if (target.state === 'failed') return target;
    target.state = 'cancelled';
    target.error = stoppedLabel;
    target.errorCode = 'ABORTED';
    target.billing = undefined;
    target.turnActivity = undefined;
    target.approvals = undefined;
    target.messages = target.messages.map((m) => {
      if (m.status === 'streaming' || m.streaming) return { ...m, status: 'completed', streaming: false };
      if (m.toolEvent && m.toolEvent.status === 'running') {
        return { ...m, toolEvent: { ...m.toolEvent, status: 'failed', finishedAt: Date.now() } };
      }
      return m;
    });
    target.updatedAt = new Date().toISOString();
    await host.saveSession(target);
    host.emitSessionSnapshot(target, true);
    return target;
  } finally {
    if (saveGate) {
      if (host.preparing.get(key) === saveGate.promise) host.preparing.delete(key);
      saveGate.resolve();
    }
  }
  } finally {
    releaseUnconditional?.();
    releaseRawUnconditional?.();
  }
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
