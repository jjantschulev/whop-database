import type { DatabaseOptions } from "./index.js";
export type StatusOptions = {
    appId: string;
    token?: DatabaseOptions["token"];
    url?: string;
};
/**
 * Keeps the people on a site informed about its database's plan. The owner of the business, signed in, sees a notice
 * when the usage is near a limit. Everyone sees one when a limit is reached. The notice is a frame from
 * database.whop.site, and a person who closes it does not see it again for an hour.
 *
 * Call it once in the browser. It returns a function that removes the notice.
 */
export declare function watchStatus({ appId, token, url }: StatusOptions): () => void;
