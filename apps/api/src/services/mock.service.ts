import { failedBackend } from "../backend.js";
import { BASELINE_OFFSET_MIN, computeHealth, DEFAULT_THRESHOLDS, HEALTH_WINDOW_MIN, MIN_BASELINE_REQUESTS, OP_HEALTH_WINDOW_MIN, type HealthThresholds } from "../health.js";
import { isClient4xxCode, isErrorCode, isIgnoredCode } from "../httpCodes.js";
import type { IncidentDto } from "../incidents.js";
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
  StatusCount,
  TimePoint,
  TraceResult,
  TraceSpan,
} from "../types.js";

// Mock calé sur l'extrait réel de 24 h (~400 k requêtes) avec les vrais noms d'API et d'opérations.

const POINTS: Record<Range, { n: number; stepMs: number }> = {
  "1h": { n: 60, stepMs: 60_000 },
  "6h": { n: 72, stepMs: 300_000 },
  "24h": { n: 96, stepMs: 900_000 },
  "7d": { n: 168, stepMs: 3_600_000 },
};

const MIN = 60_000;
const HOUR = 3_600_000;

type Incident = {
  startAgoMs: number;
  endAgoMs: number;
  add5xx: number; // taux de 5xx ajouté
  add4xx: number;
  latencyX: number;
  trafficX: number; // multiplicateur de trafic (0 = silence total)
};
const incident = (i: Partial<Incident> & Pick<Incident, "startAgoMs" | "endAgoMs">): Incident => ({
  add5xx: 0,
  add4xx: 0,
  latencyX: 1,
  trafficX: 1,
  ...i,
});

type Operation = { name: string; weight: number; latencyX: number; errWeight: number };
type Profile = {
  reqPerMin: number; // trafic moyen sur 24 h
  baseP95: number;
  gatewayMs: number; // overhead APIM moyen
  rate4xx: number;
  rate5xx: number;
  split4xx: [number, number][];
  split5xx: [number, number][];
  ops: Operation[];
  incidents: Incident[];
};

const SPLIT_2XX: [number, number][] = [[200, 96], [201, 3], [204, 1]];
const SPLIT_4XX: [number, number][] = [[400, 10], [401, 10], [404, 75], [422, 5]];
const SPLIT_5XX: [number, number][] = [[500, 85], [502, 5], [503, 5], [504, 5]];

const HOURLY = [
  0.45, 0.23, 0.17, 0.21, 0.16, 0.18, 0.41, 0.58, 0.97, 1.4, 1.68, 1.49,
  1.35, 1.35, 1.78, 1.84, 1.88, 1.51, 1.51, 1.34, 0.97, 1.01, 0.84, 0.68,
];

const PROFILES: Record<string, Profile> = {
  "gl-api": {
    reqPerMin: 300,
    baseP95: 380,
    gatewayMs: 18,
    rate4xx: 0.0004,
    rate5xx: 0.004,
    split4xx: SPLIT_4XX,
    split5xx: SPLIT_5XX,
    ops: [
      { name: "GET ComptesClientsTiers", weight: 38, latencyX: 0.7, errWeight: 1 },
      { name: "GET InfosCompteClient", weight: 11.6, latencyX: 1.1, errWeight: 400 },
      { name: "GET LotsCompteClient", weight: 11.4, latencyX: 0.9, errWeight: 1 },
      { name: "GET InfosGroupeImmo", weight: 10.8, latencyX: 0.8, errWeight: 1 },
      { name: "GET InfosTiers", weight: 8.3, latencyX: 0.9, errWeight: 1 },
      { name: "GET DetailsSolde", weight: 6.4, latencyX: 1.2, errWeight: 1 },
      { name: "GET Facturations", weight: 6.2, latencyX: 0.9, errWeight: 1 },
      { name: "GET AttestationAssuranceLast", weight: 3.7, latencyX: 1.4, errWeight: 1 },
      { name: "GET TiersCompteClient", weight: 2.9, latencyX: 1.0, errWeight: 1 },
      { name: "GET EligibiliteDoc", weight: 0.7, latencyX: 1.1, errWeight: 1 },
    ],
    incidents: [
      incident({ startAgoMs: 4 * HOUR, endAgoMs: 3.5 * HOUR, add5xx: 0.15, latencyX: 1.5 }),
      incident({ startAgoMs: 3.5 * HOUR, endAgoMs: 1.5 * HOUR, trafficX: 0.05, add5xx: 0.02 }),
    ],
  },
  "p-le-dev-attestation-d-assurance": {
    reqPerMin: 9,
    baseP95: 170,
    gatewayMs: 14,
    rate4xx: 0.0005,
    rate5xx: 0.0001,
    split4xx: [[401, 50], [422, 50]],
    split5xx: SPLIT_5XX,
    ops: [
      { name: "GET comptes-clients-attestation-assurance-en-attente", weight: 85, latencyX: 0.9, errWeight: 1 },
      { name: "POST nouvelle-attestation-assurance", weight: 15, latencyX: 1.8, errWeight: 3 },
    ],
    incidents: [incident({ startAgoMs: 15 * MIN, endAgoMs: 0, trafficX: 0.03, add4xx: 0.15 })],
  },
  "p-le-dev-documents-locataires": {
    reqPerMin: 4,
    baseP95: 150,
    gatewayMs: 16,
    rate4xx: 0,
    rate5xx: 0.0001,
    split4xx: SPLIT_4XX,
    split5xx: [[500, 30], [502, 20], [503, 50]],
    ops: [
      { name: "GET lister-les-documents-d-un-client", weight: 70, latencyX: 0.9, errWeight: 1 },
      { name: "GET t-l-charger-le-document-d-un-client", weight: 30, latencyX: 1.2, errWeight: 2 },
    ],
    incidents: [incident({ startAgoMs: 10 * MIN, endAgoMs: 0, add5xx: 0.55, latencyX: 1.6 })],
  },
  _unresolved: {
    reqPerMin: 0.026,
    baseP95: 5,
    gatewayMs: 5,
    rate4xx: 1,
    rate5xx: 0,
    split4xx: [[404, 100]],
    split5xx: SPLIT_5XX,
    ops: [{ name: "GET (non résolue)", weight: 1, latencyX: 1, errWeight: 1 }],
    incidents: [],
  },
};

