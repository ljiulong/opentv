import type { TestContext } from 'node:test';
import { createTestViteModuleLoader } from './vite-loader.ts';

export async function loadCanvasStore(t: TestContext) {
  // Load the real store with the same aliases as the renderer. No HTTP listener,
  // account, provider or workflow is needed for these mutation boundaries.
  const server = await createTestViteModuleLoader(t);
  let session: { dispose: () => Promise<void> } | undefined;
  t.after(async () => {
    await session?.dispose();
    Reflect.deleteProperty(globalThis, 'document');
    Reflect.deleteProperty(globalThis, 'window');
  });
  Object.assign(globalThis, {
    document: { documentElement: { setAttribute() {}, style: {} } },
    window: { confirm: () => true, matchMedia: () => ({ matches: false }), setTimeout() {}, clearTimeout() {} },
  });
  const { useAppStore, initializeStore, loadCanvasClipboard } = await server.ssrLoadModule('/src/store/useAppStore.ts');
  await loadCanvasClipboard();
  session = initializeStore({ get: () => null, set() {} });
  const { api, ApiError } = await server.ssrLoadModule('/src/api/client.ts');
  const { canvasSaves } = await server.ssrLoadModule('/src/store/canvasSaves.ts');
  return { useAppStore, api, canvasSaves, ApiError, server };
}
