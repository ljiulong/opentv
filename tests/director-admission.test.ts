import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { setImmediate as nextTask } from 'node:timers/promises';
import test from 'node:test';
import { consumeFirstTurn, prepareFirstTurn, previewDirectorFunding } from '../server/agents/director-funding.ts';
import { fundingFixture } from './director-funding-fixture.ts';
import { canvasFixture, loadUi, sessionFixture } from './helpers/agent-context-fixture.ts';

const modelId = 'opendesign:director';
const postJson = (base: string, pid: string, sid: string, ep: string, body: unknown) =>
  fetch(`${base}/api/projects/${pid}/agent/sessions/${sid}/${ep}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

for (const [balance, mode, delay, blocked, budget] of [
  ['0', 'empty', 700, true, 3000],
  ['0', 'empty', 1500, true, 3000],
  [undefined, 'empty', 1500, true, 3000],
  ['0', 'timeout', 3500, false, 3000],
  ['0', 'offline', 0, false, 3000],
  ['2', 'funded', 150, false, 800],
  ['2', 'funded', 1500, false, 800],
  ['2', 'empty', 150, true, 800],
] as const) test('first turn ' + balance + ' USD, ' + mode + ' at ' + delay + ' ms', { timeout: 15000 }, async t => {
  const { handle, upstream, funding, queries } = await fundingFixture(t);
  upstream.balance = balance;
  upstream.mode = mode;
  const account = await handle.providers.getAccountStatus(true);
  assert.equal(account.billing?.balanceUsd, balance === undefined ? undefined : Number(balance));
  const release = Promise.withResolvers<void>();
  funding.hold = release.promise;
  const pending = new Map();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let settled = false;
  const attempt = prepareFirstTurn(pending, 'session', handle.providers, true, account.accountScope, modelId)
    .finally(() => { settled = true; });
  await funding.started.promise;
  if (mode !== 'offline') {
    t.mock.timers.tick(Math.min(delay, budget - 1));
    await nextTask();
    assert.equal(settled, false);
    assert.equal(pending.size, 0);
    if (delay >= budget) t.mock.timers.tick(1);
    else release.resolve();
  }
  if (delay >= budget) {
    await nextTask();
    assert.equal(settled, true);
  }
  assert.equal(await attempt, blocked);
  assert.equal(pending.has('session'), !blocked);
  assert.equal(queries.length, 1);
  release.resolve();
  t.mock.timers.reset();
});

for (const pi of [true, false]) test('empty session waits for slow shortfall, pi=' + pi, { timeout: 15000 }, async t => {
  const { handle, funding, queries } = await fundingFixture(t);
  t.mock.method(handle.providers, 'resolveModel', async (id: string) => ({
    model: { id }, provider: { kind: 'opendesign-account' },
  }));
  const release = Promise.withResolvers<void>();
  funding.hold = release.promise;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const attempt = consumeFirstTurn(new Map(), 'empty', handle.providers, modelId, pi);
  await funding.started.promise;
  t.mock.timers.tick(1500);
  release.resolve();
  assert.ok((await attempt).blocked);
  assert.equal(queries.length, 1);
  t.mock.timers.reset();
});

for (const action of ['stop', 'delete', 'model', 'logout', 'workspace', 'disconnect', 'shutdown'] as const) {
  test('cancel a pending funding request on ' + action, { timeout: 15000 }, async t => {
    const { handle, upstream, funding, url, workspaces } = await fundingFixture(t);
    const runtime = handle.agentRuntime;
    const { project, canvas } = await handle.store.createProject({ name: 'Cancellation' });
    const session = await runtime.createSession(project.id, { canvasId: canvas.id, modelId });
    const controller = new AbortController();
    const finished = Promise.withResolvers<void>();
    const start = runtime.startTurn.bind(runtime);
    t.mock.method(runtime, 'startTurn', (...args: Parameters<typeof start>) => start(...args).finally(finished.resolve));
    upstream.mode = 'timeout';
    const post = (path: string, body: object) => fetch(url + '/api/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: controller.signal,
    });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const response = post('projects/' + project.id + '/agent/sessions/' + session.id + '/turn', { content: 'Sunrise' })
      .catch((error: Error) => error.name);
    await funding.started.promise;
    assert.equal(runtime.hasActiveTurns, true);
    switch (action) {
      case 'stop':
        assert.equal((await runtime.stopSession(project.id, session.id))?.state, 'cancelled');
        break;
      case 'delete':
        assert.ok(await runtime.deleteSession(project.id, session.id));
        break;
      case 'model':
        assert.equal((await runtime.updateSession(project.id, session.id, { modelId: 'opendesign:other' }))?.modelId, 'opendesign:other');
        break;
      case 'logout':
        t.mock.method(handle.providers, 'logoutAccount', async () => ({ signedIn: false }));
        assert.equal((await post('account/logout', {})).status, 200);
        break;
      case 'workspace':
        workspaces.push({ ...workspaces[0], workspaceId: 'other', isDefault: false });
        assert.equal((await post('account/workspace', { workspaceId: 'other' })).status, 200);
        break;
      case 'disconnect':
        controller.abort();
        break;
      case 'shutdown':
        await handle.close();
        break;
    }
    await finished.promise;
    await funding.closed.promise;
    const result = await response;
    if (action === 'disconnect') assert.equal(result, 'AbortError');
    else assert.equal(typeof result === 'string' ? result : result.status, 409);
    t.mock.timers.tick(5000);
    assert.equal(runtime.hasActiveTurns, false);
    assert.equal(upstream.completions, 0);
    t.mock.timers.reset();
  });
}

test('cancel creation without a handoff and remove the listener even when lookup never settles', async t => {
  const { handle, upstream } = await fundingFixture(t);
  const controller = new AbortController();
  const pending = new Map();
  t.mock.method(handle.providers, 'getAgentLinkProfile', () => new Promise(() => {}));
  const attempt = prepareFirstTurn(pending, 'new', handle.providers, true, undefined, modelId, controller.signal);
  controller.abort();
  await assert.rejects(attempt, { name: 'AbortError' });
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  assert.equal(pending.size, 0);
  assert.equal(upstream.completions, 0);
});

test('a cloud 402 retires the funded hint for the next admission', { timeout: 30000 }, async t => {
  const { handle, upstream, funding } = await fundingFixture(t);
  upstream.balance = '2';
  await handle.providers.getAccountStatus(true);
  const { project, canvas } = await handle.store.createProject({ name: 'Last credit' });
  const session = await handle.agentRuntime.createSession(project.id, { canvasId: canvas.id, modelId });
  upstream.mode = 'late';
  await assert.rejects(handle.agentRuntime.sendMessage(project.id, session.id, { content: 'Sunrise' }), {
    code: 'insufficient_balance', linkStatus: 402,
  });
  assert.equal(upstream.completions, 1);
  upstream.mode = 'empty';
  const release = Promise.withResolvers<void>();
  funding.hold = release.promise;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const signal = new AbortController().signal;
  const attempt = previewDirectorFunding(handle.providers, true, modelId, true, undefined, signal);
  await funding.started.promise;
  t.mock.timers.tick(1500);
  release.resolve();
  assert.ok((await attempt).blocked);
  assert.equal(getEventListeners(signal, 'abort').length, 0);
  t.mock.timers.reset();
});

for (const event of ['disconnect', 'account change', 'shutdown']) {
  test('cancel new session creation on ' + event, { timeout: 15000 }, async t => {
    const { handle, funding, upstream } = await fundingFixture(t);
    const { project, canvas } = await handle.store.createProject({ name: 'New session' });
    const runtime = handle.agentRuntime;
    const controller = new AbortController();
    upstream.mode = 'timeout';
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const attempt = runtime.createSession(project.id, {
      modelId, canvasId: canvas.id, firstTurn: { models: '' },
    }, undefined, controller.signal);
    const rejected = assert.rejects(attempt);
    await funding.started.promise;
    if (event === 'disconnect') controller.abort();
    else if (event === 'account change') runtime.invalidateAccountTurns();
    else await runtime.close();
    await rejected;
    await funding.closed.promise;
    t.mock.timers.tick(5000);
    assert.deepEqual(await runtime.listSessions(project.id), []);
    assert.equal(runtime.hasActiveTurns, false);
    assert.equal(upstream.completions, 0);
    t.mock.timers.reset();
  });
}

test('startTurn aborts before launching executeTurn when admission signal cancels during save', async t => {
  const { createServer } = await import('./fixtures/server.ts');
  const home = await mkdtemp(path.join(os.tmpdir(), 'turn-cancel-'));
  t.mock.method(os, 'homedir', () => home);
  const handle = await createServer({
    projectsDir: path.join(home, 'projects'),
    configPath: path.join(home, 'config.json'),
    enableWatcher: false,
    writeRuntimeState: false,
  });
  t.after(async () => {
    await handle.close();
    await rm(home, { recursive: true, force: true });
  });
  const { project, canvas } = await handle.store.createProject({ name: 'Cancel window' });
  const session = await handle.agentRuntime.createSession(project.id, { canvasId: canvas.id });
  const controller = new AbortController();
  let executed = 0;
  const runtime = handle.agentRuntime as unknown as {
    saveSession: (s: unknown) => Promise<void>;
    executeTurn: () => Promise<unknown>;
  };
  session.messages.push({
    id: 'msg-choice',
    role: 'assistant',
    content: 'Pick a style',
    createdAt: new Date().toISOString(),
    status: 'completed',
    agentId: session.agentId,
    canvasId: canvas.id,
    choiceCard: {
      id: 'card-1',
      title: 'Style',
      groups: [{
        id: 'g1',
        label: 'Look',
        selectionMode: 'single',
        options: [{ id: 'a', label: 'Noir' }],
        defaultOptionIds: ['a'],
      }],
      defaultActionLabel: 'Default',
    },
  });
  await runtime.saveSession(session);
  const origSave = runtime.saveSession.bind(runtime);
  let saveCalls = 0;
  t.mock.method(runtime, 'saveSession', async (s: unknown) => {
    await origSave(s);
    if (++saveCalls === 1) controller.abort();
  });
  t.mock.method(runtime, 'executeTurn', async () => { executed++; return { session }; });
  await assert.rejects(
    handle.agentRuntime.startTurn(project.id, session.id, {
      content: 'Hold on',
      choiceCardResponse: { cardId: 'card-1', selections: { g1: ['a'] } },
      fundingPreview: { signal: controller.signal },
    }),
    { name: 'AbortError' },
  );
  assert.equal(executed, 0);
  assert.equal(handle.agentRuntime.hasActiveTurns, false);
  const reloaded = await handle.agentRuntime.getSession(project.id, session.id);
  assert.equal(reloaded?.state, 'idle');
  assert.equal(reloaded?.messages.length, 1);
  assert.equal(reloaded?.messages[0]?.choiceCardResponse, undefined);
  assert.equal(reloaded?.messages[0]?.choiceCard?.submitted, undefined);
});

test('stopSession with expectedRequestId only stops the matching active run', async t => {
  const { createServer } = await import('./fixtures/server.ts');
  const home = await mkdtemp(path.join(os.tmpdir(), 'turn-req-stop-'));
  t.mock.method(os, 'homedir', () => home);
  const handle = await createServer({
    projectsDir: path.join(home, 'projects'),
    configPath: path.join(home, 'config.json'),
    enableWatcher: false,
    writeRuntimeState: false,
  });
  t.after(async () => {
    await handle.close();
    await rm(home, { recursive: true, force: true });
  });
  const { project, canvas } = await handle.store.createProject({ name: 'Ownership' });
  const session = await handle.agentRuntime.createSession(project.id, { canvasId: canvas.id });
  const key = JSON.stringify([project.id, session.id]);
  const runtimeAny = handle.agentRuntime as unknown as {
    executeTurn: (s: unknown, i: unknown, p: unknown, t: number, ac: AbortController) => Promise<unknown>;
    saveSession: (s: unknown) => Promise<void>;
    activeRuns: Map<string, unknown>;
    preparing: Map<string, Promise<void>>;
  };
  let onExecuteTurn: (ac: AbortController) => Promise<void> = async () => {};
  t.mock.method(runtimeAny, 'executeTurn', async (_s: unknown, _i: unknown, _p: unknown, _t: number, ac: AbortController) => {
    try {
      await onExecuteTurn(ac);
      return { session };
    } finally {
      runtimeAny.activeRuns.delete(key);
    }
  });
  const gate = Promise.withResolvers<void>();
  let aborted = false;
  onExecuteTurn = async (ac) => {
    ac.signal.addEventListener('abort', () => { aborted = true; gate.resolve(); }, { once: true });
    await gate.promise;
  };
  await handle.agentRuntime.startTurn(project.id, session.id, { content: 'Run A', requestId: 'req-a' });
  await handle.agentRuntime.startTurn(project.id, session.id, { content: 'Queued B', requestId: 'req-b' });
  assert.equal((await handle.agentRuntime.getSession(project.id, session.id))?.queuedMessages?.length, 1);
  const removedQueued = await handle.agentRuntime.stopSession(project.id, session.id, 'req-b');
  assert.equal(removedQueued?.id, session.id);
  assert.equal(removedQueued?.state, 'running');
  assert.equal(removedQueued?.queuedMessages?.length, 0);
  assert.equal(aborted, false);
  assert.equal((await handle.agentRuntime.getSession(project.id, session.id))?.queuedMessages?.length, 0);
  const abortedB = new AbortController();
  abortedB.abort();
  await assert.rejects(
    handle.agentRuntime.startTurn(project.id, session.id, {
      content: 'Aborted B',
      requestId: 'req-b2',
      fundingPreview: { signal: abortedB.signal },
    }),
    { name: 'AbortError' },
  );
  assert.equal((await handle.agentRuntime.getSession(project.id, session.id))?.queuedMessages?.length, 0);
  const stopped = await handle.agentRuntime.stopSession(project.id, session.id, 'req-a');
  assert.equal(stopped?.state, 'cancelled');
  assert.equal(aborted, true);

  const gate2 = Promise.withResolvers<void>();
  let aborted2 = false;
  onExecuteTurn = async (ac) => {
    ac.signal.addEventListener('abort', () => { aborted2 = true; gate2.resolve(); }, { once: true });
    await gate2.promise;
  };
  await handle.agentRuntime.startTurn(project.id, session.id, { content: 'Run A2', requestId: 'req-a2' });
  const origSave = runtimeAny.saveSession.bind(runtimeAny);
  const saveCancel = new AbortController();
  let interceptQueueSave = true;
  const saveMock = t.mock.method(runtimeAny, 'saveSession', async (s: unknown) => {
    await origSave(s);
    if (interceptQueueSave) {
      interceptQueueSave = false;
      saveCancel.abort();
    }
  });
  await assert.rejects(
    handle.agentRuntime.startTurn(project.id, session.id, {
      content: 'Saving B',
      requestId: 'req-b-save',
      fundingPreview: { signal: saveCancel.signal },
    }),
    { name: 'AbortError' },
  );
  saveMock.mock.restore();
  assert.equal((await handle.agentRuntime.getSession(project.id, session.id))?.queuedMessages?.length, 0);

  const failCancel = new AbortController();
  let rollbackSaveAttempt = 0;
  const failSaveMock = t.mock.method(runtimeAny, 'saveSession', async (s: unknown) => {
    rollbackSaveAttempt++;
    if (rollbackSaveAttempt === 1) {
      await origSave(s);
      failCancel.abort();
      return;
    }
    throw new Error('rollback disk error');
  });
  await assert.rejects(
    handle.agentRuntime.startTurn(project.id, session.id, {
      content: 'Rollback fail B',
      requestId: 'req-b-rollback-fail',
      fundingPreview: { signal: failCancel.signal },
    }),
    (err: unknown) => err instanceof Error && err.name === 'TurnRollbackError' && /rollback disk error/.test(String(err.cause)),
  );
  failSaveMock.mock.restore();
  assert.equal((await handle.agentRuntime.getSession(project.id, session.id))?.queuedMessages?.length, 1);
  const failStopSave = t.mock.method(runtimeAny, 'saveSession', async () => {
    throw new Error('stop queued save failure');
  });
  await assert.rejects(
    handle.agentRuntime.stopSession(project.id, session.id, 'req-b-rollback-fail'),
    /stop queued save failure/,
  );
  failStopSave.mock.restore();
  const afterFailedQueueStop = await handle.agentRuntime.getSession(project.id, session.id);
  assert.equal(afterFailedQueueStop?.queuedMessages?.length, 1);
  assert.equal(afterFailedQueueStop?.queuedMessages?.[0]?.requestId, 'req-b-rollback-fail');

  const httpStopQueued = await handle.app.request(`/api/projects/${project.id}/agent/sessions/${session.id}/stop`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: 'req-b-rollback-fail' }),
  });
  assert.equal(httpStopQueued.status, 200);
  const httpStopQueuedBody = await httpStopQueued.json() as { session: { id: string; state: string; queuedMessages?: unknown[] } | null; stopped: boolean };
  assert.equal(httpStopQueuedBody.stopped, true);
  assert.equal(httpStopQueuedBody.session?.id, session.id);
  assert.equal(httpStopQueuedBody.session?.state, 'running');
  assert.equal(httpStopQueuedBody.session?.queuedMessages?.length, 0);
  assert.equal(aborted2, false);
  assert.equal((await handle.agentRuntime.getSession(project.id, session.id))?.queuedMessages?.length, 0);

  for (const invalidBody of [
    '{bad',
    'null',
    '[]',
    '123',
    JSON.stringify({ requestId: '' }),
    JSON.stringify({ requestId: '   ' }),
    JSON.stringify({ requestId: 123 }),
    JSON.stringify({ requestId: null }),
    JSON.stringify({ requestId: 'x'.repeat(129) }),
  ]) {
    const res = await handle.app.request(`/api/projects/${project.id}/agent/sessions/${session.id}/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: invalidBody,
    });
    assert.equal(res.status, 400);
  }
  assert.equal(aborted2, false);

  await handle.agentRuntime.stopSession(project.id, session.id, 'req-a2');
  assert.equal(aborted2, true);

  const promoGate = Promise.withResolvers<void>();
  runtimeAny.preparing.set(key, promoGate.promise);
  let promoAborted = false;
  const promoRunGate = Promise.withResolvers<void>();
  onExecuteTurn = async (ac) => {
    ac.signal.addEventListener('abort', () => { promoAborted = true; promoRunGate.resolve(); }, { once: true });
    await promoRunGate.promise;
  };
  let stopSettled = false;
  const pendingStop = handle.agentRuntime.stopSession(project.id, ` ${session.id} `, 'req-promo').then((res) => {
    stopSettled = true;
    return res;
  });
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(stopSettled, false);
  const promoSession = await handle.agentRuntime.getSession(project.id, session.id);
  const promoAc = new AbortController();
  const promoPromise = onExecuteTurn(promoAc).finally(() => { runtimeAny.activeRuns.delete(key); });
  runtimeAny.activeRuns.set(key, {
    projectId: project.id, sessionId: session.id, requestId: 'req-promo',
    session: promoSession!, language: { copy: { stopped: 'Stopped' } }, guard: { advanceQueue() {} },
    pendingApprovals: new Map(), abortController: promoAc, stopped: false, promise: promoPromise,
  });
  runtimeAny.preparing.delete(key);
  promoGate.resolve();
  const stoppedPromo = await pendingStop;
  assert.equal(stoppedPromo?.state, 'cancelled');
  assert.equal(promoAborted, true);
  assert.equal(await handle.agentRuntime.stopSession(project.id, '..', 'req-invalid'), null);

  for (const invalidReqId of ['', '   ', 'x'.repeat(129)]) {
    const badReq = await handle.app.request(`/api/projects/${project.id}/agent/sessions/${session.id}/turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Invalid id', requestId: invalidReqId }),
    });
    assert.equal(badReq.status, 400);
  }
  onExecuteTurn = async () => {};
  const omittedReqIdTurn = await handle.app.request(`/api/projects/${project.id}/agent/sessions/${session.id}/turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'Omitted id allowed' }),
  });
  assert.equal(omittedReqIdTurn.status, 200);

  const httpStopMiss = await handle.app.request(`/api/projects/${project.id}/agent/sessions/${session.id}/stop`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: 'req-missing' }),
  });
  assert.equal(httpStopMiss.status, 200);
  assert.deepEqual(await httpStopMiss.json(), { session: null, stopped: false });

  const httpStopUnconditional = await handle.app.request(`/api/projects/${project.id}/agent/sessions/${session.id}/stop`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  assert.equal(httpStopUnconditional.status, 200);
  const unconditionalBody = await httpStopUnconditional.json() as { session: { state: string }; stopped: boolean };
  assert.equal(unconditionalBody.stopped, true);
  assert.equal(unconditionalBody.session.state, 'cancelled');
});

