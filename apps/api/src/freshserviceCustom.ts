// Personnalisation des tickets Freshservice par canal : objet / introduction (gabarits à variables),
// correspondance gravité → priorité / urgence / impact, classification et champs personnalisés.
// S'applique aux deux modes (API Tickets v2 et Webhook Workflow Automator).
import type { FreshserviceChannelConfig } from "./channels.js";
import type { RuleEvalResult, WatchRuleDto } from "./rules.js";
import { incidentVars, interpolate, ruleVars, type TeamsVars } from "./teamsCard.js";
import {
  buildFreshserviceRuleTicketPayload,
  buildFreshserviceRuleWebhookPayload,
  buildFreshserviceTicketPayload,
  buildFreshserviceWebhookPayload,
  type NotifyEvent,
  type RuleNotice,
} from "./notify.js";

export type FsPriority = 1 | 2 | 3 | 4; // Low, Medium, High, Urgent
export type FsScale = 1 | 2 | 3; // Low, Medium, High
export type FsLevel = { priority: FsPriority; urgency: FsScale; impact: FsScale };
export type FsLevelKey = "down" | "degraded" | "info";
export type FsPriorityMap = Record<FsLevelKey, FsLevel>;

export const DEFAULT_FS_PRIORITY: FsPriorityMap = {
  down: { priority: 4, urgency: 3, impact: 3 },
  degraded: { priority: 3, urgency: 2, impact: 2 },
  info: { priority: 2, urgency: 1, impact: 1 },
};
const TEST_LEVEL: FsLevel = { priority: 1, urgency: 1, impact: 1 };

export type FsTicketType = "Incident" | "Service Request";

/** Champs de personnalisation (tous optionnels dans la config stockée, pour rester compatible). */
export type FreshserviceCustomization = {
  subjectTemplate: string | null;
  descriptionIntro: string | null;
  priorityMap: FsPriorityMap;
  ticketType: FsTicketType | null;
  category: string | null;
  subCategory: string | null;
  itemCategory: string | null;
  departmentId: number | null;
  workspaceId: number | null;
  responderId: number | null;
  customFields: Record<string, string>;
};

export const CUSTOM_FIELD_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
export const MAX_CUSTOM_FIELDS = 30;

const clean = (s: string | null | undefined) => (s ?? "").trim() || null;
const posInt = (n: number | null | undefined) => (typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null);

function normalizeLevel(l: Partial<FsLevel> | undefined, d: FsLevel): FsLevel {
  const p = l?.priority;
  const u = l?.urgency;
  const i = l?.impact;
  return {
    priority: p && [1, 2, 3, 4].includes(p) ? p : d.priority,
    urgency: u && [1, 2, 3].includes(u) ? u : d.urgency,
    impact: i && [1, 2, 3].includes(i) ? i : d.impact,
  };
}

export function normalizeFsCustomization(input: Partial<FreshserviceCustomization> | undefined | null): FreshserviceCustomization {
  const pm = input?.priorityMap;
  const fields: Record<string, string> = {};
  for (const [k, v] of Object.entries(input?.customFields ?? {}).slice(0, MAX_CUSTOM_FIELDS)) {
    if (CUSTOM_FIELD_KEY_RE.test(k) && typeof v === "string") fields[k] = v.slice(0, 500);
  }
  return {
    subjectTemplate: clean(input?.subjectTemplate),
    descriptionIntro: clean(input?.descriptionIntro),
    priorityMap: {
      down: normalizeLevel(pm?.down, DEFAULT_FS_PRIORITY.down),
      degraded: normalizeLevel(pm?.degraded, DEFAULT_FS_PRIORITY.degraded),
      info: normalizeLevel(pm?.info, DEFAULT_FS_PRIORITY.info),
    },
    ticketType: input?.ticketType === "Incident" || input?.ticketType === "Service Request" ? input.ticketType : null,
    category: clean(input?.category),
    subCategory: clean(input?.subCategory),
    itemCategory: clean(input?.itemCategory),
    departmentId: posInt(input?.departmentId),
    workspaceId: posInt(input?.workspaceId),
    responderId: posInt(input?.responderId),
    customFields: fields,
  };
}

