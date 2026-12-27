import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Run = {
  id: string;
  time: number;
  durationMs: number;
  files: string[];
  recovered: string[];
  persistent: string[];
};

export function rollup(history: Run[], current: Run) {
  const cutoff = current.time - 14 * 86_400_000;
  const runs = [...history.filter(run => run.time >= cutoff && run.id !== current.id).slice(-99), current];
  const seconds = (run: Run) => (run.durationMs / 1000).toFixed(1) + ' s';
  const rows = [
    '### Offline tests · last 14 days (up to 100 attempts)',
    '',
    'Elapsed time, oldest first (last 10): ' + runs.slice(-10).map(seconds).join(' → '),
    '',
  ];
  const files = new Set(runs.flatMap(run => [...run.recovered, ...run.persistent]));
  if (files.size) {
    rows.push('| Browser file | Recovered / executions | Rate | Failed retry |', '|---|---:|---:|---:|');
    for (const file of [...files].sort()) {
      const samples = runs.filter(run => run.files.includes(file));
      if (!samples.length) continue;
      const recovered = samples.filter(run => run.recovered.includes(file)).length;
      const failed = samples.filter(run => run.persistent.includes(file)).length;
      const safe = file.replace(/[`|<>\r\n]/g, '_');
      rows.push(`| \`${safe}\` | ${recovered}/${samples.length} | ${(100 * recovered / samples.length).toFixed(1)}% | ${failed} |`);
    }
  }
  rows.push('', `${runs.length} attempts · ${runs.reduce((n, run) => n + run.recovered.length, 0)} recovered retries`, '');
  return { runs, summary: rows.join('\n') };
}

if (import.meta.main) {
  const [dir, summaryFile, id, results] = process.argv.slice(2);
  const cache = join(dir, 'offline-history.json');
  const sample = join(dir, results, 'flaky-events.json');
  if (existsSync(sample)) {
    const history = existsSync(cache) ? JSON.parse(readFileSync(cache, 'utf8')) : [];
    const { runs, summary } = rollup(history, { ...JSON.parse(readFileSync(sample, 'utf8')), id });
    appendFileSync(summaryFile, summary);
    writeFileSync(cache, JSON.stringify(runs));
  }
}
