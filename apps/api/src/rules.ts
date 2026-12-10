import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { AlertSchedule } from "./schedule.js";
import type { RuleWindow } from "./types.js";

export type RuleFamily = "apim" | "backend" | "activity";
export type RuleOperator = "gte" | "gt" | "lte" | "lt";
export type RuleMetric =
  | "status_code"
  | "status_code_rate"
  | "operation_errors"
  | "operation_error_rate"
  | "operation_latency"
  | "api_error_rate"
  | "api_availability"
  | "api_latency_p95"
  | "api_latency_p99"
  | "api_requests"
  | "consumer_errors"
  | "consumer_throttling"
  | "consumer_auth_errors"
  | "exception_type"
  | "dependency_failures"
  | "dependency_latency"
  | "host_restarts"
  | "change_kind"
  | "failed_change"
  | "azure_operation";
export type RuleSeverity = "info" | "degraded" | "down";

export const FAMILY_METRICS: Record<RuleFamily, readonly RuleMetric[]> = {
  apim: [
    "status_code",
    "status_code_rate",
    "operation_errors",
    "operation_error_rate",
    "operation_latency",
    "api_error_rate",
    "api_availability",
    "api_latency_p95",
    "api_latency_p99",
    "api_requests",
    "consumer_errors",
    "consumer_throttling",
    "consumer_auth_errors",
  ],
  backend: ["exception_type", "dependency_failures", "dependency_latency", "host_restarts"],
  activity: ["change_kind", "failed_change", "azure_operation"],
};

export type WatchRuleDto = {
  id: string;
  connectionId: string;
  name: string;
  family: RuleFamily;
  metric: RuleMetric;
  target: string | null;
  apiId: string | null;
  operator: RuleOperator;
  threshold: number;
  windowRange: RuleWindow;
  severity: RuleSeverity;
  notifyTeams: boolean;
  channelIds: string[];
  confirmChecks: number;
  cooldownMinutes: number;
  lastTriggeredAt: string | null;
  schedule: AlertSchedule | null;
  runbookUrl: string | null;
  customMessage: string | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastEval: { at: string; triggered: boolean; value: number; summary: string } | null;
};

export type WatchRuleInput = {
  name: string;
  family: RuleFamily;
  metric: RuleMetric;
  target?: string | null;
  apiId?: string | null;
  operator?: RuleOperator;
  threshold: number;
  windowRange: RuleWindow;
  severity: RuleSeverity;
  notifyTeams: boolean;
  channelIds?: string[];
  confirmChecks?: number;
  cooldownMinutes?: number;
  schedule?: AlertSchedule | null;
  runbookUrl?: string | null;
  customMessage?: string | null;
  enabled: boolean;
};

export type RuleEvalResult = {
  triggered: boolean;
  value: number;
  summary: string;
  details: string[];
};

export type RuleEventDto = {
  id: string;
  ruleId: string;
  connectionId: string;
  ruleName: string;
  family: RuleFamily;
  severity: RuleSeverity;
  summary: string;
  value: number;
  triggeredAt: string;
};

type RuleRow = {
  id: string;
  connection_id: string;
  name: string;
  family: RuleFamily;
  metric: RuleMetric;
  target: string | null;
  api_id: string | null;
  operator: RuleOperator | null;
  threshold: number;
  window_range: RuleWindow;
  severity: RuleSeverity;
  notify_teams: number;
  channel_ids: string | null;
  confirm_checks: number | null;
  cooldown_minutes: number | null;
  last_triggered_at: string | null;
  schedule_json: string | null;
  runbook_url: string | null;
  custom_message: string | null;
  enabled: number;
  created_at: string;
  updated_at: string;
  last_eval_at: string | null;
  last_triggered: number | null;
  last_value: number | null;
  last_summary: string | null;
};

type EventRow = {
  id: string;
  rule_id: string;
  connection_id: string;
  rule_name: string;
  family: RuleFamily;
  severity: RuleSeverity;
  summary: string;
  value: number;
  triggered_at: string;
};

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const toDto = (r: RuleRow): WatchRuleDto => ({
  id: r.id,
  connectionId: r.connection_id,
  name: r.name,
  family: r.family,
  metric: r.metric,
  target: r.target,
  apiId: r.api_id,
  operator: r.operator ?? "gte",
  threshold: r.threshold,
  windowRange: r.window_range,
  severity: r.severity,
  notifyTeams: r.notify_teams === 1,
  channelIds: parseJson<string[]>(r.channel_ids, []),
  confirmChecks: Math.max(1, r.confirm_checks ?? 1),
  cooldownMinutes: Math.max(0, r.cooldown_minutes ?? 0),
  lastTriggeredAt: r.last_triggered_at ?? null,
  schedule: parseJson<AlertSchedule | null>(r.schedule_json, null),
  runbookUrl: r.runbook_url ?? null,
  customMessage: r.custom_message ?? null,
  enabled: r.enabled === 1,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  lastEval: r.last_eval_at
    ? {
        at: r.last_eval_at,
        triggered: r.last_triggered === 1,
        value: r.last_value ?? 0,
        summary: r.last_summary ?? "",
      }
    : null,
});

