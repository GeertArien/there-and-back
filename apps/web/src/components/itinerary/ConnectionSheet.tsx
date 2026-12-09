import { useId, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SHEET_CLASSES } from "@/components/ui/sheet";
import { PlaceChoices, usePlaceStep } from "@/components/stop/PlaceChoices";
import { errorMessage } from "@/lib/api";
import { fieldError, notFoundText, placeNotFound } from "@/lib/places";
import { addConnectionMutation, updateConnectionMutation } from "@/lib/queries/connections";
import { placesListQuery } from "@/lib/queries/places";
import type { ConnectionInput, ConnectionPatch, ItemPlacement, PlaceMatch } from "@/lib/stop-types";
import { CONNECTION_MODE_ORDER, connectionModeLabel } from "@/lib/travel";
import type { ConnectionEndInput, ConnectionMode, ConnectionView, ItineraryView, PlaceSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * Adds a chosen connection (decision 58), or changes one: how it travels,
 * from and to where (a place of the trip, or a name that is looked up), its
 * name, the duration from the operator's timetable, nights on board, link
 * and note; and, when adding, where in the route it goes (at the end by
 * default: the way home).
 */
export function ConnectionSheet({
  open,
  onOpenChange,
  tripId,
  itinerary,
  connection,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tripId: string;
  itinerary: Pick<ItineraryView, "id" | "name" | "stops">;
  /** The connection to change; null to add one. */
  connection: ConnectionView | null;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Long for a sheet: it scrolls within the screen's height. */}
      <DialogContent className={cn(SHEET_CLASSES, "max-h-[92dvh] overflow-y-auto")}>
        <div className="flex flex-col gap-1.5 pr-8">
          <DialogTitle className="font-display text-xl font-normal">{connection ? "Edit connection" : "Add a connection"}</DialogTitle>
          <DialogDescription>
            A ferry, car shuttle train, flight, train or coach you have chosen, between two places of the route.
          </DialogDescription>
        </div>
        {open ? (
          <ConnectionForm
            key={connection?.id ?? "new"}
            tripId={tripId}
            itinerary={itinerary}
            connection={connection}
            onDone={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** One end as the form holds it: a place of the trip picked, or a typed name to look up. */
interface EndState {
  text: string;
  placeId: string | null;
}

/** Where a new connection goes: at the end, at the start, or right after a stop. */
export type Where = "end" | "start" | `after:${string}`;

/** The placement add_connection takes for a choice of "where". */
export function placementOf(where: Where): ItemPlacement {
  if (where === "start") return { position: 0 };
  if (where.startsWith("after:")) return { afterStopId: where.slice("after:".length) };
  return {};
}

/** Whole hours and minutes, typed in two boxes, as minutes; null when both are empty, NaN when not whole numbers. */
export function minutesFrom(hours: string, minutes: string): number | null {
  if (!hours.trim() && !minutes.trim()) return null;
  const h = hours.trim() ? Number(hours) : 0;
  const m = minutes.trim() ? Number(minutes) : 0;
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || m < 0 || m > 59) return Number.NaN;
  return h * 60 + m;
}

/** The trip's places whose names match what is typed; with nothing typed, the ports and stations it already has. */
export function placeSuggestions(places: readonly PlaceSummary[], text: string, limit = 5): PlaceSummary[] {
  const q = text.trim().toLocaleLowerCase();
  const list = q ? places.filter((p) => p.name.toLocaleLowerCase().includes(q)) : places.filter((p) => p.usedAsPort);
  return list.slice(0, limit);
}

/**
 * What update_connection should get: only what changed. An end changes when
 * another place was picked or another name typed; a link cleared is null.
 */
export function connectionPatch(
  before: ConnectionView,
  after: { mode: ConnectionMode; from: ConnectionEndInput; to: ConnectionEndInput; name: string; durationMinutes: number | null; nightsOnBoard: number; link: string; note: string },
): ConnectionPatch {
  const patch: ConnectionPatch = {};
  if (after.mode !== before.mode) patch.mode = after.mode;
  const endChanged = (end: ConnectionEndInput, placeId: string) => (end.placeId ? end.placeId !== placeId : true);
  if (endChanged(after.from, before.fromPlaceId)) patch.from = after.from;
  if (endChanged(after.to, before.toPlaceId)) patch.to = after.to;
  if (after.name !== before.name) patch.name = after.name;
  if (after.durationMinutes !== before.durationMinutes) patch.durationMinutes = after.durationMinutes;
  if (after.nightsOnBoard !== before.nightsOnBoard) patch.nightsOnBoard = after.nightsOnBoard;
  const link = after.link || null;
  if (link !== before.link) patch.link = link;
  if (after.note !== before.note) patch.note = after.note;
  return patch;
}

function ConnectionForm({
  tripId,
  itinerary,
  connection,
  onDone,
}: {
  tripId: string;
  itinerary: Pick<ItineraryView, "id" | "name" | "stops">;
  connection: ConnectionView | null;
  onDone: () => void;
}) {
  const id = useId();
  const places = useQuery(placesListQuery(tripId));
  const [mode, setMode] = useState<ConnectionMode>(connection?.mode ?? "ferry");
  const [from, setFrom] = useState<EndState>({ text: connection?.fromName ?? "", placeId: connection?.fromPlaceId ?? null });
  const [to, setTo] = useState<EndState>({ text: connection?.toName ?? "", placeId: connection?.toPlaceId ?? null });
  const [name, setName] = useState(connection?.name ?? "");
  const [hours, setHours] = useState(connection?.durationMinutes ? String(Math.floor(connection.durationMinutes / 60)) : "");
  const [minutes, setMinutes] = useState(connection?.durationMinutes ? String(connection.durationMinutes % 60) : "");
  const [onBoard, setOnBoard] = useState(connection?.nightsOnBoard ?? 0);
  const [link, setLink] = useState(connection?.link ?? "");
  const [note, setNote] = useState(connection?.note ?? "");
  const [where, setWhere] = useState<Where>("end");
  const [problem, setProblem] = useState<{ field: "from" | "to" | "name" | "duration"; text: string } | null>(null);
  const fromStep = usePlaceStep();
  const toStep = usePlaceStep();
  // Coordinates chosen where a name meant places far apart; sent with that name.
  const [chosen, setChosen] = useState<{ from?: PlaceMatch; to?: PlaceMatch }>({});

  const finish = async (...args: Parameters<NonNullable<typeof addConnectionMutation.onSuccess>>) => {
    await addConnectionMutation.onSuccess?.(...args);
    onDone();
  };
  const add = useMutation({ ...addConnectionMutation, onSuccess: finish });
  const update = useMutation({
    ...updateConnectionMutation,
    onSuccess: async (...args) => {
      await updateConnectionMutation.onSuccess?.(...args);
      onDone();
    },
  });
  const error = add.error ?? update.error;
  const missing = placeNotFound(error);
  const linkError = fieldError(error, "link");
  const otherError = error && missing === null && !linkError ? errorMessage(error) : null;
  const busy = add.isPending || update.isPending || fromStep.looking || toStep.looking;

  /** An end as the server takes it: the place picked, else the name with the coordinates of a chosen match. */
  const endInput = async (
    end: EndState,
    step: ReturnType<typeof usePlaceStep>,
    match: PlaceMatch | undefined,
  ): Promise<ConnectionEndInput | null> => {
    if (end.placeId) return { placeId: end.placeId };
    const text = end.text.trim();
    // A place of the trip with exactly that name is that place: no lookup.
    const known = places.data?.find((p) => p.name.toLocaleLowerCase() === text.toLocaleLowerCase());
    if (known) return { placeId: known.id };
    if (match) return { placeName: text, lat: match.lat, lon: match.lon };
    const coords = await step.check(text);
    return coords ? { placeName: text, ...coords } : null;
  };

  const send = async (picked: { from?: PlaceMatch; to?: PlaceMatch }) => {
    const fromInput = await endInput(from, fromStep, picked.from);
    if (!fromInput) return;
    const toInput = await endInput(to, toStep, picked.to);
    if (!toInput) return;
    const durationMinutes = minutesFrom(hours, minutes);
    const fields = {
      mode,
      from: fromInput,
      to: toInput,
      name: name.trim(),
      durationMinutes: durationMinutes === null || Number.isNaN(durationMinutes) ? null : durationMinutes,
      nightsOnBoard: onBoard,
      link: link.trim(),
      note: note.trim(),
    };
    if (connection) {
      const patch = connectionPatch(connection, fields);
      if (Object.keys(patch).length === 0) return onDone();
      update.mutate({ tripId, connectionId: connection.id, mode: connection.mode, name: connection.name, patch });
      return;
    }
    const { note: typedNote, link: typedLink, ...rest } = fields;
    const input: ConnectionInput = {
      ...rest,
      link: typedLink || null,
      ...(typedNote ? { note: typedNote } : {}),
      ...placementOf(where),
    };
    add.mutate({ tripId, itineraryId: itinerary.id, itineraryName: itinerary.name, input });
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!from.text.trim()) return setProblem({ field: "from", text: "Give where it leaves from: a port, station or airport." });
    if (!to.text.trim()) return setProblem({ field: "to", text: "Give where it arrives." });
    if (!name.trim()) return setProblem({ field: "name", text: 'Give the operator and route, e.g. "DFDS IJmuiden – Newcastle".' });
    if (Number.isNaN(minutesFrom(hours, minutes))) {
      return setProblem({ field: "duration", text: "Use whole hours, and minutes from 0 to 59." });
    }
    setProblem(null);
    add.reset();
    update.reset();
    void send(chosen);
  };

  const pick = (end: "from" | "to", match: PlaceMatch) => {
    const next = { ...chosen, [end]: match };
    setChosen(next);
    void send(next);
  };

  const endField = (end: "from" | "to") => {
    const state = end === "from" ? from : to;
    const setState = end === "from" ? setFrom : setTo;
    const step = end === "from" ? fromStep : toStep;
    const label = end === "from" ? "From" : "To";
    const error =
      problem?.field === end
        ? problem.text
        : missing !== null && missing === state.text.trim() && !state.placeId
          ? notFoundText(missing)
          : null;
    return (
      <EndField
        id={`${id}-${end}`}
        label={label}
        placeholder={end === "from" ? "IJmuiden ferry terminal" : "North Shields ferry terminal"}
        state={state}
        places={places.data ?? []}
        error={error}
        onText={(text) => {
          setState({ text, placeId: null });
          setChosen((c) => ({ ...c, [end]: undefined }));
          step.reset();
          if (problem?.field === end) setProblem(null);
        }}
        onPick={(place) => {
          setState({ text: place.name, placeId: place.id });
          step.reset();
          if (problem?.field === end) setProblem(null);
        }}
        choices={
          step.choices ? (
            <PlaceChoices name={step.choices.name} places={step.choices.places} disabled={busy} onPick={(p) => pick(end, p)} />
          ) : null
        }
      />
    );
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-mode`}>How</Label>
        <select
          id={`${id}-mode`}
          value={mode}
          onChange={(e) => setMode(e.target.value as ConnectionMode)}
          className="h-11 w-full rounded-md border border-input bg-card px-3 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {CONNECTION_MODE_ORDER.map((m) => (
            <option key={m} value={m}>
              {connectionModeLabel(m)}
            </option>
          ))}
        </select>
        {mode === "flight" || mode === "train" || mode === "coach" ? (
          <p className="text-sm text-muted-foreground">The car does not travel along: the drives to and from it still count as driving.</p>
        ) : null}
      </div>

      {endField("from")}
      {endField("to")}

      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-name`}>Name</Label>
        <Input
          id={`${id}-name`}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (problem?.field === "name") setProblem(null);
          }}
          placeholder="DFDS IJmuiden – Newcastle"
          autoComplete="off"
          aria-describedby={`${id}-name-hint`}
          aria-invalid={problem?.field === "name" ? true : undefined}
        />
        <p id={`${id}-name-hint`} className={cn("text-sm", problem?.field === "name" ? "text-attention" : "text-muted-foreground")}>
          {problem?.field === "name" ? problem.text : "The operator and the route."}
        </p>
      </div>

      <fieldset className="flex flex-col gap-2" aria-describedby={`${id}-duration-hint`}>
        <legend className="mb-2 text-sm leading-none font-medium">Duration</legend>
        <div className="flex items-center gap-2">
          <Input
            id={`${id}-hours`}
            aria-label="Hours"
            type="number"
            inputMode="numeric"
            min={0}
            step={1}
            value={hours}
            onChange={(e) => {
              setHours(e.target.value);
              if (problem?.field === "duration") setProblem(null);
            }}
            className="w-20"
            aria-invalid={problem?.field === "duration" ? true : undefined}
          />
          <span className="text-muted-foreground">h</span>
          <Input
            id={`${id}-minutes`}
            aria-label="Minutes"
            type="number"
            inputMode="numeric"
            min={0}
            max={59}
            step={1}
            value={minutes}
            onChange={(e) => {
              setMinutes(e.target.value);
              if (problem?.field === "duration") setProblem(null);
            }}
            className="w-20"
            aria-invalid={problem?.field === "duration" ? true : undefined}
          />
          <span className="text-muted-foreground">min</span>
        </div>
        <p id={`${id}-duration-hint`} className={cn("text-sm", problem?.field === "duration" ? "text-attention" : "text-muted-foreground")}>
          {problem?.field === "duration"
            ? problem.text
            : "From the operator's timetable, departure to arrival. Leave it empty until you know it."}
        </p>
      </fieldset>

      <div className="flex items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <span className="text-sm leading-none font-medium" id={`${id}-board`}>
            Nights on board
          </span>
          <span className="text-sm text-muted-foreground">They count towards the trip&rsquo;s nights.</span>
        </div>
        <div role="group" aria-labelledby={`${id}-board`} className="flex shrink-0 items-center">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="text-muted-foreground"
            aria-label="One night less on board"
            disabled={onBoard <= 0}
            onClick={() => setOnBoard((n) => Math.max(0, n - 1))}
          >
            <Minus />
          </Button>
          <span className="min-w-6 text-center text-[17px] tabular-nums" aria-live="polite" aria-atomic="true">
            {onBoard}
            <span className="sr-only"> {onBoard === 1 ? "night" : "nights"} on board</span>
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="text-muted-foreground"
            aria-label="One night more on board"
            disabled={onBoard >= 14}
            onClick={() => setOnBoard((n) => Math.min(14, n + 1))}
          >
            <Plus />
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-link`}>Link</Label>
        <Input
          id={`${id}-link`}
          type="url"
          inputMode="url"
          value={link}
          onChange={(e) => setLink(e.target.value)}
          placeholder="https://"
          autoComplete="off"
          aria-invalid={linkError ? true : undefined}
          aria-describedby={`${id}-link-hint`}
        />
        <p id={`${id}-link-hint`} className={cn("text-sm", linkError ? "text-attention" : "text-muted-foreground")}>
          {linkError ?? "The operator's page for it: the timetable or booking."}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-note`}>Note</Label>
        <Textarea id={`${id}-note`} value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="A cabin to book, the check-in time…" />
      </div>

      {connection ? null : (
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-where`}>Where in the route</Label>
          <select
            id={`${id}-where`}
            value={where}
            onChange={(e) => setWhere(e.target.value as Where)}
            className="h-11 w-full rounded-md border border-input bg-card px-3 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="end">At the end: on the way home</option>
            <option value="start">At the start: on the way out</option>
            {itinerary.stops.map((s) => (
              <option key={s.id} value={`after:${s.id}`}>
                After {s.placeName}
              </option>
            ))}
          </select>
        </div>
      )}

      {otherError ? (
        <p className="text-sm text-attention" role="alert">
          {otherError}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? "Saving…" : connection ? "Save" : "Add connection"}
        </Button>
      </div>
    </form>
  );
}

/**
 * One end of the connection: type a name, or pick one of the trip's places
 * that match (with nothing typed, the ports and stations it has already).
 * A name that is not one of the trip's places is looked up when saving.
 */
function EndField({
  id,
  label,
  placeholder,
  state,
  places,
  error,
  onText,
  onPick,
  choices,
}: {
  id: string;
  label: string;
  placeholder: string;
  state: EndState;
  places: readonly PlaceSummary[];
  error: string | null;
  onText: (text: string) => void;
  onPick: (place: PlaceSummary) => void;
  choices: ReactNode;
}) {
  const [focused, setFocused] = useState(false);
  const suggestions = state.placeId ? [] : placeSuggestions(places, state.text);
  const listId = `${id}-places`;
  return (
    <div
      className="flex flex-col gap-2"
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setFocused(false);
      }}
    >
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        value={state.text}
        onChange={(e) => onText(e.target.value)}
        placeholder={placeholder}
        autoComplete="off"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : `${id}-hint`}
        aria-controls={focused && suggestions.length > 0 ? listId : undefined}
      />
      {error ? (
        <p id={`${id}-error`} className="text-sm text-attention" role="alert">
          {error}
        </p>
      ) : (
        <p id={`${id}-hint`} className="text-sm text-muted-foreground">
          {state.placeId ? "One of the trip's places." : "A place of the trip, or a port, station or airport to look up."}
        </p>
      )}
      {focused && suggestions.length > 0 ? (
        <ul id={listId} aria-label={`${label}: places of the trip`} className="flex flex-col divide-y divide-border rounded-md border">
          {suggestions.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => onPick(p)}
                className="flex min-h-11 w-full items-center px-3 py-2 text-left text-[15px] leading-snug outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
              >
                {p.name}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {choices}
    </div>
  );
}
