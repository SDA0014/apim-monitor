import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { HttpError } from "./errors.js";

export type UserRole = "admin" | "operator" | "viewer";
export type UserProvider = "microsoft" | "entra_header" | "demo";
export type Permission =
  | "metrics:read"
  | "alerts:write"
  | "connections:write"
  | "channels:write"
  | "users:manage";

export const ROLE_PERMISSIONS: Record<UserRole, readonly Permission[]> = {
  viewer: ["metrics:read"],
  operator: ["metrics:read", "alerts:write"],
  admin: ["metrics:read", "alerts:write", "connections:write", "channels:write", "users:manage"],
};

export function hasPermission(role: UserRole, perm: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(perm);
}

export function canAccessConnection(allowedConnections: string[], connectionId: string): boolean {
  return allowedConnections.length === 0 || allowedConnections.includes(connectionId);
}

export type UserDto = {
  id: string;
  email: string;
  displayName: string;
  provider: UserProvider;
  externalId: string | null;
  role: UserRole;
  permissions: readonly Permission[];
  allowedConnections: string[];
  active: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type UserInput = {
  email: string;
  displayName: string;
  provider?: UserProvider;
  externalId?: string | null;
  role: UserRole;
  allowedConnections?: string[];
  active?: boolean;
};

export type UserUpdateInput = {
  displayName?: string;
  role?: UserRole;
  allowedConnections?: string[];
  active?: boolean;
};

type UserRow = {
  id: string;
  email: string;
  display_name: string;
  provider: UserProvider;
  external_id: string | null;
  role: UserRole;
  allowed_connections: string;
  active: number;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
};

function parseConnections(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function mapRow(r: UserRow): UserDto {
  return {
    id: r.id,
    email: r.email,
    displayName: r.display_name,
    provider: r.provider,
    externalId: r.external_id,
    role: r.role,
    permissions: ROLE_PERMISSIONS[r.role],
    allowedConnections: parseConnections(r.allowed_connections),
    active: r.active === 1,
    lastLoginAt: r.last_login_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const normEmail = (e: string) => e.trim().toLowerCase();
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export class UserRepo {
  constructor(private db: DatabaseSync) {}

  list(): UserDto[] {
    const rows = this.db
      .prepare("SELECT * FROM users ORDER BY active DESC, role ASC, display_name ASC")
      .all() as unknown as UserRow[];
    return rows.map(mapRow);
  }

  get(id: string): UserDto | null {
    const row = this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as unknown as UserRow | undefined;
    return row ? mapRow(row) : null;
  }

  getByEmail(email: string): UserDto | null {
    const row = this.db.prepare("SELECT * FROM users WHERE email = ?").get(normEmail(email)) as unknown as UserRow | undefined;
    return row ? mapRow(row) : null;
  }

  getByExternalId(extId: string): UserDto | null {
    const row = this.db.prepare("SELECT * FROM users WHERE external_id = ?").get(extId) as unknown as UserRow | undefined;
    return row ? mapRow(row) : null;
  }

  private countActiveAdmins(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1")
      .get() as unknown as { n: number };
    return row.n;
  }

  create(input: UserInput): UserDto {
    const email = normEmail(input.email);
    if (this.getByEmail(email)) {
      throw new HttpError(409, "Un utilisateur avec cet e-mail existe déjà");
    }
    const id = randomUUID();
    const now = new Date().toISOString();
    const allowed = Array.from(new Set(input.allowedConnections ?? []));
    const active = input.active ?? true;
    const provider: UserProvider = input.provider ?? "microsoft";

    this.db
      .prepare(
        `INSERT INTO users (id, email, display_name, provider, external_id, role, allowed_connections, active, last_login_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      )
      .run(
        id,
        email,
        input.displayName.trim(),
        provider,
        input.externalId ?? null,
        input.role,
        JSON.stringify(allowed),
        active ? 1 : 0,
        now,
        now,
      );
    return this.get(id)!;
  }

  update(id: string, patch: UserUpdateInput): UserDto {
    const existing = this.get(id);
    if (!existing) throw new HttpError(404, "Utilisateur introuvable");

    const nextRole = patch.role ?? existing.role;
    const nextActive = patch.active ?? existing.active;
    const wasActiveAdmin = existing.role === "admin" && existing.active;
    const staysActiveAdmin = nextRole === "admin" && nextActive;
    if (wasActiveAdmin && !staysActiveAdmin && this.countActiveAdmins() <= 1) {
      throw new HttpError(400, "Impossible de désactiver ou rétrograder le dernier administrateur actif");
    }

    const nextDisplay = patch.displayName?.trim() || existing.displayName;
    const nextAllowed =
      patch.allowedConnections !== undefined
        ? Array.from(new Set(patch.allowedConnections))
        : existing.allowedConnections;
    const now = new Date().toISOString();

    this.db
      .prepare(
        `UPDATE users SET display_name = ?, role = ?, allowed_connections = ?, active = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(nextDisplay, nextRole, JSON.stringify(nextAllowed), nextActive ? 1 : 0, now, id);

    if (patch.role !== undefined) {
      this.db.prepare("UPDATE users SET admin_from_sso = 0 WHERE id = ?").run(id);
    }
    if (!nextActive) {
      this.revokeAllSessions(id);
    }
    return this.get(id)!;
  }

  remove(id: string): boolean {
    const existing = this.get(id);
    if (!existing) return false;
    if (existing.role === "admin" && existing.active && this.countActiveAdmins() <= 1) {
      throw new HttpError(400, "Impossible de supprimer le dernier administrateur actif");
    }
    this.revokeAllSessions(id);
    return this.db.prepare("DELETE FROM users WHERE id = ?").run(id).changes > 0;
  }

  upsertMicrosoftUser(opts: {
    externalId?: string | null;
    email: string;
    displayName: string;
    isEntraAdmin?: boolean;
    provider?: "microsoft" | "entra_header";
  }): UserDto {
    const email = normEmail(opts.email);
    const now = new Date().toISOString();
    const provider = opts.provider ?? "microsoft";
    const byExternalId = opts.externalId ? this.getByExternalId(opts.externalId) : null;
    const byEmail = byExternalId ? null : this.getByEmail(email);

    // L'e-mail d'un jeton n'est pas une preuve d'identité : on ne rattache par e-mail qu'un compte pré-enregistré
    // jamais lié à une identité Microsoft. Un compte déjà lié, ou le compte de démonstration, ne se récupère pas.
    if (byEmail) {
      if (byEmail.provider === "demo") {
        throw new HttpError(403, "Ce compte est réservé à la démonstration");
      }
      if (byEmail.externalId && byEmail.externalId !== (opts.externalId ?? null)) {
        throw new HttpError(403, "Cette adresse e-mail est déjà associée à une autre identité Microsoft");
      }
    }
    const existing = byExternalId ?? byEmail;

    if (existing) {
      if (!existing.active) {
        throw new HttpError(403, "Compte utilisateur désactivé");
      }
      const adminFromSso =
        (this.db.prepare("SELECT admin_from_sso AS f FROM users WHERE id = ?").get(existing.id) as unknown as { f: number }).f === 1;
      let nextRole: UserRole = existing.role;
      let nextFromSso = adminFromSso;
      if (opts.isEntraAdmin) {
        // Un administrateur désigné à la main garde son origine « manuelle » ; sinon le rôle suit le groupe Entra.
        if (existing.role !== "admin") {
          nextRole = "admin";
          nextFromSso = true;
        }
      } else if (adminFromSso && existing.role === "admin") {
        // Sorti du groupe / rôle d'application admin : le droit accordé par le SSO est retiré.
        nextRole = "viewer";
        nextFromSso = false;
      }
      const nextExtId = existing.externalId ?? opts.externalId ?? null;
      const nextName = opts.displayName.trim() || existing.displayName;
      this.db
        .prepare(
          `UPDATE users SET display_name = ?, external_id = ?, role = ?, admin_from_sso = ?, last_login_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(nextName, nextExtId, nextRole, nextFromSso ? 1 : 0, now, now, existing.id);
      return this.get(existing.id)!;
    }

    // Nouveau compte SSO : toujours Lecteur (le rôle se règle ensuite dans l'application),
    // sauf membre du groupe admin Entra / rôle d'application « admin ».
    const role: UserRole = opts.isEntraAdmin ? "admin" : "viewer";
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO users (id, email, display_name, provider, external_id, role, admin_from_sso, allowed_connections, active, last_login_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, '[]', 1, ?, ?, ?)`,
      )
      .run(id, email, opts.displayName.trim() || email, provider, opts.externalId ?? null, role, opts.isEntraAdmin ? 1 : 0, now, now, now);
    return this.get(id)!;
  }

  ensureDemoUsers(): void {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO users (id, email, display_name, provider, external_id, role, allowed_connections, active, last_login_at, created_at, updated_at)
       VALUES (?, ?, ?, 'demo', NULL, ?, '[]', 1, NULL, ?, ?)`,
    );
    stmt.run("demo-user-admin", "admin@apim-monitor.local", "Administrateur (Démo)", "admin", now, now);
    stmt.run("demo-user-operator", "ops@apim-monitor.local", "Opérateur (Démo)", "operator", now, now);
    stmt.run("demo-user-viewer", "viewer@apim-monitor.local", "Lecteur (Démo)", "viewer", now, now);
  }

  createSession(userId: string, ttlDays = 7): { token: string; expiresAt: string } {
    this.pruneExpiredSessions();
    const user = this.get(userId);
    if (!user || !user.active) {
      throw new HttpError(403, "Compte utilisateur inactif ou introuvable");
    }
    const token = randomBytes(32).toString("base64url");
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlDays * 86_400_000).toISOString();
    this.db
      .prepare("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)")
      .run(hashToken(token), userId, expiresAt, now.toISOString());
    this.db
      .prepare("UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?")
      .run(now.toISOString(), now.toISOString(), userId);
    return { token, expiresAt };
  }

  getUserBySessionToken(token: string): UserDto | null {
    if (!token) return null;
    const h = hashToken(token);
    const row = this.db
      .prepare("SELECT user_id, expires_at FROM sessions WHERE token_hash = ?")
      .get(h) as unknown as { user_id: string; expires_at: string } | undefined;
    if (!row) return null;
    if (row.expires_at <= new Date().toISOString()) {
      this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(h);
      return null;
    }
    const user = this.get(row.user_id);
    if (!user || !user.active) return null;
    return user;
  }

  revokeSession(token: string): void {
    if (!token) return;
    this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
  }

  revokeAllSessions(userId: string): void {
    this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  }

  pruneExpiredSessions(): number {
    return Number(this.db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(new Date().toISOString()).changes);
  }
}
