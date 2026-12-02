// The − / + nights stepper sends as few requests as it can without losing a
// tap: taps change a local count at once, and the count goes to the server
// once the taps pause. One request per stop is in flight at a time; taps
// made meanwhile go in one more request when it is back. A count that ends
// where the server already is sends nothing.

export const NIGHTS_DELAY_MS = 600;

interface Entry {
  /** What the server had when the taps started, or after the last request. */
  base: number;
  /** What the screen shows. */
  target: number;
  timer: unknown;
  inFlight: boolean;
  /** The stop's name, for the request's notice. */
  label: string;
}

export interface NightsBatcherOptions {
  /** Sends one stop's count; resolves once the server has it (and the screen refetched). */
  send: (stopId: string, nights: number, label: string) => Promise<unknown>;
  /** The shown counts changed. */
  onChange?: () => void;
  delayMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export class NightsBatcher {
  readonly #entries = new Map<string, Entry>();
  readonly #options: Required<Omit<NightsBatcherOptions, "send" | "onChange">> & NightsBatcherOptions;
  #version = 0;
  readonly #listeners = new Set<() => void>();

  constructor(options: NightsBatcherOptions) {
    this.#options = {
      delayMs: NIGHTS_DELAY_MS,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      ...options,
    };
  }

  /** Changes on every change of a shown count: the snapshot for `useSyncExternalStore`. */
  getVersion = (): number => this.#version;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** The count to show: the local one while taps are on their way, else the server's. */
  value(stopId: string, server: number): number {
    return this.#entries.get(stopId)?.target ?? server;
  }

  /** Whether this stop has taps not yet confirmed by the server. */
  busy(stopId: string): boolean {
    return this.#entries.has(stopId);
  }

  /** One tap: +1 or −1, never below one night. */
  step(stopId: string, server: number, delta: 1 | -1, label = ""): void {
    let entry = this.#entries.get(stopId);
    if (!entry) {
      entry = { base: server, target: server, timer: null, inFlight: false, label };
      this.#entries.set(stopId, entry);
    }
    const next = Math.max(1, entry.target + delta);
    if (next === entry.target) return;
    entry.target = next;
    this.#changed();
    this.#schedule(stopId, entry);
  }

  /** Stops every timer; nothing more is sent. */
  dispose(): void {
    for (const entry of this.#entries.values()) {
      if (entry.timer !== null) this.#options.clearTimer(entry.timer);
    }
    this.#entries.clear();
  }

  #schedule(stopId: string, entry: Entry): void {
    if (entry.timer !== null) this.#options.clearTimer(entry.timer);
    entry.timer = this.#options.setTimer(() => {
      entry.timer = null;
      this.#flush(stopId, entry);
    }, this.#options.delayMs);
  }

  #flush(stopId: string, entry: Entry): void {
    // A request is out: the taps since wait for it, then go in the next one.
    if (entry.inFlight) return;
    if (entry.target === entry.base) {
      this.#entries.delete(stopId);
      this.#changed();
      return;
    }
    const sent = entry.target;
    entry.inFlight = true;
    this.#options.send(stopId, sent, entry.label).then(
      () => {
        entry.inFlight = false;
        entry.base = sent;
        if (this.#entries.get(stopId) !== entry) return;
        if (entry.target === sent) {
          this.#entries.delete(stopId);
          this.#changed();
        } else if (entry.timer === null) {
          this.#flush(stopId, entry);
        }
      },
      () => {
        // The error is a toast (the mutation's); the count goes back to the server's.
        entry.inFlight = false;
        if (entry.timer !== null) this.#options.clearTimer(entry.timer);
        if (this.#entries.get(stopId) === entry) this.#entries.delete(stopId);
        this.#changed();
      },
    );
  }

  #changed(): void {
    this.#version += 1;
    this.#options.onChange?.();
    for (const listener of this.#listeners) listener();
  }
}