/**
 * Valeur de champ personnalisé : `42` → nombre, `true`/`false` → booléen, `"42"` → texte forcé,
 * sinon texte avec variables {…}. La conversion se fait sur la saisie brute (une variable ne change pas le type).
 */
export function customFieldValue(raw: string, vars: TeamsVars): string | number | boolean {
  const v = raw.trim();
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (v === "true" || v === "false") return v === "true";
  const quoted = /^"(.*)"$/s.exec(v);
  return interpolate(quoted ? quoted[1]! : v, vars);
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Applique la personnalisation à un payload de création de ticket (API v2). */
export function customizeFsTicket<T extends { subject: string; description: string; priority: number; urgency: number; impact: number }>(
  payload: T,
  custom: FreshserviceCustomization,
  vars: TeamsVars,
  level: FsLevelKey | "test",
): T & Record<string, unknown> {
  const out: Record<string, unknown> & { subject: string } = { ...payload };
  const fullVars: TeamsVars = { ...vars, titre: payload.subject };
  if (custom.subjectTemplate) {
    const s = interpolate(custom.subjectTemplate, fullVars).trim();
    if (s) out.subject = s.slice(0, 250);
  }
  if (custom.descriptionIntro) {
    const intro = escapeHtml(interpolate(custom.descriptionIntro, fullVars)).replace(/\r?\n/g, "<br>");
    out.description = `<p>${intro}</p>${payload.description}`;
  }
  Object.assign(out, level === "test" ? TEST_LEVEL : custom.priorityMap[level]);
  if (custom.ticketType) out.type = custom.ticketType;
  if (custom.category) out.category = custom.category;
  if (custom.subCategory) out.sub_category = custom.subCategory;
  if (custom.itemCategory) out.item_category = custom.itemCategory;
  if (custom.departmentId) out.department_id = custom.departmentId;
  if (custom.workspaceId) out.workspace_id = custom.workspaceId;
  if (custom.responderId) out.responder_id = custom.responderId;
  const cf = Object.entries(custom.customFields);
  if (cf.length) out.custom_fields = Object.fromEntries(cf.map(([k, v]) => [k, customFieldValue(v, fullVars)]));
  return out as T & Record<string, unknown>;
}

/** Même personnalisation pour le JSON plat du mode Webhook (Workflow Automator). */
export function customizeFsWebhook<T extends { subject: string; priority_num: number }>(
  payload: T,
  custom: FreshserviceCustomization,
  vars: TeamsVars,
  level: FsLevelKey | "test",
): T & Record<string, unknown> {
  const out: Record<string, unknown> & { subject: string } = { ...payload };
  const fullVars: TeamsVars = { ...vars, titre: payload.subject };
  if (custom.subjectTemplate) {
    const s = interpolate(custom.subjectTemplate, fullVars).trim();
    if (s) out.subject = s.slice(0, 250);
  }
  if (custom.descriptionIntro) out.description_intro = interpolate(custom.descriptionIntro, fullVars);
  const lv = level === "test" ? TEST_LEVEL : custom.priorityMap[level];
  out.priority_num = lv.priority;
  out.urgency_num = lv.urgency;
  out.impact_num = lv.impact;
  if (custom.ticketType) out.ticket_type = custom.ticketType;
  if (custom.category) out.category = custom.category;
  if (custom.subCategory) out.sub_category = custom.subCategory;
  if (custom.itemCategory) out.item_category = custom.itemCategory;
  if (custom.departmentId) out.department_id = custom.departmentId;
  if (custom.workspaceId) out.workspace_id = custom.workspaceId;
  if (custom.responderId) out.responder_id = custom.responderId;
  const cf = Object.entries(custom.customFields);
  if (cf.length) out.custom_fields = Object.fromEntries(cf.map(([k, v]) => [k, customFieldValue(v, fullVars)]));
  return out as T & Record<string, unknown>;
}

// --- Points d'entrée utilisés par l'envoi réel et par l'aperçu ---

const incidentLevel = (ev: NotifyEvent): FsLevelKey | "test" => (ev.type === "test" ? "test" : ev.health === "down" ? "down" : "degraded");
const ruleLevel = (n: RuleNotice): FsLevelKey => (n.rule.severity === "down" ? "down" : n.rule.severity === "degraded" ? "degraded" : "info");

export function fsIncidentTicket(ev: NotifyEvent, cfg: FreshserviceChannelConfig, publicUrl: string) {
  return customizeFsTicket(buildFreshserviceTicketPayload(ev, cfg, publicUrl), normalizeFsCustomization(cfg), incidentVars(ev), incidentLevel(ev));
}
export function fsRuleTicket(n: RuleNotice, cfg: FreshserviceChannelConfig, publicUrl: string) {
  return customizeFsTicket(buildFreshserviceRuleTicketPayload(n, cfg, publicUrl), normalizeFsCustomization(cfg), ruleVars(n), ruleLevel(n));
}
export function fsIncidentWebhook(ev: NotifyEvent, cfg: FreshserviceChannelConfig | undefined, publicUrl: string) {
  return customizeFsWebhook(buildFreshserviceWebhookPayload(ev, publicUrl), normalizeFsCustomization(cfg), incidentVars(ev), incidentLevel(ev));
}
export function fsRuleWebhook(n: RuleNotice, cfg: FreshserviceChannelConfig | undefined, publicUrl: string) {
  return customizeFsWebhook(buildFreshserviceRuleWebhookPayload(n, publicUrl), normalizeFsCustomization(cfg), ruleVars(n), ruleLevel(n));
}
/** Niveau « panne » configuré : utilisé lors d'une aggravation Dégradée → En panne d'un ticket existant. */
export const fsEscalationLevel = (cfg: FreshserviceChannelConfig) => normalizeFsCustomization(cfg).priorityMap.down;

// --- Aperçu ---

export type FsPreviewSample = "down" | "degraded" | "rule" | "test";

export function buildFreshservicePreview(sample: FsPreviewSample, cfg: FreshserviceChannelConfig, publicUrl: string) {
  const startedAt = new Date(Date.now() - 12 * 60_000).toISOString();
  const target =
    cfg.mode === "webhook"
      ? "POST <URL du webhook Workflow Automator>"
      : `POST https://${cfg.domain || "entreprise.freshservice.com"}/api/v2/tickets`;
  if (sample === "rule") {
    const n: RuleNotice = {
      connectionId: "exemple",
      connectionName: "APIM Production",
      event: "triggered",
      rule: { id: "exemple", name: "Taux d'erreur > 5 %", apiId: "commandes-api", severity: "degraded", metric: "error_rate", customMessage: null, runbookUrl: null } as unknown as WatchRuleDto,
      result: { triggered: true, value: 7.4, summary: "Taux d'erreur 7,4 % sur 5 min (seuil 5 %)", details: [] } as RuleEvalResult,
    };
    return { mode: cfg.mode, target, payload: cfg.mode === "webhook" ? fsRuleWebhook(n, cfg, publicUrl) : fsRuleTicket(n, cfg, publicUrl) };
  }
  const ev: NotifyEvent = {
    type: sample === "test" ? "test" : "opened",
    connectionId: "exemple",
    connectionName: "APIM Production",
    apiId: "commandes-api",
    health: sample === "degraded" ? "degraded" : "down",
    reason: sample === "degraded" ? "latency" : "errors",
    startedAt,
  };
  return { mode: cfg.mode, target, payload: cfg.mode === "webhook" ? fsIncidentWebhook(ev, cfg, publicUrl) : fsIncidentTicket(ev, cfg, publicUrl) };
}
