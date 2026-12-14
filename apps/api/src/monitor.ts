import type { ChangeSeenRepo } from "./changeStore.js";
import { annotateChanges, concernsApi } from "./changes.js";
import type { FunctionAppRepo } from "./functionApps.js";
import type { ConnectionDto, ConnectionRepo } from "./connections.js";
import type { IncidentHealth, IncidentRepo } from "./incidents.js";
import { CONNECTION_SCOPE } from "./incidents.js";
import type { MaintenanceRepo } from "./maintenances.js";
import type { NotifyEvent, Notifier } from "./notify.js";
import { runSyntheticProbe, type SyntheticProbeRepo } from "./probes.js";
import type { RollupRepo } from "./rollups.js";
import { evaluateRule } from "./ruleEngine.js";
import type { WatchRuleRepo } from "./rules.js";
import { isWithinSchedule } from "./schedule.js";
import type { ThresholdRepo } from "./thresholds.js";
import type { ChangeEvent, Health, HealthReason, MetricsService, RuleWindow } from "./types.js";

export type MonitorConfig = {
  confirmChecks: number; // vérifications consécutives "mauvaises" avant d'ouvrir un incident
  resolveChecks: number; // vérifications consécutives "ok" avant de le clore
  sourceFailureChecks: number; // échecs consécutifs d'accès à la source avant d'alerter
  includeMock: boolean; // surveiller aussi la connexion de démo (essais de notification en dev)
  changesCheckMs: number; // période de recherche de nouveaux changements à notifier
};

export type Track = { bad: number; ok: number };
export type Observation = { health: Health; reason: HealthReason | "source_unreachable" | "probe_failed" | null };
export type Decision =
  | { kind: "none" }
  | { kind: "open"; health: IncidentHealth; reason: string | null }
  | { kind: "escalate"; health: IncidentHealth; reason: string | null }
  | { kind: "resolve" };

const FAST_WINDOWS = new Set<RuleWindow>(["5m", "15m"]);

// Logique de décision pure (testée sans base ni réseau). L'anti-bruit évite qu'un pic d'une minute
// réveille quelqu'un, et qu'un incident se ferme puis se rouvre à chaque oscillation.
export function decide(
  track: Track,
  open: { health: IncidentHealth } | undefined,
  obs: Observation,
  cfg: Pick<MonitorConfig, "confirmChecks" | "resolveChecks">,
): { track: Track; decision: Decision } {
  if (obs.health === "down" || obs.health === "degraded") {
    const next = { bad: track.bad + 1, ok: 0 };
    if (!open) {
      return next.bad >= cfg.confirmChecks
        ? { track: next, decision: { kind: "open", health: obs.health, reason: obs.reason } }
        : { track: next, decision: { kind: "none" } };
    }
    // On n'alerte à nouveau que pour une aggravation, jamais pour une amélioration ou un va-et-vient.
    if (open.health === "degraded" && obs.health === "down") {
      return { track: next, decision: { kind: "escalate", health: "down", reason: obs.reason } };
    }
    return { track: next, decision: { kind: "none" } };
  }

  if (obs.health === "ok") {
    const next = { bad: 0, ok: track.ok + 1 };
    return open && next.ok >= cfg.resolveChecks
      ? { track: next, decision: { kind: "resolve" } }
      : { track: next, decision: { kind: "none" } };
  }

  // "unknown" (pas de trafic, pas de référence): aucune information, on ne change rien.
  return { track, decision: { kind: "none" } };
}

type Logger = { info: (o: object, m: string) => void; warn: (o: object, m: string) => void; error: (o: object, m: string) => void };

export type MonitorDeps = {
  repo: ConnectionRepo;
  incidents: IncidentRepo;
  registry: { get(id: string): MetricsService | undefined };
  notifier: Notifier;
  changesSeen: ChangeSeenRepo;
  functionApps: FunctionAppRepo;
  thresholds?: ThresholdRepo;
  rules?: WatchRuleRepo;
  maintenances?: MaintenanceRepo;
  probes?: SyntheticProbeRepo;
  rollups?: RollupRepo;
  probeFetchImpl?: typeof fetch;
  cfg: MonitorConfig;
  log: Logger;
};

