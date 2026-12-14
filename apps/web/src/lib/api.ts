import type {
  AdminConnection,
  AdminStatus,
  ApiSummary,
  AuditCategory,
  AuditListResult,
  AuditStatus,
  AuthMe,
  ChangeCompareResult,
  ChangesResult,
  Channel,
  ChannelInput,
  ChannelSummary,
  CompareOffset,
  ConnectionInput,
  ConnectionOption,
  ConsumerSummary,
  ErrorBudgetSummary,
  FunctionApp,
  FunctionAppBackend,
  FunctionAppInput,
  GatewayRequestLog,
  GlobalOverviewResponse,
  HealthThresholds,
  Incident,
  IncidentNote,
  IncidentReport,
  MaintenanceInput,
  MaintenanceWindow,
  NotificationLog,
  OperationSummary,
  ProbeResult,
  PublicStatusPageData,
  ConfigExportFile,
  ConfigImportReport,
  ConfigSection,
  FreshservicePreviewInput,
  FreshservicePreviewResult,
  FsPreviewSample,
  TeamsCardPayload,
  TeamsChannelConfig,
  TeamsPreviewSample,
  Range,
  RequestStatusFilter,
  RuleEvalResult,
  RuleEvent,
  SsoSettingsDto,
  SsoSettingsInput,
  SsoTestResult,
  StatusCount,
  StatusPageData,
  StatusShareToken,
  SyntheticProbe,
  SyntheticProbeInput,
  SyntheticProbeWithResults,
  TestResult,
  TimePoint,
  TimeseriesCompareResult,
  TopologyData,
  TraceResult,
  UserDto,
  UserInput,
  UserUpdateInput,
  WatchRule,
  WatchRuleInput,
} from "../types";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const TOKEN_KEY = "apim-monitor.admin-token";
export const adminToken = {
  get: () => sessionStorage.getItem(TOKEN_KEY) ?? "",
  set: (t: string) => sessionStorage.setItem(TOKEN_KEY, t),
  clear: () => sessionStorage.removeItem(TOKEN_KEY),
};

async function request<T>(path: string, init: RequestInit = {}, adminReq = false): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set("content-type", "application/json");
  if (adminReq && adminToken.get()) headers.set("authorization", `Bearer ${adminToken.get()}`);
  const res = await fetch(path, { ...init, headers, credentials: "same-origin" });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(res.status, body?.error ?? `${res.status} ${res.statusText}`);
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

const scoped = (cid: string, suffix: string, range: Range) =>
  `/api/c/${encodeURIComponent(cid)}/${suffix}?range=${range}`;
const apiScoped = (cid: string, apiId: string, suffix: string, range: Range) =>
  scoped(cid, `apis/${encodeURIComponent(apiId)}/${suffix}`, range);

