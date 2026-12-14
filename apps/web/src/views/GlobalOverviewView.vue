<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed } from "vue";
import { useRouter } from "vue-router";
import ViewToggle from "../components/table/ViewToggle.vue";
import SkeletonBlock from "../components/ui/SkeletonBlock.vue";
import { useViewMode } from "../composables/useViewMode";
import { api } from "../lib/api";
import { connectionId } from "../lib/connection";
import { selectedRange } from "../lib/range";
import { livePaused } from "../lib/shell";
import type { GlobalConnectionOverview } from "../types";

// Vue multi-plateformes : synthèse de chaque connexion APIM / source Azure configurée.
const router = useRouter();
const view = useViewMode("platforms");

const q = useQuery({
  queryKey: ["global-overview", selectedRange],
  queryFn: () => api.globalOverview(selectedRange.value),
  refetchInterval: computed(() => (livePaused.value ? false : 60_000)),
});

const connections = computed(() => q.data.value?.connections ?? []);

const STATUS: Record<GlobalConnectionOverview["status"], { label: string; cls: string }> = {
  operational: { label: "Opérationnel", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300" },
  degraded: { label: "Dégradé", cls: "bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300" },
  major_outage: { label: "Panne majeure", cls: "bg-red-100 text-red-800 dark:bg-red-950/70 dark:text-red-300" },
  maintenance: { label: "Maintenance", cls: "bg-sky-100 text-sky-800 dark:bg-sky-950/70 dark:text-sky-300" },
  unreachable: { label: "Injoignable", cls: "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300" },
};

const summary = computed(() => {
  const list = connections.value;
  return {
    total: list.length,
    issues: list.filter((c) => c.status !== "operational" && c.status !== "maintenance").length,
    incidents: list.reduce((n, c) => n + c.openIncidentsCount, 0),
    apis: list.reduce((n, c) => n + c.totalApis, 0),
  };
});

function open(c: GlobalConnectionOverview) {
  connectionId.value = c.id;
  router.push({ name: "overview" });
}

const pct = (v: number) => `${(v * 100).toFixed(2)} %`;
const num = (v: number) => v.toLocaleString("fr-FR");
</script>

<template>
  <div class="mb-5">
    <h1 class="text-xl font-semibold tracking-tight text-slate-900 dark:text-white">Plateformes</h1>
    <p class="mt-0.5 text-xs text-slate-500 dark:text-slate-400">État de toutes les connexions supervisées sur la période {{ selectedRange }}.</p>
  </div>

  <SkeletonBlock v-if="q.isPending.value" :rows="3" height="h-40" />
  <div
    v-else-if="q.error.value"
    class="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300"
  >
    Erreur: {{ q.error.value.message }}
  </div>
  <div v-else-if="!connections.length" class="card-surface p-8 text-center text-sm text-slate-500 dark:text-slate-400">
    Aucune connexion configurée. Ajoutez une source depuis l'administration.
  </div>

  <div v-else class="space-y-5">
    <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <div class="card-surface p-4">
        <div class="text-xs text-slate-500 dark:text-slate-400">Plateformes</div>
        <div class="mt-1 text-2xl font-semibold tabular-nums text-slate-900 dark:text-white">{{ summary.total }}</div>
      </div>
      <div class="card-surface p-4">
        <div class="text-xs text-slate-500 dark:text-slate-400">En anomalie</div>
        <div class="mt-1 text-2xl font-semibold tabular-nums" :class="summary.issues ? 'text-red-600 dark:text-red-400' : 'text-slate-900 dark:text-white'">{{ summary.issues }}</div>
      </div>
      <div class="card-surface p-4">
        <div class="text-xs text-slate-500 dark:text-slate-400">Incidents ouverts</div>
        <div class="mt-1 text-2xl font-semibold tabular-nums text-slate-900 dark:text-white">{{ summary.incidents }}</div>
      </div>
      <div class="card-surface p-4">
        <div class="text-xs text-slate-500 dark:text-slate-400">API supervisées</div>
        <div class="mt-1 text-2xl font-semibold tabular-nums text-slate-900 dark:text-white">{{ summary.apis }}</div>
      </div>
    </div>

    <div class="flex justify-end"><ViewToggle v-model="view" /></div>

    <div v-if="view === 'table'" class="card-surface overflow-x-auto">
      <table class="w-full text-left text-sm">
        <thead class="bg-slate-50/70 text-[11px] uppercase tracking-wider text-slate-500 dark:bg-slate-950/40 dark:text-slate-400">
          <tr>
            <th class="px-4 py-2 font-medium">Plateforme</th>
            <th class="px-4 py-2 font-medium">Statut</th>
            <th class="px-4 py-2 text-right font-medium">API (ok / dégr. / down)</th>
            <th class="px-4 py-2 text-right font-medium">Requêtes</th>
            <th class="px-4 py-2 text-right font-medium">Erreurs</th>
            <th class="px-4 py-2 text-right font-medium">Dispo</th>
            <th class="px-4 py-2 text-right font-medium">p95</th>
            <th class="px-4 py-2 text-right font-medium">Incidents</th>
            <th class="px-4 py-2 text-right font-medium">Sondes KO</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
          <tr
            v-for="c in connections"
            :key="c.id"
            class="cursor-pointer transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/50"
            tabindex="0"
            @click="open(c)"
            @keydown.enter="open(c)"
          >
            <td class="px-4 py-3">
              <div class="font-medium text-slate-900 dark:text-white">{{ c.name }}</div>
              <div v-if="c.error" class="mt-0.5 max-w-xs truncate text-xs text-red-600 dark:text-red-400" :title="c.error">{{ c.error }}</div>
            </td>
            <td class="px-4 py-3">
              <span class="rounded-full px-2 py-0.5 text-[11px] font-medium" :class="STATUS[c.status].cls">{{ STATUS[c.status].label }}</span>
            </td>
            <td class="px-4 py-3 text-right tabular-nums text-slate-700 dark:text-slate-300">
              {{ c.healthyApis }} / <span :class="c.degradedApis ? 'text-amber-600 dark:text-amber-400' : ''">{{ c.degradedApis }}</span> /
              <span :class="c.downApis ? 'text-red-600 dark:text-red-400' : ''">{{ c.downApis }}</span>
            </td>
            <td class="px-4 py-3 text-right tabular-nums text-slate-700 dark:text-slate-300">{{ num(c.totalRequests) }}</td>
            <td class="px-4 py-3 text-right tabular-nums text-slate-700 dark:text-slate-300">{{ num(c.totalErrors) }}</td>
            <td class="px-4 py-3 text-right tabular-nums text-slate-700 dark:text-slate-300">{{ pct(c.availability) }}</td>
            <td class="px-4 py-3 text-right tabular-nums text-slate-700 dark:text-slate-300">{{ c.avgP95Ms }} ms</td>
            <td class="px-4 py-3 text-right tabular-nums" :class="c.openIncidentsCount ? 'text-red-600 dark:text-red-400' : 'text-slate-700 dark:text-slate-300'">
              {{ c.openIncidentsCount }}
            </td>
            <td class="px-4 py-3 text-right tabular-nums" :class="c.failingProbes ? 'text-red-600 dark:text-red-400' : 'text-slate-700 dark:text-slate-300'">
              {{ c.failingProbes }} / {{ c.probesTotal }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- Vignettes : mêmes informations que le tableau -->
    <ul v-else class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="Plateformes supervisées">
      <li
        v-for="c in connections"
        :key="c.id"
        class="card-surface flex cursor-pointer flex-col gap-3 p-4 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/50"
        tabindex="0"
        @click="open(c)"
        @keydown.enter="open(c)"
      >
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <div class="break-words text-sm font-semibold text-slate-900 dark:text-white">{{ c.name }}</div>
            <div v-if="c.error" class="mt-0.5 truncate text-xs text-red-600 dark:text-red-400" :title="c.error">{{ c.error }}</div>
          </div>
          <span class="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium" :class="STATUS[c.status].cls">{{ STATUS[c.status].label }}</span>
        </div>
        <dl class="grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs">
          <div class="col-span-2">
            <dt class="text-slate-500 dark:text-slate-400">API (ok / dégr. / down)</dt>
            <dd class="mt-0.5 font-semibold tabular-nums">
              {{ c.healthyApis }} / <span :class="c.degradedApis ? 'text-amber-600 dark:text-amber-400' : ''">{{ c.degradedApis }}</span> /
              <span :class="c.downApis ? 'text-red-600 dark:text-red-400' : ''">{{ c.downApis }}</span>
            </dd>
          </div>
          <div>
            <dt class="text-slate-500 dark:text-slate-400">Requêtes</dt>
            <dd class="mt-0.5 font-semibold tabular-nums">{{ num(c.totalRequests) }}</dd>
          </div>
          <div>
            <dt class="text-slate-500 dark:text-slate-400">Erreurs</dt>
            <dd class="mt-0.5 font-semibold tabular-nums">{{ num(c.totalErrors) }}</dd>
          </div>
          <div>
            <dt class="text-slate-500 dark:text-slate-400">Dispo</dt>
            <dd class="mt-0.5 font-semibold tabular-nums">{{ pct(c.availability) }}</dd>
          </div>
          <div>
            <dt class="text-slate-500 dark:text-slate-400">p95</dt>
            <dd class="mt-0.5 font-semibold tabular-nums">{{ c.avgP95Ms }} ms</dd>
          </div>
          <div>
            <dt class="text-slate-500 dark:text-slate-400">Incidents</dt>
            <dd class="mt-0.5 font-semibold tabular-nums" :class="c.openIncidentsCount ? 'text-red-600 dark:text-red-400' : ''">{{ c.openIncidentsCount }}</dd>
          </div>
          <div>
            <dt class="text-slate-500 dark:text-slate-400">Sondes KO</dt>
            <dd class="mt-0.5 font-semibold tabular-nums" :class="c.failingProbes ? 'text-red-600 dark:text-red-400' : ''">{{ c.failingProbes }} / {{ c.probesTotal }}</dd>
          </div>
        </dl>
      </li>
    </ul>
  </div>
</template>
