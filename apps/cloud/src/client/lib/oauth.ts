/**
 * The signed authorization query better-auth puts on the sign-in, project and consent pages, in the form its
 * endpoints expect as `oauth_query` (only `sig`, `ba_param` and the parameters `ba_param` names). Null when the page
 * was not reached from /oauth2/authorize. Mirrors @better-auth/oauth-provider's client plugin, which the console,
 * calling endpoints with fetch, does not load.
 */
export function signedOAuthQuery(search = location.search): string | null {
  const params = new URLSearchParams(search);
  const signed = new Set(params.getAll("ba_param"));
  if (!params.has("sig") || !signed.size) return null;
  return new URLSearchParams([...params].filter(([key]) => key === "sig" || key === "ba_param" || signed.has(key))).toString();
}

/** OAuth steps answer `{ redirect: true, url }`: the next page here, or the client's redirect_uri. */
export type OAuthStep = { redirect?: boolean; url?: string };

/** Host of a URL for display, or the whole value when it has none (a native app's private-use scheme). */
export const hostOf = (raw: string) => {
  try {
    return new URL(raw).host || raw;
  } catch {
    return raw;
  }
};
