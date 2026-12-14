import assert from "node:assert/strict";
import { createHmac, createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import Fastify from "fastify";
import { ZodError } from "zod";
import { buildApp } from "./app.js";
import { AuditRepo } from "./audit.js";
import { ChangeSeenRepo } from "./changeStore.js";
import { APP_INSIGHTS_RESOURCE_ID, FunctionAppRepo } from "./functionApps.js";
import { mapBackend, failedBackend } from "./backend.js";
import { annotateChanges, classifyOperation, concernsApi, parseResourceId, toChangeEvents } from "./changes.js";
import { ChannelRepo } from "./channels.js";
import { ConnectionRepo } from "./connections.js";
import { openDb } from "./db.js";
import { HttpError } from "./errors.js";
import { IncidentRepo } from "./incidents.js";
import { decide, Monitor, type MonitorConfig } from "./monitor.js";
import {
  assertAllowedChannelUrl,
  assertAllowedWebhook,
  assertResolvedHostPublic,
  assertValidFreshserviceDomain,
  buildChangeCard,
  buildDiscordPayload,
  buildEmailIncident,
  buildFreshserviceTicketPayload,
  buildFreshserviceWebhookPayload,
  buildPagerDutyPayload,
  buildRuleCard,
  buildSlackPayload,
  buildTeamsCard,
  buildWebhookPayload,
  DEFAULT_ALLOWED_HOSTS,
  isPrivateIp,
  sendWebhook,
  signWebhookPayload,
  TeamsNotifier,
  type ChangeNotice,
  type NotifyEvent,
  type RuleNotice,
} from "./notify.js";
import { isWithinSchedule, validateAlertSchedule, type AlertSchedule } from "./schedule.js";
import { assertSafeSmtpHost, sendSmtpEmail } from "./smtp.js";
import { resolvePrincipal, SESSION_COOKIE } from "./auth.js";
import { computeHealth, DEFAULT_THRESHOLDS } from "./health.js";
import { isClient4xxCode, isErrorCode, isIgnoredCode, kqlClient4xxCondition, kqlErrorCondition, matchesCodeToken } from "./httpCodes.js";
import { extractCallerIp, isValidIpEntry, kqlAllowedIpCondition, kqlPerApiIpAllowedExpr, matchesAllowedIp, normalizeIpEntry, normalizeIpList } from "./ipFilter.js";
import { MaintenanceRepo } from "./maintenances.js";
import { createRateLimiter } from "./rateLimit.js";
import { adminRoutes } from "./routes/admin.js";
import { metricsRoutes } from "./routes/metrics.js";
import { compareThreshold, evaluateRule } from "./ruleEngine.js";
import { WatchRuleRepo } from "./rules.js";
import { MetricsRegistry } from "./services/registry.js";
import { SsoSettingsRepo } from "./ssoSettings.js";
import { ThresholdRepo } from "./thresholds.js";
import { buildMicrosoftAuthUrl, createPkcePair, sanitizeReturnTo, signStateCookie, verifyMicrosoftIdToken, verifyStateCookie } from "./oidc.js";
import { canAccessConnection, hasPermission, UserRepo } from "./users.js";
import type { ApiSummary, ChangeEvent, ChangesResult, Health, HealthReason, MetricsService } from "./types.js";

const cfg = { confirmChecks: 2, resolveChecks: 3 };

describe("decide (anti-bruit)", () => {
  const bad = { health: "down", reason: "errors" } as const;
  const ok = { health: "ok", reason: null } as const;

  it("n'ouvre pas d'incident sur une seule vérification mauvaise", () => {
    const r = decide({ bad: 0, ok: 0 }, undefined, bad, cfg);
    assert.equal(r.decision.kind, "none");
  });

  it("ouvre l'incident à la deuxième vérification mauvaise consécutive", () => {
    const r = decide({ bad: 1, ok: 0 }, undefined, bad, cfg);
    assert.deepEqual(r.decision, { kind: "open", health: "down", reason: "errors" });
  });

  it("une vérification ok entre deux mauvaises remet le compteur à zéro", () => {
    let t = decide({ bad: 0, ok: 0 }, undefined, bad, cfg).track;
    t = decide(t, undefined, ok, cfg).track;
    assert.equal(decide(t, undefined, bad, cfg).decision.kind, "none");
  });

  it("n'alerte plus tant que l'incident dure, sauf aggravation", () => {
    assert.equal(decide({ bad: 5, ok: 0 }, { health: "down" }, bad, cfg).decision.kind, "none");
    assert.equal(decide({ bad: 5, ok: 0 }, { health: "degraded" }, { health: "degraded", reason: "latency" }, cfg).decision.kind, "none");
    assert.equal(decide({ bad: 5, ok: 0 }, { health: "degraded" }, bad, cfg).decision.kind, "escalate");
    // Une amélioration (en panne -> dégradée) ne notifie pas.
    assert.equal(decide({ bad: 5, ok: 0 }, { health: "down" }, { health: "degraded", reason: "latency" }, cfg).decision.kind, "none");
  });

  it("ne clôt l'incident qu'après plusieurs vérifications ok", () => {
    assert.equal(decide({ bad: 0, ok: 1 }, { health: "down" }, ok, cfg).decision.kind, "none");
    assert.equal(decide({ bad: 0, ok: 2 }, { health: "down" }, ok, cfg).decision.kind, "resolve");
  });

  it("ignore 'unknown' (aucune information)", () => {
    const t = { bad: 1, ok: 2 };
    const r = decide(t, { health: "down" }, { health: "unknown", reason: null }, cfg);
    assert.deepEqual(r, { track: t, decision: { kind: "none" } });
  });
});

// --- Monitor de bout en bout avec une base en mémoire et des faux services ---

function setup(opts: { includeMock?: boolean } = {}) {
  const db = openDb(":memory:");
  const key = randomBytes(32);
  const repo = new ConnectionRepo(db, key);
  const incidents = new IncidentRepo(db);
  const conn = repo.create({
    name: "Prod",
    kind: "loganalytics",
    workspaceId: "11111111-1111-1111-1111-111111111111",
    auth: "host",
    enabled: true,
  });

  const state: {
    apis: Pick<ApiSummary, "apiId" | "health" | "healthReason">[];
    failing: boolean;
    changes: ChangesResult;
  } = { apis: [], failing: false, changes: { available: true, events: [] } };
  const svc = {
    changes: async () => state.changes,
    overview: async () => {
      if (state.failing) throw new Error("401 token expiré");
      return state.apis.map((a) => ({ requests: 0, errors4xx: 0, errors: 0, errorRate: 0, p95Ms: 0, ...a }));
    },
  } as unknown as MetricsService;

  const events: NotifyEvent[] = [];
  const changeNotices: ChangeNotice[] = [];
  const monitorCfg: MonitorConfig = {
    confirmChecks: 2,
    resolveChecks: 3,
    sourceFailureChecks: 2,
    includeMock: opts.includeMock ?? false,
    changesCheckMs: 0,
  };
  const quiet = { info: () => {}, warn: () => {}, error: () => {} };
  const monitor = new Monitor({
    repo,
    incidents,
    registry: { get: (id) => (id === conn.id ? svc : undefined) },
    notifier: { notify: async (e) => void events.push(e), notifyChange: async (n) => void changeNotices.push(n) },
    changesSeen: new ChangeSeenRepo(db),
    functionApps: new FunctionAppRepo(db),
    cfg: monitorCfg,
    log: quiet,
  });
  const set = (apiId: string, health: Health, reason: HealthReason | null = null) => {
    state.apis = [{ apiId, health, healthReason: reason }];
  };
  return { db, repo, incidents, conn, monitor, events, changeNotices, state, set, key };
}

describe("Monitor", () => {
  it("ouvre un incident confirmé, notifie une seule fois, puis notifie le rétablissement", async () => {
    const s = setup();
    s.set("orders", "down", "errors");

    await s.monitor.tick();
    assert.equal(s.events.length, 0, "pas d'alerte à la première vérification");

    await s.monitor.tick();
    assert.equal(s.events.length, 1);
    assert.equal(s.events[0]!.type, "opened");
    assert.equal(s.events[0]!.apiId, "orders");
    assert.equal(s.incidents.listOpen().length, 1);

    await s.monitor.tick();
    await s.monitor.tick();
    assert.equal(s.events.length, 1, "pas de notification répétée pendant l'incident");

    s.set("orders", "ok");
    await s.monitor.tick();
    await s.monitor.tick();
    assert.equal(s.events.length, 1, "pas encore rétabli (3 vérifications requises)");
    await s.monitor.tick();
    assert.equal(s.events.length, 2);
    assert.equal(s.events[1]!.type, "resolved");
    assert.ok(s.events[1]!.resolvedAt);
    assert.equal(s.incidents.listOpen().length, 0);
  });

  it("notifie l'aggravation dégradée -> en panne", async () => {
    const s = setup();
    s.set("orders", "degraded", "latency");
    await s.monitor.tick();
    await s.monitor.tick();
    s.set("orders", "down", "errors");
    await s.monitor.tick();
    assert.deepEqual(s.events.map((e) => e.type), ["opened", "escalated"]);
    assert.equal(s.incidents.findOpen(s.conn.id, "orders")!.health, "down");
  });

  it("une source injoignable devient un incident de connexion, puis se rétablit", async () => {
    const s = setup();
    s.state.failing = true;
    await s.monitor.tick();
    assert.equal(s.events.length, 0);
    await s.monitor.tick(); // 2e échec = seuil
    assert.equal(s.events.length, 1);
    assert.equal(s.events[0]!.apiId, "_connection");
    assert.equal(s.events[0]!.reason, "source_unreachable");

    s.state.failing = false;
    await s.monitor.tick();
    await s.monitor.tick();
    await s.monitor.tick();
    assert.equal(s.events.at(-1)!.type, "resolved");
  });

  it("une base neuve démarre vierge (aucune connexion, Function App, règle ni incident)", () => {
    const db = openDb(":memory:");
    assert.equal(new ConnectionRepo(db, randomBytes(32)).list().length, 0);
    assert.equal(new IncidentRepo(db).listOpen().length, 0);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM function_apps").get() as { n: number }).n, 0);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM watch_rules").get() as { n: number }).n, 0);
  });

  it("avec enableDemo=true, initialise une connexion de démonstration générique", async () => {
    const db = openDb(":memory:", "WAL", { enableDemo: true });
    const repo = new ConnectionRepo(db, randomBytes(32));
    const conns = repo.list();
    assert.equal(conns.length, 1);
    assert.equal(conns[0]!.id, "demo");
    assert.equal(conns[0]!.kind, "mock");
    const reg = new MetricsRegistry(repo);
    const svc = reg.get("demo");
    assert.ok(svc);
    const apis = await svc.overview("1h");
    assert.equal(apis.length, 6);
    assert.ok(apis.some((a) => a.apiId === "orders-api"));
  });

  it("clôt sans notifier les incidents d'une connexion désactivée", async () => {
    const s = setup();
    s.set("orders", "down", "errors");
    await s.monitor.tick();
    await s.monitor.tick();
    assert.equal(s.incidents.listOpen().length, 1);

    s.repo.update(s.conn.id, { name: "Prod", kind: "loganalytics", workspaceId: s.conn.workspaceId!, auth: "host", enabled: false });
    await s.monitor.tick();
    assert.equal(s.incidents.listOpen().length, 0);
    assert.equal(s.events.length, 1, "aucune notification de rétablissement");
  });

  it("une erreur du notifieur n'empêche pas l'incident d'être enregistré", async () => {
    const s = setup();
    const monitor = new Monitor({
      repo: s.repo,
      incidents: s.incidents,
      registry: { get: () => ({ overview: async () => [{ apiId: "a", health: "down", healthReason: "errors" }] }) as unknown as MetricsService },
      notifier: { notify: async () => { throw new Error("Teams HS"); }, notifyChange: async () => {} },
      changesSeen: new ChangeSeenRepo(s.db),
      functionApps: new FunctionAppRepo(s.db),
      cfg: { confirmChecks: 1, resolveChecks: 3, sourceFailureChecks: 3, includeMock: false, changesCheckMs: 0 },
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });
    await monitor.tick();
    assert.equal(s.incidents.listOpen().length, 1);
  });
});

describe("Webhook Teams: anti-SSRF", () => {
  const ok = (u: string) => assert.doesNotThrow(() => assertAllowedWebhook(u, DEFAULT_ALLOWED_HOSTS));
  const ko = (u: string) => assert.throws(() => assertAllowedWebhook(u, DEFAULT_ALLOWED_HOSTS));

  it("accepte les domaines Microsoft attendus", () => {
    ok("https://prod-12.westeurope.logic.azure.com:443/workflows/abc/triggers/manual/paths/invoke?sig=x");
    ok("https://contoso.webhook.office.com/webhookb2/abc");
    ok("https://abc.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/x");
  });

  it("refuse http, hôtes internes, faux sous-domaines et identifiants dans l'URL", () => {
    ko("http://prod.logic.azure.com/x");
    ko("https://localhost/x");
    ko("https://127.0.0.1/x");
    ko("https://169.254.169.254/latest/meta-data");
    ko("https://logic.azure.com.evil.com/x");
    ko("https://evillogic.azure.com/x");
    ko("https://user:pw@prod.logic.azure.com/x");
    ko("pas une url");
  });
});

