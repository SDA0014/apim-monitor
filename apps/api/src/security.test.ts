import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { buildApp } from "./app.js";
import { stripUrlSecrets } from "./configTransfer.js";
import { isDemoLoginImplicit } from "./config.js";
import { openDb } from "./db.js";
import { redactUrl } from "./logRedact.js";
import { createGuardedLookup, createPinnedFetch, isLoopbackIp, isPrivateIp } from "./netGuard.js";
import { UserRepo } from "./users.js";

const newUsers = () => new UserRepo(openDb(":memory:"));

describe("Rapprochement de compte SSO (e-mail non fiable)", () => {
  it("refuse de prendre le compte d'une autre identité Microsoft ayant la même adresse e-mail", () => {
    const users = newUsers();
    users.upsertMicrosoftUser({ externalId: "oid-alice", email: "alice@corp.fr", displayName: "Alice" });
    assert.throws(
      () => users.upsertMicrosoftUser({ externalId: "oid-mallory", email: "alice@corp.fr", displayName: "Mallory" }),
      /autre identité Microsoft/,
    );
    // L'identité d'origine continue de se connecter normalement.
    assert.equal(users.upsertMicrosoftUser({ externalId: "oid-alice", email: "alice@corp.fr", displayName: "Alice" }).email, "alice@corp.fr");
  });

  it("rattache à la première connexion un compte pré-enregistré non encore lié", () => {
    const users = newUsers();
    users.create({ email: "bob@corp.fr", displayName: "Bob", role: "operator", provider: "microsoft" });
    const u = users.upsertMicrosoftUser({ externalId: "oid-bob", email: "bob@corp.fr", displayName: "Bob" });
    assert.equal(u.externalId, "oid-bob");
    assert.equal(u.role, "operator");
  });

  it("ne rattache jamais un compte de démonstration à une identité Microsoft", () => {
    const users = newUsers();
    users.ensureDemoUsers();
    assert.throws(
      () => users.upsertMicrosoftUser({ externalId: "oid-x", email: "admin@apim-monitor.local", displayName: "X" }),
      /réservé à la démonstration/,
    );
  });
});

describe("Rôle administrateur issu du SSO", () => {
  const login = (users: UserRepo, isEntraAdmin: boolean) =>
    users.upsertMicrosoftUser({ externalId: "oid-carol", email: "carol@corp.fr", displayName: "Carol", isEntraAdmin });

  it("retire le rôle admin quand le compte sort du groupe Entra", () => {
    const users = newUsers();
    assert.equal(login(users, true).role, "admin");
    assert.equal(login(users, true).role, "admin");
    assert.equal(login(users, false).role, "viewer");
  });

  it("promeut un compte existant puis le rétrograde à la sortie du groupe", () => {
    const users = newUsers();
    assert.equal(login(users, false).role, "viewer");
    assert.equal(login(users, true).role, "admin");
    assert.equal(login(users, false).role, "viewer");
  });

  it("conserve un administrateur désigné à la main", () => {
    const users = newUsers();
    const created = users.create({ email: "dan@corp.fr", displayName: "Dan", role: "admin", provider: "microsoft" });
    users.upsertMicrosoftUser({ externalId: "oid-dan", email: "dan@corp.fr", displayName: "Dan", isEntraAdmin: false });
    assert.equal(users.get(created.id)!.role, "admin");
  });

  it("considère une modification manuelle du rôle comme la nouvelle référence", () => {
    const users = newUsers();
    users.create({ email: "root@corp.fr", displayName: "Root", role: "admin", provider: "microsoft" });
    const u = login(users, true);
    assert.equal(u.role, "admin");
    users.update(u.id, { role: "operator" });
    users.update(u.id, { role: "admin" }); // redevenu admin par décision manuelle
    assert.equal(login(users, false).role, "admin");
  });
});

