<script setup lang="ts">
import HelpLink from "./ui/HelpLink.vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, reactive, ref, watch } from "vue";
import { admin, api } from "../lib/api";
import type { AdminConnection, AlertSchedule, RuleEvalResult, RuleFamily, RuleMetric, RuleOperator, RuleSeverity, RuleWindow, WatchRule, WatchRuleInput } from "../types";
import AlertScheduleConfig from "./AlertScheduleConfig.vue";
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

const q = useQuery({
  queryKey: ["admin-rules", selectedId],
  queryFn: () => admin.rules(selectedId.value),
  enabled: computed(() => Boolean(selectedId.value)),
});

const channelsQ = useQuery({
  queryKey: ["channels-summary", selectedId],
  queryFn: () => api.channels(selectedId.value),
  enabled: computed(() => Boolean(selectedId.value)),
  retry: false,
});
const channelMap = computed(() => new Map((channelsQ.data.value ?? []).map((c) => [c.id, c])));

const knownApisQ = useQuery({
  queryKey: ["overview", selectedId, "7d"],
  queryFn: () => api.overview(selectedId.value, "7d"),
  enabled: computed(() => Boolean(selectedId.value)),
  retry: false,
});
const knownApis = computed(() =>
  (knownApisQ.data.value ?? [])
    .map((a) => a.apiId)
    .filter((id) => id !== "_unresolved")
    .sort(),
);

const FAMILY_META: Record<RuleFamily, { label: string; badge: string }> = {
  apim: {
    label: "Passerelle APIM",
    badge: "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800",
  },
  backend: {
    label: "Backend Function App",
    badge: "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800",
  },
  activity: {
    label: "Activité Azure",
    badge: "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800",
  },
};

const OP_LABELS: Record<RuleOperator, string> = { gte: "≥", gt: ">", lte: "≤", lt: "<" };

const METRIC_OPTIONS: Record<
  RuleFamily,
  { value: RuleMetric; label: string; targetLabel: string; targetPlaceholder: string; unit: string; defaultThreshold: number; defaultOp?: RuleOperator; step?: string }[]
