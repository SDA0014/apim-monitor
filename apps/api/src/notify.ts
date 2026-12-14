import { createHmac } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type {
  ChannelDeliveryTarget,
  ChannelDto,
  ChannelKind,
  ChannelRepo,
  FreshserviceChannelConfig,
  MinSeverity,
} from "./channels.js";
import { HttpError } from "./errors.js";
import type { IncidentHealth } from "./incidents.js";
import { CONNECTION_SCOPE } from "./incidents.js";
import { agoLabel, CHANGE_ICON, CHANGE_LABEL, formatDuration, reasonLabel } from "./labels.js";
import type { RuleEvalResult, WatchRuleDto } from "./rules.js";
import { isWithinSchedule } from "./schedule.js";
import { sendSmtpEmail, type EmailMessage } from "./smtp.js";
import { changeVars, customizeTeamsCard, incidentVars, ruleVars } from "./teamsCard.js";
import { fsEscalationLevel, fsIncidentTicket, fsIncidentWebhook, fsRuleTicket, fsRuleWebhook } from "./freshserviceCustom.js";
import {
  buildDiscordGroupPayload,
  buildEmailGroup,
  buildFreshserviceGroupTicket,
  buildSlackGroupPayload,
  groupTitle,
  planDelivery,
  teamsGroupCard,
  type IncidentGroup,
} from "./alertGroup.js";
import type { ChangeEvent } from "./types.js";

export type NotifyEvent = {
  type: "opened" | "escalated" | "resolved" | "test";
  connectionId: string;
  connectionName: string;
  apiId: string;
  health: IncidentHealth;
  reason: string | null;
  startedAt: string;
  resolvedAt?: string;
  recentChanges?: ChangeEvent[];
  runbookUrl?: string | null;
  customMessage?: string | null;
};

export type ChangeNotice = { connectionId: string; connectionName: string; change: ChangeEvent };

export type RuleNotice = {
  connectionId: string;
  connectionName: string;
  rule: WatchRuleDto;
  result: RuleEvalResult;
  event?: "triggered" | "resolved";
};

export interface Notifier {
  notify(event: NotifyEvent): Promise<void>;
  /** Événements d'un même passage du moteur : permet de regrouper les alertes simultanées. */
  notifyBatch?(events: NotifyEvent[]): Promise<void>;
  notifyChange(notice: ChangeNotice): Promise<void>;
  notifyRule?(notice: RuleNotice): Promise<void>;
}

export function describeChange(c: ChangeEvent, now = Date.now()): string {
  const where = c.apiId ? `${c.apiId} (${c.resource})` : c.slot ? `${c.resource} (${c.slot})` : c.resource;
  const failed = c.status === "failed" ? " — ÉCHEC" : "";
  return `${CHANGE_LABEL[c.kind] ?? c.kind} · ${where} · ${agoLabel(c.time, now)}${failed}`;
}

// --- Anti-SSRF & Validation Freshservice ---------------------------------------------------

export const DEFAULT_ALLOWED_HOSTS = ["webhook.office.com", "logic.azure.com", "api.powerplatform.com", "powerplatform.com"];
const SLACK_ALLOWED_HOSTS = ["hooks.slack.com", "hooks.gov-slack.com"];
const DISCORD_ALLOWED_HOSTS = ["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"];
export const PAGERDUTY_EVENTS_URL = "https://events.pagerduty.com/v2/enqueue";
export const FRESHSERVICE_DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.freshservice\.com$/i;

const FORBIDDEN_HEADERS = new Set(["host", "content-length", "content-type", "transfer-encoding", "connection"]);

export function assertValidFreshserviceDomain(raw: string): string {
  let clean = raw.trim().toLowerCase();
  if (clean.startsWith("https://")) clean = clean.slice(8);
  else if (clean.startsWith("http://")) throw new HttpError(400, "Le domaine Freshservice doit utiliser HTTPS");
  clean = clean.replace(/\/+$/, "");
  if (!clean || clean.includes("/") || !FRESHSERVICE_DOMAIN_RE.test(clean)) {
    throw new HttpError(400, "Domaine Freshservice invalide (attendu : entreprise.freshservice.com)");
  }
  return clean;
}

function isPrivateIpv4Octets(a: number, b: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0) return true; // 192.0.0.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a >= 224) return true; // Multicast + réservé + broadcast
  return false;
}

/** Vérifie si une adresse IP (IPv4, IPv6 ou IPv6-mappée IPv4) est privée, locale ou réservée. */
export function isPrivateIp(rawIp: string): boolean {
  const h = rawIp.replace(/^\[|\]$/g, "").split("%")[0]!.toLowerCase();
  const v = isIP(h);
  if (v === 4) {
    const [a, b] = h.split(".").map(Number) as [number, number];
    return isPrivateIpv4Octets(a, b);
  }
  if (v === 6) {
    if (h === "::1" || h === "::") return true;
    if (h.startsWith("::ffff:")) {
      const tail = h.slice(7);
      if (isIP(tail) === 4) {
        const [a, b] = tail.split(".").map(Number) as [number, number];
        return isPrivateIpv4Octets(a, b);
      }
      const hexParts = tail.split(":");
      if (hexParts.length === 2) {
        const hi = Number.parseInt(hexParts[0]!, 16);
        const lo = Number.parseInt(hexParts[1]!, 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          return isPrivateIpv4Octets((hi >> 8) & 0xff, hi & 0xff);
        }
      }
      return true;
    }
    const firstWord = Number.parseInt(h.split(":")[0] || "0", 16);
    if ((firstWord & 0xfe00) === 0xfc00) return true;
    if ((firstWord & 0xffc0) === 0xfe80) return true;
    if ((firstWord & 0xff00) === 0xff00) return true;
    if (h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80")) return true;
  }
  return false;
}

function isPrivateHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
  return isPrivateIp(h);
}

/** Résout le nom d'hôte en DNS et vérifie qu'aucune IP retournée n'est privée ou interne. */
export async function assertResolvedHostPublic(
  hostname: string,
  lookupImpl: (host: string, options: { all: true }) => Promise<{ address: string }[]> = lookup as never,
): Promise<void> {
  if (isPrivateHost(hostname)) {
    throw new HttpError(400, `Hôte privé ou local refusé (${hostname})`);
  }
  if (isIP(hostname.replace(/^\[|\]$/g, ""))) return;
  let records: { address: string }[];
  try {
    records = await lookupImpl(hostname, { all: true });
  } catch {
    throw new HttpError(400, `Impossible de résoudre l'hôte du webhook (${hostname})`);
  }
  if (!records.length || records.some((r) => isPrivateIp(r.address))) {
    throw new HttpError(400, "Adresse IP privée ou interne refusée pour ce webhook");
  }
}

export function assertAllowedWebhook(raw: string, allowedHosts: string[]): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, "URL de webhook invalide");
  }
  if (url.protocol !== "https:") throw new HttpError(400, "Le webhook doit utiliser HTTPS");
  if (url.username || url.password) throw new HttpError(400, "URL de webhook invalide");
  const host = url.hostname.toLowerCase();
  if (!allowedHosts.some((h) => host === h || host.endsWith("." + h))) {
    throw new HttpError(400, `Hôte non autorisé (${host}). Autorisés: ${allowedHosts.join(", ")}`);
  }
  return url;
}

export function assertAllowedChannelUrl(raw: string, kind: ChannelKind, allowedHosts: string[]): URL {
  if (kind === "teams") return assertAllowedWebhook(raw, allowedHosts);
  if (kind === "slack") return assertAllowedWebhook(raw, SLACK_ALLOWED_HOSTS);
  if (kind === "discord") {
    const url = assertAllowedWebhook(raw, DISCORD_ALLOWED_HOSTS);
    if (!url.pathname.startsWith("/api/webhooks/")) {
      throw new HttpError(400, "URL Discord attendue : https://discord.com/api/webhooks/...");
    }
    return url;
  }
  if (kind === "pagerduty") return new URL(PAGERDUTY_EVENTS_URL);

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, "URL de webhook invalide");
  }
  if (url.protocol !== "https:") throw new HttpError(400, "Le webhook doit utiliser HTTPS");
  if (url.username || url.password) throw new HttpError(400, "URL de webhook invalide");
  if (isPrivateHost(url.hostname)) {
    throw new HttpError(400, `Hôte privé ou local refusé (${url.hostname})`);
  }
  return url;
}

// --- Signature HMAC & helpers ---------------------------------------------------------------

export function signWebhookPayload(rawBody: string, secret: string, timestampSec = Math.floor(Date.now() / 1000)): {
  timestamp: string;
  signature: string;
} {
  const ts = String(timestampSec);
  const mac = createHmac("sha256", secret).update(`${ts}.${rawBody}`, "utf8").digest("hex");
  return { timestamp: ts, signature: `sha256=${mac}` };
}

