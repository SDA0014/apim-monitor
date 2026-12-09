<script setup lang="ts">
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, reactive, ref } from "vue";
import { admin, api } from "../lib/api";
import { connectionId } from "../lib/connection";
import type { Channel, ChannelInput, ChannelKind } from "../types";

const qc = useQueryClient();
const list = useQuery({ queryKey: ["admin-channels"], queryFn: admin.channels, retry: false });
const knownQ = useQuery({
  queryKey: ["overview", connectionId, "7d"],
  queryFn: () => api.overview(connectionId.value, "7d"),
  retry: false,
});
const knownApis = computed(() =>
  (knownQ.data.value ?? [])
    .map((a) => a.apiId)
    .filter((id) => id !== "_unresolved")
    .sort(),
);

const invalidate = () => qc.invalidateQueries({ queryKey: ["admin-channels"] });

const editing = ref<Channel | "new" | null>(null);
const formError = ref("");
const form = reactive({
  name: "",
  kind: "teams" as ChannelKind,
  url: "",
  minSeverity: "degraded" as ChannelInput["minSeverity"],
  enabled: true,
  notifyChanges: false,
  apiFilter: [] as string[],
});
const results = ref<Record<string, { ok: boolean; message: string } | "running">>({});

function startEdit(c: Channel | "new") {
  editing.value = c;
  formError.value = "";
  form.name = c === "new" ? "" : c.name;
  form.kind = c === "new" ? "teams" : c.kind;
  form.url = "";
  form.minSeverity = c === "new" ? "degraded" : c.minSeverity;
  form.enabled = c === "new" ? true : c.enabled;
  form.notifyChanges = c === "new" ? false : c.notifyChanges;
  form.apiFilter = c === "new" ? [] : [...(c.apiFilter ?? [])];
}

const save = useMutation({
  mutationFn: () => {
    const input: ChannelInput = {
      name: form.name.trim(),
      kind: form.kind,
      minSeverity: form.minSeverity,
      enabled: form.enabled,
      notifyChanges: form.notifyChanges,
      apiFilter: form.apiFilter,
    };
    if (form.url.trim()) input.url = form.url.trim();
    return editing.value && editing.value !== "new" ? admin.updateChannel(editing.value.id, input) : admin.createChannel(input);
  },
  onSuccess: async (saved) => {
    editing.value = null;
    await invalidate();
    await test(saved.id);
  },
  onError: (e) => (formError.value = e.message),
});

const remove = useMutation({ mutationFn: (id: string) => admin.removeChannel(id), onSuccess: invalidate });
function confirmRemove(c: Channel) {
  if (confirm(`Supprimer le canal « ${c.name} » ?`)) remove.mutate(c.id);
}

async function test(id: string) {
  results.value[id] = "running";
  try {
    results.value[id] = await admin.testChannel(id);
  } catch (e) {
    results.value[id] = { ok: false, message: (e as Error).message };
  }
  invalidate();
}

function done(id: string) {
  const r = results.value[id];
  return r && r !== "running" ? r : undefined;
}

const KIND_LABEL: Record<ChannelKind, string> = {
  teams: "Microsoft Teams",
  slack: "Slack",
  webhook: "Webhook JSON",
};
const urlPlaceholder = computed(() => {
  if (editing.value !== "new") return "•••••••• (inchangée si vide)";
  if (form.kind === "slack") return "https://hooks.slack.com/services/…";
  if (form.kind === "webhook") return "https://api.exemple.com/webhooks/apim";
  return "https://…logic.azure.com/workflows/…";
});

const fmtDate = (iso: string) => new Date(iso).toLocaleString("fr-FR");
const field = "input-surface mt-1 w-full px-2.5 py-1.5 text-sm";
</script>

