<script setup lang="ts">
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, reactive, ref } from "vue";
import { admin, api } from "../lib/api";
import type { AdminConnection, FunctionApp, FunctionAppInput } from "../types";

const props = defineProps<{ connection: AdminConnection }>();
const qc = useQueryClient();

const apps = useQuery({ queryKey: ["function-apps", props.connection.id], queryFn: () => admin.functionApps(props.connection.id), retry: false });
// API connues de la connexion (vues dans les logs): proposées pour le rattachement.
const known = useQuery({
  queryKey: ["overview", props.connection.id, "7d"],
  queryFn: () => api.overview(props.connection.id, "7d"),
  enabled: computed(() => props.connection.enabled),
  retry: false,
});
const knownApis = computed(() => (known.data.value ?? []).map((a) => a.apiId).filter((id) => id !== "_unresolved").sort());

const isOpen = ref(true);
const editing = ref<FunctionApp | "new" | null>(null);
const formError = ref("");
const form = reactive({ name: "", resourceId: "", apiIds: [] as string[], custom: "" });
const results = ref<Record<string, { ok: boolean; message: string } | "running">>({});

// Les API déjà rattachées mais absentes des logs récents restent cochables.
const choices = computed(() => [...new Set([...knownApis.value, ...form.apiIds])].sort());

function startEdit(a: FunctionApp | "new") {
  isOpen.value = true;
  editing.value = a;
  formError.value = "";
  form.name = a === "new" ? "" : a.name;
  form.resourceId = a === "new" ? "" : a.resourceId;
  form.apiIds = a === "new" ? [] : [...a.apiIds];
  form.custom = "";
}
function addCustom() {
  const v = form.custom.trim();
  if (v && !form.apiIds.includes(v)) form.apiIds.push(v);
  form.custom = "";
}

const invalidate = () => qc.invalidateQueries({ queryKey: ["function-apps", props.connection.id] });
// Les changements sont rattachés aux API d'après cette configuration: on rafraîchit aussi leurs vues.
const invalidateChanges = () => qc.invalidateQueries({ queryKey: ["changes"] });

async function test(id: string) {
  results.value[id] = "running";
  try {
    results.value[id] = await admin.testFunctionApp(id);
  } catch (e) {
    results.value[id] = { ok: false, message: (e as Error).message };
  }
  invalidate();
}

const save = useMutation({
  mutationFn: () => {
    addCustom();
    const input: FunctionAppInput = { name: form.name.trim(), resourceId: form.resourceId.trim(), apiIds: form.apiIds };
    return editing.value && editing.value !== "new" ? admin.updateFunctionApp(editing.value.id, input) : admin.createFunctionApp(props.connection.id, input);
  },
  onSuccess: async (saved) => {
    editing.value = null;
    await invalidate();
    invalidateChanges();
    await test(saved.id);
  },
  onError: (e) => (formError.value = e.message),
});

const remove = useMutation({
  mutationFn: (id: string) => admin.removeFunctionApp(id),
  onSuccess: () => (invalidate(), invalidateChanges()),
});
function confirmRemove(a: FunctionApp) {
  if (confirm(`Retirer la Function App « ${a.name} » de cette connexion ?`)) remove.mutate(a.id);
}

function done(id: string) {
  const r = results.value[id];
  return r && r !== "running" ? r : undefined;
}
const aiName = (rid: string) => rid.split("/").pop() ?? rid;
const field = "input-surface mt-1 w-full px-2.5 py-1.5 text-sm";
</script>

