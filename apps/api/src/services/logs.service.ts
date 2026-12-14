import type { TokenCredential } from "@azure/identity";
import { LogsQueryClient, LogsQueryResultStatus } from "@azure/monitor-query";
import { backendQueries, failedBackend, mapBackend } from "../backend.js";
import { toChangeEvents } from "../changes.js";
import { HttpError } from "../errors.js";
import { BASELINE_OFFSET_MIN, computeHealth, DEFAULT_THRESHOLDS, HEALTH_WINDOW_MIN, MIN_BASELINE_REQUESTS, OP_HEALTH_WINDOW_MIN, type HealthThresholds } from "../health.js";
import { isClient4xxCode, isErrorCode, isIgnoredCode, kqlClient4xxCondition, kqlErrorCondition } from "../httpCodes.js";
import { kqlAllowedIpCondition, kqlPerApiIpAllowedExpr, matchesAllowedIp } from "../ipFilter.js";
import { RANGE_KQL } from "../ranges.js";
import type {
  ApiSummary,
  ChangesResult,
  ConsumerSummary,
  FunctionAppBackend,
  FunctionAppRef,
  GatewayRequestLog,
  MetricsService,
  OperationSummary,
  Range,
  RequestFilter,
  RuleWindow,
  StatusCount,
  TimePoint,
  TraceResult,
  TraceSpan,
} from "../types.js";

// Les identifiants injectés dans du KQL sont strictement validés.
const SAFE_API_ID = /^[\w.\-]{1,128}$/;
const SAFE_CORRELATION_ID = /^[\w.\-]{4,128}$/;
const SAFE_SEARCH = /^[\w.\-/ :]{1,120}$/;
const SAFE_SUBSCRIPTION = /^[\w.\-/ ()]{1,128}$/;
const ALLOWED_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

// Requêtes sans API résolue (ex: 404 sur une route inconnue): ApiId vide dans les logs.
const UNRESOLVED = "_unresolved";
const NORM = `| extend ApiId = iff(isempty(ApiId), "${UNRESOLVED}", ApiId)`;

const AGG_LATENCY = [
  `requests = count()`,
  `p50 = percentile(TotalTime, 50)`,
  `p95 = percentile(TotalTime, 95)`,
  `p99 = percentile(TotalTime, 99)`,
  `backendP95 = percentile(coalesce(todouble(BackendTime), 0.0), 95)`,
  `gatewayP95 = percentile(max_of(0.0, todouble(TotalTime) - coalesce(todouble(BackendTime), 0.0)), 95)`,
].join(", ");

function aggWithCodes(th: HealthThresholds): string {
  return [
    `requests = count()`,
    `errors4xx = countif(${kqlClient4xxCondition(th)})`,
    `errors = countif(${kqlErrorCondition(th)})`,
    `p50 = percentile(TotalTime, 50)`,
    `p95 = percentile(TotalTime, 95)`,
    `p99 = percentile(TotalTime, 99)`,
    `backendP95 = percentile(coalesce(todouble(BackendTime), 0.0), 95)`,
    `gatewayP95 = percentile(max_of(0.0, todouble(TotalTime) - coalesce(todouble(BackendTime), 0.0)), 95)`,
  ].join(", ");
}

const SPARK_BIN: Record<RuleWindow, string> = { "5m": "1m", "15m": "1m", "1h": "5m", "6h": "30m", "24h": "2h", "7d": "12h" };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export type HistoryInfo = { firstAt: string | null; lastAt: string | null; rows: number; apis: number };

export class LogAnalyticsService implements MetricsService {
  private client: LogsQueryClient;

  constructor(
    private workspaceId: string,
    credential: TokenCredential,
    private includeActor = false,
    // Workspace du journal d'activité, s'il diffère de celui des logs APIM.
    private activityWorkspaceId: string | null = null,
    private getThresholds: (apiId?: string) => HealthThresholds = () => DEFAULT_THRESHOLDS,
    private listApiIpOverrides: () => { apiId: string; allowedIps: string[] }[] = () => [],
    // Vrai si les seuils dynamiques sont activés sur la connexion ou une de ses API.
    private hasDynamicBaseline: () => boolean = () => false,
  ) {
    this.client = new LogsQueryClient(credential);
  }

  // Les détails Azure (tenant, droits...) restent dans `cause`: le client ne voit qu'un message neutre.
  private async query(kql: string, duration = "P7D", workspaceId = this.workspaceId) {
    try {
      const res = await this.client.queryWorkspace(workspaceId, kql, { duration });
      if (res.status !== LogsQueryResultStatus.Success) {
        throw new Error(`Requête KQL en échec: ${res.partialError?.message ?? "inconnu"}`);
      }
      return res.tables[0]?.rows ?? [];
    } catch (e) {
      throw new HttpError(502, "Source de données injoignable", { cause: e });
    }
  }

