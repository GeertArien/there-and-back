// The record shapes the repositories hand to the services. They are plain
// TypeScript, not Prisma's generated types, so the services never see the ORM
// and a different database only means new repository implementations.
import type { ImageCacheRepository } from "../images/cache.js";
import type { IdeaKind } from "../services/idea-kinds.js";
import type { ConversationRepository } from "./conversation-repository.js";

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
  placeId: string;
  title: string;
  note: string;
  link: string | null;
  /** Decision 58. */
  kind: IdeaKind;
  bookAhead: boolean;
  position: number;
  createdAt: Date;
}

export interface CommentRecord {
  id: string;
  placeId: string;
  authorKind: CreatedBy;
  authorLabel: string;
  text: string;
  createdAt: Date;
  updatedAt: Date;
}

/** What a place's own row holds besides its ids and timestamps. */
export interface PlaceFields {
  name: string;
  /** Rounded to 5 decimals. */
  lat: number;
  lon: number;
  description: string;
  /** 0 to 3 (decision 56). */
  stars: number;
  /** For grouping; "" when unknown. */
  region: string;
  /** The country's name in English; "" when unknown. */
  country: string;
  /** "" = not looked up yet, "lookup" = from the geocoder, "manual" = typed by a person. */
  regionSource: RegionSource;
  /** One of the provider's picture URLs, chosen as the cover; null = the provider's first. */
  coverImageUrl: string | null;
  /** Picture URLs a person hid. */
  hiddenImageUrls: string[];
}

export type RegionSource = "" | "lookup" | "manual";

export interface PlaceRow extends PlaceFields {
  id: string;
  tripId: string;
  createdAt: Date;
  updatedAt: Date;
}

/** A place with everything attached to it. */
export interface PlaceRecord extends PlaceRow {
  /** Ordered by position. */
  ideas: IdeaRecord[];
  /** Oldest first. */
  comments: CommentRecord[];
}

/** A place as a stop carries it: the ideas, but only the number of comments. */
export interface StopPlace extends PlaceRow {
  /** Ordered by position. */
  ideas: IdeaRecord[];
  commentsCount: number;
}

/** A stop's own row. */
export interface StopRow {
  id: string;
  itineraryId: string;
  placeId: string;
  nights: number;
  position: number;
  createdAt: Date;
}

export interface StopRecord extends StopRow {
  place: StopPlace;
}

/**
 * How a chosen connection travels (decision 59). `ferry` and `car_train`
 * carry the car; the others do not.
 */
export type ConnectionMode = "ferry" | "car_train" | "flight" | "train" | "coach" | "other";

export const CONNECTION_MODES: readonly ConnectionMode[] = ["ferry", "car_train", "flight", "train", "coach", "other"];

/** A chosen connection's own row (decision 59). */
export interface ConnectionRow {
  id: string;
  itineraryId: string;
  /** In the itinerary's one sequence of stops and connections. */
  position: number;
  fromPlaceId: string;
  toPlaceId: string;
  mode: ConnectionMode;
  name: string;
  /** Entered from a timetable; null = not known yet. */
  durationMinutes: number | null;
  nightsOnBoard: number;
  link: string | null;
  note: string;
  createdAt: Date;
}

export interface ConnectionRecord extends ConnectionRow {
  fromPlace: PlaceRow;
  toPlace: PlaceRow;
}

/** What a connection holds besides its ids, position and places. */
export interface ConnectionFields {
  mode: ConnectionMode;
  name: string;
  durationMinutes: number | null;
  nightsOnBoard: number;
  link: string | null;
  note: string;
}

export interface NewConnection extends ConnectionFields {
  fromPlaceId: string;
  toPlaceId: string;
}

/** One item of an itinerary's sequence. */
export interface ItemRef {
  type: "stop" | "connection";
  id: string;
}

/** An itinerary's own row. */
export interface ItineraryRow {
  id: string;
  tripId: string;
  name: string;
  theme: string;
  chosen: boolean;
  copiedFromId: string | null;
  createdBy: CreatedBy;
  position: number;
  createdAt: Date;
}

export interface ItineraryRecord extends ItineraryRow {
  /** Ordered by position. */
  stops: StopRecord[];
  /** Ordered by position; the positions are shared with the stops (decision 59). */
  connections: ConnectionRecord[];
}

/** An itinerary with its stop and connection rows, as undo writes them back. */
export interface ItineraryWithStopRows extends ItineraryRow {
  stops: StopRow[];
  connections: ConnectionRow[];
}

/** One stop that uses a place, and the itinerary it is in. */
export interface PlaceUse {
  placeId: string;
  stopId: string;
  nights: number;
  stopPosition: number;
  itineraryId: string;
  itineraryName: string;
  itineraryPosition: number;
}

/** One connection that starts or ends at a place, and the itinerary it is in. */
export interface PortUse {
  placeId: string;
  connectionId: string;
  connectionName: string;
  /** "from": the place is where it departs; "to": where it arrives. */
  end: "from" | "to";
  position: number;
  itineraryId: string;
  itineraryName: string;
  itineraryPosition: number;
}

