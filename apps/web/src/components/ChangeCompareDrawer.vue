<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import * as echarts from "echarts";
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from "vue";
import { isDark } from "../composables/useTheme";
import { api } from "../lib/api";
import { CHANGE_LABEL, whereOf } from "../lib/changes";
import { chartColors } from "../lib/chartTheme";
import { connectionId } from "../lib/connection";
import type { ChangeEvent } from "../types";
import SlideOver from "./ui/SlideOver.vue";

const props = defineProps<{ change: ChangeEvent | null }>();
const emit = defineEmits<{ close: [] }>();

const windowMin = ref<30 | 60 | 120>(60);

const open = computed({
  get: () => Boolean(props.change),
  set: (v: boolean) => {
    if (!v) emit("close");
  },
});

const q = useQuery({
  queryKey: computed(() => ["change-compare", connectionId.value, props.change?.id, windowMin.value]),
  queryFn: () =>
    api.changeCompare(connectionId.value, {
      time: props.change!.time,
      apiId: props.change!.apiId ?? props.change!.apiIds?.[0] ?? undefined,
      windowMin: windowMin.value,
    }),
  enabled: computed(() => Boolean(connectionId.value && props.change)),
});

const chartEl = useTemplateRef<HTMLElement>("chartEl");
let chart: echarts.ECharts | undefined;

function renderChart() {
  const data = q.data.value;
  const el = chartEl.value;
  if (!data || !el) return;
  if (!chart || chart.getDom() !== el) {
    chart?.dispose();
    chart = echarts.init(el);
  }
  const c = chartColors(isDark.value);
  const tChange = Date.parse(data.time);

  chart.setOption(
    {
      backgroundColor: "transparent",
      tooltip: { trigger: "axis", backgroundColor: c.tooltipBg, borderColor: c.tooltipBorder, textStyle: { color: c.tooltipText, fontSize: 12 } },
      legend: { data: ["Requêtes", "Erreurs 5xx", "p95 (ms)"], top: 0, textStyle: { color: c.muted, fontSize: 11 } },
      grid: { left: 42, right: 42, top: 42, bottom: 24 },
      xAxis: { type: "time", axisLine: { lineStyle: { color: c.axisLine } }, axisLabel: { color: c.muted, fontSize: 11 } },
      yAxis: [
        { type: "value", name: "Req.", nameTextStyle: { color: c.muted }, axisLabel: { color: c.muted, fontSize: 11 }, splitLine: { lineStyle: { color: c.gridLine } } },
        { type: "value", name: "ms", nameTextStyle: { color: c.muted }, axisLabel: { color: c.muted, fontSize: 11 }, splitLine: { show: false } },
      ],
      series: [
        {
          name: "Requêtes",
          type: "line",
          smooth: 0.2,
          showSymbol: false,
          lineStyle: { color: c.requests, width: 2 },
          itemStyle: { color: c.requests },
          data: data.series.map((p) => [p.t, p.requests]),
          markLine: {
            symbol: ["none", "circle"],
            symbolSize: 6,
            animation: false,
            data: [{ xAxis: tChange, name: "Déploiement / changement", lineStyle: { color: "#0284c7", type: "dashed", width: 2 }, itemStyle: { color: "#0284c7" }, label: { show: false } }],
          },
        },
        { name: "Erreurs 5xx", type: "bar", itemStyle: { color: c.err5xx }, data: data.series.map((p) => [p.t, p.errors]) },
        { name: "p95 (ms)", type: "line", yAxisIndex: 1, showSymbol: false, lineStyle: { color: c.p95, width: 1.8 }, itemStyle: { color: c.p95 }, data: data.series.map((p) => [p.t, p.p95Ms]) },
      ],
    },
    true,
  );
}

watch(() => [q.data.value, isDark.value], () => requestAnimationFrame(renderChart), { flush: "post" });
onBeforeUnmount(() => chart?.dispose());

