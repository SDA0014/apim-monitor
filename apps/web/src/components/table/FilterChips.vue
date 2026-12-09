<script setup lang="ts" generic="T extends string">
defineProps<{ options: { value: T; label: string; count?: number }[]; label: string }>();
const model = defineModel<T>({ required: true });
</script>

<template>
  <div role="group" :aria-label="label" class="flex flex-wrap gap-1.5">
    <button
      v-for="o in options"
      :key="o.value"
      type="button"
      :aria-pressed="model === o.value"
      class="h-8 rounded-full border px-3 text-xs font-medium transition-colors"
      :class="
        model === o.value
          ? 'border-sky-600 bg-sky-600 text-white shadow-xs dark:border-sky-500 dark:bg-sky-500'
          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
      "
      @click="model = o.value"
    >
      {{ o.label
      }}<span v-if="o.count !== undefined" class="ml-1.5 tabular-nums" :class="model === o.value ? 'text-sky-100' : 'text-slate-400 dark:text-slate-500'">{{
        o.count
      }}</span>
    </button>
  </div>
</template>
