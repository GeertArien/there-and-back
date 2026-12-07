// The name and token fields, shared by the first-run sheet and the Settings
// page so both ask the same thing in the same words.
import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const NAME_HINT = "Shown with every change you make, so the two of you can see who changed what.";
export const TOKEN_HINT = "The password this server asks for before it shows anything; ask whoever set it up.";

export function NameField({ value, onChange, autoFocus = false }: { value: string; onChange: (value: string) => void; autoFocus?: boolean }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>Your name</Label>
      <Input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        maxLength={40}
        autoComplete="given-name"
        autoFocus={autoFocus}
        required
        aria-describedby={`${id}-hint`}
      />
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">
        {NAME_HINT}
      </p>
    </div>
  );
}

export function TokenField({
  value,
  onChange,
  autoFocus = false,
  invalid = false,
}: {
  value: string;
  onChange: (value: string) => void;
  autoFocus?: boolean;
  /** The server refused what is typed; the message itself is shown by the form. */
  invalid?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>Access token</Label>
      <Input
        id={id}
        type="password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="current-password"
        spellCheck={false}
        autoCapitalize="none"
        autoFocus={autoFocus}
        aria-invalid={invalid || undefined}
        aria-describedby={`${id}-hint`}
      />
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">
        {TOKEN_HINT}
      </p>
    </div>
  );
}
