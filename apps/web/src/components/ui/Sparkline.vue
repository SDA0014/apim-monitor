<script setup lang="ts">
import { computed, useId } from "vue";
import type { Health } from "../../types";

const props = withDefaults(defineProps<{ values: number[]; health?: Health }>(), { health: "ok" });
const gid = useId();

const STROKE: Record<Health, string> = {
  ok: "#0284c7",
  degraded: "#d97706",
  down: "#dc2626",
  unknown: "#94a3b8",
};

const geometry = computed(() => {
  const vals = props.values;
  if (!vals.length) return null;
  const arr = vals.length === 1 ? [vals[0]!, vals[0]!] : vals;
  const min = Math.min(...arr);
  const max = Math.max(...arr);
  const span = max - min || 1;
  const w = 96;
  const h = 24;
  const pad = 2;
  const pts = arr.map((v, i) => {
    const x = (i / (arr.length - 1)) * w;
    const y = pad + (1 - (v - min) / span) * (h - pad * 2);
    return [Number(x.toFixed(1)), Number(y.toFixed(1))] as const;
  });
  const line = pts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x},${y}`).join(" ");
  const area = `${line} L${w},${h} L0,${h} Z`;
  return { line, area, last: pts[pts.length - 1]! };
});
</script>

<template>
  <svg v-if="geometry" class="h-6 w-24 overflow-visible" viewBox="0 0 96 24" aria-hidden="true">
    <defs>
      <linearGradient :id="`sp-${gid}`" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" :stop-color="STROKE[health]" stop-opacity="0.22" />
        <stop offset="100%" :stop-color="STROKE[health]" stop-opacity="0.01" />
      </linearGradient>
    </defs>
    <path :d="geometry.area" :fill="`url(#sp-${gid})`" />
    <path :d="geometry.line" fill="none" :stroke="STROKE[health]" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
    <circle :cx="geometry.last[0]" :cy="geometry.last[1]" r="2" :fill="STROKE[health]" />
  </svg>
  <span v-else class="text-xs text-slate-400">—</span>
</template>
