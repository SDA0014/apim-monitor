import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Health } from "./types.js";

export type DailyRollupDto = {
  connectionId: string;
  apiId: string;
  day: string; // YYYY-MM-DD (UTC)
  requests: number;
  errors5xx: number;
  errors4xx: number;
  p95Ms: number;
  worstHealth: Health;
  updatedAt: string;
};

export type ErrorBudgetSummary = {
  sloTargetPct: number;
  windowDays: number;
  totalRequests: number;
  totalErrors5xx: number;
  availabilityPct: number;
  allowedErrors: number;
  remainingPct: number;
  burnRate: number;
};

export type StatusShareTokenDto = {
  id: string;
  connectionId: string;
  label: string;
  createdBy: string;
  expiresAt: string | null;
  createdAt: string;
};

type RollupRow = {
  connection_id: string;
  api_id: string;
  day: string;
  requests: number;
  errors_5xx: number;
  errors_4xx: number;
  p95_ms: number;
  worst_health: Health;
  updated_at: string;
};

type ShareRow = {
  id: string;
  connection_id: string;
  label: string;
  token_hash: string;
  created_by: string;
  expires_at: string | null;
  created_at: string;
};

const HEALTH_RANK: Record<Health, number> = {
  ok: 0,
  unknown: 1,
  degraded: 2,
  down: 3,
};

function mergeWorstHealth(prev: Health | undefined, next: Health): Health {
  if (!prev) return next;
  return HEALTH_RANK[next] > HEALTH_RANK[prev] ? next : prev;
}

function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

function dayCutoffIso(days: number): string {
  const d = new Date(Date.now() - Math.max(1, days - 1) * 86_400_000);
  return d.toISOString().slice(0, 10);
}

export function computeErrorBudget(
  rollups: Pick<DailyRollupDto, "requests" | "errors5xx">[],
  windowDays: number,
  sloTargetPct = 99.9,
): ErrorBudgetSummary {
  const totalRequests = rollups.reduce((a, r) => a + Math.max(0, r.requests), 0);
  const totalErrors5xx = rollups.reduce((a, r) => a + Math.max(0, r.errors5xx), 0);
  const allowedErrorRatio = Math.max(0, 1 - sloTargetPct / 100);
  const availabilityPct =
    totalRequests > 0 ? Math.max(0, Math.min(100, ((totalRequests - totalErrors5xx) / totalRequests) * 100)) : 100;
  const allowedErrors = totalRequests * allowedErrorRatio;
  const remainingPct =
    allowedErrors > 0
      ? Math.max(0, Math.min(100, ((allowedErrors - totalErrors5xx) / allowedErrors) * 100))
      : totalErrors5xx === 0
        ? 100
        : 0;
  const burnRate =
    totalRequests > 0 && allowedErrorRatio > 0 ? totalErrors5xx / totalRequests / allowedErrorRatio : 0;

  return {
    sloTargetPct,
    windowDays,
    totalRequests,
    totalErrors5xx,
    availabilityPct: Number(availabilityPct.toFixed(3)),
    allowedErrors: Math.round(allowedErrors),
    remainingPct: Number(remainingPct.toFixed(2)),
    burnRate: Number(burnRate.toFixed(2)),
  };
}

export class RollupRepo {
  constructor(private db: DatabaseSync) {}