const incidentUrl = (ev: NotifyEvent, publicUrl: string) =>
  ev.apiId === CONNECTION_SCOPE
    ? `${publicUrl}/admin`
    : `${publicUrl}/apis/${encodeURIComponent(ev.apiId)}?c=${encodeURIComponent(ev.connectionId)}`;

const frTime = (iso: string) => new Date(iso).toLocaleString("fr-FR", { timeZone: "Europe/Paris" });

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// --- Cartes Teams ---------------------------------------------------------------------------

export function buildTeamsCard(ev: NotifyEvent, publicUrl: string) {
  const isScope = ev.apiId === CONNECTION_SCOPE;
  const what = isScope ? `connexion « ${ev.connectionName} »` : ev.apiId;

  let title: string;
  let color: "Attention" | "Warning" | "Good" | "Accent";
  if (ev.type === "resolved") {
    title = isScope ? `✅ Connexion « ${ev.connectionName} » rétablie` : `✅ ${ev.apiId} est rétablie`;
    color = "Good";
  } else if (ev.type === "test") {
    title = "🔔 Test de notification APIM Monitor";
    color = "Accent";
  } else if (isScope) {
    title = `⚠️ Supervision aveugle : ${what} injoignable`;
    color = "Attention";
  } else if (ev.health === "down") {
    title = ev.type === "escalated" ? `🔴 ${ev.apiId} passe en panne` : `🔴 ${ev.apiId} est en panne`;
    color = "Attention";
  } else {
    title = `🟠 ${ev.apiId} est dégradée`;
    color = "Warning";
  }

  const facts = [
    { title: "Connexion", value: ev.connectionName },
    { title: "Cause", value: reasonLabel(ev.reason) },
    { title: "Début", value: frTime(ev.startedAt) },
  ];
  if (ev.type === "escalated") facts.push({ title: "Évolution", value: "dégradée → en panne" });
  if (ev.type === "resolved" && ev.resolvedAt) {
    facts.push({ title: "Durée", value: formatDuration(Date.parse(ev.resolvedAt) - Date.parse(ev.startedAt)) });
  }
  if (ev.customMessage && ev.type !== "resolved") {
    facts.push({ title: "Consigne", value: ev.customMessage });
  }
  if (ev.recentChanges?.length && ev.type !== "resolved") {
    facts.push({ title: "Changements récents (1 h)", value: ev.recentChanges.slice(0, 3).map((c) => describeChange(c)).join("\n") });
  }

  const actions: { type: string; title: string; url: string }[] = [
    { type: "Action.OpenUrl", title: "Ouvrir dans APIM Monitor", url: incidentUrl(ev, publicUrl) },
  ];
  if (ev.runbookUrl) {
    actions.push({ type: "Action.OpenUrl", title: "Ouvrir le Runbook", url: ev.runbookUrl });
  }

  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          msteams: { width: "Full" },
          body: [
            { type: "TextBlock", text: title, weight: "Bolder", size: "Medium", wrap: true, color },
            ...(ev.type === "test" ? [{ type: "TextBlock", text: "Si tu lis ceci, ce canal est bien configuré.", wrap: true }] : []),
            { type: "FactSet", facts },
          ],
          actions,
        },
      },
    ],
  };
}

export function buildChangeCard(n: ChangeNotice, publicUrl: string) {
  const c = n.change;
  const failed = c.status === "failed";
  const facts = [
    { title: "Connexion", value: n.connectionName },
    { title: c.resourceType === "apim" ? "APIM" : "Function App", value: c.slot ? `${c.resource} (slot ${c.slot})` : c.resource },
    ...(c.apiId ? [{ title: "API", value: c.apiId }] : []),
    { title: "Quand", value: frTime(c.time) },
    ...(c.actor ? [{ title: "Par", value: c.actor }] : []),
  ];
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          msteams: { width: "Full" },
          body: [
            {
              type: "TextBlock",
              text: `${CHANGE_ICON[c.kind] ?? "🔧"} ${failed ? "Échec : " : ""}${CHANGE_LABEL[c.kind] ?? c.kind}`,
              weight: "Bolder",
              size: "Medium",
              wrap: true,
              color: failed ? "Attention" : "Accent",
            },
            { type: "FactSet", facts },
          ],
          actions: [{ type: "Action.OpenUrl", title: "Voir les changements", url: `${publicUrl}/changes?c=${encodeURIComponent(n.connectionId)}` }],
        },
      },
    ],
  };
}

export function buildRuleCard(n: RuleNotice, publicUrl: string) {
  const { rule, result } = n;
  const resolved = n.event === "resolved";
  const color = resolved
    ? "Good"
    : rule.severity === "down"
      ? "Attention"
      : rule.severity === "degraded"
        ? "Warning"
        : "Accent";
  const icon = resolved ? "✅" : rule.severity === "down" ? "🔴" : rule.severity === "degraded" ? "🟠" : "ℹ️";
  const title = resolved ? `${icon} Règle rétablie : ${rule.name}` : `${icon} Règle déclenchée : ${rule.name}`;
  const facts = [
    { title: "Connexion", value: n.connectionName },
    { title: "Règle", value: rule.name },
    ...(rule.apiId ? [{ title: "API", value: rule.apiId }] : []),
    { title: "Mesure", value: result.summary },
    ...(rule.customMessage && !resolved ? [{ title: "Consigne", value: rule.customMessage }] : []),
    ...(result.details.length && !resolved ? [{ title: "Détails", value: result.details.slice(0, 3).join("\n") }] : []),
  ];
  const actions: { type: string; title: string; url: string }[] = [
    { type: "Action.OpenUrl", title: "Ouvrir les règles", url: `${publicUrl}/admin?tab=rules` },
  ];
  if (rule.runbookUrl) actions.push({ type: "Action.OpenUrl", title: "Ouvrir le Runbook", url: rule.runbookUrl });
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          msteams: { width: "Full" },
          body: [
            { type: "TextBlock", text: title, weight: "Bolder", size: "Medium", wrap: true, color },
            { type: "FactSet", facts },
          ],
          actions,
        },
      },
    ],
  };
}

// --- Payloads Slack (texte + attachments colorés) -------------------------------------------

export function buildSlackPayload(ev: NotifyEvent, publicUrl: string) {
  const isScope = ev.apiId === CONNECTION_SCOPE;
  const link = incidentUrl(ev, publicUrl);
  const prefix =
    ev.type === "resolved"
      ? "✅ Rétablie"
      : ev.type === "test"
        ? "🔔 Test APIM Monitor"
        : ev.health === "down"
          ? "🔴 En panne"
          : "🟠 Dégradée";
  const color = ev.type === "resolved" ? "#10b981" : ev.type === "test" ? "#0284c7" : ev.health === "down" ? "#dc2626" : "#f59e0b";
  const fields: { title: string; value: string; short?: boolean }[] = [
    { title: "Connexion", value: ev.connectionName, short: true },
    { title: "Cause", value: reasonLabel(ev.reason), short: true },
    { title: "Début", value: frTime(ev.startedAt), short: true },
  ];
  if (ev.type === "resolved" && ev.resolvedAt) {
    fields.push({ title: "Durée", value: formatDuration(Date.parse(ev.resolvedAt) - Date.parse(ev.startedAt)), short: true });
  }
  if (ev.customMessage && ev.type !== "resolved") {
    fields.push({ title: "Consigne", value: ev.customMessage, short: false });
  }
  if (ev.runbookUrl) {
    fields.push({ title: "Runbook", value: `<${ev.runbookUrl}|Consulter la procédure>`, short: false });
  }
  if (ev.recentChanges?.length && ev.type !== "resolved") {
    fields.push({ title: "Changements récents (1 h)", value: ev.recentChanges.slice(0, 3).map((c) => describeChange(c)).join("\n"), short: false });
  }
  return {
    text: `${prefix} · ${isScope ? ev.connectionName : ev.apiId} (${reasonLabel(ev.reason)}) — <${link}|Ouvrir>`,
    attachments: [{ color, fields, footer: "APIM Monitor", ts: Math.floor(Date.now() / 1000) }],
  };
}

export function buildSlackChangePayload(n: ChangeNotice, publicUrl: string) {
  const c = n.change;
  const color = c.status === "failed" ? "#dc2626" : "#0284c7";
  return {
    text: `${CHANGE_ICON[c.kind] ?? "🔧"} ${CHANGE_LABEL[c.kind] ?? c.kind} · ${c.resource}${c.apiId ? ` (${c.apiId})` : ""} [${c.status}] — <${publicUrl}/changes|Voir>`,
    attachments: [
      {
        color,
        fields: [
          { title: "Connexion", value: n.connectionName, short: true },
          { title: "Ressource", value: c.slot ? `${c.resource} (slot ${c.slot})` : c.resource, short: true },
          ...(c.apiId ? [{ title: "API", value: c.apiId, short: true }] : []),
        ],
        footer: "APIM Monitor",
        ts: Math.floor(Date.now() / 1000),
      },
    ],
  };
}

