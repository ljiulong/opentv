import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Hono } from 'hono';
import { encodeQrMatrix, qrMatrixToSvgPath } from '../shared/qr-encode.ts';
import { UI_CLICK_REGISTRY } from '../shared/tracking-registry.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { sanitizeSvgBytes } from '../server/interactive/exporter-assets.ts';
import { registerInteractiveRoutes } from '../server/interactive/routes.ts';
import { InteractiveStoryService } from '../server/interactive/service.ts';
import { parseShareWorkspacesPayload, parseVelaStructuredError, type InteractiveShareAccountClient, type InteractiveShareWorkspace } from '../server/interactive/share-account.ts';
import { buildInteractiveShareBundle, shareVideoCodecArgs } from '../server/interactive/share-bundle.ts';
import {
  cloudProjectIdForInteractive,
  formatInteractiveViewerUrl,
  verifiedInteractiveShareUrl,
} from '../server/interactive/share.ts';
import { launchBrowser, resolveChromeBinary } from './helpers/browser.ts';

function createMockVelaAccount(options: { signedIn?: boolean } = {}) {
  const calls: Array<{ args: string[]; workspaceId?: string }> = [];
  const published = new Map<string, {
    cloudProjectId: string;
    slug: string;
    version: number;
    versionId: string;
    status: 'active' | 'stopped';
    url: string;
    plays: number;
    uniquePlayers: number;
  }>();
  const catalogs = new Map<string, {
    projectId: string;
    workspaceId: string;
    ownerMemberId: string;
    resourceId: string;
    metadata: Record<string, unknown>;
  }>();
  let signedIn = options.signedIn ?? true;
  let versionCounter = 0;

  const client: InteractiveShareAccountClient = {
    async getStatus() {
      return {
        signedIn,
        ...(signedIn ? { email: 'creator@example.com' } : {}),
        connectorInstalled: true,
      };
    },
    async listWorkspaces() {
      if (!signedIn) {
        throw Object.assign(new Error('Not signed in'), { status: 401, code: 'ACCOUNT_REQUIRED' });
      }
      return [{
        workspaceId: 'ws-personal-1',
        workspaceName: 'Personal Workspace',
        workspaceType: 'personal',
        workspaceMemberId: 'member-owner-1',
        isDefault: true,
      }];
    },
    async runVela(args, extraEnv) {
      calls.push({ args: [...args], workspaceId: extraEnv?.VELA_WORKSPACE_ID });
      const wsId = extraEnv?.VELA_WORKSPACE_ID ?? 'ws-personal-1';
      if (args[0] === 'team-projects' && args[1] === 'ensure-private') {
        const projectId = args[2];
        if (!catalogs.has(projectId)) {
          catalogs.set(projectId, {
            projectId,
            workspaceId: wsId,
            ownerMemberId: 'member-owner-1',
            resourceId: `root-${projectId}`,
            metadata: {},
          });
        }
        return JSON.stringify({ projectId });
      }
      if (args[0] === 'team-projects' && args[1] === 'register-resource') {
        return JSON.stringify({ ok: true });
      }
      if (args[0] === 'resource' && args[1] === 'push') {
        const dir = args[4];
        const entries = await readdir(dir);
        assert.ok(entries.includes('index.html'), 'staged bundle must include index.html');
        assert.ok(!entries.includes('story.json'), 'staged public bundle must not expose standalone story.json');
        versionCounter++;
        return JSON.stringify({ id: `ver-${versionCounter}` });
      }
      if (args[0] === 'team-projects' && args[1] === 'get') {
        const row = catalogs.get(args[2]);
        assert.ok(row, 'expected ensured project catalog row');
        return JSON.stringify(row);
      }
      if (args[0] === 'team-projects' && args[1] === 'upsert') {
        const projectId = args[2];
        const row = catalogs.get(projectId)!;
        const metaIdx = args.indexOf('--metadata-json');
        const nextMeta = JSON.parse(args[metaIdx + 1]) as Record<string, unknown>;
        const cf = nextMeta._commentFiles as {
          baseRevision: number;
          resourceId: string;
          versionId: string;
          files: Array<Record<string, unknown>>;
        };
        row.metadata = {
          ...nextMeta,
          _commentFiles: {
            schemaVersion: 1,
            revision: cf.baseRevision + 1,
            files: cf.files.map(file => ({
              ...file,
              resourceId: cf.resourceId,
              versionId: cf.versionId,
            })),
          },
        };
        return JSON.stringify({ ok: true });
      }
      if (args[0] === 'share' && args[1] === 'publish') {
        const projectId = args[args.indexOf('--project-id') + 1];
        const slug = args[args.indexOf('--slug') + 1];
        const versionId = args[args.indexOf('--version-id') + 1];
        const prev = published.get(slug);
        const version = (prev?.version ?? 0) + 1;
        const url = `https://open-design.app/artifact/${projectId}/${slug}`;
        published.set(slug, {
          cloudProjectId: projectId,
          slug,
          version,
          versionId,
          status: 'active',
          url,
          plays: prev?.plays ?? 7,
          uniquePlayers: prev?.uniquePlayers ?? 4,
        });
        return JSON.stringify({
          status: 'published',
          slug,
          version,
          publishedAt: 1700000000000 + version * 1000,
          url,
          snapshot: { versionId },
        });
      }
      if (args[0] === 'share' && args[1] === 'status') {
        const slug = args[2];
        const rec = published.get(slug);
        assert.ok(rec, `expected published share for slug ${slug}`);
        return JSON.stringify({
          status: rec.status,
          slug: rec.slug,
          url: rec.url,
          stats: {
            plays: rec.plays,
            uniquePlayers: rec.uniquePlayers,
            last7dPlays: rec.plays,
            last7dUniquePlayers: rec.uniquePlayers,
            avgDurationSec: 42,
            mobileRatio: 0.5,
            errorCount: 0,
            lastPlayedAt: 1700000050000,
            updatedAt: 1700000050000,
          },
        });
      }
      if (args[0] === 'share' && args[1] === 'stop') {
        const slug = args[2];
        const rec = published.get(slug)!;
        rec.status = 'stopped';
        return JSON.stringify({ status: 'stopped', slug });
      }
      if (args[0] === 'share' && args[1] === 'resume-existing') {
        const slug = args[2];
        const rec = published.get(slug)!;
        rec.status = 'active';
        return JSON.stringify({ status: 'active', slug, url: rec.url, publishedAt: 1700000099000 });
      }
      throw new Error(`Unexpected mock vela args: ${args.join(' ')}`);
    },
  };

  return {
    client,
    calls,
    published,
    setSignedIn(value: boolean) { signedIn = value; },
  };
}

