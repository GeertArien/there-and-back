// The API's shapes, taken from core as types only. `import type` is erased
// at build time, so none of core's runtime (Prisma, the AI SDK) can end up in
// the browser bundle; the web package lists core as a devDependency for the
// same reason.
import type {
  AccessTokenView,
  Actor,
  ChangeView,
  MemberCompact,
  MembersResult,
  SharingResult,
  TripAccess,
  TripRole,
  UserListItem,
  UserView,
  CommentView,
  BookAheadItem,
  ConnectionEndInput,
  ConnectionMode,
  ConnectionView,
  DrivingDay,
  ImageRef,
  ItineraryItem,
  ItineraryCompact,
  ItineraryView,
  Leg,
  PlaceCompact,
  PlaceDetail,
  PlaceImage,
  PlaceImageRef,
  PlaceMutationResult,
  PlaceSummary,
  PlaceUseView,
  StopView,
  ToolErrorCode,
  TripDetail,
  TripListItem,
  TripView,
  UndoOutcome,
  Violation,
} from "@there-and-back/core";

export type {
  AccessTokenView,
  Actor,
  ChangeView,
  MemberCompact,
  MembersResult,
  SharingResult,
  TripAccess,
  TripRole,
  UserListItem,
  UserView,
  CommentView,
  BookAheadItem,
  ConnectionEndInput,
  ConnectionMode,
  ConnectionView,
  DrivingDay,
  ImageRef,
  ItineraryItem,
  ItineraryCompact,
  ItineraryView,
  Leg,
  PlaceCompact,
  PlaceDetail,
  PlaceImage,
  PlaceImageRef,
  PlaceMutationResult,
  PlaceSummary,
  PlaceUseView,
  StopView,
  ToolErrorCode,
  TripDetail,
  TripListItem,
  TripView,
  UndoOutcome,
  Violation,
};

/** A place as the brief takes it: without lat and lon the server looks the name up. */
export interface OriginInput {
  name: string;
  lat?: number;
  lon?: number;
  /** Two-letter ISO code that helps the lookup, e.g. BE. */
  country?: string;
}

/** The `update_brief` input; leave out what stays the same, null clears. */
export interface BriefPatch {
  title?: string;
  brief?: string;
  startDate?: string | null;
  origin?: OriginInput | null;
  transportMode?: "car" | "bicycle";
  totalNights?: number | null;
  maxDriveHoursPerLeg?: number | null;
  paceRules?: string;
  interests?: string[];
  constraints?: string[];
}

/** What a mutation of a trip answers. */
export interface TripMutationResult {
  changeId: string;
  trip: TripDetail;
}

/** What a mutation of an itinerary answers (decision 14). */
export interface ItineraryMutationResult {
  changeId: string;
  itinerary: ItineraryView;
  /**
   * Sentences about a place that was reused in a way worth saying (decision
   * 48), e.g. that its description was kept. Absent when there are none.
   */
  notices?: string[];
}

export interface DeleteItineraryResult {
  changeId: string;
  tripId: string;
  deletedItineraryId: string;
}

export type UndoResult = UndoOutcome & { itineraries: ItineraryView[] };
