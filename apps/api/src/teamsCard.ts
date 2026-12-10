// Personnalisation des cartes Teams par canal : titre (gabarit à variables), textes d'en-tête et de pied,
// mentions @ (Adaptive Card msteams.entities). S'applique aux cartes d'incident, de règle et de changement.
import { CONNECTION_SCOPE } from "./incidents.js";
import { CHANGE_LABEL, reasonLabel } from "./labels.js";
import type { RuleEvalResult, WatchRuleDto } from "./rules.js";
import type { ChangeEvent } from "./types.js";
import {
  buildChangeCard,
  buildRuleCard,
  buildTeamsCard,
  type ChangeNotice,
  type NotifyEvent,
  type RuleNotice,
} from "./notify.js";

export type TeamsChannelConfig = {
  titleTemplate: string | null;
  headerText: string | null;
  footerText: string | null;
  mentions: string[]; // "email" ou "Nom <email>"
  mentionOnRecovery: boolean; // mentionner aussi sur rétablissements / changements
};

export const EMPTY_TEAMS_CONFIG: TeamsChannelConfig = {
  titleTemplate: null,
  headerText: null,
  footerText: null,
  mentions: [],
  mentionOnRecovery: false,
};

export const TEAMS_TEMPLATE_VARS = [
  "titre",
  "connexion",
  "api",
  "gravite",
  "cause",
  "evenement",
  "debut",
  "regle",
  "mesure",
  "ressource",
] as const;

export type TeamsVars = Partial<Record<(typeof TEAMS_TEMPLATE_VARS)[number], string>>;

/** Catégorie d'envoi : les mentions ne sont ajoutées que sur les alertes, sauf option contraire. */
export type TeamsCardKind = "alert" | "recovery" | "change" | "test";

const MENTION_RE = /^(?:(.{1,100}?)\s*<([^<>\s@]+@[^<>\s@]+\.[^<>\s@]+)>|([^<>\s@]+@[^<>\s@]+\.[^<>\s@]+))$/;

export function parseMention(raw: string): { name: string; id: string } | null {
  const m = MENTION_RE.exec(raw.trim());
  if (!m) return null;
  if (m[3]) return { id: m[3], name: m[3].split("@")[0]! };
  return { id: m[2]!, name: m[1]!.trim() || m[2]! };
}

export function normalizeTeamsConfig(input: Partial<TeamsChannelConfig> | undefined | null): TeamsChannelConfig {
  const clean = (s: string | null | undefined) => (s ?? "").trim() || null;
  return {
    titleTemplate: clean(input?.titleTemplate),
    headerText: clean(input?.headerText),
    footerText: clean(input?.footerText),
    mentions: [...new Set((input?.mentions ?? []).map((m) => m.trim()).filter((m) => parseMention(m)))],
    mentionOnRecovery: Boolean(input?.mentionOnRecovery),
  };
}

const stripAccents = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");

/** Remplace {variable} (insensible à la casse et aux accents). Variable inconnue : laissée telle quelle. */
export function interpolate(template: string, vars: TeamsVars): string {
  return template.replace(/\{([\p{L}_]+)\}/gu, (whole, name: string) => {
    const key = stripAccents(name).toLowerCase() as keyof TeamsVars;
    return (TEAMS_TEMPLATE_VARS as readonly string[]).includes(key) ? (vars[key] ?? "") : whole;
  });
}

const frTime = (iso: string) =>
  new Date(iso).toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "short", timeStyle: "short" });

const EVENT_LABEL: Record<NotifyEvent["type"], string> = {
  opened: "Ouverture",
  escalated: "Aggravation",
  resolved: "Rétablissement",
  test: "Test",
};

export function incidentVars(ev: NotifyEvent): TeamsVars {
  return {
    connexion: ev.connectionName,
    api: ev.apiId === CONNECTION_SCOPE ? ev.connectionName : ev.apiId,
    gravite: ev.type === "resolved" ? "rétablie" : ev.health === "down" ? "en panne" : "dégradée",
    cause: reasonLabel(ev.reason),
    evenement: EVENT_LABEL[ev.type],
    debut: frTime(ev.startedAt),
  };
}

export function ruleVars(n: RuleNotice): TeamsVars {
  const sev = n.rule.severity === "down" ? "en panne" : n.rule.severity === "degraded" ? "dégradée" : "info";
  return {
    connexion: n.connectionName,
    api: n.rule.apiId ?? "",
    regle: n.rule.name,
    mesure: n.result.summary,
    gravite: n.event === "resolved" ? "rétablie" : sev,
    evenement: n.event === "resolved" ? "Rétablissement" : "Déclenchement",
  };
}

