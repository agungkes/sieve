export const day = (ms: number | string) => new Date(ms).toISOString().slice(0, 10);
export const size = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`);
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
export const isAdmin = (role: string) => role.split(",").some((r) => r === "owner" || r === "admin");
export const isOwner = (role: string) => role.split(",").includes("owner");

export const when = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** " by <name>", or the legacy-key note for writes made before accounts existed. */
export const by = (author: string | null) => (author ? ` by ${author}` : " by a legacy key");
