import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { decrypt, encrypt } from "./crypto.js";
import { HttpError } from "./errors.js";
import type { AlertSchedule } from "./schedule.js";
import type { SmtpSecurity } from "./smtp.js";
import { normalizeTeamsConfig, type TeamsChannelConfig } from "./teamsCard.js";
import { normalizeFsCustomization, type FreshserviceCustomization } from "./freshserviceCustom.js";

export type MinSeverity = "degraded" | "down";
export type ChannelKind = "teams" | "slack" | "discord" | "pagerduty" | "freshservice" | "email" | "webhook";

export type EmailChannelConfig = {
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: SmtpSecurity;
  smtpUser: string | null;
  from: string;
  to: string[];
};

export type FreshserviceChannelConfig = {
  mode: "tickets_v2" | "webhook";
  domain: string;
  requesterEmail: string | null;
  groupId: number | null;
  autoResolve: boolean;
  tags: string[];
} & FreshserviceCustomization;

export type WebhookChannelConfig = {
  authHeaderName: string | null;
  customHeaders: Record<string, string>;
};

export type ChannelSecrets = {
  smtpPass?: string;
  routingKey?: string;
  freshserviceApiKey?: string;
  authHeaderValue?: string;
  hmacSecret?: string;
};

type StoredConfig = {
  email?: EmailChannelConfig;
  freshservice?: FreshserviceChannelConfig;
  webhook?: WebhookChannelConfig;
  teams?: TeamsChannelConfig;
};

// Jamais l'URL ni les secrets (smtpPass, routingKey, freshserviceApiKey, authHeaderValue, hmacSecret) ne sont exposés dans le DTO.
export type ChannelDto = {
  id: string;
  name: string;
  kind: ChannelKind;
  host: string;
  minSeverity: MinSeverity;
  enabled: boolean;
  notifyIncidents: boolean;
  notifyRecovery: boolean;
  notifyChanges: boolean;
  connectionFilter: string[]; // vide = toutes les connexions
  apiFilter: string[]; // vide = toutes les API
  schedule: AlertSchedule | null;
  groupThreshold: number; // regrouper à partir de N API simultanées (0 = désactivé)
  hasUrl: boolean;
  hasSecret: boolean;
  emailConfig?: EmailChannelConfig;
  freshserviceConfig?: FreshserviceChannelConfig;
  teamsConfig?: TeamsChannelConfig;
  webhookConfig?: {
    authHeaderName: string | null;
    hasAuthHeader: boolean;
    hasHmacSecret: boolean;
    customHeaders: Record<string, string>;
  };
  createdAt: string;
  lastStatus: { at: string; ok: boolean; message: string } | null;
};

export type ChannelSummaryDto = {
  id: string;
  name: string;
  kind: ChannelKind;
  minSeverity: MinSeverity;
  notifyIncidents: boolean;
  notifyRecovery: boolean;
  notifyChanges: boolean;
  apiFilter: string[];
  hasSchedule: boolean;
};

export type ChannelInput = {
  name: string;
  kind?: ChannelKind;
  url?: string;
  minSeverity: MinSeverity;
  enabled: boolean;
  notifyIncidents?: boolean;
  notifyRecovery?: boolean;
  notifyChanges: boolean;
  connectionFilter?: string[];
  apiFilter?: string[];
  schedule?: AlertSchedule | null;
  groupThreshold?: number;
  email?: {
    smtpHost: string;
    smtpPort: number;
    smtpSecurity: SmtpSecurity;
    smtpUser?: string | null;
    smtpPass?: string | null;
    clearSmtpPass?: boolean;
    from: string;
    to: string[];
  };
  pagerduty?: {
    routingKey?: string | null;
  };
  freshservice?: {
    mode: "tickets_v2" | "webhook";
    domain?: string | null;
    apiKey?: string | null;
    clearApiKey?: boolean;
    requesterEmail?: string | null;
    groupId?: number | null;
    autoResolve?: boolean;
    tags?: string[];
  } & Partial<FreshserviceCustomization>;
  webhook?: {
    authHeaderName?: string | null;
    authHeaderValue?: string | null;
    clearAuthHeader?: boolean;
    hmacSecret?: string | null;
    clearHmacSecret?: boolean;
    customHeaders?: Record<string, string>;
  };
  teams?: Partial<TeamsChannelConfig>;
};

