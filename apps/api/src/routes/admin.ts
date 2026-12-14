import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AuditCategory, AuditRepo } from "../audit.js";
import { resolvePrincipal, resolveRequestPrincipal } from "../auth.js";
import type { ChannelInput, ChannelRepo } from "../channels.js";
import { APP_INSIGHTS_RESOURCE_ID, type FunctionAppRepo } from "../functionApps.js";
import { config, isDemoLoginEnabled, isMicrosoftSsoConfigured, isProduction } from "../config.js";
import type { ConnectionInput, ConnectionRepo } from "../connections.js";
import { HttpError } from "../errors.js";
import { ERROR_CODE_TOKEN_RE } from "../httpCodes.js";
import { isValidIpEntry, MAX_ALLOWED_IPS, normalizeIpList } from "../ipFilter.js";
import type { IncidentRepo } from "../incidents.js";
import type { MaintenanceRepo } from "../maintenances.js";
import { LogAnalyticsService, type HistoryInfo } from "../services/logs.service.js";
import { assertAllowedChannelUrl, assertValidFreshserviceDomain, PAGERDUTY_EVENTS_URL, type TeamsNotifier } from "../notify.js";
import { runSyntheticProbe, type SyntheticProbeRepo } from "../probes.js";
import type { StatusShareRepo } from "../rollups.js";
import { evaluateRule } from "../ruleEngine.js";
import { FAMILY_METRICS, type RuleMetric, type WatchRuleInput, type WatchRuleRepo } from "../rules.js";
import type { MetricsRegistry } from "../services/registry.js";
import { createRateLimiter } from "../rateLimit.js";
import { validateAlertSchedule } from "../schedule.js";
import { validateSmtpConfig } from "../smtp.js";
import { buildTeamsPreview, normalizeTeamsConfig, parseMention } from "../teamsCard.js";
import { CONFIG_FORMAT, CONFIG_SECTIONS, CONFIG_VERSION, type ConfigExport, type ConfigTransfer } from "../configTransfer.js";
import { buildFreshservicePreview, CUSTOM_FIELD_KEY_RE, MAX_CUSTOM_FIELDS, normalizeFsCustomization } from "../freshserviceCustom.js";
import type { SsoSettingsRepo } from "../ssoSettings.js";
import type { ThresholdRepo } from "../thresholds.js";
import { canAccessConnection, hasPermission, ROLE_PERMISSIONS, type Permission, type UserRepo } from "../users.js";

const GUID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "GUID attendu");

const allowedIpsSchema = z
  .array(z.string().trim().refine((s) => isValidIpEntry(s), "Adresse IP ou plage CIDR invalide"))
  .max(MAX_ALLOWED_IPS)
  .transform((a) => normalizeIpList(a));

const inputSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    kind: z.enum(["loganalytics"]).default("loganalytics"),
    enabled: z.boolean().default(true),
    workspaceId: GUID.optional(),
    activityWorkspaceId: GUID.optional(), // si le journal d'activité arrive dans un autre workspace
    auth: z.enum(["host", "service_principal"]).default("host"),
    tenantId: GUID.optional(),
    clientId: GUID.optional(),
    clientSecret: z.string().min(1).max(512).optional(),
    allowedIps: allowedIpsSchema.optional(),
  })
  .superRefine((v, ctx) => {
    if (!v.workspaceId) ctx.addIssue({ code: "custom", path: ["workspaceId"], message: "Workspace ID requis" });
    if (v.auth === "service_principal") {
      if (!v.tenantId) ctx.addIssue({ code: "custom", path: ["tenantId"], message: "Tenant ID requis" });
      if (!v.clientId) ctx.addIssue({ code: "custom", path: ["clientId"], message: "Client ID requis" });
    }
  });

function normalize(v: z.infer<typeof inputSchema>): ConnectionInput {
  if (v.auth === "host") return { name: v.name, kind: v.kind, auth: "host", workspaceId: v.workspaceId, activityWorkspaceId: v.activityWorkspaceId, enabled: v.enabled };
  return v;
}

const sha = (s: string) => createHash("sha256").update(s).digest();

function checkPermission(
  req: FastifyRequest,
  users: UserRepo | undefined,
  ssoSettings: SsoSettingsRepo | undefined,
  perm: Permission,
) {
  const rt = ssoSettings?.getRuntime();
  const adminGroup = rt?.adminGroup ?? config.ENTRA_ADMIN_GROUP;
  const authReq = rt?.authRequired ?? config.AUTH_REQUIRED;

  const principal = users ? resolveRequestPrincipal(req, users, adminGroup ?? undefined) : null;
  if (principal) {
    if (!hasPermission(principal.role, perm)) {
      throw new HttpError(403, `Droits insuffisants (${principal.displayName}, rôle ${principal.role})`);
    }
    return principal;
  }

  if (!users) {
    const sso = resolvePrincipal(req, adminGroup ?? undefined);
    if (sso) {
      if (sso.role === "admin" && hasPermission("admin", perm)) return null;
      throw new HttpError(403, `Accès réservé aux administrateurs (${sso.user ?? "lecteur"})`);
    }
  }

  const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
  if (config.ADMIN_TOKEN && timingSafeEqual(sha(given), sha(config.ADMIN_TOKEN))) {
    return null;
  }

  if (authReq) {
    throw new HttpError(401, "Authentification requise");
  }
  if (!config.ADMIN_TOKEN) {
    // Sans jeton ni SSO, l'administration n'est ouverte qu'en développement local.
    if (isProduction) throw new HttpError(503, "Administration désactivée: définir ADMIN_TOKEN ou activer Entra ID");
    return null;
  }
  throw new HttpError(401, "Jeton d'administration invalide");
}

function assertConnectionAccess(
  req: FastifyRequest,
  users: UserRepo | undefined,
  ssoSettings: SsoSettingsRepo | undefined,
  connectionId: string,
) {
  if (!users) return;
  const adminGroup = ssoSettings?.getRuntime().adminGroup ?? config.ENTRA_ADMIN_GROUP;
  const principal = resolveRequestPrincipal(req, users, adminGroup ?? undefined);
  if (principal && !canAccessConnection(principal.allowedConnections, connectionId)) {
    throw new HttpError(403, "Accès refusé pour cette connexion");
  }
}

function resolveActorName(req: FastifyRequest, users?: UserRepo, ssoSettings?: SsoSettingsRepo): string {
  const adminGroup = ssoSettings?.getRuntime().adminGroup ?? config.ENTRA_ADMIN_GROUP;
  if (users) {
    try {
      const p = resolveRequestPrincipal(req, users, adminGroup ?? undefined);
      if (p) return p.email ? `${p.displayName} (${p.email})` : p.displayName;
    } catch {
      // ignore
    }
  }
  return req.headers.authorization?.startsWith("Bearer ") ? "Jeton Admin" : "Opérateur";
}

function logAction(
  req: FastifyRequest,
  opts: {
    audit?: AuditRepo;
    users?: UserRepo;
    ssoSettings?: SsoSettingsRepo;
    category: AuditCategory;
    action: string;
    targetType?: string | null;
    targetId?: string | null;
    targetName?: string | null;
    summary: string;
    status?: "ok" | "error";
    meta?: Record<string, unknown> | null;
  },
) {
  if (!opts.audit) return;
  const adminGroup = opts.ssoSettings?.getRuntime().adminGroup ?? config.ENTRA_ADMIN_GROUP;
  let principal = null;
  if (opts.users) {
    try {
      principal = resolveRequestPrincipal(req, opts.users, adminGroup ?? undefined);
    } catch {
      principal = null;
    }
  }
  const hasBearer = Boolean(req.headers.authorization?.startsWith("Bearer "));
  opts.audit.record({
    actorEmail: principal?.email ?? null,
    actorName: principal?.displayName ?? (hasBearer ? "Jeton Admin" : "Dev local"),
    actorRole: principal?.role ?? "admin",
    authMode: principal?.authMode ?? (hasBearer ? "token" : "open"),
    ip: req.ip ?? null,
    category: opts.category,
    action: opts.action,
    targetType: opts.targetType ?? null,
    targetId: opts.targetId ?? null,
    targetName: opts.targetName ?? null,
    summary: opts.summary,
    status: opts.status ?? "ok",
    meta: opts.meta ?? null,
  });
}

const headerNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9-]+$/, "Nom d'en-tête HTTP invalide");

const scheduleSchema = z
  .object({
    enabled: z.boolean(),
    timezone: z.string().trim().min(1).max(64).default("Europe/Paris"),
    days: z.array(z.number().int().min(1).max(7)).max(7).default([1, 2, 3, 4, 5]),
    startTime: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Heure attendue : HH:MM"),
    endTime: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Heure attendue : HH:MM"),
    bypassOnDown: z.boolean().optional().default(true),
  })
  .transform((v) => validateAlertSchedule(v))
  .nullable()
  .optional();