export const api = {
  connections: () => request<ConnectionOption[]>("/api/connections"),
  thresholds: (cid: string) => request<HealthThresholds>(`/api/c/${encodeURIComponent(cid)}/thresholds`),
  apiThresholds: (cid: string, apiId: string) =>
    request<HealthThresholds>(`/api/c/${encodeURIComponent(cid)}/apis/${encodeURIComponent(apiId)}/thresholds`),
  overview: (cid: string, range: Range) => request<ApiSummary[]>(scoped(cid, "overview", range)),
  timeseries: (cid: string, apiId: string, range: Range) => request<TimePoint[]>(apiScoped(cid, apiId, "timeseries", range)),
  timeseriesCompare: (cid: string, apiId: string, range: Range, offset: CompareOffset) =>
    request<TimeseriesCompareResult>(
      `/api/c/${encodeURIComponent(cid)}/apis/${encodeURIComponent(apiId)}/timeseries/compare?range=${range}&offset=${offset}`,
    ),
  consumers: (cid: string, range: Range) => request<ConsumerSummary[]>(scoped(cid, "consumers", range)),
  apiConsumers: (cid: string, apiId: string, range: Range) =>
    request<ConsumerSummary[]>(apiScoped(cid, apiId, "consumers", range)),
  operations: (cid: string, apiId: string, range: Range) =>
    request<OperationSummary[]>(apiScoped(cid, apiId, "operations", range)),
  statusCodes: (cid: string, apiId: string, range: Range) =>
    request<StatusCount[]>(apiScoped(cid, apiId, "status-codes", range)),
  backend: (cid: string, apiId: string, range: Range) => request<FunctionAppBackend[]>(apiScoped(cid, apiId, "backend", range)),
  changes: (cid: string, range: Range) => request<ChangesResult>(scoped(cid, "changes", range)),
  incidents: (cid: string) => request<Incident[]>(`/api/c/${encodeURIComponent(cid)}/incidents?limit=100`),
  topology: (cid: string, range: Range) => request<TopologyData>(scoped(cid, "topology", range)),
  requests: (
    cid: string,
    opts: {
      range: Range;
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
    },
  ) => {
    const sp = new URLSearchParams({ range: opts.range, status: opts.status ?? "errors", limit: String(opts.limit ?? 100) });
    if (opts.apiId) sp.set("apiId", opts.apiId);
    if (opts.q?.trim()) sp.set("q", opts.q.trim());
    if (opts.method) sp.set("method", opts.method);
    if (opts.code !== undefined && Number.isFinite(opts.code)) sp.set("code", String(opts.code));
    if (opts.subscription?.trim()) sp.set("subscription", opts.subscription.trim());
    if (opts.minMs !== undefined && Number.isFinite(opts.minMs)) sp.set("minMs", String(opts.minMs));
    if (opts.from) sp.set("from", opts.from);
    if (opts.to) sp.set("to", opts.to);
    return request<GatewayRequestLog[]>(`/api/c/${encodeURIComponent(cid)}/requests?${sp.toString()}`);
  },
  trace: (cid: string, correlationId: string) =>
    request<TraceResult>(`/api/c/${encodeURIComponent(cid)}/trace/${encodeURIComponent(correlationId)}`),
  rules: (cid: string) =>
    request<{ rules: WatchRule[]; events: RuleEvent[] }>(`/api/c/${encodeURIComponent(cid)}/rules`),
  channels: (cid: string) => request<ChannelSummary[]>(`/api/c/${encodeURIComponent(cid)}/channels`),
  maintenances: (cid: string) => request<MaintenanceWindow[]>(`/api/c/${encodeURIComponent(cid)}/maintenances`),
  probes: (cid: string) => request<SyntheticProbeWithResults[]>(`/api/c/${encodeURIComponent(cid)}/probes`),
  statusPage: (cid: string, days: 7 | 30 | 90 = 7) =>
    request<StatusPageData>(`/api/c/${encodeURIComponent(cid)}/status-page?days=${days}`),
  publicStatus: (token: string) => request<PublicStatusPageData>(`/api/public/status/${encodeURIComponent(token)}`),
  globalOverview: (range: Range) => request<GlobalOverviewResponse>(`/api/global/overview?range=${range}`),
  changeCompare: (cid: string, opts: { time: string; apiId?: string | null; windowMin?: number }) => {
    const sp = new URLSearchParams({ time: opts.time, windowMin: String(opts.windowMin ?? 60) });
    if (opts.apiId) sp.set("apiId", opts.apiId);
    return request<ChangeCompareResult>(`/api/c/${encodeURIComponent(cid)}/changes/compare?${sp.toString()}`);
  },
  incidentReport: (cid: string, incidentId: string) =>
    request<IncidentReport>(`/api/c/${encodeURIComponent(cid)}/incidents/${encodeURIComponent(incidentId)}/report`),
  incidentNotes: (cid: string, incidentId: string) =>
    request<IncidentNote[]>(`/api/c/${encodeURIComponent(cid)}/incidents/${encodeURIComponent(incidentId)}/notes`),
};

