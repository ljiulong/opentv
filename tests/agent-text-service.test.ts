import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AgentRuntime } from '../server/agents/runtime.ts';
import { textProviderId } from '../server/agents/session-provider.ts';
import { currentTextTarget, describeTextTarget } from '../server/agents/text-target.ts';
import { agentModelRequest, agentProviderModelId } from '../shared/agent-model-id.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { generateAtlasText } from '../server/providers/atlascloud.ts';
import { generateCompatibleText } from '../server/providers/compatible.ts';
import { ProviderService } from '../server/providers/store.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

test('text requests use the same normalized chat address as the recipient preview', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'otv-text-address-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const config = path.join(dir, 'config.json');
  const route = { providerId: 'custom', baseUrl: 'https://gateway.example/v1?api-version=1', apiKey: 'test' };
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    requests.push(input instanceof Request ? input.url : String(input));
    return Response.json({ choices: [{ message: { content: 'ok' } }] });
  });
  const request = { model: 'test', apiKey: route.apiKey, messages: [] };
  const target = await describeTextTarget(config, route);
  for (const baseUrl of [route.baseUrl, 'https://gateway.example/v1/?api-version=1']) {
    assert.deepEqual(await describeTextTarget(config, { ...route, baseUrl }), target);
    await generateCompatibleText({ ...request, baseUrl });
  }
  await generateAtlasText({ ...request, baseUrl: 'https://gateway.example///?api-version=1' });
  assert.deepEqual(requests, Array(3).fill('https://gateway.example/v1/chat/completions?api-version=1'));
  for (const baseUrl of ['https://gateway.example/v1?api-version=2', 'https://gateway.example/v2?api-version=1']) {
    assert.notEqual((await describeTextTarget(config, { ...route, baseUrl })).id, target.id);
  }
  for (const baseUrl of ['https://gateway.example/v1#x', 'https://gateway.example/v1#']) {
    await assert.rejects(describeTextTarget(config, { ...route, baseUrl }), /Invalid text service/);
    await assert.rejects(generateCompatibleText({ ...request, baseUrl }), /Invalid text service/);
    await assert.rejects(generateAtlasText({ ...request, baseUrl }), /Invalid text service/);
  }
  assert.equal(requests.length, 3);
});

test('concurrent target lookups publish one complete key and recover a truncated legacy key', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'otv-text-key-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const config = path.join(dir, 'config.json');
  const file = config + '.text-target-key';
  const route = { providerId: 'custom', baseUrl: 'http://localhost/v1', apiKey: 'test' };
  let previous: string | undefined;
  for (const length of [undefined, 0, 7]) {
    if (length !== undefined) await writeFile(file, Buffer.alloc(length));
    const targets = await Promise.all(Array.from({ length: 20 }, () => describeTextTarget(config, route)));
    assert.equal(new Set(targets.map(t => t.id)).size, 1);
    assert.notEqual(targets[0].id, previous);
    assert.deepEqual(await describeTextTarget(config, route), targets[0]);
    assert.equal((await stat(file)).size, 32);
    assert.deepEqual(await readdir(dir), [path.basename(file)]);
    previous = targets[0].id;
  }
});

test('native aliases and padded model IDs are checked before a PATCH changes the session', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'otv-text-selection-'));
  manageOpenDesignFixture(t, dir).setEnvironment({ HOME: dir, USERPROFILE: dir, PATH: process.env.PATH });
  const config = path.join(dir, 'config.json');
  await writeFile(config, JSON.stringify({
    providers: [{ id: 'custom', kind: 'openai-compatible', enabled: true, baseUrl: 'http://localhost/v1', apiKey: 'test' }],
  }));
  const providers = new ProviderService(config);
  const store = new ProjectStore(path.join(dir, 'projects'));
  const { project } = await store.createProject({ name: 'Session' });
  const runtime = new AgentRuntime({ projectStore: store, providers });
  const session = await runtime.createSession(project.id, { modelId: 'byok:custom:first' });
  assert.ok(session.textTarget);
  const before = await runtime.getSession(project.id, session.id);
  const update = (agentId: string | undefined, modelId: string) =>
    runtime.updateSession(project.id, session.id, { agentId, modelId, title: 'updated' });
  for (const agentId of [undefined, 'native', ' builtin ', ' OpenTV ', 'opentv-native']) {
    await assert.rejects(update(agentId, ' byok:other:second '), /Select the new model/);
    await assert.rejects(update(agentId, 'byok:other:second'), /Select the new model/);
  }
  assert.deepEqual(await runtime.getSession(project.id, session.id), before);
  const updated = await update(' native ', ' byok:custom:second ');
  assert.equal(updated?.agentId, 'opentv-native');
  assert.equal(updated?.modelId, 'byok:custom:second');
  assert.deepEqual(updated?.textTarget, session.textTarget);
  const fresh = await runtime.createSession(project.id, {
    modelId: session.modelId, textOnlyTarget: session.textTarget.id,
  });
  const same = await runtime.updateSession(project.id, fresh.id, { agentId: 'native', modelId: ' ' + session.modelId + ' ' });
  assert.deepEqual(same?.textTarget, session.textTarget);
  await assert.rejects(runtime.updateSession(project.id, fresh.id, { agentId: 'native', modelId: 'byok:custom:second' }),
    /Select the new model/);
});

