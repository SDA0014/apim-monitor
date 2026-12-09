import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export type IncidentHealth = "down" | "degraded";

// Les incidents "de connexion" (source injoignable) utilisent cet identifiant à la place d'une API.
export const CONNECTION_SCOPE = "_connection";

export type IncidentDto = {
  id: string;
  connectionId: string;
  apiId: string;
  health: IncidentHealth; // pire gravité atteinte
  reason: string | null;
  startedAt: string;
  resolvedAt: string | null;
};

type Row = {
  id: string;
  connection_id: string;
  api_id: string;
  health: IncidentHealth;
  reason: string | null;
  started_at: string;
  resolved_at: string | null;
};

const toDto = (r: Row): IncidentDto => ({
  id: r.id,
  connectionId: r.connection_id,
  apiId: r.api_id,
  health: r.health,
  reason: r.reason,
  startedAt: r.started_at,
  resolvedAt: r.resolved_at,
});

export class IncidentRepo {
  constructor(private db: DatabaseSync) {}

  open(connectionId: string, apiId: string, health: IncidentHealth, reason: string | null): IncidentDto {
    const id = randomUUID();
    const startedAt = new Date().toISOString();
    this.db
      .prepare("INSERT INTO incidents (id, connection_id, api_id, health, reason, started_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, connectionId, apiId, health, reason, startedAt);
    return { id, connectionId, apiId, health, reason, startedAt, resolvedAt: null };
  }

  findOpen(connectionId: string, apiId: string): IncidentDto | undefined {
    const r = this.db
      .prepare("SELECT * FROM incidents WHERE connection_id = ? AND api_id = ? AND resolved_at IS NULL")
      .get(connectionId, apiId) as unknown as Row | undefined;
    return r && toDto(r);
  }

  listOpen(): IncidentDto[] {
    const rows = this.db.prepare("SELECT * FROM incidents WHERE resolved_at IS NULL").all();
    return (rows as unknown as Row[]).map(toDto);
  }

  list(connectionId: string, limit: number): IncidentDto[] {
    const rows = this.db
      .prepare("SELECT * FROM incidents WHERE connection_id = ? ORDER BY (resolved_at IS NULL) DESC, started_at DESC LIMIT ?")
      .all(connectionId, limit);
    return (rows as unknown as Row[]).map(toDto);
  }

  escalate(id: string, health: IncidentHealth, reason: string | null) {
    this.db.prepare("UPDATE incidents SET health = ?, reason = ? WHERE id = ?").run(health, reason, id);
  }

  resolve(id: string): string {
    const at = new Date().toISOString();
    this.db.prepare("UPDATE incidents SET resolved_at = ? WHERE id = ?").run(at, id);
    return at;
  }
}
