import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { resolveRequestPrincipal } from "../auth.js";
import type { ChannelRepo } from "../channels.js";
import { annotateChanges, concernsApi } from "../changes.js";
import { config } from "../config.js";
import type { ConnectionRepo } from "../connections.js";
import { HttpError } from "../errors.js";
import type { FunctionAppRepo } from "../functionApps.js";
import { CONNECTION_SCOPE, type IncidentDto, type IncidentRepo } from "../incidents.js";
import { reasonLabel } from "../labels.js";
import type { MaintenanceRepo } from "../maintenances.js";
import type { SyntheticProbeRepo } from "../probes.js";
import { computeErrorBudget, type RollupRepo, type StatusShareRepo } from "../rollups.js";
import type { WatchRuleRepo } from "../rules.js";
import type { MetricsRegistry } from "../services/registry.js";
import { createRateLimiter } from "../rateLimit.js";
import type { ThresholdRepo } from "../thresholds.js";
import type { SsoSettingsRepo } from "../ssoSettings.js";
import type { TimePoint, TopologyData } from "../types.js";
import { canAccessConnection, type UserRepo } from "../users.js";

const rangeSchema = z.object({ range: z.enum(["1h", "6h", "24h", "7d"]).default("1h") });
const apiIdSchema = z.string().regex(/^[\w.\-]+$/).max(128);
const correlationIdSchema = z.string().regex(/^[\w.\-]{4,128}$/);
const connectionIdSchema = z.string().max(64);

const requestsQuerySchema = z.object({
  range: z.enum(["1h", "6h", "24h", "7d"]).default("1h"),
  apiId: apiIdSchema.optional(),
  status: z.enum(["all", "errors", "5xx", "4xx", "slow"]).default("errors"),
  q: z.string().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]).optional(),
  code: z.coerce.number().int().min(100).max(599).optional(),
  subscription: z.string().trim().max(128).optional(),
  minMs: z.coerce.number().min(0).max(600_000).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