test('scoped stop cancels only the matching pending funding admission while preserving unrelated requests', { timeout: 15000 }, async t => {
  await t.test('matching stop cancels pending funding admission with original connection open', async t => {
    const { handle, upstream, funding, url } = await fundingFixture(t);
    const runtime = handle.agentRuntime;
    const { project, canvas } = await handle.store.createProject({ name: 'Scoped Funding Cancel' });
    const session = await runtime.createSession(project.id, { canvasId: canvas.id, modelId });
    const release = Promise.withResolvers<void>();
    funding.hold = release.promise;
    upstream.mode = 'funded';
    const turnPromise = fetch(url + '/api/projects/' + project.id + '/agent/sessions/' + session.id + '/turn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Sunrise', requestId: 'req-pending-1' }),
    });
    await funding.started.promise;
    assert.equal(runtime.hasActiveTurns, true);
    const stopRes = await fetch(url + '/api/projects/' + project.id + '/agent/sessions/' + session.id + '/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: 'req-pending-1' }),
    });
    assert.equal(stopRes.status, 200);
    const stopBody = await stopRes.json() as { session: { id: string; state: string; messages: unknown[] } | null; stopped: boolean };
    assert.equal(stopBody.stopped, true);
    assert.equal(stopBody.session?.id, session.id);
    assert.equal(stopBody.session?.messages.length, 0);
    await funding.closed.promise;
    const turnRes = await turnPromise;
    assert.equal(turnRes.status, 409);
    assert.equal(runtime.hasActiveTurns, false);
    assert.equal(upstream.completions, 0);
    const reloaded = await runtime.getSession(project.id, session.id);
    assert.equal(reloaded?.messages.length, 0);
    assert.equal(reloaded?.state, 'idle');
    release.resolve();
  });

  await t.test('non-matching stop leaves pending funding admission running and unaffected', async t => {
    const { handle, upstream, funding, url } = await fundingFixture(t);
    const runtime = handle.agentRuntime;
    const { project, canvas } = await handle.store.createProject({ name: 'Scoped Funding Preserve' });
    const session = await runtime.createSession(project.id, { canvasId: canvas.id, modelId });
    const release = Promise.withResolvers<void>();
    funding.hold = release.promise;
    upstream.mode = 'funded';
    const turnPromise = fetch(url + '/api/projects/' + project.id + '/agent/sessions/' + session.id + '/turn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Keep running', requestId: 'req-pending-2' }),
    });
    await funding.started.promise;
    assert.equal(runtime.hasActiveTurns, true);
    let closedEarly = false;
    void funding.closed.promise.then(() => { closedEarly = true; });
    const stopRes = await fetch(url + '/api/projects/' + project.id + '/agent/sessions/' + session.id + '/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: 'other' }),
    });
    assert.equal(stopRes.status, 200);
    assert.deepEqual(await stopRes.json(), { session: null, stopped: false });
    await nextTask();
    assert.equal(closedEarly, false);
    assert.equal(runtime.hasActiveTurns, true);
    release.resolve();
    const turnRes = await turnPromise;
    assert.equal(turnRes.status, 200);
    const active = (runtime as unknown as { activeRuns: Map<string, { promise: Promise<unknown> }> }).activeRuns
      .get(JSON.stringify([project.id, session.id]));
    if (active) await active.promise;
    assert.equal(upstream.completions, 1);
    const reloaded = await runtime.getSession(project.id, session.id);
    assert.ok((reloaded?.messages.length ?? 0) >= 1);
  });

  await t.test('stopping a queued follow-up while turn A waits on funding cancels only B and runs only A', async t => {
    const { handle, upstream, funding, url } = await fundingFixture(t);
    const runtime = handle.agentRuntime;
    const { project, canvas } = await handle.store.createProject({ name: 'Scoped Funding Queued Follow-up' });
    const session = await runtime.createSession(project.id, { canvasId: canvas.id, modelId });
    const queueRes = await fetch(url + '/api/projects/' + project.id + '/agent/sessions/' + session.id + '/queue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Follow-up B queued', requestId: 'req-queued-b' }),
    });
    assert.equal(queueRes.status, 200);
    assert.equal((await runtime.getSession(project.id, session.id))?.queuedMessages?.length, 1);

    const release = Promise.withResolvers<void>();
    funding.hold = release.promise;
    upstream.mode = 'funded';
    const turnAPromise = fetch(url + '/api/projects/' + project.id + '/agent/sessions/' + session.id + '/turn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Turn A', requestId: 'req-turn-a' }),
    });
    await funding.started.promise;
    let closedEarly = false;
    void funding.closed.promise.then(() => { closedEarly = true; });

    const stopRes = await fetch(url + '/api/projects/' + project.id + '/agent/sessions/' + session.id + '/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: 'req-queued-b' }),
    });
    assert.equal(stopRes.status, 200);
    const stopBody = await stopRes.json() as { session: { id: string; queuedMessages?: unknown[] } | null; stopped: boolean };
    assert.equal(stopBody.stopped, true);
    assert.equal(stopBody.session?.id, session.id);
    assert.equal(stopBody.session?.queuedMessages?.length, 0);
    await nextTask();
    assert.equal(closedEarly, false);
    assert.equal(runtime.hasActiveTurns, true);

    release.resolve();
    const turnARes = await turnAPromise;
    assert.equal(turnARes.status, 200);
    const active = (runtime as unknown as { activeRuns: Map<string, { promise: Promise<unknown> }> }).activeRuns
      .get(JSON.stringify([project.id, session.id]));
    if (active) await active.promise;
    while (runtime.hasActiveTurns) await nextTask();
    assert.equal(upstream.completions, 1);
    const reloaded = await runtime.getSession(project.id, session.id);
    assert.equal(reloaded?.queuedMessages?.length ?? 0, 0);
    assert.ok(reloaded?.messages.some(m => m.content === 'Turn A'));
    assert.equal(reloaded?.messages.some(m => m.content === 'Follow-up B queued'), false);
  });

  await t.test('stopping a follow-up waiting to start while turn A waits on funding cancels only B and runs only A', async t => {
    const { handle, upstream, funding, url } = await fundingFixture(t);
    const runtime = handle.agentRuntime;
    const { project, canvas } = await handle.store.createProject({ name: 'Scoped Funding Waiting Follow-up' });
    const session = await runtime.createSession(project.id, { canvasId: canvas.id, modelId });
    const key = JSON.stringify([project.id, session.id]);
    const release = Promise.withResolvers<void>();
    funding.hold = release.promise;
    upstream.mode = 'funded';
    const turnAPromise = fetch(url + '/api/projects/' + project.id + '/agent/sessions/' + session.id + '/turn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Turn A', requestId: 'req-turn-a2' }),
    });
    await funding.started.promise;
    let closedEarly = false;
    void funding.closed.promise.then(() => { closedEarly = true; });

    const turnBPromise = fetch(url + '/api/projects/' + project.id + '/agent/sessions/' + session.id + '/turn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Follow-up B waiting', requestId: 'req-waiting-b' }),
    });
    const waitingMap = (runtime as unknown as { waitingStarts: { waiting: Map<string, Set<unknown>> } }).waitingStarts.waiting;
    while (!waitingMap.get(key)?.size) await nextTask();

    const stopRes = await fetch(url + '/api/projects/' + project.id + '/agent/sessions/' + session.id + '/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: 'req-waiting-b' }),
    });
    assert.equal(stopRes.status, 200);
    const stopBody = await stopRes.json() as { session: { id: string } | null; stopped: boolean };
    assert.equal(stopBody.stopped, true);
    assert.equal(stopBody.session?.id, session.id);
    const turnBRes = await turnBPromise;
    assert.equal(turnBRes.status, 409);
    await nextTask();
    assert.equal(closedEarly, false);
    assert.equal(runtime.hasActiveTurns, true);

    release.resolve();
    const turnARes = await turnAPromise;
    assert.equal(turnARes.status, 200);
    const active = (runtime as unknown as { activeRuns: Map<string, { promise: Promise<unknown> }> }).activeRuns.get(key);
    if (active) await active.promise;
    while (runtime.hasActiveTurns) await nextTask();
    assert.equal(upstream.completions, 1);
    const reloaded = await runtime.getSession(project.id, session.id);
    assert.equal(reloaded?.queuedMessages?.length ?? 0, 0);
    assert.ok(reloaded?.messages.some(m => m.content === 'Turn A'));
    assert.equal(reloaded?.messages.some(m => m.content === 'Follow-up B waiting'), false);
  });

  await t.test('multiple follow-ups waiting behind a funding check serialize without lock collision when one is cancelled', async t => {
    const { handle, upstream, funding, url } = await fundingFixture(t);
    const runtime = handle.agentRuntime;
    const { project, canvas } = await handle.store.createProject({ name: 'Scoped Funding Multi Waiters' });
    const session = await runtime.createSession(project.id, { canvasId: canvas.id, modelId });
    const key = JSON.stringify([project.id, session.id]);
    const release = Promise.withResolvers<void>();
    funding.hold = release.promise;
    upstream.mode = 'funded';
    const turnAPromise = fetch(url + '/api/projects/' + project.id + '/agent/sessions/' + session.id + '/turn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Turn A', requestId: 'req-multi-a' }),
    });
    await funding.started.promise;
    const waitingMap = (runtime as unknown as { waitingStarts: { waiting: Map<string, Set<unknown>> } }).waitingStarts.waiting;
    const postTurn = (content: string, requestId: string) =>
      fetch(url + '/api/projects/' + project.id + '/agent/sessions/' + session.id + '/turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, requestId }),
      });
    const turnBPromise = postTurn('Follow-up B cancelled', 'req-multi-b');
    const turnCPromise = postTurn('Follow-up C kept', 'req-multi-c');
    const turnDPromise = postTurn('Follow-up D kept', 'req-multi-d');
    while ((waitingMap.get(key)?.size ?? 0) < 3) await nextTask();

    const stopB = await fetch(url + '/api/projects/' + project.id + '/agent/sessions/' + session.id + '/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: 'req-multi-b' }),
    });
    assert.equal(stopB.status, 200);
    assert.equal((await stopB.json() as { stopped: boolean }).stopped, true);
    assert.equal((await turnBPromise).status, 409);

    release.resolve();
    const [resA, resC, resD] = await Promise.all([turnAPromise, turnCPromise, turnDPromise]);
    assert.equal(resA.status, 200);
    assert.equal(resC.status, 200);
    assert.equal(resD.status, 200);
    const activeRuns = (runtime as unknown as { activeRuns: Map<string, { promise: Promise<unknown> }> }).activeRuns;
    while (runtime.hasActiveTurns || (await runtime.getSession(project.id, session.id))?.queuedMessages?.length) {
      const active = activeRuns.get(key);
      if (active) await active.promise;
      await nextTask();
    }
    assert.equal(upstream.completions, 3);
    const reloaded = await runtime.getSession(project.id, session.id);
    assert.equal(reloaded?.messages.some(m => m.content === 'Follow-up B cancelled'), false);
    assert.ok(reloaded?.messages.some(m => m.content === 'Follow-up C kept'));
    assert.ok(reloaded?.messages.some(m => m.content === 'Follow-up D kept'));
  });
});

