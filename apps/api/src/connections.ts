import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { decrypt, encrypt } from "./crypto.js";
import { HttpError } from "./errors.js";

export type ConnectionKind = "mock" | "loganalytics";
export type AuthMode = "host" | "service_principal";

// Ce que l'on expose au client: jamais le secret, seulement sa présence.
export type ConnectionDto = {
  id: string;
  name: string;
  kind: ConnectionKind;
  workspaceId: string | null;
  activityWorkspaceId: string | null; // workspace du journal d'activité si différent
  auth: AuthMode;
  tenantId: string | null;
  clientId: string | null;
  hasSecret: boolean;
  enabled: boolean;
  builtin: boolean;
  createdAt: string;
  updatedAt: string;
  lastTest: { at: string; ok: boolean; message: string } | null;
};

export type ConnectionInput = {
  name: string;
  kind: ConnectionKind;
  workspaceId?: string;
  activityWorkspaceId?: string;
  auth: AuthMode;
  tenantId?: string;
  clientId?: string;
  clientSecret?: string; // absent à la modification = on garde l'ancien
  enabled: boolean;
};

export type ConnectionCredentials = { tenantId: string; clientId: string; clientSecret: string };

type Row = {
  id: string;
  name: string;
  kind: ConnectionKind;
  workspace_id: string | null;
  activity_workspace_id: string | null;
  auth: AuthMode;
  tenant_id: string | null;
  client_id: string | null;
  client_secret_enc: string | null;
  enabled: number;
  builtin: number;
  created_at: string;
  updated_at: string;
  last_test_at: string | null;
  last_test_ok: number | null;
  last_test_message: string | null;
};

const toDto = (r: Row): ConnectionDto => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  workspaceId: r.workspace_id,
  activityWorkspaceId: r.activity_workspace_id,
  auth: r.auth,
  tenantId: r.tenant_id,
  clientId: r.client_id,
  hasSecret: r.client_secret_enc !== null,
  enabled: r.enabled === 1,
  builtin: r.builtin === 1,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  lastTest: r.last_test_at ? { at: r.last_test_at, ok: r.last_test_ok === 1, message: r.last_test_message ?? "" } : null,
});

export class ConnectionRepo {
  constructor(
    private db: DatabaseSync,
    private key: Buffer,
  ) {}

  private row(id: string): Row | undefined {
    return this.db.prepare("SELECT * FROM connections WHERE id = ?").get(id) as unknown as Row | undefined;
  }

  list(): ConnectionDto[] {
    const rows = this.db.prepare("SELECT * FROM connections ORDER BY builtin DESC, name COLLATE NOCASE").all();
    return (rows as unknown as Row[]).map(toDto);
  }

  get(id: string): ConnectionDto | undefined {
    const r = this.row(id);
    return r && toDto(r);
  }

  // Secret déchiffré: réservé à la construction du client Azure, ne sort jamais par l'API.
  credentials(id: string): ConnectionCredentials | null {
    const r = this.row(id);
    if (!r || r.auth !== "service_principal" || !r.tenant_id || !r.client_id || !r.client_secret_enc) return null;
    return { tenantId: r.tenant_id, clientId: r.client_id, clientSecret: decrypt(this.key, r.client_secret_enc) };
  }

  create(input: ConnectionInput): ConnectionDto {
    const id = randomUUID();
    const now = new Date().toISOString();
    try {
      this.db
        .prepare(
          `INSERT INTO connections (id, name, kind, workspace_id, activity_workspace_id, auth, tenant_id, client_id, client_secret_enc, enabled, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id, input.name, input.kind, input.workspaceId ?? null, input.activityWorkspaceId ?? null, input.auth,
          input.tenantId ?? null, input.clientId ?? null,
          input.clientSecret ? encrypt(this.key, input.clientSecret) : null,
          input.enabled ? 1 : 0, now, now,
        );
    } catch (e) {
      throw this.mapError(e);
    }
    return this.get(id)!;
  }

  update(id: string, input: ConnectionInput): ConnectionDto | undefined {
    const current = this.row(id);
    if (!current) return undefined;
    if (current.builtin) throw new HttpError(403, "La connexion de démonstration n'est pas modifiable");

    // Secret: nouveau = chiffré, absent = conservé, mais effacé si on quitte le mode service principal.
    const secretEnc =
      input.auth !== "service_principal"
        ? null
        : input.clientSecret
          ? encrypt(this.key, input.clientSecret)
          : current.client_secret_enc;
    try {
      this.db
        .prepare(
          `UPDATE connections SET name = ?, kind = ?, workspace_id = ?, activity_workspace_id = ?, auth = ?, tenant_id = ?, client_id = ?,
             client_secret_enc = ?, enabled = ?, updated_at = ? WHERE id = ?`,
        )
        .run(
          input.name, input.kind, input.workspaceId ?? null, input.activityWorkspaceId ?? null, input.auth,
          input.tenantId ?? null, input.clientId ?? null, secretEnc,
          input.enabled ? 1 : 0, new Date().toISOString(), id,
        );
    } catch (e) {
      throw this.mapError(e);
    }
    return this.get(id);
  }

  remove(id: string): boolean {
    const current = this.row(id);
    if (!current) return false;
    if (current.builtin) throw new HttpError(403, "La connexion de démonstration ne peut pas être supprimée");
    this.db.prepare("DELETE FROM connections WHERE id = ?").run(id);
    return true;
  }

  recordTest(id: string, ok: boolean, message: string) {
    this.db
      .prepare("UPDATE connections SET last_test_at = ?, last_test_ok = ?, last_test_message = ? WHERE id = ?")
      .run(new Date().toISOString(), ok ? 1 : 0, message, id);
  }

  private mapError(e: unknown): unknown {
    if (e instanceof Error && e.message.includes("UNIQUE")) return new HttpError(409, "Ce nom de connexion est déjà utilisé");
    return e;
  }
}
