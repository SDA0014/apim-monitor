import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import { buildTeamsGroupCard, groupTitle, planDelivery, type IncidentGroup } from "./alertGroup.js";
import { ChangeSeenRepo } from "./changeStore.js";
import { ChannelRepo, type ChannelDto, type ChannelInput } from "./channels.js";
import { ConnectionRepo } from "./connections.js";
import { openDb } from "./db.js";
import { FunctionAppRepo } from "./functionApps.js";
import { CONNECTION_SCOPE, IncidentRepo } from "./incidents.js";
import { Monitor } from "./monitor.js";
import { DEFAULT_ALLOWED_HOSTS, TeamsNotifier, type NotifyEvent } from "./notify.js";
import type { MetricsService } from "./types.js";

const ev = (apiId: string, over: Partial<NotifyEvent> = {}): NotifyEvent => ({
  type: "opened",
  connectionId: "c1",
  connectionName: "APIM Prod",
  apiId,
  health: "down",
  reason: "errors",
  startedAt: "2026-12-14T10:00:00.000Z",
  ...over,
});

const channel = (over: Partial<ChannelDto> = {}): ChannelDto =>
  ({
    id: "ch",
    name: "Équipe",
    kind: "teams",
    groupThreshold: 3,
    freshserviceConfig: undefined,
    ...over,
  }) as ChannelDto;

describe("Regroupement : répartition par canal", () => {
  it("regroupe à partir du seuil, sinon envoie individuellement", () => {
    const three = planDelivery(channel(), [ev("a"), ev("b"), ev("c")]);
    assert.equal(three.groups.length, 1);
    assert.equal(three.groups[0]!.events.length, 3);
    assert.equal(three.singles.length, 0);

    const two = planDelivery(channel(), [ev("a"), ev("b")]);
    assert.equal(two.groups.length, 0);
    assert.equal(two.singles.length, 2);
  });

  it("seuil 0 = regroupement désactivé", () => {
    const r = planDelivery(channel({ groupThreshold: 0 }), [ev("a"), ev("b"), ev("c"), ev("d")]);
    assert.equal(r.groups.length, 0);
    assert.equal(r.singles.length, 4);
  });

  it("sépare alertes et rétablissements, et exclut la « source injoignable »", () => {
    const r = planDelivery(channel(), [
      ev("a"),
      ev("b"),
      ev("c"),
      ev(CONNECTION_SCOPE, { reason: "source_unreachable" }),
      ev("x", { type: "resolved" }),
      ev("y", { type: "resolved" }),
      ev("z", { type: "resolved" }),
    ]);
    assert.deepEqual(r.groups.map((g) => [g.kind, g.events.length]), [["alert", 3], ["recovery", 3]]);
    assert.deepEqual(r.singles.map((e) => e.apiId), [CONNECTION_SCOPE]);
  });

  it("PagerDuty et webhook générique restent individuels", () => {
    for (const kind of ["pagerduty", "webhook"] as const) {
      const r = planDelivery(channel({ kind }), [ev("a"), ev("b"), ev("c")]);
      assert.equal(r.groups.length, 0, kind);
    }
  });

  it("Freshservice : seules les ouvertures sont regroupées (une aggravation met à jour son ticket)", () => {
    const fs = channel({ kind: "freshservice", freshserviceConfig: { mode: "tickets_v2" } as ChannelDto["freshserviceConfig"] });
    const r = planDelivery(fs, [ev("a"), ev("b"), ev("c"), ev("d", { type: "escalated" })]);
    assert.equal(r.groups[0]!.events.length, 3);
    assert.deepEqual(r.singles.map((e) => e.apiId), ["d"]);
  });

  it("titre selon les gravités", () => {
    const g = (events: NotifyEvent[], kind: IncidentGroup["kind"] = "alert"): IncidentGroup => ({ kind, connectionId: "c1", connectionName: "P", events });
    assert.equal(groupTitle(g([ev("a"), ev("b")])).text, "2 API en panne");
    assert.equal(groupTitle(g([ev("a"), ev("b", { health: "degraded" })])).text, "2 API en anomalie (1 en panne, 1 dégradée)");
    assert.equal(groupTitle(g([ev("a", { type: "resolved" })], "recovery")).text, "1 API rétablies");
    const card = JSON.stringify(buildTeamsGroupCard(g([ev("orders"), ev("payments")]), "https://app"));
    assert.match(card, /orders/);
    assert.match(card, /Cause commune : erreurs 5xx/);
  });
});

// --- Envoi réel (fetch simulé) ---

