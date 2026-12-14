// Regroupement des alertes simultanées (anti-tempête) : quand plusieurs API d'une même connexion
// passent en anomalie (ou se rétablissent) au même passage du moteur, un canal reçoit un seul message
// qui les liste, au lieu d'un message par API.
import type { ChannelDto, FreshserviceChannelConfig } from "./channels.js";
import { customizeFsTicket, normalizeFsCustomization } from "./freshserviceCustom.js";
import { CONNECTION_SCOPE } from "./incidents.js";
import { formatDuration, reasonLabel } from "./labels.js";
import { describeChange, renderEmailHtml, type NotifyEvent } from "./notify.js";
import type { EmailMessage } from "./smtp.js";
import { customizeTeamsCard, type TeamsVars } from "./teamsCard.js";

export type IncidentGroup = {
  kind: "alert" | "recovery";
  connectionId: string;
  connectionName: string;
  events: NotifyEvent[];
};

// Au-delà, le message resterait lisible mais trop long : on résume le reste.
const MAX_LINES = 15;

const frTime = (iso: string) => new Date(iso).toLocaleString("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" });

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/**
 * Seuil de regroupement effectif d'un canal (0 = jamais).
 * PagerDuty regroupe déjà de son côté et un webhook générique attend un événement par incident.
 * Freshservice : uniquement en mode API Tickets (un ticket pour le groupe).
 */
export function groupThresholdFor(channel: ChannelDto): number {
  const t = channel.groupThreshold ?? 0;
  if (t < 2) return 0;
  if (channel.kind === "teams" || channel.kind === "slack" || channel.kind === "discord" || channel.kind === "email") return t;
  if (channel.kind === "freshservice" && channel.freshserviceConfig?.mode === "tickets_v2") return t;
  return 0;
}

/**
 * Répartit les événements acceptés par un canal en groupes et en envois individuels.
 * Seuls les incidents d'API (pas la « source injoignable ») sont regroupables.
 * Freshservice : seules les ouvertures créent un ticket groupé (une aggravation met à jour un ticket existant).
 */
export function planDelivery(channel: ChannelDto, events: NotifyEvent[]): { groups: IncidentGroup[]; singles: NotifyEvent[] } {
  const threshold = groupThresholdFor(channel);
  if (!threshold || events.length < threshold) return { groups: [], singles: events };

  const groupable = (ev: NotifyEvent, kind: IncidentGroup["kind"]) => {
    if (ev.apiId === CONNECTION_SCOPE) return false;
    if (kind === "recovery") return ev.type === "resolved";
    return channel.kind === "freshservice" ? ev.type === "opened" : ev.type === "opened" || ev.type === "escalated";
  };

  const groups: IncidentGroup[] = [];
  const grouped = new Set<NotifyEvent>();
  const byConnection = new Map<string, NotifyEvent[]>();
  for (const ev of events) byConnection.set(ev.connectionId, [...(byConnection.get(ev.connectionId) ?? []), ev]);

  for (const [connectionId, evs] of byConnection) {
    for (const kind of ["alert", "recovery"] as const) {
      // Freshservice : un rétablissement ajoute une note au ticket, rien à regrouper.
      if (kind === "recovery" && channel.kind === "freshservice") continue;
      const members = evs.filter((ev) => groupable(ev, kind));
      if (members.length < threshold) continue;
      members.forEach((m) => grouped.add(m));
      groups.push({ kind, connectionId, connectionName: members[0]!.connectionName, events: sortEvents(members) });
    }
  }
  return { groups, singles: events.filter((ev) => !grouped.has(ev)) };
}

// En panne d'abord, puis dégradées, puis par nom.
function sortEvents(evs: NotifyEvent[]): NotifyEvent[] {
  return [...evs].sort((a, b) => (a.health === b.health ? a.apiId.localeCompare(b.apiId) : a.health === "down" ? -1 : 1));
}

function counts(g: IncidentGroup) {
  const down = g.events.filter((e) => e.health === "down").length;
  return { total: g.events.length, down, degraded: g.events.length - down };
}

/** Titre court, commun à tous les canaux. */
export function groupTitle(g: IncidentGroup): { icon: string; text: string } {
  const { total, down, degraded } = counts(g);
  if (g.kind === "recovery") return { icon: "✅", text: `${total} API rétablies` };
  if (!degraded) return { icon: "🔴", text: `${total} API en panne` };
  if (!down) return { icon: "🟠", text: `${total} API dégradées` };
  return { icon: "⚠️", text: `${total} API en anomalie (${down} en panne, ${degraded} dégradée${degraded > 1 ? "s" : ""})` };
}