const toEventDto = (r: EventRow): RuleEventDto => ({
  id: r.id,
  ruleId: r.rule_id,
  connectionId: r.connection_id,
  ruleName: r.rule_name,
  family: r.family,
  severity: r.severity,
  summary: r.summary,
  value: r.value,
  triggeredAt: r.triggered_at,
});

export class WatchRuleRepo {
  constructor(private db: DatabaseSync) {}

  list(connectionId: string): WatchRuleDto[] {
    const rows = this.db
      .prepare("SELECT * FROM watch_rules WHERE connection_id = ? ORDER BY enabled DESC, created_at ASC")
      .all(connectionId);
    return (rows as unknown as RuleRow[]).map(toDto);
  }

  get(id: string): WatchRuleDto | undefined {
    const r = this.db.prepare("SELECT * FROM watch_rules WHERE id = ?").get(id) as unknown as RuleRow | undefined;
    return r && toDto(r);
  }

  create(connectionId: string, input: WatchRuleInput): WatchRuleDto {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO watch_rules
          (id, connection_id, name, family, metric, target, api_id, operator, threshold, window_range, severity, notify_teams, channel_ids, confirm_checks, cooldown_minutes, schedule_json, runbook_url, custom_message, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        connectionId,
        input.name,
        input.family,
        input.metric,
        input.target?.trim() || null,
        input.apiId?.trim() || null,
        input.operator ?? "gte",
        input.threshold,
        input.windowRange,
        input.severity,
        input.notifyTeams ? 1 : 0,
        JSON.stringify(input.channelIds ?? []),
        Math.max(1, input.confirmChecks ?? 1),
        Math.max(0, input.cooldownMinutes ?? 0),
        input.schedule ? JSON.stringify(input.schedule) : null,
        input.runbookUrl?.trim() || null,
        input.customMessage?.trim() || null,
        input.enabled ? 1 : 0,
        now,
        now,
      );
    return this.get(id)!;
  }

  update(id: string, input: WatchRuleInput): WatchRuleDto | undefined {
    const res = this.db
      .prepare(
        `UPDATE watch_rules
         SET name = ?, family = ?, metric = ?, target = ?, api_id = ?, operator = ?, threshold = ?, window_range = ?, severity = ?,
             notify_teams = ?, channel_ids = ?, confirm_checks = ?, cooldown_minutes = ?, schedule_json = ?, runbook_url = ?, custom_message = ?,
             enabled = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        input.name,
        input.family,
        input.metric,
        input.target?.trim() || null,
        input.apiId?.trim() || null,
        input.operator ?? "gte",
        input.threshold,
        input.windowRange,
        input.severity,
        input.notifyTeams ? 1 : 0,
        JSON.stringify(input.channelIds ?? []),
        Math.max(1, input.confirmChecks ?? 1),
        Math.max(0, input.cooldownMinutes ?? 0),
        input.schedule ? JSON.stringify(input.schedule) : null,
        input.runbookUrl?.trim() || null,
        input.customMessage?.trim() || null,
        input.enabled ? 1 : 0,
        new Date().toISOString(),
        id,
      );
    return res.changes ? this.get(id) : undefined;
  }

  remove(id: string): boolean {
    return this.db.prepare("DELETE FROM watch_rules WHERE id = ?").run(id).changes > 0;
  }

  recordEval(id: string, res: RuleEvalResult) {
    this.db
      .prepare("UPDATE watch_rules SET last_eval_at = ?, last_triggered = ?, last_value = ?, last_summary = ? WHERE id = ?")
      .run(new Date().toISOString(), res.triggered ? 1 : 0, res.value, res.summary.slice(0, 300), id);
  }

  recordTriggeredAt(id: string, atIso = new Date().toISOString()) {
    this.db.prepare("UPDATE watch_rules SET last_triggered_at = ? WHERE id = ?").run(atIso, id);
  }

  recordEvent(rule: WatchRuleDto, res: RuleEvalResult): RuleEventDto {
    const id = randomUUID();
    const triggeredAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO rule_events (id, rule_id, connection_id, rule_name, family, severity, summary, value, triggered_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, rule.id, rule.connectionId, rule.name, rule.family, rule.severity, res.summary.slice(0, 300), res.value, triggeredAt);
    return {
      id,
      ruleId: rule.id,
      connectionId: rule.connectionId,
      ruleName: rule.name,
      family: rule.family,
      severity: rule.severity,
      summary: res.summary,
      value: res.value,
      triggeredAt,
    };
  }

  listEvents(connectionId: string, limit = 50): RuleEventDto[] {
    const rows = this.db
      .prepare("SELECT * FROM rule_events WHERE connection_id = ? ORDER BY triggered_at DESC LIMIT ?")
      .all(connectionId, limit);
    return (rows as unknown as EventRow[]).map(toEventDto);
  }
}