test('acknowledged stop during funding queue-edit settling issues zero provider requests', { timeout: 30000 }, async t => {

  for (const stopScope of ['unconditional', 'scoped-a'] as const) {
    await t.test(`deterministic ${stopScope} stop while queued removal finishes after funding release`, async t => {
      const { handle, upstream, funding, url } = await fundingFixture(t);
      const runtime = handle.agentRuntime;
      const { project, canvas } = await handle.store.createProject({ name: `Funding Edit Stop ${stopScope}` });
      const session = await runtime.createSession(project.id, { canvasId: canvas.id, modelId });
      assert.equal((await postJson(url, project.id, session.id, 'queue', { content: 'Queued B', requestId: 'req-edit-b' })).status, 200);

      const releaseFunding = Promise.withResolvers<void>();
      funding.hold = releaseFunding.promise;
      upstream.mode = 'funded';
      const turnAPromise = postJson(url, project.id, session.id, 'turn', { content: 'Turn A', requestId: 'req-edit-a' });
      await funding.started.promise;

      const runtimeAny = runtime as unknown as { saveSession: (s: unknown) => Promise<unknown> };
      const origSave = runtimeAny.saveSession.bind(runtimeAny);
      const bSaveStarted = Promise.withResolvers<void>();
      const releaseBSave = Promise.withResolvers<void>();
      let held = false;
      const saveMock = t.mock.method(runtimeAny, 'saveSession', async (s: unknown) => {
        if (!held) { held = true; bSaveStarted.resolve(); await releaseBSave.promise; }
        return await origSave(s);
      });

      const stopBPromise = postJson(url, project.id, session.id, 'stop', { requestId: 'req-edit-b' });
      await bSaveStarted.promise;

      // Release A's funding check so consume() enters finally (settling=true, awaiting entry.edits).
      releaseFunding.resolve();
      await funding.closed.promise;
      await nextTask();
      await nextTask();

      const origStop = runtime.stopSession.bind(runtime);
      const stopEntered = Promise.withResolvers<void>();
      const stopMock = t.mock.method(runtime, 'stopSession', (...args: Parameters<typeof origStop>) => {
        const res = origStop(...args); stopEntered.resolve(); return res;
      });
      const stopAPromise = postJson(url, project.id, session.id, 'stop', stopScope === 'unconditional' ? {} : { requestId: 'req-edit-a' });
      await stopEntered.promise;
      releaseBSave.resolve();

      const [stopBRes, stopARes, turnARes] = await Promise.all([stopBPromise, stopAPromise, turnAPromise]);
      stopMock.mock.restore();
      saveMock.mock.restore();
      assert.equal(stopBRes.status, 200);
      assert.equal((await stopBRes.json() as { stopped: boolean }).stopped, true);
      assert.equal(stopARes.status, 200);
      const stopABody = await stopARes.json() as { session: { state: string; queuedMessages?: unknown[]; messages: unknown[] } | null; stopped: boolean };
      assert.equal(stopABody.stopped, true);
      assert.equal(stopABody.session?.queuedMessages?.length ?? 0, 0);
      assert.equal(stopABody.session?.messages.length, 0);
      assert.equal(turnARes.status, 409);
      while (runtime.hasActiveTurns) await nextTask();
      assert.equal(upstream.completions, 0);
      const reloaded = await runtime.getSession(project.id, session.id);
      assert.equal(reloaded?.queuedMessages?.length ?? 0, 0);
      assert.equal(reloaded?.messages.length, 0);
      assert.equal(reloaded?.state, stopScope === 'unconditional' ? 'cancelled' : 'idle');
    });
  }

  await t.test('unconditional stop with real disk save (no artificial delay) issues zero provider requests', async t => {
    const { handle, upstream, funding, url } = await fundingFixture(t);
    const runtime = handle.agentRuntime;
    const { project, canvas } = await handle.store.createProject({ name: 'Funding Edit Real Disk Stop' });
    const session = await runtime.createSession(project.id, { canvasId: canvas.id, modelId });
    assert.equal((await postJson(url, project.id, session.id, 'queue', { content: 'Queued B real', requestId: 'req-real-b' })).status, 200);

    const releaseFunding = Promise.withResolvers<void>();
    funding.hold = releaseFunding.promise;
    upstream.mode = 'funded';
    const turnAPromise = postJson(url, project.id, session.id, 'turn', { content: 'Turn A real', requestId: 'req-real-a' });
    await funding.started.promise;

    const runtimeAny = runtime as unknown as { saveSession: (s: unknown) => Promise<unknown> };
    const origSave = runtimeAny.saveSession.bind(runtimeAny);
    const bSaveEntered = Promise.withResolvers<void>();
    let observed = false;
    const saveMock = t.mock.method(runtimeAny, 'saveSession', (s: unknown) => {
      if (!observed) { observed = true; bSaveEntered.resolve(); }
      return origSave(s);
    });

    const stopBPromise = postJson(url, project.id, session.id, 'stop', { requestId: 'req-real-b' });
    await bSaveEntered.promise;
    releaseFunding.resolve();
    await nextTask();
    const stopAllPromise = runtime.stopSession(project.id, session.id);

    const [stopBRes, stopAllSession, turnARes] = await Promise.all([stopBPromise, stopAllPromise, turnAPromise]);
    saveMock.mock.restore();
    assert.equal(stopBRes.status, 200);
    assert.equal((await stopBRes.json() as { stopped: boolean }).stopped, true);
    assert.equal(stopAllSession?.state, 'cancelled');
    assert.equal(turnARes.status, 409);
    while (runtime.hasActiveTurns) await nextTask();
    assert.equal(upstream.completions, 0);
    const reloaded = await runtime.getSession(project.id, session.id);
    assert.equal(reloaded?.queuedMessages?.length ?? 0, 0);
    assert.equal(reloaded?.messages.length, 0);
    assert.equal(reloaded?.state, 'cancelled');
  });
});

