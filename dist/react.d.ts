import { type ReactNode } from "react";
import { Database, type DatabaseError, type Document, type Group, type Presence, type Query, type Room } from "./index.js";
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
 * Required. Wrap the whole app in it one time, in the root layout. It sets up the app's database for the browser:
 * `useDatabase()` gives the client to every component below it. `token` identifies the signed-in user.
 */
export declare function DatabaseProvider({ appId, token, url, children }: StatusOptions & {
    children?: ReactNode;
}): import("react").FunctionComponentElement<import("react").ProviderProps<Database | null>>;
/** The app's database, in a component below `DatabaseProvider`. */
export declare function useDatabase(): Database;
/** Use `DatabaseProvider`. This stays so that a site built with version 0.2 still builds. */
export declare function DatabaseStatus({ appId, token, url }: StatusOptions): null;
