import { writeFileSync } from "node:fs";

let processed = 0;

/** Counts bytes an sdk call handed to the script (response bodies, file contents, listings, git output). */
export function countProcessed(value: string): void {
  processed += Buffer.byteLength(value);
}

// The runner sets this for sieve_execute scripts and reads the total back to report code-mode savings.
const target = process.env.SIEVE_METRICS_FILE;
if (target) {
  process.on("exit", () => {
    try {
      writeFileSync(target, String(processed));
    } catch {}
  });
}
