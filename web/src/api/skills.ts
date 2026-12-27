import type {
  SkillCatalogSourceInfo,
  SkillCategory,
  SkillCategoryMeta,
  SkillDetail,
  SkillExecutionBoundary,
  SkillFileManifestEntry,
  SkillInstallTargetInfo,
  SkillMediaType,
  SkillOrigin,
  SkillRecord,
} from '@shared/skill-catalog';
import type { SkillImportInput } from '@shared/skill-authoring';
import { apiRequest } from './client';
import { apiUrl } from './transport';

export interface SkillCatalogResponse {
  skills: SkillRecord[];
  categories: SkillCategoryMeta[];
  source: SkillCatalogSourceInfo;
  hosts: SkillInstallTargetInfo[];
}

export function resolveSkillAssetUrl(rawUrl?: string): string | undefined {
  if (!rawUrl) return undefined;
  if (rawUrl.startsWith('/api/')) return apiUrl(rawUrl);
  return rawUrl;
}

export async function listSkills(filter?: {
  q?: string;
  category?: SkillCategory;
  mediaType?: SkillMediaType;
  boundary?: SkillExecutionBoundary;
  origin?: SkillOrigin;
  enabledOnly?: boolean;
  refresh?: boolean;
}): Promise<SkillCatalogResponse> {
  const params = new URLSearchParams();
  if (filter?.q) params.set('q', filter.q);
  if (filter?.category) params.set('category', filter.category);
  if (filter?.mediaType) params.set('mediaType', filter.mediaType);
  if (filter?.boundary) params.set('boundary', filter.boundary);
  if (filter?.origin) params.set('origin', filter.origin);
  if (filter?.enabledOnly) params.set('enabledOnly', 'true');
  if (filter?.refresh) params.set('refresh', 'true');
  const qs = params.toString();
  return apiRequest(`/skills${qs ? `?${qs}` : ''}`);
}

export async function syncSkillsCatalog(): Promise<SkillCatalogResponse> {
  return apiRequest('/skills/sync', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function getSkillDetail(id: string, file?: string): Promise<SkillDetail> {
  const qs = file ? `?file=${encodeURIComponent(file)}` : '';
  const data = await apiRequest<{ skill: SkillDetail }>(
    `/skills/${encodeURIComponent(id)}${qs}`,
  );
  return data.skill;
}

export async function getSkillFile(
  id: string,
  relPath: string,
): Promise<{ file: SkillFileManifestEntry; isBinary: boolean; content: string }> {
  return apiRequest(
    `/skills/${encodeURIComponent(id)}/files?path=${encodeURIComponent(relPath)}`,
  );
}

export async function setSkillEnabled(id: string, enabled: boolean): Promise<SkillRecord> {
  const data = await apiRequest<{ skill: SkillRecord }>(
    `/skills/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    },
  );
  return data.skill;
}

export async function installSkillToHost(
  id: string,
  host = 'agents',
  force = false,
): Promise<{ ok: true; host: string; skillsDirectory: string; backupDirectory?: string; installedSkills: string[] }> {
  return apiRequest(`/skills/${encodeURIComponent(id)}/install`, {
    method: 'POST',
    body: JSON.stringify({ host, force }),
  });
}

export async function installAllSkillsToHost(
  host = 'agents',
  force = false,
  skillIds?: string[],
): Promise<{ ok: true; host: string; skillsDirectory: string; installedSkills: string[] }> {
  return apiRequest('/skills/install', {
    method: 'POST',
    body: JSON.stringify({ host, force, ...(skillIds ? { skillIds } : {}) }),
  });
}

export async function importSkill(input: SkillImportInput): Promise<SkillRecord> {
  const data = await apiRequest<{ skill: SkillRecord }>('/skills/import', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return data.skill;
}

export async function deleteSkill(id: string): Promise<void> {
  await apiRequest(`/skills/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export function skillImageUrl(id: string, file: string) {
  return apiUrl(`/skills/${encodeURIComponent(id)}/asset?path=${encodeURIComponent(file)}`);
}
