import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { API_ENV, type ApiEnvironment } from '../shared/api-environment.ts';

const defaultEnv = process.env;

export function resolveTestLibraryLocksDir(env?: NodeJS.ProcessEnv): string | undefined {
  const mode = env && Object.hasOwn(env, 'OPENTV_TEST_MODE') ? env.OPENTV_TEST_MODE : defaultEnv.OPENTV_TEST_MODE;
  if (mode !== '1') return undefined;
  const hasExplicit = Boolean(env && Object.hasOwn(env, 'OPENTV_LIBRARY_LOCKS_DIR'));
  const rawDir = hasExplicit ? env?.OPENTV_LIBRARY_LOCKS_DIR : defaultEnv.OPENTV_LIBRARY_LOCKS_DIR;
  if (hasExplicit) return rawDir?.trim() || undefined;
  if (rawDir?.trim()) return rawDir.trim();
  const report = env && Object.hasOwn(env, 'OPENTV_BROWSER_REPORT')
    ? env.OPENTV_BROWSER_REPORT
    : defaultEnv.OPENTV_BROWSER_REPORT;
  return report?.trim() ? path.join(path.dirname(path.resolve(report.trim())), 'library-locks') : undefined;
}

/**
 * Reads `.env.local` then `.env` from `cwd` using the same parsing rules as the
 * sidecar bootstrap. Earlier files win and `process.env` is never mutated.
 */
export function readLocalEnvValues(cwd: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const filename of ['.env.local', '.env']) {
    const filePath = path.join(cwd, filename);
    if (!existsSync(filePath)) continue;
    try {
      const content = readFileSync(filePath, 'utf8');
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eq = line.indexOf('=');
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        let val = line.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (key && values[key] === undefined) {
          values[key] = val;
        }
      }
    } catch {
      /* ignore unreadable env file */
    }
  }
  return values;
}

export interface ResolveOpenTvConfigPathOptions {
  candidateHome?: string;
  apiEnv?: ApiEnvironment;
  env?: NodeJS.ProcessEnv;
  homedir?: string;
  appRoot?: string;
  cwd?: string;
}

/**
 * Returns the isolated home directory for candidate/test-channel desktop builds
 * so their separate OS Keychain service (`OpenTV Test Safe Storage`) never reads
 * or overwrites stable encrypted credentials in `~/.opentv/`.
 */
export function resolveIsolatedDesktopHome(
  desktopEnv: { candidate?: { home: string }; testChannel?: boolean } | undefined,
  homedir?: string,
  env: NodeJS.ProcessEnv = defaultEnv,
): string | undefined {
  if (desktopEnv?.candidate?.home) return desktopEnv.candidate.home;
  if (desktopEnv?.testChannel) {
    const home = homedir ?? (process.platform === 'win32' ? env.USERPROFILE : env.HOME)?.trim() ?? os.homedir();
    return path.join(home, '.opentv', 'desktop-candidate', 'prod');
  }
  return undefined;
}

export function resolveOpenTvConfigPath(options: ResolveOpenTvConfigPathOptions = {}): string {
  if (options.candidateHome) {
    return path.join(options.candidateHome, 'config.json');
  }
  const env = options.env ?? defaultEnv;
  let explicit = env.OPENTV_CONFIG_PATH;
  if (explicit === undefined && options.appRoot) {
    explicit = readLocalEnvValues(options.appRoot).OPENTV_CONFIG_PATH;
  }
  const trimmed = explicit?.trim();
  if (trimmed) {
    return path.resolve(options.cwd ?? options.appRoot ?? process.cwd(), trimmed);
  }
  const home = options.homedir ?? os.homedir();
  const dir = path.join(home, '.opentv');
  const apiEnv = options.apiEnv ?? API_ENV;
  return path.join(apiEnv === 'test' ? path.join(dir, 'test') : dir, 'config.json');
}