const RANGE_MS: Record<Range, number> = { "1h": HOUR, "6h": 6 * HOUR, "24h": 24 * HOUR, "7d": 7 * 24 * HOUR };

type MockChange = Omit<ChangeEvent, "id" | "time" | "slot" | "apiId" | "status"> &
  Partial<Pick<ChangeEvent, "slot" | "apiId" | "status">> & { agoMs: number };
const MOCK_CHANGES: MockChange[] = [
  { agoMs: 12 * MIN, kind: "deployment", resourceType: "function_app", resource: "func-documents-prd", operation: "MICROSOFT.WEB/SITES/SOURCECONTROLS/WRITE" },
  { agoMs: 16 * MIN, kind: "api_change", resourceType: "apim", resource: "apim-prd", apiId: "p-le-dev-attestation-d-assurance", operation: "MICROSOFT.APIMANAGEMENT/SERVICE/APIS/RELEASES/WRITE" },
  { agoMs: 4 * HOUR + 10 * MIN, kind: "api_change", resourceType: "apim", resource: "apim-prd", apiId: "gl-api", operation: "MICROSOFT.APIMANAGEMENT/SERVICE/APIS/POLICIES/WRITE" },
  { agoMs: 3 * HOUR + 50 * MIN, kind: "config", resourceType: "function_app", resource: "func-snowflake-prd", operation: "MICROSOFT.WEB/SITES/CONFIG/WRITE" },
  { agoMs: 26 * HOUR, kind: "slot_swap", resourceType: "function_app", resource: "func-snowflake-prd", slot: "staging", operation: "MICROSOFT.WEB/SITES/SLOTS/SLOTSSWAP/ACTION" },
  { agoMs: 2 * 24 * HOUR, kind: "deployment", resourceType: "function_app", resource: "func-snowflake-prd", operation: "MICROSOFT.WEB/SITES/SOURCECONTROLS/WRITE" },
  { agoMs: 3 * 24 * HOUR, kind: "restart", resourceType: "function_app", resource: "func-documents-prd", operation: "MICROSOFT.WEB/SITES/RESTART/ACTION" },
  { agoMs: 5 * 24 * HOUR, kind: "deployment", resourceType: "function_app", resource: "func-documents-prd", status: "failed", operation: "MICROSOFT.WEB/SITES/SOURCECONTROLS/WRITE" },
];

const APP_API: Record<string, string> = {
  "func-snowflake-prd": "gl-api",
  "func-documents-prd": "p-le-dev-documents-locataires",
  "func-attestation-prd": "p-le-dev-attestation-d-assurance",
};
const API_APP: Record<string, string> = {
  "gl-api": "func-snowflake-prd",
  "p-le-dev-documents-locataires": "func-documents-prd",
  "p-le-dev-attestation-d-assurance": "func-attestation-prd",
};

const APP_EXCEPTIONS: Record<string, [type: string, where: string, weight: number][]> = {
  "gl-api": [
    ["System.Net.Http.HttpRequestException", "GetInfosCompteClient", 70],
    ["Microsoft.Azure.WebJobs.Script.Workers.Rpc.RpcException", "Invoke", 30],
  ],
  "p-le-dev-documents-locataires": [
    ["System.TimeoutException", "ListerDocumentsClient", 65],
    ["Azure.RequestFailedException", "TelechargerDocumentClient", 35],
  ],
  "p-le-dev-attestation-d-assurance": [["System.InvalidOperationException", "NouvelleAttestationAssurance", 100]],
};

type MockDepSpec = { name: string; type: string; target: string; shareRatio: number; failRatio: number; p95Ms: number };
const APP_DEPS: Record<string, MockDepSpec[]> = {
  "func-snowflake-prd": [
    { name: "Snowflake · DW_GL", type: "SQL", target: "eu-west.snowflakecomputing.com", shareRatio: 0.72, failRatio: 0.45, p95Ms: 145 },
    { name: "Azure SQL · gl-db", type: "SQL", target: "sql-gl-prd.database.windows.net", shareRatio: 0.45, failRatio: 0.15, p95Ms: 42 },
    { name: "Redis Cache · gl-cache", type: "Cache", target: "redis-gl-prd.redis.cache.windows.net", shareRatio: 0.9, failRatio: 0.01, p95Ms: 6 },
  ],
  "func-documents-prd": [
    { name: "PDF Renderer Service", type: "HTTP", target: "pdf-render.internal.corp", shareRatio: 0.65, failRatio: 0.9, p95Ms: 680 },
    { name: "Azure Blob · docs-prd", type: "Azure Blob", target: "stdocsprd.blob.core.windows.net", shareRatio: 1.0, failRatio: 0.1, p95Ms: 58 },
  ],
  "func-attestation-prd": [
    { name: "Azure SQL · attestations-db", type: "SQL", target: "sql-att-prd.database.windows.net", shareRatio: 0.85, failRatio: 0.2, p95Ms: 65 },
    { name: "Service Bus · attestations-q", type: "Queue", target: "sb-att-prd.servicebus.windows.net", shareRatio: 0.25, failRatio: 0, p95Ms: 24 },
  ],
};

const DEFAULT_PROFILE = PROFILES["p-le-dev-documents-locataires"]!;

function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
}
const hash = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);

