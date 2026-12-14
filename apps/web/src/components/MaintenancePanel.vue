<script setup lang="ts">
import HelpLink from "./ui/HelpLink.vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, reactive, ref, watch } from "vue";
import { admin, api } from "../lib/api";
import type { AdminConnection } from "../types";
import Icon from "./layout/Icon.vue";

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

const listQ = useQuery({
  queryKey: ["admin-maintenances", selectedId],
  queryFn: () => admin.maintenances(selectedId.value),
  enabled: computed(() => Boolean(selectedId.value)),
});

const knownQ = useQuery({
  queryKey: ["overview", selectedId, "7d"],
  queryFn: () => api.overview(selectedId.value, "7d"),
  enabled: computed(() => Boolean(selectedId.value)),
  retry: false,
});
const knownApis = computed(() =>
  (knownQ.data.value ?? [])
    .map((a) => a.apiId)
    .filter((id) => id !== "_unresolved")
    .sort(),
);

const toLocalInput = (d: Date) => {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const now = new Date();
const form = reactive({
  apiId: "" as string,
  reason: "",
  startsAt: toLocalInput(now),
  endsAt: toLocalInput(new Date(now.getTime() + 60 * 60_000)),
});
const formError = ref("");

const invalidate = () => {
  qc.invalidateQueries({ queryKey: ["admin-maintenances", selectedId.value] });
  qc.invalidateQueries({ queryKey: ["maintenances", selectedId.value] });
  qc.invalidateQueries({ queryKey: ["status-page", selectedId.value] });
};

const create = useMutation({
  mutationFn: (payload: { apiId: string | null; reason: string; startsAt: string; endsAt: string }) =>
    admin.createMaintenance(selectedId.value, payload),
  onSuccess: () => {
    formError.value = "";
    form.reason = "";
    invalidate();
  },
  onError: (e) => (formError.value = e.message),
});

const remove = useMutation({
  mutationFn: (id: string) => admin.removeMaintenance(id),
  onSuccess: invalidate,
});

function submitForm() {
  formError.value = "";
  const s = new Date(form.startsAt);
  const e = new Date(form.endsAt);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e <= s) {
    formError.value = "La date de fin doit être postérieure au début.";
    return;
  }
  create.mutate({
    apiId: form.apiId || null,
    reason: form.reason.trim(),
    startsAt: s.toISOString(),
    endsAt: e.toISOString(),
  });
}

function quickSnooze(minutes: number) {
  const start = new Date();
  const end = new Date(start.getTime() + minutes * 60_000);
  create.mutate({
    apiId: form.apiId || null,
    reason: form.reason.trim() || `Mise en silence rapide (${minutes} min)`,
    startsAt: start.toISOString(),
    endsAt: end.toISOString(),
  });
}

const fmtDate = (iso: string) => new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
const field = "input-surface mt-1 w-full px-3 py-1.5 text-sm";
</script>

<template>
  <section class="space-y-5">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
          Fenêtres de maintenance & Mise en silence (Snooze)
          <HelpLink doc="administration" anchor="5-maintenances" label="maintenances" />
        </h2>
        <p class="text-xs text-slate-500 dark:text-slate-400">
          Suspend l'ouverture d'incidents et les notifications pendant une intervention planifiée, pour une API ou toute la connexion.
        </p>
      </div>
      <select v-if="connections.length" v-model="selectedId" aria-label="Connexion" class="input-surface h-8 px-2.5 text-xs font-medium">
        <option v-for="c in connections" :key="c.id" :value="c.id">{{ c.name }}</option>
      </select>
    </div>

    <p v-if="!connections.length" class="card-surface p-5 text-sm text-slate-500 dark:text-slate-400">
      Aucune connexion APIM configurée. Ajoutez-en une dans l'onglet Connexions.
    </p>

    <template v-else>

    <form class="card-surface space-y-4 p-5" @submit.prevent="submitForm">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="text-sm font-semibold text-slate-900 dark:text-white">Planifier ou mettre en silence</h3>
        <div class="flex flex-wrap gap-1.5 text-xs">
          <button
            type="button"
            :disabled="create.isPending.value"
            class="rounded-full border border-slate-300 bg-slate-50 px-3 py-1 font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            @click="quickSnooze(30)"
          >
            Silence 30 min
          </button>
          <button
            type="button"
            :disabled="create.isPending.value"
            class="rounded-full border border-slate-300 bg-slate-50 px-3 py-1 font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            @click="quickSnooze(120)"
          >
            Silence 2 h
          </button>
        </div>
      </div>

      <div class="grid gap-4 sm:grid-cols-2">
        <label class="block text-sm font-medium text-slate-700 dark:text-slate-300">
          Périmètre
          <select v-model="form.apiId" :class="field">
            <option value="">Toute la connexion</option>
            <option v-for="id in knownApis" :key="id" :value="id">{{ id }}</option>
          </select>
        </label>
        <label class="block text-sm font-medium text-slate-700 dark:text-slate-300">
          Motif
          <input v-model="form.reason" required maxlength="160" placeholder="MEP v2.4, maintenance base SQL…" :class="field" />
        </label>
      </div>

      <div class="grid gap-4 sm:grid-cols-2">
        <label class="block text-sm font-medium text-slate-700 dark:text-slate-300">
          Début
          <input v-model="form.startsAt" type="datetime-local" required :class="field" />
        </label>
        <label class="block text-sm font-medium text-slate-700 dark:text-slate-300">
          Fin
          <input v-model="form.endsAt" type="datetime-local" required :class="field" />
        </label>
      </div>

      <p v-if="formError" class="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/60 dark:text-red-300">{{ formError }}</p>

      <button
        type="submit"
        :disabled="create.isPending.value"
        class="rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
      >
        {{ create.isPending.value ? "Enregistrement…" : "Planifier la maintenance" }}
      </button>
    </form>

    <div v-if="listQ.isPending.value" class="text-sm text-slate-500">Chargement…</div>
    <p v-else-if="!listQ.data.value?.length" class="card-surface p-5 text-sm text-slate-500 dark:text-slate-400">
      Aucune fenêtre de maintenance active ou à venir sur cette connexion.
    </p>

    <ul v-else class="space-y-2.5">
      <li v-for="m in listQ.data.value" :key="m.id" class="card-surface flex flex-wrap items-center justify-between gap-3 p-4">
        <div class="space-y-0.5">
          <div class="flex flex-wrap items-center gap-2 text-sm">
            <span
              class="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold"
              :class="m.active ? 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300' : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'"
            >
              <Icon name="clock" class="h-3 w-3" />
              {{ m.active ? "Active" : "Planifiée" }}
            </span>
            <strong class="font-mono text-xs text-slate-900 dark:text-white">{{ m.apiId ?? "Toute la connexion" }}</strong>
            <span class="text-xs text-slate-600 dark:text-slate-300">{{ m.reason }}</span>
          </div>
          <p class="text-xs tabular-nums text-slate-500 dark:text-slate-400">
            Du {{ fmtDate(m.startsAt) }} au {{ fmtDate(m.endsAt) }}
          </p>
        </div>
        <button
          type="button"
          class="rounded-md border border-red-300 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950/40"
          @click="remove.mutate(m.id)"
        >
          Arrêter / Supprimer
        </button>
      </li>
    </ul>
    </template>
  </section>
</template>
