<script setup lang="ts">
import HelpLink from "./ui/HelpLink.vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { reactive, ref, watch } from "vue";
import { admin } from "../lib/api";
import { ROLE_META } from "../lib/auth";
import type { AdminConnection, SsoTestResult, UserDto, UserRole } from "../types";
import Icon from "./layout/Icon.vue";
import ViewToggle from "../components/table/ViewToggle.vue";
import { useViewMode } from "../composables/useViewMode";

const props = defineProps<{ connections: AdminConnection[] }>();
const qc = useQueryClient();

// --- 1. Configuration SSO Microsoft Entra ID ---
const ssoQ = useQuery({ queryKey: ["admin-sso"], queryFn: admin.sso });
const ssoForm = reactive({
  enabled: false,
  tenantId: "",
  clientId: "",
  clientSecret: "",
  clearClientSecret: false,
  redirectUri: "",
  adminGroup: "",
  authRequired: true,
  demoLoginEnabled: true,
});
const ssoOkMsg = ref("");
const ssoErrMsg = ref("");
const ssoTest = ref<SsoTestResult | null>(null);
const copiedRedirect = ref(false);

watch(
  () => ssoQ.data.value,
  (s) => {
    if (!s) return;
    ssoForm.enabled = s.enabled;
    ssoForm.tenantId = s.tenantId ?? "";
    ssoForm.clientId = s.clientId ?? "";
    ssoForm.clientSecret = "";
    ssoForm.clearClientSecret = false;
    ssoForm.redirectUri = s.customRedirectUri ?? "";
    ssoForm.adminGroup = s.adminGroup ?? "";
    ssoForm.authRequired = s.authRequired;
    ssoForm.demoLoginEnabled = s.demoLoginEnabled;
  },
  { immediate: true },
);

const saveSso = useMutation({
  mutationFn: () =>
    admin.updateSso({
      enabled: ssoForm.enabled,
      tenantId: ssoForm.tenantId.trim() || null,
      clientId: ssoForm.clientId.trim() || null,
      clientSecret: ssoForm.clientSecret.trim() || null,
      clearClientSecret: ssoForm.clearClientSecret,
      redirectUri: ssoForm.redirectUri.trim() || null,
      adminGroup: ssoForm.adminGroup.trim() || null,
      authRequired: ssoForm.authRequired,
      demoLoginEnabled: ssoForm.demoLoginEnabled,
    }),
  onSuccess: () => {
    ssoForm.clientSecret = "";
    ssoForm.clearClientSecret = false;
    ssoErrMsg.value = "";
    ssoOkMsg.value = "Configuration SSO enregistrée et appliquée immédiatement.";
    qc.invalidateQueries({ queryKey: ["admin-sso"] });
    qc.invalidateQueries({ queryKey: ["auth-me"] });
    qc.invalidateQueries({ queryKey: ["admin-status"] });
    qc.invalidateQueries({ queryKey: ["admin-users"] });
  },
  onError: (e) => {
    ssoOkMsg.value = "";
    ssoErrMsg.value = e.message;
  },
});

const testSso = useMutation({
  mutationFn: () => admin.testSso(ssoForm.tenantId.trim() || null),
  onSuccess: (res) => (ssoTest.value = res),
  onError: (e) => (ssoTest.value = { ok: false, message: e.message }),
});

async function copyRedirect() {
  const uri = ssoQ.data.value?.defaultRedirectUri;
  if (!uri) return;
  await navigator.clipboard?.writeText(uri).catch(() => {});
  copiedRedirect.value = true;
  setTimeout(() => (copiedRedirect.value = false), 1800);
}

// --- 2. Utilisateurs et Droits ---
const usersQ = useQuery({ queryKey: ["admin-users"], queryFn: admin.users });

const showForm = ref(false);
const editingId = ref<string | null>(null);
const errMsg = ref("");
const view = useViewMode("users");
const okMsg = ref("");

const form = reactive({
  email: "",
  displayName: "",
  role: "viewer" as UserRole,
  allowedConnections: [] as string[],
  active: true,
});

function startCreate() {
  editingId.value = null;
  form.email = "";
  form.displayName = "";
  form.role = "viewer";
  form.allowedConnections = [];
  form.active = true;
  errMsg.value = "";
  okMsg.value = "";
  showForm.value = true;
}

function startEdit(u: UserDto) {
  editingId.value = u.id;
  form.email = u.email;
  form.displayName = u.displayName;
  form.role = u.role;
  form.allowedConnections = [...u.allowedConnections];
  form.active = u.active;
  errMsg.value = "";
  okMsg.value = "";
  showForm.value = true;
}