function share(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, w) => a + w, 0);
  if (total <= 0 || sum <= 0) return weights.map(() => 0);
  const out = weights.map((w) => Math.floor((total * w) / sum));
  const biggest = weights.indexOf(Math.max(...weights));
  out[biggest]! += total - out.reduce((a, v) => a + v, 0);
  return out;
}

function distribute(total: number, split: [number, number][]): StatusCount[] {
  const counts = share(total, split.map(([, w]) => w));
  return split.map(([code], i) => ({ code, count: counts[i]! })).filter((s) => s.count > 0);
}

function seasonality(t0: number): number {
  const h = (((t0 / HOUR) % 24) + 1 + 24) % 24;
  const i = Math.floor(h);
  return HOURLY[i]! * (1 - (h - i)) + HOURLY[(i + 1) % 24]! * (h - i);
}

const stoch = (x: number, rand: () => number) => Math.floor(x + rand());

type RawBucket = {
  t: string;
  requests: number;
  raw4xx: number;
  raw5xx: number;
  p50Ms: number;
  p95Ms: number;
  backendP95Ms: number;
  gatewayP95Ms: number;
};

function rawBucket(apiId: string, p: Profile, t0: number, stepMs: number, now: number): RawBucket {
  const rand = rng((hash(apiId) + Math.imul(Math.floor(t0 / stepMs), 2654435761)) >>> 0);
  rand();
  rand();
  const age = now - t0;
  const inc = p.incidents.find((i) => age >= i.endAgoMs && age < i.startAgoMs);

  const expected = p.reqPerMin * seasonality(t0) * (stepMs / MIN) * (inc?.trafficX ?? 1) * (0.85 + rand() * 0.3);
  const requests = stoch(expected, rand);
  const rate5xx = Math.min(1, p.rate5xx * (0.5 + rand()) + (inc?.add5xx ?? 0));
  const rate4xx = Math.min(1, p.rate4xx * (0.5 + rand()) + (inc?.add4xx ?? 0));
  const raw5xx = Math.min(requests, stoch(requests * rate5xx, rand));
  const raw4xx = Math.min(requests - raw5xx, stoch(requests * rate4xx, rand));
  const p95Ms = Math.round(p.baseP95 * (0.8 + rand() * 0.5) * (inc?.latencyX ?? 1));
  const gatewayP95Ms = apiId === "_unresolved" ? p95Ms : Math.min(p95Ms, Math.round(p.gatewayMs * (0.8 + rand() * 0.4)));
  const backendP95Ms = Math.max(0, p95Ms - gatewayP95Ms);
  const p50Ms = Math.max(2, Math.round(p95Ms * 0.56));
  return { t: new Date(t0).toISOString(), requests, raw4xx, raw5xx, p50Ms, p95Ms, backendP95Ms, gatewayP95Ms };
}

function classifyBucket(b: RawBucket, p: Profile, th: HealthThresholds): TimePoint {
  let errors = 0;
  let errors4xx = 0;
  if (b.raw5xx > 0) {
    const counts = share(b.raw5xx, p.split5xx.map(([, w]) => w));
    p.split5xx.forEach(([code], i) => {
      const c = counts[i]!;
      if (isErrorCode(code, th)) errors += c;
      else if (isClient4xxCode(code, th)) errors4xx += c;
    });
  }
  if (b.raw4xx > 0) {
    const counts = share(b.raw4xx, p.split4xx.map(([, w]) => w));
    p.split4xx.forEach(([code], i) => {
      const c = counts[i]!;
      if (isErrorCode(code, th)) errors += c;
      else if (isClient4xxCode(code, th)) errors4xx += c;
    });
  }
  return {
    t: b.t,
    requests: b.requests,
    errors4xx,
    errors,
    p50Ms: b.p50Ms,
    p95Ms: b.p95Ms,
    backendP95Ms: b.backendP95Ms,
    gatewayP95Ms: b.gatewayP95Ms,
  };
}

function weighted(pts: TimePoint[], key: "p95Ms" | "p50Ms" | "backendP95Ms" | "gatewayP95Ms"): number {
  const total = pts.reduce((a, p) => a + p.requests, 0);
  return total ? Math.round(pts.reduce((a, p) => a + (p[key] ?? 0) * p.requests, 0) / total) : 0;
}

const sum = (pts: TimePoint[], k: "requests" | "errors" | "errors4xx") => pts.reduce((a, p) => a + p[k], 0);

function downsample(values: number[], target = 14): number[] {
  if (values.length <= target) return values;
  const step = values.length / target;
  return Array.from({ length: target }, (_, i) => {
    const start = Math.floor(i * step);
    const end = Math.max(start + 1, Math.floor((i + 1) * step));
    const slice = values.slice(start, end);
    return Math.round(slice.reduce((a, v) => a + v, 0) / slice.length);
  });
}

// Fabrique un UUID déterministe lisible pour les logs de démo.
function mockUuid(seedStr: string): string {
  const h1 = hash(seedStr).toString(16).padStart(8, "0");
  const h2 = hash(seedStr + "b").toString(16).padStart(8, "0");
  const h3 = hash(seedStr + "c").toString(16).padStart(8, "0");
  const h4 = hash(seedStr + "d").toString(16).padStart(8, "0");
  return `${h1}-${h2.slice(0, 4)}-4${h2.slice(5, 8)}-a${h3.slice(1, 4)}-${h3.slice(4, 8)}${h4}`;
}

export class MockService implements MetricsService {
  constructor(
    private includeActor = false,
    private getThresholds: (apiId?: string) => HealthThresholds = () => DEFAULT_THRESHOLDS,
  ) {}

