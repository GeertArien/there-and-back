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

export class ToastStore extends Store<{ items: Toast[] }> {
  #seq = 0;

  constructor() {
    super({ items: [] });
  }

  #push(kind: ToastKind, message: string, ms: number, action?: ToastAction): number {
    const id = ++this.#seq;
    // At most three at a time: the oldest makes room.
    const items = [...this.state.items, { id, kind, message, ...(action ? { action } : {}) }].slice(-3);
    this.setState({ items });
    if (ms > 0) setTimeout(() => this.dismiss(id), ms);
    return id;
  }

  info(message: string, action?: ToastAction): number {
    return this.#push("info", message, action ? 6000 : 4000, action);
  }

  error(message: string): number {
    return this.#push("error", message, 6000);
  }

  dismiss(id: number): void {
    if (this.state.items.some((t) => t.id === id)) {
      this.setState({ items: this.state.items.filter((t) => t.id !== id) });
    }
  }
}

export const toast = new ToastStore();
