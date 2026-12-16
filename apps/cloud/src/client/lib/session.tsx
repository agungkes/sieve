import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { auth, type Load, type Policy, request, type User } from "./api";
import { navigate } from "./router";

/** The project and workspace used last in this tab. */
export const PROJECT_KEY = "sieve.project";
export const WORKSPACE_KEY = "sieve.workspace";

type Session = {
  state: Load<{ user: User } | null>;
  policy: Policy;
  notice: string | null;
  reload: () => void;
  /** Any API call that got 401: drop the session, keep the URL, show the sign-in form with a note. */
  signedOut: () => void;
  /** Ends the session and goes to `to` (the sign-in page unless a page wants to stay where it is). */
  signOut: (to?: string) => Promise<void>;
};

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Session["state"]>({ status: "loading" });
  const [policy, setPolicy] = useState<Policy>("invite-only");
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(() => {
    setState({ status: "loading" });
    Promise.all([request<{ user: User } | null>("/api/auth/get-session"), request<{ policy: Policy }>("/api/signup-policy")]).then(
      ([s, p]) => {
        setPolicy(p.policy);
        setState({ status: "ok", data: s });
      },
      (error) => setState({ status: "error", error }),
    );
  }, []);
  useEffect(reload, [reload]);

  const signedOut = useCallback(() => {
    setNotice("Your session ended. Sign in again.");
    setState({ status: "ok", data: null });
  }, []);
  const signOut = useCallback(async (to = "/sign-in") => {
    await auth("/sign-out", {}).catch(() => undefined);
    sessionStorage.removeItem(PROJECT_KEY);
    sessionStorage.removeItem(WORKSPACE_KEY);
    setNotice(null);
    navigate(to);
    reload();
  }, [reload]);

  return <SessionContext.Provider value={{ state, policy, notice, reload, signedOut, signOut }}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("useSession outside SessionProvider");
  return session;
}

/** The signed-in user; only for pages the route table marks as needing a session. */
export function useUser(): User {
  const { state } = useSession();
  if (state.status !== "ok" || !state.data) throw new Error("useUser without a session");
  return state.data.user;
}

export const isSuperadmin = (user: User) => (user.role ?? "").split(",").includes("superadmin");
