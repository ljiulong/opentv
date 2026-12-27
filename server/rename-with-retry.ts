import fs from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

// A reader or scanner can briefly prevent Windows from replacing the destination.
// Wait at most 1,575 ms in total without ever unlinking the previous file.
const retryDelays = [25, 50, 100, 200, 400, 800];

export async function renameWithRetry(
  source: string,
  target: string,
  guards?: { verifySource?: () => Promise<void>; beforeRename?: () => Promise<void>; assertLocked: () => void },
): Promise<void> {
  let firstError: unknown;
  async function waitForRetry(error: unknown, attempt: number) {
    const code = (error as NodeJS.ErrnoException).code;
    if (process.platform !== 'win32' || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) {
      throw error;
    }
    firstError ??= error;
    if (attempt >= retryDelays.length) throw firstError;
    await delay(retryDelays[attempt]);
  }
  for (let attempt = 0; ; attempt++) {
    // A sharing violation can block reading the source too. Use the same
    // bounded retry budget for both operations and always reread after a wait.
    if (guards?.verifySource) {
      try {
        await guards.verifySource();
      } catch (error) {
        await waitForRetry(error, attempt);
        continue;
      }
    }
    // Revalidate after every wait. Guard failures must never be retried.
    if (guards) {
      await guards.beforeRename?.();
      guards.assertLocked();
    }
    try {
      return await fs.rename(source, target);
    } catch (error) {
      await waitForRetry(error, attempt);
    }
  }
}
