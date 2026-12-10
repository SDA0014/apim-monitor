import { annotateChanges, concernsApi } from "./changes.js";
import type { FunctionAppDto } from "./functionApps.js";
import type { RuleEvalResult, RuleOperator, WatchRuleDto } from "./rules.js";
import type { MetricsService } from "./types.js";

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
const round2 = (n: number) => Math.round(n * 100) / 100;

export const OPERATOR_SYMBOL: Record<RuleOperator, string> = {
  gte: "≥",
  gt: ">",
  lte: "≤",
  lt: "<",
};

export function compareThreshold(value: number, op: RuleOperator, threshold: number): boolean {
  switch (op) {
    case "gt":
      return value > threshold;
    case "lte":
      return value <= threshold;
    case "lt":
      return value < threshold;
    case "gte":
    default:
      return value >= threshold;
  }
}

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
  const op: RuleOperator = rule.operator ?? "gte";
  const sym = OPERATOR_SYMBOL[op];

  if (rule.family === "apim") {
    if (rule.metric === "status_code" || rule.metric === "status_code_rate") {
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
      let totalReqs = 0;
      const details: string[] = [];
      for (const item of perApi) {
        for (const c of item.codes) {
          totalReqs += c.count;
          if (effectiveTokens.some((tok) => matchStatusToken(c.code, tok))) {
            count += c.count;
            if (c.count > 0) details.push(`${item.id} : ${c.count}× HTTP ${c.code}`);
          }
        }
      }

      if (rule.metric === "status_code_rate") {
        if (totalReqs === 0) {
          return {
            triggered: false,
            value: 0,
            summary: `Aucune requête sur ${range} (taux [${effectiveTokens.join(", ")}] non évalué)`,
            details: [],
          };
        }
        const pct = round2((count / totalReqs) * 100);
        return {
          triggered: compareThreshold(pct, op, rule.threshold),
          value: pct,
          summary: `${pct.toLocaleString("fr-FR")} % [${effectiveTokens.join(", ")}] (${count}/${totalReqs} req.) sur ${range} (${sym} ${rule.threshold} %)`,
          details: details.slice(0, 6),
        };
      }

      return {
        triggered: compareThreshold(count, op, rule.threshold),
        value: count,
        summary: `${count.toLocaleString("fr-FR")} réponse(s) [${effectiveTokens.join(", ")}] sur ${range} (${sym} ${rule.threshold})`,
        details: details.slice(0, 6),
      };
    }

    if (
      rule.metric === "api_error_rate" ||
      rule.metric === "api_availability" ||
      rule.metric === "api_latency_p95" ||
      rule.metric === "api_latency_p99" ||
      rule.metric === "api_requests"
    ) {
      const ov = (await svc.overview(range)).filter((a) =>
        rule.apiId ? a.apiId === rule.apiId : a.apiId !== "_unresolved",
      );

      if (rule.metric === "api_requests") {
        const total = ov.reduce((acc, a) => acc + a.requests, 0);
        const details = ov
          .sort((a, b) => a.requests - b.requests)
          .slice(0, 5)
          .map((a) => `${a.apiId} : ${a.requests.toLocaleString("fr-FR")} req.`);
        return {
          triggered: compareThreshold(total, op, rule.threshold),
          value: total,
          summary: `${total.toLocaleString("fr-FR")} requête(s) sur ${range} (${sym} ${rule.threshold})`,
          details,
        };
      }

      const withTraffic = ov.filter((a) => a.requests > 0);
      if (!withTraffic.length) {
        return {
          triggered: false,
          value: 0,
          summary: `Aucun trafic sur ${range} pour évaluer la métrique`,
          details: [],
        };
      }

      const wantMin = op === "lt" || op === "lte";
      if (rule.metric === "api_availability") {
        const vals = withTraffic.map((a) => ({ apiId: a.apiId, v: round2(a.availability * 100) }));
        const picked = vals.reduce((acc, x) => (wantMin ? Math.min(acc, x.v) : Math.max(acc, x.v)), vals[0]!.v);
        const details = vals
          .filter((x) => compareThreshold(x.v, op, rule.threshold))
          .sort((a, b) => a.v - b.v)
          .slice(0, 5)
          .map((x) => `${x.apiId} : ${x.v.toFixed(2)} %`);
        return {
          triggered: compareThreshold(picked, op, rule.threshold),
          value: picked,
          summary: `Disponibilité ${wantMin ? "min" : "max"} ${picked.toFixed(2)} % sur ${range} (${sym} ${rule.threshold} %)`,
          details,
        };
      }

      if (rule.metric === "api_error_rate") {
        const vals = withTraffic.map((a) => ({ apiId: a.apiId, v: round2(a.errorRate * 100) }));
        const picked = vals.reduce((acc, x) => (wantMin ? Math.min(acc, x.v) : Math.max(acc, x.v)), vals[0]!.v);
        const details = vals
          .filter((x) => compareThreshold(x.v, op, rule.threshold))
          .sort((a, b) => b.v - a.v)
          .slice(0, 5)
          .map((x) => `${x.apiId} : ${x.v.toFixed(2)} %`);
        return {
          triggered: compareThreshold(picked, op, rule.threshold),
          value: picked,
          summary: `Taux d'erreur ${wantMin ? "min" : "max"} ${picked.toFixed(2)} % sur ${range} (${sym} ${rule.threshold} %)`,
          details,
        };
      }

      const isP99 = rule.metric === "api_latency_p99";
      const vals = withTraffic.map((a) => ({ apiId: a.apiId, v: isP99 ? a.p99Ms : a.p95Ms }));
      const picked = vals.reduce((acc, x) => (wantMin ? Math.min(acc, x.v) : Math.max(acc, x.v)), vals[0]!.v);
      const details = vals
        .filter((x) => compareThreshold(x.v, op, rule.threshold))
        .sort((a, b) => b.v - a.v)
        .slice(0, 5)
        .map((x) => `${x.apiId} : ${isP99 ? "p99" : "p95"} ${x.v} ms`);
      return {
        triggered: compareThreshold(picked, op, rule.threshold),
        value: picked,
        summary: `Latence ${isP99 ? "p99" : "p95"} ${picked} ms sur ${range} (${sym} ${rule.threshold} ms)`,
        details,
      };
    }

    if (
      rule.metric === "consumer_errors" ||
      rule.metric === "consumer_throttling" ||
      rule.metric === "consumer_auth_errors"
    ) {
      const list = svc.consumers ? await svc.consumers(range, rule.apiId ?? undefined) : [];
      const matched = needle
        ? list.filter((c) => `${c.subscription} ${c.product ?? ""}`.toLowerCase().includes(needle))
        : list;
      const pick = (c: (typeof matched)[number]) =>
        rule.metric === "consumer_throttling"
          ? c.errors429
          : rule.metric === "consumer_auth_errors"
            ? c.errorsAuth
            : c.errors;
      const total = matched.reduce((acc, c) => acc + pick(c), 0);
      const label =
        rule.metric === "consumer_throttling"
          ? "HTTP 429"
          : rule.metric === "consumer_auth_errors"
            ? "erreurs 401/403"
            : "erreurs";
      const details = matched
        .filter((c) => pick(c) > 0)
        .sort((a, b) => pick(b) - pick(a))
        .slice(0, 5)
        .map((c) => `${c.subscription}${c.product ? ` (${c.product})` : ""} : ${pick(c)} ${label}`);
      return {
        triggered: compareThreshold(total, op, rule.threshold),
        value: total,
        summary: `${total.toLocaleString("fr-FR")} ${label} sur ${matched.length} consommateur(s) sur ${range} (${sym} ${rule.threshold})`,
        details,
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
        triggered: compareThreshold(total, op, rule.threshold),
        value: total,
        summary: `${total.toLocaleString("fr-FR")} erreur(s) sur ${matched.length} opération(s) sur ${range} (${sym} ${rule.threshold})`,
        details,
      };
    }

    if (rule.metric === "operation_error_rate") {
      const withTraffic = matched.filter((o) => o.requests > 0);
      if (!withTraffic.length) {
        return {
          triggered: false,
          value: 0,
          summary: `Aucun trafic sur les opérations ciblées (${range})`,
          details: [],
        };
      }
      const wantMin = op === "lt" || op === "lte";
      const rates = withTraffic.map((o) => ({ ...o, pct: round2(o.errorRate * 100) }));
      const picked = rates.reduce((acc, o) => (wantMin ? Math.min(acc, o.pct) : Math.max(acc, o.pct)), rates[0]!.pct);
      const details = rates
        .filter((o) => compareThreshold(o.pct, op, rule.threshold))
        .sort((a, b) => b.pct - a.pct)
        .slice(0, 5)
        .map((o) => `${o.apiId} · ${o.operation} : ${o.pct.toFixed(2)} % (${o.errors}/${o.requests})`);
      return {
        triggered: compareThreshold(picked, op, rule.threshold),
        value: picked,
        summary: `Taux d'erreur route ${wantMin ? "min" : "max"} ${picked.toFixed(2)} % sur ${range} (${sym} ${rule.threshold} %)`,
        details,
      };
    }

    // operation_latency
    const wantMin = op === "lt" || op === "lte";
    const pickedP95 = matched.length
      ? matched.reduce((m, o) => (wantMin ? Math.min(m, o.p95Ms) : Math.max(m, o.p95Ms)), matched[0]!.p95Ms)
      : 0;
    const details = matched
      .filter((o) => compareThreshold(o.p95Ms, op, rule.threshold))
      .sort((a, b) => b.p95Ms - a.p95Ms)
      .slice(0, 5)
      .map((o) => `${o.apiId} · ${o.operation} : p95 ${o.p95Ms} ms`);
    return {
      triggered: matched.length > 0 && compareThreshold(pickedP95, op, rule.threshold),
      value: pickedP95,
      summary: `p95 ${wantMin ? "min" : "max"} ${pickedP95} ms sur ${matched.length} opération(s) (${sym} ${rule.threshold} ms)`,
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
        triggered: compareThreshold(total, op, rule.threshold),
        value: total,
        summary: `${total.toLocaleString("fr-FR")} exception(s)${rule.target ? ` « ${rule.target} »` : ""} sur ${range} (${sym} ${rule.threshold})`,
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
        triggered: compareThreshold(total, op, rule.threshold),
        value: total,
        summary: `${total.toLocaleString("fr-FR")} échec(s) de dépendance${rule.target ? ` « ${rule.target} »` : ""} sur ${range} (${sym} ${rule.threshold})`,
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
            if (compareThreshold(d.p95Ms, op, rule.threshold)) details.push(`${b.name} → ${d.name} : p95 ${d.p95Ms} ms`);
          }
        }
      }
      return {
        triggered: compareThreshold(maxP95, op, rule.threshold),
        value: maxP95,
        summary: `p95 max dépendance ${maxP95} ms (${sym} ${rule.threshold} ms)`,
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
      triggered: compareThreshold(total, op, rule.threshold),
      value: total,
      summary: `${total} ${wantStop ? "arrêt(s)" : "démarrage(s)"} d'hôte sur ${range} (${sym} ${rule.threshold})`,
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
    triggered: compareThreshold(matched.length, op, rule.threshold),
    value: matched.length,
    summary: `${matched.length} événement(s) Azure détecté(s) sur ${range} (${sym} ${rule.threshold})`,
    details,
  };
}
