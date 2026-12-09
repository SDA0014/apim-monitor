import { isIP } from "node:net";
import type { ChannelDto, ChannelKind, ChannelRepo, MinSeverity } from "./channels.js";
import { HttpError } from "./errors.js";
import type { IncidentHealth } from "./incidents.js";
import { CONNECTION_SCOPE } from "./incidents.js";
import { agoLabel, CHANGE_ICON, CHANGE_LABEL, formatDuration, reasonLabel } from "./labels.js";
import type { RuleEvalResult, WatchRuleDto } from "./rules.js";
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
};

export type ChangeNotice = { connectionId: string; connectionName: string; change: ChangeEvent };

export type RuleNotice = {
  connectionId: string;
  connectionName: string;
  rule: WatchRuleDto;
  result: RuleEvalResult;
};

export interface Notifier {
  notify(event: NotifyEvent): Promise<void>;
  notifyChange(notice: ChangeNotice): Promise<void>;
  notifyRule?(notice: RuleNotice): Promise<void>;
}

export function describeChange(c: ChangeEvent, now = Date.now()): string {
  const where = c.apiId ? `${c.apiId} (${c.resource})` : c.slot ? `${c.resource} (${c.slot})` : c.resource;
  const failed = c.status === "failed" ? " — ÉCHEC" : "";
  return `${CHANGE_LABEL[c.kind] ?? c.kind} · ${where} · ${agoLabel(c.time, now)}${failed}`;
}

// --- Anti-SSRF -----------------------------------------------------------------------------

export const DEFAULT_ALLOWED_HOSTS = ["webhook.office.com", "logic.azure.com", "api.powerplatform.com", "powerplatform.com"];
const SLACK_ALLOWED_HOSTS = ["hooks.slack.com", "hooks.gov-slack.com"];

function isPrivateHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
  const v = isIP(h);
  if (v === 4) {
    const [a, b] = h.split(".").map(Number) as [number, number];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  } else if (v === 6) {
    if (h === "::1" || h === "::" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80")) return true;
  }
  return false;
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

// --- Cartes Teams ---------------------------------------------------------------------------

export function buildTeamsCard(ev: NotifyEvent, publicUrl: string) {
  const isScope = ev.apiId === CONNECTION_SCOPE;
  const what = isScope ? `connexion « ${ev.connectionName} »` : ev.apiId;
  const fr = (iso: string) => new Date(iso).toLocaleString("fr-FR", { timeZone: "Europe/Paris" });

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
    { title: "Début", value: fr(ev.startedAt) },
  ];
  if (ev.type === "escalated") facts.push({ title: "Évolution", value: "dégradée → en panne" });
  if (ev.type === "resolved" && ev.resolvedAt) {
    facts.push({ title: "Durée", value: formatDuration(Date.parse(ev.resolvedAt) - Date.parse(ev.startedAt)) });
  }
  if (ev.recentChanges?.length && ev.type !== "resolved") {
    facts.push({ title: "Changements récents (1 h)", value: ev.recentChanges.slice(0, 3).map((c) => describeChange(c)).join("\n") });
  }

  const link = isScope
    ? `${publicUrl}/admin`
    : `${publicUrl}/apis/${encodeURIComponent(ev.apiId)}?c=${encodeURIComponent(ev.connectionId)}`;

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
          actions: [{ type: "Action.OpenUrl", title: "Ouvrir dans APIM Monitor", url: link }],
        },
      },
    ],
  };
}

export function buildChangeCard(n: ChangeNotice, publicUrl: string) {
  const c = n.change;
  const failed = c.status === "failed";
  const fr = (iso: string) => new Date(iso).toLocaleString("fr-FR", { timeZone: "Europe/Paris" });
  const facts = [
    { title: "Connexion", value: n.connectionName },
    { title: c.resourceType === "apim" ? "APIM" : "Function App", value: c.slot ? `${c.resource} (slot ${c.slot})` : c.resource },
    ...(c.apiId ? [{ title: "API", value: c.apiId }] : []),
    { title: "Quand", value: fr(c.time) },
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
  const color = rule.severity === "down" ? "Attention" : rule.severity === "degraded" ? "Warning" : "Accent";
  const icon = rule.severity === "down" ? "🔴" : rule.severity === "degraded" ? "🟠" : "ℹ️";
  const facts = [
    { title: "Connexion", value: n.connectionName },
    { title: "Règle", value: rule.name },
    ...(rule.apiId ? [{ title: "API", value: rule.apiId }] : []),
    { title: "Mesure", value: result.summary },
    ...(result.details.length ? [{ title: "Détails", value: result.details.slice(0, 3).join("\n") }] : []),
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
            { type: "TextBlock", text: `${icon} Règle déclenchée : ${rule.name}`, weight: "Bolder", size: "Medium", wrap: true, color },
            { type: "FactSet", facts },
          ],
          actions: [{ type: "Action.OpenUrl", title: "Ouvrir les règles", url: `${publicUrl}/admin?tab=rules` }],
        },
      },
    ],
  };
}