export function buildSlackRulePayload(n: RuleNotice, publicUrl: string) {
  const resolved = n.event === "resolved";
  const color = resolved ? "#10b981" : n.rule.severity === "down" ? "#dc2626" : n.rule.severity === "degraded" ? "#f59e0b" : "#0284c7";
  const prefix = resolved ? "✅ Règle rétablie" : "⚡ Règle déclenchée";
  return {
    text: `${prefix} *${n.rule.name}* (${n.connectionName}) : ${n.result.summary} — <${publicUrl}/admin?tab=rules|Voir>`,
    attachments: [
      {
        color,
        fields: [
          { title: "Connexion", value: n.connectionName, short: true },
          ...(n.rule.apiId ? [{ title: "API", value: n.rule.apiId, short: true }] : []),
          ...(n.rule.customMessage && !resolved ? [{ title: "Consigne", value: n.rule.customMessage, short: false }] : []),
          ...(n.rule.runbookUrl ? [{ title: "Runbook", value: `<${n.rule.runbookUrl}|Consulter la procédure>`, short: false }] : []),
          ...(n.result.details.length && !resolved ? [{ title: "Détails", value: n.result.details.slice(0, 3).join("\n"), short: false }] : []),
        ],
        footer: "APIM Monitor",
        ts: Math.floor(Date.now() / 1000),
      },
    ],
  };
}

// --- Payloads Discord (Embeds) --------------------------------------------------------------

export function buildDiscordPayload(ev: NotifyEvent, publicUrl: string) {
  const isScope = ev.apiId === CONNECTION_SCOPE;
  const title =
    ev.type === "resolved"
      ? isScope
        ? `✅ Connexion « ${ev.connectionName} » rétablie`
        : `✅ ${ev.apiId} est rétablie`
      : ev.type === "test"
        ? "🔔 Test de notification APIM Monitor"
        : isScope
          ? `⚠️ Supervision aveugle : ${ev.connectionName} injoignable`
          : ev.health === "down"
            ? ev.type === "escalated"
              ? `🔴 ${ev.apiId} passe en panne`
              : `🔴 ${ev.apiId} est en panne`
            : `🟠 ${ev.apiId} est dégradée`;
  const color = ev.type === "resolved" ? 0x10b981 : ev.type === "test" ? 0x0284c7 : ev.health === "down" ? 0xdc2626 : 0xf59e0b;
  const fields = [
    { name: "Connexion", value: ev.connectionName, inline: true },
    { name: "Cause", value: reasonLabel(ev.reason), inline: true },
    { name: "Début", value: frTime(ev.startedAt), inline: true },
  ];
  if (ev.type === "resolved" && ev.resolvedAt) {
    fields.push({ name: "Durée", value: formatDuration(Date.parse(ev.resolvedAt) - Date.parse(ev.startedAt)), inline: true });
  }
  if (ev.customMessage && ev.type !== "resolved") {
    fields.push({ name: "Consigne", value: ev.customMessage, inline: false });
  }
  if (ev.runbookUrl) {
    fields.push({ name: "Runbook", value: `[Ouvrir la procédure](${ev.runbookUrl})`, inline: false });
  }
  if (ev.recentChanges?.length && ev.type !== "resolved") {
    fields.push({ name: "Changements récents (1 h)", value: ev.recentChanges.slice(0, 3).map((c) => describeChange(c)).join("\n"), inline: false });
  }
  return {
    embeds: [
      {
        title,
        description: ev.type === "test" ? "Si tu lis ceci, ce canal Discord est bien configuré." : undefined,
        url: incidentUrl(ev, publicUrl),
        color,
        fields,
        timestamp: new Date().toISOString(),
        footer: { text: "APIM Monitor" },
      },
    ],
  };
}

export function buildDiscordChangePayload(n: ChangeNotice, publicUrl: string) {
  const c = n.change;
  const failed = c.status === "failed";
  const fields = [
    { name: "Connexion", value: n.connectionName, inline: true },
    { name: c.resourceType === "apim" ? "APIM" : "Function App", value: c.slot ? `${c.resource} (slot ${c.slot})` : c.resource, inline: true },
    ...(c.apiId ? [{ name: "API", value: c.apiId, inline: true }] : []),
  ];
  return {
    embeds: [
      {
        title: `${CHANGE_ICON[c.kind] ?? "🔧"} ${failed ? "Échec : " : ""}${CHANGE_LABEL[c.kind] ?? c.kind}`,
        url: `${publicUrl}/changes?c=${encodeURIComponent(n.connectionId)}`,
        color: failed ? 0xdc2626 : 0x0284c7,
        fields,
        timestamp: c.time,
        footer: { text: "APIM Monitor" },
      },
    ],
  };
}

export function buildDiscordRulePayload(n: RuleNotice, publicUrl: string) {
  const resolved = n.event === "resolved";
  const color = resolved ? 0x10b981 : n.rule.severity === "down" ? 0xdc2626 : n.rule.severity === "degraded" ? 0xf59e0b : 0x0284c7;
  const icon = resolved ? "✅" : n.rule.severity === "down" ? "🔴" : n.rule.severity === "degraded" ? "🟠" : "ℹ️";
  const fields = [
    { name: "Connexion", value: n.connectionName, inline: true },
    ...(n.rule.apiId ? [{ name: "API", value: n.rule.apiId, inline: true }] : []),
    { name: "Mesure", value: n.result.summary, inline: false },
    ...(n.rule.customMessage && !resolved ? [{ name: "Consigne", value: n.rule.customMessage, inline: false }] : []),
    ...(n.rule.runbookUrl ? [{ name: "Runbook", value: `[Ouvrir la procédure](${n.rule.runbookUrl})`, inline: false }] : []),
    ...(n.result.details.length && !resolved ? [{ name: "Détails", value: n.result.details.slice(0, 3).join("\n"), inline: false }] : []),
  ];
  return {
    embeds: [
      {
        title: `${icon} ${resolved ? "Règle rétablie" : "Règle déclenchée"} : ${n.rule.name}`,
        url: `${publicUrl}/admin?tab=rules`,
        color,
        fields,
        timestamp: new Date().toISOString(),
        footer: { text: "APIM Monitor" },
      },
    ],
  };
}

// --- Payloads PagerDuty (Events API v2) -----------------------------------------------------

export function buildPagerDutyPayload(ev: NotifyEvent, routingKey: string, publicUrl: string) {
  const isScope = ev.apiId === CONNECTION_SCOPE;
  const dedupKey = ev.type === "test" ? "apim-monitor-test" : `apim-monitor:${ev.connectionId}:${ev.apiId}`;
  const eventAction = ev.type === "resolved" ? "resolve" : "trigger";
  const summary =
    ev.type === "test"
      ? "Test de notification APIM Monitor"
      : ev.type === "resolved"
        ? `[Rétablie] ${isScope ? ev.connectionName : ev.apiId} (${ev.connectionName})`
        : `[${ev.health === "down" ? "En panne" : "Dégradée"}] ${isScope ? ev.connectionName : ev.apiId} — ${reasonLabel(ev.reason)}`;

  const links: { href: string; text: string }[] = [
    { href: incidentUrl(ev, publicUrl), text: "Ouvrir dans APIM Monitor" },
  ];
  if (ev.runbookUrl) links.push({ href: ev.runbookUrl, text: "Runbook" });

  return {
    routing_key: routingKey,
    event_action: eventAction,
    dedup_key: dedupKey,
    payload: {
      summary: summary.slice(0, 1024),
      source: ev.connectionName,
      severity: ev.type === "test" ? "info" : ev.health === "down" ? "critical" : "warning",
      timestamp: ev.resolvedAt ?? ev.startedAt,
      component: isScope ? "apim-connection" : ev.apiId,
      group: ev.connectionName,
      class: ev.reason ?? "health",
      custom_details: {
        connectionId: ev.connectionId,
        apiId: isScope ? null : ev.apiId,
        reason: reasonLabel(ev.reason),
        startedAt: ev.startedAt,
        resolvedAt: ev.resolvedAt ?? null,
        customMessage: ev.customMessage ?? null,
        runbookUrl: ev.runbookUrl ?? null,
        recentChanges: (ev.recentChanges ?? []).slice(0, 3).map((c) => describeChange(c)),
      },
    },
    links,
  };
}

