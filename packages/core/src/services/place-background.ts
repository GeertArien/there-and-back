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
import type { BackgroundQueue } from "./background.js";
import type { TripEvents } from "./events.js";
import type { PlaceImageService } from "./place-images.js";

export interface PlaceBackgroundOptions {
  log?: (line: string) => void;
}

export class PlaceBackground {
  /** Places whose region lookup failed since start; tried again at the next start. */
  private readonly failedRegions = new Set<string>();
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly store: Store,
    private readonly geocoder: Geocoder | null,
    private readonly images: PlaceImageService,
    private readonly events: TripEvents,
    private readonly queue: BackgroundQueue,
    private readonly options: PlaceBackgroundOptions = {},
  ) {}

  /**
   * Starts the queue, follows changes, and queues what every place still
   * needs. Resolves once the places are read, not when the lookups are done.
   */
  async start(): Promise<void> {
    if (this.unsubscribe) return;
    this.queue.start();
    this.unsubscribe = this.events.subscribe((e) => void this.scanTrip(e.tripId));
    this.scan(await this.store.places.listAllRows());
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.queue.stop();
  }

  /** Resolves when the queue has nothing left (tests, shutdown). */
  idle(): Promise<void> {
    return this.queue.idle();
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
    if (!this.geocoder || this.failedRegions.has(p.id)) return;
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
        this.failedRegions.add(place.id);
        this.options.log?.(`places: no region for ${place.name} for now: ${err.message}`);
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
