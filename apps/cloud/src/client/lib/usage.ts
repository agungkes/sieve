// Usage reported by members' local sieve servers (GET /api/projects/:slug/usage).
export type UsageTotals = { output_raw: number; output_sent: number; sdk_read: number; sdk_printed: number; calls: number };
export type UsageDay = UsageTotals & { day: string };
export type UsageMember = UsageTotals & { user_id: string; name: string | null; machines: number; last_day: string };
export type Usage = { since: string; days: UsageDay[]; members: UsageMember[] };

const zero: UsageTotals = { output_raw: 0, output_sent: 0, sdk_read: 0, sdk_printed: 0, calls: 0 };

/** Every day from `since` through today (UTC), with zeros for days nobody reported. */
export function fillDays(usage: Usage, count: number): UsageDay[] {
  const byDay = new Map(usage.days.map((d) => [d.day, d]));
  const start = Date.parse(`${usage.since}T00:00:00Z`);
  return Array.from({ length: count }, (_, i) => {
    const day = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
    return byDay.get(day) ?? { ...zero, day };
  });
}

export const sum = (rows: UsageTotals[]): UsageTotals =>
  rows.reduce(
    (a, r) => ({
      output_raw: a.output_raw + r.output_raw,
      output_sent: a.output_sent + r.output_sent,
      sdk_read: a.sdk_read + r.sdk_read,
      sdk_printed: a.sdk_printed + r.sdk_printed,
      calls: a.calls + r.calls,
    }),
    zero,
  );

/** Bytes the output sieve kept out of context (large tool output indexed and summarized instead of returned). */
export const keptByOutput = (u: UsageTotals) => Math.max(0, u.output_raw - u.output_sent);
/** Bytes code mode kept out: what sdk calls read inside the sandbox minus what the script printed. */
export const keptByCode = (u: UsageTotals) => Math.max(0, u.sdk_read - u.sdk_printed);
export const kept = (u: UsageTotals) => keptByOutput(u) + keptByCode(u);
/** What the context would have received without sieve; the same formula as the local sieve_stats tool. */
export const without = (u: UsageTotals) => u.output_raw - u.sdk_printed + u.sdk_read;
/** Tokens are estimated as bytes / 4. */
export const tokens = (bytes: number) => Math.round(bytes / 4);

export const RANGES = [7, 30, 90] as const;
