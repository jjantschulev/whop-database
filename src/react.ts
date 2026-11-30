import { useEffect, useState } from "react";
import type { DatabaseError, Document, Query } from "./index.js";

export type LiveQuery<Data> = { documents: Document<Data>[]; loading: boolean; error: DatabaseError | null };

/** The live result of a query. It updates after each change. Pass null to wait, for example until the user signs in. */
export function useQuery<Data>(query: Query<Data> | null): LiveQuery<Data> {
  const [state, setState] = useState<LiveQuery<Data>>({ documents: [], loading: query !== null, error: null });
  const key = query?.key() ?? null;

  useEffect(() => {
    if (!query) return setState({ documents: [], loading: false, error: null });
    setState((current) => ({ ...current, loading: true, error: null }));
    return query.subscribe(
      (documents) => setState({ documents, loading: false, error: null }),
      (error) => setState({ documents: [], loading: false, error }),
    );
  }, [key]);

  return state;
}
