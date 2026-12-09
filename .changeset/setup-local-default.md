---
"@agungkes/sieve": patch
---

`sieve setup` no longer asks for local or remote: it installs the local server, which can still sync to sieve cloud. Remote stays available as `--mode remote --cloud-url URL` for machines that cannot run Bun.
