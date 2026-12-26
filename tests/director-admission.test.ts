import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { setImmediate as nextTask } from 'node:timers/promises';
import test from 'node:test';
import { consumeFirstTurn, prepareFirstTurn, previewDirectorFunding } from '../server/agents/director-funding.ts';
import { fundingFixture } from './director-funding-fixture.ts';

const modelId = 'opendesign:director';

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
  assert.equal(await handle.agentRuntime.stopSession(project.id, session.id, 'req-b'), null);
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
    /rollback disk error/,
  );
  failSaveMock.mock.restore();
  assert.equal((await handle.agentRuntime.getSession(project.id, session.id))?.queuedMessages?.length, 1);
  assert.equal(await handle.agentRuntime.stopSession(project.id, session.id, 'req-b-rollback-fail'), null);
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
  runtimeAny.preparing.delete(key);
  await handle.agentRuntime.startTurn(project.id, session.id, { content: 'Promoted B', requestId: 'req-promo' });
  promoGate.resolve();
  const stoppedPromo = await pendingStop;
  assert.equal(stoppedPromo?.state, 'cancelled');
  assert.equal(promoAborted, true);
  assert.equal(await handle.agentRuntime.stopSession(project.id, '..', 'req-invalid'), null);

  const badReq = await handle.app.request(`/api/projects/${project.id}/agent/sessions/${session.id}/turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'Too long id', requestId: 'x'.repeat(129) }),
  });
  assert.equal(badReq.status, 400);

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