<template>
  <section>
    <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 class="text-base font-semibold text-slate-900 dark:text-white">Canaux de notification (Teams, Slack, Webhooks)</h2>
        <p class="text-xs text-slate-500 dark:text-slate-400">
          Alertes envoyées à l'ouverture d'un incident, à son aggravation et à son rétablissement, avec routage optionnel par API.
        </p>
      </div>
      <button v-if="!editing" class="rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500" @click="startEdit('new')">
        Ajouter un canal
      </button>
    </div>

    <form v-if="editing" class="card-surface mb-4 space-y-4 p-5" @submit.prevent="save.mutate()">
      <h3 class="font-semibold text-slate-900 dark:text-white">{{ editing === "new" ? "Nouveau canal de notification" : "Modifier le canal" }}</h3>
      <div class="grid gap-4 sm:grid-cols-3">
        <label class="block text-sm font-medium text-slate-700 dark:text-slate-300">
          Nom
          <input v-model="form.name" required maxlength="60" placeholder="Astreinte API" :class="field" />
        </label>
        <label class="block text-sm font-medium text-slate-700 dark:text-slate-300">
          Type de canal
          <select v-model="form.kind" :class="field">
            <option value="teams">Microsoft Teams (Workflows)</option>
            <option value="slack">Slack (Incoming Webhook)</option>
            <option value="webhook">Webhook générique (JSON POST)</option>
          </select>
        </label>
        <label class="block text-sm font-medium text-slate-700 dark:text-slate-300">
          Prévenir à partir de
          <select v-model="form.minSeverity" :class="field">
            <option value="degraded">Dégradée (tout incident)</option>
            <option value="down">En panne uniquement</option>
          </select>
        </label>
      </div>

      <label class="block text-sm font-medium text-slate-700 dark:text-slate-300">
        URL du webhook
        <input
          v-model="form.url"
          type="password"
          autocomplete="off"
          :required="editing === 'new'"
          :placeholder="urlPlaceholder"
          :class="[field, 'font-mono']"
        />
      </label>

      <p class="text-xs text-slate-500 dark:text-slate-400">
        <template v-if="form.kind === 'teams'">
          Dans Teams : canal → <strong>Workflows</strong> → « Publier dans un canal lorsqu'une demande de webhook est reçue ». Domaines Microsoft HTTPS uniquement.
        </template>
        <template v-else-if="form.kind === 'slack'">
          Slack Incoming Webhook HTTPS (`hooks.slack.com`). L'URL est chiffrée côté serveur et jamais ré-affichée.
        </template>
        <template v-else>
          Endpoint HTTPS public (les IP privées et hôtes locaux sont bloqués par protection anti-SSRF). Reçoit un JSON structuré.
        </template>
      </p>

      <fieldset v-if="knownApis.length">
        <legend class="text-sm font-medium text-slate-700 dark:text-slate-300">
          Routage par API <span class="text-xs font-normal text-slate-400">(aucune cochée = toutes les API)</span>
        </legend>
        <div class="mt-1.5 flex flex-wrap gap-2">
          <label v-for="id in knownApis" :key="id" class="flex items-center gap-1.5 rounded-md border border-slate-300 px-2 py-1 font-mono text-xs dark:border-slate-700">
            <input v-model="form.apiFilter" type="checkbox" :value="id" /> {{ id }}
          </label>
        </div>
      </fieldset>

      <label class="flex items-start gap-2 text-sm">
        <input v-model="form.notifyChanges" type="checkbox" class="mt-1" />
        <span>
          Prévenir aussi des <strong>changements</strong> (déploiements, configuration, échanges de slot, redémarrages, modifications d'API)
          <span class="block text-xs text-slate-500 dark:text-slate-400">Message d'information, sans alerte.</span>
        </span>
      </label>
      <label class="flex items-center gap-2 text-sm"><input v-model="form.enabled" type="checkbox" /> Canal actif</label>
      <p v-if="formError" class="rounded bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/60 dark:text-red-300">{{ formError }}</p>
      <div class="flex gap-2">
        <button type="submit" :disabled="save.isPending.value" class="rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50">
          {{ save.isPending.value ? "Enregistrement…" : "Enregistrer et envoyer un test" }}
        </button>
        <button type="button" class="rounded-lg border border-slate-300 px-3.5 py-1.5 text-xs font-medium dark:border-slate-700 dark:text-slate-300" @click="editing = null">Annuler</button>
      </div>
    </form>

    <p v-if="list.error.value" class="text-red-600">Erreur: {{ list.error.value.message }}</p>
    <p v-else-if="list.data.value && !list.data.value.length && !editing" class="card-surface p-4 text-sm text-slate-600 dark:text-slate-400">
      Aucun canal configuré : personne n'est prévenu automatiquement.
    </p>

    <ul class="space-y-3">
      <li v-for="c in list.data.value" :key="c.id" class="card-surface p-4">
        <div class="flex flex-wrap items-center gap-2.5">
          <strong>{{ c.name }}</strong>
          <span class="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
            {{ KIND_LABEL[c.kind] ?? c.kind }}
          </span>
          <span class="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            {{ c.minSeverity === "down" ? "En panne uniquement" : "Tout incident" }}
          </span>
          <span v-if="c.notifyChanges" class="rounded bg-sky-50 px-2 py-0.5 text-xs text-sky-700 dark:bg-sky-950 dark:text-sky-300">+ changements</span>
          <span v-for="aid in c.apiFilter" :key="aid" class="rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[11px] text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
            {{ aid }}
          </span>
          <span v-if="!c.enabled" class="rounded bg-slate-200 px-2 py-0.5 text-xs dark:bg-slate-700">Désactivé</span>
          <div class="ml-auto flex gap-2 text-xs">
            <button class="rounded-lg border border-slate-300 px-2.5 py-1 disabled:opacity-50 dark:border-slate-700" :disabled="results[c.id] === 'running'" @click="test(c.id)">
              {{ results[c.id] === "running" ? "Envoi…" : "Envoyer un test" }}
            </button>
            <button class="rounded-lg border border-slate-300 px-2.5 py-1 dark:border-slate-700" @click="startEdit(c)">Modifier</button>
            <button class="rounded-lg border border-red-300 px-2.5 py-1 text-red-700 dark:border-red-900 dark:text-red-400" @click="confirmRemove(c)">Supprimer</button>
          </div>
        </div>
        <p class="mt-1 font-mono text-xs text-slate-400">{{ c.host }}</p>
        <p v-if="done(c.id)" class="mt-1 text-sm" :class="done(c.id)!.ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'">
          {{ done(c.id)!.ok ? "✓" : "✗" }} {{ done(c.id)!.message }}
        </p>
        <p v-else-if="c.lastStatus" class="mt-1 text-xs" :class="c.lastStatus.ok ? 'text-slate-500 dark:text-slate-400' : 'text-red-700 dark:text-red-400'">
          Dernier envoi ({{ fmtDate(c.lastStatus.at) }}) : {{ c.lastStatus.ok ? "✓" : "✗" }} {{ c.lastStatus.message }}
        </p>
      </li>
    </ul>
  </section>
</template>
