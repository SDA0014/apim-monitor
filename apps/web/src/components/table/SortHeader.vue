<script setup lang="ts">
defineProps<{ label: string; active: boolean; dir: "asc" | "desc"; right?: boolean }>();
defineEmits<{ sort: [] }>();
</script>

<template>
  <th scope="col" class="px-4 py-2.5 font-medium" :class="right ? 'text-right' : 'text-left'" :aria-sort="active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'">
    <button
      type="button"
      class="-mx-1 inline-flex items-center gap-1 whitespace-nowrap rounded px-1 py-0.5 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-white"
      :class="[right ? 'flex-row-reverse' : '', active ? 'text-slate-900 dark:text-white' : '']"
      @click="$emit('sort')"
    >
      {{ label }}
      <span aria-hidden="true" class="text-[10px]" :class="active ? 'text-sky-600 dark:text-sky-400' : 'text-slate-300 dark:text-slate-600'">
        {{ active ? (dir === "asc" ? "▲" : "▼") : "↕" }}
      </span>
    </button>
  </th>
</template>
