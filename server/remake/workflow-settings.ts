import { readProduction } from '../../shared/adapt-production.ts';
import type { AdaptDraft, AdaptWorkflowResult } from '../../shared/remake-types.ts';
import type { ProjectStore } from '../projects/store.ts';
import { draftImageChoice } from './adapt-input.ts';

export function draftForDuplicate(draft: AdaptDraft, workflow: AdaptWorkflowResult | null): AdaptDraft {
  const { imageChoicePendingSync, ...copy } = draft;
  // As on reopen, an undated pending choice may be newer than the canvas.
  if (draft.imageModel && imageChoicePendingSync && draft.imageChoiceUpdatedAt === undefined) return copy;
  // Step 3 saves the canvas before the draft. Custom canvas model IDs can fail draft validation.
  const choice = draftImageChoice.safeParse(workflow).data;
  if (choice?.imageModel && choice.imageChoiceUpdatedAt !== undefined &&
      choice.imageChoiceUpdatedAt > (draft.imageChoiceUpdatedAt ?? 0)) {
    copy.imageModel = choice.imageModel;
    copy.imageProviderId = choice.imageProviderId;
    copy.imageChoiceUpdatedAt = choice.imageChoiceUpdatedAt;
  }
  return copy;
}

export async function workflowWithCanvasSettings(store: ProjectStore, workflow: AdaptWorkflowResult | null) {
  if (!workflow?.projectId || !workflow.canvasId) return workflow;
  // fail-open: return stored workflow metadata if the canvas file is unavailable.
  const canvas = await store.getCanvas(workflow.projectId, workflow.canvasId).catch(() => null);
  const saved = canvas && readProduction(canvas.nodes);
  if (!saved?.imageModel) return workflow;
  return {
    ...workflow, ...saved,
    // A model with no explicit provider must not inherit the previous provider.
    imageProviderId: saved.imageProviderId,
    videoModel: saved.videoModel || workflow.videoModel,
    audioModel: saved.audioModel || workflow.audioModel,
    audioSyncMode: saved.audioSyncMode ?? workflow.audioSyncMode,
    burnSubtitles: saved.burnSubtitles ?? workflow.burnSubtitles,
  };
}
