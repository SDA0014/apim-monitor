import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export type IncidentHealth = "down" | "degraded";

// Les incidents "de connexion" (source injoignable) utilisent cet identifiant à la place d'une API.
export const CONNECTION_SCOPE = "_connection";

export type ExternalTicketInfo = {
  ticketId: string;
  channelId: string;
  channelName: string;
  url: string | null;
};

export type IncidentNoteDto = {
  id: string;
  incidentId: string;
  author: string;
  content: string;
  createdAt: string;
};

export type IncidentDto = {
  id: string;
  connectionId: string;
  apiId: string;
  health: IncidentHealth; // pire gravité atteinte
  reason: string | null;
  startedAt: string;
  resolvedAt: string | null;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  resolvedBy: string | null;
  notesCount?: number;
  externalTicket?: ExternalTicketInfo | null;
};

type Row = {
  id: string;
  connection_id: string;
  api_id: string;
  health: IncidentHealth;
  reason: string | null;
  started_at: string;
  resolved_at: string | null;
  acknowledged_at: string | null;
  acknowledged_by: string | null;
  resolved_by: string | null;
};

type NoteRow = {
  id: string;
  incident_id: string;
  author: string;
  content: string;
  created_at: string;
};

const toDto = (r: Row): IncidentDto => ({
  id: r.id,
  connectionId: r.connection_id,
  apiId: r.api_id,
  health: r.health,
  reason: r.reason,
  startedAt: r.started_at,
  resolvedAt: r.resolved_at,
  acknowledgedAt: r.acknowledged_at ?? null,
  acknowledgedBy: r.acknowledged_by ?? null,
  resolvedBy: r.resolved_by ?? null,
});

const toNoteDto = (r: NoteRow): IncidentNoteDto => ({
  id: r.id,
  incidentId: r.incident_id,
  author: r.author,
  content: r.content,
  createdAt: r.created_at,
});

export class IncidentRepo {
  constructor(private db: DatabaseSync) {}

  open(connectionId: string, apiId: string, health: IncidentHealth, reason: string | null): IncidentDto {
    const id = randomUUID();
    const startedAt = new Date().toISOString();
    this.db
      .prepare("INSERT INTO incidents (id, connection_id, api_id, health, reason, started_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, connectionId, apiId, health, reason, startedAt);
    return {
      id,
      connectionId,
      apiId,
      health,
      reason,
      startedAt,
      resolvedAt: null,
      acknowledgedAt: null,
      acknowledgedBy: null,
      resolvedBy: null,
    };
  }

  get(id: string): IncidentDto | undefined {
    const r = this.db.prepare("SELECT * FROM incidents WHERE id = ?").get(id) as unknown as Row | undefined;
    return r && toDto(r);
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

  acknowledge(id: string, actor: string): IncidentDto | undefined {
    const existing = this.get(id);
    if (!existing) return undefined;
    if (!existing.acknowledgedAt) {
      const at = new Date().toISOString();
      this.db
        .prepare("UPDATE incidents SET acknowledged_at = ?, acknowledged_by = ? WHERE id = ?")
        .run(at, actor.slice(0, 120), id);
    }
    return this.get(id);
  }

  resolveManual(id: string, actor: string): IncidentDto | undefined {
    const existing = this.get(id);
    if (!existing) return undefined;
    if (!existing.resolvedAt) {
      const at = new Date().toISOString();
      this.db
        .prepare("UPDATE incidents SET resolved_at = ?, resolved_by = ? WHERE id = ?")
        .run(at, actor.slice(0, 120), id);
    }
    return this.get(id);
  }

  resolve(id: string): string {
    const at = new Date().toISOString();
    this.db.prepare("UPDATE incidents SET resolved_at = ? WHERE id = ?").run(at, id);
    return at;
  }

  addNote(incidentId: string, author: string, content: string): IncidentNoteDto {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const clean = content.trim().slice(0, 2000);
    this.db
      .prepare("INSERT INTO incident_notes (id, incident_id, author, content, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, incidentId, author.slice(0, 120), clean, createdAt);
    return { id, incidentId, author: author.slice(0, 120), content: clean, createdAt };
  }

  listNotes(incidentId: string): IncidentNoteDto[] {
    const rows = this.db
      .prepare("SELECT * FROM incident_notes WHERE incident_id = ? ORDER BY created_at ASC")
      .all(incidentId) as unknown as NoteRow[];
    return rows.map(toNoteDto);
  }

  countNotesByIncident(incidentIds: string[]): Map<string, number> {
    const map = new Map<string, number>();
    if (!incidentIds.length) return map;
    const placeholders = incidentIds.map(() => "?").join(", ");
    const rows = this.db
      .prepare(`SELECT incident_id, COUNT(*) AS cnt FROM incident_notes WHERE incident_id IN (${placeholders}) GROUP BY incident_id`)
      .all(...incidentIds) as unknown as { incident_id: string; cnt: number }[];
    for (const r of rows) map.set(r.incident_id, r.cnt);
    return map;
  }
}
