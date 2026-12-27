import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { VALID_MP4_BUFFER } from './fixtures/media.ts';
import { thumbnailServer } from './fixtures/thumbnail-server.ts';
import { answerAppConfirmation } from './helpers/app-confirmation.ts';
import { launchBrowser, resolveChromeBinary } from './helpers/browser.ts';

async function openCanvas(t: TestContext, scene: 'image' | 'stage3d' | 'preview' | 'pair' | 'group' | 'editor' | 'confirmation') {
  const executablePath = resolveChromeBinary();
  if (!executablePath || !existsSync('web/dist/index.html')) {
    t.skip('Requires Chrome and npm run build');
    return;
  }
  const { store, project, canvas: initial, listen } = await thumbnailServer(t);
  const canvas = scene === 'confirmation'
    ? await store.createCanvas(project.id, { agentSource: { canvasId: initial.id, revision: initial.revision! } })
    : initial;
  const output = scene === 'preview' ? await store.saveAssetBuffer(project.id, {
    filename: 'preview.mp4', buffer: VALID_MP4_BUFFER, category: 'final', kind: 'video',
  }) : undefined;
  await store.addNode(project.id, canvas.id, {
    id: 'first', type: scene === 'stage3d' || scene === 'image' ? scene : 'editor', position: { x: 100, y: 160 },
    data: { label: 'First', ...(output && {
      outputAssets: [output], status: 'completed', editorTimeline: {
        aspectRatio: '16:9', fps: 24, resolution: '720p', subtitles: [], burnSubtitles: false,
        clips: [{ id: 'clip', track: 'video', kind: 'video', assetPath: output.relativePath,
          label: 'Preview', startSec: 0, durationSec: 1 }],
      },
    }) },
  });
  const pair = scene === 'pair' || scene === 'group';
  if (pair) {
    await store.addNode(project.id, canvas.id, {
      id: 'second', type: 'editor', position: { x: 555, y: 160 }, data: { label: 'Second' },
    });
  }
  if (scene === 'group') {
    await store.updateCanvas(project.id, canvas.id, {
      groups: [{ id: 'group', name: 'Pair', color: '#648afa', nodeIds: ['first', 'second'] }],
    });
  }
  const { url } = await listen(0, '127.0.0.1');
  const browser = await launchBrowser(t, { executablePath, args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage();
  page.setDefaultTimeout(12_000);
  await page.setViewport({ width: 1600, height: 960 });
  await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id + '?lang=en');
  const first = '.react-flow__node[data-id="first"]';
  if (!pair) {
    await page.locator(first + ' .otv-node-eyebrow-title').click();
    await page.waitForSelector(first + '.selected');
  }
  const expectPreserved = async () => {
    const ids = pair ? ['first', 'second'] : ['first'];
    assert.equal(await page.evaluate(() =>
      (window as Window & { flushCanvasSaves?: () => Promise<boolean> }).flushCanvasSaves?.()), true);
    const selected = await page.$$eval('.react-flow__node.selected', nodes =>
      nodes.map(n => n.getAttribute('data-id')).sort());
    assert.deepEqual((await store.getCanvas(project.id, canvas.id)).nodes.map(n => n.id), ids);
    assert.deepEqual(selected, ids);
  };
  return { page, first, expectPreserved };
}

test('3D Director keeps the selected stage on the canvas when Delete is pressed', async t => {
  const fixture = await openCanvas(t, 'stage3d');
  if (!fixture) return;
  const { page, expectPreserved } = fixture;
  await page.locator('[data-testid="open-director-3d-btn"]').click();
  const mode = '[data-testid="d3d-mode-director"]';
  await page.waitForSelector(mode, { visible: true });
  await page.focus(mode);
  await expectPreserved();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Escape');
  await page.waitForSelector(mode, { hidden: true });
  await expectPreserved();
});

test('an open confirmation protects the canvas when the document receives Delete', async t => {
  const fixture = await openCanvas(t, 'confirmation');
  if (!fixture) return;
  const { page, expectPreserved } = fixture;
  await page.locator('.otv-composer-settings-btn').click();
  await page.locator('button[data-composer-mode="auto"]').click();
  await page.waitForSelector('[data-testid="app-confirmation"]', { visible: true });
  await expectPreserved();
  // Simulate focus falling outside the portal while its buttons are changing.
  for (const type of ['keydown', 'keyup']) {
    await page.evaluate(eventType => {
      document.body.dispatchEvent(new KeyboardEvent(eventType, { key: 'Delete', code: 'Delete', bubbles: true }));
    }, type);
  }
  await answerAppConfirmation(page, 'cancel');
  await expectPreserved();
});

test('media lightbox protects the selected node even when focus falls back to the document', async t => {
  const fixture = await openCanvas(t, 'preview');
  if (!fixture) return;
  const { page, first, expectPreserved } = fixture;
  await page.hover(first + ' .otv-video-stage');
  await page.locator('[aria-label="Expand preview"]').click();
  const player = 'video.otv-lightbox-media';
  await page.waitForSelector(player, { visible: true });
  await page.focus(player);
  await expectPreserved();
  await page.$eval(player, video => (video as HTMLVideoElement).blur());
  assert.ok(await page.evaluate(() => document.activeElement === document.body));
  await page.keyboard.press('Delete');
  await page.focus(player);
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Escape');
  await page.waitForSelector(player, { hidden: true });
  await expectPreserved();
});

test('focused canvas links, menu items, options, dialogs and media controls keep their deletion keys', async t => {
  const fixture = await openCanvas(t, 'editor');
  if (!fixture) return;
  const { page, expectPreserved } = fixture;
  for (const kind of ['a', 'menuitem', 'option', 'dialog', 'video', 'audio']) {
    const control = await page.evaluateHandle(name => {
      const element = document.createElement(['a', 'video', 'audio'].includes(name) ? name : 'div');
      if (element instanceof HTMLAnchorElement) element.href = '#';
      else if (element instanceof HTMLMediaElement) element.controls = true;
      else element.setAttribute('role', name);
      element.tabIndex = 0;
      document.querySelector('.otv-flow-wrap')!.append(element);
      element.focus();
      return element;
    }, kind);
    assert.ok(await control.evaluate(el => el === document.activeElement), kind);
    await page.keyboard.press('Delete');
    await page.keyboard.press('Backspace');
    await control.evaluate(el => el.remove());
    await expectPreserved();
  }
});

test('video editor deletion keys preserve the canvas selection rectangle', async t => {
  const fixture = await openCanvas(t, 'pair');
  if (!fixture) return;
  const { page, first, expectPreserved } = fixture;
  await page.locator('.react-flow__node[data-id="second"]').hover();
  const pane = await page.$eval('.react-flow__pane', el => el.getBoundingClientRect().toJSON());
  await page.mouse.move(pane.left + 50, pane.top + 60);
  await page.mouse.down();
  await page.mouse.move(pane.right - 50, pane.bottom - 100, { steps: 10 });
  await page.mouse.up();
  const selection = '.react-flow__nodesselection-rect';
  await page.waitForSelector(selection);
  await expectPreserved();
  await page.$eval(selection, el => el.dispatchEvent(new MouseEvent('dblclick', {
    bubbles: true, clientX: 500, clientY: 350,
  })));
  assert.equal(await page.$('.otv-spawn-picker'), null, 'Double-clicking a selection is not a pane double-click');
  // Enter on the node would end React Flow's box selection before the editor opens.
  await page.$eval(first + ' [data-testid="open-video-editor-btn"]', el => (el as HTMLButtonElement).click());
  const workbench = '[data-testid="video-editor-workbench"]';
  await page.waitForSelector(workbench, { visible: true });
  assert.ok(await page.$(selection));
  await page.focus('[data-testid="close-video-editor-btn"]');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Escape');
  await page.waitForSelector(workbench, { hidden: true });
  await expectPreserved();
  assert.ok(await page.$(selection), 'The box selection must remain active');
});

test('Delete and Backspace on a focused canvas subbar button leave the node intact', async t => {
  const fixture = await openCanvas(t, 'editor');
  if (!fixture) return;
  const { page, expectPreserved } = fixture;
  const button = '[data-testid="canvas-subbar-more-btn"]';
  await page.focus(button);
  assert.ok(await page.$eval(button, el => el === document.activeElement));
  await page.keyboard.press('Delete');
  await page.keyboard.press('Backspace');
  await expectPreserved();
});

test('file preview protects the selected node when focus returns to the document', async t => {
  const fixture = await openCanvas(t, 'editor');
  if (!fixture) return;
  const { page, expectPreserved } = fixture;
  await page.$eval('[data-testid="agent-file-input"]', input => {
    const files = new DataTransfer();
    files.items.add(new File(['Notes'], 'notes.txt', { type: 'text/plain' }));
    (input as HTMLInputElement).files = files.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.locator('.otv-att-chip-main').click();
  await page.waitForSelector('.otv-file-modal', { visible: true });
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  assert.ok(await page.evaluate(() => document.activeElement === document.body));
  await expectPreserved();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Backspace');
  await expectPreserved();
});

test('an open agent model picker protects the selection even with focus on the canvas', async t => {
  const fixture = await openCanvas(t, 'editor');
  if (!fixture) return;
  const { page, first, expectPreserved } = fixture;
  await page.locator('[data-testid="agent-composer-model-picker"]').click();
  const picker = '.otv-picker-popover[role="dialog"]';
  await page.waitForSelector(picker, { visible: true });
  await page.focus(first);
  assert.ok(await page.$eval(first, el => el === document.activeElement));
  await expectPreserved();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Backspace');
  assert.ok(await page.$(picker));
  await expectPreserved();
});

test('previewing a cut protects the selected clip from Delete and Backspace', async t => {
  const fixture = await openCanvas(t, 'preview');
  if (!fixture) return;
  const { page, first, expectPreserved } = fixture;
  await page.locator(first + ' [data-testid="open-video-editor-btn"]').click();
  await page.locator('.otv-ve-clip-video').click();
  const selected = '.otv-ve-clip-video.is-selected';
  await page.waitForSelector(selected);
  await page.locator('::-p-aria(Preview Cut[role="button"])').click();
  await page.waitForSelector('video.otv-lightbox-media', { visible: true });
  assert.ok(await page.$(selected));
  await page.keyboard.press('Delete');
  await page.keyboard.press('Backspace');
  assert.ok(await page.$('.otv-ve-clip-video'), 'The clip behind the media preview must not be deleted');
  assert.ok(await page.$(selected), 'The clip behind the media preview must remain selected');
  await expectPreserved();
});

test('focused canvas comboboxes, sliders and tabs keep their deletion keys', async t => {
  const fixture = await openCanvas(t, 'editor');
  if (!fixture) return;
  const { page, expectPreserved } = fixture;
  for (const role of ['combobox', 'slider', 'tab']) {
    const widget = await page.evaluateHandle(name => {
      const el = document.createElement('div');
      el.setAttribute('role', name);
      el.tabIndex = 0;
      document.querySelector('.react-flow')!.append(el);
      el.focus();
      return el;
    }, role);
    assert.ok(await widget.evaluate(el => el === document.activeElement), role);
    await page.keyboard.press('Delete');
    await page.keyboard.press('Backspace');
    await expectPreserved();
    await widget.evaluate(el => el.remove());
  }
});

test('only visible dialogs block deletion when focus is on the canvas', async t => {
  const fixture = await openCanvas(t, 'editor');
  if (!fixture) return;
  const { page, first, expectPreserved } = fixture;
  await page.focus(first);
  for (const kind of ['aria-modal', 'alertdialog', 'dialog']) {
    const overlay = await page.evaluateHandle((name): HTMLElement => {
      const el = document.createElement(name === 'dialog' ? 'dialog' : 'div');
      if (el instanceof HTMLDialogElement) el.open = true;
      else if (name === 'aria-modal') el.setAttribute(name, 'true');
      else el.setAttribute('role', name);
      document.body.append(el);
      return el;
    }, kind);
    assert.ok(await page.$eval(first, el => el === document.activeElement));
    await page.keyboard.press('Delete');
    await page.keyboard.press('Backspace');
    await expectPreserved();
    await overlay.evaluate(el => { el.style.visibility = 'hidden'; });
  }
  await page.keyboard.press('Delete');
  await page.waitForSelector(first, { hidden: true });
});

for (const [scene, trigger, overlay] of [
  ['editor', '[data-testid="agent-context-btn"]', '.otv-mention-popover:not(.otv-slash-popover)'],
  ['editor', '[data-testid="agent-commands-btn"]', '.otv-slash-popover'],
  ['editor', '.react-flow__pane', '.otv-spawn-picker'],
  ['image', '[data-testid="dock-expand-prompt-btn"]', '.otv-dock-expanded-backdrop'],
  ['stage3d', '[data-testid="dock-expand-prompt-btn"]', '.otv-dock-expanded-backdrop'],
  ['image', '[data-testid="dock-params-btn"]', '.otv-dock-popover'],
  ['image', '.otv-node-eyebrow-title', '.otv-ctx-menu[role="menu"]'],
  ['image', '.otv-handle-right', '[data-testid="quick-connect-menu"][role="menu"]'],
] as const) {
  test(`${scene} preserves the selected node behind ${overlay} with focus on body`, async t => {
    const fixture = await openCanvas(t, scene);
    if (!fixture) return;
    const { page, expectPreserved } = fixture;
    if (trigger === '.otv-node-eyebrow-title') await page.click(trigger, { button: 'right' });
    else if (trigger === '.react-flow__pane') {
      // Open the picker without a preceding pane click clearing the selection.
      await page.$eval(trigger, el => el.dispatchEvent(new MouseEvent('dblclick', {
        bubbles: true, clientX: 500, clientY: 350,
      })));
      await page.waitForSelector('[data-testid="canvas-spawn-search"]:focus');
    } else await page.locator(trigger).click();
    await page.waitForSelector(overlay, { visible: true });
    // Quick Connect retries focus on the next frame. Simulate focus loss after that retry.
    await page.evaluate(() => new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const expanded = overlay === '.otv-dock-expanded-backdrop';
    const editorFocused = expanded && await page.$eval(overlay, el =>
      document.activeElement === el.querySelector('.otv-dock-prompt-input, textarea'));
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    assert.ok(await page.evaluate(() => document.activeElement === document.body));
    await expectPreserved();
    await page.keyboard.press('Delete');
    await page.keyboard.press('Backspace');
    await expectPreserved();
    assert.ok(await page.$(overlay));
    if (expanded) {
      assert.ok(editorFocused, 'Expansion should focus the prompt editor');
      assert.ok(await page.$(overlay + '[role="dialog"][aria-modal="true"]'));
    }
  });
}

test('a contenteditable=false host allows explicit canvas deletion', async t => {
  const fixture = await openCanvas(t, 'editor');
  if (!fixture) return;
  const { page, first } = fixture;
  await page.$eval('.otv-flow-wrap', el => el.setAttribute('contenteditable', 'false'));
  await page.focus(first);
  assert.ok(await page.$eval(first, el => el === document.activeElement));
  await page.keyboard.press('Delete');
  await page.waitForSelector(first, { hidden: true });
});

test('a visible listbox protects the canvas', async t => {
  const fixture = await openCanvas(t, 'editor');
  if (!fixture) return;
  const { page, expectPreserved } = fixture;
  await page.evaluate(() => {
    const el = document.createElement('div');
    el.setAttribute('role', 'listbox');
    document.body.append(el);
  });
  await page.keyboard.press('Delete');
  await page.keyboard.press('Backspace');
  await expectPreserved();
});

test('a dialog protects the canvas even without checkVisibility', async t => {
  const fixture = await openCanvas(t, 'editor');
  if (!fixture) return;
  const { page, expectPreserved } = fixture;
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.evaluate(() => {
    const el = document.createElement('div');
    el.setAttribute('role', 'dialog');
    Object.defineProperty(el, 'checkVisibility', { value: undefined });
    document.body.append(el);
    (document.activeElement as HTMLElement).blur();
  });
  const allowed = await page.evaluate(() => document.body.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Delete', code: 'Delete', bubbles: true, cancelable: true }),
  ));
  await page.keyboard.up('Delete');
  await expectPreserved();
  assert.equal(allowed, true);
  assert.deepEqual(errors, []);
});

test('IME deletion codes never delete a selected canvas node', async t => {
  const fixture = await openCanvas(t, 'editor');
  if (!fixture) return;
  const { page, first, expectPreserved } = fixture;
  await page.focus(first);
  for (const key of ['Process', 'Unidentified', 'a']) {
    for (const code of ['Delete', 'Backspace']) {
      const allowed = await page.evaluate((key, code) => document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key, code, isComposing: key === 'a', bubbles: true, cancelable: true }),
      ), key, code);
      await page.keyboard.up(code as 'Delete' | 'Backspace');
      await expectPreserved();
      assert.ok(allowed, key + ' must keep its default behavior');
    }
  }
  await page.keyboard.press('Delete');
  await page.waitForSelector(first, { hidden: true });
});

