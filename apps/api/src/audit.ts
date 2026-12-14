import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export type AuditCategory =
  | "auth"
  | "connection"
  | "function_app"
  | "channel"
  | "threshold"
  | "rule"
  | "maintenance"
  | "incident"
  | "probe"
  | "status_share"
  | "config"
  | "user"
  | "sso";

export type AuditStatus = "ok" | "error";

export type AuditEntry = {
  id: string;
  at: string;
  actorEmail: string | null;
  actorName: string;
  actorRole: string;
  authMode: string;
  ip: string | null;
  category: AuditCategory;
  action: string;
  targetType: string | null;
  targetId: string | null;
  targetName: string | null;
  summary: string;
  status: AuditStatus;
  meta: Record<string, unknown> | null;
};

export type AuditInput = {
  actorEmail?: string | null;
  actorName: string;
  actorRole: string;
  authMode: string;
  ip?: string | null;
  category: AuditCategory;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  targetName?: string | null;
  summary: string;
  status?: AuditStatus;
  meta?: Record<string, unknown> | null;
};

export type AuditFilter = {
  category?: AuditCategory | "all";
  status?: AuditStatus | "all";
  q?: string;
  limit?: number;
  offset?: number;
};

export type AuditStats = {
  total: number;
  last24h: number;
  logins24h: number;
  failures24h: number;
  byCategory: Record<string, number>;
};

export type AuditListResult = {
  items: AuditEntry[];
  total: number;
  stats: AuditStats;
};

type AuditRow = {
  id: string;
  at: string;
  actor_email: string | null;
  actor_name: string;
  actor_role: string;
  auth_mode: string;
  ip: string | null;
  category: AuditCategory;
  action: string;
  target_type: string | null;
  target_id: string | null;
  target_name: string | null;
  summary: string;
  status: AuditStatus;
  meta_json: string | null;
};

const MAX_AUDIT_ROWS = 10_000;

function parseMeta(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function mapRow(r: AuditRow): AuditEntry {
  return {
    id: r.id,
    at: r.at,
    actorEmail: r.actor_email,
    actorName: r.actor_name,
    actorRole: r.actor_role,
    authMode: r.auth_mode,
    ip: r.ip,
    category: r.category,
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id,
    targetName: r.target_name,
    summary: r.summary,
    status: r.status,
    meta: parseMeta(r.meta_json),
  };
}

function csvCell(v: unknown): string {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export class AuditRepo {
  constructor(private db: DatabaseSync) {}

  record(input: AuditInput): AuditEntry {
    const id = randomUUID();
    const at = new Date().toISOString();
    const status: AuditStatus = input.status ?? "ok";
    const metaJson = input.meta && Object.keys(input.meta).length > 0 ? JSON.stringify(input.meta) : null;

    this.db
      .prepare(
        `INSERT INTO audit_logs
         (id, at, actor_email, actor_name, actor_role, auth_mode, ip, category, action, target_type, target_id, target_name, summary, status, meta_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        at,
        input.actorEmail ?? null,
        input.actorName,
        input.actorRole,
        input.authMode,
        input.ip ?? null,
        input.category,
        input.action,
        input.targetType ?? null,
        input.targetId ?? null,
        input.targetName ?? null,
        input.summary,
        status,
        metaJson,
      );

    // Conserve au maximum les 10 000 événements les plus récents.
    const countRow = this.db.prepare("SELECT COUNT(*) AS n FROM audit_logs").get() as unknown as { n: number };
    if (countRow.n > MAX_AUDIT_ROWS) {
      this.db
        .prepare(
          `DELETE FROM audit_logs WHERE id IN (
             SELECT id FROM audit_logs ORDER BY at DESC LIMIT -1 OFFSET ?
           )`,
        )
        .run(MAX_AUDIT_ROWS);
    }

    return {
      id,
      at,
      actorEmail: input.actorEmail ?? null,
      actorName: input.actorName,
      actorRole: input.actorRole,
      authMode: input.authMode,
      ip: input.ip ?? null,
      category: input.category,
      action: input.action,
      targetType: input.targetType ?? null,
      targetId: input.targetId ?? null,
      targetName: input.targetName ?? null,
      summary: input.summary,
      status,
      meta: input.meta && Object.keys(input.meta).length > 0 ? input.meta : null,
    };
  }

  stats(): AuditStats {
    const cutoff24h = new Date(Date.now() - 86_400_000).toISOString();
    const agg = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN at >= ? THEN 1 ELSE 0 END) AS last24h,
           SUM(CASE WHEN at >= ? AND category = 'auth' AND action LIKE 'auth.login.%' AND status = 'ok' THEN 1 ELSE 0 END) AS logins24h,
           SUM(CASE WHEN at >= ? AND status = 'error' THEN 1 ELSE 0 END) AS failures24h
         FROM audit_logs`,
      )
      .get(cutoff24h, cutoff24h, cutoff24h) as unknown as {
      total: number;
      last24h: number | null;
      logins24h: number | null;
      failures24h: number | null;
    };

    const catRows = this.db
      .prepare("SELECT category, COUNT(*) AS n FROM audit_logs GROUP BY category")
      .all() as unknown as { category: string; n: number }[];
    const byCategory: Record<string, number> = {};
    for (const r of catRows) byCategory[r.category] = r.n;

    return {
      total: agg.total ?? 0,
      last24h: agg.last24h ?? 0,
      logins24h: agg.logins24h ?? 0,
      failures24h: agg.failures24h ?? 0,
      byCategory,
    };
  }

  list(filter: AuditFilter = {}): AuditListResult {
    const clauses: string[] = [];
    const params: (string | number)[] = [];

    if (filter.category && filter.category !== "all") {
      clauses.push("category = ?");
      params.push(filter.category);
    }
    if (filter.status && filter.status !== "all") {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    const q = filter.q?.trim();
    if (q) {
      const escaped = q.replace(/[\\%_]/g, "\\$&");
      const pattern = `%${escaped}%`;
      clauses.push(
        `(COALESCE(actor_email, '') LIKE ? ESCAPE '\\' OR actor_name LIKE ? ESCAPE '\\' OR action LIKE ? ESCAPE '\\' OR COALESCE(target_name, '') LIKE ? ESCAPE '\\' OR COALESCE(target_id, '') LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\')`,
      );
      params.push(pattern, pattern, pattern, pattern, pattern, pattern);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS n FROM audit_logs ${where}`)
      .get(...params) as unknown as { n: number };

    const limit = Math.min(500, Math.max(1, filter.limit ?? 100));
    const offset = Math.max(0, filter.offset ?? 0);
    const rows = this.db
      .prepare(`SELECT * FROM audit_logs ${where} ORDER BY at DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as unknown as AuditRow[];

    return {
      items: rows.map(mapRow),
      total: totalRow.n ?? 0,
      stats: this.stats(),
    };
  }

  toCsv(entries: AuditEntry[]): string {
    const header = [
      "Date",
      "Utilisateur",
      "Email",
      "Rôle",
      "Mode",
      "IP",
      "Catégorie",
      "Action",
      "Cible",
      "Statut",
      "Résumé",
    ].join(";");
    const lines = entries.map((e) =>
      [
        e.at,
        e.actorName,
        e.actorEmail ?? "",
        e.actorRole,
        e.authMode,
        e.ip ?? "",
        e.category,
        e.action,
        e.targetName ?? e.targetId ?? "",
        e.status,
        e.summary,
      ]
        .map(csvCell)
        .join(";"),
    );
    return `\uFEFF${[header, ...lines].join("\r\n")}`;
  }
}
