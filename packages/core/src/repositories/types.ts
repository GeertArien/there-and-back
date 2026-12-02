// The record shapes the repositories hand to the services. They are plain
// TypeScript, not Prisma's generated types, so the services never see the ORM
// and a different database only means new repository implementations.

export type TransportMode = "car" | "bicycle";
export type CreatedBy = "person" | "ai";

/** The trip's own fields: what update_brief edits and what undo restores. */
export interface TripFields {
  title: string;
  brief: string;
  /** UTC midnight of a plain date. */
  startDate: Date | null;
  originName: string | null;
  originLat: number | null;
  originLon: number | null;
  transportMode: TransportMode;
  totalNights: number | null;
  maxDriveHoursPerLeg: number | null;
  paceRules: string;
  interests: string[];
  constraints: string[];
}

export interface TripRecord extends TripFields {
  id: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface IdeaRecord {
  id: string;
  stopId: string;
  title: string;
  note: string;
  link: string | null;
  bookAhead: boolean;
  position: number;
  createdAt: Date;
}

export interface StopRecord {
  id: string;
  itineraryId: string;
  placeName: string;
  lat: number;
  lon: number;
  nights: number;
  position: number;
  reason: string;
  createdAt: Date;
  /** Ordered by position. */
  ideas: IdeaRecord[];
}

export interface ItineraryRecord {
  id: string;
  tripId: string;
  name: string;
  theme: string;
  chosen: boolean;
  copiedFromId: string | null;
  createdBy: CreatedBy;
  position: number;
  createdAt: Date;
  /** Ordered by position. */
  stops: StopRecord[];
}

export interface NewIdea {
  title: string;
  note?: string;
  link?: string | null;
  bookAhead?: boolean;
}

export interface NewStop {
  placeName: string;
  lat: number;
  lon: number;
  nights: number;
  reason?: string;
  ideas?: NewIdea[];
}

export interface NewItinerary {
  tripId: string;
  name: string;
  theme: string;
  createdBy: CreatedBy;
  copiedFromId?: string | null;
  /** In order; positions are given from 0. */
  stops: NewStop[];
}

export interface ChangeRecord {
  id: string;
  seq: number;
  tripId: string;
  actorKind: CreatedBy;
  actorLabel: string;
  action: string;
  summary: string;
  before: unknown;
  after: unknown;
  undoneAt: Date | null;
  createdAt: Date;
}

export interface NewChange {
  tripId: string;
  actorKind: CreatedBy;
  actorLabel: string;
  action: string;
  summary: string;
  before: unknown;
  after: unknown;
}

export interface TripRepository {
  /** Newest first. */
  list(): Promise<TripRecord[]>;
  findById(id: string): Promise<TripRecord | null>;
  create(fields: TripFields): Promise<TripRecord>;
  update(id: string, fields: Partial<TripFields>): Promise<TripRecord>;
}

export interface ItineraryRepository {
  /** The trip's itineraries in position order, with stops and ideas. */
  listByTrip(tripId: string): Promise<ItineraryRecord[]>;
  findById(id: string): Promise<ItineraryRecord | null>;
  findStop(id: string): Promise<StopRecord | null>;
  findIdea(id: string): Promise<IdeaRecord | null>;
  /** One past the highest itinerary position in the trip. */
  nextPosition(tripId: string): Promise<number>;
  create(data: NewItinerary & { position: number }): Promise<ItineraryRecord>;
  update(id: string, data: { name?: string; theme?: string; chosen?: boolean }): Promise<void>;
  delete(id: string): Promise<void>;

  createStop(itineraryId: string, data: NewStop & { position: number }): Promise<StopRecord>;
  updateStop(
    id: string,
    data: { placeName?: string; lat?: number; lon?: number; nights?: number; reason?: string },
  ): Promise<void>;
  /**
   * Puts exactly these stops, in this order, into the itinerary with
   * positions 0..n-1. A stop from another itinerary moves here on its own
   * row, so its id and ideas stay.
   */
  placeStops(itineraryId: string, orderedStopIds: string[]): Promise<void>;
  deleteStop(id: string): Promise<void>;

  createIdea(stopId: string, data: NewIdea & { position: number }): Promise<IdeaRecord>;
  updateIdea(
    id: string,
    data: { title?: string; note?: string; link?: string | null; bookAhead?: boolean },
  ): Promise<void>;
  /** Positions 0..n-1 in this order. */
  placeIdeas(stopId: string, orderedIdeaIds: string[]): Promise<void>;
  deleteIdea(id: string): Promise<void>;

  /**
   * Puts itineraries back exactly as given, with their original ids: a null
   * entry means the itinerary did not exist and is deleted; any other entry
   * replaces the current itinerary row, its stops and their ideas.
   */
  restore(entries: Array<{ id: string; itinerary: ItineraryRecord | null }>): Promise<void>;
}

/** The few fields of a change the live feed needs, without the snapshots. */
export interface ChangeMark {
  id: string;
  seq: number;
  actorKind: CreatedBy;
  actorLabel: string;
  summary: string;
  undoneAt: Date | null;
}

/** Where a trip's change log stands, and what moved since a given point. */
export interface ChangeActivityRecord {
  /** The highest seq of the trip's changes; 0 with none. */
  maxSeq: number;
  /** The newest undoneAt of the trip's changes; null when nothing was undone. */
  lastUndoneAt: Date | null;
  /** Changes newer than `since.seq` or undone after `since.undoneAt`, by seq; empty without `since`. */
  changes: ChangeMark[];
}

export interface ChangeRepository {
  create(data: NewChange): Promise<ChangeRecord>;
  findById(id: string): Promise<ChangeRecord | null>;
  /** Newest first. */
  listByTrip(tripId: string, limit: number): Promise<ChangeRecord[]>;
  /** Changes of the trip that are not undone, newer than `afterSeq`, oldest first. */
  listLiveAfter(tripId: string, afterSeq: number): Promise<ChangeRecord[]>;
  /** The newest change of the trip that is not undone. */
  newestLive(tripId: string): Promise<ChangeRecord | null>;
  markUndone(id: string, at: Date): Promise<void>;
  /**
   * Cheap enough to poll: how far the trip's log has got, and with `since`
   * the changes made or undone after that point. The server uses it to
   * notice writes by another process (decision 12).
   */
  activity(tripId: string, since?: { seq: number; undoneAt: Date | null }): Promise<ChangeActivityRecord>;
}

export interface Repositories {
  trips: TripRepository;
  itineraries: ItineraryRepository;
  changes: ChangeRepository;
}

/** The repositories plus a way to run several calls as one transaction. */
export interface Store extends Repositories {
  /** Runs `work` in one transaction: every write in it happens, or none does. */
  transaction<T>(work: (repos: Repositories) => Promise<T>): Promise<T>;
}
