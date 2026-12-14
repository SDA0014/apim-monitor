import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { buildApp } from "./app.js";
import { SESSION_COOKIE } from "./auth.js";
import { ChannelRepo } from "./channels.js";
import { ConnectionRepo } from "./connections.js";
import { loadSecretKey } from "./crypto.js";
import { openDb } from "./db.js";
import { DEFAULT_THRESHOLDS } from "./health.js";
import { MaintenanceRepo } from "./maintenances.js";
import { SyntheticProbeRepo } from "./probes.js";
import { WatchRuleRepo } from "./rules.js";
import { ThresholdRepo } from "./thresholds.js";
import { UserRepo } from "./users.js";

const SECRET_URL = "https://dev.logic.azure.com/workflows/SECRET-SIG";
const SECRET_HEADER = "Bearer jeton-ultra-secret";

/** Instance complète de l'application sur un dossier temporaire, avec une session administrateur. */
async function instance(name: string) {
  const dir = mkdtempSync(join(tmpdir(), `apim-cfg-${name}-`));
  const app = await buildApp({ dataDir: dir, enableDemo: false });
  const db = openDb(dir);
  const key = loadSecretKey({ dataDir: dir, production: false }); // même clé que l'application
  const conn = new ConnectionRepo(db, key).create({
    name: `APIM ${name}`,
    kind: "loganalytics",
    workspaceId: "11111111-1111-1111-1111-111111111111",
    auth: "host",
    enabled: false, // pas de surveillance active pendant le test
  });
  const users = new UserRepo(db);
  const admin = users.create({ email: `admin-${name}@exemple.fr`, displayName: "Admin", role: "admin" });
  const cookie = `${SESSION_COOKIE}=${encodeURIComponent(users.createSession(admin.id).token)}`;
  return { app, db, key, conn, users, cookie };
}

