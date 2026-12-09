import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export type MaintenanceDto = {
  id: string;
  connectionId: string;
  apiId: string | null; // null = toute la connexion
  reason: string;
  startsAt: string;
  endsAt: string;
  createdAt: string;
  active: boolean;
  upcoming: boolean;
};

export type MaintenanceInput = {
  apiId?: string | null;
  reason: string;
  startsAt: string;
  endsAt: string;
};

type Row = {
  id: string;
  connection_id: string;
  api_id: string | null;
  reason: string;
  starts_at: string;
  ends_at: string;
  created_at: string;
};

const toDto = (r: Row, nowMs: number): MaintenanceDto => {
  const s = Date.parse(r.starts_at);
  const e = Date.parse(r.ends_at);
  return {
    id: r.id,
    connectionId: r.connection_id,
    apiId: r.api_id,
    reason: r.reason,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    createdAt: r.created_at,
    active: s <= nowMs && nowMs <= e,
    upcoming: s > nowMs,
  };
};

export class MaintenanceRepo {
  constructor(private db: DatabaseSync) {}

  list(connectionId: string, nowIso = new Date().toISOString()): MaintenanceDto[] {
    const nowMs = Date.parse(nowIso);
    const rows = this.db
      .prepare("SELECT * FROM maintenances WHERE connection_id = ? AND ends_at >= ? ORDER BY starts_at ASC")
      .all(connectionId, nowIso) as unknown as Row[];
    return rows.map((r) => toDto(r, nowMs));
  }

  activeFor(connectionId: string, apiId: string | null, nowIso = new Date().toISOString()): MaintenanceDto | undefined {
    const nowMs = Date.parse(nowIso);
    const row = this.db
      .prepare(
        `SELECT * FROM maintenances
         WHERE connection_id = ? AND starts_at <= ? AND ends_at >= ?
           AND (api_id IS NULL OR api_id = ?)
         ORDER BY api_id IS NOT NULL DESC, ends_at DESC LIMIT 1`,
      )
      .get(connectionId, nowIso, nowIso, apiId ?? "") as unknown as Row | undefined;
    return row && toDto(row, nowMs);
  }

  create(connectionId: string, input: MaintenanceInput): MaintenanceDto {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT INTO maintenances (id, connection_id, api_id, reason, starts_at, ends_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, connectionId, input.apiId?.trim() || null, input.reason.trim(), input.startsAt, input.endsAt, now);
    return toDto(this.db.prepare("SELECT * FROM maintenances WHERE id = ?").get(id) as unknown as Row, Date.now());
  }

  get(id: string): MaintenanceDto | undefined {
    const row = this.db.prepare("SELECT * FROM maintenances WHERE id = ?").get(id) as unknown as Row | undefined;
    return row && toDto(row, Date.now());
  }

  remove(id: string): boolean {
    return this.db.prepare("DELETE FROM maintenances WHERE id = ?").run(id).changes > 0;
  }
}
