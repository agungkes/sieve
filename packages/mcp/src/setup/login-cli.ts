import * as p from "@clack/prompts";
import { parseArgs } from "node:util";
import { readCredentials } from "../auth/credentials";
import { login, openBrowser, type Project } from "./login";
import { normalizeUrl } from "./targets";

const cancelled = <T>(value: T): Exclude<T, symbol> => {
  if (p.isCancel(value)) {
    p.cancel("Login cancelled.");
    process.exit(0);
  }
  return value as Exclude<T, symbol>;
};

export const chooseProject = async (projects: Project[]): Promise<Project> => {
  const slug = cancelled(
    await p.select({
      message: "Which project should this machine use?",
      options: projects.map((x) => ({ value: x.slug, label: x.name, hint: `${x.slug}, ${x.role}` })),
    }),
  );
  return projects.find((x) => x.slug === slug)!;
};

export const showCode = (code: string, url: string) => {
  p.note(`Code: ${code}\nOpen: ${url}`, "Approve this login in your browser");
  openBrowser(url);
};

/** Interactive `sieve login`; returns the stored login so setup can reuse it. */
export async function loginInteractive(cloudUrl: string) {
  const spin = p.spinner();
  const creds = await login(cloudUrl, {
    show: (code, url) => {
      showCode(code, url);
      spin.start("Waiting for approval in the browser");
    },
    choose: async (projects) => {
      spin.stop("Approved");
      return chooseProject(projects);
    },
  });
  spin.stop(`Logged in to project ${creds.project_name} (${creds.project_id})`);
  return creds;
}

export async function runLogin(argv: string[]): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { "cloud-url": { type: "string" } } });
  const known = values["cloud-url"] ?? readCredentials()?.cloud_url ?? process.env.SIEVE_CLOUD_URL;
  p.intro("sieve login");
  const raw =
    known ??
    cancelled(await p.text({ message: "sieve cloud URL", placeholder: "https://sieve-cloud.<account>.workers.dev", validate: (v) => (v?.trim() ? undefined : "required") }));
  await loginInteractive(normalizeUrl(raw));
  p.outro("Key stored in ~/.sieve/credentials.json. Local sieve servers use it for cloud sync from their next session.");
}

export async function runAuth(what: "status" | "header" | "token"): Promise<void> {
  const creds = readCredentials();
  if (what !== "status") {
    if (!creds) {
      console.error("sieve: not logged in; run sieve login");
      process.exit(1);
    }
    console.log(what === "header" ? JSON.stringify({ Authorization: `Bearer ${creds.api_key}` }) : creds.api_key);
    return;
  }
  console.log(
    creds
      ? `Logged in to ${new URL(creds.cloud_url).host}, project ${creds.project_name} (${creds.project_id}), key ${creds.key_id}, since ${new Date(creds.created_at).toISOString().slice(0, 10)}`
      : "Not logged in. Run sieve login.",
  );
}
