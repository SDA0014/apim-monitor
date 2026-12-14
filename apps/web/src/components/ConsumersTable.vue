<script setup lang="ts">
import { computed, ref } from "vue";
import type { ConsumerSummary } from "../types";
import SearchBox from "./table/SearchBox.vue";
import ViewToggle from "../components/table/ViewToggle.vue";
import { useViewMode } from "../composables/useViewMode";

const props = withDefaults(
  defineProps<{
    consumers: ConsumerSummary[];
    loading?: boolean;
    compact?: boolean;
  }>(),
  { loading: false, compact: false },
);

const q = ref("");
const view = useViewMode("consumers");
const sortBy = ref<"requests" | "errors" | "errors429" | "errorsAuth" | "p95Ms">("requests");

const totals = computed(() => {
  const list = props.consumers;
  const reqs = list.reduce((a, c) => a + c.requests, 0);
  const e429 = list.reduce((a, c) => a + c.errors429, 0);
  const eAuth = list.reduce((a, c) => a + c.errorsAuth, 0);
  const topShare = list.length ? Math.max(...list.map((c) => c.share)) : 0;
  return { count: list.length, reqs, e429, eAuth, topShare };
});

const rows = computed(() => {
  const needle = q.value.trim().toLowerCase();
  const filtered = needle
    ? props.consumers.filter(
        (c) =>
          c.subscription.toLowerCase().includes(needle) ||
          (c.product ?? "").toLowerCase().includes(needle) ||
          (c.topIp ?? "").includes(needle),
      )
    : props.consumers;
  const sorted = [...filtered].sort((a, b) => b[sortBy.value] - a[sortBy.value] || b.requests - a.requests);
  return props.compact ? sorted.slice(0, 6) : sorted;
});

const fmt = (n: number) => n.toLocaleString("fr-FR");
</script>

