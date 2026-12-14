<script setup lang="ts">
import type { ViewMode } from "../../composables/useViewMode";
import Icon from "../layout/Icon.vue";

// Sélecteur « Tableau / Vignettes » commun aux écrans qui proposent les deux présentations.
const model = defineModel<ViewMode>({ required: true });

const OPTIONS: { value: ViewMode; label: string; icon: "list" | "grid" }[] = [
  { value: "table", label: "Tableau", icon: "list" },
  { value: "cards", label: "Vignettes", icon: "grid" },
];
</script>

<template>
  <div
    role="group"
    aria-label="Mode d'affichage"
    class="inline-flex h-8 items-center rounded-lg border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900"
  >
    <button
      v-for="o in OPTIONS"
      :key="o.value"
      type="button"
      :aria-pressed="model === o.value"
      :title="o.label"
      class="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors"
      :class="
        model === o.value
          ? 'bg-sky-600 text-white dark:bg-sky-500'
          : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
      "
      @click="model = o.value"
    >
      <Icon :name="o.icon" class="h-3.5 w-3.5" />
      <span class="hidden sm:inline">{{ o.label }}</span>
      <span class="sr-only sm:hidden">{{ o.label }}</span>
    </button>
  </div>
</template>
