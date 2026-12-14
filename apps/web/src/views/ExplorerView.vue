<script setup lang="ts">
import HelpLink from "../components/ui/HelpLink.vue";
import { useQuery } from "@tanstack/vue-query";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import Icon from "../components/layout/Icon.vue";
import FilterChips from "../components/table/FilterChips.vue";
import SearchBox from "../components/table/SearchBox.vue";
import ViewToggle from "../components/table/ViewToggle.vue";
import TraceDrawer from "../components/TraceDrawer.vue";
import NoConnectionState from "../components/ui/NoConnectionState.vue";
import SkeletonBlock from "../components/ui/SkeletonBlock.vue";
import { useRouteQuery } from "../composables/useRouteQuery";
import { useViewMode } from "../composables/useViewMode";
import { api } from "../lib/api";
import { connectionId } from "../lib/connection";
import { selectedRange as range } from "../lib/range";
import { livePaused } from "../lib/shell";
import { downloadCsv, stamp, toCsv } from "../lib/table";
import type { GatewayRequestLog, RequestStatusFilter } from "../types";

const apiFilter = useRouteQuery<string>("api", "");
const status = useRouteQuery<RequestStatusFilter>("status", "errors", ["errors", "5xx", "4xx", "slow", "all"]);
const q = useRouteQuery<string>("q", "");
const traceId = useRouteQuery<string>("trace", "");
const methodFilter = useRouteQuery<string>("method", "");
const codeFilter = useRouteQuery<string>("code", "");
const subscriptionFilter = useRouteQuery<string>("sub", "");
const minMsFilter = useRouteQuery<string>("minMs", "");
const fromFilter = useRouteQuery<string>("from", "");
const toFilter = useRouteQuery<string>("to", "");
const viewMode = ref<"list" | "grouped">("list");
const view = useViewMode("explorer");
const liveTail = ref(false);

const sortKey = ref<"time" | "code" | "latency">("time");
const sortDir = ref<"asc" | "desc">("desc");
const expandedGroups = ref<Set<string>>(new Set());
const kqlCopied = ref(false);

// Suivi des nouvelles lignes arrivées pendant le mode Live Tail (5 s).
const seenIds = ref<Set<string>>(new Set());
const highlightedIds = ref<Set<string>>(new Set());

const hasConn = computed(() => Boolean(connectionId.value));

const parsedCode = computed(() => {
  const n = Number(codeFilter.value);
  return Number.isInteger(n) && n >= 100 && n <= 599 ? n : undefined;
});
const parsedMinMs = computed(() => {
  const n = Number(minMsFilter.value);
  return Number.isFinite(n) && n > 0 ? n : undefined;
});