describe("Appels sortants : adresses privées et DNS rebinding", () => {
  it("reconnaît les IPv6 qui embarquent une IPv4 interne", () => {
    assert.equal(isPrivateIp("64:ff9b::7f00:1"), true); // NAT64 → 127.0.0.1
    assert.equal(isPrivateIp("64:ff9b::a9fe:a9fe"), true); // NAT64 → 169.254.169.254
    assert.equal(isPrivateIp("::7f00:1"), true); // IPv4-compatible
    assert.equal(isPrivateIp("2002:7f00:1::"), true); // 6to4 → 127.0.0.1
    assert.equal(isPrivateIp("2001:0:4136:e378:8000:63bf:3fff:fdd2"), true); // Teredo
    assert.equal(isPrivateIp("::ffff:10.0.0.5"), true);
    assert.equal(isPrivateIp("fe80::1"), true);
    assert.equal(isPrivateIp("fd12:3456::1"), true);
  });

  it("laisse passer les adresses publiques", () => {
    assert.equal(isPrivateIp("93.184.216.34"), false);
    assert.equal(isPrivateIp("2606:4700:4700::1111"), false);
    assert.equal(isPrivateIp("64:ff9b::5db8:d822"), false); // NAT64 → 93.184.216.34
  });

  it("la résolution qui ouvre la connexion est celle qui est contrôlée", async () => {
    const run = (records: { address: string; family: number }[], all: boolean) =>
      new Promise<{ err: Error | null; res: unknown }>((resolve) =>
        createGuardedLookup(async () => records)("hote.exemple.com", { all }, (err, res) => resolve({ err, res })),
      );
    const pub = { address: "93.184.216.34", family: 4 };
    const priv = { address: "169.254.169.254", family: 4 };

    assert.match((await run([priv], false)).err!.message, /privée/);
    assert.match((await run([priv], true)).err!.message, /privée/);
    assert.match((await run([pub, priv], true)).err!.message, /privée/); // une seule adresse interne suffit à refuser
    const ok = await run([pub], false);
    assert.equal(ok.err, null);
    assert.equal(ok.res, "93.184.216.34");
  });

  it("le fetch sécurisé refuse HTTP, une IP privée littérale et un nom qui résout vers une IP interne", async () => {
    let lookups = 0;
    const f = createPinnedFetch(async () => (lookups++, [{ address: "10.0.0.7", family: 4 }]));
    await assert.rejects(() => f("http://exemple.com/"), /HTTPS requis/);
    await assert.rejects(() => f("https://127.0.0.1/"), /privée/);
    await assert.rejects(() => f("https://[::1]/"), /privée/);
    await assert.rejects(() => f("https://rebind.exemple.com/"), /privée/);
    assert.equal(lookups, 1);
  });

  it("reconnaît le bouclage", () => {
    assert.equal(isLoopbackIp("127.0.0.1"), true);
    assert.equal(isLoopbackIp("::1"), true);
    assert.equal(isLoopbackIp("::ffff:127.0.0.1"), true);
    assert.equal(isLoopbackIp("203.0.113.9"), false);
    assert.equal(isLoopbackIp(undefined), false);
  });
});

describe("Journaux sans identifiants", () => {
  it("masque le jeton de partage public et le code OAuth", () => {
    assert.equal(redactUrl("/api/public/status/AbC123_-xyz?x=1"), "/api/public/status/[masqué]?x=1");
    assert.equal(redactUrl("/public/status/AbC123"), "/public/status/[masqué]");
    assert.equal(
      redactUrl("/api/auth/microsoft/callback?code=SECRET&state=ST&session_state=S2"),
      "/api/auth/microsoft/callback?code=[masqué]&state=[masqué]&session_state=[masqué]",
    );
    assert.equal(redactUrl("/api/c/demo/overview?range=1h"), "/api/c/demo/overview?range=1h");
  });
});

describe("Export de configuration", () => {
  it("retire identifiants et paramètres de l'URL des sondes", () => {
    assert.equal(stripUrlSecrets("https://user:pw@api.exemple.com/health?token=SECRET#x"), "https://api.exemple.com/health");
    assert.equal(stripUrlSecrets("https://api.exemple.com/health"), "https://api.exemple.com/health");
  });
});

describe("Connexion démo sans mot de passe", { skip: !isDemoLoginImplicit }, () => {
  it("n'est utilisable que depuis la machine locale quand elle n'est active que par défaut", async () => {
    const dir = mkdtempSync(join(tmpdir(), "apim-demo-"));
    const app = await buildApp({ dataDir: dir, enableDemo: false });
    try {
      const body = { email: "admin@apim-monitor.local" };
      const remote = await app.inject({ method: "POST", url: "/api/auth/demo-login", payload: body, remoteAddress: "203.0.113.9" });
      assert.equal(remote.statusCode, 404);
      const remoteMe = await app.inject({ method: "GET", url: "/api/auth/me", remoteAddress: "203.0.113.9" });
      assert.equal(remoteMe.json().demoLoginEnabled, false);
      assert.equal(remoteMe.json().demoUsers, undefined);

      const local = await app.inject({ method: "POST", url: "/api/auth/demo-login", payload: body, remoteAddress: "127.0.0.1" });
      assert.equal(local.statusCode, 200);
      assert.equal(local.headers["cache-control"], "no-store");
    } finally {
      await app.close();
    }
  });
});