test('a new recipient cannot inherit a native conversation, even at the same model and provider ID', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'otv-text-service-'));
  manageOpenDesignFixture(t, dir).setEnvironment({ HOME: dir, USERPROFILE: dir, PATH: process.env.PATH });
  const config = path.join(dir, 'config.json');
  const providers = new ProviderService(config);
  const store = new ProjectStore(path.join(dir, 'projects'));
  const { project, canvas } = await store.createProject({ name: 'private-project' });
  const runtime = new AgentRuntime({ projectStore: store, providers });
  const model = 'test-text';
  const modelId = 'byok:custom:' + model;
  const configure = (endpoint: string, apiKey: string, enabled = true) => writeFile(config, JSON.stringify({
    providers: [
      { id: 'opendesign-account', kind: 'opendesign-account', enabled: false },
      { id: 'atlascloud', kind: 'atlascloud', enabled: true, baseUrl: 'http://localhost/media', apiKey: 'media' },
      { id: 'custom', kind: 'openai-compatible', enabled, baseUrl: 'http://localhost/' + endpoint, apiKey, defaultTextModel: model },
    ],
  }));
  const calls: { path: string; body: { messages: { role: string; content: string }[]; tools?: unknown } }[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const route = url.pathname + url.search;
    if (init?.method !== 'POST') return Response.json({ data: route.startsWith('/media') ? [] : [{ id: model }] });
    const body = JSON.parse(String(init.body));
    calls.push({ path: route, body });
    const reply = JSON.stringify(body.messages).includes('one-use') ? 'echo one-use' : 'ok';
    const choices = [{ index: 0, delta: { role: 'assistant', content: reply }, finish_reason: 'stop' }];
    return new Response('data: ' + JSON.stringify({ id: 'chat', model, choices }) + '\n\ndata: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const send = (id: string, content: string, singleReference?: string) =>
    runtime.sendMessage(project.id, id, { content, singleReference, modelId });
  const route = { providerId: 'custom', baseUrl: 'http://localhost/private-A/', apiKey: 'secret-A' };
  await configure('private-A', route.apiKey);
  const old = await runtime.createSession(project.id, { modelId, canvasId: canvas.id });
  assert.deepEqual(old.textTarget, await describeTextTarget(config, route));
  const opaque = await describeTextTarget(config, { ...route, baseUrl: route.baseUrl + '?key=do-not-display' });
  assert.doesNotMatch(JSON.stringify(opaque), /private-A|secret-A|do-not-display/);
  assert.equal((await send(old.id, 'old history')).messages.at(-1)?.content, 'ok');
  assert.equal(calls[0].path, '/private-A/chat/completions');
  const draft = { content: 'old draft', mentions: [{ id: 'node-id', label: 'node', kind: 'node' as const, value: 'old-node' }] };
  await runtime.updateSession(project.id, old.id, { localDraft: draft });
  await configure('private-A#different', route.apiKey);
  await assert.rejects(send(old.id, 'do not send to a fragment URL'), /Select the new model/);
  assert.equal(calls.length, 1);
  await configure('private-B', route.apiKey);
  const target = await currentTextTarget(providers, route.providerId);
  assert.ok(target);
  assert.notEqual(old.textTarget?.endpointId, target.endpointId);
  assert.equal(old.textTarget?.accountAlias, target.accountAlias);
  await assert.rejects(send(old.id, 'do not send to B'), /Select the new model/);
  await runtime.compactSession(project.id, old.id);
  await configure('private-A', 'secret-B');
  const changed = await currentTextTarget(providers, route.providerId);
  assert.equal(changed?.endpointId, old.textTarget?.endpointId);
  assert.notEqual(changed?.accountAlias, old.textTarget?.accountAlias);
  await assert.rejects(send(old.id, 'do not send to another account'), /Select the new model/);
  await configure('private-A', route.apiKey, false);
  await assert.rejects(send(old.id, 'disabled'), /Select the new model/);
  await configure('private-B', route.apiKey);
  await assert.rejects(runtime.createSession(project.id, { modelId, textOnlyTarget: old.textTarget?.id }), /Select the new model/);
  const fresh = await runtime.createSession(project.id, { modelId, textOnlyTarget: target.id, returnSessionId: old.id });
  assert.ok(fresh.textOnly);
  assert.equal(calls.length, 1);
  await assert.rejects(runtime.sendMessage(project.id, fresh.id, { content: 'leak', selectedNodeIds: ['old-node'] }), /Select the new model/);
  await assert.rejects(runtime.sendMessage(project.id, fresh.id, { content: 'leak', mentions: draft.mentions }), /Select the new model/);
  assert.equal((await send(fresh.id, 'first')).messages.at(-1)?.content, 'ok');
  assert.equal((await send(fresh.id, 'second', 'one-use')).messages.at(-1)?.content, 'echo one-use');
  await runtime.compactSession(project.id, fresh.id);
  assert.equal((await send(fresh.id, 'opentv_get_canvas')).messages.at(-1)?.content, 'ok');
  assert.equal(calls.length, 4);
  for (const request of calls.slice(1)) {
    assert.equal(request.path, '/private-B/chat/completions');
    assert.equal(request.body.tools, undefined);
    assert.doesNotMatch(JSON.stringify(request.body), /old history|old draft|old-node|private-project/);
  }
  assert.deepEqual(calls.slice(1).map(req => req.body.messages.map(m => m.content)), [
    ['first'], ['first', 'ok', 'second', 'one-use'], ['first', 'ok', 'second', 'opentv_get_canvas'],
  ]);
  await configure('private-B///?tenant=2', route.apiKey);
  await assert.rejects(send(fresh.id, 'do not send to another tenant'), /Select the new model/);
  const tenant = await runtime.createSession(project.id, { modelId, canvasId: canvas.id });
  assert.equal((await send(tenant.id, 'third')).messages.at(-1)?.content, 'ok');
  assert.equal(calls.length, 5);
  assert.equal(calls[4].path, '/private-B/chat/completions?tenant=2');
  assert.doesNotMatch(JSON.stringify(calls[4].body), /old history|old draft|one-use|do not send/);
  const reopened = new AgentRuntime({ projectStore: store, providers });
  assert.deepEqual((await reopened.getSession(project.id, old.id))?.localDraft, draft);
  assert.equal((await reopened.getSession(project.id, fresh.id))?.textOnly, true);
});

