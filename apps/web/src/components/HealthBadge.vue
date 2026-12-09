<script setup lang="ts">
import { REASON_LABEL } from "../lib/health";
import type { Health, HealthReason } from "../types";

defineProps<{ health: Health; reason?: HealthReason | null }>();

const STYLES: Record<Health, { label: string; cls: string; dot: string }> = {
  ok: {
    label: "OK",
    cls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/80",
    dot: "bg-emerald-500",
  },
  degraded: {
    label: "Dégradée",
    cls: "bg-amber-50 text-amber-800 ring-1 ring-amber-200/80 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/80",
    dot: "bg-amber-500",
  },
  down: {
    label: "En panne",
    cls: "bg-red-50 text-red-700 ring-1 ring-red-200/80 dark:bg-red-950/60 dark:text-red-300 dark:ring-red-800/80",
    dot: "bg-red-500",
  },
  unknown: {
    label: "Sans trafic",
    cls: "bg-slate-100 text-slate-600 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-400 dark:ring-slate-700",
    dot: "bg-slate-400",
  },
};
</script>

<template>
  <span class="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium" :class="STYLES[health].cls">
    <span class="relative flex h-1.5 w-1.5">
      <span v-if="health === 'down'" class="absolute inline-flex h-full w-full animate-ping rounded-full opacity-75" :class="STYLES[health].dot" />
      <span class="relative inline-flex h-1.5 w-1.5 rounded-full" :class="STYLES[health].dot" />
    </span>
    {{ STYLES[health].label }}
    <span v-if="reason" class="font-normal opacity-80">· {{ REASON_LABEL[reason] }}</span>
  </span>
</template>
