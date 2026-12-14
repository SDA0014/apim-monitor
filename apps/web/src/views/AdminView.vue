<script setup lang="ts">
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, ref } from "vue";
import AuditPanel from "../components/AuditPanel.vue";
import ChannelsPanel from "../components/ChannelsPanel.vue";
import ConfigTransferPanel from "../components/ConfigTransferPanel.vue";
import ConnectionForm from "../components/ConnectionForm.vue";
import FunctionAppsPanel from "../components/FunctionAppsPanel.vue";
import MaintenancePanel from "../components/MaintenancePanel.vue";
import RulesPanel from "../components/RulesPanel.vue";
import ThresholdsPanel from "../components/ThresholdsPanel.vue";
import UsersPanel from "../components/UsersPanel.vue";
import { useRouteQuery } from "../composables/useRouteQuery";
import { admin, adminToken, ApiError } from "../lib/api";
import { ROLE_META } from "../lib/auth";
import type { AdminConnection, ConnectionInput, Permission, TestResult } from "../types";

const qc = useQueryClient();
const status = useQuery({ queryKey: ["admin-status"], queryFn: admin.status });
const tab = useRouteQuery<"connections" | "channels" | "thresholds" | "rules" | "maintenance" | "users" | "audit" | "config">("tab", "connections", [
  "connections",
  "channels",
  "thresholds",
  "rules",
  "maintenance",
  "users",
  "audit",
  "config",
]);

const tokenInput = ref("");
const hasToken = ref(Boolean(adminToken.get()));

const hasPerm = (p: Permission) => {
  const s = status.data.value;
  if (!s) return false;
  if (s.permissions) return s.permissions.includes(p);
  return s.role === "admin";
};
const canManageConnections = computed(() => hasPerm("connections:write"));
const canManageChannels = computed(() => hasPerm("channels:write"));
const canManageUsers = computed(() => hasPerm("users:manage"));

const isViewerBlocked = computed(() => {
  const s = status.data.value;
  if (!s) return false;
  return !hasPerm("alerts:write") && (s.authMode === "entra" || s.authMode === "microsoft" || s.authMode === "demo");
});
const needsAuthLogin = computed(() => {
  const s = status.data.value;
  return Boolean(s?.authRequired && s.authMode === "microsoft" && !s.user);
});

const list = useQuery({
  queryKey: ["admin-connections", hasToken, computed(() => status.data.value?.user ?? null), computed(() => status.data.value?.role ?? null)],
  queryFn: admin.list,
  enabled: computed(() => status.data.value?.disabled === false && !isViewerBlocked.value && !needsAuthLogin.value),
  retry: false,
});
const unauthorized = computed(() => list.error.value instanceof ApiError && list.error.value.status === 401);

const visibleTabs = computed(() => {
  const items: {
    id: "connections" | "rules" | "maintenance" | "channels" | "thresholds" | "users" | "audit" | "config";
    label: string;
    group: string;
  }[] = [];
  // Regroupés par finalité : surveillance, notifications, accès & gouvernance.
  if (canManageConnections.value) {
    items.push({ id: "connections", label: `Connexions (${list.data.value?.length ?? 0})`, group: "Surveillance" });
  }
  items.push({ id: "rules", label: "Règles", group: "Surveillance" });
  items.push({ id: "thresholds", label: "Seuils & SLO", group: "Surveillance" });
  items.push({ id: "maintenance", label: "Maintenance", group: "Surveillance" });
  if (canManageChannels.value) {
    items.push({ id: "channels", label: "Canaux", group: "Notifications" });
  }
  if (canManageUsers.value) {
    items.push({ id: "users", label: "Utilisateurs", group: "Accès & gouvernance" });
    items.push({ id: "audit", label: "Audit", group: "Accès & gouvernance" });
    items.push({ id: "config", label: "Export / import", group: "Accès & gouvernance" });
  }
  return items;
});

const activeTab = computed(() =>
  visibleTabs.value.some((t) => t.id === tab.value) ? tab.value : (visibleTabs.value[0]?.id ?? "rules"),
);

