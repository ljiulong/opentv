import { SKILL_SLUG_PATTERN, type SkillCategory, type SkillExecutionBoundary, type SkillMediaType } from './skill-catalog.ts';

export interface SkillDraft {
  id: string;
  title: string;
  description: string;
  instructions: string;
}

export type SkillImportInput = {
  sourceDir: string;
  id?: string;
  category?: SkillCategory;
  mediaType?: SkillMediaType;
  executionBoundary?: SkillExecutionBoundary;
  force?: boolean;
} | {
  draft: SkillDraft;
  category?: SkillCategory;
};

export const MAX_MOUNTED_SKILL_CHARS = 12_000;
export const MAX_SKILL_COMMAND_LENGTH = 36;

export function skillMarkdown(draft: SkillDraft): string {
  // JSON strings are valid YAML scalars, including colons, quotes and comment markers.
  return [
    '---',
    'name: ' + JSON.stringify(draft.id),
    'description: ' + JSON.stringify(draft.description),
    '---', '', '# ' + draft.title, '', draft.instructions, '',
  ].join('\n');
}

export function validSkillCommand(id: string): boolean {
  return SKILL_SLUG_PATTERN.test(id) && id.length <= MAX_SKILL_COMMAND_LENGTH && !id.includes('--') &&
    !/^(?:all|sync|import|install|con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(id);
}

function singleLine(value: string, max: number) {
  return Boolean(value.trim()) && value.length <= max && !/[\r\n\u2028\u2029]/.test(value);
}

export function isSkillDraft(value: unknown): value is SkillDraft {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const draft = value as Partial<SkillDraft>;
  if (Object.keys(draft).length !== 4 ||
      typeof draft.id !== 'string' || typeof draft.title !== 'string' ||
      typeof draft.description !== 'string' || typeof draft.instructions !== 'string') return false;
  return validSkillCommand(draft.id) && singleLine(draft.title, 120) && singleLine(draft.description, 180) &&
    Boolean(draft.instructions.trim()) && !Object.values(draft).some(text => text.includes('\0')) &&
    draft.instructions.length <= MAX_MOUNTED_SKILL_CHARS &&
    skillMarkdown(draft as SkillDraft).length <= MAX_MOUNTED_SKILL_CHARS;
}