  // Profondeur d'historique réellement disponible dans le workspace (limitée par sa rétention).
  async history(): Promise<HistoryInfo> {
    const rows = await this.query(
      `ApiManagementGatewayLogs | summarize first = min(TimeGenerated), last = max(TimeGenerated), rows = count(), apis = dcount(ApiId)`,
      "P90D",
    );
    const [first, last, count, apis] = (rows[0] ?? []) as [Date | null, Date | null, number, number];
    return {
      firstAt: first ? new Date(first).toISOString() : null,
      lastAt: last ? new Date(last).toISOString() : null,
      rows: count ?? 0,
      apis: apis ?? 0,
    };
  }

  private checkApiId(apiId: string) {
    if (!SAFE_API_ID.test(apiId)) throw new HttpError(400, "apiId invalide");
  }

  async overview(range: RuleWindow): Promise<ApiSummary[]> {
    const { ago } = RANGE_KQL[range];
    const W = HEALTH_WINDOW_MIN;
    const OFF = BASELINE_OFFSET_MIN;
    const sparkBin = SPARK_BIN[range];
    const ipExpr = kqlPerApiIpAllowedExpr(this.getThresholds().allowedIps ?? [], this.listApiIpOverrides());
    const ipFilter = ipExpr ? `| where ${ipExpr}` : "";

    // Référence des seuils dynamiques : même heure (fenêtre d'1 h) la veille et il y a 7 jours.
    // Requêtes lancées seulement si l'option est active quelque part ; une erreur = seuils fixes.
    const REF_WINDOW = `TimeGenerated between (ago(${24 * 60 + 30}m) .. ago(${24 * 60 - 30}m)) or TimeGenerated between (ago(${7 * 24 * 60 + 30}m) .. ago(${7 * 24 * 60 - 30}m))`;
    const referencePromise: Promise<[unknown[], unknown[]]> = this.hasDynamicBaseline()
      ? Promise.all([
          this.query(`
            ApiManagementGatewayLogs
            | where ${REF_WINDOW}
            ${NORM}
            ${ipFilter}
            | summarize requests = count(), p95 = percentile(todouble(TotalTime), 95) by ApiId`),
          this.query(`
            ApiManagementGatewayLogs
            | where ${REF_WINDOW}
            ${NORM}
            ${ipFilter}
            | summarize n = count() by ApiId, ResponseCode`),
        ]).catch((): [unknown[], unknown[]] => [[], []])
      : Promise.resolve([[], []]);

    const [rows, codeRows, recentRows, recentCodeRows, recentOpRows, sparkRows] = await Promise.all([
      this.query(`
        ApiManagementGatewayLogs
        | where TimeGenerated > ago(${ago})
        ${NORM}
        ${ipFilter}
        | summarize ${AGG_LATENCY} by ApiId
        | order by requests desc`),
      // Répartition par code HTTP pour appliquer errorCodes / ignoredCodes / allowedIps par API.
      this.query(`
        ApiManagementGatewayLogs
        | where TimeGenerated > ago(${ago})
        ${NORM}
        ${ipFilter}
        | summarize n = count() by ApiId, ResponseCode`),
      // Fenêtre récente + même fenêtre la veille (référence pour détecter chute de trafic et silence).
      this.query(`
        ApiManagementGatewayLogs
        | where TimeGenerated > ago(${W}m) or TimeGenerated between (ago(${OFF + W}m) .. ago(${OFF}m))
        ${NORM}
        ${ipFilter}
        | extend recent = TimeGenerated > ago(${W}m)
        | summarize requests = countif(recent),
                    p95 = percentile(iff(recent, todouble(TotalTime), double(null)), 95),
                    baseline = countif(not(recent))
          by ApiId`),
      this.query(`
        ApiManagementGatewayLogs
        | where TimeGenerated > ago(${W}m)
        ${NORM}
        ${ipFilter}
        | summarize n = count() by ApiId, ResponseCode`),
      // Santé par opération sur 15 min pour détecter une route isolée en erreur dans une API saine.
      this.query(`
        ApiManagementGatewayLogs
        | where TimeGenerated > ago(${OP_HEALTH_WINDOW_MIN}m)
        ${NORM}
        ${ipFilter}
        | extend Op = strcat(Method, " ", iff(isempty(OperationId), "(non résolue)", OperationId))
        | summarize n = count() by ApiId, Op, ResponseCode`).catch(() => []),
      // Mini-courbe de volume par API sur la plage choisie (tolère une table vide).
      this.query(`
        ApiManagementGatewayLogs
        | where TimeGenerated > ago(${ago})
        ${NORM}
        ${ipFilter}
        | summarize n = count() by ApiId, bin(TimeGenerated, ${sparkBin})
        | order by TimeGenerated asc`).catch(() => []),
    ]);

    const sparkMap = new Map<string, number[]>();
    for (const r of sparkRows) {
      const [apiId, , n] = r as [string, Date, number];
      const arr = sparkMap.get(apiId) ?? [];
      arr.push(num(n));
      sparkMap.set(apiId, arr);
    }

    const errorsByApi = new Map<string, number>();
    const errors4xxByApi = new Map<string, number>();
    for (const r of codeRows) {
      const [apiId, code, count] = r as [string, number, number];
      const n = num(count);
      const th = this.getThresholds(apiId);
      if (isErrorCode(num(code), th)) errorsByApi.set(apiId, (errorsByApi.get(apiId) ?? 0) + n);
      else if (isClient4xxCode(num(code), th)) errors4xxByApi.set(apiId, (errors4xxByApi.get(apiId) ?? 0) + n);
    }

    const recentErrorsByApi = new Map<string, number>();
    for (const r of recentCodeRows) {
      const [apiId, code, count] = r as [string, number, number];
      const th = this.getThresholds(apiId);
      if (isErrorCode(num(code), th)) {
        recentErrorsByApi.set(apiId, (recentErrorsByApi.get(apiId) ?? 0) + num(count));
      }
    }

    const opsByApi = new Map<string, Map<string, { operation: string; requests: number; errors: number }>>();
    for (const r of recentOpRows) {
      const [apiId, op, code, count] = r as [string, string, number, number];
      const n = num(count);
      const th = this.getThresholds(apiId);
      let apiOps = opsByApi.get(apiId);
      if (!apiOps) {
        apiOps = new Map();
        opsByApi.set(apiId, apiOps);
      }
      const cur = apiOps.get(op) ?? { operation: op, requests: 0, errors: 0 };
      cur.requests += n;
      if (isErrorCode(num(code), th)) cur.errors += n;
      apiOps.set(op, cur);
    }

    const [refRows, refCodeRows] = await referencePromise;
    const referenceByApi = new Map<string, { requests: number; errors: number; p95Ms: number }>();
    for (const r of refRows) {
      const [apiId, requests, p95] = r as [string, number, number | null];
      referenceByApi.set(apiId, { requests: num(requests), errors: 0, p95Ms: Math.round(num(p95 ?? 0)) });
    }
    for (const r of refCodeRows) {
      const [apiId, code, count] = r as [string, number, number];
      const ref = referenceByApi.get(apiId);
      if (ref && isErrorCode(num(code), this.getThresholds(apiId))) ref.errors += num(count);
    }

    const health = new Map(
      recentRows.map((r) => {
        const [apiId, requests, p95, baselineRequests] = r as [string, number, number | null, number];
        const errors = recentErrorsByApi.get(apiId) ?? 0;
        const operations = [...(opsByApi.get(apiId)?.values() ?? [])];
        const reference = referenceByApi.get(apiId);
        const res = computeHealth({ requests, errors, p95Ms: Math.round(p95 ?? 0), baselineRequests, operations, reference }, this.getThresholds(apiId));
        const trafficDelta = baselineRequests >= MIN_BASELINE_REQUESTS ? (requests - baselineRequests) / baselineRequests : null;
        return [apiId, { ...res, trafficDelta }] as const;
      }),
    );

    const summaries: ApiSummary[] = rows.map((r) => {
      const [apiId, requests, p50, p95, p99, backendP95, gatewayP95] = r as number[] & [string, ...number[]];
      const errors = errorsByApi.get(apiId) ?? 0;
      const errors4xx = errors4xxByApi.get(apiId) ?? 0;
      const h = health.get(apiId);
      return {
        apiId,
        requests: num(requests),
        errors4xx: num(errors4xx),
        errors: num(errors),
        errorRate: requests ? errors / requests : 0,
        availability: requests ? Math.max(0, (requests - errors) / requests) : 1,
        p50Ms: Math.round(num(p50)),
        p95Ms: Math.round(num(p95)),
        p99Ms: Math.round(num(p99)),
        backendP95Ms: Math.round(num(backendP95)),
        gatewayP95Ms: Math.round(num(gatewayP95)),
        trafficDelta: h?.trafficDelta ?? null,
        sparkline: (sparkMap.get(apiId) ?? []).slice(-14),
        health: h?.health ?? "unknown",
        healthReason: h?.reason ?? null,
        ...(h?.failingOperations?.length ? { failingOperations: h.failingOperations } : {}),
      };
    });

    // Une API devenue totalement silencieuse n'a aucune ligne sur la plage: on la rajoute d'après la référence.
    const known = new Set(summaries.map((s) => s.apiId));
    for (const [apiId, h] of health) {
      if (!known.has(apiId)) {
        summaries.push({
          apiId,
          requests: 0,
          errors4xx: 0,
          errors: 0,
          errorRate: 0,
          availability: 1,
          p50Ms: 0,
          p95Ms: 0,
          p99Ms: 0,
          backendP95Ms: 0,
          gatewayP95Ms: 0,
          trafficDelta: h.trafficDelta,
          sparkline: [],
          health: h.health,
          healthReason: h.reason,
        });
      }
    }
    return summaries;
  }

