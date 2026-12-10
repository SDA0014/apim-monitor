import type { IncidentDto } from "./incidents.js";

export type Health = "ok" | "degraded" | "down" | "unknown"; // unknown = aucun trafic récent, ni habituel
// Pourquoi l'API n'est pas "ok": erreurs 5xx, route en erreur, latence, trafic en chute ou silence total.
export type HealthReason = "errors" | "operation_errors" | "latency" | "traffic_drop" | "silence";

export type OperationAnomaly = {
  operation: string;
  requests: number;
  errors: number;
  errorRate: number;
  severity: "degraded" | "down";
};

export type ApiSummary = {
  apiId: string;
  requests: number;
  errors4xx: number; // réponses 4xx
  errors: number; // réponses >= 500
  errorRate: number; // taux de 5xx, 0..1
  availability: number; // 0..1, (requests - errors) / requests
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  backendP95Ms: number;
  gatewayP95Ms: number;
  trafficDelta: number | null; // variation relative vs période de référence (-0.9 = -90%)
  sparkline: number[]; // mini-courbe de volume sur la période
  health: Health; // calculé sur les dernières minutes, indépendamment de la plage choisie
  healthReason: HealthReason | null;
  failingOperations?: OperationAnomaly[];
};

export type TimePoint = {
  t: string; // ISO
  requests: number;
  errors4xx: number;
  errors: number; // 5xx
  p95Ms: number;
  p50Ms?: number;
  backendP95Ms?: number;
  gatewayP95Ms?: number;
};

export type OperationSummary = {
  operation: string; // ex: "GET /orders/{id}"
  requests: number;
  errors4xx: number;
  errors: number; // 5xx
  errorRate: number; // taux de 5xx, 0..1
  p95Ms: number;
  backendP95Ms?: number;
  gatewayP95Ms?: number;
};

export type StatusCount = { code: number; count: number };

export type ConsumerSummary = {
  subscription: string;
  product: string | null;
  requests: number;
  share: number;
  errors: number;
  errors4xx: number;
  errors429: number;
  errorsAuth: number;
  errorRate: number;
  p95Ms: number;
  distinctIps: number;
  topIp: string | null;
};

export type CompareOffset = "1d" | "7d";

export type TimeseriesCompareResult = {
  offset: CompareOffset;
  points: TimePoint[];
  deltas: {
    requestsPct: number | null;
    p95DeltaMs: number;
    p95Pct: number | null;
    errorRatePts: number;
  };
};

export type RequestStatusFilter = "all" | "errors" | "5xx" | "4xx" | "slow";
export type RequestFilter = {
  apiId?: string;
  status?: RequestStatusFilter;
  q?: string;
  limit?: number;
  method?: string;
  code?: number;
  subscription?: string;
  minMs?: number;
  from?: string;
  to?: string;
};

export type GatewayRequestLog = {
  time: string;
  apiId: string;
  operation: string;
  method: string;
  responseCode: number;
  backendResponseCode: number | null;
  totalTimeMs: number;
  backendTimeMs: number;
  gatewayTimeMs: number;
  correlationId: string;
  callerIp?: string | null;
  subscription?: string | null;
  product?: string | null;
  requestSize?: number | null;
  responseSize?: number | null;
  errorSource: string | null;
  errorReason: string | null;
  errorMessage: string | null;
};

export type TraceSpan = {
  id: string;
  source: "apim" | "function_app" | "dependency";
  name: string;
  target?: string;
  type?: string;
  offsetMs: number;
  durationMs: number;
  statusCode?: number | null;
  ok: boolean;
  detail?: string | null;
};

export type TraceResult = {
  correlationId: string;
  found: boolean;
  request: GatewayRequestLog | null;
  spans: TraceSpan[];
  exceptions: { time: string; type: string; where: string | null; app: string }[];
  linkedApps: string[];
};