function toDatetimeLocalValue(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const fromLocal = computed({
  get: () => toDatetimeLocalValue(fromFilter.value),
  set: (v: string) => {
    fromFilter.value = v ? new Date(v).toISOString() : "";
  },
});
const toLocal = computed({
  get: () => toDatetimeLocalValue(toFilter.value),
  set: (v: string) => {
    toFilter.value = v ? new Date(v).toISOString() : "";
  },
});

const overviewQ = useQuery({
  queryKey: ["overview", connectionId, "7d"],
  queryFn: () => api.overview(connectionId.value, "7d"),
  enabled: hasConn,
});

const consumersQ = useQuery({
  queryKey: ["explorer-consumers", connectionId, range],
  queryFn: () => api.consumers(connectionId.value, range.value),
  enabled: hasConn,
});

const refetchInterval = computed<number | false>(() => {
  if (liveTail.value) return 5_000;
  return livePaused.value ? false : 30_000;
});

const requestsQ = useQuery({
  queryKey: ["requests", connectionId, range, apiFilter, status, q, methodFilter, codeFilter, subscriptionFilter, minMsFilter, fromFilter, toFilter],
  queryFn: () =>
    api.requests(connectionId.value, {
      range: range.value,
      apiId: apiFilter.value || undefined,
      status: status.value,
      q: q.value || undefined,
      method: methodFilter.value || undefined,
      code: parsedCode.value,
      subscription: subscriptionFilter.value || undefined,
      minMs: parsedMinMs.value,
      from: fromFilter.value || undefined,
      to: toFilter.value || undefined,
      limit: 200,
    }),
  enabled: hasConn,
  refetchInterval,
});

watch(
  () => requestsQ.data.value,
  (next) => {
    if (!next) return;
    const ids = next.map((r) => r.correlationId);
    if (liveTail.value && seenIds.value.size > 0) {
      const fresh = ids.filter((id) => !seenIds.value.has(id));
      if (fresh.length) {
        highlightedIds.value = new Set(fresh);
        setTimeout(() => {
          highlightedIds.value = new Set();
        }, 4000);
      }
    }
    seenIds.value = new Set(ids);
  },
);

onBeforeUnmount(() => {
  liveTail.value = false;
});

const apiOptions = computed(() => (overviewQ.data.value ?? []).map((a) => a.apiId).sort());
const subscriptionOptions = computed(() => {
  const fromConsumers = (consumersQ.data.value ?? []).map((c) => c.subscription);
  const fromRows = (requestsQ.data.value ?? []).map((r) => r.subscription).filter((s): s is string => Boolean(s));
  return [...new Set([...fromConsumers, ...fromRows])].sort();
});

const rawRows = computed(() => requestsQ.data.value ?? []);

function toggleSort(key: "time" | "code" | "latency") {
  if (sortKey.value === key) {
    sortDir.value = sortDir.value === "asc" ? "desc" : "asc";
  } else {
    sortKey.value = key;
    sortDir.value = key === "code" ? "desc" : "desc";
  }
}

const rows = computed(() => {
  const dir = sortDir.value === "asc" ? 1 : -1;
  return [...rawRows.value].sort((a, b) => {
    if (sortKey.value === "latency") return dir * (a.totalTimeMs - b.totalTimeMs);
    if (sortKey.value === "code") return dir * (a.responseCode - b.responseCode);
    return dir * (Date.parse(a.time) - Date.parse(b.time));
  });
});

// Mini-histogramme temporel empilé (24 créneaux) au-dessus du tableau.
const histogramBuckets = computed(() => {
  const list = rawRows.value;
  if (!list.length) return [];
  const times = list.map((r) => Date.parse(r.time));
  const minT = fromFilter.value ? Date.parse(fromFilter.value) : Math.min(...times);
  const maxT = toFilter.value ? Date.parse(toFilter.value) : Math.max(...times);
  const span = Math.max(60_000, maxT - minT);
  const count = 24;
  const step = span / count;

  const buckets = Array.from({ length: count }, (_, i) => ({
    idx: i,
    startIso: new Date(minT + i * step).toISOString(),
    endIso: new Date(minT + (i + 1) * step).toISOString(),
    ok2xx: 0,
    err4xx: 0,
    err5xx: 0,
    total: 0,
  }));

  for (const r of list) {
    const t = Date.parse(r.time);
    const idx = Math.min(count - 1, Math.max(0, Math.floor((t - minT) / step)));
    const b = buckets[idx]!;
    b.total += 1;
    if (r.responseCode >= 500) b.err5xx += 1;
    else if (r.responseCode >= 400) b.err4xx += 1;
    else b.ok2xx += 1;
  }
  const maxTotal = Math.max(1, ...buckets.map((b) => b.total));
  return buckets.map((b) => ({
    ...b,
    heightPct: b.total ? Math.max(10, Math.round((b.total / maxTotal) * 100)) : 0,
  }));
});

function selectBucket(b: { startIso: string; endIso: string; total: number }) {
  if (!b.total) return;
  fromFilter.value = b.startIso;
  toFilter.value = b.endIso;
}

// Mode « Groupé par erreur / signature »
type ErrorGroup = {
  key: string;
  apiId: string;
  operation: string;
  responseCode: number;
  errorReason: string | null;
  errorMessage: string | null;
  count: number;
  p95Ms: number;
  distinctIps: number;
  latestTime: string;
  items: GatewayRequestLog[];
};

const groupedRows = computed<ErrorGroup[]>(() => {
  const map = new Map<string, GatewayRequestLog[]>();
  for (const r of rows.value) {
    const key = `${r.apiId}|${r.operation}|${r.responseCode}|${r.errorReason ?? ""}`;
    const arr = map.get(key) ?? [];
    arr.push(r);
    map.set(key, arr);
  }
  const groups: ErrorGroup[] = [];
  for (const [key, items] of map) {
    const first = items[0]!;
    const sortedMs = items.map((i) => i.totalTimeMs).sort((a, b) => a - b);
    const p95Ms = sortedMs[Math.min(sortedMs.length - 1, Math.floor(sortedMs.length * 0.95))] ?? first.totalTimeMs;
    const distinctIps = new Set(items.map((i) => i.callerIp).filter(Boolean)).size;
    groups.push({
      key,
      apiId: first.apiId,
      operation: first.operation,
      responseCode: first.responseCode,
      errorReason: first.errorReason,
      errorMessage: first.errorMessage,
      count: items.length,
      p95Ms,
      distinctIps,
      latestTime: items.reduce((max, i) => (i.time > max ? i.time : max), first.time),
      items,
    });
  }
  return groups.sort((a, b) => b.count - a.count || b.p95Ms - a.p95Ms);
});

function toggleGroup(key: string) {
  const next = new Set(expandedGroups.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  expandedGroups.value = next;
}

const stats = computed(() => {
  const list = rows.value;
  const err5 = list.filter((r) => r.responseCode >= 500).length;
  const err4 = list.filter((r) => r.responseCode >= 400 && r.responseCode < 500).length;
  const avgMs = list.length ? Math.round(list.reduce((a, r) => a + r.totalTimeMs, 0) / list.length) : 0;
  return { count: list.length, err5, err4, avgMs };
});

const hasAdvancedFilters = computed(() =>
  Boolean(apiFilter.value || q.value || methodFilter.value || codeFilter.value || subscriptionFilter.value || minMsFilter.value || fromFilter.value || toFilter.value),
);

function resetFilters() {
  apiFilter.value = "";
  status.value = "errors";
  q.value = "";
  methodFilter.value = "";
  codeFilter.value = "";
  subscriptionFilter.value = "";
  minMsFilter.value = "";
  fromFilter.value = "";
  toFilter.value = "";
}

function openTrace(r: GatewayRequestLog) {
  traceId.value = r.correlationId;
}

function filterByIp(ip: string | null | undefined) {
  if (!ip) return;
  q.value = q.value === ip ? "" : ip;
}

function filterByOperation(op: string) {
  const parts = op.split(" ");
  const needle = parts.length > 1 ? parts.slice(1).join(" ") : op;
  q.value = q.value === needle ? "" : needle;
}

async function copyKqlQuery() {
  const rangeAgo = range.value === "7d" ? "7d" : range.value === "24h" ? "24h" : range.value === "6h" ? "6h" : "1h";
  const lines = ["ApiManagementGatewayLogs"];
  if (fromFilter.value) lines.push(`| where TimeGenerated >= datetime('${fromFilter.value}')`);
  else lines.push(`| where TimeGenerated > ago(${rangeAgo})`);
  if (toFilter.value) lines.push(`| where TimeGenerated <= datetime('${toFilter.value}')`);
  if (apiFilter.value) lines.push(`| where ApiId == "${apiFilter.value}"`);
  if (methodFilter.value) lines.push(`| where Method == "${methodFilter.value}"`);
  if (parsedCode.value !== undefined) lines.push(`| where ResponseCode == ${parsedCode.value}`);
  else if (status.value === "errors") lines.push("| where ResponseCode >= 400");
  else if (status.value === "5xx") lines.push("| where ResponseCode >= 500");
  else if (status.value === "4xx") lines.push("| where ResponseCode >= 400 and ResponseCode < 500");
  else if (status.value === "slow") lines.push("| where TotalTime >= 1000");
  if (parsedMinMs.value !== undefined) lines.push(`| where TotalTime >= ${parsedMinMs.value}`);
  if (subscriptionFilter.value) lines.push(`| where ApimSubscriptionId == "${subscriptionFilter.value}"`);
  if (q.value.trim()) {
    const clean = q.value.trim().replace(/"/g, '\\"');
    lines.push(`| where CorrelationId has "${clean}" or OperationId has "${clean}" or CallerIpAddress has "${clean}"`);
  }
  lines.push(
    "| project TimeGenerated, ApiId, OperationId, Method, ResponseCode, BackendResponseCode, TotalTime, CallerIpAddress, ApimSubscriptionId, CorrelationId, LastErrorReason, LastErrorMessage",
    "| order by TimeGenerated desc",
    "| take 200",
  );
  await navigator.clipboard?.writeText(lines.join("\n"));
  kqlCopied.value = true;
  setTimeout(() => (kqlCopied.value = false), 1800);
}

function exportCsv() {
  downloadCsv(
    `requetes-${range.value}-${stamp()}.csv`,
    toCsv(
      ["Date", "API", "Opération", "Code APIM", "Code Backend", "Total (ms)", "Gateway (ms)", "Backend (ms)", "Abonnement", "IP appelant", "CorrelationId", "Source erreur", "Raison", "Message"],
      rows.value.map((r) => [
        r.time,
        r.apiId,
        r.operation,
        r.responseCode,
        r.backendResponseCode ?? "",
        r.totalTimeMs,
        r.gatewayTimeMs,
        r.backendTimeMs,
        r.subscription ?? "",
        r.callerIp ?? "",
        r.correlationId,
        r.errorSource ?? "",
        r.errorReason ?? "",
        r.errorMessage ?? "",
      ]),
    ),
  );
}

const codeBadge = (code: number) =>
  code >= 500
    ? "bg-red-100 text-red-700 dark:bg-red-950/70 dark:text-red-300"
    : code >= 400
      ? "bg-amber-100 text-amber-700 dark:bg-amber-950/70 dark:text-amber-300"
      : "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300";

const hhmmss = (iso: string) => new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });

// Cinq repères horaires répartis sur l'histogramme (début des créneaux 0, 6, 12, 18 + fin du dernier).
const histogramAxis = computed(() => {
  const b = histogramBuckets.value;
  if (!b.length) return [];
  const last = b[b.length - 1]!;
  return [
    ...[0, 6, 12, 18].map((i) => ({ idx: i, iso: b[Math.min(i, b.length - 1)]!.startIso })),
    { idx: b.length, iso: last.endIso },
  ];
});
</script>

<template>
  <div class="mb-5 flex flex-wrap items-center justify-between gap-3">
    <div>
      <h1 class="flex items-center gap-2 text-xl font-semibold tracking-tight text-slate-900 dark:text-white">
        Explorateur de requêtes & Traces
        <HelpLink doc="guide" anchor="8-explorateur-de-requêtes-et-traces" label="Explorateur" />
      </h1>
      <p class="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
        Inspecte les erreurs, latences et traces bout-en-bout (APIM → Function App → Dépendances) sans ouvrir Log Analytics.
      </p>
    </div>

    <div v-if="connectionId" class="flex flex-wrap items-center gap-2">
      <!-- Toggle Vue Liste / Groupé -->
      <div class="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs dark:border-slate-800 dark:bg-slate-900">
        <button
          type="button"
          class="rounded-md px-2.5 py-1 font-medium transition-colors"
          :class="viewMode === 'list' ? 'bg-white text-slate-900 shadow-2xs dark:bg-slate-800 dark:text-white' : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'"
          @click="viewMode = 'list'"
        >
          Liste
        </button>
        <button
          type="button"
          class="rounded-md px-2.5 py-1 font-medium transition-colors"
          :class="viewMode === 'grouped' ? 'bg-white text-slate-900 shadow-2xs dark:bg-slate-800 dark:text-white' : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'"
          @click="viewMode = 'grouped'"
        >
          Groupé ({{ groupedRows.length }})
        </button>
      </div>

      <!-- Mode Live Tail (5s) -->
      <button
        type="button"
        class="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors"
        :class="
          liveTail
            ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
        "
        @click="liveTail = !liveTail"
      >
        <span class="h-2 w-2 rounded-full" :class="liveTail ? 'animate-ping bg-emerald-500' : 'bg-slate-400'" />
        {{ liveTail ? "Live Tail (5 s) actif" : "Live Tail (5 s)" }}
      </button>

      <button
        type="button"
        class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        @click="copyKqlQuery"
      >
        <Icon :name="kqlCopied ? 'check' : 'terminal'" class="h-3.5 w-3.5" />
        {{ kqlCopied ? "KQL copié" : "Copier KQL" }}
      </button>
    </div>
  </div>

  <NoConnectionState v-if="!connectionId" />

  <template v-else>
    <!-- Barre de filtres principaux -->
    <div class="mb-3 flex flex-wrap items-center gap-2.5">
      <SearchBox v-model="q" label="Rechercher par CorrelationId, opération, IP ou abonnement" placeholder="CorrelationId, opération, IP…" />

      <select v-model="apiFilter" aria-label="Filtrer par API" class="input-surface h-8 px-2.5 text-xs font-medium">
        <option value="">Toutes les API</option>
        <option v-for="id in apiOptions" :key="id" :value="id">{{ id }}</option>
      </select>

      <FilterChips
        v-model="status"
        label="Filtrer par statut HTTP"
        :options="[
          { value: 'errors', label: 'Erreurs (4xx/5xx)' },
          { value: '5xx', label: '5xx serveur' },
          { value: '4xx', label: '4xx client' },
          { value: 'slow', label: 'Lentes (>1 s)' },
          { value: 'all', label: 'Toutes' },
        ]"
      />

      <div class="ml-auto flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
        <span class="tabular-nums">{{ stats.count }} résultat(s) · {{ stats.err5 }} 5xx · moy. {{ stats.avgMs }} ms</span>
        <ViewToggle v-if="viewMode === 'list'" v-model="view" />
        <button
          type="button"
          class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          :disabled="!rows.length"
          @click="exportCsv"
        >
          <Icon name="download" class="h-3.5 w-3.5" />
          CSV
        </button>
      </div>
    </div>

    <!-- Barre de filtres fins (Méthode, Code HTTP, Consommateur, Latence, Plage personnalisée) -->
    <div class="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-900/50">
      <select v-model="methodFilter" aria-label="Méthode HTTP" class="input-surface h-7 px-2 text-xs">
        <option value="">Méthode : Toutes</option>
        <option v-for="m in ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']" :key="m" :value="m">{{ m }}</option>
      </select>

      <input
        v-model="codeFilter"
        type="number"
        min="100"
        max="599"
        placeholder="Code (ex. 502)"
        aria-label="Code HTTP exact"
        class="input-surface h-7 w-28 px-2 text-xs tabular-nums"
      />

      <select v-model="subscriptionFilter" aria-label="Consommateur APIM" class="input-surface h-7 max-w-[180px] px-2 text-xs">
        <option value="">Abonnement : Tous</option>
        <option v-for="sub in subscriptionOptions" :key="sub" :value="sub">{{ sub }}</option>
      </select>

      <select v-model="minMsFilter" aria-label="Seuil de latence minimum" class="input-surface h-7 px-2 text-xs">
        <option value="">Latence : Toutes</option>
        <option value="500">&gt; 500 ms</option>
        <option value="1000">&gt; 1 s</option>
        <option value="2000">&gt; 2 s</option>
        <option value="5000">&gt; 5 s</option>
      </select>

      <label class="flex items-center gap-1 text-slate-500 dark:text-slate-400">
        <span>Du</span>
        <input v-model="fromLocal" type="datetime-local" class="input-surface h-7 px-2 text-[11px]" />
      </label>
      <label class="flex items-center gap-1 text-slate-500 dark:text-slate-400">
        <span>Au</span>
        <input v-model="toLocal" type="datetime-local" class="input-surface h-7 px-2 text-[11px]" />
      </label>

      <button
        v-if="hasAdvancedFilters"
        type="button"
        class="ml-auto font-medium text-sky-700 hover:underline dark:text-sky-400"
        @click="resetFilters"
      >
        Réinitialiser filtres
      </button>
    </div>

    <!-- Mini-histogramme temporel empilé -->
    <div v-if="histogramBuckets.length" class="card-surface mb-4 px-4 py-3">
      <div class="mb-1.5 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
        <span>Répartition temporelle (cliquer sur un créneau pour filtrer)</span>
        <div class="flex items-center gap-3">
          <span class="flex items-center gap-1"><span class="h-2 w-2 rounded-xs bg-red-500" />5xx</span>
          <span class="flex items-center gap-1"><span class="h-2 w-2 rounded-xs bg-amber-400" />4xx</span>
          <span class="flex items-center gap-1"><span class="h-2 w-2 rounded-xs bg-emerald-500" />2xx/3xx</span>
          <button
            v-if="fromFilter || toFilter"
            type="button"
            class="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800 hover:bg-sky-200 dark:bg-sky-950 dark:text-sky-300"
            @click="((fromFilter = ''), (toFilter = ''))"
          >
            Effacer créneau
          </button>
        </div>
      </div>
      <div class="flex h-12 items-end gap-1">
        <button
          v-for="b in histogramBuckets"
          :key="b.idx"
          type="button"
          class="group flex h-full flex-1 flex-col justify-end rounded-t transition-opacity hover:opacity-80 disabled:cursor-default"
          :disabled="!b.total"
          :title="`${hhmmss(b.startIso)} → ${hhmmss(b.endIso)} : ${b.total} req (${b.err5xx} 5xx, ${b.err4xx} 4xx, ${b.ok2xx} OK)`"
          @click="selectBucket(b)"
        >
          <div v-if="b.total" class="flex w-full flex-col overflow-hidden rounded-t-xs" :style="{ height: `${b.heightPct}%` }">
            <div v-if="b.err5xx" class="bg-red-500" :style="{ flexGrow: b.err5xx }" />
            <div v-if="b.err4xx" class="bg-amber-400" :style="{ flexGrow: b.err4xx }" />
            <div v-if="b.ok2xx" class="bg-emerald-500" :style="{ flexGrow: b.ok2xx }" />
          </div>
          <div v-else class="h-0.5 w-full bg-slate-200 dark:bg-slate-800" />
        </button>
      </div>
      <!-- Axe horaire : début, quart, milieu, trois quarts, fin -->
      <div class="mt-1 flex justify-between text-[10px] tabular-nums text-slate-400 dark:text-slate-500" aria-hidden="true">
        <span v-for="b in histogramAxis" :key="b.idx">{{ hhmm(b.iso) }}</span>
      </div>
    </div>

    <SkeletonBlock v-if="requestsQ.isPending.value" :rows="6" height="h-72" />
    <div v-else-if="requestsQ.error.value" class="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300">
      Erreur: {{ requestsQ.error.value.message }}
    </div>

    <!-- Mode Groupé par erreur / signature -->
    <div v-else-if="viewMode === 'grouped'" class="card-surface divide-y divide-slate-100 dark:divide-slate-800">
      <div
        v-for="g in groupedRows"
        :key="g.key"
        class="p-4 transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-900/50"
      >
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <button
              type="button"
              class="inline-flex h-6 w-6 items-center justify-center rounded border border-slate-200 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300"
              :aria-expanded="expandedGroups.has(g.key)"
              @click="toggleGroup(g.key)"
            >
              <Icon name="chevron" class="h-3.5 w-3.5 transition-transform" :class="expandedGroups.has(g.key) ? 'rotate-90' : ''" />
            </button>
            <span class="rounded px-1.5 py-0.5 font-mono text-xs font-semibold" :class="codeBadge(g.responseCode)">
              {{ g.responseCode }}
            </span>
            <span class="font-mono text-xs font-semibold text-sky-700 dark:text-sky-400">{{ g.apiId }}</span>
            <span class="font-mono text-xs font-medium text-slate-800 dark:text-slate-200">{{ g.operation }}</span>
            <span v-if="g.errorReason" class="rounded bg-red-50 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-red-700 dark:bg-red-950/60 dark:text-red-300">
              {{ g.errorReason }}
            </span>
          </div>

          <div class="flex items-center gap-4 text-xs tabular-nums text-slate-600 dark:text-slate-300">
            <span class="rounded-full bg-slate-100 px-2 py-0.5 font-semibold dark:bg-slate-800">{{ g.count }}×</span>
            <span>p95 <strong>{{ g.p95Ms }} ms</strong></span>
            <span>{{ g.distinctIps }} IP(s)</span>
            <span class="text-slate-400">{{ hhmmss(g.latestTime) }}</span>
          </div>
        </div>
        <p v-if="g.errorMessage" class="mt-1 pl-8 font-mono text-[11px] text-slate-500 dark:text-slate-400">{{ g.errorMessage }}</p>

        <div v-if="expandedGroups.has(g.key)" class="mt-3 space-y-1 pl-8">
          <button
            v-for="item in g.items.slice(0, 15)"
            :key="item.correlationId"
            type="button"
            class="flex w-full items-center justify-between rounded-lg border border-slate-200/80 px-3 py-1.5 text-left text-xs hover:bg-sky-50/70 dark:border-slate-800 dark:hover:bg-sky-950/40"
            @click="openTrace(item)"
          >
            <span class="font-mono text-slate-500">{{ hhmmss(item.time) }} · IP {{ item.callerIp ?? "—" }} · {{ item.subscription ?? "—" }}</span>
            <span class="flex items-center gap-3 font-mono">
              <span>{{ item.totalTimeMs }} ms</span>
              <span class="text-sky-700 underline dark:text-sky-400">{{ item.correlationId.slice(0, 12) }}…</span>
            </span>
          </button>
        </div>
      </div>
      <div v-if="!groupedRows.length" class="px-4 py-10 text-center text-sm text-slate-500 dark:text-slate-400">
        Aucune signature d'erreur correspondante sur cette plage.
      </div>
    </div>

    <!-- Mode Liste : tableau -->
    <div v-else-if="view === 'table'" class="card-surface overflow-x-auto">
      <table class="w-full text-xs">
        <caption class="sr-only">Requêtes récentes de la passerelle APIM</caption>
        <thead class="border-b border-slate-200 bg-slate-50/80 text-left text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
          <tr>
            <th class="whitespace-nowrap px-3 py-2.5 font-medium">
              <button type="button" class="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white" @click="toggleSort('time')">
                Heure <span v-if="sortKey === 'time'">{{ sortDir === 'asc' ? '↑' : '↓' }}</span>
              </button>
            </th>
            <th class="whitespace-nowrap px-3 py-2.5 font-medium">API</th>
            <th class="whitespace-nowrap px-3 py-2.5 font-medium">Opération</th>
            <th class="whitespace-nowrap px-3 py-2.5 font-medium">
              <button type="button" class="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white" @click="toggleSort('code')">
                APIM → Back <span v-if="sortKey === 'code'">{{ sortDir === 'asc' ? '↑' : '↓' }}</span>
              </button>
            </th>
            <th class="whitespace-nowrap px-3 py-2.5 font-medium">
              <button type="button" class="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white" @click="toggleSort('latency')">
                Temps <span class="font-normal text-slate-400">(<span class="text-indigo-500">●</span>/<span class="text-sky-500">●</span>)</span>
                <span v-if="sortKey === 'latency'">{{ sortDir === 'asc' ? '↑' : '↓' }}</span>
              </button>
            </th>
            <th class="px-3 py-2.5 font-medium">Cause / Message</th>
            <th class="whitespace-nowrap px-3 py-2.5 font-medium">IP</th>
            <th class="whitespace-nowrap px-3 py-2.5 font-medium">CorrelationId</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-100 dark:divide-slate-800/80">
          <tr
            v-for="r in rows"
            :key="`${r.correlationId}-${r.time}`"
            class="cursor-pointer transition-colors hover:bg-sky-50/60 dark:hover:bg-sky-950/30"
            :class="highlightedIds.has(r.correlationId) ? 'bg-emerald-50/80 dark:bg-emerald-950/30' : ''"
            @click="openTrace(r)"
          >
            <td class="whitespace-nowrap px-3 py-2.5 tabular-nums text-slate-500 dark:text-slate-400">{{ hhmmss(r.time) }}</td>
            <td class="whitespace-nowrap px-3 py-2.5">
              <RouterLink
                :to="{ name: 'api', params: { apiId: r.apiId } }"
                class="font-mono font-semibold text-sky-700 hover:underline dark:text-sky-400"
                @click.stop
              >
                {{ r.apiId }}
              </RouterLink>
            </td>
            <td class="max-w-[200px] truncate whitespace-nowrap px-3 py-2.5 font-mono text-slate-800 dark:text-slate-200" :title="r.operation">
              <button type="button" class="hover:text-sky-700 hover:underline dark:hover:text-sky-400" @click.stop="filterByOperation(r.operation)">
                {{ r.operation }}
              </button>
            </td>
            <td class="whitespace-nowrap px-3 py-2.5 font-mono">
              <span class="rounded px-1.5 py-0.5 font-semibold" :class="codeBadge(r.responseCode)">{{ r.responseCode }}</span>
              <span v-if="r.backendResponseCode !== null" class="ml-1 text-slate-400">→ {{ r.backendResponseCode }}</span>
            </td>
            <td class="whitespace-nowrap px-3 py-2.5">
              <div class="flex items-center gap-1.5">
                <span class="w-12 text-right font-semibold tabular-nums">{{ r.totalTimeMs }} ms</span>
                <div class="flex h-1.5 w-14 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" :title="`APIM ${r.gatewayTimeMs} ms · Backend ${r.backendTimeMs} ms`">
                  <div class="bg-indigo-500" :style="{ width: `${r.totalTimeMs ? (r.gatewayTimeMs / r.totalTimeMs) * 100 : 0}%` }" />
                  <div class="bg-sky-500" :style="{ width: `${r.totalTimeMs ? (r.backendTimeMs / r.totalTimeMs) * 100 : 0}%` }" />
                </div>
              </div>
            </td>
            <td class="max-w-[210px] truncate px-3 py-2.5 text-slate-600 dark:text-slate-300">
              <span v-if="r.errorReason" class="mr-1 font-medium text-red-700 dark:text-red-400">{{ r.errorReason }}</span>
              <span v-if="r.errorMessage" class="text-slate-500 dark:text-slate-400">{{ r.errorMessage }}</span>
              <span v-else-if="!r.errorReason" class="text-slate-400">—</span>
            </td>
            <td class="whitespace-nowrap px-3 py-2.5 font-mono text-slate-500 dark:text-slate-400">
              <button
                v-if="r.callerIp"
                type="button"
                class="hover:text-sky-700 hover:underline dark:hover:text-sky-400"
                title="Filtrer sur cette IP"
                @click.stop="filterByIp(r.callerIp)"
              >
                {{ r.callerIp }}
              </button>
              <span v-else>—</span>
            </td>
            <td class="whitespace-nowrap px-3 py-2.5 font-mono text-sky-700 underline decoration-sky-400/50 dark:text-sky-400">
              {{ r.correlationId.slice(0, 10) }}…
            </td>
          </tr>
          <tr v-if="!rows.length">
            <td colspan="8" class="px-4 py-10 text-center text-sm text-slate-500 dark:text-slate-400">
              Aucune requête ne correspond à ces critères sur la plage sélectionnée.
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- Mode Liste : vignettes -->
    <ul v-else class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="Requêtes récentes de la passerelle APIM">
      <li
        v-for="r in rows"
        :key="`${r.correlationId}-${r.time}`"
        class="card-surface flex cursor-pointer flex-col gap-2 p-4 transition-colors hover:bg-sky-50/60 dark:hover:bg-sky-950/30"
        :class="highlightedIds.has(r.correlationId) ? 'bg-emerald-50/80 dark:bg-emerald-950/30' : ''"
        @click="openTrace(r)"
      >
        <div class="flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
          <span class="flex items-center gap-1">
            <span class="rounded px-1.5 py-0.5 font-semibold" :class="codeBadge(r.responseCode)">{{ r.responseCode }}</span>
            <span v-if="r.backendResponseCode !== null" class="text-slate-400">→ {{ r.backendResponseCode }}</span>
          </span>
          <span class="tabular-nums text-slate-500 dark:text-slate-400">{{ hhmmss(r.time) }}</span>
        </div>
        <div class="min-w-0">
          <RouterLink :to="{ name: 'api', params: { apiId: r.apiId } }" class="break-all font-mono text-xs font-semibold text-sky-700 hover:underline dark:text-sky-400" @click.stop>{{ r.apiId }}</RouterLink>
          <button type="button" class="mt-0.5 block break-all text-left font-mono text-xs text-slate-800 hover:text-sky-700 hover:underline dark:text-slate-200 dark:hover:text-sky-400" @click.stop="filterByOperation(r.operation)">
            {{ r.operation }}
          </button>
        </div>
        <div class="flex items-center gap-2 text-xs">
          <span class="font-semibold tabular-nums">{{ r.totalTimeMs }} ms</span>
          <div class="flex h-1.5 w-20 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" :title="`APIM ${r.gatewayTimeMs} ms · Backend ${r.backendTimeMs} ms`">
            <div class="bg-indigo-500" :style="{ width: `${r.totalTimeMs ? (r.gatewayTimeMs / r.totalTimeMs) * 100 : 0}%` }" />
            <div class="bg-sky-500" :style="{ width: `${r.totalTimeMs ? (r.backendTimeMs / r.totalTimeMs) * 100 : 0}%` }" />
          </div>
        </div>
        <p v-if="r.errorReason || r.errorMessage" class="text-xs text-slate-600 dark:text-slate-300">
          <span v-if="r.errorReason" class="mr-1 font-medium text-red-700 dark:text-red-400">{{ r.errorReason }}</span>
          <span v-if="r.errorMessage" class="text-slate-500 dark:text-slate-400">{{ r.errorMessage }}</span>
        </p>
        <div class="mt-auto flex flex-wrap items-center justify-between gap-2 pt-1 font-mono text-[11px] text-slate-500 dark:text-slate-400">
          <button v-if="r.callerIp" type="button" class="hover:text-sky-700 hover:underline dark:hover:text-sky-400" title="Filtrer sur cette IP" @click.stop="filterByIp(r.callerIp)">{{ r.callerIp }}</button>
          <span v-else>—</span>
          <span class="text-sky-700 underline decoration-sky-400/50 dark:text-sky-400">{{ r.correlationId.slice(0, 10) }}…</span>
        </div>
      </li>
      <li v-if="!rows.length" class="card-surface col-span-full p-8 text-center text-sm text-slate-500 dark:text-slate-400">
        Aucune requête ne correspond à ces critères sur la plage sélectionnée.
      </li>
    </ul>

    <TraceDrawer :correlation-id="traceId || null" @close="traceId = ''" />
  </template>
</template>
