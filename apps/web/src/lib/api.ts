// The REST API, one typed function per tool the web app uses. The server
// generates its routes from core's tool registry (`METHOD /api<rest.path>`):
// the input is the path params plus the query string (GET, DELETE) or a JSON
// body (POST, PATCH), and errors are `{ error: { code, message, details? } }`.
import { authStore, CSRF_HEADER, CSRF_VALUE } from "@/lib/stores/auth";
import { settingsStore } from "@/lib/stores/settings";
import type {
  BriefPatch,
  ChangeView,
  DeleteItineraryResult,
  ItineraryCompact,
  ItineraryMutationResult,
  ItineraryView,
  ToolErrorCode,
  TripDetail,
  TripListItem,
  TripMutationResult,
  UndoResult,
} from "@/lib/types";

/** The tool error codes, plus the two the transport adds. */
export type ApiErrorCode = ToolErrorCode | "unauthorized" | "network";

/** A failed request: the server's code and message, ready to show. */
export class ApiError extends Error {
  override name = "ApiError";
  constructor(
    /** HTTP status; 0 when the server could not be reached. */
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

const CODE_BY_STATUS: Record<number, ToolErrorCode> = {
  400: "invalid_input",
  403: "forbidden",
  404: "not_found",
  409: "conflict",
  503: "unavailable",
};

/** The text to show for any error, with a fallback for the unexpected. */
export function errorMessage(err: unknown, fallback = "Something went wrong."): string {
  if (err instanceof ApiError || err instanceof Error) return err.message || fallback;
  return fallback;
}

/**
 * The name as an HTTP header can carry it. Header values are Latin-1, and
 * `fetch` throws on anything else. Latin-1 letters stay ("Zoë", "José"),
 * other accented letters lose their accent ("Čapek" → "Capek"), and what has
 * no plain form is left out, so a name never breaks a request.
 */
export function headerSafe(value: string): string {
  let out = "";
  for (const ch of value.normalize("NFC")) {
    if (ch.charCodeAt(0) <= 0xff && ch.length === 1) {
      out += ch;
      continue;
    }
    const plain = ch.normalize("NFD").replace(/[̀-ͯ]/g, "");
    if (plain.length === 1 && plain.charCodeAt(0) <= 0xff) out += plain;
  }
  return out.trim();
}

/**
 * The CSRF header on every request (the server requires it on changes made
 * with the sign-in cookie). In single-user mode also the bearer token and
 * X-Actor from the settings on this device; signed in, the session cookie
 * says who this is.
 */
export function apiHeaders(): Record<string, string> {
  const headers: Record<string, string> = { [CSRF_HEADER]: CSRF_VALUE };
  if (authStore.state.mode === "oidc") return headers;
  const { name, token } = settingsStore.state;
  if (token) headers.Authorization = `Bearer ${token}`;
  const actor = headerSafe(name);
  if (actor) headers["X-Actor"] = actor;
  return headers;
}

/**
 * `fetch` under /api with the auth headers. A 401 also tells the settings
 * store, which then asks for the token (single-user mode), or asks the
 * server again who is signed in (sign-in mode: the session may have ended,
 * and the sign-in page shows). Network failures become an ApiError
 * with status 0. Used directly by the live-update stream.
 */
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      ...init,
      headers: { ...apiHeaders(), ...(init.headers as Record<string, string> | undefined) },
    });
  } catch (err) {
    if (init.signal?.aborted) throw err;
    throw new ApiError(0, "network", "Could not reach the server. Check the connection and try again.");
  }
  if (response.status === 401) {
    if (authStore.state.mode === "oidc") void authStore.load();
    else settingsStore.unauthorized();
  }
  return response;
}

/**
 * Whether the server accepts `token`, asked before it is saved (Settings →
 * Access): true or false, or an ApiError when the server cannot say. Not
 * through apiFetch, so a refused candidate does not raise the token sheet
 * over the page; the saved token stays in use.
 */
