<script setup lang="ts">
import HelpLink from "./ui/HelpLink.vue";
// Seuils dynamiques : au lieu d'un seuil fixe, on compare la latence p95 et le taux d'erreur
// à la valeur habituelle de l'API (même heure la veille et il y a 7 jours).
const enabled = defineModel<boolean>("enabled", { required: true });
const factor = defineModel<number>("factor", { required: true });
const minP95Ms = defineModel<number>("minP95Ms", { required: true });
defineProps<{ disabled?: boolean }>();

const field = "input-surface mt-1 w-full px-2.5 py-1.5 text-xs";
</script>

<template>
  <div class="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/40">
    <label class="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300">
      <input v-model="enabled" :disabled="disabled" type="checkbox" class="mt-0.5" />
      <span>
        <span class="font-semibold text-slate-800 dark:text-slate-200">Seuils dynamiques</span>
        <HelpLink doc="administration" anchor="seuils-dynamiques" label="seuils dynamiques" />
        — comparer à la valeur habituelle de l'API (même heure la veille et il y a 7 jours) plutôt qu'à un seuil fixe.
        Idéal pour les API lentes ou bruyantes par nature.
      </span>
    </label>

    <div v-if="enabled" class="grid gap-3 sm:grid-cols-2">
      <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
        Dégradée au-delà de
        <div class="flex items-center gap-1.5">
          <input v-model.number="factor" :disabled="disabled" type="number" step="0.5" min="1.2" max="20" required :class="field" />
          <span class="mt-1 shrink-0 text-slate-500">× l'habitude</span>
        </div>
        <span class="mt-1 block text-[11px] font-normal text-slate-400">Latence p95 et taux d'erreur (défaut : 3 ×)</span>
      </label>
      <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
        Latence minimale pour alerter (ms)
        <input v-model.number="minP95Ms" :disabled="disabled" type="number" step="50" min="0" max="60000" required :class="field" />
        <span class="mt-1 block text-[11px] font-normal text-slate-400">Évite d'alerter pour 40 ms → 150 ms (défaut : 300 ms)</span>
      </label>
    </div>

    <ul v-if="enabled" class="list-disc space-y-0.5 pl-5 text-[11px] text-slate-500 dark:text-slate-400">
      <li>Exemple : une API habituellement à 10 s n'alerte qu'au-delà de {{ factor * 10 }} s ; une API à 100 ms alerte au-delà de {{ Math.max(minP95Ms, factor * 100) }} ms.</li>
      <li>Les seuils d'erreur ci-dessus restent un plancher, et le seuil « en panne » s'applique toujours.</li>
      <li>Sans historique suffisant (API nouvelle ou trop peu de trafic), les seuils fixes s'appliquent.</li>
    </ul>
  </div>
</template>
