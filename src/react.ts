import { createContext, createElement, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Database, type DatabaseError, type Document, type Group, type Grouped, type Presence, type Query, type Room } from "./index.js";
import { watchStatus, type StatusOptions } from "./status.js";

export type LiveQuery<Data> = { documents: Document<Data>[]; loading: boolean; error: DatabaseError | null };
export type LiveValue<Value> = { value: Value; loading: boolean; error: DatabaseError | null };

/** Follows something live for as long as the component is mounted and `key` stays the same. */
function useLive<Value>(key: string | null, initial: Value, start: (set: (value: Value) => void, fail: (error: DatabaseError) => void) => () => void): LiveValue<Value> {
  const [state, setState] = useState<LiveValue<Value>>({ value: initial, loading: key !== null, error: null });

  useEffect(() => {
    if (key === null) return setState({ value: initial, loading: false, error: null });
    setState((current) => ({ ...current, loading: true, error: null }));
    return start(
      (value) => setState({ value, loading: false, error: null }),
      (error) => setState({ value: initial, loading: false, error }),
    );
  }, [key]);

  return state;
}

/** The live result of a query. It updates after each change. Pass null to wait, for example until the user signs in. */
export function useQuery<Data>(query: Query<Data> | null): LiveQuery<Data> {
  const { value, loading, error } = useLive<Document<Data>[]>(query?.key() ?? null, [], (set, fail) => query!.subscribe(set, fail));
  return { documents: value, loading, error };
}

/** The live number of documents that match a query. */
export function useCount<Data>(query: Query<Data> | null): LiveValue<number> {
  return useLive(query ? `count:${query.key()}` : null, 0, (set, fail) => query!.subscribeCount(set, fail));
}

/** The live count for each value of a field: `useGroupCount(answers.where("question", "==", id), "choice")`. */
export function useGroupCount<Data>(query: Query<Data> | null, field: string): LiveValue<Group[]> {
  return useLive<Group[]>(query ? `group:${field}:${query.key()}` : null, [], (set, fail) => (query!.groupBy(field) as Grouped).subscribeCount(set, fail));
}

/**
 * Who is in a room, live. With a `state`, this user is in the room while the component is mounted.
 * A change to `state` is sent when its JSON text changes.
 */
export function usePresence<State>(presence: Presence<State> | null, state?: State): Room<State> & { error: DatabaseError | null } {
  const { value, error } = useLive<Room<State>>(presence ? `${presence.room}:${JSON.stringify(state)}` : null, { count: 0, members: [] }, (set, fail) => presence!.subscribe(set, state, fail));
  return { ...value, error };
}

const DatabaseContext = createContext<Database | null>(null);

/**
 * Required. Wrap the whole app in it one time, in the root layout. It sets up the app's database for the browser:
 * `useDatabase()` gives the client to every component below it. `token` identifies the signed-in user.
 */
export function DatabaseProvider({ appId, token, url, children }: StatusOptions & { children?: ReactNode }) {
  const latestToken = useRef(token);
  latestToken.current = token;
  const currentToken = () => (typeof latestToken.current === "function" ? latestToken.current() : (latestToken.current ?? null));
  const [database] = useState(() => new Database({ appId, token: currentToken, url }));
  useEffect(() => watchStatus({ appId, token: currentToken, url }), [appId]);
  return createElement(DatabaseContext.Provider, { value: database }, children);
}

/** The app's database, in a component below `DatabaseProvider`. */
export function useDatabase(): Database {
  const database = useContext(DatabaseContext);
  if (!database) throw new Error("useDatabase() needs <DatabaseProvider>. Wrap the whole app in it, in the root layout.");
  return database;
}

/** Use `DatabaseProvider`. This stays so that a site built with version 0.2 still builds. */
export function DatabaseStatus({ appId, token, url }: StatusOptions): null {
  useEffect(() => watchStatus({ appId, token, url }), [appId]);
  return null;
}
