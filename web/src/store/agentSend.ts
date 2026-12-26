import type { StoreApi } from 'zustand';
import { defaultAgentId, selectCliModels } from '@shared/agent-selection';
import { resolveLegacyCanvasId, sessionBelongsToCanvas, summarizeAgentSession } from '@shared/agent-utils';
import { isModelAvailable } from '@shared/model-capabilities';
import type { AgentSession } from '@shared/types';
import type { ProviderSetupPendingAction } from '../components/modals/ProviderSetupModal';
import { api, ApiError } from '../api/client';
import { stopAgentTurnByRequest } from '../api/agent-stop';
import { selectTextModels } from '../platform/models';
import { needsProviderSetupForAgent } from '../utils/providerReadiness';
import { formatUserError } from '../utils/errorDisplay';
import { getTranslations } from '../i18n';
import { agentDraftKey, agentDraftScope, canvasKey, currentAgentContext, linkBilling, showsBillingCard, sortTasksDesc, upsertSessionInList, type AppState } from './useAppStore';

type Draft = Parameters<AppState['sendAgentMessage']>[2];
export type SetupDraft = Omit<Draft, 'agentId' | 'modelId' | 'canvasId'>;
type Destination = { session: AgentSession; modelId: string; revision: string };

export type PendingSelection = {
  sessionId?: string;
  target: { agentId: string; modelId: string };
  result: Promise<AgentSession | null>;
  sending?: boolean;
  movingFrom?: string;
};

// A setup preview can be shown in a picker but must never become a binding.
// Resolve against the live catalog both on first send and after setup.
function agentDestination(state: AppState, session?: AgentSession, implicitModel?: string, launchAgentId?: string) {
  const { userSettings, providers, accountStatus } = state;
  const defaults = userSettings.defaultAgent;
  const agentId = session?.agentId ?? launchAgentId ?? defaultAgentId(defaults?.agentId);
  const bound = session?.modelId && session.modelId !== 'default' ? session.modelId : undefined;
  if (needsProviderSetupForAgent(agentId, accountStatus, providers, state.bootstrapped)) {
    return { setup: true, agentId, modelId: bound } as const;
  }

  const selected = bound ?? implicitModel ?? (session || launchAgentId ? undefined : defaults?.modelId);
  if (agentId !== 'opentv-native') {
    const cli = state.localAgents.find(agent => agent.id === agentId);
    const saved = defaults?.agentId === agentId ? defaults.modelId : undefined;
    const useSaved = state.restoringAgents || state.runtimeConfig.killSwitches?.localAgentsAutoDetect === false;
    const modelId = selectCliModels(cli, selected, defaults?.modelId, useSaved ? saved : undefined).selectedModelId;
    return { agentId, modelId: bound ?? modelId };
  }
  const selection = selectTextModels(
    state.models.filter(isModelAvailable), providers, accountStatus?.signedIn, userSettings.defaultModels?.text,
    selected, undefined, { agentSession: true, hostDefaults: state.standalone ? undefined : state.modelDefaults },
  );
  return { agentId, modelId: selection.unavailable ? undefined : selection.selectedModelId };
}

type SetupAction = Extract<ProviderSetupPendingAction, { kind: 'home-launch' | 'agent-message' }>;

export type SetupLocation = {
  projectId: string; canvasId: string; sessionId?: string;
  originScope?: string; originSessionId?: string;
};

function activeCanvasSession(state: AppState, projectId: string, canvasId: string) {
  const legacy = resolveLegacyCanvasId(state.projects.find(p => p.id === projectId)?.canvases);
  const sessions = (state.sessions[projectId] ?? []).filter(s => sessionBelongsToCanvas(s, canvasId, legacy));
  return sessions.find(s => s.id === state.activeSessionId[canvasKey(projectId, canvasId)]) ?? sessions[0];
}

