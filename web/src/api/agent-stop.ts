import type { AgentSession } from '@shared/types';
import { apiRequest } from './client';

export function stopAgentTurnByRequest(
  projectId: string,
  sessionId: string,
  requestId: string,
): Promise<{ session: AgentSession | null; stopped: boolean }> {
  return apiRequest<{ session: AgentSession | null; stopped: boolean }>(
    `/projects/${encodeURIComponent(projectId)}/agent/sessions/${encodeURIComponent(sessionId)}/stop`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId }),
    },
  );
}