  async timeseries(apiId: string, range: Range): Promise<TimePoint[]> {
    this.checkApiId(apiId);
    const { ago, bin } = RANGE_KQL[range];
    const th = this.getThresholds(apiId);
    const ipCond = kqlAllowedIpCondition(th.allowedIps);
    const rows = await this.query(`
      ApiManagementGatewayLogs
      | where TimeGenerated > ago(${ago})
      ${NORM}
      | where ApiId == "${apiId}"
      ${ipCond ? `| where ${ipCond}` : ""}
      | summarize ${aggWithCodes(th)} by bin(TimeGenerated, ${bin})
      | order by TimeGenerated asc`);
    return rows.map((r) => {
      const [t, requests, errors4xx, errors, p50, p95, , backendP95, gatewayP95] = r as [Date, ...number[]];
      return {
        t: new Date(t).toISOString(),
        requests: num(requests),
        errors4xx: num(errors4xx),
        errors: num(errors),
        p50Ms: Math.round(num(p50)),
        p95Ms: Math.round(num(p95)),
        backendP95Ms: Math.round(num(backendP95)),
        gatewayP95Ms: Math.round(num(gatewayP95)),
      };
    });
  }

  async timeseriesOffset(apiId: string, range: Range, offsetDays: 1 | 7): Promise<TimePoint[]> {
    this.checkApiId(apiId);
    const { ago, bin } = RANGE_KQL[range];
    const th = this.getThresholds(apiId);
    const ipCond = kqlAllowedIpCondition(th.allowedIps);
    const off = offsetDays === 1 ? "1d" : "7d";
    const shiftMs = offsetDays * 86_400_000;
    const rows = await this.query(
      `
      ApiManagementGatewayLogs
      | where TimeGenerated > (ago(${off}) - ${ago}) and TimeGenerated <= ago(${off})
      ${NORM}
      | where ApiId == "${apiId}"
      ${ipCond ? `| where ${ipCond}` : ""}
      | summarize ${aggWithCodes(th)} by bin(TimeGenerated, ${bin})
      | order by TimeGenerated asc`,
      "P15D",
    );
    return rows.map((r) => {
      const [t, requests, errors4xx, errors, p50, p95, , backendP95, gatewayP95] = r as [Date, ...number[]];
      return {
        t: new Date(new Date(t).getTime() + shiftMs).toISOString(),
        requests: num(requests),
        errors4xx: num(errors4xx),
        errors: num(errors),
        p50Ms: Math.round(num(p50)),
        p95Ms: Math.round(num(p95)),
        backendP95Ms: Math.round(num(backendP95)),
        gatewayP95Ms: Math.round(num(gatewayP95)),
      };
    });
  }