// Undefined means a new session. Null means the original destination is gone.
export function setupSession(state: AppState, location?: SetupLocation) {
  if (!location) return;
  const { projectId, canvasId, sessionId } = location;
  if (state.activeProjectId !== projectId || state.activeCanvasId !== canvasId) return null;
  const live = activeCanvasSession(state, projectId, canvasId);
  // The local session disappears on first sign-in. Only the explicit Continue
  // action can start fresh, never an automatic replay or a retry after deletion.
  if (!live && state.accountStatus?.signedIn && location.originScope === 'local' &&
      sessionId === location.originSessionId) return;
  return live?.id === sessionId ? live : null;
}

export function setupModelId(state: AppState, action: SetupAction, location: SetupLocation | undefined) {
  const session = setupSession(state, location);
  if (session === null) return null;
  if (!state.modelsLoaded || state.modelsStatus !== 'ready') return;
  const home = action.kind === 'home-launch';
  const target = agentDestination(state, session, undefined, home ? action.agentId : undefined);
  if (target.setup || target.agentId !== action.agentId) return;
  if (!home && action.modelId && target.modelId !== action.modelId) return;
  return target.modelId;
}

export type SendOptions = {
  retryOf?: Draft;
  onPrepared?: (sessionId: string) => void;
  onShortfall?: () => void;
  resumeRevision?: string;
  implicitModelId?: string;
  onSetupAccepted?: () => void;
  launchAgentId?: string;
};

export interface AgentContext {
  store: StoreApi<AppState>;
  signal: AbortSignal;
  setupSignal: AbortSignal;
  prepareCanvas: (projectId: string, canvasId: string) => Promise<string | undefined>;
  pendingSelections: Map<string, PendingSelection>;
  bumpSessionLoadSeq: (key: string) => void;
  staleSessionResponse: (existing: AgentSession | undefined, incoming: AgentSession, before?: AgentSession) => boolean | undefined;
  blockingAgentSessions: Map<string, number>;
  refreshRemoteCanvas: (projectId: string, canvasId: string) => void;
}

function agentNotice(store: StoreApi<AppState>, key: 'auth' | 'model' | 'failed') {
  const { pushToast, locale } = store.getState();
  pushToast(getTranslations(locale).agentFeedback[key], key === 'failed' ? 'error' : 'warning');
}

export function hasPendingSelection(key: string) {
  return currentAgentContext().pendingSelections.has(key);
}

export async function saveAgentSelection(
  projectId: string, canvasId: string, sessionId: string | undefined,
  target: { agentId: string; modelId: string },
  save: (id?: string) => Promise<AgentSession | null>,
  movingFrom?: string,
) {
  const { store, signal, pendingSelections } = currentAgentContext();
  const key = canvasKey(projectId, canvasId);
  if (signal.aborted) return;
  store.getState().fundingWaits?.[agentDraftKey(projectId, canvasId, movingFrom ?? sessionId)]?.abort();
  const previous = pendingSelections.get(key);
  const result = Promise.resolve(previous?.result).then(last => signal.aborted ? null : save(sessionId ?? last?.id)).catch(error => {
    if (signal.aborted) return null;
    if (error instanceof Error) store.getState().pushToast(error.message, 'error');
    else agentNotice(store, 'failed');
    return null;
  });
  const pending = { sessionId, target, result, movingFrom };
  pendingSelections.set(key, pending);
  await result;
  if (pendingSelections.get(key) === pending) pendingSelections.delete(key);
}

export function resolveAgentSend(
  projectId: string, canvasId: string, expected: AgentSession | null | undefined,
  draft: Draft, options: SendOptions = {},
) {
  const context = currentAgentContext();
  const pending = context.pendingSelections.get(canvasKey(projectId, canvasId));
  return prepareAgentSend(context, projectId, canvasId, expected, pending, draft, options, 'message',
    context.prepareCanvas(projectId, canvasId));
}

class FundingCancelled extends Error {
  readonly duplicate: boolean;
  constructor(duplicate = false) {
    super();
    this.duplicate = duplicate;
  }
}

