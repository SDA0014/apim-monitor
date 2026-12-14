import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import { ConnectionRepo } from "./connections.js";
import { openDb } from "./db.js";
import { computeHealth, DEFAULT_THRESHOLDS, effectiveThresholds, type HealthThresholds } from "./health.js";
import { ThresholdRepo } from "./thresholds.js";

const dyn: HealthThresholds = { ...DEFAULT_THRESHOLDS, dynamicBaseline: true, dynamicFactor: 3, dynamicMinP95Ms: 300 };
const base = { requests: 1000, errors: 0, p95Ms: 200, baselineRequests: 1000 };

describe("Seuils dynamiques", () => {
  it("désactivés : seuils fixes, comme avant", () => {
    const r = computeHealth({ ...base, p95Ms: 900, reference: { requests: 5000, errors: 0, p95Ms: 4000 } }, DEFAULT_THRESHOLDS);
    assert.equal(r.health, "degraded");
    assert.equal(r.reason, "latency");
  });

  it("API naturellement lente (10 s) : pas d'alerte tant qu'elle reste dans ses habitudes", () => {
    const reference = { requests: 5000, errors: 0, p95Ms: 10_000 };
    assert.equal(computeHealth({ ...base, p95Ms: 12_000, reference }, dyn).health, "ok");
    const slow = computeHealth({ ...base, p95Ms: 31_000, reference }, dyn);
    assert.equal(slow.health, "degraded");
    assert.equal(slow.reason, "latency");
  });

  it("API rapide : le plancher évite d'alerter pour 40 ms → 150 ms", () => {
    const reference = { requests: 5000, errors: 0, p95Ms: 40 };
    assert.equal(effectiveThresholds(dyn, reference).latencyMs, 300);
    assert.equal(computeHealth({ ...base, p95Ms: 150, reference }, dyn).health, "ok");
    assert.equal(computeHealth({ ...base, p95Ms: 350, reference }, dyn).health, "degraded");
  });

  it("taux d'erreur habituel de 5 % : dégradée au-delà de 3 × 5 %, jamais sous les seuils fixes", () => {
    const reference = { requests: 5000, errors: 250, p95Ms: 200 };
    const eff = effectiveThresholds(dyn, reference);
    assert.ok(Math.abs(eff.degradedErrorRate - 0.15) < 1e-9);
    assert.ok(Math.abs(eff.downErrorRate - 0.15) < 1e-9);
    assert.equal(computeHealth({ ...base, errors: 60, reference }, dyn).health, "ok"); // 6 % : habituel
    assert.equal(computeHealth({ ...base, errors: 200, reference }, dyn).health, "down"); // 20 %

    // Référence sans erreur : les seuils fixes restent le plancher.
    const clean = effectiveThresholds(dyn, { requests: 5000, errors: 0, p95Ms: 200 });
    assert.equal(clean.degradedErrorRate, DEFAULT_THRESHOLDS.degradedErrorRate);
    assert.equal(clean.downErrorRate, DEFAULT_THRESHOLDS.downErrorRate);
  });

  it("référence insuffisante (API nouvelle, peu de trafic) : repli sur les seuils fixes", () => {
    const eff = effectiveThresholds(dyn, { requests: 20, errors: 0, p95Ms: 10_000 });
    assert.equal(eff.dynamic, false);
    assert.equal(eff.latencyMs, DEFAULT_THRESHOLDS.degradedP95Ms);
    assert.equal(effectiveThresholds(dyn, undefined).dynamic, false);
  });

  it("enregistrés et relus pour la connexion et pour une API", () => {
    const db = openDb(":memory:");
    const c1 = new ConnectionRepo(db, randomBytes(32)).create({
      name: "Prod",
      kind: "loganalytics",
      workspaceId: "11111111-1111-1111-1111-111111111111",
      auth: "host",
      enabled: true,
    }).id;
    const repo = new ThresholdRepo(db);
    assert.equal(repo.get(c1).dynamicBaseline, false);
    repo.set(c1, { ...DEFAULT_THRESHOLDS, dynamicBaseline: true, dynamicFactor: 2.5, dynamicMinP95Ms: 500 });
    const conn = repo.get(c1);
    assert.deepEqual([conn.dynamicBaseline, conn.dynamicFactor, conn.dynamicMinP95Ms], [true, 2.5, 500]);
    assert.equal(repo.getForApi(c1, "orders").dynamicBaseline, true, "hérité de la connexion");

    repo.setForApi(c1, "orders", { ...DEFAULT_THRESHOLDS, dynamicBaseline: false });
    assert.equal(repo.getForApi(c1, "orders").dynamicBaseline, false, "surcharge par API");
  });
});
