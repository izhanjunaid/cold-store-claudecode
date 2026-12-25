import { z } from 'zod';

// Help assistant contracts between the web panel and the box (docs/33). The box scrubs every
// string here before anything leaves for the relay.

export const AssistantTurn = z.object({
  role: z.enum(['user', 'assistant']),
  text: z.string().min(1).max(4000),
});
export type AssistantTurnType = z.infer<typeof AssistantTurn>;

export const AssistantAskRequest = z.object({
  /** The last 6 exchanges at most; the newest turn is the user's question. */
  history: z
    .array(AssistantTurn)
    .min(1)
    .max(12)
    .refine((h) => h[h.length - 1]?.role === 'user', { message: 'The last turn must be the question' }),
  page: z.object({
    path: z.string().max(300),
    title: z.string().max(300),
    error_code: z.string().max(80).optional(),
    error_message: z.string().max(1000).optional(),
  }),
  /** The screens this user can open, as the web's nav shows them. */
  screens: z.array(z.object({ label: z.string().max(80), href: z.string().max(200) })).max(80),
});
export type AssistantAskRequestType = z.infer<typeof AssistantAskRequest>;

export const AssistantAskResponse = z.object({
  answer: z.string(),
  insight_id: z.string().nullable(),
});
export type AssistantAskResponseType = z.infer<typeof AssistantAskResponse>;

export const AssistantFeedbackRequest = z.object({
  insight_id: z.string().min(1).max(64),
  helpful: z.boolean(),
});
export type AssistantFeedbackRequestType = z.infer<typeof AssistantFeedbackRequest>;

export const AssistantStatusResponse = z.object({
  enabled: z.boolean(),
  configured: z.boolean(),
});
export type AssistantStatusResponseType = z.infer<typeof AssistantStatusResponse>;
