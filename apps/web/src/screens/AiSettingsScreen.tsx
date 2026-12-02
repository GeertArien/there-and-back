import { useId, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LoadState } from "@/components/LoadState";
import { ProviderSheet } from "@/components/ai/ProviderSheet";
import { errorMessage, listAiModels, type AiProviderView, type AiSettings } from "@/lib/api";
import { KIND_LABELS, addressOf, aiSettingsQuery, keyLine, setAssistantMutation } from "@/lib/queries/ai-settings";
import { toast } from "@/lib/stores/toast";
import { cn } from "@/lib/utils";

const heading = "text-sm font-medium tracking-wide text-muted-foreground uppercase";
const select =
  "h-11 w-full rounded-md border border-input bg-card px-3 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

/**
 * Settings → AI (decision 42): which provider and model the assistant uses,
 * and the providers with their addresses and keys. Reached from the settings
 * sheet and from the assistant when it is not set up.
 */
export function AiSettingsScreen() {
  const settings = useQuery(aiSettingsQuery);
  const navigate = useNavigate();
  // Back where we came from (a trip), or to the trips when opened directly.
  const back = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) navigate(-1);
    else navigate("/trips");
  };

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-30 border-b bg-background/95 pt-[env(safe-area-inset-top)] backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <div className="mx-auto flex h-14 w-full max-w-xl items-center gap-1 px-2">
          <Button variant="ghost" size="icon" aria-label="Back" className="text-muted-foreground" onClick={back}>
            <ChevronLeft className="size-5" />
          </Button>
          <h1 className="min-w-0 flex-1 truncate font-display text-xl">AI</h1>
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-10 px-5 pt-6 pb-24">
        {settings.data ? <AiSettingsBody settings={settings.data} /> : <LoadState query={settings} what="the AI settings" />}
      </main>
    </div>
  );
}

function AiSettingsBody({ settings }: { settings: AiSettings }) {
  const providersId = useId();
  // undefined: closed; null: a new provider.
  const [editing, setEditing] = useState<AiProviderView | null | undefined>(undefined);

  return (
    <>
      <p className="text-muted-foreground">
        The assistant sends your questions and the trip to the provider chosen here. Keys are saved encrypted on this server and never shown again.
      </p>

      {settings.override ? (
        <p role="note" className="rounded-md border border-input bg-card p-3 text-sm">
          {settings.override.message}
        </p>
      ) : null}

      <AssistantChoice key={`${settings.assistant?.providerId ?? ""}/${settings.assistant?.model ?? ""}/${settings.assistant?.maxTokens ?? ""}`} settings={settings} />

      <section aria-labelledby={providersId} className="flex flex-col gap-3">
        <h2 id={providersId} className={heading}>
          Providers
        </h2>
        {settings.secrets.notice ? <p className="text-sm text-attention">{settings.secrets.notice}</p> : null}
        {settings.providers.length ? (
          <ul className="flex flex-col divide-y divide-border border-y" aria-label="Providers">
            {settings.providers.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => setEditing(p)}
                  className="flex min-h-11 w-full items-center gap-3 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label={`${p.name}: edit`}
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="font-medium">{p.name}</span>
                    <span className="truncate text-sm text-muted-foreground">
                      {[KIND_LABELS[p.kind], addressOf(p)].filter(Boolean).join(" · ")}
                    </span>
                    <span className={cn("text-sm", p.keyProblem ? "text-attention" : "text-muted-foreground")}>{keyLine(p)}</span>
                  </span>
                  <ChevronRight className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">No providers yet. Add one: Anthropic with an API key, or an OpenAI-compatible endpoint such as a local Ollama.</p>
        )}
        <Button variant="outline" className="self-start" onClick={() => setEditing(null)}>
          <Plus /> Add a provider
        </Button>
      </section>

      <ProviderSheet
        open={editing !== undefined}
        onOpenChange={(open) => {
          if (!open) setEditing(undefined);
        }}
        provider={editing ?? null}
        canSaveKeys={settings.secrets.canSaveKeys}
        secretsNotice={settings.secrets.notice}
        usedByAssistant={!!editing && settings.assistant?.providerId === editing.id}
      />
    </>
  );
}

