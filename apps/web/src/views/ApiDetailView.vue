<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import ApiAlertsPanel from "../components/ApiAlertsPanel.vue";
import BackendSection from "../components/BackendSection.vue";
import ChangeCompareDrawer from "../components/ChangeCompareDrawer.vue";
import ConsumersTable from "../components/ConsumersTable.vue";
import HealthBadge from "../components/HealthBadge.vue";
import Icon from "../components/layout/Icon.vue";
import SearchBox from "../components/table/SearchBox.vue";
import ViewToggle from "../components/table/ViewToggle.vue";
import { useViewMode } from "../composables/useViewMode";
import TimeSeriesChart from "../components/TimeSeriesChart.vue";
import TraceDrawer from "../components/TraceDrawer.vue";
import KpiCard from "../components/ui/KpiCard.vue";
import NoConnectionState from "../components/ui/NoConnectionState.vue";
import SkeletonBlock from "../components/ui/SkeletonBlock.vue";
import { useRouteQuery } from "../composables/useRouteQuery";
import { api } from "../lib/api";
import { CHANGE_BADGE_CLASS, CHANGE_ICON_NAME, CHANGE_LABEL, concerns, whereOf } from "../lib/changes";
import { connectionId } from "../lib/connection";
import { reasonLabel } from "../lib/health";
import { selectedRange as range } from "../lib/range";
import { livePaused } from "../lib/shell";
import type { ChangeEvent, CompareOffset, RequestStatusFilter } from "../types";

const props = defineProps<{ apiId: string }>();
const tab = useRouteQuery<"overview" | "operations" | "consumers" | "backend" | "errors" | "alerts">("tab", "overview", [
  "overview",
  "operations",
  "consumers",
  "backend",
  "errors",
  "alerts",
]);
const opQuery = ref("");
const reqStatus = ref<RequestStatusFilter>("errors");
const showSplitLatency = ref(true);
const compare = ref<"none" | CompareOffset>("none");
const activeCorrelationId = ref<string | null>(null);
const comparingChange = ref<ChangeEvent | null>(null);
const diagCollapsed = ref(false);

const refetchInterval = computed(() => (livePaused.value ? false : 30_000));
const hasConn = computed(() => Boolean(connectionId.value));

const series = useQuery({ queryKey: ["timeseries", connectionId, props.apiId, range], queryFn: () => api.timeseries(connectionId.value, props.apiId, range.value), enabled: hasConn, refetchInterval });
const compareQ = useQuery({
  queryKey: ["timeseries-compare", connectionId, props.apiId, range, compare],
  queryFn: () => api.timeseriesCompare(connectionId.value, props.apiId, range.value, compare.value as CompareOffset),
  enabled: computed(() => hasConn.value && compare.value !== "none"),
  refetchInterval,
});
const ops = useQuery({ queryKey: ["operations", connectionId, props.apiId, range], queryFn: () => api.operations(connectionId.value, props.apiId, range.value), enabled: hasConn, refetchInterval });
const consumersQ = useQuery({
  queryKey: ["api-consumers", connectionId, props.apiId, range],
  queryFn: () => api.apiConsumers(connectionId.value, props.apiId, range.value),
  enabled: hasConn,
  refetchInterval,
});
const codes = useQuery({ queryKey: ["status-codes", connectionId, props.apiId, range], queryFn: () => api.statusCodes(connectionId.value, props.apiId, range.value), enabled: hasConn, refetchInterval });
const changesQ = useQuery({ queryKey: ["changes", connectionId, range], queryFn: () => api.changes(connectionId.value, range.value), enabled: hasConn, retry: false, refetchInterval });
const overview = useQuery({ queryKey: ["overview", connectionId, range], queryFn: () => api.overview(connectionId.value, range.value), enabled: hasConn, refetchInterval });
const apiThresholdsQ = useQuery({ queryKey: ["api-thresholds", connectionId, props.apiId], queryFn: () => api.apiThresholds(connectionId.value, props.apiId), enabled: hasConn, retry: false });
const apiRulesQ = useQuery({ queryKey: ["rules", connectionId], queryFn: () => api.rules(connectionId.value), enabled: hasConn, retry: false, refetchInterval });
const apiRulesCount = computed(() =>
  (apiRulesQ.data.value?.rules ?? []).filter((r) => r.enabled && (r.apiId === props.apiId || r.apiId === null)).length,
);
const maintenancesQ = useQuery({ queryKey: ["maintenances", connectionId], queryFn: () => api.maintenances(connectionId.value), enabled: hasConn, retry: false, refetchInterval });
const activeMaintenance = computed(() =>
  (maintenancesQ.data.value ?? []).find((m) => m.active && (m.apiId === null || m.apiId === props.apiId)),
);
const backendQ = useQuery({ queryKey: ["backend", connectionId, props.apiId, range], queryFn: () => api.backend(connectionId.value, props.apiId, range.value), enabled: hasConn, retry: false, refetchInterval });
const requestsQ = useQuery({
  queryKey: ["requests", connectionId, props.apiId, range, reqStatus, opQuery],
  queryFn: () => api.requests(connectionId.value, { range: range.value, apiId: props.apiId, status: reqStatus.value, q: opQuery.value || undefined, limit: 80 }),
  enabled: hasConn,
  refetchInterval,
});

