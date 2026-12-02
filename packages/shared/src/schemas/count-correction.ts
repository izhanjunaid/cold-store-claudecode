import { z } from 'zod';

/** Why units are taken off a lot (docs/32 Stage 8). */
export const CountCorrectionReason = z.enum(['SHORTAGE', 'ROT', 'RECOUNT', 'UNCLAIMED']);
export type CountCorrectionReasonType = z.infer<typeof CountCorrectionReason>;

export const COUNT_CORRECTION_REASON_LABEL: Record<CountCorrectionReasonType, string> = {
  SHORTAGE: 'Found short',
  ROT: 'Rotted or spoiled',
  RECOUNT: 'Counted wrong at arrival',
  UNCLAIMED: 'Nobody collected it',
};

export const CreateCountCorrectionRequest = z
  .object({
    bags: z.number().int().positive(),
    reason: CountCorrectionReason,
    /** Who bears the loss. Recorded only: nothing is posted to the books for it. */
    borne_by: z.enum(['CLIENT', 'STORE']).default('CLIENT'),
    /** The day it was found; today when left out. */
    correction_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    note: z.string().trim().max(500).optional(),
    /** BILL: a draft bill for the rent the removed units owed to the correction date. WAIVE: none, with a reason. */
    rent: z.enum(['BILL', 'WAIVE']).default('BILL'),
    rent_waived_reason: z.string().trim().max(500).optional(),
  })
  .refine((b) => b.rent !== 'WAIVE' || (b.rent_waived_reason ?? '').length >= 3, {
    message: 'Say why the rent on these units is not billed',
    path: ['rent_waived_reason'],
  });
export type CreateCountCorrectionRequestType = z.infer<typeof CreateCountCorrectionRequest>;

export const UndoCountCorrectionRequest = z.object({
  reason: z.string().trim().min(3).max(500),
});
export type UndoCountCorrectionRequestType = z.infer<typeof UndoCountCorrectionRequest>;
