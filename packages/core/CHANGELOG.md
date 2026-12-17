# @agungkes/sieve-core

## 0.3.0

### Patch Changes

- b7e894c: Search snippets stay centered on the match when the text or the query contains characters whose lower case has a different length (such as Turkish `İ`), and never start in the middle of an emoji or other character outside the Basic Multilingual Plane.

## 0.2.2

No changes in this release.

## 0.2.1

No changes in this release.

## 0.2.0

### Patch Changes

- 5815622: `htmlToMarkdown` runs on htmlparser2, the same code on Node, Bun and Workers. Link URLs no longer keep `&amp;` instead of `&`, and table header cells without closing tags keep their column separators.

## 0.1.1

Not published to npm; these changes first shipped in 0.2.0.

No changes in this release.

## 0.1.0

First release: the sync protocol shared by the local server and the cloud Worker, the Markdown and code aware chunker, HTML to Markdown conversion, FTS query building and ranking, and the memory recall formatter.