describe("TeamsNotifier", () => {
  const url = "https://prod-1.westeurope.logic.azure.com/workflows/abc?sig=SECRET";
  const mk = (fetchImpl: typeof fetch, delays = [0, 0]) => {
    const db = openDb(":memory:");
    const channels = new ChannelRepo(db, randomBytes(32));
    const notifier = new TeamsNotifier(channels, { publicUrl: "https://app", allowedHosts: DEFAULT_ALLOWED_HOSTS, fetchImpl, retryDelaysMs: delays });
    return { channels, notifier };
  };
  const ev = (health: "down" | "degraded"): NotifyEvent => ({
    type: "opened", connectionId: "c1", connectionName: "Prod", apiId: "orders", health, reason: "errors", startedAt: new Date().toISOString(),
  });

  it("envoie la carte, sans suivre de redirection, et note le succès", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const { channels, notifier } = mk((async (u: URL, init: RequestInit) => (calls.push({ url: String(u), init }), new Response(null, { status: 202 }))) as unknown as typeof fetch);
    const ch = channels.create({ name: "Astreinte", url, minSeverity: "degraded", enabled: true, notifyChanges: false }, new URL(url).hostname);

    await notifier.notify(ev("down"));
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.init.redirect, "manual");
    assert.match(String(calls[0]!.init.body), /orders est en panne/);
    assert.equal(channels.get(ch.id)!.lastStatus!.ok, true);
  });

  it("respecte la gravité minimale du canal", async () => {
    let n = 0;
    const { channels, notifier } = mk((async () => (n++, new Response(null, { status: 202 }))) as unknown as typeof fetch);
    channels.create({ name: "Critique", url, minSeverity: "down", enabled: true, notifyChanges: false }, "x");
    await notifier.notify(ev("degraded"));
    assert.equal(n, 0);
    await notifier.notify(ev("down"));
    assert.equal(n, 1);
  });

  it("réessaie après un échec transitoire", async () => {
    let n = 0;
    const { channels, notifier } = mk((async () => (++n < 3 ? new Response(null, { status: 503 }) : new Response(null, { status: 202 }))) as unknown as typeof fetch);
    const ch = channels.create({ name: "A", url, minSeverity: "degraded", enabled: true, notifyChanges: false }, "x");
    await notifier.notify(ev("down"));
    assert.equal(n, 3);
    assert.equal(channels.get(ch.id)!.lastStatus!.ok, true);
  });

  it("note l'échec définitif sans lever d'erreur, et n'expose jamais l'URL", async () => {
    const { channels, notifier } = mk((async () => new Response(null, { status: 500 })) as unknown as typeof fetch);
    const ch = channels.create({ name: "A", url, minSeverity: "degraded", enabled: true, notifyChanges: false }, new URL(url).hostname);
    await notifier.notify(ev("down"));
    const dto = channels.get(ch.id)!;
    assert.equal(dto.lastStatus!.ok, false);
    assert.ok(!JSON.stringify(dto).includes("SECRET"));
  });

  it("ne contacte pas un canal dont l'URL ne passe plus la liste blanche", async () => {
    let n = 0;
    const { channels, notifier } = mk((async () => (n++, new Response(null, { status: 202 }))) as unknown as typeof fetch);
    channels.create({ name: "A", url: "https://evil.example.com/x", minSeverity: "degraded", enabled: true, notifyChanges: false }, "evil.example.com");
    await notifier.notify(ev("down"));
    assert.equal(n, 0);
  });

  it("la carte contient la durée au rétablissement et un lien vers l'API", () => {
    const start = new Date(Date.now() - 23 * 60_000).toISOString();
    const card = JSON.stringify(buildTeamsCard({ ...ev("down"), type: "resolved", startedAt: start, resolvedAt: new Date().toISOString() }, "https://app"));
    assert.match(card, /rétablie/);
    assert.match(card, /23 min/);
    assert.match(card, /https:\/\/app\/apis\/orders\?c=c1/);
  });
});

// --- Changements (journal d'activité) ---------------------------------------------------------

describe("classifyOperation", () => {
  const cases: [string, string | null][] = [
    ["MICROSOFT.WEB/SITES/RESTART/ACTION", "restart"],
    ["Microsoft.Web/sites/slots/restart/action", "restart"],
    ["MICROSOFT.WEB/SITES/STOP/ACTION", "stop_start"],
    ["MICROSOFT.WEB/SITES/START/ACTION", "stop_start"],
    ["MICROSOFT.WEB/SITES/SLOTS/SLOTSSWAP/ACTION", "slot_swap"],
    ["MICROSOFT.WEB/SITES/SLOTSSWAP/ACTION", "slot_swap"],
    ["MICROSOFT.WEB/SITES/SOURCECONTROLS/WRITE", "deployment"],
    ["MICROSOFT.WEB/SITES/HOST/SYNC/ACTION", "deployment"],
    ["MICROSOFT.WEB/SITES/CONFIG/WRITE", "config"],
    ["MICROSOFT.WEB/SITES/CONFIG/APPSETTINGS/WRITE", "config"],
    ["MICROSOFT.WEB/SITES/WRITE", "config"],
    ["MICROSOFT.APIMANAGEMENT/SERVICE/APIS/WRITE", "api_change"],
    ["MICROSOFT.APIMANAGEMENT/SERVICE/APIS/OPERATIONS/WRITE", "api_change"],
    ["MICROSOFT.APIMANAGEMENT/SERVICE/APIS/POLICIES/WRITE", "api_change"],
    ["MICROSOFT.APIMANAGEMENT/SERVICE/APIS/RELEASES/WRITE", "api_change"],
    ["MICROSOFT.APIMANAGEMENT/SERVICE/NAMEDVALUES/WRITE", "config"],
    // Lectures et listings: du bruit, jamais un changement.
    ["MICROSOFT.WEB/SITES/CONFIG/LIST/ACTION", null],
    ["MICROSOFT.WEB/SITES/PUBLISHXML/ACTION", null],
    ["MICROSOFT.APIMANAGEMENT/SERVICE/SUBSCRIPTIONS/LISTSECRETS/ACTION", null],
    ["MICROSOFT.COMPUTE/VIRTUALMACHINES/WRITE", null],
  ];
  for (const [op, kind] of cases) {
    it(`${op} -> ${kind}`, () => assert.equal(classifyOperation(op), kind));
  }
});

describe("parseResourceId", () => {
  it("Function App et slot", () => {
    const r = parseResourceId("/subscriptions/s/resourceGroups/rg/providers/Microsoft.Web/sites/func-core-prd/slots/staging");
    assert.deepEqual(r, { resourceType: "function_app", resource: "func-core-prd", slot: "staging", apiId: null });
  });
  it("API APIM, sans le suffixe de révision", () => {
    const r = parseResourceId("/subscriptions/s/resourceGroups/rg/providers/Microsoft.ApiManagement/service/apim-prd/apis/orders-api;rev=2");
    assert.deepEqual(r, { resourceType: "apim", resource: "apim-prd", slot: null, apiId: "orders-api" });
  });
  it("ressource inconnue", () => assert.equal(parseResourceId("/subscriptions/s/providers/Microsoft.Sql/servers/x"), null));
});

describe("toChangeEvents", () => {
  const site = "/subscriptions/s/resourceGroups/rg/providers/Microsoft.Web/sites/func-core-prd";
  const base = { operation: "MICROSOFT.WEB/SITES/SOURCECONTROLS/WRITE", resourceId: site, caller: "alice@exemple.com" };

  it("dédoublonne les lignes d'une même opération et trie du plus récent au plus ancien", () => {
    const ev = toChangeEvents(
      [
        { ...base, time: "2026-12-09T10:00:00Z", status: "Succeeded", correlationId: "c1" },
        { ...base, time: "2026-12-09T10:00:02Z", status: "Succeeded", correlationId: "c1" },
        { ...base, time: "2026-12-09T12:00:00Z", status: "Succeeded", correlationId: "c2" },
      ],
      { includeActor: false },
    );
    assert.equal(ev.length, 2);
    assert.ok(ev[0]!.time > ev[1]!.time);
  });

  it("ne garde ni les lectures ni les ressources hors périmètre, et marque les échecs", () => {
    const ev = toChangeEvents(
      [
        { ...base, operation: "MICROSOFT.WEB/SITES/CONFIG/LIST/ACTION", time: "2026-12-09T10:00:00Z", status: "Succeeded" },
        { ...base, resourceId: "/providers/Microsoft.Sql/servers/x", time: "2026-12-09T10:00:00Z", status: "Succeeded" },
        { ...base, time: "2026-12-09T10:05:00Z", status: "Failed", correlationId: "c9" },
      ],
      { includeActor: false },
    );
    assert.equal(ev.length, 1);
    assert.equal(ev[0]!.status, "failed");
  });

  it("n'expose l'auteur (donnée personnelle) que sur demande explicite", () => {
    const row = { ...base, time: "2026-12-09T10:00:00Z", status: "Succeeded", correlationId: "c1" };
    assert.equal(toChangeEvents([row], { includeActor: false })[0]!.actor, undefined);
    assert.equal(toChangeEvents([row], { includeActor: true })[0]!.actor, "alice@exemple.com");
  });

  it("l'identifiant d'un événement est stable d'un appel à l'autre", () => {
    const row = { ...base, time: "2026-12-09T10:00:00Z", status: "Succeeded", correlationId: "c1" };
    assert.equal(toChangeEvents([row], { includeActor: false })[0]!.id, toChangeEvents([row], { includeActor: false })[0]!.id);
  });
});

describe("Monitor: changements", () => {
  const change = (id: string, minutesAgo: number, over: Partial<ChangeEvent> = {}): ChangeEvent => ({
    id,
    time: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    kind: "deployment",
    status: "succeeded",
    resourceType: "function_app",
    resource: "func-core-prd",
    slot: null,
    apiId: null,
    operation: "MICROSOFT.WEB/SITES/SOURCECONTROLS/WRITE",
    ...over,
  });

  it("le premier passage enregistre l'existant sans notifier, puis notifie chaque nouveauté une seule fois", async () => {
    const s = setup();
    s.state.changes = { available: true, events: [change("old", 30)] };
    await s.monitor.tick();
    assert.equal(s.changeNotices.length, 0, "l'existant est enregistré en silence");

    s.state.changes = { available: true, events: [change("new", 1), change("old", 30)] };
    await s.monitor.tick();
    assert.deepEqual(s.changeNotices.map((n) => n.change.id), ["new"]);

    await s.monitor.tick();
    assert.equal(s.changeNotices.length, 1, "jamais deux fois");
  });

  it("après un redémarrage du serveur, ne renvoie pas ce qui a déjà été notifié", async () => {
    const s = setup();
    s.state.changes = { available: true, events: [change("a", 5)] };
    await s.monitor.tick(); // baseline
    s.state.changes = { available: true, events: [change("b", 1), change("a", 5)] };
    await s.monitor.tick();
    assert.equal(s.changeNotices.length, 1);

    // Nouveau Monitor (= redémarrage) sur la même base.
    const again = new Monitor({
      repo: s.repo,
      incidents: s.incidents,
      registry: { get: () => ({ changes: async () => s.state.changes, overview: async () => [] }) as unknown as MetricsService },
      notifier: { notify: async () => {}, notifyChange: async (n) => void s.changeNotices.push(n) },
      changesSeen: new ChangeSeenRepo(s.db),
      functionApps: new FunctionAppRepo(s.db),
      cfg: { confirmChecks: 2, resolveChecks: 3, sourceFailureChecks: 3, includeMock: false, changesCheckMs: 0 },
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });
    await again.tick();
    assert.equal(s.changeNotices.length, 1);
  });

  it("journal d'activité indisponible: aucune notification et aucune erreur", async () => {
    const s = setup();
    s.state.changes = { available: false, message: "table absente", events: [] };
    await s.monitor.tick();
    await s.monitor.tick();
    assert.equal(s.changeNotices.length, 0);
  });

  it("joint à l'incident les changements de l'heure précédente, pas les plus anciens", async () => {
    const s = setup();
    s.state.changes = {
      available: true,
      events: [
        change("recent", 12),
        change("apim-autre", 5, { resourceType: "apim", resource: "apim-prd", apiId: "autre-api" }),
        change("trop-vieux", 180),
      ],
    };
    s.set("orders", "down", "errors");
    await s.monitor.tick();
    await s.monitor.tick();
    const opened = s.events.find((e) => e.type === "opened")!;
    assert.deepEqual(opened.recentChanges!.map((c) => c.id), ["recent"], "ni une autre API APIM, ni un changement vieux de 3 h");
  });

  it("une erreur de lecture des changements ne bloque pas l'alerte d'incident", async () => {
    const s = setup();
    (s.state as { changes: unknown }).changes = null; // svc.changes() renvoie null: provoque une erreur
    s.set("orders", "down", "errors");
    await s.monitor.tick();
    await s.monitor.tick();
    assert.equal(s.events.filter((e) => e.type === "opened").length, 1);
  });
});

describe("Teams: changements", () => {
  const url = "https://prod-1.westeurope.logic.azure.com/workflows/abc?sig=S";
  const notice = (over: Partial<ChangeEvent> = {}): ChangeNotice => ({
    connectionId: "c1",
    connectionName: "Prod",
    change: {
      id: "x", time: new Date().toISOString(), kind: "slot_swap", status: "succeeded", resourceType: "function_app",
      resource: "func-core-prd", slot: "staging", apiId: null, operation: "MICROSOFT.WEB/SITES/SLOTS/SLOTSSWAP/ACTION", ...over,
    },
  });

  it("n'envoie les changements qu'aux canaux qui les ont demandés", async () => {
    const calls: string[] = [];
    const db = openDb(":memory:");
    const channels = new ChannelRepo(db, randomBytes(32));
    channels.create({ name: "Alertes", url, minSeverity: "degraded", enabled: true, notifyChanges: false }, "h");
    channels.create({ name: "Journal", url, minSeverity: "down", enabled: true, notifyChanges: true }, "h");
    const fetchImpl = (async (_u: URL, init: RequestInit) => (calls.push(String(init.body)), new Response(null, { status: 202 }))) as unknown as typeof fetch;
    const notifier = new TeamsNotifier(channels, { publicUrl: "https://app", allowedHosts: DEFAULT_ALLOWED_HOSTS, fetchImpl, retryDelaysMs: [] });
    await notifier.notifyChange(notice());
    assert.equal(calls.length, 1);
    assert.match(calls[0]!, /Échange de slot/);
  });

  it("la carte signale un échec, le slot, et ne montre l'auteur que s'il est présent", () => {
    const failed = JSON.stringify(buildChangeCard(notice({ status: "failed", kind: "deployment" }), "https://app"));
    assert.match(failed, /Échec : Déploiement/);
    assert.match(failed, /slot staging/);
    assert.ok(!failed.includes("alice"));
    assert.match(JSON.stringify(buildChangeCard(notice({ actor: "alice@exemple.com" }), "https://app")), /alice@exemple.com/);
    assert.match(failed, /https:\/\/app\/changes\?c=c1/);
  });

  it("la carte d'incident liste les changements récents", () => {
    const card = JSON.stringify(
      buildTeamsCard(
        { type: "opened", connectionId: "c1", connectionName: "Prod", apiId: "orders", health: "down", reason: "errors", startedAt: new Date().toISOString(), recentChanges: [notice().change] },
        "https://app",
      ),
    );
    assert.match(card, /Changements récents/);
    assert.match(card, /Échange de slot · func-core-prd \(staging\)/);
  });
});

// --- Function Apps -----------------------------------------------------------------------------

describe("Function Apps", () => {
  const RID = "/subscriptions/11111111-1111-1111-1111-111111111111/resourceGroups/rg-prd/providers/microsoft.insights/components/func-orders-prd";

  it("valide l'identifiant de ressource Application Insights", () => {
    assert.ok(APP_INSIGHTS_RESOURCE_ID.test(RID));
    assert.ok(APP_INSIGHTS_RESOURCE_ID.test(RID.replace("microsoft.insights", "Microsoft.Insights")), "insensible à la casse");
    assert.ok(!APP_INSIGHTS_RESOURCE_ID.test("func-orders-prd"));
    assert.ok(!APP_INSIGHTS_RESOURCE_ID.test(RID.replace("components", "workspaces")));
    assert.ok(!APP_INSIGHTS_RESOURCE_ID.test(RID + "/../../x"));
  });

  it("dépôt: création, API liées, doublon refusé, suppression", () => {
    const s = setup();
    const repo = new FunctionAppRepo(s.db);
    const a = repo.create(s.conn.id, { name: "func-a", resourceId: RID, apiIds: ["orders", "billing"] });
    repo.create(s.conn.id, { name: "func-b", resourceId: RID, apiIds: ["billing"] });
    assert.deepEqual(repo.forApi(s.conn.id, "orders").map((x) => x.name), ["func-a"]);
    assert.deepEqual(repo.forApi(s.conn.id, "billing").map((x) => x.name), ["func-a", "func-b"]);
    assert.deepEqual(repo.forApi(s.conn.id, "inconnue"), []);
    assert.throws(() => repo.create(s.conn.id, { name: "func-a", resourceId: RID, apiIds: [] }), /existe déjà/);
    assert.equal(repo.update(a.id, { name: "func-a", resourceId: RID, apiIds: [] })!.apiIds.length, 0);
    assert.ok(repo.remove(a.id));
    assert.equal(repo.get(a.id), undefined);
  });

  it("supprimer une connexion supprime ses Function Apps", () => {
    const s = setup();
    const repo = new FunctionAppRepo(s.db);
    repo.create(s.conn.id, { name: "func-a", resourceId: RID, apiIds: [] });
    s.repo.remove(s.conn.id);
    assert.equal(repo.list(s.conn.id).length, 0);
  });
});