export type ChannelDeliveryTarget = {
  channel: ChannelDto;
  url: string | null;
  secrets: ChannelSecrets;
};

export type NotificationLogDto = {
  id: string;
  channelId: string | null;
  channelName: string;
  channelKind: ChannelKind | string;
  eventType: string;
  connectionId: string | null;
  apiId: string | null;
  severity: string | null;
  summary: string;
  ok: boolean;
  errorMessage: string | null;
  sentAt: string;
};

type Row = {
  id: string;
  name: string;
  kind: ChannelKind;
  url_enc: string | null;
  config_json: string | null;
  secret_enc: string | null;
  schedule_json: string | null;
  group_threshold?: number;
  host: string;
  min_severity: MinSeverity;
  enabled: number;
  notify_incidents: number;
  notify_recovery: number;
  notify_changes: number;
  connection_filter: string | null;
  api_filter: string | null;
  created_at: string;
  last_status_at: string | null;
  last_status_ok: number | null;
  last_status_message: string | null;
};

type LogRow = {
  id: string;
  channel_id: string | null;
  channel_name: string;
  channel_kind: string;
  event_type: string;
  connection_id: string | null;
  api_id: string | null;
  severity: string | null;
  summary: string;
  ok: number;
  error_message: string | null;
  sent_at: string;
};

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function decryptSecrets(key: Buffer, rawEnc: string | null | undefined): ChannelSecrets {
  if (!rawEnc) return {};
  try {
    return JSON.parse(decrypt(key, rawEnc)) as ChannelSecrets;
  } catch {
    return {};
  }
}

function toDto(r: Row, key: Buffer): ChannelDto {
  const cfg = parseJson<StoredConfig>(r.config_json, {});
  const secrets = decryptSecrets(key, r.secret_enc);
  const hasSecret = Boolean(
    secrets.smtpPass || secrets.routingKey || secrets.freshserviceApiKey || secrets.authHeaderValue || secrets.hmacSecret,
  );
  const dto: ChannelDto = {
    id: r.id,
    name: r.name,
    kind: r.kind,
    host: r.host,
    minSeverity: r.min_severity,
    enabled: r.enabled === 1,
    notifyIncidents: (r.notify_incidents ?? 1) === 1,
    notifyRecovery: (r.notify_recovery ?? 1) === 1,
    notifyChanges: r.notify_changes === 1,
    connectionFilter: parseJson<string[]>(r.connection_filter, []),
    apiFilter: parseJson<string[]>(r.api_filter, []),
    schedule: parseJson<AlertSchedule | null>(r.schedule_json, null),
    groupThreshold: r.group_threshold ?? 3,
    hasUrl: Boolean(r.url_enc),
    hasSecret,
    createdAt: r.created_at,
    lastStatus: r.last_status_at
      ? { at: r.last_status_at, ok: r.last_status_ok === 1, message: r.last_status_message ?? "" }
      : null,
  };
  if (r.kind === "email" && cfg.email) {
    dto.emailConfig = cfg.email;
  }
  if (r.kind === "freshservice" && cfg.freshservice) {
    // Anciennes configs sans personnalisation : valeurs par défaut (comportement identique à avant).
    dto.freshserviceConfig = { ...cfg.freshservice, ...normalizeFsCustomization(cfg.freshservice) };
  }
  if (r.kind === "teams") {
    dto.teamsConfig = normalizeTeamsConfig(cfg.teams);
  }
  if (r.kind === "webhook") {
    dto.webhookConfig = {
      authHeaderName: cfg.webhook?.authHeaderName ?? null,
      hasAuthHeader: Boolean(secrets.authHeaderValue),
      hasHmacSecret: Boolean(secrets.hmacSecret),
      customHeaders: cfg.webhook?.customHeaders ?? {},
    };
  }
  return dto;
}