  async consumers(range: RuleWindow, apiId?: string): Promise<ConsumerSummary[]> {
    if (apiId) this.checkApiId(apiId);
    const { ago } = RANGE_KQL[range];
    const th = this.getThresholds(apiId);
    const ipExpr = apiId
      ? kqlAllowedIpCondition(th.allowedIps)
      : kqlPerApiIpAllowedExpr(this.getThresholds().allowedIps ?? [], this.listApiIpOverrides());
    const rows = await this.query(`
      ApiManagementGatewayLogs
      | where TimeGenerated > ago(${ago})
      ${NORM}
      ${apiId ? `| where ApiId == "${apiId}"` : ""}
      ${ipExpr ? `| where ${ipExpr}` : ""}
      | extend Sub = iff(isempty(ApimSubscriptionId), "(sans abonnement)", ApimSubscriptionId)
      | summarize requests = count(),
                  errors4xx = countif(${kqlClient4xxCondition(th)}),
                  errors = countif(${kqlErrorCondition(th)}),
                  errors429 = countif(ResponseCode == 429),
                  errorsAuth = countif(ResponseCode == 401 or ResponseCode == 403),
                  p95 = percentile(TotalTime, 95),
                  distinctIps = dcount(CallerIpAddress),
                  product = max(ProductId),
                  topIp = max(CallerIpAddress)
        by Sub
      | order by requests desc
      | take 30`);

    const totalReqs = rows.reduce((a, r) => a + num((r as unknown[])[1]), 0);
    return rows.map((r) => {
      const [subscription, requests, errors4xx, errors, errors429, errorsAuth, p95, distinctIps, product, topIp] = r as [
        string,
        number,
        number,
        number,
        number,
        number,
        number,
        number,
        string | null,
        string | null,
      ];
      const reqs = num(requests);
      const errs = num(errors);
      return {
        subscription,
        product: product && product.trim() ? product : null,
        requests: reqs,
        share: totalReqs ? reqs / totalReqs : 0,
        errors: errs,
        errors4xx: num(errors4xx),
        errors429: num(errors429),
        errorsAuth: num(errorsAuth),
        errorRate: reqs ? errs / reqs : 0,
        p95Ms: Math.round(num(p95)),
        distinctIps: num(distinctIps),
        topIp: topIp && topIp.trim() ? topIp : null,
      };
    });
  }

