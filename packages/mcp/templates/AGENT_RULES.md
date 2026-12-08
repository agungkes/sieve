## sieve

This project has the sieve MCP server. Use it to keep large output out of the context window.

1. At the start of every session, call `sieve_resume` for a summary of the previous session (Claude Code with the sieve session hooks gets it injected automatically) and `sieve_recall` with no query for saved decisions. Before re-investigating a topic, try `sieve_recall({ query })` first.
2. When a task needs several API or CLI calls, or processing of large JSON or logs, call `sieve_discover` for the `sdk.*` signatures and do the whole job in one `sieve_execute` script. Loop, filter and aggregate inside the script and `console.log` only the answer. For plain data crunching that needs no `sdk`, `language: "python"` works too when Python is installed.
3. Never paste large logs, files or web pages into the conversation. Index them with `sieve_index` (`url`, `path` or `text`) and pull the parts you need with `sieve_search`. Run noisy commands through `sieve_execute` (language `shell`) or `sieve_batch`, always with an `intent`. When a result says "indexed as src_...", query that `source_id` instead of running the command again.
4. When you settle an architectural decision, find a bug's root cause, or finish a milestone, call `sieve_remember` with a stable key such as `deploy/staging` and a short note that makes sense on its own. Saving the same key again replaces the note.

With the remote (HTTP) sieve server only `sieve_remember`, `sieve_recall`, `sieve_search`, `sieve_index` and `sieve_stats` exist; skip rule 2 and `sieve_resume` there.