const current = computed(() => overview.data.value?.find((a) => a.apiId === props.apiId));
const anomalyMap = computed(() => new Map((current.value?.failingOperations ?? []).map((o) => [o.operation, o])));
const relevantChanges = computed(() => (changesQ.data.value?.events ?? []).filter((c) => concerns(c, props.apiId)));
const filteredOps = computed(() => {
  const needle = opQuery.value.trim().toLowerCase();
  const list = ops.data.value ?? [];
  return needle ? list.filter((o) => o.operation.toLowerCase().includes(needle)) : list;
});

// Diagnostic automatique: attribue l'origine (APIM vs Backend), la cause, le changement récent et l'exception dominante.
const diagnostic = computed(() => {
  const cur = current.value;
  if (!cur) return null;
  const hasIssue = cur.health === "down" || cur.health === "degraded" || cur.errorRate >= 0.01 || Boolean(cur.failingOperations?.length);
  if (!hasIssue) return null;

  const backendShare = cur.p95Ms ? Math.round((cur.backendP95Ms / cur.p95Ms) * 100) : 0;
  const origin =
    cur.healthReason === "operation_errors" && cur.failingOperations?.length
      ? `Anomalie localisée sur la route ${cur.failingOperations[0]!.operation} (${(cur.failingOperations[0]!.errorRate * 100).toFixed(1)} % d'erreurs sur 15 min)`
      : cur.healthReason === "traffic_drop" || cur.healthReason === "silence"
        ? "Chute du trafic entrant (vérifier les consommateurs, la politique APIM ou le routage)"
        : backendShare >= 65
          ? `Origine probable côté Backend (${backendShare} % du temps p95 vient du backend)`
          : `Overhead APIM significatif (${100 - backendShare} % du temps p95 côté passerelle)`;

  const recentChange = relevantChanges.value[0] ?? null;
  const topExc = (backendQ.data.value ?? []).flatMap((b) => b.topExceptions).sort((a, b) => b.count - a.count)[0] ?? null;
  return { cur, origin, recentChange, topExc };
});

const totalCodes = computed(() => Math.max(1, (codes.data.value ?? []).reduce((a, c) => a + c.count, 0)));
const maxCount = computed(() => Math.max(1, ...(codes.data.value ?? []).map((c) => c.count)));
const codeColor = (code: number) => (code >= 500 ? "bg-red-500" : code >= 400 ? "bg-amber-500" : "bg-emerald-500");
const fmtTime = (iso: string) => new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
const view = useViewMode("api-detail");
const hhmmss = (iso: string) => new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const fmt = (n: number) => n.toLocaleString("fr-FR");

function inspectOperationErrors(op: string) {
  opQuery.value = op.replace(/^\w+\s+/, "");
  reqStatus.value = "errors";
  tab.value = "errors";
}
</script>

