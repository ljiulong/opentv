import { isSkillDraft, type SkillImportInput } from '../../shared/skill-authoring.ts';
import { isSkillCategory, isSkillExecutionBoundary, isSkillMediaType, SKILL_SLUG_PATTERN } from '../../shared/skill-catalog.ts';
import { SkillStoreError } from './error.ts';

export function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 60);
  if (!cleaned || !SKILL_SLUG_PATTERN.test(cleaned)) {
    throw new SkillStoreError(
      'SKILL_ID_INVALID',
      `Invalid skill slug "${raw}". Use 3–64 lowercase letters, digits, and hyphens.`,
      400,
    );
  }
  return cleaned;
}

export function validateSkillImport(input: SkillImportInput) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new SkillStoreError('SKILL_IMPORT_INVALID', 'A local skill draft or folder is required.');
  }
  if (input.category !== undefined && !isSkillCategory(input.category)) {
    throw new SkillStoreError('SKILL_IMPORT_INVALID', 'Unsupported skill category.');
  }
  if ('draft' in input) {
    if (Object.keys(input).some(key => key !== 'draft' && key !== 'category') || !isSkillDraft(input.draft)) {
      throw new SkillStoreError('SKILL_IMPORT_INVALID', 'Invalid skill draft. Check the command, title, description and instructions.');
    }
    return;
  }
  if (!input.sourceDir || typeof input.sourceDir !== 'string') {
    throw new SkillStoreError('SKILL_IMPORT_INVALID', 'sourceDir is required');
  }
  if ((input.id !== undefined && typeof input.id !== 'string') ||
      (input.force !== undefined && typeof input.force !== 'boolean')) {
    throw new SkillStoreError('SKILL_IMPORT_INVALID', 'Invalid id or force option.');
  }
  if (input.mediaType !== undefined && !isSkillMediaType(input.mediaType)) {
    throw new SkillStoreError('SKILL_IMPORT_INVALID', `Unsupported skill mediaType: ${String(input.mediaType)}`, 400);
  }
  if (input.executionBoundary !== undefined && !isSkillExecutionBoundary(input.executionBoundary)) {
    throw new SkillStoreError(
      'SKILL_IMPORT_INVALID',
      `Unsupported skill executionBoundary: ${String(input.executionBoundary)}`,
      400,
    );
  }
}