/** "The assistant uses: <provider> / <model>", and the pickers to change it. */
function AssistantChoice({ settings }: { settings: AiSettings }) {
  const id = useId();
  const saved = settings.assistant;
  const [providerId, setProviderId] = useState(saved?.providerId ?? "");
  const [model, setModel] = useState(saved?.model ?? "");
  const [maxTokens, setMaxTokens] = useState(saved?.maxTokens ? String(saved.maxTokens) : "");
  const [offered, setOffered] = useState<{ forProvider: string; models: string[] } | null>(null);
  const [fetchNote, setFetchNote] = useState<string | null>(null);
  const [fetching, setFetching] = useState(false);
  const save = useMutation(setAssistantMutation);

  const provider = settings.providers.find((p) => p.id === providerId) ?? null;
  const suggestions = provider?.kind === "anthropic" ? settings.suggestions.anthropicModels : [];
  const models = offered && offered.forProvider === providerId ? offered.models : [];
  const changed =
    providerId !== (saved?.providerId ?? "") ||
    (providerId !== "" && (model.trim() !== (saved?.model ?? "") || maxTokens.trim() !== (saved?.maxTokens ? String(saved.maxTokens) : "")));

  const chooseProvider = (next: string) => {
    setProviderId(next);
    setFetchNote(null);
    const p = settings.providers.find((x) => x.id === next);
    // The saved model when going back to the saved provider; Anthropic's default otherwise.
    setModel(next === saved?.providerId ? saved.model : p?.kind === "anthropic" ? (settings.suggestions.anthropicModels[0] ?? "") : "");
  };

  const fetchModels = async () => {
    if (!provider) return;
    setFetching(true);
    setFetchNote(null);
    try {
      const listed = await listAiModels({ providerId: provider.id });
      setOffered({ forProvider: provider.id, models: listed.models });
      setFetchNote(listed.models.length ? null : "The provider listed no models; type the name.");
    } catch (err) {
      setFetchNote(errorMessage(err));
    } finally {
      setFetching(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const tokens = maxTokens.trim() ? Number(maxTokens.trim()) : null;
    save.mutate(
      providerId ? { providerId, model: model.trim() || null, maxTokens: tokens } : { providerId: null },
      { onSuccess: () => toast.info(providerId ? "The assistant's provider is saved" : "The assistant is off") },
    );
  };

  return (
    <section aria-labelledby={`${id}-h`} className="flex flex-col gap-4">
      <h2 id={`${id}-h`} className={heading}>
        Assistant
      </h2>
      <p className={cn(settings.status.available ? "" : "text-muted-foreground")} aria-live="polite">
        {settings.status.available && saved && !settings.override ? (
          <>
            The assistant uses: <span className="font-medium">{saved.providerName}</span> / <span className="inline-block font-medium break-all">{saved.model}</span>
          </>
        ) : (
          settings.status.message
        )}
      </p>
      {settings.providers.length ? (
        <form onSubmit={submit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-provider`}>Provider</Label>
            <select id={`${id}-provider`} className={select} value={providerId} onChange={(e) => chooseProvider(e.target.value)}>
              <option value="">Off: no assistant</option>
              {settings.providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          {provider ? (
            <>
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${id}-model`}>Model</Label>
                <Input
                  id={`${id}-model`}
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  spellCheck={false}
                  autoCapitalize="none"
                  maxLength={200}
                  placeholder={provider.kind === "anthropic" ? settings.suggestions.anthropicModels[0] : "The model name, e.g. llama3.2"}
                  required={provider.kind !== "anthropic"}
                />
                {suggestions.length ? (
                  <div className="flex flex-wrap gap-2" aria-label="Suggested models">
                    {suggestions.map((m) => (
                      <Button
                        key={m}
                        type="button"
                        variant={m === model.trim() ? "secondary" : "outline"}
                        className="h-11 px-3 text-sm font-normal"
                        aria-pressed={m === model.trim()}
                        onClick={() => setModel(m)}
                      >
                        {m}
                      </Button>
                    ))}
                  </div>
                ) : null}
                {provider.kind === "openai-compatible" ? (
                  <div className="flex flex-col gap-2">
                    {models.length ? (
                      <select
                        aria-label="Models from the provider"
                        className={select}
                        value={models.includes(model.trim()) ? model.trim() : ""}
                        onChange={(e) => e.target.value && setModel(e.target.value)}
                      >
                        <option value="">Choose one of {models.length} models…</option>
                        {models.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <Button type="button" variant="outline" className="self-start" onClick={() => void fetchModels()} disabled={fetching}>
                        {fetching ? "Fetching…" : "Fetch models"}
                      </Button>
                    )}
                    {fetchNote ? <p className="text-sm text-muted-foreground">{fetchNote}</p> : null}
                  </div>
                ) : null}
              </div>

              <div className="flex flex-col gap-2">
                <Label htmlFor={`${id}-tokens`}>Most tokens per answer (optional)</Label>
                <Input
                  id={`${id}-tokens`}
                  value={maxTokens}
                  onChange={(e) => setMaxTokens(e.target.value.replace(/[^\d]/g, ""))}
                  inputMode="numeric"
                  placeholder={provider.kind === "anthropic" ? "32000" : "The provider's default"}
                  aria-describedby={`${id}-tokens-hint`}
                />
                <p id={`${id}-tokens-hint`} className="text-sm text-muted-foreground">
                  Empty: {provider.kind === "anthropic" ? "32,000." : "no cap (local models refuse one above their context)."}
                </p>
              </div>
            </>
          ) : null}

          {save.isError ? (
            <p role="alert" className="text-sm text-attention">
              {errorMessage(save.error)}
            </p>
          ) : null}
          <Button type="submit" className="w-full sm:w-auto sm:self-start" disabled={!changed || save.isPending}>
            {providerId ? "Use this for the assistant" : "Turn the assistant off"}
          </Button>
        </form>
      ) : null}
    </section>
  );
}
