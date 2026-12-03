import type { DatabaseError, Document, Group, Presence, Query, Room } from "./index.js";
import { type StatusOptions } from "./status.js";
export type LiveQuery<Data> = {
    documents: Document<Data>[];
    loading: boolean;
    error: DatabaseError | null;
};
export type LiveValue<Value> = {
    value: Value;
    loading: boolean;
    error: DatabaseError | null;
};
/** The live result of a query. It updates after each change. Pass null to wait, for example until the user signs in. */
export declare function useQuery<Data>(query: Query<Data> | null): LiveQuery<Data>;
/** The live number of documents that match a query. */
export declare function useCount<Data>(query: Query<Data> | null): LiveValue<number>;
/** The live count for each value of a field: `useGroupCount(answers.where("question", "==", id), "choice")`. */
export declare function useGroupCount<Data>(query: Query<Data> | null, field: string): LiveValue<Group[]>;
/**
 * Who is in a room, live. With a `state`, this user is in the room while the component is mounted.
 * A change to `state` is sent when its JSON text changes.
 */
export declare function usePresence<State>(presence: Presence<State> | null, state?: State): Room<State> & {
    error: DatabaseError | null;
};
/**
 * Mount it once, in the root layout of the site. It shows the notice of the database's plan when there is one:
 * to the signed-in owner near a limit, and to everyone when a limit is reached. It renders nothing itself.
 */
export declare function DatabaseStatus({ appId, token, url }: StatusOptions): null;
