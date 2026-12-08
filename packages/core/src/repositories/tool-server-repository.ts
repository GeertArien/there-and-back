import type { Db } from "./db.js";

// The tool servers (Settings → Tool servers, decision 53). Built like the AI
// providers' repository: the reads that feed answers never select the key.

/** A tool server as any answer may show it: everything but the key. */
export interface StoredToolServer {
  id: string;
  name: string;
  url: string;
  /** Whether a key is stored; the key itself is never read by these methods. */
  hasKey: boolean;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ToolServerWrite {
  /** A new server's id, made before the insert: its key is sealed bound to it. */
  id?: string;
  name?: string;
  url?: string;
  enabled?: boolean;
  /** The stored (encrypted) form, or null to remove it; absent = unchanged. */
  apiKey?: string | null;
}

/**
 * The only code that touches Prisma for tool servers. `list`/`find` never
 * select the key; `storedKey` returns its stored (encrypted) form, used
 * only to connect or to check that it still opens.
 */
export interface ToolServerRepository {
  /** In the order they were added: the first keeps a tool name two servers share. */
  list(): Promise<StoredToolServer[]>;
  find(id: string): Promise<StoredToolServer | null>;
  storedKey(id: string): Promise<string | null>;
  create(data: Required<Pick<ToolServerWrite, "name" | "url">> & ToolServerWrite): Promise<StoredToolServer>;
  update(id: string, data: ToolServerWrite): Promise<StoredToolServer>;
  delete(id: string): Promise<void>;
}

const PUBLIC = { id: true, name: true, url: true, enabled: true, createdAt: true, updatedAt: true } as const;

export class PrismaToolServerRepository implements ToolServerRepository {
  constructor(private readonly db: Db) {}

  private async withKey(ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.db.mcpServerConfig.findMany({ where: { id: { in: ids }, apiKey: { not: null } }, select: { id: true } });
    return new Set(rows.map((r) => r.id));
  }

  async list(): Promise<StoredToolServer[]> {
    const rows = await this.db.mcpServerConfig.findMany({ select: PUBLIC, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    const keyed = await this.withKey(rows.map((r) => r.id));
    return rows.map((r) => ({ ...r, hasKey: keyed.has(r.id) }));
  }

  async find(id: string): Promise<StoredToolServer | null> {
    const row = await this.db.mcpServerConfig.findUnique({ where: { id }, select: PUBLIC });
    if (!row) return null;
    return { ...row, hasKey: (await this.withKey([id])).has(id) };
  }

  async storedKey(id: string): Promise<string | null> {
    const row = await this.db.mcpServerConfig.findUnique({ where: { id }, select: { apiKey: true } });
    return row?.apiKey ?? null;
  }

  async create(data: Required<Pick<ToolServerWrite, "name" | "url">> & ToolServerWrite): Promise<StoredToolServer> {
    const row = await this.db.mcpServerConfig.create({
      data: {
        ...(data.id ? { id: data.id } : {}),
        name: data.name,
        url: data.url,
        enabled: data.enabled ?? true,
        apiKey: data.apiKey ?? null,
      },
      select: PUBLIC,
    });
    return { ...row, hasKey: !!data.apiKey };
  }

  async update(id: string, data: ToolServerWrite): Promise<StoredToolServer> {
    await this.db.mcpServerConfig.update({
      where: { id },
      data: {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.url !== undefined ? { url: data.url } : {}),
        ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
        ...(data.apiKey !== undefined ? { apiKey: data.apiKey } : {}),
      },
      select: { id: true },
    });
    return (await this.find(id))!;
  }

  async delete(id: string): Promise<void> {
    await this.db.mcpServerConfig.delete({ where: { id } });
  }
}
