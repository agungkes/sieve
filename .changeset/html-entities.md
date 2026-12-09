---
"@agungkes/sieve-core": patch
---

`htmlToMarkdown` runs on htmlparser2, the same code on Node, Bun and Workers. Link URLs no longer keep `&amp;` instead of `&`, and table header cells without closing tags keep their column separators.
