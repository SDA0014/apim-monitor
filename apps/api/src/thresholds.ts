import type { DatabaseSync } from "node:sqlite";
import { DEFAULT_THRESHOLDS, type HealthThresholds } from "./health.js";
import { normalizeIpList } from "./ipFilter.js";

type Row = {
  connection_id: string;
  down_error_rate: number;
  degraded_error_rate: number;
  degraded_p95_ms: number;
  traffic_drop_ratio: number;
  slo_target: number;
  error_codes?: string;
  ignored_codes?: string;
  allowed_ips?: string;
  enable_errors?: number;
  enable_latency?: number;
  enable_traffic_drop?: number;
  enable_silence?: number;
  enable_operation_errors?: number;
  confirm_checks?: number | null;
  resolve_checks?: number | null;
  runbook_url?: string | null;
  custom_message?: string | null;
  dynamic_baseline?: number;
  dynamic_factor?: number;
  dynamic_min_p95_ms?: number;
};

type ApiRow = Row & { api_id: string };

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

function normalizeRules(t: HealthThresholds) {
  return {
    errorCodes: Array.from(new Set(t.errorCodes ?? DEFAULT_THRESHOLDS.errorCodes)),
    ignoredCodes: Array.from(new Set(t.ignoredCodes ?? DEFAULT_THRESHOLDS.ignoredCodes)).sort((a, b) => a - b),
    allowedIps: normalizeIpList(t.allowedIps),
    enableErrors: t.enableErrors !== false,
    enableLatency: t.enableLatency !== false,
    enableTrafficDrop: t.enableTrafficDrop !== false,
    enableSilence: t.enableSilence !== false,
    enableOperationErrors: t.enableOperationErrors !== false,
    confirmChecks: t.confirmChecks ?? null,
    resolveChecks: t.resolveChecks ?? null,
    runbookUrl: t.runbookUrl?.trim() || null,
    customMessage: t.customMessage?.trim() || null,
    dynamicBaseline: t.dynamicBaseline === true,
    dynamicFactor: t.dynamicFactor ?? DEFAULT_THRESHOLDS.dynamicFactor,
    dynamicMinP95Ms: t.dynamicMinP95Ms ?? DEFAULT_THRESHOLDS.dynamicMinP95Ms,
  };
}