  async operations(apiId: string, range: RuleWindow): Promise<OperationSummary[]> {
    this.checkApiId(apiId);
    const { ago } = RANGE_KQL[range];
    const th = this.getThresholds(apiId);
    const ipCond = kqlAllowedIpCondition(th.allowedIps);
    const rows = await this.query(`
      ApiManagementGatewayLogs
      | where TimeGenerated > ago(${ago})
      ${NORM}
      | where ApiId == "${apiId}"
      ${ipCond ? `| where ${ipCond}` : ""}
      | extend Op = strcat(Method, " ", iff(isempty(OperationId), "(non résolue)", OperationId))
      | summarize ${aggWithCodes(th)} by Op
      | order by errors desc, requests desc`);
    return rows.map((r) => {
      const [operation, requests, errors4xx, errors, , p95, , backendP95, gatewayP95] = r as [string, ...number[]];
      return {
        operation,
        requests: num(requests),
        errors4xx: num(errors4xx),
        errors: num(errors),
        errorRate: requests ? errors / requests : 0,
        p95Ms: Math.round(num(p95)),
        backendP95Ms: Math.round(num(backendP95)),
        gatewayP95Ms: Math.round(num(gatewayP95)),
      };
    });
  }

  async statusCodes(apiId: string, range: RuleWindow): Promise<StatusCount[]> {
    this.checkApiId(apiId);
    const { ago } = RANGE_KQL[range];
    const ipCond = kqlAllowedIpCondition(this.getThresholds(apiId).allowedIps);
    const rows = await this.query(`
      ApiManagementGatewayLogs
      | where TimeGenerated > ago(${ago})
      ${NORM}
      | where ApiId == "${apiId}"
      ${ipCond ? `| where ${ipCond}` : ""}
      | summarize n = count() by ResponseCode
      | order by ResponseCode asc`);
    return rows.map((r) => {
      const [code, count] = r as [number, number];
      return { code, count };
    });
  }