test('account reauthorization keeps the recipient but never accepts a stale runtime credential', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'otv-renew-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const providers = new ProviderService(path.join(dir, 'config.json'));
  const providerId = 'opendesign-account';
  let owner = 'A';
  let runtimeKey = 'original-key';
  const workspaceId = 'studio-one';
  const linkBaseUrl = 'https://test.invalid';
  t.mock.method(providers, 'listProviders', async () => [{ id: providerId, enabled: true, kind: providerId }]);
  t.mock.method(providers, 'getAgentSessionIdentity', async () => ({ owner, login: runtimeKey }));
  t.mock.method(providers, 'getAgentLinkProfile', async () => ({ runtimeKey, linkBaseUrl, workspaceId }));
  const route = { providerId, baseUrl: linkBaseUrl + '/v1', workspaceId, apiKey: runtimeKey };
  const original = await currentTextTarget(providers, providerId, route);
  assert.ok(original);
  runtimeKey = 'renewed-key';
  assert.equal(await currentTextTarget(providers, providerId, route), null);
  const resumed = { ...route, apiKey: runtimeKey };
  assert.deepEqual(await currentTextTarget(providers, providerId, resumed), original);
  assert.equal(await currentTextTarget(providers, providerId, { ...resumed, workspaceId: 'studio-two' }), null);
  owner = 'B';
  assert.notEqual((await currentTextTarget(providers, providerId, resumed))?.id, original.id);
});

test('agentModelRequest decodes valid BYOK IDs and never throws on malformed percent-encoding', () => {
  const encoded = agentProviderModelId('local:one', 'gpt-4o');
  assert.deepEqual(agentModelRequest(encoded), { providerId: 'local:one', model: 'gpt-4o' });
  assert.equal(textProviderId(encoded), 'local:one');
  for (const malformed of ['byok:%E0%A4%A:gpt-4o', 'byok:bad%2:gpt-4o', 'byok:%:gpt-4o']) {
    assert.deepEqual(agentModelRequest(malformed), { model: malformed });
    assert.equal(textProviderId(malformed), undefined);
  }
});
