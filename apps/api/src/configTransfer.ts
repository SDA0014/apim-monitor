// Export / import de la configuration (sans aucun secret) : copier DEV → PROD, ou garder une sauvegarde.
// L'import est rejouable : les éléments existants sont mis à jour (par nom, ou par e-mail pour les
// utilisateurs), et un « aperçu à blanc » exécute tout dans une transaction annulée à la fin.
import type { DatabaseSync } from "node:sqlite";
import type { ChannelInput, ChannelRepo } from "./channels.js";
import type { ConnectionRepo } from "./connections.js";
import type { FunctionAppInput, FunctionAppRepo } from "./functionApps.js";
import type { HealthThresholds } from "./health.js";
import type { MaintenanceInput, MaintenanceRepo } from "./maintenances.js";
import type { SyntheticProbeInput, SyntheticProbeRepo } from "./probes.js";
import type { WatchRuleInput, WatchRuleRepo } from "./rules.js";
import type { ThresholdDto, ThresholdRepo } from "./thresholds.js";
import type { UserRepo, UserRole } from "./users.js";

export const CONFIG_FORMAT = "apim-monitor-config";
export const CONFIG_VERSION = 1;

export const CONFIG_SECTIONS = ["channels", "thresholds", "functionApps", "probes", "rules", "maintenances", "users"] as const;
export type ConfigSection = (typeof CONFIG_SECTIONS)[number];

type Scoped<T> = T & { connectionId: string };
type ExportedProbe = Omit<SyntheticProbeInput, "headers" | "clearHeaders"> & { headerKeys: string[] };
type ExportedUser = { email: string; displayName: string; role: UserRole; allowedConnections: string[]; active: boolean };

export type ConfigExport = {
  format: typeof CONFIG_FORMAT;
  version: typeof CONFIG_VERSION;
  exportedAt: string;
  connections: { id: string; name: string; kind: string }[];
  channels: Omit<ChannelInput, "url" | "pagerduty">[];
  thresholds: { connectionId: string; connection: HealthThresholds | null; apis: { apiId: string; thresholds: HealthThresholds }[] }[];
  functionApps: Scoped<FunctionAppInput>[];
  probes: ExportedProbe[];
  rules: Scoped<WatchRuleInput & { channelNames: string[] }>[];
  maintenances: Scoped<MaintenanceInput>[];
  users: ExportedUser[];
};

export type SectionReport = { created: number; updated: number; skipped: number };
export type ImportReport = { dryRun: boolean; sections: Partial<Record<ConfigSection, SectionReport>>; warnings: string[] };

/** Validation de chaque élément avec les mêmes règles que les formulaires (fournie par les routes). */
export type ImportValidators = {
  channel: (x: unknown) => ChannelInput;
  thresholds: (x: unknown) => HealthThresholds;
  functionApp: (x: unknown) => FunctionAppInput;
  probe: (x: unknown) => Omit<SyntheticProbeInput, "connectionId">;
  rule: (x: unknown) => WatchRuleInput;
  maintenance: (x: unknown) => MaintenanceInput;
  user: (x: unknown) => ExportedUser;
};

export type ImportOptions = {
  sections: ConfigSection[];
  connectionMap: Record<string, string>; // id de connexion du fichier → id de connexion de cette instance ("" = ignorer)
  dryRun: boolean;
};

type Repos = {
  connections: ConnectionRepo;
  channels: ChannelRepo;
  thresholds: ThresholdRepo;
  functionApps: FunctionAppRepo;
  probes?: SyntheticProbeRepo;
  rules: WatchRuleRepo;
  maintenances: MaintenanceRepo;
  users?: UserRepo;
};

const stripThreshold = (t: ThresholdDto): HealthThresholds => {
  const { custom: _c, scope: _s, ...rest } = t;
  return rest;
};

const firstIssue = (e: unknown) => {
  const issues = (e as { issues?: { path: (string | number)[]; message: string }[] })?.issues;
  if (issues?.length) return `${issues[0]!.path.join(".") || "élément"} : ${issues[0]!.message}`;
  return e instanceof Error ? e.message : String(e);
};