/** Cause partagée par toutes les API du groupe, sinon null. */
export function commonCause(g: IncidentGroup): string | null {
  const reasons = new Set(g.events.map((e) => e.reason));
  return reasons.size === 1 ? reasonLabel([...reasons][0] ?? null) : null;
}

function lineFor(ev: NotifyEvent): string {
  if (ev.type === "resolved") {
    return ev.resolvedAt ? `rétablie après ${formatDuration(Date.parse(ev.resolvedAt) - Date.parse(ev.startedAt))}` : "rétablie";
  }
  const state = ev.type === "escalated" ? "passe en panne" : ev.health === "down" ? "en panne" : "dégradée";
  return `${state} · ${reasonLabel(ev.reason)} · depuis ${frTime(ev.startedAt)}`;
}

/** Lignes « API : état » (tronquées), plus un éventuel « … et N autres ». */
export function groupLines(g: IncidentGroup): { apiId: string; text: string }[] {
  const lines = g.events.slice(0, MAX_LINES).map((ev) => ({ apiId: ev.apiId, text: lineFor(ev) }));
  const rest = g.events.length - lines.length;
  if (rest > 0) lines.push({ apiId: "…", text: `et ${rest} autre${rest > 1 ? "s" : ""} API` });
  return lines;
}

/** Changements récents communs (dédoublonnés), contexte utile pour trouver une cause commune. */
function groupChanges(g: IncidentGroup): string[] {
  if (g.kind === "recovery") return [];
  const seen = new Map<string, string>();
  for (const ev of g.events) for (const c of ev.recentChanges ?? []) if (!seen.has(c.id)) seen.set(c.id, describeChange(c));
  return [...seen.values()].slice(0, 3);
}

const groupUrl = (g: IncidentGroup, publicUrl: string) => `${publicUrl}/?c=${encodeURIComponent(g.connectionId)}`;

export function groupVars(g: IncidentGroup): TeamsVars {
  const { total, down, degraded } = counts(g);
  const earliest = g.events.reduce((min, e) => (e.startedAt < min ? e.startedAt : min), g.events[0]!.startedAt);
  return {
    connexion: g.connectionName,
    api: `${total} API`,
    gravite: g.kind === "recovery" ? "rétablies" : !degraded ? "en panne" : !down ? "dégradées" : "en anomalie",
    cause: commonCause(g) ?? "causes multiples",
    evenement: g.kind === "recovery" ? "Rétablissement groupé" : "Alerte groupée",
    debut: frTime(earliest),
  };
}

// --- Teams ---

export function buildTeamsGroupCard(g: IncidentGroup, publicUrl: string) {
  const { icon, text } = groupTitle(g);
  const cause = commonCause(g);
  const changes = groupChanges(g);
  const color = g.kind === "recovery" ? "Good" : counts(g).degraded === 0 ? "Attention" : "Warning";
  const body: Record<string, unknown>[] = [
    { type: "TextBlock", text: `${icon} ${text} · ${g.connectionName}`, weight: "Bolder", size: "Medium", wrap: true, color },
    {
      type: "TextBlock",
      text: g.kind === "recovery" ? "Ces API sont revenues à la normale." : cause ? `Cause commune : ${cause}.` : "Plusieurs API sont touchées en même temps : cause commune probable (backend, réseau, déploiement).",
      wrap: true,
      isSubtle: true,
    },
    { type: "FactSet", facts: groupLines(g).map((l) => ({ title: l.apiId, value: l.text })) },
  ];
  if (changes.length) body.push({ type: "FactSet", facts: [{ title: "Changements récents (1 h)", value: changes.join("\n") }] });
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
          body,
          actions: [{ type: "Action.OpenUrl", title: "Ouvrir dans APIM Monitor", url: groupUrl(g, publicUrl) }],
        },
      },
    ],
  };
}

export function teamsGroupCard(g: IncidentGroup, channel: ChannelDto, publicUrl: string) {
  return customizeTeamsCard(buildTeamsGroupCard(g, publicUrl), channel.teamsConfig, groupVars(g), g.kind === "recovery" ? "recovery" : "alert");
}

// --- Slack ---

export function buildSlackGroupPayload(g: IncidentGroup, publicUrl: string) {
  const { icon, text } = groupTitle(g);
  const cause = commonCause(g);
  const color = g.kind === "recovery" ? "#10b981" : counts(g).degraded === 0 ? "#dc2626" : "#f59e0b";
  const fields = groupLines(g).map((l) => ({ title: l.apiId, value: l.text, short: false }));
  if (cause && g.kind === "alert") fields.unshift({ title: "Cause commune", value: cause, short: false });
  const changes = groupChanges(g);
  if (changes.length) fields.push({ title: "Changements récents (1 h)", value: changes.join("\n"), short: false });
  return {
    text: `${icon} ${text} · ${g.connectionName} — <${groupUrl(g, publicUrl)}|Ouvrir>`,
    attachments: [{ color, fields, footer: "APIM Monitor", ts: Math.floor(Date.now() / 1000) }],
  };
}

