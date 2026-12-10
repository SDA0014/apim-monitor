<script setup lang="ts">
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, reactive, ref, watch } from "vue";
import { admin, adminToken, api } from "../lib/api";
import { connectionId } from "../lib/connection";
import type { Range, RuleEvalResult, RuleFamily, RuleMetric, RuleSeverity, WatchRule, WatchRuleInput } from "../types";
import AllowedIpsConfig from "./AllowedIpsConfig.vue";
import HttpCodesConfig from "./HttpCodesConfig.vue";
import Icon from "./layout/Icon.vue";

const props = withDefaults(defineProps<{ apiId: string; operations?: string[] }>(), { operations: () => [] });
const qc = useQueryClient();

const statusQ = useQuery({ queryKey: ["admin-status"], queryFn: admin.status });
const hasToken = ref(Boolean(adminToken.get()));
const tokenInput = ref("");

const canEdit = computed(() => {
  const s = statusQ.data.value;
  if (!s) return false;
  if (s.disabled) return false;
  if (s.authMode === "entra" || s.authMode === "microsoft" || s.authMode === "demo") {
    return (s.permissions ?? []).includes("alerts:write") || s.role === "admin" || s.role === "operator";
  }
  if (s.authRequired) return hasToken.value;
  return true;
});

const needsToken = computed(() => Boolean(statusQ.data.value?.authRequired && statusQ.data.value?.authMode === "token" && !hasToken.value));
const isViewerReadOnly = computed(
  () =>
    !canEdit.value &&
    Boolean(
      statusQ.data.value &&
        (statusQ.data.value.authMode === "entra" || statusQ.data.value.authMode === "microsoft" || statusQ.data.value.authMode === "demo"),
    ),
);

function unlock() {
  adminToken.set(tokenInput.value.trim());
  tokenInput.value = "";
  hasToken.value = true;
}

// --- 1. Seuils de santé & SLO propres à cette API ---
const hasConn = computed(() => Boolean(connectionId.value));
const thresholdsQ = useQuery({
  queryKey: ["api-thresholds", connectionId, props.apiId],
  queryFn: () => api.apiThresholds(connectionId.value, props.apiId),
  enabled: hasConn,
});

const thForm = reactive({
  degradedPct: 2,
  downPct: 10,
  degradedP95Ms: 800,
  trafficDropPct: 20,
  sloPct: 99.9,
  errorCodes: ["5xx"] as string[],
  ignoredCodes: [] as number[],
  allowedIps: [] as string[],
});
const thMsg = ref("");
const thErr = ref("");

watch(
  () => thresholdsQ.data.value,
  (t) => {
    if (!t) return;
    thForm.degradedPct = +(t.degradedErrorRate * 100).toFixed(2);
    thForm.downPct = +(t.downErrorRate * 100).toFixed(2);
    thForm.degradedP95Ms = t.degradedP95Ms;
    thForm.trafficDropPct = +(t.trafficDropRatio * 100).toFixed(1);
    thForm.sloPct = +(t.sloTarget * 100).toFixed(3);
    thForm.errorCodes = [...(t.errorCodes ?? ["5xx"])];
    thForm.ignoredCodes = [...(t.ignoredCodes ?? [])];
    thForm.allowedIps = [...(t.allowedIps ?? [])];
  },
  { immediate: true },
);