  // Explorateur de requêtes: remplace l'ouverture de Log Analytics pour les investigations courantes.
  async requests(range: Range, filter: RequestFilter): Promise<GatewayRequestLog[]> {
    const { ago } = RANGE_KQL[range];
    const clauses: string[] = [];
    if (filter.from) {
      const fromMs = Date.parse(filter.from);
      if (!Number.isFinite(fromMs)) throw new HttpError(400, "Date de début invalide");
      clauses.push(`TimeGenerated >= datetime('${new Date(fromMs).toISOString()}')`);
    } else {
      clauses.push(`TimeGenerated > ago(${ago})`);
    }
    if (filter.to) {
      const toMs = Date.parse(filter.to);
      if (!Number.isFinite(toMs)) throw new HttpError(400, "Date de fin invalide");
      clauses.push(`TimeGenerated <= datetime('${new Date(toMs).toISOString()}')`);
    }
    if (filter.apiId) {
      this.checkApiId(filter.apiId);
    }
    if (filter.method) {
      const method = filter.method.trim().toUpperCase();
      if (!ALLOWED_METHODS.has(method)) throw new HttpError(400, "Méthode HTTP invalide");
      clauses.push(`Method == "${method}"`);
    }
    if (filter.code !== undefined) {
      const code = Math.trunc(filter.code);
      if (!Number.isInteger(code) || code < 100 || code > 599) throw new HttpError(400, "Code HTTP invalide");
      clauses.push(`ResponseCode == ${code}`);
    }
    if (filter.minMs !== undefined) {
      if (!Number.isFinite(filter.minMs) || filter.minMs < 0) throw new HttpError(400, "Seuil de latence invalide");
      clauses.push(`TotalTime >= ${Math.round(filter.minMs)}`);
    }
    if (filter.subscription) {
      const sub = filter.subscription.trim();
      if (!SAFE_SUBSCRIPTION.test(sub)) throw new HttpError(400, "Abonnement APIM invalide");
      clauses.push(sub === "(sans abonnement)" ? `isempty(ApimSubscriptionId)` : `ApimSubscriptionId == "${sub}"`);
    }

    const status = filter.status ?? "errors";
    const th = this.getThresholds(filter.apiId);
    const ignored = (th.ignoredCodes ?? []).filter((c) => Number.isInteger(c) && c >= 100 && c <= 599);
    const notIgnored = ignored.length > 0 ? ` and ResponseCode !in (${ignored.join(", ")})` : "";
    if (filter.code === undefined) {
      if (status === "errors") clauses.push(`(${kqlErrorCondition(th)} or ${kqlClient4xxCondition(th)})`);
      else if (status === "5xx") clauses.push(`(ResponseCode >= 500${notIgnored})`);
      else if (status === "4xx") clauses.push(`(ResponseCode >= 400 and ResponseCode < 500${notIgnored})`);
      else if (status === "slow") clauses.push(`TotalTime >= 1000`);
    }

    const ipExpr = filter.apiId
      ? kqlAllowedIpCondition(th.allowedIps)
      : kqlPerApiIpAllowedExpr(this.getThresholds().allowedIps ?? [], this.listApiIpOverrides());
    const ipWhere = ipExpr ? `| where ${ipExpr}` : "";

    let searchClause = "";
    if (filter.q) {
      const q = filter.q.trim();
      if (!SAFE_SEARCH.test(q)) throw new HttpError(400, "Critère de recherche invalide");
      searchClause = `| where CorrelationId has "${q}" or OperationId has "${q}" or ApiId has "${q}" or CallerIpAddress has "${q}" or ApimSubscriptionId has "${q}"`;
    }

    const limit = Math.min(200, Math.max(1, filter.limit ?? 100));
    const querySpan = filter.from || filter.to ? "P30D" : undefined;
    const rows = await this.query(
      `
      ApiManagementGatewayLogs
      | where ${clauses.join(" and ")}
      ${NORM}
      ${filter.apiId ? `| where ApiId == "${filter.apiId}"` : ""}
      ${ipWhere}
      ${searchClause}
      | extend BackendMs = tolong(coalesce(BackendTime, 0))
      | extend GatewayMs = tolong(max_of(0.0, todouble(TotalTime) - todouble(BackendMs)))
      | project TimeGenerated, ApiId, OperationId = iff(isempty(OperationId), "(non résolue)", OperationId), Method, ResponseCode, BackendResponseCode, TotalTime, BackendMs, GatewayMs, CorrelationId, CallerIpAddress, ApimSubscriptionId, ProductId, RequestSize, ResponseSize, LastErrorSource, LastErrorReason, LastErrorMessage
      | order by TimeGenerated desc
      | take ${limit}`,
      querySpan,
    );

    const mapped = rows.map((r) => {
      const [time, apiId, operation, method, responseCode, backendResponseCode, totalTimeMs, backendTimeMs, gatewayTimeMs, correlationId, callerIp, subscription, product, requestSize, responseSize, errSource, errReason, errMsg] =
        r as [Date, string, string, string, number, number | null, number, number, number, string, string | null, string | null, string | null, number | null, number | null, string | null, string | null, string | null];
      return {
        time: new Date(time).toISOString(),
        apiId,
        operation: `${method} ${operation}`,
        method,
        responseCode: num(responseCode),
        backendResponseCode: backendResponseCode === null || backendResponseCode === undefined ? null : num(backendResponseCode),
        totalTimeMs: Math.round(num(totalTimeMs)),
        backendTimeMs: Math.round(num(backendTimeMs)),
        gatewayTimeMs: Math.round(num(gatewayTimeMs)),
        correlationId: String(correlationId ?? ""),
        callerIp: callerIp && String(callerIp).trim() ? String(callerIp).trim() : null,
        subscription: subscription && String(subscription).trim() ? String(subscription).trim() : null,
        product: product && String(product).trim() ? String(product).trim() : null,
        requestSize: requestSize === null || requestSize === undefined ? null : Math.round(num(requestSize)),
        responseSize: responseSize === null || responseSize === undefined ? null : Math.round(num(responseSize)),
        errorSource: errSource ? String(errSource) : null,
        errorReason: errReason ? String(errReason) : null,
        errorMessage: errMsg ? String(errMsg).slice(0, 240) : null,
      };
    });
    if (filter.apiId || filter.code !== undefined) return mapped;
    return mapped.filter((item) => {
      const apiTh = this.getThresholds(item.apiId);
      if (!matchesAllowedIp(item.callerIp, apiTh.allowedIps)) return false;
      if (status === "all" || status === "slow") return true;
      if (status === "errors") return isErrorCode(item.responseCode, apiTh) || isClient4xxCode(item.responseCode, apiTh);
      if (status === "5xx") return item.responseCode >= 500 && !isIgnoredCode(item.responseCode, apiTh);
      if (status === "4xx") return item.responseCode >= 400 && item.responseCode < 500 && !isIgnoredCode(item.responseCode, apiTh);
      return true;
    });
  }

