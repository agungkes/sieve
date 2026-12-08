// PBKDF2-SHA256 through Web Crypto: native code, so a sign-in fits the Workers CPU budget where JS scrypt does not.
// 50,000 keeps sign-in inside the free plan's 10 ms CPU; below OWASP's PBKDF2-SHA256 guidance, see README.
// Each hash stores its own count, so raising this later (Workers' maximum is 100,000) breaks no stored password.
const ITERATIONS = 50_000;
const PREFIX = "pbkdf2-sha256";

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function derive(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256));
}

/** `pbkdf2-sha256$<iterations>$<salt>$<hash>`, base64, 16-byte random salt. */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `${PREFIX}$${ITERATIONS}$${b64(salt)}$${b64(await derive(password, salt, ITERATIONS))}`;
}

export async function verifyPassword({ hash, password }: { hash: string; password: string }): Promise<boolean> {
  const [prefix, iterations, salt, expected] = hash.split("$");
  if (prefix !== PREFIX || !iterations || !salt || !expected) return false;
  const want = unb64(expected);
  const got = await derive(password, unb64(salt), Number(iterations));
  let diff = got.length ^ want.length;
  for (let i = 0; i < got.length; i++) diff |= got[i]! ^ (want[i] ?? 0);
  return diff === 0;
}