export function buildPagerDutyRulePayload(n: RuleNotice, routingKey: string, publicUrl: string) {
  const resolved = n.event === "resolved";
  const links: { href: string; text: string }[] = [
    { href: `${publicUrl}/admin?tab=rules`, text: "Ouvrir les règles dans APIM Monitor" },
  ];
  if (n.rule.runbookUrl) links.push({ href: n.rule.runbookUrl, text: "Runbook" });

  return {
    routing_key: routingKey,
    event_action: resolved ? "resolve" : "trigger",
    dedup_key: `apim-monitor:rule:${n.connectionId}:${n.rule.id}`,
    payload: {
      summary: `${resolved ? "[Rétablie]" : "[Règle]"} ${n.rule.name} (${n.connectionName}) : ${n.result.summary}`.slice(0, 1024),
      source: n.connectionName,
      severity: n.rule.severity === "down" ? "critical" : n.rule.severity === "degraded" ? "warning" : "info",
      timestamp: new Date().toISOString(),
      component: n.rule.apiId ?? "apim-connection",
      group: n.connectionName,
      class: n.rule.metric,
      custom_details: {
        ruleId: n.rule.id,
        value: n.result.value,
        summary: n.result.summary,
        customMessage: n.rule.customMessage ?? null,
        runbookUrl: n.rule.runbookUrl ?? null,
        details: n.result.details.slice(0, 5),
      },
    },
    links,
  };
}

// --- Payloads Freshservice (Tickets API v2 & Webhook Workflow Automator) --------------------

export function buildFreshserviceTicketPayload(
  ev: NotifyEvent,
  cfg: FreshserviceChannelConfig,
  publicUrl: string,
) {
  const isScope = ev.apiId === CONNECTION_SCOPE;
  const what = isScope ? ev.connectionName : ev.apiId;
  const link = incidentUrl(ev, publicUrl);
  const isTest = ev.type === "test";
  const isDown = ev.health === "down";

  const subject = isTest
    ? "[APIM Monitor] Test d'intégration Freshservice"
    : `[APIM Monitor] [${isDown ? "PANNE" : "DÉGRADÉ"}] ${what} — ${reasonLabel(ev.reason)}`;

  const descParts = [
    `<p><strong>${escapeHtml(subject)}</strong></p>`,
    `<ul>`,
    `<li><strong>Connexion :</strong> ${escapeHtml(ev.connectionName)}</li>`,
    `<li><strong>API / Cible :</strong> ${escapeHtml(what)}</li>`,
    `<li><strong>Cause :</strong> ${escapeHtml(reasonLabel(ev.reason))}</li>`,
    `<li><strong>Début :</strong> ${escapeHtml(frTime(ev.startedAt))}</li>`,
    ...(ev.customMessage ? [`<li><strong>Consigne :</strong> ${escapeHtml(ev.customMessage)}</li>`] : []),
    ...(ev.runbookUrl ? [`<li><strong>Runbook :</strong> <a href="${escapeHtml(ev.runbookUrl)}">${escapeHtml(ev.runbookUrl)}</a></li>`] : []),
    `<li><strong>Lien APIM Monitor :</strong> <a href="${escapeHtml(link)}">${escapeHtml(link)}</a></li>`,
    `</ul>`,
  ];
  if (ev.recentChanges?.length) {
    descParts.push(`<p><strong>Changements récents (1 h) :</strong></p><ul>${ev.recentChanges.slice(0, 3).map((c) => `<li>${escapeHtml(describeChange(c))}</li>`).join("")}</ul>`);
  }

  return {
    email: cfg.requesterEmail ?? "apim-monitor@localhost",
    subject: subject.slice(0, 250),
    description: descParts.join(""),
    status: 2, // Open
    priority: isTest ? 1 : isDown ? 4 : 3, // 4 Urgent, 3 High, 1 Low
    urgency: isTest ? 1 : isDown ? 3 : 2,
    impact: isTest ? 1 : isDown ? 3 : 2,
    source: 2, // Portal / API
    ...(cfg.groupId ? { group_id: cfg.groupId } : {}),
    tags: Array.from(new Set(["apim-monitor", ...cfg.tags, ...(isScope ? [] : [ev.apiId])])).slice(0, 10),
  };
}

export function buildFreshserviceRuleTicketPayload(
  n: RuleNotice,
  cfg: FreshserviceChannelConfig,
  publicUrl: string,
) {
  const link = `${publicUrl}/admin?tab=rules`;
  const isDown = n.rule.severity === "down";
  const isInfo = n.rule.severity === "info";
  const subject = `[APIM Monitor] [Règle] ${n.rule.name} (${n.connectionName})`;
  const descParts = [
    `<p><strong>${escapeHtml(n.rule.name)}</strong></p>`,
    `<ul>`,
    `<li><strong>Connexion :</strong> ${escapeHtml(n.connectionName)}</li>`,
    ...(n.rule.apiId ? [`<li><strong>API :</strong> ${escapeHtml(n.rule.apiId)}</li>`] : []),
    `<li><strong>Mesure :</strong> ${escapeHtml(n.result.summary)}</li>`,
    ...(n.rule.customMessage ? [`<li><strong>Consigne :</strong> ${escapeHtml(n.rule.customMessage)}</li>`] : []),
    ...(n.rule.runbookUrl ? [`<li><strong>Runbook :</strong> <a href="${escapeHtml(n.rule.runbookUrl)}">${escapeHtml(n.rule.runbookUrl)}</a></li>`] : []),
    `<li><strong>Lien APIM Monitor :</strong> <a href="${escapeHtml(link)}">${escapeHtml(link)}</a></li>`,
    `</ul>`,
  ];
  if (n.result.details.length) {
    descParts.push(`<pre>${escapeHtml(n.result.details.slice(0, 5).join("\n"))}</pre>`);
  }

  return {
    email: cfg.requesterEmail ?? "apim-monitor@localhost",
    subject: subject.slice(0, 250),
    description: descParts.join(""),
    status: 2,
    priority: isDown ? 4 : isInfo ? 2 : 3,
    urgency: isDown ? 3 : isInfo ? 1 : 2,
    impact: isDown ? 3 : isInfo ? 1 : 2,
    source: 2,
    ...(cfg.groupId ? { group_id: cfg.groupId } : {}),
    tags: Array.from(new Set(["apim-monitor", "rule", ...cfg.tags, ...(n.rule.apiId ? [n.rule.apiId] : [])])).slice(0, 10),
  };
}

/** Payload JSON plat facile à mapper dans le Workflow Automator Freshservice (Trigger Webhook). */
export function buildFreshserviceWebhookPayload(ev: NotifyEvent, publicUrl: string) {
  const isScope = ev.apiId === CONNECTION_SCOPE;
  const link = incidentUrl(ev, publicUrl);
  return {
    source: "apim-monitor",
    event_kind: "incident",
    event_type: ev.type,
    dedup_key: `apim-monitor:${ev.connectionId}:${ev.apiId}`,
    subject:
      ev.type === "resolved"
        ? `[APIM Monitor] Rétablie : ${isScope ? ev.connectionName : ev.apiId}`
        : `[APIM Monitor] ${ev.health === "down" ? "PANNE" : "DÉGRADÉ"} : ${isScope ? ev.connectionName : ev.apiId}`,
    connection_id: ev.connectionId,
    connection_name: ev.connectionName,
    api_id: isScope ? null : ev.apiId,
    health: ev.health,
    priority_num: ev.health === "down" ? 4 : 3,
    reason: reasonLabel(ev.reason),
    started_at: ev.startedAt,
    resolved_at: ev.resolvedAt ?? null,
    custom_message: ev.customMessage ?? null,
    runbook_url: ev.runbookUrl ?? null,
    url: link,
  };
}

export function buildFreshserviceRuleWebhookPayload(n: RuleNotice, publicUrl: string) {
  const event = n.event ?? "triggered";
  return {
    source: "apim-monitor",
    event_kind: "rule",
    event_type: event,
    dedup_key: `apim-monitor:rule:${n.connectionId}:${n.rule.id}`,
    subject: `[APIM Monitor] ${event === "resolved" ? "Règle rétablie" : "Règle déclenchée"} : ${n.rule.name}`,
    connection_id: n.connectionId,
    connection_name: n.connectionName,
    api_id: n.rule.apiId,
    rule_id: n.rule.id,
    rule_name: n.rule.name,
    severity: n.rule.severity,
    priority_num: n.rule.severity === "down" ? 4 : n.rule.severity === "degraded" ? 3 : 2,
    value: n.result.value,
    summary: n.result.summary,
    custom_message: n.rule.customMessage ?? null,
    runbook_url: n.rule.runbookUrl ?? null,
    url: `${publicUrl}/admin?tab=rules`,
  };
}

// --- Payloads E-mail (HTML + Texte) ---------------------------------------------------------