// Changements d'infrastructure issus du journal d'activité Azure (rares et significatifs).
export type ChangeKind = "deployment" | "config" | "slot_swap" | "restart" | "stop_start" | "api_change";
export type ChangeEvent = {
  id: string; // stable: sert à ne notifier qu'une fois
  time: string; // ISO
  kind: ChangeKind;
  status: "succeeded" | "failed";
  resourceType: "function_app" | "apim";
  resource: string; // nom de la Function App ou du service APIM
  slot: string | null;
  apiId: string | null; // pour APIM: l'API modifiée (= ApiId des logs de passerelle)
  operation: string; // nom brut Azure, ex: MICROSOFT.WEB/SITES/RESTART/ACTION
  actor?: string; // absent par défaut (donnée personnelle), voir EVENTS_SHOW_ACTOR
  // Pour une Function App configurée: les API qu'elle sert. Absent = inconnu (concerne toutes les API).
  apiIds?: string[];
};
// available=false: le journal d'activité n'arrive pas dans ce workspace (ce n'est pas une erreur).
export type ChangesResult = { available: boolean; message?: string; events: ChangeEvent[] };

// Function App configurée dans une connexion (son Application Insights fournit la télémétrie backend).
export type FunctionAppRef = { name: string; resourceId: string };
export type DependencySummary = {
  name: string;
  type: string;
  target: string;
  count: number;
  failed: number;
  p95Ms: number;
};
export type HostEvent = {
  time: string;
  kind: "start" | "stop" | "scale";
  detail: string;
  instance: string;
};
export type FunctionAppBackend = {
  name: string;
  ok: boolean;
  error?: string; // message neutre, montrable à tous
  detail?: string; // détail technique: réservé à l'administrateur (test), retiré avant d'être servi aux lecteurs
  requests: number;
  failed: number;
  failureRate: number; // 0..1
  p50Ms?: number;
  p95Ms: number;
  p99Ms?: number;
  instances: number;
  hostStarts: number; // démarrages d'hôte: du bruit sur un plan à instances jetables, à lire en cadence
  exceptions: number;
  topExceptions: { type: string; count: number; lastAt: string; where: string | null }[];
  topFunctions: { name: string; requests: number; failed: number; p95Ms: number }[];
  topDependencies: DependencySummary[];
  hostEvents: HostEvent[];
  series: { t: string; requests: number; failed: number; exceptions: number }[];
};

export type TopologyData = {
  gateway: {
    name: string;
    requests: number;
    errors: number;
    errorRate: number;
    p95Ms: number;
    availability: number;
  };
  apis: {
    apiId: string;
    health: Health;
    healthReason: HealthReason | null;
    requests: number;
    errors: number;
    errorRate: number;
    p95Ms: number;
    backendP95Ms: number;
    gatewayP95Ms: number;
    availability: number;
    functionApps: string[];
  }[];
  functionApps: {
    name: string;
    ok: boolean;
    requests: number;
    failed: number;
    failureRate: number;
    exceptions: number;
    p95Ms: number;
    instances: number;
    apiIds: string[];
    dependencies: string[];
  }[];
  dependencies: {
    name: string;
    type: string;
    target: string;
    count: number;
    failed: number;
    p95Ms: number;
    fromApps: string[];
  }[];
};

export type Range = "1h" | "6h" | "24h" | "7d";
export type RuleWindow = "5m" | "15m" | Range;

export interface MetricsService {
  overview(range: RuleWindow): Promise<ApiSummary[]>;
  timeseries(apiId: string, range: Range): Promise<TimePoint[]>;
  timeseriesOffset?(apiId: string, range: Range, offsetDays: 1 | 7): Promise<TimePoint[]>;
  operations(apiId: string, range: RuleWindow): Promise<OperationSummary[]>;
  statusCodes(apiId: string, range: RuleWindow): Promise<StatusCount[]>;
  consumers?(range: RuleWindow, apiId?: string): Promise<ConsumerSummary[]>;
  changes(range: RuleWindow): Promise<ChangesResult>;
  backend(apps: FunctionAppRef[], range: RuleWindow): Promise<FunctionAppBackend[]>;
  requests(range: Range, filter: RequestFilter): Promise<GatewayRequestLog[]>;
  trace(correlationId: string, apps: FunctionAppRef[]): Promise<TraceResult>;
  demoIncidents?(): IncidentDto[];
}