function login() {
  adminToken.set(tokenInput.value.trim());
  tokenInput.value = "";
  hasToken.value = true;
  list.refetch();
}
function logout() {
  adminToken.clear();
  hasToken.value = false;
}

const editing = ref<AdminConnection | "new" | null>(null);
const formError = ref("");
const tests = ref<Record<string, TestResult | "running">>({});

function invalidate() {
  qc.invalidateQueries({ queryKey: ["admin-connections"] });
  qc.invalidateQueries({ queryKey: ["connections"] });
  qc.invalidateQueries({ queryKey: ["thresholds"] });
  qc.invalidateQueries({ queryKey: ["api-thresholds"] });
  qc.invalidateQueries({ queryKey: ["overview"] });
  qc.invalidateQueries({ queryKey: ["requests"] });
  qc.invalidateQueries({ queryKey: ["api-timeseries"] });
  qc.invalidateQueries({ queryKey: ["api-operations"] });
  qc.invalidateQueries({ queryKey: ["consumers"] });
}

async function runTest(id: string) {
  tests.value[id] = "running";
  try {
    tests.value[id] = await admin.test(id);
  } catch (e) {
    tests.value[id] = { ok: false, message: (e as Error).message, history: null };
  }
  invalidate();
}

const save = useMutation({
  mutationFn: (input: ConnectionInput) =>
    editing.value && editing.value !== "new" ? admin.update(editing.value.id, input) : admin.create(input),
  onSuccess: async (saved) => {
    editing.value = null;
    formError.value = "";
    invalidate();
    await runTest(saved.id);
  },
  onError: (e) => (formError.value = e.message),
});

const remove = useMutation({
  mutationFn: (id: string) => admin.remove(id),
  onSuccess: invalidate,
});
function confirmRemove(c: AdminConnection) {
  if (confirm(`Supprimer la connexion « ${c.name} » ? Le secret enregistré sera effacé.`)) remove.mutate(c.id);
}

const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleString("fr-FR") : "—");
function historyDays(r: TestResult): string {
  if (!r.history?.firstAt || !r.history.lastAt) return "";
  const days = (Date.parse(r.history.lastAt) - Date.parse(r.history.firstAt)) / 86_400_000;
  return `${days.toFixed(1).replace(".", ",")} jours d'historique disponible`;
}
</script>

