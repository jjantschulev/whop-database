import { type Handlers } from "./handler.js";
import { Database, type DatabaseOptions } from "./index.js";
export type { Call, Handlers } from "./handler.js";
export * from "./index.js";
/**
 * The database of the app this server code belongs to. It needs no options.
 *
 * On Whop hosting, hosting replaces the placeholder token with the app's Whop identity. Where `WHOP_API_KEY` is set,
 * as on a `whop apps dev` server, that credential asks Whop for the token.
 */
export declare function database(options?: DatabaseOptions): ServerDatabase;
export declare class ServerDatabase extends Database {
    /**
     * The request handler for this app's jobs. Mount it as the POST handler of the route `/api/database`:
     * the database service calls that address. Each key of `handlers` is the name given to `job()`.
     */
    handler(handlers: Handlers): (input: Request | {
        request: Request;
    }) => Promise<Response>;
}
/**
 * A `token` function that trades a Whop credential for a Whop identity token, and reuses it until a minute before it expires.
 *
 * The token of an app's own API key names the app. The token of a person's sign-in or of a business's API key does not,
 * so with `appId` it also proves that the credential can deploy that app's builds.
 */
export declare function identityToken(credential: string, appId?: string): () => Promise<string>;
