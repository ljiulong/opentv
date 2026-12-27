import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { createServer as httpServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type TestContext } from 'node:test';
import { createServer } from '../server/index.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

export const empty = {
  schemaVersion: 1, workspaceId: 'studio', workspaceMemberId: 'member', modelId: 'director',
  balanceUsd: '0.0000', funding: 'gateway', fundingCheck: 'insufficient', taskCheck: 'insufficient',
};

export async function fundingFixture(t: TestContext, webDistDir?: string) {
  const home = await mkdtemp(path.join(tmpdir(), 'director-funding-'));
  const fixture = manageOpenDesignFixture(t, home);
  const amr = path.join(home, '.amr');
  fixture.setEnvironment({
    HOME: home, USERPROFILE: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home,
    TEMP: home, TMP: home, TMPDIR: home,
    AMR_HOME: amr, OPENTV_HOME: path.join(home, '.opentv'), OPENTV_TELEMETRY: '0',
    OPENTV_VELA_BIN: path.join(home, 'no-vela'),
  });
  const workspace = { workspaceId: 'studio', workspaceType: 'personal', workspaceName: 'Studio', isDefault: true,
    workspaceMemberId: 'member', role: 'owner', lifecycleState: 'active' };
  const workspaces = [workspace];
  const upstream = { balance: '0' as string | undefined, delay: 0, mode: 'empty', completions: 0, slowCatalog: false, defaultModel: 'director' };
  const queries: string[] = [];
  const funding = { started: Promise.withResolvers<void>(), closed: Promise.withResolvers<void>(), hold: undefined as Promise<void> | undefined };
  const received: { tools?: unknown[] }[] = [];
  const link = httpServer(async (req, res) => {
    const target = req.url ?? '';
    const json = (body: unknown) => res.end(JSON.stringify(body));
    if (target.endsWith('/workspaces')) return json({ items: workspaces });
    if (target.endsWith('/current')) return json(workspace);
    if (target.endsWith('/snapshot')) return json({ ...workspace, wallet: { balanceUsd: upstream.balance } });
    if (target.includes('/funding-check?')) {
      queries.push(target);
      res.on('close', funding.closed.resolve);
      funding.started.resolve();
      if (upstream.mode !== 'offline') await funding.hold;
      if (upstream.mode === 'offline') return req.socket.destroy();
      if (upstream.delay) await new Promise(resolve => setTimeout(resolve, upstream.delay));
      if (upstream.mode === 'timeout') return;
      if (upstream.mode === 'failure' || upstream.mode === 'late') return res.writeHead(503).end();
      return json(upstream.mode === 'empty' ? empty : { ...empty, balanceUsd: '2.00', taskCheck: 'ready', fundingCheck: 'available' });
    }
    if (target === '/mini/models') return json({ data: [{ id: 'gpt-4o' }] });
    if (target === '/mini/chat/completions') {
      let body = '';
      for await (const chunk of req) body += chunk;
      received.push(JSON.parse(body));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const choices = [{ index: 0, delta: { role: 'assistant', content: 'Mini received' }, finish_reason: 'stop' }];
      return res.end('data: ' + JSON.stringify({ id: 'mini', model: 'gpt-4o', choices }) + '\n\ndata: [DONE]\n\n');
    }
    if (target === '/v1/models' && upstream.slowCatalog) await new Promise(resolve => setTimeout(resolve, 1100));
    if (target === '/v1/models') return json({ data: [{ id: upstream.defaultModel, default: true }] });
    if (target !== '/v1/chat/completions') return res.writeHead(404).end();
    upstream.completions++;
    if (['late', 'timeout', 'offline'].includes(upstream.mode)) {
      res.writeHead(402, { 'Content-Type': 'application/json', 'x-should-retry': 'false' });
      return res.end(JSON.stringify({ error: { code: 'insufficient_balance', message: 'Insufficient credits' } }));
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const choices = [{ index: 0, delta: { role: 'assistant', content: 'Scene 1 · Sunrise' }, finish_reason: 'stop' }];
    res.end('data: ' + JSON.stringify({ id: 'chat', model: 'director', choices }) + '\n\ndata: [DONE]\n\n');
  });
  fixture.trackUpstream(link);
  link.listen(0, '127.0.0.1');
  await once(link, 'listening');
  const address = link.address();
  assert.ok(address && typeof address !== 'string');
  const apiUrl = 'http://127.0.0.1:' + address.port;
  await mkdir(amr);
  await writeFile(path.join(amr, 'config.json'), JSON.stringify({
    profiles: { prod: { controlKey: 'fixture', runtimeKey: 'fixture-runtime', user: { id: 'member' }, apiUrl, linkUrl: apiUrl } },
  }));
  const handle = await createServer({
    projectsDir: path.join(home, 'projects'), configPath: path.join(home, 'config.json'),
    templatesPath: path.join(home, 'templates.json'), enableWatcher: false, webDistDir,
  });
  fixture.trackStudio(handle);
  const { url } = await handle.listen(0, '127.0.0.1');
  const account = await handle.providers.getAccountStatus();
  assert.equal(account.workspaceId, 'studio');
  return { home, fixture, handle, url, apiUrl, upstream, queries, received, workspaces, funding };
}
