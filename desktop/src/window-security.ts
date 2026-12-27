import type { BrowserWindow, Session } from 'electron';
import { streamingAsrPath } from '../../shared/streaming-asr.ts';
import { isAllowedWebExternalUrl } from '../../shared/web-external-url.ts';

export function isUiUrl(raw: string, uiUrl: string | null | undefined) {
  if (!uiUrl) return false;
  try {
    const url = new URL(raw);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password &&
      url.origin === new URL(uiUrl).origin;
  } catch {
    return false;
  }
}

export function mainFrameGuard(current: () => BrowserWindow | null, origin: () => string | null) {
  const fromMain = ({ sender, senderFrame: frame }: Pick<Electron.IpcMainInvokeEvent, 'sender' | 'senderFrame'>) => {
    const win = current();
    return win && !win.isDestroyed() && sender === win.webContents && frame &&
      frame === win.webContents.mainFrame && isUiUrl(frame.url, origin()) ? win : undefined;
  };
  // Capture the original frame before asynchronous work or native confirmation dialogs.
  const recheck = (win: BrowserWindow) => {
    const sender = win.webContents;
    const senderFrame = sender.mainFrame;
    return () => fromMain({ sender, senderFrame }) === win;
  };
  return { fromMain, recheck };
}

export function allowPopupTarget(raw: string, origin: string) {
  if (!isAllowedWebExternalUrl(raw)) return false;
  const url = new URL(raw);
  if (url.username || url.password) return false;
  if (isUiUrl(raw, origin)) return url.pathname.startsWith('/api/');
  return true; // Only the system browser handles validated external web links.
}

// Recovery can replace the server on a different port. Never retain an old origin.
export function guardNavigation(win: BrowserWindow, currentUrl: () => string | undefined) {
  const guard = (event: { url: string; preventDefault(): void }) => {
    if (!isUiUrl(event.url, currentUrl())) event.preventDefault();
  };
  win.webContents.on('will-navigate', guard);
  win.webContents.on('will-redirect', guard);
}

export function sidecarHeaders(headers: Record<string, string>, url: string, origin: string | null, token?: string) {
  // Chromium can carry custom headers across redirects.
  for (const key of Object.keys(headers)) if (key.toLowerCase() === 'x-opentv-token') delete headers[key];
  const ui = origin && URL.parse(origin);
  const stream = ui && ui.protocol === 'http:' && url === 'ws://' + ui.host + streamingAsrPath;
  if (token && (stream || (isUiUrl(url, origin) && new URL(url).pathname.startsWith('/api/')))) {
    headers['X-OpenTV-Token'] = token;
  }
  return headers;
}

export interface SecureWindowMediaOptions {
  apiToken?: () => string | undefined;
  enabled?: () => boolean;
  onPermissionRequest?: (
    permission: 'media' | 'display-capture',
    callback: (granted: boolean) => void,
  ) => void;
  onDisplayMediaRequest?: (
    request: { frame?: { url?: string } | null },
    callback: (streams: { video?: unknown; audio?: unknown }) => void,
  ) => void;
}

// Microphone only: the voice companion never asks for a camera, and the app
// ships no camera usage description.
function isAudioOnly(details: { mediaType?: string; mediaTypes?: string[] }, request: boolean) {
  if (request) {
    const types = details.mediaTypes ?? [];
    return types.length > 0 && types.every(type => type === 'audio');
  }
  return details.mediaType !== 'video';
}

export function secureWindow(
  win: BrowserWindow,
  currentUrl: () => string | null,
  defaultSession: Session,
  openExternal: (url: string) => Promise<void>,
  mediaOptions?: SecureWindowMediaOptions,
) {
  const contents = win.webContents;
  const allowMedia = () => !!mediaOptions && mediaOptions.enabled?.() !== false;
  const isMediaPermission = (permission: string): permission is 'media' | 'display-capture' =>
    permission === 'media' || permission === 'display-capture';
  const permitted = (permission: string, details: { mediaType?: string; mediaTypes?: string[] }, request: boolean) =>
    permission === 'clipboard-sanitized-write' ||
    permission === 'fullscreen' ||
    (allowMedia() && permission === 'display-capture') ||
    (allowMedia() && permission === 'media' && isAudioOnly(details, request));
  // Display capture has no sender in its handler; accept only the trusted
  // window's own top-level frame, never a subframe, another window or a frame
  // that cannot be identified.
  const isTrustedMainFrame = (frame: unknown) => {
    const main = (contents as { mainFrame?: unknown }).mainFrame;
    if (!frame || !main || frame !== main) return false;
    const url = (frame as { url?: unknown }).url;
    return typeof url === 'string' && isUiUrl(url, currentUrl());
  };
  for (const session of new Set([defaultSession, contents.session])) {
    if (mediaOptions?.apiToken) session.webRequest.onBeforeSendHeaders((details, done) => {
      const token = details.webContentsId === contents.id ? mediaOptions.apiToken?.() : undefined;
      done({ requestHeaders: sidecarHeaders(details.requestHeaders, details.url, currentUrl(), token) });
    });
    session.setDevicePermissionHandler(() => false);
    session.setPermissionCheckHandler((sender, permission, requestingOrigin, details) =>
      sender === contents && details.isMainFrame && permitted(permission, details, false) &&
      isUiUrl(requestingOrigin, currentUrl()));
    session.setPermissionRequestHandler((sender, permission, callback, details) => {
      const allowed = sender === contents && permitted(permission, details as { mediaTypes?: string[] }, true) &&
        details.isMainFrame && isUiUrl(details.requestingUrl, currentUrl());
      if (allowed && mediaOptions?.onPermissionRequest && isMediaPermission(permission)) {
        mediaOptions.onPermissionRequest(permission, granted => callback(Boolean(granted && allowMedia())));
        return;
      }
      callback(allowed);
    });
    if (mediaOptions?.onDisplayMediaRequest) {
      const sesWithDisplay = session as Session & {
        setDisplayMediaRequestHandler?: (
          handler: (
            request: { frame?: { url?: string } | null },
            callback: (streams: { video?: unknown; audio?: unknown }) => void,
          ) => void,
        ) => void;
      };
      sesWithDisplay.setDisplayMediaRequestHandler?.((request, callback) => {
        if (!allowMedia() || !isTrustedMainFrame(request?.frame)) {
          callback({});
          return;
        }
        mediaOptions.onDisplayMediaRequest!(request, (streams) => {
          callback((allowMedia() ? streams : {}) as never);
        });
      });
    }
  }
  contents.on('will-attach-webview', event => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    const uiUrl = currentUrl();
    if (uiUrl && allowPopupTarget(url, uiUrl)) {
      if (isUiUrl(url, uiUrl) && mediaOptions?.apiToken) {
        const token = mediaOptions.apiToken();
        if (token) contents.downloadURL(url, { headers: { 'X-OpenTV-Token': token } });
      } else void openExternal(url).catch(() => undefined);
    }
    return { action: 'deny' };
  });
}
