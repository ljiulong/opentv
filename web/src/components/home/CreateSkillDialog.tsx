import { useState, type FormEvent } from 'react';
import { Button } from 'open-design-ui/button';
import RiAddLine from 'open-design-ui/icons/add-line';
import {
  isSkillDraft, MAX_MOUNTED_SKILL_CHARS, MAX_SKILL_COMMAND_LENGTH,
  skillMarkdown, validSkillCommand, type SkillDraft,
} from '@shared/skill-authoring';
import { isSkillCategory, type SkillCategory, type SkillRecord } from '@shared/skill-catalog';
import { ApiError } from '../../api/job-poll';
import { PortalContainer } from '../../productRoot';
import { useI18n } from '../../store/useI18n';
import { useSkillsStore } from '../../store/useSkillsStore';
import { LazyStyle } from '../common/LazyStyle';
import { SelectDropdown, type SelectDropdownOption } from '../common/SelectDropdown';
import css from './create-skill.css?inline';

const blank: SkillDraft = { title: '', id: '', description: '', instructions: '' };

interface Props {
  categories: readonly SelectDropdownOption[];
  onCreated: (skill: SkillRecord) => void;
}

export function CreateSkillDialog({ categories, onCreated }: Props) {
  const copy = useI18n().skillAuthor;
  const save = useSkillsStore(s => s.importCustomSkill);
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  const [fields, setFields] = useState(blank);
  const [category, setCategory] = useState<SkillCategory>('workflow-ops');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<'conflict' | 'failed'>();
  const draft = {
    ...fields, title: fields.title.trim(), description: fields.description.trim(), id: fields.id.trim(),
  };
  const chars = skillMarkdown(draft).length;
  const invalid = Boolean(draft.id) && !validSkillCommand(draft.id);
  const tooLong = chars > MAX_MOUNTED_SKILL_CHARS;
  const change = (field: keyof SkillDraft, value: string) => {
    setFields(f => ({ ...f, [field]: value }));
    setError(undefined);
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !isSkillDraft(draft)) return;
    setSaving(true);
    try {
      const created = await save({ draft, category });
      if (!created) return;
      dialog?.close();
      setFields(blank);
      setCategory('workflow-ops');
      setError(undefined);
      onCreated(created);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 409 ? 'conflict' : 'failed');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <LazyStyle id="otv-create-skill" css={css} />
      <Button type="button" variant="primary" size="md" data-testid="skill-create-btn"
        icon={<RiAddLine size={15} aria-hidden="true" />} onClick={() => dialog?.showModal()}>
        {copy.create}
      </Button>
      <dialog ref={setDialog} className="otv-skills-dialog otv-create-skill" aria-labelledby="skill-create-title"
        onCancel={event => { if (saving) event.preventDefault(); }}>
        <form className="otv-create-skill-form" onSubmit={submit}>
          <div className="otv-skills-import-body">
            <header>
              <h2 className="otv-skills-import-title" id="skill-create-title">{copy.create}</h2>
              <p className="otv-create-skill-hint">{copy.intro}</p>
            </header>
            <div className="otv-create-skill-row">
              <label className="otv-skills-field">
                <span className="otv-skills-field-label">{copy.title}</span>
                <input className="otv-input" name="title" required maxLength={120} disabled={saving}
                  placeholder={copy.example} value={fields.title} onChange={e => change('title', e.target.value)} />
              </label>
              <div className="otv-skills-field">
                <span className="otv-skills-field-label">{copy.category}</span>
                <PortalContainer value={dialog ?? undefined}>
                  <SelectDropdown ariaLabel={copy.category} options={categories} value={category} disabled={saving}
                    testId="skill-create-category" onValueChange={value => { if (isSkillCategory(value)) setCategory(value); }} />
                </PortalContainer>
              </div>
            </div>
            <label className="otv-skills-field">
              <span className="otv-skills-field-label">{copy.command}</span>
              <span className="otv-input otv-create-skill-command">
                <span aria-hidden="true">/</span>
                <input value={fields.id} name="id" required spellCheck={false} disabled={saving} autoCapitalize="none"
                  maxLength={MAX_SKILL_COMMAND_LENGTH} placeholder="my-shot-list" aria-describedby="skill-command-hint"
                  aria-invalid={invalid || error === 'conflict'} onChange={e => change('id', e.target.value)} />
              </span>
              <span id="skill-command-hint" className="otv-create-skill-hint">{invalid ? copy.invalid : copy.commandHint}</span>
            </label>
            <label className="otv-skills-field">
              <span className="otv-skills-field-label">{copy.description}</span>
              <input className="otv-input" name="description" required maxLength={180} disabled={saving}
                placeholder={copy.exampleDescription} value={fields.description} onChange={e => change('description', e.target.value)} />
            </label>
            <label className="otv-skills-field">
              <span className="otv-skills-field-label">{copy.instructions}</span>
              <textarea className="otv-textarea" name="instructions" required rows={5} placeholder={copy.sample}
                value={fields.instructions} disabled={saving} aria-invalid={tooLong}
                onChange={e => change('instructions', e.target.value)} />
            </label>
          </div>
          <div className="otv-skills-import-footer">
            <span className="otv-create-skill-hint">SKILL.md · {chars} / {MAX_MOUNTED_SKILL_CHARS}</span>
            <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => dialog?.close()}>
              {copy.cancel}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={!isSkillDraft(draft) || saving} loading={saving}>
              {copy.save}
            </Button>
            {(tooLong || error) && <div role="alert">{tooLong ? copy.tooLong : error && copy[error]}</div>}
          </div>
        </form>
      </dialog>
    </>
  );
}
