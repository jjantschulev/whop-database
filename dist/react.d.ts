import type { DatabaseError, Document, Query } from "./index.js";
export type LiveQuery<Data> = {
    documents: Document<Data>[];
    loading: boolean;
    error: DatabaseError | null;
};
/** The live result of a query. It updates after each change. Pass null to wait, for example until the user signs in. */
export declare function useQuery<Data>(query: Query<Data> | null): LiveQuery<Data>;
