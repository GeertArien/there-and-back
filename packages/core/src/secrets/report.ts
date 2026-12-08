/**
 * What the server says at start about the stored keys: whether it has a
 * usable SECRETS_KEY, and how many saved keys cannot be used and why. Counts
 * and names of states only: never a value, never the secret. Reading only:
 * nothing is changed. Ported from clock-compass's secrets/report.ts.
 */
import type { AiSettingsRepository } from "../repositories/ai-settings-repository.js";
import { providerKeyPlace, type SecretsBox, type Unreadable } from "./box.js";

/** One kind of saved key: AI provider keys, tool server keys. */
export interface KeySource {
  /** "provider key", "tool server key". */
  noun: string;
  /** Where it is typed again, e.g. "Settings → AI". */
  where: string;
  list(): Promise<Array<{ id: string; hasKey: boolean }>>;
  storedKey(id: string): Promise<string | null>;
  place(id: string): string;
}

const verb = (n: number) => (n === 1 ? "was" : "were");

/** The lines about one kind of key that cannot be used; empty when all open. */
async function unreadable(box: SecretsBox, source: KeySource): Promise<string[]> {
  const keys = (n: number) => `${n} saved ${source.noun}${n === 1 ? "" : "s"}`;
  const counts: Record<Unreadable, number> = { "other-secret": 0, damaged: 0, "no-secret": 0 };
  for (const item of await source.list()) {
    if (!item.hasKey) continue;
    const stored = await source.storedKey(item.id);
    if (stored === null) continue;
    const opened = box.open(stored, source.place(item.id));
    if (!opened.ok) counts[opened.why] += 1;
  }
  const lines: string[] = [];
  if (counts["other-secret"]) {
    const n = counts["other-secret"];
    lines.push(`${keys(n)} ${verb(n)} encrypted with another SECRETS_KEY and cannot be used: type ${n === 1 ? "it" : "them"} again in ${source.where}. Nothing was changed.`);
  }
  if (counts.damaged) {
    const n = counts.damaged;
    lines.push(`${keys(n)} cannot be read: type ${n === 1 ? "it" : "them"} again in ${source.where}. Nothing was changed.`);
  }
  if (counts["no-secret"]) {
    const n = counts["no-secret"];
    lines.push(`${keys(n)} cannot be used until SECRETS_KEY is set correctly. Nothing was changed.`);
  }
  return lines;
}

/** The AI providers' keys as a key source. */
export function providerKeys(providers: Pick<AiSettingsRepository, "listProviders" | "storedKey">): KeySource {
  return {
    noun: "provider key",
    where: "Settings → AI",
    list: () => providers.listProviders(),
    storedKey: (id) => providers.storedKey(id),
    place: providerKeyPlace,
  };
}

/** The start-up lines about the secret and the provider keys; empty when all is well. */
export async function secretsReport(
  box: SecretsBox,
  providers: Pick<AiSettingsRepository, "listProviders" | "storedKey">,
): Promise<string[]> {
  const lines: string[] = [];
  if (box.state !== "ok") {
    const why = box.state === "missing" ? "SECRETS_KEY is not set" : "SECRETS_KEY is set but is not 32 bytes in base64, so it is not used";
    lines.push(
      `${why}: AI providers and tool servers with a key are off and no key can be saved until it is set (see the README). Those without a key keep working.`,
    );
  }
  lines.push(...(await unreadable(box, providerKeys(providers))));
  return capitalise(lines);
}

/** The lines about keys of another kind that cannot be used (the secret itself is reported once, by secretsReport). */
export async function keysReport(box: SecretsBox, source: KeySource): Promise<string[]> {
  return capitalise(await unreadable(box, source));
}

const capitalise = (lines: string[]) => lines.map((line) => line.charAt(0).toUpperCase() + line.slice(1));
