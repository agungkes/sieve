import type { Database } from "../db/sqlite";
import { canonicalCommand, recordEvent } from "./events";
import { redact } from "./redact";

/** A shell command whose last recorded output was at least this large is steered to sieve_execute once per session. */
export const STEER_BYTES = 16_384;

/**
 * History-based steering, modelled on context-mode: if the journal shows that this exact command printed a large
 * output the last time it ran in this project, decline it once per session with a pointer to sieve_execute. The
 * decline is recorded, so sending the same command again in this session goes through.
 */
export function steerReason(db: Database, sessionId: string, root: string, command: string): string | null {
  const key = redact(canonicalCommand(command));
  const last = db
    .query<{ seq: number; bytes: number }, [string]>(
      `SELECT e.seq, coalesce(s.bytes, length(CAST(e.body AS BLOB))) AS bytes
       FROM session_events e LEFT JOIN sources s ON s.id = e.source_id
       WHERE e.kind = 'cmd' AND e.key = ? ORDER BY e.seq DESC LIMIT 1`,
    )
    .get(key);
  if (!last || last.bytes < STEER_BYTES) return null;
  const declined = db
    .query<{ seq: number }, [string, string]>("SELECT seq FROM session_events WHERE session_id = ? AND kind = 'steer' AND key = ? LIMIT 1")
    .get(sessionId, key);
  if (declined) return null;
  recordEvent(db, { sessionId, root, agent: "claude-code", kind: "steer", tool: "Bash", key });
  return (
    `sieve: not run. This command printed ${Math.round(last.bytes / 1024)} KB the last time it ran here (journal seq ${last.seq}). ` +
    `Run it with sieve_execute({ language: "shell", code: ${JSON.stringify(command)}, intent: "<what you need from it>" }) ` +
    `so only the matching part reaches the context; the full output is indexed for sieve_search. ` +
    `Pass timeout_ms for commands over 30 s. Sending the same command again runs it as is.`
  );
}
