---
"@agungkes/sieve": patch
---

The minute-by-minute cloud usage report and `sieve_resume` with a session id prefix no longer scan the whole session journal, so a long journal no longer stalls the background server for a fraction of a second each minute.
