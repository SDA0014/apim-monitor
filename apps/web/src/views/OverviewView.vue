<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import ConsumersTable from "../components/ConsumersTable.vue";
import HealthBadge from "../components/HealthBadge.vue";
import Icon from "../components/layout/Icon.vue";
import FilterChips from "../components/table/FilterChips.vue";
import SearchBox from "../components/table/SearchBox.vue";
import SortHeader from "../components/table/SortHeader.vue";
import ViewToggle from "../components/table/ViewToggle.vue";
import KpiCard from "../components/ui/KpiCard.vue";
import NoConnectionState from "../components/ui/NoConnectionState.vue";
import SkeletonBlock from "../components/ui/SkeletonBlock.vue";
import Sparkline from "../components/ui/Sparkline.vue";
import { useRouteQuery, useSort } from "../composables/useRouteQuery";
import { useViewMode } from "../composables/useViewMode";
import { api } from "../lib/api";
import { CHANGE_BADGE_CLASS, CHANGE_ICON_NAME, CHANGE_LABEL, whereOf } from "../lib/changes";
import { connectionId } from "../lib/connection";
import { reasonLabel } from "../lib/health";
import { selectedRange as range } from "../lib/range";
import { livePaused } from "../lib/shell";
import { cmp, downloadCsv, norm, stamp, toCsv } from "../lib/table";
import type { ApiSummary, Health, Range } from "../types";

const RANGE_MINUTES: Record<Range, number> = { "1h": 60, "6h": 360, "24h": 1440, "7d": 10080 };

const q = useRouteQuery("q", "");
const healthFilter = useRouteQuery<"all" | Health>("health", "all", ["all", "down", "degraded", "ok", "unknown"]);
const KEYS = ["apiId", "health", "availability", "requests", "errors4xx", "errors", "p95Ms"] as const;
const { state: sort, toggle } = useSort(KEYS, "health", "asc");

const view = useViewMode("overview");
const hasConn = computed(() => Boolean(connectionId.value));
const { data, isPending, error } = useQuery({
  queryKey: ["overview", connectionId, range],
  queryFn: () => api.overview(connectionId.value, range.value),
  enabled: hasConn,
  refetchInterval: computed(() => (livePaused.value ? false : 30_000)),
});
const thresholdsQ = useQuery({
  queryKey: ["thresholds", connectionId],
  queryFn: () => api.thresholds(connectionId.value),
  enabled: hasConn,
});
const changesQ = useQuery({
  queryKey: ["changes", connectionId, "24h"],
  queryFn: () => api.changes(connectionId.value, "24h"),
  enabled: hasConn,
  retry: false,
  refetchInterval: computed(() => (livePaused.value ? false : 60_000)),
});
const rulesQ = useQuery({
  queryKey: ["rules", connectionId],
  queryFn: () => api.rules(connectionId.value),
  enabled: hasConn,
  retry: false,
  refetchInterval: computed(() => (livePaused.value ? false : 60_000)),
});
const maintenancesQ = useQuery({
  queryKey: ["maintenances", connectionId],
  queryFn: () => api.maintenances(connectionId.value),
  enabled: hasConn,
  retry: false,
  refetchInterval: computed(() => (livePaused.value ? false : 60_000)),
});
const consumersQ = useQuery({
  queryKey: ["consumers", connectionId, range],
  queryFn: () => api.consumers(connectionId.value, range.value),
  enabled: hasConn,
  refetchInterval: computed(() => (livePaused.value ? false : 30_000)),
});
const inMaintenance = (apiId: string) =>
  (maintenancesQ.data.value ?? []).some((m) => m.active && (m.apiId === null || m.apiId === apiId));
const triggeredRules = computed(() => (rulesQ.data.value?.rules ?? []).filter((r) => r.enabled && r.lastEval?.triggered));

const SEV: Record<Health, number> = { down: 0, degraded: 1, unknown: 2, ok: 3 };
const all = computed(() => data.value ?? []);
const count = (h: Health) => all.value.filter((a) => a.health === h).length;