async function withFundingWait<T>(store: StoreApi<AppState>, key: string | undefined, request: (signal?: AbortSignal) => Promise<T>) {
  if (!key) return request();
  const controller = new AbortController();
  const current = store.getState().fundingWaits;
  if (current?.[key]) throw new FundingCancelled(true);
  store.setState({ fundingWaits: { ...current, [key]: controller } });
  try {
    return await request(controller.signal);
  } catch (error) {
    if (controller.signal.aborted) throw new FundingCancelled(false);
    throw error;
  } finally {
    const waits = { ...store.getState().fundingWaits };
    if (waits[key] === controller) {
      delete waits[key];
      store.setState({ fundingWaits: waits });
    }
  }
}

// Read the selection captured by the caller, even if its PATCH settled
// while the lazy module was loading.
async function prepareAgentSend(
  { store, signal, setupSignal, pendingSelections }: AgentContext,
  projectId: string, canvasId: string, expected: AgentSession | null | undefined,
  pending: PendingSelection | undefined, draft: Draft, options: SendOptions,
  delivery: 'turn' | 'message', saving: Promise<string | undefined>,
): Promise<Destination | undefined> {
  if (signal.aborted || pending?.sending) return;
  if (pending) pending.sending = true;
  const revision = await saving;
  if (!revision || signal.aborted) return;
  if (options.resumeRevision && options.resumeRevision !== revision) {
    const { pushToast, locale } = store.getState();
    pushToast(locale === 'zh-CN' ? '画布已改变，请确认后重新发送。' : 'Canvas changed. Review it before resending.', 'warning');
    return;
  }
  const session = pending ? await pending.result : expected;
  if (pending && !session) return;
  const key = canvasKey(projectId, canvasId);
  const latest = pendingSelections.get(key);
  if (signal.aborted || (latest && latest !== pending)) return;
  const state = store.getState();
  // A send already bound to a canvas and session can finish after a tab
  // switch. Never create a session or show setup on the wrong tab.
  const onTarget = state.activeProjectId === projectId && state.activeCanvasId === canvasId;
  if (!onTarget && (!expected || pending || options.resumeRevision)) return;
  const live = activeCanvasSession(state, projectId, canvasId);
  const moving = expected && pending?.movingFrom === expected.id && options.retryOf;
  if (live?.id !== session?.id || (expected && !moving && expected.id !== live?.id)) return;
  const target = pending?.target ?? expected;
  if ((pending?.sessionId && pending.sessionId !== live?.id) ||
      (target && (live?.agentId !== target.agentId || live.modelId !== target.modelId))) {
    agentNotice(store, 'model');
    return;
  }

  const destination = agentDestination(state, live, pending ? undefined : options.implicitModelId, options.launchAgentId);
  const { agentId, modelId } = destination;
  if (destination.setup) {
    if (!onTarget) return;
    // Only a bound model survives setup. Resolve preview IDs against the refreshed catalog.
    const { agentId: _agent, modelId: _model, canvasId: _canvas, ...turn } = draft;
    openAgentSetup(store, setupSignal, {
      originScope: live?.accountOwner ?? agentDraftScope(state.accountStatus),
      kind: 'agent-message', projectId, canvasId, sessionId: live?.id, originSessionId: live?.id, revision, delivery,
      draft: { ...turn, mode: draft.mode ?? live?.mode, reasoning: pending ? live?.reasoning : draft.reasoning },
      agentId, onAccepted: options.onSetupAccepted, ...(modelId ? { modelId } : {}),
    });
    return;
  }
  const explicit = draft.explicitSettings;
  if (!modelId || (draft.agentId && draft.agentId !== agentId) || (draft.modelId && draft.modelId !== modelId) ||
      (explicit?.agentId && explicit.agentId !== agentId) || (explicit?.modelId && explicit.modelId !== modelId)) {
    const signIn = state.accountStatus?.signedIn === false && live?.modelId?.startsWith('opendesign:');
    agentNotice(store, signIn ? 'auth' : 'model');
    return;
  }
  if (live) return { session: live, modelId, revision };

  const waitKey = delivery === 'turn' && agentId === 'opentv-native' && modelId.startsWith('opendesign:')
    ? agentDraftKey(projectId, canvasId) : undefined;
  const created = await withFundingWait(store, waitKey, requestSignal => state.createSession(projectId, {
    firstTurn: delivery === 'turn' && agentId === 'opentv-native' ? {
      models: draft.content.match(/@model:[^\s,;]+/gi)?.join(' ') ?? '',
      mentions: draft.mentions?.filter(item => item.kind === 'model'),
    } : undefined,
    canvasId, agentId, modelId, mode: draft.mode, permissionMode: draft.permissionMode,
    reasoning: draft.reasoning ?? state.userSettings.defaultAgent?.reasoning,
  }, requestSignal)).catch(error => {
    if (error instanceof ApiError && error.status === 409 &&
        (error.body as { code?: string })?.code === 'director_insufficient_balance') throw new FundingDenied(modelId);
    throw error;
  });
  const now = store.getState();
  if (signal.aborted || now.activeSessionId[key] !== created.id || pendingSelections.has(key)) return;
  if (options.resumeRevision && (now.activeProjectId !== projectId || now.activeCanvasId !== canvasId)) return;
  if (created.agentId !== agentId || created.modelId !== modelId || created.canvasId !== canvasId) {
    agentNotice(store, 'model');
    return;
  }
  return { session: created, modelId, revision };
}

