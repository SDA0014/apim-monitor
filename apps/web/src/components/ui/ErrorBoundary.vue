<script setup lang="ts">
import { onErrorCaptured, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { errorDetail, errorMessage, isChunkLoadError, reloadForNewVersion } from "../../lib/errors";

// Cadre d'erreur : si un composant enfant plante (rendu, calcul, cycle de vie), on affiche
// un message à la place de la page au lieu de laisser un écran blanc. Le reste de l'app continue.
const error = ref<unknown>(null);
const detail = ref("");
const attempt = ref(0);
const copied = ref(false);
const route = useRoute();

onErrorCaptured((err, _instance, info) => {
  console.error(err);
  if (isChunkLoadError(err) && reloadForNewVersion(route.fullPath)) return false;
  error.value = err;
  detail.value = errorDetail(err, info);
  return false; // ne pas propager : l'erreur est prise en charge ici
});

function retry() {
  error.value = null;
  copied.value = false;
  attempt.value++; // remonte complètement le contenu
}

// Changer de page efface l'erreur précédente.
watch(
  () => route.fullPath,
  () => {
    if (error.value) retry();
  },
);

async function copy() {
  try {
    await navigator.clipboard.writeText(detail.value);
    copied.value = true;
  } catch {
    copied.value = false;
  }
}

const reload = () => location.reload();
</script>

<template>
  <div
    v-if="error"
    role="alert"
    class="rounded-xl border border-red-200 bg-red-50 p-5 dark:border-red-900 dark:bg-red-950/40"
  >
    <h2 class="text-base font-semibold text-red-800 dark:text-red-300">Cette page a rencontré une erreur</h2>
    <p class="mt-1 text-sm text-red-700 dark:text-red-300/90">
      Le reste de l'application fonctionne toujours. Vous pouvez réessayer, recharger la page ou changer d'onglet.
    </p>
    <p class="mt-3 break-words rounded-md bg-white/70 px-3 py-2 font-mono text-xs text-red-800 dark:bg-slate-950/60 dark:text-red-300">
      {{ errorMessage(error) }}
    </p>
    <div class="mt-4 flex flex-wrap gap-2 text-xs">
      <button type="button" class="rounded-lg bg-red-600 px-3 py-1.5 font-semibold text-white hover:bg-red-500" @click="retry">Réessayer</button>
      <button
        type="button"
        class="rounded-lg border border-red-300 px-3 py-1.5 font-medium text-red-800 hover:bg-red-100 dark:border-red-800 dark:text-red-300 dark:hover:bg-red-950"
        @click="reload"
      >
        Recharger la page
      </button>
      <button
        type="button"
        class="rounded-lg border border-red-300 px-3 py-1.5 font-medium text-red-800 hover:bg-red-100 dark:border-red-800 dark:text-red-300 dark:hover:bg-red-950"
        @click="copy"
      >
        {{ copied ? "Détail copié ✓" : "Copier le détail" }}
      </button>
    </div>
    <details class="mt-3">
      <summary class="cursor-pointer text-[11px] font-medium text-red-700 dark:text-red-400">Détail technique</summary>
      <pre class="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-slate-950 p-2.5 text-[11px] text-slate-200">{{ detail }}</pre>
    </details>
  </div>
  <div v-else :key="attempt" class="contents">
    <slot />
  </div>
</template>