describe("Export / import de la configuration", async () => {
  const dev = await instance("dev");
  const prod = await instance("prod");
  after(async () => {
    await dev.app.close();
    await prod.app.close();
  });

  // Configuration de DEV : canal Teams, seuils dynamiques, règle liée au canal, sonde avec en-tête, maintenance à venir.
  const devChannel = new ChannelRepo(dev.db, dev.key).create(
    { name: "Astreinte", kind: "teams", url: SECRET_URL, minSeverity: "down", enabled: true, notifyChanges: false, groupThreshold: 5 },
    "dev.logic.azure.com",
  );
  new ThresholdRepo(dev.db).set(dev.conn.id, { ...DEFAULT_THRESHOLDS, dynamicBaseline: true, dynamicFactor: 2.5 });
  new ThresholdRepo(dev.db).setForApi(dev.conn.id, "orders", { ...DEFAULT_THRESHOLDS, degradedP95Ms: 4000 });
  new WatchRuleRepo(dev.db).create(dev.conn.id, {
    name: "Pic de 502",
    family: "apim",
    metric: "status_code",
    target: "502",
    apiId: "orders",
    threshold: 100,
    windowRange: "1h",
    severity: "down",
    notifyTeams: true,
    channelIds: [devChannel.id],
    enabled: true,
  });
  new SyntheticProbeRepo(dev.db, dev.key).create({
    connectionId: dev.conn.id,
    apiId: "orders",
    name: "Ping orders",
    url: "https://api.exemple.com/health",
    headers: { Authorization: SECRET_HEADER },
  });
  const tomorrow = Date.now() + 86_400_000;
  new MaintenanceRepo(dev.db).create(dev.conn.id, {
    apiId: "orders",
    reason: "Migration SQL",
    startsAt: new Date(tomorrow).toISOString(),
    endsAt: new Date(tomorrow + 3_600_000).toISOString(),
  });
  dev.users.create({ email: "lea@exemple.fr", displayName: "Léa", role: "operator", allowedConnections: [dev.conn.id] });

  let exported: Record<string, unknown>;

  it("exporte toute la configuration sans aucun secret", async () => {
    const res = await dev.app.inject({ method: "GET", url: "/api/admin/config/export", headers: { cookie: dev.cookie } });
    assert.equal(res.statusCode, 200);
    assert.match(String(res.headers["content-disposition"]), /apim-monitor-config-.*\.json/);
    assert.ok(!res.body.includes("SECRET-SIG"), "URL du webhook absente");
    assert.ok(!res.body.includes("jeton-ultra-secret"), "valeur d'en-tête de sonde absente");
    exported = JSON.parse(res.body);
    assert.equal(exported.format, "apim-monitor-config");
    const rules = exported.rules as { channelNames: string[] }[];
    assert.deepEqual(rules[0]!.channelNames, ["Astreinte"]);
    assert.deepEqual((exported.probes as { headerKeys: string[] }[])[0]!.headerKeys, ["Authorization"]);
  });

  it("refuse un fichier qui n'est pas un export APIM Monitor", async () => {
    const res = await prod.app.inject({
      method: "POST",
      url: "/api/admin/config/import",
      headers: { cookie: prod.cookie },
      payload: { config: { format: "autre", version: 1, connections: [] }, sections: ["rules"], dryRun: true },
    });
    assert.equal(res.statusCode, 400);
  });

  const importInto = (dryRun: boolean) =>
    prod.app.inject({
      method: "POST",
      url: "/api/admin/config/import",
      headers: { cookie: prod.cookie },
      payload: {
        config: exported,
        sections: ["channels", "thresholds", "probes", "rules", "maintenances", "users"],
        connectionMap: { [dev.conn.id]: prod.conn.id },
        dryRun,
      },
    });

  it("l'aperçu à blanc annonce le résultat sans rien écrire", async () => {
    const res = await importInto(true);
    assert.equal(res.statusCode, 200, res.body);
    const report = res.json();
    assert.equal(report.dryRun, true);
    assert.equal(report.sections.rules.created, 1);
    assert.equal(report.sections.channels.created, 1);
    assert.equal(new WatchRuleRepo(prod.db).list(prod.conn.id).length, 0, "rien n'a été écrit");
    assert.equal(new ChannelRepo(prod.db, prod.key).list().length, 0);
  });

  it("importe DEV → PROD avec association des connexions et des canaux", async () => {
    const res = await importInto(false);
    assert.equal(res.statusCode, 200, res.body);
    const report = res.json();
    assert.equal(report.sections.rules.created, 1);

    const ch = new ChannelRepo(prod.db, prod.key).list();
    assert.equal(ch.length, 1);
    assert.equal(ch[0]!.enabled, false, "canal créé suspendu en attendant son URL");
    assert.equal(ch[0]!.hasUrl, false);
    assert.equal(ch[0]!.groupThreshold, 5);

    const rule = new WatchRuleRepo(prod.db).list(prod.conn.id)[0]!;
    assert.deepEqual(rule.channelIds, [ch[0]!.id], "règle rattachée au canal importé");

    const th = new ThresholdRepo(prod.db);
    assert.equal(th.get(prod.conn.id).dynamicBaseline, true);
    assert.equal(th.getForApi(prod.conn.id, "orders").degradedP95Ms, 4000);

    assert.equal(new SyntheticProbeRepo(prod.db, prod.key).list(prod.conn.id).length, 1);
    assert.ok(report.warnings.some((w: string) => /en-têtes à ressaisir \(Authorization\)/.test(w)));
    assert.equal(new MaintenanceRepo(prod.db).list(prod.conn.id).length, 1);

    const lea = prod.users.getByEmail("lea@exemple.fr")!;
    assert.equal(lea.role, "operator");
    assert.deepEqual(lea.allowedConnections, [prod.conn.id], "connexion autorisée ré-associée");
  });

  it("un second import met à jour sans créer de doublons", async () => {
    const report = (await importInto(false)).json();
    assert.equal(report.sections.rules.created, 0);
    assert.equal(report.sections.rules.updated, 1);
    assert.equal(report.sections.channels.updated, 1);
    assert.equal(new WatchRuleRepo(prod.db).list(prod.conn.id).length, 1);
    assert.equal(new ChannelRepo(prod.db, prod.key).list().length, 1);
    assert.equal(new MaintenanceRepo(prod.db).list(prod.conn.id).length, 1);
  });

  it("une connexion non associée est ignorée et signalée", async () => {
    const res = await prod.app.inject({
      method: "POST",
      url: "/api/admin/config/import",
      headers: { cookie: prod.cookie },
      payload: { config: exported, sections: ["rules"], connectionMap: { [dev.conn.id]: "" }, dryRun: true },
    });
    const report = res.json();
    assert.equal(report.sections.rules.skipped, 1);
    assert.match(report.warnings[0], /non associée/);
  });
});
