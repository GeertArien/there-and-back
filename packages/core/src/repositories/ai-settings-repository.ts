import type { Db } from "./db.js";

// The AI settings (Settings → AI): the providers and the assistant's choice.
// Ported from clock-compass's ai-settings-repository.ts, with one job (the
// assistant) instead of several and no data switches.

/** A provider as any answer may show it: everything but the key. */
export interface StoredProvider {
  id: string;
  name: string;
  /** "anthropic" | "openai-compatible" */
  kind: string;
  baseUrl: string | null;
  /** Whether a key is stored; the key itself is never read by these methods. */
  hasKey: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProviderWrite {
  /**
   * A new provider's id, made before the insert: its key is sealed bound to
   * this id, so the row and its key are written in one insert.
   */
  id?: string;
  name?: string;
  kind?: string;
  baseUrl?: string | null;
  /** The stored (encrypted) form, or null to remove it; absent = unchanged. */
  apiKey?: string | null;
}

/** The assistant's choice; no row means the assistant is off. */
export interface StoredAssistant {
  providerId: string;
  model: string;
  maxTokens: number | null;
}

/**
 * The only code that touches Prisma for the AI settings. Two kinds of read:
 * `listProviders`/`findProvider` never select the key and feed every answer;
 * `storedKey` returns its stored (encrypted) form and is used only to build
 * a provider client or to check that it still opens.
 */
export interface AiSettingsRepository {
  listProviders(): Promise<StoredProvider[]>;
  findProvider(id: string): Promise<StoredProvider | null>;
  storedKey(id: string): Promise<string | null>;
  createProvider(data: Required<Pick<ProviderWrite, "name" | "kind">> & ProviderWrite): Promise<StoredProvider>;
  updateProvider(id: string, data: ProviderWrite): Promise<StoredProvider>;
  /** Removes the provider and, if the assistant used it, the assistant's choice. */
  deleteProvider(id: string): Promise<void>;
  getAssistant(): Promise<StoredAssistant | null>;
  /** null turns the assistant off. */
  setAssistant(choice: StoredAssistant | null): Promise<void>;
}

const ASSISTANT_ROW = "assistant";

/** Every column but the key: what an answer may contain. */
const PUBLIC = { id: true, name: true, kind: true, baseUrl: true, createdAt: true, updatedAt: true } as const;

export class PrismaAiSettingsRepository implements AiSettingsRepository {
  constructor(private readonly db: Db) {}

  /** The ids of the providers that have a key, checked without reading it. */
  private async withKey(ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.db.aiProviderConfig.findMany({
      where: { id: { in: ids }, apiKey: { not: null } },
      select: { id: true },
    });
    return new Set(rows.map((r) => r.id));
  }

  async listProviders(): Promise<StoredProvider[]> {
    const rows = await this.db.aiProviderConfig.findMany({ select: PUBLIC, orderBy: { createdAt: "asc" } });
    const keyed = await this.withKey(rows.map((r) => r.id));
    return rows.map((r) => ({ ...r, hasKey: keyed.has(r.id) }));
  }

  async findProvider(id: string): Promise<StoredProvider | null> {
    const row = await this.db.aiProviderConfig.findUnique({ where: { id }, select: PUBLIC });
    if (!row) return null;
    return { ...row, hasKey: (await this.withKey([id])).has(id) };
  }

  async storedKey(id: string): Promise<string | null> {
    const row = await this.db.aiProviderConfig.findUnique({ where: { id }, select: { apiKey: true } });
    return row?.apiKey ?? null;
  }

  async createProvider(data: Required<Pick<ProviderWrite, "name" | "kind">> & ProviderWrite): Promise<StoredProvider> {
    const row = await this.db.aiProviderConfig.create({
      data: {
        ...(data.id ? { id: data.id } : {}),
        name: data.name,
        kind: data.kind,
        baseUrl: data.baseUrl ?? null,
        apiKey: data.apiKey ?? null,
      },
      select: PUBLIC,
    });
    return { ...row, hasKey: !!data.apiKey };
  }

  async updateProvider(id: string, data: ProviderWrite): Promise<StoredProvider> {
    await this.db.aiProviderConfig.update({
      where: { id },
      data: {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.kind !== undefined ? { kind: data.kind } : {}),
        ...(data.baseUrl !== undefined ? { baseUrl: data.baseUrl } : {}),
        ...(data.apiKey !== undefined ? { apiKey: data.apiKey } : {}),
      },
      select: { id: true },
    });
    return (await this.findProvider(id))!;
  }

  async deleteProvider(id: string): Promise<void> {
    // The foreign key cascades too; deleting the choice first does not rely
    // on SQLite having foreign keys switched on.
    await this.db.aiAssistantSetting.deleteMany({ where: { providerId: id } });
    await this.db.aiProviderConfig.delete({ where: { id } });
  }

  async getAssistant(): Promise<StoredAssistant | null> {
    const row = await this.db.aiAssistantSetting.findUnique({
      where: { id: ASSISTANT_ROW },
      select: { providerId: true, model: true, maxTokens: true },
    });
    return row ?? null;
  }

  async setAssistant(choice: StoredAssistant | null): Promise<void> {
    if (!choice) {
      await this.db.aiAssistantSetting.deleteMany({ where: { id: ASSISTANT_ROW } });
      return;
    }
    await this.db.aiAssistantSetting.upsert({
      where: { id: ASSISTANT_ROW },
      create: { id: ASSISTANT_ROW, ...choice },
      update: choice,
    });
  }
}
