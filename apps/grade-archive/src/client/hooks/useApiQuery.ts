import { useCallback, useEffect, useState } from "react";

export type QueryState<T> =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: Error }
  | { readonly status: "success"; readonly data: T };

export function useApiQuery<T>(loader: () => Promise<T>) {
  const [version, setVersion] = useState(0);
  const [state, setState] = useState<QueryState<T>>({ status: "loading" });

  useEffect(() => {
    let active = true;
    setState({ status: "loading" });
    loader().then(
      (data) => { if (active) setState({ status: "success", data }); },
      (error: unknown) => {
        if (active) setState({
          status: "error",
          error: error instanceof Error ? error : new Error(String(error)),
        });
      },
    );
    return () => { active = false; };
  }, [loader, version]);

  const reload = useCallback(() => setVersion((current) => current + 1), []);
  return { state, reload };
}
