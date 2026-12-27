import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { createServer } from './fixtures/server.ts';
import { launchBrowser, resolveChromeBinary } from './helpers/browser.ts';

test('create a skill in Studio, reopen it and keep a conflicting draft editable', async t => {
  const executablePath = resolveChromeBinary();
  const webDistDir = resolve('web/dist');
  if (!executablePath || !existsSync(join(webDistDir, 'index.html'))) return t.skip('Requires web build and Chrome');
  const root = await mkdtemp(join(tmpdir(), 'skill-editor-'));
  const server = await createServer({
    webDistDir, projectsDir: join(root, 'projects'), configPath: join(root, 'config.json'),
    templatesPath: join(root, 'templates.json'), enableWatcher: false, writeRuntimeState: false,
    skills: {
      homeDir: join(root, 'studio'), sourceMode: 'repository',
      env: { HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: join(root, '.claude') },
    },
  });
  t.after(async () => { await server.close(); await rm(root, { recursive: true, force: true }); });
  const { url } = await server.listen(0, '127.0.0.1');
  const browser = await launchBrowser(t, { executablePath, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 850 });
  const create = '[data-testid="skill-create-btn"]';
  const form = 'dialog.otv-create-skill[open]';
  const save = form + ' button[type="submit"]';
  const command = form + ' input[name="id"]';
  const instructions = form + ' textarea';
  const words = 'List the framing, camera movement and duration of each shot.';
  let writes = 0;
  page.on('request', req => {
    if (req.method() === 'POST' && req.url() === url + '/api/skills/import') writes++;
  });
  await page.goto(url + '/skills?lang=en', { waitUntil: 'domcontentloaded' });
  await page.locator(create).click();
  await page.locator(form + ' input[name="title"]').fill('Shot list');
  await page.locator(command).fill('bad/path');
  await page.locator(form + ' input[name="description"]').fill('Plan the shots for a scene.');
  await page.locator(instructions).fill(words);
  assert.ok(await page.$eval(save, el => (el as HTMLButtonElement).disabled));
  await page.locator(command).fill('my-shot-list');
  await page.locator('[data-testid="skill-create-category"]').click();
  await page.locator('[data-testid="skill-create-category-option-film-directing"]').click();
  await page.setViewport({ width: 390, height: 690 });
  assert.ok(await page.$eval(save, button => {
    const rect = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.bottom - 2));
  }), 'the save button is visible at phone width');
  await page.locator(save).click();
  await page.setViewport({ width: 1280, height: 850 });
  await page.waitForSelector('[data-testid="skill-detail-modal"][open] [data-testid="skill-guide"]');
  assert.equal(writes, 1);
  const result = await server.agentRuntime.skillStore.getSkillDetail('my-shot-list');
  assert.equal(result.category, 'film-directing');
  assert.ok(result.markdown.includes(words));

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="skill-card-my-shot-list"]');
  await page.locator(create).click();
  await page.locator(form + ' input[name="title"]').fill('New list');
  await page.locator(command).fill('my-shot-list');
  await page.locator(form + ' input[name="description"]').fill('Another guide.');
  await page.locator(instructions).fill('Keep this draft.');
  await page.locator(save).click();
  await page.waitForSelector(form + ' [role="alert"]');
  assert.equal(await page.$eval(instructions, el => (el as HTMLTextAreaElement).value), 'Keep this draft.');
  await page.keyboard.press('Escape');
  await page.waitForSelector(form, { hidden: true });
  assert.equal(writes, 2);
  assert.equal((await server.agentRuntime.skillStore.getSkillDetail('my-shot-list')).markdown, result.markdown);
});
