import { annotateChanges, concernsApi } from "./changes.js";
import type { FunctionAppDto } from "./functionApps.js";
import type { RuleEvalResult, WatchRuleDto } from "./rules.js";
import type { MetricsService } from "./types.js";

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

function matchStatusToken(code: number, token: string): boolean {
  const t = token.trim().toLowerCase();
  if (!t) return false;
  if (t === "5xx") return code >= 500 && code < 600;
  if (t === "4xx") return code >= 400 && code < 500;
  if (t === "3xx") return code >= 300 && code < 400;
  if (t === "2xx") return code >= 200 && code < 300;
  const n = Number(t);
  return Number.isInteger(n) && code === n;
}

export async function evaluateRule(
  rule: WatchRuleDto,
  svc: MetricsService,
  apps: FunctionAppDto[],
): Promise<RuleEvalResult> {
  const range = rule.windowRange;
  const needle = norm(rule.target);

  if (rule.family === "apim") {
    if (rule.metric === "status_code") {
      const tokens = (rule.target ?? "5xx")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const effectiveTokens = tokens.length ? tokens : ["5xx"];

      const apiIds = rule.apiId
        ? [rule.apiId]
        : (await svc.overview(range)).map((a) => a.apiId);

      const perApi = await Promise.all(
        apiIds.map(async (id) => ({ id, codes: await svc.statusCodes(id, range) })),
      );
      let count = 0;
      const details: string[] = [];
      for (const item of perApi) {
        for (const c of item.codes) {
          if (effectiveTokens.some((tok) => matchStatusToken(c.code, tok))) {
            count += c.count;
            if (c.count > 0) details.push(`${item.id} : ${c.count}× HTTP ${c.code}`);
          }
        }
      }
      const triggered = count >= rule.threshold;
      return {
        triggered,
        value: count,
        summary: `${count.toLocaleString("fr-FR")} réponse(s) [${effectiveTokens.join(", ")}] sur ${range} (seuil ${rule.threshold})`,
        details: details.slice(0, 6),
      };
    }

    const apiIds = rule.apiId
      ? [rule.apiId]
      : (await svc.overview(range)).filter((a) => a.apiId !== "_unresolved").map((a) => a.apiId);

    const allOps = (
      await Promise.all(
        apiIds.map(async (id) => (await svc.operations(id, range)).map((o) => ({ apiId: id, ...o }))),
      )
    ).flat();
    const matched = needle ? allOps.filter((o) => o.operation.toLowerCase().includes(needle)) : allOps;

    if (rule.metric === "operation_errors") {
      const total = matched.reduce((a, o) => a + o.errors, 0);
      const details = matched
        .filter((o) => o.errors > 0)
        .sort((a, b) => b.errors - a.errors)
        .slice(0, 5)
        .map((o) => `${o.apiId} · ${o.operation} : ${o.errors} err.`);
      return {
        triggered: total >= rule.threshold,
        value: total,
        summary: `${total.toLocaleString("fr-FR")} erreur(s) 5xx sur ${matched.length} opération(s) sur ${range} (seuil ${rule.threshold})`,
        details,
      };
    }

    // operation_latency
    const maxP95 = matched.reduce((m, o) => Math.max(m, o.p95Ms), 0);
    const details = matched
      .filter((o) => o.p95Ms >= rule.threshold)
      .sort((a, b) => b.p95Ms - a.p95Ms)
      .slice(0, 5)
      .map((o) => `${o.apiId} · ${o.operation} : p95 ${o.p95Ms} ms`);
    return {
      triggered: maxP95 >= rule.threshold,
      value: maxP95,
      summary: `p95 max ${maxP95} ms sur ${matched.length} opération(s) (seuil ${rule.threshold} ms)`,
      details,
    };
  }

  if (rule.family === "backend") {
    const targetApps = rule.apiId
      ? apps.filter((a) => a.apiIds.includes(rule.apiId!))
      : apps;
    if (!targetApps.length) {
      return {
        triggered: false,
        value: 0,
        summary: "Aucune Function App rattachée à cette cible",
        details: [],
      };
    }

    const backends = await svc.backend(
      targetApps.map((a) => ({ name: a.name, resourceId: a.resourceId })),
      range,
    );

    if (rule.metric === "exception_type") {
      let total = 0;
      const details: string[] = [];
      for (const b of backends) {
        if (!b.ok) continue;
        if (!needle) {
          total += b.exceptions;
          if (b.exceptions > 0) details.push(`${b.name} : ${b.exceptions} exception(s)`);
        } else {
          for (const ex of b.topExceptions) {
            if (ex.type.toLowerCase().includes(needle) || (ex.where ?? "").toLowerCase().includes(needle)) {
              total += ex.count;
              details.push(`${b.name} · ${ex.type} : ${ex.count}×`);
            }
          }
        }
      }
      return {
        triggered: total >= rule.threshold,
        value: total,
        summary: `${total.toLocaleString("fr-FR")} exception(s)${rule.target ? ` « ${rule.target} »` : ""} sur ${range} (seuil ${rule.threshold})`,
        details: details.slice(0, 6),
      };
    }

    if (rule.metric === "dependency_failures") {
      let total = 0;
      const details: string[] = [];
      for (const b of backends) {
        if (!b.ok) continue;
        for (const d of b.topDependencies ?? []) {
          const hay = `${d.name} ${d.type} ${d.target}`.toLowerCase();
          if (!needle || hay.includes(needle)) {
            total += d.failed;
            if (d.failed > 0) details.push(`${b.name} → ${d.name} : ${d.failed} échec(s)`);
          }
        }
      }
      return {
        triggered: total >= rule.threshold,
        value: total,
        summary: `${total.toLocaleString("fr-FR")} échec(s) de dépendance${rule.target ? ` « ${rule.target} »` : ""} sur ${range} (seuil ${rule.threshold})`,
        details: details.slice(0, 6),
      };
    }

    if (rule.metric === "dependency_latency") {
      let maxP95 = 0;
      const details: string[] = [];
      for (const b of backends) {
        if (!b.ok) continue;
        for (const d of b.topDependencies ?? []) {
          const hay = `${d.name} ${d.type} ${d.target}`.toLowerCase();
          if (!needle || hay.includes(needle)) {
            maxP95 = Math.max(maxP95, d.p95Ms);
            if (d.p95Ms >= rule.threshold) details.push(`${b.name} → ${d.name} : p95 ${d.p95Ms} ms`);
          }
        }
      }
      return {
        triggered: maxP95 >= rule.threshold,
        value: maxP95,
        summary: `p95 max dépendance ${maxP95} ms (seuil ${rule.threshold} ms)`,
        details: details.slice(0, 6),
      };
    }

    // host_restarts
    let total = 0;
    const details: string[] = [];
    const wantStop = needle.includes("stop");
    for (const b of backends) {
      if (!b.ok) continue;
      const val = wantStop
        ? (b.hostEvents ?? []).filter((ev) => ev.kind === "stop").length
        : b.hostStarts;
      total += val;
      if (val > 0) details.push(`${b.name} : ${val} ${wantStop ? "arrêt(s)" : "démarrage(s)"}`);
    }
    return {
      triggered: total >= rule.threshold,
      value: total,
      summary: `${total} ${wantStop ? "arrêt(s)" : "démarrage(s)"} d'hôte sur ${range} (seuil ${rule.threshold})`,
      details: details.slice(0, 6),
    };
  }

  // family === "activity"
  const ch = await svc.changes(range);
  if (!ch.available) {
    return {
      triggered: false,
      value: 0,
      summary: ch.message ?? "Journal d'activité Azure indisponible",
      details: [],
    };
  }
  const annotated = annotateChanges(ch.events, apps).filter((e) => !rule.apiId || concernsApi(e, rule.apiId));

  const matched = annotated.filter((e) => {
    if (rule.metric === "change_kind") {
      return !needle || e.kind.toLowerCase() === needle;
    }
    if (rule.metric === "failed_change") {
      if (e.status !== "failed") return false;
      if (!needle) return true;
      return `${e.resource} ${e.operation} ${e.apiId ?? ""}`.toLowerCase().includes(needle);
    }
    // azure_operation
    return !needle || `${e.operation} ${e.resource} ${e.apiId ?? ""}`.toLowerCase().includes(needle);
  });

  const details = matched.slice(0, 6).map((e) => `${e.resource}${e.apiId ? ` (${e.apiId})` : ""} · ${e.operation} [${e.status}]`);
  return {
    triggered: matched.length >= rule.threshold,
    value: matched.length,
    summary: `${matched.length} événement(s) Azure détecté(s) sur ${range} (seuil ${rule.threshold})`,
    details,
  };
}