const toLogDto = (r: LogRow): NotificationLogDto => ({
  id: r.id,
  channelId: r.channel_id,
  channelName: r.channel_name,
  channelKind: r.channel_kind,
  eventType: r.event_type,
  connectionId: r.connection_id,
  apiId: r.api_id,
  severity: r.severity,
  summary: r.summary,
  ok: r.ok === 1,
  errorMessage: r.error_message,
  sentAt: r.sent_at,
});

function buildStoredConfig(kind: ChannelKind, input: ChannelInput, prev: StoredConfig = {}): StoredConfig {
  if (kind === "email") {
    const e = input.email ?? prev.email;
    return e
      ? {
          email: {
            smtpHost: e.smtpHost.trim(),
            smtpPort: e.smtpPort,
            smtpSecurity: e.smtpSecurity,
            smtpUser: e.smtpUser?.trim() || null,
            from: e.from.trim(),
            to: e.to.map((a) => a.trim()).filter(Boolean),
          },
        }
      : {};
  }
  if (kind === "freshservice") {
    const f = input.freshservice;
    if (!f) return prev.freshservice ? { freshservice: prev.freshservice } : {};
    return {
      freshservice: {
        mode: f.mode,
        domain: f.domain?.trim().toLowerCase() ?? prev.freshservice?.domain ?? "",
        requesterEmail: f.requesterEmail?.trim() || null,
        groupId: f.groupId ?? null,
        autoResolve: f.autoResolve !== false,
        tags: (f.tags ?? []).map((t) => t.trim()).filter(Boolean),
        // Personnalisation absente de la saisie = on garde celle déjà enregistrée.
        ...normalizeFsCustomization(f.priorityMap !== undefined || f.subjectTemplate !== undefined ? f : prev.freshservice),
      },
    };
  }
  if (kind === "webhook") {
    const w = input.webhook;
    if (!w) return prev.webhook ? { webhook: prev.webhook } : {};
    return {
      webhook: {
        authHeaderName: w.authHeaderName !== undefined ? (w.authHeaderName?.trim() || null) : (prev.webhook?.authHeaderName ?? null),
        customHeaders: w.customHeaders !== undefined ? w.customHeaders : (prev.webhook?.customHeaders ?? {}),
      },
    };
  }
  if (kind === "teams") {
    // Absent à la modification = on garde la personnalisation existante.
    return { teams: normalizeTeamsConfig(input.teams ?? prev.teams) };
  }
  return {};
}

function mergeSecrets(kind: ChannelKind, input: ChannelInput, prev: ChannelSecrets = {}): ChannelSecrets {
  const next: ChannelSecrets = {};
  if (kind === "email") {
    if (input.email?.clearSmtpPass) return next;
    const pass = input.email?.smtpPass?.trim() ? input.email.smtpPass : prev.smtpPass;
    if (pass) next.smtpPass = pass;
    return next;
  }
  if (kind === "pagerduty") {
    const rk = input.pagerduty?.routingKey?.trim() || prev.routingKey;
    if (rk) next.routingKey = rk;
    return next;
  }
  if (kind === "freshservice") {
    if (input.freshservice?.clearApiKey) return next;
    const ak = input.freshservice?.apiKey?.trim() || prev.freshserviceApiKey;
    if (ak) next.freshserviceApiKey = ak;
    return next;
  }
  if (kind === "webhook") {
    if (!input.webhook?.clearAuthHeader) {
      const authVal = input.webhook?.authHeaderValue?.trim() || prev.authHeaderValue;
      if (authVal) next.authHeaderValue = authVal;
    }
    if (!input.webhook?.clearHmacSecret) {
      const hmac = input.webhook?.hmacSecret?.trim() || prev.hmacSecret;
      if (hmac) next.hmacSecret = hmac;
    }
    return next;
  }
  return next;
}

export class ChannelRepo {
  constructor(
    private db: DatabaseSync,
    private key: Buffer,
  ) {}

