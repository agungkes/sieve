export const day = (ms: number | string) => new Date(ms).toISOString().slice(0, 10);
export function size(bytes: number): string {
  if (Math.abs(bytes) < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let n = bytes / 1024;
  let i = 0;
  while (Math.abs(n) >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(1)} ${units[i]}`;
}
/** 1234567 -> "1.2M": for counts too large to read digit by digit. */
export const compact = (n: number) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
export const isAdmin = (role: string) => role.split(",").some((r) => r === "owner" || r === "admin");
export const isOwner = (role: string) => role.split(",").includes("owner");

export const when = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** " by <name>", or the legacy-key note for writes made before accounts existed. */
export const by = (author: string | null) => (author ? ` by ${author}` : " by a legacy key");
