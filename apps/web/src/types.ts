// Miroir de apps/api/src/types.ts
export type Range = "1h" | "6h" | "24h" | "7d";
export type RuleWindow = "5m" | "15m" | Range;
export type Health = "ok" | "degraded" | "down" | "unknown";
export type HealthReason = "errors" | "operation_errors" | "latency" | "traffic_drop" | "silence" | "probe_failed";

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
  errors4xx: number;
  errors: number;
  errorRate: number;
  availability: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  backendP95Ms: number;
  gatewayP95Ms: number;
  trafficDelta: number | null;
  sparkline: number[];
  health: Health;
  healthReason: HealthReason | null;
  failingOperations?: OperationAnomaly[];
};

export type TimePoint = {
  t: string;
  requests: number;
  errors4xx: number;
  errors: number;
  p95Ms: number;
  p50Ms?: number;
  backendP95Ms?: number;
  gatewayP95Ms?: number;
};

export type OperationSummary = {
  operation: string;
  requests: number;
  errors4xx: number;
  errors: number;
  errorRate: number;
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

export type AlertSchedule = {
  enabled: boolean;
  timezone: string;
  days: number[];
  startTime: string;
  endTime: string;
  bypassOnDown?: boolean;
};

export type HealthThresholds = {
  downErrorRate: number;
  degradedErrorRate: number;
  degradedP95Ms: number;
  trafficDropRatio: number;
  sloTarget: number;
  errorCodes?: string[];
  ignoredCodes?: number[];
  allowedIps?: string[];
  enableErrors?: boolean;
  enableLatency?: boolean;
  enableTrafficDrop?: boolean;
  enableSilence?: boolean;
  enableOperationErrors?: boolean;
  confirmChecks?: number | null;
  resolveChecks?: number | null;
  runbookUrl?: string | null;
  customMessage?: string | null;
  dynamicBaseline?: boolean;
  dynamicFactor?: number;
  dynamicMinP95Ms?: number;
  custom?: boolean;
  scope?: "default" | "connection" | "api";
};

export type ConnectionKind = "mock" | "loganalytics";
export type AuthMode = "host" | "service_principal";
export type ConnectionOption = { id: string; name: string; kind: ConnectionKind };
export type AdminConnection = {
  id: string;
  name: string;
  kind: ConnectionKind;
  workspaceId: string | null;
  activityWorkspaceId: string | null;
  auth: AuthMode;
  tenantId: string | null;
  clientId: string | null;
  hasSecret: boolean;
  enabled: boolean;
  builtin: boolean;
  allowedIps?: string[];
  createdAt: string;
  updatedAt: string;
  lastTest: { at: string; ok: boolean; message: string } | null;
};
export type ConnectionInput = {
  name: string;
  kind: ConnectionKind;
  enabled: boolean;
  workspaceId?: string;
  activityWorkspaceId?: string;
  auth: AuthMode;
  tenantId?: string;
  clientId?: string;
  clientSecret?: string;
  allowedIps?: string[];
};
export type TestResult = {
  ok: boolean;
  message: string;
  history: { firstAt: string | null; lastAt: string | null; rows: number; apis: number } | null;
};

export type ExternalTicketInfo = {
  ticketId: string;
  channelId: string;
  channelName: string;
  url: string | null;
};

export type IncidentNote = {
  id: string;
  incidentId: string;
  author: string;
  content: string;
  createdAt: string;
};

export type Incident = {
  id: string;
  connectionId: string;
  apiId: string; // "_connection" = incident de la source de données elle-même
  health: "down" | "degraded";
  reason: string | null;
  startedAt: string;
  resolvedAt: string | null;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  resolvedBy: string | null;
  notesCount?: number;
  externalTicket?: ExternalTicketInfo | null;
};
export type MinSeverity = "degraded" | "down";
export type ChannelKind = "teams" | "slack" | "discord" | "pagerduty" | "freshservice" | "email" | "webhook";
export type SmtpSecurity = "starttls" | "tls" | "none";

export type EmailChannelConfig = {
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: SmtpSecurity;
  smtpUser: string | null;
  from: string;
  to: string[];
};

export type FsLevel = { priority: 1 | 2 | 3 | 4; urgency: 1 | 2 | 3; impact: 1 | 2 | 3 };
export type FsPriorityMap = { down: FsLevel; degraded: FsLevel; info: FsLevel };

export type FreshserviceCustomization = {
  subjectTemplate: string | null;
  descriptionIntro: string | null;
  priorityMap: FsPriorityMap;
  ticketType: "Incident" | "Service Request" | null;
  category: string | null;
  subCategory: string | null;
  itemCategory: string | null;
  departmentId: number | null;
  workspaceId: number | null;
  responderId: number | null;
  customFields: Record<string, string>;
};

export type FreshserviceChannelConfig = {
  mode: "tickets_v2" | "webhook";
  domain: string;
  requesterEmail: string | null;
  groupId: number | null;
  autoResolve: boolean;
  tags: string[];
} & FreshserviceCustomization;

export type FsPreviewSample = "down" | "degraded" | "rule" | "test";
export type FreshservicePreviewInput = {
  mode: "tickets_v2" | "webhook";
  domain: string | null;
  requesterEmail: string | null;
  groupId: number | null;
  tags: string[];
} & FreshserviceCustomization;
export type FreshservicePreviewResult = {
  mode: "tickets_v2" | "webhook";
  target: string;
  payload: Record<string, unknown> & { subject: string };
};

export type ConfigSection = "channels" | "thresholds" | "functionApps" | "probes" | "rules" | "maintenances" | "users";

// Fichier d'export de configuration (seuls les champs utiles à l'écran d'import sont typés).
export type ConfigExportFile = {
  format: "apim-monitor-config";
  version: number;
  exportedAt: string;
  connections: { id: string; name: string; kind: string }[];
  channels?: unknown[];
  thresholds?: { connectionId: string; connection: unknown | null; apis: unknown[] }[];
  functionApps?: unknown[];
  probes?: unknown[];
  rules?: unknown[];
  maintenances?: unknown[];
  users?: unknown[];
};

export type ConfigImportReport = {
  dryRun: boolean;
  sections: Partial<Record<ConfigSection, { created: number; updated: number; skipped: number }>>;
  warnings: string[];
};

export type TeamsChannelConfig = {
  titleTemplate: string | null;
  headerText: string | null;
  footerText: string | null;
  mentions: string[];
  mentionOnRecovery: boolean;
};

export type TeamsPreviewSample = "down" | "degraded" | "resolved" | "rule" | "change" | "test";

// Carte Adaptive renvoyée par l'aperçu (sous-ensemble utile au rendu).
export type TeamsCardElement = {
  type: string;
  text?: string;
  weight?: string;
  size?: string;
  color?: string;
  isSubtle?: boolean;
  separator?: boolean;
  facts?: { title: string; value: string }[];
};
export type TeamsCardPayload = {
  attachments: { content: { body: TeamsCardElement[]; actions?: { type: string; title: string; url: string }[] } }[];
};

export type Channel = {
  id: string;
  name: string;
  kind: ChannelKind;
  host: string;
  minSeverity: MinSeverity;
  enabled: boolean;
  notifyIncidents: boolean;
  notifyRecovery: boolean;
  notifyChanges: boolean;
  connectionFilter: string[];
  apiFilter: string[];
  schedule: AlertSchedule | null;
  groupThreshold: number;
  hasUrl: boolean;
  hasSecret: boolean;
  emailConfig?: EmailChannelConfig;
  freshserviceConfig?: FreshserviceChannelConfig;
  teamsConfig?: TeamsChannelConfig;
  webhookConfig?: {
    authHeaderName: string | null;
    hasAuthHeader: boolean;
    hasHmacSecret: boolean;
    customHeaders: Record<string, string>;
  };
  createdAt: string;
  lastStatus: { at: string; ok: boolean; message: string } | null;
};

export type ChannelSummary = {
  id: string;
  name: string;
  kind: ChannelKind;
  minSeverity: MinSeverity;
  notifyIncidents: boolean;
  notifyRecovery: boolean;
  notifyChanges: boolean;
  apiFilter: string[];
  hasSchedule: boolean;
};

export type ChannelInput = {
  name: string;
  kind: ChannelKind;
  url?: string;
  minSeverity: MinSeverity;
  enabled: boolean;
  notifyIncidents: boolean;
  notifyRecovery: boolean;
  notifyChanges: boolean;
  connectionFilter?: string[];
  apiFilter?: string[];
  schedule?: AlertSchedule | null;
  groupThreshold?: number;
  email?: {
    smtpHost: string;
    smtpPort: number;
    smtpSecurity: SmtpSecurity;
    smtpUser?: string | null;
    smtpPass?: string | null;
    clearSmtpPass?: boolean;
    from: string;
    to: string[];
  };
  pagerduty?: {
    routingKey?: string | null;
  };
  freshservice?: {
    mode: "tickets_v2" | "webhook";
    domain?: string | null;
    apiKey?: string | null;
    clearApiKey?: boolean;
    requesterEmail?: string | null;
    groupId?: number | null;
    autoResolve?: boolean;
    tags?: string[];
  } & Partial<FreshserviceCustomization>;
  webhook?: {
    authHeaderName?: string | null;
    authHeaderValue?: string | null;
    clearAuthHeader?: boolean;
    hmacSecret?: string | null;
    clearHmacSecret?: boolean;
    customHeaders?: Record<string, string>;
  };
  teams?: TeamsChannelConfig;
};

export type NotificationLog = {
  id: string;
  channelId: string | null;
  channelName: string;
  channelKind: ChannelKind | string;
  eventType: string;
  connectionId: string | null;
  apiId: string | null;
  severity: string | null;
  summary: string;
  ok: boolean;
  errorMessage: string | null;
  sentAt: string;
};

export type MaintenanceWindow = {
  id: string;
  connectionId: string;
  apiId: string | null;
  reason: string;
  startsAt: string;
  endsAt: string;
  createdAt: string;
  active: boolean;
  upcoming: boolean;
};
export type MaintenanceInput = {
  apiId?: string | null;
  reason: string;
  startsAt: string;
  endsAt: string;
};

export type StatusPageDay = {
  date: string;
  status: "ok" | "degraded" | "down" | "no_data";
  availability: number;
  requests: number;
  errors: number;
};

export type ErrorBudgetSummary = {
  sloTargetPct: number;
  windowDays: number;
  totalRequests: number;
  totalErrors5xx: number;
  availabilityPct: number;
  allowedErrors: number;
  remainingPct: number;
  burnRate: number;
};

export type ProbeMethod = "GET" | "HEAD" | "POST";

export type SyntheticProbe = {
  id: string;
  connectionId: string;
  apiId: string;
  name: string;
  url: string;
  method: ProbeMethod;
  hasHeaders: boolean;
  headerKeys: string[];
  expectedStatus: number;
  maxLatencyMs: number;
  intervalSeconds: number;
  timeoutMs: number;
  enabled: boolean;
  lastCheckedAt: string | null;
  lastOk: boolean | null;
  lastStatus: number | null;
  lastLatencyMs: number | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

export type SyntheticProbeInput = {
  apiId: string;
  name: string;
  url: string;
  method: ProbeMethod;
  headers?: Record<string, string>;
  clearHeaders?: boolean;
  expectedStatus: number;
  maxLatencyMs: number;
  intervalSeconds: number;
  timeoutMs: number;
  enabled: boolean;
};

export type ProbeResult = {
  id: number;
  probeId: string;
  checkedAt: string;
  ok: boolean;
  statusCode: number | null;
  latencyMs: number;
  error: string | null;
};

export type SyntheticProbeWithResults = SyntheticProbe & {
  recentResults: ProbeResult[];
};

export type StatusShareToken = {
  id: string;
  connectionId: string;
  label: string;
  createdBy: string;
  expiresAt: string | null;
  createdAt: string;
};

export type StatusPageData = {
  connectionName: string;
  generatedAt: string;
  daysWindow?: 7 | 30 | 90;
  sloTarget: number;
  globalAvailability7d: number;
  globalAvailabilityPeriod?: number;
  errorBudget?: ErrorBudgetSummary;
  probesSummary?: {
    total: number;
    ok: number;
    failing: number;
    list: {
      id: string;
      apiId: string;
      name: string;
      lastCheckedAt: string | null;
      lastOk: boolean | null;
      lastStatus: number | null;
      lastLatencyMs: number | null;
      lastError: string | null;
    }[];
  };
  overallStatus: "operational" | "degraded" | "major_outage" | "maintenance";
  apis: {
    apiId: string;
    health: Health;
    healthReason: HealthReason | null;
    availability7d: number;
    availabilityPeriod?: number;
    p95Ms: number;
    requests7d: number;
    requestsPeriod?: number;
    inMaintenance: boolean;
    days: StatusPageDay[];
  }[];
  openIncidents: Incident[];
  maintenances: MaintenanceWindow[];
};

export type PublicStatusPageData = StatusPageData & { shareLabel: string };

export type GlobalConnectionOverview = {
  id: string;
  name: string;
  kind: ConnectionKind;
  status: "operational" | "degraded" | "major_outage" | "maintenance" | "unreachable";
  totalApis: number;
  healthyApis: number;
  degradedApis: number;
  downApis: number;
  unknownApis: number;
  openIncidentsCount: number;
  totalRequests: number;
  totalErrors: number;
  avgP95Ms: number;
  availability: number;
  probesTotal: number;
  failingProbes: number;
  error: string | null;
};

export type GlobalOverviewResponse = {
  generatedAt: string;
  range: Range;
  connections: GlobalConnectionOverview[];
};

export type ChangeCompareSide = {
  requests: number;
  errors: number;
  errors4xx: number;
  errorRate: number;
  availability: number;
  p95Ms: number;
};

export type ChangeCompareResult = {
  time: string;
  apiId: string | null;
  windowMin: number;
  before: ChangeCompareSide;
  after: ChangeCompareSide;
  deltas: {
    p95DeltaMs: number;
    p95Pct: number | null;
    errorRatePts: number;
    requestsPct: number | null;
  };
  verdict: "regression" | "improvement" | "neutral" | "insufficient_data";
  summary: string;
  series: TimePoint[];
};

export type IncidentReport = {
  incident: Incident;
  durationMinutes: number;
  mttaMinutes: number | null;
  notes: IncidentNote[];
  topOperations: OperationSummary[];
  correlatedChanges: ChangeEvent[];
  topExceptions: { app: string; type: string; count: number; lastAt: string; where: string | null }[];
  failingDependencies: { app: string; name: string; type: string; target: string; count: number; failed: number; p95Ms: number }[];
  sampleTraces: {
    time: string;
    operation: string;
    responseCode: number;
    totalTimeMs: number;
    correlationId: string;
    errorMessage: string | null;
  }[];
  markdown: string;
};

export type UserRole = "admin" | "operator" | "viewer";
export type Permission =
  | "metrics:read"
  | "alerts:write"
  | "connections:write"
  | "channels:write"
  | "users:manage";

export type UserDto = {
  id: string;
  email: string;
  displayName: string;
  provider: "microsoft" | "entra_header" | "demo";
  externalId: string | null;
  role: UserRole;
  permissions: readonly Permission[];
  allowedConnections: string[];
  active: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type UserInput = {
  email: string;
  displayName: string;
  role: UserRole;
  allowedConnections?: string[];
  active?: boolean;
};

export type UserUpdateInput = {
  displayName?: string;
  role?: UserRole;
  allowedConnections?: string[];
  active?: boolean;
};

export type AuthMe = {
  authenticated: boolean;
  user: {
    id: string | null;
    email: string | null;
    displayName: string;
    role: UserRole;
    permissions: readonly Permission[];
    allowedConnections: string[];
    authMode: "microsoft" | "entra" | "demo";
  } | null;
  authMode: "microsoft" | "entra" | "demo" | null;
  authRequired: boolean;
  microsoftConfigured: boolean;
  demoLoginEnabled: boolean;
  redirectUri: string;
  demoUsers?: { email: string; displayName: string; role: UserRole }[];
};

export type AdminStatus = {
  authRequired: boolean;
  disabled: boolean;
  authMode: "microsoft" | "entra" | "demo" | "token" | "open";
  role: UserRole;
  permissions?: readonly Permission[];
  user: string | null;
  email?: string | null;
  entraConfigured: boolean;
  microsoftConfigured?: boolean;
  demoLoginEnabled?: boolean;
};

export type SsoSettingsDto = {
  enabled: boolean;
  configured: boolean;
  tenantId: string | null;
  clientId: string | null;
  hasClientSecret: boolean;
  redirectUri: string;
  customRedirectUri: string | null;
  defaultRedirectUri: string;
  adminGroup: string | null;
  authRequired: boolean;
  demoLoginEnabled: boolean;
  source: "db" | "env" | "none";
  updatedAt: string | null;
};

export type SsoSettingsInput = {
  enabled: boolean;
  tenantId?: string | null;
  clientId?: string | null;
  clientSecret?: string | null;
  clearClientSecret?: boolean;
  redirectUri?: string | null;
  adminGroup?: string | null;
  authRequired: boolean;
  demoLoginEnabled: boolean;
};

export type SsoTestResult = {
  ok: boolean;
  message: string;
  issuer?: string;
  authorizationEndpoint?: string;
};

export type AuditCategory =
  | "auth"
  | "connection"
  | "function_app"
  | "channel"
  | "threshold"
  | "rule"
  | "maintenance"
  | "incident"
  | "probe"
  | "status_share"
  | "config"
  | "user"
  | "sso";

export type AuditStatus = "ok" | "error";

export type AuditEntry = {
  id: string;
  at: string;
  actorEmail: string | null;
  actorName: string;
  actorRole: string;
  authMode: string;
  ip: string | null;
  category: AuditCategory;
  action: string;
  targetType: string | null;
  targetId: string | null;
  targetName: string | null;
  summary: string;
  status: AuditStatus;
  meta: Record<string, unknown> | null;
};

export type AuditStats = {
  total: number;
  last24h: number;
  logins24h: number;
  failures24h: number;
  byCategory: Record<string, number>;
};

export type AuditListResult = {
  items: AuditEntry[];
  total: number;
  stats: AuditStats;
};

export type ChangeKind = "deployment" | "config" | "slot_swap" | "restart" | "stop_start" | "api_change";
export type ChangeEvent = {
  id: string;
  time: string;
  kind: ChangeKind;
  status: "succeeded" | "failed";
  resourceType: "function_app" | "apim";
  resource: string;
  slot: string | null;
  apiId: string | null;
  operation: string;
  actor?: string;
  apiIds?: string[];
};
export type ChangesResult = { available: boolean; message?: string; events: ChangeEvent[] };

export type FunctionApp = {
  id: string;
  connectionId: string;
  name: string;
  resourceId: string;
  apiIds: string[];
  lastTest: { at: string; ok: boolean; message: string } | null;
};
export type FunctionAppInput = { name: string; resourceId: string; apiIds: string[] };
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
  error?: string;
  requests: number;
  failed: number;
  failureRate: number;
  p50Ms?: number;
  p95Ms: number;
  p99Ms?: number;
  instances: number;
  hostStarts: number;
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

export type RuleFamily = "apim" | "backend" | "activity";
export type RuleOperator = "gte" | "gt" | "lte" | "lt";
export type RuleMetric =
  | "status_code"
  | "status_code_rate"
  | "operation_errors"
  | "operation_error_rate"
  | "operation_latency"
  | "api_error_rate"
  | "api_availability"
  | "api_latency_p95"
  | "api_latency_p99"
  | "api_requests"
  | "consumer_errors"
  | "consumer_throttling"
  | "consumer_auth_errors"
  | "exception_type"
  | "dependency_failures"
  | "dependency_latency"
  | "host_restarts"
  | "change_kind"
  | "failed_change"
  | "azure_operation";
export type RuleSeverity = "info" | "degraded" | "down";

export type WatchRule = {
  id: string;
  connectionId: string;
  name: string;
  family: RuleFamily;
  metric: RuleMetric;
  target: string | null;
  apiId: string | null;
  operator: RuleOperator;
  threshold: number;
  windowRange: RuleWindow;
  severity: RuleSeverity;
  notifyTeams: boolean;
  channelIds: string[];
  confirmChecks: number;
  cooldownMinutes: number;
  lastTriggeredAt: string | null;
  schedule: AlertSchedule | null;
  runbookUrl: string | null;
  customMessage: string | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastEval: { at: string; triggered: boolean; value: number; summary: string } | null;
};

export type WatchRuleInput = {
  name: string;
  family: RuleFamily;
  metric: RuleMetric;
  target?: string | null;
  apiId?: string | null;
  operator?: RuleOperator;
  threshold: number;
  windowRange: RuleWindow;
  severity: RuleSeverity;
  notifyTeams: boolean;
  channelIds?: string[];
  confirmChecks?: number;
  cooldownMinutes?: number;
  schedule?: AlertSchedule | null;
  runbookUrl?: string | null;
  customMessage?: string | null;
  enabled: boolean;
};

export type RuleEvalResult = {
  triggered: boolean;
  value: number;
  summary: string;
  details: string[];
};

export type RuleEvent = {
  id: string;
  ruleId: string;
  connectionId: string;
  ruleName: string;
  family: RuleFamily;
  severity: RuleSeverity;
  summary: string;
  value: number;
  triggeredAt: string;
};
