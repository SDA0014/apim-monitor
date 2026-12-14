<script setup lang="ts">
import { RouterLink } from "vue-router";

// Petit lien « ? » vers la section d'aide correspondante (ex. doc="administration", anchor="6-canaux-de-notification").
defineProps<{ doc: string; anchor?: string; label?: string }>();
</script>

<template>
  <RouterLink
    :to="{ name: 'help', params: { docId: doc }, hash: anchor ? `#${anchor}` : '' }"
    class="inline-grid h-4 w-4 shrink-0 place-items-center rounded-full border border-slate-300 align-middle text-[10px] font-bold leading-none text-slate-500 transition-colors hover:border-sky-400 hover:text-sky-600 dark:border-slate-600 dark:text-slate-400 dark:hover:text-sky-400"
    :title="label ? `Aide : ${label}` : 'Aide'"
    :aria-label="label ? `Aide : ${label}` : 'Aide'"
    target="_self"
  >
    ?
  </RouterLink>
</template>
