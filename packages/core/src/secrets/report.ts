/**
 * What the server says at start about the stored keys: whether it has a
 * usable SECRETS_KEY, and how many saved keys cannot be used and why. Counts
 * and names of states only: never a value, never the secret. Reading only:
 * nothing is changed. Ported from clock-compass's secrets/report.ts.
 */
import type { AiSettingsRepository } from "../repositories/ai-settings-repository.js";
import { providerKeyPlace, type SecretsBox, type Unreadable } from "./box.js";

const keys = (n: number) => `${n} saved provider key${n === 1 ? "" : "s"}`;
const verb = (n: number) => (n === 1 ? "was" : "were");

/** The start-up lines about stored keys; empty when all is well. */
export async function secretsReport(
  box: SecretsBox,
  providers: Pick<AiSettingsRepository, "listProviders" | "storedKey">,
): Promise<string[]> {
  const lines: string[] = [];
  if (box.state !== "ok") {
    const why = box.state === "missing" ? "SECRETS_KEY is not set" : "SECRETS_KEY is set but is not 32 bytes in base64, so it is not used";
    lines.push(
      `${why}: AI providers with a key are off and no key can be saved until it is set (see the README). Providers without a key keep working.`,
    );
  }
  const counts: Record<Unreadable, number> = { "other-secret": 0, damaged: 0, "no-secret": 0 };
  for (const p of await providers.listProviders()) {
    if (!p.hasKey) continue;
    const stored = await providers.storedKey(p.id);
    if (stored === null) continue;
    const opened = box.open(stored, providerKeyPlace(p.id));
    if (!opened.ok) counts[opened.why] += 1;
  }
  if (counts["other-secret"]) {
    const n = counts["other-secret"];
    lines.push(`${keys(n)} ${verb(n)} encrypted with another SECRETS_KEY and cannot be used: type ${n === 1 ? "it" : "them"} again in Settings → AI. Nothing was changed.`);
  }
  if (counts.damaged) {
    const n = counts.damaged;
    lines.push(`${keys(n)} cannot be read: type ${n === 1 ? "it" : "them"} again in Settings → AI. Nothing was changed.`);
  }
  if (counts["no-secret"]) {
    const n = counts["no-secret"];
    lines.push(`${keys(n)} cannot be used until SECRETS_KEY is set correctly. Nothing was changed.`);
  }
  return lines.map((line) => line.charAt(0).toUpperCase() + line.slice(1));
}
