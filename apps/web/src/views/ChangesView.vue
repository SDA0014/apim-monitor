<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, ref } from "vue";
import ChangeCompareDrawer from "../components/ChangeCompareDrawer.vue";
import Icon from "../components/layout/Icon.vue";
import FilterChips from "../components/table/FilterChips.vue";
import SearchBox from "../components/table/SearchBox.vue";
import SortHeader from "../components/table/SortHeader.vue";
import ViewToggle from "../components/table/ViewToggle.vue";
import NoConnectionState from "../components/ui/NoConnectionState.vue";
import SkeletonBlock from "../components/ui/SkeletonBlock.vue";
import { useRouteQuery, useSort } from "../composables/useRouteQuery";
import { useViewMode } from "../composables/useViewMode";
import { api } from "../lib/api";
import { CHANGE_BADGE_CLASS, CHANGE_ICON_NAME, CHANGE_LABEL, whereOf } from "../lib/changes";
import { connectionId } from "../lib/connection";
import { selectedRange as range } from "../lib/range";
import { livePaused } from "../lib/shell";
import { cmp, downloadCsv, norm, stamp, toCsv } from "../lib/table";
import type { ChangeEvent, ChangeKind } from "../types";

const KINDS = ["deployment", "config", "slot_swap", "restart", "stop_start", "api_change"] as const;
const q = useRouteQuery("q", "");
const kind = useRouteQuery<"all" | ChangeKind>("kind", "all", ["all", ...KINDS]);
const failedOnly = useRouteQuery<"0" | "1">("failed", "0", ["0", "1"]);
const { state: sort, toggle } = useSort(["time", "kind", "resource", "status"] as const, "time", "desc");
const view = useViewMode("changes");

const { data, isPending, error } = useQuery({
  queryKey: ["changes", connectionId, range],
  queryFn: () => api.changes(connectionId.value, range.value),
  enabled: computed(() => Boolean(connectionId.value)),
  refetchInterval: computed(() => (livePaused.value ? false : 60_000)),
});

const all = computed(() => data.value?.events ?? []);
const comparing = ref<ChangeEvent | null>(null);
const showActor = computed(() => all.value.some((e) => e.actor));
const kindCount = (k: ChangeKind) => all.value.filter((e) => e.kind === k).length;

const sortValue = (e: ChangeEvent): number | string =>
  sort.value.key === "time" ? Date.parse(e.time) : sort.value.key === "kind" ? CHANGE_LABEL[e.kind] : sort.value.key === "resource" ? whereOf(e) : e.status;
const rows = computed(() => {
  const needle = norm(q.value.trim());
  const dir = sort.value.dir === "asc" ? 1 : -1;
  return all.value
    .filter((e) => (kind.value === "all" || e.kind === kind.value) && (failedOnly.value === "0" || e.status === "failed"))
    .filter((e) => !needle || norm([whereOf(e), e.operation, e.slot ?? "", CHANGE_LABEL[e.kind], e.actor ?? ""].join(" ")).includes(needle))
    .sort((a, b) => dir * cmp(sortValue(a), sortValue(b)) || Date.parse(b.time) - Date.parse(a.time));
});

const filtersActive = computed(() => q.value !== "" || kind.value !== "all" || failedOnly.value === "1");
function resetFilters() {
  q.value = "";
  kind.value = "all";
  failedOnly.value = "0";
}

function exportCsv() {
  downloadCsv(
    `changements-${range.value}-${stamp()}.csv`,
    toCsv(
      ["Date", "Type", "Ressource", "Ressource Azure", "Résultat", ...(showActor.value ? ["Par"] : []), "Opération Azure"],
      rows.value.map((e) => [
        e.time,
        CHANGE_LABEL[e.kind],
        whereOf(e),
        e.resourceType === "apim" ? "APIM" : "Function App",
        e.status === "failed" ? "Échec" : "Réussi",
        ...(showActor.value ? [e.actor ?? ""] : []),
        e.operation,
      ]),
    ),
  );
}

