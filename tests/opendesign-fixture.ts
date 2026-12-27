import { rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import path from 'node:path';
import type { TestContext } from 'node:test';
import type { LaunchOptions, Page } from 'puppeteer-core';
import { childCompileCache } from './fixtures/compile-cache.ts';
import { launchBrowser } from './helpers/browser.ts';
import { clearAgentDiscoveryCache, waitForAgentDiscoveryIdle } from '../server/agents/discovery.ts';
import { clearOpenDesignCaches } from '../server/providers/opendesign.ts';

function replaceEnvironment(values: NodeJS.ProcessEnv) {
  for (const key of Object.keys(process.env)) delete process.env[key];
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) process.env[key] = value;
  }
}

export function manageOpenDesignFixture(t: TestContext, home: string) {
  const originalEnv = { ...process.env };
  const cleanup: Array<() => Promise<void>> = [];
  t.after(async () => {
    const errors: unknown[] = [];
    try {
      for (const close of cleanup.reverse()) {
        try {
          await close();
        } catch (error) {
          errors.push(error);
        }
      }
      await waitForAgentDiscoveryIdle();
    } finally {
      replaceEnvironment(originalEnv);
      clearAgentDiscoveryCache();
      clearOpenDesignCaches();
      await rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    }
    if (errors.length) throw new AggregateError(errors, 'OpenDesign fixture cleanup failed');
  });

  return {
    mediaBatches: originalEnv.OPENTV_MEDIA_BATCHES === '1',
    setEnvironment(values: NodeJS.ProcessEnv) {
      replaceEnvironment({
        OPENTV_PRISM_ENV: 'off',
        SystemRoot: originalEnv.SystemRoot,
        NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT,
        ...childCompileCache(originalEnv),
        ...values,
        OPENTV_CONFIG_PATH: path.join(home, 'config.json'),
      });
      clearAgentDiscoveryCache();
    },
    trackUpstream(upstream: Server) {
      cleanup.push(() => new Promise<void>((resolve, reject) => {
        upstream.close(error => error ? reject(error) : resolve());
        upstream.closeAllConnections();
      }));
    },
    trackStudio(studio: { close(): Promise<void> }) {
      cleanup.push(() => studio.close());
    },
    async launchBrowser(options: LaunchOptions) {
      const browser = await launchBrowser(t, options);
      cleanup.push(browser.close);
      return browser;
    },
  };
}

// A successful canvas PUT precedes the renderer's IndexedDB cleanup. Reloading
// between them leaves a recoverable draft and opens a modal on the next page.
export async function reloadSavedCanvas(page: Page) {
  await page.waitForFunction(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('opentv-canvas-drafts');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      // This browser context contains a single project and canvas.
      const count = db.transaction('drafts').objectStore('drafts').count();
      return await new Promise<boolean>((resolve, reject) => {
        count.onsuccess = () => resolve(count.result === 0);
        count.onerror = () => reject(count.error);
      });
    } finally {
      db.close();
    }
  });
  await page.reload({ waitUntil: 'networkidle2' });
}
