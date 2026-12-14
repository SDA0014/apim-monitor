import { failedBackend } from "../backend.js";
import { computeHealth, DEFAULT_THRESHOLDS, type HealthThresholds } from "../health.js";
import { isClient4xxCode, isErrorCode, isIgnoredCode } from "../httpCodes.js";
import type { IncidentDto } from "../incidents.js";
import { matchesAllowedIp } from "../ipFilter.js";
import type {
  ApiSummary,
  ChangeEvent,
  ChangesResult,
  ConsumerSummary,
  DependencySummary,
  FunctionAppBackend,
  FunctionAppRef,
  GatewayRequestLog,
  HostEvent,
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

const RANGE_META: Record<RuleWindow, { minutes: number; stepMs: number; points: number }> = {
  "5m": { minutes: 5, stepMs: 60_000, points: 5 },
  "15m": { minutes: 15, stepMs: 60_000, points: 15 },
  "1h": { minutes: 60, stepMs: 60_000, points: 36 },
  "6h": { minutes: 360, stepMs: 600_000, points: 36 },
  "24h": { minutes: 1440, stepMs: 1_800_000, points: 48 },
  "7d": { minutes: 10080, stepMs: 3_600_000, points: 168 },
};

type DemoApiProfile = {
  apiId: string;
  reqPerMin: number;
  baseP95: number;
  gatewayMs: number;
  err5xxRate: number;
  err4xxRate: number;
  trafficDelta: number;
  ops: { operation: string; weight: number; latencyX: number; errWeight: number }[];
  codes: [number, number][];
};

const PROFILES: DemoApiProfile[] = [
  {
    apiId: "orders-api",
    reqPerMin: 703,
    baseP95: 1420,
    gatewayMs: 130,
    err5xxRate: 0.1299,
    err4xxRate: 0.0074,
    trafficDelta: -0.18,
    ops: [
      { operation: "POST /v1/orders", weight: 34, latencyX: 1.3, errWeight: 75 },
      { operation: "GET /v1/orders/{id}", weight: 30, latencyX: 0.45, errWeight: 11 },
      { operation: "GET /v1/orders", weight: 21, latencyX: 0.37, errWeight: 8 },
      { operation: "PATCH /v1/orders/{id}/status", weight: 9, latencyX: 0.64, errWeight: 4 },
      { operation: "POST /v1/orders/{id}/refund", weight: 4, latencyX: 0.79, errWeight: 1.5 },
      { operation: "DELETE /v1/orders/{id}", weight: 2, latencyX: 0.22, errWeight: 0.5 },
    ],
    codes: [
      [200, 75.4],
      [201, 10.9],
      [400, 0.46],
      [401, 0.17],
      [429, 0.11],
      [500, 9.29],
      [502, 2.65],
      [504, 1.02],
    ],
  },
  {
    apiId: "payments-api",
    reqPerMin: 316,
    baseP95: 1180,
    gatewayMs: 130,
    err5xxRate: 0.0216,
    err4xxRate: 0.005,
    trafficDelta: 0.12,
    ops: [
      { operation: "POST /v1/payments/capture", weight: 46, latencyX: 1.25, errWeight: 60 },
      { operation: "POST /v1/payments/authorize", weight: 32, latencyX: 0.95, errWeight: 30 },
      { operation: "GET /v1/payments/{id}", weight: 15, latencyX: 0.4, errWeight: 6 },
      { operation: "POST /v1/payments/refund", weight: 7, latencyX: 0.85, errWeight: 4 },
    ],
    codes: [
      [200, 94.1],
      [201, 3.24],
      [400, 0.35],
      [402, 0.15],
      [502, 1.36],
      [504, 0.8],
    ],
  },
  {
    apiId: "catalog-api",
    reqPerMin: 1590,
    baseP95: 145,
    gatewayMs: 33,
    err5xxRate: 0.00013,
    err4xxRate: 0.0019,
    trafficDelta: 0.05,
    ops: [
      { operation: "GET /v1/products", weight: 58, latencyX: 1.0, errWeight: 50 },
      { operation: "GET /v1/products/{id}", weight: 28, latencyX: 0.8, errWeight: 30 },
      { operation: "GET /v1/categories", weight: 14, latencyX: 0.65, errWeight: 20 },
    ],
    codes: [
      [200, 99.8],
      [404, 0.16],
      [429, 0.03],
      [500, 0.01],
    ],
  },
  {
    apiId: "auth-api",
    reqPerMin: 1068,
    baseP95: 110,
    gatewayMs: 28,
    err5xxRate: 0.00008,
    err4xxRate: 0.0131,
    trafficDelta: 0.02,
    ops: [
      { operation: "POST /v1/token", weight: 62, latencyX: 1.05, errWeight: 60 },
      { operation: "GET /v1/userinfo", weight: 28, latencyX: 0.75, errWeight: 25 },
      { operation: "POST /v1/token/revoke", weight: 10, latencyX: 0.9, errWeight: 15 },
    ],
    codes: [
      [200, 98.68],
      [401, 1.05],
      [403, 0.26],
      [500, 0.01],
    ],
  },
  {
    apiId: "inventory-api",
    reqPerMin: 482,
    baseP95: 185,
    gatewayMs: 35,
    err5xxRate: 0.00028,
    err4xxRate: 0.0016,
    trafficDelta: 0.01,
    ops: [
      { operation: "GET /v1/stock/{sku}", weight: 74, latencyX: 0.9, errWeight: 65 },
      { operation: "POST /v1/stock/reserve", weight: 26, latencyX: 1.25, errWeight: 35 },
    ],
    codes: [
      [200, 99.81],
      [404, 0.12],
      [409, 0.04],
      [500, 0.03],
    ],
  },
  {
    apiId: "notifications-api",
    reqPerMin: 206,
    baseP95: 210,
    gatewayMs: 35,
    err5xxRate: 0.00016,
    err4xxRate: 0.0011,
    trafficDelta: -0.04,
    ops: [
      { operation: "POST /v1/notifications/email", weight: 64, latencyX: 1.05, errWeight: 70 },
      { operation: "POST /v1/notifications/push", weight: 36, latencyX: 0.9, errWeight: 30 },
    ],
    codes: [
      [202, 99.87],
      [400, 0.11],
      [503, 0.02],
    ],
  },
];

type DemoConsumerSeed = {
  subscription: string;
  product: string;
  share: number;
  err5Rate: number;
  err4xxRate: number;
  rate429: number;
  rateAuth: number;
  p95Ms: number;
  distinctIps: number;
  topIp: string;
  apis: string[];
};

const CONSUMER_SEEDS: DemoConsumerSeed[] = [
  { subscription: "web-portal", product: "Frontend Web", share: 0.43, err5Rate: 0.0214, err4xxRate: 0.0037, rate429: 0.00011, rateAuth: 0.00034, p95Ms: 620, distinctIps: 14, topIp: "10.20.4.18", apis: ["orders-api", "catalog-api", "auth-api", "inventory-api"] },
  { subscription: "mobile-ios", product: "Mobile Apps", share: 0.26, err5Rate: 0.0268, err4xxRate: 0.0089, rate429: 0.00138, rateAuth: 0.00263, p95Ms: 740, distinctIps: 42, topIp: "198.51.100.42", apis: ["orders-api", "payments-api", "catalog-api", "auth-api"] },
  { subscription: "partner-erp", product: "B2B Partners", share: 0.17, err5Rate: 0.0322, err4xxRate: 0.0063, rate429: 0.00476, rateAuth: 0.00102, p95Ms: 1120, distinctIps: 3, topIp: "10.20.12.7", apis: ["orders-api", "payments-api", "inventory-api"] },
  { subscription: "b2b-sync", product: "B2B Partners", share: 0.09, err5Rate: 0.0086, err4xxRate: 0.0039, rate429: 0.00033, rateAuth: 0.00049, p95Ms: 390, distinctIps: 2, topIp: "10.20.12.9", apis: ["catalog-api", "inventory-api", "notifications-api"] },
  { subscription: "internal-cron", product: "Internal", share: 0.05, err5Rate: 0.0029, err4xxRate: 0.0009, rate429: 0, rateAuth: 0, p95Ms: 210, distinctIps: 1, topIp: "10.20.1.5", apis: ["orders-api", "notifications-api", "inventory-api"] },
];

type DemoRequestSeed = Omit<GatewayRequestLog, "time"> & { agoMin: number };

const REQUEST_SEEDS: DemoRequestSeed[] = [
  { agoMin: 1, apiId: "orders-api", operation: "POST /v1/orders", method: "POST", responseCode: 500, backendResponseCode: 500, totalTimeMs: 2410, backendTimeMs: 2295, gatewayTimeMs: 115, correlationId: "tr-9f8a7b6c5d4e", callerIp: "10.20.4.18", subscription: "web-checkout", product: "E-Commerce", requestSize: 1840, responseSize: 412, errorSource: "Backend", errorReason: "SqlException", errorMessage: "Execution Timeout Expired. The timeout period elapsed prior to completion of the operation." },
  { agoMin: 2, apiId: "orders-api", operation: "POST /v1/orders", method: "POST", responseCode: 502, backendResponseCode: 502, totalTimeMs: 1890, backendTimeMs: 1760, gatewayTimeMs: 130, correlationId: "tr-2a3b4c5d6e7f", callerIp: "198.51.100.42", subscription: "mobile-ios", product: "Mobile", requestSize: 1620, responseSize: 295, errorSource: "Backend", errorReason: "BadGateway", errorMessage: "Upstream connection reset by func-orders-prd while reading response headers." },
  { agoMin: 3, apiId: "payments-api", operation: "POST /v1/payments/capture", method: "POST", responseCode: 504, backendResponseCode: 504, totalTimeMs: 5012, backendTimeMs: 4920, gatewayTimeMs: 92, correlationId: "tr-8c7d6e5f4a3b", callerIp: "10.20.12.7", subscription: "partner-erp", product: "B2B Partners", requestSize: 940, responseSize: 180, errorSource: "Backend", errorReason: "GatewayTimeout", errorMessage: "Request to payment gateway timed out after 4500 ms." },
  { agoMin: 5, apiId: "orders-api", operation: "GET /v1/orders/{id}", method: "GET", responseCode: 500, backendResponseCode: 500, totalTimeMs: 1120, backendTimeMs: 1060, gatewayTimeMs: 60, correlationId: "tr-1b2c3d4e5f60", callerIp: "10.20.4.18", subscription: "web-checkout", product: "E-Commerce", requestSize: 310, responseSize: 380, errorSource: "Backend", errorReason: "RedisTimeout", errorMessage: "Timeout performing GET order:cache:9921, inst: 6, mgr: Inactive." },
  { agoMin: 6, apiId: "catalog-api", operation: "GET /v1/products", method: "GET", responseCode: 429, backendResponseCode: null, totalTimeMs: 18, backendTimeMs: 0, gatewayTimeMs: 18, correlationId: "tr-5e6f7a8b9c0d", callerIp: "198.51.100.42", subscription: "mobile-ios", product: "Mobile", requestSize: 280, responseSize: 148, errorSource: "Gateway", errorReason: "RateLimitExceeded", errorMessage: "Rate limit is exceeded. Try again in 12 seconds." },
  { agoMin: 8, apiId: "auth-api", operation: "POST /v1/token", method: "POST", responseCode: 401, backendResponseCode: null, totalTimeMs: 24, backendTimeMs: 0, gatewayTimeMs: 24, correlationId: "tr-4d5e6f7a8b9c", callerIp: "10.20.12.9", subscription: "b2b-sync", product: "B2B Partners", requestSize: 520, responseSize: 120, errorSource: "Gateway", errorReason: "Unauthorized", errorMessage: "JWT signature validation failed." },
  { agoMin: 10, apiId: "orders-api", operation: "PATCH /v1/orders/{id}/status", method: "PATCH", responseCode: 500, backendResponseCode: 500, totalTimeMs: 1450, backendTimeMs: 1360, gatewayTimeMs: 90, correlationId: "tr-7f8e9d0c1b2a", callerIp: "10.20.4.18", subscription: "web-checkout", product: "E-Commerce", requestSize: 640, responseSize: 410, errorSource: "Backend", errorReason: "SqlException", errorMessage: "Deadlock victim on table dbo.OrderItems." },
  { agoMin: 12, apiId: "payments-api", operation: "POST /v1/payments/authorize", method: "POST", responseCode: 502, backendResponseCode: 502, totalTimeMs: 1640, backendTimeMs: 1510, gatewayTimeMs: 130, correlationId: "tr-6a7b8c9d0e1f", callerIp: "10.20.12.7", subscription: "partner-erp", product: "B2B Partners", requestSize: 1120, responseSize: 240, errorSource: "Backend", errorReason: "BadGateway", errorMessage: "Upstream HTTP 502 from func-payments-prd." },
  { agoMin: 15, apiId: "catalog-api", operation: "GET /v1/products/{id}", method: "GET", responseCode: 404, backendResponseCode: 404, totalTimeMs: 42, backendTimeMs: 31, gatewayTimeMs: 11, correlationId: "tr-3c4d5e6f7a8b", callerIp: "10.20.4.18", subscription: "web-checkout", product: "E-Commerce", requestSize: 290, responseSize: 96, errorSource: null, errorReason: null, errorMessage: null },
  { agoMin: 18, apiId: "catalog-api", operation: "GET /v1/products", method: "GET", responseCode: 200, backendResponseCode: 200, totalTimeMs: 68, backendTimeMs: 52, gatewayTimeMs: 16, correlationId: "tr-0e1f2a3b4c5d", callerIp: "10.20.4.18", subscription: "web-checkout", product: "E-Commerce", requestSize: 270, responseSize: 18420, errorSource: null, errorReason: null, errorMessage: null },
  { agoMin: 21, apiId: "inventory-api", operation: "GET /v1/stock/{sku}", method: "GET", responseCode: 200, backendResponseCode: 200, totalTimeMs: 1140, backendTimeMs: 1090, gatewayTimeMs: 50, correlationId: "tr-a1b2c3d4e5f6", callerIp: "10.20.1.5", subscription: "internal-cron", product: "Internal", requestSize: 210, responseSize: 840, errorSource: null, errorReason: null, errorMessage: null },
  { agoMin: 25, apiId: "notifications-api", operation: "POST /v1/notifications/email", method: "POST", responseCode: 202, backendResponseCode: 202, totalTimeMs: 145, backendTimeMs: 118, gatewayTimeMs: 27, correlationId: "tr-b2c3d4e5f6a7", callerIp: "10.20.12.9", subscription: "b2b-sync", product: "B2B Partners", requestSize: 2450, responseSize: 64, errorSource: null, errorReason: null, errorMessage: null },
];

/** Service de métriques fictives génériques utilisé uniquement lorsque ENABLE_DEMO=true. */
export class MockService implements MetricsService {
  constructor(
    private includeActor = false,
    private getThresholds?: (apiId?: string) => HealthThresholds,
    private listApiIpOverrides?: () => { apiId: string; allowedIps: string[] }[],
  ) {}

  private thresholdsFor(apiId?: string): HealthThresholds {
    return this.getThresholds ? this.getThresholds(apiId) : DEFAULT_THRESHOLDS;
  }

  private ipTrafficScale(allowedIps?: readonly string[]): number {
    if (!allowedIps?.length) return 1;
    const matched = CONSUMER_SEEDS.filter((c) => matchesAllowedIp(c.topIp, allowedIps));
    return matched.reduce((acc, c) => acc + c.share, 0);
  }

  private classifyCodes(profile: DemoApiProfile, totalReqs: number, th: HealthThresholds) {
    let errors = 0;
    let errors4xx = 0;
    let countedReqs = 0;
    for (const [code, pct] of profile.codes) {
      const cnt = Math.round((totalReqs * pct) / 100);
      if (isIgnoredCode(code, th)) continue;
      countedReqs += cnt;
      if (isErrorCode(code, th)) errors += cnt;
      else if (isClient4xxCode(code, th)) errors4xx += cnt;
    }
    return {
      requests: Math.max(totalReqs, countedReqs),
      errors,
      errors4xx,
    };
  }

  async overview(range: RuleWindow): Promise<ApiSummary[]> {
    const { minutes } = RANGE_META[range];
    const overrideMap = new Map((this.listApiIpOverrides?.() ?? []).map((o) => [o.apiId, o.allowedIps]));

    return PROFILES.map((p) => {
      const th = this.thresholdsFor(p.apiId);
      const allowedIps = overrideMap.get(p.apiId) ?? th.allowedIps;
      const ipScale = this.ipTrafficScale(allowedIps);
      const rawReqs = Math.round(p.reqPerMin * minutes * ipScale);
      const { requests, errors, errors4xx } = this.classifyCodes(p, rawReqs, th);

      const errorRate = requests ? errors / requests : 0;
      const availability = requests ? Math.max(0, (requests - errors) / requests) : 1;
      const recentReqs = Math.round(p.reqPerMin * 5 * ipScale);
      const recentErrs = Math.round(recentReqs * errorRate);
      const baselineReqs = Math.round(recentReqs / Math.max(0.2, 1 + p.trafficDelta));

      const opHealthInput = p.ops.map((op) => {
        const opReqs = Math.round(p.reqPerMin * 15 * ipScale * (op.weight / 100));
        const opErrs = Math.round(recentErrs * 3 * (op.errWeight / 100));
        return { operation: op.operation, requests: opReqs, errors: Math.min(opReqs, opErrs) };
      });

      const h = computeHealth(
        {
          requests: recentReqs,
          errors: recentErrs,
          p95Ms: p.baseP95,
          baselineRequests: baselineReqs,
          operations: opHealthInput,
          // Référence de démo pour les seuils dynamiques : trafic habituel, latence et erreurs « normales ».
          reference: { requests: Math.round(p.reqPerMin * 120), errors: Math.round(p.reqPerMin * 120 * 0.002), p95Ms: Math.round(p.baseP95 * 0.8) },
        },
        th,
      );

      const sparkline = Array.from({ length: 24 }, (_, idx) => {
        const wave = 0.85 + Math.sin((idx + p.apiId.length) * 0.6) * 0.15;
        const drop = p.apiId === "orders-api" && idx >= 18 ? 0.72 : 1;
        return Math.max(1, Math.round(p.reqPerMin * 2.5 * ipScale * wave * drop));
      });

      return {
        apiId: p.apiId,
        requests,
        errors4xx,
        errors,
        errorRate,
        availability,
        p50Ms: Math.round(p.baseP95 * 0.28),
        p95Ms: p.baseP95,
        p99Ms: Math.round(p.baseP95 * 1.85),
        backendP95Ms: Math.max(0, p.baseP95 - p.gatewayMs),
        gatewayP95Ms: p.gatewayMs,
        trafficDelta: requests ? p.trafficDelta : null,
        sparkline,
        health: h.health,
        healthReason: h.reason,
        ...(h.failingOperations ? { failingOperations: h.failingOperations } : {}),
      };
    });
  }

  async timeseries(apiId: string, range: Range): Promise<TimePoint[]> {
    const p = PROFILES.find((x) => x.apiId === apiId) ?? PROFILES[0]!;
    const { stepMs, points } = RANGE_META[range];
    const th = this.thresholdsFor(apiId);
    const ipScale = this.ipTrafficScale(th.allowedIps);
    const nowMs = Date.now();
    const stepMin = stepMs / 60_000;

    return Array.from({ length: points }, (_, idx) => {
      const t = new Date(nowMs - (points - 1 - idx) * stepMs).toISOString();
      const wave = 0.9 + Math.sin(idx * 0.55) * 0.12;
      const inSpike = idx >= Math.floor(points * 0.78);
      const reqs = Math.round(p.reqPerMin * stepMin * ipScale * wave * (p.apiId === "orders-api" && inSpike ? 0.82 : 1));
      const spikeFactor = p.apiId === "orders-api" ? (inSpike ? 2.4 : 0.12) : p.apiId === "payments-api" && inSpike ? 1.8 : 1;
      const classified = this.classifyCodes(p, reqs, th);
      const errors = Math.min(reqs, Math.round(classified.errors * spikeFactor));
      const p95Ms = Math.round(
        p.baseP95 * (p.apiId === "orders-api" || p.apiId === "payments-api" ? (inSpike ? 1.05 : 0.22) : 0.9 + (idx % 4) * 0.05),
      );
      const gatewayP95Ms = Math.min(p95Ms, p.gatewayMs);

      return {
        t,
        requests: reqs,
        errors4xx: classified.errors4xx,
        errors,
        p95Ms,
        p50Ms: Math.round(p95Ms * 0.28),
        backendP95Ms: Math.max(0, p95Ms - gatewayP95Ms),
        gatewayP95Ms,
      };
    });
  }

  async timeseriesOffset(apiId: string, range: Range, offsetDays: 1 | 7): Promise<TimePoint[]> {
    const base = await this.timeseries(apiId, range);
    const factor = offsetDays === 7 ? 0.94 : 1.06;
    return base.map((pt) => ({
      ...pt,
      requests: Math.round(pt.requests * factor),
      errors: Math.max(0, Math.round(pt.errors * 0.25)),
      errors4xx: Math.max(0, Math.round(pt.errors4xx * 0.9)),
      p95Ms: Math.round(pt.p95Ms * 0.55),
      backendP95Ms: pt.backendP95Ms ? Math.round(pt.backendP95Ms * 0.52) : undefined,
    }));
  }

  async operations(apiId: string, range: RuleWindow): Promise<OperationSummary[]> {
    const p = PROFILES.find((x) => x.apiId === apiId) ?? PROFILES[0]!;
    const { minutes } = RANGE_META[range];
    const th = this.thresholdsFor(apiId);
    const ipScale = this.ipTrafficScale(th.allowedIps);
    const total = this.classifyCodes(p, Math.round(p.reqPerMin * minutes * ipScale), th);

    return p.ops.map((op) => {
      const requests = Math.round(total.requests * (op.weight / 100));
      const errors = Math.min(requests, Math.round(total.errors * (op.errWeight / 100)));
      const errors4xx = Math.min(requests, Math.round(total.errors4xx * (op.weight / 100)));
      const p95Ms = Math.round(p.baseP95 * op.latencyX);
      const gatewayP95Ms = Math.min(p95Ms, p.gatewayMs);
      return {
        operation: op.operation,
        requests,
        errors4xx,
        errors,
        errorRate: requests ? errors / requests : 0,
        p95Ms,
        backendP95Ms: Math.max(0, p95Ms - gatewayP95Ms),
        gatewayP95Ms,
      };
    });
  }

  async statusCodes(apiId: string, range: RuleWindow): Promise<StatusCount[]> {
    const p = PROFILES.find((x) => x.apiId === apiId) ?? PROFILES[0]!;
    const { minutes } = RANGE_META[range];
    const th = this.thresholdsFor(apiId);
    const ipScale = this.ipTrafficScale(th.allowedIps);
    const totalReqs = Math.round(p.reqPerMin * minutes * ipScale);
    return p.codes
      .map(([code, pct]) => ({ code, count: Math.round((totalReqs * pct) / 100) }))
      .filter((x) => x.count > 0);
  }

  async consumers(range: RuleWindow, apiId?: string): Promise<ConsumerSummary[]> {
    const { minutes } = RANGE_META[range];
    const th = this.thresholdsFor(apiId);
    const baseRate = apiId
      ? PROFILES.find((p) => p.apiId === apiId)?.reqPerMin ?? 400
      : PROFILES.reduce((acc, p) => acc + p.reqPerMin, 0);
    const totalReqs = Math.round(baseRate * minutes);

    const eligible = CONSUMER_SEEDS.filter(
      (c) => (!apiId || c.apis.includes(apiId)) && matchesAllowedIp(c.topIp, th.allowedIps),
    );
    const shareSum = eligible.reduce((acc, c) => acc + c.share, 0) || 1;

    return eligible.map((c) => {
      const requests = Math.round(totalReqs * c.share);
      const errors = Math.round(requests * c.err5Rate);
      const errors4xx = Math.round(requests * c.err4xxRate);
      return {
        subscription: c.subscription,
        product: c.product,
        requests,
        share: c.share / shareSum,
        errors,
        errors4xx,
        errors429: Math.round(requests * c.rate429),
        errorsAuth: Math.round(requests * c.rateAuth),
        errorRate: requests ? errors / requests : 0,
        p95Ms: c.p95Ms,
        distinctIps: c.distinctIps,
        topIp: c.topIp,
      };
    });
  }

  async changes(range: RuleWindow): Promise<ChangesResult> {
    const cutoff = Date.now() - RANGE_META[range].minutes * 60_000;
    const raw: (ChangeEvent & { agoMin: number })[] = [
      { agoMin: 28, id: "chg-1", time: "", kind: "deployment", status: "succeeded", resourceType: "function_app", resource: "func-orders-prd", slot: "production", apiId: null, operation: "Microsoft.Web/sites/deployments/write", actor: "deploy-pipeline@example.com" },
      { agoMin: 52, id: "chg-2", time: "", kind: "config", status: "succeeded", resourceType: "function_app", resource: "func-payments-prd", slot: "production", apiId: null, operation: "Microsoft.Web/sites/config/write", actor: "bob@example.com" },
      { agoMin: 140, id: "chg-3", time: "", kind: "api_change", status: "succeeded", resourceType: "apim", resource: "apim-gateway-prd", slot: null, apiId: "orders-api", operation: "Microsoft.ApiManagement/service/apis/policies/write", actor: "alice@example.com" },
      { agoMin: 260, id: "chg-4", time: "", kind: "slot_swap", status: "failed", resourceType: "function_app", resource: "func-orders-prd", slot: "staging", apiId: null, operation: "Microsoft.Web/sites/slots/slotsswap/action", actor: "deploy-pipeline@example.com" },
      { agoMin: 410, id: "chg-5", time: "", kind: "restart", status: "succeeded", resourceType: "function_app", resource: "func-payments-prd", slot: null, apiId: null, operation: "Microsoft.Web/sites/restart/action", actor: "bob@example.com" },
      { agoMin: 720, id: "chg-6", time: "", kind: "api_change", status: "succeeded", resourceType: "apim", resource: "apim-gateway-prd", slot: null, apiId: "catalog-api", operation: "Microsoft.ApiManagement/service/apis/write", actor: "alice@example.com" },
    ];

    const events = raw
      .map(({ agoMin, actor, ...rest }) => ({
        ...rest,
        time: new Date(Date.now() - agoMin * 60_000).toISOString(),
        ...(this.includeActor && actor ? { actor } : {}),
      }))
      .filter((e) => Date.parse(e.time) >= cutoff);

    return { available: true, events };
  }

  async backend(apps: FunctionAppRef[], range: RuleWindow): Promise<FunctionAppBackend[]> {
    const { minutes } = RANGE_META[range];
    const nowMs = Date.now();

    return apps.map((app) => {
      const n = app.name.toLowerCase();
      if (n.includes("unreachable")) {
        return failedBackend(app.name, "Application Insights inaccessible");
      }

      const isOrders = n.includes("orders");
      const isPayments = n.includes("payments");
      const reqs = Math.round((isOrders ? 700 : isPayments ? 315 : 950) * minutes);
      const failed = Math.round(reqs * (isOrders ? 0.1266 : isPayments ? 0.0216 : 0.0002));
      const p95Ms = isOrders ? 1290 : isPayments ? 1050 : 125;

      const topExceptions = isOrders
        ? [
            { type: "Microsoft.Data.SqlClient.SqlException", count: Math.max(12, Math.round(failed * 0.62)), lastAt: new Date(nowMs - 60_000).toISOString(), where: "OrdersRepository.CreateOrderAsync" },
            { type: "System.Threading.Tasks.TaskCanceledException", count: Math.max(4, Math.round(failed * 0.23)), lastAt: new Date(nowMs - 120_000).toISOString(), where: "PaymentGatewayClient.AuthorizeAsync" },
            { type: "StackExchange.Redis.RedisTimeoutException", count: Math.max(2, Math.round(failed * 0.09)), lastAt: new Date(nowMs - 240_000).toISOString(), where: "StockLockService.AcquireAsync" },
          ]
        : isPayments
          ? [{ type: "System.Net.Http.HttpRequestException", count: Math.max(5, failed), lastAt: new Date(nowMs - 180_000).toISOString(), where: "StripeClient.CaptureAsync" }]
          : [];

      const topFunctions = isOrders
        ? [
            { name: "CreateOrder", requests: Math.round(reqs * 0.34), failed: Math.round(failed * 0.75), p95Ms: 1710 },
            { name: "GetOrderById", requests: Math.round(reqs * 0.3), failed: Math.round(failed * 0.11), p95Ms: 560 },
            { name: "ListOrders", requests: Math.round(reqs * 0.21), failed: Math.round(failed * 0.08), p95Ms: 455 },
            { name: "UpdateOrderStatus", requests: Math.round(reqs * 0.09), failed: Math.round(failed * 0.04), p95Ms: 820 },
          ]
        : isPayments
          ? [
              { name: "CapturePayment", requests: Math.round(reqs * 0.46), failed: Math.round(failed * 0.6), p95Ms: 1480 },
              { name: "AuthorizePayment", requests: Math.round(reqs * 0.32), failed: Math.round(failed * 0.3), p95Ms: 1090 },
            ]
          : [
              { name: "ListProducts", requests: Math.round(reqs * 0.6), failed, p95Ms: 130 },
              { name: "GetProduct", requests: Math.round(reqs * 0.4), failed: 0, p95Ms: 95 },
            ];

      const topDependencies: DependencySummary[] = isOrders
        ? [
            { name: "sql-core-prd / orders-db", type: "SQL", target: "sql-core-prd.database.windows.net", count: Math.round(reqs * 1.15), failed: Math.round(failed * 0.6), p95Ms: 980 },
            { name: "POST https://api.stripe.com/v1/charges", type: "HTTP", target: "api.stripe.com", count: Math.round(reqs * 0.34), failed: Math.round(failed * 0.22), p95Ms: 1420 },
            { name: "redis-cache-prd:6380", type: "Redis", target: "redis-cache-prd.redis.cache.windows.net", count: Math.round(reqs * 2.3), failed: Math.round(failed * 0.08), p95Ms: 84 },
          ]
        : isPayments
          ? [
              { name: "POST https://api.stripe.com/v1/captures", type: "HTTP", target: "api.stripe.com", count: reqs, failed, p95Ms: 1210 },
              { name: "sb-events-prd", type: "ServiceBus", target: "sb-events-prd.servicebus.windows.net", count: Math.round(reqs * 0.8), failed: 0, p95Ms: 42 },
            ]
          : [{ name: "redis-cache-prd:6380", type: "Redis", target: "redis-cache-prd.redis.cache.windows.net", count: reqs, failed: 0, p95Ms: 28 }];

      const hostEvents: HostEvent[] = isOrders
        ? [
            { time: new Date(nowMs - 28 * 60_000).toISOString(), kind: "start", detail: "Host started after deployment", instance: "inst-8f2a1" },
            { time: new Date(nowMs - 22 * 60_000).toISOString(), kind: "scale", detail: "Scaled out 4 → 6 instances", instance: "inst-9c4b2" },
          ]
        : [];

      const series = Array.from({ length: 24 }, (_, idx) => {
        const spike = idx >= 18;
        return {
          t: new Date(nowMs - (23 - idx) * 15 * 60_000).toISOString(),
          requests: Math.round(reqs / 24),
          failed: Math.round((failed / 24) * (isOrders || isPayments ? (spike ? 2.4 : 0.2) : 1)),
          exceptions: Math.round((failed / 26) * (isOrders || isPayments ? (spike ? 2.4 : 0.2) : 1)),
        };
      });

      return {
        name: app.name,
        ok: true,
        requests: reqs,
        failed,
        failureRate: reqs ? failed / reqs : 0,
        p50Ms: Math.round(p95Ms * 0.22),
        p95Ms,
        p99Ms: Math.round(p95Ms * 2.05),
        instances: isOrders ? 6 : isPayments ? 3 : 4,
        hostStarts: isOrders ? 3 : 1,
        exceptions: topExceptions.reduce((acc, e) => acc + e.count, 0),
        topExceptions,
        topFunctions,
        topDependencies,
        hostEvents,
        series,
      };
    });
  }

  async requests(range: Range, filter: RequestFilter): Promise<GatewayRequestLog[]> {
    const cutoff = Date.now() - RANGE_META[range].minutes * 60_000;
    const fromMs = filter.from ? Date.parse(filter.from) : NaN;
    const toMs = filter.to ? Date.parse(filter.to) : NaN;
    const status = filter.status ?? "errors";
    const needle = filter.q?.trim().toLowerCase() ?? "";
    const methodFilter = filter.method?.trim().toUpperCase();
    const subFilter = filter.subscription?.trim().toLowerCase();
    const th = this.thresholdsFor(filter.apiId);
    const overrideMap = new Map((this.listApiIpOverrides?.() ?? []).map((o) => [o.apiId, o.allowedIps]));

    return REQUEST_SEEDS.map(({ agoMin, ...r }) => ({
      ...r,
      time: new Date(Date.now() - agoMin * 60_000).toISOString(),
    }))
      .filter((r) => {
        const ts = Date.parse(r.time);
        if (Number.isFinite(fromMs)) {
          if (ts < fromMs) return false;
        } else if (ts < cutoff) {
          return false;
        }
        if (Number.isFinite(toMs) && ts > toMs) return false;
        return true;
      })
      .filter((r) => !filter.apiId || r.apiId === filter.apiId)
      .filter((r) => !methodFilter || r.method.toUpperCase() === methodFilter)
      .filter((r) => filter.code === undefined || r.responseCode === filter.code)
      .filter((r) => filter.minMs === undefined || r.totalTimeMs >= filter.minMs)
      .filter((r) => !subFilter || (r.subscription ?? "(sans abonnement)").toLowerCase() === subFilter)
      .filter((r) => matchesAllowedIp(r.callerIp, overrideMap.get(r.apiId) ?? th.allowedIps))
      .filter((r) => {
        if (filter.code !== undefined) return true;
        const apiTh = this.thresholdsFor(r.apiId);
        if (status === "all") return true;
        if (isIgnoredCode(r.responseCode, apiTh)) return false;
        if (status === "errors") return isErrorCode(r.responseCode, apiTh) || isClient4xxCode(r.responseCode, apiTh);
        if (status === "5xx") return isErrorCode(r.responseCode, apiTh);
        if (status === "4xx") return isClient4xxCode(r.responseCode, apiTh);
        if (status === "slow") return r.totalTimeMs >= 1000;
        return true;
      })
      .filter(
        (r) =>
          !needle ||
          r.correlationId.toLowerCase().includes(needle) ||
          r.operation.toLowerCase().includes(needle) ||
          (r.callerIp ?? "").toLowerCase().includes(needle) ||
          (r.subscription ?? "").toLowerCase().includes(needle) ||
          (r.errorReason ?? "").toLowerCase().includes(needle) ||
          (r.errorMessage ?? "").toLowerCase().includes(needle),
      )
      .slice(0, filter.limit ?? 100);
  }

  async trace(correlationId: string, apps: FunctionAppRef[]): Promise<TraceResult> {
    const seed = REQUEST_SEEDS.find((r) => r.correlationId === correlationId) ?? REQUEST_SEEDS[0]!;
    const req: GatewayRequestLog = {
      ...seed,
      correlationId,
      time: new Date(Date.now() - seed.agoMin * 60_000).toISOString(),
    };
    const appName = apps[0]?.name ?? (req.apiId === "payments-api" ? "func-payments-prd" : "func-orders-prd");
    const ok = req.responseCode < 400;

    const spans: TraceSpan[] = [
      { id: "sp-1", source: "apim", name: `APIM Gateway · ${req.operation}`, target: "apim-gateway-prd", type: "Gateway", offsetMs: 0, durationMs: req.totalTimeMs, statusCode: req.responseCode, ok, detail: "Inbound policy + backend forward" },
      ...(req.backendTimeMs > 0
        ? [
            { id: "sp-2", source: "function_app" as const, name: `${appName} · Handler`, target: appName, type: "Azure Function", offsetMs: Math.round(req.gatewayTimeMs * 0.4), durationMs: req.backendTimeMs, statusCode: req.backendResponseCode, ok, detail: req.errorMessage ?? "Execution completed" },
            { id: "sp-3", source: "dependency" as const, name: "Redis GET cache:lookup", target: "redis-cache-prd:6380", type: "Redis", offsetMs: Math.round(req.gatewayTimeMs * 0.5) + 15, durationMs: 42, statusCode: 200, ok: true, detail: "Cache hit" },
            { id: "sp-4", source: "dependency" as const, name: "SQL Query dbo.Orders", target: "sql-core-prd.database.windows.net", type: "SQL", offsetMs: Math.round(req.gatewayTimeMs * 0.5) + 80, durationMs: Math.max(120, Math.round(req.backendTimeMs * 0.72)), statusCode: ok ? 200 : 500, ok, detail: req.errorReason ?? "Query OK" },
          ]
        : []),
    ];

    return {
      correlationId,
      found: true,
      request: req,
      spans,
      exceptions: ok
        ? []
        : [{ time: req.time, type: req.errorReason ?? "Exception", where: `${appName}.Handler`, app: appName }],
      linkedApps: apps.map((a) => a.name),
    };
  }

  demoIncidents(): IncidentDto[] {
    const t = (agoMin: number) => new Date(Date.now() - agoMin * 60_000).toISOString();
    const base = { acknowledgedAt: null, acknowledgedBy: null, resolvedBy: null };
    return [
      { id: "demo-inc-1", connectionId: "demo", apiId: "orders-api", health: "down", reason: "operation_errors", startedAt: t(24), resolvedAt: null, ...base },
      { id: "demo-inc-2", connectionId: "demo", apiId: "payments-api", health: "degraded", reason: "latency", startedAt: t(46), resolvedAt: null, ...base },
      { id: "demo-inc-3", connectionId: "demo", apiId: "orders-api", health: "degraded", reason: "errors", startedAt: t(18 * 60), resolvedAt: t(17 * 60 + 15), ...base },
      { id: "demo-inc-4", connectionId: "demo", apiId: "catalog-api", health: "degraded", reason: "latency", startedAt: t(42 * 60), resolvedAt: t(41 * 60 + 40), ...base },
      { id: "demo-inc-5", connectionId: "demo", apiId: "auth-api", health: "down", reason: "traffic_drop", startedAt: t(78 * 60), resolvedAt: t(77 * 60 + 30), ...base },
      { id: "demo-inc-6", connectionId: "demo", apiId: "payments-api", health: "down", reason: "errors", startedAt: t(110 * 60), resolvedAt: t(109 * 60 + 10), ...base },
    ];
  }
}