for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
  test(`IME deletion without a physical code respects ${Object.keys(ime)[0]}`, async t => {
    const fixture = await openCanvas(t, 'editor');
    if (!fixture) return;
    const { page, first, expectPreserved } = fixture;
    await page.focus(first);
    for (const key of ['Delete', 'Backspace'] as const) {
      const allowed = await page.evaluate((key, ime) => document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key, ...ime, bubbles: true, cancelable: true }),
      ), key, ime);
      await page.keyboard.up(key);
      await expectPreserved();
      assert.ok(allowed, key + ' must keep its default behavior');
    }
    await page.keyboard.press('Delete');
    await page.waitForSelector(first, { hidden: true });
  });
}

test('hidden overlays allow deletion without checkVisibility', async t => {
  const fixture = await openCanvas(t, 'editor');
  if (!fixture) return;
  const { page, first } = fixture;
  await page.evaluate(() => {
    Object.defineProperty(Element.prototype, 'checkVisibility', { value: undefined });
    const wrapper = document.createElement('div');
    wrapper.innerHTML = '<div style="display:none"><div role="menu"></div></div>' +
      '<div role="listbox" style="visibility:hidden"></div>';
    document.body.append(wrapper);
  });
  await page.focus(first);
  await page.keyboard.press('Delete');
  await page.waitForSelector(first, { hidden: true });
});

