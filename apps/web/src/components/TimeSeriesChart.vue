<script setup lang="ts">
import * as echarts from "echarts";
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { dataZoomOption, FULL, near, readZoom, type Zoom } from "../composables/chartZoom";
import { isDark } from "../composables/useTheme";
import { CHANGE_COLOR, CHANGE_LABEL, whereOf } from "../lib/changes";
import { chartColors } from "../lib/chartTheme";
import type { ChangeEvent, TimePoint } from "../types";
import ZoomControls from "./ZoomControls.vue";

const props = withDefaults(
  defineProps<{
    points: TimePoint[];
    changes?: ChangeEvent[];
    zoom?: Zoom;
    showSplit?: boolean;
    comparePoints?: TimePoint[];
    compareLabel?: string;
  }>(),
  { changes: () => [], zoom: () => ({ ...FULL }), showSplit: false, comparePoints: () => [], compareLabel: "J-1" },
);
const emit = defineEmits<{ "update:zoom": [Zoom] }>();
const el = ref<HTMLDivElement>();
let chart: echarts.ECharts | undefined;

function changeMarks() {
  if (!props.points.length) return [];
  const from = Date.parse(props.points[0]!.t);
  const to = Date.parse(props.points[props.points.length - 1]!.t);
  return (props.changes ?? [])
    .filter((c) => Date.parse(c.time) >= from && Date.parse(c.time) <= to)
    .map((c) => ({
      xAxis: Date.parse(c.time),
      name: `${CHANGE_LABEL[c.kind]}${c.status === "failed" ? " (échec)" : ""}\n${whereOf(c)}`,
      lineStyle: { color: c.status === "failed" ? "#dc2626" : CHANGE_COLOR[c.kind], type: "dashed", width: 1.5 },
      label: { show: true, formatter: CHANGE_LABEL[c.kind].slice(0, 4).toUpperCase(), position: "end", fontSize: 10 },
    }));
}

