// The background work for places (decision 56): a place's region and
// country when its lookup did not give them (coordinates typed in, a move,
// places from before regions existed), and its pictures. Started by the
// server after it listens, never blocking the start:
//
// - at start, every place of every trip is looked at once;
// - after every change or undo in this process, the places of that trip;
// - reads queue what they find missing (see PlaceImageService.forPlaces).
//
// This is a data fill, like a migration, not anyone's change: it writes no
// change-log row and sends no change event (nothing to undo, nothing to
// announce). When something lands, the trip gets a refresh event, so open
// clients refetch quietly.
import type { Geocoder } from "../geo/types.js";
import { GeoUnavailableError } from "../geo/types.js";
import type { PlaceRow, Store } from "../repositories/types.js";
import { RetryLater, type BackgroundQueue } from "./background.js";
import type { TripEvents } from "./events.js";
import type { PlaceImageService } from "./place-images.js";

export interface PlaceBackgroundOptions {
  log?: (line: string) => void;
  /** How often every place is looked at again, for lookups whose retry is due. Default 15 min. */
  rescanMs?: number;
  now?: () => number;
}

export class PlaceBackground {
  /** Places whose region lookup failed: asked again once their pause is over. */
  private readonly regionRetry: RetryLater;
  private unsubscribe: (() => void) | null = null;
  private rescan: NodeJS.Timeout | null = null;

  constructor(
    private readonly store: Store,
    private readonly geocoder: Geocoder | null,
    private readonly images: PlaceImageService,
    private readonly events: TripEvents,
    private readonly queue: BackgroundQueue,
    private readonly options: PlaceBackgroundOptions = {},
  ) {
    this.regionRetry = new RetryLater(options.now ?? Date.now);
  }

  /**
   * Starts the queue, follows changes, and queues what every place still
   * needs. Resolves once the places are read, not when the lookups are done.
   */
  async start(): Promise<void> {
    if (this.unsubscribe) return;
    this.queue.start();
    this.unsubscribe = this.events.subscribe((e) => void this.scanTrip(e.tripId));
    // Lookups that failed (a busy or unreachable service) are due again
    // after a pause; a quiet trip has no reads or changes to notice that.
    this.rescan = setInterval(() => void this.scanAll(), this.options.rescanMs ?? 15 * 60 * 1000);
    this.rescan.unref();
    this.scan(await this.store.places.listAllRows());
  }

  stop(): void {
    if (this.rescan) clearInterval(this.rescan);
    this.rescan = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.queue.stop();
  }

  /** Resolves when the queue has nothing left (tests, shutdown). */
  idle(): Promise<void> {
    return this.queue.idle();
  }

  private async scanAll(): Promise<void> {
    try {
      this.scan(await this.store.places.listAllRows());
    } catch (err) {
      this.options.log?.(`places: could not read the places for the background lookups: ${(err as Error).message}`);
    }
  }

  private async scanTrip(tripId: string): Promise<void> {
    try {
      this.scan(await this.store.places.listByTrip(tripId));
    } catch (err) {
      this.options.log?.(`places: could not read trip ${tripId} for the background lookups: ${(err as Error).message}`);
    }
  }

  private scan(places: PlaceRow[]): void {
    for (const p of places) {
      if (p.regionSource === "") this.scheduleRegion(p);
    }
    // Reading the pictures queues the missing ones; the answer is not needed.
    void this.images.forPlaces(places).catch((err: unknown) => {
      this.options.log?.(`places: could not read the picture cache: ${(err as Error).message}`);
    });
  }

  private scheduleRegion(p: PlaceRow): void {
    if (!this.geocoder || this.regionRetry.waiting(p.id)) return;
    const geocoder = this.geocoder;
    this.queue.add(`region|${p.id}`, async () => {
      // Read again: it may have moved, been edited or deleted while waiting.
      const place = await this.store.places.findById(p.id);
      if (!place || place.regionSource !== "") return;
      let found;
      try {
        found = await geocoder.reverse(place.lat, place.lon);
      } catch (err) {
        if (!(err instanceof GeoUnavailableError)) throw err;
        const wait = this.regionRetry.failed(place.id);
        this.options.log?.(
          `places: no region for ${place.name} for now (trying again in ${Math.round(wait / 60_000)} min): ${err.message}`,
        );
        return;
      }
      // Nothing there (the open sea) is an answer too: "" and not asked again.
      // In the store's transaction queue, like every write: a write beside an
      // open SQLite transaction can deadlock with it until both time out.
      const filled = await this.store.transaction((repos) =>
        repos.places.fillRegion(
          place.id,
          { lat: place.lat, lon: place.lon },
          { region: found?.region ?? "", country: found?.countryName ?? "" },
        ),
      );
      if (filled) this.events.emitRefresh({ tripId: place.tripId, reason: "place-details" });
    });
  }
}
