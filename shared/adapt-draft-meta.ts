import type { AdaptDraft } from './remake-types.ts';

export function hasImageSyncMetaFields(draft?: AdaptDraft): boolean {
  if (!draft) return false;
  return draft.imageChoiceUpdatedAt !== undefined || draft.imageChoicePendingSync !== undefined;
}

export function hasLegacyImageMetaFields(draft?: AdaptDraft): boolean {
  if (!draft) return false;
  return draft.imageProviderId !== undefined || draft.imageModel !== undefined ||
    draft.characters.some((c) => c.portraitProviderId !== undefined || c.portraitModel !== undefined);
}

export function hasImageMetaFields(draft?: AdaptDraft): boolean {
  return hasImageSyncMetaFields(draft) || hasLegacyImageMetaFields(draft);
}

export function stripImageSyncMetaFields(draft: AdaptDraft): AdaptDraft {
  const { imageChoiceUpdatedAt: _updatedAt, imageChoicePendingSync: _pendingSync, ...rest } = draft;
  return rest;
}

export function stripImageMetaFields(draft: AdaptDraft): AdaptDraft {
  const {
    imageProviderId: _provider,
    imageModel: _model,
    imageChoiceUpdatedAt: _updatedAt,
    imageChoicePendingSync: _pendingSync,
    ...rest
  } = draft;
  return {
    ...rest,
    characters: draft.characters.map(({ portraitProviderId: _cp, portraitModel: _cm, ...c }) => c),
  };
}

export type LegacyDraftSendMode = 'full' | 'without-sync-meta' | 'without-image-meta';

export async function withLegacyDraftFallback<T>(
  draft: AdaptDraft | undefined,
  isStrictError: (err: unknown) => boolean,
  send: (mode: LegacyDraftSendMode) => Promise<T>,
  hasTopLevelImageMeta = false,
): Promise<T> {
  try {
    return await send('full');
  } catch (err) {
    if (!isStrictError(err)) throw err;
    let lastErr: unknown = err;
    if (hasImageSyncMetaFields(draft)) {
      try {
        return await send('without-sync-meta');
      } catch (syncErr) {
        if (!isStrictError(syncErr)) throw syncErr;
        lastErr = syncErr;
      }
    }
    if (!hasTopLevelImageMeta && !hasLegacyImageMetaFields(draft)) throw lastErr;
    return send('without-image-meta');
  }
}
