import * as z from "zod/mini";

export const PATHS = {
  push: "/v1/sync/push",
  pull: "/v1/sync/pull",
  search: "/v1/sync/search",
  report: "/v1/sync/report",
} as const;

// D1 on the free plan allows 50 queries per request; a push costs 1 auth query + up to 2 writes per event.
export const MAX_PUSH_EVENTS = 20;
// D1 caps a row at 2 MB; keep payloads well under it.
export const MAX_EVENT_PAYLOAD_BYTES = 1_500_000;
export const MAX_PULL_EVENTS = 100;

export const projectIdSchema = z.string().check(z.regex(/^[\w.-]{1,100}$/, "project id: 1-100 chars of [A-Za-z0-9_.-]"));

export const memoryPayloadSchema = z.object({
  key: z.string().check(z.minLength(1), z.maxLength(200)),
  content: z.string().check(z.maxLength(100_000)),
  tags: z._default(z.array(z.string().check(z.maxLength(50))).check(z.maxLength(20)), []),
  updated_at: z.int().check(z.nonnegative()),
});

export const chunksPayloadSchema = z.object({
  source_id: z.string().check(z.regex(/^[\w-]{1,64}$/)),
  label: z.string().check(z.maxLength(500)),
  kind: z.optional(z.string().check(z.maxLength(50))),
  chunks: z.array(z.object({ heading: z.string(), content: z.string() })),
});

export type MemoryPayload = z.infer<typeof memoryPayloadSchema>;
export type ChunksPayload = z.infer<typeof chunksPayloadSchema>;

export const syncEventSchema = z.object({
  id: z.string().check(z.minLength(1), z.maxLength(100)),
  entity_type: z.enum(["memory", "chunks"]),
  payload: z.unknown(),
  created_at: z.int().check(z.nonnegative()),
});

export type SyncEvent = z.infer<typeof syncEventSchema>;
export type EntityType = SyncEvent["entity_type"];

export function parsePayload(event: SyncEvent) {
  return event.entity_type === "memory"
    ? memoryPayloadSchema.safeParse(event.payload)
    : chunksPayloadSchema.safeParse(event.payload);
}

/** `project_id` is optional everywhere: the API key decides the project; a mismatching id is rejected with 403. */
export const pushRequestSchema = z.object({
  project_id: z.optional(projectIdSchema),
  events: z.array(syncEventSchema).check(z.minLength(1), z.maxLength(MAX_PUSH_EVENTS)),
});

export const pushResponseSchema = z.object({ accepted: z.number() });

export const pullResponseSchema = z.object({
  events: z.array(syncEventSchema),
  /** Opaque; send it back as `since` on the next pull. */
  cursor: z.string(),
  has_more: z._default(z.boolean(), false),
});

export const searchRequestSchema = z.object({
  project_id: z.optional(projectIdSchema),
  query: z.string().check(z.minLength(1), z.maxLength(500)),
  limit: z._default(z.int().check(z.minimum(1), z.maximum(50)), 10),
});

export const searchResponseSchema = z.object({
  results: z.array(
    z.object({ key: z.string(), content: z.string(), tags: z.array(z.string()), score: z.number() }),
  ),
});

export type PullResponse = z.infer<typeof pullResponseSchema>;
export type SearchResult = z.infer<typeof searchResponseSchema>["results"][number];

export const errorResponseSchema = z.object({ error: z.string() });

// Usage and session reports are kept apart from the event log: they are per user and never pulled by other machines.
export const MAX_REPORT_DAYS = 31;
export const MAX_REPORT_SESSIONS = 20;
export const MAX_SESSION_DIGEST_BYTES = 4096;

const count = z.int().check(z.nonnegative());

/** One machine's totals for one UTC day; the server keeps the latest report per (user, machine, day). */
export const usageDaySchema = z.object({
  day: z.string().check(z.regex(/^\d{4}-\d{2}-\d{2}$/)),
  output_raw: count,
  output_sent: count,
  sdk_read: count,
  sdk_printed: count,
  calls: count,
});

export const sessionReportSchema = z.object({
  id: z.string().check(z.minLength(1), z.maxLength(200)),
  agent: z.string().check(z.maxLength(50)),
  started_at: count,
  ended_at: count,
  events: count,
  digest: z.string().check(z.maxLength(MAX_SESSION_DIGEST_BYTES)),
});

export const reportRequestSchema = z.object({
  project_id: z.optional(projectIdSchema),
  machine_id: z.string().check(z.regex(/^[\w-]{1,100}$/)),
  usage: z._default(z.array(usageDaySchema).check(z.maxLength(MAX_REPORT_DAYS)), []),
  sessions: z._default(z.array(sessionReportSchema).check(z.maxLength(MAX_REPORT_SESSIONS)), []),
});

export type UsageDay = z.infer<typeof usageDaySchema>;
export type SessionReport = z.infer<typeof sessionReportSchema>;
/** What a client sends (defaults optional) and what the server sees after parsing. */
export type ReportRequest = z.input<typeof reportRequestSchema>;
export type ReportData = z.infer<typeof reportRequestSchema>;