const verdictMeta = computed(() => {
  const v = q.data.value?.verdict;
  if (v === "regression") return { label: "Régression détectée", cls: "border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/60 dark:text-red-200" };
  if (v === "improvement") return { label: "Amélioration observée", cls: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200" };
  if (v === "insufficient_data") return { label: "Données insuffisantes", cls: "border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-300" };
  return { label: "Impact neutre", cls: "border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-900 dark:bg-sky-950/50 dark:text-sky-200" };
});

const fmt = (n: number) => n.toLocaleString("fr-FR");
</script>

<template>
  <SlideOver
    v-model:open="open"
    :title="change ? `Avant / Après · ${CHANGE_LABEL[change.kind]}` : 'Comparateur Avant / Après'"
    :subtitle="change ? `${whereOf(change)} — ${new Date(change.time).toLocaleString('fr-FR')}` : undefined"
  >
    <div class="mb-4 flex items-center justify-between gap-2">
      <span class="text-xs text-slate-500 dark:text-slate-400">Fenêtre comparée autour du changement :</span>
      <div class="inline-flex rounded-lg border border-slate-200 p-0.5 text-xs dark:border-slate-700">
        <button
          v-for="w in ([30, 60, 120] as const)"
          :key="w"
          type="button"
          class="rounded-md px-2.5 py-1 font-medium"
          :class="windowMin === w ? 'bg-sky-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'"
          @click="windowMin = w"
        >
          ± {{ w }} min
        </button>
      </div>
    </div>

    <div v-if="q.isPending.value" class="space-y-3">
      <div class="h-16 animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" />
      <div class="h-52 animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" />
    </div>

    <div v-else-if="q.error.value" class="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300">
      Erreur : {{ q.error.value.message }}
    </div>

    <div v-else-if="q.data.value" class="space-y-5">
      <div class="rounded-xl border p-4" :class="verdictMeta.cls">
        <div class="text-sm font-semibold">{{ verdictMeta.label }}</div>
        <p class="mt-0.5 text-xs opacity-90">{{ q.data.value.summary }}</p>
      </div>

      <!-- Tableau comparatif Avant / Après / Delta -->
      <div class="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800">
        <table class="w-full text-xs">
          <thead class="bg-slate-50 text-left text-slate-500 dark:bg-slate-950/60 dark:text-slate-400">
            <tr>
              <th class="px-4 py-2 font-medium">Indicateur</th>
              <th class="px-4 py-2 text-right font-medium">Avant ({{ windowMin }} min)</th>
              <th class="px-4 py-2 text-right font-medium">Après ({{ windowMin }} min)</th>
              <th class="px-4 py-2 text-right font-medium">Variation</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
            <tr>
              <td class="px-4 py-2.5 font-medium">Requêtes</td>
              <td class="px-4 py-2.5 text-right tabular-nums">{{ fmt(q.data.value.before.requests) }}</td>
              <td class="px-4 py-2.5 text-right tabular-nums">{{ fmt(q.data.value.after.requests) }}</td>
              <td class="px-4 py-2.5 text-right tabular-nums text-slate-500">
                {{ q.data.value.deltas.requestsPct !== null ? `${q.data.value.deltas.requestsPct >= 0 ? "+" : ""}${Math.round(q.data.value.deltas.requestsPct * 100)} %` : "—" }}
              </td>
            </tr>
            <tr>
              <td class="px-4 py-2.5 font-medium">Taux d'erreur 5xx</td>
              <td class="px-4 py-2.5 text-right tabular-nums">{{ (q.data.value.before.errorRate * 100).toFixed(2) }} %</td>
              <td class="px-4 py-2.5 text-right tabular-nums">{{ (q.data.value.after.errorRate * 100).toFixed(2) }} %</td>
              <td
                class="px-4 py-2.5 text-right font-semibold tabular-nums"
                :class="q.data.value.deltas.errorRatePts >= 1 ? 'text-red-600 dark:text-red-400' : q.data.value.deltas.errorRatePts <= -1 ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500'"
              >
                {{ q.data.value.deltas.errorRatePts >= 0 ? "+" : "" }}{{ q.data.value.deltas.errorRatePts.toFixed(2) }} pts
              </td>
            </tr>
            <tr>
              <td class="px-4 py-2.5 font-medium">Erreurs 5xx</td>
              <td class="px-4 py-2.5 text-right tabular-nums">{{ fmt(q.data.value.before.errors) }}</td>
              <td class="px-4 py-2.5 text-right tabular-nums">{{ fmt(q.data.value.after.errors) }}</td>
              <td class="px-4 py-2.5 text-right tabular-nums text-slate-500">
                {{ q.data.value.after.errors - q.data.value.before.errors >= 0 ? "+" : "" }}{{ fmt(q.data.value.after.errors - q.data.value.before.errors) }}
              </td>
            </tr>
            <tr>
              <td class="px-4 py-2.5 font-medium">Latence p95</td>
              <td class="px-4 py-2.5 text-right tabular-nums">{{ q.data.value.before.p95Ms }} ms</td>
              <td class="px-4 py-2.5 text-right tabular-nums">{{ q.data.value.after.p95Ms }} ms</td>
              <td
                class="px-4 py-2.5 text-right font-semibold tabular-nums"
                :class="q.data.value.deltas.p95DeltaMs >= 150 ? 'text-amber-600 dark:text-amber-400' : q.data.value.deltas.p95DeltaMs <= -100 ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500'"
              >
                {{ q.data.value.deltas.p95DeltaMs >= 0 ? "+" : "" }}{{ q.data.value.deltas.p95DeltaMs }} ms
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div ref="chartEl" class="h-56 w-full" role="img" aria-label="Évolution autour du changement" />
    </div>
  </SlideOver>
</template>
