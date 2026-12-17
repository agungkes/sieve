---
"@agungkes/sieve": minor
---

Digests of large output now end with the test runner's summary lines (such as `5 failed`), merge error lines that differ only in paths or numbers, and fold Playwright attachment blocks to one line. `sieve_search` with several queries no longer repeats a chunk an earlier query returned. The new `sieve_forget` tool removes indexed sources by id, and `SIEVE_ALLOW_HOSTS` lets the hook pass `curl`/`wget` to listed hosts.