  // Reconstitution bout-en-bout d'une requête par CorrelationId (APIM + Function App + Dépendances + Exceptions).
  async trace(correlationId: string, apps: FunctionAppRef[]): Promise<TraceResult> {
    if (!SAFE_CORRELATION_ID.test(correlationId)) throw new HttpError(400, "CorrelationId invalide");

    const rows = await this.query(
      `ApiManagementGatewayLogs
       | where CorrelationId == "${correlationId}"
       ${NORM}
       | extend BackendMs = tolong(coalesce(BackendTime, 0))
       | extend GatewayMs = tolong(max_of(0.0, todouble(TotalTime) - todouble(BackendMs)))
       | project TimeGenerated, ApiId, OperationId = iff(isempty(OperationId), "(non résolue)", OperationId), Method, ResponseCode, BackendResponseCode, TotalTime, BackendMs, GatewayMs, CorrelationId, CallerIpAddress, ApimSubscriptionId, ProductId, RequestSize, ResponseSize, LastErrorSource, LastErrorReason, LastErrorMessage
       | take 1`,
      "P7D",
    );

    const row = rows[0];
    if (!row) {
      return { correlationId, found: false, request: null, spans: [], exceptions: [], linkedApps: apps.map((a) => a.name) };
    }

    const [time, apiId, operation, method, responseCode, backendResponseCode, totalTimeMs, backendTimeMs, gatewayTimeMs, corr, callerIp, subscription, product, requestSize, responseSize, errSource, errReason, errMsg] =
      row as [Date, string, string, string, number, number | null, number, number, number, string, string | null, string | null, string | null, number | null, number | null, string | null, string | null, string | null];

    const reqLog: GatewayRequestLog = {
      time: new Date(time).toISOString(),
      apiId,
      operation: `${method} ${operation}`,
      method,
      responseCode: num(responseCode),
      backendResponseCode: backendResponseCode === null || backendResponseCode === undefined ? null : num(backendResponseCode),
      totalTimeMs: Math.round(num(totalTimeMs)),
      backendTimeMs: Math.round(num(backendTimeMs)),
      gatewayTimeMs: Math.round(num(gatewayTimeMs)),
      correlationId: String(corr ?? correlationId),
      callerIp: callerIp && String(callerIp).trim() ? String(callerIp).trim() : null,
      subscription: subscription && String(subscription).trim() ? String(subscription).trim() : null,
      product: product && String(product).trim() ? String(product).trim() : null,
      requestSize: requestSize === null || requestSize === undefined ? null : Math.round(num(requestSize)),
      responseSize: responseSize === null || responseSize === undefined ? null : Math.round(num(responseSize)),
      errorSource: errSource ? String(errSource) : null,
      errorReason: errReason ? String(errReason) : null,
      errorMessage: errMsg ? String(errMsg).slice(0, 240) : null,
    };

    const preMs = Math.max(1, Math.round(reqLog.gatewayTimeMs * 0.6));
    const spans: TraceSpan[] = [
      {
        id: "apim-gateway",
        source: "apim",
        name: "Passerelle APIM (politiques & routage)",
        target: "Azure API Management",
        type: "Gateway",
        offsetMs: 0,
        durationMs: reqLog.totalTimeMs,
        statusCode: reqLog.responseCode,
        ok: reqLog.responseCode < 500,
        detail: reqLog.errorReason ?? (reqLog.gatewayTimeMs > 0 ? `Overhead APIM : ${reqLog.gatewayTimeMs} ms` : null),
      },
    ];

    if (reqLog.backendTimeMs > 0 || reqLog.backendResponseCode !== null) {
      spans.push({
        id: "apim-backend-call",
        source: "function_app",
        name: apps[0]?.name ?? "Appel Backend",
        target: reqLog.operation,
        type: "Backend HTTP",
        offsetMs: preMs,
        durationMs: Math.max(1, reqLog.backendTimeMs),
        statusCode: reqLog.backendResponseCode,
        ok: (reqLog.backendResponseCode ?? reqLog.responseCode) < 500,
      });
    }

    const exceptions: TraceResult["exceptions"] = [];
    await Promise.all(
      apps.map(async (app) => {
        const run = async (kql: string) => {
          const res = await this.client.queryResource(app.resourceId, kql, { duration: "P7D" });
          return res.status === LogsQueryResultStatus.Success ? (res.tables[0]?.rows ?? []) : [];
        };
        const [deps, excs] = await Promise.all([
          run(
            `dependencies
             | where operation_Id == "${correlationId}" or customDimensions has "${correlationId}"
             | project timestamp, name, type, target, duration, success, resultCode
             | order by timestamp asc | take 15`,
          ).catch(() => []),
          run(
            `exceptions
             | where operation_Id == "${correlationId}" or customDimensions has "${correlationId}"
             | project timestamp, type, method
             | order by timestamp asc | take 10`,
          ).catch(() => []),
        ]);

        let cursorOffset = preMs + 4;
        for (let i = 0; i < deps.length; i++) {
          const [ts, dName, dType, dTarget, dDur, dOk, dCode] = deps[i] as [Date, string, string, string, number, boolean, string];
          const dur = Math.max(1, Math.round(num(dDur)));
          const diff = Math.max(preMs, Date.parse(new Date(ts).toISOString()) - Date.parse(reqLog.time));
          const offset = Number.isFinite(diff) && diff < reqLog.totalTimeMs ? diff : cursorOffset;
          spans.push({
            id: `dep-${app.name}-${i}`,
            source: "dependency",
            name: String(dName ?? "Dépendance"),
            target: String(dTarget ?? ""),
            type: String(dType ?? "HTTP"),
            offsetMs: Math.min(offset, Math.max(0, reqLog.totalTimeMs - 1)),
            durationMs: dur,
            statusCode: dCode ? Number(dCode) || null : null,
            ok: Boolean(dOk),
          });
          cursorOffset += Math.min(dur, 25);
        }

        for (const e of excs) {
          const [ts, eType, eMethod] = e as [Date, string, string | null];
          exceptions.push({
            time: new Date(ts).toISOString(),
            type: String(eType ?? "Exception"),
            where: eMethod ? String(eMethod) : null,
            app: app.name,
          });
        }
      }),
    );

    return {
      correlationId,
      found: true,
      request: reqLog,
      spans,
      exceptions,
      linkedApps: apps.map((a) => a.name),
    };
  }

