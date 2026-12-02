import { useId, useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { SHEET_CLASSES } from "@/components/SettingsSheet";
import { errorMessage, testAiProvider, type AiProbeInput, type AiProviderKind, type AiProviderView } from "@/lib/api";
import {
  KIND_LABELS,
  providerInput,
  removeProviderMutation,
  saveProviderMutation,
  type ProviderForm,
} from "@/lib/queries/ai-settings";
import { toast } from "@/lib/stores/toast";
import { cn } from "@/lib/utils";

/**
 * Add a provider, or change one: its name, address and key. The key is
 * write-only. A saved key is never shown, only that there is one; typing a
 * new one replaces it, "Remove key" removes it, and anything else keeps it.
 */
export function ProviderSheet({
  open,
  onOpenChange,
  provider,
  canSaveKeys,
  secretsNotice,
  usedByAssistant,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** null: a new provider. */
  provider: AiProviderView | null;
  /** False without a usable SECRETS_KEY on the server: no key field. */
  canSaveKeys: boolean;
  /** The server's sentence on why keys cannot be saved. */
  secretsNotice: string | null;
  usedByAssistant: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(SHEET_CLASSES, "max-h-[92dvh] overflow-y-auto")}
        onOpenAutoFocus={(e) => {
          // Editing starts from reading what is saved: no field (and no phone keyboard) takes focus.
          if (provider) {
            e.preventDefault();
            (e.currentTarget as HTMLElement).focus();
          }
        }}
      >
        <div className="flex flex-col gap-1.5 pr-8">
          <DialogTitle className="font-display text-xl font-normal">{provider ? provider.name : "Add a provider"}</DialogTitle>
          <DialogDescription>
            {provider ? KIND_LABELS[provider.kind] : "Where the assistant's questions go. Keys are saved encrypted and never shown again."}
          </DialogDescription>
        </div>
        {/* Mounted only while open, so it starts from what is saved and forgets what was typed. */}
        {open ? (
          <ProviderFormView
            provider={provider}
            canSaveKeys={canSaveKeys}
            secretsNotice={secretsNotice}
            usedByAssistant={usedByAssistant}
            onDone={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

const ADDRESS_EXAMPLES = "For example https://api.openai.com/v1 (OpenAI), https://openrouter.ai/api/v1 (OpenRouter) or http://localhost:11434/v1 (a local Ollama).";

export function ProviderFormView({
  provider,
  canSaveKeys,
  secretsNotice,
  usedByAssistant,
  onDone,
}: {
  provider: AiProviderView | null;
  canSaveKeys: boolean;
  secretsNotice: string | null;
  usedByAssistant: boolean;
  onDone: () => void;
}) {
  const id = useId();
  const [form, setForm] = useState<ProviderForm>({
    kind: provider?.kind ?? "anthropic",
    name: provider?.name ?? "",
    baseUrl: provider?.baseUrl ?? "",
    apiKey: "",
    removeKey: false,
  });
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const save = useMutation(saveProviderMutation);
  const remove = useMutation(removeProviderMutation);
  const set = (patch: Partial<ProviderForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setTest(null);
  };
  const openAi = form.kind === "openai-compatible";
  const savedKey = !!provider?.hasKey && !form.removeKey;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(
      { id: provider?.id, input: providerInput(form, provider) },
      {
        onSuccess: (saved) => {
          toast.info(provider ? `${saved.name} saved` : `${saved.name} added`);
          onDone();
        },
      },
    );
  };

  /** Tests what is in the form now: typed values over the saved ones. */
  const runTest = async () => {
    const input = providerInput(form, provider);
    const probe: AiProbeInput = {
      ...(provider ? { providerId: provider.id } : {}),
      kind: form.kind,
      ...(openAi ? { baseUrl: input.baseUrl ?? null } : {}),
      ...("apiKey" in input ? { apiKey: input.apiKey } : {}),
    };
    setTesting(true);
    setTest(null);
    try {
      setTest(await testAiProvider(probe));
    } catch (err) {
      setTest({ ok: false, message: errorMessage(err) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-5" autoComplete="off">
      {provider ? null : (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">Kind</legend>
          {(["anthropic", "openai-compatible"] as AiProviderKind[]).map((kind) => (
            <label
              key={kind}
              className={cn(
                "flex min-h-11 cursor-pointer items-center gap-3 rounded-md border px-3 py-2",
                form.kind === kind ? "border-ring bg-tint-soft" : "border-input",
              )}
            >
              <input
                type="radio"
                name={`${id}-kind`}
                value={kind}
                checked={form.kind === kind}
                onChange={() => set({ kind })}
                className="size-4 accent-[var(--tint)]"
              />
              <span className="flex flex-col">
                <span>{KIND_LABELS[kind]}</span>
                <span className="text-sm text-muted-foreground">
                  {kind === "anthropic" ? "Claude, with an Anthropic API key." : "OpenAI, OpenRouter, or a local Ollama or LM Studio."}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
      )}

      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-name`}>Name</Label>
        <Input
          id={`${id}-name`}
          value={form.name}
          onChange={(e) => set({ name: e.target.value })}
          maxLength={80}
          placeholder={openAi ? "Ollama at home" : "Anthropic"}
          required
        />
      </div>

      {openAi ? (
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-url`}>Address</Label>
          <Input
            id={`${id}-url`}
            value={form.baseUrl}
            onChange={(e) => set({ baseUrl: e.target.value })}
            inputMode="url"
            spellCheck={false}
            autoCapitalize="none"
            placeholder="https://api.openai.com/v1"
            aria-describedby={`${id}-url-hint`}
            required
          />
          <p id={`${id}-url-hint`} className="text-sm text-muted-foreground">
            {ADDRESS_EXAMPLES}
          </p>
          {provider?.warning ? <p className="text-sm text-attention">{provider.warning}</p> : null}
        </div>
      ) : null}

      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-key`}>{openAi ? "API key (optional)" : "API key"}</Label>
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
              provider={provider}
              typed={form.apiKey.trim() !== ""}
              removing={form.removeKey}
              openAi={openAi}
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
        <Button type="button" variant="outline" className="self-start" onClick={() => void runTest()} disabled={testing}>
          {testing ? "Testing…" : "Test"}
        </Button>
        {test ? (
          <p role="status" className={cn("text-sm", test.ok ? "text-tint" : "text-attention")}>
            {test.message}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            {savedKey && !form.apiKey ? "Uses the saved key. " : ""}One short request; no trip data is sent.
          </p>
        )}
      </div>

      {save.isError ? (
        <p role="alert" className="text-sm text-attention">
          {errorMessage(save.error)}
        </p>
      ) : null}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
        {provider ? (
          <Button type="button" variant="ghost" onClick={() => setConfirmRemove(true)} disabled={remove.isPending}>
            <Trash2 className="text-destructive" /> Remove provider
          </Button>
        ) : (
          <span />
        )}
        <Button type="submit" disabled={save.isPending || form.name.trim() === ""} className="w-full sm:w-auto">
          {provider ? "Save" : "Add"}
        </Button>
      </div>

      {provider ? (
        <ConfirmDialog
          open={confirmRemove}
          onOpenChange={setConfirmRemove}
          title={`Remove ${provider.name}?`}
          description={
            "Its saved key is deleted with it." +
            (usedByAssistant ? " The assistant uses it, so the assistant is off until you choose another provider." : "")
          }
          confirmLabel="Remove"
          destructive
          onConfirm={() =>
            remove.mutate(provider, {
              onSuccess: () => {
                toast.info(`${provider.name} removed`);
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
  provider,
  typed,
  removing,
  openAi,
  onRemove,
  onKeep,
}: {
  id: string;
  provider: AiProviderView | null;
  typed: boolean;
  removing: boolean;
  openAi: boolean;
  onRemove: () => void;
  onKeep: () => void;
}) {
  if (!provider?.hasKey) {
    return (
      <p id={id} className="text-sm text-muted-foreground">
        {openAi ? "Local models usually need none. " : ""}Saved encrypted on the server; never shown again.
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
      <p className={cn("text-sm", provider.keyProblem ? "text-attention" : "text-muted-foreground")}>
        {typed ? "The new key replaces the saved one when you save." : (provider.keyProblem ?? "A key is saved. Type a new one to replace it.")}
      </p>
      {/* An Anthropic provider cannot do without its key; only replacing it makes sense. */}
      {openAi && !typed ? (
        <Button type="button" variant="link" className="h-11 px-0" onClick={onRemove}>
          Remove key
        </Button>
      ) : null}
    </div>
  );
}