export async function checkToken(token: string): Promise<boolean> {
  const headers: Record<string, string> = {};
  if (token.trim()) headers.Authorization = `Bearer ${token.trim()}`;
  let response: Response;
  try {
    response = await fetch("/api/trips", { headers });
  } catch {
    throw new ApiError(0, "network", "Could not reach the server. Check the connection and try again.");
  }
  if (response.status === 401) return false;
  if (!response.ok) throw await errorFrom(response);
  return true;
}

/** Turn a failed response into an ApiError, whatever its body. */
export async function errorFrom(response: Response): Promise<ApiError> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (response.status === 401) {
    return new ApiError(
      401,
      "unauthorized",
      authStore.state.mode === "oidc" ? "You are signed out. Sign in again." : "The server needs the access token.",
    );
  }
  const error = (body as { error?: unknown } | null)?.error;
  if (error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string") {
    const e = error as { code?: string; message: string; details?: unknown };
    const code = (e.code as ToolErrorCode | undefined) ?? CODE_BY_STATUS[response.status] ?? "internal";
    return new ApiError(response.status, code, e.message, e.details);
  }
  const message =
    response.status === 404
      ? "Not found."
      : typeof error === "string" && error
        ? `The server answered: ${error}.`
        : `The server answered with status ${response.status}.`;
  return new ApiError(response.status, CODE_BY_STATUS[response.status] ?? "internal", message);
}

type Query = Record<string, string | number | boolean | undefined>;

function withQuery(path: string, query?: Query): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

const seg = (id: string) => encodeURIComponent(id);

async function call<T>(
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  options: { query?: Query; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const hasBody = method === "POST" || method === "PATCH" || method === "PUT";
  const response = await apiFetch(withQuery(path, options.query), {
    method,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(hasBody
      ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(options.body ?? {}) }
      : {}),
  });
  if (!response.ok) throw await errorFrom(response);
  return (await response.json()) as T;
}

// --- Trips -------------------------------------------------------------------

/** list_trips */
export const listTrips = (signal?: AbortSignal) =>
  call<{ trips: TripListItem[] }>("GET", "/trips", { signal }).then((r) => r.trips);

/** create_trip */
export const createTrip = (input: { title: string } & BriefPatch) =>
  call<TripMutationResult>("POST", "/trips", { body: input });

/** get_trip */
export const getTrip = (tripId: string, signal?: AbortSignal) =>
  call<TripDetail>("GET", `/trips/${seg(tripId)}`, { signal });

/** update_brief */
export const updateBrief = (tripId: string, patch: BriefPatch) =>
  call<TripMutationResult>("PATCH", `/trips/${seg(tripId)}`, { body: patch });

// --- Itineraries -------------------------------------------------------------

/** list_itineraries, compact: ids, names and stops, no legs. */
export const listItineraries = (tripId: string, signal?: AbortSignal) =>
  call<{ itineraries: ItineraryCompact[] }>("GET", `/trips/${seg(tripId)}/itineraries`, { signal }).then(
    (r) => r.itineraries,
  );

/** get_itinerary */
export const getItinerary = (itineraryId: string, options: { includeGeometry?: boolean; signal?: AbortSignal } = {}) =>
  call<ItineraryView>("GET", `/itineraries/${seg(itineraryId)}`, {
    query: { includeGeometry: options.includeGeometry ? true : undefined },
    signal: options.signal,
  });

/** update_itinerary (rename) */
export const updateItinerary = (itineraryId: string, patch: { name?: string; theme?: string }) =>
  call<ItineraryMutationResult>("PATCH", `/itineraries/${seg(itineraryId)}`, { body: patch });

/** copy_itinerary */
export const copyItinerary = (itineraryId: string, name?: string) =>
  call<ItineraryMutationResult>("POST", `/itineraries/${seg(itineraryId)}/copy`, {
    body: name ? { name } : {},
  });

/** choose_itinerary; chosen false clears the choice. */
export const chooseItinerary = (itineraryId: string, chosen = true) =>
  call<ItineraryMutationResult>("POST", `/itineraries/${seg(itineraryId)}/choose`, { body: { chosen } });