> = {
  apim: [
    { value: "status_code", label: "Codes HTTP précis (volume)", targetLabel: "Code(s) HTTP (séparés par virgule)", targetPlaceholder: "401,403 ou 429 ou 5xx", unit: "occ.", defaultThreshold: 10 },
    { value: "status_code_rate", label: "Taux de codes HTTP (%)", targetLabel: "Code(s) HTTP (séparés par virgule)", targetPlaceholder: "429 ou 5xx", unit: "%", defaultThreshold: 2, step: "0.1" },
    { value: "operation_errors", label: "Erreurs sur une route / opération (volume)", targetLabel: "Filtre d'opération (optionnel)", targetPlaceholder: "GetOrder (vide = toutes)", unit: "err.", defaultThreshold: 5 },
    { value: "operation_error_rate", label: "Taux d'erreur sur une route (%)", targetLabel: "Filtre d'opération (optionnel)", targetPlaceholder: "GetOrder (vide = toutes)", unit: "%", defaultThreshold: 5, step: "0.1" },
    { value: "operation_latency", label: "Latence p95 sur une route / opération", targetLabel: "Filtre d'opération (optionnel)", targetPlaceholder: "GetOrder (vide = toutes)", unit: "ms", defaultThreshold: 800 },
    { value: "api_error_rate", label: "Taux d'erreur global d'API (%)", targetLabel: "Non utilisé", targetPlaceholder: "(laisser vide)", unit: "%", defaultThreshold: 2, step: "0.1" },
    { value: "api_availability", label: "Disponibilité globale d'API (%)", targetLabel: "Non utilisé", targetPlaceholder: "(laisser vide)", unit: "%", defaultThreshold: 99.5, defaultOp: "lt", step: "0.1" },
    { value: "api_latency_p95", label: "Latence API p95 (ms)", targetLabel: "Non utilisé", targetPlaceholder: "(laisser vide)", unit: "ms", defaultThreshold: 800 },
    { value: "api_latency_p99", label: "Latence API p99 (ms)", targetLabel: "Non utilisé", targetPlaceholder: "(laisser vide)", unit: "ms", defaultThreshold: 1500 },
    { value: "api_requests", label: "Volume total de requêtes API", targetLabel: "Non utilisé", targetPlaceholder: "(laisser vide)", unit: "req.", defaultThreshold: 10, defaultOp: "lt" },
    { value: "consumer_errors", label: "Erreurs par consommateur (abonnement)", targetLabel: "Filtre consommateur / produit (optionnel)", targetPlaceholder: "partner-erp (vide = tous)", unit: "err.", defaultThreshold: 10 },
    { value: "consumer_throttling", label: "Throttling 429 par consommateur", targetLabel: "Filtre consommateur / produit (optionnel)", targetPlaceholder: "partner-erp (vide = tous)", unit: "429", defaultThreshold: 10 },
    { value: "consumer_auth_errors", label: "Erreurs Auth 401/403 par consommateur", targetLabel: "Filtre consommateur / produit (optionnel)", targetPlaceholder: "mobile-ios (vide = tous)", unit: "err.", defaultThreshold: 10 },
  ],
  backend: [
    { value: "exception_type", label: "Type d'exception Application Insights", targetLabel: "Motif d'exception ou méthode", targetPlaceholder: "TimeoutException (vide = toutes)", unit: "exc.", defaultThreshold: 3 },
    { value: "dependency_failures", label: "Échecs sur une dépendance externe", targetLabel: "Nom ou type de dépendance", targetPlaceholder: "SQL, Redis, HTTP…", unit: "échecs", defaultThreshold: 1 },
    { value: "dependency_latency", label: "Latence p95 d'une dépendance externe", targetLabel: "Nom ou type de dépendance", targetPlaceholder: "SQL, HTTP…", unit: "ms", defaultThreshold: 500 },
    { value: "host_restarts", label: "Démarrages / arrêts d'hôtes Functions", targetLabel: "Type ('start' ou 'stop')", targetPlaceholder: "start (ou stop pour Stopping JobHost)", unit: "évén.", defaultThreshold: 5 },
  ],
  activity: [
    { value: "failed_change", label: "Déploiement ou opération Azure en échec", targetLabel: "Ressource ou motif (optionnel)", targetPlaceholder: "func-orders-prd (vide = tout échec)", unit: "échecs", defaultThreshold: 1 },
    { value: "change_kind", label: "Type de changement Azure", targetLabel: "Type (deployment, config, slot_swap, api_change, restart)", targetPlaceholder: "api_change", unit: "évén.", defaultThreshold: 1 },
    { value: "azure_operation", label: "Opération Azure personnalisée", targetLabel: "Motif d'opération ou ressource", targetPlaceholder: "POLICIES/WRITE ou SLOTSSWAP", unit: "évén.", defaultThreshold: 1 },
  ],
};

const PRESETS: { label: string; input: WatchRuleInput }[] = [
  {
    label: "Dispo < 99,5 % (15m)",
    input: { name: "Disponibilité sous 99,5 %", family: "apim", metric: "api_availability", target: null, apiId: null, operator: "lt", threshold: 99.5, windowRange: "15m", severity: "down", notifyTeams: true, confirmChecks: 2, enabled: true },
  },
  {
    label: "Taux 429 > 2 % (15m)",
    input: { name: "Taux de throttling 429 élevé", family: "apim", metric: "status_code_rate", target: "429", apiId: null, operator: "gt", threshold: 2, windowRange: "15m", severity: "degraded", notifyTeams: true, enabled: true },
  },
  {
    label: "Throttling consommateur",
    input: { name: "Throttling 429 consommateur", family: "apim", metric: "consumer_throttling", target: "", apiId: null, operator: "gte", threshold: 10, windowRange: "15m", severity: "degraded", notifyTeams: true, enabled: true },
  },
  {
    label: "Pic 401/403 (Auth)",
    input: { name: "Pic d'erreurs 401/403", family: "apim", metric: "status_code", target: "401,403", apiId: null, operator: "gte", threshold: 5, windowRange: "1h", severity: "degraded", notifyTeams: true, enabled: true },
  },
  {
    label: "Dépendance en échec",
    input: { name: "Échec dépendance SQL/HTTP", family: "backend", metric: "dependency_failures", target: "", apiId: null, operator: "gte", threshold: 1, windowRange: "15m", severity: "down", notifyTeams: true, enabled: true },
  },
  {
    label: "Policy APIM modifiée",
    input: { name: "Modification de policy APIM", family: "activity", metric: "azure_operation", target: "POLICIES/WRITE", apiId: null, operator: "gte", threshold: 1, windowRange: "24h", severity: "info", notifyTeams: true, enabled: true },
  },
];

