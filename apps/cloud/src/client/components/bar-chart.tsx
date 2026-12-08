import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export type Bar = { label: string; values: number[] };

const HEIGHT = 160;

/**
 * Daily bars, stacked bottom-up when there are two series. The second series is hatched, so the two read apart without color,
 * and the legend shows the same swatches. Screen readers get a one-line summary; everyone can open the numbers as a table.
 * The SVG is drawn at its measured pixel width, so the hatching and bar gaps keep their shape at any size.
 */
export function BarChart({ title, series, bars, format }: { title: string; series: string[]; bars: Bar[]; format: (n: number) => string }) {
  const id = useId().replace(/[^\w-]/g, "");
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);

  const totals = bars.map((b) => b.values.reduce((a, v) => a + v, 0));
  const max = Math.max(0, ...totals);
  const total = totals.reduce((a, v) => a + v, 0);
  const step = bars.length ? width / bars.length : 0;
  const barWidth = step > 4 ? step * 0.7 : step;
  const scale = (v: number) => (max ? (v / max) * HEIGHT : 0);
  const hatch = `${id}-hatch`;
  const swatch = (i: number) => (i === 0 ? { className: "fill-primary" } : { fill: `url(#${hatch})`, className: "stroke-muted-foreground" });
  const summary =
    `${title}, ${bars[0]?.label ?? ""} to ${bars.at(-1)?.label ?? ""}: ${format(total)} in total` +
    (max ? `, highest ${format(max)} on ${bars[totals.indexOf(max)]!.label}.` : ".");
  const ticks: ReactNode[] = [max, max / 2, 0].map((v, i) => (
    <span key={i} className="absolute right-0 -translate-y-1/2 leading-none" style={{ top: `${(i / 2) * 100}%` }}>
      {format(Math.round(v))}
    </span>
  ));

  return (
    <figure className="mt-4">
      <figcaption className="font-semibold">{title}</figcaption>
      {series.length > 1 && (
        <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm" aria-label="Legend">
          {series.map((name, i) => (
            <li key={name} className="flex items-center gap-1.5">
              <svg aria-hidden="true" className="size-3.5 shrink-0" viewBox="0 0 14 14">
                <rect x="0.5" y="0.5" width="13" height="13" {...swatch(i)} />
              </svg>
              {name}
              {i === 0 ? " (bottom)" : " (top, hatched)"}
            </li>
          ))}
        </ul>
      )}
      <p className="sr-only">{summary}</p>
      <div className="mt-3 grid grid-cols-[auto_1fr] gap-x-2 text-xs text-muted-foreground" aria-hidden="true">
        <div className="relative h-40 min-w-16 whitespace-nowrap">{ticks}</div>
        <div ref={box} className="h-40 min-w-0">
          <svg width={width} height={HEIGHT} className="block overflow-visible">
            <defs>
              <pattern id={hatch} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <rect width="6" height="6" className="fill-background" />
                <rect width="2.5" height="6" className="fill-muted-foreground" />
              </pattern>
            </defs>
            {[0, HEIGHT / 2].map((y) => (
              <line key={y} x1="0" x2={width} y1={y + 0.5} y2={y + 0.5} className="stroke-border" strokeDasharray="2 3" />
            ))}
            {bars.map((bar, b) => {
              let top = HEIGHT;
              return (
                <g key={bar.label}>
                  <title>{`${bar.label}: ${series.map((name, i) => `${series.length > 1 ? `${name} ` : ""}${format(bar.values[i] ?? 0)}`).join(", ")}`}</title>
                  {bar.values.map((v, i) => {
                    const h = scale(v);
                    top -= h;
                    return h > 0 ? <rect key={i} x={b * step + (step - barWidth) / 2} y={top} width={barWidth} height={h} {...swatch(i)} /> : null;
                  })}
                </g>
              );
            })}
            <line x1="0" x2={width} y1={HEIGHT - 0.5} y2={HEIGHT - 0.5} className="stroke-muted-foreground" />
          </svg>
        </div>
        <div />
        <div className="mt-1 flex justify-between gap-2">
          <span>{bars[0]?.label}</span>
          {bars.length > 2 && <span>{bars[Math.floor(bars.length / 2)]!.label}</span>}
          <span>{bars.at(-1)?.label}</span>
        </div>
      </div>
      <details className="mt-3">
        <summary className="cursor-pointer text-sm font-medium">Show as a table</summary>
        <Table className="mt-2">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Day (UTC)</TableHead>
              {series.map((name) => (
                <TableHead key={name} scope="col" className="text-right">
                  {name}
                </TableHead>
              ))}
              {series.length > 1 && (
                <TableHead scope="col" className="text-right">
                  Total
                </TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {bars.map((bar, b) => (
              <TableRow key={bar.label}>
                <TableHead scope="row" className="font-normal">
                  {bar.label}
                </TableHead>
                {series.map((name, i) => (
                  <TableCell key={name} className="text-right tabular-nums">
                    {format(bar.values[i] ?? 0)}
                  </TableCell>
                ))}
                {series.length > 1 && <TableCell className="text-right tabular-nums">{format(totals[b]!)}</TableCell>}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </details>
    </figure>
  );
}
