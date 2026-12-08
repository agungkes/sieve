import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

/** An inline form that replaces its trigger: focus goes to the first field, Escape cancels and refocuses the trigger. */
export function Reveal({ label, children }: { label: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) box.current?.querySelector<HTMLElement>("input, button")?.focus();
    else if (wasOpen.current) trigger.current?.focus();
    wasOpen.current = open;
  }, [open]);
  if (!open) {
    return (
      <Button variant="destructive" ref={trigger} className="mt-2" onClick={() => setOpen(true)}>
        {label}
      </Button>
    );
  }
  return (
    <div className="mt-2 w-full rounded-md border border-destructive p-3" ref={box} onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
      {children(() => setOpen(false))}
    </div>
  );
}