const fmtDate = (iso: string) => new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
</script>

<template>
  <div class="mb-5 flex flex-wrap items-center justify-between gap-3">
    <div>
      <h1 class="text-xl font-semibold tracking-tight text-slate-900 dark:text-white">Changements d'infrastructure</h1>
      <p class="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
        Déploiements, configuration, échanges de slot, redémarrages et modifications APIM issus du journal d'activité Azure.
      </p>
    </div>
  </div>

  <NoConnectionState v-if="!connectionId" />
  <SkeletonBlock v-else-if="isPending" :rows="4" height="h-64" />
  <div v-else-if="error" class="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300">
    Erreur: {{ error.message }}
  </div>
  <p
    v-else-if="data && !data.available"
    class="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-300"
  >
    {{ data.message }} Active un <em>diagnostic setting</em> « Administrative » du journal d'activité de l'abonnement vers ce workspace.
  </p>

  <template v-else>
    <div class="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
      <SearchBox v-model="q" label="Rechercher un changement" placeholder="Ressource, API, opération…" />
      <FilterChips
        v-model="kind"
        label="Filtrer par type"
        :options="[{ value: 'all', label: 'Tous', count: all.length }, ...KINDS.filter((k) => kindCount(k)).map((k) => ({ value: k, label: CHANGE_LABEL[k], count: kindCount(k) }))]"
      />
      <label class="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs font-medium text-slate-700 dark:text-slate-300">
        <input
          type="checkbox"
          :checked="failedOnly === '1'"
          class="h-4 w-4 rounded border-slate-300"
          @change="failedOnly = ($event.target as HTMLInputElement).checked ? '1' : '0'"
        />
        Échecs
      </label>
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

    <p v-if="!all.length" class="card-surface p-5 text-sm text-slate-600 dark:text-slate-400">Aucun changement sur cette période.</p>
    <div v-else-if="view === 'table'" class="card-surface overflow-x-auto">
      <table class="w-full text-sm">
        <caption class="sr-only">Changements d'infrastructure, triables par colonne</caption>
        <thead class="border-b border-slate-200 bg-slate-50/80 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
          <tr>
            <SortHeader label="Quand" :active="sort.key === 'time'" :dir="sort.dir" @sort="toggle('time')" />
            <SortHeader label="Changement" :active="sort.key === 'kind'" :dir="sort.dir" @sort="toggle('kind', 'asc')" />
            <SortHeader label="Ressource" :active="sort.key === 'resource'" :dir="sort.dir" @sort="toggle('resource', 'asc')" />
            <SortHeader label="Résultat" :active="sort.key === 'status'" :dir="sort.dir" @sort="toggle('status', 'asc')" />
            <th v-if="showActor" scope="col" class="px-3 py-2.5 text-left font-medium">Par</th>
            <th scope="col" class="px-3 py-2.5 text-left font-medium">Opération Azure</th>
            <th scope="col" class="px-3 py-2.5 text-right font-medium"><span class="sr-only">Analyser</span></th>
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-100 dark:divide-slate-800/80">
          <tr v-for="e in rows" :key="e.id" class="transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/40">
            <td class="whitespace-nowrap px-3 py-2.5 tabular-nums text-xs">{{ fmtDate(e.time) }}</td>
            <td class="whitespace-nowrap px-3 py-2.5">
              <span class="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-medium" :class="CHANGE_BADGE_CLASS[e.kind]">
                <Icon :name="CHANGE_ICON_NAME[e.kind]" class="h-3 w-3" />
                {{ CHANGE_LABEL[e.kind] }}
              </span>
            </td>
            <td class="whitespace-nowrap px-3 py-2.5 text-xs">
              <span class="font-medium text-slate-900 dark:text-slate-100">{{ whereOf(e) }}</span>
              <span class="ml-1.5 inline-block whitespace-nowrap rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                {{ e.resourceType === "apim" ? "APIM" : "Function App" }}
              </span>
            </td>
            <td class="whitespace-nowrap px-3 py-2.5 text-xs">
              <span v-if="e.status === 'failed'" class="font-semibold text-red-700 dark:text-red-400">✗ Échec</span>
              <span v-else class="text-emerald-700 dark:text-emerald-400">✓ Réussi</span>
            </td>
            <td v-if="showActor" class="max-w-[170px] truncate px-3 py-2.5 text-xs text-slate-600 dark:text-slate-300" :title="e.actor">{{ e.actor ?? "—" }}</td>
            <td class="max-w-[210px] truncate px-3 py-2.5 font-mono text-[11px] text-slate-500 dark:text-slate-400" :title="e.operation">{{ e.operation }}</td>
            <td class="whitespace-nowrap px-3 py-2.5 text-right">
              <button
                type="button"
                class="whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium text-sky-700 hover:bg-sky-50 dark:text-sky-400 dark:hover:bg-sky-950/60"
                @click="comparing = e"
              >
                Avant / Après
              </button>
            </td>
          </tr>
          <tr v-if="!rows.length">
            <td :colspan="showActor ? 7 : 6" class="px-4 py-10 text-center text-slate-500 dark:text-slate-400">
              Aucun changement ne correspond.
              <button v-if="filtersActive" type="button" class="ml-1 font-medium text-sky-700 hover:underline dark:text-sky-400" @click="resetFilters">
                Réinitialiser les filtres
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- Vignettes : mêmes informations que le tableau -->
    <ul v-else class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="Changements d'infrastructure">
      <li v-for="e in rows" :key="e.id" class="card-surface flex flex-col gap-2.5 p-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium" :class="CHANGE_BADGE_CLASS[e.kind]">
            <Icon :name="CHANGE_ICON_NAME[e.kind]" class="h-3 w-3" />
            {{ CHANGE_LABEL[e.kind] }}
          </span>
          <span v-if="e.status === 'failed'" class="text-xs font-semibold text-red-700 dark:text-red-400">✗ Échec</span>
          <span v-else class="text-xs text-emerald-700 dark:text-emerald-400">✓ Réussi</span>
        </div>
        <div class="min-w-0 text-sm">
          <span class="break-all font-medium text-slate-900 dark:text-slate-100">{{ whereOf(e) }}</span>
          <span class="ml-1.5 inline-block rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
            {{ e.resourceType === "apim" ? "APIM" : "Function App" }}
          </span>
        </div>
        <dl class="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
          <div>
            <dt class="text-slate-500 dark:text-slate-400">Quand</dt>
            <dd class="mt-0.5 font-medium tabular-nums">{{ fmtDate(e.time) }}</dd>
          </div>
          <div v-if="showActor">
            <dt class="text-slate-500 dark:text-slate-400">Par</dt>
            <dd class="mt-0.5 truncate font-medium" :title="e.actor">{{ e.actor ?? "—" }}</dd>
          </div>
          <div class="col-span-2">
            <dt class="text-slate-500 dark:text-slate-400">Opération Azure</dt>
            <dd class="mt-0.5 break-all font-mono text-[11px] text-slate-600 dark:text-slate-300">{{ e.operation }}</dd>
          </div>
        </dl>
        <button
          type="button"
          class="mt-auto self-start rounded-md px-2 py-1 text-xs font-medium text-sky-700 hover:bg-sky-50 dark:text-sky-400 dark:hover:bg-sky-950/60"
          @click="comparing = e"
        >
          Avant / Après
        </button>
      </li>
      <li v-if="!rows.length" class="card-surface col-span-full p-8 text-center text-sm text-slate-500 dark:text-slate-400">
        Aucun changement ne correspond.
        <button v-if="filtersActive" type="button" class="ml-1 font-medium text-sky-700 hover:underline dark:text-sky-400" @click="resetFilters">Réinitialiser les filtres</button>
      </li>
    </ul>
  </template>

  <ChangeCompareDrawer :change="comparing" @close="comparing = null" />
</template>
