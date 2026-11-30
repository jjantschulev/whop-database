import { Database, type DatabaseOptions } from "./index.js";
export * from "./index.js";
/**
 * The database of the app this server code belongs to.
 *
 * On Whop hosting it needs no options: hosting replaces the placeholder token with the app's Whop identity.
 * Anywhere else, pass `token` as a function that returns a Whop identity token for the audience https://database.ausjan.com.
 */
export declare function database(options?: DatabaseOptions): Database;
/**
 * For code that does not run on Whop hosting, such as local development: a `token` function that trades your app's
 * API key for a Whop identity token, and reuses it until a minute before it expires.
 */
export declare function identityToken(apiKey: string): () => Promise<string>;
