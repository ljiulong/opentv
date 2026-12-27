import type { AgentSession } from '../../shared/types.ts';

// The runtime writes under agent/, but portable projects (including pre-#12
// projects) use sessions/. Prefer a continued conversation over its original.
export const RUNTIME_SESSIONS = 'agent/sessions';
export const PORTABLE_SESSIONS = 'sessions';
export const SESSION_DIRECTORIES = [RUNTIME_SESSIONS, PORTABLE_SESSIONS] as const;

export function parseStoredSession(raw: string): AgentSession {
  const session = JSON.parse(raw) as AgentSession;
  // Older clients could persist numeric IDs. An empty ID is unscoped at
  // dispatch, so a stop for the string "123" cannot cancel the number 123.
  if (Array.isArray(session?.queuedMessages)) {
    for (const item of session.queuedMessages) {
      if (item && typeof item === 'object' && typeof item.requestId !== 'string') item.requestId = '';
    }
  }
  return session;
}
