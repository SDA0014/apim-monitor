<script setup lang="ts">
import { RouterLink } from "vue-router";
import Icon from "../layout/Icon.vue";
</script>

<template>
  <div class="card-surface mx-auto max-w-lg p-8 text-center">
    <div class="mx-auto mb-3 grid h-11 w-11 place-items-center rounded-xl bg-sky-100 text-sky-600 dark:bg-sky-950/70 dark:text-sky-400">
      <Icon name="activity" class="h-5 w-5" />
    </div>
    <h2 class="text-base font-semibold text-slate-900 dark:text-white">Aucune connexion APIM configurée</h2>
    <p class="mt-1.5 text-sm text-slate-500 dark:text-slate-400">
      Ajoutez votre premier workspace Azure Log Analytics dans l'administration pour démarrer la supervision.
    </p>
    <RouterLink
      to="/admin"
      class="mt-5 inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-sky-500"
    >
      Configurer une connexion APIM
    </RouterLink>
  </div>
</template>