  private generateRequests(range: Range): GatewayRequestLog[] {
    const now = Date.now();
    const spanMs = RANGE_MS[range];
    const items: GatewayRequestLog[] = [];

    const specs: {
      apiId: string;
      op: string;
      code: number;
      bCode: number | null;
      totalMs: number;
      gwMs: number;
      agoMs: number;
      errSource: string | null;
      errReason: string | null;
      errMsg: string | null;
    }[] = [
      // Incident en cours sur p-le-dev-documents-locataires (503/500)
      { apiId: "p-le-dev-documents-locataires", op: "GET lister-les-documents-d-un-client", code: 503, bCode: 503, totalMs: 1240, gwMs: 18, agoMs: 42_000, errSource: "Backend", errReason: "BackendConnectionFailure", errMsg: "HTTP 503 Service Unavailable from func-documents-prd (PDF Renderer timeout)" },
      { apiId: "p-le-dev-documents-locataires", op: "GET t-l-charger-le-document-d-un-client", code: 500, bCode: 500, totalMs: 960, gwMs: 15, agoMs: 95_000, errSource: "Backend", errReason: "InternalServerError", errMsg: "System.TimeoutException in ListerDocumentsClient" },
      { apiId: "p-le-dev-documents-locataires", op: "GET lister-les-documents-d-un-client", code: 503, bCode: 503, totalMs: 1410, gwMs: 21, agoMs: 180_000, errSource: "Backend", errReason: "BackendConnectionFailure", errMsg: "Upstream PDF Renderer connection pool exhausted" },
      { apiId: "p-le-dev-documents-locataires", op: "GET t-l-charger-le-document-d-un-client", code: 502, bCode: 502, totalMs: 1880, gwMs: 17, agoMs: 290_000, errSource: "Backend", errReason: "BadGateway", errMsg: "Azure.RequestFailedException: Blob lease timeout" },
      { apiId: "p-le-dev-documents-locataires", op: "GET lister-les-documents-d-un-client", code: 500, bCode: 500, totalMs: 840, gwMs: 14, agoMs: 410_000, errSource: "Backend", errReason: "InternalServerError", errMsg: "System.TimeoutException in ListerDocumentsClient" },
      { apiId: "p-le-dev-documents-locataires", op: "GET lister-les-documents-d-un-client", code: 200, bCode: 200, totalMs: 162, gwMs: 15, agoMs: 520_000, errSource: null, errReason: null, errMsg: null },
      // Chute de trafic + quelques 401/422 sur p-le-dev-attestation-d-assurance
      { apiId: "p-le-dev-attestation-d-assurance", op: "POST nouvelle-attestation-assurance", code: 422, bCode: 422, totalMs: 295, gwMs: 14, agoMs: 210_000, errSource: "Backend", errReason: "ValidationError", errMsg: "InvalidOperationException: Schema v2 mismatch after APIM release" },
      { apiId: "p-le-dev-attestation-d-assurance", op: "GET comptes-clients-attestation-assurance-en-attente", code: 401, bCode: null, totalMs: 14, gwMs: 14, agoMs: 490_000, errSource: "ValidateJwtPolicy", errReason: "TokenExpired", errMsg: "JWT token signature or expiry validation failed at APIM gateway" },
      { apiId: "p-le-dev-attestation-d-assurance", op: "GET comptes-clients-attestation-assurance-en-attente", code: 200, bCode: 200, totalMs: 188, gwMs: 13, agoMs: 630_000, errSource: null, errReason: null, errMsg: null },
      // gl-api: trafic élevé, requêtes lentes et erreurs passées (il y a 3h40 - 4h)
      { apiId: "gl-api", op: "GET InfosCompteClient", code: 200, bCode: 200, totalMs: 1180, gwMs: 22, agoMs: 140_000, errSource: null, errReason: null, errMsg: null },
      { apiId: "gl-api", op: "GET DetailsSolde", code: 200, bCode: 200, totalMs: 1320, gwMs: 19, agoMs: 360_000, errSource: null, errReason: null, errMsg: null },
      { apiId: "gl-api", op: "GET ComptesClientsTiers", code: 200, bCode: 200, totalMs: 245, gwMs: 16, agoMs: 55_000, errSource: null, errReason: null, errMsg: null },
      { apiId: "gl-api", op: "GET LotsCompteClient", code: 404, bCode: 404, totalMs: 92, gwMs: 15, agoMs: 740_000, errSource: "Backend", errReason: "NotFound", errMsg: null },
      { apiId: "gl-api", op: "GET InfosCompteClient", code: 500, bCode: 500, totalMs: 2150, gwMs: 24, agoMs: 3.7 * HOUR, errSource: "Backend", errReason: "InternalServerError", errMsg: "HttpRequestException: Snowflake warehouse timeout" },
      { apiId: "gl-api", op: "GET InfosCompteClient", code: 500, bCode: 500, totalMs: 1980, gwMs: 21, agoMs: 3.85 * HOUR, errSource: "Backend", errReason: "InternalServerError", errMsg: "RpcException: Worker process recycled" },
      { apiId: "gl-api", op: "GET ComptesClientsTiers", code: 504, bCode: null, totalMs: 5020, gwMs: 20, agoMs: 3.92 * HOUR, errSource: "ForwardRequest", errReason: "GatewayTimeout", errMsg: "Backend did not respond within 5000ms" },
      // _unresolved
      { apiId: "_unresolved", op: "GET (non résolue)", code: 404, bCode: null, totalMs: 6, gwMs: 6, agoMs: 15 * MIN, errSource: "ApiNotFound", errReason: "OperationNotFound", errMsg: "Unable to match incoming request to an operation" },
    ];

    // Génération supplémentaire pour remplir proprement la vue sur les dernières minutes.
    for (let i = 0; i < 18; i++) {
      const agoMs = (i + 1) * 190_000;
      if (agoMs > spanMs) break;
      const isErr = i % 3 === 0;
      const apiId = isErr ? "p-le-dev-documents-locataires" : i % 2 === 0 ? "gl-api" : "p-le-dev-attestation-d-assurance";
      const op =
        apiId === "p-le-dev-documents-locataires"
          ? i % 2 === 0
            ? "GET lister-les-documents-d-un-client"
            : "GET t-l-charger-le-document-d-un-client"
          : apiId === "gl-api"
            ? "GET ComptesClientsTiers"
            : "GET comptes-clients-attestation-assurance-en-attente";
      specs.push({
        apiId,
        op,
        code: isErr ? 503 : 200,
        bCode: isErr ? 503 : 200,
        totalMs: isErr ? 1100 + (i % 5) * 140 : 180 + (i % 6) * 65,
        gwMs: 14 + (i % 7),
        agoMs,
        errSource: isErr ? "Backend" : null,
        errReason: isErr ? "BackendConnectionFailure" : null,
        errMsg: isErr ? "PDF Renderer Service HTTP 503" : null,
      });
    }

    for (let idx = 0; idx < specs.length; idx++) {
      const s = specs[idx]!;
      if (s.agoMs > spanMs) continue;
      // Arrondi au pas de 10s pour des IDs stables sur plusieurs secondes entre liste & trace.
      const tRounded = Math.floor((now - s.agoMs) / 60_000) * 60_000;
      const method = s.op.split(" ")[0] ?? "GET";
      items.push({
        time: new Date(now - s.agoMs).toISOString(),
        apiId: s.apiId,
        operation: s.op,
        method,
        responseCode: s.code,
        backendResponseCode: s.bCode,
        totalTimeMs: s.totalMs,
        backendTimeMs: Math.max(0, s.totalMs - s.gwMs),
        gatewayTimeMs: s.gwMs,
        correlationId: mockUuid(`${s.apiId}|${s.op}|${s.code}|${idx}|${Math.floor(tRounded / (10 * MIN))}`),
        errorSource: s.errSource,
        errorReason: s.errReason,
        errorMessage: s.errMsg,
      });
    }

    return items.sort((a, b) => b.time.localeCompare(a.time));
  }