test('stop after funding completes during prepareTurn cancels before executeTurn with zero provider requests', { timeout: 30000 }, async t => {

  for (const mode of ['save-unconditional', 'skills-scoped'] as const) {
    await t.test(`post-funding ${mode} stop cancels before executeTurn with zero completions`, async t => {
      const { handle, upstream, url } = await fundingFixture(t);
      const runtime = handle.agentRuntime;
      const { project, canvas } = await handle.store.createProject({ name: `Post-Funding ${mode}` });
      const session = await runtime.createSession(project.id, { canvasId: canvas.id, modelId });
      upstream.mode = 'funded';

      const gateEntered = Promise.withResolvers<void>();
      const releaseGate = Promise.withResolvers<void>();
      let paused = false;
      const hookTarget = mode === 'save-unconditional'
        ? (runtime as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)
        : (runtime as unknown as { skillStore: Record<string, (...a: unknown[]) => Promise<unknown>> }).skillStore;
      const hookName = mode === 'save-unconditional' ? 'saveSession' : 'buildMountedSkillsContext';
      const origFn = hookTarget[hookName].bind(hookTarget);
      const hookMock = t.mock.method(hookTarget, hookName, async (...args: unknown[]) => {
        if (!paused) { paused = true; gateEntered.resolve(); await releaseGate.promise; }
        return await origFn(...args);
      });

      const reqId = `req-${mode}`;
      const turnPromise = postJson(url, project.id, session.id, 'turn', { content: `Post-funding ${mode}`, requestId: reqId });
      await gateEntered.promise;

      const origStop = runtime.stopSession.bind(runtime);
      const stopEntered = Promise.withResolvers<void>();
      const stopMock = t.mock.method(runtime, 'stopSession', (...args: Parameters<typeof origStop>) => {
        const res = origStop(...args); stopEntered.resolve(); return res;
      });
      const stopPromise = postJson(url, project.id, session.id, 'stop', mode === 'save-unconditional' ? {} : { requestId: reqId });
      await stopEntered.promise;
      releaseGate.resolve();

      const [stopRes, turnRes] = await Promise.all([stopPromise, turnPromise]);
      stopMock.mock.restore();
      hookMock.mock.restore();
      assert.equal(stopRes.status, 200);
      const expectedState = mode === 'save-unconditional' ? 'cancelled' : 'idle';
      const stopBody = await stopRes.json() as { session: { state: string; messages: unknown[] } | null; stopped: boolean };
      assert.equal(stopBody.stopped, true);
      assert.equal(stopBody.session?.state, expectedState);
      assert.equal(stopBody.session?.messages.length, 0);
      assert.equal(turnRes.status, 409);
      while (runtime.hasActiveTurns) await nextTask();
      assert.equal(upstream.completions, 0);
      const reloaded = await runtime.getSession(project.id, session.id);
      assert.equal(reloaded?.state, expectedState);
      assert.equal(reloaded?.messages.length, 0);
    });
  }

  await t.test('stop covers queued auto-drain, committed stagePrompt preservation, and queue-delete write errors', async t => {
    const { createServer } = await import('./fixtures/server.ts');
    const home = await mkdtemp(path.join(os.tmpdir(), 'turn-stop-drain-'));
    t.mock.method(os, 'homedir', () => home);
    const handle = await createServer({
      projectsDir: path.join(home, 'projects'), configPath: path.join(home, 'config.json'),
      enableWatcher: false, writeRuntimeState: false,
    });
    t.after(async () => { await handle.close(); await rm(home, { recursive: true, force: true }); });
    const { project, canvas } = await handle.store.createProject({ name: 'Drain & Stage Stop' });
    const runtime = handle.agentRuntime;
    const runtimeAny = runtime as unknown as {
      getSession: (p: string, s: string) => Promise<Awaited<ReturnType<typeof runtime.getSession>>>;
      saveSession: (s: unknown) => Promise<unknown>;
      drainNextQueuedMessage: (p: string, s: string) => Promise<void>;
      executeTurn: () => Promise<unknown>;
      resolveLanguage: () => Promise<{ copy: { stopped: string } }>;
      activeRuns: Map<string, unknown>;
    };
    const origSave = runtimeAny.saveSession.bind(runtimeAny);
    let executions = 0;
    t.mock.method(runtimeAny, 'executeTurn', async () => { executions++; return { session: null }; });
    const pauseFirst = (
      obj: Record<string, (...args: unknown[]) => Promise<unknown>>, key: string, afterCall = false,
    ) => {
      const orig = obj[key].bind(obj);
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let paused = false;
      const mock = t.mock.method(obj, key, async (...args: unknown[]) => {
        if (afterCall) {
          const out = await orig(...args);
          if (!paused) { paused = true; entered.resolve(); await release.promise; }
          return out;
        }
        if (!paused) { paused = true; entered.resolve(); await release.promise; }
        return await orig(...args);
      });
      return { entered, release, restore: () => mock.mock.restore() };
    };

    // (1) Unconditional stop during drainNextQueuedMessage waiting on preparing prevents execution and stale idle overwrite.
    const drainSession = await runtime.createSession(project.id, { canvasId: canvas.id });
    const drainGate = pauseFirst(runtimeAny as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>, 'saveSession');
    const enqueuePromise = runtime.enqueueMessage(project.id, drainSession.id, { content: 'Auto drain B', requestId: 'req-drain-b' });
    await drainGate.entered.promise;
    const drainPromise = runtimeAny.drainNextQueuedMessage(project.id, drainSession.id);
    const stopDrainPromise = runtime.stopSession(project.id, drainSession.id);
    drainGate.release.resolve();
    const [, stoppedDrain] = await Promise.all([enqueuePromise, stopDrainPromise, drainPromise]);
    drainGate.restore();
    assert.equal(stoppedDrain?.state, 'cancelled');
    assert.equal((await runtime.getSession(project.id, drainSession.id))?.state, 'cancelled');
    assert.equal(executions, 0);

    // (2) Stop after consumeStagePrompt persisted canvas keeps userMsg in cancelled session instead of losing it.
    const stageSession = await runtime.createSession(project.id, { canvasId: canvas.id });
    const { canvas: updatedCanvas } = await handle.store.mutateCanvas(project.id, canvas.id, doc => ({
      patch: {
        nodes: [...doc.nodes, {
          id: 'stage-1', type: 'stage3d', position: { x: 0, y: 0 },
          data: { nodeType: 'stage3d', status: 'idle', label: 'Stage', prompt: 'Hero shot' },
        }],
      },
      meta: undefined,
    }));
    const stageGate = pauseFirst(handle.store as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>, 'updateNode', true);
    const stageTurn = runtime.startTurn(project.id, stageSession.id, {
      content: 'Hero shot', canvasId: canvas.id, expectedRevision: updatedCanvas.revision,
      selectedNodeIds: ['stage-1'], stagePrompt: 'Hero shot', requestId: 'req-stage-stop',
    });
    await stageGate.entered.promise;
    const stopStagePromise = runtime.stopSession(project.id, stageSession.id);
    stageGate.release.resolve();
    await assert.rejects(stageTurn);
    const stoppedStage = await stopStagePromise;
    stageGate.restore();
    assert.equal(stoppedStage?.state, 'cancelled');
    assert.equal(stoppedStage?.messages.some(m => m.content === 'Hero shot'), true);
    assert.equal((await handle.store.getCanvas(project.id, canvas.id)).nodes.find(n => n.id === 'stage-1')?.data.prompt, '');
    assert.equal(executions, 0);

    // (3) Scoped stop must not swallow saveSession failure when removing a rolled-back queued dispatch.
    const errSession = await runtime.createSession(project.id, { canvasId: canvas.id });
    const queued = await runtime.enqueueMessage(project.id, errSession.id, { content: 'Keep on fail', requestId: 'req-err-b' });
    const dispatchSaveEntered = Promise.withResolvers<void>();
    const releaseDispatchSave = Promise.withResolvers<void>();
    let saveStep = 0;
    const errSaveMock = t.mock.method(runtimeAny, 'saveSession', async (s: unknown) => {
      saveStep++;
      if (saveStep === 1) { dispatchSaveEntered.resolve(); await releaseDispatchSave.promise; return await origSave(s); }
      if (saveStep === 3) throw new Error('disk full');
      return await origSave(s);
    });
    const sendNow = runtime.sendQueuedMessageNow(project.id, errSession.id, queued.queuedMessages![0].id);
    await dispatchSaveEntered.promise;
    const scopedFailStop = runtime.stopSession(project.id, errSession.id, 'req-err-b');
    releaseDispatchSave.resolve();
    await assert.rejects(sendNow);
    await assert.rejects(scopedFailStop, /disk full/);
    errSaveMock.mock.restore();
    assert.equal((await runtime.getSession(project.id, errSession.id))?.queuedMessages?.some(q => q.requestId === 'req-err-b'), true);
    assert.equal(executions, 0);

    // (4) Concurrent updateQueuedMessage during resolveStoppedLabel cannot overwrite cancelled state with stale idle.
    const editSession = await runtime.createSession(project.id, { canvasId: canvas.id });
    const editQueued = await runtime.enqueueMessage(project.id, editSession.id, { content: 'Before edit', requestId: 'req-edit-race' });
    const langGate = pauseFirst(runtimeAny as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>, 'resolveLanguage');
    const stopDuringLang = runtime.stopSession(project.id, editSession.id);
    await langGate.entered.promise;
    const editSaveGate = pauseFirst(runtimeAny as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>, 'saveSession');
    const updatePromise = runtime.updateQueuedMessage(project.id, editSession.id, editQueued.queuedMessages![0].id, 'After edit');
    await editSaveGate.entered.promise;
    langGate.release.resolve();
    await nextTask();
    editSaveGate.release.resolve();
    const [stoppedEdit] = await Promise.all([stopDuringLang, updatePromise]);
    langGate.restore();
    editSaveGate.restore();
    assert.equal(stoppedEdit?.state, 'cancelled');
    const afterEdit = await runtime.getSession(project.id, editSession.id);
    assert.equal(afterEdit?.state, 'cancelled');
    assert.equal(afterEdit?.queuedMessages?.[0]?.content, 'After edit');

    // (5) Unconditional stop cancels an auto-drain spawned while active.promise settles.
    const postActiveSession = await runtime.createSession(project.id, { canvasId: canvas.id });
    await runtime.enqueueMessage(project.id, postActiveSession.id, { content: 'Queued after active', requestId: 'req-post-active' });
    const postKey = JSON.stringify([project.id, postActiveSession.id]);
    const activeAc = new AbortController();
    const drainEntered = Promise.withResolvers<void>();
    const releaseDrain = Promise.withResolvers<void>();
    const origGetPost = runtimeAny.getSession.bind(runtimeAny);
    let pausedPostGet = false;
    const postGetMock = t.mock.method(runtimeAny, 'getSession', async (p: string, s: string) => {
      const snap = await origGetPost(p, s);
      if (!pausedPostGet && s === postActiveSession.id && !runtimeAny.activeRuns.has(postKey)) {
        pausedPostGet = true; drainEntered.resolve(); await releaseDrain.promise;
      }
      return snap;
    });
    let spawnedDrain: Promise<void> | undefined;
    runtimeAny.activeRuns.set(postKey, {
      projectId: project.id, sessionId: postActiveSession.id,
      session: (await origGetPost(project.id, postActiveSession.id))!,
      language: { copy: { stopped: 'Stopped' } }, guard: { advanceQueue() {} },
      pendingApprovals: new Map(), abortController: activeAc, stopped: false,
      promise: new Promise<void>(resolve => {
        activeAc.signal.addEventListener('abort', () => {
          setImmediate(() => {
            runtimeAny.activeRuns.delete(postKey);
            spawnedDrain = runtimeAny.drainNextQueuedMessage(project.id, postActiveSession.id);
            resolve();
          });
        }, { once: true });
      }),
    });
    const stopPostActive = runtime.stopSession(project.id, postActiveSession.id);
    await drainEntered.promise;
    releaseDrain.resolve();
    const stoppedPost = await stopPostActive;
    await spawnedDrain;
    postGetMock.mock.restore();
    assert.equal(stoppedPost?.state, 'cancelled');
    assert.equal(executions, 0);
  });
});