function toggleConnection(cid: string) {
  const idx = form.allowedConnections.indexOf(cid);
  if (idx >= 0) form.allowedConnections.splice(idx, 1);
  else form.allowedConnections.push(cid);
}

const invalidate = () => {
  qc.invalidateQueries({ queryKey: ["admin-users"] });
  qc.invalidateQueries({ queryKey: ["auth-me"] });
};

const save = useMutation({
  mutationFn: () =>
    editingId.value
      ? admin.updateUser(editingId.value, {
          displayName: form.displayName.trim(),
          role: form.role,
          allowedConnections: form.allowedConnections,
          active: form.active,
        })
      : admin.createUser({
          email: form.email.trim(),
          displayName: form.displayName.trim(),
          role: form.role,
          allowedConnections: form.allowedConnections,
          active: form.active,
        }),
  onSuccess: () => {
    showForm.value = false;
    errMsg.value = "";
    okMsg.value = editingId.value ? "Utilisateur mis à jour." : "Utilisateur pré-enregistré.";
    invalidate();
  },
  onError: (e) => (errMsg.value = e.message),
});

const toggleActive = useMutation({
  mutationFn: (u: UserDto) => admin.updateUser(u.id, { active: !u.active }),
  onSuccess: invalidate,
  onError: (e) => (errMsg.value = e.message),
});

const revoke = useMutation({
  mutationFn: (id: string) => admin.revokeUserSessions(id),
  onSuccess: () => {
    okMsg.value = "Sessions de l'utilisateur révoquées.";
    errMsg.value = "";
  },
  onError: (e) => (errMsg.value = e.message),
});

const remove = useMutation({
  mutationFn: (id: string) => admin.removeUser(id),
  onSuccess: () => {
    okMsg.value = "Utilisateur supprimé.";
    errMsg.value = "";
    invalidate();
  },
  onError: (e) => (errMsg.value = e.message),
});

function confirmRemove(u: UserDto) {
  if (confirm(`Supprimer l'utilisateur « ${u.displayName} » (${u.email}) ?`)) remove.mutate(u.id);
}

const connName = (cid: string) => props.connections.find((c) => c.id === cid)?.name ?? cid;
const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }) : "Jamais");
</script>