export class Monitor {
  private tracks = new Map<string, Track>();
  private sourceFailures = new Map<string, number>();
  private ruleTracks = new Map<string, number>();
  private ruleAlerted = new Map<string, boolean>();
  private timer?: NodeJS.Timeout;
  private running = false;
  private lastChangesCheck = 0;
  private lastRollupSync = 0;
  private baselined = new Set<string>();
  // Changements récents par connexion, mis en cache le temps d'un passage (une requête au lieu d'une par API).
  private changesCache = new Map<string, { at: number; events: Promise<ChangeEvent[]> }>();

  constructor(private deps: MonitorDeps) {}

  start(intervalMs: number) {
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref(); // ne retient pas le process à l'arrêt
    void this.tick();
  }

  stop() {
    clearInterval(this.timer);
  }

  // Un passage complet. Ne lève jamais: la surveillance doit survivre à toute erreur.
  async tick() {
    if (this.running) return; // le passage précédent n'est pas fini (source lente): on saute
    this.running = true;
    try {
      const { repo, incidents, cfg } = this.deps;
      const monitored = repo.list().filter((c) => c.enabled && (cfg.includeMock || c.kind !== "mock"));
      const ids = new Set(monitored.map((c) => c.id));

      // Incident ouvert sur une connexion désactivée ou ne relevant plus de la surveillance: on le clôt
      // sans notifier, sinon il resterait "ouvert" indéfiniment.
      for (const inc of incidents.listOpen()) if (!ids.has(inc.connectionId)) incidents.resolve(inc.id);

      await Promise.all(monitored.map((c) => this.checkProbes(c)));
      await Promise.all(monitored.map((c) => this.checkConnection(c)));
      await Promise.all(monitored.map((c) => this.checkRules(c, "fast")));

      if (Date.now() - this.lastChangesCheck >= cfg.changesCheckMs) {
        this.lastChangesCheck = Date.now();
        await Promise.all(monitored.map((c) => this.checkChanges(c)));
        await Promise.all(monitored.map((c) => this.checkRules(c, "slow")));
      }

      if (this.deps.rollups && Date.now() - this.lastRollupSync >= 3_600_000) {
        this.lastRollupSync = Date.now();
        await Promise.all(monitored.map((c) => this.syncRollups(c)));
        this.deps.rollups.pruneOlderThan(120);
      }
    } catch (e) {
      this.deps.log.error({ err: e }, "Erreur inattendue de la surveillance");
    } finally {
      this.running = false;
    }
  }

  private async checkProbes(conn: ConnectionDto) {
    if (!this.deps.probes) return;
    const due = this.deps.probes.listDue().filter((p) => p.connectionId === conn.id);
    if (!due.length) return;
    for (const probe of due) {
      try {
        const headers = this.deps.probes.getDecryptedHeaders(probe.id);
        const result = await runSyntheticProbe(probe, headers, {
          fetchImpl: this.deps.probeFetchImpl,
        });
        this.deps.probes.recordResult(probe.id, result);
      } catch (e) {
        this.deps.log.warn({ connectionId: conn.id, probeId: probe.id, err: e }, "Exécution sonde synthétique en échec");
      }
    }
  }

  private async syncRollups(conn: ConnectionDto) {
    if (!this.deps.rollups) return;
    const svc = this.deps.registry.get(conn.id);
    if (!svc) return;
    try {
      const apis = await svc.overview("24h");
      const today = new Date().toISOString().slice(0, 10);
      for (const api of apis) {
        this.deps.rollups.upsertDay(conn.id, api.apiId, today, {
          requests: api.requests,
          errors5xx: api.errors,
          errors4xx: api.errors4xx,
          p95Ms: api.p95Ms,
          worstHealth: api.health,
        });
      }
    } catch (e) {
      this.deps.log.warn({ connectionId: conn.id, err: e }, "Synchronisation des agrégats journaliers en échec");
    }
  }

