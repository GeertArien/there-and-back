import { useId, useState, type FormEvent, type Ref } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SHEET_CLASSES } from "@/components/ui/sheet";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { LoadState } from "@/components/LoadState";
import { SettingsSection } from "@/components/settings/SettingsSection";
import { errorMessage, testToolServer, type ToolServerTest, type ToolServerView, type ToolServers } from "@/lib/api";
import {
  enableToolServerMutation,
  hostOf,
  removeToolServerMutation,
  saveToolServerMutation,
  statusLine,
  toolServerInput,
  toolServersQuery,
  TOOL_SERVERS_KEY,
  type ToolServerForm,
} from "@/lib/queries/tool-servers";
import { toast } from "@/lib/stores/toast";
import { cn } from "@/lib/utils";

/**
 * Settings → Tool servers (decision 53): MCP servers whose tools the
 * assistant may use, such as a web search. Built like the AI section: the
 * server's, for everyone using it; a server is added or changed in a sheet,
 * with a Test; keys are write-only. Signed in without being an admin, it
 * only reads.
 */
export function ToolServersSection({ headingRef, readOnly = false }: { headingRef?: Ref<HTMLHeadingElement>; readOnly?: boolean }) {
  const settings = useQuery(toolServersQuery);
  const id = useId();
  return (
    <SettingsSection id={id} title="Tool servers" note="For everyone using this server." headingRef={headingRef}>
      {settings.data ? (
        readOnly ? (
          <ToolServersSummary settings={settings.data} />
        ) : (
          <ToolServersBody settings={settings.data} />
        )
      ) : (
        <LoadState query={settings} what="the tool servers" />
      )}
    </SettingsSection>
  );
}

/** For someone who is not an admin: which servers there are, in sentences. */
function ToolServersSummary({ settings }: { settings: ToolServers }) {
  const on = settings.servers.filter((s) => s.enabled);
  return (
    <div className="flex flex-col gap-4">
      <p>
        {on.length
          ? `The assistant can use tools from: ${on.map((s) => s.name).join(", ")}.`
          : "The assistant uses no tool servers, so it cannot search the web."}
      </p>
      {settings.builtIn ? <p className="text-muted-foreground">{settings.builtIn.message}</p> : null}
      <p className="text-muted-foreground">Only an admin of this app can change these settings.</p>
    </div>
  );
}