const sloTarget = computed(() => thresholdsQ.data.value?.sloTarget ?? 0.999);
const globals = computed(() => {
  const list = all.value;
  const reqs = list.reduce((a, x) => a + x.requests, 0);
  const err5 = list.reduce((a, x) => a + x.errors, 0);
  const availability = reqs ? Math.max(0, (reqs - err5) / reqs) : 1;
  const errRate = reqs ? err5 / reqs : 0;
  const p95 = reqs ? Math.round(list.reduce((a, x) => a + x.p95Ms * x.requests, 0) / reqs) : 0;
  const backendP95 = reqs ? Math.round(list.reduce((a, x) => a + x.backendP95Ms * x.requests, 0) / reqs) : 0;
  const gatewayP95 = Math.max(0, p95 - backendP95);
  const rpm = reqs / RANGE_MINUTES[range.value];
  return { reqs, err5, errRate, availability, p95, backendP95, gatewayP95, rpm };
});

const value = (a: ApiSummary, k: (typeof KEYS)[number]): number | string => (k === "health" ? SEV[a.health] : a[k]);
const rows = computed(() => {
  const needle = norm(q.value.trim());
  const dir = sort.value.dir === "asc" ? 1 : -1;
  return all.value
    .filter((a) => (healthFilter.value === "all" || a.health === healthFilter.value) && (!needle || norm(a.apiId).includes(needle)))
    .sort((a, b) => dir * cmp(value(a, sort.value.key), value(b, sort.value.key)) || cmp(a.apiId, b.apiId));
});

const filtersActive = computed(() => q.value !== "" || healthFilter.value !== "all");
function resetFilters() {
  q.value = "";
  healthFilter.value = "all";
}

function exportCsv() {
  downloadCsv(
    `api-${range.value}-${stamp()}.csv`,
    toCsv(
      ["API", "Santé", "Cause", "Disponibilité (%)", "Requêtes", "4xx", "5xx", "Taux 5xx (%)", "p95 Total (ms)", "p95 Backend (ms)"],
      rows.value.map((a) => [
        a.apiId,
        a.health,
        a.healthReason ? reasonLabel(a.healthReason) : "",
        +(a.availability * 100).toFixed(3),
        a.requests,
        a.errors4xx,
        a.errors,
        +(a.errorRate * 100).toFixed(2),
        a.p95Ms,
        a.backendP95Ms,
      ]),
    ),
  );
}

const attention = computed(() => all.value.filter((a) => a.health === "down" || a.health === "degraded").sort((a, b) => SEV[a.health] - SEV[b.health]));
const recentChanges = computed(() => (changesQ.data.value?.events ?? []).slice(0, 6));
const topConsumer = computed(() => {
  const list = consumersQ.data.value ?? [];
  return [...list].sort((a, b) => b.requests - a.requests)[0] ?? null;
});
const total429 = computed(() => (consumersQ.data.value ?? []).reduce((acc, c) => acc + c.errors429, 0));
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
const fmt = (n: number) => n.toLocaleString("fr-FR");
const fmtDelta = (d: number | null) => {
  if (d === null) return null;
  const pct = Math.round(d * 100);
  return pct > 0 ? `+${pct} %` : `${pct} %`;
};
</script>