test('scoped stop clears QUEUE_BLOCKED, retries selecting conflicts, and skips already-completed runs', async t => {
  const { createServer } = await import('./fixtures/server.ts');
  const home = await mkdtemp(path.join(os.tmpdir(), 'turn-stop-edge-'));
  t.mock.method(os, 'homedir', () => home);
  const handle = await createServer({
    projectsDir: path.join(home, 'projects'),
    configPath: path.join(home, 'config.json'),
    enableWatcher: false,
    writeRuntimeState: false,
  });
  t.after(async () => {
    await handle.close();
    await rm(home, { recursive: true, force: true });
  });
  const { project, canvas } = await handle.store.createProject({ name: 'Edge Cases' });
  const session = await handle.agentRuntime.createSession(project.id, { canvasId: canvas.id });
  const key = JSON.stringify([project.id, session.id]);
  const runtimeAny = handle.agentRuntime as unknown as {
    executeTurn: (s: unknown, i: unknown, p: unknown, t: number, ac: AbortController) => Promise<unknown>;
    saveSession: (s: unknown) => Promise<void>;
    getMutableSession: (p: string, s: string) => Promise<typeof session | null>;
    activeRuns: Map<string, unknown>;
    selecting: Map<string, Promise<void>>;
  };

  session.state = 'failed';
  session.errorCode = 'QUEUE_BLOCKED';
  session.error = 'Blocked queue';
  session.queuedMessages = [{
    id: 'q-blocked', requestId: 'req-blocked', content: 'Retry me', canvasId: canvas.id,
    createdAt: Date.now(), updatedAt: Date.now(),
  }];
  await runtimeAny.saveSession(session);

  const selectGate = Promise.withResolvers<void>();
  runtimeAny.selecting.set(key, selectGate.promise);
  const stopBlockedPromise = handle.app.request(`/api/projects/${project.id}/agent/sessions/${session.id}/stop`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: 'req-blocked' }),
  });
  await nextTask();
  runtimeAny.selecting.delete(key);
  selectGate.resolve();
  const stopBlockedRes = await stopBlockedPromise;
  assert.equal(stopBlockedRes.status, 200);
  const stopBlockedBody = await stopBlockedRes.json() as {
    session: { state: string; error?: string; errorCode?: string; queuedMessages?: unknown[] } | null;
    stopped: boolean;
  };
  assert.equal(stopBlockedBody.stopped, true);
  assert.equal(stopBlockedBody.session?.state, 'idle');
  assert.equal(stopBlockedBody.session?.error, undefined);
  assert.equal(stopBlockedBody.session?.errorCode, undefined);
  assert.equal(stopBlockedBody.session?.queuedMessages?.length, 0);

  const finishGate = Promise.withResolvers<void>();
  t.mock.method(runtimeAny, 'executeTurn', async (s: typeof session) => {
    await finishGate.promise;
    s.state = 'idle';
    await runtimeAny.saveSession(s);
    runtimeAny.activeRuns.delete(key);
    return { session: s };
  });
  await handle.agentRuntime.startTurn(project.id, session.id, { content: 'Completes during stop', requestId: 'req-complete' });
  const origGetMutable = runtimeAny.getMutableSession.bind(runtimeAny);
  let intercepted = false;
  const getMutableMock = t.mock.method(runtimeAny, 'getMutableSession', async (p: string, s: string) => {
    const res = await origGetMutable(p, s);
    if (!intercepted && runtimeAny.activeRuns.has(key)) {
      intercepted = true;
      finishGate.resolve();
      while (runtimeAny.activeRuns.has(key)) await nextTask();
    }
    return res;
  });
  const lateStop = await handle.agentRuntime.stopSession(project.id, session.id, 'req-complete');
  getMutableMock.mock.restore();
  assert.equal(lateStop, null);
  const finalSession = await handle.agentRuntime.getSession(project.id, session.id);
  assert.equal(finalSession?.state, 'idle');
});

