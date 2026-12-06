import { z } from 'zod';

export const MAX_HISTORY_DAYS = 365;
export const DEFAULT_HISTORY_DAYS = 180;

const StartSyncBodyObject = z
  .object({
    historyDays: z.number().int().min(1).max(MAX_HISTORY_DAYS).default(DEFAULT_HISTORY_DAYS),
  })
  .strict();

/** The body is optional: Fastify passes `null` when none is sent, which means "all defaults". */
export const StartSyncBodySchema = z.preprocess((value) => value ?? {}, StartSyncBodyObject);
export type StartSyncBody = z.input<typeof StartSyncBodyObject>;

export const SyncIdParamsSchema = z.object({ id: z.uuid() });

export const SyncRunSchema = z.object({
  id: z.uuid(),
  repo: z.string(),
  mode: z.enum(['backfill', 'incremental']),
  status: z.enum(['running', 'succeeded', 'failed']),
  stage: z.string().nullable(),
  historyFloor: z.string(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  stats: z.record(z.string(), z.number()).nullable(),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
});
export type SyncRunResponse = z.infer<typeof SyncRunSchema>;
