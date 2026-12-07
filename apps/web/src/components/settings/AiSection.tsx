import { useId, useState, type FormEvent, type Ref } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LoadState } from "@/components/LoadState";
import { ProviderSheet } from "@/components/ai/ProviderSheet";
import { SUBHEADING, SettingsSection } from "@/components/settings/SettingsSection";
import { errorMessage, listAiModels, type AiProviderView, type AiSettings } from "@/lib/api";
import { KIND_LABELS, addressOf, aiSettingsQuery, keyLine, setAssistantMutation } from "@/lib/queries/ai-settings";
import { toast } from "@/lib/stores/toast";
import { cn } from "@/lib/utils";

const select =
  "h-11 w-full rounded-md border border-input bg-card px-3 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

/**
 * Settings → AI (decision 42), a section of the Settings page: which
 * provider and model the assistant uses, and the providers with their
 * addresses and keys. Unlike the rest of the page it is the server's, so it
 * applies to everyone using it. A provider is added or changed in a sheet.
 */
export function AiSection({ headingRef, readOnly = false }: { headingRef?: Ref<HTMLHeadingElement>; readOnly?: boolean }) {
  const settings = useQuery(aiSettingsQuery);
  const id = useId();
  return (
    <SettingsSection id={id} title="AI" note="For everyone using this server." headingRef={headingRef}>
      {settings.data ? (
        readOnly ? (
          <AiSettingsSummary settings={settings.data} />
        ) : (
          <AiSettingsBody settings={settings.data} />
        )
      ) : (
        <LoadState query={settings} what="the AI settings" />
      )}
    </SettingsSection>
  );
}

/**
 * Signed in without being an admin (decision 51): what the assistant uses,
 * in sentences, instead of a form that could not be saved. Admins come from
 * the sign-in, so the way to change this is to ask one.
 */
function AiSettingsSummary({ settings }: { settings: AiSettings }) {
  const saved = settings.assistant;
  return (
    <div className="flex flex-col gap-4">
      <p aria-live="polite">
        {settings.status.available && saved && !settings.override ? (
          <>
            The assistant uses: <span className="font-medium">{saved.providerName}</span> / <span className="inline-block font-medium break-all">{saved.model}</span>
          </>
        ) : (
          settings.status.message
        )}
      </p>
      {settings.providers.length ? (
        <p className="text-muted-foreground">
          {settings.providers.length === 1 ? "Provider set up: " : "Providers set up: "}
          {settings.providers.map((p) => p.name).join(", ")}.
        </p>
      ) : null}
      <p className="text-muted-foreground">Only an admin of this app can change these settings.</p>
    </div>
  );
}

function AiSettingsBody({ settings }: { settings: AiSettings }) {
  const providersId = useId();
  // undefined: closed; null: a new provider.
  const [editing, setEditing] = useState<AiProviderView | null | undefined>(undefined);

  return (
    <div className="flex flex-col gap-8">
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
        <h3 id={providersId} className={SUBHEADING}>
          Providers
        </h3>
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
    </div>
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
      <h3 id={`${id}-h`} className={SUBHEADING}>
        Assistant
      </h3>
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
