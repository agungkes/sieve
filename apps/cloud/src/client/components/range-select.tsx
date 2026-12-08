import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { RANGES } from "@/lib/usage";

/** The 7 / 30 / 90 day window for the usage pages. */
export function RangeSelect({ value, onChange }: { value: number; onChange: (days: number) => void }) {
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2">
      <Label htmlFor="usage-range">Range</Label>
      <NativeSelect id="usage-range" value={String(value)} onChange={(e) => onChange(Number(e.target.value))}>
        {RANGES.map((days) => (
          <NativeSelectOption key={days} value={days}>
            Last {days} days
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );
}