const mapRow = (r: Row, custom: boolean, scope: "connection" | "api"): ThresholdDto => ({
  downErrorRate: r.down_error_rate,
  degradedErrorRate: r.degraded_error_rate,
  degradedP95Ms: r.degraded_p95_ms,
  trafficDropRatio: r.traffic_drop_ratio,
  sloTarget: r.slo_target,
  errorCodes: parseJsonArray<string>(r.error_codes, DEFAULT_THRESHOLDS.errorCodes),
  ignoredCodes: parseJsonArray<number>(r.ignored_codes, DEFAULT_THRESHOLDS.ignoredCodes),
  allowedIps: normalizeIpList(parseJsonArray<string>(r.allowed_ips, DEFAULT_THRESHOLDS.allowedIps)),
  enableErrors: (r.enable_errors ?? 1) === 1,
  enableLatency: (r.enable_latency ?? 1) === 1,
  enableTrafficDrop: (r.enable_traffic_drop ?? 1) === 1,
  enableSilence: (r.enable_silence ?? 1) === 1,
  enableOperationErrors: (r.enable_operation_errors ?? 1) === 1,
  confirmChecks: r.confirm_checks ?? null,
  resolveChecks: r.resolve_checks ?? null,
  runbookUrl: r.runbook_url ?? null,
  customMessage: r.custom_message ?? null,
  dynamicBaseline: (r.dynamic_baseline ?? 0) === 1,
  dynamicFactor: r.dynamic_factor ?? DEFAULT_THRESHOLDS.dynamicFactor,
  dynamicMinP95Ms: r.dynamic_min_p95_ms ?? DEFAULT_THRESHOLDS.dynamicMinP95Ms,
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
    const norm = normalizeRules(t);
    this.db
      .prepare(
        `INSERT INTO connection_thresholds (
           connection_id, down_error_rate, degraded_error_rate, degraded_p95_ms, traffic_drop_ratio, slo_target,
           error_codes, ignored_codes, allowed_ips,
           enable_errors, enable_latency, enable_traffic_drop, enable_silence, enable_operation_errors,
           confirm_checks, resolve_checks, runbook_url, custom_message,
           dynamic_baseline, dynamic_factor, dynamic_min_p95_ms, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(connection_id) DO UPDATE SET
           down_error_rate = excluded.down_error_rate,
           degraded_error_rate = excluded.degraded_error_rate,
           degraded_p95_ms = excluded.degraded_p95_ms,
           traffic_drop_ratio = excluded.traffic_drop_ratio,
           slo_target = excluded.slo_target,
           error_codes = excluded.error_codes,
           ignored_codes = excluded.ignored_codes,
           allowed_ips = excluded.allowed_ips,
           enable_errors = excluded.enable_errors,
           enable_latency = excluded.enable_latency,
           enable_traffic_drop = excluded.enable_traffic_drop,
           enable_silence = excluded.enable_silence,
           enable_operation_errors = excluded.enable_operation_errors,
           confirm_checks = excluded.confirm_checks,
           resolve_checks = excluded.resolve_checks,
           runbook_url = excluded.runbook_url,
           custom_message = excluded.custom_message,
           dynamic_baseline = excluded.dynamic_baseline,
           dynamic_factor = excluded.dynamic_factor,
           dynamic_min_p95_ms = excluded.dynamic_min_p95_ms,
           updated_at = excluded.updated_at`,
      )
      .run(
        connectionId,
        t.downErrorRate,
        t.degradedErrorRate,
        t.degradedP95Ms,
        t.trafficDropRatio,
        t.sloTarget,
        JSON.stringify(norm.errorCodes),
        JSON.stringify(norm.ignoredCodes),
        JSON.stringify(norm.allowedIps),
        norm.enableErrors ? 1 : 0,
        norm.enableLatency ? 1 : 0,
        norm.enableTrafficDrop ? 1 : 0,
        norm.enableSilence ? 1 : 0,
        norm.enableOperationErrors ? 1 : 0,
        norm.confirmChecks,
        norm.resolveChecks,
        norm.runbookUrl,
        norm.customMessage,
        norm.dynamicBaseline ? 1 : 0,
        norm.dynamicFactor,
        norm.dynamicMinP95Ms,
        now,
      );
    return { ...t, ...norm, custom: true, scope: "connection" };
  }

  setAllowedIps(connectionId: string, allowedIps: string[]): ThresholdDto {
    const cur = this.get(connectionId);
    const normalized = normalizeIpList(allowedIps);
    if (!cur.custom && normalized.length === 0) return cur;
    return this.set(connectionId, { ...cur, allowedIps: normalized });
  }

  reset(connectionId: string): ThresholdDto {
    this.db.prepare("DELETE FROM connection_thresholds WHERE connection_id = ?").run(connectionId);
    return { ...DEFAULT_THRESHOLDS, custom: false, scope: "default" };
  }

  listApiOverrides(connectionId: string): { apiId: string; thresholds: ThresholdDto }[] {
    const rows = this.db
      .prepare("SELECT * FROM api_thresholds WHERE connection_id = ?")
      .all(connectionId) as unknown as ApiRow[];
    return rows.map((r) => ({ apiId: r.api_id, thresholds: mapRow(r, true, "api") }));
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
    const norm = normalizeRules(t);
    this.db
      .prepare(
        `INSERT INTO api_thresholds (
           connection_id, api_id, down_error_rate, degraded_error_rate, degraded_p95_ms, traffic_drop_ratio, slo_target,
           error_codes, ignored_codes, allowed_ips,
           enable_errors, enable_latency, enable_traffic_drop, enable_silence, enable_operation_errors,
           confirm_checks, resolve_checks, runbook_url, custom_message,
           dynamic_baseline, dynamic_factor, dynamic_min_p95_ms, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(connection_id, api_id) DO UPDATE SET
           down_error_rate = excluded.down_error_rate,
           degraded_error_rate = excluded.degraded_error_rate,
           degraded_p95_ms = excluded.degraded_p95_ms,
           traffic_drop_ratio = excluded.traffic_drop_ratio,
           slo_target = excluded.slo_target,
           error_codes = excluded.error_codes,
           ignored_codes = excluded.ignored_codes,
           allowed_ips = excluded.allowed_ips,
           enable_errors = excluded.enable_errors,
           enable_latency = excluded.enable_latency,
           enable_traffic_drop = excluded.enable_traffic_drop,
           enable_silence = excluded.enable_silence,
           enable_operation_errors = excluded.enable_operation_errors,
           confirm_checks = excluded.confirm_checks,
           resolve_checks = excluded.resolve_checks,
           runbook_url = excluded.runbook_url,
           custom_message = excluded.custom_message,
           dynamic_baseline = excluded.dynamic_baseline,
           dynamic_factor = excluded.dynamic_factor,
           dynamic_min_p95_ms = excluded.dynamic_min_p95_ms,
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
        JSON.stringify(norm.errorCodes),
        JSON.stringify(norm.ignoredCodes),
        JSON.stringify(norm.allowedIps),
        norm.enableErrors ? 1 : 0,
        norm.enableLatency ? 1 : 0,
        norm.enableTrafficDrop ? 1 : 0,
        norm.enableSilence ? 1 : 0,
        norm.enableOperationErrors ? 1 : 0,
        norm.confirmChecks,
        norm.resolveChecks,
        norm.runbookUrl,
        norm.customMessage,
        norm.dynamicBaseline ? 1 : 0,
        norm.dynamicFactor,
        norm.dynamicMinP95Ms,
        now,
      );
    return { ...t, ...norm, custom: true, scope: "api" };
  }

  resetForApi(connectionId: string, apiId: string): ThresholdDto {
    this.db.prepare("DELETE FROM api_thresholds WHERE connection_id = ? AND api_id = ?").run(connectionId, apiId);
    return this.getForApi(connectionId, apiId);
  }
}