class FundingDenied extends Error {}

function matchesSessionSnapshot(current: AgentSession | undefined, incoming: AgentSession, ignoreUpdatedAt = false): boolean {
  if (!current || current.id !== incoming.id) return false;
  if ((current.state ?? 'idle') !== (incoming.state ?? 'idle')
    || (!ignoreUpdatedAt && current.updatedAt !== incoming.updatedAt)
    || (current.lastTurnId ?? '') !== (incoming.lastTurnId ?? '')
    || (current.title ?? '') !== (incoming.title ?? '')
    || (current.errorCode ?? '') !== (incoming.errorCode ?? '')
    || (current.error ?? '') !== (incoming.error ?? '')
    || current.agentId !== incoming.agentId
    || current.modelId !== incoming.modelId
    || current.canvasId !== incoming.canvasId
    || current.mode !== incoming.mode
    || current.permissionMode !== incoming.permissionMode
    || current.reasoning !== incoming.reasoning
    || current.accountOwner !== incoming.accountOwner
    || Boolean(current.turnActivity) !== Boolean(incoming.turnActivity)
    || current.messages.length !== incoming.messages.length) {
    return false;
  }
  for (let i = 0; i < current.messages.length; i++) {
    const a = current.messages[i];
    const b = incoming.messages[i];
    if (a.id !== b.id || a.role !== b.role || a.status !== b.status
      || Boolean(a.streaming) !== Boolean(b.streaming)) {
      return false;
    }
  }
  const curQueue = current.queuedMessages ?? [];
  const incQueue = incoming.queuedMessages ?? [];
  if (curQueue.length !== incQueue.length) return false;
  for (let i = 0; i < curQueue.length; i++) {
    if (curQueue[i].id !== incQueue[i].id
      || curQueue[i].requestId !== incQueue[i].requestId
      || curQueue[i].updatedAt !== incQueue[i].updatedAt) {
      return false;
    }
  }
  return true;
}