  private row(id: string) {
    return this.db.prepare("SELECT * FROM channels WHERE id = ?").get(id) as unknown as Row | undefined;
  }

  list(): ChannelDto[] {
    return (this.db.prepare("SELECT * FROM channels ORDER BY name COLLATE NOCASE").all() as unknown as Row[]).map((r) =>
      toDto(r, this.key),
    );
  }

  get(id: string): ChannelDto | undefined {
    const r = this.row(id);
    return r && toDto(r, this.key);
  }

  url(id: string): string | undefined {
    const r = this.row(id);
    return r?.url_enc ? decrypt(this.key, r.url_enc) : undefined;
  }

  getTarget(id: string): ChannelDeliveryTarget | undefined {
    const r = this.row(id);
    if (!r) return undefined;
    return {
      channel: toDto(r, this.key),
      url: r.url_enc ? decrypt(this.key, r.url_enc) : null,
      secrets: decryptSecrets(this.key, r.secret_enc),
    };
  }

  listEnabled(): ChannelDeliveryTarget[] {
    const rows = this.db.prepare("SELECT * FROM channels WHERE enabled = 1").all() as unknown as Row[];
    return rows.map((r) => ({
      channel: toDto(r, this.key),
      url: r.url_enc ? decrypt(this.key, r.url_enc) : null,
      secrets: decryptSecrets(this.key, r.secret_enc),
    }));
  }

  listPublicForConnection(connectionId: string): ChannelSummaryDto[] {
    return this.list()
      .filter((c) => c.enabled && (!c.connectionFilter.length || c.connectionFilter.includes(connectionId)))
      .map((c) => ({
        id: c.id,
        name: c.name,
        kind: c.kind,
        minSeverity: c.minSeverity,
        notifyIncidents: c.notifyIncidents,
        notifyRecovery: c.notifyRecovery,
        notifyChanges: c.notifyChanges,
        apiFilter: c.apiFilter,
        hasSchedule: Boolean(c.schedule?.enabled),
      }));
  }