test('group toolbar follows pan, member clicks select one card and only blank double-clicks open the picker', async t => {
  const fixture = await openCanvas(t, 'group');
  if (!fixture) return;
  const { page, first } = fixture;
  await page.locator('.otv-group-title').click();
  await page.waitForSelector('.otv-group-bar');
  const left = await page.$eval('.otv-group-bar', el => el.getBoundingClientRect().left);
  await page.mouse.wheel({ deltaX: 32 });
  await page.waitForFunction(x => document.querySelector('.otv-group-bar')!.getBoundingClientRect().left < x - 1, {}, left);
  const doubleClick = (selector: string) => page.$eval(selector, el =>
    el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, button: 0, clientX: 100, clientY: 200 })));
  await doubleClick('.otv-group');
  assert.equal(await page.$('.otv-spawn-picker'), null);
  await page.locator(first + ' .otv-node-eyebrow-title').click();
  await page.waitForSelector('.otv-group-bar', { hidden: true });
  assert.deepEqual(await page.$$eval('.react-flow__node.selected', els => els.map(el => el.getAttribute('data-id'))), ['first']);
  await doubleClick('.react-flow__pane');
  await page.waitForSelector('.otv-spawn-picker');
});

test('partial single-node marquee omits selection overlay, node scrollables consume wheel, and pan mode unmounts handle zones', async t => {
  const fixture = await openCanvas(t, 'pair');
  if (!fixture) return;
  const { page, first } = fixture;
  await page.locator('.react-flow__node[data-id="second"]').hover();
  const pane = await page.$eval('.react-flow__pane', el => el.getBoundingClientRect().toJSON());
  const box = await page.$eval(first, el => el.getBoundingClientRect().toJSON());
  // Partial marquee overlapping only the first node selects it without mounting the blocking overlay.
  await page.mouse.move(box.left - 24, box.top - 24);
  await page.mouse.down();
  await page.mouse.move(box.left + 40, box.top + 40, { steps: 6 });
  await page.mouse.up();
  await page.waitForSelector(first + '.selected');
  assert.equal(await page.$('.react-flow__nodesselection-rect'), null);
  // Two spaced single clicks on blank pane must not open the spawn picker.
  await page.mouse.click(pane.left + 30, pane.top + 30);
  await page.mouse.click(pane.left + 90, pane.top + 30);
  assert.equal(await page.$('[data-testid="canvas-spawn-picker"]'), null);
  // Pan mode (H) unmounts magnetic 56px handle zones so drags near node sides pan cleanly.
  await page.keyboard.press('h');
  assert.equal(await page.$$eval('.otv-handle-zone', els => els.length), 0);
  await page.keyboard.press('v');
  // An overflowing non-.nowheel scrollable inside a node keeps wheel scroll instead of zooming canvas.
  const scrollTop = await page.evaluate((sel) => {
    const host = document.querySelector(sel + ' .otv-node-surface') as HTMLElement;
    const scroller = document.createElement('div');
    scroller.style.cssText = 'height:40px;overflow-y:auto;';
    scroller.innerHTML = '<div style="height:240px"></div>';
    host.append(scroller);
    const rect = scroller.getBoundingClientRect();
    return { x: rect.left + 10, y: rect.top + 10 };
  }, first);
  const vpBefore = await page.$eval('.react-flow__viewport', el => (el as HTMLElement).style.transform);
  await page.mouse.move(scrollTop.x, scrollTop.y);
  await page.mouse.wheel({ deltaY: 80 });
  await new Promise(r => setTimeout(r, 80));
  const after = await page.evaluate((sel) => ({
    vp: (document.querySelector('.react-flow__viewport') as HTMLElement).style.transform,
    top: (document.querySelector(sel + ' .otv-node-surface > div:last-child') as HTMLElement).scrollTop,
  }), first);
  assert.equal(after.vp, vpBefore);
  assert.ok(after.top > 0, 'Inner node scrollable should consume wheel');
});
