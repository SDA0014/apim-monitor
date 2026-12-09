<script setup lang="ts">
withDefaults(defineProps<{ rows?: number; height?: string }>(), { rows: 3, height: "h-24" });
</script>

<template>
  <div class="space-y-3" aria-busy="true" aria-label="Chargement en cours">
    <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <div v-for="n in 4" :key="n" class="card-surface h-24 animate-pulse bg-slate-100/80 dark:bg-slate-800/60" />
    </div>
    <div class="card-surface animate-pulse bg-slate-100/80 p-4 dark:bg-slate-800/60" :class="height">
      <div v-for="r in rows" :key="r" class="mb-2 h-3 rounded bg-slate-200/80 last:mb-0 dark:bg-slate-700/60" :style="{ width: `${95 - r * 12}%` }" />
    </div>
  </div>
</template>