  async requests(range: Range, filter: RequestFilter): Promise<GatewayRequestLog[]> {
    const all = this.generateRequests(range);
    const status = filter.status ?? "errors";
    const needle = filter.q?.trim().toLowerCase() ?? "";
    const limit = Math.min(200, Math.max(1, filter.limit ?? 100));

    return all
      .filter((r) => {
        if (filter.apiId && r.apiId !== filter.apiId) return false;
        const th = this.getThresholds(r.apiId);
        if (status === "errors" && !isErrorCode(r.responseCode, th) && !isClient4xxCode(r.responseCode, th)) return false;
        if (status === "5xx" && (r.responseCode < 500 || isIgnoredCode(r.responseCode, th))) return false;
        if (status === "4xx" && (r.responseCode < 400 || r.responseCode >= 500 || isIgnoredCode(r.responseCode, th))) return false;
        if (status === "slow" && r.totalTimeMs < 1000) return false;
        if (needle) {
          const hay = `${r.correlationId} ${r.operation} ${r.apiId} ${r.errorReason ?? ""}`.toLowerCase();
          if (!hay.includes(needle)) return false;
        }
        return true;
      })
      .slice(0, limit);
  }

  async trace(correlationId: string, apps: FunctionAppRef[]): Promise<TraceResult> {
    const candidates = this.generateRequests("7d");
    const req = candidates.find((r) => r.correlationId === correlationId) ?? null;
    if (!req) {
      return { correlationId, found: false, request: null, spans: [], exceptions: [], linkedApps: apps.map((a) => a.name) };
    }

    const appName = apps[0]?.name ?? API_APP[req.apiId] ?? "func-backend";
    const preGw = Math.max(2, Math.round(req.gatewayTimeMs * 0.55));
    const spans: TraceSpan[] = [
      {
        id: "apim-gateway",
        source: "apim",
        name: "Passerelle APIM (politiques & routage)",
        target: "apim-prd",
        type: "Gateway",
        offsetMs: 0,
        durationMs: req.totalTimeMs,
        statusCode: req.responseCode,
        ok: req.responseCode < 500,
        detail: req.errorReason ? `${req.errorSource ?? "APIM"} : ${req.errorReason}` : `Overhead passerelle : ${req.gatewayTimeMs} ms`,
      },
    ];

    const exceptions: TraceResult["exceptions"] = [];

    if (req.backendTimeMs > 0) {
      spans.push({
        id: "func-exec",
        source: "function_app",
        name: appName,
        target: req.operation,
        type: "Azure Function",
        offsetMs: preGw,
        durationMs: req.backendTimeMs,
        statusCode: req.backendResponseCode,
        ok: (req.backendResponseCode ?? req.responseCode) < 500,
        detail: `Exécution ${req.operation}`,
      });

      const deps = APP_DEPS[appName] ?? [];
      let cursor = preGw + 8;
      deps.forEach((d, idx) => {
        const depDur = Math.max(8, Math.round((req.backendTimeMs - 16) * (idx === 0 ? 0.65 : 0.25)));
        const depFailed = req.responseCode >= 500 && idx === 0;
        spans.push({
          id: `dep-${idx}`,
          source: "dependency",
          name: d.name,
          target: d.target,
          type: d.type,
          offsetMs: Math.min(cursor, req.totalTimeMs - 10),
          durationMs: Math.min(depDur, Math.max(5, req.totalTimeMs - cursor)),
          statusCode: depFailed ? req.responseCode : 200,
          ok: !depFailed,
          detail: depFailed ? req.errorMessage : "OK",
        });
        cursor += Math.min(depDur, 35);
      });

      if (req.responseCode >= 500) {
        const excList = APP_EXCEPTIONS[req.apiId] ?? [["System.Exception", "Run", 100]];
        exceptions.push({
          time: req.time,
          type: excList[0]![0],
          where: excList[0]![1],
          app: appName,
        });
      }
    }

    return {
      correlationId,
      found: true,
      request: req,
      spans,
      exceptions,
      linkedApps: apps.length ? apps.map((a) => a.name) : [appName],
    };
  }

