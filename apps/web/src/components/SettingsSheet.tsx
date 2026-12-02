import { useId, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { ChevronRight } from "lucide-react";
import { AI_SETTINGS_PATH } from "@/lib/views";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cleanName, settingsStore, sheetFor } from "@/lib/stores/settings";
import { useStore } from "@/lib/stores/store";

/** A bottom sheet on a phone, a centred dialog from `sm` up. */
export const SHEET_CLASSES =
  "gap-5 rounded-xl bg-card p-5 max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none max-sm:pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:max-w-md";

/**
 * Name and access token, mounted once at the root. It shows itself on the
 * first run (no name yet: "Your name", for the change log), when the server
 * answers 401 (then also the token), and when opened from the trip header.
 * The first two cannot be dismissed: the app needs the answer.
 */
export function SettingsSheet() {
  const state = useStore(settingsStore);
  const mode = sheetFor(state);
  const forced = mode === "first-run" || mode === "token";
  return (
    <Dialog
      open={mode !== null}
      onOpenChange={(open) => {
        if (!open && !forced) settingsStore.closeSheet();
      }}
    >
      <DialogContent
        className={SHEET_CLASSES}
        showCloseButton={!forced}
        onEscapeKeyDown={(e) => forced && e.preventDefault()}
        onPointerDownOutside={(e) => forced && e.preventDefault()}
        onInteractOutside={(e) => forced && e.preventDefault()}
      >
        <div className="flex flex-col gap-1.5 pr-8">
          <DialogTitle className="font-display text-xl font-normal">
            {mode === "first-run" ? "Welcome" : mode === "token" ? "Access token" : "Settings"}
          </DialogTitle>
          <DialogDescription>
            {mode === "first-run"
              ? "Your name goes with every change you make, so the two of you can see who changed what."
              : mode === "token"
                ? state.token
                  ? "The server did not accept the saved token. Enter the current one."
                  : "This server needs an access token. Ask whoever set it up."
                : "Stored on this device only."}
          </DialogDescription>
        </div>
        {/* Remounted each time it opens, so it starts from what is saved. */}
        {mode !== null ? (
          <SettingsForm
            initialName={state.name}
            initialToken={state.token}
            showToken={state.needsToken || mode === "settings"}
            tokenFirst={mode === "token"}
            showThemeNote={mode === "settings"}
          />
        ) : null}
        {mode === "settings" ? <AiSettingsLink /> : null}
      </DialogContent>
    </Dialog>
  );
}

/** Settings → AI lives on its own page (it is longer than this sheet); this is the way there. */
function AiSettingsLink() {
  const navigate = useNavigate();
  return (
    <div className="flex flex-col gap-1 border-t pt-4">
      <button
        type="button"
        className="-mx-2 flex min-h-11 items-center gap-3 rounded-md px-2 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => {
          settingsStore.closeSheet();
          navigate(AI_SETTINGS_PATH);
        }}
      >
        <span className="flex flex-1 flex-col">
          <span className="font-medium">AI</span>
          <span className="text-sm text-muted-foreground">The assistant&rsquo;s provider, model and key. For everyone using this server.</span>
        </span>
        <ChevronRight className="size-5 shrink-0 text-muted-foreground" aria-hidden />
      </button>
    </div>
  );
}

function SettingsForm({
  initialName,
  initialToken,
  showToken,
  tokenFirst,
  showThemeNote,
}: {
  initialName: string;
  initialToken: string;
  showToken: boolean;
  tokenFirst: boolean;
  showThemeNote: boolean;
}) {
  const client = useQueryClient();
  const nameId = useId();
  const tokenId = useId();
  const [name, setName] = useState(initialName);
  const [token, setToken] = useState(initialToken);
  const valid = cleanName(name) !== "";

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    settingsStore.save({ name, token });
    // Requests refused before (401) and everything else: load again with the new settings.
    void client.invalidateQueries();
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <Label htmlFor={nameId}>Your name</Label>
        <Input
          id={nameId}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={40}
          autoComplete="given-name"
          autoFocus={!tokenFirst}
          required
        />
      </div>
      {showToken ? (
        <div className="flex flex-col gap-2">
          <Label htmlFor={tokenId}>Access token</Label>
          <Input
            id={tokenId}
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            autoComplete="current-password"
            autoFocus={tokenFirst}
            aria-describedby={`${tokenId}-hint`}
          />
          <p id={`${tokenId}-hint`} className="text-sm text-muted-foreground">
            Only needed when the server asks for one.
          </p>
        </div>
      ) : null}
      {showThemeNote ? (
        <p className="text-sm text-muted-foreground">The theme follows your device&rsquo;s light or dark setting.</p>
      ) : null}
      <Button type="submit" disabled={!valid} className="w-full sm:w-auto sm:self-end">
        Save
      </Button>
    </form>
  );
}
