import { useId, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, errorMessage } from "@/lib/api";
import { briefPatch, formValues, type BriefField, type BriefFormValues } from "@/lib/brief-form";
import type { BriefPatch, TripView } from "@/lib/types";
import { cn } from "@/lib/utils";

/** An origin the server could not find: update_brief answers invalid_input with `{ place }`. */
export function originNotFound(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.code !== "invalid_input") return null;
  const place = (error.details as { place?: unknown } | undefined)?.place;
  return typeof place === "string" ? place : null;
}

/**
 * The brief as a simple form. Saves only what changed (see lib/brief-form.ts);
 * the server looks the origin up by name, and an origin it cannot find is
 * said next to the origin field. Other errors show above the buttons.
 */
export function BriefForm({
  trip,
  pending = false,
  error = null,
  onSave,
  onCancel,
}: {
  trip: TripView;
  pending?: boolean;
  error?: unknown;
  onSave: (patch: BriefPatch) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [values, setValues] = useState<BriefFormValues>(() => formValues(trip));
  const [problems, setProblems] = useState<Partial<Record<BriefField, string>>>({});
  // The origin the last save tried: its "not found" applies until the name is edited.
  const [triedOrigin, setTriedOrigin] = useState<string | null>(null);

  const set = <K extends BriefField>(key: K, value: BriefFormValues[K]) => {
    setValues((v) => ({ ...v, [key]: value }));
    if (problems[key]) setProblems((p) => ({ ...p, [key]: undefined }));
  };

  const missingPlace = originNotFound(error);
  const originError =
    problems.originCountry ??
    (missingPlace !== null && triedOrigin === values.originName
      ? `Could not find "${missingPlace}". Try another spelling or a nearby town, or add the country.`
      : undefined);
  const otherError = error && missingPlace === null ? errorMessage(error) : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const { patch, errors } = briefPatch(trip, values);
    setProblems(errors);
    if (Object.keys(errors).length > 0) return;
    if (Object.keys(patch).length === 0) {
      onCancel();
      return;
    }
    setTriedOrigin(values.originName);
    onSave(patch);
  };

  const f = (name: BriefField) => `${id}-${name}`;

  return (
    <form onSubmit={submit} className="flex flex-col gap-6" noValidate aria-label="Edit the brief">
      <Field id={f("title")} label="Title" error={problems.title}>
        <Input id={f("title")} value={values.title} onChange={(e) => set("title", e.target.value)} required {...invalid(problems.title, f("title"))} />
      </Field>

      <Field id={f("brief")} label="Brief" hint="What the two of you want from this trip, in your own words.">
        <Textarea id={f("brief")} value={values.brief} onChange={(e) => set("brief", e.target.value)} rows={5} aria-describedby={`${f("brief")}-hint`} />
      </Field>

      <Field id={f("startDate")} label="Start date" error={problems.startDate}>
        <div className="flex gap-2">
          <Input
            id={f("startDate")}
            type="date"
            value={values.startDate}
            onChange={(e) => set("startDate", e.target.value)}
            className="flex-1"
            {...invalid(problems.startDate, f("startDate"))}
          />
          <Button type="button" variant="outline" onClick={() => set("startDate", "")} disabled={!values.startDate} aria-label="Clear the start date">
            Clear
          </Button>
        </div>
      </Field>

      <Field id={f("originName")} label="Starts and ends in" hint="A town or city; it is looked up when you save." error={originError}>
        <div className="flex gap-2">
          <Input
            id={f("originName")}
            value={values.originName}
            onChange={(e) => set("originName", e.target.value)}
            autoComplete="off"
            className="flex-1"
            {...invalid(originError, f("originName"), true)}
          />
          <Input
            id={f("originCountry")}
            value={values.originCountry}
            onChange={(e) => set("originCountry", e.target.value)}
            aria-label="Country code (optional)"
            placeholder="BE"
            maxLength={2}
            autoComplete="off"
            className="w-16 text-center uppercase"
          />
        </div>
      </Field>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">Travelling by</legend>
        <div className="grid grid-cols-2 gap-2">
          {(["car", "bicycle"] as const).map((mode) => (
            <label
              key={mode}
              className={cn(
                "flex h-11 cursor-pointer items-center justify-center rounded-md border border-input text-[15px] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                values.transportMode === mode && "border-foreground bg-secondary font-medium",
              )}
            >
              <input
                type="radio"
                name={f("transportMode")}
                value={mode}
                checked={values.transportMode === mode}
                onChange={() => set("transportMode", mode)}
                className="sr-only"
              />
              {mode === "car" ? "Car" : "Bicycle"}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid grid-cols-2 gap-4">
        <Field id={f("totalNights")} label="Nights in total" error={problems.totalNights}>
          <Input id={f("totalNights")} type="number" inputMode="numeric" min={1} step={1} value={values.totalNights} onChange={(e) => set("totalNights", e.target.value)} {...invalid(problems.totalNights, f("totalNights"))} />
        </Field>
        <Field id={f("maxDriveHours")} label={values.transportMode === "bicycle" ? "Longest ride, hours" : "Longest drive, hours"} error={problems.maxDriveHours}>
          <Input id={f("maxDriveHours")} type="number" inputMode="decimal" min={0.5} step={0.5} value={values.maxDriveHours} onChange={(e) => set("maxDriveHours", e.target.value)} {...invalid(problems.maxDriveHours, f("maxDriveHours"))} />
        </Field>
      </div>

      <Field id={f("paceRules")} label="Pace" hint='How the nights are spread, e.g. "at least 2 nights per stop".'>
        <Textarea id={f("paceRules")} value={values.paceRules} onChange={(e) => set("paceRules", e.target.value)} rows={2} className="min-h-16" aria-describedby={`${f("paceRules")}-hint`} />
      </Field>

      <Field id={f("interests")} label="Interests" hint="One per line.">
        <Textarea id={f("interests")} value={values.interests} onChange={(e) => set("interests", e.target.value)} rows={3} className="min-h-20" aria-describedby={`${f("interests")}-hint`} />
      </Field>

      <Field id={f("constraints")} label="Constraints" hint="One per line, e.g. no ferries.">
        <Textarea id={f("constraints")} value={values.constraints} onChange={(e) => set("constraints", e.target.value)} rows={3} className="min-h-20" aria-describedby={`${f("constraints")}-hint`} />
      </Field>

      {otherError ? (
        <p role="alert" className="text-sm text-attention">
          {otherError}
        </p>
      ) : null}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}

/** aria-invalid and the error's id, for a field with a problem. */
function invalid(error: string | undefined, id: string, hasHint = false) {
  const describedBy = [hasHint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ");
  return {
    "aria-invalid": error ? true : undefined,
    ...(describedBy ? { "aria-describedby": describedBy } : {}),
  };
}

function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? (
        <p id={`${id}-hint`} className="text-sm text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="text-sm text-attention">
          {error}
        </p>
      ) : null}
    </div>
  );
}