  demoIncidents(): IncidentDto[] {
    const now = Date.now();
    const iso = (agoMs: number) => new Date(now - agoMs).toISOString();
    return [
      {
        id: "demo-inc-1",
        connectionId: "demo",
        apiId: "p-le-dev-documents-locataires",
        health: "down",
        reason: "errors",
        startedAt: iso(10 * MIN),
        resolvedAt: null,
      },
      {
        id: "demo-inc-2",
        connectionId: "demo",
        apiId: "p-le-dev-attestation-d-assurance",
        health: "degraded",
        reason: "traffic_drop",
        startedAt: iso(15 * MIN),
        resolvedAt: null,
      },
      {
        id: "demo-inc-3",
        connectionId: "demo",
        apiId: "gl-api",
        health: "down",
        reason: "errors",
        startedAt: iso(4 * HOUR),
        resolvedAt: iso(3.5 * HOUR),
      },
      {
        id: "demo-inc-4",
        connectionId: "demo",
        apiId: "gl-api",
        health: "degraded",
        reason: "traffic_drop",
        startedAt: iso(3.5 * HOUR),
        resolvedAt: iso(1.5 * HOUR),
      },
      {
        id: "demo-inc-5",
        connectionId: "demo",
        apiId: "p-le-dev-documents-locataires",
        health: "degraded",
        reason: "latency",
        startedAt: iso(2 * 24 * HOUR + 20 * MIN),
        resolvedAt: iso(2 * 24 * HOUR - 5 * MIN),
      },
    ];
  }

  // Télémétrie backend fictive, dérivée des 5xx de l'API servie pour rester cohérente avec les courbes.
  async backend(apps: FunctionAppRef[], range: Range): Promise<FunctionAppBackend[]> {
    const now = Date.now();
    return Promise.all(
      apps.map(async (app): Promise<FunctionAppBackend> => {
        const apiId = APP_API[app.name];
        if (!apiId) return failedBackend(app.name, "Application Insights injoignable", "Function App inconnue du mode démo");
        const pts = await this.timeseries(apiId, range);
        const series = pts.map((p) => ({ t: p.t, requests: p.requests, failed: p.errors, exceptions: Math.round(p.errors * 1.3) }));
        const requests = series.reduce((a, p) => a + p.requests, 0);
        const failed = series.reduce((a, p) => a + p.failed, 0);
        const exceptions = series.reduce((a, p) => a + p.exceptions, 0);
        const instances = Math.min(60, Math.max(1, Math.ceil(requests / 400)));
        const excDefs = APP_EXCEPTIONS[apiId] ?? [];
        const split = share(exceptions, excDefs.map(([, , w]) => w));
        const ops = await this.operations(apiId, range);
        const p95 = Math.round(weighted(pts, "p95Ms") * 0.85);

        const deps: DependencySummary[] = (APP_DEPS[app.name] ?? []).map((d) => ({
          name: d.name,
          type: d.type,
          target: d.target,
          count: Math.max(1, Math.round(requests * d.shareRatio)),
          failed: Math.round(failed * d.failRatio),
          p95Ms: apiId === "p-le-dev-documents-locataires" && d.type === "HTTP" ? Math.round(d.p95Ms * 1.45) : d.p95Ms,
        }));

        const hostEvents: HostEvent[] = [
          { time: new Date(now - 11 * MIN).toISOString(), kind: "start", detail: "Démarrage hôte Functions", instance: `${app.name.slice(5, 9)}-9a30` },
          { time: new Date(now - 12 * MIN).toISOString(), kind: "stop", detail: "Arrêt hôte JobHost", instance: `${app.name.slice(5, 9)}-8e14` },
          { time: new Date(now - 48 * MIN).toISOString(), kind: "start", detail: "Démarrage hôte Functions", instance: `${app.name.slice(5, 9)}-db9b` },
        ];

        return {
          name: app.name,
          ok: true,
          requests,
          failed,
          failureRate: requests ? failed / requests : 0,
          p50Ms: Math.round(p95 * 0.55),
          p95Ms: p95,
          p99Ms: Math.round(p95 * 1.45),
          instances,
          hostStarts: Math.round(instances * 1.1),
          exceptions,
          topExceptions: excDefs.map(([type, where], i) => ({ type, where, count: split[i]!, lastAt: new Date().toISOString() })).filter((e) => e.count > 0),
          topFunctions: ops.slice(0, 5).map((o) => ({ name: o.operation.replace(/^\w+ /, ""), requests: o.requests, failed: o.errors, p95Ms: Math.round(o.p95Ms * 0.85) })),
          topDependencies: deps,
          hostEvents,
          series,
        };
      }),
    );
  }

  async changes(range: Range): Promise<ChangesResult> {
    const now = Date.now();
    const events = MOCK_CHANGES.filter((c) => c.agoMs <= RANGE_MS[range]).map(
      (c, i): ChangeEvent => ({
        id: `mock-${i}`,
        time: new Date(now - c.agoMs).toISOString(),
        slot: null,
        apiId: null,
        status: "succeeded",
        ...(({ agoMs: _a, ...rest }) => rest)(c),
        ...(this.includeActor ? { actor: "pipeline-ci@entreprise.fr" } : {}),
      }),
    );
    return { available: true, events: events.sort((a, b) => b.time.localeCompare(a.time)) };
  }

