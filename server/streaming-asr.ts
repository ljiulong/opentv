import { once } from 'node:events';
import type { Server } from 'node:http';
import { createAdaptorServer, upgradeWebSocket } from '@hono/node-server';
import type { Context, Hono } from 'hono';
import { WebSocket, WebSocketServer } from 'ws';
import { streamingAsrPath } from '../shared/streaming-asr.ts';
import { peerSocket, trustedSource } from './request-guard.ts';

const maxPayload = 1024 * 1024;

// A loopback IPv6 literal is not a valid CSP host source. Keep connect-src
// unchanged and bridge only this configured endpoint, behind Studio's guards.
export function createStreamingServer(app: Hono, endpoint: string) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload, perMessageDeflate: false });
  const server = createAdaptorServer({ fetch: app.fetch, websocket: { server: sockets } }) as Server;

  function mountStream(isLocalStudio: (c: Context) => boolean, lifetime: () => AbortSignal) {
    app.get(streamingAsrPath, async (c, next) => {
      const url = new URL(c.req.url);
      const origin = c.req.header('origin');
      if (c.req.method !== 'GET' || c.req.header('upgrade')?.toLowerCase() !== 'websocket' ||
          url.search || !isLocalStudio(c) || origin !== url.origin ||
          !trustedSource(c.req.raw, peerSocket(c), false)) return c.body(null, 403);

      const signal = AbortSignal.any([lifetime(), c.req.raw.signal]);
      // Never forward the Studio API token, cookies, protocol or client URL.
      const upstream = new WebSocket(endpoint, {
        origin, agent: false, followRedirects: false, handshakeTimeout: 1400, perMessageDeflate: false, maxPayload,
      });
      let browser: WebSocket | undefined;
      const stop = () => {
        signal.removeEventListener('abort', stop);
        if (upstream.readyState < WebSocket.CLOSING) upstream.terminate();
        if (browser && browser.readyState < WebSocket.CLOSING) browser.terminate();
      };
      signal.addEventListener('abort', stop, { once: true });
      upstream.on('error', stop);
      upstream.on('close', stop);

      // The renderer requests microphone access on open. Do not accept the
      // browser handshake until the configured recognizer has really opened.
      try {
        await once(upstream, 'open', { signal });
        upstream.pause();
      } catch {
        stop();
        return c.body(null, 502);
      }
      // Cover an interrupted or malformed handshake after upstream connected.
      const timeout = setTimeout(stop, 1800);
      timeout.unref();
      return upgradeWebSocket(() => ({
        onOpen(_, client) {
          clearTimeout(timeout);
          browser = client.raw as WebSocket;
          if (signal.aborted || upstream.readyState !== WebSocket.OPEN) return stop();
          upstream.on('message', (data, binary) => {
            if (!browser || browser.readyState !== WebSocket.OPEN || browser.bufferedAmount > maxPayload) return stop();
            browser.send(data, { binary });
          });
          upstream.resume();
        },
        onMessage(event) {
          if (upstream.readyState !== WebSocket.OPEN || upstream.bufferedAmount > maxPayload) return stop();
          upstream.send(event.data);
        },
        onError: stop,
        onClose() {
          // A normal stop should release the recognizer's session cleanly.
          if (upstream.readyState === WebSocket.OPEN) upstream.close(1000);
          else stop();
        },
      }))(c, next);
    });
  }

  return { server, mountStream };
}
