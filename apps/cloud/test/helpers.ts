import app from "@worker/index";
import type { TestEnv } from "./d1";

export const ORIGIN = "https://sync.test";

export interface Res {
  status: number;
  body: any;
  cookie?: string;
}

let calls = 0;

/** One HTTP call into the app as a browser on ORIGIN would. Each call gets its own client IP so only the rate-limit test shares a bucket. */
export async function call(env: TestEnv, cookie: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res> {
  const res = await app.fetch(
    new Request(ORIGIN + path, {
      method,
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
        "cf-connecting-ip": `10.${(++calls >> 8) & 255}.${calls & 255}.1`,
        ...(cookie ? { cookie } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  );
  const text = await res.text();
  const setCookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return { status: res.status, body: text ? JSON.parse(text) : null, cookie: setCookie || undefined };
}

export async function signUp(env: TestEnv, email: string, name = email.split("@")[0]!, headers: Record<string, string> = {}): Promise<Res> {
  return call(env, null, "POST", "/api/auth/sign-up/email", { email, password: "correct horse battery", name }, headers);
}

/** Signs a user up and returns their session cookie; fails the test if sign-up is refused. */
export async function user(env: TestEnv, email: string, headers: Record<string, string> = {}): Promise<string> {
  const res = await signUp(env, email, undefined, headers);
  if (res.status !== 200 || !res.cookie) throw new Error(`sign-up ${email} failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.cookie;
}

export async function createProject(env: TestEnv, cookie: string, slug: string): Promise<{ id: string; slug: string }> {
  const res = await call(env, cookie, "POST", "/api/auth/organization/create", { name: slug, slug });
  if (res.status !== 200) throw new Error(`create project ${slug} failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

export async function mintKey(env: TestEnv, cookie: string, slug: string, label = "test"): Promise<string> {
  const res = await call(env, cookie, "POST", `/api/projects/${slug}/keys`, { label });
  if (res.status !== 201) throw new Error(`key for ${slug} failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.key;
}

const owners = new WeakMap<TestEnv, Map<string, string>>();

/** A key for `slug` minted through the console path, creating the project and its owner on first use. */
export async function addKey(env: TestEnv, slug: string): Promise<string> {
  const byProject = owners.get(env) ?? new Map<string, string>();
  owners.set(env, byProject);
  let cookie = byProject.get(slug);
  if (!cookie) {
    cookie = await user(env, `owner-${slug}@test.dev`);
    await createProject(env, cookie, slug);
    byProject.set(slug, cookie);
  }
  return mintKey(env, cookie, slug);
}

export const ownerCookie = (env: TestEnv, slug: string) => owners.get(env)?.get(slug);
