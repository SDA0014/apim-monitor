import type { DatabaseSync } from "node:sqlite";
import { DEFAULT_THRESHOLDS, type HealthThresholds } from "./health.js";

type Row = {
  connection_id: string;
  down_error_rate: number;
  degraded_error_rate: number;
  degraded_p95_ms: number;
  traffic_drop_ratio: number;
  slo_target: number;
  error_codes?: string;
  ignored_codes?: string;
};

export type ThresholdDto = Required<HealthThresholds> & {
  custom: boolean;
  scope?: "default" | "connection" | "api";
};

function parseJsonArray<T>(raw: string | undefined, fallback: T[]): T[] {
  if (!raw) return [...fallback];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? (v as T[]) : [...fallback];
  } catch {
    return [...fallback];
  }
}

function normalizeCodes(t: HealthThresholds): { errorCodes: string[]; ignoredCodes: number[] } {
  const errorCodes = Array.from(new Set(t.errorCodes ?? DEFAULT_THRESHOLDS.errorCodes));
  const ignoredCodes = Array.from(new Set(t.ignoredCodes ?? DEFAULT_THRESHOLDS.ignoredCodes)).sort((a, b) => a - b);
  return { errorCodes, ignoredCodes };
}

const mapRow = (r: Row, custom: boolean, scope: "connection" | "api"): ThresholdDto => ({
  downErrorRate: r.down_error_rate,
  degradedErrorRate: r.degraded_error_rate,
  degradedP95Ms: r.degraded_p95_ms,
  trafficDropRatio: r.traffic_drop_ratio,
  sloTarget: r.slo_target,
  errorCodes: parseJsonArray<string>(r.error_codes, DEFAULT_THRESHOLDS.errorCodes),
  ignoredCodes: parseJsonArray<number>(r.ignored_codes, DEFAULT_THRESHOLDS.ignoredCodes),
  custom,
  scope,
});

export class ThresholdRepo {
  constructor(private db: DatabaseSync) {}

  get(connectionId: string): ThresholdDto {
    const r = this.db
      .prepare("SELECT * FROM connection_thresholds WHERE connection_id = ?")
      .get(connectionId) as unknown as Row | undefined;
    if (!r) return { ...DEFAULT_THRESHOLDS, custom: false, scope: "default" };
    return mapRow(r, true, "connection");
  }

  set(connectionId: string, t: HealthThresholds): ThresholdDto {
    const now = new Date().toISOString();
    const { errorCodes, ignoredCodes } = normalizeCodes(t);
    this.db
      .prepare(
        `INSERT INTO connection_thresholds (connection_id, down_error_rate, degraded_error_rate, degraded_p95_ms, traffic_drop_ratio, slo_target, error_codes, ignored_codes, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(connection_id) DO UPDATE SET
           down_error_rate = excluded.down_error_rate,
           degraded_error_rate = excluded.degraded_error_rate,
           degraded_p95_ms = excluded.degraded_p95_ms,
           traffic_drop_ratio = excluded.traffic_drop_ratio,
           slo_target = excluded.slo_target,
           error_codes = excluded.error_codes,
           ignored_codes = excluded.ignored_codes,
           updated_at = excluded.updated_at`,
      )
      .run(
        connectionId,
        t.downErrorRate,
        t.degradedErrorRate,
        t.degradedP95Ms,
        t.trafficDropRatio,
        t.sloTarget,
        JSON.stringify(errorCodes),
        JSON.stringify(ignoredCodes),
        now,
      );
    return { ...t, errorCodes, ignoredCodes, custom: true, scope: "connection" };
  }

  reset(connectionId: string): ThresholdDto {
    this.db.prepare("DELETE FROM connection_thresholds WHERE connection_id = ?").run(connectionId);
    return { ...DEFAULT_THRESHOLDS, custom: false, scope: "default" };
  }

  getForApi(connectionId: string, apiId: string): ThresholdDto {
    const r = this.db
      .prepare("SELECT * FROM api_thresholds WHERE connection_id = ? AND api_id = ?")
      .get(connectionId, apiId) as unknown as Row | undefined;
    if (r) return mapRow(r, true, "api");
    const parent = this.get(connectionId);
    return { ...parent, custom: false, scope: parent.scope ?? "default" };
  }

  setForApi(connectionId: string, apiId: string, t: HealthThresholds): ThresholdDto {
    const now = new Date().toISOString();
    const { errorCodes, ignoredCodes } = normalizeCodes(t);
    this.db
      .prepare(
        `INSERT INTO api_thresholds (connection_id, api_id, down_error_rate, degraded_error_rate, degraded_p95_ms, traffic_drop_ratio, slo_target, error_codes, ignored_codes, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(connection_id, api_id) DO UPDATE SET
           down_error_rate = excluded.down_error_rate,
           degraded_error_rate = excluded.degraded_error_rate,
           degraded_p95_ms = excluded.degraded_p95_ms,
           traffic_drop_ratio = excluded.traffic_drop_ratio,
           slo_target = excluded.slo_target,
           error_codes = excluded.error_codes,
           ignored_codes = excluded.ignored_codes,
           updated_at = excluded.updated_at`,
      )
      .run(
        connectionId,
        apiId,
        t.downErrorRate,
        t.degradedErrorRate,
        t.degradedP95Ms,
        t.trafficDropRatio,
        t.sloTarget,
        JSON.stringify(errorCodes),
        JSON.stringify(ignoredCodes),
        now,
      );
    return { ...t, errorCodes, ignoredCodes, custom: true, scope: "api" };
  }

  resetForApi(connectionId: string, apiId: string): ThresholdDto {
    this.db.prepare("DELETE FROM api_thresholds WHERE connection_id = ? AND api_id = ?").run(connectionId, apiId);
    return this.getForApi(connectionId, apiId);
  }
}
