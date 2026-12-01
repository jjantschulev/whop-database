export type Call = {
    id: string;
    name: string;
    kind: "job" | "timer";
    attempt: number;
};
export type Handlers = Record<string, (data: any, call: Call) => unknown>;
/**
 * Takes the calls for this app's jobs and timers. `appId` is the app's Whop ID, and `url` the database service.
 * A handler that throws makes the call fail, and the job runs again later. A call can arrive more than once,
 * so a handler must be safe to repeat: `call.id` is the same each time.
 */
export declare function createHandler(handlers: Handlers, appId: string | undefined, url: string): (input: Request | {
    request: Request;
}) => Promise<Response>;
