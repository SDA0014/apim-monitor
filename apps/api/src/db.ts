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
      id              TEXT PRIMARY KEY,
      connection_id   TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      api_id          TEXT NOT NULL,
      health          TEXT NOT NULL CHECK (health IN ('down', 'degraded')),
      reason          TEXT,
      started_at      TEXT NOT NULL,
      resolved_at     TEXT,
      acknowledged_at TEXT,
      acknowledged_by TEXT,
      resolved_by     TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_incidents_conn ON incidents (connection_id, started_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_incidents_open ON incidents (connection_id, api_id) WHERE resolved_at IS NULL;

    -- Notes d'investigation attachées aux incidents (injectées dans le post-mortem).
    CREATE TABLE IF NOT EXISTS incident_notes (
      id          TEXT PRIMARY KEY,
      incident_id TEXT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
      author      TEXT NOT NULL,
      content     TEXT NOT NULL,
      created_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_incident_notes_inc ON incident_notes (incident_id, created_at ASC);

    -- Sondes synthétiques HTTP (health checks actifs).
    CREATE TABLE IF NOT EXISTS synthetic_probes (
      id               TEXT PRIMARY KEY,
      connection_id    TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      api_id           TEXT NOT NULL,
      name             TEXT NOT NULL,
      url              TEXT NOT NULL,
      method           TEXT NOT NULL DEFAULT 'GET' CHECK (method IN ('GET', 'HEAD', 'POST')),
      headers_enc      TEXT,
      expected_status  INTEGER NOT NULL DEFAULT 200,
      max_latency_ms   INTEGER NOT NULL DEFAULT 3000,
      interval_seconds INTEGER NOT NULL DEFAULT 60,
      timeout_ms       INTEGER NOT NULL DEFAULT 5000,
      enabled          INTEGER NOT NULL DEFAULT 1,
      last_checked_at  TEXT,
      last_ok          INTEGER,
      last_status      INTEGER,
      last_latency_ms  INTEGER,
      last_error       TEXT,
      created_at       TEXT NOT NULL,
      updated_at       TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_synthetic_probes_conn ON synthetic_probes (connection_id, enabled);

    -- Historique des exécutions de sondes synthétiques.
    CREATE TABLE IF NOT EXISTS probe_results (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      probe_id    TEXT NOT NULL REFERENCES synthetic_probes(id) ON DELETE CASCADE,
      checked_at  TEXT NOT NULL,
      ok          INTEGER NOT NULL,
      status_code INTEGER,
      latency_ms  INTEGER NOT NULL,
      error       TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_probe_results_probe ON probe_results (probe_id, checked_at DESC);

    -- Agrégats journaliers pour l'historique 30j / 90j et le calcul du budget d'erreur SLO.
    CREATE TABLE IF NOT EXISTS daily_rollups (
      connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      api_id        TEXT NOT NULL,
      day           TEXT NOT NULL,
      requests      INTEGER NOT NULL DEFAULT 0,
      errors_5xx    INTEGER NOT NULL DEFAULT 0,
      errors_4xx    INTEGER NOT NULL DEFAULT 0,
      p95_ms        REAL NOT NULL DEFAULT 0,
      worst_health  TEXT NOT NULL DEFAULT 'ok',
      updated_at    TEXT NOT NULL,
      PRIMARY KEY (connection_id, api_id, day)
    );
    CREATE INDEX IF NOT EXISTS idx_daily_rollups_conn_day ON daily_rollups (connection_id, day DESC);

    -- Jetons de partage public (lecture seule) de la page de statut (hashés SHA-256).
    CREATE TABLE IF NOT EXISTS status_share_tokens (
      id            TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      label         TEXT NOT NULL,
      token_hash    TEXT NOT NULL UNIQUE,
      created_by    TEXT NOT NULL,
      expires_at    TEXT,
      created_at    TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_status_share_tokens_conn ON status_share_tokens (connection_id, created_at DESC);

    -- Canaux de notification. Les URL de webhook et identifiants (SMTP, PagerDuty, Freshservice, HMAC) sont chiffrés.
    CREATE TABLE IF NOT EXISTS channels (
      id                  TEXT PRIMARY KEY,
      name                TEXT NOT NULL UNIQUE,
      kind                TEXT NOT NULL CHECK (kind IN ('teams', 'slack', 'discord', 'pagerduty', 'freshservice', 'email', 'webhook')),
      url_enc             TEXT,
      config_json         TEXT NOT NULL DEFAULT '{}',
      secret_enc          TEXT,
      schedule_json       TEXT,
      host                TEXT NOT NULL,
      min_severity        TEXT NOT NULL DEFAULT 'degraded' CHECK (min_severity IN ('degraded', 'down')),
      enabled             INTEGER NOT NULL DEFAULT 1,
      notify_incidents    INTEGER NOT NULL DEFAULT 1,
      notify_recovery     INTEGER NOT NULL DEFAULT 1,
      notify_changes      INTEGER NOT NULL DEFAULT 0,
      connection_filter   TEXT NOT NULL DEFAULT '[]',
      api_filter          TEXT NOT NULL DEFAULT '[]',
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
      connection_id           TEXT PRIMARY KEY REFERENCES connections(id) ON DELETE CASCADE,
      down_error_rate         REAL NOT NULL,
      degraded_error_rate     REAL NOT NULL,
      degraded_p95_ms         INTEGER NOT NULL,
      traffic_drop_ratio      REAL NOT NULL,
      slo_target              REAL NOT NULL,
      error_codes             TEXT NOT NULL DEFAULT '["5xx"]',
      ignored_codes           TEXT NOT NULL DEFAULT '[]',
      allowed_ips             TEXT NOT NULL DEFAULT '[]',
      enable_errors           INTEGER NOT NULL DEFAULT 1,
      enable_latency          INTEGER NOT NULL DEFAULT 1,
      enable_traffic_drop     INTEGER NOT NULL DEFAULT 1,
      enable_silence          INTEGER NOT NULL DEFAULT 1,
      enable_operation_errors INTEGER NOT NULL DEFAULT 1,
      confirm_checks          INTEGER,
      resolve_checks          INTEGER,
      runbook_url             TEXT,
      custom_message          TEXT,
      updated_at              TEXT NOT NULL
    );

    -- Surcharges de seuils par API (prioritaires sur les seuils de la connexion).
    CREATE TABLE IF NOT EXISTS api_thresholds (
      connection_id           TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      api_id                  TEXT NOT NULL,
      down_error_rate         REAL NOT NULL,
      degraded_error_rate     REAL NOT NULL,
      degraded_p95_ms         INTEGER NOT NULL,
      traffic_drop_ratio      REAL NOT NULL,
      slo_target              REAL NOT NULL,
      error_codes             TEXT NOT NULL DEFAULT '["5xx"]',
      ignored_codes           TEXT NOT NULL DEFAULT '[]',
      allowed_ips             TEXT NOT NULL DEFAULT '[]',
      enable_errors           INTEGER NOT NULL DEFAULT 1,
      enable_latency          INTEGER NOT NULL DEFAULT 1,
      enable_traffic_drop     INTEGER NOT NULL DEFAULT 1,
      enable_silence          INTEGER NOT NULL DEFAULT 1,
      enable_operation_errors INTEGER NOT NULL DEFAULT 1,
      confirm_checks          INTEGER,
      resolve_checks          INTEGER,
      runbook_url             TEXT,
      custom_message          TEXT,
      updated_at              TEXT NOT NULL,
      PRIMARY KEY (connection_id, api_id)
    );

    -- Règles d'événements personnalisées définies depuis l'administration.
    CREATE TABLE IF NOT EXISTS watch_rules (
      id                TEXT PRIMARY KEY,
      connection_id     TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      name              TEXT NOT NULL,
      family            TEXT NOT NULL CHECK (family IN ('apim', 'backend', 'activity')),
      metric            TEXT NOT NULL,
      target            TEXT,
      api_id            TEXT,
      operator          TEXT NOT NULL DEFAULT 'gte' CHECK (operator IN ('gte', 'gt', 'lte', 'lt')),
      threshold         REAL NOT NULL,
      window_range      TEXT NOT NULL DEFAULT '1h' CHECK (window_range IN ('5m', '15m', '1h', '6h', '24h', '7d')),
      severity          TEXT NOT NULL DEFAULT 'degraded' CHECK (severity IN ('info', 'degraded', 'down')),
      notify_teams      INTEGER NOT NULL DEFAULT 1,
      channel_ids       TEXT NOT NULL DEFAULT '[]',
      confirm_checks    INTEGER NOT NULL DEFAULT 1,
      cooldown_minutes  INTEGER NOT NULL DEFAULT 0,
      last_triggered_at TEXT,
      schedule_json     TEXT,
      runbook_url       TEXT,
      custom_message    TEXT,
      enabled           INTEGER NOT NULL DEFAULT 1,
      created_at        TEXT NOT NULL,
      updated_at        TEXT NOT NULL,
      last_eval_at      TEXT,
      last_triggered    INTEGER,
      last_value        REAL,
      last_summary      TEXT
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

    -- Historique des notifications envoyées par canal (succès et erreurs, sans secrets).
    CREATE TABLE IF NOT EXISTS notification_logs (
      id            TEXT PRIMARY KEY,
      channel_id    TEXT REFERENCES channels(id) ON DELETE SET NULL,
      channel_name  TEXT NOT NULL,
      channel_kind  TEXT NOT NULL,
      event_type    TEXT NOT NULL,
      connection_id TEXT,
      api_id        TEXT,
      severity      TEXT,
      summary       TEXT NOT NULL,
      ok            INTEGER NOT NULL,
      error_message TEXT,
      sent_at       TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_notif_logs_at ON notification_logs (sent_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notif_logs_channel ON notification_logs (channel_id, sent_at DESC);

    -- Références externes (ex: ID de ticket Freshservice) pour mise à jour / auto-résolution.
    CREATE TABLE IF NOT EXISTS channel_external_refs (
      channel_id  TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      dedup_key   TEXT NOT NULL,
      external_id TEXT NOT NULL,
      updated_at  TEXT NOT NULL,
      PRIMARY KEY (channel_id, dedup_key)
    );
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

  // Migration: élargir channels.kind ('teams','slack','discord','pagerduty','freshservice','email','webhook')
  // et ajouter schedule_json.
  const channelSql = (
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'channels'").get() as unknown as { sql?: string } | undefined
  )?.sql;
  if (channelSql && !channelSql.includes("'freshservice'")) {
    const chCols = new Set((db.prepare("PRAGMA table_info(channels)").all() as unknown as { name: string }[]).map((c) => c.name));
    const colOr = (col: string, fallback: string) => (chCols.has(col) ? col : fallback);
    db.exec(`
      PRAGMA foreign_keys = OFF;
      CREATE TABLE channels_new (
        id                  TEXT PRIMARY KEY,
        name                TEXT NOT NULL UNIQUE,
        kind                TEXT NOT NULL CHECK (kind IN ('teams', 'slack', 'discord', 'pagerduty', 'freshservice', 'email', 'webhook')),
        url_enc             TEXT,
        config_json         TEXT NOT NULL DEFAULT '{}',
        secret_enc          TEXT,
        schedule_json       TEXT,
        host                TEXT NOT NULL,
        min_severity        TEXT NOT NULL DEFAULT 'degraded' CHECK (min_severity IN ('degraded', 'down')),
        enabled             INTEGER NOT NULL DEFAULT 1,
        notify_incidents    INTEGER NOT NULL DEFAULT 1,
        notify_recovery     INTEGER NOT NULL DEFAULT 1,
        notify_changes      INTEGER NOT NULL DEFAULT 0,
        connection_filter   TEXT NOT NULL DEFAULT '[]',
        api_filter          TEXT NOT NULL DEFAULT '[]',
        created_at          TEXT NOT NULL,
        updated_at          TEXT NOT NULL,
        last_status_at      TEXT,
        last_status_ok      INTEGER,
        last_status_message TEXT
      );
      INSERT INTO channels_new
        (id, name, kind, url_enc, config_json, secret_enc, schedule_json, host, min_severity, enabled, notify_incidents, notify_recovery, notify_changes, connection_filter, api_filter, created_at, updated_at, last_status_at, last_status_ok, last_status_message)
      SELECT id, name, kind, url_enc, ${colOr("config_json", "'{}'")}, ${colOr("secret_enc", "NULL")}, ${colOr("schedule_json", "NULL")}, host, min_severity, enabled, ${colOr("notify_incidents", "1")}, ${colOr("notify_recovery", "1")}, notify_changes, ${colOr("connection_filter", "'[]'")}, ${colOr("api_filter", "'[]'")}, created_at, updated_at, last_status_at, last_status_ok, last_status_message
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
    if (!chCols.some((c) => c.name === "connection_filter")) {
      db.exec("ALTER TABLE channels ADD COLUMN connection_filter TEXT NOT NULL DEFAULT '[]'");
    }
    if (!chCols.some((c) => c.name === "schedule_json")) {
      db.exec("ALTER TABLE channels ADD COLUMN schedule_json TEXT");
    }
  }

  // Migration: regroupement des alertes simultanées (seuil d'API, 0 = désactivé).
  const groupCols = db.prepare("PRAGMA table_info(channels)").all() as unknown as { name: string }[];
  if (!groupCols.some((c) => c.name === "group_threshold")) {
    db.exec("ALTER TABLE channels ADD COLUMN group_threshold INTEGER NOT NULL DEFAULT 3");
  }

  // Migration: élargir watch_rules (fenêtres 5m/15m, operator, confirm_checks, cooldown_minutes, plage horaire, runbook).
  const watchRulesSql = (
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'watch_rules'").get() as unknown as { sql?: string } | undefined
  )?.sql;
  if (watchRulesSql && !watchRulesSql.includes("'5m'")) {
    const rCols = new Set((db.prepare("PRAGMA table_info(watch_rules)").all() as unknown as { name: string }[]).map((c) => c.name));
    const colOr = (col: string, fallback: string) => (rCols.has(col) ? col : fallback);
    db.exec(`
      PRAGMA foreign_keys = OFF;
      CREATE TABLE watch_rules_new (
        id                TEXT PRIMARY KEY,
        connection_id     TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
        name              TEXT NOT NULL,
        family            TEXT NOT NULL CHECK (family IN ('apim', 'backend', 'activity')),
        metric            TEXT NOT NULL,
        target            TEXT,
        api_id            TEXT,
        operator          TEXT NOT NULL DEFAULT 'gte' CHECK (operator IN ('gte', 'gt', 'lte', 'lt')),
        threshold         REAL NOT NULL,
        window_range      TEXT NOT NULL DEFAULT '1h' CHECK (window_range IN ('5m', '15m', '1h', '6h', '24h', '7d')),
        severity          TEXT NOT NULL DEFAULT 'degraded' CHECK (severity IN ('info', 'degraded', 'down')),
        notify_teams      INTEGER NOT NULL DEFAULT 1,
        channel_ids       TEXT NOT NULL DEFAULT '[]',
        confirm_checks    INTEGER NOT NULL DEFAULT 1,
        cooldown_minutes  INTEGER NOT NULL DEFAULT 0,
        last_triggered_at TEXT,
        schedule_json     TEXT,
        runbook_url       TEXT,
        custom_message    TEXT,
        enabled           INTEGER NOT NULL DEFAULT 1,
        created_at        TEXT NOT NULL,
        updated_at        TEXT NOT NULL,
        last_eval_at      TEXT,
        last_triggered    INTEGER,
        last_value        REAL,
        last_summary      TEXT
      );
      INSERT INTO watch_rules_new
        (id, connection_id, name, family, metric, target, api_id, operator, threshold, window_range, severity, notify_teams, channel_ids, confirm_checks, cooldown_minutes, last_triggered_at, schedule_json, runbook_url, custom_message, enabled, created_at, updated_at, last_eval_at, last_triggered, last_value, last_summary)
      SELECT id, connection_id, name, family, metric, target, api_id, ${colOr("operator", "'gte'")}, threshold, window_range, severity, notify_teams, ${colOr("channel_ids", "'[]'")}, ${colOr("confirm_checks", "1")}, ${colOr("cooldown_minutes", "0")}, ${colOr("last_triggered_at", "NULL")}, ${colOr("schedule_json", "NULL")}, ${colOr("runbook_url", "NULL")}, ${colOr("custom_message", "NULL")}, enabled, created_at, updated_at, last_eval_at, last_triggered, last_value, last_summary
      FROM watch_rules;
      DROP TABLE watch_rules;
      ALTER TABLE watch_rules_new RENAME TO watch_rules;
      CREATE INDEX IF NOT EXISTS idx_watch_rules_conn ON watch_rules (connection_id);
      PRAGMA foreign_keys = ON;
    `);
  } else {
    const ruleCols = db.prepare("PRAGMA table_info(watch_rules)").all() as unknown as { name: string }[];
    if (!ruleCols.some((c) => c.name === "channel_ids")) {
      db.exec("ALTER TABLE watch_rules ADD COLUMN channel_ids TEXT NOT NULL DEFAULT '[]'");
    }
  }

  // Migration: codes HTTP, IP autorisées, critères activables, confirm/resolve et runbook sur les seuils existants.
  for (const tbl of ["connection_thresholds", "api_thresholds"] as const) {
    const tCols = new Set((db.prepare(`PRAGMA table_info(${tbl})`).all() as unknown as { name: string }[]).map((c) => c.name));
    if (!tCols.has("error_codes")) db.exec(`ALTER TABLE ${tbl} ADD COLUMN error_codes TEXT NOT NULL DEFAULT '["5xx"]'`);
    if (!tCols.has("ignored_codes")) db.exec(`ALTER TABLE ${tbl} ADD COLUMN ignored_codes TEXT NOT NULL DEFAULT '[]'`);
    if (!tCols.has("allowed_ips")) db.exec(`ALTER TABLE ${tbl} ADD COLUMN allowed_ips TEXT NOT NULL DEFAULT '[]'`);
    if (!tCols.has("enable_errors")) db.exec(`ALTER TABLE ${tbl} ADD COLUMN enable_errors INTEGER NOT NULL DEFAULT 1`);
    if (!tCols.has("enable_latency")) db.exec(`ALTER TABLE ${tbl} ADD COLUMN enable_latency INTEGER NOT NULL DEFAULT 1`);
    if (!tCols.has("enable_traffic_drop")) db.exec(`ALTER TABLE ${tbl} ADD COLUMN enable_traffic_drop INTEGER NOT NULL DEFAULT 1`);
    if (!tCols.has("enable_silence")) db.exec(`ALTER TABLE ${tbl} ADD COLUMN enable_silence INTEGER NOT NULL DEFAULT 1`);
    if (!tCols.has("enable_operation_errors")) db.exec(`ALTER TABLE ${tbl} ADD COLUMN enable_operation_errors INTEGER NOT NULL DEFAULT 1`);
    if (!tCols.has("confirm_checks")) db.exec(`ALTER TABLE ${tbl} ADD COLUMN confirm_checks INTEGER`);
    if (!tCols.has("resolve_checks")) db.exec(`ALTER TABLE ${tbl} ADD COLUMN resolve_checks INTEGER`);
    if (!tCols.has("runbook_url")) db.exec(`ALTER TABLE ${tbl} ADD COLUMN runbook_url TEXT`);
    if (!tCols.has("custom_message")) db.exec(`ALTER TABLE ${tbl} ADD COLUMN custom_message TEXT`);
    // Seuils dynamiques (comparaison à la référence habituelle de l'API).
    if (!tCols.has("dynamic_baseline")) db.exec(`ALTER TABLE ${tbl} ADD COLUMN dynamic_baseline INTEGER NOT NULL DEFAULT 0`);
    if (!tCols.has("dynamic_factor")) db.exec(`ALTER TABLE ${tbl} ADD COLUMN dynamic_factor REAL NOT NULL DEFAULT 3`);
    if (!tCols.has("dynamic_min_p95_ms")) db.exec(`ALTER TABLE ${tbl} ADD COLUMN dynamic_min_p95_ms INTEGER NOT NULL DEFAULT 300`);
  }

  // Migration: prise en charge / acquittement et résolution manuelle sur les incidents existants.
  const incCols = new Set((db.prepare("PRAGMA table_info(incidents)").all() as unknown as { name: string }[]).map((c) => c.name));
  if (!incCols.has("acknowledged_at")) db.exec("ALTER TABLE incidents ADD COLUMN acknowledged_at TEXT");
  if (!incCols.has("acknowledged_by")) db.exec("ALTER TABLE incidents ADD COLUMN acknowledged_by TEXT");
  if (!incCols.has("resolved_by")) db.exec("ALTER TABLE incidents ADD COLUMN resolved_by TEXT");

  // Migration: origine SSO du rôle administrateur (permet de le retirer quand le compte quitte le groupe Entra).
  const userCols = new Set((db.prepare("PRAGMA table_info(users)").all() as unknown as { name: string }[]).map((c) => c.name));
  if (!userCols.has("admin_from_sso")) db.exec("ALTER TABLE users ADD COLUMN admin_from_sso INTEGER NOT NULL DEFAULT 0");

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