test('delayed funding-cancel stop response cannot hide a newer running turn or repopulate a cleared store', async t => {
  const { store, api } = await loadUi(t);
  const accountA = { signedIn: true, userId: 'A', workspaceId: 'one', accountScope: 'first' };
  const baseSession = {
    ...sessionFixture('s', 'a', 'opendesign:director'),
    agentId: 'opentv-native',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const draft = {
    canvasId: 'a',
    content: 'Sunrise scene',
    explicitSettings: { requiredProviderId: 'fal' },
  };
  const setupFundingCancel = (initialRejected?: Record<string, unknown>) => {
    const turnStarted = Promise.withResolvers<void>();
    const stopCalled = Promise.withResolvers<string>();
    const stopReply = Promise.withResolvers<Response>();
    api.startAgentTurn = async (_p: string, _sid: string, _body: unknown, signal?: AbortSignal) => {
      turnStarted.resolve();
      return await new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    };
    api.listAgentSessions = async () => [];
    api.listAgentTasks = async () => [];
    const fetchMock = t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/stop')) {
        stopCalled.resolve(String(init?.body ?? ''));
        return await stopReply.promise;
      }
      return Response.json({});
    });
    store.setState({ activeProjectId: null, activeCanvasId: null });
    store.setState({ accountStatus: accountA });
    store.setState({
      activeProjectId: 'p',
      activeCanvasId: 'a',
      projects: [{ id: 'p', name: 'Demo', canvases: [{ id: 'a' }] }],
      canvases: { 'p:a': canvasFixture() },
      models: [{
        id: 'opendesign:director', modality: 'text', available: true,
        providerKind: 'opendesign-account', providerId: 'opendesign-account', categories: [],
      }],
      providers: [{ id: 'opendesign-account', kind: 'opendesign-account', enabled: true }],
      sessions: { p: [baseSession] },
      activeSessionId: { 'p:a': baseSession.id },
      agentTasks: [],
      rejectedTurns: initialRejected ?? {},
      pushToast: () => {},
    });
    return { turnStarted, stopCalled, stopReply, fetchMock };
  };

  const runCancel = async (
    initialRejected: Record<string, unknown> | undefined,
    onStopCalled: (reply: PromiseWithResolvers<Response>) => void,
  ) => {
    const c = setupFundingCancel(initialRejected);
    const pending = store.getState().startAgentTurn('p', 's', draft);
    await c.turnStarted.promise;
    store.getState().fundingWaits?.['["p","a","s"]']?.abort();
    await c.stopCalled.promise;
    onStopCalled(c.stopReply);
    assert.equal(await pending, false);
    c.fetchMock.mock.restore();
  };

  // (1) Delayed stop response must not hide a newer running turn (newer timestamp or same-ms newer turn).
  for (const [label, newerRunning] of [
    ['newer timestamp', {
      ...baseSession, state: 'running', updatedAt: '2026-01-01T00:00:02.000Z',
      messages: [
        { id: 'm1', role: 'user', content: 'Sunrise scene', createdAt: '2026-01-01T00:00:01.000Z' },
        { id: 'm2', role: 'user', content: 'Newer turn', createdAt: '2026-01-01T00:00:02.000Z' },
      ],
    }],
    ['same-ms newer turn', {
      ...baseSession, state: 'running', updatedAt: '2026-01-01T00:00:01.000Z',
      messages: [{ id: 'm2', role: 'user', content: 'Newer turn', createdAt: '2026-01-01T00:00:01.000Z' }],
    }],
  ] as const) {
    await runCancel(undefined, (reply) => {
      store.setState({
        sessions: { p: [newerRunning] },
        agentTasks: [{ id: 's', projectId: 'p', state: 'running', updatedAt: newerRunning.updatedAt }],
      });
      reply.resolve(Response.json({
        stopped: true,
        session: {
          ...baseSession, state: 'cancelled', updatedAt: '2026-01-01T00:00:01.000Z',
          messages: [{ id: 'm1', role: 'user', content: 'Sunrise scene', createdAt: '2026-01-01T00:00:01.000Z' }],
        },
      }));
    });
    assert.equal(store.getState().sessions.p[0].state, 'running', label);
    assert.equal(store.getState().sessions.p[0].messages.at(-1)?.id, 'm2', label);
    assert.equal(store.getState().agentTasks[0].state, 'running', label);
    assert.deepEqual(store.getState().rejectedTurns, {}, label);
  }

  // (2) Account/workspace switch before /stop settles must not repopulate store or rejectedTurns.
  await runCancel(undefined, (reply) => {
    store.setState({ accountStatus: { ...accountA, workspaceId: 'two', accountScope: 'second' } });
    reply.resolve(Response.json({ stopped: true, session: { ...baseSession, state: 'cancelled', updatedAt: '2026-01-01T00:00:01.000Z' } }));
  });
  assert.equal(store.getState().sessions.p?.length ?? 0, 0);
  assert.deepEqual(store.getState().agentTasks, []);
  assert.deepEqual(store.getState().rejectedTurns, {});

  // (3) Deleted/cleared session before /stop settles must not be resurrected.
  await runCancel(undefined, (reply) => {
    store.setState({ sessions: {}, agentTasks: [] });
    reply.resolve(Response.json({ stopped: true, session: { ...baseSession, state: 'cancelled', updatedAt: '2026-01-01T00:00:01.000Z' } }));
  });
  assert.deepEqual(store.getState().sessions, {});
  assert.deepEqual(store.getState().agentTasks, []);
  assert.deepEqual(store.getState().rejectedTurns, {});

  // (4) Fresh stopped response syncs session + agentTasks, clears prior shortfall, and preserves explicitSettings.
  await runCancel({ '["p","a","s"]': { ...draft, shortfall: true } }, (reply) => {
    reply.resolve(Response.json({
      stopped: true,
      session: {
        ...baseSession, state: 'cancelled', updatedAt: '2026-01-01T00:00:01.000Z',
        messages: [{ id: 'm1', role: 'user', content: 'Sunrise scene', createdAt: '2026-01-01T00:00:01.000Z' }],
      },
    }));
  });
  assert.equal(store.getState().sessions.p[0].state, 'cancelled');
  assert.equal(store.getState().agentTasks[0]?.state, 'cancelled');
  assert.deepEqual(store.getState().rejectedTurns['["p","a","s"]'], draft);

  // (5) Delayed stop (stopped:false or thrown error) preserves newer draft edits and cleared stores.
  const newerDraft = { canvasId: 'a', content: 'Newer shortfall draft', shortfall: true, explicitSettings: { requiredProviderId: 'atlascloud' } };
  await runCancel(undefined, (reply) => {
    store.setState({ rejectedTurns: { '["p","a","s"]': newerDraft } });
    reply.resolve(Response.json({ stopped: false, session: null }));
  });
  assert.deepEqual(store.getState().rejectedTurns['["p","a","s"]'], newerDraft);
  await runCancel(undefined, (reply) => {
    store.setState({ sessions: {}, agentTasks: [] });
    reply.reject(new Error('network error'));
  });
  assert.deepEqual(store.getState().rejectedTurns, {});

  // (6) SSE arriving before /stop restores explicitSettings for both cancelled and rollback-idle notifications, while preserving safeguards.
  const cancelledSnapshot = {
    ...baseSession, state: 'cancelled' as const, errorCode: 'ABORTED', updatedAt: '2026-01-01T00:00:01.000Z',
    messages: [{ id: 'm1', role: 'user' as const, content: 'Sunrise scene', createdAt: '2026-01-01T00:00:01.000Z' }],
  };
  const rollbackSnapshot = { ...baseSession, state: 'idle' as const, updatedAt: '2026-01-01T00:00:01.000Z', messages: [] };
  for (const [label, sseSnap, stopBody] of [
    ['cancelled SSE + stopped:true', cancelledSnapshot, { stopped: true, session: structuredClone(cancelledSnapshot) }],
    ['rollback SSE + stopped:false', rollbackSnapshot, { stopped: false, session: null }],
    ['rollback SSE + stopped:true', rollbackSnapshot, { stopped: true, session: structuredClone(rollbackSnapshot) }],
  ] as const) {
    await runCancel({ '["p","a","s"]': { ...draft, shortfall: true } }, (reply) => {
      store.setState({
        sessions: { p: [structuredClone(sseSnap)] },
        agentTasks: [{ id: 's', projectId: 'p', state: sseSnap.state, updatedAt: sseSnap.updatedAt }],
      });
      reply.resolve(Response.json(stopBody));
    });
    assert.deepEqual(store.getState().rejectedTurns['["p","a","s"]'], draft, label);
    assert.equal(store.getState().rejectedTurns['["p","a","s"]']?.shortfall, undefined, label);
  }
  // Rollback SSE after /stop (normal ordering) restores draft + explicitSettings and keeps them once rollback SSE arrives.
  await runCancel(undefined, (reply) => {
    reply.resolve(Response.json({ stopped: false, session: null }));
  });
  store.setState({ sessions: { p: [structuredClone(rollbackSnapshot)] } });
  assert.deepEqual(store.getState().rejectedTurns['["p","a","s"]'], draft);

  // Safeguards under rollback/cancelled SSE-first ordering: newer draft edits, newer completed turn, same-ms model switch, and account switch.
  for (const [label, sseSnap, stopBody, mutate, expectedRejected] of [
    ['newer edit on cancelled SSE', cancelledSnapshot, { stopped: true, session: structuredClone(cancelledSnapshot) },
      () => store.setState({ rejectedTurns: { '["p","a","s"]': newerDraft } }), { '["p","a","s"]': newerDraft }],
    ['newer edit on rollback SSE', rollbackSnapshot, { stopped: false, session: null },
      () => store.setState({ rejectedTurns: { '["p","a","s"]': newerDraft } }), { '["p","a","s"]': newerDraft }],
    ['newer completed turn before /stop', { ...rollbackSnapshot, lastTurnId: 'turn-2', messages: [{ id: 'm2', role: 'user' as const, content: 'Next', createdAt: '2026-01-01T00:00:02.000Z' }] },
      { stopped: false, session: null }, () => {}, {}],
    ['same-ms model switch before /stop (stopped:false)', { ...baseSession, modelId: 'opendesign:other' },
      { stopped: false, session: null }, () => {}, {}],
    ['same-ms model switch before /stop (stopped:true)', { ...baseSession, modelId: 'opendesign:other' },
      { stopped: true, session: { ...baseSession, modelId: 'opendesign:other' } }, () => {}, {}],
    ['account switch on rollback SSE', rollbackSnapshot, { stopped: false, session: null },
      () => store.setState({ accountStatus: { ...accountA, workspaceId: 'two', accountScope: 'second' } }), {}],
  ] as const) {
    await runCancel(undefined, (reply) => {
      store.setState({ sessions: { p: [structuredClone(sseSnap)] } });
      mutate();
      reply.resolve(Response.json(stopBody));
    });
    assert.deepEqual(store.getState().rejectedTurns, expectedRejected, label);
  }
});