const scopeLabel = computed(() => {
  const sc = thresholdsQ.data.value?.scope;
  if (sc === "api") return { text: `Personnalisés pour ${props.apiId}`, cls: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300" };
  if (sc === "connection") return { text: "Hérités de la connexion", cls: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300" };
  return { text: "Valeurs par défaut", cls: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400" };
});

function invalidateThresholds() {
  qc.invalidateQueries({ queryKey: ["api-thresholds", connectionId.value, props.apiId] });
  qc.invalidateQueries({ queryKey: ["overview", connectionId.value] });
  qc.invalidateQueries({ queryKey: ["status-page", connectionId.value] });
  qc.invalidateQueries({ queryKey: ["requests"] });
  qc.invalidateQueries({ queryKey: ["api-timeseries", connectionId.value, props.apiId] });
  qc.invalidateQueries({ queryKey: ["api-operations", connectionId.value, props.apiId] });
  qc.invalidateQueries({ queryKey: ["consumers"] });
}

const saveThresholds = useMutation({
  mutationFn: () =>
    admin.updateApiThresholds(connectionId.value, props.apiId, {
      degradedErrorRate: thForm.degradedPct / 100,
      downErrorRate: thForm.downPct / 100,
      degradedP95Ms: Math.round(thForm.degradedP95Ms),
      trafficDropRatio: thForm.trafficDropPct / 100,
      sloTarget: thForm.sloPct / 100,
      errorCodes: thForm.errorCodes,
      ignoredCodes: thForm.ignoredCodes,
      allowedIps: thForm.allowedIps,
    }),
  onSuccess: () => {
    thErr.value = "";
    thMsg.value = `Seuils enregistrés pour ${props.apiId}.`;
    invalidateThresholds();
  },
  onError: (e) => {
    thMsg.value = "";
    thErr.value = e.message;
  },
});

const resetThresholds = useMutation({
  mutationFn: () => admin.resetApiThresholds(connectionId.value, props.apiId),
  onSuccess: () => {
    thErr.value = "";
    thMsg.value = "Surcharge supprimée : l'API hérite désormais des seuils de la connexion.";
    invalidateThresholds();
  },
  onError: (e) => {
    thMsg.value = "";
    thErr.value = e.message;
  },
});

// --- 2. Règles d'événements pour cette API ---
const rulesQ = useQuery({
  queryKey: ["rules", connectionId],
  queryFn: () => api.rules(connectionId.value),
  enabled: hasConn,
});
const apiRules = computed(() =>
  (rulesQ.data.value?.rules ?? []).filter((r) => r.apiId === props.apiId || r.apiId === null),
);

const METRICS_BY_FAMILY: Record<RuleFamily, { value: RuleMetric; label: string; unit: string; placeholder: string; def: number }[]> = {
  apim: [
    { value: "status_code", label: "Codes HTTP précis (401, 429, 5xx…)", unit: "occ.", placeholder: "401,403 ou 429 ou 5xx", def: 5 },
    { value: "operation_errors", label: "Erreurs 5xx sur une route", unit: "err.", placeholder: "Nom de route (vide = toutes)", def: 3 },
    { value: "operation_latency", label: "Latence p95 sur une route", unit: "ms", placeholder: "Nom de route (vide = toutes)", def: 800 },
  ],
  backend: [
    { value: "exception_type", label: "Exception Application Insights", unit: "exc.", placeholder: "TimeoutException", def: 3 },
    { value: "dependency_failures", label: "Échecs sur une dépendance", unit: "échecs", placeholder: "SQL, Redis, HTTP…", def: 1 },
    { value: "dependency_latency", label: "Latence p95 d'une dépendance", unit: "ms", placeholder: "SQL, HTTP…", def: 500 },
    { value: "host_restarts", label: "Démarrages / arrêts d'hôtes", unit: "évén.", placeholder: "stop ou start", def: 3 },
  ],
  activity: [
    { value: "failed_change", label: "Déploiement / opération en échec", unit: "échecs", placeholder: "Ressource (optionnel)", def: 1 },
    { value: "change_kind", label: "Type de changement Azure", unit: "évén.", placeholder: "api_change / deployment", def: 1 },
    { value: "azure_operation", label: "Opération Azure personnalisée", unit: "évén.", placeholder: "POLICIES/WRITE", def: 1 },
  ],
};

const showRuleForm = ref(false);
const ruleErr = ref("");
const ruleForm = reactive({
  name: "",
  family: "apim" as RuleFamily,
  metric: "status_code" as RuleMetric,
  target: "401,403",
  threshold: 5,
  windowRange: "1h" as Range,
  severity: "degraded" as RuleSeverity,
  notifyTeams: true,
});

const metricMeta = computed(
  () => METRICS_BY_FAMILY[ruleForm.family].find((m) => m.value === ruleForm.metric) ?? METRICS_BY_FAMILY[ruleForm.family][0]!,
);

function onFamilyChange() {
  const first = METRICS_BY_FAMILY[ruleForm.family][0]!;
  ruleForm.metric = first.value;
  ruleForm.threshold = first.def;
  ruleForm.target = "";
}

function applyQuickPreset(p: { name: string; family: RuleFamily; metric: RuleMetric; target: string; threshold: number; severity: RuleSeverity }) {
  showRuleForm.value = true;
  Object.assign(ruleForm, { ...p, windowRange: "1h" as Range, notifyTeams: true });
}

const testResults = ref<Record<string, RuleEvalResult | "running">>({});
function invalidateRules() {
  qc.invalidateQueries({ queryKey: ["rules", connectionId.value] });
  qc.invalidateQueries({ queryKey: ["admin-rules", connectionId.value] });
}

async function runRuleTest(id: string) {
  testResults.value[id] = "running";
  try {
    testResults.value[id] = await admin.testRule(id);
  } catch (e) {
    testResults.value[id] = { triggered: false, value: 0, summary: (e as Error).message, details: [] };
  }
  invalidateRules();
}

const createRule = useMutation({
  mutationFn: () => {
    const payload: WatchRuleInput = {
      name: ruleForm.name.trim(),
      family: ruleForm.family,
      metric: ruleForm.metric,
      target: ruleForm.target.trim() || null,
      apiId: props.apiId,
      threshold: Number(ruleForm.threshold),
      windowRange: ruleForm.windowRange,
      severity: ruleForm.severity,
      notifyTeams: ruleForm.notifyTeams,
      enabled: true,
    };
    return admin.createRule(connectionId.value, payload);
  },
  onSuccess: async (saved) => {
    ruleErr.value = "";
    showRuleForm.value = false;
    ruleForm.name = "";
    invalidateRules();
    await runRuleTest(saved.id);
  },
  onError: (e) => (ruleErr.value = e.message),
});

const toggleRule = useMutation({
  mutationFn: (r: WatchRule) =>
    admin.updateRule(r.id, {
      name: r.name,
      family: r.family,
      metric: r.metric,
      target: r.target,
      apiId: r.apiId,
      threshold: r.threshold,
      windowRange: r.windowRange,
      severity: r.severity,
      notifyTeams: r.notifyTeams,
      enabled: !r.enabled,
    }),
  onSuccess: invalidateRules,
});

const removeRule = useMutation({
  mutationFn: (id: string) => admin.removeRule(id),
  onSuccess: invalidateRules,
});

// --- 3. Mise en silence / Maintenance rapide pour cette API ---
const maintQ = useQuery({
  queryKey: ["maintenances", connectionId],
  queryFn: () => api.maintenances(connectionId.value),
  enabled: hasConn,
});
const apiMaintenances = computed(() =>
  (maintQ.data.value ?? []).filter((m) => m.apiId === props.apiId || m.apiId === null),
);
const snoozeReason = ref("");
const snoozeErr = ref("");

function invalidateMaint() {
  qc.invalidateQueries({ queryKey: ["maintenances", connectionId.value] });
  qc.invalidateQueries({ queryKey: ["admin-maintenances", connectionId.value] });
  qc.invalidateQueries({ queryKey: ["status-page", connectionId.value] });
}

const snoozeMut = useMutation({
  mutationFn: (minutes: number) => {
    const s = new Date();
    const e = new Date(s.getTime() + minutes * 60_000);
    return admin.createMaintenance(connectionId.value, {
      apiId: props.apiId,
      reason: snoozeReason.value.trim() || `Mise en silence (${minutes} min)`,
      startsAt: s.toISOString(),
      endsAt: e.toISOString(),
    });
  },
  onSuccess: () => {
    snoozeErr.value = "";
    snoozeReason.value = "";
    invalidateMaint();
  },
  onError: (e) => (snoozeErr.value = e.message),
});

const removeMaint = useMutation({
  mutationFn: (id: string) => admin.removeMaintenance(id),
  onSuccess: invalidateMaint,
});

const field = "input-surface mt-1 w-full px-3 py-1.5 text-sm font-mono";
const fmtDate = (iso: string) => new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
</script>

<template>
  <div class="space-y-6">
    <!-- Bandeau d'accès si jeton requis ou lecture seule -->
    <form v-if="needsToken" class="card-surface flex flex-wrap items-center gap-3 p-4" @submit.prevent="unlock">
      <Icon name="shield" class="h-4 w-4 text-sky-600 dark:text-sky-400" />
      <span class="text-xs text-slate-600 dark:text-slate-300">Saisis le jeton d'administration pour modifier les seuils et règles de cette API :</span>
      <input v-model="tokenInput" type="password" required placeholder="ADMIN_TOKEN" class="input-surface h-8 w-52 px-2.5 text-xs" />
      <button type="submit" class="h-8 rounded-lg bg-sky-600 px-3 text-xs font-semibold text-white hover:bg-sky-500">Déverrouiller</button>
    </form>

    <p v-else-if="isViewerReadOnly" class="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
      Consultation en lecture seule (rôle Entra ID Lecteur). Seuls les administrateurs peuvent modifier ces conditions d'alerte.
    </p>

    <!-- Bloc 1: Seuils de santé & SLO propres à l'API -->
    <section class="card-surface p-5">
      <div class="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div class="flex items-center gap-2">
            <h2 class="text-sm font-semibold text-slate-900 dark:text-white">Seuils de santé & Objectif SLO</h2>
            <span class="rounded-full px-2 py-0.5 text-[11px] font-medium" :class="scopeLabel.cls">{{ scopeLabel.text }}</span>
          </div>
          <p class="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Définit quand <code class="font-mono">{{ apiId }}</code> passe en « Dégradée » ou « En panne » (et déclenche une alerte Teams/Slack).
          </p>
        </div>
      </div>

      <form class="space-y-4" @submit.prevent="saveThresholds.mutate()">
        <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
            5xx Dégradée (%)
            <input v-model.number="thForm.degradedPct" :disabled="!canEdit" type="number" step="0.1" min="0.1" max="99" required :class="field" />
          </label>
          <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
            5xx En panne (%)
            <input v-model.number="thForm.downPct" :disabled="!canEdit" type="number" step="0.1" min="0.5" max="100" required :class="field" />
          </label>
          <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Latence p95 (ms)
            <input v-model.number="thForm.degradedP95Ms" :disabled="!canEdit" type="number" step="50" min="50" max="60000" required :class="field" />
          </label>
          <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Chute trafic (%)
            <input v-model.number="thForm.trafficDropPct" :disabled="!canEdit" type="number" step="1" min="1" max="99" required :class="field" />
          </label>
          <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Objectif SLO (%)
            <input v-model.number="thForm.sloPct" :disabled="!canEdit" type="number" step="0.01" min="80" max="99.999" required :class="field" />
          </label>
        </div>

        <HttpCodesConfig
          v-model:error-codes="thForm.errorCodes"
          v-model:ignored-codes="thForm.ignoredCodes"
          :disabled="!canEdit"
        />

        <AllowedIpsConfig v-model:allowed-ips="thForm.allowedIps" :disabled="!canEdit" />

        <p v-if="thErr" class="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950/60 dark:text-red-300">{{ thErr }}</p>
        <p v-if="thMsg" class="rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">{{ thMsg }}</p>

        <div v-if="canEdit" class="flex flex-wrap gap-2">
          <button
            type="submit"
            :disabled="saveThresholds.isPending.value"
            class="rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
          >
            {{ saveThresholds.isPending.value ? "Enregistrement…" : "Enregistrer pour cette API" }}
          </button>
          <button
            v-if="thresholdsQ.data.value?.scope === 'api'"
            type="button"
            :disabled="resetThresholds.isPending.value"
            class="rounded-lg border border-slate-300 px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            @click="resetThresholds.mutate()"
          >
            Hériter des seuils de la connexion
          </button>
        </div>
      </form>
    </section>

    <!-- Bloc 2: Règles d'événements ciblées sur cette API -->
    <section class="card-surface space-y-4 p-5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 class="text-sm font-semibold text-slate-900 dark:text-white">Règles d'événements pour {{ apiId }}</h2>
          <p class="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Surveille des codes HTTP précis, une route lente, une exception ou une dépendance backend.
          </p>
        </div>
        <button
          v-if="canEdit && !showRuleForm"
          type="button"
          class="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
          @click="showRuleForm = true"
        >
          + Ajouter une règle
        </button>
      </div>

      <!-- Modèles rapides pré-ciblés -->
      <div v-if="canEdit" class="flex flex-wrap items-center gap-1.5 text-xs">
        <span class="text-slate-500 dark:text-slate-400">Modèles rapides :</span>
        <button
          v-for="p in [
            { name: `Pic 401/403 · ${apiId}`, family: 'apim', metric: 'status_code', target: '401,403', threshold: 5, severity: 'degraded' },
            { name: `Throttling 429 · ${apiId}`, family: 'apim', metric: 'status_code', target: '429', threshold: 10, severity: 'degraded' },
            { name: `Latence route > 800 ms · ${apiId}`, family: 'apim', metric: 'operation_latency', target: operations[0]?.replace(/^\w+\s+/, '') ?? '', threshold: 800, severity: 'degraded' },
            { name: `Exception backend · ${apiId}`, family: 'backend', metric: 'exception_type', target: '', threshold: 3, severity: 'down' },
            { name: `Échec dépendance · ${apiId}`, family: 'backend', metric: 'dependency_failures', target: '', threshold: 1, severity: 'down' },
          ] as const"
          :key="p.name"
          type="button"
          class="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 font-medium text-slate-700 hover:border-sky-400 hover:bg-sky-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
          @click="applyQuickPreset(p)"
        >
          + {{ p.name.split(' · ')[0] }}
        </button>
      </div>

      <form v-if="showRuleForm && canEdit" class="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50" @submit.prevent="createRule.mutate()">
        <div class="grid gap-3 sm:grid-cols-3">
          <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Nom de la règle
            <input v-model="ruleForm.name" required maxlength="80" :placeholder="`Ex : Alerte sur ${apiId}`" class="input-surface mt-1 w-full px-2.5 py-1.5 text-xs" />
          </label>
          <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Source
            <select v-model="ruleForm.family" class="input-surface mt-1 w-full px-2.5 py-1.5 text-xs" @change="onFamilyChange">
              <option value="apim">Passerelle APIM</option>
              <option value="backend">Backend Function App</option>
              <option value="activity">Activité Azure</option>
            </select>
          </label>
          <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Condition
            <select v-model="ruleForm.metric" class="input-surface mt-1 w-full px-2.5 py-1.5 text-xs" @change="ruleForm.threshold = metricMeta.def">
              <option v-for="m in METRICS_BY_FAMILY[ruleForm.family]" :key="m.value" :value="m.value">{{ m.label }}</option>
            </select>
          </label>
        </div>

        <div class="grid gap-3 sm:grid-cols-4">
          <div class="sm:col-span-2">
            <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Cible / Route / Code
              <input v-model="ruleForm.target" :list="`ops-list-${apiId}`" :placeholder="metricMeta.placeholder" class="input-surface mt-1 w-full px-2.5 py-1.5 font-mono text-xs" />
              <datalist :id="`ops-list-${apiId}`">
                <option v-for="op in operations" :key="op" :value="op.replace(/^\w+\s+/, '')" />
              </datalist>
            </label>
          </div>
          <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Seuil ({{ metricMeta.unit }})
            <input v-model.number="ruleForm.threshold" type="number" min="0" required class="input-surface mt-1 w-full px-2.5 py-1.5 font-mono text-xs" />
          </label>
          <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Fenêtre
            <select v-model="ruleForm.windowRange" class="input-surface mt-1 w-full px-2.5 py-1.5 text-xs">
              <option value="1h">1 heure</option>
              <option value="6h">6 heures</option>
              <option value="24h">24 heures</option>
              <option value="7d">7 jours</option>
            </select>
          </label>
        </div>

        <div class="flex flex-wrap items-center gap-4 text-xs">
          <label class="flex items-center gap-1.5 font-medium">
            Gravité
            <select v-model="ruleForm.severity" class="input-surface px-2 py-1 text-xs">
              <option value="info">Info</option>
              <option value="degraded">Dégradée</option>
              <option value="down">En panne</option>
            </select>
          </label>
          <label class="flex items-center gap-1.5">
            <input v-model="ruleForm.notifyTeams" type="checkbox" /> Notifier (Teams / Slack / Webhook)
          </label>
        </div>

        <p v-if="ruleErr" class="rounded bg-red-50 px-3 py-1.5 text-xs text-red-700 dark:bg-red-950/60 dark:text-red-300">{{ ruleErr }}</p>
        <div class="flex gap-2">
          <button type="submit" :disabled="createRule.isPending.value" class="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500">
            Enregistrer et tester
          </button>
          <button type="button" class="rounded-lg border border-slate-300 px-3 py-1.5 text-xs dark:border-slate-700" @click="showRuleForm = false">
            Annuler
          </button>
        </div>
      </form>

      <p v-if="!apiRules.length" class="text-xs text-slate-500 dark:text-slate-400">
        Aucune règle spécifique ou globale sur cette API.
      </p>

      <ul v-else class="divide-y divide-slate-100 text-xs dark:divide-slate-800">
        <li v-for="r in apiRules" :key="r.id" class="py-3 first:pt-0 last:pb-0">
          <div class="flex flex-wrap items-center gap-2">
            <strong class="text-sm text-slate-900 dark:text-white">{{ r.name }}</strong>
            <span class="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] dark:bg-slate-800">
              {{ r.apiId ? "Spécifique à cette API" : "Globale (toutes API)" }}
            </span>
            <span
              v-if="r.lastEval"
              class="rounded-full px-2 py-0.5 text-[11px] font-medium"
              :class="r.lastEval.triggered ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300' : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'"
            >
              {{ r.lastEval.triggered ? "Déclenchée" : "OK" }}
            </span>
            <span v-if="!r.enabled" class="rounded bg-slate-200 px-2 py-0.5 text-[11px] dark:bg-slate-700">En pause</span>

            <div v-if="canEdit" class="ml-auto flex gap-1.5">
              <button
                type="button"
                class="rounded border border-slate-300 px-2 py-1 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                :disabled="testResults[r.id] === 'running'"
                @click="runRuleTest(r.id)"
              >
                {{ testResults[r.id] === "running" ? "Test…" : "Tester" }}
              </button>
              <button
                type="button"
                class="rounded border border-slate-300 px-2 py-1 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                @click="toggleRule.mutate(r)"
              >
                {{ r.enabled ? "Pause" : "Activer" }}
              </button>
              <button
                v-if="r.apiId === apiId"
                type="button"
                class="rounded border border-red-300 px-2 py-1 text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-400"
                @click="removeRule.mutate(r.id)"
              >
                Supprimer
              </button>
            </div>
          </div>

          <div class="mt-1 text-slate-500 dark:text-slate-400">
            <code>{{ r.metric }}</code>
            <template v-if="r.target"> · cible <code>{{ r.target }}</code></template>
            · seuil <strong>{{ r.threshold }}</strong> sur {{ r.windowRange }}
            <template v-if="r.lastEval"> · {{ r.lastEval.summary }}</template>
          </div>
          <div
            v-if="testResults[r.id] && testResults[r.id] !== 'running'"
            class="mt-1.5 rounded border px-2.5 py-1.5"
            :class="(testResults[r.id] as RuleEvalResult).triggered ? 'border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200' : 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200'"
          >
            {{ (testResults[r.id] as RuleEvalResult).summary }}
          </div>
        </li>
      </ul>
    </section>

    <!-- Bloc 3: Mise en silence / Maintenance rapide pour cette API -->
    <section class="card-surface space-y-3 p-5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 class="text-sm font-semibold text-slate-900 dark:text-white">Mise en silence / Maintenance ({{ apiId }})</h2>
          <p class="text-xs text-slate-500 dark:text-slate-400">Suspend les alertes sur cette API pendant une intervention.</p>
        </div>
      </div>

      <div v-if="canEdit" class="flex flex-wrap items-center gap-2">
        <input v-model="snoozeReason" placeholder="Motif (ex : MEP en cours)" class="input-surface h-8 w-64 px-2.5 text-xs" />
        <button
          v-for="m in ([30, 60, 120] as const)"
          :key="m"
          type="button"
          :disabled="snoozeMut.isPending.value"
          class="h-8 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          @click="snoozeMut.mutate(m)"
        >
          Silence {{ m >= 60 ? `${m / 60} h` : `${m} min` }}
        </button>
      </div>
      <p v-if="snoozeErr" class="text-xs text-red-600 dark:text-red-400">{{ snoozeErr }}</p>

      <ul v-if="apiMaintenances.length" class="space-y-1.5 text-xs">
        <li v-for="m in apiMaintenances" :key="m.id" class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50/50 px-3 py-2 dark:border-sky-900 dark:bg-sky-950/30">
          <span>
            <strong class="text-sky-800 dark:text-sky-300">{{ m.active ? "Active" : "Planifiée" }}</strong>
            · {{ m.reason }} ({{ fmtDate(m.startsAt) }} → {{ fmtDate(m.endsAt) }})
          </span>
          <button
            v-if="canEdit && m.apiId === apiId"
            type="button"
            class="rounded border border-red-300 px-2 py-0.5 text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-400"
            @click="removeMaint.mutate(m.id)"
          >
            Arrêter
          </button>
        </li>
      </ul>
      <p v-else class="text-xs text-slate-500 dark:text-slate-400">Aucune mise en silence active sur cette API.</p>
    </section>
  </div>
</template>
