<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import Icon from "../components/layout/Icon.vue";
import FilterChips from "../components/table/FilterChips.vue";
import SearchBox from "../components/table/SearchBox.vue";
import TraceDrawer from "../components/TraceDrawer.vue";
import NoConnectionState from "../components/ui/NoConnectionState.vue";
import SkeletonBlock from "../components/ui/SkeletonBlock.vue";
import { useRouteQuery } from "../composables/useRouteQuery";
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

const refetchInterval = computed(() => (livePaused.value ? false : 30_000));
const hasConn = computed(() => Boolean(connectionId.value));

const overviewQ = useQuery({
  queryKey: ["overview", connectionId, "7d"],
  queryFn: () => api.overview(connectionId.value, "7d"),
  enabled: hasConn,
});

const requestsQ = useQuery({
  queryKey: ["requests", connectionId, range, apiFilter, status, q],
  queryFn: () =>
    api.requests(connectionId.value, {
      range: range.value,
      apiId: apiFilter.value || undefined,
      status: status.value,
      q: q.value || undefined,
      limit: 150,
    }),
  enabled: hasConn,
  refetchInterval,
});

const apiOptions = computed(() => (overviewQ.data.value ?? []).map((a) => a.apiId).sort());
const rows = computed(() => requestsQ.data.value ?? []);

const stats = computed(() => {
  const list = rows.value;
  const err5 = list.filter((r) => r.responseCode >= 500).length;
  const err4 = list.filter((r) => r.responseCode >= 400 && r.responseCode < 500).length;
  const avgMs = list.length ? Math.round(list.reduce((a, r) => a + r.totalTimeMs, 0) / list.length) : 0;
  return { count: list.length, err5, err4, avgMs };
});

function openTrace(r: GatewayRequestLog) {
  traceId.value = r.correlationId;
}

function exportCsv() {
  downloadCsv(
    `requetes-${range.value}-${stamp()}.csv`,
    toCsv(
      ["Date", "API", "Opération", "Code APIM", "Code Backend", "Total (ms)", "Gateway (ms)", "Backend (ms)", "IP appelant", "CorrelationId", "Source erreur", "Raison", "Message"],
      rows.value.map((r) => [
        r.time,
        r.apiId,
        r.operation,
        r.responseCode,
        r.backendResponseCode ?? "",
        r.totalTimeMs,
        r.gatewayTimeMs,
        r.backendTimeMs,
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
</script>

<template>
  <div class="mb-5 flex flex-wrap items-center justify-between gap-3">
    <div>
      <h1 class="text-xl font-semibold tracking-tight text-slate-900 dark:text-white">Explorateur de requêtes & Traces</h1>
      <p class="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
        Inspecte les erreurs, latences et traces bout-en-bout (APIM → Function App → Dépendances) sans ouvrir Log Analytics.
      </p>
    </div>
  </div>

  <NoConnectionState v-if="!connectionId" />

  <template v-else>
  <!-- Barre de filtres -->
  <div class="mb-4 flex flex-wrap items-center gap-3">
    <SearchBox v-model="q" label="Rechercher par CorrelationId, opération ou IP" placeholder="CorrelationId, opération, IP…" />

    <select
      v-model="apiFilter"
      aria-label="Filtrer par API"
      class="input-surface h-8 px-2.5 text-xs font-medium"
    >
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

  <SkeletonBlock v-if="requestsQ.isPending.value" :rows="6" height="h-72" />
  <div v-else-if="requestsQ.error.value" class="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300">
    Erreur: {{ requestsQ.error.value.message }}
  </div>

  <div v-else class="card-surface overflow-x-auto">
    <table class="w-full text-xs">
      <caption class="sr-only">Requêtes récentes de la passerelle APIM</caption>
      <thead class="border-b border-slate-200 bg-slate-50/80 text-left text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
        <tr>
          <th class="whitespace-nowrap px-3 py-2.5 font-medium">Heure</th>
          <th class="whitespace-nowrap px-3 py-2.5 font-medium">API</th>
          <th class="whitespace-nowrap px-3 py-2.5 font-medium">Opération</th>
          <th class="whitespace-nowrap px-3 py-2.5 font-medium">APIM → Back</th>
          <th class="whitespace-nowrap px-3 py-2.5 font-medium">
            Temps <span class="font-normal text-slate-400">(<span class="text-indigo-500">●</span>/<span class="text-sky-500">●</span>)</span>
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
          <td class="max-w-[200px] truncate whitespace-nowrap px-3 py-2.5 font-mono text-slate-800 dark:text-slate-200" :title="r.operation">{{ r.operation }}</td>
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
            {{ r.callerIp ?? "—" }}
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

  <TraceDrawer :correlation-id="traceId || null" @close="traceId = ''" />
  </template>
</template>