  private rawTimeseries(apiId: string, range: Range): RawBucket[] {
    const { n, stepMs } = POINTS[range];
    const p = PROFILES[apiId] ?? DEFAULT_PROFILE;
    const now = Date.now();
    const end = Math.floor(now / stepMs) * stepMs;
    return Array.from({ length: n }, (_, i) => rawBucket(apiId, p, end - (n - 1 - i) * stepMs, stepMs, now));
  }

  async timeseries(apiId: string, range: Range): Promise<TimePoint[]> {
    const p = PROFILES[apiId] ?? DEFAULT_PROFILE;
    const th = this.getThresholds(apiId);
    return this.rawTimeseries(apiId, range).map((b) => classifyBucket(b, p, th));
  }

  async overview(range: Range): Promise<ApiSummary[]> {
    const now = Date.now();
    const endMin = Math.floor(now / MIN) * MIN;
    return Promise.all(
      Object.keys(PROFILES).map(async (apiId) => {
        const pts = await this.timeseries(apiId, range);
        const requests = sum(pts, "requests");
        const errors = sum(pts, "errors");

        const p = PROFILES[apiId]!;
        const th = this.getThresholds(apiId);
        const win = (shiftMs: number, count = HEALTH_WINDOW_MIN) =>
          Array.from({ length: count }, (_, i) => classifyBucket(rawBucket(apiId, p, endMin - i * MIN - shiftMs, MIN, now), p, th));
        const recent = win(0, HEALTH_WINDOW_MIN);
        const recentReqs = sum(recent, "requests");
        const baselineReqs = sum(win(BASELINE_OFFSET_MIN * MIN, HEALTH_WINDOW_MIN), "requests");

        const opWin = win(0, OP_HEALTH_WINDOW_MIN);
        const opReqs = share(sum(opWin, "requests"), p.ops.map((o) => o.weight));
        const opErrs = share(sum(opWin, "errors"), p.ops.map((o) => o.weight * o.errWeight));
        const operations = p.ops.map((o, i) => ({
          operation: o.name,
          requests: opReqs[i]!,
          errors: opErrs[i]!,
        }));

        const { health, reason, failingOperations } = computeHealth(
          {
            requests: recentReqs,
            errors: sum(recent, "errors"),
            p95Ms: weighted(recent, "p95Ms"),
            baselineRequests: baselineReqs,
            operations,
          },
          th,
        );

        const p95Ms = weighted(pts, "p95Ms");
        const gatewayP95Ms = weighted(pts, "gatewayP95Ms");
        const backendP95Ms = weighted(pts, "backendP95Ms");
        const trafficDelta = baselineReqs >= MIN_BASELINE_REQUESTS ? (recentReqs - baselineReqs) / baselineReqs : null;

        return {
          apiId,
          requests,
          errors4xx: sum(pts, "errors4xx"),
          errors,
          errorRate: requests ? errors / requests : 0,
          availability: requests ? Math.max(0, (requests - errors) / requests) : 1,
          p50Ms: weighted(pts, "p50Ms"),
          p95Ms,
          p99Ms: Math.round(p95Ms * 1.48),
          backendP95Ms,
          gatewayP95Ms,
          trafficDelta,
          sparkline: downsample(pts.map((pt) => pt.requests), 14),
          health,
          healthReason: reason,
          ...(failingOperations?.length ? { failingOperations } : {}),
        };
      }),
    );
  }

  async operations(apiId: string, range: Range): Promise<OperationSummary[]> {
    const p = PROFILES[apiId] ?? DEFAULT_PROFILE;
    const pts = await this.timeseries(apiId, range);
    const p95 = weighted(pts, "p95Ms");
    const gw = weighted(pts, "gatewayP95Ms");
    const requests = share(sum(pts, "requests"), p.ops.map((o) => o.weight));
    const errors4xx = share(sum(pts, "errors4xx"), p.ops.map((o) => o.weight));
    const errors = share(sum(pts, "errors"), p.ops.map((o) => o.weight * o.errWeight));
    return p.ops
      .map((o, i) => {
        const opP95 = Math.round(p95 * o.latencyX);
        const opGw = Math.min(opP95, gw);
        return {
          operation: o.name,
          requests: requests[i]!,
          errors4xx: errors4xx[i]!,
          errors: errors[i]!,
          errorRate: requests[i]! ? errors[i]! / requests[i]! : 0,
          p95Ms: opP95,
          gatewayP95Ms: opGw,
          backendP95Ms: Math.max(0, opP95 - opGw),
        };
      })
      .sort((a, b) => b.errors - a.errors || b.requests - a.requests);
  }

  async statusCodes(apiId: string, range: Range): Promise<StatusCount[]> {
    const p = PROFILES[apiId] ?? DEFAULT_PROFILE;
    const raw = this.rawTimeseries(apiId, range);
    const requests = raw.reduce((a, b) => a + b.requests, 0);
    const e4 = raw.reduce((a, b) => a + b.raw4xx, 0);
    const e5 = raw.reduce((a, b) => a + b.raw5xx, 0);
    return [
      ...distribute(requests - e4 - e5, SPLIT_2XX),
      ...distribute(e4, p.split4xx),
      ...distribute(e5, p.split5xx),
    ].sort((a, b) => a.code - b.code);
  }

  async timeseriesOffset(apiId: string, range: Range, offsetDays: 1 | 7): Promise<TimePoint[]> {
    const { n, stepMs } = POINTS[range];
    const p = PROFILES[apiId] ?? DEFAULT_PROFILE;
    const th = this.getThresholds(apiId);
    const now = Date.now();
    const end = Math.floor(now / stepMs) * stepMs;
    const offsetMs = offsetDays * 24 * HOUR;
    return Array.from({ length: n }, (_, i) => {
      const curMs = end - (n - 1 - i) * stepMs;
      const pt = classifyBucket(rawBucket(apiId, p, curMs - offsetMs, stepMs, now), p, th);
      return { ...pt, t: new Date(curMs).toISOString() };
    });
  }

