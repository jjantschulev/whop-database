import { createHandler, type Handlers } from "./handler.js";
import { Database, type DatabaseOptions } from "./index.js";

export type { Call, Handlers } from "./handler.js";

declare const process: { env: Record<string, string | undefined> };

export * from "./index.js";

/**
 * The database of the app this server code belongs to.
 *
 * On Whop hosting it needs no options: hosting replaces the placeholder token with the app's Whop identity.
 * Anywhere else, pass `token` as a function that returns a Whop identity token for the audience https://database.ausjan.com.
 */
export function database(options: DatabaseOptions = {}): ServerDatabase {
  return new ServerDatabase({ token: "whop-identity", ...options });
}

export class ServerDatabase extends Database {
  /**
   * The request handler for this app's jobs and timers. Mount it as the POST handler of the route `/api/database`:
   * the database service calls that address. Each key of `handlers` is the name given to `job()` or `timer()`.
   */
  handler(handlers: Handlers): (input: Request | { request: Request }) => Promise<Response> {
    return createHandler(handlers, this.options.appId ?? process.env.APP_ID, this.options.url ?? "https://database.ausjan.com");
  }
}

const AUDIENCE = "https://database.ausjan.com";
const REFRESH_BEFORE_EXPIRY_MS = 60_000;

/**
 * For code that does not run on Whop hosting, such as local development: a `token` function that trades your app's
 * API key for a Whop identity token, and reuses it until a minute before it expires.
 */
export function identityToken(apiKey: string): () => Promise<string> {
  let cached: { token: string; expiresAt: number } | undefined;
  return async () => {
    if (cached && cached.expiresAt - REFRESH_BEFORE_EXPIRY_MS > Date.now()) return cached.token;
    const response = await fetch("https://api.whop.com/api/v1/access_tokens/identity", {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ audience: AUDIENCE }),
    });
    if (!response.ok) throw new Error(`Whop refused an identity token: ${response.status} ${await response.text()}`);
    const { token, expires_at } = (await response.json()) as { token: string; expires_at: string };
    cached = { token, expiresAt: Date.parse(expires_at) };
    return token;
  };
}
