import type { AssetRef } from '@shared/types';
import { api, ApiError } from './client';
import { apiFetch } from './transport';

export async function readAsset(projectId: string, asset: AssetRef): Promise<Blob> {
  const response = await apiFetch(api.getAssetFileUrl(projectId, asset));
  if (!response.ok) throw new ApiError('Could not read media', response.status);
  return response.blob();
}
