<script setup lang="ts">
import HelpLink from "../components/ui/HelpLink.vue";
import { useQuery } from "@tanstack/vue-query";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import Icon from "../components/layout/Icon.vue";
import PostmortemDrawer from "../components/PostmortemDrawer.vue";
import FilterChips from "../components/table/FilterChips.vue";
import SearchBox from "../components/table/SearchBox.vue";
import SortHeader from "../components/table/SortHeader.vue";
import ViewToggle from "../components/table/ViewToggle.vue";
import KpiCard from "../components/ui/KpiCard.vue";
import NoConnectionState from "../components/ui/NoConnectionState.vue";
import SkeletonBlock from "../components/ui/SkeletonBlock.vue";
import { useRouteQuery, useSort } from "../composables/useRouteQuery";
import { useViewMode } from "../composables/useViewMode";
import { api } from "../lib/api";
import { CHANGE_BADGE_CLASS, CHANGE_ICON_NAME, CHANGE_LABEL, concerns, whereOf } from "../lib/changes";
import { connectionId } from "../lib/connection";
import { reasonLabel } from "../lib/health";
import { livePaused } from "../lib/shell";
import { cmp, downloadCsv, norm, stamp, toCsv } from "../lib/table";
import type { Incident } from "../types";

const SCOPE = "_connection";
const state = useRouteQuery<"all" | "open" | "resolved">("state", "all", ["all", "open", "resolved"]);
const severity = useRouteQuery<"all" | "down" | "degraded">("severity", "all", ["all", "down", "degraded"]);
const q = useRouteQuery("q", "");
const { state: sort, toggle } = useSort(["state", "api", "severity", "started", "duration"] as const, "state", "asc");

const view = useViewMode("incidents");
const hasConn = computed(() => Boolean(connectionId.value));
const { data, isPending, error } = useQuery({
  queryKey: ["incidents", connectionId],
  queryFn: () => api.incidents(connectionId.value),
  enabled: hasConn,
  refetchInterval: computed(() => (livePaused.value ? false : 30_000)),
});

const changesQ = useQuery({ queryKey: ["changes", connectionId, "7d"], queryFn: () => api.changes(connectionId.value, "7d"), enabled: hasConn, retry: false });

function beforeIncident(i: Incident) {
  if (i.apiId === SCOPE) return [];
  const end = Date.parse(i.startedAt);
  return (changesQ.data.value?.events ?? [])
    .filter((c) => Date.parse(c.time) <= end && Date.parse(c.time) >= end - 60 * 60_000 && concerns(c, i.apiId))
    .slice(0, 3);
}

const durationMs = (i: Incident) => (i.resolvedAt ? Date.parse(i.resolvedAt) : Date.now()) - Date.parse(i.startedAt);
const all = computed(() => data.value ?? []);
const reportIncidentId = ref<string | null>(null);
const count = (f: (i: Incident) => boolean) => all.value.filter(f).length;

const analytics = computed(() => {
  const list = all.value;
  const openCount = list.filter((i) => !i.resolvedAt).length;
  const resolved = list.filter((i) => i.resolvedAt);
  const avgMs = resolved.length ? resolved.reduce((a, i) => a + durationMs(i), 0) / resolved.length : 0;
  const mttrMin = Math.round(avgMs / 60_000);
  const mttrLabel = !resolved.length ? "—" : mttrMin < 60 ? `${mttrMin} min` : `${Math.floor(mttrMin / 60)} h ${mttrMin % 60} min`;

  const byApi = new Map<string, number>();
  for (const i of list) {
    if (i.apiId !== SCOPE) byApi.set(i.apiId, (byApi.get(i.apiId) ?? 0) + 1);
  }
  const top = [...byApi.entries()].sort((a, b) => b[1] - a[1])[0];
  return { openCount, total: list.length, mttrLabel, resolvedCount: resolved.length, topApi: top ? top[0] : "—", topCount: top ? top[1] : 0 };
});