/** delete_itinerary */
export const deleteItinerary = (itineraryId: string) =>
  call<DeleteItineraryResult>("DELETE", `/itineraries/${seg(itineraryId)}`);

// --- Changes -----------------------------------------------------------------

/** list_changes, newest first. */
export const listChanges = (tripId: string, limit?: number, signal?: AbortSignal) =>
  call<{ changes: ChangeView[] }>("GET", `/trips/${seg(tripId)}/changes`, { query: { limit }, signal }).then(
    (r) => r.changes,
  );

/** undo_last_change; with a changeId, that change. */
export const undoChange = (tripId: string, changeId?: string) =>
  call<UndoResult>("POST", `/trips/${seg(tripId)}/undo`, { body: changeId ? { changeId } : {} });

// --- Assistant -----------------------------------------------------------------
// The chat itself is a stream (assistant/stream.ts); these are the plain calls.

/** A flow the chat can start, e.g. the brief interview. */
export interface AssistantFlow {
  name: string;
  title: string;
  description: string;
}

/** `GET /api/assistant`: whether an AI provider is set up, and the flows. */
export interface AssistantStatus {
  available: boolean;
  provider: string | null;
  flows: AssistantFlow[];
  /** Conversations can be compacted (decision 58). */
  compaction?: boolean;
}

export const getAssistantStatus = (signal?: AbortSignal) => call<AssistantStatus>("GET", "/assistant", { signal });

// Stored conversations (decision 58), shared by the trip's members.
import type { ConversationView, MessagesPage, MessageView } from "@there-and-back/core";
export type { ConversationView, MessageView, MessagePartView, MessagesPage } from "@there-and-back/core";

/** The trip's conversations, newest activity first. */
export const listConversations = (tripId: string, signal?: AbortSignal) =>
  call<{ conversations: ConversationView[] }>("GET", `/trips/${seg(tripId)}/conversations`, { signal });

/**
 * A conversation's messages, oldest first: the newest ones, or with
 * `before` (a seq) the ones just before those.
 */
export const conversationMessages = (conversationId: string, signal?: AbortSignal, page: { before?: number; limit?: number } = {}) =>
  call<MessagesPage>("GET", `/conversations/${seg(conversationId)}/messages`, { signal, query: page });

/** Starts an empty conversation, about the trip or one of its itineraries or places. */
export const createConversation = (
  tripId: string,
  input: { title?: string; subjectType?: "trip" | "itinerary" | "place"; subjectId?: string | null } = {},
) => call<ConversationView>("POST", `/trips/${seg(tripId)}/conversations`, { body: input });

export const renameConversation = (conversationId: string, title: string) =>
  call<ConversationView>("PATCH", `/conversations/${seg(conversationId)}`, { body: { title } });

/** The assistant summarises the conversation so far (409 while it answers, 503 without a provider). */
export const compactConversation = (conversationId: string) =>
  call<{ compacted: boolean; summary: MessageView | null }>("POST", `/conversations/${seg(conversationId)}/compact`);

/** Deletes a conversation for everyone on the trip. Gone already (404) is fine. */
export async function deleteConversation(conversationId: string): Promise<void> {
  const response = await apiFetch(`/conversations/${seg(conversationId)}`, { method: "DELETE" });
  if (!response.ok && response.status !== 404) throw await errorFrom(response);
}

// --- Settings → AI ---------------------------------------------------------------
// Not tools: these routes exist for this screen only (decision 42). Keys go
// to the server and never come back; a provider only says `hasKey`.

export type AiProviderKind = "anthropic" | "openai-compatible";

