import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import { ChannelRepo, type FreshserviceChannelConfig } from "./channels.js";
import { openDb } from "./db.js";
import {
  buildFreshservicePreview,
  customFieldValue,
  fsIncidentTicket,
  fsIncidentWebhook,
  normalizeFsCustomization,
} from "./freshserviceCustom.js";
import { buildFreshserviceTicketPayload, DEFAULT_ALLOWED_HOSTS, TeamsNotifier, type NotifyEvent } from "./notify.js";

const ev: NotifyEvent = {
  type: "opened",
  connectionId: "c1",
  connectionName: "APIM Prod",
  apiId: "commandes",
  health: "down",
  reason: "errors",
  startedAt: "2026-12-10T10:00:00.000Z",
};

const baseCfg = (extra: Partial<FreshserviceChannelConfig> = {}): FreshserviceChannelConfig => ({
  mode: "tickets_v2",
  domain: "acme.freshservice.com",
  requesterEmail: "ops@acme.com",
  groupId: null,
  autoResolve: true,
  tags: [],
  ...normalizeFsCustomization(extra),
  ...extra,
});

describe("Personnalisation des tickets Freshservice", () => {
  it("sans personnalisation, le ticket est identique à l'ancien comportement", () => {
    const cfg = baseCfg();
    assert.deepEqual(fsIncidentTicket(ev, cfg, "https://app"), buildFreshserviceTicketPayload(ev, cfg, "https://app"));
  });

  it("applique objet, introduction, priorités, classification et champs personnalisés", () => {
    const cfg = baseCfg({
      subjectTemplate: "[{gravite}] {api} sur {connexion}",
      descriptionIntro: "Merci de traiter <vite>\nÉquipe API",
      priorityMap: {
        down: { priority: 3, urgency: 2, impact: 3 },
        degraded: { priority: 2, urgency: 1, impact: 1 },
        info: { priority: 1, urgency: 1, impact: 1 },
      },
      ticketType: "Incident",
      category: "Applications",
      subCategory: "API",
      departmentId: 12,
      customFields: { env: "prod", sla_minutes: "30", critique: "true", code: '"007"', api_name: "{api}" },
    });
    const t = fsIncidentTicket(ev, cfg, "https://app");
    assert.equal(t.subject, "[en panne] commandes sur APIM Prod");
    assert.ok(String(t.description).startsWith("<p>Merci de traiter &lt;vite&gt;<br>Équipe API</p>"));
    assert.equal(t.priority, 3);
    assert.equal(t.urgency, 2);
    assert.equal(t.impact, 3);
    assert.equal(t.type, "Incident");
    assert.equal(t.category, "Applications");
    assert.equal(t.sub_category, "API");
    assert.equal(t.department_id, 12);
    assert.ok(!("workspace_id" in t));
    assert.deepEqual(t.custom_fields, { env: "prod", sla_minutes: 30, critique: true, code: "007", api_name: "commandes" });
  });

  it("un test garde une priorité basse quelle que soit la correspondance", () => {
    const t = fsIncidentTicket({ ...ev, type: "test" }, baseCfg(), "https://app");
    assert.equal(t.priority, 1);
  });

  it("convertit les valeurs de champs personnalisés", () => {
    assert.equal(customFieldValue("42", {}), 42);
    assert.equal(customFieldValue("false", {}), false);
    assert.equal(customFieldValue('"42"', {}), "42");
    assert.equal(customFieldValue("API {api}", { api: "x" }), "API x");
  });

  it("mode Webhook : objet, priorités et champs ajoutés au JSON plat", () => {
    const w = fsIncidentWebhook(ev, baseCfg({ mode: "webhook", subjectTemplate: "{titre} !", category: "Réseau" }), "https://app");
    assert.match(String(w.subject), / !$/);
    assert.equal(w.priority_num, 4);
    assert.equal(w.urgency_num, 3);
    assert.equal(w.category, "Réseau");
  });

  it("aperçu pour chaque exemple et chaque mode", () => {
    for (const mode of ["tickets_v2", "webhook"] as const) {
      for (const s of ["down", "degraded", "rule", "test"] as const) {
        const p = buildFreshservicePreview(s, baseCfg({ mode }), "https://app");
        assert.equal(p.mode, mode);
        assert.ok(p.payload.subject, `${mode}/${s}`);
      }
    }
  });
});

describe("Suspension d'un canal", () => {
  it("un canal suspendu ne reçoit plus d'alerte, puis de nouveau après réactivation", async () => {
    const channels = new ChannelRepo(openDb(":memory:"), randomBytes(32));
    const ch = channels.create(
      { name: "couget", kind: "teams", url: "https://x.logic.azure.com/a", minSeverity: "degraded", enabled: true, notifyChanges: false },
      "x.logic.azure.com",
    );
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response("", { status: 202 });
    }) as typeof fetch;
    const notifier = new TeamsNotifier(channels, { publicUrl: "https://app", allowedHosts: DEFAULT_ALLOWED_HOSTS, fetchImpl, retryDelaysMs: [] });

    assert.equal(channels.setEnabled(ch.id, false)?.enabled, false);
    await notifier.notify(ev);
    assert.equal(calls, 0);

    assert.equal(channels.setEnabled(ch.id, true)?.enabled, true);
    await notifier.notify(ev);
    assert.equal(calls, 1);
    assert.equal(channels.setEnabled("inconnu", true), undefined);
  });
});