test('scoped stop during idle save, auto-drain, and rollback failure preserves active turns and queue progress', { timeout: 30000 }, async t => {
  const waitSettled = async (runtime: { hasActiveTurns: boolean; getSession: (p: string, s: string) => Promise<{ state?: string; queuedMessages?: unknown[] } | null> }, pid: string, sid: string, expectIdle = true) => {
    for (let i = 0; i < 400; i++) {
      const s = await runtime.getSession(pid, sid);
      if (!runtime.hasActiveTurns && (!expectIdle || (s?.state === 'idle' && !(s.queuedMessages?.length)))) return;
      await new Promise(r => setTimeout(r, 15));
    }
    assert.fail('timed out waiting for session settle');
  };
  const setupQueued = async (st: typeof t, name: string, holdSecondChat = false) => {
    const { handle, upstream, url } = await fundingFixture(st);
    upstream.mode = 'funded';
    const runtime = handle.agentRuntime, { project, canvas } = await handle.store.createProject({ name });
    const session = await runtime.createSession(project.id, { canvasId: canvas.id, modelId });
    const origFetch = globalThis.fetch;
    let completionN = 0;
    const aChatStarted = Promise.withResolvers<void>(), releaseAChat = Promise.withResolvers<void>(), bChatStarted = Promise.withResolvers<void>(), releaseBChat = Promise.withResolvers<void>();
    const fetchMock = st.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
      if (String(input).includes('/v1/chat/completions')) {
        const n = ++completionN;
        if (n === 1) { aChatStarted.resolve(); await releaseAChat.promise; }
        if (holdSecondChat && n === 2) { bChatStarted.resolve(); await releaseBChat.promise; }
      }
      return await origFetch(input as Parameters<typeof origFetch>[0], init);
    });
    assert.equal((await postJson(url, project.id, session.id, 'turn', { content: 'Turn A', requestId: 'req-a' })).status, 200);
    await aChatStarted.promise;
    for (const [content, requestId] of [['Turn B', 'req-b'], ['Turn C', 'req-c']]) assert.equal((await postJson(url, project.id, session.id, 'queue', { content, requestId })).status, 200);
    const sendStop = (body: unknown) => {
      const origStop = runtime.stopSession.bind(runtime), entered = Promise.withResolvers<void>();
      const mock = st.mock.method(runtime, 'stopSession', (...args: Parameters<typeof origStop>) => { entered.resolve(); return origStop(...args); });
      return { promise: postJson(url, project.id, session.id, 'stop', body).finally(() => mock.mock.restore()), entered: entered.promise };
    };
    return { runtime, upstream, project, session, releaseAChat, bChatStarted, releaseBChat, sendStop, restoreFetch: () => fetchMock.mock.restore() };
  };

  // (1) Scoped stop for A during A's final idle save returns stopped:false and leaves running B untouched.
  await t.test('stopping A during final idle save does not cancel running B', async st => {
    const ctx = await setupQueued(st, 'Idle Save Race', true);
    const rt = ctx.runtime as unknown as { saveSession: (s: { state: string; messages: unknown[] }) => Promise<unknown> };
    const origSave = rt.saveSession.bind(rt), aIdleSave = Promise.withResolvers<void>(), releaseAIdleSave = Promise.withResolvers<void>();
    let paused = false;
    const saveMock = st.mock.method(rt, 'saveSession', async (s: { state: string; messages: unknown[] }) => {
      if (!paused && s.state === 'idle' && s.messages.length >= 2) { paused = true; aIdleSave.resolve(); await releaseAIdleSave.promise; }
      return await origSave(s);
    });
    ctx.releaseAChat.resolve(); await aIdleSave.promise;
    const stopA = ctx.sendStop({ requestId: 'req-a' });
    await stopA.entered; releaseAIdleSave.resolve();
    const stopARes = await stopA.promise;
    assert.equal(stopARes.status, 200); assert.equal((await stopARes.json() as { stopped: boolean }).stopped, false);
    await ctx.bChatStarted.promise;
    assert.equal((await ctx.runtime.getSession(ctx.project.id, ctx.session.id))?.state, 'running');
    ctx.releaseBChat.resolve(); await waitSettled(ctx.runtime, ctx.project.id, ctx.session.id);
    saveMock.mock.restore(); ctx.restoreFetch();
    const done = await ctx.runtime.getSession(ctx.project.id, ctx.session.id);
    assert.equal(ctx.upstream.completions, 3); assert.equal(done?.state, 'idle');
    assert.deepEqual(done?.messages.filter(m => m.role === 'user').map(m => m.content), ['Turn A', 'Turn B', 'Turn C']);
  });

  // (2) Scoped stop for B during auto-drain continues C (incl. duplicate stop), while unconditional stop (alone or racing) halts C.
  for (const mode of ['no-delay', 'mid-prepare', 'duplicate', 'unconditional', 'unconditional-race'] as const) {
    await t.test(`auto-drain stop (${mode})`, async st => {
      const ctx = await setupQueued(st, `Drain ${mode}`);
      const rt = ctx.runtime as unknown as {
        saveSession: (s: { state: string; messages: Array<{ content: string }> }) => Promise<unknown>;
        getSession: (p: string, s: string) => Promise<Awaited<ReturnType<typeof ctx.runtime.getSession>>>;
      };
      const drainHook = Promise.withResolvers<void>(), releaseHook = Promise.withResolvers<void>();
      let hooked = false;
      const origGet = rt.getSession.bind(rt), origSave = rt.saveSession.bind(rt);
      const hookMock = mode === 'no-delay'
        ? st.mock.method(rt, 'getSession', async (p: string, s: string) => {
          const snap = await origGet(p, s);
          if (!hooked && snap?.state === 'idle' && snap.queuedMessages?.[0]?.requestId === 'req-b') { hooked = true; drainHook.resolve(); }
          return snap;
        })
        : st.mock.method(rt, 'saveSession', async (s: { state: string; messages: Array<{ content: string }> }) => {
          if (!hooked && s.state === 'running' && s.messages.some(m => m.content === 'Turn B')) { hooked = true; drainHook.resolve(); await releaseHook.promise; }
          return await origSave(s);
        });
      ctx.releaseAChat.resolve(); await drainHook.promise;
      const isUncond = mode === 'unconditional' || mode === 'unconditional-race';
      const stop1 = ctx.sendStop(isUncond ? {} : { requestId: 'req-b' });
      const stop2 = mode === 'duplicate' || mode === 'unconditional-race' ? ctx.sendStop({ requestId: 'req-b' }) : undefined;
      if (mode !== 'no-delay') { await Promise.all([stop1.entered, stop2?.entered]); releaseHook.resolve(); }
      const [stopRes, stop2Res] = await Promise.all([stop1.promise, stop2?.promise]);
      hookMock.mock.restore(); ctx.restoreFetch();
      assert.equal(stopRes.status, 200); assert.equal((await stopRes.json() as { stopped: boolean }).stopped, true);
      if (stop2Res) assert.equal(stop2Res.status, 200);
      await waitSettled(ctx.runtime, ctx.project.id, ctx.session.id, !isUncond);
      const done = await ctx.runtime.getSession(ctx.project.id, ctx.session.id);
      if (isUncond) { assert.equal(ctx.upstream.completions, 1); assert.equal(done?.state, 'cancelled'); } else {
        assert.equal(ctx.upstream.completions, 2); assert.equal(done?.state, 'idle');
        assert.deepEqual(done?.messages.filter(m => m.role === 'user').map(m => m.content), ['Turn A', 'Turn C']);
      }
    });
  }

  // (3) Rollback write failure during auto-drain returns safe HTTP 500 to /stop and produces no unhandledRejection on deleteSession.
  for (const action of ['stop', 'delete'] as const) {
    await t.test(`rollback write failure during auto-drain (${action})`, async st => {
      const ctx = await setupQueued(st, `Drain Rollback ${action}`);
      const rt = ctx.runtime as unknown as { saveSession: (s: { state: string; messages: Array<{ content: string }> }) => Promise<unknown> };
      const origSave = rt.saveSession.bind(rt), bSaveDone = Promise.withResolvers<void>(), releaseBSave = Promise.withResolvers<void>();
      let step = 0;
      const saveMock = st.mock.method(rt, 'saveSession', async (s: { state: string; messages: Array<{ content: string }> }) => {
        if (step === 0 && s.state === 'running' && s.messages.some(m => m.content === 'Turn B')) {
          step = 1; await origSave(s); bSaveDone.resolve(); await releaseBSave.promise; return;
        }
        if (step === 1) { step = 2; throw new Error("EACCES: permission denied, open '/Users/example/Invalid/session.json'"); }
        return await origSave(s);
      });
      const unhandled: unknown[] = [];
      const onUnhandled = (err: unknown) => { unhandled.push(err); };
      process.on('unhandledRejection', onUnhandled); st.after(() => process.off('unhandledRejection', onUnhandled));
      ctx.releaseAChat.resolve(); await bSaveDone.promise;
      if (action === 'stop') {
        const stopB = ctx.sendStop({ requestId: 'req-b' });
        await stopB.entered; releaseBSave.resolve();
        const stopBRes = await stopB.promise, body = await stopBRes.text();
        assert.equal(stopBRes.status, 500);
        assert.match(body, /Failed to persist turn rollback/); assert.doesNotMatch(body, /\/Users\/example/);
      } else {
        const del = ctx.runtime.deleteSession(ctx.project.id, ctx.session.id);
        await nextTask(); releaseBSave.resolve();
        assert.equal(await del, true); await nextTask();
      }
      saveMock.mock.restore(); ctx.restoreFetch();
      assert.equal(ctx.upstream.completions, 1); assert.deepEqual(unhandled, []);
    });
  }

  // (4) Unmatched scoped stop does not cause HTTP 409 on unrelated submissions, while matching ID during lock-free read is still cancelled.
  for (const sameId of [false, true] as const) {
    await t.test(`scoped stop during lock-free read (${sameId ? 'same-id' : 'unmatched'})`, async st => {
      const { handle, upstream, url } = await fundingFixture(st);
      upstream.mode = 'funded';
      const runtime = handle.agentRuntime;
      const { project, canvas } = await handle.store.createProject({ name: `Read Race ${sameId}` });
      const session = await runtime.createSession(project.id, { canvasId: canvas.id, modelId });
      const rt = runtime as unknown as { getMutableSession: (p: string, s: string) => Promise<Awaited<ReturnType<typeof runtime.getSession>>> };
      const origGet = rt.getMutableSession.bind(rt), readEntered = Promise.withResolvers<void>(), releaseRead = Promise.withResolvers<void>();
      let held = false;
      const readMock = st.mock.method(rt, 'getMutableSession', async (p: string, s: string) => {
        const snap = await origGet(p, s);
        if (!held) { held = true; readEntered.resolve(); await releaseRead.promise; }
        return snap;
      });
      const stopReq = postJson(url, project.id, session.id, 'stop', { requestId: 'req-stop' });
      await readEntered.promise;
      const turnRes = await postJson(url, project.id, session.id, 'turn', { content: 'Concurrent turn', requestId: sameId ? 'req-stop' : 'req-live' });
      releaseRead.resolve();
      const stopRes = await stopReq;
      readMock.mock.restore();
      assert.equal(turnRes.status, sameId ? 409 : 200);
      assert.equal(stopRes.status, 200);
      assert.equal((await stopRes.json() as { stopped: boolean }).stopped, sameId);
      await waitSettled(runtime, project.id, session.id);
      assert.equal(upstream.completions, sameId ? 0 : 1);
    });
  }
});
