import * as z from "zod/mini";

export const PATHS = {
  push: "/v1/sync/push",
  pull: "/v1/sync/pull",
  search: "/v1/sync/search",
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