const editing = ref<WatchRule | "new" | null>(null);
const formError = ref("");
const form = reactive({
  name: "",
  family: "apim" as RuleFamily,
  metric: "status_code" as RuleMetric,
  target: "",
  apiId: null as string | null,
  operator: "gte" as RuleOperator,
  threshold: 5,
  windowRange: "15m" as RuleWindow,
  severity: "degraded" as RuleSeverity,
  notifyTeams: true,
  channelIds: [] as string[],
  confirmChecks: 1,
  cooldownMinutes: 0,
  schedule: null as AlertSchedule | null,
  runbookUrl: "",
  customMessage: "",
  enabled: true,
});

const currentMetricMeta = computed(
  () => METRIC_OPTIONS[form.family].find((m) => m.value === form.metric) ?? METRIC_OPTIONS[form.family][0]!,
);

function onFamilyChange() {
  const first = METRIC_OPTIONS[form.family][0]!;
  form.metric = first.value;
  form.threshold = first.defaultThreshold;
  form.operator = first.defaultOp ?? "gte";
}

function onMetricChange() {
  form.threshold = currentMetricMeta.value.defaultThreshold;
  form.operator = currentMetricMeta.value.defaultOp ?? "gte";
}

function startEdit(r: WatchRule | "new") {
  editing.value = r;
  formError.value = "";
  if (r === "new") {
    Object.assign(form, {
      name: "",
      family: "apim" as RuleFamily,
      metric: "status_code" as RuleMetric,
      target: "",
      apiId: null,
      operator: "gte" as RuleOperator,
      threshold: 10,
      windowRange: "15m" as RuleWindow,
      severity: "degraded" as RuleSeverity,
      notifyTeams: true,
      channelIds: [] as string[],
      confirmChecks: 1,
      cooldownMinutes: 0,
      schedule: null,
      runbookUrl: "",
      customMessage: "",
      enabled: true,
    });
  } else {
    Object.assign(form, {
      name: r.name,
      family: r.family,
      metric: r.metric,
      target: r.target ?? "",
      apiId: r.apiId,
      operator: r.operator ?? "gte",
      threshold: r.threshold,
      windowRange: r.windowRange,
      severity: r.severity,
      notifyTeams: r.notifyTeams,
      channelIds: [...(r.channelIds ?? [])],
      confirmChecks: r.confirmChecks ?? 1,
      cooldownMinutes: r.cooldownMinutes ?? 0,
      schedule: r.schedule ? { ...r.schedule, days: [...r.schedule.days] } : null,
      runbookUrl: r.runbookUrl ?? "",
      customMessage: r.customMessage ?? "",
      enabled: r.enabled,
    });
  }
}

function applyPreset(preset: WatchRuleInput) {
  Object.assign(form, {
    ...preset,
    target: preset.target ?? "",
    operator: preset.operator ?? "gte",
    channelIds: [...(preset.channelIds ?? [])],
    confirmChecks: preset.confirmChecks ?? 1,
    cooldownMinutes: preset.cooldownMinutes ?? 0,
    schedule: preset.schedule ?? null,
    runbookUrl: preset.runbookUrl ?? "",
    customMessage: preset.customMessage ?? "",
  });
}

const invalidate = () => {
  qc.invalidateQueries({ queryKey: ["admin-rules", selectedId.value] });
  qc.invalidateQueries({ queryKey: ["rules", selectedId.value] });
};

const testResults = ref<Record<string, RuleEvalResult | "running">>({});

async function runTest(id: string) {
  testResults.value[id] = "running";
  try {
    testResults.value[id] = await admin.testRule(id);
  } catch (e) {
    testResults.value[id] = { triggered: false, value: 0, summary: (e as Error).message, details: [] };
  }
  invalidate();
}

const save = useMutation({
  mutationFn: () => {
    const payload: WatchRuleInput = {
      name: form.name.trim(),
      family: form.family,
      metric: form.metric,
      target: form.target?.trim() || null,
      apiId: form.apiId || null,
      operator: form.operator,
      threshold: Number(form.threshold),
      windowRange: form.windowRange,
      severity: form.severity,
      notifyTeams: form.notifyTeams,
      channelIds: form.channelIds,
      confirmChecks: Math.max(1, Number(form.confirmChecks) || 1),
      cooldownMinutes: Math.max(0, Number(form.cooldownMinutes) || 0),
      schedule: form.schedule?.enabled ? form.schedule : null,
      runbookUrl: form.runbookUrl.trim() || null,
      customMessage: form.customMessage.trim() || null,
      enabled: form.enabled,
    };
    return editing.value && editing.value !== "new" ? admin.updateRule(editing.value.id, payload) : admin.createRule(selectedId.value, payload);
  },
  onSuccess: async (saved) => {
    editing.value = null;
    formError.value = "";
    invalidate();
    await runTest(saved.id);
  },
  onError: (e) => (formError.value = e.message),
});

