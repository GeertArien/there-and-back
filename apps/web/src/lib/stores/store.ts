import { useSyncExternalStore } from "react";

/**
 * A framework-free store: immutable state plus subscribe/notify, for the
 * little client-only state there is (settings, toasts). Server data lives in
 * TanStack Query (lib/queries). Components read a store with {@link useStore};
 * tests use the class directly, without React.
 */
export class Store<S extends object> {
  #state: S;
  readonly #listeners = new Set<() => void>();

  constructor(initial: S) {
    this.#state = initial;
  }

  get state(): S {
    return this.#state;
  }

  protected setState(patch: Partial<S>): void {
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  getSnapshot = (): S => this.#state;
}

/**
 * Subscribe a component to a store. With a selector it re-renders only when
 * the selected value changes (by `Object.is`), so the selector must return a
 * primitive or an object taken from the state, never a freshly built one.
 */
export function useStore<S extends object>(store: Store<S>): S;
export function useStore<S extends object, T>(store: Store<S>, selector: (state: S) => T): T;
export function useStore<S extends object, T>(store: Store<S>, selector?: (state: S) => T): S | T {
  const read: () => S | T = selector ? () => selector(store.getSnapshot()) : store.getSnapshot;
  return useSyncExternalStore(store.subscribe, read, read);
}
