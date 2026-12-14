<script setup lang="ts">
import HelpLink from "./ui/HelpLink.vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { reactive, ref, watch } from "vue";
import { admin, api } from "../lib/api";
import type { AdminConnection } from "../types";
import AllowedIpsConfig from "./AllowedIpsConfig.vue";
import DynamicBaselineConfig from "./DynamicBaselineConfig.vue";
import HttpCodesConfig from "./HttpCodesConfig.vue";

const props = defineProps<{ connections: AdminConnection[] }>();
const qc = useQueryClient();

const selectedId = ref(props.connections[0]?.id ?? "");
watch(
  () => props.connections,
  (list) => {
    if (!list.length) selectedId.value = "";
    else if (!list.some((c) => c.id === selectedId.value)) selectedId.value = list[0]!.id;
  },
);

const q = useQuery({
  queryKey: ["thresholds", selectedId],
  queryFn: () => api.thresholds(selectedId.value),
  enabled: () => Boolean(selectedId.value),
});

// Édition en unités lisibles (%, ms).
const form = reactive({
  degradedPct: 2,
  downPct: 10,
  degradedP95Ms: 800,
  trafficDropPct: 20,
  sloPct: 99.9,
  errorCodes: ["5xx"] as string[],
  ignoredCodes: [] as number[],
  allowedIps: [] as string[],
  enableErrors: true,
  enableLatency: true,
  enableTrafficDrop: true,
  enableSilence: true,
  enableOperationErrors: true,
  confirmChecks: null as number | null,
  resolveChecks: null as number | null,
  runbookUrl: "",
  customMessage: "",
  dynamicBaseline: false,
  dynamicFactor: 3,
  dynamicMinP95Ms: 300,
});

const savedMsg = ref("");
const errorMsg = ref("");

watch(
  () => q.data.value,
  (t) => {
    if (!t) return;
    form.degradedPct = +(t.degradedErrorRate * 100).toFixed(2);
    form.downPct = +(t.downErrorRate * 100).toFixed(2);
    form.degradedP95Ms = t.degradedP95Ms;
    form.trafficDropPct = +(t.trafficDropRatio * 100).toFixed(1);
    form.sloPct = +(t.sloTarget * 100).toFixed(3);
    form.errorCodes = [...(t.errorCodes ?? ["5xx"])];
    form.ignoredCodes = [...(t.ignoredCodes ?? [])];
    form.allowedIps = [...(t.allowedIps ?? [])];
    form.enableErrors = t.enableErrors !== false;
    form.enableLatency = t.enableLatency !== false;
    form.enableTrafficDrop = t.enableTrafficDrop !== false;
    form.enableSilence = t.enableSilence !== false;
    form.enableOperationErrors = t.enableOperationErrors !== false;
    form.confirmChecks = t.confirmChecks ?? null;
    form.resolveChecks = t.resolveChecks ?? null;
    form.runbookUrl = t.runbookUrl ?? "";
    form.customMessage = t.customMessage ?? "";
    form.dynamicBaseline = t.dynamicBaseline === true;
    form.dynamicFactor = t.dynamicFactor ?? 3;
    form.dynamicMinP95Ms = t.dynamicMinP95Ms ?? 300;
  },
  { immediate: true },
);

const invalidate = () => {
  qc.invalidateQueries({ queryKey: ["thresholds", selectedId.value] });
  qc.invalidateQueries({ queryKey: ["admin-connections"] });
  qc.invalidateQueries({ queryKey: ["api-thresholds"] });
  qc.invalidateQueries({ queryKey: ["overview"] });
  qc.invalidateQueries({ queryKey: ["requests"] });
  qc.invalidateQueries({ queryKey: ["api-timeseries"] });
  qc.invalidateQueries({ queryKey: ["api-operations"] });
  qc.invalidateQueries({ queryKey: ["consumers"] });
};