export function renderEmailHtml(opts: {
  badgeText: string;
  badgeColor: string;
  title: string;
  subtitle?: string;
  facts: [string, string][];
  details?: string[];
  linkUrl: string;
  linkLabel: string;
  runbookUrl?: string | null;
}): string {
  const rows = opts.facts
    .map(
      ([k, v]) =>
        `<tr><td style="padding:6px 12px 6px 0;color:#64748b;font-size:13px;white-space:nowrap;vertical-align:top;">${escapeHtml(k)}</td><td style="padding:6px 0;color:#0f172a;font-size:13px;font-weight:600;">${escapeHtml(v)}</td></tr>`,
    )
    .join("");
  const detailBlock = opts.details?.length
    ? `<div style="margin-top:14px;padding:10px 12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;font-family:monospace;font-size:12px;color:#334155;">${opts.details.map((d) => `<div>• ${escapeHtml(d)}</div>`).join("")}</div>`
    : "";
  const runbookBtn = opts.runbookUrl
    ? ` <a href="${escapeHtml(opts.runbookUrl)}" style="display:inline-block;padding:10px 16px;margin-left:8px;background:#ffffff;color:#0f172a;border:1px solid #cbd5e1;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600;">Ouvrir le Runbook</a>`
    : "";
  return `<!DOCTYPE html><html lang="fr"><body style="margin:0;padding:24px;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div style="max-width:580px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
    <div style="padding:18px 22px;background:${opts.badgeColor};color:#ffffff;">
      <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;opacity:0.9;">APIM Monitor · ${escapeHtml(opts.badgeText)}</div>
      <div style="margin-top:4px;font-size:18px;font-weight:700;">${escapeHtml(opts.title)}</div>
      ${opts.subtitle ? `<div style="margin-top:4px;font-size:13px;opacity:0.92;">${escapeHtml(opts.subtitle)}</div>` : ""}
    </div>
    <div style="padding:20px 22px;">
      <table style="width:100%;border-collapse:collapse;">${rows}</table>
      ${detailBlock}
      <div style="margin-top:20px;">
        <a href="${escapeHtml(opts.linkUrl)}" style="display:inline-block;padding:10px 16px;background:#0284c7;color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600;">${escapeHtml(opts.linkLabel)}</a>${runbookBtn}
      </div>
    </div>
  </div>
</body></html>`;
}

export function buildEmailIncident(ev: NotifyEvent, publicUrl: string): EmailMessage {
  const isScope = ev.apiId === CONNECTION_SCOPE;
  const what = isScope ? ev.connectionName : ev.apiId;
  const link = incidentUrl(ev, publicUrl);
  const isResolved = ev.type === "resolved";
  const isTest = ev.type === "test";

  const statusText = isTest ? "Test" : isResolved ? "Rétablie" : ev.health === "down" ? "En panne" : "Dégradée";
  const color = isTest ? "#0284c7" : isResolved ? "#059669" : ev.health === "down" ? "#dc2626" : "#d97706";
  const subject = isTest
    ? "[APIM Monitor] Test de notification e-mail"
    : `[APIM Monitor] ${statusText} · ${what} (${ev.connectionName})`;
  const title = isTest
    ? "Test de configuration SMTP réussi"
    : isResolved
      ? `${what} est rétablie`
      : ev.type === "escalated"
        ? `${what} passe en panne`
        : `${what} : ${statusText.toLowerCase()}`;

  const facts: [string, string][] = [
    ["Connexion", ev.connectionName],
    ["Cible", isScope ? "Source de données" : ev.apiId],
    ["Cause", reasonLabel(ev.reason)],
    ["Début", frTime(ev.startedAt)],
  ];
  if (isResolved && ev.resolvedAt) {
    facts.push(["Durée", formatDuration(Date.parse(ev.resolvedAt) - Date.parse(ev.startedAt))]);
  }
  if (ev.customMessage && !isResolved) {
    facts.push(["Consigne", ev.customMessage]);
  }
  const details = ev.type !== "resolved" && ev.recentChanges?.length ? ev.recentChanges.slice(0, 3).map((c) => describeChange(c)) : undefined;

  const text = [
    title,
    ...facts.map(([k, v]) => `${k} : ${v}`),
    ...(ev.runbookUrl ? [`Runbook : ${ev.runbookUrl}`] : []),
    ...(details ? ["Changements récents (1 h) :", ...details.map((d) => `- ${d}`)] : []),
    `Lien : ${link}`,
  ].join("\n");

  const html = renderEmailHtml({
    badgeText: statusText,
    badgeColor: color,
    title,
    facts,
    details,
    linkUrl: link,
    linkLabel: "Ouvrir dans APIM Monitor",
    runbookUrl: ev.runbookUrl,
  });
  return { subject, text, html };
}

export function buildEmailChange(n: ChangeNotice, publicUrl: string): EmailMessage {
  const c = n.change;
  const failed = c.status === "failed";
  const label = `${failed ? "Échec : " : ""}${CHANGE_LABEL[c.kind] ?? c.kind}`;
  const link = `${publicUrl}/changes?c=${encodeURIComponent(n.connectionId)}`;
  const facts: [string, string][] = [
    ["Connexion", n.connectionName],
    [c.resourceType === "apim" ? "APIM" : "Function App", c.slot ? `${c.resource} (slot ${c.slot})` : c.resource],
    ...(c.apiId ? [["API", c.apiId] as [string, string]] : []),
    ["Quand", frTime(c.time)],
    ...(c.actor ? [["Par", c.actor] as [string, string]] : []),
  ];
  return {
    subject: `[APIM Monitor] Changement · ${label} (${c.resource})`,
    text: [`${label} (${n.connectionName})`, ...facts.map(([k, v]) => `${k} : ${v}`), `Lien : ${link}`].join("\n"),
    html: renderEmailHtml({
      badgeText: "Changement Azure",
      badgeColor: failed ? "#dc2626" : "#0284c7",
      title: label,
      facts,
      linkUrl: link,
      linkLabel: "Voir les changements",
    }),
  };
}

export function buildEmailRule(n: RuleNotice, publicUrl: string): EmailMessage {
  const resolved = n.event === "resolved";
  const link = `${publicUrl}/admin?tab=rules`;
  const badgeText = resolved ? "Règle rétablie" : `Règle (${n.rule.severity})`;
  const color = resolved ? "#059669" : n.rule.severity === "down" ? "#dc2626" : n.rule.severity === "degraded" ? "#d97706" : "#0284c7";
  const title = `${resolved ? "Règle rétablie" : "Règle déclenchée"} : ${n.rule.name}`;
  const facts: [string, string][] = [
    ["Connexion", n.connectionName],
    ...(n.rule.apiId ? [["API", n.rule.apiId] as [string, string]] : []),
    ["Mesure", n.result.summary],
    ...(n.rule.customMessage && !resolved ? [["Consigne", n.rule.customMessage] as [string, string]] : []),
  ];
  const details = !resolved ? n.result.details.slice(0, 5) : undefined;
  return {
    subject: `[APIM Monitor] ${title} (${n.connectionName})`,
    text: [
      title,
      ...facts.map(([k, v]) => `${k} : ${v}`),
      ...(n.rule.runbookUrl ? [`Runbook : ${n.rule.runbookUrl}`] : []),
      ...(details ?? []),
      `Lien : ${link}`,
    ].join("\n"),
    html: renderEmailHtml({
      badgeText,
      badgeColor: color,
      title,
      facts,
      details,
      linkUrl: link,
      linkLabel: "Ouvrir les règles",
      runbookUrl: n.rule.runbookUrl,
    }),
  };
}

// --- Payloads Webhook générique -------------------------------------------------------------

export function buildWebhookPayload(ev: NotifyEvent, publicUrl: string) {
  const isScope = ev.apiId === CONNECTION_SCOPE;
  return {
    source: "apim-monitor",
    kind: "incident",
    event: ev.type,
    connectionId: ev.connectionId,
    connectionName: ev.connectionName,
    apiId: isScope ? null : ev.apiId,
    health: ev.health,
    reason: ev.reason,
    startedAt: ev.startedAt,
    resolvedAt: ev.resolvedAt ?? null,
    customMessage: ev.customMessage ?? null,
    runbookUrl: ev.runbookUrl ?? null,
    recentChanges: ev.recentChanges ?? [],
    url: incidentUrl(ev, publicUrl),
  };
}

function buildWebhookChangePayload(n: ChangeNotice, publicUrl: string) {
  return { source: "apim-monitor", kind: "change", connectionId: n.connectionId, connectionName: n.connectionName, change: n.change, url: `${publicUrl}/changes` };
}

function buildWebhookRulePayload(n: RuleNotice, publicUrl: string) {
  return {
    source: "apim-monitor",
    kind: "rule",
    event: n.event ?? "triggered",
    connectionId: n.connectionId,
    connectionName: n.connectionName,
    rule: n.rule,
    result: n.result,
    customMessage: n.rule.customMessage ?? null,
    runbookUrl: n.rule.runbookUrl ?? null,
    url: `${publicUrl}/admin?tab=rules`,
  };
}

