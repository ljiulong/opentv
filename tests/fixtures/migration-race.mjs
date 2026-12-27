import fs from 'node:fs';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { StatementSync } from 'node:sqlite';
import { mock } from 'node:test';
import { getEnvironmentData, isMainThread, parentPort, setEnvironmentData, workerData } from 'node:worker_threads';

if (isMainThread) {
  const fault = process.argv[3];
  setEnvironmentData('migrationFault', fault);
  if (fault === 'noSpace') mock.method(promises, 'statfs', async () => ({ bavail: 0, bsize: 4096 }));
  if (fault === 'cleanup') {
    const unlink = promises.unlink;
    mock.method(promises, 'unlink', file => {
      if (file.endsWith('.sqlite')) {
        fs.writeSync(1, 'cleanup');
        process.kill(process.pid, 'SIGKILL');
      }
      return unlink(file);
    });
  }
  syncBuiltinESMExports();
  if (fault === 'unwatched') mock.method(fs, 'watch', () => { throw new Error('Cannot watch'); });
} else {
  const fault = getEnvironmentData('migrationFault');
  const { source, target } = workerData.op;
  // Stop in the worker. The parent may receive "copying" before mkdir, during the claim or after it.
  if (workerData.action === 'copy' && (fault === 'beforeClaim' || fault === 'afterClaim')) {
    const run = StatementSync.prototype.run;
    mock.method(StatementSync.prototype, 'run', function (...args) {
      if (args[0] !== '.empty' || !/INTO owned\b/i.test(this.sourceSQL)) return run.apply(this, args);
      if (fault === 'afterClaim') run.apply(this, args);
      fs.writeSync(1, fault);
      process.kill(process.pid, 'SIGKILL');
    });
  }
  // Run inside the worker before the traversal starts. The parent's progress callback may arrive after verification.
  if (workerData.action === 'copy' && (fault === 'change' || fault === 'corrupt' || fault === 'beforeCopy')) {
    const publish = parentPort.postMessage.bind(parentPort);
    let injected = false;
    mock.method(parentPort, 'postMessage', message => {
      const phase = fault === 'corrupt' ? 'verifying' : 'copying';
      if (!injected && message.progress?.phase === phase) {
        injected = true;
        if (fault === 'beforeCopy') {
          fs.writeSync(1, fault);
          process.kill(process.pid, 'SIGKILL');
        }
        if (fault === 'change') fs.writeFileSync(path.join(source.path, 'new'), 'external edit');
        else fs.writeFileSync(path.join(target.path, 'a/assets/x'), 'corrupt', { flag: 'r+' });
      }
      publish(message);
    });
  }
  if (fault === 'tight') {
    // A 2 MiB file, 1 MiB reserve and 1 KiB receipt fit only after releasing the 4 KiB partial.
    mock.method(fs, 'statfsSync', () => ({
      bsize: 4096, bavail: 769 - Number(fs.existsSync(path.join(target.path, 'large.mp4'))),
    }));
  }
  if (workerData.action === 'check') {
    const open = fs.opendirSync;
    let passes = 0;
    mock.method(fs, 'opendirSync', dir => {
      if (dir === path.join(source.path, 'a', 'assets') && ++passes === 2) {
        // Both the target traversal and the source root directory read have already happened.
        if (fault === 'editTarget') fs.writeFileSync(path.join(target.path, 'b/assets/x'), 'changed');
        if (fault === 'addProject') {
          const project = path.join(path.dirname(source.path), 'new');
          fs.mkdirSync(project);
          fs.writeFileSync(path.join(project, 'project.json'), JSON.stringify({ id: 'new', name: 'new' }));
          fs.renameSync(project, path.join(source.path, 'new'));
        }
      }
      return open(dir);
    });
  }
}