const toggleEnabled = useMutation({
  mutationFn: (r: WatchRule) =>
    admin.updateRule(r.id, {
      name: r.name,
      family: r.family,
      metric: r.metric,
      target: r.target,
      apiId: r.apiId,
      operator: r.operator ?? "gte",
      threshold: r.threshold,
      windowRange: r.windowRange,
      severity: r.severity,
      notifyTeams: r.notifyTeams,
      channelIds: r.channelIds ?? [],
      confirmChecks: r.confirmChecks ?? 1,
      cooldownMinutes: r.cooldownMinutes ?? 0,
      schedule: r.schedule ?? null,
      runbookUrl: r.runbookUrl ?? null,
      customMessage: r.customMessage ?? null,
      enabled: !r.enabled,
    }),
  onSuccess: invalidate,
});

const evaluateAll = useMutation({
  mutationFn: () => admin.evaluateRules(selectedId.value),
  onSuccess: invalidate,
});

const remove = useMutation({
  mutationFn: (id: string) => admin.removeRule(id),
  onSuccess: invalidate,
});

function confirmRemove(r: WatchRule) {
  if (confirm(`Supprimer la règle « ${r.name} » ?`)) remove.mutate(r.id);
}

const sevClass = (s: RuleSeverity) =>
  s === "down"
    ? "bg-red-100 text-red-700 dark:bg-red-950/70 dark:text-red-300"
    : s === "degraded"
      ? "bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300"
      : "bg-sky-100 text-sky-700 dark:bg-sky-950/70 dark:text-sky-300";

const sevLabel = (s: RuleSeverity) => (s === "down" ? "En panne" : s === "degraded" ? "Dégradée" : "Info");
const fmtDate = (iso: string) => new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
const field = "input-surface mt-1 w-full px-3 py-1.5 text-sm";
</script>

