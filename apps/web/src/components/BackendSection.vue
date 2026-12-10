<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import * as echarts from "echarts";
import { computed, onBeforeUnmount, onMounted, toRef, useTemplateRef, watch } from "vue";
import { RouterLink } from "vue-router";
import { isDark } from "../composables/useTheme";
import { api } from "../lib/api";
import { chartColors } from "../lib/chartTheme";
import { connectionId } from "../lib/connection";
import { livePaused } from "../lib/shell";
import type { FunctionAppBackend, Range } from "../types";
import Icon from "./layout/Icon.vue";

const props = defineProps<{ apiId: string; range: Range }>();

const range = toRef(props, "range");
const q = useQuery({
  queryKey: ["backend", connectionId, props.apiId, range],
  queryFn: () => api.backend(connectionId.value, props.apiId, props.range),
  enabled: computed(() => Boolean(connectionId.value)),
  refetchInterval: computed(() => (livePaused.value ? false : 60_000)),
  retry: false,
});

const fmt = (n: number) => n.toLocaleString("fr-FR");
const pct = (r: number) => `${(r * 100).toFixed(2)} %`;
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });

function chartOption(a: FunctionAppBackend) {
  const c = chartColors(isDark.value);
  return {
    backgroundColor: "transparent",
    tooltip: {
      trigger: "axis",
      backgroundColor: c.tooltipBg,
      borderColor: c.tooltipBorder,
      textStyle: { color: c.tooltipText, fontSize: 12 },
    },
    legend: { data: ["Requêtes", "Échecs", "Exceptions"], top: 0, textStyle: { color: c.muted, fontSize: 11 } },
    grid: { left: 42, right: 42, top: 32, bottom: 24 },
    xAxis: { type: "time", axisLine: { lineStyle: { color: c.axisLine } }, axisLabel: { color: c.muted, fontSize: 11 } },
    yAxis: [
      { type: "value", name: "Req.", nameTextStyle: { color: c.muted }, axisLabel: { color: c.muted, fontSize: 11 }, splitLine: { lineStyle: { color: c.gridLine } } },
      { type: "value", name: "Err.", nameTextStyle: { color: c.muted }, axisLabel: { color: c.muted, fontSize: 11 }, splitLine: { show: false } },
    ],
    series: [
      {
        name: "Requêtes",
        type: "line",
        smooth: 0.2,
        showSymbol: false,
        lineStyle: { color: c.requests, width: 2 },
        itemStyle: { color: c.requests },
        data: a.series.map((p) => [p.t, p.requests]),
      },
      { name: "Échecs", type: "bar", yAxisIndex: 1, itemStyle: { color: c.err5xx }, data: a.series.map((p) => [p.t, p.failed]) },
      { name: "Exceptions", type: "bar", yAxisIndex: 1, itemStyle: { color: c.err4xx }, data: a.series.map((p) => [p.t, p.exceptions]) },
    ],
  };
}

const charts = new Map<string, echarts.ECharts>();
const host = useTemplateRef<HTMLElement>("host");
function renderCharts() {
  const list = q.data.value ?? [];
  for (const [name, c] of charts) if (!list.some((a) => a.name === name && a.ok)) (c.dispose(), charts.delete(name));
  for (const a of list) {
    if (!a.ok) continue;
    const el = host.value?.querySelector<HTMLElement>(`[data-chart="${CSS.escape(a.name)}"]`);
    if (!el) continue;
    let c = charts.get(a.name);
    if (!c || c.getDom() !== el) (c?.dispose(), (c = echarts.init(el)), charts.set(a.name, c));
    c.setOption(chartOption(a), true);
  }
}
const onResize = () => charts.forEach((c) => c.resize());
watch(() => [q.data.value, isDark.value], () => requestAnimationFrame(renderCharts), { flush: "post" });
onMounted(() => (window.addEventListener("resize", onResize), renderCharts()));
onBeforeUnmount(() => {
  window.removeEventListener("resize", onResize);
  charts.forEach((c) => c.dispose());
});
</script>

