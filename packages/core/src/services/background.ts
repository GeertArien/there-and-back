// One polite queue for the lookups that run in the background (decision
// 55): a place's region and country, and its pictures. Jobs run one at a
// time, in the order they were added, so the providers see one request at a
// time from this app (Nominatim asks for at most one a second, and its
// limiter spaces them). A job with the key of one that is waiting or
// running is not added twice.
//
// The queue does nothing until `start()`: only the server starts it. Tests
// and the stdio MCP program read what is cached and never wait on the
// network; the server fills in what is missing when it next reads or starts.

export type Job = () => Promise<void>;

export class BackgroundQueue {
  private readonly waiting = new Map<string, Job>();
  private running: string | null = null;
  private drained: Promise<void> = Promise.resolve();
  private release: (() => void) | null = null;
  private started = false;

  constructor(private readonly onError: (key: string, error: unknown) => void = () => {}) {}

  get isStarted(): boolean {
    return this.started;
  }

  start(): void {
    this.started = true;
    this.pump();
  }

  /** Stops taking jobs; the one running finishes. */
  stop(): void {
    this.started = false;
    this.waiting.clear();
  }

  /** Whether a job with this key is waiting or running. */
  has(key: string): boolean {
    return this.running === key || this.waiting.has(key);
  }

  /** Adds a job unless one with the key is already there. False while the queue is not started. */
  add(key: string, job: Job): boolean {
    if (!this.started) return false;
    if (this.has(key)) return true;
    this.waiting.set(key, job);
    this.pump();
    return true;
  }

  /** Resolves once nothing is waiting or running (for tests and a clean shutdown). */
  idle(): Promise<void> {
    return this.drained;
  }

  private pump(): void {
    if (this.running !== null) return;
    const next = this.waiting.entries().next();
    if (next.done || !this.started) {
      this.release?.();
      this.release = null;
      return;
    }
    if (!this.release) this.drained = new Promise((resolve) => (this.release = resolve));
    const [key, job] = next.value;
    this.waiting.delete(key);
    this.running = key;
    void (async () => {
      try {
        await job();
      } catch (err) {
        this.onError(key, err);
      } finally {
        this.running = null;
        this.pump();
      }
    })();
  }
}