export const admin = {
  status: () => request<AdminStatus>("/api/admin/status"),
  list: () => request<AdminConnection[]>("/api/admin/connections", {}, true),
  create: (input: ConnectionInput) =>
    request<AdminConnection>("/api/admin/connections", { method: "POST", body: JSON.stringify(input) }, true),
  update: (id: string, input: ConnectionInput) =>
    request<AdminConnection>(`/api/admin/connections/${id}`, { method: "PUT", body: JSON.stringify(input) }, true),
  remove: (id: string) => request<void>(`/api/admin/connections/${id}`, { method: "DELETE" }, true),
  test: (id: string) => request<TestResult>(`/api/admin/connections/${id}/test`, { method: "POST" }, true),
  updateThresholds: (id: string, input: Omit<HealthThresholds, "custom">) =>
    request<HealthThresholds>(`/api/admin/connections/${id}/thresholds`, { method: "PUT", body: JSON.stringify(input) }, true),
  resetThresholds: (id: string) =>
    request<HealthThresholds>(`/api/admin/connections/${id}/thresholds`, { method: "DELETE" }, true),
  updateApiThresholds: (id: string, apiId: string, input: Omit<HealthThresholds, "custom" | "scope">) =>
    request<HealthThresholds>(`/api/admin/connections/${encodeURIComponent(id)}/apis/${encodeURIComponent(apiId)}/thresholds`, { method: "PUT", body: JSON.stringify(input) }, true),
  resetApiThresholds: (id: string, apiId: string) =>
    request<HealthThresholds>(`/api/admin/connections/${encodeURIComponent(id)}/apis/${encodeURIComponent(apiId)}/thresholds`, { method: "DELETE" }, true),
  channels: () => request<Channel[]>("/api/admin/channels", {}, true),
  createChannel: (input: ChannelInput) =>
    request<Channel>("/api/admin/channels", { method: "POST", body: JSON.stringify(input) }, true),
  updateChannel: (id: string, input: ChannelInput) =>
    request<Channel>(`/api/admin/channels/${id}`, { method: "PUT", body: JSON.stringify(input) }, true),
  removeChannel: (id: string) => request<void>(`/api/admin/channels/${id}`, { method: "DELETE" }, true),
  teamsPreview: (sample: TeamsPreviewSample, teams: TeamsChannelConfig) =>
    request<TeamsCardPayload>("/api/admin/channels/teams-preview", { method: "POST", body: JSON.stringify({ sample, teams }) }, true),
  freshservicePreview: (sample: FsPreviewSample, freshservice: FreshservicePreviewInput) =>
    request<FreshservicePreviewResult>("/api/admin/channels/freshservice-preview", { method: "POST", body: JSON.stringify({ sample, freshservice }) }, true),
  exportConfig: () => request<ConfigExportFile>("/api/admin/config/export", {}, true),
  importConfig: (body: { config: ConfigExportFile; sections: ConfigSection[]; connectionMap: Record<string, string>; dryRun: boolean }) =>
    request<ConfigImportReport>("/api/admin/config/import", { method: "POST", body: JSON.stringify(body) }, true),
  setChannelEnabled: (id: string, enabled: boolean) =>
    request<Channel>(`/api/admin/channels/${id}/enabled`, { method: "POST", body: JSON.stringify({ enabled }) }, true),
  testChannel: (id: string) =>
    request<{ ok: boolean; message: string }>(`/api/admin/channels/${id}/test`, { method: "POST" }, true),
  channelLogs: (opts: { channelId?: string; status?: "all" | "ok" | "error"; limit?: number } = {}) => {
    const sp = new URLSearchParams();
    if (opts.channelId) sp.set("channelId", opts.channelId);
    if (opts.status && opts.status !== "all") sp.set("status", opts.status);
    if (opts.limit) sp.set("limit", String(opts.limit));
    const qs = sp.toString();
    return request<NotificationLog[]>(`/api/admin/channels/logs${qs ? `?${qs}` : ""}`, {}, true);
  },
  functionApps: (connectionId: string) => request<FunctionApp[]>(`/api/admin/connections/${connectionId}/function-apps`, {}, true),
  createFunctionApp: (connectionId: string, input: FunctionAppInput) =>
    request<FunctionApp>(`/api/admin/connections/${connectionId}/function-apps`, { method: "POST", body: JSON.stringify(input) }, true),
  updateFunctionApp: (id: string, input: FunctionAppInput) =>
    request<FunctionApp>(`/api/admin/function-apps/${id}`, { method: "PUT", body: JSON.stringify(input) }, true),
  removeFunctionApp: (id: string) => request<void>(`/api/admin/function-apps/${id}`, { method: "DELETE" }, true),
  testFunctionApp: (id: string) => request<{ ok: boolean; message: string }>(`/api/admin/function-apps/${id}/test`, { method: "POST" }, true),
  rules: (cid: string) =>
    request<{ rules: WatchRule[]; events: RuleEvent[] }>(`/api/admin/connections/${encodeURIComponent(cid)}/rules`, {}, true),
  createRule: (cid: string, input: WatchRuleInput) =>
    request<WatchRule>(`/api/admin/connections/${encodeURIComponent(cid)}/rules`, { method: "POST", body: JSON.stringify(input) }, true),
  updateRule: (id: string, input: WatchRuleInput) =>
    request<WatchRule>(`/api/admin/rules/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(input) }, true),
  removeRule: (id: string) => request<void>(`/api/admin/rules/${encodeURIComponent(id)}`, { method: "DELETE" }, true),
  testRule: (id: string) =>
    request<RuleEvalResult>(`/api/admin/rules/${encodeURIComponent(id)}/test`, { method: "POST" }, true),
  evaluateRules: (cid: string) =>
    request<{ rules: WatchRule[]; events: RuleEvent[] }>(`/api/admin/connections/${encodeURIComponent(cid)}/rules/evaluate`, { method: "POST" }, true),
  maintenances: (cid: string) => request<MaintenanceWindow[]>(`/api/admin/connections/${encodeURIComponent(cid)}/maintenances`, {}, true),
  createMaintenance: (cid: string, input: MaintenanceInput) =>
    request<MaintenanceWindow>(`/api/admin/connections/${encodeURIComponent(cid)}/maintenances`, { method: "POST", body: JSON.stringify(input) }, true),
  removeMaintenance: (id: string) => request<void>(`/api/admin/maintenances/${encodeURIComponent(id)}`, { method: "DELETE" }, true),
  acknowledgeIncident: (incidentId: string) =>
    request<Incident>(`/api/admin/incidents/${encodeURIComponent(incidentId)}/acknowledge`, { method: "POST" }, true),
  resolveIncident: (incidentId: string) =>
    request<Incident>(`/api/admin/incidents/${encodeURIComponent(incidentId)}/resolve`, { method: "POST" }, true),
  addIncidentNote: (incidentId: string, content: string) =>
    request<IncidentNote>(`/api/admin/incidents/${encodeURIComponent(incidentId)}/notes`, { method: "POST", body: JSON.stringify({ content }) }, true),
  listProbes: (cid: string) =>
    request<SyntheticProbe[]>(`/api/admin/connections/${encodeURIComponent(cid)}/probes`, {}, true),
  createProbe: (cid: string, input: SyntheticProbeInput) =>
    request<SyntheticProbe>(`/api/admin/connections/${encodeURIComponent(cid)}/probes`, { method: "POST", body: JSON.stringify(input) }, true),
  updateProbe: (probeId: string, input: Partial<SyntheticProbeInput>) =>
    request<SyntheticProbe>(`/api/admin/probes/${encodeURIComponent(probeId)}`, { method: "PUT", body: JSON.stringify(input) }, true),
  deleteProbe: (probeId: string) =>
    request<void>(`/api/admin/probes/${encodeURIComponent(probeId)}`, { method: "DELETE" }, true),
  runProbe: (probeId: string) =>
    request<{ probe: SyntheticProbe; result: ProbeResult }>(`/api/admin/probes/${encodeURIComponent(probeId)}/run`, { method: "POST" }, true),
  listStatusShares: (cid: string) =>
    request<StatusShareToken[]>(`/api/admin/connections/${encodeURIComponent(cid)}/status-shares`, {}, true),
  createStatusShare: (cid: string, input: { label: string; expiresInDays?: number }) =>
    request<{ token: StatusShareToken; rawToken: string }>(`/api/admin/connections/${encodeURIComponent(cid)}/status-shares`, { method: "POST", body: JSON.stringify(input) }, true),
  deleteStatusShare: (cid: string, tokenId: string) =>
    request<void>(`/api/admin/connections/${encodeURIComponent(cid)}/status-shares/${encodeURIComponent(tokenId)}`, { method: "DELETE" }, true),
  users: () => request<UserDto[]>("/api/admin/users", {}, true),
  createUser: (input: UserInput) =>
    request<UserDto>("/api/admin/users", { method: "POST", body: JSON.stringify(input) }, true),
  updateUser: (id: string, input: UserUpdateInput) =>
    request<UserDto>(`/api/admin/users/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(input) }, true),
  removeUser: (id: string) => request<void>(`/api/admin/users/${encodeURIComponent(id)}`, { method: "DELETE" }, true),
  revokeUserSessions: (id: string) =>
    request<{ ok: boolean }>(`/api/admin/users/${encodeURIComponent(id)}/revoke-sessions`, { method: "POST" }, true),
  sso: () => request<SsoSettingsDto>("/api/admin/sso", {}, true),
  updateSso: (input: SsoSettingsInput) =>
    request<SsoSettingsDto>("/api/admin/sso", { method: "PUT", body: JSON.stringify(input) }, true),
  testSso: (tenantId?: string | null) =>
    request<SsoTestResult>("/api/admin/sso/test", { method: "POST", body: JSON.stringify({ tenantId: tenantId ?? null }) }, true),
  audit: (opts: { category?: AuditCategory | "all"; status?: AuditStatus | "all"; q?: string; limit?: number; offset?: number } = {}) => {
    const sp = new URLSearchParams();
    if (opts.category && opts.category !== "all") sp.set("category", opts.category);
    if (opts.status && opts.status !== "all") sp.set("status", opts.status);
    if (opts.q?.trim()) sp.set("q", opts.q.trim());
    if (opts.limit) sp.set("limit", String(opts.limit));
    if (opts.offset) sp.set("offset", String(opts.offset));
    const qs = sp.toString();
    return request<AuditListResult>(`/api/admin/audit${qs ? `?${qs}` : ""}`, {}, true);
  },
  downloadAuditCsv: async (opts: { category?: AuditCategory | "all"; status?: AuditStatus | "all"; q?: string } = {}) => {
    const sp = new URLSearchParams();
    if (opts.category && opts.category !== "all") sp.set("category", opts.category);
    if (opts.status && opts.status !== "all") sp.set("status", opts.status);
    if (opts.q?.trim()) sp.set("q", opts.q.trim());
    const qs = sp.toString();
    const headers = new Headers();
    if (adminToken.get()) headers.set("authorization", `Bearer ${adminToken.get()}`);
    const res = await fetch(`/api/admin/audit/export${qs ? `?${qs}` : ""}`, { headers, credentials: "same-origin" });
    if (!res.ok) throw new ApiError(res.status, `Export impossible (${res.status})`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `apim-monitor-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  },
};

export const auth = {
  me: () => request<AuthMe>("/api/auth/me"),
  demoLogin: (email: string) =>
    request<{ ok: boolean; user: AuthMe["user"] }>("/api/auth/demo-login", {
      method: "POST",
      body: JSON.stringify({ email }),
    }),
  logout: () => request<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
};
