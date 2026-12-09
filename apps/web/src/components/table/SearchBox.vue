<script setup lang="ts">
import { onBeforeUnmount, ref, useId, watch } from "vue";
import Icon from "../layout/Icon.vue";

defineProps<{ label: string; placeholder?: string }>();
const model = defineModel<string>({ required: true });
const id = useId();

const draft = ref(model.value);
let timer: ReturnType<typeof setTimeout> | undefined;

watch(model, (v) => {
  if (v !== draft.value) draft.value = v;
});

function commit(val: string) {
  clearTimeout(timer);
  if (val !== model.value) model.value = val;
}

function onInput() {
  clearTimeout(timer);
  timer = setTimeout(() => commit(draft.value), 200);
}

function clear() {
  draft.value = "";
  commit("");
}

onBeforeUnmount(() => clearTimeout(timer));
</script>

<template>
  <div class="relative w-full sm:w-64">
    <label :for="id" class="sr-only">{{ label }}</label>
    <span class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500"><Icon name="search" /></span>
    <input
      :id="id"
      v-model="draft"
      type="search"
      :placeholder="placeholder ?? label"
      autocomplete="off"
      spellcheck="false"
      class="input-surface h-8 w-full pl-8 pr-8 text-xs [&::-webkit-search-cancel-button]:hidden"
      @input="onInput"
      @keydown.enter="commit(draft)"
      @keydown.esc="clear"
    />
    <button
      v-if="draft"
      type="button"
      class="absolute right-1 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
      aria-label="Effacer la recherche"
      @click="clear"
    >
      <Icon name="close" />
    </button>
  </div>
</template>