<template>
  <section class="space-y-5">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
          Règles & Événements à surveiller
          <HelpLink doc="administration" anchor="4-règles-dalerte" label="règles d'alerte" />
        </h2>
        <p class="text-xs text-slate-500 dark:text-slate-400">
          Définis des événements précis à détecter (codes HTTP, routes lentes, exceptions, dépendances, déploiements Azure) avec routage multi-canaux.
        </p>
      </div>
      <div v-if="connections.length" class="flex flex-wrap items-center gap-2">
        <select v-model="selectedId" aria-label="Connexion" class="input-surface h-8 px-2.5 text-xs font-medium">
          <option v-for="c in connections" :key="c.id" :value="c.id">{{ c.name }}</option>
        </select>
        <button
          type="button"
          :disabled="evaluateAll.isPending.value"
          class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          @click="evaluateAll.mutate()"
        >
          <Icon name="zap" class="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
          {{ evaluateAll.isPending.value ? "Évaluation…" : "Tout évaluer" }}
        </button>
        <button
          v-if="!editing"
          type="button"
          class="h-8 rounded-lg bg-sky-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-sky-500"
          @click="startEdit('new')"
        >
          Nouvelle règle
        </button>
      </div>
    </div>

    <p v-if="!connections.length" class="card-surface p-5 text-sm text-slate-500 dark:text-slate-400">
      Aucune connexion APIM configurée. Ajoutez-en une dans l'onglet Connexions.
    </p>

    <template v-else>

    <!-- Formulaire création / édition -->
    <form v-if="editing" class="card-surface space-y-4 p-5" @submit.prevent="save.mutate()">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="font-semibold text-slate-900 dark:text-white">
          {{ editing === "new" ? "Nouvelle règle de surveillance" : "Modifier la règle" }}
        </h3>
      </div>

      <!-- Modèles rapides -->
      <div v-if="editing === 'new'" class="space-y-1.5">
        <div class="text-xs font-medium text-slate-500 dark:text-slate-400">Modèles rapides :</div>
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="p in PRESETS"
            :key="p.label"
            type="button"
            class="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:border-sky-400 hover:bg-sky-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-sky-950/60"
            @click="applyPreset(p.input)"
          >
            + {{ p.label }}
          </button>
        </div>
      </div>

      <div class="grid gap-4 sm:grid-cols-2">
        <label class="block text-sm font-medium text-slate-700 dark:text-slate-300">
          Nom de la règle
          <input v-model="form.name" required maxlength="80" placeholder="Ex : Pic d'erreurs 401 sur orders-api" :class="field" />
        </label>
        <label class="block text-sm font-medium text-slate-700 dark:text-slate-300">
          Famille d'événement
          <select v-model="form.family" :class="field" @change="onFamilyChange">
            <option value="apim">Passerelle APIM (codes, routes, latence)</option>
            <option value="backend">Backend Function App (exceptions, dépendances, hôtes)</option>
            <option value="activity">Activité Azure (déploiements, config, policies)</option>
          </select>
        </label>
      </div>

      <div class="grid gap-4 sm:grid-cols-2">
        <label class="block text-sm font-medium text-slate-700 dark:text-slate-300">
          Événement mesuré
          <select v-model="form.metric" :class="field" @change="onMetricChange">
            <option v-for="m in METRIC_OPTIONS[form.family]" :key="m.value" :value="m.value">{{ m.label }}</option>
          </select>
        </label>
        <label class="block text-sm font-medium text-slate-700 dark:text-slate-300">
          API ciblée <span class="font-normal text-slate-400">(optionnel)</span>
          <select v-model="form.apiId" :class="field">
            <option :value="null">Toutes les API de la connexion</option>
            <option v-for="id in knownApis" :key="id" :value="id">{{ id }}</option>
          </select>
        </label>
      </div>

      <div class="grid gap-4 sm:grid-cols-6">
        <label class="block text-sm font-medium text-slate-700 sm:col-span-2 dark:text-slate-300">
          {{ currentMetricMeta.targetLabel }}
          <input v-model="form.target" maxlength="120" :placeholder="currentMetricMeta.targetPlaceholder" :class="[field, 'font-mono']" />
        </label>
        <label class="block text-sm font-medium text-slate-700 dark:text-slate-300">
          Opérateur
          <select v-model="form.operator" :class="[field, 'font-mono']">
            <option value="gte">≥ (sup. ou égal)</option>
            <option value="gt">&gt; (strictement sup.)</option>
            <option value="lte">≤ (inf. ou égal)</option>
            <option value="lt">&lt; (strictement inf.)</option>
          </select>
        </label>
        <label class="block text-sm font-medium text-slate-700 dark:text-slate-300">
          Seuil ({{ currentMetricMeta.unit }})
          <input v-model.number="form.threshold" type="number" min="0" :step="currentMetricMeta.step ?? '1'" required :class="[field, 'font-mono']" />
        </label>
        <label class="block text-sm font-medium text-slate-700 sm:col-span-2 dark:text-slate-300">
          Fenêtre d'évaluation
          <select v-model="form.windowRange" :class="field">
            <option value="5m">5 min (réactif · éval. 1 min)</option>
            <option value="15m">15 min (réactif · éval. 1 min)</option>
            <option value="1h">1 heure</option>
            <option value="6h">6 heures</option>
            <option value="24h">24 heures</option>
            <option value="7d">7 jours</option>
          </select>
        </label>
      </div>

      <div class="grid gap-4 sm:grid-cols-4">
        <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
          Confirmations consécutives
          <input v-model.number="form.confirmChecks" type="number" min="1" max="10" :class="[field, 'font-mono text-xs']" />
        </label>
        <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
          Cooldown entre alertes (min)
          <input v-model.number="form.cooldownMinutes" type="number" min="0" max="1440" placeholder="0" :class="[field, 'font-mono text-xs']" />
        </label>
        <label class="block text-xs font-medium text-slate-700 sm:col-span-2 dark:text-slate-300">
          Lien Runbook (optionnel)
          <input v-model="form.runbookUrl" type="url" maxlength="512" placeholder="https://wiki.exemple.fr/runbooks/..." class="input-surface mt-1 w-full px-3 py-1.5 text-xs" />
        </label>
      </div>

      <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
        Consigne / Message personnalisé (optionnel)
        <input v-model="form.customMessage" maxlength="300" placeholder="Ex : Vérifier les quotas partenaire ou basculer le slot." class="input-surface mt-1 w-full px-3 py-1.5 text-xs" />
      </label>

      <AlertScheduleConfig v-model="form.schedule" />

      <div class="flex flex-wrap items-center gap-6">
        <label class="flex items-center gap-2 text-sm font-medium text-slate-700 dark:text-slate-300">
          Gravité
          <select v-model="form.severity" class="input-surface px-2.5 py-1 text-xs">
            <option value="info">Info</option>
            <option value="degraded">Dégradée</option>
            <option value="down">En panne</option>
          </select>
        </label>
        <label class="flex items-center gap-2 text-sm">
          <input v-model="form.notifyTeams" type="checkbox" /> Envoyer une notification (déclenchement &amp; rétablissement)
        </label>
        <label class="flex items-center gap-2 text-sm">
          <input v-model="form.enabled" type="checkbox" /> Règle active
        </label>
      </div>

      <fieldset v-if="form.notifyTeams && (channelsQ.data.value?.length ?? 0) > 0" class="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
        <legend class="px-1 text-xs font-medium text-slate-600 dark:text-slate-300">
          Canaux ciblés <span class="font-normal text-slate-400">(aucun coché = routage automatique selon la gravité &amp; l'API)</span>
        </legend>
        <div class="mt-1 flex flex-wrap gap-2">
          <label
            v-for="ch in channelsQ.data.value"
            :key="ch.id"
            class="flex items-center gap-1.5 rounded-md border border-slate-300 px-2 py-1 text-xs dark:border-slate-700"
          >
            <input v-model="form.channelIds" type="checkbox" :value="ch.id" />
            <span>{{ ch.name }}</span>
            <span class="text-[10px] uppercase text-slate-400">{{ ch.kind }}</span>
          </label>
        </div>
      </fieldset>

      <p v-if="formError" class="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/60 dark:text-red-300">{{ formError }}</p>

      <div class="flex gap-2">
        <button
          type="submit"
          :disabled="save.isPending.value"
          class="rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
        >
          {{ save.isPending.value ? "Enregistrement…" : "Enregistrer et tester" }}
        </button>
        <button type="button" class="rounded-lg border border-slate-300 px-3.5 py-1.5 text-xs dark:border-slate-700" @click="editing = null">
          Annuler
        </button>
      </div>
    </form>

    <!-- Liste des règles -->
    <p v-if="q.isPending.value" class="text-sm text-slate-500">Chargement…</p>
    <p v-else-if="q.error.value" class="text-sm text-red-600">Erreur: {{ q.error.value.message }}</p>
    <p v-else-if="!q.data.value?.rules.length && !editing" class="card-surface p-5 text-sm text-slate-600 dark:text-slate-400">
      Aucune règle personnalisée sur cette connexion. Crée une règle pour surveiller un code HTTP, une exception ou un déploiement précis.
    </p>

    <ul v-else class="space-y-3">
      <li v-for="r in q.data.value?.rules" :key="r.id" class="card-surface p-4">
        <div class="flex flex-wrap items-center gap-2.5">
          <strong class="text-sm text-slate-900 dark:text-white">{{ r.name }}</strong>
          <span class="rounded-md border px-2 py-0.5 text-[11px] font-medium" :class="FAMILY_META[r.family].badge">
            {{ FAMILY_META[r.family].label }}
          </span>
          <span class="rounded-full px-2 py-0.5 text-[11px] font-medium" :class="sevClass(r.severity)">
            {{ sevLabel(r.severity) }}
          </span>
          <span v-if="r.apiId" class="rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-300">
            {{ r.apiId }}
          </span>
          <span v-if="!r.enabled" class="rounded bg-slate-200 px-2 py-0.5 text-[11px] text-slate-600 dark:bg-slate-700 dark:text-slate-300">
            En pause
          </span>

          <div class="ml-auto flex flex-wrap gap-1 text-xs">
            <button
              type="button"
              class="rounded-md px-2 py-1 font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
              :disabled="testResults[r.id] === 'running'"
              @click="runTest(r.id)"
            >
              {{ testResults[r.id] === "running" ? "Test…" : "Tester" }}
            </button>
            <button
              type="button"
              class="rounded-md px-2 py-1 font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
              @click="toggleEnabled.mutate(r)"
            >
              {{ r.enabled ? "Pause" : "Activer" }}
            </button>
            <button
              type="button"
              class="rounded-md px-2 py-1 font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
              @click="startEdit(r)"
            >
              Modifier
            </button>
            <button
              type="button"
              class="rounded-md px-2 py-1 font-medium text-red-600 transition-colors hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
              @click="confirmRemove(r)"
            >
              Supprimer
            </button>
          </div>
        </div>

        <p class="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
          Critère : <code class="font-mono">{{ r.metric }}</code>
          <template v-if="r.target"> · cible <code class="font-mono text-slate-700 dark:text-slate-300">{{ r.target }}</code></template>
          · {{ OP_LABELS[r.operator ?? "gte"] }} <strong class="tabular-nums">{{ r.threshold }}</strong> sur <strong>{{ r.windowRange }}</strong>
          <template v-if="r.confirmChecks > 1"> · {{ r.confirmChecks }}× confirm.</template>
          <template v-if="r.cooldownMinutes > 0"> · cooldown {{ r.cooldownMinutes }}m</template>
          <template v-if="r.schedule?.enabled"> · plage {{ r.schedule.startTime }}–{{ r.schedule.endTime }}</template>
          ·
          <template v-if="!r.notifyTeams">sans notification</template>
          <template v-else-if="r.channelIds?.length">
            canaux :
            <span v-for="(cid, idx) in r.channelIds" :key="cid">
              {{ idx > 0 ? ", " : "" }}{{ channelMap.get(cid)?.name ?? cid }}
            </span>
          </template>
          <template v-else>notification auto</template>
          <template v-if="r.runbookUrl">
            · <a :href="r.runbookUrl" target="_blank" rel="noopener noreferrer" class="text-sky-600 hover:underline dark:text-sky-400">Runbook</a>
          </template>
        </p>

        <!-- Résultat du test en direct ou de la dernière évaluation -->
        <div
          v-if="testResults[r.id] && testResults[r.id] !== 'running'"
          class="mt-2.5 rounded-lg border px-3 py-2 text-xs"
          :class="
            (testResults[r.id] as RuleEvalResult).triggered
              ? 'border-red-200 bg-red-50/70 text-red-800 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-200'
              : 'border-emerald-200 bg-emerald-50/70 text-emerald-800 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-200'
          "
        >
          <div class="font-semibold">
            {{ (testResults[r.id] as RuleEvalResult).triggered ? "● Déclenchée" : "✓ Conforme" }} —
            {{ (testResults[r.id] as RuleEvalResult).summary }}
          </div>
          <ul v-if="(testResults[r.id] as RuleEvalResult).details.length" class="mt-1 space-y-0.5 font-mono text-[11px] opacity-90">
            <li v-for="(d, idx) in (testResults[r.id] as RuleEvalResult).details" :key="idx">• {{ d }}</li>
          </ul>
        </div>
        <div v-else-if="r.lastEval" class="mt-2 flex items-center gap-2 text-xs">
          <span
            class="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium"
            :class="
              r.lastEval.triggered
                ? 'bg-red-100 text-red-700 dark:bg-red-950/70 dark:text-red-300'
                : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300'
            "
          >
            {{ r.lastEval.triggered ? "Déclenchée" : "OK" }}
          </span>
          <span class="text-slate-600 dark:text-slate-300">{{ r.lastEval.summary }}</span>
          <span class="ml-auto tabular-nums text-slate-400">{{ fmtDate(r.lastEval.at) }}</span>
        </div>
      </li>
    </ul>

    <!-- Historique récent des déclenchements -->
    <section v-if="q.data.value?.events.length" class="card-surface p-4">
      <h3 class="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
        Derniers déclenchements enregistrés
      </h3>
      <ul class="divide-y divide-slate-100 text-xs dark:divide-slate-800">
        <li v-for="ev in q.data.value.events.slice(0, 10)" :key="ev.id" class="flex flex-wrap items-center justify-between gap-2 py-2">
          <div class="flex items-center gap-2">
            <span class="rounded-full px-2 py-0.5 text-[10px] font-semibold" :class="sevClass(ev.severity)">{{ sevLabel(ev.severity) }}</span>
            <span class="font-medium text-slate-900 dark:text-white">{{ ev.ruleName }}</span>
            <span class="text-slate-500 dark:text-slate-400">— {{ ev.summary }}</span>
          </div>
          <span class="tabular-nums text-slate-400">{{ fmtDate(ev.triggeredAt) }}</span>
        </li>
      </ul>
    </section>
    </template>
  </section>
</template>