export async function metricsRoutes(
  app: FastifyInstance,
  opts: {
    registry: MetricsRegistry;
    repo: ConnectionRepo;
    incidents: IncidentRepo;
    functionApps: FunctionAppRepo;
    thresholds: ThresholdRepo;
    rules: WatchRuleRepo;
    maintenances: MaintenanceRepo;
    channels?: ChannelRepo;
    probes?: SyntheticProbeRepo;
    rollups?: RollupRepo;
    statusShares?: StatusShareRepo;
    users?: UserRepo;
    ssoSettings?: SsoSettingsRepo;
  },
) {
  const { registry, repo, incidents, functionApps, thresholds, rules, maintenances, channels, probes, rollups, statusShares, users, ssoSettings } = opts;
  const heavyMetricsLimit = createRateLimiter({ windowMs: 60_000, max: 30, keyPrefix: "metrics-heavy" });

  app.addHook("preHandler", async (req) => {
    if (req.url === "/api/health" || req.url.startsWith("/api/public/status/")) return;
    if (!users) return;
    const sso = ssoSettings?.getRuntime();
    const adminGroup = sso?.adminGroup ?? config.ENTRA_ADMIN_GROUP;
    const authReq = sso ? sso.authRequired : config.AUTH_REQUIRED;
    const principal = resolveRequestPrincipal(req, users, adminGroup ?? undefined);
    if (authReq && !principal) {
      throw new HttpError(401, "Authentification requise");
    }
    const params = (req.params ?? {}) as { connectionId?: string };
    if (params.connectionId && principal && !canAccessConnection(principal.allowedConnections, params.connectionId)) {
      throw new HttpError(403, "Accès refusé pour cette connexion");
    }
  });

  const metricsFor = (req: FastifyRequest) => {
    const { connectionId } = z.object({ connectionId: connectionIdSchema }).parse(req.params);
    const svc = registry.get(connectionId);
    if (!svc) throw new HttpError(404, "Connexion introuvable ou désactivée");
    return svc;
  };

  app.get("/api/health", async () => ({ status: "ok" }));

  const enrichIncidents = (connectionId: string, list: IncidentDto[]): IncidentDto[] => {
    const counts = incidents.countNotesByIncident(list.map((i) => i.id));
    const extRefs = channels?.listExternalRefsForConnection(connectionId);
    return list.map((inc) => ({
      ...inc,
      notesCount: counts.get(inc.id) ?? 0,
      externalTicket: !inc.resolvedAt ? (extRefs?.get(inc.apiId) ?? null) : null,
    }));
  };

  // Vue consolidée multi-connexions autorisées.
  app.get("/api/global/overview", { preHandler: heavyMetricsLimit }, async (req) => {
    const { range } = rangeSchema.parse(req.query);
    const adminGroup = ssoSettings?.getRuntime().adminGroup ?? config.ENTRA_ADMIN_GROUP;
    const principal = users ? resolveRequestPrincipal(req, users, adminGroup ?? undefined) : null;
    const conns = repo
      .list()
      .filter((c) => c.enabled && (!principal || canAccessConnection(principal.allowedConnections, c.id)));

    const items = await Promise.all(
      conns.map(async (c) => {
        const svc = registry.get(c.id);
        const mList = maintenances.list(c.id);
        // Même repli que /incidents : une connexion de démo sans incident stocké expose ses incidents fictifs.
        const storedInc = incidents.list(c.id, 100);
        const knownInc = storedInc.length || c.kind !== "mock" ? storedInc : (svc?.demoIncidents?.() ?? []);
        const openInc = knownInc.filter((i) => !i.resolvedAt);
        const connProbes = probes?.list(c.id).filter((p) => p.enabled) ?? [];
        const failingProbes = connProbes.filter((p) => p.lastOk === false).length;
        const activeGlobalMaintenance = mList.some((m) => m.active && m.apiId === null);

        if (!svc) {
          return {
            id: c.id,
            name: c.name,
            kind: c.kind,
            status: "unreachable" as const,
            totalApis: 0,
            healthyApis: 0,
            degradedApis: 0,
            downApis: 0,
            unknownApis: 0,
            openIncidentsCount: openInc.length,
            totalRequests: 0,
            totalErrors: 0,
            avgP95Ms: 0,
            availability: 1,
            probesTotal: connProbes.length,
            failingProbes,
            error: "Source indisponible",
          };
        }

        try {
          const allApis = await svc.overview(range);
          const apis = allApis.filter((a) => a.apiId !== "_unresolved");
          const totalRequests = apis.reduce((s, a) => s + a.requests, 0);
          const totalErrors = apis.reduce((s, a) => s + a.errors, 0);
          const avgP95Ms = totalRequests
            ? Math.round(apis.reduce((s, a) => s + a.p95Ms * a.requests, 0) / totalRequests)
            : 0;
          const availability = totalRequests ? Math.max(0, (totalRequests - totalErrors) / totalRequests) : 1;
          const healthyApis = apis.filter((a) => a.health === "ok").length;
          const degradedApis = apis.filter((a) => a.health === "degraded").length;
          const downApis = apis.filter((a) => a.health === "down").length;
          const unknownApis = apis.filter((a) => a.health === "unknown").length;
          const status =
            downApis > 0
              ? ("major_outage" as const)
              : degradedApis > 0
                ? ("degraded" as const)
                : activeGlobalMaintenance
                  ? ("maintenance" as const)
                  : ("operational" as const);

          return {
            id: c.id,
            name: c.name,
            kind: c.kind,
            status,
            totalApis: apis.length,
            healthyApis,
            degradedApis,
            downApis,
            unknownApis,
            openIncidentsCount: openInc.length,
            totalRequests,
            totalErrors,
            avgP95Ms,
            availability,
            probesTotal: connProbes.length,
            failingProbes,
            error: null,
          };
        } catch (e) {
          return {
            id: c.id,
            name: c.name,
            kind: c.kind,
            status: "unreachable" as const,
            totalApis: 0,
            healthyApis: 0,
            degradedApis: 0,
            downApis: 0,
            unknownApis: 0,
            openIncidentsCount: openInc.length,
            totalRequests: 0,
            totalErrors: 0,
            avgP95Ms: 0,
            availability: 1,
            probesTotal: connProbes.length,
            failingProbes,
            error: e instanceof Error ? e.message : "Erreur de lecture source",
          };
        }
      }),
    );

    return {
      generatedAt: new Date().toISOString(),
      range,
      connections: items,
    };
  });

  // Liste publique pour le sélecteur: filtrée selon les connexions autorisées de l'utilisateur connecté.
  app.get("/api/connections", async (req) => {
    const adminGroup = ssoSettings?.getRuntime().adminGroup ?? config.ENTRA_ADMIN_GROUP;
    const principal = users ? resolveRequestPrincipal(req, users, adminGroup ?? undefined) : null;
    return repo
      .list()
      .filter((c) => c.enabled && (!principal || canAccessConnection(principal.allowedConnections, c.id)))
      .map((c) => ({ id: c.id, name: c.name, kind: c.kind }));
  });

  app.get("/api/c/:connectionId/overview", async (req) => {
    const { range } = rangeSchema.parse(req.query);
    return metricsFor(req).overview(range);
  });

  app.get("/api/c/:connectionId/thresholds", async (req) => {
    const { connectionId } = z.object({ connectionId: connectionIdSchema }).parse(req.params);
    if (!repo.get(connectionId)) throw new HttpError(404, "Connexion introuvable");
    return thresholds.get(connectionId);
  });

  app.get("/api/c/:connectionId/apis/:apiId/thresholds", async (req) => {
    const { connectionId } = z.object({ connectionId: connectionIdSchema }).parse(req.params);
    const apiId = apiIdSchema.parse((req.params as { apiId: string }).apiId);
    if (!repo.get(connectionId)) throw new HttpError(404, "Connexion introuvable");
    return thresholds.getForApi(connectionId, apiId);
  });

  app.get("/api/c/:connectionId/rules", async (req) => {
    const { connectionId } = z.object({ connectionId: connectionIdSchema }).parse(req.params);
    if (!repo.get(connectionId)) throw new HttpError(404, "Connexion introuvable");
    return { rules: rules.list(connectionId), events: rules.listEvents(connectionId, 50) };
  });

  // Résumé sans secret des canaux actifs routés sur cette connexion (pour aperçu & ciblage des règles).
  app.get("/api/c/:connectionId/channels", async (req) => {
    const { connectionId } = z.object({ connectionId: connectionIdSchema }).parse(req.params);
    if (!repo.get(connectionId)) throw new HttpError(404, "Connexion introuvable");
    return channels?.listPublicForConnection(connectionId) ?? [];
  });

  app.get("/api/c/:connectionId/maintenances", async (req) => {
    const { connectionId } = z.object({ connectionId: connectionIdSchema }).parse(req.params);
    if (!repo.get(connectionId)) throw new HttpError(404, "Connexion introuvable");
    return maintenances.list(connectionId);
  });

  const buildStatusPage = async (connectionId: string, daysWindow: 7 | 30 | 90, isPublic = false) => {
    const conn = repo.get(connectionId);
    if (!conn || !conn.enabled) throw new HttpError(404, "Connexion introuvable ou désactivée");
    const svc = registry.get(connectionId);
    if (!svc) throw new HttpError(404, "Connexion introuvable ou désactivée");

    const th = thresholds.get(connectionId);
    const [overview, mList] = await Promise.all([svc.overview("7d"), Promise.resolve(maintenances.list(connectionId))]);
    const apis = overview.filter((a) => a.apiId !== "_unresolved");

    const storedInc = incidents.list(connectionId, 50);
    const rawIncidents = storedInc.length || conn.kind !== "mock" ? storedInc : (svc.demoIncidents?.() ?? []);
    const allIncidents = isPublic ? rawIncidents : enrichIncidents(connectionId, rawIncidents);
    const openIncidents = allIncidents
      .filter((i) => !i.resolvedAt)
      .map((i) =>
        isPublic
          ? {
              id: i.id,
              connectionId: i.connectionId,
              apiId: i.apiId,
              health: i.health,
              reason: i.reason,
              startedAt: i.startedAt,
              resolvedAt: i.resolvedAt,
              acknowledgedAt: i.acknowledgedAt,
              acknowledgedBy: null,
              resolvedBy: null,
            }
          : i,
      );

    // Construit les N derniers jours civils (UTC ISO YYYY-MM-DD).
    const today = new Date();
    const dayKeys = Array.from({ length: daysWindow }, (_, i) => {
      const d = new Date(today.getTime() - (daysWindow - 1 - i) * 86_400_000);
      return d.toISOString().slice(0, 10);
    });

    const rollupRows = daysWindow > 7 && rollups ? rollups.listForConnection(connectionId, daysWindow) : [];
    const rollupByApiDay = new Map<string, { req: number; err: number }>();
    for (const r of rollupRows) {
      rollupByApiDay.set(`${r.apiId}|${r.day}`, { req: r.requests, err: r.errors5xx });
    }

    const budgetInputs: { requests: number; errors5xx: number }[] = [];

    const apiDays = await Promise.all(
      apis.map(async (a) => {
        const pts = await svc.timeseries(a.apiId, "7d").catch(() => []);
        const byDay7d = new Map<string, { req: number; err: number }>();
        for (const p of pts) {
          const k = p.t.slice(0, 10);
          const cur = byDay7d.get(k) ?? { req: 0, err: 0 };
          cur.req += p.requests;
          cur.err += p.errors;
          byDay7d.set(k, cur);
        }
        let periodReq = 0;
        let periodErr = 0;
        const days = dayKeys.map((date) => {
          const from7d = byDay7d.get(date);
          const fromRollup = rollupByApiDay.get(`${a.apiId}|${date}`);
          const d = from7d && (!fromRollup || from7d.req >= fromRollup.req) ? from7d : (fromRollup ?? from7d);
          if (!d || d.req === 0) return { date, status: "no_data" as const, availability: 1, requests: 0, errors: 0 };
          periodReq += d.req;
          periodErr += d.err;
          budgetInputs.push({ requests: d.req, errors5xx: d.err });
          const rate = d.err / d.req;
          const avail = Math.max(0, (d.req - d.err) / d.req);
          const status = rate >= th.downErrorRate ? ("down" as const) : rate >= th.degradedErrorRate ? ("degraded" as const) : ("ok" as const);
          return { date, status, availability: avail, requests: d.req, errors: d.err };
        });
        const activeM = mList.find((m) => m.active && (m.apiId === null || m.apiId === a.apiId));
        const availabilityPeriod = periodReq > 0 ? Math.max(0, (periodReq - periodErr) / periodReq) : a.availability;
        return {
          apiId: a.apiId,
          health: a.health,
          healthReason: a.healthReason,
          availability7d: a.availability,
          availabilityPeriod,
          p95Ms: a.p95Ms,
          requests7d: a.requests,
          requestsPeriod: periodReq || a.requests,
          inMaintenance: Boolean(activeM),
          days,
        };
      }),
    );

    const totalReq7d = apis.reduce((s, a) => s + a.requests, 0);
    const totalErr7d = apis.reduce((s, a) => s + a.errors, 0);
    const globalAvailability7d = totalReq7d ? Math.max(0, (totalReq7d - totalErr7d) / totalReq7d) : 1;
    const periodTotals = budgetInputs.reduce(
      (acc, r) => ({ req: acc.req + r.requests, err: acc.err + r.errors5xx }),
      { req: 0, err: 0 },
    );
    const globalAvailabilityPeriod = periodTotals.req
      ? Math.max(0, (periodTotals.req - periodTotals.err) / periodTotals.req)
      : globalAvailability7d;

    const errorBudget = computeErrorBudget(
      budgetInputs.length ? budgetInputs : apis.map((a) => ({ requests: a.requests, errors5xx: a.errors })),
      daysWindow,
      th.sloTarget * 100,
    );

    const connProbes = (probes?.list(connectionId) ?? []).filter((p) => p.enabled);
    const probesSummary = {
      total: connProbes.length,
      ok: connProbes.filter((p) => p.lastOk === true).length,
      failing: connProbes.filter((p) => p.lastOk === false).length,
      list: connProbes.map((p) => ({
        id: p.id,
        apiId: p.apiId,
        name: p.name,
        lastCheckedAt: p.lastCheckedAt,
        lastOk: p.lastOk,
        lastStatus: p.lastStatus,
        lastLatencyMs: p.lastLatencyMs,
        lastError: isPublic ? null : p.lastError,
      })),
    };

    const anyDown = apis.some((a) => a.health === "down");
    const anyDegraded = apis.some((a) => a.health === "degraded");
    const activeGlobalMaintenance = mList.some((m) => m.active && m.apiId === null);

    return {
      connectionName: conn.name,
      generatedAt: new Date().toISOString(),
      daysWindow,
      sloTarget: th.sloTarget,
      globalAvailability7d,
      globalAvailabilityPeriod,
      errorBudget,
      probesSummary,
      overallStatus: anyDown ? "major_outage" : anyDegraded ? "degraded" : activeGlobalMaintenance ? "maintenance" : "operational",
      apis: apiDays,
      openIncidents,
      maintenances: mList,
    };
  };

  // Page Statut Métier / Mode Écran TV: état global + historique par jour (7/30/90 j) + SLO + sondes.
  app.get("/api/c/:connectionId/status-page", { preHandler: heavyMetricsLimit }, async (req) => {
    const { connectionId } = z.object({ connectionId: connectionIdSchema }).parse(req.params);
    const { days } = z.object({ days: z.coerce.number().int().refine((v) => v === 7 || v === 30 || v === 90).default(7) }).parse(req.query);
    return buildStatusPage(connectionId, days as 7 | 30 | 90, false);
  });

  // Lien public partageable (sans authentification) vérifié par jeton SHA-256.
  app.get("/api/public/status/:token", { preHandler: heavyMetricsLimit }, async (req) => {
    const { token } = z.object({ token: z.string().min(16).max(128) }).parse(req.params);
    const share = statusShares?.verify(token);
    if (!share) throw new HttpError(404, "Lien de statut invalide ou expiré");
    const page = await buildStatusPage(share.connectionId, 30, true);
    return { shareLabel: share.label, ...page };
  });

  // Sondes synthétiques (lecture seule pour onglet Statut / API).
  app.get("/api/c/:connectionId/probes", async (req) => {
    const { connectionId } = z.object({ connectionId: connectionIdSchema }).parse(req.params);
    if (!repo.get(connectionId)) throw new HttpError(404, "Connexion introuvable");
    return (probes?.list(connectionId) ?? []).map((p) => ({
      ...p,
      recentResults: probes?.listResults(p.id, 20) ?? [],
    }));
  });

  // Comparateur Avant / Après déploiement ou changement d'infrastructure.
  app.get("/api/c/:connectionId/changes/compare", { preHandler: heavyMetricsLimit }, async (req) => {
    const query = z
      .object({
        time: z.string().datetime(),
        apiId: apiIdSchema.optional(),
        windowMin: z.coerce.number().int().min(15).max(240).default(60),
      })
      .parse(req.query);

    const svc = metricsFor(req);
    const tMs = Date.parse(query.time);
    const winMs = query.windowMin * 60_000;
    const ageMs = Date.now() - tMs;
    const range = ageMs < 20 * 3_600_000 ? "24h" : "7d";

    const apiIds = query.apiId
      ? [query.apiId]
      : (await svc.overview(range)).filter((a) => a.apiId !== "_unresolved").map((a) => a.apiId);

    const perApiSeries = await Promise.all(apiIds.map((id) => svc.timeseries(id, range).catch(() => [])));

    // Fusionne les séries par timestamp si le changement porte sur plusieurs API.
    const mergedMap = new Map<string, TimePoint & { p95Weighted: number }>();
    for (const s of perApiSeries) {
      for (const p of s) {
        const cur = mergedMap.get(p.t) ?? { t: p.t, requests: 0, errors4xx: 0, errors: 0, p95Ms: 0, p95Weighted: 0 };
        cur.requests += p.requests;
        cur.errors4xx += p.errors4xx;
        cur.errors += p.errors;
        cur.p95Weighted += p.p95Ms * p.requests;
        cur.p95Ms = cur.requests ? Math.round(cur.p95Weighted / cur.requests) : 0;
        mergedMap.set(p.t, cur);
      }
    }
    const merged = [...mergedMap.values()].sort((a, b) => a.t.localeCompare(b.t));

    const summarize = (pts: TimePoint[]) => {
      const requests = pts.reduce((a, p) => a + p.requests, 0);
      const errors = pts.reduce((a, p) => a + p.errors, 0);
      const errors4xx = pts.reduce((a, p) => a + p.errors4xx, 0);
      const p95Ms = requests ? Math.round(pts.reduce((a, p) => a + p.p95Ms * p.requests, 0) / requests) : 0;
      const errorRate = requests ? errors / requests : 0;
      const availability = requests ? Math.max(0, (requests - errors) / requests) : 1;
      return { requests, errors, errors4xx, errorRate, availability, p95Ms };
    };

    const beforePts = merged.filter((p) => {
      const ts = Date.parse(p.t);
      return ts >= tMs - winMs && ts < tMs;
    });
    const afterPts = merged.filter((p) => {
      const ts = Date.parse(p.t);
      return ts >= tMs && ts <= tMs + winMs;
    });
    const aroundPts = merged.filter((p) => {
      const ts = Date.parse(p.t);
      return ts >= tMs - winMs * 1.5 && ts <= tMs + winMs * 1.5;
    });

    const before = summarize(beforePts);
    const after = summarize(afterPts);
    const p95DeltaMs = after.p95Ms - before.p95Ms;
    const p95Pct = before.p95Ms > 0 ? p95DeltaMs / before.p95Ms : null;
    const errorRatePts = (after.errorRate - before.errorRate) * 100;
    const requestsPct = before.requests > 0 ? (after.requests - before.requests) / before.requests : null;

    let verdict: "regression" | "improvement" | "neutral" | "insufficient_data" = "neutral";
    let summary = "Aucun impact significatif détecté sur le trafic, les erreurs ou la latence.";
    if (before.requests < 5 && after.requests < 5) {
      verdict = "insufficient_data";
      summary = "Volume de requêtes insuffisant autour de ce changement pour conclure.";
    } else if (errorRatePts >= 1.5 || (p95DeltaMs >= 150 && (p95Pct ?? 0) >= 0.25) || ((requestsPct ?? 0) <= -0.5 && before.requests >= 20)) {
      verdict = "regression";
      const causes: string[] = [];
      if (errorRatePts >= 1.5) causes.push(`taux 5xx +${errorRatePts.toFixed(2)} pts`);
      if (p95DeltaMs >= 150) causes.push(`latence p95 +${p95DeltaMs} ms`);
      if ((requestsPct ?? 0) <= -0.5) causes.push(`trafic ${Math.round((requestsPct ?? 0) * 100)} %`);
      summary = `Régression détectée après le changement : ${causes.join(", ")}.`;
    } else if (errorRatePts <= -1.0 || p95DeltaMs <= -100) {
      verdict = "improvement";
      summary = "Amélioration observée après le changement (baisse des erreurs ou de la latence).";
    }

    return {
      time: query.time,
      apiId: query.apiId ?? null,
      windowMin: query.windowMin,
      before,
      after,
      deltas: { p95DeltaMs, p95Pct, errorRatePts, requestsPct },
      verdict,
      summary,
      series: aroundPts.map(({ p95Weighted: _w, ...pt }) => pt),
    };
  });

  // Générateur de Post-Mortem / Rapport d'incident (JSON structuré + Markdown prêt à copier).
  app.get("/api/c/:connectionId/incidents/:incidentId/report", { preHandler: heavyMetricsLimit }, async (req) => {
    const { connectionId, incidentId } = z
      .object({ connectionId: connectionIdSchema, incidentId: z.string().max(100) })
      .parse(req.params);
    const conn = repo.get(connectionId);
    if (!conn) throw new HttpError(404, "Connexion introuvable");
    const svc = metricsFor(req);

    const stored = incidents.list(connectionId, 200);
    const allInc = stored.length || conn.kind !== "mock" ? stored : (svc.demoIncidents?.() ?? []);
    const found = allInc.find((i) => i.id === incidentId);
    if (!found) throw new HttpError(404, "Incident introuvable");
    const [inc] = enrichIncidents(connectionId, [found]);
    const notes = incidents.listNotes(inc!.id);

    const endMs = inc!.resolvedAt ? Date.parse(inc!.resolvedAt) : Date.now();
    const startMs = Date.parse(inc!.startedAt);
    const durationMinutes = Math.max(1, Math.round((endMs - startMs) / 60_000));
    const mttaMinutes = inc!.acknowledgedAt ? Math.max(0, Math.round((Date.parse(inc!.acknowledgedAt) - startMs) / 60_000)) : null;
    const isScope = inc!.apiId === CONNECTION_SCOPE;

    const [ops, chRes, reqs, backends] = await Promise.all([
      isScope ? Promise.resolve([]) : svc.operations(inc.apiId, "24h").catch(() => []),
      svc.changes("7d").catch(() => ({ available: false, events: [] })),
      isScope ? Promise.resolve([]) : svc.requests("24h", { apiId: inc.apiId, status: "5xx", limit: 5 }).catch(() => []),
      isScope
        ? Promise.resolve([])
        : (() => {
            const linked = functionApps.forApi(connectionId, inc.apiId);
            return linked.length ? svc.backend(linked.map((a) => ({ name: a.name, resourceId: a.resourceId })), "24h").catch(() => []) : Promise.resolve([]);
          })(),
    ]);

    const correlatedChanges = isScope
      ? []
      : annotateChanges(chRes.events, functionApps.list(connectionId))
          .filter((c) => {
            const t = Date.parse(c.time);
            return t <= startMs && t >= startMs - 60 * 60_000 && concernsApi(c, inc.apiId);
          })
          .slice(0, 5);

    const topOperations = ops.filter((o) => o.errors > 0 || o.p95Ms >= 800).slice(0, 5);
    const topExceptions = backends.flatMap((b) => b.topExceptions.map((e) => ({ app: b.name, ...e }))).sort((a, b) => b.count - a.count).slice(0, 5);
    const failingDependencies = backends
      .flatMap((b) => (b.topDependencies ?? []).filter((d) => d.failed > 0).map((d) => ({ app: b.name, ...d })))
      .slice(0, 5);
    const sampleTraces = reqs.slice(0, 5).map((r) => ({
      time: r.time,
      operation: r.operation,
      responseCode: r.responseCode,
      totalTimeMs: r.totalTimeMs,
      correlationId: r.correlationId,
      errorMessage: r.errorMessage,
    }));

    const fmtFr = (iso: string) => new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
    const lines: string[] = [
      `# Post-Mortem Incident — ${isScope ? "Source de données" : inc!.apiId}`,
      "",
      `- **Connexion** : ${conn.name}`,
      `- **État** : ${inc!.resolvedAt ? "Résolu" : "En cours"} (${inc!.health === "down" ? "En panne" : "Dégradée"})`,
      `- **Cause détectée** : ${reasonLabel(inc!.reason)}`,
      `- **Début** : ${fmtFr(inc!.startedAt)}`,
      `- **Fin** : ${inc!.resolvedAt ? fmtFr(inc!.resolvedAt) : "En attente de rétablissement"}${inc!.resolvedBy ? ` (clôturé par ${inc!.resolvedBy})` : ""}`,
      `- **Durée** : ${durationMinutes} min`,
      ...(inc!.acknowledgedAt
        ? [`- **Prise en charge** : ${fmtFr(inc!.acknowledgedAt)} par ${inc!.acknowledgedBy ?? "—"} (MTTA : ${mttaMinutes} min)`]
        : []),
      ...(inc!.externalTicket
        ? [
            `- **Ticket Freshservice** : #${inc!.externalTicket.ticketId}${inc!.externalTicket.url ? ` (${inc!.externalTicket.url})` : ""}`,
          ]
        : []),
      "",
    ];

    if (notes.length) {
      lines.push("## Notes d'investigation");
      for (const n of notes) {
        lines.push(`- **${n.author}** (${fmtFr(n.createdAt)}) : ${n.content}`);
      }
      lines.push("");
    }

    if (correlatedChanges.length) {
      lines.push("## Changements corrélés (1 h avant le début)");
      for (const c of correlatedChanges) {
        lines.push(`- ${fmtFr(c.time)} · **${c.kind}** sur \`${c.resource}\`${c.apiId ? ` (${c.apiId})` : ""} — ${c.status}`);
      }
      lines.push("");
    }
    if (topOperations.length) {
      lines.push("## Opérations les plus impactées");
      for (const o of topOperations) {
        lines.push(`- \`${o.operation}\` : ${o.errors} err. 5xx (${(o.errorRate * 100).toFixed(2)} %), p95 ${o.p95Ms} ms`);
      }
      lines.push("");
    }
    if (topExceptions.length) {
      lines.push("## Exceptions backend dominantes");
      for (const e of topExceptions) {
        lines.push(`- \`${e.type}\` (${e.app}${e.where ? ` · ${e.where}` : ""}) : ${e.count}×`);
      }
      lines.push("");
    }
    if (failingDependencies.length) {
      lines.push("## Dépendances externes en échec");
      for (const d of failingDependencies) {
        lines.push(`- **${d.name}** (${d.type}) : ${d.failed} échec(s), p95 ${d.p95Ms} ms`);
      }
      lines.push("");
    }
    if (sampleTraces.length) {
      lines.push("## Exemples de traces (CorrelationId)");
      for (const t of sampleTraces) {
        lines.push(`- \`${t.correlationId}\` · ${t.operation} → HTTP ${t.responseCode} (${t.totalTimeMs} ms)`);
      }
      lines.push("");
    }

    return {
      incident: inc,
      durationMinutes,
      mttaMinutes,
      notes,
      topOperations,
      correlatedChanges,
      topExceptions,
      failingDependencies,
      sampleTraces,
      markdown: lines.join("\n"),
    };
  });

  app.get("/api/c/:connectionId/apis/:apiId/timeseries", async (req) => {
    const apiId = apiIdSchema.parse((req.params as { apiId: string }).apiId);
    const { range } = rangeSchema.parse(req.query);
    return metricsFor(req).timeseries(apiId, range);
  });

  app.get("/api/c/:connectionId/apis/:apiId/timeseries/compare", async (req) => {
    const apiId = apiIdSchema.parse((req.params as { apiId: string }).apiId);
    const { range, offset } = z
      .object({
        range: z.enum(["1h", "6h", "24h", "7d"]).default("1h"),
        offset: z.enum(["1d", "7d"]).default("1d"),
      })
      .parse(req.query);
    const svc = metricsFor(req);
    const offsetDays = offset === "7d" ? 7 : 1;
    const [current, previous] = await Promise.all([
      svc.timeseries(apiId, range),
      svc.timeseriesOffset ? svc.timeseriesOffset(apiId, range, offsetDays) : Promise.resolve([]),
    ]);

    const aggSide = (pts: TimePoint[]) => {
      const reqs = pts.reduce((a, p) => a + p.requests, 0);
      const errs = pts.reduce((a, p) => a + p.errors, 0);
      const p95 = reqs ? Math.round(pts.reduce((a, p) => a + p.p95Ms * p.requests, 0) / reqs) : 0;
      const errRate = reqs ? errs / reqs : 0;
      return { reqs, p95, errRate };
    };
    const curAgg = aggSide(current);
    const prevAgg = aggSide(previous);

    return {
      offset,
      points: previous,
      deltas: {
        requestsPct: prevAgg.reqs >= 10 ? (curAgg.reqs - prevAgg.reqs) / prevAgg.reqs : null,
        p95DeltaMs: curAgg.p95 - prevAgg.p95,
        p95Pct: prevAgg.p95 > 0 ? (curAgg.p95 - prevAgg.p95) / prevAgg.p95 : null,
        errorRatePts: +((curAgg.errRate - prevAgg.errRate) * 100).toFixed(2),
      },
    };
  });

  app.get("/api/c/:connectionId/consumers", async (req) => {
    const { range } = rangeSchema.parse(req.query);
    const svc = metricsFor(req);
    return svc.consumers ? svc.consumers(range) : [];
  });

  app.get("/api/c/:connectionId/apis/:apiId/consumers", async (req) => {
    const apiId = apiIdSchema.parse((req.params as { apiId: string }).apiId);
    const { range } = rangeSchema.parse(req.query);
    const svc = metricsFor(req);
    return svc.consumers ? svc.consumers(range, apiId) : [];
  });

  app.get("/api/c/:connectionId/apis/:apiId/operations", async (req) => {
    const apiId = apiIdSchema.parse((req.params as { apiId: string }).apiId);
    const { range } = rangeSchema.parse(req.query);
    return metricsFor(req).operations(apiId, range);
  });

  app.get("/api/c/:connectionId/apis/:apiId/status-codes", async (req) => {
    const apiId = apiIdSchema.parse((req.params as { apiId: string }).apiId);
    const { range } = rangeSchema.parse(req.query);
    return metricsFor(req).statusCodes(apiId, range);
  });

  // Explorateur de requêtes (remplace Log Analytics pour les investigations courantes).
  app.get("/api/c/:connectionId/requests", async (req) => {
    const filter = requestsQuerySchema.parse(req.query);
    return metricsFor(req).requests(filter.range, filter);
  });

  // Trace bout-en-bout par CorrelationId (APIM + Function App + Dépendances + Exceptions).
  app.get("/api/c/:connectionId/trace/:correlationId", async (req) => {
    const { connectionId } = z.object({ connectionId: connectionIdSchema }).parse(req.params);
    const correlationId = correlationIdSchema.parse((req.params as { correlationId: string }).correlationId);
    const svc = metricsFor(req);
    const allApps = functionApps.list(connectionId);
    // On tente d'abord de retrouver l'API pour limiter aux Function Apps liées (sinon toutes).
    const firstPass = await svc.trace(correlationId, []);
    if (!firstPass.found || !firstPass.request) return firstPass;
    const linked = functionApps.forApi(connectionId, firstPass.request.apiId);
    const targetApps = linked.length ? linked : allApps;
    if (!targetApps.length) return firstPass;
    return svc.trace(correlationId, targetApps.map((a) => ({ name: a.name, resourceId: a.resourceId })));
  });

  // Topologie consolidée: Passerelle APIM -> APIs -> Function Apps -> Dépendances externes.
  app.get("/api/c/:connectionId/topology", async (req): Promise<TopologyData> => {
    const { connectionId } = z.object({ connectionId: connectionIdSchema }).parse(req.params);
    const { range } = rangeSchema.parse(req.query);
    const conn = repo.get(connectionId);
    const svc = metricsFor(req);
    const apps = functionApps.list(connectionId);

    const [apis, backends] = await Promise.all([
      svc.overview(range),
      apps.length ? svc.backend(apps.map((a) => ({ name: a.name, resourceId: a.resourceId })), range) : Promise.resolve([]),
    ]);

    const totalReq = apis.reduce((a, x) => a + x.requests, 0);
    const totalErr = apis.reduce((a, x) => a + x.errors, 0);
    const weightedP95 = totalReq ? Math.round(apis.reduce((a, x) => a + x.p95Ms * x.requests, 0) / totalReq) : 0;

    const appApiMap = new Map(apps.map((a) => [a.name, a.apiIds]));
    const backendByName = new Map(backends.map((b) => [b.name, b]));

    const depAgg = new Map<
      string,
      { name: string; type: string; target: string; count: number; failed: number; p95Sum: number; apps: Set<string> }
    >();

    const topoApps = apps.map((a) => {
      const b = backendByName.get(a.name);
      const depNames: string[] = [];
      for (const d of b?.topDependencies ?? []) {
        depNames.push(d.name);
        const key = `${d.type}|${d.name}`;
        const cur = depAgg.get(key) ?? {
          name: d.name,
          type: d.type,
          target: d.target,
          count: 0,
          failed: 0,
          p95Sum: 0,
          apps: new Set<string>(),
        };
        cur.count += d.count;
        cur.failed += d.failed;
        cur.p95Sum += d.p95Ms * Math.max(1, d.count);
        cur.apps.add(a.name);
        depAgg.set(key, cur);
      }
      return {
        name: a.name,
        ok: b?.ok ?? true,
        requests: b?.requests ?? 0,
        failed: b?.failed ?? 0,
        failureRate: b?.failureRate ?? 0,
        exceptions: b?.exceptions ?? 0,
        p95Ms: b?.p95Ms ?? 0,
        instances: b?.instances ?? 0,
        apiIds: appApiMap.get(a.name) ?? [],
        dependencies: [...new Set(depNames)],
      };
    });

    return {
      gateway: {
        name: conn?.name ?? "APIM Gateway",
        requests: totalReq,
        errors: totalErr,
        errorRate: totalReq ? totalErr / totalReq : 0,
        p95Ms: weightedP95,
        availability: totalReq ? Math.max(0, (totalReq - totalErr) / totalReq) : 1,
      },
      apis: apis
        .filter((a) => a.apiId !== "_unresolved")
        .map((a) => ({
          apiId: a.apiId,
          health: a.health,
          healthReason: a.healthReason,
          requests: a.requests,
          errors: a.errors,
          errorRate: a.errorRate,
          p95Ms: a.p95Ms,
          backendP95Ms: a.backendP95Ms,
          gatewayP95Ms: a.gatewayP95Ms,
          availability: a.availability,
          functionApps: apps.filter((f) => f.apiIds.includes(a.apiId)).map((f) => f.name),
        })),
      functionApps: topoApps,
      dependencies: [...depAgg.values()].map((d) => {
        const totalDepCount = Math.max(1, d.count);
        return {
          name: d.name,
          type: d.type,
          target: d.target,
          count: d.count,
          failed: d.failed,
          p95Ms: Math.round(d.p95Sum / totalDepCount),
          fromApps: [...d.apps],
        };
      }),
    };
  });

  // Historique des incidents détectés par la surveillance (en cours d'abord, puis du plus récent au plus ancien).
  app.get("/api/c/:connectionId/incidents", async (req) => {
    const { connectionId } = z.object({ connectionId: connectionIdSchema }).parse(req.params);
    const conn = repo.get(connectionId);
    if (!conn) throw new HttpError(404, "Connexion introuvable");
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    const stored = incidents.list(connectionId, limit);
    if (stored.length || conn.kind !== "mock") return enrichIncidents(connectionId, stored);
    return registry.get(connectionId)?.demoIncidents?.().slice(0, limit) ?? [];
  });

  app.get("/api/c/:connectionId/incidents/:incidentId/notes", async (req) => {
    const { connectionId, incidentId } = z
      .object({ connectionId: connectionIdSchema, incidentId: z.string().max(100) })
      .parse(req.params);
    if (!repo.get(connectionId)) throw new HttpError(404, "Connexion introuvable");
    const inc = incidents.get(incidentId);
    if (inc && inc.connectionId !== connectionId) throw new HttpError(404, "Incident introuvable");
    return inc ? incidents.listNotes(incidentId) : [];
  });

  // Déploiements, changements de configuration, échanges de slot, redémarrages, modifications d'API.
  app.get("/api/c/:connectionId/changes", async (req) => {
    const { range } = rangeSchema.parse(req.query);
    const { connectionId } = z.object({ connectionId: connectionIdSchema }).parse(req.params);
    const res = await metricsFor(req).changes(range);
    return { ...res, events: annotateChanges(res.events, functionApps.list(connectionId)) };
  });

  // Télémétrie backend des Function Apps qui servent cette API (Application Insights).
  app.get("/api/c/:connectionId/apis/:apiId/backend", async (req) => {
    const apiId = apiIdSchema.parse((req.params as { apiId: string }).apiId);
    const { range } = rangeSchema.parse(req.query);
    const { connectionId } = z.object({ connectionId: connectionIdSchema }).parse(req.params);
    const svc = metricsFor(req);
    const linked = functionApps.forApi(connectionId, apiId);
    if (!linked.length) return [];
    const results = await svc.backend(linked.map((a) => ({ name: a.name, resourceId: a.resourceId })), range);
    // Le détail technique d'une erreur d'accès est réservé à l'administrateur.
    return results.map(({ detail: _detail, ...r }) => r);
  });
}