function verifyAndDecodeQr(qr: { version: number; size: number; modules: boolean[][] }): string {
  const { version, size, modules } = qr;
  // Decode format info from row 8 / col 8
  let fmt = 0;
  for (let i = 0; i <= 5; i++) fmt = (fmt << 1) | (modules[8][i] ? 1 : 0);
  fmt = (fmt << 1) | (modules[8][7] ? 1 : 0);
  fmt = (fmt << 1) | (modules[8][8] ? 1 : 0);
  fmt = (fmt << 1) | (modules[7][8] ? 1 : 0);
  for (let i = 5; i >= 0; i--) fmt = (fmt << 1) | (modules[i][8] ? 1 : 0);
  const unmaskedFmt = fmt ^ 0x5412;
  const ecLevel = (unmaskedFmt >>> 13) & 0b11;
  const mask = (unmaskedFmt >>> 10) & 0b111;
  assert.equal(ecLevel, 0b01, `v${version}: expected Level L format bits`);

  // Rebuild function mask per ISO/IEC 18004 (skipping only the 3 finder-overlapping corners)
  const alignmentsByVer: Record<number, number[]> = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50] };
  const blocksByVer: Record<number, { ec: number; blocks: Array<[number, number]> }> = {
    1: { ec: 7, blocks: [[1, 19]] }, 2: { ec: 10, blocks: [[1, 34]] }, 3: { ec: 15, blocks: [[1, 55]] }, 4: { ec: 20, blocks: [[1, 80]] }, 5: { ec: 26, blocks: [[1, 108]] },
    6: { ec: 18, blocks: [[2, 68]] }, 7: { ec: 20, blocks: [[2, 78]] }, 8: { ec: 24, blocks: [[2, 97]] }, 9: { ec: 30, blocks: [[2, 116]] }, 10: { ec: 18, blocks: [[2, 68], [2, 69]] },
  };
  const fixed = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const mark = (r: number, c: number) => { if (r >= 0 && r < size && c >= 0 && c < size) fixed[r][c] = true; };
  for (const [fr, fc] of [[0, 0], [0, size - 7], [size - 7, 0]]) for (let dy = -1; dy <= 7; dy++) for (let dx = -1; dx <= 7; dx++) mark(fr + dy, fc + dx);
  for (let i = 8; i < size - 8; i++) { mark(6, i); mark(i, 6); }
  for (const r of alignmentsByVer[version]) {
    for (const c of alignmentsByVer[version]) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue;
      // Assert alignment center & border modules are properly drawn (catches v7-v10 timing-line skip bug)
      assert.equal(modules[r][c], true, `v${version}: alignment center (${r},${c}) must be dark`);
      assert.equal(modules[r - 1][c - 1], false, `v${version}: alignment inner ring (${r - 1},${c - 1}) must be light`);
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) mark(r + dy, c + dx);
    }
  }
  for (let i = 0; i <= 8; i++) { mark(8, i); mark(i, 8); }
  for (let i = 0; i < 8; i++) mark(8, size - 1 - i);
  for (let i = 0; i < 7; i++) mark(size - 1 - i, 8);
  mark(size - 8, 8);
  if (version >= 7) for (let i = 0; i < 18; i++) { const a = Math.floor(i / 3), b = size - 11 + (i % 3); mark(a, b); mark(b, a); }

  const maskFn = (r: number, c: number) => [
    (r + c) % 2 === 0, r % 2 === 0, c % 3 === 0, (r + c) % 3 === 0,
    (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    ((r * c) % 2) + ((r * c) % 3) === 0,
    (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ][mask];

  const bits: number[] = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((size - 1 - right) >> 1) % 2 === 0;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (!fixed[r][c]) bits.push((modules[r][c] !== maskFn(r, c)) ? 1 : 0);
      }
    }
  }

  const { ec, blocks } = blocksByVer[version];
  const blockDefs: number[] = [];
  for (const [count, words] of blocks) for (let i = 0; i < count; i++) blockDefs.push(words);
  const totalBytes = blockDefs.reduce((s, w) => s + w, 0) + blockDefs.length * ec;
  const codewords = new Uint8Array(totalBytes);
  for (let i = 0; i < totalBytes; i++) { let val = 0; for (let b = 0; b < 8; b++) val = (val << 1) | bits[i * 8 + b]; codewords[i] = val; }

  // De-interleave data and EC blocks and verify every RS syndrome is zero
  const dataBlocks = blockDefs.map(len => new Uint8Array(len));
  const ecBlocks = blockDefs.map(() => new Uint8Array(ec));
  let ptr = 0;
  const maxData = Math.max(...blockDefs);
  for (let i = 0; i < maxData; i++) for (let b = 0; b < blockDefs.length; b++) if (i < blockDefs[b]) dataBlocks[b][i] = codewords[ptr++];
  for (let i = 0; i < ec; i++) for (let b = 0; b < blockDefs.length; b++) ecBlocks[b][i] = codewords[ptr++];

  const gfExp = new Uint8Array(512);
  const gfLog = new Uint8Array(256);
  for (let x = 1, i = 0; i < 255; i++) { gfExp[i] = x; gfLog[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) gfExp[i] = gfExp[i - 255];
  const gfMul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : gfExp[gfLog[a] + gfLog[b]]);

  for (let b = 0; b < blockDefs.length; b++) {
    const full = new Uint8Array(dataBlocks[b].length + ec);
    full.set(dataBlocks[b], 0);
    full.set(ecBlocks[b], dataBlocks[b].length);
    for (let s = 0; s < ec; s++) {
      let acc = 0;
      const root = gfExp[s];
      for (const byte of full) acc = gfMul(acc, root) ^ byte;
      assert.equal(acc, 0, `v${version} block ${b} RS syndrome ${s} must be 0`);
    }
  }

  const stream: number[] = [];
  for (const blk of dataBlocks) for (const byte of blk) for (let i = 7; i >= 0; i--) stream.push((byte >>> i) & 1);
  const readBits = (pos: number, len: number) => {
    let val = 0;
    for (let i = 0; i < len; i++) val = (val << 1) | stream[pos + i];
    return val;
  };
  assert.equal(readBits(0, 4), 0b0100, `v${version}: expected Byte mode`);
  const lenBits = version >= 10 ? 16 : 8;
  const byteCount = readBits(4, lenBits);
  const out = new Uint8Array(byteCount);
  for (let i = 0; i < byteCount; i++) out[i] = readBits(4 + lenBits + i * 8, 8);
  return new TextDecoder().decode(out);
}

