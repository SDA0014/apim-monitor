import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { HttpError } from "./errors.js";

export type FunctionAppDto = {
  id: string;
  connectionId: string;
  name: string;
  resourceId: string;
  apiIds: string[]; // API APIM servies par cette Function App
  lastTest: { at: string; ok: boolean; message: string } | null;
};
export type FunctionAppInput = { name: string; resourceId: string; apiIds: string[] };

// Identifiant ARM d'une ressource Application Insights (portail: Application Insights > Properties > Resource ID).
export const APP_INSIGHTS_RESOURCE_ID =
  /^\/subscriptions\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/resourceGroups\/[\w.()-]{1,90}\/providers\/microsoft\.insights\/components\/[\w.-]{1,260}$/i;

type Row = {
  id: string;
  connection_id: string;
  name: string;
  resource_id: string;
  api_ids: string;
  last_test_at: string | null;
  last_test_ok: number | null;
  last_test_message: string | null;
};

const toDto = (r: Row): FunctionAppDto => ({
  id: r.id,
  connectionId: r.connection_id,
  name: r.name,
  resourceId: r.resource_id,
  apiIds: JSON.parse(r.api_ids) as string[],
  lastTest: r.last_test_at ? { at: r.last_test_at, ok: r.last_test_ok === 1, message: r.last_test_message ?? "" } : null,
});

export class FunctionAppRepo {
  constructor(private db: DatabaseSync) {}

  list(connectionId: string): FunctionAppDto[] {
    const rows = this.db.prepare("SELECT * FROM function_apps WHERE connection_id = ? ORDER BY name COLLATE NOCASE").all(connectionId);
    return (rows as unknown as Row[]).map(toDto);
  }

  get(id: string): FunctionAppDto | undefined {
    const r = this.db.prepare("SELECT * FROM function_apps WHERE id = ?").get(id) as unknown as Row | undefined;
    return r && toDto(r);
  }

  // Function Apps qui servent une API donnée.
  forApi(connectionId: string, apiId: string): FunctionAppDto[] {
    return this.list(connectionId).filter((a) => a.apiIds.includes(apiId));
  }

  create(connectionId: string, input: FunctionAppInput): FunctionAppDto {
    const id = randomUUID();
    const now = new Date().toISOString();
    try {
      this.db
        .prepare("INSERT INTO function_apps (id, connection_id, name, resource_id, api_ids, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(id, connectionId, input.name, input.resourceId, JSON.stringify(input.apiIds), now, now);
    } catch (e) {
      throw this.mapError(e);
    }
    return this.get(id)!;
  }

  update(id: string, input: FunctionAppInput): FunctionAppDto | undefined {
    try {
      const res = this.db
        .prepare("UPDATE function_apps SET name = ?, resource_id = ?, api_ids = ?, updated_at = ? WHERE id = ?")
        .run(input.name, input.resourceId, JSON.stringify(input.apiIds), new Date().toISOString(), id);
      return res.changes ? this.get(id) : undefined;
    } catch (e) {
      throw this.mapError(e);
    }
  }

  remove(id: string): boolean {
    return this.db.prepare("DELETE FROM function_apps WHERE id = ?").run(id).changes > 0;
  }

  recordTest(id: string, ok: boolean, message: string) {
    this.db
      .prepare("UPDATE function_apps SET last_test_at = ?, last_test_ok = ?, last_test_message = ? WHERE id = ?")
      .run(new Date().toISOString(), ok ? 1 : 0, message.slice(0, 300), id);
  }

  private mapError(e: unknown): unknown {
    if (e instanceof Error && e.message.includes("UNIQUE")) return new HttpError(409, "Cette Function App existe déjà dans la connexion");
    return e;
  }
}