describe("Changements rattachés aux API", () => {
  const ev = (over: Partial<ChangeEvent>): ChangeEvent => ({
    id: "x", time: new Date().toISOString(), kind: "deployment", status: "succeeded", resourceType: "function_app",
    resource: "func-a", slot: null, apiId: null, operation: "op", ...over,
  });

  it("sans Function App configurée, un changement de Function App concerne toutes les API", () => {
    const [e] = annotateChanges([ev({})], []);
    assert.equal(concernsApi(e!, "orders"), true);
    assert.equal(concernsApi(e!, "billing"), true);
  });

  it("avec des Function Apps configurées, il ne concerne que les API liées", () => {
    const apps = [{ name: "FUNC-A", apiIds: ["orders"] }];
    const [mine, other] = annotateChanges([ev({}), ev({ resource: "func-inconnue" })], apps);
    assert.equal(concernsApi(mine!, "orders"), true, "nom comparé sans tenir compte de la casse");
    assert.equal(concernsApi(mine!, "billing"), false);
    assert.equal(concernsApi(other!, "orders"), false, "Function App non configurée: aucune API");
  });

  it("un changement APIM ne concerne que son API (ou le service entier)", () => {
    const e = ev({ resourceType: "apim", apiId: "orders" });
    assert.equal(concernsApi(e, "orders"), true);
    assert.equal(concernsApi(e, "billing"), false);
    assert.equal(concernsApi(ev({ resourceType: "apim", apiId: null }), "billing"), true);
  });

  it("l'incident ne joint que les changements des Function Apps liées à son API", async () => {
    const s = setup();
    new FunctionAppRepo(s.db).create(s.conn.id, {
      name: "func-a",
      resourceId: "/subscriptions/11111111-1111-1111-1111-111111111111/resourceGroups/r/providers/microsoft.insights/components/func-a",
      apiIds: ["orders"],
    });
    const t = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
    s.state.changes = {
      available: true,
      events: [
        ev({ id: "liee", time: t(5), resource: "func-a" }),
        ev({ id: "autre-app", time: t(6), resource: "func-b" }),
        ev({ id: "apim", time: t(7), resourceType: "apim", resource: "apim", apiId: "orders" }),
      ],
    };
    s.set("orders", "down", "errors");
    await s.monitor.tick();
    await s.monitor.tick();
    const ids = s.events.find((e) => e.type === "opened")!.recentChanges!.map((c) => c.id).sort();
    assert.deepEqual(ids, ["apim", "liee"]);
  });
});

describe("Télémétrie backend (Application Insights)", () => {
  it("calcule totaux, taux d'échec et tops à partir des lignes brutes", () => {
    const t1 = new Date("2026-12-09T10:00:00Z");
    const t2 = new Date("2026-12-09T10:15:00Z");
    const m = mapBackend("func-a", {
      summary: [[1000, 50, 321.6, 4]],
      exceptions: [["System.TimeoutException", 30, t2, "Run"]],
      functions: [["GetThing", 800, 40, 100.2]],
      hostStarts: [[7]],
      series: [[t1, 500, 20, 2], [t2, 500, 30, 3]],
    });
    assert.equal(m.ok, true);
    assert.equal(m.failureRate, 0.05);
    assert.equal(m.p95Ms, 322);
    assert.equal(m.exceptions, 5);
    assert.equal(m.hostStarts, 7);
    assert.equal(m.topExceptions[0]!.where, "Run");
    assert.equal(m.series[1]!.t, t2.toISOString());
  });

  it("une Function App sans aucune donnée donne des zéros, pas une erreur", () => {
    const m = mapBackend("f", { summary: [], exceptions: [], functions: [], hostStarts: [], series: [] });
    assert.equal(m.requests, 0);
    assert.equal(m.failureRate, 0);
    assert.equal(m.ok, true);
  });

  it("le message d'erreur public est neutre, le détail est à part", () => {
    const f = failedBackend("f", "Application Insights injoignable", "AuthorizationFailed: client x n'a pas le droit");
    assert.equal(f.ok, false);
    assert.ok(!f.error!.includes("Authorization"));
    assert.ok(f.detail!.includes("Authorization"));
  });

  it("mapBackend extrait aussi les dépendances et événements d'hôte", () => {
    const t = new Date("2026-12-09T10:00:00Z");
    const m = mapBackend("func-a", {
      summary: [[200, 4, 45, 120, 310, 2]],
      exceptions: [],
      functions: [],
      hostStarts: [[1]],
      series: [[t, 200, 4, 1]],
      dependencies: [["Azure SQL", "SQL", 180, 2, 34.4, "sql.database.windows.net"]],
      hostEvents: [[t, "Stopping JobHost", "inst-123456789"]],
    });
    assert.equal(m.p50Ms, 45);
    assert.equal(m.p95Ms, 120);
    assert.equal(m.p99Ms, 310);
    assert.equal(m.topDependencies.length, 1);
    assert.equal(m.topDependencies[0]!.name, "Azure SQL");
    assert.equal(m.topDependencies[0]!.failed, 2);
    assert.equal(m.hostEvents[0]!.kind, "stop");
  });
});

describe("Seuils configurables & SLO", () => {
  it("computeHealth applique les seuils personnalisés", () => {
    const sample = { requests: 100, errors: 3, p95Ms: 500 }; // 3% 5xx
    assert.equal(computeHealth(sample, DEFAULT_THRESHOLDS).health, "degraded");
    assert.equal(computeHealth(sample, { ...DEFAULT_THRESHOLDS, degradedErrorRate: 0.05 }).health, "ok");
    assert.equal(computeHealth(sample, { ...DEFAULT_THRESHOLDS, downErrorRate: 0.025, degradedErrorRate: 0.01 }).health, "down");
  });

  it("ThresholdRepo lit les valeurs par défaut, sauvegarde et réinitialise", () => {
    const s = setup();
    const repo = new ThresholdRepo(s.db);
    assert.equal(repo.get(s.conn.id).custom, false);
    assert.equal(repo.get(s.conn.id).degradedP95Ms, 800);

    const updated = repo.set(s.conn.id, { ...DEFAULT_THRESHOLDS, degradedP95Ms: 1200, sloTarget: 0.995 });
    assert.equal(updated.custom, true);
    assert.equal(repo.get(s.conn.id).degradedP95Ms, 1200);

    const reset = repo.reset(s.conn.id);
    assert.equal(reset.custom, false);
    assert.equal(repo.get(s.conn.id).degradedP95Ms, 800);
  });
});

describe("Règles d'événements personnalisées", () => {
  const stubMetrics = (): MetricsService =>
    ({
      overview: async () => [{ apiId: "orders-api", health: "ok", healthReason: null, requests: 100, errors4xx: 0, errors: 5, errorRate: 0.05, availability: 0.95, p50Ms: 50, p95Ms: 180, p99Ms: 300, backendP95Ms: 160, gatewayP95Ms: 20, trafficDelta: null, sparkline: [] }],
      statusCodes: async () => [{ code: 200, count: 95 }, { code: 503, count: 5 }],
      operations: async () => [{ operation: "GET GetOrder", requests: 100, errors4xx: 0, errors: 5, errorRate: 0.05, p95Ms: 900 }],
      changes: async () => ({
        available: true,
        events: [
          {
            id: "chg-fail-1",
            time: new Date().toISOString(),
            kind: "deployment",
            status: "failed",
            resourceType: "function_app",
            resource: "func-orders-prd",
            slot: null,
            apiId: null,
            operation: "MICROSOFT.WEB/SITES/SOURCECONTROLS/WRITE",
          },
        ],
      }),
      backend: async () => [
        {
          name: "func-orders-prd",
          ok: true,
          requests: 100,
          failed: 4,
          failureRate: 0.04,
          p95Ms: 200,
          instances: 2,
          hostStarts: 2,
          exceptions: 3,
          topExceptions: [{ type: "System.TimeoutException", count: 3, lastAt: new Date().toISOString(), where: "Run" }],
          topFunctions: [],
          topDependencies: [{ name: "PDF Renderer", type: "HTTP", target: "pdf.internal", count: 50, failed: 3, p95Ms: 400 }],
          hostEvents: [],
          series: [],
        },
      ],
    }) as unknown as MetricsService;

  it("WatchRuleRepo: CRUD, recordEval et recordEvent", () => {
    const s = setup();
    const repo = new WatchRuleRepo(s.db);
    assert.equal(repo.list(s.conn.id).length, 0);

    const created = repo.create(s.conn.id, {
      name: "Pic 401",
      family: "apim",
      metric: "status_code",
      target: "401",
      apiId: "orders-api",
      threshold: 5,
      windowRange: "1h",
      severity: "degraded",
      notifyTeams: true,
      enabled: true,
    });
    assert.equal(repo.list(s.conn.id).length, 1);

    const updated = repo.update(created.id, { ...created, threshold: 10 });
    assert.equal(updated!.threshold, 10);

    const evalRes = { triggered: true, value: 12, summary: "12× HTTP 401", details: [] };
    repo.recordEval(created.id, evalRes);
    assert.equal(repo.get(created.id)!.lastEval!.triggered, true);

    repo.recordEvent(repo.get(created.id)!, evalRes);
    assert.equal(repo.listEvents(s.conn.id).length, 1);

    assert.ok(repo.remove(created.id));
    assert.equal(repo.list(s.conn.id).length, 0);
  });

  it("evaluateRule évalue les 3 familles (APIM, Backend, Activité Azure)", async () => {
    const s = setup();
    const appRepo = new FunctionAppRepo(s.db);
    const apps = [
      appRepo.create(s.conn.id, {
        name: "func-orders-prd",
        resourceId: "/subscriptions/11111111-1111-1111-1111-111111111111/resourceGroups/rg/providers/microsoft.insights/components/func-orders-prd",
        apiIds: ["orders-api"],
      }),
    ];
    const svc = stubMetrics();
    const ruleRepo = new WatchRuleRepo(s.db);

    const depRule = ruleRepo.create(s.conn.id, {
      name: "Échecs PDF Renderer",
      family: "backend",
      metric: "dependency_failures",
      target: "PDF Renderer",
      apiId: "orders-api",
      threshold: 1,
      windowRange: "1h",
      severity: "down",
      notifyTeams: true,
      enabled: true,
    });
    const depRes = await evaluateRule(depRule, svc, apps);
    assert.equal(depRes.triggered, true);
    assert.ok(depRes.value >= 1);

    const codeRule = ruleRepo.create(s.conn.id, {
      name: "Codes 5xx",
      family: "apim",
      metric: "status_code",
      target: "5xx",
      apiId: "orders-api",
      threshold: 1,
      windowRange: "1h",
      severity: "degraded",
      notifyTeams: true,
      enabled: true,
    });
    const codeRes = await evaluateRule(codeRule, svc, apps);
    assert.equal(codeRes.triggered, true);

    const actRule = ruleRepo.create(s.conn.id, {
      name: "Déploiement en échec",
      family: "activity",
      metric: "failed_change",
      target: null,
      apiId: null,
      threshold: 1,
      windowRange: "7d",
      severity: "down",
      notifyTeams: true,
      enabled: true,
    });
    const actRes = await evaluateRule(actRule, svc, apps);
    assert.equal(actRes.triggered, true);

    const noneRule = { ...depRule, metric: "exception_type" as const, target: "InexistantException", threshold: 1 };
    const noneRes = await evaluateRule(noneRule, svc, apps);
    assert.equal(noneRes.triggered, false);
  });

  it("Monitor évalue les règles et ne notifie qu'à la transition false -> true", async () => {
    const s = setup();
    const ruleRepo = new WatchRuleRepo(s.db);
    ruleRepo.create(s.conn.id, {
      name: "Déploiement en échec",
      family: "activity",
      metric: "failed_change",
      target: null,
      apiId: null,
      threshold: 1,
      windowRange: "7d",
      severity: "down",
      notifyTeams: true,
      enabled: true,
    });
    const notices: RuleNotice[] = [];
    const svc = stubMetrics();
    const monitor = new Monitor({
      repo: s.repo,
      incidents: s.incidents,
      registry: { get: () => svc },
      notifier: { notify: async () => {}, notifyChange: async () => {}, notifyRule: async (n) => void notices.push(n) },
      changesSeen: new ChangeSeenRepo(s.db),
      functionApps: new FunctionAppRepo(s.db),
      rules: ruleRepo,
      cfg: { confirmChecks: 2, resolveChecks: 3, sourceFailureChecks: 3, includeMock: false, changesCheckMs: 0 },
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });

    await monitor.tick();
    assert.equal(notices.length, 1);
    assert.equal(ruleRepo.listEvents(s.conn.id).length, 1);

    await monitor.tick();
    assert.equal(notices.length, 1, "pas de re-notification tant que la règle reste déclenchée");
    assert.match(JSON.stringify(buildRuleCard(notices[0]!, "https://app")), /Déploiement en échec/);
  });
});