  private async checkConnection(conn: ConnectionDto) {
    let overview;
    try {
      const svc = this.deps.registry.get(conn.id);
      if (!svc) throw new Error("connexion indisponible");
      overview = await svc.overview("1h");
    } catch (e) {
      await this.onSourceFailure(conn, e);
      return;
    }
    this.sourceFailures.delete(conn.id);
    // Les événements du passage sont collectés puis envoyés ensemble : un canal peut ainsi regrouper
    // les API touchées en même temps (anti-tempête) au lieu d'un message par API.
    const batch: NotifyEvent[] = [];
    await this.observe(conn, CONNECTION_SCOPE, { health: "ok", reason: null }, undefined, batch);

    const connProbes = this.deps.probes?.list(conn.id).filter((p) => p.enabled) ?? [];
    const probeByApi = new Map<string, { anyFail: boolean; anyPass: boolean }>();
    for (const p of connProbes) {
      if (p.lastOk === null) continue;
      const entry = probeByApi.get(p.apiId) ?? { anyFail: false, anyPass: false };
      if (p.lastOk) entry.anyPass = true;
      else entry.anyFail = true;
      probeByApi.set(p.apiId, entry);
    }

    const observedApis = new Set<string>();
    for (const api of overview) {
      observedApis.add(api.apiId);
      const pState = probeByApi.get(api.apiId);
      if ((api.health === "ok" || api.health === "unknown") && pState?.anyFail) {
        await this.observe(conn, api.apiId, { health: "down", reason: "probe_failed" }, undefined, batch);
      } else {
        await this.observe(conn, api.apiId, { health: api.health, reason: api.healthReason }, undefined, batch);
      }
    }

    for (const [apiId, pState] of probeByApi) {
      if (observedApis.has(apiId)) continue;
      if (pState.anyFail) {
        await this.observe(conn, apiId, { health: "down", reason: "probe_failed" }, undefined, batch);
      } else if (pState.anyPass) {
        await this.observe(conn, apiId, { health: "ok", reason: null }, undefined, batch);
      }
    }

    await this.notifyBatch(batch);
  }

  // Si la surveillance n'arrive plus à lire la source, elle est aveugle: c'est un incident en soi
  // (identifiants expirés, droits retirés...), sinon l'absence d'alerte serait trompeuse.
  private async onSourceFailure(conn: ConnectionDto, e: unknown) {
    const n = (this.sourceFailures.get(conn.id) ?? 0) + 1;
    this.sourceFailures.set(conn.id, n);
    this.deps.log.warn({ connectionId: conn.id, failures: n, err: e instanceof Error ? (e.cause ?? e) : e }, "Surveillance: source injoignable");
    if (n >= this.deps.cfg.sourceFailureChecks) {
      // Le seuil d'échecs consécutifs fait déjà office de confirmation.
      await this.observe(conn, CONNECTION_SCOPE, { health: "down", reason: "source_unreachable" }, 1);
    }
  }