<template>
  <section class="space-y-5">
    <!-- Bloc 1 : Configuration SSO Microsoft Entra ID (repliable) -->
    <details class="card-surface group">
      <summary class="flex cursor-pointer list-none flex-wrap items-center justify-between gap-3 px-5 py-4">
        <div class="flex flex-wrap items-center gap-2.5">
          <Icon name="chevron" class="h-4 w-4 text-slate-400 transition-transform group-open:rotate-90" />
          <h2 class="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
          Configuration SSO Microsoft Entra ID
          <HelpLink doc="administration" anchor="configuration-sso-microsoft-entra-id" label="configuration SSO" />
        </h2>
          <span
            class="rounded-full px-2 py-0.5 text-[11px] font-semibold"
            :class="
              ssoQ.data.value?.configured
                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300'
                : 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300'
            "
          >
            {{ ssoQ.data.value?.configured ? "Actif & Configuré" : "Non configuré (comptes démo actifs)" }}
          </span>
        </div>
        <span class="text-xs font-medium text-sky-700 group-open:hidden dark:text-sky-400">Configurer</span>
        <span class="hidden text-xs font-medium text-slate-400 group-open:inline">Masquer</span>
      </summary>

      <form class="space-y-4 border-t border-slate-100 p-5 pt-4 dark:border-slate-800" @submit.prevent="saveSso.mutate()">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <p class="text-xs text-slate-500 dark:text-slate-400">
            Renseigne les identifiants de ton App Registration Azure Entra ID (le secret client est chiffré en base SQLite).
          </p>

          <label class="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200">
            <input v-model="ssoForm.enabled" type="checkbox" class="rounded border-slate-300 text-sky-600" />
            <span>Activer le SSO Microsoft</span>
          </label>
        </div>

      <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
          Tenant ID (GUID de votre organisation)
          <input v-model="ssoForm.tenantId" type="text" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" class="input-surface mt-1 w-full px-3 py-1.5 font-mono text-xs" />
          <span
            v-if="['common', 'organizations', 'consumers'].includes(ssoForm.tenantId.trim().toLowerCase())"
            class="mt-1 block text-[11px] font-normal text-amber-700 dark:text-amber-400"
          >
            Les valeurs multi-tenants sont refusées par sécurité : saisis le GUID exact de ton tenant Entra ID.
          </span>
        </label>

        <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
          Application (Client) ID
          <input v-model="ssoForm.clientId" type="text" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" class="input-surface mt-1 w-full px-3 py-1.5 font-mono text-xs" />
        </label>

        <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
          Client Secret
          <input
            v-model="ssoForm.clientSecret"
            type="password"
            autocomplete="new-password"
            :placeholder="ssoQ.data.value?.hasClientSecret ? 'Secret enregistré (laisser vide pour conserver)' : 'Valeur du secret client'"
            class="input-surface mt-1 w-full px-3 py-1.5 font-mono text-xs"
          />
          <label v-if="ssoQ.data.value?.hasClientSecret" class="mt-1 inline-flex items-center gap-1.5 text-[11px] font-normal text-slate-500">
            <input v-model="ssoForm.clearClientSecret" type="checkbox" class="rounded border-slate-300 text-red-600" />
            <span>Effacer le secret enregistré</span>
          </label>
        </label>

        <div class="block text-xs font-medium text-slate-700 dark:text-slate-300 sm:col-span-2">
          <label class="block">
            URI de redirection OAuth2 (optionnel)
            <input
              v-model="ssoForm.redirectUri"
              type="url"
              :placeholder="ssoQ.data.value?.defaultRedirectUri ?? 'http://localhost:5173/api/auth/microsoft/callback'"
              class="input-surface mt-1 w-full px-3 py-1.5 font-mono text-xs"
            />
          </label>
          <div class="mt-1 flex flex-wrap items-center gap-2 text-[11px] font-normal text-slate-500 dark:text-slate-400">
            <span>Callback à déclarer dans Azure : <code class="font-mono">{{ ssoQ.data.value?.defaultRedirectUri }}</code></span>
            <button type="button" class="text-sky-600 hover:underline dark:text-sky-400" @click="copyRedirect">
              {{ copiedRedirect ? "Copié ✓" : "Copier" }}
            </button>
          </div>
        </div>

        <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
          Groupe / Rôle Admin Entra (optionnel)
          <input v-model="ssoForm.adminGroup" type="text" placeholder="GUID du groupe ou Admin" class="input-surface mt-1 w-full px-3 py-1.5 font-mono text-xs" />
        </label>
      </div>

      <div class="flex flex-wrap gap-5 border-t border-slate-100 pt-3 text-xs dark:border-slate-800">
        <label class="inline-flex cursor-pointer items-center gap-2 text-slate-700 dark:text-slate-300">
          <input v-model="ssoForm.authRequired" type="checkbox" class="rounded border-slate-300 text-sky-600" />
          <span>Exiger une connexion au démarrage (rediriger vers <code>/login</code>)</span>
        </label>

        <label class="inline-flex cursor-pointer items-center gap-2 text-slate-700 dark:text-slate-300">
          <input v-model="ssoForm.demoLoginEnabled" type="checkbox" class="rounded border-slate-300 text-sky-600" />
          <span>Autoriser les boutons de connexion démo (contourner le SSO)</span>
        </label>
      </div>

      <p v-if="ssoErrMsg" class="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950/60 dark:text-red-300">{{ ssoErrMsg }}</p>
      <p v-if="ssoOkMsg" class="rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">{{ ssoOkMsg }}</p>
      <p
        v-if="ssoTest"
        class="rounded-lg px-3 py-2 text-xs"
        :class="ssoTest.ok ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300' : 'bg-red-50 text-red-700 dark:bg-red-950/60 dark:text-red-300'"
      >
        {{ ssoTest.ok ? "✓" : "✗" }} {{ ssoTest.message }}
      </p>

      <div class="flex flex-wrap gap-2">
        <button
          type="submit"
          :disabled="saveSso.isPending.value"
          class="rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
        >
          {{ saveSso.isPending.value ? "Enregistrement…" : "Enregistrer la configuration SSO" }}
        </button>
        <button
          type="button"
          :disabled="testSso.isPending.value"
          class="rounded-lg border border-slate-300 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          @click="testSso.mutate()"
        >
          {{ testSso.isPending.value ? "Test…" : "Tester le Tenant Entra ID" }}
        </button>
      </div>
      </form>
    </details>

    <!-- Bloc 2 : Liste des utilisateurs & légende compacte des rôles -->
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h3 class="text-sm font-semibold text-slate-900 dark:text-white">Utilisateurs &amp; Périmètre d'accès</h3>
        <p class="text-xs text-slate-500 dark:text-slate-400">
          Association auto Entra ID · <strong class="font-medium text-slate-700 dark:text-slate-300">Admin</strong> (complet) · <strong class="font-medium text-slate-700 dark:text-slate-300">Opérateur</strong> (seuils &amp; règles) · <strong class="font-medium text-slate-700 dark:text-slate-300">Lecteur</strong> (consultation).
        </p>
      </div>
      <button
        type="button"
        class="rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500"
        @click="startCreate"
      >
        Ajouter / Pré-enregistrer un utilisateur
      </button>
    </div>

    <!-- Formulaire ajout / édition utilisateur -->
    <form v-if="showForm" class="card-surface space-y-4 p-5" @submit.prevent="save.mutate()">
      <div class="flex items-center justify-between">
        <h3 class="text-sm font-semibold text-slate-900 dark:text-white">
          {{ editingId ? "Modifier l'utilisateur" : "Nouvel utilisateur Microsoft Entra ID" }}
        </h3>
        <button type="button" class="text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200" @click="showForm = false">
          Annuler
        </button>
      </div>

      <div class="grid gap-4 sm:grid-cols-3">
        <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
          E-mail professionnel (Entra ID)
          <input
            v-model="form.email"
            :disabled="Boolean(editingId)"
            type="email"
            required
            placeholder="prenom.nom@entreprise.fr"
            class="input-surface mt-1 w-full px-3 py-1.5 text-sm disabled:opacity-60"
          />
        </label>

        <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
          Nom affiché
          <input
            v-model="form.displayName"
            type="text"
            required
            placeholder="Prénom Nom"
            class="input-surface mt-1 w-full px-3 py-1.5 text-sm"
          />
        </label>

        <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
          Rôle
          <select v-model="form.role" class="input-surface mt-1 w-full px-3 py-1.5 text-sm">
            <option value="viewer">Lecteur (consultation)</option>
            <option value="operator">Opérateur (seuils &amp; règles)</option>
            <option value="admin">Administrateur (complet)</option>
          </select>
        </label>
      </div>

      <div>
        <span class="block text-xs font-medium text-slate-700 dark:text-slate-300">
          Connexions autorisées <span class="font-normal text-slate-400">(aucune cochée = accès à toutes les connexions)</span>
        </span>
        <div class="mt-2 flex flex-wrap gap-2">
          <button
            v-for="c in connections"
            :key="c.id"
            type="button"
            class="rounded-md border px-2.5 py-1 text-xs font-medium transition-colors"
            :class="
              form.allowedConnections.includes(c.id)
                ? 'border-sky-400 bg-sky-50 text-sky-800 dark:border-sky-700 dark:bg-sky-950/60 dark:text-sky-300'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
            "
            @click="toggleConnection(c.id)"
          >
            {{ c.name }}
          </button>
        </div>
      </div>

      <label class="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
        <input v-model="form.active" type="checkbox" class="rounded border-slate-300 text-sky-600" />
        <span>Compte actif</span>
      </label>

      <div class="flex gap-2">
        <button
          type="submit"
          :disabled="save.isPending.value"
          class="rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
        >
          {{ save.isPending.value ? "Enregistrement…" : "Enregistrer" }}
        </button>
      </div>
    </form>

    <p v-if="errMsg" class="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950/60 dark:text-red-300">{{ errMsg }}</p>
    <p v-if="okMsg" class="rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">{{ okMsg }}</p>

    <!-- Table des utilisateurs -->
    <div class="flex justify-end"><ViewToggle v-model="view" /></div>
    <div v-if="view === 'table'" class="card-surface overflow-x-auto">
      <table class="min-w-full divide-y divide-slate-200 text-xs dark:divide-slate-800">
        <thead class="bg-slate-50/70 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:bg-slate-900/60 dark:text-slate-400">
          <tr>
            <th class="px-4 py-3">Utilisateur</th>
            <th class="px-4 py-3">Source</th>
            <th class="px-4 py-3">Rôle</th>
            <th class="px-4 py-3">Périmètre connexions</th>
            <th class="px-4 py-3">Dernière connexion</th>
            <th class="px-4 py-3">État</th>
            <th class="px-4 py-3 text-right">Actions</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-100 dark:divide-slate-800/70">
          <tr v-for="u in usersQ.data.value ?? []" :key="u.id" class="hover:bg-slate-50/50 dark:hover:bg-slate-900/40">
            <td class="px-4 py-3">
              <p class="font-semibold text-slate-900 dark:text-white">{{ u.displayName }}</p>
              <p class="font-mono text-[11px] text-slate-500 dark:text-slate-400">{{ u.email }}</p>
            </td>
            <td class="px-4 py-3 text-slate-600 dark:text-slate-300">
              {{ u.provider === "microsoft" ? "Microsoft Entra" : u.provider === "entra_header" ? "Easy Auth" : "Démo" }}
            </td>
            <td class="px-4 py-3">
              <span class="rounded-full px-2 py-0.5 text-[11px] font-semibold" :class="ROLE_META[u.role].badge">
                {{ ROLE_META[u.role].label }}
              </span>
            </td>
            <td class="px-4 py-3 text-slate-600 dark:text-slate-300">
              <span v-if="u.allowedConnections.length === 0" class="text-slate-400">Toutes</span>
              <span v-else>{{ u.allowedConnections.map(connName).join(", ") }}</span>
            </td>
            <td class="px-4 py-3 text-slate-500 dark:text-slate-400">{{ fmtDate(u.lastLoginAt) }}</td>
            <td class="px-4 py-3">
              <button
                type="button"
                class="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium"
                :class="
                  u.active
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300'
                    : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                "
                @click="toggleActive.mutate(u)"
              >
                <Icon v-if="u.active" name="check" class="h-3 w-3" />
                {{ u.active ? "Actif" : "Désactivé" }}
              </button>
            </td>
            <td class="px-4 py-3 text-right">
              <div class="inline-flex items-center gap-1">
                <button
                  type="button"
                  class="rounded-md px-2 py-1 font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
                  @click="startEdit(u)"
                >
                  Modifier
                </button>
                <button
                  type="button"
                  class="rounded-md px-2 py-1 font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
                  title="Révoquer toutes les sessions"
                  @click="revoke.mutate(u.id)"
                >
                  Révoquer
                </button>
                <button
                  type="button"
                  class="rounded-md px-2 py-1 font-medium text-red-600 transition-colors hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
                  @click="confirmRemove(u)"
                >
                  Supprimer
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- Vignettes -->
    <ul v-else class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="Utilisateurs">
      <li v-for="u in usersQ.data.value ?? []" :key="u.id" class="card-surface flex flex-col gap-2 p-4 text-xs">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <p class="font-semibold text-slate-900 dark:text-white">{{ u.displayName }}</p>
            <p class="break-all font-mono text-[11px] text-slate-500 dark:text-slate-400">{{ u.email }}</p>
          </div>
          <span class="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold" :class="ROLE_META[u.role].badge">{{ ROLE_META[u.role].label }}</span>
        </div>
        <dl class="grid grid-cols-2 gap-x-3 gap-y-2">
          <div><dt class="text-slate-500 dark:text-slate-400">Source</dt><dd class="mt-0.5">{{ u.provider === "microsoft" ? "Microsoft Entra" : u.provider === "entra_header" ? "Easy Auth" : "Démo" }}</dd></div>
          <div><dt class="text-slate-500 dark:text-slate-400">Dernière connexion</dt><dd class="mt-0.5">{{ fmtDate(u.lastLoginAt) }}</dd></div>
          <div class="col-span-2"><dt class="text-slate-500 dark:text-slate-400">Périmètre connexions</dt><dd class="mt-0.5"><span v-if="u.allowedConnections.length === 0" class="text-slate-400">Toutes</span><span v-else>{{ u.allowedConnections.map(connName).join(", ") }}</span></dd></div>
        </dl>
        <div class="mt-auto flex flex-wrap items-center gap-1 pt-1">
          <button
            type="button"
            class="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium"
            :class="u.active ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300' : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400'"
            @click="toggleActive.mutate(u)"
          >
            <Icon v-if="u.active" name="check" class="h-3 w-3" />
            {{ u.active ? "Actif" : "Désactivé" }}
          </button>
          <span class="flex-1" />
          <button type="button" class="rounded-md px-2 py-1 font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white" @click="startEdit(u)">Modifier</button>
          <button type="button" class="rounded-md px-2 py-1 font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white" title="Révoquer toutes les sessions" @click="revoke.mutate(u.id)">Révoquer</button>
          <button type="button" class="rounded-md px-2 py-1 font-medium text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40" @click="confirmRemove(u)">Supprimer</button>
        </div>
      </li>
    </ul>
  </section>
</template>