describe("Maintenance, Multi-canaux & SSO Entra ID", () => {
  it("MaintenanceRepo détecte une fenêtre active et Monitor supprime les incidents pendant la maintenance", async () => {
    const s = setup();
    const maint = new MaintenanceRepo(s.db);
    const now = Date.now();
    maint.create(s.conn.id, {
      apiId: "orders-api",
      reason: "MEP planifiée",
      startsAt: new Date(now - 5 * 60_000).toISOString(),
      endsAt: new Date(now + 25 * 60_000).toISOString(),
    });
    assert.ok(maint.activeFor(s.conn.id, "orders-api"));
    assert.equal(maint.activeFor(s.conn.id, "autre-api"), undefined);

    const events: NotifyEvent[] = [];
    const monitor = new Monitor({
      repo: s.repo,
      incidents: s.incidents,
      registry: { get: () => ({ overview: async () => [{ apiId: "orders-api", health: "down", healthReason: "errors" }], changes: async () => ({ available: true, events: [] }) }) as unknown as MetricsService },
      notifier: { notify: async (e) => void events.push(e), notifyChange: async () => {} },
      changesSeen: new ChangeSeenRepo(s.db),
      functionApps: new FunctionAppRepo(s.db),
      maintenances: maint,
      cfg: { confirmChecks: 1, resolveChecks: 3, sourceFailureChecks: 3, includeMock: false, changesCheckMs: 0 },
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });
    await monitor.tick();
    assert.equal(s.incidents.listOpen().length, 0);
    assert.equal(events.length, 0);
  });

  it("Multi-canaux: anti-SSRF Slack/Webhook, payloads et routage apiFilter", async () => {
    assert.doesNotThrow(() => assertAllowedChannelUrl("https://hooks.slack.com/services/T/B/X", "slack", DEFAULT_ALLOWED_HOSTS));
    assert.throws(() => assertAllowedChannelUrl("https://evil.example.com/services/x", "slack", DEFAULT_ALLOWED_HOSTS));
    assert.doesNotThrow(() => assertAllowedChannelUrl("https://monitoring.exemple.com/hook", "webhook", DEFAULT_ALLOWED_HOSTS));
    assert.throws(() => assertAllowedChannelUrl("https://127.0.0.1/hook", "webhook", DEFAULT_ALLOWED_HOSTS));
    assert.throws(() => assertAllowedChannelUrl("https://169.254.169.254/latest", "webhook", DEFAULT_ALLOWED_HOSTS));
    assert.throws(() => assertAllowedChannelUrl("https://service.internal/hook", "webhook", DEFAULT_ALLOWED_HOSTS));

    const calls: { url: string; body: string }[] = [];
    const db = openDb(":memory:");
    const channels = new ChannelRepo(db, randomBytes(32));
    channels.create({ name: "Slack Orders", kind: "slack", url: "https://hooks.slack.com/services/A/B/C", minSeverity: "degraded", enabled: true, notifyChanges: false, apiFilter: ["orders-api"] }, "hooks.slack.com");
    channels.create({ name: "Webhook Billing", kind: "webhook", url: "https://tickets.exemple.com/hook", minSeverity: "degraded", enabled: true, notifyChanges: false, apiFilter: ["billing-api"] }, "tickets.exemple.com");

    const fetchImpl = (async (u: URL, init: RequestInit) => (calls.push({ url: String(u), body: String(init.body) }), new Response(null, { status: 200 }))) as unknown as typeof fetch;
    const notifier = new TeamsNotifier(channels, { publicUrl: "https://app", allowedHosts: DEFAULT_ALLOWED_HOSTS, fetchImpl, retryDelaysMs: [] });

    await notifier.notify({ type: "opened", connectionId: "c1", connectionName: "Prod", apiId: "orders-api", health: "down", reason: "errors", startedAt: new Date().toISOString() });
    assert.equal(calls.length, 1);
    assert.match(calls[0]!.url, /hooks\.slack\.com/);
    assert.match(calls[0]!.body, /orders-api/);

    const slackP = buildSlackPayload({ type: "opened", connectionId: "c1", connectionName: "Prod", apiId: "orders-api", health: "down", reason: "errors", startedAt: new Date().toISOString() }, "https://app");
    assert.match(slackP.text, /orders-api/);
    const whP = buildWebhookPayload({ type: "opened", connectionId: "c1", connectionName: "Prod", apiId: "orders-api", health: "down", reason: "errors", startedAt: new Date().toISOString() }, "https://app");
    assert.equal(whP.source, "apim-monitor");
  });

  it("resolvePrincipal ignore les en-têtes proxy par défaut et distingue admin/lecteur si trustProxyAuth=true", () => {
    const adminPayload = Buffer.from(JSON.stringify({ userDetails: "alice@exemple.fr", userRoles: ["authenticated", "Admin"] })).toString("base64");
    const viewerPayload = Buffer.from(JSON.stringify({ userDetails: "bob@exemple.fr", userRoles: ["authenticated"] })).toString("base64");

    // Par défaut (sans trustProxyAuth: true), ces en-têtes falsifiables doivent être ignorés.
    assert.equal(resolvePrincipal({ headers: { "x-ms-client-principal": adminPayload } } as never), null);
    assert.equal(resolvePrincipal({ headers: { "x-auth-user": "mallory@evil.fr", "x-auth-roles": "admin" } } as never), null);

    const a = resolvePrincipal({ headers: { "x-ms-client-principal": adminPayload } } as never, undefined, { trustProxyAuth: true });
    assert.equal(a?.role, "admin");
    assert.equal(a?.user, "alice@exemple.fr");

    const v = resolvePrincipal({ headers: { "x-ms-client-principal": viewerPayload } } as never, "grp-admins", { trustProxyAuth: true });
    assert.equal(v?.role, "viewer");
    assert.equal(v?.user, "bob@exemple.fr");
  });

  it("ThresholdRepo gère les seuils par API (héritage connexion, surcharge, reset)", () => {
    const s = setup();
    const repo = new ThresholdRepo(s.db);
    repo.set(s.conn.id, { ...DEFAULT_THRESHOLDS, degradedP95Ms: 900 });

    const inherited = repo.getForApi(s.conn.id, "orders-api");
    assert.equal(inherited.custom, false);
    assert.equal(inherited.scope, "connection");
    assert.equal(inherited.degradedP95Ms, 900);

    const override = repo.setForApi(s.conn.id, "orders-api", { ...DEFAULT_THRESHOLDS, degradedP95Ms: 200 });
    assert.equal(override.custom, true);
    assert.equal(override.scope, "api");
    assert.equal(repo.getForApi(s.conn.id, "orders-api").degradedP95Ms, 200);
    assert.equal(repo.getForApi(s.conn.id, "autre-api").degradedP95Ms, 900);

    assert.equal(computeHealth({ requests: 100, errors: 0, p95Ms: 300 }, repo.getForApi(s.conn.id, "orders-api")).health, "degraded");
    assert.equal(computeHealth({ requests: 100, errors: 0, p95Ms: 300 }, repo.getForApi(s.conn.id, "autre-api")).health, "ok");

    const afterReset = repo.resetForApi(s.conn.id, "orders-api");
    assert.equal(afterReset.custom, false);
    assert.equal(afterReset.degradedP95Ms, 900);
  });

  it("httpCodes classifie errorCodes, ignoredCodes et génère des conditions KQL sûres", () => {
    assert.equal(matchesCodeToken(503, "5xx"), true);
    assert.equal(matchesCodeToken(404, "4xx"), true);
    assert.equal(matchesCodeToken(422, "422"), true);
    assert.equal(matchesCodeToken(404, "422"), false);

    const rules = { errorCodes: ["5xx", "422", "4xx"], ignoredCodes: [404] };
    assert.equal(isIgnoredCode(404, rules), true);
    assert.equal(isErrorCode(404, rules), false);
    assert.equal(isClient4xxCode(404, rules), false);
    assert.equal(isErrorCode(422, rules), true);
    assert.equal(isErrorCode(502, rules), true);

    const strictRules = { errorCodes: ["5xx", "422"], ignoredCodes: [404] };
    assert.equal(isErrorCode(422, strictRules), true);
    assert.equal(isClient4xxCode(422, strictRules), false);
    assert.equal(isClient4xxCode(401, strictRules), true);
    assert.equal(isClient4xxCode(404, strictRules), false);

    const kqlErr = kqlErrorCondition({ errorCodes: ["5xx", "422"], ignoredCodes: [404] });
    assert.match(kqlErr, /ResponseCode >= 500/);
    assert.match(kqlErr, /ResponseCode == 422/);
    assert.match(kqlErr, /ResponseCode !in \(404\)/);

    const kql4xx = kqlClient4xxCondition({ errorCodes: ["5xx", "422"], ignoredCodes: [404] });
    assert.match(kql4xx, /ResponseCode !in \(404\)/);
  });

  it("ThresholdRepo persiste errorCodes et ignoredCodes", () => {
    const s = setup();
    const repo = new ThresholdRepo(s.db);

    repo.set(s.conn.id, { ...DEFAULT_THRESHOLDS, errorCodes: ["5xx", "422"], ignoredCodes: [404] });
    const connTh = repo.get(s.conn.id);
    assert.deepEqual(connTh.errorCodes, ["5xx", "422"]);
    assert.deepEqual(connTh.ignoredCodes, [404]);

    const inherited = repo.getForApi(s.conn.id, "orders-api");
    assert.deepEqual(inherited.errorCodes, ["5xx", "422"]);
    assert.deepEqual(inherited.ignoredCodes, [404]);

    repo.setForApi(s.conn.id, "billing-api", { ...DEFAULT_THRESHOLDS, errorCodes: ["5xx", "401"], ignoredCodes: [] });
    assert.deepEqual(repo.getForApi(s.conn.id, "billing-api").errorCodes, ["5xx", "401"]);
  });

  it("RBAC: hasPermission et canAccessConnection appliquent la matrice de rôles", () => {
    assert.equal(hasPermission("viewer", "metrics:read"), true);
    assert.equal(hasPermission("viewer", "alerts:write"), false);
    assert.equal(hasPermission("operator", "alerts:write"), true);
    assert.equal(hasPermission("operator", "connections:write"), false);
    assert.equal(hasPermission("operator", "users:manage"), false);
    assert.equal(hasPermission("admin", "users:manage"), true);
    assert.equal(hasPermission("admin", "channels:write"), true);

    assert.equal(canAccessConnection([], "demo"), true);
    assert.equal(canAccessConnection(["demo"], "demo"), true);
    assert.equal(canAccessConnection(["demo"], "prod"), false);
  });

  it("UserRepo gère CRUD, dernier admin, upsertMicrosoftUser et sessions", () => {
    const db = openDb(":memory:");
    const users = new UserRepo(db);

    // Premier utilisateur SSO, base vide : Lecteur (pas d'administrateur automatique).
    const zero = users.upsertMicrosoftUser({ externalId: "oid-0", email: "zoe@exemple.fr", displayName: "Zoé" });
    assert.equal(zero.role, "viewer");

    // Membre du groupe admin Entra -> administrateur.
    const first = users.upsertMicrosoftUser({
      externalId: "oid-1",
      email: "Alice@Exemple.FR",
      displayName: "Alice Admin",
      isEntraAdmin: true,
    });
    assert.equal(first.email, "alice@exemple.fr");
    assert.equal(first.role, "admin");

    // Deuxième utilisateur SSO non pré-provisionné -> viewer par défaut.
    const second = users.upsertMicrosoftUser({
      externalId: "oid-2",
      email: "bob@exemple.fr",
      displayName: "Bob Lecteur",
    });
    assert.equal(second.role, "viewer");

    // Pré-enregistrement d'un opérateur puis association par e-mail à la première connexion Microsoft.
    const pre = users.create({
      email: "claire@exemple.fr",
      displayName: "Claire Ops",
      role: "operator",
      allowedConnections: ["demo"],
    });
    assert.throws(() => users.create({ email: "CLAIRE@exemple.fr", displayName: "Dup", role: "viewer" }));

    const logged = users.upsertMicrosoftUser({
      externalId: "oid-3",
      email: "claire@exemple.fr",
      displayName: "Claire M.",
    });
    assert.equal(logged.id, pre.id);
    assert.equal(logged.role, "operator");
    assert.deepEqual(logged.allowedConnections, ["demo"]);

    // Protection du dernier administrateur actif.
    assert.throws(() => users.update(first.id, { role: "viewer" }));
    assert.throws(() => users.update(first.id, { active: false }));
    assert.throws(() => users.remove(first.id));

    // Sessions : création, résolution, révocation.
    const sess = users.createSession(logged.id);
    assert.equal(users.getUserBySessionToken(sess.token)?.email, "claire@exemple.fr");
    users.revokeSession(sess.token);
    assert.equal(users.getUserBySessionToken(sess.token), null);

    // Désactivation révoque les sessions et bloque upsertMicrosoftUser.
    const sess2 = users.createSession(second.id);
    users.update(second.id, { active: false });
    assert.equal(users.getUserBySessionToken(sess2.token), null);
    assert.throws(() => users.upsertMicrosoftUser({ externalId: "oid-2", email: "bob@exemple.fr", displayName: "Bob" }));
  });

  it("oidc.ts génère PKCE, URL Microsoft, cookie signé et vérifie un id_token RS256", async () => {
    const { codeVerifier, codeChallenge } = createPkcePair();
    assert.ok(codeVerifier.length >= 43);
    assert.ok(codeChallenge.length >= 43);

    const authUrl = new URL(
      buildMicrosoftAuthUrl({
        tenantId: "tenant-123",
        clientId: "client-456",
        redirectUri: "https://monitor.exemple.fr/api/auth/microsoft/callback",
        state: "st-1",
        nonce: "nc-1",
        codeChallenge,
      }),
    );
    assert.equal(authUrl.origin, "https://login.microsoftonline.com");
    assert.equal(authUrl.pathname, "/tenant-123/oauth2/v2.0/authorize");
    assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");

    const secret = randomBytes(32);
    const signed = signStateCookie("state-abc", secret);
    assert.equal(verifyStateCookie(signed, secret), "state-abc");
    assert.equal(verifyStateCookie(signed + "x", secret), null);
    assert.equal(sanitizeReturnTo("/admin?tab=users"), "/admin?tab=users");
    assert.equal(sanitizeReturnTo("https://evil.example.com"), "/");
    assert.equal(sanitizeReturnTo("//evil.example.com"), "/");

    // Signature RS256 réelle avec clé RSA éphémère exportée en JWK.
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: "jwk" }), kid: "test-kid-1", use: "sig", alg: "RS256" };
    const signJwt = (payloadObj: Record<string, unknown>, kid = "test-kid-1") => {
      const h = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid })).toString("base64url");
      const p = Buffer.from(JSON.stringify(payloadObj)).toString("base64url");
      const s = createSign("RSA-SHA256").update(`${h}.${p}`).sign(privateKey).toString("base64url");
      return `${h}.${p}.${s}`;
    };

    const nowSec = Math.floor(Date.now() / 1000);
    const validToken = signJwt({
      iss: "https://login.microsoftonline.com/tenant-123/v2.0",
      aud: "client-456",
      sub: "sub-1",
      oid: "oid-99",
      preferred_username: "Alice@Exemple.fr",
      name: "Alice Entra",
      nonce: "nc-1",
      roles: ["Admin"],
      iat: nowSec - 10,
      exp: nowSec + 3600,
    });

    const claims = await verifyMicrosoftIdToken(validToken, {
      tenantId: "tenant-123",
      clientId: "client-456",
      expectedNonce: "nc-1",
      nowSec,
      jwksProvider: async () => [jwk],
    });
    assert.equal(claims.email, "alice@exemple.fr");
    assert.equal(claims.oid, "oid-99");
    assert.deepEqual(claims.roles, ["Admin"]);

    // Jeton altéré, mauvais nonce et expiré sont rejetés.
    const tampered = validToken.slice(0, -4) + "AAAA";
    await assert.rejects(() =>
      verifyMicrosoftIdToken(tampered, { tenantId: "tenant-123", clientId: "client-456", expectedNonce: "nc-1", nowSec, jwksProvider: async () => [jwk] }),
    );
    await assert.rejects(() =>
      verifyMicrosoftIdToken(validToken, { tenantId: "tenant-123", clientId: "client-456", expectedNonce: "wrong-nonce", nowSec, jwksProvider: async () => [jwk] }),
    );
    const expired = signJwt({
      iss: "https://login.microsoftonline.com/tenant-123/v2.0",
      aud: "client-456",
      sub: "sub-1",
      email: "a@b.fr",
      nonce: "nc-1",
      exp: nowSec - 120,
    });
    await assert.rejects(() =>
      verifyMicrosoftIdToken(expired, { tenantId: "tenant-123", clientId: "client-456", expectedNonce: "nc-1", nowSec, jwksProvider: async () => [jwk] }),
    );
  });

  it("SsoSettingsRepo chiffre le secret, applique les valeurs par défaut, protège contre le verrouillage et réinitialise", () => {
    const db = openDb(":memory:");
    const key = randomBytes(32);
    const repo = new SsoSettingsRepo(db, key, {
      enabled: false,
      tenantId: null,
      clientId: null,
      clientSecret: null,
      customRedirectUri: null,
      defaultRedirectUri: "http://localhost:5173/api/auth/microsoft/callback",
      adminGroup: null,
      authRequired: true,
      demoLoginEnabled: true,
    });

    const def = repo.getDto();
    assert.equal(def.authRequired, true);
    assert.equal(def.demoLoginEnabled, true);
    assert.equal(def.configured, false);
    assert.equal(def.hasClientSecret, false);

    // Interdit de couper les comptes démo tant que le SSO n'est pas configuré et activé.
    assert.throws(() =>
      repo.save({
        enabled: false,
        tenantId: "t1",
        clientId: "c1",
        authRequired: true,
        demoLoginEnabled: false,
      }),
    );

    const saved = repo.save({
      enabled: true,
      tenantId: "tenant-xyz",
      clientId: "client-xyz",
      clientSecret: "super-secret-value",
      adminGroup: "grp-admins",
      authRequired: true,
      demoLoginEnabled: false,
    });
    assert.equal(saved.configured, true);
    assert.equal(saved.hasClientSecret, true);
    assert.equal(saved.source, "db");
    assert.equal(repo.getRuntime().clientSecret, "super-secret-value");

    // Mise à jour sans renvoyer clientSecret conserve le secret existant.
    const updated = repo.save({
      enabled: true,
      tenantId: "tenant-xyz",
      clientId: "client-xyz",
      authRequired: true,
      demoLoginEnabled: true,
    });
    assert.equal(updated.hasClientSecret, true);
    assert.equal(repo.getRuntime().clientSecret, "super-secret-value");

    // Suppression explicite du secret.
    const cleared = repo.save({
      enabled: true,
      tenantId: "tenant-xyz",
      clientId: "client-xyz",
      clearClientSecret: true,
      authRequired: true,
      demoLoginEnabled: true,
    });
    assert.equal(cleared.hasClientSecret, false);
    assert.equal(cleared.configured, false);

    const reset = repo.reset();
    assert.equal(reset.source, "none");
  });

  it("AuditRepo enregistre, filtre, calcule les statistiques 24h et exporte un CSV sûr", () => {
    const db = openDb(":memory:");
    const audit = new AuditRepo(db);

    audit.record({
      actorEmail: "alice@exemple.fr",
      actorName: "Alice",
      actorRole: "admin",
      authMode: "microsoft",
      ip: "10.0.0.1",
      category: "auth",
      action: "auth.login.microsoft",
      summary: "Connexion SSO Microsoft Entra ID",
      status: "ok",
    });
    audit.record({
      actorEmail: "bob@exemple.fr",
      actorName: "Bob",
      actorRole: "operator",
      authMode: "demo",
      ip: "127.0.0.1",
      category: "threshold",
      action: "threshold.api.update",
      targetType: "api",
      targetId: "prod/orders-api",
      targetName: "orders-api",
      summary: "Seuils & codes HTTP modifiés pour l'API « orders-api »",
      meta: { ignoredCodes: [404] },
    });
    audit.record({
      actorEmail: "intruder@evil.test",
      actorName: "=CMD|'/C calc'!A0",
      actorRole: "viewer",
      authMode: "demo",
      category: "auth",
      action: "auth.login.failed",
      summary: "Tentative refusée",
      status: "error",
    });

    const all = audit.list();
    assert.equal(all.total, 3);
    assert.equal(all.stats.last24h, 3);
    assert.equal(all.stats.logins24h, 1);
    assert.equal(all.stats.failures24h, 1);

    const onlyThresholds = audit.list({ category: "threshold" });
    assert.equal(onlyThresholds.total, 1);
    assert.equal(onlyThresholds.items[0]!.targetName, "orders-api");
    assert.deepEqual(onlyThresholds.items[0]!.meta, { ignoredCodes: [404] });

    const onlyErrs = audit.list({ status: "error" });
    assert.equal(onlyErrs.total, 1);
    assert.equal(onlyErrs.items[0]!.action, "auth.login.failed");

    const searched = audit.list({ q: "orders-api" });
    assert.equal(searched.total, 1);

    const csv = audit.toCsv(all.items);
    assert.ok(csv.startsWith("\uFEFFDate;Utilisateur;"));
    assert.match(csv, /"'=CMD\|'\/C calc'!A0"/);
  });

  it("computeHealth détecte une opération isolée en erreur dans une API globalement saine", () => {
    // 10/1000 = 1% global (< 2% seuil dégradé), mais 10/50 = 20% sur GetOrder.
    const res = computeHealth(
      {
        requests: 1000,
        errors: 10,
        p95Ms: 250,
        operations: [
          { operation: "GET ListOrders", requests: 950, errors: 0 },
          { operation: "GET GetOrder", requests: 50, errors: 10 },
        ],
      },
      DEFAULT_THRESHOLDS,
    );
    assert.equal(res.health, "degraded");
    assert.equal(res.reason, "operation_errors");
    assert.equal(res.failingOperations?.length, 1);
    assert.equal(res.failingOperations?.[0]!.operation, "GET GetOrder");
    assert.equal(res.failingOperations?.[0]!.severity, "down");

    // Petit volume bruité (2/4) ignoré pour éviter les faux positifs.
    const noisy = computeHealth(
      {
        requests: 500,
        errors: 2,
        p95Ms: 200,
        operations: [{ operation: "GET RareRoute", requests: 4, errors: 2 }],
      },
      DEFAULT_THRESHOLDS,
    );
    assert.equal(noisy.health, "ok");
    assert.equal(noisy.failingOperations, undefined);
  });

  it("openDb configure journal_mode=DELETE et busy_timeout=5000 pour Azure Files (SMB)", () => {
    const dir = mkdtempSync(join(tmpdir(), "apim-db-smb-"));
    try {
      const db = openDb(dir, "DELETE");
      try {
        const jm = db.prepare("PRAGMA journal_mode").get() as { journal_mode: string };
        const bt = db.prepare("PRAGMA busy_timeout").get() as { timeout?: number; busy_timeout?: number };
        assert.equal(jm.journal_mode.toLowerCase(), "delete");
        assert.equal(bt.timeout ?? bt.busy_timeout, 5000);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("sécurité (non-régression audit)", () => {
  it("SSRF : bloque IPv4-mapped IPv6 et hôtes publics résolvant vers une IP privée", async () => {
    assert.equal(isPrivateIp("::ffff:127.0.0.1"), true);
    assert.equal(isPrivateIp("::ffff:169.254.169.254"), true);
    assert.equal(isPrivateIp("::ffff:7f00:1"), true);
    assert.equal(isPrivateIp("100.64.0.1"), true);
    assert.equal(isPrivateIp("192.168.1.1"), true);
    assert.equal(isPrivateIp("93.184.216.34"), false);

    await assert.rejects(
      () => assertResolvedHostPublic("rebind.exemple.com", async () => [{ address: "169.254.169.254" }]),
      /privée ou interne/i,
    );
    await assert.rejects(
      () => assertResolvedHostPublic("internal.exemple.com", async () => [{ address: "10.0.0.5" }]),
      /privée ou interne/i,
    );
    await assert.doesNotReject(() => assertResolvedHostPublic("public.exemple.com", async () => [{ address: "93.184.216.34" }]));

    await assert.rejects(() =>
      sendWebhook(
        "webhook",
        "https://rebind.exemple.com/hook",
        { ok: true },
        DEFAULT_ALLOWED_HOSTS,
        (async () => new Response("ok", { status: 200 })) as typeof fetch,
        async () => [{ address: "127.0.0.1" }],
      ),
    );
  });

  it("IDOR & RBAC : un opérateur limité à connA ne peut modifier/supprimer/tester les ressources de connB ni lire les canaux ou secrets", async () => {
    const db = openDb(":memory:");
    const key = randomBytes(32);
    const repo = new ConnectionRepo(db, key);
    const connA = repo.create({
      name: "Recette",
      kind: "loganalytics",
      workspaceId: "11111111-1111-1111-1111-111111111111",
      auth: "host",
      enabled: true,
    });
    const connB = repo.create({
      name: "Production",
      kind: "loganalytics",
      workspaceId: "22222222-2222-2222-2222-222222222222",
      auth: "host",
      enabled: true,
    });
    const thresholds = new ThresholdRepo(db);
    const registry = new MetricsRegistry(repo, false, thresholds);
    const channels = new ChannelRepo(db, key);
    channels.create(
      { name: "Teams Prod", kind: "teams", url: "https://webhook.office.com/webhookb2/secret", minSeverity: "down", enabled: true, notifyChanges: false },
      "webhook.office.com",
    );
    const functionApps = new FunctionAppRepo(db);
    const rules = new WatchRuleRepo(db);
    const ruleB = rules.create(connB.id, {
      name: "Règle Prod",
      family: "apim",
      metric: "status_code",
      target: "5xx",
      apiId: null,
      threshold: 1,
      windowRange: "1h",
      severity: "down",
      notifyTeams: true,
      enabled: true,
    });
    const maintenances = new MaintenanceRepo(db);
    const maintB = maintenances.create(connB.id, {
      apiId: null,
      reason: "MEP Prod",
      startsAt: new Date().toISOString(),
      endsAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const users = new UserRepo(db);
    const op = users.create({
      email: "op@exemple.fr",
      displayName: "Opérateur Recette",
      role: "operator",
      allowedConnections: [connA.id],
    });
    const session = users.createSession(op.id);
    const ssoSettings = new SsoSettingsRepo(db, key, {
      enabled: false,
      tenantId: null,
      clientId: null,
      clientSecret: null,
      customRedirectUri: null,
      defaultRedirectUri: "http://localhost:5173/api/auth/microsoft/callback",
      adminGroup: null,
      authRequired: true,
      demoLoginEnabled: false,
    });
    const teams = new TeamsNotifier(channels, { publicUrl: "https://app.exemple.fr", allowedHosts: DEFAULT_ALLOWED_HOSTS });

    const app = Fastify();
    app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
      if (err instanceof ZodError) return reply.code(400).send({ error: "Paramètres invalides" });
      const status = err.statusCode ?? 500;
      return reply.code(status).send({ error: err.message });
    });
    await app.register(adminRoutes, { repo, registry, channels, teams, functionApps, thresholds, rules, maintenances, users, ssoSettings });

    const cookie = `${SESSION_COOKIE}=${encodeURIComponent(session.token)}`;

    // 403 sur les routes enfant appartenant à connB (IDOR corrigé)
    const putRule = await app.inject({
      method: "PUT",
      url: `/api/admin/rules/${ruleB.id}`,
      headers: { cookie },
      payload: { name: "Piratée", family: "apim", metric: "status_code", threshold: 99, windowRange: "1h", severity: "info", notifyTeams: false, enabled: false },
    });
    assert.equal(putRule.statusCode, 403);

    const delRule = await app.inject({ method: "DELETE", url: `/api/admin/rules/${ruleB.id}`, headers: { cookie } });
    assert.equal(delRule.statusCode, 403);

    const testRule = await app.inject({ method: "POST", url: `/api/admin/rules/${ruleB.id}/test`, headers: { cookie } });
    assert.equal(testRule.statusCode, 403);

    const delMaint = await app.inject({ method: "DELETE", url: `/api/admin/maintenances/${maintB.id}`, headers: { cookie } });
    assert.equal(delMaint.statusCode, 403);

    // 403 sur GET /api/admin/channels pour un opérateur
    const getChannels = await app.inject({ method: "GET", url: "/api/admin/channels", headers: { cookie } });
    assert.equal(getChannels.statusCode, 403);

    // GET /api/admin/connections filtre à connA et masque workspaceId pour l'opérateur
    const getConns = await app.inject({ method: "GET", url: "/api/admin/connections", headers: { cookie } });
    assert.equal(getConns.statusCode, 200);
    const body = getConns.json() as { id: string; workspaceId: string | null }[];
    assert.equal(body.length, 1);
    assert.equal(body[0]!.id, connA.id);
    assert.equal(body[0]!.workspaceId, null);

    await app.close();
  });

  it("OIDC : refuse les tenants ouverts (common, organizations, consumers)", async () => {
    const db = openDb(":memory:");
    const key = randomBytes(32);
    const repo = new SsoSettingsRepo(db, key, {
      enabled: false,
      tenantId: null,
      clientId: null,
      clientSecret: null,
      customRedirectUri: null,
      defaultRedirectUri: "http://localhost:5173/api/auth/microsoft/callback",
      adminGroup: null,
      authRequired: true,
      demoLoginEnabled: true,
    });
    assert.throws(
      () => repo.save({ enabled: true, tenantId: "common", clientId: "c1", clientSecret: "sec", authRequired: true, demoLoginEnabled: true }),
      /Tenant ID/i,
    );
    await assert.rejects(
      () => verifyMicrosoftIdToken("a.b.c", { tenantId: "common", clientId: "c1", expectedNonce: "n1" }),
      /multi-organisations/i,
    );
  });

  it("En-têtes HTTP de sécurité, protection CSRF cross-site, rate limiter et purge de sessions", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "apim-sec-"));
    const prevDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = tmpDir;
    const app = await buildApp({ dataDir: tmpDir, enableDemo: false });
    try {
      const healthRes = await app.inject({ method: "GET", url: "/api/health" });
      assert.equal(healthRes.statusCode, 200);
      assert.equal(healthRes.headers["x-content-type-options"], "nosniff");
      assert.equal(healthRes.headers["x-frame-options"], "DENY");
      assert.match(String(healthRes.headers["content-security-policy"]), /frame-ancestors 'none'/);

      // Requête mutante authentifiée par cookie mais provenant d'une origine cross-site -> 403
      const csrfOrigin = await app.inject({
        method: "POST",
        url: "/api/auth/logout",
        headers: {
          cookie: `${SESSION_COOKIE}=fake-session`,
          origin: "https://evil.example",
          host: "localhost:3000",
        },
      });
      assert.equal(csrfOrigin.statusCode, 403);

      const csrfFetchSite = await app.inject({
        method: "POST",
        url: "/api/auth/logout",
        headers: {
          cookie: `${SESSION_COOKIE}=fake-session`,
          "sec-fetch-site": "cross-site",
        },
      });
      assert.equal(csrfFetchSite.statusCode, 403);
    } finally {
      await app.close();
      if (prevDataDir === undefined) delete process.env.DATA_DIR;
      else process.env.DATA_DIR = prevDataDir;
      rmSync(tmpDir, { recursive: true, force: true });
    }

    // Rate limiter
    const limiter = createRateLimiter({ windowMs: 60_000, max: 2, keyPrefix: "test-rl" });
    const fakeReq = { ip: "10.1.2.3" } as never;
    await limiter(fakeReq);
    await limiter(fakeReq);
    await assert.rejects(() => limiter(fakeReq), (err: unknown) => err instanceof HttpError && err.statusCode === 429);

    // Purge des sessions expirées
    const db = openDb(":memory:");
    const users = new UserRepo(db);
    const u = users.create({ email: "s@exemple.fr", displayName: "Session User", role: "viewer" });
    users.createSession(u.id, -1); // déjà expirée
    users.createSession(u.id, 7); // valide (createSession appelle aussi pruneExpiredSessions)
    const countRow = db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?").get(u.id) as { n: number };
    assert.equal(countRow.n, 1);
  });
});

describe("Filtrage par IP autorisées (anti-faux positifs)", () => {
  it("ipFilter : validation, normalisation et extraction d'IP (IPv4/IPv6/CIDR)", () => {
    assert.equal(normalizeIpEntry(" 203.0.113.10 "), "203.0.113.10");
    assert.equal(normalizeIpEntry("10.0.0.0/24"), "10.0.0.0/24");
    assert.equal(normalizeIpEntry("2001:DB8::/32"), "2001:db8::/32");
    assert.equal(normalizeIpEntry("2001:db8::1"), "2001:db8::1");
    assert.equal(isValidIpEntry("999.0.0.1"), false);
    assert.equal(isValidIpEntry("10.0.0.0/33"), false);
    assert.equal(isValidIpEntry("10.0.0.1\" or 1==1"), false);
    assert.equal(isValidIpEntry(""), false);

    assert.deepEqual(normalizeIpList(["10.0.0.1", "invalid", "10.0.0.1", " 10.0.0.0/24 "]), ["10.0.0.1", "10.0.0.0/24"]);

    assert.equal(extractCallerIp("10.24.8.14:54321"), "10.24.8.14");
    assert.equal(extractCallerIp("[2001:DB8::1]:443"), "2001:db8::1");
    assert.equal(extractCallerIp("  "), null);
  });

  it("ipFilter : matchesAllowedIp gère liste vide, IP exactes, CIDR et IPv6", () => {
    assert.equal(matchesAllowedIp("198.51.100.77", []), true);
    assert.equal(matchesAllowedIp(null, []), true);

    const list = ["203.0.113.10", "10.24.0.0/16", "2001:db8::/32"];
    assert.equal(matchesAllowedIp("203.0.113.10", list), true);
    assert.equal(matchesAllowedIp("203.0.113.10:1234", list), true);
    assert.equal(matchesAllowedIp("10.24.8.14", list), true);
    assert.equal(matchesAllowedIp("2001:db8:1::42", list), true);
    assert.equal(matchesAllowedIp("198.51.100.77", list), false);
    assert.equal(matchesAllowedIp(null, list), false);
  });

  it("ipFilter : génération KQL sécurisée (simple, CIDR, IPv6, et par API)", () => {
    assert.equal(kqlAllowedIpCondition([]), null);
    assert.equal(kqlAllowedIpCondition(["203.0.113.10"]), `CallerIpAddress in ("203.0.113.10")`);
    assert.equal(
      kqlAllowedIpCondition(["203.0.113.10", "10.0.0.0/24", "2001:db8::1"]),
      `(CallerIpAddress in ("203.0.113.10") or ipv4_is_in_any_range(CallerIpAddress, dynamic(["10.0.0.0/24"])) or ipv6_is_in_any_range(CallerIpAddress, dynamic(["2001:db8::1/128"])))`,
    );

    assert.equal(kqlPerApiIpAllowedExpr([], []), null);
    assert.equal(
      kqlPerApiIpAllowedExpr(["10.0.0.1"], [{ apiId: "orders-api", allowedIps: ["10.0.0.2"] }]),
      `case(ApiId == "orders-api", CallerIpAddress in ("10.0.0.2"), CallerIpAddress in ("10.0.0.1"))`,
    );
    assert.equal(
      kqlPerApiIpAllowedExpr(["10.0.0.1"], [{ apiId: "orders-api", allowedIps: [] }]),
      `case(ApiId == "orders-api", true, CallerIpAddress in ("10.0.0.1"))`,
    );
  });

  it("ThresholdRepo : sauvegarde, héritage et réinitialisation de allowedIps", () => {
    const s = setup();
    const repo = new ThresholdRepo(s.db);
    assert.deepEqual(repo.get(s.conn.id).allowedIps, []);

    const updated = repo.setAllowedIps(s.conn.id, ["10.24.0.0/16", "203.0.113.10"]);
    assert.deepEqual(updated.allowedIps, ["10.24.0.0/16", "203.0.113.10"]);
    assert.deepEqual(repo.getForApi(s.conn.id, "orders-api").allowedIps, ["10.24.0.0/16", "203.0.113.10"]);

    repo.setForApi(s.conn.id, "orders-api", { ...DEFAULT_THRESHOLDS, allowedIps: ["195.25.104.22"] });
    assert.deepEqual(repo.getForApi(s.conn.id, "orders-api").allowedIps, ["195.25.104.22"]);
    assert.equal(repo.listApiOverrides(s.conn.id).length, 1);

    repo.resetForApi(s.conn.id, "orders-api");
    assert.deepEqual(repo.getForApi(s.conn.id, "orders-api").allowedIps, ["10.24.0.0/16", "203.0.113.10"]);
  });

  it("adminRoutes : création et modification de connexion avec allowedIps et rejet des IP invalides", async () => {
    const db = openDb(":memory:");
    const key = randomBytes(32);
    const repo = new ConnectionRepo(db, key);
    const thresholds = new ThresholdRepo(db);
    const registry = new MetricsRegistry(repo, false, thresholds);
    const channels = new ChannelRepo(db, key);
    const teams = new TeamsNotifier(channels, { publicUrl: "https://app.exemple.fr", allowedHosts: DEFAULT_ALLOWED_HOSTS });
    const users = new UserRepo(db);
    const adminUser = users.create({ email: "admin@exemple.fr", displayName: "Admin", role: "admin" });
    const session = users.createSession(adminUser.id);
    const cookie = `${SESSION_COOKIE}=${encodeURIComponent(session.token)}`;

    const app = Fastify();
    app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
      if (err instanceof ZodError) return reply.code(400).send({ error: "Paramètres invalides" });
      return reply.code(err.statusCode ?? 500).send({ error: err.message });
    });
    await app.register(adminRoutes, {
      repo,
      registry,
      channels,
      teams,
      functionApps: new FunctionAppRepo(db),
      thresholds,
      rules: new WatchRuleRepo(db),
      maintenances: new MaintenanceRepo(db),
      users,
    });

    const badRes = await app.inject({
      method: "POST",
      url: "/api/admin/connections",
      headers: { cookie },
      payload: {
        name: "APIM Bad",
        kind: "loganalytics",
        workspaceId: "11111111-1111-1111-1111-111111111111",
        auth: "host",
        enabled: true,
        allowedIps: ["pas-une-ip"],
      },
    });
    assert.equal(badRes.statusCode, 400);

    const createRes = await app.inject({
      method: "POST",
      url: "/api/admin/connections",
      headers: { cookie },
      payload: {
        name: "APIM Filtrée",
        kind: "loganalytics",
        workspaceId: "11111111-1111-1111-1111-111111111111",
        auth: "host",
        enabled: true,
        allowedIps: ["203.0.113.10", "10.0.0.0/24"],
      },
    });
    assert.equal(createRes.statusCode, 201);
    const created = createRes.json() as { id: string; allowedIps: string[] };
    assert.deepEqual(created.allowedIps, ["203.0.113.10", "10.0.0.0/24"]);
    assert.deepEqual(thresholds.get(created.id).allowedIps, ["203.0.113.10", "10.0.0.0/24"]);

    // Mise à jour en vidant la liste d'IP
    const putRes = await app.inject({
      method: "PUT",
      url: `/api/admin/connections/${created.id}`,
      headers: { cookie },
      payload: {
        name: "APIM Filtrée",
        kind: "loganalytics",
        workspaceId: "11111111-1111-1111-1111-111111111111",
        auth: "host",
        enabled: true,
        allowedIps: [],
      },
    });
    assert.equal(putRes.statusCode, 200);
    const updated = putRes.json() as { allowedIps: string[] };
    assert.deepEqual(updated.allowedIps, []);
    assert.deepEqual(thresholds.get(created.id).allowedIps, []);

    await app.close();
  });
});

