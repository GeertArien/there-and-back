import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { SHEET_CLASSES } from "@/components/ui/sheet";
import { NameField, TokenField } from "@/components/settings/fields";
import { authStore } from "@/lib/stores/auth";
import { cleanName, settingsStore, sheetFor } from "@/lib/stores/settings";
import { useStore } from "@/lib/stores/store";

/**
 * The prompt before the app can load anything: your name on the first run
 * (for the change log), and the access token whenever the server refuses
 * it. Mounted once at the root. It cannot be dismissed, since nothing works
 * without the answer; changing either later is done on the Settings page,
 * with the same fields. Not shown on a server that signs people in.
 */
export function FirstRunSheet() {
  const state = useStore(settingsStore);
  // Signed in, the server knows the name and needs no token.
  const signedIn = useStore(authStore, (s) => s.mode === "oidc");
  const mode = signedIn ? null : sheetFor(state);
  return (
    <Dialog open={mode !== null}>
      <DialogContent
        className={SHEET_CLASSES}
        showCloseButton={false}
        onEscapeKeyDown={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <div className="flex flex-col gap-1.5">
          <DialogTitle className="font-display text-xl font-normal">{mode === "token" ? "Access token" : "Welcome"}</DialogTitle>
          <DialogDescription>
            {mode === "token"
              ? state.token
                ? "The server did not accept the saved token. Enter the current one."
                : "This server needs an access token."
              : "Before you start: your name, and the access token if this server asks for one. Both stay on this device."}
          </DialogDescription>
        </div>
        {/* Remounted each time it opens, so it starts from what is saved. */}
        {mode !== null ? (
          <FirstRunForm initialName={state.name} initialToken={state.token} showToken={state.needsToken} tokenFirst={mode === "token"} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function FirstRunForm({
  initialName,
  initialToken,
  showToken,
  tokenFirst,
}: {
  initialName: string;
  initialToken: string;
  showToken: boolean;
  tokenFirst: boolean;
}) {
  const client = useQueryClient();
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
      <NameField value={name} onChange={setName} autoFocus={!tokenFirst} />
      {showToken ? <TokenField value={token} onChange={setToken} autoFocus={tokenFirst} /> : null}
      <Button type="submit" disabled={!valid} className="w-full sm:w-auto sm:self-end">
        Save
      </Button>
    </form>
  );
}
