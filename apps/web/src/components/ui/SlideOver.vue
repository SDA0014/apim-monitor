<script setup lang="ts">
import { onBeforeUnmount, watch } from "vue";
import Icon from "../layout/Icon.vue";

const open = defineModel<boolean>("open", { required: true });
defineProps<{ title: string; subtitle?: string }>();

function close() {
  open.value = false;
}

function onKey(e: KeyboardEvent) {
  if (e.key === "Escape" && open.value) {
    e.preventDefault();
    close();
  }
}

watch(
  open,
  (v) => {
    if (typeof window === "undefined") return;
    if (v) window.addEventListener("keydown", onKey);
    else window.removeEventListener("keydown", onKey);
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  if (typeof window !== "undefined") window.removeEventListener("keydown", onKey);
});
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="fixed inset-0 z-50 flex justify-end bg-slate-950/50 backdrop-blur-[2px]" @mousedown.self="close">
      <aside
        role="dialog"
        aria-modal="true"
        :aria-label="title"
        class="flex h-full w-full max-w-2xl flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900"
      >
        <header class="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4 dark:border-slate-800">
          <div class="min-w-0">
            <h2 class="truncate text-base font-semibold text-slate-900 dark:text-white">{{ title }}</h2>
            <p v-if="subtitle" class="mt-0.5 truncate font-mono text-xs text-slate-500 dark:text-slate-400">{{ subtitle }}</p>
          </div>
          <button
            type="button"
            class="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-slate-200 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
            aria-label="Fermer le panneau"
            @click="close"
          >
            <Icon name="close" />
          </button>
        </header>
        <div class="flex-1 overflow-y-auto px-6 py-5">
          <slot />
        </div>
      </aside>
    </div>
  </Teleport>
</template>
