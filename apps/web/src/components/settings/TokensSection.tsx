import { useId, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { LoadState } from "@/components/LoadState";
import { SUBHEADING, SettingsSection } from "@/components/settings/SettingsSection";
import { errorMessage } from "@/lib/api";
import { momentText } from "@/lib/format";
import { createTokenMutation, revokeTokenMutation, tokensQuery } from "@/lib/queries/sharing";
import { toast } from "@/lib/stores/toast";
import type { AccessTokenView } from "@/lib/types";

/** "Made today 09:05 · last used 30 Nov, 21:40", or "· never used". */
export function tokenLine(token: AccessTokenView, now?: Date): string {
  const made = `Made ${momentText(token.createdAt, { now })}`;
  return `${made} · ${token.lastUsedAt ? `last used ${momentText(token.lastUsedAt, { now })}` : "never used"}`;
}

/**
 * Settings → Access tokens (sign-in mode, decision 52): personal tokens for
 * MCP clients and scripts, which act as me. A new token is shown once, here,
 * with what to paste into a chat client; only the server's hash of it stays.
 * It lives in this component's state and nowhere else, so leaving the page
 * forgets it.
 */
export function TokensSection() {
  const id = useId();
  const tokens = useQuery(tokensQuery);
  const [made, setMade] = useState<{ name: string; secret: string } | null>(null);
  const [revoking, setRevoking] = useState<AccessTokenView | null>(null);
  const revoke = useMutation(revokeTokenMutation);

  return (
    <SettingsSection id={id} title="Access tokens" note="For chat clients and scripts that use this app as you. Each sees exactly your trips.">
      <div className="flex flex-col gap-6">
        {made ? <NewToken {...made} onDone={() => setMade(null)} /> : null}

        {tokens.data ? (
          tokens.data.length ? (
            <ul className="flex flex-col divide-y divide-border border-y" aria-label="Your tokens">
              {tokens.data.map((t) => (
                <li key={t.id} className="flex min-h-11 items-center gap-3 py-3">
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="font-medium break-words">{t.name}</span>
                    <span className="text-sm text-muted-foreground">{tokenLine(t)}</span>
                  </span>
                  <Button variant="ghost" className="-mr-3 text-muted-foreground" aria-label={`Revoke ${t.name}`} onClick={() => setRevoking(t)}>
                    Revoke
                  </Button>
                </li>
              ))}
            </ul>
          ) : made ? null : (
            <p className="text-muted-foreground">No tokens yet.</p>
          )
        ) : (
          <LoadState query={tokens} what="your tokens" />
        )}

        <MakeToken onMade={setMade} />
      </div>

      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null);
        }}
        title={`Revoke "${revoking?.name ?? ""}"?`}
        description="Whatever uses this token stops working at once. This cannot be undone; make a new token to connect it again."
        confirmLabel="Revoke"
        destructive
        onConfirm={() => {
          if (!revoking) return;
          const name = revoking.name;
          revoke.mutate(revoking.id, { onSuccess: () => toast.info(`"${name}" is revoked`) });
        }}
      />
    </SettingsSection>
  );
}

/** A name, then Make a token. */
function MakeToken({ onMade }: { onMade: (made: { name: string; secret: string }) => void }) {
  const id = useId();
  const [name, setName] = useState("");
  const create = useMutation(createTokenMutation);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || create.isPending) return;
    create.mutate(name.trim(), {
      onSuccess: (result) => {
        onMade({ name: result.token.name, secret: result.secret });
        setName("");
      },
    });
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor={id}>Name of a new token</Label>
        <Input
          id={id}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            create.reset();
          }}
          placeholder="Chat app on the laptop"
          maxLength={80}
          autoComplete="off"
          aria-describedby={`${id}-hint`}
        />
        <p id={`${id}-hint`} className="text-sm text-muted-foreground">
          What will use it, so you know which one to revoke later.
        </p>
      </div>
      {create.isError ? (
        <p role="alert" className="text-sm text-attention">
          {errorMessage(create.error)}
        </p>
      ) : null}
      <Button type="submit" variant="outline" className="w-full sm:w-auto sm:self-start" disabled={!name.trim() || create.isPending}>
        {create.isPending ? "Making…" : "Make a token"}
      </Button>
    </form>
  );
}

/** The token just made: shown this once, with a copy button and what a chat client needs. */
function NewToken({ name, secret, onDone }: { name: string; secret: string; onDone: () => void }) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const mcpUrl = `${window.location.origin}/api/mcp`;

  const copy = async () => {
    try {
      // Only on https or localhost; elsewhere the browser has no clipboard API.
      await navigator.clipboard.writeText(secret);
      toast.info("The token is copied");
    } catch {
      field.current?.focus();
      field.current?.select();
      toast.info("Select the token and copy it");
    }
  };

  return (
    <section aria-labelledby={id} className="flex flex-col gap-4 rounded-md border border-input bg-card p-4">
      <h3 id={id} className={SUBHEADING}>
        New token: {name}
      </h3>
      <p>Copy it now. It will not be shown again; if it is lost, revoke it and make another.</p>
      <div className="flex gap-2">
        <Input
          ref={field}
          readOnly
          value={secret}
          aria-label="The new token"
          spellCheck={false}
          className="min-w-0 flex-1 font-mono"
          onFocus={(e) => e.currentTarget.select()}
        />
        <Button type="button" onClick={() => void copy()}>
          Copy
        </Button>
      </div>
      <div className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">For a chat client over MCP, the address and the header:</p>
        <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap select-all" aria-label="For a chat client">
          {`${mcpUrl}\nAuthorization: Bearer ${secret}`}
        </pre>
      </div>
      <Button type="button" variant="ghost" className="-ml-3 self-start" onClick={onDone}>
        Done
      </Button>
    </section>
  );
}