  create(input: ChannelInput, host: string): ChannelDto {
    const id = randomUUID();
    const now = new Date().toISOString();
    const kind: ChannelKind = input.kind ?? "teams";
    const connFilter = JSON.stringify(input.connectionFilter ?? []);
    const apiFilter = JSON.stringify(input.apiFilter ?? []);
    const cfg = buildStoredConfig(kind, input);
    const secrets = mergeSecrets(kind, input);
    const urlEnc = input.url ? encrypt(this.key, input.url) : null;
    const secretEnc = Object.keys(secrets).length ? encrypt(this.key, JSON.stringify(secrets)) : null;
    const scheduleJson = input.schedule ? JSON.stringify(input.schedule) : null;

    try {
      this.db
        .prepare(
          `INSERT INTO channels
            (id, name, kind, url_enc, config_json, secret_enc, schedule_json, host, min_severity, enabled, notify_incidents, notify_recovery, notify_changes, connection_filter, api_filter, group_threshold, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.name,
          kind,
          urlEnc,
          JSON.stringify(cfg),
          secretEnc,
          scheduleJson,
          host,
          input.minSeverity,
          input.enabled ? 1 : 0,
          input.notifyIncidents !== false ? 1 : 0,
          input.notifyRecovery !== false ? 1 : 0,
          input.notifyChanges ? 1 : 0,
          connFilter,
          apiFilter,
          input.groupThreshold ?? 3,
          now,
          now,
        );
    } catch (e) {
      throw this.mapError(e);
    }
    return this.get(id)!;
  }

  update(id: string, input: ChannelInput, host?: string): ChannelDto | undefined {
    const existing = this.row(id);
    if (!existing) return undefined;
    const kind = input.kind ?? existing.kind;
    const prevCfg = parseJson<StoredConfig>(existing.config_json, {});
    const prevSecrets = decryptSecrets(this.key, existing.secret_enc);
    const nextCfg = buildStoredConfig(kind, input, prevCfg);
    const nextSecrets = mergeSecrets(kind, input, prevSecrets);
    const secretEnc = Object.keys(nextSecrets).length ? encrypt(this.key, JSON.stringify(nextSecrets)) : null;
    const scheduleJson =
      input.schedule !== undefined
        ? (input.schedule ? JSON.stringify(input.schedule) : null)
        : existing.schedule_json;

    const connFilter = JSON.stringify(
      input.connectionFilter ?? parseJson<string[]>(existing.connection_filter, []),
    );
    const apiFilter = JSON.stringify(
      input.apiFilter ?? parseJson<string[]>(existing.api_filter, []),
    );
    const notifyIncidents = input.notifyIncidents !== undefined ? input.notifyIncidents : (existing.notify_incidents ?? 1) === 1;
    const notifyRecovery = input.notifyRecovery !== undefined ? input.notifyRecovery : (existing.notify_recovery ?? 1) === 1;

    try {
      this.db
        .prepare(
          `UPDATE channels
           SET name = ?, kind = ?, config_json = ?, secret_enc = ?, schedule_json = ?, min_severity = ?, enabled = ?,
               notify_incidents = ?, notify_recovery = ?, notify_changes = ?,
               connection_filter = ?, api_filter = ?, group_threshold = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.name,
          kind,
          JSON.stringify(nextCfg),
          secretEnc,
          scheduleJson,
          input.minSeverity,
          input.enabled ? 1 : 0,
          notifyIncidents ? 1 : 0,
          notifyRecovery ? 1 : 0,
          input.notifyChanges ? 1 : 0,
          connFilter,
          apiFilter,
          input.groupThreshold ?? existing.group_threshold ?? 3,
          new Date().toISOString(),
          id,
        );

      const usesUrl =
        kind === "teams" ||
        kind === "slack" ||
        kind === "discord" ||
        kind === "webhook" ||
        (kind === "freshservice" && nextCfg.freshservice?.mode === "webhook");

      if (!usesUrl) {
        this.db.prepare("UPDATE channels SET url_enc = NULL, host = ? WHERE id = ?").run(host ?? existing.host, id);
      } else {
        if (input.url && host) {
          this.db.prepare("UPDATE channels SET url_enc = ?, host = ? WHERE id = ?").run(encrypt(this.key, input.url), host, id);
        } else if (host) {
          this.db.prepare("UPDATE channels SET host = ? WHERE id = ?").run(host, id);
        }
      }
    } catch (e) {
      throw this.mapError(e);
    }
    return this.get(id);
  }

  /** Suspend / réactive un canal sans toucher à sa configuration. */
  setEnabled(id: string, enabled: boolean): ChannelDto | undefined {
    const res = this.db
      .prepare("UPDATE channels SET enabled = ?, updated_at = ? WHERE id = ?")
      .run(enabled ? 1 : 0, new Date().toISOString(), id);
    return res.changes > 0 ? this.get(id) : undefined;
  }

  remove(id: string): boolean {
    return this.db.prepare("DELETE FROM channels WHERE id = ?").run(id).changes > 0;
  }

  recordStatus(id: string, ok: boolean, message: string) {
    this.db
      .prepare("UPDATE channels SET last_status_at = ?, last_status_ok = ?, last_status_message = ? WHERE id = ?")
      .run(new Date().toISOString(), ok ? 1 : 0, message.slice(0, 300), id);
  }

  getExternalRef(channelId: string, dedupKey: string): string | null {
    const r = this.db
      .prepare("SELECT external_id FROM channel_external_refs WHERE channel_id = ? AND dedup_key = ?")
      .get(channelId, dedupKey) as unknown as { external_id: string } | undefined;
    return r?.external_id ?? null;
  }

  setExternalRef(channelId: string, dedupKey: string, externalId: string) {
    this.db
      .prepare(
        `INSERT INTO channel_external_refs (channel_id, dedup_key, external_id, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(channel_id, dedup_key) DO UPDATE SET external_id = excluded.external_id, updated_at = excluded.updated_at`,
      )
      .run(channelId, dedupKey, externalId, new Date().toISOString());
  }