// --- Payloads Slack & Webhook générique -----------------------------------------------------

export function buildSlackPayload(ev: NotifyEvent, publicUrl: string) {
  const isScope = ev.apiId === CONNECTION_SCOPE;
  const link = isScope ? `${publicUrl}/admin` : `${publicUrl}/apis/${encodeURIComponent(ev.apiId)}?c=${encodeURIComponent(ev.connectionId)}`;
  const prefix =
    ev.type === "resolved"
      ? "✅ Rétablie"
      : ev.type === "test"
        ? "🔔 Test APIM Monitor"
        : ev.health === "down"
          ? "🔴 En panne"
          : "🟠 Dégradée";
  return {
    text: `${prefix} · ${isScope ? ev.connectionName : ev.apiId} (${reasonLabel(ev.reason)}) — <${link}|Ouvrir>`,
  };
}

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
    recentChanges: ev.recentChanges ?? [],
    url: isScope ? `${publicUrl}/admin` : `${publicUrl}/apis/${encodeURIComponent(ev.apiId)}?c=${encodeURIComponent(ev.connectionId)}`,
  };
}

function buildSlackChangePayload(n: ChangeNotice, publicUrl: string) {
  const c = n.change;
  return {
    text: `${CHANGE_ICON[c.kind] ?? "🔧"} ${CHANGE_LABEL[c.kind] ?? c.kind} · ${c.resource}${c.apiId ? ` (${c.apiId})` : ""} [${c.status}] — <${publicUrl}/changes|Voir>`,
  };
}

function buildWebhookChangePayload(n: ChangeNotice, publicUrl: string) {
  return { source: "apim-monitor", kind: "change", connectionId: n.connectionId, connectionName: n.connectionName, change: n.change, url: `${publicUrl}/changes` };
}

function buildSlackRulePayload(n: RuleNotice, publicUrl: string) {
  return {
    text: `⚡ Règle *${n.rule.name}* déclenchée (${n.connectionName}) : ${n.result.summary} — <${publicUrl}/admin?tab=rules|Voir>`,
  };
}

function buildWebhookRulePayload(n: RuleNotice, publicUrl: string) {
  return { source: "apim-monitor", kind: "rule", connectionId: n.connectionId, connectionName: n.connectionName, rule: n.rule, result: n.result, url: `${publicUrl}/admin?tab=rules` };
}

// --- Envoi ---------------------------------------------------------------------------------

type FetchLike = typeof fetch;

export async function sendTeams(url: string, body: unknown, allowedHosts: string[], fetchImpl: FetchLike = fetch) {
  return sendWebhook("teams", url, body, allowedHosts, fetchImpl);
}

