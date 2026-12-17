---
"@agungkes/sieve": patch
---

The session hook no longer runs into Claude Code's 5 second hook limit on very large command output: output over 1 MB is indexed by a background process after the hook returns, and the journal event is saved first, so a killed hook no longer drops it. Looking up a command's last run (for the large-output check) and the previous session no longer scan the whole journal.
