import { createContext, createElement, useContext, useEffect, useRef, useState } from "react";
import { Database } from "./index.js";
import { watchStatus } from "./status.js";
/** Follows something live for as long as the component is mounted and `key` stays the same. */
function useLive(key, initial, start) {
    const [state, setState] = useState({ value: initial, loading: key !== null, error: null });
    useEffect(() => {
        if (key === null)
            return setState({ value: initial, loading: false, error: null });
        setState((current) => ({ ...current, loading: true, error: null }));
        return start((value) => setState({ value, loading: false, error: null }), (error) => setState({ value: initial, loading: false, error }));
    }, [key]);
    return state;
}
/** The live result of a query. It updates after each change. Pass null to wait, for example until the user signs in. */
export function useQuery(query) {
    const { value, loading, error } = useLive(query?.key() ?? null, [], (set, fail) => query.subscribe(set, fail));
    return { documents: value, loading, error };
}
/** The live number of documents that match a query. */
export function useCount(query) {
    return useLive(query ? `count:${query.key()}` : null, 0, (set, fail) => query.subscribeCount(set, fail));
}
/** The live count for each value of a field: `useGroupCount(answers.where("question", "==", id), "choice")`. */
export function useGroupCount(query, field) {
    return useLive(query ? `group:${field}:${query.key()}` : null, [], (set, fail) => query.groupBy(field).subscribeCount(set, fail));
}
/**
 * Who is in a room, live. With a `state`, this user is in the room while the component is mounted.
 * A change to `state` is sent when its JSON text changes.
 */
export function usePresence(presence, state) {
    const { value, error } = useLive(presence ? `${presence.room}:${JSON.stringify(state)}` : null, { count: 0, members: [] }, (set, fail) => presence.subscribe(set, state, fail));
    return { ...value, error };
}
const DatabaseContext = createContext(null);
/**
 * Required. Wrap the whole app in it one time, in the root layout. It sets up the app's database for the browser:
 * `useDatabase()` gives the client to every component below it. `token` identifies the signed-in user.
 */
export function DatabaseProvider({ appId, token, url, children }) {
    const latestToken = useRef(token);
    latestToken.current = token;
    const currentToken = () => (typeof latestToken.current === "function" ? latestToken.current() : (latestToken.current ?? null));
    const [database] = useState(() => new Database({ appId, token: currentToken, url }));
    useEffect(() => watchStatus({ appId, token: currentToken, url }), [appId]);
    return createElement(DatabaseContext.Provider, { value: database }, children);
}
/** The app's database, in a component below `DatabaseProvider`. */
export function useDatabase() {
    const database = useContext(DatabaseContext);
    if (!database)
        throw new Error("useDatabase() needs <DatabaseProvider>. Wrap the whole app in it, in the root layout.");
    return database;
}
/** Use `DatabaseProvider`. This stays so that a site built with version 0.2 still builds. */
export function DatabaseStatus({ appId, token, url }) {
    useEffect(() => watchStatus({ appId, token, url }), [appId]);
    return null;
}
