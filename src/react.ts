import { useEffect, useState } from "react";
import type { DatabaseError, Document, Group, Grouped, Presence, Query, Room } from "./index.js";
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

/**
 * Mount it once, in the root layout of the site. It shows the notice of the database's plan when there is one:
 * to the signed-in owner near a limit, and to everyone when a limit is reached. It renders nothing itself.
 */
export function DatabaseStatus({ appId, token, url }: StatusOptions): null {
  useEffect(() => watchStatus({ appId, token, url }), [appId]);
  return null;
}
