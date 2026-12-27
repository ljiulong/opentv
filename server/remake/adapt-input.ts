import * as z from 'zod';

export const label = z.string().trim().max(256);
export const model = label.regex(/^[\w.:-][\w./:@-]*$/).optional();
export const draftImageChoice = z.object({
  imageProviderId: label.optional(),
  imageModel: model,
  imageChoiceUpdatedAt: z.number().int().positive().optional(),
});