export async function sendMessage(
  context: AgentContext, projectId: string, targetCanvasId: string,
  expected: AgentSession | undefined, pending: PendingSelection | undefined, draft: Draft,
  delivery: 'turn' | 'message', options: SendOptions, saving: Promise<string | undefined>,
) {
  const { store, bumpSessionLoadSeq, staleSessionResponse, blockingAgentSessions, refreshRemoteCanvas } = context;
  const { getState: get, setState: set } = store;
  // A picker PATCH and submit can share one click tick. Only the actual
  // picker target counts as an explicit choice, never an implicit default.
  if (pending) {
    const { agentId, modelId } = pending.target;
    if (agentId !== 'opentv-native' && options.retryOf) {
      draft = { ...draft, skillIds: undefined, mentions: draft.mentions?.filter(item => item.kind !== 'skill') };
    }
    draft = { ...draft, agentId, modelId, explicitSettings: { ...draft.explicitSettings, agentId, modelId } };
  }
  let sessionId = expected?.id;
  const reject = (shortfallModel?: string) => {
    // Stage3D owns its own input through setup and retry. Its generated
    // instruction must never be restored into the separate Agent composer.
    if (context.signal.aborted || (delivery === 'message' && (options.onSetupAccepted || options.resumeRevision))) return false;
    const key = agentDraftKey(projectId, targetCanvasId, sessionId);
    const rejected = shortfallModel
      ? { ...draft, shortfall: true, modelId: shortfallModel } : draft;
    set(state => ({ rejectedTurns: { ...state.rejectedTurns, [key]: rejected } }));
    if (shortfallModel) options.onShortfall?.();
    return false;
  };
  const { userSettings } = get();
  const input = !expected && !pending
    ? { permissionMode: userSettings.permissionMode, reasoning: userSettings.defaultAgent?.reasoning, ...draft }
    : draft;
  let target;
  try {
    target = await prepareAgentSend(context, projectId, targetCanvasId, expected, pending, input, options, delivery, saving);
  } catch (err) {
    if (err instanceof FundingCancelled) return reject();
    if (err instanceof FundingDenied) return reject(err.message);
    if (!context.signal.aborted) get().pushToast(err instanceof Error ? err.message : 'Session creation failed', 'error');
    return reject();
  }
  if (!target || context.signal.aborted) return reject();
  const { session, modelId } = target;
  sessionId = session.id;
  options.onPrepared?.(sessionId);
  const payload = {
    ...input, agentId: session.agentId, modelId,
    ...(pending ? { reasoning: session.reasoning } : {}),
  };
  const now = new Date().toISOString();
  const tempUserId = `msg-u-${Date.now()}`;
  const tempAssistantId = `msg-a-${Date.now() + 1}`;

  if (delivery === 'message') set((state) => {
    const list = state.sessions[projectId] ?? [];
    const updated = list.map((s) => {
      if (s.id !== sessionId) return s;
      return {
        ...s,
        agentId: payload.agentId ?? s.agentId,
        modelId: payload.modelId ?? s.modelId,
        mode: payload.mode ?? s.mode,
        messages: [
          ...s.messages,
          {
            id: tempUserId,
            role: 'user' as const,
            content: payload.content,
            createdAt: now,
            mentions: payload.mentions,
            attachments: payload.attachments,
          },
          {
            id: tempAssistantId,
            role: 'assistant' as const,
            content: '',
            createdAt: now,
            agentId: payload.agentId ?? s.agentId,
            modelId: payload.modelId ?? s.modelId,
            streaming: true,
            toolCalls: [],
          },
        ],
      };
    });
    return { sessions: { ...state.sessions, [projectId]: updated } };
  });

  const invalidateLoads = (canvasId: string) => {
    bumpSessionLoadSeq(canvasKey(projectId, canvasId));
    bumpSessionLoadSeq('project:' + projectId);
  };
  invalidateLoads(targetCanvasId);
  if (delivery === 'message') {
    blockingAgentSessions.set(sessionId, (blockingAgentSessions.get(sessionId) ?? 0) + 1);
  }
  let turnRequestId: string | undefined;
  let turnWaitKey: string | undefined;
  const before = get().sessions[projectId]?.find(item => item.id === sessionId);
  const rejectedKey = agentDraftKey(projectId, targetCanvasId, sessionId);
  const rejectedBefore = get().rejectedTurns[rejectedKey];
  const applySessionUpdate = (nextSession: AgentSession, requireExisting = false) => {
    const isStale = (current: AgentSession | undefined) =>
      (requireExisting && !current)
      || Boolean(staleSessionResponse(current, nextSession, before))
      || (requireExisting
        && current?.state === 'running'
        && current.updatedAt === nextSession.updatedAt
        && current.messages.length === nextSession.messages.length
        && (nextSession.state !== 'cancelled'
          || !nextSession.messages.length
          || current.messages.at(-1)?.id !== nextSession.messages.at(-1)?.id));
    if (isStale(get().sessions[projectId]?.find((s) => s.id === nextSession.id))) return false;
    invalidateLoads(nextSession.canvasId?.trim() || targetCanvasId);
    const projectName = get().projects.find((p) => p.id === projectId)?.name;
    let applied = false;
    set((state) => {
      const list = state.sessions[projectId] ?? [];
      if (isStale(list.find((s) => s.id === nextSession.id))) return {};
      applied = true;
      return {
        sessions: { ...state.sessions, [projectId]: upsertSessionInList(list, nextSession) },
        agentTasks: sortTasksDesc([
          summarizeAgentSession(nextSession, projectName),
          ...state.agentTasks.filter((t) => t.id !== nextSession.id),
        ]),
      };
    });
    return applied;
  };
  try {
    turnWaitKey = expected && !session.messages.length && session.agentId === 'opentv-native' && modelId.startsWith('opendesign:')
      ? agentDraftKey(projectId, targetCanvasId, session.id) : undefined;
    turnRequestId = delivery === 'turn' && turnWaitKey
      ? (globalThis.crypto?.randomUUID?.() ?? `req-${Date.now()}-${Math.random().toString(36).slice(2)}`)
      : undefined;
    const body = {
      ...payload, expectedRevision: target.revision, locale: get().locale,
      ...(turnRequestId ? { requestId: turnRequestId } : {}),
      ...(get().standalone && get().accountStatus?.accountScope ? { expectedAccountScope: get().accountStatus?.accountScope } : {}),
    };
    const res = delivery === 'turn'
      ? await withFundingWait(store, turnWaitKey, signal => api.startAgentTurn(projectId, session.id, body, signal))
      : await api.sendAgentMessage(projectId, sessionId, body, body.stagePrompt ? options.onSetupAccepted : undefined);
    if (context.signal.aborted) return false;
    if (res.session) applySessionUpdate(res.session);
    if (delivery === 'turn') {
      // A home retry rebuilds the payload. Only retire the exact rejected
      // submission, never a later draft with identical content.
      if (options.retryOf) {
        const remaining = { ...get().rejectedTurns };
        const original = agentDraftKey(projectId, targetCanvasId, expected?.id);
        const destination = agentDraftKey(projectId, targetCanvasId, sessionId);
        if (remaining[original] === options.retryOf) delete remaining[original];
        if (remaining[destination]?.movedFrom === options.retryOf) delete remaining[destination];
        set({ rejectedTurns: remaining });
      }
      return true;
    }
    refreshRemoteCanvas(projectId, targetCanvasId);
    void get().refreshProjectAssets(projectId);
  } catch (err) {
    if (context.signal.aborted) return false;
    if (err instanceof FundingCancelled) {
      if (!err.duplicate && expected && turnRequestId) {
        let appliedStopSession = false;
        try {
          const stopped = await stopAgentTurnByRequest(projectId, sessionId, turnRequestId);
          if (context.signal.aborted) return false;
          if (stopped.stopped && stopped.session) {
            if (!applySessionUpdate(stopped.session, true)) {
              const live = get().sessions[projectId]?.find((s) => s.id === sessionId);
              if (!matchesSessionSnapshot(live, stopped.session)) return false;
            }
            appliedStopSession = true;
          }
        } catch (checkErr) {
          if (context.signal.aborted) return false;
          console.warn('[agent-send] Failed to confirm cancelled turn state:', checkErr);
        }
        const liveState = get();
        const current = liveState.sessions[projectId]?.find((s) => s.id === sessionId);
        const sessionTargetChanged = Boolean(before
          && current
          && (current.agentId !== before.agentId
            || current.modelId !== before.modelId
            || current.canvasId !== before.canvasId));
        const isRollbackOfBefore = Boolean(before
          && current
          && current.state !== 'running'
          && current.state !== 'waiting'
          && (!before.updatedAt || current.updatedAt >= before.updatedAt)
          && matchesSessionSnapshot(current, before, true));
        if (!current
          || sessionTargetChanged
          || liveState.rejectedTurns[rejectedKey] !== rejectedBefore
          || (turnWaitKey && liveState.fundingWaits?.[turnWaitKey])
          || (!appliedStopSession && current !== before && !isRollbackOfBefore)) {
          return false;
        }
      }
      return reject();
    }
    // Discovery may have replaced the startup catalog while the picker was open.
    // Read its cached result without re-running probes or replaying the user's turn.
    const code = err instanceof ApiError && (err.status === 400 || err.status === 409)
      ? (err.body as { code?: string } | undefined)?.code?.toLowerCase() : undefined;
    if (delivery === 'turn' && code === 'director_insufficient_balance') return reject(modelId);
    const stale = code === 'stale_agent_selection' || code === 'canvas_revision_conflict';
    const unsaved = code === 'agent_turn_not_saved';
    const providerMismatch = code === 'session_provider_mismatch';
    const rejected = stale || unsaved || providerMismatch || code === 'agent_settings_conflict' || code === 'session_canvas_mismatch';
    if (providerMismatch) void get().loadSessions(projectId, targetCanvasId);
    if (stale) refreshRemoteCanvas(projectId, targetCanvasId);
    if (!rejected && payload.agentId && payload.agentId !== 'opentv-native') void get().refreshAgents();
    const msg = providerMismatch ? getTranslations(get().locale).agentFeedback.model : unsaved
      ? (get().locale === 'zh-CN' ? '无法读取画布或保存消息。已保留草稿，请检查项目后重试。' : 'Could not load the canvas or save your message. Draft retained. Check the project before retrying.')
      : stale
        ? (get().locale === 'zh-CN' ? '画布已改变。请核对最新内容与选中节点后重新发送。' : 'Canvas changed. Review the canvas and selection before resending.')
        : err instanceof Error ? err.message : 'Agent request failed';
    const billing = linkBilling(err);
    if (billing) {
      await get().loadSessions(projectId);
      if (showsBillingCard(get(), projectId, sessionId)) return reject();
    }
    get().pushToast(msg, 'error', billing);
    if (delivery === 'turn') return reject();
    set((state) => {
      const list = state.sessions[projectId] ?? [];
      const updated = list.map((s) => {
        if (s.id !== sessionId) return s;
        if (rejected) {
          return { ...s, messages: s.messages.filter((m) => m.id !== tempUserId && m.id !== tempAssistantId) };
        }
        return {
          ...s,
          messages: s.messages.map((m) =>
            m.id === tempAssistantId
              ? { ...m, streaming: false, content: m.content || formatUserError(msg, get().locale, { context: 'agent' }) }
              : m,
          ),
        };
      });
      return { sessions: { ...state.sessions, [projectId]: updated } };
    });
    return reject();
  } finally {
    if (delivery === 'message') {
      const remaining = (blockingAgentSessions.get(sessionId) ?? 1) - 1;
      if (remaining <= 0) blockingAgentSessions.delete(sessionId);
      else blockingAgentSessions.set(sessionId, remaining);
    }
  }
  return true;
}