<template>
  <section ref="host" aria-labelledby="backend-title">
    <div class="mb-3 flex items-center justify-between">
      <h2 id="backend-title" class="text-sm font-semibold text-slate-900 dark:text-white">
        Backend · Function Apps
        <span class="ml-1 text-xs font-normal text-slate-500 dark:text-slate-400">(Application Insights)</span>
      </h2>
    </div>

    <div v-if="q.isPending.value" class="card-surface h-44 animate-pulse bg-slate-100/80 dark:bg-slate-800/60" />
    <p v-else-if="q.error.value" class="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-300">
      Télémétrie backend indisponible : {{ q.error.value.message }}
    </p>
    <p v-else-if="!q.data.value?.length" class="card-surface p-5 text-sm text-slate-600 dark:text-slate-400">
      Aucune Function App rattachée à cette API. Ajoute-la dans
      <RouterLink to="/admin" class="font-medium text-sky-700 hover:underline dark:text-sky-400">Administration</RouterLink>
      pour afficher ici ses exceptions, ses dépendances externes et ses échecs.
    </p>

    <div v-else class="space-y-4">
      <article v-for="a in q.data.value" :key="a.name" class="card-surface p-5">
        <div class="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="grid h-7 w-7 place-items-center rounded-lg bg-sky-50 text-sky-600 dark:bg-sky-950/70 dark:text-sky-400">
              <Icon name="server" />
            </span>
            <h3 class="font-mono text-sm font-semibold text-slate-900 dark:text-white">{{ a.name }}</h3>
          </div>
          <span v-if="a.ok" class="text-xs text-slate-500 dark:text-slate-400">
            {{ a.instances }} instance(s) · {{ a.hostStarts }} démarrages d'hôte
          </span>
        </div>

        <p v-if="!a.ok" role="alert" class="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300">
          {{ a.error }}. Vérifie l'identifiant Application Insights et le rôle <strong>Monitoring Reader</strong> du service principal
          (détail dans <RouterLink to="/admin" class="underline">Administration</RouterLink> → Tester).
        </p>

        <template v-else>
          <dl class="grid grid-cols-2 gap-3 text-sm sm:grid-cols-5">
            <div class="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-950/60">
              <dt class="text-xs text-slate-500 dark:text-slate-400">Requêtes</dt>
              <dd class="mt-0.5 text-lg font-semibold tabular-nums">{{ fmt(a.requests) }}</dd>
            </div>
            <div class="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-950/60">
              <dt class="text-xs text-slate-500 dark:text-slate-400">Échecs</dt>
              <dd class="mt-0.5 text-lg font-semibold tabular-nums" :class="a.failureRate > 0.02 ? 'text-red-600 dark:text-red-400' : ''">
                {{ fmt(a.failed) }} <span class="text-xs font-normal text-slate-500 dark:text-slate-400">{{ pct(a.failureRate) }}</span>
              </dd>
            </div>
            <div class="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-950/60">
              <dt class="text-xs text-slate-500 dark:text-slate-400">Exceptions</dt>
              <dd class="mt-0.5 text-lg font-semibold tabular-nums" :class="a.exceptions ? 'text-amber-600 dark:text-amber-400' : ''">{{ fmt(a.exceptions) }}</dd>
            </div>
            <div class="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-950/60">
              <dt class="text-xs text-slate-500 dark:text-slate-400">Latence p95</dt>
              <dd class="mt-0.5 text-lg font-semibold tabular-nums">
                {{ a.p95Ms }} ms
                <span v-if="a.p50Ms !== undefined" class="block text-[11px] font-normal text-slate-500 dark:text-slate-400">
                  p50 {{ a.p50Ms }} · p99 {{ a.p99Ms ?? a.p95Ms }} ms
                </span>
              </dd>
            </div>
            <div class="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-950/60">
              <dt class="text-xs text-slate-500 dark:text-slate-400">Instances actives</dt>
              <dd class="mt-0.5 text-lg font-semibold tabular-nums">{{ a.instances }}</dd>
            </div>
          </dl>

          <div :data-chart="a.name" class="mt-4 h-52 w-full" role="img" :aria-label="`Requêtes, échecs et exceptions de ${a.name} sur la période`" />

          <!-- Dépendances externes -->
          <div v-if="a.topDependencies?.length" class="mt-5 border-t border-slate-100 pt-4 dark:border-slate-800">
            <h4 class="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <Icon name="database" class="h-3.5 w-3.5" />
              Dépendances externes (SQL, HTTP, Storage, Queue)
            </h4>
            <div class="overflow-x-auto">
              <table class="w-full text-sm">
                <thead class="text-left text-xs text-slate-500 dark:text-slate-400">
                  <tr>
                    <th class="py-1.5 font-medium">Dépendance</th>
                    <th class="py-1.5 font-medium">Type</th>
                    <th class="py-1.5 text-right font-medium">Appels</th>
                    <th class="py-1.5 text-right font-medium">Échecs</th>
                    <th class="py-1.5 text-right font-medium">p95</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100 dark:divide-slate-800/80">
                  <tr v-for="d in a.topDependencies" :key="`${d.type}-${d.name}`">
                    <td class="py-1.5">
                      <div class="font-medium text-slate-900 dark:text-slate-100">{{ d.name }}</div>
                      <div v-if="d.target" class="font-mono text-[11px] text-slate-400 dark:text-slate-500">{{ d.target }}</div>
                    </td>
                    <td class="py-1.5">
                      <span class="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">{{ d.type }}</span>
                    </td>
                    <td class="py-1.5 text-right tabular-nums">{{ fmt(d.count) }}</td>
                    <td class="py-1.5 text-right tabular-nums" :class="d.failed ? 'font-semibold text-red-600 dark:text-red-400' : 'text-slate-500'">
                      {{ fmt(d.failed) }}
                    </td>
                    <td class="py-1.5 text-right tabular-nums">{{ d.p95Ms }} ms</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div class="mt-5 grid gap-5 border-t border-slate-100 pt-4 dark:border-slate-800 lg:grid-cols-2">
            <div>
              <h4 class="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Exceptions les plus fréquentes</h4>
              <p v-if="!a.topExceptions.length" class="text-sm text-slate-500 dark:text-slate-400">Aucune exception sur la période.</p>
              <table v-else class="w-full text-sm">
                <tbody class="divide-y divide-slate-100 dark:divide-slate-800/80">
                  <tr v-for="e in a.topExceptions" :key="e.type">
                    <td class="py-1.5 pr-2">
                      <span class="font-mono text-xs font-medium text-slate-800 dark:text-slate-200">{{ e.type }}</span>
                      <span v-if="e.where" class="block text-xs text-slate-400 dark:text-slate-500">dans {{ e.where }}</span>
                    </td>
                    <td class="py-1.5 text-right tabular-nums font-medium text-amber-700 dark:text-amber-400">{{ fmt(e.count) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div>
              <h4 class="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Fonctions (les plus en échec d'abord)</h4>
              <table class="w-full text-sm">
                <thead class="text-left text-xs text-slate-500 dark:text-slate-400">
                  <tr>
                    <th class="py-1 font-normal">Fonction</th>
                    <th class="py-1 text-right font-normal">Req.</th>
                    <th class="py-1 text-right font-normal">Échecs</th>
                    <th class="py-1 text-right font-normal">p95</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100 dark:divide-slate-800/80">
                  <tr v-for="f in a.topFunctions" :key="f.name">
                    <td class="py-1.5 font-mono text-xs">{{ f.name }}</td>
                    <td class="py-1.5 text-right tabular-nums">{{ fmt(f.requests) }}</td>
                    <td class="py-1.5 text-right tabular-nums" :class="f.failed ? 'font-semibold text-red-600 dark:text-red-400' : ''">{{ fmt(f.failed) }}</td>
                    <td class="py-1.5 text-right tabular-nums">{{ f.p95Ms }} ms</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div v-if="a.hostEvents?.length" class="mt-4 border-t border-slate-100 pt-3 dark:border-slate-800">
            <h4 class="mb-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Activité récente des hôtes</h4>
            <ul class="flex flex-wrap gap-2 text-xs">
              <li
                v-for="(ev, idx) in a.hostEvents.slice(0, 6)"
                :key="idx"
                class="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 dark:border-slate-800 dark:bg-slate-950/60"
              >
                <span class="h-1.5 w-1.5 rounded-full" :class="ev.kind === 'stop' ? 'bg-amber-500' : 'bg-emerald-500'" />
                <span class="font-medium">{{ ev.detail }}</span>
                <span class="font-mono text-[11px] text-slate-400">{{ ev.instance }}</span>
                <span class="tabular-nums text-slate-500">{{ hhmm(ev.time) }}</span>
              </li>
            </ul>
          </div>
        </template>
      </article>
    </div>
  </section>
</template>
