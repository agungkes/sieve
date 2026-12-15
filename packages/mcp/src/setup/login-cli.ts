import * as p from "@clack/prompts";
import { realpathSync } from "node:fs";
import { parseArgs } from "node:util";
import { readCredentials, readLink } from "../auth/credentials";
import { ROOT } from "../sdk/workspace";
import { link, login, openBrowser, WorkspaceNeeded } from "./login";
import { normalizeUrl } from "./targets";

const cancelled = <T>(value: T): Exclude<T, symbol> => {
  if (p.isCancel(value)) {
    p.cancel("Cancelled.");
    process.exit(0);
  }
  return value as Exclude<T, symbol>;
};

export const here = () => realpathSync(ROOT);

/** Interactive login; returns the stored credentials so setup can continue with them. */
export async function loginInteractive(cloudUrl: string) {
  const spin = p.spinner();
  const creds = await login(cloudUrl, {
    show: (code, url) => {
      p.note(`Code: ${code}\nOpen: ${url}`, "Approve this login in your browser");
      openBrowser(url);
      spin.start("Waiting for approval in the browser");
    },
  });
  spin.stop(`Logged in as ${creds.user.name} <${creds.user.email}>`);
  return creds;
}

export async function linkInteractive(root: string, opts: { project?: string; name?: string; workspace?: string } = {}) {
  const { created, project } = await link(root, opts).catch(async (e) => {
    if (!(e instanceof WorkspaceNeeded) || !process.stdin.isTTY) throw e;
    const workspace = cancelled(
      await p.select({
        message: "Which workspace gets the new project? Everyone in it can open the project.",
        options: e.choices.map((w) => ({ value: w.slug, label: w.name, ...(w.slug === "personal" ? { hint: "personal" } : {}) })),
      }),
    );
    return link(root, { ...opts, workspace });
  });
  p.log.success(`${created ? "Created" : "Linked to"} project ${project.name} (${project.slug})${project.workspace ? ` in ${project.workspace}` : ""}${created ? ", you are its owner" : ""}. This folder now syncs with it.`);
}

export async function runLogin(argv: string[]): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { "cloud-url": { type: "string" } } });
  const known = values["cloud-url"] ?? readCredentials()?.cloud_url ?? process.env.SIEVE_CLOUD_URL;
  p.intro("sieve login");
  const raw =
    known ??
    cancelled(await p.text({ message: "sieve cloud URL", placeholder: "https://sieve.example.com", validate: (v) => (v?.trim() ? undefined : "required") }));
  await loginInteractive(normalizeUrl(raw));
  p.outro("Run sieve link in a repo to sync it with a cloud project.");
}

export async function runLink(argv: string[]): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { project: { type: "string" }, name: { type: "string" }, workspace: { type: "string" } } });
  await linkInteractive(here(), { project: values.project, name: values.name, workspace: values.workspace });
}

/** Local-only view of the login (whoami asks the server). `header`/`token` print the key for this folder's project. */
export async function runAuth(what: "status" | "header" | "token"): Promise<void> {
  const creds = readCredentials();
  const current = readLink(here());
  if (what === "status") {
    console.log(
      creds
        ? `Logged in to ${new URL(creds.cloud_url).host} as ${creds.user.name} <${creds.user.email}>. ${current ? `This folder syncs with ${current.project_id}.` : "This folder is not linked."}`
        : "Not logged in. Run sieve login.",
    );
    return;
  }
  const key = current && creds?.projects[current.project_id]?.api_key;
  if (!key) {
    console.error(creds ? "sieve: this folder is not linked; run sieve link" : "sieve: not logged in; run sieve login");
    process.exit(1);
  }
  console.log(what === "header" ? JSON.stringify({ Authorization: `Bearer ${key}` }) : key);
}
