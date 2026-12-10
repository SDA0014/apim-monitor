<script setup lang="ts">
import { VALID_RANGES } from "../lib/range";
import type { Range } from "../types";

const model = defineModel<Range>({ required: true });
</script>

<template>
  <select
    v-model="model"
    aria-label="Période d'analyse"
    class="h-7 rounded-md border border-slate-200 bg-slate-100 px-1.5 text-xs font-medium text-slate-700 focus:outline-none sm:hidden dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
  >
    <option v-for="r in VALID_RANGES" :key="r" :value="r">{{ r }}</option>
  </select>

  <div
    role="group"
    aria-label="Période d'analyse"
    class="hidden h-7 items-center rounded-lg bg-slate-100 p-0.5 text-xs font-medium sm:inline-flex dark:bg-slate-800/90"
  >
    <button
      v-for="r in VALID_RANGES"
      :key="r"
      type="button"
      :aria-pressed="model === r"
      class="rounded-md px-2 py-0.5 transition-all"
      :class="
        model === r
          ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
          : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
      "
      @click="model = r"
    >
      {{ r }}
    </button>
  </div>
</template>