  // Déploiements, changements de configuration, échanges de slot, redémarrages et modifications d'API,
  // lus dans le journal d'activité Azure (table AzureActivity du même workspace).
  async changes(range: RuleWindow): Promise<ChangesResult> {
    const { ago } = RANGE_KQL[range];
    let rows;
    try {
      rows = await this.query(`
        AzureActivity
        | where TimeGenerated > ago(${ago})
        | where ResourceProviderValue in~ ("MICROSOFT.WEB", "MICROSOFT.APIMANAGEMENT")
        | where ActivityStatusValue in~ ("Succeeded", "Success", "Failed")
        | where OperationNameValue matches regex "(?i)/(write|delete|action)$"
        | project TimeGenerated, OperationNameValue, ActivityStatusValue, _ResourceId, CorrelationId, Caller
        | order by TimeGenerated desc
        | take 1000`, "P7D", this.activityWorkspaceId ?? this.workspaceId);
    } catch (e) {
      // Table absente: le journal d'activité n'est pas envoyé vers ce workspace. Ce n'est pas une panne.
      const detail = e instanceof Error && e.cause instanceof Error ? e.cause.message : "";
      if (/AzureActivity/i.test(detail) && /(resolve|SEM0100|not found|failed to)/i.test(detail)) {
        return {
          available: false,
          message: "Le journal d'activité Azure n'est pas envoyé vers ce workspace (table AzureActivity absente).",
          events: [],
        };
      }
      throw e;
    }
    const events = toChangeEvents(
      rows.map((r) => {
        const [time, operation, status, resourceId, correlationId, caller] = r as [Date, string, string, string, string, string];
        return { time, operation, status, resourceId, correlationId, caller };
      }),
      { includeActor: this.includeActor },
    );
    return { available: true, events };
  }

  // Télémétrie backend: pour chaque Function App, requêtes, échecs, exceptions, dépendances et instances (Application Insights).
  async backend(apps: FunctionAppRef[], range: RuleWindow): Promise<FunctionAppBackend[]> {
    const q = backendQueries(range);
    return Promise.all(
      apps.map(async (app) => {
        const run = async (kql: string) => {
          const res = await this.client.queryResource(app.resourceId, kql, { duration: "P7D" });
          if (res.status !== LogsQueryResultStatus.Success) throw new Error(res.partialError?.message ?? "requête partielle");
          return res.tables[0]?.rows ?? [];
        };
        try {
          const [summary, exceptions, functions, hostStarts, series, dependencies, hostEvents] = await Promise.all([
            run(q.summary),
            run(q.exceptions),
            run(q.functions),
            run(q.hostStarts),
            run(q.series),
            run(q.dependencies).catch(() => []),
            run(q.hostEvents).catch(() => []),
          ]);
          return mapBackend(app.name, { summary, exceptions, functions, hostStarts, series, dependencies, hostEvents });
        } catch (e) {
          // Le détail (droits manquants, ressource introuvable...) n'est montré qu'à l'administrateur.
          return failedBackend(app.name, "Application Insights injoignable", (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 300));
        }
      }),
    );
  }
}
