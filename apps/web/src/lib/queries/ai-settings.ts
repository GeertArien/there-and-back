import { mutationOptions, queryOptions, type QueryClient } from "@tanstack/react-query";
import {
  addAiProvider,
  getAiSettings,
  removeAiProvider,
  setAssistantChoice,
  updateAiProvider,
  type AiProviderInput,
  type AiProviderKind,
  type AiProviderView,
} from "@/lib/api";
import { ASSISTANT_STATUS_KEY } from "@/assistant/queries";

/**
 * Settings → AI (decision 42). The server checks every change (addresses,
 * keys, models), so edits wait for its answer instead of showing a guess,
 * and afterwards the settings and the assistant's status load again: a
 * provider chosen here makes the assistant available without a reload.
 */
export const AI_SETTINGS_KEY = ["ai-settings"] as const;

export const aiSettingsQuery = queryOptions({
  queryKey: AI_SETTINGS_KEY,
  queryFn: ({ signal }) => getAiSettings(signal),
});

/** After any change: the settings and the assistant's status, together. */
export function refreshAi(client: QueryClient): Promise<void> {
  return Promise.all([
    client.invalidateQueries({ queryKey: AI_SETTINGS_KEY }),
    client.invalidateQueries({ queryKey: ASSISTANT_STATUS_KEY }),
  ]).then(() => undefined);
}

/** The form's own state: what is typed, never what is saved. */
export interface ProviderForm {
  kind: AiProviderKind;
  name: string;
  baseUrl: string;
  /** Typed in this sheet; "" means nothing typed. */
  apiKey: string;
  /** "Remove key" was pressed (and no new key typed). */
  removeKey: boolean;
}

/**
 * What the form sends. The key is write-only: sent only when one was typed
 * (a new or replacing key), as null when "Remove key" was pressed, and left
 * out otherwise, which keeps the saved one. A new provider sends its kind.
 */
export function providerInput(form: ProviderForm, existing: AiProviderView | null): AiProviderInput {
  const key = form.apiKey.trim();
  return {
    name: form.name.trim(),
    ...(existing ? {} : { kind: form.kind }),
    ...(form.kind === "openai-compatible" ? { baseUrl: form.baseUrl.trim() || null } : {}),
    ...(key ? { apiKey: key } : form.removeKey ? { apiKey: null } : {}),
  };
}

export type ProviderSave = { id?: string; input: AiProviderInput };

/** Add or change a provider; errors show in the sheet, next to the fields. */
export const saveProviderMutation = mutationOptions<AiProviderView, Error, ProviderSave>({
  mutationKey: ["ai-settings", "save-provider"],
  mutationFn: ({ id, input }) => (id ? updateAiProvider(id, input) : addAiProvider(input)),
  meta: { inlineErrors: true },
  onSuccess: (_saved, _vars, _ctx, { client }) => refreshAi(client),
});

export const removeProviderMutation = mutationOptions<void, Error, AiProviderView>({
  mutationKey: ["ai-settings", "remove-provider"],
  mutationFn: (provider) => removeAiProvider(provider.id),
  onSuccess: (_void, _provider, _ctx, { client }) => refreshAi(client),
});

export const setAssistantMutation = mutationOptions({
  mutationKey: ["ai-settings", "assistant"],
  mutationFn: (input: { providerId: string | null; model?: string | null; maxTokens?: number | null }) => setAssistantChoice(input),
  meta: { inlineErrors: true },
  onSuccess: (view, _vars, _ctx, { client }) => {
    client.setQueryData(AI_SETTINGS_KEY, view);
    return refreshAi(client);
  },
});

export const KIND_LABELS: Record<AiProviderKind, string> = {
  anthropic: "Anthropic",
  "openai-compatible": "OpenAI-compatible",
};

/** Where a provider sends requests, for its line in the list. */
export function addressOf(provider: Pick<AiProviderView, "kind" | "baseUrl">): string {
  if (provider.baseUrl) {
    try {
      const url = new URL(provider.baseUrl);
      return url.host + (url.pathname === "/" ? "" : url.pathname);
    } catch {
      return provider.baseUrl;
    }
  }
  return provider.kind === "anthropic" ? "api.anthropic.com" : "";
}

/** "Key saved", "No key", or why the saved key cannot be used: plain text. */
export function keyLine(provider: Pick<AiProviderView, "hasKey" | "keyProblem">): string {
  if (!provider.hasKey) return "No key";
  return provider.keyProblem ?? "Key saved";
}