export interface NewIdea {
  title: string;
  note?: string;
  link?: string | null;
  /** "other" when left out. */
  kind?: IdeaKind;
  bookAhead?: boolean;
}

export interface NewPlace {
  name: string;
  lat: number;
  lon: number;
  description?: string;
  /** From the lookup that found the place; left out, the background fill looks them up. */
  region?: string;
  country?: string;
}

export interface NewComment {
  authorKind: CreatedBy;
  authorLabel: string;
  text: string;
}

export interface NewStop {
  /** A place of the same trip. */
  placeId: string;
  nights: number;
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
  actorUserId: string | null;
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
  /** The signed-in user behind the change; absent in single-user mode. */
  actorUserId?: string | null;
  action: string;
  summary: string;
  before: unknown;
  after: unknown;
}

export interface TripRepository {
  /** Newest first. */
  list(): Promise<TripRecord[]>;
  /** The trips this user is a member of (any role), newest first. */
  listForUser(userId: string): Promise<TripRecord[]>;
  findById(id: string): Promise<TripRecord | null>;
  create(fields: TripFields): Promise<TripRecord>;
  update(id: string, fields: Partial<TripFields>): Promise<TripRecord>;
}

export interface ItineraryRepository {
  /** The trip's itineraries in position order, with stops and their places. */
  listByTrip(tripId: string): Promise<ItineraryRecord[]>;
  findById(id: string): Promise<ItineraryRecord | null>;
  findStop(id: string): Promise<StopRecord | null>;
  /** One past the highest itinerary position in the trip. */
  nextPosition(tripId: string): Promise<number>;
  create(data: NewItinerary & { position: number }): Promise<ItineraryRecord>;
  update(id: string, data: { name?: string; theme?: string; chosen?: boolean }): Promise<void>;
  delete(id: string): Promise<void>;

  createStop(itineraryId: string, data: NewStop & { position: number }): Promise<StopRecord>;
  updateStop(id: string, data: { placeId?: string; nights?: number }): Promise<void>;
  deleteStop(id: string): Promise<void>;

  findConnection(id: string): Promise<ConnectionRecord | null>;
  createConnection(itineraryId: string, data: NewConnection & { position: number }): Promise<ConnectionRecord>;
  updateConnection(id: string, data: Partial<NewConnection>): Promise<void>;
  deleteConnection(id: string): Promise<void>;

  /**
   * Puts exactly these stops and connections, in this order, into the
   * itinerary with positions 0..n-1 over both (decision 59: one sequence). A
   * stop from another itinerary moves here on its own row, so its id stays.
   */
  placeItems(itineraryId: string, ordered: ItemRef[]): Promise<void>;

  /**
   * Puts itineraries back exactly as given, with their original ids: a null
   * entry means the itinerary did not exist and is deleted; any other entry
   * replaces the current itinerary row and its stops. The places the stops
   * point at must exist.
   */
  restore(entries: Array<{ id: string; itinerary: ItineraryWithStopRows | null }>): Promise<void>;
}

export interface PlaceRepository {
  /** The trip's places with their ideas and comments, in no particular order. */
  listByTrip(tripId: string): Promise<PlaceRecord[]>;
  findById(id: string): Promise<PlaceRecord | null>;
  /** The trip's places at exactly these (rounded) coordinates. */
  findAt(tripId: string, lat: number, lon: number): Promise<PlaceRow[]>;
  /** The stops that use these places, with their itineraries. */
  uses(placeIds: string[]): Promise<PlaceUse[]>;
  /** The connections that start or end at these places, with their itineraries (decision 59). */
  portUses(placeIds: string[]): Promise<PortUse[]>;
  create(tripId: string, data: NewPlace): Promise<PlaceRecord>;
  update(id: string, data: Partial<PlaceFields>): Promise<void>;
  /** Deletes the place with its ideas and comments. No stop or connection may use it. */
  delete(id: string): Promise<void>;

  findIdea(id: string): Promise<IdeaRecord | null>;
  createIdea(placeId: string, data: NewIdea & { position: number }): Promise<IdeaRecord>;
  updateIdea(
    id: string,
    data: { title?: string; note?: string; link?: string | null; kind?: IdeaKind; bookAhead?: boolean },
  ): Promise<void>;
  /** Positions 0..n-1 in this order. */
  placeIdeas(placeId: string, orderedIdeaIds: string[]): Promise<void>;
  deleteIdea(id: string): Promise<void>;

  findComment(id: string): Promise<CommentRecord | null>;
  createComment(placeId: string, data: NewComment): Promise<CommentRecord>;
  updateComment(id: string, text: string): Promise<void>;
  deleteComment(id: string): Promise<void>;

  /**
   * Puts places back exactly as given, with their original ids: the row is
   * created or overwritten, and its ideas and comments replaced. Deleting a
   * place that did not exist is `delete`, after the stops are restored.
   */
  restore(places: PlaceRecord[]): Promise<void>;