test('QR encoder generates ISO/IEC 18004 decodable matrices across Versions 1 through 10 (including v7-v10)', () => {
  const cases = [
    { expectedVersion: 1, text: 'https://a.io/1' },
    { expectedVersion: 5, text: 'https://open-design.app/artifact/123e4567-e89b-12d3-a456-426614174000/987fcdeb-51a2?comments=off' },
    { expectedVersion: 6, text: 'https://open-design.app/artifact/123e4567-e89b-12d3-a456-426614174000/987fcdeb-51a2-43d7-b123-456789abcdef?comments=off' },
    { expectedVersion: 7, text: 'https://staging.open-design.app/artifact/123e4567-e89b-12d3-a456-426614174000/987fcdeb-51a2-43d7-b123-456789abcdef?comments=off&from=qr123456789' },
    { expectedVersion: 8, text: 'https://staging.open-design.app/artifact/' + 'a'.repeat(130) + '?comments=off' },
    { expectedVersion: 9, text: 'https://staging.open-design.app/artifact/' + 'b'.repeat(165) + '?comments=off' },
    { expectedVersion: 10, text: 'https://staging.open-design.app/artifact/' + 'c'.repeat(210) + '?comments=off' },
  ];
  for (const item of cases) {
    const qr = encodeQrMatrix(item.text);
    assert.ok(qr, `expected QR matrix for v${item.expectedVersion} payload (${item.text.length} bytes)`);
    assert.equal(qr.version, item.expectedVersion);
    assert.equal(qr.size, 17 + 4 * qr.version);
    assert.equal(verifyAndDecodeQr(qr), item.text);
    assert.ok(qrMatrixToSvgPath(qr).startsWith('M0,0h1v1h-1z'));
  }
  assert.equal(encodeQrMatrix('x'.repeat(300)), null);
});