  /** Nombre d'incidents encore rattachés à un même ticket externe (ticket groupé Freshservice). */
  countExternalRefs(channelId: string, externalId: string): number {
    const r = this.db
      .prepare("SELECT COUNT(*) AS n FROM channel_external_refs WHERE channel_id = ? AND external_id = ?")
      .get(channelId, externalId) as unknown as { n: number };
    return r.n;
  }

  deleteExternalRef(channelId: string, dedupKey: string) {
    this.db.prepare("DELETE FROM channel_external_refs WHERE channel_id = ? AND dedup_key = ?").run(channelId, dedupKey);
  }

  listExternalRefsForConnection(connectionId: string): Map<string, { ticketId: string; channelId: string; channelName: string; url: string | null }> {
    const prefix = `incident:${connectionId}:`;
    const rows = this.db
      .prepare(
        `SELECT r.channel_id, r.dedup_key, r.external_id, c.name AS channel_name, c.kind, c.config_json
         FROM channel_external_refs r
         JOIN channels c ON c.id = r.channel_id
         WHERE r.dedup_key LIKE ?
         ORDER BY r.updated_at DESC`,
      )
      .all(`${prefix}%`) as unknown as {
        channel_id: string;
        dedup_key: string;
        external_id: string;
        channel_name: string;
        kind: ChannelKind;
        config_json: string | null;
      }[];
    const map = new Map<string, { ticketId: string; channelId: string; channelName: string; url: string | null }>();
    for (const r of rows) {
      const apiId = r.dedup_key.slice(prefix.length);
      if (!apiId || map.has(apiId)) continue;
      let url: string | null = null;
      if (r.kind === "freshservice") {
        const cfg = parseJson<StoredConfig>(r.config_json, {});
        if (cfg.freshservice?.domain && /^[\w.-]+\.[a-z]{2,}$/i.test(cfg.freshservice.domain) && /^\d+$/.test(r.external_id)) {
          url = `https://${cfg.freshservice.domain}/a/tickets/${r.external_id}`;
        }
      }
      map.set(apiId, {
        ticketId: r.external_id,
        channelId: r.channel_id,
        channelName: r.channel_name,
        url,
      });
    }
    return map;
  }

  recordLog(entry: {
    channelId: string | null;
    channelName: string;
    channelKind: string;
    eventType: string;
    connectionId?: string | null;
    apiId?: string | null;
    severity?: string | null;
    summary: string;
    ok: boolean;
    errorMessage?: string | null;
  }) {
    const id = randomUUID();
    const sentAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO notification_logs
          (id, channel_id, channel_name, channel_kind, event_type, connection_id, api_id, severity, summary, ok, error_message, sent_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        entry.channelId,
        entry.channelName.slice(0, 80),
        entry.channelKind,
        entry.eventType,
        entry.connectionId ?? null,
        entry.apiId ?? null,
        entry.severity ?? null,
        entry.summary.slice(0, 300),
        entry.ok ? 1 : 0,
        entry.errorMessage ? entry.errorMessage.slice(0, 300) : null,
        sentAt,
      );
    this.db
      .prepare(
        "DELETE FROM notification_logs WHERE id NOT IN (SELECT id FROM notification_logs ORDER BY sent_at DESC LIMIT 500)",
      )
      .run();
  }

  listLogs(opts: { channelId?: string; ok?: boolean; limit?: number } = {}): NotificationLogDto[] {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (opts.channelId) {
      clauses.push("channel_id = ?");
      params.push(opts.channelId);
    }
    if (opts.ok !== undefined) {
      clauses.push("ok = ?");
      params.push(opts.ok ? 1 : 0);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
    params.push(limit);
    const rows = this.db
      .prepare(`SELECT * FROM notification_logs ${where} ORDER BY sent_at DESC LIMIT ?`)
      .all(...params) as unknown as LogRow[];
    return rows.map(toLogDto);
  }

  private mapError(e: unknown): unknown {
    if (e instanceof Error && e.message.includes("UNIQUE")) return new HttpError(409, "Ce nom de canal est déjà utilisé");
    return e;
  }
}
