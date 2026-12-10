import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const DEMO_CONNECTION_ID = "demo";

export type SqliteJournalMode = "WAL" | "DELETE" | "TRUNCATE";

// dataDir = ":memory:" pour les tests.
export function openDb(
  dataDir: string,
  journalMode: SqliteJournalMode = "WAL",
  opts: { enableDemo?: boolean } = {},
): DatabaseSync {
  if (dataDir !== ":memory:") mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(dataDir === ":memory:" ? ":memory:" : join(dataDir, "apim-monitor.db"));
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = ${journalMode};
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS connections (
      id                TEXT PRIMARY KEY,
      name              TEXT NOT NULL UNIQUE,
      kind              TEXT NOT NULL DEFAULT 'loganalytics' CHECK (kind IN ('mock', 'loganalytics')),
      workspace_id      TEXT,
      auth              TEXT NOT NULL DEFAULT 'host' CHECK (auth IN ('host', 'service_principal')),
      tenant_id         TEXT,
      client_id         TEXT,
      client_secret_enc TEXT,
      enabled           INTEGER NOT NULL DEFAULT 1,
      builtin           INTEGER NOT NULL DEFAULT 0,
      created_at        TEXT NOT NULL,
      updated_at        TEXT NOT NULL,
      last_test_at      TEXT,
      last_test_ok      INTEGER,
      last_test_message TEXT
    );

    -- Incidents détectés par la surveillance (un seul incident ouvert par API et par connexion).
    CREATE TABLE IF NOT EXISTS incidents (
      id            TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      api_id        TEXT NOT NULL,
      health        TEXT NOT NULL CHECK (health IN ('down', 'degraded')),
      reason        TEXT,
      started_at    TEXT NOT NULL,
      resolved_at   TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_incidents_conn ON incidents (connection_id, started_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_incidents_open ON incidents (connection_id, api_id) WHERE resolved_at IS NULL;

    -- Canaux de notification. L'URL du webhook est un secret (elle contient sa signature): chiffrée.
    CREATE TABLE IF NOT EXISTS channels (
      id                  TEXT PRIMARY KEY,
      name                TEXT NOT NULL UNIQUE,
      kind                TEXT NOT NULL CHECK (kind IN ('teams')),
      url_enc             TEXT NOT NULL,
      host                TEXT NOT NULL,
      min_severity        TEXT NOT NULL DEFAULT 'degraded' CHECK (min_severity IN ('degraded', 'down')),
      enabled             INTEGER NOT NULL DEFAULT 1,
      notify_changes      INTEGER NOT NULL DEFAULT 0,
      created_at          TEXT NOT NULL,
      updated_at          TEXT NOT NULL,
      last_status_at      TEXT,
      last_status_ok      INTEGER,
      last_status_message TEXT
    );

    -- Function Apps d'une connexion: leur Application Insights, et les API APIM qu'elles servent.
    CREATE TABLE IF NOT EXISTS function_apps (
      id                TEXT PRIMARY KEY,
      connection_id     TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      name              TEXT NOT NULL,
      resource_id       TEXT NOT NULL,
      api_ids           TEXT NOT NULL DEFAULT '[]',
      created_at        TEXT NOT NULL,
      updated_at        TEXT NOT NULL,
      last_test_at      TEXT,
      last_test_ok      INTEGER,
      last_test_message TEXT,
      UNIQUE (connection_id, name)
    );

    -- Changements déjà notifiés: évite de renvoyer le même déploiement après un redémarrage du serveur.
    CREATE TABLE IF NOT EXISTS changes_seen (
      connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      event_id      TEXT NOT NULL,
      seen_at       TEXT NOT NULL,
      PRIMARY KEY (connection_id, event_id)
    );

    -- Seuils de santé et objectifs SLO personnalisés par connexion.
    CREATE TABLE IF NOT EXISTS connection_thresholds (
      connection_id       TEXT PRIMARY KEY REFERENCES connections(id) ON DELETE CASCADE,
      down_error_rate     REAL NOT NULL,
      degraded_error_rate REAL NOT NULL,
      degraded_p95_ms     INTEGER NOT NULL,
      traffic_drop_ratio  REAL NOT NULL,
      slo_target          REAL NOT NULL,
      error_codes         TEXT NOT NULL DEFAULT '["5xx"]',
      ignored_codes       TEXT NOT NULL DEFAULT '[]',
      allowed_ips         TEXT NOT NULL DEFAULT '[]',
      updated_at          TEXT NOT NULL
    );

    -- Surcharges de seuils par API (prioritaires sur les seuils de la connexion).
    CREATE TABLE IF NOT EXISTS api_thresholds (
      connection_id       TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      api_id              TEXT NOT NULL,
      down_error_rate     REAL NOT NULL,
      degraded_error_rate REAL NOT NULL,
      degraded_p95_ms     INTEGER NOT NULL,
      traffic_drop_ratio  REAL NOT NULL,
      slo_target          REAL NOT NULL,
      error_codes         TEXT NOT NULL DEFAULT '["5xx"]',
      ignored_codes       TEXT NOT NULL DEFAULT '[]',
      allowed_ips         TEXT NOT NULL DEFAULT '[]',
      updated_at          TEXT NOT NULL,
      PRIMARY KEY (connection_id, api_id)
    );

    -- Règles d'événements personnalisées définies depuis l'administration.
    CREATE TABLE IF NOT EXISTS watch_rules (
      id             TEXT PRIMARY KEY,
      connection_id  TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      name           TEXT NOT NULL,
      family         TEXT NOT NULL CHECK (family IN ('apim', 'backend', 'activity')),
      metric         TEXT NOT NULL,
      target         TEXT,
      api_id         TEXT,
      threshold      REAL NOT NULL,
      window_range   TEXT NOT NULL DEFAULT '1h' CHECK (window_range IN ('1h', '6h', '24h', '7d')),
      severity       TEXT NOT NULL DEFAULT 'degraded' CHECK (severity IN ('info', 'degraded', 'down')),
      notify_teams   INTEGER NOT NULL DEFAULT 1,
      enabled        INTEGER NOT NULL DEFAULT 1,
      created_at     TEXT NOT NULL,
      updated_at     TEXT NOT NULL,
      last_eval_at   TEXT,
      last_triggered INTEGER,
      last_value     REAL,
      last_summary   TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_watch_rules_conn ON watch_rules (connection_id);

    -- Historique des déclenchements de règles personnalisées.
    CREATE TABLE IF NOT EXISTS rule_events (
      id            TEXT PRIMARY KEY,
      rule_id       TEXT NOT NULL REFERENCES watch_rules(id) ON DELETE CASCADE,
      connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      rule_name     TEXT NOT NULL,
      family        TEXT NOT NULL,
      severity      TEXT NOT NULL,
      summary       TEXT NOT NULL,
      value         REAL NOT NULL,
      triggered_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_rule_events_conn ON rule_events (connection_id, triggered_at DESC);

    -- Fenêtres de maintenance et mises en silence (snooze) par connexion ou par API.
    CREATE TABLE IF NOT EXISTS maintenances (
      id            TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      api_id        TEXT,
      reason        TEXT NOT NULL,
      starts_at     TEXT NOT NULL,
      ends_at       TEXT NOT NULL,
      created_at    TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_maintenances_conn ON maintenances (connection_id, ends_at DESC);

    -- Utilisateurs (SSO Microsoft Entra ID, en-tête Easy Auth ou comptes démo) et droits d'accès.
    CREATE TABLE IF NOT EXISTS users (
      id                  TEXT PRIMARY KEY,
      email               TEXT NOT NULL UNIQUE,
      display_name        TEXT NOT NULL,
      provider            TEXT NOT NULL CHECK (provider IN ('microsoft', 'entra_header', 'demo')),
      external_id         TEXT,
      role                TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('admin', 'operator', 'viewer')),
      allowed_connections TEXT NOT NULL DEFAULT '[]',
      active              INTEGER NOT NULL DEFAULT 1,
      last_login_at       TEXT,
      created_at          TEXT NOT NULL,
      updated_at          TEXT NOT NULL
    );

    -- Sessions HTTP (jeton haché SHA-256).
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);

    -- Configuration SSO Microsoft Entra ID & politique d'authentification (modifiable dans Admin).
    CREATE TABLE IF NOT EXISTS sso_settings (
      id                 TEXT PRIMARY KEY,
      enabled            INTEGER NOT NULL DEFAULT 0,
      tenant_id          TEXT,
      client_id          TEXT,
      client_secret_enc  TEXT,
      redirect_uri       TEXT,
      admin_group        TEXT,
      auth_required      INTEGER NOT NULL DEFAULT 1,
      demo_login_enabled INTEGER NOT NULL DEFAULT 1,
      updated_at         TEXT NOT NULL
    );

    -- Journal d'audit : connexions, tentatives échouées et actions d'administration.
    CREATE TABLE IF NOT EXISTS audit_logs (
      id          TEXT PRIMARY KEY,
      at          TEXT NOT NULL,
      actor_email TEXT,
      actor_name  TEXT NOT NULL,
      actor_role  TEXT NOT NULL,
      auth_mode   TEXT NOT NULL,
      ip          TEXT,
      category    TEXT NOT NULL,
      action      TEXT NOT NULL,
      target_type TEXT,
      target_id   TEXT,
      target_name TEXT,
      summary     TEXT NOT NULL,
      status      TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'error')),
      meta_json   TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_logs (at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_category ON audit_logs (category, at DESC);
  `);

  // Migration: workspace distinct pour le journal d'activité (connexions créées avant).
  const connCols = db.prepare("PRAGMA table_info(connections)").all() as unknown as { name: string }[];
  if (!connCols.some((c) => c.name === "activity_workspace_id")) {
    db.exec("ALTER TABLE connections ADD COLUMN activity_workspace_id TEXT");
  }

  // Migration: autoriser kind = 'mock' sur une base créée sans mode démo.
  const connSql = (
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'connections'").get() as unknown as { sql?: string } | undefined
  )?.sql;
  if (connSql && !connSql.includes("'mock'")) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      CREATE TABLE connections_new (
        id                    TEXT PRIMARY KEY,
        name                  TEXT NOT NULL UNIQUE,
        kind                  TEXT NOT NULL DEFAULT 'loganalytics' CHECK (kind IN ('mock', 'loganalytics')),
        workspace_id          TEXT,
        activity_workspace_id TEXT,
        auth                  TEXT NOT NULL DEFAULT 'host' CHECK (auth IN ('host', 'service_principal')),
        tenant_id             TEXT,
        client_id             TEXT,
        client_secret_enc     TEXT,
        enabled               INTEGER NOT NULL DEFAULT 1,
        builtin               INTEGER NOT NULL DEFAULT 0,
        created_at            TEXT NOT NULL,
        updated_at            TEXT NOT NULL,
        last_test_at          TEXT,
        last_test_ok          INTEGER,
        last_test_message     TEXT
      );
      INSERT INTO connections_new
        (id, name, kind, workspace_id, activity_workspace_id, auth, tenant_id, client_id, client_secret_enc, enabled, builtin, created_at, updated_at, last_test_at, last_test_ok, last_test_message)
      SELECT id, name, kind, workspace_id, activity_workspace_id, auth, tenant_id, client_id, client_secret_enc, enabled, builtin, created_at, updated_at, last_test_at, last_test_ok, last_test_message
      FROM connections;
      DROP TABLE connections;
      ALTER TABLE connections_new RENAME TO connections;
      PRAGMA foreign_keys = ON;
    `);
  }

  // Migration: base créée avant l'option "notifier les changements".
  const cols = db.prepare("PRAGMA table_info(channels)").all() as unknown as { name: string }[];
  if (!cols.some((c) => c.name === "notify_changes")) {
    db.exec("ALTER TABLE channels ADD COLUMN notify_changes INTEGER NOT NULL DEFAULT 0");
  }

  // Migration: élargir channels.kind ('teams','slack','webhook') et ajouter api_filter.
  const channelSql = (
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'channels'").get() as unknown as { sql?: string } | undefined
  )?.sql;
  if (channelSql && !channelSql.includes("'slack'")) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      CREATE TABLE channels_new (
        id                  TEXT PRIMARY KEY,
        name                TEXT NOT NULL UNIQUE,
        kind                TEXT NOT NULL CHECK (kind IN ('teams', 'slack', 'webhook')),
        url_enc             TEXT NOT NULL,
        host                TEXT NOT NULL,
        min_severity        TEXT NOT NULL DEFAULT 'degraded' CHECK (min_severity IN ('degraded', 'down')),
        enabled             INTEGER NOT NULL DEFAULT 1,
        notify_changes      INTEGER NOT NULL DEFAULT 0,
        api_filter          TEXT NOT NULL DEFAULT '[]',
        created_at          TEXT NOT NULL,
        updated_at          TEXT NOT NULL,
        last_status_at      TEXT,
        last_status_ok      INTEGER,
        last_status_message TEXT
      );
      INSERT INTO channels_new
        (id, name, kind, url_enc, host, min_severity, enabled, notify_changes, api_filter, created_at, updated_at, last_status_at, last_status_ok, last_status_message)
      SELECT id, name, kind, url_enc, host, min_severity, enabled, notify_changes, '[]', created_at, updated_at, last_status_at, last_status_ok, last_status_message
      FROM channels;
      DROP TABLE channels;
      ALTER TABLE channels_new RENAME TO channels;
      PRAGMA foreign_keys = ON;
    `);
  } else {
    const chCols = db.prepare("PRAGMA table_info(channels)").all() as unknown as { name: string }[];
    if (!chCols.some((c) => c.name === "api_filter")) {
      db.exec("ALTER TABLE channels ADD COLUMN api_filter TEXT NOT NULL DEFAULT '[]'");
    }
  }

  // Migration: codes HTTP d'erreur, ignorés et IP autorisées sur les seuils existants.
  for (const tbl of ["connection_thresholds", "api_thresholds"] as const) {
    const tCols = db.prepare(`PRAGMA table_info(${tbl})`).all() as unknown as { name: string }[];
    if (!tCols.some((c) => c.name === "error_codes")) {
      db.exec(`ALTER TABLE ${tbl} ADD COLUMN error_codes TEXT NOT NULL DEFAULT '["5xx"]'`);
    }
    if (!tCols.some((c) => c.name === "ignored_codes")) {
      db.exec(`ALTER TABLE ${tbl} ADD COLUMN ignored_codes TEXT NOT NULL DEFAULT '[]'`);
    }
    if (!tCols.some((c) => c.name === "allowed_ips")) {
      db.exec(`ALTER TABLE ${tbl} ADD COLUMN allowed_ips TEXT NOT NULL DEFAULT '[]'`);
    }
  }

  if (opts.enableDemo) {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT OR IGNORE INTO connections (id, name, kind, builtin, created_at, updated_at)
       VALUES (?, 'Démo (données fictives)', 'mock', 1, ?, ?)`,
    ).run(DEMO_CONNECTION_ID, now, now);

    const demoApp = db.prepare(
      `INSERT OR IGNORE INTO function_apps (id, connection_id, name, resource_id, api_ids, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const rid = (n: string) =>
      `/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-apim-demo/providers/microsoft.insights/components/${n}`;
    for (const [n, apis] of [
      ["func-orders-prd", ["orders-api", "inventory-api"]],
      ["func-payments-prd", ["payments-api"]],
      ["func-catalog-prd", ["catalog-api", "auth-api", "notifications-api"]],
    ] as const) {
      demoApp.run(`demo-${n}`, DEMO_CONNECTION_ID, n, rid(n), JSON.stringify(apis), now, now);
    }

    const demoRule = db.prepare(
      `INSERT OR IGNORE INTO watch_rules
        (id, connection_id, name, family, metric, target, api_id, threshold, window_range, severity, notify_teams, enabled, created_at, updated_at, last_eval_at, last_triggered, last_value, last_summary)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?, ?, ?)`,
    );
    for (const [id, name, family, metric, target, apiId, threshold, windowRange, severity, triggered, val, summary] of [
      ["demo-rule-1", "Pic d'erreurs 502 sur orders-api", "apim", "status_code", "502", "orders-api", 100, "1h", "down", 1, 1120, "1 120 réponses HTTP 502 (seuil > 100)"],
      ["demo-rule-2", "Exceptions SqlException backend", "backend", "exception_type", "SqlException", "orders-api", 50, "1h", "degraded", 1, 3210, "3 210 exceptions SqlException (seuil > 50)"],
      ["demo-rule-3", "Latence POST /v1/orders > 800 ms", "apim", "operation_latency", "POST /v1/orders", "orders-api", 800, "1h", "info", 1, 1846, "p95 = 1 846 ms (seuil > 800 ms)"],
      ["demo-rule-4", "Échec de slot swap", "activity", "failed_change", null, null, 1, "7d", "down", 1, 1, "1 changement en échec sur 7 j"],
    ] as const) {
      demoRule.run(id, DEMO_CONNECTION_ID, name, family, metric, target, apiId, threshold, windowRange, severity, now, now, now, triggered, val, summary);
    }

    const start = new Date(Date.now() - 30 * 60_000).toISOString();
    const end = new Date(Date.now() + 90 * 60_000).toISOString();
    db.prepare(
      `INSERT OR IGNORE INTO maintenances (id, connection_id, api_id, reason, starts_at, ends_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run("demo-maint-1", DEMO_CONNECTION_ID, "inventory-api", "Indexation base SQL inventaire", start, end, now);
  } else {
    // Nettoie d'éventuelles anciennes connexions de démo si la base démarre vierge.
    db.prepare("DELETE FROM connections WHERE builtin = 1 OR kind = 'mock'").run();
  }

  return db;
}