export interface AiProviderView {
  id: string;
  name: string;
  kind: AiProviderKind;
  baseUrl: string | null;
  hasKey: boolean;
  /** Why a saved key cannot be used, in one sentence. */
  keyProblem: string | null;
  warning: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AiSettings {
  secrets: { state: "ok" | "missing" | "invalid"; canSaveKeys: boolean; notice: string | null };
  override: { provider: "scripted"; message: string } | null;
  providers: AiProviderView[];
  assistant: { providerId: string; providerName: string; model: string; maxTokens: number | null } | null;
  status: { available: boolean; message: string };
  suggestions: { anthropicModels: string[] };
}

/** A provider as the form sends it. `apiKey`: a new key, null to remove, absent to keep. */
export interface AiProviderInput {
  name?: string;
  kind?: AiProviderKind;
  baseUrl?: string | null;
  apiKey?: string | null;
}

/** What a test or the model list runs against: a saved provider, what is typed, or both. */
export interface AiProbeInput {
  providerId?: string;
  kind?: AiProviderKind;
  baseUrl?: string | null;
  apiKey?: string | null;
  model?: string | null;
}

export const getAiSettings = (signal?: AbortSignal) => call<AiSettings>("GET", "/ai-settings", { signal });

export const addAiProvider = (input: AiProviderInput) => call<AiProviderView>("POST", "/ai-settings/providers", { body: input });

export const updateAiProvider = (id: string, input: AiProviderInput) =>
  call<AiProviderView>("PATCH", `/ai-settings/providers/${seg(id)}`, { body: input });

export async function removeAiProvider(id: string): Promise<void> {
  const response = await apiFetch(`/ai-settings/providers/${seg(id)}`, { method: "DELETE" });
  if (!response.ok) throw await errorFrom(response);
}

export const setAssistantChoice = (input: { providerId: string | null; model?: string | null; maxTokens?: number | null }) =>
  call<AiSettings>("PUT", "/ai-settings/assistant", { body: input });

export const testAiProvider = (input: AiProbeInput) => call<{ ok: boolean; message: string }>("POST", "/ai-settings/test", { body: input });

export const listAiModels = (input: AiProbeInput) =>
  call<{ models: string[]; source: "provider" | "suggestions" }>("POST", "/ai-settings/models", { body: input });

// --- Settings → Tool servers -----------------------------------------------------
// MCP servers whose tools the assistant may use (decision 53). Not tools
// either; keys are write-only, a server only says `hasKey`.

export interface ToolServerStatus {
  state: "ok" | "unreachable" | "unknown";
  /** Why it is unreachable, in one sentence. */
  message: string | null;
  tools: string[];
  checkedAt: string | null;
}

export interface ToolServerView {
  id: string;
  name: string;
  url: string;
  hasKey: boolean;
  keyProblem: string | null;
  warning: string | null;
  enabled: boolean;
  status: ToolServerStatus;
  createdAt: string;
  updatedAt: string;
}

export interface ToolServers {
  secrets: { state: "ok" | "missing" | "invalid"; canSaveKeys: boolean; notice: string | null };
  builtIn: { name: string; message: string } | null;
  servers: ToolServerView[];
}

/** `apiKey`: a new key, null to remove, absent to keep. */
export interface ToolServerInput {
  name?: string;
  url?: string;
  apiKey?: string | null;
  enabled?: boolean;
}

export interface ToolServerTest {
  ok: boolean;
  message: string;
  tools: string[];
}

export const getToolServers = (signal?: AbortSignal) => call<ToolServers>("GET", "/tool-servers", { signal });

export const addToolServer = (input: ToolServerInput) => call<ToolServerView>("POST", "/tool-servers", { body: input });

export const updateToolServer = (id: string, input: ToolServerInput) =>
  call<ToolServerView>("PATCH", `/tool-servers/${seg(id)}`, { body: input });

export async function removeToolServer(id: string): Promise<void> {
  const response = await apiFetch(`/tool-servers/${seg(id)}`, { method: "DELETE" });
  if (!response.ok) throw await errorFrom(response);
}

/** A saved server, what is typed, or both (typed values win for this test only). */
export const testToolServer = (input: { serverId?: string; url?: string; apiKey?: string | null }) =>
  call<ToolServerTest>("POST", "/tool-servers/test", { body: input });

// --- Stops, ideas and places ---------------------------------------------------

// Imports are hoisted; this one sits with the functions that use it.
import type { PlaceDetail, PlaceMutationResult, PlaceSummary } from "@/lib/types";
import type {
  AddCommentResult,
  AddIdeaResult,
  ConnectionInput,
  ConnectionPatch,
  ItemPlacement,
  DeletePlaceResult,
  IdeaInput,
  IdeaPatch,
  MoveStopResult,
  PlaceInput,
  PlaceMatch,
  PlacePatch,
  StopInput,
  StopPatch,
} from "@/lib/stop-types";

/** add_stop: appended unless a position is given. */
export const addStop = (itineraryId: string, input: StopInput) =>
  call<ItineraryMutationResult>("POST", `/itineraries/${seg(itineraryId)}/stops`, { body: input });

/** update_stop: nights, or another place for the stop. */
export const updateStop = (stopId: string, patch: StopPatch) =>
  call<ItineraryMutationResult>("PATCH", `/stops/${seg(stopId)}`, { body: patch });

/**
 * move_stop within the stop's itinerary; position is 0-based and counts
 * stops and connections together (decision 59). (Into another itinerary is
 * the assistant's move.)
 */
export const moveStop = (stopId: string, input: { position: number }) =>
  call<MoveStopResult>("POST", `/stops/${seg(stopId)}/move`, { body: input });

/** remove_stop */
export const removeStop = (stopId: string) => call<ItineraryMutationResult>("DELETE", `/stops/${seg(stopId)}`);

/** add_connection (decision 59): at the end unless a position, afterStopId or beforeStopId is given. */
export const addConnection = (itineraryId: string, input: ConnectionInput) =>
  call<ItineraryMutationResult>("POST", `/itineraries/${seg(itineraryId)}/connections`, { body: input });

/** update_connection: what is given changes; the connection keeps its id and its place in the route. */
export const updateConnection = (connectionId: string, patch: ConnectionPatch) =>
  call<ItineraryMutationResult>("PATCH", `/connections/${seg(connectionId)}`, { body: patch });

/** move_connection within its itinerary; a position counts stops and connections together. */
export const moveConnection = (connectionId: string, placement: ItemPlacement) =>
  call<ItineraryMutationResult>("POST", `/connections/${seg(connectionId)}/move`, { body: placement });

/** remove_connection: its two places stay among the trip's places. */
export const removeConnection = (connectionId: string) =>
  call<ItineraryMutationResult>("DELETE", `/connections/${seg(connectionId)}`);

/** list_places: most stars first, then by name, each with where it is used and its cover picture. */
export const listPlaces = (tripId: string, signal?: AbortSignal) =>
  call<{ places: PlaceSummary[] }>("GET", `/trips/${seg(tripId)}/places`, { signal }).then((r) => r.places);

/** get_place: with its ideas and comments. */
export const getPlace = (placeId: string, signal?: AbortSignal) => call<PlaceDetail>("GET", `/places/${seg(placeId)}`, { signal });

/** create_place: a place collected for later; refused (conflict, `details.placeId`) when the trip has it. */
export const createPlace = (tripId: string, input: PlaceInput) =>
  call<PlaceMutationResult>("POST", `/trips/${seg(tripId)}/places`, { body: input });

/** update_place: the place's name, coordinates, description, stars, region or pictures, in every itinerary that uses it. */
export const updatePlace = (placeId: string, patch: PlacePatch) =>
  call<PlaceMutationResult>("PATCH", `/places/${seg(placeId)}`, { body: patch });

/** refresh_place_images: forgets the place's pictures and looks again; a refresh event follows when they land. */
export const refreshPlaceImages = (placeId: string) => call<PlaceDetail>("POST", `/places/${seg(placeId)}/images/refresh`);

/** delete_place: only a place no itinerary uses (else conflict). */
export const deletePlace = (placeId: string) => call<DeletePlaceResult>("DELETE", `/places/${seg(placeId)}`);

/** add_place_comment, written by whoever X-Actor names. */
export const addPlaceComment = (placeId: string, text: string) =>
  call<AddCommentResult>("POST", `/places/${seg(placeId)}/comments`, { body: { text } });

/** update_place_comment: new text; the author stays. */
export const updatePlaceComment = (commentId: string, text: string) =>
  call<PlaceMutationResult>("PATCH", `/comments/${seg(commentId)}`, { body: { text } });

/** remove_place_comment */
export const removePlaceComment = (commentId: string) => call<PlaceMutationResult>("DELETE", `/comments/${seg(commentId)}`);

/** add_idea, at a place. */
export const addIdea = (placeId: string, input: IdeaInput) =>
  call<AddIdeaResult>("POST", "/ideas", { body: { placeId, ...input } });

/** update_idea */
export const updateIdea = (ideaId: string, patch: IdeaPatch) =>
  call<PlaceMutationResult>("PATCH", `/ideas/${seg(ideaId)}`, { body: patch });

/** remove_idea */
export const removeIdea = (ideaId: string) => call<PlaceMutationResult>("DELETE", `/ideas/${seg(ideaId)}`);

/** find_place: a name looked up in the world, matches best first; empty when nothing matches. */
export const findPlace = (query: string, options: { country?: string; limit?: number; signal?: AbortSignal } = {}) =>
  call<{ places: PlaceMatch[] }>("GET", "/geocode", {
    query: { query, country: options.country, limit: options.limit },
    signal: options.signal,
  }).then((r) => r.places);

// --- Sign-in, sharing and personal tokens (decision 51) ---------------------
// The sharing tools come from the tool registry like every other; sign-out
// and the tokens are routes of their own (the tokens need the browser
// session). The screens: Sharing (screens/SharingScreen.tsx) and Settings →
// Access tokens (components/settings/TokensSection.tsx).

import type {
  AccessTokenView,
  MemberCompact,
  MembersResult,
  SharingResult,
  UserListItem,
} from "@/lib/types";

/** Ends the browser session (sign-in mode). */
export async function signOut(): Promise<void> {
  const response = await apiFetch("/auth/logout", { method: "POST" });
  if (!response.ok && response.status !== 401) throw await errorFrom(response);
}

/** list_trip_members: owner first. */
export const listTripMembers = (tripId: string, signal?: AbortSignal) =>
  call<MembersResult>("GET", `/trips/${seg(tripId)}/members`, { signal }).then((r): MemberCompact[] => r.members);

/** share_trip: owner only (forbidden otherwise); the user must have signed in once (else not_found). */
export const shareTrip = (tripId: string, username: string) =>
  call<SharingResult>("POST", `/trips/${seg(tripId)}/members`, { body: { username } });

/** unshare_trip: owner only; the owner cannot be removed. */
export const unshareTrip = (tripId: string, userId: string) =>
  call<SharingResult>("DELETE", `/trips/${seg(tripId)}/members/${seg(userId)}`);

/** leave_trip: a member removes themselves; not the owner. */
export const leaveTrip = (tripId: string) => call<SharingResult>("POST", `/trips/${seg(tripId)}/leave`);

/** list_users: everyone who has signed in, for the share picker (no emails). */
export const listUsers = (signal?: AbortSignal) =>
  call<{ users: UserListItem[] }>("GET", "/users", { signal }).then((r) => r.users);

/** Your personal access tokens (never the secrets). */
export const listAccessTokens = (signal?: AbortSignal) =>
  call<{ tokens: AccessTokenView[] }>("GET", "/me/tokens", { signal }).then((r) => r.tokens);

/** A new personal access token; `secret` is shown this once. */
export const createAccessToken = (name: string) =>
  call<{ token: AccessTokenView; secret: string }>("POST", "/me/tokens", { body: { name } });

/** Revokes a personal access token at once. */
export async function revokeAccessToken(id: string): Promise<void> {
  const response = await apiFetch(`/me/tokens/${seg(id)}`, { method: "DELETE" });
  if (!response.ok) throw await errorFrom(response);
}