function notifierWith(channels: ChannelInput[], hosts: string[]) {
  const repo = new ChannelRepo(openDb(":memory:"), randomBytes(32));
  for (const [i, c] of channels.entries()) repo.create(c, hosts[i]!);
  const calls: { url: string; method: string; body: unknown }[] = [];
  let ticketId = 100;
  const fetchImpl = (async (url: URL | string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url: String(url), method: init?.method ?? "GET", body });
    const isTicketCreate = String(url).endsWith("/api/v2/tickets") && init?.method === "POST";
    return new Response(isTicketCreate ? JSON.stringify({ ticket: { id: ticketId++ } }) : "{}", { status: isTicketCreate ? 201 : 200 });
  }) as typeof fetch;
  const notifier = new TeamsNotifier(repo, { publicUrl: "https://app", allowedHosts: DEFAULT_ALLOWED_HOSTS, fetchImpl, retryDelaysMs: [] });
  return { repo, notifier, calls };
}

const base = { minSeverity: "degraded", enabled: true, notifyChanges: false } as const;

describe("Regroupement : envoi", () => {
  it("Teams reçoit un seul message pour 4 API, PagerDuty un par API", async () => {
    const { notifier, calls } = notifierWith(
      [
        { ...base, name: "Teams", kind: "teams", url: "https://x.logic.azure.com/a" },
        { ...base, name: "PD", kind: "pagerduty", pagerduty: { routingKey: "R".repeat(32) } },
      ],
      ["x.logic.azure.com", "events.pagerduty.com"],
    );
    await notifier.notifyBatch([ev("a"), ev("b"), ev("c"), ev("d")]);
    assert.equal(calls.filter((c) => c.url.includes("logic.azure.com")).length, 1);
    assert.equal(calls.filter((c) => c.url.includes("pagerduty")).length, 4);
  });

  it("Freshservice : un ticket pour le groupe, résolu au rétablissement de la dernière API", async () => {
    const { notifier, calls, repo } = notifierWith(
      [
        {
          ...base,
          name: "FS",
          kind: "freshservice",
          freshservice: { mode: "tickets_v2", domain: "acme.freshservice.com", apiKey: "k", requesterEmail: "ops@acme.com", autoResolve: true, tags: [] },
        },
      ],
      ["acme.freshservice.com"],
    );
    await notifier.notifyBatch([ev("a"), ev("b"), ev("c")]);
    const creates = calls.filter((c) => c.url.endsWith("/tickets") && c.method === "POST");
    assert.equal(creates.length, 1);
    assert.match(String((creates[0]!.body as { subject: string }).subject), /3 API en panne/);
    const chId = repo.list()[0]!.id;
    assert.equal(repo.countExternalRefs(chId, "100"), 3);

    calls.length = 0;
    await notifier.notifyBatch([ev("a", { type: "resolved", resolvedAt: "2026-12-14T10:20:00.000Z" })]);
    assert.equal(calls.filter((c) => c.url.endsWith("/100/notes")).length, 1);
    assert.equal(calls.filter((c) => c.method === "PUT").length, 0, "ticket gardé ouvert : 2 API encore en anomalie");

    calls.length = 0;
    await notifier.notifyBatch([ev("b", { type: "resolved" }), ev("c", { type: "resolved" })]);
    assert.equal(calls.filter((c) => c.method === "PUT" && c.url.endsWith("/100")).length, 1, "résolu à la dernière API");
    assert.equal(repo.countExternalRefs(chId, "100"), 0);
  });
});

describe("Regroupement : moteur", () => {
  it("un passage envoie les API touchées ensemble en un seul lot", async () => {
    const db = openDb(":memory:");
    const repo = new ConnectionRepo(db, randomBytes(32));
    repo.create({ name: "Prod", kind: "loganalytics", workspaceId: "11111111-1111-1111-1111-111111111111", auth: "host", enabled: true });
    let changesCalls = 0;
    const svc = {
      changes: async (range: string) => (range === "6h" && changesCalls++, { available: true, events: [] }),
      overview: async () =>
        ["a", "b", "c"].map((apiId) => ({ apiId, health: "down", healthReason: "errors", requests: 0, errors4xx: 0, errors: 0, errorRate: 0, p95Ms: 0 })),
    } as unknown as MetricsService;
    const batches: NotifyEvent[][] = [];
    const monitor = new Monitor({
      repo,
      incidents: new IncidentRepo(db),
      registry: { get: () => svc },
      notifier: { notify: async () => {}, notifyBatch: async (evs) => void batches.push(evs), notifyChange: async () => {} },
      changesSeen: new ChangeSeenRepo(db),
      functionApps: new FunctionAppRepo(db),
      cfg: { confirmChecks: 1, resolveChecks: 1, sourceFailureChecks: 2, includeMock: false, changesCheckMs: 3_600_000 },
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });
    await monitor.tick();
    assert.equal(batches.length, 1);
    assert.deepEqual(batches[0]!.map((e) => e.apiId).sort(), ["a", "b", "c"]);
    assert.equal(changesCalls, 1, "changements récents lus une seule fois pour les 3 API");
  });
});
