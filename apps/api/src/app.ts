import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import cors from "@fastify/cors";
import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { AuditRepo } from "./audit.js";
import { SESSION_COOKIE } from "./auth.js";
import { ChangeSeenRepo } from "./changeStore.js";
import { ChannelRepo } from "./channels.js";
import { ConnectionRepo } from "./connections.js";
import { config, isDemoLoginEnabled, isDemoLoginImplicit, isMicrosoftSsoConfigured, isProduction, microsoftRedirectUri, trustProxy } from "./config.js";
import { loadSecretKey } from "./crypto.js";
import { ConfigTransfer } from "./configTransfer.js";
import { openDb } from "./db.js";
import { HttpError } from "./errors.js";
import { FunctionAppRepo } from "./functionApps.js";
import { IncidentRepo } from "./incidents.js";
import { redactUrl } from "./logRedact.js";
import { MaintenanceRepo } from "./maintenances.js";
import { Monitor } from "./monitor.js";
import { TeamsNotifier } from "./notify.js";
import { SyntheticProbeRepo } from "./probes.js";
import { RollupRepo, StatusShareRepo } from "./rollups.js";
import { adminRoutes } from "./routes/admin.js";
import { authRoutes } from "./routes/auth.js";
import { metricsRoutes } from "./routes/metrics.js";
import { parseCookies } from "./oidc.js";
import { WatchRuleRepo } from "./rules.js";
import { MetricsRegistry } from "./services/registry.js";
import { SsoSettingsRepo } from "./ssoSettings.js";
import { ThresholdRepo } from "./thresholds.js";
import { UserRepo } from "./users.js";

function isAllowedOrigin(originHeader: string, hostHeader?: string): boolean {
  let reqOrigin: string;
  try {
    reqOrigin = new URL(originHeader).origin;
  } catch {
    return false;
  }
  const allowed = new Set<string>();
  try {
    allowed.add(new URL(config.WEB_ORIGIN).origin);
  } catch {
    // ignoré
  }
  if (config.PUBLIC_URL) {
    try {
      allowed.add(new URL(config.PUBLIC_URL).origin);
    } catch {
      // ignoré
    }
  }
  if (hostHeader) {
    allowed.add(`https://${hostHeader}`);
    allowed.add(`http://${hostHeader}`);
  }
  return allowed.has(reqOrigin);
}

const MUTATING_METHODS = new Set(["POST", "PUT", "DELETE", "PATCH"]);
const HTML_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob:; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

