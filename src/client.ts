import { Database, type DatabaseOptions } from "./index.js";

export * from "./index.js";
export { watchStatus, type StatusOptions } from "./status.js";

/**
 * An app's database, from a browser.
 *
 * `appId` is the app's Whop ID. `token` identifies the signed-in user: a function that returns the token your server
 * made with `userToken()`, or null for a visitor who is not signed in. Without a token, only "public-read" collections work.
 */
export function database(options: DatabaseOptions & { appId: string }): Database {
  return new Database(options);
}
