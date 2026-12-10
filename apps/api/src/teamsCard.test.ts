import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildTeamsCard, type NotifyEvent } from "./notify.js";
import {
  buildTeamsPreview,
  customizeTeamsCard,
  EMPTY_TEAMS_CONFIG,
  incidentVars,
  interpolate,
  normalizeTeamsConfig,
  parseMention,
} from "./teamsCard.js";

const ev: NotifyEvent = {
  type: "opened",
  connectionId: "c1",
  connectionName: "APIM Prod",
  apiId: "commandes",
  health: "down",
  reason: "errors",
  startedAt: "2026-12-10T10:00:00.000Z",
};

const body = (card: { attachments: { content: { body: unknown[] } }[] }) =>
  card.attachments[0]!.content.body as { type: string; text?: string; isSubtle?: boolean }[];

describe("Personnalisation des cartes Teams", () => {
  it("interpole les variables (casse et accents ignorés) et garde les inconnues", () => {
    assert.equal(interpolate("[{Connexion}] {api} {gravité} {inconnue}", incidentVars(ev)), "[APIM Prod] commandes en panne {inconnue}");
  });

  it("parse les mentions « e-mail » et « Nom <e-mail> »", () => {
    assert.deepEqual(parseMention("alice@contoso.com"), { id: "alice@contoso.com", name: "alice" });
    assert.deepEqual(parseMention("Bob Martin <bob@contoso.com>"), { id: "bob@contoso.com", name: "Bob Martin" });
    assert.equal(parseMention("pas un mail"), null);
  });

  it("sans personnalisation, la carte est inchangée", () => {
    const base = buildTeamsCard(ev, "https://app");
    assert.deepEqual(customizeTeamsCard(base, EMPTY_TEAMS_CONFIG, incidentVars(ev), "alert"), base);
  });

  it("applique titre, en-tête, pied et mentions", () => {
    const cfg = normalizeTeamsConfig({
      titleTemplate: "[{connexion}] {titre}",
      headerText: "Équipe API : {api}",
      footerText: "Astreinte 01 23 45 67 89",
      mentions: ["Bob <bob@contoso.com>"],
    });
    const card = customizeTeamsCard(buildTeamsCard(ev, "https://app"), cfg, incidentVars(ev), "alert");
    const b = body(card);
    assert.equal(b[0]!.text, "[APIM Prod] 🔴 commandes est en panne");
    assert.equal(b[1]!.text, "🔔 <at>Bob</at>");
    assert.equal(b[2]!.text, "Équipe API : commandes");
    assert.equal(b.at(-1)!.text, "Astreinte 01 23 45 67 89");
    assert.equal(b.at(-1)!.isSubtle, true);
    const entities = (card.attachments[0]!.content as unknown as { msteams: { entities: unknown[] } }).msteams.entities;
    assert.deepEqual(entities, [{ type: "mention", text: "<at>Bob</at>", mentioned: { id: "bob@contoso.com", name: "Bob" } }]);
  });

  it("ne mentionne pas sur un rétablissement sauf option", () => {
    const cfg = normalizeTeamsConfig({ mentions: ["bob@contoso.com"] });
    const resolved = { ...ev, type: "resolved" as const, resolvedAt: "2026-12-10T10:30:00.000Z" };
    const card = customizeTeamsCard(buildTeamsCard(resolved, "https://app"), cfg, incidentVars(resolved), "recovery");
    assert.ok(!JSON.stringify(card).includes("<at>"));
    const withOpt = customizeTeamsCard(buildTeamsCard(resolved, "https://app"), { ...cfg, mentionOnRecovery: true }, incidentVars(resolved), "recovery");
    assert.ok(JSON.stringify(withOpt).includes("<at>bob</at>"));
  });

  it("génère un aperçu pour chaque type d'événement", () => {
    const cfg = normalizeTeamsConfig({ titleTemplate: "{evenement} · {titre}" });
    for (const s of ["down", "degraded", "resolved", "rule", "change", "test"] as const) {
      const card = buildTeamsPreview(s, cfg, "https://app");
      assert.ok(body(card)[0]!.text!.includes(" · "), s);
    }
  });
});