<template>
  <details
    class="mt-3 border-t border-slate-100 pt-3 dark:border-slate-800"
    :open="isOpen"
    @toggle="isOpen = ($event.target as HTMLDetailsElement).open"
  >
    <summary class="flex cursor-pointer select-none flex-wrap items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
      <span class="font-semibold">Function Apps</span>
      <span class="rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">{{ apps.data.value?.length ?? 0 }}</span>
      <span class="font-normal text-slate-400 dark:text-slate-500">télémétrie backend et rattachement des changements aux API</span>
      <button
        v-if="!editing"
        type="button"
        class="ml-auto rounded-md px-2 py-1 text-xs font-semibold text-sky-700 transition-colors hover:bg-sky-50 dark:text-sky-400 dark:hover:bg-sky-950/50"
        @click.stop.prevent="startEdit('new')"
      >
        + Ajouter une Function App
      </button>
    </summary>

    <div class="mt-2.5 space-y-2.5 pl-1">
      <p v-if="apps.error.value" class="text-sm text-red-600">Erreur: {{ apps.error.value.message }}</p>

      <ul v-if="apps.data.value?.length" class="divide-y divide-slate-100 dark:divide-slate-800/80">
        <li v-for="a in apps.data.value" :key="a.id" class="py-2.5 first:pt-1 last:pb-0">
          <div class="flex flex-wrap items-center gap-2">
            <strong class="font-mono text-xs font-semibold text-slate-900 dark:text-white">{{ a.name }}</strong>
            <span class="font-mono text-[11px] text-slate-400" :title="a.resourceId">App Insights : {{ aiName(a.resourceId) }}</span>
            <span class="text-xs text-slate-400">·</span>
            <span class="flex flex-wrap items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
              <span v-for="id in a.apiIds" :key="id" class="rounded bg-sky-50 px-1.5 py-0.5 font-mono text-[11px] text-sky-700 dark:bg-sky-950/70 dark:text-sky-300">{{ id }}</span>
              <span v-if="!a.apiIds.length" class="italic">aucune API rattachée</span>
            </span>
            <div class="ml-auto flex gap-1 text-xs">
              <button
                class="rounded-md px-2 py-1 font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
                :disabled="results[a.id] === 'running'"
                @click="test(a.id)"
              >
                {{ results[a.id] === "running" ? "Test…" : "Tester" }}
              </button>
              <button
                class="rounded-md px-2 py-1 font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
                @click="startEdit(a)"
              >
                Modifier
              </button>
              <button
                class="rounded-md px-2 py-1 font-medium text-red-600 transition-colors hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
                @click="confirmRemove(a)"
              >
                Retirer
              </button>
            </div>
          </div>
          <p v-if="done(a.id)" class="mt-1 text-xs" :class="done(a.id)!.ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'">
            {{ done(a.id)!.ok ? "✓" : "✗" }} {{ done(a.id)!.message }}
          </p>
          <p v-else-if="a.lastTest" class="mt-1 text-[11px]" :class="a.lastTest.ok ? 'text-slate-400 dark:text-slate-500' : 'text-red-600 dark:text-red-400'">
            Dernier test ({{ new Date(a.lastTest.at).toLocaleString("fr-FR") }}) : {{ a.lastTest.ok ? "✓" : "✗" }} {{ a.lastTest.message }}
          </p>
        </li>
      </ul>
      <p v-else-if="!editing" class="text-xs text-slate-500 dark:text-slate-400">
        Aucune Function App rattachée. Ajoutez-en une pour corréler les exceptions backend et les déploiements aux API.
      </p>

      <form v-if="editing" class="space-y-3 rounded-lg border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50" @submit.prevent="save.mutate()">
        <h3 class="text-sm font-medium">{{ editing === "new" ? "Nouvelle Function App" : "Modifier la Function App" }}</h3>
        <label class="block text-sm font-medium text-slate-700 dark:text-slate-300">
          Nom de la Function App
          <input v-model="form.name" required maxlength="60" placeholder="func-orders-prd" :class="[field, 'font-mono']" />
          <span class="mt-1 block text-xs font-normal text-slate-500 dark:text-slate-400">Tel qu'il apparaît dans Azure : sert à rattacher les déploiements du journal d'activité.</span>
        </label>
        <label class="block text-sm font-medium text-slate-700 dark:text-slate-300">
          Identifiant de ressource Application Insights
          <input
            v-model="form.resourceId"
            required
            placeholder="/subscriptions/…/resourceGroups/…/providers/microsoft.insights/components/…"
            :class="[field, 'font-mono text-xs']"
          />
          <span class="mt-1 block text-xs font-normal text-slate-500 dark:text-slate-400">
            Portail Azure → ressource Application Insights → <strong>Propriétés</strong> → « ID de ressource ». Le service principal doit y avoir le rôle
            <strong>Monitoring Reader</strong>.
          </span>
        </label>

        <fieldset>
          <legend class="text-sm font-medium text-slate-700 dark:text-slate-300">API servies par cette Function App</legend>
          <div class="mt-1.5 flex flex-wrap gap-2">
            <label v-for="id in choices" :key="id" class="flex items-center gap-1.5 rounded-md border border-slate-300 px-2 py-1 font-mono text-xs dark:border-slate-700">
              <input v-model="form.apiIds" type="checkbox" :value="id" /> {{ id }}
            </label>
            <span v-if="!choices.length" class="text-xs italic text-slate-500">Aucune API détectée dans les logs : saisis son identifiant ci-dessous.</span>
          </div>
          <div class="mt-2 flex gap-2">
            <input v-model="form.custom" placeholder="Autre API (ApiId)" aria-label="Ajouter un identifiant d'API" :class="[field, 'mt-0 max-w-xs font-mono text-xs']" @keydown.enter.prevent="addCustom" />
            <button type="button" class="rounded-md border border-slate-300 px-2.5 text-xs dark:border-slate-700" @click="addCustom">Ajouter</button>
          </div>
        </fieldset>

        <p v-if="formError" class="rounded bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/60 dark:text-red-300">{{ formError }}</p>
        <div class="flex gap-2">
          <button type="submit" :disabled="save.isPending.value" class="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50">
            {{ save.isPending.value ? "Enregistrement…" : "Enregistrer et tester" }}
          </button>
          <button type="button" class="rounded-lg border border-slate-300 px-3 py-1.5 text-xs dark:border-slate-700" @click="editing = null">Annuler</button>
        </div>
      </form>
    </div>
  </details>
</template>