test('share URL verification, viewer formatting, and workspace parsing enforce safety invariants', () => {
  const pid = cloudProjectIdForInteractive('proj-1', 'story-1');
  const slug = 'slug-abc';
  assert.equal(
    verifiedInteractiveShareUrl(`https://open-design.app/artifact/${pid}/${slug}`, pid, slug),
    `https://open-design.app/artifact/${pid}/${slug}`,
  );
  assert.equal(verifiedInteractiveShareUrl(`http://open-design.app/artifact/${pid}/${slug}`, pid, slug), null);
  assert.equal(verifiedInteractiveShareUrl(`https://user:pass@open-design.app/artifact/${pid}/${slug}`, pid, slug), null);
  assert.equal(verifiedInteractiveShareUrl(`https://open-design.app/artifact/${pid}/other-slug`, pid, slug), null);
  assert.equal(verifiedInteractiveShareUrl(`https://open-design.app/artifact/${pid}/${slug}#frag`, pid, slug), null);

  assert.equal(
    formatInteractiveViewerUrl(`https://open-design.app/artifact/${pid}/${slug}`),
    `https://open-design.app/artifact/${pid}/${slug}?comments=off`,
  );

  const workspaces = parseShareWorkspacesPayload({
    workspaces: [
      { workspaceId: 'ws-suspended', workspaceMemberId: 'm-0', lifecycleState: 'suspended' },
      { workspaceId: 'ws-no-member', workspaceName: 'Missing Member' },
      { workspace_id: 'ws-team', workspace_name: 'Team', workspace_type: 'team', workspace_member_id: 'm-2' },
      { workspaceId: 'ws-personal', workspaceName: 'Me', workspaceType: 'personal', workspaceMemberId: 'm-1', isDefault: true },
    ],
  });
  assert.equal(workspaces.length, 2);
  assert.equal(workspaces[1].workspaceId, 'ws-personal');
  assert.equal(workspaces[1].workspaceMemberId, 'm-1');
  assert.equal(UI_CLICK_REGISTRY.interactive.share_story.tier, 'core');
  assert.equal(UI_CLICK_REGISTRY.interactive.share_story.navTarget, 'none');

  // Vela CLI writes structured JSON errors to stdout while Cobra writes plain text to stderr.
  const parsed401 = parseVelaStructuredError(
    '{"error":"Session expired","errorCode":"unauthorized","status":401}\n',
    'Error: publish share failed',
  );
  assert.equal(parsed401.status, 401);
  assert.equal(parsed401.message, 'Session expired');
});