// --- Envoi HTTP & Webhook -------------------------------------------------------------------

type FetchLike = typeof fetch;

export type SendWebhookOptions = {
  eventHeader?: string;
  authHeaderName?: string | null;
  authHeaderValue?: string | null;
  hmacSecret?: string | null;
  customHeaders?: Record<string, string>;
  method?: "POST" | "PUT";
};

export async function sendTeams(url: string, body: unknown, allowedHosts: string[], fetchImpl: FetchLike = fetch) {
  return sendWebhook("teams", url, body, allowedHosts, fetchImpl);
}

export async function sendWebhook(
  kind: ChannelKind,
  url: string,
  body: unknown,
  allowedHosts: string[],
  fetchImpl: FetchLike = fetch,
  lookupImpl?: (host: string, options: { all: true }) => Promise<{ address: string }[]>,
  opts: SendWebhookOptions = {},
) {
  const effectiveKind = kind === "freshservice" ? "webhook" : kind;
  const target = assertAllowedChannelUrl(url, effectiveKind, allowedHosts);
  if (effectiveKind === "webhook" && (lookupImpl || fetchImpl === fetch)) {
    await assertResolvedHostPublic(target.hostname, lookupImpl);
  }
  const rawBody = JSON.stringify(body);
  const headers: Record<string, string> = { "content-type": "application/json" };

  if (effectiveKind === "webhook") {
    if (opts.customHeaders) {
      for (const [k, v] of Object.entries(opts.customHeaders)) {
        if (!FORBIDDEN_HEADERS.has(k.toLowerCase())) {
          headers[k] = v;
        }
      }
    }
    if (opts.authHeaderValue) {
      const name = opts.authHeaderName?.trim() || "Authorization";
      if (!FORBIDDEN_HEADERS.has(name.toLowerCase())) {
        headers[name] = opts.authHeaderValue;
      }
    }
    if (opts.eventHeader) {
      headers["X-APIM-Monitor-Event"] = opts.eventHeader;
    }
    if (opts.hmacSecret) {
      const sig = signWebhookPayload(rawBody, opts.hmacSecret);
      headers["X-APIM-Monitor-Timestamp"] = sig.timestamp;
      headers["X-APIM-Monitor-Signature"] = sig.signature;
    }
  }

  const res = await fetchImpl(target, {
    method: opts.method ?? "POST",
    headers,
    body: rawBody,
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Webhook a répondu ${res.status}`);
  return res;
}

const severityRank: Record<MinSeverity, number> = { degraded: 0, down: 1 };
const matches = (min: MinSeverity, health: IncidentHealth) => severityRank[health] >= severityRank[min];
const matchesConnection = (ch: ChannelDto, connectionId: string) =>
  !ch.connectionFilter.length || ch.connectionFilter.includes(connectionId);
const matchesApiFilter = (ch: ChannelDto, apiId: string | null) =>
  !ch.apiFilter.length || !apiId || apiId === CONNECTION_SCOPE || ch.apiFilter.includes(apiId);

export type TeamsNotifierOptions = {
  publicUrl: string;
  allowedHosts: string[];
  fetchImpl?: FetchLike;
  sendEmailImpl?: typeof sendSmtpEmail;
  retryDelaysMs?: number[];
};

export class TeamsNotifier implements Notifier {
  constructor(
    private channels: ChannelRepo,
    private opts: TeamsNotifierOptions,
    private log: { warn: (o: object, m: string) => void } = { warn: () => {} },
  ) {}

  async notify(ev: NotifyEvent): Promise<void> {
    await this.notifyBatch([ev]);
  }

  // Pour chaque canal : on garde les événements qu'il accepte, puis on regroupe ceux qui dépassent
  // son seuil (un seul message), le reste part en messages individuels comme avant.
  async notifyBatch(events: NotifyEvent[]): Promise<void> {
    if (!events.length) return;
    const now = new Date();
    const accepts = (channel: ChannelDto, ev: NotifyEvent) => {
      if (!channel.notifyIncidents) return false;
      if (ev.type === "resolved" && !channel.notifyRecovery) return false;
      if (!matches(channel.minSeverity, ev.health)) return false;
      if (!matchesConnection(channel, ev.connectionId)) return false;
      if (!matchesApiFilter(channel, ev.apiId)) return false;
      if (ev.type !== "resolved" && !isWithinSchedule(channel.schedule, now, ev.health)) return false;
      return true;
    };

    await Promise.all(
      this.channels.listEnabled().map(async (target) => {
        const accepted = events.filter((ev) => accepts(target.channel, ev));
        if (!accepted.length) return;
        const { groups, singles } = planDelivery(target.channel, accepted);
        // Séquentiel par canal : l'ordre des messages reste lisible et on ne mitraille pas le webhook.
        for (const g of groups) await this.deliverGroup(target, g);
        for (const ev of singles) {
          await this.deliverIncident(target, ev, true, `Incident ${ev.type} · ${ev.apiId === CONNECTION_SCOPE ? ev.connectionName : ev.apiId}`);
        }
      }),
    );
  }

  private async deliverGroup(target: ChannelDeliveryTarget, g: IncidentGroup) {
    const { channel } = target;
    const summary = `Groupe : ${groupTitle(g).text} (${g.events.map((e) => e.apiId).slice(0, 5).join(", ")}${g.events.length > 5 ? "…" : ""})`;
    const log = (ok: boolean, errorMessage?: string) =>
      this.channels.recordLog({
        channelId: channel.id,
        channelName: channel.name,
        channelKind: channel.kind,
        eventType: g.kind === "recovery" ? "incident.group.resolved" : "incident.group.opened",
        connectionId: g.connectionId,
        apiId: null,
        severity: g.events.some((e) => e.health === "down") ? "down" : "degraded",
        summary,
        ok,
        ...(errorMessage ? { errorMessage } : {}),
      });
    try {
      await this.dispatchGroup(target, g);
      this.channels.recordStatus(channel.id, true, "Envoyé (groupé)");
      log(true);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.log.warn({ channelId: channel.id, err: msg }, "Notification groupée en échec");
      this.channels.recordStatus(channel.id, false, msg);
      log(false, msg);
    }
  }

  private async dispatchGroup(target: ChannelDeliveryTarget, g: IncidentGroup) {
    const { channel, url, secrets } = target;
    const publicUrl = this.opts.publicUrl;
    if (channel.kind === "email") {
      await this.sendEmail(channel, secrets, buildEmailGroup(g, publicUrl));
      return;
    }
    if (channel.kind === "freshservice") {
      await this.dispatchFreshserviceGroup(target, g);
      return;
    }
    if (!url) throw new HttpError(400, "URL manquante");
    const body =
      channel.kind === "slack"
        ? buildSlackGroupPayload(g, publicUrl)
        : channel.kind === "discord"
          ? buildDiscordGroupPayload(g, publicUrl)
          : teamsGroupCard(g, channel, publicUrl);
    await this.sendWithRetry(channel.kind, url, body, true);
  }

  // Un seul ticket pour le groupe ; chaque incident y est rattaché pour les notes et la résolution.
  private async dispatchFreshserviceGroup(target: ChannelDeliveryTarget, g: IncidentGroup) {
    const { channel, secrets } = target;
    const cfg = channel.freshserviceConfig;
    if (!cfg) throw new HttpError(400, "Configuration Freshservice absente");
    const apiKey = secrets.freshserviceApiKey;
    if (!apiKey) throw new HttpError(400, "Clé API Freshservice absente");
    const base = `https://${assertValidFreshserviceDomain(cfg.domain)}/api/v2/tickets`;
    const res = await this.sendWithRetry("webhook", base, buildFreshserviceGroupTicket(g, cfg, this.opts.publicUrl), true, {
      authHeaderName: "Authorization",
      authHeaderValue: this.freshserviceAuthHeader(apiKey),
    });
    try {
      const data = (await res.json()) as { ticket?: { id?: number | string } };
      if (data?.ticket?.id !== undefined) {
        for (const ev of g.events) this.channels.setExternalRef(channel.id, `incident:${ev.connectionId}:${ev.apiId}`, String(data.ticket.id));
      }
    } catch {
      // Réponse sans JSON exploitable : le ticket existe mais ne sera pas résolu automatiquement.
    }
  }

  async notifyChange(n: ChangeNotice): Promise<void> {
    const now = new Date();
    const targets = this.channels
      .listEnabled()
      .filter(
        ({ channel }) =>
          channel.kind !== "pagerduty" &&
          channel.kind !== "freshservice" &&
          channel.notifyChanges &&
          matchesConnection(channel, n.connectionId) &&
          matchesApiFilter(channel, n.change.apiId) &&
          isWithinSchedule(channel.schedule, now, "info"),
      );

    await Promise.all(
      targets.map((target) =>
        this.deliverChange(target, n, `${CHANGE_LABEL[n.change.kind] ?? n.change.kind} · ${n.change.resource}`),
      ),
    );
  }

  async notifyRule(n: RuleNotice): Promise<void> {
    const now = new Date();
    const event = n.event ?? "triggered";
    const explicit = n.rule.channelIds?.length ? new Set(n.rule.channelIds) : null;
    const targets = this.channels.listEnabled().filter(({ channel }) => {
      if (event === "resolved" && !channel.notifyRecovery) return false;
      if (event !== "resolved" && !isWithinSchedule(channel.schedule, now, n.rule.severity)) return false;
      if (explicit) return explicit.has(channel.id);
      if (!matchesConnection(channel, n.connectionId)) return false;
      if (!matchesApiFilter(channel, n.rule.apiId)) return false;
      if (n.rule.severity === "info") return channel.notifyChanges;
      return matches(channel.minSeverity, n.rule.severity);
    });
    if (!targets.length) return;

    await Promise.all(
      targets.map((target) =>
        this.deliverRule(target, n, `${event === "resolved" ? "Règle rétablie" : "Règle"} : ${n.rule.name}`),
      ),
    );
  }

  async sendTest(id: string, ev: NotifyEvent) {
    const target = this.channels.getTarget(id);
    if (!target) throw new HttpError(404, "Canal introuvable");
    try {
      await this.dispatchIncident(target, ev, false);
      this.channels.recordStatus(id, true, "Message de test envoyé");
      this.channels.recordLog({
        channelId: target.channel.id,
        channelName: target.channel.name,
        channelKind: target.channel.kind,
        eventType: "test",
        connectionId: ev.connectionId,
        apiId: ev.apiId,
        severity: ev.health,
        summary: "Test manuel du canal",
        ok: true,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.channels.recordStatus(id, false, msg);
      this.channels.recordLog({
        channelId: target.channel.id,
        channelName: target.channel.name,
        channelKind: target.channel.kind,
        eventType: "test",
        connectionId: ev.connectionId,
        apiId: ev.apiId,
        severity: ev.health,
        summary: "Test manuel du canal",
        ok: false,
        errorMessage: msg,
      });
      throw e;
    }
  }

  private async deliverIncident(target: ChannelDeliveryTarget, ev: NotifyEvent, retry: boolean, summary: string) {
    try {
      await this.dispatchIncident(target, ev, retry);
      this.channels.recordStatus(target.channel.id, true, "Envoyé");
      this.channels.recordLog({
        channelId: target.channel.id,
        channelName: target.channel.name,
        channelKind: target.channel.kind,
        eventType: `incident.${ev.type}`,
        connectionId: ev.connectionId,
        apiId: ev.apiId,
        severity: ev.health,
        summary,
        ok: true,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.log.warn({ channelId: target.channel.id, err: msg }, "Notification en échec");
      this.channels.recordStatus(target.channel.id, false, msg);
      this.channels.recordLog({
        channelId: target.channel.id,
        channelName: target.channel.name,
        channelKind: target.channel.kind,
        eventType: `incident.${ev.type}`,
        connectionId: ev.connectionId,
        apiId: ev.apiId,
        severity: ev.health,
        summary,
        ok: false,
        errorMessage: msg,
      });
    }
  }

  private async deliverChange(target: ChannelDeliveryTarget, n: ChangeNotice, summary: string) {
    try {
      const { channel, url, secrets } = target;
      if (channel.kind === "email") {
        await this.sendEmail(channel, secrets, buildEmailChange(n, this.opts.publicUrl));
      } else {
        if (!url) throw new HttpError(400, "URL manquante");
        const body =
          channel.kind === "slack"
            ? buildSlackChangePayload(n, this.opts.publicUrl)
            : channel.kind === "discord"
              ? buildDiscordChangePayload(n, this.opts.publicUrl)
              : channel.kind === "webhook"
                ? buildWebhookChangePayload(n, this.opts.publicUrl)
                : customizeTeamsCard(buildChangeCard(n, this.opts.publicUrl), channel.teamsConfig, changeVars(n), "change");
        await this.sendWithRetry(channel.kind, url, body, true, this.webhookOpts(channel, secrets, "change"));
      }
      this.channels.recordStatus(channel.id, true, "Envoyé");
      this.channels.recordLog({
        channelId: channel.id,
        channelName: channel.name,
        channelKind: channel.kind,
        eventType: "change",
        connectionId: n.connectionId,
        apiId: n.change.apiId,
        severity: n.change.status === "failed" ? "down" : "info",
        summary,
        ok: true,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.log.warn({ channelId: target.channel.id, err: msg }, "Notification de changement en échec");
      this.channels.recordStatus(target.channel.id, false, msg);
      this.channels.recordLog({
        channelId: target.channel.id,
        channelName: target.channel.name,
        channelKind: target.channel.kind,
        eventType: "change",
        connectionId: n.connectionId,
        apiId: n.change.apiId,
        severity: n.change.status === "failed" ? "down" : "info",
        summary,
        ok: false,
        errorMessage: msg,
      });
    }
  }

  private async deliverRule(target: ChannelDeliveryTarget, n: RuleNotice, summary: string) {
    const event = n.event ?? "triggered";
    try {
      const { channel, url, secrets } = target;
      if (channel.kind === "email") {
        await this.sendEmail(channel, secrets, buildEmailRule(n, this.opts.publicUrl));
      } else if (channel.kind === "pagerduty") {
        const rk = secrets.routingKey;
        if (!rk) throw new HttpError(400, "Clé PagerDuty absente");
        const body = buildPagerDutyRulePayload(n, rk, this.opts.publicUrl);
        await this.sendWithRetry("pagerduty", PAGERDUTY_EVENTS_URL, body, true);
      } else if (channel.kind === "freshservice") {
        await this.dispatchFreshserviceRule(target, n, true);
      } else {
        if (!url) throw new HttpError(400, "URL manquante");
        const body =
          channel.kind === "slack"
            ? buildSlackRulePayload(n, this.opts.publicUrl)
            : channel.kind === "discord"
              ? buildDiscordRulePayload(n, this.opts.publicUrl)
              : channel.kind === "webhook"
                ? buildWebhookRulePayload(n, this.opts.publicUrl)
                : customizeTeamsCard(
                    buildRuleCard(n, this.opts.publicUrl),
                    channel.teamsConfig,
                    ruleVars(n),
                    event === "resolved" ? "recovery" : "alert",
                  );
        await this.sendWithRetry(channel.kind, url, body, true, this.webhookOpts(channel, secrets, `rule.${event}`));
      }
      this.channels.recordStatus(channel.id, true, "Envoyé");
      this.channels.recordLog({
        channelId: channel.id,
        channelName: channel.name,
        channelKind: channel.kind,
        eventType: `rule.${event}`,
        connectionId: n.connectionId,
        apiId: n.rule.apiId,
        severity: n.rule.severity,
        summary,
        ok: true,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.log.warn({ channelId: target.channel.id, err: msg }, "Notification de règle en échec");
      this.channels.recordStatus(target.channel.id, false, msg);
      this.channels.recordLog({
        channelId: target.channel.id,
        channelName: target.channel.name,
        channelKind: target.channel.kind,
        eventType: `rule.${event}`,
        connectionId: n.connectionId,
        apiId: n.rule.apiId,
        severity: n.rule.severity,
        summary,
        ok: false,
        errorMessage: msg,
      });
    }
  }

  private async dispatchIncident(target: ChannelDeliveryTarget, ev: NotifyEvent, retry: boolean) {
    const { channel, url, secrets } = target;
    if (channel.kind === "email") {
      await this.sendEmail(channel, secrets, buildEmailIncident(ev, this.opts.publicUrl));
      return;
    }
    if (channel.kind === "pagerduty") {
      const rk = secrets.routingKey;
      if (!rk) throw new HttpError(400, "Clé PagerDuty absente");
      await this.sendWithRetry("pagerduty", PAGERDUTY_EVENTS_URL, buildPagerDutyPayload(ev, rk, this.opts.publicUrl), retry);
      return;
    }
    if (channel.kind === "freshservice") {
      await this.dispatchFreshserviceIncident(target, ev, retry);
      return;
    }
    if (!url) throw new HttpError(400, "URL manquante");
    const body =
      channel.kind === "slack"
        ? buildSlackPayload(ev, this.opts.publicUrl)
        : channel.kind === "discord"
          ? buildDiscordPayload(ev, this.opts.publicUrl)
          : channel.kind === "webhook"
            ? buildWebhookPayload(ev, this.opts.publicUrl)
            : customizeTeamsCard(
                buildTeamsCard(ev, this.opts.publicUrl),
                channel.teamsConfig,
                incidentVars(ev),
                ev.type === "resolved" ? "recovery" : ev.type === "test" ? "test" : "alert",
              );
    await this.sendWithRetry(channel.kind, url, body, retry, this.webhookOpts(channel, secrets, `incident.${ev.type}`));
  }

  private freshserviceAuthHeader(apiKey: string): string {
    return `Basic ${Buffer.from(`${apiKey}:X`, "utf8").toString("base64")}`;
  }

  private async dispatchFreshserviceIncident(target: ChannelDeliveryTarget, ev: NotifyEvent, retry: boolean) {
    const { channel, url, secrets } = target;
    const cfg = channel.freshserviceConfig;
    if (!cfg) throw new HttpError(400, "Configuration Freshservice absente");

    if (cfg.mode === "webhook") {
      if (!url) throw new HttpError(400, "URL Webhook Freshservice manquante");
      const auth = secrets.freshserviceApiKey ? this.freshserviceAuthHeader(secrets.freshserviceApiKey) : null;
      await this.sendWithRetry(
        "webhook",
        url,
        fsIncidentWebhook(ev, cfg, this.opts.publicUrl),
        retry,
        { eventHeader: `incident.${ev.type}`, authHeaderName: "Authorization", authHeaderValue: auth },
      );
      return;
    }

    const apiKey = secrets.freshserviceApiKey;
    if (!apiKey) throw new HttpError(400, "Clé API Freshservice absente");
    const authOpts: SendWebhookOptions = {
      authHeaderName: "Authorization",
      authHeaderValue: this.freshserviceAuthHeader(apiKey),
    };
    const base = `https://${assertValidFreshserviceDomain(cfg.domain)}/api/v2/tickets`;
    const dedupKey = `incident:${ev.connectionId}:${ev.apiId}`;

    if (ev.type !== "test") {
      const existingId = this.channels.getExternalRef(channel.id, dedupKey);
      if (ev.type === "resolved") {
        if (!existingId) return;
        const dur = ev.resolvedAt ? formatDuration(Date.parse(ev.resolvedAt) - Date.parse(ev.startedAt)) : "";
        // Ticket groupé : on ne le résout qu'au rétablissement de la dernière API rattachée.
        this.channels.deleteExternalRef(channel.id, dedupKey);
        const remaining = this.channels.countExternalRefs(channel.id, existingId);
        const who = ev.apiId === CONNECTION_SCOPE ? "Incident" : `${escapeHtml(ev.apiId)} :`;
        await this.sendWithRetry(
          "webhook",
          `${base}/${encodeURIComponent(existingId)}/notes`,
          {
            body: `<p>✅ ${who} rétabli automatiquement par APIM Monitor${dur ? ` (durée : ${escapeHtml(dur)})` : ""}.${remaining ? ` Encore ${remaining} API en anomalie sur ce ticket.` : ""}</p>`,
            private: true,
          },
          retry,
          authOpts,
        );
        if (cfg.autoResolve && remaining === 0) {
          await this.sendWithRetry(
            "webhook",
            `${base}/${encodeURIComponent(existingId)}`,
            { status: 4 },
            retry,
            { ...authOpts, method: "PUT" },
          );
        }
        return;
      }

      if (ev.type === "escalated" && existingId) {
        await this.sendWithRetry(
          "webhook",
          `${base}/${encodeURIComponent(existingId)}/notes`,
          { body: `<p>🔴 Aggravation détectée : passage de Dégradée à <strong>En panne</strong> (${escapeHtml(reasonLabel(ev.reason))}).</p>`, private: true },
          retry,
          authOpts,
        );
        await this.sendWithRetry(
          "webhook",
          `${base}/${encodeURIComponent(existingId)}`,
          fsEscalationLevel(cfg),
          retry,
          { ...authOpts, method: "PUT" },
        );
        return;
      }
    }

    const res = await this.sendWithRetry(
      "webhook",
      base,
      fsIncidentTicket(ev, cfg, this.opts.publicUrl),
      retry,
      authOpts,
    );
    if (ev.type !== "test") {
      try {
        const data = (await res.json()) as { ticket?: { id?: number | string } };
        if (data?.ticket?.id !== undefined) {
          this.channels.setExternalRef(channel.id, dedupKey, String(data.ticket.id));
        }
      } catch {
        // Réponse sans JSON exploitable
      }
    }
  }

  private async dispatchFreshserviceRule(target: ChannelDeliveryTarget, n: RuleNotice, retry: boolean) {
    const { channel, url, secrets } = target;
    const cfg = channel.freshserviceConfig;
    if (!cfg) throw new HttpError(400, "Configuration Freshservice absente");
    const event = n.event ?? "triggered";

    if (cfg.mode === "webhook") {
      if (!url) throw new HttpError(400, "URL Webhook Freshservice manquante");
      const auth = secrets.freshserviceApiKey ? this.freshserviceAuthHeader(secrets.freshserviceApiKey) : null;
      await this.sendWithRetry(
        "webhook",
        url,
        fsRuleWebhook(n, cfg, this.opts.publicUrl),
        retry,
        { eventHeader: `rule.${event}`, authHeaderName: "Authorization", authHeaderValue: auth },
      );
      return;
    }

    const apiKey = secrets.freshserviceApiKey;
    if (!apiKey) throw new HttpError(400, "Clé API Freshservice absente");
    const authOpts: SendWebhookOptions = {
      authHeaderName: "Authorization",
      authHeaderValue: this.freshserviceAuthHeader(apiKey),
    };
    const base = `https://${assertValidFreshserviceDomain(cfg.domain)}/api/v2/tickets`;
    const dedupKey = `rule:${n.connectionId}:${n.rule.id}`;

    if (event === "resolved") {
      const existingId = this.channels.getExternalRef(channel.id, dedupKey);
      if (!existingId) return;
      await this.sendWithRetry(
        "webhook",
        `${base}/${encodeURIComponent(existingId)}/notes`,
        { body: `<p>✅ Règle « ${escapeHtml(n.rule.name)} » rétablie : ${escapeHtml(n.result.summary)}.</p>`, private: true },
        retry,
        authOpts,
      );
      if (cfg.autoResolve) {
        await this.sendWithRetry(
          "webhook",
          `${base}/${encodeURIComponent(existingId)}`,
          { status: 4 },
          retry,
          { ...authOpts, method: "PUT" },
        );
      }
      this.channels.deleteExternalRef(channel.id, dedupKey);
      return;
    }

    const res = await this.sendWithRetry(
      "webhook",
      base,
      fsRuleTicket(n, cfg, this.opts.publicUrl),
      retry,
      authOpts,
    );
    try {
      const data = (await res.json()) as { ticket?: { id?: number | string } };
      if (data?.ticket?.id !== undefined) {
        this.channels.setExternalRef(channel.id, dedupKey, String(data.ticket.id));
      }
    } catch {
      // Réponse sans JSON exploitable
    }
  }

  private async sendEmail(channel: ChannelDto, secrets: ChannelDeliveryTarget["secrets"], msg: EmailMessage) {
    const ec = channel.emailConfig;
    if (!ec) throw new HttpError(400, "Configuration SMTP absente");
    const impl = this.opts.sendEmailImpl ?? sendSmtpEmail;
    await impl(
      {
        host: ec.smtpHost,
        port: ec.smtpPort,
        security: ec.smtpSecurity,
        user: ec.smtpUser,
        pass: secrets.smtpPass ?? null,
        from: ec.from,
        to: ec.to,
      },
      msg,
    );
  }

  private webhookOpts(channel: ChannelDto, secrets: ChannelDeliveryTarget["secrets"], eventHeader: string): SendWebhookOptions {
    if (channel.kind !== "webhook") return {};
    return {
      eventHeader,
      authHeaderName: channel.webhookConfig?.authHeaderName ?? null,
      authHeaderValue: secrets.authHeaderValue ?? null,
      hmacSecret: secrets.hmacSecret ?? null,
      customHeaders: channel.webhookConfig?.customHeaders,
    };
  }

  private async sendWithRetry(
    kind: ChannelKind,
    url: string,
    body: unknown,
    retry = true,
    webhookOpts: SendWebhookOptions = {},
  ) {
    const delays = retry ? (this.opts.retryDelaysMs ?? [1000, 4000]) : [];
    for (let attempt = 0; ; attempt++) {
      try {
        return await sendWebhook(kind, url, body, this.opts.allowedHosts, this.opts.fetchImpl, undefined, webhookOpts);
      } catch (e) {
        if (e instanceof HttpError || attempt >= delays.length) throw e;
        await new Promise((r) => setTimeout(r, delays[attempt]));
      }
    }
  }
}
