import { RANGE_KQL } from "./ranges.js";
import type { DependencySummary, FunctionAppBackend, HostEvent, RuleWindow } from "./types.js";

// Requêtes sur la ressource Application Insights d'une Function App (tables classiques: requests, exceptions, dependencies, traces).
export function backendQueries(range: RuleWindow) {
  const { ago: A, bin: B } = RANGE_KQL[range];
  return {
    summary: `requests | where timestamp > ago(${A})
      | summarize requests = count(), failed = countif(success == false), p50 = percentile(duration, 50), p95 = percentile(duration, 95), p99 = percentile(duration, 99), instances = dcount(cloud_RoleInstance)`,
    // Pas de message d'exception: il peut contenir des données métier. Le type et la méthode suffisent à diagnostiquer.
    exceptions: `exceptions | where timestamp > ago(${A})
      | summarize n = count(), last = max(timestamp), where = take_any(method) by type
      | top 5 by n desc`,
    functions: `requests | where timestamp > ago(${A})
      | summarize requests = count(), failed = countif(success == false), p95 = percentile(duration, 95) by operation_Name
      | top 5 by failed desc, requests desc`,
    hostStarts: `traces | where timestamp > ago(${A}) | where message has_any ("Job host started", "Host started")
      | summarize n = count()`,
    dependencies: `dependencies | where timestamp > ago(${A})
      | summarize count = count(), failed = countif(success == false), p95 = percentile(duration, 95), target = take_any(target) by name, type
      | top 8 by failed desc, count desc`,
    hostEvents: `traces | where timestamp > ago(${A})
      | where message has_any ("Job host started", "Host started", "Stopping JobHost")
      | project timestamp, message, cloud_RoleInstance
      | order by timestamp desc
      | take 15`,
    series: `union
      (requests | where timestamp > ago(${A}) | summarize requests = count(), failed = countif(success == false), exceptions = long(0) by bin(timestamp, ${B})),
      (exceptions | where timestamp > ago(${A}) | summarize requests = long(0), failed = long(0), exceptions = count() by bin(timestamp, ${B}))
      | summarize requests = sum(requests), failed = sum(failed), exceptions = sum(exceptions) by timestamp
      | order by timestamp asc`,
  };
}

type Rows = readonly (readonly unknown[])[];
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const iso = (v: unknown) => (v ? new Date(v as string | number | Date).toISOString() : "");

export function mapBackend(
  name: string,
  r: { summary: Rows; exceptions: Rows; functions: Rows; hostStarts: Rows; series: Rows; dependencies?: Rows; hostEvents?: Rows },
): FunctionAppBackend {
  const sumRow = r.summary[0] ?? [];
  // Supporte l'ancien format 4 colonnes (requests, failed, p95, instances) et le nouveau 6 colonnes (requests, failed, p50, p95, p99, instances).
  const hasPercentiles = sumRow.length >= 6;
  const requests = sumRow[0];
  const failed = sumRow[1];
  const p50 = hasPercentiles ? sumRow[2] : undefined;
  const p95 = hasPercentiles ? sumRow[3] : sumRow[2];
  const p99 = hasPercentiles ? sumRow[4] : undefined;
  const instances = hasPercentiles ? sumRow[5] : sumRow[3];

  const series = r.series.map(([t, req, fail, exc]) => ({ t: iso(t), requests: num(req), failed: num(fail), exceptions: num(exc) }));
  const total = num(requests);

  const topDependencies: DependencySummary[] = (r.dependencies ?? []).map(([depName, type, count, depFailed, depP95, target]) => ({
    name: String(depName ?? "(inconnue)"),
    type: String(type ?? "HTTP"),
    target: String(target ?? ""),
    count: num(count),
    failed: num(depFailed),
    p95Ms: Math.round(num(depP95)),
  }));

  const hostEvents: HostEvent[] = (r.hostEvents ?? []).map(([ts, msg, inst]) => {
    const m = String(msg ?? "");
    const kind: HostEvent["kind"] = /stopping/i.test(m) ? "stop" : "start";
    return {
      time: iso(ts),
      kind,
      detail: kind === "stop" ? "Arrêt hôte JobHost" : "Démarrage hôte Functions",
      instance: String(inst ?? "").slice(0, 14),
    };
  });

  return {
    name,
    ok: true,
    requests: total,
    failed: num(failed),
    failureRate: total ? num(failed) / total : 0,
    p50Ms: p50 !== undefined ? Math.round(num(p50)) : undefined,
    p95Ms: Math.round(num(p95)),
    p99Ms: p99 !== undefined ? Math.round(num(p99)) : undefined,
    instances: num(instances),
    hostStarts: num(r.hostStarts[0]?.[0]),
    exceptions: series.reduce((a, p) => a + p.exceptions, 0),
    topExceptions: r.exceptions.map(([type, n, last, where]) => ({
      type: String(type ?? "(inconnu)"),
      count: num(n),
      lastAt: iso(last),
      where: where ? String(where) : null,
    })),
    topFunctions: r.functions.map(([fn, req, fail, p]) => ({
      name: String(fn ?? "(inconnue)"),
      requests: num(req),
      failed: num(fail),
      p95Ms: Math.round(num(p)),
    })),
    topDependencies,
    hostEvents,
    series,
  };
}

// Une Function App injoignable ne doit pas faire échouer les autres: on la renvoie en erreur.
export function failedBackend(name: string, error: string, detail?: string): FunctionAppBackend {
  return {
    name,
    ok: false,
    error,
    detail,
    requests: 0,
    failed: 0,
    failureRate: 0,
    p95Ms: 0,
    instances: 0,
    hostStarts: 0,
    exceptions: 0,
    topExceptions: [],
    topFunctions: [],
    topDependencies: [],
    hostEvents: [],
    series: [],
  };
}