const save = useMutation({
  mutationFn: () =>
    admin.updateThresholds(selectedId.value, {
      degradedErrorRate: form.degradedPct / 100,
      downErrorRate: form.downPct / 100,
      degradedP95Ms: Math.round(form.degradedP95Ms),
      trafficDropRatio: form.trafficDropPct / 100,
      sloTarget: form.sloPct / 100,
      errorCodes: form.errorCodes,
      ignoredCodes: form.ignoredCodes,
      allowedIps: form.allowedIps,
      enableErrors: form.enableErrors,
      enableLatency: form.enableLatency,
      enableTrafficDrop: form.enableTrafficDrop,
      enableSilence: form.enableSilence,
      enableOperationErrors: form.enableOperationErrors,
      confirmChecks: form.confirmChecks || null,
      resolveChecks: form.resolveChecks || null,
      runbookUrl: form.runbookUrl.trim() || null,
      customMessage: form.customMessage.trim() || null,
      dynamicBaseline: form.dynamicBaseline,
      dynamicFactor: Number(form.dynamicFactor) || 3,
      dynamicMinP95Ms: Math.round(Number(form.dynamicMinP95Ms) || 0),
    }),
  onSuccess: () => {
    errorMsg.value = "";
    savedMsg.value = "Seuils enregistrés et appliqués à la surveillance.";
    invalidate();
  },
  onError: (e) => {
    savedMsg.value = "";
    errorMsg.value = e.message;
  },
});

const reset = useMutation({
  mutationFn: () => admin.resetThresholds(selectedId.value),
  onSuccess: () => {
    errorMsg.value = "";
    savedMsg.value = "Seuils réinitialisés aux valeurs par défaut.";
    invalidate();
  },
  onError: (e) => {
    savedMsg.value = "";
    errorMsg.value = e.message;
  },
});

const field = "input-surface mt-1 w-full px-3 py-1.5 text-sm font-mono";
</script>