test('interactive share REST lifecycle: publish, stats refresh, update, stop, resume, rotate, and scoping', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'opentv-ig-share-test-'));
  try {
    const store = new ProjectStore(tmp);
    const { project } = await store.createProject({ name: 'Share Demo' });
    const mock = createMockVelaAccount({ signedIn: false });
    const app = new Hono();
    const service = registerInteractiveRoutes(app, {
      store,
      shareAccount: mock.client,
      optimizeShareMedia: false,
      canAccessProject: (_c, id) => id === project.id,
    });

    const created = await service.createStory(project.id, { mode: 'template', templateId: 'midnight-station' });
    const storyId = created.story.id;
    const base = `/api/projects/${project.id}/interactive/${storyId}/share`;

    // 1. Signed-out status check
    const signedOutRes = await app.request(base);
    assert.equal(signedOutRes.status, 200);
    const signedOut = await signedOutRes.json();
    assert.equal(signedOut.accountSignedIn, false);
    assert.equal(signedOut.active, null);

    // 2. Unauthorized project returns 404
    const foreignRes = await app.request(`/api/projects/other-project/interactive/${storyId}/share`);
    assert.equal(foreignRes.status, 404);

    // 3. Sign in and publish first share
    mock.setSignedIn(true);
    const pubRes = await app.request(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'publish' }),
    });
    assert.equal(pubRes.status, 200);
    const pub = await pubRes.json();
    assert.equal(pub.updated, false);
    assert.equal(pub.publication.status, 'published');
    assert.equal(pub.publication.version, 1);
    assert.ok(pub.url.endsWith('?comments=off'));
    const firstSlug = pub.publication.slug;
    const firstUrl = pub.url;

    // Verify share state lives outside the project directory (never leaks into project exports)
    const projectEntries = await readdir(project.rootDir);
    assert.ok(!projectEntries.some(name => name.includes('share')));

    // 4. Hub stories endpoint includes share summary badge
    const listRes = await app.request('/api/interactive/stories');
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    const listed = listJson.stories.find((item: { id: string }) => item.id === storyId);
    assert.equal(listed.share.status, 'published');
    assert.equal(listed.share.url, firstUrl);

    // 5. Refresh status pulls live play stats
    const refreshRes = await app.request(`${base}?refresh=1`);
    assert.equal(refreshRes.status, 200);
    const refreshed = await refreshRes.json();
    assert.equal(refreshed.freshness, 'fresh');
    assert.equal(refreshed.active.stats.plays, 7);
    assert.equal(refreshed.active.stats.uniquePlayers, 4);

    // 6. Editing story marks share as outdated; republishing updates same slug to v2
    const latestDoc = (await service.getStory(project.id, storyId)).story;
    latestDoc.title = 'Updated Midnight Station';
    await service.saveStory(project.id, latestDoc);

    const outdatedRes = await app.request(base);
    const outdated = await outdatedRes.json();
    assert.equal(outdated.freshness, 'outdated');

    const updateRes = await app.request(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'publish' }),
    });
    assert.equal(updateRes.status, 200);
    const updated = await updateRes.json();
    assert.equal(updated.updated, true);
    assert.equal(updated.publication.slug, firstSlug);
    assert.equal(updated.publication.version, 2);

    // 7. Stop sharing & guard against accidental publish while stopped
    const stopRes = await app.request(base, { method: 'DELETE' });
    assert.equal(stopRes.status, 200);
    const stopped = await stopRes.json();
    assert.equal(stopped.publication.status, 'stopped');

    const blockedPubRes = await app.request(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'publish' }),
    });
    assert.equal(blockedPubRes.status, 409);
    assert.equal((await blockedPubRes.json()).code, 'SHARE_STOPPED_RESUME_REQUIRED');

    // 8. Fast-path resume without re-uploading when content unchanged
    const pushCountBeforeResume = mock.calls.filter(c => c.args[0] === 'resource' && c.args[1] === 'push').length;
    const resumeRes = await app.request(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'resume' }),
    });
    assert.equal(resumeRes.status, 200);
    const resumed = await resumeRes.json();
    assert.equal(resumed.publication.status, 'published');
    assert.equal(resumed.publication.slug, firstSlug);
    const pushCountAfterResume = mock.calls.filter(c => c.args[0] === 'resource' && c.args[1] === 'push').length;
    assert.equal(pushCountAfterResume, pushCountBeforeResume, 'unchanged resume should skip resource push');

    // 9. Rotate to a fresh link stops old slug after new link confirms
    const rotateRes = await app.request(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'new_link' }),
    });
    assert.equal(rotateRes.status, 200);
    const rotated = await rotateRes.json();
    assert.notEqual(rotated.publication.slug, firstSlug);
    assert.equal(mock.published.get(firstSlug)?.status, 'stopped');
    assert.equal(mock.published.get(rotated.publication.slug)?.status, 'active');

    // 10. Deleting a story removes its local share metadata file
    const shareFilesBeforeDelete = await readdir(path.join(tmp, '.interactive-shares'));
    assert.equal(shareFilesBeforeDelete.length, 1);
    const delRes = await app.request(`/api/projects/${project.id}/interactive/${storyId}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    const shareFilesAfterDelete = await readdir(path.join(tmp, '.interactive-shares'));
    assert.equal(shareFilesAfterDelete.length, 0);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('interactive share fails closed on missing publish URL, hosted scope, and missing userDataRoot', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'opentv-ig-share-failclosed-'));
  try {
    // 1. Hosted store without userDataScope fails fast with 403 on GET, POST, and DELETE before calling Vela/account
    const hostedStore = new ProjectStore(tmp, { hosted: true });
    const { project: hostedProject } = await hostedStore.createProject({ name: 'Hosted Share' });
    let hostedAccountChecks = 0;
    const hostedMock = createMockVelaAccount({ signedIn: true });
    const countingAccount: InteractiveShareAccountClient = {
      ...hostedMock.client,
      async getStatus() { hostedAccountChecks++; return hostedMock.client.getStatus(); },
    };
    const hostedApp = new Hono();
    const hostedService = registerInteractiveRoutes(hostedApp, {
      store: hostedStore,
      shareAccount: countingAccount,
      optimizeShareMedia: false,
    });
    const hostedCreated = await hostedService.createStory(hostedProject.id, { mode: 'template', templateId: 'midnight-station' });
    const hostedUrl = `/api/projects/${hostedProject.id}/interactive/${hostedCreated.story.id}/share`;
    const checkHosted = async (method: string) => {
      const res = await hostedApp.request(hostedUrl, method === 'POST'
        ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'publish' }) }
        : { method });
      assert.equal(res.status, 403);
      const payload = await res.json();
      assert.equal(payload.code, 'SHARE_SCOPE_UNAVAILABLE');
      assert.equal(payload.error, 'Cloud sharing is only available in standalone mode.');
    };
    for (const method of ['GET', 'POST', 'DELETE']) await checkHosted(method);
    await hostedStore.withUserDataScope({ accountId: 'tenant-a', workspaceId: 'ws-tenant-a' }, async () => {
      assert.ok(hostedStore.userDataRoot, 'hosted scoped store exposes a tenant userDataRoot');
      for (const method of ['GET', 'POST', 'DELETE']) await checkHosted(method);
      const listRes = await hostedApp.request('/api/interactive/stories');
      assert.equal(listRes.status, 200);
      const listed = (await listRes.json()).stories as Array<{ share?: unknown }>;
      assert.ok(listed.length > 0);
      assert.ok(listed.every(item => item.share === undefined), 'hosted stories must omit share summaries');
    });
    assert.equal(hostedAccountChecks, 0, 'hosted GET must not leak host account status');
    assert.equal(hostedMock.calls.length, 0, 'hosted failure must abort before invoking Vela');

    // 2. Upstream publish returning no public URL fails with 502 instead of saving status=published with url=null
    const store = new ProjectStore(tmp);
    const { project } = await store.createProject({ name: 'Missing URL Share' });
    const baseMock = createMockVelaAccount({ signedIn: true });
    const missingUrlAccount: InteractiveShareAccountClient = {
      ...baseMock.client,
      async runVela(args, extraEnv, opts) {
        const raw = await baseMock.client.runVela(args, extraEnv, opts);
        if (args[0] === 'share' && args[1] === 'publish') {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          delete parsed.url;
          return JSON.stringify({ ...parsed, link: { status: 'unavailable' } });
        }
        return raw;
      },
    };
    const app = new Hono();
    const service = registerInteractiveRoutes(app, {
      store,
      shareAccount: missingUrlAccount,
      optimizeShareMedia: false,
    });
    const created = await service.createStory(project.id, { mode: 'template', templateId: 'midnight-station' });
    const pubRes = await app.request(`/api/projects/${project.id}/interactive/${created.story.id}/share`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'publish' }),
    });
    assert.equal(pubRes.status, 502);
    const statusRes = await app.request(`/api/projects/${project.id}/interactive/${created.story.id}/share`);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.active, null, 'failed publish with missing URL must not persist published state');

    // 3. SVG sanitizer strips XML namespace-prefixed active tags, custom href prefixes, DOCTYPE/ENTITY, and xml-stylesheet
    const dirtySvg = '<?xml-stylesheet href="x.xsl"?><!DOCTYPE svg [<!ENTITY x "1">]><svg:svg xmlns:svg="http://www.w3.org/2000/svg" xmlns:x="http://www.w3.org/1999/xlink"><svg:script>alert(1)</svg:script><svg:set attributeName="href"/><a x:href="javascript:alert(2)"><rect width="10" height="10"/></a><a.b:script>alert(3)</a.b:script><a x.y:href="javascript:alert(4)"><rect width="10" height="10"/></a></svg:svg>';
    const cleanSvg = sanitizeSvgBytes(Buffer.from(dirtySvg, 'utf8')).toString('utf8');
    for (const bad of ['xml-stylesheet', 'DOCTYPE', 'ENTITY', 'svg:script', 'a.b:script', 'alert(1)', 'alert(3)', 'alert(4)', 'svg:set', 'javascript:']) {
      assert.equal(cleanSvg.includes(bad), false, `sanitized SVG must strip ${bad}`);
    }
    assert.ok(cleanSvg.includes('<rect width="10" height="10"/>'));

    // 4. Concurrent refresh cannot clobber a newer stop, and switching workspace allocates a fresh cloudProjectId
    let releaseStatus!: () => void;
    const statusGate = new Promise<void>(resolve => { releaseStatus = resolve; });
    const raceMock = createMockVelaAccount({ signedIn: true });
    let activeWorkspaces: InteractiveShareWorkspace[] = [{ workspaceId: 'ws-a', workspaceName: 'A', workspaceType: 'personal', workspaceMemberId: 'member-owner-1', isDefault: true }];
    const raceAccount: InteractiveShareAccountClient = {
      ...raceMock.client,
      async listWorkspaces() { return activeWorkspaces; },
      async runVela(args, extraEnv, opts) {
        if (args[0] === 'share' && args[1] === 'status') await statusGate;
        return raceMock.client.runVela(args, extraEnv, opts);
      },
    };
    const raceApp = new Hono();
    const raceService = registerInteractiveRoutes(raceApp, { store, shareAccount: raceAccount, optimizeShareMedia: false });
    const raceStory = (await raceService.createStory(project.id, { mode: 'template', templateId: 'midnight-station' })).story;
    const raceUrl = `/api/projects/${project.id}/interactive/${raceStory.id}/share`;
    const firstPubRes = await raceApp.request(raceUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(firstPubRes.status, 200);
    const firstPub = await firstPubRes.json();
    const pendingRefresh = raceApp.request(`${raceUrl}?refresh=1`);
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal((await raceApp.request(raceUrl, { method: 'DELETE' })).status, 200);
    releaseStatus();
    await pendingRefresh;
    const afterRace = await (await raceApp.request(raceUrl)).json();
    assert.equal(afterRace.active.status, 'stopped', 'stale refresh must not overwrite concurrent stop');
    activeWorkspaces = [{ workspaceId: 'ws-b', workspaceName: 'B', workspaceType: 'personal', workspaceMemberId: 'member-owner-1', isDefault: true }];
    const switchedRes = await raceApp.request(raceUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(switchedRes.status, 200);
    const switchedPub = await switchedRes.json();
    assert.notEqual(switchedPub.publication.cloudProjectId, firstPub.publication.cloudProjectId, 'workspace switch must allocate fresh cloudProjectId');
    activeWorkspaces = [...activeWorkspaces, { workspaceId: 'ws-team', workspaceName: 'Team', workspaceType: 'team', workspaceMemberId: 'member-owner-1', isSelected: true }];
    const teamRes = await raceApp.request(raceUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(teamRes.status, 200);
    assert.equal((await teamRes.json()).publication.workspaceId, 'ws-team', 'confirmed team workspace must win over default personal workspace');
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('share bundle plays cleanly in Chrome under AMR sandbox CSP with octet-stream media and no localStorage', async context => {
  const executablePath = resolveChromeBinary();
  if (!executablePath) {
    context.skip('Chrome binary not available');
    return;
  }
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'opentv-ig-share-browser-'));
  let server: http.Server | undefined;
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  try {
    const store = new ProjectStore(tmp);
    const { project } = await store.createProject({ name: 'Sandbox Share' });
    const service = new InteractiveStoryService(store);
    const created = await service.createStory(project.id, { mode: 'template', templateId: 'midnight-station' });
    await service.renderStoryVideos(project.id, created.story.id, { nodeIds: [created.story.startNodeId] });
    const renderedStory = (await service.getStory(project.id, created.story.id)).story;
    // Inject sensitive creator metadata to prove public share allowlist strips every authoring field.
    renderedStory.sourceCanvasId = 'secret-canvas-id';
    renderedStory.production = { stylePreset: 'cinematic_realism', stylePrompt: 'SECRET_STYLE_RECIPE', videoModel: 'secret-video-model-v9' };
    renderedStory.cast = [{
      id: 'hero',
      name: 'SecretCast',
      description: 'SECRET_CAST_PROMPT_RECIPE',
      referenceAssetPath: 'assets/images/secret-ref.png',
      referenceUrl: `/api/projects/${project.id}/assets/file?path=assets%2Fimages%2Fsecret-ref.png`,
    }];
    renderedStory.variables[0].description = 'SECRET_VARIABLE_NOTE';
    renderedStory.nodes[0].visualPrompt = 'SECRET_SHOT_VISUAL_PROMPT';
    renderedStory.nodes[0].characterIds = ['hero'];
    renderedStory.nodes[0].position = { x: 4321, y: 8765 };
    renderedStory.nodes[0].media.sourceCanvasNodeId = 'secret-canvas-node-1';
    renderedStory.nodes[0].media.sourceShotId = 'secret-shot-1';
    renderedStory.nodes[0].generation = {
      stage: 'video',
      lastModelId: 'opendesign:secret-model-id',
      lastProviderId: 'opendesign-account',
      updatedAt: '2026-12-17T00:00:00.000Z',
    };
    const bundle = await buildInteractiveShareBundle(store, renderedStory, { optimizeMedia: false });

    const mp4Asset = [...bundle.files.keys()].find(file => file.endsWith('.mp4'));
    assert.ok(mp4Asset, 'share bundle should contain a real external .mp4 asset file');
    assert.equal(bundle.files.has('story.json'), false, 'public share bundle must not publish raw story.json');
    const html = bundle.files.get('index.html')!.toString('utf8');
    for (const forbidden of [
      project.id, 'secret-canvas-id', 'SECRET_STYLE_RECIPE', 'secret-video-model-v9',
      'SECRET_CAST_PROMPT_RECIPE', 'secret-ref.png', '/api/projects/', 'SECRET_VARIABLE_NOTE',
      'SECRET_SHOT_VISUAL_PROMPT', 'secret-canvas-node-1', 'secret-shot-1',
      'opendesign:secret-model-id', 'opendesign-account', 'visualPrompt',
    ]) {
      assert.equal(html.includes(forbidden), false, `published HTML must not leak "${forbidden}"`);
    }
    const embeddedMatch = html.match(/<script type="application\/json" id="story">([\s\S]*?)<\/script>/);
    assert.ok(embeddedMatch, 'share HTML must embed the sanitized story payload');
    const embeddedStory = JSON.parse(embeddedMatch[1]);
    assert.deepEqual(embeddedStory.nodes[0].position, { x: 0, y: 0 }, 'editor coordinates must be zeroed');
    assert.ok(html.includes("connect-src 'self'"), 'share HTML CSP must permit same-origin asset fetch');
    assert.ok(html.includes('og:site_name" content="OpenDesign TV"'));
    assert.ok(html.includes('SHARE_MIMES'), 'share HTML must include Blob MIME media loader');

    // Serve bundle with exact AMR public snapshot headers: sandbox allow-scripts + octet-stream fallback.
    let servedMp4AsOctetStream = false;
    server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0].replace(/^\/+/, '') || 'index.html';
      const bytes = bundle.files.get(reqPath);
      if (!bytes) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const headers: Record<string, string> = {
        'X-Content-Type-Options': 'nosniff',
        'Access-Control-Allow-Origin': req.headers.origin === 'null' ? 'null' : '*',
      };
      if (reqPath === 'index.html') {
        headers['Content-Type'] = 'text/html; charset=utf-8';
        headers['Content-Security-Policy'] = 'sandbox allow-scripts';
      } else if (reqPath.endsWith('.svg')) {
        headers['Content-Type'] = 'image/svg+xml';
      } else if (reqPath.endsWith('.png')) {
        headers['Content-Type'] = 'image/png';
      } else {
        if (reqPath.endsWith('.mp4')) servedMp4AsOctetStream = true;
        headers['Content-Type'] = 'application/octet-stream';
      }
      res.writeHead(200, headers);
      res.end(bytes);
    });
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const url = `http://127.0.0.1:${addr.port}/index.html`;

    browser = await launchBrowser(context, { executablePath, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
    const page = await browser.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (error: unknown) => pageErrors.push(error instanceof Error ? error.message : String(error)));
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    // Cloud shares open on the cover screen and silently preload Scene 01 video before first tap.
    await page.waitForFunction(() => document.querySelector('main')?.getAttribute('data-start-ready') === 'true', { timeout: 15_000 });
    assert.ok(servedMp4AsOctetStream, 'Scene 01 .mp4 should preload via octet-stream while on cover screen');
    const coverClean = await page.evaluate(() => ({
      hasStatusNote: Boolean(document.querySelector('.title-status')),
      hasPills: Boolean(document.querySelector('.title-pills')),
      hasBrand: Boolean(document.querySelector('.share-brand')),
    }));
    assert.deepEqual(coverClean, { hasStatusNote: false, hasPills: false, hasBrand: false }, 'cover screen must omit explanatory small-print');
    await page.click('#startBtn');
    await page.waitForFunction(() => {
      const video = document.getElementById('video') as HTMLVideoElement | null;
      return Boolean(video && video.src.startsWith('blob:') && video.readyState >= 1);
    }, { timeout: 15_000 });
    const result = await page.evaluate(() => {
      const video = document.getElementById('video') as HTMLVideoElement;
      return {
        title: document.getElementById('title')?.textContent?.trim() || '',
        videoSrc: video.src,
        readyState: video.readyState,
        videoWidth: video.videoWidth,
        muted: video.muted,
      };
    });
    assert.ok(result.title.length > 0, 'player title should render inside sandbox allow-scripts');
    assert.ok(result.videoSrc.startsWith('blob:'), 'MP4 should load through typed Blob URL');
    assert.ok(result.readyState >= 1 && result.videoWidth > 0, `video metadata should decode cleanly (got ${JSON.stringify(result)})`);
    assert.equal(result.muted, false, 'clicking start on cover screen must play Scene 01 unmuted');
    assert.deepEqual(pageErrors, [], 'no runtime or localStorage SecurityError inside AMR sandbox');

    // Verify portrait mobile (iPhone 14 390x844) cover screen, dock layout, full-viewport tree, and orientation relayout.
    const mobilePage = await browser.newPage();
    const mobileErrors: string[] = [];
    mobilePage.on('pageerror', (error: unknown) => mobileErrors.push(error instanceof Error ? error.message : String(error)));
    await mobilePage.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await mobilePage.goto(url, { waitUntil: 'domcontentloaded' });
    await mobilePage.waitForFunction(() => document.querySelector('main')?.getAttribute('data-layout') === 'mobile-dock', { timeout: 10_000 });
    const mobileIdle = await mobilePage.evaluate(() => {
      const stageRect = document.getElementById('stage')!.getBoundingClientRect();
      const deckRect = document.getElementById('deck')!.getBoundingClientRect();
      const startBtn = document.getElementById('startBtn');
      return {
        layout: document.querySelector('main')?.getAttribute('data-layout'),
        status: document.querySelector('main')?.getAttribute('data-status'),
        startInDeck: Boolean(startBtn && document.getElementById('deck')?.contains(startBtn)),
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        stageWidth: Math.round(stageRect.width),
        deckVisible: deckRect.height > 120,
        videoPlaysInline: document.getElementById('video')?.hasAttribute('webkit-playsinline'),
      };
    });
    assert.equal(mobileIdle.layout, 'mobile-dock');
    assert.equal(mobileIdle.status, 'title');
    assert.equal(mobileIdle.startInDeck, true, 'mobile cover start button should sit in thumb deck');
    assert.equal(mobileIdle.overflowX, false, 'portrait mobile layout must not overflow horizontally');
    assert.ok(mobileIdle.stageWidth >= 380, `stage should span full phone width (got ${mobileIdle.stageWidth})`);
    assert.equal(mobileIdle.deckVisible, true, 'interactive thumb deck should sit below 16:9 stage');
    assert.equal(mobileIdle.videoPlaysInline, true, 'video should declare webkit-playsinline for iOS/WeChat WebViews');

    await mobilePage.click('#startBtn');
    await mobilePage.waitForFunction(() => document.querySelector('main')?.getAttribute('data-status') === 'playing', { timeout: 10_000 });
    await mobilePage.click('#openTree');
    const treeHeight = await mobilePage.evaluate(() => document.getElementById('tree')!.getBoundingClientRect().height);
    assert.ok(treeHeight >= 800, `story tree should open full-viewport on mobile (got ${treeHeight}px)`);
    await mobilePage.click('#tree button.btn-primary');

    await mobilePage.setViewport({ width: 844, height: 390, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await mobilePage.waitForFunction(() => document.querySelector('main')?.getAttribute('data-layout') === 'cinema', { timeout: 10_000 });
    assert.deepEqual(mobileErrors, [], 'no page errors on mobile portrait/landscape transitions');
  } finally {
    await browser?.close();
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    await rm(tmp, { recursive: true, force: true });
  }
});

test('shareVideoCodecArgs switches rate control flags cleanly between libx264 and libopenh264', () => {
  assert.deepEqual(shareVideoCodecArgs('libx264'), ['-c:v', 'libx264', '-preset', 'medium', '-crf', '25']);
  const openh264 = shareVideoCodecArgs('libopenh264');
  assert.deepEqual(openh264, ['-c:v', 'libopenh264', '-b:v', '2500k', '-maxrate', '3000k', '-bufsize', '6000k']);
  assert.equal(openh264.includes('-crf'), false);
  assert.equal(openh264.includes('-preset'), false);
  const bv = Number.parseInt(openh264[openh264.indexOf('-b:v') + 1] ?? '', 10);
  const maxrate = Number.parseInt(openh264[openh264.indexOf('-maxrate') + 1] ?? '', 10);
  assert.ok(bv > 0 && bv <= maxrate);
});