function render() {
  if (!chart) return;
  const c = chartColors(isDark.value);
  const legendData = ["Requêtes", "Erreurs 4xx", "Erreurs 5xx", "p95 total (ms)"];
  const extraSeries: echarts.SeriesOption[] = [];

  if (props.showSplit && props.points.some((p) => p.backendP95Ms !== undefined)) {
    legendData.push("p95 Backend (ms)");
    extraSeries.push({
      name: "p95 Backend (ms)",
      type: "line",
      yAxisIndex: 1,
      showSymbol: false,
      lineStyle: { color: c.backendP95, width: 1.5, type: "dashed" },
      itemStyle: { color: c.backendP95 },
      data: props.points.map((p) => [p.t, p.backendP95Ms ?? 0]),
    });
  }

  if (props.comparePoints?.length) {
    const reqLbl = `Requêtes (${props.compareLabel})`;
    const p95Lbl = `p95 (${props.compareLabel})`;
    legendData.push(reqLbl, p95Lbl);
    extraSeries.push(
      {
        name: reqLbl,
        type: "line",
        smooth: 0.25,
        showSymbol: false,
        lineStyle: { color: c.requests, width: 1.5, type: "dashed", opacity: 0.5 },
        itemStyle: { color: c.requests },
        data: props.comparePoints.map((p) => [p.t, p.requests]),
      },
      {
        name: p95Lbl,
        type: "line",
        yAxisIndex: 1,
        smooth: 0.2,
        showSymbol: false,
        lineStyle: { color: c.p95, width: 1.5, type: "dotted", opacity: 0.6 },
        itemStyle: { color: c.p95 },
        data: props.comparePoints.map((p) => [p.t, p.p95Ms]),
      },
    );
  }

  chart.setOption(
    {
      backgroundColor: "transparent",
      tooltip: {
        trigger: "axis",
        backgroundColor: c.tooltipBg,
        borderColor: c.tooltipBorder,
        textStyle: { color: c.tooltipText, fontSize: 12 },
      },
      legend: { data: legendData, textStyle: { color: c.muted, fontSize: 12 }, top: 0 },
      grid: { left: 48, right: 54, top: 56, bottom: 64 },
      dataZoom: dataZoomOption(props.zoom, true).map((dz) =>
        dz.type === "slider"
          ? { ...dz, backgroundColor: c.sliderBg, borderColor: c.sliderBorder, fillerColor: c.sliderFiller, textStyle: { color: c.muted } }
          : dz,
      ),
      toolbox: {
        right: 8,
        top: -4,
        itemSize: 14,
        iconStyle: { borderColor: c.muted },
        feature: { dataZoom: { yAxisIndex: "none", title: { zoom: "Zoom sur une zone", back: "Annuler le zoom" } } },
      },
      xAxis: {
        type: "time",
        axisLine: { lineStyle: { color: c.axisLine } },
        axisLabel: { color: c.muted, fontSize: 11 },
        splitLine: { show: false },
      },
      yAxis: [
        {
          type: "value",
          name: "Req.",
          nameTextStyle: { color: c.muted, fontSize: 11 },
          axisLabel: { color: c.muted, fontSize: 11 },
          splitLine: { lineStyle: { color: c.gridLine } },
        },
        {
          type: "value",
          name: "ms",
          nameTextStyle: { color: c.muted, fontSize: 11 },
          axisLabel: { color: c.muted, fontSize: 11 },
          splitLine: { show: false },
        },
      ],
      series: [
        {
          name: "Requêtes",
          type: "line",
          smooth: 0.25,
          showSymbol: false,
          lineStyle: { color: c.requests, width: 2 },
          itemStyle: { color: c.requests },
          areaStyle: {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: c.requestsAreaStart },
              { offset: 1, color: c.requestsAreaEnd },
            ]),
          },
          data: props.points.map((p) => [p.t, p.requests]),
          markLine: {
            symbol: "none",
            animation: false,
            data: changeMarks(),
            tooltip: { formatter: (p: { name: string }) => p.name.replace("\n", "<br/>") },
          },
        },
        { name: "Erreurs 4xx", type: "bar", stack: "err", data: props.points.map((p) => [p.t, p.errors4xx]), itemStyle: { color: c.err4xx } },
        { name: "Erreurs 5xx", type: "bar", stack: "err", data: props.points.map((p) => [p.t, p.errors]), itemStyle: { color: c.err5xx } },
        {
          name: "p95 total (ms)",
          type: "line",
          yAxisIndex: 1,
          smooth: 0.2,
          showSymbol: false,
          lineStyle: { color: c.p95, width: 1.8 },
          itemStyle: { color: c.p95 },
          data: props.points.map((p) => [p.t, p.p95Ms]),
        },
        ...extraSeries,
      ],
    },
    true,
  );
}

const onResize = () => chart?.resize();

function onZoom() {
  const z = readZoom(chart);
  if (z && !near(z, props.zoom)) emit("update:zoom", z);
}

onMounted(() => {
  chart = echarts.init(el.value!);
  chart.on("datazoom", onZoom);
  chart.getZr().on("dblclick", () => emit("update:zoom", { ...FULL }));
  render();
  window.addEventListener("resize", onResize);
});
onBeforeUnmount(() => {
  window.removeEventListener("resize", onResize);
  chart?.dispose();
});
watch(() => [props.points, props.changes, props.showSplit, props.comparePoints, props.compareLabel, isDark.value], render);
watch(
  () => props.zoom,
  (z) => {
    const cur = readZoom(chart);
    if (!cur || !near(cur, z)) chart?.dispatchAction({ type: "dataZoom", start: z.start, end: z.end });
  },
);
</script>

<template>
  <div>
    <ZoomControls :zoom="zoom" class="mb-2" @change="emit('update:zoom', $event)" />
    <div ref="el" class="h-88 w-full" role="img" aria-label="Courbe de trafic, de latence et d'erreurs, zoomable" />
  </div>
</template>