/** Retire identifiants, paramètres de requête et ancre d'une URL : ils peuvent contenir un jeton. */
export function stripUrlSecrets(raw: string): string {
  try {
    const u = new URL(raw);
    u.username = "";
    u.password = "";
    u.search = "";
    u.hash = "";
    return u.toString();
  } catch {
    return raw.split(/[?#]/)[0] ?? raw;
  }
}

export class ConfigTransfer {
  constructor(
    private db: DatabaseSync,
    private r: Repos,
  ) {}

  export(): ConfigExport {
    const { connections, channels, thresholds, functionApps, probes, rules, maintenances, users } = this.r;
    const conns = connections.list();
    const channelList = channels.list();
    const channelName = new Map(channelList.map((c) => [c.id, c.name]));
    const now = Date.now();

    return {
      format: CONFIG_FORMAT,
      version: CONFIG_VERSION,
      exportedAt: new Date().toISOString(),
      connections: conns.map((c) => ({ id: c.id, name: c.name, kind: c.kind })),
      // Jamais d'URL de webhook ni de secret (mot de passe SMTP, clé API, routing key, en-tête d'auth, HMAC).
      channels: channelList.map((c) => ({
        name: c.name,
        kind: c.kind,
        minSeverity: c.minSeverity,
        enabled: c.enabled,
        notifyIncidents: c.notifyIncidents,
        notifyRecovery: c.notifyRecovery,
        notifyChanges: c.notifyChanges,
        connectionFilter: c.connectionFilter,
        apiFilter: c.apiFilter,
        schedule: c.schedule,
        groupThreshold: c.groupThreshold,
        ...(c.emailConfig ? { email: { ...c.emailConfig } } : {}),
        ...(c.freshserviceConfig ? { freshservice: { ...c.freshserviceConfig } } : {}),
        ...(c.teamsConfig ? { teams: { ...c.teamsConfig } } : {}),
        ...(c.webhookConfig ? { webhook: { authHeaderName: c.webhookConfig.authHeaderName, customHeaders: c.webhookConfig.customHeaders } } : {}),
      })),
      thresholds: conns
        .map((c) => {
          const t = thresholds.get(c.id);
          return {
            connectionId: c.id,
            connection: t.custom ? stripThreshold(t) : null,
            apis: thresholds.listApiOverrides(c.id).map((o) => ({ apiId: o.apiId, thresholds: stripThreshold(o.thresholds) })),
          };
        })
        .filter((t) => t.connection || t.apis.length),
      functionApps: conns.flatMap((c) => functionApps.list(c.id).map((f) => ({ connectionId: c.id, name: f.name, resourceId: f.resourceId, apiIds: f.apiIds }))),
      // Les en-têtes de sonde peuvent contenir des jetons : seuls leurs noms sont exportés.
      probes: probes
        ? conns.flatMap((c) =>
            probes.list(c.id).map((p) => ({
              connectionId: c.id,
              apiId: p.apiId,
              name: p.name,
              url: stripUrlSecrets(p.url),
              method: p.method,
              expectedStatus: p.expectedStatus,
              maxLatencyMs: p.maxLatencyMs,
              intervalSeconds: p.intervalSeconds,
              timeoutMs: p.timeoutMs,
              enabled: p.enabled,
              headerKeys: p.headerKeys,
            })),
          )
        : [],
      rules: conns.flatMap((c) =>
        rules.list(c.id).map((r) => ({
          connectionId: c.id,
          name: r.name,
          family: r.family,
          metric: r.metric,
          target: r.target,
          apiId: r.apiId,
          operator: r.operator,
          threshold: r.threshold,
          windowRange: r.windowRange,
          severity: r.severity,
          notifyTeams: r.notifyTeams,
          channelIds: [],
          channelNames: r.channelIds.map((id) => channelName.get(id)).filter((n): n is string => Boolean(n)),
          confirmChecks: r.confirmChecks,
          cooldownMinutes: r.cooldownMinutes,
          schedule: r.schedule,
          runbookUrl: r.runbookUrl,
          customMessage: r.customMessage,
          enabled: r.enabled,
        })),
      ),
      // Seules les maintenances en cours ou à venir ont un sens dans un autre environnement.
      maintenances: conns.flatMap((c) =>
        maintenances
          .list(c.id)
          .filter((m) => Date.parse(m.endsAt) > now)
          .map((m) => ({ connectionId: c.id, apiId: m.apiId, reason: m.reason, startsAt: m.startsAt, endsAt: m.endsAt })),
      ),
      // Comptes démo exclus ; les sessions ne sont jamais exportées.
      users: (users?.list() ?? [])
        .filter((u) => u.provider !== "demo")
        .map((u) => ({ email: u.email, displayName: u.displayName, role: u.role, allowedConnections: u.allowedConnections, active: u.active })),
    };
  }

  import(config: ConfigExport, opts: ImportOptions, v: ImportValidators): ImportReport {
    const report: ImportReport = { dryRun: opts.dryRun, sections: {}, warnings: [] };
    const want = new Set(opts.sections);
    const known = new Set(this.r.connections.list().map((c) => c.id));
    const sourceName = new Map(config.connections.map((c) => [c.id, c.name]));

    // Connexion cible d'un élément du fichier ; undefined = connexion non associée (élément ignoré).
    const target = (sourceId: string): string | undefined => {
      const mapped = opts.connectionMap[sourceId];
      if (mapped === "") return undefined;
      const id = mapped ?? sourceId;
      return known.has(id) ? id : undefined;
    };
    const unmapped = new Set<string>();
    const noTarget = (sourceId: string) => unmapped.add(sourceName.get(sourceId) ?? sourceId);

    const section = (name: ConfigSection) => (report.sections[name] ??= { created: 0, updated: 0, skipped: 0 });
    const skip = (name: ConfigSection, label: string, e: unknown) => {
      section(name).skipped++;
      report.warnings.push(`${label} ignoré — ${firstIssue(e)}`);
    };

    this.db.exec("BEGIN");
    try {
      // 1. Canaux d'abord : les règles y font référence par nom.
      if (want.has("channels")) {
        for (const raw of config.channels ?? []) {
          const label = `Canal « ${(raw as { name?: string }).name ?? "?"} »`;
          try {
            const input = v.channel({ ...raw, url: undefined });
            input.connectionFilter = (input.connectionFilter ?? []).map(target).filter((id): id is string => Boolean(id));
            const existing = this.r.channels.list().find((c) => c.name === input.name);
            if (existing) {
              if (existing.kind !== input.kind) throw new Error(`existe déjà avec un autre type (${existing.kind})`);
              this.r.channels.update(existing.id, { ...input, enabled: existing.enabled });
              section("channels").updated++;
            } else {
              this.r.channels.create({ ...input, enabled: false }, channelHost(input));
              section("channels").created++;
              report.warnings.push(`${label} créé suspendu : saisissez son URL ou son secret, puis réactivez-le.`);
            }
          } catch (e) {
            skip("channels", label, e);
          }
        }
      }

      if (want.has("thresholds")) {
        for (const t of config.thresholds ?? []) {
          const conn = target(t.connectionId);
          if (!conn) {
            noTarget(t.connectionId);
            section("thresholds").skipped += (t.connection ? 1 : 0) + t.apis.length;
            continue;
          }
          if (t.connection) {
            try {
              this.r.thresholds.set(conn, v.thresholds(t.connection));
              section("thresholds").updated++;
            } catch (e) {
              skip("thresholds", `Seuils de « ${sourceName.get(t.connectionId)} »`, e);
            }
          }
          for (const a of t.apis) {
            try {
              this.r.thresholds.setForApi(conn, a.apiId, v.thresholds(a.thresholds));
              section("thresholds").updated++;
            } catch (e) {
              skip("thresholds", `Seuils de l'API ${a.apiId}`, e);
            }
          }
        }
      }

      if (want.has("functionApps")) {
        for (const raw of config.functionApps ?? []) {
          const conn = target(raw.connectionId);
          if (!conn) {
            noTarget(raw.connectionId);
            section("functionApps").skipped++;
            continue;
          }
          try {
            const input = v.functionApp(raw);
            const existing = this.r.functionApps.list(conn).find((f) => f.name === input.name);
            if (existing) {
              this.r.functionApps.update(existing.id, input);
              section("functionApps").updated++;
            } else {
              this.r.functionApps.create(conn, input);
              section("functionApps").created++;
            }
          } catch (e) {
            skip("functionApps", `Function App « ${raw.name} »`, e);
          }
        }
      }

      if (want.has("probes") && this.r.probes) {
        for (const raw of config.probes ?? []) {
          const conn = target(raw.connectionId);
          if (!conn) {
            noTarget(raw.connectionId);
            section("probes").skipped++;
            continue;
          }
          try {
            const { headerKeys = [], ...rest } = raw;
            const input = v.probe(rest);
            const existing = this.r.probes.list(conn).find((p) => p.name === input.name);
            if (existing) {
              this.r.probes.update(existing.id, input); // en-têtes existants conservés
              section("probes").updated++;
            } else {
              this.r.probes.create({ ...input, connectionId: conn });
              section("probes").created++;
              if (headerKeys.length) report.warnings.push(`Sonde « ${input.name} » : en-têtes à ressaisir (${headerKeys.join(", ")}).`);
            }
          } catch (e) {
            skip("probes", `Sonde « ${raw.name} »`, e);
          }
        }
      }

      if (want.has("rules")) {
        const channelByName = new Map(this.r.channels.list().map((c) => [c.name, c.id]));
        for (const raw of config.rules ?? []) {
          const conn = target(raw.connectionId);
          if (!conn) {
            noTarget(raw.connectionId);
            section("rules").skipped++;
            continue;
          }
          try {
            const { channelNames = [], connectionId: _src, ...rest } = raw;
            const missing = channelNames.filter((n) => !channelByName.has(n));
            if (missing.length) report.warnings.push(`Règle « ${raw.name} » : canal introuvable (${missing.join(", ")}).`);
            const input = v.rule({ ...rest, channelIds: channelNames.map((n) => channelByName.get(n)).filter(Boolean) });
            const existing = this.r.rules.list(conn).find((r) => r.name === input.name);
            if (existing) {
              this.r.rules.update(existing.id, input);
              section("rules").updated++;
            } else {
              this.r.rules.create(conn, input);
              section("rules").created++;
            }
          } catch (e) {
            skip("rules", `Règle « ${raw.name} »`, e);
          }
        }
      }

      if (want.has("maintenances")) {
        const now = Date.now();
        for (const raw of config.maintenances ?? []) {
          const conn = target(raw.connectionId);
          if (!conn) {
            noTarget(raw.connectionId);
            section("maintenances").skipped++;
            continue;
          }
          try {
            const input = v.maintenance(raw);
            if (Date.parse(input.endsAt) <= now) {
              section("maintenances").skipped++; // déjà terminée : sans objet
              continue;
            }
            const apiId = input.apiId || null;
            const dup = this.r.maintenances.list(conn).some((m) => m.apiId === apiId && m.startsAt === input.startsAt && m.reason === input.reason);
            if (dup) {
              section("maintenances").skipped++;
              continue;
            }
            this.r.maintenances.create(conn, { ...input, apiId });
            section("maintenances").created++;
          } catch (e) {
            skip("maintenances", `Maintenance « ${raw.reason} »`, e);
          }
        }
      }

      if (want.has("users") && this.r.users) {
        for (const raw of config.users ?? []) {
          try {
            const input = v.user(raw);
            const allowedConnections = input.allowedConnections.map(target).filter((id): id is string => Boolean(id));
            const existing = this.r.users.getByEmail(input.email);
            if (existing) {
              this.r.users.update(existing.id, { displayName: input.displayName, role: input.role, allowedConnections, active: input.active });
              section("users").updated++;
            } else {
              this.r.users.create({ ...input, allowedConnections, provider: "microsoft" });
              section("users").created++;
            }
          } catch (e) {
            skip("users", `Utilisateur « ${(raw as { email?: string }).email ?? "?"} »`, e);
          }
        }
      }

      if (unmapped.size) {
        report.warnings.unshift(`Connexion(s) non associée(s), éléments ignorés : ${[...unmapped].join(", ")}.`);
      }
      this.db.exec(opts.dryRun ? "ROLLBACK" : "COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return report;
  }
}

/** Hôte affiché pour un canal importé (l'URL n'étant jamais exportée). */
function channelHost(input: ChannelInput): string {
  if (input.kind === "email" && input.email) return `${input.email.smtpHost}:${input.email.smtpPort} (${input.email.to.length} dest.)`;
  if (input.kind === "freshservice" && input.freshservice?.domain) return input.freshservice.domain;
  if (input.kind === "pagerduty") return "events.pagerduty.com";
  return "(URL à saisir)";
}