const runbookUrlSchema = z
  .string()
  .trim()
  .max(512)
  .url("URL de runbook invalide")
  .refine((u) => /^https?:\/\//i.test(u), "L'URL du runbook doit utiliser http:// ou https://")
  .nullable()
  .optional()
  .or(z.literal(""));

const teamsCustomSchema = z.object({
  titleTemplate: z.string().max(200).nullable().optional(),
  headerText: z.string().max(1000).nullable().optional(),
  footerText: z.string().max(1000).nullable().optional(),
  mentions: z
    .array(z.string().trim().max(200).refine((m) => parseMention(m) !== null, "Mention invalide (attendu : e-mail ou « Nom <e-mail> »)"))
    .max(20)
    .optional()
    .default([]),
  mentionOnRecovery: z.boolean().optional().default(false),
});

const fsLevelSchema = z.object({
  priority: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  urgency: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  impact: z.union([z.literal(1), z.literal(2), z.literal(3)]),
});
const optId = z.coerce.number().int().positive().nullable().optional();
const optText = z.string().trim().max(255).nullable().optional();
// Personnalisation des tickets (objet, introduction, priorités, classification, champs personnalisés).
const fsCustomSchema = {
  subjectTemplate: z.string().max(250).nullable().optional(),
  descriptionIntro: z.string().max(2000).nullable().optional(),
  priorityMap: z.object({ down: fsLevelSchema, degraded: fsLevelSchema, info: fsLevelSchema }).optional(),
  ticketType: z.enum(["Incident", "Service Request"]).nullable().optional(),
  category: optText,
  subCategory: optText,
  itemCategory: optText,
  departmentId: optId,
  workspaceId: optId,
  responderId: optId,
  customFields: z
    .record(z.string(), z.string().max(500))
    .optional()
    .refine(
      (rec) => !rec || (Object.keys(rec).length <= MAX_CUSTOM_FIELDS && Object.keys(rec).every((k) => CUSTOM_FIELD_KEY_RE.test(k))),
      `Champs personnalisés invalides (${MAX_CUSTOM_FIELDS} max, nom : lettres, chiffres et _)`,
    ),
};

const channelSchema = z.object({
  name: z.string().trim().min(1).max(60),
  kind: z.enum(["teams", "slack", "discord", "pagerduty", "freshservice", "email", "webhook"]).default("teams"),
  url: z.string().trim().max(2048).optional(), // absent à la modification = on garde l'ancienne
  minSeverity: z.enum(["degraded", "down"]).default("degraded"),
  enabled: z.boolean().default(true),
  notifyIncidents: z.boolean().default(true),
  notifyRecovery: z.boolean().default(true),
  notifyChanges: z.boolean().default(false),
  connectionFilter: z.array(z.string().max(64)).max(50).default([]).transform((a) => [...new Set(a)]),
  apiFilter: z.array(z.string().regex(/^[\w.\-]{1,128}$/)).max(50).default([]).transform((a) => [...new Set(a)]),
  schedule: scheduleSchema,
  // Regrouper les alertes simultanées à partir de N API (0 = désactivé).
  groupThreshold: z.coerce.number().int().min(0).max(50).refine((n) => n === 0 || n >= 2, "Regroupement : 0 (désactivé) ou au moins 2 API").optional(),
  email: z
    .object({
      smtpHost: z.string().trim().min(1).max(255),
      smtpPort: z.coerce.number().int().min(1).max(65535).default(587),
      smtpSecurity: z.enum(["starttls", "tls", "none"]).default("starttls"),
      smtpUser: z.string().trim().max(160).nullable().optional(),
      smtpPass: z.string().max(512).nullable().optional(),
      clearSmtpPass: z.boolean().optional().default(false),
      from: z.string().trim().email("Adresse expéditeur invalide").max(254),
      to: z.array(z.string().trim().email("Adresse destinataire invalide").max(254)).min(1).max(20),
    })
    .optional(),
  pagerduty: z
    .object({
      routingKey: z.string().trim().max(128).nullable().optional(),
    })
    .optional(),
  freshservice: z
    .object({
      mode: z.enum(["tickets_v2", "webhook"]).default("tickets_v2"),
      domain: z.string().trim().max(128).nullable().optional(),
      apiKey: z.string().trim().max(256).nullable().optional(),
      clearApiKey: z.boolean().optional().default(false),
      requesterEmail: z.string().trim().email("Adresse demandeur Freshservice invalide").max(254).nullable().optional().or(z.literal("")),
      groupId: z.coerce.number().int().positive().nullable().optional(),
      autoResolve: z.boolean().optional().default(true),
      tags: z.array(z.string().trim().min(1).max(40)).max(10).optional().default([]),
      ...fsCustomSchema,
    })
    .optional(),
  webhook: z
    .object({
      authHeaderName: headerNameSchema.nullable().optional().or(z.literal("")),
      authHeaderValue: z.string().max(512).nullable().optional(),
      clearAuthHeader: z.boolean().optional().default(false),
      hmacSecret: z.string().max(512).nullable().optional(),
      clearHmacSecret: z.boolean().optional().default(false),
      customHeaders: z
        .record(z.string(), z.string())
        .optional()
        .refine((rec) => {
          if (!rec) return true;
          const entries = Object.entries(rec);
          if (entries.length > 15) return false;
          return entries.every(
            ([k, v]) => /^[A-Za-z0-9-]{1,64}$/.test(k) && v.length <= 512 && !/[\r\n\0]/.test(k) && !/[\r\n\0]/.test(v),
          );
        }, "En-têtes personnalisés invalides"),
    })
    .optional(),
  teams: teamsCustomSchema.optional(),
});

function validateAndComputeChannelHost(
  input: z.infer<typeof channelSchema>,
  existing?: { kind: string; hasUrl: boolean; hasSecret: boolean },
): { channelInput: ChannelInput; host: string | undefined } {
  if (input.kind === "email") {
    if (!input.email) throw new HttpError(400, "Configuration SMTP requise pour un canal e-mail");
    const valid = validateSmtpConfig({
      host: input.email.smtpHost,
      port: input.email.smtpPort,
      security: input.email.smtpSecurity,
      user: input.email.smtpUser,
      pass: input.email.smtpPass,
      from: input.email.from,
      to: input.email.to,
    });
    const host = `${valid.host}:${valid.port} (${valid.to.length} dest.)`;
    return {
      channelInput: {
        ...input,
        url: undefined,
        email: { ...input.email, smtpHost: valid.host, from: valid.from, to: valid.to },
      },
      host,
    };
  }

  if (input.kind === "pagerduty") {
    const rk = input.pagerduty?.routingKey?.trim();
    const hasExistingKey = existing?.kind === "pagerduty" && existing.hasSecret;
    if (!rk && !hasExistingKey) {
      throw new HttpError(400, "Clé d'intégration (routing key) PagerDuty requise");
    }
    if (rk && !/^[a-zA-Z0-9]{20,64}$/.test(rk)) {
      throw new HttpError(400, "Clé PagerDuty invalide (20 à 64 caractères alphanumériques attendus)");
    }
    return {
      channelInput: { ...input, url: undefined },
      host: new URL(PAGERDUTY_EVENTS_URL).hostname,
    };
  }

  if (input.kind === "freshservice") {
    const fs = input.freshservice;
    if (!fs) throw new HttpError(400, "Configuration Freshservice requise");
    if (fs.mode === "tickets_v2") {
      const domain = assertValidFreshserviceDomain(fs.domain ?? "");
      if (!fs.requesterEmail) throw new HttpError(400, "E-mail du demandeur requis pour créer des tickets Freshservice");
      const hasKey = Boolean(fs.apiKey?.trim()) || (existing?.kind === "freshservice" && existing.hasSecret && !fs.clearApiKey);
      if (!hasKey) throw new HttpError(400, "Clé API Freshservice requise");
      return {
        channelInput: {
          ...input,
          url: undefined,
          freshservice: {
            ...fs,
            domain,
            requesterEmail: fs.requesterEmail || null,
          },
        },
        host: domain,
      };
    }
    // mode === "webhook" (Workflow Automator / Alert Management)
    const needsUrl = !existing || existing.kind !== "freshservice" || !existing.hasUrl;
    if (needsUrl && !input.url) throw new HttpError(400, "URL Webhook Freshservice requise");
    const host = input.url
      ? assertAllowedChannelUrl(input.url, "webhook", config.WEBHOOK_ALLOWED_HOSTS).hostname
      : undefined;
    const domain = fs.domain?.trim() ? assertValidFreshserviceDomain(fs.domain) : "";
    return {
      channelInput: {
        ...input,
        freshservice: {
          ...fs,
          domain,
          requesterEmail: fs.requesterEmail || null,
        },
      },
      host,
    };
  }

  // teams, slack, discord, webhook
  const needsUrl = !existing || existing.kind === "email" || existing.kind === "pagerduty" || !existing.hasUrl;
  if (needsUrl && !input.url) {
    throw new HttpError(400, "URL du webhook requise");
  }
  const host = input.url
    ? assertAllowedChannelUrl(input.url, input.kind, config.WEBHOOK_ALLOWED_HOSTS).hostname
    : undefined;
  return {
    channelInput: {
      ...input,
      webhook: input.webhook
        ? {
            ...input.webhook,
            authHeaderName: input.webhook.authHeaderName || null,
          }
        : undefined,
    },
    host,
  };
}

const maintenanceSchema = z
  .object({
    apiId: z.string().trim().regex(/^[\w.\-]{1,128}$/).nullable().optional().or(z.literal("")),
    reason: z.string().trim().min(1).max(160),
    startsAt: z.string().datetime(),
    endsAt: z.string().datetime(),
  })
  .refine((v) => Date.parse(v.endsAt) > Date.parse(v.startsAt), {
    message: "La date de fin doit être postérieure au début",
    path: ["endsAt"],
  });

const functionAppSchema = z.object({
  name: z.string().trim().regex(/^[\w.-]{1,60}$/, "Nom de Function App invalide"),
  resourceId: z.string().trim().regex(APP_INSIGHTS_RESOURCE_ID, "Identifiant de ressource Application Insights attendu"),
  apiIds: z.array(z.string().regex(/^[\w.\-]{1,128}$/)).max(50).default([]).transform((a) => [...new Set(a)]),
});

const thresholdsSchema = z
  .object({
    downErrorRate: z.number().min(0.001).max(1),
    degradedErrorRate: z.number().min(0.0001).max(1),
    degradedP95Ms: z.number().int().min(50).max(60_000),
    trafficDropRatio: z.number().min(0.01).max(0.99),
    sloTarget: z.number().min(0.8).max(0.99999),
    errorCodes: z.array(z.string().regex(ERROR_CODE_TOKEN_RE, "Code HTTP invalide")).max(20).optional().default(["5xx"]),
    ignoredCodes: z.array(z.number().int().min(100).max(599)).max(30).optional().default([]),
    allowedIps: allowedIpsSchema.optional().default([]),
    enableErrors: z.boolean().optional().default(true),
    enableLatency: z.boolean().optional().default(true),
    enableTrafficDrop: z.boolean().optional().default(true),
    enableSilence: z.boolean().optional().default(true),
    enableOperationErrors: z.boolean().optional().default(true),
    confirmChecks: z.number().int().min(1).max(20).nullable().optional().default(null),
    resolveChecks: z.number().int().min(1).max(20).nullable().optional().default(null),
    runbookUrl: runbookUrlSchema,
    customMessage: z.string().trim().max(300).nullable().optional(),
    dynamicBaseline: z.boolean().optional().default(false),
    dynamicFactor: z.number().min(1.2).max(20).optional().default(3),
    dynamicMinP95Ms: z.number().int().min(0).max(60_000).optional().default(300),
  })
  .refine((v) => v.degradedErrorRate < v.downErrorRate, {
    message: "Le seuil dégradé doit être inférieur au seuil de panne",
    path: ["degradedErrorRate"],
  });

// Sonde synthétique (formulaire et import de configuration).
const probeSchema = z.object({
  apiId: z.string().trim().regex(/^[\w.\-]{1,128}$/, "Identifiant API invalide"),
  name: z.string().trim().min(1).max(80),
  url: z.string().trim().url("URL de sonde invalide").max(512),
  method: z.enum(["GET", "HEAD", "POST"]).default("GET"),
  headers: z.record(headerNameSchema, z.string().max(512)).optional(),
  clearHeaders: z.boolean().optional(),
  expectedStatus: z.coerce.number().int().min(100).max(599).default(200),
  maxLatencyMs: z.coerce.number().int().min(50).max(60_000).default(3000),
  intervalSeconds: z.coerce.number().int().min(30).max(3600).default(60),
  timeoutMs: z.coerce.number().int().min(500).max(30_000).default(5000),
  enabled: z.boolean().default(true),
});

// Utilisateur importé depuis un fichier de configuration.
const importUserSchema = z.object({
  email: z.string().trim().email().max(160),
  displayName: z.string().trim().min(1).max(120),
  role: z.enum(["admin", "operator", "viewer"]),
  allowedConnections: z.array(z.string().max(64)).max(50).optional().default([]),
  active: z.boolean().optional().default(true),
});

const ruleSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    family: z.enum(["apim", "backend", "activity"]),
    metric: z.enum([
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
      "exception_type",
      "dependency_failures",
      "dependency_latency",
      "host_restarts",
      "change_kind",
      "failed_change",
      "azure_operation",
    ]),
    target: z.string().trim().max(120).nullable().optional(),
    apiId: z.string().trim().regex(/^[\w.\-]{1,128}$/).nullable().optional().or(z.literal("")),
    operator: z.enum(["gte", "gt", "lte", "lt"]).optional().default("gte"),
    threshold: z.number().min(0).max(1_000_000),
    windowRange: z.enum(["5m", "15m", "1h", "6h", "24h", "7d"]).default("1h"),
    severity: z.enum(["info", "degraded", "down"]).default("degraded"),
    notifyTeams: z.boolean().default(true),
    channelIds: z.array(z.string().max(64)).max(30).optional().default([]).transform((a) => [...new Set(a)]),
    confirmChecks: z.coerce.number().int().min(1).max(10).optional().default(1),
    cooldownMinutes: z.coerce.number().int().min(0).max(1440).optional().default(0),
    schedule: scheduleSchema,
    runbookUrl: runbookUrlSchema,
    customMessage: z.string().trim().max(300).nullable().optional(),
    enabled: z.boolean().default(true),
  })
  .refine((v) => (FAMILY_METRICS[v.family] as readonly RuleMetric[]).includes(v.metric), {
    message: "Métrique incompatible avec la famille choisie",
    path: ["metric"],
  });