<template>
  <section class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
          Seuils de santé & Objectif SLO
          <HelpLink doc="administration" anchor="3-seuils--slo" label="seuils et SLO" />
        </h2>
        <p class="text-xs text-slate-500 dark:text-slate-400">
          Personnalise les règles qui déclenchent les états Dégradée / En panne et l'objectif de disponibilité affiché sur la Vue d'ensemble.
        </p>
      </div>
      <select v-if="connections.length" v-model="selectedId" aria-label="Connexion à configurer" class="input-surface h-9 px-3 text-sm font-medium">
        <option v-for="c in connections" :key="c.id" :value="c.id">{{ c.name }}</option>
      </select>
    </div>

    <p v-if="!connections.length" class="card-surface p-5 text-sm text-slate-500 dark:text-slate-400">
      Aucune connexion APIM configurée. Ajoutez-en une dans l'onglet Connexions.
    </p>

    <form v-else class="card-surface space-y-4 p-5" @submit.prevent="save.mutate()">
      <div class="flex items-center justify-between">
        <span class="text-xs font-medium text-slate-500 dark:text-slate-400">
          Configuration active :
          <strong class="text-slate-900 dark:text-white">{{ q.data.value?.custom ? "Personnalisée" : "Valeurs par défaut" }}</strong>
        </span>
      </div>

      <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
          5xx Dégradée (%)
          <input v-model.number="form.degradedPct" type="number" step="0.1" min="0.1" max="99" required :class="field" />
          <span class="mt-1 block text-[11px] font-normal text-slate-400">Défaut : 2 %</span>
        </label>

        <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
          5xx En panne (%)
          <input v-model.number="form.downPct" type="number" step="0.1" min="0.5" max="100" required :class="field" />
          <span class="mt-1 block text-[11px] font-normal text-slate-400">Défaut : 10 %</span>
        </label>

        <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
          Latence p95 (ms)
          <input v-model.number="form.degradedP95Ms" type="number" step="50" min="50" max="60000" required :class="field" />
          <span class="mt-1 block text-[11px] font-normal text-slate-400">Défaut : 800 ms</span>
        </label>

        <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
          Chute trafic (%)
          <input v-model.number="form.trafficDropPct" type="number" step="1" min="1" max="99" required :class="field" />
          <span class="mt-1 block text-[11px] font-normal text-slate-400">Si &lt; X % veille (déf. 20 %)</span>
        </label>

        <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
          Objectif SLO (%)
          <input v-model.number="form.sloPct" type="number" step="0.01" min="80" max="99.999" required :class="field" />
          <span class="mt-1 block text-[11px] font-normal text-slate-400">Défaut : 99,9 %</span>
        </label>
      </div>

      <HttpCodesConfig v-model:error-codes="form.errorCodes" v-model:ignored-codes="form.ignoredCodes" />

      <DynamicBaselineConfig
        v-model:enabled="form.dynamicBaseline"
        v-model:factor="form.dynamicFactor"
        v-model:min-p95-ms="form.dynamicMinP95Ms"
      />

      <AllowedIpsConfig v-model:allowed-ips="form.allowedIps" />

      <!-- Critères de santé activés, anti-bruit & contexte Runbook -->
      <div class="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/40">
        <div class="text-xs font-semibold text-slate-800 dark:text-slate-200">Critères actifs, anti-bruit &amp; contexte d'alerte</div>
        <div class="flex flex-wrap gap-x-5 gap-y-2 text-xs text-slate-700 dark:text-slate-300">
          <label class="flex items-center gap-1.5"><input v-model="form.enableErrors" type="checkbox" /> Taux d'erreurs HTTP</label>
          <label class="flex items-center gap-1.5"><input v-model="form.enableLatency" type="checkbox" /> Latence p95</label>
          <label class="flex items-center gap-1.5"><input v-model="form.enableTrafficDrop" type="checkbox" /> Chute de trafic vs veille</label>
          <label class="flex items-center gap-1.5"><input v-model="form.enableSilence" type="checkbox" /> Silence total (0 req.)</label>
          <label class="flex items-center gap-1.5"><input v-model="form.enableOperationErrors" type="checkbox" /> Route isolée en erreur</label>
        </div>

        <div class="grid gap-3 sm:grid-cols-4">
          <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Vérifs avant incident
            <input v-model.number="form.confirmChecks" type="number" min="1" max="20" placeholder="Défaut serveur" :class="field" />
          </label>
          <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Vérifs avant rétablissement
            <input v-model.number="form.resolveChecks" type="number" min="1" max="20" placeholder="Défaut serveur" :class="field" />
          </label>
          <label class="block text-xs font-medium text-slate-700 sm:col-span-2 dark:text-slate-300">
            Lien Runbook (procédure d'astreinte)
            <input v-model="form.runbookUrl" type="url" maxlength="512" placeholder="https://wiki.exemple.fr/runbooks/apim" class="input-surface mt-1 w-full px-3 py-1.5 text-xs" />
          </label>
        </div>

        <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
          Consigne / Message personnalisé injecté dans les alertes
          <input v-model="form.customMessage" maxlength="300" placeholder="Ex : Vérifier la santé SQL & contacter l'astreinte Core API." class="input-surface mt-1 w-full px-3 py-1.5 text-xs" />
        </label>
      </div>

      <p v-if="errorMsg" class="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/60 dark:text-red-300">{{ errorMsg }}</p>
      <p v-if="savedMsg" class="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">{{ savedMsg }}</p>

      <div class="flex flex-wrap gap-2">
        <button
          type="submit"
          :disabled="save.isPending.value"
          class="rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-sky-500 disabled:opacity-50"
        >
          {{ save.isPending.value ? "Enregistrement…" : "Enregistrer les seuils" }}
        </button>
        <button
          v-if="q.data.value?.custom"
          type="button"
          :disabled="reset.isPending.value"
          class="rounded-lg border border-slate-300 px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          @click="reset.mutate()"
        >
          Réinitialiser par défaut
        </button>
      </div>
    </form>
  </section>
</template>