describe("Canaux avancés (Discord, PagerDuty, E-mail SMTP, Webhook HMAC, Routage & Journaux)", () => {
  it("migre une ancienne table channels (3 kinds) vers le nouveau schéma sans perte", () => {
    const dir = mkdtempSync(join(tmpdir(), "apim-mig-"));
    try {
      const dbPath = join(dir, "apim-monitor.db");
      const legacy = new DatabaseSync(dbPath);
      legacy.exec(`
        CREATE TABLE channels (
          id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE,
          kind TEXT NOT NULL CHECK (kind IN ('teams', 'slack', 'webhook')),
          url_enc TEXT NOT NULL, host TEXT NOT NULL,
          min_severity TEXT NOT NULL DEFAULT 'degraded',
          enabled INTEGER NOT NULL DEFAULT 1, notify_changes INTEGER NOT NULL DEFAULT 0,
          api_filter TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
          last_status_at TEXT, last_status_ok INTEGER, last_status_message TEXT
        );
        INSERT INTO channels (id, name, kind, url_enc, host, created_at, updated_at)
        VALUES ('ch-1', 'Legacy Teams', 'teams', 'enc-val', 'logic.azure.com', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
      `);
      legacy.close();

      const migrated = openDb(dir);
      const row = migrated.prepare("SELECT id, name, kind, notify_incidents, notify_recovery, connection_filter FROM channels WHERE id = 'ch-1'").get() as {
        id: string;
        name: string;
        kind: string;
        notify_incidents: number;
        notify_recovery: number;
        connection_filter: string;
      };
      assert.equal(row.name, "Legacy Teams");
      assert.equal(row.notify_incidents, 1);
      assert.equal(row.notify_recovery, 1);
      assert.equal(row.connection_filter, "[]");
      migrated.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("smtp.ts : bloque CRLF, localhost/IMDS, et dialogue avec un serveur SMTP (AUTH PLAIN & AUTH LOGIN)", async () => {
    assert.throws(() => assertSafeSmtpHost("169.254.169.254"));
    assert.throws(() => assertSafeSmtpHost("localhost"));
    assert.throws(() => assertSafeSmtpHost("smtp.exemple.fr\r\nBcc: evil@x.com"));

    async function runWithMockSmtp(authMode: "PLAIN" | "LOGIN" | "FAIL_DATA") {
      const transcripts: string[] = [];
      const sockets = new Set<import("node:net").Socket>();
      const srv = createServer((sock) => {
        sockets.add(sock);
        sock.on("close", () => sockets.delete(sock));
        sock.write("220 mock.smtp.local ESMTP ready\r\n");
        let inData = false;
        let loginStep = 0;
        let buf = "";
        sock.on("data", (chunk) => {
          buf += chunk.toString("utf8");
          if (inData) {
            if (buf.includes("\r\n.\r\n")) {
              transcripts.push(buf);
              inData = false;
              buf = "";
              sock.write(authMode === "FAIL_DATA" ? "550 Message rejected\r\n" : "250 2.0.0 OK queued\r\n");
            }
            return;
          }
          while (buf.includes("\r\n")) {
            const idx = buf.indexOf("\r\n");
            const line = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            transcripts.push(line);
            if (loginStep === 1) {
              loginStep = 2;
              sock.write("334 UGFzc3dvcmQ6\r\n");
            } else if (loginStep === 2) {
              loginStep = 0;
              sock.write("235 2.7.0 Authentication successful\r\n");
            } else if (line.startsWith("EHLO")) {
              sock.write(`250-mock.smtp.local\r\n250 AUTH ${authMode === "LOGIN" ? "LOGIN" : "PLAIN"}\r\n`);
            } else if (line.startsWith("AUTH PLAIN")) {
              sock.write("235 2.7.0 Authentication successful\r\n");
            } else if (line === "AUTH LOGIN") {
              loginStep = 1;
              sock.write("334 VXNlcm5hbWU6\r\n");
            } else if (line.startsWith("MAIL FROM:") || line.startsWith("RCPT TO:")) {
              sock.write("250 2.1.0 OK\r\n");
            } else if (line === "DATA") {
              inData = true;
              sock.write("354 End data with <CR><LF>.<CR><LF>\r\n");
            } else if (line === "QUIT") {
              sock.write("221 Bye\r\n");
              sock.end();
            }
          }
        });
      });

      await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
      const port = (srv.address() as AddressInfo).port;
      try {
        await sendSmtpEmail(
          {
            host: "127.0.0.1",
            port,
            security: "none",
            user: "alerts@exemple.fr",
            pass: "super-secret",
            from: "alerts@exemple.fr",
            to: ["a@exemple.fr", "b@exemple.fr"],
          },
          { subject: "Alerte APIM éà", text: "Corps texte", html: "<p>Corps HTML</p>" },
          { allowLocalhost: true, timeoutMs: 5000 },
        );
      } finally {
        for (const sk of sockets) sk.destroy();
        await new Promise<void>((resolve) => srv.close(() => resolve()));
      }
      return transcripts;
    }

    const plainLog = await runWithMockSmtp("PLAIN");
    assert.ok(plainLog.some((l) => l.startsWith("AUTH PLAIN ")));
    assert.ok(plainLog.includes("RCPT TO:<a@exemple.fr>"));
    assert.ok(plainLog.includes("RCPT TO:<b@exemple.fr>"));
    assert.ok(plainLog.some((l) => l.includes("multipart/alternative")));

    const loginLog = await runWithMockSmtp("LOGIN");
    assert.ok(loginLog.includes("AUTH LOGIN"));

    await assert.rejects(() => runWithMockSmtp("FAIL_DATA"), /SMTP DATA 550/);
  });

  it("Discord, PagerDuty, E-mail, Slack enrichi & Webhook HMAC : payloads, anti-SSRF et chiffrement", async () => {
    assert.throws(() => assertAllowedChannelUrl("https://discord.com/channels/123", "discord", DEFAULT_ALLOWED_HOSTS));
    assert.doesNotThrow(() => assertAllowedChannelUrl("https://discord.com/api/webhooks/123/abc", "discord", DEFAULT_ALLOWED_HOSTS));

    const ev: NotifyEvent = {
      type: "opened",
      connectionId: "conn-1",
      connectionName: "Prod",
      apiId: "orders-api",
      health: "down",
      reason: "errors",
      startedAt: "2026-12-10T10:00:00Z",
    };

    const slackP = buildSlackPayload(ev, "https://app");
    assert.equal(slackP.attachments[0]!.color, "#dc2626");

    const discordP = buildDiscordPayload(ev, "https://app");
    assert.equal(discordP.embeds[0]!.color, 0xdc2626);
    assert.match(discordP.embeds[0]!.title, /orders-api est en panne/);

    const pdOpen = buildPagerDutyPayload(ev, "rk-secret-123456789012", "https://app");
    const pdResolve = buildPagerDutyPayload({ ...ev, type: "resolved", resolvedAt: "2026-12-10T10:15:00Z" }, "rk-secret-123456789012", "https://app");
    assert.equal(pdOpen.event_action, "trigger");
    assert.equal(pdResolve.event_action, "resolve");
    assert.equal(pdOpen.dedup_key, pdResolve.dedup_key);

    const mail = buildEmailIncident({ ...ev, connectionName: "Prod <script>alert(1)</script>" }, "https://app");
    assert.match(mail.subject, /En panne/);
    assert.ok(!mail.html.includes("<script>"), "échappement HTML contre XSS");

    // Envoi Webhook avec en-tête d'auth, HMAC-SHA256 et en-têtes personnalisés
    const reqs: { headers: Record<string, string>; body: string }[] = [];
    const fetchMock = (async (_u: URL, init: RequestInit) => {
      reqs.push({ headers: init.headers as Record<string, string>, body: String(init.body) });
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;

    await sendWebhook(
      "webhook",
      "https://hooks.exemple.com/apim",
      buildWebhookPayload(ev, "https://app"),
      DEFAULT_ALLOWED_HOSTS,
      fetchMock,
      undefined,
      {
        eventHeader: "incident.opened",
        authHeaderName: "X-Api-Key",
        authHeaderValue: "tok-123",
        hmacSecret: "hmac-secret-key",
        customHeaders: { "X-Env": "prod", Host: "evil.com" },
      },
    );
    assert.equal(reqs.length, 1);
    const h = reqs[0]!.headers;
    assert.equal(h["X-Api-Key"], "tok-123");
    assert.equal(h["X-Env"], "prod");
    assert.equal(h["Host"], undefined, "en-tête interdit filtré");
    assert.equal(h["X-APIM-Monitor-Event"], "incident.opened");
    const ts = Number(h["X-APIM-Monitor-Timestamp"]);
    const expectedSig = signWebhookPayload(reqs[0]!.body, "hmac-secret-key", ts).signature;
    assert.equal(h["X-APIM-Monitor-Signature"], expectedSig);
  });

  it("Routage par connexion, type d'événement, channelIds sur règle, rétablissement de règle & logs", async () => {
    const db = openDb(":memory:");
    const key = randomBytes(32);
    const repo = new ConnectionRepo(db, key);
    const cProd = repo.create({ name: "Prod", kind: "loganalytics", workspaceId: "11111111-1111-1111-1111-111111111111", auth: "host", enabled: true });
    const cRec = repo.create({ name: "Recette", kind: "loganalytics", workspaceId: "22222222-2222-2222-2222-222222222222", auth: "host", enabled: true });

    const channels = new ChannelRepo(db, key);
    const chProdDiscord = channels.create(
      {
        name: "Discord Prod",
        kind: "discord",
        url: "https://discord.com/api/webhooks/1/a",
        minSeverity: "degraded",
        enabled: true,
        notifyIncidents: true,
        notifyRecovery: true,
        notifyChanges: false,
        connectionFilter: [cProd.id],
        apiFilter: [],
      },
      "discord.com",
    );
    const chMailRec = channels.create(
      {
        name: "Mail Recette",
        kind: "email",
        minSeverity: "degraded",
        enabled: true,
        notifyIncidents: true,
        notifyRecovery: false,
        notifyChanges: false,
        connectionFilter: [cRec.id],
        email: { smtpHost: "smtp.exemple.fr", smtpPort: 587, smtpSecurity: "starttls", smtpUser: "u", smtpPass: "SECRET-PASS", from: "a@exemple.fr", to: ["b@exemple.fr"] },
      },
      "smtp.exemple.fr:587 (1 dest.)",
    );
    const chPd = channels.create(
      {
        name: "PagerDuty Prod",
        kind: "pagerduty",
        minSeverity: "down",
        enabled: true,
        notifyIncidents: true,
        notifyRecovery: true,
        notifyChanges: false,
        connectionFilter: [cProd.id],
        pagerduty: { routingKey: "1234567890abcdef1234567890abcdef" },
      },
      "events.pagerduty.com",
    );

    // Aucun secret dans les DTOs
    const allDtoStr = JSON.stringify(channels.list());
    assert.ok(!allDtoStr.includes("SECRET-PASS"));
    assert.ok(!allDtoStr.includes("1234567890abcdef1234567890abcdef"));
    assert.ok(!allDtoStr.includes("/webhooks/1/a"));

    const httpCalls: { url: string; body: string }[] = [];
    const mailCalls: { to: string[]; subject: string }[] = [];
    const notifier = new TeamsNotifier(channels, {
      publicUrl: "https://app.exemple.fr",
      allowedHosts: DEFAULT_ALLOWED_HOSTS,
      retryDelaysMs: [],
      fetchImpl: (async (u: URL, init: RequestInit) => {
        httpCalls.push({ url: String(u), body: String(init.body) });
        if (String(u).includes("events.pagerduty.com")) return new Response("err", { status: 500 });
        return new Response(null, { status: 204 });
      }) as unknown as typeof fetch,
      sendEmailImpl: async (cfg, msg) => {
        mailCalls.push({ to: cfg.to, subject: msg.subject });
      },
    });

    // Incident sur Prod -> Discord Prod + PagerDuty Prod (qui échoue -> log ok=false), PAS Mail Recette
    await notifier.notify({
      type: "opened",
      connectionId: cProd.id,
      connectionName: "Prod",
      apiId: "orders-api",
      health: "down",
      reason: "errors",
      startedAt: new Date().toISOString(),
    });
    assert.equal(httpCalls.length, 2);
    assert.equal(mailCalls.length, 0);

    // Rétablissement sur Recette -> Mail Recette a notifyRecovery=false -> 0 envoi
    await notifier.notify({
      type: "resolved",
      connectionId: cRec.id,
      connectionName: "Recette",
      apiId: "orders-api",
      health: "down",
      reason: "errors",
      startedAt: new Date(Date.now() - 60_000).toISOString(),
      resolvedAt: new Date().toISOString(),
    });
    assert.equal(mailCalls.length, 0);

    // Règle ciblant explicitement chMailRec -> Monitor notifie au déclenchement puis au rétablissement (si notifyRecovery)
    const rules = new WatchRuleRepo(db);
    let errCount = 10;
    const svc = {
      overview: async () => [],
      statusCodes: async () => [{ code: 429, count: errCount }],
      changes: async () => ({ available: false, events: [] }),
    } as unknown as MetricsService;
    rules.create(cProd.id, {
      name: "Pic 429 ciblé",
      family: "apim",
      metric: "status_code",
      target: "429",
      apiId: "orders-api",
      threshold: 5,
      windowRange: "1h",
      severity: "degraded",
      notifyTeams: true,
      channelIds: [chProdDiscord.id],
      enabled: true,
    });

    const monitor = new Monitor({
      repo,
      incidents: new IncidentRepo(db),
      registry: { get: () => svc },
      notifier,
      changesSeen: new ChangeSeenRepo(db),
      functionApps: new FunctionAppRepo(db),
      rules,
      cfg: { confirmChecks: 2, resolveChecks: 3, sourceFailureChecks: 3, includeMock: false, changesCheckMs: 0 },
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });

    await monitor.tick(); // triggered: Discord Prod notifié
    assert.equal(httpCalls.filter((c) => c.url.includes("discord.com")).length, 2);

    errCount = 0;
    await monitor.tick(); // resolved: Discord Prod notifié (notifyRecovery=true)
    const discordCalls = httpCalls.filter((c) => c.url.includes("discord.com"));
    assert.equal(discordCalls.length, 3);
    assert.match(discordCalls[2]!.body, /Règle rétablie/);

    // Logs enregistrés (succès Discord + échec PagerDuty)
    const allLogs = channels.listLogs();
    assert.ok(allLogs.some((l) => l.channelId === chPd.id && !l.ok && /500/.test(l.errorMessage ?? "")));
    assert.ok(allLogs.some((l) => l.channelId === chProdDiscord.id && l.ok && l.eventType === "rule.resolved"));

    // Vérification des routes API admin/metrics & non-fuite des secrets/e-mails
    const users = new UserRepo(db);
    const adminUser = users.create({ email: "admin@exemple.fr", displayName: "Admin", role: "admin" });
    const cookie = `${SESSION_COOKIE}=${encodeURIComponent(users.createSession(adminUser.id).token)}`;
    const app = Fastify();
    await app.register(metricsRoutes, {
      registry: new MetricsRegistry(repo),
      repo,
      incidents: new IncidentRepo(db),
      functionApps: new FunctionAppRepo(db),
      thresholds: new ThresholdRepo(db),
      rules,
      maintenances: new MaintenanceRepo(db),
      channels,
      users,
    });
    await app.register(adminRoutes, {
      repo,
      registry: new MetricsRegistry(repo),
      channels,
      teams: notifier,
      functionApps: new FunctionAppRepo(db),
      thresholds: new ThresholdRepo(db),
      rules,
      maintenances: new MaintenanceRepo(db),
      users,
    });

    const pubProd = await app.inject({ method: "GET", url: `/api/c/${cProd.id}/channels`, headers: { cookie } });
    assert.equal(pubProd.statusCode, 200);
    const pubList = pubProd.json() as { id: string }[];
    assert.deepEqual(pubList.map((x) => x.id).sort(), [chPd.id, chProdDiscord.id].sort());
    assert.ok(!pubProd.body.includes("b@exemple.fr"));

    const logsRes = await app.inject({ method: "GET", url: "/api/admin/channels/logs?status=error", headers: { cookie } });
    assert.equal(logsRes.statusCode, 200);
    const errLogs = logsRes.json() as { channelId: string; ok: boolean }[];
    assert.equal(errLogs.length, 1);
    assert.equal(errLogs[0]!.channelId, chPd.id);

    await app.close();
  });
});

describe("Règles avancées, Plages horaires, Critères santé & Freshservice", () => {
  it("schedule.ts : gère 24/7, heures ouvrées Europe/Paris, passage de minuit et bypassOnDown", () => {
    const biz: AlertSchedule = validateAlertSchedule({
      enabled: true,
      timezone: "Europe/Paris",
      days: [1, 2, 3, 4, 5],
      startTime: "08:00",
      endTime: "20:00",
      bypassOnDown: true,
    });
    // Mercredi 2026-12-09 14:30 CET (UTC+1 = 13:30Z) -> dedans
    assert.equal(isWithinSchedule(biz, new Date("2026-12-09T13:30:00Z"), "degraded"), true);
    // Mercredi 2026-12-09 21:30 CET (20:30Z) -> dehors (degraded bloqué, down passe grâce à bypassOnDown)
    assert.equal(isWithinSchedule(biz, new Date("2026-12-09T20:30:00Z"), "degraded"), false);
    assert.equal(isWithinSchedule(biz, new Date("2026-12-09T20:30:00Z"), "down"), true);
    // Samedi 2026-12-12 12:00 CET -> dehors
    assert.equal(isWithinSchedule({ ...biz, bypassOnDown: false }, new Date("2026-12-12T11:00:00Z"), "down"), false);

    // Plage nocturne traversant minuit (22:00 -> 06:00, lundi uniquement -> déborde mardi 03:00)
    const night: AlertSchedule = {
      enabled: true,
      timezone: "UTC",
      days: [1],
      startTime: "22:00",
      endTime: "06:00",
      bypassOnDown: false,
    };
    assert.equal(isWithinSchedule(night, new Date("2026-12-07T23:00:00Z"), "degraded"), true); // lundi 23:00
    assert.equal(isWithinSchedule(night, new Date("2026-12-08T03:00:00Z"), "degraded"), true); // mardi 03:00
    assert.equal(isWithinSchedule(night, new Date("2026-12-08T10:00:00Z"), "degraded"), false);

    assert.throws(() => validateAlertSchedule({ ...biz, timezone: "Invalid/Zone" }));
  });

  it("computeHealth : permet d'activer/désactiver chaque critère de santé individuellement", () => {
    // Silence total (0 req, baseline 100)
    assert.equal(computeHealth({ requests: 0, errors: 0, p95Ms: 0, baselineRequests: 100 }, DEFAULT_THRESHOLDS).health, "down");
    assert.equal(
      computeHealth({ requests: 0, errors: 0, p95Ms: 0, baselineRequests: 100 }, { ...DEFAULT_THRESHOLDS, enableSilence: false }).health,
      "unknown",
    );

    // Chute de trafic
    assert.equal(computeHealth({ requests: 10, errors: 0, p95Ms: 50, baselineRequests: 200 }, DEFAULT_THRESHOLDS).health, "degraded");
    assert.equal(
      computeHealth({ requests: 10, errors: 0, p95Ms: 50, baselineRequests: 200 }, { ...DEFAULT_THRESHOLDS, enableTrafficDrop: false }).health,
      "ok",
    );

    // Latence + Erreurs + Route isolée
    assert.equal(
      computeHealth({ requests: 100, errors: 50, p95Ms: 2000 }, { ...DEFAULT_THRESHOLDS, enableErrors: false, enableLatency: false }).health,
      "ok",
    );
    assert.equal(
      computeHealth(
        { requests: 100, errors: 0, p95Ms: 100, operations: [{ operation: "GET /x", requests: 10, errors: 5 }] },
        { ...DEFAULT_THRESHOLDS, enableOperationErrors: false },
      ).health,
      "ok",
    );
  });

  it("ruleEngine : opérateurs (<, <=, >, >=), seuils en %, métriques API/consommateurs et fenêtres 5m/15m", async () => {
    assert.equal(compareThreshold(99.1, "lt", 99.5), true);
    assert.equal(compareThreshold(99.5, "lt", 99.5), false);
    assert.equal(compareThreshold(99.5, "lte", 99.5), true);
    assert.equal(compareThreshold(5, "gt", 5), false);

    const seenRanges: string[] = [];
    const svc = {
      overview: async (r: string) => {
        seenRanges.push(r);
        return [
          { apiId: "orders-api", health: "degraded", healthReason: "errors", requests: 200, errors4xx: 6, errors: 10, errorRate: 0.05, availability: 0.95, p50Ms: 80, p95Ms: 920, p99Ms: 1850, backendP95Ms: 800, gatewayP95Ms: 120, trafficDelta: null, sparkline: [] },
        ];
      },
      statusCodes: async (_id: string, r: string) => {
        seenRanges.push(r);
        return [{ code: 200, count: 190 }, { code: 429, count: 6 }, { code: 500, count: 4 }];
      },
      operations: async () => [{ operation: "POST /orders", requests: 100, errors4xx: 0, errors: 8, errorRate: 0.08, p95Ms: 900 }],
      consumers: async () => [
        { subscription: "partner-erp", product: "B2B", requests: 100, share: 0.5, errors: 7, errors4xx: 6, errors429: 6, errorsAuth: 1, errorRate: 0.07, p95Ms: 500, distinctIps: 1, topIp: "10.0.0.1" },
        { subscription: "web-portal", product: "Web", requests: 100, share: 0.5, errors: 3, errors4xx: 0, errors429: 0, errorsAuth: 2, errorRate: 0.03, p95Ms: 300, distinctIps: 5, topIp: "10.0.0.2" },
      ],
      changes: async () => ({ available: true, events: [] }),
      backend: async () => [],
    } as unknown as MetricsService;

    const baseRule = {
      id: "r1", connectionId: "c1", name: "Test", family: "apim" as const,
      target: null, apiId: "orders-api", operator: "gte" as const, threshold: 1,
      windowRange: "5m" as const, severity: "degraded" as const, notifyTeams: true,
      channelIds: [], confirmChecks: 1, cooldownMinutes: 0, lastTriggeredAt: null,
      schedule: null, runbookUrl: null, customMessage: null, enabled: true,
      createdAt: "", updatedAt: "", lastEval: null,
    };

    // status_code_rate 429 = 6/200 = 3%
    const rRate = await evaluateRule({ ...baseRule, metric: "status_code_rate", target: "429", operator: "gt", threshold: 2 }, svc, []);
    assert.equal(rRate.triggered, true);
    assert.equal(rRate.value, 3);
    assert.ok(seenRanges.includes("5m"));

    // operation_error_rate = 8%
    const rOpRate = await evaluateRule({ ...baseRule, metric: "operation_error_rate", operator: "gte", threshold: 5 }, svc, []);
    assert.equal(rOpRate.triggered, true);
    assert.equal(rOpRate.value, 8);

    // api_availability = 95% < 99.5%
    const rAvail = await evaluateRule({ ...baseRule, metric: "api_availability", operator: "lt", threshold: 99.5, windowRange: "15m" }, svc, []);
    assert.equal(rAvail.triggered, true);
    assert.equal(rAvail.value, 95);

    // api_latency_p99 = 1850
    const rP99 = await evaluateRule({ ...baseRule, metric: "api_latency_p99", threshold: 1500 }, svc, []);
    assert.equal(rP99.triggered, true);
    assert.equal(rP99.value, 1850);

    // api_requests < 500 -> 200 < 500
    const rReqs = await evaluateRule({ ...baseRule, metric: "api_requests", operator: "lt", threshold: 500 }, svc, []);
    assert.equal(rReqs.triggered, true);
    assert.equal(rReqs.value, 200);

    // consumer_throttling filtré sur partner-erp
    const rCons = await evaluateRule({ ...baseRule, metric: "consumer_throttling", target: "partner", threshold: 5 }, svc, []);
    assert.equal(rCons.triggered, true);
    assert.equal(rCons.value, 6);

    // consumer_auth_errors sur tous -> 1 + 2 = 3
    const rAuth = await evaluateRule({ ...baseRule, metric: "consumer_auth_errors", threshold: 3 }, svc, []);
    assert.equal(rAuth.triggered, true);
    assert.equal(rAuth.value, 3);
  });

  it("Monitor : évalue les règles 5m/15m à chaque tick, gère confirmChecks, cooldownMinutes et injecte runbookUrl", async () => {
    const db = openDb(":memory:");
    const key = randomBytes(32);
    const repo = new ConnectionRepo(db, key);
    const conn = repo.create({ name: "Prod", kind: "loganalytics", workspaceId: "11111111-1111-1111-1111-111111111111", auth: "host", enabled: true });

    const thresholds = new ThresholdRepo(db);
    thresholds.setForApi(conn.id, "orders-api", {
      ...DEFAULT_THRESHOLDS,
      confirmChecks: 1,
      resolveChecks: 1,
      runbookUrl: "https://wiki.exemple.fr/runbooks/orders",
      customMessage: "Appeler astreinte SQL",
    });

    const rules = new WatchRuleRepo(db);
    const fastRule = rules.create(conn.id, {
      name: "Dispo < 99%",
      family: "apim",
      metric: "api_availability",
      apiId: "orders-api",
      operator: "lt",
      threshold: 99,
      windowRange: "5m",
      severity: "down",
      notifyTeams: true,
      confirmChecks: 2,
      cooldownMinutes: 60,
      runbookUrl: "https://wiki.exemple.fr/runbooks/dispo",
      customMessage: "Vérifier gateway",
      enabled: true,
    });
    const slowRule = rules.create(conn.id, {
      name: "Règle 1h lente",
      family: "apim",
      metric: "api_error_rate",
      apiId: "orders-api",
      operator: "gte",
      threshold: 1,
      windowRange: "1h",
      severity: "degraded",
      notifyTeams: true,
      enabled: true,
    });

    let avail = 0.95;
    let health: Health = "down";
    const svc = {
      overview: async () => [{ apiId: "orders-api", health, healthReason: health === "down" ? "errors" : null, requests: 100, errors4xx: 0, errors: 5, errorRate: 0.05, availability: avail, p50Ms: 50, p95Ms: 100, p99Ms: 200, backendP95Ms: 80, gatewayP95Ms: 20, trafficDelta: null, sparkline: [] }],
      changes: async () => ({ available: false, events: [] }),
    } as unknown as MetricsService;

    const incEvents: NotifyEvent[] = [];
    const ruleEvents: RuleNotice[] = [];
    const monitor = new Monitor({
      repo,
      incidents: new IncidentRepo(db),
      registry: { get: () => svc },
      notifier: {
        notify: async (e) => void incEvents.push(e),
        notifyChange: async () => {},
        notifyRule: async (n) => void ruleEvents.push(n),
      },
      changesSeen: new ChangeSeenRepo(db),
      functionApps: new FunctionAppRepo(db),
      thresholds,
      rules,
      cfg: { confirmChecks: 2, resolveChecks: 3, sourceFailureChecks: 3, includeMock: false, changesCheckMs: 300_000 },
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });

    // Tick 1: incident confirmChecks=1 (override API) -> ouvert tout de suite avec runbookUrl !
    // slowRule évaluée au tick 1 (lastChangesCheck=0), fastRule streak=1 (< confirmChecks=2 -> pas encore notifiée)
    await monitor.tick();
    assert.equal(incEvents.length, 1);
    assert.equal(incEvents[0]!.runbookUrl, "https://wiki.exemple.fr/runbooks/orders");
    assert.equal(incEvents[0]!.customMessage, "Appeler astreinte SQL");
    assert.equal(ruleEvents.filter((r) => r.rule.id === fastRule.id).length, 0);
    assert.equal(ruleEvents.filter((r) => r.rule.id === slowRule.id).length, 1);

    // Tick 2 (dans la fenêtre 5 min -> slowRule ignorée, fastRule streak=2 -> déclenchée !)
    await monitor.tick();
    assert.equal(ruleEvents.filter((r) => r.rule.id === fastRule.id && r.event === "triggered").length, 1);

    // Tick 3: rétablissement -> fastRule envoie event="resolved", puis re-déclenchement bloqué par cooldownMinutes=60
    avail = 1.0;
    health = "ok";
    await monitor.tick();
    assert.equal(ruleEvents.filter((r) => r.rule.id === fastRule.id && r.event === "resolved").length, 1);
    assert.equal(incEvents.at(-1)!.type, "resolved");

    avail = 0.9;
    await monitor.tick();
    await monitor.tick();
    assert.equal(ruleEvents.filter((r) => r.rule.id === fastRule.id && r.event === "triggered").length, 1, "cooldown bloque le re-déclenchement immédiat");
  });

  it("Freshservice : validation domaine, création de ticket API v2, auto-résolution, mode Webhook & Schedule canal", async () => {
    assert.equal(assertValidFreshserviceDomain("https://acme.freshservice.com/"), "acme.freshservice.com");
    assert.throws(() => assertValidFreshserviceDomain("http://acme.freshservice.com"));
    assert.throws(() => assertValidFreshserviceDomain("evil.com"));

    const db = openDb(":memory:");
    const key = randomBytes(32);
    const channels = new ChannelRepo(db, key);
    const chFs = channels.create(
      {
        name: "Freshservice IT",
        kind: "freshservice",
        minSeverity: "degraded",
        enabled: true,
        notifyIncidents: true,
        notifyRecovery: true,
        notifyChanges: false,
        freshservice: {
          mode: "tickets_v2",
          domain: "acme.freshservice.com",
          apiKey: "fs-secret-api-key-1234",
          requesterEmail: "apim@acme.fr",
          groupId: 42,
          autoResolve: true,
          tags: ["prod", "apim"],
        },
      },
      "acme.freshservice.com",
    );
    const notToday = ((new Date().getUTCDay() || 7) % 7) + 1;
    const chFsHook = channels.create(
      {
        name: "Freshservice Workflow",
        kind: "freshservice",
        url: "https://acme.freshservice.com/api/v2/webhooks/1",
        minSeverity: "degraded",
        enabled: true,
        notifyIncidents: true,
        notifyRecovery: true,
        notifyChanges: false,
        schedule: { enabled: true, timezone: "UTC", days: [notToday], startTime: "08:00", endTime: "09:00", bypassOnDown: false },
        freshservice: { mode: "webhook", domain: "acme.freshservice.com" },
      },
      "acme.freshservice.com",
    );

    assert.ok(!JSON.stringify(channels.list()).includes("fs-secret-api-key-1234"));

    const calls: { url: string; method: string; auth?: string; body: Record<string, unknown> }[] = [];
    const notifier = new TeamsNotifier(channels, {
      publicUrl: "https://app.exemple.fr",
      allowedHosts: DEFAULT_ALLOWED_HOSTS,
      retryDelaysMs: [],
      fetchImpl: (async (u: URL, init: RequestInit) => {
        const hdrs = init.headers as Record<string, string>;
        calls.push({ url: String(u), method: init.method ?? "POST", auth: hdrs.Authorization, body: JSON.parse(String(init.body)) });
        if (String(u).endsWith("/api/v2/tickets")) {
          return new Response(JSON.stringify({ ticket: { id: 9876 } }), { status: 201 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as unknown as typeof fetch,
    });

    const ev: NotifyEvent = {
      type: "opened",
      connectionId: "c1",
      connectionName: "Prod",
      apiId: "orders-api",
      health: "down",
      reason: "errors",
      startedAt: "2026-12-10T10:00:00Z",
      runbookUrl: "https://wiki.exemple.fr/orders",
      customMessage: "Vérifier base SQL",
    };

    // Vérifie les builders
    const tPayload = buildFreshserviceTicketPayload(ev, chFs.freshserviceConfig!, "https://app");
    assert.equal(tPayload.priority, 4);
    assert.equal(tPayload.group_id, 42);
    assert.match(tPayload.description, /wiki\.exemple\.fr\/orders/);
    const wPayload = buildFreshserviceWebhookPayload(ev, "https://app");
    assert.equal(wPayload.priority_num, 4);
    assert.equal(wPayload.runbook_url, "https://wiki.exemple.fr/orders");

    // 1. Ouverture -> crée le ticket 9876 et mémorise la ref (chFsHook bloqué hors plage horaire)
    await notifier.notify(ev);
    const createCall = calls.find((c) => c.url === "https://acme.freshservice.com/api/v2/tickets");
    assert.ok(createCall);
    assert.equal(createCall.auth, `Basic ${Buffer.from("fs-secret-api-key-1234:X").toString("base64")}`);
    assert.equal(channels.getExternalRef(chFs.id, "incident:c1:orders-api"), "9876");
    assert.ok(!calls.some((c) => c.url.includes("/webhooks/1")), `chFsHook (${chFsHook.id}) doit être silencieux à l'ouverture hors plage`);

    // 2. Rétablissement -> ajoute une note privée + passe status=4 (Résolu) + nettoie la ref
    await notifier.notify({ ...ev, type: "resolved", resolvedAt: "2026-12-10T10:20:00Z" });
    assert.ok(calls.some((c) => c.url === "https://acme.freshservice.com/api/v2/tickets/9876/notes"));
    const resolvePut = calls.find((c) => c.url === "https://acme.freshservice.com/api/v2/tickets/9876" && c.method === "PUT");
    assert.equal(resolvePut?.body.status, 4);
    assert.equal(channels.getExternalRef(chFs.id, "incident:c1:orders-api"), null);
  });

  it("migre une ancienne table watch_rules (sans 5m/operator) et connection_thresholds vers le nouveau schéma", () => {
    const dir = mkdtempSync(join(tmpdir(), "apim-mig-rules-"));
    try {
      const dbPath = join(dir, "apim-monitor.db");
      const legacy = new DatabaseSync(dbPath);
      legacy.exec(`
        CREATE TABLE connections (
          id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL DEFAULT 'loganalytics',
          workspace_id TEXT, auth TEXT NOT NULL DEFAULT 'host', tenant_id TEXT, client_id TEXT, client_secret_enc TEXT,
          enabled INTEGER NOT NULL DEFAULT 1, builtin INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
          last_test_at TEXT, last_test_ok INTEGER, last_test_message TEXT
        );
        INSERT INTO connections (id, name, created_at, updated_at) VALUES ('c1', 'Prod', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
        CREATE TABLE watch_rules (
          id TEXT PRIMARY KEY, connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
          name TEXT NOT NULL, family TEXT NOT NULL, metric TEXT NOT NULL, target TEXT, api_id TEXT,
          threshold REAL NOT NULL, window_range TEXT NOT NULL DEFAULT '1h' CHECK (window_range IN ('1h', '6h', '24h', '7d')),
          severity TEXT NOT NULL DEFAULT 'degraded', notify_teams INTEGER NOT NULL DEFAULT 1, enabled INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_eval_at TEXT, last_triggered INTEGER, last_value REAL, last_summary TEXT
        );
        INSERT INTO watch_rules (id, connection_id, name, family, metric, threshold, created_at, updated_at)
        VALUES ('r1', 'c1', 'Legacy Rule', 'apim', 'status_code', 10, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
      `);
      legacy.close();

      const migrated = openDb(dir);
      const repo = new WatchRuleRepo(migrated);
      const oldRule = repo.get("r1");
      assert.equal(oldRule?.name, "Legacy Rule");
      assert.equal(oldRule?.operator, "gte");
      assert.equal(oldRule?.confirmChecks, 1);

      const fast = repo.create("c1", {
        name: "Nouvelle 5m",
        family: "apim",
        metric: "api_availability",
        operator: "lt",
        threshold: 99,
        windowRange: "5m",
        severity: "down",
        notifyTeams: true,
        enabled: true,
      });
      assert.equal(fast.windowRange, "5m");
      assert.equal(fast.operator, "lt");
      migrated.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
