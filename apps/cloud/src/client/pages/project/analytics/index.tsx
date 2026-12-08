import { useState } from "react";
import { BarChart } from "@/components/bar-chart";
import { NoUsage } from "@/components/no-usage";
import { useProject } from "@/components/project-layout";
import { RangeSelect } from "@/components/range-select";
import { Failure, Loading } from "@/components/status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useApi } from "@/lib/api";
import { compact, size } from "@/lib/format";
import { useSession } from "@/lib/session";
import { fillDays, type Usage } from "@/lib/usage";

export default function AnalyticsPage() {
  const { base } = useProject();
  const { signedOut } = useSession();
  const [range, setRange] = useState(30);
  const [usage, retry] = useApi<Usage>(`${base}/usage?days=${range}`, signedOut);
  return (
    <section aria-labelledby="analytics-title">
      <h2 id="analytics-title">Analytics</h2>
      <p className="text-muted-foreground">Tool calls reported by members' local sieve servers. Days are UTC.</p>
      <RangeSelect value={range} onChange={setRange} />
      {usage.status === "loading" && <Loading what="usage" />}
      {usage.status === "error" && <Failure error={usage.error} onRetry={retry} />}
      {usage.status === "ok" &&
        (usage.data.days.length === 0 ? (
          <NoUsage days={range} />
        ) : (
          <>
            <BarChart
              title="Tool calls per day"
              series={["Tool calls"]}
              bars={fillDays(usage.data, range).map((d) => ({ label: d.day, values: [d.calls] }))}
              format={compact}
            />
            <h3>By member</h3>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Member</TableHead>
                  <TableHead scope="col" className="text-right">Tool calls</TableHead>
                  <TableHead scope="col" className="text-right">Bytes intercepted</TableHead>
                  <TableHead scope="col" className="text-right">Read by sdk</TableHead>
                  <TableHead scope="col" className="text-right">Machines</TableHead>
                  <TableHead scope="col">Last active (UTC)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {usage.data.members.map((m) => (
                  <TableRow key={m.user_id}>
                    <TableHead scope="row" className="font-normal">
                      {m.name ?? "Deleted account"}
                    </TableHead>
                    <TableCell className="text-right tabular-nums">{m.calls.toLocaleString("en-US")}</TableCell>
                    <TableCell className="text-right tabular-nums">{size(m.output_raw)}</TableCell>
                    <TableCell className="text-right tabular-nums">{size(m.sdk_read)}</TableCell>
                    <TableCell className="text-right tabular-nums">{m.machines}</TableCell>
                    <TableCell>{m.last_day}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </>
        ))}
    </section>
  );
}