  // `sink` : si fourni, l'événement est ajouté au lot du passage au lieu d'être envoyé tout de suite.
  private async observe(conn: ConnectionDto, apiId: string, obs: Observation, confirmChecksOverride?: number, sink?: NotifyEvent[]) {
    const emit = (ev: NotifyEvent) => (sink ? (sink.push(ev), Promise.resolve()) : this.notify(ev));
    const { incidents, maintenances, thresholds } = this.deps;
    const inMaintenance = apiId !== CONNECTION_SCOPE && Boolean(maintenances?.activeFor(conn.id, apiId));
    const th = apiId !== CONNECTION_SCOPE ? thresholds?.getForApi(conn.id, apiId) : undefined;
    const cfg = {
      confirmChecks: confirmChecksOverride ?? th?.confirmChecks ?? this.deps.cfg.confirmChecks,
      resolveChecks: th?.resolveChecks ?? this.deps.cfg.resolveChecks,
    };
    const key = `${conn.id}|${apiId}`;
    const open = incidents.findOpen(conn.id, apiId);
    const { track, decision } = decide(this.tracks.get(key) ?? { bad: 0, ok: 0 }, open, obs, cfg);
    this.tracks.set(key, track);

    const base = {
      connectionId: conn.id,
      connectionName: conn.name,
      apiId,
      runbookUrl: th?.runbookUrl ?? null,
      customMessage: th?.customMessage ?? null,
    };
    switch (decision.kind) {
      case "open": {
        if (inMaintenance) break;
        const inc = incidents.open(conn.id, apiId, decision.health, decision.reason);
        const recentChanges = await this.relatedChanges(conn, apiId);
        await emit({ ...base, type: "opened", health: inc.health, reason: inc.reason, startedAt: inc.startedAt, recentChanges });
        break;
      }
      case "escalate": {
        if (inMaintenance) break;
        incidents.escalate(open!.id, decision.health, decision.reason);
        const recentChanges = await this.relatedChanges(conn, apiId);
        await emit({ ...base, type: "escalated", health: decision.health, reason: decision.reason, startedAt: open!.startedAt, recentChanges });
        break;
      }
      case "resolve": {
        const resolvedAt = incidents.resolve(open!.id);
        await emit({ ...base, type: "resolved", health: open!.health, reason: open!.reason, startedAt: open!.startedAt, resolvedAt });
        break;
      }
    }
  }

  // Changements de l'heure écoulée qui concernent l'API (APIM) ou, faute de lien connu, les Function Apps.
  // C'est du contexte: la corrélation temporelle n'est pas une preuve de cause.
  private async relatedChanges(conn: ConnectionDto, apiId: string): Promise<ChangeEvent[]> {
    if (apiId === CONNECTION_SCOPE) return [];
    try {
      const since = Date.now() - 60 * 60_000;
      const events = await this.connectionChanges(conn);
      return events.filter((e) => Date.parse(e.time) >= since && concernsApi(e, apiId)).slice(0, 5);
    } catch (e) {
      this.deps.log.warn({ err: e }, "Changements récents indisponibles"); // ne doit jamais bloquer l'alerte
      return [];
    }
  }

  // Changements de la connexion (6 h), partagés par toutes les API d'un même passage pendant 30 s.
  private connectionChanges(conn: ConnectionDto): Promise<ChangeEvent[]> {
    const cached = this.changesCache.get(conn.id);
    if (cached && Date.now() - cached.at < 30_000) return cached.events;
    const events = (async () => {
      const res = await this.deps.registry.get(conn.id)?.changes("6h");
      return annotateChanges(res?.events ?? [], this.deps.functionApps.list(conn.id));
    })();
    this.changesCache.set(conn.id, { at: Date.now(), events });
    events.catch(() => this.changesCache.delete(conn.id)); // un échec ne doit pas rester en cache
    return events;
  }

  // Notifie les changements apparus depuis la dernière vérification. Au tout premier passage sur une
  // connexion, l'existant est enregistré sans notification (sinon: rafale de messages au démarrage).
  private async checkChanges(conn: ConnectionDto) {
    try {
      const res = await this.deps.registry.get(conn.id)?.changes("1h");
      if (!res?.available) return;
      const silent = !this.baselined.has(conn.id) && this.deps.changesSeen.count(conn.id) === 0;
      this.baselined.add(conn.id);
      const fresh = res.events.filter((e) => this.deps.changesSeen.markSeen(conn.id, e.id)).reverse(); // du plus ancien au plus récent
      if (silent) return;
      for (const change of fresh) {
        this.deps.log.info({ connectionId: conn.id, kind: change.kind, resource: change.resource }, "Changement détecté");
        try {
          await this.deps.notifier.notifyChange({ connectionId: conn.id, connectionName: conn.name, change });
        } catch (e) {
          this.deps.log.error({ err: e }, "Notification de changement en échec");
        }
      }
    } catch (e) {
      this.deps.log.warn({ connectionId: conn.id, err: e }, "Recherche de changements en échec");
    }
  }

