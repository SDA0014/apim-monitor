<script setup lang="ts">
import { computed } from "vue";
import { FULL, isFull, zoomed, type Zoom } from "../composables/chartZoom";

const props = defineProps<{ zoom: Zoom }>();
const emit = defineEmits<{ change: [Zoom] }>();
const atFull = computed(() => isFull(props.zoom));
const btn =
  "h-7 rounded-md border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-40 disabled:hover:bg-white dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:disabled:hover:bg-slate-900";
</script>

<template>
  <div class="flex items-center justify-end gap-1.5 text-xs text-slate-500 dark:text-slate-400">
    <div
      class="flex gap-1"
      role="group"
      aria-label="Zoom du graphique"
      title="Molette : zoom · Glisser : déplacer · Double-clic : réinitialiser"
    >
      <button type="button" :class="btn" aria-label="Dézoomer" :disabled="atFull" @click="emit('change', zoomed(zoom, 1.6))">−</button>
      <button type="button" :class="btn" aria-label="Zoomer" @click="emit('change', zoomed(zoom, 1 / 1.6))">+</button>
      <button v-if="!atFull" type="button" :class="btn" @click="emit('change', { ...FULL })">Tout afficher</button>
    </div>
  </div>
</template>
