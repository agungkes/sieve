/**
 * Masks credentials before anything is written to the session journal. Pattern-based, so it catches the common
 * shapes (provider tokens, bearer headers, KEY=value assignments, URL credentials, private keys, email addresses),
 * not every secret.
 */
const RULES: Array<[RegExp, string | ((...m: string[]) => string)]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[redacted private key]"],
  [/\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}|sk_(?:live|test|sieve)_[A-Za-z0-9_-]{16,})/g, "[redacted]"],
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "[redacted]"],
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, "[redacted]"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "[redacted]"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, "[redacted]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[redacted jwt]"],
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, (_m, scheme) => `${scheme} [redacted]`],
  [/(:\/\/)[^\s/:@]+:[^\s/@]+@/g, "$1[redacted]@"],
  // Leaves git@host remotes and package@1.2.3 specs alone: the domain must end in letters.
  [/\b(?!git@)[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g, "[email]"],
  [
    // Skips values already masked above and auth scheme words, so "Authorization: Bearer [redacted]" stays readable.
    /\b([A-Za-z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_KEY|ACCESS_KEY|AUTH)[A-Za-z0-9_]*)(\s*[=:]\s*)(?!\[redacted|(?:Bearer|Basic|Token)\b)("[^"]*"|'[^']*'|[^\s,;&]+)/gi,
    (_m, name, sep) => `${name}${sep}[redacted]`,
  ],
];

export function redact(text: string): string {
  let out = text;
  for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement as string);
  return out;
}
