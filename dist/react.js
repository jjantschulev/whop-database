import { useEffect, useState } from "react";
/** The live result of a query. It updates after each change. Pass null to wait, for example until the user signs in. */
export function useQuery(query) {
    const [state, setState] = useState({ documents: [], loading: query !== null, error: null });
    const key = query?.key() ?? null;
    useEffect(() => {
        if (!query)
            return setState({ documents: [], loading: false, error: null });
        setState((current) => ({ ...current, loading: true, error: null }));
        return query.subscribe((documents) => setState({ documents, loading: false, error: null }), (error) => setState({ documents: [], loading: false, error }));
    }, [key]);
    return state;
}