<template>
  <div class="mb-5 flex flex-wrap items-center justify-between gap-3">
    <div>
      <div class="flex flex-wrap items-center gap-2">
        <h1 class="text-xl font-semibold tracking-tight text-slate-900 dark:text-white">Administration</h1>
        <span
          v-if="status.data.value && (status.data.value.authMode === 'token' || status.data.value.authMode === 'open' || (status.data.value.authRequired && !status.data.value.user))"
          class="rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
        >
          {{
            status.data.value.authMode === "token"
              ? "Jeton admin"
              : status.data.value.authMode === "open"
                ? "Accès ouvert (dev)"
                : "Authentification SSO requise"
          }}
        </span>
      </div>
      <p class="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
        Connexions Azure Log Analytics, Function Apps, règles, maintenance, canaux d'alerte, seuils SLO et utilisateurs.
      </p>
    </div>
    <div class="flex items-center gap-3">
      <button v-if="hasToken" type="button" class="text-xs font-medium text-slate-500 hover:underline dark:text-slate-400" @click="logout">
        Verrouiller
      </button>
      <button
        v-if="list.data.value && canManageConnections && activeTab === 'connections' && !editing"
        type="button"
        class="rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-sky-500"
        @click="((editing = 'new'), (formError = ''))"
      >
        Ajouter une connexion
      </button>
    </div>
  </div>

  <p v-if="status.isPending.value" class="text-sm text-slate-500">Chargement…</p>
  <p v-else-if="status.data.value?.disabled" class="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-300">
    L'administration est désactivée : définir <code>ADMIN_TOKEN</code> ou configurer le SSO Microsoft Entra ID sur le serveur.
  </p>

  <div v-else-if="needsAuthLogin" class="card-surface max-w-lg space-y-3 p-5 text-sm">
    <p class="font-semibold text-slate-900 dark:text-white">Connexion requise</p>
    <p class="text-slate-600 dark:text-slate-400">
      Authentifie-toi avec ton compte Microsoft Entra ID pour accéder aux paramètres d'administration.
    </p>
    <RouterLink
      to="/login?redirect=/admin"
      class="inline-block rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500"
    >
      Se connecter
    </RouterLink>
  </div>

  <div v-else-if="isViewerBlocked" class="card-surface max-w-lg space-y-2 p-5 text-sm">
    <p class="font-semibold text-slate-900 dark:text-white">Accès en lecture seule (rôle Lecteur)</p>
    <p class="text-slate-600 dark:text-slate-400">
      Tu es connecté en tant que <code>{{ status.data.value?.user }}</code>, mais la modification des paramètres est réservée aux Opérateurs et Administrateurs.
    </p>
  </div>

  <form v-else-if="unauthorized || (status.data.value?.authRequired && status.data.value?.authMode === 'token' && !hasToken)" class="card-surface max-w-md space-y-3 p-5" @submit.prevent="login">
    <p class="text-sm text-slate-600 dark:text-slate-300">Saisis le jeton d'administration (<code>ADMIN_TOKEN</code> du serveur).</p>
    <p v-if="unauthorized && hasToken" class="text-sm text-red-600 dark:text-red-400">Jeton refusé.</p>
    <input v-model="tokenInput" type="password" autocomplete="off" required class="input-surface w-full px-3 py-2 text-sm" />
    <button class="rounded-lg bg-sky-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-sky-500">Déverrouiller</button>
  </form>

  <p v-else-if="list.error.value" class="text-red-600">Erreur: {{ list.error.value.message }}</p>

  <template v-else-if="list.data.value">
    <div class="scroll-hint-sm mb-5 flex flex-nowrap items-end gap-x-1 border-b md:flex-wrap md:gap-y-2 border-slate-200 dark:border-slate-800" role="tablist">
      <template v-for="(t, i) in visibleTabs" :key="t.id">
        <span
          v-if="i > 0 && visibleTabs[i - 1]!.group !== t.group"
          class="mx-2 mb-2.5 h-4 w-px shrink-0 bg-slate-200 dark:bg-slate-700"
          aria-hidden="true"
        />
        <div class="flex shrink-0 flex-col">
          <span
            v-if="i === 0 || visibleTabs[i - 1]!.group !== t.group"
            class="px-3.5 text-[10px] font-semibold uppercase tracking-wider whitespace-nowrap text-slate-400 dark:text-slate-500"
          >
            {{ t.group }}
          </span>
          <span v-else class="h-[15px]" aria-hidden="true" />
          <button
            role="tab"
            type="button"
            :aria-selected="activeTab === t.id"
            class="-mb-px whitespace-nowrap border-b-2 px-3.5 py-2 text-left text-xs font-semibold transition-colors"
            :class="
              activeTab === t.id
                ? 'border-sky-600 text-sky-700 dark:border-sky-400 dark:text-sky-300'
                : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            "
            @click="tab = t.id"
          >
            {{ t.label }}
          </button>
        </div>
      </template>
    </div>

    <template v-if="activeTab === 'connections' && canManageConnections">
      <ConnectionForm
        v-if="editing"
        :key="editing === 'new' ? 'new' : editing.id"
        class="mb-6"
        :connection="editing === 'new' ? undefined : editing"
        :saving="save.isPending.value"
        :error="formError"
        @save="save.mutate($event)"
        @cancel="editing = null"
      />

      <div v-if="!list.data.value.length && !editing" class="card-surface p-8 text-center">
        <p class="text-sm font-medium text-slate-900 dark:text-white">Aucune connexion APIM configurée</p>
        <p class="mt-1 text-xs text-slate-500 dark:text-slate-400">
          Ajoutez votre premier workspace Azure Log Analytics pour démarrer la supervision des API.
        </p>
        <button
          type="button"
          class="mt-4 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-sky-500"
          @click="((editing = 'new'), (formError = ''))"
        >
          Ajouter une connexion
        </button>
      </div>

      <ul v-else class="space-y-4">
        <li v-for="c in list.data.value" :key="c.id" class="card-surface p-5">
          <div class="flex flex-wrap items-center gap-3">
            <strong class="text-slate-900 dark:text-white">{{ c.name }}</strong>
            <span class="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              {{ c.kind === "mock" ? "Démo" : "Log Analytics" }}
            </span>
            <span
              v-if="c.allowedIps?.length"
              class="rounded bg-sky-100 px-2 py-0.5 text-xs font-medium text-sky-800 dark:bg-sky-950/60 dark:text-sky-300"
              :title="c.allowedIps.join(', ')"
            >
              IP filtrées ({{ c.allowedIps.length }})
            </span>
            <span v-if="!c.enabled" class="rounded bg-slate-200 px-2 py-0.5 text-xs dark:bg-slate-700 dark:text-slate-200">Désactivée</span>
            <div class="ml-auto flex gap-1 text-xs">
              <button
                type="button"
                class="rounded-md px-2.5 py-1.5 font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
                :disabled="tests[c.id] === 'running'"
                @click="runTest(c.id)"
              >
                {{ tests[c.id] === "running" ? "Test…" : "Tester" }}
              </button>
              <template v-if="!c.builtin">
                <button
                  type="button"
                  class="rounded-md px-2.5 py-1.5 font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
                  @click="((editing = c), (formError = ''))"
                >
                  Modifier
                </button>
                <button
                  type="button"
                  class="rounded-md px-2.5 py-1.5 font-medium text-red-600 transition-colors hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
                  @click="confirmRemove(c)"
                >
                  Supprimer
                </button>
              </template>
            </div>
          </div>

          <dl v-if="c.kind === 'loganalytics'" class="mt-2 grid gap-x-6 gap-y-1 text-xs text-slate-500 dark:text-slate-400 sm:grid-cols-2">
            <div>Workspace : <span class="font-mono">{{ c.workspaceId }}</span></div>
            <div>
              Authentification :
              {{ c.auth === "service_principal" ? `service principal (${c.clientId}) · secret ${c.hasSecret ? "enregistré" : "absent"}` : "identité de la machine" }}
            </div>
          </dl>

          <FunctionAppsPanel :connection="c" />

          <div class="mt-2.5 text-xs">
            <template v-if="tests[c.id] && tests[c.id] !== 'running'">
              <p :class="(tests[c.id] as TestResult).ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'">
                {{ (tests[c.id] as TestResult).ok ? "✓" : "✗" }} {{ (tests[c.id] as TestResult).message }}
              </p>
              <p v-if="historyDays(tests[c.id] as TestResult)" class="text-slate-500 dark:text-slate-400">{{ historyDays(tests[c.id] as TestResult) }}</p>
            </template>
            <p v-else-if="c.lastTest" :class="c.lastTest.ok ? 'text-slate-500 dark:text-slate-400' : 'text-red-700 dark:text-red-400'">
              Dernier test ({{ fmtDate(c.lastTest.at) }}) : {{ c.lastTest.ok ? "✓" : "✗" }} {{ c.lastTest.message }}
            </p>
          </div>
        </li>
      </ul>
    </template>

    <ChannelsPanel v-else-if="activeTab === 'channels' && canManageChannels" :connections="list.data.value" />
    <RulesPanel v-else-if="activeTab === 'rules'" :connections="list.data.value" />
    <MaintenancePanel v-else-if="activeTab === 'maintenance'" :connections="list.data.value" />
    <UsersPanel v-else-if="activeTab === 'users' && canManageUsers" :connections="list.data.value" />
    <AuditPanel v-else-if="activeTab === 'audit' && canManageUsers" />
    <ConfigTransferPanel v-else-if="activeTab === 'config' && canManageUsers" :connections="list.data.value" />
    <ThresholdsPanel v-else :connections="list.data.value" />
  </template>
</template>
