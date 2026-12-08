import { useState } from "react";
import { BarChart } from "@/components/bar-chart";
import { NoUsage } from "@/components/no-usage";
import { useProject } from "@/components/project-layout";
import { RangeSelect } from "@/components/range-select";
import { Failure, Loading } from "@/components/status";
import { Tile, Tiles } from "@/components/tiles";
import { useApi } from "@/lib/api";
import { compact, size } from "@/lib/format";
import { useSession } from "@/lib/session";
import { fillDays, kept, keptByCode, keptByOutput, sum, tokens, type Usage, without } from "@/lib/usage";

export default function SavingsPage() {
  const { base } = useProject();
  const { signedOut } = useSession();
  const [range, setRange] = useState(30);
  const [usage, retry] = useApi<Usage>(`${base}/usage?days=${range}`, signedOut);
  const days = usage.status === "ok" ? fillDays(usage.data, range) : [];
  const total = sum(days);
  const share = without(total) > 0 ? kept(total) / without(total) : 0;
  return (
    <section aria-labelledby="savings-title">
      <h2 id="savings-title">Savings</h2>
      <p className="text-muted-foreground">
        Bytes sieve kept out of agents' context: large tool output indexed and summarized instead of returned (output sieve), and data scripts read
        through the sdk without printing it (code mode).
      </p>
      <RangeSelect value={range} onChange={setRange} />
      {usage.status === "loading" && <Loading what="usage" />}
      {usage.status === "error" && <Failure error={usage.error} onRetry={retry} />}
      {usage.status === "ok" &&
        (usage.data.days.length === 0 ? (
          <NoUsage days={range} />
        ) : (
          <>
            <Tiles>
              <Tile label="Kept out of context" value={size(kept(total))} note={`about ${compact(tokens(kept(total)))} tokens`} />
              <Tile label="Share kept out" value={`${(share * 100).toFixed(1)}%`} note={`of ${size(without(total))} without sieve`} />
              <Tile label="By the output sieve" value={size(keptByOutput(total))} note={`of ${size(total.output_raw)} intercepted`} />
              <Tile label="By code mode" value={size(keptByCode(total))} note={`of ${size(total.sdk_read)} read by sdk`} />
            </Tiles>
            <p className="mt-2 text-sm text-muted-foreground">
              Tokens are bytes divided by 4. They measure context size, not money: prompt caching bills repeated input at a fraction of the price.
            </p>
            <BarChart
              title="Bytes kept out per day"
              series={["Output sieve", "Code mode"]}
              bars={days.map((d) => ({ label: d.day, values: [keptByOutput(d), keptByCode(d)] }))}
              format={size}
            />
          </>
        ))}
    </section>
  );
}
