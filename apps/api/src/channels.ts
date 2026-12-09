import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { decrypt, encrypt } from "./crypto.js";
import { HttpError } from "./errors.js";

export type MinSeverity = "degraded" | "down";
export type ChannelKind = "teams" | "slack" | "webhook";

// Jamais l'URL: elle contient la signature du webhook. On n'expose que l'hôte pour reconnaître le canal.
export type ChannelDto = {
  id: string;
  name: string;
  kind: ChannelKind;
  host: string;
  minSeverity: MinSeverity;
  enabled: boolean;
  notifyChanges: boolean;
  apiFilter: string[]; // vide = toutes les API
  createdAt: string;
  lastStatus: { at: string; ok: boolean; message: string } | null;
};

export type ChannelInput = {
  name: string;
  kind?: ChannelKind;
  url?: string;
  minSeverity: MinSeverity;
  enabled: boolean;
  notifyChanges: boolean;
  apiFilter?: string[];
};

type Row = {
  id: string;
  name: string;
  kind: ChannelKind;
  url_enc: string;
  host: string;
  min_severity: MinSeverity;
  enabled: number;
  notify_changes: number;
  api_filter: string | null;
  created_at: string;
  last_status_at: string | null;
  last_status_ok: number | null;
  last_status_message: string | null;
};

const toDto = (r: Row): ChannelDto => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  host: r.host,
  minSeverity: r.min_severity,
  enabled: r.enabled === 1,
  notifyChanges: r.notify_changes === 1,
  apiFilter: r.api_filter ? (JSON.parse(r.api_filter) as string[]) : [],
  createdAt: r.created_at,
  lastStatus: r.last_status_at
    ? { at: r.last_status_at, ok: r.last_status_ok === 1, message: r.last_status_message ?? "" }
    : null,
});

export class ChannelRepo {
  constructor(
    private db: DatabaseSync,
    private key: Buffer,
  ) {}

  private row(id: string) {
    return this.db.prepare("SELECT * FROM channels WHERE id = ?").get(id) as unknown as Row | undefined;
  }

  list(): ChannelDto[] {
    return (this.db.prepare("SELECT * FROM channels ORDER BY name COLLATE NOCASE").all() as unknown as Row[]).map(toDto);
  }

  get(id: string) {
    const r = this.row(id);
    return r && toDto(r);
  }

  url(id: string): string | undefined {
    const r = this.row(id);
    return r && decrypt(this.key, r.url_enc);
  }

  listEnabled(): { channel: ChannelDto; url: string }[] {
    const rows = this.db.prepare("SELECT * FROM channels WHERE enabled = 1").all() as unknown as Row[];
    return rows.map((r) => ({ channel: toDto(r), url: decrypt(this.key, r.url_enc) }));
  }

  create(input: ChannelInput & { url: string }, host: string): ChannelDto {
    const id = randomUUID();
    const now = new Date().toISOString();
    const kind = input.kind ?? "teams";
    const filter = JSON.stringify(input.apiFilter ?? []);
    try {
      this.db
        .prepare(
          "INSERT INTO channels (id, name, kind, url_enc, host, min_severity, enabled, notify_changes, api_filter, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          id,
          input.name,
          kind,
          encrypt(this.key, input.url),
          host,
          input.minSeverity,
          input.enabled ? 1 : 0,
          input.notifyChanges ? 1 : 0,
          filter,
          now,
          now,
        );
    } catch (e) {
      throw this.mapError(e);
    }
    return this.get(id)!;
  }

  update(id: string, input: ChannelInput, host?: string): ChannelDto | undefined {
    const existing = this.row(id);
    if (!existing) return undefined;
    const kind = input.kind ?? existing.kind;
    const filter = JSON.stringify(input.apiFilter ?? (existing.api_filter ? (JSON.parse(existing.api_filter) as string[]) : []));
    try {
      this.db
        .prepare("UPDATE channels SET name = ?, kind = ?, min_severity = ?, enabled = ?, notify_changes = ?, api_filter = ?, updated_at = ? WHERE id = ?")
        .run(input.name, kind, input.minSeverity, input.enabled ? 1 : 0, input.notifyChanges ? 1 : 0, filter, new Date().toISOString(), id);
      if (input.url && host) {
        this.db.prepare("UPDATE channels SET url_enc = ?, host = ? WHERE id = ?").run(encrypt(this.key, input.url), host, id);
      }
    } catch (e) {
      throw this.mapError(e);
    }
    return this.get(id);
  }

  remove(id: string): boolean {
    return this.db.prepare("DELETE FROM channels WHERE id = ?").run(id).changes > 0;
  }

  recordStatus(id: string, ok: boolean, message: string) {
    this.db
      .prepare("UPDATE channels SET last_status_at = ?, last_status_ok = ?, last_status_message = ? WHERE id = ?")
      .run(new Date().toISOString(), ok ? 1 : 0, message.slice(0, 300), id);
  }

  private mapError(e: unknown): unknown {
    if (e instanceof Error && e.message.includes("UNIQUE")) return new HttpError(409, "Ce nom de canal est déjà utilisé");
    return e;
  }
}
