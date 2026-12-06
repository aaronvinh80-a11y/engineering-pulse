import { z } from 'zod';

/** Bump when the model-facing output schema changes (PLAN.md §7.8). */
export const OUTPUT_SCHEMA_VERSION = '1';

// The API's structured-output mode guarantees this shape but not every constraint (string and
// number bounds are not enforced there), so `validate.ts` checks everything again.

const Evidence = z.object({
  factId: z.string(),
  /** The fact's value as the model read it; must equal the sheet's value. */
  claimedValue: z.number(),
});

export const InsightOutputSchema = z.object({
  status: z.enum(['ok', 'insufficient_data']),
  insufficientDataReason: z.string().nullable(),
  summary: z.string(),
  observations: z.array(
    z.object({
      text: z.string(),
      /** Direction of the first fact in `factIds`, between the previous and current period. */
      direction: z.enum(['increased', 'decreased', 'flat', 'not_applicable']),
      factIds: z.array(z.string()),
    }),
  ),
  hypotheses: z.array(
    z.object({
      statement: z.string(),
      supportingEvidence: z.array(Evidence),
      contradictingEvidence: z.array(Evidence),
      alternativeExplanations: z.array(z.string()),
      /** Evidence strength 0–1 from the rubric; the server derives the level and applies caps. */
      confidenceScore: z.number(),
      rationale: z.string(),
      howToVerify: z.string(),
    }),
  ),
  caveats: z.array(z.string()),
});
export type InsightOutput = z.infer<typeof InsightOutputSchema>;