function ToolServersBody({ settings }: { settings: ToolServers }) {
  // undefined: closed; null: a new server.
  const [editing, setEditing] = useState<ToolServerView | null | undefined>(undefined);
  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted-foreground">
        MCP servers over streamable HTTP, such as a web search. The assistant may send them what it looks up; what comes back is read as outside text, never as
        instructions.
      </p>
      {settings.builtIn ? (
        <p role="note" className="rounded-md border border-input bg-card p-3 text-sm">
          {settings.builtIn.message}
        </p>
      ) : null}
      {settings.secrets.notice ? <p className="text-sm text-attention">{settings.secrets.notice}</p> : null}
      {settings.servers.length ? (
        <ul className="flex flex-col divide-y divide-border border-y" aria-label="Tool servers">
          {settings.servers.map((s) => (
            <ServerRow key={s.id} server={s} onEdit={() => setEditing(s)} />
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">No tool servers yet. Without one the assistant cannot search the web.</p>
      )}
      <Button variant="outline" className="self-start" onClick={() => setEditing(null)}>
        <Plus /> Add a tool server
      </Button>
      <ToolServerSheet
        open={editing !== undefined}
        onOpenChange={(open) => {
          if (!open) setEditing(undefined);
        }}
        server={editing ?? null}
        canSaveKeys={settings.secrets.canSaveKeys}
        secretsNotice={settings.secrets.notice}
      />
    </div>
  );
}

function ServerRow({ server, onEdit }: { server: ToolServerView; onEdit: () => void }) {
  const enable = useMutation(enableToolServerMutation);
  const line = statusLine(server);
  const enabled = enable.isPending ? enable.variables.enabled : server.enabled;
  return (
    <li className="flex items-center gap-2">
      <button
        type="button"
        onClick={onEdit}
        className="flex min-h-11 min-w-0 flex-1 items-center gap-3 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={`${server.name}: edit`}
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-medium">{server.name}</span>
          <span className="truncate text-sm text-muted-foreground">
            {hostOf(server.url)} · {server.hasKey ? "Key saved" : "No key"}
          </span>
          <span className={cn("text-sm break-words", line.attention ? "text-attention" : "text-muted-foreground")}>{line.text}</span>
        </span>
        <ChevronRight className="size-5 shrink-0 text-muted-foreground" aria-hidden />
      </button>
      <label className="flex min-h-11 shrink-0 cursor-pointer items-center px-1">
        <span className="sr-only">{`Use ${server.name}`}</span>
        <input
          type="checkbox"
          role="switch"
          checked={enabled}
          disabled={enable.isPending}
          onChange={(e) =>
            enable.mutate(
              { id: server.id, enabled: e.target.checked },
              { onError: (err) => toast.error(errorMessage(err, `${server.name} could not be changed.`)) },
            )
          }
          className="peer sr-only"
        />
        {/* A plain switch: the track and its knob, drawn from the checkbox's state. */}
        <span
          aria-hidden
          className="relative h-6 w-10 rounded-full bg-muted transition-colors peer-checked:bg-tint peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-disabled:opacity-50 after:absolute after:top-0.5 after:left-0.5 after:size-5 after:rounded-full after:bg-background after:shadow after:transition-transform peer-checked:after:translate-x-4"
        />
      </label>
    </li>
  );
}

/**
 * Add a tool server, or change one: its name, address and key. A saved key
 * is never shown, only that there is one; typing a new one replaces it,
 * "Remove key" removes it, and anything else keeps it.
 */
function ToolServerSheet({
  open,
  onOpenChange,
  server,
  canSaveKeys,
  secretsNotice,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  server: ToolServerView | null;
  canSaveKeys: boolean;
  secretsNotice: string | null;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(SHEET_CLASSES, "max-h-[92dvh] overflow-y-auto")}
        onOpenAutoFocus={(e) => {
          // Editing starts from reading what is saved: no field (and no phone keyboard) takes focus.
          if (server) {
            e.preventDefault();
            (e.currentTarget as HTMLElement).focus();
          }
        }}
      >
        <div className="flex flex-col gap-1.5 pr-8">
          <DialogTitle className="font-display text-xl font-normal">{server ? server.name : "Add a tool server"}</DialogTitle>
          <DialogDescription>
            {server ? hostOf(server.url) : "An MCP server over streamable HTTP. Keys are saved encrypted and never shown again."}
          </DialogDescription>
        </div>
        {/* Mounted only while open, so it starts from what is saved and forgets what was typed. */}
        {open ? (
          <ToolServerFormView server={server} canSaveKeys={canSaveKeys} secretsNotice={secretsNotice} onDone={() => onOpenChange(false)} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ToolServerFormView({
  server,
  canSaveKeys,
  secretsNotice,
  onDone,
}: {
  server: ToolServerView | null;
  canSaveKeys: boolean;
  secretsNotice: string | null;
  onDone: () => void;
}) {
  const id = useId();
  const client = useQueryClient();
  const [form, setForm] = useState<ToolServerForm>({ name: server?.name ?? "", url: server?.url ?? "", apiKey: "", removeKey: false });
  const [test, setTest] = useState<ToolServerTest | null>(null);
  const [testing, setTesting] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const save = useMutation(saveToolServerMutation);
  const remove = useMutation(removeToolServerMutation);
  const set = (patch: Partial<ToolServerForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setTest(null);
  };
  const savedKey = !!server?.hasKey && !form.removeKey;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(
      { id: server?.id, input: toolServerInput(form) },
      {
        onSuccess: (saved) => {
          toast.info(server ? `${saved.name} saved` : `${saved.name} added`);
          onDone();
        },
      },
    );
  };

  /** Tests what is in the form now: typed values over the saved ones. */
  const runTest = async () => {
    const input = toolServerInput(form);
    setTesting(true);
    setTest(null);
    try {
      setTest(
        await testToolServer({
          ...(server ? { serverId: server.id } : {}),
          url: input.url,
          ...("apiKey" in input ? { apiKey: input.apiKey } : {}),
        }),
      );
    } catch (err) {
      setTest({ ok: false, message: errorMessage(err), tools: [] });
    } finally {
      setTesting(false);
      // A test of a saved server updates its state line in the list.
      if (server) void client.invalidateQueries({ queryKey: TOOL_SERVERS_KEY });
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-5" autoComplete="off">
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-name`}>Name</Label>
        <Input id={`${id}-name`} value={form.name} onChange={(e) => set({ name: e.target.value })} maxLength={80} placeholder="Search" required />
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-url`}>Address</Label>
        <Input
          id={`${id}-url`}
          value={form.url}
          onChange={(e) => set({ url: e.target.value })}
          inputMode="url"
          spellCheck={false}
          autoCapitalize="none"
          placeholder="https://gateway.example/mcp"
          aria-describedby={`${id}-url-hint`}
          required
        />
        <p id={`${id}-url-hint`} className="text-sm text-muted-foreground">
          The server&rsquo;s streamable HTTP address. Redirects are refused, so the key only ever goes here.
        </p>
        {server?.warning ? <p className="text-sm text-attention">{server.warning}</p> : null}
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-key`}>Key (optional)</Label>
        {canSaveKeys ? (
          <>
            <Input
              id={`${id}-key`}
              type="password"
              value={form.apiKey}
              onChange={(e) => set({ apiKey: e.target.value, removeKey: false })}
              // Not the browser's saved passwords: this is a key for a service, typed once.
              autoComplete="new-password"
              spellCheck={false}
              autoCapitalize="none"
              aria-describedby={`${id}-key-hint`}
            />
            <KeyHint
              id={`${id}-key-hint`}
              server={server}
              typed={form.apiKey.trim() !== ""}
              removing={form.removeKey}
              onRemove={() => set({ removeKey: true, apiKey: "" })}
              onKeep={() => set({ removeKey: false })}
            />
          </>
        ) : (
          <p id={`${id}-key`} className="text-sm text-attention">
            {secretsNotice}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <Button type="button" variant="outline" className="self-start" onClick={() => void runTest()} disabled={testing || form.url.trim() === ""}>
          {testing ? "Testing…" : "Test"}
        </Button>
        {test ? (
          <p role="status" className={cn("text-sm break-words", test.ok ? "text-tint" : "text-attention")}>
            {test.message}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            {savedKey && !form.apiKey ? "Uses the saved key. " : ""}Connects and asks for its tools; no trip data is sent.
          </p>
        )}
      </div>

      {save.isError ? (
        <p role="alert" className="text-sm text-attention">
          {errorMessage(save.error)}
        </p>
      ) : null}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
        {server ? (
          <Button type="button" variant="ghost" onClick={() => setConfirmRemove(true)} disabled={remove.isPending}>
            <Trash2 className="text-destructive" /> Remove tool server
          </Button>
        ) : (
          <span />
        )}
        <Button type="submit" disabled={save.isPending || form.name.trim() === "" || form.url.trim() === ""} className="w-full sm:w-auto">
          {server ? "Save" : "Add"}
        </Button>
      </div>

      {server ? (
        <ConfirmDialog
          open={confirmRemove}
          onOpenChange={setConfirmRemove}
          title={`Remove ${server.name}?`}
          description="Its saved key is deleted with it, and the assistant no longer gets its tools."
          confirmLabel="Remove"
          destructive
          onConfirm={() =>
            remove.mutate(server, {
              onSuccess: () => {
                toast.info(`${server.name} removed`);
                onDone();
              },
            })
          }
        />
      ) : null}
    </form>
  );
}

/** Under the key field: what happens to the saved key on Save. */
function KeyHint({
  id,
  server,
  typed,
  removing,
  onRemove,
  onKeep,
}: {
  id: string;
  server: ToolServerView | null;
  typed: boolean;
  removing: boolean;
  onRemove: () => void;
  onKeep: () => void;
}) {
  if (!server?.hasKey) {
    return (
      <p id={id} className="text-sm text-muted-foreground">
        Sent as a bearer token to this address only. Saved encrypted on the server; never shown again.
      </p>
    );
  }
  if (removing) {
    return (
      <div id={id} className="flex flex-wrap items-center gap-x-3">
        <p className="text-sm text-attention">The saved key will be removed when you save.</p>
        <Button type="button" variant="link" className="h-11 px-0" onClick={onKeep}>
          Keep it
        </Button>
      </div>
    );
  }
  return (
    <div id={id} className="flex flex-wrap items-center gap-x-3">
      <p className={cn("text-sm", server.keyProblem ? "text-attention" : "text-muted-foreground")}>
        {typed ? "The new key replaces the saved one when you save." : (server.keyProblem ?? "Key saved. Type a new one to replace it.")}
      </p>
      {!typed ? (
        <Button type="button" variant="link" className="h-11 px-0" onClick={onRemove}>
          Remove key
        </Button>
      ) : null}
    </div>
  );
}
