import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";

/**
 * A destructive action asks inline instead of in a modal: the question replaces the button,
 * focus moves to Cancel, Escape backs out, and focus returns to the button afterwards.
 */
export function Confirm(props: { label: string; question: string; confirmLabel: string; onConfirm: () => Promise<unknown> }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);
  useEffect(() => {
    if (asking) cancelRef.current?.focus();
    else if (wasAsking.current) triggerRef.current?.focus();
    wasAsking.current = asking;
  }, [asking]);

  if (!asking) {
    return (
      <Button variant="destructive" ref={triggerRef} className="mt-2" onClick={() => setAsking(true)}>
        {props.label}
      </Button>
    );
  }
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await props.onConfirm();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  return (
    <div
      className="mt-2 flex flex-col gap-2 w-full rounded-md border border-destructive p-3"
      role="group"
      aria-label={props.question}
      onKeyDown={(e) => e.key === "Escape" && setAsking(false)}
    >
      <p>{props.question}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="destructive-solid" onClick={run} disabled={busy}>
          {busy ? "Working..." : props.confirmLabel}
        </Button>
        <Button variant="outline" ref={cancelRef} onClick={() => setAsking(false)} disabled={busy}>
          Cancel
        </Button>
      </div>
      <FieldError>{error}</FieldError>
    </div>
  );
}
