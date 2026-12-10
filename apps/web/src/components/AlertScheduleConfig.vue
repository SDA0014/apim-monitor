<script setup lang="ts">
import { computed } from "vue";
import type { AlertSchedule } from "../types";

const model = defineModel<AlertSchedule | null>({ default: null });

const DAYS = [
  { v: 1, l: "L" },
  { v: 2, l: "M" },
  { v: 3, l: "M" },
  { v: 4, l: "J" },
  { v: 5, l: "V" },
  { v: 6, l: "S" },
  { v: 7, l: "D" },
] as const;

const TIMEZONES = [
  "Europe/Paris",
  "UTC",
  "Europe/London",
  "America/New_York",
  "America/Montreal",
] as const;

const DEFAULT_CFG: AlertSchedule = {
  enabled: false,
  timezone: "Europe/Paris",
  days: [1, 2, 3, 4, 5],
  startTime: "08:00",
  endTime: "20:00",
  bypassOnDown: true,
};

const current = computed<AlertSchedule>(() => model.value ?? { ...DEFAULT_CFG });

function patch(partial: Partial<AlertSchedule>) {
  model.value = { ...current.value, ...partial };
}

function toggleEnabled(on: boolean) {
  model.value = on ? { ...current.value, enabled: true } : null;
}

function toggleDay(day: number) {
  const set = new Set(current.value.days);
  if (set.has(day)) {
    if (set.size > 1) set.delete(day);
  } else {
    set.add(day);
  }
  patch({ days: [...set].sort((a, b) => a - b) });
}

function applyPreset(kind: "business" | "day7" | "night") {
  if (kind === "business") {
    patch({ enabled: true, days: [1, 2, 3, 4, 5], startTime: "08:00", endTime: "20:00" });
  } else if (kind === "day7") {
    patch({ enabled: true, days: [1, 2, 3, 4, 5, 6, 7], startTime: "07:00", endTime: "22:00" });
  } else {
    patch({ enabled: true, days: [1, 2, 3, 4, 5, 6, 7], startTime: "20:00", endTime: "08:00" });
  }
}
</script>

<template>
  <div class="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/40">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <label class="flex items-center gap-2 text-xs font-medium text-slate-800 dark:text-slate-200">
        <input
          type="checkbox"
          :checked="Boolean(model?.enabled)"
          @change="toggleEnabled(($event.target as HTMLInputElement).checked)"
        />
        Limiter les alertes à une plage horaire
      </label>
      <span v-if="!model?.enabled" class="text-[11px] text-slate-400">Actuellement : 24h/24 et 7j/7</span>
    </div>

    <template v-if="model?.enabled">
      <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
        <span class="text-slate-500 dark:text-slate-400">Pré-réglages :</span>
        <button
          type="button"
          class="rounded-full border border-slate-300 bg-white px-2 py-0.5 font-medium text-slate-700 hover:border-sky-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
          @click="applyPreset('business')"
        >
          Heures ouvrées (lun–ven 08h–20h)
        </button>
        <button
          type="button"
          class="rounded-full border border-slate-300 bg-white px-2 py-0.5 font-medium text-slate-700 hover:border-sky-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
          @click="applyPreset('day7')"
        >
          Journée 7j/7 (07h–22h)
        </button>
        <button
          type="button"
          class="rounded-full border border-slate-300 bg-white px-2 py-0.5 font-medium text-slate-700 hover:border-sky-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
          @click="applyPreset('night')"
        >
          Nuit (20h–08h)
        </button>
      </div>

      <div class="grid gap-3 sm:grid-cols-4">
        <div class="sm:col-span-2">
          <div class="mb-1 text-[11px] font-medium text-slate-600 dark:text-slate-400">Jours actifs</div>
          <div class="flex gap-1">
            <button
              v-for="d in DAYS"
              :key="d.v"
              type="button"
              class="h-7 w-7 rounded-md border text-xs font-semibold transition-colors"
              :class="
                current.days.includes(d.v)
                  ? 'border-sky-600 bg-sky-600 text-white'
                  : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400'
              "
              @click="toggleDay(d.v)"
            >
              {{ d.l }}
            </button>
          </div>
        </div>

        <label class="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
          Début
          <input
            type="time"
            :value="current.startTime"
            class="input-surface mt-1 w-full px-2 py-1 font-mono text-xs"
            @input="patch({ startTime: ($event.target as HTMLInputElement).value })"
          />
        </label>
        <label class="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
          Fin
          <input
            type="time"
            :value="current.endTime"
            class="input-surface mt-1 w-full px-2 py-1 font-mono text-xs"
            @input="patch({ endTime: ($event.target as HTMLInputElement).value })"
          />
        </label>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-3">
        <label class="flex items-center gap-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-400">
          Fuseau
          <select
            :value="current.timezone"
            class="input-surface px-2 py-1 text-xs"
            @change="patch({ timezone: ($event.target as HTMLSelectElement).value })"
          >
            <option v-for="tz in TIMEZONES" :key="tz" :value="tz">{{ tz }}</option>
          </select>
        </label>
        <label class="flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300">
          <input
            type="checkbox"
            :checked="current.bypassOnDown !== false"
            @change="patch({ bypassOnDown: ($event.target as HTMLInputElement).checked })"
          />
          Laisser passer les pannes critiques (« En panne ») hors plage
        </label>
      </div>
    </template>
  </div>
</template>