  /** Every place of every trip, without ideas and comments: for the background lookups. */
  listAllRows(): Promise<PlaceRow[]>;
  /**
   * The background fill's write (decision 56): sets region and country from
   * a lookup, only while the place is still at these coordinates and not
   * looked up yet, and leaves updatedAt alone (it is not a change by
   * anyone). False when the place moved, was edited or is gone.
   */
  fillRegion(id: string, at: { lat: number; lon: number }, values: { region: string; country: string }): Promise<boolean>;
}


/** The few fields of a change the live feed needs, without the snapshots. */
export interface ChangeMark {
  id: string;
  seq: number;
  actorKind: CreatedBy;
  actorLabel: string;
  actorUserId: string | null;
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
  /** The newest change of the trip that is not undone, leaving out these actions. */
  newestLive(tripId: string, skipActions?: readonly string[]): Promise<ChangeRecord | null>;
  markUndone(id: string, at: Date): Promise<void>;
  /**
   * Cheap enough to poll: how far the trip's log has got, and with `since`
   * the changes made or undone after that point. The server uses it to
   * notice writes by another process (decision 12).
   */
  activity(tripId: string, since?: { seq: number; undoneAt: Date | null }): Promise<ChangeActivityRecord>;
}

// --- Users, sharing, sign-in (decision 51) -----------------------------------

export type TripRole = "owner" | "member";

export interface UserRecord {
  id: string;
  issuer: string;
  subject: string;
  username: string;
  displayName: string;
  email: string | null;
  isAdmin: boolean;
  createdAt: Date;
  lastSeenAt: Date;
}

export interface NewUser {
  issuer: string;
  subject: string;
  username: string;
  displayName: string;
  email: string | null;
  isAdmin: boolean;
}

export interface UserRepository {
  findById(id: string): Promise<UserRecord | null>;
  findBySubject(issuer: string, subject: string): Promise<UserRecord | null>;
  findByUsername(username: string): Promise<UserRecord | null>;
  /** By username. */
  list(): Promise<UserRecord[]>;
  count(): Promise<number>;
  create(data: NewUser): Promise<UserRecord>;
  update(id: string, data: Partial<Omit<NewUser, "issuer" | "subject">> & { lastSeenAt?: Date }): Promise<UserRecord>;
}

/** One user's place in one trip, with the few user fields a member list shows. */
export interface MemberRecord {
  tripId: string;
  userId: string;
  role: TripRole;
  createdAt: Date;
  username: string;
  displayName: string;
}

/** What a trip-scoped id points at: the kinds of id a tool can be given. */
export type TripRefKind = "trip" | "itinerary" | "stop" | "connection" | "place" | "idea" | "comment" | "change";

export interface MemberRepository {
  /** The owner first, then by when they joined. */
  listByTrip(tripId: string): Promise<MemberRecord[]>;
  /** The members of several trips at once (owner first per trip). */
  listByTrips(tripIds: string[]): Promise<MemberRecord[]>;
  find(tripId: string, userId: string): Promise<MemberRecord | null>;
  add(tripId: string, userId: string, role: TripRole): Promise<void>;
  remove(tripId: string, userId: string): Promise<void>;
  /** Makes this user the owner of every trip without an owner; the trips' ids. */
  adoptOwnerless(userId: string): Promise<string[]>;
  /** The trip an id of this kind belongs to; null when there is no such row. */
  tripOf(kind: TripRefKind, id: string): Promise<string | null>;
}

export interface SessionRecord {
  id: string;
  userId: string;
  createdAt: Date;
  expiresAt: Date;
}

export interface AccessTokenRecord {
  id: string;
  userId: string;
  name: string;
  createdAt: Date;
  lastUsedAt: Date | null;
}

export interface SessionRepository {
  /** `id` is the hash of the cookie value, never the value itself. */
  create(data: { id: string; userId: string; expiresAt: Date }): Promise<SessionRecord>;
  find(id: string): Promise<SessionRecord | null>;
  extend(id: string, expiresAt: Date): Promise<void>;
  delete(id: string): Promise<void>;
  deleteExpired(now: Date): Promise<number>;
}

export interface AccessTokenRepository {
  create(data: { userId: string; name: string; tokenHash: string }): Promise<AccessTokenRecord>;
  /** Newest first. */
  listByUser(userId: string): Promise<AccessTokenRecord[]>;
  findByHash(tokenHash: string): Promise<AccessTokenRecord | null>;
  touch(id: string, at: Date): Promise<void>;
  /** Deletes the user's token; false when the user has no token with this id. */
  delete(userId: string, id: string): Promise<boolean>;
}

export interface Repositories {
  trips: TripRepository;
  itineraries: ItineraryRepository;
  places: PlaceRepository;
  changes: ChangeRepository;
  users: UserRepository;
  members: MemberRepository;
  sessions: SessionRepository;
  tokens: AccessTokenRepository;
  /** Pictures of places from the image provider: a cache, not trip data (decision 56). */
  imageCache: ImageCacheRepository;
  /** The assistant's stored conversations: not trip data, never in the change log (decision 58). */
  conversations: ConversationRepository;
}

/** The repositories plus a way to run several calls as one transaction. */
export interface Store extends Repositories {
  /** Runs `work` in one transaction: every write in it happens, or none does. */
  transaction<T>(work: (repos: Repositories) => Promise<T>): Promise<T>;
}
