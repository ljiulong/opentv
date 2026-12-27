import { standaloneApiPrefix } from './api-prefix.ts';

export const streamingAsrPath = standaloneApiPrefix + '/voice-companion/streaming-asr';

// Browser CSP host sources cannot express an IPv6 literal. Only the IPv6
// loopback recognizer uses a same-origin WebSocket on the local Studio.
export function isIpv6Asr(value: string): boolean {
  const url = URL.parse(value);
  return url?.protocol === 'ws:' && url.hostname === '[::1]' && !url.username && !url.password && !url.hash;
}
