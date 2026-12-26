import assert from 'node:assert/strict';
import { it } from 'node:test';
import { rendererPolicy } from '../server/renderer-policy.ts';

it('allows the desktop application only on DSH-managed embedded pages', () => {
  const env = { OPENTV_HOST: 'dsh', OPENTV_DSH_PORT: '56661' };
  const ancestors = (embed: boolean, config: NodeJS.ProcessEnv = env) =>
    rendererPolicy('', undefined, embed, undefined, config).split('frame-ancestors ')[1]?.split(';')[0];
  const local = 'http://127.0.0.1:56661 http://localhost:56661';
  assert.equal(ancestors(true), local + ' dsh-app://app');
  assert.equal(ancestors(true, { ...env, OPENTV_HOST: '' }), local);
  assert.equal(ancestors(true, { ...env, OPENTV_DESKTOP_APP: '1' }), local);
  assert.equal(ancestors(false), "'none'");
  assert.equal(ancestors(true, { ...env, OPENTV_DSH_PORT: 'bad' }), "'none'");
});

it('adds only the configured loopback ASR origin to connect-src', () => {
  const html = '<script data-otv-theme-boot>init()</script>';
  const base = rendererPolicy(html);
  const policy = (url: string) => rendererPolicy(html, undefined, false, url);
  for (const origin of ['ws://localhost:9090', 'ws://127.0.0.1:8082', 'ws://[::1]:8082']) {
    assert.equal(policy(origin + '/asr?lang=en'), base.replace(/connect-src [^;]+/, '$& ' + origin));
  }
  for (const url of [
    'ws://localhost.example:8082',
    'ws://127.0.0.1@outside.invalid',
    'ws://user@[::1]:8082',
    'wss://localhost:8082',
    'wss://[::1]:8082',
    'bad',
  ]) {
    assert.equal(policy(url), base);
  }
});

it('allows IPv6 loopback and HTTPS collector origins without credentials', () => {
  const html = '<script data-otv-theme-boot>init()</script>';
  const base = rendererPolicy(html);
  for (const origin of ['http://[::1]:4318', 'https://collector.example']) {
    assert.equal(rendererPolicy(html, origin + '/events'), base.replace(/connect-src [^;]+/, '$& ' + origin));
  }
  for (const url of ['http://evil.invalid/events', 'http://user@[::1]:4318/events', 'https://user@collector.example/events']) {
    assert.equal(rendererPolicy(html, url), base);
  }
});