  upsertDay(
    connectionId: string,
    apiId: string,
    day: string,
    metrics: { requests: number; errors5xx: number; errors4xx: number; p95Ms: number; worstHealth: Health },
  ) {
    const existing = this.db
      .prepare("SELECT worst_health, requests, errors_5xx, errors_4xx, p95_ms FROM daily_rollups WHERE connection_id = ? AND api_id = ? AND day = ?")
      .get(connectionId, apiId, day) as unknown as
      | { worst_health: Health; requests: number; errors_5xx: number; errors_4xx: number; p95_ms: number }
      | undefined;
    const worst = mergeWorstHealth(existing?.worst_health, metrics.worstHealth);
    const reqs = Math.max(existing?.requests ?? 0, Math.round(metrics.requests));
    const err5 = Math.max(existing?.errors_5xx ?? 0, Math.round(metrics.errors5xx));
    const err4 = Math.max(existing?.errors_4xx ?? 0, Math.round(metrics.errors4xx));
    const p95 = Math.max(existing?.p95_ms ?? 0, Math.round(metrics.p95Ms));
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO daily_rollups (connection_id, api_id, day, requests, errors_5xx, errors_4xx, p95_ms, worst_health, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(connection_id, api_id, day) DO UPDATE SET
           requests = excluded.requests,
           errors_5xx = excluded.errors_5xx,
           errors_4xx = excluded.errors_4xx,
           p95_ms = excluded.p95_ms,
           worst_health = excluded.worst_health,
           updated_at = excluded.updated_at`,
      )
      .run(connectionId, apiId, day, reqs, err5, err4, p95, worst, now);
  }

  listForConnection(connectionId: string, days = 90): DailyRollupDto[] {
    const cutoff = dayCutoffIso(days);
    const rows = this.db
      .prepare("SELECT * FROM daily_rollups WHERE connection_id = ? AND day >= ? ORDER BY day ASC, api_id ASC")
      .all(connectionId, cutoff) as unknown as RollupRow[];
    return rows.map((r) => ({
      connectionId: r.connection_id,
      apiId: r.api_id,
      day: r.day,
      requests: r.requests,
      errors5xx: r.errors_5xx,
      errors4xx: r.errors_4xx,
      p95Ms: r.p95_ms,
      worstHealth: r.worst_health,
      updatedAt: r.updated_at,
    }));
  }

  listForApi(connectionId: string, apiId: string, days = 90): DailyRollupDto[] {
    const cutoff = dayCutoffIso(days);
    const rows = this.db
      .prepare("SELECT * FROM daily_rollups WHERE connection_id = ? AND api_id = ? AND day >= ? ORDER BY day ASC")
      .all(connectionId, apiId, cutoff) as unknown as RollupRow[];
    return rows.map((r) => ({
      connectionId: r.connection_id,
      apiId: r.api_id,
      day: r.day,
      requests: r.requests,
      errors5xx: r.errors_5xx,
      errors4xx: r.errors_4xx,
      p95Ms: r.p95_ms,
      worstHealth: r.worst_health,
      updatedAt: r.updated_at,
    }));
  }

  pruneOlderThan(days = 120) {
    const cutoff = dayCutoffIso(days);
    this.db.prepare("DELETE FROM daily_rollups WHERE day < ?").run(cutoff);
  }
}

export class StatusShareRepo {
  constructor(private db: DatabaseSync) {}

  list(connectionId: string): StatusShareTokenDto[] {
    const rows = this.db
      .prepare("SELECT id, connection_id, label, created_by, expires_at, created_at FROM status_share_tokens WHERE connection_id = ? ORDER BY created_at DESC")
      .all(connectionId) as unknown as Omit<ShareRow, "token_hash">[];
    return rows.map((r) => ({
      id: r.id,
      connectionId: r.connection_id,
      label: r.label,
      createdBy: r.created_by,
      expiresAt: r.expires_at,
      createdAt: r.created_at,
    }));
  }

  create(
    connectionId: string,
    label: string,
    createdBy: string,
    expiresInDays?: number,
  ): { token: StatusShareTokenDto; rawToken: string } {
    const id = randomUUID();
    const rawToken = randomBytes(24).toString("base64url");
    const tokenHash = sha256Hex(rawToken);
    const createdAt = new Date().toISOString();
    const expiresAt =
      expiresInDays && expiresInDays > 0
        ? new Date(Date.now() + expiresInDays * 86_400_000).toISOString()
        : null;

    this.db
      .prepare(
        `INSERT INTO status_share_tokens (id, connection_id, label, token_hash, created_by, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, connectionId, label.trim().slice(0, 80), tokenHash, createdBy.slice(0, 120), expiresAt, createdAt);

    return {
      token: {
        id,
        connectionId,
        label: label.trim().slice(0, 80),
        createdBy: createdBy.slice(0, 120),
        expiresAt,
        createdAt,
      },
      rawToken,
    };
  }

  verify(rawToken: string): { id: string; connectionId: string; label: string; expiresAt: string | null } | null {
    if (!rawToken || rawToken.length < 16 || rawToken.length > 128) return null;
    const tokenHash = sha256Hex(rawToken);
    const row = this.db
      .prepare("SELECT id, connection_id, label, expires_at FROM status_share_tokens WHERE token_hash = ?")
      .get(tokenHash) as unknown as { id: string; connection_id: string; label: string; expires_at: string | null } | undefined;
    if (!row) return null;
    if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) return null;
    return {
      id: row.id,
      connectionId: row.connection_id,
      label: row.label,
      expiresAt: row.expires_at,
    };
  }

  delete(connectionId: string, id: string): boolean {
    const res = this.db
      .prepare("DELETE FROM status_share_tokens WHERE connection_id = ? AND id = ?")
      .run(connectionId, id);
    return Number(res.changes ?? 0) > 0;
  }
}