  async consumers(range: Range, apiId?: string): Promise<ConsumerSummary[]> {
    const targetApis = apiId ? [apiId] : Object.keys(PROFILES);
    type Spec = {
      sub: string;
      product: string | null;
      weight: number;
      errWeight: number;
      rate429: number;
      rateAuth: number;
      latencyX: number;
      ips: number;
      topIp: string;
    };
    const SPECS: Record<string, Spec[]> = {
      "gl-api": [
        { sub: "portail-locataires-web", product: "Interne Locataires", weight: 46, errWeight: 20, rate429: 0, rateAuth: 0.0001, latencyX: 0.92, ips: 4, topIp: "10.24.8.14" },
        { sub: "app-mobile-ios-android", product: "Mobile Client", weight: 29, errWeight: 25, rate429: 0.0002, rateAuth: 0.0003, latencyX: 1.04, ips: 84, topIp: "172.18.40.12" },
        { sub: "batch-sync-erp-nuit", product: "Partenaire ERP", weight: 16, errWeight: 40, rate429: 0.0035, rateAuth: 0, latencyX: 1.18, ips: 2, topIp: "195.25.104.22" },
        { sub: "connecteur-bi-snowflake", product: "Analytics BI", weight: 9, errWeight: 15, rate429: 0.0008, rateAuth: 0.0001, latencyX: 1.12, ips: 3, topIp: "52.143.18.90" },
      ],
      "p-le-dev-documents-locataires": [
        { sub: "portail-locataires-web", product: "Interne Locataires", weight: 58, errWeight: 55, rate429: 0, rateAuth: 0.0002, latencyX: 0.95, ips: 4, topIp: "10.24.8.14" },
        { sub: "espace-bailleur-crm", product: "CRM Métier", weight: 28, errWeight: 30, rate429: 0.001, rateAuth: 0.0005, latencyX: 1.1, ips: 6, topIp: "10.24.12.7" },
        { sub: "app-mobile-ios-android", product: "Mobile Client", weight: 14, errWeight: 15, rate429: 0.002, rateAuth: 0.001, latencyX: 1.08, ips: 31, topIp: "172.18.40.19" },
      ],
      "p-le-dev-attestation-d-assurance": [
        { sub: "partenaire-assurance-ext", product: "Assureurs Externe", weight: 52, errWeight: 60, rate429: 0.012, rateAuth: 0.035, latencyX: 1.15, ips: 5, topIp: "185.19.72.44" },
        { sub: "portail-locataires-web", product: "Interne Locataires", weight: 48, errWeight: 40, rate429: 0, rateAuth: 0.002, latencyX: 0.9, ips: 4, topIp: "10.24.8.14" },
      ],
      _unresolved: [
        { sub: "(sans abonnement)", product: null, weight: 100, errWeight: 100, rate429: 0, rateAuth: 0, latencyX: 1, ips: 1, topIp: "198.51.100.77" },
      ],
    };

    const agg = new Map<
      string,
      {
        subscription: string;
        product: string | null;
        requests: number;
        errors: number;
        errors4xx: number;
        errors429: number;
        errorsAuth: number;
        p95Sum: number;
        distinctIps: number;
        topIp: string | null;
      }
    >();

    for (const id of targetApis) {
      const pts = await this.timeseries(id, range);
      const reqSum = sum(pts, "requests");
      if (reqSum === 0) continue;
      const errSum = sum(pts, "errors");
      const e4Sum = sum(pts, "errors4xx");
      const p95 = weighted(pts, "p95Ms");
      const specs = SPECS[id] ?? SPECS["gl-api"]!;
      const reqShares = share(reqSum, specs.map((s) => s.weight));
      const errShares = share(errSum, specs.map((s) => s.errWeight));
      const e4Shares = share(e4Sum, specs.map((s) => s.weight));

      specs.forEach((sp, i) => {
        const reqs = reqShares[i]!;
        if (reqs === 0) return;
        const errs = errShares[i]!;
        const e4xx = e4Shares[i]!;
        const e429 = Math.round(reqs * sp.rate429);
        const eAuth = Math.round(reqs * sp.rateAuth);
        const itemP95 = Math.round(p95 * sp.latencyX);
        const cur = agg.get(sp.sub) ?? {
          subscription: sp.sub,
          product: sp.product,
          requests: 0,
          errors: 0,
          errors4xx: 0,
          errors429: 0,
          errorsAuth: 0,
          p95Sum: 0,
          distinctIps: 0,
          topIp: sp.topIp,
        };
        cur.requests += reqs;
        cur.errors += errs;
        cur.errors4xx += e4xx;
        cur.errors429 += e429;
        cur.errorsAuth += eAuth;
        cur.p95Sum += itemP95 * reqs;
        cur.distinctIps = Math.max(cur.distinctIps, sp.ips);
        agg.set(sp.sub, cur);
      });
    }

    const totalReqs = [...agg.values()].reduce((a, c) => a + c.requests, 0);
    return [...agg.values()]
      .map((c): ConsumerSummary => ({
        subscription: c.subscription,
        product: c.product,
        requests: c.requests,
        share: totalReqs ? c.requests / totalReqs : 0,
        errors: c.errors,
        errors4xx: c.errors4xx,
        errors429: c.errors429,
        errorsAuth: c.errorsAuth,
        errorRate: c.requests ? c.errors / c.requests : 0,
        p95Ms: c.requests ? Math.round(c.p95Sum / c.requests) : 0,
        distinctIps: c.distinctIps,
        topIp: c.topIp,
      }))
      .sort((a, b) => b.requests - a.requests);
  }
}
