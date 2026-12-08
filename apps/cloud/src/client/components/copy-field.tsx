import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

/** Read-only value with a copy button; falls back to selecting the text when the clipboard is unavailable. */
export function CopyField({ id, label, value }: { id: string; label: string; value: string }) {
  const [copied, setCopied] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied("Copied.");
    } catch {
      input.current?.select();
      setCopied("Copy blocked by the browser. The text is selected: press Ctrl+C or Cmd+C.");
    }
  };
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="flex flex-wrap gap-2">
        <Input id={id} ref={input} readOnly value={value} onFocus={(e) => e.target.select()} spellCheck={false} className="w-auto grow basis-56 font-mono text-sm" />
        <Button variant="outline" onClick={copy}>
          Copy
        </Button>
      </div>
      <p className="text-muted-foreground" role="status">
        {copied}
      </p>
    </Field>
  );
}
