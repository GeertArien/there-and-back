import type { ReactNode } from "react";
import { hours, nights, shortDate, transportLabel } from "@/lib/format";
import type { TripView } from "@/lib/types";

/** The brief as text to read: the free text first, then the facts. */
export function BriefReadout({ trip }: { trip: TripView }) {
  const notSet = <span className="text-muted-foreground">Not set</span>;
  const ride = trip.transportMode === "bicycle" ? "Longest ride per leg" : "Longest drive per leg";
  return (
    <div className="flex flex-col gap-8">
      {trip.brief.trim() ? (
        <p className="font-display text-lg leading-relaxed whitespace-pre-line">{trip.brief}</p>
      ) : (
        <p className="text-muted-foreground">
          No brief yet. Write what the two of you want from this trip, or let the assistant ask you.
        </p>
      )}
      <dl className="flex flex-col divide-y divide-border border-y">
        <Fact label="Start date">{trip.startDate ? shortDate(trip.startDate, { year: true }) : notSet}</Fact>
        <Fact label="Starts and ends in">{trip.origin?.name ?? notSet}</Fact>
        <Fact label="Nights in total">{trip.totalNights !== null ? nights(trip.totalNights) : notSet}</Fact>
        <Fact label={ride}>{trip.maxDriveHoursPerLeg !== null ? hours(trip.maxDriveHoursPerLeg) : notSet}</Fact>
        <Fact label="Travelling by">{transportLabel(trip.transportMode)}</Fact>
        <Fact label="Pace" wide>
          {trip.paceRules.trim() ? <span className="whitespace-pre-line">{trip.paceRules}</span> : notSet}
        </Fact>
        <Fact label="Interests" wide>
          {trip.interests.length ? <List items={trip.interests} /> : notSet}
        </Fact>
        <Fact label="Constraints" wide>
          {trip.constraints.length ? <List items={trip.constraints} /> : notSet}
        </Fact>
      </dl>
    </div>
  );
}

/** A label and its value: side by side when short, stacked when `wide`. */
function Fact({ label, wide = false, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className={wide ? "flex flex-col gap-1 py-3" : "flex items-baseline justify-between gap-4 py-3"}>
      <dt className="shrink-0 text-sm text-muted-foreground">{label}</dt>
      <dd className={wide ? "m-0" : "m-0 min-w-0 text-right break-words"}>{children}</dd>
    </div>
  );
}

function List({ items }: { items: string[] }) {
  return (
    <ul className="flex flex-col gap-0.5">
      {items.map((item, i) => (
        <li key={`${i}-${item}`}>{item}</li>
      ))}
    </ul>
  );
}
