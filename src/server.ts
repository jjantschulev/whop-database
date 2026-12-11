import { createHandler, type Handlers } from "./handler.js";
import { Database, type DatabaseOptions } from "./index.js";
import { APP_ACCESS, AUDIENCE } from "./proof.js";

export type { Call, Handlers } from "./handler.js";

declare const process: { env: Record<string, string | undefined> };

export * from "./index.js";

/**
 * The database of the app this server code belongs to. It needs no options.
 *
 * On Whop hosting, hosting replaces the placeholder token with the app's Whop identity. Where `WHOP_API_KEY` is set,
 * as on a `whop apps dev` server, that credential asks Whop for the token.
 */
export function database(options: DatabaseOptions = {}): ServerDatabase {
  const credential = process.env.WHOP_API_KEY;
  return new ServerDatabase({ token: credential ? identityToken(credential, options.appId ?? process.env.WHOP_APP_ID) : "whop-identity", ...options });
}

export class ServerDatabase extends Database {
  /**
   * The request handler for this app's jobs. Mount it as the POST handler of the route `/api/database`:
   * the database service calls that address. Each key of `handlers` is the name given to `job()`.
   */
  handler(handlers: Handlers): (input: Request | { request: Request }) => Promise<Response> {
    return createHandler(handlers, this.options.appId ?? process.env.APP_ID, this.options.url ?? "https://database.ausjan.com");
  }
}

const REFRESH_BEFORE_EXPIRY_MS = 60_000;

type Identity = { token: string; expires_at: string };

async function identity(credential: string, appId?: string): Promise<Identity> {
  const response = await fetch(`${process.env.WHOP_API_ORIGIN ?? "https://api.whop.com"}/api/v1/access_tokens/identity`, {
    method: "POST",
    headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" },
    body: JSON.stringify({ audience: AUDIENCE, ...(appId ? { resource_id: appId, permissions: APP_ACCESS } : {}) }),
  });
  if (!response.ok) throw new Error(`Whop refused an identity token: ${response.status} ${await response.text()}`);
  return (await response.json()) as Identity;
}

const namesAnApp = ({ token }: Identity): boolean => "app_id" in JSON.parse(atob(token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")));

/**
 * A `token` function that trades a Whop credential for a Whop identity token, and reuses it until a minute before it expires.
 *
 * The token of an app's own API key names the app. The token of a person's sign-in or of a business's API key does not,
 * so with `appId` it also proves that the credential can deploy that app's builds.
 */
export function identityToken(credential: string, appId?: string): () => Promise<string> {
  let cached: { token: string; expiresAt: number } | undefined;
  return async () => {
    if (cached && cached.expiresAt - REFRESH_BEFORE_EXPIRY_MS > Date.now()) return cached.token;
    const plain = await identity(credential);
    const { token, expires_at } = appId && !namesAnApp(plain) ? await identity(credential, appId) : plain;
    cached = { token, expiresAt: Date.parse(expires_at) };
    return token;
  };
}
