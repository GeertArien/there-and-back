import {
  MutationObserver,
  QueryObserver,
  type MutationOptions,
  type QueryClient,
  type QueryKey,
  type QueryObserverOptions,
  type QueryObserverResult,
} from "@tanstack/react-query";

/** Watch a query as a mounted component would (React-free, as in clock-compass). */
export function observe<TData, TKey extends QueryKey>(
  client: QueryClient,
  options: QueryObserverOptions<TData, Error, TData, TData, TKey>,
) {
  const observer = new QueryObserver(client, options);
  const unsubscribe = observer.subscribe(() => {});
  return { observer, unsubscribe };
}

/** Resolve once the observed query has stopped fetching. */
export async function settled<R extends Pick<QueryObserverResult, "isFetching" | "isPending">>(observer: {
  getCurrentResult(): R;
}): Promise<R> {
  for (;;) {
    const result = observer.getCurrentResult();
    if (!result.isFetching && !result.isPending) return result;
    await new Promise((r) => setTimeout(r, 0));
  }
}

/** Run one mutation as useMutation would; resolves when it settles, failure included. */
export function run<TData, TVariables, TContext>(
  client: QueryClient,
  options: MutationOptions<TData, Error, TVariables, TContext>,
  variables: TVariables,
): Promise<void> {
  return new MutationObserver(client, options).mutate(variables).then(
    () => {},
    () => {},
  );
}