  private async checkRules(conn: ConnectionDto, mode: "fast" | "slow" | "all" = "all") {
    if (!this.deps.rules) return;
    const svc = this.deps.registry.get(conn.id);
    if (!svc) return;
    const rules = this.deps.rules.list(conn.id).filter((r) => {
      if (!r.enabled) return false;
      const isFast = FAST_WINDOWS.has(r.windowRange);
      if (mode === "fast") return isFast;
      if (mode === "slow") return !isFast;
      return true;
    });
    if (!rules.length) return;
    const apps = this.deps.functionApps.list(conn.id);
    const now = new Date();
    for (const rule of rules) {
      try {
        const res = await evaluateRule(rule, svc, apps);
        let alerted = this.ruleAlerted.get(rule.id);
        if (alerted === undefined) {
          alerted = rule.lastEval?.triggered ?? false;
          this.ruleAlerted.set(rule.id, alerted);
        }
        this.deps.rules.recordEval(rule.id, res);

        if (res.triggered) {
          const streak = (this.ruleTracks.get(rule.id) ?? 0) + 1;
          this.ruleTracks.set(rule.id, streak);
          const needed = Math.max(1, rule.confirmChecks ?? 1);
          if (!alerted && streak >= needed) {
            if (this.deps.maintenances?.activeFor(conn.id, rule.apiId)) continue;
            if (!isWithinSchedule(rule.schedule, now, rule.severity)) continue;
            if (
              rule.cooldownMinutes > 0 &&
              rule.lastTriggeredAt &&
              now.getTime() - Date.parse(rule.lastTriggeredAt) < rule.cooldownMinutes * 60_000
            ) {
              continue;
            }
            this.ruleAlerted.set(rule.id, true);
            this.deps.rules.recordTriggeredAt(rule.id, now.toISOString());
            this.deps.rules.recordEvent(rule, res);
            this.deps.log.info({ connectionId: conn.id, rule: rule.name, value: res.value }, "Règle déclenchée");
            if (rule.notifyTeams && this.deps.notifier.notifyRule) {
              try {
                await this.deps.notifier.notifyRule({
                  connectionId: conn.id,
                  connectionName: conn.name,
                  rule,
                  result: res,
                  event: "triggered",
                });
              } catch (e) {
                this.deps.log.error({ err: e }, "Notification de règle en échec");
              }
            }
          }
        } else {
          this.ruleTracks.set(rule.id, 0);
          if (alerted) {
            this.ruleAlerted.set(rule.id, false);
            this.deps.log.info({ connectionId: conn.id, rule: rule.name, value: res.value }, "Règle rétablie");
            if (rule.notifyTeams && this.deps.notifier.notifyRule) {
              try {
                await this.deps.notifier.notifyRule({
                  connectionId: conn.id,
                  connectionName: conn.name,
                  rule,
                  result: res,
                  event: "resolved",
                });
              } catch (e) {
                this.deps.log.error({ err: e }, "Notification de rétablissement de règle en échec");
              }
            }
          }
        }
      } catch (e) {
        this.deps.log.warn({ connectionId: conn.id, ruleId: rule.id, err: e }, "Évaluation de règle en échec");
      }
    }
  }

  private async notifyBatch(events: NotifyEvent[]) {
    if (!events.length) return;
    if (events.length === 1 || !this.deps.notifier.notifyBatch) {
      for (const ev of events) await this.notify(ev);
      return;
    }
    for (const ev of events) {
      this.deps.log.info({ event: ev.type, connectionId: ev.connectionId, apiId: ev.apiId, health: ev.health }, "Incident");
    }
    try {
      await this.deps.notifier.notifyBatch(events);
    } catch (e) {
      this.deps.log.error({ err: e }, "Notification en échec"); // les incidents restent enregistrés
    }
  }

  private async notify(ev: NotifyEvent) {
    this.deps.log.info({ event: ev.type, connectionId: ev.connectionId, apiId: ev.apiId, health: ev.health }, "Incident");
    try {
      await this.deps.notifier.notify(ev);
    } catch (e) {
      this.deps.log.error({ err: e }, "Notification en échec"); // l'incident reste enregistré
    }
  }
}
