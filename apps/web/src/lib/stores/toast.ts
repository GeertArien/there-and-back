import { Store } from "./store";

/** Quiet one-line notices at the bottom of the screen. Mounted once via <Toaster />. */

export type ToastKind = "info" | "error";

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
  action?: ToastAction;
}

export interface ToastState {
  items: Toast[];
  /**
   * Pixels at the bottom of the screen that toasts must keep clear of: the
   * assistant's message box, or a bottom sheet with its action, while one is
   * open. 0 when nothing is there.
   */
  clearance: number;
}

/** Never more than this many on screen: the oldest makes room. */
export const MAX_TOASTS = 3;

export interface ToastTimers {
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
}

const realTimers: ToastTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export class ToastStore extends Store<ToastState> {
  #seq = 0;
  readonly #timers = new Map<number, unknown>();
  readonly #keepClear = new Map<string, number>();

  constructor(private readonly timers: ToastTimers = realTimers) {
    super({ items: [], clearance: 0 });
  }

  #push(kind: ToastKind, message: string, ms: number, action?: ToastAction): number {
    const items = this.state.items;
    const last = items.at(-1);
    // The same notice again right after itself (a burst of identical live
    // changes, an error repeated by a retry): one toast, shown a while longer.
    if (last && last.kind === kind && last.message === message && last.action?.label === action?.label) {
      const updated: Toast = { ...last, ...(action ? { action } : {}) };
      this.setState({ items: [...items.slice(0, -1), updated] });
      this.#expire(last.id, ms);
      return last.id;
    }
    const id = ++this.#seq;
    const next = [...items, { id, kind, message, ...(action ? { action } : {}) }];
    for (const dropped of next.slice(0, -MAX_TOASTS)) this.#forget(dropped.id);
    this.setState({ items: next.slice(-MAX_TOASTS) });
    this.#expire(id, ms);
    return id;
  }

  #expire(id: number, ms: number): void {
    this.#forget(id);
    if (ms > 0) this.#timers.set(id, this.timers.set(() => this.dismiss(id), ms));
  }

  #forget(id: number): void {
    if (this.#timers.has(id)) this.timers.clear(this.#timers.get(id));
    this.#timers.delete(id);
  }

  info(message: string, action?: ToastAction): number {
    return this.#push("info", message, action ? 6000 : 4000, action);
  }

  error(message: string): number {
    return this.#push("error", message, 6000);
  }

  dismiss(id: number): void {
    this.#forget(id);
    if (this.state.items.some((t) => t.id === id)) {
      this.setState({ items: this.state.items.filter((t) => t.id !== id) });
    }
  }

  /**
   * Something at the bottom of the screen (by `key`) takes `px` of it: toasts
   * sit above the highest such thing. 0 (or {@link release}) gives it back.
   */
  keepClear(key: string, px: number): void {
    if (px > 0) this.#keepClear.set(key, Math.ceil(px));
    else this.#keepClear.delete(key);
    const clearance = Math.max(0, ...this.#keepClear.values());
    if (clearance !== this.state.clearance) this.setState({ clearance });
  }

  release(key: string): void {
    this.keepClear(key, 0);
  }
}

export const toast = new ToastStore();