// The settings page replaces the modal. Only offer explicit continuation
// when the user returns to the originating canvas after configuring BYOK.
function openAgentSetup(
  store: StoreApi<AppState>,
  signal: AbortSignal,
  pendingAction: Omit<Extract<ProviderSetupPendingAction, { kind: 'agent-message' }>, 'rememberSession'>,
) {
  // The continuation outlives the mounted modal, including after a rejected turn.
  let modal = { kind: 'provider-setup', pendingAction: { ...pendingAction, rememberSession } } as const;
  function rememberSession(sessionId: string) {
    if (store.getState().modal !== modal || modal.pendingAction.sessionId === sessionId) return;
    modal = { ...modal, pendingAction: { ...modal.pendingAction, sessionId } };
    store.setState({ modal });
  }
  store.setState({ modal });
  const unsubscribe = store.subscribe((state, previous) => {
    if (state.modal === modal || state.route === 'settings') return;
    if (previous.route === 'settings' && state.route === 'workspace' &&
        state.activeProjectId === pendingAction.projectId && state.activeCanvasId === pendingAction.canvasId) {
      store.setState({ modal });
      return;
    }
    cleanup();
  });
  function cleanup() {
    unsubscribe();
    signal.removeEventListener('abort', cleanup);
  }
  signal.addEventListener('abort', cleanup, { once: true });
}