<template>
  <div class="mb-2 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
    <RouterLink to="/" class="hover:text-slate-900 dark:hover:text-white">Vue d'ensemble</RouterLink>
    <span>/</span>
    <span class="font-mono font-medium text-slate-700 dark:text-slate-200">{{ apiId }}</span>
  </div>

  <div class="mb-5 flex flex-wrap items-center justify-between gap-3">
    <div class="flex flex-wrap items-center gap-3">
      <h1 class="font-mono text-xl font-semibold text-slate-900 dark:text-white">{{ apiId }}</h1>
      <HealthBadge v-if="current" :health="current.health" :reason="current.healthReason" />
      <span
        v-if="activeMaintenance"
        class="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2.5 py-0.5 text-xs font-medium text-sky-800 dark:bg-sky-950 dark:text-sky-300"
      >
        <Icon name="clock" class="h-3 w-3" />
        En maintenance ({{ activeMaintenance.reason }})
      </span>
    </div>
    <div class="flex items-center gap-2">
      <RouterLink
        :to="{ path: '/explorer', query: { api: apiId, range, status: 'errors' } }"
        class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
      >
        <Icon name="terminal" class="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
        Explorateur complet
      </RouterLink>
    </div>
  </div>

  <NoConnectionState v-if="!connectionId" />
  <SkeletonBlock v-else-if="series.isPending.value" :rows="4" height="h-80" />
  <div v-else-if="series.error.value" class="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300">
    Erreur: {{ series.error.value.message }}
  </div>

  <template v-else-if="series.data.value">
    <!-- Bandeau KPI compact (1 carte unifiée au lieu de 5 boîtes) -->
    <div v-if="current" class="card-surface mb-4 grid grid-cols-2 divide-y divide-slate-100 sm:grid-cols-3 lg:grid-cols-5 lg:divide-x lg:divide-y-0 dark:divide-slate-800">
      <div class="px-4 py-3">
        <div class="text-[11px] font-medium text-slate-500 dark:text-slate-400">Disponibilité</div>
        <div
          class="mt-0.5 text-xl font-semibold tabular-nums"
          :class="
            current.availability >= (apiThresholdsQ.data.value?.sloTarget ?? 0.999)
              ? 'text-emerald-600 dark:text-emerald-400'
              : current.availability >= (apiThresholdsQ.data.value?.sloTarget ?? 0.999) - 0.01
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-red-600 dark:text-red-400'
          "
        >
          {{ (current.availability * 100).toFixed(2) }} %
        </div>
        <div class="text-[11px] text-slate-400 dark:text-slate-500">5xx : {{ fmt(current.errors) }}</div>
      </div>

      <div class="px-4 py-3">
        <div class="text-[11px] font-medium text-slate-500 dark:text-slate-400">Requêtes</div>
        <div class="mt-0.5 text-xl font-semibold tabular-nums text-sky-600 dark:text-sky-400">{{ fmt(current.requests) }}</div>
        <div class="text-[11px] text-slate-400 dark:text-slate-500">4xx : {{ fmt(current.errors4xx) }}</div>
      </div>

      <div class="px-4 py-3">
        <div class="text-[11px] font-medium text-slate-500 dark:text-slate-400">Taux d'erreur 5xx</div>
        <div
          class="mt-0.5 text-xl font-semibold tabular-nums"
          :class="
            current.errorRate >= (apiThresholdsQ.data.value?.downErrorRate ?? 0.1)
              ? 'text-red-600 dark:text-red-400'
              : current.errorRate >= (apiThresholdsQ.data.value?.degradedErrorRate ?? 0.02)
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-slate-900 dark:text-white'
          "
        >
          {{ (current.errorRate * 100).toFixed(2) }} %
        </div>
        <div class="text-[11px] text-slate-400 dark:text-slate-500">SLO : {{ ((apiThresholdsQ.data.value?.sloTarget ?? 0.999) * 100).toFixed(2) }} %</div>
      </div>

      <div class="px-4 py-3">
        <div class="text-[11px] font-medium text-slate-500 dark:text-slate-400">Latence p95</div>
        <div
          class="mt-0.5 text-xl font-semibold tabular-nums"
          :class="current.p95Ms >= (apiThresholdsQ.data.value?.degradedP95Ms ?? 800) ? 'text-amber-600 dark:text-amber-400' : 'text-slate-900 dark:text-white'"
        >
          {{ current.p95Ms }} ms
        </div>
        <div class="text-[11px] text-slate-400 dark:text-slate-500">p50 {{ current.p50Ms }} · p99 {{ current.p99Ms }} ms</div>
      </div>

      <div class="col-span-2 px-4 py-3 sm:col-span-1">
        <div class="text-[11px] font-medium text-slate-500 dark:text-slate-400">Répartition p95</div>
        <div class="mt-0.5 text-xl font-semibold tabular-nums text-slate-900 dark:text-white">{{ current.backendP95Ms }} ms</div>
        <div class="text-[11px] text-slate-400 dark:text-slate-500">Backend {{ current.backendP95Ms }} · APIM {{ current.gatewayP95Ms }} ms</div>
      </div>
    </div>

    <!-- Carte de diagnostic automatique (complète sur Vue globale, compacte ailleurs) -->
    <section
      v-if="diagnostic"
      class="mb-4 rounded-xl border px-4 py-3"
      :class="
        diagnostic.cur.health === 'down'
          ? 'border-red-200 bg-red-50/70 dark:border-red-900/70 dark:bg-red-950/35'
          : 'border-amber-200 bg-amber-50/70 dark:border-amber-900/70 dark:bg-amber-950/30'
      "
      aria-label="Diagnostic automatique"
    >
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0 flex-1 space-y-1.5">
          <div class="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
            <Icon name="sparkles" class="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" />
            <span>Diagnostic automatique · {{ diagnostic.cur.healthReason ? reasonLabel(diagnostic.cur.healthReason) : "anomalie détectée" }}</span>
            <span v-if="tab !== 'overview' || diagCollapsed" class="text-xs font-normal text-slate-600 dark:text-slate-300">
              — {{ diagnostic.origin }}
            </span>
          </div>
          <ul v-if="tab === 'overview' && !diagCollapsed" class="space-y-1 text-xs text-slate-700 dark:text-slate-300">
            <li>• <strong>Attribution :</strong> {{ diagnostic.origin }}</li>
            <li v-if="diagnostic.cur.failingOperations?.length">
              • <strong>Route(s) en anomalie (15 min) :</strong>{{ " " }}
              <span v-for="(fop, idx) in diagnostic.cur.failingOperations.slice(0, 2)" :key="fop.operation">
                <template v-if="idx > 0">, </template>
                <code class="font-mono font-semibold">{{ fop.operation }}</code>
                ({{ fop.errors }}/{{ fop.requests }} · {{ (fop.errorRate * 100).toFixed(1) }} %)
              </span>
              <button
                v-if="diagnostic.cur.failingOperations.length > 2"
                type="button"
                class="ml-1 font-medium text-sky-700 hover:underline dark:text-sky-400"
                @click="tab = 'operations'"
              >
                +{{ diagnostic.cur.failingOperations.length - 2 }} autre(s)
              </button>
            </li>
            <li v-if="diagnostic.recentChange">
              • <strong>Changement corrélé :</strong> {{ CHANGE_LABEL[diagnostic.recentChange.kind] }} sur
              <code class="font-mono">{{ whereOf(diagnostic.recentChange) }}</code> ({{ fmtTime(diagnostic.recentChange.time) }})
            </li>
            <li v-if="diagnostic.topExc">
              • <strong>Exception backend dominante :</strong>{{ " " }}
              <code class="font-mono font-semibold">{{ diagnostic.topExc.type }}</code>
              <span v-if="diagnostic.topExc.where"> dans <code class="font-mono">{{ diagnostic.topExc.where }}</code></span>
              ({{ fmt(diagnostic.topExc.count) }}×)
            </li>
          </ul>
        </div>
        <div class="flex shrink-0 items-center gap-2">
          <button
            v-if="tab === 'overview'"
            type="button"
            class="rounded-md px-2 py-1 text-xs font-medium text-slate-600 hover:bg-white/60 dark:text-slate-300 dark:hover:bg-slate-800/60"
            @click="diagCollapsed = !diagCollapsed"
          >
            {{ diagCollapsed ? "Détails" : "Réduire" }}
          </button>
          <button
            v-if="tab !== 'errors'"
            type="button"
            class="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-800 dark:bg-sky-600 dark:hover:bg-sky-500"
            @click="((reqStatus = 'errors'), (tab = 'errors'))"
          >
            Inspecter les erreurs →
          </button>
        </div>
      </div>
    </section>

    <!-- Onglets de la fiche API -->
    <div class="mb-4 flex flex-wrap gap-1 border-b border-slate-200 dark:border-slate-800" role="tablist">
      <button
        v-for="t in [
          { id: 'overview', label: 'Vue globale' },
          { id: 'operations', label: `Opérations (${ops.data.value?.length ?? 0})` },
          { id: 'consumers', label: `Consommateurs (${consumersQ.data.value?.length ?? 0})` },
          { id: 'backend', label: 'Backend & Dépendances' },
          { id: 'errors', label: `Erreurs récentes (${requestsQ.data.value?.length ?? 0})` },
          { id: 'alerts', label: `Alertes & Seuils (${apiRulesCount})` },
        ] as const"
        :key="t.id"
        role="tab"
        type="button"
        :aria-selected="tab === t.id"
        class="-mb-px border-b-2 px-3.5 py-2.5 text-xs font-semibold transition-colors"
        :class="
          tab === t.id
            ? 'border-sky-600 text-sky-700 dark:border-sky-400 dark:text-sky-300'
            : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
        "
        @click="tab = t.id"
      >
        {{ t.label }}
      </button>
    </div>

    <!-- Onglet 1: Vue globale -->
    <div v-if="tab === 'overview'" class="space-y-4">
      <div class="card-surface p-4 sm:p-5">
        <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 class="text-sm font-semibold text-slate-900 dark:text-white">Trafic, erreurs &amp; latence</h2>
          <div class="flex flex-wrap items-center gap-3">
            <div class="inline-flex rounded-lg border border-slate-200 p-0.5 text-xs dark:border-slate-700" role="group" aria-label="Comparer à une période précédente">
              <button
                v-for="opt in [
                  { id: 'none', label: 'Sans comparaison' },
                  { id: '1d', label: 'vs J-1' },
                  { id: '7d', label: 'vs J-7' },
                ] as const"
                :key="opt.id"
                type="button"
                class="rounded-md px-2 py-0.5 font-medium transition-colors"
                :class="compare === opt.id ? 'bg-sky-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'"
                @click="compare = opt.id"
              >
                {{ opt.label }}
              </button>
            </div>
            <label class="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
              <input v-model="showSplitLatency" type="checkbox" class="rounded border-slate-300" />
              Superposer p95 Backend
            </label>
          </div>
        </div>

        <div
          v-if="compare !== 'none' && compareQ.data.value"
          class="mb-2 flex flex-wrap items-center gap-2 text-[11px]"
        >
          <span class="font-medium text-slate-500 dark:text-slate-400">
            Écart vs {{ compare === '7d' ? 'J-7' : 'J-1' }} :
          </span>
          <span
            v-if="compareQ.data.value.deltas.requestsPct !== null"
            class="rounded-full bg-slate-100 px-2 py-0.5 font-mono font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            Trafic {{ compareQ.data.value.deltas.requestsPct >= 0 ? '+' : '' }}{{ (compareQ.data.value.deltas.requestsPct * 100).toFixed(1) }} %
          </span>
          <span
            class="rounded-full px-2 py-0.5 font-mono font-medium"
            :class="compareQ.data.value.deltas.p95DeltaMs > 50 ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300' : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200'"
          >
            p95 {{ compareQ.data.value.deltas.p95DeltaMs >= 0 ? '+' : '' }}{{ compareQ.data.value.deltas.p95DeltaMs }} ms
          </span>
          <span
            class="rounded-full px-2 py-0.5 font-mono font-medium"
            :class="compareQ.data.value.deltas.errorRatePts > 0.5 ? 'bg-red-100 text-red-700 dark:bg-red-950/70 dark:text-red-300' : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200'"
          >
            Erreurs {{ compareQ.data.value.deltas.errorRatePts >= 0 ? '+' : '' }}{{ compareQ.data.value.deltas.errorRatePts }} pts
          </span>
        </div>

        <TimeSeriesChart
          :points="series.data.value"
          :changes="relevantChanges"
          :show-split="showSplitLatency"
          :compare-points="compare === 'none' ? [] : (compareQ.data.value?.points ?? [])"
          :compare-label="compare === '7d' ? 'J-7' : 'J-1'"
        />
      </div>

      <div class="grid gap-4 lg:grid-cols-3">
        <section class="card-surface p-5 lg:col-span-2">
          <h2 class="mb-3 text-sm font-semibold text-slate-900 dark:text-white">Changements sur la période</h2>
          <p v-if="!relevantChanges.length" class="text-sm text-slate-500 dark:text-slate-400">Aucun changement sur cette plage.</p>
          <ul v-else class="divide-y divide-slate-100 text-xs dark:divide-slate-800">
            <li v-for="c in relevantChanges.slice(0, 8)" :key="c.id" class="flex flex-wrap items-center gap-2.5 py-2">
              <span class="w-32 shrink-0 tabular-nums text-slate-500 dark:text-slate-400">{{ fmtTime(c.time) }}</span>
              <span class="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-medium" :class="CHANGE_BADGE_CLASS[c.kind]">
                <Icon :name="CHANGE_ICON_NAME[c.kind]" class="h-3 w-3" />
                {{ CHANGE_LABEL[c.kind] }}
              </span>
              <span class="font-medium text-slate-700 dark:text-slate-200">{{ whereOf(c) }}</span>
              <span v-if="c.status === 'failed'" class="rounded bg-red-100 px-1.5 py-0.5 font-semibold text-red-700 dark:bg-red-950 dark:text-red-300">Échec</span>
              <button
                type="button"
                class="ml-auto rounded px-2 py-0.5 font-medium text-sky-700 hover:bg-sky-50 dark:text-sky-400 dark:hover:bg-sky-950/60"
                @click="comparingChange = c"
              >
                Avant / Après
              </button>
            </li>
          </ul>
          <p v-if="relevantChanges.length" class="mt-3 text-xs text-slate-500 dark:text-slate-400">
            {{ relevantChanges.length }} changement{{ relevantChanges.length > 1 ? "s" : "" }} sur la période. Un déploiement ou une configuration juste avant la hausse d'erreurs est une piste sérieuse.
            <template v-if="relevantChanges.length > 8">Seuls les 8 plus récents sont listés.</template>
          </p>
        </section>

        <section class="card-surface p-5">
          <h2 class="mb-3 text-sm font-semibold text-slate-900 dark:text-white">Codes de réponse</h2>
          <ul class="space-y-2 text-xs">
            <li v-for="c in codes.data.value" :key="c.code" class="flex items-center gap-2">
              <span class="w-9 font-mono font-semibold">{{ c.code }}</span>
              <div class="h-2 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                <div class="h-full rounded-full" :class="codeColor(c.code)" :style="{ width: `${Math.max(2, (c.count / maxCount) * 100)}%` }" />
              </div>
              <span class="w-16 text-right tabular-nums text-slate-600 dark:text-slate-300">{{ fmt(c.count) }}</span>
              <span class="w-12 text-right tabular-nums text-slate-400">{{ ((c.count / totalCodes) * 100).toFixed(1) }}%</span>
            </li>
          </ul>
        </section>
      </div>
    </div>

    <!-- Onglet 2: Opérations -->
    <div v-else-if="tab === 'operations'" class="card-surface p-5">
      <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 class="text-sm font-semibold text-slate-900 dark:text-white">Opérations (les plus en erreur d'abord)</h2>
        <div class="flex flex-wrap items-center gap-2">
          <SearchBox v-model="opQuery" label="Filtrer les opérations" placeholder="Filtrer une opération…" />
          <ViewToggle v-model="view" />
        </div>
      </div>
      <div v-if="view === 'table'" class="overflow-x-auto">
        <table class="w-full min-w-[680px] text-sm">
          <thead class="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
            <tr>
              <th class="py-2 font-medium">Opération</th>
              <th class="py-2 text-right font-medium">Req.</th>
              <th class="py-2 text-right font-medium">4xx</th>
              <th class="py-2 text-right font-medium">5xx</th>
              <th class="py-2 text-right font-medium">Taux 5xx</th>
              <th class="py-2 text-right font-medium">p95 Total</th>
              <th class="py-2 text-right font-medium">p95 Back / APIM</th>
              <th class="py-2 text-right font-medium"><span class="sr-only">Action</span></th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100 dark:divide-slate-800/80">
            <tr v-for="o in filteredOps" :key="o.operation" class="hover:bg-slate-50 dark:hover:bg-slate-800/40">
              <td class="py-2 font-mono text-xs font-medium">
                <span>{{ o.operation }}</span>
                <span
                  v-if="anomalyMap.get(o.operation)"
                  class="ml-2 rounded px-1.5 py-0.5 text-[10px] font-semibold"
                  :class="
                    anomalyMap.get(o.operation)!.severity === 'down'
                      ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
                      : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                  "
                >
                  Anomalie 15m ({{ (anomalyMap.get(o.operation)!.errorRate * 100).toFixed(1) }}%)
                </span>
              </td>
              <td class="py-2 text-right tabular-nums">{{ fmt(o.requests) }}</td>
              <td class="py-2 text-right tabular-nums text-slate-500">{{ fmt(o.errors4xx) }}</td>
              <td class="py-2 text-right tabular-nums" :class="o.errors ? 'font-semibold text-red-600 dark:text-red-400' : ''">{{ fmt(o.errors) }}</td>
              <td class="py-2 text-right tabular-nums" :class="o.errorRate > 0.02 ? 'font-semibold text-red-600 dark:text-red-400' : ''">
                {{ (o.errorRate * 100).toFixed(2) }} %
              </td>
              <td class="py-2 text-right tabular-nums font-medium">{{ o.p95Ms }} ms</td>
              <td class="py-2 text-right tabular-nums text-xs text-slate-500 dark:text-slate-400">
                {{ o.backendP95Ms ?? o.p95Ms }} / {{ o.gatewayP95Ms ?? 0 }} ms
              </td>
              <td class="py-2 text-right">
                <button
                  type="button"
                  class="rounded px-2 py-0.5 text-xs font-medium text-sky-700 hover:bg-sky-50 dark:text-sky-400 dark:hover:bg-sky-950/60"
                  @click="inspectOperationErrors(o.operation)"
                >
                  Erreurs
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <ul v-else class="grid gap-3 sm:grid-cols-2" aria-label="Opérations">
        <li v-for="o in filteredOps" :key="o.operation" class="flex flex-col gap-2 rounded-lg border border-slate-200 p-3 dark:border-slate-800">
          <div class="min-w-0 break-all font-mono text-xs font-medium">
            {{ o.operation }}
            <span
              v-if="anomalyMap.get(o.operation)"
              class="ml-1 rounded px-1.5 py-0.5 text-[10px] font-semibold"
              :class="anomalyMap.get(o.operation)!.severity === 'down' ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'"
            >
              Anomalie 15m ({{ (anomalyMap.get(o.operation)!.errorRate * 100).toFixed(1) }}%)
            </span>
          </div>
          <dl class="grid grid-cols-3 gap-x-3 gap-y-2 text-xs">
            <div><dt class="text-slate-500 dark:text-slate-400">Req.</dt><dd class="mt-0.5 font-semibold tabular-nums">{{ fmt(o.requests) }}</dd></div>
            <div><dt class="text-slate-500 dark:text-slate-400">4xx</dt><dd class="mt-0.5 font-semibold tabular-nums text-slate-600 dark:text-slate-300">{{ fmt(o.errors4xx) }}</dd></div>
            <div><dt class="text-slate-500 dark:text-slate-400">5xx</dt><dd class="mt-0.5 font-semibold tabular-nums" :class="o.errors ? 'text-red-600 dark:text-red-400' : ''">{{ fmt(o.errors) }}</dd></div>
            <div><dt class="text-slate-500 dark:text-slate-400">Taux 5xx</dt><dd class="mt-0.5 font-semibold tabular-nums" :class="o.errorRate > 0.02 ? 'text-red-600 dark:text-red-400' : ''">{{ (o.errorRate * 100).toFixed(2) }} %</dd></div>
            <div><dt class="text-slate-500 dark:text-slate-400">p95 total</dt><dd class="mt-0.5 font-semibold tabular-nums">{{ o.p95Ms }} ms</dd></div>
            <div><dt class="text-slate-500 dark:text-slate-400">Back / APIM</dt><dd class="mt-0.5 tabular-nums text-slate-600 dark:text-slate-300">{{ o.backendP95Ms ?? o.p95Ms }} / {{ o.gatewayP95Ms ?? 0 }} ms</dd></div>
          </dl>
          <button type="button" class="mt-auto self-start rounded px-2 py-0.5 text-xs font-medium text-sky-700 hover:bg-sky-50 dark:text-sky-400 dark:hover:bg-sky-950/60" @click="inspectOperationErrors(o.operation)">Erreurs</button>
        </li>
      </ul>
    </div>

    <!-- Onglet 2bis: Consommateurs / Subscriptions -->
    <ConsumersTable v-else-if="tab === 'consumers'" :consumers="consumersQ.data.value ?? []" :loading="consumersQ.isPending.value" />

    <!-- Onglet 3: Backend & Dépendances -->
    <BackendSection v-else-if="tab === 'backend'" :api-id="apiId" :range="range" />

    <!-- Onglet 5: Alertes & Seuils -->
    <ApiAlertsPanel v-else-if="tab === 'alerts'" :api-id="apiId" :operations="(ops.data.value ?? []).map((o) => o.operation)" />

    <!-- Onglet 4: Erreurs récentes & Traces -->
    <div v-else class="card-surface p-5">
      <div class="mb-3 flex flex-wrap items-center gap-2">
        <div class="inline-flex rounded-lg border border-slate-200 p-0.5 text-xs dark:border-slate-700">
          <button
            v-for="opt in [
              { id: 'errors', label: 'Erreurs' },
              { id: '5xx', label: '5xx' },
              { id: '4xx', label: '4xx' },
              { id: 'slow', label: 'Lentes (>1s)' },
              { id: 'all', label: 'Toutes' },
            ] as const"
            :key="opt.id"
            type="button"
            class="rounded-md px-2.5 py-1 font-medium transition-colors"
            :class="reqStatus === opt.id ? 'bg-sky-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'"
            @click="reqStatus = opt.id"
          >
            {{ opt.label }}
          </button>
        </div>
        <SearchBox v-model="opQuery" label="Filtrer par opération ou CorrelationId" placeholder="Opération ou CorrelationId…" />
        <ViewToggle v-model="view" />
      </div>

      <p v-if="requestsQ.isPending.value" class="text-sm text-slate-500">Chargement…</p>
      <p v-else-if="!requestsQ.data.value?.length" class="py-6 text-center text-sm text-slate-500 dark:text-slate-400">
        Aucune requête ne correspond sur cette plage.
      </p>
      <div v-else-if="view === 'table'" class="overflow-x-auto">
        <table class="w-full min-w-[720px] text-xs">
          <thead class="border-b border-slate-200 text-left text-slate-500 dark:border-slate-800 dark:text-slate-400">
            <tr>
              <th class="whitespace-nowrap py-2 pr-3 font-medium">Heure</th>
              <th class="whitespace-nowrap px-3 py-2 font-medium">Opération</th>
              <th class="whitespace-nowrap px-3 py-2 font-medium">APIM → Back</th>
              <th class="whitespace-nowrap px-3 py-2 text-right font-medium">Durée (APIM / Back)</th>
              <th class="px-3 py-2 font-medium">Erreur / Détail</th>
              <th class="whitespace-nowrap py-2 pl-3 font-medium">Trace</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100 dark:divide-slate-800/80">
            <tr
              v-for="r in requestsQ.data.value"
              :key="r.correlationId + r.time"
              class="cursor-pointer transition-colors hover:bg-sky-50/60 dark:hover:bg-sky-950/30"
              @click="activeCorrelationId = r.correlationId"
            >
              <td class="whitespace-nowrap py-2 pr-3 tabular-nums text-slate-500 dark:text-slate-400">{{ hhmmss(r.time) }}</td>
              <td class="whitespace-nowrap px-3 py-2 font-mono font-medium">{{ r.operation }}</td>
              <td class="whitespace-nowrap px-3 py-2 font-mono">
                <span
                  class="rounded px-1.5 py-0.5 font-semibold"
                  :class="r.responseCode >= 500 ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300' : r.responseCode >= 400 ? 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300' : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'"
                >
                  {{ r.responseCode }}
                </span>
                <span v-if="r.backendResponseCode !== null" class="ml-1 text-slate-400">→ {{ r.backendResponseCode }}</span>
              </td>
              <td class="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                <span class="font-medium">{{ r.totalTimeMs }} ms</span>
                <span class="ml-1 text-slate-400">({{ r.gatewayTimeMs }} / {{ r.backendTimeMs }})</span>
              </td>
              <td class="max-w-xs truncate px-3 py-2 text-slate-600 dark:text-slate-300">{{ r.errorMessage ?? r.errorReason ?? "—" }}</td>
              <td class="whitespace-nowrap py-2 pl-3 font-mono text-sky-700 underline dark:text-sky-400">{{ r.correlationId.slice(0, 8) }}…</td>
            </tr>
          </tbody>
        </table>
      </div>
      <ul v-else class="grid gap-3 sm:grid-cols-2" aria-label="Requêtes récentes">
        <li
          v-for="r in requestsQ.data.value"
          :key="r.correlationId + r.time"
          class="flex cursor-pointer flex-col gap-1.5 rounded-lg border border-slate-200 p-3 text-xs transition-colors hover:bg-sky-50/60 dark:border-slate-800 dark:hover:bg-sky-950/30"
          @click="activeCorrelationId = r.correlationId"
        >
          <div class="flex flex-wrap items-center justify-between gap-2 font-mono">
            <span>
              <span
                class="rounded px-1.5 py-0.5 font-semibold"
                :class="r.responseCode >= 500 ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300' : r.responseCode >= 400 ? 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300' : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'"
              >{{ r.responseCode }}</span>
              <span v-if="r.backendResponseCode !== null" class="ml-1 text-slate-400">→ {{ r.backendResponseCode }}</span>
            </span>
            <span class="tabular-nums text-slate-500 dark:text-slate-400">{{ hhmmss(r.time) }}</span>
          </div>
          <div class="break-all font-mono font-medium">{{ r.operation }}</div>
          <div class="tabular-nums"><span class="font-medium">{{ r.totalTimeMs }} ms</span> <span class="text-slate-400">(APIM {{ r.gatewayTimeMs }} / Back {{ r.backendTimeMs }})</span></div>
          <p v-if="r.errorMessage ?? r.errorReason" class="text-slate-600 dark:text-slate-300">{{ r.errorMessage ?? r.errorReason }}</p>
          <span class="font-mono text-sky-700 underline dark:text-sky-400">{{ r.correlationId.slice(0, 8) }}…</span>
        </li>
      </ul>
    </div>
  </template>

  <TraceDrawer :correlation-id="activeCorrelationId" @close="activeCorrelationId = null" />
  <ChangeCompareDrawer :change="comparingChange" @close="comparingChange = null" />
</template>
