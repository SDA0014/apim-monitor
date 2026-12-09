<script setup lang="ts">
import { computed, reactive } from "vue";
import type { AdminConnection, ConnectionInput } from "../types";

const props = defineProps<{ connection?: AdminConnection; saving: boolean; error?: string }>();
const emit = defineEmits<{ save: [input: ConnectionInput]; cancel: [] }>();

const c = props.connection;
const form = reactive({
  name: c?.name ?? "",
  kind: c?.kind ?? ("loganalytics" as ConnectionInput["kind"]),
  enabled: c?.enabled ?? true,
  workspaceId: c?.workspaceId ?? "",
  activityWorkspaceId: c?.activityWorkspaceId ?? "",
  auth: c?.auth ?? ("service_principal" as ConnectionInput["auth"]),
  tenantId: c?.tenantId ?? "",
  clientId: c?.clientId ?? "",
  clientSecret: "", // jamais pré-rempli: l'API ne renvoie pas le secret
});

const isAzure = computed(() => form.kind === "loganalytics");
const isSp = computed(() => isAzure.value && form.auth === "service_principal");
const secretOptional = computed(() => Boolean(c?.hasSecret));

function submit() {
  const input: ConnectionInput = { name: form.name.trim(), kind: form.kind, enabled: form.enabled, auth: "host" };
  if (isAzure.value) {
    input.workspaceId = form.workspaceId.trim();
    if (form.activityWorkspaceId.trim()) input.activityWorkspaceId = form.activityWorkspaceId.trim();
    input.auth = form.auth;
    if (isSp.value) {
      input.tenantId = form.tenantId.trim();
      input.clientId = form.clientId.trim();
      // Vide à la modification = secret conservé côté serveur.
      if (form.clientSecret) input.clientSecret = form.clientSecret;
    }
  }
  emit("save", input);
}

const field = "input-surface mt-1 w-full px-2.5 py-1.5 text-sm font-mono";
const label = "block text-sm font-medium text-slate-700 dark:text-slate-300";
</script>

<template>
  <form class="card-surface space-y-4 p-5" @submit.prevent="submit">
    <h2 class="font-semibold text-slate-900 dark:text-white">{{ connection ? "Modifier la connexion" : "Nouvelle connexion" }}</h2>

    <div class="grid gap-4 sm:grid-cols-2">
      <label :class="label">
        Nom
        <input v-model="form.name" required maxlength="60" placeholder="Production" :class="field" />
      </label>
      <label :class="label">
        Type
        <select v-model="form.kind" :class="field">
          <option value="loganalytics">Azure Log Analytics (APIM)</option>
          <option value="mock">Démo (données fictives)</option>
        </select>
      </label>
    </div>

    <template v-if="isAzure">
      <label :class="label">
        Workspace ID Log Analytics
        <input v-model="form.workspaceId" required placeholder="00000000-0000-0000-0000-000000000000" :class="field" />
      </label>

      <label :class="label">
        Workspace du journal d'activité <span class="font-normal text-slate-500">(optionnel)</span>
        <input v-model="form.activityWorkspaceId" placeholder="Vide = le même workspace que ci-dessus" :class="field" />
        <span class="mt-1 block text-xs font-normal text-slate-500">À renseigner seulement si le journal d'activité Azure (déploiements, configuration…) arrive dans un autre workspace.</span>
      </label>

      <label :class="label">
        Authentification
        <select v-model="form.auth" :class="field">
          <option value="service_principal">Service principal (tenant, client, secret)</option>
          <option value="host">Identité de la machine (az login / identité managée)</option>
        </select>
      </label>

      <div v-if="isSp" class="grid gap-4 sm:grid-cols-2">
        <label :class="label">
          Tenant ID
          <input v-model="form.tenantId" required :class="field" />
        </label>
        <label :class="label">
          Client ID (application)
          <input v-model="form.clientId" required :class="field" />
        </label>
        <label :class="[label, 'sm:col-span-2']">
          Secret client
          <input
            v-model="form.clientSecret"
            type="password"
            autocomplete="new-password"
            :required="!secretOptional"
            :placeholder="secretOptional ? '•••••••• (inchangé si vide)' : ''"
            :class="field"
          />
        </label>
      </div>
      <p class="text-xs text-slate-500">
        L'identité doit avoir le rôle <strong>Log Analytics Reader</strong> sur le workspace. Le secret est chiffré
        côté serveur et n'est jamais renvoyé à l'interface.
      </p>
    </template>

    <label class="flex items-center gap-2 text-sm">
      <input v-model="form.enabled" type="checkbox" /> Connexion active (visible dans le sélecteur)
    </label>

    <p v-if="error" class="rounded bg-red-50 px-3 py-2 text-sm text-red-700">{{ error }}</p>

    <div class="flex gap-2">
      <button type="submit" :disabled="saving" class="rounded-lg bg-sky-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50">
        {{ saving ? "Enregistrement…" : "Enregistrer et tester" }}
      </button>
      <button type="button" class="rounded-lg border border-slate-300 px-3.5 py-1.5 text-sm dark:border-slate-700 dark:text-slate-300" @click="emit('cancel')">Annuler</button>
    </div>
  </form>
</template>