<template>
  <div class="mb-5 flex flex-wrap items-center justify-between gap-3">
    <div>
      <h1 class="text-xl font-semibold tracking-tight text-slate-900 dark:text-white">Vue d'ensemble</h1>
      <p class="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
        Supervision consolidée APIM & Function Apps — Objectif SLO {{ (sloTarget * 100).toFixed(2) }} %
      </p>
    </div>
    <div v-if="connectionId" class="flex items-center gap-2">
      <RouterLink
        to="/explorer?status=errors"
        class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
      >
        <Icon name="terminal" class="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
        Explorer les erreurs
      </RouterLink>
    </div>
  </div>

  <NoConnectionState v-if="!connectionId" />
  <SkeletonBlock v-else-if="isPending" :rows="5" height="h-64" />
  <div v-else-if="error" class="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300">
    Erreur: {{ error.message }}
  </div>

  <template v-else>
    <!-- Bandeau KPIs globaux -->
    <div class="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-5">
      <KpiCard
        label="Disponibilité globale"
        :value="`${(globals.availability * 100).toFixed(2)} %`"
        :tone="globals.availability >= sloTarget ? 'good' : globals.availability >= sloTarget - 0.01 ? 'warn' : 'danger'"
        :progress="globals.availability * 100"
        :hint="`Objectif SLO : ${(sloTarget * 100).toFixed(2)} %`"
        icon="shield"
      />
      <KpiCard
        label="Santé des APIs"
        :value="`${count('ok')} / ${all.filter((a) => a.apiId !== '_unresolved').length}`"
        :tone="count('down') ? 'danger' : count('degraded') ? 'warn' : 'good'"
        :hint="`${count('down')} en panne · ${count('degraded')} dégradée(s)`"
        icon="activity"
      />
      <KpiCard
        label="Volume de requêtes"
        :value="fmt(globals.reqs)"
        tone="accent"
        :hint="`≈ ${globals.rpm >= 10 ? Math.round(globals.rpm) : globals.rpm.toFixed(1)} req/min sur ${range}`"
        icon="zap"
      />
      <KpiCard
        label="Erreurs serveur (5xx)"
        :value="fmt(globals.err5)"
        :tone="globals.errRate >= (thresholdsQ.data.value?.degradedErrorRate ?? 0.02) ? 'danger' : globals.err5 > 0 ? 'warn' : 'neutral'"
        :hint="`Taux global : ${(globals.errRate * 100).toFixed(2)} %`"
        icon="alert"
      />
      <KpiCard
        label="Latence p95 globale"
        :value="`${globals.p95} ms`"
        :tone="globals.p95 >= (thresholdsQ.data.value?.degradedP95Ms ?? 800) ? 'warn' : 'neutral'"
        :hint="`Backend ${globals.backendP95} ms · APIM ${globals.gatewayP95} ms`"
        icon="clock"
      />
    </div>

    <!-- Barre d'outils tableau -->
    <div class="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
      <SearchBox v-model="q" label="Rechercher une API" />
      <FilterChips
        v-model="healthFilter"
        label="Filtrer par état"
        :options="[
          { value: 'all', label: 'Toutes', count: all.length },
          { value: 'down', label: 'En panne', count: count('down') },
          { value: 'degraded', label: 'Dégradées', count: count('degraded') },
          { value: 'ok', label: 'OK', count: count('ok') },
          { value: 'unknown', label: 'Sans trafic', count: count('unknown') },
        ]"
      />
      <div class="ml-auto flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
        <span aria-live="polite" class="tabular-nums">{{ rows.length }} / {{ all.length }} API</span>
        <ViewToggle v-model="view" />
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

    <!-- Tableau principal des APIs -->
    <div v-if="view === 'table'" class="card-surface overflow-x-auto">
      <table class="w-full min-w-[820px] text-sm">
        <caption class="sr-only">API supervisées, triables par colonne</caption>
        <thead class="border-b border-slate-200 bg-slate-50/80 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
          <tr>
            <SortHeader label="API" :active="sort.key === 'apiId'" :dir="sort.dir" @sort="toggle('apiId', 'asc')" />
            <SortHeader label="Santé" :active="sort.key === 'health'" :dir="sort.dir" @sort="toggle('health', 'asc')" />
            <th scope="col" class="px-4 py-2.5 text-left font-medium">Tendance</th>
            <SortHeader label="Dispo." right :active="sort.key === 'availability'" :dir="sort.dir" @sort="toggle('availability', 'asc')" />
            <SortHeader label="Requêtes" right :active="sort.key === 'requests'" :dir="sort.dir" @sort="toggle('requests')" />
            <SortHeader label="4xx" right :active="sort.key === 'errors4xx'" :dir="sort.dir" @sort="toggle('errors4xx')" />
            <SortHeader label="5xx (Taux)" right :active="sort.key === 'errors'" :dir="sort.dir" @sort="toggle('errors')" />
            <SortHeader label="p95 (Total / Back)" right :active="sort.key === 'p95Ms'" :dir="sort.dir" @sort="toggle('p95Ms')" />
            <th scope="col" class="px-3 py-2.5 text-right font-medium"><span class="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-100 dark:divide-slate-800/80">
          <tr v-for="a in rows" :key="a.apiId" class="group transition-colors hover:bg-slate-50/90 dark:hover:bg-slate-800/40">
            <td class="whitespace-nowrap px-4 py-2.5 font-medium">
              <RouterLink :to="{ name: 'api', params: { apiId: a.apiId } }" class="font-mono text-xs font-semibold text-sky-700 hover:underline dark:text-sky-400">
                {{ a.apiId }}
              </RouterLink>
            </td>
            <td class="px-4 py-2.5">
              <div class="flex flex-wrap items-center gap-1.5">
                <HealthBadge :health="a.health" :reason="a.healthReason" />
                <span
                  v-if="inMaintenance(a.apiId)"
                  class="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-semibold text-sky-800 dark:bg-sky-950 dark:text-sky-300"
                >
                  Maintenance
                </span>
                <RouterLink
                  v-if="a.failingOperations?.length"
                  :to="{ name: 'api', params: { apiId: a.apiId }, query: { tab: 'operations' } }"
                  class="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-800 hover:underline dark:bg-amber-950/70 dark:text-amber-300"
                  :title="`${a.failingOperations.length} route(s) en anomalie sur 15 min`"
                >
                  {{ a.failingOperations[0]!.operation }} · {{ (a.failingOperations[0]!.errorRate * 100).toFixed(1) }}%
                </RouterLink>
              </div>
            </td>
            <td class="px-4 py-2.5"><Sparkline :values="a.sparkline" :health="a.health" /></td>
            <td class="whitespace-nowrap px-4 py-2.5 text-right tabular-nums text-xs font-medium" :class="a.availability < sloTarget ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'">
              {{ (a.availability * 100).toFixed(2) }} %
            </td>
            <td class="whitespace-nowrap px-4 py-2.5 text-right tabular-nums">
              <span>{{ fmt(a.requests) }}</span>
              <span
                v-if="fmtDelta(a.trafficDelta)"
                class="ml-1.5 inline-block whitespace-nowrap rounded px-1 py-0.5 text-[10px] font-medium"
                :class="(a.trafficDelta ?? 0) < -0.5 ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300' : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'"
                title="Variation sur 5 min vs la veille"
              >
                {{ fmtDelta(a.trafficDelta) }}
              </span>
            </td>
            <td class="whitespace-nowrap px-4 py-2.5 text-right tabular-nums text-slate-600 dark:text-slate-400">{{ fmt(a.errors4xx) }}</td>
            <td class="whitespace-nowrap px-4 py-2.5 text-right tabular-nums">
              <span :class="a.errors ? 'font-semibold text-red-600 dark:text-red-400' : 'text-slate-600 dark:text-slate-400'">
                {{ fmt(a.errors) }}
              </span>
              <span class="ml-1 text-xs" :class="a.errorRate > 0.02 ? 'font-medium text-red-600 dark:text-red-400' : 'text-slate-400 dark:text-slate-500'">
                ({{ (a.errorRate * 100).toFixed(2) }} %)
              </span>
            </td>
            <td class="whitespace-nowrap px-4 py-2.5 text-right tabular-nums">
              <span class="font-medium">{{ a.p95Ms }} ms</span>
              <span class="ml-1 text-xs text-slate-400 dark:text-slate-500">/ {{ a.backendP95Ms }}</span>
            </td>
            <td class="whitespace-nowrap px-3 py-2.5 text-right">
              <RouterLink
                :to="{ path: '/explorer', query: { api: a.apiId, status: a.errors || a.errors4xx ? 'errors' : 'all', range } }"
                class="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
                :title="`Ouvrir ${a.apiId} dans l'Explorateur`"
              >
                Logs
                <Icon name="arrowUpRight" class="h-3 w-3" />
              </RouterLink>
            </td>
          </tr>
          <tr v-if="!rows.length">
            <td colspan="9" class="px-4 py-10 text-center text-slate-500 dark:text-slate-400">
              Aucune API ne correspond aux filtres.
              <button v-if="filtersActive" type="button" class="ml-1 font-medium text-sky-700 hover:underline dark:text-sky-400" @click="resetFilters">
                Réinitialiser
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- Vignettes : mêmes informations que le tableau, lisibles sans défilement horizontal -->
    <ul v-else class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="API supervisées">
      <li v-for="a in rows" :key="a.apiId" class="card-surface flex flex-col gap-3 p-4">
        <div class="flex items-start justify-between gap-2">
          <RouterLink :to="{ name: 'api', params: { apiId: a.apiId } }" class="min-w-0 break-all font-mono text-sm font-semibold text-sky-700 hover:underline dark:text-sky-400">
            {{ a.apiId }}
          </RouterLink>
          <HealthBadge :health="a.health" :reason="a.healthReason" />
        </div>
        <div v-if="inMaintenance(a.apiId) || a.failingOperations?.length" class="flex flex-wrap items-center gap-1.5">
          <span v-if="inMaintenance(a.apiId)" class="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-semibold text-sky-800 dark:bg-sky-950 dark:text-sky-300">Maintenance</span>
          <RouterLink
            v-if="a.failingOperations?.length"
            :to="{ name: 'api', params: { apiId: a.apiId }, query: { tab: 'operations' } }"
            class="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-800 hover:underline dark:bg-amber-950/70 dark:text-amber-300"
          >
            {{ a.failingOperations[0]!.operation }} · {{ (a.failingOperations[0]!.errorRate * 100).toFixed(1) }}%
          </RouterLink>
        </div>
        <Sparkline :values="a.sparkline" :health="a.health" />
        <dl class="grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs">
          <div>
            <dt class="text-slate-500 dark:text-slate-400">Dispo.</dt>
            <dd class="mt-0.5 font-semibold tabular-nums" :class="a.availability < sloTarget ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'">
              {{ (a.availability * 100).toFixed(2) }} %
            </dd>
          </div>
          <div>
            <dt class="text-slate-500 dark:text-slate-400">Requêtes</dt>
            <dd class="mt-0.5 font-semibold tabular-nums">
              {{ fmt(a.requests) }}
              <span v-if="fmtDelta(a.trafficDelta)" class="ml-1 rounded px-1 py-0.5 text-[10px] font-medium" :class="(a.trafficDelta ?? 0) < -0.5 ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300' : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'">{{ fmtDelta(a.trafficDelta) }}</span>
            </dd>
          </div>
          <div>
            <dt class="text-slate-500 dark:text-slate-400">4xx</dt>
            <dd class="mt-0.5 font-semibold tabular-nums text-slate-700 dark:text-slate-300">{{ fmt(a.errors4xx) }}</dd>
          </div>
          <div>
            <dt class="text-slate-500 dark:text-slate-400">5xx (taux)</dt>
            <dd class="mt-0.5 font-semibold tabular-nums" :class="a.errors ? 'text-red-600 dark:text-red-400' : 'text-slate-700 dark:text-slate-300'">
              {{ fmt(a.errors) }}
              <span class="text-[11px] font-normal" :class="a.errorRate > 0.02 ? 'text-red-600 dark:text-red-400' : 'text-slate-400 dark:text-slate-500'">({{ (a.errorRate * 100).toFixed(2) }} %)</span>
            </dd>
          </div>
          <div class="col-span-2">
            <dt class="text-slate-500 dark:text-slate-400">p95 (total / backend)</dt>
            <dd class="mt-0.5 font-semibold tabular-nums">{{ a.p95Ms }} ms <span class="text-[11px] font-normal text-slate-400 dark:text-slate-500">/ {{ a.backendP95Ms }} ms</span></dd>
          </div>
        </dl>
        <RouterLink
          :to="{ path: '/explorer', query: { api: a.apiId, status: a.errors || a.errors4xx ? 'errors' : 'all', range } }"
          class="mt-auto inline-flex items-center gap-1 self-start rounded-md px-2 py-1 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
        >
          Logs
          <Icon name="arrowUpRight" class="h-3 w-3" />
        </RouterLink>
      </li>
      <li v-if="!rows.length" class="card-surface col-span-full p-8 text-center text-sm text-slate-500 dark:text-slate-400">
        Aucune API ne correspond aux filtres.
        <button v-if="filtersActive" type="button" class="ml-1 font-medium text-sky-700 hover:underline dark:text-sky-400" @click="resetFilters">Réinitialiser</button>
      </li>
    </ul>

    <!-- Section inférieure : Règles & Incidents + Changements 24h -->
    <div class="mt-6 grid gap-4 lg:grid-cols-2">
      <section class="card-surface min-w-0 p-5" aria-labelledby="ov-inc">
        <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 id="ov-inc" class="text-sm font-semibold text-slate-900 dark:text-white">Alertes &amp; Règles actives</h2>
          <RouterLink to="/incidents" class="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
            Historique des incidents →
          </RouterLink>
        </div>

        <div v-if="!attention.length && !triggeredRules.length" class="flex items-center gap-2 rounded-lg bg-emerald-50/70 px-3.5 py-3 text-sm text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
          <Icon name="check" class="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
          Toutes les API sont opérationnelles dans les seuils définis.
        </div>

        <div v-else class="space-y-3">
          <div
            v-if="attention.length"
            class="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-xs"
            :class="count('down') ? 'border-red-200 bg-red-50/50 dark:border-red-900/60 dark:bg-red-950/30' : 'border-amber-200 bg-amber-50/50 dark:border-amber-900/60 dark:bg-amber-950/25'"
          >
            <div class="flex flex-wrap items-center gap-2">
              <span class="h-2 w-2 shrink-0 rounded-full" :class="count('down') ? 'bg-red-500' : 'bg-amber-500'" aria-hidden="true" />
              <span class="font-medium text-slate-800 dark:text-slate-200">
                {{ attention.length }} API en anomalie :
              </span>
              <RouterLink
                v-for="(a, idx) in attention"
                :key="a.apiId"
                :to="{ name: 'api', params: { apiId: a.apiId } }"
                class="font-mono font-semibold underline decoration-slate-400/60 underline-offset-2 hover:text-sky-700 dark:hover:text-sky-300"
              >
                {{ a.apiId }}<template v-if="idx < attention.length - 1">,</template>
              </RouterLink>
            </div>
            <RouterLink
              :to="{ path: '/explorer', query: { status: 'errors', range } }"
              class="font-medium text-sky-700 hover:underline dark:text-sky-400"
            >
              Erreurs →
            </RouterLink>
          </div>

          <div v-if="triggeredRules.length" class="rounded-lg border border-slate-200 bg-slate-50/80 p-3 dark:border-slate-800 dark:bg-slate-950/50">
            <div class="mb-1.5 flex items-center justify-between text-xs">
              <span class="font-semibold text-slate-800 dark:text-slate-200">Règles déclenchées ({{ triggeredRules.length }})</span>
              <RouterLink to="/admin?tab=rules" class="font-medium text-sky-700 hover:underline dark:text-sky-400">Gérer →</RouterLink>
            </div>
            <ul class="space-y-1.5 text-xs">
              <li v-for="r in triggeredRules.slice(0, 4)" :key="r.id" class="flex flex-wrap items-center justify-between gap-2 text-slate-600 dark:text-slate-300">
                <span class="truncate font-medium">• {{ r.name }}</span>
                <span class="shrink-0 tabular-nums text-slate-500 dark:text-slate-400">{{ r.lastEval?.summary }}</span>
              </li>
            </ul>
          </div>
          <p v-else class="text-xs text-slate-500 dark:text-slate-400">
            Aucune règle personnalisée déclenchée sur la période.
          </p>
        </div>
      </section>

      <section class="card-surface min-w-0 p-5" aria-labelledby="ov-chg">
        <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 id="ov-chg" class="text-sm font-semibold text-slate-900 dark:text-white">Changements des dernières 24 h</h2>
          <RouterLink to="/changes" class="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
            Tous les changements →
          </RouterLink>
        </div>

        <p v-if="changesQ.data.value && !changesQ.data.value.available" class="text-sm text-slate-500 dark:text-slate-400">
          Journal d'activité indisponible pour cette connexion.
        </p>
        <p v-else-if="!recentChanges.length" class="text-sm text-slate-500 dark:text-slate-400">
          Aucun changement détecté sur les dernières 24 h.
        </p>
        <ul v-else class="divide-y divide-slate-100 text-sm dark:divide-slate-800">
          <li v-for="c in recentChanges" :key="c.id" class="flex items-center justify-between gap-3 py-2">
            <div class="flex min-w-0 items-center gap-2.5">
              <span class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[11px] font-medium" :class="CHANGE_BADGE_CLASS[c.kind]">
                <Icon :name="CHANGE_ICON_NAME[c.kind]" class="h-3 w-3" />
                {{ CHANGE_LABEL[c.kind] }}
              </span>
              <span class="truncate text-xs text-slate-700 dark:text-slate-300">{{ whereOf(c) }}</span>
              <span v-if="c.status === 'failed'" class="shrink-0 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold text-red-700 dark:bg-red-950 dark:text-red-300">
                Échec
              </span>
            </div>
            <span class="shrink-0 tabular-nums text-xs text-slate-500 dark:text-slate-400">{{ hhmm(c.time) }}</span>
          </li>
        </ul>
      </section>
    </div>

    <!-- Top consommateurs / Subscriptions APIM (repliable pour alléger la vue principale) -->
    <details v-if="consumersQ.data.value?.length" class="card-surface mt-6 group">
      <summary class="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-5 py-3.5 text-sm">
        <div class="flex flex-wrap items-center gap-2.5">
          <Icon name="chevron" class="h-4 w-4 text-slate-400 transition-transform group-open:rotate-90" />
          <span class="font-semibold text-slate-900 dark:text-white">
            Top consommateurs / Subscriptions APIM ({{ range }})
          </span>
          <span class="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            {{ consumersQ.data.value.length }} actifs
          </span>
          <span v-if="topConsumer" class="hidden text-xs text-slate-500 sm:inline dark:text-slate-400">
            #1 <strong class="font-mono text-slate-700 dark:text-slate-200">{{ topConsumer.subscription }}</strong> ({{ Math.round(topConsumer.share * 100) }} %)
          </span>
          <span v-if="total429 > 0" class="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
            {{ fmt(total429) }} × 429
          </span>
        </div>
        <span class="text-xs text-slate-400 group-open:hidden">Afficher le détail</span>
        <span class="hidden text-xs text-slate-400 group-open:inline">Masquer</span>
      </summary>
      <div class="border-t border-slate-100 px-5 pb-4 pt-2 dark:border-slate-800">
        <ConsumersTable :consumers="consumersQ.data.value" :loading="consumersQ.isPending.value" compact />
      </div>
    </details>
  </template>
</template>
