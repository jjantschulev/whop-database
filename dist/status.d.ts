import type { DatabaseOptions } from "./index.js";
export type StatusOptions = {
    appId: string;
    token?: DatabaseOptions["token"];
    url?: string;
};
/**
 * Keeps the people on a site informed about its database's plan. The database service decides who sees a notice and
 * when: for example the signed-in owner near a limit, and everyone when a limit is reached. The notice is a frame
 * from the dashboard site. This code only shows, sizes and removes that frame, as the frame asks.
 *
 * Call it once in the browser. It returns a function that removes the notice.
 */
export declare function watchStatus({ appId, token, url }: StatusOptions): () => void;