export async function buildApp(opts: { dataDir?: string; enableDemo?: boolean } = {}) {
  const dataDir = opts.dataDir ?? config.DATA_DIR;
  const enableDemo = opts.enableDemo ?? config.ENABLE_DEMO;
  const app = Fastify({
    logger: {
      serializers: {
        // Même contenu que le sérialiseur par défaut, avec l'URL épurée (jetons de partage, code OAuth).
        req: (req) => ({ method: req.method, url: redactUrl(req.url), host: req.host, remoteAddress: req.ip, remotePort: req.socket?.remotePort }),
      },
    },
    trustProxy,
    bodyLimit: 512 * 1024,
  });
  await app.register(cors, { origin: config.WEB_ORIGIN, credentials: true, methods: ["GET", "POST", "PUT", "DELETE"] });

  // Protection CSRF en profondeur pour les requêtes mutantes authentifiées par cookie.
  app.addHook("preHandler", async (req) => {
    if (!MUTATING_METHODS.has(req.method)) return;
    const cookies = parseCookies(req.headers.cookie);
    if (!cookies[SESSION_COOKIE]) return;
    const secFetchSite = req.headers["sec-fetch-site"];
    if (secFetchSite === "cross-site") {
      throw new HttpError(403, "Requête cross-site refusée");
    }
    const origin = req.headers.origin;
    if (typeof origin === "string" && !isAllowedOrigin(origin, req.headers.host)) {
      throw new HttpError(403, "Origine cross-site refusée");
    }
  });

  // En-têtes de sécurité HTTP sur toutes les réponses.
  app.addHook("onSend", async (_req, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Referrer-Policy", "strict-origin-when-cross-origin");
    reply.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    reply.header("Cross-Origin-Opener-Policy", "same-origin");
    if (isProduction) {
      reply.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    // Les réponses de l'API contiennent des données d'exploitation : jamais de mise en cache partagée.
    if (_req.url.startsWith("/api/") && !reply.hasHeader("Cache-Control")) {
      reply.header("Cache-Control", "no-store");
    }
    if (!reply.hasHeader("Content-Security-Policy")) {
      const ct = String(reply.getHeader("content-type") ?? "").toLowerCase();
      reply.header("Content-Security-Policy", ct.includes("text/html") ? HTML_CSP : "default-src 'none'; frame-ancestors 'none'");
    }
    return payload;
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof ZodError) return reply.code(400).send({ error: "Paramètres invalides", details: err.issues });
    // Les HttpError et les erreurs Fastify 4xx (JSON invalide...) ont un message sûr à montrer.
    const status = err.statusCode ?? 500;
    if (status < 500) return reply.code(status).send({ error: err.message });
    app.log.error(err);
    // Un HttpError 5xx (ex: 502 source injoignable) porte un message neutre; le reste reste opaque.
    return reply.code(status).send({ error: err instanceof HttpError ? err.message : "Erreur interne" });
  });

  if (!config.ADMIN_TOKEN) {
    app.log.warn(
      isProduction ? "ADMIN_TOKEN absent: administration désactivée" : "ADMIN_TOKEN absent: administration ouverte (dev uniquement)",
    );
  }

  const db = openDb(dataDir, config.SQLITE_JOURNAL_MODE, { enableDemo });
  app.addHook("onClose", async () => db.close());
  const key = loadSecretKey({ env: config.APP_SECRET_KEY, dataDir, production: isProduction });
  const repo = new ConnectionRepo(db, key);
  const thresholds = new ThresholdRepo(db);
  const registry = new MetricsRegistry(repo, config.EVENTS_SHOW_ACTOR, thresholds);

  const incidents = new IncidentRepo(db);
  const channels = new ChannelRepo(db, key);
  const functionApps = new FunctionAppRepo(db);
  const rules = new WatchRuleRepo(db);
  const maintenances = new MaintenanceRepo(db);
  const probes = new SyntheticProbeRepo(db, key);
  const rollups = new RollupRepo(db);
  const statusShares = new StatusShareRepo(db);
  const users = new UserRepo(db);
  const audit = new AuditRepo(db);
  const ssoSettings = new SsoSettingsRepo(db, key, {
    enabled: isMicrosoftSsoConfigured,
    tenantId: config.ENTRA_TENANT_ID ?? null,
    clientId: config.ENTRA_CLIENT_ID ?? null,
    clientSecret: config.ENTRA_CLIENT_SECRET ?? null,
    customRedirectUri: config.ENTRA_REDIRECT_URI ?? null,
    defaultRedirectUri: microsoftRedirectUri,
    adminGroup: config.ENTRA_ADMIN_GROUP ?? null,
    authRequired: config.AUTH_REQUIRED,
    demoLoginEnabled: isDemoLoginEnabled,
  });
  if (ssoSettings.getRuntime().demoLoginEnabled) {
    users.ensureDemoUsers();
    if (isDemoLoginImplicit && ssoSettings.getRuntime().source !== "db") {
      app.log.warn("Connexion démo active par défaut (NODE_ENV non production) : limitée aux requêtes locales. Définir NODE_ENV=production ou AUTH_DEMO_LOGIN=false.");
    }
  }
  const teams = new TeamsNotifier(
    channels,
    { publicUrl: (config.PUBLIC_URL ?? config.WEB_ORIGIN).replace(/\/$/, ""), allowedHosts: config.WEBHOOK_ALLOWED_HOSTS },
    app.log,
  );

  await app.register(authRoutes, { users, ssoSettings, audit, secretKey: key });
  await app.register(metricsRoutes, { registry, repo, incidents, functionApps, thresholds, rules, maintenances, channels, probes, rollups, statusShares, users, ssoSettings });
  const configTransfer = new ConfigTransfer(db, { connections: repo, channels, thresholds, functionApps, probes, rules, maintenances, users });
  await app.register(adminRoutes, { repo, registry, channels, teams, functionApps, thresholds, rules, maintenances, incidents, probes, statusShares, users, ssoSettings, audit, configTransfer });

  // Surveillance en tâche de fond: démarre une fois le serveur prêt, s'arrête avec lui.
  if (config.MONITOR_INTERVAL_SECONDS > 0) {
    const monitor = new Monitor({
      repo,
      incidents,
      registry,
      notifier: teams,
      changesSeen: new ChangeSeenRepo(db),
      functionApps,
      thresholds,
      rules,
      maintenances,
      probes,
      rollups,
      log: app.log,
      cfg: {
        confirmChecks: config.MONITOR_CONFIRM_CHECKS,
        resolveChecks: config.MONITOR_RESOLVE_CHECKS,
        sourceFailureChecks: config.MONITOR_SOURCE_FAILURE_CHECKS,
        includeMock: config.MONITOR_INCLUDE_DEMO,
        changesCheckMs: config.MONITOR_CHANGES_SECONDS * 1000,
      },
    });
    app.addHook("onReady", async () => monitor.start(config.MONITOR_INTERVAL_SECONDS * 1000));
    app.addHook("onClose", async () => monitor.stop());
  } else {
    app.log.warn("Surveillance en tâche de fond désactivée (MONITOR_INTERVAL_SECONDS=0)");
  }

  if (config.WEB_DIST_DIR) {
    registerSpaStatic(app, config.WEB_DIST_DIR);
  }
  return app;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

function registerSpaStatic(app: FastifyInstance, distDir: string) {
  const root = resolve(distDir);
  const indexPath = join(root, "index.html");
  if (!existsSync(indexPath)) {
    app.log.warn({ distDir: root }, "WEB_DIST_DIR défini mais index.html introuvable");
    return;
  }

  app.setNotFoundHandler((req, reply) => {
    const rawPath = (req.url.split("?")[0] ?? "/").trim();
    if ((req.method !== "GET" && req.method !== "HEAD") || rawPath.startsWith("/api/")) {
      return reply.code(404).send({ error: "Route introuvable" });
    }

    let rel = "";
    try {
      rel = decodeURIComponent(rawPath).replace(/^\/+/, "");
    } catch {
      rel = "";
    }
    const candidate = resolve(root, rel);
    const safe = candidate === root || candidate.startsWith(root + sep);
    const filePath = safe && rel && existsSync(candidate) && statSync(candidate).isFile() ? candidate : indexPath;
    const ext = extname(filePath).toLowerCase();

    reply.header("Content-Type", MIME_TYPES[ext] ?? "application/octet-stream");
    reply.header(
      "Cache-Control",
      filePath !== indexPath && rawPath.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    );
    return reply.send(readFileSync(filePath));
  });
}