export function changeVars(n: ChangeNotice): TeamsVars {
  const c = n.change;
  return {
    connexion: n.connectionName,
    api: c.apiId ?? "",
    ressource: c.slot ? `${c.resource} (slot ${c.slot})` : c.resource,
    evenement: CHANGE_LABEL[c.kind] ?? c.kind,
    gravite: c.status === "failed" ? "échec" : "succès",
    debut: frTime(c.time),
  };
}

type TextBlock = { type: "TextBlock"; text: string; [k: string]: unknown };
type Card = {
  type: string;
  attachments: { contentType: string; contentUrl: null; content: { body: unknown[]; msteams?: Record<string, unknown>; [k: string]: unknown } }[];
};

/** Applique la personnalisation du canal à une carte déjà construite (copie, l'original n'est pas modifié). */
export function customizeTeamsCard<T extends Card>(card: T, cfg: TeamsChannelConfig | undefined, vars: TeamsVars, kind: TeamsCardKind): T {
  if (!cfg) return card;
  const out = structuredClone(card);
  const content = out.attachments[0]?.content;
  if (!content) return out;
  const body = content.body as TextBlock[];
  const title = body[0];
  const fullVars: TeamsVars = { ...vars, titre: title?.text ?? "" };

  if (cfg.titleTemplate && title) {
    const text = interpolate(cfg.titleTemplate, fullVars).trim();
    if (text) title.text = text;
  }

  const inserts: TextBlock[] = [];
  const mentions = cfg.mentions.map(parseMention).filter((m): m is { name: string; id: string } => Boolean(m));
  const withMentions = mentions.length > 0 && (kind === "alert" || kind === "test" || cfg.mentionOnRecovery);
  if (withMentions) {
    inserts.push({ type: "TextBlock", text: `🔔 ${mentions.map((m) => `<at>${m.name}</at>`).join(", ")}`, wrap: true });
    content.msteams = {
      ...(content.msteams ?? {}),
      entities: mentions.map((m) => ({ type: "mention", text: `<at>${m.name}</at>`, mentioned: { id: m.id, name: m.name } })),
    };
  }
  if (cfg.headerText) inserts.push({ type: "TextBlock", text: interpolate(cfg.headerText, fullVars), wrap: true });
  body.splice(1, 0, ...inserts);

  if (cfg.footerText) {
    body.push({ type: "TextBlock", text: interpolate(cfg.footerText, fullVars), wrap: true, isSubtle: true, size: "Small", separator: true });
  }
  return out;
}

// --- Aperçu : mêmes constructeurs que l'envoi réel, appliqués à des données d'exemple ---

export type TeamsPreviewSample = "down" | "degraded" | "resolved" | "rule" | "change" | "test";

export function buildTeamsPreview(sample: TeamsPreviewSample, cfg: TeamsChannelConfig, publicUrl: string) {
  const now = Date.now();
  const startedAt = new Date(now - 12 * 60_000).toISOString();
  if (sample === "rule") {
    const n: RuleNotice = {
      connectionId: "exemple",
      connectionName: "APIM Production",
      event: "triggered",
      rule: {
        name: "Taux d'erreur > 5 %",
        apiId: "commandes-api",
        severity: "down",
        customMessage: null,
        runbookUrl: null,
      } as WatchRuleDto,
      result: { triggered: true, value: 7.4, summary: "Taux d'erreur 7,4 % sur 5 min (seuil 5 %)", details: [] } as RuleEvalResult,
    };
    return customizeTeamsCard(buildRuleCard(n, publicUrl), cfg, ruleVars(n), "alert");
  }
  if (sample === "change") {
    const n: ChangeNotice = {
      connectionId: "exemple",
      connectionName: "APIM Production",
      change: {
        id: "exemple",
        time: startedAt,
        kind: "deployment",
        status: "succeeded",
        resourceType: "function_app",
        resource: "func-commandes",
        slot: null,
        apiId: "commandes-api",
        operation: "MICROSOFT.WEB/SITES/DEPLOY",
      } as ChangeEvent,
    };
    return customizeTeamsCard(buildChangeCard(n, publicUrl), cfg, changeVars(n), "change");
  }
  const ev: NotifyEvent = {
    type: sample === "resolved" ? "resolved" : sample === "test" ? "test" : "opened",
    connectionId: "exemple",
    connectionName: "APIM Production",
    apiId: "commandes-api",
    health: sample === "degraded" ? "degraded" : "down",
    reason: sample === "degraded" ? "latency" : "errors",
    startedAt,
    resolvedAt: sample === "resolved" ? new Date(now).toISOString() : undefined,
  };
  const kind: TeamsCardKind = sample === "resolved" ? "recovery" : sample === "test" ? "test" : "alert";
  return customizeTeamsCard(buildTeamsCard(ev, publicUrl), cfg, incidentVars(ev), kind);
}