<template>
  <div class="space-y-4">
    <div :class="compact ? '' : 'card-surface p-4 sm:p-5'">
      <div v-if="!compact" class="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-3">
          <SearchBox v-model="q" label="Filtrer les consommateurs" placeholder="Subscription, produit ou IP…" />
          <div class="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span><strong class="font-mono text-slate-900 dark:text-white">{{ totals.count }}</strong> subscription(s)</span>
            <span>·</span>
            <span>#1 <strong class="font-mono text-sky-600 dark:text-sky-400">{{ (totals.topShare * 100).toFixed(1) }} %</strong></span>
            <span v-if="totals.e429 > 0" class="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
              {{ fmt(totals.e429) }} × 429
            </span>
            <span v-if="totals.eAuth > 0" class="rounded bg-red-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-red-700 dark:bg-red-950/70 dark:text-red-300">
              {{ fmt(totals.eAuth) }} × Auth
            </span>
          </div>
        </div>
        <div class="flex items-center gap-2 text-xs">
          <span class="text-slate-500 dark:text-slate-400">Trier par :</span>
          <ViewToggle v-model="view" />
          <select v-model="sortBy" aria-label="Trier les consommateurs" class="input-surface h-8 px-2.5 text-xs font-medium">
            <option value="requests">Volume de requêtes</option>
            <option value="errors429">429 Throttling</option>
            <option value="errorsAuth">401 / 403 Auth</option>
            <option value="errors">Erreurs critiques</option>
            <option value="p95Ms">Latence p95</option>
          </select>
        </div>
      </div>

      <p v-if="loading && !rows.length" class="py-4 text-xs text-slate-500">Chargement des consommateurs…</p>
      <p v-else-if="!rows.length" class="py-5 text-center text-xs text-slate-500 dark:text-slate-400">
        Aucun consommateur détecté sur cette plage.
      </p>

      <div v-else-if="view === 'table' || compact" class="overflow-x-auto">
        <table class="w-full min-w-[720px] text-xs">
          <thead class="border-b border-slate-200 text-left text-slate-500 dark:border-slate-800 dark:text-slate-400">
            <tr>
              <th class="whitespace-nowrap py-2 pr-3 font-medium">Subscription / Consommateur</th>
              <th class="whitespace-nowrap px-3 py-2 font-medium">Produit APIM</th>
              <th class="whitespace-nowrap px-3 py-2 text-right font-medium">Requêtes (% part)</th>
              <th class="whitespace-nowrap px-3 py-2 text-right font-medium">429</th>
              <th class="whitespace-nowrap px-3 py-2 text-right font-medium">401 / 403</th>
              <th class="whitespace-nowrap px-3 py-2 text-right font-medium">Erreurs</th>
              <th class="whitespace-nowrap px-3 py-2 text-right font-medium">p95</th>
              <th class="whitespace-nowrap py-2 pl-3 text-right font-medium">IPs appelantes</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100 dark:divide-slate-800/80">
            <tr v-for="c in rows" :key="c.subscription" class="hover:bg-slate-50 dark:hover:bg-slate-800/40">
              <td class="whitespace-nowrap py-2.5 pr-3 font-mono font-semibold text-slate-900 dark:text-white">{{ c.subscription }}</td>
              <td class="whitespace-nowrap px-3 py-2.5 text-slate-600 dark:text-slate-300">{{ c.product ?? "—" }}</td>
              <td class="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
                <div class="inline-flex items-center justify-end gap-2">
                  <div class="hidden h-1.5 w-16 overflow-hidden rounded-full bg-slate-100 sm:block dark:bg-slate-800">
                    <div class="h-full rounded-full bg-sky-500" :style="{ width: `${Math.max(3, c.share * 100)}%` }" />
                  </div>
                  <span class="font-medium text-slate-900 dark:text-white">{{ fmt(c.requests) }}</span>
                  <span class="w-11 text-slate-400">({{ (c.share * 100).toFixed(1) }}%)</span>
                </div>
              </td>
              <td class="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
                <span
                  v-if="c.errors429 > 0"
                  class="rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-800 dark:bg-amber-950/70 dark:text-amber-300"
                >
                  {{ fmt(c.errors429) }}
                </span>
                <span v-else class="text-slate-400">0</span>
              </td>
              <td class="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
                <span
                  v-if="c.errorsAuth > 0"
                  class="rounded bg-red-100 px-1.5 py-0.5 font-semibold text-red-700 dark:bg-red-950/70 dark:text-red-300"
                >
                  {{ fmt(c.errorsAuth) }}
                </span>
                <span v-else class="text-slate-400">0</span>
              </td>
              <td class="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
                <span :class="c.errorRate >= 0.02 ? 'font-semibold text-red-600 dark:text-red-400' : 'text-slate-700 dark:text-slate-300'">
                  {{ fmt(c.errors) }} ({{ (c.errorRate * 100).toFixed(2) }}%)
                </span>
              </td>
              <td class="whitespace-nowrap px-3 py-2.5 text-right tabular-nums font-medium text-slate-800 dark:text-slate-200">{{ c.p95Ms }} ms</td>
              <td class="whitespace-nowrap py-2.5 pl-3 text-right tabular-nums text-slate-500 dark:text-slate-400">
                <span>{{ c.distinctIps }}</span>
                <span v-if="c.topIp" class="ml-1 font-mono text-[10px] text-slate-400">({{ c.topIp }})</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <ul v-else class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="Consommateurs">
        <li v-for="c in rows" :key="c.subscription" class="flex flex-col gap-2 rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800">
          <div class="min-w-0">
            <div class="break-all font-mono text-sm font-semibold text-slate-900 dark:text-white">{{ c.subscription }}</div>
            <div class="text-slate-500 dark:text-slate-400">{{ c.product ?? "—" }}</div>
          </div>
          <div class="flex items-center gap-2">
            <div class="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
              <div class="h-full rounded-full bg-sky-500" :style="{ width: `${Math.max(3, c.share * 100)}%` }" />
            </div>
            <span class="font-medium tabular-nums">{{ fmt(c.requests) }}</span>
            <span class="tabular-nums text-slate-400">({{ (c.share * 100).toFixed(1) }}%)</span>
          </div>
          <dl class="grid grid-cols-3 gap-x-3 gap-y-2">
            <div><dt class="text-slate-500 dark:text-slate-400">429</dt><dd class="mt-0.5 font-semibold tabular-nums" :class="c.errors429 > 0 ? 'text-amber-700 dark:text-amber-300' : 'text-slate-400'">{{ fmt(c.errors429) }}</dd></div>
            <div><dt class="text-slate-500 dark:text-slate-400">401 / 403</dt><dd class="mt-0.5 font-semibold tabular-nums" :class="c.errorsAuth > 0 ? 'text-red-700 dark:text-red-300' : 'text-slate-400'">{{ fmt(c.errorsAuth) }}</dd></div>
            <div><dt class="text-slate-500 dark:text-slate-400">p95</dt><dd class="mt-0.5 font-semibold tabular-nums">{{ c.p95Ms }} ms</dd></div>
            <div class="col-span-2"><dt class="text-slate-500 dark:text-slate-400">Erreurs</dt><dd class="mt-0.5 font-semibold tabular-nums" :class="c.errorRate >= 0.02 ? 'text-red-600 dark:text-red-400' : ''">{{ fmt(c.errors) }} ({{ (c.errorRate * 100).toFixed(2) }}%)</dd></div>
            <div><dt class="text-slate-500 dark:text-slate-400">IPs</dt><dd class="mt-0.5 tabular-nums">{{ c.distinctIps }}<span v-if="c.topIp" class="block break-all font-mono text-[10px] text-slate-400">{{ c.topIp }}</span></dd></div>
          </dl>
        </li>
      </ul>
    </div>
  </div>
</template>
