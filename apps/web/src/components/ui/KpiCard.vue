<script setup lang="ts">
import Icon, { type IconName } from "../layout/Icon.vue";

withDefaults(
  defineProps<{
    label: string;
    value: string | number;
    hint?: string;
    tone?: "neutral" | "good" | "warn" | "danger" | "accent";
    icon?: IconName;
    progress?: number; // 0..100 optionnel (ex: SLO)
  }>(),
  { tone: "neutral", hint: undefined, icon: undefined, progress: undefined },
);

const VALUE_TONE: Record<string, string> = {
  neutral: "text-slate-900 dark:text-white",
  good: "text-emerald-600 dark:text-emerald-400",
  warn: "text-amber-600 dark:text-amber-400",
  danger: "text-red-600 dark:text-red-400",
  accent: "text-sky-600 dark:text-sky-400",
};

const BAR_TONE: Record<string, string> = {
  neutral: "bg-slate-500",
  good: "bg-emerald-500",
  warn: "bg-amber-500",
  danger: "bg-red-500",
  accent: "bg-sky-500",
};
</script>

<template>
  <div class="card-surface flex flex-col justify-between p-4">
    <div class="flex items-center justify-between gap-2">
      <span class="text-xs font-medium text-slate-500 dark:text-slate-400">{{ label }}</span>
      <span v-if="icon" class="rounded-md bg-slate-100 p-1.5 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
        <Icon :name="icon" />
      </span>
    </div>
    <div class="mt-2 flex items-baseline gap-2">
      <span class="text-2xl font-semibold tracking-tight tabular-nums" :class="VALUE_TONE[tone]">{{ value }}</span>
      <slot name="badge" />
    </div>
    <div v-if="progress !== undefined" class="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
      <div
        class="h-full rounded-full transition-all duration-300"
        :class="BAR_TONE[tone]"
        :style="{ width: `${Math.min(100, Math.max(0, progress))}%` }"
      />
    </div>
    <p v-if="hint" class="mt-1.5 text-xs text-slate-500 dark:text-slate-400">{{ hint }}</p>
    <slot />
  </div>
</template>
