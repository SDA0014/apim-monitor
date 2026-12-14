<script setup lang="ts">
import { ref } from "vue";
import { appErrors, dismissError } from "../../lib/errors";

// Notifications des erreurs survenues hors du rendu d'une page (clic, observateur, promesse).
const copiedId = ref<number | null>(null);

async function copy(id: number, detail: string) {
  try {
    await navigator.clipboard.writeText(detail);
    copiedId.value = id;
  } catch {
    copiedId.value = null;
  }
}
</script>

<template>
  <div class="pointer-events-none fixed bottom-4 right-4 z-[70] flex w-full max-w-sm flex-col gap-2" aria-live="assertive">
    <div
      v-for="e in appErrors"
      :key="e.id"
      role="alert"
      class="pointer-events-auto rounded-xl border border-red-200 bg-white p-3 shadow-lg dark:border-red-900 dark:bg-slate-900"
    >
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <div class="text-xs font-semibold text-red-700 dark:text-red-400">Une action a échoué</div>
          <p class="mt-0.5 break-words font-mono text-[11px] text-slate-700 dark:text-slate-300">{{ e.message }}</p>
        </div>
        <button
          type="button"
          class="rounded p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          aria-label="Fermer la notification"
          @click="dismissError(e.id)"
        >
          ✕
        </button>
      </div>
      <button type="button" class="mt-2 text-[11px] font-medium text-sky-700 hover:underline dark:text-sky-400" @click="copy(e.id, e.detail)">
        {{ copiedId === e.id ? "Détail copié ✓" : "Copier le détail" }}
      </button>
    </div>
  </div>
</template>