// --- Discord ---

export function buildDiscordGroupPayload(g: IncidentGroup, publicUrl: string) {
  const { icon, text } = groupTitle(g);
  const cause = commonCause(g);
  const color = g.kind === "recovery" ? 0x10b981 : counts(g).degraded === 0 ? 0xdc2626 : 0xf59e0b;
  const fields = groupLines(g).map((l) => ({ name: l.apiId, value: l.text, inline: false }));
  const changes = groupChanges(g);
  if (changes.length) fields.push({ name: "Changements récents (1 h)", value: changes.join("\n"), inline: false });
  return {
    embeds: [
      {
        title: `${icon} ${text} · ${g.connectionName}`,
        description: g.kind === "alert" && cause ? `Cause commune : ${cause}` : undefined,
        url: groupUrl(g, publicUrl),
        color,
        fields: fields.slice(0, 25),
        timestamp: new Date().toISOString(),
        footer: { text: "APIM Monitor" },
      },
    ],
  };
}

// --- E-mail ---

export function buildEmailGroup(g: IncidentGroup, publicUrl: string): EmailMessage {
  const { text } = groupTitle(g);
  const cause = commonCause(g);
  const lines = groupLines(g);
  const changes = groupChanges(g);
  const color = g.kind === "recovery" ? "#059669" : counts(g).degraded === 0 ? "#dc2626" : "#d97706";
  const subject = `[APIM Monitor] ${text} (${g.connectionName})`;
  const facts: [string, string][] = [["Connexion", g.connectionName], ...(cause && g.kind === "alert" ? [["Cause commune", cause] as [string, string]] : []), ...lines.map((l) => [l.apiId, l.text] as [string, string])];
  const link = groupUrl(g, publicUrl);
  return {
    subject,
    text: [text, ...facts.map(([k, v]) => `${k} : ${v}`), ...(changes.length ? ["Changements récents (1 h) :", ...changes.map((c) => `- ${c}`)] : []), `Lien : ${link}`].join("\n"),
    html: renderEmailHtml({
      badgeText: g.kind === "recovery" ? "Rétablissement groupé" : "Alerte groupée",
      badgeColor: color,
      title: text,
      subtitle: g.connectionName,
      facts,
      details: changes.length ? changes : undefined,
      linkUrl: link,
      linkLabel: "Ouvrir dans APIM Monitor",
    }),
  };
}

// --- Freshservice (un ticket pour le groupe) ---

export function buildFreshserviceGroupTicket(g: IncidentGroup, cfg: FreshserviceChannelConfig, publicUrl: string) {
  const { text } = groupTitle(g);
  const { down } = counts(g);
  const cause = commonCause(g);
  const changes = groupChanges(g);
  const subject = `[APIM Monitor] [${down ? "PANNE" : "DÉGRADÉ"}] ${text} — ${g.connectionName}`;
  const link = groupUrl(g, publicUrl);
  const description = [
    `<p><strong>${escapeHtml(subject)}</strong></p>`,
    `<p>Plusieurs API de la connexion <strong>${escapeHtml(g.connectionName)}</strong> sont touchées en même temps${cause ? ` (cause commune : ${escapeHtml(cause)})` : ""}.</p>`,
    `<ul>${groupLines(g)
      .map((l) => `<li><strong>${escapeHtml(l.apiId)}</strong> : ${escapeHtml(l.text)}</li>`)
      .join("")}</ul>`,
    ...(changes.length ? [`<p><strong>Changements récents (1 h) :</strong></p><ul>${changes.map((c) => `<li>${escapeHtml(c)}</li>`).join("")}</ul>`] : []),
    `<p>Ce ticket regroupe ces incidents : chaque rétablissement y ajoute une note, et il est résolu au rétablissement de la dernière API.</p>`,
    `<p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>`,
  ].join("");
  const apis = g.events.map((e) => e.apiId);
  const base = {
    email: cfg.requesterEmail ?? "apim-monitor@localhost",
    subject: subject.slice(0, 250),
    description,
    status: 2,
    priority: 0,
    urgency: 0,
    impact: 0,
    source: 2,
    ...(cfg.groupId ? { group_id: cfg.groupId } : {}),
    tags: Array.from(new Set(["apim-monitor", "groupe", ...cfg.tags, ...apis])).slice(0, 10),
  };
  return customizeFsTicket(base, normalizeFsCustomization(cfg), groupVars(g), down ? "down" : "degraded");
}
