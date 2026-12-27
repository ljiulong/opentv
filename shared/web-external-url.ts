import { API_ENV, isProductionHost } from './api-environment.ts';

export function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function isAllowedWebExternalUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl || rawUrl.length > 8192 || hasControlChars(rawUrl)) {
    return false;
  }
  const parsed = URL.parse(rawUrl);
  if (!parsed || (API_ENV === 'test' && isProductionHost(parsed.hostname))) return false;
  return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:';
}