export async function adminRoutes(
  app: FastifyInstance,
  opts: {
    repo: ConnectionRepo;
    registry: MetricsRegistry;
    channels: ChannelRepo;
    teams: TeamsNotifier;
    functionApps: FunctionAppRepo;
    thresholds: ThresholdRepo;
    rules: WatchRuleRepo;
    maintenances: MaintenanceRepo;
    incidents?: IncidentRepo;
    probes?: SyntheticProbeRepo;
    statusShares?: StatusShareRepo;
    users?: UserRepo;
    ssoSettings?: SsoSettingsRepo;
    audit?: AuditRepo;
    configTransfer?: ConfigTransfer;
  },
) {
  const { repo, registry, channels, teams, functionApps, thresholds, rules, maintenances, incidents, probes, statusShares, users, ssoSettings, audit, configTransfer } = opts;
  const idOf = (req: FastifyRequest) => z.object({ id: z.string().max(64) }).parse(req.params).id;

  // Permet à l'interface de savoir comment l'accès est protégé (SSO Microsoft/Entra, démo, jeton, ou ouvert en dev).
  app.get("/api/admin/status", async (req) => {
    const rt = ssoSettings?.getRuntime();
    const adminGroup = rt?.adminGroup ?? config.ENTRA_ADMIN_GROUP;
    const authReq = rt?.authRequired ?? config.AUTH_REQUIRED;
    const msConfigured = rt?.configured ?? isMicrosoftSsoConfigured;
    const demoEnabled = rt?.demoLoginEnabled ?? isDemoLoginEnabled;

    let principal = null;
    if (users) {
      try {
        principal = resolveRequestPrincipal(req, users, adminGroup ?? undefined);
      } catch {
        principal = null;
      }
    } else {
      const sso = resolvePrincipal(req, adminGroup ?? undefined);
      if (sso) {
        principal = {
          id: null,
          email: null,
          displayName: sso.user ?? "utilisateur-entra",
          role: sso.role,
          permissions: ROLE_PERMISSIONS[sso.role],
          allowedConnections: [],
          authMode: "entra" as const,
        };
      }
    }

    if (principal) {
      return {
        authRequired: false,
        disabled: false,
        authMode: principal.authMode,
        role: principal.role,
        permissions: principal.permissions,
        user: principal.displayName,
        email: principal.email,
        entraConfigured: Boolean(adminGroup) || msConfigured,
        microsoftConfigured: msConfigured,
        demoLoginEnabled: demoEnabled,
      };
    }

    return {
      authRequired: authReq || Boolean(config.ADMIN_TOKEN),
      disabled: !config.ADMIN_TOKEN && isProduction && !msConfigured && !demoEnabled,
      authMode: authReq ? ("microsoft" as const) : config.ADMIN_TOKEN ? ("token" as const) : ("open" as const),
      role: authReq ? ("viewer" as const) : ("admin" as const),
      permissions: authReq ? ([] as const) : ROLE_PERMISSIONS.admin,
      user: null,
      email: null,
      entraConfigured: Boolean(adminGroup) || msConfigured,
      microsoftConfigured: msConfigured,
      demoLoginEnabled: demoEnabled,
    };
  });

  const requirePerm = (perm: Permission) => async (req: FastifyRequest) => {
    checkPermission(req, users, ssoSettings, perm);
  };

  const adminRateLimit = createRateLimiter({ windowMs: 60_000, max: 120, keyPrefix: "admin-general" });
  const testRateLimit = createRateLimiter({ windowMs: 60_000, max: 15, keyPrefix: "admin-test" });

  await app.register(async (secured) => {
    secured.addHook("preHandler", async (req) => {
      await adminRateLimit(req);
      const principal = checkPermission(req, users, ssoSettings, "alerts:write");
      const params = (req.params ?? {}) as { id?: string };
      // Sur une route ciblant une connexion, vérifie aussi les connexions autorisées de l'utilisateur.
      if (
        principal &&
        params.id &&
        req.url.startsWith("/api/admin/connections/") &&
        !canAccessConnection(principal.allowedConnections, params.id)
      ) {
        throw new HttpError(403, "Accès refusé pour cette connexion");
      }
    });

    secured.get("/api/admin/connections", async (req) => {
      const adminGroup = ssoSettings?.getRuntime().adminGroup ?? config.ENTRA_ADMIN_GROUP;
      const principal = users ? resolveRequestPrincipal(req, users, adminGroup ?? undefined) : null;
      const canSeeSecretsMeta = !principal || hasPermission(principal.role, "connections:write");
      return repo
        .list()
        .filter((c) => !principal || canAccessConnection(principal.allowedConnections, c.id))
        .map((c) => {
          const allowedIps = thresholds.get(c.id).allowedIps;
          return canSeeSecretsMeta
            ? { ...c, allowedIps }
            : {
                ...c,
                allowedIps,
                workspaceId: null,
                activityWorkspaceId: null,
                tenantId: null,
                clientId: null,
                lastTest: null,
              };
        });
    });

    secured.post("/api/admin/connections", { preHandler: requirePerm("connections:write") }, async (req, reply) => {
      const parsed = inputSchema.parse(req.body);
      const input = normalize(parsed);
      if (input.auth === "service_principal" && !input.clientSecret) throw new HttpError(400, "Secret client requis");
      const created = repo.create(input);
      if (parsed.allowedIps?.length) {
        thresholds.setAllowedIps(created.id, parsed.allowedIps);
      }
      const allowedIps = thresholds.get(created.id).allowedIps;
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "connection",
        action: "connection.create",
        targetType: "connection",
        targetId: created.id,
        targetName: created.name,
        summary: `Création connexion « ${created.name} » (${created.kind})`,
        meta: { kind: created.kind, auth: created.auth, enabled: created.enabled, allowedIps },
      });
      return reply.code(201).send({ ...created, allowedIps });
    });

    secured.put("/api/admin/connections/:id", { preHandler: requirePerm("connections:write") }, async (req) => {
      const id = idOf(req);
      const existing = repo.get(id);
      if (!existing) throw new HttpError(404, "Connexion introuvable");
      const parsed = inputSchema.parse(req.body);
      const input = normalize(parsed);
      // Passer en service principal exige un secret, sauf s'il est déjà stocké.
      if (input.auth === "service_principal" && !input.clientSecret && !existing.hasSecret) {
        throw new HttpError(400, "Secret client requis");
      }
      const updated = repo.update(id, input);
      if (!updated) throw new HttpError(404, "Connexion introuvable");
      if (parsed.allowedIps !== undefined) {
        thresholds.setAllowedIps(id, parsed.allowedIps);
      }
      const allowedIps = thresholds.get(id).allowedIps;
      registry.invalidate(id);
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "connection",
        action: "connection.update",
        targetType: "connection",
        targetId: id,
        targetName: updated.name,
        summary: `Modification connexion « ${updated.name} »`,
        meta: { kind: updated.kind, auth: updated.auth, enabled: updated.enabled, allowedIps },
      });
      return { ...updated, allowedIps };
    });

    secured.delete("/api/admin/connections/:id", { preHandler: requirePerm("connections:write") }, async (req, reply) => {
      const id = idOf(req);
      const existing = repo.get(id);
      if (!repo.remove(id)) throw new HttpError(404, "Connexion introuvable");
      registry.invalidate(id);
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "connection",
        action: "connection.delete",
        targetType: "connection",
        targetId: id,
        targetName: existing?.name ?? id,
        summary: `Suppression connexion « ${existing?.name ?? id} »`,
      });
      return reply.code(204).send();
    });

    // --- Function Apps d'une connexion ---
    secured.get("/api/admin/connections/:id/function-apps", async (req) => {
      const id = idOf(req);
      if (!repo.get(id)) throw new HttpError(404, "Connexion introuvable");
      return functionApps.list(id);
    });

    secured.post("/api/admin/connections/:id/function-apps", { preHandler: requirePerm("connections:write") }, async (req, reply) => {
      const id = idOf(req);
      if (!repo.get(id)) throw new HttpError(404, "Connexion introuvable");
      const created = functionApps.create(id, functionAppSchema.parse(req.body));
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "function_app",
        action: "function_app.create",
        targetType: "function_app",
        targetId: created.id,
        targetName: created.name,
        summary: `Ajout Function App « ${created.name} »`,
        meta: { connectionId: id, apiIds: created.apiIds },
      });
      return reply.code(201).send(created);
    });

    secured.put("/api/admin/function-apps/:id", { preHandler: requirePerm("connections:write") }, async (req) => {
      const id = idOf(req);
      const existing = functionApps.get(id);
      if (!existing) throw new HttpError(404, "Function App introuvable");
      assertConnectionAccess(req, users, ssoSettings, existing.connectionId);
      const updated = functionApps.update(id, functionAppSchema.parse(req.body));
      if (!updated) throw new HttpError(404, "Function App introuvable");
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "function_app",
        action: "function_app.update",
        targetType: "function_app",
        targetId: updated.id,
        targetName: updated.name,
        summary: `Modification Function App « ${updated.name} »`,
        meta: { apiIds: updated.apiIds },
      });
      return updated;
    });

    secured.delete("/api/admin/function-apps/:id", { preHandler: requirePerm("connections:write") }, async (req, reply) => {
      const id = idOf(req);
      const existing = functionApps.get(id);
      if (!existing) throw new HttpError(404, "Function App introuvable");
      assertConnectionAccess(req, users, ssoSettings, existing.connectionId);
      if (!functionApps.remove(id)) throw new HttpError(404, "Function App introuvable");
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "function_app",
        action: "function_app.delete",
        targetType: "function_app",
        targetId: id,
        targetName: existing.name,
        summary: `Suppression Function App « ${existing.name} »`,
      });
      return reply.code(204).send();
    });

    // Vérifie l'accès à l'Application Insights et mesure ce qu'on y trouve (24 h).
    secured.post("/api/admin/function-apps/:id/test", { preHandler: [testRateLimit, requirePerm("connections:write")] }, async (req) => {
      const fa = functionApps.get(idOf(req));
      if (!fa) throw new HttpError(404, "Function App introuvable");
      assertConnectionAccess(req, users, ssoSettings, fa.connectionId);
      let ok = false;
      let message: string;
      try {
        const svc = registry.build(fa.connectionId);
        const [r] = (await svc?.backend([{ name: fa.name, resourceId: fa.resourceId }], "24h")) ?? [];
        ok = Boolean(r?.ok);
        message = !r
          ? "Connexion introuvable"
          : r.ok
            ? `${r.requests.toLocaleString("fr-FR")} requêtes, ${r.failed} en échec, ${r.exceptions} exceptions sur 24 h · ${r.instances} instance(s)`
            : (r.detail ?? r.error ?? "Échec");
      } catch (e) {
        message = e instanceof Error ? e.message : String(e);
      }
      functionApps.recordTest(fa.id, ok, message);
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "function_app",
        action: "function_app.test",
        targetType: "function_app",
        targetId: fa.id,
        targetName: fa.name,
        summary: `Test Function App « ${fa.name} » : ${ok ? "OK" : "Échec"}`,
        status: ok ? "ok" : "error",
      });
      return { ok, message };
    });

    // --- Canaux de notification (Teams, Slack, Discord, PagerDuty, E-mail, Webhook) ---
    secured.get("/api/admin/channels", { preHandler: requirePerm("channels:write") }, async () => channels.list());

    secured.get("/api/admin/channels/logs", { preHandler: requirePerm("channels:write") }, async (req) => {
      const q = z
        .object({
          channelId: z.string().max(64).optional(),
          status: z.enum(["all", "ok", "error"]).default("all"),
          limit: z.coerce.number().int().min(1).max(200).default(50),
        })
        .parse(req.query);
      return channels.listLogs({
        channelId: q.channelId || undefined,
        ok: q.status === "all" ? undefined : q.status === "ok",
        limit: q.limit,
      });
    });

    secured.post("/api/admin/channels", { preHandler: requirePerm("channels:write") }, async (req, reply) => {
      const input = channelSchema.parse(req.body);
      const { channelInput, host } = validateAndComputeChannelHost(input);
      const created = channels.create(channelInput, host ?? "");
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "channel",
        action: "channel.create",
        targetType: "channel",
        targetId: created.id,
        targetName: created.name,
        summary: `Création canal « ${created.name} » (${created.kind} · ${created.host})`,
        meta: {
          kind: created.kind,
          host: created.host,
          minSeverity: created.minSeverity,
          enabled: created.enabled,
          connectionFilter: created.connectionFilter,
          apiFilter: created.apiFilter,
        },
      });
      return reply.code(201).send(created);
    });

    secured.put("/api/admin/channels/:id", { preHandler: requirePerm("channels:write") }, async (req) => {
      const id = idOf(req);
      const existing = channels.get(id);
      if (!existing) throw new HttpError(404, "Canal introuvable");
      const input = channelSchema.parse(req.body);
      const { channelInput, host } = validateAndComputeChannelHost(input, existing);
      const updated = channels.update(id, channelInput, host);
      if (!updated) throw new HttpError(404, "Canal introuvable");
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "channel",
        action: "channel.update",
        targetType: "channel",
        targetId: id,
        targetName: updated.name,
        summary: `Modification canal « ${updated.name} »`,
        meta: {
          kind: updated.kind,
          host: updated.host,
          minSeverity: updated.minSeverity,
          enabled: updated.enabled,
          connectionFilter: updated.connectionFilter,
          apiFilter: updated.apiFilter,
        },
      });
      return updated;
    });

    // Suspendre / réactiver un canal : les envois automatiques s'arrêtent, la configuration est conservée.
    secured.post("/api/admin/channels/:id/enabled", { preHandler: requirePerm("channels:write") }, async (req) => {
      const id = idOf(req);
      const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
      const updated = channels.setEnabled(id, enabled);
      if (!updated) throw new HttpError(404, "Canal introuvable");
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "channel",
        action: enabled ? "channel.resume" : "channel.suspend",
        targetType: "channel",
        targetId: id,
        targetName: updated.name,
        summary: `${enabled ? "Réactivation" : "Suspension"} du canal « ${updated.name} »`,
        meta: { enabled },
      });
      return updated;
    });

    secured.delete("/api/admin/channels/:id", { preHandler: requirePerm("channels:write") }, async (req, reply) => {
      const id = idOf(req);
      const existing = channels.list().find((c) => c.id === id);
      if (!channels.remove(id)) throw new HttpError(404, "Canal introuvable");
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "channel",
        action: "channel.delete",
        targetType: "channel",
        targetId: id,
        targetName: existing?.name ?? id,
        summary: `Suppression canal « ${existing?.name ?? id} »`,
      });
      return reply.code(204).send();
    });

    // Aperçu de la carte Teams telle qu'elle serait envoyée (même code que l'envoi réel, données d'exemple).
    secured.post("/api/admin/channels/teams-preview", { preHandler: requirePerm("channels:write") }, async (req) => {
      const body = z
        .object({
          sample: z.enum(["down", "degraded", "resolved", "rule", "change", "test"]).default("down"),
          teams: teamsCustomSchema.optional(),
        })
        .parse(req.body);
      const publicUrl = (config.PUBLIC_URL ?? config.WEB_ORIGIN).replace(/\/$/, "");
      return buildTeamsPreview(body.sample, normalizeTeamsConfig(body.teams), publicUrl);
    });

    // Aperçu du ticket Freshservice (ou du JSON Webhook) tel qu'il serait envoyé, avec des données d'exemple.
    secured.post("/api/admin/channels/freshservice-preview", { preHandler: requirePerm("channels:write") }, async (req) => {
      const body = z
        .object({
          sample: z.enum(["down", "degraded", "rule", "test"]).default("down"),
          freshservice: z
            .object({
              mode: z.enum(["tickets_v2", "webhook"]).default("tickets_v2"),
              domain: z.string().trim().max(128).nullable().optional(),
              requesterEmail: z.string().trim().max(254).nullable().optional(),
              groupId: optId,
              tags: z.array(z.string().trim().min(1).max(40)).max(10).optional().default([]),
              ...fsCustomSchema,
            })
            .default({ mode: "tickets_v2", tags: [] }),
        })
        .parse(req.body);
      const f = body.freshservice;
      const publicUrl = (config.PUBLIC_URL ?? config.WEB_ORIGIN).replace(/\/$/, "");
      return buildFreshservicePreview(
        body.sample,
        {
          mode: f.mode,
          domain: f.domain ?? "",
          requesterEmail: f.requesterEmail || null,
          groupId: f.groupId ?? null,
          autoResolve: true,
          tags: f.tags,
          ...normalizeFsCustomization(f),
        },
        publicUrl,
      );
    });

    // Envoie un message de test: l'erreur est renvoyée à l'administrateur pour qu'il corrige le canal.
    secured.post("/api/admin/channels/:id/test", { preHandler: [testRateLimit, requirePerm("channels:write")] }, async (req) => {
      const id = idOf(req);
      const existing = channels.list().find((c) => c.id === id);
      try {
        await teams.sendTest(id, {
          type: "test",
          connectionId: "test",
          connectionName: "Test",
          apiId: "exemple-api",
          health: "down",
          reason: "errors",
          startedAt: new Date().toISOString(),
        });
        logAction(req, {
          audit,
          users,
          ssoSettings,
          category: "channel",
          action: "channel.test",
          targetType: "channel",
          targetId: id,
          targetName: existing?.name ?? id,
          summary: `Test notification canal « ${existing?.name ?? id} » : OK`,
        });
        return { ok: true, message: "Message de test envoyé" };
      } catch (e) {
        if (e instanceof HttpError && e.statusCode === 404) throw e;
        const msg = e instanceof Error ? e.message : String(e);
        logAction(req, {
          audit,
          users,
          ssoSettings,
          category: "channel",
          action: "channel.test",
          targetType: "channel",
          targetId: id,
          targetName: existing?.name ?? id,
          summary: `Test notification canal « ${existing?.name ?? id} » en échec : ${msg.slice(0, 120)}`,
          status: "error",
        });
        return { ok: false, message: msg };
      }
    });

    // Teste la connexion enregistrée et mesure l'historique réellement disponible.
    secured.post("/api/admin/connections/:id/test", { preHandler: [testRateLimit, requirePerm("connections:write")] }, async (req) => {
      const id = idOf(req);
      const conn = repo.get(id);
      if (!conn) throw new HttpError(404, "Connexion introuvable");

      let ok = true;
      let message: string;
      let history: HistoryInfo | null = null;
      try {
        const svc = registry.build(id);
        if (conn.kind === "mock") {
          message = "Connexion de démonstration active (données fictives génériques)";
        } else {
          if (!(svc instanceof LogAnalyticsService)) throw new HttpError(404, "Connexion introuvable");
          history = await svc.history();
          message = history.rows
            ? `${history.rows.toLocaleString("fr-FR")} requêtes, ${history.apis} API, du ${history.firstAt} au ${history.lastAt}`
            : "Connexion OK mais aucune donnée dans ApiManagementGatewayLogs: vérifier les diagnostic settings de l'APIM";
        }
      } catch (e) {
        ok = false;
        // L'administrateur a besoin du détail Azure; le client normal, lui, ne le voit jamais.
        const detail = e instanceof Error && e.cause instanceof Error ? e.cause.message : e instanceof Error ? e.message : String(e);
        message = detail.replace(/\s+/g, " ").slice(0, 400);
        app.log.warn({ err: e, connectionId: id }, "Test de connexion en échec");
      }
      repo.recordTest(id, ok, message);
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "connection",
        action: "connection.test",
        targetType: "connection",
        targetId: id,
        targetName: conn.name,
        summary: `Test connexion « ${conn.name} » : ${ok ? "OK" : "Échec"}`,
        status: ok ? "ok" : "error",
      });
      return { ok, message, history };
    });

    // --- Seuils de santé et objectifs SLO par connexion ---
    secured.put("/api/admin/connections/:id/thresholds", async (req) => {
      const id = idOf(req);
      const conn = repo.get(id);
      if (!conn) throw new HttpError(404, "Connexion introuvable");
      const input = thresholdsSchema.parse(req.body);
      const saved = thresholds.set(id, input);
      registry.invalidate(id);
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "threshold",
        action: "threshold.update",
        targetType: "connection",
        targetId: id,
        targetName: conn.name,
        summary: `Seuils connexion « ${conn.name} » mis à jour`,
        meta: {
          errorCodes: saved.errorCodes,
          ignoredCodes: saved.ignoredCodes,
          allowedIps: saved.allowedIps,
          sloTarget: saved.sloTarget,
          degradedP95Ms: saved.degradedP95Ms,
        },
      });
      return saved;
    });

    secured.delete("/api/admin/connections/:id/thresholds", async (req) => {
      const id = idOf(req);
      const conn = repo.get(id);
      if (!conn) throw new HttpError(404, "Connexion introuvable");
      const reset = thresholds.reset(id);
      registry.invalidate(id);
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "threshold",
        action: "threshold.reset",
        targetType: "connection",
        targetId: id,
        targetName: conn.name,
        summary: `Réinitialisation seuils connexion « ${conn.name} »`,
      });
      return reset;
    });

    secured.put("/api/admin/connections/:id/apis/:apiId/thresholds", async (req) => {
      const { id, apiId } = z.object({ id: z.string().max(64), apiId: z.string().regex(/^[\w.\-]{1,128}$/) }).parse(req.params);
      if (!repo.get(id)) throw new HttpError(404, "Connexion introuvable");
      const input = thresholdsSchema.parse(req.body);
      const saved = thresholds.setForApi(id, apiId, input);
      registry.invalidate(id);
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "threshold",
        action: "threshold.api.update",
        targetType: "api",
        targetId: `${id}/${apiId}`,
        targetName: apiId,
        summary: `Seuils & codes HTTP modifiés pour l'API « ${apiId} »`,
        meta: {
          connectionId: id,
          errorCodes: saved.errorCodes,
          ignoredCodes: saved.ignoredCodes,
          allowedIps: saved.allowedIps,
          sloTarget: saved.sloTarget,
          degradedP95Ms: saved.degradedP95Ms,
        },
      });
      return saved;
    });

    secured.delete("/api/admin/connections/:id/apis/:apiId/thresholds", async (req) => {
      const { id, apiId } = z.object({ id: z.string().max(64), apiId: z.string().regex(/^[\w.\-]{1,128}$/) }).parse(req.params);
      if (!repo.get(id)) throw new HttpError(404, "Connexion introuvable");
      const reset = thresholds.resetForApi(id, apiId);
      registry.invalidate(id);
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "threshold",
        action: "threshold.api.reset",
        targetType: "api",
        targetId: `${id}/${apiId}`,
        targetName: apiId,
        summary: `Suppression surcharge seuils pour l'API « ${apiId} »`,
        meta: { connectionId: id },
      });
      return reset;
    });

    // --- Règles d'événements personnalisées ---
    secured.get("/api/admin/connections/:id/rules", async (req) => {
      const id = idOf(req);
      if (!repo.get(id)) throw new HttpError(404, "Connexion introuvable");
      return { rules: rules.list(id), events: rules.listEvents(id, 50) };
    });

    secured.post("/api/admin/connections/:id/rules", async (req, reply) => {
      const id = idOf(req);
      if (!repo.get(id)) throw new HttpError(404, "Connexion introuvable");
      const input = ruleSchema.parse(req.body);
      const created = rules.create(id, { ...input, apiId: input.apiId || null, runbookUrl: input.runbookUrl || null });
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "rule",
        action: "rule.create",
        targetType: "rule",
        targetId: created.id,
        targetName: created.name,
        summary: `Création règle « ${created.name} » (${created.metric} ${created.operator} ${created.threshold})`,
        meta: { apiId: created.apiId, family: created.family, metric: created.metric, operator: created.operator, severity: created.severity },
      });
      return reply.code(201).send(created);
    });

    secured.put("/api/admin/rules/:id", async (req) => {
      const id = idOf(req);
      const existing = rules.get(id);
      if (!existing) throw new HttpError(404, "Règle introuvable");
      assertConnectionAccess(req, users, ssoSettings, existing.connectionId);
      const input = ruleSchema.parse(req.body);
      const updated = rules.update(id, { ...input, apiId: input.apiId || null, runbookUrl: input.runbookUrl || null });
      if (!updated) throw new HttpError(404, "Règle introuvable");
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "rule",
        action: "rule.update",
        targetType: "rule",
        targetId: updated.id,
        targetName: updated.name,
        summary: `Modification règle « ${updated.name} »`,
        meta: { enabled: updated.enabled, threshold: updated.threshold, severity: updated.severity },
      });
      return updated;
    });

    secured.delete("/api/admin/rules/:id", async (req, reply) => {
      const id = idOf(req);
      const existing = rules.get(id);
      if (!existing) throw new HttpError(404, "Règle introuvable");
      assertConnectionAccess(req, users, ssoSettings, existing.connectionId);
      if (!rules.remove(id)) throw new HttpError(404, "Règle introuvable");
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "rule",
        action: "rule.delete",
        targetType: "rule",
        targetId: id,
        targetName: existing.name,
        summary: `Suppression règle « ${existing.name} »`,
      });
      return reply.code(204).send();
    });

    secured.post("/api/admin/rules/:id/test", { preHandler: testRateLimit }, async (req) => {
      const rule = rules.get(idOf(req));
      if (!rule) throw new HttpError(404, "Règle introuvable");
      assertConnectionAccess(req, users, ssoSettings, rule.connectionId);
      const svc = registry.build(rule.connectionId);
      if (!svc) throw new HttpError(404, "Connexion introuvable");
      const apps = functionApps.list(rule.connectionId);
      const res = await evaluateRule(rule, svc, apps);
      rules.recordEval(rule.id, res);
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "rule",
        action: "rule.test",
        targetType: "rule",
        targetId: rule.id,
        targetName: rule.name,
        summary: `Test règle « ${rule.name} » : ${res.triggered ? "déclenchée" : "OK"} (valeur ${res.value})`,
      });
      return res;
    });

    secured.post("/api/admin/connections/:id/rules/evaluate", { preHandler: testRateLimit }, async (req) => {
      const id = idOf(req);
      if (!repo.get(id)) throw new HttpError(404, "Connexion introuvable");
      const svc = registry.build(id);
      if (!svc) throw new HttpError(404, "Connexion introuvable");
      const apps = functionApps.list(id);
      const list = rules.list(id).filter((r) => r.enabled);
      for (const r of list) {
        const res = await evaluateRule(r, svc, apps);
        const was = r.lastEval?.triggered ?? false;
        rules.recordEval(r.id, res);
        if (res.triggered && !was) rules.recordEvent(r, res);
      }
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "rule",
        action: "rule.evaluate",
        targetType: "connection",
        targetId: id,
        targetName: id,
        summary: `Évaluation manuelle de ${list.length} règle(s)`,
      });
      return { rules: rules.list(id), events: rules.listEvents(id, 50) };
    });

    // --- Fenêtres de maintenance et mises en silence ---
    secured.get("/api/admin/connections/:id/maintenances", async (req) => {
      const id = idOf(req);
      if (!repo.get(id)) throw new HttpError(404, "Connexion introuvable");
      return maintenances.list(id);
    });

    secured.post("/api/admin/connections/:id/maintenances", async (req, reply) => {
      const id = idOf(req);
      if (!repo.get(id)) throw new HttpError(404, "Connexion introuvable");
      const input = maintenanceSchema.parse(req.body);
      const created = maintenances.create(id, { ...input, apiId: input.apiId || null });
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "maintenance",
        action: "maintenance.create",
        targetType: "maintenance",
        targetId: created.id,
        targetName: created.apiId ?? id,
        summary: `Maintenance programmée : ${created.reason}`,
        meta: { apiId: created.apiId, startsAt: created.startsAt, endsAt: created.endsAt },
      });
      return reply.code(201).send(created);
    });

    secured.delete("/api/admin/maintenances/:id", async (req, reply) => {
      const id = idOf(req);
      const existing = maintenances.get(id);
      if (!existing) throw new HttpError(404, "Fenêtre de maintenance introuvable");
      assertConnectionAccess(req, users, ssoSettings, existing.connectionId);
      if (!maintenances.remove(id)) throw new HttpError(404, "Fenêtre de maintenance introuvable");
      logAction(req, {
        audit,
        users,
        ssoSettings,
        category: "maintenance",
        action: "maintenance.delete",
        targetType: "maintenance",
        targetId: id,
        targetName: existing.apiId ?? existing.connectionId,
        summary: "Suppression fenêtre de maintenance",
      });
      return reply.code(204).send();
    });

    // --- Export / import de la configuration (sans secrets) ---
    if (configTransfer) {
      secured.get("/api/admin/config/export", { preHandler: requirePerm("users:manage") }, async (req, reply) => {
        const data = configTransfer.export();
        logAction(req, {
          audit,
          users,
          ssoSettings,
          category: "config",
          action: "config.export",
          targetType: "config",
          summary: `Export de la configuration (${data.rules.length} règles, ${data.channels.length} canaux, ${data.users.length} utilisateurs)`,
        });
        const stamp = data.exportedAt.slice(0, 16).replace(/[:T]/g, "-");
        return reply
          .header("content-type", "application/json; charset=utf-8")
          .header("content-disposition", `attachment; filename="apim-monitor-config-${stamp}.json"`)
          .send(JSON.stringify(data, null, 2));
      });

      const importBodySchema = z.object({
        config: z
          .object({
            format: z.literal(CONFIG_FORMAT, { message: "Ce fichier n'est pas un export de configuration APIM Monitor" }),
            version: z.literal(CONFIG_VERSION, { message: "Version de fichier non prise en charge" }),
            connections: z.array(z.object({ id: z.string().max(64), name: z.string().max(200), kind: z.string().max(20) })).max(200),
            channels: z.array(z.record(z.string(), z.unknown())).max(500).optional().default([]),
            thresholds: z
              .array(
                z.object({
                  connectionId: z.string().max(64),
                  connection: z.record(z.string(), z.unknown()).nullable(),
                  apis: z.array(z.object({ apiId: z.string().regex(/^[\w.\-]{1,128}$/), thresholds: z.record(z.string(), z.unknown()) })).max(2000),
                }),
              )
              .max(200)
              .optional()
              .default([]),
            functionApps: z.array(z.object({ connectionId: z.string().max(64) }).passthrough()).max(2000).optional().default([]),
            probes: z.array(z.object({ connectionId: z.string().max(64), headerKeys: z.array(z.string().max(100)).max(50).optional() }).passthrough()).max(2000).optional().default([]),
            rules: z.array(z.object({ connectionId: z.string().max(64), channelNames: z.array(z.string().max(60)).max(50).optional() }).passthrough()).max(5000).optional().default([]),
            maintenances: z.array(z.object({ connectionId: z.string().max(64) }).passthrough()).max(2000).optional().default([]),
            users: z.array(z.record(z.string(), z.unknown())).max(2000).optional().default([]),
          })
          .passthrough(),
        sections: z.array(z.enum(CONFIG_SECTIONS)).min(1, "Choisissez au moins une section à importer"),
        connectionMap: z.record(z.string().max(64), z.string().max(64)).optional().default({}),
        dryRun: z.boolean().default(true),
      });

      // L'aperçu (dryRun) exécute tout puis annule : il montre exactement ce que ferait l'import.
      secured.post(
        "/api/admin/config/import",
        { preHandler: requirePerm("users:manage"), bodyLimit: 5 * 1024 * 1024 },
        async (req) => {
          const body = importBodySchema.parse(req.body);
          const report = configTransfer.import(body.config as unknown as ConfigExport, body, {
            channel: (x) => channelSchema.parse(x) as ChannelInput,
            thresholds: (x) => thresholdsSchema.parse(x),
            functionApp: (x) => functionAppSchema.parse(x),
            probe: (x) => probeSchema.parse(x),
            rule: (x) => ruleSchema.parse(x) as WatchRuleInput,
            maintenance: (x) => maintenanceSchema.parse(x),
            user: (x) => importUserSchema.parse(x),
          });
          if (!body.dryRun) {
            const total = Object.values(report.sections).reduce((n, s) => n + s.created + s.updated, 0);
            logAction(req, {
              audit,
              users,
              ssoSettings,
              category: "config",
              action: "config.import",
              targetType: "config",
              summary: `Import de la configuration (${total} élément(s) créés ou mis à jour, sections : ${body.sections.join(", ")})`,
              meta: { sections: body.sections, report: report.sections },
            });
          }
          return report;
        },
      );
    }

    // --- Gestion des utilisateurs et des droits (Admin uniquement) ---
    if (users) {
      const userCreateSchema = z.object({
        email: z.string().trim().email().max(160),
        displayName: z.string().trim().min(1).max(120),
        role: z.enum(["admin", "operator", "viewer"]),
        allowedConnections: z.array(z.string().max(64)).max(50).optional().default([]),
        active: z.boolean().optional().default(true),
      });

      const userUpdateSchema = z.object({
        displayName: z.string().trim().min(1).max(120).optional(),
        role: z.enum(["admin", "operator", "viewer"]).optional(),
        allowedConnections: z.array(z.string().max(64)).max(50).optional(),
        active: z.boolean().optional(),
      });

      secured.get("/api/admin/users", { preHandler: requirePerm("users:manage") }, async () => users.list());

      secured.post("/api/admin/users", { preHandler: requirePerm("users:manage") }, async (req, reply) => {
        const input = userCreateSchema.parse(req.body);
        const created = users.create({ ...input, provider: "microsoft" });
        logAction(req, {
          audit,
          users,
          ssoSettings,
          category: "user",
          action: "user.create",
          targetType: "user",
          targetId: created.id,
          targetName: created.email,
          summary: `Création utilisateur « ${created.displayName} » (${created.email}, rôle ${created.role})`,
          meta: { role: created.role, allowedConnections: created.allowedConnections, active: created.active },
        });
        return reply.code(201).send(created);
      });

      secured.put("/api/admin/users/:id", { preHandler: requirePerm("users:manage") }, async (req) => {
        const id = idOf(req);
        const before = users.get(id);
        const patch = userUpdateSchema.parse(req.body);
        const updated = users.update(id, patch);
        logAction(req, {
          audit,
          users,
          ssoSettings,
          category: "user",
          action: "user.update",
          targetType: "user",
          targetId: updated.id,
          targetName: updated.email,
          summary: `Modification utilisateur « ${updated.displayName} » (${updated.role}, ${updated.active ? "actif" : "désactivé"})`,
          meta: {
            beforeRole: before?.role,
            afterRole: updated.role,
            beforeActive: before?.active,
            afterActive: updated.active,
            allowedConnections: updated.allowedConnections,
          },
        });
        return updated;
      });

      secured.delete("/api/admin/users/:id", { preHandler: requirePerm("users:manage") }, async (req, reply) => {
        const id = idOf(req);
        const existing = users.get(id);
        if (!users.remove(id)) throw new HttpError(404, "Utilisateur introuvable");
        logAction(req, {
          audit,
          users,
          ssoSettings,
          category: "user",
          action: "user.delete",
          targetType: "user",
          targetId: id,
          targetName: existing?.email ?? id,
          summary: `Suppression utilisateur « ${existing?.displayName ?? id} » (${existing?.email ?? ""})`,
        });
        return reply.code(204).send();
      });

      secured.post("/api/admin/users/:id/revoke-sessions", { preHandler: requirePerm("users:manage") }, async (req) => {
        const u = users.get(idOf(req));
        if (!u) throw new HttpError(404, "Utilisateur introuvable");
        users.revokeAllSessions(u.id);
        logAction(req, {
          audit,
          users,
          ssoSettings,
          category: "user",
          action: "user.revoke_sessions",
          targetType: "user",
          targetId: u.id,
          targetName: u.email,
          summary: `Révocation des sessions pour « ${u.displayName} »`,
        });
        return { ok: true };
      });
    }

    // --- Configuration SSO Microsoft Entra ID (Admin uniquement) ---
    if (ssoSettings) {
      const ssoSchema = z.object({
        enabled: z.boolean(),
        tenantId: z.string().trim().max(128).nullable().optional(),
        clientId: z.string().trim().max(128).nullable().optional(),
        clientSecret: z.string().max(512).nullable().optional(),
        clearClientSecret: z.boolean().optional().default(false),
        redirectUri: z.string().trim().url("URI de redirection invalide").nullable().optional().or(z.literal("")),
        adminGroup: z.string().trim().max(160).nullable().optional(),
        authRequired: z.boolean(),
        demoLoginEnabled: z.boolean(),
      });

      secured.get("/api/admin/sso", { preHandler: requirePerm("users:manage") }, async () => ssoSettings.getDto());

      secured.put("/api/admin/sso", { preHandler: requirePerm("users:manage") }, async (req) => {
        const input = ssoSchema.parse(req.body);
        const saved = ssoSettings.save({
          ...input,
          redirectUri: input.redirectUri || null,
        });
        if (saved.demoLoginEnabled && users) users.ensureDemoUsers();
        logAction(req, {
          audit,
          users,
          ssoSettings,
          category: "sso",
          action: "sso.update",
          targetType: "sso",
          targetId: "microsoft",
          targetName: saved.tenantId ?? "Entra ID",
          summary: `Mise à jour configuration SSO Microsoft (activé=${saved.enabled}, authRequired=${saved.authRequired}, démo=${saved.demoLoginEnabled})`,
          meta: {
            enabled: saved.enabled,
            tenantId: saved.tenantId,
            authRequired: saved.authRequired,
            demoLoginEnabled: saved.demoLoginEnabled,
            hasClientSecret: saved.hasClientSecret,
          },
        });
        return saved;
      });

      secured.post("/api/admin/sso/test", { preHandler: [testRateLimit, requirePerm("users:manage")] }, async (req) => {
        const { tenantId } = z.object({ tenantId: z.string().trim().max(128).nullable().optional() }).parse(req.body ?? {});
        const res = await ssoSettings.testDiscovery(tenantId);
        logAction(req, {
          audit,
          users,
          ssoSettings,
          category: "sso",
          action: "sso.test",
          targetType: "sso",
          targetId: "microsoft",
          targetName: tenantId ?? undefined,
          summary: `Test tenant Entra ID : ${res.ok ? "OK" : "Échec"}`,
          status: res.ok ? "ok" : "error",
        });
        return res;
      });
    }

    // --- Prise en charge, clôture et notes d'investigation sur incidents ---
    if (incidents) {
      secured.post("/api/admin/incidents/:incidentId/acknowledge", async (req) => {
        const { incidentId } = z.object({ incidentId: z.string().max(100) }).parse(req.params);
        const existing = incidents.get(incidentId);
        if (!existing) throw new HttpError(404, "Incident introuvable");
        assertConnectionAccess(req, users, ssoSettings, existing.connectionId);
        const actor = resolveActorName(req, users, ssoSettings);
        const updated = incidents.acknowledge(incidentId, actor)!;
        logAction(req, {
          audit,
          users,
          ssoSettings,
          category: "incident",
          action: "incident.acknowledge",
          targetType: "incident",
          targetId: incidentId,
          targetName: existing.apiId,
          summary: `Prise en charge incident sur ${existing.apiId} par ${actor}`,
        });
        return updated;
      });

      secured.post("/api/admin/incidents/:incidentId/resolve", async (req) => {
        const { incidentId } = z.object({ incidentId: z.string().max(100) }).parse(req.params);
        const existing = incidents.get(incidentId);
        if (!existing) throw new HttpError(404, "Incident introuvable");
        assertConnectionAccess(req, users, ssoSettings, existing.connectionId);
        const actor = resolveActorName(req, users, ssoSettings);
        const updated = incidents.resolveManual(incidentId, actor)!;
        logAction(req, {
          audit,
          users,
          ssoSettings,
          category: "incident",
          action: "incident.resolve",
          targetType: "incident",
          targetId: incidentId,
          targetName: existing.apiId,
          summary: `Clôture manuelle incident sur ${existing.apiId} par ${actor}`,
        });
        return updated;
      });

      secured.post("/api/admin/incidents/:incidentId/notes", async (req, reply) => {
        const { incidentId } = z.object({ incidentId: z.string().max(100) }).parse(req.params);
        const existing = incidents.get(incidentId);
        if (!existing) throw new HttpError(404, "Incident introuvable");
        assertConnectionAccess(req, users, ssoSettings, existing.connectionId);
        const { content } = z.object({ content: z.string().trim().min(1).max(2000) }).parse(req.body);
        const actor = resolveActorName(req, users, ssoSettings);
        const note = incidents.addNote(incidentId, actor, content);
        logAction(req, {
          audit,
          users,
          ssoSettings,
          category: "incident",
          action: "incident.note",
          targetType: "incident",
          targetId: incidentId,
          targetName: existing.apiId,
          summary: `Note ajoutée sur l'incident ${existing.apiId}`,
        });
        return reply.code(201).send(note);
      });
    }

    // --- Sondes synthétiques (Health Checks actifs) ---
    if (probes) {

      secured.get("/api/admin/connections/:id/probes", async (req) => {
        const id = idOf(req);
        if (!repo.get(id)) throw new HttpError(404, "Connexion introuvable");
        return probes.list(id);
      });

      secured.post("/api/admin/connections/:id/probes", async (req, reply) => {
        const id = idOf(req);
        if (!repo.get(id)) throw new HttpError(404, "Connexion introuvable");
        const input = probeSchema.parse(req.body);
        const created = probes.create({ connectionId: id, ...input });
        logAction(req, {
          audit,
          users,
          ssoSettings,
          category: "probe",
          action: "probe.create",
          targetType: "probe",
          targetId: created.id,
          targetName: created.name,
          summary: `Création sonde synthétique « ${created.name} » (${created.apiId})`,
        });
        return reply.code(201).send(created);
      });

      secured.put("/api/admin/probes/:probeId", async (req) => {
        const { probeId } = z.object({ probeId: z.string().max(64) }).parse(req.params);
        const existing = probes.get(probeId);
        if (!existing) throw new HttpError(404, "Sonde introuvable");
        assertConnectionAccess(req, users, ssoSettings, existing.connectionId);
        const input = probeSchema.partial().parse(req.body);
        const updated = probes.update(probeId, input)!;
        logAction(req, {
          audit,
          users,
          ssoSettings,
          category: "probe",
          action: "probe.update",
          targetType: "probe",
          targetId: probeId,
          targetName: updated.name,
          summary: `Mise à jour sonde synthétique « ${updated.name} »`,
        });
        return updated;
      });

      secured.delete("/api/admin/probes/:probeId", async (req, reply) => {
        const { probeId } = z.object({ probeId: z.string().max(64) }).parse(req.params);
        const existing = probes.get(probeId);
        if (!existing) throw new HttpError(404, "Sonde introuvable");
        assertConnectionAccess(req, users, ssoSettings, existing.connectionId);
        probes.delete(probeId);
        logAction(req, {
          audit,
          users,
          ssoSettings,
          category: "probe",
          action: "probe.delete",
          targetType: "probe",
          targetId: probeId,
          targetName: existing.name,
          summary: `Suppression sonde synthétique « ${existing.name} »`,
        });
        return reply.code(204).send();
      });

      secured.post("/api/admin/probes/:probeId/run", { preHandler: testRateLimit }, async (req) => {
        const { probeId } = z.object({ probeId: z.string().max(64) }).parse(req.params);
        const existing = probes.get(probeId);
        if (!existing) throw new HttpError(404, "Sonde introuvable");
        assertConnectionAccess(req, users, ssoSettings, existing.connectionId);
        const headers = probes.getDecryptedHeaders(probeId);
        const res = await runSyntheticProbe(existing, headers);
        const savedResult = probes.recordResult(probeId, res);
        logAction(req, {
          audit,
          users,
          ssoSettings,
          category: "probe",
          action: "probe.run",
          targetType: "probe",
          targetId: probeId,
          targetName: existing.name,
          summary: `Exécution sonde « ${existing.name} » : ${res.ok ? "OK" : "Échec"} (${res.latencyMs} ms)`,
          status: res.ok ? "ok" : "error",
        });
        return { probe: probes.get(probeId), result: savedResult };
      });
    }

    // --- Jetons de partage public de la page Statut ---
    if (statusShares) {
      secured.get("/api/admin/connections/:id/status-shares", async (req) => {
        const id = idOf(req);
        if (!repo.get(id)) throw new HttpError(404, "Connexion introuvable");
        return statusShares.list(id);
      });

      secured.post("/api/admin/connections/:id/status-shares", async (req, reply) => {
        const id = idOf(req);
        if (!repo.get(id)) throw new HttpError(404, "Connexion introuvable");
        const input = z
          .object({
            label: z.string().trim().min(1).max(80),
            expiresInDays: z.coerce.number().int().min(1).max(365).optional(),
          })
          .parse(req.body);
        const actor = resolveActorName(req, users, ssoSettings);
        const created = statusShares.create(id, input.label, actor, input.expiresInDays);
        logAction(req, {
          audit,
          users,
          ssoSettings,
          category: "status_share",
          action: "status_share.create",
          targetType: "status_share",
          targetId: created.token.id,
          targetName: created.token.label,
          summary: `Création lien public statut « ${created.token.label} »`,
        });
        return reply.code(201).send(created);
      });

      secured.delete("/api/admin/connections/:id/status-shares/:tokenId", async (req, reply) => {
        const id = idOf(req);
        if (!repo.get(id)) throw new HttpError(404, "Connexion introuvable");
        const { tokenId } = z.object({ tokenId: z.string().max(64) }).parse(req.params);
        if (!statusShares.delete(id, tokenId)) throw new HttpError(404, "Lien introuvable");
        logAction(req, {
          audit,
          users,
          ssoSettings,
          category: "status_share",
          action: "status_share.delete",
          targetType: "status_share",
          targetId: tokenId,
          summary: "Révocation lien public statut",
        });
        return reply.code(204).send();
      });
    }

    // --- Journal d'audit (Admin uniquement) ---
    if (audit) {
      const auditQuerySchema = z.object({
        category: z
          .enum([
            "all",
            "auth",
            "connection",
            "function_app",
            "channel",
            "threshold",
            "rule",
            "maintenance",
            "incident",
            "probe",
            "status_share",
            "user",
            "sso",
          ])
          .default("all"),
        status: z.enum(["all", "ok", "error"]).default("all"),
        q: z.string().max(120).optional(),
        limit: z.coerce.number().int().min(1).max(500).default(100),
        offset: z.coerce.number().int().min(0).default(0),
      });

      secured.get("/api/admin/audit", { preHandler: requirePerm("users:manage") }, async (req) => {
        const q = auditQuerySchema.parse(req.query);
        return audit.list(q);
      });

      secured.get("/api/admin/audit/export", { preHandler: requirePerm("users:manage") }, async (req, reply) => {
        const q = auditQuerySchema.parse(req.query);
        const res = audit.list({ category: q.category, status: q.status, q: q.q, limit: 500, offset: 0 });
        const csv = audit.toCsv(res.items);
        reply.header("Content-Type", "text/csv; charset=utf-8");
        reply.header("Content-Disposition", 'attachment; filename="apim-monitor-audit.csv"');
        return csv;
      });
    }
  });
}