const sortValue = (i: Incident): number | string => {
  switch (sort.value.key) {
    case "state": return i.resolvedAt ? 1 : 0;
    case "api": return i.apiId;
    case "severity": return i.health === "down" ? 0 : 1;
    case "duration": return durationMs(i);
    default: return Date.parse(i.startedAt);
  }
};
const rows = computed(() => {
  const needle = norm(q.value.trim());
  const dir = sort.value.dir === "asc" ? 1 : -1;
  return all.value
    .filter((i) => (state.value === "all" || (state.value === "open") === !i.resolvedAt) && (severity.value === "all" || i.health === severity.value))
    .filter((i) => !needle || norm(`${i.apiId === SCOPE ? "source de données" : i.apiId} ${reasonLabel(i.reason)}`).includes(needle))
    .sort((a, b) => dir * cmp(sortValue(a), sortValue(b)) || Date.parse(b.startedAt) - Date.parse(a.startedAt));
});

const filtersActive = computed(() => q.value !== "" || state.value !== "all" || severity.value !== "all");
function resetFilters() {
  q.value = "";
  state.value = "all";
  severity.value = "all";
}

function duration(i: Incident): string {
  const min = Math.max(1, Math.round(durationMs(i) / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
}
function exportCsv() {
  downloadCsv(
    `incidents-${stamp()}.csv`,
    toCsv(
      ["État", "API", "Gravité", "Cause", "Début", "Fin", "Durée (min)"],
      rows.value.map((i) => [
        i.resolvedAt ? "Résolu" : "En cours",
        i.apiId,
        i.health === "down" ? "En panne" : "Dégradée",
        reasonLabel(i.reason),
        i.startedAt,
        i.resolvedAt ?? "",
        Math.round(durationMs(i) / 60_000),
      ]),
    ),
  );
}

const fmtDate = (iso: string) => new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
const sevClass = (i: Incident) =>
  i.health === "down" ? "bg-red-100 text-red-800 dark:bg-red-950/70 dark:text-red-300" : "bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300";
const sevLabel = (i: Incident) => (i.health === "down" ? "En panne" : "Dégradée");
</script>

<template>
  <div class="mb-5">
    <h1 class="flex items-center gap-2 text-xl font-semibold tracking-tight text-slate-900 dark:text-white">
      Incidents & Fiabilité
      <HelpLink doc="alertes" anchor="3-cycle-de-vie-dun-incident" label="cycle de vie d'un incident" />
    </h1>
    <p class="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
      Détection automatique avec anti-bruit et rapprochement temporel des déploiements.
    </p>
  </div>

  <NoConnectionState v-if="!connectionId" />
  <SkeletonBlock v-else-if="isPending" :rows="4" height="h-64" />
  <div v-else-if="error" class="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300">
    Erreur: {{ error.message }}
  </div>

  <template v-else>
    <div v-if="!all.length" class="card-surface p-5 text-sm text-slate-600 dark:text-slate-400">
      Aucun incident enregistré pour cette connexion. La surveillance en tâche de fond en détecte et en garde l'historique ici.
    </div>

    <template v-else>
      <div class="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard
          label="Incidents en cours"
          :value="analytics.openCount"
          :tone="analytics.openCount ? 'danger' : 'good'"
          :hint="analytics.openCount ? 'Action requise' : 'Aucun incident actif'"
          icon="alert"
        />
        <KpiCard
          label="MTTR moyen"
          :value="analytics.mttrLabel"
          tone="accent"
          :hint="`Sur ${analytics.resolvedCount} incident(s) résolu(s)`"
          icon="clock"
        />
        <KpiCard label="Total enregistrés" :value="analytics.total" hint="Pannes et dégradations" icon="activity" />
        <KpiCard
          label="API la plus impactée"
          :value="analytics.topApi"
          :hint="analytics.topCount ? `${analytics.topCount} incident(s)` : 'Aucune'"
          icon="api"
        />
      </div>

      <div class="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <SearchBox v-model="q" label="Rechercher un incident" placeholder="API ou cause…" />
        <FilterChips
          v-model="state"
          label="Filtrer par état"
          :options="[
            { value: 'all', label: 'Tous', count: all.length },
            { value: 'open', label: 'En cours', count: count((i) => !i.resolvedAt) },
            { value: 'resolved', label: 'Résolus', count: count((i) => !!i.resolvedAt) },
          ]"
        />
        <span class="hidden h-5 w-px bg-slate-200 sm:block dark:bg-slate-800" aria-hidden="true" />
        <FilterChips
          v-model="severity"
          label="Filtrer par gravité"
          :options="[
            { value: 'all', label: 'Toute gravité' },
            { value: 'down', label: 'En panne', count: count((i) => i.health === 'down') },
            { value: 'degraded', label: 'Dégradée', count: count((i) => i.health === 'degraded') },
          ]"
        />
        <div class="ml-auto flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
          <span aria-live="polite" class="tabular-nums">{{ rows.length }} / {{ all.length }}</span>
          <ViewToggle v-model="view" />
          <button
            type="button"
            class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            :disabled="!rows.length"
            @click="exportCsv"
          >
            <Icon name="download" class="h-3.5 w-3.5" />
            CSV
          </button>
        </div>
      </div>

      <div v-if="view === 'table'" class="card-surface overflow-x-auto">
        <table class="w-full min-w-[820px] text-sm">
          <caption class="sr-only">Incidents, triables par colonne</caption>
          <thead class="border-b border-slate-200 bg-slate-50/80 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
            <tr>
              <SortHeader label="État" :active="sort.key === 'state'" :dir="sort.dir" @sort="toggle('state', 'asc')" />
              <SortHeader label="API" :active="sort.key === 'api'" :dir="sort.dir" @sort="toggle('api', 'asc')" />
              <SortHeader label="Gravité" :active="sort.key === 'severity'" :dir="sort.dir" @sort="toggle('severity', 'asc')" />
              <th scope="col" class="px-4 py-2.5 text-left font-medium">
                Cause <span class="text-xs font-normal opacity-75">(et changements dans l'heure avant)</span>
              </th>
              <SortHeader label="Début" :active="sort.key === 'started'" :dir="sort.dir" @sort="toggle('started')" />
              <SortHeader label="Durée" right :active="sort.key === 'duration'" :dir="sort.dir" @sort="toggle('duration')" />
              <th scope="col" class="px-3 py-2.5 text-right font-medium">Analyse</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100 dark:divide-slate-800/80">
            <tr
              v-for="i in rows"
              :key="i.id"
              class="transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/40"
              :class="i.resolvedAt ? 'text-slate-500 dark:text-slate-400' : ''"
            >
              <td class="px-4 py-2.5">
                <span v-if="!i.resolvedAt" class="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 dark:text-red-400">
                  <span class="h-2 w-2 animate-pulse rounded-full bg-red-500" />
                  En cours
                </span>
                <span v-else class="inline-flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400">
                  <Icon name="check" class="h-3.5 w-3.5" />
                  Résolu
                </span>
              </td>
              <td class="px-4 py-2.5">
                <span v-if="i.apiId === SCOPE" class="italic">Source de données</span>
                <RouterLink v-else :to="{ name: 'api', params: { apiId: i.apiId } }" class="font-mono text-xs font-semibold text-sky-700 hover:underline dark:text-sky-400">
                  {{ i.apiId }}
                </RouterLink>
              </td>
              <td class="px-4 py-2.5"><span class="rounded-full px-2 py-0.5 text-xs font-medium" :class="sevClass(i)">{{ sevLabel(i) }}</span></td>
              <td class="px-4 py-2.5">
                <div>{{ reasonLabel(i.reason) }}</div>
                <ul v-if="beforeIncident(i).length" class="mt-1.5 space-y-1">
                  <li v-for="c in beforeIncident(i)" :key="c.id" class="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                    <span class="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium" :class="CHANGE_BADGE_CLASS[c.kind]">
                      <Icon :name="CHANGE_ICON_NAME[c.kind]" class="h-3 w-3" />
                      {{ CHANGE_LABEL[c.kind] }}
                    </span>
                    <span class="tabular-nums">{{ hhmm(c.time) }}</span>
                    <span>· {{ whereOf(c) }}</span>
                  </li>
                </ul>
              </td>
              <td class="whitespace-nowrap px-4 py-2.5 tabular-nums text-xs">{{ fmtDate(i.startedAt) }}</td>
              <td class="px-4 py-2.5 text-right tabular-nums text-xs font-medium">{{ duration(i) }}</td>
              <td class="px-3 py-2.5 text-right">
                <div class="inline-flex items-center gap-1">
                  <button
                    type="button"
                    class="rounded-md px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                    @click="reportIncidentId = i.id"
                  >
                    Post-mortem
                  </button>
                  <RouterLink
                    v-if="i.apiId !== SCOPE"
                    :to="{ path: '/explorer', query: { api: i.apiId, status: 'errors', range: '24h' } }"
                    class="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-sky-700 hover:bg-sky-50 dark:text-sky-400 dark:hover:bg-sky-950/60"
                  >
                    Erreurs
                    <Icon name="arrowUpRight" class="h-3 w-3" />
                  </RouterLink>
                </div>
              </td>
            </tr>
            <tr v-if="!rows.length">
              <td colspan="7" class="px-4 py-10 text-center text-slate-500 dark:text-slate-400">
                Aucun incident ne correspond.
                <button v-if="filtersActive" type="button" class="ml-1 font-medium text-sky-700 hover:underline dark:text-sky-400" @click="resetFilters">
                  Réinitialiser les filtres
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Vignettes : mêmes informations que le tableau, sans défilement horizontal -->
      <ul v-else class="grid gap-3 sm:grid-cols-2" aria-label="Incidents">
        <li v-for="i in rows" :key="i.id" class="card-surface flex flex-col gap-2.5 p-4" :class="i.resolvedAt ? 'text-slate-500 dark:text-slate-400' : ''">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span v-if="!i.resolvedAt" class="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 dark:text-red-400">
              <span class="h-2 w-2 animate-pulse rounded-full bg-red-500" />
              En cours
            </span>
            <span v-else class="inline-flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400">
              <Icon name="check" class="h-3.5 w-3.5" />
              Résolu
            </span>
            <span class="rounded-full px-2 py-0.5 text-xs font-medium" :class="sevClass(i)">{{ sevLabel(i) }}</span>
          </div>
          <div class="min-w-0">
            <span v-if="i.apiId === SCOPE" class="text-sm italic">Source de données</span>
            <RouterLink v-else :to="{ name: 'api', params: { apiId: i.apiId } }" class="break-all font-mono text-sm font-semibold text-sky-700 hover:underline dark:text-sky-400">
              {{ i.apiId }}
            </RouterLink>
            <div class="mt-0.5 text-sm">{{ reasonLabel(i.reason) }}</div>
          </div>
          <ul v-if="beforeIncident(i).length" class="space-y-1">
            <li v-for="c in beforeIncident(i)" :key="c.id" class="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
              <span class="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium" :class="CHANGE_BADGE_CLASS[c.kind]">
                <Icon :name="CHANGE_ICON_NAME[c.kind]" class="h-3 w-3" />
                {{ CHANGE_LABEL[c.kind] }}
              </span>
              <span class="tabular-nums">{{ hhmm(c.time) }}</span>
              <span>· {{ whereOf(c) }}</span>
            </li>
          </ul>
          <dl class="grid grid-cols-2 gap-x-4 text-xs">
            <div>
              <dt class="text-slate-500 dark:text-slate-400">Début</dt>
              <dd class="mt-0.5 font-medium tabular-nums">{{ fmtDate(i.startedAt) }}</dd>
            </div>
            <div>
              <dt class="text-slate-500 dark:text-slate-400">Durée</dt>
              <dd class="mt-0.5 font-medium tabular-nums">{{ duration(i) }}</dd>
            </div>
          </dl>
          <div class="mt-auto flex flex-wrap items-center gap-1 pt-1">
            <button type="button" class="rounded-md px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800" @click="reportIncidentId = i.id">
              Post-mortem
            </button>
            <RouterLink
              v-if="i.apiId !== SCOPE"
              :to="{ path: '/explorer', query: { api: i.apiId, status: 'errors', range: '24h' } }"
              class="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-sky-700 hover:bg-sky-50 dark:text-sky-400 dark:hover:bg-sky-950/60"
            >
              Erreurs
              <Icon name="arrowUpRight" class="h-3 w-3" />
            </RouterLink>
          </div>
        </li>
        <li v-if="!rows.length" class="card-surface col-span-full p-8 text-center text-sm text-slate-500 dark:text-slate-400">
          Aucun incident ne correspond.
          <button v-if="filtersActive" type="button" class="ml-1 font-medium text-sky-700 hover:underline dark:text-sky-400" @click="resetFilters">Réinitialiser les filtres</button>
        </li>
      </ul>
    </template>
  </template>

  <PostmortemDrawer :incident-id="reportIncidentId" @close="reportIncidentId = null" />
</template>
