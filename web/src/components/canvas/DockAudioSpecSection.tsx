import React from 'react';
import { Button } from 'open-design-ui/button';
import { cn } from 'open-design-ui/cn';
import type { NormalizedAudioMode } from '@shared/node-validation';
import type { CanvasNode, CanvasNodeData, ModelDescriptor } from '@shared/types';
import { useI18n } from '@/store/useI18n';
import type { AppState } from '@/store/useAppStore';

export function hasActiveCanvasAgentTurn(
  state: Pick<AppState, 'sessions' | 'agentTasks' | 'jobs'>,
  activeProjectId: string | null | undefined,
  activeCanvasId: string | null | undefined,
): boolean {
  if (!activeProjectId) return false;
  const projectSessions = state.sessions[activeProjectId];
  // Treat unhydrated session lists as active so mount-time auto-rebind never races an in-flight turn.
  if (projectSessions === undefined) return true;
  const hasRunningSession = projectSessions.some(
    (sess) =>
      !sess.textOnly &&
      (!sess.canvasId || !activeCanvasId || sess.canvasId === activeCanvasId) &&
      (sess.state === 'running' ||
        sess.state === 'waiting' ||
        Boolean(sess.turnActivity) ||
        Boolean(sess.queuedMessages?.length) ||
        sess.messages.some(
          (m) => m.streaming || m.status === 'streaming' || m.toolEvent?.status === 'running',
        )),
  );
  if (hasRunningSession) return true;
  if (
    state.agentTasks.some(
      (t) => t.projectId === activeProjectId && (t.state === 'running' || t.state === 'waiting'),
    )
  ) {
    return true;
  }
  return state.jobs.some(
    (j) =>
      j.projectId === activeProjectId &&
      (j.kind === 'agent-message' || j.kind === 'agent-compact') &&
      (j.status === 'running' || j.status === 'queued' || j.status === 'waiting'),
  );
}

const MUSIC_DURATION_PRESETS = [15, 30, 60, 90, 120] as const;
const SFX_DURATION_PRESETS = [3, 5, 10, 15] as const;

export interface DockAudioSpecSectionProps {
  node: CanvasNode;
  audioMode: NormalizedAudioMode;
  supportsTtsVoice: boolean;
  effectiveModel?: ModelDescriptor;
  speechPicker?: React.ReactNode;
  onUpdateNode: (patch: Partial<CanvasNodeData>, persist?: boolean, recordHistory?: boolean) => void;
}

export const DockAudioSpecSection: React.FC<DockAudioSpecSectionProps> = ({
  node,
  audioMode,
  supportsTtsVoice,
  effectiveModel,
  speechPicker,
  onUpdateNode,
}) => {
  const { dockAudio: copy } = useI18n();
  const currentTrackKind =
    node.data.audioTrackKind ??
    (audioMode === 'text-to-music' ? 'bgm' : audioMode === 'text-to-sfx' ? 'sfx' : 'voiceover');
  const modelDurations = effectiveModel?.capabilities?.durations;
  const musicDurations = modelDurations?.length ? modelDurations : MUSIC_DURATION_PRESETS;
  const sfxDurations = modelDurations?.length ? modelDurations : SFX_DURATION_PRESETS;
  const activeMusicDuration = node.data.durationSec ?? effectiveModel?.capabilities?.defaultDuration ?? 30;
  const activeSfxDuration = node.data.durationSec ?? effectiveModel?.capabilities?.defaultDuration ?? 5;

  const trackRoles = [
    { id: 'voiceover', label: copy.trackVoiceover },
    { id: 'bgm', label: copy.trackBgm },
    { id: 'sfx', label: copy.trackSfx },
  ] as const;

  return (
    <>
      {supportsTtsVoice ? (
        speechPicker
      ) : audioMode === 'text-to-music' ? (
        <div>
          <div className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)', marginBottom: 'var(--od-space-4)' }}>
            {copy.musicDuration}
          </div>
          <div style={{ display: 'flex', gap: 'var(--od-space-4)', flexWrap: 'wrap' }}>
            {musicDurations.map((sec) => (
              <Button
                key={sec}
                type="button"
                variant="plain"
                data-testid={`dock-music-duration-${sec}`}
                aria-pressed={activeMusicDuration === sec}
                className={cn('otv-chip', activeMusicDuration === sec && 'active')}
                onClick={() => onUpdateNode({ durationSec: sec })}
              >
                {sec}s
              </Button>
            ))}
          </div>
        </div>
      ) : (
        <div>
          <div className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)', marginBottom: 'var(--od-space-4)' }}>
            {copy.sfxDuration}
          </div>
          <div style={{ display: 'flex', gap: 'var(--od-space-4)', flexWrap: 'wrap' }}>
            {sfxDurations.map((sec) => (
              <Button
                key={sec}
                type="button"
                variant="plain"
                aria-pressed={activeSfxDuration === sec}
                className={cn('otv-chip', activeSfxDuration === sec && 'active')}
                onClick={() => onUpdateNode({ durationSec: sec })}
              >
                {sec}s
              </Button>
            ))}
          </div>
        </div>
      )}

      <div>
        <div className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)', marginBottom: 'var(--od-space-2)' }}>
          {copy.trackRoleTitle}
        </div>
        <div className="otv-muted" style={{ fontSize: 'var(--od-text-xs)', marginBottom: 'var(--od-space-6)' }}>
          {copy.trackRoleHint}
        </div>
        <div style={{ display: 'flex', gap: 'var(--od-space-4)', flexWrap: 'wrap' }}>
          {trackRoles.map((tk) => (
            <Button
              key={tk.id}
              type="button"
              variant="plain"
              aria-pressed={currentTrackKind === tk.id}
              className={cn('otv-chip', currentTrackKind === tk.id && 'active')}
              onClick={() => onUpdateNode({ audioTrackKind: tk.id })}
            >
              {tk.label}
            </Button>
          ))}
        </div>
      </div>
    </>
  );
};