export async function sendWebhook(
  kind: ChannelKind,
  url: string,
  body: unknown,
  allowedHosts: string[],
  fetchImpl: FetchLike = fetch,
) {
  const target = assertAllowedChannelUrl(url, kind, allowedHosts);
  const res = await fetchImpl(target, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Webhook a répondu ${res.status}`);
}

const severityRank: Record<MinSeverity, number> = { degraded: 0, down: 1 };
const matches = (min: MinSeverity, health: IncidentHealth) => severityRank[health] >= severityRank[min];
const matchesApiFilter = (ch: ChannelDto, apiId: string | null) =>
  !ch.apiFilter.length || !apiId || apiId === CONNECTION_SCOPE || ch.apiFilter.includes(apiId);

export type TeamsNotifierOptions = {
  publicUrl: string;
  allowedHosts: string[];
  fetchImpl?: FetchLike;
  retryDelaysMs?: number[];
};

export class TeamsNotifier implements Notifier {
  constructor(
    private channels: ChannelRepo,
    private opts: TeamsNotifierOptions,
    private log: { warn: (o: object, m: string) => void } = { warn: () => {} },
  ) {}

  async notify(ev: NotifyEvent): Promise<void> {
    const targets = this.channels
      .listEnabled()
      .filter(({ channel }) => matches(channel.minSeverity, ev.health) && matchesApiFilter(channel, ev.apiId));

    await Promise.all(
      targets.map(async ({ channel, url }) => {
        const body =
          channel.kind === "slack"
            ? buildSlackPayload(ev, this.opts.publicUrl)
            : channel.kind === "webhook"
              ? buildWebhookPayload(ev, this.opts.publicUrl)
              : buildTeamsCard(ev, this.opts.publicUrl);
        try {
          await this.sendWithRetry(channel.kind, url, body);
          this.channels.recordStatus(channel.id, true, "Envoyé");
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          this.log.warn({ channelId: channel.id, err: msg }, "Notification en échec");
          this.channels.recordStatus(channel.id, false, msg);
        }
      }),
    );
  }

  async notifyChange(n: ChangeNotice): Promise<void> {
    const targets = this.channels
      .listEnabled()
      .filter(({ channel }) => channel.notifyChanges && matchesApiFilter(channel, n.change.apiId));

    await Promise.all(
      targets.map(async ({ channel, url }) => {
        const body =
          channel.kind === "slack"
            ? buildSlackChangePayload(n, this.opts.publicUrl)
            : channel.kind === "webhook"
              ? buildWebhookChangePayload(n, this.opts.publicUrl)
              : buildChangeCard(n, this.opts.publicUrl);
        try {
          await this.sendWithRetry(channel.kind, url, body);
          this.channels.recordStatus(channel.id, true, "Envoyé");
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          this.log.warn({ channelId: channel.id, err: msg }, "Notification de changement en échec");
          this.channels.recordStatus(channel.id, false, msg);
        }
      }),
    );
  }

  async notifyRule(n: RuleNotice): Promise<void> {
    const targets = this.channels.listEnabled().filter(({ channel }) => {
      if (!matchesApiFilter(channel, n.rule.apiId)) return false;
      if (n.rule.severity === "info") return channel.notifyChanges;
      return matches(channel.minSeverity, n.rule.severity);
    });
    if (!targets.length) return;

    await Promise.all(
      targets.map(async ({ channel, url }) => {
        const body =
          channel.kind === "slack"
            ? buildSlackRulePayload(n, this.opts.publicUrl)
            : channel.kind === "webhook"
              ? buildWebhookRulePayload(n, this.opts.publicUrl)
              : buildRuleCard(n, this.opts.publicUrl);
        try {
          await this.sendWithRetry(channel.kind, url, body);
          this.channels.recordStatus(channel.id, true, "Envoyé");
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          this.log.warn({ channelId: channel.id, err: msg }, "Notification de règle en échec");
          this.channels.recordStatus(channel.id, false, msg);
        }
      }),
    );
  }

  async sendTest(id: string, ev: NotifyEvent) {
    const ch = this.channels.get(id);
    const url = this.channels.url(id);
    if (!ch || !url) throw new HttpError(404, "Canal introuvable");
    const body =
      ch.kind === "slack"
        ? buildSlackPayload(ev, this.opts.publicUrl)
        : ch.kind === "webhook"
          ? buildWebhookPayload(ev, this.opts.publicUrl)
          : buildTeamsCard(ev, this.opts.publicUrl);
    try {
      await this.sendWithRetry(ch.kind, url, body, false);
      this.channels.recordStatus(id, true, "Message de test envoyé");
    } catch (e) {
      this.channels.recordStatus(id, false, e instanceof Error ? e.message : String(e));
      throw e;
    }
  }

  private async sendWithRetry(kind: ChannelKind, url: string, body: unknown, retry = true) {
    const delays = retry ? (this.opts.retryDelaysMs ?? [1000, 4000]) : [];
    for (let attempt = 0; ; attempt++) {
      try {
        return await sendWebhook(kind, url, body, this.opts.allowedHosts, this.opts.fetchImpl);
      } catch (e) {
        if (e instanceof HttpError || attempt >= delays.length) throw e;
        await new Promise((r) => setTimeout(r, delays[attempt]));
      }
    }
  }
}
